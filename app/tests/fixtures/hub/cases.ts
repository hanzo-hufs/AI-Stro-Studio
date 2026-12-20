import { createHash } from 'node:crypto';
import type { ContractRef, OverallStatus } from '../../../contracts/hub-events';

export const taskId = 'TASK-016';
export const heartbeat = '2026-12-11T09:00:00+09:00';
export const contractBytes = Buffer.from('interface Body {}\n');
export const sha = createHash('sha256').update(contractBytes).digest('hex');
export const reference: ContractRef = { id: 'C-03', path: 'app/contracts/hub.ts', version: '1.0.0', sha256: sha };

export function taskText(overrides: { size?: string; dep?: string; predecessor?: string; supersedes?: string; contract?: boolean } = {}) {
  return [
    '# 지시서',
    '- **작업 ID:** `' + taskId + '`',
    '- **작업 크기:** `' + (overrides.size ?? 'M') + '`',
    '- **의존 등급:** `' + (overrides.dep ?? 'D0') + ' 독립`',
    '- **선행 작업 / 의존성:** ' + (overrides.predecessor ?? '없음'),
    '- **대체 대상 지시서:** ' + (overrides.supersedes ?? '해당 없음'),
    '- **권장 모델 / 추론 수준:** `GPT-6.2 Sol + high` *(사유: 예제)*',
    ...(overrides.contract ? [
      '- **참조 계약 (`CONTRACTS.md` rev-1 고정):**',
      '  - `C-03` · `app/contracts/hub.ts` @ `1.0.0` / SHA-256 `' + sha + '`',
    ] : []),
    '## 1. 작업 배경',
  ].join('\n');
}

export function reportText(overall: OverallStatus = '완료', section3 = '', section5 = '', section6 = '') {
  return [
    '# 결과 보고서: [' + taskId + '] 예제',
    '- **작업 ID:** `' + taskId + '`',
    '- **전체 결과 상태:** `' + overall + '`',
    '## 3. 변경 파일 목록 및 범위 준수 증빙',
    section3,
    '## 5. 실행·검증 결과',
    section5,
    '## 6. 미완료 항목',
    section6,
    '',
    '<!-- REPORT-COMPLETE: ' + taskId + ' -->',
    '',
  ].join('\n');
}

export const heartbeatText = '<!-- IN-PROGRESS: TASK-016 / 소유자:codex / 시작 2026-12-11 09:00 / 갱신 09:00 / 진척 REQ 1/3 -->\n# 보고서';
export const statusText = [
  '- **상태판 리비전:** `rev-1`',
  '| 작업 ID | 담당 Body AI | 제목 | 상태 |',
  '| :--- | :--- | :--- | :--- |',
  '| `TASK-016` | `codex` | 예제 | `발행됨` |',
].join('\n');
export const registryText = [
  '- **등록부 리비전:** `rev-1`',
  '| 계약 ID | 계약 파일 | 버전 | SHA-256 | 확정 작업 | 상태 | 소비 작업 |',
  '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
  '| C-03 | app/contracts/hub.ts | 1.0.0 | ' + sha + ' | TASK-013 | 고정 | TASK-016 |',
].join('\n');
export const ownersText = [
  '| 발령 번호 | 표준 세션 이름 | AI | 지휘 직책 | 소속 부서 (겸임 시 쉼표) |',
  '| :--- | :--- | :--- | :--- | :--- |',
  '| B-01 | [ 예제 : Codex / Body ] | codex | Body (부서장) | 전산/개발, QA/감사 |',
  '',
  '| AI | 현재 요금제 | 상대 토큰 예산 | 권장 작업 비중 |',
  '| :--- | :--- | :--- | :--- |',
  '| Codex (GPT) | Plus | 소 | 약 15~25% |',
].join('\n');
