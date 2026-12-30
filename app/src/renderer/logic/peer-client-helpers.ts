/**
 * TASK-690 (`DEC-663` · `DEC-664` Wave 2-B):
 * PC ↔ PC 버전 일치 게이트 · 외부망 보조 PC용 APK 다운로드 URL 오리진 재매핑 ·
 * 피어 허용 단계 표시 헬퍼 및 App ↔ PcToPcConnectPanel 경량 동기화 버스.
 */
import type { PeerAgentActionKind, PeerAgentAllowLevel } from '../../../contracts/ipc-channels';

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

const SEMVER_PATTERN = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i;

function parseSemver(raw: string): ParsedSemver | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = SEMVER_PATTERN.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = match[2] !== undefined ? Number(match[2]) : 0;
  const patch = match[3] !== undefined ? Number(match[3]) : 0;
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split('.').filter((part) => part.length > 0) : [];
  return { major, minor, patch, prerelease };
}

function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const leftNum = /^\d+$/.test(left);
    const rightNum = /^\d+$/.test(right);
    if (leftNum && rightNum) {
      const diff = Number(left) - Number(right);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (leftNum !== rightNum) {
      return leftNum ? -1 : 1;
    } else if (left !== right) {
      return left < right ? -1 : 1;
    }
  }
  return 0;
}

/** `v` 접두와 선행/후행 공백을 허용해 두 SemVer 문자열을 비교한다(-1 | 0 | 1). */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa && pb) {
    if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
    if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
    if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
    return comparePrerelease(pa.prerelease, pb.prerelease);
  }
  const na = a.trim().replace(/^v/i, '');
  const nb = b.trim().replace(/^v/i, '');
  if (na === nb) return 0;
  return na < nb ? -1 : 1;
}

export type PcVersionGateStatus = 'checking' | 'matched' | 'host-newer' | 'host-older';

export interface PcVersionGateResult {
  readonly status: PcVersionGateStatus;
  readonly allowed: boolean;
  readonly canOneClickUpdate?: boolean;
}

/** 로컬 PC 버전과 메인 호스트 PC 버전을 비교해 원격 제어 허용 여부를 판정한다. */
export function evaluatePcVersionGate(
  localVersion: string | null | undefined,
  hostVersion: string | null | undefined,
  updateAvailable?: boolean,
): PcVersionGateResult {
  const local = typeof localVersion === 'string' ? localVersion.trim() : '';
  const host = typeof hostVersion === 'string' ? hostVersion.trim() : '';
  if (!local || !host) {
    return { status: 'checking', allowed: false };
  }
  const cmp = compareSemver(local, host);
  if (cmp === 0) {
    return { status: 'matched', allowed: true };
  }
  if (cmp < 0) {
    return {
      status: 'host-newer',
      allowed: false,
      canOneClickUpdate: Boolean(updateAvailable),
    };
  }
  return {
    status: 'host-older',
    allowed: false,
    canOneClickUpdate: false,
  };
}

/**
 * 외부망(QuickTunnel / NamedTunnel / Tailscale)으로 연결된 보조 PC가 호스트 LAN 오리진의
 * 클라이언트 업데이트 다운로드 주소를 실제로 연결된 호스트 오리진으로 안전하게 재매핑한다.
 */
export function rewritePeerDownloadUrlToConnectedBase(
  downloadUrl: string,
  connectedBaseUrl: string | null | undefined,
): string {
  if (typeof downloadUrl !== 'string' || !downloadUrl.trim()) return downloadUrl;
  if (typeof connectedBaseUrl !== 'string' || !connectedBaseUrl.trim()) return downloadUrl;
  let parsedDownload: URL;
  let parsedBase: URL;
  try {
    parsedDownload = new URL(downloadUrl.trim());
    parsedBase = new URL(connectedBaseUrl.trim());
  } catch {
    return downloadUrl;
  }
  if (
    (parsedDownload.protocol !== 'http:' && parsedDownload.protocol !== 'https:')
    || (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:')
  ) {
    return downloadUrl;
  }
  const isClientUpdatePath =
    parsedDownload.pathname.startsWith('/api/v1/client-update/download')
    || parsedDownload.pathname.startsWith('/api/v1/client-update/apk/');
  if (!isClientUpdatePath) return downloadUrl;
  return `${parsedBase.origin}${parsedDownload.pathname}${parsedDownload.search}${parsedDownload.hash}`;
}

export function formatVersionTag(version: string | null | undefined): string {
  const trimmed = (version ?? '').trim();
  if (!trimmed) return 'v?';
  return /^v/i.test(trimmed) ? `v${trimmed.slice(1)}` : `v${trimmed}`;
}

export interface PeerAllowLevelOption {
  readonly id: PeerAgentAllowLevel;
  readonly label: string;
  readonly badge: string;
  readonly description: string;
}

export const PEER_ALLOW_LEVEL_OPTIONS: readonly PeerAllowLevelOption[] = [
  {
    id: 'off',
    label: '허용 안 함 (기본)',
    badge: '허용 안 함',
    description: '메인 PC의 원격 기기 감지·패치·명령 요청을 모두 차단합니다.',
  },
  {
    id: 'detect-only',
    label: '기기 감지만 허용',
    badge: '기기 감지만',
    description: '이 PC에 USB로 연결된 Android 기기 목록 조회만 허용합니다.',
  },
  {
    id: 'device-patch',
    label: '휴대폰 APK 패치·파일 전달 허용',
    badge: 'APK 패치 허용',
    description: '메인 PC에서 이 PC에 연결된 휴대폰/태블릿 APK 패치와 파일 전달을 허용합니다.',
  },
  {
    id: 'full-with-approval',
    label: '전체 허용 · 셸은 매번 확인',
    badge: '전체 허용 (확인)',
    description: 'APK 패치·파일 전달에 더해 셸 실행 요청도 매번 확인 팝업으로 승인할 수 있습니다.',
  },
  {
    id: 'full-auto',
    label: '전체 허용 · 셸 자동 실행 (주의)',
    badge: '전체 자동 허용',
    description: 'APK 패치·파일 전달과 비파괴 셸 명령까지 매번 확인 없이 자동 실행합니다. 파괴적 명령 확인과 긴급 정지는 항상 유지됩니다.',
  },
];

export function formatPeerAllowLevelBadge(level: PeerAgentAllowLevel): string {
  return PEER_ALLOW_LEVEL_OPTIONS.find((item) => item.id === level)?.badge ?? level;
}

export function canPeerPatchApk(level: PeerAgentAllowLevel): boolean {
  return level === 'device-patch' || level === 'full-with-approval' || level === 'full-auto';
}

export const PEER_ACTION_LABELS: Readonly<Record<PeerAgentActionKind, string>> = {
  'peer:status': '피어 상태 조회',
  'peer:adb-devices': 'USB Android 기기 감지',
  'peer:list-staging': '스테이징 폴더 조회',
  'peer:adb-install-apk': 'Android APK 원격 설치',
  'peer:adb-launch-app': 'Android 앱 실행',
  'peer:transfer-file': '파일 전달',
  'peer:exec-shell': '셸 명령 실행',
};

export interface PcVersionGateUiState {
  readonly active: boolean;
  readonly gate: PcVersionGateResult;
  readonly localVersion: string;
  readonly hostVersion: string;
  readonly checking: boolean;
  readonly checkError: string | null;
  readonly updateBusy: boolean;
  readonly updateMessage: string | null;
  readonly updateError: string | null;
  readonly onInstallUpdate?: () => void | Promise<void>;
  readonly onRecheck?: () => void | Promise<void>;
}

let currentVersionGateUiState: PcVersionGateUiState | null = null;
const versionGateListeners = new Set<(state: PcVersionGateUiState | null) => void>();
const localPeerConfigListeners = new Set<() => void>();

export function getPcVersionGateUiState(): PcVersionGateUiState | null {
  return currentVersionGateUiState;
}

export function publishPcVersionGateUiState(next: PcVersionGateUiState | null): void {
  currentVersionGateUiState = next;
  for (const listener of versionGateListeners) {
    listener(next);
  }
}

export function subscribePcVersionGateUiState(
  listener: (state: PcVersionGateUiState | null) => void,
): () => void {
  versionGateListeners.add(listener);
  return () => {
    versionGateListeners.delete(listener);
  };
}

export function notifyLocalPeerConfigChanged(): void {
  for (const listener of localPeerConfigListeners) {
    listener();
  }
}

export function subscribeLocalPeerConfigChanged(listener: () => void): () => void {
  localPeerConfigListeners.add(listener);
  return () => {
    localPeerConfigListeners.delete(listener);
  };
}
