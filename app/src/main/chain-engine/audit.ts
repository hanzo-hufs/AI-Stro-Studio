import type { GateChoice } from '../../../contracts/ipc-channels';
import type { KnownGateId } from './policy';

export interface AuditRecord {
  readonly at: string;
  readonly gateId: string | null;
  readonly ruleId: KnownGateId | 'A-1' | 'A-2' | 'A-3';
  readonly choice: GateChoice | 'open' | 'notify' | 'dry-run' | 'reject';
  readonly taskId: string;
  readonly planRev: number;
}

export type AuditSink = (record: AuditRecord) => void;

export function writeAudit(sink: AuditSink | undefined, input: AuditRecord): void {
  const { at, gateId, ruleId, choice, taskId, planRev } = input;
  sink?.({ at, gateId, ruleId, choice, taskId, planRev });
}
