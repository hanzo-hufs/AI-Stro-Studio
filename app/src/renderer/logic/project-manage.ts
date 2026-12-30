/**
 * 프로젝트 우클릭 관리 팝업(DEC-41) 순수 판단: 4탭, 규칙 쓰기 요청, 요금제 덮어쓰기, 2중 삭제 가드.
 * 삭제 요청은 사용자가 프로젝트 이름을 정확히 입력하고 버튼을 눌렀을 때만 만든다(C-02 `project:delete`).
 */

import type { CliId } from '../../../contracts/cli-adapter';
import type { IpcInvokeMap, PersonalPlansConfig, ProjectDeleteMode, ProjectRoleSpec, ProjectRuleFileName, ProjectSummary } from '../../../contracts/ipc-channels';

export type ProjectManageTabId = 'overview' | 'org' | 'rules' | 'plans' | 'danger';

export const PROJECT_MANAGE_TABS: readonly { readonly id: ProjectManageTabId; readonly label: string }[] = [
  { id: 'overview', label: '개요 요약' },
  { id: 'org', label: '조직·부서' },
  { id: 'rules', label: '프로젝트 규칙' },
  { id: 'plans', label: '적용 요금제' },
  { id: 'danger', label: '위험 구역' },
];

export const RULE_FILES: readonly ProjectRuleFileName[] = ['START.md', 'GEMINI.md', 'CLAUDE.md', 'GPT.md', 'DEEPSEEK.md', 'GROK.md', 'AGENTS.md', 'COPILOT.md'];

export const DELETE_MODES: readonly { readonly id: ProjectDeleteMode; readonly label: string; readonly desc: string }[] = [
  { id: 'unlist', label: '목록에서만 제거', desc: '앱 목록에서만 빠지고 폴더와 파일은 그대로 남습니다.' },
  { id: 'trash', label: 'Windows 휴지통으로 폴더 이동', desc: '프로젝트 폴더 전체를 휴지통으로 옮깁니다. 휴지통에서 복원할 수 있습니다.' },
];

export const DEFAULT_DELETE_MODE: ProjectDeleteMode = 'unlist';

/** 대소문자·공백까지 정확히 같아야 한다. 빈 이름은 항상 거부. */
export function canConfirmDelete(projectName: string, typed: string): boolean {
  return projectName.length > 0 && typed === projectName;
}

export function buildDeleteRequest(project: ProjectSummary, mode: ProjectDeleteMode, typed: string): IpcInvokeMap['project:delete']['request'] | null {
  if (!canConfirmDelete(project.name, typed)) return null;
  return { projectId: project.id, mode, confirmName: typed };
}

export function commonRulesRequest(projectId: string, commonRules: string): IpcInvokeMap['project:rules-write']['request'] {
  return { projectId, mode: 'common', commonRules };
}

export function singleRuleRequest(projectId: string, fileName: ProjectRuleFileName, content: string): IpcInvokeMap['project:rules-write']['request'] {
  return { projectId, mode: 'single', fileName, content };
}

export function sessionSummary(roles: readonly ProjectRoleSpec[]): { readonly head: number; readonly body: number; readonly byCli: Readonly<Record<CliId, number>> } {
  const byCli: Record<CliId, number> = { claude: 0, codex: 0, agy: 0, copilot: 0, deepseek: 0, grok: 0 };
  for (const r of roles) byCli[r.cli] += 1;
  return { head: roles.filter((r) => r.rank === 'Head').length, body: roles.filter((r) => r.rank === 'Body').length, byCli };
}

/** TASK-147(DEC-217): 요금제 정본은 전역 설정 1곳 — 프로젝트별 덮어쓰기 없이 항상 전역 값이다(옛 `customPlansOverride` 표시는 무시). */
export function effectivePlans(_project: ProjectSummary, globalPlans: PersonalPlansConfig): { readonly plans: PersonalPlansConfig; readonly source: 'global' } {
  return { plans: globalPlans, source: 'global' };
}

export function plansUpdateRequest(projectId: string, followGlobal: boolean, plans: PersonalPlansConfig): IpcInvokeMap['project:plans-update']['request'] {
  return { projectId, plans: followGlobal ? null : plans };
}
