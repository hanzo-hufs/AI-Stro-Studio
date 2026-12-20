/**
 * TASK-155(DEC-227 · Q-83:1 · Q-124:2): 인스펙터 아이디어 메모 로직 — 추가 · 빈값 거부 · 500자 상한 · 토글 · 삭제 ·
 * 손상 JSON 복구 · 프로젝트별 분리 · AI 비연동(로컬 저장소 전용).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addIdeaMemo,
  deleteIdeaMemo,
  editIdeaMemo,
  IDEA_MEMO_MAX_ITEMS,
  IDEA_MEMO_MAX_TEXT,
  IDEA_MEMO_STORAGE_KEY,
  loadIdeaMemos,
  loadIdeaMemoStore,
  markIdeaMemoSent,
  memosForProject,
  normalizeIdeaMemoText,
  serializeIdeaMemos,
  serializeIdeaMemoStore,
  toggleIdeaMemo,
  updateProjectMemos,
  type IdeaMemo,
} from '../../../src/renderer/logic/idea-memo';

const src = (p: string) => readFileSync(resolve(__dirname, '../../../src/renderer', p), 'utf8');

describe('REQ-1 아이디어 메모 순수 함수', () => {
  it('저장 키와 상한 상수는 지시서와 일치한다', () => {
    expect(IDEA_MEMO_STORAGE_KEY).toBe('ai-stro.idea-memo.v1');
    // TASK-226(DEC-336): 한 줄 입력 → 여러 줄 메모로 바뀌며 글자 상한을 500 → 2000으로 올렸다.
    expect(IDEA_MEMO_MAX_TEXT).toBe(2000);
    expect(IDEA_MEMO_MAX_ITEMS).toBe(200);
  });

  it('addIdeaMemo는 앞뒤 공백을 다듬어 맨 앞에 추가하고 id·done·createdAt을 만든다', () => {
    const now = '2026-12-17T03:00:00.000Z';
    const first = addIdeaMemo([], '  새 오피스 동선 제안  ', now);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ text: '새 오피스 동선 제안', done: false, createdAt: now });
    expect(first[0]?.id).toBeTruthy();

    const second = addIdeaMemo(first, '두 번째 메모', now);
    expect(second).toHaveLength(2);
    expect(second[0]?.text).toBe('두 번째 메모');
    expect(second[1]?.text).toBe('새 오피스 동선 제안');
    // 같은 시각에 추가해도 ID가 겹치지 않는다.
    expect(second[0]?.id).not.toBe(second[1]?.id);
  });

  it('빈 문자열·공백만 있는 입력은 추가하지 않고 원본 배열을 그대로 돌려준다', () => {
    const items: readonly IdeaMemo[] = [];
    expect(addIdeaMemo(items, '')).toBe(items);
    expect(addIdeaMemo(items, '   \n\t  ')).toBe(items);
  });

  it('2000자를 넘으면 2000자로 자르고, 정확히 2000자는 그대로 둔다(TASK-226 상한 상향 · 줄바꿈 보존)', () => {
    expect(normalizeIdeaMemoText('a'.repeat(2000))).toBe('a'.repeat(2000));
    expect(normalizeIdeaMemoText('a'.repeat(2560))).toHaveLength(2000);
    const long = addIdeaMemo([], '가'.repeat(2700), 1);
    expect(long[0]?.text).toHaveLength(2000);
    // 예전 상한 500자보다 긴 메모도 그대로 보존되고 줄바꿈은 유지된다.
    const multi = addIdeaMemo([], '첫 줄\n둘째 줄\n\n셋째 줄', 2);
    expect(multi[0]?.text).toBe('첫 줄\n둘째 줄\n\n셋째 줄');
  });

  it('최대 200건을 넘기면 더 추가하지 않는다', () => {
    let items: readonly IdeaMemo[] = [];
    for (let i = 0; i < IDEA_MEMO_MAX_ITEMS; i += 1) items = addIdeaMemo(items, `메모 ${i}`, 1000 + i);
    expect(items).toHaveLength(IDEA_MEMO_MAX_ITEMS);
    const overflow = addIdeaMemo(items, '201번째', 9999);
    expect(overflow).toBe(items);
  });

  it('toggleIdeaMemo는 지정한 ID의 완료만 뒤집고 없는 ID면 원본을 돌려준다', () => {
    const items = addIdeaMemo(addIdeaMemo([], 'A', 1), 'B', 2);
    const target = items[0]!;
    const other = items[1]!;
    const toggled = toggleIdeaMemo(items, target.id);
    expect(toggled.find((m) => m.id === target.id)?.done).toBe(true);
    expect(toggled.find((m) => m.id === other.id)?.done).toBe(false);
    expect(toggleIdeaMemo(toggled, target.id).find((m) => m.id === target.id)?.done).toBe(false);
    expect(toggleIdeaMemo(items, '없는-id')).toBe(items);
  });

  it('deleteIdeaMemo는 지정한 ID만 지우고 없는 ID면 원본을 돌려준다', () => {
    const items = addIdeaMemo(addIdeaMemo([], 'A', 1), 'B', 2);
    const target = items[0]!;
    const deleted = deleteIdeaMemo(items, target.id);
    expect(deleted).toHaveLength(1);
    expect(deleted.some((m) => m.id === target.id)).toBe(false);
    expect(deleteIdeaMemo(items, '없는-id')).toBe(items);
  });

  it('editIdeaMemo는 줄바꿈을 보존하고 앞뒤 공백을 정리하며 done·createdAt·sentAt을 유지한다', () => {
    const items = addIdeaMemo([], '  원본  ', '2026-12-19T00:00:00.000Z');
    const done = toggleIdeaMemo(items, items[0]!.id);
    const sent = markIdeaMemoSent(done, done[0]!.id, '2026-12-19T01:00:00.000Z');
    const target = sent[0]!;
    const edited = editIdeaMemo(sent, target.id, '  첫 줄\n둘째 줄\n\n  들여쓴 셋째 줄  ');
    expect(edited).not.toBe(sent);
    expect(edited[0]).toEqual({
      id: target.id,
      text: '첫 줄\n둘째 줄\n\n  들여쓴 셋째 줄',
      done: true,
      createdAt: target.createdAt,
      sentAt: target.sentAt,
    });
    expect(edited[0]?.done).toBe(true);
    expect(edited[0]?.createdAt).toBe(target.createdAt);
    expect(edited[0]?.sentAt).toBe(target.sentAt);
  });

  it('editIdeaMemo는 빈 문자열·공백만 입력하면 원본 배열 참조를 유지한다', () => {
    const items = addIdeaMemo([], '원본', 1);
    expect(editIdeaMemo(items, items[0]!.id, '')).toBe(items);
    expect(editIdeaMemo(items, items[0]!.id, '   \n\t  ')).toBe(items);
  });

  it('editIdeaMemo는 없는 ID·동일 문구면 원본 배열 참조를 유지한다', () => {
    const items = addIdeaMemo([], '같은 문구', 1);
    expect(editIdeaMemo(items, '없는-id', '다른 문구')).toBe(items);
    expect(editIdeaMemo(items, items[0]!.id, '같은 문구')).toBe(items);
    expect(editIdeaMemo(items, items[0]!.id, '  같은 문구  ')).toBe(items);
  });

  it('editIdeaMemo는 2000자를 넘으면 절단한다', () => {
    const items = addIdeaMemo([], '짧음', 1);
    const edited = editIdeaMemo(items, items[0]!.id, '가'.repeat(2500));
    expect(edited).not.toBe(items);
    expect(edited[0]?.text).toHaveLength(2000);
    expect(edited[0]?.id).toBe(items[0]!.id);
  });

  it('직렬화 → 복구 왕복이 같고, 손상 JSON·비배열·이상 항목은 안전하게 복구한다', () => {
    const items = addIdeaMemo(addIdeaMemo([], '첫 메모', '2026-12-17T00:00:00Z'), '둘째 메모', '2026-12-17T01:00:00Z');
    expect(loadIdeaMemos(serializeIdeaMemos(items))).toEqual(items);
    expect(loadIdeaMemos('{broken')).toEqual([]);
    expect(loadIdeaMemos('{"not":"array"}')).toEqual([]);
    expect(loadIdeaMemos(null)).toEqual([]);
    expect(loadIdeaMemos('')).toEqual([]);
    const mixed = JSON.stringify([
      { id: 'ok-1', text: '  살아남음  ', done: true, createdAt: '2026-12-17T00:00:00Z' },
      { id: 'bad-text', text: 42 },
      { id: 'empty', text: '   ' },
      null,
      { id: 'ok-1', text: '중복 ID' },
      { text: 'ID 없음' },
    ]);
    const loaded = loadIdeaMemos(mixed);
    expect(loaded).toHaveLength(2);
    expect(loaded[0]).toMatchObject({ id: 'ok-1', text: '살아남음', done: true });
    expect(loaded[1]?.id).toBeTruthy();
  });

  it('프로젝트 ID별 저장소를 분리 보관하고 빈 목록이 되면 항목을 제거한다', () => {
    let store = loadIdeaMemoStore(null);
    expect(store).toEqual({});
    const p1 = addIdeaMemo([], '프로젝트 1 메모', 1);
    const p2 = addIdeaMemo([], '프로젝트 2 메모', 2);
    store = updateProjectMemos(store, 'p1', p1);
    store = updateProjectMemos(store, 'p2', p2);
    expect(memosForProject(store, 'p1').map((m) => m.text)).toEqual(['프로젝트 1 메모']);
    expect(memosForProject(store, 'p2').map((m) => m.text)).toEqual(['프로젝트 2 메모']);
    expect(memosForProject(store, '없는프로젝트')).toEqual([]);
    const roundTrip = loadIdeaMemoStore(serializeIdeaMemoStore(store));
    expect(roundTrip).toEqual(store);
    expect(loadIdeaMemoStore('{broken')).toEqual({});
    store = updateProjectMemos(store, 'p1', []);
    expect('p1' in store).toBe(false);
    expect(memosForProject(store, 'p2')).toHaveLength(1);
  });
});

describe('REQ-1 저장소 경계(로컬 저장 + TASK-226 DEC-336 버튼 전송만) 정적 확인', () => {
  it('idea-memo.ts는 저장·IPC·네트워크·파일 API를 직접 쓰지 않는다', () => {
    const source = src('logic/idea-memo.ts');
    expect(source).not.toMatch(/\b(ipc|invoke|fetch|XMLHttpRequest|WebSocket|sendBeacon)\b/);
    expect(source).not.toMatch(/\b(require|import)\b.*\b(fs|node:fs|electron|bridge|useStudio)\b/);
  });

  it('Inspector.tsx의 메모 섹션은 localStorage 키만 직접 쓰고 IPC/브리지를 직접 부르지 않는다(전달은 부모 콜백만)', () => {
    const inspector = src('components/shell/Inspector.tsx');
    expect(inspector).toContain('IDEA_MEMO_STORAGE_KEY');
    expect(inspector).toContain('window.localStorage.getItem(IDEA_MEMO_STORAGE_KEY)');
    expect(inspector).toContain('window.localStorage.setItem(IDEA_MEMO_STORAGE_KEY');
    // TASK-226(DEC-336): "앱 로컬 전용 · AI 비연동" 문구를 새 안내 문구로 바꿨다(버튼을 누른 메모만 전달).
    expect(inspector).not.toContain('앱 로컬 전용 · AI 비연동');
    expect(inspector).toContain('메모는 이 PC에만 저장되며, Head에게 보내기를 누른 메모만 Head에게 전달됩니다');
    // 메모 관련 코드에 IPC 호출을 직접 추가하지 않는다 — Head 전달은 부모(Studio)가 넘긴 onSendMemoToHead 콜백만 쓴다.
    const memoStart = inspector.indexOf('id="inspector-section-memo"');
    expect(memoStart).toBeGreaterThan(-1);
    const memoBlock = inspector.slice(inspector.indexOf('const [memoStore')).concat(inspector.slice(memoStart));
    expect(memoBlock).not.toMatch(/ipc\.invoke|getIpc\(|invoke\(/);
    expect(memoBlock).not.toMatch(/data\.sendChat|useStudio/);
    expect(inspector).toContain('onSendMemoToHead');
  });
});
