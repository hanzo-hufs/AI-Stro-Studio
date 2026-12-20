import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stateOverrides = { dirPath: null as string | null };

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      if (stateOverrides.dirPath !== null && initial === 'C:\\Dev\\NEW_PROJECT') {
        return [stateOverrides.dirPath as unknown as T, () => {}] as const;
      }
      return actual.useState(initial);
    },
  };
});

import { ProjectWizard } from '../../../src/renderer/components/wizard/ProjectWizard';
import { detectSensitiveProjectDir, SENSITIVE_DIR_MESSAGE } from '../../../src/renderer/logic/wizard-path-check';

const APP_ROOT = path.resolve(__dirname, '../../..');
const WIZARD_SRC = fs.readFileSync(path.join(APP_ROOT, 'src/renderer/components/wizard/ProjectWizard.tsx'), 'utf8');
const CHECK_SRC = fs.readFileSync(path.join(APP_ROOT, 'src/renderer/logic/wizard-path-check.ts'), 'utf8');

describe('detectSensitiveProjectDir', () => {
  const blockedPaths = [
    '',
    '   ',
    'relative/path',
    '.\\my-project',
    'C:',
    'C:\\',
    'D:/',
    'C:\\Dev\\..\\',
    'C:\\Users',
    'C:\\Users\\alice',
    'C:\\Users\\alice\\',
    'C:\\Users\\alice\\AppData\\Local\\Temp\\ai-stro-test',
    'c:\\users\\alice\\appdata\\roaming\\foo',
    'C:\\Windows',
    'C:\\Windows\\System32',
    'C:\\Dev\\..\\Windows\\System32',
    'C:\\Program Files\\foo',
    'C:\\Program Files (x86)\\bar',
    'C:\\ProgramData\\pkg',
    'C:\\System Volume Information',
    'C:\\$Recycle.Bin\\S-1-5-21',
    '\\\\server\\share\\proj',
    '//server/share/proj',
  ];

  it.each(blockedPaths)('민감·비정상 경로를 차단한다: %j', (dirPath) => {
    expect(detectSensitiveProjectDir(dirPath)).toBe(SENSITIVE_DIR_MESSAGE);
  });

  const allowedPaths = [
    'C:\\Dev\\my-app',
    'D:\\Projects\\team-dashboard',
    'C:\\Users\\alice\\Dev\\my-app',
    'C:\\Dev\\appdata-demo',
  ];

  it.each(allowedPaths)('일반 프로젝트 경로를 허용한다: %j', (dirPath) => {
    expect(detectSensitiveProjectDir(dirPath)).toBeNull();
  });
});

describe('ProjectWizard Step 1 민감 폴더 차단 UI (SSR)', () => {
  beforeEach(() => {
    stateOverrides.dirPath = null;
  });

  it('AppData 경로 입력 시 녹색 안전 배지 대신 차단 배지와 사유를 표시하고 다음 단계 버튼을 비활성화한다', () => {
    stateOverrides.dirPath = 'C:\\Users\\alice\\AppData\\Local\\Temp\\eval-proj';
    const html = renderToStaticMarkup(createElement(ProjectWizard, { onCreated: () => {} }));

    expect(html).not.toContain('로컬 비동기화 경로입니다.');
    expect(html).toContain('alert alert-err');
    expect(html).toContain('<span class="alert-badge">차단</span>');
    expect(html).toContain('시스템·보호 폴더입니다');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>다음 단계 →<\/button>/);
  });

  it('일반 경로(C:\\Dev\\NEW_PROJECT)에서는 녹색 안전 배지를 표시하고 다음 단계 버튼을 활성화한다', () => {
    const html = renderToStaticMarkup(createElement(ProjectWizard, { onCreated: () => {} }));

    expect(html).toContain('alert alert-ok');
    expect(html).toContain('<span class="alert-badge">안전</span>');
    expect(html).toContain('로컬 비동기화 경로입니다.');
    expect(html).not.toContain('<span class="alert-badge">차단</span>');
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>다음 단계 →<\/button>/);
  });

  it('DEC-33 준수: JSX style= 속성 및 HEX 하드코딩 색상이 없다', () => {
    expect(WIZARD_SRC).not.toMatch(/\bstyle=/);
    expect(WIZARD_SRC).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(CHECK_SRC).not.toMatch(/\bstyle=/);
    expect(CHECK_SRC).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
