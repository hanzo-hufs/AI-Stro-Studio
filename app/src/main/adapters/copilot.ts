import type { TranscriptSource } from '../../../contracts/cli-adapter';
import { createAdapter } from './base';
import { COPILOT_DETECTION } from './detection';
import type { AdapterDeps, AiStroCliAdapter } from './types';

export function createCopilotAdapter(deps: AdapterDeps): AiStroCliAdapter {
  const transcript: TranscriptSource = {
    kind: 'none',
    bodyLevel: 'L2',
    locate: async () => null,
    parse: () => null,
  };

  return createAdapter(
    {
      id: 'copilot',
      displayName: 'Copilot',
      executableName: 'copilot.cmd',
      supportedVersions: '>=1.0.0 <2.0.0',
      baseArgs: [],
      launchConstraints: [],
      detection: COPILOT_DETECTION,
      modelFlag: '--model',
      effortArgs: (effort) => ['--reasoning-effort', effort],
      resumeArgs: (ref) => ['--resume', ref],
      transcript,
    },
    deps,
  );
}
