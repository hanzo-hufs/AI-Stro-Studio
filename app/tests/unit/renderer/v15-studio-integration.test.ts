/**
 * TASK-269 (Q-284:1 · Q-286:1 · DEC-423 · DEC-440 · DEC-451 · DEC-452 · DEC-33):
 * v1.5.0 Wave 2 최종 렌더러 통합 파트 B — index.css import · SettingsView UpdateSettingsCard ·
 * useGlobal 업데이터 5채널 · useStudio setup-session 연동·DEC-452 토스트 정리 · Studio 통합 정적 가드.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { GlobalData } from '../../../src/renderer/data/useGlobal';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

describe('REQ-1 index.css — v1.5.0 스타일 시트 연결', () => {
  it('v15-panels.css · setup-session.css 를 전역 import 한다', () => {
    const css = src('styles/index.css');
    expect(css).toContain("@import './v15-panels.css';");
    expect(css).toContain("@import './setup-session.css';");
  });
});

describe('REQ-2 SettingsView — UpdateSettingsCard 교체', () => {
  const globalData = (extra: Partial<GlobalData> = {}): GlobalData => ({
    settings: DEFAULT_GLOBAL_SETTINGS, quota: DEMO_QUOTA, probedAt: null, probing: false, error: null, bgStatusMap: {},
    refreshBgStatus: noop, updateSettings: () => Promise.resolve(null), setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null, startShutdown: () => Promise.resolve(false), cancelShutdown: () => Promise.resolve(false), probe: () => Promise.resolve(true),
    ...extra,
  });
  const render = (extra: Partial<GlobalData> = {}) =>
    renderToStaticMarkup(
      createElement(SettingsView, { policy: null, diagnose: DEMO_DIAGNOSE, theme: 'nocturne', global: globalData(extra), projectId: 'demo', onTheme: noop, onPolicy: noop, onOpenSetup: noop, initialTab: 'system' }),
    );

  it('system 탭에서 UpdateSettingsCard가 렌더되고 구형 준비 중 문구가 없다', () => {
    const html = render();
    expect(html).toContain('v15-update-card');
    expect(html).not.toContain('자동 업데이트 연결 준비 중');
  });

  it('메인 상태가 있으면 그 상태(최신 버전)를 그대로 표시한다', () => {
    const html = render({
      updateState: {
        status: 'available', reason: null, message: '새 버전이 있습니다.', currentVersion: '1.4.0', latestVersion: '9.9.9', releaseUrl: null, releaseNotes: null,
        progressPct: 0, transferredBytes: 0, totalBytes: 0, checksumProvided: false, checksumVerified: false, checkedAt: null,
      },
    });
    expect(html).toContain('9.9.9');
  });

  it('소스: 콜백 연결과 인라인 style 0건', () => {
    const text = src('components/views/SettingsView.tsx');
    expect(text).toContain('<UpdateSettingsCard');
    expect(text).toContain('global.checkForUpdates');
    expect(text).toContain('global.downloadUpdate');
    expect(text).toContain('global.installUpdate');
    expect(text).toContain('global.updateInstalling');
    expect(text).not.toContain('app-update-card');
    expect(stripComments(text)).not.toMatch(/style=\{\{/);
  });
});

describe('REQ-2 useGlobal — 업데이터 5채널 연결(정적 가드)', () => {
  const text = src('data/useGlobal.ts');
  it('5개 채널을 모두 호출·구독한다', () => {
    for (const ch of ['app:update-state', 'app:update-changed', 'app:update-check', 'app:update-download', 'app:update-install']) {
      expect(text).toContain(`'${ch}'`);
    }
  });
  it('필드는 optional로 하위 호환을 유지하고 install 실패 시 installing을 되돌린다', () => {
    expect(text).toContain('readonly updateState?:');
    expect(text).toContain('readonly updateInstalling?:');
    expect(text).toContain('checkForUpdates?()');
    expect(text).toContain('downloadUpdate?()');
    expect(text).toContain('installUpdate?()');
    expect(text).toMatch(/if \(!r\.ok\) setUpdateInstalling\(false\)/);
  });
});

describe('REQ-3 useStudio — setup-session 연동 · DEC-452 토스트 정리(정적 가드)', () => {
  const text = src('data/useStudio.ts');
  it('setup-session:state/action/changed 를 사용한다', () => {
    expect(text).toContain("'setup-session:changed'");
    expect(text).toContain("'setup-session:state'");
    expect(text).toContain("'setup-session:action'");
    expect(text).toContain("type: 'start'");
    expect(text).toContain('next.projectId === projectId');
    expect(text).toContain('project?.setupPending === true');
  });
  it('apply는 transcript를 직렬화하고 응답 project/greeting을 반영한다', () => {
    expect(text).toMatch(/type: 'apply', transcript/);
    expect(text).toContain('onProjectUpdated(res.project)');
    expect(text).toContain('setSetupGreeting(res.greeting)');
    expect(text).toContain('res.reason');
  });
  it('StudioData가 상태·액션을 노출한다', () => {
    for (const name of ['setupSession', 'setupTranscript', 'setupGreeting', 'setupBusy', 'runSetupAction', 'dismissSetupSession']) {
      expect(text).toContain(name);
    }
  });
  it('requestModelSwitch에서 구형 G-19 수동 승인 안내 문구가 제거됐다', () => {
    expect(text).not.toContain('G-19 초고비용 승격 — 민감 승인함에서 수동 승인이 필요합니다');
    expect(text).not.toContain('G-19 초고비용 승격 — 승인함에서 수동 승인이 필요합니다(데모)');
    expect(text).toContain('모델을 ${to.model}');
  });
});

describe('REQ-4 Studio — UpdateBanner · SetupSessionView 통합(정적 가드)', () => {
  const text = src('components/shell/Studio.tsx');
  it('UpdateBanner를 global 업데이트 상태에 연결한다', () => {
    expect(text).toContain('<UpdateBanner');
    expect(text).toContain('state={global.updateState}');
    expect(text).toContain('installing={global.updateInstalling}');
    expect(text).toContain('global.downloadUpdate');
    expect(text).toContain('global.installUpdate');
  });
  it('showSetupSession 조건과 구형 모달 가드', () => {
    expect(text).toContain('project.setupPending === true');
    expect(text).toContain("data.setupSession.phase === 'completed'");
    expect(text).toContain("data.setupSession.phase === 'aborted'");
    expect(text).toContain("data.setupSession.phase === 'error'");
    expect(text).toMatch(/showSetupModal = [^;]*!project\.setupPending && !showSetupSession/);
  });
  it('SetupSessionView 콜백이 연결되고 onEnterHead가 Head 무대로 입장한다', () => {
    expect(text).toContain('<SetupSessionView');
    for (const cb of ['onSubmitAnswer', 'onRevisePlan', 'onConfirmPlan', 'onSelectOrgMode', 'onSelectEfficiencyStage', 'onUpdateCustomRoles', 'onAcknowledgeNotice', 'onStartApply', 'onEmergencyStop', 'onEnterHead', 'onRetry']) {
      expect(text).toContain(`${cb}=`);
    }
    expect(text).toContain("type: 'set-efficiency-stage'");
    expect(text).toContain('data.dismissSetupSession()');
    expect(text).toContain('onFinishPendingSetup?.()');
    expect(text).toContain('onLoadAllHistory');
    expect(text).toContain('projectId={project.id}');
  });
  it('DEC-33: 인라인 style 0건 · 새 CSS HEX 0건', () => {
    expect(stripComments(text)).not.toMatch(/style=\{\{/);
    expect(stripComments(src('data/useGlobal.ts'))).not.toMatch(HEX);
  });
});
