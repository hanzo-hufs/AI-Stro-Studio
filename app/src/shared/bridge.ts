import type { AiStroIpcBridge } from '../../contracts/ipc-channels';

// preload가 렌더러에 노출하는 API 형태. Phase 4C 배선 시 ipc가 항상 주입되며, 단독 웹/테스트 모드에서는 undefined일 수 있다.
export interface AiStroBridge {
  readonly versions: {
    readonly electron: string;
    readonly chrome: string;
    readonly node: string;
  };
  readonly platform: string;
  /** C-02의 Invoke와 원격 승인 상태 이벤트 허용 목록을 사용한다. OTP 등록 키는 등록 시작 응답에만 실린다. */
  readonly ipc?: AiStroIpcBridge;
  /**
   * TASK-136-R1: 끌어다 놓은 `File`의 원본 경로(Electron `webUtils.getPathForFile`). `File`이 아니거나 실패하면 빈 문자열.
   * 경로 문자열만 돌려준다(읽기·IPC 없음). 인자는 `unknown`으로 받아 DOM 타입이 없는 메인 빌드에서도 같은 선언을 쓴다.
   */
  readonly getPathForFile?: (file: unknown) => string;
}
