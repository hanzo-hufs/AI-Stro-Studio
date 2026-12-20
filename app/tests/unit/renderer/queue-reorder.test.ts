import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Composer } from '../../../src/renderer/components/session/Composer';
import { moveQueuedMessage, moveQueuedMessageByDirection } from '../../../src/renderer/logic/queue-reorder';

const queue = () => [
  { id: 'm1', text: '예약 1', attachments: [], createdAt: '2026-12-15T00:00:00.000Z' },
  { id: 'm2', text: '예약 2', attachments: [], createdAt: '2026-12-15T00:01:00.000Z' },
  { id: 'm3', text: '예약 3', attachments: [], createdAt: '2026-12-15T00:02:00.000Z' },
] as const;

describe('예약 순서 순수 함수', () => {
  it('한 칸 위/아래로 이동한 새 배열을 돌려준다', () => {
    const original = queue();
    expect(moveQueuedMessageByDirection(original, 1, 'up').map((m) => m.id)).toEqual(['m2', 'm1', 'm3']);
    expect(moveQueuedMessageByDirection(original, 1, 'down').map((m) => m.id)).toEqual(['m1', 'm3', 'm2']);
    expect(original.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('지정 위치로 이동하고 항목 수와 내용을 유지한다', () => {
    expect(moveQueuedMessage(queue(), 0, 2).map((m) => m.id)).toEqual(['m2', 'm3', 'm1']);
  });

  it('경계·범위 밖·같은 위치·빈 목록·1개를 안전하게 처리한다', () => {
    expect(moveQueuedMessageByDirection(queue(), 0, 'up').map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(moveQueuedMessageByDirection(queue(), 2, 'down').map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(moveQueuedMessage(queue(), -1, 1)).toEqual(queue());
    expect(moveQueuedMessage(queue(), 1, 99)).toEqual(queue());
    expect(moveQueuedMessage(queue(), 1, 1)).toEqual(queue());
    expect(moveQueuedMessage([], 0, 0)).toEqual([]);
    expect(moveQueuedMessage(queue().slice(0, 1), 0, 0).map((m) => m.id)).toEqual(['m1']);
  });
});

describe('예약 순서 마크업', () => {
  it('▲▼ aria-label과 드래그 표시가 생성되고 강제 송신 콜백은 유지된다', () => {
    const markup = renderToStaticMarkup(createElement(Composer, {
      target: '코어 구현팀',
      disabled: false,
      mode: 'busy',
      queued: queue(),
      onSend: () => true,
      onSendQueuedNow: () => true,
      onReorderQueued: () => undefined,
    }));
    expect(markup).toContain('예약 1번째를 위로 이동');
    expect(markup).toContain('예약 2번째를 아래로 이동');
    expect(markup).toContain('queue-reorder-buttons');
    expect(markup).toContain('draggable="true"');
  });

  it('소스는 드롭을 순서 콜백으로 연결하고 기존 바로 보내기 동작을 유지한다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/Composer.tsx'), 'utf8');
    expect(src).toContain('onClick={() => onSendQueuedNow?.(m.id)}');
    expect(src).toContain('onReorderQueued?.(fromIndex, index)');
  });
});
