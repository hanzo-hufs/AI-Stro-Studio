import { spawn, type SpawnOptions } from 'node:child_process'
import type { EventEmitter } from 'node:events'
import type { Readable } from 'node:stream'

const RESTART_DELAYS = [3000, 6000, 15_000]
const QUICK_URL = /https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com(?=$|[\s|"'<>),;\]])/i

type TunnelConfig = { mode: 'quick'; localPort: number } | { mode: 'named'; token: string }

export interface TunnelProcess extends EventEmitter {
  stdout: Readable | null
  stderr: Readable | null
  kill(signal: NodeJS.Signals): boolean
}

export interface CloudflareTunnelOptions {
  cloudflaredPath: string
  spawnProcess?: (path: string, args: string[], options: SpawnOptions) => TunnelProcess
  onUrlChanged: (url: string) => void
  onError?: (error: Error) => void
  urlTimeoutMs?: number
}

export class CloudflareTunnelManager {
  private config?: TunnelConfig
  private child?: TunnelProcess
  private restartTimer?: ReturnType<typeof setTimeout>
  private urlTimer?: ReturnType<typeof setTimeout>
  private retry = 0

  constructor(private readonly options: CloudflareTunnelOptions) {}

  start(config: TunnelConfig): void {
    if (this.config || this.child) throw new Error('터널이 실행 중이거나 종료 중입니다')
    if (config.mode === 'quick' && (!Number.isInteger(config.localPort) || config.localPort < 1 || config.localPort > 65535)) {
      throw new Error('유효하지 않은 로컬 포트')
    }
    if (config.mode === 'named' && !config.token.trim()) throw new Error('Named 터널 토큰 누락')
    this.config = { ...config }
    this.retry = 0
    this.launch()
  }

  stop(): void {
    this.config = undefined
    clearTimeout(this.restartTimer)
    clearTimeout(this.urlTimer)
    this.terminateChild()
  }

  private terminateChild(): void {
    if (this.child && !this.child.kill('SIGKILL') && this.child) {
      this.options.onError?.(new Error('터널 프로세스 종료 신호 전송 실패'))
    }
  }

  private scheduleRestart(): void {
    if (!this.config) return
    const delay = RESTART_DELAYS[Math.min(this.retry++, RESTART_DELAYS.length - 1)]
    this.restartTimer = setTimeout(() => this.launch(), delay)
  }

  private launch(): void {
    const config = this.config
    if (!config) return
    let child: TunnelProcess
    try {
      const args = ['tunnel', '--no-autoupdate']
      if (config.mode === 'quick') {
        args.push('--url', 'http://127.0.0.1:' + config.localPort)
      } else {
        args.push('run')
      }
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^TUNNEL_TOKEN(?:_FILE)?$/i.test(name)))
      if (config.mode === 'named') env.TUNNEL_TOKEN = config.token
      child = (this.options.spawnProcess ?? spawn)(this.options.cloudflaredPath, args, {
        shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env,
      })
    } catch {
      this.scheduleRestart()
      this.options.onError?.(new Error('터널 프로세스 시작 실패'))
      return
    }

    this.child = child
    let acceptingUrl = config.mode === 'quick'
    child.on('error', () => this.options.onError?.(new Error('터널 프로세스 오류')))
    child.once('close', () => {
      clearTimeout(this.urlTimer)
      this.child = undefined
      this.scheduleRestart()
    })

    if (config.mode === 'quick') {
      this.urlTimer = setTimeout(() => {
        acceptingUrl = false
        this.terminateChild()
        this.options.onError?.(new Error('Quick 터널 URL 대기 시간 초과'))
      }, this.options.urlTimeoutMs ?? 15_000)
    }

    for (const stream of [child.stdout, child.stderr]) {
      let tail = ''
      stream?.on('data', (chunk: Buffer | string) => {
        if (!acceptingUrl || !this.config || this.child !== child) return
        const output = tail + chunk.toString()
        const url = QUICK_URL.exec(output)?.[0]
        if (!url) {
          tail = output.slice(-128)
          return
        }
        acceptingUrl = false
        clearTimeout(this.urlTimer)
        this.options.onUrlChanged(url)
      })
    }
  }
}
