import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { normalizeDeviceTrustTier, type DeviceTrustTier } from './rpc-policy.js'

const PAIR_MS = 120_000
const ACCESS_MS = 60 * 60_000
const REFRESH_MS = 30 * 86_400_000
/** 갱신 응답을 유실한 클라이언트가 직전 토큰으로 재시도할 수 있는 시간. */
const REFRESH_OVERLAP_MS = 5 * 60 * 1000

interface PairingSession {
  pairSessionId: string
  pairCode: string
  pairSecret: string
  expiresAt: number
  defaultTrustTier: DeviceTrustTier
}

interface PairingExchange {
  pairSessionId: string
  pairCode: string
  /** DEC-610: `requirePairingTotp`가 꺼져 있으면(기본) 생략·빈 문자열이어도 된다. */
  totpCode?: string
  deviceName: string
  platform: string
  clientId?: string
}

export interface DeviceInfo {
  deviceId: string
  deviceName: string
  platform: string
  pairedAt: number
  trustTier: DeviceTrustTier
  clientId?: string
}

export interface StoredDevice extends DeviceInfo {
  deviceSecret: string
  refreshTokenHash: string
  refreshExpiresAt: number
  previousRefreshTokenHash?: string
  /** 직전 토큰의 원래 만료 시각. 폐기 해시의 보관 기한으로 쓴다. */
  previousRefreshExpiresAt?: number
  /** 직전 토큰을 받아 주는 마지막 시각. 없으면(이전 저장본) 마지막 회전 시각에서 계산한다. */
  previousRefreshOverlapUntil?: number
  revokedRefreshHashes: Array<string | RevokedRefreshHash>
}

export interface DeviceStoreOptions {
  verifyTotp: (code: string) => boolean | Promise<boolean>
  /** DEC-610(Q-403): true일 때만 페어링 교환에서 Google OTP 6자리를 검증한다. 기본 false. */
  requirePairingTotp?: boolean
  now?: () => number
  persistence?: {
    load: () => StoredDevice[] | undefined
    /** Atomically replace the encrypted snapshot or throw. */
    save: (devices: StoredDevice[]) => void
  }
}

interface Tokens {
  accessToken: string
  accessExpiresAt: number
  refreshToken: string
  refreshExpiresAt: number
}

type TokenFailure = { ok: false; compromised?: true }

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function newSecret(): string {
  return randomBytes(32).toString('hex')
}

const MAX_REVOKED_REFRESH_HASHES = 128
type RevokedRefreshHash = { hash: string; expiresAt: number }

function activeRevokedHashes(device: StoredDevice, now: number): RevokedRefreshHash[] {
  return device.revokedRefreshHashes.slice(-MAX_REVOKED_REFRESH_HASHES)
    .map(entry => typeof entry === 'string' ? { hash: entry, expiresAt: device.refreshExpiresAt } : entry)
    .filter(entry => entry.expiresAt > now)
}

function validDeviceLabel(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 && !/\p{Cc}/u.test(value)
}

function validClientId(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s\p{White_Space}\p{Cc}]{8,128}$/u.test(value)
}

function normalizeDeviceName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function findExistingDeviceForPairing(
  devices: Iterable<StoredDevice>,
  input: Pick<DeviceInfo, 'clientId' | 'deviceName' | 'platform'>,
): StoredDevice | undefined {
  const name = normalizeDeviceName(input.deviceName)
  const platform = input.platform.toLowerCase()
  let legacy: StoredDevice | undefined
  for (const device of devices) {
    if (input.clientId && device.clientId === input.clientId) return device
    if (input.clientId && device.clientId) continue
    if (device.platform.toLowerCase() === platform && normalizeDeviceName(device.deviceName) === name
      && (!legacy || device.pairedAt > legacy.pairedAt)) {
      legacy = device
    }
  }
  return legacy
}

export class DeviceStore {
  private readonly now: () => number
  private readonly sessions = new Map<string, PairingSession>()
  private devices = new Map<string, StoredDevice>()
  private readonly access = new Map<string, { hash: string; expiresAt: number }>()

  constructor(private readonly options: DeviceStoreOptions) {
    this.now = options.now ?? Date.now
    const snapshot = options.persistence?.load() ?? []
    const seenClientIds = new Set<string>()
    for (const device of [...snapshot].sort((a, b) => b.pairedAt - a.pairedAt)) {
      const restored = structuredClone(device)
      if (!validClientId(restored.clientId)) delete restored.clientId
      if (restored.clientId) {
        if (seenClientIds.has(restored.clientId)) continue
        seenClientIds.add(restored.clientId)
      }
      if (this.devices.has(restored.deviceId)) continue
      const existing = findExistingDeviceForPairing(this.devices.values(), restored)
      if (existing) {
        // 최신 레거시 항목에는 일치하는 설치 ID 하나만 승계한다.
        // 같은 이름의 다른 설치가 이 레거시 항목에 함께 병합되는 것을 막는다.
        if (!existing.clientId && restored.clientId) existing.clientId = restored.clientId
        continue
      }
      // TASK-505: 기존 저장 파일에 trustTier가 없으면 안전 기본값 'standard'로 마이그레이션한다.
      restored.trustTier = normalizeDeviceTrustTier(restored.trustTier)
      restored.revokedRefreshHashes = activeRevokedHashes(restored, this.now())
      this.devices.set(device.deviceId, restored)
    }
    if (this.devices.size < snapshot.length) {
      options.persistence?.save(Array.from(this.devices.values(), device => structuredClone(device)))
    }
  }

  createPairingSession(options?: { defaultTrustTier?: DeviceTrustTier }): PairingSession {
    const now = this.now()
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(id)
    }
    if (this.sessions.size >= 5) throw new Error('활성 페어링 세션 한도 초과')
    const session = {
      pairSessionId: randomUUID(),
      pairCode: String(randomInt(1_000_000)).padStart(6, '0'),
      pairSecret: newSecret(),
      expiresAt: now + PAIR_MS,
      // DEC-610: 신규 기기 기본 등급은 'trusted'(OTP 없이 고위험 승인). 저장 파일 마이그레이션 기본값('standard')과 구분한다.
      defaultTrustTier: options?.defaultTrustTier === undefined
        ? 'trusted'
        : normalizeDeviceTrustTier(options.defaultTrustTier),
    }
    this.sessions.set(session.pairSessionId, session)
    return { ...session }
  }

  getPairingSecret(pairSessionId: string): string | undefined {
    const session = this.sessions.get(pairSessionId)
    return session && session.expiresAt > this.now() ? session.pairSecret : undefined
  }

  discardPairingSession(pairSessionId: string): void {
    this.sessions.delete(pairSessionId)
  }

  async exchangePairing(input: PairingExchange): Promise<
    ({ ok: true; deviceId: string; deviceSecret: string; replacedExisting: boolean; replacedDeviceId?: string } & Tokens)
    | { ok: false }
  > {
    const { pairSessionId, pairCode, totpCode, deviceName, platform } = input
    if (!validDeviceLabel(deviceName) || !validDeviceLabel(platform)) return { ok: false }
    const session = this.sessions.get(pairSessionId)
    if (!session || session.expiresAt <= this.now() || pairCode.length !== 6 || !/^\d{6}$/.test(pairCode)
      || !timingSafeEqual(Buffer.from(session.pairCode), Buffer.from(pairCode))) return { ok: false }
    if (this.options.requirePairingTotp === true) {
      const code = totpCode ?? ''
      if (code.length !== 6 || !/^\d{6}$/.test(code) || !await this.options.verifyTotp(code)) return { ok: false }
    }

    const now = this.now()
    if (this.sessions.get(pairSessionId) !== session || session.expiresAt <= now) return { ok: false }
    this.sessions.delete(pairSessionId)
    const deviceId = randomUUID()
    const deviceSecret = newSecret()
    const clientId = validClientId(input.clientId) ? input.clientId : undefined
    const existing = findExistingDeviceForPairing(this.devices.values(), { clientId, deviceName, platform })
    const retainedClientId = clientId ?? existing?.clientId
    const previousTier = existing?.trustTier
    const tokens = this.issueTokens({
      deviceId, deviceName, platform, deviceSecret, pairedAt: now,
      ...(retainedClientId !== undefined ? { clientId: retainedClientId } : {}),
      trustTier: previousTier === 'readonly' || previousTier === 'standard' ? previousTier : session.defaultTrustTier,
      refreshTokenHash: '', refreshExpiresAt: 0, revokedRefreshHashes: [],
    }, now, existing?.deviceId)
    return {
      ok: true, deviceId, deviceSecret, ...tokens, replacedExisting: existing !== undefined,
      ...(existing ? { replacedDeviceId: existing.deviceId } : {}),
    }
  }

  refreshAccessToken(deviceId: string, refreshToken: string): ({ ok: true } & Tokens) | TokenFailure {
    const device = this.devices.get(deviceId)
    if (!device || !/^[a-f0-9]{64}$/.test(refreshToken)) return { ok: false }
    const candidate = hash(refreshToken)
    const now = this.now()
    const revoked = activeRevokedHashes(device, now)
    if (revoked.some(entry => entry.hash === candidate)) {
      this.revokeDevice(deviceId)
      return { ok: false, compromised: true }
    }
    if (device.refreshExpiresAt <= now) return { ok: false }
    const matchesCurrent = timingSafeEqual(Buffer.from(device.refreshTokenHash), Buffer.from(candidate))
    const previousHash = device.previousRefreshTokenHash
    const previousExpiresAt = device.previousRefreshExpiresAt ?? device.refreshExpiresAt
    const overlapUntil = Math.min(
      previousExpiresAt,
      device.previousRefreshOverlapUntil ?? device.refreshExpiresAt - REFRESH_MS + REFRESH_OVERLAP_MS,
    )
    if (!matchesCurrent && (
      !previousHash || overlapUntil <= now
      || !timingSafeEqual(Buffer.from(previousHash), Buffer.from(candidate))
    )) return { ok: false }

    // 어느 쪽으로 회전하든 쓰이지 않은 반대쪽 토큰은 즉시 폐기한다. 이후 제출되면 탈취로 본다.
    if (!matchesCurrent) {
      revoked.push({ hash: device.refreshTokenHash, expiresAt: device.refreshExpiresAt })
    } else if (previousHash && previousExpiresAt > now) {
      revoked.push({ hash: previousHash, expiresAt: previousExpiresAt })
    }
    return {
      ok: true,
      ...this.issueTokens({
        ...device,
        ...(matchesCurrent ? {
          previousRefreshTokenHash: device.refreshTokenHash,
          previousRefreshExpiresAt: device.refreshExpiresAt,
          previousRefreshOverlapUntil: now + REFRESH_OVERLAP_MS,
        } : { previousRefreshOverlapUntil: overlapUntil }),
        revokedRefreshHashes: revoked.slice(-MAX_REVOKED_REFRESH_HASHES),
      }, now),
    }
  }

  verifyAccessToken(deviceId: string, accessToken: string): boolean {
    const session = this.access.get(deviceId)
    return !!session && session.expiresAt > this.now() && /^[a-f0-9]{64}$/.test(accessToken)
      && timingSafeEqual(Buffer.from(session.hash), Buffer.from(hash(accessToken)))
  }

  getDeviceSecret(deviceId: string): string | undefined {
    return this.devices.get(deviceId)?.deviceSecret
  }

  getDeviceTrustTier(deviceId: string): DeviceTrustTier | undefined {
    const device = this.devices.get(deviceId)
    return device ? normalizeDeviceTrustTier(device.trustTier) : undefined
  }

  /**
   * TASK-505 REQ-1: 기기 신뢰 등급을 변경하고 스냅샷을 원자적으로 저장한다.
   * 기기가 없으면 `undefined`, 변경 성공 시 갱신된 기기 요약을 반환한다.
   */
  setDeviceTrustTier(deviceId: string, trustTier: DeviceTrustTier): DeviceInfo | undefined {
    const current = this.devices.get(deviceId)
    if (!current) return undefined
    const updated: StoredDevice = { ...current, trustTier: normalizeDeviceTrustTier(trustTier) }
    if (this.options.persistence) {
      const snapshot = new Map(this.devices)
      snapshot.set(deviceId, updated)
      this.options.persistence.save(Array.from(snapshot.values(), device => structuredClone(device)))
    }
    this.devices.set(deviceId, updated)
    const { deviceId: id, deviceName, platform, pairedAt, trustTier: tier, clientId } = updated
    return { deviceId: id, deviceName, platform, pairedAt, trustTier: tier, ...(clientId ? { clientId } : {}) }
  }

  revokeDevice(deviceId: string): void {
    this.access.delete(deviceId)
    this.devices.delete(deviceId)
    this.options.persistence?.save(Array.from(this.devices.values(), device => structuredClone(device)))
  }

  listDevices(): DeviceInfo[] {
    return Array.from(this.devices.values(), ({ deviceId, deviceName, platform, pairedAt, trustTier, clientId }) =>
      ({ deviceId, deviceName, platform, pairedAt, trustTier: normalizeDeviceTrustTier(trustTier), ...(clientId ? { clientId } : {}) }))
  }

  private issueTokens(device: StoredDevice, now: number, replacedDeviceId?: string): Tokens {
    const accessToken = newSecret()
    const refreshToken = newSecret()
    const accessExpiresAt = now + ACCESS_MS
    const refreshExpiresAt = now + REFRESH_MS
    const updated = { ...device, refreshTokenHash: hash(refreshToken), refreshExpiresAt }
    if (this.options.persistence || replacedDeviceId !== undefined) {
      const snapshot = new Map(Array.from(this.devices, ([id, entry]) =>
        id === replacedDeviceId ? [updated.deviceId, updated] as const : [id, entry] as const))
      snapshot.set(updated.deviceId, updated)
      this.options.persistence?.save(Array.from(snapshot.values(), entry => structuredClone(entry)))
      this.devices = snapshot
    } else {
      this.devices.set(updated.deviceId, updated)
    }
    if (replacedDeviceId !== undefined) {
      this.access.delete(replacedDeviceId)
    }
    this.access.set(updated.deviceId, { hash: hash(accessToken), expiresAt: accessExpiresAt })
    return { accessToken, accessExpiresAt, refreshToken, refreshExpiresAt }
  }
}
