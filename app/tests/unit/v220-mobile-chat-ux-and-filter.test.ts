/**
 * TASK-585 회귀 TDD: 모바일 4종 UX 통합 패치
 * 1. MobileChatMessageList 마크다운 서식 렌더링 (###, **굵게**, 목록, 코드)
 * 2. MobileChatMessageList 응답 준비 중… 3점 펄스 로딩 애니메이션
 * 3. MobileDeptChatSheet / sendDeskChat 이미지 첨부 UI · readonly 비활성화 · 콜백 전달
 * 4. MobilePreviewViewer 파일 서식별 필터 칩 및 필터링 동작
 * 5. DEC-33 정적 가드: v20-remote-mobile.css 하드코딩 HEX 0건 · 인라인 style= 0건
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AiStroIpcBridge, PreviewEntry, ProjectSummary } from '../../contracts/ipc-channels';
import {
  MobileChatMessageList,
  MobileDeptChatSheet,
  type MobileDeptChatDepartment,
  type MobileDeptChatMessage,
} from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { MobilePreviewViewer } from '../../src/renderer/components/mobile/MobilePreviewViewer';
import { sendDeskChat } from '../../src/renderer/mobile/mobile-entry';
import type { PreparedMobileImage } from '../../src/renderer/mobile/mobile-image-upload';

const APP_ROOT = resolve(__dirname, '../..');
const readApp = (relPath: string) => readFileSync(resolve(APP_ROOT, relPath), 'utf8');

const SAMPLE_DEPT: MobileDeptChatDepartment = {
  id: 'proj-585:body-1',
  name: 'UI·프론트엔드팀',
  department: 'UI·프론트엔드팀',
  status: 'idle',
  taskId: 'TASK-585',
  cli: 'agy',
};

const SAMPLE_PROJECT: ProjectSummary = {
  id: 'proj-585',
  dirPath: 'C:/workspace/ai-stro',
  name: 'AI-Stro Mobile',
  initials: 'AM',
  kitVersion: 'v1',
  orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro' },
  hasHub: true,
  hasGit: true,
  lastOpenedAt: '2026-12-26T01:00:00.000Z',
  roles: [
    { rank: 'Head', dept: 'Head 지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'medium' },
    { rank: 'Body', dept: 'UI·프론트엔드팀', cli: 'agy', model: 'gemini-4-neon', effort: 'medium' },
  ],
};

function makePreviewEntry(path: string, kind: 'web' | 'image' | 'markdown' | 'pdf'): PreviewEntry {
  return {
    source: { type: 'file', path, kind, sizeBytes: 512, mime: null },
    sourceTaskId: 'TASK-585',
    detectedAt: '2026-12-26T01:00:00.000Z',
  };
}

describe('TASK-585 REQ-2 — 모바일 채팅 마크다운 서식 렌더링 및 응답 준비 중 로딩', () => {
  it('assistant 메시지의 ### 제목 · **굵게** · 목록 · 인라인/블록 코드를 HTML 서식으로 렌더링한다', () => {
    const messages: readonly MobileDeptChatMessage[] = [
      {
        id: 'u-1',
        role: 'user',
        text: '### 사용자 원문은 **그대로** 유지',
      },
      {
        id: 'a-1',
        role: 'assistant',
        text: [
          '### 작업 요약',
          '',
          '**핵심 변경**과 `inlineCode`를 적용했습니다.',
          '',
          '- 첫 번째 항목',
          '- 두 번째 항목',
          '',
          '```ts',
          'const ok = true;',
          '```',
        ].join('\n'),
      },
    ];

    const html = renderToStaticMarkup(
      createElement(MobileChatMessageList, { messages }),
    );

    // assistant 메시지는 MarkdownView(.mobile-chat-md)로 렌더되며 원문 기호(###, **)가 노출되지 않는다.
    expect(html).toContain('mobile-chat-md');
    expect(html).toContain('<h3>작업 요약</h3>');
    expect(html).toContain('<strong>핵심 변경</strong>');
    expect(html).toContain('<code>inlineCode</code>');
    expect(html).toContain('<ul><li>첫 번째 항목</li><li>두 번째 항목</li></ul>');
    expect(html).toContain('<pre data-lang="ts"><code>const ok = true;</code></pre>');
    expect(html).not.toContain('### 작업 요약');
    expect(html).not.toContain('**핵심 변경**');

    // user 메시지는 기존 일반 텍스트(<p class="mobile-dept-chat-msg-text">)를 유지한다.
    expect(html).toContain('<p class="mobile-dept-chat-msg-text">### 사용자 원문은 **그대로** 유지</p>');
  });

  it('loading={true}일 때 응답 준비 중 상태 카드와 3점 펄스 요소를 렌더하고 loading={false}일 때 숨긴다', () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(MobileChatMessageList, {
        messages: [],
        loading: true,
      }),
    );
    expect(loadingHtml).toContain('mobile-chat-loading-card');
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain('응답 준비 중');
    expect(loadingHtml.match(/class="mobile-chat-loading-dot"/g)?.length).toBe(3);

    const idleHtml = renderToStaticMarkup(
      createElement(MobileChatMessageList, {
        messages: [],
        loading: false,
      }),
    );
    expect(idleHtml).not.toContain('mobile-chat-loading-card');
    expect(idleHtml).not.toContain('응답 준비 중');
  });

  it('MobileDeptChatSheet는 부서 상태가 running일 때 대상명 + 응답 준비 중 로딩 카드를 표시한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: { ...SAMPLE_DEPT, status: 'running' },
        messages: [],
        onClose: () => undefined,
      }),
    );
    expect(html).toContain('mobile-chat-loading-card');
    expect(html).toContain(`${SAMPLE_DEPT.name} 응답 준비 중`);
  });
});

describe('TASK-585 REQ-1 — 모바일 이미지 첨부 UI 및 sendDeskChat 스테이징 연동', () => {
  it('MobileDeptChatSheet에 🖼️ 이미지 첨부 버튼과 multiple image file input이 렌더되고 readonly 시 비활성화된다', () => {
    const standardHtml = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: SAMPLE_DEPT,
        messages: [],
        trustTier: 'standard',
        onClose: () => undefined,
      }),
    );
    expect(standardHtml).toContain('type="file"');
    expect(standardHtml).toContain('accept="image/*"');
    expect(standardHtml).toContain('multiple=""');
    expect(standardHtml).toContain('🖼️');
    expect(standardHtml).not.toMatch(/class="mobile-chat-attach-btn"[^>]*disabled/);

    const readonlyHtml = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: SAMPLE_DEPT,
        messages: [],
        trustTier: 'readonly',
        onClose: () => undefined,
      }),
    );
    expect(readonlyHtml).toMatch(/class="mobile-chat-attach-input"[^>]*disabled/);
    expect(readonlyHtml).toMatch(/class="mobile-chat-attach-btn"[^>]*disabled/);
  });

  it('sendDeskChat은 텍스트+이미지 및 이미지만 단독 전송 시 buildMobileChatSendParts로 chat:send parts를 구성한다', async () => {
    const invoke = vi.fn(async () => ({ accepted: true }));
    const ipc = { invoke } as unknown as AiStroIpcBridge;

    // 1) 기존 6인자 호출(하위 호환)
    await sendDeskChat(ipc, SAMPLE_PROJECT, 'proj-585:head', 'sess-1', '안녕하세요', () => undefined);
    expect(invoke).toHaveBeenNthCalledWith(1, 'chat:send', {
      sessionId: 'sess-1',
      parts: [{ type: 'text', text: '안녕하세요' }],
    });

    // 2) 이미지 + 텍스트 전송
    await sendDeskChat(
      ipc,
      SAMPLE_PROJECT,
      'proj-585:head',
      'sess-1',
      '스크린샷 확인해줘',
      () => undefined,
      ['/tmp/staged-1.png'],
    );
    expect(invoke).toHaveBeenNthCalledWith(2, 'chat:send', {
      sessionId: 'sess-1',
      parts: [
        { type: 'image', path: '/tmp/staged-1.png' },
        { type: 'text', text: '스크린샷 확인해줘' },
      ],
    });

    // 3) 텍스트 없이 이미지만 단독 전송
    await sendDeskChat(
      ipc,
      SAMPLE_PROJECT,
      'proj-585:head',
      'sess-1',
      '',
      () => undefined,
      ['/tmp/staged-2.jpg', '/tmp/staged-3.webp'],
    );
    expect(invoke).toHaveBeenNthCalledWith(3, 'chat:send', {
      sessionId: 'sess-1',
      parts: [
        { type: 'image', path: '/tmp/staged-2.jpg' },
        { type: 'image', path: '/tmp/staged-3.webp' },
      ],
    });
  });

  it('MobileDeptChatSheet의 onSendDirect 시그니처가 선택적 이미지 배열(PreparedMobileImage[])을 수용한다', async () => {
    const received: Array<{ deptId: string; text: string; images?: readonly PreparedMobileImage[] }> = [];
    const onSendDirect = (deptId: string, text: string, images?: readonly PreparedMobileImage[]) => {
      received.push({ deptId, text, images });
    };
    const sampleImage: PreparedMobileImage = {
      mime: 'image/png',
      dataBase64: 'iVBORw0KGgo=',
      name: 'shot.png',
      byteLength: 8,
    };
    onSendDirect(SAMPLE_DEPT.id, '첨부 전송', [sampleImage]);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      deptId: 'proj-585:body-1',
      text: '첨부 전송',
      images: [sampleImage],
    });

    const html = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: SAMPLE_DEPT,
        messages: [],
        onClose: () => undefined,
        onSendDirect,
      }),
    );
    expect(html).toContain('mobile-chat-composer');
  });
});

describe('TASK-585 REQ-3 — 모바일 산출물 라이브러리 파일 서식별 필터', () => {
  const SAMPLE_PREVIEWS: readonly PreviewEntry[] = [
    makePreviewEntry('docs/demo.html', 'web'),
    makePreviewEntry('assets/hero.png', 'image'),
    makePreviewEntry('assets/icon.png', 'image'),
    makePreviewEntry('docs/README.md', 'markdown'),
    makePreviewEntry('docs/guide.pdf', 'pdf'),
  ];

  it('전체 (N) 및 실제 보유 서식별 필터 칩을 개수와 함께 표시하고 산출물 0건일 때는 숨긴다', () => {
    const allHtml = renderToStaticMarkup(
      createElement(MobilePreviewViewer, { previews: SAMPLE_PREVIEWS }),
    );
    expect(allHtml).toContain('aria-label="산출물 파일 서식 필터"');
    expect(allHtml).toContain('전체 (5)');
    expect(allHtml).toContain('WEB (1)');
    expect(allHtml).toContain('이미지 (2)');
    expect(allHtml).toContain('Markdown (1)');
    expect(allHtml).toContain('PDF (1)');
    expect(allHtml).toContain('demo.html');
    expect(allHtml).toContain('hero.png');
    expect(allHtml).toContain('README.md');
    expect(allHtml).toContain('guide.pdf');

    const emptyHtml = renderToStaticMarkup(
      createElement(MobilePreviewViewer, { previews: [] }),
    );
    expect(emptyHtml).not.toContain('mobile-preview-filter-bar');
  });

  it('initialFormat 지정 시 해당 서식의 산출물만 필터링해 목록에 표시한다', () => {
    const imageOnlyHtml = renderToStaticMarkup(
      createElement(MobilePreviewViewer, {
        previews: SAMPLE_PREVIEWS,
        initialFormat: 'image',
      }),
    );
    expect(imageOnlyHtml).toContain('hero.png');
    expect(imageOnlyHtml).toContain('icon.png');
    expect(imageOnlyHtml).not.toContain('demo.html');
    expect(imageOnlyHtml).not.toContain('README.md');
    expect(imageOnlyHtml).not.toContain('guide.pdf');
    expect(imageOnlyHtml).toMatch(/aria-selected="true"[^>]*>이미지 \(2\)/);
  });
});

describe('TASK-585 DEC-33 정적 가드 — CSS 하드코딩 HEX 0건 · 인라인 style= 0건', () => {
  it('v20-remote-mobile.css 전체에 하드코딩 HEX 색상이 0건이다', () => {
    const css = readApp('src/renderer/styles/v20-remote-mobile.css');
    expect(css).toContain('.mobile-chat-md');
    expect(css).toContain('.mobile-chat-loading-dot');
    expect(css).toContain('.mobile-chat-attach-btn');
    expect(css).toContain('.mobile-preview-filter-bar');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('수정된 모바일 TSX 파일들에 인라인 style=과 dangerouslySetInnerHTML이 0건이다', () => {
    for (const relPath of [
      'src/renderer/components/mobile/MobileDeptChatSheet.tsx',
      'src/renderer/components/mobile/MobileShell.tsx',
      'src/renderer/components/mobile/MobilePreviewViewer.tsx',
      'src/renderer/mobile/mobile-entry.tsx',
    ]) {
      const src = readApp(relPath);
      expect(src, `${relPath} style={`).not.toMatch(/\sstyle=\{/);
      expect(src, `${relPath} style="`).not.toMatch(/\sstyle="/);
      expect(src, `${relPath} dangerouslySetInnerHTML`).not.toContain('dangerouslySetInnerHTML');
    }
  });
});
