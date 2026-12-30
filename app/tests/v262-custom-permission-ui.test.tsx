import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildCustomPermissionPreset,
  CUSTOM_PERMISSION_CATEGORIES as MAIN_CATEGORIES,
  DEFAULT_CUSTOM_PERMISSION_NAME as MAIN_DEFAULT_NAME,
  LOCKED_SAFETY_INVARIANTS as MAIN_SAFETY_INVARIANTS,
} from '../src/main/failover/custom-permission';
import {
  buildPresetCustomProfile,
  CUSTOM_PERMISSION_CATEGORIES,
  DEFAULT_CUSTOM_PERMISSION_NAME,
  getCategoryCheckState,
  LOCKED_SAFETY_INVARIANTS,
  normalizeCustomPermissionName,
  summarizeCustomProfile,
  toggleCategoryGrants,
  toggleSubtopicGrant,
} from '../src/renderer/logic/custom-permission-ui';

const renderer = new URL('../src/renderer/', import.meta.url);
const readRenderer = (path: string) => readFileSync(new URL(path, renderer), 'utf8');
const modalPath = 'components/common/CustomPermissionModal.tsx';
const dropdownPath = 'components/common/PermissionModeDropdown.tsx';
const style = readRenderer('styles/v262-custom-permission.css');

describe('브라우저 권한 메타데이터', () => {
  it('메인과 6개 대주제·19개 소주제의 순서, ID, 표시 및 위험도가 일치한다', () => {
    expect(CUSTOM_PERMISSION_CATEGORIES).toHaveLength(6);
    expect(new Set(CUSTOM_PERMISSION_CATEGORIES.flatMap(category => category.items.map(item => item.id))).size).toBe(19);
    expect(CUSTOM_PERMISSION_CATEGORIES).toEqual(MAIN_CATEGORIES);
    expect(DEFAULT_CUSTOM_PERMISSION_NAME).toBe(MAIN_DEFAULT_NAME);
    expect(LOCKED_SAFETY_INVARIANTS).toEqual(MAIN_SAFETY_INVARIANTS);
    expect(Object.isFrozen(LOCKED_SAFETY_INVARIANTS)).toBe(true);
    expect(LOCKED_SAFETY_INVARIANTS.every(Object.isFrozen)).toBe(true);
  });

  it.each([['ask', 0], ['proactive', 7], ['full-access', 19]] as const)(
    '%s 프리셋이 메인과 동일하다',
    (preset, count) => {
      const profile = buildPresetCustomProfile(preset);
      expect(profile).toEqual(buildCustomPermissionPreset(preset));
      expect(summarizeCustomProfile(profile)).toBe(`${count}/19개 자동 허용`);
      expect(buildPresetCustomProfile(preset, '  내 개발 권한  ').name).toBe('내 개발 권한');
    },
  );

  it('소주제와 대주제 토글이 입력 객체를 보존하며 부분 선택을 표시한다', () => {
    const initial = Object.freeze({ 'shell-readonly': true });
    expect(getCategoryCheckState('files', initial)).toBe('unchecked');
    const partial = toggleSubtopicGrant('file-read', initial);
    expect(getCategoryCheckState('files', partial)).toBe('indeterminate');
    const checked = toggleCategoryGrants('files', partial);
    expect(getCategoryCheckState('files', checked)).toBe('checked');
    const cleared = toggleCategoryGrants('files', checked);
    expect(getCategoryCheckState('files', cleared)).toBe('unchecked');
    expect(cleared['shell-readonly']).toBe(true);
    expect(toggleSubtopicGrant('file-read', partial)['file-read']).toBe(false);
    expect(initial).toEqual({ 'shell-readonly': true });
    expect(partial).toEqual({ 'shell-readonly': true, 'file-read': true });
  });

  it('사용자 이름 정규화와 빈 이름 복원이 코드 포인트 단위로 동작한다', () => {
    expect(normalizeCustomPermissionName('  내 개발 권한\n')).toBe('내 개발 권한');
    expect(normalizeCustomPermissionName('가')).toBe('가');
    expect(normalizeCustomPermissionName('  \t')).toBe('사용자지정 권한');
    expect(normalizeCustomPermissionName(undefined)).toBe('사용자지정 권한');
    expect(normalizeCustomPermissionName('🪴'.repeat(33))).toBe('🪴'.repeat(32));
  });
});

it('DEC-33에 따라 인라인 스타일 없이 정의된 토큰만 참조한다', () => {
  const components = [readRenderer(modalPath), readRenderer(dropdownPath)];
  for (const source of components) expect(source).not.toMatch(/\bstyle\s*=/);
  for (const source of [...components, style]) expect(source).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  const tokens = new Set(Array.from(readRenderer('styles/tokens.css').matchAll(/(--[\w-]+)\s*:/g), match => match[1]));
  const usedTokens = Array.from(style.matchAll(/var\((--[\w-]+)\)/g), match => match[1]);
  expect(usedTokens.length).toBeGreaterThan(0);
  expect(usedTokens.filter(token => !tokens.has(token))).toEqual([]);
});

describe('Chromium 권한 선택 및 편집', () => {
  let browser: Browser;
  let page: Page;
  let bundle: string;

  beforeAll(async () => {
    const virtualEntry = 'custom-permission-fixture';
    const component = (path: string) => JSON.stringify(fileURLToPath(new URL(path, renderer)).replaceAll('\\', '/'));
    const result = await build({
      configFile: false,
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      oxc: { jsx: { runtime: 'automatic', development: false } },
      plugins: [{
        name: virtualEntry,
        resolveId: id => id === virtualEntry ? '\0' + virtualEntry : undefined,
        load: id => id === '\0' + virtualEntry ? `
          import { createElement as h, useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { CustomPermissionModal } from ${component(modalPath)};
          import { PermissionModeDropdown } from ${component(dropdownPath)};
          function Fixture() {
            const [editing, setEditing] = useState(false);
            const [mode, setMode] = useState('ask');
            const [selections, setSelections] = useState(0);
            const [profile, setProfile] = useState();
            return h('main', null,
              h(PermissionModeDropdown, {
                mode, customProfile: profile,
                onSelectMode: value => { setMode(value); setSelections(count => count + 1); },
                onRequestEditCustom: () => setEditing(true),
              }),
              h('button', { type: 'button' }, '바깥 버튼'),
              h('output', { 'aria-label': '선택 횟수' }, selections),
              editing && h(CustomPermissionModal, {
                profile, onCancel: () => setEditing(false),
                onSave: next => { setProfile(next); setMode('custom'); setEditing(false); },
              }));
          }
          createRoot(document.getElementById('root')).render(h(Fixture));
        ` : undefined,
      }],
      build: {
        write: false,
        rolldownOptions: { input: virtualEntry },
        lib: { entry: virtualEntry, name: 'PermissionFixture', formats: ['iife'] },
      },
    });
    const output = Array.isArray(result) ? result[0] : result;
    if (!('output' in output)) throw new Error('권한 테스트 번들을 읽을 수 없습니다.');
    const chunk = output.output.find(item => item.type === 'chunk');
    if (!chunk) throw new Error('권한 테스트 스크립트를 찾을 수 없습니다.');
    bundle = chunk.code;
    const executablePath = chromium.executablePath();
    browser = await chromium.launch(existsSync(executablePath) ? { executablePath } : { channel: 'msedge' });
  }, 25_000);

  beforeEach(async () => {
    page = await browser.newPage();
    page.setDefaultTimeout(2500);
    await page.setContent('<div id="root" class="theme-nocturne"></div>');
    await page.addStyleTag({ content: readRenderer('styles/tokens.css') + style });
    await page.addScriptTag({ content: bundle });
    try {
      await trigger().waitFor();
    } catch (error) {
      const errors = await page.pageErrors();
      if (errors.length) throw new AggregateError(errors, errors.map(item => item.message).join('\n'));
      throw error;
    }
  });

  afterEach(async () => { await page?.close(); });
  afterAll(async () => { await browser?.close(); });

  const trigger = () => page.getByRole('button', { name: /^권한 모드:/ });
  const dialog = () => page.getByRole('dialog');
  const edit = () => page.getByRole('button', { name: '사용자지정 권한 편집' });

  it('미설정 항목을 누르면 설정을 열고 취소하면 직전 선택과 포커스를 복원한다', async () => {
    await trigger().click();
    await page.getByRole('option', { name: '사용자지정 권한' }).click();
    const name = dialog().getByRole('textbox', { name: '권한 이름' });
    expect(await name.inputValue()).toBe('사용자지정 권한');
    expect(await name.evaluate(node => node === document.activeElement)).toBe(true);
    await name.fill('임시 이름');
    await page.keyboard.press('Escape');
    await dialog().waitFor({ state: 'hidden' });
    expect(await trigger().getAttribute('aria-label')).toBe('권한 모드: 직접 확인');
    expect(await trigger().evaluate(node => node === document.activeElement)).toBe(true);
    expect(await page.getByLabel('선택 횟수').textContent()).toBe('0');
  });

  it('기설정 항목은 즉시 적용하고 같은 행의 톱니바퀴는 편집만 연다', async () => {
    await page.locator('#root').evaluate(node => { node.className = 'theme-paper'; });
    await trigger().click();
    await edit().click();
    await dialog().getByRole('textbox', { name: '권한 이름' }).fill('내 개발 권한');
    await dialog().getByRole('button', { name: '능동 모드 기준' }).click();
    await dialog().getByRole('button', { name: '저장 후 적용' }).click();
    await trigger().click();
    await page.getByRole('option', { name: '직접 확인' }).click();
    await trigger().click();
    const option = page.getByRole('option', { name: /내 개발 권한/ });
    const row = (await option.boundingBox())!;
    const gear = (await edit().boundingBox())!;
    expect(gear.width).toBeGreaterThanOrEqual(24);
    expect(gear.height).toBeGreaterThanOrEqual(24);
    expect(gear.y).toBeGreaterThanOrEqual(row.y);
    expect(gear.y + gear.height).toBeLessThanOrEqual(row.y + row.height);
    expect(await option.textContent()).toBe('내 개발 권한7/19');
    await option.click();
    expect(await page.getByLabel('선택 횟수').textContent()).toBe('2');
    expect(await trigger().getAttribute('aria-label')).toBe('권한 모드: 내 개발 권한');
    expect(await dialog().count()).toBe(0);
    await trigger().click();
    await edit().click();
    expect(await dialog().getByRole('textbox', { name: '권한 이름' }).inputValue()).toBe('내 개발 권한');
    expect(await page.getByRole('listbox').count()).toBe(0);
    expect(await page.getByLabel('선택 횟수').textContent()).toBe('2');
  });

  it('화살표와 Enter로 선택하고 Escape·바깥 클릭으로 목록을 닫는다', async () => {
    await trigger().press('ArrowDown');
    const list = page.getByRole('listbox');
    expect(await list.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    expect(await trigger().getAttribute('aria-label')).toBe('권한 모드: 읽기 · 계획 전용');
    await trigger().click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    expect(await trigger().getAttribute('aria-expanded')).toBe('false');
    await trigger().click();
    await page.getByRole('button', { name: '바깥 버튼' }).click();
    expect(await trigger().getAttribute('aria-expanded')).toBe('false');
    await trigger().click();
    await page.keyboard.press('Tab');
    expect(await edit().evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    await dialog().waitFor();
  });

  it('모달 체크박스·위험 배지·잠금과 포커스 순환을 처리하고 빈 이름을 복원한다', async () => {
    await trigger().click();
    await edit().click();
    const name = dialog().getByRole('textbox', { name: '권한 이름' });
    const save = dialog().getByRole('button', { name: '저장 후 적용' });
    await name.waitFor();
    await page.keyboard.press('Shift+Tab');
    expect(await save.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Tab');
    expect(await name.evaluate(node => node === document.activeElement)).toBe(true);
    await name.fill('  임시  ');
    await dialog().getByRole('button', { name: '능동 모드 기준' }).click();
    expect(await name.inputValue()).toBe('  임시  ');
    const files = dialog().getByRole('checkbox', { name: '파일 · 코드 작업' });
    expect(await files.getAttribute('aria-checked')).toBe('mixed');
    expect(await files.evaluate(node => (node as HTMLInputElement).indeterminate)).toBe(true);
    await files.click();
    expect(await files.isChecked()).toBe(true);
    await files.click();
    expect(await files.isChecked()).toBe(false);
    await dialog().getByRole('checkbox', { name: '프로젝트 안 읽기·검색' }).check();
    expect(await files.getAttribute('aria-checked')).toBe('mixed');
    await dialog().getByRole('button', { name: 'Git · 버전 관리 펼치기' }).click();
    expect(await dialog().getByText('고위험', { exact: true }).isVisible()).toBe(true);
    const locks = await dialog().getByRole('group', { name: '항상 잠금 안전선' }).getByRole('checkbox').all();
    expect(locks).toHaveLength(3);
    for (const lock of locks) {
      expect(await lock.isDisabled()).toBe(true);
      expect(await lock.isChecked()).toBe(true);
    }
    await name.fill(' ');
    await save.click();
    expect(await trigger().getAttribute('aria-label')).toBe('권한 모드: 사용자지정 권한');
  });
});
