import os from 'node:os';
import path from 'node:path';

/** E2E 공용 경로 상수. */
export const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
/** 모든 임시 산출물의 뿌리(OS 임시 폴더 아래). 저장소 안에는 아무것도 만들지 않는다. */
export const RUN_BASE = path.join(os.tmpdir(), 'aistro-e2e');
/** global-setup 이 만든 공용 대역 실행 파일 폴더 경로를 워커에 넘기는 환경 변수 이름. */
export const SHARED_ENV = 'AISTRO_E2E_SHARED_BIN';
/** 차단 대역 codex.cmd 가 실행될 때마다 한 줄씩 쌓이는 기록(공용 폴더 안). 한 줄이라도 늘면 가짜 CLI를 건너뛴 것이다. */
export const BLOCKED_LOG = 'blocked.log';
