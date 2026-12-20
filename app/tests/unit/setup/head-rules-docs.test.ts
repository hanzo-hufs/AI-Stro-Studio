/**
 * TASK-069 REQ-3 (DEC-80): 새 프로젝트에 Head 고정 규칙 원문(`_ai_hub/00_plan/HEAD_RULES.md`)을 만들고,
 * START.md §3·Head 역할 문서가 R1~R4와 R4 질문 형식을 따르게 한다. Body 지침은 바꾸지 않는다.
 */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectCreateRequest } from '../../../contracts/ipc-channels';
import { HEAD_RULES_SHA256, HEAD_RULES_TEXT, sha256 } from '../../../src/main/head-rules';
import { createProjectService } from '../../../src/main/setup/bootstrap';
import { initialDocuments, initialRootDocuments } from '../../../src/main/setup/project-documents';

const request = (dirPath: string): ProjectCreateRequest => ({
  mode: 'new', name: 'Budget Board', dirPath, initGit: false, kitVersion: '4.0.0',
  plans: { claude: 'max', codex: 'plus', gemini: 'disabled' }, orgPreset: 'B',
  topic: '팀별 예산과 월별 손익을 보는 대시보드',
  roles: [
    { rank: 'Head', dept: 'PM·아키텍처 지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
    { rank: 'Body', dept: '백엔드·인프라', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
  ],
});

const REFERENCE = '_ai_hub/00_plan/HEAD_RULES.md';

describe('새 프로젝트의 Head 고정 규칙 문서', () => {
  it('initialDocuments가 HEAD_RULES.md를 고정본 원문 그대로 만든다(해시 일치·LF·BOM 없음)', () => {
    const docs = initialDocuments(request('C:\\work\\budget'));
    expect(Object.keys(docs).sort()).toEqual(['AI_CAPABILITIES.md', 'DECISION_LOG.md', 'HEAD_PLAYBOOK.md', 'HEAD_RULES.md', 'ROSTER.md', 'STATUS.md']);
    const rules = docs['HEAD_RULES.md'];
    expect(rules).toBe(HEAD_RULES_TEXT);
    expect(sha256(rules)).toBe(HEAD_RULES_SHA256);
    expect(rules.includes('\r')).toBe(false);
    expect(rules.charCodeAt(0)).not.toBe(0xfeff);
  });

  it('실제 프로젝트 생성이 디스크에 바이트 동일한 HEAD_RULES.md를 쓴다', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'ai-stro-headrules-'));
    try {
      const folder = path.join(tmp, 'budget');
      const service = createProjectService({ registryPath: path.join(tmp, 'projects.json'), now: () => 0 });
      const created = await service.create(request(folder));
      expect(created.ok, JSON.stringify(created)).toBe(true);
      const onDisk = await readFile(path.join(folder, '_ai_hub', '00_plan', 'HEAD_RULES.md'));
      expect(onDisk.equals(Buffer.from(HEAD_RULES_TEXT, 'utf8'))).toBe(true);
      expect(sha256(onDisk)).toBe(HEAD_RULES_SHA256);
      expect(await readdir(path.join(folder, '_ai_hub', '00_plan'))).toContain('HEAD_RULES.md');
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('START.md §3은 HEAD_RULES.md 참조 한 줄과 R4 질문 형식(논안 + 1안·2안, 필요 시 추천안)을 쓴다', () => {
    const start = initialRootDocuments(request('C:\\work\\budget'))['START.md'];
    expect(start).toContain(REFERENCE);
    expect(start).toContain('R1~R4');
    for (const part of ['**논안**', '**1안**', '**2안**', '추천안']) expect(start).toContain(part);
    // 옛 형식(① 모호한 지점 ② 선택지 2~3안 ③ 추천안)은 대체됐다.
    expect(start).not.toContain('② 선택지 2~3안');
    expect(start).not.toContain('① 모호한 지점');
    // 한 번에 핵심 질문 3~5개 규칙·80% 인터뷰는 유지한다.
    expect(start).toContain('3~5');
    expect(start).toContain('80%');
  });

  it('Head 역할 문서는 HEAD_RULES.md를 따르고 쉬운 설명 원칙을 R4(논안 + 1안·2안)에 맞춘다', () => {
    const docs = initialRootDocuments(request('C:\\work\\budget'));
    const claude = docs['CLAUDE.md']; // 이 프로젝트의 Head
    expect(claude).toContain(REFERENCE);
    expect(claude).toContain('R1~R4');
    expect(claude).toContain('논안');
    expect(claude).toContain('1안·2안');
    expect(claude).not.toContain('③ 선택지+추천안');
  });

  it('Body 전용·배정 없는 AI 지침에는 Head 규칙을 넣지 않고 단일 보고 체계를 유지한다', () => {
    const docs = initialRootDocuments(request('C:\\work\\budget'));
    const gpt = docs['GPT.md']; // codex = Body만
    const gemini = docs['GEMINI.md']; // 배정 없음
    for (const doc of [gpt, gemini]) {
      expect(doc).not.toContain('HEAD_RULES');
      expect(doc).not.toContain('R1~R4');
    }
    expect(gpt).toContain('단일 보고 체계');
    expect(gpt).toContain('사용자에게 채팅으로 직접 묻지 말고');
  });
});
