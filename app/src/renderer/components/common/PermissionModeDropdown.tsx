import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  DEFAULT_CUSTOM_PERMISSION_NAME,
  normalizeCustomPermissionName,
  summarizeCustomProfile,
  type CustomPermissionProfile,
} from '../../logic/custom-permission-ui';
import { permissionModeLabel } from '../../logic/settings';

const MODES = ['plan', 'ask', 'accept-edits', 'proactive', 'full-access', 'custom'] as const;
const CUSTOM_EDIT_LABEL = '사용자지정 권한 편집';

export type PermissionMode = typeof MODES[number];

export interface PermissionModeDropdownProps {
  readonly mode: PermissionMode;
  readonly customProfile?: CustomPermissionProfile | null;
  readonly onSelectMode: (mode: PermissionMode) => void;
  readonly onRequestEditCustom: () => void;
}

export function PermissionModeDropdown({
  mode, customProfile, onSelectMode, onRequestEditCustom,
}: PermissionModeDropdownProps) {
  const [open, setOpen] = useState(false);
  const [activeMode, setActiveMode] = useState<PermissionMode>(mode);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const customName = customProfile ? normalizeCustomPermissionName(customProfile.name) : DEFAULT_CUSTOM_PERMISSION_NAME;
  const customSummary = customProfile ? summarizeCustomProfile(customProfile) : '';

  function labelFor(value: PermissionMode) {
    return value === 'custom' ? customName : permissionModeLabel(value);
  }

  useEffect(() => {
    if (!open) return;
    listRef.current?.focus();
    function closeOnOutside(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', closeOnOutside);
    return () => document.removeEventListener('pointerdown', closeOnOutside);
  }, [open]);

  function openList() {
    setActiveMode(mode);
    setOpen(true);
  }

  function closeList() {
    triggerRef.current?.focus();
    setOpen(false);
  }

  function select(value: PermissionMode) {
    closeList();
    if (value === 'custom' && !customProfile) onRequestEditCustom();
    else onSelectMode(value);
  }

  function handleListKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActiveMode(current => MODES[(MODES.indexOf(current) + step + MODES.length) % MODES.length]!);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      setActiveMode(event.key === 'Home' ? MODES[0] : 'custom');
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select(activeMode);
    }
  }

  return (
    <div
      className="permission-mode-dropdown"
      ref={rootRef}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (open && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeList();
        }
      }}
    >
      <button
        className="permission-mode-trigger"
        type="button"
        ref={triggerRef}
        aria-label={`권한 모드: ${labelFor(mode)}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => { if (open) closeList(); else openList(); }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (open) listRef.current?.focus();
            else openList();
          }
        }}
      >
        <span>{labelFor(mode)}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="permission-mode-popup">
          <div
            id={listId}
            ref={listRef}
            role="listbox"
            aria-label="권한 모드"
            aria-activedescendant={`${listId}-${activeMode}`}
            tabIndex={0}
            onKeyDown={handleListKey}
          >
            {MODES.map(value => (
              <div
                className={`permission-mode-option${value === 'custom' ? ' permission-mode-option-custom' : ''}`}
                key={value}
                id={`${listId}-${value}`}
                role="option"
                aria-selected={mode === value}
                data-active={activeMode === value}
                onMouseDown={event => event.preventDefault()}
                onClick={() => select(value)}
              >
                <span>{labelFor(value)}</span>
                {value === 'custom' && customSummary && (
                  <span className="custom-permission-badge" aria-label={customSummary}>
                    {customSummary.split('개')[0]}
                  </span>
                )}
              </div>
            ))}
          </div>
          <button
            className="permission-mode-edit"
            type="button"
            aria-label={CUSTOM_EDIT_LABEL}
            onClick={event => {
              event.stopPropagation();
              closeList();
              onRequestEditCustom();
            }}
          >
            ⚙
          </button>
        </div>
      )}
    </div>
  );
}
