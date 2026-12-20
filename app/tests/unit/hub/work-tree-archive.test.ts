/**
 * TASK-193(Q-153:1 · DEC-271): 작업 트리가 선택적 STATUS_ARCHIVE.md를 STATUS.md와 병합해 읽는다.
 * 없을 때 정상 · 있을 때 병합 · 중복 ID는 STATUS.md 우선 · 심볼릭 링크/초과 크기 거부.
 */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildWorkTree } from '../../../src/main/hub-watcher/work-tree';

let fixture: string;
let project: string;
const statusPath = '_ai_hub/00_plan/STATUS.md';
const archivePath = '_ai_hub/00_plan/STATUS_ARCHIVE.md';
const board = (...rows: string[]) => [
  '| 작업 ID | 담당 AI | 제목 | 상태 | 지시서 경로 | 보고서 경로 |',
  '| --- | --- | --- | --- | --- | --- |', ...rows,
].join('\n');

async function put(file: string, content: string) {
  const target = path.join(project, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  return target;
}

beforeEach(async () => {
  fixture = await mkdtemp(path.join(os.tmpdir(), 'aistro-work-tree-archive-'));
  project = path.join(fixture, 'project');
  await mkdir(project);
});

afterEach(async () => {
  await rm(fixture, { recursive: true, force: true });
});

it('STATUS_ARCHIVE.md가 없으면 STATUS.md만으로 기존과 동일하게 동작한다', async () => {
  await put(statusPath, board('| TASK-010 | claude | 현재 작업 | 발행됨 | — | — |'));
  const tree = await buildWorkTree(project);
  expect(tree.ok).toBe(true);
  expect(tree.nodes.map(node => node.id)).toEqual(['TASK-010']);
});

it('아카이브의 옛 작업이 STATUS.md 작업과 함께 대주제·선행 관계·완료 상태로 병합된다', async () => {
  await put(statusPath, board('| TASK-010 | claude | 현재 작업 | 발행됨 | — | — |'));
  await put(archivePath, board(
    '| TASK-001 | codex | 옛 작업 | 검수완료 | _ai_hub/codex/tasks/TASK-001.md | _ai_hub/codex/reports/TASK-001_report.md |',
    '| TASK-002 | codex | 옛 취소 | 취소됨 | _ai_hub/codex/tasks/_cancelled/TASK-002.md | — |',
  ));
  await put('_ai_hub/codex/tasks/TASK-001.md', '# 지시서: [TASK-001] 옛 구현\n- **상위 요청:** `작업 화면`\n- **선행 작업 / 의존성:** TASK-002');
  await put('_ai_hub/codex/reports/TASK-001_report.md', '# 보고서');

  const tree = await buildWorkTree(project);
  const byId = new Map(tree.nodes.map(node => [node.id, node]));
  expect(tree.nodes).toHaveLength(3);
  expect(byId.get('TASK-001')).toMatchObject({
    title: '옛 구현', status: 'done', ai: 'codex', topicTitle: '작업 화면', dependsOn: ['TASK-002'],
    taskPath: '_ai_hub/codex/tasks/TASK-001.md', reportPath: '_ai_hub/codex/reports/TASK-001_report.md',
  });
  expect(byId.get('TASK-002')).toMatchObject({ status: 'cancelled', taskPath: null });
  expect(byId.get('TASK-010')).toMatchObject({ status: 'issued' });
  expect(tree.topics.find(topic => topic.title === '작업 화면')).toMatchObject({ total: 1, done: 1 });
});

it('같은 taskId가 양쪽에 있으면 STATUS.md 항목이 우선하고 한 번만 나온다', async () => {
  await put(statusPath, board('| TASK-001 | claude | 최신 제목 | 보완필요 | — | — |'));
  await put(archivePath, board(
    '| TASK-001 | codex | 예전 제목 | 검수완료 | — | — |',
    '| TASK-002 | codex | 보관 작업 | 검수완료 | — | — |',
  ));
  const tree = await buildWorkTree(project);
  expect(tree.nodes.filter(node => node.id === 'TASK-001')).toHaveLength(1);
  expect(tree.nodes).toHaveLength(2);
  expect(tree.nodes.find(node => node.id === 'TASK-001')).toMatchObject({ title: '최신 제목', status: 'needs-revision', ai: 'claude' });
  expect(tree.nodes.find(node => node.id === 'TASK-002')).toMatchObject({ title: '보관 작업', status: 'done' });
});

it('STATUS.md가 없고 아카이브만 있어도 아카이브 작업을 보여준다', async () => {
  await put(archivePath, board('| TASK-001 | codex | 보관 작업 | 검수완료 | — | — |'));
  const tree = await buildWorkTree(project);
  expect(tree.nodes.map(node => node.id)).toEqual(['TASK-001']);
});

it('아카이브가 링크이면 읽지 않고 STATUS.md만 사용한다', async () => {
  await put(statusPath, board('| TASK-010 | claude | 현재 작업 | 발행됨 | — | — |'));
  const outside = path.join(fixture, 'outside');
  await mkdir(outside);
  const secret = path.join(outside, 'STATUS_ARCHIVE.md');
  await writeFile(secret, board('| TASK-777 | codex | 숨겨진 작업 | 검수완료 | — | — |'));
  const link = path.join(project, archivePath);
  try {
    await symlink(secret, link, 'file');
  } catch {
    // 파일 심볼릭 링크 권한이 없는 Windows 계정은 디렉터리 정션으로 같은 거부 경로를 검증한다.
    await symlink(outside, link, 'junction');
  }
  const tree = await buildWorkTree(project);
  expect(tree.nodes.map(node => node.id)).toEqual(['TASK-010']);
});

it('아카이브가 4 MB 상한을 넘으면 무시하고 STATUS.md만 사용한다', async () => {
  await put(statusPath, board('| TASK-010 | claude | 현재 작업 | 발행됨 | — | — |'));
  await put(archivePath, `${board('| TASK-001 | codex | 보관 작업 | 검수완료 | — | — |')}\n${'a'.repeat(4 * 1024 * 1024)}`);
  const tree = await buildWorkTree(project);
  expect(tree.nodes.map(node => node.id)).toEqual(['TASK-010']);
});
