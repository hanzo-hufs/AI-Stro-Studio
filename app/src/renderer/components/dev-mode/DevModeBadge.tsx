import type { ReactNode } from 'react';

export interface DevModeBadgeProps {
  readonly enabled: boolean;
  readonly onClick?: () => void;
}

/**
 * 상단 헤더에 표시되는 개발자 모드 활성 배지.
 * 비활성(enabled === false) 시 아무것도 렌더링하지 않는다.
 */
export function DevModeBadge({ enabled, onClick }: DevModeBadgeProps): ReactNode {
  if (!enabled) return null;
  if (onClick) {
    return (
      <button
        type="button"
        className="dev-mode-badge dev-mode-badge--button"
        title="개발자 모드 활성 중 · 클릭하여 설정 이동"
        aria-label="개발자 모드 활성 중 · 설정으로 이동"
        onClick={onClick}
      >
        DEV
      </button>
    );
  }
  return (
    <span className="dev-mode-badge" title="개발자 모드 활성 중 · 클릭하여 설정 이동" aria-label="개발자 모드 활성 중">
      DEV
    </span>
  );
}
