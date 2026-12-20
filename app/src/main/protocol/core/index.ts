/**
 * 프로토콜 공통 코어. 세 드라이버(claude-stream-json · agy-acp · codex-app-server)가 그대로 가져다 쓴다.
 */

export * from './errors';
export * from './event-bus';
export * from './gate-patterns';
export * from './jsonrpc-client';
export * from './ndjson-framer';
export * from './process-runner';
export * from './truncate';
export * from './version-guard';
