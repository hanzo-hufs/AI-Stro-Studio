/**
 * TASK-155(DEC-141): 중앙 단축키 등록부와 키 이벤트 판별 순수 함수, 화면 글자 배율 상태.
 * - 렌더러 전역 단축키 1단계: Ctrl+F(기존 NativeChatView 유지) · Ctrl+L · Esc · Ctrl+, · Ctrl+=/-/0 · ?(안내 모달).
 * - 빈 입력창 ↑ 직전 사용자 메시지 복원은 Composer가 전담한다(등록부에는 안내용으로 수록).
 * - 보안 규칙: 민감 승인을 허용하는 단축키는 등록부에 존재하지 않는다(승인은 반드시 명시 클릭으로만).
 */

export type ShortcutId =
  | 'find'
  | 'find-next-prev'
  | 'focus-composer'
  | 'interrupt-send'
  | 'stop-or-close'
  | 'restore-last'
  | 'edit-queued'
  | 'open-settings'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'worktree-zoom'
  | 'toggle-help'
  | 'toggle-sidebar'
  | 'toggle-inspector';

export interface ShortcutDefinition {
  readonly id: ShortcutId;
  /** 화면에 보여 줄 키 표기. */
  readonly keys: string;
  /** 짧은 기능 이름. */
  readonly label: string;
  /** 상세 설명 한 줄. */
  readonly description: string;
  /** 'global'은 Studio 전역 리스너, 'composer'는 입력창 전용. */
  readonly scope: 'global' | 'composer';
}

export const SHORTCUT_REGISTRY: readonly ShortcutDefinition[] = [
  {
    id: 'find',
    keys: 'Ctrl+F',
    label: '세션 안 찾기',
    description: '현재 대화에서 검색 막대를 열어 바로 찾습니다.',
    scope: 'global',
  },
  {
    id: 'find-next-prev',
    keys: 'F3 / Shift+F3',
    label: '대화 검색 다음/이전',
    description: '대화 검색 막대가 열려 있을 때 다음 또는 이전 일치 위치로 이동합니다.',
    scope: 'global',
  },
  {
    id: 'focus-composer',
    keys: 'Ctrl+L',
    label: '입력창 포커스',
    description: '메시지 입력창으로 커서를 옮깁니다.',
    scope: 'global',
  },
  {
    id: 'interrupt-send',
    keys: 'Ctrl+Enter',
    label: '진행 중 바로 끼어들기',
    description: '응답 중인 대화에서 입력한 메시지를 바로 끼어들어 전송합니다.',
    scope: 'composer',
  },
  {
    id: 'stop-or-close',
    keys: 'Esc',
    label: '응답 중지 / 모달 닫기',
    description: '열린 모달을 먼저 닫고, 모달이 없으면 응답 중인 세션을 중지합니다.',
    scope: 'global',
  },
  {
    id: 'restore-last',
    keys: '↑',
    label: '직전 메시지 복원',
    description: '입력창이 비어 있을 때 ↑를 누르면 직전에 보낸 메시지를 불러옵니다.',
    scope: 'composer',
  },
  {
    id: 'edit-queued',
    keys: 'F2',
    label: '예약 칩 수정',
    description: '포커스된 예약 전송 칩의 내용을 수정 메뉴에서 바로 편집합니다.',
    scope: 'composer',
  },
  {
    id: 'open-settings',
    keys: 'Ctrl+,',
    label: '설정 열기',
    description: '전역 설정 화면을 엽니다.',
    scope: 'global',
  },
  {
    id: 'zoom-in',
    keys: 'Ctrl+=',
    label: '글자 크게',
    description: '화면 글자 배율을 한 단계 키웁니다.',
    scope: 'global',
  },
  {
    id: 'zoom-out',
    keys: 'Ctrl+-',
    label: '글자 작게',
    description: '화면 글자 배율을 한 단계 줄입니다.',
    scope: 'global',
  },
  {
    id: 'zoom-reset',
    keys: 'Ctrl+0',
    label: '글자 배율 초기화',
    description: '화면 글자 배율을 기본 100%로 되돌립니다.',
    scope: 'global',
  },
  {
    id: 'worktree-zoom',
    keys: 'Ctrl+휠',
    label: '작업 트리 확대/축소',
    description: '작업 트리 그래프에서 마우스 휠 또는 트랙패드 핀치로 배율을 조절합니다.',
    scope: 'global',
  },
  {
    id: 'toggle-help',
    keys: '?',
    label: '단축키 안내',
    description: '입력창 밖에서 ?를 누르면 이 단축키 안내를 열거나 닫습니다.',
    scope: 'global',
  },
  // TASK-207(DEC-306 후속 · DEC-272): 안내 항목만 추가. 실제 접기 동작은 logic/panel-collapse.ts가 전역 keydown에서 처리한다.
  {
    id: 'toggle-sidebar',
    keys: 'Ctrl+B',
    label: '사이드바 접기/펼치기',
    description: '좌측 부서 사이드바를 40px 아이콘 스트립으로 접거나 펼칩니다. 입력창·모달에서는 동작하지 않습니다.',
    scope: 'global',
  },
  {
    id: 'toggle-inspector',
    keys: 'Ctrl+Shift+B',
    label: '인스펙터 접기/펼치기',
    description: '우측 세션 관제 인스펙터를 40px 아이콘 스트립으로 접거나 펼칩니다. 입력창·모달에서는 동작하지 않습니다.',
    scope: 'global',
  },
];

export type GlobalShortcutAction =
  | 'find'
  | 'focus-composer'
  | 'close-modal'
  | 'stop-response'
  | 'open-settings'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'toggle-help';

export interface ShortcutKeyEvent {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

export interface ShortcutContext {
  /** 키 이벤트의 대상이 입력창/편집 가능 요소인가. */
  readonly targetInInput?: boolean;
  /** 모달(단축키 안내 등)이 열려 있는가. */
  readonly modalOpen?: boolean;
}

const IME_PROCESS_KEYCODE = 229;

/**
 * 전역 keydown 이벤트를 단축키 동작으로 판별한다.
 * - IME 조합 중(isComposing / keyCode 229)은 아무것도 하지 않는다.
 * - Ctrl 조합은 Alt/Meta가 함께 눌리지 않았을 때만 인정한다.
 * - '?'는 입력창 포커스 중이면 무시한다(문장부호 입력 보호).
 * - 승인 허용 동작은 반환하지 않는다.
 */
export function matchGlobalShortcut(event: ShortcutKeyEvent, context: ShortcutContext = {}): GlobalShortcutAction | null {
  if (event.isComposing === true || event.keyCode === IME_PROCESS_KEYCODE) return null;
  const ctrlOnly = event.ctrlKey === true && event.altKey !== true && event.metaKey !== true;
  if (ctrlOnly) {
    const lower = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (lower === 'f') return 'find';
    if (lower === 'l') return 'focus-composer';
    if (lower === ',') return 'open-settings';
    if (lower === '=' || lower === '+') return 'zoom-in';
    if (lower === '-' || lower === '_') return 'zoom-out';
    if (lower === '0') return 'zoom-reset';
    return null;
  }
  if (event.altKey === true || event.metaKey === true) return null;
  if (event.key === 'Escape') return context.modalOpen === true ? 'close-modal' : 'stop-response';
  if (event.key === '?') {
    if (context.targetInInput === true) return null;
    return 'toggle-help';
  }
  return null;
}

/** 키 이벤트 대상이 글자를 입력하는 요소인지 판별한다(입력창에서 '?' 오발동 방지). */
export function isEditableElement(target: unknown): boolean {
  if (target === null || typeof target !== 'object') return false;
  const el = target as { readonly tagName?: unknown; readonly isContentEditable?: unknown };
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return el.isContentEditable === true;
}

/** 글자 배율 단계(%). 기본 100. */
export const ZOOM_LEVELS = [90, 100, 110, 120] as const;
export type ZoomLevel = (typeof ZOOM_LEVELS)[number];
export const DEFAULT_ZOOM: ZoomLevel = 100;
export const ZOOM_STORAGE_KEY = 'ai-stro.ui-zoom.v1';

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function resolveStorage(storage?: KeyValueStorage | null): KeyValueStorage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** 저장 문자열을 배율 단계로 해석한다. 목록에 없는 값/손상 값은 기본 100. */
export function parseZoomLevel(raw: string | null | undefined): ZoomLevel {
  if (raw === null || raw === undefined) return DEFAULT_ZOOM;
  const trimmed = raw.trim();
  if (trimmed === '') return DEFAULT_ZOOM;
  const value = Number(trimmed);
  return (ZOOM_LEVELS as readonly number[]).includes(value) ? (value as ZoomLevel) : DEFAULT_ZOOM;
}

/** 현재 배율에서 한 단계 올리거나(+1) 내린다(-1). 양 끝 경계에서는 그대로 유지한다. */
export function nextZoomLevel(current: ZoomLevel, direction: 1 | -1): ZoomLevel {
  const index = ZOOM_LEVELS.indexOf(current);
  const bounded = index < 0 ? ZOOM_LEVELS.indexOf(DEFAULT_ZOOM) : index;
  const nextIndex = Math.min(ZOOM_LEVELS.length - 1, Math.max(0, bounded + direction));
  return ZOOM_LEVELS[nextIndex] ?? DEFAULT_ZOOM;
}

/** 배율을 적용할 CSS 클래스 이름(인라인 style 0건 규칙). */
export function zoomClass(level: ZoomLevel): string {
  return `ui-zoom-${level}`;
}

export function loadZoomLevel(storage?: KeyValueStorage | null): ZoomLevel {
  const resolved = resolveStorage(storage);
  if (resolved === null) return DEFAULT_ZOOM;
  try {
    return parseZoomLevel(resolved.getItem(ZOOM_STORAGE_KEY));
  } catch {
    return DEFAULT_ZOOM;
  }
}

export function saveZoomLevel(level: ZoomLevel, storage?: KeyValueStorage | null): void {
  const resolved = resolveStorage(storage);
  if (resolved === null) return;
  try {
    resolved.setItem(ZOOM_STORAGE_KEY, String(level));
  } catch {
    // 저장소가 막혀도 현재 화면 배율은 유지한다.
  }
}
