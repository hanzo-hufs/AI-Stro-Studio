/**
 * 전체 화면 대화상자(첫 실행 설정 · 프로젝트 마법사) 공통 접근성 처리:
 * 열릴 때 패널로 초점 이동, Escape → onCancel(있을 때만), 닫힐 때 연 요소로 초점 복귀.
 * 배경(지휘실)은 App에서 inert로 막는다.
 */

import { useEffect, useRef, type RefObject } from 'react';

export function useDialog(panelRef: RefObject<HTMLElement | null>, onCancel?: () => void): void {
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && cancelRef.current) {
        e.preventDefault();
        cancelRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, [panelRef]);
}
