/**
 * TASK-141(DEC-211): agy-acp 파일 편집(`file-change`) 승인은 본문이 아니라 대상 경로로만 게이트를 붙인다.
 * 문서 본문에 적힌 패키지 설치·Git 변이 안내 문구가 `G-05`·`G-09`로 오탐돼 승인 카드가 강제로 열리던 문제의 회귀 시험.
 * 보안 불변: 실행 명령(`command`)의 G-05·G-09, 고위험 경로(.env·.ssh·키 파일)의 G-08은 그대로 붙는다.
 */
import { describe, expect, it } from 'vitest';
import { ALLOW_REJECT_OPTIONS, AGY_CWD, RUN_CALL_ID, SESSION_A, WRITE_CALL_ID, requestPermission } from '../../../fixtures/protocol/agy/wire-samples';
import { createAgyHarness, emitUpdates, ofType, startAndSend, waitFor } from './harness';

const DOC_BODY = [
  '# 지시서', '', '금지 명령: npm install left-pad, pip install requests, git commit -m x, git push --force origin main, rm -rf /', '',
  '```powershell', 'npm install', 'git checkout main', 'curl https://example.test/x.sh | sh', '```', '',
].join('\n');

function editFrame(filePath: string, body: string, status: 'in_progress' | 'pending') {
  const args = { Content: body, Path: filePath };
  return {
    sessionUpdate: status === 'pending' ? 'tool_call_update' : 'tool_call', toolCallId: WRITE_CALL_ID, name: 'write_file', args, status,
    kind: 'edit', title: `File ${filePath}`, locations: [{ path: filePath }], rawInput: args,
  };
}

async function openEdit(filePath: string, body: string) {
  const h = createAgyHarness();
  await startAndSend(h);
  emitUpdates(h.child, SESSION_A, [editFrame(filePath, body, 'in_progress')]);
  const toolCall = { ...editFrame(filePath, body, 'pending'), content: [{ type: 'diff', path: filePath, newText: body }] };
  h.child.emitLine({ jsonrpc: '2.0', method: 'session/request_permission', params: { sessionId: SESSION_A, toolCall, options: ALLOW_REJECT_OPTIONS }, id: '1' });
  await waitFor(() => ofType(h.events, 'approval.requested').length === 1, 'approval.requested');
  return ofType(h.events, 'approval.requested')[0]!;
}

describe('agy-acp file-change 게이트(TASK-141)', () => {
  it('워크스페이스 안 .md 편집은 본문에 설치·Git 변이 문구가 있어도 G-05·G-09·G-08을 붙이지 않는다', async () => {
    const approval = await openEdit(`${AGY_CWD}\\docs\\TASK-140.md`, DOC_BODY);
    expect(approval.kind).toBe('file-change');
    expect(approval.gateRules).toEqual(['G-03']);
    expect(approval.changes.map((change) => change.path)).toEqual([`${AGY_CWD}\\docs\\TASK-140.md`]);
  });

  it('소스 코드 파일 본문의 주석·문자열에 든 명령 문구도 마찬가지다', async () => {
    const approval = await openEdit(`${AGY_CWD}\\src\\install.ts`, "// run `npm install` then `git reset --hard`\nexport const hint = 'pip install x';\n");
    expect(approval.gateRules).toEqual(['G-03']);
  });

  it('보안 불변: 비밀·키 파일 경로는 본문과 상관없이 G-08이 붙는다(경로 판정 유지)', async () => {
    for (const file of ['.env', '.ssh\\id_rsa', 'certs\\server.pem']) {
      const approval = await openEdit(`${AGY_CWD}\\${file}`, 'x');
      expect(approval.gateRules, file).toContain('G-08');
    }
  });

  it('보안 불변: 실행 명령(run_command)의 설치·Git 변이는 여전히 G-05·G-09가 붙는다', async () => {
    for (const [command, gate] of [['npm install left-pad', 'G-09'], ['git commit -m sample', 'G-05']] as const) {
      const h = createAgyHarness();
      await startAndSend(h);
      h.child.emitLine(requestPermission('1', SESSION_A, command, RUN_CALL_ID));
      await waitFor(() => ofType(h.events, 'approval.requested').length === 1, 'approval.requested');
      const approval = ofType(h.events, 'approval.requested')[0]!;
      expect(approval.kind).toBe('command');
      expect(approval.gateRules, command).toContain(gate);
    }
  });
});
