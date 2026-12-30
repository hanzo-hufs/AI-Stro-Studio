/**
 * 프로젝트 우클릭 관리 팝업(DEC-41 · DEC-45) 6탭: 개요 요약 · 조직·부서 · 전역 규칙 · 요금제/모델 정책 · 프로젝트 내보내기(TASK-656) · 위험 구역.
 * - 조직·부서: Body 추가·모델 변경·삭제(OrgTab, project:roles-update).
 * - 전역 규칙: 공통 필드 → project:rules-write(mode 'common'), 파일별 탭(START/GEMINI/CLAUDE/GPT.md) → mode 'single'.
 * - 요금제: 읽기 전용 요약 + `전역 설정에서 변경 ↗` 바로가기(TASK-147 · DEC-217: 전역 설정 1곳이 단일 원천, 프로젝트별 편집 없음).
 * - 위험 구역: 2중 삭제 — 기본 '목록에서만 제거', 프로젝트 이름을 정확히 입력해야 버튼이 켜진다(project:delete).
 * 모든 쓰기는 사용자의 버튼 클릭에서만 보낸다.
 */

import { useEffect, useId, useState } from 'react';
import type { AiStroIpcBridge, IpcInvokeMap, PersonalPlansConfig, ProjectDeleteMode, ProjectRuleFileName, ProjectSummary } from '../../../../contracts/ipc-channels';
import { errorText, useIpc, useIsRemoteIpc, type ProjectTransferProgress } from '../../data/bridge';
import { DEMO_RULES } from '../../data/demo';
import {
  DEFAULT_DELETE_MODE,
  DELETE_MODES,
  PROJECT_MANAGE_TABS,
  RULE_FILES,
  buildDeleteRequest,
  canConfirmDelete,
  commonRulesRequest,
  effectivePlans,
  sessionSummary,
  singleRuleRequest,
  type ProjectManageTabId,
} from '../../logic/project-manage';
import { exportStartBlockReason, formatTransferBytes, transferPhaseLabel } from '../../logic/project-transfer';
import { pctClass } from '../../logic/gauge';
import { planLabel } from '../../logic/quota';
import { AI_KEYS, PLAN_CATALOG, planIdOf, type AiKey } from '../../logic/wizard';
import type { RoleModelsByCli, SlotUse } from '../../logic/roles';
import { OrgTab } from './OrgTab';
import type { CanRetireRoleResult } from '../../logic/role-retire';

interface Props {
  /** 이 프로젝트의 자리별 세션 사용 상태(부서 삭제·AI 변경 차단용). 열려 있지 않은 프로젝트면 null. */
  readonly dynamicModelsByCli?: RoleModelsByCli | undefined;
  readonly slotUse: SlotUse | null;
  readonly project: ProjectSummary;
  readonly initialTab: ProjectManageModalTab;
  readonly globalPlans: PersonalPlansConfig;
  /** `요금제/모델 정책` 탭의 `전역 설정에서 변경 ↗` — 모달을 닫고 전역 설정 화면으로 간다. */
  readonly onOpenGlobalSettings?: () => void;
  readonly onClose: () => void;
  readonly onUpdated: (p: ProjectSummary) => void;
  readonly onDeleted: (projectId: string) => void;
  /** 내보내기 `이식`이 성공해 목록에서 빠진 프로젝트. 결과 안내는 모달에 남는다. */
  readonly onUnlisted?: (projectId: string) => void;
  readonly retirementEligibility?: Readonly<Record<string, CanRetireRoleResult>>;
  readonly onRetireRole?: (key: string) => void;
}

type RuleTab = 'common' | ProjectRuleFileName;

export type ProjectManageModalTab = ProjectManageTabId | 'export';

/** 내보내기 탭은 `위험 구역` 앞에 둔다. */
const MODAL_TABS: readonly { readonly id: ProjectManageModalTab; readonly label: string }[] = [
  ...PROJECT_MANAGE_TABS.filter((t) => t.id !== 'danger'),
  { id: 'export', label: '프로젝트 내보내기' },
  ...PROJECT_MANAGE_TABS.filter((t) => t.id === 'danger'),
];

interface ExportProps {
  readonly ipc: AiStroIpcBridge | null;
  readonly projectId: string;
  readonly busy: boolean;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onUnlisted: (projectId: string) => void;
}

type ExportResult = IpcInvokeMap['project:export']['response'];

function ProjectExportSection({ ipc, projectId, busy, onBusyChange, onUnlisted }: ExportProps) {
  const id = useId();
  const [destPath, setDestPath] = useState('');
  const [unlist, setUnlist] = useState(false);
  const [progress, setProgress] = useState<ProjectTransferProgress | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const blockReason = exportStartBlockReason(destPath);
  const done = result?.ok === true && result.unlisted === true;

  useEffect(() => {
    if (ipc === null) return;
    return ipc.on('project:transfer-progress', (next) => {
      if (next.op === 'export') setProgress(next);
    });
  }, [ipc]);

  const pickDest = async () => {
    if (ipc === null) return;
    try {
      const r = await ipc.invoke('project:export-pick-dest', { projectId });
      if (!r.canceled && r.filePath) {
        setDestPath(r.filePath);
        setResult(null);
        setProgress(null);
      }
    } catch (e) {
      setResult({ ok: false, error: errorText(e) });
    }
  };

  const runExport = async () => {
    if (ipc === null || busy || blockReason !== null) return;
    setResult(null);
    setProgress(null);
    onBusyChange(true);
    let next: ExportResult;
    try {
      next = await ipc.invoke('project:export', { projectId, destPath, unlistAfterExport: unlist });
    } catch (e) {
      next = { ok: false, error: errorText(e) };
    }
    onBusyChange(false);
    setResult(next);
    if (next.ok && next.unlisted === true) onUnlisted(projectId);
  };

  return (
    <div className="stack">
      <p className="small secondary">
        프로젝트 폴더 전체(<span className="mono">.git</span> · <span className="mono">_ai_hub</span> · 소스 · 의존성 · 빌드 · 환경파일)와 부서 구성 · 전체 대화 · 첨부 · 활동 기록을 압축 파일 하나로 내보냅니다.
      </p>
      <div className="alert alert-warn">
        <span className="alert-badge">주의</span>
        <span>
          <span className="mono">.env</span> 같은 환경파일의 비밀 값도 그대로 담기며 압축 파일은 암호화되지 않습니다. 안전한 곳에 보관하세요.
        </span>
      </div>
      <div className="row">
        <button type="button" className="btn" disabled={ipc === null || busy || done} onClick={() => void pickDest()}>
          저장 위치 선택
        </button>
        <span className="mono small selectable transfer-path">{destPath || '아직 선택하지 않았습니다.'}</span>
      </div>
      <fieldset className="transfer-options" disabled={busy || done}>
        <legend className="label">내보낸 뒤 동작</legend>
        <label className="toggle-row">
          <span>
            복사 (목록 유지)
            <small>이 프로젝트를 계속 사용합니다.</small>
          </span>
          <input type="radio" name={`${id}-after`} checked={!unlist} onChange={() => setUnlist(false)} />
        </label>
        <label className="toggle-row">
          <span>
            이식 (내보내기 후 목록에서 숨기기)
            <small>원본 폴더는 디스크에 안전 보존됩니다.</small>
          </span>
          <input type="radio" name={`${id}-after`} checked={unlist} onChange={() => setUnlist(true)} />
        </label>
      </fieldset>
      <button type="button" className="btn btn-accent" disabled={ipc === null || busy || done || blockReason !== null} onClick={() => void runExport()}>
        {busy ? '내보내는 중…' : '압축 파일로 내보내기'}
      </button>
      {ipc === null && <span className="small muted">데모 모드에서는 내보낼 수 없습니다.</span>}
      {progress !== null && (
        <div className="stack" role="status">
          <div className="row-between">
            <strong>{transferPhaseLabel(progress.phase)}</strong>
            <span className="mono">{progress.percent}%</span>
          </div>
          <div className="track" role="progressbar" aria-label="내보내기 진행률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
            <span className={`fill-progress ${pctClass(progress.percent)}`} />
          </div>
          <span className="small muted">{progress.detail}</span>
        </div>
      )}
      {result !== null && !result.ok && (
        <div className="alert alert-err" role="alert">
          <span className="alert-badge">오류</span>
          <span className="selectable transfer-path">
            {result.filePath ? `파일은 저장했습니다(${result.filePath}). ` : ''}
            {result.error ?? '사유 미상'}
          </span>
        </div>
      )}
      {result?.ok === true && (
        <div className="alert alert-ok" role="status">
          <span className="alert-badge">완료</span>
          <span className="selectable transfer-path">
            저장 경로 {result.filePath} · 크기 {formatTransferBytes(result.sizeBytes)} · {result.unlisted ? '목록에서 숨겼습니다(원본 폴더 보존).' : '목록에 그대로 있습니다.'}
          </span>
        </div>
      )}
    </div>
  );
}

export function ProjectManageModal({ project, initialTab, globalPlans, onOpenGlobalSettings, onClose, onUpdated, onDeleted, onUnlisted, dynamicModelsByCli, slotUse, retirementEligibility, onRetireRole }: Props) {
  const ipc = useIpc();
  // TASK-679: 내보내기(파일 저장 위치 선택)는 메인 PC 전용.
  const isRemote = useIsRemoteIpc();
  const id = useId();
  const [tab, setTab] = useState<ProjectManageModalTab>(initialTab);
  const [status, setStatus] = useState<{ readonly tone: 'ok' | 'err'; readonly text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // 이식 후에는 등록이 없는 프로젝트이므로 다른 탭을 잠근다.
  const [unlisted, setUnlisted] = useState(false);

  // 규칙
  const [ruleTab, setRuleTab] = useState<RuleTab>('common');
  const [common, setCommon] = useState('');
  const [files, setFiles] = useState<Readonly<Record<ProjectRuleFileName, string | null>> | null>(null);
  const [missingFiles, setMissingFiles] = useState<ReadonlySet<string>>(() => new Set());
  const [unreadableFiles, setUnreadableFiles] = useState<ReadonlySet<string>>(() => new Set());
  const [draft, setDraft] = useState('');

  // 요금제(읽기 전용 — 전역 설정이 단일 원천)
  const eff = effectivePlans(project, globalPlans);

  // 삭제
  const [mode, setMode] = useState<ProjectDeleteMode>(DEFAULT_DELETE_MODE);
  const [typed, setTyped] = useState('');

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const applyRulesRead = (r: IpcInvokeMap['project:rules-read']['response'] & { readonly missing?: readonly string[]; readonly unreadable?: readonly string[] }) => {
    setCommon(r.commonRules);
    setFiles(r.files);
    setMissingFiles(new Set(Array.isArray(r.missing) ? r.missing : []));
    setUnreadableFiles(new Set(Array.isArray(r.unreadable) ? r.unreadable : []));
  };

  useEffect(() => {
    let alive = true;
    if (ipc === null) {
      setCommon(DEMO_RULES.commonRules);
      setFiles(DEMO_RULES.files);
      setMissingFiles(new Set());
      setUnreadableFiles(new Set());
      return;
    }
    ipc
      .invoke('project:rules-read', { projectId: project.id })
      .then((r) => {
        if (!alive) return;
        if (!r.ok) setStatus({ tone: 'err', text: `규칙을 읽지 못했습니다: ${r.error ?? '사유 미상'}` });
        applyRulesRead(r);
      })
      .catch((e: unknown) => alive && setStatus({ tone: 'err', text: `규칙을 읽지 못했습니다: ${errorText(e)}` }));
    return () => {
      alive = false;
    };
  }, [ipc, project.id]);

  useEffect(() => {
    if (ruleTab !== 'common') setDraft(files?.[ruleTab] ?? '');
  }, [ruleTab, files]);

  const run = async (fn: () => Promise<string | null>, okText: string) => {
    setBusy(true);
    setStatus(null);
    try {
      const err = await fn();
      setStatus(err === null ? { tone: 'ok', text: okText } : { tone: 'err', text: err });
    } catch (e) {
      setStatus({ tone: 'err', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const saveCommon = async () => {
    setBusy(true);
    setStatus(null);
    try {
      if (ipc === null) {
        setStatus({ tone: 'ok', text: `공통 규칙을 ${RULE_FILES.length}개 지침 파일에 반영했습니다.` });
        return;
      }
      const r = await ipc.invoke('project:rules-write', commonRulesRequest(project.id, common));
      if (!r.ok) {
        setStatus({ tone: 'err', text: r.error ?? '저장 거부' });
        return;
      }
      const savedCount = r.updatedFiles.length;
      const savedSummary = savedCount > 0
        ? `공통 규칙을 ${savedCount}개 지침 파일에 반영했습니다. (${r.updatedFiles.join(', ')})`
        : '공통 규칙 저장이 완료되었지만 반영된 지침 파일이 없습니다.';
      const fresh = await ipc.invoke('project:rules-read', { projectId: project.id });
      if (fresh.ok) {
        applyRulesRead(fresh);
        setStatus({ tone: 'ok', text: savedSummary });
        return;
      }
      setFiles(null);
      setStatus({ tone: 'err', text: `공통 규칙은 저장했지만 파일을 다시 읽지 못했습니다(파일별 편집 잠금): ${fresh.error ?? '사유 미상'}` });
    } catch (e) {
      setStatus({ tone: 'err', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const saveSingle = (fileName: ProjectRuleFileName) =>
    run(async () => {
      if (unreadableFiles.has(fileName)) {
        return `${fileName} 파일은 읽을 수 없는 상태라 저장할 수 없습니다. 원본 파일을 확인한 뒤 다시 열어 주세요.`;
      }
      if (ipc === null) {
        setFiles((prev) => (prev ? { ...prev, [fileName]: draft } : prev));
        return null;
      }
      const r = await ipc.invoke('project:rules-write', singleRuleRequest(project.id, fileName, draft));
      if (r.ok) {
        setFiles((prev) => (prev ? { ...prev, [fileName]: draft } : prev));
        setMissingFiles((prev) => {
          if (!prev.has(fileName)) return prev;
          const next = new Set(prev);
          next.delete(fileName);
          return next;
        });
      }
      return r.ok ? null : (r.error ?? '저장 거부');
    }, `파일 저장 완료 (${fileName})`);

  const remove = () =>
    run(async () => {
      const req = buildDeleteRequest(project, mode, typed);
      if (req === null) return '프로젝트 이름이 정확히 일치해야 합니다.';
      if (ipc === null) {
        onDeleted(project.id);
        return null;
      }
      const r = await ipc.invoke('project:delete', req);
      if (r.ok) onDeleted(project.id);
      return r.ok ? null : (r.error ?? '삭제 거부');
    }, mode === 'trash' ? '프로젝트 폴더를 휴지통으로 옮겼습니다.' : '목록에서 제거했습니다.');

  const summary = sessionSummary(project.roles);

  return (
    <div className="setup-backdrop" role="presentation">
      <div className="panel manage-modal" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}>
        <div className="panel-head">
          <strong id={`${id}-title`}>프로젝트 설정·관리 · {project.name}</strong>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onClose}>
            닫기
          </button>
        </div>
        <div className="tabbar" role="tablist" aria-label="관리 탭">
          {MODAL_TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} disabled={(busy || unlisted) && tab !== t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="panel-body">
          {status && (
            <div className={`alert ${status.tone === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
              <span>{status.text}</span>
            </div>
          )}

          {tab === 'overview' && (
            <table className="table">
              <tbody>
                <tr>
                  <td>폴더</td>
                  <td className="mono small">{project.dirPath}</td>
                </tr>
                <tr>
                  <td>키트 · 조직</td>
                  <td>
                    {project.kitVersion} · {project.orgPreset}
                  </td>
                </tr>
                <tr>
                  <td>세션</td>
                  <td>
                    Head {summary.head} · Body {summary.body} (Claude {summary.byCli.claude} · Codex {summary.byCli.codex} · Gemini {summary.byCli.agy} · Copilot {summary.byCli.copilot} · DeepSeek {summary.byCli.deepseek} · Grok {summary.byCli.grok})
                  </td>
                </tr>
                <tr>
                  <td>허브 · Git</td>
                  <td>
                    {project.hasHub ? '_ai_hub 있음' : '_ai_hub 없음'} · {project.hasGit ? 'Git 저장소' : 'Git 없음'}
                  </td>
                </tr>
                <tr>
                  <td>요금제</td>
                  <td>전역 설정 통합 적용</td>
                </tr>
              </tbody>
            </table>
          )}

          {tab === 'org' && (
            <OrgTab
              project={project}
              plans={eff.plans}
              dynamicModelsByCli={dynamicModelsByCli}
              slotUse={slotUse}
              saving={busy}
              run={run}
              onUpdated={onUpdated}
              retirementEligibility={retirementEligibility}
              onRetireRole={onRetireRole}
            />
          )}

          {tab === 'rules' && (
            <>
              <div className="seg" role="tablist" aria-label="규칙 파일">
                <button type="button" role="tab" aria-selected={ruleTab === 'common'} className={ruleTab === 'common' ? 'active' : ''} onClick={() => setRuleTab('common')}>
                  공통 규칙
                </button>
                {RULE_FILES.map((f) => (
                  <button key={f} type="button" role="tab" aria-selected={ruleTab === f} className={ruleTab === f ? 'active' : ''} onClick={() => setRuleTab(f)}>
                    {f}
                  </button>
                ))}
              </div>
              {ruleTab === 'common' ? (
                <>
                  {unreadableFiles.size > 0 && (
                    <div className="alert alert-warn" role="alert">
                      <span className="alert-badge">주의</span>
                      <span>읽을 수 없는 규칙 파일({Array.from(unreadableFiles).join(', ')})은 덮어쓰지 않고 건너뜁니다.</span>
                    </div>
                  )}
                  <label className="label" htmlFor={`${id}-common`}>
                    지침 파일(START · GEMINI · CLAUDE · GPT · DEEPSEEK · GROK 등)에 함께 넣을 공통 규칙
                  </label>
                  <textarea id={`${id}-common`} className="textarea rule-editor" value={common} disabled={files === null} onChange={(e) => setCommon(e.target.value)} />
                  <button type="button" className="btn btn-accent" disabled={busy || files === null} onClick={() => void saveCommon()}>
                    공통 규칙 저장
                  </button>
                </>
              ) : (() => {
                const isUnreadable = unreadableFiles.has(ruleTab);
                const isMissing = !isUnreadable && (missingFiles.has(ruleTab) || files?.[ruleTab] === null);
                return (
                  <>
                    {isUnreadable && (
                      <div className="alert alert-err" role="alert">
                        <span className="alert-badge">읽기 불가</span>
                        <span>{ruleTab} 파일을 읽지 못했습니다(인코딩 손상 또는 파일 잠금). 기존 내용이 덮어써지지 않도록 편집을 잠갔습니다.</span>
                      </div>
                    )}
                    <label className="label" htmlFor={`${id}-file`}>
                      {ruleTab}{' '}
                      {isUnreadable
                        ? '(읽기 불가 — 편집 잠금)'
                        : isMissing
                          ? '(파일 없음 — 저장하면 새로 만듭니다)'
                          : ''}
                    </label>
                    <textarea id={`${id}-file`} className="textarea rule-editor" value={draft} disabled={files === null || isUnreadable} onChange={(e) => setDraft(e.target.value)} />
                    <button type="button" className="btn btn-accent" disabled={busy || files === null || isUnreadable} onClick={() => void saveSingle(ruleTab)}>
                      {ruleTab} 저장
                    </button>
                  </>
                );
              })()}
            </>
          )}

          {tab === 'plans' && (
            <>
              {/* TASK-147(DEC-217): 요금제 정본은 전역 설정 1곳 — 여기서는 읽기 전용 요약만 보이고 변경은 전역 설정으로 안내한다. */}
              <p className="small muted">AI 구독·API 요금제는 앱 전역 설정 1곳에서 통합 관리하며 모든 프로젝트에 동일하게 적용됩니다.</p>
              <table className="table plans-summary" aria-label="현재 적용 중인 요금제">
                <tbody>
                  {AI_KEYS.map((ai: AiKey) => (
                    <tr key={ai}>
                      <td>{PLAN_CATALOG[ai].label}</td>
                      <td>{planLabel(ai, planIdOf(ai, eff.plans))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button type="button" className="btn btn-accent" disabled={busy} onClick={() => onOpenGlobalSettings?.()}>
                전역 설정에서 변경 ↗
              </button>
            </>
          )}

          {tab === 'export' && isRemote && (
            <p className="small muted" role="status">프로젝트 내보내기는 메인 PC에서만 할 수 있습니다.</p>
          )}
          {tab === 'export' && !isRemote && (
            <ProjectExportSection
              ipc={ipc}
              projectId={project.id}
              busy={busy}
              onBusyChange={setBusy}
              onUnlisted={(projectId) => {
                setUnlisted(true);
                onUnlisted?.(projectId);
              }}
            />
          )}

          {tab === 'danger' && (
            <div className="danger-zone">
              <strong>프로젝트 삭제</strong>
              {DELETE_MODES.map((m) => (
                <label className="toggle-row" key={m.id}>
                  <span>
                    {m.label}
                    <small>{m.desc}</small>
                  </span>
                  <input type="radio" name={`${id}-mode`} checked={mode === m.id} onChange={() => setMode(m.id)} />
                </label>
              ))}
              <label className="label" htmlFor={`${id}-confirm`}>
                <span>
                  확인하려면 다음 프로젝트 이름을 그대로 입력하세요. <code>{project.name}</code>
                </span>
              </label>
              <input id={`${id}-confirm`} className="input" value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} />
              <button type="button" className="btn btn-danger" disabled={busy || !canConfirmDelete(project.name, typed)} onClick={() => void remove()}>
                {mode === 'trash' ? '휴지통으로 폴더 이동' : '목록에서만 제거'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
