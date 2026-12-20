import path from 'node:path';
import { AGY_WINDOWS10_CONSTRAINT, type TranscriptSource } from '../../../contracts/cli-adapter';
import { createAdapter, newestFile } from './base';
import { isSafeSessionRef } from './common';
import { AGY_DETECTION } from './detection';
import type { AdapterDeps, AiStroCliAdapter } from './types';

export function agyConversationsDir(homeDir: string): string {
  return path.join(homeDir, '.gemini', 'antigravity-cli', 'conversations');
}

export function createAgyAdapter(deps: AdapterDeps): AiStroCliAdapter {
  const transcript: TranscriptSource = {
    // 본문은 protobuf BLOB(SCHEMA_NOTES §4) → 가독성 본문은 L2, SQLite는 활동 감지에만 쓴다.
    kind: 'sqlite-activity',
    bodyLevel: 'L2',
    async locate(_cwd, sessionRef) {
      const root = agyConversationsDir(deps.homeDir);
      if (sessionRef !== null) {
        if (!isSafeSessionRef(sessionRef)) return null;
        const file = path.join(root, `${sessionRef}.db`);
        return (await deps.fs.exists(file)) ? file : null;
      }
      return newestFile(deps.fs, root, (name) => name.endsWith('.db'));
    },
    parse: () => null,
  };

  return createAdapter(
    {
      id: 'agy',
      displayName: 'Gemini',
      executableName: 'agy.exe',
      supportedVersions: '>=1.5.0 <2.0.0',
      baseArgs: [],
      launchConstraints: [AGY_WINDOWS10_CONSTRAINT],
      detection: AGY_DETECTION,
      modelFlag: '--model',
      effortArgs: (effort) => ['--effort', effort],
      resumeArgs: (ref) => ['--resume', ref],
      transcript,
    },
    deps,
  );
}
