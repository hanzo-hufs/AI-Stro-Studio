// 기존 빌드 경로와의 호환성을 위해 유지한다. BrowserWindow는 ../main/preload.ts를 사용한다.
// activity:summary, activity:recorded, project:bg-status, project:bg-status-changed를 포함한 허용 목록은
// 샌드박스에서 실행하는 ../main/preload.ts에서 관리한다.
export type { PRELOAD_EVENT_CHANNELS, PRELOAD_INVOKE_CHANNELS, PRELOAD_SEND_CHANNELS } from '../main/preload';
