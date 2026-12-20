/**
 * Zone 1 · 프로젝트 레일: 프로젝트 전환 + "+" 새 프로젝트(5단계 마법사) + 우클릭 관리 메뉴 + 하단 ⚙ 전역 설정.
 * 메뉴 위치는 CSS(.proj-wrap 기준 절대 위치)로 잡는다 — 인라인 style 금지(DEC-33).
 */

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { ProjectSummary } from '../../../../contracts/ipc-channels';
import { railBadges, type BgStatusMap } from '../../logic/bg-status';
import { t, type AppLanguage } from '../../logic/i18n';
import type { ProjectManageTabId } from '../../logic/project-manage';

interface Props {
  readonly projects: readonly ProjectSummary[];
  readonly activeId: string | null;
  readonly pendingCount: number;
  readonly settingsActive?: boolean;
  /** 프로젝트별 백그라운드 가동·승인 대기(DEC-48 B-2). */
  readonly bgStatusMap?: BgStatusMap;
  readonly lang?: AppLanguage;
  readonly onSelect: (id: string) => void;
  readonly onCreate: () => void;
  readonly onManage: (id: string, tab: ProjectManageTabId) => void;
  readonly onSettings: () => void;
}

export function ProjectRail({ projects, activeId, pendingCount, settingsActive = false, bgStatusMap = {}, lang = 'ko', onSelect, onCreate, onManage, onSettings }: Props) {
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (menuFor === null) return;
    menuRef.current?.querySelector('button')?.focus();
    const close = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      setMenuFor(null);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menuFor]);

  const openMenu = (e: MouseEvent, id: string) => {
    e.preventDefault();
    setMenuFor(id);
  };

  const onBtnKey = (e: KeyboardEvent, id: string) => {
    // 키보드 사용자: Shift+F10 / 컨텍스트 메뉴 키로 관리 메뉴를 연다.
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      setMenuFor(id);
    }
  };

  const choose = (id: string, tab: ProjectManageTabId) => {
    setMenuFor(null);
    onManage(id, tab);
  };

  return (
    <nav className="proj-rail" aria-label={t(lang, 'rail.aria')}>
      {projects.map((p) => {
        const active = p.id === activeId;
        const { approval, busy } = railBadges(bgStatusMap[p.id], active, pendingCount);
        const busyText = `백그라운드 ${busy}명 작업 중 · 전환해도 유지됨`;
        return (
          <div className="proj-wrap" key={p.id}>
            <button
              type="button"
              className={`proj-btn${active ? ' active' : ''}`}
              title={`${p.name} · ${p.dirPath} (우클릭: 관리)`}
              aria-current={active ? 'page' : undefined}
              aria-haspopup="menu"
              onClick={() => onSelect(p.id)}
              onContextMenu={(e) => openMenu(e, p.id)}
              onKeyDown={(e) => onBtnKey(e, p.id)}
            >
              {p.initials.slice(0, 3)}
              {active && pendingCount > 0 && (
                <span className="proj-dot" aria-label={`컨펌 대기 ${pendingCount}건`}>
                  {pendingCount}
                </span>
              )}
              {approval > 0 && (
                <span className="proj-badge proj-badge-approval" title={`승인 요청 ${approval}건 대기 중`} aria-label={`승인 요청 ${approval}건 대기 중`}>
                  !{approval}
                </span>
              )}
              {busy > 0 && (
                <span className="proj-badge proj-badge-busy" title={busyText} aria-label={busyText}>
                  ●{busy}
                </span>
              )}
            </button>
            {menuFor === p.id && (
              <div
                className="ctx-menu"
                role="menu"
                aria-label={`${p.name} 관리`}
                ref={menuRef}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setMenuFor(null);
                }}
              >
                <button type="button" role="menuitem" onClick={() => choose(p.id, 'overview')}>
                  {t(lang, 'rail.manage')}
                </button>
                <button type="button" role="menuitem" className="danger" onClick={() => choose(p.id, 'danger')}>
                  {t(lang, 'rail.delete')}
                </button>
              </div>
            )}
          </div>
        );
      })}
      <div className="rail-sep" />
      <button type="button" className="proj-btn proj-add" title={t(lang, 'rail.newProject')} aria-label={t(lang, 'rail.newProject')} onClick={onCreate}>
        +
      </button>
      <div className="rail-spacer" />
      <button
        type="button"
        className={`proj-btn proj-gear${settingsActive ? ' active' : ''}`}
        title={t(lang, 'rail.globalSettings')}
        aria-label={t(lang, 'rail.globalSettings')}
        aria-current={settingsActive ? 'page' : undefined}
        onClick={onSettings}
      >
        ⚙
      </button>
    </nav>
  );
}
