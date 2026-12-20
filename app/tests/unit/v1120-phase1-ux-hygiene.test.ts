import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { formatDisplayVersion } from '../../src/shared/version';
import { clearComposerDraft, Composer, loadComposerDraft, saveComposerDraft } from '../../src/renderer/components/session/Composer';
import { NativeChatView, splitDeepResearchMessage } from '../../src/renderer/components/session/NativeChatView';
import { emptyChatView } from '../../src/renderer/logic/chat-stream';

const readApp = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const protocol = '[딥리서치 자료조사 프로토콜 활성화]\n1. 질문\n2. 탐색\n3. 검증\n4. 정리\n5. 인용';
const body = '사용자가 쓴 질문\n\n두 번째 문단';

it('배포 제외 규칙, NSIS 언어, 주석 제거와 패키지 메타데이터를 검증한다', () => {
  const builder = readApp('electron-builder.yml');
  const files = builder.split(/^files:\s*$/m)[1]?.split(/^\w/m)[0];
  for (const name of ['pretendard', 'react', 'react-dom', '@xterm', 'scheduler']) {
    expect(files).toContain(`"!node_modules/${name}/**"`);
  }
  for (const name of ['node-pty', 'chokidar', 'zod', 'node-addon-api', 'readdirp']) {
    expect(files).not.toContain(`"!node_modules/${name}/**"`);
  }
  expect(builder).toMatch(/^nsis:\r?\n(?:^  .*\r?\n)*?^  installerLanguages: \["ko_KR", "en_US"\]/m);
  expect(builder).toMatch(/^  displayLanguageSelector: true$/m);
  expect(JSON.parse(readApp('tsconfig.main.json')).compilerOptions.removeComments).toBe(true);
  const pkg = JSON.parse(readApp('package.json'));
  expect(pkg.license).toBe('Apache-2.0');
  expect(pkg.version).toBe('1.12.0');
  expect(pkg.description).toBe('AI-Stro Conductor Studio - Windows desktop app that orchestrates official AI CLIs side by side');
});

it('베타 및 정식 버전을 표시한다', () => {
  expect(formatDisplayVersion('1.12.0-beta.0')).toBe('Beta 1.12.0');
  expect(formatDisplayVersion('1.11.0', 'beta')).toBe('Beta 1.11.0');
  expect(formatDisplayVersion('1.0.0')).toBe('v1.0.0');
  expect(formatDisplayVersion('1.0.0+build', 'release')).toBe('v1.0.0');
});

it('딥리서치 접두를 분리하고 채팅 말풍선에서 닫힌 상세 영역에 넣는다', () => {
  const text = `${protocol}\n\n${body}`;
  expect(splitDeepResearchMessage(text)).toEqual({ protocol, body });
  expect(splitDeepResearchMessage(text.replaceAll('\n', '\r\n')).body).toBe(body.replaceAll('\n', '\r\n'));
  expect(splitDeepResearchMessage(body)).toEqual({ protocol: null, body });
  expect(splitDeepResearchMessage(protocol)).toEqual({ protocol: null, body: protocol });
  const noop = () => undefined;
  const markup = renderToStaticMarkup(createElement(NativeChatView, {
    view: { ...emptyChatView(), items: [{ kind: 'user', id: 'u1', turnId: 't1', at: '2026-12-21T00:00:00Z', origin: 'user', text }] },
    aiName: 'Codex', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
  }));
  expect(markup).toContain(`class="bubble-body" data-quote-source="true">${body}</div>`);
  expect(markup).toMatch(/<details class="deep-research-fold"[^>]*><summary>🔍 딥리서치 프로토콜 적용<\/summary><pre[^>]*>\[딥리서치 자료조사 프로토콜 활성화\]/);
  expect(markup).not.toMatch(/<details[^>]*\bopen\b/);
});

it('세션별 초안을 복원하고 LRU와 길이 상한을 적용하며 저장소 예외에서 메모리를 사용한다', () => {
  const storageKey = 'aistro:composer-drafts:v1';
  const storage = new Map([[storageKey, JSON.stringify([['project:restored', '저장된 초안']])]]);
  const setItem = vi.fn((key: string, value: string) => storage.set(key, value));
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => storage.get(key), setItem } });
  try {
    expect(loadComposerDraft('project:restored')).toBe('저장된 초안');
    saveComposerDraft('project:head', '가'.repeat(50_001));
    saveComposerDraft('project:body', '다른 세션 초안');
    const markup = renderToStaticMarkup(createElement(Composer, {
      target: 'Body', disabled: false, draftKey: 'project:body', onSend: () => true,
    }));
    expect(markup).toContain('다른 세션 초안</textarea>');
    expect(loadComposerDraft('project:head')).toHaveLength(50_000);
    clearComposerDraft('project:head');
    expect(loadComposerDraft('project:head')).toBe('');
    expect(new Map(JSON.parse(storage.get(storageKey)!)).has('project:head')).toBe(false);
    for (let index = 0; index < 62; index += 1) saveComposerDraft(`session:${index}`, '초안');
    expect(loadComposerDraft('project:restored')).toBe('저장된 초안');
    saveComposerDraft('session:new', '새 초안');
    expect(loadComposerDraft('project:body')).toBe('');
    expect(loadComposerDraft('project:restored')).toBe('저장된 초안');
    expect(JSON.parse(storage.get(storageKey)!)).toHaveLength(64);
    setItem.mockImplementation(() => { throw new Error('quota'); });
    saveComposerDraft('project:fallback', '메모리 초안');
    expect(loadComposerDraft('project:fallback')).toBe('메모리 초안');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('인용과 피드백 코멘트에 세로 크기 조절을 적용하고 색 토큰 규칙을 지킨다', () => {
  const quotes = readApp('src/renderer/styles/v18-quotes.css');
  const extras = readApp('src/renderer/styles/chat-extras.css');
  expect(quotes).toMatch(/\.composer-quote-comment-input\s*\{[^}]*resize: vertical/);
  expect(extras).toMatch(/\.feedback-card-textarea\s*\{[^}]*resize: vertical/);
  const session = 'src/renderer/components/session/';
  const composer = readApp(session + 'Composer.tsx');
  expect(composer).toMatch(/<textarea\s+className="composer-quote-comment-input"/);
  for (const css of [quotes, extras]) expect(css).not.toMatch(/#[\da-f]{3,8}\b/i);
  for (const tsx of [composer, ...['FeedbackCard', 'NativeChatView', 'SessionStage'].map((name) => readApp(session + name + '.tsx'))]) {
    expect(tsx).not.toMatch(/\bstyle\s*=/);
  }
});
