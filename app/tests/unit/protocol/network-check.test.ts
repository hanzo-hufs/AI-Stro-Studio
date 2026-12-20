import type { networkInterfaces } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { isLocalNetworkOnline } from '../../../src/main/protocol/core/network-check';

const interfaces = (address: string, family: 'IPv4' | 'IPv6', internal = false): ReturnType<typeof networkInterfaces> => {
  const entry = { address, internal, netmask: '', mac: '', cidr: null };
  return { connected: [family === 'IPv4' ? { ...entry, family } : { ...entry, family, scopeid: 0 }] };
};

describe('로컬 네트워크 선감지', () => {
  it('Electron이 오프라인이면 인터페이스 조회 없이 차단한다', () => {
    const read = vi.fn(() => interfaces('192.0.2.1', 'IPv4'));
    expect(isLocalNetworkOnline(() => false, read)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it('비내부 IPv4/IPv6 주소를 허용하며 루프백만 있으면 차단한다', () => {
    expect(isLocalNetworkOnline(() => undefined, () => interfaces('192.0.2.1', 'IPv4'))).toBe(true);
    expect(isLocalNetworkOnline(() => true, () => interfaces('2001:db8::1', 'IPv6'))).toBe(true);
    expect(isLocalNetworkOnline(() => true, () => interfaces('127.0.0.1', 'IPv4', true))).toBe(false);
    expect(isLocalNetworkOnline(() => true, () => interfaces('::', 'IPv6'))).toBe(false);
  });

  it('Electron 실패 뒤 OS를 확인하며 OS 조회 실패로는 차단하지 않는다', () => {
    const unavailable = () => { throw new Error('조회 실패'); };
    expect(isLocalNetworkOnline(unavailable, () => ({}))).toBe(false);
    expect(isLocalNetworkOnline(unavailable, unavailable)).toBe(true);
  });
});
