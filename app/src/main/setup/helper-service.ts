import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AnyCliId } from '../../../contracts/cli-adapter';
import type {
  SetupApiKeyProvider, SetupDiagnoseResult, SetupHelperAction, SetupHelperChunk,
  SetupHelperRequest, SetupHelperResult,
} from '../../../contracts/ipc-channels';
import type { ProtocolSessionDriver } from '../../../contracts/protocol-engine';
import { redactSecrets } from '../shutdown/mask';
import { isLoginTool, setupTools } from './diagnose';

const autoOrder = ['agy', 'claude', 'codex', 'copilot', 'grok', 'deepseek'] as const;
const labels = { agy: 'Gemini', claude: 'Claude', codex: 'Codex', copilot: 'Copilot', grok: 'Grok', deepseek: 'DeepSeek', git: 'Git', node: 'Node.js' };
const providerIds = ['claude', 'codex', 'grok', 'deepseek', 'gemini'] as const;
const tabs = ['quota', 'system', 'remote-host', 'remote-pc', 'guide', 'security', 'dispatch', 'away', 'display', 'plugins', 'labs'] as const;
const actionText = {
  label: z.string().trim().min(1).max(120).regex(/^[^\x00-\x1f\x7f<>]+$/),
  description: z.string().trim().min(1).max(300).regex(/^[^\x00-\x1f\x7f<>]+$/).optional(),
};
const actionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('install-cli'), tool: z.enum(setupTools), ...actionText }),
  z.strictObject({ kind: z.literal('login-cli'), tool: z.enum(['claude', 'codex', 'agy', 'copilot']), ...actionText }),
  z.strictObject({ kind: z.literal('api-key'), provider: z.enum(providerIds), ...actionText }),
  z.strictObject({ kind: z.literal('open-settings-tab'), tab: z.enum(tabs), ...actionText }),
  z.strictObject({ kind: z.literal('open-project-wizard'), mode: z.enum(['create', 'import']).optional(), ...actionText }),
]);

export function parseSetupHelperReply(text: string): { reply: string; actions: readonly SetupHelperAction[] } {
  const actions: SetupHelperAction[] = [];
  let fence: string | undefined;
  const reply = text.replace(
    /^ {0,3}(?:`{3,}|~{3,})[^\n]*|<!--[ \t]*HELPER-ACTION\s*:[\s\S]*?(?:-->|$)/gm,
    (token, offset: number) => {
      const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(token)?.[1];
      if (delimiter !== undefined) {
        if (fence === undefined) fence = delimiter;
        else if (delimiter[0] === fence[0] && delimiter.length >= fence.length
          && token.trim() === delimiter) fence = undefined;
        return token.includes('HELPER-ACTION') ? '' : token;
      }
      if (fence === undefined && actions.length < 6 && token.endsWith('-->') && token.length <= 2_048) {
        const before = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
        const end = text.indexOf('\n', offset + token.length);
        const after = text.slice(offset + token.length, end === -1 ? undefined : end);
        if (/^ {0,3}$/.test(before) && after.trim() === '') {
          try {
            const payload = token.slice(token.indexOf(':') + 1, -3);
            const parsed = actionSchema.safeParse(JSON.parse(payload));
            if (parsed.success) actions.push(parsed.data.kind === 'api-key'
              ? { ...parsed.data, label: apiCard(parsed.data.provider).label } : parsed.data);
          } catch { /* 형식이 맞지 않는 제안은 표시하지 않는다. */ }
        }
      }
      return '';
    },
  );
  return { reply, actions };
}

const systemTab: SetupHelperAction = { kind: 'open-settings-tab', tab: 'system', label: '시스템 · CLI 설정 열기' };
const apiCard = (provider: SetupApiKeyProvider): SetupHelperAction => ({
  kind: 'api-key', provider, label: `${labels[provider === 'gemini' ? 'agy' : provider]} API 키 안전하게 입력`,
});
const guideCard: SetupHelperAction = { kind: 'open-settings-tab', tab: 'guide', label: '사용 가이드 열기' };

function recoveryCard(cli: AnyCliId, diagnosis: SetupDiagnoseResult | undefined): SetupHelperAction {
  if (isLoginTool(cli)) {
    if (diagnosis?.tools.some(tool => tool.id === cli && tool.installed)) {
      return { kind: 'login-cli', tool: cli, label: `${labels[cli]} 로그인` };
    }
    if ((cli === 'codex' || cli === 'copilot') && diagnosis?.tools.some(tool => tool.id === 'node' && !tool.installed)) {
      return { kind: 'install-cli', tool: 'node', label: 'Node.js 먼저 설치' };
    }
    return { kind: 'install-cli', tool: cli, label: `${labels[cli]} CLI 설치` };
  }
  return cli === 'deepseek' ? apiCard('deepseek') : systemTab;
}

function builtinReply(question: string, diagnosis: SetupDiagnoseResult | undefined): Pick<SetupHelperResult, 'reply' | 'actions'> {
  const cli = autoOrder.find(id => new RegExp(`\\b${labels[id]}\\b|\\b${id}\\b`, 'i').test(question))
    ?? (/클로드/i.test(question) ? 'claude' : /제미니|제미나이/i.test(question) ? 'agy'
      : /코덱스/i.test(question) ? 'codex' : /코파일럿/i.test(question) ? 'copilot'
        : /그록/i.test(question) ? 'grok' : /딥시크/i.test(question) ? 'deepseek' : undefined);
  if (/api|키 설정|키 등록|키 저장|키 삭제/i.test(question)) {
    const provider = cli === 'agy' ? 'gemini' : cli === 'copilot' ? undefined : cli;
    return {
      reply: 'API 키는 전용 입력창에서 저장하거나 삭제할 수 있습니다. 설정 화면에는 감지 여부만 표시됩니다.',
      actions: provider ? [apiCard(provider)] : providerIds.map(apiCard),
    };
  }
  if (/테마|theme/i.test(question)) {
    return { reply: '실험실에서 커스텀 테마를 설정할 수 있습니다. 다른 클라이언트에 적용하려면 전체 클라이언트 적용 옵션을 확인하세요.',
      actions: [{ kind: 'open-settings-tab', tab: 'labs', label: '실험실 설정 열기' }] };
  }
  if (/(?:pc|컴퓨터|보조\s*pc).*(?:pc|컴퓨터|연결|원격)|(?:연결|원격).*(?:pc|컴퓨터)/i.test(question)) {
    return { reply: '연결받을 PC에서 원격 호스트를 준비하고, 접속할 PC의 원격 PC 설정에서 연결 정보를 등록하세요.',
      actions: [{ kind: 'open-settings-tab', tab: 'remote-pc', label: '원격 PC 설정 열기' }] };
  }
  if (/모바일|휴대폰|안드로이드|원격|페어링|qr|mobile/i.test(question)) {
    return { reply: '원격 호스트 설정을 열고 모바일 앱에서 페어링 QR을 스캔해 주세요.',
      actions: [{ kind: 'open-settings-tab', tab: 'remote-host', label: '원격 호스트 · 모바일 열기' }] };
  }
  if (/가져오|이식|import/i.test(question)) {
    return { reply: '프로젝트 마법사에서 기존 폴더나 이식 번들을 선택할 수 있습니다.',
      actions: [{ kind: 'open-project-wizard', mode: 'import', label: '프로젝트 가져오기' }] };
  }
  if (/설치|로그인|인증|install|login|sign.?in/i.test(question)) {
    const tool = /\bgit\b/i.test(question) ? 'git' : /\bnode(?:\.js)?\b/i.test(question) ? 'node' : undefined;
    const nodeMissing = diagnosis?.tools.some(tool => tool.id === 'node' && !tool.installed) === true;
    const target = cli ?? (nodeMissing ? 'agy' : 'codex');
    const install = /설치|install/i.test(question) && !/로그인|인증|login|sign.?in/i.test(question);
    const installTool = tool ?? (install && isLoginTool(target) ? target : undefined);
    if (tool === undefined && nodeMissing && (target === 'codex' || target === 'copilot')
      && (install || !diagnosis?.tools.some(tool => tool.id === target && tool.installed))) {
      return { reply: `앱에서 ${labels[target]} CLI를 설치하려면 Node.js(npm)가 먼저 필요합니다. Node.js LTS를 설치하고 CLI 설치를 이어가세요.`,
        actions: [{ kind: 'install-cli', tool: 'node', label: 'Node.js 먼저 설치' }] };
    }
    const action: SetupHelperAction = installTool
      ? { kind: 'install-cli', tool: installTool, label: `${labels[installTool]} CLI 설치` }
      : recoveryCard(target, diagnosis);
    return { reply: target === 'agy' && tool === undefined
      ? 'Gemini(agy)는 Node.js 없이 무료로 시작할 수 있습니다. CLI 설치 뒤 로그인 카드에서 브라우저 인증을 완료하세요.'
      : 'CLI를 설치한 뒤 로그인 카드를 눌러 브라우저 인증을 완료해 주세요.', actions: [action] };
  }
  const first = diagnosis?.tools.find(tool => isLoginTool(tool.id) && tool.supportsFreePlan && tool.installed);
  return {
    reply: 'CLI 설치와 로그인, API 키 설정, 모바일 연결을 안내할 수 있습니다. 준비가 되면 프로젝트 만들기를 선택해 주세요.',
    actions: [recoveryCard(cli ?? (isLoginTool(first?.id) ? first.id : 'codex'), diagnosis), guideCard,
      { kind: 'open-project-wizard', mode: 'create', label: '프로젝트 만들기' }],
  };
}

interface SetupHelperDependencies {
  readonly diagnose: (checkLogin: boolean) => Promise<SetupDiagnoseResult>;
  readonly createDriver: (cli: AnyCliId) => ProtocolSessionDriver;
  readonly helperWorkspaceDir: string;
  readonly onChunk: (payload: SetupHelperChunk) => void;
  readonly isAvailable?: () => boolean;
  readonly authenticatedGrok?: () => Promise<boolean>;
  readonly createRedactor?: () => (text: string) => string;
  readonly timeoutMs?: number;
}

type TurnFailure = 'aborted' | 'timeout' | 'auth' | 'driver' | 'permission';

class SetupHelperFailure extends Error {
  constructor(readonly reason: TurnFailure) { super(reason); }
}

export function createSetupHelperService(deps: SetupHelperDependencies) {
  let active: AbortController | undefined;
  async function send(request: SetupHelperRequest): Promise<SetupHelperResult> {
    const redactKnown = deps.createRedactor?.();
    const redact = (value: string) => redactSecrets(redactKnown?.(value) ?? value);
    const requestId = request.requestId !== undefined && redact(request.requestId) === request.requestId
      ? request.requestId : randomUUID();
    const base = { requestId, mode: 'builtin' as const, usedCli: null };
    if (active !== undefined || deps.isAvailable?.() === false) {
      return { ...base, ok: false, reply: '', actions: [], error: '현재 설정 도우미를 시작할 수 없습니다.' };
    }
    const controller = new AbortController();
    active = controller;
    const signal = controller.signal;
    const timeout = setTimeout(() => controller.abort(new SetupHelperFailure('timeout')), deps.timeoutMs ?? 90_000);
    let diagnosis: SetupDiagnoseResult | undefined;
    let selected: AnyCliId | undefined;
    let driver: ProtocolSessionDriver | undefined;
    let cwd: string | undefined;
    let unsubscribe: (() => void) | undefined;
    let streamed = '';
    let text = '';

    function chunk(delta: string, done = false) {
      try { deps.onChunk({ requestId, delta, done }); } catch { /* 창을 닫은 경우에도 드라이버를 정리한다. */ }
    }
    function flush(raw: string) {
      const visible = redact(parseSetupHelperReply(raw).reply);
      if (!visible.startsWith(streamed)) return;
      const delta = visible.slice(streamed.length);
      streamed = visible;
      if (delta) chunk(delta);
    }
    function fallback(reason?: TurnFailure) {
      const result = builtinReply(redact(request.message), diagnosis);
      const card = selected === undefined ? undefined : recoveryCard(selected, diagnosis);
      const actions = [...result.actions];
      if (card !== undefined && !actions.some(action => JSON.stringify(action) === JSON.stringify(card))) actions.push(card);
      return {
        ...base, ...result, ok: true,
        ...(reason === undefined ? {} : { fallbackReason: reason }),
        actions: actions.slice(0, 6),
      };
    }
    async function available(cli: AnyCliId) {
      if (cli === 'deepseek') return diagnosis?.deepseek?.claudeInstalled === true && diagnosis.deepseek.keyDetected;
      if (cli === 'grok') return diagnosis?.grok?.installed === true && await deps.authenticatedGrok?.() === true;
      return diagnosis?.tools.some(tool => tool.id === cli && tool.installed && tool.loggedIn === true) === true;
    }

    const cancelled = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    try {
      const current = await Promise.race([deps.diagnose(request.cli !== 'builtin'), cancelled]);
      diagnosis = current;
      if (request.cli === 'builtin') return fallback();
      if (request.cli === undefined || request.cli === 'auto') {
        for (const cli of autoOrder) {
          if (!await Promise.race([available(cli), cancelled])) continue;
          selected = cli;
          break;
        }
        if (selected === undefined) return fallback();
      } else {
        selected = request.cli;
        if (!await Promise.race([available(selected), cancelled])) return fallback('auth');
      }
      signal.throwIfAborted();

      mkdirSync(deps.helperWorkspaceDir, { recursive: true, mode: 0o700 });
      if (!lstatSync(deps.helperWorkspaceDir).isDirectory()) throw new SetupHelperFailure('driver');
      cwd = mkdtempSync(path.join(deps.helperWorkspaceDir, 'turn-'));
      driver = deps.createDriver(selected);
      const runningDriver = driver;
      const turn = new Promise<void>((resolve, reject) => {
        unsubscribe = runningDriver.onEvent(event => {
          if (signal.aborted) return;
          if (event.type === 'text.delta') {
            if (text.length + event.delta.length > 64_000) {
              controller.abort(new SetupHelperFailure('driver'));
              return;
            }
            text += event.delta;
            // 줄 단위로 비밀값과 액션 마커를 검사한 뒤 내보낸다.
            if (event.delta.includes('\n')) flush(text.slice(0, text.lastIndexOf('\n') + 1));
          } else if (event.type === 'turn.completed') {
            resolve();
          } else if (event.type === 'turn.error' || event.type === 'session.exited') {
            reject(new SetupHelperFailure(event.type === 'turn.error' && event.code === 'auth' ? 'auth' : 'driver'));
          } else if (event.type === 'approval.requested' || event.type === 'tool.started'
            || (event.type === 'session.bound' && event.permissionMode !== 'plan')) {
            controller.abort(new SetupHelperFailure('permission'));
          }
        });
      });
      await Promise.race([cancelled, Promise.all([turn, (async () => {
        await runningDriver.start({ sessionId: randomUUID(), role: 'Body', cwd, selection: null, permissionMode: 'plan', resume: null });
        signal.throwIfAborted();
        if (!await runningDriver.setPermissionMode('plan')) throw new SetupHelperFailure('permission');
        signal.throwIfAborted();
        const snapshot = {
          tools: current.tools.map(({ id, installed, loggedIn }) => ({ id, installed, loggedIn: loggedIn === true })),
          keys: Object.fromEntries(providerIds.map(provider => [provider, provider === 'deepseek'
            ? current.deepseek?.keyDetected === true : current.apiKeysDetected?.[provider] === true])),
          grokInstalled: current.grok?.installed === true,
        };
        const instructions = [
          '당신은 AI-Stro 클라이언트 설정 도우미입니다. 한국어로 설치, 로그인, API 키 설정, 모바일 연결 및 프로젝트 시작을 안내하세요.',
          '읽기 전용 세션입니다. 임의 명령 실행, 도구 사용, 파일 수정, 채팅에 API 키 입력 요청을 금지합니다.',
          '설정 변경은 제안만 하세요. 제안은 각각 별도 줄에 <!-- HELPER-ACTION: {...} --> 형식으로 최대 6개를 작성하세요.',
          '공통 필드는 kind, label, 선택 description입니다. 허용 액션과 추가 필드는 다음과 같습니다.',
          'install-cli: tool(git,node,claude,codex,agy,copilot); login-cli: tool(claude,codex,agy,copilot); api-key: provider(claude,codex,grok,deepseek,gemini);',
          `open-settings-tab: tab(${tabs.join(',')}); open-project-wizard: 선택 mode(create,import).`,
          `현재 진단: ${JSON.stringify(snapshot)}`,
          `이전 대화: ${JSON.stringify((request.history ?? []).map(({ role, text }) => ({ role, text: redact(text) })))}`,
          `사용자 질문: ${redact(request.message)}`,
        ].join('\n');
        if (!(await runningDriver.sendTurn([{ type: 'text', text: instructions }], 'user')).accepted) {
          throw new SetupHelperFailure('driver');
        }
      })()])]);
      const final = parseSetupHelperReply(text);
      if (!final.reply.trim()) return fallback('driver');
      flush(text);
      return { ok: true, requestId, mode: 'ai', usedCli: selected, reply: redact(final.reply.trim()),
        actions: final.actions.map(action => ({
          ...action, label: redact(action.label),
          ...(action.description === undefined ? {} : { description: redact(action.description) }),
        })) };
    } catch (error) {
      controller.abort(error);
      const reason = error instanceof SetupHelperFailure ? error.reason : 'driver';
      if (reason === 'aborted') return { ...base, ok: false, reply: '', actions: [], error: '설정 도우미 응답을 중단했습니다.' };
      return fallback(reason);
    } finally {
      clearTimeout(timeout);
      unsubscribe?.();
      chunk('', true);
      const closingDriver = driver;
      const closingCwd = cwd;
      if (closingDriver !== undefined) {
        void (async () => {
          if (signal.aborted) void closingDriver.interrupt().catch(() => undefined);
          await closingDriver.close('user-closed');
        })().catch(() => undefined).finally(cleanup);
      } else cleanup();
      function cleanup() {
        if (closingCwd !== undefined) {
          try { rmdirSync(closingCwd); } catch { /* CLI가 남긴 파일은 자동 삭제하지 않는다. */ }
        }
        if (active === controller) active = undefined;
      }
    }
  }

  return {
    send,
    abort() {
      if (!active || active.signal.aborted) return { aborted: false };
      active.abort(new SetupHelperFailure('aborted'));
      return { aborted: true };
    },
  };
}
