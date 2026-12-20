import path from 'node:path';
import type { TranscriptSource } from '../../../contracts/cli-adapter';
import { parseCodexRecord } from '../transcript/codex-jsonl';
import { isRecord, safeJson, str } from '../transcript/text-utils';
import { toContractResult } from '../transcript/types';
import { createAdapter } from './base';
import { isSafeSessionRef } from './common';
import { CODEX_DETECTION } from './detection';
import type { AdapterDeps, AiStroCliAdapter } from './types';

const MAX_ROLLOUT_FILES_SCANNED = 500;
const FIRST_LINE_MAX_BYTES = 64 * 1024;

function normalizeCwd(p: string, platform: NodeJS.Platform): string {
  const unified = p.replace(/\//g, '\\').replace(/\\+$/, '');
  return platform === 'win32' ? unified.toLowerCase() : unified;
}

async function sortedChildren(deps: AdapterDeps, dir: string, pattern: RegExp): Promise<string[]> {
  try {
    return (await deps.fs.readdir(dir)).filter((n) => pattern.test(n)).sort().reverse();
  } catch {
    return [];
  }
}

export function createCodexAdapter(deps: AdapterDeps): AiStroCliAdapter {
  const transcript: TranscriptSource = {
    kind: 'jsonl-tail',
    bodyLevel: 'L1',
    /** ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl 최신순 탐색: 첫 줄 session_meta의 id(또는 cwd)로 매칭. */
    async locate(cwd, sessionRef) {
      if (sessionRef !== null && !isSafeSessionRef(sessionRef)) return null;
      const root = path.join(deps.homeDir, '.codex', 'sessions');
      const wantCwd = normalizeCwd(cwd, deps.platform);
      let scanned = 0;
      for (const year of await sortedChildren(deps, root, /^\d{4}$/)) {
        for (const month of await sortedChildren(deps, path.join(root, year), /^\d{2}$/)) {
          for (const day of await sortedChildren(deps, path.join(root, year, month), /^\d{2}$/)) {
            const dayDir = path.join(root, year, month, day);
            for (const name of await sortedChildren(deps, dayDir, /^rollout-.*\.jsonl$/)) {
              scanned += 1;
              if (scanned > MAX_ROLLOUT_FILES_SCANNED) return null;
              const file = path.join(dayDir, name);
              let first: string | null;
              try {
                first = await deps.fs.readFirstLine(file, FIRST_LINE_MAX_BYTES);
              } catch {
                continue;
              }
              // UTF-8 BOM이 붙은 첫 줄도 정상 JSON으로 읽는다.
              const record = first === null ? undefined : safeJson(first.charCodeAt(0) === 0xFEFF ? first.slice(1) : first);
              if (!isRecord(record) || record['type'] !== 'session_meta' || !isRecord(record['payload'])) continue;
              const payload = record['payload'];
              if (sessionRef !== null) {
                if (str(payload['id']) === sessionRef) return file;
              } else {
                const metaCwd = str(payload['cwd']);
                if (metaCwd !== undefined && normalizeCwd(metaCwd, deps.platform) === wantCwd) return file;
              }
            }
          }
        }
      }
      return null;
    },
    parse: (line) => toContractResult(parseCodexRecord(line)),
  };

  return createAdapter(
    {
      id: 'codex',
      displayName: 'Codex',
      executableName: 'codex.cmd',
      supportedVersions: '>=0.172.0 <1.0.0',
      // --no-alt-screen: 인라인 TUI로 스크롤백 보존(codex-cli 0.172.0 --help 실측).
      baseArgs: ['--no-alt-screen'],
      launchConstraints: [],
      detection: CODEX_DETECTION,
      modelFlag: '-m',
      // codex에는 --effort가 없다. 설정 덮어쓰기로 지정한다(DEC-31 ①).
      effortArgs: (effort) => ['-c', `model_reasoning_effort=${effort}`],
      resumeArgs: (ref) => ['resume', ref],
      transcript,
    },
    deps,
  );
}
