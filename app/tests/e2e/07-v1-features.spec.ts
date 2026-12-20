import type { Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from './support/harness';
import { createProjectQuick, enterStudioFromSetup, expectStep, IT_TOPIC, nextButton, wizardDialog } from './support/wizard';

const office = (page: Page) => page.getByLabel('2D 픽셀 오피스');
const head = (page: Page) => page.locator('.stage-split .session:visible').first();
const rail = (page: Page, name: string) =>
  page.getByRole('navigation', { name: '프로젝트', exact: true }).locator(`button.proj-btn[title^="${name} ·"]`);
const selectHead = (page: Page) =>
  page.locator('.org-sidebar .nav-scroll button').filter({ hasText: 'PM·아키텍처 지휘실' }).click();

test('작업 타임라인은 IPC에서 받은 검수·설치판·결정 기록을 표시한다', async ({ aistro }) => {
  const { page } = aistro;
  const name = 'V1_TIMELINE';
  const dirPath = aistro.projectDir(name);
  await createProjectQuick(page, { name, dirPath, topic: IT_TOPIC });
  await enterStudioFromSetup(page);
  const planDir = path.join(dirPath, '_ai_hub', '00_plan');
  await mkdir(planDir, { recursive: true });
  await writeFile(path.join(planDir, 'STATUS.md'), [
    '| 작업 ID | 담당 AI | 제목 | 상태 | 지시서 경로 | 보고서 경로 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| TASK-801 | claude | 출시된 예시 작업 | 검수완료 | — | — |',
    '| TASK-802 | claude | 검수된 예시 작업 | 검수완료 | — | — |',
  ].join('\n'));
  await writeFile(path.join(planDir, 'DECISION_ARCHIVE.md'), '| DEC-801 | TASK-801 AI-Stro-Setup-1.3.1.exe 패키징 완료 | 근거 | 기록 |');
  await page.locator('.org-sidebar .nav-worktree').click();
  await page.getByRole('button', { name: '타임라인', exact: true }).click();
  const timeline = page.getByRole('region', { name: '작업 타임라인' });
  await expect(timeline.getByText('출시된 예시 작업')).toBeVisible();
  await expect(timeline.getByText('설치판 반영 · v1.3.1')).toBeVisible();
  await expect(timeline.getByText('설치판 반영 전', { exact: false })).toBeVisible();
  await timeline.getByRole('button', { name: '결정 기록 포함' }).click();
  await expect(timeline.getByText('TASK-801 AI-Stro-Setup-1.3.1.exe 패키징 완료')).toBeVisible();
});

test('4사 감지와 요금제 보정, 픽셀 오피스 및 동적 부서는 재시작 뒤에도 유지된다', async ({ aistro }) => {
  let { page } = aistro;
  const name = 'V1_OFFICE';
  const wizard = wizardDialog(page);
  await expectStep(page, 1, '폴더 · 방식');
  await wizard.locator('#wiz-dir').fill(aistro.projectDir(name));
  await wizard.getByRole('checkbox', { name: /Git 자동 초기화/ }).uncheck();
  await nextButton(page).click();
  await expectStep(page, 2, 'AI 요금제');
  await expect(wizard.locator('.cli-card')).toHaveCount(6);
  await expect(wizard.locator('#plan-copilot')).toBeVisible();
  const refresh = wizard.getByRole('button', { name: /요금제 다시 감지/ });
  await expect(refresh).toBeEnabled({ timeout: 30_000 });
  const probes = () => aistro.protocolFrames().filter(frame => frame.method === 'account/rateLimits/read').length;
  const before = probes();
  await refresh.click();
  await expect.poll(probes).toBeGreaterThan(before);
  await expect(refresh).toBeEnabled();
  for (const [ai, plan] of [['claude', 'pro'], ['codex', 'plus'], ['gemini', 'free'], ['copilot', 'free']] as const) {
    await wizard.locator(`#plan-${ai}`).selectOption(plan);
  }
  await nextButton(page).click();
  await expectStep(page, 3, '제목 · Set-UP 모델');
  await wizard.locator('#wiz-name').fill(name);
  await wizard.locator('#wiz-setup-ai').selectOption('codex');
  await wizard.getByRole('button', { name: '프로젝트 생성', exact: true }).click();
  await enterStudioFromSetup(page);

  await page.locator('.org-sidebar .nav-office').click();
  await expect(office(page)).toBeVisible();
  for (const cli of ['claude', 'codex', 'agy']) {
    await expect(office(page).locator(`.bot-${cli}`).first()).toBeVisible();
  }
  const season = page.getByLabel('오피스 시즌 선택');
  for (const value of ['spring', 'summer', 'autumn', 'winter', 'halloween', 'christmas', 'newyear']) {
    await season.selectOption(value);
    await expect(season).toHaveValue(value);
  }
  await page.getByLabel('오피스 시간대 선택').selectOption('night');
  await expect(office(page).locator('.office-floor')).toHaveClass(/time-night/);

  await page.getByRole('button', { name: '부서 추가', exact: true }).click();
  const add = page.getByRole('dialog', { name: /부서 추가/ });
  await add.getByLabel('부서 이름').fill('E2E 문서 검토팀');
  await add.getByLabel('AI', { exact: true }).selectOption('copilot');
  await add.getByRole('button', { name: '부서 추가', exact: true }).click();
  await expect(add).toBeHidden();
  await expect(page.locator('.org-sidebar .nav-scroll')).toContainText('E2E 문서 검토팀');
  await expect(office(page).getByRole('button', { name: /E2E 문서 검토팀/ })).toBeVisible();
  await expect(office(page).locator('.bot-copilot').first()).toBeVisible();
  await page.locator('.org-sidebar .nav-scroll button').filter({ hasText: 'E2E 문서 검토팀' }).click();
  await head(page).getByRole('button', { name: /^세션 시작/ }).click();
  await expect(head(page).locator('.stage-topbar .pill')).toHaveText('입력 대기');
  await head(page).locator('textarea.textarea').fill('ACP 통합 확인');
  await head(page).getByRole('button', { name: '전송', exact: true }).click();
  await expect(head(page).getByText('Copilot PING', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '전역 설정' }).click();
  let override = page.getByLabel('Claude 요금제 설정');
  await override.selectOption('max');
  await expect(override).toHaveValue('max');
  ({ page } = await aistro.restart());
  await expect(page.locator('.ws-name')).toHaveText(name);
  await expect(page.locator('.org-sidebar .nav-scroll')).toContainText('E2E 문서 검토팀');
  await page.getByRole('button', { name: '전역 설정' }).click();
  override = page.getByLabel('Claude 요금제 설정');
  await expect(override).toHaveValue('max');
  await override.selectOption('');
  await expect(override).toHaveValue('');
});

test('대화 활동이 잔디에 쌓이고 프로젝트 전환·앱 재시작에도 이전 대화가 유지된다', async ({ aistro }) => {
  let { page } = aistro;
  const first = 'V1_PROJECT_A';
  const second = 'V1_PROJECT_B';
  await createProjectQuick(page, { name: first, dirPath: aistro.projectDir(first), topic: IT_TOPIC });
  await enterStudioFromSetup(page);
  const send = async (text: string) => {
    await head(page).locator('textarea.textarea').fill(text);
    await head(page).getByRole('button', { name: '전송', exact: true }).click();
  };
  const savedPrompt = 'text 재시작 복원 확인';
  await send(savedPrompt);
  await expect(head(page).getByText('PING', { exact: true }).last()).toBeVisible();
  await expect(head(page).locator('.stage-topbar .pill')).toHaveText('입력 대기');

  await page.getByRole('button', { name: '설정', exact: true }).click();
  await page.getByRole('tab', { name: '활동 기록', exact: true }).click();
  const activity = page.getByRole('region', { name: '활동 기록' });
  await expect(activity.getByRole('group', { name: /날짜별 작업량/ })).toBeVisible();
  await expect(activity.locator('.heat-cell')).toHaveCount(182);
  await expect(activity.locator('.activity-timeline')).toContainText('턴 완료');
  await expect(activity.locator('.activity-timeline')).toContainText(first);
  await expect(activity.locator('.kpi').filter({ hasText: '총 완료 턴' }).locator('.kpi-value')).toHaveText('2');
  await expect(activity.locator('.kpi').filter({ hasText: '총 처리 토큰' }).locator('.kpi-value')).not.toHaveText('0');

  await page.getByRole('button', { name: '새 프로젝트 만들기' }).click();
  await createProjectQuick(page, { name: second, dirPath: aistro.projectDir(second), topic: IT_TOPIC });
  await enterStudioFromSetup(page);
  await rail(page, first).click();
  await expect(page.locator('.ws-name')).toHaveText(first);
  await selectHead(page);
  await send('slow 백그라운드 작업');
  await expect(head(page).getByRole('button', { name: '■ 중단' })).toBeEnabled();
  await rail(page, second).click();
  await expect(page.locator('.ws-name')).toHaveText(second);
  await expect(rail(page, first).getByLabel(/백그라운드 1명 작업 중/)).toBeVisible();
  await rail(page, first).click();
  await selectHead(page);
  await expect(head(page).getByRole('button', { name: '■ 중단' })).toBeEnabled();
  await head(page).getByRole('button', { name: '■ 중단' }).click();
  await expect(head(page).locator('.stage-topbar .pill')).toHaveText('입력 대기');

  aistro.setFakeMode('hold');
  const restarted = await aistro.restart();
  page = restarted.page;
  expect(restarted.report.orphans).toEqual([]);
  if ((await page.locator('.ws-name').textContent()) !== first) await rail(page, first).click();
  await selectHead(page);
  await expect(head(page).getByText(savedPrompt, { exact: true })).toBeVisible();
  await expect(head(page).getByText('PING', { exact: true }).last()).toBeVisible();
  aistro.setFakeMode('idle');
  expect(aistro.protocolInputs().filter(input => input === savedPrompt)).toHaveLength(1);
});
