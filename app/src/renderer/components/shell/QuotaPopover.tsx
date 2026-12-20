import type { CliId } from '../../../../contracts/cli-adapter';
import type { GlobalAppSettings, CliQuotaPayload } from '../../../../contracts/ipc-channels';
import type { StudioSession } from '../../data/useStudio';
import type { ChatView } from '../../logic/chat-stream';
import { elapsedSince, quotaPopoverSummary, quotaUsageStage, quotaWindowSummary, tokenUsageRatios } from '../../logic/quota-popover';
import { pctClass } from '../../logic/gauge';
import { isApiTokenCli, isApiZombieActive } from '../../logic/office';
import { DEEPSEEK_TOPUP_USD, deepseekBalanceUsd, deepseekBudgetPct, deepseekLine, type QuotaSnapshots } from '../../logic/quota';
import { formatTime } from '../../data/bridge';
import { PLAN_CATALOG } from '../../logic/wizard';

interface Props {
  readonly cli: CliId;
  readonly snapshot: CliQuotaPayload | undefined;
  readonly quota: QuotaSnapshots | null;
  readonly settings: GlobalAppSettings;
  readonly sessions: readonly StudioSession[];
  readonly chats: Readonly<Record<string, ChatView>>;
}

export function QuotaPopover({ cli, snapshot, quota, settings, sessions, chats }: Props) {
  const summary = quotaPopoverSummary(cli, snapshot, quota, settings, sessions, chats);
  const apiZombie = isApiZombieActive(cli, snapshot, settings.apiTokenModes);
  const apiMode = isApiTokenCli(cli) ? settings.apiTokenModes?.[cli] : undefined;
  const budgetPct = cli === 'deepseek' ? deepseekBudgetPct(snapshot) : null;
  const ratios = tokenUsageRatios(summary.usage.totals.inputTokens, summary.usage.totals.outputTokens, summary.usage.totals.thinkingTokens);
  const inputRatio = ratios[0] ?? 0;
  const outputRatio = ratios[1] ?? 0;
  const thinkingRatio = ratios[2] ?? 0;
  return (
    <div className="quota-popover" role="tooltip">
      <div className="row-between">
        <strong>{PLAN_CATALOG[summary.ai].label} · {summary.plan}</strong>
        {apiZombie ? (
          <span className="pill tone-warn quota-api-pill">🧟 API 사용중</span>
        ) : (
          <span className="pill tone-muted">{summary.condition}</span>
        )}
      </div>
      {apiZombie && (
        <div className="quota-popover-api-banner">
          {apiMode === 'always'
            ? '⚡ API 토큰 종량 과금 사용 중 · 설정: 항상 API 사용'
            : '⚡ API 토큰 종량 과금 사용 중 · 구독 한도 소진으로 자동 전환'}
        </div>
      )}
      {summary.windows.length === 0 && cli === 'deepseek' && budgetPct !== null ? (
        // TASK-145(DEC-219): 딥시크 `$30` 충전 대비 잔액 막대(다른 AI 창과 같은 .quota-meter).
        <div className="quota-popover-window">
          <div className="quota-popover-window-head">
            <strong>충전 잔액</strong>
            <span>${DEEPSEEK_TOPUP_USD} 기준</span>
          </div>
          <div
            className={`quota-meter quota-meter-remaining quota-meter-${quotaUsageStage(100 - budgetPct)}`}
            role="progressbar"
            aria-label="딥시크 충전 잔액"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={budgetPct}
            aria-valuetext={`$${(deepseekBalanceUsd(snapshot) ?? 0).toFixed(2)} / $${DEEPSEEK_TOPUP_USD} (${budgetPct}%)`}
          >
            <span className={`quota-meter-fill ${pctClass(budgetPct)}`} />
          </div>
          <span>${(deepseekBalanceUsd(snapshot) ?? 0).toFixed(2)} / ${DEEPSEEK_TOPUP_USD} ({budgetPct}%)</span>
        </div>
      ) : summary.windows.length === 0 ? (
        // 딥시크는 종량제라 5시간·주간 창이 없다 — 금액을 모르면(Deploy.com 연결됨·키 없음·감지 전) 한 줄을 보인다.
        <p className="small muted">{cli === 'deepseek' ? deepseekLine(snapshot) : '실시간 한도 창 정보가 없습니다.'}</p>
      ) : summary.windows.map((window) => {
        const detail = quotaWindowSummary(window);
        return (
          <div className="quota-popover-window" key={window.windowLabel}>
            <div className="quota-popover-window-head">
              <strong>{detail.label}</strong>
              <span>{detail.resetsIn}</span>
            </div>
            {/* 하단 `AI 잔여 한도`와 같은 기준: 막대는 "남은 한도"만큼 채운다(사용 %는 글자로만 보여 준다). */}
            <div
              className={`quota-meter quota-meter-remaining quota-meter-${detail.stage}${detail.known ? '' : ' quota-meter-unknown'}`}
              role="progressbar"
              aria-label={`${detail.label} 남은 한도`}
              aria-valuemin={0}
              aria-valuemax={100}
              {...(detail.known ? { 'aria-valuenow': detail.remainingPct } : {})}
              aria-valuetext={detail.known ? `사용 ${detail.usedPct}%, 남음 ${detail.remainingPct}%` : '남은 한도 미확인'}
            >
              <span className={`quota-meter-fill ${detail.known ? pctClass(detail.remainingPct) : 'pct-0'}`} />
            </div>
            <span>{detail.known ? `남음 ${detail.remainingPct}% · 사용 ${detail.usedPct}%` : '남음 미확인'}</span>
          </div>
        );
      })}
      <div className="quota-popover-usage">
        <strong>현재 프로젝트 사용량</strong>
        <div className="quota-token-bar" role="img" aria-label={`입력 ${inputRatio}%, 출력 ${outputRatio}%, 생각 ${thinkingRatio}%`}>
          <span className={`quota-token-input ${pctClass(inputRatio)}`} />
          <span className={`quota-token-output ${pctClass(outputRatio)}`} />
          <span className={`quota-token-thinking ${pctClass(thinkingRatio)}`} />
        </div>
        <span>입력 {summary.usage.totals.inputTokens.toLocaleString()} · 출력 {summary.usage.totals.outputTokens.toLocaleString()} · 생각 {summary.usage.totals.thinkingTokens.toLocaleString()}</span>
        <div className="quota-context-total">
          <span>최대 컨텍스트 점유</span>
          {summary.usage.totals.contextPct === null ? (
            <span className="quota-context-meter unknown" role="img" aria-label="최대 컨텍스트 점유 미확인" />
          ) : (
            <span className="quota-context-meter" role="meter" aria-label={`최대 컨텍스트 점유 ${summary.usage.totals.contextPct}%`}><span className={pctClass(summary.usage.totals.contextPct)} /></span>
          )}
          <span>{summary.usage.totals.contextPct === null ? '미확인' : `${summary.usage.totals.contextPct}%`}</span>
        </div>
        {summary.usage.sessions.map((session) => (
          <div key={session.key} className="quota-popover-session">
            <span>{session.title}: {session.usage.inputTokens.toLocaleString()} / {session.usage.outputTokens.toLocaleString()} / {session.usage.thinkingTokens.toLocaleString()} 토큰</span>
            <div className="quota-context-row">
              <span>문맥</span>
              {session.usage.contextPct === null ? (
                <span className="quota-context-meter unknown" role="img" aria-label={`${session.title} 문맥 점유 미확인`} />
              ) : (
                <span className="quota-context-meter" role="meter" aria-label={`${session.title} 문맥 점유 ${session.usage.contextPct}%`}><span className={pctClass(session.usage.contextPct)} /></span>
              )}
              <span>{session.usage.contextPct === null ? '미확인' : `${session.usage.contextPct}%`}</span>
            </div>
          </div>
        ))}
      </div>
      <small className="muted">
        {snapshot?.detectedAt ? `마지막 감지 ${formatTime(snapshot.detectedAt)} · ` : ''}{summary.source} · {elapsedSince(snapshot?.detectedAt ?? null)}
      </small>
    </div>
  );
}
