/**
 * TASK-404 (DEC-523 · DEC-524): v1.10.0 Wave 2-C 최종 통합 배선 경량 검증.
 * - mcp-toolbox:test-connection / mcp-toolbox:state(roleStatuses) / resolveRoleMcpServers + Codex ai_stro_desktop
 * - computerUseGuard.tryAcquireLock 배선
 * - dispatchQueue quotaBlocked fail-open
 * - chat-service removeRestartCheck + closeRuntime 호출 배선
 * - watchHub onStatusBatch 묶음 훅 배선
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildMcpToolboxView,
  emptyMcpToolboxState,
  LOCAL_VERIFY_SERVER_ID,
  testMcpServerConnection,
} from '../../src/main/mcp-toolbox';
import type { ProjectSummary } from '../../contracts/ipc-channels';
import { createDispatchRunner } from '../../src/main/ipc/dispatch-confirm';
import { createDispatchQueue, dispatchQueueStorage } from '../../src/main/ipc/dispatch-queue';
import { createRestartCheckDelivery } from '../../src/main/restart/delivery';

const APP_SERVICES_PATH = path.resolve(__dirname, '../../src/main/ipc/app-services.ts');
const CHAT_SERVICE_PATH = path.resolve(__dirname, '../../src/main/chat/chat-service.ts');

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('v1.10.0 최종 통합 배선 (TASK-404)', () => {
  it('app-services.ts에 7개 최종 배선이 모두 연결되고 구 스텁/로컬 buildMcpToolboxView가 제거되어 있다', () => {
    const source = readFileSync(APP_SERVICES_PATH, 'utf8');
    expect(source).not.toContain('연결 테스트 엔진 배선 대기 중입니다.');
    expect(source).not.toContain('function buildMcpToolboxView(');
    expect(source).toContain('testMcpServerConnection(');
    expect(source).toContain('buildMcpToolboxView({');
    expect(source).toContain('resolveRoleMcpServers:');
    expect(source).toContain('computerUseMcpServer:');
    expect(source).toContain('tryAcquireLock: holder => cuGuard.tryAcquireLock(holder)');
    expect(source).toContain('quotaBlocked:');
    expect(source).toContain('onStatusBatch:');
    expect(source).toContain('chat.removeRestartCheck(projectId)');

    const chatSource = readFileSync(CHAT_SERVICE_PATH, 'utf8');
    expect(chatSource).toContain('removeRestartCheck(projectId: string): void');
    expect(chatSource).toContain('this.restartChecks.removeProject(projectId)');
  });

  it('mcp-toolbox:state용 buildMcpToolboxView는 9프리셋 메타와 프로젝트/부서별 roleStatuses를 반환한다', () => {
    const state = {
      ...emptyMcpToolboxState(),
      enabled: { [LOCAL_VERIFY_SERVER_ID]: true, github: true, 'unknown-server': true },
      roleBindings: {
        'proj-1': {
          'role-1': [LOCAL_VERIFY_SERVER_ID, 'github', 'unknown-server'],
        },
      },
    };
    const view = buildMcpToolboxView({
      state,
      env: {},
      estop: false,
      projectId: 'proj-1',
      localVerify: {
        execPath: process.execPath,
        entryScriptPath: 'local-verify-entry.js',
        workspaceRoot: path.resolve('C:/workspace/demo'),
        estopFilePath: path.resolve('C:/workspace/estop.flag'),
      },
    });
    expect(view.servers.filter(s => s.preset)).toHaveLength(9);
    expect(view.roleStatuses?.['proj-1']?.['role-1']).toEqual({
      active: [LOCAL_VERIFY_SERVER_ID],
      skipped: [
        { serverId: 'github', reason: 'missing-env', envKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN'] },
        { serverId: 'unknown-server', reason: 'unknown' },
      ],
    });
  });

  it('mcp-toolbox:test-connection용 testMcpServerConnection은 E-STOP·미등록 서버·환경변수 누락을 즉시 거부한다', async () => {
    const state = emptyMcpToolboxState();
    const estopRes = await testMcpServerConnection({
      serverId: LOCAL_VERIFY_SERVER_ID,
      state,
      env: {},
      estop: true,
      cwd: process.cwd(),
    });
    expect(estopRes.ok).toBe(false);
    expect(estopRes.error).toContain('E-STOP');

    const unknownRes = await testMcpServerConnection({
      serverId: 'no-such-server',
      state,
      env: {},
      estop: false,
      cwd: process.cwd(),
    });
    expect(unknownRes.ok).toBe(false);
    expect(unknownRes.error).toContain('알 수 없는');

    const missingEnvRes = await testMcpServerConnection({
      serverId: 'github',
      state,
      env: {},
      estop: false,
      cwd: process.cwd(),
    });
    expect(missingEnvRes.ok).toBe(false);
    expect(missingEnvRes.error).toContain('GITHUB_PERSONAL_ACCESS_TOKEN');
  });

  it('dispatchQueue quotaBlocked가 true면 보류하고 false(fail-open)일 때는 정상 배정한다', async () => {
    const root = await makeTempDir('ai-stro-wiring-quota-');
    const taskDir = path.join(root, '_ai_hub', 'claude', 'tasks');
    await mkdir(taskDir, { recursive: true });
    await writeFile(path.join(taskDir, 'TASK-404.md'), '# TASK-404\n');
    const project: ProjectSummary = {
      id: 'p1', name: 'DEMO', initials: 'D', dirPath: root, kitVersion: 'v1', orgPreset: 'B',
      plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
      roles: [
        { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
        { rank: 'Body', dept: '구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
      ],
      hasHub: true, hasGit: false, lastOpenedAt: '2026-12-20T00:00:00.000Z',
    };
    const sent: string[] = [];
    const runner = createDispatchRunner({
      getProject: async id => (id === 'p1' ? project : null),
      isHighCost: () => false,
      open: async () => ({ sessionId: 's1', state: 'IDLE_PROMPT', resumed: false, items: [], hasMore: false, error: null }),
      setModel: async () => true,
      sendInternal: async (_id, parts) => {
        sent.push(parts.map(p => (p.type === 'text' ? p.text : '')).join(''));
        return { accepted: true, turnId: 't1' };
      },
      isStopped: () => false,
      isSessionAlive: () => true,
      onRoleAvailable: () => undefined,
    });
    const makeQueue = (quotaBlocked: (cli: string) => boolean) => createDispatchQueue({
      storage: dispatchQueueStorage(root),
      runner,
      roleState: () => ({ sessionId: 's1', state: 'IDLE_PROMPT', approvalCount: 0, sending: false, ready: true, acting: false }),
      isPaused: () => false,
      quotaBlocked,
      notice: () => undefined,
      onError: () => undefined,
    });

    const blockedQueue = makeQueue(() => true);
    const req = { projectId: 'p1', taskId: 'TASK-404', roleKey: 'role-1', selection: { model: 'Sonnet 5.5', effort: 'high' }, allowHighCost: false };
    expect((await blockedQueue.submit(req, 'claude')).outcome).toBe('queued');
    expect(sent).toEqual([]);
    await blockedQueue.close();

    // 예외가 나더라도 fail-open(false)으로 처리하면 배정이 막히지 않는다.
    const safeFailOpen = (fn: (cli: string) => boolean) => (cli: string): boolean => {
      try { return fn(cli); } catch { return false; }
    };
    const openQueue = makeQueue(safeFailOpen(() => { throw new Error('quota unavailable'); }));
    await openQueue.restore('p1');
    await vi.waitFor(() => expect(sent).toEqual(['TASK-404 진행해']));
    await openQueue.close();
  });

  it('removeRestartCheck(removeProject)는 닫힌 프로젝트의 대기 보고·발송 이력을 정리한다', async () => {
    const send = vi.fn(async () => 'rejected' as const);
    const delivery = createRestartCheckDelivery({ send, onSent: () => undefined });
    const report = { id: 'restart-1', text: '재시작 점검', count: 1 };
    delivery.queue('proj-closed', report);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    delivery.removeProject('proj-closed');
    delivery.retryPending();
    await new Promise(resolve => setImmediate(resolve));
    expect(send).toHaveBeenCalledTimes(1);
    delivery.close();
  });
});
