/**
 * 앱 전역 상태 훅(C-02 v2.0.0): 전역 설정(settings:global-read/update)과 3사 한도 감지(quota:probe · quota:state).
 * 계정 정보(이메일·계정 ID)는 계약상 렌더러로 오지 않는다. ipc가 없으면(단독·스모크) 데모 값.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppUpdateStatePayload, AwayModeSettings, GlobalAppSettings, ShutdownProgressPayload } from '../../../contracts/ipc-channels';
import { toBgStatusMap, type BgStatusMap } from '../logic/bg-status';
import { mergeSettings, DEFAULT_GLOBAL_SETTINGS } from '../logic/settings';
import { mergeQuotaSnapshots, type QuotaSnapshots } from '../logic/quota';
import { errorText, useIpc, useIsRemoteIpc } from './bridge';
import { DEMO_BG_STATUS, DEMO_QUOTA, DEMO_SETTINGS } from './demo';

export interface GlobalData {
  readonly settings: GlobalAppSettings;
  readonly quota: QuotaSnapshots | null;
  readonly probedAt: string | null;
  readonly probing: boolean;
  readonly error: string | null;
  /** 프로젝트 id → 백그라운드 가동·승인 대기 현황(DEC-48 B-2). */
  readonly bgStatusMap: BgStatusMap;
  /** 현황을 다시 읽는다(프로젝트 전환 직후). */
  refreshBgStatus(): void;
  /** TASK-428(DEC-530): 프로젝트 생성 직후 전역 설정(settings:global-read)을 다시 읽어 planOverrides를 즉시 반영한다. */
  refreshSettings?(): Promise<void>;
  /** 성공하면 null, 실패하면 사용자에게 보일 사유. */
  updateSettings(patch: Partial<GlobalAppSettings>): Promise<string | null>;
  /** TASK-160(DEC-240): 자리비움 모드 상태를 settings:global-update(`{ awayMode }`)로 저장한다. */
  setAwayMode(next: AwayModeSettings): Promise<string | null>;
  /** TASK-182(Q-27:2 · DEC-95): 안전 종료 프로토콜 진행 상태(app:shutdown-progress 푸시). 없으면 null. */
  readonly shutdownProgress: ShutdownProgressPayload | null;
  /** TASK-182: 사용자 클릭 전용 — 안전 종료 시작/강제 종료(`app:shutdown-start`). */
  startShutdown(force?: boolean): Promise<boolean>;
  /** TASK-182: 사용자 클릭 전용 — 안전 종료 취소(`app:shutdown-cancel`, S3 시작 전까지). */
  cancelShutdown(): Promise<boolean>;
  /** 성공하면 true, 감지 호출이 실패하면 false(사유는 `error`). 단독·데모 모드는 항상 true. */
  probe(forceRefresh: boolean): Promise<boolean>;
  /** TASK-269(Q-284:1 · DEC-442): 앱 업데이터 상태(app:update-state 조회 + app:update-changed 푸시). 없으면 null/undefined. */
  readonly updateState?: AppUpdateStatePayload | null;
  /** TASK-269: 설치 파일 실행 요청 중(사용자 클릭 직후). */
  readonly updateInstalling?: boolean;
  /** TASK-269: 사용자 클릭 전용 — 최신 버전 수동 확인(`app:update-check`). */
  checkForUpdates?(): Promise<void>;
  /** TASK-269: 사용자 클릭 전용 — 설치 파일 다운로드(`app:update-download`). */
  downloadUpdate?(): Promise<void>;
  /** TASK-269: 사용자 클릭 전용 — 안전 종료 후 설치(`app:update-install`). */
  installUpdate?(): Promise<boolean>;
}

export function useGlobal(): GlobalData {
  const ipc = useIpc();
  // 안전 종료·업데이트 설치는 그 PC 앞에서만 되는 동작이라 원격에서는 부르지 않는다.
  const isRemote = useIsRemoteIpc();
  const [settings, setSettings] = useState<GlobalAppSettings>(ipc ? DEFAULT_GLOBAL_SETTINGS : DEMO_SETTINGS);
  const [quota, setQuota] = useState<QuotaSnapshots | null>(ipc ? null : DEMO_QUOTA);
  const [probedAt, setProbedAt] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bgStatusMap, setBgStatusMap] = useState<BgStatusMap>(() => (ipc ? {} : toBgStatusMap(DEMO_BG_STATUS)));
  /** 푸시가 조회 응답보다 먼저 온 경우 늦은(오래된) 응답을 버리기 위한 순번. */
  const bgSeq = useRef(0);
  // TASK-182(Q-27:2 · DEC-95): 안전 종료 진행 상태 — 메인 푸시(app:shutdown-progress)로만 갱신된다.
  const [shutdownProgress, setShutdownProgress] = useState<ShutdownProgressPayload | null>(null);

  useEffect(() => {
    if (ipc === null || isRemote) return;
    return ipc.on('app:shutdown-progress', (progress) => setShutdownProgress(progress));
  }, [ipc, isRemote]);

  // TASK-269(Q-284:1 · DEC-442): 앱 업데이터 상태 — 초기 조회 + 메인 푸시(app:update-changed) 실시간 반영.
  const [updateState, setUpdateState] = useState<AppUpdateStatePayload | null>(null);
  const [updateInstalling, setUpdateInstalling] = useState(false);

  useEffect(() => {
    if (ipc === null) return;
    let alive = true;
    const off = ipc.on('app:update-changed', (next) => {
      if (alive) setUpdateState(next);
    });
    ipc
      .invoke('app:update-state', {})
      .then((r) => {
        if (alive) setUpdateState((prev) => prev ?? r.state);
      })
      .catch(() => undefined); // 업데이트 정보는 보조 표시라 조용히 무시(푸시로 복구).
    return () => {
      alive = false;
      off();
    };
  }, [ipc]);

  const checkForUpdates = useCallback(async (): Promise<void> => {
    if (ipc === null) return;
    try {
      const r = await ipc.invoke('app:update-check', {});
      setUpdateState(r.state);
    } catch {
      /* 실패는 메인이 푸시하는 error 상태로 표시된다. */
    }
  }, [ipc]);

  const downloadUpdate = useCallback(async (): Promise<void> => {
    if (ipc === null || isRemote) return;
    try {
      const r = await ipc.invoke('app:update-download', {});
      setUpdateState(r.state);
    } catch {
      /* 위와 동일 */
    }
  }, [ipc, isRemote]);

  const installUpdate = useCallback(async (): Promise<boolean> => {
    if (ipc === null || isRemote) return false;
    setUpdateInstalling(true);
    try {
      const r = await ipc.invoke('app:update-install', {});
      setUpdateState(r.state);
      if (!r.ok) setUpdateInstalling(false);
      return r.ok;
    } catch {
      setUpdateInstalling(false);
      return false;
    }
  }, [ipc, isRemote]);

  /** 사용자 클릭/창 닫기에서만 호출한다(C-02 보안 규칙 2). */
  const startShutdown = useCallback(async (force = false): Promise<boolean> => {
    if (ipc === null || isRemote) return false;
    try {
      const r = await ipc.invoke('app:shutdown-start', force ? { force: true } : {});
      if (r.progress) setShutdownProgress(r.progress);
      return r.ok || r.started;
    } catch {
      return false;
    }
  }, [ipc, isRemote]);

  /** 사용자 클릭에서만 호출한다. S3(세션 종료) 시작 전까지만 취소할 수 있다. */
  const cancelShutdown = useCallback(async (): Promise<boolean> => {
    if (ipc === null || isRemote) return false;
    try {
      const r = await ipc.invoke('app:shutdown-cancel', {});
      if (r.progress) setShutdownProgress(r.progress);
      return r.ok;
    } catch {
      return false;
    }
  }, [ipc, isRemote]);

  const refreshBgStatus = useCallback(() => {
    if (ipc === null) return;
    const seq = ++bgSeq.current;
    ipc
      .invoke('project:bg-status', {})
      .then((r) => {
        if (seq === bgSeq.current) setBgStatusMap(toBgStatusMap(r.projects));
      })
      // 배지는 보조 표시라 조회 실패를 전역 오류로 올리지 않는다(다음 푸시에서 복구).
      .catch((e: unknown) => console.warn('project:bg-status 조회 실패', errorText(e)));
  }, [ipc]);

  useEffect(() => {
    if (ipc === null) return;
    const off = ipc.on('project:bg-status-changed', ({ projects }) => {
      bgSeq.current += 1;
      setBgStatusMap(toBgStatusMap(projects));
    });
    refreshBgStatus();
    return () => {
      bgSeq.current += 1;
      off();
    };
  }, [ipc, refreshBgStatus]);

  // TASK-160(DEC-240): 메인 프로세스(화면보호기 자동 진입/해제·타이머 만료)가 보내는 자리비움 상태를 즉시 반영한다.
  useEffect(() => {
    if (ipc === null) return;
    return ipc.on('away:changed', (awayMode) => {
      setSettings((prev) => ({ ...prev, awayMode }));
    });
  }, [ipc]);

  useEffect(() => {
    if (ipc === null) return;
    let alive = true;
    const off = ipc.on('quota:state', ({ snapshots, updatedAt, deepseek, grok }) => {
      if (!alive) return;
      setQuota(mergeQuotaSnapshots(snapshots, deepseek, grok));
      setProbedAt(updatedAt);
    });
    ipc
      .invoke('settings:global-read', {})
      .then((r) => alive && setSettings(mergeSettings(DEFAULT_GLOBAL_SETTINGS, r.settings)))
      .catch((e: unknown) => alive && setError(`전역 설정을 읽지 못했습니다: ${errorText(e)}`));
    setProbing(true);
    ipc
      .invoke('quota:probe', { forceRefresh: false })
      .then((r) => {
        if (!alive) return;
        setQuota(mergeQuotaSnapshots(r.snapshots, r.deepseek, r.grok));
        setProbedAt(r.probedAt);
      })
      .catch((e: unknown) => alive && setError(`요금제·한도 감지 실패: ${errorText(e)}`))
      .finally(() => alive && setProbing(false));
    return () => {
      alive = false;
      off();
    };
  }, [ipc]);

  const refreshSettings = useCallback(async (): Promise<void> => {
    if (ipc === null) return;
    try {
      const r = await ipc.invoke('settings:global-read', {});
      setSettings(mergeSettings(DEFAULT_GLOBAL_SETTINGS, r.settings));
    } catch {
      /* 보조 재조회 실패는 조용히 무시해 크래시를 방지한다. */
    }
  }, [ipc]);

  const updateSettings = useCallback(
    async (patch: Partial<GlobalAppSettings>): Promise<string | null> => {
      if (ipc === null) {
        setSettings((prev) => mergeSettings(prev, patch));
        return null;
      }
      try {
        const r = await ipc.invoke('settings:global-update', { patch });
        setSettings(r.settings);
        return r.ok ? null : (r.error ?? '설정 저장이 거부되었습니다.');
      } catch (e) {
        return `설정 저장 실패: ${errorText(e)}`;
      }
    },
    [ipc],
  );

  const setAwayMode = useCallback(
    (next: AwayModeSettings): Promise<string | null> => updateSettings({ awayMode: next }),
    [updateSettings],
  );

  const probe = useCallback(
    async (forceRefresh: boolean): Promise<boolean> => {
      if (ipc === null) return true;
      setProbing(true);
      setError(null);
      try {
        const r = await ipc.invoke('quota:probe', { forceRefresh });
        setQuota(mergeQuotaSnapshots(r.snapshots, r.deepseek, r.grok));
        setProbedAt(r.probedAt);
        return true;
      } catch (e) {
        setError(`요금제·한도 감지 실패: ${errorText(e)}`);
        return false;
      } finally {
        setProbing(false);
      }
    },
    [ipc],
  );

  return { settings, quota, probedAt, probing, error, bgStatusMap, refreshBgStatus, refreshSettings, updateSettings, setAwayMode, shutdownProgress, startShutdown, cancelShutdown, probe, updateState, updateInstalling, checkForUpdates, downloadUpdate, installUpdate };
}
