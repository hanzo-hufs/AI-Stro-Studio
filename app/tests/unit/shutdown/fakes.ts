/**
 * TASK-095 시험용 가짜 의존성. 실제 창·세션·프로세스를 건드리지 않는다.
 * 제한 시간은 아주 짧은 값(수십 ms)을 주입해 실제 타이머로 검증한다.
 */
import type {
  FileStore, HeadBridge, QuitHooks, SessionControl, ShutdownOptions, ShutdownSessionInfo, ShutdownTimeouts,
} from '../../../src/main/shutdown/types';

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export const hang = () => new Promise<never>(() => undefined);

export const FAST: ShutdownTimeouts = {
  handoverWrite: 200, headSummary: 80, bodyEach: 60, stopEach: 60, cleanupEach: 60,
  stepHandover: 400, stepSuspend: 200, stepStop: 200, stepCleanup: 200,
};

export function session(over: Partial<ShutdownSessionInfo> & { key: string }): ShutdownSessionInfo {
  return {
    role: 'Body', dept: '코어 구현팀', ai: 'claude', state: 'IDLE_PROMPT', taskId: null, lastStep: null,
    queuedCount: 0, pendingApprovals: 0, pendingChoices: 0, ...over,
  };
}

type Behavior = 'ok' | 'fail' | 'hang';

export interface FakeSessions extends SessionControl {
  readonly calls: string[];
  behave: Record<string, Partial<Record<'interrupt' | 'saveResumable' | 'stop', Behavior>>>;
  sessions: ShutdownSessionInfo[];
}

export function fakeSessions(sessions: ShutdownSessionInfo[]): FakeSessions {
  const calls: string[] = [];
  const self: FakeSessions = {
    calls, sessions, behave: {},
    list: () => self.sessions,
    interrupt: (key) => run('interrupt', key),
    saveResumable: (key) => run('saveResumable', key),
    stop: (key) => run('stop', key),
  };
  function run(op: 'interrupt' | 'saveResumable' | 'stop', key: string): Promise<void> {
    calls.push(`${op}:${key}`);
    const mode = self.behave[key]?.[op] ?? 'ok';
    if (mode === 'hang') return hang();
    if (mode === 'fail') return Promise.reject(new Error(`${op} failed ${key}`));
    return Promise.resolve();
  }
  return self;
}

export interface FakeHead extends HeadBridge {
  readonly requests: { headKey: string; prompt: string; origin: string }[];
  readonly notices: { headKey: string; text: string; origin: string }[];
  summary: string | null | 'hang' | 'error';
  notifyResult: boolean;
  /** `notifyResume`가 응답하기까지 걸리는 시간(ms). */
  notifyDelay: number;
}

export function fakeHead(summary: FakeHead['summary'] = '요약: 진행 중인 안건 3건'): FakeHead {
  const self: FakeHead = {
    requests: [], notices: [], summary, notifyResult: true, notifyDelay: 0,
    requestSummary: async (request) => {
      self.requests.push({ ...request });
      if (self.summary === 'hang') return hang();
      if (self.summary === 'error') throw new Error('head failed');
      return self.summary;
    },
    notifyResume: async (request) => {
      self.notices.push({ ...request });
      if (self.notifyDelay > 0) await sleep(self.notifyDelay);
      return self.notifyResult;
    },
  };
  return self;
}

export interface FakeFiles extends FileStore {
  readonly files: Map<string, string>;
  readonly writes: { path: string; text: string; keepPrevious: boolean; sync: boolean }[];
  failWrites: boolean;
}

export function fakeFiles(initial: Record<string, string> = {}): FakeFiles {
  const files = new Map(Object.entries(initial));
  const self: FakeFiles = {
    files, writes: [], failWrites: false,
    read: async (path) => files.get(path) ?? null,
    writeAtomic: async (path, text, options) => {
      if (self.failWrites) throw new Error('disk full');
      self.writes.push({ path, text, keepPrevious: options?.keepPrevious === true, sync: false });
      files.set(path, text);
    },
    writeAtomicSync: (path, text) => {
      if (self.failWrites) throw new Error('disk full');
      self.writes.push({ path, text, keepPrevious: false, sync: true });
      files.set(path, text);
    },
  };
  return self;
}

export interface FakeHooks extends QuitHooks {
  readonly calls: string[];
  quitCount: () => number;
  failServices: boolean;
  hangServices: boolean;
}

export function fakeHooks(): FakeHooks {
  const calls: string[] = [];
  const self: FakeHooks = {
    calls, failServices: false, hangServices: false,
    quitCount: () => calls.filter((call) => call === 'quit').length,
    cleanupServices: async () => {
      calls.push('services');
      if (self.hangServices) return hang();
      if (self.failServices) throw new Error('services failed');
    },
    cleanupPreview: async () => { calls.push('preview'); },
    quit: () => { calls.push('quit'); },
  };
  return self;
}

export function baseOptions(over: Partial<ShutdownOptions> & Pick<ShutdownOptions, 'session' | 'head' | 'files' | 'hooks'>): ShutdownOptions {
  return { timeouts: FAST, statusRevision: async () => 'rev-120', makeRunId: () => 'run-1', ...over };
}
