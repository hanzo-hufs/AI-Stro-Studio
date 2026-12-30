/**
 * 부서 입력 4칸(이름 · AI · 모델 · 추론 수준) + 선택 입력 2칸(담당 범위 · 팀 그룹, TASK-179 DEC-107 · A1).
 * 요금제가 비활성인 AI는 고를 수 없다(DEC-45). 선택 입력은 비워 두어도 되며 기존 4칸 호환을 유지한다.
 * 호출부: AddRoleModal · OrgTab · RoleProposalCard.
 */

import { useId } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { PersonalPlansConfig } from '../../../../contracts/ipc-channels';
import { DEPT_MAX_LENGTH, GROUP_MAX_LENGTH, SCOPE_MAX_LENGTH, cliChoices, effortChoices, modelChoices, withCli, type RoleDraft, type RoleModelsByCli } from '../../logic/roles';
import { formatRendererModelDisplayName, splitModelEffortSuffix } from '../../logic/dynamic-models';
import { isHighCostSelection } from '../../logic/wizard';

interface Props {
  readonly dynamicModelsByCli?: RoleModelsByCli | undefined;
  readonly draft: RoleDraft;
  readonly plans: PersonalPlansConfig;
  readonly onChange: (next: RoleDraft) => void;
  /** 이미 쓰고 있는 모델(요금제 목록에 없어도 보여 준다). */
  readonly currentModel?: string;
  /** 기존 부서 수정에서 이름 입력을 잠글 용도. 기본값은 입력 가능하다. */
  readonly nameLocked?: boolean;
  readonly disabled?: boolean;
}

export function RoleFields({ draft, plans, onChange, currentModel, dynamicModelsByCli, nameLocked = false, disabled = false }: Props) {
  const id = useId();
  const visibleModel = currentModel ?? (dynamicModelsByCli === undefined ? undefined : draft.model);
  const models = modelChoices(draft.cli, plans, visibleModel, dynamicModelsByCli);
  return (
    <div className="role-fields">
      <label className="label" htmlFor={`${id}-dept`}>
        부서 이름
      </label>
      <input
        id={`${id}-dept`}
        className="input"
        value={draft.dept}
        maxLength={DEPT_MAX_LENGTH}
        autoComplete="off"
        readOnly={nameLocked}
        disabled={disabled}
        onChange={(e) => onChange({ ...draft, dept: e.target.value })}
      />
      <label className="label" htmlFor={`${id}-cli`}>
        AI
      </label>
      <select id={`${id}-cli`} className="select" value={draft.cli} disabled={disabled} onChange={(e) => onChange(withCli(draft, e.target.value as CliId, plans, dynamicModelsByCli))}>
        {cliChoices(plans).map((c) => (
          <option key={c.cli} value={c.cli} disabled={!c.enabled}>
            {c.label}
            {c.enabled ? '' : ' (요금제 비활성)'}
          </option>
        ))}
      </select>
      <label className="label" htmlFor={`${id}-model`}>
        모델
      </label>
      <select id={`${id}-model`} className="select" value={draft.cli === 'agy' ? splitModelEffortSuffix(draft.model).model : draft.model} disabled={disabled} onChange={(e) => onChange({ ...draft, model: e.target.value })}>
        {models.map((m) => (
          <option key={m} value={m}>
            {formatRendererModelDisplayName(m)}
          </option>
        ))}
      </select>
      <label className="label" htmlFor={`${id}-effort`}>
        추론 수준
      </label>
      <select id={`${id}-effort`} className="select" value={draft.effort} disabled={disabled} onChange={(e) => onChange({ ...draft, effort: e.target.value })}>
        {effortChoices(draft.cli).map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
      {isHighCostSelection(draft.cli, draft.model, draft.effort) && (
        <p className="small muted">G-19 초고비용 조합입니다. 세션을 시작할 때 동의를 한 번 더 받습니다.</p>
      )}
      {/* TASK-179(DEC-107 · A1): 선택 입력 — 담당 범위(scope) · 팀 그룹(group). 비워 두면 저장하지 않는다. */}
      <label className="label" htmlFor={`${id}-scope`}>
        담당 범위 (선택)
      </label>
      <input
        id={`${id}-scope`}
        className="input"
        value={draft.scope ?? ''}
        maxLength={SCOPE_MAX_LENGTH}
        autoComplete="off"
        placeholder="예: 메인·계약·승인 정책 (선택)"
        disabled={disabled}
        onChange={(e) => onChange({ ...draft, scope: e.target.value })}
      />
      <label className="label" htmlFor={`${id}-group`}>
        팀 그룹 (선택)
      </label>
      <input
        id={`${id}-group`}
        className="input"
        value={draft.group ?? ''}
        maxLength={GROUP_MAX_LENGTH}
        autoComplete="off"
        placeholder="예: 코어 개발 (선택)"
        disabled={disabled}
        onChange={(e) => onChange({ ...draft, group: e.target.value })}
      />
    </div>
  );
}
