/**
 * 데모 데이터(전부 합성). preload에 ipc가 없는 단독·스모크 모드에서만 쓴다.
 * 실제 대화 원문·사용자 정보·계정 정보는 포함하지 않는다.
 */

import type { CliId } from '../../../contracts/cli-adapter';
import type { SessionState } from '../../../contracts/hub-events';
import type {
  ActivityEventKind,
  ActivityEventRecord,
  ActivitySummaryResponse,
  CliQuotaPayload,
  GateOpenedPayload,
  GlobalAppSettings,
  ModelSwitchStatePayload,
  PreviewEntry,
  ProjectBackgroundStatus,
  ProjectRuleFileName,
  RoleProposalPayload,
  ProjectSummary,
  QueueItem,
  SetupDiagnoseResult,
} from '../../../contracts/ipc-channels';
import type { ChatTranscriptItem, NormalizedChatEvent } from '../../../contracts/protocol-engine';
import { dayKey } from '../logic/activity';
import { applyChatEvents, chatViewFromTranscript, type ChatView } from '../logic/chat-stream';
import type { QuotaSnapshots } from '../logic/quota';
import { DEFAULT_GLOBAL_SETTINGS } from '../logic/settings';

const T = '2026-12-11T09:14:';

export const DEMO_PROJECTS: readonly ProjectSummary[] = [
  {
    id: 'demo-pnp',
    name: 'PNP_FINANCE',
    initials: 'PNP',
    dirPath: 'C:\\Dev\\PNP_FINANCE',
    kitVersion: 'v1.0',
    orgPreset: 'B',
    plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
    roles: [
      { rank: 'Head', dept: 'PM·아키텍처 지휘실', cli: 'claude', model: 'Opus 5.6', effort: 'high' },
      { rank: 'Body', dept: '코어 구현팀', cli: 'claude', model: 'Opus 5.6', effort: 'high' },
      { rank: 'Body', dept: '보안·테스트 QA팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
      { rank: 'Body', dept: '디자인팀', cli: 'agy', model: 'gemini-4-neon', effort: 'medium' },
      { rank: 'Body', dept: '리서치·문서팀', cli: 'copilot', model: 'auto', effort: 'medium' },
    ],
    hasHub: true,
    hasGit: true,
    lastOpenedAt: '2026-12-11T09:00:00Z',
  },
  {
    id: 'demo-ais',
    name: 'AIS_STUDIO',
    initials: 'AIS',
    dirPath: 'C:\\Dev\\AIS_STUDIO',
    kitVersion: 'v1.0',
    orgPreset: 'C',
    plans: { claude: 'disabled', codex: 'free', gemini: 'free' },
    customPlansOverride: true,
    roles: [
      { rank: 'Head', dept: '크리에이티브 디렉터', cli: 'agy', model: 'gemini-4-hydrogen (무료)', effort: 'medium' },
      { rank: 'Body', dept: '퍼블리싱·3D검증팀', cli: 'codex', model: 'GPT-6 Luna / Mini (무료)', effort: 'medium' },
    ],
    hasHub: true,
    hasGit: true,
    lastOpenedAt: '2026-12-10T18:00:00Z',
  },
];

export const DEMO_STATES: readonly SessionState[] = ['IDLE_PROMPT', 'BUSY', 'AWAITING_USER_TUI', 'PAUSED'];

const USAGE = { inputTokens: 18_400, outputTokens: 2_100, cachedInputTokens: 12_000, thinkingTokens: 640, contextUsed: 41_000, contextSize: 200_000 };

function headTranscript(): ChatTranscriptItem[] {
  return [
    { kind: 'user', id: 'd0-1', at: `${T}02Z`, turnId: 'dt0', text: 'TASK-012 보고 확인해', origin: 'user' },
    { kind: 'thinking', id: 'd0-2', at: `${T}05Z`, turnId: 'dt0', text: '보고서 6개 섹션, REQ 근거, 완료 마커, 허용 경로를 순서대로 대조한다.', summarized: true },
    {
      kind: 'tool',
      id: 'd0-3',
      at: `${T}06Z`,
      turnId: 'dt0',
      toolKind: 'execute',
      name: 'Bash',
      title: 'git --no-optional-locks status --short',
      input: 'git --no-optional-locks status --short',
      status: 'completed',
      output: ' M _ai_hub/00_plan/STATUS.md\n M app/src/components/Chart.tsx',
      exitCode: 0,
      changes: [],
    },
    {
      kind: 'tool',
      id: 'd0-4',
      at: `${T}07Z`,
      turnId: 'dt0',
      toolKind: 'edit',
      name: 'Edit',
      title: '_ai_hub/00_plan/STATUS.md',
      input: '{"file_path":"_ai_hub/00_plan/STATUS.md"}',
      status: 'completed',
      output: '1줄 변경',
      exitCode: null,
      changes: [{ path: '_ai_hub/00_plan/STATUS.md', kind: 'update', diff: '@@ -3 +3 @@\n-| TASK-012 | 진행중 |\n+| TASK-012 | 검수완료 |' }],
    },
    {
      kind: 'assistant',
      id: 'd0-5',
      at: `${T}09Z`,
      turnId: 'dt0',
      markdown: '**TASK-012 전수 검수 통과** — 완료 마커, REQ 4/4 근거, 허용 경로가 모두 일치합니다.\n\n- `STATUS.md`를 `검수완료`로 갱신\n- 다음 지시서 후보: TASK-014',
    },
    { kind: 'turn-end', id: 'd0-6', at: `${T}10Z`, turnId: 'dt0', stopReason: 'end_turn', usage: USAGE },
  ];
}

function ev(seq: number, e: Record<string, unknown>): NormalizedChatEvent {
  return { sessionId: 'demo', seq, at: `${T}${String(20 + seq).padStart(2, '0')}Z`, ...e } as unknown as NormalizedChatEvent;
}

function subagent(seq: number, id: string, label: string): NormalizedChatEvent {
  return ev(seq, { type: 'tool.started', turnId: 'dt1', toolCallId: id, kind: 'subagent', name: 'Task', title: label, input: '{}', paths: [], parentToolCallId: null, subagentLabel: label });
}

/** 역할별 합성 대화 화면(기록 + 진행 중 이벤트). */
export function demoChat(roleIndex: number): ChatView {
  if (roleIndex === 0) {
    return applyChatEvents(chatViewFromTranscript(headTranscript(), true, 'IDLE_PROMPT'), [
      ev(1, { type: 'session.bound', cli: 'claude', engine: 'claude-stream-json', providerSessionId: null, cliVersion: '2.1', model: 'Opus 5.6', effort: 'high', permissionMode: 'proactive', resumed: true }),
    ]);
  }
  if (roleIndex === 1) {
    return applyChatEvents(chatViewFromTranscript([], false, 'STARTING'), [
      ev(1, { type: 'session.bound', cli: 'claude', engine: 'claude-stream-json', providerSessionId: null, cliVersion: '2.1', model: 'Opus 5.6', effort: 'high', permissionMode: 'accept-edits', resumed: true }),
      ev(2, { type: 'user.message', turnId: 'dt1', text: 'TASK-014 진행해', origin: 'chain', attachments: [] }),
      ev(3, { type: 'turn.started', turnId: 'dt1', origin: 'chain' }),
      ev(4, { type: 'text.delta', turnId: 'dt1', messageId: 'dm1', delta: '세부 단계 2/4 진행 중입니다. 테스트를 먼저 작성했고 하위 에이전트로 조사를 나눴습니다.' }),
      subagent(5, 'sa1', 'API 조사'),
      subagent(6, 'sa2', '테스트 보강'),
      subagent(7, 'sa3', '리뷰어'),
      subagent(8, 'sa4', '문서 정리'),
      ev(9, { type: 'tool.completed', turnId: 'dt1', toolCallId: 'sa4', status: 'completed', output: '요약 완료', exitCode: null, changes: [] }),
      ev(10, { type: 'tool.started', turnId: 'dt1', toolCallId: 'dc1', kind: 'execute', name: 'Bash', title: 'rm -rf dist', input: 'rm -rf dist', paths: ['dist'], parentToolCallId: null, subagentLabel: null }),
      ev(11, {
        type: 'approval.requested',
        turnId: 'dt1',
        approvalId: 'dap1',
        toolCallId: 'dc1',
        toolName: 'Bash',
        kind: 'command',
        title: '빌드 산출물 폴더 삭제',
        detail: 'rm -rf dist',
        changes: [],
        allowed: ['allow-once', 'deny'],
        gateRules: ['G-03'],
      }),
      ev(12, { type: 'usage.updated', turnId: 'dt1', usage: { ...USAGE, contextUsed: 128_000 } }),
    ]);
  }
  if (roleIndex === 3) {
    return applyChatEvents(chatViewFromTranscript([], false, 'STARTING'), [
      ev(1, { type: 'session.bound', cli: 'agy', engine: 'agy-acp', providerSessionId: null, cliVersion: '1.5.28', model: 'gemini-4-neon', effort: 'medium', permissionMode: 'proactive', resumed: true }),
      ev(2, { type: 'user.message', turnId: 'dt3', text: '랜딩 히어로 이미지 3안 생성해줘', origin: 'user', attachments: [] }),
      ev(3, { type: 'turn.started', turnId: 'dt3', origin: 'user' }),
      ev(4, { type: 'tool.started', turnId: 'dt3', toolCallId: 'n1', kind: 'image', name: 'nanobanana.generate', title: '1536×1024 · 3장 요청', input: '{"count":3}', paths: [], parentToolCallId: null, subagentLabel: 'NanoBanana' }),
      ev(5, { type: 'tool.completed', turnId: 'dt3', toolCallId: 'n1', status: 'failed', output: 'NanoBanana image generation failed (HTTP 503 · server overloaded)', exitCode: null, changes: [] }),
      ev(6, { type: 'media.generated', turnId: 'dt3', mediaId: 'img0', kind: 'image', path: 'out/hero-draft.svg', mime: 'image/svg+xml', toolCallId: null, origin: 'directory-watch' }),
      ev(7, { type: 'turn.completed', turnId: 'dt3', stopReason: 'end_turn', usage: null }),
    ]);
  }
  return chatViewFromTranscript(
    [
      { kind: 'user', id: `d${roleIndex}-1`, at: `${T}30Z`, turnId: 'dtx', text: 'TASK-016 진행해', origin: 'user' },
      { kind: 'assistant', id: `d${roleIndex}-2`, at: `${T}40Z`, turnId: 'dtx', markdown: '보안 점검 1/3 단계를 끝냈습니다. 다음 지시를 기다립니다.' },
    ],
    false,
    'IDLE_PROMPT',
  );
}

/** 데모 작성창 전송: user.message → 짧은 답 → turn.completed 합성 이벤트. */
export function demoTurnEvents(lastSeq: number, text: string): NormalizedChatEvent[] {
  const turnId = `demo-turn-${lastSeq + 1}`;
  return [
    ev(lastSeq + 1, { type: 'user.message', turnId, text, origin: 'user', attachments: [] }),
    ev(lastSeq + 2, { type: 'turn.started', turnId, origin: 'user' }),
    ev(lastSeq + 3, { type: 'text.delta', turnId, messageId: `${turnId}-m`, delta: '데모 모드입니다. 실제 CLI 응답은 앱 IPC 연결 후 `chat:event`로 표시됩니다.' }),
    ev(lastSeq + 4, { type: 'turn.completed', turnId, stopReason: 'end_turn', usage: null }),
  ];
}

export function demoRaw(title: string): string {
  return [
    `\x1b[38;5;244m[ ${title} ]\x1b[0m`,
    '> TASK-012 보고 확인해',
    '',
    '\x1b[32m●\x1b[0m Read(_ai_hub/claude/reports/TASK-012_report.md)',
    '\x1b[32m●\x1b[0m Bash(git --no-optional-locks status --short)',
    '  M _ai_hub/00_plan/STATUS.md',
    '',
    '데모 모드 — 비상 터미널(PTY) 출력은 앱 IPC 연결 후 session:output으로 표시됩니다.',
    '> ',
  ].join('\r\n');
}

export const DEMO_QUEUE: readonly QueueItem[] = [
  { ai: 'claude', taskId: 'TASK-014', status: '진행중 2/4', recommendedModel: 'Opus + high', position: 1 },
  { ai: 'claude', taskId: 'TASK-015', status: '대기', recommendedModel: 'Sonnet + medium', position: 2 },
  { ai: 'codex', taskId: 'TASK-016', status: '대기', recommendedModel: 'GPT-6.2 Astra + high', position: 1 },
  { ai: 'gemini', taskId: 'TASK-017', status: '대기', recommendedModel: null, position: 1 },
];

export const DEMO_GATES: readonly GateOpenedPayload[] = [
  {
    gateId: 'demo-g7',
    ruleId: 'G-07',
    taskId: 'TASK-016',
    sessionId: 'demo-2',
    evidence: ['CONTRACTS.md C-03 SHA-256 불일치(rev-5 대비)', '보고서 §3 신고 경로 밖 변경 0건'],
    proposedInput: null,
    dryRun: true,
  },
  {
    gateId: 'demo-g1',
    ruleId: 'G-01',
    taskId: 'TASK-016',
    sessionId: 'demo-0',
    evidence: ['TASK-016 보고서 전체 상태: 부분완료'],
    proposedInput: 'TASK-016 보고 확인해',
    dryRun: true,
  },
];

export const DEMO_SWITCHES: readonly ModelSwitchStatePayload[] = [
  {
    switchId: 'demo-sw1',
    sessionId: 'demo-1',
    from: { model: 'Opus 5.6', effort: 'high' },
    to: { model: 'Opus 5.6', effort: 'xhigh' },
    status: 'awaiting-approval',
    highCostUpgrade: true,
    detail: 'TASK-018 지시서 권장: Opus + xhigh',
  },
];

function demoQuota(cli: CliId, plan: string, five: number, weekly: number, condition: CliQuotaPayload['condition'], resetsAt: string | null = null): CliQuotaPayload {
  return {
    cli,
    detectedAt: '2026-12-11T09:00:00Z',
    installed: true,
    loggedIn: true,
    detectedPlan: plan,
    rawPlanLabel: null,
    fiveHour: { windowLabel: '5h', remainingPct: five, usedPct: 100 - five, resetsAt },
    weekly: { windowLabel: 'weekly', remainingPct: weekly, usedPct: 100 - weekly, resetsAt: '2026-12-15T00:00:00Z' },
    condition,
    source: 'cli-live',
    error: null,
  };
}

export const DEMO_QUOTA: QuotaSnapshots = {
  claude: demoQuota('claude', 'max', 72, 58, 'fresh', '2026-12-11T12:00:00Z'),
  codex: demoQuota('codex', 'plus', 9, 40, 'overheated', '2026-12-11T11:20:00Z'),
  agy: demoQuota('agy', 'pro', 0, 33, 'exhausted', '2026-12-11T13:30:00Z'),
  // DEC-47: copilot은 월간 프리미엄 한도 한 창만 있다(5시간 창 없음). 월간 창은 weekly 칸에 담아 보낸다고 가정한 데모 값.
  copilot: {
    ...demoQuota('copilot', 'pro_student', 0, 0, 'fresh'),
    fiveHour: null,
    weekly: { windowLabel: 'monthly', remainingPct: 64, usedPct: 36, resetsAt: '2027-01-01T00:00:00Z' },
  },
  // TASK-139: 딥시크는 종량제라 5시간·주간 막대가 없고 잔액 한 줄만 있다(데모 값).
  deepseek: {
    cli: 'deepseek', detectedAt: '2026-12-11T12:00:00Z', installed: true, loggedIn: true, detectedPlan: 'pay-as-you-go', rawPlanLabel: '잔액 약 $3.40',
    fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-live', error: null,
  },
};

export const DEMO_SETTINGS: GlobalAppSettings = DEFAULT_GLOBAL_SETTINGS;

const DEMO_ACTIVITY_DAYS = 182;
const DEMO_ACTIVITY_RECENT = 30;

const DEMO_ACTIVITY_WHO: readonly { readonly cli: CliId; readonly dept: string; readonly projectId: string; readonly projectName: string }[] = [
  { cli: 'claude', dept: '코어 구현팀', projectId: 'demo-pnp', projectName: 'PNP_FINANCE' },
  { cli: 'claude', dept: 'PM·아키텍처 지휘실', projectId: 'demo-pnp', projectName: 'PNP_FINANCE' },
  { cli: 'codex', dept: '보안·테스트 QA팀', projectId: 'demo-pnp', projectName: 'PNP_FINANCE' },
  { cli: 'copilot', dept: '리서치·문서팀', projectId: 'demo-pnp', projectName: 'PNP_FINANCE' },
  { cli: 'agy', dept: '디자인팀', projectId: 'demo-pnp', projectName: 'PNP_FINANCE' },
  { cli: 'codex', dept: '퍼블리싱·3D검증팀', projectId: 'demo-ais', projectName: 'AIS_STUDIO' },
  { cli: 'agy', dept: '크리에이티브 디렉터', projectId: 'demo-ais', projectName: 'AIS_STUDIO' },
];

const DEMO_ACTIVITY_KINDS: readonly { readonly kind: ActivityEventKind; readonly title: string }[] = [
  { kind: 'turn.completed', title: '스키마 검증 수정' },
  { kind: 'turn.completed', title: '화면 배치 정리' },
  { kind: 'turn.completed', title: '단위 테스트 보강' },
  { kind: 'report.complete', title: '결과 보고 접수' },
  { kind: 'task.issued', title: '새 작업 수신' },
  { kind: 'approval.decided', title: '명령 실행 허용' },
];

/** 결정적 의사난수(0~1). 데모 화면·테스트가 매번 같은 값을 본다. */
function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
}

function demoActivityEvents(end: Date): ActivityEventRecord[] {
  const rand = seeded(20261214);
  const events: ActivityEventRecord[] = [];
  for (let back = DEMO_ACTIVITY_DAYS - 1; back >= 0; back -= 1) {
    const date = new Date(end.getFullYear(), end.getMonth(), end.getDate() - back);
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    const rest = rand() < (weekend ? 0.7 : 0.18);
    const count = rest && back > 3 ? 0 : 1 + Math.floor(rand() * rand() * 12);
    for (let i = 0; i < count; i += 1) {
      const who = DEMO_ACTIVITY_WHO[Math.floor(rand() * DEMO_ACTIVITY_WHO.length)]!;
      const what = DEMO_ACTIVITY_KINDS[Math.floor(rand() * DEMO_ACTIVITY_KINDS.length)]!;
      const at = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 9, i * 41);
      const turn = what.kind === 'turn.completed';
      events.push({
        id: `demo-act-${back}-${i}`,
        at: at.toISOString(),
        day: dayKey(date),
        ...who,
        kind: what.kind,
        title: what.title,
        taskId: turn ? null : `TASK-${String(1 + ((DEMO_ACTIVITY_DAYS - back) % 90)).padStart(3, '0')}`,
        inputTokens: turn ? 800 + Math.floor(rand() * 5200) : 0,
        outputTokens: turn ? 200 + Math.floor(rand() * 1800) : 0,
      });
    }
  }
  return events;
}

const tokensOf = (e: ActivityEventRecord): number => e.inputTokens + e.outputTokens;

/** DEC-48(B-1): 최근 182일 샘플 활동. `projectId`를 주면 그 프로젝트만 모은다. */
export function buildDemoActivity(end: Date, projectId: string | null = null): ActivitySummaryResponse {
  const events = demoActivityEvents(end).filter((e) => projectId === null || e.projectId === projectId);
  const byCli = { claude: { count: 0, tokens: 0 }, codex: { count: 0, tokens: 0 }, agy: { count: 0, tokens: 0 }, copilot: { count: 0, tokens: 0 }, deepseek: { count: 0, tokens: 0 }, grok: { count: 0, tokens: 0 } };
  const days = new Map<string, { day: string; count: number; tokens: number; byCli: Record<CliId, number> }>();
  for (const e of events) {
    byCli[e.cli].count += 1;
    byCli[e.cli].tokens += tokensOf(e);
    const bucket = days.get(e.day) ?? { day: e.day, count: 0, tokens: 0, byCli: { claude: 0, codex: 0, agy: 0, copilot: 0, deepseek: 0, grok: 0 } };
    bucket.count += 1;
    bucket.tokens += tokensOf(e);
    bucket.byCli[e.cli] += 1;
    days.set(e.day, bucket);
  }
  return {
    days: [...days.values()],
    recent: events.slice(-DEMO_ACTIVITY_RECENT).reverse(),
    totalTurns: events.filter((e) => e.kind === 'turn.completed').length,
    totalTokens: events.reduce((sum, e) => sum + tokensOf(e), 0),
    totalReports: events.filter((e) => e.kind === 'report.complete').length,
    byCli,
  };
}

export const DEMO_ACTIVITY: ActivitySummaryResponse = buildDemoActivity(new Date());

/** DEC-48(B-2): 선택하지 않은 프로젝트(AIS_STUDIO)가 백그라운드에서 도는 모습. */
export const DEMO_BG_STATUS: readonly ProjectBackgroundStatus[] = [{ projectId: 'demo-ais', busyCount: 2, approvalCount: 1, activeClis: ['claude', 'codex'], watching: true }];

export const DEMO_RULES: { readonly commonRules: string; readonly files: Readonly<Record<ProjectRuleFileName, string | null>> } = {
  commonRules: '- 모든 보고서와 안내는 한국어로 작성한다.\n- 허용 경로 밖은 수정하지 않는다.',
  files: {
    'START.md': '# START (데모)\n프로젝트 목표와 진행 절차',
    'GEMINI.md': '# GEMINI.md (데모)',
    'CLAUDE.md': '# CLAUDE.md (데모)',
    'GPT.md': null,
    'DEEPSEEK.md': null,
    'GROK.md': null,
    'AGENTS.md': null,
    'COPILOT.md': null,
  },
};

const enc = new TextEncoder();

const DEMO_MD = `# TASK-012 보고서 (데모)

## 1. 요약
전체 상태: **완료** · REQ 4/4

| REQ | 상태 |
|---|---|
| REQ-1 | 완료 |
| REQ-2 | 완료 |

> 원시 HTML <script>alert(1)</script> 은 글자로만 보입니다.

\`\`\`ts
export const ok = true;
\`\`\`
`;

const DEMO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><circle cx="100" cy="100" r="70" fill="goldenrod" fill-opacity="0.85"/><rect x="150" y="50" width="120" height="100" rx="12" fill="seagreen" fill-opacity="0.6"/></svg>`;

const DEMO_OBJ = ['v -1 -1 -1', 'v 1 -1 -1', 'v 1 1 -1', 'v -1 1 -1', 'v -1 -1 1', 'v 1 -1 1', 'v 1 1 1', 'v -1 1 1', 'f 1 2 3 4', 'f 5 8 7 6', 'f 1 5 6 2', 'f 2 6 7 3', 'f 3 7 8 4', 'f 5 1 4 8'].join('\n');

export const DEMO_PREVIEW_BYTES: Readonly<Record<string, { mime: string; data: Uint8Array }>> = {
  'docs/TASK-012_report.md': { mime: 'text/markdown', data: enc.encode(DEMO_MD) },
  'out/hero-draft.svg': { mime: 'image/svg+xml', data: enc.encode(DEMO_SVG) },
  'out/case.obj': { mime: 'model/obj', data: enc.encode(DEMO_OBJ) },
  'out/brochure.pdf': { mime: 'application/pdf', data: new Uint8Array(0) },
};

export const DEMO_ROLE_PROPOSALS: readonly RoleProposalPayload[] = [
  {
    proposalId: 'demo-rp1',
    proposedBy: 'head',
    reason: '산출물 지표를 정리할 담당이 필요합니다. 데이터 분석 부서를 신설할까요?',
    role: { rank: 'Body', dept: '데이터 분석', cli: 'claude', model: 'Sonnet 5.6', effort: 'medium' },
    status: 'pending',
    createdAt: `${T}15Z`,
  },
];

export const DEMO_PREVIEWS: readonly PreviewEntry[] = [
  { source: { type: 'file', path: 'docs/TASK-012_report.md', kind: 'markdown', sizeBytes: DEMO_MD.length, mime: 'text/markdown' }, sourceTaskId: 'TASK-012', detectedAt: `${T}10Z` },
  { source: { type: 'file', path: 'out/hero-draft.svg', kind: 'image', sizeBytes: DEMO_SVG.length, mime: 'image/svg+xml' }, sourceTaskId: 'TASK-017', detectedAt: `${T}11Z` },
  { source: { type: 'file', path: 'out/case.obj', kind: 'model3d', sizeBytes: DEMO_OBJ.length, mime: 'model/obj' }, sourceTaskId: 'TASK-017', detectedAt: `${T}12Z` },
  { source: { type: 'file', path: 'out/brochure.pdf', kind: 'pdf', sizeBytes: 0, mime: 'application/pdf' }, sourceTaskId: 'TASK-017', detectedAt: `${T}13Z` },
  { source: { type: 'localhost', url: 'http://localhost:5173/', kind: 'web' }, sourceTaskId: 'TASK-014', detectedAt: `${T}14Z` },
];

export const DEMO_DIAGNOSE: SetupDiagnoseResult = {
  tools: [
    { id: 'git', installed: true, version: '2.47 (내장 MinGit)', path: null, supportsFreePlan: true, loggedIn: null, bundled: true, detail: null },
    { id: 'agy', installed: true, version: '1.5.28', path: null, supportsFreePlan: true, loggedIn: true, bundled: false, detail: null },
    { id: 'codex', installed: false, version: null, path: null, supportsFreePlan: true, loggedIn: null, bundled: false, detail: '설치되지 않음' },
    { id: 'claude', installed: false, version: null, path: null, supportsFreePlan: false, loggedIn: null, bundled: false, detail: '선택 사항(유료 Pro 이상)' },
    { id: 'copilot', installed: true, version: '1.0.125', path: null, supportsFreePlan: true, loggedIn: true, bundled: false, detail: null },
  ],
  readyForFreeStart: true,
  checkedAt: '2026-12-11T09:00:00Z',
};

export const DEMO_POLICY_JSON = JSON.stringify({
  version: '1.0.0',
  enabled: true,
  dryRun: true,
  autoRules: { 'A-1': { enabled: true }, 'A-2': { enabled: false }, 'A-3': { enabled: true, action: 'notify-only' } },
  gates: Array.from({ length: 19 }, (_, i) => ({ id: `G-${String(i + 1).padStart(2, '0')}`, enabled: true })),
});
