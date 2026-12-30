import type { SessionRole } from '../../../contracts/cli-adapter';
import type { LocalAiSettings } from '../../../contracts/ipc-channels';
import { validateLocalAiEndpoint } from './provider.js';

interface BodyHelperConfigInput {
  readonly role?: SessionRole;
  readonly estopActive?: boolean;
  readonly settings?: LocalAiSettings | null;
  readonly workspaceRoot: string;
  readonly nodeExecutable: string;
  readonly mcpEntryPath: string;
}

export const LOCAL_AI_HELPER_NAME = 'ai_stro_local_ai_helper';

export function buildLocalAiHelperMcpServer(input: BodyHelperConfigInput) {
  const { settings, workspaceRoot } = input;
  if (input.role !== 'Body' || input.estopActive === true
    || settings?.enabled !== true || settings.bodyHelperEnabled !== true) return null;

  const model = settings.model.trim();
  if (model === '' || workspaceRoot.trim() === '') return null;

  let endpoint: URL;
  try {
    endpoint = validateLocalAiEndpoint(settings.baseUrl);
  } catch {
    return null;
  }

  return {
    name: LOCAL_AI_HELPER_NAME,
    command: input.nodeExecutable,
    args: [input.mcpEntryPath],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      AISTRO_LOCAL_AI_WORKSPACE: workspaceRoot,
      AISTRO_LOCAL_AI_ENDPOINT: endpoint.href,
      AISTRO_LOCAL_AI_MODEL: model,
      AISTRO_LOCAL_AI_KIND: settings.provider,
    },
  };
}
