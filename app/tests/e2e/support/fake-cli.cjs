'use strict';
/**
 * AI-Stro E2E 전용 가짜 CLI(TASK-020, DEC-12).
 * 실제 codex/claude/agy 대신 PATH 맨 앞에 놓여 실행된다. 네트워크·AI 호출이 전혀 없고,
 * 받은 인자와 입력을 같은 폴더의 기록 파일에 남겨 테스트가 "무엇이 CLI로 갔는지"를 확인할 수 있게 한다.
 *
 * 버전 확인(`--version`, 앱의 설치 진단이 부른다)은 기록하지 않는다: launches.jsonl 에는 세션으로 실행된 것만 남는다.
 *
 * 같은 폴더의 mode.txt 로 동작을 고른다(실행 시점에 한 번 읽음).
 *   idle : 한글 배너 + `›` 프롬프트(IDLE_PROMPT 감지) → 받은 줄을 되돌려 출력
 *   tui  : 폴더 신뢰 확인 화면(AWAITING_USER_TUI 감지) → Enter 를 받으면 idle 과 같게 진행
 *   exit : 한 줄 출력 후 종료 코드 3 으로 즉시 종료(EXITED)
 *
 * 입력 줄 명령:
 *   /exit     : 종료 인사를 내고 0.5초 뒤 종료한다(실제 CLI처럼 입력 직후 곧바로 사라지지 않는다).
 *   /exit-now : 입력을 받은 즉시 종료한다. 앱의 알려진 결함(입력 직후 종료된 CLI의 입력 파이프에 단말 초점 보고가
 *               쓰이며 메인 프로세스에 `write EAGAIN` 미처리 예외가 남음 — TASK-021 보고서 §6)을 재현하는 데만 쓴다.
 *
 * 실제 Codex처럼 대화 기록(rollout JSONL)도 남긴다. 위치는 항상 이 실행 폴더 옆의 임시 홈
 * (`<실행 폴더>/../home/.codex/sessions/…`)으로 고정해, 어떤 경우에도 실제 사용자 홈은 건드리지 않는다.
 * 앱은 이 기록을 읽어 "읽기 모드" 말풍선을 그린다.
 *
 * START.md 킥오프 지시(TASK-021)를 받으면 작업 폴더의 START.md 와 _ai_hub/00_plan/ROSTER.md 를 실제로 읽고
 * (reads.jsonl 에 기록), 그 내용에 근거한 고정 형식의 인터뷰 질문 3개를 낸다. AI 호출은 없다.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const args = process.argv.slice(2);
if (args[0] === '--e2e-copilot') {
  if (args.includes('--acp')) {
    process.argv.splice(2, 1);
    require('./mock-protocol/copilot.cjs');
    return;
  }
  process.stdout.write(args.includes('--version') ? 'GitHub Copilot CLI 1.0.70\n' : '');
  process.exit(args.includes('--version') ? 0 : 97);
}
if (args[0] === 'app-server') {
  require('./mock-protocol/codex.cjs');
  return;
}
if (args.includes('--version')) {
  process.stdout.write('codex-cli 0.172.0\n');
  process.exit(0);
}

function readMode() {
  try {
    return fs.readFileSync(path.join(__dirname, 'mode.txt'), 'utf8').trim() || 'idle';
  } catch {
    return 'idle';
  }
}

function record(file, entry) {
  try {
    fs.appendFileSync(path.join(__dirname, file), `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // 기록 실패는 무시한다(테스트가 파일 부재로 알아챈다).
  }
}

const mode = readMode();
record('launches.jsonl', { at: new Date().toISOString(), args, cwd: process.cwd(), mode });

const out = (text) => process.stdout.write(text);

// ── 대화 기록(rollout) ─────────────────────────────────────────────────
const FAKE_HOME = path.join(__dirname, '..', 'home');
let rolloutPath = null;

function openRollout() {
  try {
    if (!fs.statSync(FAKE_HOME).isDirectory()) return;
    const now = new Date();
    const iso = now.toISOString();
    const dir = path.join(FAKE_HOME, '.codex', 'sessions', iso.slice(0, 4), iso.slice(5, 7), iso.slice(8, 10));
    fs.mkdirSync(dir, { recursive: true });
    const id = crypto.randomUUID();
    rolloutPath = path.join(dir, `rollout-${iso.slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`);
    appendRollout('session_meta', { id, cwd: process.cwd(), originator: 'aistro-e2e-fake' });
  } catch {
    rolloutPath = null; // 임시 홈이 없으면 기록하지 않는다(앱은 터미널 출력 해석으로 내려간다).
  }
}

function appendRollout(type, payload) {
  if (rolloutPath === null) return;
  try {
    fs.appendFileSync(rolloutPath, `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`, 'utf8');
  } catch {
    // 기록 실패는 무시한다.
  }
}

function recordTurn(userText, assistantText) {
  appendRollout('event_msg', { type: 'task_started' });
  appendRollout('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: userText }] });
  appendRollout('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: assistantText }] });
  appendRollout('event_msg', { type: 'task_complete' });
}

// ── START.md 킥오프 응답 ───────────────────────────────────────────────
function readProjectFile(relative) {
  try {
    const text = fs.readFileSync(path.join(process.cwd(), relative), 'utf8');
    record('reads.jsonl', { at: new Date().toISOString(), file: relative, ok: true, bytes: Buffer.byteLength(text) });
    return text;
  } catch {
    record('reads.jsonl', { at: new Date().toISOString(), file: relative, ok: false, bytes: 0 });
    return null;
  }
}

/** START.md 를 실제로 읽어 프로젝트명·주제·Head 정보를 뽑고, 80% 이해 인터뷰 질문 3개를 만든다. */
function interviewAnswer() {
  const start = readProjectFile('START.md');
  const roster = readProjectFile('_ai_hub/00_plan/ROSTER.md');
  if (start === null) return 'START.md 를 찾지 못했습니다. 프로젝트 루트에서 다시 실행해 주세요.';
  const name = (/프로젝트명:\*\*\s*(.+)/.exec(start) || [])[1] || '(이름 미상)';
  const topicLines = [];
  let inTopic = false;
  for (const line of start.split(/\r?\n/)) {
    if (/^## 1\./.test(line)) inTopic = true;
    else if (/^## /.test(line)) inTopic = false;
    else if (inTopic && line.startsWith('>')) topicLines.push(line.replace(/^>\s?/, ''));
  }
  const topic = topicLines.join(' ').trim() || '(주제 미입력)';
  const sessions = roster === null ? 0 : roster.split(/\r?\n/).filter((line) => /^\| [HB]-\d+ \|/.test(line)).length;
  return [
    `START.md 와 ROSTER.md 를 읽었습니다. 「${name.trim()}」 프로젝트(편성 세션 ${sessions}개)의 주제는 "${topic}" 입니다.`,
    '이 주제를 80% 이상 이해하기 위해 먼저 핵심 질문 3가지를 여쭙니다.',
    '',
    '**질문 1. 궁극 목표와 성공 기준**',
    '- ① 모호한 지점: 어떤 상태가 되면 "완료"인지 정해지지 않아 범위와 일정이 달라집니다.',
    '- ② 선택지: A안 핵심 화면 1개가 동작하는 MVP / B안 전체 기능 1차 완성 / C안 시연용 프로토타입',
    '- ③ 추천안과 이유: A안 — 가장 빨리 검증하고 이후 범위를 넓힐 수 있습니다.',
    '',
    '**질문 2. 필수 기능과 제외 범위**',
    '- ① 모호한 지점: 이번에 넣지 않을 범위가 없으면 지시서가 서로 겹칩니다.',
    '- ② 선택지: A안 조회 중심 / B안 조회 + 입력·수정 / C안 권한·알림까지 포함',
    '- ③ 추천안과 이유: A안 — 병렬 작업의 경로 충돌을 줄입니다.',
    '',
    '**질문 3. 품질·속도 우선순위**',
    '- ① 모호한 지점: 테스트·보안 수준에 따라 Body 배정과 모델 선택이 달라집니다.',
    '- ② 선택지: A안 속도 우선 / B안 균형 / C안 TDD·보안 우선',
    '- ③ 추천안과 이유: B안 — 핵심 경로만 테스트로 고정합니다.',
  ].join('\n');
}

if (mode === 'exit') {
  out('가짜 Codex: 즉시 종료 모드입니다.\r\n');
  process.exit(3);
}

let trusted = mode !== 'tui';
const banner = () => out('가짜 Codex CLI 준비 완료 (AI-Stro E2E 전용 · 실제 AI 호출 없음)\r\n');
const prompt = () => out('\r\n› ');

if (trusted) {
  openRollout();
  banner();
  prompt();
} else {
  out('Do you trust the files in this folder?\r\n❯ 1. Yes, proceed\r\n  2. No, exit\r\n');
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  record('inputs.jsonl', { at: new Date().toISOString(), line });
  if (!trusted) {
    trusted = true;
    openRollout();
    banner();
    prompt();
    return;
  }
  if (line.trim() === '/exit-now') process.exit(0);
  if (line.trim() === '/exit') {
    out('가짜 Codex를 종료합니다.\r\n');
    setTimeout(() => process.exit(0), 500);
    return;
  }
  const answer = line.includes('START.md') ? interviewAnswer() : `가짜 응답: "${line}" 을(를) 받았습니다.`;
  out(`${answer.replace(/\n/g, '\r\n')}\r\n`);
  recordTurn(line, answer);
  prompt();
});
rl.on('close', () => process.exit(0));
