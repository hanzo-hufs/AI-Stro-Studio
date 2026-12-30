/**
 * Zone 1 · 프로젝트 레일: 프로젝트 전환 + "+" 새 프로젝트(5단계 마법사) + 우클릭 관리 메뉴 + 하단 ⚙ 전역 설정.
 * 메뉴 위치는 CSS(.proj-wrap 기준 절대 위치)로 잡는다 — 인라인 style 금지(DEC-33).
 */

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { ProjectSummary } from '../../../../contracts/ipc-channels';
import { railBadges, type BgStatusMap } from '../../logic/bg-status';
import { t, type AppLanguage } from '../../logic/i18n';
import { moveProjectIdByDelta, reorderProjectIds } from '../../logic/project-order';
import type { ProjectManageTabId } from '../../logic/project-manage';
import '../../styles/v244-pc-connect.css';

/** DEC-577: 집 PC 원격 호스트에 있는 프로젝트(노트북 클라이언트의 레일 표시용). */
export interface RemoteRailProject {
  readonly id: string;
  readonly name: string;
  readonly initials: string;
  readonly hostName?: string;
  readonly active?: boolean;
}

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
  readonly onReorderProjects?: (orderedIds: readonly string[]) => void;
  /** 집 PC 원격 프로젝트. 없거나 비어 있으면 원격 구역을 그리지 않는다. */
  readonly remoteProjects?: readonly RemoteRailProject[];
  readonly onSelectRemoteProject?: (id: string) => void;
  /** TASK-680(DEC-656): 하단 `PC` 버튼(로컬 ↔ 원격 화면 전환). 연결이 성립됐거나 원격 화면에 있을 때만 true. */
  readonly showRemoteModeToggle?: boolean;
  readonly workspaceMode?: 'local' | 'remote';
  readonly onToggleWorkspaceMode?: () => void;
  readonly remoteConnected?: boolean;
}

export function ProjectRail({ projects, activeId, pendingCount, settingsActive = false, bgStatusMap = {}, lang = 'ko', onSelect, onCreate, onManage, onSettings, remoteProjects = [], onSelectRemoteProject, onReorderProjects, showRemoteModeToggle = false, workspaceMode = 'local', onToggleWorkspaceMode, remoteConnected = false }: Props) {
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null);
  const reorder = projects.length > 1 ? onReorderProjects : undefined;
  const projectIds = projects.map((project) => project.id);
  const remoteMode = workspaceMode === 'remote';
  const toggleLabel = remoteMode ? '로컬 모드로 전환' : '원격 모드로 전환';

  const clearDrag = () => {
    setDraggingId(null);
    setDropTarget(null);
  };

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
    if (reorder && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const ordered = moveProjectIdByDelta(projectIds, id, e.key === 'ArrowUp' ? -1 : 1);
      if (ordered !== projectIds) reorder(ordered);
      return;
    }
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
              className={`proj-btn${active ? ' active' : ''}${draggingId === p.id ? ' is-dragging' : ''}${dropTarget?.id === p.id ? ` is-drag-over-${dropTarget.position}` : ''}`}
              title={`${p.name} · ${p.dirPath} (우클릭: 관리)`}
              aria-current={active ? 'page' : undefined}
              aria-haspopup="menu"
              onClick={() => onSelect(p.id)}
              onContextMenu={(e) => openMenu(e, p.id)}
              onKeyDown={(e) => onBtnKey(e, p.id)}
              draggable={reorder ? true : undefined}
              aria-keyshortcuts={reorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
              onDragStart={reorder && ((e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', p.id);
                setDraggingId(p.id);
                setMenuFor(null);
              })}
              onDragOver={reorder && ((e) => {
                if (draggingId === null || draggingId === p.id) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const bounds = e.currentTarget.getBoundingClientRect();
                const position = e.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
                setDropTarget({ id: p.id, position });
              })}
              onDragLeave={reorder && ((e) => {
                if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
                setDropTarget((target) => target?.id === p.id ? null : target);
              })}
              onDrop={reorder && ((e) => {
                if (draggingId === null || draggingId === p.id) return;
                e.preventDefault();
                const bounds = e.currentTarget.getBoundingClientRect();
                const position = e.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
                reorder(reorderProjectIds(projectIds, draggingId, p.id, position));
                clearDrag();
              })}
              onDragEnd={reorder && clearDrag}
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
      {remoteProjects.length > 0 && (
        <div className="v201-rail-remote" role="group" aria-label="집 PC 원격 프로젝트">
          <div className="rail-sep" />
          <span className="v201-rail-remote-badge" title="집 PC에서 실행 중인 프로젝트입니다">🖥️ 원격</span>
          {remoteProjects.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`proj-btn v201-rail-remote-btn${p.active ? ' active' : ''}`}
              title={`${p.name} · ${p.hostName ?? '집 PC'} (원격)`}
              aria-label={`원격 프로젝트 ${p.name}`}
              aria-current={p.active ? 'page' : undefined}
              disabled={onSelectRemoteProject === undefined}
              onClick={() => onSelectRemoteProject?.(p.id)}
            >
              {p.initials.slice(0, 3)}
            </button>
          ))}
        </div>
      )}
      <div className="rail-sep" />
      <button type="button" className="proj-btn proj-add" title={t(lang, 'rail.newProject')} aria-label={t(lang, 'rail.newProject')} onClick={onCreate}>
        +
      </button>
      <div className="rail-spacer" />
      {showRemoteModeToggle && (
        <button
          type="button"
          className={`proj-btn proj-remote-pc${remoteMode ? ' active' : ''}${remoteConnected ? ' is-connected' : ''}`}
          title={toggleLabel}
          aria-label={toggleLabel}
          aria-pressed={remoteMode}
          onClick={() => onToggleWorkspaceMode?.()}
        >
          PC
          {!remoteMode && remoteConnected && (
            <span className="proj-remote-pc-dot" aria-label="원격 PC 연결됨" />
          )}
        </button>
      )}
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
