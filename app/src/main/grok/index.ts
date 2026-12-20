/**
 * TASK-144: Grok Build(6번째 AI) 독립 코어. 기존 파일을 고치지 않는 신규 폴더(`deepseek/**` 패턴).
 * - `hook-bridge`: failClosed `PreToolUse` 훅 로컬 승인 브리지(기존 `triageApproval` 재사용)
 * - `profile`: 격리 프로필(`GROK_HOME`)·훅 설정·훅 클라이언트 스크립트
 * - `usage-parser`: `grok usage --json` 방어 파서
 * - `payload`: 훅 페이로드 → 표준 승인 요청 정규화
 */
export * from './hook-bridge';
export * from './payload';
export * from './profile';
export * from './usage-parser';
