/**
 * 사용 가이드 전용 예시 프로젝트 자동 캡처.
 * 기존 설치본·사용자 데이터와 격리된 임시 폴더에서 이미 빌드된 app/dist 를 띄워
 * WebP 슬라이드를 app/src/renderer/assets/guide-slides/ 에 저장한다.
 * `--only=v18` 이면 기존 01~10 은 덮어쓰지 않고 v1.8.0 신기능 11~14 만 생성한다.
 * `--only=v242` 이면 기존 01~14 를 보존하고 15~18 만 생성한다.
 */
import { execFile, execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '..');
const require = createRequire(path.join(APP_ROOT, 'package.json'));
const { _electron: electron } = require('@playwright/test');
const executablePath = require('electron');

const OUT_DIR = path.join(APP_ROOT, 'src', 'renderer', 'assets', 'guide-slides');
const E2E_SUPPORT = path.join(APP_ROOT, 'tests', 'e2e', 'support');
const DIST_MAIN = path.join(APP_ROOT, 'dist', 'src', 'main', 'index.js');
const DIST_PRELOAD = path.join(APP_ROOT, 'dist', 'src', 'preload', 'index.js');
const DIST_RENDERER = path.join(APP_ROOT, 'dist', 'renderer', 'index.html');
const WINDOW_SIZE = { width: 1280, height: 800 };
const WEBP_QUALITY = 0.86;
const MAX_SLIDE_BYTES = 400 * 1024;
const ONLY_V18 = process.argv.includes('--only=v18');
const ONLY_V242 = process.argv.includes('--only=v242');
const CLOSE_TIMEOUT_MS = 25_000;
const ORPHAN_WAIT_MS = 15_000;
const SYSTEM_ROOT = process.env.SystemRoot ?? 'C:\\Windows';
const POWERSHELL = path.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const TASKKILL = path.join(SYSTEM_ROOT, 'System32', 'taskkill.exe');
const OVERRIDDEN_ENV = new Set([
  'PATH', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA',
  'ELECTRON_RUN_AS_NODE', 'VITE_DEV_SERVER_URL', 'NODE_OPTIONS',
]);
const SECRET_ENV = /^(?:ANTHROPIC|OPENAI|CODEX|CLAUDE|GEMINI|GOOGLE|AWS|AZURE|GH|GITHUB)_|(?:_API_KEY|_TOKEN|_SECRET|_PASSWORD)$/i;
const PII_RE = /C:\\Users\\[^\\\s"'<>]+|OneDrive/gi;

const SLIDE_IDS = [
  '01-office-overview',
  '02-head-chat',
  '03-inspector-memo',
  '04-approval-center',
  '05-work-tree',
  '06-preview-pane',
  '07-settings-permissions',
  '08-settings-org',
  '09-setup-wizard',
  '10-sidebar-quota',
];
const V18_SLIDE_IDS = [
  '11-office-atelier',
  '12-mcp-toolbox',
  '13-body-progress-model',
  '14-org-proposal-mcp',
];
const V242_SLIDE_IDS = [
  '15-remote-mobile-pair',
  '16-project-import-export',
  '17-tablet-portrait-office',
  '18-settings-labs',
];
const pinLog = [];

function log(message) {
  process.stdout.write(`[capture] ${message}\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killTree(pid) {
  return new Promise((resolve) => {
    execFile(TASKKILL, ['/T', '/F', '/PID', String(pid)], { windowsHide: true }, () => resolve());
  });
}

function listProcesses() {
  const script =
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid=$_.ProcessId; ppid=$_.ParentProcessId; name=$_.Name; commandLine=[string]$_.CommandLine; created=[string]$_.CreationDate.ToFileTimeUtc() } } | ConvertTo-Json -Compress";
  const out = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
    timeout: 20_000,
  });
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function linkOrCopy(source, target) {
  try {
    const { linkSync } = require('node:fs');
    linkSync(source, target);
  } catch {
    copyFileSync(source, target);
  }
}

function writeCmd(file, body) {
  writeFileSync(file, body, 'utf8');
}

function seedWorkspace(dir) {
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  mkdirSync(path.join(dir, 'docs'), { recursive: true });
  writeFileSync(
    path.join(dir, 'README.md'),
    ['# AI-Stro Demo', '', '가이드 촬영용 예시 프로젝트입니다.', '실제 사용자 폴더·계정 정보는 들어 있지 않습니다.', ''].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'src', 'welcome.ts'),
    ['export function greet(name: string): string {', "  return `안녕하세요, ${name}님`;", '}', ''].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'docs', 'overview.md'),
    ['# 예시 문서', '', '이 문서는 프리뷰어 화면을 보여 주기 위한 샘플입니다.', ''].join('\n'),
    'utf8',
  );
}

function seedMcpToolbox(userDataDir) {
  writeFileSync(
    path.join(userDataDir, 'mcp-toolbox.json'),
    `${JSON.stringify({
      version: 1,
      enabled: { 'local-verify': true },
      customServers: [],
      roleBindings: {},
    }, null, 2)}\n`,
    'utf8',
  );
}

function clampPct(value) {
  return Math.min(98, Math.max(2, Math.round(value)));
}

function pngSize(buf) {
  if (buf.length < 24 || buf.subarray(1, 4).toString('ascii') !== 'PNG') return { w: 0, h: 0 };
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function seedPlanFiles(dir) {
  const plan = path.join(dir, '_ai_hub', '00_plan');
  mkdirSync(plan, { recursive: true });
  writeFileSync(
    path.join(plan, 'STATUS.md'),
    [
      '| 작업 ID | 담당 AI | 제목 | 상태 | 지시서 경로 | 보고서 경로 |',
      '| --- | --- | --- | --- | --- | --- |',
      '| 예시-A | claude | 로그인 화면 다듬기 | 검수완료 | — | — |',
      '| 예시-B | codex | 대시보드 목록 연결 | 발행됨 | — | — |',
      '| 예시-C | grok | 검색창 빠른 입력 | 진행 중 | — | — |',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(plan, 'DECISION_LOG.md'),
    ['# 결정 기록', '', '| 번호 | 내용 | 근거 |', '| --- | --- | --- |', '| 1 | 예시 테마를 파랑으로 통일 | 가이드 촬영 |', ''].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(plan, 'CONTRACTS.md'),
    ['# 예시 계약', '', '- 화면 구성은 지휘실 · 실무팀 · 문서팀 세 갈래로 나눈다.', ''].join('\n'),
    'utf8',
  );
}

function buildEnv(binDir, sharedDir, homeDir, root) {
  const env = {};
  let parentPath = '';
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.toUpperCase() === 'PATH') parentPath = value;
    if (OVERRIDDEN_ENV.has(key.toUpperCase()) || SECRET_ENV.test(key)) continue;
    env[key] = value;
  }
  env.Path = [binDir, sharedDir, parentPath].filter(Boolean).join(';');
  env.PATH = env.Path;
  env.USERPROFILE = homeDir;
  env.HOME = homeDir;
  env.APPDATA = path.join(homeDir, 'AppData', 'Roaming');
  env.LOCALAPPDATA = path.join(homeDir, 'AppData', 'Local');
  env.ELECTRON_FORCE_DEVICE_SCALE_FACTOR = '1';
  env.AISTRO_MOCK_STATE_DIR = path.join(root, 'protocol-state');
  env.AISTRO_MOCK_LOG = path.join(root, 'protocol.jsonl');
  mkdirSync(env.AISTRO_MOCK_STATE_DIR, { recursive: true });
  return env;
}

function prepareFakeCli(root) {
  const binDir = path.join(root, 'bin');
  const sharedDir = path.join(root, 'shared-bin');
  const homeDir = path.join(root, 'home');
  for (const dir of [
    binDir,
    sharedDir,
    path.join(homeDir, 'AppData', 'Roaming'),
    path.join(homeDir, 'AppData', 'Local'),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  copyFileSync(path.join(E2E_SUPPORT, 'fake-cli.cjs'), path.join(binDir, 'fake-cli.cjs'));
  cpSync(path.join(E2E_SUPPORT, 'mock-protocol'), path.join(binDir, 'mock-protocol'), { recursive: true });
  writeFileSync(path.join(binDir, 'mode.txt'), 'idle\n', 'utf8');
  writeCmd(
    path.join(binDir, 'codex.cmd'),
    `@echo off\r\n"${process.execPath}" "%~dp0fake-cli.cjs" %*\r\n`,
  );
  writeCmd(
    path.join(binDir, 'copilot.cmd'),
    `@echo off\r\n"${process.execPath}" "%~dp0fake-cli.cjs" --e2e-copilot %*\r\n`,
  );
  writeCmd(
    path.join(binDir, 'claude.cmd'),
    `@echo off\r\nif /I "%~1"=="--version" (echo claude 2.0.0& exit /b 0)\r\n"${process.execPath}" "%~dp0fake-cli.cjs" %*\r\n`,
  );
  writeCmd(
    path.join(binDir, 'agy.cmd'),
    `@echo off\r\nif /I "%~1"=="--version" (echo agy 1.5.28& exit /b 0)\r\n"${process.execPath}" "%~dp0fake-cli.cjs" %*\r\n`,
  );
  writeCmd(
    path.join(binDir, 'grok.cmd'),
    `@echo off\r\nif /I "%~1"=="--version" (echo grok 1.0.0& exit /b 0)\r\n"${process.execPath}" "%~dp0fake-cli.cjs" %*\r\n`,
  );
  writeCmd(
    path.join(binDir, 'deepseek.cmd'),
    `@echo off\r\nif /I "%~1"=="--version" (echo deepseek 1.0.0& exit /b 0)\r\n"${process.execPath}" "%~dp0fake-cli.cjs" %*\r\n`,
  );
  for (const name of ['claude.exe', 'agy.exe', 'copilot.exe', 'gh.exe', 'grok.exe', 'deepseek.exe']) {
    linkOrCopy(process.execPath, path.join(sharedDir, name));
  }
  writeCmd(
    path.join(sharedDir, 'codex.cmd'),
    `@echo off\r\necho [AI-Stro capture] real CLI blocked\r\nexit /b 97\r\n`,
  );
  writeCmd(
    path.join(sharedDir, 'copilot.cmd'),
    `@echo off\r\necho [AI-Stro capture] real CLI blocked\r\nexit /b 97\r\n`,
  );
  return { binDir, sharedDir, homeDir };
}

async function waitVisible(locator, timeout = 30_000) {
  await locator.first().waitFor({ state: 'visible', timeout });
  return locator.first();
}

async function waitEnabled(locator, timeout = 20_000) {
  const target = locator.first();
  await target.waitFor({ state: 'visible', timeout });
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await target.isEnabled()) return target;
    await sleep(200);
  }
  throw new Error('버튼이 활성화되지 않았습니다.');
}

async function dumpPage(page, label) {
  try {
    const info = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('button, [role="tab"], [role="dialog"]')]
        .map((el) => (el.getAttribute('aria-label') || el.textContent || el.className || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 50);
      return {
        title: document.title,
        text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 1800),
        buttons,
      };
    });
    log(`${label} title=${info.title}`);
    log(`${label} text=${info.text}`);
    log(`${label} controls=${JSON.stringify(info.buttons)}`);
  } catch (error) {
    log(`${label} dump failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function redactPii(page) {
  await page.evaluate((patternSource) => {
    const re = new RegExp(patternSource, 'gi');
    const scrub = (value) => (typeof value === 'string' ? value.replace(re, '[demo]') : value);
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        const next = scrub(node.textContent ?? '');
        if (next !== node.textContent) node.textContent = next;
        return;
      }
      if (node.nodeType === 1) {
        for (const attr of ['title', 'aria-label', 'placeholder', 'value']) {
          const current = node.getAttribute?.(attr);
          if (current && re.test(current)) node.setAttribute(attr, scrub(current));
        }
        if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
          const el = node;
          if (typeof el.value === 'string' && re.test(el.value)) el.value = scrub(el.value);
        }
        for (const child of node.childNodes ?? []) walk(child);
      }
    };
    walk(document.body);
  }, PII_RE.source);
}

async function pngToWebp(page, png, quality, frameWidth) {
  const b64 = png.toString('base64');
  const dataUrl = await page.evaluate(async ({ payload, quality, frameWidth }) => {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'image/png' });
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = frameWidth ?? bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d 없음');
    ctx.fillStyle = '#101114';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, Math.floor((canvas.width - bitmap.width) / 2), 0);
    bitmap.close();
    return canvas.toDataURL('image/webp', quality);
  }, { payload: b64, quality, frameWidth });
  if (!dataUrl.startsWith('data:image/webp;base64,')) {
    throw new Error(`WebP data URL이 아닙니다: ${dataUrl.slice(0, 40)}`);
  }
  return Buffer.from(dataUrl.slice('data:image/webp;base64,'.length), 'base64');
}

function assertWebp(buf, id) {
  if (buf.length < 12) throw new Error(`${id}: WebP가 너무 작음 (${buf.length})`);
  const riff = buf.subarray(0, 4).toString('ascii');
  const webp = buf.subarray(8, 12).toString('ascii');
  if (riff !== 'RIFF' || webp !== 'WEBP') {
    throw new Error(`${id}: WebP 매직 헤더가 아님 (${riff}/${webp})`);
  }
}

async function capturePng(page, app) {
  try {
    const b64 = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) throw new Error('창 없음');
      const image = await win.webContents.capturePage();
      return image.toPNG().toString('base64');
    });
    return Buffer.from(b64, 'base64');
  } catch (error) {
    log(`capturePage fallback to playwright: ${error instanceof Error ? error.message : String(error)}`);
    return await page.screenshot({ type: 'png', animations: 'disabled', timeout: 8_000 });
  }
}

async function captureSlide(page, app, id, { overwrite = true, fitGuideFrame = false } = {}) {
  const dest = path.join(OUT_DIR, `${id}.webp`);
  if (!overwrite && existsSync(dest)) {
    log(`skip existing ${id}.webp`);
    return dest;
  }
  await dismissBanners(page);
  await sleep(200);
  await redactPii(page);
  const png = await capturePng(page, app);
  const dim = pngSize(png);
  const frameWidth = fitGuideFrame ? Math.max(dim.w, Math.round(dim.h * 1.6)) : dim.w;
  log(`png ${id} ${dim.w}x${dim.h}, frame ${frameWidth}x${dim.h}`);
  let quality = WEBP_QUALITY;
  let webp = await pngToWebp(page, png, quality, frameWidth);
  while (webp.length > MAX_SLIDE_BYTES && quality > 0.55) {
    quality -= 0.08;
    webp = await pngToWebp(page, png, quality, frameWidth);
  }
  assertWebp(webp, id);
  if (webp.length >= MAX_SLIDE_BYTES) throw new Error(`${id}: WebP 용량 제한 초과`);
  writeFileSync(dest, webp);
  log(`saved ${id}.webp ${webp.length} bytes q=${quality.toFixed(2)} png=${dim.w}x${dim.h}`);
  return dest;
}

async function setWindowSize(app, size = WINDOW_SIZE) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    win.setMinimumSize(Math.min(1024, size.width), 640);
    if (typeof win.setContentSize === 'function') win.setContentSize(size.width, size.height);
    else win.setSize(size.width, size.height, false);
    win.center();
  }, size);
}

async function dismissFirstRun(page) {
  const firstRun = page.getByRole('dialog', { name: /첫 실행/ });
  if (await firstRun.count()) {
    const start = firstRun.getByRole('button', { name: /시작하기|닫기/ });
    if (await start.count()) await start.first().click();
  }
}

async function createDemoProject(page, dirPath, { disableExtra = [] } = {}) {
  const dialog = page.getByRole('dialog', { name: '새 프로젝트 만들기' });
  await waitVisible(dialog, 45_000);
  await dumpPage(page, 'wizard-1');
  const git = dialog.getByRole('checkbox', { name: /Git 자동 초기화/ });
  if (await git.count()) {
    if (await git.isChecked()) await git.uncheck();
  }
  await dialog.locator('#wiz-dir').fill(dirPath);
  const next = dialog.getByRole('button', { name: '다음 단계 →' });
  await next.waitFor({ state: 'visible' });
  await next.click();
  await waitVisible(dialog.getByText(/단계 2/));
  for (const ai of ['claude', 'gemini', 'copilot', 'deepseek', 'grok', ...disableExtra]) {
    const plan = dialog.locator(`#plan-${ai}`);
    if (await plan.count()) await plan.selectOption('disabled').catch(() => undefined);
  }
  await dumpPage(page, 'wizard-2');
  await next.click();
  await waitVisible(dialog.getByText(/단계 3/));
  await dialog.locator('#wiz-name').fill('AI-Stro Demo');
  const setupAi = dialog.locator('#wiz-setup-ai');
  if (await setupAi.count()) {
    await setupAi.selectOption('codex').catch(() => undefined);
  }
  const setupModel = dialog.locator('#wiz-setup-model');
  if (await setupModel.count()) {
    await page.waitForFunction(() => {
      const el = document.querySelector('#wiz-setup-model');
      return !!el && String(el.value ?? '').trim().length > 0;
    }, null, { timeout: 20_000 }).catch(() => log('setup-model 값을 기다리지 못함'));
  }
  await dumpPage(page, 'wizard-3');
  const create = dialog.getByRole('button', { name: '프로젝트 생성', exact: true });
  await create.click();
  await dumpPage(page, 'wizard-after-create');
  try {
    await dialog.waitFor({ state: 'hidden', timeout: 60_000 });
  } catch {
    const notice = await dialog.innerText().catch(() => '');
    throw new Error(`프로젝트 생성이 끝나지 않았습니다. 마법사 본문: ${notice.replace(/\s+/g, ' ').slice(0, 800)}`);
  }
}

async function driveSetupAndCaptureWizard(page, app, { captureWizard = true, preferTokenSave = false } = {}) {
  await dumpPage(page, 'after-create');
  const answerBox = page.locator('#setup-answer-input');
  const stepper = page.getByLabel('Set-UP 진행 단계');
  const oldModal = page.getByRole('dialog', { name: /프로젝트 초기 셋업/ });
  const started = Date.now();
  while (Date.now() - started < 60_000) {
    if ((await answerBox.count()) > 0 || (await stepper.count()) > 0 || (await oldModal.count()) > 0) break;
    await sleep(300);
  }
  await dumpPage(page, 'setup-ready');

  if (await answerBox.count()) {
    const answer =
      '팀 내부 운영자와 기획자가 쓰는 웹 대시보드를 만들고 싶습니다. 핵심 기능은 로그인, 대시보드, 검색입니다. 기술 스택은 TypeScript와 Electron 데스크톱이고 네이티브 앱은 제외합니다.';
    await waitVisible(answerBox, 10_000);
    await answerBox.fill(answer);
    await page.getByRole('button', { name: '답변 보내기' }).click();
  }

  const confirm = page.getByRole('button', { name: /이대로 확정/ });
  try {
    await confirm.waitFor({ state: 'visible', timeout: 40_000 });
    if (await confirm.isEnabled()) await confirm.click();
  } catch {
    log('plan-review 확정 버튼을 기다리지 못함 — 현재 셋업 화면을 촬영');
  }

  const slider = page.locator('.setup-eff-range, input[type="range"]');
  try {
    await slider.first().waitFor({ state: 'visible', timeout: 20_000 });
    if (preferTokenSave) {
      await slider.first().evaluate((el) => {
        const max = String(el.max || '5');
        el.value = max;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }).catch(() => log('효율 슬라이더 5단계 설정 실패'));
      await sleep(200);
    }
  } catch {
    log('1~5단계 슬라이더가 보이지 않음 — 셋업 화면 그대로 촬영');
  }
  if (captureWizard) await captureSlide(page, app, '09-setup-wizard');

  const drift = page.getByRole('button', { name: '닫기', exact: true });
  if (await drift.count()) await drift.first().click().catch(() => undefined);

  const ack = page.getByRole('button', { name: /권한 부여 및 개입 불가 사항 확인/ });
  if (await ack.count()) {
    await ack.first().click();
    await page.getByRole('button', { name: /필수 공고 확인 완료/ }).waitFor({ timeout: 15_000 }).catch(() => undefined);
  }
  const startApply = page.getByRole('button', { name: '잠금 자동 셋업 시작', exact: true });
  await waitEnabled(startApply, 25_000);
  await startApply.click();
  log('apply started');
  await dumpPage(page, 'apply-started');

  const enterNew = page.getByRole('button', { name: /공식 지휘실\(Head\)로 입장/ });
  const enterOld = page.getByRole('button', { name: '지휘실 시작하기' });
  const enterDeadline = Date.now() + 150_000;
  let entered = false;
  while (Date.now() < enterDeadline) {
    if (await enterNew.count() && await enterNew.first().isEnabled().catch(() => false)) {
      await enterNew.first().click();
      entered = true;
      break;
    }
    if (await enterOld.count() && await enterOld.first().isEnabled().catch(() => false)) {
      await enterOld.first().click();
      entered = true;
      break;
    }
    await sleep(500);
  }
  if (!entered) {
    await dumpPage(page, 'enter-timeout');
    throw new Error('지휘실 입장 버튼을 누르지 못했습니다.');
  }
  await page.locator('.setup-stepper').waitFor({ state: 'hidden', timeout: 20_000 }).catch(() => undefined);
  log('entered studio');
}

async function dismissBanners(page) {
  const buttons = page.locator('.demo-banner button, .demo-banner .link-btn');
  const n = Math.min(await buttons.count().catch(() => 0), 4);
  for (let i = 0; i < n; i += 1) {
    await buttons.nth(i).click().catch(() => undefined);
    await sleep(80);
  }
}

async function closePreview(page) {
  const close = page.getByRole('button', { name: '라이브러리 닫기' });
  if (await close.count()) await close.first().click().catch(() => undefined);
  await page.locator('.preview-pane').first().waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => undefined);
}

async function seedPreviewDeliverable(app) {
  const event = {
    type: 'deliverable.detected',
    kind: 'markdown',
    path: 'docs/overview.md',
    sizeBytes: 180,
    sourceTaskId: '예시-A',
    origin: 'report-section3',
    detectedAt: new Date().toISOString(),
  };
  await app.evaluate(async ({ BrowserWindow }, payload) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) throw new Error('창 없음');
    win.webContents.send('hub:event', payload);
  }, event);
  await sleep(400);
}

async function addDemoDept(page, name, ai) {
  await page.getByRole('button', { name: '부서 추가', exact: true }).click();
  const add = page.getByRole('dialog', { name: /부서 추가/ });
  await waitVisible(add, 10_000);
  await add.getByLabel('부서 이름').fill(name);
  const aiSelect = add.getByLabel('AI', { exact: true });
  if (await aiSelect.count()) await aiSelect.selectOption(ai).catch(() => undefined);
  await add.getByRole('button', { name: '부서 추가', exact: true }).click();
  await add.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined);
}

async function invokeIpc(page, channel, payload = {}) {
  return await page.evaluate(async ({ channel, payload }) => {
    const invoke = window.aiStro?.ipc?.invoke;
    if (typeof invoke !== 'function') throw new Error('ipc.invoke 없음');
    return await invoke(channel, payload);
  }, { channel, payload });
}

async function readLiveRoles(page) {
  try {
    const listed = await invokeIpc(page, 'project:list', {});
    const project = listed?.projects?.[0];
    return Array.isArray(project?.roles) ? project.roles : [];
  } catch (error) {
    log(`roles read failed: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

function compactRole(role) {
  const next = {
    rank: role.rank,
    dept: String(role.dept ?? '').trim(),
    cli: role.cli,
    model: String(role.model ?? '').trim(),
    effort: String(role.effort ?? '').trim(),
  };
  if (role.scope) next.scope = String(role.scope).trim();
  if (role.group) next.group = String(role.group).trim();
  return next;
}

async function measurePin(page, locator, label, detail) {
  try {
    if ((await locator.count()) === 0) return null;
    const box = await locator.first().boundingBox();
    if (!box) return null;
    return {
      xPct: clampPct(((box.x + box.width / 2) / WINDOW_SIZE.width) * 100),
      yPct: clampPct(((box.y + box.height / 2) / WINDOW_SIZE.height) * 100),
      label,
      detail,
    };
  } catch {
    return null;
  }
}

function recordPins(id, title, caption, pins) {
  const kept = pins.filter(Boolean).slice(0, 4);
  pinLog.push({ id, title, caption, pins: kept });
  log(`PINS ${id} ${JSON.stringify(kept)}`);
}

async function ensureAtelierTeam(page) {
  const names = ['문서팀', '품질팀', '디자인팀'];
  for (const name of names) {
    const roles = await readLiveRoles(page);
    const bodies = roles.filter((role) => role.rank === 'Body');
    log(`org size=${roles.length} bodies=${bodies.length}`);
    if (roles.length >= 4 || bodies.length >= 3) break;
    await addDemoDept(page, name, 'codex').catch((error) => log(`dept skip ${name}: ${error.message}`));
    await sleep(250);
  }
}

async function enableDemoMcp(page) {
  for (const serverId of ['local-verify']) {
    try {
      await invokeIpc(page, 'mcp-toolbox:set-enabled', { serverId, enabled: true });
    } catch (error) {
      log(`mcp enable ${serverId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function openBody(page) {
  const body = page.locator('.org-sidebar button').filter({ hasText: /문서팀|품질팀|디자인팀|코어 구현|실무|검증|조사/ }).first();
  if (await body.count()) {
    await body.click().catch(() => undefined);
  } else {
    const buttons = page.locator('.org-sidebar button');
    const n = await buttons.count();
    if (n >= 2) await buttons.nth(1).click().catch(() => undefined);
  }
  const start = page.getByRole('button', { name: /^세션 시작/ });
  if (await start.count()) await start.first().click().catch(() => undefined);
}

function seedOrgProposal(dir, roles) {
  const before = roles.map(compactRole).filter((role) => role.dept && role.model && role.effort);
  if (before.length === 0) {
    log('org proposal skipped: live roles empty');
    return false;
  }
  const sample = before.find((role) => role.rank === 'Body') ?? {
    rank: 'Body',
    dept: '조사팀',
    cli: before[0].cli === 'codex' || before[0].cli === 'claude' || before[0].cli === 'copilot' || before[0].cli === 'agy'
      ? before[0].cli
      : 'codex',
    model: before[0].model,
    effort: before[0].effort,
  };
  const added = {
    rank: 'Body',
    dept: '조사팀',
    cli: sample.cli,
    model: sample.model,
    effort: sample.effort,
  };
  const proposal = {
    proposalId: 'demo-mcp-intro-1',
    proposedBy: 'head',
    reason: '웹 조사 도구를 도입해 출처 있는 자료 수집을 빠르게 합니다.',
    role: added,
    status: 'pending',
    createdAt: new Date().toISOString(),
    kind: 'add-same',
    title: '조사팀 신설과 웹 조사 도구 연결',
    beforeRoles: before,
    afterRoles: [...before, added],
    metrics: [
      { label: '대기 작업', value: '12건', tone: 'warn' },
      { label: '조사 요청 비율', value: '38%', tone: 'neutral' },
      { label: '예상 단축', value: '하루 2시간', tone: 'good' },
    ],
    effects: ['웹 출처를 바로 모아 문서 초안 속도가 빨라집니다.'],
    tradeoffs: ['외부 검색 도구를 켜면 해당 부서 세션에만 붙습니다.'],
    irreversibleNote: '조직 개편은 되돌리기 버튼이 없습니다. 반대 개편안을 다시 요청해야 합니다.',
    mcpServerIds: ['perplexity', 'context7'],
  };
  const plan = path.join(dir, '_ai_hub', '00_plan');
  mkdirSync(plan, { recursive: true });
  writeFileSync(path.join(plan, 'ROLE_PROPOSALS.json'), `${JSON.stringify({ proposals: [proposal] }, null, 2)}\n`, 'utf8');
  return true;
}

async function waitSessionReady(page) {
  await page.getByText('세션 시작 중').first().waitFor({ state: 'hidden', timeout: 45_000 }).catch(() => log('세션 시작 대기 타임아웃'));
  const start = page.getByRole('button', { name: /^세션 시작/ });
  if (await start.count()) await start.first().click().catch(() => undefined);
  await sleep(600);
}

async function openCustomModel(page) {
  const group = page.getByRole('group', { name: /모델 전환/ });
  if (await group.count()) {
    const modelSelect = group.locator('select').first();
    await modelSelect.selectOption({ value: '__custom__' }).catch(() => modelSelect.selectOption({ label: /직접 모델 ID/ }).catch(() => log('모델 직접 입력 전환 실패')));
    return;
  }
  const chip = page.getByText(/GPT-|gemini-|Sonnet|직접 모델/).first();
  if (await chip.count()) await chip.click().catch(() => undefined);
  const select = page.locator('.model-switch select, [aria-label="모델 전환"] select').first();
  if (await select.count()) {
    await select.selectOption({ value: '__custom__' }).catch(() => undefined);
  }
}

async function showQuoteUi(page) {
  const composer = page.locator('.stage-split > .session:visible textarea.textarea, textarea.textarea').first();
  if (await composer.count()) {
    await composer.click().catch(() => undefined);
    await composer.fill('로그인 화면 문구를 더 쉽게 다듬어 주세요.').catch(() => undefined);
    const sendNow = page.getByRole('button', { name: /바로 끼어들기|전송/ }).first();
    if (await sendNow.count() && await sendNow.isEnabled().catch(() => false)) {
      await sendNow.click().catch(() => undefined);
    } else {
      await page.keyboard.press('Control+Enter').catch(() => undefined);
    }
    await sleep(1800);
  }
  await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.md-body, .chat-md, .message-body, .bubble-text, .chat-item p, .prose, article p, .queued-chip, .composer-quotes')];
    const el = nodes.find((node) => (node.textContent ?? '').trim().length > 4) ?? nodes[0];
    if (!el) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }).catch(() => undefined);
  await page.locator('.chat-quote-fab-bar, [aria-label="선택 문구 인용"], [aria-label="인용 답글 트레이"]').first()
    .waitFor({ state: 'visible', timeout: 5_000 })
    .catch(() => log('인용 UI 없음'));
}

async function runV18Captures(page, app, demoDir) {
  await dismissBanners(page);
  await ensureAtelierTeam(page);
  await enableDemoMcp(page);
  const roles = await readLiveRoles(page);
  log(`v18 roles ${roles.length}: ${roles.map((r) => `${r.rank}:${r.dept}`).join(', ')}`);

  log('v18 office atelier');
  const officeBtn = page.getByRole('button', { name: /오피스 뷰/ });
  if ((await officeBtn.count()) === 0) throw new Error('오피스 뷰 버튼이 없습니다.');
  await officeBtn.first().click();
  await waitVisible(page.getByLabel('2D 픽셀 오피스'), 30_000);
  await page.getByText(/아틀리에/).first().waitFor({ timeout: 8_000 }).catch(() => log('아틀리에 라벨 없음'));
  await sleep(800);
  const officeRoot = page.getByLabel('2D 픽셀 오피스');
  recordPins('11-office-atelier', '소규모 팀 아틀리에 오피스', '1~4명 단층 와이드 스튜디오에서 지휘실·협업 데스크·컨펌 보드·보건 코너·야외 묘지가 한 화면에 보입니다.', [
    await measurePin(page, officeRoot.getByText('AI-Stro Demo').first(), '프로젝트 간판', '지금 연 예시 프로젝트 이름이 건물 위에 붙습니다.'),
    await measurePin(page, officeRoot.getByText(/지휘실/).first(), '좌측 지휘실', 'Head가 계획을 세우고 실무팀에 일을 나누는 자리입니다.'),
    await measurePin(page, officeRoot.getByText(/아틀리에 스튜디오/).first(), '3인 협업 데스크', '실무 봇 세 명이 한 스튜디오 책상에 모여 작업 상태를 보여 줍니다.'),
    await measurePin(page, officeRoot.getByText(/컨펌 보드/).first(), '컨펌·보건·묘지', '우상단 컨펌 보드, 우측 보건 침대, 바깥 묘지가 단층 동선에 붙어 있습니다.'),
  ]);
  await captureSlide(page, app, '11-office-atelier');

  log('v18 mcp toolbox');
  await openSettingsTab(page, /보안/);
  await page.getByText(/부서별 외부 MCP 도구함|연결된 MCP/).first().waitFor({ timeout: 12_000 }).catch(() => undefined);
  await page.evaluate(() => {
    const connected = document.querySelector('[data-mcp-section="connected"]');
    const available = document.querySelector('[data-mcp-section="available"]');
    const panel = document.querySelector('.v16-mcp-panel');
    const scroller = panel?.closest('[class*="settings"]') ?? panel?.parentElement;
    if (scroller && connected && available) {
      const top = connected.offsetTop - 24;
      scroller.scrollTop = Math.max(0, top);
    } else {
      available?.scrollIntoView({ block: 'center' });
    }
  }).catch(() => undefined);
  const intro = page.getByRole('button', { name: /조직 개편으로 도입하기/ }).first();
  if (await intro.count()) {
    await intro.scrollIntoViewIfNeeded().catch(() => undefined);
    await page.evaluate(() => {
      const connected = document.querySelector('[data-mcp-section="connected"]');
      connected?.scrollIntoView({ block: 'start' });
    }).catch(() => undefined);
  }
  await sleep(300);
  recordPins('12-mcp-toolbox', 'MCP 도구함 2단 현황판', '설정 보안 칸에서 연결된 MCP와 아직 꺼 둔 MCP를 한눈에 보고, 미연결 카드에서 조직 개편으로 도입을 시작합니다.', [
    await measurePin(page, page.getByText(/연결된 MCP/).first(), '연결된 MCP', '이미 켜 둔 도구가 위쪽 카드로 모입니다.'),
    await measurePin(page, page.getByText(/사용 가능한 미연결 MCP/).first(), '미연결 MCP', '아직 꺼 둔 공식 프리셋이 흐림 카드로 아래에 남습니다.'),
    await measurePin(page, intro, '조직 개편으로 도입하기', '미연결 도구를 Head 조직 개편 제안으로 넘기는 버튼입니다.'),
    await measurePin(page, page.getByRole('tab', { name: /보안/ }).first(), '보안 · 승인 · MCP 탭', 'MCP 현황판은 전역 설정의 보안 칸에 있습니다.'),
  ]);
  await captureSlide(page, app, '12-mcp-toolbox');

  log('v18 body progress model');
  await page.getByRole('button', { name: /오피스 뷰|작업 트리/ }).first().click().catch(() => undefined);
  await openBody(page);
  await sleep(800);
  await dismissBanners(page);
  const composer = page.locator('.stage-split > .session:visible textarea.textarea, textarea.textarea').first();
  await waitVisible(composer, 45_000).catch(() => log('Body 입력창 없음'));
  await openCustomModel(page);
  if (await composer.count()) {
    await composer.click().catch(() => undefined);
    await composer.fill('로그인 화면 문구를 더 쉽게 다듬어 주세요.').catch(() => undefined);
  }
  const progressBtn = page.getByRole('button', { name: '중간보고 요청' });
  await progressBtn.first().waitFor({ state: 'visible', timeout: 4_000 }).catch(() => log('중간보고 버튼 없음'));
  await sleep(500);
  recordPins('13-body-progress-model', '실무진 채팅 · 중간보고 · 모델 전환', 'Body 채팅 상단에서 중간보고와 모델 전환을 하고, 말풍선 문구를 끌어 인용 답글을 붙입니다.', [
    await measurePin(page, progressBtn, '중간보고', '진행 중인 Body 작업의 짧은 중간보고를 같은 턴에서 요청합니다.'),
    await measurePin(page, page.getByText('직접 모델 ID 입력…').first(), '모델 전환', '목록에 없는 모델 ID를 직접 입력해 전환합니다.'),
    await measurePin(page, page.locator('.chat-quote-fab-bar, [aria-label="선택 문구 인용"], [aria-label="인용 답글 트레이"]').first(), '문구 인용', '대화 문구를 끌어 인용한 뒤 이어서 답글을 씁니다.'),
    await measurePin(page, composer, '입력창', '실무진에게 보낼 본문과 인용 답글이 여기에 모입니다.'),
  ]);
  await captureSlide(page, app, '13-body-progress-model');

  log('v18 org proposal mcp');
  seedOrgProposal(demoDir, roles);
  await openHead(page);
  await sleep(800);
  await page.getByText(/연결 예정 MCP|조사팀 신설|조직 개편/).first().waitFor({ timeout: 12_000 }).catch(() => log('개편 카드 대기 실패'));
  await page.locator('.org-confirm').first().scrollIntoViewIfNeeded().catch(() => undefined);
  await page.getByText('연결 예정 MCP').first().scrollIntoViewIfNeeded().catch(() => undefined);
  await sleep(400);
  recordPins('14-org-proposal-mcp', '조직 개편 제안과 연결 예정 MCP', '지휘실 대화에 전·후 조직도, 연결 예정 MCP 배지, 근거 지표, 승인 체크가 한 카드로 모입니다.', [
    await measurePin(page, page.getByText(/개편 전|현재/).first(), '전·후 조직도', '지금 조직과 개편 후 조직을 나란히 비교합니다.'),
    await measurePin(page, page.getByLabel('연결 예정 MCP').first(), '연결 예정 MCP', '승인하면 자동으로 켜질 MCP 도구 배지입니다.'),
    await measurePin(page, page.getByLabel('근거 지표').first(), '근거 지표', '대기 작업·비율·단축 효과를 숫자로 보여 줍니다.'),
    await measurePin(page, page.locator('.org-confirm, input[type="checkbox"]').last(), '승인 체크', '되돌릴 수 없는 안내를 읽었다는 확인 뒤에만 적용 버튼이 살아납니다.'),
  ]);
  await captureSlide(page, app, '14-org-proposal-mcp');
}

async function openHead(page) {
  const head = page.locator('.org-sidebar button').filter({ hasText: /지휘실/ }).first();
  if (await head.count()) await head.click().catch(() => undefined);
  const start = page.getByRole('button', { name: /^세션 시작/ });
  if (await start.count()) {
    await start.first().click().catch(() => undefined);
  }
}

async function openSettingsTab(page, name) {
  const settings = page.getByRole('button', { name: '전역 설정' });
  const settingsExact = page.getByRole('button', { name: '설정', exact: true });
  if (await settings.count()) await settings.first().click();
  else await settingsExact.first().click();
  await page.getByRole('tab', { name }).first().click();
  await sleep(250);
}

async function captureV242Slide(page, app, id, targets) {
  await dismissBanners(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const { width, height } = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  // 가이드 뷰어가 16:10으로 표시하므로 세로 화면은 좌우 여백을 넣어 창 전체를 보존한다.
  const frameWidth = Math.max(width, Math.round(height * 1.6));
  const left = Math.floor((frameWidth - width) / 2);
  const pins = [];
  for (const [label, target, placement = 'center'] of targets) {
    await waitVisible(target, 8_000);
    const box = await target.first().boundingBox();
    if (!box) throw new Error(`${id}: ${label} 위치 없음`);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const unobscured = await target.first().evaluate((el, point) => {
      const hit = document.elementFromPoint(point.x, point.y);
      // 오피스 SVG 표지는 클릭 대상이 아니므로 아래쪽 캔버스가 hit test에 잡힌다.
      return el.contains(hit) || (el.closest('.office-svg-overlay') !== null &&
        el.closest('.office-floor')?.contains(hit));
    }, { x, y });
    if (x < 0 || x > width || y < 0 || y > height || !unobscured) {
      throw new Error(`${id}: ${label}이 촬영 영역에서 가려져 있습니다 (${x},${y})`);
    }
    // 가이드 뷰어의 핀 외곽 반경은 3.6%다. QR과 버튼 글자는 핀 밖에 둔다.
    const horizontalGap = frameWidth * 0.039;
    const pinX = placement === 'left' ? box.x - horizontalGap
      : placement === 'right' ? box.x + box.width + horizontalGap : x;
    const pinY = placement === 'above' ? box.y - height * 0.039 : y;
    pins.push({ label, xPct: clampPct((pinX + left) / frameWidth * 100), yPct: clampPct(pinY / height * 100) });
  }
  await captureSlide(page, app, id, { fitGuideFrame: true });
  log(`PINSET ${id} ${JSON.stringify(pins)}`);
}

async function installDemoRemoteHost(app, userDataDir) {
  await app.evaluate(({ app, ipcMain }, profile) => {
    if (app.getPath('userData').toLowerCase() !== profile.toLowerCase()) {
      throw new Error('캡처 프로필 격리를 확인하지 못했습니다.');
    }
    const status = {
      enabled: false, running: false, tunnelMode: 'lan',
      lanUrl: null, tailscaleUrl: null, namedTunnelDomain: null, quickTunnelUrl: null,
      gistId: null, gistLastSyncAt: null, lastError: null, connectedDevices: 0, devices: [],
      hasNamedTunnelToken: false, hasGithubToken: false, encryptionAvailable: true,
    };
    // 화면만 재현한다. 네트워크 리스너, 터널, USB, 실제 페어링 세션을 생성하지 않는다.
    const handlers = {
      'remote-host:status': () => status,
      'remote-host:config-update': (_event, update) => {
        status.enabled = status.running = update.enabled === true && update.tunnelMode === 'lan';
        status.lanUrl = status.running ? 'http://ai-stro-demo.invalid:48712' : null;
        return { ok: true, status };
      },
      'remote-host:pair-begin': () => status.running ? {
        ok: true,
        pairSessionId: 'demo',
        pairingCode: '123456',
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
        qrPayloadJson: 'https://ai-stro-demo.invalid/pairing-example',
      } : { ok: false, error: 'remote-host-not-running' },
    };
    for (const [channel, handler] of Object.entries(handlers)) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
    }
  }, userDataDir);
}

async function captureProjectImport(page, app) {
  const wizard = page.getByRole('dialog', { name: '새 프로젝트 만들기' });
  await wizard.getByRole('button', { name: /프로젝트 불러오기/ }).click();
  const dialog = page.getByRole('dialog', { name: '프로젝트 불러오기' });
  await captureV242Slide(page, app, V242_SLIDE_IDS[1], [
    ['파일 · 위험검사', dialog.getByText('파일 · 위험검사', { exact: true }), 'above'],
    ['복원 위치 · 충돌 확인', dialog.getByText('복원 위치 · 충돌 확인', { exact: true }), 'above'],
    ['복원 실행', dialog.getByText('복원 실행', { exact: true }), 'above'],
    ['압축 파일 선택', dialog.getByRole('button', { name: /압축 파일 선택/ }), 'left'],
  ]);
}

async function seedV242Project(page, demoDir) {
  const result = await invokeIpc(page, 'project:create', {
    mode: 'new', name: 'AI-Stro Demo', dirPath: demoDir, initGit: false,
    kitVersion: 'v1.0', orgPreset: 'B', topic: '오피스 화면을 설명하는 예시 프로젝트',
    plans: { claude: 'disabled', codex: 'plus', gemini: 'disabled' },
    roles: ['지휘실', '기획팀', '디자인팀', '개발팀', '문서팀', '검증팀', '지원팀'].map((dept, index) => ({
      rank: index === 0 ? 'Head' : 'Body', dept, cli: 'codex', model: 'gpt-6.2', effort: 'medium',
    })),
  });
  if (!result.ok) throw new Error(`예시 프로젝트 생성 실패: ${String(result.error).replace(PII_RE, '[demo]')}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
}

async function runV242Captures(page, app) {
  const officeButton = page.getByRole('button', { name: /2D 오피스/ });
  const officeRegion = page.getByLabel('2D 픽셀 오피스');
  await waitVisible(officeButton, 12_000).catch(async (error) => {
    await dumpPage(page, 'v242-project');
    throw error;
  });
  if (!(await officeRegion.isVisible())) await officeButton.first().click();
  await setWindowSize(app, { width: 760, height: 1040 });
  const office = page.locator('.office.layout-portrait');
  await captureV242Slide(page, app, V242_SLIDE_IDS[2], [
    ['지휘 브리지', office.getByText('지휘실', { exact: true })],
    ['통합 컨펌 보드', office.getByText(/컨펌 보드/)],
    ['2열 스튜디오', office.getByText('실무 사무실', { exact: true })],
    ['보건실과 야외 묘지', office.getByText('보건실', { exact: true })],
  ]);

  await setWindowSize(app, { width: 1280, height: 960 });
  await openSettingsTab(page, /원격 호스트 · 모바일/);
  const panel = page.getByRole('region', { name: '원격 호스트 설정' });
  await panel.getByRole('checkbox', { name: /원격 호스트 활성화/ }).check();
  await panel.getByRole('button', { name: '원격 호스트 설정 저장' }).click();
  const pair = panel.getByRole('button', { name: /새 기기 등록/ });
  await pair.click();
  const qr = panel.getByRole('button', { name: /QR 코드 확대/ });
  await waitVisible(qr.locator('svg path'));
  const code = panel.getByText('123456', { exact: true });
  await page.evaluate(() => { document.body.style.zoom = '0.8'; });
  const quick = panel.getByRole('button', { name: /Quick\+Gist 자동 설치·연동/ });
  await quick.scrollIntoViewIfNeeded();
  await captureV242Slide(page, app, V242_SLIDE_IDS[0], [
    ['QR 코드', qr, 'left'], ['6자리 코드', code, 'right'],
    ['USB 바로 연결', panel.getByRole('button', { name: /USB 기기 바로 연결/ }), 'left'],
    ['Quick+Gist', quick, 'right'],
  ]);

  await page.getByRole('tab', { name: /시스템 · CLI · 업데이트/ }).click();
  await captureV242Slide(page, app, V242_SLIDE_IDS[3], [
    ['시스템 탭', page.getByRole('tab', { name: /시스템 · CLI · 업데이트/ }), 'right'],
    ['디자인·전문 용어 도우미', page.getByTestId('design-lexicon-lab-card').getByText(/실험실 · 디자인·전문 용어 실시간 도우미/), 'right'],
    ['대용량 파일 드라이브 백업', page.getByTestId('drive-backup-lab-card').getByText(/실험실 · 대용량 파일 드라이브 백업/), 'right'],
    ['Claude Code Mode', page.getByTestId('claude-code-mode-toggle').getByText('Claude Code Mode (실험 · 기본 OFF)', { exact: true }), 'right'],
  ]);
}

async function runCaptures(page, app) {
  await dismissFirstRun(page);
  await dismissBanners(page);
  await addDemoDept(page, '문서팀', 'codex').catch((error) => log(`dept skip: ${error.message}`));
  await addDemoDept(page, '품질팀', 'codex').catch((error) => log(`dept skip: ${error.message}`));
  await addDemoDept(page, '디자인팀', 'codex').catch((error) => log(`dept skip: ${error.message}`));
  await dumpPage(page, 'before-office');

  log('office');
  const officeBtn = page.getByRole('button', { name: /오피스 뷰/ });
  if ((await officeBtn.count()) === 0) {
    throw new Error('오피스 뷰 버튼이 없습니다. 셋업이 끝나지 않았을 수 있습니다.');
  }
  await officeBtn.first().click();
  await waitVisible(page.getByLabel('2D 픽셀 오피스'), 30_000);
  await sleep(800);
  await captureSlide(page, app, '01-office-overview');

  log('head chat');
  await openHead(page);
  await sleep(600);
  await dismissBanners(page);
  const composer = page.locator('.stage-split > .session:visible textarea.textarea, textarea.textarea').first();
  await waitVisible(composer, 45_000);
  await composer.click();
  await composer.fill('/');
  const slash = page.getByRole('listbox', { name: '슬래시 명령어 자동완성' });
  const mention = page.getByRole('listbox', { name: '부서 멘션 자동완성' });
  try {
    await slash.waitFor({ state: 'visible', timeout: 4_000 });
  } catch {
    await composer.fill('@');
    await mention.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => log('자동완성 팝업 없음'));
  }
  await captureSlide(page, app, '02-head-chat');
  await page.keyboard.press('Escape').catch(() => undefined);
  await composer.fill('');

  log('inspector');
  const memo = page.getByLabel('새 아이디어 메모');
  if (await memo.count()) {
    await memo.fill('예시: 로그인 화면 문구를 더 쉽게 다듬기');
    const add = page.locator('.idea-memo-add');
    if (await add.count()) await add.click();
  }
  await captureSlide(page, app, '03-inspector-memo');

  log('approval center');
  const approvals = page.getByRole('button', { name: /통합 컨펌함/ });
  if (await approvals.count()) await approvals.first().click();
  else await page.getByRole('button', { name: /현황판/ }).first().click();
  await waitVisible(page.locator('.approval-center, .page-title'), 15_000);
  await captureSlide(page, app, '04-approval-center');

  log('work tree');
  await page.getByRole('button', { name: /작업 트리/ }).first().click();
  await waitVisible(page.getByLabel('작업 트리').or(page.locator('.wt-zoom-group, [aria-label="확대율"]')), 20_000);
  const timeline = page.getByRole('button', { name: '타임라인', exact: true });
  if (await timeline.count()) await timeline.click().catch(() => undefined);
  await captureSlide(page, app, '05-work-tree');

  log('preview');
  await seedPreviewDeliverable(app);
  const library = page.getByRole('button', { name: /라이브러리/ }).first();
  await waitEnabled(library, 12_000).catch(() => log('라이브러리 버튼이 비활성'));
  if (await library.count()) {
    const disabled = await library.isDisabled().catch(() => false);
    if (disabled) {
      await library.evaluate((el) => {
        el.removeAttribute('disabled');
        el.click();
      });
    } else {
      await library.click();
    }
  }
  const pane = page.locator('.preview-pane, [aria-label="라이브러리"]').first();
  await pane.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => log('프리뷰 칸을 열지 못함'));
  const item = page.getByRole('button', { name: /overview|예시 문서/ }).first();
  if (await item.count()) await item.click().catch(() => undefined);
  await sleep(400);
  await captureSlide(page, app, '06-preview-pane');
  await closePreview(page);

  log('settings permissions');
  await openSettingsTab(page, /보안/);
  await page.getByText(/Computer Use|AI 안전 심사|기본 편집 권한/).first().waitFor({ timeout: 10_000 }).catch(() => undefined);
  await sleep(200);
  await captureSlide(page, app, '07-settings-permissions');

  log('settings org');
  await page.getByRole('tab', { name: /배정/ }).first().click();
  await page.getByText(/권한대행|자동 배정/).first().waitFor({ timeout: 10_000 }).catch(() => undefined);
  await captureSlide(page, app, '08-settings-org');

  log('sidebar quota');
  await page.getByRole('button', { name: /오피스 뷰|작업 트리/ }).first().click().catch(() => undefined);
  await openHead(page);
  const quotaToggle = page.getByRole('button', { name: /AI 잔여 한도/ });
  if (await quotaToggle.count()) {
    const expanded = await quotaToggle.getAttribute('aria-expanded');
    if (expanded === 'false') await quotaToggle.click();
  }
  const trigger = page.locator('.quota-trigger').first();
  if (await trigger.count()) await trigger.hover({ force: true }).catch(() => undefined);
  await page.locator('.quota-popover').first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => log('한도 팝오버가 펼쳐지지 않음'));
  await captureSlide(page, app, '10-sidebar-quota');
}

async function closeApp(app, pid, marker) {
  let forced = false;
  const captureProcesses = () => listProcesses().filter((p) => String(p.commandLine ?? '').includes(marker));
  if (app) {
    const closed = app.close().then(() => true, () => true);
    const done = await Promise.race([closed, sleep(CLOSE_TIMEOUT_MS).then(() => false)]);
    if (!done && pid !== undefined && captureProcesses().some((p) => p.pid === pid)) {
      forced = true;
      await killTree(pid);
    }
  }
  const deadline = Date.now() + ORPHAN_WAIT_MS;
  let orphans = [];
  while (Date.now() < deadline) {
    try {
      orphans = captureProcesses();
    } catch {
      orphans = [];
      break;
    }
    if (orphans.length === 0) break;
    await sleep(500);
  }
  if (orphans.length > 0) {
    for (const orphan of orphans) await killTree(orphan.pid);
    log(`leftover killed ${orphans.length}`);
  }
  return { forced, leftover: orphans.length };
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows에서만 실행합니다.');
  for (const built of [DIST_MAIN, DIST_PRELOAD, DIST_RENDERER]) {
    if (!existsSync(built)) throw new Error(`빌드본이 없습니다(${path.relative(APP_ROOT, built)}). 이미 빌드된 app/dist 가 필요합니다.`);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  log(`mode ${ONLY_V242 ? 'v242-only' : ONLY_V18 ? 'v18-only' : 'all'}`);

  // Windows의 기본 Temp는 AppData 아래에 있어 프로젝트 등록 보호 규칙에 걸린다.
  const tempBase = ONLY_V242 ? os.homedir() : os.tmpdir();
  const resolvedTempBase = realpathSync.native(tempBase);
  const tmpRoot = realpathSync.native(mkdtempSync(path.join(resolvedTempBase, 'aistro-guide-capture-')));
  const marker = path.basename(tmpRoot);
  if (path.dirname(tmpRoot) !== resolvedTempBase || !marker.startsWith('aistro-guide-capture-')) {
    throw new Error('임시 캡처 폴더 경계를 확인하지 못했습니다.');
  }
  const userDataDir = path.join(tmpRoot, 'userData');
  const projectsDir = path.join(tmpRoot, 'projects');
  const demoDir = path.join(projectsDir, 'demo-workspace');
  mkdirSync(userDataDir, { recursive: true });
  mkdirSync(demoDir, { recursive: true });
  seedWorkspace(demoDir);
  seedMcpToolbox(userDataDir);
  const { binDir, sharedDir, homeDir } = prepareFakeCli(tmpRoot);
  log(`isolated profile ${marker}`);

  let app = null;
  let pid;
  const saved = [];
  try {
    app = await electron.launch({
      executablePath,
      args: [
        `--user-data-dir=${userDataDir}`,
        '--force-device-scale-factor=1',
        '--high-dpi-support=1',
        APP_ROOT,
      ],
      cwd: APP_ROOT,
      env: buildEnv(binDir, sharedDir, homeDir, tmpRoot),
      timeout: 60_000,
    });
    pid = app.process().pid;
    const page = await app.firstWindow();
    page.setDefaultTimeout(30_000);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForFunction(() => (document.getElementById('root')?.childElementCount ?? 0) > 0, null, { timeout: 30_000 });
    await setWindowSize(app);
    await sleep(400);

    await dismissFirstRun(page);
    if (ONLY_V242) {
      await installDemoRemoteHost(app, userDataDir);
      await captureProjectImport(page, app);
      await seedV242Project(page, demoDir);
      await runV242Captures(page, app);
      log(`slides ${V242_SLIDE_IDS.length}/${V242_SLIDE_IDS.length}: ${V242_SLIDE_IDS.join(', ')}`);
      return;
    }
    await createDemoProject(page, demoDir, { disableExtra: ONLY_V18 ? ['agy'] : [] });
    await driveSetupAndCaptureWizard(page, app, {
      captureWizard: !ONLY_V18,
      preferTokenSave: ONLY_V18,
    });
    seedPlanFiles(demoDir);
    if (!ONLY_V18) saved.push('09-setup-wizard');
    await sleep(800);
    if (!ONLY_V18) {
      await runCaptures(page, app);
      saved.push(
        '01-office-overview',
        '02-head-chat',
        '03-inspector-memo',
        '04-approval-center',
        '05-work-tree',
        '06-preview-pane',
        '07-settings-permissions',
        '08-settings-org',
        '10-sidebar-quota',
      );
    }
    await runV18Captures(page, app, demoDir);
    saved.push(...V18_SLIDE_IDS);
  } finally {
    const report = await closeApp(app, pid, marker);
    log(`close forced=${report.forced} leftover=${report.leftover}`);
    try {
      rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
      log('tmp cleaned');
    } catch (error) {
      log(`tmp cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const expected = ONLY_V18 ? V18_SLIDE_IDS : [...SLIDE_IDS, ...V18_SLIDE_IDS];
  const present = expected.filter((id) => existsSync(path.join(OUT_DIR, `${id}.webp`)));
  log(`slides ${present.length}/${expected.length}: ${present.join(', ')}`);
  for (const row of pinLog) log(`PINSET ${row.id} ${JSON.stringify(row)}`);
  if (ONLY_V18) {
    const missing = V18_SLIDE_IDS.filter((id) => !existsSync(path.join(OUT_DIR, `${id}.webp`)));
    if (missing.length > 0) throw new Error(`v1.8.0 슬라이드가 없습니다: ${missing.join(', ')}`);
  } else if (present.length < 8) {
    throw new Error(`슬라이드가 8장 미만입니다 (${present.length}).`);
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
