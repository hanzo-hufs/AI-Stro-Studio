/**
 * TASK-745 (`DEC-689`): 프로젝트별 AI 사용량(잔여 한도) 표시 범위 설정 저장소 및 동기화 훅.
 * - `'project-only'` (기본값): 현재 프로젝트 `roles`에 배정된 AI만 표시 (`사용 중인 AI만 사용량 보기`)
 * - `'all-linked'`: 연동된 전체 AI 표시 (`연동해 놓은 AI 한도 전부 보기`)
 * - `localStorage` 안전 읽기/쓰기 + 인메모리/CustomEvent/storage 이벤트로 `OrgSidebar` ↔ `SettingsView` 즉시 양방향 동기화.
 */

import { useCallback, useEffect, useState } from 'react';
import type { ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { AI_KEYS, cliToAi, type AiKey } from './wizard';

export type QuotaDisplayMode = 'project-only' | 'all-linked';

export const DEFAULT_QUOTA_DISPLAY_MODE: QuotaDisplayMode = 'project-only';
export const QUOTA_DISPLAY_PREF_STORAGE_KEY = 'aistro:quota-display-mode:v1';
export const QUOTA_DISPLAY_PREF_EVENT = 'aistro:quota-display-mode-changed';
const MAX_STORED_PROJECTS = 200;

export interface QuotaDisplayModeOption {
  readonly id: QuotaDisplayMode;
  readonly label: string;
  readonly shortLabel: string;
  readonly hint: string;
}

export const QUOTA_DISPLAY_MODE_OPTIONS: readonly QuotaDisplayModeOption[] = [
  {
    id: 'project-only',
    label: '사용 중인 AI만 사용량 보기',
    shortLabel: '사용 중',
    hint: '현재 프로젝트 조직도(Head/Body)에 배정된 AI의 잔여 한도만 표시합니다.',
  },
  {
    id: 'all-linked',
    label: '연동해 놓은 AI 한도 전부 보기',
    shortLabel: '전체',
    hint: '프로젝트 배정 여부와 관계없이 연동된 전체 AI의 잔여 한도를 표시합니다.',
  },
];

export interface QuotaDisplayStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const listeners = new Set<() => void>();
let fallbackMemoryMap: Record<string, QuotaDisplayMode> = {};

export function isQuotaDisplayMode(value: unknown): value is QuotaDisplayMode {
  return value === 'project-only' || value === 'all-linked';
}

function defaultStorage(): QuotaDisplayStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // 저장소 접근 불가 환경(SSR·보안 정책)에서는 메모리 폴백을 사용한다.
  }
  return null;
}

/** 저장된 프로젝트별 표시 모드 맵을 안전하게 파싱한다(손상/비유효 항목 필터링 + 상한 제한). */
export function loadQuotaDisplayMap(storage: QuotaDisplayStorageLike | null = defaultStorage()): Record<string, QuotaDisplayMode> {
  if (!storage) return { ...fallbackMemoryMap };
  let raw: string | null;
  try {
    raw = storage.getItem(QUOTA_DISPLAY_PREF_STORAGE_KEY);
  } catch {
    return { ...fallbackMemoryMap };
  }
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, QuotaDisplayMode> = {};
    const entries = Object.entries(parsed as Record<string, unknown>);
    const sliced = entries.slice(-MAX_STORED_PROJECTS);
    for (const [key, value] of sliced) {
      if (typeof key === 'string' && key.trim() !== '' && isQuotaDisplayMode(value)) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveQuotaDisplayMap(map: Record<string, QuotaDisplayMode>, storage: QuotaDisplayStorageLike | null): void {
  const entries = Object.entries(map).slice(-MAX_STORED_PROJECTS);
  const bounded: Record<string, QuotaDisplayMode> = Object.fromEntries(entries);
  fallbackMemoryMap = bounded;
  if (!storage) return;
  try {
    storage.setItem(QUOTA_DISPLAY_PREF_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // 저장소 용량 초과·차단 시에도 인메모리 상태는 유지한다.
  }
}

function notifyListeners(projectId: string, mode: QuotaDisplayMode): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // 개별 구독자 예외가 다른 구독자 전파를 막지 않게 보호한다.
    }
  }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(QUOTA_DISPLAY_PREF_EVENT, { detail: { projectId, mode } }));
    }
  } catch {
    // 커스텀 이벤트 미지원 환경은 인메모리 리스너로 이미 동기화됐다.
  }
}

/** 특정 프로젝트의 AI 사용량 표시 모드를 반환한다(미설정 시 `'project-only'` 기본값). */
export function getProjectQuotaDisplayMode(
  projectId: string | null | undefined,
  storage: QuotaDisplayStorageLike | null = defaultStorage(),
): QuotaDisplayMode {
  if (!projectId) return DEFAULT_QUOTA_DISPLAY_MODE;
  const map = loadQuotaDisplayMap(storage);
  return map[projectId] ?? DEFAULT_QUOTA_DISPLAY_MODE;
}

/** 특정 프로젝트의 AI 사용량 표시 모드를 저장하고 구독자에게 즉시 전파한다. */
export function setProjectQuotaDisplayMode(
  projectId: string,
  mode: QuotaDisplayMode,
  storage: QuotaDisplayStorageLike | null = defaultStorage(),
): QuotaDisplayMode {
  if (!projectId || !isQuotaDisplayMode(mode)) return DEFAULT_QUOTA_DISPLAY_MODE;
  const map = loadQuotaDisplayMap(storage);
  // LRU 갱신: 기존 키를 지우고 끝에 다시 넣어 최근 변경 프로젝트를 유지한다.
  delete map[projectId];
  map[projectId] = mode;
  saveQuotaDisplayMap(map, storage);
  notifyListeners(projectId, mode);
  return mode;
}

/** 특정 프로젝트의 표시 모드를 `'project-only'` ↔ `'all-linked'`로 토글한다. */
export function toggleProjectQuotaDisplayMode(
  projectId: string,
  storage: QuotaDisplayStorageLike | null = defaultStorage(),
): QuotaDisplayMode {
  const current = getProjectQuotaDisplayMode(projectId, storage);
  const next: QuotaDisplayMode = current === 'project-only' ? 'all-linked' : 'project-only';
  return setProjectQuotaDisplayMode(projectId, next, storage);
}

/** 표시 모드 변경 이벤트를 구독한다(`OrgSidebar` ↔ `SettingsView` 양방향 동기화). */
export function subscribeQuotaDisplayPref(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === QUOTA_DISPLAY_PREF_STORAGE_KEY) listener();
  };
  const onCustom = () => listener();
  const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindow) {
    window.addEventListener('storage', onStorage);
    window.addEventListener(QUOTA_DISPLAY_PREF_EVENT, onCustom);
  }
  return () => {
    listeners.delete(listener);
    if (hasWindow && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(QUOTA_DISPLAY_PREF_EVENT, onCustom);
    }
  };
}

/** 현재 프로젝트 `roles`와 표시 모드에 따라 사이드바에 노출할 AI 키 목록을 계산한다. */
export function resolveVisibleQuotaAis(
  roles: readonly Pick<ProjectRoleSpec, 'cli'>[] | undefined,
  mode: QuotaDisplayMode,
  allKeys: readonly AiKey[] = AI_KEYS,
): readonly AiKey[] {
  if (mode === 'all-linked') return allKeys;
  if (!Array.isArray(roles) || roles.length === 0) return [];
  const assigned = new Set<AiKey>(roles.map((role) => cliToAi(role.cli)));
  return allKeys.filter((ai) => assigned.has(ai));
}

/** React 훅: 프로젝트별 AI 사용량 표시 모드를 구독하고 즉시 변경/토글 함수를 제공한다. */
export function useProjectQuotaDisplayMode(projectId: string | null | undefined): readonly [
  QuotaDisplayMode,
  (mode: QuotaDisplayMode) => void,
  () => void,
] {
  const [mode, setModeState] = useState<QuotaDisplayMode>(() => getProjectQuotaDisplayMode(projectId));

  useEffect(() => {
    setModeState(getProjectQuotaDisplayMode(projectId));
    return subscribeQuotaDisplayPref(() => {
      setModeState(getProjectQuotaDisplayMode(projectId));
    });
  }, [projectId]);

  const setMode = useCallback(
    (next: QuotaDisplayMode) => {
      if (!projectId) return;
      setModeState(setProjectQuotaDisplayMode(projectId, next));
    },
    [projectId],
  );

  const toggleMode = useCallback(() => {
    if (!projectId) return;
    setModeState(toggleProjectQuotaDisplayMode(projectId));
  }, [projectId]);

  return [mode, setMode, toggleMode] as const;
}

/** 테스트 격리용 인메모리 상태 초기화 헬퍼. */
export function resetQuotaDisplayPrefForTest(): void {
  fallbackMemoryMap = {};
}
