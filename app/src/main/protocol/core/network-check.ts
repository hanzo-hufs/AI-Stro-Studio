import { networkInterfaces } from 'node:os';

export type NetworkProbe = () => boolean;

function electronOnline(): boolean | undefined {
  if (process.versions.electron === undefined) return undefined;
  try {
    const { net } = require('electron') as Pick<typeof import('electron'), 'net'>;
    return net?.isOnline();
  } catch {
    return undefined;
  }
}

/** 로컬 연결 단서만 확인한다. 공급자에 연결을 시도하거나 응답을 기다리지 않는다. */
export function isLocalNetworkOnline(
  readOnline: () => boolean | undefined = electronOnline,
  readInterfaces: typeof networkInterfaces = networkInterfaces,
): boolean {
  try {
    if (readOnline() === false) return false;
  } catch {
    // Electron 신호가 없으면 OS 인터페이스를 확인한다.
  }
  try {
    return Object.values(readInterfaces()).some((addresses) =>
      addresses?.some(({ internal, family, address }) =>
        !internal && ((family === 'IPv4' && address !== '0.0.0.0') || (family === 'IPv6' && address !== '::')),
      ),
    );
  } catch {
    return true;
  }
}

export const defaultNetworkProbe: NetworkProbe = isLocalNetworkOnline;
