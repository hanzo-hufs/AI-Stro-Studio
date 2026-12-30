/**
 * TASK-500 (DEC-559 Beta 2.0.0): 설정 [플러그인 관리] 패널.
 * - 강타입 props/콜백 기반(C-02 3.11.0 100% 호환).
 * - DEC-33 준수: 인라인 스타일 속성 및 문자열 이벤트 0건.
 */
import { useId, useMemo, useRef, useState } from 'react';

export type PluginScopeKind = 'global' | 'project';
export type PluginOriginKind = 'downloaded' | 'imported';
export type PluginEntryKindUi = 'plugin' | 'skill' | 'bundle';
export type PluginTargetCliUi = 'all' | 'agy' | 'claude' | 'codex' | 'copilot' | 'grok' | 'deepseek';
export type PcPluginSourceCliUi = 'agy' | 'claude' | 'codex' | 'copilot' | 'agents';

export interface ManagedPluginItem {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly scope: PluginScopeKind;
  readonly projectPath?: string;
  readonly origin: PluginOriginKind;
  readonly sourceRef: string;
  readonly targetClis: readonly PluginTargetCliUi[];
  readonly enabled: boolean;
  readonly entryKind: PluginEntryKindUi;
  readonly fileCount?: number;
  readonly totalBytes?: number;
}

export interface DiscoveredPcPluginItem {
  readonly candidateId: string;
  readonly name: string;
  readonly description: string;
  readonly sourceCli: PcPluginSourceCliUi;
  readonly sourcePath: string;
  readonly entryKind: PluginEntryKindUi;
  readonly alreadyImported: boolean;
  readonly fileCount?: number;
  readonly totalBytes?: number;
}

export interface PluginManagerPanelProps {
  readonly plugins: readonly ManagedPluginItem[];
  readonly activeProjectPath?: string | null;
  readonly activeProjectName?: string | null;
  readonly initialPcPlugins?: readonly DiscoveredPcPluginItem[];
  readonly onScanPcPlugins?: () => Promise<readonly DiscoveredPcPluginItem[]>;
  readonly onImportPcPlugins?: (input: {
    readonly candidateIds: readonly string[];
    readonly scope: PluginScopeKind;
  }) => Promise<{ readonly imported: number; readonly message?: string } | void>;
  readonly onInstallPlugin?: (input: {
    readonly source: string;
    readonly scope: PluginScopeKind;
  }) => Promise<string | null | void>;
  readonly onRequestHeadInstall?: (input: {
    readonly source: string;
    readonly scope: PluginScopeKind;
  }) => Promise<string | null | void> | void;
  readonly onTogglePlugin?: (input: {
    readonly pluginId: string;
    readonly scope: PluginScopeKind;
    readonly enabled: boolean;
  }) => Promise<string | null | void>;
  readonly onMoveScope?: (input: {
    readonly pluginId: string;
    readonly fromScope: PluginScopeKind;
    readonly toScope: PluginScopeKind;
  }) => Promise<string | null | void>;
  readonly onRemovePlugin?: (input: {
    readonly pluginId: string;
    readonly scope: PluginScopeKind;
  }) => Promise<string | null | void>;
}

type ScopeFilter = 'all' | PluginScopeKind;

const CLI_LABEL: Readonly<Record<PluginTargetCliUi | PcPluginSourceCliUi, string>> = {
  all: '전체 AI',
  agy: 'Gemini',
  claude: 'Claude',
  codex: 'Codex',
  copilot: 'Copilot',
  grok: 'Grok',
  deepseek: 'DeepSeek',
  agents: 'Agents',
};

const KIND_LABEL: Readonly<Record<PluginEntryKindUi, string>> = {
  plugin: '플러그인',
  skill: '스킬',
  bundle: '번들',
};

export function PluginManagerPanel({
  plugins,
  activeProjectPath = null,
  activeProjectName = null,
  initialPcPlugins = [],
  onScanPcPlugins,
  onImportPcPlugins,
  onInstallPlugin,
  onRequestHeadInstall,
  onTogglePlugin,
  onMoveScope,
  onRemovePlugin,
}: PluginManagerPanelProps) {
  const id = useId();
  const hasProject = Boolean(activeProjectPath && activeProjectPath.trim() !== '');

  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all');
  const [query, setQuery] = useState('');

  // PC 플러그인 불러오기 상태
  const [pcScanning, setPcScanning] = useState(false);
  const [pcImporting, setPcImporting] = useState(false);
  const [pcScanned, setPcScanned] = useState(initialPcPlugins.length > 0);
  const [pcPlugins, setPcPlugins] = useState<readonly DiscoveredPcPluginItem[]>(initialPcPlugins);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<readonly string[]>(() =>
    initialPcPlugins.filter((item) => !item.alreadyImported).map((item) => item.candidateId),
  );
  const [importScope, setImportScope] = useState<PluginScopeKind>('global');

  // 다운로드·설치 폼 상태
  const [installSource, setInstallSource] = useState('');
  const [installScope, setInstallScope] = useState<PluginScopeKind>('global');
  const [installing, setInstalling] = useState(false);
  const [headRequesting, setHeadRequesting] = useState(false);
  const headRequestPending = useRef(false);

  // 항목별 작업 및 2단계 삭제 확인 상태
  const itemActionPending = useRef(false);
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');

  const filteredPlugins = useMemo(() => {
    const q = query.trim().toLowerCase();
    return plugins.filter((item) => {
      if (typeof item?.name !== 'string') return false;
      if (scopeFilter !== 'all' && item.scope !== scopeFilter) return false;
      if (q === '') return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (typeof item.description === 'string' && item.description.toLowerCase().includes(q)) ||
        (typeof item.sourceRef === 'string' && item.sourceRef.toLowerCase().includes(q))
      );
    });
  }, [plugins, scopeFilter, query]);

  const handleScanPc = async () => {
    if (!onScanPcPlugins) return;
    setPcScanning(true);
    setStatusMessage('');
    try {
      const found = await onScanPcPlugins();
      setPcPlugins(found);
      setPcScanned(true);
      setSelectedCandidateIds(found.filter((item) => !item.alreadyImported).map((item) => item.candidateId));
      setStatusMessage(
        found.length > 0
          ? `이 PC에서 플러그인·스킬 ${found.length}개를 찾았습니다.`
          : '이 PC의 기본 CLI 폴더에서 불러올 플러그인을 찾지 못했습니다.',
      );
    } catch {
      setStatusMessage('PC 플러그인 스캔에 실패했습니다.');
    } finally {
      setPcScanning(false);
    }
  };

  const toggleCandidate = (candidateId: string) => {
    setSelectedCandidateIds((prev) =>
      prev.includes(candidateId) ? prev.filter((item) => item !== candidateId) : [...prev, candidateId],
    );
  };

  const handleImportPc = async () => {
    if (!onImportPcPlugins || selectedCandidateIds.length === 0) return;
    const effectiveScope: PluginScopeKind = importScope === 'project' && hasProject ? 'project' : 'global';
    setPcImporting(true);
    setStatusMessage('');
    try {
      const res = await onImportPcPlugins({
        candidateIds: selectedCandidateIds,
        scope: effectiveScope,
      });
      if (res && typeof res.message === 'string' && res.message !== '') {
        setStatusMessage(res.message);
      } else {
        const count = res?.imported ?? selectedCandidateIds.length;
        setStatusMessage(`PC 플러그인 ${count}개를 AI-Stro 관리 저장소로 불러왔습니다.`);
      }
      if (res === undefined || res.imported === selectedCandidateIds.length) {
        setPcPlugins((prev) => prev.map((item) => selectedCandidateIds.includes(item.candidateId)
          ? { ...item, alreadyImported: true }
          : item));
      }
      setSelectedCandidateIds([]);
    } catch {
      setStatusMessage('선택한 PC 플러그인 불러오기에 실패했습니다.');
    } finally {
      setPcImporting(false);
    }
  };

  const handleDirectInstall = async () => {
    if (!onInstallPlugin) return;
    const trimmed = installSource.trim();
    if (trimmed === '') {
      setStatusMessage('설치할 GitHub 저장소(owner/repo 또는 https://github.com/...) 또는 로컬 폴더 경로를 입력해 주세요.');
      return;
    }
    const effectiveScope: PluginScopeKind = installScope === 'project' && hasProject ? 'project' : 'global';
    setInstalling(true);
    setStatusMessage('');
    try {
      const err = await onInstallPlugin({ source: trimmed, scope: effectiveScope });
      if (typeof err === 'string' && err !== '') {
        setStatusMessage(err);
      } else {
        setInstallSource('');
        setStatusMessage('플러그인을 AI-Stro 관리 저장소에 설치했습니다.');
      }
    } catch {
      setStatusMessage('플러그인 설치에 실패했습니다. 경로 또는 HTTPS GitHub 주소를 확인해 주세요.');
    } finally {
      setInstalling(false);
    }
  };

  const handleHeadInstall = async () => {
    if (!onRequestHeadInstall || headRequestPending.current) return;
    const trimmed = installSource.trim();
    if (trimmed === '') {
      setStatusMessage('Head에게 설치를 요청할 플러그인 URL 또는 이름을 입력해 주세요.');
      return;
    }
    const effectiveScope: PluginScopeKind = installScope === 'project' && hasProject ? 'project' : 'global';
    setStatusMessage('');
    headRequestPending.current = true;
    setHeadRequesting(true);
    try {
      const err = await onRequestHeadInstall({ source: trimmed, scope: effectiveScope });
      if (typeof err === 'string' && err !== '') {
        setStatusMessage(err);
      } else {
        setStatusMessage('Head 채팅으로 플러그인 설치 요청을 전달했습니다.');
      }
    } catch {
      setStatusMessage('Head 설치 요청 전달에 실패했습니다.');
    }
  };

  const handleToggle = async (plugin: ManagedPluginItem) => {
    if (!onTogglePlugin || itemActionPending.current) return;
    itemActionPending.current = true;
    setBusyPluginId(plugin.id);
    setStatusMessage('');
    try {
      const err = await onTogglePlugin({
        pluginId: plugin.id,
        scope: plugin.scope,
        enabled: !plugin.enabled,
      });
      if (typeof err === 'string' && err !== '') {
        setStatusMessage(err);
      }
    } catch {
      setStatusMessage('플러그인 활성 상태 변경에 실패했습니다.');
    } finally {
      itemActionPending.current = false;
      setBusyPluginId(null);
    }
  };

  const handleMove = async (plugin: ManagedPluginItem) => {
    if (!onMoveScope || !hasProject || itemActionPending.current) return;
    const toScope: PluginScopeKind = plugin.scope === 'global' ? 'project' : 'global';
    itemActionPending.current = true;
    setBusyPluginId(plugin.id);
    setStatusMessage('');
    try {
      const err = await onMoveScope({
        pluginId: plugin.id,
        fromScope: plugin.scope,
        toScope,
      });
      if (typeof err === 'string' && err !== '') {
        setStatusMessage(err);
      } else {
        setStatusMessage(
          `${plugin.name} 플러그인을 ${toScope === 'global' ? '전역' : '이 프로젝트'} 범위로 이동했습니다.`,
        );
      }
    } catch {
      setStatusMessage('플러그인 범위 이동에 실패했습니다.');
    } finally {
      itemActionPending.current = false;
      setBusyPluginId(null);
    }
  };

  const handleConfirmRemove = async (plugin: ManagedPluginItem) => {
    if (!onRemovePlugin || itemActionPending.current) return;
    setConfirmRemoveId(null);
    itemActionPending.current = true;
    setBusyPluginId(plugin.id);
    setStatusMessage('');
    try {
      const err = await onRemovePlugin({
        pluginId: plugin.id,
        scope: plugin.scope,
      });
      if (typeof err === 'string' && err !== '') {
        setStatusMessage(err);
      } else {
        setStatusMessage(`${plugin.name} 관리 사본을 삭제했습니다. PC 원본 폴더는 그대로 유지됩니다.`);
      }
    } catch {
      setStatusMessage('플러그인 삭제에 실패했습니다.');
    } finally {
      itemActionPending.current = false;
      setBusyPluginId(null);
    }
  };

  return (
    <section className="card plugin-manager-settings stack" aria-label="플러그인 관리">
      <div className="ins-head">
        <span>플러그인 관리 (전역 · 프로젝트)</span>
        <span className="pill tone-muted">총 {plugins.length}개</span>
      </div>
      <p className="small secondary">
        다운로드한 플러그인과 PC에서 불러온 플러그인은 모두 AI-Stro 전용 격리 저장소에 안전 복사되어 동일하게 관리됩니다. 비활성화·이동·삭제해도 PC 원본 CLI 폴더는 변경되지 않습니다.
      </p>

      {/* 스코프 필터 + 검색 */}
      <div className="row">
        <button
          type="button"
          className={`btn btn-sm ${scopeFilter === 'all' ? 'btn-accent' : ''}`}
          onClick={() => {
            setConfirmRemoveId(null);
            setScopeFilter('all');
          }}
        >
          전체
        </button>
        <button
          type="button"
          className={`btn btn-sm ${scopeFilter === 'global' ? 'btn-accent' : ''}`}
          onClick={() => {
            setConfirmRemoveId(null);
            setScopeFilter('global');
          }}
        >
          전역
        </button>
        <button
          type="button"
          className={`btn btn-sm ${scopeFilter === 'project' ? 'btn-accent' : ''}`}
          onClick={() => {
            setConfirmRemoveId(null);
            setScopeFilter('project');
          }}
        >
          이 프로젝트{activeProjectName ? ` (${activeProjectName})` : ''}
        </button>
        <input
          id={`${id}-search`}
          type="text"
          className="input"
          value={query}
          placeholder="플러그인 이름·설명 검색"
          aria-label="플러그인 검색"
          onChange={(e) => {
            setConfirmRemoveId(null);
            setQuery(e.target.value);
          }}
        />
      </div>

      {/* PC 플러그인 불러오기 섹션 */}
      <div className="card stack" aria-label="PC 플러그인 불러오기">
        <div className="ins-head">
          <span>PC 플러그인 불러오기</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={pcScanning || !onScanPcPlugins}
            onClick={() => void handleScanPc()}
          >
            {pcScanning ? '스캔 중…' : 'PC 플러그인 스캔'}
          </button>
        </div>
        <p className="small muted">
          ~/.gemini · ~/.agents · ~/.claude · ~/.codex · ~/.copilot 폴더를 읽기 전용으로 탐색해 안전 사본으로 가져옵니다(.env·키 파일·심볼릭링크 자동 제외).
        </p>

        {pcScanned && pcPlugins.length === 0 && (
          <p className="small muted">불러올 수 있는 PC 플러그인이 없습니다.</p>
        )}

        {pcPlugins.length > 0 && (
          <div className="stack">
            <ul className="ins-list">
              {pcPlugins.map((item) => {
                const checked = selectedCandidateIds.includes(item.candidateId);
                return (
                  <li key={item.candidateId} className="ins-row">
                    <label className="row small">
                      <input
                        type="checkbox"
                        className="check"
                        checked={checked}
                        disabled={pcImporting || item.alreadyImported}
                        onChange={() => toggleCandidate(item.candidateId)}
                      />
                      <strong>{item.name}</strong>
                      <span className="pill tone-muted">{CLI_LABEL[item.sourceCli]}</span>
                      <span className="pill tone-muted">{KIND_LABEL[item.entryKind]}</span>
                      {item.alreadyImported && <span className="pill tone-done">이미 불러옴</span>}
                    </label>
                    {item.description !== '' && <div className="small muted">{item.description}</div>}
                  </li>
                );
              })}
            </ul>
            <div className="row">
              <label className="small" htmlFor={`${id}-import-scope`}>
                불러올 범위
              </label>
              <select
                id={`${id}-import-scope`}
                className="select"
                value={importScope}
                disabled={pcImporting}
                onChange={(e) => setImportScope(e.target.value as PluginScopeKind)}
              >
                <option value="global">전역</option>
                {hasProject && <option value="project">이 프로젝트</option>}
              </select>
              <button
                type="button"
                className="btn btn-sm btn-accent"
                disabled={pcImporting || selectedCandidateIds.length === 0 || !onImportPcPlugins}
                onClick={() => void handleImportPc()}
              >
                {pcImporting ? '불러오는 중…' : `선택 항목 불러오기 (${selectedCandidateIds.length})`}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 플러그인 다운로드 · 설치 폼 */}
      <div className="card stack" aria-label="플러그인 다운로드 및 설치">
        <div className="ins-head">
          <span>플러그인 다운로드 · 설치</span>
        </div>
        <div className="ins-row">
          <label className="small" htmlFor={`${id}-install-source`}>
            GitHub 저장소 (https://github.com/owner/repo 또는 owner/repo) · 로컬 폴더 경로
          </label>
          <input
            id={`${id}-install-source`}
            type="text"
            className="input"
            value={installSource}
            disabled={installing}
            placeholder="예: owner/my-plugin 또는 https://github.com/owner/my-plugin"
            maxLength={300}
            onChange={(e) => setInstallSource(e.target.value)}
          />
        </div>
        <div className="row">
          <label className="small" htmlFor={`${id}-install-scope`}>
            적용 범위
          </label>
          <select
            id={`${id}-install-scope`}
            className="select"
            value={installScope}
            disabled={installing}
            onChange={(e) => setInstallScope(e.target.value as PluginScopeKind)}
          >
            <option value="global">전역</option>
            {hasProject && <option value="project">이 프로젝트</option>}
          </select>
          <button
            type="button"
            className="btn btn-sm btn-accent"
            disabled={installing || !onInstallPlugin}
            onClick={() => void handleDirectInstall()}
          >
            {installing ? '설치 중…' : '직접 설치'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={installing || headRequesting || !onRequestHeadInstall}
            onClick={() => void handleHeadInstall()}
          >
            Head에게 설치 요청
          </button>
        </div>
      </div>

      {statusMessage !== '' && (
        <div className="small muted" role="status">
          {statusMessage}
        </div>
      )}

      {/* 관리 목록 카드 */}
      <div className="stack" aria-label="설치된 플러그인 목록">
        {filteredPlugins.length === 0 ? (
          <p className="small muted">표시할 플러그인이 없습니다.</p>
        ) : (
          filteredPlugins.map((plugin) => {
            const actionsDisabled = busyPluginId !== null;
            const confirmingDelete = confirmRemoveId === plugin.id;
            return (
              <article key={`${plugin.scope}:${plugin.id}`} className="card stack">
                <div className="row">
                  <strong>{plugin.name}</strong>
                  <span className="small muted">v{plugin.version}</span>
                  <span className={`pill ${plugin.scope === 'global' ? 'tone-done' : 'tone-warn'}`}>
                    {plugin.scope === 'global' ? '전역' : '프로젝트'}
                  </span>
                  <span className="pill tone-muted">
                    {plugin.origin === 'downloaded' ? '다운로드' : 'PC 불러옴'}
                  </span>
                  <span className="pill tone-muted">{KIND_LABEL[plugin.entryKind]}</span>
                  {(Array.isArray(plugin.targetClis) ? plugin.targetClis : []).map((cli: PluginTargetCliUi) => (
                    <span key={cli} className="pill tone-muted">
                      {CLI_LABEL[cli]}
                    </span>
                  ))}
                </div>

                {typeof plugin.description === 'string' && plugin.description !== '' && <p className="small secondary">{plugin.description}</p>}

                <div className="row">
                  <label className="row small">
                    <input
                      type="checkbox"
                      className="check"
                      checked={plugin.enabled}
                      disabled={actionsDisabled || !onTogglePlugin}
                      onChange={() => void handleToggle(plugin)}
                    />
                    <span>{plugin.enabled ? '활성' : '비활성'}</span>
                  </label>

                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={actionsDisabled || !hasProject || !onMoveScope}
                    onClick={() => void handleMove(plugin)}
                  >
                    {plugin.scope === 'global' ? '이 프로젝트로 이동' : '전역으로 이동'}
                  </button>

                  {!confirmingDelete ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={actionsDisabled || !onRemovePlugin}
                      onClick={() => setConfirmRemoveId(plugin.id)}
                    >
                      삭제
                    </button>
                  ) : (
                    <div className="row">
                      <span className="small muted">
                        AI-Stro 관리 사본만 삭제되며 PC 원본 폴더는 유지됩니다.
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-accent"
                        disabled={actionsDisabled}
                        onClick={() => void handleConfirmRemove(plugin)}
                      >
                        삭제 확인
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={actionsDisabled}
                        onClick={() => setConfirmRemoveId(null)}
                      >
                        취소
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
