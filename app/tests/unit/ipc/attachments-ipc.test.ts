/**
 * TASK-135 REQ-1: 파일·폴더 첨부 IPC — 새 채널 2개의 등록·요청 스키마(렌더러는 신뢰 경계 밖: 경로만 받고 위조 메타는 거부)와
 * 선택 창(`pickAndInspectAttachments`) 취소·실패 처리. 입력은 문자열로만 다룬다.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../../contracts/ipc-channels';
import { ATTACHMENT_LIMITS, IPC_V2_CHAT } from '../../../contracts/protocol-engine';
import { pickAndInspectAttachments } from '../../../src/main/chat';
import { INVOKE_CHANNELS } from '../../../src/main/ipc/channels';
import { INVOKE_SCHEMAS } from '../../../src/main/ipc/schemas';

const cleanup: string[] = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe('채널 등록(가산만)', () => {
  it('계약·허용 목록에 새 채널 2개가 모두 있고 기존 이미지 채널은 그대로다(preload 목록과의 일치는 channels-preload.test.ts가 확인)', () => {
    for (const channel of ['chat:pick-attachments', 'chat:inspect-attachments'] as const) {
      expect(Object.values(IPC_V2_CHAT)).toContain(channel);
      expect(Object.values(IPC)).toContain(channel);
      expect(INVOKE_CHANNELS).toContain(channel);
      expect(Object.keys(INVOKE_SCHEMAS)).toContain(channel);
    }
    expect(INVOKE_CHANNELS).toContain('chat:stage-image');
    expect(INVOKE_CHANNELS).toContain('chat:send');
  });
});

describe('요청 스키마', () => {
  const send = INVOKE_SCHEMAS['chat:send'];
  const pick = INVOKE_SCHEMAS['chat:pick-attachments'];
  const inspect = INVOKE_SCHEMAS['chat:inspect-attachments'];

  it('chat:send: 파일·폴더 조각은 경로만 받고, 기존 글·이미지 조각은 그대로 통과한다', () => {
    expect(send.safeParse({ sessionId: 's', parts: [{ type: 'text', text: '안녕' }, { type: 'image', path: 'C:\\a.png' }] }).success).toBe(true);
    expect(send.safeParse({ sessionId: 's', parts: [{ type: 'file', path: 'C:\\docs\\a.pdf' }, { type: 'folder', path: 'C:\\docs' }] }).success).toBe(true);
  });

  it.each([
    ['위조한 이름', { type: 'file', path: 'C:\\a.txt', name: 'FAKE' }],
    ['위조한 크기', { type: 'file', path: 'C:\\a.txt', sizeBytes: 1 }],
    ['위조한 경고·없음', { type: 'folder', path: 'C:\\d', secretWarning: 'x', missing: false }],
    ['출처 지정', { type: 'file', path: 'C:\\a.txt', origin: 'kickoff' }],
    ['경로 없음', { type: 'file' }],
    ['빈 경로', { type: 'file', path: '' }],
    ['제어 문자 경로', { type: 'file', path: 'C:\\a\nb.txt' }],
    ['너무 긴 경로', { type: 'folder', path: `C:\\${'a'.repeat(5_000)}` }],
    ['알 수 없는 종류', { type: 'archive', path: 'C:\\a.zip' }],
    ['경로가 문자열이 아님', { type: 'file', path: 123 }],
  ])('chat:send는 거부: %s', (_label, part) => {
    expect(send.safeParse({ sessionId: 's', parts: [part] }).success).toBe(false);
  });

  it('chat:pick-attachments: mode는 file·folder만', () => {
    expect(pick.safeParse({ mode: 'file' }).success).toBe(true);
    expect(pick.safeParse({ mode: 'folder' }).success).toBe(true);
    for (const bad of [{ mode: 'both' }, {}, { mode: 'file', defaultPath: 'C:\\' }, { mode: 1 }]) expect(pick.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('chat:inspect-attachments: 경로 1~50개, 각 4096자·제어 문자 없음', () => {
    expect(inspect.safeParse({ paths: ['C:\\a'] }).success).toBe(true);
    expect(inspect.safeParse({ paths: Array.from({ length: ATTACHMENT_LIMITS.maxPaths }, (_, i) => `C:\\f${i}`) }).success).toBe(true);
    expect(inspect.safeParse({ paths: [] }).success).toBe(false);
    expect(inspect.safeParse({ paths: Array.from({ length: ATTACHMENT_LIMITS.maxPaths + 1 }, (_, i) => `C:\\f${i}`) }).success).toBe(false);
    expect(inspect.safeParse({ paths: ['C:\\a\u0000b'] }).success).toBe(false);
    expect(inspect.safeParse({ paths: [`C:\\${'a'.repeat(5_000)}`] }).success).toBe(false);
    expect(inspect.safeParse({ paths: ['C:\\a'], extra: 1 }).success).toBe(false);
    expect(inspect.safeParse({ paths: [1] }).success).toBe(false);
  });
});

describe('선택 창(pickAndInspectAttachments)', () => {
  it('고른 경로를 검사한 항목으로 돌려준다(파일은 file, 폴더는 folder)', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'aistro-pick-'));
    cleanup.push(dir);
    const file = path.join(dir, 'a.txt');
    await writeFile(file, 'a');
    const response = await pickAndInspectAttachments(async () => ({ canceled: false, paths: [file, dir] }), 'file');
    expect(response).toMatchObject({ ok: true, canceled: false, error: null });
    expect(response.items.map((item) => item.kind)).toEqual(['file', 'folder']);
  });

  it('취소하거나 아무것도 고르지 않으면 빈 목록(오류 아님)', async () => {
    expect(await pickAndInspectAttachments(async () => ({ canceled: true, paths: ['C:\\x'] }), 'file')).toEqual({ ok: true, canceled: true, items: [], error: null });
    expect(await pickAndInspectAttachments(async () => ({ canceled: false, paths: [] }), 'folder')).toEqual({ ok: true, canceled: true, items: [], error: null });
  });

  it('창을 열 수 없으면 ok false와 안내 문구만 돌려주고(오류 원문 비노출) 원문은 onError로만 보낸다. 기록 실패도 응답을 막지 않는다', async () => {
    const onError = vi.fn();
    const response = await pickAndInspectAttachments(async () => { throw new Error('Electron dialog 내부 오류 C:\\Users\\secret'); }, 'file', onError);
    expect(response).toEqual({ ok: false, canceled: false, items: [], error: '파일 선택 창을 열 수 없습니다.' });
    expect(onError).toHaveBeenCalledTimes(1);
    const throwing = await pickAndInspectAttachments(async () => { throw new Error('x'); }, 'file', () => { throw new Error('기록 실패'); });
    expect(throwing.ok).toBe(false);
  });
});
