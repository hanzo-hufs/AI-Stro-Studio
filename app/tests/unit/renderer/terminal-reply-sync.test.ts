import { beforeAll, describe, expect, it, vi } from 'vitest';

// RawTerminal.tsx는 xterm(DOM 필요)을 불러오므로 node 환경 테스트에서는 가짜로 바꿔 끼운다.
vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: class {} }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

type Classifier = { noteOutput(text: string): void; classify(data: string): 'user' | 'terminal-reply' };
type PreviewEntryLike = { source: { type: 'file'; path: string } | { type: 'localhost'; url: string }; sourceTaskId: string | null; detectedAt: string };

let TerminalReplyClassifier: new () => Classifier;
let createListSync: <T>(apply: (value: T) => void) => { pushed(value: T): void; listed(value: T): void };
let mergePreviews: (newer: readonly PreviewEntryLike[], older: readonly PreviewEntryLike[]) => PreviewEntryLike[];

// 렌더러 모듈은 DOM 타입·JSX를 쓰므로 도구 tsconfig 타입 검사 대상에 넣지 않고 런타임에만 불러온다.
const RAW_TERMINAL = '../../../src/renderer/components/session/RawTerminal';
const USE_STUDIO = '../../../src/renderer/data/useStudio';

beforeAll(async () => {
  ({ TerminalReplyClassifier } = (await import(/* @vite-ignore */ RAW_TERMINAL)) as { TerminalReplyClassifier: typeof TerminalReplyClassifier });
  ({ createListSync, mergePreviews } = (await import(/* @vite-ignore */ USE_STUDIO)) as {
    createListSync: typeof createListSync;
    mergePreviews: typeof mergePreviews;
  });
});

describe('RawTerminal — xterm 자동 응답과 사용자 키 입력 분리(DEC-33 ②)', () => {
  it('질의(CPR·DA)를 출력에서 본 뒤의 엄격 응답만 terminal-reply다', () => {
    const c = new TerminalReplyClassifier();
    c.noteOutput('prompt> \x1b[6n');
    expect(c.classify('\x1b[12;40R')).toBe('terminal-reply');
    expect(c.classify('\x1b[12;40R')).toBe('user'); // 질의 1건 → 응답 1건만
    c.noteOutput('\x1b[c\x1b[>0c');
    expect(c.classify('\x1b[?1;2c\x1b[>0;276;0c')).toBe('terminal-reply');
  });

  it('질의 없이 온 CPR 모양 입력(예: Shift+F3 = ESC[1;2R)은 사용자 입력이다', () => {
    const c = new TerminalReplyClassifier();
    expect(c.classify('\x1b[1;2R')).toBe('user');
  });

  it('출력 청크 경계에서 잘린 질의도 한 번만 센다', () => {
    const c = new TerminalReplyClassifier();
    c.noteOutput('abc\x1b[');
    c.noteOutput('6n');
    c.noteOutput('more text');
    expect(c.classify('\x1b[3;1R')).toBe('terminal-reply');
    expect(c.classify('\x1b[3;1R')).toBe('user');
  });

  it('질의가 대기 중이어도 일반 키·섞인 문자열은 사용자 입력으로 보내고 대기 수는 유지한다', () => {
    const c = new TerminalReplyClassifier();
    c.noteOutput('\x1b[6n');
    expect(c.classify('ls\r')).toBe('user');
    expect(c.classify('\x1b[3;1Rrm -rf .\r')).toBe('user');
    expect(c.classify('\x1b[A')).toBe('user');
    expect(c.classify('\x1b[3;1R')).toBe('terminal-reply');
  });

  it('대기 질의 수에는 상한이 있다', () => {
    const c = new TerminalReplyClassifier();
    c.noteOutput('\x1b[6n'.repeat(100));
    let replies = 0;
    for (let i = 0; i < 100; i += 1) if (c.classify('\x1b[1;1R') === 'terminal-reply') replies += 1;
    expect(replies).toBeLessThanOrEqual(16);
    expect(replies).toBeGreaterThan(0);
  });
});

describe('useStudio — 초기 목록 조회와 푸시 경쟁(TASK-018 React 리뷰 L13)', () => {
  it('queue:changed 푸시가 먼저 오면 늦게 도착한 queue:list 응답(오래된 값)은 버린다', () => {
    const applied: string[][] = [];
    const sync = createListSync<string[]>((v) => applied.push(v));
    sync.pushed(['TASK-002']);
    sync.listed(['TASK-001', 'TASK-002']);
    expect(applied).toEqual([['TASK-002']]);
  });

  it('푸시가 없으면 목록 응답을 그대로 반영한다', () => {
    const applied: string[][] = [];
    const sync = createListSync<string[]>((v) => applied.push(v));
    sync.listed(['TASK-001']);
    sync.pushed(['TASK-001', 'TASK-003']);
    expect(applied).toEqual([['TASK-001'], ['TASK-001', 'TASK-003']]);
  });

  it('산출물은 새 감지를 앞에 두고 경로 기준으로 합친다(크기·시각이 달라도 같은 경로는 하나)', () => {
    const pushed: PreviewEntryLike[] = [{ source: { type: 'file', path: 'out/a.png' }, sourceTaskId: 'TASK-003', detectedAt: 't3' }];
    const listed: PreviewEntryLike[] = [
      { source: { type: 'file', path: 'out/a.png' }, sourceTaskId: 'TASK-001', detectedAt: 't1' },
      { source: { type: 'localhost', url: 'http://localhost:5173/' }, sourceTaskId: null, detectedAt: 't2' },
    ];
    expect(mergePreviews(pushed, listed).map((p) => p.detectedAt)).toEqual(['t3', 't2']);
    expect(mergePreviews([], listed)).toHaveLength(2);
  });
});
