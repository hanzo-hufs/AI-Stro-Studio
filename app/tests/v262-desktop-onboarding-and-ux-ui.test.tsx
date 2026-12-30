/**
 * TASK-717 (`DEC-677` Wave 2-A) — 데스크톱 UX UI 전면 개선 단위/회귀 TDD.
 * - REQ-1: 온보딩(ClientSetupHelperView · FirstRunSetup) · 마법사/불러오기(ProjectWizard · ProjectImportFlow) · Set-UP(SetupSessionView · SetupEnvPreflightCard)
 * - REQ-2: 채팅/예약칩/묶음승인(Composer · NativeChatView · SessionStage · FeedbackCard) · 원격 호스트/PC연결(RemoteHostPanel · PcToPcConnectPanel · PeerActionConfirmModal) · 모달/배너/도움말/배정(ComputerUseGrantModal · ShutdownModal · UpdateBanner · TitleBar · DispatchConfirmCard)
 * - REQ-3: DEC-33 정적 가드(18개 TSX 컴포넌트 인라인 style= 0건 · 하드코딩 HEX 0건)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  PersonalPlansConfig,
  SetupDiagnoseResult,
  ShutdownProgressPayload,
} from '../contracts/ipc-channels';
import type { ChatView } from '../src/renderer/logic/chat-stream';
import type { QuotaSnapshots } from '../src/renderer/logic/quota';
import { ClientSetupHelperView } from '../src/renderer/components/setup/ClientSetupHelperView';
import { FirstRunSetup } from '../src/renderer/components/setup/FirstRunSetup';
import { SetupSessionView, SETUP_VIEW_NOTICE_ITEMS, type SetupViewState } from '../src/renderer/components/setup/SetupSessionView';
import { SetupEnvPreflightCard, detectProjectEnvNeeds } from '../src/renderer/components/setup/SetupEnvPreflightCard';
import { ProjectWizard } from '../src/renderer/components/wizard/ProjectWizard';
import { ProjectImportFlow } from '../src/renderer/components/wizard/ProjectImportFlow';
import { Composer, QUEUE_CHIP_MAIN_TITLE } from '../src/renderer/components/session/Composer';
import { NativeChatView } from '../src/renderer/components/session/NativeChatView';
import { SessionStage } from '../src/renderer/components/session/SessionStage';
import { FeedbackCard } from '../src/renderer/components/session/FeedbackCard';
import { RemoteHostPanel } from '../src/renderer/components/settings/RemoteHostPanel';
import { PcToPcConnectPanel } from '../src/renderer/components/remote/PcToPcConnectPanel';
import { PeerActionConfirmModal } from '../src/renderer/components/remote/PeerActionConfirmModal';
import { ComputerUseGrantModal } from '../src/renderer/components/shell/ComputerUseGrantModal';
import { ShutdownModal } from '../src/renderer/components/shell/ShutdownModal';
import { UpdateBanner, shouldShowUpdateBanner, type AppUpdateViewState } from '../src/renderer/components/shell/UpdateBanner';
import { TitleBar } from '../src/renderer/components/shell/TitleBar';
import { DispatchConfirmCard } from '../src/renderer/components/shell/DispatchConfirmCard';
import { DEFAULT_PLANS } from '../src/renderer/logic/wizard';

const ZERO_AI_DIAGNOSE: SetupDiagnoseResult = {
  tools: [
    { id: 'git', installed: true, version: '2.47.0', path: 'C:\\git.exe', supportsFreePlan: false, loggedIn: null, bundled: true, detail: null },
    { id: 'node', installed: false, version: null, path: null, supportsFreePlan: false, loggedIn: null, bundled: false, detail: null },
    { id: 'agy', installed: false, version: null, path: null, supportsFreePlan: true, loggedIn: null, bundled: false, detail: null },
    { id: 'codex', installed: false, version: null, path: null, supportsFreePlan: true, loggedIn: null, bundled: false, detail: null },
    { id: 'claude', installed: false, version: null, path: null, supportsFreePlan: false, loggedIn: null, bundled: false, detail: null },
    { id: 'copilot', installed: false, version: null, path: null, supportsFreePlan: true, loggedIn: null, bundled: false, detail: null },
  ],
  readyForFreeStart: false,
  checkedAt: '2026-12-30T00:00:00Z',
  deepseek: { claudeInstalled: false, keyDetected: false },
  grok: { installed: false, version: null },
  apiKeysDetected: { claude: false, codex: false, grok: false, gemini: false },
};

const INSTALLED_UNLOGGED_DIAGNOSE: SetupDiagnoseResult = {
  ...ZERO_AI_DIAGNOSE,
  tools: ZERO_AI_DIAGNOSE.tools.map((tool) =>
    tool.id === 'agy' ? { ...tool, installed: true, version: '1.3.0', loggedIn: false } : tool,
  ),
};

const EMPTY_CHAT_VIEW: ChatView = {
  sessionId: null,
  state: 'IDLE_PROMPT',
  items: [],
  openApprovals: [],
  hasMore: false,
  nextCursor: null,
  exited: false,
  model: null,
  effort: null,
  usage: null,
};

function makeSetupState(over: Partial<SetupViewState> = {}): SetupViewState {
  return {
    step: 2,
    phase: 'org-design',
    locked: false,
    active: true,
    retired: false,
    projectName: '테스트 프로젝트',
    plans: DEFAULT_PLANS,
    interview: {
      round: 2,
      clarityPct: 90,
      axes: { goal: true, audience: true, mvpFeatures: true, stackAndConstraints: true },
      planDraft: {
        topic: '가계부 앱',
        goal: '월간 지출 관리',
        audience: '개인 사용자',
        mvpFeatures: ['지출 입력', '월별 통계'],
        stackAndConstraints: 'TypeScript',
        outOfScope: '은행 연동',
      },
      revisionCount: 1,
      lastQuestion: null,
    },
    org: {
      mode: 'recommended',
      tradeoffsNote: '',
      roles: [
        { rank: 'Head', dept: '기획·PM', cli: 'agy', model: 'Gemini 4 Neon', effort: 'high' },
        { rank: 'Body', dept: '프론트엔드', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
      ],
      noticeAcknowledged: false,
    },
    applySteps: [],
    handoverPrompt: '',
    lastError: null,
    ...over,
  };
}

describe('REQ-1 — 온보딩 · 마법사 · 불러오기 · Set-UP UI 개선', () => {
  it('ClientSetupHelperView: AI 0개 시 새 프로젝트 보조 상태 · 3순위 PC 연결 · Git/AI 요약 칩 · API 키 통일 문구 · 영어 i18n', () => {
    const html = renderToStaticMarkup(
      createElement(ClientSetupHelperView, {
        initialDiagnose: ZERO_AI_DIAGNOSE,
        isFirstRun: true,
        ipc: null,
        onOpenProjectWizard: () => undefined,
        onOpenRemotePcConnect: () => undefined,
      }),
    );
    expect(html).toContain('data-priority="secondary"');
    expect(html).toContain('다른 PC의 AI-Stro에 연결');
    expect(html).toContain('Git 준비됨');
    expect(html).toContain('준비된 AI 0개');
    expect(html).toContain('Windows 사용자 환경 변수에 저장하며 AI 대화에는 보내지 않습니다');
    expect(html).not.toContain('앱을 다시 시작');

    const enHtml = renderToStaticMarkup(
      createElement(ClientSetupHelperView, {
        initialDiagnose: ZERO_AI_DIAGNOSE,
        isFirstRun: true,
        ipc: null,
        lang: 'en',
        onOpenProjectWizard: () => undefined,
        onOpenRemotePcConnect: () => undefined,
      }),
    );
    expect(enHtml).toContain('AI-Stro First-Run Setup');
    expect(enHtml).toContain('Connect to Another PC');
    expect(enHtml).toContain('Create New Project');
  });

  it('ClientSetupHelperView: 설치 완료 후 미로그인 도구는 같은 카드에서 [이어서 로그인]으로 전환한다', () => {
    const html = renderToStaticMarkup(
      createElement(ClientSetupHelperView, {
        initialDiagnose: INSTALLED_UNLOGGED_DIAGNOSE,
        isFirstRun: true,
        ipc: null,
      }),
    );
    expect(html).toContain('최초 1회: 브라우저 로그인 후 터미널에서 색상 선택');
  });

  it('FirstRunSetup: Git/준비된 AI 칩 · 3순위 PC 연결 버튼 · API 키 통일 문구(재시작 강요 제거)', () => {
    const html = renderToStaticMarkup(
      createElement(FirstRunSetup, {
        initial: ZERO_AI_DIAGNOSE,
        onDiagnosed: () => undefined,
        onEnter: () => undefined,
        onOpenRemotePcConnect: () => undefined,
      }),
    );
    expect(html).toContain('Git 준비됨');
    expect(html).toContain('준비된 AI 0개');
    expect(html).toContain('다른 PC의 AI-Stro에 연결');
    expect(html).toContain('Windows 사용자 환경 변수에 저장하며 AI 대화에는 보내지 않습니다');
    expect(html).not.toContain('앱을 다시 시작하세요');
  });

  it('ProjectWizard: 1단계 한글 기본명·중복 방지·고급 설정 접힘(초기 커밋 제거) 및 3단계 모델 선택 제거("빠른 질문지")', () => {
    const html = renderToStaticMarkup(
      createElement(ProjectWizard, {
        defaultProjectsDir: 'C:\\Dev',
        existingProjectNames: ['내_프로젝트'],
        onCreated: () => undefined,
      }),
    );
    expect(html).toContain('value="C:\\Dev\\내_프로젝트_2"');
    expect(html).toContain('고급 설정 (기본값 권장)');
    expect(html).toContain('Git 자동 초기화');
    expect(html).not.toContain('초기 커밋');
    expect(html).toContain('제목 · 빠른 질문지');

    const wizardSrc = readFileSync(resolve(__dirname, '../src/renderer/components/wizard/ProjectWizard.tsx'), 'utf8');
    expect(wizardSrc).not.toContain('Set-UP 담당 AI · 모델 선택');
    expect(wizardSrc).toContain('빠른 질문지 (생성 직후 자동 시작)');
    expect(wizardSrc).toContain('Git 없이 만들기');
    expect(wizardSrc).toContain('e.isComposing');
  });

  it('ProjectImportFlow: 첫 화면에 [내보낸 파일(.aistro.zip)] / [내 PC의 기존 폴더] 분기를 제공한다', () => {
    const html = renderToStaticMarkup(
      createElement(ProjectImportFlow, {
        ipc: null,
        onBack: () => undefined,
        onImported: () => undefined,
        onBusyChange: () => undefined,
      }),
    );
    expect(html).toContain('내보낸 파일(.aistro.zip)');
    expect(html).toContain('내 PC의 기존 폴더');
  });

  it('SetupSessionView & SetupEnvPreflightCard: 비상구 버튼 · 안심 문구 · 오류 복구 · 내부 용어(uvx/5초 예열) 제거', () => {
    const step2Html = renderToStaticMarkup(
      createElement(SetupSessionView, {
        state: makeSetupState(),
        onDeferSetup: () => undefined,
        onCancelSetup: () => undefined,
        onBackToPlanning: () => undefined,
      }),
    );
    expect(step2Html).toContain('나중에 이어서 하기');
    expect(step2Html).toContain('← 1단계 기획으로 돌아가기');
    expect(step2Html).not.toContain('잠금 자동 셋업');
    expect(step2Html).not.toContain('진행 중 사용자 개입 불가');
    expect(SETUP_VIEW_NOTICE_ITEMS.every((item) => !item.title.includes('개입 불가'))).toBe(true);

    const errHtml = renderToStaticMarkup(
      createElement(SetupSessionView, {
        state: makeSetupState({ phase: 'error', lastError: '파일 쓰기 실패' }),
        onBackToOrgDesign: () => undefined,
        onRetry: () => undefined,
      }),
    );
    expect(errHtml).toContain('2단계로 돌아가기');
    expect(errHtml).toContain('오류 내용 복사');

    const reviewHtml = renderToStaticMarkup(
      createElement(SetupSessionView, {
        state: makeSetupState({ step: 1, phase: 'plan-review' }),
        onUpdatePlanDraft: () => undefined,
      }),
    );
    expect(reviewHtml).toContain('직접 수정');

    const needs = detectProjectEnvNeeds({ topic: 'Android 앱', mcpIds: ['fetch', 'playwright'] });
    const preflightHtml = renderToStaticMarkup(
      createElement(SetupEnvPreflightCard, { needs }),
    );
    expect(preflightHtml).not.toContain('uvx');
    expect(preflightHtml).not.toContain('5초 예열');
    expect(preflightHtml).not.toContain('G-19');
    expect(preflightHtml).toContain('무료 도구 한 번에 연결 확인');
  });
});

describe('REQ-2 — 채팅 · 원격 · 모달 · 업데이트 배너 · 도움말 · 배정카드 UI 개선', () => {
  it('Composer: 예약 칩 좌클릭 안전 수정 툴팁 · [⚡ 지금 전송] 분리 · @부서명 직접 전달 칩 · 멘션 ARIA 완비', () => {
    expect(QUEUE_CHIP_MAIN_TITLE).toContain('확인 및 수정');
    expect(QUEUE_CHIP_MAIN_TITLE).not.toContain('강제 전송');

    const html = renderToStaticMarkup(
      createElement(Composer, {
        target: '지휘실',
        disabled: false,
        mode: 'busy',
        queued: [{ id: 'q1', text: '예약 테스트 메시지', attachments: [] }],
        onSend: () => true,
        onEditQueuedText: () => true,
        onSendQueuedNow: () => true,
        mentionTargets: [{ roleKey: 'codex:body', dept: '프론트엔드', rank: 'Body', aliases: ['프론트'] }],
        onSendMention: () => undefined,
      }),
    );
    expect(html).toContain('⚡ 지금 전송');
    expect(html).toContain('예약 테스트 메시지');

    const composerSrc = readFileSync(resolve(__dirname, '../src/renderer/components/session/Composer.tsx'), 'utf8');
    expect(composerSrc).toContain('Head 거치지 않고 [');
    expect(composerSrc).toContain('onClick={() => openQueueEdit(m.id)}');
    expect(composerSrc).toContain('tabIndex={-1}');
    expect(composerSrc).toContain('aria-controls={activeListboxId}');
    expect(composerSrc).toContain('aria-activedescendant={activeOptionId}');
  });

  it('SessionStage & NativeChatView & FeedbackCard: 정상 미시작 주황 배너 제거 · 빈 화면 예시 칩 3종 · 묶음 승인 1줄 요약 · 키보드 파일 첨부 버튼', () => {
    const normalStageHtml = renderToStaticMarkup(
      createElement(SessionStage, {
        projectName: '샘플',
        session: {
          key: 'agy:head',
          title: '기획·PM',
          sessionId: null,
          role: { rank: 'Head', dept: '기획·PM', cli: 'agy', model: 'Gemini 4 Neon', effort: 'high' },
        },
        view: EMPTY_CHAT_VIEW,
        surface: 'chat',
        terminalId: null,
        state: undefined,
        loadingMore: false,
        plans: DEFAULT_PLANS,
        ipc: null,
        theme: 'nocturne',
        selectedPreviewPath: null,
        demo: false,
        onSend: () => true,
        onStart: () => undefined,
        onInterrupt: () => undefined,
        onClose: () => undefined,
        onNewChat: () => undefined,
        onSwitchSurface: () => undefined,
        onDecide: () => undefined,
        onLoadMore: () => undefined,
        onModelSwitch: async () => true,
        onOpenMedia: () => undefined,
      }),
    );
    expect(normalStageHtml).not.toContain('retry-banner');
    expect(normalStageHtml).toContain('data-testid="chat-empty-intro"');
    expect(normalStageHtml).toContain('현재 프로젝트 상태를 요약해 줘');
    expect(normalStageHtml).toContain('tabindex="0"');

    const bundleView: ChatView = {
      ...EMPTY_CHAT_VIEW,
      items: [
        {
          kind: 'approval',
          id: 'a1',
          turnId: 't1',
          at: '2026-12-30T00:00:00Z',
          approvalId: 'ap-1',
          toolName: 'edit_file',
          approvalKind: 'tool',
          title: 'src/a.ts 수정',
          detail: '',
          changes: [],
          allowed: ['allow-once', 'deny'],
          gateRules: [],
          outcome: null,
        },
        {
          kind: 'approval',
          id: 'a2',
          turnId: 't1',
          at: '2026-12-30T00:00:01Z',
          approvalId: 'ap-2',
          toolName: 'edit_file',
          approvalKind: 'tool',
          title: 'src/b.ts 수정',
          detail: '',
          changes: [],
          allowed: ['allow-once', 'deny'],
          gateRules: [],
          outcome: null,
        },
      ],
      openApprovals: ['ap-1', 'ap-2'],
    };
    const bundleHtml = renderToStaticMarkup(
      createElement(NativeChatView, {
        view: bundleView,
        aiName: '프론트엔드 · Codex',
        loadingMore: false,
        onLoadMore: () => undefined,
        onDecide: () => undefined,
        onRetry: () => undefined,
        onOpenMedia: () => undefined,
      }),
    );
    expect(bundleHtml).toContain('approval-bundle-summary-list');
    expect(bundleHtml).toContain('src/a.ts 수정');
    expect(bundleHtml).toContain('src/b.ts 수정');

    const fbHtml = renderToStaticMarkup(
      createElement(FeedbackCard, {
        feedback: { title: '시안 확인', summary: '의견을 남겨 주세요.' },
        draftKey: 'fb-test-1',
        onSend: () => true,
        onStageImage: async () => ({ ok: true, path: '/tmp/a.png', error: null }),
      }),
    );
    expect(fbHtml).toContain('class="sr-only"');
    expect(fbHtml).toContain('<button type="button" class="btn btn-sm btn-ghost feedback-card-image-add"');
  });

  it('RemoteHostPanel · PcToPcConnectPanel · PeerActionConfirmModal: 집 Wi-Fi 우선 · 고급 접힘 · 내부 코드 제거', () => {
    const remoteHtml = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: { enabled: false, tunnelMode: 'lan-only' },
        status: {
          running: false,
          prerequisites: {
            totpEnrolled: false,
            encryptionAvailable: true,
            cloudflaredInstalled: false,
            hasGithubToken: false,
            namedTunnelDomainSet: false,
            hasNamedTunnelToken: false,
            readyForMode: { lan: true, quick: false, named: false },
            missingByMode: { lan: [], quick: ['cloudflared'], named: ['cloudflared'] },
          },
        },
      }),
    );
    expect(remoteHtml).toContain('1단계: 집 Wi-Fi로 바로 연결 (켜기 → QR 생성)');
    expect(remoteHtml).toContain('집 밖 연결 · 고급 설정');
    expect(remoteHtml).not.toContain('HMAC');
    expect(remoteHtml).not.toContain('safeStorage');

    const pcHtml = renderToStaticMarkup(createElement(PcToPcConnectPanel, {}));
    expect(pcHtml).not.toContain('(기본 · off)');
    expect(pcHtml).not.toContain('(detect-only)');
    expect(pcHtml).not.toContain('(device-patch)');
    expect(pcHtml).not.toContain('(full-with-approval)');

    const peerModalHtml = renderToStaticMarkup(
      createElement(PeerActionConfirmModal, {
        request: { requestId: 'req-1', action: 'peer:exec-shell', riskTier: 'R3', payload: { command: 'echo ok' } },
        onApprove: () => undefined,
        onReject: () => undefined,
      }),
    );
    expect(peerModalHtml).not.toContain('(R3)');
    expect(peerModalHtml).not.toContain('(R2)');
    expect(peerModalHtml).toContain('고위험');
  });

  it('ComputerUseGrantModal · ShutdownModal · UpdateBanner · TitleBar · DispatchConfirmCard', () => {
    const cuHtml = renderToStaticMarkup(
      createElement(ComputerUseGrantModal, {
        state: {
          active: true,
          grant: null,
          holder: { sessionId: 's1', dept: '프론트엔드', cli: 'codex', acquiredAt: '2026-12-30T00:00:00Z', lastTool: 'click' },
        },
        estopActive: false,
        onGrant: () => undefined,
        onDismiss: () => undefined,
        onEmergencyStop: () => undefined,
      }),
    );
    expect(cuHtml).toContain('tabindex="-1"');
    const cuSrc = readFileSync(resolve(__dirname, '../src/renderer/components/shell/ComputerUseGrantModal.tsx'), 'utf8');
    expect(cuSrc).toContain('useDialog(');

    const shutdownProgress: ShutdownProgressPayload = {
      flow: 'running',
      startedAt: '2026-12-30T00:00:00Z',
      steps: [{ id: 'handover', status: 'running' }],
      bodies: [],
      handover: { written: false, path: null, truncated: false, error: null },
    };
    const shutdownHtml = renderToStaticMarkup(
      createElement(ShutdownModal, { progress: shutdownProgress, onCancel: () => undefined, onForce: () => undefined }),
    );
    expect(shutdownHtml).toContain('안전 종료 진행 중');
    const shutdownSrc = readFileSync(resolve(__dirname, '../src/renderer/components/shell/ShutdownModal.tsx'), 'utf8');
    expect(shutdownSrc).toContain('useDialog(');

    for (const reason of ['spawn-failed', 'shutdown-aborted', 'checksum-mismatch'] as const) {
      const errState: AppUpdateViewState = {
        status: 'error',
        reason,
        message: '오류 발생',
        currentVersion: '2.6.1',
        latestVersion: '2.6.2',
        releaseUrl: null,
        releaseNotes: null,
        progressPct: 0,
        transferredBytes: 0,
        totalBytes: 0,
        checksumProvided: true,
        checksumVerified: false,
        checkedAt: null,
      };
      expect(shouldShowUpdateBanner(errState)).toBe(true);
      const bannerHtml = renderToStaticMarkup(
        createElement(UpdateBanner, { state: errState, onDownload: vi.fn() }),
      );
      expect(bannerHtml).toContain('업데이트를 완료하지 못했습니다');
      expect(bannerHtml).toContain('다시 받기');
    }

    const titleHtml = renderToStaticMarkup(
      createElement(TitleBar, { projectName: 'AI-Stro', onOpenHelp: () => undefined }),
    );
    expect(titleHtml).toContain('aria-label="도움말 열기"');
    expect(titleHtml).toContain('>?<');

    const plans: PersonalPlansConfig = { ...DEFAULT_PLANS, codex: 'pro' };
    const unloggedQuota: QuotaSnapshots = {
      codex: {
        cli: 'codex',
        installed: true,
        loggedIn: false,
        source: 'live',
        planLabel: 'Pro',
        windows: [],
        updatedAt: '2026-12-30T00:00:00Z',
      },
    };
    const dispatchHtml = renderToStaticMarkup(
      createElement(DispatchConfirmCard, {
        task: {
          taskId: 'TASK-901',
          ai: 'codex',
          size: 'M',
          title: '고급 모델 테스트',
          recommendedModel: 'GPT-6.2 Astra + xhigh',
        },
        roles: [{ key: 'codex:body', rank: 'Body', cli: 'codex', dept: '백엔드' }],
        plans,
        conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' },
        allowAutoHighCost: true,
        quota: unloggedQuota,
        onConfirm: async () => true,
        onLoginCli: () => undefined,
      }),
    );
    expect(dispatchHtml).not.toContain('G-19');
    expect(dispatchHtml).toContain('로그인이 필요합니다');
    expect(dispatchHtml).toContain('>로그인<');

    const missingDeptHtml = renderToStaticMarkup(
      createElement(DispatchConfirmCard, {
        task: { taskId: 'TASK-902', ai: 'codex', size: 'S', title: '부서 없음', recommendedModel: null },
        roles: [],
        plans,
        conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' },
        allowAutoHighCost: false,
        onConfirm: async () => true,
        onAddDepartment: () => undefined,
      }),
    );
    expect(missingDeptHtml).toContain('Codex (ChatGPT)');
    expect(missingDeptHtml).toContain('조직도에서 부서 추가');
  });
});

describe('REQ-3 — DEC-33 정적 가드 (18개 TSX 컴포넌트 인라인 style= 0건 · 하드코딩 HEX 0건)', () => {
  const TARGETS = [
    'src/renderer/components/setup/FirstRunSetup.tsx',
    'src/renderer/components/setup/ClientSetupHelperView.tsx',
    'src/renderer/components/setup/SetupSessionView.tsx',
    'src/renderer/components/setup/SetupEnvPreflightCard.tsx',
    'src/renderer/components/wizard/ProjectWizard.tsx',
    'src/renderer/components/wizard/ProjectImportFlow.tsx',
    'src/renderer/components/session/Composer.tsx',
    'src/renderer/components/session/NativeChatView.tsx',
    'src/renderer/components/session/SessionStage.tsx',
    'src/renderer/components/session/FeedbackCard.tsx',
    'src/renderer/components/settings/RemoteHostPanel.tsx',
    'src/renderer/components/remote/PcToPcConnectPanel.tsx',
    'src/renderer/components/remote/PeerActionConfirmModal.tsx',
    'src/renderer/components/shell/ComputerUseGrantModal.tsx',
    'src/renderer/components/shell/ShutdownModal.tsx',
    'src/renderer/components/shell/UpdateBanner.tsx',
    'src/renderer/components/shell/TitleBar.tsx',
    'src/renderer/components/shell/DispatchConfirmCard.tsx',
  ] as const;

  const HEX_RE = /#[0-9a-fA-F]{3,8}\b/;
  const INLINE_STYLE_RE = /\sstyle=\{/;

  it('모든 허용 대상 TSX 파일이 DEC-33(인라인 style= 0 · HEX 0)을 준수한다', () => {
    const appRoot = resolve(__dirname, '..');
    for (const rel of TARGETS) {
      const src = readFileSync(resolve(appRoot, rel), 'utf8');
      expect(src, `${rel} 인라인 style= 위반`).not.toMatch(INLINE_STYLE_RE);
      expect(src, `${rel} 하드코딩 HEX 위반`).not.toMatch(HEX_RE);
    }
  });
});
