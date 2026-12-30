/**
 * AI-Stro Beta 2.1.2 모바일 `🌳 작업 트리` 실조회(`hub:work-tree`) 뷰 (`DEC-33` 인라인 스타일 0건)
 * 근거: TASK-579 · app/src/renderer/logic/work-tree.ts
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AiStroIpcBridge, WorkTreeResponse } from '../../../../contracts/ipc-channels';
import {
  groupTopicsWithNodes,
  isClosedStatus,
  workTreeStatusMeta,
  type WorkTreeNodeView,
  type WorkTreeTopicGroup,
} from '../../logic/work-tree';

export type MobileWorkTreeFilter = 'all' | 'active' | 'done';

export interface MobileWorkTreeViewProps {
  readonly projectId: string | null;
  readonly ipc: AiStroIpcBridge | null;
  readonly onOpenAiChat?: (ai: string) => void;
  readonly initialData?: WorkTreeResponse | null;
  readonly initialError?: string | null;
  readonly initialLoading?: boolean;
  readonly initialFilter?: MobileWorkTreeFilter;
}

const FILTER_OPTIONS: readonly { readonly id: MobileWorkTreeFilter; readonly label: string }[] = [
  { id: 'all', label: '전체' },
  { id: 'active', label: '진행 중' },
  { id: 'done', label: '완료' },
] as const;

const AI_BADGE_LABEL: Readonly<Record<string, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  copilot: 'Copilot',
  deepseek: 'DeepSeek',
  grok: 'Grok',
};

function formatAiLabel(ai: string | null): string {
  if (!ai) return '미지정';
  return AI_BADGE_LABEL[ai.toLowerCase()] ?? ai;
}

export interface MobileWorkTreeDisplayGroup {
  readonly group: WorkTreeTopicGroup;
  readonly visibleNodes: readonly WorkTreeNodeView[];
  readonly defaultOpen: boolean;
}

export function buildMobileWorkTreeGroups(
  data: WorkTreeResponse | null,
  filter: MobileWorkTreeFilter,
): { readonly groups: readonly MobileWorkTreeDisplayGroup[]; readonly totalCount: number } {
  if (!data || data.nodes.length === 0) {
    return { groups: [], totalCount: 0 };
  }
  const grouped = groupTopicsWithNodes(data.topics, data.nodes, {
    sort: 'recent',
    expandAll: true,
  });

  const displayGroups: MobileWorkTreeDisplayGroup[] = [];
  let totalCount = 0;

  for (const group of grouped) {
    const visibleNodes = group.nodes.filter((node) => {
      if (filter === 'active') return !isClosedStatus(node.status);
      if (filter === 'done') return isClosedStatus(node.status);
      return true;
    });
    if (visibleNodes.length === 0) continue;
    totalCount += visibleNodes.length;
    displayGroups.push({
      group,
      visibleNodes,
      defaultOpen: !group.allDone || filter === 'done',
    });
  }

  return { groups: displayGroups, totalCount };
}

export function MobileWorkTreeView({
  projectId,
  ipc,
  onOpenAiChat,
  initialData = null,
  initialError = null,
  initialLoading = false,
  initialFilter = 'all',
}: MobileWorkTreeViewProps) {
  const [filter, setFilter] = useState<MobileWorkTreeFilter>(initialFilter);
  const [data, setData] = useState<WorkTreeResponse | null>(initialData);
  const [loading, setLoading] = useState<boolean>(initialLoading);
  const [error, setError] = useState<string | null>(initialError);
  const requestSeqRef = useRef(0);

  const loadWorkTree = useCallback(async () => {
    if (!ipc || !projectId) {
      setLoading(false);
      return;
    }
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const response = await ipc.invoke('hub:work-tree', { projectId });
      if (seq !== requestSeqRef.current) return;
      if (!response || response.ok === false) {
        setData(null);
        setError(response?.error?.trim() || '작업 트리를 불러오지 못했습니다.');
        return;
      }
      setData(response);
      setError(null);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setData(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [ipc, projectId]);

  useEffect(() => {
    if (!ipc || !projectId) return;
    void loadWorkTree();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [ipc, projectId, loadWorkTree]);

  const { groups, totalCount } = useMemo(
    () => buildMobileWorkTreeGroups(data, filter),
    [data, filter],
  );

  const emptyMessage = useMemo(() => {
    if (!projectId && !data) return '연결된 프로젝트가 없습니다.';
    if (filter === 'active') return '진행 중인 작업이 없습니다.';
    if (filter === 'done') return '완료된 작업이 없습니다.';
    return '표시할 작업 트리가 없습니다.';
  }, [projectId, data, filter]);

  return (
    <section className="mobile-worktree" aria-label="작업 트리">
      <div className="mobile-worktree-toolbar">
        <div className="mobile-worktree-filters" role="tablist" aria-label="작업 트리 상태 필터">
          {FILTER_OPTIONS.map((option) => {
            const isActive = filter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={isActive ? 'mobile-worktree-filter-btn is-active' : 'mobile-worktree-filter-btn'}
                onClick={() => setFilter(option.id)}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        <div className="mobile-worktree-actions">
          <span className="mobile-worktree-count" aria-label={`총 ${totalCount}건`}>
            총 {totalCount}건
          </span>
          <button
            type="button"
            className="mobile-worktree-refresh-btn"
            onClick={() => void loadWorkTree()}
            disabled={loading || !ipc || !projectId}
          >
            {loading ? '불러오는 중…' : '새로고침'}
          </button>
        </div>
      </div>

      {loading && !data ? (
        <div className="mobile-worktree-state" role="status" aria-live="polite">
          <p className="mobile-worktree-state-text">작업 트리를 불러오는 중입니다…</p>
        </div>
      ) : error ? (
        <div className="mobile-worktree-state is-error" role="alert">
          <p className="mobile-worktree-state-text">{error}</p>
          <button
            type="button"
            className="mobile-worktree-retry-btn"
            onClick={() => void loadWorkTree()}
          >
            다시 시도
          </button>
        </div>
      ) : groups.length === 0 ? (
        <div className="mobile-worktree-state" role="status">
          <p className="mobile-worktree-state-text">{emptyMessage}</p>
        </div>
      ) : (
        <div className="mobile-worktree-groups">
          {groups.map(({ group, visibleNodes, defaultOpen }) => (
            <details
              key={group.topic.id}
              className="mobile-worktree-group"
              open={defaultOpen}
            >
              <summary className="mobile-worktree-group-summary">
                <span className="mobile-worktree-group-title">{group.topic.title}</span>
                <span className="mobile-worktree-group-progress">
                  {group.done}/{group.total}
                </span>
              </summary>
              <ul className="mobile-worktree-node-list">
                {visibleNodes.map((node) => {
                  const statusMeta = workTreeStatusMeta(node.status);
                  const canOpenChat = Boolean(node.ai && onOpenAiChat);
                  return (
                    <li key={node.id}>
                      <button
                        type="button"
                        className="mobile-worktree-node-btn"
                        disabled={!canOpenChat}
                        onClick={() => {
                          if (node.ai) onOpenAiChat?.(node.ai);
                        }}
                      >
                        <div className="mobile-worktree-node-head">
                          <span className="mobile-worktree-node-id">{node.id}</span>
                          <span className="mobile-worktree-node-ai">{formatAiLabel(node.ai)}</span>
                          <span className={`mobile-worktree-status-badge is-tone-${statusMeta.tone}`}>
                            {statusMeta.label}
                          </span>
                        </div>
                        <span className="mobile-worktree-node-title">{node.title}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
