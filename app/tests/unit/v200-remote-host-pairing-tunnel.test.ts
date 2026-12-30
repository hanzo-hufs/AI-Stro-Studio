import { createServer } from 'node:http'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { createCipheriv, randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeviceStore, type StoredDevice } from '../../src/main/remote-host/device-store'
import { CloudflareTunnelManager, type TunnelProcess } from '../../src/main/remote-host/tunnel-manager'
import { GistDirectory, GIST_FILENAME } from '../../src/main/remote-host/gist-directory'

afterEach(() => vi.useRealTimers())

function pairingFixture() {
  let now = 0
  let snapshot: StoredDevice[] = []
  const options = {
    now: () => now,
    verifyTotp: (code: string) => code === '123456',
    requirePairingTotp: true,
    persistence: {
      load: () => structuredClone(snapshot),
      save: (devices: StoredDevice[]) => { snapshot = structuredClone(devices) },
    },
  }
  const store = new DeviceStore(options)
  const session = store.createPairingSession()
  const exchange = { ...session, totpCode: '123456', deviceName: '테스트', platform: 'android' }
  return { store, exchange, options, advance: (ms: number) => { now += ms } }
}

describe('기기 저장소', () => {
  it('코드와 TOTP를 모두 검증하고 동시 교환에서도 세션을 한 번만 소각한다', async () => {
    const { store, exchange } = pairingFixture()
    await expect(store.exchangePairing({ ...exchange, pairCode: '' })).resolves.toEqual({ ok: false })
    await expect(store.exchangePairing({ ...exchange, pairCode: exchange.pairCode + '\n' })).resolves.toEqual({ ok: false })
    await expect(store.exchangePairing({ ...exchange, totpCode: '000000' })).resolves.toEqual({ ok: false })
    await expect(store.exchangePairing({ ...exchange, deviceName: 'a'.repeat(65) })).resolves.toEqual({ ok: false })
    await expect(store.exchangePairing({ ...exchange, platform: 'mobile\n' })).resolves.toEqual({ ok: false })
    const results = await Promise.all([store.exchangePairing(exchange), store.exchangePairing(exchange)])
    expect(results.filter(result => result.ok)).toHaveLength(1)
    expect(store.listDevices()).toHaveLength(1)
    expect(store.listDevices()[0]).not.toHaveProperty('deviceSecret')
    await expect(store.exchangePairing(exchange)).resolves.toEqual({ ok: false })
  })

  it('활성 세션 5개를 제한하고 2분 경계에서 만료시킨다', async () => {
    const { store, exchange, advance } = pairingFixture()
    for (let index = 0; index < 4; index++) store.createPairingSession()
    expect(() => store.createPairingSession()).toThrow()
    advance(120_000)
    await expect(store.exchangePairing(exchange)).resolves.toEqual({ ok: false })
    expect(store.createPairingSession().pairCode).toMatch(/^\d{6}$/)
  })

  it('갱신 이력을 복원하고 이전 토큰 제출 시 기기 전체를 폐기한다', async () => {
    const { store, exchange, options } = pairingFixture()
    const issued = await store.exchangePairing(exchange)
    if (!issued.ok) throw new Error('페어링 실패')
    const refreshed = store.refreshAccessToken(issued.deviceId, issued.refreshToken)
    if (!refreshed.ok) throw new Error('갱신 실패')
    expect(store.verifyAccessToken(issued.deviceId, issued.accessToken)).toBe(false)
    expect(store.verifyAccessToken(issued.deviceId, refreshed.accessToken)).toBe(true)
    expect(JSON.stringify(options.persistence.load())).not.toContain(refreshed.refreshToken)
    const restored = new DeviceStore(options)
    expect(restored.getDeviceSecret(issued.deviceId)).toBe(issued.deviceSecret)
    expect(restored.verifyAccessToken(issued.deviceId, refreshed.accessToken)).toBe(false)
    const next = restored.refreshAccessToken(issued.deviceId, refreshed.refreshToken)
    if (!next.ok) throw new Error('복원 후 갱신 실패')
    expect(restored.refreshAccessToken(issued.deviceId, issued.refreshToken)).toEqual({ ok: false, compromised: true })
    expect(restored.verifyAccessToken(issued.deviceId, next.accessToken)).toBe(false)
    expect(restored.getDeviceSecret(issued.deviceId)).toBeUndefined()
    expect(new DeviceStore(options).listDevices()).toEqual([])
  })

  it('caps the refresh history and prunes expired entries', async () => {
    const { store, exchange, options, advance } = pairingFixture()
    const issued = await store.exchangePairing(exchange)
    if (!issued.ok) throw new Error('Expected pairing to succeed')
    let token = issued.refreshToken
    for (let i = 0; i < 129; i += 1) {
      advance(1)
      const rotated = store.refreshAccessToken(issued.deviceId, token)
      if (!rotated.ok) throw new Error('Expected token rotation to succeed')
      token = rotated.refreshToken
    }
    expect(options.persistence.load()[0]?.revokedRefreshHashes).toHaveLength(128)
    advance(30 * 86_400_000 - 10)
    expect(store.refreshAccessToken(issued.deviceId, token).ok).toBe(true)
    expect(options.persistence.load()[0]?.revokedRefreshHashes).toHaveLength(9)
  })

  it('60분과 30일 경계의 토큰을 거부하고 수동 폐기를 저장한다', async () => {
    const { store, exchange, options, advance } = pairingFixture()
    const issued = await store.exchangePairing(exchange)
    if (!issued.ok) throw new Error('페어링 실패')
    advance(3_600_000)
    expect(store.verifyAccessToken(issued.deviceId, issued.accessToken)).toBe(false)
    advance(30 * 86_400_000 - 3_600_000)
    expect(store.refreshAccessToken(issued.deviceId, issued.refreshToken)).toEqual({ ok: false })
    store.revokeDevice(issued.deviceId)
    expect(new DeviceStore(options).listDevices()).toEqual([])
  })
})

class MockChild extends EventEmitter implements TunnelProcess {
  stdout = new PassThrough()
  stderr = new PassThrough()
  kill = vi.fn(() => { this.emit('close', 0); return true })
}

describe('Cloudflare 터널', () => {
  it('분할 출력에서 첫 URL을 읽고 3·6·15초 백오프와 stop을 적용한다', () => {
    vi.useFakeTimers()
    const children: MockChild[] = []
    const spawnProcess = vi.fn(() => {
      const child = new MockChild()
      children.push(child)
      return child
    })
    const onUrlChanged = vi.fn()
    const manager = new CloudflareTunnelManager({ cloudflaredPath: 'cloudflared', onUrlChanged, spawnProcess })
    manager.start({ mode: 'quick', localPort: 48712 })
    expect(spawnProcess).toHaveBeenCalledWith('cloudflared', ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:48712'], expect.objectContaining({ shell: false }))
    children[0]!.stderr.write('https://first.trycloud')
    children[0]!.stderr.write('flare.com |')
    children[0]!.stdout.write('https://ignored.trycloudflare.com\n')
    expect(onUrlChanged.mock.calls).toEqual([['https://first.trycloudflare.com']])
    for (const [index, delay] of [3000, 6000, 15000].entries()) {
      children[index]!.emit('close', 1)
      vi.advanceTimersByTime(delay - 1)
      expect(children).toHaveLength(index + 1)
      vi.advanceTimersByTime(1)
      expect(children).toHaveLength(index + 2)
    }
    children[3]!.stdout.write('https://new.trycloudflare.com\n')
    expect(onUrlChanged).toHaveBeenLastCalledWith('https://new.trycloudflare.com')
    manager.stop()
    expect(children[3]!.kill).toHaveBeenCalledWith('SIGKILL')
    vi.advanceTimersByTime(60_000)
    expect(children).toHaveLength(4)
  })

  it('URL 타임아웃으로 프로세스를 정리하고 대기 중 stop으로 재시도를 취소한다', () => {
    vi.useFakeTimers()
    const child = new MockChild()
    const spawnProcess = vi.fn(() => child)
    const manager = new CloudflareTunnelManager({ cloudflaredPath: 'cloudflared', onUrlChanged: vi.fn(), spawnProcess })
    manager.start({ mode: 'quick', localPort: 1 })
    vi.advanceTimersByTime(15_000)
    expect(child.kill).toHaveBeenCalled()
    manager.stop()
    vi.advanceTimersByTime(30_000)
    expect(spawnProcess).toHaveBeenCalledTimes(1)
  })

  it('passes the Named token only in the child environment', () => {
    const child = new MockChild()
    const token = 'mock-named-token'
    const parentToken = process.env.TUNNEL_TOKEN
    const manager = new CloudflareTunnelManager({
      cloudflaredPath: 'cloudflared', onUrlChanged: vi.fn(),
      spawnProcess: (_path, args, options) => {
        expect(options.shell).toBe(false)
        expect(args).toEqual(['tunnel', '--no-autoupdate', 'run'])
        expect(options.env?.TUNNEL_TOKEN).toBe(token)
        expect(options.env?.TUNNEL_TOKEN_FILE).toBeUndefined()
        return child
      },
    })
    try {
      manager.start({ mode: 'named', token })
      expect(process.env.TUNNEL_TOKEN).toBe(parentToken)
    } finally {
      manager.stop()
    }
  })
})

it('루프백에서 Secret Gist 생성·원자적 PATCH·조회·OAuth Device Flow를 검증한다', async () => {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', randomBytes(32), iv)
  const ciphertext = Buffer.concat([cipher.update('{"quickTunnelUrl":"https://abc.trycloudflare.com"}'), cipher.final()])
  const envelope = {
    v: 1 as const, alg: 'AES-256-GCM' as const, hostId: '0123456789abcdef',
    updatedAt: '2026-12-21T04:30:00Z', iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64'),
  }
  const requests: { method?: string; url?: string; body: string; authorization?: string }[] = []
  let polls = 0
  let files = {}
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    requests.push({ method: request.method, url: request.url, body, authorization: request.headers.authorization })
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/login/device/code') {
      response.end(JSON.stringify({ device_code: 'device', user_code: 'ABCD-EFGH', verification_uri: 'https://github.com/login/device', interval: 1, expires_in: 60 }))
    } else if (request.url === '/login/oauth/access_token') {
      response.end(JSON.stringify(++polls === 1 ? { error: 'authorization_pending' } : { access_token: 'oauth-token', scope: 'gist' }))
    } else if (request.url === '/gists/bad') {
      response.setHeader('Location', '/gists')
      response.writeHead(302).end('bearer-secret')
    } else if (request.url === '/gists/def') {
      response.end(JSON.stringify({ id: 'def', public: true }))
    } else {
      if (body) files = JSON.parse(body).files
      response.end(JSON.stringify({ id: 'abc', public: false, files }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('서버 시작 실패')
    const apiBaseUrl = 'http://127.0.0.1:' + address.port
    const client = new GistDirectory({ apiBaseUrl, oauthBaseUrl: apiBaseUrl, token: 'bearer-secret' })
    await expect(client.createSecretGist(envelope)).resolves.toBe('abc')
    const next = { ...envelope, updatedAt: '2026-12-21T04:31:00Z' }
    await client.updateSecretGist('abc', next)
    await expect(client.fetchSecretGist('abc')).resolves.toEqual(next)
    for (const plaintext of ['http://example.org', 'https://example.org', 'abc.trycloudflare.com', '192.168.0.24']) {
      await expect(client.updateSecretGist('abc', { ...envelope, hostId: plaintext })).rejects.toThrow()
    }
    expect(requests.map(request => request.method)).toEqual(['POST', 'GET', 'PATCH', 'GET'])
    expect(requests.every(request => request.authorization === 'Bearer bearer-secret')).toBe(true)
    expect(JSON.parse(requests[0]!.body)).toEqual({ public: false, files: { [GIST_FILENAME]: { content: JSON.stringify(envelope) } } })
    expect(JSON.parse(requests[2]!.body)).toEqual({ files: { [GIST_FILENAME]: { content: JSON.stringify(next) } } })
    await expect(client.updateSecretGist('def', next)).rejects.toThrow('Secret Gist')
    expect(requests.filter(request => request.url === '/gists/def').map(request => request.method)).toEqual(['GET'])
    await expect(client.fetchSecretGist('bad')).rejects.toThrow(/^GitHub 요청 실패$/)
    const flow = await client.startGithubDeviceFlow('client')
    await expect(client.pollGithubDeviceToken('client', flow)).resolves.toBe('oauth-token')
    expect(polls).toBe(2)
    const oauthRequests = requests.filter(request => request.url?.startsWith('/login/'))
    expect(new URLSearchParams(oauthRequests[0]!.body).get('scope')).toBe('gist')
    expect(oauthRequests.every(request => request.authorization === undefined)).toBe(true)
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
}, 10_000)

