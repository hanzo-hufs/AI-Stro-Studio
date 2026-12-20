/**
 * TASK-204 REQ-1·2·4 (`DEC-279` · `DEC-281` · `Q-180`~`187`): 브리핑 긴 도구 출력 절감과 필수 맥락 보존.
 * - 긴 과거 도구 입력·출력은 종료 코드·실패 항목·첫 오류·마지막 요약·원본 경로를 남기고 잡음은 줄인다.
 * - 짧은 출력·실행 중(중단) 도구 응답은 그대로 두고, 마스킹은 줄이기 전·후 모두 유지한다.
 * - 마지막 사용자 요청·미결 선택 카드(질문) 원문은 줄이지 않는다.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatTranscriptItem } from '../../../contracts/protocol-engine';
import { BRIEF_MAX_KIB, buildReturnBrief, buildTakeoverBrief, HANDOVER_BRIEF_MAX_BYTES, type HandoverBriefInput } from '../../../src/main/failover';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-brief204-'));
  dirs.push(root);
  const plan = path.join(root, '_ai_hub', '00_plan');
  await mkdir(plan, { recursive: true });
  await Promise.all([
    writeFile(path.join(plan, 'STATUS.md'), '| 작업 ID | 담당 AI | 제목 | 상태 |\n| :--- | :--- | :--- | :--- |\n| `TASK-901` | `claude` | 활성 작업 | `발행됨` |\n', 'utf8'),
    writeFile(path.join(plan, 'DECISION_LOG.md'), '| `DEC-1` | **결정 제목** | 본문 |\n', 'utf8'),
    writeFile(path.join(plan, 'ROSTER.md'), '| H-01 | [ 합성 : Gemini / Head ] | gemini | Head | 지휘실 | gemini-4-neon |\n', 'utf8'),
    writeFile(path.join(plan, 'CONTRACTS.md'), '- **등록부 리비전:** `rev-1`\n', 'utf8'),
  ]);
  return root;
}

function input(root: string, items: readonly ChatTranscriptItem[], over: Partial<HandoverBriefInput> = {}): HandoverBriefInput {
  return { projectRoot: root, originalCli: 'agy', actingCli: 'claude', originalRoleKey: 'role-0', actingRoleKey: 'head-acting:claude', recentItems: items, ...over };
}

const AT = '2026-12-18T00:00:00.000Z';
function user(id: string, text: string, turnId = id): ChatTranscriptItem {
  return { kind: 'user', id, at: AT, turnId, text, origin: 'user' };
}
function assistant(id: string, markdown: string, turnId = id): ChatTranscriptItem {
  return { kind: 'assistant', id, at: AT, turnId, markdown };
}
function tool(id: string, over: Partial<Extract<ChatTranscriptItem, { kind: 'tool' }>> = {}): Extract<ChatTranscriptItem, { kind: 'tool' }> {
  return { kind: 'tool', id, at: AT, turnId: id, toolKind: 'execute', name: 'Bash', title: 'npm test', input: '{"command":"npm test"}', status: 'completed', output: 'ok', exitCode: 0, changes: [], ...over };
}
const conversation = (brief: string) => brief.slice(brief.indexOf('## 최근 대화'));

describe('REQ-1 긴 도구 출력 절감', () => {
  const noisyOutput = `${Array.from({ length: 200 }, (_, i) => `line ${i} ${'noise '.repeat(20)}`).join('\n')}\nError: build failed at line 42\n${Array.from({ length: 60 }, (_, i) => `tail ${i}`).join('\n')}\nSummary: 12 tests failed, 3 files changed`;
  const longInput = JSON.stringify({ command: `npx vitest run ${'x'.repeat(4_000)}`, file_path: 'app/src/main/failover/brief-builder.ts' });

  it('긴 출력에서 종료 코드·첫 오류·마지막 요약이 남고 잡음은 줄어든다(Head·Body 공통)', async () => {
    const root = await project();
    const items = [
      user('u1', '테스트를 실행해 결과를 알려줘'),
      tool('t1', { status: 'failed', output: noisyOutput, exitCode: 1, input: longInput }),
      assistant('a1', '테스트가 실패했습니다.'),
    ];
    const head = await buildTakeoverBrief(input(root, items));
    const talk = conversation(head);
    const toolLine = talk.split('\n').find((line) => line.startsWith('[도구 Bash]'))!;
    expect(toolLine).toBeDefined();
    expect(toolLine).toContain('종료 코드 1');
    expect(toolLine).toContain('실패 항목(failed)');
    expect(toolLine).toContain('첫 오류: Error: build failed at line 42');
    expect(toolLine).toContain('마지막 요약: Summary: 12 tests failed, 3 files changed');
    expect(toolLine).toContain('원본 경로: app/src/main/failover/brief-builder.ts');
    expect(toolLine).not.toContain('noise noise noise');
    expect(toolLine.length).toBeLessThan(900);
    expect(talk).toContain('x'.repeat(10));
    expect(talk).not.toContain('x'.repeat(201));

    const body = await buildTakeoverBrief(input(root, items, {
      scope: 'Body', originalRoleKey: 'role-1', actingRoleKey: 'body-acting:role-1:claude',
      activeTaskId: 'TASK-001', originalReportPath: '_ai_hub/codex/reports/TASK-001_report.md', taskSummary: '요약', gitStatusShort: ' M a.ts',
    }));
    expect(bytes(body)).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
    expect(body).toContain('종료 코드 1');
    expect(body).toContain('첫 오류: Error: build failed at line 42');
    expect(body).toContain('마지막 요약: Summary: 12 tests failed, 3 files changed');
    expect(body).not.toContain('noise noise noise');
  });

  it('짧은 출력은 불변이다(같은 미리보기, 종료 코드 표시 없음)', async () => {
    const root = await project();
    const out = 'all green\n6 passed';
    const items = [user('u1', '짧은 명령'), tool('t1', { output: out, input: '{"command":"ls"}', exitCode: 0 })];
    const head = await buildTakeoverBrief(input(root, items));
    const toolLine = conversation(head).split('\n').find((line) => line.startsWith('[도구 Bash]'))!;
    expect(toolLine).toBe('[도구 Bash] npm test (completed) 입력: {"command":"ls"} 출력: all green 6 passed');
    const body = await buildTakeoverBrief(input(root, items, {
      scope: 'Body', originalRoleKey: 'role-1', actingRoleKey: 'body-acting:role-1:claude',
      activeTaskId: 'TASK-001', originalReportPath: '_ai_hub/codex/reports/TASK-001_report.md', taskSummary: '요약',
    }));
    expect(body).toContain('[도구 Bash] npm test\n입력: {"command":"ls"}\n출력: all green\n6 passed');
    expect(body).not.toContain('원문');
  });

  it('상한(PREVIEW_RAW_CHARS) 이내라도 오류 신호가 미리보기 밖 뒤쪽에 있으면 보존한다', async () => {
    const root = await project();
    const output = `${'a'.repeat(1_500)}\nboom: Traceback (most recent call last)`;
    expect(output.length).toBeLessThan(2_000);
    const brief = await buildTakeoverBrief(input(root, [user('u1', '확인'), tool('t1', { output, exitCode: 0 })]));
    const line = conversation(brief).split('\n').find((entry) => entry.startsWith('[도구 Bash]'))!;
    expect(line).toContain('첫 오류: boom: Traceback');
    expect(line).not.toContain('a'.repeat(201));
    // 오류 신호가 없고 짧으면 기존 미리보기 그대로.
    const quiet = await buildTakeoverBrief(input(root, [user('u1', '확인'), tool('t1', { output: `${'b'.repeat(1_500)} 끝`, exitCode: 0 })]));
    expect(conversation(quiet)).not.toContain('첫 오류');
  });

  it('현재 실행 중(interrupted) 도구 응답은 절감하지 않고 기존 미리보기 그대로 둔다', async () => {
    const root = await project();
    const items = [user('u1', '작업 중'), tool('t1', { status: 'interrupted', output: noisyOutput, input: longInput, exitCode: null })];
    const brief = await buildTakeoverBrief(input(root, items));
    const line = conversation(brief).split('\n').find((entry) => entry.startsWith('[도구 Bash]'))!;
    expect(line).toContain('(interrupted)');
    expect(line).not.toContain('첫 오류');
    expect(line).not.toContain('실패 항목');
    const body = await buildTakeoverBrief(input(root, items, {
      scope: 'Body', originalRoleKey: 'role-1', actingRoleKey: 'body-acting:role-1:claude',
      activeTaskId: 'TASK-001', originalReportPath: '_ai_hub/codex/reports/TASK-001_report.md', taskSummary: '요약',
    }));
    // Body 는 상한 안에서 원문을 그대로 싣되, 중단 응답은 요약 표시로 바꾸지 않는다.
    expect(body).not.toContain('첫 오류:');
    expect(body).not.toContain('실패 항목');
  });

  it('줄이기 전·후 모두 비밀 값을 마스킹한다(오류 줄·입력·요약 뒤 토큰, 개인 키)', async () => {
    const root = await project();
    const secret = `sk-${'abcdefghijklmnop'}`;
    const output = `${'noise '.repeat(600)}\nError: auth failed token=supersecretvalue ${secret}\n${'tail '.repeat(200)} done`;
    const inputText = JSON.stringify({ command: `curl -H "Authorization: Bearer ${secret}" ${'z'.repeat(2_500)}` });
    const brief = await buildTakeoverBrief(input(root, [user('u1', '확인'), tool('t1', { output, status: 'failed', exitCode: 1, input: inputText })]));
    expect(brief).not.toContain(secret);
    expect(brief).not.toContain('supersecretvalue');
    expect(brief).toContain('첫 오류:');
    expect(brief).toContain('[비밀값 마스킹]');
    const key = '-----BEGIN RSA PRIVATE KEY-----\nsynthetic\n-----END RSA PRIVATE KEY-----';
    const withKey = `${'noise '.repeat(600)}\nError: ${key}\nend`;
    const brief2 = await buildTakeoverBrief(input(root, [user('u1', '확인'), tool('t1', { output: withKey, status: 'failed', exitCode: 1 })]));
    expect(brief2).not.toContain('synthetic');
    expect(brief2).toContain('[비밀값 마스킹]');
  });
});

describe('REQ-2 필수 맥락 보존', () => {
  it('마지막 사용자 요청 원문과 미결 선택 카드(질문) 원문은 줄이지 않는다(Head)', async () => {
    const root = await project();
    const choice = JSON.stringify({
      title: 'Q-205: 브리핑 절감 범위',
      options: [
        { id: 'A', label: 'A안: 도구 출력만', value: 'Q-205 A안' },
        { id: 'B', label: 'B안: 대화 전체', value: 'Q-205 B안' },
      ],
    });
    const pendingMarkdown = `### 질문\n논안: 무엇을 줄일까요?\n1안: 도구 출력만\n2안: 대화 전체\n<!-- USER-CHOICE: ${choice} -->`;
    const exactRequest = `정확한 사용자 문구 보존 확인: ${'아주 긴 요청 문장입니다. '.repeat(40)}끝까지 그대로.`;
    const items = [
      user('u1', '이전 요청'),
      assistant('a1', '이전 응답'),
      user('u2', exactRequest),
      assistant('a2', pendingMarkdown),
    ];
    const brief = await buildTakeoverBrief(input(root, items));
    expect(brief).toContain(exactRequest.trim());
    expect(brief).toContain('논안: 무엇을 줄일까요?');
    expect(brief).toContain('<!-- USER-CHOICE:');
    // 같은 내용이 대화와 필수 맥락 블록에 중복으로 들어가지 않는다.
    expect(brief.split(exactRequest.trim())).toHaveLength(2);
  });

  it('사용자 답 뒤의 선택 카드(이미 답한 질문)는 미결이 아니므로 필수 맥락 블록을 만들지 않는다', async () => {
    const root = await project();
    const choice = JSON.stringify({ title: 'Q-1: 결정', options: [{ id: 'A', label: 'A안', value: 'Q-1 A안' }] });
    const answered = assistant('a1', `질문\n<!-- USER-CHOICE: ${choice} -->`);
    const brief = await buildTakeoverBrief(input(root, [user('u1', '시작'), answered, user('u2', 'Q-1 A안')]));
    expect(brief).not.toContain('## 필수 맥락');
    expect(conversation(brief)).toContain('Q-1 A안');
  });

  it('마지막 사용자 요청이 예산·상한으로 잘려도 보존되고 브리핑은 상한 이내다(Head·복귀)', async () => {
    const root = await project();
    const huge = `시작문장 ${'가'.repeat(40_000)} 끝문장`;
    const items = [user('u1', '이전'), assistant('a1', `이전 응답 ${'나'.repeat(30_000)}`), user('u2', huge)];
    for (const builder of [buildTakeoverBrief, buildReturnBrief]) {
      const brief = await builder(input(root, items));
      expect(bytes(brief)).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
      expect(brief).toContain('시작문장');
      expect(brief).toContain('끝문장');
      expect(brief).toContain('마지막 사용자 요청');
    }
  });

  it('선택 카드 마커가 깨진 일반 글은 미결 질문으로 잘못 잡지 않는다', async () => {
    const root = await project();
    const brief = await buildTakeoverBrief(input(root, [user('u1', '질문'), assistant('a1', '설명 `USER-CHOICE:` 언급만 있음')]));
    expect(brief).not.toContain('미결 질문');
  });
});

describe('REQ-4 절감량 대표 사례(전후 글자 수·바이트)', () => {
  it('같은 입력에서 도구 출력 절감 전후 규모를 비교해 보고할 수 있다', async () => {
    const root = await project();
    const longOut = `${Array.from({ length: 120 }, (_, i) => `line ${i} ${'noise '.repeat(12)}`).join('\n')}\nError: build failed at line 42\n${Array.from({ length: 30 }, (_, i) => `tail ${i}`).join('\n')}\nSummary: 12 tests failed, 3 files changed`;
    for (const [label, repeats, inputChars] of [['A', 8, 3_000], ['B', 1, 50], ['C', 3, 50]] as const) {
      const items: ChatTranscriptItem[] = [];
      for (let t = 0; t < 10; t += 1) {
        items.push(user(`u${t}`, `사용자 요청 ${t}: 로그를 확인해 주세요`));
        items.push(tool(`t${t}`, { turnId: `u${t}`, status: 'failed', output: longOut.repeat(repeats), exitCode: 1, input: `{"command":"npx vitest run ${'x'.repeat(inputChars)}"}` }));
        items.push(assistant(`a${t}`, `응답 ${t}: 실패 원인을 정리했습니다.`, `u${t}`));
      }
      const head = await buildTakeoverBrief(input(root, items));
      const body = await buildTakeoverBrief(input(root, items, {
        scope: 'Body', originalRoleKey: 'role-1', actingRoleKey: 'body-acting:role-1:claude',
        activeTaskId: 'TASK-001', originalReportPath: '_ai_hub/codex/reports/TASK-001_report.md', taskSummary: '요약', gitStatusShort: ' M a.ts',
      }));
      expect(head).not.toContain('noise noise noise');
      expect(head).toContain('종료 코드 1');
      expect(bytes(head)).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
      expect(body).not.toContain('noise noise noise');
      expect(body).toContain('실패 항목(failed)');
      console.log(`TASK204_SAVINGS_${label}`, JSON.stringify({ rawOutputChars: longOut.length * repeats, rawBody: longOut.length * repeats * 10, headChars: head.length, headBytes: bytes(head), bodyChars: body.length, bodyBytes: bytes(body), truncated: body.includes(`상한에 따라 절삭됨`), briefMaxKib: BRIEF_MAX_KIB }));
    }
    // 대표 사례 D: 작업 없는 Body(작업 정보 없음 + 10턴 도구 포함 대화) — 절감 후 짧은 브리핑.
    const idleItems: ChatTranscriptItem[] = [];
    for (let t = 0; t < 10; t += 1) {
      idleItems.push(user(`i${t}`, `요청 ${t}`));
      idleItems.push(tool(`it${t}`, { turnId: `i${t}`, status: 'failed', output: longOut.repeat(3), exitCode: 1, input: '{"command":"npm test"}' }));
    }
    const idle = await buildTakeoverBrief(input(root, idleItems, {
      scope: 'Body', originalRoleKey: 'role-1', actingRoleKey: 'body-acting:role-1:claude',
    }));
    expect(idle).toContain('## 현재 배정된 작업 없음');
    expect(bytes(idle)).toBeLessThanOrEqual(HANDOVER_BRIEF_MAX_BYTES);
    console.log('TASK204_SAVINGS_D', JSON.stringify({ rawOutputChars: longOut.length * 3 * 10, idleChars: idle.length, idleBytes: bytes(idle), truncated: idle.includes('상한에 따라 절삭됨') }));
  });
});
