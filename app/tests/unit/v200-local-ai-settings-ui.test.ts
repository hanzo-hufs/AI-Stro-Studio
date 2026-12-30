/**
 * TASK-484 / TASK-484-R1 (DEC-558 Beta 2.0.0 Phase 1-B) 회귀 테스트:
 * 1. SessionStage·BotInspector·Studio의 `deepseekRawPlanLabel` 실전달 검증.
 * 2. LocalAiPanel SSR 렌더(OFF/ON/감지 모델/Head 허용/Body 보조 MCP 토글) 및 DEC-33 정적 가드.
 * 3. `schemas.ts` `local-ai:probe` 및 `settings:global-update` `localAi` 스키마 허용·SSRF 차단 검증.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliQuotaPayload, LocalAiProbeResultDto, PersonalPlansConfig } from '../../contracts/ipc-channels';
import { DEFAULT_LOCAL_AI_SETTINGS, GLOBAL_SETTINGS_SCHEMA, INVOKE_SCHEMAS } from '../../src/main/ipc/schemas';
import { BotInspector } from '../../src/renderer/components/office/BotInspector';
import { SessionStage } from '../../src/renderer/components/session/SessionStage';
import { LocalAiPanel } from '../../src/renderer/components/settings/LocalAiPanel';
import type { StudioSession } from '../../src/renderer/data/useStudio';
import { emptyChatView } from '../../src/renderer/logic/chat-stream';
import { DEFAULT_GLOBAL_SETTINGS } from '../../src/renderer/logic/settings';

const PLANS: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'disabled',
  deepseek: 'pay-as-you-go',
  grok: 'disabled',
};

function makeSession(rank: 'Head' | 'Body', model: string): StudioSession {
  return {
    key: rank === 'Head' ? 'head:deepseek' : 'body:deepseek',
    title: rank === 'Head' ? '기획팀 · DeepSeek' : '백엔드팀 · DeepSeek',
    sessionId: 'sess-deepseek-1',
    role: {
      rank,
      dept: rank === 'Head' ? '기획팀' : '백엔드팀',
      cli: 'deepseek',
      model,
      effort: 'medium',
    },
  };
}

function makeDeepSeekQuota(rawPlanLabel: string): CliQuotaPayload {
  return {
    cli: 'deepseek',
    detectedAt: '2026-12-21T04:00:00.000Z',
    installed: true,
    loggedIn: true,
    detectedPlan: 'pay-as-you-go',
    rawPlanLabel,
    fiveHour: null,
    weekly: null,
    condition: 'fresh',
    source: 'cli-live',
    error: null,
  };
}

function renderSessionStage(model: string, deepseekRawPlanLabel?: string | null): string {
  const session = makeSession('Body', model);
  return renderToStaticMarkup(
    createElement(SessionStage, {
      projectName: 'AI_stro',
      session,
      view: emptyChatView('IDLE_PROMPT'),
      surface: 'chat',
      terminalId: null,
      state: 'IDLE_PROMPT',
      loadingMore: false,
      plans: PLANS,
      ipc: null,
      theme: 'nocturne',
      selectedPreviewPath: null,
      demo: true,
      deepseekRawPlanLabel,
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
}

function renderBotInspector(model: string, rawPlanLabel: string): string {
  const session = makeSession('Head', model);
  return renderToStaticMarkup(
    createElement(BotInspector, {
      session,
      view: emptyChatView('IDLE_PROMPT'),
      state: 'IDLE_PROMPT',
      quota: makeDeepSeekQuota(rawPlanLabel),
      settings: DEFAULT_GLOBAL_SETTINGS,
      plans: PLANS,
      onOpenChat: () => undefined,
      onModelSwitch: async () => true,
      onClose: () => undefined,
    }),
  );
}

describe('TASK-484 REQ-2 — SessionStage & BotInspector deepseekRawPlanLabel 실전달 회귀', () => {
  it('SessionStage: 공식 DeepSeek 라벨 전달 시 공식 2종만 ModelSwitcher에 노출한다', () => {
    const html = renderSessionStage('deepseek-flash', '잔액 약 $15.00 (50%)');
    expect(html).toContain('value="deepseek-flash"');
    expect(html).toContain('value="deepseek-v4-pro"');
    expect(html).not.toContain('value="deepseek-ai/deepseek-v4.1-flash-1214"');
    expect(html).not.toContain('value="zai-org/glm-5.3-flash"');
  });

  it('SessionStage: Deploy.com 라벨 전달 시 Deploy 2종을 ModelSwitcher에 노출한다', () => {
    const html = renderSessionStage('deepseek-ai/deepseek-v4.1-flash-1214', 'Deploy.com 연결됨');
    expect(html).toContain('value="deepseek-ai/deepseek-v4.1-flash-1214"');
    expect(html).toContain('value="zai-org/glm-5.3-flash"');
    expect(html).not.toContain('value="deepseek-flash"');
    expect(html).not.toContain('value="deepseek-v4-pro"');
  });

  it('BotInspector: quota.rawPlanLabel이 ModelSwitcher에 실전달되어 공식 vs Deploy 모델을 분리한다', () => {
    const officialHtml = renderBotInspector('deepseek-flash', '잔액 약 $15.00 (50%)');
    expect(officialHtml).toContain('value="deepseek-flash"');
    expect(officialHtml).toContain('value="deepseek-v4-pro"');
    expect(officialHtml).not.toContain('value="deepseek-ai/deepseek-v4.1-flash-1214"');

    const deployHtml = renderBotInspector('deepseek-ai/deepseek-v4.1-flash-1214', 'Deploy.com 연결됨');
    expect(deployHtml).toContain('value="deepseek-ai/deepseek-v4.1-flash-1214"');
    expect(deployHtml).toContain('value="zai-org/glm-5.3-flash"');
    expect(deployHtml).not.toContain('value="deepseek-flash"');
  });

  it('정적 배선 검증: SessionStage·BotInspector·Studio가 deepseekRawPlanLabel을 전달한다', () => {
    const stageSrc = readFileSync(resolve(__dirname, '../../src/renderer/components/session/SessionStage.tsx'), 'utf8');
    const inspSrc = readFileSync(resolve(__dirname, '../../src/renderer/components/office/BotInspector.tsx'), 'utf8');
    const studioSrc = readFileSync(resolve(__dirname, '../../src/renderer/components/shell/Studio.tsx'), 'utf8');
    expect(stageSrc).toContain('deepseekRawPlanLabel={activeCli === \'deepseek\' ? props.deepseekRawPlanLabel : undefined}');
    expect(inspSrc).toContain('deepseekRawPlanLabel={role.cli === \'deepseek\' ? quota?.rawPlanLabel : undefined}');
    expect(studioSrc).toContain('deepseekRawPlanLabel={global.quota?.deepseek?.rawPlanLabel}');
  });
});

describe('TASK-484-R1 REQ-2 — LocalAiPanel SSR 렌더 및 DEC-33 정적 가드', () => {
  it('기본 OFF 상태에서 비활성 배지·Head 기본 OFF·Body 보조 MCP 기본 ON 안내를 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(LocalAiPanel, {
        settings: undefined,
        onSave: () => undefined,
      }),
    );
    expect(html).toContain('로컬 AI 사용');
    expect(html).toContain('비활성');
    expect(html).toContain('로컬 서버 자동 감지');
    expect(html).toContain('로컬 AI Head(기획) 허용');
    expect(html).toContain('32B 이상 고사양 모델 또는 오프라인 전용 권장');
    expect(html).toContain('Body용 읽기·요약 보조 MCP (local_ai_helper)');
    expect(html).toContain('대량 파일 탐색·요약 시 클라우드 토큰 절감, 읽기 전용');
  });

  it('ON 상태 + 감지된 모델 목록이 있으면 연결 배지와 모델 드롭다운을 렌더한다', () => {
    const probeResults: LocalAiProbeResultDto[] = [
      {
        kind: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        reachable: true,
        models: [{ id: 'qwen2.5-coder:32b' }, { id: 'llama3.2:latest' }],
      },
      {
        kind: 'lmstudio',
        baseUrl: 'http://127.0.0.1:1234',
        reachable: false,
        models: [],
        error: '미감지',
      },
    ];
    const html = renderToStaticMarkup(
      createElement(LocalAiPanel, {
        settings: {
          enabled: true,
          provider: 'ollama',
          baseUrl: 'http://127.0.0.1:11434',
          model: 'qwen2.5-coder:32b',
          headAllowed: true,
          bodyHelperEnabled: true,
        },
        initialProbeResults: probeResults,
        onSave: () => undefined,
      }),
    );
    expect(html).toContain('활성');
    expect(html).toContain('Ollama · 연결됨 (2개)');
    expect(html).toContain('LM Studio · 미감지');
    expect(html).toContain('value="qwen2.5-coder:32b"');
    expect(html).toContain('value="llama3.2:latest"');
  });

  it('DEC-33 정적 가드: LocalAiPanel.tsx에 인라인 style=과 문자열 이벤트 핸들러가 없고 SettingsView에 마운트된다', () => {
    const panelSrc = readFileSync(resolve(__dirname, '../../src/renderer/components/settings/LocalAiPanel.tsx'), 'utf8');
    const settingsViewSrc = readFileSync(resolve(__dirname, '../../src/renderer/components/views/SettingsView.tsx'), 'utf8');
    expect(panelSrc).not.toMatch(/\sstyle=\{/);
    expect(panelSrc).not.toMatch(/\sstyle="/);
    expect(panelSrc).not.toMatch(/\son[a-z]+="/i);
    expect(settingsViewSrc).toContain("import { LocalAiPanel } from '../settings/LocalAiPanel';");
    expect(settingsViewSrc).toContain('<LocalAiPanel');
  });
});

describe('TASK-484-R1 REQ-1 — schemas.ts local-ai:probe 및 settings:global-update localAi 검증', () => {
  it('local-ai:probe: 빈 요청·루프백·RFC1918 사설 IP를 허용하고 SSRF/비허용 프로토콜을 차단한다', () => {
    const schema = INVOKE_SCHEMAS['local-ai:probe'];
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ customBaseUrl: 'http://127.0.0.1:11434', timeoutMs: 2000 }).success).toBe(true);
    expect(schema.safeParse({ customBaseUrl: 'http://localhost:1234' }).success).toBe(true);
    expect(schema.safeParse({ customBaseUrl: 'http://192.168.1.50:8000' }).success).toBe(true);

    // SSRF 및 잘못된 URL 차단
    expect(schema.safeParse({ customBaseUrl: 'https://evil.example.com' }).success).toBe(false);
    expect(schema.safeParse({ customBaseUrl: 'http://169.254.169.254/latest/meta-data' }).success).toBe(false);
    expect(schema.safeParse({ customBaseUrl: 'file:///etc/passwd' }).success).toBe(false);
    expect(schema.safeParse({ customBaseUrl: 'http://user:pass@127.0.0.1:11434' }).success).toBe(false);
    expect(schema.safeParse({ customBaseUrl: 'http://127.0.0.1:11434?x=1' }).success).toBe(false);
  });

  it('settings:global-update: 유효한 localAi 패치 허용, 빈 baseUrl 기본값 폴백, 평문 apiKey·SSRF 차단', () => {
    const schema = INVOKE_SCHEMAS['settings:global-update'];
    const ok = schema.safeParse({
      patch: {
        localAi: {
          enabled: true,
          provider: 'ollama',
          baseUrl: '',
          model: 'qwen2.5-coder:32b',
          headAllowed: false,
          bodyHelperEnabled: true,
        },
      },
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.patch.localAi?.baseUrl).toBe(DEFAULT_LOCAL_AI_SETTINGS.baseUrl);
    }

    // SSRF 차단
    expect(
      schema.safeParse({
        patch: {
          localAi: {
            enabled: true,
            provider: 'openai-compatible',
            baseUrl: 'https://api.openai.com',
            model: 'gpt-4o',
            headAllowed: false,
            bodyHelperEnabled: true,
          },
        },
      }).success,
    ).toBe(false);

    // 평문 apiKey 필드 저장 시도 차단(strictObject)
    expect(
      schema.safeParse({
        patch: {
          localAi: {
            enabled: true,
            provider: 'ollama',
            baseUrl: 'http://127.0.0.1:11434',
            model: 'llama3.2',
            headAllowed: false,
            bodyHelperEnabled: true,
            apiKey: 'sk-secret',
          },
        },
      }).success,
    ).toBe(false);
  });

  it('GLOBAL_SETTINGS_SCHEMA: 기존 settings.json에 localAi 필드가 없어도 기본값으로 안전 폴백한다', () => {
    const legacyStored = {
      theme: 'nocturne',
      defaultStartView: 'office',
      officeTimeMode: 'auto',
      officeAnimation: '2fps',
      quotaTiredMaxPct: 30,
      quotaOverheatedMaxPct: 15,
      allowAutoRecommendHighCost: false,
      fallbackPlans: { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'disabled' },
      notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true },
      defaultProjectsDir: '',
      terminalFontSize: 14,
    };
    const parsed = GLOBAL_SETTINGS_SCHEMA.safeParse(legacyStored);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.localAi).toEqual(DEFAULT_LOCAL_AI_SETTINGS);
    }
  });
});
