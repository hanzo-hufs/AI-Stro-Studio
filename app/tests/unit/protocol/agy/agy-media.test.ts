import { describe, expect, it } from 'vitest';
import { AGY_MEDIA_EXTENSIONS, agyBrainDir, extractAgyMediaLinks } from '../../../../src/main/protocol/drivers/agy-media';
import { AGY_CWD, AGY_HOME, SESSION_A, SESSION_B, brainImagePath, brainImageUri, imageLinkText } from '../../../fixtures/protocol/agy/wire-samples';

const WIN = { homeDir: AGY_HOME, platform: 'win32' as const };

function extract(text: string, sessionId = SESSION_A, cwd = AGY_CWD) {
  return extractAgyMediaLinks(text, sessionId, cwd, WIN);
}

describe('extractAgyMediaLinks — NanoBanana 링크 추출(REQ-2)', () => {
  it('실측 모양의 brain 링크에서 로컬 절대 경로와 MIME을 얻는다', () => {
    expect(extract(imageLinkText(SESSION_A))).toEqual([
      { path: brainImagePath(SESSION_A), mime: 'image/jpeg', root: 'brain' },
    ]);
  });

  it('허용 확장자 6종만 받고 MIME을 붙인다(대소문자 무시)', () => {
    expect(AGY_MEDIA_EXTENSIONS).toEqual(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
    const names = ['a.png', 'b.jpg', 'c.jpeg', 'd.webp', 'e.gif', 'f.svg', 'G.PNG'];
    const text = names.map((name) => `[${name}](${brainImageUri(SESSION_A, name)})`).join(' ');
    expect(extract(text).map((link) => link.mime)).toEqual([
      'image/png',
      'image/jpeg',
      'image/jpeg',
      'image/webp',
      'image/gif',
      'image/svg+xml',
      'image/png',
    ]);
  });

  it('이미지가 아닌 확장자는 버린다', () => {
    const names = ['run.exe', 'note.txt', 'shot.png.exe', 'noext', 'script.ps1', 'page.html'];
    const text = names.map((name) => `[${name}](${brainImageUri(SESSION_A, name)})`).join('\n');
    expect(extract(text)).toEqual([]);
  });

  it('다른 대화 ID의 brain 폴더는 받지 않는다', () => {
    expect(extract(imageLinkText(SESSION_B))).toEqual([]);
  });

  it('프로젝트 작업 폴더 안의 이미지는 받는다', () => {
    expect(extract('[chart](file:///C:/work/cwd/out/chart.png)')).toEqual([
      { path: 'C:\\work\\cwd\\out\\chart.png', mime: 'image/png', root: 'cwd' },
    ]);
  });

  it('경로 탈출(`..`, 인코딩한 `..`, 인코딩한 역슬래시)을 막는다', () => {
    const attempts = [
      `[x](file:///C:/Users/tester/.gemini/antigravity-cli/brain/${SESSION_A}/../${SESSION_B}/x.png)`,
      '[x](file:///C:/work/cwd/../secret.png)',
      '[x](file:///C:/work/cwd/%2e%2e/secret.png)',
      '[x](file:///C:/work/cwd/%2E%2E%2Fsecret.png)',
      '[x](file:///C:/work/cwd/sub%5C..%5C..%5Csecret.png)',
    ];
    for (const text of attempts) expect(extract(text), text).toEqual([]);
  });

  it('작업 폴더·brain 폴더 밖(시스템 폴더, 홈의 다른 폴더)은 막는다', () => {
    const attempts = [
      '[x](file:///C:/Windows/System32/x.png)',
      '[x](file:///C:/Users/tester/Pictures/x.png)',
      '[x](file:///C:/Users/tester/.gemini/antigravity-cli/brain/x.png)',
      `[x](file:///C:/Users/other/.gemini/antigravity-cli/brain/${SESSION_A}/x.png)`,
      '[x](file:///D:/work/cwd/x.png)',
    ];
    for (const text of attempts) expect(extract(text), text).toEqual([]);
  });

  it('원격 호스트(UNC)·다른 스킴·대체 데이터 스트림·NUL은 막는다', () => {
    const attempts = [
      '[x](file://server/share/x.png)',
      '[x](https://example.com/x.png)',
      '[x](http://localhost/C:/work/cwd/x.png)',
      '[x](file:///C:/work/cwd/a:b.png)',
      '[x](file:///C:/work/cwd/a%00.png)',
      '[x](file:///C:/work/cwd/a.png?x=1)',
      '[x](file:///C:/work/cwd/%E0%A4%A.png)',
    ];
    for (const text of attempts) expect(extract(text), text).toEqual([]);
  });

  it('`file://localhost/`는 로컬로 본다', () => {
    expect(extract('[x](file://localhost/C:/work/cwd/x.png)')).toEqual([{ path: 'C:\\work\\cwd\\x.png', mime: 'image/png', root: 'cwd' }]);
  });

  it('퍼센트 인코딩(공백)을 풀고, 같은 경로는 한 번만 돌려준다(Windows는 대소문자 무시)', () => {
    const text = [
      '[a](file:///C:/work/cwd/my%20chart.png)',
      '[b](file:///C:/work/cwd/my%20chart.png)',
      '[c](file:///c:/WORK/cwd/My%20Chart.PNG)',
      '![d](file:///C:/work/cwd/second.webp)',
    ].join(' ');
    expect(extract(text)).toEqual([
      { path: 'C:\\work\\cwd\\my chart.png', mime: 'image/png', root: 'cwd' },
      { path: 'C:\\work\\cwd\\second.webp', mime: 'image/webp', root: 'cwd' },
    ]);
  });

  it('대화 ID가 UUID가 아니면 brain 링크는 받지 않고 작업 폴더 링크만 받는다', () => {
    const text = `${imageLinkText(SESSION_A)} [c](file:///C:/work/cwd/c.png)`;
    expect(extractAgyMediaLinks(text, '../evil', AGY_CWD, WIN).map((link) => link.root)).toEqual(['cwd']);
    expect(extractAgyMediaLinks(text, '', AGY_CWD, WIN).map((link) => link.root)).toEqual(['cwd']);
  });

  it('작업 폴더가 절대 경로가 아니면 작업 폴더 링크는 받지 않는다', () => {
    const text = `${imageLinkText(SESSION_A)} [c](file:///C:/work/cwd/c.png)`;
    expect(extractAgyMediaLinks(text, SESSION_A, 'work\\cwd', WIN).map((link) => link.root)).toEqual(['brain']);
  });

  it('작업 폴더가 드라이브·파일 시스템 루트면 작업 폴더 링크는 받지 않는다(리뷰 LOW-5)', () => {
    expect(extractAgyMediaLinks('[x](file:///C:/Windows/x.png)', SESSION_A, 'C:\\', WIN)).toEqual([]);
    expect(extractAgyMediaLinks(imageLinkText(SESSION_A), SESSION_A, 'C:\\', WIN).map((link) => link.root)).toEqual(['brain']);
    expect(extractAgyMediaLinks('[x](file:///etc/x.png)', SESSION_A, '/', { homeDir: '/home/tester', platform: 'linux' })).toEqual([]);
  });

  it('POSIX 경로도 같은 규칙으로 다룬다', () => {
    const posix = { homeDir: '/home/tester', platform: 'linux' as const };
    const text = [
      `[a](file:///home/tester/.gemini/antigravity-cli/brain/${SESSION_A}/a.png)`,
      '[b](file:///srv/project/b.gif)',
      '[c](file:///C:/work/cwd/c.png)',
      '[d](file:///etc/passwd.png)',
    ].join(' ');
    expect(extractAgyMediaLinks(text, SESSION_A, '/srv/project', posix)).toEqual([
      { path: `/home/tester/.gemini/antigravity-cli/brain/${SESSION_A}/a.png`, mime: 'image/png', root: 'brain' },
      { path: '/srv/project/b.gif', mime: 'image/gif', root: 'cwd' },
    ]);
  });

  it('brain 폴더 경로를 만든다', () => {
    expect(agyBrainDir(AGY_HOME, SESSION_A, 'win32')).toBe(`${AGY_HOME}\\.gemini\\antigravity-cli\\brain\\${SESSION_A}`);
    expect(agyBrainDir('/home/tester', SESSION_A, 'linux')).toBe(`/home/tester/.gemini/antigravity-cli/brain/${SESSION_A}`);
  });

  it('링크가 없거나 깨진 본문에서는 빈 배열이고, 긴 입력에서도 오래 걸리지 않는다', () => {
    expect(extract('')).toEqual([]);
    expect(extract('[x](file:///C:/work/cwd/x.png')).toEqual([]);
    const hostile = '['.repeat(200_000) + '](file:///' + 'a'.repeat(300_000);
    const started = Date.now();
    expect(extract(hostile)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
