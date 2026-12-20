/**
 * 지휘실 무대 배치(순수 함수): 어떤 세션 화면을 어느 자리에 그리고, 어떤 세션을 숨긴 채 유지할지 정한다.
 *
 * 원본 터미널(xterm)은 화면에서 사라졌다가 다시 만들어지면 이전 출력을 되살릴 수 없다(재생용 IPC 채널이 없다).
 * 그래서 이미 시작된 세션은 지금 보이지 않더라도(다른 세션 선택 · 1분할 전환 · 설정/현황판 화면) 숨긴 채로 남겨
 * 출력을 계속 받게 한다. 아직 시작하지 않은 세션은 잃을 출력이 없으므로 보일 때만 그린다.
 */

export type StageSlot = 'first' | 'second' | 'hidden';

export interface StagePlacement {
  readonly key: string;
  readonly slot: StageSlot;
}

interface StageSessionLike {
  readonly key: string;
  readonly sessionId: string | null;
}

/**
 * @param sessions    현재 프로젝트의 세션(조직도 순서).
 * @param visibleKeys 지금 보여 줄 세션 키(순서대로 첫째·둘째 자리). 세션 화면이 아니면 빈 배열.
 * @returns 그려야 할 세션만, 조직도 순서 그대로(자리 순서는 slot으로 표현 → DOM 순서가 바뀌지 않아 다시 만들어지지 않는다).
 */
export function stagePlacements(sessions: readonly StageSessionLike[], visibleKeys: readonly string[]): StagePlacement[] {
  const shown = visibleKeys.filter((key) => sessions.some((s) => s.key === key));
  const out: StagePlacement[] = [];
  for (const s of sessions) {
    const index = shown.indexOf(s.key);
    if (index === 0) out.push({ key: s.key, slot: 'first' });
    else if (index === 1) out.push({ key: s.key, slot: 'second' });
    else if (s.sessionId !== null) out.push({ key: s.key, slot: 'hidden' });
  }
  return out;
}

export interface StageSelection {
  readonly primary: string | null;
  readonly secondary: string | null;
}

/**
 * 무대 화면의 React key. role-N은 부서를 삭제하면 다른 부서를 가리키므로 부서·AI까지 넣어,
 * 입력 중이던 글과 G-19 동의 체크가 다른 부서로 넘어가지 않게 한다.
 */
export function stageKey(projectId: string, key: string, role: { readonly dept: string; readonly cli: string }): string {
  return JSON.stringify([projectId, key, role.dept, role.cli]);
}

/** 부서를 삭제해 없어진 자리를 정리한다: 첫째 칸은 Head로, 둘째 칸은 첫째와 다른 세션으로. */
export function reconcileStage(current: StageSelection, keys: readonly string[], head: string | null): StageSelection {
  const gone = (key: string | null) => key !== null && !keys.includes(key);
  if (!gone(current.primary) && !gone(current.secondary)) return current;
  const primary = gone(current.primary) ? head : current.primary;
  const keep = !gone(current.secondary) && current.secondary !== primary;
  return { primary, secondary: keep ? current.secondary : (keys.find((k) => k !== primary) ?? null) };
}

/**
 * 사이드바·점수 표시줄에서 세션을 골랐을 때의 무대 자리 배정.
 * - 2분할에서 첫째 칸이 아닌 세션을 고르면 둘째 칸에 놓는다.
 * - 그 밖에는 첫째 칸에 놓는다. 고른 세션이 둘째 칸에 있던 것이면 자리를 맞바꿔, 두 칸이 같은 세션을 가리키지 않게 한다.
 */
export function selectStageSession(current: StageSelection, split: 1 | 2, key: string): StageSelection {
  if (split === 2 && key !== current.primary) return { primary: current.primary, secondary: key };
  return { primary: key, secondary: key === current.secondary ? current.primary : current.secondary };
}
