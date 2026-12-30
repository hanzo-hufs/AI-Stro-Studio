/**
 * 프로젝트 관리 팝업의 '조직·부서' 탭(DEC-45 · TASK-179 DEC-107 · DEC-260): Body 부서 추가 · 모델 변경 · 삭제 ·
 * 담당 범위(scope)·팀 그룹(group) 표시 + Body 부서 다중 선택 일괄 AI/모델 교체.
 * Head 1명은 고정이며 삭제할 수 없다. 저장·삭제는 버튼 클릭에서만 보낸다.
 */

import { useState } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { AiStroIpcBridge, PersonalPlansConfig, ProjectRoleSpec, ProjectSummary } from '../../../../contracts/ipc-channels';
import { CLI_LABEL, useIpc } from '../../data/bridge';
import { saveRoles } from '../../data/roles';
import {
  addRole,
  batchUpdateRoles,
  cliChoices,
  defaultDraft,
  effortChoices,
  modelChoices,
  updateRole,
  type RoleModelsByCli,
  type RoleDraft,
  type RolesResult,
  type SlotUse,
} from '../../logic/roles';
import type { CanRetireRoleResult } from '../../logic/role-retire';
import { formatRendererModelDisplayName } from '../../logic/dynamic-models';
import { isHighCostSelection } from '../../logic/wizard';
import { RoleFields } from './RoleFields';

interface Props {
  readonly dynamicModelsByCli?: RoleModelsByCli | undefined;
  readonly project: ProjectSummary;
  readonly plans: PersonalPlansConfig;
  /** 자리별 세션 사용 상태. 열려 있지 않은 프로젝트면 null. */
  readonly slotUse: SlotUse | null;
  readonly saving: boolean;
  readonly run: (fn: () => Promise<string | null>, okText: string) => Promise<void>;
  readonly onUpdated: (p: ProjectSummary) => void;
  readonly retirementEligibility?: Readonly<Record<string, CanRetireRoleResult>>;
  readonly onRetireRole?: (key: string) => void;
  /** 원격(태블릿) 브리지. 생략하면 PC preload 브리지를 쓴다. */
  readonly ipc?: AiStroIpcBridge | null;
}

export function OrgTab({ project, plans, dynamicModelsByCli, slotUse, saving, run, onUpdated, retirementEligibility = {}, onRetireRole, ipc }: Props) {
  const contextIpc = useIpc();
  const [editing, setEditing] = useState<{ readonly index: number; readonly draft: RoleDraft } | null>(null);
  const [adding, setAdding] = useState<RoleDraft>(() => defaultDraft(plans, dynamicModelsByCli));
  // TASK-179(DEC-260): 다중 선택된 Body 부서 자리(순번)와 일괄 변경 대상 AI/모델/추론 수준.
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set<number>());
  const [batchCli, setBatchCli] = useState<CliId>(() => cliChoices(plans).find((c) => c.enabled)?.cli ?? 'claude');
  const [selectedBatchModel, setBatchModel] = useState<string | null>(null);
  const batchModels = modelChoices(batchCli, plans, undefined, dynamicModelsByCli);
  const batchModel = selectedBatchModel ?? batchModels[0] ?? '';
  const batchModelAvailable = batchModels.includes(batchModel);
  const [batchEffort, setBatchEffort] = useState<string>(() => effortChoices(cliChoices(plans).find((c) => c.enabled)?.cli ?? 'claude')[0] ?? '');

  const apply = (result: RolesResult, okText: string, after: () => void) =>
    run(async () => {
      if (!result.ok) return result.error;
      const r = await saveRoles(ipc === undefined ? contextIpc : ipc, project, result.roles);
      if (!r.ok || !r.project) return r.error ?? '저장 거부';
      onUpdated(r.project);
      after();
      return null;
    }, okText);

  const describe = (r: ProjectRoleSpec) => `${CLI_LABEL[r.cli]} · ${r.model} + ${r.effort}`;
  const savedText = (role: ProjectRoleSpec, index: number) =>
    slotUse?.live.includes(index) ? `${role.dept} 부서를 저장했습니다. 켜져 있는 세션은 종료한 뒤 다시 시작해야 새 모델이 적용됩니다.` : `${role.dept} 부서를 저장했습니다.`;

  // Body 자리만 선택 대상(Head는 변경 불가). 이미 없는 자리는 정리한다.
  const bodyIndices = project.roles.flatMap((role, index) => (role.rank === 'Body' ? [index] : []));
  const selectedBody = bodyIndices.filter((index) => selected.has(index));

  const toggleSelect = (index: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const changeBatchCli = (cli: CliId) => {
    setBatchCli(cli);
    const efforts = effortChoices(cli);
    setBatchModel(null);
    setBatchEffort(efforts.includes('medium') ? 'medium' : (efforts[0] ?? ''));
  };

  const runBatch = () => {
    const result = batchUpdateRoles(project.roles, selectedBody, { cli: batchCli, model: batchModel, effort: batchEffort }, plans, slotUse, dynamicModelsByCli);
    return apply(result, `${selectedBody.length}개 부서의 모델을 일괄 변경했습니다.`, () => setSelected(new Set<number>()));
  };

  return (
    <>
      {selectedBody.length > 0 && (
        <div className="card org-batch-bar" role="region" aria-label="선택한 부서 모델 일괄 변경">
          <div className="ins-head">
            <span>선택 {selectedBody.length}개 부서 AI · 모델 일괄 변경</span>
            <span className="pill tone-accent">{selectedBody.length}개 선택</span>
          </div>
          <div className="org-batch-fields">
            <label className="label" htmlFor="org-batch-cli">AI</label>
            <select id="org-batch-cli" className="select" value={batchCli} disabled={saving} onChange={(e) => changeBatchCli(e.target.value as CliId)}>
              {cliChoices(plans).map((c) => (
                <option key={c.cli} value={c.cli} disabled={!c.enabled}>
                  {c.label}{c.enabled ? '' : ' (요금제 비활성)'}
                </option>
              ))}
            </select>
            <label className="label" htmlFor="org-batch-model">모델</label>
            <select id="org-batch-model" className="select" value={batchModel} disabled={saving} onChange={(e) => setBatchModel(e.target.value)}>
              {!batchModelAvailable && <option value={batchModel} disabled>사용 가능한 모델을 선택해 주세요</option>}
              {batchModels.map((m) => (
                <option key={m} value={m}>{formatRendererModelDisplayName(m)}</option>
              ))}
            </select>
            <label className="label" htmlFor="org-batch-effort">추론 수준</label>
            <select id="org-batch-effort" className="select" value={batchEffort} disabled={saving} onChange={(e) => setBatchEffort(e.target.value)}>
              {effortChoices(batchCli).map((x) => (
                <option key={x} value={x}>{x}</option>
              ))}
            </select>
          </div>
          {isHighCostSelection(batchCli, batchModel, batchEffort) && (
            <p className="small muted">G-19 초고비용 조합입니다. 세션을 시작할 때 동의를 한 번 더 받습니다.</p>
          )}
          <div className="row">
            <button type="button" className="btn btn-accent btn-sm" disabled={saving || !batchModelAvailable} onClick={() => void runBatch()}>
              선택 {selectedBody.length}개 부서 모델 일괄 변경
            </button>
            <button type="button" className="btn btn-sm" disabled={saving} onClick={() => setSelected(new Set<number>())}>
              선택 해제
            </button>
          </div>
        </div>
      )}
      <div className="ins-list">
        {project.roles.map((role, index) => {
          const retirement = retirementEligibility[`role-${index}`];
          return (
          <div className="card" key={`${role.rank}-${role.dept}`}>
            <div className="ins-row">
              <span className="org-role-title">
                {role.rank === 'Body' && (
                  <input
                    type="checkbox"
                    className="check org-select-check"
                    aria-label={`${role.dept} 일괄 변경 선택`}
                    checked={selected.has(index)}
                    onChange={() => toggleSelect(index)}
                  />
                )}
                <strong>{role.dept}</strong> <span className="pill tone-muted">{role.rank}</span>
                {role.group && role.group.trim() !== '' && (
                  <span className="pill tone-accent org-group-badge" title="팀 그룹">그룹 · {role.group}</span>
                )}
              </span>
              <span className="small muted">{describe(role)}</span>
            </div>
            {role.scope && role.scope.trim() !== '' && (
              <p className="small secondary org-scope-line">담당 범위: {role.scope}</p>
            )}
            {role.rank === 'Head' ? (
              <p className="small muted">Head는 삭제할 수 없습니다. 모델은 Head 대화창 입력칸 아래에서 바꿉니다.</p>
            ) : editing?.index === index ? (
              <>
                <RoleFields
                  dynamicModelsByCli={dynamicModelsByCli}
                  draft={editing.draft}
                  plans={plans}
                  currentModel={editing.draft.cli === role.cli ? role.model : undefined}
                  nameLocked={false}
                  disabled={saving}
                  onChange={(draft) => setEditing({ index, draft })}
                />
                {role.rank === 'Body' && editing.draft.cli === role.cli ? (
                  <p className="small muted">
                    이름을 바꿔도 이 부서의 세션·대화 기록은 그대로 유지됩니다. 지시서의 담당 부서는 이 이름과 정확히 같아야 배정됩니다.
                  </p>
                ) : role.rank === 'Body' ? (
                  <p className="small muted">
                    AI를 바꾸면 이 부서의 대화 기록이 이어지지 않습니다. 지시서의 담당 부서는 이 이름과 정확히 같아야 배정됩니다.
                  </p>
                ) : null}
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-accent btn-sm"
                    disabled={saving}
                    onClick={() => void apply(updateRole(project.roles, index, editing.draft, plans, slotUse, dynamicModelsByCli), savedText(role, index), () => setEditing(null))}
                  >
                    저장
                  </button>
                  <button type="button" className="btn btn-sm" disabled={saving} onClick={() => setEditing(null)}>
                    취소
                  </button>
                </div>
              </>
            ) : (
              <div className="row">
                <button type="button" className="btn btn-sm" disabled={saving} onClick={() => setEditing({ index, draft: { ...role } })}>
                  부서 편집
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={saving || !retirement?.ok || !onRetireRole}
                  title={retirement?.ok ? '해체 보고서를 작성하고 Head 승인을 요청합니다' : retirement && !retirement.ok ? retirement.reason : '현재 프로젝트의 해체 상태를 확인할 수 없습니다.'}
                  onClick={() => onRetireRole?.(`role-${index}`)}
                >
                  🗑 부서 해체…
                </button>
              </div>
            )}
            {role.rank === 'Body' && retirement && !retirement.ok && (
              <p className="small muted">{retirement.reason}</p>
            )}
          </div>
          );
        })}
      </div>
      <div className="card">
        <div className="ins-head">
          <span>부서 추가</span>
        </div>
        <RoleFields dynamicModelsByCli={dynamicModelsByCli} draft={adding} plans={plans} disabled={saving} onChange={setAdding} />
        <button
          type="button"
          className="btn btn-accent btn-sm"
          disabled={saving || adding.dept.trim() === ''}
          onClick={() => void apply(addRole(project.roles, adding, plans, dynamicModelsByCli), '부서를 추가했습니다.', () => setAdding(defaultDraft(plans, dynamicModelsByCli)))}
        >
          부서 추가
        </button>
      </div>
    </>
  );
}
