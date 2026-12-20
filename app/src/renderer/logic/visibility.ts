/**
 * TASK-207(DEC-276 · Q-165 · Q-166): 창이 최소화되었거나 숨김(document.visibilityState === 'hidden')일 때
 * 화면 표시용 주기 작업(시계·화면 갱신 타이머·오피스 애니메이션)을 멈추고, 다시 보일 때 최신 상태로 한 번에 갱신하기 위한 순수 함수·훅.
 * 이벤트 수신·대화 기록 반영·알림·세션 상태 추적은 이 모듈의 대상이 아니다(멈추지 않는다).
 */

import { useEffect, useState } from 'react';

export type VisibilityStateLike = 'visible' | 'hidden' | (string & {}) | null | undefined;

/** `document.visibilityState === 'hidden'`이면 true. 그 외(또는 알 수 없음)는 보임으로 본다. */
export function isDocumentHidden(visibilityState: VisibilityStateLike): boolean {
  return visibilityState === 'hidden';
}

/** 화면 표시용 주기 작업을 지금 멈춰야 하는가(창 숨김 또는 오피스가 화면에 없음). */
export function shouldPauseDisplayWork(documentHidden: boolean): boolean {
  return documentHidden === true;
}

/**
 * TASK-207(DEC-276 · Q-166): 오피스 애니메이션을 지금 그려야 하는가.
 * - 사용자 설정(`officeAnimation`)이 '2fps'이고, 오피스 뷰가 화면에 보이며(`officeVisible`), 창이 숨김이 아닐 때만 true.
 * - 사용자 설정 값은 바꾸지 않는다(일시 정지 중에도 설정은 그대로다).
 */
export function shouldAnimateOffice(animationSetting: string | null | undefined, officeVisible: boolean, pageVisible: boolean): boolean {
  return animationSetting === '2fps' && officeVisible === true && pageVisible === true;
}

/** 문서 객체에서 숨김 여부를 읽는다(SSR·document 없음 → false = 보임). */
export function readDocumentHidden(doc: { readonly visibilityState?: VisibilityStateLike } | null | undefined): boolean {
  if (doc === null || doc === undefined) return false;
  return isDocumentHidden(doc.visibilityState);
}

/**
 * 현재 창이 보이는지(숨김이면 false) 구독하는 훅.
 * SSR/테스트에 document가 없으면 항상 true(보임)로 시작한다.
 */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState<boolean>(() => {
    if (typeof document === 'undefined') return true;
    return !readDocumentHidden(document);
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => setVisible(!readDocumentHidden(document));
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  return visible;
}
