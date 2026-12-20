/** node-pty IPty 중 세션 관리자가 쓰는 부분(테스트에서 가짜 PTY로 바꿔 끼운다). */
export interface PtyDisposable {
  dispose(): void;
}

export interface PtyProcessLike {
  readonly pid: number;
  onData(listener: (data: string) => void): PtyDisposable;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): PtyDisposable;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  pause(): void;
  resume(): void;
}

export interface PtySpawnOptions {
  readonly name: string;
  readonly cols: number;
  readonly rows: number;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** C-01 PtySpawnPolicy: 항상 true(동봉 conpty.dll, 잔여 conhost 0건 실측). */
  readonly useConptyDll: true;
}

export type PtySpawn = (file: string, args: readonly string[], options: PtySpawnOptions) => PtyProcessLike;

/** 프로세스 트리 강제 종료(Windows: taskkill /T /F). */
export type TreeKiller = (pid: number) => Promise<void>;

/** 셸 없이 실행하는 execFile 형태(테스트에서 대역으로 바꿔 끼운다). */
export type ExecFileLike = (file: string, args: readonly string[]) => Promise<{ readonly stdout: string }>;
