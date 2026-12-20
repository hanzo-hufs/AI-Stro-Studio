import { describe, expect, it } from 'vitest';
import { createBlockerPingRelay } from '../../../src/main/chat/blocker-ping';

describe('createBlockerPingRelay — 자동 해제(resolveForTask / resolveForRole)', () => {
  it('작업이 종결되면 해당 taskId의 막힘 핑만 해제하고 true를 반환한다', () => {
    const relay = createBlockerPingRelay({ now: () => 1_700_000_000_000 });
    relay.ingest({
      projectId: 'p1',
      roleKey: 'role-2',
      dept: 'Codex팀',
      text: '<!-- BLOCKED: {"taskId":"TASK-381","reason":"범위 밖 테스트 실패","need":"검수 확인"} -->',
    });
    relay.ingest({
      projectId: 'p1',
      roleKey: 'role-5',
      dept: 'Grok팀',
      text: '<!-- BLOCKED: {"taskId":"TASK-379","reason":"별도 확인 필요","need":"승인"} -->',
    });

    expect(relay.resolveForTask('p1', 'TASK-381')).toBe(true);
    expect(relay.resolveForTask('p1', 'TASK-381')).toBe(false);

    const pings = relay.list('p1');
    expect(pings.find((p) => p.taskId === 'TASK-381')?.resolved).toBe(true);
    expect(pings.find((p) => p.taskId === 'TASK-379')?.resolved).toBe(false);
  });

  it('역할에 새 작업이 착수되면 resolveForRole로 미해결 막힘 핑이 해제된다', () => {
    const relay = createBlockerPingRelay({ now: () => 1_700_000_000_000 });
    relay.ingest({
      projectId: 'p1',
      roleKey: 'role-2',
      dept: 'Codex팀',
      text: '<!-- BLOCKED: {"taskId":"TASK-381","reason":"임시 막힘","need":"재개"} -->',
    });

    const after = relay.resolveForRole('p1', 'role-2');
    expect(after.every((p) => p.resolved)).toBe(true);
  });
});
