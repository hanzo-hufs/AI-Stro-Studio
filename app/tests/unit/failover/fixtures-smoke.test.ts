import { describe, expect, it } from 'vitest';
import { FAILOVER_SCENARIOS, PROACTIVE_CASES, SCENARIO_TRANSCRIPT_HANDOVER } from '../../fixtures/failover';

describe('failover and proactive fixtures', () => {
  it('covers the six named Head failover scenarios and isolates acting role keys from Body slots', () => {
    expect(FAILOVER_SCENARIOS).toHaveLength(6);

    for (const scenario of FAILOVER_SCENARIOS) {
      const bodyRoleKeys = Array.from({ length: 10 }, (_, index) => `role-${index}`);

      for (const { actingProviderSessionKey } of scenario.states) {
        if (actingProviderSessionKey === null) continue;
        expect(actingProviderSessionKey).toMatch(/^head-acting:(claude|codex|agy|copilot)$/);
        expect(actingProviderSessionKey).not.toMatch(/^role-[0-9]$/);
        expect(bodyRoleKeys).not.toContain(actingProviderSessionKey);
      }
    }

    expect(FAILOVER_SCENARIOS.find(({ id }) => id === 'confirm-takeover-and-auto-return')?.states.map(({ status }) => status))
      .toEqual(['takeover-pending', 'acting', 'return-pending', 'normal']);
  });

  it('includes 15 transcript items, dummy sensitive values, and content beyond the 12 KB handover cap', () => {
    expect(SCENARIO_TRANSCRIPT_HANDOVER).toHaveLength(15);
    const turnIds = SCENARIO_TRANSCRIPT_HANDOVER.flatMap((item) => 'turnId' in item ? [item.turnId] : []);
    expect(new Set(turnIds).size).toBeGreaterThanOrEqual(15);

    const transcriptText = JSON.stringify(SCENARIO_TRANSCRIPT_HANDOVER);
    expect(transcriptText).toContain('dev@example.com');
    expect(transcriptText).toContain('sk-test-dummy');
    expect(transcriptText.length).toBeGreaterThan(12 * 1024);
    expect(transcriptText).not.toContain('@gmail.com');
  });

  it('provides at least five auto-approvable and nine approval-required cases with G-03 first', () => {
    const autoCases = PROACTIVE_CASES.filter(({ expectedAutoApprove }) => expectedAutoApprove);
    const approvalRequiredCases = PROACTIVE_CASES.filter(({ expectedAutoApprove }) => !expectedAutoApprove);

    expect(autoCases.length).toBeGreaterThanOrEqual(5);
    expect(approvalRequiredCases.length).toBeGreaterThanOrEqual(9);
    expect(new Set(PROACTIVE_CASES.map(({ id }) => id)).size).toBe(PROACTIVE_CASES.length);
    expect(PROACTIVE_CASES.every(({ gateRules }) => gateRules[0] === 'G-03')).toBe(true);
    expect(PROACTIVE_CASES.find(({ id }) => id === 'allow-once-unsupported')?.allowed).not.toContain('allow-once');
  });
});
