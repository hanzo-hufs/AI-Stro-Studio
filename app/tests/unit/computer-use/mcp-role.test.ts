import { expect, it, vi } from 'vitest';
import { PROTOCOL_BASE_ARGS } from '../../../contracts/protocol-engine';
import { createHarness, startDriver, startRequest } from '../protocol/claude/harness';

const MCP_PATH = 'C:\\data\\userData\\computer-use\\claude-mcp.json';

it('REQ-1: Head·Body·새 시작·resume 모두 --mcp-config를 붙이고 역할 분기는 없다', async () => {
  const prepare = vi.fn(async () => MCP_PATH);
  for (const request of [
    startRequest({ role: 'Head', resume: null }),
    startRequest({ role: 'Body', resume: null }),
    startRequest({ role: 'Body', resume: '00000000-0000-4000-8000-000000000001' }),
    startRequest({ role: 'Head', resume: '00000000-0000-4000-8000-000000000002' }),
  ]) {
    const h = createHarness({ computerUse: { enabled: true, prepareMcpConfig: prepare } });
    await startDriver(h, request);
    const args = h.calls[0]?.args ?? [];
    expect(args, request.role).toContain('--chrome');
    expect(args[args.indexOf('--mcp-config') + 1]).toBe(MCP_PATH);
    expect(args[args.length - 2]).toBe('--mcp-config');
    expect(args.slice(0, PROTOCOL_BASE_ARGS['claude-stream-json'].length)).toEqual([...PROTOCOL_BASE_ARGS['claude-stream-json']]);
  }
  expect(prepare).toHaveBeenCalledTimes(4);
});
