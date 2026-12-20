/** TASK-140 Claude A·Codex B 6상태 및 기존 오피스 봇 회귀 검증. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { BotConditionTier } from '../../../contracts/ipc-channels';
import type { RestKind } from '../../../src/renderer/logic/office';
import { MiniBot, PixelBot } from '../../../src/renderer/components/office/PixelBot';

const PIXELBOT_SRC = readFileSync(resolve(__dirname, '../../../src/renderer/components/office/PixelBot.tsx'), 'utf8');
const OFFICE_CSS_RAW = readFileSync(resolve(__dirname, '../../../src/renderer/styles/office.css'), 'utf8');
const OFFICE_CSS = OFFICE_CSS_RAW.replace(/\/\*[\s\S]*?\*\//g, '');
const FLIGHT_DRAFT = readFileSync(resolve(__dirname, '../../../../docs/design/v1.1/drafts/agy-copilot-bot-animation-v2.html'), 'utf8');

const CLIS: readonly CliId[] = ['claude', 'codex', 'agy', 'copilot'];
const ACTIVE_TIERS: readonly BotConditionTier[] = ['fresh', 'tired', 'overheated'];

const renderBot = (cli: CliId, tier: BotConditionTier, opts?: { working?: boolean; animated?: boolean; restKind?: RestKind }) =>
  renderToStaticMarkup(
    createElement(PixelBot, {
      cli,
      tier,
      working: opts?.working ?? false,
      animated: opts?.animated ?? true,
      restKind: opts?.restKind,
      label: `${cli} ${tier}`,
    }),
  );

function extractGroup(markup: string, className: string): string {
  const match = new RegExp(`<g class="${className}"[^>]*>([\\s\\S]*?)</g>`).exec(markup);
  return match?.[1] ?? '';
}

function rectSignatureOf(markup: string): string[] {
  return [...markup.matchAll(/<rect\s+([^>]*?)\/?>/g)]
    .map((m) => {
      const a = m[1] ?? '';
      const get = (name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(a)?.[1];
      return `${get('x')},${get('y')},${get('width')},${get('height')}:${get('class') ?? ''}`;
    })
    .sort();
}

function rectCoordsOf(markup: string): string[] {
  return [...markup.matchAll(/<rect\s+([^>]*?)\/?>/g)]
    .map((m) => {
      const a = m[1] ?? '';
      const get = (name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(a)?.[1];
      return `${get('x')},${get('y')},${get('width')},${get('height')}`;
    })
    .sort();
}

describe('REQ-1 AI별 픽셀봇 디자인·고유 모션(Q-90 1안 · TASK-131)', () => {
  it('fresh·tired·overheated에서 4개 AI의 픽셀 마크업이 서로 구별된다', () => {
    for (const tier of ACTIVE_TIERS) {
      const bodies = CLIS.map((cli) => {
        const html = renderBot(cli, tier);
        // 클래스·라벨 차이를 빼고 실제 도트 rect 구조 자체가 AI마다 다른지 확인
        return rectCoordsOf(html).join('|');
      });
      expect(new Set(bodies).size).toBe(4);
    }
  });

  it('Claude A는 정본의 두 팔과 두 다리 쌍을 개별 그룹으로 렌더링한다', () => {
    const html = renderBot('claude', 'fresh', { working: true });
    expect(html).toContain('px-ab-body');
    expect(rectCoordsOf(extractGroup(html, 'px-ab-eyes'))).toEqual(['10,4,1,1', '10,5,1,1', '5,4,1,1', '5,5,1,1']);
    expect(rectCoordsOf(extractGroup(html, 'px-claude-arm-left'))).toEqual(['2,7,1,1', '2,8,1,1']);
    expect(rectCoordsOf(extractGroup(html, 'px-claude-arm-right'))).toEqual(['13,7,1,1', '13,8,1,1']);
    expect(rectCoordsOf(extractGroup(html, 'px-claude-legs-a'))).toEqual(['4,10,1,1', '4,11,1,1', '9,10,1,1', '9,11,1,1']);
    expect(rectCoordsOf(extractGroup(html, 'px-claude-legs-b'))).toEqual(['11,10,1,1', '11,11,1,1', '6,10,1,1', '6,11,1,1']);
    expect(html).not.toMatch(/px-k-[Aa]/);
    expect(OFFICE_CSS).toMatch(/\.px-claude-legs-a\s*\{\s*animation: bot-ab-bob 0\.4s steps\(2\)/);
    expect(OFFICE_CSS).toMatch(/\.px-claude-legs-b\s*\{\s*animation: bot-claude-step-b 0\.4s steps\(2\)/);
    expect(OFFICE_CSS).toMatch(/\.bot-claude\.tier-fresh:not\(\.working\) \.px-ab-eyes[^}]*5s steps\(1\)/);
  });

  it('Codex B는 대기 중 흰 눈과 작업 중 바이저 점 세 개를 보여준다', () => {
    const idle = renderBot('codex', 'fresh');
    expect(rectCoordsOf(extractGroup(idle, 'px-ab-eyes'))).toEqual(['6,5,1,1', '9,5,1,1']);
    expect(idle).not.toContain('px-codex-dot');
    for (const animated of [true, false]) {
      const html = renderBot('codex', 'fresh', { working: true, animated });
      expect(html.includes('anim-static')).toBe(!animated);
      expect(html).not.toContain('px-ab-eyes');
      expect(html).not.toMatch(/px-k-[AaU]/);
      const dots = [...html.matchAll(/<g class="px-codex-dot">([\s\S]*?)<\/g>/g)];
      expect(dots.flatMap((dot) => rectCoordsOf(dot[1])).sort()).toEqual(['10,6,1,1', '6,6,1,1', '8,6,1,1']);
      for (const part of ['px-codex-helmet', 'px-ab-body', 'px-codex-hex', 'px-codex-legs']) {
        expect(extractGroup(html, part)).toContain('<rect');
      }
    }
    expect(OFFICE_CSS).toContain('--bot-head: rgb(16, 163, 127)');
    expect(OFFICE_CSS).toMatch(/\.px-codex-dot\s*\{[^}]*animation-duration: 1s/);
    expect(OFFICE_CSS).toMatch(/\.bot-codex\.tier-fresh:not\(\.working\) \.px-ab-eyes[^}]*4s steps\(1\)/);
    expect(OFFICE_CSS).not.toMatch(/@keyframes bot-(twinkle|puff|cursor)\b/);
  });


  it('정본의 AGY 별·가슴 띠·부스터와 Copilot 고글·헤드셋·머플러를 분리한다', () => {
    const agy = renderBot('agy', 'fresh', { working: true });
    expect(rectCoordsOf(extractGroup(agy, 'px-flight-ground'))).toEqual(['4,14,8,1']);
    expect(rectCoordsOf(extractGroup(agy, 'px-agy-star'))).toEqual(['5,1,2,1', '7,0,2,1', '7,1,2,1', '7,2,2,1', '9,1,2,1']);
    expect(rectCoordsOf(extractGroup(agy, 'px-agy-stripe'))).toEqual(['6,8,1,1', '7,8,1,1', '8,8,1,1', '9,8,1,1']);
    expect(rectCoordsOf(extractGroup(agy, 'px-agy-boost'))).toEqual(['5,11,2,1', '9,11,2,1']);
    expect(rectCoordsOf(extractGroup(agy, 'px-flight-eyes'))).toEqual(['6,5,1,1', '9,5,1,1']);

    const cp = renderBot('copilot', 'fresh', { working: true });
    expect(rectCoordsOf(extractGroup(cp, 'px-copilot-scarf'))).toEqual(['14,9,1,1']);
    expect(rectCoordsOf(extractGroup(cp, 'px-copilot-badge'))).toEqual(['7,10,2,1']);
    expect(rectCoordsOf(extractGroup(cp, 'px-copilot-ear'))).toHaveLength(8);
    expect(rectCoordsOf(extractGroup(cp, 'px-flight-eyes'))).toEqual(['6,4,1,1', '6,5,1,1', '9,4,1,1', '9,5,1,1']);
    expect(OFFICE_CSS).toMatch(/\.px-agy-star\s*\{\s*animation: bot-flight-twinkle 2\.2s steps\(2\)/);
    expect(OFFICE_CSS).toMatch(/\.px-agy-stripe\s*\{\s*animation: bot-flight-twinkle 0\.4s steps\(2\)/);
    expect(OFFICE_CSS).toMatch(/\.px-flight-eyes\s*\{\s*animation: bot-flight-scan 0\.75s steps\(3\)/);
    expect(OFFICE_CSS).toMatch(/\.px-copilot-scarf\s*\{\s*animation: bot-flight-scarf 0\.4s steps\(2\)/);
  });

  it.each([
    { cli: 'claude', sweat: '12,3,1,2', eyes: ['10,5,1,1', '5,5,1,1'], mask: '6,6,4,2', cold: ['1,6,1,2', '14,5,1,2'] },
    { cli: 'codex', sweat: '12,4,1,2', eyes: ['6,6,1,1', '9,6,1,1'], mask: '6,7,4,2', cold: ['13,5,1,2', '2,6,1,2'] },
  ] as const)('$cli 피곤·고열은 정본의 눈과 오버레이 좌표를 사용한다', ({ cli, sweat, eyes, mask, cold }) => {
    const tired = renderBot(cli, 'tired', { working: true });
    expect(rectCoordsOf(extractGroup(tired, 'px-ab-eyes'))).toEqual(eyes);
    expect(rectCoordsOf(extractGroup(tired, 'px-anim-sweat'))).toContain(sweat);
    expect(rectSignatureOf(tired)).toEqual(expect.arrayContaining(['13,11,2,2:px-cup', '13,10,1,1:px-steam']));
    expect(tired).not.toContain('px-codex-dot');

    const hot = renderBot(cli, 'overheated', { animated: false });
    expect(hot).toContain('px-anim-shake');
    expect(hot).toContain('anim-static');
    expect(rectSignatureOf(hot)).toEqual(expect.arrayContaining([
      '5,2,6,1:px-towel-lt', '6,2,4,1:px-towel', '4,6,1,1:px-flush', '11,6,1,1:px-flush', mask + ':px-mask',
    ]));
    expect(rectCoordsOf(extractGroup(hot, 'px-anim-sweat-fast'))).toEqual(cold);
  });
});

describe('REQ-2 한도 창별 방전 스프라이트 — 보건실(five-hour) vs 묘지(weekly)', () => {
  it('5시간 소진 또는 restKind 미지정은 보건실 침대·이불·Zz·빈 배터리를 렌더링한다', () => {
    for (const restKind of ['five-hour', 'none', undefined] as const) {
      const html = renderBot('claude', 'exhausted', { restKind });
      expect(html).toContain('rest-clinic');
      expect(html).toContain('px-bed');
      expect(html).toContain('px-anim-sick');
      expect(html).toContain('px-zz');
      expect(html).toContain('px-anim-battery');
      expect(html).not.toContain('rest-grave');
      expect(html).not.toContain('px-anim-ghost');
      expect(html).not.toContain('px-anim-tomb');
    }
  });

  it.each(['claude', 'codex'] as const)('%s 보건실·묘지의 정본 배치를 유지한다', (cli) => {
    const clinic = renderBot(cli, 'exhausted', { restKind: 'five-hour', animated: false });
    expect(clinic).toContain('translate(0, -1) rotate(-90 8 8)');
    expect(clinic).toContain('px-ab-body');
    expect(clinic).toContain('anim-static');
    expect(rectSignatureOf(clinic)).toEqual(expect.arrayContaining([
      '1,11,14,3:px-bed', '7,9,7,3:px-blanket', '14,1,1,10:px-iv-pole', '12,2,2,3:px-iv-bag',
    ]));

    const grave = renderBot(cli, 'exhausted', { restKind: 'weekly', animated: false });
    const tomb = rectSignatureOf(extractGroup(grave, 'px-anim-tomb'));
    const halo = rectSignatureOf(extractGroup(grave, 'px-anim-halo'));
    const ghost = rectSignatureOf(extractGroup(grave, 'px-anim-ghost'));
    expect(grave).toContain('anim-static');
    if (cli === 'claude') {
      expect(tomb).toContain('5,9,1,1:px-tomb-ink');
      expect(halo).toEqual(['6,1,4,1:px-antenna', '7,0,2,1:px-antenna', '7,2,2,1:px-antenna']);
      expect(ghost).toContain('6,5,1,1:px-spirit-eye');
    } else {
      expect(tomb).toContain('7,9,2,1:px-tomb-ink');
      expect(halo).toEqual(['10,1,1,1:px-antenna', '5,1,1,1:px-antenna', '6,0,4,1:px-antenna', '6,2,4,1:px-antenna']);
      expect(ghost).toContain('9,5,1,1:px-white');
    }
  });

  it('주간 소진(restKind="weekly")은 묘비·후광·반투명 유령을 렌더링하고 4개 AI가 모두 서로 구별된다', () => {
    const ghosts = new Set<string>();
    const halos = new Set<string>();
    const tombs = new Set<string>();

    for (const cli of CLIS) {
      const html = renderBot(cli, 'exhausted', { restKind: 'weekly' });
      expect(html).toContain('rest-grave');
      if (cli === 'claude' || cli === 'codex') expect(html).toContain('px-grave-body');
      expect(html).toContain('px-anim-tomb');
      expect(html).toContain('px-anim-halo');
      expect(html).toContain('px-anim-ghost');
      expect(html).not.toContain('rest-clinic');
      expect(html).not.toContain('px-bed');
      expect(html).not.toContain('px-zz');

      const ghostMarkup = extractGroup(html, 'px-anim-ghost');
      const haloMarkup = extractGroup(html, 'px-anim-halo');
      const tombMarkup = extractGroup(html, 'px-anim-tomb');
      expect(ghostMarkup.length).toBeGreaterThan(20);
      expect(haloMarkup.length).toBeGreaterThan(20);
      expect(tombMarkup.length).toBeGreaterThan(20);
      ghosts.add(rectSignatureOf(ghostMarkup).join('|'));
      halos.add(rectSignatureOf(haloMarkup).join('|'));
      tombs.add(rectCoordsOf(tombMarkup).join('|'));
    }

    expect(ghosts.size).toBe(4);
    expect(halos.size).toBe(4);
    expect(tombs.size).toBe(4);
  });

  it('animated=false면 .anim-static이 붙고 CSS에 정지·prefers-reduced-motion 규칙과 HEX/style= 0건을 유지한다', () => {
    const stoppedClinic = renderBot('claude', 'exhausted', { animated: false, restKind: 'five-hour' });
    const stoppedGrave = renderBot('agy', 'exhausted', { animated: false, restKind: 'weekly' });
    expect(stoppedClinic).toContain('anim-static');
    expect(stoppedGrave).toContain('anim-static');
    expect(stoppedClinic).not.toContain('style=');
    expect(stoppedGrave).not.toContain('style=');
    expect(OFFICE_CSS).toContain('.pixelbot.anim-static * { animation: none !important; }');
    expect(OFFICE_CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.pixelbot \* \{ animation: none !important; \}/);
    expect(PIXELBOT_SRC).not.toMatch(/style=\{/);
    expect(PIXELBOT_SRC).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(OFFICE_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});


function referenceFlightPixels(prefix: 'AGY' | 'CP', state: string): string[] {
  const rowsBlock = FLIGHT_DRAFT.split('const ' + prefix + '_' + state + ' = [')[1]?.split('];')[0] ?? '';
  const rows = [...rowsBlock.matchAll(/'([.A-Za-z]+)'/g)].map((row) => row[1]!);
  expect(rows).toHaveLength(16);
  expect(rows.every((row) => row.length === 16)).toBe(true);

  const paletteBlock = FLIGHT_DRAFT.split('const PAL_' + prefix + ' = {')[1]?.split('};')[0] ?? '';
  const colors = new Map([...paletteBlock.matchAll(/(\w):'#([0-9A-F]+)'/g)].map(([, char, hex]) => {
    const values = hex!.match(/../g)!.map((byte) => Number.parseInt(byte, 16));
    if (values.length === 4) values[3] = values[3]! / 255;
    return [char, values.join(',')];
  }));
  return rows.flatMap((row, y) => [...row].flatMap((char, x) => char === '.' ? [] : [x + ',' + y + ':' + colors.get(char)])).sort();
}

function renderedFlightPixels(markup: string): string[] {
  const colors = new Map([...OFFICE_CSS.matchAll(/\.(px-flight-[\w-]+)\s*\{\s*fill: rgba?\(([\d.,\s]+)\);\s*\}/g)]
    .map(([, cls, values]) => [cls, values!.replace(/\s/g, '')]));
  return rectSignatureOf(markup).flatMap((signature) => {
    const [coords, cls] = signature.split(':');
    const [x, y, width, height] = coords!.split(',').map(Number) as [number, number, number, number];
    return Array.from({ length: width * height }, (_, i) =>
      (x + i % width) + ',' + (y + Math.floor(i / width)) + ':' + colors.get(cls),
    );
  }).sort();
}

describe('TASK-149 정본의 16×16 상태별 좌표와 RGBA', () => {
  const states = [
    { ref: 'BASE', tier: 'fresh' },
    { ref: 'BASE', tier: 'fresh', working: true },
    { ref: 'TIRED', tier: 'tired' },
    { ref: 'HOT', tier: 'overheated' },
    { ref: 'CLINIC', tier: 'exhausted', restKind: 'five-hour' },
    { ref: 'GRAVE', tier: 'exhausted', restKind: 'weekly' },
  ] as const satisfies readonly { ref: string; tier: BotConditionTier; working?: boolean; restKind?: RestKind }[];

  it.each([['agy', 'AGY'], ['copilot', 'CP']] as const)('%s 6상태 픽셀이 모두 일치한다', (cli, prefix) => {
    for (const state of states) {
      const markup = renderBot(cli, state.tier, { ...state, animated: false });
      expect(markup).toContain('viewBox="0 0 16 16"');
      expect(markup).toContain('anim-static');
      expect(markup).not.toContain('style=');
      expect(renderedFlightPixels(markup), state.ref).toEqual(referenceFlightPixels(prefix, state.ref));
      if (state.ref === 'CLINIC') {
        expect(rectCoordsOf(extractGroup(markup, 'px-flight-effects'))).toEqual(['4,2,1,1', '7,2,1,1']);
      }
    }
    expect(OFFICE_CSS).toContain('.is-static .pixelbot:is(.bot-agy, .bot-copilot) * { animation: none !important; }');
  });
});

describe('REQ-2 MiniBot — 새 8×8 도안과 기존 MiniBot 호환', () => {
  it.each([
    { cli: 'claude', pixels: ['0,4,8,1:px-head', '2,2,1,1:px-bot-eye', '5,2,1,1:px-bot-eye'] },
    { cli: 'codex', pixels: ['2,0,4,1:px-head', '3,5,2,1:px-head', '2,2,1,1:px-white', '5,2,1,1:px-white'] },
  ] as const)('$cli 새 체형의 8×8 MiniBot을 렌더링한다', ({ cli, pixels }) => {
    const html = renderToStaticMarkup(createElement(MiniBot, { cli, running: true, animated: false, label: 'sub' }));
    expect(html).toContain('viewBox="0 0 8 8"');
    expect(html).toContain('anim-static');
    expect(html).not.toContain('style=');
    expect(rectSignatureOf(html)).toEqual(expect.arrayContaining(pixels));
  });

  it.each([
    { cli: 'agy', pixels: ['3,0,2,1:px-flight-blue', '2,1,1,1:px-flight-red', '5,1,1,1:px-flight-yellow', '3,2,2,1:px-flight-green', '2,3,1,1:px-flight-sky'] },
    { cli: 'copilot', pixels: ['2,0,4,1:px-flight-violet', '2,2,1,1:px-flight-cyan', '5,2,1,1:px-flight-cyan', '7,5,1,1:px-flight-scarf'] },
  ] as const)('$cli 새 8×8 도안의 핵심 픽셀과 정지 모드를 유지한다', ({ cli, pixels }) => {
    const markup = renderToStaticMarkup(createElement(MiniBot, { cli, running: true, animated: false, label: 'sub' }));
    expect(markup).toContain('viewBox="0 0 8 8"');
    expect(markup).toContain('anim-static');
    expect(markup).toContain(`bot-${cli}`);
    expect(markup).not.toContain('style=');
    expect(rectSignatureOf(markup)).toEqual(expect.arrayContaining(pixels));
  });
});
