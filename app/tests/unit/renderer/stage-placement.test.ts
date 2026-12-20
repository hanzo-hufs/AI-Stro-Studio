import { describe, expect, it } from 'vitest';
import { reconcileStage, selectStageSession, stageKey, stagePlacements } from '../../../src/renderer/logic/stage';

/** TASK-032 리뷰: 부서 삭제 뒤 무대 자리·입력 중이던 내용이 다른 부서로 넘어가면 안 된다. */
describe('stageKey', () => {
  const role = { dept: '개발', cli: 'codex' };

  it('프로젝트·부서·AI가 다르면 무대 컴포넌트를 새로 만든다(입력 중 글·G-19 동의가 넘어가지 않는다)', () => {
    const base = stageKey('p', 'role-1', role);
    expect(stageKey('p', 'role-1', { ...role })).toBe(base);
    expect(stageKey('q', 'role-1', role)).not.toBe(base);
    expect(stageKey('p', 'role-1', { ...role, dept: 'QA' })).not.toBe(base);
    expect(stageKey('p', 'role-1', { ...role, cli: 'claude' })).not.toBe(base);
  });
});

describe('reconcileStage', () => {
  it('첫째 칸이 사라지면 Head로 돌아가고 두 칸이 같은 세션이 되지 않는다', () => {
    expect(reconcileStage({ primary: 'role-2', secondary: 'role-0' }, ['role-0', 'role-1'], 'role-0')).toEqual({ primary: 'role-0', secondary: 'role-1' });
  });

  it('둘째 칸이 사라지면 첫째 칸과 다른 세션을 놓는다', () => {
    expect(reconcileStage({ primary: 'role-0', secondary: 'role-2' }, ['role-0', 'role-1'], 'role-0')).toEqual({ primary: 'role-0', secondary: 'role-1' });
    expect(reconcileStage({ primary: 'role-0', secondary: 'role-1' }, ['role-0'], 'role-0')).toEqual({ primary: 'role-0', secondary: null });
  });

  it('사라진 자리가 없으면 그대로다', () => {
    const current = { primary: 'role-1', secondary: 'role-0' };
    expect(reconcileStage(current, ['role-0', 'role-1'], 'role-0')).toEqual(current);
    expect(reconcileStage({ primary: null, secondary: null }, ['role-0'], 'role-0')).toEqual({ primary: null, secondary: null });
  });
});

/**
 * TASK-020 E2E 발견 버그 회귀: 설정·현황판에 다녀오거나 사이드바에서 다른 세션을 고르면 세션 화면이 사라졌다가
 * 새로 만들어져 터미널이 빈 화면이 됐다(이전 출력을 되살릴 IPC가 없다). 시작된 세션은 숨긴 채로 유지해야 한다.
 */
const sessions = [
  { key: 'role-0', sessionId: 'pty-1' },
  { key: 'role-1', sessionId: null },
  { key: 'role-2', sessionId: 'pty-2' },
];

describe('stagePlacements', () => {
  it('1분할: 고른 세션만 보이고, 이미 시작된 다른 세션은 숨긴 채 유지한다', () => {
    expect(stagePlacements(sessions, ['role-0'])).toEqual([
      { key: 'role-0', slot: 'first' },
      { key: 'role-2', slot: 'hidden' },
    ]);
  });

  it('2분할: 고른 순서대로 첫째·둘째 자리(목록 순서와 달라도)', () => {
    expect(stagePlacements(sessions, ['role-2', 'role-0'])).toEqual([
      { key: 'role-0', slot: 'second' },
      { key: 'role-2', slot: 'first' },
    ]);
  });

  it('아직 시작하지 않은 세션은 보일 때만 그린다(숨겨 둘 출력이 없다)', () => {
    expect(stagePlacements(sessions, ['role-1'])).toEqual([
      { key: 'role-0', slot: 'hidden' },
      { key: 'role-1', slot: 'first' },
      { key: 'role-2', slot: 'hidden' },
    ]);
  });

  it('세션 화면이 아닐 때(보이는 세션 없음)도 시작된 세션은 모두 숨긴 채 유지한다', () => {
    expect(stagePlacements(sessions, [])).toEqual([
      { key: 'role-0', slot: 'hidden' },
      { key: 'role-2', slot: 'hidden' },
    ]);
  });

  it('목록에 없는 키는 건너뛰고, 셋째 이후 자리는 숨긴다', () => {
    expect(stagePlacements(sessions, ['ghost', 'role-0', 'role-2'])).toEqual([
      { key: 'role-0', slot: 'first' },
      { key: 'role-2', slot: 'second' },
    ]);
    expect(stagePlacements(sessions, ['role-0', 'role-1', 'role-2'])).toEqual([
      { key: 'role-0', slot: 'first' },
      { key: 'role-1', slot: 'second' },
      { key: 'role-2', slot: 'hidden' },
    ]);
    expect(stagePlacements([], ['role-0'])).toEqual([]);
  });
});

/**
 * 코드 리뷰 지적 회귀: 1분할에서 "둘째 칸에 있던 세션"을 고른 뒤 2분할로 바꾸면 두 칸이 같은 세션을 가리켜
 * 한 칸이 비거나(수정 전에는 같은 세션이 두 번 그려짐) 했다. 두 칸은 항상 서로 다른 세션이어야 한다.
 */
describe('selectStageSession', () => {
  it('1분할: 고른 세션이 첫째 칸이 된다', () => {
    expect(selectStageSession({ primary: 'role-0', secondary: 'role-1' }, 1, 'role-2')).toEqual({ primary: 'role-2', secondary: 'role-1' });
  });

  it('1분할에서 둘째 칸 세션을 고르면 자리를 맞바꾼다(두 칸이 같은 세션이 되지 않는다)', () => {
    expect(selectStageSession({ primary: 'role-0', secondary: 'role-1' }, 1, 'role-1')).toEqual({ primary: 'role-1', secondary: 'role-0' });
  });

  it('2분할: 첫째 칸이 아닌 세션을 고르면 둘째 칸에 놓는다', () => {
    expect(selectStageSession({ primary: 'role-0', secondary: 'role-1' }, 2, 'role-2')).toEqual({ primary: 'role-0', secondary: 'role-2' });
  });

  it('2분할: 이미 첫째 칸인 세션을 고르면 그대로다', () => {
    expect(selectStageSession({ primary: 'role-0', secondary: 'role-1' }, 2, 'role-0')).toEqual({ primary: 'role-0', secondary: 'role-1' });
  });

  it('둘째 칸이 비어 있어도 동작한다', () => {
    expect(selectStageSession({ primary: null, secondary: null }, 1, 'role-0')).toEqual({ primary: 'role-0', secondary: null });
  });
});
