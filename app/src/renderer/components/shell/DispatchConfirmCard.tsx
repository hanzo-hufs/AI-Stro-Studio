/**
 * DEC-41 지시서 + 모델 통합 컨펌 카드. 새 지시서(hub:event task.issued) 또는 대기열 항목에서 연다.
 * - 1순위 AI 적성(지시서 담당 AI) → 2순위 잔여 한도: 고열·방전이면 예비 AI로 우회하고 사유를 1줄로 보인다.
 * - 권장 모델 드롭다운: Codex `Astra`·C-01 초고비용은 자동 추천에서 빼고 Codex 기본 상한은 `GPT-6.2 Sol`.
 * - 초고비용을 직접 고르면 G-19 동의 체크가 있어야 실행된다. 실행은 버튼 클릭에서만(task:dispatch-confirm).
 */

import { useEffect, useId, useMemo, useState } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { BotConditionTier, PersonalPlansConfig } from '../../../../contracts/ipc-channels';
import { CLI_LABEL } from '../../data/bridge';
import type { DispatchConfirmInput, DispatchConfirmResult, IssuedTask } from '../../data/useStudio';
import { assessCompletionFeasibility, type CompletionFeasibility, effectiveDispatchCli, isAutoRecommendBlocked, needsHighCostConsent, recommendDispatchEffort, recommendDispatchModel, recommendFeasibleAlternative, roleForTask, routeAroundCondition, type DispatchRole } from '../../logic/dispatch';
import type { QuotaSnapshots } from '../../logic/quota';
import { cliToAi, effortsFor, modelsFor } from '../../logic/wizard';

const WINDOW_NAME: Readonly<Record<'5h' | 'weekly' | 'monthly', string>> = { '5h': '5시간', weekly: '주간', monthly: '월간' };

/** 한도 줄 문구(TASK-085): 판정을 결정한 창의 이름을 덧붙인다. 잔여 정보가 없으면 기존 안내 그대로, 창 이름이 없으면 괄호 생략. */
export function feasibilityLimitText(feasibility: CompletionFeasibility): string {
  if (feasibility.remainingPct === null) return `예상 소모 ${feasibility.estimatedPct}% · 잔여 한도 정보 없음`;
  const window = feasibility.windowLabel === null ? '' : ` (${WINDOW_NAME[feasibility.windowLabel]})`;
  return `예상 소모 ${feasibility.estimatedPct}% / 잔여 ${Math.floor(feasibility.remainingPct)}%${window}`;
}

const AI_FRIENDLY_NAME: Readonly<Record<string, string>> = {
  claude: 'Claude Code',
  codex: 'Codex (ChatGPT)',
  gemini: 'Gemini',
  agy: 'Gemini',
  copilot: 'GitHub Copilot',
  deepseek: 'DeepSeek',
  grok: 'Grok',
};

function friendlyAiNameOf(ai: string): string {
  return AI_FRIENDLY_NAME[ai.toLowerCase()] ?? ai;
}

interface Props {
  readonly task: IssuedTask;
  readonly roles: readonly DispatchRole[];
  readonly plans: PersonalPlansConfig;
  readonly conditions: Readonly<Record<CliId, BotConditionTier>>;
  readonly allowAutoHighCost: boolean;
  /** 완주 가능성 계산에 쓰는 실시간 한도(없으면 "정보 없음"). */
  readonly quota?: QuotaSnapshots | null;
  readonly onConfirm: (input: DispatchConfirmInput) => Promise<boolean | DispatchConfirmResult>;
  readonly onDismiss?: () => void;
  /** 미로그인 상태에서 [로그인] 바로가기 콜백(선택). */
  readonly onLoginCli?: (cli: CliId) => void;
  /** 담당 부서 없음 상태에서 [조직도에서 부서 추가] 바로가기 콜백(선택). */
  readonly onAddDepartment?: (ai: IssuedTask['ai']) => void;
}

const FEASIBILITY_VIEW = {
  safe: { label: '완주 가능', tone: 'done' },
  tight: { label: '한도 빠듯', tone: 'warn' },
  risk: { label: '완주 위험', tone: 'err' },
  unknown: { label: '완주 판단 불가', tone: 'muted' },
} as const;

export function isDispatchInProgressMessage(message: string): boolean {
  return message.includes('작업 배정이 진행 중');
}

export function DispatchConfirmCard({ task, roles, plans, conditions, allowAutoHighCost, quota = null, onConfirm, onDismiss, onLoginCli, onAddDepartment }: Props) {
  const id = useId();
  const target = roleForTask(roles, task.ai);
  const route = useMemo(() => (target ? routeAroundCondition(target, roles, conditions) : null), [target, roles, conditions]);
  // [대체 AI로 전환]을 누른 경우에만 채운다. 자동으로 바꾸지 않는다.
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  // 고른 대체 담당이 사라졌으면 원래 배정으로 돌아간다.
  const picked = roles.find((r) => r.key === pickedKey) ?? null;
  const role = picked ?? roles.find((r) => r.key === route?.roleKey) ?? null;
  const cli = role ? effectiveDispatchCli(role) : null;
  const feasibility = cli && task.size ? assessCompletionFeasibility(cli, task.size, quota) : null;
  const alternative = role && task.size ? recommendFeasibleAlternative(role, task.size, roles, quota, plans) : null;
  const models = cli ? modelsFor(cliToAi(cli), plans) : [];
  const efforts = cli ? effortsFor(cliToAi(cli)) : [];
  // 우회 배정이면 원래 AI의 권장 모델 이름은 다른 CLI에 맞지 않으므로 추천을 새로 잡는다.
  const recommendedText = role?.actingCli
    ? (role.actingModel ? `${role.actingModel.model} + ${role.actingModel.effort ?? ''}` : null)
    : target && cli === target.cli ? task.recommendedModel : null;
  const recModel = cli ? recommendDispatchModel(cli, models, recommendedText, allowAutoHighCost) : null;
  const recEffort = cli ? recommendDispatchEffort(cli, recommendedText, allowAutoHighCost) : 'medium';

  const [model, setModel] = useState(recModel ?? '');
  const [effort, setEffort] = useState(recEffort);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setModel(recModel ?? '');
    setEffort(recEffort);
    setConsent(false);
    setError(null);
  }, [recModel, recEffort, role?.key, cli]);

  if (!target || !role || !route || !cli) {
    const aiFriendlyName = friendlyAiNameOf(task.ai);
    return (
      <div className="dispatch-card">
        <strong>{task.taskId} 배정 컨펌</strong>
        {task.title && <span className="task-title-line" title={task.title}>{task.title}</span>}
        <span className="muted">이 프로젝트 조직도에 {aiFriendlyName} 담당 부서가 없습니다. 조직도에서 부서를 추가해 주세요.</span>
        {onAddDepartment && (
          <div className="row">
            <button type="button" className="btn btn-sm btn-accent" onClick={() => onAddDepartment(task.ai)}>
              조직도에서 부서 추가
            </button>
          </div>
        )}
      </div>
    );
  }

  const cliQuota = quota?.[cli];
  const needsLogin = cliQuota?.installed !== false && cliQuota?.loggedIn === false;
  const notInstalled = cliQuota?.installed === false;

  // Astra 포함: 자동 추천 허용 토글로 추천되었어도 실행 동의는 이 카드에서 따로 받는다.
  const highCost = model !== '' && needsHighCostConsent(cli, model, effort);
  const canRun = model !== '' && !busy && (!highCost || consent);
  const progressMessage = error !== null && isDispatchInProgressMessage(error);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await onConfirm({ taskId: task.taskId, roleKey: role.key, selection: { model, effort }, allowHighCost: highCost && consent });
      if (typeof res === 'boolean') {
        if (!res) setError('배정에 실패했습니다. 대상 세션과 지시서 경로를 확인해 주세요.');
      } else if (!res.ok) {
        setError(res.error ?? '배정에 실패했습니다.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '배정 중 오류가 발생했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dispatch-card" aria-label={`${task.taskId} 배정 컨펌`}>
      <div className="row-between">
        <strong>
          {task.taskId}
          {task.size ? ` · 규모 ${task.size}` : ''}
        </strong>
        {onDismiss && (
          <button type="button" className="link-btn" onClick={onDismiss}>
            나중에
          </button>
        )}
      </div>
      {task.title && <span className="task-title-line" title={task.title}>{task.title}</span>}
      <span className="small secondary">
        담당: {role.dept}{role.actingCli ? ` (${CLI_LABEL[cli]} 대행)` : ` · ${CLI_LABEL[cli]}`} · 지시서 권장 {task.recommendedModel ?? '미지정'}
      </span>
      {notInstalled && (
        <div className="alert alert-warn" role="alert">
          <span className="alert-badge">미설치</span>
          <span>{CLI_LABEL[cli]}가 이 PC에 설치되지 않았습니다. 설정 도우미에서 먼저 설치해 주세요.</span>
        </div>
      )}
      {needsLogin && (
        <div className="alert alert-warn" role="alert">
          <span className="alert-badge">로그인 필요</span>
          <div className="row-between">
            <span>{CLI_LABEL[cli]} 로그인이 필요합니다. 로그인한 뒤 배정을 실행해 주세요.</span>
            {onLoginCli && (
              <button type="button" className="btn btn-sm btn-accent" onClick={() => onLoginCli(cli)}>
                로그인
              </button>
            )}
          </div>
        </div>
      )}
      {picked === null && route.reason && <span className="route-note">{route.reason}</span>}
      {picked !== null && (
        <span className="small secondary">
          대체 AI로 전환했습니다.{' '}
          <button type="button" className="link-btn" onClick={() => setPickedKey(null)}>
            [원래 담당으로]
          </button>
        </span>
      )}
      {feasibility && (
        <span className="row small">
          <span className={`pill tone-${FEASIBILITY_VIEW[feasibility.status].tone}`}>{FEASIBILITY_VIEW[feasibility.status].label}</span>
          <span className="secondary">
            {feasibilityLimitText(feasibility)}
          </span>
        </span>
      )}
      {alternative && (
        <span className="route-note">
          {alternative.reason}{' '}
          <button type="button" className="link-btn" onClick={() => setPickedKey(alternative.roleKey)}>
            [대체 AI로 전환]
          </button>
        </span>
      )}
      <label className="label" htmlFor={`${id}-m`}>
        실행 모델
      </label>
      <select id={`${id}-m`} className="select" value={model} onChange={(e) => {
          setModel(e.target.value);
          setConsent(false);
        }}>
        {model === '' && <option value="">모델 선택</option>}
        {models.map((m) => (
          <option key={m} value={m}>
            {m}
            {isAutoRecommendBlocked(cli, m, 'low') ? ' (자동 추천 제외)' : ''}
          </option>
        ))}
      </select>
      <label className="label" htmlFor={`${id}-e`}>
        추론 수준
      </label>
      <select id={`${id}-e`} className="select" value={effort} onChange={(e) => {
          setEffort(e.target.value);
          setConsent(false);
        }}>
        {efforts.map((e) => (
          <option key={e} value={e}>
            {e}
          </option>
        ))}
      </select>
      {highCost && (
        <label className="row small">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>토큰 소모가 큰 고급 모델 조합입니다. 이 배정에 한해 실행에 동의합니다.</span>
        </label>
      )}
      <button type="button" className="btn btn-accent" aria-busy={busy} disabled={!canRun} onClick={() => void run()}>
        {busy ? '배정 중…' : '컨펌 및 자동 배정 실행 →'}
      </button>
      {progressMessage ? (
        <span className="small secondary" role="status">
          {error}
        </span>
      ) : error && (
        <span className="dispatch-error small" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
