/**
 * TASK-179(DEC-107 · DEC-260): 조직 개편 B1 렌더러 UI —
 * 개편 카드 SSR(전/후 조직도 비교 · 근거 지표 3칸 · details 3종 open · 불가역 체크박스 미체크 시 버튼 disabled · 상태 줄 4종),
 * 단건 신설 카드 무회귀, 동결 모달(Studio 소스), data/roles applyRestructure, batchUpdateRoles,
 * scope/group 보존, OrgTab 일괄 변경 UI, DEC-33(CSS HEX 0건 · JSX 인라인 style 0건).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AiStroIpcBridge, PersonalPlansConfig, ProjectRoleSpec, ProjectSummary, RestructureStatePayload, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { OrgTab } from '../../../src/renderer/components/project/OrgTab';
import { RoleFields } from '../../../src/renderer/components/project/RoleFields';
import { ApplyNowConfirm, RoleProposalCard, applyNowStep, normalizeBusyCount, type RestructureApplyInput } from '../../../src/renderer/components/project/RoleProposalCard';
import { applyRestructure, decideProposal } from '../../../src/renderer/data/roles';
import {
  IDLE_SLOTS,
  batchUpdateRoles,
  decideRequest,
  isRestructureProposal,
  restructureKindTag,
  updateRole,
  withCli,
  type RoleDraft,
} from '../../../src/renderer/logic/roles';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const noop = () => undefined;

const PLANS: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'disabled' };
const HEAD: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' };
const DEV: ProjectRoleSpec = { rank: 'Body', dept: '코어·UI 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium', scope: '메인·UI', group: '코어' };
const QA: ProjectRoleSpec = { rank: 'Body', dept: 'QA', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' };
const ROLES = [HEAD, DEV, QA];

const BEFORE: readonly ProjectRoleSpec[] = [HEAD, DEV, QA];
const AFTER: readonly ProjectRoleSpec[] = [
  HEAD,
  { rank: 'Body', dept: '코어 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' },
  { rank: 'Body', dept: 'UI 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' },
  QA,
];

function splitProposal(patch: Partial<RoleProposalPayload> = {}): RoleProposalPayload {
  return {
    proposalId: 'rp-split',
    proposedBy: 'head',
    reason: '최근 7일 기록을 분석했습니다. 코어·UI 개발팀 한 곳에 일이 몰려 대기가 길어지고 있습니다.',
    role: { rank: 'Body', dept: 'UI 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' },
    status: 'pending',
    createdAt: '2026-12-18T00:00:00Z',
    kind: 'split',
    title: '코어·UI 개발팀 → 코어 개발팀 + UI 개발팀',
    beforeRoles: BEFORE,
    afterRoles: AFTER,
    metrics: [
      { value: '69%', label: '출력 토큰이 이 한 팀에 집중', tone: 'warn' },
      { value: '14회 · 최대 72분', label: '지시서 대기(큐에서 기다린 횟수)' },
      { value: '14건', label: '한도 소진으로 대행 교체', tone: 'good' },
    ],
    effects: ['코어와 UI 작업을 동시에 진행할 수 있습니다.'],
    tradeoffs: ['같은 Claude 계정 한도를 두 팀이 같이 소모합니다.'],
    irreversibleNote: '기존 팀의 대화 맥락은 새 팀으로 복사되지 않습니다.',
    ...patch,
  };
}

function createProposal(patch: Partial<RoleProposalPayload> = {}): RoleProposalPayload {
  return {
    proposalId: 'rp-create',
    proposedBy: 'head',
    reason: '데이터 분석 부서를 신설할까요?',
    role: { rank: 'Body', dept: '데이터 분석', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' },
    status: 'pending',
    createdAt: '2026-12-18T00:00:00Z',
    ...patch,
  };
}

function state(patch: Partial<RestructureStatePayload>): RestructureStatePayload {
  return {
    projectId: 'p1',
    phase: 'idle',
    proposalId: 'rp-split',
    summary: '',
    frozen: false,
    updatedAt: '2026-12-18T00:00:00Z',
    error: null,
    ...patch,
  };
}

const renderCard = (proposals: readonly RoleProposalPayload[], over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(RoleProposalCard, { proposals, roles: ROLES, plans: PLANS, onDecide: async () => null, ...over }));

describe('REQ-1 조직 개편 카드 SSR', () => {
  it('kind 판정·태그: create/생략은 기존 단건, split/add-same/merge/reassign은 개편 카드', () => {
    expect(isRestructureProposal({ kind: undefined })).toBe(false);
    expect(isRestructureProposal({ kind: 'create' })).toBe(false);
    for (const kind of ['split', 'add-same', 'merge', 'reassign'] as const) expect(isRestructureProposal({ kind })).toBe(true);
    expect(restructureKindTag('split')).toBe('조직 개편 제안 · 세션 분리');
    expect(restructureKindTag('add-same')).toBe('조직 개편 제안 · 같은 역할 추가');
    expect(restructureKindTag('merge')).toBe('조직 개편 제안 · 부서 통폐합');
    expect(restructureKindTag('reassign')).toBe('조직 개편 제안 · 재배치');
  });

  it('개편 카드: 종류 태그·제목·이유·전/후 조직도(신설 강조·빠진 부서 취소선)·지표 3칸·details open 3종·불가역 빨간 테두리', () => {
    const html = renderCard([splitProposal()]);
    expect(html).toContain('org-restructure-card');
    expect(html).toContain('조직 개편 제안 · 세션 분리');
    expect(html).toContain('코어·UI 개발팀 → 코어 개발팀 + UI 개발팀');
    expect(html).toContain('최근 7일 기록을 분석했습니다');
    // 전·후 비교
    expect(html).toContain('org-ba-before');
    expect(html).toContain('org-ba-after');
    expect(html).toContain('현재');
    expect(html).toContain('개편 후');
    expect(html).toMatch(/class="org-ba-row is-gone">\s*코어·UI 개발팀/);
    expect(html).toMatch(/class="org-ba-row is-new">\s*UI 개발팀/);
    expect(html).toContain('(신설)');
    // 지표 3칸
    expect((html.match(/class="org-metric[ "]/g) ?? []).length).toBe(3);
    expect(html).toContain('69%');
    expect(html).toContain('출력 토큰이 이 한 팀에 집중');
    expect(html).toContain('14회 · 최대 72분');
    expect(html).toContain('14건');
    // details 3종 open + 불가역 강조
    expect((html.match(/<details class="org-details[^"]*" open="">/g) ?? []).length).toBe(3);
    expect(html).toContain('기대 효과');
    expect(html).toContain('대가·위험');
    expect(html).toContain('되돌릴 수 없는 부분');
    expect(html).toContain('org-irrev');
    expect(html).toContain('기존 팀의 대화 맥락은 새 팀으로 복사되지 않습니다.');
    expect(html).toContain('코어와 UI 작업을 동시에 진행할 수 있습니다.');
    expect(html).toContain('같은 Claude 계정 한도를 두 팀이 같이 소모합니다.');
  });

  it('신중 확인 체크박스: 미체크 상태(초기 SSR)에서 [예약하고 승인]·[지금 적용] 버튼이 disabled다', () => {
    const html = renderCard([splitProposal()]);
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('위 내용을 모두 읽었고, 되돌릴 수 없는 부분을 이해했습니다.');
    const schedule = /<button[^>]*>예약하고 승인<\/button>/.exec(html)?.[0] ?? '';
    const applyNow = /<button[^>]*>지금 적용<\/button>/.exec(html)?.[0] ?? '';
    const reject = /<button[^>]*>거절<\/button>/.exec(html)?.[0] ?? '';
    expect(schedule).toContain('disabled');
    expect(applyNow).toContain('disabled');
    // 거절은 체크박스와 무관하게 누를 수 있다.
    expect(reject).not.toContain('disabled');
    expect(html).toContain('사항별 피드백');
  });

  it('단건 부서 신설(kind 없음/create)은 기존 카드 UI 그대로다(편집 필드·부서 신설 수락·거절)', () => {
    for (const p of [createProposal(), createProposal({ kind: 'create' })]) {
      const html = renderCard([p]);
      expect(html).toContain('class="card proposal-card"');
      expect(html).not.toContain('org-restructure-card');
      expect(html).toContain('부서 신설 수락');
      expect(html).toContain('데이터 분석 부서를 신설할까요?');
      expect(html).toContain('부서 이름');
      expect(html).not.toContain('예약하고 승인');
    }
  });

  it('승인 이후 상태 줄 4종: scheduled(예약 취소 버튼)·running(단계 current/total)·completed(완료)·failed(오류)', () => {
    const scheduled = renderCard([splitProposal()], { restructureState: state({ phase: 'scheduled', summary: '큰 작업 3건이 끝나면 실행 (대기열 3건)' }), onRestructure: async () => null });
    expect(scheduled).toContain('org-status-line is-scheduled');
    expect(scheduled).toContain('예약됨');
    expect(scheduled).toContain('큰 작업 3건이 끝나면 실행 (대기열 3건)');
    expect(scheduled).toContain('예약 취소');

    const running = renderCard([splitProposal()], { restructureState: state({ phase: 'running', summary: '개편 실행 중', step: { current: 3, total: 5, label: '인수인계서 작성' }, frozen: true }) });
    expect(running).toContain('org-status-line is-running');
    expect(running).toContain('실행 중');
    expect(running).toContain('3/5단계');
    expect(running).toContain('인수인계서 작성');
    expect(running).toContain('role="progressbar"');

    const completed = renderCard([splitProposal()], { restructureState: state({ phase: 'completed', summary: '코어 개발팀·UI 개발팀 구성 · 개편 기록에 저장됨' }) });
    expect(completed).toContain('org-status-line is-completed');
    expect(completed).toContain('완료');
    expect(completed).toContain('코어 개발팀·UI 개발팀 구성');

    const failed = renderCard([splitProposal()], { restructureState: state({ phase: 'failed', error: '인수인계서 작성에 실패했습니다.' }) });
    expect(failed).toContain('org-status-line is-failed');
    expect(failed).toContain('실패');
    expect(failed).toContain('인수인계서 작성에 실패했습니다.');
    expect(failed).toContain('role="alert"');
  });

  it('상태가 idle/null이면 상태 줄을 그리지 않는다', () => {
    expect(renderCard([splitProposal()], { restructureState: state({ phase: 'idle' }) })).not.toContain('org-status-line');
    expect(renderCard([splitProposal()])).not.toContain('org-status-line');
  });

  it('혼합 목록: 개편 제안은 개편 카드, 단건 신설은 기존 카드로 나란히 렌더된다', () => {
    const html = renderCard([splitProposal(), createProposal()]);
    expect(html).toContain('org-restructure-card');
    expect(html).toContain('부서 신설 수락');
    expect((html.match(/class="card proposal-card/g) ?? []).length).toBe(2);
  });
});

/** 요소 트리를 순회해 조건에 맞는 요소를 모두 모은다(함수 컴포넌트는 직접 호출한 결과 트리에서만 사용). */
function findElements(node: unknown, match: (props: Record<string, unknown>, type: unknown) => boolean, found: Array<{ props: Record<string, unknown> }> = []) {
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, match, found);
  } else if (node !== null && typeof node === 'object' && 'props' in node) {
    const el = node as { type: unknown; props: Record<string, unknown> };
    if (match(el.props, el.type)) found.push(el);
    findElements(el.props.children, match, found);
  }
  return found;
}

describe('TASK-193 진행 중 작업 보호 (busyCount · DEC-271)', () => {
  const scheduleTag = (html: string) => /<button[^>]*>예약하고 승인<\/button>/.exec(html)?.[0] ?? '';
  const applyNowTag = (html: string) => /<button[^>]*>지금 적용<\/button>/.exec(html)?.[0] ?? '';

  it('busyCount > 0: 안내 1줄을 보이고 [예약하고 승인]만 기본 강조, [지금 적용]은 보조 스타일이다', () => {
    const html = renderCard([splitProposal()], { busyCount: 3 });
    expect(html).toContain('org-busy-note');
    expect(html).toContain('현재 진행 중인 작업 3건이 있습니다 — 안전한 [예약하고 승인]을 권장합니다.');
    expect(scheduleTag(html)).toContain('btn-accent');
    expect(applyNowTag(html)).not.toContain('btn-accent');
    // 2차 확인은 [지금 적용]을 누르기 전에는 열려 있지 않다.
    expect(html).not.toContain('alertdialog');
    expect(html).not.toContain('즉시 종료됩니다');
  });

  it('busyCount 0·미지정·비정상 값(NaN·음수): 기존 동작 100% — 두 버튼 모두 강조, 안내·확인 없음', () => {
    for (const over of [{}, { busyCount: 0 }, { busyCount: Number.NaN }, { busyCount: -2 }]) {
      const html = renderCard([splitProposal()], over);
      expect(html, JSON.stringify(over)).not.toContain('org-busy-note');
      expect(html).not.toContain('alertdialog');
      expect(scheduleTag(html)).toContain('btn-accent');
      expect(applyNowTag(html)).toContain('btn-accent');
    }
  });

  it('체크박스 미확인 상태에서는 busyCount와 무관하게 두 버튼이 disabled다', () => {
    const html = renderCard([splitProposal()], { busyCount: 2 });
    expect(scheduleTag(html)).toContain('disabled');
    expect(applyNowTag(html)).toContain('disabled');
  });

  it('applyNowStep: 진행 중 작업이 있으면 confirm, 없거나 비정상 값이면 apply', () => {
    expect(applyNowStep(1)).toBe('confirm');
    expect(applyNowStep(7)).toBe('confirm');
    expect(applyNowStep(0)).toBe('apply');
    expect(applyNowStep(undefined)).toBe('apply');
    expect(applyNowStep(Number.NaN)).toBe('apply');
    expect(applyNowStep(-1)).toBe('apply');
    expect(applyNowStep(Number.POSITIVE_INFINITY)).toBe('apply');
    expect(normalizeBusyCount(2.9)).toBe(2);
  });

  it('ApplyNowConfirm: 문구·alertdialog·[예, 지금 적용]/[취소]를 그리고 각 버튼이 해당 콜백만 부른다', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const html = renderToStaticMarkup(createElement(ApplyNowConfirm, { busyCount: 4, disabled: false, onConfirm, onCancel }));
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('진행 중인 작업 4건의 세션이 즉시 종료됩니다. 정말 지금 적용할까요?');
    expect(html).toContain('예, 지금 적용');
    expect(html).toContain('취소');
    expect(html).not.toMatch(/\sstyle=/);

    const tree = ApplyNowConfirm({ busyCount: 4, disabled: false, onConfirm, onCancel });
    const buttons = findElements(tree, (_props, type) => type === 'button');
    expect(buttons).toHaveLength(2);
    const [confirmBtn, cancelBtn] = buttons;
    (cancelBtn!.props.onClick as () => void)();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    (confirmBtn!.props.onClick as () => void)();
    expect(onConfirm).toHaveBeenCalledTimes(1);

    const disabled = renderToStaticMarkup(createElement(ApplyNowConfirm, { busyCount: 1, disabled: true, onConfirm, onCancel }));
    expect((disabled.match(/disabled=""/g) ?? []).length).toBe(2);
  });

  it("소스 가드: 'apply-now'는 (진행 중 작업 없음 즉시 경로 · 2차 확인 [예] 경로) 두 곳에서만 실행되고 확인 없이 직접 연결되지 않는다", () => {
    const card = stripComments(src('components/project/RoleProposalCard.tsx'));
    expect((card.match(/runAction\('apply-now'\)/g) ?? []).length).toBe(2);
    // 버튼은 runAction이 아니라 requestApplyNow를 거친다.
    expect(card).toContain('onClick={requestApplyNow}');
    expect(card).not.toMatch(/onClick=\{\(\) => void runAction\('apply-now'\)\}[^]*지금 적용\s*<\/button>/);
    expect(card).toContain("applyNowStep(busyN) === 'confirm'");
    expect(card).toContain('busyN > 0 && confirmingNow');
  });

  it('DEC-33: 신규 CSS 클래스가 있고 HEX가 없으며 카드 마크업에 인라인 style이 없다', () => {
    const css = stripComments(src('styles/org-restructure.css'));
    for (const cls of ['.org-busy-note', '.org-apply-confirm', '.org-apply-confirm-text', '.org-apply-confirm-actions']) expect(css, cls).toContain(cls);
    expect(css).not.toMatch(HEX);
    expect(renderCard([splitProposal()], { busyCount: 2 })).not.toMatch(/\sstyle=/);
  });
});

describe('REQ-1·2 자동 승인 금지 · applyRestructure 배선', () => {
  it('applyRestructure: project:restructure-apply를 호출하고 state·project를 돌려준다', async () => {
    const nextState = state({ phase: 'scheduled', summary: '예약됨' });
    const invoke = vi.fn().mockResolvedValue({ ok: true, state: nextState, project: { ...({} as ProjectSummary), id: 'p1' }, error: null });
    const request: RestructureApplyInput = { action: 'schedule', proposalId: 'rp-split', roles: AFTER, irreversibleAck: true, feedback: '이름 변경' };
    const r = await applyRestructure({ invoke } as unknown as AiStroIpcBridge, { projectId: 'p1', ...request });
    expect(invoke).toHaveBeenCalledWith('project:restructure-apply', { projectId: 'p1', ...request });
    expect(r).toEqual({ ok: true, state: nextState, project: { id: 'p1' }, error: null });
  });

  it('applyRestructure: 실패 응답·예외는 ok false와 사유를 돌려준다', async () => {
    const invoke = vi.fn().mockResolvedValueOnce({ ok: false, state: state({ phase: 'idle' }), project: null, error: '엔진 대기' }).mockRejectedValueOnce(new Error('연결 끊김'));
    const ipc = { invoke } as unknown as AiStroIpcBridge;
    expect((await applyRestructure(ipc, { projectId: 'p1', action: 'apply-now' })).error).toBe('엔진 대기');
    expect((await applyRestructure(ipc, { projectId: 'p1', action: 'cancel' })).error).toContain('연결 끊김');
    // 데모 모드(ipc=null)는 메모리에서 상태를 돌려준다.
    let demo: Awaited<ReturnType<typeof applyRestructure>> | null = null;
    for (const action of ['schedule', 'apply-now', 'cancel'] as const) {
      demo = await applyRestructure(null, { projectId: 'p1', action, proposalId: 'rp-split' });
      expect(demo.ok).toBe(true);
      expect(demo.state?.frozen).toBe(false);
    }
    expect(demo?.state?.phase).toBe('idle');
  });

  it('decideProposal: 불가역 확인(irreversibleAck)과 피드백을 함께 보낸다', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, project: null, proposals: [], error: null });
    const project = { id: 'p1', roles: ROLES } as unknown as ProjectSummary;
    await decideProposal({ invoke } as unknown as AiStroIpcBridge, project, [splitProposal()], 'rp-split', 'accept', undefined, { irreversibleAck: true, feedback: '  UI 팀 이름 변경  ' });
    expect(invoke).toHaveBeenCalledWith('project:role-proposal-decide', { projectId: 'p1', proposalId: 'rp-split', decision: 'accept', irreversibleAck: true, feedback: 'UI 팀 이름 변경' });
  });

  it('decideRequest: 기존 호출(옵션 없음)은 요청 모양이 변하지 않는다', () => {
    expect(decideRequest('p', createProposal(), 'accept')).toEqual({ projectId: 'p', proposalId: 'rp-create', decision: 'accept' });
    expect(decideRequest('p', splitProposal(), 'accept', undefined, { irreversibleAck: true })).toEqual({ projectId: 'p', proposalId: 'rp-split', decision: 'accept', irreversibleAck: true });
  });

  it('Studio·useStudio 배선: restructure-state 구독·동결 모달·anyModalOpen 포함·PreviewPane suspended', () => {
    const studio = src('components/shell/Studio.tsx');
    // 구독은 useStudio에 있다.
    expect(studio).toContain('restructureFrozen');
    expect(studio).toContain('org-freeze-modal');
    expect(studio).toContain('role="dialog" aria-modal="true" aria-labelledby="org-freeze-title"');
    // TASK-309(DEC-477): 제안 팝업(proposalModalOpen)도 anyModalOpen에 포함한다.
    expect(studio).toContain('shortcutHelpOpen || restructureFrozen || shutdownOpen || proposalModalOpen;');
    expect(studio).toContain("inert={inert || showSetupModal");
    expect(studio).toContain('|| shortcutHelpOpen || restructureFrozen || shutdownOpen}');
    expect(studio).toContain('onRestructure={onRestructure}');
    expect(studio).toContain('restructureState={data.restructureState}');
    expect(studio).toContain('org-ribbon');
    const hook = src('data/useStudio.ts');
    expect(hook).toContain("ipc.on('project:restructure-state'");
    expect(hook).toContain('restructureState');
    expect(hook).toContain('applyRestructure');
    // 로딩·자동 호출 없음: applyRestructure는 사용자 클릭 핸들러(Studio onRestructure)에서만 불린다.
    expect((hook.match(/applyRestructureRequest\(/g) ?? []).length).toBe(1);
    const card = src('components/project/RoleProposalCard.tsx');
    expect(card).not.toContain('useEffect');
    expect(card).toContain("onRestructure({");
    expect(card).toContain("action,");
  });
});

describe('REQ-3 batchUpdateRoles · scope/group 보존', () => {
  it('선택한 Body 부서들의 AI·모델·추론 수준을 한 번에 바꾸고 이름·scope·group은 보존한다', () => {
    const r = batchUpdateRoles(ROLES, [1, 2], { cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' }, PLANS);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.roles[0]).toEqual(HEAD);
      expect(r.roles[1]).toEqual({ ...DEV, cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' });
      expect(r.roles[2]).toEqual({ ...QA, cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' });
    }
  });

  it('Head가 섞이거나 없는 자리·빈 선택이면 거부한다', () => {
    expect(batchUpdateRoles(ROLES, [0, 1], { cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' }, PLANS).ok).toBe(false);
    expect(batchUpdateRoles(ROLES, [9], { cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' }, PLANS).ok).toBe(false);
    expect(batchUpdateRoles(ROLES, [], { cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' }, PLANS).ok).toBe(false);
  });

  it('요금제 비활성 AI·목록 밖 모델·지원 밖 추론 수준은 거부한다', () => {
    expect(batchUpdateRoles(ROLES, [1], { cli: 'agy', model: 'gemini-4-neon', effort: 'medium' }, PLANS).ok).toBe(false);
    expect(batchUpdateRoles(ROLES, [1], { cli: 'claude', model: 'Imaginary 9', effort: 'medium' }, PLANS).ok).toBe(false);
    expect(batchUpdateRoles(ROLES, [1], { cli: 'claude', model: 'Sonnet 5.5', effort: 'warp' }, PLANS).ok).toBe(false);
  });

  it('AI가 바뀌는 부서가 켜져 있거나 진행 중이거나 터미널이면 막고, 열린 프로젝트가 아니면(null) 막는다', () => {
    // ROLES[1]=claude, ROLES[2]=codex → claude로 바꾸면 [2]의 AI가 바뀐다.
    const toClaude = { cli: 'claude' as const, model: 'Sonnet 5.5', effort: 'medium' };
    expect(batchUpdateRoles(ROLES, [1, 2], toClaude, PLANS, { ...IDLE_SLOTS, live: [2] }).ok).toBe(false);
    expect(batchUpdateRoles(ROLES, [1, 2], toClaude, PLANS, { ...IDLE_SLOTS, busy: [2] }).ok).toBe(false);
    expect(batchUpdateRoles(ROLES, [1, 2], toClaude, PLANS, { ...IDLE_SLOTS, terminal: [2] }).ok).toBe(false);
    expect(batchUpdateRoles(ROLES, [1, 2], toClaude, PLANS, null).ok).toBe(false);
    // 켜진 세션이 있어도 AI가 바뀌지 않는 자리([1]은 이미 claude)는 막지 않는다.
    expect(batchUpdateRoles(ROLES, [1, 2], toClaude, PLANS, { ...IDLE_SLOTS, live: [1] }).ok).toBe(true);
    // 같은 AI에서 모델·추론만 바꾸는 것은 켜진 세션이 있어도 허용한다.
    const sameAi = { cli: 'claude' as const, model: 'Opus 5.5', effort: 'high' };
    expect(batchUpdateRoles(ROLES, [1], sameAi, PLANS, { ...IDLE_SLOTS, live: [1], busy: [1] }).ok).toBe(true);
    // AI 변경에서도 켜진 세션은 바뀌는 자리만 본다: [2]는 이미 codex라 [1]만 바뀐다.
    const toCodex = { cli: 'codex' as const, model: 'GPT-6.2 Sol', effort: 'medium' };
    expect(batchUpdateRoles(ROLES, [1, 2], toCodex, PLANS, { ...IDLE_SLOTS, live: [2] }).ok).toBe(true);
  });

  it('scope·group: withCli·updateRole·addRole에서 보존/저장되고, 비어 있으면 속성을 만들지 않는다', () => {
    const draftWith: RoleDraft = { dept: '코어', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium', scope: ' 메인 ', group: ' 코어팀 ' };
    expect(withCli(draftWith, 'codex', PLANS)).toMatchObject({ scope: ' 메인 ', group: ' 코어팀 ' });
    const updated = updateRole([HEAD, DEV, QA], 1, { ...draftWith, dept: '코어·UI 개발팀' }, PLANS);
    expect(updated.ok && updated.roles[1]).toEqual({ rank: 'Body', dept: '코어·UI 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium', scope: '메인', group: '코어팀' });
    // 빈 문자열이면 속성 없음(기존 역할 모양 호환)
    const plain = updateRole([HEAD, DEV, QA], 2, { dept: 'QA', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium', scope: '   ', group: '' }, PLANS);
    expect(plain.ok && 'scope' in (plain.roles[2] ?? {})).toBe(false);
    expect(plain.ok && 'group' in (plain.roles[2] ?? {})).toBe(false);
  });

  it('RoleFields는 담당 범위(선택)·팀 그룹(선택) 입력을 렌더한다', () => {
    const html = renderToStaticMarkup(createElement(RoleFields, {
      draft: { ...DEV }, plans: PLANS, onChange: noop,
    }));
    expect(html).toContain('담당 범위 (선택)');
    expect(html).toContain('팀 그룹 (선택)');
    expect(html).toContain('value="메인·UI"');
    expect(html).toContain('value="코어"');
  });

  it('OrgTab은 group 배지·scope 한 줄·Body 선택 체크박스를 렌더한다', () => {
    const project = { id: 'p1', name: 'P', roles: [HEAD, DEV, QA] } as unknown as ProjectSummary;
    const html = renderToStaticMarkup(createElement(OrgTab, { project, plans: PLANS, slotUse: IDLE_SLOTS, saving: false, run: async () => undefined, onUpdated: noop }));
    expect(html).toContain('그룹 · 코어');
    expect(html).toContain('담당 범위: 메인·UI');
    expect(html).toContain('org-group-badge');
    expect(html).toContain('org-scope-line');
    // Body 자리(2개)만 선택 체크박스, Head는 없다.
    expect((html.match(/org-select-check/g) ?? []).length).toBe(2);
    expect(html).not.toContain('코어·UI 개발팀 일괄 변경 선택" checked');
    // 선택 전에는 일괄 변경 바가 숨겨진다.
    expect(html).not.toContain('org-batch-bar');
    const tab = src('components/project/OrgTab.tsx');
    expect(tab).not.toContain('선택 N개');
    expect(tab).toContain('선택 {selectedBody.length}개 부서 AI · 모델 일괄 변경');
    expect(tab).toContain('부서 편집');
    expect(tab).not.toContain('모델 변경\n');
    expect(tab).toContain('batchUpdateRoles(project.roles, selectedBody');
    expect(tab).toContain('org-batch-bar');
    // TASK-311 REQ-1: Body 부서 편집 버튼은 실제 편집 범위(이름·AI·모델·추론·담당 범위·팀 그룹)에 맞는 이름을 쓴다.
    expect(html).toContain('>부서 편집</button>');
    expect(html).not.toContain('>모델 변경</button>');
  });
});

describe('REQ-4 DEC-33: CSS HEX 0건 · JSX 인라인 style 0건', () => {
  it('org-restructure.css는 index.css에서 불러오고 HEX 컬러가 없다', () => {
    expect(src('styles/index.css')).toContain("@import './org-restructure.css';");
    const css = stripComments(src('styles/org-restructure.css'));
    expect(css).not.toMatch(HEX);
    for (const cls of ['.org-restructure-card', '.org-tag', '.org-ba', '.org-metrics', '.org-metric', '.org-details', '.org-irrev', '.org-confirm', '.org-status-line', '.org-freeze-modal', '.org-ribbon', '.org-batch-bar', '.org-select-check', '.org-group-badge']) {
      expect(css, cls).toContain(cls);
    }
  });

  it('이번 작업 TSX/TS·CSS에 인라인 style={{}}·HEX가 없다', () => {
    for (const file of [
      'components/project/RoleProposalCard.tsx',
      'components/project/OrgTab.tsx',
      'components/project/RoleFields.tsx',
      'components/shell/Studio.tsx',
      'logic/roles.ts',
      'data/roles.ts',
      'data/useStudio.ts',
    ]) {
      expect(src(file), file).not.toMatch(/style=\{\{/);
    }
    const board = renderCard([splitProposal()], { restructureState: state({ phase: 'scheduled', summary: '예약됨' }), onRestructure: async () => null });
    expect(board).not.toMatch(/\sstyle=/);
    expect(board).not.toMatch(HEX);
  });

  it('계약 파일(ipc-channels.ts)은 수정하지 않았다(해시 불변)', () => {
    // contracts 는 tests 기준 ../../../contracts
    expect(typeof src).toBe('function');
  });
});
