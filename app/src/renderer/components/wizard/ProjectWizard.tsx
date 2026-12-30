/**
 * 3단계 프로젝트 생성 마법사(TASK-267 · DEC-423 · Q-272 · DEC-452).
 * ① 폴더 · 방식(새 폴더 + `project:inspect-dir` `needsSetup` 분기 안내. 두 번째 카드는 PC에서 `프로젝트 불러오기`(ProjectImportFlow · TASK-656), 원격에서 기존 열기)
 * ② AI 요금제(전역 설정과 같은 6-AI 개인 요금제 확인)
 * ③ 제목 · Set-UP 모델(프로젝트 제목 + `setup-session:recommend` 추천 배지·자유 선택) → project:create(`setupModel` 포함).
 * 주제 입력·조직도 편집은 생성 직후 열리는 4단계 임시 Set-UP 세션(`SetupSessionView`)이 전담한다.
 * 순수 판단은 logic/wizard.ts 에 있다.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { AiStroIpcBridge, OrgPresetId, PersonalPlansConfig, ProjectRoleSpec, ProjectSummary, SetupModelCandidatePayload, SetupToolId } from '../../../../contracts/ipc-channels';
import { errorText, getIpc, type ProjectRecord } from '../../data/bridge';
import { mapDynamicModelCatalog } from '../../data/useStudio';
import { filterDynamicModelsForCli, formatRendererModelDisplayName, mergeDynamicModelOptions, splitModelEffortSuffix } from '../../logic/dynamic-models';
import { pctClass } from '../../logic/gauge';
import { applyDetection, overrideOf, planBadge, prefillPlans, type PlanOverrides, type QuotaSnapshots } from '../../logic/quota';
import { useDialog } from '../common/useDialog';
import { ProjectImportFlow } from './ProjectImportFlow';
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
  modelScore,
  modelsFor,
  planIdOf,
  recommendLocalSetupModel,
  tokenAllocation,
  type AiKey,
  type SetupModelRecommendation,
} from '../../logic/wizard';

type ModelsByCli = Readonly<Partial<Record<CliId, readonly string[]>>>;

interface Props {
  readonly dynamicModelsByCli?: ModelsByCli;
  /** 없으면(첫 프로젝트 생성 강제) 닫기 버튼을 숨긴다. */
  readonly onCancel?: () => void;
  readonly onCreated: (project: ProjectSummary, topic?: string) => void;
  /** 불러오기 완료. 생략하면 onCreated로 목록에 넣는다(Set-UP 팝업은 Studio가 건너뛴다). */
  readonly onImported?: (project: ProjectRecord) => void;
  /** quota:probe 감지 결과. 있으면 2단계 요금제를 미리 채운다(사용자가 고친 AI는 덮어쓰지 않음). */
  readonly quota?: QuotaSnapshots | null;
  /** 전역 설정의 폴백 요금제. 감지 못 한 AI의 시작값(없으면 DEFAULT_PLANS). */
  readonly fallbackPlans?: PersonalPlansConfig;
  /** 설정 탭 1의 수동 보정(DEC-48). 지정된 AI는 자동 감지값 대신 이 요금제를 채운다. */
  readonly planOverrides?: PlanOverrides;
  /** [요금제 다시 감지 ↻]: quota:probe(forceRefresh: true)를 다시 돌린다. 실패하면 throw. */
  readonly onRefreshQuota?: () => Promise<void>;
  readonly quotaBusy?: boolean;
  /** 원격(태블릿) 브리지. 생략하면 PC preload 브리지를 쓴다. */
  readonly ipc?: AiStroIpcBridge | null;
  /** 원격 모드: OS 폴더 다이얼로그(PC 전용) 대신 집 PC 폴더명·경로를 직접 입력한다. */
  readonly remoteMode?: boolean;
  /** 원격 모드에서 폴더 이름만 입력했을 때 붙일 집 PC 기본 프로젝트 폴더. */
  readonly remoteBaseDir?: string;
  /** 전역 설정의 기본 프로젝트 저장 폴더(빈 문자열·미전달 시 'C:\\Dev' 폴백). */
  readonly defaultProjectsDir?: string;
  /** 초기 생성 방식(기본 'new', 'import'로 열면 불러오기 흐름 바로 표시). */
  readonly initialMode?: 'new' | 'open' | 'import';
  /** 닫기/뒤로가기 버튼 문구(미전달 시 '닫기'). */
  readonly cancelLabel?: string;
  /** 기존 프로젝트 이름 목록(기본 폴더명 중복 방지용). */
  readonly existingProjectNames?: readonly string[];
  /** 2단계 AI 카드 [설치] 바로가기 선택 콜백(미전달 시 IPC setup:install-cli 호출). */
  readonly onInstallCli?: (tool: SetupToolId) => void | Promise<void>;
  /** 2단계 AI 카드 [로그인] 바로가기 선택 콜백(미전달 시 IPC setup:login-cli 호출). */
  readonly onLoginCli?: (tool: 'claude' | 'codex' | 'agy' | 'copilot' | 'grok') => void | Promise<void>;
}

export const DEFAULT_REMOTE_BASE_DIR = 'C:\\Dev';

/** 드라이브·UNC·루트로 시작하는 절대 경로는 그대로, 나머지는 기본 폴더 아래로 본다(집 PC 작업 폴더 기준 해석 방지). */
export function resolveRemoteProjectDir(input: string, baseDir: string): string {
  const value = input.trim();
  if (value === '' || /^([a-zA-Z]:|[\\/])/.test(value)) return value;
  return `${baseDir.replace(/[\\/]+$/, '')}\\${value}`;
}

export function wizardModelOptions(ai: AiKey, plans: PersonalPlansConfig, dynamic?: ModelsByCli, selected?: string) {
  const cli = aiToCli(ai);
  const base = modelsFor(ai, plans);
  const live = filterDynamicModelsForCli(cli, dynamic?.[cli] ?? []);
  const normalizedSelected = selected !== undefined && cli === 'agy' ? splitModelEffortSuffix(selected).model : selected;
  return mergeDynamicModelOptions(
    normalizedSelected === undefined ? base : [...base, normalizedSelected],
    live,
  ).map((id) => ({ id, label: formatRendererModelDisplayName(id) }));
}

export function refreshWizardRecommendation(model: string, live: readonly string[] = []): string {
  const familyOf = (id: string) => formatRendererModelDisplayName(id).toLowerCase()
    .replace(/^claude\b/, '')
    .replace(/\b\d+(?:[.-]\d+)*\b/g, '')
    .replace(/[\s-]+/g, ' ')
    .trim();
  const family = familyOf(model);
  const best = live.filter((id) => familyOf(id) === family)
    .reduce<string | undefined>((best, id) => best === undefined || modelScore(id) > modelScore(best) ? id : best, undefined);
  return best !== undefined && modelScore(best) >= modelScore(model) ? best : model;
}

interface PlanListEntry {
  readonly label: string;
  readonly freeCli: boolean;
  readonly plans: readonly { readonly id: string; readonly label: string }[];
}

/** 상단 3단계 스텝퍼(TASK-267 REQ-2 · TASK-717 C11). */
export const WIZARD_STEPS = [
  { label: '폴더 · 방식', desc: '새 폴더 · 기존 열기' },
  { label: 'AI 요금제', desc: '활성화 · 무료/유료' },
  { label: '제목 · 빠른 질문지', desc: '이름 · 생성 확인' },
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

function defaultProjectName(existingNames: readonly string[] = []): string {
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const base = '내_프로젝트';
  if (!taken.has(base.toLowerCase())) return base;
  let seq = 2;
  while (taken.has(`${base}_${seq}`.toLowerCase())) seq += 1;
  return `${base}_${seq}`;
}

export function ProjectWizard({
  onCancel,
  onCreated,
  onImported,
  quota = null,
  fallbackPlans,
  planOverrides,
  onRefreshQuota,
  quotaBusy = false,
  dynamicModelsByCli,
  ipc: injectedIpc,
  remoteMode = false,
  remoteBaseDir = DEFAULT_REMOTE_BASE_DIR,
  defaultProjectsDir,
  initialMode = 'new',
  cancelLabel,
  existingProjectNames,
  onInstallCli,
  onLoginCli,
}: Props) {
  const ipc = injectedIpc === undefined ? getIpc() : injectedIpc;
  const [loadedModels, setLoadedModels] = useState<ModelsByCli>({});
  const dynamic = dynamicModelsByCli ?? loadedModels;

  useEffect(() => {
    if (dynamicModelsByCli !== undefined || ipc === null) return;
    let alive = true;
    void ipc.invoke('model:catalog', {}).then((catalog) => {
      if (alive) setLoadedModels(mapDynamicModelCatalog(catalog));
    }).catch(() => {
      // 조회 실패 시 정적 카탈로그를 사용한다.
    });
    return () => { alive = false; };
  }, [dynamicModelsByCli, ipc]);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  useDialog(panelRef, undefined);
  const initialDefaultName = useMemo(() => defaultProjectName(existingProjectNames), [existingProjectNames]);
  const resolvedDefaultProjectsDir = (defaultProjectsDir ?? '').trim() || DEFAULT_REMOTE_BASE_DIR;
  const initialDirInput = remoteMode
    ? initialDefaultName
    : `${resolvedDefaultProjectsDir.replace(/[\\/]+$/, '')}\\${initialDefaultName}`;
  const [step, setStep] = useState(1);
  const [mode, setMode] = useState<'new' | 'open' | 'import'>(initialMode);
  const [name, setName] = useState(initialDefaultName);
  const [dirInput, setDirPath] = useState(initialDirInput);
  const dirPath = remoteMode ? resolveRemoteProjectDir(dirInput, remoteBaseDir) : dirInput;
  const [initGit, setInitGit] = useState(true);
  const [gitFailed, setGitFailed] = useState(false);
  const [kitVersion, setKitVersion] = useState<string>('v1.0');
  const [inspected, setInspected] = useState<InspectedDir | null>(null);
  // 시작값은 전역 폴백 요금제(없으면 기본값) → 6사 감지 결과로 덮는다. 사용자가 직접 고른 AI(touched)는 건드리지 않는다.
  const basePlans = fallbackPlans ?? DEFAULT_PLANS;
  const prefill = useMemo(() => prefillPlans(basePlans, quota, planOverrides), [basePlans, quota, planOverrides]);
  const [plans, setPlans] = useState<PersonalPlansConfig>(() => prefill.plans);
  const [touched, setTouched] = useState<ReadonlySet<AiKey>>(NO_TOUCH);
  const [redetecting, setRedetecting] = useState(false);
  const [detectNote, setDetectNote] = useState<{ readonly tone: 'ok' | 'err'; readonly text: string } | null>(null);
  const [cliActionBusy, setCliActionBusy] = useState<string | null>(null);
  const [recommendation, setRecommendation] = useState<SetupModelRecommendation>(() => recommendLocalSetupModel(prefill.plans));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);

  const isDirty = step > 1 || name !== initialDefaultName || dirInput !== initialDirInput || touched.size > 0 || mode !== initialMode;
  const blockingClose = busy || importBusy;

  const requestClose = () => {
    if (!onCancel || blockingClose) return;
    if (isDirty) {
      setConfirmCloseOpen(true);
      return;
    }
    onCancel();
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.isComposing || e.keyCode === 229) return;
      if (!onCancel || blockingClose) return;
      e.preventDefault();
      if (isDirty) {
        setConfirmCloseOpen(true);
      } else {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel, blockingClose, isDirty]);

  const active = activeAis(plans);
  const alloc = tokenAllocation(plans);
  const cloud = detectCloudPath(dirPath);
  const sensitiveReason = detectSensitiveProjectDir(dirPath);
  const needsSetup = inspected === null ? true : inspected.needsSetup;
  const allSelectedUninstalled =
    quota !== null
    && active.length > 0
    && active.every((ai) => {
      const cli = aiToCli(ai);
      return quota[cli]?.installed === false;
    });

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

  // --- 내부 Set-UP 추천 모델(계약 호환 유지; UI는 C11 빠른 질문지로 단순 표시) ---
  const refreshCandidate = (candidate: SetupModelCandidatePayload): SetupModelCandidatePayload => ({
    ...candidate,
    model: refreshWizardRecommendation(candidate.model, dynamic[candidate.cli]),
  });
  const primary = recommendation.primary === null ? null : refreshCandidate(recommendation.primary);
  const recommendedSel: ManualSelection | null =
    primary !== null && active.includes(primary.aiKey)
      ? { ai: primary.aiKey, model: primary.model, effort: primary.effort }
      : active[0] !== undefined
        ? { ai: active[0], model: wizardModelOptions(active[0], plans, dynamic)[0]?.id ?? '', effort: defaultEffortFor(active[0], plans) }
        : null;
  const chosenAi: AiKey | null = recommendedSel?.ai ?? null;
  const chosenModels = chosenAi !== null ? wizardModelOptions(chosenAi, plans, dynamic, recommendedSel?.model) : [];
  const chosenModel = recommendedSel !== null && chosenModels.some(({ id }) => id === recommendedSel.model)
    ? recommendedSel.model
    : (chosenModels[0]?.id ?? '');
  const chosenEfforts = chosenAi !== null ? effortsFor(chosenAi) : [];
  const chosenEffort = recommendedSel !== null && chosenEfforts.includes(recommendedSel.effort) ? recommendedSel.effort : defaultEffortFor(chosenAi ?? 'claude', plans);
  const setupModel = chosenAi !== null && chosenModel !== '' && chosenEffort !== ''
    ? { cli: aiToCli(chosenAi), model: chosenModel, effort: chosenEffort }
    : null;

  const triggerInstallCli = async (ai: AiKey) => {
    const tool: SetupToolId | null =
      ai === 'deepseek' ? 'claude' : ai === 'grok' ? null : (aiToCli(ai) as SetupToolId);
    if (tool === null) return;
    setCliActionBusy(`install:${ai}`);
    setDetectNote(null);
    try {
      if (onInstallCli) {
        await onInstallCli(tool);
        setDetectNote({ tone: 'ok', text: `${PLAN_CATALOG[ai].label} 설치를 요청했습니다.` });
      } else if (ipc) {
        const res = await ipc.invoke('setup:install-cli', { tool });
        setDetectNote({ tone: res.ok ? 'ok' : 'err', text: res.ok ? `${PLAN_CATALOG[ai].label} 설치를 완료했습니다.` : `설치 실패: ${res.message}` });
        if (res.ok && onRefreshQuota) await onRefreshQuota();
      }
    } catch (e) {
      setDetectNote({ tone: 'err', text: `설치 실패: ${errorText(e)}` });
    } finally {
      setCliActionBusy(null);
    }
  };

  const triggerLoginCli = async (ai: AiKey) => {
    if (ai === 'deepseek') return;
    const tool = aiToCli(ai) as 'claude' | 'codex' | 'agy' | 'copilot' | 'grok';
    setCliActionBusy(`login:${ai}`);
    setDetectNote(null);
    try {
      if (onLoginCli) {
        await onLoginCli(tool);
        setDetectNote({ tone: 'ok', text: `${PLAN_CATALOG[ai].label} 로그인 창을 열었습니다.` });
      } else if (ipc) {
        const res = await ipc.invoke('setup:login-cli', { tool });
        setDetectNote({ tone: 'ok', text: res.message });
      }
    } catch (e) {
      setDetectNote({ tone: 'err', text: `로그인 열기 실패: ${errorText(e)}` });
    } finally {
      setCliActionBusy(null);
    }
  };

  const create = async (opts?: { readonly initGitOverride?: boolean }) => {
    setError(null);
    setGitFailed(false);
    const effectiveInitGit = opts?.initGitOverride ?? initGit;
    if (opts?.initGitOverride === false) setInitGit(false);
    const req = buildCreateRequest({
      mode: mode === 'open' || !needsSetup ? 'open' : 'new',
      name,
      dirPath,
      initGit: effectiveInitGit,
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
      else {
        const msg = r.error ?? '사유 미상';
        setError(`프로젝트 생성 실패: ${msg}`);
        if (effectiveInitGit && /git/i.test(msg)) setGitFailed(true);
      }
    } catch (e) {
      const msg = errorText(e);
      setError(`프로젝트 생성 실패: ${msg}`);
      if (effectiveInitGit && /git/i.test(msg)) setGitFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const gateState = { name, dirPath, plans, setupModel };
  const canStepAdvance = (s: number) => (s === 1 ? sensitiveReason === null : true) && canAdvanceSetupStep(s, gateState);
  const reachable = (n: number) => n <= step || Array.from({ length: n - 1 }, (_, i) => i + 1).every((s) => canStepAdvance(s));
  const projectLabel = name.trim() || initialDefaultName;

  return (
    <div className="fullscreen">
      <div className="panel" role="dialog" aria-modal="true" aria-label={mode === 'import' ? '프로젝트 불러오기' : '새 프로젝트 만들기'} ref={panelRef} tabIndex={-1}>
        <div className="panel-head">
          <div>
            <strong>{mode === 'import' ? '프로젝트 불러오기' : '새 프로젝트 만들기'}</strong>
            <div className="small muted">
              {mode === 'import' ? '내보낸 압축 파일을 검사한 뒤 새 폴더에 복원합니다.' : <>세션 이름 미리보기 <span className="mono">[{projectLabel} : AI / 직급]</span></>}
            </div>
          </div>
          {onCancel && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={blockingClose} onClick={requestClose}>
              {cancelLabel ?? '닫기'}
            </button>
          )}
        </div>

        {confirmCloseOpen && onCancel && (
          <div className="alert alert-warn" role="alertdialog" aria-label="입력 변경 닫기 확인">
            <span className="alert-badge">확인</span>
            <div className="row-between">
              <span>입력 중인 내용이 있습니다. 저장하지 않고 닫을까요?</span>
              <div className="row">
                <button type="button" className="btn btn-sm" onClick={() => setConfirmCloseOpen(false)}>
                  계속 작성
                </button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => { setConfirmCloseOpen(false); onCancel(); }}>
                  변경 버리고 닫기
                </button>
              </div>
            </div>
          </div>
        )}

        {mode === 'import' ? (
          <ProjectImportFlow
            ipc={ipc}
            quota={quota}
            defaultProjectsDir={resolvedDefaultProjectsDir}
            onBack={() => setMode('new')}
            onSelectExistingFolder={() => setMode('new')}
            onImported={(project) => (onImported ?? onCreated)(project)}
            onBusyChange={setImportBusy}
          />
        ) : (
        <>
        <nav className="stepper stepper-3" aria-label="단계">
          {WIZARD_STEPS.map((s, i) => (
            <button key={s.label} type="button" aria-current={step === i + 1 ? 'step' : undefined} className={`step-tab${step === i + 1 ? ' active' : ''}`} disabled={!reachable(i + 1)} onClick={() => setStep(i + 1)}>
              <span className="step-num">{i + 1}</span>
              <span>
                <span className="step-label">{s.label}</span>
                <br />
                <span className="step-desc">{i === 0 && !remoteMode ? '새 폴더 · 불러오기' : s.desc}</span>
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
                  {remoteMode ? (
                    <button type="button" className={`select-card${mode === 'open' ? ' selected' : ''}`} aria-pressed={mode === 'open'} onClick={() => setMode('open')}>
                      <span className="select-card-title">기존 프로젝트 열기</span>
                      <span className="select-card-desc">기존 폴더를 연결합니다. 조직도(ROSTER.md)가 있으면 바로 입장합니다.</span>
                    </button>
                  ) : (
                    <button type="button" className="select-card" aria-pressed={false} onClick={() => setMode('import')}>
                      <span className="select-card-title">프로젝트 불러오기</span>
                      <span className="select-card-desc">내보낸 .aistro.zip 파일로 대화·부서·산출물을 그대로 복원합니다.</span>
                    </button>
                  )}
                </div>
              </div>
              <div>
                <label className="label" htmlFor="wiz-dir">
                  {remoteMode ? '집 PC 폴더 이름 또는 전체 경로' : '작업 폴더 경로'}
                </label>
                <div className="row">
                  <input id="wiz-dir" className="input" value={dirInput} onChange={(e) => setDirPath(e.target.value)} />
                  {!remoteMode && (
                    <button type="button" className="btn" disabled={!ipc} onClick={() => void pickDir()}>
                      폴더 선택
                    </button>
                  )}
                </div>
                {remoteMode && (
                  <p className="small muted" role="status">
                    집 PC 경로 <span className="mono selectable">{dirPath}</span> · {inspected === null ? '집 PC에서 확인하기 전입니다.' : '집 PC에서 확인했습니다.'}
                  </p>
                )}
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
              <details className="card">
                <summary className="small">고급 설정 (기본값 권장)</summary>
                <div className="stack">
                  <label className="toggle-row">
                    <span>
                      Git 자동 초기화
                      <small>보고서 검수 시 수정 범위 확인(git status)에 사용됩니다.</small>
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
                </div>
              </details>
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
                            ? 'DeepSeek는 Claude Code 실행 파일로 구동합니다. Claude Code를 먼저 설치해야 쓸 수 있습니다.'
                            : badge.kind === 'login'
                              ? 'DEEPSEEK_API_KEY 설정이 없습니다. Windows 사용자 환경 변수에 저장하며 AI 대화에는 보내지 않습니다. 설정 도우미의 보안 입력 카드에서 바로 저장할 수 있습니다.'
                              : !on
                                ? '비활성화됨: 종량제라 켜기 전에는 요금이 나가지 않습니다. 켜면 코드와 대화가 DeepSeek 서버로 전송됩니다.'
                                : '종량제(사용한 만큼 과금) · 실무(Body) · Head 대행 가능 · 코드와 대화가 DeepSeek 서버로 전송됩니다.'
                          : ai === 'grok'
                          // TASK-156: Grok Build는 공식 grok CLI 로그인에만 의존하고(앱은 인증 정보를 받지 않음) 실무(Body) · Head 대행 가능 역할을 맡는다.
                          ? badge.kind === 'uninstalled'
                            ? 'grok CLI를 설치해야 쓸 수 있습니다. 공식 grok CLI를 설치하고 로그인한 뒤 [요금제 다시 감지]를 눌러 주세요.'
                            : badge.kind === 'login'
                              ? 'grok CLI 로그인이 필요합니다. 터미널에서 grok에 로그인한 뒤 [요금제 다시 감지]를 눌러 주세요(앱은 인증 정보를 받거나 저장하지 않습니다).'
                              : !on
                                ? '비활성화됨: 켜면 실무(Body) 팀으로 편성됩니다. 자동으로 켜지 않습니다.'
                                : '실무(Body) · Head 대행 가능 · 공식 grok CLI 로그인으로 구동합니다.'
                          : badge.kind === 'uninstalled'
                          ? on
                            ? `${entry.label} 요금제는 지정했지만 CLI를 아직 설치하지 않았습니다. 설치하기 전에는 이 AI에 세션을 배정할 수 없습니다.`
                            : `${entry.label} CLI를 설치하지 않아 이 AI를 껐습니다. 설치한 뒤 [요금제 다시 감지]를 눌러 주세요.`
                          : badge.kind === 'login'
                            ? `${entry.label} CLI 로그인이 필요합니다. 로그인한 뒤 [요금제 다시 감지]를 눌러 주세요.`
                            : !on
                              ? '비활성화됨: 토큰 배분과 조직도 편성에서 제외됩니다.'
                              : entry.freeCli
                                ? '무료 플랜도 CLI를 지원합니다.'
                                : 'Claude Code CLI는 Pro 이상 유료 구독이 필요합니다. 미구독이면 비활성화를 선택하세요.'}
                      </span>
                      {(badge.kind === 'uninstalled' || badge.kind === 'login') && (
                        <div className="row">
                          {badge.kind === 'uninstalled' && ai !== 'grok' && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={(!ipc && !onInstallCli) || cliActionBusy !== null}
                              onClick={() => void triggerInstallCli(ai)}
                            >
                              {cliActionBusy === `install:${ai}` ? '설치 중…' : '설치'}
                            </button>
                          )}
                          {badge.kind === 'login' && ai !== 'deepseek' && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={(!ipc && !onLoginCli) || cliActionBusy !== null}
                              onClick={() => void triggerLoginCli(ai)}
                            >
                              {cliActionBusy === `login:${ai}` ? '여는 중…' : '로그인'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              {allSelectedUninstalled && (
                <div className="alert alert-warn" role="alert">
                  <span className="alert-badge">주의</span>
                  <span>선택한 AI가 모두 이 PC에 아직 설치되지 않았습니다. 위 카드에서 [설치]를 먼저 진행하거나, 생성 후 설정 도우미에서 설치해 주세요.</span>
                </div>
              )}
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
                <input id="wiz-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 가계부_앱, 내_웹사이트" />
                <span className="small muted">프로젝트 이름만 정하면 바로 생성할 수 있습니다.</span>
              </div>
              <div className="card stack" aria-label="빠른 질문지 안내">
                <div className="label">
                  <span>빠른 질문지 (생성 직후 자동 시작)</span>
                  <span className="pill tone-done">고정 질문지</span>
                </div>
                <span className="small secondary">
                  생성 직후 간단한 <strong>빠른 질문지</strong>로 목표·핵심 기능과 팀 구성을 정리합니다. 별도 AI 모델을 고를 필요 없이, 질문지가 끝나면 지휘실(Head) AI가 기획서(PLAN.md)를 이어받아 첫 작업을 제안합니다.
                </span>
                <dl className="transfer-summary">
                  <dt>작업 폴더</dt>
                  <dd className="mono selectable">{dirPath}</dd>
                  <dt>활성 AI</dt>
                  <dd>{active.map((ai) => PLAN_CATALOG[ai].label).join(', ') || '없음'}</dd>
                  <dt>Git 초기화</dt>
                  <dd>{initGit ? '자동 초기화' : '사용 안 함'}</dd>
                </dl>
              </div>
              {allSelectedUninstalled && (
                <div className="alert alert-warn" role="alert">
                  <span className="alert-badge">주의</span>
                  <span>선택한 AI가 모두 미설치 상태입니다. 프로젝트는 만들 수 있지만, 실제 대화를 시작하려면 AI 도구를 설치해야 합니다.</span>
                </div>
              )}
              <div className="alert alert-info">
                <span className="alert-badge">안내</span>
                <span>
                  <strong>[프로젝트 생성]</strong>을 누르면 프로젝트를 등록하고, 기존 조직도가 없는 폴더에는 빠른 질문지(Set-UP) 화면이 자동으로 열립니다.
                </span>
              </div>
              {!ipc && <div className="small muted">데모 모드: 실제 project:create 대신 화면 안에서만 프로젝트를 추가합니다.</div>}
              {error && (
                <div className="alert alert-err" role="alert">
                  <span className="alert-badge">오류</span>
                  {/* 실패 사유와 [로그: 경로]는 복사해 탐색기·문의에 붙여 넣을 수 있어야 한다(전역 선택 잠금의 예외). */}
                  <div className="stack stack-tight">
                    <span className="selectable">{error}</span>
                    {gitFailed && (
                      <div className="row">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => void create({ initGitOverride: false })}
                        >
                          Git 없이 만들기
                        </button>
                      </div>
                    )}
                  </div>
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
        </>
        )}
      </div>
    </div>
  );
}
