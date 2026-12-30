/** TASK-538(DEC-594): 상단 [📱 Android 화면] 버튼 조건부 자동 활성화 · 설정 체크박스 · 전역 설정 저장. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INVOKE_SCHEMAS } from '../../src/main/ipc/schemas';
import { createGlobalSettings } from '../../src/main/projects/global-settings';
import { classifyRemoteInvokeChannel } from '../../src/main/remote-host/rpc-policy';
import { AndroidDevToolsCard } from '../../src/renderer/components/settings/AndroidDevToolsCard';
import { ANDROID_ENV_KEYWORDS } from '../../src/renderer/components/setup/SetupEnvPreflightCard';
import { ANDROID_PROJECT_KEYWORDS, shouldShowAndroidDockButton } from '../../src/renderer/logic/android-dock-visibility';

const WEB_PROJECT = {
  name: '회사 홈페이지',
  topic: '소개 페이지와 문서 정리',
  dirPath: 'C:\\work\\homepage',
  roles: [{ dept: '웹 개발팀', scope: 'React 화면과 문서' }],
};
const NO_HISTORY = {
  manualEnabled: false,
  dockOpen: false,
  hasApkPreview: false,
  toolchain: { lastApkPath: null, lastBuiltAt: null, capacitorReady: false },
  emulatorStatus: { emulatorInstalled: false, avds: [], devices: [] },
  scrcpyInstalled: false,
  project: WEB_PROJECT,
  fileHints: ['src/index.tsx', 'docs/plan.md'],
};
const show = (patch: Partial<Parameters<typeof shouldShowAndroidDockButton>[0]> = {}) =>
  shouldShowAndroidDockButton({ ...NO_HISTORY, ...patch });
const src = (rel: string) => readFileSync(path.resolve(__dirname, '../../src/renderer', rel), 'utf8');

describe('REQ-2 shouldShowAndroidDockButton', () => {
  it('일반 프로젝트 + 이력 없음 + 체크박스 OFF면 숨긴다', () => {
    expect(show()).toBe(false);
    expect(shouldShowAndroidDockButton({})).toBe(false);
    expect(show({ toolchain: null, emulatorStatus: null, project: null })).toBe(false);
  });

  it('체크박스 ON이면 일반 프로젝트에서도 보인다', () => {
    expect(show({ manualEnabled: true })).toBe(true);
  });

  it('도킹이 열려 있거나 APK 프리뷰 중이면 보인다', () => {
    expect(show({ dockOpen: true })).toBe(true);
    expect(show({ hasApkPreview: true })).toBe(true);
  });

  it('현재 프로젝트 폴더 내부에서 패키징한 lastApkPath만 자동 활성화로 인정한다', () => {
    expect(show({ toolchain: { ...NO_HISTORY.toolchain, lastApkPath: 'C:\\work\\homepage\\release\\app.apk' } })).toBe(true);
    expect(show({ toolchain: { ...NO_HISTORY.toolchain, lastApkPath: 'c:/work/homepage/android/app/build/outputs/apk/debug/app-debug.apk' } })).toBe(true);
  });

  it.each([
    ['타 프로젝트 lastApkPath', { toolchain: { ...NO_HISTORY.toolchain, lastApkPath: 'C:\\work\\other-app\\release\\app.apk' } }],
    ['접두사만 비슷한 타 폴더 lastApkPath', { toolchain: { ...NO_HISTORY.toolchain, lastApkPath: 'C:\\work\\homepage2\\release\\app.apk' } }],
    ['전역 lastBuiltAt 단독', { toolchain: { ...NO_HISTORY.toolchain, lastBuiltAt: '2026-12-23T00:00:00.000Z' } }],
    ['PC 전역 emulatorInstalled', { emulatorStatus: { ...NO_HISTORY.emulatorStatus, emulatorInstalled: true } }],
    ['PC 전역 avds', { emulatorStatus: { ...NO_HISTORY.emulatorStatus, avds: ['Pixel'] } }],
    ['PC 전역 USB devices', { emulatorStatus: { ...NO_HISTORY.emulatorStatus, devices: [{ serial: 'R1' }] } }],
    ['PC 전역 scrcpyInstalled', { scrcpyInstalled: true }],
  ])('앱·PC 전역 신호(%s)만으로는 일반 프로젝트에 버튼을 띄우지 않는다', (_label, patch) => {
    expect(show(patch)).toBe(false);
  });

  it('AI-Stro 내부 폴더만 검사하는 capacitorReady=true 단독으로는 일반 프로젝트에 버튼을 띄우지 않는다', () => {
    expect(show({ toolchain: { ...NO_HISTORY.toolchain, capacitorReady: true } })).toBe(false);
  });

  it('프로젝트 이름·주제·역할(dept/scope)의 Android 신호를 감지한다', () => {
    expect(show({ project: { ...WEB_PROJECT, name: 'My Android App' } })).toBe(true);
    expect(show({ project: { ...WEB_PROJECT, topic: '안드로이드 가계부' } })).toBe(true);
    expect(show({ project: { ...WEB_PROJECT, roles: [{ dept: '모바일 앱 팀', scope: '화면' }] } })).toBe(true);
    expect(show({ project: { ...WEB_PROJECT, roles: [{ dept: '개발팀', scope: 'Kotlin 구현' }] } })).toBe(true);
    expect(show({ project: { ...WEB_PROJECT, topic: '에뮬레이터 점검' } })).toBe(true);
  });

  it('Set-UP 사전 점검(detectProjectEnvNeeds)의 키워드를 빠짐없이 포함한다', () => {
    expect(ANDROID_PROJECT_KEYWORDS).toEqual(expect.arrayContaining([...ANDROID_ENV_KEYWORDS]));
  });

  it.each(['android/app/main.txt', 'mobile\\android\\settings.txt', 'capacitor.config.ts', 'app/AndroidManifest.xml', 'release/App.APK'])(
    '파일 힌트 %s를 감지한다', (hint) => {
      expect(show({ fileHints: [hint] })).toBe(true);
    });

  it('프로젝트 바깥 상위 폴더 이름은 신호로 보지 않고, 안쪽 android/는 절대 경로여도 감지한다', () => {
    const project = { ...WEB_PROJECT, dirPath: 'C:\\android\\homepage' };
    expect(show({ project, fileHints: ['C:\\android\\homepage\\index.html'] })).toBe(false);
    expect(show({ project, fileHints: ['c:/android/homepage/android/build.txt'] })).toBe(true);
    expect(show({ fileHints: ['docs/android-notes.md'] })).toBe(false);
  });
});

describe('REQ-2 Studio 배선', () => {
  const studio = src('components/shell/Studio.tsx');
  it('상태 3종을 조회하고 빌드 완료 이벤트를 받아 판정 함수로 버튼 노출을 정한다', () => {
    for (const channel of ['android-builder:status', 'android-emulator:status', 'android-emulator:scrcpy-status']) {
      expect(studio).toContain(`ipc.invoke('${channel}', {})`);
    }
    expect(studio).toContain("ipc.on('android-builder:progress'");
    expect(studio).toContain('manualEnabled: global.settings.showAndroidDockButton === true');
    expect(studio).toContain('onToggleEmulatorDock={setupStageActive || !showAndroidDockButton ? undefined');
  });
});

describe('REQ-3 설정 체크박스', () => {
  const LABEL = '상단 바에 [📱 Android 화면] 버튼 항상 표시';
  const HELP = '꺼 두어도 현재 프로젝트가 Android 앱 개발 목적이거나 해당 프로젝트에서 APK 패키징 이력·Android 파일이 감지되면 버튼이 자동으로 나타납니다.';
  const render = (showAndroidDockButton?: boolean) =>
    renderToStaticMarkup(createElement(AndroidDevToolsCard, { showAndroidDockButton, onToggleAndroidDockButton: () => undefined }));

  it('체크박스와 안내 문구를 그리고 값에 따라 체크된다', () => {
    const off = render();
    expect(off).toContain(LABEL);
    expect(off).toContain(HELP);
    expect(off).toMatch(/<input[^>]*type="checkbox"/);
    expect(off).not.toContain('checked=""');
    expect(render(true)).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
    expect(off).not.toMatch(/\sstyle=/);
  });

  it('SettingsView가 전역 설정과 연결한다', () => {
    const view = src('components/views/SettingsView.tsx');
    expect(view).toContain('showAndroidDockButton={settings.showAndroidDockButton === true}');
    expect(view).toContain('save({ showAndroidDockButton: next }');
  });

  it('변경한 화면 파일에 인라인 style이 0건이다', () => {
    for (const file of ['components/shell/Studio.tsx', 'components/settings/AndroidDevToolsCard.tsx', 'components/views/SettingsView.tsx']) {
      expect(src(file), file).not.toMatch(/\sstyle\s*=\s*[{"]/);
    }
  });
});

describe('REQ-1 전역 설정', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'ai-stro-dock-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('기본값은 false이고 true를 저장·복원하며 잘못된 값은 거부한다', async () => {
    const store = createGlobalSettings({ userDataDir: dir });
    expect((await store.read()).settings.showAndroidDockButton).toBe(false);
    expect((await store.update({ patch: { showAndroidDockButton: true } })).ok).toBe(true);
    expect((await createGlobalSettings({ userDataDir: dir }).read()).settings.showAndroidDockButton).toBe(true);
    expect((await store.update({ patch: { showAndroidDockButton: false } })).ok).toBe(true);
    expect((await store.read()).settings.showAndroidDockButton).toBe(false);
    const schema = INVOKE_SCHEMAS['settings:global-update'];
    expect(schema.safeParse({ patch: { showAndroidDockButton: true } }).success).toBe(true);
    expect(schema.safeParse({ patch: { showAndroidDockButton: 'true' } }).success).toBe(false);
  });

  it('필드가 없는 기존 설정 파일도 다른 값을 잃지 않고 읽는다', async () => {
    const store = createGlobalSettings({ userDataDir: dir });
    await store.update({ patch: { theme: 'paper' } });
    const file = path.join(dir, 'settings.json');
    const { showAndroidDockButton: _omit, ...legacy } = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    await writeFile(file, JSON.stringify(legacy), 'utf8');
    const { settings } = await store.read();
    expect(settings.theme).toBe('paper');
    expect(settings.showAndroidDockButton === true).toBe(false);
  });

  it('원격에서는 화면 표시용 안전 필드로 취급하되 위험 필드와 섞이면 OTP를 요구한다', () => {
    expect(classifyRemoteInvokeChannel('settings:global-update', { patch: { showAndroidDockButton: true } })).toBe('ALLOW');
    expect(classifyRemoteInvokeChannel('settings:global-update', { patch: { showAndroidDockButton: true, defaultPermissionMode: 'proactive' } })).toBe('TOTP_REQUIRED');
  });
});
