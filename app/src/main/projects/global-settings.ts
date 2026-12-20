import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AwayModeSettings, GlobalAppSettings, IpcInvokeMap } from '../../../contracts/ipc-channels';
import type { AwayTransition } from '../away/away-monitor';
import { sanitizeDefaultGlobalPermissionMode } from '../failover/full-access-guard';
import {
  DEFAULT_AUTO_DISPATCH,
  DEFAULT_CLAUDE_CODE_MODE,
  DEFAULT_HEAD_FAILOVER_SETTINGS,
  DEFAULT_OFFICE_SEASON_MODE,
  DEFAULT_PERMISSION_MODE,
  DEFAULT_QUOTA_POLL_INTERVAL_SEC,
  DEFAULT_SAFETY_CLASSIFIER_ENABLED,
  GLOBAL_SETTINGS_SCHEMA,
} from '../ipc/schemas';
import { writeFileAtomically } from './atomic-file';

export interface GlobalSettingsOptions {
  readonly userDataDir: string;
  readonly defaultProjectsDir?: string;
  readonly onError?: (error: unknown) => void;
  readonly onThemeChanged?: (theme: GlobalAppSettings['theme']) => void;
  readonly onAwayModeChanged?: (settings: AwayModeSettings) => void;
}

const pendingWrites = new Map<string, Promise<unknown>>();
/** Windows/OneDrive가 파일 핸들을 잠시 점유할 때의 읽기 재시도 코드와 대기 간격(ms). */
const TRANSIENT_READ_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const READ_RETRY_MS = [40, 120, 240] as const;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

function errorCode(error: unknown): string | null {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' ? code : null;
}

function validThresholds(settings: GlobalAppSettings): boolean {
  return settings.quotaOverheatedMaxPct <= settings.quotaTiredMaxPct;
}

function normalizePlanOverrides(settings: GlobalAppSettings): GlobalAppSettings {
  const { planOverrides, ...rest } = settings;
  const specified = Object.entries(planOverrides ?? {}).filter(([, plan]) => plan !== undefined);
  return specified.length === 0 ? rest : { ...rest, planOverrides: Object.fromEntries(specified) };
}

function sanitizePermission(settings: GlobalAppSettings): GlobalAppSettings {
  const mode = sanitizeDefaultGlobalPermissionMode(settings.defaultPermissionMode);
  return mode === settings.defaultPermissionMode ? settings : { ...settings, defaultPermissionMode: mode };
}

export function createGlobalSettings(options: GlobalSettingsOptions) {
  const file = path.resolve(options.userDataDir, 'settings.json');
  const fileKey = process.platform === 'win32' ? file.toLowerCase() : file;
  const defaults: GlobalAppSettings = {
    theme: 'nocturne', defaultStartView: 'office', officeTimeMode: 'auto', officeAnimation: '2fps',
    officeSeasonMode: DEFAULT_OFFICE_SEASON_MODE,
    // TASK-221(DEC-324 · Q-229): 이름표 숨김 기본값은 둘 다 false(표시). 스키마 기본값과 같다.
    officeHideBotNames: false,
    officeHideRoomNames: false,
    defaultPermissionMode: DEFAULT_PERMISSION_MODE,
    safetyClassifierEnabled: DEFAULT_SAFETY_CLASSIFIER_ENABLED,
    claudeCodeMode: DEFAULT_CLAUDE_CODE_MODE,
    headFailover: { ...DEFAULT_HEAD_FAILOVER_SETTINGS, candidatePriority: [...DEFAULT_HEAD_FAILOVER_SETTINGS.candidatePriority] },
    autoDispatch: DEFAULT_AUTO_DISPATCH,
    quotaPollIntervalSec: DEFAULT_QUOTA_POLL_INTERVAL_SEC,
    quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15, allowAutoRecommendHighCost: false,
    fallbackPlans: { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'disabled' },
    notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true },
    defaultProjectsDir: options.defaultProjectsDir ?? '', terminalFontSize: 14,
  };

  function reportError(error: unknown): void {
    try { options.onError?.(error); } catch { /* 오류 보고 콜백 실패가 읽기·저장 결과를 덮지 않는다. */ }
  }

  type Loaded = { readonly settings: GlobalAppSettings; readonly locked: boolean };

  /** 설정 파일을 읽는다. 일시 잠금(EBUSY/EPERM/EACCES)은 백오프 재시도하고, 끝까지 잠겨 있으면 locked로 표시한다. */
  async function load(): Promise<Loaded> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const stored = JSON.parse(await readFile(file, 'utf8')) as unknown;
        const parsed = GLOBAL_SETTINGS_SCHEMA.safeParse(stored);
        if (parsed.success && validThresholds(parsed.data)) {
          return { settings: sanitizePermission(normalizePlanOverrides(parsed.data)), locked: false };
        }
        return { settings: structuredClone(defaults), locked: false };
      } catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT') return { settings: structuredClone(defaults), locked: false };
        if (code !== null && TRANSIENT_READ_CODES.has(code) && attempt < READ_RETRY_MS.length) {
          await wait(READ_RETRY_MS[attempt]!);
          continue;
        }
        reportError(error);
        // 잠금 때문에 읽지 못한 파일을 빈 기본값으로 덮어쓰지 않도록 호출부에 알린다.
        return { settings: structuredClone(defaults), locked: code !== null && TRANSIENT_READ_CODES.has(code) };
      }
    }
  }

  async function read(): Promise<IpcInvokeMap['settings:global-read']['response']> {
    return { settings: (await load()).settings };
  }

  type Update = IpcInvokeMap['settings:global-update'];
  function enqueueUpdate(patchFor: (settings: GlobalAppSettings) => Partial<GlobalAppSettings> | undefined): Promise<Update['response']> {
    const previous = pendingWrites.get(fileKey) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const loaded = await load();
      const { settings } = loaded;
      const patch = patchFor(settings);
      if (patch === undefined) return { ok: true, settings, error: null };
      if (loaded.locked) {
        return { ok: false, settings, error: '전역 설정 파일이 잠겨 있어 저장하지 못했습니다. 잠시 후 다시 시도하세요.' };
      }
      const merged = { ...settings, ...patch };
      const parsed = GLOBAL_SETTINGS_SCHEMA.safeParse({
        ...merged,
        defaultPermissionMode: sanitizeDefaultGlobalPermissionMode(merged.defaultPermissionMode),
      });
      if (!parsed.success || !validThresholds(parsed.data)) {
        return { ok: false, settings, error: '전역 설정 값을 확인하세요.' };
      }
      const normalized = sanitizePermission(normalizePlanOverrides(parsed.data));
      try {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFileAtomically(file, `${JSON.stringify(normalized, null, 2)}\n`);
      } catch (error) {
        reportError(error);
        return { ok: false, settings, error: '전역 설정을 저장하지 못했습니다.' };
      }
      // 파일 저장은 끝났으므로 알림 콜백의 예외가 저장 실패로 보고되지 않게 격리한다.
      if (normalized.awayMode !== undefined && JSON.stringify(settings.awayMode) !== JSON.stringify(normalized.awayMode)) {
        try { options.onAwayModeChanged?.(normalized.awayMode); } catch (error) { reportError(error); }
      }
      try { options.onThemeChanged?.(normalized.theme); } catch (error) { reportError(error); }
      return { ok: true, settings: normalized, error: null };
    });
    pendingWrites.set(fileKey, next);
    void next.finally(() => {
      if (pendingWrites.get(fileKey) === next) pendingWrites.delete(fileKey);
    }).catch(() => undefined);
    return next;
  }

  return {
    read,
    update: ({ patch }: Update['request']) => enqueueUpdate(() => patch),
    updateAway: (transition: AwayTransition) => enqueueUpdate(settings => {
      const awayMode = transition(settings.awayMode);
      return awayMode === undefined ? undefined : { awayMode };
    }),
  };
}
