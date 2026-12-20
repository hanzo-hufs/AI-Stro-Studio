/** TASK-095: 안전 종료 모듈의 공개 API(연결은 TASK-096). */
export { ShutdownOrchestrator, readShutdownMarker, systemClock, type CancelResult } from './orchestrator';
export { createNodeFileStore } from './file-store';
export { buildHandoverMarkdown, escapeSummary, type HandoverInput } from './handover';
export { redactSecrets } from './mask';
export { resolveInterruptedTaskId, EMPTY_RESUME_EVIDENCE, type ResumeEvidence, type ResolvedTaskId } from './resolve-task';
export { loadResumeEvidenceSync } from './resume-evidence';
export { parseResumeSidecar, serializeResumeSidecar, sidecarFromBodies, RESUME_SIDECAR_KIND, RESUME_SIDECAR_VERSION, type ResumeSidecar } from './resume-sidecar';
export {
  createShutdownController, createChatSessionControl, createChatHeadBridge, decideQuit, idleShutdownProgress, resolveShutdownPaths,
  type ShutdownController, type ShutdownControllerDeps, type ShutdownChatPort, type ShutdownProjectMeta, type ShutdownStartResult, type ShutdownCancelResult,
  type QuitDecision, type QuitDecisionInput,
} from './controller';
export * from './types';
