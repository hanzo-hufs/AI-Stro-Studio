import { Notification } from 'electron';
import type { CliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, GlobalAppSettings } from '../../../contracts/ipc-channels';

type Condition = CliQuotaPayload['condition'];
type WarningCondition = Extract<Condition, 'overheated' | 'exhausted'>;

const QUOTA_COOLDOWN_MS = 5 * 60_000;
const CONDITION_LEVEL = { fresh: 0, tired: 1, overheated: 2, exhausted: 3 } satisfies Record<Condition, number>;
const CLI_LABELS = { claude: 'Claude', codex: 'Codex', agy: 'Gemini', copilot: 'Copilot', deepseek: 'DeepSeek', grok: 'Grok' } satisfies Record<CliId, string>;

function showNativeNotification(title: string, body: string): void {
  if (Notification.isSupported()) new Notification({ title, body }).show();
}

function displayLabel(value: string, fallback: string): string {
  const label = value.trim();
  const validLabel = /^[\p{L}\p{M}\p{N} ._()&+-]{1,80}$/u;
  const sensitiveLabel = /\b(?:sk|gh[pousr]|github_pat|account|acct|api[_-]?key|token|secret)[_-]|\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|[a-z\d_-]{32,}|\d{8,}/i;
  return validLabel.test(label) && !sensitiveLabel.test(label) ? label : fallback;
}

export function createNotificationService(deps: {
  settings: () => Promise<GlobalAppSettings['notifications']>;
  show?: (title: string, body: string) => void;
  now?: () => number;
}) {
  const show = deps.show ?? showNativeNotification;
  const now = deps.now ?? Date.now;
  const conditions = new Map<CliId, Condition>();
  const lastAlert: Record<CliId, Partial<Record<WarningCondition, number>>> = {
    claude: {}, codex: {}, agy: {}, copilot: {}, deepseek: {}, grok: {},
  };

  async function notifyApproval(projectName: string, dept: string, _summary: string): Promise<void> {
    if (!(await deps.settings()).onApproval) return;
    const project = displayLabel(projectName, '프로젝트');
    const department = displayLabel(dept, '부서');
    show('AI-Stro 승인 대기', '[' + project + '] ' + department + ' — 승인 요청 대기 중');
  }

  async function notifyReportComplete(projectName: string, taskId: string, _aiLabel: string): Promise<void> {
    if (!(await deps.settings()).onReportComplete) return;
    const project = displayLabel(projectName, '프로젝트');
    const task = taskId.length <= 40 && /^TASK-\d{3}(?:-R\d+)?$/.test(taskId) ? taskId + ' ' : '';
    show('AI-Stro 보고서 완료', '[' + project + '] ' + task + '완료 보고서 도착');
  }

  async function notifyQuotaAlert(cli: CliId, condition: Condition, remainingPct: number | null): Promise<void> {
    const previous = conditions.get(cli) ?? 'fresh';
    conditions.set(cli, condition);
    if (condition !== 'overheated' && condition !== 'exhausted') return;
    if (CONDITION_LEVEL[condition] <= CONDITION_LEVEL[previous]) return;
    if (!(await deps.settings()).onQuotaAlert) return;

    const at = now();
    const previousAlert = lastAlert[cli][condition];
    if (previousAlert !== undefined && at - previousAlert < QUOTA_COOLDOWN_MS) return;
    const state = condition === 'exhausted' ? '방전' : '고열';
    const remaining = remainingPct !== null && Number.isFinite(remainingPct) && remainingPct >= 0 && remainingPct <= 100
      ? ' (잔여 ' + Math.round(remainingPct) + '%)' : '';
    show('AI-Stro 한도 경보', CLI_LABELS[cli] + ' — ' + state + remaining);
    lastAlert[cli][condition] = at;
  }

  /** DEC-50 · DEC-56: 권한대행 취임·원대복귀·전원 방전 알림(한도 경보 설정을 따른다). 메시지는 앱이 만든 고정 문구만. */
  async function notifyFailover(projectName: string, message: string): Promise<void> {
    if (!(await deps.settings()).onQuotaAlert) return;
    const project = displayLabel(projectName, '프로젝트');
    const body = message.replace(/[\r\n]+/g, ' ').slice(0, 160);
    show('AI-Stro 권한대행', '[' + project + '] ' + body);
  }

  return { notifyApproval, notifyReportComplete, notifyQuotaAlert, notifyFailover };
}
