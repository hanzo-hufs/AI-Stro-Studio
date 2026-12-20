/**
 * DEC-48(B-1) 활동 요약: `activity:summary` 조회 + `activity:recorded` 실시간 갱신. IPC가 없으면 데모 값.
 */

import { useEffect, useMemo, useState } from 'react';
import type { ActivitySummaryResponse } from '../../../contracts/ipc-channels';
import { errorText, getIpc } from './bridge';
import { buildDemoActivity } from './demo';

const ACTIVITY_DAYS = 182;

export interface ActivityData {
  readonly summary: ActivitySummaryResponse | null;
  readonly loading: boolean;
  readonly error: string | null;
}

interface Loaded {
  readonly key: string;
  readonly summary: ActivitySummaryResponse | null;
  readonly error: string | null;
}

/** `projectId === null`이면 전체 프로젝트. */
export function useActivity(projectId: string | null): ActivityData {
  const ipc = getIpc();
  const key = projectId ?? '*';
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const demo = useMemo(() => (ipc ? null : buildDemoActivity(new Date(), projectId)), [ipc, projectId]);

  useEffect(() => {
    if (ipc === null) return;
    let alive = true;
    let sent = 0;
    let applied = 0;
    const load = () => {
      const seq = ++sent;
      // 기록이 몰려도 화면이 멈추지 않게, 마지막으로 반영한 것보다 새 응답이면 받는다.
      const apply = (next: (prev: Loaded | null) => Loaded) => {
        if (!alive || seq < applied) return;
        applied = seq;
        setLoaded(next);
      };
      ipc
        .invoke('activity:summary', { projectId, days: ACTIVITY_DAYS })
        .then((summary) => apply(() => ({ key, summary, error: null })))
        .catch((e: unknown) => apply((prev) => ({ key, summary: prev?.key === key ? prev.summary : null, error: errorText(e) })));
    };
    const off = ipc.on('activity:recorded', load);
    load();
    return () => {
      alive = false;
      off();
    };
  }, [ipc, key, projectId]);

  if (demo) return { summary: demo, loading: false, error: null };
  const current = loaded?.key === key ? loaded : null;
  return { summary: current?.summary ?? null, loading: current === null, error: current?.error ?? null };
}
