/**
 * TASK-084: 오피스 인스펙터 `현재 작업 주제`는 권한대행 인계 브리핑(origin 'handover') 턴을 건너뛰고
 * 그보다 앞선 가장 가까운 일반 사용자 턴을 쓴다. 다른 origin(user·kickoff·chain)은 기존대로 후보다.
 */
import { describe, expect, it } from 'vitest';
import { topicOf } from '../../../src/renderer/components/office/BotInspector';
import { emptyChatView, type ChatView, type ChatViewItem } from '../../../src/renderer/logic/chat-stream';

const AT = '2026-01-01T00:00:00.000Z';
const turn = (id: string, origin: 'user' | 'kickoff' | 'chain' | 'handover', text: string): ChatViewItem => ({ kind: 'user', id, at: AT, turnId: `t-${id}`, text, origin });
const reply = (id: string): ChatViewItem => ({ kind: 'assistant', id, at: AT, turnId: `t-${id}`, markdown: '답변', streaming: false });
const view = (items: readonly ChatViewItem[]): ChatView => ({ ...emptyChatView('IDLE_PROMPT'), items });
const BRIEF = '# HEAD_RULES — Head 답변 고정 규칙\n\n## R1. 모호성\n본문\n\n# Head 권한대행 취임 브리핑';

describe('topicOf — 인계 브리핑 제외', () => {
  it('마지막 사용자 턴이 handover이면 그 앞의 일반 사용자 턴이 주제가 된다', () => {
    expect(topicOf(view([turn('u1', 'user', '로그인 화면을 만들어 줘'), reply('a1'), turn('h1', 'handover', BRIEF)]))).toBe('로그인 화면을 만들어 줘');
  });

  it('handover 턴이 여러 개여도 모두 건너뛴다', () => {
    const items = [turn('u1', 'user', '결제 모듈 점검'), turn('h1', 'handover', BRIEF), reply('a1'), turn('h2', 'handover', BRIEF)];
    expect(topicOf(view(items))).toBe('결제 모듈 점검');
  });

  it('사용자 턴이 모두 handover이면 null(기존 안내 문구가 표시됨)', () => {
    expect(topicOf(view([turn('h1', 'handover', BRIEF), reply('a1'), turn('h2', 'handover', BRIEF)]))).toBeNull();
  });

  it('일반 사용자 턴만 있으면 마지막 턴이 주제다(기존 동작)', () => {
    expect(topicOf(view([turn('u1', 'user', '첫 요청'), reply('a1'), turn('u2', 'user', '두 번째 요청')]))).toBe('두 번째 요청');
  });

  it('kickoff·chain 턴은 기존처럼 주제 후보다', () => {
    expect(topicOf(view([turn('k1', 'kickoff', 'START.md를 읽고 질문해 줘')]))).toBe('START.md를 읽고 질문해 줘');
    expect(topicOf(view([turn('u1', 'user', '요청'), turn('c1', 'chain', 'TASK-001 진행해')]))).toBe('TASK-001 진행해');
  });

  it('84자를 넘으면 앞 84자에 …를 붙이고, 정확히 84자는 그대로 둔다', () => {
    const long = '가'.repeat(100);
    expect(topicOf(view([turn('u1', 'user', long)]))).toBe(`${'가'.repeat(84)}…`);
    expect(topicOf(view([turn('u1', 'user', '나'.repeat(84))]))).toBe('나'.repeat(84));
  });

  it('앞선 일반 턴이 길어도 handover를 건너뛴 뒤 같은 절삭 규칙을 쓴다', () => {
    expect(topicOf(view([turn('u1', 'user', '다'.repeat(90)), turn('h1', 'handover', BRIEF)]))).toBe(`${'다'.repeat(84)}…`);
  });

  it('대화가 비었거나 view가 없으면 null', () => {
    expect(topicOf(view([]))).toBeNull();
    expect(topicOf(undefined)).toBeNull();
    expect(topicOf(view([reply('a1')]))).toBeNull();
  });
});
