/**
 * 3단계 마법사 · 초기 셋업 팝업 조작 도우미. 실제 사용자가 누르는 순서 그대로 화면을 조작한다.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export const IT_TOPIC = '사내 팀별 예산과 월별 손익을 보는 재무 대시보드 웹앱과 API 백엔드 구축';
export const CREATIVE_TOPIC = '신제품 3D 쇼케이스 페이지와 SNS 홍보 이미지·카드뉴스 콘텐츠 제작';

/** 새 프로젝트의 Head 세션에 앱이 한 번만 자동으로 보내는 START.md 킥오프 지시(DEC-35, 지시서 문장 그대로). */
export const KICKOFF_PROMPT =
  'START.md를 읽고 Head 킥오프를 진행해.';

export function wizardDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: '새 프로젝트 만들기' });
}

export function nextButton(page: Page): Locator {
  return wizardDialog(page).getByRole('button', { name: '다음 단계 →' });
}

export async function expectStep(page: Page, step: number, label: string): Promise<void> {
  await expect(wizardDialog(page).getByText(`단계 ${step} / 3 · ${label}`)).toBeVisible();
}

export interface QuickProject {
  readonly name: string;
  readonly dirPath: string;
  /** 3단계 마법사 개편 이후 주제는 임시 Set-UP 세션이 담당한다. 기존 호출자 하위 호환용 선택 필드. */
  readonly topic?: string;
}

/**
 * 3단계 마법사를 처음부터 끝까지 빠르게 통과해 프로젝트를 만든다.
 * Set-UP 담당 AI는 가짜 CLI가 준비된 Codex로 바꾼다(실제 AI CLI는 실행하지 않는다, DEC-12).
 */
export async function createProjectQuick(page: Page, project: QuickProject): Promise<void> {
  const dialog = wizardDialog(page);
  await expectStep(page, 1, '폴더 · 방식');
  await dialog.locator('#wiz-dir').fill(project.dirPath);
  await nextButton(page).click();
  await expectStep(page, 2, 'AI 요금제');
  await nextButton(page).click();
  await expectStep(page, 3, '제목 · Set-UP 모델');
  await dialog.locator('#wiz-name').fill(project.name);
  await dialog.locator('#wiz-setup-ai').selectOption('codex');
  await expect(dialog.locator('#wiz-setup-model')).toHaveValue('GPT-6.2 Sol');
  await dialog.getByRole('button', { name: '프로젝트 생성', exact: true }).click();
}

export function setupModal(page: Page): Locator {
  return page.getByRole('dialog', { name: '프로젝트 초기 셋업 진행' });
}

/** 셋업 팝업의 "START.md 킥오프 실행" 단계 표시(대기 → 전송 완료). */
export function kickoffStepPill(page: Page): Locator {
  return setupModal(page).locator('.setup-step.kickoff-step .pill');
}

export async function openHead(page: Page): Promise<void> {
  await page.locator('.org-sidebar .nav-section').filter({ hasText: '경영 / PM (Head)' }).getByRole('button').click();
}

/**
 * 초기 셋업 팝업이 "준비 완료"가 되고 START.md 킥오프가 전송될 때까지 기다렸다가 지휘실로 들어간다.
 * 킥오프 응답이 끝나 Head가 다시 입력 대기로 돌아온 뒤에 반환하므로, 이어지는 조작이 킥오프 응답과 겹치지 않는다.
 */
export async function enterStudioFromSetup(page: Page): Promise<void> {
  const modal = setupModal(page);
  await expect(modal).toBeVisible();
  const enter = modal.getByRole('button', { name: '지휘실 시작하기' });
  await expect(enter).toBeEnabled({ timeout: 30_000 });
  await expect(kickoffStepPill(page)).toHaveText('전송 완료', { timeout: 30_000 });
  await enter.click();
  await expect(modal).toBeHidden();
  await expect(page.locator('.studio-shell')).not.toHaveAttribute('inert', /.*/);
  await openHead(page);
  await expect(page.locator('.stage-split > .session:visible .stage-topbar .pill').first()).toHaveText('입력 대기', { timeout: 30_000 });
}
