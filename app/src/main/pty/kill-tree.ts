import type { ExecFileLike, TreeKiller } from './types';

/** taskkill "프로세스를 찾을 수 없음" 종료 코드. */
const TASKKILL_NOT_FOUND = 128;

/**
 * `taskkill.exe /PID <pid> /T /F`로 프로세스 트리를 강제 종료한다(셸 없이 실행).
 * 이미 종료된 프로세스(종료 코드 128)는 오류로 보지 않는다.
 */
export function createTaskkillTreeKiller(exec: ExecFileLike, taskkillPath = 'taskkill.exe'): TreeKiller {
  return async (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) throw new RangeError(`잘못된 PID입니다: ${pid}`);
    try {
      await exec(taskkillPath, ['/PID', String(pid), '/T', '/F']);
    } catch (err) {
      // 이미 종료됨(128)만 정상으로 본다. 권한 거부·실행 실패는 호출자에게 알린다.
      if ((err as { code?: unknown }).code === TASKKILL_NOT_FOUND) return;
      throw err;
    }
  };
}
