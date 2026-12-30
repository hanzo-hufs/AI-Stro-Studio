/** TASK-527 REQ-2·3: APK 미리보기 · Android 화면 도킹 · Set-UP 대형 입력창·첨부 · 원격 레일 · 모델 새로고침 배선. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AiStroIpcBridge, AndroidConnectedDeviceDto, ApkInspectResultDto } from '../../contracts/ipc-channels';
import { PREVIEW_KINDS } from '../../contracts/preview-viewer';
import {
  AndroidEmulatorDock,
  avcCodecFromConfig,
  base64ToBytes,
  toDevicePoint,
  wheelToScroll,
} from '../../src/renderer/components/android/AndroidEmulatorDock';
import { ApkPreviewView, readyUsbDevices, shortSha256 } from '../../src/renderer/components/preview/ApkPreviewView';
import { PreviewPane } from '../../src/renderer/components/preview/PreviewPane';
import {
  SETUP_ANSWER_MAX_LENGTH,
  SETUP_ATTACHMENT_LIMITS,
  SETUP_VIEW_APPLY_STEP_IDS,
  SetupSessionView,
  applySetupRoleEdit,
  mergeSetupFiles,
  missingRequiredAxisLabels,
  toSetupAttachment,
  validateSetupCustomRolesDraft,
  type SetupViewState,
} from '../../src/renderer/components/setup/SetupSessionView';
import { ProjectRail } from '../../src/renderer/components/shell/ProjectRail';
import { PREVIEW_KIND_LABELS, isNativeWebViewKind } from '../../src/renderer/preview/registry';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');
const ipc = { invoke: () => new Promise(noop), on: () => noop, send: noop } as unknown as AiStroIpcBridge;

const INFO: ApkInspectResultDto = {
  apkPath: 'C:\\out\\app.apk', fileName: 'app.apk', fileSizeBytes: 5 * 1024 * 1024, sha256: `${'a'.repeat(32)}${'b'.repeat(32)}`,
  entryCount: 10, hasManifest: true, hasDex: true, hasCapacitorWeb: true, packageName: 'com.aistro.mobile', versionName: '2.0.1',
  versionCode: '201', appLabel: 'AI-Stro', minSdkVersion: '24', targetSdkVersion: '36', aapt2Used: true,
};

describe('REQ-2 .apk 미리보기', () => {
  it('registry: apk 라벨이 있고 계약의 모든 종류가 라벨을 갖는다', () => {
    expect(PREVIEW_KIND_LABELS.apk).toBe('APK');
    expect(Object.keys(PREVIEW_KIND_LABELS).sort()).toEqual([...PREVIEW_KINDS].sort());
    expect(isNativeWebViewKind('apk')).toBe(false);
  });

  it('ApkPreviewView: 패키지·버전·용량·SHA 요약·배지·버튼 2종을 표시한다', () => {
    const html = renderToStaticMarkup(createElement(ApkPreviewView, { ipc, apkPath: INFO.apkPath, initialInfo: INFO, onLaunchInEmulatorDock: noop }));
    for (const text of ['AI-Stro', 'com.aistro.mobile', '2.0.1 (201)', '5 MB', 'aaaaaaaa…bbbbbbbb', '무결성(구조) 정상', 'Capacitor 웹앱', '▶ 사이드바 에뮬레이터로 바로 실행', '📲 USB 폰에 바로 설치']) {
      expect(html).toContain(text);
    }
    const broken = renderToStaticMarkup(createElement(ApkPreviewView, { ipc, apkPath: INFO.apkPath, initialInfo: { ...INFO, hasDex: false } }));
    expect(broken).toContain('구성 요소 누락');
  });

  it('PreviewPane은 .apk를 ApkPreviewView로 그리고 "뷰어 없음"을 보이지 않는다', () => {
    const html = renderToStaticMarkup(createElement(PreviewPane, {
      entries: [], newPreviewPaths: new Set<string>(), ipc, theme: 'nocturne', onSelect: noop, onClose: noop,
      selected: { type: 'file', path: INFO.apkPath, kind: 'apk', sizeBytes: 0, mime: null },
    }));
    expect(html).toContain('v201-apk');
    expect(html).not.toContain('뷰어가 없습니다');
  });

  it('USB 설치 대상은 디버깅이 허용된 실기기뿐이다', () => {
    const device = (serial: string, kind: AndroidConnectedDeviceDto['kind'], state: string): AndroidConnectedDeviceDto => ({ serial, kind, state });
    expect(readyUsbDevices([device('emulator-5554', 'emulator', 'device'), device('R1', 'usb-device', 'unauthorized'), device('R2', 'usb-device', 'device')]).map((d) => d.serial)).toEqual(['R2']);
    expect(shortSha256('short')).toBe('short');
  });
});

describe('REQ-2 AndroidEmulatorDock', () => {
  it('SSR: 하드웨어 버튼 5종 · scrcpy 설치 · 네이티브 창 버튼을 그리고 연결 전에는 조작 버튼을 끈다', () => {
    const html = renderToStaticMarkup(createElement(AndroidEmulatorDock, { ipc, onClose: noop }));
    for (const text of ['◀ 뒤로', '● 홈', '■ 최근 앱', '↻ 회전', '📦 APK 재설치', 'scrcpy 선택 설치', '↗ 60fps 네이티브 창', '연결된 Android 기기가 없습니다']) {
      expect(html).toContain(text);
    }
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>◀ 뒤로/);
  });

  it('E-STOP 중에는 화면 연결 중지를 알린다', () => {
    expect(renderToStaticMarkup(createElement(AndroidEmulatorDock, { ipc, estop: true, onClose: noop }))).toContain('긴급 정지(E-STOP)');
  });

  it('SPS에서 코덱 문자열을 만든다(3·4바이트 시작 코드, SPS 없음)', () => {
    expect(avcCodecFromConfig(new Uint8Array([0, 0, 0, 1, 0x67, 0x64, 0x00, 0x2a, 0xac]))).toBe('avc1.64002a');
    expect(avcCodecFromConfig(new Uint8Array([0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0x00]))).toBe('avc1.42c01f');
    expect(avcCodecFromConfig(new Uint8Array([0, 0, 1, 0x68, 1, 2, 3, 4]))).toBeNull();
    expect([...base64ToBytes(Buffer.from([0, 127, 255]).toString('base64'))]).toEqual([0, 127, 255]);
  });

  it('포인터 좌표를 기기 해상도로 바꾸고 화면 밖은 가장자리로 제한한다', () => {
    const rect = { left: 100, top: 50, width: 200, height: 400 };
    const screen = { width: 1080, height: 2160 };
    expect(toDevicePoint({ x: 100, y: 50 }, rect, screen)).toEqual({ x: 0, y: 0 });
    expect(toDevicePoint({ x: 200, y: 250 }, rect, screen)).toEqual({ x: 540, y: 1080 });
    expect(toDevicePoint({ x: 999, y: -5 }, rect, screen)).toEqual({ x: 1079, y: 0 });
    expect(toDevicePoint({ x: 1, y: 1 }, rect, { width: 0, height: 0 })).toBeNull();
    expect([wheelToScroll(50), wheelToScroll(-900), wheelToScroll(0)]).toEqual([-0.5, 1, 0]);
  });
});

const setupState = (referenceFiles?: readonly string[]): SetupViewState => ({
  step: 1, phase: 'interviewing', locked: false, active: true, retired: false, projectName: 'MySaaS',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' },
  interview: {
    round: 1, clarityPct: 0, axes: { goal: false, audience: false, mvpFeatures: false, stackAndConstraints: false },
    planDraft: { topic: '', goal: '', audience: '', mvpFeatures: [], stackAndConstraints: '', outOfScope: '', ...(referenceFiles ? { referenceFiles } : {}) },
    revisionCount: 0, lastQuestion: '무엇을 만들까요?',
  },
  org: { mode: 'recommended', tradeoffsNote: '', roles: [], noticeAcknowledged: false },
  applySteps: SETUP_VIEW_APPLY_STEP_IDS.map((id) => ({ id, status: 'pending' as const })),
  handoverPrompt: '', lastError: null,
});

describe('REQ-3 Set-UP 대형 입력창 · 첨부', () => {
  it('답변 입력창은 64,000자 textarea이고 첨부 UI와 글자 수를 표시한다', () => {
    const html = renderToStaticMarkup(createElement(SetupSessionView, { state: setupState() }));
    expect(html).toMatch(/<textarea[^>]*id="setup-answer-input"[^>]*maxLength="64000"/);
    expect(html).toMatch(/<input[^>]*type="file"[^>]*accept="\*\/\*"[^>]*multiple=""/);
    expect(html).toContain('📎 파일 첨부');
    expect(html).toContain('0 / 64,000자');
    expect(html).not.toContain('참조 자료 (docs/references/)');
    expect(SETUP_ANSWER_MAX_LENGTH).toBe(64_000);
  });

  it('부족 항목 안내는 "무엇" 축(목표·핵심 기능)만 요구하고 나머지는 선택으로 표시한다', () => {
    const html = renderToStaticMarkup(createElement(SetupSessionView, { state: setupState() }));
    const missing = html.slice(html.indexOf('아직 부족한 항목:'), html.indexOf('setup-answer-input'));
    expect(missing).toContain('핵심 MVP 기능');
    expect(missing).not.toContain('기술 스택');
    expect(html.match(/\(선택\)/g)).toHaveLength(2);
    expect(missingRequiredAxisLabels({ goal: true, audience: false, mvpFeatures: true, stackAndConstraints: false })).toEqual([]);
  });

  it('referenceFiles가 있으면 설계도에 참조 자료 목록을 표시한다', () => {
    const html = renderToStaticMarkup(createElement(SetupSessionView, { state: setupState(['docs/references/기획서.pdf']) }));
    expect(html).toContain('📎 참조 자료 (docs/references/)');
    expect(html).toContain('>기획서.pdf</code>');
  });

  it('첨부 상한(10개·개당 20MB·합계 50MB)을 넘는 파일만 빼고 이유를 알린다', () => {
    const mb = (name: string, size: number) => ({ name, size: size * 1024 * 1024 });
    const many = mergeSetupFiles([], Array.from({ length: 12 }, (_, i) => mb(`f${i}`, 0)));
    expect(many.files).toHaveLength(SETUP_ATTACHMENT_LIMITS.count);
    expect(many.error).toContain('최대 10개');
    const big = mergeSetupFiles([mb('a', 20), mb('b', 20)], [mb('c', 21), mb('d', 11), mb('e', 10)]);
    expect(big.files.map((f) => f.name)).toEqual(['a', 'b', 'e']);
    expect(big.error).toContain('20MB');
    expect(big.error).toContain('50MB');
  });

  it('경로를 아는 파일은 sourcePath로, 모르는 파일은 Base64로 보낸다(둘 중 하나만)', async () => {
    const file = new File([new Uint8Array([1, 2, 250])], 'shot.png', { type: 'image/png' });
    expect(await toSetupAttachment(file, () => 'C:\\shot.png')).toEqual({ name: 'shot.png', sourcePath: 'C:\\shot.png', mimeType: 'image/png' });
    expect(await toSetupAttachment(file, () => null)).toEqual({ name: 'shot.png', bytesBase64: 'AQL6', mimeType: 'image/png' });
  });

  it('DEC-589: 부서 직접 편집 모드에서 AI 초안 위에 부서 이름·직책·AI·모델·추론 수준·담당 범위를 인라인 수정할 수 있다', () => {
    const base = setupState();
    const plans: SetupViewState['plans'] = { ...base.plans, claude: 'max', codex: 'plus', gemini: 'pro' };
    const roles = [
      { rank: 'Head' as const, dept: '기획·PM 지휘실', cli: 'agy' as const, model: 'gemini-4-neon', effort: 'medium', scope: '기획' },
      { rank: 'Body' as const, dept: '백엔드 실무팀', cli: 'claude' as const, model: 'claude-opus-5-6', effort: 'medium', scope: 'API' },
    ];
    const customState: SetupViewState = {
      ...base,
      step: 2,
      phase: 'org-design',
      plans,
      org: { ...base.org, mode: 'custom', roles },
    };
    const html = renderToStaticMarkup(createElement(SetupSessionView, {
      state: customState,
      dynamicModelsByCli: { claude: ['claude-opus-5-6', 'claude-sonnet-5-5'] },
      onUpdateCustomRoles: noop,
    }));
    expect(html).toContain('직접 편집 중');
    expect(html).toContain('aria-label="부서 이름"');
    expect(html).toContain('aria-label="직책"');
    expect(html).toContain('aria-label="담당 AI"');
    expect(html).toContain('aria-label="모델"');
    expect(html).toContain('aria-label="추론 수준"');
    expect(html).toContain('aria-label="담당 범위"');
    expect(html).toContain('Claude Opus 5.6');

    const promoted = applySetupRoleEdit(roles, 1, { rank: 'Head' }, plans);
    expect(promoted[0]?.rank).toBe('Body');
    expect(promoted[1]?.rank).toBe('Head');

    const switchedCli = applySetupRoleEdit(roles, 1, { cli: 'codex' }, plans, { codex: ['gpt-6.2-sol'] });
    expect(switchedCli[1]?.cli).toBe('codex');
    expect(switchedCli[1]?.model).toBe('gpt-6.2-sol');

    expect(validateSetupCustomRolesDraft(roles)).toBeNull();
    expect(validateSetupCustomRolesDraft([{ ...roles[0]! }, { ...roles[1]!, dept: roles[0]!.dept }])).toContain('중복');
    expect(validateSetupCustomRolesDraft([{ ...roles[0]!, dept: '   ' }])).toContain('비울 수 없습니다');
  });
});

describe('REQ-3 원격 프로젝트 레일 · 배선 · DEC-33', () => {
  const rail = { projects: [], activeId: null, pendingCount: 0, onSelect: noop, onCreate: noop, onManage: noop, onSettings: noop };
  it('remoteProjects가 있을 때만 🖥️ 원격 구역을 그린다', () => {
    expect(renderToStaticMarkup(createElement(ProjectRail, rail))).not.toContain('원격');
    const html = renderToStaticMarkup(createElement(ProjectRail, {
      ...rail, onSelectRemoteProject: noop, remoteProjects: [{ id: 'r1', name: '집 프로젝트', initials: 'HOME', hostName: '거실 PC', active: true }],
    }));
    expect(html).toContain('🖥️ 원격');
    expect(html).toContain('집 프로젝트 · 거실 PC (원격)');
    expect(html).toContain('>HOM</button>');
    expect(html).toContain('aria-current="page"');
  });

  it('Studio가 도킹·첨부를 끝까지 연결한다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('<AndroidEmulatorDock');
    expect(studio).toContain('onLaunchInEmulatorDock=');
    expect(studio).toContain('projects={props.remoteProjects?.length ? props.remoteProjects : [project]}');
    expect(studio).toContain('attachments ? { attachments } : {}');
  });

  it('변경 파일에 인라인 style과 하드코딩 HEX가 0건이다', () => {
    for (const file of [
      'components/preview/ApkPreviewView.tsx', 'components/preview/PreviewPane.tsx', 'components/android/AndroidEmulatorDock.tsx',
      'components/setup/SetupSessionView.tsx', 'components/shell/ProjectRail.tsx', 'components/shell/Studio.tsx',
      'components/session/SessionStage.tsx', 'components/office/BotInspector.tsx', 'styles/v201-beta-features.css',
    ]) {
      expect(src(file), `${file} style`).not.toMatch(/\sstyle\s*=\s*\{/);
      expect(src(file), `${file} HEX`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
