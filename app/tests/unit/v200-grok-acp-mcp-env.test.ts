import { describe, expect, it } from 'vitest';
import { GrokAcpDriver } from '../../src/main/protocol/drivers/grok-acp';
import { LEASE_ENV, LEASE_SESSION_ENV } from '../../src/main/computer-use/types';

describe('GrokAcpDriver ACP McpServerStdio env 배열 직렬화 회귀', () => {
  it('session/new·session/load에 전달하는 mcpServers[].env를 ACP EnvVariable[] 배열로 변환한다', () => {
    const driver = new GrokAcpDriver({
      command: 'grok',
      profileDir: 'C:\\Work\\grok-profile',
      probeVersion: async () => '2.0.21',
      mcpServers: [
        {
          name: 'ai_stro_desktop',
          command: 'node',
          args: ['mcp-entry.js'],
          env: { [LEASE_ENV]: 'lease-token', FOO: 'BAR' },
        },
        {
          name: 'memory',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-memory@2.2.4'],
        },
      ],
    });
    (driver as unknown as { appSessionId: string }).appSessionId = 'sess-grok-1';
    const serialized = (driver as unknown as {
      mcpServersForSession: () => readonly { name: string; command: string; args: readonly string[]; env: unknown }[];
    }).mcpServersForSession();

    expect(serialized).toHaveLength(2);
    expect(Array.isArray(serialized[0]?.env)).toBe(true);
    expect(serialized[0]?.env).toEqual([
      { name: LEASE_ENV, value: 'lease-token' },
      { name: 'FOO', value: 'BAR' },
      { name: LEASE_SESSION_ENV, value: 'sess-grok-1' },
    ]);
    expect(serialized[1]?.env).toEqual([]);
  });
});
