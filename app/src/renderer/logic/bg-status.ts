/**
 * DEC-48(B-2) 멀티 프로젝트 백그라운드 동시 실행 현황(C-02 `project:bg-status*`)을 레일 배지로 바꾸는 순수 함수.
 */

import type { ProjectBackgroundStatus } from '../../../contracts/ipc-channels';

export type BgStatusMap = Readonly<Record<string, ProjectBackgroundStatus>>;

export function toBgStatusMap(projects: readonly ProjectBackgroundStatus[]): BgStatusMap {
  return Object.fromEntries(projects.map((p) => [p.projectId, p]));
}

export interface RailBadges {
  /** `!N` 긴급 배지(0이면 없음). */
  readonly approval: number;
  /** `●N` 가동 배지(0이면 없음). */
  readonly busy: number;
}

/**
 * 현재 프로젝트는 승인 대기 점(`pendingCount`)이 이미 있으면 `!N`을 겹쳐 그리지 않는다.
 */
export function railBadges(status: ProjectBackgroundStatus | undefined, active: boolean, pendingCount: number): RailBadges {
  if (status === undefined) return { approval: 0, busy: 0 };
  return { approval: active && pendingCount > 0 ? 0 : status.approvalCount, busy: status.busyCount };
}
