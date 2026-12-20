/**
 * TASK-175(DEC-142 · DEC-143 · TASK-087 후속): 승인 묶음 순수 로직 · 승인 묶음 카드 SSR ·
 * 인계 브리핑 16 KiB 문구 정합 · Composer 이미지 순번 배지(#1, #2) · NativeChatView 전송됨 표시 ·
 * CSS HEX 0건 · TSX 인라인 style 0건 정적 검사.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ApprovalKind, ApprovalRequestedEvent, ProtocolGateId } from '../../../contracts/protocol-engine';
import { Composer } from '../../../src/renderer/components/session/Composer';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import {
  CRITICAL_BUNDLE_MARKERS,
  LOCKED_BUNDLE_GATES,
  applyBundleDecision,
  bundleApprovalIds,
  classifyApprovalCommand,
  groupOpenApprovals,
  isBundleableApproval,
  summarizeApprovalBundle,
} from '../../../src/renderer/logic/approval-bundle';
import { HANDOVER_BRIEF_LIMIT_LABEL, HANDOVER_TRUNCATED_MARK, emptyChatView, summarizeHandover, type ApprovalViewItem, type ChatView } from '../../../src/renderer/logic/chat-stream';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const noop = () => undefined;
const AT = '2026-12-17T23:00:00.000Z';

function ev(approvalId: string, over: Partial<ApprovalRequestedEvent> = {}): ApprovalRequestedEvent {
  return {
    type: 'approval.requested',
    sessionId: 's1',
    seq: 1,
    at: AT,
    turnId: 't1',
    approvalId,
    toolCallId: null,
    toolName: 'Bash',
    kind: 'command' as ApprovalKind,
    title: `명령 ${approvalId}`,
    detail: 'npm test',
    changes: [],
    allowed: ['allow-once', 'deny'] as const,
    gateRules: ['G-03'] as const,
    ...over,
  };
}

function openApproval(approvalId: string, over: Partial<ApprovalViewItem> = {}): ApprovalViewItem {
  return {
    kind: 'approval',
    id: `ap:t1:${approvalId}`,
    at: AT,
    turnId: 't1',
    approvalId,
    approvalKind: 'command',
    title: `명령 ${approvalId}`,
    detail: 'npm test',
    toolName: 'Bash',
    changes: [],
    allowed: ['allow-once', 'deny'],
    gateRules: ['G-03'],
    outcome: null,
    ...over,
  };
}

describe('REQ-1 isBundleableApproval — 묶기 가능 판정', () => {
  it('일반 승인(command·file-change·tool)만 묶을 수 있다', () => {
    expect(isBundleableApproval(ev('a1', { kind: 'command' }))).toBe(true);
    expect(isBundleableApproval(ev('a2', { kind: 'file-change' }))).toBe(true);
    expect(isBundleableApproval(ev('a3', { kind: 'tool' }))).toBe(true);
  });

  it('question·permissions는 절대 묶지 않는다', () => {
    expect(isBundleableApproval(ev('q1', { kind: 'question' }))).toBe(false);
    expect(isBundleableApproval(ev('p1', { kind: 'permissions' }))).toBe(false);
  });

  it('allowed에 allow-once가 없으면 묶지 않는다', () => {
    expect(isBundleableApproval(ev('a1', { allowed: ['allow-session', 'deny'] }))).toBe(false);
    expect(isBundleableApproval(ev('a2', { allowed: ['deny', 'cancel'] }))).toBe(false);
  });

  it.each(['G-05', 'G-06', 'G-08', 'G-09', 'G-10', 'G-18', 'G-19'] as const)('잠금·치명 게이트 %s가 1개라도 있으면 묶지 않는다', (gate: ProtocolGateId) => {
    expect(LOCKED_BUNDLE_GATES).toContain(gate);
    expect(isBundleableApproval(ev('a1', { gateRules: ['G-03', gate] }))).toBe(false);
  });

  it.each([...CRITICAL_BUNDLE_MARKERS])('웹 오염·치명 표시 "%s"가 제목/본문에 있으면 묶지 않는다', (marker) => {
    expect(isBundleableApproval(ev('a1', { title: `작업 ${marker}` }))).toBe(false);
    expect(isBundleableApproval(ev('a2', { detail: `detail: ${marker}` }))).toBe(false);
  });
});

describe('REQ-1 groupOpenApprovals — 같은 턴 묶음·다른 턴 분리·치명 개별 유지', () => {
  it('같은 턴의 일반 승인 3건 → 1개 bundle + 한국어 1줄 요약', () => {
    const units = groupOpenApprovals([
      ev('a1', { title: '테스트', detail: 'npx vitest run' }),
      ev('a2', { title: '타입 검사', detail: 'npx tsc -p tsconfig.json --noEmit' }),
      ev('a3', { title: '테스트2', detail: 'npm test' }),
    ]);
    expect(units).toHaveLength(1);
    const unit = units[0]!;
    expect(unit.kind).toBe('bundle');
    if (unit.kind === 'bundle') {
      expect(unit.turnId).toBe('t1');
      expect(unit.items.map((item) => item.approvalId)).toEqual(['a1', 'a2', 'a3']);
      expect(unit.summary).toBe('테스트·검증 명령 3건');
      expect(unit.key).toBe('bundle:t1');
    }
  });

  it('서로 다른 turnId 승인은 절대 묶이지 않는다(각각 single)', () => {
    const units = groupOpenApprovals([
      ev('a1', { turnId: 't1' }),
      ev('a2', { turnId: 't2' }),
      ev('a3', { turnId: 't1' }), // t1은 2건이지만 t2가 사이에 있어도 같은 턴끼리만 묶는다
    ]);
    expect(units.map((u) => u.kind)).toEqual(['bundle', 'single']);
    expect(units[0]?.kind === 'bundle' && units[0].items.map((i) => i.approvalId)).toEqual(['a1', 'a3']);
    expect(units[1]?.kind === 'single' && units[1].approval.approvalId).toBe('a2');
  });

  it('같은 턴이어도 1건뿐이면 single이다', () => {
    const units = groupOpenApprovals([ev('a1')]);
    expect(units).toEqual([{ kind: 'single', approval: ev('a1') }]);
  });

  it('치명/잠금 게이트·question·permissions·web-content-tainted는 반드시 single로 개별 유지된다', () => {
    const units = groupOpenApprovals([
      ev('n1', { title: '일반 1', detail: 'npm test' }),
      ev('l1', { gateRules: ['G-03', 'G-05'] }),
      ev('q1', { kind: 'question', title: '질문' }),
      ev('p1', { kind: 'permissions', title: '권한' }),
      ev('w1', { title: 'web-content-tainted 작업' }),
      ev('n2', { title: '일반 2', detail: 'npm test' }),
      ev('l2', { gateRules: ['G-19'] }),
    ]);
    // 일반 승인 n1·n2만 묶이고 나머지는 single
    expect(units.map((u) => u.kind)).toEqual(['bundle', 'single', 'single', 'single', 'single', 'single']);
    const bundle = units[0]!;
    expect(bundle.kind === 'bundle' && bundle.items.map((i) => i.approvalId)).toEqual(['n1', 'n2']);
    const singles = units.slice(1).map((u) => (u.kind === 'single' ? u.approval.approvalId : null));
    expect(singles).toEqual(['l1', 'q1', 'p1', 'w1', 'l2']);
  });

  it('잠금 게이트뿐인 같은 턴 승인 2건은 묶이지 않는다', () => {
    const units = groupOpenApprovals([ev('l1', { gateRules: ['G-08'] }), ev('l2', { gateRules: ['G-10'] })]);
    expect(units.map((u) => u.kind)).toEqual(['single', 'single']);
  });
});

describe('REQ-1 summarizeApprovalBundle — 한국어 1줄 요약', () => {
  it('전부 file-change → "파일 편집 N건"', () => {
    expect(summarizeApprovalBundle([ev('f1', { kind: 'file-change' }), ev('f2', { kind: 'file-change' })])).toBe('파일 편집 2건');
  });

  it('전부 테스트·검증 명령 → "테스트·검증 명령 N건"', () => {
    expect(classifyApprovalCommand('npx vitest run')).toBe('test');
    expect(classifyApprovalCommand('npx tsc -p tsconfig.json --noEmit')).toBe('test');
    expect(classifyApprovalCommand('pytest tests')).toBe('test');
    expect(classifyApprovalCommand('jest --watch')).toBe('test');
    expect(summarizeApprovalBundle([
      ev('t1', { title: 'vitest', detail: 'npx vitest run' }),
      ev('t2', { title: 'tsc', detail: 'npx tsc -p tsconfig.json --noEmit' }),
    ])).toBe('테스트·검증 명령 2건');
  });

  it('전부 로컬 조회 명령 → "로컬 조회 명령 N건"', () => {
    for (const command of ['git status', 'git --no-optional-locks diff', 'git log -5', 'ls -la', 'Get-ChildItem .', 'Get-Content a.txt', 'Select-String -Pattern x']) {
      expect(classifyApprovalCommand(command), command).toBe('read');
    }
    expect(summarizeApprovalBundle([
      ev('r1', { detail: 'git status --short' }),
      ev('r2', { detail: 'Get-ChildItem app/src' }),
    ])).toBe('로컬 조회 명령 2건');
  });

  it('전부 모르는 명령 → "알 수 없는 명령 N건"', () => {
    expect(classifyApprovalCommand('some-tool --run')).toBe('unknown');
    expect(summarizeApprovalBundle([
      ev('u1', { title: '알 수 없는 도구 1', detail: 'mystery --flag' }),
      ev('u2', { title: '알 수 없는 도구 2', detail: 'another --flag' }),
      ev('u3', { title: '알 수 없는 도구 3', detail: 'third --flag' }),
    ])).toBe('알 수 없는 명령 3건');
  });

  it('혼합(명령·파일·도구·테스트/조회 섞임) → "일반 승인 N건 (명령 X · 파일 Y)"', () => {
    expect(summarizeApprovalBundle([
      ev('c1', { detail: 'npm test' }),
      ev('f1', { kind: 'file-change' }),
    ])).toBe('일반 승인 2건 (명령 1 · 파일 1)');
    expect(summarizeApprovalBundle([
      ev('c1', { detail: 'npm test' }),
      ev('c2', { detail: 'git status' }),
      ev('c3', { detail: 'mystery' }),
      ev('f1', { kind: 'file-change' }),
    ])).toBe('일반 승인 4건 (명령 3 · 파일 1)');
    expect(summarizeApprovalBundle([
      ev('c1', { kind: 'tool', title: '도구 호출' }),
      ev('f1', { kind: 'file-change' }),
    ])).toBe('일반 승인 2건 (명령 1 · 파일 1)');
  });

  it('빈 목록은 안전하게 "일반 승인 0건"', () => {
    expect(summarizeApprovalBundle([])).toBe('일반 승인 0건');
  });
});

describe('REQ-1·2 [이 N건 모두 허용] 스냅샷 규칙 (Q-52:1)', () => {
  it('bundleApprovalIds는 중복을 제거하고 순서를 유지한다', () => {
    expect(bundleApprovalIds([{ approvalId: 'a1' }, { approvalId: 'a2' }, { approvalId: 'a1' }])).toEqual(['a1', 'a2']);
  });

  it('applyBundleDecision은 스냅샷의 정확히 N개 ID에만 결정을 전달하고 새로 들어온 승인은 건드리지 않는다', () => {
    const calls: Array<readonly [string, string]> = [];
    const decide = (approvalId: string, decision: string) => { calls.push([approvalId, decision]); };
    const bundle = groupOpenApprovals([ev('a1'), ev('a2'), ev('a3')])[0]!;
    expect(bundle.kind).toBe('bundle');
    // 승인 직후 새 승인 a4가 추가되어도, 누른 시점의 카드(bundle) 스냅샷에는 a1~a3만 있다.
    const laterItems = [...(bundle.kind === 'bundle' ? bundle.items : []), ev('a4')];
    const decided = applyBundleDecision(bundle as Extract<typeof bundle, { kind: 'bundle' }>, 'allow-once', decide);
    expect(decided).toEqual(['a1', 'a2', 'a3']);
    expect(calls).toEqual([['a1', 'allow-once'], ['a2', 'allow-once'], ['a3', 'allow-once']]);
    expect(laterItems.map((i) => i.approvalId)).toContain('a4');
    expect(calls.some(([id]) => id === 'a4')).toBe(false);
  });

  it('모두 거부은 deny로 같은 스냅샷 ID에만 전달한다', () => {
    const calls: Array<readonly [string, string]> = [];
    const bundle = groupOpenApprovals([ev('d1'), ev('d2')])[0]!;
    applyBundleDecision(bundle as Extract<typeof bundle, { kind: 'bundle' }>, 'deny', (id, decision) => calls.push([id, decision]));
    expect(calls).toEqual([['d1', 'deny'], ['d2', 'deny']]);
  });
});

describe('REQ-2 NativeChatView 승인 묶음 카드 SSR · 16 KiB 문구', () => {
  function renderView(items: ChatView['items'], state: ChatView['state'] = 'IDLE_PROMPT'): string {
    const view: ChatView = { ...emptyChatView(state), items };
    return renderToStaticMarkup(createElement(NativeChatView, {
      view, aiName: 'Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
    }));
  }

  it('같은 턴 일반 승인 3건은 묶음 카드 1장(요약·3건 묶음 배지·세부 항목 보기 토글·모두 허용/모두 거부)으로 렌더된다', () => {
    const html = renderView([
      openApproval('a1', { title: '테스트', detail: 'npx vitest run' }),
      openApproval('a2', { title: '타입', detail: 'npx tsc -p tsconfig.json --noEmit' }),
      openApproval('a3', { title: '테스트2', detail: 'npm test' }),
    ]);
    expect(html).toContain('class="approval-bundle-card"');
    expect(html).toContain('테스트·검증 명령 3건');
    expect(html).toContain('3건 묶음');
    expect(html).toContain('세부 항목 3건 보기');
    expect(html).toContain('이 3건 모두 허용');
    expect(html).toContain('모두 거부');
    // 묶음 카드는 한 장만, 개별 승인 카드는 같은 턴 일반 승인에 대해 뜨지 않는다.
    expect((html.match(/class="approval-bundle-card"/g) ?? []).length).toBe(1);
    expect(html).not.toContain('class="approval-card"');
  });

  it('잠금 게이트·질문 승인은 같은 턴에 일반 승인 2건이 있어도 개별 approval-card로 남는다', () => {
    const html = renderView([
      openApproval('a1', { detail: 'npm test' }),
      openApproval('a2', { detail: 'npm test' }),
      openApproval('g1', { approvalKind: 'command', gateRules: ['G-03', 'G-05'], title: '치명 명령' }),
      openApproval('q1', { approvalKind: 'question', title: '질문 카드' }),
    ]);
    expect(html).toContain('class="approval-bundle-card"');
    expect(html).toContain('2건 묶음');
    expect(html).toContain('class="approval-card"');
    expect(html).toContain('치명 명령');
    expect(html).toContain('질문 카드');
    expect((html.match(/class="approval-card"/g) ?? []).length).toBe(2);
  });

  it('서로 다른 턴의 일반 승인은 각각 single approval-card로 렌더된다(묶음 없음)', () => {
    const html = renderView([
      openApproval('x1', { turnId: 't1', detail: 'npm test' }),
      openApproval('x2', { turnId: 't2', detail: 'npm test' }),
    ]);
    expect(html).not.toContain('approval-bundle-card');
    expect((html.match(/class="approval-card/g) ?? []).length).toBe(2);
  });

  it('DEC-143 · TASK-241: 인계 브리핑 상한 문구가 40 KiB 상수로 정합화되고 24 KiB 하드코딩이 없다', () => {
    expect(HANDOVER_BRIEF_LIMIT_LABEL).toBe('40 KiB');
    expect(HANDOVER_TRUNCATED_MARK).toBe('[인계 브리핑은 40 KiB 상한에 따라 절삭됨]');
    const chatStream = src('logic/chat-stream.ts');
    const view = src('components/session/NativeChatView.tsx');
    expect(chatStream).not.toContain('24 KiB 상한');
    expect(view).not.toContain('24 KiB 상한');
    expect(chatStream).not.toMatch(/HANDOVER_BRIEF_LIMIT_LABEL = ['"]20/);
    expect(view).not.toMatch(/HANDOVER_BRIEF_LIMIT_LABEL = ['"]20/);
    expect(view).toContain('HANDOVER_BRIEF_LIMIT_LABEL');
    expect(summarizeHandover(`# 취임 브리핑\n내용\n${HANDOVER_TRUNCATED_MARK}`).truncated).toBe(true);
    expect(summarizeHandover('# 취임 브리핑\n내용\n[인계 브리핑은 24 KiB 상한에 따라 절삭됨]').truncated).toBe(true);
    expect(summarizeHandover('# 취임 브리핑\n내용\n[인계 브리핑은 12 KiB 상한에 따라 절삭됨]').truncated).toBe(true);
    expect(summarizeHandover('# 취임 브리핑\n내용').truncated).toBe(false);
    const handoverHtml = renderView([{ kind: 'user', id: 'h1', at: AT, turnId: 'th', origin: 'handover', text: `# 취임 브리핑\n내용\n${HANDOVER_TRUNCATED_MARK}` }]);
    expect(handoverHtml).toContain('40 KiB 상한으로 절삭');
  });

  it('TASK-087 후속: 방금 보낸 사용자 메시지에 "전송됨" 표시가 턴 진행 중(BUSY)에도 유지된다', () => {
    const items: ChatView['items'] = [
      { kind: 'user', id: 'u:t1', at: AT, turnId: 't1', text: '코드 분석해줘', origin: 'user' },
    ];
    for (const state of ['BUSY', 'IDLE_PROMPT', 'STARTING'] as const) {
      const html = renderView(items, state);
      expect(html, state).toContain('msg-sent-badge');
      expect(html, state).toContain('전송됨');
    }
    // 턴이 진행 중이어도 사용자 메시지 항목 자체는 그대로 남아 전송됨 배지가 사라지지 않는다.
    const busyWithAssistant: ChatView['items'] = [
      ...items,
      { kind: 'tool', id: 'tool:c1', at: AT, turnId: 't1', toolCallId: 'c1', toolKind: 'execute', name: 'Bash', title: '분석', input: '', inputDeltaChars: 0, output: '', status: 'running', exitCode: null, changes: [], parentToolCallId: null, subagentLabel: null },
    ];
    const html = renderView(busyWithAssistant, 'BUSY');
    expect(html).toContain('msg-sent-badge');
    expect(html).toContain('전송됨');
  });

  it('킥오프·인계 등 사용자 외 origin에는 전송됨 배지를 붙이지 않는다', () => {
    const html = renderView([
      { kind: 'user', id: 'u:kick', at: AT, turnId: 'tk', text: 'START.md 읽어줘', origin: 'kickoff' },
    ]);
    expect(html).not.toContain('msg-sent-badge');
  });
});

describe('REQ-2 Composer 이미지 순번 배지(#1, #2, …)', () => {
  it('첨부된 이미지 썸네일에 #1, #2 순번 배지가 붙고 텍스트 첨부는 번호를 세지 않는다', () => {
    const html = renderToStaticMarkup(createElement(Composer, {
      target: 'Head', disabled: false, onSend: () => true,
      initialAttachments: [
        { id: 'att-1', name: 'first.png', path: '/tmp/first.png', previewUrl: 'data:image/png;base64,AAA', kind: 'image' },
        { id: 'att-2', name: 'note.pdf', path: '/tmp/note.pdf', kind: 'file' },
        { id: 'att-3', name: 'second.png', path: '/tmp/second.png', previewUrl: 'data:image/png;base64,BBB', kind: 'image' },
      ],
    }));
    expect((html.match(/class="attach-chip"/g) ?? []).length).toBe(3);
    expect(html).toContain('class="composer-thumb-index"');
    expect(html).toContain('>#1</span>');
    expect(html).toContain('>#2</span>');
    expect(html).not.toContain('>#3</span>');
    expect(html).toContain('data:image/png;base64,AAA');
    expect(html).toContain('data:image/png;base64,BBB');
  });

  it('이미지가 없으면 순번 배지가 없다', () => {
    const html = renderToStaticMarkup(createElement(Composer, {
      target: 'Head', disabled: false, onSend: () => true,
      initialAttachments: [{ id: 'att-1', name: 'note.pdf', path: '/tmp/note.pdf', kind: 'file' }],
    }));
    expect(html).not.toContain('composer-thumb-index');
  });
});

describe('REQ-3 DEC-33: CSS HEX 0건 · TSX 인라인 style 0건', () => {
  it('chat-extras.css에 새 클래스가 있고 HEX 컬러가 없다', () => {
    const css = stripComments(src('styles/chat-extras.css'));
    expect(css).not.toMatch(HEX);
    for (const cls of ['.approval-bundle-card', '.approval-bundle-item', '.approval-bundle-actions', '.composer-thumb-index', '.msg-sent-badge']) {
      expect(css, cls).toContain(cls);
    }
  });

  it('NativeChatView.tsx·Composer.tsx·approval-bundle.ts·chat-stream.ts에 인라인 style이 없다', () => {
    for (const file of ['components/session/NativeChatView.tsx', 'components/session/Composer.tsx', 'logic/approval-bundle.ts', 'logic/chat-stream.ts']) {
      expect(src(file), file).not.toMatch(/\sstyle=\{/);
    }
  });

  it('승인 묶음 카드·전송됨 배지 SSR 결과에도 인라인 style·HEX가 없다', () => {
    const view: ChatView = {
      ...emptyChatView('BUSY'),
      items: [
        { kind: 'user', id: 'u:t1', at: AT, turnId: 't1', text: '해줘', origin: 'user' },
        openApproval('a1', { detail: 'npm test' }),
        openApproval('a2', { detail: 'npx tsc -p tsconfig.json --noEmit' }),
      ],
    };
    const html = renderToStaticMarkup(createElement(NativeChatView, {
      view, aiName: 'Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
    }));
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(HEX);
    expect(html).toContain('approval-bundle-card');
    expect(html).toContain('msg-sent-badge');
  });

  it('승인 허용 전역 단축키가 없다(C-02 보안 규칙 2)', () => {
    // 단축키 등록부에 승인·허용 동작 ID가 없고(주석의 "허용하지 않는다" 설명 제외), 묶음 로직도 키 이벤트를 다루지 않는다.
    const shortcuts = stripComments(src('logic/shortcuts.ts')).replace(/\/\*[\s\S]*?\*\//g, '');
    const shortcutIds = [...shortcuts.matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1]!);
    expect(shortcutIds.length).toBeGreaterThanOrEqual(9);
    for (const id of shortcutIds) expect(id).not.toMatch(/approve|approval|allow|consent|accept|허용/i);
    for (const label of [...shortcuts.matchAll(/label:\s*'([^']+)'/g)].map((m) => m[1]!)) {
      expect(label).not.toMatch(/승인|허용|approve/i);
    }
    const bundle = src('logic/approval-bundle.ts');
    expect(bundle).not.toContain('addEventListener');
    expect(bundle).not.toMatch(/keydown/);
  });
});
