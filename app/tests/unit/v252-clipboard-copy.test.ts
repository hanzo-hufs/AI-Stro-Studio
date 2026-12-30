import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyTextToClipboard } from '../../src/renderer/logic/clipboard';

afterEach(() => vi.unstubAllGlobals());

function stubDocument() {
  const previousActive = { focus: vi.fn() };
  const textarea = {
    readOnly: false,
    className: '',
    value: '',
    tabIndex: 0,
    setAttribute: vi.fn(),
    focus: vi.fn(),
    select: vi.fn(),
    setSelectionRange: vi.fn(),
    remove: vi.fn(),
  };
  const appendChild = vi.fn();
  const execCommand = vi.fn(() => true);
  const createElement = vi.fn(() => textarea);
  vi.stubGlobal('document', { activeElement: previousActive, body: { appendChild }, execCommand, createElement });
  return { previousActive, textarea, appendChild, execCommand, createElement };
}

describe('공용 클립보드 복사', () => {
  it('Clipboard API가 성공하면 DOM을 사용하지 않는다', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { createElement } = stubDocument();

    await expect(copyTextToClipboard('본문')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('본문');
    expect(createElement).not.toHaveBeenCalled();
  });

  it('Clipboard API가 거부되면 임시 textarea로 복사하고 정리한 뒤 포커스를 복원한다', async () => {
    const writeText = vi.fn().mockRejectedValue(new DOMException('권한 거부', 'NotAllowedError'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { appendChild, createElement, execCommand, previousActive, textarea } = stubDocument();
    const text = '첫 줄\n둘째 줄';

    await expect(copyTextToClipboard(text)).resolves.toBe(true);
    expect(createElement).toHaveBeenCalledWith('textarea');
    expect(textarea).toMatchObject({ value: text, readOnly: true, className: 'clipboard-fallback-sink', tabIndex: -1 });
    expect(textarea.setAttribute).toHaveBeenCalledWith('aria-hidden', 'true');
    expect(appendChild).toHaveBeenCalledWith(textarea);
    expect(textarea.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(textarea.select).toHaveBeenCalledOnce();
    expect(textarea.setSelectionRange).toHaveBeenCalledWith(0, text.length);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(textarea.remove).toHaveBeenCalledAfter(execCommand);
    expect(previousActive.focus).toHaveBeenCalledAfter(textarea.remove);
    expect(previousActive.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('Clipboard API가 없으면 임시 textarea로 복사한다', async () => {
    vi.stubGlobal('navigator', {});
    const { execCommand } = stubDocument();

    await expect(copyTextToClipboard('본문')).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
  });

  it('두 복사 경로가 실패하면 false를 반환한다', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error()) } });
    const { execCommand, previousActive, textarea } = stubDocument();
    execCommand.mockReturnValue(false);

    await expect(copyTextToClipboard('본문')).resolves.toBe(false);
    expect(textarea.remove).toHaveBeenCalledAfter(execCommand);
    expect(previousActive.focus).toHaveBeenCalledAfter(textarea.remove);
  });

  it('폴백에서 예외가 발생해도 임시 요소를 제거하고 포커스를 복원한다', async () => {
    vi.stubGlobal('navigator', {});
    const { execCommand, previousActive, textarea } = stubDocument();
    execCommand.mockImplementation(() => { throw new Error(); });

    await expect(copyTextToClipboard('본문')).resolves.toBe(false);
    expect(textarea.remove).toHaveBeenCalledAfter(execCommand);
    expect(previousActive.focus).toHaveBeenCalledAfter(textarea.remove);
  });

  it('DOM이 없으면 false를 반환한다', async () => {
    vi.stubGlobal('navigator', undefined);
    vi.stubGlobal('document', undefined);
    await expect(copyTextToClipboard('본문')).resolves.toBe(false);
  });
});

const src = new URL('../../src/', import.meta.url);
const read = (relative: string) => readFileSync(new URL(relative, src), 'utf8');
const components = [
  'common/CodeBlockRunBar.tsx',
  'preview/RichFileViewers.tsx',
  'session/DeepResearchReportCard.tsx',
  'settings/McpToolboxPanel.tsx',
  'settings/RemoteHostPanel.tsx',
  'views/SettingsView.tsx',
];
const main = read('main/index.ts');

describe('클립보드 연결과 권한 경계', () => {
  it('권한 처리기는 메인 프레임의 쓰기와 기존 영상 전용 카메라만 허용한다', () => {
    const handlers = main.slice(main.indexOf('win.webContents.session.setPermissionRequestHandler'), main.indexOf('// 허용된 공식 HTTPS 링크'));
    expect([...handlers.matchAll(/permission === '([^']+)'/g)].map((match) => match[1]).sort())
      .toEqual(['clipboard-sanitized-write', 'clipboard-sanitized-write', 'media', 'media']);
    expect(handlers.match(/webContents === win\.webContents && details\.isMainFrame/g)).toHaveLength(2);
    expect(handlers).toContain("mediaTypes.length === 1");
    expect(handlers).toContain("mediaTypes[0] === 'video'");
    expect(handlers).toContain("permission === 'media' && mediaType === 'video'");
    const preview = read('main/preview/isolated-view.ts');
    expect(preview).toContain('callback(false)');
    expect(preview).toContain('setPermissionCheckHandler(() => false)');
  });

  it('텍스트 선택 또는 편집 영역에서만 편집 플래그에 맞는 메뉴를 표시한다', () => {
    const menu = main.slice(main.indexOf("win.webContents.on('context-menu'"));
    expect(menu).toContain('if (!isEditable && selectionText.trim().length === 0) return;');
    expect(menu).toContain('.popup({ window: win })');
    for (const [label, role, flag] of [
      ['실행 취소', 'undo', 'canUndo'],
      ['다시 실행', 'redo', 'canRedo'],
      ['잘라내기', 'cut', 'canCut'],
      ['복사', 'copy', 'canCopy'],
      ['붙여넣기', 'paste', 'canPaste'],
      ['모두 선택', 'selectAll', 'canSelectAll'],
    ]) {
      expect(menu).toContain(`label: '${label}', role: '${role}', enabled: editFlags.${flag}`);
    }
  });

  it('렌더러의 Clipboard API 호출을 공용 헬퍼에 모은다', () => {
    const renderer = new URL('renderer/', src);
    const clipboardReferences = readdirSync(renderer, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => /\bnavigator\b[?.]+clipboard|\bclipboard[?.]+writeText\s*\(/.test(readFileSync(new URL(file, renderer), 'utf8')));
    expect(clipboardReferences).toEqual(['logic/clipboard.ts']);
    for (const file of components) {
      expect(read(`renderer/components/${file}`), file).toContain('copyTextToClipboard(');
    }
  });

  it('연결 코드, 방화벽 명령, OTP 등록 키의 성공 상태를 복사 결과로 결정한다', () => {
    const remote = read('renderer/components/settings/RemoteHostPanel.tsx');
    expect(remote).toMatch(/copyTextToClipboard\(activePairing\.qrPayload\)[\s\S]*?if \(copied !== false\) \{\s*setCopyMessage\('PC 연결 코드를 복사했습니다/);
    expect(remote).toMatch(/copyTextToClipboard\(firewallCommand\)[\s\S]*?if \(copied !== false\) \{\s*setFirewallCopyMessage\('방화벽 허용 명령을 복사했습니다/);
    expect(read('renderer/components/views/SettingsView.tsx'))
      .toMatch(/copyTextToClipboard\(pending\.key\)\s*;\s*setMessage\(copied\s*\? '등록 키를 복사했습니다\.'\s*: '복사할 수 없습니다\./);
  });

  it('코드와 고정폭 텍스트는 선택 가능하고 폴백 요소는 화면 밖에 둔다', () => {
    const css = read('renderer/styles/base.css');
    expect(css).toMatch(/code,\s*pre,\s*\.mono,\s*\.selectable\s*\{\s*user-select: text;\s*-webkit-user-select: text;/);
    expect(css).toMatch(/\.clipboard-fallback-sink\s*\{[^}]*position: fixed;[^}]*left: -\d+px;/);
  });

  it('수정 소스의 DEC-33 정책을 유지한다', () => {
    const files = ['main/index.ts', 'renderer/styles/base.css', 'renderer/logic/clipboard.ts',
      ...components.map((file) => `renderer/components/${file}`)];
    for (const file of files) {
      expect(read(file), file).not.toMatch(/\sstyle\s*=\s*(?:\{|["'])|#[a-f\d]{3,8}\b/i);
    }
  });
});
