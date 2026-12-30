/**
 * 네이티브 대화 화면(C-07): 저장된 기록(ChatTranscriptItem)을 한 번에 그리고, chat:event 실시간 묶음을 이어 그린다.
 * - 답변: MarkdownView(원시 HTML 미해석) · 생각: 접이식 · 도구: 카드(전체 입력은 tool.started.input, 입력 조각은 진행 글자 수만)
 * - 승인 카드: 사용자가 버튼을 눌렀을 때만 onDecide → chat:approval-decide(G-03). 자동 결정 없음.
 * - 생성 미디어: 프리뷰 칸에서 열기(preview:read 경유, 렌더러가 파일을 직접 읽지 않음).
 * - [이전 대화 더 보기]: chat:history hasMore일 때만.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RemoteApprovalSettings, ShellCodeBlockRunResponse } from '../../../../contracts/ipc-channels';
import type { ApprovalDecision, ApprovalRequestedEvent, TurnOrigin, TurnUsage } from '../../../../contracts/protocol-engine';
import type { StagedAttachment, StageImageInput, UndoResult } from '../../data/useStudio';
import { describeAttachment } from '../../logic/attachments';
import { formatTime, useIpc } from '../../data/bridge';
import { CHAT_WINDOW_PAGE_SIZE, HANDOVER_BRIEF_LIMIT_LABEL, failoverDividerLabel, formatThinkingElapsed, groupChatItems, isCompactedDividerNotice, isFailoverDividerNotice, shouldFoldAppTurn, shouldWarnContextUsage, sliceRecentTurnItems, startThinkingTicker, summarizeAppTurn, summarizeHandover, type ActivityGroupEntry, type ApprovalViewItem, type ChatView, type ChatViewItem, type ToolViewItem } from '../../logic/chat-stream';
import { applyBundleDecision, groupOpenApprovals, type ApprovalBundleUnit } from '../../logic/approval-bundle';
import { groupApprovalReviewItems, headApprovalResultLine, type ApprovalReviewFoldEntry } from '../../logic/approval-review-fold';
import { parsePreviewLinks } from '../../logic/preview-links';
import { stripInjectedPluginContext, stripInternalBackendMarkers } from '../../logic/backend-markers';
import { isNanoBanana503, sanitizeDisplayText } from '../../logic/readable';
import { parseUserChoice, pendingUserChoices } from '../../logic/user-choice';
import { remoteApprovalBadgeVisible } from '../../logic/remote-approval';
import { usePageVisible } from '../../logic/visibility';
import { findSessionMatches, nextSessionFindIndex, type SessionFindDocumentItem, type SessionFindMatch } from '../../logic/session-find';
import { normalizeQuoteExcerpt, parseQuotedMessage, type ChatQuoteDraft, type ChatQuoteRole } from '../../logic/chat-quotes';
import { SessionFindBar } from './SessionFindBar';
import {
  CHAT_TURN_MINIMAP_MIN_TURNS,
  ChatTurnMinimap,
  buildChatTurnMinimapEntries,
  type ChatTurnMinimapEntry,
} from './ChatTurnMinimap';

/** 모델이 만든 문구(제목·경로)와 본문(입력·출력·diff)의 표시 상한. BiDi·제어 문자는 U+FFFD로 드러낸다. */
const SHORT_CAP = 300;
const DETAIL_CAP = 20_000;
import { MarkdownView } from '../common/MarkdownView';
import { createCodeBlockRunId, type CodeBlockRunRequest, type CodeBlockRunResult } from '../common/CodeBlockRunBar';
import { DirectChoiceCard } from './DirectChoiceCard';
import { DeepResearchReportCard } from './DeepResearchReportCard';
import { FeedbackCard } from './FeedbackCard';
import { extractResearchCitations, resolveTurnCitationsCollapsed } from '../../logic/deep-research-viewer';
import { isFeedbackAlreadySent, parseFeedbackMarker } from '../../logic/feedback-marker';

import { DevExceptionProposalCard, type DevExceptionProposalView } from '../dev-mode';
import {
  extractThemeDraftFromMessage,
  type CustomThemePack,
  type PermissionModeLike,
} from '../../logic/custom-theme';
import {
  applyCustomThemePack,
  setCustomThemeEnabled,
  setLiveCustomThemePreview,
  useCustomThemeStore,
} from '../custom-theme/useCustomThemeRuntime';

export function splitDeepResearchMessage(text: string): { readonly protocol: string | null; readonly body: string } {
  const marker = '[딥리서치 자료조사 프로토콜 활성화]';
  if (text.startsWith(`${marker}\n`) || text.startsWith(`${marker}\r\n`)) {
    const separator = /\r?\n\r?\n/.exec(text);
    if (separator && separator.index + separator[0].length < text.length) {
      return {
        protocol: text.slice(0, separator.index),
        body: text.slice(separator.index + separator[0].length),
      };
    }
  }
  return { protocol: null, body: text };
}

export type DevDiagnose = (approval: ApprovalViewItem) => void;

interface Props {
  readonly isHead?: boolean;
  readonly devModeEnabled?: boolean;
  readonly onDevDiagnose?: DevDiagnose;
  readonly onDevExceptionApplied?: () => Promise<void>;

  readonly view: ChatView;
  readonly sessionKey?: string;
  readonly aiName: string;
  readonly loadingMore: boolean;
  readonly onLoadMore: () => void;
  readonly onLoadAllHistory?: () => void | Promise<void>;
  /** 연결된 프로젝트. IPC와 함께 있을 때만 셸 코드 블록 실행 버튼을 연다. */
  readonly projectId?: string;
  readonly onDecide: (approvalId: string, decision: ApprovalDecision) => void;
  readonly onRetry: (text: string) => void;
  readonly onOpenMedia: (path: string) => void;
  readonly onOpenPreviewLink?: (path: string) => void;
  readonly selectedPreviewPath?: string | null;
  readonly onOpenTerminal?: () => void;
  readonly onUndoTurn?: (turnId: string, revertFiles: boolean) => Promise<UndoResult>;
  readonly onSendChoice?: (value: string) => void;
  readonly onSendFeedback?: (text: string, attachments?: readonly StagedAttachment[]) => boolean;
  readonly onStageFeedbackImage?: (input: StageImageInput) => Promise<{ readonly ok: boolean; readonly path: string | null; readonly error: string | null }>;
  readonly choicesDisabled?: boolean;
  readonly animationsEnabled?: boolean;
  readonly remoteApproval?: RemoteApprovalSettings;
  /** TASK-194(DEC-271): 현재 세션의 컨텍스트 사용량(%). 생략하면 마지막 턴 usage에서 계산한다. */
  readonly contextUsedPct?: number | null;
  /**
   * TASK-194-R1(DEC-275 · REQ-2): 자체 압축 호출 경로가 **확인된 세션·어댑터**에서만 렌더러가 수동 [컨텍스트 압축] 버튼을 보여 준다.
   * 기본값 false — 확인된 경로가 없으면 경보만 표시하고 일반 채팅 메시지로 명령을 흉내 내지 않는다.
   */
  readonly manualCompactionAvailable?: boolean;
  /** TASK-194-R1: 위 버튼이 확인된 세션에서 호출하는 압축 콜백(사용자 클릭 전용). */
  readonly onCompactContext?: () => void;
  /** TASK-331(DEC-491): 채팅창 드래그 인용 추가 콜백(미전달 시 기존 동작 유지). */
  readonly onAddQuote?: (draft: Omit<ChatQuoteDraft, 'id' | 'comment'>) => void;
  /** TASK-435(DEC-533): 무대 실제 노출 여부. false이거나 창이 숨겨지면 생각 타이머를 멈춘다. 생략 시 true. */
  readonly visible?: boolean;
  /** TASK-640: 상시 딥리서치 설정 활성화 여부. true일 때 생성된 답변의 출처 목록을 기본 접힘으로 표시한다(1회성 호출 제외). */
  readonly deepResearchMode?: boolean;
  /** TASK-693: THEME-DRAFT 카드 권한 범위 판정용 권한 모드(생략 시 Studio 런타임 스토어 값 사용). */
  readonly permissionMode?: PermissionModeLike;
  /** 빈 채팅 화면 부서 역할 소개 및 원클릭 예시 질문용 선택 메타데이터. */
  readonly roleDept?: string;
  readonly roleRank?: 'Head' | 'Body';
  readonly roleScope?: string;
  readonly onQuickPrompt?: (text: string) => void;
}

const DECISION_LABEL: Readonly<Record<ApprovalDecision, string>> = {
  'allow-once': '이번만 허용',
  'allow-session': '이 세션 동안 허용',
  deny: '거부',
  cancel: '취소',
};

/** 사용자 메시지 라벨. 'handover'는 Head 권한대행 취임·원대복귀 로컬 인계 브리핑(DEC-50 · DEC-51). */
const ORIGIN_LABEL: Readonly<Partial<Record<TurnOrigin, string>>> = {
  user: '사용자',
  kickoff: 'START 킥오프',
  chain: '자동 체인',
  handover: '권한대행 인계',
};

const OUTCOME_LABEL:Readonly<Record<ApprovalDecision | 'expired', string>> = { ...DECISION_LABEL, expired: '만료(턴 종료)' };

const TOOL_STATUS: Readonly<Record<ToolViewItem['status'], { label: string; tone: string }>> = {
  running: { label: '실행 중', tone: 'tone-run' },
  completed: { label: '완료', tone: 'tone-done' },
  failed: { label: '실패', tone: 'tone-err' },
  declined: { label: '거부됨', tone: 'tone-warn' },
  interrupted: { label: '중단됨', tone: 'tone-muted' },
};

const STOP_LABEL: Readonly<Record<string, string>> = {
  end_turn: '응답 완료',
  interrupted: '중단됨',
  max_tokens: '출력 한도 도달',
  refusal: '응답 거절',
  other: '턴 종료',
};

function fmtTokens(n: number | null): string {
  if (n === null) return '-';
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

export function splitPreviewLinkPath(path: string): { readonly fileName: string; readonly folder: string } {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return {
    fileName: separator < 0 ? path : path.slice(separator + 1) || path,
    folder: separator < 0 ? '' : path.slice(0, separator),
  };
}

export function isPreviewLinkOpen(linkPath: string, selectedPreviewPath: string | null): boolean {
  if (selectedPreviewPath === null) return false;
  const normalize = (path: string) => path.replace(/[\\/]+/g, '/').toLowerCase();
  return normalize(linkPath) === normalize(selectedPreviewPath);
}

export function usageText(u: TurnUsage): string {
  const parts = [`입력 ${fmtTokens(u.inputTokens)}`, `출력 ${fmtTokens(u.outputTokens)}`];
  if (u.thinkingTokens) parts.push(`생각 ${fmtTokens(u.thinkingTokens)}`);
  if (u.contextUsed !== null && u.contextSize) parts.push(`문맥 ${Math.round((u.contextUsed / u.contextSize) * 100)}%`);
  return parts.join(' · ');
}

const ToolCard = memo(function ToolCard({ t, settled = false }: { readonly t: ToolViewItem; readonly settled?: boolean }) {
  const st = TOOL_STATUS[t.status];
  return (
    <div className={`tool-card ${t.status}${t.status === 'failed' ? ' err' : ''}${settled ? ' is-settled-turn' : ''}`}>
      <div className="tool-head">
        <span>
          <span className="tool-name">● {sanitizeDisplayText(t.subagentLabel ? `하위 세션 · ${t.subagentLabel}` : t.name || t.toolKind, SHORT_CAP)}</span>{' '}
          {sanitizeDisplayText(t.title, SHORT_CAP)}
        </span>
        <span className={`pill ${st.tone}`}>{st.label}</span>
      </div>
      {t.status === 'running' && t.inputDeltaChars > 0 && <span className="muted">입력 수신 중 · {t.inputDeltaChars.toLocaleString('ko-KR')}자</span>}
      {t.input !== '' && (
        <details>
          <summary>입력 보기</summary>
          <pre>{sanitizeDisplayText(t.input, DETAIL_CAP)}</pre>
        </details>
      )}
      {t.output !== '' && (
        <details open={t.status === 'failed'}>
          <summary>출력{t.exitCode !== null ? ` (종료 코드 ${t.exitCode})` : ''}</summary>
          <pre>{sanitizeDisplayText(t.output, DETAIL_CAP)}</pre>
        </details>
      )}
      {t.changes.map((c) => (
        <details key={`${c.kind}:${c.path}`}>
          <summary>
            {c.kind === 'add' ? '추가' : c.kind === 'delete' ? '삭제' : '수정'} · <code>{sanitizeDisplayText(c.path, SHORT_CAP)}</code>
          </summary>
          {c.diff !== null ? <pre className="diff">{sanitizeDisplayText(c.diff, DETAIL_CAP)}</pre> : <span className="muted">변경 내용이 제공되지 않았습니다.</span>}
        </details>
      ))}
    </div>
  );
});

/** 화면 승인 항목(ApprovalViewItem)을 묶음 판정용 이벤트 모양으로 바꾼다. */
function toApprovalEvent(a: ApprovalViewItem): ApprovalRequestedEvent {
  return {
    type: 'approval.requested',
    sessionId: '',
    seq: 0,
    at: a.at,
    turnId: a.turnId,
    approvalId: a.approvalId,
    toolCallId: null,
    toolName: a.toolName,
    kind: a.approvalKind ?? 'tool',
    title: a.title,
    detail: a.detail,
    changes: a.changes,
    allowed: a.allowed.length > 0 ? a.allowed : ['allow-once', 'deny'],
    gateRules: a.gateRules as ApprovalRequestedEvent['gateRules'],
  };
}

/**
 * TASK-175(DEC-142 · Q-52:1 · Q-53:1): 같은 턴의 일반 승인 2건 이상을 묶음 카드 1장으로 보여 준다.
 * [이 N건 모두 허용]은 누른 시점의 bundle.items(화면에 있는 항목) approvalId 스냅샷에만 결정을 보낸다 —
 * 이후 새로 들어온 승인에는 영향이 없다. 승인 허용 전역 단축키는 없다(클릭만).
 */
function ApprovalBundleCard({ bundle, items, onDecide }: {
  readonly bundle: ApprovalBundleUnit;
  readonly items: readonly ApprovalViewItem[];
  readonly onDecide: Props['onDecide'];
}) {
  const [expanded, setExpanded] = useState(false);
  const [sent, setSent] = useState<'allow-once' | 'deny' | null>(null);
  const [sentItems, setSentItems] = useState<ReadonlySet<string>>(() => new Set<string>());
  const decideAll = (decision: 'allow-once' | 'deny') => {
    if (sent !== null) return;
    setSent(decision);
    // 클릭 시점의 스냅샷 — 새로 들어온 승인은 이 배열에 없다.
    applyBundleDecision({ items: bundle.items }, decision, onDecide);
  };
  return (
    <div className="approval-bundle-card" role="alert" data-bundle-turn={bundle.turnId}>
      <div className="row-between approval-bundle-head">
        <strong>승인이 필요합니다 · {bundle.summary}</strong>
        <span className="row">
          <span className="pill tone-accent approval-bundle-count">{bundle.items.length}건 묶음</span>
          <button type="button" className="link-btn approval-bundle-toggle" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? '세부 항목 접기' : `세부 항목 ${bundle.items.length}건 보기`}
          </button>
        </span>
      </div>
      <ul className="ins-list approval-bundle-summary-list" aria-label="묶음 승인 1줄 요약">
        {items.map((a, idx) => (
          <li className="small" key={`summary-${a.approvalId}`}>
            <span className="muted">{idx + 1}.</span> {sanitizeDisplayText(a.title, SHORT_CAP)}
            {a.toolName ? <span className="muted"> ({sanitizeDisplayText(a.toolName, 60)})</span> : null}
          </li>
        ))}
      </ul>
      {expanded && (
        <div className="approval-bundle-items">
          {items.map((a) => {
            const itemSent = sentItems.has(a.approvalId);
            const done = sent !== null || itemSent;
            return (
              <div className="approval-bundle-item" key={a.approvalId}>
                <div className="approval-bundle-item-title">
                  <span className="mono small muted">{a.approvalId}</span> {sanitizeDisplayText(a.title, SHORT_CAP)}
                </div>
                {a.detail !== '' && <pre className="approval-bundle-detail">{sanitizeDisplayText(a.detail, DETAIL_CAP)}</pre>}
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-sm btn-accent"
                    disabled={done}
                    onClick={() => {
                      if (done) return;
                      setSentItems((prev) => new Set(prev).add(a.approvalId));
                      onDecide(a.approvalId, 'allow-once');
                    }}
                  >
                    허용
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={done}
                    onClick={() => {
                      if (done) return;
                      setSentItems((prev) => new Set(prev).add(a.approvalId));
                      onDecide(a.approvalId, 'deny');
                    }}
                  >
                    거부
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="row approval-bundle-actions">
        <button type="button" className="btn btn-accent btn-sm" disabled={sent !== null} onClick={() => decideAll('allow-once')}>
          이 {bundle.items.length}건 모두 허용
        </button>
        <button type="button" className="btn btn-danger btn-sm" disabled={sent !== null} onClick={() => decideAll('deny')}>
          모두 거부
        </button>
        {sent !== null && <span className="muted small">{DECISION_LABEL[sent]} 전송됨 · 확인 대기</span>}
      </div>
    </div>
  );
}

const ApprovalCard = memo(function ApprovalCard({ a, onDecide, remoteApproval, settled = false }: { readonly a: ApprovalViewItem; readonly onDecide: Props['onDecide']; readonly remoteApproval?: RemoteApprovalSettings; readonly settled?: boolean }) {
  const open = a.outcome === null;
  const showRemoteApprovalBadge = open && remoteApprovalBadgeVisible(remoteApproval, a.approvalKind);
  const choices: readonly ApprovalDecision[] = a.allowed.length > 0 ? a.allowed : ['allow-once', 'deny'];
  // 한 번 누르면 메인의 approval.resolved가 올 때까지 버튼을 잠가 이중 결정(허용 후 거부 등)을 막는다.
  const [sent, setSent] = useState<ApprovalDecision | null>(null);
  return (
    <div className={`approval-card${open ? '' : ' done'}${!open && settled ? ' is-settled-turn' : ''}`} role={open ? 'alert' : undefined}>
      <div className="row-between">
        <strong>
          {open ? '승인이 필요합니다' : '승인 기록'} · {sanitizeDisplayText(a.title, SHORT_CAP)}
        </strong>
        <span className="row">
          {showRemoteApprovalBadge && (
            <span className="pill tone-accent remote-approval-badge">원격 승인 설정됨 · {remoteApproval?.autoRejectMinutes}분 안에 응답이 없으면 자동 거절</span>
          )}
          {a.gateRules.length > 0 && <span className="pill tone-warn">{a.gateRules.join(' · ')}</span>}
        </span>
      </div>
      {a.toolName && <span className="muted">도구: {sanitizeDisplayText(a.toolName, SHORT_CAP)}</span>}
      {a.detail !== '' && <pre>{sanitizeDisplayText(a.detail, DETAIL_CAP)}</pre>}
      {a.changes.map((c) => (
        <details key={`${c.kind}:${c.path}`}>
          <summary>
            <code>{sanitizeDisplayText(c.path, SHORT_CAP)}</code>
          </summary>
          {c.diff !== null && <pre className="diff">{sanitizeDisplayText(c.diff, DETAIL_CAP)}</pre>}
        </details>
      ))}
      {open ? (
        <div className="row">
          {choices.map((d) => (
            <button
              key={d}
              type="button"
              disabled={sent !== null}
              className={`btn btn-sm${d === 'deny' || d === 'cancel' ? ' btn-danger' : d === 'allow-once' ? ' btn-accent' : ''}`}
              onClick={() => {
                if (sent !== null) return;
                setSent(d);
                onDecide(a.approvalId, d);
              }}
            >
              {DECISION_LABEL[d]}
            </button>
          ))}
          {sent !== null && <span className="muted small">{DECISION_LABEL[sent]} 전송됨 · 확인 대기</span>}
        </div>
      ) : (
        <span className="muted">결정: {OUTCOME_LABEL[a.outcome as ApprovalDecision | 'expired']}</span>
      )}
    </div>
  );
});

function DevDiagnoseButton({ onClick }: { readonly onClick: () => void }) {
  return <button type="button" className="btn btn-sm" onClick={onClick}>[개발자 모드: 원인 진단·예외 제안]</button>;
}

const UNSAFE_PROPOSAL_CHARACTERS = /[\x00-\x1f\x60\x7f;&|<>$()*?]|\.\./;
const UNSAFE_PROPOSAL_PATH = /(?:^|[\/\\\s])(?:\.env[^\/\\\s]*|[^\/\\\s]*\.(?:pem|key)|system32|etc|appdata|\.ssh|\.aws|\.gnupg)(?=$|[\/\\\s])/i;
const UNSAFE_PROPOSAL_COMMAND = /(?:^|\s)(?:rm|del|rmdir|remove-item|format|diskpart|bcdedit|reg|regedit|netsh|schtasks|sc|icacls|takeown|shutdown|restart-computer|curl|wget|iwr|invoke-webrequest|invoke-restmethod|ssh|scp|sftp|sudo|runas|git\s+push|npm\s+publish|powershell\s+-enc\S*|cmd\s+\/c)(?=$|\s)/i;

function isSafeProposalPattern(pattern: string): boolean {
  const normalized = pattern.normalize('NFKC');
  const unquoted = normalized.replace(/['"]/g, '');
  return !UNSAFE_PROPOSAL_CHARACTERS.test(normalized)
    && !UNSAFE_PROPOSAL_PATH.test(unquoted)
    && !UNSAFE_PROPOSAL_COMMAND.test(unquoted);
}

function HeadExceptionProposal({ proposal, enabled, onApplied }: {
  readonly proposal: DevExceptionProposalView;
  readonly enabled: boolean;
  readonly onApplied?: () => Promise<void>;
}) {
  const [dismissed, setDismissed] = useState(false);
  const ipc = useIpc();
  if (dismissed) return null;
  return <DevExceptionProposalCard proposal={proposal} devModeEnabled={enabled}
    onDismiss={() => setDismissed(true)}
    onApply={async (request) => {
      if (!ipc) throw new Error('앱 IPC 연결을 확인해 주세요.');
      const result = await ipc.invoke('dev-mode:apply-exception', request);
      if (!result.ok) throw new Error(result.error ?? '예외 규칙을 적용할 수 없습니다.');
      await onApplied?.();
    }} />;
}

/** TASK-693(DEC-666) · TASK-745(SEC-GM02): Head AI가 제안한 `THEME-DRAFT` 마커를 미리보기·적용하는 카드. */
function ThemeDraftApplyCard({
  draft,
  warnings,
  permissionMode,
}: {
  readonly draft: CustomThemePack;
  readonly warnings: readonly string[];
  readonly permissionMode: PermissionModeLike;
}) {
  const store = useCustomThemeStore();
  const [status, setStatus] = useState<string | null>(null);
  const [pendingEnableAction, setPendingEnableAction] = useState<'preview' | 'apply' | null>(null);
  const isPreviewing = store.livePreviewPack?.id === draft.id && store.livePreviewPack?.updatedAt === draft.updatedAt;
  const scopeLabel = draft.scope === 'global' ? '전체 클라이언트' : '현재 프로젝트 전용';

  const handlePreview = () => {
    if (isPreviewing) {
      setLiveCustomThemePreview(null);
      setPendingEnableAction(null);
      setStatus('미리보기를 종료했습니다.');
      return;
    }
    if (!store.state.enabled) {
      setPendingEnableAction('preview');
      setStatus('실험실 커스텀 테마가 꺼져 있습니다. 먼저 실험실을 켜거나 아래 확인 버튼을 눌러 주세요.');
      return;
    }
    setPendingEnableAction(null);
    setLiveCustomThemePreview(draft);
    setStatus('커스텀 테마를 미리보기 중입니다.');
  };

  const handleApply = () => {
    if (!store.state.enabled) {
      setPendingEnableAction('apply');
      setStatus('실험실 커스텀 테마가 꺼져 있습니다. 먼저 실험실을 켜거나 아래 확인 버튼을 눌러 주세요.');
      return;
    }
    setPendingEnableAction(null);
    applyCustomThemePack(draft, permissionMode);
    setLiveCustomThemePreview(null);
    setStatus(`"${draft.name}" 테마를 적용했습니다.`);
  };

  const handleConfirmEnable = () => {
    const action = pendingEnableAction;
    setCustomThemeEnabled(true);
    setPendingEnableAction(null);
    if (action === 'preview') {
      setLiveCustomThemePreview(draft);
      setStatus('실험실을 켜고 커스텀 테마를 미리보기 중입니다.');
    } else if (action === 'apply') {
      applyCustomThemePack(draft, permissionMode);
      setLiveCustomThemePreview(null);
      setStatus(`실험실을 켜고 "${draft.name}" 테마를 적용했습니다.`);
    } else {
      setStatus('실험실 커스텀 테마를 켰습니다.');
    }
  };

  return (
    <section
      className="cth-draft-card"
      aria-label="AI 커스텀 테마 제안"
      data-testid="theme-draft-card"
      data-session-find-ignore="true"
    >
      <div className="cth-draft-head">
        <div className="cth-draft-title">
          <strong>✨ AI 커스텀 테마 제안</strong>
          <span>{draft.name}</span>
        </div>
        <span className="pill tone-accent">{scopeLabel}</span>
      </div>
      {draft.description && <p className="cth-draft-desc">{draft.description}</p>}
      {warnings.length > 0 && (
        <div className="cth-warn-box" role="status" data-testid="theme-draft-warnings">
          보안·권한 조정 {warnings.length}건: {warnings.join(' · ')}
        </div>
      )}
      {!store.state.enabled && (
        <span className="small muted">실험실이 꺼져 있습니다. 먼저 실험실을 켠 뒤 미리보기 또는 적용할 수 있습니다.</span>
      )}
      <div className="cth-draft-actions">
        <button type="button" className="btn btn-sm" onClick={handlePreview}>
          {isPreviewing ? '미리보기 해제' : '미리보기'}
        </button>
        <button type="button" className="btn btn-sm btn-accent" onClick={handleApply}>
          적용하기
        </button>
        {!store.state.enabled && pendingEnableAction === null && (
          <button
            type="button"
            className="btn btn-sm"
            data-testid="theme-draft-enable-lab"
            onClick={() => {
              setCustomThemeEnabled(true);
              setStatus('실험실 커스텀 테마를 켰습니다.');
            }}
          >
            실험실 켜기
          </button>
        )}
        {status && <span className="small secondary" role="status">{status}</span>}
      </div>
      {!store.state.enabled && pendingEnableAction !== null && (
        <div className="cth-draft-actions" role="group" aria-label="실험실 활성화 확인" data-testid="theme-draft-enable-confirm">
          <button type="button" className="btn btn-sm btn-accent" onClick={handleConfirmEnable}>
            {pendingEnableAction === 'preview' ? '실험실 켜고 미리보기' : '실험실 켜고 적용하기'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => {
              setPendingEnableAction(null);
              setStatus(null);
            }}
          >
            취소
          </button>
        </div>
      )}
    </section>
  );
}

const ApprovalItem = memo(function ApprovalItem({ a, onDecide, remoteApproval, onDevDiagnose, settled = false }: { readonly a: ApprovalViewItem; readonly onDecide: Props['onDecide']; readonly remoteApproval?: RemoteApprovalSettings; readonly onDevDiagnose?: DevDiagnose; readonly settled?: boolean }) {
  const result = headApprovalResultLine(a);
  const card = result
    ? <div className={`approval-review-result${settled ? ' is-settled-turn' : ''}`} role="status">{result}</div>
    : <ApprovalCard a={a} onDecide={onDecide} remoteApproval={remoteApproval} settled={settled} />;
  return onDevDiagnose ? <>{card}<DevDiagnoseButton onClick={() => onDevDiagnose(a)} /></> : card;
});

const ApprovalReviewFold = memo(function ApprovalReviewFold({ entry, aiName, settled = false }: { readonly entry: ApprovalReviewFoldEntry; readonly aiName: string; readonly settled?: boolean }) {
  return (
    <details className={`approval-review-fold${settled ? ' is-settled-turn' : ''}`} key={entry.id}>
      {/* TASK-238(DEC-376 · REQ-3): 접힌 줄에 종류 라벨(승인 검토)과 줄 수를 표시한다. */}
      <summary className="approval-review-summary">
        승인 검토 {entry.count}건 처리
        <span className="muted small"> · 약 {entry.items.reduce((sum, item) => sum + (item.kind === 'user' ? summarizeAppTurn('approval-review', item.text).lines : 0), 0)}줄</span>
        <span className="approval-review-hint"> · 눌러서 펼치기</span>
      </summary>
      <div className="approval-review-body">
        {entry.items.map((item) => item.kind === 'user' ? (
          <pre className="approval-review-message" key={item.id}>{sanitizeDisplayText(item.text, DETAIL_CAP)}</pre>
        ) : (
          <div className="approval-review-message" key={item.id} aria-label={`${aiName} 승인 검토 응답`}>
            <MarkdownView
              source={stripInternalBackendMarkers(sanitizeDisplayText(item.markdown, DETAIL_CAP))}
              className="md md-inline"
            />
          </div>
        ))}
      </div>
    </details>
  );
});

/** TASK-435(DEC-533): 루트 1초 타이머 대신 생각 영역 리프 컴포넌트에서만 갱신하고 가시성(visible · document.visibilityState)으로 멈춘다. */
export function ThinkingTimer({ startedAt, visible = true, animationsEnabled, announce = false }: { readonly startedAt: string; readonly visible?: boolean; readonly animationsEnabled: boolean; readonly announce?: boolean }) {
  const pageVisible = usePageVisible();
  const active = visible && pageVisible;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    return startThinkingTicker(() => setNow(Date.now()));
  }, [active]);
  return (
    <span className="thinking-progress">
      <span aria-hidden="true">{formatThinkingElapsed(startedAt, now)}</span>
      <span className={`thinking-dots${animationsEnabled ? ' is-animated' : ' is-static'}`} aria-hidden="true">
        {animationsEnabled ? <><span>.</span><span>.</span><span>.</span></> : null}
      </span>
      {announce && <span className="sr-only" aria-live="polite">생각을 시작했습니다.</span>}
    </span>
  );
}

/**
 * TASK-731(GM03): 묶음 객체는 렌더마다 새로 만들어지므로 내용으로 비교한다(요약·실행 표시는 모두 항목에서 나온다).
 * 병렬 도구는 마지막이 아닌 항목이 먼저 끝날 수 있어 마지막 항목만이 아니라 모든 항목 참조를 본다.
 */
export function sameActivityGroup(prev: ActivityGroupEntry, next: ActivityGroupEntry): boolean {
  return prev === next || (prev.id === next.id
    && prev.items.length === next.items.length
    && prev.items.every((item, i) => item === next.items[i]));
}

const ActivityGroupCard = memo(function ActivityGroupCard({ group, onDecide, visible = true, animationsEnabled, remoteApproval, onDevDiagnose, settled = false }: { readonly group: ActivityGroupEntry; readonly onDecide: Props['onDecide']; readonly visible?: boolean; readonly animationsEnabled: boolean; readonly remoteApproval?: RemoteApprovalSettings; readonly onDevDiagnose?: Props['onDevDiagnose']; readonly settled?: boolean }) {
  const streamingThinking = group.items.find((item) => item.kind === 'thinking' && item.streaming);
  const isThinkingLive = group.liveText === '생각 중…' && streamingThinking?.kind === 'thinking';
  return (
    <details className={`activity-group${group.running ? ' running' : ''}${group.hasError ? ' err' : ''}${!group.running && settled ? ' is-settled-turn' : ''}`}>
      <summary className="activity-summary">
        <span className="activity-summary-text">
          {sanitizeDisplayText(group.summary, SHORT_CAP)} — 펼쳐보기
        </span>
        {group.running && <span className="pill tone-run">실행 중</span>}
        {!group.running && group.hasError && <span className="pill tone-err">오류 포함</span>}
      </summary>
      {group.running && group.liveText && (
        <div className="activity-live mono small muted" aria-live={isThinkingLive ? undefined : 'polite'}>
          {isThinkingLive && streamingThinking.kind === 'thinking' ? (
            <ThinkingTimer startedAt={streamingThinking.at} visible={visible} animationsEnabled={animationsEnabled} announce />
          ) : (
            <>● {sanitizeDisplayText(group.liveText, SHORT_CAP)}</>
          )}
        </div>
      )}
      <div className="activity-body">
        {group.items.map((it) => {
          if (it.kind === 'approval') return <ApprovalItem key={it.id} a={it} onDecide={onDecide} remoteApproval={remoteApproval} onDevDiagnose={onDevDiagnose} />;
          if (it.kind === 'thinking') {
            return (
              <details className="thinking" key={it.id}>
                <summary>
                  {it.streaming ? <ThinkingTimer startedAt={it.at} visible={visible} animationsEnabled={animationsEnabled} /> : it.summarized ? '생각 요약 보기' : '생각 과정 보기'}
                  {it.estimatedTokens ? ` · 약 ${fmtTokens(it.estimatedTokens)} 토큰` : ''}
                </summary>
                {it.text}
              </details>
            );
          }
          return <ToolCard key={it.id} t={it} />;
        })}
      </div>
    </details>
  );
}, ({ group: prevGroup, ...prev }, { group: nextGroup, ...next }) =>
  sameActivityGroup(prevGroup, nextGroup)
  && (Object.keys(next) as (keyof typeof next)[]).every((key) => Object.is(prev[key], next[key])));

export const QUOTE_MIN_SELECTION_CHARS = 2;
export const QUOTE_JUMP_HIGHLIGHT_MS = 1_800;
export const QUOTE_MISSING_NOTICE = '이전 대화에 있는 원문입니다 — 상단에서 이전 대화를 더 불러오세요';

function toSelectionElement(node: Node | null): HTMLElement | null {
  if (node === null) return null;
  return node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;
}

/** TASK-331(DEC-491): 채팅 컨테이너 내부 단일 말풍선에서 2자 이상 드래그된 인용 초안을 추출한다. */
export function extractQuoteSelection(
  root: HTMLElement,
  selection: Selection | null,
): Omit<ChatQuoteDraft, 'id' | 'comment'> | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const excerpt = normalizeQuoteExcerpt(selection.toString());
  if (Array.from(excerpt).length < QUOTE_MIN_SELECTION_CHARS) return null;
  const anchorEl = toSelectionElement(selection.anchorNode);
  const focusEl = toSelectionElement(selection.focusNode);
  if (!anchorEl || !focusEl) return null;
  const anchorTurn = anchorEl.closest<HTMLElement>('[data-item-id][data-quote-role]');
  const focusTurn = focusEl.closest<HTMLElement>('[data-item-id][data-quote-role]');
  if (!anchorTurn || !focusTurn || anchorTurn !== focusTurn || !root.contains(anchorTurn)) return null;
  if (!anchorEl.closest('[data-quote-source="true"]') || !focusEl.closest('[data-quote-source="true"]')) return null;
  const sourceItemId = anchorTurn.dataset.itemId ?? '';
  if (sourceItemId === '') return null;
  const sourceRole: ChatQuoteRole = anchorTurn.dataset.quoteRole === 'user' ? 'user' : 'ai';
  return { sourceItemId, sourceRole, excerpt };
}

function mapShellRunResponse(res: ShellCodeBlockRunResponse): CodeBlockRunResult {
  if ('requiresConfirm' in res && res.requiresConfirm === true) {
    return { ok: false, runId: res.runId, requiresConfirm: true, hardBlockedReasons: res.hardBlockedReasons };
  }
  if ('blocked' in res && res.blocked === true) {
    return { ok: false, runId: res.runId, error: res.error ?? res.reason, hardBlockedReasons: [res.reason] };
  }
  if ('exitCode' in res) {
    return {
      ok: res.ok,
      runId: res.runId,
      exitCode: res.exitCode ?? undefined,
      stdout: res.stdout,
      stderr: res.stderr,
      truncated: res.truncated,
      timedOut: res.timedOut,
      error: res.aborted ? '중단됨' : undefined,
    };
  }
  return { ok: false, error: '실행 결과를 해석할 수 없습니다.' };
}

interface ChatItemCardProps {
  readonly isHeadSession?: boolean;
  readonly proposalProjectId?: string;
  readonly themeProjectId?: string;
  readonly themePermissionMode: PermissionModeLike;
  readonly devModeEnabled?: boolean;
  readonly onDevDiagnose?: DevDiagnose;
  readonly onDevExceptionApplied?: () => Promise<void>;
  readonly item: ChatViewItem;
  readonly aiName: string;
  readonly onDecide: Props['onDecide'];
  readonly remoteApproval: Props['remoteApproval'];
  readonly onOpenMedia: Props['onOpenMedia'];
  readonly onOpenPreviewLink: Props['onOpenPreviewLink'];
  readonly selectedPreviewPath: string | null;
  readonly onSendChoice: (value: string) => void;
  readonly onSendFeedback: Props['onSendFeedback'];
  readonly onStageFeedbackImage: Props['onStageFeedbackImage'];
  readonly choicesDisabled: boolean;
  readonly feedbackDisabled: boolean;
  readonly feedbackAlreadySent: boolean;
  readonly isUndoTarget: boolean;
  readonly undoBusy: boolean;
  readonly undoChangedFiles: number;
  readonly undoChangedFilePaths: readonly string[];
  readonly onUndoToggle: (turnId: string) => void;
  readonly onUndoRun?: (turnId: string, revertFiles: boolean) => void;
  readonly visible: boolean;
  readonly animationsEnabled: boolean;
  readonly approvalUnit: { readonly bundle: ApprovalBundleUnit; readonly items: readonly ApprovalViewItem[]; readonly isFirst: boolean } | null;
  readonly isJumpTarget: boolean;
  readonly jumpMissingQuoteIndex: number | null;
  readonly onJumpToQuote: (sourceItemId: string, originItemId: string, quoteIndex: number) => void;
  readonly runCode?: {
    readonly onRunCodeBlock?: (req: CodeBlockRunRequest) => Promise<CodeBlockRunResult>;
    readonly onAbortCodeBlock?: (runId: string) => void;
  };
  readonly defaultCitationsCollapsed: boolean;
  readonly settled: boolean;
}

const ChatItemCard = memo(function ChatItemCard(props: ChatItemCardProps) {
  const {
    item: it,
    isHeadSession,
    proposalProjectId,
    themeProjectId,
    themePermissionMode,
    devModeEnabled,
    onDevDiagnose,
    onDevExceptionApplied,
    aiName,
    onDecide,
    remoteApproval,
    onOpenMedia,
    onOpenPreviewLink,
    selectedPreviewPath,
    onSendChoice,
    onSendFeedback,
    onStageFeedbackImage,
    choicesDisabled,
    feedbackDisabled,
    feedbackAlreadySent,
    isUndoTarget,
    undoBusy,
    undoChangedFiles,
    undoChangedFilePaths,
    onUndoToggle,
    onUndoRun,
    visible,
    animationsEnabled,
    approvalUnit,
    isJumpTarget,
    jumpMissingQuoteIndex,
    onJumpToQuote,
    runCode,
    defaultCitationsCollapsed,
    settled,
  } = props;
  const settledClass = settled ? ' is-settled-turn' : '';
  const jumpTargetClass = isJumpTarget ? ' is-quote-jump-target' : '';
  switch (it.kind) {
    case 'user': {
      // 권한대행 인계 브리핑은 길어서 기본 접힘 한 줄 요약으로 보여 주고, 누르면 전문을 펼친다(TASK-079). 표시만 바꾼다.
      if (it.origin === 'handover') {
        const summary = summarizeHandover(it.text);
        return (
          <div className={`turn user${jumpTargetClass}${settledClass}`} data-item-id={it.id} data-quote-role="user">
            <div className="turn-head">
              <span className="turn-who">{ORIGIN_LABEL[it.origin] ?? '사용자'}</span>
              <span className="turn-time">{formatTime(it.at)}</span>
            </div>
            <details className="handover-fold">
              <summary className="handover-fold-summary">
                <span>{summary.title ?? '인계 브리핑'}</span>
                <span className="muted small"> · 약 {summary.lines}줄{summary.truncated ? ` · ${HANDOVER_BRIEF_LIMIT_LABEL} 상한으로 절삭` : ''}<span className="handover-fold-hint"> · 눌러서 펼치기</span></span>
              </summary>
              <pre className="handover-fold-body" data-session-find-target={it.id} data-quote-source="true">{it.text}</pre>
            </details>
          </div>
        );
      }
      // TASK-238(DEC-376 · REQ-3): 앱이 보낸 메시지(chain·kickoff·approval-review) 및 중간보고 요청 프롬프트도 종류 라벨·줄 수와 함께 접는다.
      // 표시만 바꾸며 AI에게 가는 문구(it.text)는 그대로다. 새로 열면 접힘(펼침 상태 저장 없음).
      if (shouldFoldAppTurn(it.origin, it.text)) {
        const appSummary = summarizeAppTurn(it.origin, it.text);
        return (
          <div className={`turn user${jumpTargetClass}${settledClass}`} data-item-id={it.id} data-turn-jump-id={it.origin === 'user' ? it.id : undefined} data-quote-role="user">
            <div className="turn-head">
              <span className="turn-who">{ORIGIN_LABEL[it.origin] ?? '사용자'}</span>
              <span className="turn-time">{formatTime(it.at)}</span>
              {it.origin === 'user' && <span className="msg-sent-badge" title="메시지가 AI 세션으로 전송되었습니다">✓ 전송됨</span>}
            </div>
            <details className="handover-fold app-turn-fold" data-origin={it.origin}>
              <summary className="handover-fold-summary app-turn-fold-summary">
                <span>{appSummary.kindLabel}</span>
                <span className="muted small"> · 약 {appSummary.lines}줄<span className="handover-fold-hint"> · 눌러서 펼치기</span></span>
              </summary>
              <pre className="handover-fold-body" data-session-find-target={it.id} data-quote-source="true">{it.text}</pre>
            </details>
          </div>
        );
      }
      const { protocol, body } = splitDeepResearchMessage(stripInjectedPluginContext(it.text));
      const parsedQuote = parseQuotedMessage(body);
      return (
        <div className={`turn user${jumpTargetClass}${settledClass}`} data-item-id={it.id} data-turn-jump-id={it.origin === 'user' ? it.id : undefined} data-quote-role="user">
          <div className="turn-head">
            <span className="turn-who">{ORIGIN_LABEL[it.origin] ?? '사용자'}</span>
            <span className="turn-time">{formatTime(it.at)}</span>
            {/* TASK-175(TASK-087 후속): 방금 보낸 사용자 메시지의 전송됨 표시 — 턴 진행 중에도 항목 기준으로 유지된다. */}
            {it.origin === 'user' && <span className="msg-sent-badge" title="메시지가 AI 세션으로 전송되었습니다">✓ 전송됨</span>}
          </div>
          <div className="bubble" data-session-find-target={it.id}>
            {it.attachments && it.attachments.length > 0 && (
              <div className="user-attachments">
                {it.attachments.map((att, idx) => (
                  <button
                    key={`${att.path}:${idx}`}
                    type="button"
                    className="pill tone-accent attach-pill-btn"
                    onClick={() => onOpenMedia(att.path)}
                  >
                    📎 이미지 {idx + 1}
                  </button>
                ))}
              </div>
            )}
            {it.pathAttachments && it.pathAttachments.length > 0 && (
              <div className="user-attachments" aria-label="파일 및 폴더 첨부">
                {it.pathAttachments.map((attachment, i) => {
                  const { icon, label, name, size } = describeAttachment(attachment);
                  return (
                    <span key={i} className={`attach-chip path-attachment${attachment.missing ? ' is-missing' : ''}`}>
                      <span role="img" aria-label={label}>{icon}</span>
                      <span className="attach-name small" title={name}>{name}</span>
                      {size && <span className="small muted">{size}</span>}
                      {attachment.missing && <span className="attachment-missing-badge">원본 없음</span>}
                    </span>
                  );
                })}
              </div>
            )}
            {parsedQuote.quotes.length > 0 && (
              <div className="chat-quote-cards" aria-label="인용한 메시지" data-session-find-ignore="true">
                {parsedQuote.quotes.map((quote, idx) => (
                  <button
                    key={`${quote.sourceItemId}:${idx}`}
                    type="button"
                    className={`chat-quote-card is-${quote.sourceRole}`}
                    aria-label={`${quote.sourceRole === 'ai' ? 'AI 답변' : '내 메시지'} 인용 원문으로 이동: ${quote.excerpt}`}
                    onClick={() => onJumpToQuote(quote.sourceItemId, it.id, idx)}
                  >
                    <span className="chat-quote-card-head">
                      <span className={`chat-quote-role-badge is-${quote.sourceRole}`}>
                        {quote.sourceRole === 'ai' ? 'AI 답변' : '내 메시지'}
                      </span>
                      <span className="chat-quote-jump-hint">원문으로 이동 ↗</span>
                    </span>
                    <span className="chat-quote-card-excerpt">{quote.excerpt}</span>
                    {quote.comment !== '' && (
                      <span className="chat-quote-card-comment">↳ {quote.comment}</span>
                    )}
                  </button>
                ))}
                {jumpMissingQuoteIndex !== null && (
                  <div className="chat-quote-missing-notice" role="status">
                    {QUOTE_MISSING_NOTICE}
                  </div>
                )}
              </div>
            )}
            {parsedQuote.quotes.length > 0
              ? (parsedQuote.body !== '' && <div className="bubble-body" data-quote-source="true">{parsedQuote.body}</div>)
              : <div className="bubble-body" data-quote-source="true">{body}</div>}
            {protocol !== null && (
              <details className="deep-research-fold" data-session-find-ignore="true">
                <summary>🔍 딥리서치 프로토콜 적용</summary>
                <pre className="deep-research-fold-body">{protocol}</pre>
              </details>
            )}
          </div>
          {it.origin === 'user' && onUndoRun && (
            <div className="turn-actions">
              <button type="button" className="link-btn" disabled={undoBusy} onClick={() => onUndoToggle(it.turnId)}>
                ↩ 여기로 되돌리기
              </button>
              {isUndoTarget && (
                <div className="retry-banner undo-inline" role="region" aria-label="이 메시지 되돌리기 확인">
                  <div className="stack stack-tight">
                    <span>
                      {undoChangedFiles > 0
                        ? `이 턴 이후 변경된 파일 총 ${undoChangedFiles}개를 감지했습니다.`
                        : '이 사용자 턴과 이후 응답을 되돌립니다.'}
                    </span>
                    {undoChangedFilePaths.length > 0 && (
                      <ul className="ins-list" aria-label="변경된 파일 경로 목록">
                        {undoChangedFilePaths.map((filePath) => (
                          <li key={filePath} className="small mono">
                            <code>{sanitizeDisplayText(filePath, SHORT_CAP)}</code>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <button type="button" className="btn btn-sm btn-accent" disabled={undoBusy} onClick={() => onUndoRun(it.turnId, false)}>
                    대화만 되돌리기
                  </button>
                  {undoChangedFiles > 0 && (
                    <button type="button" className="btn btn-sm btn-danger" disabled={undoBusy} onClick={() => onUndoRun(it.turnId, true)}>
                      대화 + 파일 원복 ({undoChangedFiles}개)
                    </button>
                  )}
                  <button type="button" className="btn btn-sm btn-ghost" disabled={undoBusy} onClick={() => onUndoToggle(it.turnId)}>
                    취소
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      );
    }
    case 'assistant': {
      const proposals: DevExceptionProposalView[] = [];
      // TASK-731(GM03): 숨은 주석 마커가 없는 답변은 마커 해석을 모두 건너뛴다.
      const hasMarker = it.markdown.includes('<!--');
      const markdown = proposalProjectId === undefined || !hasMarker ? it.markdown : it.markdown.replace(
        /<!--\s*DEV-EXCEPTION-PROPOSAL:\s*(\{[\s\S]*?\})\s*-->/g,
        (_marker, json: string) => {
          if (it.streaming) return '';
          try {
            const proposal: unknown = JSON.parse(json);
            if (proposal && typeof proposal === 'object' && !Array.isArray(proposal)) {
              const { projectId, kind, pattern, reason } = proposal as Record<string, unknown>;
              if (typeof projectId === 'string' && projectId.trim() === proposalProjectId
                && (kind === 'command-prefix' || kind === 'path-prefix')
                && typeof pattern === 'string' && pattern.trim().length >= 3 && pattern.length <= 240 && isSafeProposalPattern(pattern)
                && typeof reason === 'string' && reason.trim() && reason.length <= 400) {
                proposals.push({ projectId: proposalProjectId, kind, pattern: pattern.trim(), reason: reason.trim() });
              }
            }
          } catch {
            // 손상된 마커는 제안 카드로 표시하지 않는다.
          }
          return '';
        },
      );
      const parsed = hasMarker ? parseUserChoice(markdown) : null;
      const choiceMarkdown = parsed?.markdown ?? markdown;
      const feedback = hasMarker ? parseFeedbackMarker(choiceMarkdown) : null;
      const feedbackMarkdown = feedback?.markdown ?? choiceMarkdown;
      const previewLinks = parsePreviewLinks(feedbackMarkdown);
      // TASK-745(SEC-GM02): THEME-DRAFT 마커 파싱은 완료된(!streaming) Head 세션 응답으로만 한정한다.
      const themeExtracted = hasMarker && !it.streaming && isHeadSession === true
        ? extractThemeDraftFromMessage(previewLinks.markdown, { permissionMode: themePermissionMode, projectId: themeProjectId })
        : { cleanedText: previewLinks.markdown.trim(), draft: null, warnings: EMPTY_STRING_ARRAY };
      const displayMarkdown = stripInternalBackendMarkers(themeExtracted.cleanedText);
      const draftLinks = previewLinks.links.filter((link) => link.automatic || link.featured === true);
      const artifactLinks = previewLinks.links.filter((link) => !link.automatic && link.featured !== true);
      const renderPreviewLinkActions = (links: typeof previewLinks.links) => onOpenPreviewLink && (
        <div className="preview-link-actions" aria-label="메시지 산출물">
          {links.map((link) => {
            const pathParts = splitPreviewLinkPath(link.path);
            const fileName = sanitizeDisplayText(pathParts.fileName, SHORT_CAP);
            const alreadyOpen = isPreviewLinkOpen(link.path, selectedPreviewPath);
            return (
              <div className="preview-link-item" key={link.path.toLowerCase()} title={sanitizeDisplayText(link.path, 512)}>
                <span className="preview-link-main">
                  <strong className="preview-link-name">{fileName}</strong>
                  {pathParts.folder !== '' && (
                    <span className="preview-link-path small secondary" title={sanitizeDisplayText(link.path, 512)}>
                      {sanitizeDisplayText(pathParts.folder, 512)}
                    </span>
                  )}
                </span>
                <span className="pill tone-accent">{link.automatic ? 'PREVIEW' : link.featured ? '초안' : '산출물'}</span>
                {alreadyOpen ? (
                  <button type="button" className="btn btn-ghost preview-link-open" aria-label={`프리뷰에 열려 있음: ${fileName}`} disabled>
                    ✓ 프리뷰에 열려 있음
                  </button>
                ) : (
                  <button type="button" className="btn btn-accent" aria-label={`프리뷰로 열기: ${fileName}`} onClick={() => onOpenPreviewLink(link.path)}>
                    👁 프리뷰로 열기
                  </button>
                )}
              </div>
            );
          })}
        </div>
      );
      const researchCitations = it.streaming ? [] : extractResearchCitations(previewLinks.markdown);
      return (
        <div className={`turn ai${jumpTargetClass}${!it.streaming ? settledClass : ''}`} data-item-id={it.id} data-quote-role="ai">
          <div className="turn-head">
            <span className="turn-who">{aiName}</span>
            <span className="turn-time">{formatTime(it.at)}</span>
          </div>
          {/* AI 출력은 말풍선 없이 플랫 문서형(Claude Code · AGY 스타일). 말풍선은 사용자 메시지만. */}
          <div className={`ai-body${it.streaming ? ' streaming' : ''}`} data-session-find-target={it.id} data-quote-source="true">
            <MarkdownView
              source={displayMarkdown}
              className="md md-inline"
              onRunCodeBlock={runCode?.onRunCodeBlock}
              onAbortCodeBlock={runCode?.onAbortCodeBlock}
            />
          </div>
          {draftLinks.length > 0 && renderPreviewLinkActions(draftLinks)}
          {onOpenPreviewLink && artifactLinks.length > 0 && (
            <details className="preview-links-fold" data-session-find-ignore="true">
              <summary className="preview-links-fold-summary">
                📎 산출물·참고 파일 {artifactLinks.length}건 <span className="muted small preview-links-fold-hint">· 눌러서 펼치기</span>
              </summary>
              {renderPreviewLinkActions(artifactLinks)}
            </details>
          )}
          {proposals.map((proposal, index) => <HeadExceptionProposal key={index}
            proposal={proposal} enabled={devModeEnabled === true} onApplied={onDevExceptionApplied} />)}
          {parsed && <DirectChoiceCard choice={parsed.choice} onSend={onSendChoice} disabled={choicesDisabled} />}
          {themeExtracted.draft && (
            <ThemeDraftApplyCard
              draft={themeExtracted.draft}
              warnings={themeExtracted.warnings}
              permissionMode={themePermissionMode}
            />
          )}
          {researchCitations.length >= 2 && (
            <DeepResearchReportCard
              markdown={previewLinks.markdown}
              citations={researchCitations}
              defaultCitationsCollapsed={defaultCitationsCollapsed}
            />
          )}
          {feedback && onSendFeedback && onStageFeedbackImage && (
            <FeedbackCard
              feedback={feedback.feedback}
              draftKey={`feedback:${it.turnId}:${it.id}`}
              alreadySent={feedbackAlreadySent}
              disabled={feedbackDisabled}
              onSend={onSendFeedback}
              onStageImage={onStageFeedbackImage}
            />
          )}
        </div>
      );
    }
    case 'thinking':
      return (
        <details className={`thinking${!it.streaming ? settledClass : ''}`}>
          <summary>
            {it.streaming ? <ThinkingTimer startedAt={it.at} visible={visible} animationsEnabled={animationsEnabled} announce /> : it.summarized ? '생각 요약 보기' : '생각 과정 보기'}
            {it.estimatedTokens ? ` · 약 ${fmtTokens(it.estimatedTokens)} 토큰` : ''}
          </summary>
          {it.text}
        </details>
      );
    case 'tool':
      return <ToolCard t={it} settled={settled && it.status !== 'running'} />;
    case 'media':
      return (
        <div className={`tool-card media-card${settledClass}`}>
          <span>
            <span className="tool-name">● 생성 미디어</span> <code>{sanitizeDisplayText(it.path, SHORT_CAP)}</code>
          </span>
          <button type="button" className="btn btn-accent" onClick={() => onOpenMedia(it.path)}>
            프리뷰에서 열기
          </button>
        </div>
      );
    case 'approval':
      if (approvalUnit !== null && approvalUnit.bundle.items.some((item) => item.approvalId === it.approvalId)) {
        if (!approvalUnit.isFirst) return null; // 묶음 카드는 묶음의 첫 항목 자리에 한 번만 그린다.
        return <>
          <ApprovalBundleCard bundle={approvalUnit.bundle} items={approvalUnit.items} onDecide={onDecide} />
          {onDevDiagnose && <DevDiagnoseButton onClick={() => onDevDiagnose(it)} />}
        </>;
      }
      return <ApprovalItem a={it} onDecide={onDecide} remoteApproval={remoteApproval} onDevDiagnose={onDevDiagnose} settled={settled && it.outcome !== null} />;
    case 'turn-end':
      return (
        <div className={`turn-sep${settledClass}`}>
          <span>{STOP_LABEL[it.stopReason] ?? '턴 종료'}</span>
          {it.usage && <span className="usage-badge">{usageText(it.usage)}</span>}
        </div>
      );
    case 'notice':
      if (isFailoverDividerNotice(it.text) || isCompactedDividerNotice(it.text)) {
        return (
          <div className={`failover-divider${settledClass}`} role="separator" aria-label={it.text}>
            <span data-session-find-target={it.id}>{failoverDividerLabel(sanitizeDisplayText(it.text, DETAIL_CAP))}</span>
          </div>
        );
      }
      return (
        <div className={`sys-ribbon ${it.level}${settledClass}`} role={it.level === 'error' ? 'alert' : undefined}>
          <span>{sanitizeDisplayText(it.text, DETAIL_CAP)}</span>
          {it.repeatCount !== undefined && it.repeatCount > 1 && <span className="pill tone-warn repeat-count" aria-label={`같은 오류 ${it.repeatCount}회 반복`}>×{it.repeatCount}</span>}
          <span className="pill tone-muted">{formatTime(it.at)}</span>
        </div>
      );
  }
});

function clearSessionFindMarks(root: HTMLElement) {
  root.querySelectorAll('mark.session-find-match').forEach((mark) => {
    mark.replaceWith(document.createTextNode(mark.textContent ?? ''));
  });
  root.querySelectorAll('[data-session-find-target]').forEach((target) => target.normalize());
}

function highlightSessionFindMatches(root: HTMLElement, query: string, matches: readonly SessionFindMatch[], currentMatch: SessionFindMatch | null) {
  clearSessionFindMarks(root);
  if (query.length === 0) return;
  const needle = query.toLocaleLowerCase();
  root.querySelectorAll<HTMLElement>('[data-session-find-target]').forEach((target) => {
    const itemId = target.dataset.sessionFindTarget;
    if (!itemId) return;
    const itemMatches = matches.filter((match) => match.itemId === itemId);
    if (itemMatches.length === 0) return;
    let occurrence = 0;
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let node = walker.nextNode();
    while (node) {
      textNodes.push(node as Text);
      node = walker.nextNode();
    }
    for (const textNode of textNodes) {
      if (textNode.parentElement?.closest('[data-session-find-ignore]')) continue; // 플로팅 버튼 등 검색 제외 표식(TASK-145)
      const text = textNode.textContent ?? '';
      const lower = text.toLocaleLowerCase();
      let from = 0;
      const ranges: Array<{ readonly start: number; readonly end: number }> = [];
      while (from < lower.length) {
        const start = lower.indexOf(needle, from);
        if (start < 0) break;
        ranges.push({ start, end: start + needle.length });
        from = start + needle.length;
      }
      const rangeStartOccurrence = occurrence;
      for (let index = ranges.length - 1; index >= 0; index -= 1) {
        const range = ranges[index]!;
        const domRange = document.createRange();
        domRange.setStart(textNode, range.start);
        domRange.setEnd(textNode, range.end);
        const mark = document.createElement('mark');
        mark.className = 'session-find-match';
        if (currentMatch?.itemId === itemId && currentMatch.occurrence === rangeStartOccurrence + index) mark.className += ' current';
        domRange.surroundContents(mark);
      }
      occurrence += ranges.length;
    }
  });
}

/** TASK-145(DEC-209): `↓ 맨 아래로` 버튼이 보이기 시작하는 바닥까지의 거리(px). */
export const JUMP_SHOW_DISTANCE_PX = 120;
/** 이 거리 안쪽(바닥 근처)이면 버튼을 숨긴다. 두 값 사이에서는 현재 상태를 유지한다(깜빡임 방지). */
export const JUMP_HIDE_DISTANCE_PX = 48;

/** TASK-326: 채팅 하단 판정 기본 임계 거리(px) 및 플로팅 새 메시지 1줄 미리보기 최대 글자 수. */
export const CHAT_BOTTOM_THRESHOLD_PX = 48;
export const NEW_MESSAGE_PREVIEW_MAX_CHARS = 36;

export interface ChatScrollMetrics {
  readonly scrollTop: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
}

export function canTrackChatScroll(
  visible: boolean,
  { clientHeight, scrollHeight }: Pick<ChatScrollMetrics, 'clientHeight' | 'scrollHeight'>,
): boolean {
  return visible && (clientHeight !== 0 || scrollHeight !== 0);
}

export function scrollToBottomSettled(
  element: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>,
  scheduler: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'>,
  onPosition: () => void,
  onDone: () => void,
) {
  let frameId: number;
  let framesRemaining = 2;
  let lastScrollTop: number;

  const movedUp = () => {
    const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    return element.scrollTop < Math.min(lastScrollTop, maxScrollTop) - 1;
  };
  const moveToBottom = () => {
    element.scrollTop = element.scrollHeight;
    lastScrollTop = element.scrollTop;
    onPosition();
  };
  const settle = () => {
    if (movedUp()) {
      onDone();
      return;
    }
    moveToBottom();
    framesRemaining -= 1;
    if (framesRemaining > 0) frameId = scheduler.requestAnimationFrame(settle);
    else onDone();
  };

  moveToBottom();
  frameId = scheduler.requestAnimationFrame(settle);
  return {
    movedUp,
    cancel: () => {
      scheduler.cancelAnimationFrame(frameId);
      onDone();
    },
  };
}

/** TASK-326: 현재 스크롤 위치가 최신 메시지 하단(thresholdPx 이내)인지 판정한다(순수 함수). */
export function isAtChatBottom(
  { scrollTop, clientHeight, scrollHeight }: ChatScrollMetrics,
  thresholdPx = CHAT_BOTTOM_THRESHOLD_PX,
): boolean {
  if (!Number.isFinite(scrollTop) || !Number.isFinite(clientHeight) || !Number.isFinite(scrollHeight)) return false;
  const limit = Number.isFinite(thresholdPx) ? Math.max(0, thresholdPx) : CHAT_BOTTOM_THRESHOLD_PX;
  return scrollHeight - (scrollTop + clientHeight) <= limit;
}

/** TASK-326: 플로팅 `↓ 새 메시지` 팝업의 최신 1줄 미리보기(기본 36자 말줄임)를 만든다. */
export function formatChatMessagePreview(
  item: ChatViewItem | undefined,
  maxChars = NEW_MESSAGE_PREVIEW_MAX_CHARS,
): string | null {
  if (!item) return null;
  let raw = '';
  switch (item.kind) {
    case 'assistant':
      raw = item.markdown;
      break;
    case 'user':
      raw = item.text;
      break;
    case 'tool':
      raw = item.title || item.name || '도구 실행';
      break;
    case 'thinking':
      return null;
    case 'media':
      raw = `생성 미디어 · ${splitPreviewLinkPath(item.path).fileName}`;
      break;
    case 'approval':
      raw = item.title ? `승인 요청 · ${item.title}` : '승인 요청';
      break;
    case 'notice':
      raw = item.text;
      break;
    case 'turn-end':
      return null;
  }
  const singleLine = sanitizeDisplayText(raw, Math.max(maxChars, 1) * 4)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/[`*_#>[\]]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (singleLine === '') return null;
  const limit = Math.max(1, Math.floor(maxChars));
  const chars = Array.from(singleLine);
  if (chars.length <= limit) return singleLine;
  return `${chars.slice(0, Math.max(1, limit - 1)).join('').trimEnd()}…`;
}

function chatItemTailSignature(item: ChatViewItem | undefined): string {
  if (!item) return '';
  switch (item.kind) {
    case 'assistant':
      return `a:${item.id}:${item.streaming ? 1 : 0}:${item.markdown.length}:${item.markdown.slice(-24)}`;
    case 'user':
      return `u:${item.id}:${item.text.length}`;
    case 'thinking':
      return `th:${item.id}:${item.text.length}`;
    case 'tool':
      return `tl:${item.id}:${item.status}:${item.output.length}:${item.inputDeltaChars}:${item.changes.length}`;
    case 'media':
      return `m:${item.id}:${item.path}`;
    case 'approval':
      return `ap:${item.id}:${item.outcome ?? 'open'}`;
    case 'notice':
      return `n:${item.id}:${item.repeatCount ?? 1}:${item.text.length}`;
    case 'turn-end':
      return `te:${item.id}:${item.stopReason}`;
  }
}

function isMessageNoticeable(item: ChatViewItem): boolean {
  return item.kind !== 'turn-end' && item.kind !== 'thinking';
}

function latestPreviewFrom(items: readonly ChatViewItem[]): string | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const preview = formatChatMessagePreview(items[i]);
    if (preview !== null) return preview;
  }
  return null;
}

/** TASK-326: 스마트 자동 스크롤 및 과거 열람 중 새 메시지 팝업 상태(순수 상태 머신). */
export interface ChatScrollJumpState {
  readonly atBottom: boolean;
  readonly unreadCount: number;
  readonly preview: string | null;
  readonly lastItemId: string | null;
  readonly lastTailSignature: string;
  readonly lastLength: number;
}

export function createChatScrollJumpState(items: readonly ChatViewItem[]): ChatScrollJumpState {
  const last = items[items.length - 1];
  return {
    atBottom: true,
    unreadCount: 0,
    preview: null,
    lastItemId: last?.id ?? null,
    lastTailSignature: chatItemTailSignature(last),
    lastLength: items.length,
  };
}

/**
 * TASK-326: 항목 목록 갱신 시 하단 고정 자동 스크롤 vs 과거 열람 중 새 메시지 누적을 판정한다.
 * - `prepend`(과거 기록 불러오기)은 마지막 항목 ID·서명이 바뀌지 않으므로 새 메시지 팝업을 오탐 띄우지 않는다.
 */
export function reconcileChatScrollItems(
  prev: ChatScrollJumpState,
  items: readonly ChatViewItem[],
): { readonly state: ChatScrollJumpState; readonly shouldAutoScroll: boolean } {
  if (items.length === 0) {
    return {
      state: {
        ...prev,
        unreadCount: 0,
        preview: null,
        lastItemId: null,
        lastTailSignature: '',
        lastLength: 0,
      },
      shouldAutoScroll: false,
    };
  }

  const last = items[items.length - 1]!;
  const nextLastId = last.id;
  const nextTailSig = chatItemTailSignature(last);

  let appendedItems: readonly ChatViewItem[] = [];
  let tailUpdated = false;

  if (prev.lastItemId === null) {
    appendedItems = items;
  } else if (nextLastId === prev.lastItemId) {
    tailUpdated = nextTailSig !== prev.lastTailSignature;
  } else {
    let prevIdx = -1;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i]?.id === prev.lastItemId) {
        prevIdx = i;
        break;
      }
    }
    if (prevIdx >= 0) {
      appendedItems = items.slice(prevIdx + 1);
    } else if (items.length >= prev.lastLength) {
      appendedItems = [last];
    }
  }

  const newMeaningful = appendedItems.filter(isMessageNoticeable);
  const hasNewTailActivity = newMeaningful.length > 0 || (tailUpdated && isMessageNoticeable(last));
  const hasAnyTailChange = appendedItems.length > 0 || tailUpdated;

  if (prev.atBottom || appendedItems.some((item) => item.kind === 'user' && item.origin === 'user')) {
    return {
      state: {
        atBottom: true,
        unreadCount: 0,
        preview: null,
        lastItemId: nextLastId,
        lastTailSignature: nextTailSig,
        lastLength: items.length,
      },
      shouldAutoScroll: hasAnyTailChange,
    };
  }

  if (!hasNewTailActivity) {
    return {
      state: {
        ...prev,
        lastItemId: nextLastId,
        lastTailSignature: nextTailSig,
        lastLength: items.length,
      },
      shouldAutoScroll: false,
    };
  }

  const nextUnread = newMeaningful.length > 0
    ? prev.unreadCount + newMeaningful.length
    : Math.max(1, prev.unreadCount);
  const nextPreview = latestPreviewFrom(newMeaningful.length > 0 ? newMeaningful : items) ?? prev.preview;

  return {
    state: {
      atBottom: false,
      unreadCount: nextUnread,
      preview: nextPreview,
      lastItemId: nextLastId,
      lastTailSignature: nextTailSig,
      lastLength: items.length,
    },
    shouldAutoScroll: false,
  };
}

/** TASK-326: 사용자 스크롤 이벤트 반영. 하단(<= thresholdPx) 도달 시 팝업을 자동 닫는다. */
export function reconcileChatScrollPosition(
  prev: ChatScrollJumpState,
  metrics: ChatScrollMetrics,
  thresholdPx = CHAT_BOTTOM_THRESHOLD_PX,
  lastTrackedScrollTop?: number,
): ChatScrollJumpState {
  const atBottom = isAtChatBottom(metrics, thresholdPx);
  if (atBottom) {
    if (!prev.atBottom && lastTrackedScrollTop !== undefined && metrics.scrollTop <= lastTrackedScrollTop) return prev;
    if (prev.atBottom && prev.unreadCount === 0 && prev.preview === null) return prev;
    return { ...prev, atBottom: true, unreadCount: 0, preview: null };
  }
  if (!prev.atBottom) return prev;
  if (lastTrackedScrollTop !== undefined && metrics.scrollTop >= lastTrackedScrollTop) return prev;
  return { ...prev, atBottom: false };
}

/** TASK-326: 플로팅 `↓ 새 메시지` 팝업 또는 맨 아래로 클릭 시 하단 고정 복원·팝업 닫힘. */
export function markChatJumpedToBottom(prev: ChatScrollJumpState): ChatScrollJumpState {
  if (prev.atBottom && prev.unreadCount === 0 && prev.preview === null) return prev;
  return { ...prev, atBottom: true, unreadCount: 0, preview: null };
}

export interface ChatNewMessagePopupProps {
  readonly count: number;
  readonly preview: string | null;
  readonly onJump: () => void;
}

/** TASK-326: 과거 대화 열람 중 새 대화 도착 시 채팅 하단 중앙에 띄우는 카카오톡식 점프 팝업. */
export function ChatNewMessagePopup({ count, preview, onJump }: ChatNewMessagePopupProps) {
  if (count <= 0) return null;
  const label = preview
    ? `새 메시지 ${count}건: ${preview} — 맨 아래로 이동`
    : `새 메시지 ${count}건 — 맨 아래로 이동`;
  return (
    <button
      type="button"
      className="v17-chat-new-msg-popup"
      aria-label={label}
      data-session-find-ignore="true"
      onClick={onJump}
    >
      <span className="v17-chat-new-msg-lead">↓ 새 메시지</span>
      <span className="v17-chat-new-msg-count">{count}</span>
      {preview && <span className="v17-chat-new-msg-preview">{preview}</span>}
    </button>
  );
}

/** 바닥까지 남은 거리로 버튼 표시 여부를 정한다(순수 함수). */
export function nextJumpButtonVisible(distanceFromBottom: number, current: boolean): boolean {
  if (!Number.isFinite(distanceFromBottom)) return current;
  if (distanceFromBottom >= JUMP_SHOW_DISTANCE_PX) return true;
  if (distanceFromBottom < JUMP_HIDE_DISTANCE_PX) return false;
  return current;
}

const EMPTY_STRING_ARRAY: readonly string[] = [];
const NO_FIND_DOCUMENTS: readonly SessionFindDocumentItem[] = [];
const INITIAL_SESSION_KEY = Symbol('initial-session');
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function NativeChatView({ view, aiName, loadingMore, onLoadMore, onLoadAllHistory, projectId, onDecide, onRetry, onOpenMedia, onOpenPreviewLink, selectedPreviewPath = null, onOpenTerminal, onUndoTurn, onSendChoice, onSendFeedback, onStageFeedbackImage, choicesDisabled = false, animationsEnabled = true, remoteApproval, sessionKey, contextUsedPct, manualCompactionAvailable = false, onCompactContext, onAddQuote, visible = true, deepResearchMode = false, isHead, devModeEnabled, onDevDiagnose, onDevExceptionApplied, permissionMode, roleDept, roleRank, roleScope, onQuickPrompt }: Props) {
  const customThemeStore = useCustomThemeStore();
  const effectiveThemePermissionMode: PermissionModeLike = permissionMode ?? customThemeStore.activePermissionMode;
  const diagnose = devModeEnabled && !choicesDisabled ? onDevDiagnose : undefined;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollContentRef = useRef<HTMLDivElement | null>(null);
  const quoteFabRef = useRef<HTMLDivElement | null>(null);
  const jumpHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpMissingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollSettleRef = useRef<ReturnType<typeof scrollToBottomSettled> | null>(null);
  const lastTrackedScrollTopRef = useRef(0);
  const lastTouchYRef = useRef<number | null>(null);
  const historyScrollRef = useRef<{ firstId: string | undefined; top: number; height: number } | null>(null);
  const findMarksRootRef = useRef<HTMLElement | null>(null);
  const showJumpRef = useRef(false);
  const prevSessionKeyRef = useRef<string | undefined | typeof INITIAL_SESSION_KEY>(INITIAL_SESSION_KEY);
  const prevVisibleRef = useRef(false);
  const scrollStateRef = useRef<ChatScrollJumpState>(createChatScrollJumpState(view.items));
  const [showJump, setShowJump] = useState(false);
  const [newMsgPopup, setNewMsgPopup] = useState<{ readonly count: number; readonly preview: string | null }>({ count: 0, preview: null });
  const [pendingQuote, setPendingQuote] = useState<Omit<ChatQuoteDraft, 'id' | 'comment'> | null>(null);
  const [jumpHighlightId, setJumpHighlightId] = useState<string | null>(null);
  const [jumpMissingTarget, setJumpMissingTarget] = useState<{ readonly itemId: string; readonly quoteIndex: number } | null>(null);
  const [undoTarget, setUndoTarget] = useState<string | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findIndex, setFindIndex] = useState(-1);
  // TASK-194-R1(DEC-275 · REQ-1): 최근 N턴 경량 렌더 + 컨텍스트 75% 경보 배너 상태.
  const [visibleTurns, setVisibleTurns] = useState(CHAT_WINDOW_PAGE_SIZE);
  const [contextWarnDismissed, setContextWarnDismissed] = useState(false);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const pendingTurnJumpIdRef = useRef<string | null>(null);
  const activeTurnFrameRef = useRef<number | null>(null);
  const findPreviousFocus = useRef<HTMLElement | null>(null);
  const minimapEntries = useMemo(() => buildChatTurnMinimapEntries(view.items), [view.items]);
  const userDeepResearchByTurn = useMemo(() => {
    const map = new Map<string, { readonly protocolApplied: boolean; readonly body: string }>();
    for (const item of view.items) {
      if (item.kind !== 'user') continue;
      const { protocol, body } = splitDeepResearchMessage(stripInjectedPluginContext(item.text));
      map.set(item.turnId, { protocolApplied: protocol !== null, body });
    }
    return map;
  }, [view.items]);
  const hasMinimap = minimapEntries.length >= CHAT_TURN_MINIMAP_MIN_TURNS;
  const effectiveActiveTurnId = useMemo(() => {
    if (activeTurnId !== null && minimapEntries.some((entry) => entry.id === activeTurnId)) return activeTurnId;
    return minimapEntries[minimapEntries.length - 1]?.id ?? null;
  }, [activeTurnId, minimapEntries]);

  const effectiveContextPct = useMemo<number | null>(() => {
    if (contextUsedPct !== undefined) return contextUsedPct;
    const u = view.usage;
    if (u && u.contextUsed !== null && u.contextSize) return Math.round((u.contextUsed / u.contextSize) * 100);
    return null;
  }, [contextUsedPct, view.usage]);
  const showContextWarn = shouldWarnContextUsage(effectiveContextPct, contextWarnDismissed);
  // TASK-194-R1(DEC-275): 항목 수가 아니라 실제 대화 턴 단위로 최근 N턴만 그리고 앞쪽 턴을 [이전 대화 N턴 더 보기]로 접는다.
  // 한 턴의 사용자 메시지·생각·도구·승인·응답은 항목 수와 무관하게 한 묶음으로 유지된다.
  const turnWindow = useMemo(() => sliceRecentTurnItems(view.items, visibleTurns), [view.items, visibleTurns]);
  const windowed = turnWindow;
  const ipc = useIpc();
  const runCode = useMemo(() => {
    if (!projectId || !ipc) return undefined;
    return {
      onRunCodeBlock: async (req: CodeBlockRunRequest): Promise<CodeBlockRunResult> => {
        const runId = req.runId ?? createCodeBlockRunId();
        const res = await ipc.invoke('shell:run-code-block', {
          projectId,
          runId,
          language: req.lang,
          code: req.code,
          ...(req.confirmedHighRisk === true ? { confirmedHighRisk: true } : {}),
        });
        return mapShellRunResponse(res);
      },
      onAbortCodeBlock: (runId: string) => {
        void ipc.invoke('shell:abort-code-block', { runId });
      },
    };
  }, [projectId, ipc]);
  const showHistoryBar = view.hasMore || windowed.hiddenTurnCount > 0;
  const snapshotHistoryScroll = () => {
    const el = scrollRef.current;
    if (el) historyScrollRef.current = { firstId: windowed.visible[0]?.id, top: el.scrollTop, height: el.scrollHeight };
  };
  const loadOlderTurns = () => {
    snapshotHistoryScroll();
    setVisibleTurns((count) => count + CHAT_WINDOW_PAGE_SIZE);
    if (windowed.hiddenTurnCount === 0 || view.hasMore) onLoadMore();
  };
  const loadAllTurns = () => {
    snapshotHistoryScroll();
    setVisibleTurns(Number.MAX_SAFE_INTEGER);
    void onLoadAllHistory?.();
  };

  const findDocuments = useMemo<readonly SessionFindDocumentItem[]>(() => !findOpen ? NO_FIND_DOCUMENTS : windowed.visible.flatMap<SessionFindDocumentItem>((item) => {
    if (item.kind === 'user') {
      const visibleText = stripInjectedPluginContext(item.text);
      const parsed = parseQuotedMessage(visibleText);
      return [{ id: item.id, kind: item.kind, text: parsed.quotes.length > 0 ? parsed.body : visibleText }];
    }
    if (item.kind === 'assistant') {
      return [{ id: item.id, kind: item.kind, text: item.markdown }];
    }
    if (item.kind === 'notice' && isFailoverDividerNotice(item.text)) {
      return [{ id: item.id, kind: 'user', text: item.text }];
    }
    return [];
  }), [findOpen, windowed.visible]);
  const findMatches = useMemo(() => findSessionMatches(findQuery, findDocuments), [findQuery, findDocuments]);
  const live = !view.exited && (view.state === 'STARTING' || view.state === 'BUSY');
  const streamingReply = live && view.state === 'BUSY' && view.items.some((item) => item.kind === 'assistant' && item.streaming);
  const liveIndicator = live ? (
    <div className={`chat-live-indicator${animationsEnabled ? '' : ' is-static'}`} role="status" aria-live="polite">
      <span className="chat-live-dots" aria-hidden="true"><span /><span /><span /></span>
      <span>{view.state === 'STARTING' ? '세션 시작 중' : `${aiName} ${streamingReply ? '답변 작성 중' : '응답 준비 중'}`}</span>
    </div>
  ) : null;

  const lastUserText = useMemo(() => {
    for (let i = view.items.length - 1; i >= 0; i -= 1) {
      const it = view.items[i];
      if (it?.kind === 'user' && it.origin === 'user') return stripInjectedPluginContext(it.text);
    }
    return null;
  }, [view.items]);

  const congested = useMemo(() => view.items.some(isNanoBanana503), [view.items]);
  const entries = useMemo(() => groupApprovalReviewItems(groupChatItems(windowed.visible)), [windowed.visible]);
  // 피드백 이력 판정에 전달하는 전체 배열에서 카드의 위치를 찾는다.
  const itemIndexByReference = useMemo(() => {
    const map = new Map<ChatViewItem, number>();
    view.items.forEach((item, index) => map.set(item, index));
    return map;
  }, [view.items]);
  // TASK-175(DEC-142): 같은 턴의 일반 승인 2건 이상은 묶음 카드 1장으로.
  const approvalUnits = useMemo(() => groupOpenApprovals(view.items.filter((item): item is ApprovalViewItem => item.kind === 'approval' && item.outcome === null).map(toApprovalEvent)), [view.items]);
  const approvalContext = useMemo(() => {
    const byId = new Map<string, { readonly bundle: ApprovalBundleUnit; readonly items: readonly ApprovalViewItem[]; readonly isFirst: boolean }>();
    const openItems = view.items.filter((item): item is ApprovalViewItem => item.kind === 'approval' && item.outcome === null);
    for (const unit of approvalUnits) {
      if (unit.kind !== 'bundle') continue;
      const items = unit.items.map((item) => openItems.find((candidate) => candidate.approvalId === item.approvalId)).filter((item): item is ApprovalViewItem => item !== undefined);
      const ids = new Set(unit.items.map((item) => item.approvalId));
      for (const id of ids) byId.set(id, { bundle: unit, items, isFirst: id === unit.items[0]?.approvalId });
    }
    return byId;
  }, [approvalUnits, view.items]);
  // 이미 사용자가 답한 선택 카드는 잠가 다시 답하거나(화면 전환 뒤 재활성 포함) 이전 선택을 덮어쓰지 못하게 한다(TASK-076).
  const pendingChoiceTurns = useMemo(() => new Set(pendingUserChoices(view).map((entry) => entry.turnId)), [view]);
  // 대상 사용자 턴부터 최신 턴까지 이후 모든 도구 변경 파일 경로를 누적 집계한다.
  const changedFromTurn = useMemo(() => {
    const map = new Map<string, readonly string[]>();
    const cumulative = new Set<string>();
    for (let i = view.items.length - 1; i >= 0; i -= 1) {
      const item = view.items[i];
      if (!item) continue;
      if (item.kind === 'tool') {
        item.changes.forEach((change) => cumulative.add(change.path));
      } else if (item.kind === 'user' && item.origin === 'user') {
        map.set(item.turnId, [...cumulative].reverse());
      }
    }
    return map;
  }, [view.items]);

  useEffect(() => {
    setFindOpen(false);
    setFindQuery('');
    setFindIndex(-1);
    setPendingQuote(null);
    setJumpHighlightId(null);
    setJumpMissingTarget(null);
    // TASK-194-R1(DEC-275): 세션이 바뀌면 턴 경량 렌더 창과 경보 배너 닫힘을 초기화한다.
    setVisibleTurns(CHAT_WINDOW_PAGE_SIZE);
    setContextWarnDismissed(false);
    setActiveTurnId(null);
    pendingTurnJumpIdRef.current = null;
  }, [sessionKey]);

  useEffect(() => () => {
    if (jumpHighlightTimerRef.current !== null) clearTimeout(jumpHighlightTimerRef.current);
    if (jumpMissingTimerRef.current !== null) clearTimeout(jumpMissingTimerRef.current);
    if (activeTurnFrameRef.current !== null) cancelAnimationFrame(activeTurnFrameRef.current);
    activeTurnFrameRef.current = null;
  }, []);

  const syncQuoteSelection = useCallback(() => {
    if (!onAddQuote) {
      setPendingQuote(null);
      return;
    }
    const root = scrollRef.current;
    if (!root || typeof window === 'undefined' || typeof window.getSelection !== 'function') return;
    setPendingQuote(extractQuoteSelection(root, window.getSelection()));
  }, [onAddQuote]);

  useEffect(() => {
    if (!onAddQuote) {
      setPendingQuote(null);
      return;
    }
    const onSelectionChange = () => syncQuoteSelection();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setPendingQuote((current) => {
        if (current === null) return null;
        window.getSelection()?.removeAllRanges();
        return null;
      });
    };
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && quoteFabRef.current?.contains(target)) return;
      setPendingQuote(null);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [onAddQuote, syncQuoteSelection]);

  const commitPendingQuote = () => {
    if (!pendingQuote || !onAddQuote) return;
    onAddQuote(pendingQuote);
    if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
      window.getSelection()?.removeAllRanges();
    }
    setPendingQuote(null);
  };

  const jumpToQuoteSource = useCallback((sourceItemId: string, originItemId: string, quoteIndex: number) => {
    const root = scrollRef.current;
    if (!root) return;
    const target = Array.from(root.querySelectorAll<HTMLElement>('[data-item-id]'))
      .find((el) => el.dataset.itemId === sourceItemId);
    if (!target) {
      setJumpMissingTarget({ itemId: originItemId, quoteIndex });
      if (jumpMissingTimerRef.current !== null) clearTimeout(jumpMissingTimerRef.current);
      jumpMissingTimerRef.current = setTimeout(() => {
        jumpMissingTimerRef.current = null;
        setJumpMissingTarget(null);
      }, 4_500);
      return;
    }
    setJumpMissingTarget(null);
    if (jumpMissingTimerRef.current !== null) {
      clearTimeout(jumpMissingTimerRef.current);
      jumpMissingTimerRef.current = null;
    }
    const fold = target.querySelector<HTMLDetailsElement>('details');
    if (fold && !fold.open) fold.open = true;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setJumpHighlightId(sourceItemId);
    if (jumpHighlightTimerRef.current !== null) clearTimeout(jumpHighlightTimerRef.current);
    jumpHighlightTimerRef.current = setTimeout(() => {
      jumpHighlightTimerRef.current = null;
      setJumpHighlightId(null);
    }, QUOTE_JUMP_HIGHLIGHT_MS);
  }, []);

  useEffect(() => {
    setFindIndex(findQuery.length > 0 && findMatches.length > 0 ? 0 : -1);
  }, [findQuery]);

  const canOpenFind = useCallback(() => {
    if (document.querySelector('[role="dialog"][aria-modal="true"]')) return false;
    const el = scrollRef.current;
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }, []);

  const openFind = useCallback(() => {
    if (!canOpenFind()) return;
    findPreviousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFindOpen(true);
  }, [canOpenFind]);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindQuery('');
    const previous = findPreviousFocus.current;
    window.requestAnimationFrame(() => previous?.focus());
  }, []);

  const navigateFind = useCallback((direction: 1 | -1) => {
    setFindIndex((current) => nextSessionFindIndex(current, findMatches.length, direction));
  }, [findMatches.length]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLocaleLowerCase() === 'f') {
        if (!canOpenFind()) return;
        event.preventDefault();
        event.stopPropagation();
        openFind();
      } else if (findOpen && event.key === 'F3') {
        if (!canOpenFind()) return;
        event.preventDefault();
        event.stopPropagation();
        navigateFind(event.shiftKey ? -1 : 1);
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [canOpenFind, findOpen, navigateFind, openFind]);

  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    if (!findOpen || !findQuery.trim()) {
      if (findMarksRootRef.current === root) clearSessionFindMarks(root);
      findMarksRootRef.current = null;
      return;
    }
    const currentMatch = findIndex >= 0 ? findMatches[findIndex] ?? null : null;
    highlightSessionFindMatches(root, findQuery, findMatches, currentMatch);
    findMarksRootRef.current = root;
    if (!currentMatch) return;
    const targets = Array.from(root.querySelectorAll<HTMLElement>('[data-session-find-target]'));
    const target = targets.find((item) => item.dataset.sessionFindTarget === currentMatch.itemId);
    if (!target) return;
    let detail = target.closest('details');
    while (detail) {
      detail.open = true;
      detail = detail.parentElement?.closest('details') ?? null;
    }
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [findOpen, findQuery, findMatches, findIndex, view.items]);
  const runUndo = useCallback(async (turnId: string, revertFiles: boolean) => {
    if (!onUndoTurn || undoBusy) return;
    setUndoBusy(true);
    try {
      const result = await onUndoTurn(turnId, revertFiles);
      if (result.ok) setUndoTarget(null);
    } finally {
      setUndoBusy(false);
    }
  }, [onUndoTurn, undoBusy]);
  const handleSendChoice = useCallback((value: string) => {
    onSendChoice?.(value);
  }, [onSendChoice]);
  const handleUndoToggle = useCallback((id: string) => {
    setUndoTarget((current) => current === id ? null : id);
  }, []);
  const handleUndoRun = useCallback((id: string, revertFiles: boolean) => {
    void runUndo(id, revertFiles);
  }, [runUndo]);

  // 사용자가 바닥 근처에 있을 때만 따라 내려간다(위로 읽는 중이면 위치 유지 + `↓ 새 메시지` 플로팅 팝업).
  const syncJumpButton = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const next = nextJumpButtonVisible(el.scrollHeight - el.scrollTop - el.clientHeight, showJumpRef.current);
    if (next !== showJumpRef.current) {
      showJumpRef.current = next;
      setShowJump(next);
    }
  }, []);
  const startBottomSettle = useCallback((el: HTMLElement) => {
    scrollSettleRef.current?.cancel();
    scrollSettleRef.current = scrollToBottomSettled(el, window, () => {
      lastTrackedScrollTopRef.current = el.scrollTop;
      syncJumpButton();
    }, () => {
      scrollSettleRef.current = null;
    });
  }, [syncJumpButton]);
  useIsomorphicLayoutEffect(() => () => {
    scrollSettleRef.current?.cancel();
    historyScrollRef.current = null;
    prevVisibleRef.current = false;
  }, [sessionKey, visible]);
  useIsomorphicLayoutEffect(() => {
    const el = scrollRef.current;
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    const isInitialOrSwitch = prevSessionKeyRef.current !== sessionKey;
    prevSessionKeyRef.current = sessionKey;
    const isInitialLoadFromEmpty = scrollStateRef.current.lastLength === 0 && view.items.length > 0;
    if (visible && (isInitialOrSwitch || isInitialLoadFromEmpty || !wasVisible)) {
      scrollStateRef.current = createChatScrollJumpState(view.items);
      showJumpRef.current = false;
      setShowJump(false);
      setNewMsgPopup({ count: 0, preview: null });
      if (el) startBottomSettle(el);
      return;
    }
    if (!visible) return;
    const previous = scrollStateRef.current;
    const { state: next, shouldAutoScroll } = reconcileChatScrollItems(previous, view.items);
    if (!previous.atBottom && next.atBottom) historyScrollRef.current = null;
    scrollStateRef.current = next;
    setNewMsgPopup((cur) => (cur.count === next.unreadCount && cur.preview === next.preview ? cur : { count: next.unreadCount, preview: next.preview }));
    if (el && (shouldAutoScroll || (next.atBottom && live))) {
      startBottomSettle(el);
    } else {
      syncJumpButton();
    }
  }, [view.items, live, sessionKey, visible, startBottomSettle, syncJumpButton]);

  const firstVisibleId = windowed.visible[0]?.id;
  useIsomorphicLayoutEffect(() => {
    const el = scrollRef.current;
    const history = historyScrollRef.current;
    if (!visible || !el || !history) return;
    if (firstVisibleId !== history.firstId && windowed.visible.some((item) => item.id === history.firstId)) {
      el.scrollTop = history.top + (el.scrollHeight - history.height);
      lastTrackedScrollTopRef.current = el.scrollTop;
      syncJumpButton();
    }
    historyScrollRef.current = loadingMore ? { firstId: firstVisibleId, top: el.scrollTop, height: el.scrollHeight } : null;
  }, [visible, firstVisibleId, windowed.visible, visibleTurns, loadingMore, syncJumpButton]);

  const hasItemsOrHistory = view.items.length > 0 || view.hasMore;
  useIsomorphicLayoutEffect(function observeChatSize() {
    const el = scrollRef.current;
    if (!visible || !el || typeof ResizeObserver === 'undefined') return;
    const resize = new ResizeObserver(() => {
      if (!scrollStateRef.current.atBottom) return;
      if (isAtChatBottom(el, 0)) return;
      el.scrollTop = el.scrollHeight;
      lastTrackedScrollTopRef.current = el.scrollTop;
      syncJumpButton();
    });
    resize.observe(el);
    if (scrollContentRef.current) resize.observe(scrollContentRef.current);
    return () => resize.disconnect();
  }, [visible, hasItemsOrHistory, syncJumpButton]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el || !canTrackChatScroll(visible, el)) return;
    setPendingQuote((current) => (current === null ? null : null));
    const settle = scrollSettleRef.current;
    if (settle) {
      if (!settle.movedUp()) return;
      settle.cancel();
    }
    const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const previousTop = Math.min(lastTrackedScrollTopRef.current, maxScrollTop);
    lastTrackedScrollTopRef.current = el.scrollTop;
    if (historyScrollRef.current) historyScrollRef.current.top = el.scrollTop;
    const next = reconcileChatScrollPosition(scrollStateRef.current, el, undefined, previousTop);
    scrollStateRef.current = next;
    setNewMsgPopup((cur) => (cur.count === next.unreadCount && cur.preview === next.preview ? cur : { count: next.unreadCount, preview: next.preview }));
    syncJumpButton();
    // TASK-731(GM16): 미니맵 현재 위치는 말풍선 좌표를 모두 읽으므로 프레임당 한 번만 맞춘다.
    if (typeof requestAnimationFrame !== 'function') syncActiveTurnId();
    else activeTurnFrameRef.current ??= requestAnimationFrame(() => {
      activeTurnFrameRef.current = null;
      syncActiveTurnId();
    });
  };
  const syncActiveTurnId = useCallback(() => {
    if (!hasMinimap) return;
    const el = scrollRef.current;
    if (!el) return;
    const nodes = el.querySelectorAll<HTMLElement>('[data-turn-jump-id]');
    if (nodes.length === 0) return;
    const containerTop = el.getBoundingClientRect().top;
    let chosen: string | null = nodes[0]?.dataset.turnJumpId ?? null;
    for (const node of nodes) {
      const id = node.dataset.turnJumpId;
      if (!id) continue;
      if (node.getBoundingClientRect().top <= containerTop + 80) chosen = id;
      else break;
    }
    if (chosen !== null) setActiveTurnId((prev) => (prev === chosen ? prev : chosen));
  }, [hasMinimap]);
  const scrollToTurnElement = useCallback((turnItemId: string): boolean => {
    const el = scrollRef.current;
    if (!el) return false;
    const target = Array.from(el.querySelectorAll<HTMLElement>('[data-turn-jump-id]'))
      .find((node) => node.dataset.turnJumpId === turnItemId);
    if (!target) return false;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return true;
  }, []);
  useEffect(() => {
    const pendingId = pendingTurnJumpIdRef.current;
    if (pendingId === null) return;
    if (!windowed.visible.some((item) => item.id === pendingId)) return;
    if (scrollToTurnElement(pendingId)) pendingTurnJumpIdRef.current = null;
  }, [windowed.visible, scrollToTurnElement]);
  const interruptBottomFollow = () => {
    const el = scrollRef.current;
    if (!visible || !el) return;
    scrollSettleRef.current?.cancel();
    if (el.scrollHeight > el.clientHeight) {
      scrollStateRef.current = { ...scrollStateRef.current, atBottom: false };
    }
  };
  const jumpToBottom = () => {
    const el = scrollRef.current;
    if (!visible || !el) return;
    scrollStateRef.current = markChatJumpedToBottom(scrollStateRef.current);
    showJumpRef.current = false;
    setShowJump(false);
    setNewMsgPopup({ count: 0, preview: null });
    startBottomSettle(el);
  };
  const handleMinimapJump = useCallback((entry: ChatTurnMinimapEntry) => {
    setActiveTurnId(entry.id);
    if (entry.index === entry.total) {
      pendingTurnJumpIdRef.current = null;
      const el = scrollRef.current;
      if (!visible || !el) return;
      scrollStateRef.current = markChatJumpedToBottom(scrollStateRef.current);
      showJumpRef.current = false;
      setShowJump(false);
      setNewMsgPopup({ count: 0, preview: null });
      startBottomSettle(el);
      return;
    }
    scrollSettleRef.current?.cancel();
    scrollStateRef.current = { ...scrollStateRef.current, atBottom: false };
    if (windowed.visible.some((item) => item.id === entry.id)) {
      pendingTurnJumpIdRef.current = null;
      scrollToTurnElement(entry.id);
      return;
    }
    pendingTurnJumpIdRef.current = entry.id;
    setVisibleTurns(Number.MAX_SAFE_INTEGER);
  }, [visible, windowed.visible, scrollToTurnElement, startBottomSettle]);

  if (view.items.length === 0 && !view.hasMore) {
    const isHeadRole = isHead === true || roleRank === 'Head';
    const roleIntro = roleScope && roleScope.trim() !== ''
      ? roleScope.trim()
      : isHeadRole
        ? '기획 정리, 작업 분배, 실무 보고서 검수를 총괄하는 지휘실(Head)입니다.'
        : '지휘실에서 배정받은 구현·점검 작업을 수행하는 실무 부서입니다.';
    const quickPrompts = isHeadRole
      ? [
          '현재 프로젝트 상태를 요약해 줘',
          '다음에 진행할 핵심 작업을 제안해 줘',
          '기획서 기준으로 우선순위를 정리해 줘',
        ]
      : [
          '현재 담당 영역 구조를 먼저 파악해 줘',
          '핵심 파일과 테스트 현황을 확인해 줘',
          '지금 바로 진행할 수 있는 개선점을 정리해 줘',
        ];
    const sendQuickPrompt = onQuickPrompt ?? onRetry;
    return (
      <div className="stream" ref={scrollRef} onScroll={onScroll} data-theme-bg-zone="chat">
        {findOpen && (
          <SessionFindBar
            query={findQuery}
            current={findIndex}
            total={findMatches.length}
            onQuery={setFindQuery}
            onPrevious={() => navigateFind(-1)}
            onNext={() => navigateFind(1)}
            onClose={closeFind}
          />
        )}
        {(!live || onOpenTerminal) && (
          <div className="empty">
            {!live && (
              <div className="card stack" data-testid="chat-empty-intro">
                <strong>{roleDept ? `${roleDept} (${aiName})` : aiName}</strong>
                <span className="small secondary">{roleIntro}</span>
                <span className="small muted">아직 대화가 없습니다. 아래 예시 질문을 눌러 바로 시작하거나 작성창에 직접 입력해 보세요.</span>
                <div className="row row-wrap" role="group" aria-label="예시 질문">
                  {quickPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="q-chip"
                      disabled={choicesDisabled}
                      onClick={() => sendQuickPrompt(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {onOpenTerminal && (
              <button type="button" className="btn btn-sm" onClick={onOpenTerminal}>
                비상 터미널로 전환
              </button>
            )}
          </div>
        )}
        {liveIndicator}
      </div>
    );
  }

  return (
    <div className={`chat-stream-shell${hasMinimap ? ' has-minimap' : ''}`} data-theme-bg-zone="chat">
      <ChatTurnMinimap entries={minimapEntries} activeId={effectiveActiveTurnId} onJump={handleMinimapJump} />
      <div
        className="stream"
        ref={scrollRef}
        aria-live="polite"
        tabIndex={0}
        onScroll={onScroll}
      onWheel={(event) => { if (event.deltaY < 0) interruptBottomFollow(); }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.altKey || event.metaKey) return;
        const target = event.target;
        if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return;
        if (event.key === 'PageUp' || event.key === 'Home' || event.key === 'ArrowUp') interruptBottomFollow();
      }}
      onTouchStart={(event) => { lastTouchYRef.current = event.touches[0]?.clientY ?? null; }}
      onTouchMove={(event) => {
        const y = event.touches[0]?.clientY ?? null;
        if (y !== null && lastTouchYRef.current !== null && y > lastTouchYRef.current) interruptBottomFollow();
        lastTouchYRef.current = y;
      }}
      onMouseUp={onAddQuote ? syncQuoteSelection : undefined}
    >
      <div className="stream-content" ref={scrollContentRef}>
        {findOpen && (
          <SessionFindBar
            query={findQuery}
            current={findIndex}
            total={findMatches.length}
            onQuery={setFindQuery}
            onPrevious={() => navigateFind(-1)}
            onNext={() => navigateFind(1)}
            onClose={closeFind}
          />
        )}
        {pendingQuote !== null && onAddQuote && (
          <div
            className="chat-quote-fab-bar"
            ref={quoteFabRef}
            role="toolbar"
            aria-label="선택 문구 인용"
            data-session-find-ignore="true"
          >
            <span className="chat-quote-fab-preview">{pendingQuote.excerpt}</span>
            <button
              type="button"
              className="btn btn-sm btn-accent chat-quote-fab-btn"
              onMouseDown={(event) => event.preventDefault()}
              onClick={commitPendingQuote}
            >
              💬 인용 · 댓글
            </button>
            <button
              type="button"
              className="chip-x chat-quote-fab-close"
              aria-label="인용 선택 닫기"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setPendingQuote(null);
                if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
                  window.getSelection()?.removeAllRanges();
                }
              }}
            >
              ×
            </button>
          </div>
        )}
        {showHistoryBar && (
          <div className="chat-history-bar">
            <button type="button" className="btn btn-sm chat-more chat-load-more" disabled={loadingMore} onClick={loadOlderTurns}>
              {loadingMore ? '이전 대화 읽는 중…' : '이전 대화 더 보기'}
            </button>
            <button type="button" className="btn btn-sm chat-load-all" disabled={loadingMore} onClick={loadAllTurns}>
              처음까지 모두 불러오기
            </button>
          </div>
        )}
        {showContextWarn && effectiveContextPct !== null && (
          <div className="chat-context-warn" role="status" aria-live="polite">
            <span className="chat-context-warn-text">
              컨텍스트 사용량 {Math.round(effectiveContextPct)}% — 대화가 길어져 한도 소모가 빨라집니다.
            </span>
            {manualCompactionAvailable && onCompactContext && (
              <button
                type="button"
                className="btn btn-sm btn-accent chat-context-compact"
                disabled={view.state !== 'IDLE_PROMPT'}
                title={view.state !== 'IDLE_PROMPT' ? '응답 또는 도구 실행이 끝난 뒤 압축할 수 있습니다' : '현재 대화 문맥을 압축합니다'}
                onClick={() => {
                  setContextWarnDismissed(true);
                  onCompactContext();
                }}
              >
                컨텍스트 압축
              </button>
            )}
            <button
              type="button"
              className="link-btn chat-context-warn-close"
              aria-label="컨텍스트 경고 닫기"
              onClick={() => setContextWarnDismissed(true)}
            >
              ✕
            </button>
          </div>
        )}
        {congested && (
          <div className="retry-banner" role="alert">
            <span>
              <strong>503 · NanoBanana 서버 혼잡</strong> · 서버가 이미지 생성 요청을 일시적으로 거절했습니다.
            </span>
            <button
              className="btn btn-accent btn-sm"
              type="button"
              disabled={lastUserText === null || view.state !== 'IDLE_PROMPT'}
              onClick={() => lastUserText !== null && onRetry(lastUserText)}
            >
              다시 시도
            </button>
          </div>
        )}
        {entries.map((entry, entryIndex) => {
          const isLastEntry = entryIndex === entries.length - 1;
          if (entry.kind === 'activity-group') {
            return <ActivityGroupCard key={entry.id} group={entry} onDecide={onDecide} visible={visible} animationsEnabled={animationsEnabled} remoteApproval={remoteApproval} onDevDiagnose={diagnose} settled={!isLastEntry && !entry.running} />;
          }
          if (entry.kind === 'approval-review-fold') {
            return <ApprovalReviewFold key={entry.id} entry={entry} aiName={aiName} settled={!isLastEntry} />;
          }
          const item = entry.item;
          const turnId = 'turnId' in item ? item.turnId : '';
          const cardIndex = itemIndexByReference.get(item) ?? -1;
          const isJumpTarget = jumpHighlightId === item.id;
          const isUndoTarget = undoTarget === turnId;
          const settled = !isLastEntry
            && !isJumpTarget
            && !isUndoTarget
            && !(item.kind === 'assistant' && item.streaming)
            && !(item.kind === 'thinking' && item.streaming)
            && !(item.kind === 'approval' && item.outcome === null)
            && !(item.kind === 'tool' && item.status === 'running');
          let feedbackAlreadySent = false;
          if (item.kind === 'assistant' && onSendFeedback && onStageFeedbackImage && cardIndex >= 0 && item.markdown.includes('<!--')) {
            const parsedChoice = parseUserChoice(item.markdown);
            const parsedFeedback = parseFeedbackMarker(parsedChoice?.markdown ?? item.markdown);
            if (parsedFeedback) {
              feedbackAlreadySent = isFeedbackAlreadySent(view.items, cardIndex, parsedFeedback.feedback.title);
            }
          }
          const userResearchMeta = userDeepResearchByTurn.get(turnId);
          const defaultCitationsCollapsed = item.kind === 'assistant'
            ? resolveTurnCitationsCollapsed({
              deepResearchMode,
              userProtocolApplied: userResearchMeta?.protocolApplied,
              userBody: userResearchMeta?.body,
            })
            : false;
          return (
            <ChatItemCard
              key={item.id}
              item={item}
              aiName={aiName}
              onDecide={onDecide}
              remoteApproval={remoteApproval}
              onOpenMedia={onOpenMedia}
              onOpenPreviewLink={onOpenPreviewLink}
              selectedPreviewPath={selectedPreviewPath}
              onSendChoice={handleSendChoice}
              onSendFeedback={onSendFeedback}
              onStageFeedbackImage={onStageFeedbackImage}
              choicesDisabled={choicesDisabled || !pendingChoiceTurns.has(turnId)}
              feedbackDisabled={choicesDisabled}
              feedbackAlreadySent={feedbackAlreadySent}
              isUndoTarget={isUndoTarget}
              undoBusy={undoBusy}
              undoChangedFiles={changedFromTurn.get(turnId)?.length ?? 0}
              undoChangedFilePaths={changedFromTurn.get(turnId) ?? EMPTY_STRING_ARRAY}
              onUndoToggle={handleUndoToggle}
              onUndoRun={onUndoTurn ? handleUndoRun : undefined}
              visible={visible}
              isHeadSession={isHead === true || roleRank === 'Head'}
              proposalProjectId={isHead ? projectId : undefined}
              themeProjectId={projectId}
              themePermissionMode={effectiveThemePermissionMode}
              devModeEnabled={devModeEnabled && !choicesDisabled}
              onDevDiagnose={diagnose}
              onDevExceptionApplied={onDevExceptionApplied}
              animationsEnabled={animationsEnabled}
              approvalUnit={item.kind === 'approval' ? (approvalContext.get(item.approvalId) ?? null) : null}
              isJumpTarget={isJumpTarget}
              jumpMissingQuoteIndex={jumpMissingTarget?.itemId === item.id ? jumpMissingTarget.quoteIndex : null}
              onJumpToQuote={jumpToQuoteSource}
              runCode={runCode}
              defaultCitationsCollapsed={defaultCitationsCollapsed}
              settled={settled}
            />
          );
        })}
        {liveIndicator}
        <ChatNewMessagePopup count={newMsgPopup.count} preview={newMsgPopup.preview} onJump={jumpToBottom} />
        {showJump && newMsgPopup.count === 0 && (
          <button type="button" className="btn btn-sm chat-jump-bottom" aria-label="대화 맨 아래로 이동" data-session-find-ignore="true" onClick={jumpToBottom}>
            ↓ 맨 아래로
          </button>
        )}
      </div>
      </div>
    </div>
  );
}
