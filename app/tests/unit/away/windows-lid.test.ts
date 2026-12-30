import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { beforeEach, expect, it, vi } from 'vitest';
import { createWindowsLidMonitor } from '../../../src/main/away/windows-lid';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

function setup() {
  const processHandle = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn() });
  vi.mocked(spawn).mockReturnValue(processHandle as unknown as ReturnType<typeof spawn>);
  const error = vi.fn();
  return { processHandle, error, monitor: createWindowsLidMonitor(error) };
}

beforeEach(() => vi.mocked(spawn).mockReset());

it('초기 열림은 복귀로 세지 않고 닫힘·열림 전이만 전달한 뒤 마지막 구독에서 종료한다', () => {
  const { processHandle, monitor, error } = setup();
  const close = vi.fn();
  const open = vi.fn();
  const offClose = monitor.onLidClose(close);
  const offOpen = monitor.onLidOpen(open);
  expect(spawn).toHaveBeenCalledTimes(1);
  processHandle.stdout.write('READY\r\nLID 1\r\nLID 0\r\nLID 0\r\nLID 1\r\n');
  expect(close).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(1);
  offClose();
  expect(processHandle.kill).not.toHaveBeenCalled();
  offOpen();
  expect(processHandle.kill).toHaveBeenCalledTimes(1);
  processHandle.emit('close', null);
  expect(error).not.toHaveBeenCalled();
});

it.each(['NO_LID', 'error'] as const)('%s 뒤에는 재시작하지 않고 실패만 진단을 남긴다', mode => {
  const { processHandle, monitor, error } = setup();
  const close = vi.fn();
  const off = monitor.onLidClose(close);
  if (mode === 'NO_LID') processHandle.stdout.write('NO_LID\n');
  else processHandle.emit('error', new Error('실패'));
  processHandle.emit('close', 1);
  expect(error).toHaveBeenCalledTimes(mode === 'NO_LID' ? 0 : 1);
  expect(close).not.toHaveBeenCalled();
  off();
  monitor.onLidOpen(() => undefined)();
  expect(spawn).toHaveBeenCalledTimes(1);
});
