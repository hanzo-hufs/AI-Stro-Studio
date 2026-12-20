/**
 * TASK-108-R1 REQ-5·REQ-6: IPv6 사이트 로컬(fec0::/10) 판정과 웹 도구 이름 목록 정리.
 * 앞선 시험(web-lookup-guard.test.ts)은 수정하지 않았다. 주소는 문자열로만 넣고 어디에도 접속하지 않는다.
 */
import { describe, expect, it } from 'vitest';
import { inspectWebRequest, isWebContentSource, isWebLookupTool, WEB_TOOL_PROVIDERS } from '../../../src/main/failover/web-lookup-guard';

const privateFor = (url: string) => inspectWebRequest(`url: ${url}`).includes('private-address');

describe('REQ-5 IPv6 사이트 로컬 fec0::/10(fec0~feff)은 사설', () => {
  it.each(['fec0::1', 'fec0::', 'fed0::1', 'fee0::1', 'fef0::1', 'feff::1', 'feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'FEC0::1', 'fec1:2::3'])('http://[%s]/ → 사설', (host) => {
    expect(privateFor(`http://[${host}]/`), host).toBe(true);
    expect(inspectWebRequest(`http://[${host}]:8080/path`)).toContain('private-address');
  });

  it.each(['fe80::1', 'fe8f::1', 'fea0::1', 'febf::1', 'fc00::1', 'fd12:3456::1', '::1'])('기존 사설(%s)은 그대로 사설', (host) => {
    expect(privateFor(`http://[${host}]/`), host).toBe(true);
  });

  it.each(['fe00::1', 'fe7f::1', 'fe01::1', 'fe10::1', 'fe40::1', '2001:db8::1', '2606:4700::1111', '2a00:1450::1'])('경계 밖(%s)은 공개', (host) => {
    expect(privateFor(`http://[${host}]/`), host).toBe(false);
  });

  it('주소 입력란(스킴 없음)과 퍼센트 인코딩 우회에서도 같다', () => {
    expect(inspectWebRequest('host: [fec0::1]')).toContain('private-address');
    expect(inspectWebRequest('url: http://[fec0::1]/')).toContain('private-address');
    expect(inspectWebRequest('url: http://[fe00::1]/')).not.toContain('private-address');
  });
});

describe('REQ-6 웹 도구 이름 목록은 공급자별로 한곳에 있고 확인 여부가 표시된다', () => {
  it('Claude·Codex는 확인됨, Copilot·agy는 미확인으로 표시된다', () => {
    expect(WEB_TOOL_PROVIDERS.claude.confirmed).toBe(true);
    expect(WEB_TOOL_PROVIDERS.claude.names).toEqual(['WebFetch', 'WebSearch']);
    expect(WEB_TOOL_PROVIDERS.codex.confirmed).toBe(true);
    expect(WEB_TOOL_PROVIDERS.codex.names).toEqual(['webSearch']);
    expect(WEB_TOOL_PROVIDERS.copilot.confirmed).toBe(false);
    expect(WEB_TOOL_PROVIDERS.agy.confirmed).toBe(false);
    for (const provider of Object.values(WEB_TOOL_PROVIDERS)) expect(typeof provider.note).toBe('string');
  });

  it('판별 결과는 정리 전과 같다(동작 변화 없음)', () => {
    expect(isWebLookupTool({ cli: 'claude', toolName: 'WebSearch' })).toBe(true);
    expect(isWebLookupTool({ cli: 'claude', toolName: 'WebFetch' })).toBe(true);
    expect(isWebLookupTool({ cli: 'codex', toolName: 'webSearch' })).toBe(true);
    expect(isWebLookupTool({ cli: 'copilot', toolName: 'web_fetch' })).toBe(true);
    expect(isWebLookupTool({ cli: 'agy', toolName: 'search_web' })).toBe(true);
    expect(isWebLookupTool({ toolName: 'WebSearch' })).toBe(true);
    expect(isWebLookupTool({ toolName: 'webSearch' })).toBe(true);
    // 공급자가 다르면 그 이름은 웹이 아니다.
    expect(isWebLookupTool({ cli: 'claude', toolName: 'webSearch' })).toBe(false);
    expect(isWebLookupTool({ cli: 'codex', toolName: 'WebSearch' })).toBe(false);
    expect(isWebLookupTool({ cli: 'claude', toolName: 'search_web' })).toBe(false);
    expect(isWebLookupTool({ toolName: 'web_fetch' })).toBe(false);
    // 모르는 공급자·프로토타입 이름·MCP·이름 없음.
    for (const cli of ['unknown', '__proto__', 'constructor', 'toString']) expect(isWebLookupTool({ cli, toolName: 'WebSearch' }), cli).toBe(false);
    expect(isWebLookupTool({ cli: 'claude', toolName: 'mcp__fetch__WebFetch' })).toBe(false);
    expect(isWebLookupTool({ cli: 'claude', toolName: null })).toBe(false);
    expect(isWebLookupTool({ cli: 'claude', toolName: '' })).toBe(false);
  });

  it('Copilot·agy는 도구 종류(fetch)만으로 웹 조회 도구로 보지 않는다(G-08 제외 대상 아님), 오염 표시 대상은 된다', () => {
    for (const cli of ['copilot', 'agy']) {
      expect(isWebLookupTool({ cli, toolName: 'Viewing https://example.com', kind: 'fetch' }), cli).toBe(false);
      expect(isWebLookupTool({ cli, toolName: 'Fetching docs', kind: 'fetch' }), cli).toBe(false);
      expect(isWebLookupTool({ cli, toolName: 'anything', kind: 'fetch' }), cli).toBe(false);
      // 오염 표시(넓게 보는 쪽)는 종류만으로도 된다: 카드가 더 뜰 뿐이다.
      expect(isWebContentSource({ cli, toolName: 'Viewing https://example.com', kind: 'fetch' }), cli).toBe(true);
    }
    // 종류가 로컬이면 이름이 웹처럼 보여도 웹이 아니다.
    expect(isWebLookupTool({ cli: 'copilot', toolName: 'web_fetch', kind: 'execute' })).toBe(false);
    expect(isWebContentSource({ cli: 'copilot', toolName: 'web_fetch', kind: 'read' })).toBe(false);
  });

  it('목록에 새 이름을 더하는 일은 확인된 이름 한 곳만 고치면 된다(구조 시험)', () => {
    const everyName = Object.values(WEB_TOOL_PROVIDERS).flatMap((provider) => provider.names);
    expect(new Set(everyName).size).toBe(everyName.length);
    expect(Object.keys(WEB_TOOL_PROVIDERS).sort()).toEqual(['agy', 'claude', 'codex', 'copilot']);
  });
});
