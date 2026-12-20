import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasCompleteMarker, type AiId } from '../../../contracts/hub-events';
import { firstHeaderToken, headerFields, proseLines, unmark } from '../../../src/main/hub-watcher/markdown';
import { parseReport } from '../../../src/main/hub-watcher/report-parser';

function completeReport(taskId: string, extraHeaders: readonly string[]): string {
  return [
    `# 결과 보고서: [${taskId}] 예제`,
    ...extraHeaders,
    '## 3. 변경 파일 목록 및 범위 준수 증빙',
    '## 5. 실행·검증 결과',
    '## 6. 미완료 항목',
    '',
    `<!-- REPORT-COMPLETE: ${taskId} -->`,
    '',
  ].join('\n');
}

describe('TASK-229 헤더 첫 토큰', () => {
  it('값 뒤 이탤릭 설명·괄호 설명·콜론 없는 항목·작업 ID 뒤 설명을 완료로 읽는다', () => {
    const italic = completeReport('TASK-040', [
      '- **작업 ID:** `TASK-040`',
      '- **전체 결과 상태:** `완료` *(실제 Electron 화면은 미확인)*',
    ]);
    const paren = completeReport('TASK-042', [
      '- **작업 ID:** `TASK-042`',
      '- **전체 결과 상태:** `부분완료` (ECC 리뷰 반영 수정 이후의 최종 재검증 — §5)',
    ]);
    const noColon = completeReport('TASK-109', [
      '- **작업 ID:** `TASK-109`',
      '- **전체 결과 상태** `부분완료`',
    ]);
    const idNote = completeReport('TASK-102-H1', [
      '- **작업 ID:** `TASK-102-H1` *(원 지시서 `TASK-102`를 이어받음)*',
      '- **전체 결과 상태:** `완료`',
    ]);
    expect(parseReport(italic, 'claude', 'TASK-040').event).toMatchObject({ state: 'COMPLETE', overall: '완료' });
    expect(parseReport(paren, 'claude', 'TASK-042').event).toMatchObject({ state: 'COMPLETE', overall: '부분완료' });
    expect(parseReport(noColon, 'claude', 'TASK-109').event).toMatchObject({ state: 'COMPLETE', overall: '부분완료' });
    expect(parseReport(idNote, 'claude', 'TASK-102-H1').event).toMatchObject({ state: 'COMPLETE', overall: '완료' });
    const missingId = completeReport('TASK-109', [
      '- **전체 결과 상태** `부분완료`',
    ]).replace('[TASK-109]', 'TASK-109');
    expect(parseReport(missingId, 'claude', 'TASK-109').event).toMatchObject({ state: 'COMPLETE', overall: '부분완료' });
  });

  it('구 unmark 전체일치로는 설명 붙인 값이 거절된다(재현)', () => {
    expect(unmark('`완료` *(실제 Electron 화면은 미확인)*')).not.toBe('완료');
    expect(firstHeaderToken('`완료` *(실제 Electron 화면은 미확인)*')).toBe('완료');
    expect(firstHeaderToken('`TASK-102-H1` *(원 지시서)*')).toBe('TASK-102-H1');
    expect(firstHeaderToken('`부분완료` (환경 차단)')).toBe('부분완료');
  });

  it('완료 마커 규칙은 그대로 거절한다', () => {
    const base = completeReport('TASK-040', [
      '- **작업 ID:** `TASK-040`',
      '- **전체 결과 상태:** `완료` *(설명)*',
    ]);
    const twoMarkers = `${base}<!-- REPORT-COMPLETE: TASK-040 -->\n`;
    const middle = base.replace('## 6. 미완료 항목', '<!-- REPORT-COMPLETE: TASK-040 -->\n## 6. 미완료 항목');
    const otherId = completeReport('TASK-040', [
      '- **작업 ID:** `TASK-040`',
      '- **전체 결과 상태:** `완료`',
    ]).replace('REPORT-COMPLETE: TASK-040', 'REPORT-COMPLETE: TASK-041');
    expect(parseReport(twoMarkers, 'claude', 'TASK-040').event.state).toBe('MALFORMED');
    expect(parseReport(middle, 'claude', 'TASK-040').event.state).toBe('MALFORMED');
    expect(parseReport(otherId, 'claude', 'TASK-040').event.state).toBe('MALFORMED');
    expect(hasCompleteMarker(otherId, 'TASK-040')).toBe(false);
  });

  it('첫 토큰이 허용 값이 아니면 설명 속 완료 문구와 무관하게 MALFORMED다', () => {
    const notAllowed = completeReport('TASK-040', [
      '- **작업 ID:** `TASK-040`',
      '- **전체 결과 상태:** 진행중 *(실제로는 완료)*',
    ]);
    const tickNotAllowed = completeReport('TASK-040', [
      '- **작업 ID:** `TASK-040`',
      '- **전체 결과 상태:** `진행중` *(완료)*',
    ]);
    const empty = completeReport('TASK-040', [
      '- **작업 ID:** `TASK-040`',
      '- **전체 결과 상태:**',
    ]);
    const otherId = completeReport('TASK-040', [
      '- **작업 ID:** `TASK-041` *(TASK-040 관련)*',
      '- **전체 결과 상태:** `완료`',
    ]);
    expect(parseReport(notAllowed, 'claude', 'TASK-040').event.state).toBe('MALFORMED');
    expect(parseReport(tickNotAllowed, 'claude', 'TASK-040').event.state).toBe('MALFORMED');
    expect(parseReport(empty, 'claude', 'TASK-040').event.state).toBe('MALFORMED');
    expect(parseReport(otherId, 'claude', 'TASK-040').event.state).toBe('MALFORMED');
  });
});

const CLAUDE_WAS_MALFORMED = [
  'TASK-040', 'TASK-042', 'TASK-042-R1', 'TASK-102-H1', 'TASK-108-R1', 'TASK-109', 'TASK-113',
  'TASK-139', 'TASK-141', 'TASK-144', 'TASK-147', 'TASK-150', 'TASK-154', 'TASK-156', 'TASK-174',
] as const;

function oldHeaderRejects(text: string, taskId: string): boolean {
  const fields = headerFields(proseLines(text));
  const id = unmark(fields.get('작업 ID') ?? '');
  const overall = unmark(fields.get('전체 결과 상태') ?? '');
  return (fields.has('작업 ID') && id !== taskId) || !['완료', '부분완료', '차단됨'].includes(overall);
}

function reportFiles(ai: AiId): { taskId: string; text: string }[] {
  const dir = path.resolve(process.cwd(), '..', '_ai_hub', ai, 'reports');
  try {
    return readdirSync(dir).filter((name) => name.endsWith('_report.md')).map((name) => ({
      taskId: name.replace(/_report\.md$/, ''),
      text: readFileSync(path.join(dir, name), 'utf8'),
    }));
  } catch {
    return [];
  }
}

describe('TASK-229 실데이터 보고서', () => {
  it('지시서 15건은 COMPLETE이고 완료 마커·작업 ID가 맞다', () => {
    const files = new Map(reportFiles('claude').map((file) => [file.taskId, file]));
    for (const taskId of CLAUDE_WAS_MALFORMED) {
      const file = files.get(taskId);
      expect(file, taskId).toBeDefined();
      const parsed = parseReport(file!.text, 'claude', taskId);
      expect(parsed.event.state, taskId).toBe('COMPLETE');
      expect(hasCompleteMarker(file!.text, taskId), taskId).toBe(true);
      const fields = headerFields(proseLines(file!.text));
      if (fields.has('작업 ID')) {
        expect(firstHeaderToken(fields.get('작업 ID') ?? ''), taskId).toBe(taskId);
      }
    }
  });

  it('폴더별 COMPLETE/MALFORMED를 집계한다', () => {
    const ais: AiId[] = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'];
    const rows: Record<string, { total: number; COMPLETE: number; MALFORMED: number; newlyComplete: string[]; stillMalformed: string[] }> = {};
    for (const ai of ais) {
      const files = reportFiles(ai);
      const newlyComplete: string[] = [];
      const stillMalformed: string[] = [];
      const counts = { COMPLETE: 0, MALFORMED: 0 };
      for (const file of files) {
        const state = parseReport(file.text, ai, file.taskId).event.state;
        if (state === 'COMPLETE' || state === 'MALFORMED') counts[state] += 1;
        const fields = headerFields(proseLines(file.text));
        const headerWasBad = !fields.has('작업 ID') || oldHeaderRejects(file.text, file.taskId);
        if (state === 'COMPLETE' && hasCompleteMarker(file.text, file.taskId) && headerWasBad) newlyComplete.push(file.taskId);
        if (state === 'MALFORMED') stillMalformed.push(file.taskId);
      }
      rows[ai] = { total: files.length, COMPLETE: counts.COMPLETE, MALFORMED: counts.MALFORMED, newlyComplete, stillMalformed };
    }
    // eslint-disable-next-line no-console
    console.log(`TASK-229-SCAN ${JSON.stringify(rows)}`);
    expect(rows.claude!.COMPLETE).toBeGreaterThanOrEqual(91);
    expect(rows.claude!.newlyComplete).toEqual(expect.arrayContaining([...CLAUDE_WAS_MALFORMED]));
  });

  it('다른 AI 폴더에서 헤더가 유효하던 완료 보고가 새로 MALFORMED가 되지 않는다', () => {
    const ais: AiId[] = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'];
    const regressions: string[] = [];
    for (const ai of ais) {
      for (const file of reportFiles(ai)) {
        const state = parseReport(file.text, ai, file.taskId).event.state;
        if (state === 'MALFORMED' && hasCompleteMarker(file.text, file.taskId)
            && headerFields(proseLines(file.text)).has('작업 ID') && !oldHeaderRejects(file.text, file.taskId)) {
          regressions.push(`${ai}/${file.taskId}`);
        }
      }
    }
    expect(regressions).toEqual([]);
  });
});

