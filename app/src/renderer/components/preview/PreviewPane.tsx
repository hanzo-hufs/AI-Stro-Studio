/**
 * 라이브러리 칸(오른쪽 분할). 종류에 따라 두 갈래로 보인다.
 * - web·pdf·video·audio·text(TASK-162, DEC-232·DEC-233): 메인 프로세스의 Electron 내장 Chromium `WebContentsView`를 이 칸의 호스트 영역에 도킹한다.
 *   `preview:show-view`로 붙이고, `ResizeObserver`·창 크기 변화로 `preview:set-bounds`를 맞추며, 떠나는 모든 경로(언마운트·목록 전환·뷰어 전환·닫기)에서 `preview:close-view`를 부른다.
 * - image·markdown·model3d: 기존처럼 `preview:read`(허용 경로만, 메인이 판정) → C-06 레지스트리 뷰어 mount/dispose.
 * 크기 상한(PREVIEW_MAX_BYTES)을 넘거나 일치 뷰어가 없으면 "외부에서 열기"만 제안한다. 데모(`ipc === null`)에서는 도킹을 시도하지 않고 안내만 보인다.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AiStroIpcBridge, PreviewEntry } from '../../../../contracts/ipc-channels';
import type { PreviewPayload, PreviewSource } from '../../../../contracts/preview-viewer';
import { DEMO_PREVIEW_BYTES } from '../../data/demo';
import { errorText } from '../../data/bridge';
import { sanitizeDisplayText } from '../../logic/readable';
import { previewReadErrorText, previewReadFailureText, sourceLabel } from '../../logic/preview-links';
import type { ThemeName } from '../../logic/tokens';
import { createViewDock, toPreviewBounds, toViewTarget, type DockState, type ViewDockController } from '../../preview/native-view';
import { exceedsMaxBytes, isNativeWebViewKind, previewKindLabel, sourceKind } from '../../preview/registry';
import type { DispatchRole } from '../../logic/dispatch';
import { splitPath } from '../../logic/library';
import type { AiKey } from '../../logic/wizard';
import '../../styles/preview.css';
import { LibraryList } from './LibraryList';
import { createBuiltinRegistry, officePayload, withExtHint } from './viewers';

interface Props {
  readonly entries: readonly PreviewEntry[];
  readonly newPreviewPaths: ReadonlySet<string>;
  readonly selected: PreviewSource;
  readonly ipc: AiStroIpcBridge | null;
  readonly theme: ThemeName;
  /** true면 목록 화면을 보인다(라이브러리를 막 연 상태). 항목을 고르면(onSelect) 미리보기로 들어간다. */
  readonly listMode?: boolean;
  readonly roles?: readonly DispatchRole[];
  /** 지시서 번호 → 담당 AI(부서 분류용). */
  readonly taskAi?: Readonly<Record<string, AiKey>>;
  readonly onShowList?: () => void;
  readonly onSelect: (source: PreviewSource) => void;
  readonly onReadFailure?: (source: PreviewSource, message: string) => void;
  readonly onClose: () => void;
  /** TASK-167(TASK-162 §6①): 모달이 열려 있는 동안 true — 네이티브 WebContentsView를 닫아 모달 위를 가리지 않게 한다. false로 돌아오면 다시 표시한다. */
  readonly suspended?: boolean;
}

const NO_ROLES: readonly DispatchRole[] = [];
const NO_TASK_AI: Readonly<Record<string, AiKey>> = {};

/** `.xlsx`/`.docx`는 `preview:parse-office`로 읽는다(C-02 3.3.0). */
function isOfficePath(path: string): boolean {
  return /\.(xlsx|docx)$/i.test(path);
}

function officeParseErrorText(reason: 'not-allowed' | 'not-found' | 'too-large' | 'unsupported' | 'parse-failed'): string {
  if (reason === 'parse-failed') return '문서 내용을 읽지 못했습니다(손상됐거나 암호가 걸린 파일일 수 있습니다).';
  return previewReadErrorText(reason);
}

/** TASK-194-R1(DEC-275): 표시 헬퍼 2종은 `logic/preview-links.ts`로 이동했고, 기존 import 호환을 위해 여기서 다시 내보낸다. */
export { sourceLabel, previewReadErrorText } from '../../logic/preview-links';

/** 라이브러리 칸: 목록 화면 ↔ 미리보기 화면. 읽기·mount·도킹 훅은 미리보기 화면에서만 돌도록 안쪽 컴포넌트로 나눴다(목록으로 바꾸면 언마운트되어 도킹이 닫힌다). */
export function PreviewPane({ listMode = false, roles = NO_ROLES, taskAi = NO_TASK_AI, onShowList, ...rest }: Props) {
  if (listMode) {
    return (
      <aside className="preview-pane" aria-label="라이브러리">
        <div className="preview-bar">
          <strong className="grow">라이브러리</strong>
          <button type="button" className="btn btn-ghost btn-sm" onClick={rest.onClose} aria-label="라이브러리 닫기">
            ✕
          </button>
        </div>
        <LibraryList entries={rest.entries} newPreviewPaths={rest.newPreviewPaths} roles={roles} taskAi={taskAi} onOpen={rest.onSelect} />
      </aside>
    );
  }
  return <PreviewViewer selected={rest.selected} ipc={rest.ipc} theme={rest.theme} suspended={rest.suspended === true} onShowList={onShowList} onReadFailure={rest.onReadFailure} onClose={rest.onClose} />;
}

function PreviewViewer({ selected, ipc, theme, onShowList, onReadFailure, onClose, suspended = false }: Pick<Props, 'selected' | 'ipc' | 'theme' | 'onShowList' | 'onReadFailure' | 'onClose' | 'suspended'>) {
  const registry = useMemo(() => createBuiltinRegistry(), []);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<ViewDockController | null>(null);
  // 도킹 effect를 다시 만들지 않고도 항상 최신 콜백을 부르기 위한 참조.
  const failureRef = useRef(onReadFailure);
  failureRef.current = onReadFailure;
  // 바이트는 어느 원천의 것인지와 함께 보관한다: 선택이 바뀐 첫 렌더에서 이전 파일 바이트로 새 뷰어가 mount되지 않도록.
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly payload: PreviewPayload } | null>(null);
  const [error, setError] = useState<{ readonly key: string; readonly text: string } | null>(null);
  const [dock, setDock] = useState<{ readonly key: string; readonly state: DockState } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [docHidden, setDocHidden] = useState<boolean>(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      setDocHidden(document.visibilityState === 'hidden');
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
  const effectiveSuspended = suspended || docHidden;
  const viewer = registry.resolve(selected);
  const key = sourceLabel(selected);
  const kind = sourceKind(selected);
  const native = isNativeWebViewKind(kind);
  const nativeTooLarge = native && exceedsMaxBytes(selected);
  /** 실제로 Chromium 뷰를 붙이는 경우: 도킹 종류 + 앱 IPC 연결 + 크기 상한 이내. */
  const dockActive = native && ipc !== null && !nativeTooLarge;
  const payload = loaded !== null && loaded.key === key ? loaded.payload : null;
  const dockState = dock !== null && dock.key === key ? dock.state : null;
  const errorText_ = nativeTooLarge
    ? previewReadErrorText('too-large')
    : dockState?.phase === 'failed'
      ? previewReadErrorText(dockState.reason ?? 'load-failed')
      : error !== null && error.key === key
        ? error.text
        : null;

  // 원천 읽기(렌더러 내장 뷰어 종류만). 도킹 종류는 메인이 직접 파일·URL을 연다.
  useEffect(() => {
    let alive = true;
    const k = sourceLabel(selected);
    const ok = (p: PreviewPayload) => setLoaded({ key: k, payload: p });
    const fail = (text: string) => {
      const safeText = sanitizeDisplayText(text, 300);
      setError({ key: k, text: safeText });
      onReadFailure?.(selected, safeText);
    };
    setActionError(null);
    if (isNativeWebViewKind(sourceKind(selected))) return;
    if (selected.type === 'localhost') {
      ok({ type: 'localhostUrl', url: selected.url });
      return;
    }
    if (exceedsMaxBytes(selected)) {
      fail(previewReadErrorText('too-large'));
      return;
    }
    if (ipc === null) {
      const demo = DEMO_PREVIEW_BYTES[selected.path];
      if (demo) ok(withExtHint({ type: 'bytes', data: demo.data, mime: demo.mime }, selected.path));
      else fail('데모 데이터에 없는 파일입니다.');
      return;
    }
    const path = selected.path;
    // v1.6.0(TASK-286): .xlsx/.docx는 바이트 대신 메인 프로세스가 파싱한 구조화 결과(시트·블록)를 받는다.
    if (isOfficePath(path)) {
      ipc
        .invoke('preview:parse-office', { path })
        .then((r) => {
          if (!alive) return;
          if (r.ok) ok(officePayload(r));
          else fail(officeParseErrorText(r.reason));
        })
        .catch((e: unknown) => alive && fail(`읽기 실패: ${sanitizeDisplayText(errorText(e), 300)}`));
      return () => {
        alive = false;
      };
    }
    ipc
      .invoke('preview:read', { path })
      .then((r) => {
        if (!alive) return;
        if (r.ok) ok(withExtHint({ type: 'bytes', data: r.data, mime: r.mime }, path));
        else fail(previewReadErrorText(r.reason));
      })
      .catch((e: unknown) => alive && fail(`읽기 실패: ${sanitizeDisplayText(errorText(e), 300)}`));
    return () => {
      alive = false;
    };
  }, [ipc, onReadFailure, selected]);

  // 모달이 열리거나 창이 숨겨져 중단된 동안에는 이전 'shown' 상태를 보여 주지 않는다(해제되면 다시 show-view).
  useEffect(() => {
    if (effectiveSuspended) setDock(null);
  }, [effectiveSuspended]);

  // 크기 상한을 넘는 도킹 종류는 메인에 요청하지 않고 곧바로 실패를 알린다.
  useEffect(() => {
    if (nativeTooLarge) failureRef.current?.(selected, previewReadErrorText('too-large'));
  }, [nativeTooLarge, selected]);

  // 렌더러 내장 뷰어 mount / dispose(도킹 종류는 이 경로를 쓰지 않는다)
  useEffect(() => {
    const host = hostRef.current;
    if (native || !host || !payload || !viewer) return;
    const handle = viewer.mount(host, payload, { theme });
    return () => handle.dispose();
  }, [native, viewer, payload, theme]);

  // Chromium WebContentsView 도킹: show-view → (ResizeObserver·창 크기) set-bounds → 떠날 때 close-view
  // TASK-167(TASK-162 §6①): 모달이 열려 있거나 창이 숨겨졌으면(effectiveSuspended) 도킹하지 않는다 — 이전 뷰는 cleanup의 dispose(close-view)로 내린다.
  // false로 돌아오면 이 effect가 다시 돌아 새 컨트롤러가 호스트 영역에 뷰를 다시 붙인다.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!dockActive || ipc === null || host === null || effectiveSuspended) return;
    const k = sourceLabel(selected);
    const controller = createViewDock({
      ipc,
      target: toViewTarget(selected),
      onState: (state) => {
        setDock({ key: k, state });
        if (state.phase === 'failed') failureRef.current?.(selected, previewReadErrorText(state.reason ?? 'load-failed'));
      },
    });
    dockRef.current = controller;
    let collapsedBySize = false;
    const measure = () => {
      const rect = host.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        collapsedBySize = true;
        void controller.close();
        return;
      }
      const nextBounds = toPreviewBounds(rect);
      if (collapsedBySize) {
        collapsedBySize = false;
        void controller.update(nextBounds);
        void controller.reload();
        return;
      }
      void controller.update(nextBounds);
    };
    const sync = () => controller.scheduleSync(measure);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    observer?.observe(host);
    window.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('resize', sync);
      observer?.disconnect();
      if (dockRef.current === controller) dockRef.current = null;
      void controller.dispose(); // 언마운트·목록 전환·다른 뷰어로 전환 모두 여기서 preview:close-view를 보낸다.
    };
  }, [dockActive, ipc, selected, effectiveSuspended]);

  const openExternal = () => {
    if (ipc && selected.type === 'file') void ipc.invoke('preview:open-external', { path: selected.path }).catch((e: unknown) => setActionError(`외부 열기 실패: ${errorText(e)}`));
  };

  const closePane = () => {
    void dockRef.current?.close(); // 닫기를 누르는 즉시 뷰부터 내려 겹침이 남지 않게 한다(이어지는 언마운트의 close는 중복 호출 없이 무시된다).
    onClose();
  };

  return (
    <aside className="preview-pane" aria-label="라이브러리">
      <div className="preview-bar">
        {onShowList && (
          <button type="button" className="btn btn-sm" onClick={onShowList} aria-label="목록으로 돌아가기">
            ← 목록
          </button>
        )}
        <span className="pill tone-accent preview-kind" data-kind={kind}>
          {previewKindLabel(kind)}
        </span>
        <strong className="grow library-current" title={key}>
          {splitPath(selected).fileName}
        </strong>
        {native && (
          <button type="button" className="btn btn-sm" disabled={!dockActive} onClick={() => void dockRef.current?.reload()} aria-label="새로고침" title={ipc === null ? '데모 모드에서는 사용할 수 없습니다' : '현재 대상을 다시 불러옵니다'}>
            ↻ 새로고침
          </button>
        )}
        <button type="button" className="btn btn-sm" disabled={ipc === null || selected.type !== 'file'} onClick={openExternal} title={ipc === null ? '데모 모드에서는 사용할 수 없습니다' : undefined}>
          외부에서 열기
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={closePane} aria-label="라이브러리 닫기">
          ✕
        </button>
      </div>
      {actionError !== null && (
        <div className="alert alert-err" role="alert">
          <span className="alert-badge">오류</span>
          <span className="grow">{actionError}</span>
          <button type="button" className="link-btn" onClick={() => setActionError(null)}>
            닫기
          </button>
        </div>
      )}
      <div className="preview-host">
        {native ? (
          <>
            <div ref={hostRef} className="preview-native-host" data-native-host={kind} />
            {ipc === null ? (
              <div className="slot preview-native-overlay" data-demo-slot={kind}>
                <strong>데모 모드에서는 내장 Chromium 뷰를 붙이지 않습니다.</strong>
                <span className="muted">앱에서 열면 {previewKindLabel(kind)} 파일이 이 영역에 바로 표시됩니다.</span>
              </div>
            ) : effectiveSuspended ? (
              <div className="slot preview-native-overlay" role="status">
                <strong>모달이 열려 있는 동안 미리보기를 잠시 멈췄습니다.</strong>
                <span className="muted">모달을 닫으면 미리보기가 다시 표시됩니다.</span>
              </div>
            ) : errorText_ !== null ? (
              <div className="slot preview-native-overlay" role="alert">
                <strong>{errorText_}</strong>
                <span className="muted">"외부에서 열기"로 기본 앱에서 확인할 수 있습니다.</span>
              </div>
            ) : dockState === null || dockState.phase === 'showing' ? (
              <div className="preview-native-loading muted">불러오는 중…</div>
            ) : null}
          </>
        ) : (
          <>
            {errorText_ !== null ? (
              <div className="slot">
                <strong>{errorText_}</strong>
                <span className="muted">"외부에서 열기"로 기본 앱에서 확인할 수 있습니다.</span>
              </div>
            ) : viewer === null ? (
              <div className="slot">이 산출물에 맞는 뷰어가 없습니다.</div>
            ) : payload === null ? (
              <div className="slot muted">불러오는 중…</div>
            ) : null}
            <div ref={hostRef} key={`${key}-${viewer?.id ?? 'none'}`} className={errorText_ !== null || viewer === null || payload === null ? 'hidden' : 'viewer'} />
          </>
        )}
      </div>
    </aside>
  );
}
