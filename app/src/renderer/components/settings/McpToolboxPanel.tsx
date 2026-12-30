/**
 * TASK-282 · REQ-3 · TASK-396(DEC-519 · DEC-523) — 부서별 외부 MCP 도구함 설정 패널.
 *
 * 불변식:
 * - 9종 공식 프리셋(Perplexity · GitHub · Context7 · Playwright · Notion · Fetch · Chrome DevTools · Memory · AI-Stro 무료 로컬 검증 MCP)은 **전원 기본 OFF**다.
 * - API 키 입력 `<input>`을 절대 두지 않는다. OS 환경변수 감지 결과는 `boolean` 배지(`키 감지됨`/`미설정`)로만 표시한다.
 * - 외부 쓰기 도구 포함 서버에는 `하드 치명 6종 사용자 승인` 경고 배지를 붙인다.
 * - 스타일은 `styles/v16-features.css`와 `styles/v18-mcp-org.css`의 클래스만 쓰며 인라인 `style=`를 쓰지 않는다(DEC-33).
 */

import { useState } from 'react';
import type { McpConnectionTestResult } from '../../../../contracts/ipc-channels';
import { copyTextToClipboard } from '../../logic/clipboard';
import { formatMcpTestResult, formatRecommendedCliLabels, getMcpCompatibility } from '../../logic/mcp-org-intro';

export interface McpDeptOption {
  readonly roleKey: string;
  readonly dept: string;
}

export interface McpToolServer {
  /** 서버 고유 ID(예: `perplexity`, `github`, `fetch`, `chrome-devtools`, `memory`, `local-verify`, 커스텀 `custom-...`). */
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** 공식 프리셋 여부. */
  readonly preset: boolean;
  /** 전원 기본 OFF — 명시적으로 `true`일 때만 켜진 것으로 본다. */
  readonly enabled?: boolean;
  /** 필요 OS 환경변수 이름. 없으면 `undefined`. */
  readonly envVar?: string;
  /** OS 환경변수 감지 결과 — boolean만, 키 값은 절대 받지 않는다. */
  readonly envDetected?: boolean;
  /** 외부 쓰기 도구 포함 여부(하드 치명 6종 사용자 승인 대상). */
  readonly externalWrite?: boolean;
  /** 부서별 바인딩(`roleKey` 목록). */
  readonly boundRoleKeys?: readonly string[];
  /** 커스텀 stdio 서버 실행 정보. */
  readonly command?: string;
  readonly args?: readonly string[];
  /** 무료 로컬(내장) 서버 여부. */
  readonly local?: boolean;
  /** 3.8.0 (DEC-519): 무료 사용 가능 여부 · 활용 예시 · 주요 제공 도구 · PowerShell OS 환경변수 설정 1줄 안내(비밀값 금지). */
  readonly free?: boolean;
  readonly useCases?: readonly string[];
  readonly providedTools?: readonly string[];
  readonly envSetupHint?: string;
}

export interface McpCustomServerInput {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly args: string;
}

export interface McpToolboxPanelProps {
  readonly servers: readonly McpToolServer[];
  readonly departments: readonly McpDeptOption[];
  readonly onToggle?: (id: string, enabled: boolean) => void;
  readonly onBindingChange?: (id: string, roleKey: string, bound: boolean) => void;
  readonly onAddCustom?: (input: McpCustomServerInput) => void;
  readonly onRemoveCustom?: (id: string) => void;
  /** TASK-354(DEC-502): 전달 시 현황판 모드로 동작하며 미연결 카드에 `[조직 개편으로 도입하기]` 버튼을 강조 표시한다. */
  readonly onRequestOrgIntro?: (server: McpToolServer) => void;
  /** TASK-396(DEC-519): `[연결 테스트]` 버튼 클릭 시 5초 핸드셰이크(`mcp-toolbox:test-connection`)를 실행한다. */
  readonly onTestConnection?: (serverId: string) => Promise<McpConnectionTestResult>;
}

interface PresetSeed {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly envVar?: string;
  readonly externalWrite?: boolean;
  readonly local?: boolean;
  readonly free: boolean;
  readonly useCases: readonly string[];
  readonly providedTools: readonly string[];
  readonly envSetupHint?: string;
}

/** 9종 공식 프리셋 기본 목록(전원 기본 OFF). 실제 상태(`envDetected`·`boundRoleKeys`)는 props가 덮어쓴다. */
export const MCP_PRESET_SEEDS: readonly PresetSeed[] = [
  {
    id: 'perplexity',
    name: 'Perplexity',
    description: '최신 웹 리서치·출처 인용 검색(공식 MCP).',
    envVar: 'PERPLEXITY_API_KEY',
    externalWrite: false,
    free: false,
    useCases: ['최신 기술·시장 조사', '출처 인용 기반 리서치 요약'],
    providedTools: ['perplexity_ask', 'perplexity_search'],
    envSetupHint: '[Environment]::SetEnvironmentVariable("PERPLEXITY_API_KEY","<YOUR_KEY>","User")',
  },
  {
    id: 'github',
    name: 'GitHub',
    description: '이슈·PR·저장소 조회 및 외부 쓰기(공식 GitHub MCP 서버).',
    envVar: 'GITHUB_PERSONAL_ACCESS_TOKEN',
    externalWrite: true,
    free: true,
    useCases: ['PR·이슈 현황 조회 및 리뷰 보조', '저장소 파일·커밋 이력 검색'],
    providedTools: ['list_issues', 'create_issue', 'get_pull_request', 'search_code'],
    envSetupHint: '[Environment]::SetEnvironmentVariable("GITHUB_PERSONAL_ACCESS_TOKEN","<YOUR_PAT>","User")',
  },
  {
    id: 'context7',
    name: 'Context7',
    description: '라이브러리 공식 문서·코드 예제 최신 스니펫 조회(무료 · 별도 API 키 불필요).',
    externalWrite: false,
    free: true,
    useCases: ['React·Vite·TypeScript 최신 공식 문서 조회', 'API 시그니처·예제 즉시 확인'],
    providedTools: ['resolve-library-id', 'get-library-docs'],
  },
  {
    id: 'playwright',
    name: 'Playwright',
    description: '브라우저 자동 조작·접근성 트리 스냅샷.',
    externalWrite: false,
    free: true,
    useCases: ['E2E 화면 동작 자동 점검', '접근성 트리·DOM 상태 검증'],
    providedTools: ['browser_navigate', 'browser_snapshot', 'browser_click'],
  },
  {
    id: 'notion',
    name: 'Notion',
    description: '노션 페이지·데이터베이스 조회 및 외부 쓰기.',
    envVar: 'NOTION_API_KEY',
    externalWrite: true,
    free: true,
    useCases: ['기획서·회의록 페이지 검색', '데이터베이스 항목 정리·업데이트'],
    providedTools: ['search', 'get_page', 'append_block_children'],
    envSetupHint: '[Environment]::SetEnvironmentVariable("NOTION_API_KEY","<YOUR_KEY>","User")',
  },
  {
    id: 'fetch',
    name: 'Fetch (웹페이지 읽기)',
    description: '공식 무료 웹페이지 본문 가져오기·마크다운 변환 MCP.',
    externalWrite: false,
    free: true,
    useCases: ['공식 블로그·문서 URL 즉시 요약', '외부 API 응답 텍스트 읽기'],
    providedTools: ['fetch'],
  },
  {
    id: 'chrome-devtools',
    name: 'Chrome DevTools',
    description: '실시간 브라우저 디버깅·네트워크·콘솔·성능 분석(무료 공식 MCP).',
    externalWrite: false,
    free: true,
    useCases: ['콘솔 오류·네트워크 실패 실시간 추적', '성능 트레이스·레이아웃 점검'],
    providedTools: ['list_pages', 'list_console_messages', 'list_network_requests'],
  },
  {
    id: 'memory',
    name: 'Memory (지식 메모)',
    description: '프로젝트 설계·결정·용어 지식 그래프 로컬 메모(무료 공식 MCP).',
    externalWrite: false,
    free: true,
    useCases: ['핵심 아키텍처 결정 기억·재활용', '부서 간 용어·관계 그래프 유지'],
    providedTools: ['create_entities', 'add_observations', 'search_nodes'],
  },
  {
    id: 'local-verify',
    name: 'AI-Stro 무료 로컬 검증 MCP',
    description: '외부 npm 0 · 무료 내장 읽기 전용 검증 도구(workspace_stats · file_hash · json_validate).',
    externalWrite: false,
    local: true,
    free: true,
    useCases: ['작업 폴더 파일 통계·해시 점검', 'JSON 설정·스키마 무결성 검증'],
    providedTools: ['workspace_stats', 'file_hash', 'json_validate'],
  },
];

/** 프리셋 9종을 누락 없이 병합하고, props의 동명 ID 서버 상태를 덮어쓴다(항상 기본 OFF). */
export function resolveMcpServers(servers: readonly McpToolServer[]): McpToolServer[] {
  const shown = new Map(servers.map((s) => [s.id, s] as const));
  const out: McpToolServer[] = [];
  for (const seed of MCP_PRESET_SEEDS) {
    const override = shown.get(seed.id);
    shown.delete(seed.id);
    out.push({
      ...seed,
      preset: true,
      ...override,
      enabled: override?.enabled === true,
      boundRoleKeys: override?.boundRoleKeys ?? [],
    });
  }
  for (const custom of shown.values()) {
    out.push({ ...custom, enabled: custom.enabled === true, boundRoleKeys: custom.boundRoleKeys ?? [] });
  }
  return out;
}

const EMPTY_FORM: McpCustomServerInput = { id: '', name: '', command: '', args: '' };

export type McpFilterChip = 'all' | 'free-no-key' | 'enabled' | 'read-only';

export interface McpQuickTemplate {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly command: string;
  readonly args: string;
  readonly packageVersion: string;
}

/** npm.cmd view 실측 완료(2026-12-21) 추천 커뮤니티 MCP 1클릭 템플릿. */
export const MCP_QUICK_TEMPLATES: readonly McpQuickTemplate[] = [
  {
    id: 'sequential-thinking',
    name: 'Sequential Thinking',
    description: '단계별 구조화 추론 보조 MCP (무료 · 키 불필요 · npm 실측 @2.2.2)',
    command: 'npx',
    args: '-y @modelcontextprotocol/server-sequential-thinking@2.2.2',
    packageVersion: '2.2.2',
  },
  {
    id: 'everything-demo',
    name: 'MCP Everything',
    description: 'MCP 프로토콜 기능 테스트·샘플 서버 (무료 · 키 불필요 · npm 실측 @2.5.0)',
    command: 'npx',
    args: '-y @modelcontextprotocol/server-everything@2.5.0',
    packageVersion: '2.5.0',
  },
];

const MCP_FILTER_CHIPS: readonly { readonly id: McpFilterChip; readonly label: string }[] = [
  { id: 'all', label: '전체' },
  { id: 'free-no-key', label: '무료 · 키 불필요' },
  { id: 'enabled', label: '활성화됨' },
  { id: 'read-only', label: '읽기 전용' },
];

export function filterMcpServers(
  servers: readonly McpToolServer[],
  query: string,
  chip: McpFilterChip,
): McpToolServer[] {
  const q = query.trim().toLowerCase();
  return servers.filter((server) => {
    if (chip === 'free-no-key' && (server.free === false || server.envVar !== undefined)) return false;
    if (chip === 'enabled' && server.enabled !== true) return false;
    if (chip === 'read-only' && server.externalWrite === true) return false;
    if (q.length === 0) return true;
    const haystack = [
      server.id,
      server.name,
      server.description,
      ...(server.providedTools ?? []),
      ...(server.useCases ?? []),
    ].join(' ').toLowerCase();
    return haystack.includes(q);
  });
}

export function McpToolboxPanel(props: McpToolboxPanelProps) {
  const { departments, onToggle, onBindingChange, onAddCustom, onRemoveCustom, onRequestOrgIntro, onTestConnection } = props;
  const servers = resolveMcpServers(props.servers);
  const [form, setForm] = useState<McpCustomServerInput>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterChip, setFilterChip] = useState<McpFilterChip>('all');
  const [testingIds, setTestingIds] = useState<Readonly<Record<string, boolean>>>({});
  const [testResults, setTestResults] = useState<Readonly<Record<string, McpConnectionTestResult>>>({});
  const [copiedHintId, setCopiedHintId] = useState<string | null>(null);

  const registeredIds = new Set(servers.map((s) => s.id));
  const filteredServers = filterMcpServers(servers, searchQuery, filterChip);
  const connectedServers = filteredServers.filter((s) => s.enabled === true);
  const availableServers = filteredServers.filter((s) => s.enabled !== true);
  const enabledCount = servers.filter((s) => s.enabled === true).length;
  const isOrgIntroMode = onRequestOrgIntro !== undefined;
  const canAdd = form.name.trim().length > 0 && form.command.trim().length > 0;

  const deptMap = new Map(departments.map((d) => [d.roleKey, d.dept] as const));

  const submit = () => {
    const name = form.name.trim();
    const command = form.command.trim();
    if (name.length === 0 || command.length === 0) {
      setFormError('이름과 실행 명령(command)은 필수입니다.');
      return;
    }
    const id = form.id.trim() || `custom-${Date.now().toString(36)}`;
    onAddCustom?.({ id, name, command, args: form.args.trim() });
    setForm(EMPTY_FORM);
    setFormError(null);
  };

  const runTest = (serverId: string) => {
    if (!onTestConnection || testingIds[serverId]) return;
    setTestingIds((prev) => ({ ...prev, [serverId]: true }));
    void onTestConnection(serverId)
      .then((res) => {
        setTestResults((prev) => ({ ...prev, [serverId]: res }));
      })
      .catch(() => {
        setTestResults((prev) => ({
          ...prev,
          [serverId]: { ok: false, serverId, toolCount: 0, tools: [], latencyMs: 0, error: '연결 테스트 요청 실패' },
        }));
      })
      .finally(() => {
        setTestingIds((prev) => ({ ...prev, [serverId]: false }));
      });
  };

  const copyEnvHint = async (serverId: string, hint: string) => {
    const copied = await copyTextToClipboard(hint);
    setCopiedHintId(copied ? serverId : null);
  };

  const renderServerCard = (server: McpToolServer) => {
    const on = server.enabled === true;
    const bound = new Set(server.boundRoleKeys ?? []);
    const boundDepts = (server.boundRoleKeys ?? [])
      .map((roleKey) => deptMap.get(roleKey))
      .filter((dept): dept is string => dept !== undefined);
    const envLabel = server.envDetected === true ? '키 감지됨' : '미설정';
    const stateClass = server.envDetected === true ? 'v16-env-badge--ok' : 'v16-env-badge--missing';
    const compat = getMcpCompatibility(server.id);
    const recommendedLabel = formatRecommendedCliLabels(compat.recommendedClis);
    const isTesting = testingIds[server.id] === true;
    const testResult = testResults[server.id];
    const priceLabel = server.local ? '무료 로컬' : server.free === false ? '유료 API' : '무료';
    const priceClass = server.free === false ? 'v18-mcp-price-badge--paid' : 'v18-mcp-price-badge--free';
    const envHint = server.envSetupHint ?? (server.envVar ? `[Environment]::SetEnvironmentVariable("${server.envVar}","<YOUR_KEY>","User")` : undefined);

    return (
      <li
        key={server.id}
        className={`v16-mcp-card${on ? ' is-on' : ' v18-mcp-card--inactive'}`}
        data-server-id={server.id}
        data-enabled={on ? 'true' : 'false'}
      >
        <div className="v16-mcp-card-head">
          <strong className="v16-mcp-name">{server.name}</strong>
          {server.preset && <span className="v16-badge v16-badge--preset">공식 프리셋</span>}
          <span className={`v18-mcp-price-badge ${priceClass}`}>{priceLabel}</span>
          <span className="v16-toolbar-spacer" />
          <button
            type="button"
            className="v18-mcp-test-btn"
            aria-label={`${server.name} 연결 테스트`}
            disabled={isTesting || !onTestConnection}
            onClick={() => runTest(server.id)}
          >
            {isTesting ? '테스트 중…' : '연결 테스트'}
          </button>
          {on ? (
            <>
              <button
                type="button"
                className="v18-mcp-disconnect-btn"
                aria-label={`${server.name} 연결 해제`}
                onClick={() => onToggle?.(server.id, false)}
              >
                연결 해제
              </button>
              {!isOrgIntroMode && (
                <label className="v16-switch">
                  <input
                    type="checkbox"
                    className="v16-switch-input"
                    checked={on}
                    aria-label={`${server.name} 사용`}
                    onChange={(e) => onToggle?.(server.id, e.target.checked)}
                  />
                  <span className="v16-switch-track" />
                  <span className="v16-switch-text">켜짐</span>
                </label>
              )}
            </>
          ) : isOrgIntroMode ? (
            <button
              type="button"
              className="v18-mcp-intro-btn"
              aria-label={`${server.name} 조직 개편으로 도입하기`}
              onClick={() => onRequestOrgIntro?.(server)}
            >
              조직 개편으로 도입하기
            </button>
          ) : (
            <label className="v16-switch">
              <input
                type="checkbox"
                className="v16-switch-input"
                checked={on}
                aria-label={`${server.name} 사용`}
                onChange={(e) => onToggle?.(server.id, e.target.checked)}
              />
              <span className="v16-switch-track" />
              <span className="v16-switch-text">꺼짐</span>
            </label>
          )}
        </div>
        <p className="v16-mcp-desc">{server.description}</p>

        {server.useCases && server.useCases.length > 0 && (
          <p className="v18-mcp-meta-line">
            <span className="v18-mcp-meta-label">활용 예시:</span> {server.useCases.join(' · ')}
          </p>
        )}
        {server.providedTools && server.providedTools.length > 0 && (
          <div className="v18-mcp-tools-row" aria-label="제공 도구">
            <span className="v18-mcp-meta-label">제공 도구:</span>
            {server.providedTools.map((tool) => (
              <code key={tool} className="v16-chip">{tool}</code>
            ))}
          </div>
        )}

        <div className="v16-mcp-badges">
          {server.envVar !== undefined && (
            <span
              className={`v16-env-badge ${stateClass}`}
              data-env-var={server.envVar}
              data-env-detected={server.envDetected === true ? 'true' : 'false'}
              title={`OS 환경변수 ${server.envVar}`}
            >
              {server.envVar}: {envLabel}
            </span>
          )}
          <span className="v18-mcp-compat-chip" title={compat.reason}>
            추천 AI: {recommendedLabel}
          </span>
          {server.externalWrite === true && (
            <span className="v16-badge v16-badge--danger">외부 쓰기 도구 포함 (하드 치명 6종 사용자 승인)</span>
          )}
          {server.preset === false && (
            <span className="v16-badge v16-badge--custom">커스텀</span>
          )}
          {server.command !== undefined && (
            <code className="v16-chip">
              {server.command}
              {server.args && server.args.length > 0 ? ` ${server.args.join(' ')}` : ''}
            </code>
          )}
        </div>

        {envHint !== undefined && (
          <div className="v18-mcp-env-hint">
            <span className="v18-mcp-meta-label">PowerShell 설정(키 값은 OS 환경변수로만 저장):</span>
            <code className="v18-mcp-env-code">{envHint}</code>
            <button
              type="button"
              className="v18-mcp-copy-btn"
              aria-label={`${server.name} PowerShell 설정 명령 복사`}
              onClick={() => copyEnvHint(server.id, envHint)}
            >
              {copiedHintId === server.id ? '복사됨' : '복사'}
            </button>
          </div>
        )}

        {testResult !== undefined && (
          <p
            className={`v18-mcp-test-result ${testResult.ok ? 'is-ok' : 'is-err'}`}
            role="status"
            data-test-result={testResult.ok ? 'ok' : 'err'}
          >
            {formatMcpTestResult(testResult)}
          </p>
        )}

        {on && boundDepts.length > 0 && (
          <div className="v18-mcp-dept-badges" aria-label="연결된 담당 부서">
            {boundDepts.map((dept) => (
              <span key={dept} className="v18-mcp-dept-badge">{dept}</span>
            ))}
          </div>
        )}

        {!isOrgIntroMode && (
          <fieldset className="v16-mcp-bindings">
            <legend className="v16-mcp-bindings-title">부서 바인딩</legend>
            {departments.length === 0 ? (
              <span className="v16-mcp-desc">바인딩할 활성 부서가 없습니다.</span>
            ) : (
              departments.map((d) => (
                <label key={d.roleKey} className="v16-mcp-binding">
                  <input
                    type="checkbox"
                    className="v16-check"
                    checked={bound.has(d.roleKey)}
                    data-server-id={server.id}
                    aria-label={`${server.name} → ${d.dept}`}
                    onChange={(e) => onBindingChange?.(server.id, d.roleKey, e.target.checked)}
                  />
                  <span>{d.dept}</span>
                </label>
              ))
            )}
          </fieldset>
        )}

        {server.preset === false && (
          <div className="v16-mcp-card-foot">
            <button type="button" className="v16-btn v16-btn--danger" onClick={() => onRemoveCustom?.(server.id)}>
              삭제
            </button>
          </div>
        )}
      </li>
    );
  };

  return (
    <section className="v16-mcp-panel" aria-label="부서별 외부 MCP 도구함">
      <header className="v16-mcp-head">
        <h3 className="v16-mcp-title">부서별 외부 MCP 도구함</h3>
        <span className="v16-badge v16-badge--off">기본값: 전원 꺼짐</span>
        <span className="v16-count" data-enabled={enabledCount} data-total={servers.length}>
          켜진 서버 {enabledCount} / {servers.length}
        </span>
      </header>
      <p className="v16-notice">
        외부 MCP 서버는 부서(Body) 세션에만 붙으며 모두 기본 OFF입니다. API 키는 앱에 입력하지 말고 OS 환경변수로 설정하세요 — 이 화면은
        감지 여부(예/아니오)만 표시합니다. 외부 쓰기 도구가 있는 서버는 하드 치명 6종 사용자 승인을 거칩니다.
      </p>

      <div className="v18-mcp-toolbar" role="search" aria-label="MCP 서버 검색 및 필터">
        <input
          type="search"
          className="v16-input v18-mcp-search"
          placeholder="이름 · 설명 · 도구명 검색"
          aria-label="MCP 서버 검색"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        <div className="v18-mcp-filter-chips" role="group" aria-label="MCP 필터">
          {MCP_FILTER_CHIPS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              className={`v18-mcp-filter-chip${filterChip === chip.id ? ' active' : ''}`}
              aria-pressed={filterChip === chip.id}
              onClick={() => setFilterChip(chip.id)}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      <div className="v18-mcp-section" data-mcp-section="connected">
        <div className="v18-mcp-section-head">
          <h4 className="v18-mcp-section-title">연결된 MCP ({connectedServers.length})</h4>
          <span className="v18-mcp-section-count">{connectedServers.length}건</span>
        </div>
        {connectedServers.length === 0 ? (
          <p className="v18-mcp-empty">
            현재 연결된 MCP가 없습니다. 아래 사용 가능한 MCP에서 [조직 개편으로 도입하기]를 눌러 시작해 보세요.
          </p>
        ) : (
          <ul className="v16-mcp-list">
            {connectedServers.map(renderServerCard)}
          </ul>
        )}
      </div>

      <div className="v18-mcp-section" data-mcp-section="available">
        <div className="v18-mcp-section-head">
          <h4 className="v18-mcp-section-title">사용 가능한 미연결 MCP ({availableServers.length})</h4>
          <span className="v18-mcp-section-count">{availableServers.length}건</span>
        </div>
        <ul className="v16-mcp-list">
          {availableServers.map(renderServerCard)}
        </ul>
      </div>

      <div className="v18-mcp-quick-section" aria-label="추천 커뮤니티 MCP">
        <h4 className="v18-mcp-section-title">추천 커뮤니티 MCP</h4>
        <div className="v18-mcp-quick-grid">
          {MCP_QUICK_TEMPLATES.map((tpl) => {
            const added = registeredIds.has(tpl.id);
            return (
              <div key={tpl.id} className="v18-mcp-quick-card" data-quick-template-id={tpl.id}>
                <div className="v18-mcp-quick-head">
                  <strong className="v16-mcp-name">{tpl.name}</strong>
                  <span className="v18-mcp-price-badge v18-mcp-price-badge--free">v{tpl.packageVersion}</span>
                </div>
                <p className="v16-mcp-desc">{tpl.description}</p>
                <div className="v18-mcp-quick-foot">
                  <code className="v16-chip">{tpl.command} {tpl.args}</code>
                  <button
                    type="button"
                    className="v16-btn v16-btn--primary"
                    disabled={added || !onAddCustom}
                    onClick={() => onAddCustom?.({ id: tpl.id, name: tpl.name, command: tpl.command, args: tpl.args })}
                  >
                    {added ? '추가됨' : '바로 추가'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="v16-mcp-add">
        <h4 className="v16-mcp-add-title">커스텀 stdio MCP 추가</h4>
        <div className="v16-mcp-form">
          <label className="v16-field">
            <span className="v16-field-label">ID (선택)</span>
            <input
              className="v16-input"
              name="mcp-custom-id"
              placeholder="예: my-server"
              value={form.id}
              onChange={(e) => setForm((f) => ({ ...f, id: e.target.value }))}
            />
          </label>
          <label className="v16-field">
            <span className="v16-field-label">이름</span>
            <input
              className="v16-input"
              name="mcp-custom-name"
              placeholder="내부 도구 서버"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </label>
          <label className="v16-field">
            <span className="v16-field-label">명령 (command)</span>
            <input
              className="v16-input"
              name="mcp-custom-command"
              placeholder="예: npx"
              value={form.command}
              onChange={(e) => setForm((f) => ({ ...f, command: e.target.value }))}
            />
          </label>
          <label className="v16-field v16-field--wide">
            <span className="v16-field-label">인자 (args, 공백으로 구분)</span>
            <input
              className="v16-input"
              name="mcp-custom-args"
              placeholder="예: -y @scope/server"
              value={form.args}
              onChange={(e) => setForm((f) => ({ ...f, args: e.target.value }))}
            />
          </label>
          <button type="button" className="v16-btn v16-btn--primary" disabled={!canAdd} onClick={submit}>
            추가
          </button>
        </div>
        {formError && (
          <p className="v16-notice v16-notice--warn" role="alert">
            {formError}
          </p>
        )}
        <p className="v16-field-hint">커스텀 서버도 추가 직후 기본 OFF입니다. 비밀값은 명령·인자에 직접 쓰지 말고 OS 환경변수로 넘기세요.</p>
      </div>
    </section>
  );
}
