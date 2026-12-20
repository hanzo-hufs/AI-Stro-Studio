/**
 * TASK-203(DEC-272): 좌측 부서 사이드바(OrgSidebar) · 우측 세션 관제 인스펙터(Inspector) 접기/펼치기 순수 로직.
 * - 접힘 상태는 각각 localStorage에 보존한다(기본 펼침).
 * - 단축키: Ctrl+B = 좌측 사이드바 토글, Ctrl+Shift+B = 우측 인스펙터 토글.
 * - 입력창(INPUT·TEXTAREA·SELECT·contentEditable)에서 글자를 쓰는 중에는 단축키를 가로채지 않는다(기존 전역 단축키보다 먼저 검사).
 * DOM·IPC에 의존하지 않는다.
 */

export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'aistro:layout.sidebarCollapsed.v1';
export const INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY = 'aistro:layout.inspectorCollapsed.v1';

/** 접힌 스트립 폭(px) — DEC-272 확정값. */
export const PANEL_STRIP_WIDTH_PX = 40;

export type CollapseToggleTarget = 'sidebar' | 'inspector' | null;

export interface KeyValueStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function resolveStorage(storage?: KeyValueStorageLike | null): KeyValueStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** 저장값 해석: `'1'`/`'true'`만 접힘. 그 외·null·손상은 펼침(false). */
export function parsePanelCollapsed(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

export function serializePanelCollapsed(collapsed: boolean): string {
  return collapsed ? '1' : '0';
}

export function loadPanelCollapsed(storage: KeyValueStorageLike | null | undefined, key: string): boolean {
  const resolved = resolveStorage(storage);
  if (resolved === null) return false;
  try {
    return parsePanelCollapsed(resolved.getItem(key));
  } catch {
    return false;
  }
}

export function savePanelCollapsed(storage: KeyValueStorageLike | null | undefined, key: string, collapsed: boolean): void {
  const resolved = resolveStorage(storage);
  if (resolved === null) return;
  try {
    resolved.setItem(key, serializePanelCollapsed(collapsed));
  } catch {
    // 저장소가 막혀도 현재 화면의 접힘 상태는 유지한다.
  }
}

export interface PanelShortcutKeyEvent {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

export interface PanelShortcutContext {
  /** 키 이벤트 대상이 입력 요소(또는 contentEditable)인가. true면 단축키를 무시한다. */
  readonly targetInInput?: boolean;
  /** 모달이 열려 있는가(모달 안에서 토글하지 않는다). */
  readonly modalOpen?: boolean;
}

/**
 * 패널 접기 단축키 판별:
 * - IME 조합 중(isComposing·keyCode 229) 무시.
 * - 입력창에 글자를 쓰는 중(targetInInput) 무시 — Ctrl+B가 입력창 편집/포맷에 쓰일 수 있으므로 가로채지 않는다.
 * - 모달이 열려 있으면 무시.
 * - Ctrl+B(Shift 없음) → 'sidebar', Ctrl+Shift+B → 'inspector'. Ctrl만 허용(Alt/Meta 불가).
 */
export function matchPanelShortcut(event: PanelShortcutKeyEvent, context: PanelShortcutContext = {}): CollapseToggleTarget {
  if (event.isComposing === true || event.keyCode === 229) return null;
  if (context.targetInInput === true || context.modalOpen === true) return null;
  if (event.ctrlKey !== true || event.altKey === true || event.metaKey === true) return null;
  if (event.key.length !== 1 || event.key.toLowerCase() !== 'b') return null;
  return event.shiftKey === true ? 'inspector' : 'sidebar';
}
