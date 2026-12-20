import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Composer } from '../../../src/renderer/components/session/Composer';
import { editQueuedMessageText, normalizeQueuedEditText, pruneEditingQueued, validateQueuedEditText } from '../../../src/renderer/logic/queue-edit';

const queue = () => [
  { id: 'm1', text: '원본 첫 글', attachments: [], createdAt: '2026-12-15T00:00:00.000Z' },
  { id: 'm2', text: '원본 둘째', attachments: [{ id: 'a1', name: 'a.png', path: '/tmp/a.png', previewUrl: 'data:image/png;base64,x' }], createdAt: '2026-12-15T00:01:00.000Z' },
] as const;

describe('예약 글 수정 순수 함수', () => {
  it('내용만 교체하고 원본과 다른 위치·첨부·생성 시각을 유지한다', () => {
    const original = queue();
    const next = editQueuedMessageText(original, 'm1', '  바꾼 글\n두 줄  ');
    expect(next).not.toBe(original);
    expect(next.map((item) => item.text)).toEqual(['바꾼 글\n두 줄', '원본 둘째']);
    expect(next[0]).toMatchObject({ id: 'm1', createdAt: original[0].createdAt, attachments: [] });
    expect(original[0]?.text).toBe('원본 첫 글');
  });

  it('없는 id는 원본 그대로, 빈 글·첨부 없음은 거부한다', () => {
    expect(editQueuedMessageText(queue(), 'missing', '새 글')).toEqual(queue());
    expect(validateQueuedEditText('   ', [])).toBeNull();
    expect(validateQueuedEditText('', [])).toBeNull();
  });

  it('첨부가 있으면 빈 글을 허용하고 공백만 정리한다', () => {
    expect(validateQueuedEditText(' \n ', queue()[1].attachments)).toBe('');
    expect(normalizeQueuedEditText('  앞뒤 공백\n줄바꿈  ')).toBe('앞뒤 공백\n줄바꿈');
  });
});

describe('편집 상태 정리', () => {
  it('편집 대상이 대기열에 있으면 해당 id를 유지한다', () => {
    expect(pruneEditingQueued('m1', queue())).toBe('m1');
  });

  it('편집 대상이 대기열에서 사라졌으면 편집 상태를 제거한다', () => {
    expect(pruneEditingQueued('missing', queue())).toBeNull();
    expect(pruneEditingQueued(null, queue())).toBeNull();
  });

  it('세션별 편집 상태는 다른 세션 대기열에 영향을 주지 않는다', () => {
    const sessionAEditing = pruneEditingQueued('a1', [{ id: 'a1' }, { id: 'a2' }]);
    const sessionBQueue = [{ id: 'b1' }, { id: 'b2' }];
    expect(sessionAEditing).toBe('a1');
    expect(pruneEditingQueued('a1', sessionBQueue)).toBeNull();
  });

  it('Composer 소스는 unmount·세션 변경 정리와 대상 사라짐 안내를 갖는다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/Composer.tsx'), 'utf8');
    expect(src).toContain('editingScope');
    expect(src).toContain('이미 전송되었거나 취소된 예약입니다');
    expect(src).toContain('clearEditing(null)');
  });
});

describe('예약 칩 편집 마크업', () => {
  it('우클릭 메뉴·F2 구조와 기존 칩 동작을 소스에 유지한다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/Composer.tsx'), 'utf8');
    expect(src).toContain('onContextMenu');
    expect(src).toContain("event.key === 'F2'");
    expect(src).toContain('내용 수정');
    expect(src).toContain('onClick={() => onSendQueuedNow?.(m.id)}');
  });

  it('편집을 지원하는 Composer 서버 렌더는 기존 예약 칩을 표시한다', () => {
    const markup = renderToStaticMarkup(createElement(Composer, {
      target: '코어 구현팀',
      disabled: false,
      mode: 'busy',
      queued: queue(),
      onSend: () => true,
      onSendQueuedNow: () => true,
      onEditQueuedText: () => true,
      onSetEditingQueued: () => undefined,
    }));
    expect(markup).toContain('예약된 메시지');
    expect(markup).toContain('원본 첫 글');
  });
});
