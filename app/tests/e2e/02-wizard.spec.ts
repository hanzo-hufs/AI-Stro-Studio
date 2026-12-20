/**
 * 시나리오 2 · 3단계 개인 요금제 마법사 전 단계 조작(TASK-267 · TASK-271 · DEC-423 · DEC-452).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './support/harness';
import { auditLayout, formatIssues } from './support/layout';
import { createProjectQuick, expectStep, nextButton, wizardDialog } from './support/wizard';

test('마법사: 3단계를 모두 조작해 프로젝트 2종(없는 상위 경로 · 미리 만든 빈 폴더)을 실제로 생성', async ({ aistro }) => {
  const { page } = aistro;
  const dialog = wizardDialog(page);
  const projectName = 'E2E_재무대시보드';
  const nestedDir = aistro.projectDir('없는상위', 'nested', 'NEW_A');
  const emptyDir = aistro.projectDir('EMPTY_B');
  mkdirSync(emptyDir, { recursive: true });

  // ── 1단계 · 폴더 · 방식 ─────────────────────────────────────────────
  await expectStep(page, 1, '폴더 · 방식');
  await expect(dialog.getByRole('button', { name: '닫기' }), '첫 프로젝트는 닫기 없이 생성을 강제').toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '이전' })).toBeDisabled();
  await dialog.locator('#wiz-dir').fill('');
  await expect(nextButton(page), '폴더 경로가 비면 다음 단계로 갈 수 없다').toBeDisabled();

  await dialog.locator('#wiz-dir').fill('C:\\Users\\tester\\OneDrive\\Projects\\DEMO');
  const warn = dialog.locator('.alert-warn');
  await expect(warn).toBeVisible();
  await expect(warn).toContainText('OneDrive 동기화 폴더입니다');
  await expect(dialog.locator('.alert-ok')).toHaveCount(0);

  await dialog.locator('#wiz-dir').fill(nestedDir);
  await expect(warn).toHaveCount(0);
  await expect(dialog.locator('.alert-ok')).toContainText('로컬 비동기화 경로입니다.');
  await expect(dialog.getByRole('status', { name: 'Set-UP 세션 안내' })).toContainText('생성 직후 임시 Set-UP 세션이 열려 기획·조직도를 안내합니다');
  expect(formatIssues(await auditLayout(page)), '1단계 레이아웃').toEqual([]);
  await nextButton(page).click();

  // ── 2단계 · AI 요금제 ───────────────────────────────────────────────
  await expectStep(page, 2, 'AI 요금제');
  for (const ai of ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'] as const) {
    const select = dialog.locator(`#plan-${ai}`);
    await expect(select, `${ai} 요금제는 드롭다운 하나`).toHaveCount(1);
    const options = await select.locator('option').allTextContents();
    expect(options.length).toBeGreaterThan(1);
    expect(options.join(' | '), `${ai}: 팀/기업 요금제 항목이 없어야 한다`).not.toMatch(/팀|기업|team|enterprise|business/i);
    expect(options.some((label) => label.includes('비활성화'))).toBe(true);
  }
  await dialog.locator('#plan-claude').selectOption('pro');
  await dialog.locator('#plan-codex').selectOption('free');
  await dialog.locator('#plan-gemini').selectOption('free');
  await dialog.locator('#plan-copilot').selectOption('disabled');
  await dialog.locator('#plan-deepseek').selectOption('disabled');
  await dialog.locator('#plan-grok').selectOption('disabled');
  const track = dialog.getByRole('img');
  await expect(track).toHaveAttribute('aria-label', 'Claude 65%, Codex 18%, Gemini 17%');
  await expect(dialog.getByText('3 / 6 활성화됨')).toBeVisible();

  // Claude 비활성화 → 토큰 배분 막대가 즉시 다시 계산된다(글자 + 실제 막대 폭).
  await dialog.locator('#plan-claude').selectOption('disabled');
  await expect(track).toHaveAttribute('aria-label', 'Codex 50%, Gemini 50%');
  await expect(dialog.getByText('2 / 6 활성화됨')).toBeVisible();
  await expect(dialog.locator('.cli-card.disabled')).toHaveCount(4);
  await expect(dialog.locator('.cli-card.disabled').first()).toContainText('토큰 배분과 조직도 편성에서 제외됩니다');
  const widths = await track.evaluate((el) => {
    const total = el.getBoundingClientRect().width;
    return [...el.children].map((child) => Math.round((child.getBoundingClientRect().width / total) * 100));
  });
  expect(widths).toEqual([50, 50]);
  await expect(dialog.locator('.legend')).toContainText('Codex 50%');
  await expect(dialog.locator('.legend')).not.toContainText('Claude');

  // 전부 끄면 진행 불가, 다시 켜면 복구.
  await dialog.locator('#plan-codex').selectOption('disabled');
  await dialog.locator('#plan-gemini').selectOption('disabled');
  await expect(dialog.getByText('최소 1개 이상의 AI를 활성화해야 프로젝트를 만들 수 있습니다.')).toBeVisible();
  await expect(nextButton(page)).toBeDisabled();
  await expect(track).toHaveAttribute('aria-label', '');
  await dialog.locator('#plan-codex').selectOption('plus');
  await expect(dialog.getByText('단독 AI 모드: 같은 폴더에 Head 세션과 Body 세션을 나눠 운영합니다.')).toBeVisible();
  await dialog.locator('#plan-gemini').selectOption('pro');
  await expect(track).toHaveAttribute('aria-label', 'Codex 50%, Gemini 50%');
  expect(formatIssues(await auditLayout(page)), '2단계 레이아웃').toEqual([]);
  await nextButton(page).click();

  // ── 3단계 · 제목 · Set-UP 모델 → 실제 생성 ──────────────────────────
  await expectStep(page, 3, '제목 · Set-UP 모델');
  const createBtn = dialog.getByRole('button', { name: '프로젝트 생성', exact: true });
  await dialog.locator('#wiz-name').fill('');
  await expect(createBtn, '이름이 비면 생성할 수 없다').toBeDisabled();
  await dialog.locator('#wiz-name').fill(projectName);
  await expect(dialog.getByText(`[${projectName} : AI / 직급]`)).toBeVisible();

  // Set-UP 모델 추천 배지 및 자유 변경 확인(비활성화한 Claude는 선택지에 없다).
  const setupCard = dialog.locator('.card').filter({ hasText: 'Set-UP 담당 AI · 모델 선택' });
  await expect(setupCard.locator('.rec-badge').first()).toContainText('추천:');
  await expect(dialog.getByRole('group', { name: '추천 모델 후보' })).toBeVisible();
  const setupAiOptions = await dialog.locator('#wiz-setup-ai option').allTextContents();
  expect(setupAiOptions.some((opt) => opt.includes('Codex'))).toBe(true);
  expect(setupAiOptions.some((opt) => opt.includes('Gemini'))).toBe(true);
  expect(setupAiOptions.some((opt) => opt.includes('Claude'))).toBe(false);

  await dialog.locator('#wiz-setup-ai').selectOption('gemini');
  await expect(dialog.locator('#wiz-setup-model')).toHaveValue('gemini-4-neon');
  await dialog.locator('#wiz-setup-ai').selectOption('codex');
  await expect(dialog.locator('#wiz-setup-model')).toHaveValue('GPT-6.2 Sol');
  await dialog.locator('#wiz-setup-effort').selectOption('medium');
  await expect(dialog.locator('#wiz-setup-effort')).toHaveValue('medium');
  await dialog.locator('#wiz-setup-effort').selectOption('high');
  expect(formatIssues(await auditLayout(page)), '3단계 레이아웃').toEqual([]);

  expect(existsSync(nestedDir), '생성 전에는 폴더가 없다').toBe(false);
  await createBtn.click();
  await expect(dialog).toHaveCount(0);

  // 실제 파일 확인: 3단계 생성(preparePendingNew)으로 없는 상위 경로와 Git 저장소가 만들어졌다.
  expect(existsSync(nestedDir), '대상 폴더 생성').toBe(true);
  expect(existsSync(path.join(nestedDir, '.git')), 'git init 결과').toBe(true);
  expect(readdirSync(nestedDir).filter((name) => name.startsWith('.ai-stro-project-')), '임시 스테이징 폴더가 남지 않는다').toEqual([]);
  expect(readdirSync(path.dirname(nestedDir)).sort()).toEqual(['NEW_A']);
  expect(aistro.errorLog(), 'error.log 오류 0건').toEqual([]);

  // ── 두 번째: 미리 만든 빈 폴더에 생성(지휘실 레일의 "+" → 겹침 마법사) ─
  await page.getByRole('button', { name: '새 프로젝트 만들기' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: '닫기' }), '두 번째부터는 닫기 가능').toBeVisible();
  await expect(page.locator('.studio-shell'), '겹침 마법사가 뜨면 배경 지휘실은 inert').toHaveAttribute('inert', /.*/);
  await createProjectQuick(page, { name: 'EMPTY_B', dirPath: emptyDir });
  await expect(dialog).toHaveCount(0);
  expect(existsSync(path.join(emptyDir, '.git'))).toBe(true);
  expect(readdirSync(emptyDir).filter((name) => name.startsWith('.ai-stro-project-'))).toEqual([]);
  // 하단 "+" · 전역 설정 버튼도 .proj-btn 이므로 프로젝트 래퍼 안의 버튼만 센다.
  await expect(page.locator('.proj-rail .proj-wrap > .proj-btn')).toHaveCount(2);
  await expect(page.locator('.ws-name')).toHaveText('EMPTY_B');

  // 등록부와 실패 로그.
  const registry = JSON.parse(readFileSync(path.join(aistro.userDataDir, 'projects.json'), 'utf8')) as { name: string; dirPath: string; setupPending?: boolean }[];
  expect(registry.map((p) => p.name)).toEqual(['EMPTY_B', projectName]);
  expect(registry.map((p) => p.dirPath.toLowerCase())).toEqual([emptyDir.toLowerCase(), nestedDir.toLowerCase()]);
  expect(registry.every((p) => p.setupPending === true)).toBe(true);
  expect(aistro.errorLog(), 'error.log 오류 0건').toEqual([]);
});
