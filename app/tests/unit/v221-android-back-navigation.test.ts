/**
 * Android 하드웨어/제스처 뒤로가기 단계별 복귀(모바일·태블릿 공통) 단위 테스트.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  dispatchAndroidBack,
  popNavHistory,
  pushNavHistory,
  registerAndroidBackHandler,
  resetAndroidBackHandlersForTest,
} from '../../src/renderer/remote/android-back';

afterEach(() => {
  resetAndroidBackHandlersForTest();
});

describe('android-back LIFO 디스패처', () => {
  it('가장 나중에 등록된(상위 레이어) 핸들러부터 실행하고 true 반환 시 중단한다', () => {
    const order: string[] = [];
    registerAndroidBackHandler(() => {
      order.push('shell');
      return true;
    });
    const unregSheet = registerAndroidBackHandler(() => {
      order.push('dept-sheet');
      return true;
    });
    const unregPopup = registerAndroidBackHandler(() => {
      order.push('queue-popup');
      return true;
    });

    expect(dispatchAndroidBack()).toBe(true);
    expect(order).toEqual(['queue-popup']);

    unregPopup();
    expect(dispatchAndroidBack()).toBe(true);
    expect(order).toEqual(['queue-popup', 'dept-sheet']);

    unregSheet();
    expect(dispatchAndroidBack()).toBe(true);
    expect(order).toEqual(['queue-popup', 'dept-sheet', 'shell']);
  });

  it('상위 핸들러가 false를 반환하면 하위 핸들러로 폴백하고, 모두 false면 앱 종료 신호(false)를 반환한다', () => {
    registerAndroidBackHandler(() => false);
    registerAndroidBackHandler(() => false);
    expect(dispatchAndroidBack()).toBe(false);
  });
});

describe('pushNavHistory / popNavHistory 단계별 네비게이션', () => {
  it('모바일 흐름: 지휘(홈) -> 현황 -> 부서세션 닫기 후 뒤로가기 시 현황 -> 지휘 -> 종료 순으로 동작한다', () => {
    let history: readonly string[] = [];
    history = pushNavHistory(history, 'chat', 'office', 'chat');
    expect(history).toEqual(['chat']);

    const step1 = popNavHistory(history, 'office', 'chat');
    expect(step1).toEqual({ handled: true, next: 'chat', rest: [] });

    const step2 = popNavHistory(step1.rest, step1.next, 'chat');
    expect(step2).toEqual({ handled: false, next: 'chat', rest: [] });
  });

  it('모바일 다중 탭 이동: 지휘 -> 설정 -> 현황 시 역순(현황 -> 설정 -> 지휘 -> 종료)으로 복귀한다', () => {
    let history: readonly string[] = [];
    history = pushNavHistory(history, 'chat', 'settings', 'chat');
    history = pushNavHistory(history, 'settings', 'office', 'chat');
    expect(history).toEqual(['chat', 'settings']);

    const p1 = popNavHistory(history, 'office', 'chat');
    expect(p1).toEqual({ handled: true, next: 'settings', rest: ['chat'] });

    const p2 = popNavHistory(p1.rest, p1.next, 'chat');
    expect(p2).toEqual({ handled: true, next: 'chat', rest: [] });

    const p3 = popNavHistory(p2.rest, p2.next, 'chat');
    expect(p3).toEqual({ handled: false, next: 'chat', rest: [] });
  });

  it('태블릿 흐름: 2D 오피스(홈) -> 채팅 -> 라이브러리 시 라이브러리 -> 채팅 -> 2D 오피스 -> 종료 순으로 복귀한다', () => {
    let history: readonly string[] = [];
    history = pushNavHistory(history, 'office', 'chat', 'office');
    history = pushNavHistory(history, 'chat', 'library', 'office');

    const p1 = popNavHistory(history, 'library', 'office');
    expect(p1).toEqual({ handled: true, next: 'chat', rest: ['office'] });

    const p2 = popNavHistory(p1.rest, p1.next, 'office');
    expect(p2).toEqual({ handled: true, next: 'office', rest: [] });

    const p3 = popNavHistory(p2.rest, p2.next, 'office');
    expect(p3).toEqual({ handled: false, next: 'office', rest: [] });
  });

  it('홈으로 직접 돌아가면 히스토리를 비워 중복 복귀를 방지한다', () => {
    let history: readonly string[] = [];
    history = pushNavHistory(history, 'chat', 'office', 'chat');
    history = pushNavHistory(history, 'office', 'chat', 'chat');
    expect(history).toEqual([]);
  });
});

describe('네이티브 패치 및 모바일·태블릿 배선 정적 가드', () => {
  it('apply-android-native-patches.mjs가 모바일·태블릿 공통으로 OnBackPressedCallback을 주입한다', () => {
    const patchSrc = readFileSync(resolve(__dirname, '../../scripts/apply-android-native-patches.mjs'), 'utf8');
    expect(patchSrc).toContain('AISTRO-BACK-BEGIN');
    expect(patchSrc).toContain('installAndroidBackHandler()');
    expect(patchSrc).toContain('androidx.activity.OnBackPressedCallback');
    expect(patchSrc).toContain('window.__aistroHandleAndroidBack');
  });

  it('모바일·태블릿 주요 셸과 모달·시트가 registerAndroidBackHandler를 연결했고 인라인 style=이 0건이다', () => {
    const files = [
      '../../src/renderer/components/mobile/MobileShell.tsx',
      '../../src/renderer/components/mobile/MobileDeptChatSheet.tsx',
      '../../src/renderer/components/mobile/MobilePreviewViewer.tsx',
      '../../src/renderer/mobile/mobile-entry.tsx',
      '../../src/renderer/tablet/TabletShell.tsx',
    ];
    for (const rel of files) {
      const src = readFileSync(resolve(__dirname, rel), 'utf8');
      expect(src).toContain('registerAndroidBackHandler');
      expect(src).not.toMatch(/\bstyle=\{/);
      expect(src).not.toMatch(/\bstyle="/);
    }
  });
});
