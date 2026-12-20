import { EventEmitter } from 'node:events';
import type { ChildLike, SpawnLike, SpawnOptionsLike } from '../../../../src/main/protocol/core/process-runner';

/** 테스트용 stdin. 실제 CLI를 띄우지 않는다. */
export class FakeStdin extends EventEmitter {
  readonly writes: string[] = [];
  ended = false;
  destroyed = false;
  /** 다음 write에서 동기적으로 던질 오류. */
  throwOnWrite: NodeJS.ErrnoException | null = null;
  /** 다음 write의 콜백으로 넘길 오류. */
  callbackError: NodeJS.ErrnoException | null = null;

  write(chunk: string, callback?: (error?: Error | null) => void): boolean {
    if (this.throwOnWrite) {
      const error = this.throwOnWrite;
      this.throwOnWrite = null;
      throw error;
    }
    this.writes.push(chunk);
    if (this.callbackError) {
      const error = this.callbackError;
      this.callbackError = null;
      callback?.(error);
    } else {
      callback?.(null);
    }
    return true;
  }

  end(): void {
    this.ended = true;
  }
}

export class FakeChild extends EventEmitter implements ChildLike {
  readonly stdin = new FakeStdin();
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly killSignals: (NodeJS.Signals | number | undefined)[] = [];
  pid: number | undefined;

  /** @param pid null이면 실행에 실패한 자식(pid 없음)을 흉내 낸다. */
  constructor(pid: number | null = 4242) {
    super();
    this.pid = pid ?? undefined;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killSignals.push(signal);
    return true;
  }

  /** stdout으로 한 줄(JSON)을 내보낸다. */
  emitLine(value: unknown): void {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(value)}\n`, 'utf8'));
  }

  emitRaw(text: string): void {
    this.stdout.emit('data', Buffer.from(text, 'utf8'));
  }

  /** 프로세스 종료를 흉내 낸다(exit → close 순서). */
  exit(code: number | null, signal: string | null = null): void {
    this.emit('exit', code, signal);
    this.emit('close', code, signal);
  }

  /** stdin으로 받은 줄을 JSON으로 해석해 돌려준다. */
  sentMessages(): Record<string, unknown>[] {
    return this.stdin.writes
      .join('')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

export interface SpawnCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: SpawnOptionsLike;
}

export function createFakeSpawn(child: FakeChild = new FakeChild()): { spawn: SpawnLike; calls: SpawnCall[]; child: FakeChild } {
  const calls: SpawnCall[] = [];
  const spawn: SpawnLike = (command, args, options) => {
    calls.push({ command, args, options });
    return child;
  };
  return { spawn, calls, child };
}

export function errno(code: string, message = code): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}
