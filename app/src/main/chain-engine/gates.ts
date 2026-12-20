import { HIGH_COST_RULES, SUPPORTED_EFFORTS, type CliId, type ModelSelection } from '../../../contracts/cli-adapter';
import { HUB_TIMING, type OverallStatus, type ReportState, type TaskSize } from '../../../contracts/hub-events';
import type { ChainPolicy, KnownGateId } from './policy';

export interface GateFacts {
  readonly overall?: OverallStatus;
  readonly modelConfirmation?: boolean;
  readonly cliApproval?: boolean;
  readonly questionCount?: number;
  readonly gitMutation?: boolean;
  readonly outsideScope?: boolean;
  readonly contractMismatch?: boolean;
  readonly sensitiveRequest?: boolean;
  readonly installation?: boolean;
  readonly heldOrReplaced?: boolean;
  readonly size?: TaskSize;
  readonly dependenciesWaiting?: boolean;
  /** 신규 발행을 포함한 Body 작업 수. */
  readonly bodyQueue?: number;
  readonly unreviewed?: number;
  readonly loops?: boolean;
  readonly reportState?: ReportState;
  readonly finalizedChanged?: boolean;
  readonly draftAgeMs?: number;
  readonly snapshotProblem?: boolean;
  readonly accountNotice?: boolean;
  readonly unknownCli?: boolean;
  readonly manualPin?: boolean;
  readonly model?: { readonly cli: CliId; readonly selection: ModelSelection; readonly knownModels: readonly string[] };
}

function requiresModelReview(fact: NonNullable<GateFacts['model']>): boolean {
  const { cli, selection, knownModels } = fact;
  const model = selection.model.trim().toLowerCase();
  if (!knownModels.some((name) => name.toLowerCase() === model)) return true;
  const efforts = SUPPORTED_EFFORTS[cli];
  const rule = HIGH_COST_RULES[cli];
  if (!efforts || !rule || selection.effort === null) return true;
  const requested = efforts.indexOf(selection.effort.toLowerCase());
  const threshold = rule.effortAtOrAbove !== null ? efforts.indexOf(rule.effortAtOrAbove) : -1;
  return requested < 0 || (threshold >= 0 && requested >= threshold)
    || rule.modelNameIncludes.some((pattern) => model.includes(pattern.toLowerCase()));
}

/** 이 입력은 메인 프로세스의 검증기가 만든 구조화 사실이다. 원문을 명령으로 해석하지 않는다. */
export function evaluateGates(policy: ChainPolicy, facts: GateFacts): KnownGateId[] {
  const matches: readonly [KnownGateId, boolean | undefined][] = [
    ['G-01', facts.overall === '부분완료' || facts.overall === '차단됨'],
    ['G-02', facts.modelConfirmation], ['G-03', facts.cliApproval],
    ['G-04', (facts.questionCount ?? 0) > 0], ['G-05', facts.gitMutation], ['G-06', facts.outsideScope],
    ['G-07', facts.contractMismatch], ['G-08', facts.sensitiveRequest], ['G-09', facts.installation],
    ['G-10', facts.heldOrReplaced], ['G-11', facts.size === 'L' || facts.dependenciesWaiting],
    // DEC-73: 상한 0은 "상한 없음". 1 이상일 때만 대기열·미검수 상한을 본다.
    ['G-12', (policy.limits.queueCapPerBody > 0 && (facts.bodyQueue ?? 0) > policy.limits.queueCapPerBody)
      || (policy.limits.unreviewedCap > 0 && (facts.unreviewed ?? 0) >= policy.limits.unreviewedCap)],
    ['G-13', facts.loops],
    ['G-14', facts.reportState === 'MALFORMED' || facts.finalizedChanged
      || (facts.reportState === 'DRAFT' && (facts.draftAgeMs ?? 0) >= HUB_TIMING.draftAlertMs)],
    ['G-15', facts.snapshotProblem], ['G-16', facts.accountNotice],
    ['G-17', facts.reportState === 'UNKNOWN' || facts.unknownCli],
    ['G-18', facts.manualPin], ['G-19', facts.model && requiresModelReview(facts.model)],
  ];
  const enabled = new Set(policy.gates.filter((gate) => gate.enabled).map((gate) => gate.id));
  return matches.filter(([id, matched]) => !!matched && enabled.has(id)).map(([id]) => id);
}
