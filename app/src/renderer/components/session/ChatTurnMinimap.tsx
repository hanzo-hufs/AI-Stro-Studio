/**
 * TASK-510(DEC-567 · REQ-1): 채팅창 좌측 대화 턴 도트 미니맵 네비게이터.
 * - 사용자 발화(`kind === 'user' && origin === 'user'`)가 3개 이상일 때만 표시한다.
 * - 호버/키보드 포커스 시 질문 제목 + AI 응답 2~3줄 미리보기 + N / Total + 시각 카드를 우측에 띄운다.
 * - DEC-33: JSX 인라인 style 0건 · HEX 컬러 0건(chat-extras.css 토큰 변수만 사용).
 */

import { memo, useState } from 'react';
import { formatTime } from '../../data/bridge';
import type { ChatViewItem } from '../../logic/chat-stream';
import { stripInjectedPluginContext } from '../../logic/backend-markers';
import { parseQuotedMessage } from '../../logic/chat-quotes';
import { sanitizeDisplayText } from '../../logic/readable';

export const CHAT_TURN_MINIMAP_MIN_TURNS = 3;
export const CHAT_TURN_MINIMAP_TITLE_MAX_CHARS = 80;
export const CHAT_TURN_MINIMAP_PREVIEW_MAX_CHARS = 160;

export interface ChatTurnMinimapEntry {
  readonly id: string;
  readonly index: number;
  readonly total: number;
  readonly userTitle: string;
  readonly assistantPreview: string;
  readonly ts: string;
}

function truncateChars(text: string, maxChars: number): string {
  const limit = Math.max(1, Math.floor(maxChars));
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  return `${chars.slice(0, Math.max(1, limit - 1)).join('').trimEnd()}…`;
}

function summarizeUserTitle(item: Extract<ChatViewItem, { kind: 'user' }>): string {
  const visibleText = stripInjectedPluginContext(item.text);
  const parsed = parseQuotedMessage(visibleText);
  const raw = parsed.quotes.length > 0 && parsed.body.trim() !== '' ? parsed.body : visibleText;
  const firstLine = sanitizeDisplayText(raw, CHAT_TURN_MINIMAP_TITLE_MAX_CHARS * 4)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .find((line) => line !== '');
  if (firstLine) return truncateChars(firstLine, CHAT_TURN_MINIMAP_TITLE_MAX_CHARS);
  if (item.attachments && item.attachments.length > 0) return `이미지 첨부 (${item.attachments.length})`;
  if (item.pathAttachments && item.pathAttachments.length > 0) return `파일 첨부 (${item.pathAttachments.length})`;
  return '사용자 메시지';
}

function summarizeAssistantPreview(markdown: string): string {
  const cleaned = sanitizeDisplayText(markdown, CHAT_TURN_MINIMAP_PREVIEW_MAX_CHARS * 4)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' [코드] ')
    .replace(/[`*_#>[\]]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === '') return '';
  return truncateChars(cleaned, CHAT_TURN_MINIMAP_PREVIEW_MAX_CHARS);
}

/**
 * 채팅 항목 목록에서 사용자 발화(`kind === 'user' && origin === 'user'`) 기준 미니맵 턴 목록을 생성한다.
 * 앱 자동 시스템/체이닝/인계 발화(`origin !== 'user'`)는 제외한다.
 */
export function buildChatTurnMinimapEntries(items: readonly ChatViewItem[]): readonly ChatTurnMinimapEntry[] {
  const userIndices: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item && item.kind === 'user' && item.origin === 'user') {
      userIndices.push(i);
    }
  }
  const total = userIndices.length;
  if (total === 0) return [];

  return userIndices.map((startIdx, order) => {
    const userItem = items[startIdx] as Extract<ChatViewItem, { kind: 'user' }>;
    const endIdx = order + 1 < total ? userIndices[order + 1]! : items.length;
    let assistantPreview = '';
    for (let j = startIdx + 1; j < endIdx; j += 1) {
      const candidate = items[j];
      if (candidate?.kind === 'assistant') {
        const preview = summarizeAssistantPreview(candidate.markdown);
        if (preview !== '') {
          assistantPreview = preview;
          break;
        }
      }
    }
    return {
      id: userItem.id,
      index: order + 1,
      total,
      userTitle: summarizeUserTitle(userItem),
      assistantPreview,
      ts: userItem.at,
    };
  });
}

export interface ChatTurnMinimapProps {
  readonly entries: readonly ChatTurnMinimapEntry[];
  readonly activeId: string | null;
  readonly onJump: (entry: ChatTurnMinimapEntry) => void;
}

export const ChatTurnMinimap = memo(function ChatTurnMinimap({ entries, activeId, onJump }: ChatTurnMinimapProps) {
  const [previewId, setPreviewId] = useState<string | null>(null);

  if (entries.length < CHAT_TURN_MINIMAP_MIN_TURNS) return null;

  return (
    <nav className="chat-turn-minimap" aria-label="대화 턴 탐색" data-session-find-ignore="true">
      <div className="chat-turn-minimap-rail" role="list">
        {entries.map((entry) => {
          const isActive = activeId === entry.id;
          const isOpen = previewId === entry.id;
          return (
            <div className="chat-turn-minimap-item" role="listitem" key={entry.id}>
              <button
                type="button"
                className={`chat-turn-minimap-dot${isActive ? ' is-active' : ''}`}
                aria-label={`${entry.index}번째 대화 턴: ${entry.userTitle}`}
                aria-current={isActive ? 'location' : undefined}
                onMouseEnter={() => setPreviewId(entry.id)}
                onMouseLeave={() => setPreviewId((cur) => (cur === entry.id ? null : cur))}
                onFocus={() => setPreviewId(entry.id)}
                onBlur={() => setPreviewId((cur) => (cur === entry.id ? null : cur))}
                onClick={() => onJump(entry)}
              />
              {isOpen && (
                <div className="chat-turn-minimap-popover" role="tooltip">
                  <div className="chat-turn-minimap-title">{entry.userTitle}</div>
                  <div className="chat-turn-minimap-preview">{entry.assistantPreview || '응답 대기 중'}</div>
                  <div className="chat-turn-minimap-meta">
                    <span>{entry.index} / {entry.total}</span>
                    <span>{formatTime(entry.ts)}</span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </nav>
  );
});
