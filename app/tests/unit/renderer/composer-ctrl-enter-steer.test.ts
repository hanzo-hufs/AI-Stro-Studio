/**
 * TASK-255(DEC-433): BUSY 중 Ctrl+Enter(Cmd+Enter)는 예약이 아니라 바로 끼어들기(steer)다.
 * 일반 Enter는 예약(submit) 유지, Shift+Enter 줄바꿈, IME 조합 중·승인 대기에서는 steer를 부르지 않는다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Composer, shouldSteerOnKey, STEER_SHORTCUT_HINT } from '../../../src/renderer/components/session/Composer';

const key = (over: Partial<Parameters<typeof shouldSteerOnKey>[0]> = {}) => ({
  key: 'Enter', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, isComposing: false, keyCode: 13, ...over,
});
const busy = { mode: 'busy', hasSteer: true, composing: false };

describe('shouldSteerOnKey', () => {
  it('BUSY + Ctrl+Enter / Cmd+Enter → steer', () => {
    expect(shouldSteerOnKey(key(), busy)).toBe(true);
    expect(shouldSteerOnKey(key({ ctrlKey: false, metaKey: true }), busy)).toBe(true);
  });

  it('일반 Enter(예약)·Shift+Enter(줄바꿈)·Alt 조합은 steer가 아니다', () => {
    expect(shouldSteerOnKey(key({ ctrlKey: false }), busy)).toBe(false);
    expect(shouldSteerOnKey(key({ shiftKey: true }), busy)).toBe(false);
    expect(shouldSteerOnKey(key({ altKey: true }), busy)).toBe(false);
    expect(shouldSteerOnKey(key({ key: 'a' }), busy)).toBe(false);
  });

  it('IME 조합 중(가드·nativeEvent·keyCode 229)에는 무시한다', () => {
    expect(shouldSteerOnKey(key(), { ...busy, composing: true })).toBe(false);
    expect(shouldSteerOnKey(key({ isComposing: true }), busy)).toBe(false);
    expect(shouldSteerOnKey(key({ keyCode: 229 }), busy)).toBe(false);
  });

  it('승인 대기·유휴·미시작 모드나 onSteer가 없으면 steer하지 않는다', () => {
    for (const mode of ['awaiting-approval', 'idle', 'not-started', 'exited']) {
      expect(shouldSteerOnKey(key(), { ...busy, mode }), mode).toBe(false);
    }
    expect(shouldSteerOnKey(key(), { ...busy, hasSteer: false })).toBe(false);
  });
});

describe('Composer 연결 · 안내', () => {
  const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/Composer.tsx'), 'utf8');

  it('onKeyDown이 steer 판정을 submit 판정보다 먼저 하고 preventDefault 후 steer()를 부른다', () => {
    const body = src.slice(src.indexOf('const onKeyDown'));
    const steerAt = body.indexOf('shouldSteerOnKey(');
    const submitAt = body.indexOf('guard.shouldSubmit(');
    expect(steerAt).toBeGreaterThan(-1);
    expect(steerAt).toBeLessThan(submitAt);
    expect(body.slice(steerAt, submitAt)).toMatch(/e\.preventDefault\(\);\s*steer\(\);\s*return;/);
  });

  const render = (mode: string, onSteer?: () => boolean) => renderToStaticMarkup(createElement(Composer, {
    target: '코어팀', disabled: false, mode: mode as never, queued: [], onSend: () => true, ...(onSteer ? { onSteer } : {}),
  }));

  it('BUSY 안내(placeholder)와 [바로 끼어들기] 툴팁에 Ctrl+Enter가 보인다', () => {
    const html = render('busy', () => true);
    expect(STEER_SHORTCUT_HINT).toBe('Ctrl+Enter');
    expect(html).toContain('Ctrl+Enter 바로 끼어들기');
    expect(html).toMatch(/title="[^"]*\(Ctrl\+Enter\)"/);
  });

  it('승인 대기 모드에는 끼어들기 버튼이 없다', () => {
    expect(render('awaiting-approval', () => true)).not.toContain('바로 끼어들기');
  });
});
