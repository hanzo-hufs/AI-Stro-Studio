import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ZoneErrorBoundaryProps {
  /** 사용자에게 표시할 구역 이름(예: '작업 무대', '프리뷰 패널', '인스펙터 패널'). */
  readonly zoneName: string;
  /** 값이 바뀌면 격리된 오류 상태를 자동 초기화한다(프로젝트·화면·파일 전환 시). */
  readonly resetKey?: string | number | null;
  readonly onReset?: () => void;
  readonly children: ReactNode;
}

interface ZoneErrorBoundaryState {
  readonly error: Error | null;
}

const MASK = '[마스킹됨]';
const ERROR_URL_USERINFO = /(\b[a-z][a-z\d+.-]{0,31}:\/\/)[^\s:/?#@"'<>]{1,512}(?::[^\s/?#@"'<>]{1,2048})?(@(?=[a-z\d[]))/gi;
const ERROR_BEARER = /\b(Bearer|Basic|Bot|Token)(\s+)[A-Za-z0-9._~+/-:]+=*/gi;
const ERROR_SECRET = /(?<![A-Za-z0-9_-])(?:sk-[A-Za-z0-9_-]{8,}|xai-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-]))/g;
const ERROR_EMAIL = /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}\b/gi;

export function summarizeZoneError(error: Error): string {
  const raw = (error.message || error.name || '알 수 없는 오류').trim();
  const masked = raw
    .replace(ERROR_BEARER, (_m, scheme: string, sep: string) => `${scheme}${sep}${MASK}`)
    .replace(ERROR_URL_USERINFO, (_m, scheme: string, at: string) => `${scheme}${MASK}${at}`)
    .replace(ERROR_SECRET, MASK)
    .replace(ERROR_EMAIL, MASK);
  return masked.length > 240 ? `${masked.slice(0, 240)}…` : masked;
}

/**
 * TASK-745 (`SEC-GM07`): 데스크톱 패널·프리뷰어 독립 Error Boundary.
 * 특정 구역에서 렌더 예외가 발생해도 해당 구역만 복구 카드로 대체하고
 * 좌측 `OrgSidebar`·`E-STOP` 등 다른 구역은 정상 동작을 유지한다.
 * `DEC-33`: JSX 인라인 `style=` 0건.
 */
export class ZoneErrorBoundary extends Component<ZoneErrorBoundaryProps, ZoneErrorBoundaryState> {
  override state: ZoneErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ZoneErrorBoundaryState {
    return { error };
  }

  override componentDidUpdate(prevProps: ZoneErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[AI-Stro ZoneErrorBoundary:${this.props.zoneName}] 구역 렌더 예외:`, error, info.componentStack);
  }

  private readonly handleReset = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) {
      return this.props.children;
    }

    return (
      <section
        className="panel"
        role="alert"
        aria-live="assertive"
        data-testid="zone-error-boundary"
        data-zone={this.props.zoneName}
      >
        <div className="panel-head">
          <strong>{this.props.zoneName} 표시 중 오류가 발생했습니다</strong>
        </div>
        <div className="panel-body">
          <div className="alert alert-err">
            <span>{summarizeZoneError(error)}</span>
          </div>
          <p className="small muted">다른 구역과 긴급 정지(E-STOP)는 정상 유지됩니다.</p>
          <div className="row">
            <button type="button" className="btn btn-primary btn-sm" onClick={this.handleReset}>
              구역 다시 시도
            </button>
          </div>
        </div>
      </section>
    );
  }
}
