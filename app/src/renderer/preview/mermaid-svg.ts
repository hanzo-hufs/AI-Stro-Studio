/**
 * v1.6.0 프리뷰어 — 오프라인 Mermaid(`.mmd`) → 정화 SVG 렌더러(순수 TS, 외부 npm/CDN 0).
 * 지원: flowchart/graph(TD·TB·BT·LR·RL), sequenceDiagram, stateDiagram(-v2), erDiagram.
 * 보안: 모든 사용자 텍스트는 XML 이스케이프 + `on*=`/`javascript:` 무력화, 색은 `var(--…)`만 사용(HEX 0건, DEC-33).
 * 미지원 유형·빈 입력은 `{ ok:false, supported:false }`로 돌려 UI가 원문 코드 폴백을 보여 주게 한다.
 */

export type MermaidKind = 'flowchart' | 'sequence' | 'state' | 'er';

export type MermaidResult =
  | { readonly ok: true; readonly kind: MermaidKind; readonly svg: string; readonly width: number; readonly height: number; readonly nodeCount: number; readonly edgeCount: number }
  | { readonly ok: false; readonly supported: boolean; readonly reason: string };

export const MERMAID_MAX_SOURCE_CHARS = 100_000;
const MAX_NODES = 200;
const MAX_EDGES = 400;

class MermaidError extends Error {}

// ───────────────────────────── 공통 보조 ─────────────────────────────

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // 텍스트 노드 안에서도 이벤트 핸들러/스크립트 URL 패턴을 문자 그대로 남기지 않는다(심층 방어)
    .replace(/(on[a-z]+)(\s*)=/gi, '$1$2&#61;')
    .replace(/javascript(\s*):/gi, 'javascript$1&#58;');
}

function f(n: number): string {
  return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : '0';
}

function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 0x2e80 ? 13 : 7;
  return w;
}

function cleanLabel(raw: string): string {
  let t = raw.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1);
  return t.replace(/<br\s*\/?>/gi, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
}

function toLines(label: string): string[] {
  const lines = label.split('\n').slice(0, 6).map((l) => (l.length > 60 ? `${l.slice(0, 59)}…` : l));
  return lines.length > 0 ? lines : [''];
}

const S_TEXT = 'fill:var(--text-primary);font-family:var(--font-mono, monospace)';
const S_MUTED = 'fill:var(--text-secondary);font-family:var(--font-mono, monospace)';

function textEl(x: number, y: number, lines: readonly string[], anchor: 'start' | 'middle' | 'end' = 'middle', style = S_TEXT, bold = false): string {
  const lh = 15;
  const y0 = y - ((lines.length - 1) * lh) / 2;
  const spans = lines.map((l, i) => `<tspan x="${f(x)}" y="${f(y0 + i * lh)}">${esc(l)}</tspan>`).join('');
  return `<text text-anchor="${anchor}" dominant-baseline="central" font-size="12"${bold ? ' font-weight="700"' : ''} style="${style}">${spans}</text>`;
}

const DEFS = [
  '<defs>',
  '<marker id="mmd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" style="fill:var(--text-secondary)"/></marker>',
  '<marker id="mmd-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M1,1 L9,5 L1,9" style="fill:none;stroke:var(--text-secondary);stroke-width:1.5"/></marker>',
  '<marker id="mmd-cross" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M2,2 L8,8 M8,2 L2,8" style="fill:none;stroke:var(--text-secondary);stroke-width:1.6"/></marker>',
  '<marker id="mmd-circle" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><circle cx="5" cy="5" r="3.5" style="fill:var(--bg-card);stroke:var(--text-secondary);stroke-width:1.4"/></marker>',
  '</defs>',
].join('');

function wrapSvg(width: number, height: number, body: string): { svg: string; width: number; height: number } {
  const w = Math.max(40, Math.ceil(width));
  const h = Math.max(40, Math.ceil(height));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Mermaid diagram">${DEFS}${body}</svg>`;
  return { svg, width: w, height: h };
}

// ───────────────────────────── 레이어 레이아웃 ─────────────────────────────

type Dir = 'TD' | 'LR' | 'BT' | 'RL';

interface Box {
  w: number;
  h: number;
  x: number;
  y: number;
  shape?: Shape;
}

function layoutGraph(nodes: Box[], edges: readonly { from: number; to: number }[], dir: Dir): { width: number; height: number } {
  const n = nodes.length;
  if (n === 0) return { width: 40, height: 40 };
  const out: number[][] = Array.from({ length: n }, () => []);
  for (const e of edges) if (e.from !== e.to) out[e.from]!.push(e.to);

  // 순환 끊기: DFS 역방향 간선은 뒤집어 DAG로
  const color = new Array<number>(n).fill(0);
  const dag: [number, number][] = [];
  for (let s = 0; s < n; s += 1) {
    if (color[s] !== 0) continue;
    color[s] = 1;
    const stack: { v: number; i: number }[] = [{ v: s, i: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const nb = out[top.v]!;
      if (top.i < nb.length) {
        const w = nb[top.i]!;
        top.i += 1;
        if (color[w] === 0) {
          dag.push([top.v, w]);
          color[w] = 1;
          stack.push({ v: w, i: 0 });
        } else if (color[w] === 1) dag.push([w, top.v]);
        else dag.push([top.v, w]);
      } else {
        color[top.v] = 2;
        stack.pop();
      }
    }
  }

  const preds: number[][] = Array.from({ length: n }, () => []);
  const succs: number[][] = Array.from({ length: n }, () => []);
  const indeg = new Array<number>(n).fill(0);
  for (const [a, b] of dag) {
    succs[a]!.push(b);
    preds[b]!.push(a);
    indeg[b]! += 1;
  }
  const rank = new Array<number>(n).fill(0);
  const queue: number[] = [];
  for (let i = 0; i < n; i += 1) if (indeg[i] === 0) queue.push(i);
  for (let qi = 0; qi < queue.length; qi += 1) {
    const v = queue[qi]!;
    for (const w of succs[v]!) {
      rank[w] = Math.max(rank[w]!, rank[v]! + 1);
      indeg[w]! -= 1;
      if (indeg[w] === 0) queue.push(w);
    }
  }

  const maxRank = Math.max(...rank);
  const layers: number[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (let i = 0; i < n; i += 1) layers[rank[i]!]!.push(i);
  const pos = new Array<number>(n).fill(0);
  const reindex = (): void => layers.forEach((l) => l.forEach((v, i) => { pos[v] = i; }));
  reindex();
  const sweep = (order: number[], nb: number[][]): void => {
    for (const r of order) {
      const layer = layers[r]!;
      const keyed = layer.map((v) => {
        const ns = nb[v]!;
        return { v, key: ns.length > 0 ? ns.reduce((s, u) => s + pos[u]!, 0) / ns.length : pos[v]! };
      });
      keyed.sort((a, b) => a.key - b.key);
      layers[r] = keyed.map((k) => k.v);
      reindex();
    }
  };
  for (let it = 0; it < 4; it += 1) {
    sweep(Array.from({ length: maxRank }, (_, i) => i + 1), preds);
    sweep(Array.from({ length: maxRank }, (_, i) => maxRank - 1 - i), succs);
  }

  const vertical = dir === 'TD' || dir === 'BT';
  const along = (v: number): number => (vertical ? nodes[v]!.h : nodes[v]!.w);
  const across = (v: number): number => (vertical ? nodes[v]!.w : nodes[v]!.h);
  const GAP_L = 56;
  const GAP_N = 36;
  const M = 24;
  const thick = layers.map((l) => Math.max(...l.map(along)));
  const span = layers.map((l) => l.reduce((s, v) => s + across(v), 0) + GAP_N * Math.max(0, l.length - 1));
  const maxSpan = Math.max(...span);
  let p = M;
  layers.forEach((layer, r) => {
    const centerP = p + thick[r]! / 2;
    let c = M + (maxSpan - span[r]!) / 2;
    for (const v of layer) {
      const cc = c + across(v) / 2;
      if (vertical) {
        nodes[v]!.x = cc;
        nodes[v]!.y = centerP;
      } else {
        nodes[v]!.x = centerP;
        nodes[v]!.y = cc;
      }
      c += across(v) + GAP_N;
    }
    p += thick[r]! + GAP_L;
  });
  const primary = p - GAP_L + M;
  const width = vertical ? maxSpan + 2 * M : primary;
  const height = vertical ? primary : maxSpan + 2 * M;
  if (dir === 'BT') for (const b of nodes) b.y = height - b.y;
  if (dir === 'RL') for (const b of nodes) b.x = width - b.x;
  return { width, height };
}

function clip(b: Box, tx: number, ty: number): [number, number] {
  const dx = tx - b.x;
  const dy = ty - b.y;
  if (dx === 0 && dy === 0) return [b.x, b.y];
  const hw = b.w / 2;
  const hh = b.h / 2;
  let s: number;
  if (b.shape === 'circle' || b.shape === 'start' || b.shape === 'end') s = hw / Math.hypot(dx, dy);
  else if (b.shape === 'diamond') s = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
  else s = Math.min(dx === 0 ? Infinity : hw / Math.abs(dx), dy === 0 ? Infinity : hh / Math.abs(dy));
  return [b.x + dx * s, b.y + dy * s];
}

function routeEdge(a: Box, b: Box, offset: number): { d: string; mid: [number, number]; p0: [number, number]; p1: [number, number] } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const cx = (a.x + b.x) / 2 + (-dy / len) * offset * 2;
  const cy = (a.y + b.y) / 2 + (dx / len) * offset * 2;
  const p0 = clip(a, cx, cy);
  const p1 = clip(b, cx, cy);
  return {
    d: `M${f(p0[0])},${f(p0[1])} Q${f(cx)},${f(cy)} ${f(p1[0])},${f(p1[1])}`,
    mid: [0.25 * p0[0] + 0.5 * cx + 0.25 * p1[0], 0.25 * p0[1] + 0.5 * cy + 0.25 * p1[1]],
    p0,
    p1,
  };
}

/** 같은 두 노드 사이 여러 간선을 벌리는 오프셋(정규화된 키 기준). */
function edgeOffsets(edges: readonly { from: number; to: number }[]): number[] {
  const groups = new Map<string, number[]>();
  edges.forEach((e, i) => {
    const k = e.from < e.to ? `${e.from}:${e.to}` : `${e.to}:${e.from}`;
    const g = groups.get(k);
    if (g) g.push(i);
    else groups.set(k, [i]);
  });
  const out = new Array<number>(edges.length).fill(0);
  for (const g of groups.values()) {
    g.forEach((ei, i) => {
      const e = edges[ei]!;
      const sign = e.from <= e.to ? 1 : -1;
      out[ei] = g.length === 1 ? 0 : (i - (g.length - 1) / 2) * 28 * sign;
    });
  }
  return out;
}

// ───────────────────────────── 그래프(flowchart / state) ─────────────────────────────

type Shape = 'rect' | 'round' | 'stadium' | 'circle' | 'diamond' | 'hex' | 'start' | 'end' | 'bar';
type EdgeStyle = 'solid' | 'dotted' | 'thick' | 'hidden';
type Head = 'arrow' | 'none' | 'cross' | 'circle';

interface GNode extends Box {
  id: string;
  label: string;
  shape: Shape;
}

interface GEdge {
  from: number;
  to: number;
  label: string;
  style: EdgeStyle;
  head: Head;
  tail: boolean;
}

class Graph {
  readonly nodes: GNode[] = [];
  readonly edges: GEdge[] = [];
  private readonly index = new Map<string, number>();

  node(id: string, label?: string, shape?: Shape): number {
    const existing = this.index.get(id);
    if (existing !== undefined) {
      const n = this.nodes[existing]!;
      if (label !== undefined) n.label = label;
      if (shape !== undefined) n.shape = shape;
      return existing;
    }
    if (this.nodes.length >= MAX_NODES) throw new MermaidError(`노드 수 상한(${MAX_NODES})을 넘었습니다`);
    this.nodes.push({ id, label: label ?? id, shape: shape ?? 'rect', w: 0, h: 0, x: 0, y: 0 });
    this.index.set(id, this.nodes.length - 1);
    return this.nodes.length - 1;
  }

  edge(e: GEdge): void {
    if (this.edges.length >= MAX_EDGES) throw new MermaidError(`연결선 수 상한(${MAX_EDGES})을 넘었습니다`);
    this.edges.push(e);
  }
}

function sizeNode(n: GNode): void {
  const lines = toLines(n.label);
  const tw = Math.max(...lines.map(textWidth));
  const lh = lines.length * 16;
  switch (n.shape) {
    case 'diamond':
      n.w = Math.max(70, tw * 1.5 + 24);
      n.h = Math.max(50, lh * 1.6 + 24);
      break;
    case 'circle':
      n.w = n.h = Math.max(48, tw + 26, lh + 26);
      break;
    case 'start':
      n.w = n.h = 16;
      break;
    case 'end':
      n.w = n.h = 22;
      break;
    case 'bar':
      n.w = 72;
      n.h = 8;
      break;
    case 'hex':
      n.w = Math.max(76, tw + 48);
      n.h = Math.max(38, lh + 20);
      break;
    default:
      n.w = Math.max(56, tw + 28);
      n.h = Math.max(36, lh + 20);
  }
}

const NODE_STYLE = 'fill:var(--bg-card);stroke:var(--line-strong);stroke-width:1.5';

function drawNode(n: GNode): string {
  const { x, y, w, h } = n;
  const l = x - w / 2;
  const t = y - h / 2;
  let shape: string;
  switch (n.shape) {
    case 'round':
      shape = `<rect x="${f(l)}" y="${f(t)}" width="${f(w)}" height="${f(h)}" rx="10" style="${NODE_STYLE}"/>`;
      break;
    case 'stadium':
      shape = `<rect x="${f(l)}" y="${f(t)}" width="${f(w)}" height="${f(h)}" rx="${f(h / 2)}" style="${NODE_STYLE}"/>`;
      break;
    case 'circle':
      shape = `<circle cx="${f(x)}" cy="${f(y)}" r="${f(w / 2)}" style="${NODE_STYLE}"/>`;
      break;
    case 'diamond':
      shape = `<polygon points="${f(x)},${f(t)} ${f(l + w)},${f(y)} ${f(x)},${f(t + h)} ${f(l)},${f(y)}" style="${NODE_STYLE}"/>`;
      break;
    case 'hex': {
      const k = Math.min(18, w / 4);
      shape = `<polygon points="${f(l + k)},${f(t)} ${f(l + w - k)},${f(t)} ${f(l + w)},${f(y)} ${f(l + w - k)},${f(t + h)} ${f(l + k)},${f(t + h)} ${f(l)},${f(y)}" style="${NODE_STYLE}"/>`;
      break;
    }
    case 'start':
      return `<circle cx="${f(x)}" cy="${f(y)}" r="${f(w / 2)}" style="fill:var(--text-primary);stroke:none"/>`;
    case 'end':
      return `<circle cx="${f(x)}" cy="${f(y)}" r="${f(w / 2)}" style="fill:none;stroke:var(--text-primary);stroke-width:1.5"/><circle cx="${f(x)}" cy="${f(y)}" r="${f(w / 2 - 5)}" style="fill:var(--text-primary);stroke:none"/>`;
    case 'bar':
      return `<rect x="${f(l)}" y="${f(t)}" width="${f(w)}" height="${f(h)}" rx="2" style="fill:var(--text-primary);stroke:none"/>`;
    default:
      shape = `<rect x="${f(l)}" y="${f(t)}" width="${f(w)}" height="${f(h)}" rx="3" style="${NODE_STYLE}"/>`;
  }
  return shape + textEl(x, y, toLines(n.label));
}

function headMarker(h: Head): string {
  return h === 'arrow' ? 'url(#mmd-arrow)' : h === 'cross' ? 'url(#mmd-cross)' : h === 'circle' ? 'url(#mmd-circle)' : '';
}

function renderGraph(g: Graph, dir: Dir, kind: MermaidKind): MermaidResult {
  g.nodes.forEach(sizeNode);
  const { width, height } = layoutGraph(g.nodes, g.edges, dir);
  const offsets = edgeOffsets(g.edges);
  const parts: string[] = [];
  const labels: string[] = [];
  let extraRight = 0;
  g.edges.forEach((e, i) => {
    if (e.style === 'hidden') return;
    const a = g.nodes[e.from]!;
    const b = g.nodes[e.to]!;
    const stroke = e.style === 'thick' ? 'stroke-width:3' : 'stroke-width:1.5';
    const dash = e.style === 'dotted' ? ';stroke-dasharray:4 4' : '';
    const style = `fill:none;stroke:var(--text-secondary);${stroke}${dash}`;
    const marker = headMarker(e.head);
    const markerStart = e.tail ? ' marker-start="url(#mmd-arrow)"' : '';
    const markerEnd = marker ? ` marker-end="${marker}"` : '';
    let d: string;
    let mid: [number, number];
    if (e.from === e.to) {
      const rx = a.x + a.w / 2;
      d = `M${f(rx)},${f(a.y - 8)} C${f(rx + 34)},${f(a.y - 30)} ${f(rx + 34)},${f(a.y + 30)} ${f(rx)},${f(a.y + 8)}`;
      mid = [rx + 30, a.y];
      extraRight = Math.max(extraRight, 60 + (e.label ? textWidth(e.label) : 0));
    } else {
      const r = routeEdge(a, b, offsets[i]!);
      d = r.d;
      mid = r.mid;
    }
    parts.push(`<path d="${d}" style="${style}"${markerStart}${markerEnd}/>`);
    if (e.label) {
      const lines = toLines(e.label);
      const lw = Math.max(...lines.map(textWidth)) + 10;
      const lhh = lines.length * 15 + 6;
      labels.push(`<rect x="${f(mid[0] - lw / 2)}" y="${f(mid[1] - lhh / 2)}" width="${f(lw)}" height="${f(lhh)}" rx="3" style="fill:var(--bg-elevated);stroke:none"/>${textEl(mid[0], mid[1], lines, 'middle', S_MUTED)}`);
    }
  });
  const body = parts.join('') + g.nodes.map(drawNode).join('') + labels.join('');
  const w = wrapSvg(width + extraRight, height, body);
  return { ok: true, kind, svg: w.svg, width: w.width, height: w.height, nodeCount: g.nodes.length, edgeCount: g.edges.filter((e) => e.style !== 'hidden').length };
}

// ───── flowchart 파서

const ID_RE = /^[A-Za-z0-9_\u0080-￿][A-Za-z0-9_\u0080-￿.]*/;
const OPENERS: readonly (readonly [string, string, Shape])[] = [
  ['(((', ')))', 'circle'],
  ['((', '))', 'circle'],
  ['([', '])', 'stadium'],
  ['[[', ']]', 'rect'],
  ['[(', ')]', 'rect'],
  ['{{', '}}', 'hex'],
  ['[/', '/]', 'rect'],
  ['[\\', '\\]', 'rect'],
  ['(', ')', 'round'],
  ['[', ']', 'rect'],
  ['{', '}', 'diamond'],
  ['>', ']', 'rect'],
];

function parseNode(s: string, pos: number, g: Graph): { idx: number; pos: number } | null {
  const m = ID_RE.exec(s.slice(pos));
  if (!m) return null;
  const id = m[0].replace(/\.+$/, '');
  let p = pos + id.length;
  let label: string | undefined;
  let shape: Shape | undefined;
  for (const [open, close, sh] of OPENERS) {
    if (!s.startsWith(open, p)) continue;
    const start = p + open.length;
    let end: number;
    if (s[start] === '"') {
      const q = s.indexOf('"', start + 1);
      end = q < 0 ? -1 : s.indexOf(close, q + 1);
    } else {
      end = s.indexOf(close, start);
    }
    if (end < 0) continue;
    label = cleanLabel(s.slice(start, end));
    shape = sh;
    p = end + close.length;
    break;
  }
  const cls = /^:::[\w-]+/.exec(s.slice(p));
  if (cls) p += cls[0].length;
  return { idx: g.node(id, label, shape), pos: p };
}

function parseArrow(rest: string): { len: number; style: EdgeStyle; head: Head; tail: boolean; label: string } | null {
  let m: RegExpExecArray | null;
  const headOf = (tok: string): Head => (tok.endsWith('>') ? 'arrow' : tok.endsWith('x') ? 'cross' : tok.endsWith('o') ? 'circle' : 'none');
  if ((m = /^--\s+(.+?)\s+(-->|---|--x|--o)(?=\s|$)/.exec(rest))) return { len: m[0].length, style: 'solid', head: headOf(m[2]!), tail: false, label: cleanLabel(m[1]!) };
  if ((m = /^==\s+(.+?)\s+(==>|===)(?=\s|$)/.exec(rest))) return { len: m[0].length, style: 'thick', head: headOf(m[2]!), tail: false, label: cleanLabel(m[1]!) };
  if ((m = /^-\.\s+(.+?)\s+(\.->|\.-)(?=\s|$)/.exec(rest))) return { len: m[0].length, style: 'dotted', head: headOf(m[2]!), tail: false, label: cleanLabel(m[1]!) };
  let style: EdgeStyle;
  let head: Head;
  let tail = false;
  if ((m = /^(<)?-\.+-(>)?/.exec(rest))) {
    style = 'dotted';
    head = m[2] ? 'arrow' : 'none';
    tail = Boolean(m[1]);
  } else if ((m = /^(<)?={2,}(>)?/.exec(rest))) {
    style = 'thick';
    head = m[2] ? 'arrow' : 'none';
    tail = Boolean(m[1]);
  } else if ((m = /^~~~+/.exec(rest))) {
    style = 'hidden';
    head = 'none';
  } else if ((m = /^(<)?-{2,}(>|[xo](?=[\s|]|$))?/.exec(rest))) {
    style = 'solid';
    head = m[2] ? headOf(m[2]) : 'none';
    tail = Boolean(m[1]);
  } else return null;
  let len = m[0].length;
  let label = '';
  const lm = /^\s*\|([^|]*)\|/.exec(rest.slice(len));
  if (lm) {
    label = cleanLabel(lm[1] ?? '');
    len += lm[0].length;
  }
  return { len, style, head, tail, label };
}

const FLOW_IGNORED = /^(subgraph|end|direction|classDef|class|style|linkStyle|click|accTitle|accDescr|title)\b/i;

function parseFlowLine(raw: string, g: Graph): boolean {
  const s = raw.replace(/;+\s*$/, '').trim();
  if (s === '' || FLOW_IGNORED.test(s)) return true;
  let pos = 0;
  let prev: number[] | null = null;
  let pending: ReturnType<typeof parseArrow> = null;
  let parsedAny = false;
  for (;;) {
    while (s[pos] === ' ') pos += 1;
    const group: number[] = [];
    for (;;) {
      const nd = parseNode(s, pos, g);
      if (!nd) return parsedAny;
      group.push(nd.idx);
      pos = nd.pos;
      parsedAny = true;
      while (s[pos] === ' ') pos += 1;
      if (s[pos] === '&') {
        pos += 1;
        while (s[pos] === ' ') pos += 1;
        continue;
      }
      break;
    }
    if (prev && pending) {
      for (const a of prev) for (const b of group) g.edge({ from: a, to: b, label: pending.label, style: pending.style, head: pending.head, tail: pending.tail });
    }
    prev = group;
    if (pos >= s.length) return true;
    pending = parseArrow(s.slice(pos));
    if (!pending) return true;
    pos += pending.len;
  }
}

function toDir(d: string | undefined, fallback: Dir): Dir {
  switch ((d ?? '').toUpperCase()) {
    case 'LR': return 'LR';
    case 'RL': return 'RL';
    case 'BT': return 'BT';
    case 'TD':
    case 'TB': return 'TD';
    default: return fallback;
  }
}

function renderFlowchart(lines: readonly string[], dirToken: string | undefined): MermaidResult {
  const g = new Graph();
  for (const line of lines) parseFlowLine(line, g);
  if (g.nodes.length === 0) return { ok: false, supported: true, reason: '플로차트에서 노드를 찾지 못했습니다' };
  return renderGraph(g, toDir(dirToken, 'TD'), 'flowchart');
}

// ───── stateDiagram 파서

function renderState(lines: readonly string[]): MermaidResult {
  const g = new Graph();
  let dir: Dir = 'TD';
  let inNote = false;
  const SID = '(\\[\\*\\]|[\\w.\\u0080-\\uffff-]+)';
  const trans = new RegExp(`^${SID}\\s*-->\\s*${SID}\\s*(?::\\s*(.*))?$`);
  const stateId = (tok: string, asTarget: boolean): number => (tok === '[*]' ? (asTarget ? g.node('__end', '', 'end') : g.node('__start', '', 'start')) : g.node(tok));
  for (const line of lines) {
    if (inNote) {
      if (/^end\s+note$/i.test(line)) inNote = false;
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = /^direction\s+(\w+)/i.exec(line))) dir = toDir(m[1], dir);
    else if (/^note\b/i.test(line)) {
      if (!line.includes(':')) inNote = true;
    } else if (line === '}' || line === '--' || /^(classDef|class|style|accTitle|accDescr|title)\b/i.test(line)) continue;
    else if ((m = /^state\s+"([^"]*)"\s+as\s+([\w.\u0080-￿-]+)/i.exec(line))) g.node(m[2]!, cleanLabel(m[1]!), 'round');
    else if ((m = /^state\s+([\w.\u0080-￿-]+)\s*<<\s*(choice|fork|join)\s*>>/i.exec(line))) g.node(m[1]!, m[2]!.toLowerCase() === 'choice' ? '' : '', m[2]!.toLowerCase() === 'choice' ? 'diamond' : 'bar');
    else if ((m = /^state\s+([\w.\u0080-￿-]+)\s*\{?\s*$/i.exec(line))) g.node(m[1]!, undefined, 'round');
    else if ((m = trans.exec(line))) {
      const a = stateId(m[1]!, false);
      const b = stateId(m[2]!, true);
      g.edge({ from: a, to: b, label: cleanLabel(m[3] ?? ''), style: 'solid', head: 'arrow', tail: false });
    } else if ((m = /^([\w.\u0080-￿-]+)\s*:\s*(.+)$/.exec(line))) {
      const idx = g.node(m[1]!);
      const n = g.nodes[idx]!;
      n.label = n.label === n.id ? `${n.id}\n${cleanLabel(m[2]!)}` : `${n.label}\n${cleanLabel(m[2]!)}`;
    } else if ((m = /^([\w.\u0080-￿-]+)$/.exec(line))) g.node(m[1]!);
  }
  for (const n of g.nodes) if (n.shape === 'rect') n.shape = 'round';
  if (g.nodes.length === 0) return { ok: false, supported: true, reason: '상태 다이어그램에서 상태를 찾지 못했습니다' };
  return renderGraph(g, dir, 'state');
}

// ───────────────────────────── sequenceDiagram ─────────────────────────────

interface SeqMsg { t: 'msg'; from: number; to: number; text: string; dashed: boolean; head: 'arrow' | 'open' | 'cross' }
interface SeqNote { t: 'note'; a: number; b: number; side: 'over' | 'left' | 'right'; text: string }
interface SeqBlockStart { t: 'start'; kind: string; label: string }
interface SeqDivider { t: 'divider'; label: string }
interface SeqBlockEnd { t: 'end' }
type SeqItem = SeqMsg | SeqNote | SeqBlockStart | SeqDivider | SeqBlockEnd;

function renderSequence(lines: readonly string[]): MermaidResult {
  const parts: { id: string; label: string }[] = [];
  const index = new Map<string, number>();
  const ensure = (id: string, label?: string): number => {
    const ex = index.get(id);
    if (ex !== undefined) {
      if (label !== undefined) parts[ex]!.label = label;
      return ex;
    }
    if (parts.length >= 30) throw new MermaidError('참여자 수 상한(30)을 넘었습니다');
    parts.push({ id, label: label ?? id });
    index.set(id, parts.length - 1);
    return parts.length - 1;
  };
  const items: SeqItem[] = [];
  const MSG = /^([\w.\u0080-￿]+)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*[+-]?\s*([\w.\u0080-￿]+)\s*(?::\s*(.*))?$/;
  for (const line of lines) {
    let m: RegExpExecArray | null;
    if ((m = /^(?:participant|actor)\s+([\w.\u0080-￿]+)(?:\s+as\s+(.+))?$/i.exec(line))) ensure(m[1]!, m[2] ? cleanLabel(m[2]) : undefined);
    else if ((m = /^note\s+(over|left of|right of)\s+([\w.\u0080-￿]+)(?:\s*,\s*([\w.\u0080-￿]+))?\s*:\s*(.*)$/i.exec(line))) {
      const side = m[1]!.toLowerCase().startsWith('over') ? 'over' : m[1]!.toLowerCase().startsWith('left') ? 'left' : 'right';
      const a = ensure(m[2]!);
      const b = m[3] ? ensure(m[3]) : a;
      items.push({ t: 'note', a, b, side, text: cleanLabel(m[4] ?? '') });
    } else if ((m = /^(loop|alt|opt|par|critical|break|rect)\b\s*(.*)$/i.exec(line))) items.push({ t: 'start', kind: m[1]!.toLowerCase(), label: cleanLabel(m[2] ?? '') });
    else if ((m = /^(else|and|option)\b\s*(.*)$/i.exec(line))) items.push({ t: 'divider', label: cleanLabel(m[2] ?? '') });
    else if (/^end$/i.test(line)) items.push({ t: 'end' });
    else if ((m = MSG.exec(line))) {
      const op = m[2]!;
      items.push({
        t: 'msg',
        from: ensure(m[1]!),
        to: ensure(m[3]!),
        text: cleanLabel(m[4] ?? ''),
        dashed: op.startsWith('--'),
        head: op.endsWith('x') ? 'cross' : op.endsWith(')') || op === '->' || op === '-->' ? 'open' : 'arrow',
      });
    }
    if (items.length > MAX_EDGES * 2) throw new MermaidError('메시지 수 상한을 넘었습니다');
  }
  if (parts.length === 0) return { ok: false, supported: true, reason: '시퀀스 다이어그램에서 참여자를 찾지 못했습니다' };

  const pw = parts.map((p) => Math.max(90, textWidth(p.label) + 28));
  const gap = parts.slice(1).map((_p, i) => (pw[i]! + pw[i + 1]!) / 2 + 24);
  for (const it of items) {
    if (it.t !== 'msg' || it.from === it.to) continue;
    const lo = Math.min(it.from, it.to);
    const hi = Math.max(it.from, it.to);
    const need = (textWidth(it.text) + 40) / (hi - lo);
    for (let k = lo; k < hi; k += 1) gap[k] = Math.max(gap[k]!, need);
  }
  const MX = 30;
  const xs: number[] = [MX + pw[0]! / 2];
  for (let i = 1; i < parts.length; i += 1) xs.push(xs[i - 1]! + gap[i - 1]!);
  const BOX_H = 34;
  let y = 20 + BOX_H + 26;
  let maxX = xs[xs.length - 1]! + pw[pw.length - 1]! / 2;
  const body: string[] = [];
  const frames: { kind: string; label: string; y0: number; dividers: { y: number; label: string }[] }[] = [];
  const frameRects: string[] = [];
  const lx0 = xs[0]! - 20;
  const lx1 = xs[xs.length - 1]! + 20;
  for (const it of items) {
    if (it.t === 'msg') {
      const x1 = xs[it.from]!;
      const x2 = xs[it.to]!;
      const dash = it.dashed ? ';stroke-dasharray:5 4' : '';
      const mk = it.head === 'cross' ? 'url(#mmd-cross)' : it.head === 'open' ? 'url(#mmd-open)' : 'url(#mmd-arrow)';
      const st = `fill:none;stroke:var(--text-secondary);stroke-width:1.5${dash}`;
      if (it.from === it.to) {
        body.push(`<path d="M${f(x1)},${f(y)} C${f(x1 + 46)},${f(y)} ${f(x1 + 46)},${f(y + 22)} ${f(x1)},${f(y + 22)}" style="${st}" marker-end="${mk}"/>`);
        if (it.text) body.push(textEl(x1 + 52, y + 11, toLines(it.text).slice(0, 1), 'start', S_MUTED));
        maxX = Math.max(maxX, x1 + 56 + textWidth(it.text));
        y += 44;
      } else {
        body.push(`<path d="M${f(x1)},${f(y)} L${f(x2)},${f(y)}" style="${st}" marker-end="${mk}"/>`);
        if (it.text) body.push(textEl((x1 + x2) / 2, y - 10, toLines(it.text).slice(0, 1), 'middle', S_MUTED));
        y += 36;
      }
    } else if (it.t === 'note') {
      const lines = toLines(it.text);
      const tw = Math.max(...lines.map(textWidth)) + 20;
      const h = lines.length * 15 + 12;
      let x0: number;
      let w = tw;
      if (it.side === 'over') {
        const ca = (xs[it.a]! + xs[it.b]!) / 2;
        w = Math.max(tw, Math.abs(xs[it.b]! - xs[it.a]!) + 40);
        x0 = ca - w / 2;
      } else if (it.side === 'left') x0 = xs[it.a]! - 12 - tw;
      else x0 = xs[it.a]! + 12;
      maxX = Math.max(maxX, x0 + w);
      body.push(`<rect x="${f(x0)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="3" style="fill:var(--accent-soft);stroke:var(--line-strong);stroke-width:1"/>${textEl(x0 + w / 2, y + h / 2, lines)}`);
      y += h + 12;
    } else if (it.t === 'start') {
      frames.push({ kind: it.kind, label: it.label, y0: y, dividers: [] });
      y += 28;
    } else if (it.t === 'divider') {
      const fr = frames[frames.length - 1];
      if (fr) fr.dividers.push({ y, label: it.label });
      y += 24;
    } else {
      const fr = frames.pop();
      if (fr) {
        const inset = frames.length * 8;
        const x0 = lx0 + inset;
        const w = lx1 - lx0 - inset * 2;
        const h = y + 6 - fr.y0;
        const tab = `${fr.kind}${fr.label ? ` [${fr.label}]` : ''}`;
        let svg = `<rect x="${f(x0)}" y="${f(fr.y0)}" width="${f(w)}" height="${f(h)}" rx="3" style="fill:none;stroke:var(--line-strong);stroke-width:1;stroke-dasharray:6 3"/>`;
        svg += `<rect x="${f(x0)}" y="${f(fr.y0)}" width="${f(Math.min(w, textWidth(tab) + 16))}" height="18" rx="3" style="fill:var(--bg-elevated);stroke:var(--line-strong);stroke-width:1"/>`;
        svg += textEl(x0 + 8, fr.y0 + 9, [tab], 'start', S_MUTED);
        for (const d of fr.dividers) {
          svg += `<path d="M${f(x0)},${f(d.y)} L${f(x0 + w)},${f(d.y)}" style="fill:none;stroke:var(--line-strong);stroke-width:1;stroke-dasharray:6 3"/>`;
          if (d.label) svg += textEl(x0 + 8, d.y + 10, [`[${d.label}]`], 'start', S_MUTED);
        }
        frameRects.push(svg);
      }
      y += 14;
    }
  }
  while (frames.length > 0) {
    // 닫히지 않은 블록은 마지막 행에서 닫는다
    const fr = frames.pop()!;
    const inset = frames.length * 8;
    frameRects.push(`<rect x="${f(lx0 + inset)}" y="${f(fr.y0)}" width="${f(lx1 - lx0 - inset * 2)}" height="${f(y + 6 - fr.y0)}" rx="3" style="fill:none;stroke:var(--line-strong);stroke-width:1;stroke-dasharray:6 3"/>${textEl(lx0 + inset + 8, fr.y0 + 9, [fr.kind], 'start', S_MUTED)}`);
  }
  const bottom = y + 6;
  const life: string[] = [];
  const boxes: string[] = [];
  parts.forEach((p, i) => {
    const x = xs[i]!;
    life.push(`<path d="M${f(x)},${f(20 + BOX_H)} L${f(x)},${f(bottom)}" style="fill:none;stroke:var(--line-strong);stroke-width:1;stroke-dasharray:4 4"/>`);
    for (const by of [20, bottom]) {
      boxes.push(`<rect x="${f(x - pw[i]! / 2)}" y="${f(by)}" width="${f(pw[i]!)}" height="${BOX_H}" rx="4" style="${NODE_STYLE}"/>${textEl(x, by + BOX_H / 2, [p.label.length > 40 ? `${p.label.slice(0, 39)}…` : p.label], 'middle', S_TEXT, true)}`);
    }
  });
  const total = wrapSvg(maxX + MX, bottom + BOX_H + 20, life.join('') + frameRects.join('') + body.join('') + boxes.join(''));
  return { ok: true, kind: 'sequence', svg: total.svg, width: total.width, height: total.height, nodeCount: parts.length, edgeCount: items.filter((i) => i.t === 'msg').length };
}

// ───────────────────────────── erDiagram ─────────────────────────────

interface ErAttr { type: string; name: string; keys: string }
interface ErEntity { name: string; attrs: ErAttr[]; extra: number; w: number; h: number; x: number; y: number; typeW: number }

function cardLabel(tok: string): string {
  const many = tok.includes('{') || tok.includes('}');
  if (many) return tok.includes('o') ? '0..*' : '1..*';
  return tok.includes('o') ? '0..1' : '1';
}

function renderEr(lines: readonly string[]): MermaidResult {
  const ents: ErEntity[] = [];
  const index = new Map<string, number>();
  const ensure = (raw: string): number => {
    const name = raw.replace(/^"|"$/g, '');
    const ex = index.get(name);
    if (ex !== undefined) return ex;
    if (ents.length >= 60) throw new MermaidError('엔터티 수 상한(60)을 넘었습니다');
    ents.push({ name, attrs: [], extra: 0, w: 0, h: 0, x: 0, y: 0, typeW: 0 });
    index.set(name, ents.length - 1);
    return ents.length - 1;
  };
  const rels: { from: number; to: number; label: string; fromCard: string; toCard: string; dashed: boolean }[] = [];
  const REL = /^("[^"]+"|[\w.\u0080-￿-]+)\s+([|o}{]{2})(--|\.\.)([|o}{]{2})\s+("[^"]+"|[\w.\u0080-￿-]+)\s*(?::\s*(.*))?$/;
  let current: ErEntity | null = null;
  for (const line of lines) {
    let m: RegExpExecArray | null;
    if (current) {
      if (line === '}') {
        current = null;
        continue;
      }
      const toks = line.split(/\s+/);
      if (toks.length >= 2) {
        if (current.attrs.length >= 30) current.extra += 1;
        else {
          const keys = toks[2] !== undefined && /^(PK|FK|UK)(\s*,\s*(PK|FK|UK))*,?$/i.test(toks[2]) ? toks[2]!.toUpperCase() : '';
          current.attrs.push({ type: toks[0]!, name: toks[1]!, keys });
        }
      }
      continue;
    }
    if ((m = /^("[^"]+"|[\w.\u0080-￿-]+)\s*\{\s*$/.exec(line))) current = ents[ensure(m[1]!)]!;
    else if ((m = REL.exec(line))) {
      rels.push({ from: ensure(m[1]!), to: ensure(m[5]!), label: cleanLabel(m[6] ?? ''), fromCard: cardLabel(m[2]!), toCard: cardLabel(m[4]!), dashed: m[3] === '..' });
      if (rels.length > MAX_EDGES) throw new MermaidError(`관계 수 상한(${MAX_EDGES})을 넘었습니다`);
    } else if ((m = /^("[^"]+"|[\w.\u0080-￿-]+)$/.exec(line))) ensure(m[1]!);
  }
  if (ents.length === 0) return { ok: false, supported: true, reason: 'ER 다이어그램에서 엔터티를 찾지 못했습니다' };

  const ROW = 20;
  for (const e of ents) {
    e.typeW = Math.max(0, ...e.attrs.map((a) => textWidth(a.type))) + 10;
    const rowW = Math.max(0, ...e.attrs.map((a) => e.typeW + textWidth(a.name) + (a.keys ? textWidth(a.keys) + 24 : 0)));
    e.w = Math.max(120, textWidth(e.name) + 28, rowW + 24);
    e.h = 28 + Math.max(1, e.attrs.length + (e.extra > 0 ? 1 : 0)) * ROW;
  }
  const { width, height } = layoutGraph(ents, rels, 'LR');
  const offsets = edgeOffsets(rels);
  const lines2: string[] = [];
  const labels: string[] = [];
  rels.forEach((r, i) => {
    const a = ents[r.from]!;
    const b = ents[r.to]!;
    if (r.from === r.to) {
      const rx = a.x + a.w / 2;
      lines2.push(`<path d="M${f(rx)},${f(a.y - 10)} C${f(rx + 40)},${f(a.y - 34)} ${f(rx + 40)},${f(a.y + 34)} ${f(rx)},${f(a.y + 10)}" style="fill:none;stroke:var(--text-secondary);stroke-width:1.5"/>`);
      if (r.label) labels.push(textEl(rx + 46, a.y, [r.label], 'start', S_MUTED));
      return;
    }
    const route = routeEdge(a, b, offsets[i]!);
    lines2.push(`<path d="${route.d}" style="fill:none;stroke:var(--text-secondary);stroke-width:1.5${r.dashed ? ';stroke-dasharray:5 4' : ''}"/>`);
    const near = (p: [number, number], q: [number, number]): [number, number] => {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return [p[0] + ((q[0] - p[0]) / d) * 18, p[1] + ((q[1] - p[1]) / d) * 18 - 8];
    };
    const c0 = near(route.p0, route.mid);
    const c1 = near(route.p1, route.mid);
    labels.push(textEl(c0[0], c0[1], [r.fromCard], 'middle', S_MUTED), textEl(c1[0], c1[1], [r.toCard], 'middle', S_MUTED));
    if (r.label) {
      const lw = textWidth(r.label) + 10;
      labels.push(`<rect x="${f(route.mid[0] - lw / 2)}" y="${f(route.mid[1] - 10)}" width="${f(lw)}" height="20" rx="3" style="fill:var(--bg-elevated);stroke:none"/>${textEl(route.mid[0], route.mid[1], [r.label.length > 40 ? `${r.label.slice(0, 39)}…` : r.label], 'middle', S_MUTED)}`);
    }
  });
  const boxes = ents.map((e) => {
    const l = e.x - e.w / 2;
    const t = e.y - e.h / 2;
    let s = `<rect x="${f(l)}" y="${f(t)}" width="${f(e.w)}" height="${f(e.h)}" rx="4" style="${NODE_STYLE}"/>`;
    s += `<rect x="${f(l)}" y="${f(t)}" width="${f(e.w)}" height="28" rx="4" style="fill:var(--accent-soft);stroke:var(--line-strong);stroke-width:1.5"/>`;
    s += textEl(e.x, t + 14, [e.name.length > 40 ? `${e.name.slice(0, 39)}…` : e.name], 'middle', S_TEXT, true);
    e.attrs.forEach((a, i) => {
      const ry = t + 28 + i * ROW + ROW / 2;
      s += textEl(l + 10, ry, [a.type], 'start', S_MUTED) + textEl(l + 10 + e.typeW, ry, [a.name], 'start', S_TEXT);
      if (a.keys) s += textEl(l + e.w - 10, ry, [a.keys], 'end', 'fill:var(--accent);font-family:var(--font-mono, monospace)');
    });
    if (e.extra > 0) s += textEl(l + 10, t + 28 + e.attrs.length * ROW + ROW / 2, [`… +${e.extra}`], 'start', S_MUTED);
    return s;
  });
  const out = wrapSvg(width + 40, height, lines2.join('') + boxes.join('') + labels.join(''));
  return { ok: true, kind: 'er', svg: out.svg, width: out.width, height: out.height, nodeCount: ents.length, edgeCount: rels.length };
}

// ───────────────────────────── 진입점 ─────────────────────────────

function preprocess(src: string): string[] {
  const text = src.replace(/\r\n?/g, '\n').replace(/^﻿/, '').replace(/^\s*---\n[\s\S]*?\n---[ \t]*\n/, '');
  return text
    .split('\n')
    .map((l) => l.replace(/%%.*$/, '').trim())
    .filter((l) => l.length > 0);
}

export function renderMermaidToSvg(source: string): MermaidResult {
  if (typeof source !== 'string' || source.trim() === '') return { ok: false, supported: false, reason: '빈 입력입니다' };
  if (source.length > MERMAID_MAX_SOURCE_CHARS) return { ok: false, supported: false, reason: `입력이 상한(${MERMAID_MAX_SOURCE_CHARS.toLocaleString('en-US')}자)을 넘어 원문으로 표시합니다` };
  const lines = preprocess(source);
  const header = lines[0];
  if (!header) return { ok: false, supported: false, reason: '빈 입력입니다' };
  try {
    let m: RegExpExecArray | null;
    if ((m = /^(?:flowchart|graph)\b[ \t]*(TD|TB|LR|RL|BT)?[ \t]*;?[ \t]*(.*)$/i.exec(header))) {
      const rest = (m[2] ?? '').trim();
      return renderFlowchart(rest ? [rest, ...lines.slice(1)] : lines.slice(1), m[1]);
    }
    if (/^sequenceDiagram\b/i.test(header)) return renderSequence(lines.slice(1));
    if (/^stateDiagram(?:-v2)?\b/i.test(header)) return renderState(lines.slice(1));
    if (/^erDiagram\b/i.test(header)) return renderEr(lines.slice(1));
  } catch (e) {
    if (e instanceof MermaidError) return { ok: false, supported: true, reason: e.message };
    return { ok: false, supported: true, reason: '다이어그램을 그리는 중 오류가 발생했습니다' };
  }
  const token = (/^[\w-]{1,30}/.exec(header)?.[0] ?? '').replace(/[^\w-]/g, '');
  return { ok: false, supported: false, reason: `지원하지 않는 다이어그램 유형${token ? `(${token})` : ''}입니다 — 원문 코드를 표시합니다` };
}
