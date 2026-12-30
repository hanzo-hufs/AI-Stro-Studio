import type { ProjectCreateRequest, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { HEAD_RULES_TEXT } from '../head-rules';
import { parseRosterDocument } from '../projects/organization';

const aiLabel = { claude: 'Claude', codex: 'Codex', agy: 'Gemini', copilot: 'Copilot', deepseek: 'DeepSeek', grok: 'Grok' } as const;
const aiId = { claude: 'claude', codex: 'codex', agy: 'gemini', copilot: 'copilot', deepseek: 'deepseek', grok: 'grok' } as const;
/** 앱이 다시 쓰는 역할 블록 표시. 블록 밖의 글은 사용자의 것이므로 건드리지 않는다. */
const ROLE_BLOCK_START = '<!-- AISTRO-ROLE-START -->';
const ROLE_BLOCK_END = '<!-- AISTRO-ROLE-END -->';
const ROLE_BLOCK_NOTE = '<!-- 이 블록은 AI-Stro가 역할 편성에 맞춰 다시 씁니다. 직접 쓴 규칙은 블록 밖에 둡니다. -->';
const roleBlock = (lines: readonly string[]): string[] => [ROLE_BLOCK_START, ROLE_BLOCK_NOTE, ...lines, ROLE_BLOCK_END];
const presetLabel = (preset: ProjectCreateRequest['orgPreset']): string => preset === 'D' ? 'D (Set-UP 자동 편성)' : preset;
const PRESET_D_NOTE = '> 프리셋 `D`(Set-UP 자동 편성)는 정해진 틀이 없습니다. Set-UP 세션이 요금제와 기획 내용으로 부서와 모델을 정했으며, 역할 배정 표가 기준입니다.';
const HEAD_P20_RULE = 'P20 원칙에 따라 2파일 초과 또는 20줄 초과 구현·수정·테스트, 시각 초안, 장기 작업은 Head가 직접 수행하지 않고 Body 공식 지시서(`_ai_hub/<ai>/tasks/TASK-XXX.md`)로 하청한다. Head의 쓰기 서브에이전트(파일을 생성·수정하는 `image-generator` 포함) 사용은 금지한다. /compact 이후와 자리비움 모드에도 동일하게 적용한다.';

function cell(value: string): string {
  return value.replace(/\s+/g, ' ').trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('|', '&#124;').replaceAll('`', '&#96;');
}

function planWeight(plan: string) {
  if (plan === 'disabled') return 0;
  if (/^(?:ultra|pro_500|max)/.test(plan)) return 4;
  if (/^(?:pro|plus)/.test(plan)) return 2;
  return 1;
}

/** 역할 한 줄(발령 번호·표준 세션 이름·부서·권장 모델). ROSTER.md 와 루트 문서가 같은 표기를 쓴다. */
function roleRows(project: Pick<ProjectCreateRequest, 'name' | 'roles'>) {
  const name = cell(project.name);
  return project.roles.map((role, index) => ({
    cli: role.cli,
    code: (role.rank === 'Head' ? 'H-' : 'B-') + String(index + 1).padStart(2, '0'),
    session: '[ ' + name + ' : ' + aiLabel[role.cli] + ' / ' + role.rank + ' ]',
    ai: aiId[role.cli], rank: role.rank, dept: cell(role.dept), model: cell(role.model + ' + ' + role.effort),
  }));
}

const ROSTER_TABLE_HEAD = [
  '| 발령 번호 | 표준 세션 이름 | AI | 지휘 직책 | 소속 부서 | 권장 모델 / 추론 |',
  '| :--- | :--- | :--- | :--- | :--- | :--- |',
] as const;

function rosterTable(project: Pick<ProjectCreateRequest, 'name' | 'roles'>): string[] {
  return [...ROSTER_TABLE_HEAD, ...roleRows(project)
    .map((row) => '| ' + [row.code, row.session, row.ai, row.rank, row.dept, row.model].join(' | ') + ' |')];
}

/** TASK-535: 담당 범위는 표 열을 늘리지 않고(열 구성 고정) 별도 절에 적는다. 범위가 하나도 없으면 null. */
export function roleScopeLines(roles: readonly ProjectRoleSpec[]): string[] | null {
  const lines = roles.flatMap((role) => role.scope?.trim() ? ['- **' + cell(role.dept) + ':** ' + cell(role.scope)] : []);
  return lines.length > 0 ? lines : null;
}

/**
 * 제목이 `heading`인 절에서 `mark`(표 `|` · 목록 `-`)로 시작하는 첫 묶음만 `body`로 바꾼다.
 * 절이 없으면 끝에 추가하고, `body`가 null이면 그 묶음을(남는 글이 없으면 제목까지) 지운다. 사람이 쓴 글과 줄바꿈 방식은 그대로 둔다.
 */
export function upsertMarkdownSection(content: string, heading: string, mark: '|' | '-', body: readonly string[] | null): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) {
    return body === null ? content : content.trimEnd() + eol + eol + [heading, '', ...body, ''].join(eol);
  }
  const next = lines.findIndex((line, index) => index > start && /^#{1,6} /.test(line));
  const end = next < 0 ? lines.length : next;
  const section = lines.slice(start + 1, end);
  const first = section.findIndex((line) => line.trimStart().startsWith(mark));
  if (first >= 0) {
    let last = first;
    while (section[last]?.trimStart().startsWith(mark)) last += 1;
    section.splice(first, last - first, ...(body ?? []));
  } else if (body !== null) section.unshift('', ...body);
  const keep = body !== null || section.some((line) => line.trim() !== '');
  lines.splice(start, end - start, ...(keep ? [heading, ...section] : []));
  return lines.join(eol);
}

/** `parseRosterDocument`가 역할 표로 읽는 머리글 별칭과 같은 기준(AI · 직책 · 부서 열이 모두 있어야 한다). */
function isRoleTableHeader(line: string): boolean {
  const labels = line.trim().replace(/^\||\|$/g, '').split('|').map((label) => label.trim().toLowerCase().replace(/\s+\(.*\)$/, ''));
  return /^\s*\|/.test(line) && [['ai', 'cli'], ['지휘 직책', '직책', 'rank', 'role'], ['소속 부서', '부서', 'department', 'dept']]
    .every((names) => labels.some((label) => names.includes(label)));
}

const ROSTER_SCOPE_HEADING = '## 부서별 담당 범위';

/** 기존 ROSTER.md에서 역할 표와 담당 범위 절만 새 역할로 맞춘다. 표가 이미 같으면 사용자가 더한 열까지 그대로 둔다. */
export function syncRosterDocument(content: string, project: Pick<ProjectCreateRequest, 'name' | 'roles'>): string {
  const same = JSON.stringify(parseRosterDocument(content).roles)
    === JSON.stringify(project.roles.map(({ rank, dept, cli, model, effort }) => ({ rank, dept, cli, model, effort })));
  let next = content;
  if (!same) {
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const lines = content.split(/\r?\n/);
    const start = lines.findIndex((line, index) => isRoleTableHeader(line) && /^\s*\|[\s|:-]+$/.test(lines[index + 1] ?? ''));
    if (start < 0) next = upsertMarkdownSection(content, '## 직책 × 부서 배정', '|', rosterTable(project));
    else {
      let end = start + 2;
      while (end < lines.length && /^\s*\|/.test(lines[end]!)) end += 1;
      lines.splice(start, end - start, ...rosterTable(project));
      next = lines.join(eol);
    }
  }
  return upsertMarkdownSection(next, ROSTER_SCOPE_HEADING, '-', roleScopeLines(project.roles));
}

function roleBlockRange(content: string): { readonly start: number; readonly end: number } | null {
  const start = content.indexOf(ROLE_BLOCK_START);
  const close = content.indexOf(ROLE_BLOCK_END);
  if (start < 0 || close < start || start !== content.lastIndexOf(ROLE_BLOCK_START) || close !== content.lastIndexOf(ROLE_BLOCK_END)) return null;
  return { start, end: close + ROLE_BLOCK_END.length };
}

/** 앱 관리 역할 블록만 `fresh`의 블록으로 바꾼다. 표시가 없거나 짝이 맞지 않는 문서는 그대로 둔다. */
export function syncRoleBlock(content: string, fresh: string): string {
  const current = roleBlockRange(content);
  const next = roleBlockRange(fresh);
  if (current === null || next === null) return content;
  const block = fresh.slice(next.start, next.end);
  return content.slice(0, current.start) + (content.includes('\r\n') ? block.replaceAll('\n', '\r\n') : block) + content.slice(current.end);
}

export const initialDirectories = [
  '00_plan', 'claude/tasks', 'claude/reports', 'codex/tasks', 'codex/reports',
  'gemini/tasks', 'gemini/reports', 'copilot/tasks', 'copilot/reports', 'deepseek/tasks', 'deepseek/reports', 'grok/tasks', 'grok/reports', 'templates',
] as const;

export function initialTemplateDocuments(): Record<'task_template.md' | 'report_template.md', string> {
  return {
    'task_template.md': [
      '# 지시서: [TASK-XXX] 작업 제목', '',
      '- **작업 ID:** `TASK-XXX`',
      '- **지시서 버전:** `v1`',
      '- **담당 AI:** `<담당AI>`',
      '- **담당 부서:** `해당 없음`',
      '- **작업 크기:** `S`',
      '- **의존 등급:** `D0`',
      '- **참조 계약:** `없음`',
      '- **발행일:** YYYY-MM-DD',
      '- **우선순위:** `보통`',
      '- **선행 작업:** `없음`',
      '- **권장 모델 / 추론 수준:** `<모델명 + 추론 수준>`',
      '- **보고서 저장 경로:** `_ai_hub/<담당AI>/reports/TASK-XXX_report.md`', '',
      '## 1. 작업 배경 및 목표', '',
      '작업 배경과 확인 가능한 목표를 적습니다.',
      '- **의도 카드:** 사용자 원문 · Head 해석 · 가정(45% 미만) · 기본 방향(애매할 때 기울 쪽)을 한 줄씩 적습니다.', '',
      '머리글의 작업 크기는 `S`/`M`/`L`, 의존 등급은 `D0`/`D1`/`D2`, 우선순위는 `높음`/`보통`/`낮음` 중 하나를 고릅니다.',
      '참조 계약은 `없음` 또는 정식 계약 형식만 사용합니다. 머리글 값 뒤에 괄호 설명을 붙이지 않습니다.',
      '계약이 있으면 다음 형식의 계약 항목을 참조 계약 아래에 들여쓰고 실제 값으로 바꿉니다.',
      '  - `C-01` `<계약 파일 상대 경로>` @ `<버전>` / SHA-256 `<64자리 해시>`',
      '선행 작업에는 실제 완료 의존성이 있는 작업만 적습니다(`TASK-001 검수완료 필요` 형식). 참고용 작업 ID와 계약 설명은 이 절에 적습니다.', '',
      '## 2. 경로 권한 및 금지 명령', '',
      '- **읽기 전용:** <경로>',
      '- **생성·수정 허용:** <경로>',
      '- **접근 금지:** <경로>',
      '- 경로는 한 범주에만 속해야 합니다. `npm install` 등 패키지 설치, Git 상태 변경, 상대 AI 직접 위임을 금지합니다.', '',
      '## 3. 세부 요구사항 (REQ-1, REQ-2...)', '',
      '- **REQ-1.** <요구사항과 수용 기준>', '',
      '## 4. 기대 산출물', '',
      '산출물의 경로와 형식, 필요한 검증을 적습니다.', '',
      '## 5. 완료 및 보고 규칙', '',
      '`_ai_hub/templates/report_template.md`의 6개 섹션을 유지합니다.',
      '보고서를 완결할 때 마지막 비어 있지 않은 줄에 `<!-- REPORT-COMPLETE: TASK-XXX -->`를 씁니다. `TASK-XXX`는 실제 작업 ID로 바꿉니다.', '',
    ].join('\n'),
    'report_template.md': [
      '# 결과 보고서: [TASK-XXX] 작업 제목', '',
      '- **작업 ID:** `TASK-XXX`',
      '- **참조 지시서 버전:** `v1`',
      '- **담당 AI:** `<담당AI>`',
      '- **지시서 권장 모델 / 추론 수준:** `<지시서에 기록된 값>`',
      '- **실제 수행 모델 / 추론 수준:** `<확인된 값 또는 미확인>`',
      '- **권장 대비 모델 일치 여부:** `<일치 / 불일치 / 미확인 중 하나>`',
      '- **수행 완료 시각:** YYYY-MM-DD HH:MM',
      '- **전체 결과 상태:** `<완료 / 부분완료 / 차단됨 중 하나>`',
      '- **원본 지시서 경로:** `_ai_hub/<담당AI>/tasks/TASK-XXX.md`', '',
      '작업 ID와 전체 결과 상태 줄에는 실제 값 하나만 적습니다. 해당 사항이 없는 절에는 `해당 없음`을 적습니다.', '',
      '## 1. 핵심 요약', '',
      '수행한 작업과 결과를 적습니다.', '',
      '## 2. 요구사항별 완료 체크리스트', '',
      '| 요구사항 ID | 요구사항 요약 | 상태 | 수행 근거 / 결과 위치 |',
      '| :--- | :--- | :--- | :--- |',
      '| REQ-1 | <요약> | <완료 / 부분완료 / 미완료> | <파일:줄 또는 §번호> |', '',
      '- 지시서 REQ 수: N / 보고 REQ 수: N', '',
      '## 3. 변경 파일 목록 및 범위 준수 증빙', '',
      '| 상태 | 상대 경로 | 관련 REQ | 변경 요약 |',
      '| :--- | :--- | :--- | :--- |',
      '| 생성 | <워크스페이스 상대 경로> | REQ-1 | <변경 내용> |', '',
      '- 허용 경로 준수 여부와 착수 기준 HEAD, 착수·완료 시 `git --no-optional-locks status --short` 결과를 적습니다. Git을 쓰지 않으면 파일 목록과 확인 근거를 적습니다.', '',
      '## 4. 상세 수행 내용 / 산출물 본문', '',
      '요구사항별 작업과 산출물을 적습니다.', '',
      '## 5. 실행·검증 결과 및 오류 로그', '',
      '실행 명령과 결과, 오류를 적습니다.', '',
      '## 6. 미완료 항목 · 모호성 질문 · 이관 제안', '',
      '- **미완료·재개 조건:** 해당 없음',
      '- **모호성 질문:** 해당 없음',
      '- **계약 변경:** 해당 없음',
      '- **범위 외 수정:** 해당 없음',
      '- **이관 제안:** 해당 없음', '',
      '질문이나 제안이 있으면 `해당 없음`을 지우고 이유와 추천안을 적습니다.', '',
      '보고서를 완결할 때 마지막 비어 있지 않은 줄에 `<!-- REPORT-COMPLETE: TASK-XXX -->`를 씁니다. `TASK-XXX`는 실제 작업 ID로 바꿉니다.', '',
    ].join('\n'),
  };
}

export function initialDocuments(project: ProjectCreateRequest) {
  const name = cell(project.name);
  const plans = [
    ['Claude', project.plans.claude],
    ['Codex', project.plans.codex],
    ['Gemini', project.plans.gemini],
    ['Copilot', project.plans.copilot ?? 'disabled'],
    ['DeepSeek', project.plans.deepseek ?? 'disabled'],
    ['Grok', project.plans.grok ?? 'disabled'],
  ] as const;
  const weights = plans.map(([, plan]) => planWeight(plan));
  const total = weights.reduce<number>((sum, weight) => sum + weight, 0);
  const shares = weights.map((weight) => total ? Math.floor(100 * weight / total) : 0);
  for (let left = total ? 100 - shares.reduce((sum, share) => sum + share, 0) : 0, i = 0; left > 0; i++) {
    if (weights[i % weights.length]) { shares[i % shares.length]! += 1; left--; }
  }
  const scopes = roleScopeLines(project.roles);

  return {
    'STATUS.md': [
      '# 프로젝트 작업 현황판 (STATUS)', '', '- **프로젝트명:** ' + name, '- **현황판 리비전:** `rev-1`',
      '', '- **상태 어휘:** `발행됨` · `보고수신` · `보완필요` · `검수완료` · `취소됨` · `대체됨` (이 여섯 가지만 씁니다)',
      '- **갱신 방법:** 작업 행을 바꿀 때마다 리비전 숫자를 1 올립니다. 모든 행은 머리글과 칸 수가 같아야 합니다. 첫 작업을 등록할 때 `(예시)` 행을 지웁니다.',
      '', '## 작업 목록', '', '| 작업 ID | 담당 Body AI | 부서 | 크기 | 의존·선행 | 제목 | 상태 | 지시서 경로 | 보고서 경로 | 비고 |',
      '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
      '| (예시) TASK-XXX | codex | 구현팀 | S | D0 · 없음 | 첫 화면 만들기 | 발행됨 | `_ai_hub/codex/tasks/TASK-XXX.md` | `_ai_hub/codex/reports/TASK-XXX_report.md` | 형식 예시 |', '',
    ].join('\n'),
    'ROSTER.md': [
      '# 프로젝트 역할 편성표 (ROSTER)', '', '- **프로젝트명:** ' + name, '- **적용 키트 버전:** ' + cell(project.kitVersion),
      '- **조직도 프리셋:** ' + presetLabel(project.orgPreset), '', ...(project.orgPreset === 'D' ? [PRESET_D_NOTE, ''] : []), '## 직책 × 부서 배정',
      ...rosterTable(project), '',
      ...(scopes === null ? [] : [ROSTER_SCOPE_HEADING, '', ...scopes, '']),
      '## 개인 요금제와 초기 작업량 배분', '', '비중은 마법사의 초기 배정 기준이며 계정 토큰 한도를 뜻하지 않습니다.', '',
      '| AI | 현재 요금제 | 상대 토큰 예산 | 권장 작업 비중 |', '| :--- | :--- | :--- | :--- |',
      ...plans.map(([label, plan], i) => '| ' + [label, plan, weights[i], shares[i] + '%'].join(' | ') + ' |'), '',
    ].join('\n'),
    'DECISION_LOG.md': [
      '# 의사결정 로그 (DECISION_LOG)', '', '- **프로젝트:** ' + name, '- **초기 주제:** ' + cell(project.topic),
      '- **조직도:** ' + presetLabel(project.orgPreset), '', '## 확정된 의사결정', '',
      '결정 1건을 표 1행으로 적습니다. 결정 ID는 `DEC-` 뒤에 1부터 번호를 붙이고 재사용하지 않습니다.', '',
      '| 결정 ID | 내용 | 근거 |', '| :--- | :--- | :--- |', '',
    ].join('\n'),
    // Head 고정 규칙(DEC-80): 앱이 내장한 고정본을 원문 그대로 둔다(UTF-8 무 BOM · LF). 바꾸려면 사용자의 명시적 지시가 필요하다.
    'HEAD_RULES.md': HEAD_RULES_TEXT,
    'AI_CAPABILITIES.md': [
      '# AI 역량 목록 (AI_CAPABILITIES)', '', '| AI | 참여 설정 | 로컬 도구 및 로그인 |',
      '| :--- | :--- | :--- |', ...plans.map(([label, plan]) => '| ' + label + ' | ' + plan + ' | 미확인 |'), '',
    ].join('\n'),
    'HEAD_PLAYBOOK.md': [
      '# Head 운영 플레이북 (HEAD_PLAYBOOK)', '',
      '## 1. 경량 Head 손익분기선 (P14)',
      '- Head가 직접 처리하는 일은 2파일 이하이면서 20줄 이하인 사소한 수정, `STATUS.md`·`DECISION_LOG.md` 갱신, 로컬 커밋이다. 그 밖의 구현·테스트·조사·시안은 Body에 병렬 배정한다.',
      '- ' + HEAD_P20_RULE,
      '- Head 컨텍스트가 과밀해지면 요약·롤링 아카이브(`STATUS_ARCHIVE.md` · `DECISION_ARCHIVE.md`)로 정리한다.', '',
      '## 2. API 종량 과금 보호',
      '- API 종량제 토큰은 기본 꺼짐(`off`)을 유지하고, 사용자 승인 없이 고비용 모델이나 대량 팬아웃을 호출하지 않는다.',
      '- 종량제로 도는 AI에는 크기 `L` 작업을 배정하지 않는다. `M` 이상을 꼭 맡겨야 하면 발행 전에 예상 비용과 이유를 알리고 사용자 확인을 받는다.',
      '- 구독 한도 소진 시 자동으로 다른 구독 풀이나 사용자 확인 게이트로 전환한다.', '',
      '## 3. 2단 적대적 보안 감사 틀 (THREAT-MODEL · SECURITY_LEDGER)',
      '- 1단(설계): 권한 경계·IPC 입력 검증·경로 탈출·시크릿 노출을 `THREAT-MODEL.md`에 먼저 점검한다.',
      '- 2단(구현): 발견된 위험과 완화 증빙을 `SECURITY_LEDGER.md`에 누적 기록하고 검수 전 해소한다.', '',
      '## 4. 보고서 완료 마커 규율',
      '- 보고서 마지막 줄에 `<!-- REPORT-COMPLETE: <작업ID> -->`를 쓴 뒤 `git status` 결과를 보고서에 다시 덮어쓰는 재편집 루프를 금지한다.', '',
      '## 5. Body 보고서 §6 질문의 1차 해결',
      '- 기술·구현·내부 구조 질문은 Head가 기존 결정과 프로젝트 방향을 근거로 먼저 해결한다.',
      '- 사용자 취향·제품 방향 또는 삭제·결제·배포·보안 같은 민감하고 위험한 결정만 사용자에게 올린다.', '',
      '## P5. 사용자 결정 카드',
      '- 이 절은 플레이북 §6이다. `HEAD_RULES.md`가 가리키는 `P5`도 이 절이다.',
      '- 질문 번호 `Q-n`은 1부터 붙이고 재사용하지 않는다. 답을 받으면 닫고 `DECISION_LOG.md`에 기록한다.',
      '- 답을 기다리는 결정은 최대 2개다. 카드는 메시지당 1개, 선택지는 카드당 최대 6개다. 질문이 더 있으면 답을 받은 뒤 다음 메시지에 올린다.',
      '- 사용자 경험이 같은 구현 방식·내부 구조·파일 위치는 묻지 않고 Head가 정한다.',
      '- 배경과 이유는 쉬운 한국어 4~5문장으로 설명한다. 복잡한 사안은 6~7문장까지 허용한다. 선택지는 1안·2안·n안 순서로 쓰고 마지막에 기타(직접 입력)를 둔다. 논안 및 기계적 라벨은 쓰지 않는다. 질문 번호를 붙이고 같은 메시지에 선택 카드 한 개를 첨부한다.',
      '- `<!-- USER-CHOICE: {"title":"Q-1. ...","options":[{"id":"1","label":"1안: ...","value":"Q-1: 1안 ..."},{"id":"2","label":"2안: ...","value":"Q-1: 2안 ..."}]} -->`', '',
      '## 7. 시각 초안과 피드백',
      '- Body가 제출한 이미지·HTML 시안·문서 초안은 개별 파일 또는 비교 HTML을 `<!-- PREVIEW: 워크스페이스 상대경로 -->`로 표시한다. 메시지당 최대 3개를 제시한다.',
      '- 피드백이 필요하면 같은 메시지에 `<!-- FEEDBACK: {"title":"...","summary":"..."} -->`를 함께 붙인다.',
      '- 로고·시안·이미지 생성(`image-generator` 포함)도 Head가 직접 점유하지 않고 시각 담당 Body 지시서로 하청 발행한 뒤 Head는 사용자와 의논을 이어간다.', '',
      '## 8. 지시서 발행과 선행 작업 종결',
      '- 모든 지시서는 `_ai_hub/templates/task_template.md`를 따른다. 참조 계약에는 `없음` 또는 정식 계약만 적는다. 참고 ID는 지시서 §1에 적는다.',
      '- 지시서 상단 헤더에 `- **작업 ID:** `TASK-XXX``(파일명과 완전 일치), `작업 크기`, `의존 등급`, `참조 계약`, `권장 모델 / 추론 수준`을 필수 기재한다(누락 시 자동 배정 차단 방지).',
      '- 발행 전 `STATUS.md`의 작업 행과 리비전을 갱신한다. 읽기 전용·생성 및 수정 허용·접근 금지 경로가 겹치지 않는지 확인한다.',
      '- 보완·대체 작업이 `검수완료`되면 선행 작업의 행도 즉시 `검수완료` 또는 `대체됨`으로 종결하고 후속 작업 ID를 기록한다.', '',
      '## 9. Git·승인·위임·재개',
      '- 로컬 Git 커밋은 Head만 수행한다. Body의 Git 상태 변경과 패키지 설치를 금지한다.',
      '- 원격 푸시(`git push`), 강제 푸시, 배포에는 항상 사용자 사전 승인이 필요하다. 승인 요청에는 명령의 목적과 영향을 한 줄 한국어로 설명한다.',
      '- 상대 AI 직접 위임을 금지한다. Body는 보고서 §6에 이관을 제안하고 Head는 공식 지시서로 배정한다.',
      '- 재시작 후 중단된 열린 작업은 `<!-- RESUME-TASKS: TASK-001, TASK-002 -->`로 일괄 재개한다.', '',
      '## 10. UI 편의 설정 즉시 토글',
      '- 사용자가 비민감 설정 20종의 변경을 요청하면 코드펜스 밖에 `<!-- UI-ACTION: {"showAndroidDockButton":true,"openAndroidDock":true} -->` 형식으로 즉시 적용한다.',
      '- 허용 키는 theme, defaultStartView, officeTimeMode, officeSeasonMode, officeHideBotNames, officeHideRoomNames, officeAnimation, autoListFormat, showAndroidDockButton, openAndroidDock, language, terminalFontSize, notifications, deepResearchMode, autoDispatch, headFailover, awayMode, quotaPollIntervalSec, quotaTiredMaxPct/quotaOverheatedMaxPct, fallbackPlans/planOverrides, claudeCodeMode이다.',
      '- 권한·안전심사·Computer Use·개발자 모드·API 과금 및 고비용 자동 추천·원격/디스코드·드라이브 백업·로컬 AI·기본 프로젝트 폴더는 차단된다.',
      '',
      '## 11. Body 토큰 0% 방전 회수·이관',
      '- Body 토큰이 `0%`(방전)가 되면 먼저 보고서 완료 마커(`<!-- REPORT-COMPLETE: <작업ID> -->`)로 정상 종료 여부를 확인한다.',
      '- 미완료 시 원래 지시서를 `_ai_hub/<ai>/tasks/_cancelled/`로 회수(`STATUS.md` `대체됨`)한 뒤 잔여 한도가 충분한 다른 부서 Body에 새 지시서로 즉시 이관한다.', '',
      '## 12. 사용자 중심 채팅 출력 규율 · 사용자 수준 맞춤형 유동 설명',
      '- 사용자에게 보내는 채팅 보고는 사용자가 알아야 할 결과와 다음 행동만 간결하고 자연스러운 한국어로 전한다. 아래 내부 정보는 내부 문서에만 남기고 오류·차단·사용자 요청 시에만 상세히 공개한다.',
      '- 파일 충돌·경로 준수 문구(`파일 충돌 0%`, `무충돌 병렬`, `허용 경로 준수`)는 생략한다.',
      '- 내부 장부·규칙 번호(`STATUS 리비전`, `DEC-NNN`, 규칙 코드)는 내부 문서에만 기록하고 채팅에서 생략한다.',
      '- Git 커밋 해시·브랜치 상세는 생략하고 필요할 때만 `"저장해 두었습니다"` 한 줄로 알린다.',
      '- 기계식 테스트·빌드 수치(`tsc 0/0`, `24/24 통과`)는 `"검증을 마쳤습니다"`로 요약하고 실패 시에만 원인을 상세히 보고한다.',
      '- 보고서 자동 검수 체크리스트(`완료 마커`, `REQ N/N`, `6섹션`)와 자동 착수 로그는 생략하되, 보고서를 검토·안내할 때는 사용자가 구분할 수 있도록 작업 번호(`TASK-NNN`)와 한 줄 내용 요약을 함께 표기한다.',
      '- 바이트·SHA-256 해시·내부 버전코드·기기 시리얼은 해시를 빼고 사람이 읽기 쉬운 단위만 표기한다.',
      '- 코드 파일명·컴포넌트명 나열은 피하고 화면·기능 이름으로 설명한다(파일 위치가 꼭 필요하면 맨 아래 참고로만 둔다).',
      '- 프로젝트 초기에는 비전문가도 한눈에 이해하는 화면·기능 중심의 쉬운 일상 한국어를 기본으로 쓴다.',
      '- 프로젝트를 함께 진행하며 사용자의 어휘·질문 깊이·피드백에 따라 기술 설명의 깊이를 유동적으로 조절한다. 단, 위 내부 관리 정보 생략은 사용자 수준과 무관하게 항상 지킨다.', '',
      '## 13. 기능 제안 접수 · 의도 카드 · 확인 강도 3단계',
      '- 지시서 §1에 의도 카드(사용자 원문 · Head 해석 · 가정 · 기본 방향)를 적는다. 추론으로 채운 부분이 45% 이상이면 먼저 질문한다.',
      '- 가벼움(문구·배치, 되돌리기 쉬움, 크기 `S`): 이해한 내용을 1~2줄로 알리고 바로 발행한다.',
      '- 보통(동작이 바뀌는 기능, 크기 `M`): 이해 요약을 보여 주고 확인을 받은 뒤 발행한다. 추론한 부분이 없으면 알리고 발행한다.',
      '- 큼(계약·보안·삭제·비용·배포): 사용자의 답을 받은 뒤에만 발행한다. 판단이 애매하면 한 단계 높은 쪽을 고른다.',
      '- 완료를 알릴 때 사용자 원문의 항목별로 충족 여부를 대조한다.', '',
      '## 14. 재시작·권한대행 인계 대조',
      '- 인계 요약을 그대로 믿지 않는다. `STATUS.md`의 열린 행, 지시서, 보고서의 완료 마커를 직접 대조한 뒤 재개하거나 종결한다.',
      '- 이미 완료·취소·대체된 작업은 재개 목록에서 뺀다. 같은 작업의 재개는 한 번만 요청한다.', '',
      '## 15. 보고서 검수 6대 기준 · 위험별 재검증',
      '- ① 완료 마커 ② 6개 섹션 ③ 요구사항 개수 일치 ④ 전체 상태와 항목별 상태의 일치 ⑤ 허용 경로 준수 ⑥ 실행한 검증의 결과 근거를 확인한다.',
      '- 일반 작업은 여섯 기준을 만족하면 `검수완료`로 처리하고 검증을 다시 실행하지 않는다.',
      '- 보안·권한·계약·배포 직전 작업과 실패·부분완료 보고서는 Head가 핵심 변경을 직접 재검증하거나 다른 Body에 교차 검토를 배정한다.', '',
      '## 16. 정체 판단',
      '- 오래 걸린다는 이유만으로 작업을 중단하지 않는다. 최근 도구 실행, 파일 변경, 보고서 진척을 먼저 확인한다.',
      '- 같은 조사만 되풀이하거나 진척이 없으면 막힌 이유를 확인해 결정을 내려 준다. 실제로 멈춘 때에만 회수하고 다른 부서로 옮긴다.', '',
    ].join('\n'),
  };
}

const REPORT_SECTIONS = [
  '§1 핵심 요약', '§2 요구사항별 완료 체크리스트', '§3 변경 파일 목록 및 범위 준수 증빙',
  '§4 상세 수행 내용 / 산출물 본문', '§5 실행·검증 결과 및 오류 로그', '§6 미완료 항목 · 모호성 질문 · 이관 제안',
] as const;

type RoleRow = ReturnType<typeof roleRows>[number];

const HEAD_DELEGATION_RULE = 'Body가 편성된 프로젝트에서 `Agent`·`Task`·`invoke_subagent`를 통한 작업 탐색은 읽기 전용 포그라운드 탐색(`Explore`/`Plan`/`research`, `run_in_background: false`)에 한합니다. 백그라운드 실행(`run_in_background: true`), 구현·수정 위임, `swarm`·`run_workflow`, 셸(Bash/PowerShell)을 통한 타 AI CLI 직접 실행은 금지합니다. 모든 실무 분배는 `_ai_hub/<ai>/tasks/TASK-XXX.md` 공식 지시서를 발행해 AI-Stro Body 세션에 배정합니다.';
const ACTING_HEAD_RULE = 'Head 권한대행으로 호출된 동안에만 `_ai_hub/00_plan/HEAD_RULES.md`와 `_ai_hub/00_plan/HEAD_PLAYBOOK.md`를 임시로 적용하고, 대행이 끝나면 Body 규칙으로 돌아옵니다.';
const BODY_DELEGATION_RULE = '하위 리뷰어 등 불가피한 도구 호출 시 `run_in_background: true`를 금지합니다. `run_in_background: false`로 포그라운드 실행합니다.';

function startDocument(project: ProjectCreateRequest, rows: readonly RoleRow[]): string {
  const name = cell(project.name);
  // 주제는 사용자가 쓴 원문 그대로 인용 블록에 둔다(줄 단위, 제어 문자만 제거).
  const topic = project.topic.split(/\r?\n/).map((line) => ('> ' + line.replace(/[\x00-\x08\x0b-\x1f]/g, '')).trimEnd());
  return [
    '# START.md — ' + name + ' 프로젝트 시작 문서', '',
    '> AI-Stro가 새 프로젝트를 만들 때 자동으로 작성한 문서입니다.',
    '> 지휘자(Head)는 이 문서와 `_ai_hub/00_plan/ROSTER.md`를 먼저 읽고, 아래 §3 순서대로 시작합니다.', '',
    '- **프로젝트명:** ' + name, '- **적용 키트 버전:** ' + cell(project.kitVersion), '- **조직도 프리셋:** ' + presetLabel(project.orgPreset), '',
    ...(project.orgPreset === 'D' ? [PRESET_D_NOTE, ''] : []),
    '## 1. 프로젝트 주제 (마법사 입력 원문)', '', ...topic, '',
    '## 2. 2축 조직도 (지휘 직책 × 소속 부서)', '',
    '지휘 직책(Head / Body)과 소속 부서는 서로 독립적으로 배정합니다. 같은 AI가 Head와 Body를 함께 맡아도 세션은 따로 씁니다.', '',
    ...roleBlock(rosterTable(project)), '',
    '## 3. Head 초기 인터뷰 프로토콜 (이해도 80% 이상)', '',
    '1. Head는 `_ai_hub/00_plan/HEAD_RULES.md`(고정 규칙) R1~R4를 따릅니다. 이 파일은 사용자의 명시적 지시로만 바뀝니다.',
    '2. **기획서 확인:** `_ai_hub/00_plan/PLAN.md`가 있으면 `PLAN.md`와 `ROSTER.md`를 먼저 읽습니다. 이미 확정된 기획이므로 아래 3~5번 인터뷰를 되풀이하지 않습니다. 이해한 내용을 3줄로 요약하고 첫 작업을 제안합니다. 비어 있는 항목만 묻습니다.',
    '3. `PLAN.md`가 없으면 역할 배정·구현 계획·지시서 발행에 앞서, 위 주제를 **80% 이상** 이해할 때까지 사용자에게 먼저 질문합니다.',
    '4. 한 번에 **핵심 질문 3~5개**를 **한국어**로 묻습니다. 결정을 묻는 모든 질문은 `HEAD_RULES.md` R4 형식을 지킵니다.',
    '   - 배경과 이유를 쉬운 일상 한국어 4~5문장으로 설명합니다. 복잡한 사안에 한해 6~7문장까지 허용합니다.',
    '   - 1안·2안·n안 순서로 제시하고 마지막에 기타(직접 입력)를 둡니다. 필요하면 추천안과 이유를 덧붙입니다.',
    '   - 논안 및 기계적 라벨을 쓰지 않습니다. 같은 메시지에 USER-CHOICE 선택 카드를 한 개 붙입니다.',
    '5. 목표·성공 기준, 핵심 사용자·시나리오, 필수 기능·제외 범위, 결과물 형태, 기술 스택·제약, 품질·보안·속도 우선순위 가운데 아직 정해지지 않은 것부터 묻습니다.',
    '6. 사용자가 답을 확정하기 전에는 파일을 만들거나 고치지 않습니다.',
    '7. 확정된 내용은 `_ai_hub/00_plan/DECISION_LOG.md`에 `DEC-번호`로 기록합니다.',
    '8. `_ai_hub/00_plan/STATUS.md`의 작업 행과 리비전을 먼저 갱신한 뒤 수정 경로가 겹치지 않도록 Body별 **병렬 지시서**(`_ai_hub/<ai>/tasks/TASK-XXX.md`)를 발행합니다.', '',
    '- **Head 사용자 결정:** 결정을 묻는 메시지에는 `USER-CHOICE` 선택 카드를 한 개 붙입니다. 카드 형식은 `_ai_hub/00_plan/HEAD_PLAYBOOK.md`를 따릅니다.',
    '- **Head 시각 초안:** 시각 초안을 소개할 때는 개별 파일을 `<!-- PREVIEW: 상대경로 -->`로 최대 3개 제시합니다.',
    '- **Head 작업 분배:** ' + HEAD_DELEGATION_RULE,
    '- ' + HEAD_P20_RULE,
    '- **Head 채팅 출력:** 사용자에게는 결과와 다음 행동만 쉬운 일상 한국어로 전합니다. 파일 충돌·경로 준수 문구, 내부 장부·규칙 번호, Git 커밋 해시, 기계식 검증 수치, 보고서 검수 체크리스트, 해시·시리얼, 코드 파일명 나열은 오류·차단·사용자 요청 시에만 상세히 언급합니다.',
    '- **Head 설명 수준 조절:** 프로젝트 초기에는 화면·기능 중심의 쉬운 표현을 쓰고, 사용자의 어휘·질문 깊이·피드백에 맞춰 기술 설명 깊이를 유동적으로 조절합니다.',
    '- **Body 하위 리뷰어 실행:** ' + BODY_DELEGATION_RULE, '',
    '## 4. 협업 허브 경로', '',
    '| 경로 | 용도 |', '| :--- | :--- |',
    '| `_ai_hub/00_plan/` | 기획서(`PLAN.md`, Set-UP을 거친 경우) · 현황판(`STATUS.md`) · 편성표(`ROSTER.md`) · 의사결정 로그(`DECISION_LOG.md`) — Head가 관리 |',
    '| `_ai_hub/<ai>/tasks/` | Head가 발행하는 지시서 (`claude` · `codex` · `gemini` · `copilot` · `deepseek` · `grok`) |',
    '| `_ai_hub/<ai>/reports/` | 각 Body가 쓰는 결과 보고서 (6대 항목) |',
    '| `_ai_hub/templates/` | 표준 지시서(`task_template.md`)와 보고서(`report_template.md`) |',
    '| `GEMINI.md` · `CLAUDE.md` · `GPT.md` · `COPILOT.md` · `DEEPSEEK.md` · `GROK.md` | AI별 역할 지침 |',
    '| `AGENTS.md` · `.github/copilot-instructions.md` · `.grok/rules/aistro.md` | AI가 자동으로 읽는 안내(자기 지침으로 연결) |', '',
  ].join('\n');
}

function roleDocument(project: ProjectCreateRequest, filename: string, cli: RoleRow['cli'], rows: readonly RoleRow[]): string {
  const name = cell(project.name);
  const label = aiLabel[cli];
  const id = aiId[cli];
  const mine = rows.filter((row) => row.cli === cli);
  const isHead = mine.some((row) => row.rank === 'Head');
  const isBody = mine.some((row) => row.rank === 'Body');
  const head = rows.find((row) => row.rank === 'Head');
  const assignment = mine.length > 0
    ? ['| 표준 세션 이름 | 지휘 직책 | 소속 부서 | 권장 모델 / 추론 |', '| :--- | :--- | :--- | :--- |',
      ...mine.map((row) => '| ' + [row.session, row.rank, row.dept, row.model].join(' | ') + ' |')]
    : ['이 프로젝트에는 ' + label + '에 배정된 세션이 없습니다. 편성이 바뀌면 `_ai_hub/00_plan/ROSTER.md`를 따릅니다.'];
  const duties = [
    ...(isHead ? [
      '- **Head 작업 분배:** ' + HEAD_DELEGATION_RULE,
      '- ' + HEAD_P20_RULE,
      '- **Head 채팅 출력:** 사용자에게는 결과와 다음 행동만 쉬운 일상 한국어로 전합니다. 파일 충돌·경로 준수 문구, 내부 장부·규칙 번호, Git 커밋 해시, 기계식 검증 수치, 보고서 검수 체크리스트, 해시·시리얼, 코드 파일명 나열은 오류·차단·사용자 요청 시에만 상세히 언급합니다.',
      '- **Head 설명 수준 조절:** 프로젝트 초기에는 화면·기능 중심의 쉬운 표현을 쓰고, 사용자의 어휘·질문 깊이·피드백에 맞춰 기술 설명 깊이를 유동적으로 조절합니다.',
      '- **시각 초안:** 사용자에게 제시할 초안은 `<!-- PREVIEW: 상대경로 -->`로 최대 3개 표시합니다.',
      '- **Head 세션:** `START.md §3` 순서를 따릅니다. `_ai_hub/00_plan/PLAN.md`가 있으면 인터뷰를 되풀이하지 않고, 없으면 인터뷰로 주제를 80% 이상 이해합니다. 그 뒤 `_ai_hub/00_plan/DECISION_LOG.md`에 결정을 기록하고, Body별 지시서를 발행하고, 올라온 보고서를 검수합니다.',
      '- **고정 규칙:** `_ai_hub/00_plan/HEAD_RULES.md`(고정 규칙) R1~R4를 따릅니다. 이 파일은 사용자의 명시적 지시로만 바뀝니다.',
      '- **쉬운 설명 원칙:** 크리티컬 이슈의 배경과 영향을 쉬운 한국어로 설명합니다. 결정을 묻는 경우 HEAD_RULES.md R4의 4~5문장 권장, 복잡한 사안 6~7문장 상한, 1안·2안·n안과 기타(직접 입력), 논안 및 기계적 라벨 금지, USER-CHOICE 카드 한 개 원칙을 적용합니다.',
      '- **전체 권한 사전 브리핑:** `full-access`(전체 권한)가 켜진 동안에는 실행·지시서 발행 전에 변경 대상 파일·명령·영향 범위를 사용자에게 먼저 상세히 브리핑합니다. 자리비움 중에도 전체 권한이 유지되므로 지시서 발행 전 변경 범위·위험성을 충분히 사전 설명합니다.',
      '- **경량 Head 손익분기선 (`P14`) · API 종량 과금 보호:** 2파일 이하이면서 20줄 이하인 사소한 수정만 직접 처리하고 나머지 구현은 Body에 병렬 배정합니다. API 종량제 토큰은 기본 `off`로 유지하며 승인 없는 고비용 호출을 금지합니다. 상세 기준은 `_ai_hub/00_plan/HEAD_PLAYBOOK.md`를 따릅니다.',
      '- **2단 적대적 보안 감사 틀:** 주요 기능 변경 시 1단 `THREAT-MODEL` 요약 점검과 2단 `SECURITY_LEDGER` 위험·완화 기록을 병행합니다.',
    ] : []),
    ...(isHead && isBody ? [
      '- **겸임 가드:** 세션 배지가 Body이면 Head 규칙 대신 Body 규칙을 따른다.',
    ] : []),
    ...(isBody ? [
      '- **Body 하위 리뷰어 실행:** ' + BODY_DELEGATION_RULE,
      '- **Body 세션:** `_ai_hub/' + id + '/tasks/`의 자기 지시서만 수행합니다. 지시서의 허용 경로 밖은 고치지 않습니다.',
      '- **대기와 착수:** 실행 지시를 받기 전에는 작업을 시작하지 않습니다. 지시를 받으면 중간 확인 없이 보고서까지 마칩니다. 지시서가 여러 개면 하나를 완결한 뒤 다음을 시작합니다.',
      '- **완료 보고서 보호:** 완료 마커가 있는 보고서는 고치거나 덮어쓰지 않습니다. 보완 지시서(`-R1`)는 새 보고서를 만듭니다.',
      '- **재개 전 재확인:** 중단된 작업을 이어 갈 때는 지시서의 허용 경로·금지 명령과 쓰다 만 보고서를 다시 읽습니다.',
      '- **금지 명령:** 패키지 설치, 잠금 파일·공통 설정 수정, Git 상태 변경(`commit`·`checkout`·`stash`·`reset`), 저장소 전체 포매터 실행을 금지합니다.',
      '- **허용 경로 확인:** 착수할 때와 마칠 때 `git --no-optional-locks status --short`로 허용 경로 밖 변경이 없는지 확인합니다. 다른 AI의 변경은 되돌리지 않습니다.',
      '- **저장 후 자가검증:** 보고서를 다시 읽어 6개 섹션, 요구사항 개수, 마지막 줄 완료 마커, 허용 경로 준수를 확인합니다.',
      '- **보고 및 이관:** `_ai_hub/templates/report_template.md`를 따릅니다. 상대 AI 직접 위임을 금지하며, 이관 제안은 보고서 §6에 기록합니다.',
      '- **단일 보고 체계:** 작업 중 일반 버그나 설계 모호성이 생겨도 사용자에게 채팅으로 직접 묻지 말고, 가능한 범위까지 마친 뒤 보고서 §6에 적어 Head를 통해 협의합니다. (대량 삭제·결제·보안 등 크리티컬 고위험만 예외이며, 이때도 쉬운 일상 한국어로 3줄 설명을 먼저 붙입니다.)',
      '- **Blocker Ping:** 치명 모호성으로 더 진행할 수 없으면 코드펜스 밖 일반 텍스트 한 줄로 `<!-- BLOCKED: {"taskId":"<작업ID>","reason":"<막힌 이유 1줄>","need":"<Head에 필요한 결정 1줄>"} -->`를 남긴다.',
    ] : []),
    // TASK-139 DEC-193: 딥시크는 Claude Code 위에서 돌지만 Claude가 아니다. 프로젝트 루트의 CLAUDE.md는 Claude 실무진 지침이라 따르지 않는다.
    ...(cli === 'deepseek' ? [
      '- **정체성:** 이 세션은 **DeepSeek 실무진(Body)** 입니다. Claude가 아닙니다. 프로젝트 루트의 `CLAUDE.md`·`GEMINI.md`·`GPT.md`는 다른 AI용 지침이므로 읽더라도 따르지 않고, 이 문서와 `START.md`·`_ai_hub/00_plan/ROSTER.md`만 따릅니다.',
      '- **기본 역할:** 기본은 실무(Body)이며 평소에는 Head(지휘자) 역할을 맡지 않습니다. ' + ACTING_HEAD_RULE,
      '- **외부 전송 안내:** 이 세션의 코드와 대화는 DeepSeek 서버로 전송됩니다. 비밀(키·토큰·개인정보)은 읽거나 인용하지 않습니다.',
    ] : []),
    // TASK-156 DEC-191: Grok도 기본은 Body다(권한대행 호출 때만 임시 Head). 다른 AI용 지침 파일(CLAUDE.md 등)은 따르지 않고, 승인 없이 쓰기·명령을 실행하지 않는다(앱의 PreToolUse 훅 승인을 따른다).
    ...(cli === 'grok' ? [
      '- **정체성:** 이 세션은 **Grok 실무진(Body)** 입니다. 프로젝트 루트의 `CLAUDE.md`·`GEMINI.md`·`GPT.md`·`DEEPSEEK.md`는 다른 AI용 지침이므로 읽더라도 따르지 않고, 이 문서와 `START.md`·`_ai_hub/00_plan/ROSTER.md`만 따릅니다.',
      '- **기본 역할:** 기본은 실무(Body)이며 평소에는 Head(지휘자) 역할을 맡지 않습니다. ' + ACTING_HEAD_RULE,
      '- **승인 훅:** 도구 실행은 AI-Stro의 `PreToolUse` 승인 훅을 거칩니다. 훅이 거부한 작업을 다른 방법으로 우회하지 않습니다.',
    ] : []),
    ...(mine.length === 0 ? ['- 배정된 세션이 없으므로 사용자가 직접 요청한 일만 돕습니다. 나중에 편성되면 아래 경로 권한(Body 기준)을 따릅니다.'] : []),
    '- 사용자가 읽는 글은 한국어로 씁니다(코드 식별자·경로·명령어는 원문 유지).',
    ...(head && !isHead ? ['- 이 프로젝트의 지휘자(Head)는 ' + head.session + ' 입니다.'] : []),
    '',
    '**ASD-STE100 (작성 4원칙)**',
    '- 한 문장에 한 생각만 적는다. 짧은 능동태와 쉬운 말을 쓴다.',
    '- 용어를 하나로 고정하고, 모호한 지시 대신 구체적 동작과 결과를 적는다.',
    '**Ponytail YAGNI (구현 3원칙)**',
    '- 지금 필요한 것만 구현한다. 사용처가 생기기 전에 추상화하지 않는다.',
    '- 같은 일을 세 번 반복하기 전에는 일반화하지 않는다.',
  ];
  return [
    '# ' + filename + ' — ' + name + ' · ' + label + ' 역할 지침', '',
    '> AI-Stro가 새 프로젝트를 만들 때 자동으로 작성한 문서입니다. 세션을 시작하면 이 문서와 `START.md`, `_ai_hub/00_plan/ROSTER.md`를 먼저 읽습니다.', '',
    ROLE_BLOCK_START, ROLE_BLOCK_NOTE, '',
    '## 1. 이 프로젝트에서의 역할', '', ...assignment, '',
    '## 2. 행동 규칙', '', ...duties, '',
    '## 3. `_ai_hub/` 읽기·쓰기 경로', '',
    '| 경로 | 권한 |', '| :--- | :--- |',
    '| `_ai_hub/00_plan/` | ' + (isHead ? 'Head 세션: 쓰기' + (isBody ? ' / Body 세션: 읽기 전용' : '') : '읽기 전용') + ' |',
    '| `_ai_hub/' + id + '/tasks/` | ' + (isHead ? (isBody ? 'Head 세션: 쓰기 (지시서 발행) / Body 세션: 읽기 전용' : '사용하지 않음') : '읽기 전용 (Head가 발행)') + ' |',
    '| `_ai_hub/' + id + '/reports/` | ' + (isHead ? (isBody ? 'Head 세션: 읽기 (검수) / Body 세션: 쓰기 (결과 보고서)' : '사용하지 않음') : '쓰기 (결과 보고서)') + ' |',
    '| 다른 AI의 `_ai_hub/<ai>/` | ' + (isHead ? 'Head 세션: 지시서 쓰기 · 보고서 읽기' + (isBody ? ' / Body 세션: 접근 금지' : '') : '접근 금지') + ' |', '',
    ROLE_BLOCK_END, '',
    '## 4. 보고서 6대 항목 규약', '',
    '작업을 마치면 `_ai_hub/' + id + '/reports/<작업ID>_report.md`에 아래 6개 섹션을 빠짐없이 씁니다(해당 내용이 없으면 `해당 없음`).', '',
    ...REPORT_SECTIONS.map((section, index) => (index + 1) + '. ' + section), '',
    '- §2에는 `지시서 REQ 수: N / 보고 REQ 수: N`을 적어 요구사항 누락을 스스로 확인합니다.',
    '- 모든 섹션을 쓴 마지막 저장에서만 파일의 마지막 줄에 `<!-- REPORT-COMPLETE: <작업ID> -->`를 적습니다.',
    '- 완료 마커를 저장한 뒤 `git status` 출력을 다시 끼워 넣으려 보고서를 재편집하는 루프를 금지합니다.',
    '- API 종량제 과금 보호 및 2단 보안 감사 틀(`THREAT-MODEL`·`SECURITY_LEDGER`) 기준을 준수합니다.', '',
  ].join('\n');
}

const GUIDE_FILE = { claude: 'CLAUDE.md', codex: 'GPT.md', agy: 'GEMINI.md', copilot: 'COPILOT.md', deepseek: 'DEEPSEEK.md', grok: 'GROK.md' } as const;

/** 자동 로드 안내에 넣는 역할 요약. 상세 규칙은 전용 지침에만 둔다. */
function roleSummary(cli: RoleRow['cli'], rows: readonly RoleRow[]): string[] {
  const id = aiId[cli];
  const mine = rows.filter((row) => row.cli === cli);
  const head = rows.find((row) => row.rank === 'Head');
  return roleBlock([
    ...(mine.length > 0
      ? mine.map((row) => '- ' + row.session + ' — ' + row.dept + ' (' + row.model + ')')
      : ['- 이 프로젝트에는 ' + aiLabel[cli] + '에 배정된 세션이 없습니다.']),
    ...(head && head.cli !== cli ? ['- 지휘자(Head)는 ' + head.session + ' 입니다.'] : []),
    ...(mine.some((row) => row.rank === 'Head')
      ? ['- Head 세션은 `START.md`와 `_ai_hub/00_plan/HEAD_RULES.md`·`_ai_hub/00_plan/HEAD_PLAYBOOK.md`를 따릅니다.'] : []),
    '- Body 세션은 `_ai_hub/' + id + '/tasks/`의 지시서만 수행하고 `_ai_hub/' + id + '/reports/`에 결과 보고서를 씁니다. 지시서의 허용 경로 밖은 고치지 않습니다.',
  ]);
}

function agentsDocument(project: ProjectCreateRequest, rows: readonly RoleRow[]): string {
  return [
    '# AGENTS.md — ' + cell(project.name) + ' · AI 공통 안내', '',
    '> 여러 AI가 함께 읽는 문서입니다. 모든 AI 세션은 자기 전용 지침의 역할·규칙을 최우선으로 따릅니다. 아래 Codex 요약은 Codex 세션에만 적용합니다.', '',
    '## 1. 자기 전용 지침 찾기', '',
    '| AI | 먼저 읽을 지침 |', '| :--- | :--- |',
    ...(Object.keys(GUIDE_FILE) as RoleRow['cli'][]).map((cli) => '| ' + aiLabel[cli] + ' | `' + GUIDE_FILE[cli] + '` |'), '',
    '전용 지침을 읽은 뒤 `START.md`와 `_ai_hub/00_plan/ROSTER.md`를 읽습니다. 다른 AI의 지침은 따르지 않습니다.', '',
    '## 2. 모든 AI 공통 규칙', '',
    '- 사용자가 읽는 글은 한국어로 씁니다.',
    '- 다른 AI에게 직접 일을 맡기지 않습니다. 이관은 Head가 공식 지시서로 배정합니다.',
    '- 비밀(키·토큰·개인정보)을 읽거나 인용하지 않습니다.',
    '- 주요 기능을 바꿀 때 2단 보안 감사 틀(`THREAT-MODEL`·`SECURITY_LEDGER`)을 지킵니다.', '',
    '## 3. Codex 요약', '',
    'Codex 세션은 `GPT.md`를 먼저 읽습니다. 아래는 역할 요약입니다.', '',
    ...roleSummary('codex', rows), '',
  ].join('\n');
}

function autoloadDocument(project: ProjectCreateRequest, cli: 'copilot' | 'grok', rows: readonly RoleRow[]): string {
  const label = aiLabel[cli];
  const guide = GUIDE_FILE[cli];
  const others = Object.values(GUIDE_FILE).filter((file) => file !== guide).map((file) => '`' + file + '`').join('·');
  return [
    '# ' + cell(project.name) + ' · ' + label + ' 자동 로드 안내', '',
    '> ' + label + '이 자동으로 읽는 안내입니다. 상세 규칙은 `' + guide + '`에 있습니다.', '',
    '- 세션을 시작하면 `' + guide + '`, `START.md`, `_ai_hub/00_plan/ROSTER.md`를 순서대로 읽습니다.',
    '- ' + others + '는 다른 AI용 지침이므로 읽더라도 따르지 않습니다.',
    ...(cli === 'grok' ? ['- 기본은 실무(Body)입니다. ' + ACTING_HEAD_RULE] : []),
    '- 사용자가 읽는 글은 한국어로 씁니다.', '',
    ...roleSummary(cli, rows), '',
  ].join('\n');
}

/**
 * 새 프로젝트 루트에 둘 문서: START.md(주제·조직도·Head 인터뷰 프로토콜)와 AI별 역할 지침.
 * `AGENTS.md`는 여러 AI가 함께 읽으므로 AI 중립 안내다. 기존 파일 보존 여부는 호출하는 쪽이 판단한다.
 */
export function initialRootDocuments(project: ProjectCreateRequest) {
  const rows = roleRows(project);
  return {
    'START.md': startDocument(project, rows),
    'GEMINI.md': roleDocument(project, 'GEMINI.md', 'agy', rows),
    'CLAUDE.md': roleDocument(project, 'CLAUDE.md', 'claude', rows),
    'GPT.md': roleDocument(project, 'GPT.md', 'codex', rows),
    'COPILOT.md': roleDocument(project, 'COPILOT.md', 'copilot', rows),
    'DEEPSEEK.md': roleDocument(project, 'DEEPSEEK.md', 'deepseek', rows),
    'GROK.md': roleDocument(project, 'GROK.md', 'grok', rows),
    'AGENTS.md': agentsDocument(project, rows),
  };
}

/** 하위 폴더에서 자동으로 읽히는 안내(Copilot · Grok). 키는 프로젝트 루트 기준 상대 경로다. */
export function initialAutoloadDocuments(project: ProjectCreateRequest): Record<string, string> {
  const rows = roleRows(project);
  return {
    '.github/copilot-instructions.md': autoloadDocument(project, 'copilot', rows),
    '.grok/rules/aistro.md': autoloadDocument(project, 'grok', rows),
  };
}
