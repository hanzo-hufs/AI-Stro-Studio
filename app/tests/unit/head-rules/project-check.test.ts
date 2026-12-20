/**
 * TASK-074 REQ-1 (DEC-86): 프로젝트의 HEAD_RULES.md를 고정본과 대조하는 재사용 함수.
 * 대행 취임 알림(지금)과 프로젝트 열 때 점검(추후 1안)이 같은 함수를 쓴다.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTakeoverBrief } from '../../../src/main/failover';
import { HEAD_RULES_MISMATCH_WARNING, HEAD_RULES_TEXT, checkProjectHeadRules } from '../../../src/main/head-rules';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function project(rules?: string | 'dir'): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-rulescheck-'));
  dirs.push(root);
  const plan = path.join(root, '_ai_hub', '00_plan');
  await mkdir(plan, { recursive: true });
  await Promise.all(['STATUS.md', 'DECISION_LOG.md', 'ROSTER.md', 'CONTRACTS.md'].map((name) => writeFile(path.join(plan, name), name, 'utf8')));
  if (rules === 'dir') await mkdir(path.join(plan, 'HEAD_RULES.md'));
  else if (rules !== undefined) await writeFile(path.join(plan, 'HEAD_RULES.md'), rules, 'utf8');
  return root;
}

describe('checkProjectHeadRules', () => {
  it('고정본과 같으면 ok', async () => {
    expect((await checkProjectHeadRules({ projectRoot: await project(HEAD_RULES_TEXT) })).status).toBe('ok');
  });

  it('줄바꿈(CRLF)만 다른 같은 내용도 ok', async () => {
    const result = await checkProjectHeadRules({ projectRoot: await project(HEAD_RULES_TEXT.replace(/\n/g, '\r\n')) });
    expect(result.status).toBe('ok');
  });

  it('한 글자만 바뀌어도 drift이고 변조된 내용은 결과에 담지 않는다', async () => {
    const tampered = HEAD_RULES_TEXT.replace('45% 이상', '46% 이상');
    const result = await checkProjectHeadRules({ projectRoot: await project(tampered) });
    expect(result.status).toBe('drift');
    expect(JSON.stringify(result)).not.toContain('46%');
    expect(result.detail.length).toBeGreaterThan(0);
  });

  it('HEAD_RULES.md가 폴더로 바뀌는 등 읽을 수 없으면 unreadable', async () => {
    expect((await checkProjectHeadRules({ projectRoot: await project('dir') })).status).toBe('unreadable');
  });

  it('파일이 없으면(이전 프로젝트) missing', async () => {
    expect((await checkProjectHeadRules({ projectRoot: await project() })).status).toBe('missing');
  });

  it('프로젝트 폴더 자체가 없어도 missing(예외 없음)', async () => {
    const root = path.join(os.tmpdir(), `aistro-nonexistent-${Date.now()}`);
    expect((await checkProjectHeadRules({ projectRoot: root })).status).toBe('missing');
  });

  it('내용을 직접 넘기면 파일을 읽지 않고 대조한다', async () => {
    expect((await checkProjectHeadRules({ content: HEAD_RULES_TEXT })).status).toBe('ok');
    expect((await checkProjectHeadRules({ content: '다른 내용' })).status).toBe('drift');
  });

  it('파일을 쓰거나 바꾸지 않는다(읽기 전용)', async () => {
    const root = await project('바뀐 규칙\n');
    await checkProjectHeadRules({ projectRoot: root });
    expect(await readFile(path.join(root, '_ai_hub', '00_plan', 'HEAD_RULES.md'), 'utf8')).toBe('바뀐 규칙\n');
  });
});

describe('brief-builder 경고 판정과 같은 의미', () => {
  const cases: { name: string; rules: string | 'dir' | undefined }[] = [
    { name: '정상', rules: HEAD_RULES_TEXT },
    { name: 'CRLF', rules: HEAD_RULES_TEXT.replace(/\n/g, '\r\n') },
    { name: '변조', rules: HEAD_RULES_TEXT.replace('45% 이상', '50% 이상') },
    { name: '읽기 불가', rules: 'dir' },
    { name: '파일 없음', rules: undefined },
  ];
  for (const { name, rules } of cases) {
    it(`${name}: 대조 함수가 경고 대상(drift·unreadable)이면 브리핑에도 경고가 붙는다`, async () => {
      const root = await project(rules);
      const { status } = await checkProjectHeadRules({ projectRoot: root });
      const brief = await buildTakeoverBrief({
        projectRoot: root, originalCli: 'agy', actingCli: 'claude', originalRoleKey: 'role-0', actingRoleKey: 'head-acting:claude', recentItems: [],
      });
      expect(brief.includes(HEAD_RULES_MISMATCH_WARNING)).toBe(status === 'drift' || status === 'unreadable');
    });
  }
});
