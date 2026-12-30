/**
 * REQ-1: 요금제(·진단) 기준 사용 가능 모델 중 성능 1순위 + 후보 목록 (`Q-272`).
 * 추천은 표시만 — 사용자가 다른 CLI/모델로 덮어쓸 수 있다.
 */
import type { CliId } from '../../../contracts/cli-adapter';
import type { PersonalPlansConfig, SetupDiagnoseResult, SetupToolId } from '../../../contracts/ipc-channels';
import {
  AI_TO_CLI, CLI_LABEL, SETUP_AI_KEYS, defaultEffortFor, isPlanActive, modelsForPlan, planEntryOf, planIdOf, rankScore,
  type SetupAiKey, type SetupModelsByCli,
} from './catalog';
import type { SetupModelCandidate, SetupModelRecommendation } from './types';

const TOOL_BY_CLI: Partial<Record<CliId, SetupToolId>> = {
  claude: 'claude',
  codex: 'codex',
  agy: 'agy',
  copilot: 'copilot',
};

export function isCliReadyForSetup(cli: CliId, diagnose: SetupDiagnoseResult | undefined): boolean {
  if (!diagnose) return true;
  if (cli === 'deepseek') {
    if (diagnose.deepseek === undefined) return true;
    return diagnose.deepseek.keyDetected && diagnose.deepseek.claudeInstalled;
  }
  if (cli === 'grok') {
    if (diagnose.grok === undefined) return true;
    return diagnose.grok.installed;
  }
  const toolId = TOOL_BY_CLI[cli];
  if (toolId === undefined) return true;
  const tool = diagnose.tools.find((entry) => entry.id === toolId);
  if (tool === undefined) return true;
  return tool.installed && tool.loggedIn !== false;
}

function bestModelOnPlan(ai: SetupAiKey, plans: PersonalPlansConfig, dynamicModels?: SetupModelsByCli): { model: string; score: number } | null {
  const entry = planEntryOf(ai, plans);
  const [first, ...rest] = modelsForPlan(ai, plans, dynamicModels);
  if (entry === null || first === undefined) return null;
  let best = first;
  let bestScore = rankScore(best, entry.weight);
  for (const model of rest) {
    const score = rankScore(model, entry.weight);
    if (score > bestScore) {
      best = model;
      bestScore = score;
    }
  }
  return { model: best, score: bestScore };
}

export function recommendSetupModel(
  plans: PersonalPlansConfig,
  diagnose?: SetupDiagnoseResult,
  dynamicModels?: SetupModelsByCli,
): SetupModelRecommendation {
  const found: SetupModelCandidate[] = [];
  for (const ai of SETUP_AI_KEYS) {
    if (!isPlanActive(ai, plans)) continue;
    const cli = AI_TO_CLI[ai];
    if (!isCliReadyForSetup(cli, diagnose)) continue;
    const best = bestModelOnPlan(ai, plans, dynamicModels);
    if (best === null) continue;
    found.push({
      cli,
      aiKey: ai,
      label: CLI_LABEL[cli],
      model: best.model,
      effort: defaultEffortFor(ai, plans, true),
      plan: planIdOf(ai, plans),
      score: best.score,
      recommended: false,
    });
  }
  found.sort((a, b) => b.score - a.score || a.aiKey.localeCompare(b.aiKey));
  const primary = found[0] ?? null;
  const candidates = found.map((item, index) => (index === 0 ? { ...item, recommended: true } : item));
  return { primary: primary ? { ...primary, recommended: true } : null, candidates };
}
