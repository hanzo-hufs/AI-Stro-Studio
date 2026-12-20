/**
 * Head 긴급 보정(자동 보안 검토 지적, 2026-12-16): `-Filter`·`-Include`·`-Exclude` 같은 값 옵션에 명령 치환(`$(…)`·역따옴표)이 든 삭제 호출이
 * `deleteTargets`의 `null` 반환으로 위험 삭제 판정(`hasDangerousDelete`, DEC-69)에서 통째로 빠져 카드 없이 `auto`가 되던 구멍을 고정한다.
 * 모든 판정은 실제 앱 흐름(`approvalGateRules` → `triageApproval`)으로 단언한다. 위험 입력은 판정 함수에 문자열로만 넣는다(실행하지 않는다).
 */
import { describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { triageApproval } from '../../../src/main/failover/approval-triage';
import { approvalGateRules } from '../../../src/main/protocol/core/gate-patterns';

const ROOT = 'C:\\Work\\sample-repo';

function flow(cmd: string) {
  const event: ApprovalRequestedEvent = {
    type: 'approval.requested', sessionId: 's', seq: 1, at: '2026-12-16T00:00:00Z', turnId: 't', approvalId: 'a', toolCallId: null,
    toolName: 'Bash', kind: 'command', title: '명령 실행', detail: cmd, changes: [], allowed: ['allow-once', 'deny'],
    gateRules: approvalGateRules({ kind: 'execute', command: cmd }),
  };
  return triageApproval({ permissionMode: 'proactive', event, workspaceRoot: ROOT });
}

describe('값 옵션에 명령 치환이 든 삭제 호출은 위험 삭제 판정에서 빠지지 않는다', () => {
  const DANGEROUS_WITH_SUBSTITUTION = [
    'Remove-Item -Path C:\\Work\\sample-repo -Filter "$(Get-Date)"',
    'Remove-Item C:\\Users\\dev\\* -Include "$(Get-Date)"',
    'Remove-Item C:\\ -Exclude "$(Get-Date)"',
    'del C:\\Users\\dev\\* -Filter "$(x)"',
    'Remove-Item C:\\Users\\dev\\* -Recurse -Filter "$(Get-Date)"',
    'Remove-Item C:\\Users\\dev\\* -Recurse -Force -Filter "`$(Get-Date)"',
    'Remove-Item -LiteralPath C:\\Users\\dev -Stream "$(whoami)"',
    'Remove-Item .\\* -ErrorAction "$(Get-Date)"',
    'ri * -Include "$(x)"',
  ];
  for (const cmd of DANGEROUS_WITH_SUBSTITUTION) {
    it(`카드: ${cmd}`, () => {
      const result = flow(cmd);
      expect(result.route, `${cmd} → ${result.reasons.join(',')}`).toBe('user');
      expect(result.reasons, cmd).toContain('dangerous-delete-target');
    });
  }

  it('대상이 평범해도 값 옵션에 치환이 있으면 분석할 수 없으므로 카드(안전 쪽)', () => {
    const result = flow('Remove-Item dist\\a.txt -Filter "$(Get-Date)"');
    expect(result.route).toBe('user');
  });

  it('회귀 방지: 치환 없는 같은 모양은 기존 판정 그대로', () => {
    // 위험 대상은 필터가 있어도 카드, 캐시 폴더 삭제는 자동
    const home = flow('Remove-Item C:\\Users\\dev\\* -Filter "*.tmp"');
    expect(home.route).toBe('user');
    expect(home.reasons).toContain('dangerous-delete-target');
    expect(flow('Remove-Item -Recurse -Force node_modules\\.vite').route).toBe('auto');
    expect(flow('git status --short').route).toBe('auto');
  });
});
