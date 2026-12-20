/**
 * 시나리오 3 · 초기 셋업 블러 팝업(ProjectSetupModal) & 네이티브 UI 잠금(TASK-020 REQ-2 ③).
 */
import { expect, snap, test } from './support/harness';
import { auditLayout, formatIssues } from './support/layout';
import type { PageElement, PageWindow } from './support/page-dom';
import { CREATIVE_TOPIC, IT_TOPIC, KICKOFF_PROMPT, createProjectQuick, kickoffStepPill, openHead, setupModal } from './support/wizard';

test('셋업 팝업: 주제·절차 표시, 배경 inert 차단, 텍스트 선택·스크롤 잠금, 준비 완료 후 입장', async ({ aistro }) => {
  const { page } = aistro;
  aistro.setFakeMode('hold');
  await createProjectQuick(page, { name: 'SETUP_OK', dirPath: aistro.projectDir('SETUP_OK'), topic: CREATIVE_TOPIC });

  const modal = setupModal(page);
  await expect(modal).toBeVisible({ timeout: 30_000 });
  const backdrop = page.locator('.setup-backdrop');
  await expect(backdrop).toBeVisible();
  const enter = modal.getByRole('button', { name: '지휘실 시작하기' });

  // 진행 중 상태: 입장 버튼 잠김, 사용자가 입력한 주제와 4단계 절차가 보인다.
  await expect(enter).toBeDisabled();
  await expect(modal).toContainText('SETUP_OK 초기 셋업 진행 중…');
  await expect(modal.locator('.setup-topic')).toHaveText(CREATIVE_TOPIC);
  await expect(modal).toContainText('START.md · 프로젝트 초기 목표 & 진행 절차');
  const steps = modal.locator('.start-flow-list li');
  await expect(steps).toHaveCount(4);
  expect((await steps.allTextContents()).map((line) => line.slice(0, 1))).toEqual(['①', '②', '③', '④']);
  await expect(modal).toContainText('지휘자(Head) CLI 세션 기동 — Codex · GPT-6.2 Sol (high)');
  // START.md 킥오프 단계는 Head가 준비되기 전까지 "대기"이고, 그동안 CLI에는 아무것도 보내지 않는다.
  await expect(kickoffStepPill(page)).toHaveText('대기');
  await expect(modal).toContainText('`START.md` 킥오프 실행 — Head 세션이 준비되면 앱이 초기 인터뷰 지시를 1회 자동 전송');
  expect(aistro.protocolInputs(), '준비 전에는 자동 입력 없음').toEqual([]);
  await snap(page, '03-setup-running');

  // 블러 배경: backdrop-filter 가 실제로 적용돼 있다.
  const blur = await backdrop.evaluate((el) => globalThis.getComputedStyle(el).backdropFilter);
  expect(blur).toMatch(/blur\(/);

  // 배경 지휘실은 inert → 실제 좌표를 눌러도 반응하지 않는다.
  const shell = page.locator('.studio-shell');
  await expect(shell).toHaveAttribute('inert', /.*/);
  const settingsNav = shell.locator('[aria-label="전역 설정"]');
  const addProject = shell.locator('.proj-add');
  for (const target of [settingsNav, addProject]) {
    const box = await target.boundingBox();
    expect(box, '배경 요소 좌표').not.toBeNull();
    const x = box!.x + box!.width / 2;
    const y = box!.y + box!.height / 2;
    const hit = await page.evaluate(([px, py]) => (globalThis as unknown as PageWindow).document.elementFromPoint(px!, py!)?.closest('.setup-backdrop') != null, [x, y]);
    expect(hit, '해당 좌표의 최상위 요소는 팝업 배경').toBe(true);
    await page.mouse.click(x, y);
  }
  await expect(page.locator('.page-title')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: '새 프로젝트 만들기' })).toHaveCount(0);
  await expect(modal).toBeVisible();

  // 초점은 팝업 안에 있고, Tab 을 계속 눌러도 배경으로 빠져나가지 않는다. 준비 전 Escape 는 닫지 않는다.
  const focusInside = () => page.evaluate(() => {
    const { document } = globalThis as unknown as PageWindow;
    const active = document.activeElement;
    return active === document.body || (active?.closest('.setup-modal') ?? null) !== null;
  });
  expect(await focusInside()).toBe(true);
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press('Tab');
    expect(await focusInside(), `Tab ${i + 1}회 뒤 초점`).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(modal).toBeVisible();

  // 네이티브 UI 잠금: 본문은 선택·스크롤 불가, 작성창·말풍선·주제 글은 선택 가능.
  const lock = await page.evaluate(() => {
    const w = globalThis as unknown as PageWindow;
    const { document } = w;
    const getComputedStyle = (el: PageElement) => w.getComputedStyle(el);
    const probe = (className: string) => {
      const el = document.createElement('div');
      el.className = className;
      document.body.appendChild(el);
      const value = getComputedStyle(el).userSelect;
      el.remove();
      return value;
    };
    const body = getComputedStyle(document.body);
    const textarea = document.querySelector('textarea.textarea');
    const topic = document.querySelector('.setup-topic');
    return {
      bodyUserSelect: body.userSelect,
      bodyOverflow: body.overflow,
      bodyOverscroll: body.overscrollBehavior,
      htmlOverflow: getComputedStyle(document.documentElement).overflow,
      textarea: textarea ? getComputedStyle(textarea).userSelect : 'missing',
      topic: topic ? getComputedStyle(topic).userSelect : 'missing',
      bubble: probe('bubble'),
      markdown: probe('md'),
      plain: probe('card'),
    };
  });
  expect(lock.bodyUserSelect).toBe('none');
  expect(lock.bodyOverflow).toBe('hidden');
  expect(lock.bodyOverscroll).toBe('none');
  expect(lock.htmlOverflow).toBe('hidden');
  expect(lock.textarea).toBe('text');
  expect(lock.topic).toBe('text');
  expect(lock.bubble).toBe('text');
  expect(lock.markdown).toBe('text');
  expect(lock.plain).toBe('none');

  // 실측: 주제 글은 끌어서 선택되고, 일반 라벨은 선택되지 않는다. 휠을 굴려도 문서가 움직이지 않는다.
  await modal.locator('.setup-topic').click({ clickCount: 3 });
  expect((await page.evaluate(() => (globalThis as unknown as PageWindow).getSelection()?.toString() ?? '')).trim()).toBe(CREATIVE_TOPIC);
  await page.evaluate(() => (globalThis as unknown as PageWindow).getSelection()?.removeAllRanges());
  await modal.getByText('초기 셋업 단계', { exact: true }).click({ clickCount: 3 });
  expect(await page.evaluate(() => (globalThis as unknown as PageWindow).getSelection()?.toString() ?? '')).toBe('');
  await page.mouse.wheel(0, 600);
  expect(await page.evaluate(() => {
    const w = globalThis as unknown as PageWindow;
    return [w.document.scrollingElement?.scrollTop ?? 0, w.scrollY];
  })).toEqual([0, 0]);

  expect(formatIssues(await auditLayout(page)), '셋업 팝업 레이아웃').toEqual([]);

  // 가짜 CLI가 프롬프트를 내면 준비 완료 → 입장 가능. 준비 뒤에는 Escape 로도 들어갈 수 있다.
  aistro.setFakeMode('idle');
  await expect(enter).toBeEnabled({ timeout: 30_000 });
  await expect(modal).toContainText('SETUP_OK 초기 셋업 완료');
  await expect(modal.locator('.panel-head .pill')).toHaveText('준비 완료');
  // Head가 입력 대기에 도달하자마자 START.md 킥오프가 한 번 전송되고, Head가 응답하는 동안에도 입장 버튼은 열려 있다.
  await expect(kickoffStepPill(page)).toHaveText('전송 완료');
  await expect(modal).toContainText('지휘자(Head)에게 START.md 킥오프 지시가 전달되었습니다');
  await expect.poll(() => aistro.protocolInputs()).toEqual([KICKOFF_PROMPT]);
  await expect(enter).toBeEnabled();
  await expect(modal.locator('.panel-head .pill')).toHaveText('준비 완료');
  expect(formatIssues(await auditLayout(page)), '킥오프 전송 뒤 팝업 레이아웃').toEqual([]);
  await snap(page, '03-setup-ready');
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(shell).not.toHaveAttribute('inert', /.*/);
  await settingsNav.click();
  await expect(page.locator('.page-title')).toHaveText('전역 설정');
  expect(aistro.errorLog()).toEqual([]);
});

test('셋업 팝업: 네이티브 승인 요청을 열고 사용자가 직접 결정한다', async ({ aistro }) => {
  const { page } = aistro;
  aistro.setFakeMode('tui');
  await createProjectQuick(page, { name: 'SETUP_APPROVAL', dirPath: aistro.projectDir('SETUP_APPROVAL'), topic: IT_TOPIC });
  const modal = setupModal(page);
  await expect(modal.getByRole('button', { name: 'Head 대화창에서 승인하기 →' })).toBeVisible({ timeout: 30_000 });
  expect(aistro.protocolFrames().filter(frame => frame.method === undefined)).toHaveLength(0);
  await modal.getByRole('button', { name: 'Head 대화창에서 승인하기 →' }).click();
  await expect(modal).toBeHidden();
  await page.getByRole('button', { name: '이번만 허용', exact: true }).click();
  await expect(page.locator('.session:visible .stage-topbar .pill')).toHaveText('입력 대기');
  expect(aistro.protocolFrames().filter(frame => frame.method === undefined)).toHaveLength(1);
});

test('셋업 팝업: Head 세션이 종료되면 다시 시작해서 입장할 수 있다', async ({ aistro }) => {
  const { page } = aistro;
  aistro.setFakeMode('exit');
  await createProjectQuick(page, { name: 'SETUP_EXIT', dirPath: aistro.projectDir('SETUP_EXIT'), topic: IT_TOPIC });
  const modal = setupModal(page);
  await expect(modal.getByRole('button', { name: '대화창에서 종료 사유 보기' })).toBeVisible({ timeout: 30_000 });
  await expect(modal.getByRole('button', { name: '지휘실 시작하기' })).toBeDisabled();
  aistro.setFakeMode('idle');
  await modal.getByRole('button', { name: '세션 다시 시작' }).click();
  await expect(modal.getByRole('button', { name: '지휘실 시작하기' })).toBeEnabled({ timeout: 30_000 });
  await modal.getByRole('button', { name: '지휘실 시작하기' }).click();
  await expect(modal).toBeHidden();
  await openHead(page);
  await expect(page.locator('.session:visible .stage-topbar .pill')).toHaveText('입력 대기');
});

test('셋업 팝업: Head 세션 시작 실패를 알리고 지휘실로 나갈 수 있다', async ({ aistro }) => {
  const { page } = aistro;
  aistro.setFakeMode('fail');
  await createProjectQuick(page, { name: 'SETUP_FAIL', dirPath: aistro.projectDir('SETUP_FAIL'), topic: IT_TOPIC });
  const modal = setupModal(page);
  const alert = modal.getByRole('alert');
  await expect(alert).toContainText('모의 초기화 실패', { timeout: 30_000 });
  await expect(alert).not.toContainText('Error invoking remote method');
  await expect(modal.getByRole('button', { name: '지휘실 시작하기' })).toBeDisabled();
  await modal.getByRole('button', { name: '다시 시도' }).click();
  await expect(alert).toContainText('모의 초기화 실패');
  await modal.getByRole('button', { name: '지휘실로 이동' }).click();
  await expect(modal).toBeHidden();
  await page.getByRole('button', { name: '전역 설정' }).click();
  await expect(page.locator('.page-title')).toHaveText('전역 설정');
  expect(aistro.protocolInputs()).toEqual([]);
});
