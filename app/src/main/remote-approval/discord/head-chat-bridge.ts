import type { RemoteApprovalSettings } from '../../../../contracts/ipc-channels';
import { redactSecrets, stripDiscordNoticeLinks } from '../discord-notice';
import { isSnowflake } from './messages';
import { createSlidingWindow } from './rate-limit';
import type { DiscordRest } from './rest';

export interface HeadChatAuditRecord {
  readonly kind: 'chat';
  readonly at: string;
  readonly action: 'discord-chat-in' | 'discord-chat-out' | 'discord-chat-rejected' | 'discord-progress-out' | 'discord-call-out';
  readonly reason: string;
}

export const HEAD_CHAT_BUSY_MESSAGE = 'Head가 지금 메시지를 받을 수 없습니다. 잠시 후 다시 보내 주세요.';
export const HEAD_CHAT_PC_BUSY_MESSAGE = 'PC 앱에서 대화 진행 중입니다(무전기 잠금). 응답 완료 후 다시 보내 주세요.';
export const HEAD_CHAT_DISCORD_BUSY_MESSAGE = '디스코드 대화 진행 중입니다(무전기 잠금). 응답 완료 후 다시 보내 주세요.';
export const HEAD_CHAT_TRUNCATION = '… (전체 내용은 AI-Stro 앱에서 확인)';

function splitDiscordChunks(answer: string, maxChunks = 6): string[] {
  const chunks: string[] = [];
  for (let start = 0; start < answer.length && chunks.length < maxChunks;) {
    const suffix = chunks.length === maxChunks - 1 && answer.length - start > 1_900 ? HEAD_CHAT_TRUNCATION : '';
    let end = Math.min(start + 1_900 - suffix.length, answer.length);
    if (end < answer.length && /[\uD800-\uDBFF]/.test(answer.charAt(end - 1))) end -= 1;
    chunks.push(answer.slice(start, end) + suffix);
    start = end;
  }
  return chunks;
}

export function formatReplyChunks(
  raw: string,
  options?: { readonly maskTransportToken?: (text: string) => string; readonly maxChunks?: number },
): string[] {
  const answer = stripDiscordNoticeLinks(redactSecrets(options?.maskTransportToken?.(raw) ?? raw));
  return splitDiscordChunks(answer, options?.maxChunks ?? 6);
}

function allowsUser(settings: RemoteApprovalSettings | undefined, userId: string): boolean {
  return Array.isArray(settings?.allowedUserIds) && settings.allowedUserIds.includes(userId);
}

function projectChannelEntry(
  settings: RemoteApprovalSettings | undefined,
  projectId?: string | null,
): { readonly channelId?: string; readonly chatChannelId?: string } | undefined {
  if (!settings?.projectChannels || !projectId) return undefined;
  if (!Object.prototype.hasOwnProperty.call(settings.projectChannels, projectId)) return undefined;
  return settings.projectChannels[projectId];
}

/** TASK-461(DEC-545 · Q-359): 프로젝트별 승인 채널 해석(프로젝트 channelId 우선 → 전역 channelId 폴백). */
export function resolveProjectApprovalChannel(
  settings: RemoteApprovalSettings | undefined,
  projectId?: string | null,
): string | null {
  const proj = projectChannelEntry(settings, projectId);
  const candidate = proj?.channelId?.trim() || settings?.channelId?.trim() || '';
  return isSnowflake(candidate) ? candidate : null;
}

/** TASK-461(DEC-545 · Q-359): 프로젝트별 실시간 대화 채널 해석(proj.chatChannelId → proj.channelId → global.chatChannelId → global.channelId). */
export function resolveProjectChatChannel(
  settings: RemoteApprovalSettings | undefined,
  projectId?: string | null,
): string | null {
  const proj = projectChannelEntry(settings, projectId);
  const candidate =
    proj?.chatChannelId?.trim() ||
    proj?.channelId?.trim() ||
    settings?.chatChannelId?.trim() ||
    settings?.channelId?.trim() ||
    '';
  return isSnowflake(candidate) ? candidate : null;
}

export function headChatChannel(
  settings: RemoteApprovalSettings | undefined,
  projectId?: string | null,
): string | null {
  if (settings?.enabled !== true || settings.chatBridgeEnabled !== true) return null;
  return resolveProjectChatChannel(settings, projectId);
}

export interface DiscordCallMarker {
  readonly reason: string;
  readonly kind: 'explicit' | 'user-choice';
}

function parseJsonMarker(text: string, pattern: RegExp, field: string): string | null {
  const match = pattern.exec(text);
  if (!match || !match[1]) return null;
  try {
    const parsed: unknown = JSON.parse(match[1]);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const raw = (parsed as Record<string, unknown>)[field];
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim().slice(0, 300);
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

const CALL_FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function stripCodeBlocks(text: string): string {
  const lines = text.split(/\r?\n/);
  const visible: string[] = [];
  let fence: string | undefined;
  for (const line of lines) {
    const token = CALL_FENCE_RE.exec(line);
    if (token) {
      if (fence === undefined) fence = token[1];
      else if (fence[0] === token[1]![0] && token[1]!.length >= fence.length && !token[2]?.trim()) fence = undefined;
      continue;
    }
    if (fence !== undefined || /^(?: {4}|\t)/.test(line)) continue;
    visible.push(line);
  }
  return visible.join('\n');
}

/** TASK-468(DEC-552) · SEC-03: 코드펜스·들여쓰기 코드 블록 바깥의 DISCORD-CALL(우선) 또는 USER-CHOICE 마커를 감지한다. */
export function parseDiscordCallMarker(text: string): DiscordCallMarker | null {
  const scannable = stripCodeBlocks(text);
  const explicit = parseJsonMarker(scannable, /<!--\s*DISCORD-CALL:\s*(\{[\s\S]*?\})\s*-->/, 'reason');
  if (explicit !== null) return { reason: explicit, kind: 'explicit' };
  const choice = parseJsonMarker(scannable, /<!--\s*USER-CHOICE:\s*(\{[\s\S]*?\})\s*-->/, 'title');
  if (choice !== null) return { reason: choice, kind: 'user-choice' };
  return null;
}

const ZERO_WIDTH_RE = /[\p{Cf}\p{Zl}\p{Zp}\x00-\x08\x0b-\x1f\x7f-\x9f]/gu;

function neutralizeMentions(text: string, allowedSnowflakes: readonly string[] = []): string {
  const allowed = new Set(allowedSnowflakes);
  return text
    .replace(ZERO_WIDTH_RE, '')
    .replace(/@(everyone|here)\b/gi, '$1')
    .replace(/<@&(\d+)>/g, '<role:$1>')
    .replace(/<@!?(\d+)>/g, (match, id: string) => (allowed.has(id) ? match : `<user:${id}>`));
}

function allowedCallSnowflakes(settings: RemoteApprovalSettings | undefined): string[] {
  if (!Array.isArray(settings?.allowedUserIds)) return [];
  const unique: string[] = [];
  for (const id of settings.allowedUserIds) {
    if (typeof id !== 'string') continue;
    const trimmed = id.trim();
    if (!isSnowflake(trimmed) || unique.includes(trimmed)) continue;
    unique.push(trimmed);
    if (unique.length >= 5) break;
  }
  return unique;
}

export type HeadChatBridge = ((payload: unknown) => Promise<void>) & {
  readonly relayProgress: (text: string) => Promise<void>;
  readonly callUser: (reason: string, detail?: string) => Promise<boolean>;
};

export function createHeadChatBridge(deps: {
  readonly settings: () => RemoteApprovalSettings | undefined;
  readonly getActiveProjectId?: () => string | null;
  readonly botUserId: () => string | null;
  readonly isEstopActive: () => boolean;
  readonly isAwayActive?: () => boolean;
  readonly askHead: (text: string) => Promise<string>;
  readonly maskTransportToken?: (text: string) => string;
  readonly rest: Pick<DiscordRest, 'createMessage'>;
  readonly now: () => number;
  readonly audit: (record: HeadChatAuditRecord) => void;
  readonly onError: () => void;
}): HeadChatBridge {
  const seen = new Set<string>();
  const inbound = createSlidingWindow({ now: deps.now, max: 10, windowMs: 60_000 });
  const notices = createSlidingWindow({ now: deps.now, max: 1, windowMs: 30_000, maxKeys: 1 });
  const callCooldown = createSlidingWindow({ now: deps.now, max: 1, windowMs: 60_000, maxKeys: 1 });
  let busy = false;
  const activeChannel = (settings: RemoteApprovalSettings | undefined) =>
    headChatChannel(settings, deps.getActiveProjectId?.());
  const allowsPresence = (settings: RemoteApprovalSettings | undefined) =>
    settings?.chatBridgeAwayOnly !== true || deps.isAwayActive?.() === true;
  const canSend = (channel: string, userId: string) => {
    const settings = deps.settings();
    return !deps.isEstopActive() && allowsPresence(settings) && activeChannel(settings) === channel && allowsUser(settings, userId);
  };
  const canRelayProgress = (channel: string) => {
    const settings = deps.settings();
    return !deps.isEstopActive() && deps.isAwayActive?.() === true && activeChannel(settings) === channel;
  };
  const send = (channel: string, content: string) =>
    deps.rest.createMessage(channel, { content, allowed_mentions: { parse: [] } });
  const audit = (action: HeadChatAuditRecord['action'], reason: string) =>
    deps.audit({ kind: 'chat', at: new Date(deps.now()).toISOString(), action, reason });

  const handleMessage = async (payload: unknown): Promise<void> => {
    const settings = deps.settings();
    const channel = activeChannel(settings);
    if (channel === null || typeof payload !== 'object' || payload === null) return;
    const message = payload as Record<string, unknown>;
    if (message.type !== undefined && message.type !== 0 && message.type !== 19) return;
    if (message.channel_id !== channel || !isSnowflake(message.guild_id) || 'webhook_id' in message) return;
    if (!isSnowflake(message.id) || seen.has(message.id)) return;
    if (typeof message.author !== 'object' || message.author === null) return;
    const author = message.author as Record<string, unknown>;
    if (!isSnowflake(author.id) || author.bot === true || author.id === deps.botUserId()) return;
    const userId = author.id;
    if (!allowsUser(settings, userId)) {
      audit('discord-chat-rejected', 'unauthorized');
      return;
    }
    if (!allowsPresence(settings)) {
      audit('discord-chat-rejected', 'away-only');
      return;
    }
    if (typeof message.content !== 'string') return;
    const cleaned = message.content.slice(0, 8_000).replace(/\r\n?/g, '\n').replace(/[\p{Cf}\x00-\x08\x0b-\x1f\x7f-\x9f]/gu, '').trim();
    const text = cleaned.slice(0, 4_000).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
    // 승인 코드는 기존 버튼에서 여는 입력 창에서만 검증한다.
    if (text === '' || /^(?:(?:\/?(?:otp|code)|확인\s*코드)[\s:=]+)?\d{6}$/i.test(text)) return;
    seen.add(message.id);
    if (seen.size > 512) {
      const oldest = seen.values().next();
      if (!oldest.done) seen.delete(oldest.value);
    }

    let processing = false;
    try {
      if (deps.isEstopActive()) {
        audit('discord-chat-rejected', 'estop');
        return;
      }
      const limited = !inbound.hit(userId);
      if (limited || busy) {
        audit('discord-chat-rejected', limited ? 'rate-limited' : 'busy');
        if (canSend(channel, userId) && notices.hit('notice')) {
          await send(channel, busy ? HEAD_CHAT_DISCORD_BUSY_MESSAGE : HEAD_CHAT_BUSY_MESSAGE);
        }
        return;
      }
      busy = processing = true;
      audit('discord-chat-in', 'accepted');
      const raw = await deps.askHead(text);
      if (raw === HEAD_CHAT_BUSY_MESSAGE || raw === HEAD_CHAT_PC_BUSY_MESSAGE || raw === HEAD_CHAT_DISCORD_BUSY_MESSAGE) {
        audit('discord-chat-rejected', 'busy');
        if (canSend(channel, userId) && notices.hit('notice')) await send(channel, raw);
        return;
      }
      for (const content of formatReplyChunks(raw, { maskTransportToken: deps.maskTransportToken, maxChunks: 6 })) {
        if (!canSend(channel, userId)) {
          audit('discord-chat-out', 'cancelled');
          return;
        }
        if (content.trim() !== '') await send(channel, content);
      }
      audit('discord-chat-out', 'sent');
    } catch {
      audit('discord-chat-out', 'failed');
      deps.onError();
    } finally {
      if (processing) busy = false;
    }
  };

  const relayProgress = async (text: string): Promise<void> => {
    const channel = activeChannel(deps.settings());
    if (channel === null || !canRelayProgress(channel)) return;
    const chunks = formatReplyChunks(text, { maskTransportToken: deps.maskTransportToken, maxChunks: 3 })
      .filter(chunk => chunk.trim() !== '');
    if (chunks.length === 0) return;
    try {
      for (const content of chunks) {
        if (!canRelayProgress(channel)) {
          audit('discord-progress-out', 'cancelled');
          return;
        }
        await send(channel, content);
      }
      audit('discord-progress-out', 'sent');
    } catch {
      audit('discord-progress-out', 'failed');
      deps.onError();
    }
  };

  const callUser = async (reason: string, detail?: string): Promise<boolean> => {
    const settings = deps.settings();
    const channel = activeChannel(settings);
    if (channel === null || deps.isEstopActive()) {
      audit('discord-call-out', deps.isEstopActive() ? 'estop' : 'disabled');
      return false;
    }
    if (!allowsPresence(settings)) {
      audit('discord-call-out', 'away-only');
      return false;
    }
    if (!callCooldown.hit('call')) {
      audit('discord-call-out', 'rate-limited');
      return false;
    }
    const users = allowedCallSnowflakes(settings);
    const mentions = users.map((id) => `<@${id}>`).join(' ');
    const safeReason = neutralizeMentions(reason.trim(), users).slice(0, 300);
    const safeDetail = detail ? neutralizeMentions(detail.trim(), users).slice(0, 1_200) : '';
    const header = mentions ? `${mentions} **AI-Stro 호출 알림**` : '**AI-Stro 호출 알림**';
    const rawBody = [header, safeReason ? `사유: ${safeReason}` : '', safeDetail].filter(Boolean).join('\n');
    const [rawChunk] = formatReplyChunks(rawBody, { maskTransportToken: deps.maskTransportToken, maxChunks: 1 });
    const content = rawChunk ? neutralizeMentions(rawChunk, users) : '';
    if (content.trim() === '') {
      audit('discord-call-out', 'empty');
      return false;
    }
    try {
      await deps.rest.createMessage(channel, {
        content,
        allowed_mentions: { parse: [], users },
      });
      audit('discord-call-out', users.length > 0 ? 'sent' : 'sent-no-mention');
      return true;
    } catch {
      audit('discord-call-out', 'failed');
      deps.onError();
      return false;
    }
  };

  return Object.assign(handleMessage, { relayProgress, callUser });
}
