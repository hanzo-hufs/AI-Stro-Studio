/**
 * TASK-082: 배정 대기열에 올라간 지시서는 배정 컨펌 카드 목록(issued)에서 숨긴다.
 * 메인(dispatch-queue.ts)이 세션 대화에 남기는 알림 문구를 읽어 "지금 대기 중인 지시서"를 계산한다(순수 함수).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChatViewItem } from '../../../src/renderer/logic/chat-stream';
import {
  QUEUE_ADDED_PATTERN, QUEUE_FAILED_PATTERN, QUEUE_REMOVED_PATTERN, hideQueuedTasks, queuedTaskIds,
} from '../../../src/renderer/logic/queued-tasks';

let seq = 0;
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
const notice = (text: string, n: number, level: 'info' | 'warning' = 'info'): ChatViewItem => ({ kind: 'notice', id: `n${(seq += 1)}`, at: at(n), level, text });
const added = (id: string, n: number, pos = 2) => notice(`📥 ${id} 배정 대기열 ${pos}번째로 추가됨 (우선순위 보통) · 앞선 작업 대기`, n);
const failed = (id: string, n: number) => notice(`⚠ ${id} 배정 대기열 처리 실패 — 착수하지 못했습니다.`, n, 'warning');
const removed = (id: string, n: number) => notice(`⚠ ${id} 배정 대기열에서 제거됨 — 프로젝트를 닫았습니다.`, n, 'warning');
const user = (text: string, n: number, origin: 'user' | 'chain' = 'user'): ChatViewItem => ({ kind: 'user', id: `u${(seq += 1)}`, at: at(n), turnId: `t${seq}`, text, origin });
const ids = (items: readonly ChatViewItem[]) => [...queuedTaskIds(items)].sort();

describe('REQ-1 대기 중 집합 계산', () => {
  it('추가 알림이 있으면 대기 중이다', () => {
    expect(ids([added('TASK-010', 1)])).toEqual(['TASK-010']);
  });

  it('추가 뒤 제거 또는 실패면 대기 아님', () => {
    expect(ids([added('TASK-010', 1), removed('TASK-010', 2)])).toEqual([]);
    expect(ids([added('TASK-010', 1), failed('TASK-010', 2)])).toEqual([]);
  });

  it('제거 뒤 다시 추가되면 다시 대기 중(마지막 알림이 우선)', () => {
    expect(ids([added('TASK-010', 1), removed('TASK-010', 2), added('TASK-010', 3)])).toEqual(['TASK-010']);
  });

  it('같은 ID 반복 추가는 하나로 본다', () => {
    expect(ids([added('TASK-010', 1, 2), added('TASK-010', 2, 3)])).toEqual(['TASK-010']);
  });

  it('무관한 알림·일반 메시지·알림 없는 지시서는 변화 없음', () => {
    expect(ids([notice('모델을 전환했습니다', 1), user('안녕', 2)])).toEqual([]);
    expect(ids([added('TASK-010', 1), notice('모델을 전환했습니다', 2)])).toEqual(['TASK-010']);
    expect(ids([])).toEqual([]);
  });

  it('사용자 메시지로 가장한 같은 문구는 무시한다(알림 종류만 판별)', () => {
    expect(ids([user('📥 TASK-010 배정 대기열 2번째로 추가됨 (우선순위 보통)', 1)])).toEqual([]);
  });

  it('여러 세션의 항목을 합쳐도 시간순으로 마지막 알림이 우선한다(입력 순서와 무관)', () => {
    const sessionA = [added('TASK-010', 1), added('TASK-011', 5)];
    const sessionB = [removed('TASK-010', 3), removed('TASK-011', 2)];
    expect(ids([...sessionB, ...sessionA])).toEqual(['TASK-011']);
    expect(ids([...sessionA, ...sessionB])).toEqual(['TASK-011']);
  });

  it('같은 시각(ms)이면 입력 순서로, 시각이 잘못된 항목이 있어도 예외 없이 결정적으로 처리한다', () => {
    expect(ids([added('TASK-010', 1), removed('TASK-010', 1)])).toEqual([]);
    expect(ids([removed('TASK-010', 1), added('TASK-010', 1)])).toEqual(['TASK-010']);
    const broken: ChatViewItem = { kind: 'notice', id: 'nb', at: 'not-a-date', level: 'info', text: '📥 TASK-010 배정 대기열 2번째로 추가됨 (x)' };
    expect(ids([broken, removed('TASK-010', 5)])).toEqual([]);
    expect(ids([broken])).toEqual(['TASK-010']);
  });

  it('보완·인계 차수 ID(TASK-010-R1·-H1)도 구분한다', () => {
    expect(ids([added('TASK-010-R1', 1), added('TASK-010', 2), removed('TASK-010', 3)])).toEqual(['TASK-010-R1']);
  });
});

describe('REQ-2 시작되면 대기 아님(숨김만 담당, 되살리지 않음)', () => {
  it('대기열에 추가된 뒤 같은 세션에 `TASK-XXX 진행해`가 나타나면 대기 중이 아니다', () => {
    expect(ids([added('TASK-010', 1), user('TASK-010 진행해', 2)])).toEqual([]);
    expect(ids([added('TASK-010', 1), user('TASK-010 진행해', 2, 'chain')])).toEqual([]);
  });

  it('시작 메시지가 추가 알림보다 앞서면(이전 이력) 새 대기를 막지 않는다', () => {
    expect(ids([user('TASK-010 진행해', 1), added('TASK-010', 2)])).toEqual(['TASK-010']);
  });

  it('킥오프·인계 같은 다른 origin의 메시지는 대기 상태를 풀지 않는다', () => {
    const kickoff: ChatViewItem = { kind: 'user', id: 'k1', at: at(2), turnId: 'tk', text: 'TASK-010 진행해', origin: 'kickoff' };
    const handover: ChatViewItem = { kind: 'user', id: 'h1', at: at(3), turnId: 'th', text: 'TASK-010 진행해', origin: 'handover' };
    expect(ids([added('TASK-010', 1), kickoff, handover])).toEqual(['TASK-010']);
  });

  it('다른 지시서의 시작 메시지는 영향 없음', () => {
    expect(ids([added('TASK-010', 1), user('TASK-011 진행해', 2)])).toEqual(['TASK-010']);
  });
});

describe('REQ-3 issued에서 대기 중 지시서만 걸러낸다', () => {
  const issued = [
    { taskId: 'TASK-010', ai: 'claude', recommendedModel: null, size: 'M' },
    { taskId: 'TASK-011', ai: 'codex', recommendedModel: null, size: 'S' },
  ] as const;

  it('대기 중인 지시서는 빠지고 나머지는 그대로(순서 유지)', () => {
    expect(hideQueuedTasks(issued, [added('TASK-010', 1)]).map((t) => t.taskId)).toEqual(['TASK-011']);
  });

  it('알림이 없으면(이력 절삭 포함) 원래 목록과 같은 객체를 돌려준다(카드가 그대로 보임)', () => {
    expect(hideQueuedTasks(issued, [])).toBe(issued);
    expect(hideQueuedTasks(issued, [notice('무관', 1)])).toBe(issued);
  });

  it('필터만 한다: 목록에 없던 지시서를 새로 만들지 않는다', () => {
    const out = hideQueuedTasks(issued, [added('TASK-999', 1)]);
    expect(out.map((t) => t.taskId)).toEqual(['TASK-010', 'TASK-011']);
  });
});

describe('REQ-4 메인(dispatch-queue.ts)의 알림 문구와 연결 고정', () => {
  const source = () => readFileSync(resolve(__dirname, '../../../src/main/ipc/dispatch-queue.ts'), 'utf8');

  it('소스에 세 알림 문구의 고정 부분이 그대로 있다', () => {
    const text = source();
    expect(text).toMatch(/📥 \$\{item\.taskId\} 배정 대기열 \$\{position\}번째로 추가됨/);
    expect(text).toContain('배정 대기열 처리 실패');
    expect(text).toContain('배정 대기열에서 제거됨');
  });

  it('렌더러 패턴이 메인 소스의 실제 문구(템플릿을 채운 예)와 맞는다', () => {
    const text = source();
    const sample = (template: RegExp, fill: (m: RegExpMatchArray) => string) => {
      const m = text.match(template);
      expect(m, String(template)).not.toBeNull();
      return fill(m as RegExpMatchArray);
    };
    const addedLine = sample(/`(📥 \$\{item\.taskId\} 배정 대기열 \$\{position\}번째로 추가됨[^`]*)`/, (m) => m[1]!.replace('${item.taskId}', 'TASK-123').replace('${position}', '3').replace(/\$\{[^}]+\}/g, ''));
    const failedLine = sample(/`(⚠ \$\{item\.taskId\} 배정 대기열 처리 실패[^`]*)`/, (m) => m[1]!.replace('${item.taskId}', 'TASK-123').replace(/\$\{[^}]+\}/g, 'x'));
    const removedLine = sample(/`(⚠ \$\{item\.taskId\} 배정 대기열에서 제거됨[^`]*)`/, (m) => m[1]!.replace('${item.taskId}', 'TASK-123').replace(/\$\{[^}]+\}/g, 'x'));
    expect(addedLine.match(QUEUE_ADDED_PATTERN)?.[1]).toBe('TASK-123');
    expect(failedLine.match(QUEUE_FAILED_PATTERN)?.[1]).toBe('TASK-123');
    expect(removedLine.match(QUEUE_REMOVED_PATTERN)?.[1]).toBe('TASK-123');
  });

  it('메인 문구가 바뀌면 연결 검사가 실패한다: 바뀐 소스에서는 위 검사의 문구 추출·고정 문구 확인이 모두 빗나간다(파일은 건드리지 않고 문자열 치환으로 확인)', () => {
    const mutated = source().replaceAll('배정 대기열에서 제거됨', '대기열에서 빠짐');
    // (1) 고정 문구 확인이 실패한다.
    expect(mutated).not.toContain('배정 대기열에서 제거됨');
    // (2) 템플릿을 채워 패턴과 맞춰 보는 검사가 문구를 찾지 못해 실패한다.
    expect(mutated.match(/`(⚠ \$\{item\.taskId\} 배정 대기열에서 제거됨[^`]*)`/)).toBeNull();
    // (3) 바뀐 문구의 알림은 렌더러가 인식하지 못해 대기 상태가 풀리지 않는다 — 그래서 이 연결을 테스트로 고정한다.
    expect(ids([added('TASK-010', 1), notice('⚠ TASK-010 대기열에서 빠짐 — x', 2, 'warning')])).toEqual(['TASK-010']);
    // 원본 소스는 그대로다.
    expect(source()).toContain('배정 대기열에서 제거됨');
  });
});

describe('구조: useStudio는 issued 노출값만 파생한다', () => {
  it('내부 상태·closed 처리·dismissIssued는 그대로이고 반환값만 hideQueuedTasks를 거친다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/data/useStudio.ts'), 'utf8');
    expect(src).toContain('hideQueuedTasks(');
    expect(src).toContain('const [issued, setIssued]');
    expect(src).toMatch(/dismissIssued = useCallback\(\(taskId: string\) => setIssued\(\(prev\) => prev\.filter/);
    expect(src).toMatch(/\n\s+issued: visibleIssued,/);
  });
});
