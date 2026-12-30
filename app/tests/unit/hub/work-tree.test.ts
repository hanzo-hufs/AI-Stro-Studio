import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildWorkTree } from '../../../src/main/hub-watcher/work-tree';

let fixture: string;
let project: string;
const statusPath = '_ai_hub/00_plan/STATUS.md';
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
  fixture = await mkdtemp(path.join(os.tmpdir(), 'aistro-work-tree-'));
  project = path.join(fixture, 'project');
  await mkdir(project);
});

afterEach(async () => {
  await rm(fixture, { recursive: true, force: true });
});

it('장부와 지시서 헤더 및 초안을 병합하고 대주제별로 집계한다', async () => {
  await put(statusPath, board(
    '| TASK-001 | codex | 장부 제목 | 검수완료 | _ai_hub/codex/tasks/TASK-001.md | _ai_hub/codex/reports/TASK-001_report.md |',
    '| TASK-002 | codex | v1.2.0(화면) — 목록 | 발행됨 | — | — |',
    '| TASK-003 | codex | 일반 작업 | 보완필요 | — | — |',
    '| TASK-004 | codex | 일반 정리 | 보고수신 | — | — |',
    '| TASK-005 | codex | 취소 작업 | 취소됨 | _ai_hub/codex/tasks/_cancelled/TASK-005.md | — |',
    '| TASK-006 | codex | 대체 작업 | 대체됨 TASK-003 | — | — |',
  ));
  const first = await put('_ai_hub/codex/tasks/TASK-001.md', [
    '# 지시서: [TASK-001] 구현 제목', '- **상위 요청:** `작업 화면`', '- **우선순위:** `높음`',
    '## 1. 본문', '- **선행 작업 / 의존성:** TASK-005',
  ].join('\n'));
  const second = await put('_ai_hub/codex/tasks/TASK-003.md', [
    '# 지시서: [TASK-003] 보완 작업', '- **상위 요청:** 작업 화면',
    '- **선행 작업 / 의존성:** TASK-001, TASK-001, TASK-003, TASK-002-R1',
  ].join('\n'));
  const planned = await put('docs/design/v1/staged-tasks/planned.draft.md',
    '# 지시서: [TASK-007] v1.2.0(화면) — 설정\n- **작업 ID:** `TASK-007` · **담당 AI:** `claude` · **우선순위:** `낮음`');
  const held = await put('docs/design/v2/sub/staged-tasks/held.draft.md',
    '# [보류] 화면 개선\n- **상위 요청:** 차기 개선\n- **보류 사유:** 설계 확정 대기');
  await put('docs/design/staged-tasks/duplicate.draft.md', '# 지시서: [TASK-001] 예전 초안\n- **작업 ID:** TASK-001');
  await put('_ai_hub/codex/tasks/TASK-005.md', '# 취소된 원본\n- **상위 요청:** 취소 원본');
  for (const [file, day] of [[first, 1], [second, 2], [planned, 3], [held, 4]] as const) {
    const time = new Date(Date.UTC(2030, 0, day));
    await utimes(file, time, time);
  }

  const tree = await buildWorkTree(project);
  expect(tree.ok).toBe(true);
  expect(tree.nodes).toHaveLength(8);
  const byId = new Map(tree.nodes.map(node => [node.id, node]));
  expect(byId.get('TASK-001')).toMatchObject({ title: '구현 제목', status: 'done', priority: '높음', dependsOn: [] });
  expect(byId.get('TASK-003')).toMatchObject({ status: 'needs-revision', dependsOn: ['TASK-001', 'TASK-002-R1'] });
  expect(byId.get('TASK-004')).toMatchObject({ status: 'reported', taskPath: null });
  expect(byId.get('TASK-005')).toMatchObject({ status: 'cancelled', taskPath: null });
  expect(byId.get('TASK-006')).toMatchObject({ status: 'superseded', rawStatus: '대체됨 TASK-003' });
  expect(byId.get('TASK-007')).toMatchObject({ status: 'planned', isDraft: true, ai: 'claude', priority: '낮음',
    topicId: byId.get('TASK-002')!.topicId });
  expect(tree.nodes.find(node => node.status === 'hold')).toMatchObject({ isDraft: true, holdReason: '설계 확정 대기' });
  expect(tree.topics[0]).toMatchObject({ title: '차기 개선', isHold: true });
  expect(tree.topics.find(topic => topic.title === '작업 화면')).toMatchObject({
    total: 2, done: 1, active: 1, updatedAt: '2030-01-02T00:00:00.000Z',
  });
});

it('누락·손상·헤더 상한·링크와 장부 경로 탈출을 처리한다', async () => {
  expect(await buildWorkTree(project)).toMatchObject({
    ok: true, nodes: [], topics: [],
    discussions: { summary: { upcomingCount: 0, decidedTotal: 0, latestVersion: null }, upcoming: [], groups: [] },
  });
  await put(statusPath, board(
    '| TASK-001 | codex | 기본 제목 | 발행됨 | ../../secret.md | ../../secret.md |',
    '| TASK-002 | claude | 유지 | 발행됨 | — | — |',
    '| TASK-003 | codex | 손상 폴백 | 발행됨 | — | — |',
    '손상 행',
  ));
  await put('_ai_hub/codex/tasks/TASK-001.md', `# 제목\n${'a'.repeat(16 * 1024)}\n- **상위 요청:** 범위 밖`);
  await put('_ai_hub/codex/tasks/TASK-003.md', '\0손상');
  const outside = path.join(fixture, 'outside');
  await mkdir(outside);
  await writeFile(path.join(outside, 'TASK-002.md'), '# 숨겨진 제목');
  const claude = path.join(project, '_ai_hub', 'claude');
  await mkdir(claude);
  await symlink(outside, path.join(claude, 'tasks'), 'junction');
  await mkdir(path.join(project, 'docs/design'), { recursive: true });
  await writeFile(path.join(outside, 'hidden.draft.md'), '# 숨겨진 초안');
  await symlink(outside, path.join(project, 'docs/design/staged-tasks'), 'junction');
  const tree = await buildWorkTree(project);
  expect(tree.nodes).toHaveLength(3);
  expect(tree.nodes[0]).toMatchObject({ title: '제목', topicTitle: '기타 작업', reportPath: null });
  expect(tree.nodes[1]).toMatchObject({ title: '유지', taskPath: null });
  expect(tree.nodes[2]).toMatchObject({ title: '손상 폴백', taskPath: null });
});

it('docs/design 기준 깊이 6은 포함하고 깊이 7은 건너뛴다', async () => {
  await put('docs/design/a/b/c/d/e/staged-tasks/limit.draft.md', '# 깊이 경계');
  await put('docs/design/a/b/c/d/e/f/staged-tasks/deep.draft.md', '# 깊이 초과');
  const tree = await buildWorkTree(project);
  expect(tree.ok).toBe(true);
  expect(tree.nodes.map(node => node.title)).toEqual(['깊이 경계']);
});

it('기존 디렉터리 탐색 예산을 넘는 프로젝트의 초안도 읽는다', async () => {
  await Promise.all(Array.from({ length: 128 }, (_, index) =>
    mkdir(path.join(project, 'docs/design', `group-${index}`), { recursive: true })));
  await put('docs/design/group-0/staged-tasks/extra.draft.md', '# 디렉터리 예산 초과');
  expect(await buildWorkTree(project)).toMatchObject({ ok: true, nodes: [{ title: '디렉터리 예산 초과', isDraft: true }] });
}, 60_000);

it('초안이 200건을 넘더라도 수집한 초안과 장부 작업을 함께 반환한다', async () => {
  await put(statusPath, board('| TASK-001 | codex | 장부 작업 | 발행됨 | — | — |'));
  await mkdir(path.join(project, 'docs/design/staged-tasks'), { recursive: true });
  await Promise.all(Array.from({ length: 201 }, (_, index) =>
    writeFile(path.join(project, 'docs/design/staged-tasks', `item-${index}.draft.md`), `# 초안 ${index}`)));
  const tree = await buildWorkTree(project);
  expect(tree.ok).toBe(true);
  expect(tree.nodes.filter(node => node.isDraft)).toHaveLength(201);
  expect(tree.nodes.find(node => node.id === 'TASK-001')).toMatchObject({ isDraft: false, title: '장부 작업' });
}, 60_000);

it('DECISION_LOG·HEAD_STATE를 읽어 discussions에 버전 그룹을 구성하고 출시 버전 이전의 예약 안건을 제외한다', async () => {
  await put('_ai_hub/00_plan/DECISION_LOG.md', [
    '| ID | 결정 항목 | 확정 내용 | 이유 |',
    '| :--- | :--- | :--- | :--- |',
    '| `DEC-428` | **`1.5.0` 착수 전 논의 안건 예약 — 설정창 목차** | 설정창을 재구성한다 | 이유 D |',
    '| `DEC-430` | **`1.10.0` 출시 확정** | 출시 | 이유 E |',
    '| `DEC-410` | **`1.4.0` 슬롯 통합** | 구현 | 이유 C |',
  ].join('\n'));
  await put('_ai_hub/00_plan/HEAD_STATE.md', [
    '  - **`1.11.0` (`MINOR`, 최우선):**',
    '    - **[착수 시 함께 논의 (`DEC-999`)]** 새 안건 — 설명',
  ].join('\n'));
  const tree = await buildWorkTree(project);
  expect(tree.ok).toBe(true);
  expect(tree.discussions?.summary.latestVersion).toBe('1.10.0');
  expect(tree.discussions?.groups.map(group => group.version)).toEqual(['1.10.0', '1.5.0', '1.4.0']);
  expect(tree.discussions?.upcoming.some(item => item.id === 'DEC-428')).toBe(false);
  expect(tree.discussions?.upcoming.some(item => item.id === 'DEC-999' && item.kind === 'reserved-discussion')).toBe(true);
});
