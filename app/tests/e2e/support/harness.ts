/**
 * 격리된 Playwright Electron 하네스(TASK-020 REQ-1).
 *
 * 테스트마다 OS 임시 폴더 아래에 실행 전용 폴더를 만들고, 그 안의 userData · 홈 · 프로젝트 폴더만 쓰게 해서
 * 사용자의 설치본 AI-Stro 창이나 %APPDATA%\AI-Stro 와 섞이지 않게 한다.
 *  - `--user-data-dir=<임시>/userData` + APPDATA · LOCALAPPDATA · USERPROFILE 도 임시 폴더로 돌린다.
 *  - PATH 맨 앞에 가짜 CLI 폴더를 둔다 → 실제 codex/claude/agy 는 절대 실행되지 않는다(DEC-12).
 *  - 창이 만들어지기 전부터(실행 직후 컨텍스트 단위로) pageerror · console error · CSP 위반을 모으고, 예기치 않은 것이 1건이라도 있으면 실패시킨다.
 *  - 메인 프로세스 예외는 앱이 error.log 로만 남기므로, 끝날 때 error.log 를 읽어 테스트가 허용하지 않은 기록이 있으면 실패시킨다.
 *  - 종료 뒤 프로세스 트리와 실행 폴더 표식으로 고아 프로세스 0건을 확인하고 임시 폴더를 지운다.
 */

import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { _electron as electron, expect, test as base, type BrowserContext, type ConsoleMessage, type ElectronApplication, type Page, type TestInfo } from '@playwright/test';
import type { AiStroIpcBridge } from '../../../contracts/ipc-channels';
import type { PageWindow } from './page-dom';
import { APP_ROOT, BLOCKED_LOG, RUN_BASE, SHARED_ENV } from './paths';

export type FakeMode = 'idle' | 'tui' | 'exit' | 'hold' | 'fail';

/** page.evaluate 안에서 preload 브리지를 타입 있게 쓰기 위한 창 모양(렌더러 전용 global.d.ts 는 이 tsconfig 밖이다). */
export interface BridgeWindow {
  readonly aiStro?: { readonly ipc?: AiStroIpcBridge };
}

export interface ProcInfo {
  readonly pid: number;
  readonly ppid: number;
  readonly name: string;
  readonly commandLine: string;
  readonly created: string;
}

export interface ErrorLogEntry {
  readonly at: string;
  readonly scope: string;
  readonly code: string | null;
  readonly message: string;
  readonly meta: Readonly<Record<string, string | number | boolean | null>>;
}

const SYSTEM_ROOT = process.env['SystemRoot'] ?? 'C:\\Windows';
const POWERSHELL = path.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const TASKKILL = path.join(SYSTEM_ROOT, 'System32', 'taskkill.exe');
const CLOSE_TIMEOUT_MS = 25_000;
const ORPHAN_WAIT_MS = 15_000;
const PROCESS_LIST_TIMEOUT_MS = 20_000;
/** 실제 claude · agy 실행을 막는 대역 실행 파일 이름(global-setup). 버전 확인(`--version`) 말고는 실행되면 안 된다. */
const BLOCKER_EXES = new Set(['claude.exe', 'agy.exe']);
/** 하네스가 직접 바꾸는 환경 변수(대소문자 무시). 부모 값은 버린다. */
const OVERRIDDEN_ENV = new Set(['PATH', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'ELECTRON_RUN_AS_NODE', 'VITE_DEV_SERVER_URL', 'NODE_OPTIONS']);
/** 앱에 물려주지 않는 부모 환경 변수: AI 서비스 인증·설정 값(가짜 CLI만 돌지만 굳이 넘기지 않는다). */
const SECRET_ENV = /^(?:ANTHROPIC|OPENAI|CODEX|CLAUDE|GEMINI|GOOGLE|AWS|AZURE|GH|GITHUB)_|(?:_API_KEY|_TOKEN|_SECRET|_PASSWORD)$/i;

/** 실행 중인 모든 프로세스(이름 · 부모 · 명령줄 · 생성 시각). PID 재사용은 생성 시각으로 구분한다. */
export function listProcesses(): ProcInfo[] {
  const script =
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid=$_.ProcessId; ppid=$_.ParentProcessId; name=$_.Name; commandLine=[string]$_.CommandLine; created=[string]$_.CreationDate.ToFileTimeUtc() } } | ConvertTo-Json -Compress";
  const out = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
    // 동기 호출이 멈추면 테스트 제한 시간도 발동하지 못하므로 반드시 상한을 둔다.
    timeout: PROCESS_LIST_TIMEOUT_MS,
  });
  const parsed = JSON.parse(out) as ProcInfo | ProcInfo[];
  return Array.isArray(parsed) ? parsed : [parsed];
}

function descendantsOf(all: readonly ProcInfo[], rootPid: number): ProcInfo[] {
  const byParent = new Map<number, ProcInfo[]>();
  for (const p of all) byParent.set(p.ppid, [...(byParent.get(p.ppid) ?? []), p]);
  const root = all.find((p) => p.pid === rootPid);
  const out: ProcInfo[] = root ? [root] : [];
  const seen = new Set<number>([rootPid]);
  const queue = [rootPid];
  while (queue.length > 0) {
    const pid = queue.shift()!;
    for (const child of byParent.get(pid) ?? []) {
      // 부모보다 먼저 만들어진 프로세스는 PID가 재사용된 무관한 프로세스다.
      if (seen.has(child.pid) || (root !== undefined && BigInt(child.created) < BigInt(root.created))) continue;
      seen.add(child.pid);
      out.push(child);
      queue.push(child.pid);
    }
  }
  return out;
}

const procKey = (p: ProcInfo) => `${p.pid}@${p.created}`;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    execFile(TASKKILL, ['/T', '/F', '/PID', String(pid)], { windowsHide: true }, () => resolve());
  });
}

/** 렌더러에서 모은 오류. `unexpected()`가 비어 있지 않으면 테스트가 실패한다. */
export class Diagnostics {
  readonly pageErrors: string[] = [];
  readonly consoleErrors: string[] = [];
  readonly consoleWarnings: string[] = [];
  readonly cspViolations: string[] = [];
  readonly crashes: string[] = [];
  readonly mainOutput: string[] = [];
  readonly extraWindows: string[] = [];

  private onConsole(message: ConsoleMessage): void {
    const location = message.location();
    const text = `${message.text()} (${location.url}:${location.lineNumber})`;
    if (/Content[- ]Security[- ]Policy|violates the following/i.test(text)) this.cspViolations.push(text);
    if (message.type() === 'error') this.consoleErrors.push(text);
    else if (message.type() === 'warning') this.consoleWarnings.push(text);
  }

  /**
   * 컨텍스트 단위로 건다: 실행 직후(첫 창이 만들어지기 전)에 걸어 두면 초기 HTML·스크립트·글꼴 로드 중에 난
   * 콘솔 오류 · 처리되지 않은 예외도 놓치지 않는다(창 단위 리스너는 창이 뜬 뒤에야 걸 수 있다).
   */
  attachContext(context: BrowserContext): void {
    context.on('console', (message) => this.onConsole(message));
    context.on('weberror', (webError) => {
      const error = webError.error();
      this.pageErrors.push(error.stack ?? error.message);
    });
  }

  attachPage(page: Page): void {
    page.on('crash', () => this.crashes.push('렌더러 프로세스가 비정상 종료했습니다.'));
  }

  /** 모은 렌더러 오류를 비운다(오류를 일부러 일으켜 수집을 확인하는 자가 점검 테스트 전용). */
  clearRendererErrors(): void {
    this.pageErrors.length = 0;
    this.consoleErrors.length = 0;
    this.cspViolations.length = 0;
  }

  /** 예기치 않은 오류 전체(없어야 정상). */
  unexpected(): string[] {
    return [
      ...this.pageErrors.map((e) => `[pageerror] ${e}`),
      ...this.consoleErrors.map((e) => `[console.error] ${e}`),
      ...this.cspViolations.map((e) => `[csp] ${e}`),
      ...this.crashes.map((e) => `[crash] ${e}`),
      ...this.extraWindows.map((e) => `[window] ${e}`),
      ...this.mainOutput.filter((line) => /Uncaught|UnhandledPromiseRejection|Unhandled promise rejection/i.test(line)).map((e) => `[main] ${e}`),
    ];
  }
}

export interface CloseReport {
  readonly forced: boolean;
  readonly orphans: readonly ProcInfo[];
  /** 종료 직전 앱 프로세스 트리에 있던 claude/agy 대역 실행(버전 확인 제외). 있으면 안 된다. */
  readonly blockedBinaries: readonly string[];
  /** 프로세스 목록을 읽지 못해 고아 검사를 끝내지 못한 사유(정상이면 null). */
  readonly checkError: string | null;
}

const NOTHING_CLOSED: CloseReport = { forced: false, orphans: [], blockedBinaries: [], checkError: null };
const describeProc = (p: ProcInfo) => `${p.name}(${p.pid}) ${p.commandLine}`;

export class AppHandle {
  readonly root: string;
  readonly marker: string;
  readonly userDataDir: string;
  readonly homeDir: string;
  readonly binDir: string;
  readonly projectsDir: string;
  readonly diagnostics = new Diagnostics();
  private electronApp: ElectronApplication | null = null;
  private currentPage: Page | null = null;
  /** close() 가 찾아낸(또는 확인하지 못한) 남은 프로세스. destroy() 가 항상 정리한다. */
  private readonly leftovers = new Map<string, ProcInfo>();
  private readonly allowedErrorScopes = new Set<string>();

  constructor() {
    mkdirSync(RUN_BASE, { recursive: true });
    // 프로젝트 등록 경로가 realpath 로 정규화되므로(8.3 짧은 이름 등) 처음부터 실제 경로를 쓴다.
    this.root = realpathSync.native(mkdtempSync(path.join(RUN_BASE, 'run-')));
    this.marker = path.basename(this.root);
    this.userDataDir = path.join(this.root, 'userData');
    this.homeDir = path.join(this.root, 'home');
    this.binDir = path.join(this.root, 'bin');
    this.projectsDir = path.join(this.root, 'projects');
    for (const dir of [this.userDataDir, this.binDir, this.projectsDir, path.join(this.homeDir, 'AppData', 'Roaming'), path.join(this.homeDir, 'AppData', 'Local')]) {
      mkdirSync(dir, { recursive: true });
    }
    // 가짜 codex: 실행 폴더 안에 두어 명령줄에 실행 표식이 남게 한다(고아 검사용).
    copyFileSync(path.join(__dirname, 'fake-cli.cjs'), path.join(this.binDir, 'fake-cli.cjs'));
    cpSync(path.join(__dirname, 'mock-protocol'), path.join(this.binDir, 'mock-protocol'), { recursive: true });
    writeFileSync(path.join(this.binDir, 'codex.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0fake-cli.cjs" %*\r\n`, 'utf8');
    writeFileSync(path.join(this.binDir, 'copilot.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0fake-cli.cjs" --e2e-copilot %*\r\n`, 'utf8');
    this.setFakeMode('idle');
  }

  get app(): ElectronApplication {
    if (this.electronApp === null) throw new Error('앱이 실행 중이 아닙니다.');
    return this.electronApp;
  }

  get page(): Page {
    if (this.currentPage === null) throw new Error('앱 창이 없습니다.');
    return this.currentPage;
  }

  get running(): boolean {
    return this.electronApp !== null;
  }

  /** 다음에 시작되는 가짜 CLI의 동작을 정한다. */
  setFakeMode(mode: FakeMode): void {
    writeFileSync(path.join(this.binDir, 'mode.txt'), `${mode}\n`, 'utf8');
  }

  private readJsonl<T>(file: string): T[] {
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as T);
  }

  /** 가짜 CLI가 실행된 기록(인자 · 작업 폴더 · 모드). */
  fakeLaunches(): { readonly args: readonly string[]; readonly cwd: string; readonly mode: FakeMode }[] {
    return this.readJsonl(path.join(this.binDir, 'launches.jsonl'));
  }

  /** 가짜 CLI가 받은 입력 줄. */
  fakeInputs(): string[] {
    return this.readJsonl<{ readonly line: string }>(path.join(this.binDir, 'inputs.jsonl')).map((entry) => entry.line);
  }

  protocolFrames(): { readonly method?: string; readonly params?: Record<string, unknown> }[] {
    return this.readJsonl(path.join(this.root, 'protocol.jsonl'));
  }

  protocolInputs(): string[] {
    return this.protocolFrames().filter(frame => frame.method === 'turn/start').flatMap(frame => {
      const input = frame.params?.['input'] as { type: string; text?: string }[] | undefined;
      return input?.filter(part => part.type === 'text').map(part => part.text ?? '') ?? [];
    });
  }

  /** 가짜 CLI가 프로젝트 폴더에서 실제로 읽은 파일(START.md 킥오프 응답 시). */
  fakeReads(): { readonly file: string; readonly ok: boolean; readonly bytes: number }[] {
    return this.readJsonl(path.join(this.binDir, 'reads.jsonl'));
  }

  get errorLogPath(): string {
    return path.join(this.userDataDir, 'logs', 'error.log');
  }

  /** userData/logs/error.log 의 JSONL 기록(파일이 없으면 빈 배열). */
  errorLog(): ErrorLogEntry[] {
    return this.readJsonl<ErrorLogEntry>(this.errorLogPath);
  }

  /**
   * 이 테스트가 일부러 일으키는 실패의 error.log 범위(scope)를 알린다.
   * 알리지 않은 범위의 기록이 남으면(예: main.uncaughtException) 픽스처가 테스트를 실패시킨다.
   */
  allowErrorLog(...scopes: string[]): void {
    for (const scope of scopes) this.allowedErrorScopes.add(scope);
  }

  unexpectedErrorLog(entries: readonly ErrorLogEntry[]): string[] {
    return entries.filter((entry) => !this.allowedErrorScopes.has(entry.scope)).map((entry) => `${entry.scope}: ${entry.message}`);
  }

  projectDir(...segments: string[]): string {
    return path.join(this.projectsDir, ...segments);
  }

  /** 차단 대역 codex.cmd 가 지금까지 실행된 횟수(늘지 않아야 정상: 가짜 CLI를 건너뛴 실행이 없었다는 뜻). */
  static blockedCliLaunches(): number {
    const shared = process.env[SHARED_ENV];
    if (shared === undefined) return 0;
    try {
      return readFileSync(path.join(shared, BLOCKED_LOG), 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '').length;
    } catch {
      return 0;
    }
  }

  private buildEnv(): Record<string, string> {
    const shared = process.env[SHARED_ENV];
    if (shared === undefined || !['claude.exe', 'agy.exe', 'codex.cmd', 'copilot.cmd', 'copilot.exe', 'gh.exe'].every((name) => existsSync(path.join(shared, name)))) {
      throw new Error('공용 대역 실행 파일 폴더가 준비되지 않았습니다(global-setup 미실행).');
    }
    const env: Record<string, string> = {};
    let parentPath = '';
    for (const [key, value] of Object.entries(process.env)) {
      if (value === undefined) continue;
      if (key.toUpperCase() === 'PATH') parentPath = value;
      if (OVERRIDDEN_ENV.has(key.toUpperCase()) || SECRET_ENV.test(key)) continue;
      env[key] = value;
    }
    env['Path'] = [this.binDir, shared, parentPath].filter((part) => part !== '').join(';');
    env['USERPROFILE'] = this.homeDir;
    env['HOME'] = this.homeDir;
    env['APPDATA'] = path.join(this.homeDir, 'AppData', 'Roaming');
    env['LOCALAPPDATA'] = path.join(this.homeDir, 'AppData', 'Local');
    env['AISTRO_MOCK_STATE_DIR'] = path.join(this.root, 'protocol-state');
    env['AISTRO_MOCK_LOG'] = path.join(this.root, 'protocol.jsonl');
    return env;
  }

  /** 앱을 띄우고 첫 창이 그려질 때까지 기다린다. */
  async start(): Promise<Page> {
    if (this.electronApp !== null) throw new Error('앱이 이미 실행 중입니다.');
    // electron 패키지를 Node에서 require 하면 실행 파일 경로 문자열을 돌려준다.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const executablePath = require('electron') as unknown as string;
    const app = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${this.userDataDir}`, APP_ROOT],
      cwd: APP_ROOT,
      env: this.buildEnv(),
      timeout: 60_000,
    });
    this.electronApp = app;
    const collect = (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) if (line.trim() !== '') this.diagnostics.mainOutput.push(line);
    };
    app.process().stdout?.on('data', collect);
    app.process().stderr?.on('data', collect);
    // 진단 수집은 첫 창을 기다리기 전에 건다(부팅 중 오류를 놓치지 않도록).
    const context = app.context();
    this.diagnostics.attachContext(context);
    app.on('window', (opened) => {
      if (app.windows().length > 1) this.diagnostics.extraWindows.push(`예상하지 못한 추가 창: ${opened.url()}`);
    });
    // CSP 위반은 콘솔 외에 DOM 이벤트로도 모은다(콘솔 문구가 바뀌어도 놓치지 않도록). 문서가 만들어질 때마다 먼저 실행된다.
    const installCspProbe = () => {
      const w = globalThis as unknown as PageWindow & { __aistroCsp?: string[] };
      if (w.__aistroCsp !== undefined) return;
      w.__aistroCsp = [];
      w.document.addEventListener('securitypolicyviolation', (e) => {
        w.__aistroCsp?.push(`${e.violatedDirective} ← ${e.blockedURI || 'inline'} (${e.sourceFile ?? ''}:${e.lineNumber})`);
      });
    };
    await context.addInitScript(installCspProbe);
    const page = await app.firstWindow();
    this.diagnostics.attachPage(page);
    this.currentPage = page;
    await page.waitForLoadState('domcontentloaded');
    // 초기화 스크립트 등록보다 문서가 먼저 만들어진 경우를 대비한 보강(이미 걸려 있으면 아무것도 하지 않는다).
    await page.evaluate(installCspProbe);
    await page.waitForFunction(() => ((globalThis as unknown as PageWindow).document.getElementById('root')?.childElementCount ?? 0) > 0, undefined, { timeout: 30_000 });
    return page;
  }

  /** 페이지에 쌓인 CSP 위반 이벤트를 진단 기록으로 옮긴다(종료 직전에 자동 호출). */
  async drainCspEvents(): Promise<void> {
    const page = this.currentPage;
    if (page === null || page.isClosed()) return;
    const events = await page
      .evaluate(() => (globalThis as unknown as { __aistroCsp?: string[] }).__aistroCsp?.splice(0) ?? [])
      .catch(() => [] as string[]);
    for (const event of events) this.diagnostics.cspViolations.push(`securitypolicyviolation: ${event}`);
  }

  /**
   * 앱을 정상 종료하고, 남은 프로세스가 없는지 확인한다.
   * 프로세스 목록 조회가 실패하거나 멈춰도 앱 종료는 반드시 진행하고, 그 사실을 checkError 로 돌려준다.
   */
  async close(): Promise<CloseReport> {
    const app = this.electronApp;
    if (app === null) return NOTHING_CLOSED;
    await this.drainCspEvents();
    const pid = app.process().pid;
    let checkError: string | null = null;
    let tree: ProcInfo[] = [];
    try {
      tree = pid === undefined ? [] : descendantsOf(listProcesses(), pid);
    } catch (error) {
      checkError = `종료 전 프로세스 목록 조회 실패: ${error instanceof Error ? error.message : String(error)}`;
    }
    const blockedBinaries = tree.filter((p) => BLOCKER_EXES.has(p.name.toLowerCase()) && !p.commandLine.includes('--version')).map(describeProc);
    let forced = false;
    const closed = app.close().then(() => true, () => true);
    const done = await Promise.race([closed, sleep(CLOSE_TIMEOUT_MS).then(() => false)]);
    if (!done) {
      forced = true;
      if (pid !== undefined) await killTree(pid);
    }
    this.electronApp = null;
    this.currentPage = null;

    const watched = new Set(tree.map(procKey));
    const deadline = Date.now() + ORPHAN_WAIT_MS;
    let orphans: ProcInfo[] = [];
    try {
      for (;;) {
        orphans = listProcesses().filter((p) => watched.has(procKey(p)) || p.commandLine.includes(this.marker));
        if (orphans.length === 0 || Date.now() > deadline) break;
        await sleep(500);
      }
    } catch (error) {
      checkError ??= `종료 후 프로세스 목록 조회 실패: ${error instanceof Error ? error.message : String(error)}`;
      // 확인하지 못했으면 종료 전 트리 전체를 정리 대상으로 남긴다(이미 끝난 프로세스는 destroy 에서 걸러진다).
      orphans = tree;
    }
    for (const orphan of orphans) this.leftovers.set(procKey(orphan), orphan);
    return { forced, orphans, blockedBinaries, checkError };
  }

  /** 같은 userData로 앱을 껐다 켠다(영속 상태 검증용). */
  async restart(): Promise<{ readonly page: Page; readonly report: CloseReport }> {
    const report = await this.close();
    const page = await this.start();
    return { page, report };
  }

  /**
   * 남은 프로세스를 강제로 정리하고 실행 폴더를 지운다(테스트 결과와 무관하게 항상 실행).
   * 재시작 도중 실패해 보고되지 못한 프로세스도 여기서 정리한다. PID가 다른 프로세스에 재사용됐으면 건드리지 않는다.
   */
  async destroy(): Promise<void> {
    if (this.leftovers.size > 0) {
      let alive: Set<string> | null = null;
      try {
        alive = new Set(listProcesses().map(procKey));
      } catch {
        alive = null;
      }
      for (const [key, orphan] of this.leftovers) if (alive === null || alive.has(key)) await killTree(orphan.pid);
      this.leftovers.clear();
    }
    if (path.dirname(this.root) === realpathSync.native(RUN_BASE) && this.marker.startsWith('run-')) {
      rmSync(this.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
    }
  }
}

async function attachFailureEvidence(handle: AppHandle, testInfo: TestInfo): Promise<void> {
  if (testInfo.status === testInfo.expectedStatus) return;
  if (handle.running && !handle.page.isClosed()) {
    const shot = testInfo.outputPath('failure.png');
    await handle.page.screenshot({ path: shot }).catch(() => undefined);
    if (existsSync(shot)) await testInfo.attach('failure-screenshot', { path: shot, contentType: 'image/png' });
  }
  await testInfo.attach('main-output', { body: handle.diagnostics.mainOutput.join('\n'), contentType: 'text/plain' });
  await testInfo.attach('renderer-warnings', { body: handle.diagnostics.consoleWarnings.join('\n'), contentType: 'text/plain' });
  if (existsSync(handle.errorLogPath)) await testInfo.attach('error.log', { body: readFileSync(handle.errorLogPath, 'utf8'), contentType: 'text/plain' });
}

/**
 * `aistro` 픽스처: 격리 환경으로 앱을 띄워 넘겨주고, 끝나면 종료 · 오류 0건 · 고아 0건 · 임시 폴더 삭제를 확인한다.
 * 정리 단계는 앞 단계가 실패해도 끝까지 실행하고, 정리 중 실패는 모아서 마지막에 테스트 실패로 알린다.
 */
export const test = base.extend<{ aistro: AppHandle }>({
  aistro: async ({}, use, testInfo) => {
    const handle = new AppHandle();
    const blockedBefore = AppHandle.blockedCliLaunches();
    const cleanupErrors: string[] = [];
    const guarded = async <T>(label: string, fallback: T, step: () => T | Promise<T>): Promise<T> => {
      try {
        return await step();
      } catch (error) {
        cleanupErrors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        return fallback;
      }
    };
    let report: CloseReport = NOTHING_CLOSED;
    let logged: ErrorLogEntry[] = [];
    try {
      await handle.start();
      await use(handle);
    } finally {
      await attachFailureEvidence(handle, testInfo).catch(() => undefined);
      report = await guarded('앱 종료', NOTHING_CLOSED, () => handle.close());
      // error.log 는 실행 폴더와 함께 지워지므로 지우기 전에 읽어 둔다.
      logged = await guarded('error.log 읽기', [], () => handle.errorLog());
      await guarded('임시 실행 폴더 정리', undefined, () => handle.destroy());
    }
    expect(cleanupErrors, '정리 단계가 오류 없이 끝나야 합니다').toEqual([]);
    expect(report.checkError, '고아 프로세스 검사를 끝까지 수행해야 합니다').toBeNull();
    expect(handle.diagnostics.unexpected(), '예기치 않은 렌더러/메인 오류가 없어야 합니다').toEqual([]);
    expect(handle.unexpectedErrorLog(logged), 'error.log 에 테스트가 허용하지 않은 실패 기록이 없어야 합니다').toEqual([]);
    expect(report.forced, '앱이 제한 시간 안에 스스로 종료해야 합니다').toBe(false);
    expect(report.orphans.map(describeProc), '종료 뒤 남은 프로세스가 없어야 합니다').toEqual([]);
    expect(existsSync(handle.root), '임시 실행 폴더가 지워져야 합니다').toBe(false);
    expect(AppHandle.blockedCliLaunches() - blockedBefore, '가짜 CLI를 건너뛴 실행(차단 대역 codex 실행)이 없어야 합니다').toBe(0);
    expect(report.blockedBinaries, '차단 대역 claude/agy 가 세션으로 실행되면 안 됩니다').toEqual([]);
  },
});

/**
 * 눈으로 확인할 화면 캡처. 환경 변수 AISTRO_E2E_SHOTS 에 폴더를 주었을 때만 저장한다(기본은 아무것도 남기지 않음).
 */
export async function snap(page: Page, name: string): Promise<void> {
  const dir = process.env['AISTRO_E2E_SHOTS'];
  if (dir === undefined || dir === '') return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

/** 창의 한 영역을 실제로 캡처해 서로 다른 색 수를 센다(빈 화면인지, 글자가 그려졌는지 확인용). */
export async function distinctColors(app: ElectronApplication, rect: { x: number; y: number; width: number; height: number }): Promise<number> {
  return app.evaluate(async ({ BrowserWindow }, r) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return 0;
    const image = await win.webContents.capturePage({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
    const bitmap = image.toBitmap();
    const colors = new Set<number>();
    for (let i = 0; i + 3 < bitmap.length; i += 4) {
      colors.add((bitmap[i]! << 16) | (bitmap[i + 1]! << 8) | bitmap[i + 2]!);
      if (colors.size > 4096) break;
    }
    return colors.size;
  }, rect);
}

export { expect };
