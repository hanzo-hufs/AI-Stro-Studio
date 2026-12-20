import { expect, it } from 'vitest';
import {
  allowedWindows, clickOrScrollDenied, focusDenied, isAllowedWindow, isElectronDevExecutable, isInstalledAppExecutable,
  screenshotCaption, titleLooksLikeApp, type WindowRecord,
} from '../../../src/main/computer-use/allowed-window';

const ctx = { selfPid: 100, selfExe: 'C:\\app\\AI-Stro.exe' };

function win(over: Partial<WindowRecord> & Pick<WindowRecord, 'title' | 'hwnd'>): WindowRecord {
  return {
    x: 0, y: 0, width: 800, height: 600, pid: 100, exePath: ctx.selfExe, parentPid: 1, zOrder: 0, ...over,
  };
}

it('① 제목·프로세스 경로 조합으로만 허용하고 비슷한 제목의 타 프로그램은 거부한다', () => {
  expect(titleLooksLikeApp('AI-Stro')).toBe(true);
  expect(titleLooksLikeApp('AI-Stro — 프로젝트')).toBe(true);
  expect(titleLooksLikeApp('Not AI-Stro')).toBe(false);
  expect(isInstalledAppExecutable('C:\\Program Files\\AI-Stro\\AI-Stro.exe')).toBe(true);
  expect(isInstalledAppExecutable('C:\\Program Files (x86)\\AI-Stro\\AI-Stro.exe')).toBe(true);
  expect(isInstalledAppExecutable('C:\\Users\\dev\\AppData\\Local\\Programs\\AI-Stro\\AI-Stro.exe')).toBe(true);
  expect(isInstalledAppExecutable('C:\\tmp\\AI-Stro Setup.exe')).toBe(false);
  expect(isInstalledAppExecutable('C:\\tmp\\ai-stro.exe')).toBe(false);
  expect(isInstalledAppExecutable('D:\\malware\\AI-Stro.exe')).toBe(false);
  expect(isElectronDevExecutable('C:\\work\\AI_stro\\app\\node_modules\\electron\\dist\\electron.exe')).toBe(true);
  expect(isElectronDevExecutable('C:\\Users\\dev\\AppData\\Local\\Programs\\electron\\electron.exe')).toBe(false);

  const app = win({ title: 'AI-Stro', hwnd: '1' });
  const fakeTitle = win({ title: 'AI-Stro', hwnd: '2', pid: 9, exePath: 'C:\\Windows\\notepad.exe' });
  const wrongTitle = win({ title: 'Chrome', hwnd: '3', exePath: 'C:\\Program Files\\AI-Stro\\AI-Stro.exe', pid: 11 });
  const child = win({ title: 'AI-Stro', hwnd: '4', pid: 200, parentPid: 100, exePath: 'C:\\other\\helper.exe' });
  const electron = win({
    title: 'AI-Stro', hwnd: '5', pid: 7,
    exePath: 'C:\\work\\AI_stro\\app\\node_modules\\electron\\dist\\electron.exe',
  });
  const decoy = win({ title: 'AI-Stro', hwnd: '6', pid: 12, exePath: 'C:\\tmp\\ai-stro.exe' });
  const allowed = allowedWindows([app, fakeTitle, wrongTitle, child, electron, decoy], ctx);
  expect(allowed.map((w) => w.hwnd)).toEqual(['1', '4', '5']);
  expect(isAllowedWindow(decoy, ctx, new Map())).toBe(false);
  expect(isAllowedWindow(fakeTitle, ctx, new Map([[9, 1]]))).toBe(false);
});

it('② 좌표가 허용 창 안이면 통과, 밖이면 거부한다', () => {
  const allowed = [win({ title: 'AI-Stro', hwnd: '1', x: 100, y: 100, width: 400, height: 300 })];
  expect(clickOrScrollDenied(allowed, allowed, 100, 100)).toBeNull();
  expect(clickOrScrollDenied(allowed, allowed, 499, 399)).toBeNull();
  expect(clickOrScrollDenied(allowed, allowed, 99, 100)).toBe('outside-allowed');
  expect(clickOrScrollDenied(allowed, allowed, 500, 100)).toBe('outside-allowed');
});

it('③ 허용 창 위에 겹친 타 창의 좌표는 거부한다', () => {
  const allowed = win({ title: 'AI-Stro', hwnd: '1', x: 0, y: 0, width: 800, height: 600, zOrder: 1 });
  const overlay = win({ title: '메신저', hwnd: '2', x: 10, y: 10, width: 200, height: 200, zOrder: 0, pid: 9, exePath: 'C:\\chat.exe' });
  expect(clickOrScrollDenied([overlay, allowed], [allowed], 20, 20)).toBe('outside-allowed');
  expect(clickOrScrollDenied([overlay, allowed], [allowed], 400, 400)).toBeNull();
});

it('④ 포커스가 다른 창이면 키·입력을 거부한다', () => {
  const allowed = [win({ title: 'AI-Stro', hwnd: '1' })];
  expect(focusDenied('1', allowed)).toBeNull();
  expect(focusDenied('99', allowed)).toBe('focus-not-allowed');
});

it('⑤ 허용 창이 없으면 모든 판정이 허용 창 없음이다', () => {
  expect(clickOrScrollDenied([], [], 1, 1)).toBe('no-allowed-window');
  expect(focusDenied('1', [])).toBe('no-allowed-window');
});

it('스크린샷 설명에 화면 원점·크기·배율을 넣고 이미지 좌표와 화면 좌표 관계를 명시한다', () => {
  const text = screenshotCaption(win({ title: 'AI-Stro', hwnd: '1', x: 10, y: 20, width: 2000, height: 1000 }), 1000, 144);
  expect(text).toContain('화면 좌표 원점: (10, 20)');
  expect(text).toContain('창 크기: 2000x1000');
  expect(text).toContain('DPI 배율: 150%');
  expect(text).toContain('이미지 크기: 1000x500');
  expect(text).toContain('축소하지 않은 화면 픽셀');
});
