/**
 * TASK-235(DEC-360): 세션 관제 인스펙터 섹션 순서 고정.
 * 배정 컨펌 → 아이디어 메모 → 현재 진행 중 → 세션 대기열 → 계약 감시 → 승인함 요약 → 산출물.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Inspector } from '../../../src/renderer/components/shell/Inspector';
import { INSPECTOR_SECTION_IDS, deserializeInspectorCollapsed } from '../../../src/renderer/logic/inspector-sections';

const noop = () => undefined;
const render = () => renderToStaticMarkup(createElement(Inspector, {
  session: null, queue: [], queueCap: 0, contracts: [], gates: [], switches: [], previews: [], newPreviewPaths: new Set<string>(),
  dispatch: { issued: [], roles: [], plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' }, conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' }, allowAutoHighCost: false, quota: null, onConfirm: async () => ({ ok: true, error: null }), onDismiss: noop },
  onApprovals: noop, onPreview: noop,
}));

describe('TASK-235 인스펙터 섹션 순서', () => {
  it('렌더 결과의 섹션 순서: dispatch < memo < active < queue < contracts < approvals < outputs', () => {
    const html = render();
    const order = ['dispatch', 'memo', 'active', 'queue', 'contracts', 'approvals', 'outputs'];
    const positions = order.map((id) => html.indexOf(`id="inspector-section-${id}"`));
    expect(positions.every((p) => p >= 0), JSON.stringify(positions)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('섹션 id·접힘 기억 키는 그대로이고 목차 순서 배열이 화면 순서와 같다', () => {
    expect(INSPECTOR_SECTION_IDS).toEqual(['dispatch', 'memo', 'queue', 'contracts', 'approvals', 'outputs']);
    // 저장된 접힘 상태(객체 키 순서와 무관)는 새 순서에서도 그대로 복원된다.
    expect(deserializeInspectorCollapsed(JSON.stringify({ memo: true, queue: true, outputs: true }))).toEqual({ queue: true, outputs: true, memo: true });
  });

  it('메모 섹션 내용(입력칸·안내 문구·건수)은 그대로다', () => {
    const html = render();
    expect(html).toContain('아이디어 메모 (0)');
    expect(html).toContain('저장한 아이디어 메모가 없습니다.');
    expect(html).toContain('메모는 이 PC에만 저장되며, Head에게 보내기를 누른 메모만 Head에게 전달됩니다');
  });
});
