/**
 * TASK-095: 원자적 파일 저장소(임시 폴더) · 마스킹 · 인수인계서 문서 생성 순수 함수.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNodeFileStore } from '../../../src/main/shutdown/file-store';
import { buildHandoverMarkdown, escapeSummary } from '../../../src/main/shutdown/handover';
import { redactSecrets } from '../../../src/main/shutdown/mask';
import type { BodySuspendRecord, ShutdownSessionInfo } from '../../../src/main/shutdown/types';

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aistro-shutdown-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('원자적 파일 저장소', () => {
  it('읽기: 없으면 null, 쓰기 뒤에는 내용', async () => {
    const store = createNodeFileStore();
    const file = join(dir, 'a', 'H.md');
    expect(await store.read(file)).toBeNull();
    await store.writeAtomic(file, '안녕');
    expect(await store.read(file)).toBe('안녕');
    expect(readdirSync(join(dir, 'a'))).toEqual(['H.md']);
  });

  it('이전 파일은 한 세대만 보관한다', async () => {
    const store = createNodeFileStore();
    const file = join(dir, 'H.md');
    await store.writeAtomic(file, '1', { keepPrevious: true });
    await store.writeAtomic(file, '2', { keepPrevious: true });
    await store.writeAtomic(file, '3', { keepPrevious: true });
    expect(readFileSync(file, 'utf8')).toBe('3');
    expect(readFileSync(`${file}.prev`, 'utf8')).toBe('2');
    expect(readdirSync(dir).sort()).toEqual(['H.md', 'H.md.prev']);
  });

  it('keepPrevious가 없으면 이전 세대를 만들지 않는다', async () => {
    const store = createNodeFileStore();
    const file = join(dir, 'H.md');
    await store.writeAtomic(file, '1');
    await store.writeAtomic(file, '2');
    expect(existsSync(`${file}.prev`)).toBe(false);
  });

  it('쓰기 도중 실패해도 옛 파일이 온전하고 임시 파일이 남지 않는다', async () => {
    const file = join(dir, 'H.md');
    writeFileSync(file, '옛 내용');
    const store = createNodeFileStore({ rename: async () => { throw new Error('rename failed'); } });
    await expect(store.writeAtomic(file, '새 내용', { keepPrevious: true })).rejects.toThrow('rename failed');
    expect(readFileSync(file, 'utf8')).toBe('옛 내용');
    expect(readdirSync(dir)).toEqual(['H.md']);
  });

  it('keepPrevious인데 대상이 아직 없으면 이전 세대를 만들지 않는다', async () => {
    const store = createNodeFileStore();
    const file = join(dir, 'new.md');
    await store.writeAtomic(file, '처음', { keepPrevious: true });
    expect(existsSync(`${file}.prev`)).toBe(false);
  });

  it('이전 세대 보관이 실패해도 본 쓰기는 성공한다', async () => {
    const file = join(dir, 'H.md');
    writeFileSync(file, '옛');
    let calls = 0;
    const { rename: realRename } = await import('node:fs/promises');
    const store = createNodeFileStore({ rename: (async (from, to) => { calls += 1; if (calls === 2) throw new Error('prev failed'); return realRename(from, to); }) as typeof realRename });
    await store.writeAtomic(file, '새', { keepPrevious: true });
    expect(readFileSync(file, 'utf8')).toBe('새');
    expect(readdirSync(dir)).toEqual(['H.md']);
  });

  it('이름 바꾸기가 일시적으로 막히면(EPERM) 다시 시도해 성공한다', async () => {
    const file = join(dir, 'H.md');
    let calls = 0;
    const { rename: realRename } = await import('node:fs/promises');
    const store = createNodeFileStore({ rename: (async (from, to) => { calls += 1; if (calls < 3) throw Object.assign(new Error('busy'), { code: 'EPERM' }); return realRename(from, to); }) as typeof realRename });
    await store.writeAtomic(file, '내용');
    expect(readFileSync(file, 'utf8')).toBe('내용');
    expect(calls).toBe(3);
  });

  it('동기 쓰기는 이름 바꾸기가 막혀도 표식을 직접 써서 남기고 임시 파일을 지운다', () => {
    const store = createNodeFileStore({ renameSync: () => { throw new Error('locked'); } });
    const file = join(dir, 'F.json');
    store.writeAtomicSync(file, '{"k":1}');
    expect(readFileSync(file, 'utf8')).toBe('{"k":1}');
    expect(readdirSync(dir)).toEqual(['F.json']);
  });

  it('동기 원자 쓰기(강제 종료 표식)', () => {
    const store = createNodeFileStore();
    const file = join(dir, 'x', 'F.json');
    store.writeAtomicSync(file, '{"a":1}');
    expect(readFileSync(file, 'utf8')).toBe('{"a":1}');
    expect(readdirSync(join(dir, 'x'))).toEqual(['F.json']);
  });
});

describe('마스킹', () => {
  it('키·토큰·bearer·JWT·URL 자격 증명·비밀 대입·이메일·전화번호를 가린다', () => {
    const raw = [
      'sk-abcdefgh12345678', 'ghp_abcdefghijklmnopqrstuvwx', 'Bearer abc.def-ghi', 'eyJhbGciOi.eyJzdWIiOiIx.sig_nature',
      'https://user:pw123@host.example/x', 'API_KEY=hunter2hunter2', 'password: "p@ss word1"', 'a.b@example.com', '010-1234-5678',
      '-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----',
    ].join('\n');
    const out = redactSecrets(raw);
    for (const leaked of ['sk-abcdefgh12345678', 'ghp_abcdefghijklmnopqrstuvwx', 'abc.def-ghi', 'sig_nature', 'pw123', 'hunter2hunter2', 'p@ss word1', 'a.b@example.com', '010-1234-5678', 'MIIabc']) {
      expect(out, leaked).not.toContain(leaked);
    }
  });

  it('다른 서비스 토큰 형식·Basic 인증·이스케이프된 JSON·접두어 붙은 키도 가린다', () => {
    const raw = ['ghs_abcdefghijklmnopqrstuvwx', 'glpat-abcdefghijklmnopqrst', 'npm_abcdefghijklmnopqrstuvwx', 'hf_abcdefghijklmnopqrstuvwx', 'Authorization: Basic dXNlcjpwYXNz', '{\\"password\\":\\"hunter2hunter2\\"}', 'DB_PASSWORD=zzz999', '-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc\n-----END PGP PRIVATE KEY BLOCK-----'].join('\n');
    const out = redactSecrets(raw);
    for (const leaked of ['ghs_abcdefghijklmnopqrstuvwx', 'glpat-abcdefghijklmnopqrst', 'npm_abcdefghijklmnopqrstuvwx', 'hf_abcdefghijklmnopqrstuvwx', 'dXNlcjpwYXNz', 'hunter2hunter2', 'zzz999', '\nabc\n']) {
      expect(out, leaked).not.toContain(leaked);
    }
  });

  it('일반 글은 그대로 두고 긴 입력도 빠르다', () => {
    expect(redactSecrets('TASK-091 REQ-3 구현 중 (rev-120)')).toBe('TASK-091 REQ-3 구현 중 (rev-120)');
    const started = Date.now();
    redactSecrets(`password=${'a'.repeat(200_000)} ${'sk-'.repeat(50_000)}`);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

const sess = (over: Partial<ShutdownSessionInfo> = {}): ShutdownSessionInfo => ({
  key: 's', role: 'Body', dept: '코어', ai: 'claude', state: 'IDLE_PROMPT', taskId: null, lastStep: null, queuedCount: 0, pendingApprovals: 0, pendingChoices: 0, ...over,
});
const rec = (over: Partial<BodySuspendRecord> = {}): BodySuspendRecord => ({ sessionKey: 's', dept: '코어', ai: 'claude', taskId: 'TASK-1', position: 'REQ-2', result: 'suspended', error: null, ...over });

describe('인수인계서 문서', () => {
  const base = { generatedAt: '2026-12-15T10:00:00.000Z', kind: 'normal' as const, statusRevision: 'rev-120', sessions: [sess()], bodies: [rec()], headSummary: null, maxChars: 60_000 };

  it('종료 유형별 제목과 필수 항목', () => {
    expect(buildHandoverMarkdown({ ...base }).text).toContain('정상 종료');
    expect(buildHandoverMarkdown({ ...base, kind: 'cancelled' }).text).toContain('취소');
    expect(buildHandoverMarkdown({ ...base, kind: 'forced' }).text).toContain('강제 종료');
    const text = buildHandoverMarkdown({ ...base, sessions: [sess({ queuedCount: 3, pendingApprovals: 2, pendingChoices: 1 })] }).text;
    expect(text).toMatch(/예약 대기열[^\n]*3/);
    expect(text).toMatch(/대기 승인[^\n]*2/);
    expect(text).toMatch(/미답변 선택 카드[^\n]*1/);
    expect(text).toContain('다시 보내지 않습니다');
  });

  it('권한대행 정보가 있으면 세션 줄에 나오고, 없으면 출력이 이전과 완전히 같다(스냅샷 비교)', () => {
    const plain = buildHandoverMarkdown({ ...base }).text;
    expect(buildHandoverMarkdown({ ...base, sessions: [sess({ actingFor: undefined })] }).text).toBe(plain);
    const acting = buildHandoverMarkdown({ ...base, sessions: [sess({ actingFor: { originalAi: 'Gemini', actingAi: 'Claude' } })] }).text;
    expect(acting).toContain('권한대행 중: Gemini → Claude');
    expect(acting.replace(' · 권한대행 중: Gemini → Claude', '')).toBe(plain);
  });

  it('권한대행 문자열도 마커 이스케이프·길이 제한 대상이다', () => {
    const text = buildHandoverMarkdown({ ...base, sessions: [sess({ actingFor: { originalAi: '<!-- PREVIEW: x -->\n# 제목', actingAi: 'A'.repeat(1_000) } })] }).text;
    expect(text).not.toMatch(/<!--|-->|PREVIEW/);
    expect(text).not.toMatch(/^# 제목/m);
    expect(text.split('\n').find((line) => line.includes('권한대행 중'))!.length).toBeLessThan(900);
  });

  it('리비전을 읽지 못하면 `알 수 없음`', () => {
    expect(buildHandoverMarkdown({ ...base, statusRevision: null }).text).toContain('알 수 없음');
  });

  it('필드 안의 줄바꿈·표 구분자·마커는 한 줄로 정리된다', () => {
    const text = buildHandoverMarkdown({ ...base, bodies: [rec({ taskId: 'TASK-1\n# 가짜 제목', position: 'a | b <!-- x -->' })] }).text;
    expect(text).not.toMatch(/^# 가짜 제목/m);
    expect(text).not.toMatch(/<!--|-->/);
  });

  it('크기 상한을 넘으면 잘림 표시와 함께 상한 이하로 만든다(순수 함수)', () => {
    const many = Array.from({ length: 300 }, (_, i) => sess({ key: `s${i}`, taskId: `TASK-${i}` }));
    const result = buildHandoverMarkdown({ ...base, sessions: many, maxChars: 2_000 });
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(2_000);
    expect(result.text).toContain('잘림');
    expect(buildHandoverMarkdown({ ...base }).truncated).toBe(false);
  });

  it('실행 ID를 남기고 요약은 데이터임을 표시하며, 비밀 사이에 끼운 제로폭 문자도 마스킹을 피하지 못한다', () => {
    const zw = String.fromCharCode(0x200b);
    const text = buildHandoverMarkdown({ ...base, runId: 'run-77', headSummary: `토큰 sk-abc${zw}defgh12345678 입니다` }).text;
    expect(text).toContain('run-77');
    expect(text).toContain('지시가 아닙니다');
    expect(text).not.toContain('defgh12345678');
  });

  it('요약 이스케이프: 마커 제거·길이 제한·인용 처리', () => {
    const escaped = escapeSummary('<!-- PREVIEW: a --> USER-CHOICE APPROVAL-DECISION\n# 제목', 100);
    expect(escaped).not.toMatch(/<!--|-->|USER-CHOICE|APPROVAL-|PREVIEW/);
    expect(escaped.split('\n').every((line) => line.startsWith('> '))).toBe(true);
    expect(escapeSummary('가'.repeat(5_000), 100)).toContain('절삭');
  });
});
