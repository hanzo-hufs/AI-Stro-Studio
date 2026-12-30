export interface RemotePushEvent {
  channel: string;
  seq?: number;
  hostId?: string;
  payload?: unknown;
}

interface LocalNotifications {
  createChannel(channel: { id: string; name: string; importance: 3 | 5 }): Promise<void>;
  schedule(options: { notifications: { id: number; title: string; body: string; channelId: string }[] }): Promise<void>;
  checkPermissions?: () => Promise<{ display?: string }>;
  requestPermissions?: () => Promise<{ display?: string }>;
}

export type AndroidNotificationPermission = 'granted' | 'denied' | 'prompt' | 'unsupported';

/** Android 13+ 첫 연결에서 알림 권한을 확인하고, 아직 묻지 않았으면 한 번 요청한다. */
export async function ensureAndroidNotificationPermission(
  plugin: Pick<LocalNotifications, 'checkPermissions' | 'requestPermissions'> | undefined,
): Promise<AndroidNotificationPermission> {
  if (!plugin || typeof plugin.checkPermissions !== 'function') return 'unsupported';
  try {
    const current = await plugin.checkPermissions();
    if (current?.display === 'granted') return 'granted';
    if (current?.display === 'denied') return 'denied';
    if (typeof plugin.requestPermissions !== 'function') {
      return current?.display === 'prompt' ? 'prompt' : 'unsupported';
    }
    const next = await plugin.requestPermissions();
    if (next?.display === 'granted') return 'granted';
    if (next?.display === 'denied') return 'denied';
    return 'prompt';
  } catch {
    return 'unsupported';
  }
}

export const PUSH_TITLE_MAX = 80;
export const PUSH_BODY_MAX = 240;
export const PUSH_CATEGORY_STORAGE_KEY = 'aistro.pushCategoryPreferences.v1';

export type PushChannelId = 'aistro_urgent' | 'aistro_updates';

export const PUSH_CATEGORY_META = {
  confirm: { label: '컨펌 · 승인 · 선택 카드 요청', defaultEnabled: true, channelId: 'aistro_urgent' },
  milestone: { label: '목표 도달 · 단계 완료', defaultEnabled: true, channelId: 'aistro_updates' },
  taskDone: { label: '개별 작업 완료 · 보고 도착', defaultEnabled: true, channelId: 'aistro_updates' },
  error: { label: '오류 · 차단 · 긴급 정지', defaultEnabled: true, channelId: 'aistro_urgent' },
  headDirect: { label: 'Head 직접 알림 · 브리핑', defaultEnabled: true, channelId: 'aistro_updates' },
  updates: { label: '앱 업데이트 · 시스템 소식', defaultEnabled: false, channelId: 'aistro_updates' },
} as const;

export type PushCategoryId = keyof typeof PUSH_CATEGORY_META;

export interface PushCategoryPreferences {
  readonly confirm: boolean;
  readonly milestone: boolean;
  readonly taskDone: boolean;
  readonly error: boolean;
  readonly headDirect: boolean;
  readonly updates: boolean;
}

export interface LegacyMobilePushPreferences {
  readonly approvals?: boolean;
  readonly taskDone?: boolean;
  readonly errors?: boolean;
}

export interface PushPreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultPushCategoryPreferences(): PushCategoryPreferences {
  return {
    confirm: PUSH_CATEGORY_META.confirm.defaultEnabled,
    milestone: PUSH_CATEGORY_META.milestone.defaultEnabled,
    taskDone: PUSH_CATEGORY_META.taskDone.defaultEnabled,
    error: PUSH_CATEGORY_META.error.defaultEnabled,
    headDirect: PUSH_CATEGORY_META.headDirect.defaultEnabled,
    updates: PUSH_CATEGORY_META.updates.defaultEnabled,
  };
}

function pickBool(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === 'boolean' ? value : undefined;
}

/** 기존 3키(`approvals`/`taskDone`/`errors`)를 6카테고리로 옮긴다. 새 키가 있으면 그 값을 유지한다. */
export function normalizePushCategoryPreferences(raw: unknown): PushCategoryPreferences {
  const defaults = defaultPushCategoryPreferences();
  if (!raw || typeof raw !== 'object') return defaults;
  const record = raw as Record<string, unknown>;
  return {
    confirm: pickBool(record, 'confirm') ?? pickBool(record, 'approvals') ?? defaults.confirm,
    milestone: pickBool(record, 'milestone') ?? defaults.milestone,
    taskDone: pickBool(record, 'taskDone') ?? defaults.taskDone,
    error: pickBool(record, 'error') ?? pickBool(record, 'errors') ?? defaults.error,
    headDirect: pickBool(record, 'headDirect') ?? defaults.headDirect,
    updates: pickBool(record, 'updates') ?? defaults.updates,
  };
}

export function toLegacyPushPreferences(prefs: PushCategoryPreferences): {
  approvals: boolean;
  taskDone: boolean;
  errors: boolean;
} {
  return { approvals: prefs.confirm, taskDone: prefs.taskDone, errors: prefs.error };
}

/** 제어되는 기존 3키를 6카테고리 위에 덮는다. 나머지 카테고리는 `base`를 유지한다. */
export function overlayLegacyPushPreferences(
  base: PushCategoryPreferences,
  legacy: { readonly approvals: boolean; readonly taskDone: boolean; readonly errors: boolean },
): PushCategoryPreferences {
  return normalizePushCategoryPreferences({
    ...base,
    confirm: legacy.approvals,
    taskDone: legacy.taskDone,
    error: legacy.errors,
  });
}

function preferenceStorage(storage?: PushPreferenceStorage | null): PushPreferenceStorage | null {
  if (storage) return storage;
  try {
    const candidate = globalThis.localStorage;
    if (!candidate || typeof candidate.getItem !== 'function' || typeof candidate.setItem !== 'function') return null;
    return candidate;
  } catch {
    return null;
  }
}

export function readPushCategoryPreferences(storage?: PushPreferenceStorage | null): PushCategoryPreferences {
  const target = preferenceStorage(storage);
  if (!target) return defaultPushCategoryPreferences();
  try {
    const raw = target.getItem(PUSH_CATEGORY_STORAGE_KEY);
    if (!raw) return defaultPushCategoryPreferences();
    return normalizePushCategoryPreferences(JSON.parse(raw) as unknown);
  } catch {
    return defaultPushCategoryPreferences();
  }
}

export function writePushCategoryPreferences(
  prefs: PushCategoryPreferences,
  storage?: PushPreferenceStorage | null,
): void {
  const target = preferenceStorage(storage);
  if (!target) return;
  try {
    target.setItem(PUSH_CATEGORY_STORAGE_KEY, JSON.stringify(normalizePushCategoryPreferences(prefs)));
  } catch {
    // 비공개 모드·용량 초과는 알림 설정을 막지 않는다.
  }
}

export interface MobilePushDependencies {
  localNotifications?: LocalNotifications;
  showWebNotification?: (title: string, options: NotificationOptions) => void | boolean;
  now?: () => number;
  cooldownMs?: number;
  hostId?: string;
  maxRecentEntries?: number;
  getPreferences?: () => PushCategoryPreferences | LegacyMobilePushPreferences;
}

export const MAX_RECENT_PUSH_ENTRIES = 256;

const PUSH_MESSAGES = {
  'gate:opened': { body: '확인이 필요한 승인 요청이 있습니다. 메인 PC에서도 승인을 확인해 주세요.', category: 'confirm' },
  'approval.requested': { body: '채팅에서 승인을 요청했습니다.', category: 'confirm' },
  'head:review-queued': { body: '검토할 작업이 대기 중입니다.', category: 'taskDone' },
  'chat:blocker-ping-changed': { body: '작업 차단 상태가 변경되었습니다.', category: 'error' },
  'chain:estop-state': { body: '비상 정지 상태가 변경되었습니다.', category: 'error' },
} as const;

const HEAD_NOTIFY_CHANNEL = 'push:head-notify';
const CATEGORY_IDS = Object.keys(PUSH_CATEGORY_META) as PushCategoryId[];

function isApproval(value: unknown): boolean {
  return value !== null && typeof value === 'object' && 'type' in value && value.type === 'approval.requested';
}

function pushKind({ channel, payload }: RemotePushEvent): keyof typeof PUSH_MESSAGES | undefined {
  if (channel === 'chat:event') {
    if (isApproval(payload)) return 'approval.requested';
    if (payload && typeof payload === 'object' && 'events' in payload && Array.isArray(payload.events) &&
        payload.events.some(isApproval)) return 'approval.requested';
    return undefined;
  }
  switch (channel) {
    case 'gate:opened':
    case 'head:review-queued':
    case 'chat:blocker-ping-changed':
    case 'chain:estop-state':
      return channel;
  }
}

function isPushCategoryId(value: unknown): value is PushCategoryId {
  return typeof value === 'string' && CATEGORY_IDS.includes(value as PushCategoryId);
}

function clipText(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}

interface PushRoute {
  readonly category: PushCategoryId;
  readonly title: string;
  readonly body: string;
  readonly dedupeKind: string;
}

function resolveHeadNotify(payload: unknown): PushRoute | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  if (!isPushCategoryId(record.category)) return undefined;
  if (typeof record.title !== 'string' || typeof record.body !== 'string') return undefined;
  const title = clipText(redactPushText(record.title).trim(), PUSH_TITLE_MAX);
  const body = clipText(redactPushText(record.body).trim(), PUSH_BODY_MAX);
  if (!title || !body) return undefined;
  return {
    category: record.category,
    title,
    body,
    dedupeKind: `${HEAD_NOTIFY_CHANNEL}:${record.category}`,
  };
}

function resolvePushRoute(event: RemotePushEvent): PushRoute | undefined {
  if (event.channel === HEAD_NOTIFY_CHANNEL) return resolveHeadNotify(event.payload);
  const kind = pushKind(event);
  if (!kind) return undefined;
  const message = PUSH_MESSAGES[kind];
  return {
    category: message.category,
    title: 'AI-Stro Remote',
    body: redactPushText(message.body),
    dedupeKind: kind,
  };
}

export function redactPushText(text: string): string {
  return text
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[마스킹]')
    .replace(
      /\b(?:sk_(?:live|test)_[A-Za-z0-9]+|sk-[\w-]+|AIza[\w-]+|gh[pousr]_[\w-]+|github_pat_[\w-]+|xox[baprs]-[A-Za-z0-9-]+|AKIA[0-9A-Z]{16}|glpat-[A-Za-z0-9_-]+|SG\.[A-Za-z0-9_-]{16,}(?:\.[A-Za-z0-9_-]+)?)\b/g,
      '[마스킹]',
    )
    .replace(/\b(Bearer)\s+[\w.+/~=-]+/gi, '$1 [마스킹]')
    .replace(
      /(["']?[A-Za-z0-9_-]*(?:secret|token|key|credential|password|passwd|jwt)[A-Za-z0-9_-]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1[마스킹]',
    );
}

function showBrowserNotification(title: string, options: NotificationOptions): boolean {
  if (typeof globalThis.Notification !== 'function' || globalThis.Notification.permission !== 'granted') return false;
  new globalThis.Notification(title, options);
  return true;
}

function categoryEnabled(
  getPreferences: MobilePushDependencies['getPreferences'],
  category: PushCategoryId,
): boolean {
  if (!getPreferences) return true;
  return normalizePushCategoryPreferences(getPreferences())[category];
}

export function createMobilePushRouter(deps: MobilePushDependencies = {}) {
  const {
    localNotifications,
    showWebNotification = showBrowserNotification,
    now = Date.now,
    cooldownMs = 15_000,
    hostId: defaultHostId,
    maxRecentEntries = MAX_RECENT_PUSH_ENTRIES,
    getPreferences,
  } = deps;
  const recentCap = Math.max(1, Math.floor(maxRecentEntries));
  const recent = new Map<string, number>();
  const pending = new Set<string>();
  let channels: Promise<void> | undefined;
  let nextId = Date.now() % 2_147_483_647;

  function recordRecent(key: string, sentAt: number): void {
    recent.delete(key);
    while (recent.size >= recentCap) {
      const oldest = recent.keys().next();
      if (oldest.done) break;
      recent.delete(oldest.value);
    }
    recent.set(key, sentAt);
  }

  return {
    async handleEvent(event: RemotePushEvent): Promise<boolean> {
      const route = resolvePushRoute(event);
      if (!route || !categoryEnabled(getPreferences, route.category)) return false;
      const scopeHostId = event.hostId ?? defaultHostId ?? '';
      const key = JSON.stringify([scopeHostId, route.dedupeKind, event.seq]);
      const time = now();
      for (const [item, sentAt] of recent) {
        if (time - sentAt >= cooldownMs) recent.delete(item);
      }
      if (recent.has(key) || pending.has(key)) return false;

      const title = route.title;
      const body = route.body;
      const channelId = PUSH_CATEGORY_META[route.category].channelId;
      pending.add(key);
      try {
        if (localNotifications) {
          channels ??= Promise.all([
            localNotifications.createChannel({ id: 'aistro_urgent', name: '긴급 승인', importance: 5 }),
            localNotifications.createChannel({ id: 'aistro_updates', name: '작업 알림', importance: 3 }),
          ]).then(() => undefined).catch((error: unknown) => { channels = undefined; throw error; });
          await channels;
          nextId = nextId % 2_147_483_647 + 1;
          await localNotifications.schedule({
            notifications: [{ id: nextId, title, body, channelId }],
          });
        } else if (showWebNotification(title, { body, tag: key }) === false) {
          return false;
        }
        recordRecent(key, now());
        return true;
      } finally {
        pending.delete(key);
      }
    },
  };
}
