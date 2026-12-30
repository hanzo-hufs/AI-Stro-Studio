/**
 * TASK-594 · DEC-625 · Q-414: 2안 — 태블릿·모바일 공용 원격 PC 안전 설정.
 * `settings:global-read` 조회 + `settings:global-update` 안전 필드 패치. DEC-33 인라인 style= 0건.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AwayModeSettings,
  DesignLexiconPackId,
  GlobalAppSettings,
  HeadFailoverSettings,
  IpcInvokeMap,
  OfficeSeasonMode,
  OfficeTimeMode,
} from '../../../../contracts/ipc-channels';
import { resolveAwayMode } from '../../logic/away';
import { resolveFailoverSettings } from '../../logic/failover';
import { TIME_MODE_OPTIONS } from '../../logic/office';
import { seasonOptions } from '../../logic/office-season';
import {
  DEFAULT_GLOBAL_SETTINGS,
  resolveExperimentalDesignLexicon,
  resolveExperimentalDesignLexiconPacks,
} from '../../logic/settings';
import { DesignLexiconPackPicker } from '../design-lexicon/DesignLexiconPackPicker';
import '../../styles/v22-remote-pc-settings.css';

export type RemotePcSettingsChannel = 'settings:global-read' | 'settings:global-update';

export type RemotePcSettingsInvoke = <C extends RemotePcSettingsChannel>(
  channel: C,
  req: IpcInvokeMap[C]['request'],
) => Promise<IpcInvokeMap[C]['response']>;

export interface RemotePcSettingsSectionProps {
  readonly invoke: RemotePcSettingsInvoke;
  readonly connected: boolean;
  readonly readOnly?: boolean;
  /** settings:global-read 또는 settings:global-update 성공 시 최신 설정을 상위로 전달한다. */
  readonly onSettingsUpdated?: (next: GlobalAppSettings) => void;
}

type FeedbackKind = 'idle' | 'busy' | 'ok' | 'err';

const POLL_MIN = 60;
const POLL_MAX = 900;
const TIRED_MIN = 5;
const TIRED_MAX = 60;
const HOT_MIN = 1;
const HOT_MAX = 40;
const DEFAULT_POLL_SEC = 180;

const THEME_OPTIONS: readonly { readonly id: GlobalAppSettings['theme']; readonly label: string }[] = [
  { id: 'nocturne', label: 'Nocturne' },
  { id: 'paper', label: 'Paper' },
];

const ANIMATION_OPTIONS: readonly { readonly id: GlobalAppSettings['officeAnimation']; readonly label: string }[] = [
  { id: '2fps', label: '2fps' },
  { id: 'static', label: '정지' },
];

const NOTIFICATION_TOGGLES: readonly {
  readonly key: keyof GlobalAppSettings['notifications'];
  readonly label: string;
}[] = [
  { key: 'onApproval', label: '승인 대기 알림' },
  { key: 'onReportComplete', label: '보고서 완료 알림' },
  { key: 'onQuotaAlert', label: '한도 경보 알림' },
];

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function clampQuotaPair(tired: number, overheated: number): { readonly tired: number; readonly overheated: number } {
  const nextTired = clampInt(tired, TIRED_MIN, TIRED_MAX, DEFAULT_GLOBAL_SETTINGS.quotaTiredMaxPct);
  let nextHot = clampInt(overheated, HOT_MIN, HOT_MAX, DEFAULT_GLOBAL_SETTINGS.quotaOverheatedMaxPct);
  if (nextHot >= nextTired) nextHot = Math.max(HOT_MIN, Math.min(HOT_MAX, nextTired - 1));
  return { tired: nextTired, overheated: nextHot };
}

function feedbackClass(kind: FeedbackKind): string {
  if (kind === 'ok') return 'rpc-settings-status is-ok';
  if (kind === 'err') return 'rpc-settings-status is-err';
  if (kind === 'busy') return 'rpc-settings-status is-busy';
  return 'rpc-settings-status';
}

export function RemotePcSettingsSection({
  invoke,
  connected,
  readOnly = false,
  onSettingsUpdated,
}: RemotePcSettingsSectionProps) {
  const invokeRef = useRef(invoke);
  invokeRef.current = invoke;
  const onSettingsUpdatedRef = useRef(onSettingsUpdated);
  onSettingsUpdatedRef.current = onSettingsUpdated;
  const [settings, setSettings] = useState<GlobalAppSettings>(DEFAULT_GLOBAL_SETTINGS);
  const [pollDraft, setPollDraft] = useState(String(DEFAULT_GLOBAL_SETTINGS.quotaPollIntervalSec ?? DEFAULT_POLL_SEC));
  const [tiredDraft, setTiredDraft] = useState(String(DEFAULT_GLOBAL_SETTINGS.quotaTiredMaxPct));
  const [hotDraft, setHotDraft] = useState(String(DEFAULT_GLOBAL_SETTINGS.quotaOverheatedMaxPct));
  const [feedback, setFeedback] = useState<{ readonly kind: FeedbackKind; readonly text: string }>({
    kind: 'idle',
    text: '',
  });

  const locked = readOnly || !connected || feedback.kind === 'busy';

  const applyLocal = useCallback((next: GlobalAppSettings) => {
    setSettings(next);
    setPollDraft(String(next.quotaPollIntervalSec ?? DEFAULT_POLL_SEC));
    setTiredDraft(String(next.quotaTiredMaxPct));
    setHotDraft(String(next.quotaOverheatedMaxPct));
    onSettingsUpdatedRef.current?.(next);
  }, []);

  const load = useCallback(async () => {
    if (!connected) return;
    setFeedback({ kind: 'busy', text: '불러오는 중…' });
    try {
      const res = await invokeRef.current('settings:global-read', {});
      applyLocal(res.settings);
      setFeedback({ kind: 'idle', text: '' });
    } catch {
      setFeedback({ kind: 'err', text: '설정을 불러오지 못했습니다.' });
    }
  }, [applyLocal, connected]);

  useEffect(() => {
    void load();
  }, [load]);

  const savePatch = useCallback(async (patch: Partial<GlobalAppSettings>, okText = '저장했습니다.') => {
    if (locked) return;
    setFeedback({ kind: 'busy', text: '저장 중…' });
    try {
      const res = await invokeRef.current('settings:global-update', { patch });
      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.error ?? '저장에 실패했습니다.' });
        return;
      }
      applyLocal(res.settings);
      setFeedback({ kind: 'ok', text: okText });
    } catch {
      setFeedback({ kind: 'err', text: '저장에 실패했습니다.' });
    }
  }, [applyLocal, locked]);

  const away = resolveAwayMode(settings.awayMode);
  const failover = resolveFailoverSettings(settings.headFailover);
  const lang = settings.language === 'en' ? 'en' : 'ko';
  const designLexiconEnabled = resolveExperimentalDesignLexicon(settings);
  const designLexiconPacks = resolveExperimentalDesignLexiconPacks(settings);

  const patchAway = (active: boolean) => {
    const next: AwayModeSettings = {
      ...away,
      active,
      source: 'manual',
      expiresAt: active ? away.expiresAt : null,
      updatedAt: new Date().toISOString(),
    };
    void savePatch({ awayMode: next });
  };

  const patchFailover = (enabled: boolean) => {
    const next: HeadFailoverSettings = { ...failover, enabled };
    void savePatch({ headFailover: next });
  };

  const patchNotification = (key: keyof GlobalAppSettings['notifications'], value: boolean) => {
    void savePatch({ notifications: { ...settings.notifications, [key]: value } });
  };

  const commitPoll = () => {
    const next = clampInt(Number(pollDraft), POLL_MIN, POLL_MAX, settings.quotaPollIntervalSec ?? DEFAULT_POLL_SEC);
    setPollDraft(String(next));
    if (next !== (settings.quotaPollIntervalSec ?? DEFAULT_POLL_SEC)) {
      void savePatch({ quotaPollIntervalSec: next }, '한도 조회 주기를 저장했습니다.');
    }
  };

  const commitQuota = (tiredRaw: string, hotRaw: string) => {
    const pair = clampQuotaPair(Number(tiredRaw), Number(hotRaw));
    setTiredDraft(String(pair.tired));
    setHotDraft(String(pair.overheated));
    if (pair.tired === settings.quotaTiredMaxPct && pair.overheated === settings.quotaOverheatedMaxPct) return;
    void savePatch(
      { quotaTiredMaxPct: pair.tired, quotaOverheatedMaxPct: pair.overheated },
      '한도 기준을 저장했습니다.',
    );
  };

  return (
    <section className="rpc-settings" aria-label="원격 PC 설정">
      <div className="rpc-settings-header">
        <h2 className="rpc-settings-title">집 PC 설정</h2>
        <button
          type="button"
          className="rpc-settings-refresh"
          disabled={!connected || feedback.kind === 'busy'}
          onClick={() => void load()}
        >
          새로고침
        </button>
      </div>
      {feedback.text ? <p className={feedbackClass(feedback.kind)} role="status">{feedback.text}</p> : null}
      {!connected ? (
        <p className="rpc-settings-notice">PC에 연결되어 있지 않습니다. 연결되면 설정을 조회할 수 있습니다.</p>
      ) : null}
      {readOnly ? (
        <p className="rpc-settings-notice is-warn">관제 전용 기기는 PC 설정을 조회만 할 수 있습니다.</p>
      ) : null}

      <div className="rpc-settings-section">
        <h3 className="rpc-settings-section-title">운영 제어</h3>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">자동 배정</span>
          <input
            type="checkbox"
            className="rpc-settings-toggle"
            checked={settings.autoDispatch !== false}
            disabled={locked}
            onChange={(e) => void savePatch({ autoDispatch: e.target.checked })}
          />
        </label>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">자리비움 모드</span>
          <input
            type="checkbox"
            className="rpc-settings-toggle"
            checked={away.active}
            disabled={locked}
            onChange={(e) => patchAway(e.target.checked)}
          />
        </label>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">딥리서치 모드</span>
          <input
            type="checkbox"
            className="rpc-settings-toggle"
            checked={settings.deepResearchMode === true}
            disabled={locked}
            onChange={(e) => void savePatch({ deepResearchMode: e.target.checked })}
          />
        </label>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">Head 자동 권한대행</span>
          <input
            type="checkbox"
            className="rpc-settings-toggle"
            checked={failover.enabled}
            disabled={locked}
            onChange={(e) => patchFailover(e.target.checked)}
          />
        </label>
        {NOTIFICATION_TOGGLES.map((item) => (
          <label className="rpc-settings-row" key={item.key}>
            <span className="rpc-settings-label">
              PC 알림
              <span className="rpc-settings-hint">{item.label}</span>
            </span>
            <input
              type="checkbox"
              className="rpc-settings-toggle"
              checked={settings.notifications[item.key]}
              disabled={locked}
              onChange={(e) => patchNotification(item.key, e.target.checked)}
            />
          </label>
        ))}
      </div>

      <div className="rpc-settings-section">
        <h3 className="rpc-settings-section-title">PC 화면 · 오피스</h3>
        <div className="rpc-settings-row">
          <span className="rpc-settings-label">PC 테마</span>
          <div className="rpc-settings-seg" role="group" aria-label="PC 테마">
            {THEME_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={settings.theme === opt.id ? 'rpc-settings-seg-btn is-active' : 'rpc-settings-seg-btn'}
                aria-pressed={settings.theme === opt.id}
                disabled={locked}
                onClick={() => void savePatch({ theme: opt.id })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">오피스 시간대</span>
          <select
            className="rpc-settings-select"
            value={settings.officeTimeMode}
            disabled={locked}
            onChange={(e) => void savePatch({ officeTimeMode: e.target.value as OfficeTimeMode })}
          >
            {TIME_MODE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>{opt.label}</option>
            ))}
          </select>
        </label>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">오피스 계절</span>
          <select
            className="rpc-settings-select"
            value={settings.officeSeasonMode ?? 'auto'}
            disabled={locked}
            onChange={(e) => void savePatch({ officeSeasonMode: e.target.value as OfficeSeasonMode })}
          >
            {seasonOptions(new Date(), lang).map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </label>
        <div className="rpc-settings-row">
          <span className="rpc-settings-label">오피스 애니메이션</span>
          <div className="rpc-settings-seg" role="group" aria-label="오피스 애니메이션">
            {ANIMATION_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={settings.officeAnimation === opt.id ? 'rpc-settings-seg-btn is-active' : 'rpc-settings-seg-btn'}
                aria-pressed={settings.officeAnimation === opt.id}
                disabled={locked}
                onClick={() => void savePatch({ officeAnimation: opt.id })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">봇 이름 숨김</span>
          <input
            type="checkbox"
            className="rpc-settings-toggle"
            checked={settings.officeHideBotNames === true}
            disabled={locked}
            onChange={(e) => void savePatch({ officeHideBotNames: e.target.checked })}
          />
        </label>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">호실 이름 숨김</span>
          <input
            type="checkbox"
            className="rpc-settings-toggle"
            checked={settings.officeHideRoomNames === true}
            disabled={locked}
            onChange={(e) => void savePatch({ officeHideRoomNames: e.target.checked })}
          />
        </label>
      </div>

      <div className="rpc-settings-section">
        <h3 className="rpc-settings-section-title">AI 한도 기준</h3>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">한도 조회 주기(초)</span>
          <input
            className="rpc-settings-input"
            type="number"
            min={POLL_MIN}
            max={POLL_MAX}
            value={pollDraft}
            disabled={locked}
            onChange={(e) => setPollDraft(e.target.value)}
            onBlur={commitPoll}
          />
        </label>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">피로 기준(%)</span>
          <input
            className="rpc-settings-input"
            type="number"
            min={TIRED_MIN}
            max={TIRED_MAX}
            value={tiredDraft}
            disabled={locked}
            onChange={(e) => setTiredDraft(e.target.value)}
            onBlur={() => commitQuota(tiredDraft, hotDraft)}
          />
        </label>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">과열 기준(%)</span>
          <input
            className="rpc-settings-input"
            type="number"
            min={HOT_MIN}
            max={HOT_MAX}
            value={hotDraft}
            disabled={locked}
            onChange={(e) => setHotDraft(e.target.value)}
            onBlur={() => commitQuota(tiredDraft, hotDraft)}
          />
        </label>
      </div>

      <div className="rpc-settings-section" data-testid="rpc-design-lexicon-section">
        <h3 className="rpc-settings-section-title">🧪 실험실 (테스트 기능)</h3>
        <label className="rpc-settings-row">
          <span className="rpc-settings-label">디자인·전문 용어 실시간 도우미</span>
          <input
            type="checkbox"
            className="rpc-settings-toggle"
            aria-label="디자인·전문 용어 실시간 도우미"
            aria-expanded={designLexiconEnabled}
            aria-controls="remote-dlx-pack-accordion"
            checked={designLexiconEnabled}
            disabled={locked}
            onChange={(e) => void savePatch({ experimentalDesignLexicon: e.target.checked })}
          />
        </label>
        <DesignLexiconPackPicker
          id="remote-dlx-pack-accordion"
          open={designLexiconEnabled}
          selectedPacks={designLexiconPacks}
          disabled={locked}
          variant="remote"
          onChange={(nextPacks: readonly DesignLexiconPackId[]) =>
            void savePatch({ experimentalDesignLexiconPacks: nextPacks })
          }
        />
      </div>

      <p className="rpc-settings-footer">보안·권한·결제 설정은 PC에서만 변경할 수 있습니다.</p>
    </section>
  );
}
