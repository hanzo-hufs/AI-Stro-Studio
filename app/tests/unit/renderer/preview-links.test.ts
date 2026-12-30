import { describe, expect, it } from 'vitest';
import {
  claimAutoPreview,
  parsePreviewAutoOpenKeys,
  parsePreviewLinks,
  previewReadFailureText,
  previewAutoOpenKey,
  serializePreviewAutoOpenKeys,
  shouldAutoOpenPreview,
} from '../../../src/renderer/logic/preview-links';

describe('preview-links', () => {
  it('파싱한 PREVIEW 경로는 자동 열기 대상으로 표시하고 주석은 본문에서 숨긴다', () => {
    const parsed = parsePreviewLinks('시안입니다.\n<!-- PREVIEW: ./out/demo.html -->\n확인해 주세요.');

    expect(parsed.links).toEqual([{ path: './out/demo.html', kind: 'web', automatic: true, featured: true }]);
    expect(parsed.markdown).not.toContain('PREVIEW');
  });

  it('코드 펜스 안 PREVIEW 주석은 처리하거나 경로 버튼으로 노출하지 않는다', () => {
    const parsed = parsePreviewLinks('```md\n<!-- PREVIEW: fenced.html -->\n```');
    expect(parsed.links).toEqual([]);
    expect(parsed.markdown).toContain('PREVIEW');
  });

  it('본문의 백틱·마크다운 링크·일반 상대 경로를 중복 없이 감지한다', () => {
    const parsed = parsePreviewLinks('`draft one.md` [PNG](./img/design.png) 결과: ./report.pdf');
    expect(parsed.links.map((link) => [link.path, link.kind, link.automatic])).toEqual([
      ['draft one.md', 'markdown', false],
      ['./img/design.png', 'image', false],
      ['./report.pdf', 'pdf', false],
    ]);
  });

  // TASK-162: 신규 3종(video·audio·text)과 html·pdf 확장자를 PREVIEW 주석과 본문 모두에서 인식한다.
  it.each([
    ['media/demo.mp4', 'video'],
    ['media/voice.mp3', 'audio'],
    ['data/result.json', 'text'],
    ['notes/memo.txt', 'text'],
    ['out/index.html', 'web'],
    ['out/spec.pdf', 'pdf'],
    ['media/take.WEBM', 'video'],
    ['media/theme.flac', 'audio'],
    ['logs/run.log', 'text'],
  ] as const)('%s 경로는 %s 종류로 인식한다(주석·본문)', (path, kind) => {
    expect(parsePreviewLinks(`<!-- PREVIEW: ${path} -->`).links).toEqual([{ path, kind, automatic: true, featured: true }]);
    expect(parsePreviewLinks(`결과는 ${path} 입니다.`).links).toEqual([{ path, kind, automatic: false, featured: false }]);
  });

  it('모르는 확장자와 URL은 여전히 링크로 만들지 않는다(DEC-430: 드라이브 절대 경로는 허용)', () => {
    expect(parsePreviewLinks('<!-- PREVIEW: media/demo.exe -->').links).toEqual([]);
    expect(parsePreviewLinks('<!-- PREVIEW: https://example.com/demo.mp4 -->').links).toEqual([]);
    expect(parsePreviewLinks('<!-- PREVIEW: C:\\media\\demo.exe -->').links).toEqual([]);
  });

  it.each([
    ['/tmp/design.png', '절대 경로'],
    ['C:design.png', '드라이브 상대 경로'],
    ['javascript:alert(1)//x.png', 'javascript 스킴'],
    ['data:image/png;base64,AAAA', 'data 스킴'],
    ['file://server/share/design.png', 'file 호스트(UNC)'],
    ['file:///etc/design.png', 'file POSIX'],
    ['file:///C:/a/%2e%2e/design.png', '인코딩된 상위 경로'],
    ['file:///C:/a/%00.png', '인코딩된 제어 문자'],
    ['C:\\a\\..\\design.png', '드라이브 상위 경로'],
    ['\\\\server\\share\\design.png', 'UNC 경로'],
    ['../secret/design.png', '상위 경로'],
    ['https://example.com/design.png', 'URL'],
    ['bad\u0000name.png', '제어 문자'],
    [`${'a'.repeat(513)}.png`, '512자 초과'],
  ])('%s 경로는 거부한다 (%s)', (path) => {
    expect(parsePreviewLinks(`<!-- PREVIEW: ${path} -->`).links).toEqual([]);
  });

  it('한 메시지의 PREVIEW 표시를 최대 세 개로 제한한다', () => {
    const parsed = parsePreviewLinks([
      '<!-- PREVIEW: one.html -->',
      '<!-- PREVIEW: two.md -->',
      '<!-- PREVIEW: three.png -->',
      '<!-- PREVIEW: four.pdf -->',
    ].join('\n'));

    expect(parsed.links).toHaveLength(3);
    expect(parsed.links.every((link) => link.automatic)).toBe(true);
  });

  it('자동 PREVIEW 표시 상한은 본문 경로의 프리뷰 버튼을 제한하지 않는다', () => {
    const parsed = parsePreviewLinks('one.png two.png three.png four.png');
    expect(parsed.links).toHaveLength(4);
  });

  it('자동 열기 기록을 세션·턴·경로 조합으로 중복 방지하고 저장 후 복원한다', () => {
    const key = previewAutoOpenKey('project', 'role-0', 'turn-2', 'draft.html');
    const seen = parsePreviewAutoOpenKeys(serializePreviewAutoOpenKeys(new Set([key])));

    expect(claimAutoPreview(seen, key)).toBe(false);
    expect(claimAutoPreview(seen, previewAutoOpenKey('project', 'role-0', 'turn-3', 'draft.html'))).toBe(true);
  });

  it('자동 열기는 현재 보이는 세션의 프리뷰 창이 비어 있을 때만 허용한다', () => {
    expect(shouldAutoOpenPreview('role-0', 'session', ['role-0'], false, false)).toBe(true);
    expect(shouldAutoOpenPreview('role-0', 'office', ['role-0'], false, false)).toBe(false);
    expect(shouldAutoOpenPreview('role-1', 'session', ['role-0'], false, false)).toBe(false);
    expect(shouldAutoOpenPreview('role-0', 'session', ['role-0'], true, false)).toBe(false);
    expect(shouldAutoOpenPreview('role-0', 'session', ['role-0'], false, true)).toBe(false);
  });

  it('프리뷰 읽기 거부·부재·용량 초과를 쉬운 한국어로 설명한다', () => {
    expect(previewReadFailureText('not-allowed')).toContain('허용 경로 밖');
    expect(previewReadFailureText('not-found')).toContain('파일을 찾을 수');
    expect(previewReadFailureText('too-large')).toContain('크기 상한');
    expect(previewReadFailureText('unknown')).toContain('파일을 읽지 못했습니다');
  });

  it('Chromium 내장 뷰 실패 사유 4종을 쉬운 한국어로 설명하고, 서로 다른 문장이다', () => {
    const texts = ['invalid-bounds', 'url-not-allowed', 'load-failed', 'not-wired'].map(previewReadFailureText);
    expect(texts[0]).toContain('영역');
    expect(texts[1]).toContain('허용되지 않은 주소');
    expect(texts[2]).toContain('불러오지 못했습니다');
    expect(texts[3]).toContain('연결되지 않았습니다');
    expect(new Set(texts).size).toBe(4);
    for (const text of texts) expect(text).not.toContain('파일을 읽지 못했습니다'); // 일반 문구로 새지 않는다
  });

  // TASK-255(DEC-430): file:/// URL·Windows 드라이브 절대 경로 허용, 마크다운 링크는 대상 경로만 추출한다.
  describe('DEC-430 file URL · 드라이브 경로 · 링크 대상 우선', () => {
    const TARGET = 'C:/Work/sample-repo/docs/design/v1.4/work-tree-discussions-draft.html';
    const paths = (md: string) => parsePreviewLinks(md).links.map((link) => link.path);

    it('[라벨.html](file:///C:/...) → 링크 대상 1건만, 베어 라벨은 후보가 아니다', () => {
      const md = `[work-tree-discussions-draft.html](file:///${TARGET})`;
      expect(paths(md)).toEqual([TARGET]);
      expect(parsePreviewLinks(md).links[0]).toEqual({ path: TARGET, kind: 'web', automatic: false, featured: true });
    });

    it('%20 디코딩과 #L10-L20 조각 제거', () => {
      expect(paths('[a](file:///C:/My%20Docs/spec.md#L10-L20)')).toEqual(['C:/My Docs/spec.md']);
      expect(paths('<!-- PREVIEW: file:///C:/My%20Docs/spec.md#L3 -->')).toEqual(['C:/My Docs/spec.md']);
    });

    it('C:\\ · C:/ 드라이브 절대 경로를 허용한다(백틱·본문·주석)', () => {
      expect(paths('`C:\\work\\design.png`')).toEqual(['C:\\work\\design.png']);
      expect(paths('결과 C:/work/out.pdf 입니다')).toEqual(['C:/work/out.pdf']);
      expect(paths('<!-- PREVIEW: C:\\work\\demo.mp4 -->')).toEqual(['C:\\work\\demo.mp4']);
    });

    it('꺾쇠 대상 [x](<C:/a b/c.md>)와 제목이 붙은 링크도 대상만 뽑는다', () => {
      expect(paths('[x](<C:/a b/c.md>)')).toEqual(['C:/a b/c.md']);
      expect(paths('[라벨.md](./docs/a.md "제목")')).toEqual(['./docs/a.md']);
    });

    it('차단: http(s)·javascript·data·UNC·상위 경로·제어/BIDI 문자는 링크 대상이어도 만들지 않는다', () => {
      for (const target of [
        'https://example.com/a.html', 'http://example.com/a.html', 'javascript:alert(1)//a.html', 'data:text/html,a.html',
        '\\\\host\\share\\a.html', 'file:///C:/x/../a.html', 'file:///C:/x/%2E%2E/a.html', 'file:///C:/x/a%0Ab.html', 'file:///C:/x/a%E2%80%AEb.html',
      ]) {
        expect(paths(`[a.html](${target})`), target).toEqual([]);
      }
      expect(paths(`[a](file:///C:/${'a'.repeat(520)}.html)`)).toEqual([]);
    });

    it('기존 동작 유지: 백틱·상대 경로·마크다운 링크 순서', () => {
      const parsed = parsePreviewLinks('`draft one.md` [PNG](./img/design.png) 결과: ./report.pdf');
      expect(parsed.links.map((link) => link.path)).toEqual(['draft one.md', './img/design.png', './report.pdf']);
    });
  });
});
