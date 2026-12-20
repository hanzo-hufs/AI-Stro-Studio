import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  affectedTasks, checkpoint, evaluatePreflight, evaluateQueue, resumePolicy,
} from '../../../src/main/hub-watcher/queue-evaluator';
import { parseReport } from '../../../src/main/hub-watcher/report-parser';
import { parseTask } from '../../../src/main/hub-watcher/task-parser';
import { parseContracts, parseRoster, parseStatus } from '../../../src/main/hub-watcher/plan-parser';
import { verifyContract, verifyWorkspaceContract } from '../../../src/main/hub-watcher/contract-verifier';
import { detectDeliverables } from '../../../src/main/hub-watcher/deliverable-detector';
import { readStable } from '../../../src/main/hub-watcher/stable-read';
import { createHubObserver, watchHub, type HubClock } from '../../../src/main/hub-watcher';
import type { HubEvent } from '../../../contracts/hub-events';
import {
  contractBytes, heartbeat, heartbeatText, ownersText, reference, registryText, reportText,
  statusText, taskId, taskText,
} from '../../fixtures/hub/cases';

const read = (text: string) => Buffer.from(text);
const lockError = () => Object.assign(new Error('busy'), { code: 'EBUSY' });
const registered = parseContracts(registryText).entries[0]!;
const task = () => parseTask(taskText(), 'codex', taskId)!;
const status = () => parseStatus(statusText);
const queue = { bodyActive: 1, dependency: 'D0' as const, contractFixed: false,
  received: [] as string[], diskFinalized: [] as string[], closed: [] as string[],
  busy: false, exceptionEligible: false, exceptionUsed: false };

function fakeClock(time = Date.parse(heartbeat)) {
  let now = time;
  const timers = new Map<() => void, number>();
  const delays: number[] = [];
  function advance(ms: number) {
    now += ms;
    for (const [fn, at] of timers) {
      if (at <= now) { timers.delete(fn); fn(); }
    }
  }
  const clock: HubClock = {
    now: () => now,
    sleep: async (ms) => { delays.push(ms); advance(ms); },
    schedule: (fn, ms) => { timers.set(fn, now + ms); return () => { timers.delete(fn); }; },
  };
  return { clock, delays, advance };
}

const watchedPath = '_ai_hub/codex/reports/TASK-016_report.md';

describe('TASK-014 F01–F25', () => {
  it('F01 validates a complete report', () => {
    expect(parseReport(reportText(), 'codex', taskId).event).toMatchObject({ state: 'COMPLETE', overall: '완료' });
  });
  it('F02 preserves partial status', () => {
    expect(parseReport(reportText('부분완료'), 'codex', taskId).event).toMatchObject({ state: 'COMPLETE', overall: '부분완료' });
  });
  it('F03 preserves blocked status with a valid final marker', () => {
    expect(parseReport(reportText('차단됨'), 'codex', taskId).event).toMatchObject({ state: 'COMPLETE', overall: '차단됨' });
  });
  it('F04 extracts the first-line heartbeat and progress', () => {
    expect(parseReport(heartbeatText, 'codex', taskId, Date.parse(heartbeat)).event).toMatchObject({
      state: 'IN_PROGRESS', reqDone: 1, reqTotal: 3, heartbeatAt: new Date(heartbeat).toISOString(),
    });
  });
  it('F05 emits stale at 1,200 seconds, exactly once', async () => {
    const { clock, advance } = fakeClock();
    const events: HubEvent[] = [];
    const observer = createHubObserver({ root: process.cwd(), clock, read: async () => read(heartbeatText), onEvent: (e) => events.push(e) });
    await observer.refresh(watchedPath);
    advance(1_199_000);
    expect(events.filter((e) => e.type === 'report.state').map((e) => e.state)).toEqual(['SETTLING', 'IN_PROGRESS']);
    advance(1000);
    advance(1000);
    expect(events.filter((e) => e.type === 'report.state' && e.state === 'STALE')).toHaveLength(1);
    observer.close();
  });
  it('F06 rejects misplaced, wrong-ID and ambiguous completion markers', () => {
    for (const text of [reportText() + '뒤 문장', reportText().replace('COMPLETE: TASK-016', 'COMPLETE: TASK-017'),
      reportText().replace('[TASK-016]', '[TASK-017]'),
      reportText().replace('작업 ID:** `TASK-016', '작업 ID:** `TASK-017'),
      reportText().replace('<!-- REPORT-COMPLETE', '```markdown\n<!-- REPORT-COMPLETE')]) {
      expect(parseReport(text, 'codex', taskId).event.state).toBe('MALFORMED');
    }
  });
  it('F07 classifies a draft without an active marker', () => {
    expect(parseReport('# 초안', 'codex', taskId).event.state).toBe('DRAFT');
  });
  it('F08 reports conflict copies without reading them', async () => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({ root: process.cwd(), read: async () => { throw Error('must not read'); }, onEvent: (e) => events.push(e) });
    await observer.refresh('_ai_hub/codex/reports/TASK-016_report-TEAMBOX.md');
    await observer.refresh('_ai_hub/00_plan/STATUS (1).md');
    expect(events).toMatchObject([{ code: 'CONFLICT_COPY' }, { code: 'CONFLICT_COPY' }]);
    observer.close();
  });
  it('F09 retries a transient lock and parses once after two matching reads', async () => {
    const { clock, delays } = fakeClock();
    const events: HubEvent[] = [];
    let reads = 0;
    const observer = createHubObserver({ root: process.cwd(), clock, read: async () => {
      if (++reads === 1) throw lockError();
      return read(reportText());
    }, onEvent: (e) => events.push(e) });
    await observer.refresh(watchedPath);
    expect(reads).toBe(3);
    expect(delays[0]).toBe(50);
    expect(events.filter((e) => e.type === 'report.state' && e.state === 'COMPLETE')).toHaveLength(1);
    observer.close();
  });
  it('F10 reports a bounded read failure and missing status', async () => {
    const { clock, delays } = fakeClock();
    const events: HubEvent[] = [];
    const observer = createHubObserver({ root: process.cwd(), clock, read: async () => { throw lockError(); }, onEvent: (e) => events.push(e) });
    await observer.refresh(watchedPath);
    expect(delays).toEqual([50, 100, 200, 400, 800]);
    expect(events).toContainEqual(expect.objectContaining({ type: 'hub.warning', code: 'READ_FAILED' }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'report.state', state: 'UNKNOWN' }));
    expect(evaluatePreflight({ task: task(), status: parseStatus('') })).toMatchObject({ rule: 'P-5' });
    observer.close();
  });
  it('F11 rejects BOM and CRLF without modifying bytes', () => {
    const input = Buffer.from('\ufeffinterface Body {}\r\n');
    const result = verifyContract(reference, registered, input);
    expect(result).toMatchObject({ ok: false, reason: 'format', event: { hasBom: true, crCount: 1 } });
    expect(input.equals(Buffer.from('\ufeffinterface Body {}\r\n'))).toBe(true);
    expect(verifyContract(reference, registered, Buffer.from([0xff, 0xfe]))).toMatchObject({
      ok: false, reason: 'format', event: { hasBom: true },
    });
  });
  it('F12 verifies all three raw hashes and emits the contract event', () => {
    expect(verifyContract(reference, registered, contractBytes)).toMatchObject({
      ok: true, event: { type: 'contract.checked', sha256: reference.sha256, registeredSha256: reference.sha256, status: '고정' },
    });
  });
  it('F13 rejects changing, wrong-version and wrong-hash contracts', () => {
    expect(verifyContract(reference, { ...registered, status: '변경중' }, contractBytes)).toMatchObject({ ok: false, reason: 'registration' });
    expect(verifyContract(reference, { ...registered, version: '2.0.0' }, contractBytes)).toMatchObject({ ok: false, reason: 'registration' });
    expect(verifyContract(reference, registered, read('changed\n'))).toMatchObject({ ok: false, reason: 'hash' });
  });
  it('F14 refuses held, cancelled and superseded tasks', () => {
    for (const state of ['보류', '취소됨', '대체됨 → TASK-017 (담당: claude)']) {
      const result = evaluatePreflight({ task: task(), status: parseStatus(statusText.replace('발행됨', state)) });
      expect(result.rule).toBe('P-1');
    }
  });
  it('F15 recognizes replacement through the common status board', () => {
    const board = parseStatus(statusText.replace('`발행됨`', '`대체됨` → `TASK-017` (담당: claude)'));
    expect(board.rows[0]).toMatchObject({ replacement: 'TASK-017', replacementAi: 'claude' });
    expect(resumePolicy({ finalized: true, contractChanged: false })).toBe('replace');
  });
  it('F16 fails closed on inconsistent replacement or revision observations', () => {
    expect(evaluatePreflight({ task: task(), status: status(), supersededBy: 'TASK-017' })).toMatchObject({ rule: 'P-2' });
    expect(evaluatePreflight({ task: task(), status: status(), revisionChanged: true })).toMatchObject({ rule: 'P-5' });
  });
  it('F17 waits for a D2 prerequisite', () => {
    const current = parseTask(taskText({ dep: 'D2', predecessor: 'TASK-015' }), 'codex', taskId)!;
    expect(evaluatePreflight({ task: current, status: status() })).toMatchObject({ rule: 'P-3' });
    const done = parseStatus(statusText + '\n| TASK-015 | claude | 이전 | 검수완료 |');
    expect(evaluatePreflight({ task: current, status: done })).toMatchObject({ eligible: true });
  });
  it('F18 computes indirect holds with cycles and requires active consumers to finish', () => {
    expect(affectedTasks(['A'], [
      { id: 'A', predecessors: ['C'] }, { id: 'B', predecessors: ['A'] }, { id: 'C', predecessors: ['B'] },
    ], ['B'])).toEqual({ held: ['A', 'B', 'C'], awaitingCheckpoint: ['B'] });
  });
  it('F19 requires a partial report after an active task is held', () => {
    expect(checkpoint({ task: task(), status: parseStatus(statusText.replace('발행됨', '보류')) })).toMatchObject({
      action: 'finish_partial', rule: 'P-1',
    });
  });
  it('F20 separates resuming from replacing', () => {
    expect(resumePolicy({ finalized: false, contractChanged: false })).toBe('resume');
    expect(resumePolicy({ finalized: true, contractChanged: false })).toBe('replace');
    expect(resumePolicy({ finalized: false, contractChanged: true })).toBe('replace');
  });
  it('F21 enforces the Body cap and waiting-slot eligibility', () => {
    expect(evaluateQueue(queue).canIssue).toBe(true);
    expect(evaluateQueue({ ...queue, bodyActive: 2 }).issueRule).toBe('Q-1');
    expect(evaluateQueue({ ...queue, dependency: 'D2' }).issueRule).toBe('Q-2');
    expect(evaluateQueue({ ...queue, dependency: 'D1', contractFixed: false }).canIssue).toBe(false);
    expect(evaluateQueue({ ...queue, dependency: 'D1', contractFixed: true }).canIssue).toBe(true);
  });
  it('F22 counts unique unfinished review IDs', () => {
    const two = evaluateQueue({ ...queue, received: ['A'], diskFinalized: ['A', 'B', 'closed'], closed: ['closed'] });
    expect(two).toMatchObject({ pendingReviews: 2, canIssue: true });
    const three = evaluateQueue({ ...queue, received: ['A'], diskFinalized: ['A', 'B', 'C'] });
    expect(three).toMatchObject({ pendingReviews: 3, issueRule: 'Q-3' });
  });
  it('F23 exposes the sequential start barrier', () => {
    expect(evaluateQueue({ ...queue, busy: true })).toMatchObject({ canStart: false, startRule: 'Q-4' });
  });
  it('F24 permits just one globally reserved exception', () => {
    expect(evaluateQueue({ ...queue, bodyActive: 2, exceptionEligible: true })).toMatchObject({ canIssue: true, usesException: true });
    expect(evaluateQueue({ ...queue, bodyActive: 2, exceptionEligible: true, exceptionUsed: true }).canIssue).toBe(false);
  });
  it('F25 ignores a duplicate and quarantines changed finalized content', async () => {
    const events: HubEvent[] = [];
    let text = reportText();
    const observer = createHubObserver({ root: process.cwd(), read: async () => read(text), onEvent: (e) => events.push(e) });
    await observer.refresh(watchedPath);
    const count = events.length;
    await observer.refresh(watchedPath);
    expect(events).toHaveLength(count);
    text = reportText('부분완료');
    await observer.refresh(watchedPath);
    expect(events.filter((e) => e.type === 'report.state' && e.state === 'COMPLETE')).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({ type: 'hub.warning', code: 'REV_DRIFT' }));
    observer.close();
  });
});

describe('watcher inputs and delivery', () => {
  it('parses contract tuples, the model, replacement, board revision and ROSTER axes', () => {
    const parsed = parseTask(taskText({ dep: 'D1', contract: true, supersedes: 'TASK-015 (SUPERSEDED)' }), 'codex', taskId);
    expect(parsed).toMatchObject({ supersedes: 'TASK-015', event: { dep: 'D1', contracts: [reference], recommendedModel: 'GPT-6.2 Sol + high' } });
    expect(status().rev).toBe(1);
    expect(parseContracts(registryText)).toMatchObject({ rev: 1, entries: [{ consumers: [taskId] }] });
    expect(parseRoster(ownersText)).toMatchObject({
      assignments: [{ ai: 'codex', role: 'Body', departments: ['전산/개발', 'QA/감사'] }],
      budgets: [{ ai: 'codex', plan: 'Plus', share: '약 15~25%' }],
    });
  });
  it('recognizes Copilot IDs in STATUS and ROSTER', () => {
    expect(parseStatus(statusText.replace(/codex/gi, 'Copilot')).rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: taskId, ai: 'copilot' }),
    ]));
    expect(parseRoster(ownersText.replace(/codex/gi, 'Copilot'))).toMatchObject({
      assignments: [{ ai: 'copilot', role: 'Body' }], budgets: [{ ai: 'copilot', plan: 'Plus' }],
    });
  });
  it('reads again after a mismatched pair and requires identical bytes', async () => {
    const { clock } = fakeClock();
    const input = ['first', 'second', 'third', 'third'];
    let reads = 0;
    const result = await readStable(async () => read(input[reads++]!), clock);
    expect(reads).toBe(4);
    expect(result.toString()).toBe('third');
  });
  it('publishes the latest report when two refreshes overlap', async () => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({ root: process.cwd(), read: async () => read(reportText()), onEvent: (event) => events.push(event) });
    await Promise.all([observer.refresh(watchedPath), observer.refresh(watchedPath)]);
    expect(events.filter((event) => event.type === 'report.state' && event.state === 'COMPLETE')).toHaveLength(1);
    observer.close();
  });
  it('publishes contract checks from a single registered snapshot', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ai-stro-contracts-'));
    try {
      await mkdir(path.join(root, 'app/contracts'), { recursive: true });
      await writeFile(path.join(root, reference.path), contractBytes);
      const taskPath = '_ai_hub/codex/tasks/TASK-016.md';
      const events: HubEvent[] = [];
      let boardText = statusText;
      const observer = createHubObserver({ root, read: async (filename) => read(
        filename === taskPath ? taskText({ dep: 'D1', contract: true })
          : filename.endsWith('CONTRACTS.md') ? registryText : boardText,
      ), onEvent: (event) => events.push(event) });
      try {
        await observer.refresh(taskPath);
        await observer.refresh('_ai_hub/00_plan/STATUS.md');
        await observer.refresh('_ai_hub/00_plan/CONTRACTS.md');
        const results = await observer.checkContracts(taskPath);
        expect(results).toMatchObject([{ ok: true }]);
        expect(events).toContainEqual(expect.objectContaining({ type: 'contract.checked', id: reference.id }));
        boardText = statusText.replace('발행됨', '보류');
        expect(await observer.checkContracts(taskPath)).toBeUndefined();
        expect(events.filter((event) => event.type === 'contract.checked')).toHaveLength(1);
      } finally { observer.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('keeps a legacy status board readable without authorizing a start', async () => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({ root: process.cwd(), read: async () => read(statusText.split('\n').slice(1).join('\n')),
      onEvent: (event) => events.push(event) });
    try {
      await observer.refresh('_ai_hub/00_plan/STATUS.md');
      const board = observer.snapshot().status;
      expect(board).toMatchObject({ rev: null, rows: [{ id: taskId }] });
      expect(evaluatePreflight({ task: task(), status: board! }).rule).toBe('P-5');
      expect(events).toMatchObject([{ type: 'hub.warning', code: 'REV_DRIFT' }]);
    } finally { observer.close(); }
  });
  it('requires renewed validation when a finalized file disappears and returns', async () => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({ root: process.cwd(), read: async () => read(reportText()), onEvent: (event) => events.push(event) });
    try {
      await observer.refresh(watchedPath);
      observer.remove(watchedPath);
      await observer.refresh(watchedPath);
      expect(events.filter((event) => event.type === 'report.state' && event.state === 'COMPLETE')).toHaveLength(1);
      expect(events).toContainEqual(expect.objectContaining({ type: 'hub.warning', code: 'REV_DRIFT' }));
    } finally { observer.close(); }
  });
  it('extracts only actual declared paths and counts actionable section 6 items', () => {
    const report = parseReport(reportText('완료',
      '| 상태 | 상대 경로 | 변경 요약 |\n| :--- | :--- | :--- |\n| 생성 | `out/a.md` | 내용 |\n| 삭제 | out/deleted.md | 내용 |',
      '', '- **모호성 질문:** 해당 없음.\n- **계약 변경·범위 외 수정·개선 제안:**\n  1. 확인 요청\n  2. 수정 요청'), 'codex', taskId);
    expect(report.event).toMatchObject({ declaredPaths: ['out/a.md'], section6Questions: 2 });
  });
  it('detects all preview types and discards non-files and disallowed paths/URLs', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ai-stro-artifacts-'));
    try {
      await mkdir(path.join(root, 'out'));
      for (const filename of ['a.html', 'a.pdf', 'a.png', 'a.md', 'a.glb', 'a.gltf', 'a.obj', 'a.stl']) {
        await writeFile(path.join(root, 'out', filename), 'data');
      }
      const rows = ['a.html', 'a.pdf', 'a.png', 'a.md', 'a.glb', 'a.gltf', 'a.obj', 'a.stl', '../outside.md', 'out/../out/a.md', 'missing.pdf']
        .map((name) => '| 생성 | `' + (name.includes('/') || name === 'missing.pdf' ? name : 'out/' + name) + '` |');
      const parsed = parseReport(reportText('완료', rows.join('\n'),
        'http://localhost:5173/view\nhttp://localhost:99999/\nhttps://example.org/view'), 'codex', taskId);
      const events = await detectDeliverables(root, parsed, () => Date.parse(heartbeat));
      expect(events.map((e) => e.kind)).toEqual(['web', 'pdf', 'image', 'markdown', 'model3d', 'model3d', 'model3d', 'model3d', 'web']);
      expect(events[8]).toMatchObject({ origin: 'localhost-url', path: 'http://localhost:5173/view' });
      expect(events.slice(0, 8).every((e) => e.sizeBytes === 4)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('rejects a linked directory that resolves outside the allowed root', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'ai-stro-links-'));
    try {
      const outside = path.join(folder, 'outside');
      const root = path.join(folder, 'workspace');
      await mkdir(outside);
      await mkdir(root);
      await writeFile(path.join(outside, 'test.md'), 'sample');
      await symlink(outside, path.join(root, 'linked'), 'junction');
      const parsed = parseReport(reportText('완료', '| 생성 | linked/test.md |'), 'codex', taskId);
      expect(await detectDeliverables(root, parsed)).toEqual([]);
      await expect(verifyWorkspaceContract(root, { ...reference, path: 'linked/test.md' }, registered)).rejects.toThrow();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
  it.each(['codex', 'copilot'] as const)('observes real Chokidar tasks and reports for %s', async (ai) => {
    const folder = await mkdtemp(path.join(tmpdir(), 'ai-stro-hub-'));
    try {
      const root = await realpath(folder);
      const aiRoot = path.join(root, '_ai_hub', ai);
      await mkdir(path.join(aiRoot, 'reports'), { recursive: true });
      await mkdir(path.join(aiRoot, 'tasks'), { recursive: true });
      await writeFile(path.join(aiRoot, 'reports', `${taskId}_report.md`), reportText());
      await writeFile(path.join(aiRoot, 'tasks', `${taskId}.md`), taskText());
      const observed: HubEvent[] = [];
      let resolve!: () => void;
      const observation = new Promise<void>((done) => { resolve = done; });
      const handle = watchHub({ root, onEvent: (event) => {
        if (event.type === 'task.issued' || (event.type === 'report.state' && event.state === 'COMPLETE')) observed.push(event);
        if (observed.length === 2) resolve();
      } });
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const deadline = new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('watcher did not settle')), 4000);
        });
        await Promise.race([observation, deadline]);
        expect(observed).toEqual(expect.arrayContaining([
          expect.objectContaining({ type: 'task.issued', ai, taskId }),
          expect.objectContaining({ type: 'report.state', ai, taskId, state: 'COMPLETE' }),
        ]));
      } finally {
        if (timeout) clearTimeout(timeout);
        await handle.close();
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
