import path from 'node:path';
import type { TranscriptSource } from '../../../contracts/cli-adapter';
import { parseClaudeRecord } from '../transcript/claude-jsonl';
import { toContractResult } from '../transcript/types';
import { createAdapter, newestFile } from './base';
import { isSafeSessionRef } from './common';
import { CLAUDE_DETECTION } from './detection';
import type { AdapterDeps, AiStroCliAdapter } from './types';

/** ~/.claude/projects 폴더 이름: 작업 폴더 절대 경로의 [^A-Za-z0-9]를 '-'로 바꾼 값(TASK-013 실측). */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

export function createClaudeAdapter(deps: AdapterDeps): AiStroCliAdapter {
  const transcript: TranscriptSource = {
    kind: 'jsonl-tail',
    bodyLevel: 'L1',
    async locate(cwd, sessionRef) {
      const dir = path.join(deps.homeDir, '.claude', 'projects', claudeProjectDirName(cwd));
      if (sessionRef !== null) {
        if (!isSafeSessionRef(sessionRef)) return null;
        const file = path.join(dir, `${sessionRef}.jsonl`);
        return (await deps.fs.exists(file)) ? file : null;
      }
      return newestFile(deps.fs, dir, (name) => name.endsWith('.jsonl'));
    },
    parse: (line) => toContractResult(parseClaudeRecord(line)),
  };

  return createAdapter(
    {
      id: 'claude',
      displayName: 'Claude',
      executableName: 'claude.exe',
      supportedVersions: '>=2.1.0 <3.0.0',
      baseArgs: [],
      launchConstraints: [],
      detection: CLAUDE_DETECTION,
      modelFlag: '--model',
      effortArgs: (effort) => ['--effort', effort],
      resumeArgs: (ref) => ['--resume', ref],
      transcript,
    },
    deps,
  );
}
