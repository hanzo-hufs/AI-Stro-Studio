/**
 * TASK-079: 권한대행 인계 브리핑(origin 'handover' 사용자 턴)은 채팅에서 기본 접힘으로 보여 준다.
 * 표시만 바꾼다 — 전문(it.text)은 펼치면 그대로 보이고 다른 origin의 표시는 불변이다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import { emptyChatView, summarizeHandover, type ChatView, type ChatViewItem } from '../../../src/renderer/logic/chat-stream';

const AT = '2026-01-01T00:00:00.000Z';
const TRUNC = '[인계 브리핑은 24 KiB 상한에 따라 절삭됨]';
const RULES = '# HEAD_RULES — Head 답변 고정 규칙\n\n## R1. 모호성\n본문\n';
const HEAD_BRIEF = `${RULES}\n# Head 권한대행 취임 브리핑\n원래 담당: agy\n\n## 최근 대화\n[사용자] 안녕`;

describe('summarizeHandover (순수 함수)', () => {
  it('고정 규칙이 앞에 붙은 Head 브리핑에서도 `브리핑` 제목을 고른다(규칙 제목이 아님)', () => {
    expect(summarizeHandover(HEAD_BRIEF).title).toBe('Head 권한대행 취임 브리핑');
  });

  it('Body·복귀 브리핑처럼 규칙이 없으면 첫 `# ` 제목을 쓴다', () => {
    expect(summarizeHandover('# Body 권한대행 원대복귀 브리핑\n내용').title).toBe('Body 권한대행 원대복귀 브리핑');
  });

  it('`브리핑`으로 끝나는 제목이 없으면 첫 `# ` 제목, 제목이 전혀 없으면 null', () => {
    expect(summarizeHandover('# 다른 제목\n내용').title).toBe('다른 제목');
    expect(summarizeHandover('제목 없는 내용\n둘째 줄').title).toBeNull();
    expect(summarizeHandover('## 소제목만').title).toBeNull();
  });

  it('줄 수를 센다(CRLF·LF 동일, 끝의 빈 줄은 제외, 빈 문자열은 0)', () => {
    expect(summarizeHandover('a\nb\nc').lines).toBe(3);
    expect(summarizeHandover('a\r\nb\r\nc\r\n').lines).toBe(3);
    expect(summarizeHandover('').lines).toBe(0);
    expect(summarizeHandover('').title).toBeNull();
  });

  it('24 KiB 상한 절삭 표시줄이 있으면 truncated로 알린다', () => {
    expect(summarizeHandover(`# 취임 브리핑\n내용\n${TRUNC}\n`).truncated).toBe(true);
    expect(summarizeHandover('# 취임 브리핑\n내용').truncated).toBe(false);
  });

  it('대화 속에 들어 있는 이전 브리핑의 절삭 표시줄은 이 브리핑의 절삭으로 보지 않는다', () => {
    const embedded = `# Body 권한대행 원대복귀 브리핑\n## 최근 대화\n[사용자] # 취임 브리핑\n${TRUNC}\n[AI] 알겠습니다`;
    expect(summarizeHandover(embedded).truncated).toBe(false);
    expect(summarizeHandover(`${embedded}\n${TRUNC}\n`).truncated).toBe(true);
  });

  it('제목 줄이 매우 길어도 잘라 한 줄 요약에 맞춘다', () => {
    const title = summarizeHandover(`# ${'가'.repeat(500)} 브리핑`).title ?? '';
    expect(title.length).toBeLessThanOrEqual(81);
  });
});

function view(items: readonly ChatViewItem[]): ChatView {
  return { ...emptyChatView('IDLE_PROMPT'), items };
}
const noop = () => undefined;
const render = (items: readonly ChatViewItem[]) => renderToStaticMarkup(createElement(NativeChatView, {
  view: view(items), aiName: 'Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
  onUndoTurn: async () => ({ ok: true, restoredText: 'x', revertedFiles: [], error: null }),
}));
const turn = (id: string, origin: 'user' | 'kickoff' | 'chain' | 'handover', text: string): ChatViewItem => ({ kind: 'user', id, at: AT, turnId: `t-${id}`, text, origin });

describe('NativeChatView — handover 턴 접힘', () => {
  it('기본은 접힌 한 줄 요약이다: 라벨·제목·크기가 보이고 `<details>`는 열려 있지 않다', () => {
    const html = render([turn('h1', 'handover', HEAD_BRIEF)]);
    expect(html).toContain('권한대행 인계');
    expect(html).toContain('Head 권한대행 취임 브리핑');
    expect(html).toMatch(/약 \d+줄/);
    expect(html).toMatch(/<details class="handover-fold"/);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it('전문은 접이식 본문 안에 그대로 들어 있어(펼치면 보임) 사용자가 AI에 전달된 내용을 확인할 수 있다', () => {
    const html = render([turn('h1', 'handover', HEAD_BRIEF)]);
    expect(html).toContain('원래 담당: agy');
    expect(html).toContain('[사용자] 안녕');
    expect(html).toMatch(/<pre class="handover-fold-body"/);
  });

  it('절삭된 브리핑이면 요약에 절삭 표시가 붙는다', () => {
    expect(render([turn('h1', 'handover', `# 취임 브리핑\n내용\n${TRUNC}`)])).toContain('절삭');
  });

  it('제목이 없는 인계 턴은 라벨만 보인다', () => {
    const html = render([turn('h1', 'handover', '제목 없는 내용')]);
    expect(html).toMatch(/<summary[^>]*>\s*<span>인계 브리핑<\/span>/);
    expect(html).toMatch(/<details class="handover-fold"/);
  });

  it('펼치면 "눌러서 펼치기" 안내를 숨기는 규칙이 있다', () => {
    const css = readFileSync(resolve(__dirname, '../../../src/renderer/styles/layout.css'), 'utf8');
    expect(css).toMatch(/\.handover-fold\[open\] > \.handover-fold-summary \.handover-fold-hint \{ display: none; \}/);
  });

  it('사용자 턴은 말풍선 전문 그대로이고 되돌리기가 있고, 킥오프·체인 턴은 TASK-238(DEC-376)부터 종류 라벨·줄 수와 함께 접힌다', () => {
    const html = render([turn('u', 'user', '사용자 문장'), turn('k', 'kickoff', '킥오프 문장'), turn('c', 'chain', '체인 문장')]);
    // 사용자 입력은 접히지 않는다.
    expect(html).toContain('>사용자 문장<');
    // 앱 발 턴은 접힌 본문 안에 전문이 그대로 들어 있다(펼치면 보임).
    expect(html).toContain('>킥오프 문장<');
    expect(html).toContain('>체인 문장<');
    expect(html).toContain('app-turn-fold');
    expect(html).toContain('작업 시작');
    expect(html).toContain('자동 안내');
    // 되돌리기는 사용자 턴에만 있다.
    expect(html.match(/여기로 되돌리기/g)).toHaveLength(1);
  });

  it('인계 턴에는 되돌리기 버튼이 없다', () => {
    expect(render([turn('h1', 'handover', HEAD_BRIEF)])).not.toContain('여기로 되돌리기');
  });
});

describe('구조·스타일', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

  it('CSS는 .handover-fold* 규칙만 추가하고 색을 직접 쓰지 않으며 펼친 본문은 스크롤 상한을 둔다', () => {
    const css = read('styles/layout.css');
    const rules = css.split('\n').filter((line) => line.startsWith('.handover-fold'));
    expect(rules.length).toBeGreaterThanOrEqual(3);
    for (const rule of rules) expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(rules.find((rule) => rule.startsWith('.handover-fold-body'))).toMatch(/max-height/);
    expect(rules.find((rule) => rule.startsWith('.handover-fold-body'))).toMatch(/overflow-y:\s*auto/);
  });

  it('핸들러는 네이티브 details/summary(키보드 기본 지원)를 쓴다', () => {
    const src = read('components/session/NativeChatView.tsx');
    expect(src).toContain('<details className="handover-fold"');
    expect(src).toContain('<summary');
  });
});
