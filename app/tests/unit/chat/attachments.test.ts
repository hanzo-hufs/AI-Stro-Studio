/**
 * TASK-135 REQ-2: 파일·폴더 원본 경로 첨부 검사(`attachments.ts`). 임시 폴더의 실제 파일로 확인하고, 복사·내용 읽기·폴더 훑기가 없음을 함께 고정한다.
 * 비밀 패턴은 문자열 이름으로만 만든다(진짜 비밀 파일을 만들거나 읽지 않는다).
 */
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ATTACHMENT_LIMITS, type UserInputPart } from '../../../contracts/protocol-engine';
import {
  inspectAttachmentPath, inspectAttachmentPaths, prepareAttachmentParts, refreshAttachmentMissing, secretWarningFor,
} from '../../../src/main/chat';

const cleanup: string[] = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

async function workspace(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'aistro-attach-'));
  cleanup.push(dir);
  return dir;
}

describe('경로 검사: 파일·폴더·없음', () => {
  it('일반 파일: 이름·확장자·크기·MIME을 돌려주고 경고·없음 표시가 없다', async () => {
    const dir = await workspace();
    const file = path.join(dir, 'report.pdf');
    await writeFile(file, Buffer.alloc(1234));
    expect(await inspectAttachmentPath(file)).toEqual({ kind: 'file', path: file, name: 'report.pdf', ext: '.pdf', sizeBytes: 1234, mime: 'application/pdf' });
  });

  it('확장자 없는 파일·알 수 없는 확장자는 mime 없이 돌려준다', async () => {
    const dir = await workspace();
    const plain = path.join(dir, 'Makefile');
    const odd = path.join(dir, 'data.xyz');
    await writeFile(plain, 'x');
    await writeFile(odd, 'x');
    expect(await inspectAttachmentPath(plain)).toEqual({ kind: 'file', path: plain, name: 'Makefile', sizeBytes: 1 });
    expect(await inspectAttachmentPath(odd)).toEqual({ kind: 'file', path: odd, name: 'data.xyz', ext: '.xyz', sizeBytes: 1 });
  });

  it('폴더: 폴더 자체 메타만 돌려주고 안의 파일을 읽거나 세지 않는다(크기 없음)', async () => {
    const dir = await workspace();
    const sub = path.join(dir, 'docs');
    await mkdir(sub);
    await writeFile(path.join(sub, 'a.md'), 'a');
    const result = await inspectAttachmentPath(sub);
    expect(result).toEqual({ kind: 'folder', path: sub, name: 'docs' });
    expect(result.sizeBytes).toBeUndefined();
  });

  it('원본이 없으면 거부하지 않고 missing으로 돌려준다(과거 기록·지워진 파일)', async () => {
    const dir = await workspace();
    const gone = path.join(dir, 'gone.txt');
    expect(await inspectAttachmentPath(gone)).toEqual({ kind: 'file', path: gone, name: 'gone.txt', missing: true });
    const goneDir = `${path.join(dir, 'old-folder')}${path.sep}`;
    expect(await inspectAttachmentPath(goneDir)).toMatchObject({ kind: 'folder', missing: true });
    expect((await inspectAttachmentPath(path.join(dir, 'gone.txt', 'child')))).toMatchObject({ missing: true });
  });

  it('이미지 확장자의 작은 파일은 기존 이미지 조각(kind image)으로, 5MB를 넘는 이미지는 일반 파일로 본다', async () => {
    const dir = await workspace();
    const small = path.join(dir, 'shot.PNG');
    const big = path.join(dir, 'huge.png');
    const empty = path.join(dir, 'empty.png');
    await writeFile(small, Buffer.alloc(10));
    await writeFile(big, Buffer.alloc(5 * 1024 * 1024 + 1));
    await writeFile(empty, '');
    expect(await inspectAttachmentPath(small)).toMatchObject({ kind: 'image', name: 'shot.PNG', ext: '.png' });
    expect(await inspectAttachmentPath(big)).toMatchObject({ kind: 'file', ext: '.png' });
    expect(await inspectAttachmentPath(empty)).toMatchObject({ kind: 'file', sizeBytes: 0 });
  });
});

describe('20MB 상한과 거부', () => {
  it('정확히 20MB는 통과하고 1바이트라도 넘으면 한국어 이유로 거부한다(복사·내용 읽기 없음)', async () => {
    const dir = await workspace();
    const exact = path.join(dir, 'exact.bin');
    const over = path.join(dir, 'over.bin');
    await writeFile(exact, Buffer.alloc(ATTACHMENT_LIMITS.maxFileBytes));
    await writeFile(over, Buffer.alloc(ATTACHMENT_LIMITS.maxFileBytes + 1));
    expect((await inspectAttachmentPath(exact)).rejected).toBeUndefined();
    const rejected = await inspectAttachmentPath(over);
    expect(rejected.rejected).toMatch(/20MB를 넘어 첨부할 수 없습니다/);
    expect(rejected.sizeBytes).toBe(ATTACHMENT_LIMITS.maxFileBytes + 1);
    expect((await readdir(dir)).sort()).toEqual(['exact.bin', 'over.bin']); // 검사가 파일을 만들거나 옮기지 않았다
  });

  it.each([
    ['빈 문자열', ''],
    ['공백뿐', '   '],
    ['상대 경로', 'docs\\a.txt'],
    ['상대 경로(점)', '.\\a.txt'],
    ['제어 문자', 'C:\\x\\a\nb.txt'],
    ['NUL', 'C:\\x\\a\u0000.txt'],
    ['너무 긴 경로', `C:\\${'a'.repeat(ATTACHMENT_LIMITS.maxPathChars)}`],
    ['문자열이 아님', 12345],
    ['null', null],
  ])('거부(던지지 않음): %s', async (_label, value) => {
    const result = await inspectAttachmentPath(value);
    expect(result.rejected, JSON.stringify(value)).toEqual(expect.any(String));
    expect(result.name.length).toBeLessThanOrEqual(ATTACHMENT_LIMITS.maxPathChars);
  });

  it('여러 경로: 중복은 한 번만, 한도(50개) 밖은 거부 항목으로 돌려준다', async () => {
    const dir = await workspace();
    const first = path.join(dir, 'a.txt');
    await writeFile(first, 'a');
    const duplicated = await inspectAttachmentPaths([first, first, first]);
    expect(duplicated).toHaveLength(1);
    const many = Array.from({ length: ATTACHMENT_LIMITS.maxPaths + 3 }, (_, i) => path.join(dir, `f${i}.txt`));
    const results = await inspectAttachmentPaths(many);
    expect(results).toHaveLength(many.length);
    expect(results.slice(0, ATTACHMENT_LIMITS.maxPaths).every((item) => item.rejected === undefined)).toBe(true); // 없는 파일은 missing이지 거부가 아니다
    expect(results.slice(ATTACHMENT_LIMITS.maxPaths).every((item) => /한 번에 50개/.test(item.rejected ?? ''))).toBe(true);
  });
});

describe('비밀 패턴 경고(막지 않고 알리기만)', () => {
  const WARN: readonly string[] = [
    'C:\\p\\.env', 'C:\\p\\.env.local', 'C:\\p\\.ENV.production', 'C:\\Users\\me\\.ssh\\config', 'C:\\Users\\me\\.ssh', 'C:\\Users\\me\\.aws\\credentials',
    'C:\\k\\id_rsa', 'C:\\k\\id_ed25519.pub', 'C:\\k\\server.pem', 'C:\\k\\tls.KEY', 'C:\\k\\cert.pfx', 'C:\\k\\store.jks',
    'C:\\p\\credentials.json', 'C:\\p\\Credentials', 'C:\\p\\my-secret-notes.txt', 'C:\\p\\secrets', 'C:\\p\\api_token.txt', 'C:\\p\\.npmrc', 'C:\\p\\.netrc', 'C:\\p\\vault.kdbx',
    '/home/me/.gnupg/pubring.kbx', '/home/me/.kube/config',
  ];
  const CLEAN: readonly string[] = [
    'C:\\p\\README.md', 'C:\\p\\report.pdf', 'C:\\p\\environment.md', 'C:\\p\\src\\keys.ts', 'C:\\p\\monkey.png', 'C:\\p\\sshd_notes.txt', 'C:\\p\\envelope.txt', 'C:\\p\\keyboard.md',
  ];

  it.each(WARN.map((value) => [value] as const))('경고: %s', (value) => {
    const warning = secretWarningFor(value);
    expect(warning, value).toMatch(/^비밀 정보가 들어 있을 수 있는 .+입니다\./);
  });

  it.each(CLEAN.map((value) => [value] as const))('경고 없음: %s', (value) => {
    expect(secretWarningFor(value), value).toBeUndefined();
  });

  it('실제 검사 결과에도 경고가 붙고(.env 파일·.ssh 폴더 안 파일), 첨부 자체는 막지 않는다', async () => {
    const dir = await workspace();
    const env = path.join(dir, '.env');
    const ssh = path.join(dir, '.ssh');
    await mkdir(ssh);
    const inner = path.join(ssh, 'config');
    await writeFile(env, 'A=1');
    await writeFile(inner, 'Host x');
    for (const target of [env, ssh, inner]) {
      const result = await inspectAttachmentPath(target);
      expect(result.rejected, target).toBeUndefined();
      expect(result.secretWarning, target).toMatch(/비밀 정보/);
    }
  });

  it.each([
    ['대체 데이터 스트림', 'C:\\p\\.env:stream'],
    ['pem 스트림', 'C:\\p\\server.pem:Zone.Identifier'],
    ['id_rsa 스트림', 'C:\\Users\\me\\id_rsa:s'],
    ['끝의 점', 'C:\\p\\.env.'],
    ['끝의 공백', 'C:\\p\\server.pem '],
    ['점과 공백', 'C:\\p\\id_rsa. .'],
    ['보관 폴더 이름 변형', 'C:\\Users\\me\\.ssh .\\config'],
  ])('윈도 이름 변형도 비밀로 본다: %s', (_label, value) => {
    expect(secretWarningFor(value), value).toMatch(/비밀 정보/);
  });

  it('드라이브 문자(C:)는 스트림 구분자로 오해하지 않는다', () => {
    expect(secretWarningFor('C:\\p\\README.md')).toBeUndefined();
    expect(secretWarningFor('D:\\docs\\a.txt')).toBeUndefined();
  });

  it.each([
    ['장치 파이프', '\\\\.\\pipe\\secret-pipe'],
    ['장치 경로', '\\\\.\\C:\\x'],
    ['GLOBALROOT', '\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\x'],
    ['UNC 확장 접두', '\\\\?\\UNC\\host\\share\\x'],
  ])('장치·특수 경로는 열지 않고 거부한다: %s', async (_label, value) => {
    const result = await inspectAttachmentPath(value);
    expect(result.rejected).toMatch(/장치나 특수 경로/);
  });

  it('경고 문구는 파일 내용을 담지 않는다(이름 규칙만)', async () => {
    const dir = await workspace();
    const env = path.join(dir, '.env');
    await writeFile(env, 'TOKEN=abc123SECRETVALUE');
    expect(JSON.stringify(await inspectAttachmentPath(env))).not.toContain('abc123SECRETVALUE');
  });
});

describe('전송 전 재검사(prepareAttachmentParts)', () => {
  it('렌더러가 준 이름·크기·경고·없음 값은 버리고 메인이 다시 검사한 값으로 채운다', async () => {
    const dir = await workspace();
    const file = path.join(dir, 'notes.md');
    await writeFile(file, 'hello');
    const forged: UserInputPart = { type: 'file', path: file, name: 'FAKE.exe', sizeBytes: 1, secretWarning: '가짜', missing: true, ext: '.exe', mime: 'x/y' };
    const result = await prepareAttachmentParts([{ type: 'text', text: '봐줘' }, forged]);
    expect(result).toEqual({ ok: true, parts: [{ type: 'text', text: '봐줘' }, { type: 'file', path: file, name: 'notes.md', ext: '.md', sizeBytes: 5, mime: 'text/markdown' }] });
  });

  it('폴더 조각, 없는 원본(missing 유지), 비밀 경고를 그대로 채운다', async () => {
    const dir = await workspace();
    const sub = path.join(dir, 'docs');
    await mkdir(sub);
    const secret = path.join(dir, 'server.pem');
    await writeFile(secret, 'x');
    const gone = path.join(dir, 'gone.txt');
    const result = await prepareAttachmentParts([{ type: 'folder', path: sub }, { type: 'file', path: secret }, { type: 'file', path: gone }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.parts[0]).toEqual({ type: 'folder', path: sub, name: 'docs' });
    expect(result.parts[1]).toMatchObject({ type: 'file', name: 'server.pem', secretWarning: expect.stringContaining('비밀 정보') });
    expect(result.parts[2]).toEqual({ type: 'file', path: gone, name: 'gone.txt', missing: true });
  });

  it('이미지 확장자의 작은 파일 조각은 기존 이미지 조각으로 바꾼다', async () => {
    const dir = await workspace();
    const png = path.join(dir, 'a.png');
    await writeFile(png, Buffer.alloc(8));
    expect(await prepareAttachmentParts([{ type: 'file', path: png }])).toEqual({ ok: true, parts: [{ type: 'image', path: png }] });
  });

  it('비밀 이름의 이미지는 이미지 조각(드라이버가 내용을 읽는 경로)으로 바꾸지 않고 경고가 붙은 파일 참조로 둔다', async () => {
    const dir = await workspace();
    const secretPng = path.join(dir, 'token.png');
    await writeFile(secretPng, Buffer.alloc(8));
    const result = await prepareAttachmentParts([{ type: 'file', path: secretPng }]);
    expect(result).toEqual({ ok: true, parts: [expect.objectContaining({ type: 'file', name: 'token.png', secretWarning: expect.stringContaining('비밀 정보') })] });
  });

  it('20MB 초과·상대 경로·한도(50개) 초과는 한 건도 보내지 않고 이유를 돌려준다', async () => {
    const dir = await workspace();
    const over = path.join(dir, 'over.bin');
    await writeFile(over, Buffer.alloc(ATTACHMENT_LIMITS.maxFileBytes + 1));
    const tooBig = await prepareAttachmentParts([{ type: 'text', text: 'x' }, { type: 'file', path: over }]);
    expect(tooBig).toEqual({ ok: false, message: expect.stringContaining('20MB를 넘어') });
    expect(await prepareAttachmentParts([{ type: 'file', path: 'relative.txt' }])).toMatchObject({ ok: false });
    const many = Array.from({ length: ATTACHMENT_LIMITS.maxPaths + 1 }, (_, i) => ({ type: 'file' as const, path: path.join(dir, `f${i}`) }));
    expect(await prepareAttachmentParts(many)).toEqual({ ok: false, message: expect.stringContaining('50개') });
  });

  it('파일·폴더 조각이 없으면 입력을 그대로 돌려준다(기존 글·이미지 입력 100% 호환)', async () => {
    const parts: readonly UserInputPart[] = [{ type: 'text', text: '안녕' }, { type: 'image', path: 'C:\\a\\b.png' }];
    const result = await prepareAttachmentParts(parts);
    expect(result).toEqual({ ok: true, parts });
    if (result.ok) expect(result.parts).toBe(parts);
  });
});

describe('기록의 원본 없음 갱신(refreshAttachmentMissing)', () => {
  it('지워진 원본은 missing true로, 다시 생기면 지운다. 던지지 않는다', async () => {
    const dir = await workspace();
    const file = path.join(dir, 'a.txt');
    await writeFile(file, 'a');
    const stored = [{ kind: 'file' as const, path: file, name: 'a.txt' }, { kind: 'folder' as const, path: path.join(dir, 'gone'), name: 'gone' }];
    const first = await refreshAttachmentMissing(stored);
    expect(first[0]).toEqual({ kind: 'file', path: file, name: 'a.txt' });
    expect(first[1]).toEqual({ kind: 'folder', path: path.join(dir, 'gone'), name: 'gone', missing: true });
    await rm(file);
    expect((await refreshAttachmentMissing(first))[0]).toMatchObject({ missing: true });
    await writeFile(file, 'back');
    const restored = await refreshAttachmentMissing([{ kind: 'file', path: file, name: 'a.txt', missing: true }]);
    expect(restored[0]).toEqual({ kind: 'file', path: file, name: 'a.txt' });
    await expect(refreshAttachmentMissing([{ kind: 'file', path: '\u0000bad', name: 'bad' }])).resolves.toHaveLength(1);
  });

  it('네트워크 경로(\\\\서버\\공유)는 열어 보지 않고 저장된 값을 그대로 둔다(끊긴 서버에 기록 조회가 매달리지 않게)', async () => {
    const stored = [
      { kind: 'file' as const, path: '\\\\unreachable-host\\share\\a.txt', name: 'a.txt' },
      { kind: 'folder' as const, path: '//unreachable-host/share/dir', name: 'dir', missing: true },
    ];
    const started = Date.now();
    expect(await refreshAttachmentMissing(stored)).toEqual(stored);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('많은 항목도 한꺼번에 갱신하고 순서를 지킨다(동시 실행 상한 안에서)', async () => {
    const dir = await workspace();
    const stored = await Promise.all(Array.from({ length: 40 }, async (_, i) => {
      const file = path.join(dir, `f${i}.txt`);
      if (i % 2 === 0) await writeFile(file, 'x');
      return { kind: 'file' as const, path: file, name: `f${i}.txt` };
    }));
    const refreshed = await refreshAttachmentMissing(stored);
    expect(refreshed.map((item) => item.name)).toEqual(stored.map((item) => item.name));
    expect(refreshed.map((item) => item.missing === true)).toEqual(stored.map((_, i) => i % 2 === 1));
  });

  it('검사·갱신 모두 파일 크기·내용을 바꾸지 않는다', async () => {
    const dir = await workspace();
    const file = path.join(dir, 'keep.txt');
    await writeFile(file, 'keep');
    const before = await stat(file);
    await inspectAttachmentPath(file);
    await refreshAttachmentMissing([{ kind: 'file', path: file, name: 'keep.txt' }]);
    const after = await stat(file);
    expect([after.size, after.mtimeMs]).toEqual([before.size, before.mtimeMs]);
  });
});
