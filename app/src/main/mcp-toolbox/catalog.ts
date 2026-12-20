/**
 * TASK-280 · TASK-397 (DEC-519): 9종 공식 프리셋. 전원 기본 OFF.
 * 실행 파일은 카탈로그 식별용이며, 비밀 env 값은 넣지 않는다.
 */
import {
  LOCAL_VERIFY_SERVER_ID,
  OFFICIAL_PRESET_IDS,
  type OfficialPreset,
  type OfficialPresetId,
} from './types';

export const OFFICIAL_PRESETS: readonly OfficialPreset[] = [
  {
    id: 'perplexity',
    title: 'Perplexity',
    description: 'Perplexity 웹 리서치 MCP (읽기 검색)',
    requiredEnv: ['PERPLEXITY_API_KEY'],
    hasWriteTools: false,
    enabledByDefault: false,
    command: 'npx',
    args: ['-y', '@perplexity-ai/mcp-server@1.5.0'],
    free: false,
    useCases: ['최신 기술·시장 웹 리서치', '출처 포함 사실 검증'],
    providedTools: ['perplexity_ask', 'perplexity_research', 'perplexity_reason'],
    envSetupHint: '[Environment]::SetEnvironmentVariable("PERPLEXITY_API_KEY", "<API_KEY>", "User")',
  },
  {
    id: 'github',
    title: 'GitHub',
    description: 'GitHub 저장소·PR·이슈 MCP',
    requiredEnv: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
    hasWriteTools: true,
    enabledByDefault: false,
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github@2025.4.8'],
    free: true,
    useCases: ['이슈·PR 조회 및 코드 리뷰', '브랜치·커밋 이력 확인'],
    providedTools: ['get_issue', 'list_pull_requests', 'create_issue', 'search_code'],
    envSetupHint: '[Environment]::SetEnvironmentVariable("GITHUB_PERSONAL_ACCESS_TOKEN", "<PAT>", "User")',
  },
  {
    id: 'context7',
    title: 'Context7',
    description: 'Context7 최신 공식 문서 조회 MCP (무료)',
    requiredEnv: [],
    hasWriteTools: false,
    enabledByDefault: false,
    command: 'npx',
    args: ['-y', '@upstash/context7-mcp@4.9.15'],
    free: true,
    useCases: ['최신 프레임워크·라이브러리 공식 문서 조회', '버전별 API 시그니처 확인'],
    providedTools: ['resolve-library-id', 'get-library-docs'],
  },
  {
    id: 'playwright',
    title: 'Playwright',
    description: 'Playwright 브라우저 자동화 MCP (무료)',
    requiredEnv: [],
    hasWriteTools: true,
    enabledByDefault: false,
    command: 'npx',
    args: ['-y', '@playwright/mcp@0.0.88'],
    free: true,
    useCases: ['웹 UI E2E 동작 검증', '화면 캡처·DOM 상호작용 테스트'],
    providedTools: ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_take_screenshot'],
  },
  {
    id: 'notion',
    title: 'Notion',
    description: 'Notion 워크스페이스 MCP',
    requiredEnv: ['NOTION_API_KEY'],
    hasWriteTools: true,
    enabledByDefault: false,
    command: 'npx',
    args: ['-y', '@notionhq/notion-mcp-server@2.7.0'],
    free: true,
    useCases: ['기획서·회의록 페이지 검색', '데이터베이스 항목 조회·갱신'],
    providedTools: ['search', 'get_page', 'create_page', 'update_page'],
    envSetupHint: '[Environment]::SetEnvironmentVariable("NOTION_API_KEY", "<TOKEN>", "User")',
  },
  {
    id: 'fetch',
    title: 'Fetch',
    description: '공식 Fetch 웹 페이지 읽기 MCP (무료·읽기 전용 · Python uvx mcp-server-fetch==2026.12.18 고정)',
    requiredEnv: [],
    hasWriteTools: false,
    enabledByDefault: false,
    command: 'uvx',
    args: ['mcp-server-fetch==2026.12.18'],
    free: true,
    useCases: ['공개 웹 문서·Markdown 본문 읽기', 'API 스펙·변경 로그 수집'],
    providedTools: ['fetch'],
  },
  {
    id: 'chrome-devtools',
    title: 'Chrome DevTools',
    description: 'Chrome DevTools 브라우저 디버깅·성능 점검 MCP (무료)',
    requiredEnv: [],
    hasWriteTools: true,
    enabledByDefault: false,
    command: 'npx',
    args: ['-y', 'chrome-devtools-mcp@1.17.0'],
    free: true,
    useCases: ['콘솔 오류·네트워크 요청 진단', '실행 중 웹 페이지 DOM·성능 프로파일링'],
    providedTools: ['list_pages', 'navigate_page', 'take_snapshot', 'list_console_messages', 'list_network_requests'],
  },
  {
    id: 'memory',
    title: 'Memory',
    description: '공식 Memory 지식 그래프 장기 기억 MCP (무료)',
    requiredEnv: [],
    hasWriteTools: true,
    enabledByDefault: false,
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory@2.2.4'],
    free: true,
    useCases: ['세션 간 프로젝트 개념·결정 지식 그래프 유지', '엔티티·관계 검색 및 누적'],
    providedTools: ['create_entities', 'create_relations', 'search_nodes', 'read_graph'],
  },
  {
    id: LOCAL_VERIFY_SERVER_ID,
    title: 'Local Verify',
    description: 'AI-Stro 내장 무료 로컬 검증 MCP (외부 npm 0개)',
    requiredEnv: [],
    hasWriteTools: false,
    enabledByDefault: false,
    command: 'ELECTRON_RUN_AS_NODE',
    args: ['local-verify-entry'],
    free: true,
    useCases: ['워크스페이스 파일 통계·줄바꿈 점검', 'SHA-256 해시·JSON 문법 즉시 검증'],
    providedTools: ['workspace_stats', 'file_hash', 'json_validate'],
  },
];

const BY_ID = new Map<OfficialPresetId, OfficialPreset>(OFFICIAL_PRESETS.map((preset) => [preset.id, preset]));

export function getOfficialPreset(id: string): OfficialPreset | undefined {
  return BY_ID.get(id as OfficialPresetId);
}

export function officialPresetIds(): readonly OfficialPresetId[] {
  return OFFICIAL_PRESET_IDS;
}

export function isPresetEnabledByDefault(id: OfficialPresetId): false {
  void id;
  return false;
}
