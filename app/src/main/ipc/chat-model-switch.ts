import { randomUUID } from 'node:crypto';
import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import type { ModelSwitchStatePayload } from '../../../contracts/ipc-channels';
import type { ModelChangeApproval } from '../../../contracts/protocol-engine';
import { normalizeSelection } from './model-ids';

interface Context {
  readonly cli: CliId;
  readonly selection: ModelSelection | null;
  readonly state: string;
}

const DEFAULT_SELECTION = { model: '', effort: null };
const sameSelection = (a: ModelSelection, b: ModelSelection) => a.model === b.model && a.effort === b.effort;

export function createChatModelSwitch(deps: {
  context: (sessionId: string) => Context | null;
  isHighCostUpgrade: (cli: CliId, from: ModelSelection, to: ModelSelection) => boolean;
  setModel: (sessionId: string, to: ModelSelection, approval: ModelChangeApproval) => Promise<boolean>;
  push: (payload: ModelSwitchStatePayload) => void;
}) {
  const pending = new Map<string, ModelSwitchStatePayload>();
  async function apply(entry: ModelSwitchStatePayload, approval: ModelChangeApproval): Promise<void> {
    const context = deps.context(entry.sessionId);
    if (context?.state !== 'IDLE_PROMPT' || !sameSelection(context.selection ?? DEFAULT_SELECTION, entry.from)) {
      deps.push({ ...entry, status: 'failed', detail: '모델 선택 시점의 세션 상태가 바뀌었습니다.' });
      return;
    }
    const changed = await deps.setModel(entry.sessionId, entry.to, approval).catch(() => false);
    deps.push({ ...entry, status: changed ? 'resumed' : 'failed', detail: changed ? null : '모델을 전환하지 못했습니다.' });
  }

  return {
    async request(sessionId: string, selection: ModelSelection) {
      const context = deps.context(sessionId);
      if (context === null) throw new Error('채팅 세션을 찾을 수 없습니다.');
      const to = normalizeSelection(context.cli, selection);
      if (to === null) throw new Error('전환할 모델을 지정하세요.');
      const from = context.selection ?? DEFAULT_SELECTION;
      const highCostUpgrade = deps.isHighCostUpgrade(context.cli, from, to);
      const switchId = randomUUID();
      const entry = { switchId, sessionId, from, to, highCostUpgrade, detail: null, status: 'requested' } as const;
      for (const [id, item] of pending) if (item.sessionId === sessionId) pending.delete(id);
      if (context.state !== 'IDLE_PROMPT') {
        deps.push({ ...entry, status: 'failed', detail: '대화가 유휴 상태일 때 모델을 전환할 수 있습니다.' });
      } else {
        // DEC-452: ModelSwitcher 사용자 클릭은 유휴면 초고비용이어도 2차 승인 없이 즉시 전환한다.
        await apply(entry, highCostUpgrade ? 'user-click' : 'not-high-cost');
      }
      return { switchId, highCostUpgrade };
    },
    async decide(switchId: string, approve: boolean): Promise<boolean> {
      const entry = pending.get(switchId);
      if (entry === undefined) return false;
      pending.delete(switchId);
      if (approve) await apply(entry, 'user-click');
      else deps.push({ ...entry, status: 'rejected' });
      return true;
    },
  };
}
