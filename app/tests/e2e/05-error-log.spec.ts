/**
 * 시나리오 5 · error.log 기록과 비정상 경로 처리(TASK-020 REQ-2 ⑤).
 * 민감 폴더(시스템 폴더 · 홈 폴더)에 프로젝트 생성을 시도하면 화면에 원인과 로그 위치가 나오고,
 * 격리된 임시 userData/logs/error.log 에 JSONL 실패 기록이 남는다. 그 뒤 경로를 고치면 그대로 복구된다.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, snap, test } from './support/harness';
import { auditLayout, formatIssues } from './support/layout';
import { expectStep, nextButton, wizardDialog } from './support/wizard';

const REFUSED = '프로젝트로 쓸 수 없는 폴더입니다(드라이브 루트·홈·시스템 폴더 제외).';
const samePath = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

test('비정상 경로: 민감 폴더 생성 시도 → 오류 배너·로그 위치 안내, error.log JSONL 기록, 경로를 고치면 복구', async ({ aistro }) => {
  const { page } = aistro;
  const dialog = wizardDialog(page);
  const systemDir = path.join(aistro.homeDir, 'AppData', 'must-not-create');
  // 이 테스트가 일부러 일으키는 실패 기록만 허용한다(그 밖의 error.log 기록은 픽스처가 실패로 처리).
  aistro.allowErrorLog('project.create.sensitive');
  const create = dialog.getByRole('button', { name: '프로젝트 생성', exact: true });
  const errorAlert = dialog.locator('.alert-err').filter({ hasText: '프로젝트 생성 실패' });

  // ── 격리된 AppData 아래에 생성 시도 ─────────────────────────────────────
  await expectStep(page, 1, '폴더 · 방식');
  await dialog.locator('#wiz-dir').fill(systemDir);
  await nextButton(page).click();
  await expectStep(page, 2, 'AI 요금제');
  await nextButton(page).click();
  await expectStep(page, 3, '제목 · Set-UP 모델');
  await dialog.locator('#wiz-name').fill('E2E_민감폴더');
  await dialog.locator('#wiz-setup-ai').selectOption('codex');
  await create.click();

  await expect(errorAlert).toBeVisible();
  await expect(errorAlert).toHaveAttribute('role', 'alert');
  await expect(errorAlert).toContainText(`프로젝트 생성 실패: ${REFUSED}`);
  const shownLogPath = /\[로그: (.+error\.log)\]/.exec((await errorAlert.textContent()) ?? '')?.[1];
  expect(shownLogPath, '오류 배너에 [로그: …error.log] 안내').toBeDefined();
  expect(samePath(shownLogPath!, aistro.errorLogPath), '안내한 로그 위치 = 격리된 임시 userData/logs/error.log').toBe(true);
  expect(shownLogPath!.toLowerCase()).not.toContain(`${path.sep}roaming${path.sep}ai-stro`);
  // 로그 위치는 탐색기에 붙여 넣을 수 있게 선택·복사가 된다(앱 전역 선택 잠금의 예외).
  expect(await errorAlert.locator('.selectable').evaluate((el) => globalThis.getComputedStyle(el).userSelect)).toBe('text');
  await expect(errorAlert.locator('.selectable')).toContainText(aistro.errorLogPath);
  expect(formatIssues(await auditLayout(page)), '오류 배너가 떠도 레이아웃 이상 없음').toEqual([]);
  await snap(page, '05-sensitive-error');

  // 마법사는 그대로 열려 있고 다시 시도할 수 있다. 폴더는 만들어지지 않았고 CLI도 실행되지 않았다.
  await expect(create).toBeEnabled();
  await expect(page.locator('.studio-shell')).toHaveCount(0);
  expect(existsSync(systemDir), '격리된 AppData 아래에는 아무것도 만들지 않는다').toBe(false);
  expect(aistro.fakeLaunches()).toEqual([]);

  // error.log: 한 줄에 JSON 하나(JSONL), 범위·메시지·대상 경로·시각이 남는다.
  await expect.poll(() => aistro.errorLog().length).toBe(1);
  const first = aistro.errorLog()[0]!;
  expect(first.scope).toBe('project.create.sensitive');
  expect(first.message).toBe(REFUSED);
  expect(first.meta).toEqual({ dirPath: systemDir });
  expect(Number.isNaN(Date.parse(first.at)), 'at 은 ISO 시각').toBe(false);
  const rawLines = readFileSync(aistro.errorLogPath, 'utf8').split('\n').filter((line) => line !== '');
  expect(rawLines).toHaveLength(1);
  expect(() => JSON.parse(rawLines[0]!) as unknown).not.toThrow();

  // ── 홈 폴더 자체도 거부되고, 기록이 한 줄 더 쌓인다 ─────────────────────
  for (let step = 3; step > 1; step -= 1) await dialog.getByRole('button', { name: '이전' }).click();
  await expectStep(page, 1, '폴더 · 방식');
  await dialog.locator('#wiz-dir').fill(aistro.homeDir);
  for (let step = 1; step < 3; step += 1) await nextButton(page).click();
  await expectStep(page, 3, '제목 · Set-UP 모델');
  await create.click();
  await expect(errorAlert).toContainText(`프로젝트 생성 실패: ${REFUSED}`);
  await expect.poll(() => aistro.errorLog().length).toBe(2);
  expect(aistro.errorLog()[1]).toMatchObject({ scope: 'project.create.sensitive', meta: { dirPath: aistro.homeDir } });
  expect(existsSync(path.join(aistro.homeDir, '_ai_hub')), '홈 폴더에 허브를 만들지 않는다').toBe(false);

  // ── 경로를 고치면 같은 마법사에서 바로 복구된다 ─────────────────────────
  const goodDir = aistro.projectDir('RECOVERED');
  for (let step = 3; step > 1; step -= 1) await dialog.getByRole('button', { name: '이전' }).click();
  await dialog.locator('#wiz-dir').fill(goodDir);
  for (let step = 1; step < 3; step += 1) await nextButton(page).click();
  await create.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.ws-name')).toHaveText('E2E_민감폴더');
  expect(existsSync(goodDir)).toBe(true);
  expect(aistro.errorLog(), '복구 과정에서는 새 오류 기록이 없다').toHaveLength(2);
});
