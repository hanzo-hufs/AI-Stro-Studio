/**
 * TASK-196(DEC-275 · Q-164:1): 작업 트리 응답의 선택적 timeline —
 * 누락·중복·설치판 미확인·아카이브 사례, 현행 우선, 명시적 설치판 증거에서만 버전 표시.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildWorkTree } from '../../../src/main/hub-watcher/work-tree';

let fixture: string;
let project: string;
const statusPath = '_ai_hub/00_plan/STATUS.md';
const archivePath = '_ai_hub/00_plan/STATUS_ARCHIVE.md';
const decisionPath = '_ai_hub/00_plan/DECISION_LOG.md';
const decisionArchivePath = '_ai_hub/00_plan/DECISION_ARCHIVE.md';
const board = (...rows: string[]) => [
  '| 작업 ID | 담당 AI | 제목 | 상태 | 지시서 경로 | 보고서 경로 |',
  '| --- | --- | --- | --- | --- | --- |', ...rows,
].join('\n');
const decisions = (...rows: string[]) => ['| ID | 결정 항목 | 확정 내용 | 이유 |', '| --- | --- | --- | --- |', ...rows].join('\n');
const dec = (id: string, title: string) => `| \`${id}\` | **${title}** | 본문 | 효과 |`;

async function put(file: string, content: string) {
  const target = path.join(project, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

beforeEach(async () => {
  fixture = await mkdtemp(path.join(os.tmpdir(), 'aistro-work-tree-timeline-'));
  project = path.join(fixture, 'project');
  await mkdir(project);
});

afterEach(async () => {
  await rm(fixture, { recursive: true, force: true });
});

it('결정 장부가 없으면 timeline은 작업 항목만 담고, 작업도 없으면 빈 배열이다', async () => {
  expect((await buildWorkTree(project)).timeline).toEqual([]);
  await put(statusPath, board('| TASK-001 | claude | 검수된 작업 | 검수완료 | — | — |'));
  const tree = await buildWorkTree(project);
  expect(tree.timeline).toHaveLength(1);
  expect(tree.timeline![0]).toMatchObject({ id: 'task:TASK-001', status: 'reviewed', taskId: 'TASK-001', title: '검수된 작업' });
  expect(tree.timeline![0]).not.toHaveProperty('decisionId');
  expect(tree.timeline![0]).not.toHaveProperty('releaseVersion');
});

it('결정 아카이브의 설치판 근거를 보존하고 중복 결정은 현행 장부를 우선한다', async () => {
  await put(statusPath, board('| TASK-001 | claude | 검수된 작업 | 검수완료 | — | — |'));
  await put(decisionArchivePath, decisions(
    dec('DEC-1', 'TASK-001 AI-Stro-Setup-1.3.1.exe 패키징 완료'),
    dec('DEC-2', '이전 제목'),
  ));
  await put(decisionPath, decisions(dec('DEC-2', '현행 제목')));

  expect((await buildWorkTree(project)).timeline).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'task:TASK-001', status: 'released', releaseVersion: '1.3.1', decisionId: 'DEC-1', decisionArchived: true }),
    expect.objectContaining({ id: 'decision:DEC-1', decisionArchived: true }),
    expect.objectContaining({ id: 'decision:DEC-2', title: '현행 제목' }),
  ]));
});

it('결정은 KST 시각을 ISO로 바꾸고, 날짜가 없거나 잘못되면 at이 null이며 최신순·null 마지막으로 정렬된다', async () => {
  await put(decisionPath, decisions(
    dec('DEC-1', '날짜 없는 결정'),
    dec('DEC-2', '오래된 결정 (`2026-12-17 09:00 KST`)'),
    dec('DEC-3', '최신 결정 (`2026-12-18 02:20 KST`)'),
    dec('DEC-4', '잘못된 날짜 (`2026-13-45 99:99 KST`)'),
  ));
  const tree = await buildWorkTree(project);
  expect(tree.timeline!.map(entry => entry.id)).toEqual(['decision:DEC-3', 'decision:DEC-2', 'decision:DEC-1', 'decision:DEC-4']);
  expect(tree.timeline![0]).toMatchObject({ status: 'decided', decisionId: 'DEC-3', at: '2026-12-17T17:20:00.000Z' });
  expect(tree.timeline![1]).toMatchObject({ at: '2026-12-17T00:00:00.000Z' });
  expect(tree.timeline![2]).toMatchObject({ at: null });
  expect(tree.timeline![3]).toMatchObject({ at: null });
});

it('작업은 검수완료·진행 중만 담고 가장 앞선 결정과 연결하며, 취소·보류·대체·초안은 제외한다', async () => {
  await put(statusPath, board(
    '| TASK-001 | claude | 검수된 작업 | 검수완료 | — | — |',
    '| TASK-002 | codex | 진행 중 작업 | 발행됨 | — | — |',
    '| TASK-003 | codex | 취소 작업 | 취소됨 | — | — |',
    '| TASK-004 | codex | 보류 작업 | 보류 | — | — |',
    '| TASK-005 | codex | 대체 작업 | 대체됨 TASK-001 | — | — |',
    '| TASK-006 | codex | 예정 작업 | 예정 | — | — |',
  ));
  await put('docs/design/staged-tasks/idea.draft.md', '# 지시서: [TASK-009] 초안 작업\n- **작업 ID:** `TASK-009`');
  await put(decisionPath, decisions(
    dec('DEC-10', 'TASK-001 발행 (`2026-12-17 10:00 KST`)'),
    dec('DEC-11', 'TASK-001·TASK-002 후속 (`2026-12-17 11:00 KST`)'),
  ));
  const tree = await buildWorkTree(project);
  const tasks = new Map(tree.timeline!.filter(entry => entry.taskId).map(entry => [entry.taskId!, entry]));
  expect([...tasks.keys()].sort()).toEqual(['TASK-001', 'TASK-002']);
  expect(tasks.get('TASK-001')).toMatchObject({ status: 'reviewed', decisionId: 'DEC-10' });
  expect(tasks.get('TASK-002')).toMatchObject({ status: 'in-progress', decisionId: 'DEC-11' });
  expect(tree.timeline!.filter(entry => entry.status === 'decided')).toHaveLength(2);
});

it('인스톨러 파일명과 완료 표현이 함께 있는 결정에 이름이 있는 검수완료 작업만 released와 버전을 얻는다', async () => {
  await put(statusPath, board(
    '| TASK-001 | claude | 설치된 작업 | 검수완료 | — | — |',
    '| TASK-002 | claude | 계획만 있는 작업 | 검수완료 | — | — |',
    '| TASK-003 | claude | 아직 진행 중 | 발행됨 | — | — |',
    '| TASK-004 | claude | 이름 없는 작업 | 검수완료 | — | — |',
  ));
  await put(decisionPath, decisions(
    dec('DEC-20', 'TASK-002 검수 후 `AI-Stro-Setup-1.3.0.exe` 빌드 예정 (`2026-12-18 01:00 KST`)'),
    dec('DEC-21', 'TASK-001·TASK-003 검수 및 `AI-Stro-Setup-1.2.0.exe` 제자리 패치 빌드 완료 (`2026-12-18 02:00 KST`)'),
    dec('DEC-22', '`AI-Stro-Setup-1.2.0.exe` 패키징 완료 — 대상 작업 이름 없음 (`2026-12-18 03:00 KST`)'),
  ));
  const tree = await buildWorkTree(project);
  const byTask = new Map(tree.timeline!.filter(entry => entry.taskId).map(entry => [entry.taskId!, entry]));
  expect(byTask.get('TASK-001')).toMatchObject({ status: 'released', releaseVersion: '1.2.0', decisionId: 'DEC-21' });
  // 계획 표현만 있으면 설치판 미확인 → 검수 완료로만 표시
  expect(byTask.get('TASK-002')).toMatchObject({ status: 'reviewed', decisionId: 'DEC-20' });
  expect(byTask.get('TASK-002')).not.toHaveProperty('releaseVersion');
  // 진행 중 작업은 설치판 증거에 이름이 있어도 released가 되지 않는다
  expect(byTask.get('TASK-003')).toMatchObject({ status: 'in-progress' });
  expect(byTask.get('TASK-003')).not.toHaveProperty('releaseVersion');
  // 결정에 이름이 없는 작업은 버전을 얻지 못한다
  expect(byTask.get('TASK-004')).toMatchObject({ status: 'reviewed' });
  expect(byTask.get('TASK-004')).not.toHaveProperty('releaseVersion');
  expect(tree.timeline!.filter(entry => entry.status === 'released')).toHaveLength(1);
});

it('같은 결정 ID가 중복되면 첫 항목만 쓰고, 같은 작업이 현행·아카이브에 있으면 현행 한 건만 나온다', async () => {
  await put(statusPath, board('| TASK-001 | claude | 현행 제목 | 보완필요 | — | — |'));
  await put(archivePath, board(
    '| TASK-001 | codex | 예전 제목 | 검수완료 | — | — |',
    '| TASK-002 | codex | 보관된 작업 | 검수완료 | — | — |',
  ));
  await put(decisionPath, decisions(
    dec('DEC-30', '첫 결정 TASK-002 `AI-Stro-Setup-1.1.0.exe` 빌드 완료 (`2026-12-17 01:00 KST`)'),
    dec('DEC-30', '중복 결정 (`2026-12-18 01:00 KST`)'),
  ));
  const tree = await buildWorkTree(project);
  expect(tree.timeline!.filter(entry => entry.id === 'decision:DEC-30')).toHaveLength(1);
  expect(tree.timeline!.find(entry => entry.id === 'decision:DEC-30')).toMatchObject({ title: expect.stringContaining('첫 결정') });
  const current = tree.timeline!.filter(entry => entry.taskId === 'TASK-001');
  expect(current).toHaveLength(1);
  // 현행(보완필요)이 이긴다: 아카이브의 검수완료로 올라가지 않는다
  expect(current[0]).toMatchObject({ status: 'in-progress', title: '현행 제목' });
  // 아카이브 전용 작업도 설치판 증거와 연결된다
  expect(tree.timeline!.find(entry => entry.taskId === 'TASK-002')).toMatchObject({ status: 'released', releaseVersion: '1.1.0', decisionId: 'DEC-30' });
});

it('코드 블록 안의 표와 결정 ID가 아닌 행은 무시하고, 타임라인은 1000건으로 제한한다', async () => {
  await put(decisionPath, [
    '```', dec('DEC-1', '코드 블록 안 결정'), '```',
    '| `NOTE-1` | 결정이 아닌 행 | x | y |',
    ...Array.from({ length: 1100 }, (_, index) => dec(`DEC-${index + 100}`, `결정 ${index}`)),
  ].join('\n'));
  const tree = await buildWorkTree(project);
  expect(tree.timeline).toHaveLength(1000);
  expect(tree.timeline!.some(entry => entry.id === 'decision:DEC-1' || entry.title.includes('코드 블록'))).toBe(false);
});
