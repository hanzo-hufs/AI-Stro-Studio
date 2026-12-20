import { useEffect, useRef } from 'react';

export interface ContextMenuAction {
  readonly id: string;
  readonly label: string;
  readonly disabledReason?: string;
  readonly danger?: boolean;
  readonly onSelect: () => void;
}

interface Props {
  readonly x: number;
  readonly y: number;
  readonly label: string;
  readonly actions: readonly ContextMenuAction[];
  readonly onClose: () => void;
}

export function ContextMenu({ x, y, label, actions, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const margin = 8;
    const rect = menu.getBoundingClientRect();
    const left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin));
    const top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin));
    menu.style.setProperty('--context-menu-x', `${left}px`);
    menu.style.setProperty('--context-menu-y', `${top}px`);
    menu.focus();
  }, [x, y]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  return (
    <div ref={menuRef} className="role-context-menu" role="menu" aria-label={label} tabIndex={-1}>
      {actions.map((action) => {
        const disabled = action.disabledReason !== undefined;
        return (
          <button
            key={action.id}
            type="button"
            className={`role-context-menu-item${action.danger ? ' danger' : ''}`}
            role="menuitem"
            aria-disabled={disabled}
            title={action.disabledReason}
            onClick={() => {
              if (disabled) return;
              action.onSelect();
              onClose();
            }}
          >
            <span>{action.label}</span>
            {action.disabledReason && <span className="role-context-menu-reason">{action.disabledReason}</span>}
          </button>
        );
      })}
    </div>
  );
}
