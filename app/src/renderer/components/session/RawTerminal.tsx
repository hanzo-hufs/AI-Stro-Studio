/**
 * 원본 PTY 터미널 뷰: @xterm/xterm 6 + FitAddon + Unicode11Addon (+ WebGL 렌더러, 실패 시 기본 렌더러).
 * - session:output 청크를 쓰고, 쓰기 완료 콜백에서 session:ack(seq)로 흐름 제어 응답.
 * - 터미널 키 입력은 사용자 입력이므로 session:input(source 'user')로 보낸다.
 * - xterm이 출력 속 질의(CPR·DA·DSR)에 자동으로 내는 응답만 source 'terminal-reply'로 분리한다(DEC-33 ②).
 * - 크기 변화는 FitAddon 계산 후 session:resize.
 * 색은 CSS 변수(--bg-terminal 등)에서 읽는다(HEX 직접 사용 금지).
 */

import { useEffect, useRef } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import type { AiStroIpcBridge } from '../../../../contracts/ipc-channels';

// 메인 src/main/ipc/terminal-reply.ts와 같은 엄격 패턴(메인이 다시 검증한다). DA1 · DA2 · CPR · DECXCPR · DSR 상태.
const REPLY = String.raw`\x1b\[(?:\?\d{1,4}(?:;\d{1,4}){0,15}c|>\d{1,4}(?:;\d{1,6}){0,4}c|\d{1,5};\d{1,5}R|\?\d{1,5};\d{1,5}(?:;\d{1,3})?R|0n)`;
const STRICT_REPLY = new RegExp(`^(?:${REPLY})+$`);
const MAX_REPLY_CHARS = 64;
/** 응답을 부르는 질의: DA1 `ESC[c`/`ESC[0c`, DA2 `ESC[>c`/`ESC[>0c`, DSR `ESC[5n`, CPR `ESC[6n`, DECXCPR `ESC[?6n`. */
const QUERY = /\x1b\[(?:>?0?c|\??[56]n)/g;
const QUERY_CARRY = 5;
const MAX_PENDING_QUERIES = 16;

/**
 * 출력에서 본 질의 수만큼만 엄격 패턴 입력을 단말 자동 응답으로 분류한다.
 * 질의 없이 온 CPR 모양 입력(Shift+F3 = `ESC[1;2R` 등)은 사용자 키로 남는다.
 */
export class TerminalReplyClassifier {
  private pending = 0;
  private carry = '';

  noteOutput(text: string): void {
    const joined = this.carry + text;
    for (const match of joined.matchAll(QUERY)) {
      // 이전 청크 꼬리(carry) 안에서 이미 센 질의는 다시 세지 않는다.
      if (match.index + match[0].length > this.carry.length) this.pending = Math.min(this.pending + 1, MAX_PENDING_QUERIES);
    }
    this.carry = joined.slice(-QUERY_CARRY);
  }

  classify(data: string): 'user' | 'terminal-reply' {
    if (this.pending === 0 || data.length > MAX_REPLY_CHARS || !STRICT_REPLY.test(data)) return 'user';
    const replies = data.split('\x1b[').length - 1;
    this.pending = Math.max(0, this.pending - replies);
    return 'terminal-reply';
  }
}

interface Props {
  readonly sessionId: string | null;
  readonly ipc: AiStroIpcBridge | null;
  readonly visible: boolean;
  readonly theme: string;
  /** ipc가 없을 때(데모) 처음 한 번 쓸 내용 */
  readonly demoText?: string;
}

function themeFrom(el: HTMLElement): ITheme {
  const css = getComputedStyle(el);
  const v = (name: string) => css.getPropertyValue(name).trim() || undefined;
  return {
    background: v('--bg-terminal'),
    foreground: v('--text-primary'),
    cursor: v('--accent'),
    cursorAccent: v('--bg-terminal'),
    selectionBackground: v('--accent-soft'),
    red: v('--st-err'),
    green: v('--st-done'),
    yellow: v('--st-warn'),
    blue: v('--st-run'),
    brightBlack: v('--text-muted'),
  };
}

const REFIT_DEBOUNCE_MS = 60;

export function RawTerminal({ sessionId, ipc, visible, theme, demoText }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const webglTried = useRef(false);

  // 터미널 생성 · IPC 배선(세션 단위)
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily: getComputedStyle(host).getPropertyValue('--font-mono').trim() || 'monospace',
      fontSize: 13,
      scrollback: 5000,
      theme: themeFrom(host),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;
    webglTried.current = false;

    const disposers: (() => void)[] = [];
    if (ipc && sessionId) {
      const replies = new TerminalReplyClassifier();
      const decoder = new TextDecoder('utf-8');
      disposers.push(
        ipc.on('session:output', ({ sessionId: sid, chunk, seq }) => {
          if (sid !== sessionId) return;
          // xterm이 질의에 응답하기 전에(쓰기 파싱 중) 질의 수를 먼저 기록한다.
          replies.noteOutput(decoder.decode(chunk, { stream: true }));
          term.write(chunk, () => ipc.send('session:ack', { sessionId, seq }));
        }),
      );
      const sub = term.onData((data) => ipc.send('session:input', { sessionId, data, source: replies.classify(data) }));
      const rs = term.onResize(({ cols, rows }) => ipc.send('session:resize', { sessionId, cols, rows }));
      disposers.push(() => sub.dispose(), () => rs.dispose());
    } else if (demoText) {
      term.write(demoText);
    }

    return () => {
      disposers.forEach((d) => d());
      termRef.current = null;
      fitRef.current = null;
      term.dispose();
    };
  }, [ipc, sessionId, demoText]);

  // 테마 전환
  useEffect(() => {
    const host = hostRef.current;
    if (host && termRef.current) termRef.current.options.theme = themeFrom(host);
  }, [theme]);

  // 보일 때 맞춤 · WebGL 시도 · 크기 감시
  useEffect(() => {
    const host = hostRef.current;
    const term = termRef.current;
    if (!visible || !host || !term) return;
    if (!webglTried.current) {
      webglTried.current = true;
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        term.loadAddon(webgl);
      } catch {
        // WebGL 불가 환경 → 기본 렌더러 유지
      }
    }
    const refit = () => {
      try {
        fitRef.current?.fit();
      } catch {
        // 크기 0(숨김) 등 → 다음 변화 때 재시도
      }
    };
    refit();
    term.focus();
    // TASK-731(GM06): 창 크기를 끄는 동안 fit()이 연속 실행되지 않게, 멈춘 뒤 60ms가 지난 다음 프레임에 한 번만 맞춘다.
    let timer: number | null = null;
    let frame: number | null = null;
    const cancelRefit = () => {
      if (timer !== null) window.clearTimeout(timer);
      if (frame !== null) window.cancelAnimationFrame(frame);
      timer = null;
      frame = null;
    };
    const ro = new ResizeObserver(() => {
      cancelRefit();
      timer = window.setTimeout(() => {
        timer = null;
        frame = window.requestAnimationFrame(() => {
          frame = null;
          refit();
        });
      }, REFIT_DEBOUNCE_MS);
    });
    ro.observe(host);
    return () => {
      ro.disconnect();
      cancelRefit();
    };
    // 터미널이 다시 만들어지는 모든 경우(ipc·sessionId·demoText 변경)에 맞춤·WebGL·크기 감시를 다시 건다.
  }, [visible, ipc, sessionId, demoText]);

  return <div ref={hostRef} className={`raw-term${visible ? '' : ' hidden'}`} aria-label="원본 터미널" />;
}
