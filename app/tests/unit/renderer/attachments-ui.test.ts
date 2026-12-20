import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Composer } from '../../../src/renderer/components/session/Composer';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import { droppedAttachmentPath, inspectAttachments, pickAttachments } from '../../../src/renderer/data/bridge';
import { attachmentPart, chatRejectionMessage, describeAttachment, formatAttachmentSize, partitionInspectedAttachments } from '../../../src/renderer/logic/attachments';
import { applyChatEvents, chatViewFromTranscript, emptyChatView, type ChatView } from '../../../src/renderer/logic/chat-stream';

const at = '2026-12-17T01:00:00.000Z';
const file = { kind: 'file' as const, path: 'C:\\private\\project\\guide.pdf', name: 'guide.pdf', sizeBytes: 2048 };
const folder = { kind: 'folder' as const, path: '/home/private/assets', name: '/home/private/assets', missing: true };
const noop = () => undefined;

function render(view: ChatView) {
  return renderToStaticMarkup(createElement(NativeChatView, {
    view, aiName: 'Codex', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe('원본 경로 첨부 UI', () => {
  it.each([
    ['file', 'book.PDF', '📄'], ['file', 'source.tsx', '💻'], ['file', 'bundle.7z', '📦'],
    ['file', 'photo.jpg', '🖼'], ['file', 'data.bin', '📎'], ['folder', 'archive.zip', '📁'],
  ] as const)('%s %s의 아이콘은 %s다', (kind, name, icon) => {
    expect(describeAttachment({ kind, name }).icon).toBe(icon);
  });

  it('이름은 경로 없이 표시하고 파일 크기를 읽기 쉽게 표시한다', () => {
    expect(describeAttachment({ ...file, name: file.path })).toMatchObject({ name: 'guide.pdf', size: '2 KB' });
    expect(describeAttachment(folder)).toMatchObject({ name: 'assets', size: null });
    expect(formatAttachmentSize(20 * 1024 * 1024)).toBe('20 MB');
  });

  it('거부·경고·일반 항목을 나누고 전송에는 종류와 경로만 넣는다', () => {
    const secret = { ...file, name: '.env', secretWarning: '비밀 파일' };
    const rejected = { ...file, rejected: '파일당 20MB까지 첨부할 수 있습니다.' };
    expect(partitionInspectedAttachments([file, secret, rejected])).toEqual({
      accepted: [file], warnings: [secret], errors: [rejected.rejected],
    });
    expect(attachmentPart(secret)).toEqual({ type: 'file', path: file.path });
    expect(attachmentPart(folder)).toEqual({ type: 'folder', path: folder.path });
    expect(attachmentPart({ path: 'staged.png' })).toEqual({ type: 'image', path: 'staged.png' });
    expect(chatRejectionMessage({ message: '20MB 초과' }, '보낼 내용 없음')).toBe('20MB 초과');
    expect(chatRejectionMessage({}, '보낼 내용 없음')).toBe('보낼 내용 없음');
  });

  it('파일·폴더 선택 및 드롭 검사 채널을 사용하고 경로 API가 없으면 추측하지 않는다', async () => {
    const invoke = vi.fn(async () => ({ ok: true, canceled: false, items: [file], error: null }));
    const testFile = { name: 'guide.pdf' } as File;
    vi.stubGlobal('aiStro', { ipc: { invoke } });
    expect(droppedAttachmentPath(testFile)).toBeNull();
    const html = renderToStaticMarkup(createElement(Composer, { target: 'Codex', disabled: false, onSend: () => true }));
    expect(html).toContain('폴더 첨부');
    expect(html).toContain('파일 첨부');
    expect(html.indexOf('폴더 첨부')).toBeLessThan(html.indexOf('파일 첨부'));
    expect(html).not.toContain('이미지 첨부');
    await pickAttachments('file');
    await pickAttachments('folder');
    expect(invoke).toHaveBeenCalledWith('chat:pick-attachments', { mode: 'file' });
    expect(invoke).toHaveBeenCalledWith('chat:pick-attachments', { mode: 'folder' });
    vi.stubGlobal('aiStro', { ipc: { invoke }, getPathForFile: () => file.path });
    await inspectAttachments([droppedAttachmentPath(testFile)!]);
    expect(invoke).toHaveBeenCalledWith('chat:inspect-attachments', { paths: [file.path] });
  });

  it('실시간 이벤트와 기록을 모두 파일 칩으로 표시하고 원본 없는 폴더를 구분한다', () => {
    const pathAttachments = [file, folder];
    const live = applyChatEvents(emptyChatView('IDLE_PROMPT'), [{
      type: 'user.message', seq: 1, sessionId: 's1', turnId: 't1', at, text: '읽어 주세요', origin: 'user',
      attachments: [{ kind: 'image', path: 'staged.png' }], pathAttachments,
    }]);
    const history = chatViewFromTranscript([{
      kind: 'user', id: 'u:t1', turnId: 't1', at, text: '읽어 주세요', origin: 'user', pathAttachments,
    }], false, 'IDLE_PROMPT');
    for (const html of [render(live), render(history)]) {
      expect(html).toContain('guide.pdf');
      expect(html).toContain('assets');
      expect(html).toContain('원본 없음');
      expect(html).not.toContain(file.path);
      expect(html).not.toContain(folder.path);
      expect(html).not.toContain('style=');
    }
    expect(render(live)).toContain('이미지 1');
  });
});
