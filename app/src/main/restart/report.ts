import { createHash } from 'node:crypto';
import { taskIdPattern } from '../hub-watcher/markdown';
import type { RestartItem } from './scan';

const TYPES = {
  interruptedTurn: ['중단 의심 턴', '저장 지연을 감안해 세션에서 실제 완료 여부를 대조'],
  unfinishedReport: ['미완결 보고서', '작성 진행과 보고서 완결 마커를 점검'],
  unassignedTask: ['미배정 의심 지시서', '발행 상태·사전 점검 결과와 담당 역할 확인'],
  parserRejected: ['파서 거부 지시서', '필수 필드와 계약 참조 형식 확인'],
  stalledQueue: ['정체 배정', '대기열과 현재 역할 상태 대조'],
  revDrift: ['계획 문서 리비전 경고', '해당 문서의 리비전과 변경 이력 확인'],
  contextLost: ['대화 맥락 미복원', '새 세션이 의도된 것인지 이전 진행과 대조'],
} as const;
const SAFE_STATUSES = new Set(['transcript-unconfirmed', 'missing-complete-marker', 'delivered-no-progress', 'initial-scan-skipped', 'preflight-exhausted',
  'preflight-unconfirmed', 'rejected', 'no-attempt', 'READ_FAILED', 'STARTING', 'IDLE_PROMPT', 'BUSY', 'AWAITING_USER_TUI',
  'SWITCHING_MODEL', 'PAUSED', 'EXITED', 'session-unknown', 'REV_DRIFT:STATUS', 'REV_DRIFT:CONTRACTS', 'not-resumed']);
const REPORT_LIMIT = 80;

export interface RestartCheckReport { readonly id: string; readonly text: string; readonly count: number }

export function formatRestartCheck(items: readonly RestartItem[]): RestartCheckReport | null {
  const rows = items.flatMap(item => {
    if (!Object.hasOwn(TYPES, item.type) || !SAFE_STATUSES.has(item.status)) return [];
    const [label, action] = TYPES[item.type];
    const taskId = item.taskId && taskIdPattern.test(item.taskId) ? item.taskId : '확인 필요';
    const role = item.role && /^role-(?:0|[1-9]\d{0,3})$/.test(item.role) ? ` / 역할 ${item.role}` : '';
    return [`- ${label} / 작업 ${taskId}${role} / ${item.status} / ${action}`];
  }).sort();
  if (rows.length === 0) return null;
  const text = [
    '## 앱 시작 점검 보고',
    '저장 기록과 시작 시점의 상태를 비교한 점검입니다. 재개 요청·자동 재배정·이전 승인 재전송 없이 확인만 진행해 주세요.',
    ...rows.slice(0, REPORT_LIMIT),
    ...(rows.length > REPORT_LIMIT ? [`- 보고 본문에 표시하지 않은 항목 ${rows.length - REPORT_LIMIT}건`] : []),
    '### Head 확인 항목',
    '- 저장 지연, 이미 완료된 작업, 계획 리비전 경고를 현재 상태와 대조',
    '- 빠진 보고서와 대기열을 확인하고 발견 사항 기록',
  ].join('\n');
  return { id: createHash('sha256').update(JSON.stringify(rows)).digest('hex'), text, count: rows.length };
}
