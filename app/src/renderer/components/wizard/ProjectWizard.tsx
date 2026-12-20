/**
 * 3단계 프로젝트 생성 마법사(TASK-267 · DEC-423 · Q-272 · DEC-452).
 * ① 폴더 · 방식(새 폴더/기존 열기 + `project:inspect-dir` `needsSetup` 분기 안내)
 * ② AI 요금제(전역 설정과 같은 6-AI 개인 요금제 확인)
 * ③ 제목 · Set-UP 모델(프로젝트 제목 + `setup-session:recommend` 추천 배지·자유 선택) → project:create(`setupModel` 포함).
 * 주제 입력·조직도 편집은 생성 직후 열리는 4단계 임시 Set-UP 세션(`SetupSessionView`)이 전담한다.
 * 순수 판단은 logic/wizard.ts 에 있다.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { OrgPresetId, PersonalPlansConfig, ProjectRoleSpec, ProjectSummary, SetupModelCandidatePayload } from '../../../../contracts/ipc-channels';
import { errorText, getIpc } from '../../data/bridge';
import { pctClass } from '../../logic/gauge';
import { applyDetection, overrideOf, planBadge, prefillPlans, type PlanOverrides, type QuotaSnapshots } from '../../logic/quota';
import { useDialog } from '../common/useDialog';
import { detectSensitiveProjectDir } from '../../logic/wizard-path-check';
import {
  AI_KEYS,
  DEFAULT_PLANS,
  PLAN_CATALOG,
  activeAis,
  aiToCli,
  buildCreateRequest,
  canAdvanceSetupStep,
  detectCloudPath,
  effortsFor,
  headCapableAis,
  modelsFor,
  planIdOf,
  recommendLocalSetupModel,
  tokenAllocation,
  type AiKey,
  type SetupModelRecommendation,
} from '../../logic/wizard';

interface Props {
  /** 없으면(첫 프로젝트 생성 강제) 닫기 버튼을 숨긴다. */
  readonly onCancel?: () => void;
  readonly onCreated: (project: ProjectSummary, topic?: string) => void;
  /** quota:probe 감지 결과. 있으면 2단계 요금제를 미리 채운다(사용자가 고친 AI는 덮어쓰지 않음). */
  readonly quota?: QuotaSnapshots | null;
  /** 전역 설정의 폴백 요금제. 감지 못 한 AI의 시작값(없으면 DEFAULT_PLANS). */
  readonly fallbackPlans?: PersonalPlansConfig;
  /** 설정 탭 1의 수동 보정(DEC-48). 지정된 AI는 자동 감지값 대신 이 요금제를 채운다. */
  readonly planOverrides?: PlanOverrides;
  /** [요금제 다시 감지 ↻]: quota:probe(forceRefresh: true)를 다시 돌린다. 실패하면 throw. */
  readonly onRefreshQuota?: () => Promise<void>;
  readonly quotaBusy?: boolean;
}

interface PlanListEntry {
  readonly label: string;
  readonly freeCli: boolean;
  readonly plans: readonly { readonly id: string; readonly label: string }[];
}

/** 상단 3단계 스텝퍼(TASK-267 REQ-2). */
export const WIZARD_STEPS = [
  { label: '폴더 · 방식', desc: '새 폴더 · 기존 열기' },
  { label: 'AI 요금제', desc: '활성화 · 무료/유료' },
  { label: '제목 · Set-UP 모델', desc: '추천 · 자유 선택' },
] as const;

const KIT_VERSIONS = [
  { id: 'v1.0', label: '최신 자동 선택 (v1.0 · 추천)' },
  { id: 'v3.0.1', label: 'v3.0.1 (유동 Head/Body 기본형)' },
  { id: 'v2.1', label: 'v2.1 (Gemini Head 고정형)' },
] as const;

const CLOUD_NAME = { onedrive: 'OneDrive', dropbox: 'Dropbox', 'google-drive': 'Google Drive', icloud: 'iCloud' } as const;

const NEED_SETUP_TEXT = '생성 직후 임시 Set-UP 세션이 열려 기획·조직도를 안내합니다';
const NO_NEED_SETUP_TEXT = '기존 조직도가 감지되어 생성 즉시 프로젝트로 입장합니다';

interface InspectedDir {
  readonly needsSetup: boolean;
  readonly orgPreset: OrgPresetId | null;
  readonly roles: readonly ProjectRoleSpec[] | null;
}

interface ManualSelection {
  readonly ai: AiKey;
  readonly model: string;
  readonly effort: string;
}

function initialsOf(name: string): string {
  const letters = name.replace(/[^A-Za-z0-9가-힣]/g, '');
  return (letters.slice(0, 3) || 'NEW').toUpperCase();
}

function planEntry(ai: AiKey): PlanListEntry {
  return PLAN_CATALOG[ai];
}

const NO_TOUCH: ReadonlySet<AiKey> = new Set<AiKey>();

function samePlans(a: PersonalPlansConfig, b: PersonalPlansConfig): boolean {
  return AI_KEYS.every((k) => planIdOf(k, a) === planIdOf(k, b));
}

function defaultEffortFor(ai: AiKey, plans: PersonalPlansConfig): string {
  const plan = planIdOf(ai, plans);
  const efforts = effortsFor(ai);
  if (plan === 'free' || plan === 'go') return efforts.includes('medium') ? 'medium' : (efforts[0] ?? '');
  return efforts.includes('high') ? 'high' : (efforts[0] ?? '');
}

export function ProjectWizard({ onCancel, onCreated, quota = null, fallbackPlans, planOverrides, onRefreshQuota, quotaBusy = false }: Props) {
  const ipc = getIpc();
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialog(panelRef, onCancel);
  const [step, setStep] = useState(1);
  const [mode, setMode] = useState<'new' | 'open'>('new');
  const [name, setName] = useState('NEW_PROJECT');
  const [dirPath, setDirPath] = useState('C:\\Dev\\NEW_PROJECT');
  const [initGit, setInitGit] = useState(true);
  const [kitVersion, setKitVersion] = useState<string>('v1.0');
  const [inspected, setInspected] = useState<InspectedDir | null>(null);
  // 시작값은 전역 폴백 요금제(없으면 기본값) → 6사 감지 결과로 덮는다. 사용자가 직접 고른 AI(touched)는 건드리지 않는다.
  const basePlans = fallbackPlans ?? DEFAULT_PLANS;
  const prefill = useMemo(() => prefillPlans(basePlans, quota, planOverrides), [basePlans, quota, planOverrides]);
  const [plans, setPlans] = useState<PersonalPlansConfig>(() => prefill.plans);
  const [touched, setTouched] = useState<ReadonlySet<AiKey>>(NO_TOUCH);
  const [redetecting, setRedetecting] = useState(false);
  const [detectNote, setDetectNote] = useState<{ readonly tone: 'ok' | 'err'; readonly text: string } | null>(null);
  const [recommendation, setRecommendation] = useState<SetupModelRecommendation>(() => recommendLocalSetupModel(prefill.plans));
  const [manual, setManual] = useState<ManualSelection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active = activeAis(plans);
  const alloc = tokenAllocation(plans);
  const cloud = detectCloudPath(dirPath);
  const sensitiveReason = detectSensitiveProjectDir(dirPath);
  const needsSetup = inspected === null ? true : inspected.needsSetup;

  // 1단계: 선택한 폴더에 기존 `_ai_hub/00_plan/ROSTER.md`가 있는지(`needsSetup`)와 기존 조직도를 읽는다.
  useEffect(() => {
    if (ipc === null || dirPath.trim() === '') {
      setInspected(null);
      return;
    }
    let alive = true;
    void ipc
      .invoke('project:inspect-dir', { dirPath: dirPath.trim() })
      .then((res) => {
        if (!alive) return;
        setInspected({ needsSetup: res.needsSetup !== false, orgPreset: res.orgPreset, roles: res.roles });
      })
      .catch(() => {
        if (alive) setInspected(null);
      });
    return () => {
      alive = false;
    };
  }, [ipc, dirPath, mode]);

  // 3단계: 요금제가 바뀌면 로컬 추천으로 즉시 갱신하고, IPC가 있으면 `setup-session:recommend` 결과로 덮는다(실패 시 로컬 유지).
  useEffect(() => {
    const local = recommendLocalSetupModel(plans);
    setRecommendation(local);
    if (ipc === null) return;
    let alive = true;
    void ipc
      .invoke('setup-session:recommend', { plans })
      .then((res) => {
        if (alive && (res.primary !== null || res.candidates.length > 0)) setRecommendation(res);
      })
      .catch(() => {
        // IPC 실패 시 로컬 순수 추천을 그대로 유지한다.
      });
    return () => {
      alive = false;
    };
  }, [ipc, plans]);

  // 감지 결과(또는 전역 폴백)가 마법사를 연 뒤에 도착하면, 사용자가 고르지 않은 AI만 미리 채운다.
  useEffect(() => {
    setPlans((cur) => {
      const next = applyDetection(cur, prefill.plans, touched);
      return samePlans(cur, next) ? cur : next;
    });
  }, [prefill, touched]);

  const setPlan = (ai: AiKey, value: string) => {
    setTouched((prev) => new Set(prev).add(ai));
    setPlans((p) => ({ ...p, [ai]: value }) as PersonalPlansConfig);
  };

  // 명시적 재감지: 감지가 성공하면 직접 고른 값도 감지 결과로 다시 맞춘다(사용자가 눌렀으므로).
  const redetect = async () => {
    if (!onRefreshQuota || redetecting) return;
    setRedetecting(true);
    setDetectNote(null);
    try {
      await onRefreshQuota();
      setTouched(NO_TOUCH);
      setDetectNote({ tone: 'ok', text: '요금제를 다시 감지해 반영했습니다. 감지하지 못한 AI는 전역 설정의 폴백 요금제를 따릅니다.' });
    } catch (e) {
      setDetectNote({ tone: 'err', text: `요금제 재감지 실패: ${errorText(e)}` });
    } finally {
      setRedetecting(false);
    }
  };

  const pickDir = async () => {
    if (!ipc) return;
    try {
      const r = await ipc.invoke('project:pick-dir', { defaultPath: dirPath });
      if (!r.canceled && r.dirPath) setDirPath(r.dirPath);
    } catch (e) {
      setError(`폴더 선택 실패: ${errorText(e)}`);
    }
  };

  // --- 3단계 Set-UP 모델 선택: 추천은 표시만, 최종 선택은 사용자 자유 ---
  const primary: SetupModelCandidatePayload | null = recommendation.primary;
  const candidates = recommendation.candidates;
  const recommendedSel: ManualSelection | null =
    primary !== null && active.includes(primary.aiKey)
      ? { ai: primary.aiKey, model: primary.model, effort: primary.effort }
      : active[0] !== undefined
        ? { ai: active[0], model: modelsFor(active[0], plans)[0] ?? '', effort: defaultEffortFor(active[0], plans) }
        : null;
  const baseSel: ManualSelection | null = manual !== null && active.includes(manual.ai) ? manual : recommendedSel;
  const chosenAi: AiKey | null = baseSel?.ai ?? null;
  const chosenModels = chosenAi !== null ? modelsFor(chosenAi, plans) : [];
  const chosenModel = baseSel !== null && chosenModels.includes(baseSel.model) ? baseSel.model : (chosenModels[0] ?? '');
  const chosenEfforts = chosenAi !== null ? effortsFor(chosenAi) : [];
  const chosenEffort = baseSel !== null && chosenEfforts.includes(baseSel.effort) ? baseSel.effort : defaultEffortFor(chosenAi ?? 'claude', plans);
  const setupModel = chosenAi !== null && chosenModel !== '' && chosenEffort !== ''
    ? { cli: aiToCli(chosenAi), model: chosenModel, effort: chosenEffort }
    : null;

  const pickAi = (ai: AiKey) => {
    const rec = candidates.find((c) => c.aiKey === ai);
    setManual({ ai, model: rec?.model ?? modelsFor(ai, plans)[0] ?? '', effort: rec?.effort ?? defaultEffortFor(ai, plans) });
  };
  const pickCandidate = (c: SetupModelCandidatePayload) => {
    setManual({ ai: c.aiKey, model: c.model, effort: c.effort });
  };

  const create = async () => {
    setError(null);
    const req = buildCreateRequest({
      mode,
      name,
      dirPath,
      initGit,
      kitVersion,
      plans,
      topic: '',
      orgPreset: inspected?.orgPreset ?? 'D',
      roles: inspected?.roles ?? [],
      ...(setupModel === null ? {} : { setupModel }),
    });
    if (!ipc) {
      onCreated(
        {
          id: `demo-${Date.now().toString(36)}`,
          name: req.name,
          initials: initialsOf(req.name),
          dirPath: req.dirPath,
          kitVersion: req.kitVersion,
          orgPreset: req.orgPreset,
          plans: req.plans,
          roles: req.roles,
          hasHub: false,
          hasGit: req.initGit,
          lastOpenedAt: new Date().toISOString(),
        },
        req.topic,
      );
      return;
    }
    setBusy(true);
    try {
      const r = await ipc.invoke('project:create', req);
      if (r.ok && r.project) onCreated(r.project, req.topic);
      else setError(`프로젝트 생성 실패: ${r.error ?? '사유 미상'}`);
    } catch (e) {
      setError(`프로젝트 생성 실패: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const gateState = { name, dirPath, plans, setupModel };
  const canStepAdvance = (s: number) => (s === 1 ? sensitiveReason === null : true) && canAdvanceSetupStep(s, gateState);
  const reachable = (n: number) => n <= step || Array.from({ length: n - 1 }, (_, i) => i + 1).every((s) => canStepAdvance(s));
  const projectLabel = name.trim() || 'NEW_PROJECT';

  return (
    <div className="fullscreen">
      <div className="panel" role="dialog" aria-modal="true" aria-label="새 프로젝트 만들기" ref={panelRef} tabIndex={-1}>
        <div className="panel-head">
          <div>
            <strong>새 프로젝트 만들기</strong>
            <div className="small muted">
              세션 이름 미리보기 <span className="mono">[{projectLabel} : AI / 직급]</span>
            </div>
          </div>
          {onCancel && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
              닫기
            </button>
          )}
        </div>

        <nav className="stepper stepper-3" aria-label="단계">
          {WIZARD_STEPS.map((s, i) => (
            <button key={s.label} type="button" aria-current={step === i + 1 ? 'step' : undefined} className={`step-tab${step === i + 1 ? ' active' : ''}`} disabled={!reachable(i + 1)} onClick={() => setStep(i + 1)}>
              <span className="step-num">{i + 1}</span>
              <span>
                <span className="step-label">{s.label}</span>
                <br />
                <span className="step-desc">{s.desc}</span>
              </span>
            </button>
          ))}
        </nav>

        <div className="panel-body">
          {step === 1 && (
            <>
              <div>
                <div className="label">생성 방식</div>
                <div className="grid-2">
                  <button type="button" className={`select-card${mode === 'new' ? ' selected' : ''}`} aria-pressed={mode === 'new'} onClick={() => setMode('new')}>
                    <span className="select-card-title">
                      새 프로젝트 만들기 <span className="rec-badge">추천</span>
                    </span>
                    <span className="select-card-desc">새 폴더를 만들고 임시 Set-UP 세션에서 기획·조직도를 구성합니다.</span>
                  </button>
                  <button type="button" className={`select-card${mode === 'open' ? ' selected' : ''}`} aria-pressed={mode === 'open'} onClick={() => setMode('open')}>
                    <span className="select-card-title">기존 프로젝트 열기</span>
                    <span className="select-card-desc">기존 폴더를 연결합니다. 조직도(ROSTER.md)가 있으면 바로 입장합니다.</span>
                  </button>
                </div>
              </div>
              <div>
                <label className="label" htmlFor="wiz-dir">
                  작업 폴더 경로
                </label>
                <div className="row">
                  <input id="wiz-dir" className="input" value={dirPath} onChange={(e) => setDirPath(e.target.value)} />
                  <button type="button" className="btn" disabled={!ipc} onClick={() => void pickDir()}>
                    폴더 선택
                  </button>
                </div>
              </div>
              {needsSetup ? (
                <div className="alert alert-info" role="status" aria-label="Set-UP 세션 안내">
                  <span className="alert-badge">Set-UP</span>
                  <span>{NEED_SETUP_TEXT}</span>
                </div>
              ) : (
                <div className="alert alert-ok" role="status" aria-label="기존 조직도 안내">
                  <span className="alert-badge">조직도</span>
                  <span>{NO_NEED_SETUP_TEXT}</span>
                </div>
              )}
              {sensitiveReason !== null ? (
                <div className="alert alert-err" role="alert">
                  <span className="alert-badge">차단</span>
                  <span>{sensitiveReason}</span>
                </div>
              ) : cloud ? (
                <div className="alert alert-warn" role="alert">
                  <span className="alert-badge">경고</span>
                  <span>{CLOUD_NAME[cloud]} 동기화 폴더입니다. 병렬 AI 작업 중 파일 잠금·충돌 사본이 생길 수 있으니 C:\Dev 같은 로컬 경로를 권장합니다.</span>
                </div>
              ) : (
                <div className="alert alert-ok">
                  <span className="alert-badge">안전</span>
                  <span>로컬 비동기화 경로입니다.</span>
                </div>
              )}
              <label className="toggle-row">
                <span>
                  Git 자동 초기화 및 초기 커밋
                  <small>보고서 검수 시 수정 범위 검증(git status)에 사용됩니다.</small>
                </span>
                <input type="checkbox" className="check" checked={initGit} onChange={(e) => setInitGit(e.target.checked)} />
              </label>
              <label className="toggle-row">
                <span>
                  AI-Stro 지침 키트 버전
                  <small>별도 지정이 없으면 최신 릴리스가 적용됩니다.</small>
                </span>
                <select className="select select-narrow" value={kitVersion} onChange={(e) => setKitVersion(e.target.value)}>
                  {KIT_VERSIONS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          {step === 2 && (
            <>
              <div className="label">
                <span>AI별 개인 요금제 (무료 포함 여러 AI를 함께 쓸수록 토큰 소진이 분산됩니다)</span>
                <span className="row">
                  {onRefreshQuota && (
                    <button type="button" className="btn btn-sm" disabled={redetecting || quotaBusy} onClick={() => void redetect()}>
                      {redetecting || quotaBusy ? '감지 중…' : '요금제 다시 감지 ↻'}
                    </button>
                  )}
                  <span className={`pill ${active.length === 0 ? 'tone-err' : 'tone-done'}`}>
                    {active.length} / {AI_KEYS.length} 활성화됨
                  </span>
                </span>
              </div>
              {detectNote && (
                <div className={`alert ${detectNote.tone === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
                  <span>{detectNote.text}</span>
                </div>
              )}
              <div className="grid-2">
                {AI_KEYS.map((ai) => {
                  const entry = planEntry(ai);
                  const planId = planIdOf(ai, plans);
                  const on = planId !== 'disabled';
                  const badge = planBadge(quota?.[aiToCli(ai)], prefill.detected.includes(ai) && !touched.has(ai), overrideOf(ai, planOverrides) !== null && !touched.has(ai));
                  return (
                    <div className={`cli-card${on ? '' : ' disabled'}`} key={ai}>
                      <div className="row-between">
                        <strong>{entry.label}</strong>
                        <span className="row">
                          <span className={`pill tone-${badge.tone}`}>{badge.label}</span>
                          <span className={`pill ${!on ? 'tone-muted' : planId === 'free' ? 'tone-run' : 'tone-done'}`}>{!on ? '비활성' : planId === 'free' ? '무료 활성' : '활성'}</span>
                        </span>
                      </div>
                      <label className="sr-only" htmlFor={`plan-${ai}`}>
                        {entry.label} 요금제
                      </label>
                      <select id={`plan-${ai}`} className="select" value={planId} disabled={redetecting} onChange={(e) => setPlan(ai, e.target.value)}>
                        {entry.plans.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                      <span className="small secondary">
                        {ai === 'deepseek'
                          // TASK-139: 딥시크는 구독이 아니라 종량제(키는 앱이 받지 않고 Windows 환경 변수 DEEPSEEK_API_KEY만 읽는다).
                          ? badge.kind === 'uninstalled'
                            ? 'DeepSeek는 Claude Code 실행 파일로 구동합니다. Claude Code가 설치되어 있지 않아 쓸 수 없습니다.'
                            : badge.kind === 'login'
                              ? 'DEEPSEEK_API_KEY가 설정되어 있지 않습니다. Windows 사용자 환경 변수에 키를 넣은 뒤 앱을 다시 시작해 주세요(앱은 시작할 때 환경 변수를 읽고, 키를 받거나 저장하지 않습니다).'
                              : !on
                                ? '비활성화됨: 종량제라 켜기 전에는 요금이 나가지 않습니다. 켜면 코드와 대화가 DeepSeek 서버로 전송됩니다.'
                                : '종량제(사용한 만큼 과금) · 실무(Body) · Head 대행 가능 · 코드와 대화가 DeepSeek 서버로 전송됩니다.'
                          : ai === 'grok'
                          // TASK-156: Grok Build는 공식 grok CLI 로그인에만 의존하고(앱은 인증 정보를 받지 않음) 실무(Body) · Head 대행 가능 역할을 맡는다.
                          ? badge.kind === 'uninstalled'
                            ? 'grok CLI가 설치되어 있지 않아 쓸 수 없습니다. 공식 grok CLI를 설치하고 로그인한 뒤 [요금제 다시 감지]를 눌러 주세요.'
                            : badge.kind === 'login'
                              ? 'grok CLI 로그인이 필요합니다. 터미널에서 grok에 로그인한 뒤 [요금제 다시 감지]를 눌러 주세요(앱은 인증 정보를 받거나 저장하지 않습니다).'
                              : !on
                                ? '비활성화됨: 켜면 실무(Body) 팀으로 편성됩니다. 자동으로 켜지 않습니다.'
                                : '실무(Body) · Head 대행 가능 · 공식 grok CLI 로그인으로 구동합니다.'
                          : badge.kind === 'uninstalled'
                          ? on
                            ? `${entry.label} CLI가 설치되어 있지 않은데 요금제가 지정되어 있습니다. 설치하기 전에는 이 AI에 세션을 배정할 수 없습니다.`
                            : `${entry.label} CLI가 설치되어 있지 않아 비활성화했습니다. 설치한 뒤 [요금제 다시 감지]를 눌러 주세요.`
                          : badge.kind === 'login'
                            ? `${entry.label} CLI 로그인이 필요합니다. 로그인한 뒤 [요금제 다시 감지]를 눌러 주세요.`
                            : !on
                              ? '비활성화됨: 토큰 배분과 조직도 편성에서 제외됩니다.'
                              : entry.freeCli
                                ? '무료 플랜도 CLI를 지원합니다.'
                                : 'Claude Code CLI는 Pro 이상 유료 구독이 필요합니다. 미구독이면 비활성화를 선택하세요.'}
                      </span>
                    </div>
                  );
                })}
              </div>
              {active.length === 0 && (
                <div className="alert alert-err" role="alert">
                  <span className="alert-badge">필수</span>
                  <span>최소 1개 이상의 AI를 활성화해야 프로젝트를 만들 수 있습니다.</span>
                </div>
              )}
              {active.length > 0 && headCapableAis(plans).length === 0 && (
                <div className="alert alert-err" role="alert">
                  <span className="alert-badge">필수</span>
                  <span>DeepSeek·Grok은 실무(Body) · Head 대행 가능 역할입니다. 초기 지휘(Head) 및 Set-UP을 맡을 AI(Claude·Codex·Gemini·Copilot)를 1개 이상 함께 활성화해 주세요.</span>
                </div>
              )}
              {active.length === 1 && (
                <div className="alert alert-info">
                  <span className="alert-badge">안내</span>
                  <span>단독 AI 모드: 같은 폴더에 Head 세션과 Body 세션을 나눠 운영합니다.</span>
                </div>
              )}
              <div className="card stack">
                <div className="label">
                  <span>활성 AI 기준 토큰 배분 가이드 (비활성 AI 자동 제외)</span>
                  <span className="mono">{active.length === 0 ? 'AI 미선택' : active.length === 1 ? '1-AI 다중세션' : `${active.length}-AI 협업 모드`}</span>
                </div>
                <div className="track" role="img" aria-label={active.map((k) => `${PLAN_CATALOG[k].label} ${alloc[k]}%`).join(', ')}>
                  {active.map((k) => (
                    <span key={k} className={`fill-${k} ${pctClass(alloc[k])}`} />
                  ))}
                </div>
                <div className="legend">
                  {active.length === 0 && <span>활성화된 AI가 없습니다.</span>}
                  {active.map((k) => (
                    <span key={k}>
                      <span className={`dot dot-${k}`} />
                      {PLAN_CATALOG[k].label} <strong>{alloc[k]}%</strong>
                    </span>
                  ))}
                </div>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div>
                <label className="label" htmlFor="wiz-name">
                  프로젝트 제목
                </label>
                <input id="wiz-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="예: PNP_FINANCE" />
                <span className="small muted">긴 주제 설명과 조직도 구성은 생성 직후 열리는 임시 Set-UP 세션이 대화로 안내합니다.</span>
              </div>
              <div className="card stack" aria-label="Set-UP 담당 AI · 모델 선택">
                <div className="label">
                  <span>Set-UP 담당 AI · 모델 선택</span>
                  {primary !== null && (
                    <span className="rec-badge">
                      추천: {primary.label} · {primary.model} ({primary.effort})
                    </span>
                  )}
                </div>
                {candidates.length > 0 && (
                  <div className="row row-wrap" role="group" aria-label="추천 모델 후보">
                    {candidates.map((c) => {
                      const selected = chosenAi === c.aiKey && chosenModel === c.model && chosenEffort === c.effort;
                      return (
                        <button key={`${c.aiKey}-${c.model}`} type="button" className={`q-chip${selected ? ' selected' : ''}`} aria-pressed={selected} onClick={() => pickCandidate(c)}>
                          {c.label} · {c.model} ({c.effort})
                          {c.recommended && (
                            <>
                              {' '}
                              <span className="rec-badge">추천</span>
                            </>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="grid-2">
                  <div>
                    <label className="label" htmlFor="wiz-setup-ai">
                      Set-UP 담당 AI
                    </label>
                    <select id="wiz-setup-ai" className="select" value={chosenAi ?? ''} disabled={active.length === 0} onChange={(e) => pickAi(e.target.value as AiKey)}>
                      {active.map((ai) => (
                        <option key={ai} value={ai}>
                          {PLAN_CATALOG[ai].label}
                          {primary?.aiKey === ai ? ' (추천)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="label" htmlFor="wiz-setup-model">
                      모델
                    </label>
                    <select id="wiz-setup-model" className="select" value={chosenModel} disabled={chosenAi === null} onChange={(e) => chosenAi !== null && setManual({ ai: chosenAi, model: e.target.value, effort: chosenEffort })}>
                      {chosenModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                          {primary?.aiKey === chosenAi && primary.model === m ? ' (추천)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="label" htmlFor="wiz-setup-effort">
                      추론 수준
                    </label>
                    <select id="wiz-setup-effort" className="select" value={chosenEffort} disabled={chosenAi === null} onChange={(e) => chosenAi !== null && setManual({ ai: chosenAi, model: chosenModel, effort: e.target.value })}>
                      {chosenEfforts.map((ef) => (
                        <option key={ef} value={ef}>
                          {ef}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <span className="small secondary">추천 배지는 보유 요금제 기준 최고 성능 모델을 가리키는 참고 표시입니다. 사용 가능한 모든 AI·모델·추론 수준 중에서 자유롭게 바꿀 수 있습니다.</span>
              </div>
              <div className="alert alert-info">
                <span className="alert-badge">안내</span>
                <span>
                  <strong>[프로젝트 생성]</strong>을 누르면 선택한 요금제와 Set-UP 모델로 프로젝트를 등록하고, 기존 조직도가 없는 폴더에는 임시 Set-UP 세션이 자동으로 열립니다.
                </span>
              </div>
              {!ipc && <div className="small muted">데모 모드: 실제 project:create 대신 화면 안에서만 프로젝트를 추가합니다.</div>}
              {error && (
                <div className="alert alert-err" role="alert">
                  <span className="alert-badge">오류</span>
                  {/* 실패 사유와 [로그: 경로]는 복사해 탐색기·문의에 붙여 넣을 수 있어야 한다(전역 선택 잠금의 예외). */}
                  <span className="selectable">{error}</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="panel-foot">
          <span className="small muted">
            단계 {step} / 3 · {WIZARD_STEPS[step - 1]?.label}
          </span>
          <div className="row">
            <button type="button" className="btn btn-ghost" disabled={step === 1} onClick={() => setStep((s) => Math.max(1, s - 1))}>
              이전
            </button>
            {step < 3 ? (
              <button type="button" className="btn btn-accent" disabled={!canStepAdvance(step)} onClick={() => setStep((s) => s + 1)}>
                다음 단계 →
              </button>
            ) : (
              <button type="button" className="btn btn-accent" disabled={busy || !canAdvanceSetupStep(3, gateState)} onClick={() => void create()}>
                {busy ? '생성 중…' : '프로젝트 생성'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
