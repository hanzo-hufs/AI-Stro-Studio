import type { PtyProcessLike, PtySpawn, PtySpawnOptions } from '../../../src/main/pty/types';

let nextPid = 1000;

/** node-pty 대역. 출력·종료를 테스트가 직접 일으킨다. */
export class FakePty implements PtyProcessLike {
  readonly pid = nextPid++;
  readonly writes: string[] = [];
  readonly resizes: [number, number][] = [];
  killCalls = 0;
  paused = false;
  exited = false;
  private dataListeners: ((d: string) => void)[] = [];
  private exitListeners: ((e: { exitCode: number }) => void)[] = [];

  constructor(
    readonly file: string,
    readonly args: readonly string[],
    readonly options: PtySpawnOptions,
    private readonly exitOnKill: boolean,
  ) {}

  onData(cb: (d: string) => void) {
    this.dataListeners.push(cb);
    return { dispose: () => (this.dataListeners = this.dataListeners.filter((l) => l !== cb)) };
  }
  onExit(cb: (e: { exitCode: number }) => void) {
    this.exitListeners.push(cb);
    return { dispose: () => (this.exitListeners = this.exitListeners.filter((l) => l !== cb)) };
  }
  write(d: string): void {
    this.writes.push(d);
  }
  resize(cols: number, rows: number): void {
    this.resizes.push([cols, rows]);
  }
  kill(): void {
    this.killCalls += 1;
    if (this.exitOnKill && !this.exited) this.emitExit(0);
  }
  pause(): void {
    this.paused = true;
  }
  resume(): void {
    this.paused = false;
  }
  emitData(d: string): void {
    for (const l of [...this.dataListeners]) l(d);
  }
  emitExit(exitCode: number): void {
    this.exited = true;
    for (const l of [...this.exitListeners]) l({ exitCode });
  }
}

export function createFakeSpawn(): { spawn: PtySpawn; ptys: FakePty[]; setExitOnKill(v: boolean): void } {
  const ptys: FakePty[] = [];
  let exitOnKill = true;
  return {
    ptys,
    setExitOnKill: (v) => (exitOnKill = v),
    spawn: (file, args, options) => {
      const p = new FakePty(file, args, options, exitOnKill);
      ptys.push(p);
      return p;
    },
  };
}
