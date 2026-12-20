/**
 * TASK-097 REQ-2·REQ-3: 지시서의 `담당 부서`로 같은 AI의 여러 Body 중 하나를 고른다. 못 찾으면 폴백(첫 Body) + `notes: ['dept-not-found']`.
 * 대상: app/src/main/ipc/auto-dispatch.ts(`planAutoDispatch`·`selectBodyIndex`·`taskDepartmentFor`), app/src/main/ipc/hub-projection.ts(`hub.task().dept`).
 * 기존 시험(auto-dispatch-review·dispatch-r1)은 수정하지 않는다.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { planAutoDispatch, selectBodyIndex, taskDepartmentFor, type TaskIssuedEvent } from '../../../src/main/ipc/auto-dispatch';
import { createHubProjection } from '../../../src/main/ipc/hub-projection';

const ROLES: readonly ProjectRoleSpec[] = [
  { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
  { rank: 'Body', dept: '코어 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
  { rank: 'Body', dept: 'UI 개발팀', cli: 'claude', model: 'Haiku 5.5', effort: 'low' },
  { rank: 'Body', dept: 'QA팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
  { rank: 'Head', dept: 'Claude 총괄', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
];

function issued(over: Partial<TaskIssuedEvent> = {}): TaskIssuedEvent {
  return { type: 'task.issued', ai: 'claude', taskId: 'TASK-097', size: 'M', dep: 'D1', recommendedModel: null, contracts: [], ...over };
}

function plan(over: Partial<Parameters<typeof planAutoDispatch>[0]> = {}) {
  return planAutoDispatch({
    event: issued(), autoDispatch: undefined, stopped: false, preflightEligible: true, roles: ROLES,
    isHighCost: () => false, canComplete: () => true, ...over,
  });
}

describe('REQ-2 부서 지정 배정', () => {
  it('대행 슬롯은 원래 부서에 유지하면서 실제 CLI와 현재 모델을 사용한다', () => {
    const acting = { model: 'gemini-4-neon', effort: 'high' };
    const result = plan({
      event: issued({ dept: 'UI 개발팀', recommendedModel: 'Sonnet 5.5 + high' }),
      isActing: () => true,
      actingCli: key => key === 'role-2' ? 'agy' : null,
      actingSelection: () => acting,
      canComplete: cli => cli === 'agy',
      isHighCost: (cli, selection) => cli !== 'agy' || selection.model !== acting.model,
    });
    expect(result.plan).toEqual({ roleKey: 'role-2', cli: 'agy', selection: acting });
  });

  it('사용자 지정은 한도만 예외로 두고 지정 부서와 안전 조건을 지킨다', () => {
    const pinned = { assignmentMode: 'user-pinned' as const, canComplete: () => false };
    expect(plan({ ...pinned, event: issued({ dept: 'UI 개발팀' }) }).plan?.roleKey).toBe('role-2');
    expect(plan({ ...pinned, event: issued({ dept: '없는 부서' }) }).reasons).toContain('pinned-dept-not-found');
    expect(plan({ ...pinned, stopped: true, autoDispatch: false, preflightEligible: false, isHighCost: () => true, event: issued({ size: 'L', dep: 'D2' }) }).reasons)
      .toEqual(['auto-dispatch-off', 'estop', 'size-L', 'dep-D2', 'preflight', 'high-cost']);
  });
  it('dept가 일치하는 Body로 가고 roleKey가 그 역할의 순번이다(권장 모델이 없으면 그 역할의 모델)', () => {
    const ui = plan({ event: issued({ dept: 'UI 개발팀' }) });
    expect(ui.reasons).toEqual([]);
    expect(ui.plan).toMatchObject({ roleKey: 'role-2', cli: 'claude', selection: { model: 'claude-haiku-5-5', effort: 'low' } });
    expect('notes' in ui).toBe(false);
    const core = plan({ event: issued({ dept: '코어 개발팀' }) });
    expect(core.plan).toMatchObject({ roleKey: 'role-1', selection: { model: 'claude-sonnet-5-5', effort: 'high' } });
    expect('notes' in core).toBe(false);
  });

  it('dept가 없으면 지금과 완전히 같다(같은 CLI 첫 Body, 가산 필드 없음)', () => {
    const decision = plan();
    expect(decision).toStrictEqual({ plan: { roleKey: 'role-1', cli: 'claude', selection: { model: 'claude-sonnet-5-5', effort: 'high' } }, reasons: [] });
  });

  it('공백 정규화 · 대소문자 무시 · 유니코드 NFC만 허용한다', () => {
    for (const written of ['  UI   개발팀 ', 'ui 개발팀', 'Ui\t개발팀', 'UI 개발팀'.normalize('NFD')]) {
      const decision = plan({ event: issued({ dept: written }) });
      expect(decision.plan?.roleKey, JSON.stringify(written)).toBe('role-2');
      expect('notes' in decision, JSON.stringify(written)).toBe(false);
    }
  });

  it('부분 일치·유사어·번역·붙여 쓰기는 일치가 아니다 → 폴백 + dept-not-found', () => {
    for (const written of ['UI', 'UI 개발', 'ui개발팀', 'UI 개발팀 A', 'UI team', '화면 개발팀', '개발팀', 'UI 개발팀.']) {
      const decision = plan({ event: issued({ dept: written }) });
      expect(decision.plan?.roleKey, JSON.stringify(written)).toBe('role-1');
      expect(decision.notes, JSON.stringify(written)).toEqual(['dept-not-found']);
      expect(decision.reasons, JSON.stringify(written)).toEqual([]);
    }
  });

  it('다른 CLI의 부서·Head 부서는 거절이 아니라 폴백이다', () => {
    for (const written of ['QA팀', '지휘실', 'Claude 총괄']) {
      const decision = plan({ event: issued({ dept: written }) });
      expect(decision.plan?.roleKey, written).toBe('role-1');
      expect(decision.notes, written).toEqual(['dept-not-found']);
    }
    // 같은 부서 이름이 다른 CLI에 있어도 담당 AI(CLI)가 먼저다.
    expect(plan({ event: issued({ ai: 'codex', dept: 'UI 개발팀' }) }).plan?.roleKey).toBe('role-3');
    expect(plan({ event: issued({ ai: 'codex', dept: 'UI 개발팀' }) }).notes).toEqual(['dept-not-found']);
  });

  it('Body가 하나뿐인 AI에 부서를 적어도 그 Body로 가고, 이름이 다르면 폴백 표기', () => {
    expect(plan({ event: issued({ ai: 'codex', dept: 'QA팀' }) })).toStrictEqual({ plan: { roleKey: 'role-3', cli: 'codex', selection: expect.any(Object) }, reasons: [] });
    expect(plan({ event: issued({ ai: 'codex', dept: '다른팀' }) }).notes).toEqual(['dept-not-found']);
  });
});

describe('REQ-2 기존 거절 사유는 그대로', () => {
  it('거절 사유의 목록·순서가 부서 지정과 무관하다', () => {
    const base = { event: issued({ dept: 'UI 개발팀', size: 'L', dep: 'D2' }), autoDispatch: false, stopped: true, preflightEligible: false, canComplete: () => false };
    const withDept = plan(base);
    const withoutDept = plan({ ...base, event: issued({ size: 'L', dep: 'D2' }) });
    expect(withDept.reasons).toEqual(['auto-dispatch-off', 'estop', 'size-L', 'dep-D2', 'preflight', 'cannot-complete']);
    expect(withDept.reasons).toEqual(withoutDept.reasons);
    expect(withDept.plan).toBeNull();
    expect('notes' in withDept).toBe(false);
  });

  it('폴백 표기는 거절된 판정에도 남지만 reasons에는 섞이지 않는다', () => {
    const decision = plan({ event: issued({ dept: '없는부서', size: 'L' }) });
    expect(decision.plan).toBeNull();
    expect(decision.reasons).toEqual(['size-L']);
    expect(decision.notes).toEqual(['dept-not-found']);
  });

  it('role-acting은 선택된 그 역할 기준이다', () => {
    const acting = (...keys: string[]) => (roleKey: string) => keys.includes(roleKey);
    // 코어(role-1)가 대행 중이어도 UI(role-2)로 가는 지시서는 배정된다.
    expect(plan({ event: issued({ dept: 'UI 개발팀' }), isActing: acting('role-1') }).plan?.roleKey).toBe('role-2');
    // UI(role-2)가 대행 중이면 UI 지시서는 거절된다.
    expect(plan({ event: issued({ dept: 'UI 개발팀' }), isActing: acting('role-2') })).toMatchObject({ plan: null, reasons: ['role-acting'] });
    // 부서 없는 지시서는 첫 Body(role-1) 기준 — UI가 대행 중이어도 영향 없음.
    expect(plan({ isActing: acting('role-2') }).plan?.roleKey).toBe('role-1');
    expect(plan({ isActing: acting('role-1') })).toMatchObject({ plan: null, reasons: ['role-acting'] });
    // 폴백이면 폴백된 역할(첫 Body) 기준.
    expect(plan({ event: issued({ dept: '없는부서' }), isActing: acting('role-1') })).toMatchObject({ plan: null, reasons: ['role-acting'], notes: ['dept-not-found'] });
  });

  it('Body가 없으면 no-body-role', () => {
    const head = ROLES.filter((role) => role.rank === 'Head');
    const none = plan({ roles: head, event: issued({ dept: 'UI 개발팀' }) });
    expect(none.reasons).toEqual(['no-body-role']);
    expect('notes' in none).toBe(false);
  });
});

describe('REQ-3 호출부 보조 함수', () => {
  it('selectBodyIndex: 일치 순번 · 폴백 여부', () => {
    expect(selectBodyIndex(ROLES, 'claude', undefined)).toEqual({ index: 1, fallback: false });
    expect(selectBodyIndex(ROLES, 'claude', 'UI 개발팀')).toEqual({ index: 2, fallback: false });
    expect(selectBodyIndex(ROLES, 'claude', '없음팀')).toEqual({ index: 1, fallback: true });
    // Body가 아예 없으면 폴백할 곳도 없다(폴백 표기는 "첫 Body로 폴백했을 때"만).
    expect(selectBodyIndex(ROLES, 'copilot', 'UI 개발팀')).toEqual({ index: -1, fallback: false });
    expect(selectBodyIndex(ROLES, 'copilot', undefined)).toEqual({ index: -1, fallback: false });
  });

  it('taskDepartmentFor: 활동 기록·알림에 쓸 부서 이름(없으면 null)', () => {
    expect(taskDepartmentFor(ROLES, 'claude', 'UI 개발팀')).toBe('UI 개발팀');
    expect(taskDepartmentFor(ROLES, 'claude', ' ui  개발팀')).toBe('UI 개발팀');
    expect(taskDepartmentFor(ROLES, 'claude', '없음팀')).toBe('코어 개발팀');
    expect(taskDepartmentFor(ROLES, 'claude', undefined)).toBe('코어 개발팀');
    expect(taskDepartmentFor(ROLES, 'copilot', 'UI 개발팀')).toBeNull();
  });

  it('허브 투영: task.issued의 dept를 hub.task()로 돌려주고, 없으면 키가 없다', () => {
    const hub = createHubProjection({ push: () => undefined });
    hub.handle(issued({ taskId: 'TASK-097', dept: 'UI 개발팀' }));
    hub.handle(issued({ taskId: 'TASK-098' }));
    expect(hub.task('TASK-097')?.dept).toBe('UI 개발팀');
    expect(hub.task('TASK-098')).not.toBeNull();
    expect('dept' in hub.task('TASK-098')!).toBe(false);
    expect(hub.task('TASK-099')).toBeNull();
  });
});
