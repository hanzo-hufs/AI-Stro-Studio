import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildInspectorToc,
  deserializeInspectorCollapsed,
  INSPECTOR_SECTION_IDS,
  serializeInspectorCollapsed,
  splitSessionQueue,
  toggleInspectorSection,
  type InspectorCollapsedMap,
} from '../../../src/renderer/logic/inspector-sections';

describe('세션 관제 인스펙터 접힘 상태', () => {
  it('기본값은 모두 펼침이고 깨진 저장값도 안전하게 펼침으로 복구한다', () => {
    expect(deserializeInspectorCollapsed(null)).toEqual({});
    expect(deserializeInspectorCollapsed('{broken')).toEqual({});
    expect(deserializeInspectorCollapsed('[]')).toEqual({});
  });

  it('알 수 없는 키를 무시하고 직렬화한다', () => {
    const map = deserializeInspectorCollapsed(JSON.stringify({ queue: true, unknown: true, contracts: 'yes' }));
    expect(map).toEqual({ queue: true });
    expect(JSON.parse(serializeInspectorCollapsed(map))).toEqual({ queue: true });
  });

  it('토글은 접힘과 펴짐을 뒤집는다', () => {
    const initial: InspectorCollapsedMap = {};
    const collapsed = toggleInspectorSection(initial, 'queue');
    expect(collapsed.queue).toBe(true);
    expect(toggleInspectorSection(collapsed, 'queue').queue).not.toBe(true);
  });

  it('목차 항목을 한 배열과 건수·경고 배지로 만든다', () => {
    const toc = buildInspectorToc(
      { dispatch: 2, queue: 3, contracts: 4, approvals: 1, outputs: 5, memo: 6 },
      { contracts: 2, approvals: 1 },
    );
    // TASK-235(DEC-360): 아이디어 메모는 배정 컨펌 바로 아래.
    expect(toc.map((item) => item.id)).toEqual(['dispatch', 'memo', 'queue', 'contracts', 'approvals', 'outputs']);
    expect(toc.find((item) => item.id === 'contracts')).toMatchObject({ count: 4, warningCount: 2 });
    expect(toc.find((item) => item.id === 'dispatch')?.count).toBe(2);
    expect(toc.find((item) => item.id === 'memo')).toMatchObject({ label: '아이디어 메모', count: 6, warningCount: 0 });
  });

  it('비어 있는 섹션은 0건 목차 항목을 유지한다', () => {
    const toc = buildInspectorToc({ dispatch: 0, queue: 0, contracts: 0, approvals: 0, outputs: 0, memo: 0 });
    expect(toc.every((item) => item.count === 0)).toBe(true);
  });

  it('TASK-155: memo 섹션은 접힘 상태 직렬화·복원 대상이며 인스펙터에 아이디어 메모 섹션이 있다', () => {
    expect(INSPECTOR_SECTION_IDS).toContain('memo');
    const collapsed = deserializeInspectorCollapsed(JSON.stringify({ memo: true }));
    expect(collapsed).toEqual({ memo: true });
    expect(JSON.parse(serializeInspectorCollapsed({ memo: true }))).toEqual({ memo: true });
    expect(toggleInspectorSection({}, 'memo')).toEqual({ memo: true });
    const inspector = readFileSync(resolve(__dirname, '../../../src/renderer/components/shell/Inspector.tsx'), 'utf8');
    expect(inspector).toContain('inspector-section-memo');
    expect(inspector).toContain('아이디어 메모');
    // TASK-226(DEC-336): 안내 문구가 "버튼을 누른 메모만 Head에게 전달"로 바뀌었다.
    expect(inspector).toContain('메모는 이 PC에만 저장되며, Head에게 보내기를 누른 메모만 Head에게 전달됩니다');
    expect(inspector).toContain('createImeGuard');
  });

  it('인스펙터 상단 목차 카드 섹션은 제거되고 진행 중·대기열 섹션이 분리된다', () => {
    const inspector = readFileSync(resolve(__dirname, '../../../src/renderer/components/shell/Inspector.tsx'), 'utf8');
    const css = readFileSync(resolve(__dirname, '../../../src/renderer/styles/layout.css'), 'utf8');
    expect(inspector).not.toContain('inspector-toc');
    expect(css).not.toContain('.inspector-toc');
    expect(inspector).toContain('inspector-section-active');
    expect(inspector).toContain('splitSessionQueue');
    const split = splitSessionQueue([
      { taskId: 'TASK-135', status: '진행 중' },
      { taskId: 'TASK-136', status: '발행됨' },
      { taskId: 'TASK-137', status: '보고수신' },
    ]);
    expect(split.active.map((i) => i.taskId)).toEqual(['TASK-135', 'TASK-137']);
    expect(split.waiting.map((i) => i.taskId)).toEqual(['TASK-136']);
  });
});
