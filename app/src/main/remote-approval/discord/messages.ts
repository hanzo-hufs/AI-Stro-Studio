/**
 * TASK-119 REQ-3 → TASK-134: 디스코드 승인 카드(서버 컨펌 채널 메시지)·버튼·코드 입력 창(모달) 만들기와 읽기. 순수 함수만 둔다.
 * 확인한 공식 제한(보고서 §4): custom_id 1~100자, 버튼 label 80자, 행당 버튼 5개·메시지당 행 5개, content 2000자,
 * 모달 title 45자·1~5개 구성요소, Label(type 18) label 45자, 문자 입력(type 4) 1=짧은 한 줄, 제출 값은 `components[].component.value`
 * (구형 Action Row 배치는 공식 문서가 폐지 예정으로 표시 → 기본은 Label, 구형도 만들고 읽을 수 있다).
 *
 * 카드 본문에는 비밀·전체 명령을 넣지 않는다(채널 참가자에게 보일 수 있다): 부서 이름·한 줄 요약(명령은 실행 파일 이름만)·위험 등급·"PC 화면에서 코드 확인"만.
 */
import { createHash } from 'node:crypto';
import type { RemoteDecisionResult } from '../service';
import { choiceQuestionId, type UnifiedItem } from '../unified-confirm';

export type CardAction = 'allow' | 'deny' | 'code';
export type CardMethod = 'button' | 'button+code';

export const INTERACTION_TYPE = { MESSAGE_COMPONENT: 3, MODAL_SUBMIT: 5 } as const;
export const CALLBACK_TYPE = { DEFERRED_UPDATE_MESSAGE: 6, UPDATE_MESSAGE: 7, MODAL: 9 } as const;

const PREFIX = 'ra1';
const CUSTOM_ID = /^ra1:(allow|deny|code):([0-9a-f]{16}):([0-9a-f]{12})$/;
const MAX_CONTENT = 2_000;
const CARD_TEXT_LIMIT = 1_800;
const MODAL_PROMPT = 'PC 화면에 표시된 6자 코드를 입력하세요';
const MAX_CODE_INPUT = 64;

export const NOTICE = {
  appHandled: 'ℹ️ 앱에서 처리되었습니다.',
  timedOut: '⏱ 시간 초과로 자동 거절되었습니다.',
  turnEnded: 'ℹ️ 요청이 더는 유효하지 않습니다(작업이 끝났거나 중단되었습니다).',
  sessionEnded: 'ℹ️ 요청이 더는 유효하지 않습니다(세션이 끝났습니다).',
  codeLate: '⌛ 코드 입력 창을 열 시간이 지났습니다. 허용을 다시 눌러 주세요.',
  codeUnavailable: '⚠️ 코드를 만들 수 없습니다. 앱 화면에서 처리하세요.',
  disconnected: '🔌 디스코드 연결이 끊겨 원격 결정을 받을 수 없습니다. 앱 화면에서 처리하세요.',
} as const;

export function hashApprovalId(approvalId: string): string {
  return createHash('sha256').update(approvalId, 'utf8').digest('hex').slice(0, 16);
}

export function buildCustomId(action: CardAction, approvalId: string, nonce: string): string {
  return `${PREFIX}:${action}:${hashApprovalId(approvalId)}:${nonce}`;
}

export function parseCustomId(value: unknown): { readonly action: CardAction; readonly hash: string; readonly nonce: string } | null {
  if (typeof value !== 'string' || value.length > 100) return null;
  const match = CUSTOM_ID.exec(value);
  return match === null ? null : { action: match[1] as CardAction, hash: match[2]!, nonce: match[3]! };
}

const range = (from: number, to: number): string => `${String.fromCharCode(from)}-${String.fromCharCode(to)}`;
/** 제어 문자·보이지 않는 글자·방향 제어 문자와 마크다운·멘션을 여는 글자를 지운다. */
const STRIP = new RegExp(`[${range(0x00, 0x1f)}${range(0x7f, 0x9f)}${range(0x200b, 0x200f)}${range(0x202a, 0x202e)}${range(0x2066, 0x2069)}${String.fromCharCode(0xfeff)}@\`<>*_~|#\\[\\]\\\\]`, 'g');

export function sanitizeDept(value: unknown): string {
  if (typeof value !== 'string') return '부서';
  const text = value.replace(STRIP, ' ').replace(/\s+/g, ' ').trim().slice(0, 30).trim();
  return text === '' ? '부서' : text;
}

interface CardLike {
  readonly kind?: unknown;
  readonly detail?: unknown;
  readonly toolName?: unknown;
  readonly changes?: unknown;
}

/** 한 줄 요약: 명령 본문·제목·경로를 싣지 않는다(명령은 안전한 실행 파일 이름만). */
export function summarizeCard(event: CardLike): string {
  if (typeof event !== 'object' || event === null) return '승인 요청';
  if (event.kind === 'command') {
    const first = typeof event.detail === 'string' ? event.detail.trim().split(/\s+/)[0] ?? '' : '';
    return /^[A-Za-z][A-Za-z0-9._-]{0,19}$/.test(first) ? `명령 실행: ${first}` : '명령 실행';
  }
  if (event.kind === 'file-change') {
    const count = Array.isArray(event.changes) ? event.changes.length : 0;
    return count > 0 ? `파일 변경 ${count}개` : '파일 변경';
  }
  if (event.kind === 'tool') {
    const name = typeof event.toolName === 'string' ? event.toolName : '';
    return /^[A-Za-z][A-Za-z0-9_.:-]{0,39}$/.test(name) ? `도구 호출: ${name}` : '도구 호출';
  }
  return '승인 요청';
}

export interface CardView {
  readonly away?: boolean;
  readonly approvalId: string;
  readonly nonce: string;
  readonly dept: string;
  readonly summary: string;
  readonly method: CardMethod;
  readonly secondFactor?: 'pc-code' | 'totp';
}

interface Button { readonly type: 2; readonly style: number; readonly label: string; readonly custom_id: string }
interface ActionRow { readonly type: 1; readonly components: readonly Button[] }
export interface DiscordMessage {
  readonly content: string;
  readonly components: readonly ActionRow[];
  /** 알림 대상 제한: 기본은 아무도 아님. 새 카드만 허용 사용자(`users`)를 켠다(TASK-134). */
  readonly allowed_mentions: { readonly parse: readonly never[]; readonly users?: readonly string[] };
}

const NO_MENTIONS = { parse: [] as never[] } as const;
/** 디스코드 사용자·채널 ID(스노플레이크): 숫자 17~20자리. */
const SNOWFLAKE = /^\d{17,20}$/;
export const MAX_MENTIONS = 5;

/** 설정의 허용 사용자 중 멘션에 쓸 수 있는 ID(숫자 17~20자리, 중복 제거, 최대 5명). 멘션 문구는 오직 이 설정값으로만 만든다. */
export function mentionIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const id of ids as unknown[]) if (typeof id === 'string' && SNOWFLAKE.test(id) && !out.includes(id) && out.length < MAX_MENTIONS) out.push(id);
  return out;
}

export const isSnowflake = (value: unknown): value is string => typeof value === 'string' && SNOWFLAKE.test(value);

function cardText(card: CardView): string {
  const totp = card.secondFactor === 'totp';
  const risk = card.method === 'button+code' ? (totp ? '치명 (Google OTP 6자리 필요)' : '치명 (PC 화면의 코드 필요)') : '일반';
  const lines = [`🔔 **[승인]** · ${sanitizeDept(card.dept)}`, card.summary.slice(0, 120), `위험 등급: ${risk}`];
  if (card.method === 'button+code') lines.push(totp ? '허용을 누른 뒤 Google OTP 앱의 6자리 숫자를 입력하세요.' : 'PC 화면에서 코드를 확인한 뒤 허용을 누르세요.');
  if (card.away && card.method === 'button+code') lines.splice(1, 0, '자리비움 알림');
  return lines.join('\n').slice(0, CARD_TEXT_LIMIT);
}

function buttons(card: CardView): readonly ActionRow[] {
  return [{
    type: 1,
    components: [
      { type: 2, style: 3, label: '허용 1회', custom_id: buildCustomId('allow', card.approvalId, card.nonce) },
      { type: 2, style: 4, label: '거절', custom_id: buildCustomId('deny', card.approvalId, card.nonce) },
    ],
  }];
}

/** 새 카드: 본문 맨 앞에 허용 사용자 멘션(`<@ID>`)을 붙이고 그 사용자들만 알림 대상으로 한다. 나머지 글(부서·요약)은 정화된 그대로라 외부 입력의 멘션이 새지 않는다. */
export function buildApprovalMessage(card: CardView, mentionUserIds: readonly string[] = []): DiscordMessage {
  const users = mentionIds(mentionUserIds);
  const [heading, ...details] = cardText(card).split('\n');
  const content = [heading, users.map((id) => `<@${id}>`).join(' '), ...details].filter(Boolean).join('\n');
  return { content: content.slice(0, MAX_CONTENT), components: buttons(card), allowed_mentions: users.length > 0 ? { parse: [], users } : NO_MENTIONS };
}

/** 결과를 같은 메시지에 반영하고 버튼을 없앤다. */
export function buildResultMessage(card: CardView, text: string): DiscordMessage {
  return { content: `${cardText(card)}\n→ ${text}`.slice(0, MAX_CONTENT), components: [], allowed_mentions: NO_MENTIONS };
}

/** 결과를 알리되 버튼은 유지한다(틀린 코드·만료 등 다시 시도할 수 있을 때). */
export function buildRetryMessage(card: CardView, text: string): DiscordMessage {
  return { content: `${cardText(card)}\n→ ${text}`.slice(0, MAX_CONTENT), components: buttons(card), allowed_mentions: NO_MENTIONS };
}

export interface CodeModal {
  readonly custom_id: string;
  readonly title: string;
  readonly components: readonly unknown[];
}

export function buildCodeModal(approvalId: string, nonce: string, layout: 'label' | 'action-row' = 'label', secondFactor?: 'pc-code' | 'totp'): CodeModal {
  const input = { type: 4, custom_id: 'code', style: 1, min_length: 6, max_length: 6, required: true };
  const prompt = secondFactor === 'totp' ? 'Google OTP 앱의 6자리 숫자를 입력하세요' : MODAL_PROMPT;
  const components = layout === 'label'
    ? [{ type: 18, label: prompt, component: input }]
    : [{ type: 1, components: [{ ...input, label: prompt }] }];
  return { custom_id: buildCustomId('code', approvalId, nonce), title: '확인 코드 입력', components };
}

/** 모달 제출 값: Label 배치(`components[].component.value`)와 구형(`components[].components[].value`) 모두. 이상하면 null. */
export function readModalCode(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const rows = (data as { components?: unknown }).components;
  if (!Array.isArray(rows)) return null;
  for (const row of rows as unknown[]) {
    if (typeof row !== 'object' || row === null) continue;
    const { component, components } = row as { component?: unknown; components?: unknown };
    const candidates: unknown[] = [component, ...(Array.isArray(components) ? (components as unknown[]) : [])];
    for (const candidate of candidates) {
      if (typeof candidate !== 'object' || candidate === null) continue;
      const { value } = candidate as { value?: unknown };
      if (typeof value === 'string' && value.length <= MAX_CODE_INPUT) return value;
    }
  }
  return null;
}

export interface DecisionText { readonly text: string; readonly terminal: boolean }

/** 통합 컨펌의 값은 브로커에만 보관하고 버튼에는 인덱스와 논스만 실린다. */
export function buildUnifiedMessage(item: UnifiedItem, nonce: string, mentions: readonly string[] = [], result?: string): DiscordMessage {
  const line = (text: string, length: number) => text.replace(STRIP, ' ').replace(/\s+/g, ' ').trim().slice(0, length);
  const button = (action: string, label: string, style = 2): Button => ({
    type: 2, style, label: line(label, 80) || '선택', custom_id: 'uc1:' + nonce + ':' + action,
  });
  let header: string;
  let detail: string;
  let components: ActionRow[];
  if (item.kind === 'choice') {
    header = '💬 **[질문]** · Head';
    detail = [line(item.choice.title, 160), line(item.choice.summary ?? '', 500)].filter(Boolean).join('\n');
    const choices = item.choice.options.map((option, index) => button(String(index), option.label));
    if (choiceQuestionId(item.choice) !== undefined) choices.push(button('free', '기타 직접 입력', 1));
    components = [{ type: 1, components: choices.slice(0, 4) }];
    if (choices.length > 4) components.push({ type: 1, components: choices.slice(4) });
  } else if (item.kind === 'dispatch') {
    header = '📥 **[배정]** · ' + line(item.taskId, 32);
    detail = '담당 AI: ' + line(item.ai, 30) + '\n' + line(item.title ?? '', 80);
    components = [{ type: 1, components: [button('allow', '배정 확인', 3), button('deny', '보류')] }];
  } else {
    header = '🛡 **[게이트]** · ' + (item.kind === 'gate' ? line(item.ruleId, 20) : '모델 전환');
    detail = line(item.summary, 200);
    components = [{ type: 1, components: [button('allow', item.kind === 'gate' ? '허용 (2차 인증)' : '전환', 3), button('deny', '거부', 4)] }];
  }
  const users = result === undefined ? mentionIds(mentions) : [];
  const content = [header, users.map(id => '<@' + id + '>').join(' '), item.away ? '자리비움 알림' : '', detail, result]
    .filter(Boolean).join('\n').slice(0, MAX_CONTENT);
  return { content, components: result === undefined ? components : [], allowed_mentions: users.length > 0 ? { parse: [], users } : NO_MENTIONS };
}

export function buildUnifiedModal(
  customId: string,
  free: boolean,
  factor: 'totp' | 'pc-code',
  activeTotp = false,
  layout: 'label' | 'action-row' = 'label',
): CodeModal {
  const fields = [];
  const wrapField = (label: string, input: Record<string, unknown>) => layout === 'label'
    ? { type: 18, label, component: input }
    : { type: 1, components: [{ ...input, label }] };
  if (free) {
    fields.push(wrapField('Head에 전달할 답변', {
      type: 4, custom_id: 'answer', style: 2, min_length: 1, max_length: 2_000, required: true,
    }));
  }
  const needsCode = !free || factor !== 'totp' || !activeTotp;
  if (needsCode) {
    fields.push(wrapField(
      factor === 'totp' ? 'Google OTP 앱의 6자리 숫자를 입력하세요' : MODAL_PROMPT,
      { type: 4, custom_id: 'code', style: 1, min_length: 6, max_length: 6, required: true },
    ));
  }
  const title = free ? (needsCode ? '답변 및 확인 코드 입력' : '답변 입력') : '확인 코드 입력';
  return { custom_id: customId, title, components: fields };
}

export function readUnifiedModal(data: Record<string, unknown>): { code?: string; answer?: string } {
  const fields: { code?: string; answer?: string } = {};
  if (!Array.isArray(data.components)) return fields;
  const seen = new Set<string>();
  for (const row of data.components) {
    if (typeof row !== 'object' || row === null) continue;
    const candidates: unknown[] = [row.component, ...(Array.isArray(row.components) ? row.components : [])];
    for (const field of candidates) {
      if (!field || typeof field !== 'object') continue;
      const { custom_id: name, value } = field as Record<string, unknown>;
      if ((name !== 'code' && name !== 'answer') || typeof value !== 'string' || value.length > (name === 'code' ? 6 : 2_000)) continue;
      if (seen.has(name)) return {};
      seen.add(name);
      fields[name] = value;
    }
  }
  return fields;
}


/** 코어 결정 결과를 DM 문구로 바꾼다. `terminal`이 false이면(다시 시도 가능) 버튼을 유지한다. */
export function decisionText(result: RemoteDecisionResult, attemptsLeft?: number | null, secondFactor?: 'pc-code' | 'totp'): DecisionText {
  const totp = secondFactor === 'totp';
  switch (result) {
    case 'approved': return { text: '✅ 허용했습니다(원격 승인).', terminal: true };
    case 'denied': return { text: '⛔ 거절했습니다.', terminal: true };
    case 'locked': return { text: totp ? '🔒 Google OTP를 5번 틀려 잠겼고 자동으로 거절했습니다.' : '🔒 코드를 3번 틀려 잠겼고 자동으로 거절했습니다.', terminal: true };
    case 'wrong-code': {
      if (totp) return { text: '❌ Google OTP가 맞지 않거나 이미 사용됐습니다. 허용을 다시 눌러 앱의 새 숫자를 입력하세요.', terminal: false };
      const left = typeof attemptsLeft === 'number' ? ` 남은 시도 ${attemptsLeft}회.` : '';
      return { text: `❌ 코드가 맞지 않습니다.${left} 허용을 다시 눌러 PC 화면의 새 코드를 입력하세요.`, terminal: false };
    }
    case 'expired-code': return { text: '⏱ 코드가 만료되었습니다. 허용을 다시 눌러 새 코드를 받으세요.', terminal: false };
    case 'code-required': return { text: totp ? '허용을 누른 뒤 Google OTP 앱의 6자리 숫자를 입력하세요.' : '먼저 허용 버튼을 눌러 PC 화면의 코드를 확인하세요.', terminal: false };
    case 'code-unavailable': return { text: '⚠️ 2차 인증을 사용할 수 없습니다. 앱에서 등록 및 설정을 확인하거나 직접 처리하세요.', terminal: false };
    case 'failed': return { text: '⚠️ 전달에 실패했습니다. 앱 화면에서 직접 처리하세요.', terminal: true };
    case 'disabled': return { text: 'ℹ️ 원격 승인이 꺼져 있습니다. 앱 화면에서 처리하세요.', terminal: true };
    case 'forbidden': return { text: '⛔ 이 계정은 결정할 수 없습니다.', terminal: true };
    case 'closed':
    case 'no-request': return { text: 'ℹ️ 이미 처리되었거나 닫힌 요청입니다.', terminal: true };
    default: return { text: 'ℹ️ 처리할 수 없는 요청입니다.', terminal: true };
  }
}
