/**
 * TASK-318 · REQ-2 — 채팅창 `/` 슬래시 명령어 자동완성 팝업 컴포넌트 (`DEC-481`).
 *
 * - 기존 `@부서명` 자동완성 팝업(`Composer.tsx` · `v16-features.css`)과 시각 언어·ARIA 구조를 통일한다.
 * - `onMouseDown`에서 `preventDefault()`를 호출해 항목 클릭 시 textarea 포커스가 유지되게 한다.
 * - `DEC-33`: 인라인 스타일 속성을 금지하고 `slash-commands.css`의 디자인 토큰 클래스만 사용한다.
 */

import type { SlashCommandEntry } from '../../logic/slash-commands';

export interface SlashCommandPopoverProps {
  readonly commands: readonly SlashCommandEntry[];
  readonly activeIndex: number;
  readonly query: string;
  readonly listboxId: string;
  readonly onSelect: (cmd: SlashCommandEntry) => void;
  readonly onHoverIndex?: (index: number) => void;
}

export function SlashCommandPopover({
  commands,
  activeIndex,
  query,
  listboxId,
  onSelect,
  onHoverIndex,
}: SlashCommandPopoverProps) {
  if (commands.length === 0) return null;

  const clampedIndex = Math.max(0, Math.min(commands.length - 1, Math.trunc(activeIndex)));

  return (
    <div className="slash-popover" data-query={query}>
      <div
        id={listboxId}
        className="slash-popover-list"
        role="listbox"
        aria-label="슬래시 명령어 자동완성"
      >
        {commands.map((cmd, index) => {
          const isActive = index === clampedIndex;
          const isApp = cmd.source === 'app';
          return (
            <button
              key={`${cmd.source}:${cmd.name}`}
              id={`${listboxId}-opt-${index}`}
              type="button"
              role="option"
              aria-selected={isActive}
              className={`slash-popover-item${isActive ? ' is-active' : ''}`}
              onMouseDown={(event) => {
                event.preventDefault();
                onSelect(cmd);
              }}
              onMouseEnter={() => {
                onHoverIndex?.(index);
              }}
            >
              <span className="slash-popover-head">
                <span className="slash-popover-cmd">/{cmd.name}</span>
                {cmd.argHint ? <span className="slash-popover-arg">{cmd.argHint}</span> : null}
                <span
                  className={`slash-popover-badge ${isApp ? 'slash-popover-badge--app' : 'slash-popover-badge--cli'}`}
                >
                  {isApp ? '앱' : 'AI'}
                </span>
              </span>
              {cmd.description ? <span className="slash-popover-desc">{cmd.description}</span> : null}
            </button>
          );
        })}
      </div>
      <div className="slash-popover-footer" aria-hidden="true">
        ↑↓ 이동 · Tab/Enter 선택 · Esc 닫기
      </div>
    </div>
  );
}
