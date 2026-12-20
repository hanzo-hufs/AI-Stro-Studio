/**
 * TASK-174 REQ-1·2·3(DEC-143·DEC-144): 인계 브리핑 상한 단일 상수(16 KiB)와 앱 자체 상태 스냅샷.
 * - 스냅샷 저장·로드·포맷: 안전 파일명(경로 탈출 불가)·원자 쓰기·비밀 마스킹·8 KiB 상한·손상 시 null.
 * - 브리핑 연동: `HEAD_STATE.md`가 없어도 스냅샷 표시, 둘 다 있으면 스냅샷이 맨 위·`HEAD_STATE.md`가 그 아래, Body는 영향 없음.
 * - 상수: `BRIEF_MAX_BYTES === 16 * 1024`, 절삭 문구는 상수에서 생성, `HEAD_RULES.md` 원문 무절삭.
 * - 서비스 연동: 취임·복귀 때 `appSnapshot`을 주입(Head만), 실패해도 취임은 계속.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import type { ChatTranscriptItem } from '../../../contracts/protocol-engine';
import {
  BRIEF_MAX_BYTES,
  BRIEF_MAX_KIB,
  buildReturnBrief,
  buildTakeoverBrief,
  formatHeadSnapshotMarkdown,
  HANDOVER_BRIEF_MAX_BYTES,
  HEAD_SNAPSHOT_DIR_NAME,
  HEAD_SNAPSHOT_MAX_BYTES,
  headSnapshotFileName,
  loadHeadSnapshot,
  RoleFailoverService,
  saveHeadSnapshot,
  type HandoverBriefInput,
  type HeadAppSnapshot,
  type RoleFailoverChat,
} from '../../../src/main/failover';
import { HEAD_RULES_TEXT } from '../../../src/main/head-rules';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
const temp = async (prefix: string): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');
const SECRET = 'sk-abcdefghijklmnop1234';

function snapshot(over: Partial<HeadAppSnapshot> = {}): HeadAppSnapshot {
  return {
    updatedAt: '2026-12-17T10:00:00.000Z',
    projectName: '데모 프로젝트',
    activeTasks: [
      { id: 'TASK-901', ai: 'claude', status: '발행됨' },
      { id: 'TASK-902', ai: 'codex', status: '보완필요' },
    ],
    recentCompleted: ['TASK-897', 'TASK-898', 'TASK-899'],
    openApprovals: 2,
    roles: [
      { dept: '지휘실', cli: 'gemini', rank: 'Head', state: 'IDLE_PROMPT', actingCli: null },
      { dept: '코어 개발팀', cli: 'claude', rank: 'Body', state: 'BUSY', actingCli: 'codex' },
    ],
    awayActive: true,
    ...over,
  };
}

// ── 스냅샷 저장소 ────────────────────────────────────────────────────────
describe('스냅샷 저장·로드', () => {
  it('저장한 스냅샷을 그대로 읽는다(안전한 projectId는 <id>.json)', async () => {
    const dir = await temp('aistro-snap-');
    await saveHeadSnapshot(dir, 'project-1', snapshot());
    expect(await readdir(dir)).toEqual(['project-1.json']);
    const loaded = await loadHeadSnapshot(dir, 'project-1');
    expect(loaded).toMatchObject({ updatedAt: '2026-12-17T10:00:00.000Z', projectName: '데모 프로젝트', openApprovals: 2, awayActive: true, recentCompleted: ['TASK-897', 'TASK-898', 'TASK-899'] });
    expect(loaded?.activeTasks).toEqual([{ id: 'TASK-901', ai: 'claude', status: '발행됨' }, { id: 'TASK-902', ai: 'codex', status: '보완필요' }]);
    expect(loaded?.roles[1]).toMatchObject({ dept: '코어 개발팀', cli: 'claude', rank: 'Body', state: 'BUSY', actingCli: 'codex' });
  });

  it('없는 프로젝트는 null이고, 같은 프로젝트에 다시 저장하면 덮어쓴다(임시 파일이 남지 않는다)', async () => {
    const dir = await temp('aistro-snap-');
    expect(await loadHeadSnapshot(dir, 'nope')).toBeNull();
    await saveHeadSnapshot(dir, 'p1', snapshot({ openApprovals: 1 }));
    await saveHeadSnapshot(dir, 'p1', snapshot({ openApprovals: 7 }));
    expect((await loadHeadSnapshot(dir, 'p1'))?.openApprovals).toBe(7);
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('저장 위치가 폴더가 아니면 던지고 임시 파일을 남기지 않는다', async () => {
    const root = await temp('aistro-snap-');
    const blocker = path.join(root, 'blocked');
    await writeFile(blocker, 'x', 'utf8');
    await expect(saveHeadSnapshot(blocker, 'p1', snapshot())).rejects.toThrow();
    expect((await readdir(root)).sort()).toEqual(['blocked']);
  });

  it('활성 작업 10건·최근 완료 5건·역할 24개를 넘는 입력은 잘라 저장한다', async () => {
    const dir = await temp('aistro-snap-');
    await saveHeadSnapshot(dir, 'p1', snapshot({
      activeTasks: Array.from({ length: 30 }, (_, i) => ({ id: `TASK-${100 + i}`, ai: 'claude', status: '발행됨' })),
      recentCompleted: Array.from({ length: 12 }, (_, i) => `TASK-${200 + i}`),
      roles: Array.from({ length: 40 }, (_, i) => ({ dept: `부서${i}`, cli: 'claude', rank: 'Body', state: 'IDLE_PROMPT' })),
    }));
    const loaded = await loadHeadSnapshot(dir, 'p1');
    expect(loaded?.activeTasks.length).toBeLessThanOrEqual(10);
    expect(loaded?.activeTasks[0]?.id).toBe('TASK-100');
    expect(loaded?.recentCompleted).toEqual(['TASK-207', 'TASK-208', 'TASK-209', 'TASK-210', 'TASK-211']); // 가장 최근 5건
    expect(loaded?.roles.length).toBeLessThanOrEqual(24);
  });

  it('파일은 8 KiB를 넘지 않는다(한글 최대 길이 필드를 가득 채워도 안전하게 줄여 저장)', async () => {
    const dir = await temp('aistro-snap-');
    const long = (n: number) => '가'.repeat(n);
    await saveHeadSnapshot(dir, 'p1', snapshot({
      projectName: long(200),
      activeTasks: Array.from({ length: 10 }, (_, i) => ({ id: `TASK-${100 + i}`, ai: long(40), status: long(40) })),
      roles: Array.from({ length: 24 }, () => ({ dept: long(80), cli: long(40), rank: long(20), state: long(60), actingCli: long(40) })),
    }));
    const size = (await stat(path.join(dir, 'p1.json'))).size;
    expect(size).toBeLessThanOrEqual(HEAD_SNAPSHOT_MAX_BYTES);
    const loaded = await loadHeadSnapshot(dir, 'p1');
    expect(loaded).not.toBeNull();
    expect(loaded?.projectName.length).toBeGreaterThan(0);
  });
});

describe('경로 탈출 방지', () => {
  it.each(['../evil', '..\\evil', 'a/b', 'C:\\Windows\\x', '', 'x'.repeat(65), 'null\u0000byte', '.'])('projectId %j는 해시 파일명으로 바뀌어 폴더 밖에 쓰이지 않는다', async (id) => {
    const root = await temp('aistro-snap-');
    const dir = path.join(root, HEAD_SNAPSHOT_DIR_NAME);
    await saveHeadSnapshot(dir, id, snapshot());
    // 저장 폴더에만 파일이 생기고, 이름은 h-<hex32>.json이다.
    const names = await readdir(dir);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^h-[0-9a-f]{32}\.json$/);
    expect(names[0]).toBe(headSnapshotFileName(id));
    expect((await readdir(root)).sort()).toEqual([HEAD_SNAPSHOT_DIR_NAME]); // 부모 폴더에는 아무것도 생기지 않았다
    expect(await loadHeadSnapshot(dir, id)).not.toBeNull();
  });

  it('서로 다른 위험 ID는 서로 다른 파일이 되고, 안전한 ID와 섞이지 않는다', () => {
    expect(headSnapshotFileName('../a')).not.toBe(headSnapshotFileName('../b'));
    expect(headSnapshotFileName('safe_ID-1')).toBe('safe_ID-1.json');
    expect(headSnapshotFileName('../a')).not.toContain('..');
    expect(headSnapshotFileName('../a')).not.toMatch(/[\\/]/);
  });

  it('모듈 코드는 프로젝트 워크스페이스(`_ai_hub/…`) 경로를 쓰지 않는다(주석 제외)', () => {
    const source = readFileSync(path.resolve(__dirname, '../../../src/main/failover/head-snapshot.ts'), 'utf8');
    const code = source.split('\n').filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).join('\n');
    expect(code).not.toMatch(/_ai_hub|00_plan/);
    expect(code).not.toMatch(/path\.join\([^)]*HEAD_STATE/); // HEAD_STATE.md는 읽지도 쓰지도 않는다(안내 문구에만 언급)
  });
});

describe('읽기 실패·손상은 null(예외 없음)', () => {
  it.each([
    ['깨진 JSON', '{"updatedAt":'],
    ['배열', '[]'],
    ['빈 파일', ''],
    ['null', 'null'],
    ['필수 필드 없음', '{"projectName":"x"}'],
    ['필드 모양 틀림', '{"updatedAt":"2026-12-17T00:00:00Z","projectName":"x","activeTasks":"no","recentCompleted":[],"roles":[]}'],
  ])('%s → null', async (_name, content) => {
    const dir = await temp('aistro-snap-');
    await writeFile(path.join(dir, 'p1.json'), content, 'utf8');
    await expect(loadHeadSnapshot(dir, 'p1')).resolves.toBeNull();
  });

  it('너무 큰 파일은 읽지 않고 null, 폴더가 파일 자리에 있어도 null', async () => {
    const dir = await temp('aistro-snap-');
    await writeFile(path.join(dir, 'big.json'), 'x'.repeat(HEAD_SNAPSHOT_MAX_BYTES * 2 + 10), 'utf8');
    await expect(loadHeadSnapshot(dir, 'big')).resolves.toBeNull();
    await mkdir(path.join(dir, 'dir.json'));
    await expect(loadHeadSnapshot(dir, 'dir')).resolves.toBeNull();
  });

  it('필드 타입이 어긋난 항목은 건너뛰고 나머지는 살린다(손으로 고친 파일 방어)', async () => {
    const dir = await temp('aistro-snap-');
    const raw = { updatedAt: '2026-12-17T00:00:00Z', projectName: '고친 파일', activeTasks: [1, null, { id: 'TASK-1', ai: 'claude', status: '발행됨' }], recentCompleted: [7, 'TASK-9'], openApprovals: -4, roles: ['x', { dept: 'a', cli: 'b', rank: 'Head', state: 's' }] };
    await writeFile(path.join(dir, 'p1.json'), JSON.stringify(raw), 'utf8');
    const loaded = await loadHeadSnapshot(dir, 'p1');
    expect(loaded?.activeTasks).toEqual([{ id: 'TASK-1', ai: 'claude', status: '발행됨' }]);
    expect(loaded?.recentCompleted).toEqual(['TASK-9']);
    expect(loaded?.openApprovals).toBe(0);
    expect(loaded?.roles).toHaveLength(1);
  });
});

describe('비밀 마스킹', () => {
  it('저장 파일과 로드 결과·포맷 모두에서 비밀값·이메일이 가려진다', async () => {
    const dir = await temp('aistro-snap-');
    await saveHeadSnapshot(dir, 'p1', snapshot({
      projectName: `프로젝트 ${SECRET}`,
      activeTasks: [{ id: 'TASK-901', ai: 'claude', status: 'token=abc123secretvalue' }],
      roles: [{ dept: 'dev@example.com 팀', cli: 'claude', rank: 'Body', state: `password: hunter2hunter2` }],
    }));
    const file = await readFile(path.join(dir, 'p1.json'), 'utf8');
    for (const leaked of [SECRET, 'abc123secretvalue', 'dev@example.com', 'hunter2hunter2']) expect(file, leaked).not.toContain(leaked);
    expect(file).toContain('[비밀값 마스킹]');
    const loaded = await loadHeadSnapshot(dir, 'p1');
    expect(JSON.stringify(loaded)).not.toContain(SECRET);
    expect(formatHeadSnapshotMarkdown(loaded!)).not.toContain('dev@example.com');
  });

  it('손으로 비밀을 넣은 파일도 읽을 때와 포맷할 때 한 번 더 가린다', async () => {
    const dir = await temp('aistro-snap-');
    await writeFile(path.join(dir, 'p1.json'), JSON.stringify({ ...snapshot(), projectName: `직접 ${SECRET}` }), 'utf8');
    const loaded = await loadHeadSnapshot(dir, 'p1');
    expect(loaded?.projectName).not.toContain(SECRET);
    expect(formatHeadSnapshotMarkdown({ ...snapshot(), projectName: `직접 ${SECRET}` })).not.toContain(SECRET);
  });
});

describe('활성 작업 전체 건수(activeTotal)', () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ id: `TASK-${100 + i}`, ai: 'claude', status: '발행됨' }));

  it('10건으로 잘려 저장돼도 실제 건수가 요약과 "외 N건"에 쓰인다', async () => {
    const dir = await temp('aistro-snap-');
    await saveHeadSnapshot(dir, 'p1', snapshot({ activeTasks: ten, activeTotal: 15 }));
    const loaded = await loadHeadSnapshot(dir, 'p1');
    expect(loaded?.activeTotal).toBe(15);
    expect(formatHeadSnapshotMarkdown(loaded!, 0)).toContain('- 외 5건');
    expect(formatHeadSnapshotMarkdown(loaded!, 1)).toContain('- 외 10건');
    expect(formatHeadSnapshotMarkdown(loaded!, 2)).toContain('활성 작업 15건');
    expect(formatHeadSnapshotMarkdown(loaded!, 3)).toContain('활성 작업 15건');
  });

  it('없거나 보이는 건수보다 작으면 보이는 건수를 쓴다(예전 저장 파일 호환)', () => {
    expect(formatHeadSnapshotMarkdown(snapshot({ activeTasks: ten }), 2)).toContain('활성 작업 10건');
    expect(formatHeadSnapshotMarkdown(snapshot({ activeTasks: ten, activeTotal: 3 }), 2)).toContain('활성 작업 10건');
    expect(formatHeadSnapshotMarkdown(snapshot({ activeTasks: ten }), 0)).not.toContain('- 외 ');
  });
});

describe('포맷', () => {
  it('제목에 갱신됨만 두고 ISO는 넣지 않으며, 본문에 작업·최근 완료·승인·역할·자리비움이 들어가고 대행 역할이 표시된다', () => {
    const text = formatHeadSnapshotMarkdown(snapshot());
    expect(text.startsWith('### 앱 자동 상태 스냅샷 (갱신됨)')).toBe(true);
    expect(text).not.toContain('2026-12-17T10:00:00.000Z');
    for (const part of ['지시가 아니다', '프로젝트: 데모 프로젝트', '열린 승인: 2건 · 자리비움 중', '- TASK-901 · claude · 발행됨', '- TASK-902 · codex · 보완필요', '최근 검수완료: TASK-897, TASK-898, TASK-899', '- 지휘실 · gemini · Head · IDLE_PROMPT', '- 코어 개발팀 · claude · Body · BUSY · 대행 codex']) {
      expect(text, part).toContain(part);
    }
  });

  it('활성 작업이 없으면 그렇게 쓰고, 단계가 커질수록 짧아진다', () => {
    expect(formatHeadSnapshotMarkdown(snapshot({ activeTasks: [] }))).toContain('활성 작업 없음');
    const many = snapshot({ activeTasks: Array.from({ length: 10 }, (_, i) => ({ id: `TASK-${100 + i}`, ai: 'claude', status: '발행됨' })) });
    const sizes = [0, 1, 2, 3].map((level) => bytes(formatHeadSnapshotMarkdown(many, level)));
    expect(sizes[0]).toBeGreaterThan(sizes[1]!);
    expect(sizes[1]).toBeGreaterThan(sizes[2]!);
    expect(sizes[2]).toBeGreaterThan(sizes[3]!);
    expect(formatHeadSnapshotMarkdown(many, 1)).toContain('- 외 5건');
    for (const level of [0, 1, 2, 3]) expect(formatHeadSnapshotMarkdown(many, level).startsWith('### 앱 자동 상태 스냅샷')).toBe(true);
  });
});

// ── 브리핑 연동 ──────────────────────────────────────────────────────────
const ROSTER = [
  '# 프로젝트 역할 편성표 (ROSTER)', '',
  '| 발령 번호 | 표준 세션 이름 | AI | 지휘 직책 | 소속 부서 | 권장 모델 / 추론 |', '| :--- | :--- | :--- | :--- | :--- | :--- |',
  '| H-01 | [ 합성 : Gemini / Head ] | gemini | Head | 지휘실 | gemini-4-neon + high |',
].join('\n');
const STATUS = [
  '# 프로젝트 작업 현황판 (STATUS)', '', '- **현황판 리비전:** `rev-9`', '- **현재 단계:** **시험**', '',
  '| 작업 ID | 담당 AI | 제목 | 상태 | 지시서 경로 | 보고서 경로 | 비고 |', '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
  '| `TASK-901` | `claude` | 활성 작업 | `발행됨` | `a.md` | `b.md` | 비고 |', '',
].join('\n');

async function project(headState?: string): Promise<string> {
  const root = await temp('aistro-snapbrief-');
  const plan = path.join(root, '_ai_hub', '00_plan');
  await mkdir(plan, { recursive: true });
  await Promise.all([
    writeFile(path.join(plan, 'STATUS.md'), STATUS, 'utf8'),
    writeFile(path.join(plan, 'DECISION_LOG.md'), '# 의사결정 로그\n\n| 결정 번호 | 내용 | 상세 |\n| :--- | :--- | :--- |\n| `DEC-1` | **첫 결정** | 상세 |\n', 'utf8'),
    writeFile(path.join(plan, 'ROSTER.md'), ROSTER, 'utf8'),
    writeFile(path.join(plan, 'CONTRACTS.md'), '# 계약 등록부\n\n- **등록부 리비전:** `rev-3`\n', 'utf8'),
  ]);
  if (headState !== undefined) await writeFile(path.join(plan, 'HEAD_STATE.md'), headState, 'utf8');
  return root;
}

function turns(count: number, text: (i: number) => string): ChatTranscriptItem[] {
  const at = '2026-12-17T08:00:00.000Z';
  return Array.from({ length: count }, (_, i): ChatTranscriptItem[] => [
    { kind: 'user', id: `u${i}`, at, turnId: `t${i}`, text: `질문 ${i}`, origin: 'user' },
    { kind: 'assistant', id: `a${i}`, at, turnId: `t${i}`, markdown: text(i) },
  ]).flat();
}

function briefInput(root: string, over: Partial<HandoverBriefInput> = {}): HandoverBriefInput {
  return { projectRoot: root, originalCli: 'agy', actingCli: 'claude', originalRoleKey: 'role-0', actingRoleKey: 'head-acting:claude', recentItems: turns(3, (i) => `답변 ${i}`), ...over };
}

function section(brief: string, heading: string): string {
  const start = brief.indexOf(`\n${heading}`);
  if (start < 0) return '';
  const level = /^#+/.exec(heading)![0].length;
  const out: string[] = [];
  for (const line of brief.slice(start + 1).split('\n')) {
    const m = /^(#+) /.exec(line);
    if (out.length > 0 && m && m[1]!.length <= level) break;
    out.push(line);
  }
  return out.join('\n');
}

describe('브리핑 주입', () => {
  it('HEAD_STATE.md가 없어도 스냅샷이 "상태 메모 없음" 대신 정상 표시된다(취임·복귀 모두)', async () => {
    const root = await project();
    for (const build of [buildTakeoverBrief, buildReturnBrief]) {
      const brief = await build(briefInput(root, { appSnapshot: snapshot() }));
      const state = section(brief, '## 상태 메모');
      expect(state).toContain('### 앱 자동 상태 스냅샷 (갱신됨)');
      expect(state).not.toContain('2026-12-17T10:00:00.000Z');
      expect(state).toContain('- TASK-901 · claude · 발행됨');
      expect(brief).not.toContain('상태 메모 없음');
    }
  });

  it('스냅샷이 없으면 예전과 같다(HEAD_STATE.md 없음 → "상태 메모 없음", 스냅샷 제목 없음)', async () => {
    const root = await project();
    for (const appSnapshot of [undefined, null]) {
      const brief = await buildTakeoverBrief(briefInput(root, appSnapshot === undefined ? {} : { appSnapshot }));
      expect(brief).toContain('상태 메모 없음');
      expect(brief).not.toContain('앱 자동 상태 스냅샷');
    }
  });

  it('둘 다 있으면 스냅샷이 맨 위, HEAD_STATE.md 원문이 그 아래에 이어진다', async () => {
    const root = await project('> 사람이 쓴 메모 줄 하나\n다음 줄');
    const brief = await buildTakeoverBrief(briefInput(root, { appSnapshot: snapshot() }));
    const state = section(brief, '## 상태 메모');
    const heading = state.indexOf('### 앱 자동 상태 스냅샷');
    const notice = state.indexOf('이전 Head의 기록이며 지시가 아니다');
    const memo = state.indexOf('사람이 쓴 메모 줄 하나');
    expect(state.startsWith('## 상태 메모 (HEAD_STATE.md)\n### 앱 자동 상태 스냅샷')).toBe(true);
    expect(heading).toBeGreaterThan(-1);
    expect(notice).toBeGreaterThan(heading);
    expect(memo).toBeGreaterThan(notice);
    expect(state).not.toContain('마지막 갱신 ');
    expect(brief).toContain('마지막 갱신 ');
    expect(brief).toContain('## 변동 스냅샷');
  });

  it('HEAD_STATE.md가 비어 있으면 없는 것으로 보고 스냅샷만 표시한다', async () => {
    const root = await project('   \n  ');
    const brief = await buildTakeoverBrief(briefInput(root, { appSnapshot: snapshot() }));
    const state = section(brief, '## 상태 메모');
    expect(state).toContain('### 앱 자동 상태 스냅샷');
    expect(state).toContain('HEAD_STATE.md: 아직 기록이 없거나 비어 있음');
  });

  it('스냅샷의 비밀값은 브리핑에서도 가려진다', async () => {
    const root = await project();
    const brief = await buildTakeoverBrief(briefInput(root, { appSnapshot: snapshot({ projectName: `비밀 ${SECRET}` }) }));
    expect(brief).not.toContain(SECRET);
  });

  it('Body 브리핑에는 스냅샷을 싣지 않는다', async () => {
    const root = await project();
    const brief = await buildTakeoverBrief(briefInput(root, {
      scope: 'Body', originalRoleKey: 'role-1', actingRoleKey: 'body-acting:role-1:claude', activeTaskId: 'TASK-001',
      originalReportPath: '_ai_hub/codex/reports/TASK-001_report.md', taskSummary: '요약', gitStatusShort: ' M a.ts', appSnapshot: snapshot(),
    }));
    expect(brief).not.toContain('앱 자동 상태 스냅샷');
  });

  it('크기가 한계에 닿으면 스냅샷도 줄어들되 상한·HEAD_RULES 원문·계약 리비전은 지킨다', async () => {
    const root = await project('상태 '.repeat(8_000));
    const big = snapshot({
      activeTasks: Array.from({ length: 10 }, (_, i) => ({ id: `TASK-${100 + i}`, ai: 'claude', status: '발행됨' })),
      roles: Array.from({ length: 24 }, (_, i) => ({ dept: `부서${i}`, cli: 'claude', rank: 'Body', state: 'IDLE_PROMPT' })),
    });
    const brief = await buildTakeoverBrief(briefInput(root, { appSnapshot: big, recentItems: turns(30, (i) => `긴 대화 ${i} ${'나'.repeat(20_000)}`), recentTurns: 30 }));
    expect(bytes(brief)).toBeLessThanOrEqual(BRIEF_MAX_BYTES);
    expect(brief.startsWith(HEAD_RULES_TEXT)).toBe(true);
    expect(brief).toContain('rev-3');
    expect(section(brief, '## 상태 메모')).toContain('### 앱 자동 상태 스냅샷');
  });
});

// ── 상한 상수 ────────────────────────────────────────────────────────────
describe('인계 브리핑 상한 40 KiB(DEC-143 · TASK-241)', () => {
  it('BRIEF_MAX_BYTES === 40 * 1024, 예전 이름은 같은 값의 별칭이다', () => {
    expect(BRIEF_MAX_KIB).toBe(40);
    expect(BRIEF_MAX_BYTES).toBe(40 * 1024);
    expect(HANDOVER_BRIEF_MAX_BYTES).toBe(BRIEF_MAX_BYTES);
  });

  it('큰 입력은 상한 안으로 절삭되고 마지막 줄이 상수에서 만든 안내 문구이며, HEAD_RULES 원문은 절삭·마스킹되지 않는다', async () => {
    const root = await project();
    const brief = await buildTakeoverBrief(briefInput(root, { recentItems: turns(30, (i) => `긴 대화 ${i} ${'나'.repeat(20_000)}`), recentTurns: 30 }));
    expect(bytes(brief)).toBeLessThanOrEqual(BRIEF_MAX_BYTES);
    expect(brief.trimEnd().split('\n').pop()).toBe(`[인계 브리핑은 ${BRIEF_MAX_KIB} KiB 상한에 따라 절삭됨]`);
    expect(brief.startsWith(HEAD_RULES_TEXT)).toBe(true);
    expect(brief).not.toContain('24 KiB');
    expect(brief).not.toContain('12 KiB');
  });

  it('brief-builder.ts에는 "12 KiB"·"24 KiB" 하드코딩이 없다(주석 제외)', () => {
    const source = readFileSync(path.resolve(__dirname, '../../../src/main/failover/brief-builder.ts'), 'utf8');
    const code = source.split('\n').filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).join('\n');
    expect(code).not.toMatch(/\b12 ?KiB|\b24 ?KiB|12_288|12288|24_576|24576/);
    expect(code).toContain('${BRIEF_MAX_KIB} KiB');
  });
});

// ── 서비스 연동 ──────────────────────────────────────────────────────────
describe('RoleFailoverService가 취임·복귀 브리핑에 스냅샷을 넣는다', () => {
  const ROLES: readonly ProjectRoleSpec[] = [
    { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
    { rank: 'Body', dept: '구현팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
  ];
  const PLANS = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' } as const;
  const quota = (cli: CliId): CliQuotaPayload => ({
    cli, detectedAt: '2026-12-17T09:00:00.000Z', installed: true, loggedIn: true, detectedPlan: 'pro', rawPlanLabel: null,
    fiveHour: { windowLabel: '5h', remainingPct: 80, usedPct: 20, resetsAt: null }, weekly: null, condition: 'fresh', source: 'cli-live', error: null,
  });

  function setup(appSnapshot?: (projectId: string) => Promise<HeadAppSnapshot | null>) {
    const roles = new Map([['role-0', { cli: 'claude' as CliId, acting: null as string | null }], ['role-1', { cli: 'codex' as CliId, acting: null as string | null }]]);
    const chat: RoleFailoverChat = {
      roleRuntime: (_p, roleKey) => {
        const role = roles.get(roleKey);
        return role === undefined ? null : { cli: role.cli, selection: null, sessionId: `s-${roleKey}`, state: 'IDLE_PROMPT', actingSessionKey: role.acting };
      },
      recentItems: async () => [],
      swapDriverInPlace: vi.fn(async (_p: string, roleKey: string, o) => { roles.get(roleKey)!.acting = o.actingSessionKey; return { ok: true, sessionId: `s-${roleKey}`, error: null }; }),
      restoreOriginalDriverInPlace: vi.fn(async (_p: string, roleKey: string) => { roles.get(roleKey)!.acting = null; return { status: 'returned' as const, sessionId: `s-${roleKey}`, error: null }; }),
    };
    const inputs: HandoverBriefInput[] = [];
    const onError = vi.fn();
    const snapshots = { claude: quota('claude'), codex: quota('codex'), agy: quota('agy'), copilot: quota('copilot') };
    const service = new RoleFailoverService({
      chat,
      getProject: async (id) => id === 'p1' ? { id: 'p1', name: 'DEMO', dirPath: os.tmpdir(), roles: ROLES, plans: PLANS } : null,
      settings: async () => ({}),
      quota: () => snapshots,
      isStopped: () => false,
      openProjects: () => ['p1'],
      pushRole: vi.fn(), onError,
      ...(appSnapshot === undefined ? {} : { appSnapshot }),
      buildTakeover: async (input) => { inputs.push(input); return '취임 브리핑'; },
      buildReturn: async (input) => { inputs.push(input); return '복귀 브리핑'; },
      now: () => new Date('2026-12-17T09:30:00.000Z'),
    });
    return { service, inputs, onError, chat };
  }

  it('Head 취임·복귀 입력에 최신 스냅샷이 실린다', async () => {
    const provider = vi.fn(async () => snapshot());
    const t = setup(provider);
    expect((await t.service.trigger({ projectId: 'p1', roleKey: 'role-0', candidateCli: 'agy' })).ok).toBe(true);
    expect((await t.service.returnRole({ projectId: 'p1', roleKey: 'role-0' })).ok).toBe(true);
    expect(t.inputs).toHaveLength(2);
    for (const input of t.inputs) expect(input.appSnapshot).toMatchObject({ projectName: '데모 프로젝트', openApprovals: 2 });
    expect(provider).toHaveBeenCalledTimes(2);
    expect(provider).toHaveBeenCalledWith('p1');
  });

  it('제공 함수가 없거나 null이거나 던져도 취임은 계속되고 예전 입력과 같다(던지면 오류 기록)', async () => {
    const none = setup();
    expect((await none.service.trigger({ projectId: 'p1', roleKey: 'role-0', candidateCli: 'agy' })).ok).toBe(true);
    expect('appSnapshot' in none.inputs[0]!).toBe(false);

    const nullish = setup(async () => null);
    expect((await nullish.service.trigger({ projectId: 'p1', roleKey: 'role-0', candidateCli: 'agy' })).ok).toBe(true);
    expect('appSnapshot' in nullish.inputs[0]!).toBe(false);

    const failing = setup(async () => { throw new Error('스냅샷 실패'); });
    expect((await failing.service.trigger({ projectId: 'p1', roleKey: 'role-0', candidateCli: 'agy' })).ok).toBe(true);
    expect('appSnapshot' in failing.inputs[0]!).toBe(false);
    expect(failing.onError.mock.calls.some(([scope]) => scope === 'failover.snapshot')).toBe(true);
  });
});
