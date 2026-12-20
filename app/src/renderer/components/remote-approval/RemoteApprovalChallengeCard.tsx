import { useEffect, useRef, useState } from 'react';
import type { RemoteApprovalChallengePayload } from '../../../../contracts/ipc-channels';
import { getIpc } from '../../data/bridge';
import { applyChallengeEvent, remainingRemoteApprovalSeconds, visibleChallenges, type ChallengeEntry } from '../../logic/remote-approval';

interface Props {
  readonly targetText?: (approvalId: string) => string;
}

export function RemoteApprovalChallengeCard({ targetText }: Props) {
  const ipc = getIpc();
  const [challenges, setChallenges] = useState<ReadonlyMap<string, ChallengeEntry>>(new Map());
  const [now, setNow] = useState(Date.now());
  const seq = useRef(0);

  useEffect(() => {
    if (ipc === null) return;
    const off = ipc.on('remote-approval:challenge', (payload) => {
      seq.current += 1;
      setChallenges((current) => applyChallengeEvent(current, payload, seq.current));
    });
    return off;
  }, [ipc]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const nextNow = Date.now();
      setNow(nextNow);
      setChallenges((current) => visibleChallenges(current, nextNow).current);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const visible = visibleChallenges(challenges, now);
  const latest = visible.latest;
  if (!latest) return null;
  const seconds = remainingRemoteApprovalSeconds(latest.payload, now);
  if (seconds === 0) return null;

  return (
    <aside className="remote-approval-card" aria-label="원격 승인 확인 코드">
      <div className="remote-approval-card-head">
        <strong>승인 확인 코드</strong>
        <span className="small">남은 시도 {latest.payload.attemptsLeft}회</span>
      </div>
      <div className="remote-approval-code">{latest.code}</div>
      <div className="remote-approval-meta">
        <span>남은 시간 {seconds}초</span>
        <span>{targetText ? targetText(latest.payload.approvalId) : `승인 ${latest.payload.approvalId.slice(-6)}`}</span>
      </div>
      {visible.pendingCount > 0 && <div className="remote-approval-pending">대기 {visible.pendingCount}건</div>}
    </aside>
  );
}
