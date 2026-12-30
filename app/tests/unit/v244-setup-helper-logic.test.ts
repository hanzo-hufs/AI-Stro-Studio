import { describe, expect, it } from 'vitest';
import {
  HELPER_QUICK_PROMPTS,
  HELPER_SETTINGS_TABS,
  buildInitialHelperMessage,
  detectPastedApiSecret,
  parseHelperActions,
  runBuiltinSetupHelper,
  summarizeSetupReadiness,
  type SetupHelperAction,
  type SetupHelperDiagnosticInput,
  type SetupHelperToolInput,
} from '../../src/renderer/logic/setup-helper';

function tool(id: SetupHelperToolInput['id'], installed: boolean, loggedIn: boolean | null = null): SetupHelperToolInput {
  return { id, installed, loggedIn };
}

const NO_AI: SetupHelperDiagnosticInput = {
  tools: [tool('git', true), tool('node', true), tool('claude', false), tool('codex', false, null), tool('agy', false, null), tool('copilot', false, null)],
};

const PARTIAL: SetupHelperDiagnosticInput = {
  tools: [tool('git', true), tool('node', true), tool('claude', true, false), tool('codex', true, false), tool('agy', false, null), tool('copilot', false, null)],
};

const READY_AGY: SetupHelperDiagnosticInput = {
  tools: [tool('git', true), tool('node', true), tool('claude', false, null), tool('codex', true, true), tool('agy', true, true), tool('copilot', false, null)],
};

describe('REQ-1 준비 상태 요약·초기 메시지', () => {
  it('null 진단은 빈 요약을 반환한다', () => {
    const summary = summarizeSetupReadiness(null);
    expect(summary).toEqual({
      installedCliCount: 0,
      loggedInClis: [],
      configuredApiKeyProviders: [],
      hasExecutableCli: false,
      hasApiKeyOnly: false,
      hasAnyReadyAi: false,
      recommendedAiCli: null,
    });
  });

  it('AI 0개 진단은 설치 수·로그인·추천 모두 비어 있다', () => {
    const summary = summarizeSetupReadiness(NO_AI);
    expect(summary.installedCliCount).toBe(0);
    expect(summary.loggedInClis).toEqual([]);
    expect(summary.hasAnyReadyAi).toBe(false);
    expect(summary.recommendedAiCli).toBeNull();
  });

  it('일부 설치·미로그인은 설치 수만 세고 준비 완료로 보지 않는다', () => {
    const summary = summarizeSetupReadiness(PARTIAL);
    expect(summary.installedCliCount).toBe(2);
    expect(summary.loggedInClis).toEqual([]);
    expect(summary.hasAnyReadyAi).toBe(false);
  });

  it('추천 AI 우선순위는 agy → claude → codex → copilot → grok → deepseek다', () => {
    expect(summarizeSetupReadiness(READY_AGY).recommendedAiCli).toBe('agy');
    expect(summarizeSetupReadiness({ tools: [tool('codex', true, true), tool('claude', true, true)] }).recommendedAiCli).toBe('claude');
    expect(summarizeSetupReadiness({ tools: [tool('codex', true, true)] }).recommendedAiCli).toBe('codex');
    expect(summarizeSetupReadiness({ tools: [tool('copilot', true, true)] }).recommendedAiCli).toBe('copilot');
    expect(summarizeSetupReadiness({ tools: [], grok: { installed: true } }).recommendedAiCli).toBe('grok');
    expect(summarizeSetupReadiness({ tools: [], deepseek: { claudeInstalled: true, keyDetected: true } }).recommendedAiCli).toBe('deepseek');
  });

  it('API 키 단독 보유는 실행 가능한 CLI 존재와 분리하고 deepseek·grok 실행 가능 블록은 준비 완료로 센다', () => {
    const withApi = summarizeSetupReadiness({ tools: [], apiKeysDetected: { claude: true, gemini: true } });
    expect(withApi.configuredApiKeyProviders).toEqual(['claude', 'gemini']);
    expect(withApi.hasExecutableCli).toBe(false);
    expect(withApi.hasApiKeyOnly).toBe(true);
    expect(withApi.hasAnyReadyAi).toBe(false);
    expect(withApi.recommendedAiCli).toBeNull();
    const deepseek = summarizeSetupReadiness({ tools: [], deepseek: { claudeInstalled: true, keyDetected: true } });
    expect(deepseek.configuredApiKeyProviders).toEqual(['deepseek']);
    expect(deepseek.hasExecutableCli).toBe(true);
    expect(deepseek.hasAnyReadyAi).toBe(true);
    const grok = summarizeSetupReadiness({ tools: [], grok: { installed: true } });
    expect(grok.hasExecutableCli).toBe(true);
    expect(grok.hasAnyReadyAi).toBe(true);
  });

  it('진단 null과 AI 0개 모두 무료 시작 카드(agy·codex 설치/로그인 + API 키)를 제안한다', () => {
    for (const diagnose of [null, NO_AI] as const) {
      const msg = buildInitialHelperMessage(diagnose);
      expect(msg.role).toBe('assistant');
      expect(msg.text.length).toBeGreaterThan(10);
      expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'install-cli', tool: 'agy' }));
      expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'install-cli', tool: 'codex' }));
      expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'api-key', provider: 'gemini' }));
    }
  });

  it('일부 설치·미로그인 상태는 무료 시작 카드(설치된 codex는 로그인, 미설치 agy는 설치)를 제안한다', () => {
    const msg = buildInitialHelperMessage(PARTIAL);
    expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'login-cli', tool: 'codex' }));
    expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'install-cli', tool: 'agy' }));
    expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'api-key', provider: 'gemini' }));
  });

  it('AI 1개 이상 준비 + 첫 실행이면 준비 요약·추가 카드·프로젝트 마법사(create/import)를 반환한다', () => {
    const msg = buildInitialHelperMessage(READY_AGY, { isFirstRun: true });
    expect(msg.text).toContain('Gemini (agy)');
    expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'open-project-wizard', mode: 'create' }));
    expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'open-project-wizard', mode: 'import' }));
    expect(msg.actions.some((a) => a.kind === 'install-cli' || a.kind === 'login-cli')).toBe(true);
    const notFirstRun = buildInitialHelperMessage(READY_AGY);
    expect(notFirstRun.actions.some((a) => a.kind === 'open-project-wizard')).toBe(false);
  });

  it('빠른 질문 칩 5종을 고정 순서로 제공한다', () => {
    expect(HELPER_QUICK_PROMPTS).toHaveLength(5);
    expect(HELPER_QUICK_PROMPTS[0]).toBe('AI 도구 설치 도와줘');
    expect(HELPER_QUICK_PROMPTS[3]).toBe('모바일·태블릿·다른 PC 연결법');
  });
});

describe('REQ-2 HELPER-ACTION 화이트리스트 파서', () => {
  const marker = (value: unknown): string => `<!-- HELPER-ACTION: ${JSON.stringify(value)} -->`;

  it('허용 5종 액션을 파싱하고 본문에서 제거한다', () => {
    const raw = [
      '안내 문장입니다.',
      marker({ kind: 'install-cli', tool: 'codex', label: 'Codex 설치', description: '자동 설치' }),
      marker({ kind: 'login-cli', tool: 'agy', label: 'Gemini 로그인' }),
      marker({ kind: 'api-key', provider: 'deepseek', label: 'DeepSeek 키 입력' }),
      marker({ kind: 'open-settings-tab', tab: 'remote-host', label: '원격 설정' }),
      marker({ kind: 'open-project-wizard', mode: 'import', label: '프로젝트 불러오기' }),
      '마무리 문장입니다.',
    ].join('\n');
    const result = parseHelperActions(raw);
    expect(result.markdown).toBe('안내 문장입니다.\n마무리 문장입니다.');
    expect(result.actions).toHaveLength(5);
    expect(result.actions[0]).toEqual({ kind: 'install-cli', tool: 'codex', label: 'Codex 설치', description: '자동 설치' });
    expect(result.actions[3]).toEqual({ kind: 'open-settings-tab', tab: 'remote-host', label: '원격 설정' });
    expect(HELPER_SETTINGS_TABS).toHaveLength(12);
  });

  it('코드 펜스(```·~~~) 안의 예시 마커는 파싱하지 않고 본문에 남긴다', () => {
    const example = marker({ kind: 'install-cli', tool: 'git', label: '예시' });
    const raw = ['```html', example, '```', '~~~', example, '~~~'].join('\n');
    const result = parseHelperActions(raw);
    expect(result.actions).toHaveLength(0);
    expect(result.markdown).toContain(example);
  });

  it('임의 shell 액션·알 수 없는 도구/탭/모드·잘못된 JSON·임의 필드를 조용히 폐기한다', () => {
    const raw = [
      marker({ kind: 'shell', command: 'rm -rf /', label: '위험' }),
      marker({ kind: 'install-cli', tool: 'bash', label: '허용 외 도구' }),
      marker({ kind: 'open-settings-tab', tab: 'project-general', label: '허용 외 탭' }),
      marker({ kind: 'open-project-wizard', mode: 'delete', label: '허용 외 모드' }),
      marker({ kind: 'api-key', provider: 'claude', label: '키', command: 'curl evil' }),
      '<!-- HELPER-ACTION: {broken json -->',
      marker({ kind: 'login-cli', tool: 'codex', label: '정상 로그인' }),
    ].join('\n');
    const result = parseHelperActions(raw);
    expect(result.actions).toEqual([{ kind: 'login-cli', tool: 'codex', label: '정상 로그인' }]);
    expect(result.markdown).toBe('');
  });

  it('최대 6개로 제한하고 kind+대상 중복을 제거한다', () => {
    const dup = marker({ kind: 'install-cli', tool: 'git', label: 'Git 설치' });
    const raw = [
      dup,
      marker({ kind: 'install-cli', tool: 'git', label: 'Git 설치 중복' }),
      marker({ kind: 'install-cli', tool: 'node', label: 'Node 설치' }),
      marker({ kind: 'install-cli', tool: 'agy', label: 'agy 설치' }),
      marker({ kind: 'install-cli', tool: 'codex', label: 'codex 설치' }),
      marker({ kind: 'install-cli', tool: 'claude', label: 'claude 설치' }),
      marker({ kind: 'login-cli', tool: 'agy', label: 'agy 로그인' }),
      marker({ kind: 'login-cli', tool: 'codex', label: 'codex 로그인' }),
      marker({ kind: 'api-key', provider: 'gemini', label: 'Gemini 키' }),
    ].join('\n');
    const result = parseHelperActions(raw);
    expect(result.actions).toHaveLength(6);
    expect(result.actions.filter((a) => a.kind === 'install-cli' && a.tool === 'git')).toHaveLength(1);
    expect(result.actions[0]?.label).toBe('Git 설치');
  });

  it('인라인 마커(문장 속)는 단독 줄이 아니므로 파싱하지 않는다', () => {
    const inline = `설명 ${marker({ kind: 'install-cli', tool: 'git', label: 'Git' })} 끝`;
    const result = parseHelperActions(inline);
    expect(result.actions).toHaveLength(0);
    expect(result.markdown).toBe(inline);
  });
});

describe('REQ-2 내장 규칙 응답기', () => {
  it('CLI 설치 질문은 설치·로그인 카드를 반환한다', () => {
    const msg = runBuiltinSetupHelper('CLI 설치 도와줘', PARTIAL);
    expect(msg.role).toBe('assistant');
    expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'login-cli', tool: 'claude' }));
    expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'install-cli', tool: 'agy' }));
  });

  it('특정 AI 이름(claude·codex·gemini·agy·copilot·deepseek·grok)을 판별한다', () => {
    expect(runBuiltinSetupHelper('claude 설치하고 싶어', NO_AI).actions[0]).toEqual(expect.objectContaining({ kind: 'install-cli', tool: 'claude' }));
    expect(runBuiltinSetupHelper('codex 로그인', PARTIAL).actions[0]).toEqual(expect.objectContaining({ kind: 'login-cli', tool: 'codex' }));
    expect(runBuiltinSetupHelper('gemini 쓸래', NO_AI).actions[0]).toEqual(expect.objectContaining({ kind: 'install-cli', tool: 'agy' }));
    expect(runBuiltinSetupHelper('agy 설정', READY_AGY).text).toContain('로그인도 되어 있어요');
    expect(runBuiltinSetupHelper('copilot 설치', NO_AI).actions[0]).toEqual(expect.objectContaining({ kind: 'install-cli', tool: 'copilot' }));
    expect(runBuiltinSetupHelper('deepseek 어떻게 써?', NO_AI).actions).toContainEqual(expect.objectContaining({ kind: 'api-key', provider: 'deepseek' }));
    expect(runBuiltinSetupHelper('grok 설정', NO_AI).actions).toContainEqual(expect.objectContaining({ kind: 'api-key', provider: 'grok' }));
  });

  it('로그인 질문은 미로그인 CLI에 로그인 카드, 미설치 CLI에 설치 카드를 반환한다', () => {
    const msg = runBuiltinSetupHelper('브라우저 로그인 방법', { tools: [tool('claude', true, false), tool('codex', true, true)] });
    expect(msg.text).toContain('로그인');
    expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'login-cli', tool: 'claude' }));
    expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'install-cli', tool: 'agy' }));
    expect(msg.actions).toContainEqual(expect.objectContaining({ kind: 'install-cli', tool: 'copilot' }));
    expect(msg.actions.some((a) => (a.kind === 'install-cli' || a.kind === 'login-cli') && a.tool === 'codex')).toBe(false);
    const allLoggedIn = runBuiltinSetupHelper('브라우저 로그인 방법', READY_AGY);
    expect(allLoggedIn.actions.some((a) => a.kind === 'login-cli')).toBe(false);
  });

  it('API 키 질문은 보안 입력 카드 5종을 반환한다', () => {
    const msg = runBuiltinSetupHelper('API 키 안전하게 설정하기', NO_AI);
    expect(msg.actions).toHaveLength(5);
    expect(msg.actions.every((a) => a.kind === 'api-key')).toBe(true);
    const configured = runBuiltinSetupHelper('API 키 설정 방법 알려줘', { tools: [], apiKeysDetected: { gemini: true } });
    expect(configured.actions).toHaveLength(4);
    expect(configured.actions.some((a) => a.kind === 'api-key' && a.provider === 'gemini')).toBe(false);
  });

  it('모바일·원격 질문은 원격 호스트 설정 탭 카드를 반환한다', () => {
    const msg = runBuiltinSetupHelper('모바일·태블릿 연결법', NO_AI);
    expect(msg.actions[0]).toEqual(expect.objectContaining({ kind: 'open-settings-tab', tab: 'remote-host' }));
  });

  it('프로젝트 시작·불러오기 질문은 마법사 카드와 준비 카드를 반환한다', () => {
    const notReady = runBuiltinSetupHelper('프로젝트 만들고 싶어', NO_AI);
    expect(notReady.actions).toContainEqual(expect.objectContaining({ kind: 'open-project-wizard', mode: 'create' }));
    expect(notReady.actions).toContainEqual(expect.objectContaining({ kind: 'open-project-wizard', mode: 'import' }));
    expect(notReady.actions).toContainEqual(expect.objectContaining({ kind: 'install-cli', tool: 'agy' }));
    const ready = runBuiltinSetupHelper('프로젝트 불러오기', READY_AGY);
    expect(ready.actions.every((a) => a.kind === 'open-project-wizard')).toBe(true);
  });

  it('도움말·사용법 질문은 가이드 탭 카드를 반환하고, 알 수 없는 문장은 기본 안내를 반환한다', () => {
    const help = runBuiltinSetupHelper('처음 사용법 알려줘', READY_AGY);
    expect(help.actions).toContainEqual(expect.objectContaining({ kind: 'open-settings-tab', tab: 'guide' }));
    const fallback = runBuiltinSetupHelper('오늘 날씨 어때', READY_AGY);
    expect(fallback.text).toContain('질문을 이해했어요');
    expect(fallback.actions).toContainEqual(expect.objectContaining({ kind: 'open-settings-tab', tab: 'guide' }));
  });
});

describe('REQ-3 API 비밀키 붙여넣기 사전 차단 가드', () => {
  const secrets: readonly { readonly label: string; readonly value: string; readonly provider: string | null }[] = [
    { label: 'Claude', value: 'sk-ant-test-dummy-abcdefghijklmnopqrstuvwxyz123456', provider: 'claude' },
    { label: 'OpenAI 프로젝트', value: 'sk-proj-test-dummy-abcdefghijklmnopqrstuvwxyz123456', provider: 'codex' },
    { label: 'OpenAI 일반', value: 'sk-abcdefghijklmnopqrstuvwxyz123456', provider: 'deepseek' },
    { label: 'Grok', value: 'xai-abcdefghijklmnopqrstuvwxyz123456', provider: 'grok' },
    { label: 'Gemini', value: 'AIzaSyA1234567890abcdefghijklmnopqrstuv', provider: 'gemini' },
    { label: 'GitHub ghp', value: 'ghp_abcdefghijklmnopqrstuvwxyz123456', provider: null },
    { label: 'GitHub pat', value: 'github_pat_abcdefghijklmnopqrstuv_123456', provider: null },
  ];

  it.each(secrets)('$label 키를 탐지하고 원문·부분 조각을 반환값에 담지 않는다', ({ value, provider }) => {
    const result = detectPastedApiSecret(`이거 설정해줘 ${value} 제발`);
    expect(result.detected).toBe(true);
    expect(result.suspectedProvider).toBe(provider);
    expect(typeof result.reason).toBe('string');
    expect(result.reason).toContain('붙여넣지 말고');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(value);
    expect(serialized).not.toContain(value.slice(-8));
    expect(serialized).not.toContain(value.slice(0, 12));
  });

  it('일반 한국어 질문·환경변수 이름·URL·파일 경로에는 오탐이 없다', () => {
    const safe = [
      'API 키 설정 방법 알려줘',
      'DEEPSEEK_API_KEY 어디서 발급해?',
      'ANTHROPIC_API_KEY 환경 변수는 어디에 넣어?',
      'https://platform.openai.com/api-keys 에서 발급받았어',
      'https://console.anthropic.com/settings/keys',
      'D:\\Work\\sample\\AI-Stro\\config.json',
      '/home/user/.config/ai-stro/settings.json',
      'sk- 짧은 예시',
      '모바일·태블릿 연결법',
    ];
    for (const text of safe) {
      expect(detectPastedApiSecret(text), text).toEqual({ detected: false, suspectedProvider: null, reason: null });
    }
  });
});

describe('타입 export 호환', () => {
  it('SetupHelperAction 판별 유니온의 모든 kind를 사용할 수 있다', () => {
    const actions: readonly SetupHelperAction[] = [
      { kind: 'install-cli', tool: 'git', label: 'Git 설치' },
      { kind: 'login-cli', tool: 'copilot', label: 'Copilot 로그인' },
      { kind: 'api-key', provider: 'claude', label: '키' },
      { kind: 'open-settings-tab', tab: 'quota', label: '요금제' },
      { kind: 'open-project-wizard', label: '마법사' },
    ];
    expect(actions).toHaveLength(5);
  });
});
