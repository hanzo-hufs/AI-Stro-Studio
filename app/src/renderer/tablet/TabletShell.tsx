import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type FormEvent, type ReactNode, type UIEvent } from 'react';
import type { ApprovalDecision } from '../../../contracts/protocol-engine';
import type {
  AiStroIpcBridge,
  AwayModeSettings,
  ClassifiedDynamicModel,
  DesignLexiconPackId,
  DynamicModelCatalogPayload,
  PreviewEntry,
  PreviewOfficeDocxBlock,
  PreviewOfficeXlsxSheet,
  ProjectRoleSpec,
  ProjectSummary,
  QueueItem,
  RemoteQueuedChatItem,
  RoleFailoverStatePayload,
} from '../../../contracts/ipc-channels';
import type { CliId } from '../../../contracts/cli-adapter';
import type { SessionState } from '../../../contracts/hub-events';
import { PixelBot } from '../components/office/PixelBot';
import { MarkdownView } from '../components/common/MarkdownView';
import { stripInjectedPluginContext, stripInternalBackendMarkers } from '../logic/backend-markers';
import { shouldFoldAppTurn, summarizeAppTurn, summarizeHandover } from '../logic/chat-stream';
import { parseUserChoice, resolveChoiceSendValue } from '../logic/user-choice';
import { parsePreviewLinks, type PreviewLink } from '../logic/preview-links';
import {
  collectPreviewFormatOptions, filterPreviewsByFormat, resolveActivePreviewFormat, type PreviewFormatFilterValue,
} from '../logic/preview-filter';
import { formatDisambiguatedPreviewLabels, isAllowedPreviewImageMime } from './tablet-preview';
import { MOBILE_IMAGE_MAX_COUNT } from '../mobile/mobile-image-upload';
import { extractResearchCitations, resolveTurnCitationsCollapsed } from '../logic/deep-research-viewer';
import { formatLibraryCount, sliceRemoteLibraryEntries } from '../logic/library';
import { DeepResearchReportCard } from '../components/session/DeepResearchReportCard';
import { DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS, DEFAULT_GLOBAL_SETTINGS } from '../logic/settings';
import { useDesignLexicon } from '../components/design-lexicon/useDesignLexicon';
import { DesignLexiconChipBar } from '../components/design-lexicon/DesignLexiconChipBar';
import { DesignLexiconPopover } from '../components/design-lexicon/DesignLexiconPopover';
import {
  IDEA_MEMO_MAX_TEXT, IDEA_MEMO_STORAGE_KEY, addIdeaMemo, deleteIdeaMemo, editIdeaMemo, ideaMemoSummary, loadIdeaMemoStore,
  markIdeaMemoSent, memosForProject, serializeIdeaMemoStore, toggleIdeaMemo, updateProjectMemos, type IdeaMemoStore,
} from '../logic/idea-memo';
import type { QuotaSnapshots } from '../logic/quota';
import { balanceWindowBars, elapsedSince } from '../logic/quota-popover';
import { deepseekBudgetPct, deepseekLine, resolveGlobalPlans } from '../logic/quota';
import {
  AWAY_TIMER_PRESETS, applyAwayPreset, awayPresetOf, formatAwayStatusText, resolveAwayMode, toggleAwayMode, type AwayTimerPresetId,
} from '../logic/away';
import { isActingStatus } from '../logic/failover';
import { IconBoard, IconGear, IconMonitor, IconSession, IconShield } from '../components/common/Icons';
import { pctClass } from '../logic/gauge';
import { AI_KEYS, PLAN_CATALOG, activeAis, aiToCli, cliToAi, effortsFor } from '../logic/wizard';
import { filterDynamicModelsForCli, formatRendererModelDisplayName, splitModelEffortSuffix } from '../logic/dynamic-models';
import type { CliQuotaPayload } from '../../../contracts/ipc-channels';
import type { ConfirmBoardItem } from '../logic/office-confirm-board';
import {
  chatGestureProps, createChatFollowController, extractInlineThinkingBlocks, MobileQueuedMessageList,
  type ChatFollowController, type MobileDeptChatMessage,
} from '../components/mobile/MobileDeptChatSheet';
import type { MobileOfficeDesk } from '../components/mobile/MobileOfficeView';
import type { MobileApprovalEntry } from '../mobile/mobile-entry';
import {
  normalizePushCategoryPreferences,
  readPushCategoryPreferences,
  writePushCategoryPreferences,
  type PushCategoryId,
  type PushCategoryPreferences,
} from '../mobile/push-notifications';
import {
  readKeepAliveEnabled,
  startKeepAlive,
  stopKeepAlive,
  writeKeepAliveEnabled,
} from '../remote/background-keepalive';
import type { StudioSession } from '../data/useStudio';
import type { RemoteConnectionState } from '../remote/remote-bridge';
import { resolveRemotePcStatus } from '../components/remote/RemoteStatusBanner';
import { popNavHistory, pushNavHistory, registerAndroidBackHandler } from '../remote/android-back';
import { formatPcChatTime } from '../remote/pc-clock';

const OfficeView = lazy(() => import('../components/office/OfficeView').then((mod) => ({ default: mod.OfficeView })));
const WorkTreeView = lazy(() => import('../components/worktree/WorkTreeView').then((mod) => ({ default: mod.WorkTreeView })));

/** 리치 프리뷰 페이로드 — 단순 텍스트보다 구조화된 데이터가 있을 때 사용. */
export type TabletPreviewPayload =
  | { readonly kind: 'markdown'; readonly content: string }
  | { readonly kind: 'code'; readonly content: string; readonly path: string }
  | { readonly kind: 'image'; readonly mimeType: string; readonly dataUrl: string }
  | { readonly kind: 'docx'; readonly blocks: readonly PreviewOfficeDocxBlock[] }
  | { readonly kind: 'xlsx'; readonly sheets: readonly PreviewOfficeXlsxSheet[] }
  | { readonly kind: 'html'; readonly title: string; readonly srcDoc?: string; readonly url?: string }
  | { readonly kind: 'pdf'; readonly title: string; readonly blobUrl: string }
  | { readonly kind: 'audio'; readonly title: string; readonly blobUrl: string }
  | { readonly kind: 'unsupported'; readonly message: string }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string };

const views = {
  office: '🏢 2D 오피스',
  chat: '💬 Head 지휘 채팅',
  confirm: '✅ 통합 컨펌함',
  tree: '🌳 작업 트리',
  library: '📚 라이브러리',
  settings: '⚙ 설정',
} as const;
/** 상단 `관제 뷰` 목차(`chat`은 부서 버튼으로 진입). */
const controlViewIds = ['office', 'tree'] as const;
/** 좌측 `운영 관리` 목차(PC OrgSidebar 동일). */
const opsViewIds = ['confirm', 'library', 'settings'] as const;
/** 새 메시지 자동 스크롤 설정 저장 키. */
export const AUTO_SCROLL_KEY = 'aistro:tablet-autoscroll';
export const TABLET_APP_VERSION = 'v1.1.0';
/** 좌측 `운영 · 관리` 버튼 문구(아이콘은 SVG로 따로 그린다). */
const opsLabels = { confirm: '통합 컨펌함', library: '라이브러리', settings: '설정' } as const;
const docks = { chat: '💬 채팅', inspector: '세션 관제' } as const;
/** 좌측 사이드바 40px 스트립 접힘 · AI 잔여 한도 접힘 저장 키. */
export const SIDEBAR_COLLAPSED_KEY = 'aistro:tablet-sidebar-collapsed';
export const QUOTA_COLLAPSED_KEY = 'aistro:tablet-quota-collapsed';
/** 우측 `세션 관제` 패널 기본·최소·최대 너비(px) 및 저장 키. */
export const TABLET_DOCK_WIDTH_KEY = 'aistro:tablet-dock-width';
export const TABLET_DOCK_DEFAULT_WIDTH = 248;
export const TABLET_DOCK_MIN_WIDTH = 196;
export const TABLET_DOCK_MAX_WIDTH = 540;

export function clampTabletDockWidth(raw: number, viewportWidth?: number): number {
  if (!Number.isFinite(raw)) return TABLET_DOCK_DEFAULT_WIDTH;
  const maxByViewport = typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
    ? Math.max(TABLET_DOCK_MIN_WIDTH, Math.min(TABLET_DOCK_MAX_WIDTH, Math.floor(viewportWidth * 0.52)))
    : TABLET_DOCK_MAX_WIDTH;
  return Math.round(Math.max(TABLET_DOCK_MIN_WIDTH, Math.min(maxByViewport, raw)));
}

function readStoredDockWidth(): number {
  if (typeof window === 'undefined') return TABLET_DOCK_DEFAULT_WIDTH;
  try {
    const raw = localStorage.getItem(TABLET_DOCK_WIDTH_KEY);
    if (raw === null) return TABLET_DOCK_DEFAULT_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampTabletDockWidth(parsed, window.innerWidth) : TABLET_DOCK_DEFAULT_WIDTH;
  } catch {
    return TABLET_DOCK_DEFAULT_WIDTH;
  }
}

function writeStoredDockWidth(width: number | null): void {
  try {
    if (width === null) localStorage.removeItem(TABLET_DOCK_WIDTH_KEY);
    else localStorage.setItem(TABLET_DOCK_WIDTH_KEY, String(width));
  } catch { /* 저장 불가 환경 무시 */ }
}

function readStoredFlag(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : raw === '1';
  } catch {
    return fallback;
  }
}

function writeStoredFlag(key: string, value: boolean): void {
  try { localStorage.setItem(key, value ? '1' : '0'); } catch { /* 저장 불가 환경 무시 */ }
}

export type TabletTheme = 'nocturne' | 'paper';
export type View = keyof typeof views;
export type Dock = keyof typeof docks;

/** 프리뷰 집중 진입 직전의 화면 배치 스냅샷. */
export interface PreviewFocusSnapshot {
  readonly view: View;
  readonly dock: Dock;
  readonly dockOpen: boolean | null;
}

/** 프리뷰 닫기 시 복구할 배치. 우측 `chat` 탭은 집중 모드 전용이라 `inspector`로 보정한다. */
export function restorePreviewFocusLayout(snapshot: PreviewFocusSnapshot): PreviewFocusSnapshot {
  return { view: snapshot.view, dock: snapshot.dock === 'chat' ? 'inspector' : snapshot.dock, dockOpen: snapshot.dockOpen };
}

/** 본문 없는 연속 단독 도구 항목을 하나로 묶는다(PC 접힘 카드와 동일). */
function mergeToolOnlyMessages(list: readonly MobileDeptChatMessage[]): readonly MobileDeptChatMessage[] {
  const out: MobileDeptChatMessage[] = [];
  const isToolOnly = (m: MobileDeptChatMessage) =>
    m.role === 'assistant' && !(m.rawText ?? m.text).trim() && !m.thinkingText?.trim() && (m.foldedSteps?.length ?? 0) > 0;
  for (const m of list) {
    const prev = out[out.length - 1];
    if (prev && isToolOnly(prev) && isToolOnly(m)) {
      out[out.length - 1] = { ...prev, foldedSteps: [...(prev.foldedSteps ?? []), ...(m.foldedSteps ?? [])], ...(m.ts ? { ts: m.ts } : {}) };
    } else {
      out.push(m);
    }
  }
  return out;
}

const EFFORT_SUFFIX_RE = /-(minimal|none|low|medium|high|xhigh|max)$/i;
const EFFORT_ORDER: readonly string[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export interface TabletModelOption {
  readonly id: string;
  readonly label: string;
}

export interface TabletModelCatalogSplit {
  readonly models: readonly TabletModelOption[];
  readonly efforts: readonly string[];
}

/**
 * 태블릿 모델 선택 UI용으로 카탈로그 항목에서 추론 수준 접미사를 분리해
 * 기본 모델 목록(중복 제거)과 표준 순서의 추론 수준 목록으로 나눈다.
 */
export function splitTabletModelCatalog(
  cli: CliId,
  cliModels: readonly ClassifiedDynamicModel[],
): TabletModelCatalogSplit {
  const seenModels = new Set<string>();
  const models: TabletModelOption[] = [];
  const effortSet = new Set<string>();

  for (const effort of effortsFor(cliToAi(cli))) {
    const normalized = effort.trim().toLowerCase();
    if (normalized) effortSet.add(normalized);
  }

  const allowedIds = cli === 'grok'
    ? new Set(filterDynamicModelsForCli('grok', cliModels.map((e) => e.id)))
    : cli === 'agy'
      ? new Set(filterDynamicModelsForCli('agy', cliModels.map((e) => e.id)).map((id) => id.toLowerCase()))
      : null;
  for (const entry of cliModels) {
    const rawId = entry.id.trim();
    if (!rawId) continue;
    if (cli === 'grok' && allowedIds !== null && !allowedIds.has(rawId)) continue;
    const agySplit = cli === 'agy' ? splitModelEffortSuffix(rawId) : null;
    const match = agySplit ? null : EFFORT_SUFFIX_RE.exec(rawId);
    const baseId = agySplit ? agySplit.model : (match ? rawId.slice(0, match.index).trim() : rawId);
    const extractedEffort = agySplit ? agySplit.effort : (match?.[1]?.toLowerCase() ?? null);
    if (cli === 'agy' && allowedIds !== null && !allowedIds.has(baseId.toLowerCase())) continue;
    if (extractedEffort) effortSet.add(extractedEffort);
    if (!baseId || seenModels.has(baseId)) continue;
    seenModels.add(baseId);
    models.push({
      id: baseId,
      label: formatRendererModelDisplayName(baseId, extractedEffort ? undefined : entry.displayName),
    });
  }

  const orderedEfforts: string[] = [];
  for (const level of EFFORT_ORDER) {
    if (effortSet.has(level)) {
      orderedEfforts.push(level);
      effortSet.delete(level);
    }
  }
  for (const extra of effortSet) orderedEfforts.push(extra);

  return { models, efforts: orderedEfforts };
}

export interface TabletShellProps {
  theme: TabletTheme;
  trust: 'readonly' | 'standard' | 'trusted';
  connected: boolean;
  readonly connectionState?: RemoteConnectionState;
  connectionLabel: string;
  connectionDetail?: string;
  estopActive?: boolean;
  notice?: string;
  projects?: readonly ProjectSummary[];
  projectId?: string;
  /** 태블릿 원격 브리지 — WorkTreeView·preview에서 hub:work-tree 직접 조회 시 주입. */
  ipc?: AiStroIpcBridge | null;
  desks?: readonly MobileOfficeDesk[];
  approvals?: readonly MobileApprovalEntry[];
  messages?: Readonly<Record<string, readonly MobileDeptChatMessage[]>>;
  hasMoreMessages?: Readonly<Record<string, boolean>>;
  queue?: readonly QueueItem[];
  previews?: readonly PreviewEntry[];
  previewDetail?: string;
  /** 리치 프리뷰 페이로드 — previewDetail보다 우선 사용. */
  previewPayload?: TabletPreviewPayload | null;
  /** 동적 AI 모델 카탈로그 — 인스펙터 모델 선택에 사용. */
  modelCatalog?: DynamicModelCatalogPayload | null;
  /** 모델 전환 콜백. readonly 또는 미연결 시 비활성. */
  onSwitchModel?: (deskId: string, modelId: string, effort?: string | null) => void;
  emulator?: string;
  quota?: readonly string[];
  rawQuota?: QuotaSnapshots | null;
  initialView?: View;
  /** `emulator`·`preview`는 하위 호환용 — 각각 에뮬레이터 집중 모드, 중앙 `📚 라이브러리` 화면으로 연다. */
  initialDock?: Dock | 'emulator' | 'preview';
  /** PC `SessionState` 원본(없으면 `null`=세션 시작 전). 미전달 시 `desk.status`로 폴백한다. */
  sessionStates?: Readonly<Record<string, SessionState | null>>;
  /** 부서별 실제 세션 ID(없으면 `null`). */
  sessionIds?: Readonly<Record<string, string | null>>;
  commanderMode?: 'shared' | 'exclusive';
  commanderHolderLabel?: string | null;
  commanderBusy?: boolean;
  /** 없으면 전환 버튼을 잠근다(다른 기기가 단독 제어 중일 때 등). */
  onToggleCommander?: () => void;
  emulatorRunning?: boolean;
  emulatorMode?: 'scrcpy' | 'screencap' | 'idle';
  emulatorFrameUrl?: string | null;
  onStartEmulatorMirror?: () => void;
  onStopEmulatorMirror?: () => void;
  onEmulatorKey?: (key: 'back' | 'home' | 'recents') => void;
  /** PC↔태블릿 양방향 예약 메시지 (roleKey = deskId 매핑). */
  queuedMessages?: Readonly<Record<string, readonly RemoteQueuedChatItem[]>>;
  onQueueAdd?: (deskId: string, text: string) => Promise<void>;
  onQueueEdit?: (deskId: string, itemId: string, text: string) => Promise<void>;
  onQueueRemove?: (deskId: string, itemId: string) => Promise<void>;
  onQueueSendNow?: (deskId: string, itemId: string) => Promise<void>;
  onForceSend?: (deskId: string, text: string) => Promise<void>;
  /** 좌측 상단 프로젝트 헤더. 생략하면 선택된 `projects` 항목 이름 또는 `AI-Stro`. */
  readonly projectMeta?: { readonly name: string; readonly orgPreset?: string; readonly kitVersion?: string; readonly hasGit?: boolean };
  /** 마지막 AI 한도 감지 시각(ISO). */
  readonly probedAt?: string | null;
  readonly quotaProbing?: boolean;
  readonly onRefreshQuota?: () => void;
  /** 자리비움 모드(PC `settings.awayMode` 동기). 변경 콜백이 없으면 스위치를 잠근다. */
  readonly awayMode?: AwayModeSettings;
  readonly onAwayMode?: (next: AwayModeSettings) => void;
  /** Head 슬롯의 권한대행 상태. */
  readonly headFailover?: RoleFailoverStatePayload;
  readonly failoverBusy?: boolean;
  readonly onTakeover?: () => void;
  readonly onReturnOriginalRole?: () => void;
  /** 테스트용: 좌측 사이드바 접힘 / AI 잔여 한도 접힘 초기값. */
  readonly initialSidebarCollapsed?: boolean;
  readonly initialQuotaCollapsed?: boolean;
  onTheme: (theme: TabletTheme) => void;
  onProject: (id: string) => void;
  onChat: (sessionId: string, text: string) => Promise<void>;
  /** 이미지가 첨부된 메시지 전송(압축·스테이징 포함). 없으면 이미지 첨부를 잠근다. */
  onSendImages?: (deskId: string, text: string, files: readonly File[]) => Promise<void> | void;
  /** 테스트용 프리뷰 서식 필터 초기값. */
  readonly initialPreviewFormat?: PreviewFormatFilterValue;
  onInterrupt: (sessionId: string) => Promise<void>;
  onApproval: (item: MobileApprovalEntry, decision: ApprovalDecision, otp: string) => void;
  onEstop: (active: boolean) => void;
  onPreview: (entry: PreviewEntry) => void;
  /** 프리뷰 집중 종료 시 호출 — 호출처가 프리뷰 페이로드를 비운다. */
  onClosePreview?: () => void;
  /** 테스트용: 프리뷰 집중 모드로 시작. */
  readonly initialPreviewFocus?: boolean;
  /** 테스트용: 에뮬레이터 집중 모드로 시작. */
  readonly initialEmulatorFocus?: boolean;
  onEmulator: () => void;
  onDisconnect: () => void;
  /** 설정 화면 [재연결] 버튼 콜백. 없으면 버튼을 잠근다. */
  onReconnect?: () => void;
  /** 6카테고리 푸시 수신. 없으면 이 화면이 저장값을 직접 읽고 쓴다. */
  readonly categoryPreferences?: PushCategoryPreferences;
  readonly onCategoryPreferencesChange?: (next: PushCategoryPreferences) => void;
  /** Android 백그라운드 연결 유지. 없으면 이 화면이 저장값을 직접 읽고 쓴다. */
  readonly keepAliveEnabled?: boolean;
  readonly onKeepAliveChange?: (enabled: boolean) => void;
  /** PC 원격 설정 슬롯 — 설정 화면 하단에 그대로 렌더(미전달 시 생략). */
  readonly pcSettingsSlot?: ReactNode;
  /** 실험실 디자인·전문 용어 실시간 도우미 활성화 및 선택 팩 목록. */
  readonly designLexiconEnabled?: boolean;
  readonly designLexiconPacks?: readonly DesignLexiconPackId[];
  /** 상시 딥리서치 설정(PC `deepResearchMode`). ON이면 답변 출처를 기본 접힘으로 보여 준다. */
  readonly deepResearchMode?: boolean;
  /** 좌측 레일 `+`(PC 동일 3단계 마법사). 없으면 버튼을 그리지 않는다. */
  readonly onNewProject?: () => void;
  /** `운영 · 관리`·`설정`의 `조직 · 부서`(PC `OrgTab`). */
  readonly onOpenOrg?: () => void;
  readonly orgProposalCount?: number;
  /** 진행 중인 Set-UP 화면을 닫아 둔 상태에서 다시 여는 버튼. */
  readonly onResumeSetup?: () => void;
  /** 값이 올라가면 Head 채팅을 연다(Set-UP 완료의 `지휘실 입장`). */
  readonly headChatSignal?: number;
  onLoadMoreMessages?: (deskId: string) => Promise<void>;
}

const DEEP_RESEARCH_MARKER = '[딥리서치 자료조사 프로토콜 활성화]';

/** 사용자 턴에서 딥리서치 프로토콜 주입 여부와 사용자가 실제로 쓴 본문을 나눈다. */
function deepResearchTurnOf(text: string): { readonly userProtocolApplied: boolean; readonly userBody: string } {
  const clean = stripInjectedPluginContext(text);
  if (!clean.startsWith(DEEP_RESEARCH_MARKER)) return { userProtocolApplied: false, userBody: clean };
  const separator = /\r?\n\r?\n/.exec(clean);
  return { userProtocolApplied: true, userBody: separator ? clean.slice(separator.index + separator[0].length) : '' };
}

/** 각 인덱스 앞의 마지막 사용자 원문을 한 번에 모은다. */
export function mapPreviousUserTexts(list: readonly MobileDeptChatMessage[]): readonly string[] {
  const texts = new Array<string>(list.length);
  let last = '';
  for (let i = 0; i < list.length; i += 1) {
    texts[i] = last;
    const item = list[i];
    if (item?.role === 'user') last = item.rawText ?? item.text;
  }
  return texts;
}

interface TabletStagedImage {
  readonly file: File;
  readonly url: string;
}

interface TabletComposerSnapshot {
  readonly draft: string;
  readonly draftCursor: number;
  readonly images: readonly TabletStagedImage[];
  readonly chatError: string;
}

interface TabletComposerStore {
  getSnapshot(): TabletComposerSnapshot;
  subscribe(listener: () => void): () => void;
  setDraft(draft: string, cursor: number): void;
  setCursor(cursor: number): void;
  setError(chatError: string): void;
  addImages(files: readonly File[]): void;
  removeImage(url: string): void;
  insertQuote(quoted: string): void;
  clearDraft(): void;
  clearSent(includeImages: boolean): void;
  reset(): void;
  revokeAll(): void;
}

const EMPTY_COMPOSER: TabletComposerSnapshot = { draft: '', draftCursor: 0, images: [], chatError: '' };
const EMPTY_TABLET_MESSAGES: readonly MobileDeptChatMessage[] = [];

function createTabletComposerStore(): TabletComposerStore {
  let snapshot = EMPTY_COMPOSER;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const replace = (next: TabletComposerSnapshot) => {
    snapshot = next;
    emit();
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setDraft(draft, draftCursor) {
      if (snapshot.draft === draft && snapshot.draftCursor === draftCursor) return;
      replace({ ...snapshot, draft, draftCursor });
    },
    setCursor(draftCursor) {
      if (snapshot.draftCursor === draftCursor) return;
      replace({ ...snapshot, draftCursor });
    },
    setError(chatError) {
      if (snapshot.chatError === chatError) return;
      replace({ ...snapshot, chatError });
    },
    addImages(files) {
      const room = MOBILE_IMAGE_MAX_COUNT - snapshot.images.length;
      const accepted = files.slice(0, Math.max(0, room)).map((file) => ({ file, url: URL.createObjectURL(file) }));
      replace({
        ...snapshot,
        images: [...snapshot.images, ...accepted],
        chatError: files.length > room
          ? `이미지는 한 번에 최대 ${MOBILE_IMAGE_MAX_COUNT}장까지 보낼 수 있습니다.`
          : '',
      });
    },
    removeImage(url) {
      URL.revokeObjectURL(url);
      replace({ ...snapshot, images: snapshot.images.filter((image) => image.url !== url) });
    },
    insertQuote(quoted) {
      const next = `> ${quoted.split('\n')[0]?.slice(0, 100) ?? '(인용)'}…\n\n${snapshot.draft}`;
      replace({ ...snapshot, draft: next, draftCursor: next.length });
    },
    clearDraft() {
      if (!snapshot.draft && snapshot.draftCursor === 0) return;
      replace({ ...snapshot, draft: '', draftCursor: 0 });
    },
    clearSent(includeImages) {
      if (includeImages) {
        for (const image of snapshot.images) URL.revokeObjectURL(image.url);
      }
      replace({ ...snapshot, draft: '', draftCursor: 0, images: includeImages ? [] : snapshot.images });
    },
    reset() {
      for (const image of snapshot.images) URL.revokeObjectURL(image.url);
      replace(EMPTY_COMPOSER);
    },
    revokeAll() {
      for (const image of snapshot.images) URL.revokeObjectURL(image.url);
      snapshot = EMPTY_COMPOSER;
    },
  };
}

interface TabletChatTurnProps {
  readonly message: MobileDeptChatMessage;
  readonly previousUserText: string;
  readonly targetName: string;
  readonly chatLocked: boolean;
  readonly sendingChoiceId: string | null;
  readonly deepResearchMode?: boolean;
  readonly onQuote: (quoted: string) => void;
  readonly onPreview: (path: string, kind: PreviewLink['kind']) => void;
  readonly onChoice: (messageId: string, optionId: string, value: string) => void;
}

const TabletChatTurn = memo(function TabletChatTurn({
  message, previousUserText, targetName, chatLocked, sendingChoiceId, deepResearchMode, onQuote, onPreview, onChoice,
}: TabletChatTurnProps) {
  const rawText = message.rawText ?? message.text;
  if (message.role === 'assistant') {
    const parsed = parseUserChoice(rawText);
    const choiceMarkdown = parsed?.markdown ?? rawText;
    const { links: previewLinks, markdown: mdAfterPreview } = parsePreviewLinks(choiceMarkdown);
    const extracted = extractInlineThinkingBlocks(stripInternalBackendMarkers(mdAfterPreview));
    const displayMarkdown = extracted.visibleText;
    const hasBody = displayMarkdown.trim() !== '';
    const thinkingText = [message.thinkingText?.trim(), extracted.thinkingText].filter(Boolean).join('\n\n');
    const toolSteps = (message.foldedSteps ?? []).filter((step) => step.kind === 'tool');
    const draftLinks = previewLinks.filter((link) => link.automatic || link.featured === true);
    const citations = extractResearchCitations(choiceMarkdown);
    const citationsCollapsed = resolveTurnCitationsCollapsed({
      deepResearchMode,
      ...deepResearchTurnOf(previousUserText),
    });
    if (!hasBody && !thinkingText && toolSteps.length === 0 && draftLinks.length === 0 && !parsed?.choice) return null;
    return (
      <div className="tablet-chat-ai-turn" data-role="assistant">
        <div className="tablet-chat-ai-meta">
          <span className="tablet-ai-label">{targetName}</span>
          {message.ts && <span className="tablet-ts">{formatTs(message.ts)}</span>}
        </div>
        {thinkingText && (
          <details className="tablet-folded-process" data-kind="thinking">
            <summary>💭 생각 과정</summary>
            <div className="tablet-folded-body">{thinkingText}</div>
          </details>
        )}
        {toolSteps.length > 0 && (
          <details className="tablet-folded-process" data-kind="tool">
            <summary>⚙ 작업 과정 ({toolSteps.length}건)</summary>
            <div className="tablet-folded-body">
              <ul className="tablet-folded-step-list">
                {toolSteps.map((step, index) => (
                  <li key={step.id ?? `${message.id}-step-${index}`} className="tablet-folded-step-item">
                    <span>{step.title}{step.status ? ` · ${step.status}` : ''}</span>
                    {step.detail && <pre className="tablet-folded-step-detail">{step.detail}</pre>}
                  </li>
                ))}
              </ul>
            </div>
          </details>
        )}
        {hasBody && (
          <div className="tablet-chat-ai-body">
            <MarkdownView source={displayMarkdown} className="md md-inline" />
          </div>
        )}
        {draftLinks.length > 0 && (
          <div className="tablet-preview-links">
            {draftLinks.map((link) => (
              <button key={link.path} type="button" className="tablet-preview-link-btn"
                onClick={() => onPreview(link.path, link.kind)}>
                👁 프리뷰로 열기: {link.path.split(/[\\/]/).at(-1)}
              </button>
            ))}
          </div>
        )}
        {citations.length >= 2 && (
          <DeepResearchReportCard key={String(citationsCollapsed)} markdown={displayMarkdown}
            citations={citations} defaultCitationsCollapsed={citationsCollapsed} />
        )}
        {parsed?.choice && (
          <div className="tablet-choice-card">
            <strong className="tablet-choice-title">{parsed.choice.title}</strong>
            {parsed.choice.summary && <p className="tablet-choice-summary">{parsed.choice.summary}</p>}
            <div className="tablet-choice-options">
              {parsed.choice.options.map((opt) => {
                const choiceId = `${message.id}:${opt.id}`;
                return (
                  <button key={opt.id} type="button" className="tablet-choice-option"
                    disabled={chatLocked || sendingChoiceId !== null}
                    onClick={() => {
                      if (chatLocked || sendingChoiceId) return;
                      onChoice(message.id, opt.id, resolveChoiceSendValue(opt));
                    }}>
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {sendingChoiceId && <p role="status">선택지를 보내는 중…</p>}
          </div>
        )}
        {hasBody && (
          <button type="button" className="tablet-quote-btn" onClick={() => onQuote(displayMarkdown)}>
            💬 인용
          </button>
        )}
      </div>
    );
  }
  if (message.role === 'user') {
    const origin = (message as { readonly origin?: string }).origin;
    const cleanText = stripInjectedPluginContext(message.text);
    if (origin === 'handover' || shouldFoldAppTurn(origin, cleanText)) {
      const label = origin === 'handover'
        ? (summarizeHandover(cleanText).title ?? '인계 브리핑')
        : summarizeAppTurn(origin as Parameters<typeof summarizeAppTurn>[0], cleanText).kindLabel;
      const lineCount = cleanText.split(/\r?\n/).length;
      return (
        <div className="tablet-chat-user-turn" data-role="user">
          <div className="tablet-chat-user-meta">
            <span className="tablet-ai-label">앱</span>
            {message.ts && <span className="tablet-ts">{formatTs(message.ts)}</span>}
          </div>
          <details className="tablet-folded-app-turn" data-origin={origin}>
            <summary>{label} · 약 {lineCount}줄 · 눌러서 펼치기</summary>
            <pre className="tablet-folded-body">{cleanText}</pre>
          </details>
        </div>
      );
    }
    return (
      <div className="tablet-chat-user-turn" data-role="user">
        <div className="tablet-chat-user-meta">
          <span className="tablet-ai-label">나</span>
          {message.ts && <span className="tablet-ts">{formatTs(message.ts)}</span>}
        </div>
        <div className="tablet-chat-user-bubble">{cleanText}</div>
        <button type="button" className="tablet-quote-btn" onClick={() => onQuote(message.text)}>
          💬 인용
        </button>
      </div>
    );
  }
  return (
    <div className="tablet-chat-system-msg" data-role={message.role}>
      {message.ts && <span className="tablet-ts">{formatTs(message.ts)}</span>}
      <span>{message.text}</span>
    </div>
  );
});

function TabletComposerPane({
  inDock, chatLocked, controlLocked, readonly, busy, target, designLexiconEnabled, designLexiconPacks, store,
  canSendImages, onSubmit, onInterrupt, onForceSend, jumpToBottom,
}: {
  readonly inDock: boolean;
  readonly chatLocked: boolean;
  readonly controlLocked: boolean;
  readonly readonly: boolean;
  readonly busy: boolean;
  readonly target: MobileOfficeDesk | undefined;
  readonly designLexiconEnabled?: boolean;
  readonly designLexiconPacks?: readonly DesignLexiconPackId[];
  readonly store: TabletComposerStore;
  readonly canSendImages: boolean;
  readonly onSubmit: (event: FormEvent) => void;
  readonly onInterrupt: () => void;
  readonly onForceSend?: (text: string) => void;
  readonly jumpToBottom: () => void;
}) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const chatTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const lexicon = useDesignLexicon({
    enabled: designLexiconEnabled === true && !chatLocked,
    packs: designLexiconPacks ?? DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
    text: snap.draft,
    cursor: snap.draftCursor,
    scopeKey: target?.id ?? 'none',
    suppressed: chatLocked,
  });
  useEffect(() => {
    if (lexicon.openCategoryId === null) return undefined;
    return registerAndroidBackHandler(() => {
      lexicon.closePicker();
      return true;
    });
  }, [lexicon.openCategoryId, lexicon.closePicker]);
  const queued = target?.status === 'running' || target?.status === 'waiting';
  return (
    <>
      {lexicon.matches.length > 0 && (
        <div className="dlx-anchor-wrap">
          <DesignLexiconChipBar
            touchMode
            matches={lexicon.matches}
            activeCategoryId={lexicon.openCategoryId}
            getTermCount={lexicon.getCategoryTermCount}
            onToggleCategory={lexicon.toggleCategory}
            onDismissCategory={lexicon.dismissCategory}
            onDismissAll={lexicon.dismissAll}
          />
          <DesignLexiconPopover
            compact={inDock}
            open={lexicon.openCategoryId !== null}
            matches={lexicon.matches}
            activeMatch={lexicon.activeMatch}
            terms={lexicon.activeTerms}
            audioMuted={lexicon.muted}
            onToggleAudioMute={() => lexicon.setMuted((prev) => !prev)}
            onSwitchCategory={lexicon.openCategory}
            onSelect={(term, mode) => {
              lexicon.selectTerm(term, mode, (result) => {
                store.setDraft(result.text, result.cursor);
                requestAnimationFrame(() => {
                  const el = chatTextareaRef.current;
                  if (!el) return;
                  el.focus();
                  el.setSelectionRange(result.cursor, result.cursor);
                });
              });
            }}
            onClose={lexicon.closePicker}
          />
        </div>
      )}
      <form className="tablet-chat-form" onSubmit={onSubmit}
        onKeyDown={(event) => {
          if (event.ctrlKey && event.key === 'Enter' && !event.shiftKey && !event.altKey
            && target?.status === 'running' && !controlLocked && snap.draft.trim() && onForceSend) {
            event.preventDefault();
            jumpToBottom();
            onForceSend(snap.draft.trim());
          }
        }}>
        <textarea ref={chatTextareaRef} aria-label="메시지" rows={3} value={snap.draft} disabled={chatLocked}
          placeholder={readonly ? '열람 전용' : '메시지 입력'}
          onChange={(event) => store.setDraft(event.target.value, event.target.selectionStart ?? event.target.value.length)}
          onSelect={(event) => store.setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
          onKeyUp={(event) => store.setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
          onClick={(event) => store.setCursor(event.currentTarget.selectionStart ?? event.currentTarget.value.length)} />
        {snap.images.length > 0 && (
          <ul className="tablet-image-strip" aria-label="첨부 이미지">
            {snap.images.map((image) => (
              <li key={image.url} className="tablet-image-thumb">
                <img src={image.url} alt={image.file.name || '첨부 이미지'} />
                <button type="button" aria-label={`${image.file.name || '이미지'} 삭제`} disabled={busy}
                  onClick={() => store.removeImage(image.url)}>✕</button>
              </li>
            ))}
          </ul>
        )}
        <div className="tablet-actions">
          <input ref={imageInputRef} type="file" accept="image/*" multiple hidden aria-label="이미지 첨부 입력"
            data-testid="tablet-image-input" disabled={chatLocked || !canSendImages}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              const picked = Array.from(event.target.files ?? []).filter((file) => file.type.startsWith('image/') || file.type === '');
              event.target.value = '';
              if (picked.length) store.addImages(picked);
            }} />
          <button type="button" className="tablet-image-btn" aria-label="이미지 첨부"
            disabled={chatLocked || !canSendImages || snap.images.length >= MOBILE_IMAGE_MAX_COUNT}
            onClick={() => imageInputRef.current?.click()}>🖼️</button>
          {queued ? (
            <>
              <button type="submit" disabled={chatLocked || (!snap.draft.trim() && !snap.images.length)}>예약 전송</button>
              <button type="button" className="tablet-force-btn"
                disabled={controlLocked || !snap.draft.trim() || target?.status !== 'running' || !onForceSend}
                title="Ctrl+Enter"
                onClick={() => {
                  jumpToBottom();
                  onForceSend?.(snap.draft.trim());
                }}>
                강제 전송
              </button>
            </>
          ) : (
            <button type="submit" disabled={chatLocked || (!snap.draft.trim() && !snap.images.length)}>전송</button>
          )}
          <button type="button" disabled={chatLocked} onClick={onInterrupt}>응답 중단</button>
        </div>
        {snap.chatError && <p role="alert">{snap.chatError}</p>}
      </form>
    </>
  );
}

const emulatorKeys = { back: '뒤로', home: '홈', recents: '최근' } as const;
const KEEP_ALIVE_RESTORE_TITLE = 'AI-Stro 원격 연결 유지 중';
const TABLET_PUSH_CATEGORY_LABEL: Readonly<Record<PushCategoryId, string>> = {
  confirm: '컨펌 · 승인 요청',
  milestone: '목표 도달 · 단계 완료',
  taskDone: '작업 완료 · 보고 도착',
  error: '오류 · 차단 · 긴급 정지',
  headDirect: 'Head 직접 알림',
  updates: '앱 업데이트 · 시스템 안내',
};
const TABLET_PUSH_CATEGORY_ORDER: readonly PushCategoryId[] = [
  'confirm', 'milestone', 'taskDone', 'error', 'headDirect', 'updates',
];
const rankLabels = { Head: '지휘실', Body: '실무' } as const;

export type TabletSessionTone = 'work' | 'ready' | 'warn' | 'err' | 'accent' | 'idle';
export interface TabletSessionBadge {
  readonly label: string;
  readonly tone: TabletSessionTone;
}

const RAW_STATE_BADGES: Readonly<Record<SessionState, TabletSessionBadge>> = {
  BUSY: { label: '작업 중', tone: 'work' },
  STARTING: { label: '시작 중', tone: 'idle' },
  IDLE_PROMPT: { label: '입력 대기', tone: 'ready' },
  AWAITING_USER_TUI: { label: '사용자 응답 필요', tone: 'warn' },
  PAUSED: { label: '일시 정지', tone: 'idle' },
  SWITCHING_MODEL: { label: '모델 전환 중', tone: 'accent' },
  EXITED: { label: '종료됨', tone: 'err' },
};

const DESK_STATUS_BADGES: Readonly<Record<MobileOfficeDesk['status'], TabletSessionBadge>> = {
  running: { label: '작업 중', tone: 'work' },
  waiting: { label: '사용자 응답 필요', tone: 'warn' },
  error: { label: '종료됨', tone: 'err' },
  exhausted: { label: '방전', tone: 'err' },
  idle: { label: '입력 대기', tone: 'ready' },
};

/** PC `OrgSidebar`의 `CLI_SHORT`와 같은 AI 약어. */
const CLI_SHORT: Readonly<Record<string, string>> = {
  claude: 'Cl', codex: 'Cx', agy: 'Ge', copilot: 'Cp', deepseek: 'Ds', grok: 'Gk',
};

/**
 * PC와 같은 세션 상태 배지를 계산한다.
 * `rawState`가 `undefined`면(미전달 폴백) `desk.status`로, `null`이고 세션 ID도 없으면 `세션 시작 전`으로 해석한다.
 */
export function resolveTabletSessionBadge(
  desk: MobileOfficeDesk,
  rawState: SessionState | null | undefined,
  sessionId: string | null | undefined,
): TabletSessionBadge {
  if (rawState === undefined) return DESK_STATUS_BADGES[desk.status] ?? DESK_STATUS_BADGES.idle;
  if (rawState === null) {
    return sessionId ? DESK_STATUS_BADGES[desk.status] ?? DESK_STATUS_BADGES.idle : { label: '미시작', tone: 'idle' };
  }
  return RAW_STATE_BADGES[rawState] ?? DESK_STATUS_BADGES.idle;
}

function desksToStudioSessions(
  desks: readonly MobileOfficeDesk[],
  sessionIds?: Readonly<Record<string, string | null>>,
): StudioSession[] {
  return desks.map((desk) => ({
    key: desk.id,
    title: desk.name,
    role: {
      cli: desk.cli ?? 'codex',
      rank: desk.role === 'Head' ? 'Head' : 'Body',
      model: desk.cliLabel ?? 'default',
      effort: null,
      dept: desk.department,
    } as unknown as ProjectRoleSpec,
    sessionId: sessionIds?.[desk.id] ?? null,
  }));
}

/**
 * `OfficeView`용 상태 맵. `rawStates`가 있으면 실제 상태를(`null`은 미시작 → 항목 생략),
 * 없으면 `desk.status`에서 유추한 상태를 쓴다.
 */
function desksToSessionStates(
  desks: readonly MobileOfficeDesk[],
  rawStates?: Readonly<Record<string, SessionState | null>>,
): Record<string, SessionState | undefined> {
  const stateMap: Record<string, SessionState> = {
    idle: 'IDLE_PROMPT',
    running: 'BUSY',
    waiting: 'AWAITING_USER_TUI',
    error: 'EXITED',
    exhausted: 'EXITED',
  };
  return Object.fromEntries(desks.map((desk) => [
    desk.id,
    rawStates ? (rawStates[desk.id] ?? undefined) : (stateMap[desk.status] ?? 'IDLE_PROMPT'),
  ]));
}

function formatTs(ts?: string): string {
  return formatPcChatTime(ts);
}

export function TabletShell(props: TabletShellProps) {
  const { desks = [], approvals = [], projects = [], messages = {}, queue = [], previews = [] } = props;
  const initialViewValue: View = props.initialDock === 'preview' ? 'library' : (props.initialView ?? 'office');
  const [view, setView] = useState<View>(initialViewValue);
  const initialEmulatorFocus = !props.initialPreviewFocus && (props.initialEmulatorFocus === true || props.initialDock === 'emulator');
  const initialPlainDock: Dock = props.initialDock === 'emulator' || props.initialDock === 'preview' ? 'inspector' : (props.initialDock ?? 'inspector');
  const [dock, setDock] = useState<Dock>(props.initialPreviewFocus || initialEmulatorFocus ? 'chat' : initialPlainDock);
  const [dockOpen, setDockOpen] = useState<boolean | null>(props.initialPreviewFocus || initialEmulatorFocus ? true : null);
  const [previewFocusActive, setPreviewFocusActive] = useState(props.initialPreviewFocus ?? false);
  const [emulatorFocusActive, setEmulatorFocusActive] = useState(initialEmulatorFocus);
  const focusActive = previewFocusActive || emulatorFocusActive;
  const previewSnapRef = useRef<PreviewFocusSnapshot>({ view: initialViewValue, dock: initialPlainDock, dockOpen: null });
  const [department, setDepartment] = useState<string>();
  const composerRef = useRef<TabletComposerStore | null>(null);
  composerRef.current ??= createTabletComposerStore();
  const composer = composerRef.current;
  const [busy, setBusy] = useState(false);
  const [sendingChoiceId, setSendingChoiceId] = useState<string | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [autoScrollPref, setAutoScrollPref] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try { return localStorage.getItem(AUTO_SCROLL_KEY) !== 'off'; } catch { return true; }
  });
  const [pushCategories, setPushCategories] = useState<PushCategoryPreferences>(() => readPushCategoryPreferences());
  const [keepAliveOn, setKeepAliveOn] = useState(() => readKeepAliveEnabled());
  const activePushCategories = props.categoryPreferences
    ? normalizePushCategoryPreferences(props.categoryPreferences)
    : pushCategories;
  const activeKeepAlive = props.keepAliveEnabled ?? keepAliveOn;
  const togglePushCategory = (id: PushCategoryId) => {
    const next: PushCategoryPreferences = { ...activePushCategories, [id]: !activePushCategories[id] };
    if (props.categoryPreferences === undefined) setPushCategories(next);
    writePushCategoryPreferences(next);
    props.onCategoryPreferencesChange?.(next);
  };
  const toggleKeepAlive = () => {
    const next = !activeKeepAlive;
    if (props.keepAliveEnabled === undefined) setKeepAliveOn(next);
    writeKeepAliveEnabled(next);
    props.onKeepAliveChange?.(next);
    if (next) void startKeepAlive(KEEP_ALIVE_RESTORE_TITLE);
    else void stopKeepAlive();
  };
  const [quotaCollapsed, setQuotaCollapsed] = useState<boolean>(() => props.initialQuotaCollapsed ?? readStoredFlag(QUOTA_COLLAPSED_KEY, true));
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => props.initialSidebarCollapsed ?? readStoredFlag(SIDEBAR_COLLAPSED_KEY, false));
  const [dockWidth, setDockWidth] = useState<number>(() => readStoredDockWidth());
  const [focusDockWidth, setFocusDockWidth] = useState<number | null>(null);
  const [dockResizing, setDockResizing] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLElement | null>(null);
  const dockDragRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startWidth: number;
    readonly inFocus: boolean;
    lastWidth: number;
  } | null>(null);
  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const activeWidth = focusActive ? focusDockWidth : dockWidth;
    if (activeWidth === null) el.style.removeProperty('--tablet-dock-width');
    else el.style.setProperty('--tablet-dock-width', `${activeWidth}px`);
  }, [focusActive, focusDockWidth, dockWidth]);
  const applyDockWidth = (next: number, inFocus: boolean, persist: boolean) => {
    const clamped = clampTabletDockWidth(next, typeof window !== 'undefined' ? window.innerWidth : undefined);
    shellRef.current?.style.setProperty('--tablet-dock-width', `${clamped}px`);
    if (inFocus) setFocusDockWidth(clamped);
    else {
      setDockWidth(clamped);
      if (persist) writeStoredDockWidth(clamped);
    }
    return clamped;
  };
  const resetDockWidth = () => {
    if (focusActive) {
      setFocusDockWidth(null);
      shellRef.current?.style.removeProperty('--tablet-dock-width');
    } else {
      setDockWidth(TABLET_DOCK_DEFAULT_WIDTH);
      writeStoredDockWidth(null);
      shellRef.current?.style.setProperty('--tablet-dock-width', `${TABLET_DOCK_DEFAULT_WIDTH}px`);
    }
  };
  const handleDockResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    const currentWidth = dockRef.current?.getBoundingClientRect().width
      ?? (focusActive ? (focusDockWidth ?? 340) : dockWidth);
    dockDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startWidth: currentWidth,
      inFocus: focusActive,
      lastWidth: Math.round(currentWidth),
    };
    setDockResizing(true);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 미지원 환경 무시 */ }
  };
  const handleDockResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dockDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    drag.lastWidth = applyDockWidth(drag.startWidth + (drag.startX - e.clientX), drag.inFocus, false);
  };
  const handleDockResizeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dockDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dockDragRef.current = null;
    setDockResizing(false);
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* 무시 */ }
    if (!drag.inFocus) writeStoredDockWidth(drag.lastWidth);
  };
  const handleDockResizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const base = focusActive ? (focusDockWidth ?? 340) : dockWidth;
    if (e.key === 'ArrowLeft') { e.preventDefault(); applyDockWidth(base + 16, focusActive, true); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); applyDockWidth(base - 16, focusActive, true); }
    else if (e.key === 'Home' || e.key === 'Enter') { e.preventDefault(); resetDockWidth(); }
  };
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [selectedEffort, setSelectedEffort] = useState<string>('');
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const viewHistoryRef = useRef<readonly View[]>([]);
  const prevViewRef = useRef<View>(view);
  const poppingViewRef = useRef(false);
  useEffect(() => {
    const prev = prevViewRef.current;
    if (prev !== view) {
      if (poppingViewRef.current) {
        poppingViewRef.current = false;
      } else {
        viewHistoryRef.current = pushNavHistory(viewHistoryRef.current, prev, view, 'office');
      }
      prevViewRef.current = view;
    }
  }, [view]);
  const memoProjectId = props.projectId ?? '_tablet';
  const legacyMemoKey = props.projectId ? `aistro:tablet-memo:${props.projectId}` : null;
  /** 구 단일 텍스트 메모(미등록)가 있으면 최초 1회 입력칸 초안으로 불러온다. */
  const [memoText, setMemoText] = useState(() => {
    if (typeof window === 'undefined' || !legacyMemoKey) return '';
    try { return localStorage.getItem(legacyMemoKey) ?? ''; } catch { return ''; }
  });
  const [memoStore, setMemoStore] = useState<IdeaMemoStore>(() => {
    if (typeof window === 'undefined') return {};
    try { return loadIdeaMemoStore(localStorage.getItem(IDEA_MEMO_STORAGE_KEY)); } catch { return {}; }
  });
  const memoStoreRef = useRef(memoStore);
  const [editingMemoId, setEditingMemoId] = useState<string | null>(null);
  const [editMemoText, setEditMemoText] = useState('');
  const [memoError, setMemoError] = useState('');
  const [previewFormat, setPreviewFormat] = useState<PreviewFormatFilterValue>(props.initialPreviewFormat ?? 'all');
  const [deviceOnline, setDeviceOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setDeviceOnline(true);
    const handleOffline = () => setDeviceOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);
  const effectiveConnectionState: RemoteConnectionState = props.connectionState ?? {
    status: props.connected ? 'connected' : 'disconnected',
    endpoint: null,
    lastSeq: 0,
    reconnectAttempt: 0,
    lastError: null,
  };
  const pcStatus = resolveRemotePcStatus(effectiveConnectionState, deviceOnline);
  const chatLogRef = useRef<HTMLDivElement | null>(null);
  const target = desks.find((desk) => desk.id === department) ?? desks.find((desk) => desk.role === 'Head');
  const targetCliModels = props.modelCatalog && target?.cli
    ? ((props.modelCatalog.providers[target.cli] ?? []) as readonly ClassifiedDynamicModel[])
    : [];
  const modelSplit = target?.cli && targetCliModels.length > 0
    ? splitTabletModelCatalog(target.cli, targetCliModels)
    : null;
  const defaultModel = modelSplit
    ? (modelSplit.models.find((m) => m.id === target?.cliLabel)?.id ?? modelSplit.models[0]?.id ?? '')
    : '';
  const defaultEffort = modelSplit && modelSplit.efforts.length > 0
    ? (modelSplit.efforts.includes('medium') ? 'medium' : modelSplit.efforts[0] ?? '')
    : '';
  const readonly = props.trust === 'readonly';
  const controlLocked = readonly || !props.connected;
  const exclusive = props.commanderMode === 'exclusive';
  const keysLocked = controlLocked || !props.emulatorRunning || props.emulatorMode === 'screencap' || !props.onEmulatorKey;
  const chatLocked = readonly || !props.connected || !target || busy;
  const projectApprovals = approvals.filter((item) => desks.some((desk) => desk.id === item.sessionId));
  const headDesks = desks.filter((desk) => desk.role === 'Head');
  const bodyDesks = desks.filter((desk) => desk.role !== 'Head');
  const sessions = desksToStudioSessions(desks, props.sessionIds);
  const states = desksToSessionStates(desks, props.sessionStates);
  const badgeOf = (desk: MobileOfficeDesk) =>
    resolveTabletSessionBadge(desk, props.sessionStates?.[desk.id], props.sessionIds?.[desk.id]);
  const renderStatus = (desk: MobileOfficeDesk) => {
    const badge = badgeOf(desk);
    return (
      <>
        <span className="tablet-status-dot" data-tone={badge.tone} aria-hidden="true" />
        <span className="tablet-badge" data-status={desk.status} data-tone={badge.tone}>{badge.label}</span>
      </>
    );
  };
  const workingCount = desks.filter((desk) => badgeOf(desk).tone === 'work').length;
  const currentProject = projects.find((item) => item.id === props.projectId);
  const projectMeta = { ...props.projectMeta, name: props.projectMeta?.name ?? currentProject?.name ?? 'AI-Stro' };
  const away = resolveAwayMode(props.awayMode);
  const awayPreset = awayPresetOf(props.awayMode);
  const awaySub = away.active ? formatAwayStatusText(props.awayMode) : `화면보호기 자동 감지 ${away.autoOnScreenLock ? '켜짐' : '꺼짐'}`;
  const changeAway = (next: AwayModeSettings) => { props.onAwayMode?.(next); };
  const actingNow = props.headFailover !== undefined && isActingStatus(props.headFailover.status);
  const actingBadge = actingNow && props.headFailover?.actingCli
    ? `대행 중: ${PLAN_CATALOG[cliToAi(props.headFailover.actingCli)].label}` : undefined;
  const activeAiCount = activeAis(resolveGlobalPlans(props.rawQuota ?? null, DEFAULT_GLOBAL_SETTINGS)).length;
  const toggleSidebarCollapsed = () => {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    writeStoredFlag(SIDEBAR_COLLAPSED_KEY, next);
  };
  const toggleQuotaCollapsed = () => {
    const next = !quotaCollapsed;
    setQuotaCollapsed(next);
    writeStoredFlag(QUOTA_COLLAPSED_KEY, next);
  };
  const librarySlice = sliceRemoteLibraryEntries(previews);
  const confirmItems = approvals.map((a) => ({
    createdAtMs: a.createdAt ? new Date(a.createdAt).getTime() : null,
  })) as unknown as readonly ConfirmBoardItem[];

  const effectiveDock: Dock = dock === 'chat' && !focusActive ? 'inspector' : dock;
  const chatVisible = focusActive ? effectiveDock === 'chat' : view === 'chat';
  const targetMessageCount = target ? (messages[target.id]?.length ?? 0) : 0;
  const loadMoreSnapRef = useRef<{ readonly height: number; readonly top: number } | null>(null);
  const prevMessageCountRef = useRef(0);

  const followRef = useRef<ChatFollowController | null>(null);
  followRef.current ??= createChatFollowController(setAutoScroll);
  const follow = followRef.current;
  useEffect(() => follow.cancel, [follow]);

  function jumpToBottom() {
    follow.resume(chatLogRef.current);
  }

  function loadMoreMessages() {
    const el = chatLogRef.current;
    if (el) loadMoreSnapRef.current = { height: el.scrollHeight, top: el.scrollTop };
    if (target) void props.onLoadMoreMessages?.(target.id);
  }

  useEffect(() => {
    if (chatVisible) jumpToBottom();
  }, [department, chatVisible]);

  useEffect(() => {
    const prev = prevMessageCountRef.current;
    prevMessageCountRef.current = targetMessageCount;
    if (!chatVisible || prev !== 0 || targetMessageCount === 0) return;
    jumpToBottom();
  }, [targetMessageCount, chatVisible, department]);

  useEffect(() => {
    setSelectedModel(defaultModel);
    setSelectedEffort(defaultEffort);
  }, [target?.id, defaultModel, defaultEffort]);

  useEffect(() => () => composer.revokeAll(), [composer]);

  /** 대화 끝부분이 실제로 달라질 때만 바뀌는 값 — 타이머 등 무관한 리렌더는 스크롤을 건드리지 않는다. */
  const tail = target ? messages[target.id]?.at(-1) : undefined;
  const tailSignature = [
    targetMessageCount, tail?.id, tail?.text.length, tail?.thinkingText?.length, tail?.foldedSteps?.length,
  ].join('|');
  useEffect(() => {
    const el = chatLogRef.current;
    if (!el) return;
    const snap = loadMoreSnapRef.current;
    if (snap && el.scrollHeight !== snap.height) {
      loadMoreSnapRef.current = null;
      el.scrollTop = snap.top + (el.scrollHeight - snap.height);
      follow.sync(el);
      return;
    }
    if (autoScrollPref) follow.follow(el);
  }, [tailSignature, busy, target?.status, autoScrollPref]);

  function selectDept(id: string) {
    setDepartment(id);
    setDock('inspector');
  }

  function selectChat(id?: string) {
    setDepartment(id);
    composer.reset();
    if (focusActive) {
      setDock('chat');
      setDockOpen(true);
      return;
    }
    setView('chat');
  }

  function handleChatScroll(event: UIEvent<HTMLDivElement>) {
    follow.scrolled(event.currentTarget);
  }

  async function runChat(action: 'send' | 'interrupt', event?: FormEvent) {
    event?.preventDefault();
    const snap = composer.getSnapshot();
    if (!target || chatLocked || (action === 'send' && !snap.draft.trim() && !snap.images.length)) return;
    setBusy(true);
    composer.setError('');
    if (action === 'send') jumpToBottom();
    try {
      if (action === 'send' && snap.images.length > 0) {
        if (!props.onSendImages) throw new Error('이미지 전송을 사용할 수 없습니다.');
        await props.onSendImages(target.id, snap.draft.trim(), snap.images.map((image) => image.file));
        composer.clearSent(true);
      } else if (action === 'send') {
        const trimmed = snap.draft.trim();
        const isQueued = target.status === 'running' || target.status === 'waiting';
        if (isQueued && props.onQueueAdd) {
          await props.onQueueAdd(target.id, trimmed);
        } else {
          try {
            await props.onChat(target.id, trimmed);
          } catch (sendErr) {
            const msg = sendErr instanceof Error ? sendErr.message : String(sendErr);
            if (props.onQueueAdd && (msg === 'busy' || msg === 'awaiting-approval' || /\bbusy\b/i.test(msg))) {
              await props.onQueueAdd(target.id, trimmed);
            } else {
              throw sendErr;
            }
          }
        }
        composer.clearDraft();
      } else {
        await props.onInterrupt(target.id);
      }
    } catch (error) {
      composer.setError(stripInternalBackendMarkers(String(error)));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (props.headChatSignal) selectChat(headDesks[0]?.id);
  }, [props.headChatSignal]);

  const stageView: View | null = focusActive ? null : view;

  /** 프리뷰 진입: 처음 진입할 때만 직전 배치를 저장하고 중앙 프리뷰 + 우측 채팅으로 전환한다. */
  function openPreviewEntry(entry: PreviewEntry, from: 'chat' | 'library') {
    if (!focusActive) {
      previewSnapRef.current = { view, dock, dockOpen };
      setPreviewFocusActive(true);
      setDockOpen(true);
      setDock('chat');
    } else if (emulatorFocusActive) {
      setEmulatorFocusActive(false);
      setPreviewFocusActive(true);
      setDockOpen(true);
      setDock('chat');
    } else if (from === 'chat') {
      setDockOpen(true);
      setDock('chat');
    }
    props.onPreview(entry);
  }

  /** 집중 모드(프리뷰·에뮬레이터) 공통 종료: 진입 직전 view·dock·dockOpen으로 원상복구. */
  function closePreviewFocus() {
    const restored = restorePreviewFocusLayout(previewSnapRef.current);
    const wasPreview = previewFocusActive;
    setPreviewFocusActive(false);
    setEmulatorFocusActive(false);
    setPreviewModalOpen(false);
    setView(restored.view);
    setDock(restored.dock);
    setDockOpen(restored.dockOpen);
    if (wasPreview) props.onClosePreview?.();
  }
  const closeEmulatorFocus = closePreviewFocus;

  const backHandlerRef = useRef<() => boolean>(() => false);
  backHandlerRef.current = () => {
    if (previewModalOpen) {
      setPreviewModalOpen(false);
      return true;
    }
    if (editingMemoId !== null) {
      setEditingMemoId(null);
      return true;
    }
    if (previewFocusActive || emulatorFocusActive) {
      closePreviewFocus();
      return true;
    }
    if (typeof window !== 'undefined' && window.innerWidth < 960 && dockOpen === true) {
      setDockOpen(false);
      return true;
    }
    const popped = popNavHistory(viewHistoryRef.current, view, 'office');
    if (popped.handled) {
      viewHistoryRef.current = popped.rest;
      poppingViewRef.current = true;
      setView(popped.next);
      return true;
    }
    return false;
  };
  useEffect(() => registerAndroidBackHandler(() => backHandlerRef.current()), []);

  /** 상단 바 `📱 에뮬레이터` 토글. */
  function toggleEmulatorFocus() {
    if (emulatorFocusActive) { closeEmulatorFocus(); return; }
    if (previewFocusActive) {
      setPreviewFocusActive(false);
      setPreviewModalOpen(false);
      props.onClosePreview?.();
    } else {
      previewSnapRef.current = { view, dock, dockOpen };
    }
    props.onEmulator();
    setEmulatorFocusActive(true);
    setDockOpen(true);
    setDock('chat');
  }

  /** 집중 모드 중 좌측 관제 뷰 선택: 집중 모드를 종료하고 선택한 뷰로 이동. */
  function leaveFocusForView(next: View) {
    const restored = restorePreviewFocusLayout(previewSnapRef.current);
    const wasPreview = previewFocusActive;
    setPreviewFocusActive(false);
    setEmulatorFocusActive(false);
    setPreviewModalOpen(false);
    if (wasPreview) props.onClosePreview?.();
    setDock((current) => (current === 'chat' ? restored.dock : current));
    setView(next);
  }

  /** 아이디어 메모 목록을 저장소·로컬 저장에 반영한다(PC `idea-memo.ts` 순수 함수 재사용). */
  function commitMemos(next: ReturnType<typeof memosForProject>) {
    const store = updateProjectMemos(memoStoreRef.current, memoProjectId, next);
    memoStoreRef.current = store;
    setMemoStore(store);
    try { localStorage.setItem(IDEA_MEMO_STORAGE_KEY, serializeIdeaMemoStore(store)); } catch { /* storage unavailable */ }
  }
  const memos = memosForProject(memoStore, memoProjectId);
  const memoHead = headDesks[0];

  function submitMemo() {
    const next = addIdeaMemo(memosForProject(memoStoreRef.current, memoProjectId), memoText);
    if (next === memosForProject(memoStoreRef.current, memoProjectId)) return;
    commitMemos(next);
    setMemoText('');
    if (legacyMemoKey) { try { localStorage.removeItem(legacyMemoKey); } catch { /* storage unavailable */ } }
  }

  async function sendMemoToHead(id: string, text: string) {
    if (!memoHead || controlLocked) return;
    setMemoError('');
    try {
      await props.onChat(memoHead.id, text);
      commitMemos(markIdeaMemoSent(memosForProject(memoStoreRef.current, memoProjectId), id));
    } catch (error) {
      setMemoError(stripInternalBackendMarkers(String(error)));
    }
  }

  const chatList = (target && messages[target.id]) || EMPTY_TABLET_MESSAGES;
  const mergedChat = useMemo(() => mergeToolOnlyMessages(chatList), [chatList]);
  const previousUserTexts = useMemo(() => mapPreviousUserTexts(mergedChat), [mergedChat]);
  const chatActions = useRef({
    quote: (quoted: string) => composer.insertQuote(quoted),
    preview: (_path: string, _kind: PreviewLink['kind']) => undefined as void,
    choice: (_messageId: string, _optionId: string, _value: string) => undefined as void,
  });
  chatActions.current = {
    quote: (quoted) => composer.insertQuote(quoted),
    preview: (path, kind) => openPreviewEntry({
      source: { type: 'file', path, kind, sizeBytes: 0, mime: null }, sourceTaskId: null, detectedAt: '',
    }, 'chat'),
    choice: (messageId, optionId, value) => {
      if (!target) return;
      jumpToBottom();
      setSendingChoiceId(`${messageId}:${optionId}`);
      composer.setError('');
      void Promise.resolve(props.onChat(target.id, value))
        .catch((error: unknown) => {
          composer.setError(stripInternalBackendMarkers(error instanceof Error ? error.message : String(error)));
        })
        .finally(() => setSendingChoiceId(null));
    },
  };
  const quoteChat = useCallback((quoted: string) => chatActions.current.quote(quoted), []);
  const previewChat = useCallback((path: string, kind: PreviewLink['kind']) => chatActions.current.preview(path, kind), []);
  const choiceChat = useCallback((messageId: string, optionId: string, value: string) => {
    chatActions.current.choice(messageId, optionId, value);
  }, []);

  const renderChat = (inDock: boolean) => (
      <div className="tablet-chat">
      {inDock && target && <h2 className="tablet-chat-title">{target.name}</h2>}
      {target && <div className="tablet-chat-status" role="status">{renderStatus(target)}</div>}
        <div className="tablet-chat-log" role="log" aria-label="채팅 기록"
          ref={chatLogRef} onScroll={handleChatScroll} {...chatGestureProps(follow)}>
          {target && props.hasMoreMessages?.[target.id] && (
            <button type="button" className="tablet-load-more"
              onClick={loadMoreMessages}>
              이전 대화 더 보기
            </button>
          )}
          {target && mergedChat.map((message, messageIndex) => (
            <TabletChatTurn
              key={message.id}
              message={message}
              previousUserText={previousUserTexts[messageIndex] ?? ''}
              targetName={target.name}
              chatLocked={chatLocked}
              sendingChoiceId={sendingChoiceId}
              deepResearchMode={props.deepResearchMode}
              onQuote={quoteChat}
              onPreview={previewChat}
              onChoice={choiceChat}
            />
          ))}
          {target && (target.status === 'running' || busy) && (
            <div className="tablet-chat-loading" role="status" aria-live="polite">
              <span className="tablet-loading-dots" aria-hidden="true">
                <span /><span /><span />
              </span>
              <span>{target.name} 응답 준비 중</span>
            </div>
          )}
          {!autoScroll && (
            <button type="button" className="tablet-chat-jump-bottom" aria-label="대화 맨 아래로 이동"
              onClick={jumpToBottom}>↓ 맨 아래로</button>
          )}
        </div>
        {target && (props.queuedMessages?.[target.id]?.length ?? 0) > 0 && (
          <MobileQueuedMessageList
            items={props.queuedMessages![target.id]!}
            readOnly={controlLocked}
            busy={busy}
            onSendNow={(itemId) => props.onQueueSendNow?.(target.id, itemId)}
            onEdit={(itemId, text) => props.onQueueEdit?.(target.id, itemId, text)}
            onRemove={(itemId) => props.onQueueRemove?.(target.id, itemId)}
          />
        )}
        <TabletComposerPane
          inDock={inDock}
          chatLocked={chatLocked}
          controlLocked={controlLocked}
          readonly={readonly}
          busy={busy}
          target={target}
          designLexiconEnabled={props.designLexiconEnabled}
          designLexiconPacks={props.designLexiconPacks}
          store={composer}
          canSendImages={Boolean(props.onSendImages)}
          onSubmit={(event) => void runChat('send', event)}
          onInterrupt={() => void runChat('interrupt')}
          onForceSend={props.onForceSend && target ? (text) => {
            void props.onForceSend?.(target.id, text).then(() => composer.clearDraft());
          } : undefined}
          jumpToBottom={jumpToBottom}
        />
      </div>
  );

  const renderPreviewPane = (focus: boolean): ReactNode => {
    const closeBtn = focus ? (
      <button type="button" className="tablet-preview-close-btn" aria-label="프리뷰 닫기" onClick={closePreviewFocus}>
        ✕ 프리뷰 닫기
      </button>
    ) : null;
    const statusWrap = (node: ReactNode): ReactNode => (focus ? (
      <div className="tablet-preview-stage">
        <div className="tablet-preview-bar">
          <span className="tablet-preview-bar-title">프리뷰</span>
          {closeBtn}
        </div>
        {node}
      </div>
    ) : node);
    const payload = props.previewPayload;
    if (!payload) return statusWrap(<pre className="tablet-card">{props.previewDetail ?? (previews.length ? '프리뷰를 선택하세요.' : '표시할 프리뷰가 없습니다.')}</pre>);
    if (payload.kind === 'loading') return statusWrap(<p className="tablet-preview-loading">불러오는 중…</p>);
    if (payload.kind === 'error') return statusWrap(<p className="tablet-preview-error" role="alert">{payload.message}</p>);
    if (payload.kind === 'unsupported') {
      return statusWrap(<div className="tablet-preview-unsupported" role="status"><p>{payload.message}</p></div>);
    }

    const previewTitle =
      payload.kind === 'html' ? payload.title
      : payload.kind === 'pdf' ? payload.title
      : payload.kind === 'audio' ? payload.title
      : payload.kind === 'code' ? payload.path.split(/[\\/]/).at(-1) ?? ''
      : '';

    const previewBody = (() => {
      if (payload.kind === 'markdown') return <div className="tablet-preview-md"><MarkdownView source={payload.content} className="md md-inline" /></div>;
      if (payload.kind === 'image') {
        if (!isAllowedPreviewImageMime(payload.mimeType)) {
          return <p className="tablet-preview-error" role="alert">이 이미지 형식은 미리보기를 지원하지 않습니다.</p>;
        }
        return (
          <div className="tablet-preview-image-wrap">
            <img src={payload.dataUrl} alt="프리뷰 이미지" className="tablet-preview-image"
              onClick={(e) => (e.currentTarget as HTMLImageElement).classList.toggle('tablet-preview-image--zoomed')} />
          </div>
        );
      }
      if (payload.kind === 'code') {
        return <pre className="tablet-preview-code"><code>{payload.content}</code></pre>;
      }
      if (payload.kind === 'docx') {
        return (
          <div className="tablet-preview-office">
            {payload.blocks.map((block, i) => {
              if ((block.kind === 'heading' || block.kind === 'paragraph') && typeof block.text === 'string') {
                if (block.kind === 'heading') return <h3 key={i} className="tablet-preview-docx-heading">{block.text}</h3>;
                return <p key={i} className="tablet-preview-docx-para">{block.text}</p>;
              }
              if (block.kind !== 'table' || !Array.isArray(block.rows)) return null;
              const rows = block.rows.filter((row): row is readonly string[] => Array.isArray(row));
              return <pre key={i} className="tablet-preview-code"><code>{rows.map((r) => r.join('\t')).join('\n')}</code></pre>;
            })}
          </div>
        );
      }
      if (payload.kind === 'xlsx') {
        return (
          <div className="tablet-preview-office">
            {payload.sheets.map((sheet) => (
              <section key={sheet.name} className="tablet-preview-xlsx-sheet">
                <h4 className="tablet-preview-docx-heading">{sheet.name}</h4>
                <div className="tablet-preview-xlsx-table-wrap">
                  <table className="tablet-preview-xlsx-table">
                    <tbody>
                      {(Array.isArray(sheet.rows) ? sheet.rows.filter((row): row is readonly string[] => Array.isArray(row)) : []).map((row, ri) => (
                        <tr key={ri}>{row.map((cell, ci) => <td key={ci}>{cell}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
        );
      }
      if (payload.kind === 'html') {
        return payload.url
          ? <iframe sandbox="allow-scripts" src={payload.url} title={payload.title} className="tablet-preview-html" />
          : <iframe sandbox="" srcDoc={payload.srcDoc ?? ''} title={payload.title} className="tablet-preview-html" />;
      }
      if (payload.kind === 'pdf') {
        return <iframe sandbox="" src={payload.blobUrl} title={payload.title} className="tablet-preview-pdf" />;
      }
      if (payload.kind === 'audio') {
        return <audio controls src={payload.blobUrl} className="tablet-preview-audio" />;
      }
      return null;
    })();

    const pane = (
      <>
        <div className="tablet-preview-bar">
          {(previewTitle || focus) && <span className="tablet-preview-bar-title" title={previewTitle}>{previewTitle || '프리뷰'}</span>}
          <button type="button" className="tablet-preview-expand-btn"
            aria-label="크게 보기"
            onClick={() => setPreviewModalOpen(true)}>
            ⛶ 크게 보기
          </button>
          {closeBtn}
        </div>
        {previewModalOpen && (payload.kind === 'html' || payload.kind === 'pdf' || payload.kind === 'audio') ? null : previewBody}
        {previewModalOpen && (
          <div className="tablet-preview-modal" role="dialog" aria-modal="true" aria-label="크게 보기"
            onKeyDown={(e) => { if (e.key === 'Escape') setPreviewModalOpen(false); }}>
            <div className="tablet-preview-modal-header">
              {previewTitle && <span className="tablet-preview-bar-title">{previewTitle}</span>}
              <button type="button" className="tablet-preview-modal-close"
                onClick={() => setPreviewModalOpen(false)}>닫기</button>
            </div>
            <div className="tablet-preview-modal-body">
              {previewBody}
            </div>
          </div>
        )}
      </>
    );
    return focus ? <div className="tablet-preview-stage">{pane}</div> : pane;
  };

  const renderEmulatorPane = (): ReactNode => (
    <div className="tablet-emulator-stage">
      <div className="tablet-preview-bar">
        <span className="tablet-preview-bar-title">📱 Android 에뮬레이터</span>
        <button type="button" className="tablet-preview-close-btn" aria-label="에뮬레이터 닫기" onClick={closeEmulatorFocus}>
          ✕ 에뮬레이터 닫기
        </button>
      </div>
      <div className="tablet-emulator-body">
        <p className="tablet-card">{props.emulator ?? '에뮬레이터 상태 정보 없음'}</p>
        <div className="tablet-actions">
          <button type="button" disabled={controlLocked || props.emulatorRunning || !props.onStartEmulatorMirror}
            onClick={props.onStartEmulatorMirror}>▶ 스트림 시작</button>
          <button type="button" disabled={controlLocked || !props.emulatorRunning || !props.onStopEmulatorMirror}
            onClick={props.onStopEmulatorMirror}>⏹ 중지</button>
        </div>
        {props.emulatorFrameUrl
          ? <img className="tablet-emulator-frame" src={props.emulatorFrameUrl} alt="집 PC 에뮬레이터 화면" />
          : props.emulatorRunning && <p className="tablet-card">첫 화면을 기다리는 중입니다.</p>}
        <div className="tablet-actions" role="group" aria-label="에뮬레이터 조작">
          {Object.entries(emulatorKeys).map(([key, label]) =>
            <button type="button" key={key} disabled={keysLocked}
              onClick={() => props.onEmulatorKey?.(key as keyof typeof emulatorKeys)}>{label}</button>)}
        </div>
        {props.emulatorRunning && props.emulatorMode === 'screencap' && <p>보기 전용 화면이라 조작할 수 없습니다.</p>}
      </div>
    </div>
  );

  return (
    <div ref={shellRef} className={`tablet-shell theme-${props.theme}`} data-dock-open={dockOpen ?? undefined}
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      data-dock-resizing={dockResizing || undefined}
      data-preview-focus={previewFocusActive || undefined} data-emulator-focus={emulatorFocusActive || undefined}>
      <header className="tablet-top">
        <strong>AI-Stro Tablet</strong>
        <span className="tablet-connection" data-connected={props.connected} data-state={pcStatus.kind}>{props.connectionLabel}</span>
        <span className="tablet-badge">{props.trust}</span>
        <span className="tablet-badge" data-commander={exclusive ? 'exclusive' : 'shared'} role="status">
          {exclusive ? `🔒 단독 제어 중${props.commanderHolderLabel ? ` · ${props.commanderHolderLabel}` : ''}` : '공동 제어'}
        </span>
        <div className="tablet-actions">
          <button type="button" onClick={() => props.onTheme(props.theme === 'paper' ? 'nocturne' : 'paper')}>
            {props.theme === 'paper' ? '☀️ Paper' : '🌙 Nocturne'}
          </button>
          <button type="button" disabled={controlLocked || props.commanderBusy || !props.onToggleCommander}
            onClick={props.onToggleCommander}>{exclusive ? '🤝 공동 제어로 전환' : '🔒 단독 제어'}</button>
          <button type="button" className="tablet-emulator-toggle" aria-pressed={emulatorFocusActive}
            onClick={toggleEmulatorFocus}>📱 에뮬레이터</button>
          <button type="button" aria-controls="tablet-dock" onClick={() => {
            setDockOpen(!(dockOpen ?? window.matchMedia('(min-width: 960px)').matches));
          }}>세션 관제</button>
        </div>
      </header>
      {pcStatus.showBanner && pcStatus.bannerText && (
        <div className="tablet-pc-offline-banner" role="status" aria-live="polite" data-tone={pcStatus.tone}>
          <span className="tablet-pc-offline-dot" aria-hidden="true" />
          <span className="tablet-pc-offline-text">{pcStatus.bannerText}</span>
          {props.onReconnect && (
            <button type="button" className="tablet-pc-offline-btn" onClick={props.onReconnect}>
              다시 연결
            </button>
          )}
        </div>
      )}
      {props.notice && <p className="tablet-notice" role="status">{props.notice}</p>}
      {props.onResumeSetup && (
        <div className="tablet-setup-resume" role="status" aria-label="Set-UP 세션 진행 중 안내">
          <span>Set-UP 세션 진행 중입니다.</span>
          <button type="button" onClick={props.onResumeSetup}>Set-UP으로 돌아가기</button>
        </div>
      )}
      <div className="tablet-layout">
        <nav className="tablet-rail" aria-label="원격 프로젝트">
          {projects.map((project) => {
            const pending = approvals.filter((item) => item.sessionId.startsWith(`${project.id}:`)).length;
            return <button type="button" key={project.id} title={project.name} aria-label={project.name}
              aria-current={project.id === props.projectId ? 'true' : undefined}
              onClick={() => props.onProject(project.id)}>
              <strong>{project.initials}</strong><small>🖥️원격</small>
              {pending > 0 && <small className="tablet-pending">승인 {pending}</small>}
            </button>;
          })}
          {props.onNewProject && (
            <button type="button" className="tablet-rail-add" title="새 프로젝트" aria-label="새 프로젝트"
              disabled={controlLocked} onClick={props.onNewProject}>+</button>
          )}
          <div className="tablet-rail-spacer" aria-hidden="true" />
          <button
            type="button"
            className="tablet-rail-gear"
            title="전역 설정"
            aria-label="전역 설정"
            aria-current={!focusActive && view === 'settings' ? 'page' : undefined}
            onClick={() => (focusActive ? leaveFocusForView('settings') : setView('settings'))}
          >
            <IconGear />
          </button>
        </nav>
        {sidebarCollapsed ? (
          <aside className="tablet-sidebar is-collapsed" aria-label="접힌 사이드바">
            <div className="tablet-strip" role="toolbar" aria-label="접힌 사이드바 도구 모음" aria-orientation="vertical">
              <button type="button" className="tablet-strip-btn tablet-strip-expand" aria-label="사이드바 펼치기" onClick={toggleSidebarCollapsed}>›</button>
              <button type="button" className="tablet-strip-btn" aria-label="2D 오피스" title={`2D 오피스 · 작업 중 ${workingCount}명`}
                aria-current={!focusActive && view === 'office' ? 'page' : undefined}
                onClick={() => (focusActive ? leaveFocusForView('office') : setView('office'))}><IconBoard /></button>
              <button type="button" className="tablet-strip-btn" aria-label="작업 트리" title="작업 트리"
                aria-current={!focusActive && view === 'tree' ? 'page' : undefined}
                onClick={() => (focusActive ? leaveFocusForView('tree') : setView('tree'))}><IconSession /></button>
              <span className="tablet-strip-sep" aria-hidden="true" />
              {[...headDesks, ...bodyDesks].map((desk) => (
                <button type="button" key={desk.id} className="tablet-strip-btn tablet-strip-session"
                  aria-label={`${desk.name} · ${CLI_SHORT[desk.cli ?? ''] ?? ''}`} title={`${desk.name} · ${badgeOf(desk).label}`}
                  aria-current={(view === 'chat' || focusActive) && desk.id === department ? 'page' : undefined}
                  onClick={() => selectChat(desk.id)}>
                  <span className="tablet-strip-initial">{CLI_SHORT[desk.cli ?? ''] ?? ''}</span>
                  <span className="tablet-status-dot" data-tone={badgeOf(desk).tone} aria-hidden="true" />
                </button>
              ))}
              <span className="tablet-strip-sep" aria-hidden="true" />
              <button type="button" className="tablet-strip-btn" aria-label={`통합 컨펌함 ${projectApprovals.length}건`} title={`통합 컨펌함 ${projectApprovals.length}건`}
                onClick={() => (focusActive ? leaveFocusForView('confirm') : setView('confirm'))}>
                <IconShield />
                {projectApprovals.length > 0 && <span className="tablet-strip-badge">{projectApprovals.length}</span>}
              </button>
              <button type="button" className="tablet-strip-btn" aria-label={away.active ? '자리비움 모드 ON' : '자리비움 모드 OFF'}
                aria-pressed={away.active} disabled={controlLocked || !props.onAwayMode} onClick={() => changeAway(toggleAwayMode(props.awayMode))}>🌙</button>
              <button type="button" className="tablet-strip-btn tablet-strip-estop" aria-label="긴급 정지"
                aria-pressed={props.estopActive ?? false} disabled={!props.connected} onClick={() => props.onEstop(true)}>■</button>
            </div>
          </aside>
        ) : (
        <aside className="tablet-sidebar" aria-label="부서·세션 사이드바">
          <div className="tablet-ws-head">
            <div className="tablet-ws-head-text">
              <span className="tablet-ws-name">{projectMeta.name}</span>
              {projectMeta.orgPreset && projectMeta.kitVersion && (
                <span className="tablet-ws-sub">프리셋 {projectMeta.orgPreset} · {projectMeta.kitVersion}</span>
              )}
            </div>
            {projectMeta.hasGit && <span className="tablet-ws-tag">git</span>}
            <button type="button" className="tablet-ws-collapse-btn" aria-label="사이드바 접기" onClick={toggleSidebarCollapsed}>‹</button>
          </div>
          <div className="tablet-nav-scroll">
            <div className="tablet-nav-section">
              <nav aria-label="관제 뷰">
                {controlViewIds.map((id) =>
                  <button type="button" key={id}
                    className={`tablet-nav-item${id === 'office' ? ' tablet-nav-office' : ''}`}
                    aria-current={!focusActive && view === id ? 'page' : undefined}
                    onClick={() => (focusActive ? leaveFocusForView(id) : setView(id))}>
                    <span className="tablet-nav-left">{views[id]}</span>
                    {id === 'office' && (
                      <span className="tablet-office-pill" data-active={workingCount > 0 || undefined}
                        data-on-gold={!focusActive && view === 'office' || undefined}>{workingCount}명 일함</span>
                    )}
                  </button>
                )}
              </nav>
            </div>
            {headDesks.length > 0 && (
            <div className="tablet-nav-section">
              <div className="tablet-nav-label"><span>지휘실 (Head)</span></div>
              <nav aria-label="Head 지휘실">
                {!actingNow && props.onTakeover && (
                  <button type="button" className="tablet-nav-takeover" disabled={controlLocked || props.failoverBusy}
                    onClick={props.onTakeover}>수동 권한대행 전환</button>
                )}
                {headDesks.map((desk, index) => (
                  <button type="button" key={desk.id}
                    aria-current={(view === 'chat' || focusActive) && desk.id === department ? 'page' : undefined}
                    title={`${desk.name} · ${badgeOf(desk).label}`}
                    aria-label={`${desk.name} · ${badgeOf(desk).label}`}
                    className="tablet-nav-item tablet-channel-btn"
                    onClick={() => selectChat(desk.id)}>
                    <span className="tablet-channel-left">
                      <span className="tablet-status-dot" data-tone={badgeOf(desk).tone} aria-hidden="true" />
                      <span className="tablet-channel-name">{desk.name}</span>
                      {actingNow && index === 0 && actingBadge && <span className="tablet-nav-acting">{actingBadge}</span>}
                    </span>
                    <span className="tablet-channel-tag">{CLI_SHORT[desk.cli ?? ''] ?? ''}</span>
                  </button>
                ))}
                {actingNow && props.onReturnOriginalRole && (
                  <button type="button" className="tablet-nav-return" disabled={controlLocked || props.failoverBusy}
                    onClick={props.onReturnOriginalRole}>원래 AI로 복귀</button>
                )}
              </nav>
            </div>
            )}
            {bodyDesks.length > 0 && (
            <div className="tablet-nav-section">
              <div className="tablet-nav-label">
                <span>실무 부서 (Body)</span>
                <span className="tablet-nav-count">{bodyDesks.length}</span>
              </div>
              <nav aria-label="실무 부서">
                {bodyDesks.map((desk) => (
                  <button type="button" key={desk.id}
                    aria-current={(view === 'chat' || focusActive) && desk.id === department ? 'page' : undefined}
                    title={`${desk.name} · ${badgeOf(desk).label}`}
                    aria-label={`${desk.name} · ${badgeOf(desk).label}`}
                    className="tablet-nav-item tablet-channel-btn"
                    onClick={() => selectChat(desk.id)}>
                    <span className="tablet-channel-left">
                      <span className="tablet-status-dot" data-tone={badgeOf(desk).tone} aria-hidden="true" />
                      <span className="tablet-channel-name">{desk.name}</span>
                    </span>
                    <span className="tablet-channel-tag">{CLI_SHORT[desk.cli ?? ''] ?? ''}</span>
                  </button>
                ))}
              </nav>
            </div>
            )}
            <div className="tablet-nav-section tablet-nav-ops">
              <div className="tablet-nav-label"><span>운영 · 관리</span></div>
              <nav aria-label="운영 관리">
                {opsViewIds.map((id) =>
                  <button type="button" key={id} className="tablet-nav-item"
                    aria-current={!focusActive && view === id ? 'page' : undefined}
                    onClick={() => (focusActive ? leaveFocusForView(id) : setView(id))}>
                    <span className="tablet-nav-left">
                      {id === 'confirm' && <IconShield />}
                      {id === 'library' && <IconMonitor />}
                      {id === 'settings' && <IconGear />}
                      {opsLabels[id]}
                    </span>
                    {id === 'confirm' && <span className="tablet-pill" data-tone={projectApprovals.length > 0 ? 'warn' : 'muted'}>{projectApprovals.length}</span>}
                    {id === 'library' && <span className="tablet-pill" data-tone="muted">{librarySlice.badgeLabel}</span>}
                  </button>
                )}
                {props.onOpenOrg && (
                  <button type="button" className="tablet-nav-item tablet-nav-org" onClick={props.onOpenOrg}>
                    <span className="tablet-nav-left"><IconBoard />조직 · 부서</span>
                    {(props.orgProposalCount ?? 0) > 0 && <span className="tablet-pill" data-tone="warn">{props.orgProposalCount}</span>}
                  </button>
                )}
              </nav>
            </div>
          </div>
          <div className="tablet-conductor-dock">
            <div className="tablet-quota-balance" aria-label="AI 잔여 한도">
              <div className="tablet-quota-header">
                <button type="button" className="tablet-quota-toggle" aria-expanded={!quotaCollapsed}
                  onClick={toggleQuotaCollapsed}>
                  <span aria-hidden="true">{quotaCollapsed ? '▸' : '▾'}</span> AI 잔여 한도
                </button>
                <span className="tablet-quota-tools">
                  <span className="tablet-quota-tag">{activeAiCount}-AI · {elapsedSince(props.probedAt ?? null)}</span>
                  <button type="button" className="tablet-quota-refresh" aria-label="AI 한도 새로고침" title="AI 한도 즉시 새로고침"
                    disabled={props.quotaProbing || !props.connected || !props.onRefreshQuota} onClick={props.onRefreshQuota}>↻</button>
                </span>
              </div>
            {!quotaCollapsed && (
              props.rawQuota
                ? (() => {
                    const rows = AI_KEYS.filter((k) => {
                      const snap = props.rawQuota![aiToCli(k)] as CliQuotaPayload | undefined;
                      return snap && snap.installed !== false;
                    });
                    if (!rows.length) return <span className="tablet-balance-off">한도 정보 없음</span>;
                    return (
                      <div className="tablet-balance-rows">
                        {rows.map((k) => {
                          const snapshot = props.rawQuota![aiToCli(k)] as CliQuotaPayload | undefined;
                          if (k === 'deepseek') {
                            const budgetPct = deepseekBudgetPct(snapshot);
                            if (budgetPct !== null) {
                              return (
                                <div className="tablet-balance-row" key={k}>
                                  <span className="tablet-balance-name">{PLAN_CATALOG[k].label}</span>
                                  <span className="tablet-balance-bars">
                                    <span className="tablet-balance-bar-line">
                                      <span className="tablet-balance-win-label">충전</span>
                                      <span className="tablet-balance-track">
                                        <span className={`fill-${k} ${pctClass(budgetPct)}`} />
                                      </span>
                                      <span className="tablet-balance-pct">{budgetPct}%</span>
                                    </span>
                                  </span>
                                </div>
                              );
                            }
                            return (
                              <div className="tablet-balance-row" key={k}>
                                <span className="tablet-balance-name">{PLAN_CATALOG[k].label}</span>
                                <span className="tablet-balance-line">{deepseekLine(snapshot)}</span>
                              </div>
                            );
                          }
                          const bars = balanceWindowBars(snapshot);
                          const noQuotaText = !snapshot ? '감지 전'
                            : snapshot.loggedIn === false ? '로그인 필요'
                            : '한도 정보 없음';
                          return (
                            <div className="tablet-balance-row" key={k}>
                              <span className="tablet-balance-name">{PLAN_CATALOG[k].label}</span>
                              {bars.length > 0 ? (
                                <span className="tablet-balance-bars">
                                  {bars.map((bar) => (
                                    <span className="tablet-balance-bar-line" key={bar.key}>
                                      <span className="tablet-balance-win-label">{bar.label}</span>
                                      <span className="tablet-balance-track">
                                        <span className={`fill-${k} ${pctClass(bar.pct)}${bar.key === 'weekly' || bar.key === 'monthly' ? ' is-secondary' : ''}`} />
                                      </span>
                                      <span className="tablet-balance-pct">{bar.pct}%</span>
                                    </span>
                                  ))}
                                </span>
                              ) : (
                                <span className="tablet-balance-off">{noQuotaText}</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()
                : (props.quota?.length
                    ? <div className="tablet-balance-rows">{props.quota.map((line) => <div key={line}>{line}</div>)}</div>
                    : <span className="tablet-balance-off">한도 정보 없음</span>)
            )}
            </div>
            <div className="tablet-away-row" data-on={away.active || undefined}>
              <div className="tablet-away-info">
                <span className="tablet-away-title">🌙 {away.active ? '자리비움 중' : '자리비움 모드'}</span>
                <span className="tablet-away-sub">{awaySub}</span>
                {away.active && away.source === 'manual' && (
                  <div className="tablet-timer-chips" role="group" aria-label="자리비움 종료 타이머">
                    {AWAY_TIMER_PRESETS.map((preset) => (
                      <button type="button" key={preset.id} className="tablet-timer-chip"
                        aria-pressed={awayPreset === preset.id} disabled={controlLocked || !props.onAwayMode}
                        onClick={() => changeAway(applyAwayPreset(props.awayMode, preset.id as AwayTimerPresetId))}>
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button type="button" role="switch" aria-checked={away.active} aria-label="자리비움 모드"
                className="tablet-away-switch" data-on={away.active || undefined}
                disabled={controlLocked || !props.onAwayMode} onClick={() => changeAway(toggleAwayMode(props.awayMode))}>
                {away.active ? 'ON' : 'OFF'}
              </button>
            </div>
            <button type="button" className="tablet-estop-full" aria-pressed={props.estopActive ?? false}
              disabled={!props.connected} onClick={() => props.onEstop(true)}>
              ■ 긴급 정지 (E-STOP)
            </button>
            {props.estopActive && (
              <button type="button" className="tablet-estop-full" aria-pressed="true"
                disabled={!props.connected} onClick={() => props.onEstop(false)}>
                ■ 긴급 정지 해제 (E-STOP)
              </button>
            )}
          </div>
        </aside>
        )}
        <main className="tablet-stage" data-view={previewFocusActive ? 'preview-focus' : emulatorFocusActive ? 'emulator-focus' : view}>
          {stageView && <h1>{stageView === 'chat' && department && target ? target.name : views[stageView]}</h1>}
          {previewFocusActive && renderPreviewPane(true)}
          {emulatorFocusActive && renderEmulatorPane()}
          {stageView === 'office' && (
            <Suspense fallback={<p className="tablet-card" role="status">오피스 화면을 불러오는 중…</p>}>
            <OfficeView
              sessions={sessions}
              chats={{}}
              states={states}
              quota={props.rawQuota ?? null}
              settings={DEFAULT_GLOBAL_SETTINGS}
              theme={props.theme}
              selectedKey={department ?? null}
              onSelect={selectDept}
              onOpenChat={selectChat}
              onOpenApprovals={() => setView('confirm')}
              confirmBoardItems={confirmItems}
              officeVisible={stageView === 'office'}
            />
            </Suspense>
          )}
          {stageView === 'chat' && renderChat(false)}
          {stageView === 'library' && (() => {
            const listed = librarySlice.entries;
            const formatOptions = collectPreviewFormatOptions(listed);
            const activeFormat = resolveActivePreviewFormat(listed, previewFormat);
            const filteredPreviews = filterPreviewsByFormat(listed, activeFormat);
            const previewLabels = formatDisambiguatedPreviewLabels(listed);
            return (
              <div className="tablet-library-view" aria-label="산출물 라이브러리">
                {librarySlice.hasMore && (
                  <p className="tablet-library-limit" role="note">
                    최신 {librarySlice.visibleCount}개 표시 중 (전체 {formatLibraryCount(librarySlice.totalCount)}개) · 이전 파일은 세션에 요청해 띄울 수 있어요
                  </p>
                )}
                {previews.length > 0 && (
                  <div className="tablet-format-filter" role="group" aria-label="산출물 파일 서식 필터">
                    <button type="button" aria-pressed={activeFormat === 'all'} onClick={() => setPreviewFormat('all')}>
                      전체 ({listed.length})
                    </button>
                    {formatOptions.map((option) => (
                      <button type="button" key={option.kind} aria-pressed={activeFormat === option.kind}
                        onClick={() => setPreviewFormat(option.kind)}>
                        {option.label} ({option.count})
                      </button>
                    ))}
                  </div>
                )}
                {previews.length === 0 && <p className="tablet-library-empty">표시할 산출물이 없습니다.</p>}
                {previews.length > 0 && filteredPreviews.length === 0 && <p>이 서식의 산출물이 없습니다. 다른 서식을 선택해 주세요.</p>}
                <div className="tablet-stack tablet-library-list">
                  {filteredPreviews.map((entry) => {
                    const location = entry.source.type === 'file' ? entry.source.path : entry.source.url;
                    const label = previewLabels.get(location) ?? location.split(/[\\/]/).filter(Boolean).at(-1);
                    return <button type="button" key={location} title={location} onClick={() => openPreviewEntry(entry, 'library')}>
                      {label} · {entry.source.kind}
                    </button>;
                  })}
                </div>
                {(props.previewPayload || props.previewDetail) && renderPreviewPane(false)}
              </div>
            );
          })()}
          {stageView === 'confirm' && (
            <div className="tablet-stack">
              {!projectApprovals.length && <p>대기 중인 승인이 없습니다.</p>}
              {projectApprovals.map((item) => {
                const needsOtp = props.trust === 'standard' || item.requiresTotp;
                return <form className="tablet-card" key={`${item.sessionId}:${item.approvalId}`}
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (readonly || !props.connected) return;
                    const otp = String(new FormData(event.currentTarget).get('otp') ?? '');
                    const submitter = (event.nativeEvent as SubmitEvent).submitter;
                    if (!(submitter instanceof HTMLButtonElement)) return;
                    if (needsOtp && !/^[0-9]{6}$/.test(otp)) return;
                    props.onApproval(item, submitter.value === 'deny' ? 'deny' : 'allow-once', otp);
                    event.currentTarget.reset();
                  }}>
                  <h2>{stripInternalBackendMarkers(item.title)}</h2>
                  <p>{stripInternalBackendMarkers(item.detail)}</p>
                  {readonly ? <p>열람 전용</p> : <>
                    {needsOtp ? (
                      <label>6자리 OTP <input name="otp" inputMode="numeric" autoComplete="one-time-code"
                        pattern="[0-9]{6}" maxLength={6} required /></label>
                    ) : <span className="tablet-badge">바로 승인</span>}
                    <div className="tablet-actions">
                      <button type="submit" value="deny" disabled={!props.connected}>거절</button>
                      <button type="submit" value="allow-once" disabled={!props.connected}>승인</button>
                    </div>
                  </>}
                </form>;
              })}
            </div>
          )}
          {stageView === 'settings' && (
            <div className="tablet-stack tablet-settings" aria-label="태블릿 설정">
              <section className="tablet-card" aria-label="클라이언트 설정">
                <h2>클라이언트 설정</h2>
                <div className="tablet-settings-row">
                  <span>테마</span>
                  <div className="tablet-actions">
                    <button type="button" aria-pressed={props.theme === 'nocturne'}
                      onClick={() => props.onTheme('nocturne')}>Nocturne 다크</button>
                    <button type="button" aria-pressed={props.theme === 'paper'}
                      onClick={() => props.onTheme('paper')}>Paper 라이트</button>
                  </div>
                </div>
                <div className="tablet-settings-row">
                  <span>새 메시지 자동 스크롤</span>
                  <button type="button" role="switch" aria-checked={autoScrollPref}
                    onClick={() => {
                      const next = !autoScrollPref;
                      setAutoScrollPref(next);
                      try { localStorage.setItem(AUTO_SCROLL_KEY, next ? 'on' : 'off'); } catch { /* 저장 불가 환경 무시 */ }
                    }}>{autoScrollPref ? 'ON' : 'OFF'}</button>
                </div>
                <dl className="tablet-settings-info">
                  <dt>연결 상태</dt><dd>{props.connectionLabel}</dd>
                  <dt>연결 경로</dt><dd>{props.connectionDetail ?? '-'}</dd>
                  <dt>신뢰 등급</dt><dd>{props.trust}</dd>
                  <dt>앱 버전</dt><dd>{TABLET_APP_VERSION}</dd>
                </dl>
                <div className="tablet-actions">
                  <button type="button" className="tablet-reconnect-btn" disabled={!props.onReconnect} onClick={props.onReconnect}>다시 연결</button>
                </div>
              </section>
              {(props.onOpenOrg || props.onNewProject) && (
                <section className="tablet-card" aria-label="프로젝트 · 조직 관리">
                  <h2>프로젝트 · 조직 관리</h2>
                  <div className="tablet-actions">
                    {props.onOpenOrg && <button type="button" onClick={props.onOpenOrg}>조직 · 부서 편집</button>}
                    {props.onNewProject && <button type="button" disabled={controlLocked} onClick={props.onNewProject}>새 프로젝트 만들기</button>}
                  </div>
                </section>
              )}
              {props.pcSettingsSlot ? <div className="tablet-settings-pc">{props.pcSettingsSlot}</div> : null}
              <section className="tablet-card" aria-label="푸시 알림 설정">
                <h2>푸시 알림</h2>
                {TABLET_PUSH_CATEGORY_ORDER.map((id) => {
                  const enabled = activePushCategories[id];
                  return (
                    <div className="tablet-settings-row" key={id}>
                      <span>{TABLET_PUSH_CATEGORY_LABEL[id]}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={TABLET_PUSH_CATEGORY_LABEL[id]}
                        onClick={() => togglePushCategory(id)}
                      >
                        {enabled ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  );
                })}
              </section>
              <section className="tablet-card" aria-label="Android 백그라운드 연결 유지">
                <h2>Android 백그라운드 연결 유지</h2>
                <div className="tablet-settings-row">
                  <span>백그라운드 연결 유지</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={activeKeepAlive}
                    aria-label="Android 백그라운드 연결 유지"
                    onClick={toggleKeepAlive}
                  >
                    {activeKeepAlive ? 'ON' : 'OFF'}
                  </button>
                </div>
                <p>화면이 꺼져도 목표 도달·컨펌 푸시를 바로 받습니다 · 배터리가 소폭 더 쓰일 수 있습니다</p>
              </section>
              <section className="tablet-card tablet-settings-logout" aria-label="계정 및 연결 해제">
                <h2>계정 및 연결 해제</h2>
                <p>집 PC 연결을 다시 시도하거나, 저장된 연결 정보를 지우고 다른 PC로 다시 로그인합니다.</p>
                <div className="tablet-actions">
                  <button type="button" className="tablet-reconnect-btn" disabled={!props.onReconnect} onClick={props.onReconnect}>다시 연결</button>
                  <button type="button" onClick={props.onDisconnect}>로그아웃 · 다른 PC 연결</button>
                </div>
              </section>
            </div>
          )}
          {stageView === 'tree' && props.ipc && props.projectId ? (
            <Suspense fallback={<p className="tablet-card" role="status">작업 나무를 불러오는 중…</p>}>
            <WorkTreeView
              projectId={props.projectId}
              ipc={props.ipc}
              onOpenHeadChat={() => selectChat()}
              onOpenAiChat={(ai) => { const desk = desks.find((d) => d.cli === ai); if (desk) selectChat(desk.id); }}
            />
            </Suspense>
          ) : stageView === 'tree' && (
            <ul className="tablet-stack" aria-label="집 PC 작업 대기열">
              {queue.map((task) => <li className="tablet-card" key={`${task.ai}:${task.taskId}`}>
                <strong>{task.title ?? task.taskId}</strong> · {task.ai} · {task.status}
              </li>)}
              {!queue.length && <li>표시할 작업이 없습니다.</li>}
            </ul>
          )}
        </main>
        <aside ref={dockRef} className="tablet-dock" id="tablet-dock" aria-label="세션 관제">
          <div
            className="tablet-dock-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="세션 관제 너비 조절 (더블 탭으로 기본 크기 복원)"
            aria-valuemin={TABLET_DOCK_MIN_WIDTH}
            aria-valuemax={TABLET_DOCK_MAX_WIDTH}
            aria-valuenow={focusActive ? (focusDockWidth ?? 340) : dockWidth}
            tabIndex={0}
            title="좌우로 드래그해 크기 조절 · 더블 클릭으로 기본 크기"
            onPointerDown={handleDockResizeStart}
            onPointerMove={handleDockResizeMove}
            onPointerUp={handleDockResizeEnd}
            onPointerCancel={handleDockResizeEnd}
            onDoubleClick={resetDockWidth}
            onKeyDown={handleDockResizeKeyDown}
          />
          {focusActive && (
            <nav aria-label="패널 탭">
              {(Object.entries(docks) as [Dock, string][]).map(([id, label]) => (
                <button type="button" key={id} aria-pressed={id === effectiveDock} onClick={() => setDock(id as Dock)}>{label}</button>
              ))}
            </nav>
          )}
          <div className="tablet-dock-content" data-dock={effectiveDock}>
            {effectiveDock === 'chat' && renderChat(true)}
            {effectiveDock === 'inspector' && (
              <div className="tablet-inspector">
                {target ? (
                  <div className="tablet-inspector-profile">
                    <svg width="38" height="38" viewBox="0 0 16 16" aria-hidden="true">
                      <PixelBot cli={target.cli ?? 'codex'}
                        tier={target.status === 'exhausted' ? 'exhausted' : 'fresh'}
                        working={target.status === 'running'} animated={false}
                        label={target.name} width={16} height={16} />
                    </svg>
                    <div className="tablet-inspector-meta">
                      <strong>{target.name}</strong>
                      <span className="tablet-badge">{rankLabels[target.role]}</span>
                      <span className="tablet-ai-label">{target.cliLabel ?? target.cli ?? ''}</span>
                      {renderStatus(target)}
                    </div>
                    {target.taskId && (
                      <div className="tablet-task-id">
                        <span>작업</span> <code>{target.taskId}</code>
                      </div>
                    )}
                    <div className="tablet-inspector-actions">
                      <button type="button" onClick={() => selectChat(target.id)}>채팅창 열기</button>
                      <button type="button" disabled={controlLocked}
                        onClick={() => void props.onInterrupt(target.id)}>응답 중단</button>
                      <button type="button" onClick={() => setView('confirm')}>승인함 열기</button>
                    </div>
                    {modelSplit && modelSplit.models.length > 0 && (() => {
                      const effectiveModel = selectedModel && modelSplit.models.some((m) => m.id === selectedModel)
                        ? selectedModel
                        : defaultModel;
                      const hasEfforts = modelSplit.efforts.length > 0;
                      const effectiveEffort = !hasEfforts
                        ? ''
                        : (selectedEffort && modelSplit.efforts.includes(selectedEffort) ? selectedEffort : defaultEffort);
                      return (
                        <div className="tablet-inspector-model">
                          <span className="tablet-sidebar-heading">모델 전환</span>
                          <div className="tablet-inspector-model-fields">
                            <label className="tablet-inspector-model-field">
                              <span className="tablet-inspector-model-label">모델</span>
                              <select
                                aria-label="부서 모델 선택"
                                value={effectiveModel}
                                disabled={controlLocked}
                                onChange={(e) => setSelectedModel(e.target.value)}
                              >
                                {modelSplit.models.map((m) => (
                                  <option key={m.id} value={m.id}>{m.label}</option>
                                ))}
                              </select>
                            </label>
                            <label className="tablet-inspector-model-field">
                              <span className="tablet-inspector-model-label">추론 수준</span>
                              <select
                                aria-label="추론 수준 선택"
                                value={effectiveEffort}
                                disabled={controlLocked || !hasEfforts}
                                onChange={(e) => setSelectedEffort(e.target.value)}
                              >
                                {hasEfforts ? (
                                  modelSplit.efforts.map((effort) => (
                                    <option key={effort} value={effort}>{effort}</option>
                                  ))
                                ) : (
                                  <option value="">기본값</option>
                                )}
                              </select>
                            </label>
                          </div>
                          <button
                            type="button"
                            disabled={controlLocked || !effectiveModel}
                            onClick={() => { if (effectiveModel) props.onSwitchModel?.(target.id, effectiveModel, effectiveEffort || null); }}
                          >
                            모델 전환
                          </button>
                        </div>
                      );
                    })()}
                  </div>
                ) : (
                  <p className="tablet-inspector-empty">부서를 선택하면 세부 정보가 표시됩니다.</p>
                )}
                <div className="tablet-inspector-memo">
                  <span className="tablet-sidebar-heading">아이디어 메모 ({memos.length})</span>
                  <div className="tablet-memo-form">
                    <textarea
                      aria-label="새 아이디어 메모"
                      rows={2}
                      maxLength={IDEA_MEMO_MAX_TEXT}
                      value={memoText}
                      placeholder="떠오른 아이디어를 적어 두세요 (Shift+Enter 줄바꿈)"
                      onChange={(e) => setMemoText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          submitMemo();
                        }
                      }}
                    />
                    <button type="button" disabled={!memoText.trim()} onClick={submitMemo}>추가</button>
                  </div>
                  {memoError && <p role="alert">{memoError}</p>}
                  {memos.length === 0 ? (
                    <p className="tablet-memo-empty">저장한 아이디어 메모가 없습니다.</p>
                  ) : (
                    <ul className="tablet-memo-list" aria-label="저장한 아이디어 메모">
                      {memos.map((memo) => (
                        <li key={memo.id} className="tablet-memo-item" data-done={memo.done || undefined}>
                          {editingMemoId === memo.id ? (
                            <>
                              <textarea className="tablet-memo-edit" aria-label="아이디어 메모 수정" rows={3}
                                maxLength={IDEA_MEMO_MAX_TEXT} value={editMemoText}
                                onChange={(e) => setEditMemoText(e.target.value)} />
                              <div className="tablet-actions">
                                <button type="button" disabled={!editMemoText.trim()}
                                  onClick={() => {
                                    commitMemos(editIdeaMemo(memosForProject(memoStoreRef.current, memoProjectId), memo.id, editMemoText));
                                    setEditingMemoId(null);
                                  }}>저장</button>
                                <button type="button" onClick={() => setEditingMemoId(null)}>취소</button>
                              </div>
                            </>
                          ) : (
                            <>
                              <label className="tablet-memo-check">
                                <input type="checkbox" checked={memo.done}
                                  aria-label={`완료: ${ideaMemoSummary(memo.text)}`}
                                  onChange={() => commitMemos(toggleIdeaMemo(memosForProject(memoStoreRef.current, memoProjectId), memo.id))} />
                                <span className="tablet-memo-text">{memo.text}</span>
                              </label>
                              {memo.sentAt && <span className="tablet-badge">전달됨</span>}
                              <div className="tablet-actions">
                                <button type="button" disabled={controlLocked || !memoHead}
                                  onClick={() => { void sendMemoToHead(memo.id, memo.text); }}>Head에게 보내기</button>
                                <button type="button"
                                  onClick={() => { setEditingMemoId(memo.id); setEditMemoText(memo.text); }}>수정</button>
                                <button type="button"
                                  onClick={() => commitMemos(deleteIdeaMemo(memosForProject(memoStoreRef.current, memoProjectId), memo.id))}>삭제</button>
                              </div>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
