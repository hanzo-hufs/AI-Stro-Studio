/** 조직 사이드바 [+]에서 여는 부서 추가 대화상자(DEC-45). 저장은 [부서 추가] 클릭에서만 보낸다. */

import { useEffect, useId, useState } from 'react';
import type { PersonalPlansConfig, ProjectSummary } from '../../../../contracts/ipc-channels';
import { useIpc } from '../../data/bridge';
import { saveRoles } from '../../data/roles';
import { addRole, defaultDraft, type RoleModelsByCli } from '../../logic/roles';
import { RoleFields } from './RoleFields';

interface Props {
  readonly dynamicModelsByCli?: RoleModelsByCli | undefined;
  readonly project: ProjectSummary;
  readonly plans: PersonalPlansConfig;
  readonly onClose: () => void;
  readonly onUpdated: (p: ProjectSummary) => void;
}

export function AddRoleModal({ project, plans, dynamicModelsByCli, onClose, onUpdated }: Props) {
  const ipc = useIpc();
  const id = useId();
  const [draft, setDraft] = useState(() => defaultDraft(plans, dynamicModelsByCli));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const submit = async () => {
    const next = addRole(project.roles, draft, plans, dynamicModelsByCli);
    if (!next.ok) {
      setError(next.error);
      return;
    }
    setBusy(true);
    const r = await saveRoles(ipc, project, next.roles);
    setBusy(false);
    if (!r.ok || !r.project) {
      setError(r.error ?? '저장 거부');
      return;
    }
    onUpdated(r.project);
    onClose();
  };

  return (
    <div className="setup-backdrop" role="presentation">
      <div className="panel role-modal" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}>
        <div className="panel-head">
          <strong id={`${id}-title`}>부서 추가 · {project.name}</strong>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onClose}>
            닫기
          </button>
        </div>
        <div className="panel-body">
          {error && (
            <div className="alert alert-err" role="alert">
              <span>{error}</span>
            </div>
          )}
          <RoleFields dynamicModelsByCli={dynamicModelsByCli} draft={draft} plans={plans} disabled={busy} onChange={setDraft} />
          <button type="button" className="btn btn-accent" disabled={busy} onClick={() => void submit()}>
            부서 추가
          </button>
        </div>
      </div>
    </div>
  );
}
