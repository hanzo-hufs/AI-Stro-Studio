import { setTimeout as delay } from 'node:timers/promises'

export const GIST_FILENAME = 'aistro-endpoint.enc.json'
const API_ORIGIN = 'https://api.github.com'
const OAUTH_ORIGIN = 'https://github.com'
const PLAINTEXT_ENDPOINT = /https?:\/\/|trycloudflare\.com|\b(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254)\.(?:\d{1,3}\.)*\d{1,3}\b/i

export interface EndpointEnvelope {
  v: 1
  alg: 'AES-256-GCM'
  hostId: string
  updatedAt: string
  iv: string
  tag: string
  ciphertext: string
}

interface GithubDeviceFlow {
  deviceCode: string
  userCode: string
  verificationUri: string
  intervalSeconds: number
  expiresAt: number
}

interface GistDirectoryOptions {
  token?: string
  apiBaseUrl?: string
  oauthBaseUrl?: string
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('잘못된 GitHub JSON 형식')
  return value as Record<string, unknown>
}

function origin(value: string, official: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('잘못된 GitHub 서버 주소')
  }
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || (url.origin !== official && !(loopback && ['http:', 'https:'].includes(url.protocol)))) {
    throw new Error('허용되지 않은 GitHub 서버 주소')
  }
  return url.origin
}

function isBase64(value: unknown, length?: number): value is string {
  if (typeof value !== 'string' || value.length === 0) return false
  const bytes = Buffer.from(value, 'base64')
  return value === bytes.toString('base64') && (length === undefined || bytes.length === length)
}

function parseEnvelope(json: string): EndpointEnvelope {
  if (PLAINTEXT_ENDPOINT.test(json)) throw new Error('Gist 엔벨로프에 평문 주소가 포함되어 있습니다')
  const { v, alg, hostId, updatedAt, iv, tag, ciphertext, ...extra } = record(JSON.parse(json))
  if (v !== 1 || alg !== 'AES-256-GCM' || Object.keys(extra).length
    || typeof hostId !== 'string' || hostId.length !== 16 || !/^[a-f0-9]{16}$/i.test(hostId)
    || typeof updatedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(updatedAt)
    || !Number.isFinite(Date.parse(updatedAt))
    || !isBase64(iv, 12) || !isBase64(tag, 16) || !isBase64(ciphertext)) {
    throw new Error('잘못된 Gist 암호화 엔벨로프')
  }
  return { v, alg, hostId, updatedAt, iv, tag, ciphertext }
}

function gistPath(id: unknown): string {
  if (typeof id !== 'string' || !/^[a-f0-9]+$/i.test(id)) throw new Error('잘못된 Gist ID')
  return '/gists/' + encodeURIComponent(id)
}

export class GistDirectory {
  private readonly api: string
  private readonly oauth: string

  constructor(private readonly options: GistDirectoryOptions = {}) {
    this.api = origin(options.apiBaseUrl ?? API_ORIGIN, API_ORIGIN)
    this.oauth = origin(options.oauthBaseUrl ?? OAUTH_ORIGIN, OAUTH_ORIGIN)
  }

  async createSecretGist(envelope: EndpointEnvelope): Promise<string> {
    const content = JSON.stringify(parseEnvelope(JSON.stringify(envelope)))
    const response = await this.gistRequest('/gists', 'POST', {
      public: false, files: { [GIST_FILENAME]: { content } },
    })
    gistPath(response.id)
    if (response.public !== false) throw new Error('Secret Gist 여부를 확인할 수 없습니다')
    return response.id as string
  }

  async updateSecretGist(id: string, envelope: EndpointEnvelope): Promise<void> {
    const content = JSON.stringify(parseEnvelope(JSON.stringify(envelope)))
    const path = gistPath(id)
    const current = await this.gistRequest(path, 'GET')
    if (current.public !== false) throw new Error('Secret Gist 여부를 확인할 수 없습니다')
    await this.gistRequest(path, 'PATCH', { files: { [GIST_FILENAME]: { content } } })
  }

  async fetchSecretGist(id: string): Promise<EndpointEnvelope> {
    const response = await this.gistRequest(gistPath(id), 'GET')
    if (response.public !== false) throw new Error('Secret Gist 여부를 확인할 수 없습니다')
    const file = record(record(response.files)[GIST_FILENAME])
    if (file.truncated === true || typeof file.content !== 'string') throw new Error('Gist 엔벨로프를 읽을 수 없습니다')
    try {
      return parseEnvelope(file.content)
    } catch {
      throw new Error('잘못된 Gist 암호화 엔벨로프')
    }
  }

  async startGithubDeviceFlow(clientId: string, signal?: AbortSignal): Promise<GithubDeviceFlow> {
    const response = await this.oauthRequest('/login/device/code', { client_id: clientId, scope: 'gist' }, signal)
    const { device_code, user_code, verification_uri, interval, expires_in } = response
    if (typeof device_code !== 'string' || !device_code || typeof user_code !== 'string' || !user_code
      || verification_uri !== 'https://github.com/login/device'
      || typeof interval !== 'number' || !Number.isSafeInteger(interval) || interval < 1
      || typeof expires_in !== 'number' || !Number.isSafeInteger(expires_in) || expires_in < 1) {
      throw new Error('잘못된 GitHub Device Flow 응답')
    }
    return {
      deviceCode: device_code, userCode: user_code, verificationUri: verification_uri,
      intervalSeconds: interval, expiresAt: Date.now() + expires_in * 1000,
    }
  }

  async pollGithubDeviceToken(clientId: string, flow: GithubDeviceFlow, signal?: AbortSignal): Promise<string> {
    let interval = flow.intervalSeconds
    while (Date.now() < flow.expiresAt) {
      await delay(Math.min(interval * 1000, flow.expiresAt - Date.now()), undefined, { signal })
      const remaining = flow.expiresAt - Date.now()
      if (remaining <= 0) break
      const deadline = AbortSignal.timeout(Math.min(remaining, 15_000))
      const response = await this.oauthRequest('/login/oauth/access_token', {
        client_id: clientId, device_code: flow.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }, signal ? AbortSignal.any([signal, deadline]) : deadline)
      if (response.error === 'authorization_pending') continue
      if (response.error === 'slow_down') {
        interval += 5
        if (typeof response.interval === 'number' && Number.isSafeInteger(response.interval)) {
          interval = Math.max(interval, response.interval)
        }
        continue
      }
      if (response.error === 'expired_token') break
      if (response.error === 'access_denied') throw new Error('GitHub 기기 인증 승인 거부')
      if (!response.error && typeof response.access_token === 'string' && response.access_token
        && typeof response.scope === 'string' && response.scope.split(/[ ,]+/).includes('gist')) {
        return response.access_token
      }
      throw new Error('GitHub 기기 인증 실패 또는 gist 권한 누락')
    }
    throw new Error('GitHub 기기 인증 만료')
  }

  private gistRequest(path: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json' }
    if (this.options.token) headers.Authorization = 'Bearer ' + this.options.token
    if (body) headers['Content-Type'] = 'application/json'
    return this.request(this.api + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  }

  private oauthRequest(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.request(this.oauth + path, {
      method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams(params), signal,
    })
  }

  private async request(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    try {
      const response = await fetch(url, {
        ...init, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(15_000),
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('GitHub HTTP 오류')
      }
      return record(await response.json())
    } catch {
      // Keep response bodies, request headers and nested fetch errors out of logs.
      throw new Error('GitHub 요청 실패')
    }
  }
}
