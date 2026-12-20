/**
 * TASK-155(DEC-141): 단축키 안내 모달.
 * SHORTCUT_REGISTRY를 그대로 표로 보여 준다. Esc·닫기 버튼·배경 클릭으로 닫는다.
 * 색·여백은 chat-extras.css 클래스만 사용한다(인라인 style 0건 · HEX 0건).
 */

import { useEffect, useRef } from 'react';
import { SHORTCUT_REGISTRY } from '../../logic/shortcuts';

interface Props {
  readonly onClose: () => void;
}

export function ShortcutHelpModal({ onClose }: Props) {
  const panelRef = useRef<HTMLElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const opener = openerRef.current;
      if (opener?.isConnected) opener.focus();
    };
  }, [onClose]);

  return (
    <div
      className="setup-backdrop shortcut-help-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={panelRef}
        className="panel shortcut-help-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-help-title"
        tabIndex={-1}
      >
        <div className="panel-head">
          <strong id="shortcut-help-title">키보드 단축키 안내</strong>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            닫기
          </button>
        </div>
        <div className="panel-body">
          <table className="shortcut-help-table">
            <thead>
              <tr>
                <th scope="col">키</th>
                <th scope="col">기능</th>
                <th scope="col">설명</th>
              </tr>
            </thead>
            <tbody>
              {SHORTCUT_REGISTRY.map((shortcut) => (
                <tr key={shortcut.id}>
                  <td>
                    <kbd className="shortcut-key">{shortcut.keys}</kbd>
                  </td>
                  <td className="shortcut-label">{shortcut.label}</td>
                  <td className="shortcut-desc">{shortcut.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted shortcut-help-note">
            민감 승인을 허용하는 단축키는 없습니다. 승인은 화면의 버튼을 직접 눌러야 합니다.
          </p>
        </div>
      </section>
    </div>
  );
}
