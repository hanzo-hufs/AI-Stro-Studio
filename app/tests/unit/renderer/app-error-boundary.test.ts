/**
 * TASK-356 (`DEC-502` ④):
 * ① `AppErrorBoundary` 에러 복구 UI 렌더 · `DEC-33` 인라인 `style=` 0건
 * ② `main.tsx` 최상위 `<AppErrorBoundary><App /></AppErrorBoundary>` 감싸기 및 `main/index.ts` `render-process-gone` 복구 가드
 * ③ `SettingsView` `mcpServersFromView` 불완전 페이로드 null-safe 방어 · `onRequestMcpOrgIntro` 배선
 * ④ `Studio` `onRequestMcpOrgIntro` → `buildMcpOrgIntroPrompt` + `data.sendChat` + `selectSession` 배선
 * ⑤ `v16-features.css` `.v16-switch` `position: relative;` 및 `DEC-33` HEX=0 유지
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { McpToolboxViewPayload } from '../../../contracts/ipc-channels';
import { AppErrorBoundary } from '../../../src/renderer/components/common/AppErrorBoundary';
import { mcpServersFromView } from '../../../src/renderer/components/views/SettingsView';

const readApp = (rel: string) => readFileSync(resolve(__dirname, '../../../src', rel), 'utf8');
const stripCssComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

describe('TASK-356 REQ-1 — AppErrorBoundary & 메인 복구 가드', () => {
  it('예외가 없으면 자식 요소를 그대로 렌더링한다', () => {
    const html = renderToStaticMarkup(
      createElement(AppErrorBoundary, null, createElement('div', { className: 'ok-child' }, '정상 화면')),
    );
    expect(html).toContain('정상 화면');
    expect(html).not.toContain('화면을 표시하는 중 예기치 않은 오류가 발생했습니다');
  });

  it('미처리 예외를 포착하면 검은 화면 대신 쉬운 한국어 복구 카드(.app-shell/.fullscreen/.panel/.alert-err/.btn)를 표시한다', () => {
    const err = new Error('MCP 상태 렌더링 중 null 참조');
    const derived = AppErrorBoundary.getDerivedStateFromError(err);
    expect(derived.error).toBe(err);

    const instance = new AppErrorBoundary({ children: createElement('div', null, '자식') });
    instance.state = derived;
    const html = renderToStaticMarkup(instance.render() as ReturnType<typeof createElement>);

    expect(html).toContain('class="app-shell"');
    expect(html).toContain('class="fullscreen"');
    expect(html).toContain('class="panel"');
    expect(html).toContain('alert-err');
    expect(html).toContain('class="btn');
    expect(html).toContain('화면을 표시하는 중 예기치 않은 오류가 발생했습니다');
    expect(html).toContain('MCP 상태 렌더링 중 null 참조');
    expect(html).toContain('화면 다시 불러오기');
    expect(html).toContain('재시도');

    // [재시도]는 state.error를 null로 되돌린다.
    const setState = vi.fn();
    instance.setState = setState;
    (instance as unknown as { handleReset: () => void }).handleReset();
    expect(setState).toHaveBeenCalledWith({ error: null });
  });

  it('AppErrorBoundary.tsx는 DEC-33 인라인 style= 0건(주석 포함)을 엄격히 지킨다', () => {
    const tsx = readApp('renderer/components/common/AppErrorBoundary.tsx');
    expect(tsx).not.toMatch(/style=/);
    expect(tsx).not.toMatch(/style=\{\{/);
  });

  it('main.tsx가 App을 AppErrorBoundary로 감싸고 main/index.ts에 render-process-gone·unresponsive 복구 가드가 있다', () => {
    const mainTsx = readApp('renderer/main.tsx');
    expect(mainTsx).toContain("import { AppErrorBoundary } from './components/common/AppErrorBoundary';");
    expect(mainTsx).toMatch(/<AppErrorBoundary>\s*<App \/>\s*<\/AppErrorBoundary>/);

    const mainTs = readApp('main/index.ts');
    expect(mainTs).toContain("win.webContents.on('render-process-gone'");
    expect(mainTs).toContain("win.on('unresponsive'");
    expect(mainTs).toContain('RENDERER_RECOVERY_WINDOW_MS = 30_000');
    expect(mainTs).toContain('RENDERER_RECOVERY_MAX_RELOADS = 2');
    expect(mainTs).toContain("details.reason === 'clean-exit'");
    expect(mainTs).toContain('app.exit(1)');
  });
});

describe('TASK-356 REQ-2 — mcpServersFromView 방어 & Studio 조직 개편 도입 배선 & CSS', () => {
  it('불완전한 mcp-toolbox:state 페이로드에서도 예외 없이 빈 배열·기본값으로 변환한다', () => {
    const empty = mcpServersFromView({} as unknown as McpToolboxViewPayload, 'proj-1');
    expect(empty).toEqual({ servers: [], bindings: {} });

    const partial = mcpServersFromView(
      {
        servers: [
          {
            id: 'github',
            title: 'GitHub',
            description: '저장소 연동',
            preset: true,
            enabled: true,
            hasWriteTools: true,
            local: false,
            requiredEnv: ['GITHUB_TOKEN'],
            envPresent: undefined,
          },
          {
            id: 'local-verify',
            title: '로컬 검증',
            description: '무료 내장',
            preset: true,
            enabled: false,
            hasWriteTools: false,
            local: true,
            requiredEnv: undefined,
            envPresent: undefined,
          },
        ],
        roleBindings: {
          'proj-1': {
            'role-1': ['github'],
            'role-2': 'not-an-array',
          },
        },
      } as unknown as McpToolboxViewPayload,
      'proj-1',
    );
    expect(partial.servers).toHaveLength(2);
    expect(partial.servers[0]).toMatchObject({
      id: 'github',
      enabled: true,
      envVar: 'GITHUB_TOKEN',
      envDetected: false,
      boundRoleKeys: ['role-1'],
    });
    expect(partial.servers[1]).toMatchObject({
      id: 'local-verify',
      enabled: false,
      envVar: undefined,
      envDetected: undefined,
      boundRoleKeys: [],
    });
  });

  it('SettingsView와 Studio가 onRequestMcpOrgIntro를 통해 Head 채팅창으로 원클릭 연결된다', () => {
    const settingsTsx = readApp('renderer/components/views/SettingsView.tsx');
    expect(settingsTsx).toContain('readonly onRequestMcpOrgIntro?: (server: McpToolServer) => void;');
    expect(settingsTsx).toContain('onRequestOrgIntro={onRequestMcpOrgIntro}');

    const studioTsx = readApp('renderer/components/shell/Studio.tsx');
    expect(studioTsx).toContain("import { buildMcpOrgIntroPrompt } from '../../logic/mcp-org-intro';");
    expect(studioTsx).toContain('onRequestMcpOrgIntro=');
    expect(studioTsx).toContain('buildMcpOrgIntroPrompt(server)');
    expect(studioTsx).toContain('data.sendChat(headSession.key, prompt)');
    expect(studioTsx).toContain('selectSession(headSession.key)');
    expect(studioTsx).toContain('현재 활성 Head 세션이 없어 조직 개편 논의를 시작할 수 없습니다.');
  });

  it('v16-features.css .v16-switch에 position: relative가 있고 HEX 색이 0건이다', () => {
    const css = stripCssComments(readApp('renderer/styles/v16-features.css'));
    expect(css).toMatch(/\.v16-switch\s*\{[^}]*position:\s*relative;/);
    expect(css).not.toMatch(HEX);
  });
});
