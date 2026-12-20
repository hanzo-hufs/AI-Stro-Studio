import { describe, expect, it } from 'vitest';
import { approvalCenterCounts } from '../../../src/renderer/components/views/ApprovalCenterView';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import { emptyChatView, type ApprovalViewItem } from '../../../src/renderer/logic/chat-stream';
import { buildConfirmBoardItems, formatConfirmAge, isConfirmStale, sliceConfirmBoardItems } from '../../../src/renderer/logic/office-confirm-board';

const now = Date.parse('2026-12-17T12:00:00Z');
const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const role = { rank: 'Body', dept: 'Q\u202EA', cli: 'codex', model: 'm', effort: 'high' } as const;
const session: StudioSession = { key: 'qa', title: 'QA', sessionId: 's1', role };
function approval(id: string, minutes: number, outcome: ApprovalViewItem['outcome'] = null): ApprovalViewItem {
  return { kind: 'approval', id, approvalId: id, title: '파일\n확인', at: at(minutes), turnId: 'tools', approvalKind: null, detail: '', toolName: null, changes: [], allowed: [], gateRules: [], outcome };
}

const input: Parameters<typeof buildConfirmBoardItems>[0] = {
  sessions: [session],
  chats: { qa: { ...emptyChatView(), items: [
    approval('recent', 3), approval('older', 15), approval('decided', 50, 'deny'),
    { kind: 'assistant', id: 'choice', at: at(20), turnId: 'choice', streaming: false, markdown: '<!-- USER-CHOICE: {"title":"다음 단계","options":[{"id":"a","label":"A","value":"A"},{"id":"b","label":"B","value":"B"}]} -->' },
  ] } },
  gates: [{ gateId: 'g', ruleId: 'G-01', taskId: 'TASK-1', sessionId: 's1', evidence: [], proposedInput: null, dryRun: false }],
  switches: [
    { switchId: 'waiting', sessionId: 's1', from: { model: 'm', effort: null }, to: { model: 'm2', effort: null }, status: 'awaiting-approval', highCostUpgrade: true, detail: null },
    { switchId: 'finished', sessionId: 's1', from: { model: 'm', effort: null }, to: { model: 'm2', effort: null }, status: 'resumed', highCostUpgrade: true, detail: null },
  ],
  issued: [{ taskId: 'TASK-2', ai: 'codex', recommendedModel: null, size: null }],
  roleFailovers: {
    qa: { projectId: 'p', scope: 'Body', roleKey: 'qa', status: 'takeover-pending', originalCli: 'codex', originalModel: null, actingCli: null, actingModel: null, actingProviderSessionKey: null, hotSwapped: false, reason: null, originalResetsAt: null, startedAt: null, updatedAt: at(22) },
  },
  roleProposals: [{ proposalId: 'p1', proposedBy: 'user', reason: '', role, status: 'pending', createdAt: at(12) }],
  retirements: [{ retireId: 'r1', projectId: 'p', roleKey: 'qa', role, phase: 'awaiting-head', requestedAt: at(30), source: null, report: null, startItemIds: [], headQueueMessageId: null, fallbackReason: null, error: null }],
};

describe('오피스 컨펌보드', () => {
  it('통합 컨펌함과 다섯 종류의 건수와 분류가 일치한다', () => {
    const items = buildConfirmBoardItems(input, now);
    const counts = approvalCenterCounts(input);
    expect(items.length).toBe(counts.total);
    expect(counts).toMatchObject({ total: 9, gates: 1, tools: 2, choices: 1, switches: 1, work: 4 });
    expect(items.map((item) => item.kind)).toEqual(['critical', 'approval', 'approval', 'choice', 'switch', 'work', 'work', 'work', 'work']);
    expect(items.map((item) => item.filter)).toEqual(['gates', 'tools', 'tools', 'choices', 'gates', 'work', 'work', 'work', 'work']);
    expect(items.map((item) => item.id)).toEqual(['critical:g', 'approval:qa:older', 'approval:qa:recent', 'choice:qa:choice', 'switch:waiting', 'work:retire:r1', 'work:takeover:qa', 'work:proposal:p1', 'work:task:TASK-2']);
    expect(items[0]).toMatchObject({ createdAtMs: null, stale: false });
    expect(items[1]).toMatchObject({ summary: 'Q�A · 파일 확인', stale: true });
    expect(items[2]?.stale).toBe(false);
    expect(items[3]?.createdAtMs).toBe(Date.parse(at(20)));
    expect(sliceConfirmBoardItems(items)).toEqual({ visible: items.slice(0, 4), overflowCount: 5 });
    expect(sliceConfirmBoardItems([])).toEqual({ visible: [], overflowCount: 0 });
  });

  it('대기 시간과 15분 경계를 정확히 표시한다', () => {
    expect(formatConfirmAge(null, now)).toBe('');
    expect(formatConfirmAge(now - 59_999, now)).toBe('방금');
    expect(formatConfirmAge(now - 60_000, now)).toBe('1분');
    expect(formatConfirmAge(now - 3_599_999, now)).toBe('59분');
    expect(formatConfirmAge(now - 3_600_000, now)).toBe('1시간');
    expect(isConfirmStale(now - 899_999, now)).toBe(false);
    expect(isConfirmStale(now - 900_000, now)).toBe(true);
  });
});
