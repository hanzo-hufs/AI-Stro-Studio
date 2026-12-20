/**
 * 시나리오 6 · 새 프로젝트 START.md 자동 생성 & Head 자동 킥오프(TASK-021 REQ-3, DEC-35).
 * 실제 AI CLI는 실행하지 않는다(DEC-12): Head는 가짜 Codex이며, 가짜 Codex는 킥오프 지시를 받으면
 * 프로젝트 폴더의 START.md · ROSTER.md 를 실제로 읽고 고정 형식의 인터뷰 질문을 낸다.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, snap, test } from './support/harness';
import { expectCleanLayout } from './support/layout';
import { IT_TOPIC, KICKOFF_PROMPT, createProjectQuick, enterStudioFromSetup, kickoffStepPill, openHead, setupModal } from './support/wizard';

const ROOT_DOCS = ['START.md', 'GEMINI.md', 'CLAUDE.md', 'GPT.md'] as const;
const HUB_DOCS = ['STATUS.md', 'ROSTER.md', 'DECISION_LOG.md', 'AI_CAPABILITIES.md'] as const;
const HEAD_DEPT = 'PM·아키텍처 지휘실';

test('새 프로젝트: 루트 문서 4종 생성 → Head 입력 대기 시 킥오프 1회 → 인터뷰 질문이 네이티브 대화에 표시, 재시작·화면 이동에도 중복 없음', async ({ aistro }) => {
  const name = 'KICKOFF_A';
  const dir = aistro.projectDir(name);
  let { page } = aistro;
  await createProjectQuick(page, { name, dirPath: dir, topic: IT_TOPIC });
  const modal = setupModal(page);
  await expect(modal).toBeVisible({ timeout: 30_000 });

  // ── 디스크: START.md + 역할 지침 3종 + 허브 문서 ──────────────────────
  for (const doc of ROOT_DOCS) expect(existsSync(path.join(dir, doc)), `${doc} 생성`).toBe(true);
  for (const doc of HUB_DOCS) expect(existsSync(path.join(dir, '_ai_hub', '00_plan', doc)), `_ai_hub/00_plan/${doc} 생성`).toBe(true);
  expect(readdirSync(dir).filter((entry) => entry.startsWith('.ai-stro-project-')), '임시 스테이징 폴더가 남지 않는다').toEqual([]);
  const start = readFileSync(path.join(dir, 'START.md'), 'utf8');
  const roster = readFileSync(path.join(dir, '_ai_hub', '00_plan', 'ROSTER.md'), 'utf8');
  expect(start).toContain(`# START.md — ${name} 프로젝트 시작 문서`);
  expect(start).toContain(`> ${IT_TOPIC}`);
  const kitLine = roster.split(/\r?\n/).find((line) => line.startsWith('- **적용 키트 버전:**'));
  expect(kitLine, 'ROSTER 의 키트 버전 줄').toBeTruthy();
  expect(start, 'START.md 와 ROSTER.md 의 키트 버전이 같다').toContain(kitLine!);
  expect(start).toContain(`| H-01 | [ ${name} : Codex / Head ] | codex | Head | ${HEAD_DEPT} | GPT-6.2 Sol + high |`);
  for (const part of ['80% 이상', '핵심 질문 3~5개', '**논안**', '**1안**', '**2안**', '추천안과 이유', '_ai_hub/00_plan/DECISION_LOG.md', '병렬 지시서']) {
    expect(start, `START.md 인터뷰 프로토콜: ${part}`).toContain(part);
  }
  // 마법사에서 Head 를 Codex 로 바꿨으므로 GPT.md 가 Head 지침이다.
  const gpt = readFileSync(path.join(dir, 'GPT.md'), 'utf8');
  expect(gpt).toContain(`| [ ${name} : Codex / Head ] | Head | ${HEAD_DEPT} | GPT-6.2 Sol + high |`);
  expect(gpt).toContain('START.md §3');
  for (const [doc, hub] of [['GEMINI.md', 'gemini'], ['CLAUDE.md', 'claude'], ['GPT.md', 'codex']] as const) {
    const text = readFileSync(path.join(dir, doc), 'utf8');
    expect(text, `${doc} 허브 경로`).toContain(`_ai_hub/${hub}/reports/`);
    expect(text, `${doc} 보고서 규약`).toContain('보고서 6대 항목');
  }

  // ── 킥오프: Head 가 입력 대기에 도달하면 정확히 한 번 전송 ──────────────
  const enter = modal.getByRole('button', { name: '지휘실 시작하기' });
  await expect(kickoffStepPill(page)).toHaveText('전송 완료', { timeout: 30_000 });
  await expect(enter, '전송 직후 입장 버튼 활성').toBeEnabled();
  await expect.poll(() => aistro.protocolInputs(), { message: 'CLI에 닿은 입력은 킥오프 1건' }).toEqual([KICKOFF_PROMPT]);
  // 가짜 Head 가 프로젝트 폴더의 START.md · ROSTER.md 를 실제로 읽었다.
  await expect.poll(() => aistro.fakeReads().map((read) => `${read.file}:${read.ok}`)).toEqual(['START.md:true', '_ai_hub/00_plan/ROSTER.md:true']);
  expect(aistro.fakeReads()[0]?.bytes, '읽은 START.md 크기').toBe(Buffer.byteLength(start));
  await snap(page, '06-kickoff-sent');
  await enter.click();
  await expect(modal).toBeHidden();
  await openHead(page);

  // ── 읽기 모드: 킥오프 지시와 Head 의 80% 인터뷰 질문이 말풍선으로 보인다 ──
  const head = page.locator('.stage-split > .session:visible').first();
  await expect(head.locator('.stage-title')).toContainText(HEAD_DEPT);
  await expect(head.getByRole('group', { name: '실행 면 전환' }).getByRole('button', { name: '대화' })).toHaveAttribute('aria-pressed', 'true');
  const answer = head.locator('.turn.ai .bubble').filter({ hasText: '질문 1. 궁극 목표와 성공 기준' });
  await expect(answer).toHaveCount(1, { timeout: 30_000 });
  await expect(answer).toBeVisible();
  for (const part of ['START.md 와 ROSTER.md 를 읽었습니다.', '질문 2. 필수 기능과 제외 범위', '질문 3. 품질·속도 우선순위']) {
    await expect(answer, `인터뷰 응답: ${part}`).toContainText(part);
  }
  await expect(head.locator('.turn.user .bubble').filter({ hasText: KICKOFF_PROMPT }), '킥오프 지시는 한 번만 보인다').toHaveCount(1);
  await expect(head.locator('.stage-topbar .pill')).toHaveText('입력 대기', { timeout: 30_000 });
  await snap(page, '06-interview-readable');
  await expectCleanLayout(aistro.app, page, '킥오프 인터뷰 읽기 모드');

  // ── 화면 이동: 설정에 다녀와도 다시 보내지 않는다 ───────────────────────
  await page.getByRole('button', { name: '전역 설정' }).click();
  await expect(page.locator('.page-title')).toHaveText('전역 설정');
  await page.locator('.org-sidebar .nav-scroll button').filter({ hasText: HEAD_DEPT }).click();
  await expect(head.locator('.stage-topbar .pill')).toHaveText('입력 대기');
  await expect(answer).toBeVisible();
  expect(aistro.protocolInputs(), '화면 이동 뒤 중복 전송 없음').toEqual([KICKOFF_PROMPT]);

  // ── 앱을 껐다 켠 뒤 Head 를 시작해도 다시 보내지 않는다 ──────────────────
  const { page: reopened, report } = await aistro.restart();
  page = reopened;
  expect(report.orphans.map((p) => `${p.name}(${p.pid})`), '종료 뒤 남은 프로세스 없음').toEqual([]);
  expect(report.blockedBinaries, '실제 AI CLI 실행 0건').toEqual([]);
  await expect(page.locator('.ws-name')).toHaveText(name);
  await expect(page.getByRole('dialog'), '다시 켠 뒤에는 셋업 팝업이 없다').toHaveCount(0);
  await page.locator('.org-sidebar .nav-scroll button').filter({ hasText: HEAD_DEPT }).click();
  // 위의 head 로케이터는 재시작 전(닫힌) 창에 묶여 있으므로 새 창 기준으로 다시 잡는다.
  const startButton = page.locator('.stage-split > .session:visible').first().getByRole('button', { name: /^세션 시작/ });
  if (await startButton.isVisible()) await startButton.click();
  await expect(page.locator('.stage-split > .session:visible .stage-topbar .pill').first()).toHaveText('입력 대기', { timeout: 30_000 });
  expect(aistro.protocolInputs(), '앱 재시작 뒤 중복 전송 없음').toEqual([KICKOFF_PROMPT]);
  // 루트 문서는 처음 만든 그대로다(다시 열 때는 아무것도 쓰지 않는다).
  expect(readFileSync(path.join(dir, 'START.md'), 'utf8')).toBe(start);
  expect(aistro.errorLog(), 'error.log 오류 0건').toEqual([]);
});

test('기존 폴더에 새 프로젝트: 이미 있는 같은 이름의 문서는 보존하고 없는 문서만 만든다', async ({ aistro }) => {
  const { page } = aistro;
  const name = 'KICKOFF_KEEP';
  const dir = aistro.projectDir(name);
  mkdirSync(dir, { recursive: true });
  const mine = '# 내가 먼저 써 둔 Claude 지침\n\n이 파일은 사용자의 것입니다.\n';
  writeFileSync(path.join(dir, 'CLAUDE.md'), mine, 'utf8');
  writeFileSync(path.join(dir, 'notes.txt'), 'keep', 'utf8');

  await createProjectQuick(page, { name, dirPath: dir, topic: IT_TOPIC });
  await enterStudioFromSetup(page);

  expect(readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), '기존 CLAUDE.md 보존').toBe(mine);
  expect(readFileSync(path.join(dir, 'notes.txt'), 'utf8')).toBe('keep');
  expect(readFileSync(path.join(dir, 'START.md'), 'utf8')).toContain(`# START.md — ${name} 프로젝트 시작 문서`);
  expect(readFileSync(path.join(dir, 'GEMINI.md'), 'utf8')).toContain(`${name} · Gemini 역할 지침`);
  expect(readFileSync(path.join(dir, 'GPT.md'), 'utf8')).toContain(`${name} · Codex 역할 지침`);
  // 마법사 기본값(Git 자동 초기화)으로 .git 도 함께 생긴다.
  expect(readdirSync(dir).sort()).toEqual(['.git', 'CLAUDE.md', 'GEMINI.md', 'GPT.md', 'START.md', '_ai_hub', 'notes.txt'].sort());
  expect(aistro.protocolInputs(), '킥오프는 그대로 한 번').toEqual([KICKOFF_PROMPT]);
  expect(aistro.errorLog(), 'error.log 오류 0건').toEqual([]);
});

// 입력 직후 CLI가 종료되어 단말 초점 보고(ESC[I)가 닫힌 입력 파이프에 도달하는 경합.
test('CLI가 입력 직후 즉시 종료해도 메인 프로세스에 미처리 예외가 남지 않는다', async ({ aistro }) => {
  const { page } = aistro;
  await createProjectQuick(page, { name: 'EXIT_NOW', dirPath: aistro.projectDir('EXIT_NOW'), topic: IT_TOPIC });
  await enterStudioFromSetup(page);
  const head = page.locator('.stage-split > .session:visible').first();
  await head.getByRole('button', { name: '터미널', exact: true }).first().click();
  await expect(head.locator('.stage-topbar .pill')).toHaveText('입력 대기', { timeout: 30_000 });
  await head.locator('.raw-term').click();
  await page.keyboard.type('/exit-now');
  await page.keyboard.press('Enter');
  await expect.poll(() => aistro.fakeInputs()).toEqual(['/exit-now']);
  await expect(head.locator('.stage-topbar .pill')).toHaveText('종료됨', { timeout: 30_000 });
  expect(aistro.errorLog(), 'error.log 오류 0건').toEqual([]);
});
