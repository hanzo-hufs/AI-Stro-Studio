import type { CliId } from '../../../contracts/cli-adapter';
import { createAgyAdapter } from './agy';
import { createClaudeAdapter } from './claude';
import { createCodexAdapter } from './codex';
import { createCopilotAdapter } from './copilot';
import type { AdapterDeps, AiStroCliAdapter } from './types';

export { AGY_USAGE_ARGS, parseAgyUsage } from './agy-usage';
export type { AgyUsageBucket, AgyUsageGroup, AgyUsageSummary } from './agy-usage';
export { AdapterError, findForbiddenArg, isHighCostUpgrade, satisfiesRange } from './common';
export { createAgyAdapter } from './agy';
export { createClaudeAdapter } from './claude';
export { createCodexAdapter } from './codex';
export { createCopilotAdapter } from './copilot';
export { nodeAdapterFs } from './node-fs';
export type { AdapterDeps, AdapterFs, AiStroCliAdapter, VersionRunner } from './types';

/** claude · codex · agy · copilot 어댑터 레지스트리(삽입 순서 고정). */
export function createAdapterRegistry(deps: AdapterDeps): ReadonlyMap<CliId, AiStroCliAdapter> {
  return new Map<CliId, AiStroCliAdapter>([
    ['claude', createClaudeAdapter(deps)],
    ['codex', createCodexAdapter(deps)],
    ['agy', createAgyAdapter(deps)],
    ['copilot', createCopilotAdapter(deps)],
  ]);
}
