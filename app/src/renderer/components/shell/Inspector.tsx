/** Zone 4 · 오른쪽 인스펙터: 새 지시서 배정 컨펌(DEC-41) · 세션 대기열 요약 · 계약 감시 · 승인함 요약 · 산출물 목록. */

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { BotConditionTier, GateOpenedPayload, McpRoleRuntimeStatus, ModelSwitchStatePayload, PersonalPlansConfig, PreviewEntry, QueueItem } from '../../../../contracts/ipc-channels';
import type { PreviewSource } from '../../../../contracts/preview-viewer';
import type { ContractWatch, DispatchConfirmInput, DispatchConfirmResult, IssuedTask, StudioSession } from '../../data/useStudio';
import { CLI_LABEL } from '../../data/bridge';
import type { DispatchRole } from '../../logic/dispatch';
import { GATE_LABELS } from '../../logic/policy';
import type { QuotaSnapshots } from '../../logic/quota';
import { needsSwitchApproval } from '../../logic/readable';
import { cliToAi, aiToCli } from '../../logic/wizard';
import { formatReportQueueClock, reportQueueHeading, reportQueueItems, reportQueueSummary } from '../../logic/review-queue';
import { formatMcpSkipReason } from '../../logic/mcp-org-intro';
import { sourceLabel } from '../../logic/preview-links';
import { DispatchConfirmCard } from './DispatchConfirmCard';
import { useStableHandlers } from '../../data/useStudio';
import {
  deserializeInspectorCollapsed,
  INSPECTOR_COLLAPSED_STORAGE_KEY,
  serializeInspectorCollapsed,
  splitSessionQueue,
  toggleInspectorSection,
  type InspectorSectionId,
} from '../../logic/inspector-sections';
import {
  addIdeaMemo,
  computeIdeaMemoHeight,
  deleteIdeaMemo,
  editIdeaMemo,
  evaluateIdeaMemoHeadTarget,
  IDEA_MEMO_MAX_TEXT,
  IDEA_MEMO_STORAGE_KEY,
  ideaMemoMaxHeight,
  ideaMemoSummary,
  loadIdeaMemoStore,
  markIdeaMemoSent,
  memosForProject,
  nextIdeaMemoUserHeight,
  performIdeaMemoSend,
  serializeIdeaMemoStore,
  toggleIdeaMemo,
  updateProjectMemos,
  type IdeaMemo,
  type IdeaMemoHeadTargetState,
  type IdeaMemoStore,
} from '../../logic/idea-memo';
import { createImeGuard } from '../../logic/ime';
import { INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY, loadPanelCollapsed, savePanelCollapsed } from '../../logic/panel-collapse';
import { IconBoard, IconMonitor, IconSession } from '../common/Icons';

/** SSR(브라우저 없음)에서는 useLayoutEffect 경고를 피하려고 useEffect로 폴백한다. */
const useMeasureLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface DispatchContext {
  readonly issued: readonly IssuedTask[];
  readonly roles: readonly DispatchRole[];
  readonly plans: PersonalPlansConfig;
  readonly conditions: Readonly<Record<CliId, BotConditionTier>>;
  readonly allowAutoHighCost: boolean;
  readonly quota: QuotaSnapshots | null;
  readonly onConfirm: (input: DispatchConfirmInput) => Promise<DispatchConfirmResult>;
  readonly onDismiss: (taskId: string) => void;
  /** taskId → 지시서 한 줄 요약(DEC-230). 봇 인스펙터가 "TASK-NNN · 요약 처리 중"을 만들 때 쓴다. */
  readonly taskTitles?: Readonly<Record<string, string>>;
  /** 미로그인 상태에서 [로그인] 바로가기 콜백(선택). */
  readonly onLoginCli?: (cli: CliId) => void;
  /** 담당 부서 없음 상태에서 [조직도에서 부서 추가] 바로가기 콜백(선택). */
  readonly onAddDepartment?: (ai: IssuedTask['ai']) => void;
}

interface Props {
  /** 맨 위에 보여 줄 부서 신설 제안 카드(DEC-45). */
  readonly proposalSlot?: ReactNode;
  readonly session: StudioSession | null;
  readonly queue: readonly QueueItem[];
  readonly queueCap: number;
  readonly contracts: readonly ContractWatch[];
  readonly gates: readonly GateOpenedPayload[];
  readonly switches: readonly ModelSwitchStatePayload[];
  readonly previews: readonly PreviewEntry[];
  readonly newPreviewPaths: ReadonlySet<string>;
  readonly dispatch: DispatchContext;
  /** taskId → 지시서 한 줄 요약(DEC-230). 대기열 항목에 `title`이 없을 때의 보충. */
  readonly taskTitles?: Readonly<Record<string, string>>;
  readonly onApprovals: () => void;
  readonly onPreview: (source: PreviewSource) => void;
  readonly onOpenOffice?: () => void;
  /** 아이디어 메모를 프로젝트별로 분리 보관하기 위한 범위 키(프로젝트 ID). 없으면 'default'. */
  readonly memoScope?: string;
  /** TASK-203(DEC-272): 40px 아이콘 스트립으로 접힘. 생략하면 내부 상태(localStorage)로 동작한다. */
  readonly collapsed?: boolean;
  /** TASK-203: 접기/펼치기 토글. 생략하면 내부 상태를 토글한다. */
  readonly onToggleCollapsed?: () => void;
  /**
   * TASK-226(DEC-336 · REQ-4): `Head에게 보내기` 버튼이 부를 콜백 — 활성 Head 세션(대행 중이면 대행 Head)에 메모 본문을
   * 사용자 메시지로 보낸다(기존 sendChat 재사용). true면 전달 접수, false면 거부(메모는 지우지 않고 실패 안내).
   */
  readonly onSendMemoToHead?: (text: string) => boolean;
  /** TASK-226(REQ-5): 활성 Head 세션의 상태 — 보낼 수 없으면 버튼을 끄고 이유를 한 줄로 보인다. 생략하면 보낼 수 없는 상태로 본다. */
  readonly headTarget?: IdeaMemoHeadTargetState;
  /**
   * TASK-243(REQ-1·REQ-3): 보고서 장부(`data/reportLedger`) — Head 세션 선택 시 `보고수신` 상태 작업을 `보고서 대기열`로 보여 준다.
   * 생략하면 빈 장부(보고서 대기열 0건).
   */
  readonly reportLedger?: Readonly<Record<string, import('../../logic/report-ledger').LedgerTask>>;
  /** TASK-396(DEC-519): 선택된 부서의 실제 MCP 연결·건너뜀 실시간 상태. */
  readonly mcpRoleStatus?: McpRoleRuntimeStatus;
  /** UX-G04: 개발자 모드 ON일 때만 내부 코드(계약서 감시·G-19·G-07 등)를 노출한다. */
  readonly developerMode?: boolean;
}

const MemoInspector = memo(function InspectorView({ session, queue, queueCap, contracts, gates, switches, previews, newPreviewPaths, dispatch, taskTitles, onApprovals, onPreview, proposalSlot, memoScope = 'default', collapsed: collapsedProp, onToggleCollapsed, onSendMemoToHead, headTarget, reportLedger, mcpRoleStatus, developerMode = false }: Props) {
  // TASK-203(DEC-272): 우측 인스펙터 40px 아이콘 스트립 접기/펼치기. 제어 prop이 있으면 Studio 상태를 쓰고, 없으면 내부 상태(localStorage)를 쓴다.
  const [selfCollapsed, setSelfCollapsed] = useState<boolean>(() => loadPanelCollapsed(undefined, INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY));
  const panelCollapsed = collapsedProp ?? selfCollapsed;
  useEffect(() => {
    if (collapsedProp !== undefined) return;
    savePanelCollapsed(undefined, INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY, selfCollapsed);
  }, [selfCollapsed, collapsedProp]);
  const toggleCollapsed = () => {
    if (onToggleCollapsed) onToggleCollapsed();
    else setSelfCollapsed((v) => !v);
  };
  // 접힌 스트립에서 메모·계약서 아이콘을 누르면 인스펙터를 펼친다(제어 prop이면 부모 토글).
  const expandPanel = () => {
    if (collapsedProp !== undefined) onToggleCollapsed?.();
    else setSelfCollapsed(false);
  };
  const titleOf = (q: QueueItem): string | undefined => {
    const title = q.title ?? taskTitles?.[q.taskId];
    return title === undefined || title.trim() === '' ? undefined : title;
  };
  const ai = session ? cliToAi(session.role.cli) : null;
  const aiItems = ai ? queue.filter((q) => q.ai === ai).sort((a, b) => a.position - b.position) : [];
  const { active: activeQueue, waiting: myQueue } = splitSessionQueue(aiItems);
  // TASK-243(DEC-360 계열 · Q-256:1): Head 세션은 작업을 받는 쪽이 아니라 보고서를 검수하는 쪽이므로
  // `세션 대기열` 자리에 `보고서 대기열`(STATUS `보고수신` = 검수 대기 보고서)을 보여 준다.
  // 대행 중에도 Head 슬롯의 rank는 그대로 'Head'다(TASK-239). Body 세션은 기존 세션 대기열 그대로.
  const isHeadSession = session?.role.rank === 'Head';
  const reportQueue = useMemo(() => reportQueueItems(reportLedger ?? {}, taskTitles), [reportLedger, taskTitles]);
  const [activeCollapsed, setActiveCollapsed] = useState(false);
  const pending = switches.filter(needsSwitchApproval);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const issuedIds = new Set(dispatch.issued.map((t) => t.taskId));
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return deserializeInspectorCollapsed(window.localStorage.getItem(INSPECTOR_COLLAPSED_STORAGE_KEY));
    } catch {
      return deserializeInspectorCollapsed(null);
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(INSPECTOR_COLLAPSED_STORAGE_KEY, serializeInspectorCollapsed(collapsed));
    } catch {
      // 접힘 상태 저장이 막혀도 기본 펼침 동작은 유지한다.
    }
  }, [collapsed]);

  const toggleSection = (id: InspectorSectionId) => setCollapsed((current) => toggleInspectorSection(current, id));
  const isCollapsed = (id: InspectorSectionId) => collapsed[id] === true;

  // TASK-155(DEC-227 · Q-124:2) · TASK-226(DEC-336): 아이디어 메모 — window.localStorage에만 저장(IPC/파일/Git 무관).
  // `Head에게 보내기`를 누른 메모만 부모가 넘긴 onSendMemoToHead(기존 sendChat)로 전달한다(자동 전송 없음).
  const [memoStore, setMemoStore] = useState<IdeaMemoStore>(() => {
    try {
      return loadIdeaMemoStore(window.localStorage.getItem(IDEA_MEMO_STORAGE_KEY));
    } catch {
      return {};
    }
  });
  const [memoDraft, setMemoDraft] = useState('');
  const [memoGuard] = useState(() => createImeGuard());
  const [editMemoGuard] = useState(() => createImeGuard());
  const [editingMemoId, setEditingMemoId] = useState<string | null>(null);
  const [editingMemoDraft, setEditingMemoDraft] = useState('');
  const memos = useMemo(() => memosForProject(memoStore, memoScope), [memoStore, memoScope]);
  // TASK-226(REQ-1·REQ-2·REQ-4·REQ-5): 자동 확장 입력칸 · Head에게 보내기 상태.
  // 높이는 CSS 변수 `--idea-memo-height` 하나로 관리한다(JSX 인라인 style 없음 · ContextMenu와 같은 방식).
  const memoInputRef = useRef<HTMLTextAreaElement | null>(null);
  const memoUserHeightRef = useRef<number | null>(null);
  const memoAppliedHeightRef = useRef<number | null>(null);
  const memoLastSentRef = useRef<Map<string, number>>(new Map());
  const [memoSendNotice, setMemoSendNotice] = useState<{ readonly id: string; readonly ok: boolean; readonly text: string } | null>(null);
  const headAvailability = useMemo(
    () => evaluateIdeaMemoHeadTarget(headTarget ?? { hasHead: false, started: false, exited: false, startError: null }),
    [headTarget],
  );
  const applyMemoHeight = () => {
    const el = memoInputRef.current;
    if (!el) return;
    const viewport = typeof window === 'undefined' ? 0 : window.innerHeight;
    const border = el.offsetHeight - el.clientHeight;
    const contentHeight = el.scrollHeight + (Number.isFinite(border) && border > 0 ? border : 0);
    const next = computeIdeaMemoHeight({ contentHeight, userHeight: memoUserHeightRef.current, maxHeight: ideaMemoMaxHeight(viewport) });
    if (memoAppliedHeightRef.current === next && Math.abs(el.offsetHeight - next) <= 1) return;
    memoAppliedHeightRef.current = next;
    el.style.setProperty('--idea-memo-height', `${next}px`);
  };
  // TASK-731(GM05): 글이 바뀌거나 입력칸이 다시 나타날 때만 높이를 잰다(패널·메모 접힘은 입력칸을 새로 만든다).
  useMeasureLayoutEffect(() => {
    applyMemoHeight();
  }, [memoDraft, editingMemoId, editingMemoDraft, memoScope, panelCollapsed, collapsed.memo]);
  useEffect(() => {
    const el = memoInputRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      // 우리가 적용한 높이(--idea-memo-height)와 다르게 바뀌었으면 사용자가 모서리를 끌어 정한 높이다.
      // UA가 모서리 드래그로 넣은 인라인 height를 걷어내고 CSS 변수 하나로 다시 적용한다.
      const observed = el.offsetHeight;
      const nextUser = nextIdeaMemoUserHeight(observed, memoAppliedHeightRef.current, memoUserHeightRef.current);
      if (nextUser === memoUserHeightRef.current) return;
      memoUserHeightRef.current = nextUser;
      el.style.removeProperty('height');
      applyMemoHeight();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(IDEA_MEMO_STORAGE_KEY, serializeIdeaMemoStore(memoStore));
    } catch {
      // 저장소가 막혀도 화면의 현재 메모 목록은 유지한다.
    }
  }, [memoStore]);

  const commitMemos = (updater: (current: readonly IdeaMemo[]) => readonly IdeaMemo[]) => {
    setMemoStore((store) => {
      const current = memosForProject(store, memoScope);
      const next = updater(current);
      if (next === current) return store;
      return updateProjectMemos(store, memoScope, next);
    });
  };
  const cancelMemoEdit = () => {
    setEditingMemoId(null);
    setEditingMemoDraft('');
  };
  const saveMemoEdit = () => {
    if (editingMemoId === null) return;
    if (editingMemoDraft.trim() === '') return;
    commitMemos((current) => editIdeaMemo(current, editingMemoId, editingMemoDraft));
    cancelMemoEdit();
  };
  const startMemoEdit = (memo: IdeaMemo) => {
    setEditingMemoId((current) => {
      if (current !== memo.id) setEditingMemoDraft(memo.text);
      return memo.id;
    });
  };
  const addMemo = () => {
    const trimmed = memoDraft.trim();
    if (trimmed === '') return;
    commitMemos((current) => addIdeaMemo(current, trimmed, Date.now()));
    setMemoDraft('');
  };
  useEffect(() => {
    setEditingMemoId(null);
    setEditingMemoDraft('');
  }, [memoScope]);
  useEffect(() => {
    if (editingMemoId === null) return;
    if (memos.some((memo) => memo.id === editingMemoId)) return;
    setEditingMemoId(null);
    setEditingMemoDraft('');
  }, [memos, editingMemoId]);
  const sendMemoToHead = (memo: IdeaMemo) => {
    const now = Date.now();
    const target: IdeaMemoHeadTargetState = headTarget ?? { hasHead: false, started: false, exited: false, startError: null };
    const storedSentAt = memo.sentAt !== undefined ? Date.parse(memo.sentAt) : Number.NaN;
    const refSentAt = memoLastSentRef.current.get(memo.id) ?? Number.NaN;
    const lastSentAt = Number.isFinite(Math.max(storedSentAt, refSentAt)) ? Math.max(storedSentAt, refSentAt) : null;
    const outcome = performIdeaMemoSend({
      text: memo.text,
      target,
      lastSentAt,
      now,
      send: (message) => (onSendMemoToHead ? onSendMemoToHead(message) : false),
    });
    if (outcome.status === 'sent') {
      memoLastSentRef.current.set(memo.id, outcome.sentAt);
      commitMemos((current) => markIdeaMemoSent(current, memo.id, outcome.sentAt));
    }
    // REQ-5: 보내기가 거부(rejected)되면 메모를 지우지 않고 실패를 알린다.
    setMemoSendNotice({ id: memo.id, ok: outcome.status === 'sent', text: outcome.notice });
  };
  const head = (id: InspectorSectionId, label: ReactNode, trailing?: ReactNode) => (
    <button
      type="button"
      className="ins-head inspector-section-head"
      aria-expanded={!isCollapsed(id)}
      aria-controls={`inspector-section-${id}`}
      onClick={() => toggleSection(id)}
    >
      <span>{label}</span>
      <span className="inspector-head-trailing">{trailing}{isCollapsed(id) ? ' ▸' : ' ▾'}</span>
    </button>
  );
  const contractWarnings = contracts.filter((contract) => !contract.ok).length;

  const card = (task: IssuedTask, onDismiss?: () => void) => (
    <DispatchConfirmCard
      task={task}
      roles={dispatch.roles}
      plans={dispatch.plans}
      conditions={dispatch.conditions}
      allowAutoHighCost={dispatch.allowAutoHighCost}
      quota={dispatch.quota}
      onConfirm={async (input) => {
        const res = await dispatch.onConfirm(input);
        if (res.ok) setOpenTask(null);
        return res;
      }}
      onDismiss={onDismiss}
      onLoginCli={dispatch.onLoginCli}
      onAddDepartment={dispatch.onAddDepartment}
    />
  );

  // TASK-203(DEC-272): 접힌 인스펙터 — 40px 아이콘 스트립. 배정/승인 대기 숫자 배지 · 메모/계약서 아이콘.
  if (panelCollapsed) {
    const waitingCount = dispatch.issued.length + gates.length + pending.length;
    return (
      <aside className="inspector is-collapsed" aria-label="인스펙터 (접힘)">
        <div className="insp-strip" role="toolbar" aria-label="접힌 인스펙터 도구 모음" aria-orientation="vertical">
          <button type="button" className="insp-strip-btn insp-strip-expand" aria-label="인스펙터 펼치기" title="인스펙터 펼치기 (Ctrl+Shift+B)" onClick={toggleCollapsed}>
            ‹
          </button>
          <button
            type="button"
            className="insp-strip-btn"
            aria-label={`배정·승인 대기 ${waitingCount}건`}
            title={`배정·승인 대기 ${waitingCount}건`}
            onClick={onApprovals}
          >
            <IconBoard />
            {waitingCount > 0 && <span className="insp-strip-badge mono">{waitingCount}</span>}
          </button>
          <button
            type="button"
            className="insp-strip-btn"
            aria-label={`아이디어 메모 ${memos.length}건`}
            title={`아이디어 메모 ${memos.length}건`}
            onClick={expandPanel}
          >
            📝
            {memos.length > 0 && <span className="insp-strip-badge mono">{memos.length}</span>}
          </button>
          {developerMode && (
            <button
              type="button"
              className={`insp-strip-btn${contractWarnings > 0 ? ' has-warn' : ''}`}
              aria-label={`계약서 감시 경고 ${contractWarnings}건`}
              title={`계약서 감시 경고 ${contractWarnings}건`}
              onClick={expandPanel}
            >
              <IconSession />
              {contractWarnings > 0 && <span className="insp-strip-badge tone-err mono">{contractWarnings}</span>}
            </button>
          )}
        </div>
      </aside>
    );
  }

  return (
    <aside className="inspector" aria-label="인스펙터">
      <div className="insp-topbar">
        {/* TASK-322(TASK-317 §4.4): 오피스 뷰 진입은 좌측 사이드바 버튼만 사용한다. 인스펙터 제목은 뷰와 무관하게 항상 표시한다. */}
        <strong>세션 관제 인스펙터</strong>
        <button type="button" className="insp-collapse-btn" aria-label="인스펙터 접기" title="인스펙터 접기 (Ctrl+Shift+B)" onClick={toggleCollapsed}>
          ›
        </button>
      </div>
      {proposalSlot}
      {mcpRoleStatus && (mcpRoleStatus.active.length > 0 || mcpRoleStatus.skipped.length > 0) && (
        <section className="card ins-list" aria-label="부서 MCP 연결 현황">
          <div className="ins-head">
            <span>부서 MCP 연결 현황{session ? ` · ${session.title}` : ''}</span>
            <span className="pill tone-done">{mcpRoleStatus.active.length}개 연결</span>
          </div>
          <div className="v18-mcp-role-badges">
            {mcpRoleStatus.active.map((serverId) => (
              <span key={`ins-on-${serverId}`} className="v18-mcp-role-badge v18-mcp-role-badge--active">
                {serverId}
              </span>
            ))}
            {mcpRoleStatus.skipped.map((entry) => (
              <span
                key={`ins-skip-${entry.serverId}`}
                className="v18-mcp-role-badge v18-mcp-role-badge--skipped"
                title={`${entry.serverId} — ${formatMcpSkipReason(entry.reason, entry.envKeys)}`}
              >
                {entry.serverId}: {formatMcpSkipReason(entry.reason, entry.envKeys)}
              </span>
            ))}
          </div>
        </section>
      )}
      <section id="inspector-section-dispatch">
          {head('dispatch', `새 지시서 배정 컨펌 (${dispatch.issued.length})`)}
        {!isCollapsed('dispatch') && (
          <div className="ins-list">
            {dispatch.issued.length === 0
              ? <div className="small muted">대기 중인 배정 컨펌 없음</div>
              : dispatch.issued.slice(0, 3).map((t) => (
                  <div key={t.taskId}>{card(t, () => dispatch.onDismiss(t.taskId))}</div>
                ))}
          </div>
        )}
      </section>

      <section id="inspector-section-memo">
        {head('memo', `아이디어 메모 (${memos.length})`)}
        {!isCollapsed('memo') && (
          <div className="ins-list idea-memo">
            <div className="idea-memo-form">
              {/* TASK-226(REQ-1·REQ-2·REQ-3): 여러 줄 textarea — 내용에 맞춰 자동 확장, 모서리로 세로 조절, Enter=추가·Shift+Enter=줄바꿈. */}
              <textarea
                ref={memoInputRef}
                rows={1}
                className="input textarea idea-memo-input"
                aria-label="새 아이디어 메모"
                placeholder="떠오른 아이디어를 적어 두세요 (Shift+Enter 줄바꿈)"
                maxLength={IDEA_MEMO_MAX_TEXT}
                value={memoDraft}
                onChange={(e) => setMemoDraft(e.target.value)}
                onCompositionStart={() => memoGuard.compositionStart()}
                onCompositionEnd={() => memoGuard.compositionEnd()}
                onBlur={() => memoGuard.compositionEnd()}
                onKeyDown={(e) => {
                  if (memoGuard.shouldSubmit({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) {
                    e.preventDefault();
                    addMemo();
                  }
                }}
              />
              <button type="button" className="btn btn-sm btn-accent idea-memo-add" disabled={memoDraft.trim() === ''} onClick={addMemo}>
                추가
              </button>
            </div>
            <div className="small muted idea-memo-note">메모는 이 PC에만 저장되며, Head에게 보내기를 누른 메모만 Head에게 전달됩니다. [수정] 버튼이나 우클릭으로 수정할 수 있습니다.</div>
            {!headAvailability.canSend && (
              <div className="small muted idea-memo-head-blocked" role="note">
                Head에게 보내기: {headAvailability.reason}
              </div>
            )}
            {memos.length === 0 && <div className="small muted">저장한 아이디어 메모가 없습니다.</div>}
            {memos.map((memo) => {
              const summary = ideaMemoSummary(memo.text);
              const notice = memoSendNotice !== null && memoSendNotice.id === memo.id ? memoSendNotice : null;
              const editing = editingMemoId === memo.id;
              return (
                <div
                  className={`idea-memo-item${memo.done ? ' done' : ''}${editing ? ' is-editing' : ''}`}
                  key={memo.id}
                  title="우클릭하여 메모 수정"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    startMemoEdit(memo);
                  }}
                >
                  {editing ? (
                    <div className="idea-memo-edit-form">
                      <textarea
                        className="input textarea idea-memo-edit-input"
                        maxLength={IDEA_MEMO_MAX_TEXT}
                        aria-label="아이디어 메모 수정"
                        autoFocus
                        rows={3}
                        value={editingMemoDraft}
                        onChange={(e) => setEditingMemoDraft(e.target.value)}
                        onCompositionStart={() => editMemoGuard.compositionStart()}
                        onCompositionEnd={() => editMemoGuard.compositionEnd()}
                        onBlur={() => editMemoGuard.compositionEnd()}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelMemoEdit();
                            return;
                          }
                          if (editMemoGuard.shouldSubmit({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) {
                            e.preventDefault();
                            saveMemoEdit();
                          }
                        }}
                      />
                      <div className="idea-memo-edit-actions">
                        <button
                          type="button"
                          className="btn btn-sm btn-accent idea-memo-edit-save"
                          disabled={editingMemoDraft.trim() === ''}
                          onClick={saveMemoEdit}
                        >
                          저장
                        </button>
                        <button type="button" className="link-btn idea-memo-edit-cancel" onClick={cancelMemoEdit}>
                          취소
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <label className="idea-memo-check">
                        <input
                          type="checkbox"
                          checked={memo.done}
                          aria-label={`${memo.text} 완료 처리`}
                          onChange={() => commitMemos((current) => toggleIdeaMemo(current, memo.id))}
                        />
                        <span className="idea-memo-text">{memo.text}</span>
                      </label>
                      <div className="idea-memo-actions">
                        {memo.sentAt !== undefined && (
                          <span className="pill tone-done idea-memo-sent" title={`Head에게 전달됨 · ${memo.sentAt}`}>
                            전달됨
                          </span>
                        )}
                        <button
                          type="button"
                          className="link-btn idea-memo-edit"
                          aria-label={`${summary} 수정`}
                          onClick={() => startMemoEdit(memo)}
                        >
                          수정
                        </button>
                        <button
                          type="button"
                          className="link-btn idea-memo-send"
                          disabled={!headAvailability.canSend}
                          title={headAvailability.canSend ? 'Head 세션에 이 메모를 보내 논의합니다' : headAvailability.reason}
                          aria-label={`${summary} Head에게 보내기`}
                          onClick={() => sendMemoToHead(memo)}
                        >
                          Head에게 보내기
                        </button>
                        <button
                          type="button"
                          className="link-btn idea-memo-delete"
                          aria-label={`${memo.text} 삭제`}
                          onClick={() => {
                            if (editingMemoId === memo.id) cancelMemoEdit();
                            commitMemos((current) => deleteIdeaMemo(current, memo.id));
                          }}
                        >
                          삭제
                        </button>
                      </div>
                      {notice !== null && (
                        <div className={`small idea-memo-notice ${notice.ok ? 'is-ok' : 'is-err'}`} role={notice.ok ? 'status' : 'alert'}>
                          {notice.text}
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section id="inspector-section-active">
        <button
          type="button"
          className="ins-head inspector-section-head"
          aria-expanded={!activeCollapsed}
          aria-controls="inspector-section-active"
          onClick={() => setActiveCollapsed((v) => !v)}
        >
          <span>{`${isHeadSession ? '현재 확인 중인 보고서' : '현재 진행 중'}${session ? ` · ${session.title}` : ''}`}</span>
          <span className="inspector-head-trailing">
            <span className={`pill ${activeQueue.length > 0 ? 'tone-run' : 'tone-muted'}`}>{activeQueue.length}건</span>
            {activeCollapsed ? ' ▸' : ' ▾'}
          </span>
        </button>
        {!activeCollapsed && <div className="ins-list">
          {activeQueue.length === 0 && <div className="small muted">{isHeadSession ? '확인 중인 보고서 없음' : '진행 중인 작업 없음'}</div>}
          {activeQueue.map((q) => (
            <div className="card" key={q.taskId}>
              <div className="ins-row">
                <strong>{q.taskId}</strong>
                <span className="pill tone-run">{q.status}</span>
              </div>
              {titleOf(q) && <div className="task-title-line" title={titleOf(q)}>{titleOf(q)}</div>}
              <div className="ins-row">
                <span className="small secondary">권장: {q.recommendedModel ?? '미지정'}</span>
              </div>
            </div>
          ))}
        </div>}
      </section>

      <section id="inspector-section-queue">
        {isHeadSession ? (
          <>
            {/* TASK-243(REQ-1): Head 세션은 세션 대기열 대신 보고서 대기열(보고수신 상태 = 검수 대기)을 보여 준다. 구역 id·접힘 키(queue)는 그대로다. */}
            {head('queue', reportQueueHeading(session?.title), (
              <span className="mono">{reportQueueSummary(reportQueue.length)}</span>
            ))}
            {!isCollapsed('queue') && <div className="ins-list report-queue">
              {reportQueue.length === 0 && <div className="small muted">검수 대기 보고서 없음</div>}
              {reportQueue.map((r) => {
                const clock = formatReportQueueClock(r.updatedAt);
                const aiLabel = r.ai ? CLI_LABEL[aiToCli(r.ai)] : '미지정';
                return (
                  <div className="card" key={r.taskId}>
                    <div className="ins-row">
                      <strong>{r.taskId}</strong>
                      <span className="pill tone-run">보고수신</span>
                    </div>
                    {r.title !== undefined && <div className="task-title-line" title={r.title}>{r.title}</div>}
                    <div className="ins-row">
                      <span className="small secondary">담당: {aiLabel}</span>
                      {clock !== '' && <span className="small muted mono">{clock}</span>}
                    </div>
                  </div>
                );
              })}
            </div>}
          </>
        ) : (
          <>
            {head('queue', `세션 대기열${session ? ` · ${session.title}` : ''}`, (
              <span className="mono">{queueCap > 0 ? `Cap ${myQueue.length}/${queueCap}` : `${myQueue.length}건 · 상한 없음`}</span>
            ))}
            {!isCollapsed('queue') && <div className="ins-list">
              {myQueue.length === 0 && <div className="small muted">대기 작업 없음</div>}
              {myQueue.map((q) => (
                <div className="card" key={q.taskId}>
                  <div className="ins-row">
                    <strong>{q.taskId}</strong>
                    <span className="pill tone-muted">{q.status}</span>
                  </div>
                  {titleOf(q) && <div className="task-title-line" title={titleOf(q)}>{titleOf(q)}</div>}
                  <div className="ins-row">
                    <span className="small secondary">권장: {q.recommendedModel ?? '미지정'}</span>
                    {!issuedIds.has(q.taskId) && (
                      <button type="button" className="link-btn" aria-expanded={openTask === q.taskId} onClick={() => setOpenTask(openTask === q.taskId ? null : q.taskId)}>
                        {openTask === q.taskId ? '접기' : '배정 컨펌'}
                      </button>
                    )}
                  </div>
                  {openTask === q.taskId && card({ taskId: q.taskId, ai: q.ai, recommendedModel: q.recommendedModel, size: null, ...(titleOf(q) === undefined ? {} : { title: titleOf(q) as string }) })}
                </div>
              ))}
            </div>}
          </>
        )}
      </section>

      <section id="inspector-section-contracts" hidden={!developerMode}>
        {developerMode && (
          <>
            {head('contracts', '계약서 감시', contractWarnings > 0 ? <span className="pill tone-err">{contractWarnings}</span> : null)}
            {!isCollapsed('contracts') && <div className="card ins-list">
              {contracts.length === 0 && <div className="small muted">허브 워처 이벤트 대기 중</div>}
              {contracts.map((c) => (
                <div className="ins-row" key={c.id}>
                  <span className="mono small">
                    {c.id} {c.version}
                  </span>
                  <span className={`pill ${c.ok ? 'tone-done' : 'tone-err'}`}>{c.ok ? '✓ 고정' : '■ 불일치'}</span>
                </div>
              ))}
            </div>}
          </>
        )}
      </section>

      <section id="inspector-section-approvals">
        {head('approvals', `${developerMode ? '민감 게이트 · 승격' : '안전 확인 대기'} (${gates.length + pending.length})`, (
          <button type="button" className="link-btn" onClick={(e) => { e.stopPropagation(); onApprovals(); }}>통합 컨펌함 열기</button>
        ))}
        {!isCollapsed('approvals') && <div className="ins-list">
          {pending.map((s) => (
            <button type="button" key={s.switchId} className="card warn file-btn" onClick={onApprovals}>
              <span>{developerMode ? `G-19 초고비용 승격 · ${s.to.model}` : `고비용 모델 사용 확인 · ${s.to.model}`}</span>
            </button>
          ))}
          {gates.slice(0, 4).map((g) => (
            <button type="button" key={g.gateId} className={`card file-btn ${g.ruleId === 'G-07' ? 'err' : 'warn'}`} onClick={onApprovals}>
              <span>
                {developerMode ? `${g.ruleId} · ${GATE_LABELS[g.ruleId] ?? ''}` : (GATE_LABELS[g.ruleId] ?? '안전 확인 필요')}
              </span>
            </button>
          ))}
        </div>}
      </section>

      <section id="inspector-section-outputs">
        {head('outputs', `산출물 (${previews.length})`)}
        {!isCollapsed('outputs') && <div className="ins-list">
          {previews.map((p) => (
            <button type="button" key={sourceLabel(p.source)} className="file-btn" onClick={() => onPreview(p.source)}>
              <span className="path">{sourceLabel(p.source)}</span>
              {newPreviewPaths.has(sourceLabel(p.source)) && <span className="pill tone-warn">새 시안</span>}
              <span className="pill tone-accent">{p.source.kind}</span>
            </button>
          ))}
        </div>}
      </section>
    </aside>
  );
});

export function Inspector(props: Props) {
  return <MemoInspector {...useStableHandlers(props)} />;
}
