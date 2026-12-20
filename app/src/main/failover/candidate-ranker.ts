import { CLI_IDS, type CliId, type ModelSelection, type SubscriptionCliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, DeepSeekQuotaPayload, GrokQuotaPayload, PersonalPlansConfig } from '../../../contracts/ipc-channels';
import { matchEquivalentModel, type EquivalentModelMatch } from './model-tier-matcher';

/** 구독형 4종 스냅샷 + 딥시크(종량제)·Grok(조회 전이면 없음). 와이어의 `snapshots`(4종)와 `deepseek?`·`grok?` 필드를 메인 안에서 합친 모양이다. */
export type FailoverQuotaSnapshots = Readonly<Record<SubscriptionCliId, CliQuotaPayload>> & {
  readonly deepseek?: CliQuotaPayload | DeepSeekQuotaPayload | null;
  readonly grok?: CliQuotaPayload | GrokQuotaPayload | null;
};

export interface ActingRoleCandidateInput {
  readonly scope?: 'Head' | 'Body';
  readonly originalRoleKey: string;
  readonly originalCli: CliId;
  readonly originalSelection?: ModelSelection | null;
  readonly plans: PersonalPlansConfig;
  readonly snapshots: FailoverQuotaSnapshots;
  readonly priority: readonly CliId[];
  readonly bodyPriority?: readonly CliId[];
  readonly preferredCli?: CliId;
  readonly allowHighCost?: boolean;
}

export interface ActingRoleCandidate extends EquivalentModelMatch {
  readonly cli: CliId;
  readonly roleKey: string;
  readonly condition: Exclude<CliQuotaPayload['condition'], 'exhausted'>;
}

const CONDITION_RANK: Readonly<Record<CliQuotaPayload['condition'], number>> = {
  fresh: 0,
  tired: 1,
  overheated: 2,
  exhausted: 3,
};

function isDisabled(cli: CliId, plans: PersonalPlansConfig): boolean {
  switch (cli) {
    case 'claude': return plans.claude === 'disabled';
    case 'codex': return plans.codex === 'disabled';
    case 'agy': return plans.gemini === 'disabled';
    case 'copilot': return (plans.copilot ?? 'disabled') === 'disabled';
    // TASK-139 가정 ②: 딥시크는 사용자가 설정에서 종량제로 켠 경우만 후보가 된다(미지정 = 꺼짐).
    case 'deepseek': return (plans.deepseek ?? 'disabled') === 'disabled';
    // TASK-156: Grok도 사용자가 설정에서 켠 경우만 후보가 된다(미지정 = 꺼짐).
    case 'grok': return (plans.grok ?? 'disabled') === 'disabled';
  }
}

function priorityIndex(cli: CliId, priority: readonly CliId[]): number {
  const index = priority.indexOf(cli);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

export function selectActingRoleCandidate(input: ActingRoleCandidateInput): ActingRoleCandidate | null {
  const configuredBodyPriority = input.scope === 'Body' ? input.bodyPriority : undefined;
  const priority = configuredBodyPriority ?? [...new Set([...input.priority, 'deepseek', 'grok'] as const)];
  const eligible: { readonly cli: CliId; readonly condition: Exclude<CliQuotaPayload['condition'], 'exhausted'> }[] = [];
  for (const cli of CLI_IDS) {
    // 사용자 결정(DEC-259): 6-AI 전부(DeepSeek·Grok 포함) Head·Body 권한대행 후보가 될 수 있다(활성·설치·로그인·비방전 조건은 동일).
    const snapshot: CliQuotaPayload | DeepSeekQuotaPayload | GrokQuotaPayload | null | undefined = input.snapshots[cli];
    if (!snapshot
      || cli === input.originalCli
      || isDisabled(cli, input.plans)
      || !snapshot.installed
      || snapshot.loggedIn === false
      || snapshot.condition === 'exhausted') continue;
    eligible.push({ cli, condition: snapshot.condition });
  }
  eligible.sort((left, right) => {
    const leftPreferred = left.cli === input.preferredCli ? 0 : 1;
    const rightPreferred = right.cli === input.preferredCli ? 0 : 1;
    const order = priorityIndex(left.cli, priority) - priorityIndex(right.cli, priority);
    if (configuredBodyPriority !== undefined) {
      return leftPreferred - rightPreferred || order || CONDITION_RANK[left.condition] - CONDITION_RANK[right.condition];
    }
    const leftSecondary = left.cli === 'deepseek' || left.cli === 'grok';
    const rightSecondary = right.cli === 'deepseek' || right.cli === 'grok';
    // Head 우선순위에서 사용자가 DeepSeek·Grok을 명시적으로 앞순위에 올렸으면 그 순서를 존중한다.
    const explicitHeadPromotion = input.scope !== 'Body'
      && leftSecondary !== rightSecondary
      && input.priority.includes(left.cli) && input.priority.includes(right.cli)
      && (leftSecondary
        ? priorityIndex(left.cli, input.priority) < priorityIndex(right.cli, input.priority)
        : priorityIndex(right.cli, input.priority) < priorityIndex(left.cli, input.priority));
    if (explicitHeadPromotion) {
      return leftPreferred - rightPreferred || order || CONDITION_RANK[left.condition] - CONDITION_RANK[right.condition];
    }
    // 기본 순위에서는 기존 구독형 4종을 우선 쓰고 DeepSeek·Grok을 후순위로 둔다.
    const leftLast = leftSecondary ? 1 : 0;
    const rightLast = rightSecondary ? 1 : 0;
    return leftPreferred - rightPreferred
      || leftLast - rightLast
      || CONDITION_RANK[left.condition] - CONDITION_RANK[right.condition]
      || order
      || CLI_IDS.indexOf(left.cli) - CLI_IDS.indexOf(right.cli);
  });

  const selected = eligible[0];
  if (!selected) return null;
  const { cli, condition } = selected;

  const match = matchEquivalentModel({
    originalCli: input.originalCli,
    originalSelection: input.originalSelection ?? null,
    targetCli: cli,
    allowHighCost: input.allowHighCost,
  });
  const roleKey = input.scope === 'Body'
    ? `body-acting:${input.originalRoleKey}:${cli}`
    : `head-acting:${cli}`;

  return {
    cli,
    roleKey,
    condition,
    ...match,
  };
}

export const selectActingHeadCandidate = selectActingRoleCandidate;

export function isOriginalRoleRecovered(
  snapshot: CliQuotaPayload,
  minRemainingPct = 5,
): boolean {
  if (!Number.isFinite(minRemainingPct) || minRemainingPct < 0 || minRemainingPct > 100) return false;
  if (snapshot.condition === 'exhausted') return false;
  // 딥시크는 종량제라 5시간·주간 막대가 없다 — 잔액이 `exhausted`(< $0.20)에서 벗어났으면 회복으로 본다.
  if (snapshot.cli === 'deepseek') return true;
  const remainingPct = snapshot.fiveHour?.remainingPct ?? snapshot.weekly?.remainingPct;
  return typeof remainingPct === 'number'
    && Number.isFinite(remainingPct)
    && remainingPct >= minRemainingPct
    && remainingPct <= 100;
}

export const isOriginalHeadRecovered = isOriginalRoleRecovered;
