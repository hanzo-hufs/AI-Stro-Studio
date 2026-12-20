/**
 * TASK-118 REQ-4: 원격 결정 경로의 검증 토큰. 서비스 모듈 밖에서는 만들 수 없고, 한 번만 쓸 수 있으며, 발급한 카드·결정에만 통한다.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as publicApi from '../../../src/main/remote-approval';
import { consumeRemoteApprovalToken, mintRemoteApprovalToken } from '../../../src/main/remote-approval/token';

const grant = { sessionId: 's1', approvalId: 'a1', decision: 'allow-once' } as const;

describe('REQ-4 토큰', () => {
  it('발급한 카드·결정에 한 번만 통한다', () => {
    const token = mintRemoteApprovalToken(grant);
    expect(consumeRemoteApprovalToken(token, grant)).toBe(true);
    expect(consumeRemoteApprovalToken(token, grant)).toBe(false); // 이미 쓴 토큰
  });

  it('위조·빈 값·엉뚱한 값은 모두 거부한다', () => {
    for (const forged of [undefined, null, 0, 1, '', 'token', true, {}, [], Object.create(null), Object.freeze({ sessionId: 's1', approvalId: 'a1', decision: 'allow-once' }), () => undefined, Symbol('x'), new Proxy({}, {})]) {
      expect(consumeRemoteApprovalToken(forged, grant)).toBe(false);
    }
  });

  it('다른 세션·다른 카드·다른 결정의 토큰은 거부하고, 한 번 시도하면 그 토큰은 못 쓴다', () => {
    for (const other of [{ ...grant, sessionId: 's2' }, { ...grant, approvalId: 'a2' }, { ...grant, decision: 'deny' as const }]) {
      const token = mintRemoteApprovalToken(grant);
      expect(consumeRemoteApprovalToken(token, other)).toBe(false);
      expect(consumeRemoteApprovalToken(token, grant)).toBe(false); // 어긋난 시도로 이미 소진됐다
    }
  });

  it('토큰 두 개는 서로 다른 객체이고 서로를 대신할 수 없다', () => {
    const first = mintRemoteApprovalToken(grant);
    const second = mintRemoteApprovalToken(grant);
    expect(first).not.toBe(second);
    expect(consumeRemoteApprovalToken(first, grant)).toBe(true);
    expect(consumeRemoteApprovalToken(second, grant)).toBe(true);
  });

  it('토큰 객체를 복사하거나 직렬화해도 통하지 않는다', () => {
    const token = mintRemoteApprovalToken(grant);
    expect(consumeRemoteApprovalToken({ ...(token as object) }, grant)).toBe(false);
    expect(consumeRemoteApprovalToken(JSON.parse(JSON.stringify(token)), grant)).toBe(false);
    expect(consumeRemoteApprovalToken(structuredClone(token), grant)).toBe(false);
    expect(JSON.stringify(token)).toBe('{}'); // 승인·세션 정보가 토큰 속에 없다
    expect(consumeRemoteApprovalToken(token, grant)).toBe(true);
  });

  it('토큰 객체는 변경할 수 없다', () => {
    const token = mintRemoteApprovalToken(grant) as unknown as Record<string, unknown>;
    expect(Object.isFrozen(token)).toBe(true);
    expect(() => { 'use strict'; token['decision'] = 'deny'; }).toThrow();
  });
});

describe('REQ-4 공개 표면: 토큰을 만드는 함수는 모듈 밖으로 나가지 않는다', () => {
  it('index.ts는 토큰을 검증하는 함수만 내보내고 만드는 함수는 내보내지 않는다', () => {
    expect(Object.keys(publicApi)).toContain('consumeRemoteApprovalToken');
    expect(Object.keys(publicApi)).not.toContain('mintRemoteApprovalToken');
    expect(Object.values(publicApi)).not.toContain(mintRemoteApprovalToken);
  });

  it('소스에서 토큰을 만드는 import는 service.ts와 시험뿐이다', () => {
    const roots = [path.resolve(__dirname, '../../../src')];
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        const text = readFileSync(full, 'utf8');
        if (/mintRemoteApprovalToken/.test(text) && !/remote-approval[\\/](service|token)\.ts$/.test(full)) offenders.push(path.relative(roots[0]!, full));
      }
    };
    for (const root of roots) walk(root);
    expect(offenders).toEqual([]);
  });
});
