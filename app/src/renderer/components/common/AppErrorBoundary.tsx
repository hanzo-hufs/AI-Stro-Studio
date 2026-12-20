import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface AppErrorBoundaryProps {
  readonly children: ReactNode;
}

interface AppErrorBoundaryState {
  readonly error: Error | null;
}

const MASK = '[마스킹됨]';
// TASK-380 (`SEC-08`): 렌더러 전용 순수 정규식(node: import 없음)으로 오류 문구의 비밀/이메일을 절단 전에 가린다.
const ERROR_URL_USERINFO = /(\b[a-z][a-z\d+.-]{0,31}:\/\/)[^\s:/?#@"'<>]{1,512}(?::[^\s/?#@"'<>]{1,2048})?(@(?=[a-z\d[]))/gi;
const ERROR_BEARER = /\b(Bearer|Basic|Bot|Token)(\s+)[A-Za-z0-9._~+/-:]+=*/gi;
const ERROR_SECRET = /(?<![A-Za-z0-9_-])(?:sk-[A-Za-z0-9_-]{8,}|xai-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-]))/g;
const ERROR_EMAIL = /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}\b/gi;

function summarizeError(error: Error): string {
  const raw = (error.message || error.name || '알 수 없는 오류').trim();
  const masked = raw
    .replace(ERROR_BEARER, (_m, scheme: string, sep: string) => `${scheme}${sep}${MASK}`)
    .replace(ERROR_URL_USERINFO, (_m, scheme: string, at: string) => `${scheme}${MASK}${at}`)
    .replace(ERROR_SECRET, MASK)
    .replace(ERROR_EMAIL, MASK);
  return masked.length > 240 ? `${masked.slice(0, 240)}…` : masked;
}

/**
 * TASK-356 · REQ-1 (`DEC-502` ④): 최상위 React ErrorBoundary.
 * 미처리 렌더 예외 시 검은 화면 대신 기존 `base.css` 클래스를 활용한 복구 카드를 표시한다.
 * `DEC-33`: JSX 인라인 스타일 속성 0건.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  override state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[AI-Stro AppErrorBoundary] 미처리 렌더 예외:', error, info.componentStack);
  }

  private readonly handleReload = (): void => {
    window.location.reload();
  };

  private readonly handleReset = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) {
      return this.props.children;
    }

    return (
      <div className="app-shell">
        <div className="fullscreen">
          <section className="panel" role="alert" aria-live="assertive">
            <div className="panel-head">
              <strong>화면을 표시하는 중 예기치 않은 오류가 발생했습니다</strong>
            </div>
            <div className="panel-body">
              <div className="alert alert-err">
                <span>{summarizeError(error)}</span>
              </div>
              <div className="row">
                <button type="button" className="btn btn-primary" onClick={this.handleReload}>
                  화면 다시 불러오기
                </button>
                <button type="button" className="btn" onClick={this.handleReset}>
                  재시도
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    );
  }
}
