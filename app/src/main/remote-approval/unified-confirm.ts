import type { RemoteApprovalChallengePayload, RemoteApprovalSettings } from '../../../contracts/ipc-channels';
import { createChallengeStore } from './challenge';
import type { TotpSessionStore } from './totp-session';

const CAP = 32_000;

function clean(value: unknown, limit: number): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const cleaned = value.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '�');
  return (cleaned.length <= limit ? cleaned : cleaned.slice(0, limit) + '… (' + (cleaned.length - limit).toLocaleString('ko-KR') + '자 생략)').trim();
}

export interface UserChoiceBlock {
  readonly title: string;
  readonly summary?: string;
  readonly options: readonly { readonly id: string; readonly label: string; readonly value: string }[];
}

export function choiceQuestionId(choice: UserChoiceBlock): string | undefined {
  const heading = choice.title.match(/\bQ-\d+\b/i)?.[0]?.toUpperCase();
  if (heading) return heading;
  const ids = new Set(choice.options.map(option => option.value.match(/^\s*(Q-\d+)(?:\s*:|\s+|\b)/i)?.[1]?.toUpperCase()));
  return ids.size === 1 ? ids.values().next().value : undefined;
}

/** 코드펜스 밖에서 줄 첫머리에 놓인 `<!-- 이름: … -->` 주석의 본문을 순서대로 돌려준다(여러 줄 허용). 닫히지 않은 주석은 건너뛴다. */
export function visibleMarkerBodies(markdown: string, name: string): string[] {
  const open = `<!-- ${name}:`;
  const lines = markdown.split('\n');
  const bodies: string[] = [];
  let fence: string | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const token = /^\s*(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (token) {
      if (fence === undefined) fence = token[1];
      else if (fence[0] === token[1]![0] && token[1]!.length >= fence.length && !token[2]?.trim()) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const trimmed = line.trim();
    if (!trimmed.startsWith(open)) continue;
    let body = trimmed.slice(open.length);
    let end = index;
    while (!body.includes('-->') && body.length <= CAP && end + 1 < lines.length && !lines[end + 1]!.trim().startsWith('<!--')) {
      end += 1;
      body += '\n' + lines[end]!.trim();
    }
    if (!body.endsWith('-->')) continue;
    bodies.push(body.slice(0, -3).trim());
    index = end;
  }
  return bodies;
}

export function extractUserChoiceBlock(markdown: string): UserChoiceBlock | null {
  for (const json of visibleMarkerBodies(markdown, 'USER-CHOICE')) {
    if (json.length > CAP || json.includes('-->')) return null;
    let data: unknown;
    try { data = JSON.parse(json); } catch { return null; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const raw = data as Record<string, unknown>;
    const title = clean(raw.title, 160);
    const summary = raw.summary === undefined ? undefined : clean(raw.summary, 500);
    if (!title || summary === null || !Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > 6) return null;
    const options: { id: string; label: string; value: string }[] = [];
    for (const rawOption of raw.options) {
      if (!rawOption || typeof rawOption !== 'object' || Array.isArray(rawOption)) return null;
      const id = clean(rawOption.id, 80);
      const label = clean(rawOption.label, 120);
      const value = clean(rawOption.value, 2_000);
      if (!id || !label || !value || options.some(option => option.id === id)) return null;
      options.push({ id, label, value });
    }
    return { title, ...(summary === undefined ? {} : { summary }), options };
  }
  return null;
}

export type UnifiedDecision =
  | { readonly action: 'option'; readonly index: number }
  | { readonly action: 'free'; readonly text: string }
  | { readonly action: 'allow' | 'deny' };

type Delivery = { readonly key: string; readonly sessionId?: string; readonly expiresInMs?: number; readonly away?: boolean };
export type UnifiedItem = Delivery & (
  | { readonly kind: 'choice'; readonly choice: UserChoiceBlock; readonly submit: (value: string) => Promise<boolean> }
  | { readonly kind: 'gate'; readonly ruleId: string; readonly summary: string; readonly submit: (approve: boolean) => Promise<boolean> }
  | { readonly kind: 'model-switch'; readonly summary: string; readonly submit: (approve: boolean) => Promise<boolean> }
  | { readonly kind: 'dispatch'; readonly taskId: string; readonly title?: string; readonly ai: string; readonly submit: (approve: boolean) => Promise<boolean> }
);

export type UnifiedResult = 'accepted' | 'denied' | 'wrong-code' | 'locked' | 'unavailable' | 'closed' | 'forbidden' | 'invalid' | 'failed';
type Settings = () => RemoteApprovalSettings | undefined;
type Factor = 'pc-code' | 'totp';

export function createUnifiedConfirmBroker(deps: {
  readonly settings: Settings;
  readonly now: () => number;
  readonly schedule: (fn: () => void, delay: number) => () => void;
  readonly verifyTotp?: (code: string) => 'accepted' | 'wrong' | 'unavailable';
  readonly totpSession?: TotpSessionStore;
  readonly challenge?: (payload: RemoteApprovalChallengePayload) => void;
  readonly onClose: (key: string, cause: 'app' | 'expired' | 'transport') => void;
}) {
  const challenges = createChallengeStore({ now: deps.now });
  interface Pending { item: UnifiedItem; factor: Factor; timer: () => void; expiresAt: number; failures: number; shown: boolean }
  const pending = new Map<string, Pending>();
  const consumed = new Map<string, number>();
  const allowed = (userId: string) => {
    const config = deps.settings();
    return config?.enabled === true && config.unifiedConfirm !== false && config.allowedUserIds.includes(userId);
  };
  const signal = (entry: Pending, state: RemoteApprovalChallengePayload['state'], code: string | null, expiresAt: string | null, attemptsLeft: number) => {
    if (entry.item.sessionId !== undefined) {
      try { deps.challenge?.({ sessionId: entry.item.sessionId, approvalId: entry.item.key, state, code, expiresAt, attemptsLeft }); } catch { /* 화면 신호 오류는 인증 상태를 바꾸지 않는다. */ }
    }
  };
  const close = (key: string) => {
    const found = pending.get(key);
    if (!found) return false;
    pending.delete(key);
    found.timer();
    challenges.revoke(key);
    if (found.shown) signal(found, 'closed', null, null, 0);
    return true;
  };
  const markConsumed = (key: string) => {
    // 같은 앱 항목이 재전송되어도 다시 결정하지 않는다. 저장소와 동일한 24시간 상한.
    const now = deps.now();
    for (const [old, until] of consumed) if (until <= now) consumed.delete(old);
    consumed.set(key, now + 86_400_000);
    if (consumed.size > 512) consumed.delete(consumed.keys().next().value!);
  };
  const entryFor = (key: string) => {
    const entry = pending.get(key);
    if (entry && entry.expiresAt <= deps.now()) {
      markConsumed(key);
      close(key);
      deps.onClose(key, 'expired');
      return undefined;
    }
    return entry;
  };
  const factorMatches = (entry: Pending) => (deps.settings()?.secondFactor ?? 'pc-code') === entry.factor;

  return {
    open(item: UnifiedItem): Factor | null {
      const config = deps.settings();
      if (config?.enabled !== true || config.unifiedConfirm === false || pending.has(item.key) || pending.size >= 50
          || (consumed.get(item.key) ?? 0) > deps.now()) return null;
      const minutes = Math.min(1440, Math.max(5, config.autoRejectMinutes || 30));
      const delay = Math.min(minutes * 60_000, item.expiresInMs ?? Infinity);
      const factor = config.secondFactor ?? 'pc-code';
      const expiresAt = deps.now() + delay;
      const timer = deps.schedule(() => {
        if (close(item.key)) {
          markConsumed(item.key);
          deps.onClose(item.key, 'expired');
        }
      }, delay);
      pending.set(item.key, { item, factor, timer, expiresAt, failures: 0, shown: false });
      return factor;
    },
    requestCode(key: string, userId: string): boolean {
      const entry = entryFor(key);
      if (!entry || !allowed(userId) || !factorMatches(entry) || (entry.item.kind !== 'choice' && entry.item.kind !== 'gate')) return false;
      if (entry.factor === 'totp') return true;
      if (entry.item.sessionId === undefined || deps.challenge === undefined) return false;
      const issued = challenges.issue(key);
      if (!issued) return false;
      entry.shown = true;
      signal(entry, 'issued', issued.code, new Date(issued.expiresAt).toISOString(), issued.attemptsLeft);
      return true;
    },
    async decide(key: string, userId: string, decision: UnifiedDecision, code?: string): Promise<UnifiedResult> {
      if (!allowed(userId)) return 'forbidden';
      const entry = entryFor(key);
      if (!entry) return 'closed';
      const item = entry.item;
      const action = decision.action;
      let deliver: () => Promise<boolean>;
      if (item.kind === 'choice') {
        const q = choiceQuestionId(item.choice);
        const free = action === 'free' && q ? clean(decision.text, 2_000) : null;
        const value = action === 'option' && Number.isInteger(decision.index) ? item.choice.options[decision.index]?.value : free && q + ': ' + free;
        if (!value) return 'invalid';
        deliver = () => item.submit(value);
      } else {
        if (action !== 'allow' && action !== 'deny') return 'invalid';
        deliver = () => item.submit(action === 'allow');
      }
      if (action === 'free' || (item.kind === 'gate' && action === 'allow')) {
        if (!factorMatches(entry)) return 'unavailable';
        if (entry.factor === 'totp') {
          if (deps.totpSession?.isActive(userId) !== true) {
            if (!code) return 'unavailable';
            let result: ReturnType<NonNullable<typeof deps.verifyTotp>>;
            try { result = deps.verifyTotp?.(code) ?? 'unavailable'; } catch { return 'unavailable'; }
            if (result === 'unavailable') return result;
            if (result === 'wrong') {
              if (++entry.failures < 5) return 'wrong-code';
              markConsumed(key);
              close(key);
              return 'locked';
            }
            deps.totpSession?.grant(userId);
          }
        } else {
          if (!code) return 'unavailable';
          const checked = challenges.verify(key, code);
          if (checked.result === 'locked') {
            markConsumed(key);
            signal(entry, 'locked', null, null, 0);
            close(key);
            return 'locked';
          }
          if (checked.result === 'wrong') {
            signal(entry, 'wrong', null, null, checked.attemptsLeft);
            return 'wrong-code';
          }
          if (checked.result !== 'ok') return 'unavailable';
        }
      }
      markConsumed(key);
      close(key);
      try { return (await deliver()) ? action === 'deny' ? 'denied' : 'accepted' : 'failed'; } catch { return 'failed'; }
    },
    resolveFromApp(key: string): void { markConsumed(key); if (close(key)) deps.onClose(key, 'app'); },
    closeAll(): void { for (const key of pending.keys()) if (close(key)) deps.onClose(key, 'transport'); },
    cancel: close,
  };
}
