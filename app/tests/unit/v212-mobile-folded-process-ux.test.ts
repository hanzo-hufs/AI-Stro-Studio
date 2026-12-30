/**
 * TASK-578 회귀 TDD: 모바일 APK 대화 내역 생각 과정·작업 과정·딥리서치 출처 PC 동일 기본 접힘(<details>)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  MobileDeptChatSheet,
  extractInlineThinkingBlocks,
  type MobileDeptChatDepartment,
  type MobileDeptChatMessage,
} from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import {
  applyChatEventsToDeptMessages,
  mapChatHistoryToMobileMessages,
} from '../../src/renderer/mobile/mobile-entry';

const APP_ROOT = resolve(__dirname, '../..');
const readApp = (relPath: string) => readFileSync(resolve(APP_ROOT, relPath), 'utf8');

const SAMPLE_DEPT: MobileDeptChatDepartment = {
  id: 'proj-1:body-1',
  name: 'UI·프론트엔드팀',
  department: 'UI·프론트엔드팀',
  status: 'running',
  taskId: 'TASK-578',
  cli: 'agy',
};

describe('TASK-578 REQ-1 — 대화 내역 및 실시간 이벤트 접힘 데이터 분리', () => {
  it('mapChatHistoryToMobileMessages는 thinking·tool·<thinking>/<thought> 태그를 일반 본문에서 분리해 접힘 필드에 담는다', () => {
    const history = {
      items: [
        { kind: 'user', id: 'u1', at: '2026-12-26T00:00:01Z', turnId: 't1', text: '버그 고쳐줘', origin: 'user' },
        { kind: 'thinking', id: 'th1', at: '2026-12-26T00:00:02Z', turnId: 't1', text: '먼저 원인을 확인하자.', summarized: false },
        {
          kind: 'tool',
          id: 'tl1',
          at: '2026-12-26T00:00:03Z',
          turnId: 't1',
          toolKind: 'read',
          name: 'read_file',
          title: 'mobile-entry.tsx',
          input: 'path=mobile-entry.tsx',
          status: 'completed',
          output: 'OK',
          exitCode: 0,
          changes: [],
        },
        {
          kind: 'assistant',
          id: 'a1',
          at: '2026-12-26T00:00:04Z',
          turnId: 't1',
          markdown: '<thinking>내부 사고 텍스트</thinking>\n<thought>추가 검토</thought>\n수정 완료했습니다.',
        },
      ],
    };

    const messages = mapChatHistoryToMobileMessages(history);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ id: 'u1', role: 'user', text: '버그 고쳐줘' });
    expect(messages[1]).toMatchObject({
      id: 'a1',
      role: 'assistant',
      text: '수정 완료했습니다.',
      thinkingText: '먼저 원인을 확인하자.\n\n내부 사고 텍스트\n\n추가 검토',
    });
    expect(messages[1]?.text).not.toContain('내부 사고 텍스트');
    expect(messages[1]?.text).not.toContain('<thinking>');
    expect(messages[1]?.foldedSteps).toHaveLength(1);
    expect(messages[1]?.foldedSteps?.[0]).toMatchObject({
      id: 'tl1',
      kind: 'tool',
      title: 'read_file · mobile-entry.tsx',
      status: 'completed',
    });
  });

  it('코드펜스 안의 <thinking> 예시는 본문에서 지우지 않는다', () => {
    const raw = '예시:\n```xml\n<thinking>예시 태그</thinking>\n```\n<thinking>진짜 생각</thinking>\n최종 답변';
    const { visibleText, thinkingText } = extractInlineThinkingBlocks(raw);
    expect(visibleText).toContain('<thinking>예시 태그</thinking>');
    expect(visibleText).toContain('최종 답변');
    expect(visibleText).not.toContain('진짜 생각');
    expect(thinkingText).toBe('진짜 생각');
  });

  it('applyChatEventsToDeptMessages는 thinking/tool/내부 메타 이벤트를 일반 본문에 섞지 않는다', () => {
    const next = applyChatEventsToDeptMessages({}, 'sess-1', [
      { type: 'session.bound', seq: 1, sessionId: 'sess-1', text: 'bound meta' },
      { type: 'turn.started', seq: 2, turnId: 't1', message: 'turn started meta' },
      { type: 'thinking.delta', seq: 3, turnId: 't1', delta: '생각 조각 1 ' },
      { type: 'reasoning.delta', seq: 4, turnId: 't1', delta: '생각 조각 2' },
      { type: 'tool.started', seq: 5, turnId: 't1', toolCallId: 'call-1', name: 'edit_file', title: 'MobileDeptChatSheet.tsx', input: 'patch' },
      { type: 'tool.delta', seq: 6, turnId: 't1', toolCallId: 'call-1', delta: 'diff chunk' },
      { type: 'tool.completed', seq: 7, turnId: 't1', toolCallId: 'call-1', status: 'completed', output: 'done' },
      { type: 'usage.updated', seq: 8, turnId: 't1', message: 'usage 100' },
      { type: 'commands.updated', seq: 9, text: 'commands list' },
      { type: 'text.delta', seq: 10, turnId: 't1', messageId: 'm1', delta: '최종 ' },
      { type: 'text.delta', seq: 11, turnId: 't1', messageId: 'm1', delta: '응답입니다.' },
      { type: 'turn.completed', seq: 12, turnId: 't1', message: 'completed meta' },
    ]);

    const list = next['sess-1'] ?? [];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      role: 'assistant',
      text: '최종 응답입니다.',
      thinkingText: '생각 조각 1 생각 조각 2',
    });
    expect(list[0]?.foldedSteps).toHaveLength(1);
    expect(list[0]?.foldedSteps?.[0]).toMatchObject({
      id: 'call-1',
      kind: 'tool',
      title: 'edit_file · MobileDeptChatSheet.tsx',
      status: 'completed',
      detail: 'done',
    });
  });
});

describe('TASK-578 REQ-2 — MobileDeptChatSheet 기본 접힘 <details> 렌더링 및 DEC-33 정적 가드', () => {
  it('생각 과정 · 작업 과정 · 딥리서치 출처(2건 이상)가 모두 open 없는 기본 접힘 <details>로 렌더되고 최종 답변은 본문으로 표시된다', () => {
    const messages: readonly MobileDeptChatMessage[] = [
      {
        id: 'm-folded-tool-1',
        role: 'assistant',
        text: '',
        foldedKind: 'tool',
        foldedSteps: [{ id: 's1', kind: 'tool', title: 'read_file · SessionStage.tsx', status: 'completed' }],
      },
      {
        id: 'm-folded-tool-2',
        role: 'assistant',
        text: '',
        foldedKind: 'tool',
        foldedSteps: [{ id: 's2', kind: 'tool', title: 'edit_file · mobile-entry.tsx', status: 'completed' }],
      },
      {
        id: 'm-answer',
        role: 'assistant',
        thinkingText: 'PC와 동일한 접힘 구조를 적용합니다.',
        text: [
          '모바일 대화 내역 기본 접힘 패치를 완료했습니다.',
          '',
          '[1] [공식 문서](https://example.com/docs)',
          '[2] [설계 명세](https://example.com/spec)',
        ].join('\n'),
      },
    ];

    const html = renderToStaticMarkup(
      createElement(MobileDeptChatSheet, {
        department: SAMPLE_DEPT,
        messages,
        onClose: () => undefined,
      }),
    );

    // 1) 연속 작업 과정 2건이 하나로 묶여 기본 접힘 <details>로 렌더
    expect(html).toContain('<details class="mobile-folded-process" data-kind="tool"><summary>⚙ 작업 과정 (2건)</summary>');
    // 2) 생각 과정 기본 접힘 <details>
    expect(html).toContain('<details class="mobile-folded-process" data-kind="thinking"><summary>💭 생각 과정</summary>');
    expect(html).toContain('PC와 동일한 접힘 구조를 적용합니다.');
    // 3) 딥리서치 출처 2건 기본 접힘 <details>
    expect(html).toContain('<details class="mobile-folded-process" data-kind="research"><summary>🔍 딥리서치 출처 (2건)</summary>');
    // 4) 어떤 <details>에도 open 속성이 없다 (기본 접힘 보장)
    expect(html).not.toMatch(/<details[^>]*\sopen(?:=|\s|>)/i);
    // 5) 최종 답변 본문은 마크다운 렌더러로 정상 표시
    expect(html).toContain('mobile-chat-md');
    expect(html).toContain('<p>모바일 대화 내역 기본 접힘 패치를 완료했습니다.');
  });

  it('v20-remote-mobile.css 하드코딩 HEX 0건 및 MobileDeptChatSheet.tsx 인라인 style= 0건 (DEC-33)', () => {
    const css = readApp('src/renderer/styles/v20-remote-mobile.css');
    expect(css).toContain('.mobile-folded-process');
    expect(css).not.toMatch(/#[\da-f]{3,8}\b/i);

    const sheetSrc = readApp('src/renderer/components/mobile/MobileDeptChatSheet.tsx');
    expect(sheetSrc).not.toMatch(/\bstyle\s*=/);
    expect(sheetSrc).not.toContain('dangerouslySetInnerHTML');
  });
});
