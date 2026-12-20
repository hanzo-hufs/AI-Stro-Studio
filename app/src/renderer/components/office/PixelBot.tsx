/**
 * 16×16 AI별 픽셀 봇(SVG, shape-rendering crispEdges) — 오피스 개편 ④(Q-90 1안 · DEC-100 · TASK-131).
 * 시안: docs/design/v1.1/drafts/bot-design-logo-v1.html · bot-animation-v1.html.
 * 색과 모션은 모두 office.css의 .px-* 클래스(rgb/rgba/CSS 변수)로만 지정한다(HEX·인라인 style 금지, DEC-33).
 *
 * - AI 6종 고유 디자인·모션(grok = TASK-156 · DEC-229 `M3 · 다크 X 테크노킹`: 카본 수트·붉은 레이저 선글라스·가슴 X·제트팩 불꽃, 시안 grok-bot-redesign-v2.html / deepseek = TASK-139 · DEC-200 2안 꼬리지느러미 고래 · DEC-202 2안 파도 출렁, 시안 deepseek-bot-v1.html · deepseek-bot-animation-v1.html):
 *   - claude: 테라코타 블록 마스코트, 숨쉬기·눈 깜빡임·제자리 걷기
 *   - codex: 초록 육각 헬멧, 눈 깜빡임·바운스·바이저 타이핑 점
 *   - copilot: 클래식 파일럿 고글 스캔, 헤드셋 맥박, 흰 머플러
 *   - agy(Gemini): 4색 스파클 우주인, 무중력 부유와 별·부스터 점멸
 *   - deepseek: 꼬리지느러미 고래(흰 배·하늘색 물줄기). 몸·눈·꼬리(t)·물줄기(c)를 별도 <g>로 나눠 파도 출렁(몸 ±1칸·꼬리 2초 주기·물줄기 오르내림, 작업 중엔 점프 −2칸 0.6초·꼬리 0.5초)
 * - 상태 6종:
 *   - fresh(대기/작업) · tired(피곤) · overheated(고열)
 *   - exhausted + five-hour(보건실 침대·열패치·이불·Zz·빈 배터리)
 *   - exhausted + weekly(묘지·AI별 문양 묘비 낙하·AI별 유령·AI별 후광)
 * - Claude·Codex의 6상태 정본: docs/design/v1.1/drafts/claude-codex-bot-animation-v2.html.
 */

import type { ReactElement } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { ApiTokenCliId, BotConditionTier } from '../../../../contracts/ipc-channels';
import { boostLevelOf, isApiTokenCli, type RestKind } from '../../logic/office';

interface Props {
  readonly cli: CliId;
  readonly tier: BotConditionTier;
  readonly working: boolean;
  readonly animated: boolean;
  readonly label: string;
  readonly restKind?: RestKind;
  /** TASK-158(DEC-233): 해당 AI의 누적 Task 수(진행 중 + 대기열). 2 이상이면 불꽃 부스트를 점화한다. */
  readonly boostCount?: number;
  /** TASK-315(DEC-479 · DEC-480): 구독형 3-AI가 API 토큰 종량 과금 경로로 작동 중이면 Z1 민트 좀비 + 코인 소모 + F1 독기 라임 불꽃을 렌더링한다. */
  readonly apiZombie?: boolean;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly className?: string;
}

type PixelClassMap = Readonly<Record<string, string>>;

interface SpriteSpec {
  readonly rows: readonly string[];
  readonly classes: PixelClassMap;
}

interface GraveSpriteSpec {
  readonly ghost: SpriteSpec;
  readonly halo: SpriteSpec;
  readonly tomb: SpriteSpec;
}

/**
 * 16×16 또는 8×8 도트 행 문자열을 같은 팔레트 문자의 가로 연속 rect로 압축해 렌더링한다.
 * 인라인 style 없이 CSS 클래스만 사용해 CSP(style-src-attr 'none')를 준수한다.
 */
function renderSprite(spec: SpriteSpec, keyPrefix: string, ox = 0, oy = 0, skipChar?: string): ReactElement[] {
  const rects: ReactElement[] = [];
  spec.rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      if (!ch || ch === '.' || ch === skipChar) {
        x += 1;
        continue;
      }
      const cls = spec.classes[ch];
      if (!cls) {
        x += 1;
        continue;
      }
      let w = 1;
      while (x + w < row.length && row[x + w] === ch) w += 1;
      rects.push(<rect key={`${keyPrefix}-${y}-${x}`} className={cls} x={ox + x} y={oy + y} width={w} height={1} />);
      x += w;
    }
  });
  return rects;
}

/** DEC-200 2안 16×16 도안(시안 `ROWS` 그대로). 시험이 16행×16열을 확인한다. */
export const DEEPSEEK_ROWS: readonly string[] = [
  '................',
  '.......cc.......',
  '......dHHd......',
  '....hHHHHHHh....',
  '....HHHHHHHH....',
  '....HEHHHHEH....',
  '....HHHHHHHH....',
  '.....HHHHHH..t..',
  '....dHHHHHHdttt.',
  '....HHWWWWHHHtt.',
  '....HHWWWWHH.t..',
  '.....HH..HH.....',
  '.....HH..HH.....',
  '................',
  '....SSSSSSSS....',
  '................',
];

/** TASK-156 M3 · 다크 X 테크노킹 16×16 도안(시험이 16행×16열을 확인한다). */
export const GROK_ROWS: readonly string[] = [
  '.......WW.......',
  '.....kKKKKk.....',
  '....kKKKKKKk....',
  '...kKRRRRRRKk...',
  '...kKRVKKVRKk...',
  '...kKKKKKKKKk...',
  '....kKKKKKKk....',
  '...OKKWKKWKKO...',
  '..OOKKKWWKKKOO..',
  '..Y.KKWKKWKK.Y..',
  '....kKKKKKKk....',
  '.....kk..kk.....',
  '.....OO..OO.....',
  '................',
  '....SSSSSSSS....',
  '................',
];

/** 같은 팔레트 문자 중 `keep`에 든 것만 남기고 나머지는 빈칸('.')으로 바꾼 행(몸·눈·꼬리·물줄기를 별도 그룹으로 나누는 데 쓴다). */
export function maskRows(rows: readonly string[], keep: string): string[] {
  return rows.map((row) => [...row].map((ch) => (keep.includes(ch) ? ch : '.')).join(''));
}

// TASK-149 정본: docs/design/v1.1/drafts/agy-copilot-bot-animation-v2.html.
const AGY_CLASSES: PixelClassMap = {
  W: 'px-flight-pearl',
  w: 'px-flight-helmet-edge',
  d: 'px-flight-metal',
  N: 'px-flight-navy',
  C: 'px-flight-sky',
  B: 'px-flight-blue',
  R: 'px-flight-red',
  Y: 'px-flight-yellow',
  G: 'px-flight-green',
  L: 'px-flight-boost',
  S: 'px-flight-shadow',
  T: 'px-flight-sweat',
  K: 'px-flight-heat',
  I: 'px-flight-iv',
  M: 'px-flight-coffee',
  Z: 'px-flight-sleep',
  U: 'px-flight-stone',
  D: 'px-flight-base',
};
const CP_CLASSES: PixelClassMap = {
  P: 'px-flight-violet',
  p: 'px-flight-deep-violet',
  L: 'px-flight-lavender',
  F: 'px-flight-iv',
  K: 'px-flight-goggles',
  C: 'px-flight-cyan',
  c: 'px-flight-pale-cyan',
  W: 'px-flight-scarf',
  Y: 'px-flight-gold',
  S: 'px-flight-shadow',
  T: 'px-flight-sweat',
  R: 'px-flight-heat',
  I: 'px-flight-iv',
  M: 'px-flight-coffee',
  Z: 'px-flight-sleep',
  U: 'px-flight-stone',
  D: 'px-flight-base',
};

const BOT_SPRITES: Readonly<Record<CliId, SpriteSpec>> = {
  claude: {
    rows: [
      '................',
      '................',
      '...OOOOOOOOOO...',
      '...OOOOOOOOOO...',
      '...OOEOOOOEOO...',
      '...OOEOOOOEOO...',
      '...OOOOOOOOOO...',
      '..LOOOOOOOOOOR..',
      '..LOOOOOOOOOOR..',
      '...OOOOOOOOOO...',
      '....A.B..A.B....',
      '....A.B..A.B....',
      '................',
      '................',
      '................',
      '................',
    ],
    // L/R은 양팔, A/B는 번갈아 디디는 다리 두 쌍이다.
    classes: { O: 'px-head', E: 'px-bot-eye', L: 'px-head', R: 'px-head', A: 'px-head', B: 'px-head' },
  },
  codex: {
    rows: [
      '................',
      '................',
      '.....GGGGGG.....',
      '....GGGGGGGG....',
      '...GGKKKKKKGG...',
      '...GGKEKKEKGG...',
      '...GGKKKKKKGG...',
      '....GGGGGGGG....',
      '.....GGGGGG.....',
      '....WWWWWWWW....',
      '....WWWHHWWW....',
      '....WWHWWHWW....',
      '.....LL..LL.....',
      '.....LL..LL.....',
      '................',
      '................',
    ],
    // G/K는 헬멧과 바이저, H는 가슴 육각, L은 다리다.
    classes: { G: 'px-head', K: 'px-bot-eye', E: 'px-white', W: 'px-body', H: 'px-head', L: 'px-body' },
  },
  copilot: {
    rows: [
      '................',
      '.....PPPPPP.....',
      '....PPFFFFPP....',
      '...LFKKKKKKFL...',
      '..LLFKCKKCKFLL..',
      '..LLFKcKKcKFLL..',
      '...LFKKKKKKFL...',
      '....PPFFFFPP....',
      '....WWWWWWWW....',
      '....pppppppp..W.',
      '....pppYYppp....',
      '.....pp..pp.....',
      '.....pp..pp.....',
      '................',
      '....SSSSSSSS....',
      '................',
    ],
    classes: CP_CLASSES,
  },
  agy: {
    rows: [
      '.......BB.......',
      '.....RRBBYY.....',
      '.......GG.......',
      '....wWWWWWWw....',
      '...WWNNNNNNWW...',
      '...WWNCNNCNWW...',
      '...WWNNNNNNWW...',
      '....wWWWWWWw....',
      '....WWBRYGWW....',
      '....WWWWWWWW....',
      '.....WW..WW.....',
      '.....LL..LL.....',
      '................',
      '................',
      '....SSSSSSSS....',
      '................',
    ],
    classes: AGY_CLASSES,
  },
  // TASK-139 DEC-200 2안(꼬리지느러미 고래): 시안 deepseek-bot-v1.html의 2안 16행 그대로. c=물줄기 · t=꼬리 · E=눈(깜빡임).
  deepseek: {
    rows: DEEPSEEK_ROWS,
    classes: {
      c: 'px-ds-spout',
      d: 'px-ds-dark',
      H: 'px-ds-head',
      h: 'px-ds-head-lt',
      W: 'px-ds-belly',
      t: 'px-ds-tail',
      E: 'px-bot-eye px-k-E',
      S: 'px-shadow',
    },
  },
  // TASK-156 DEC-229: 시안 grok-bot-redesign-v2.html의 `M3 · 다크 X 테크노킹` 16행 그대로(눈 반짝임 4곳만 V로 분리).
  // K/k=카본 수트 · R=붉은 레이저 선글라스 · V=선글라스 반짝임 · W=가슴 X·안테나 · O/Y=제트팩 불꽃(바깥/코어).
  grok: {
    rows: GROK_ROWS,
    classes: {
      K: 'px-gk-suit',
      k: 'px-gk-carbon',
      R: 'px-gk-visor',
      V: 'px-gk-x',
      W: 'px-gk-x',
      O: 'px-gk-flame',
      Y: 'px-gk-flame-core',
      S: 'px-shadow',
    },
  },
};

const TOMB_CLASSES: PixelClassMap = {
  S: 'px-tomb-stone',
  D: 'px-tomb-ink',
};

const GRAVE_SPRITES: Readonly<Record<CliId, GraveSpriteSpec>> = {
  claude: {
    ghost: {
      rows: ['.GGGGGG.', 'GGGGGGGG', 'GGKGGKGG', 'GGKGGKGG', 'GGGGGGGG', 'GGGGGGGG', 'GG.GG.GG', 'G..GG..G'],
      classes: { G: 'px-spirit', K: 'px-spirit-eye' },
    },
    halo: {
      rows: ['...AA...', '..AAAA..', '...AA...'],
      classes: { A: 'px-antenna' },
    },
    tomb: {
      rows: ['..SSSS..', '.SSSSSS.', 'SDSSSSDS', 'SDSSSSDS', 'SSSSSSSS', 'SSSDDSSS', 'SSSSSSSS', 'SSSSSSSS'],
      classes: TOMB_CLASSES,
    },
  },
  codex: {
    ghost: {
      rows: ['..GGGG..', '.GGGGGG.', 'GKKKKKKG', 'GKwKKwKG', 'GKKKKKKG', 'GGGGGGGG', 'GG.GG.GG', 'G..GG..G'],
      classes: { G: 'px-spirit', K: 'px-spirit-eye', w: 'px-white' },
    },
    halo: {
      rows: ['..AAAA..', '.A....A.', '..AAAA..'],
      classes: { A: 'px-antenna' },
    },
    tomb: {
      rows: ['..SSSS..', '.SSSSSS.', 'SSSDDSSS', 'SSDSSDSS', 'SSDSSDSS', 'SSSDDSSS', 'SSSSSSSS', 'SSSSSSSS'],
      classes: TOMB_CLASSES,
    },
  },
  copilot: {
    halo: {
      rows: [
        '.....LLLLLL.....',
        '....L......L....',
        '.....PPPPPP.....',
      ],
      classes: CP_CLASSES,
    },
    ghost: {
      rows: [
        '....PFKKKKFP....',
        '....PFKCKKFP....',
        '....PPPPPPPP....',
        '....PP.PP.PP....',
        '................',
      ],
      classes: CP_CLASSES,
    },
    tomb: {
      rows: [
        '................',
        '.....UUUUUU.....',
        '....UUKKKKUU....',
        '....UUKCCKUU....',
        '....UUUUUUUU....',
        '...DDDDDDDDDD...',
        '................',
        '................',
      ],
      classes: CP_CLASSES,
    },
  },
  agy: {
    halo: {
      rows: [
        '.......BB.......',
        '.....RRBBYY.....',
        '.......GG.......',
      ],
      classes: AGY_CLASSES,
    },
    ghost: {
      rows: [
        '.....WWWWWW.....',
        '....WWNNNNWW....',
        '....WNCNNCNW....',
        '....WWWWWWWW....',
        '....WW.WW.WW....',
        '................',
      ],
      classes: AGY_CLASSES,
    },
    tomb: {
      rows: [
        '.....UUUUUU.....',
        '....UUBBRYUU....',
        '....UUWWWWUU....',
        '....UUUUUUUU....',
        '...DDDDDDDDDD...',
        '................',
        '................',
      ],
      classes: AGY_CLASSES,
    },
  },
  // TASK-139: 딥시크 전용 유령(고래 유령, 꼬리 자국)·후광(물방울)·묘비(고래 문양).
  deepseek: {
    ghost: {
      rows: [
        '...cc...',
        '.GGGGGG.',
        'GGKGGKGG',
        'GGGGGGGt',
        'GGGGGGtt',
        'GGGGGGGt',
        'GG.GG.GG',
        'G.G..G.G',
      ],
      classes: { G: 'px-spirit', K: 'px-spirit-eye', c: 'px-ds-spout', t: 'px-ds-tail' },
    },
    halo: {
      rows: ['...cc...', '..dccd..'],
      classes: { c: 'px-ds-spout', d: 'px-ds-dark' },
    },
    tomb: {
      rows: [
        '..SSSS..',
        '.SSSSSS.',
        'SSSDDSSS',
        'SSDDDDSS',
        'SDDDDDDD',
        'SSDDDDSD',
        'SSSSSDSS',
        'SSSSSSSS',
      ],
      classes: TOMB_CLASSES,
    },
  },
  // TASK-156: Grok 전용 유령(붉은 선글라스·가슴 X)·후광(꺼진 불꽃)·묘비(X 문양).
  grok: {
    ghost: {
      rows: ['...W....', '.GGGGGG.', 'GGRRRRGG', 'GGGGGGGG', 'GGGWWGGG', 'GGGGGGGG', 'GG.GG.GG', 'G..GG..G'],
      classes: { G: 'px-spirit', R: 'px-gk-visor', W: 'px-gk-x' },
    },
    halo: {
      rows: ['...YY...', '..OYYO..'],
      classes: { O: 'px-gk-flame', Y: 'px-gk-flame-core' },
    },
    tomb: {
      rows: [
        '..SSSS..',
        '.SSSSSS.',
        'SDSSSSDS',
        'SSDSSDSS',
        'SSSDDSSS',
        'SSDSSDSS',
        'SDSSSSDS',
        'SSSSSSSS',
      ],
      classes: TOMB_CLASSES,
    },
  },
};

/**
 * Grok(M3) 몸: 수트(K·k) · 선글라스(R·V) · 가슴 X·안테나(W) · 제트팩 불꽃(O·Y)을 별도 <g>로 나눠
 * `office.css`의 `.px-gk-*` 규칙이 각각 움직이게 한다. 모든 상태가 같은 분할을 쓰므로 피곤·보건실에서도 불꽃·선글라스를 약하게 만들 수 있다.
 */
function GrokBody({ keyPrefix }: { readonly keyPrefix: string }) {
  const spec = BOT_SPRITES.grok;
  const part = (keep: string, key: string) => renderSprite({ rows: maskRows(spec.rows, keep), classes: spec.classes }, `${keyPrefix}-${key}`, 0, 0, 'S');
  return (
    <g className="px-gk-all">
      <g className="px-gk-body">{part('Kk', 'body')}</g>
      <g className="px-gk-visor-g">{part('RV', 'visor')}</g>
      <g className="px-gk-x-g">{part('W', 'x')}</g>
      <g className="px-gk-flame-g">{part('OY', 'flame')}</g>
    </g>
  );
}

/** 상태별 본체 스프라이트(S 그림자 제외). Grok만 부위별 그룹으로, 나머지는 기존 단일 렌더 그대로(마크업 무회귀). */
function BotSprite({ cli, keyPrefix }: { readonly cli: CliId; readonly keyPrefix: string }) {
  if (cli === 'grok') return <GrokBody keyPrefix={keyPrefix} />;
  return <>{renderSprite(BOT_SPRITES[cli], keyPrefix, 0, 0, 'S')}</>;
}

/**
 * 딥시크 고래(fresh): 몸·눈·꼬리(t)·물줄기(c)를 별도 <g>로 나눠 `office.css`의 `.px-ds-*` 단계 애니메이션이 각각 움직이게 한다.
 * 상위 `px-ds-all`이 몸 전체 출렁/점프, `px-ds-tail`이 꼬리 휘두름, `px-ds-spout`이 물줄기 오르내림.
 */
function DeepSeekFreshBot() {
  const spec = BOT_SPRITES.deepseek;
  const part = (keep: string, key: string) => renderSprite({ rows: maskRows(spec.rows, keep), classes: spec.classes }, `deepseek-${key}`, 0, 0, 'S');
  return (
    <>
      <rect className="px-shadow" x={4} y={14} width={8} height={1} opacity={0.22} />
      <g className="px-ds-all">
        <g className="px-ds-body">{part('HhdW', 'body')}</g>
        <g className="px-ds-eyes">{part('E', 'eyes')}</g>
        <g className="px-ds-tail-g">{part('t', 'tail')}</g>
        <g className="px-ds-spout-g">{part('c', 'spout')}</g>
      </g>
    </>
  );
}

type RedesignedCli = 'claude' | 'codex';

function isRedesigned(cli: CliId): cli is RedesignedCli {
  return cli === 'claude' || cli === 'codex';
}

function RedesignedShadow({ cli, opacity = 0.22 }: { readonly cli: RedesignedCli; readonly opacity?: number }) {
  const claude = cli === 'claude';
  return <rect className="px-shadow" x={claude ? 3 : 4} y={14} width={claude ? 10 : 8} height={1} opacity={opacity} />;
}

function RedesignedBody({ cli, tired = false, working = false }: {
  readonly cli: RedesignedCli;
  readonly tired?: boolean;
  readonly working?: boolean;
}) {
  const spec = BOT_SPRITES[cli];
  const part = (keep: string, key: string) => renderSprite({ ...spec, rows: maskRows(spec.rows, keep) }, key);

  if (cli === 'claude') {
    const rows = tired ? spec.rows.map((row, y) => y === 4 ? row.replaceAll('E', 'O') : row) : spec.rows;
    const eyes = maskRows(rows, 'E');
    return (
      <g className="px-ab-all">
        <g className="px-ab-body">{renderSprite({ ...spec, rows: maskRows(rows, 'O') }, 'body')}</g>
        <g className="px-ab-eyes">{renderSprite({ ...spec, rows: eyes }, 'eyes')}</g>
        <g className="px-claude-arm-left">{part('L', 'arm-left')}</g>
        <g className="px-claude-arm-right">{part('R', 'arm-right')}</g>
        <g className="px-claude-legs-a">{part('A', 'legs-a')}</g>
        <g className="px-claude-legs-b">{part('B', 'legs-b')}</g>
      </g>
    );
  }

  const eyes = { rows: maskRows(spec.rows, 'E'), classes: tired ? { E: 'px-strap' } : spec.classes };
  return (
    <g className="px-ab-all">
      <g className="px-codex-helmet">{part('GK', 'helmet')}</g>
      {working ? (
        <g className="px-codex-typing">
          {[6, 8, 10].map((x) => (
            <g className="px-codex-dot" key={x}><rect className="px-white" x={x} y={6} width={1} height={1} /></g>
          ))}
        </g>
      ) : (
        <g className="px-ab-eyes">{renderSprite(eyes, 'eyes', 0, tired ? 1 : 0)}</g>
      )}
      <g className="px-ab-body">{part('W', 'body')}</g>
      <g className="px-codex-hex">{part('H', 'hex')}</g>
      <g className="px-codex-legs">{part('L', 'legs')}</g>
    </g>
  );
}

function FreshBot({ cli, working }: { readonly cli: CliId; readonly working: boolean }) {
  if (cli === 'deepseek') return <DeepSeekFreshBot />;
  if (cli === 'grok') {
    return (
      <>
        <rect className="px-shadow" x={4} y={14} width={8} height={1} opacity={0.22} />
        <BotSprite cli={cli} keyPrefix="grok-fresh" />
      </>
    );
  }
  if (isRedesigned(cli)) {
    return <><RedesignedShadow cli={cli} /><RedesignedBody cli={cli} working={working} /></>;
  }
  return (
    <>
      <rect className="px-shadow" x={4} y={14} width={8} height={1} opacity={0.22} />
      <g className="px-anim-work"><BotSprite cli={cli} keyPrefix={`${cli}-fresh`} /></g>
    </>
  );
}

function TiredBot({ cli }: { readonly cli: CliId }) {
  const sweatY = cli === 'claude' ? 3 : 4;
  return (
    <>
      {isRedesigned(cli) ? (
        <><RedesignedShadow cli={cli} /><RedesignedBody cli={cli} tired /></>
      ) : (
        <>
          <rect className="px-shadow" x={4} y={14} width={8} height={1} opacity={0.22} />
          <g className="px-anim-work"><BotSprite cli={cli} keyPrefix={`${cli}-tired`} /></g>
        </>
      )}
      <g className="px-anim-sweat">
        <rect className="px-sweat" x={12} y={sweatY} width={1} height={2} />
        <rect className="px-sweat-lt" x={12} y={sweatY + 1} width={1} height={1} />
      </g>
      <rect className="px-cup" x={13} y={11} width={2} height={2} />
      <rect className="px-cup-handle" x={15} y={11} width={1} height={1} />
      {isRedesigned(cli) ? (
        <g className="px-anim-steam"><rect className="px-steam" x={13} y={10} width={1} height={1} opacity={0.75} /></g>
      ) : (
        <rect className="px-steam px-anim-steam" x={13} y={10} width={1} height={1} opacity={0.75} />
      )}
    </>
  );
}

function OverheatedBot({ cli }: { readonly cli: CliId }) {
  const redesigned = isRedesigned(cli);
  const claude = cli === 'claude';
  const towelY = redesigned ? 2 : 3;
  const maskY = claude ? 6 : 7;
  return (
    <>
      {redesigned ? <RedesignedShadow cli={cli} opacity={0.24} /> : <rect className="px-shadow" x={3} y={14} width={10} height={1} opacity={0.24} />}
      <g opacity={0.85}>
        <rect className="px-gloom" x={1} y={2} width={1} height={3} />
        <rect className="px-gloom-lt" x={claude ? 2 : 3} y={1} width={1} height={3} />
      </g>
      <g className="px-anim-steam">
        <rect className="px-haze" x={12} y={claude ? 1 : 2} width={1} height={1} />
        <rect className="px-flush" x={13} y={claude ? 0 : 1} width={1} height={1} />
      </g>
      <g className="px-anim-shake">
        {redesigned ? <RedesignedBody cli={cli} tired /> : <BotSprite cli={cli} keyPrefix={`${cli}-hot`} />}
        <rect className="px-towel-lt" x={5} y={towelY} width={6} height={1} />
        <rect className="px-towel" x={6} y={towelY} width={4} height={1} />
        {redesigned ? (
          <>
            <rect className="px-flush" x={4} y={6} width={1} height={1} />
            <rect className="px-flush" x={11} y={6} width={1} height={1} />
          </>
        ) : (
          <>
            <rect className="px-flush px-anim-fever" x={5} y={5} width={1} height={2} />
            <rect className="px-flush px-anim-fever" x={10} y={5} width={1} height={2} />
          </>
        )}
        <rect className="px-mask" x={6} y={maskY} width={4} height={2} />
        <rect className="px-strap" x={5} y={maskY} width={1} height={1} />
        <rect className="px-strap" x={10} y={maskY} width={1} height={1} />
        <rect className="px-mask-fold" x={7} y={maskY + 1} width={2} height={1} />
      </g>
      <g className="px-anim-sweat-fast">
        <rect className="px-sweat" x={claude ? 1 : 2} y={6} width={1} height={2} />
        <rect className="px-sweat" x={claude ? 14 : 13} y={5} width={1} height={2} />
        {!redesigned && (
          <>
            <rect className="px-sweat-mid" x={14} y={8} width={1} height={2} />
            <rect className="px-sweat-lt" x={1} y={9} width={1} height={1} />
          </>
        )}
      </g>
    </>
  );
}

/** 5시간 한도 소진: 보건실 침대에 누워 열패치·이불을 덮고 링거(수액 폴대·팩·방울) + Zz 수면 + 빈 배터리. */
function ClinicBot({ cli }: { readonly cli: CliId }) {
  const redesigned = isRedesigned(cli);
  const sleep = (
    <g className="px-zz-group" aria-hidden="true">
      <text className="px-zz" x={8.5} y={6.5}>Z</text>
      <text className="px-zz px-zz-2" x={10.2} y={5.1}>z</text>
      <text className="px-zz px-zz-3" x={11.5} y={4}>z</text>
    </g>
  );
  return (
    <>
      <rect className="px-bed" x={1} y={11} width={14} height={3} />
      <rect className="px-pillow" x={1} y={9} width={4} height={3} />
      <rect className="px-pillow-top" x={1} y={9} width={4} height={1} />
      <g className="px-anim-sick">
        <g transform="translate(0, -1) rotate(-90 8 8)">
          {redesigned ? <RedesignedBody cli={cli} tired /> : <BotSprite cli={cli} keyPrefix={`${cli}-clinic`} />}
        </g>
        <rect className="px-towel-lt" x={3} y={6} width={2} height={1} />
        <rect className="px-blanket" x={7} y={9} width={7} height={3} opacity={0.78} />
        <rect className="px-blanket-top" x={7} y={9} width={7} height={1} />
      </g>
      {!redesigned && sleep}
      <g className="px-iv" aria-hidden="true">
        <rect className="px-iv-pole" x={14} y={1} width={1} height={10} />
        <rect className="px-iv-pole" x={12} y={1} width={3} height={1} />
        <rect className="px-iv-bag" x={12} y={2} width={2} height={3} />
        <rect className="px-iv-bag-lt" x={12} y={2} width={1} height={2} />
        <rect className="px-iv-tube" x={13} y={5} width={1} height={4} />
        <rect className="px-iv-drop px-anim-drip" x={13} y={5} width={1} height={1} />
      </g>
      {redesigned && sleep}
      <g className="px-anim-battery">
        <rect className="px-battery" x={1} y={1} width={4} height={2} opacity={0.9} />
        <rect className="px-battery-in" x={2} y={1} width={2} height={2} />
        <rect className="px-battery" x={5} y={1} width={1} height={1} />
      </g>
    </>
  );
}

/** 주간(월간) 한도 소진: 흐려진 본체 위로 AI별 문양 묘비가 낙하하고, AI별 유령·후광이 둥둥 떠다닌다. */
function GraveBot({ cli }: { readonly cli: CliId }) {
  const grave = GRAVE_SPRITES[cli];
  return (
    <>
      {isRedesigned(cli) ? <RedesignedShadow cli={cli} /> : <rect className="px-shadow" x={4} y={14} width={8} height={1} opacity={0.22} />}
      <g className="px-grave-body" opacity={0.22}>
        <BotSprite cli={cli} keyPrefix={`${cli}-faded`} />
      </g>
      <g className="px-anim-tomb">{renderSprite(grave.tomb, `${cli}-tomb`, 4, 7)}</g>
      <g className="px-anim-halo">{renderSprite(grave.halo, `${cli}-halo`, 4, 0)}</g>
      <g className="px-anim-ghost">{renderSprite(grave.ghost, `${cli}-ghost`, 4, 2)}</g>
    </>
  );
}

/* TASK-158(DEC-233): 주황·앰버 3프레임 이글거리는 불꽃 부스트 v4. 정본 docs/design/v1.1/drafts/office-boost-mode-v4.html.
 * 좌표는 정본(24×28, 봇 본체가 x 4..20 · y 7)을 우리 16×16 봇 기준으로 (-4, -7) 옮겨 겹친다.
 * 색은 모두 office.css의 .px-boost-* 클래스(rgba)로만 지정한다(HEX·인라인 style 금지). */
type BoostPixelClass = 'px-boost-c' | 'px-boost-r' | 'px-boost-o' | 'px-boost-g' | 'px-boost-w';

function BoostRects({ rects }: { readonly rects: readonly (readonly [number, number, number, number, BoostPixelClass])[] }) {
  return (
    <>
      {rects.map(([x, y, width, height, cls], index) => (
        <rect key={`${cls}-${index}`} className={cls} x={x} y={y} width={width} height={height} />
      ))}
    </>
  );
}

const BOOST_FRAME_1: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [
  [4, 9, 16, 11, 'px-boost-c'], [5, 6, 14, 15, 'px-boost-c'], [3, 13, 18, 6, 'px-boost-c'],
  [5, 3, 3, 4, 'px-boost-r'], [6, 1, 2, 2, 'px-boost-o'], [10, 1, 3, 5, 'px-boost-r'], [11, -1, 2, 2, 'px-boost-g'],
  [15, 4, 3, 3, 'px-boost-r'], [6, 7, 12, 13, 'px-boost-o'], [7, 4, 2, 3, 'px-boost-o'], [11, 3, 2, 4, 'px-boost-g'], [15, 6, 2, 2, 'px-boost-o'],
];
const BOOST_FRAME_1_HI: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [
  [2, 10, 2, 7, 'px-boost-c'], [20, 12, 2, 5, 'px-boost-c'], [11, -2, 1, 2, 'px-boost-w'], [6, 0, 1, 1, 'px-boost-g'],
];
const BOOST_FRAME_2: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [
  [5, 8, 15, 12, 'px-boost-c'], [4, 11, 17, 9, 'px-boost-c'],
  [7, 4, 3, 3, 'px-boost-r'], [11, 0, 3, 6, 'px-boost-r'], [12, -1, 2, 2, 'px-boost-o'], [16, 2, 3, 5, 'px-boost-r'], [17, 0, 2, 2, 'px-boost-g'],
  [6, 8, 13, 12, 'px-boost-o'], [9, 5, 2, 3, 'px-boost-o'], [12, 2, 2, 5, 'px-boost-g'], [16, 4, 2, 3, 'px-boost-g'],
];
const BOOST_FRAME_2_HI: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [
  [2, 12, 2, 5, 'px-boost-c'], [20, 9, 2, 8, 'px-boost-c'], [17, -1, 1, 2, 'px-boost-w'], [12, -2, 2, 1, 'px-boost-w'],
];
const BOOST_FRAME_3: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [
  [3, 10, 18, 10, 'px-boost-c'], [5, 6, 14, 14, 'px-boost-c'],
  [4, 4, 3, 5, 'px-boost-r'], [5, 2, 2, 2, 'px-boost-g'], [9, 2, 6, 4, 'px-boost-r'], [11, 1, 2, 2, 'px-boost-o'], [17, 3, 3, 5, 'px-boost-r'], [18, 1, 1, 2, 'px-boost-o'],
  [5, 9, 14, 11, 'px-boost-o'], [6, 6, 2, 3, 'px-boost-g'], [10, 4, 4, 4, 'px-boost-g'], [16, 5, 2, 3, 'px-boost-g'],
];
const BOOST_FRAME_3_HI: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [
  [1, 12, 2, 5, 'px-boost-c'], [21, 11, 2, 6, 'px-boost-c'], [5, 0, 1, 2, 'px-boost-w'], [18, 0, 1, 1, 'px-boost-w'],
];
const BOOST_CORE: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [[7, 10, 10, 9, 'px-boost-g']];
const BOOST_CORE_HI: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [[8, 11, 8, 7, 'px-boost-w']];
const BOOST_EMBER_A: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [
  [3, 8, 1, 1, 'px-boost-o'], [20, 6, 1, 1, 'px-boost-g'], [6, 3, 1, 1, 'px-boost-r'],
];
const BOOST_EMBER_A_HI: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [
  [2, 5, 1, 1, 'px-boost-w'], [21, 9, 1, 1, 'px-boost-o'], [13, -1, 1, 1, 'px-boost-w'],
];
const BOOST_EMBER_B: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [
  [4, 14, 1, 1, 'px-boost-g'], [19, 12, 1, 1, 'px-boost-r'], [17, 2, 1, 1, 'px-boost-o'],
];
const BOOST_EMBER_B_HI: readonly (readonly [number, number, number, number, BoostPixelClass])[] = [
  [10, -2, 1, 1, 'px-boost-w'], [7, 0, 1, 1, 'px-boost-g'], [16, 0, 1, 1, 'px-boost-w'], [2, 11, 1, 1, 'px-boost-g'],
];

function BoostFlame({ tier, count, apiZombie = false }: { readonly tier: 2 | 3; readonly count: number; readonly apiZombie?: boolean }) {
  const hi = tier >= 3;
  const badgeLabel = apiZombie ? `🔥⚡×${count}` : `🔥×${count}`;
  // 정본 배지 폭 11.5(="🔥×2")를 기준으로, API 좀비 배지(="🔥⚡×2")는 14.8, 두 자리 이상은 자리당 2.6만큼 넓힌다.
  const digits = String(count).length;
  const badgeWidth = (apiZombie ? 14.8 : 11.5) + Math.max(0, digits - 1) * 2.6;
  return (
    <>
      <g transform="translate(-4, -7)">
        <g className={apiZombie ? 'bot-flame-wrap is-zombie-flame' : 'bot-flame-wrap'}>
          <g className="bot-flame-f1">
            <BoostRects rects={BOOST_FRAME_1} />
            {hi && <BoostRects rects={BOOST_FRAME_1_HI} />}
          </g>
          <g className="bot-flame-f2">
            <BoostRects rects={BOOST_FRAME_2} />
            {hi && <BoostRects rects={BOOST_FRAME_2_HI} />}
          </g>
          <g className="bot-flame-f3">
            <BoostRects rects={BOOST_FRAME_3} />
            {hi && <BoostRects rects={BOOST_FRAME_3_HI} />}
          </g>
          <g className="bot-flame-core">
            <BoostRects rects={BOOST_CORE} />
            {hi && <BoostRects rects={BOOST_CORE_HI} />}
          </g>
        </g>
        <g className="bot-ember-a">
          <BoostRects rects={BOOST_EMBER_A} />
          {hi && <BoostRects rects={BOOST_EMBER_A_HI} />}
        </g>
        <g className="bot-ember-b">
          <BoostRects rects={BOOST_EMBER_B} />
          {hi && <BoostRects rects={BOOST_EMBER_B_HI} />}
        </g>
      </g>
      <g className={apiZombie ? 'bot-boost-badge is-zombie-flame' : 'bot-boost-badge'} transform="translate(8.5, -11)">
        <rect className="bot-boost-badge-bg" x={0} y={0} width={badgeWidth} height={6.2} rx={1.6} strokeWidth={0.45} />
        <text className="bot-boost-badge-text" x={badgeWidth / 2} y={4.7} textAnchor="middle">
          {badgeLabel}
        </text>
      </g>
    </>
  );
}

/** TASK-315(DEC-479): Z1 클래식 민트 좀비 팔레트 매핑(구독형 3-AI 고유 16×16 실루엣 유지). */
const ZOMBIE_CLASSES: Readonly<Record<ApiTokenCliId, PixelClassMap>> = {
  claude: { O: 'px-z-skin', L: 'px-z-dark', R: 'px-z-dark', A: 'px-z-deep', B: 'px-z-deep', E: 'px-z-eye' },
  codex: { G: 'px-z-skin', K: 'px-z-deep', E: 'px-z-eye', W: 'px-z-light', H: 'px-z-deep', L: 'px-z-dark' },
  grok: { k: 'px-z-deep', K: 'px-z-dark', R: 'px-z-eye', V: 'px-z-eye', W: 'px-z-light', O: 'px-z-skin', Y: 'px-z-spark' },
};

function ZombieBot({ cli }: { readonly cli: ApiTokenCliId }) {
  const spec: SpriteSpec = { rows: BOT_SPRITES[cli].rows, classes: ZOMBIE_CLASSES[cli] };
  return (
    <>
      <rect className="px-shadow" x={4} y={14} width={8} height={1} opacity={0.28} />
      <g className="px-zombie-all">
        {renderSprite(spec, `${cli}-zombie`, 0, 0, 'S')}
        <rect className="px-z-band" x={4} y={2} width={8} height={1} />
        <rect className="px-z-band-shade" x={5} y={3} width={6} height={1} />
        <rect className="px-z-stitch" x={10} y={2} width={1} height={2} />
        <g className="px-zombie-spark">
          <rect className="px-z-spark" x={13} y={0} width={2} height={1} />
          <rect className="px-z-spark-lime" x={12} y={1} width={2} height={1} />
          <rect className="px-z-spark" x={13} y={2} width={2} height={1} />
          <rect className="px-z-spark-api" x={1} y={1} width={1} height={1} />
        </g>
      </g>
    </>
  );
}

function ZombieCoin({ x, y, slot }: { readonly x: number; readonly y: number; readonly slot: 1 | 2 | 3 }) {
  return (
    <g className={`px-z-coin px-z-coin-${slot}`}>
      <rect className="px-z-coin-rim" x={x} y={y} width={3} height={4} />
      <rect className="px-z-coin-face" x={x} y={y} width={2} height={3} />
      <rect className="px-z-coin-shine" x={x + 1} y={y + 1} width={1} height={2} />
    </g>
  );
}

/** TASK-315(DEC-480): API 좀비 우측 띠링띠링 황금 픽셀 코인 소모 이펙트(기본 1개 → 2× 2개 → 3× 3개). */
function ZombieCoins({ tier }: { readonly tier: 0 | 2 | 3 }) {
  return (
    <g className="px-zombie-coins" aria-hidden="true">
      <ZombieCoin x={16} y={3} slot={1} />
      {tier >= 2 && <ZombieCoin x={17} y={8} slot={2} />}
      {tier >= 3 && <ZombieCoin x={15} y={11} slot={3} />}
    </g>
  );
}

type FlightCli = 'agy' | 'copilot';

const FLIGHT_STATES: Readonly<Record<FlightCli, Record<'tired' | 'overheated' | 'clinic', SpriteSpec & { readonly effects: string }>>> = {
  agy: {
    tired: {
      rows: [
        '.......BB.......',
        '.....RRBBYY...T.',
        '.......GG.....T.',
        '....wWWWWWWw....',
        '...WWNNNNNNWW...',
        '...WWNNNNNNWW...',
        '...WWNCNNCNWW...',
        '....wWWWWWWw....',
        '....WWBRYGWW.MM.',
        '....WWWWWWWW.MM.',
        '.....WW..WW.....',
        '.....LL..LL.....',
        '................',
        '................',
        '....SSSSSSSS....',
        '................',
      ],
      classes: AGY_CLASSES,
      effects: 'T',
    },
    overheated: {
      rows: [
        '....K..BB..K....',
        '.....RRBBYY.....',
        '...K...GG...K...',
        '....wWWWWWWw....',
        '...WWKKKKKKWW...',
        '...WWKCKKCKWW...',
        '...WWKKKKKKWW...',
        '....wWWWWWWw....',
        '....WWBRYGWW....',
        '....WWWWWWWW....',
        '.....WW..WW.....',
        '.....KK..KK.....',
        '................',
        '................',
        '....SSSSSSSS....',
        '................',
      ],
      classes: AGY_CLASSES,
      effects: 'K',
    },
    clinic: {
      rows: [
        '.............II.',
        '............I..I',
        '....Z..Z....I..I',
        '.............II.',
        '.............I..',
        '.............I..',
        '.............I..',
        '..wWWw.......I..',
        '.WWNNWWBBBBBBBI.',
        '.WWNKWWBRYGWWWI.',
        '.WWWWWWBBBBBBBI.',
        '..UUUUUUUUUUUU..',
        '..U..........U..',
        '..U..........U..',
        '................',
        '................',
      ],
      classes: AGY_CLASSES,
      effects: 'Z',
    },
  },
  copilot: {
    tired: {
      rows: [
        '..............T.',
        '.....PPPPPP...T.',
        '....PPFFFFPP....',
        '...LFKKKKKKFL...',
        '..LLFKKKKKKFLL..',
        '..LLFKcKKcKFLL..',
        '...LFKKKKKKFL...',
        '....PPFFFFPP....',
        '....WWWWWWWW.MM.',
        '....pppppppp.MM.',
        '....pppYYppp....',
        '.....pp..pp.....',
        '.....pp..pp.....',
        '................',
        '....SSSSSSSS....',
        '................',
      ],
      classes: CP_CLASSES,
      effects: 'T',
    },
    overheated: {
      rows: [
        '....R......R....',
        '.....PPPPPP.....',
        '...RPPFFFFPPR...',
        '...LFKKKKKKFL...',
        '..LLFKRKKRKFLL..',
        '..LLFKRKKRKFLL..',
        '...LFKKKKKKFL...',
        '....PPFFFFPP....',
        '....WWWWWWWW....',
        '....pppppppp..W.',
        '....pppYYppp....',
        '.....pp..pp.....',
        '.....pp..pp.....',
        '................',
        '....SSSSSSSS....',
        '................',
      ],
      classes: CP_CLASSES,
      effects: 'R',
    },
    clinic: {
      rows: [
        '.............II.',
        '............I..I',
        '....Z..Z....I..I',
        '.............II.',
        '.............I..',
        '.............I..',
        '.............I..',
        '..PPPP.......I..',
        '.PFKKFPPppppppI.',
        '.PFKKFPPpYYpppI.',
        '.PPPPPPPppppppI.',
        '..UUUUUUUUUUUU..',
        '..U..........U..',
        '..U..........U..',
        '................',
        '................',
      ],
      classes: CP_CLASSES,
      effects: 'Z',
    },
  },
};

function FlightFreshBot({ cli }: { readonly cli: FlightCli }) {
  const spec = BOT_SPRITES[cli];
  const part = (key: string, keep: string, start = 0, end = 16) =>
    renderSprite({ ...spec, rows: maskRows(spec.rows.slice(start, end), keep) }, key, 0, start);
  return (
    <>
      <g className="px-flight-ground">{part('shadow', 'S')}</g>
      <g className="px-flight-body">
        {cli === 'agy' ? (
          <>
            {part('shell', 'WwdN')}
            <g className="px-agy-stripe">{part('stripe', 'BRYG', 8, 9)}</g>
            <g className="px-flight-eyes">{part('eyes', 'C')}</g>
            <g className="px-agy-star">{part('star', 'BRYG', 0, 3)}</g>
            <g className="px-agy-boost">{part('boost', 'L')}</g>
          </>
        ) : (
          <>
            {part('helmet', 'PpFK')}
            {part('scarf-neck', 'W', 8, 9)}
            <g className="px-copilot-ear">{part('ear', 'L')}</g>
            <g className="px-copilot-badge">{part('badge', 'Y')}</g>
            <g className="px-flight-eyes">{part('eyes', 'Cc')}</g>
            <g className="px-copilot-scarf">{part('scarf', 'W', 9, 10)}</g>
          </>
        )}
      </g>
    </>
  );
}

function FlightBot({ cli, tier, restKind }: { readonly cli: FlightCli; readonly tier: BotConditionTier; readonly restKind: RestKind }) {
  if (tier === 'fresh') return <FlightFreshBot cli={cli} />;
  if (tier === 'exhausted' && restKind === 'weekly') {
    const grave = GRAVE_SPRITES[cli];
    const tombY = cli === 'agy' ? 9 : 8;
    return (
      <>
        <g className="px-anim-halo">{renderSprite(grave.halo, 'halo')}</g>
        <g className="px-anim-ghost">{renderSprite(grave.ghost, 'ghost', 0, 3)}</g>
        <g className="px-anim-tomb">{renderSprite(grave.tomb, 'tomb', 0, tombY)}</g>
      </>
    );
  }

  const spec = FLIGHT_STATES[cli][tier === 'exhausted' ? 'clinic' : tier];
  const bodyRows = spec.rows.map((row) => [...row].map((ch) => spec.effects.includes(ch) ? '.' : ch).join(''));
  return (
    <>
      <g className="px-flight-body">{renderSprite({ ...spec, rows: bodyRows }, 'body')}</g>
      <g className="px-flight-effects">{renderSprite({ ...spec, rows: maskRows(spec.rows, spec.effects) }, 'effects')}</g>
    </>
  );
}

export function PixelBot({ cli, tier, working, animated, label, restKind = 'none', boostCount, apiZombie = false, x, y, width, height, className }: Props) {
  const isZombie = apiZombie === true && isApiTokenCli(cli);
  const restClass = isZombie ? '' : tier === 'exhausted' ? (restKind === 'weekly' ? 'rest-grave' : 'rest-clinic') : '';
  const boost = boostLevelOf({ working, exhausted: tier === 'exhausted', taskCount: boostCount ?? 0, apiZombie: isZombie });
  const boostClass = boost.active ? `bot-boost-${boost.tier}` : '';
  const cls = ['pixelbot', `bot-${cli}`, `tier-${tier}`, restClass, isZombie ? 'is-api-zombie' : '', working ? 'working' : '', boostClass, animated ? '' : 'anim-static', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <svg className={cls} x={x} y={y} width={width} height={height} viewBox="0 0 16 16" shapeRendering="crispEdges" role="img" aria-label={label}>
      {boost.active && (boost.tier === 2 || boost.tier === 3) && <BoostFlame tier={boost.tier} count={boost.count} apiZombie={isZombie} />}
      {isZombie ? (
        <>
          <ZombieBot cli={cli} />
          <ZombieCoins tier={boost.tier} />
        </>
      ) : cli === 'agy' || cli === 'copilot' ? (
        <FlightBot cli={cli} tier={tier} restKind={restKind} />
      ) : tier === 'fresh' ? (
        <FreshBot cli={cli} working={working} />
      ) : tier === 'tired' ? (
        <TiredBot cli={cli} />
      ) : tier === 'overheated' ? (
        <OverheatedBot cli={cli} />
      ) : restKind === 'weekly' ? (
        <GraveBot cli={cli} />
      ) : (
        <ClinicBot cli={cli} />
      )}
    </svg>
  );
}

/** 딥시크 8×8 미니 고래 도안(시험이 8행×8열을 확인한다). */
export const DEEPSEEK_MINI_ROWS: readonly string[] = [
  '...c....',
  '..HHHH..',
  '.HEHHEH.',
  '.HHHHHHt',
  '.HWWWWtt',
  '..HWWHt.',
  '..H..H..',
  '........',
];
const DEEPSEEK_MINI_CLASSES: PixelClassMap = {
  c: 'px-ds-spout',
  H: 'px-ds-head',
  W: 'px-ds-belly',
  t: 'px-ds-tail',
  E: 'px-mini-eye',
};

const MINI_ROWS: Readonly<Record<Exclude<CliId, 'deepseek'>, readonly string[]>> = {
  agy: [
    '...BB...',
    '..R..Y..',
    '.wWGGWw.',
    '.WCNNCW.',
    '.WNNNNW.',
    '.WWWWWW.',
    '..BRYG..',
    '..L..L..',
  ],
  copilot: [
    '..PPPP..',
    '.PPFFPP.',
    'LFCKKCFL',
    'LFcKKcFL',
    '.WWWWWW.',
    '.ppYYppW',
    '..pppp..',
    '..p..p..',
  ],
  // TASK-156: M3 8×8 미니(안테나·선글라스·가슴 X·제트팩 불꽃).
  grok: [
    '...W....',
    '..kKKk..',
    '.kRRRRk.',
    '.kKKKKk.',
    '.OKWWKO.',
    '.OKKKKO.',
    '..kKKk..',
    '..O..O..',
  ],
  claude: [
    '........',
    '.OOOOOO.',
    '.OEOOEO.',
    '.OOOOOO.',
    'OOOOOOOO',
    '.OOOOOO.',
    '.O.OO.O.',
    '........',
  ],
  codex: [
    '..GGGG..',
    '.GGGGGG.',
    'GKEKKEKG',
    '.GKKKKG.',
    '..GGGG..',
    '.WWGGWW.',
    '.WWGGWW.',
    '..W..W..',
  ],
};

/** 하위 세션용 8×8 미니 도트봇. */
export function MiniBot({
  cli,
  running,
  animated,
  label,
  x,
  y,
  width,
  height,
}: {
  readonly cli: CliId;
  readonly running: boolean;
  readonly animated: boolean;
  readonly label: string;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
}) {
  const cls = ['pixelbot', 'mini', `bot-${cli}`, 'tier-fresh', running ? 'working' : '', animated ? '' : 'anim-static'].filter(Boolean).join(' ');
  if (cli === 'deepseek') {
    // TASK-139: 8×8 미니 고래(물줄기·꼬리·흰 배). 16×16 도안과 같은 팔레트 클래스를 쓴다.
    return (
      <svg className={cls} x={x} y={y} width={width} height={height} viewBox="0 0 8 8" shapeRendering="crispEdges" role="img" aria-label={label}>
        <g className="px-anim-work">{renderSprite({ rows: DEEPSEEK_MINI_ROWS, classes: DEEPSEEK_MINI_CLASSES }, 'deepseek-mini')}</g>
      </svg>
    );
  }
  const spec = { rows: MINI_ROWS[cli], classes: BOT_SPRITES[cli].classes };
  return (
    <svg className={cls} x={x} y={y} width={width} height={height} viewBox="0 0 8 8" shapeRendering="crispEdges" role="img" aria-label={label}>
      <g className="px-anim-work">{renderSprite(spec, `${cli}-mini`)}</g>
    </svg>
  );
}
