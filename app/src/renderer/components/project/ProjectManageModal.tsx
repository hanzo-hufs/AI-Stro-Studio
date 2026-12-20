/**
 * 프로젝트 우클릭 관리 팝업(DEC-41 · DEC-45) 5탭: 개요 요약 · 조직·부서 · 전역 규칙 · 요금제/모델 정책 · 위험 구역.
 * - 조직·부서: Body 추가·모델 변경·삭제(OrgTab, project:roles-update).
 * - 전역 규칙: 공통 필드 → project:rules-write(mode 'common'), 파일별 탭(START/GEMINI/CLAUDE/GPT.md) → mode 'single'.
 * - 요금제: 읽기 전용 요약 + `전역 설정에서 변경 ↗` 바로가기(TASK-147 · DEC-217: 전역 설정 1곳이 단일 원천, 프로젝트별 편집 없음).
 * - 위험 구역: 2중 삭제 — 기본 '목록에서만 제거', 프로젝트 이름을 정확히 입력해야 버튼이 켜진다(project:delete).
 * 모든 쓰기는 사용자의 버튼 클릭에서만 보낸다.
 */

import { useEffect, useId, useState } from 'react';
import type { PersonalPlansConfig, ProjectDeleteMode, ProjectRuleFileName, ProjectSummary } from '../../../../contracts/ipc-channels';
import { errorText, getIpc } from '../../data/bridge';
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
import { planLabel } from '../../logic/quota';
import { AI_KEYS, PLAN_CATALOG, planIdOf, type AiKey } from '../../logic/wizard';
import type { SlotUse } from '../../logic/roles';
import { OrgTab } from './OrgTab';
import type { CanRetireRoleResult } from '../../logic/role-retire';

interface Props {
  /** 이 프로젝트의 자리별 세션 사용 상태(부서 삭제·AI 변경 차단용). 열려 있지 않은 프로젝트면 null. */
  readonly slotUse: SlotUse | null;
  readonly project: ProjectSummary;
  readonly initialTab: ProjectManageTabId;
  readonly globalPlans: PersonalPlansConfig;
  /** `요금제/모델 정책` 탭의 `전역 설정에서 변경 ↗` — 모달을 닫고 전역 설정 화면으로 간다. */
  readonly onOpenGlobalSettings?: () => void;
  readonly onClose: () => void;
  readonly onUpdated: (p: ProjectSummary) => void;
  readonly onDeleted: (projectId: string) => void;
  readonly retirementEligibility?: Readonly<Record<string, CanRetireRoleResult>>;
  readonly onRetireRole?: (key: string) => void;
}

type RuleTab = 'common' | ProjectRuleFileName;

export function ProjectManageModal({ project, initialTab, globalPlans, onOpenGlobalSettings, onClose, onUpdated, onDeleted, slotUse, retirementEligibility, onRetireRole }: Props) {
  const ipc = getIpc();
  const id = useId();
  const [tab, setTab] = useState<ProjectManageTabId>(initialTab);
  const [status, setStatus] = useState<{ readonly tone: 'ok' | 'err'; readonly text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // 규칙
  const [ruleTab, setRuleTab] = useState<RuleTab>('common');
  const [common, setCommon] = useState('');
  const [files, setFiles] = useState<Readonly<Record<ProjectRuleFileName, string | null>> | null>(null);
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

  useEffect(() => {
    let alive = true;
    if (ipc === null) {
      setCommon(DEMO_RULES.commonRules);
      setFiles(DEMO_RULES.files);
      return;
    }
    ipc
      .invoke('project:rules-read', { projectId: project.id })
      .then((r) => {
        if (!alive) return;
        if (!r.ok) setStatus({ tone: 'err', text: `규칙을 읽지 못했습니다: ${r.error ?? '사유 미상'}` });
        setCommon(r.commonRules);
        setFiles(r.files);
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

  const saveCommon = () =>
    run(async () => {
      if (ipc === null) return null;
      const r = await ipc.invoke('project:rules-write', commonRulesRequest(project.id, common));
      if (!r.ok) return r.error ?? '저장 거부';
      // 4개 파일 내용이 바뀌었으므로 파일별 편집 초안이 옛 내용으로 덮어쓰지 않도록 다시 읽는다.
      const fresh = await ipc.invoke('project:rules-read', { projectId: project.id });
      if (fresh.ok) {
        setCommon(fresh.commonRules);
        setFiles(fresh.files);
        return null;
      }
      setFiles(null);
      return `공통 규칙은 저장했지만 파일을 다시 읽지 못했습니다(파일별 편집 잠금): ${fresh.error ?? '사유 미상'}`;
    }, '공통 규칙을 6개 지침 파일에 반영했습니다.');

  const saveSingle = (fileName: ProjectRuleFileName) =>
    run(async () => {
      if (ipc === null) {
        setFiles((prev) => (prev ? { ...prev, [fileName]: draft } : prev));
        return null;
      }
      const r = await ipc.invoke('project:rules-write', singleRuleRequest(project.id, fileName, draft));
      if (r.ok) setFiles((prev) => (prev ? { ...prev, [fileName]: draft } : prev));
      return r.ok ? null : (r.error ?? '저장 거부');
    }, `${fileName}을(를) 저장했습니다.`);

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
          {PROJECT_MANAGE_TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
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
                  <label className="label" htmlFor={`${id}-common`}>
                    6개 지침 파일(START · GEMINI · CLAUDE · GPT · DEEPSEEK · GROK)에 함께 넣을 공통 규칙
                  </label>
                  <textarea id={`${id}-common`} className="textarea rule-editor" value={common} disabled={files === null} onChange={(e) => setCommon(e.target.value)} />
                  <button type="button" className="btn btn-accent" disabled={busy || files === null} onClick={() => void saveCommon()}>
                    공통 규칙 저장
                  </button>
                </>
              ) : (
                <>
                  <label className="label" htmlFor={`${id}-file`}>
                    {ruleTab} {files?.[ruleTab] === null ? '(파일 없음 — 저장하면 새로 만듭니다)' : ''}
                  </label>
                  <textarea id={`${id}-file`} className="textarea rule-editor" value={draft} disabled={files === null} onChange={(e) => setDraft(e.target.value)} />
                  <button type="button" className="btn btn-accent" disabled={busy || files === null} onClick={() => void saveSingle(ruleTab)}>
                    {ruleTab} 저장
                  </button>
                </>
              )}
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
                  확인을 위해 프로젝트 이름 <code>{project.name}</code>을(를) 정확히 입력하세요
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
