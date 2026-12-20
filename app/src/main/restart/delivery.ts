import type { RestartCheckReport } from './report';

const RETRY_MS = 30_000;

export function createRestartCheckDelivery(deps: {
  readonly send: (projectId: string, text: string) => Promise<'blocked' | 'accepted' | 'rejected'>;
  readonly onSent: (count: number) => void;
}) {
  const pending = new Map<string, RestartCheckReport>();
  const sending = new Set<string>();
  const wakeups = new Set<string>();
  const sent = new Set<string>();
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const identity = (projectId: string, report: RestartCheckReport) => JSON.stringify([projectId, report.id]);

  function pump(projectId: string): void {
    const report = pending.get(projectId);
    if (closed || report === undefined) return;
    if (sending.has(projectId)) { wakeups.add(projectId); return; }
    sending.add(projectId);
    let blocked = false;
    void Promise.resolve().then(async () => {
      if (closed) return;
      const result = await deps.send(projectId, report.text).catch(() => 'rejected' as const);
      if (closed) return;
      blocked = result === 'blocked';
      if (result === 'accepted') {
        sent.add(identity(projectId, report));
        if (pending.get(projectId) === report) pending.delete(projectId);
        try { deps.onSent(report.count); } catch { /* 창 파괴 등 콜백 예외는 체인 밖으로 전파하지 않는다 */ }
      } else if (result === 'rejected' && !closed && retry === undefined) {
        retry = setTimeout(() => { retry = undefined; retryPending(); }, RETRY_MS);
        retry.unref();
      }
    }).catch(() => undefined).finally(() => {
      sending.delete(projectId);
      const woke = wakeups.delete(projectId);
      if (blocked && woke && !closed) pump(projectId);
    });
  }

  function retryPending(): void { for (const projectId of pending.keys()) pump(projectId); }

  return {
    queue(projectId: string, report: RestartCheckReport | null): void {
      if (closed || report === null || sent.has(identity(projectId, report)) || pending.has(projectId)) return;
      pending.set(projectId, report);
      pump(projectId);
    },
    removeProject(projectId: string): void {
      pending.delete(projectId);
      wakeups.delete(projectId);
      const prefix = JSON.stringify([projectId]);
      const matchPrefix = prefix.slice(0, -1) + ',';
      for (const key of sent) if (key.startsWith(matchPrefix)) sent.delete(key);
    },
    pump, retryPending,
    close(): void { closed = true; clearTimeout(retry); pending.clear(); sent.clear(); wakeups.clear(); },
  };
}
