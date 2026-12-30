/**
 * TASK-675 / DEC-653: 원격 호스트 LAN IP 가상 어댑터 오감지 배제.
 */
import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { detectLocalLanIpv4 } from '../../src/main/remote-host/service';

function ipv4(address: string, mac: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac,
    internal,
    cidr: `${address}/24`,
  };
}

describe('detectLocalLanIpv4 가상 어댑터 후순위', () => {
  it('한글 이더넷명 VirtualBox Host-Only보다 물리 Realtek 192.168을 선택한다', () => {
    expect(detectLocalLanIpv4({
      '이더넷 2': [ipv4('192.168.56.1', '0a:00:27:00:00:08')],
      '이더넷 4': [ipv4('192.168.0.21', 'd8:5e:d3:aa:bb:cc')],
    })).toBe('192.168.0.21');
  });

  it('VMware vmnet보다 물리 Ethernet을 선택한다', () => {
    expect(detectLocalLanIpv4({
      'VMware Network Adapter VMnet8': [ipv4('192.168.80.1', '00:50:56:c0:00:08')],
      Ethernet: [ipv4('192.168.0.21', 'd8:5e:d3:aa:bb:cc')],
    })).toBe('192.168.0.21');
  });

  it('vEthernet (WSL) 172.24보다 Wi-Fi 192.168을 선택한다', () => {
    expect(detectLocalLanIpv4({
      'vEthernet (WSL)': [ipv4('172.24.0.1', '00:15:5d:12:34:56')],
      'Wi-Fi': [ipv4('192.168.1.15', '3c:58:c2:11:22:33')],
    })).toBe('192.168.1.15');
  });

  it('Docker 브리지보다 물리 이더넷을 선택한다', () => {
    expect(detectLocalLanIpv4({
      docker0: [ipv4('172.17.0.1', '02:42:ac:11:00:01')],
      'br-0a1b2c3d4e5f': [ipv4('172.18.0.1', '02:42:ac:12:00:01')],
      '이더넷': [ipv4('192.168.0.21', 'd8:5e:d3:aa:bb:cc')],
    })).toBe('192.168.0.21');
  });

  it('Tailscale CGNAT와 링크로컬을 LAN 후보에서 제외한다', () => {
    expect(detectLocalLanIpv4({
      Tailscale: [ipv4('100.64.1.2', '00:00:00:00:00:00')],
      '로컬 영역 연결': [ipv4('169.254.12.34', 'd8:5e:d3:aa:bb:cc')],
      'Wi-Fi': [ipv4('192.168.0.21', '3c:58:c2:11:22:33')],
    })).toBe('192.168.0.21');
    expect(detectLocalLanIpv4({
      Tailscale: [ipv4('100.100.20.30', '00:00:00:00:00:00')],
      Ethernet: [ipv4('169.254.1.1', 'd8:5e:d3:aa:bb:cc')],
    })).toBe('127.0.0.1');
  });

  it('물리 192.168을 물리 172.16보다 우선한다', () => {
    expect(detectLocalLanIpv4({
      '이더넷': [ipv4('172.16.0.5', 'd8:5e:d3:aa:bb:cc')],
      'Wi-Fi': [ipv4('192.168.1.15', '3c:58:c2:11:22:33')],
    })).toBe('192.168.1.15');
  });

  it('가상 NIC만 있으면 가상 사설 IP로 폴백한다', () => {
    expect(detectLocalLanIpv4({
      '이더넷 2': [ipv4('192.168.56.1', '0a:00:27:00:00:08')],
    })).toBe('192.168.56.1');
    expect(detectLocalLanIpv4({
      'vEthernet (WSL)': [ipv4('172.24.0.1', '00:15:5d:12:34:56')],
    })).toBe('172.24.0.1');
  });

  it('후보가 없으면 127.0.0.1을 반환한다', () => {
    expect(detectLocalLanIpv4({})).toBe('127.0.0.1');
    expect(detectLocalLanIpv4({
      lo: [ipv4('127.0.0.1', '00:00:00:00:00:00', true)],
    })).toBe('127.0.0.1');
  });
});
