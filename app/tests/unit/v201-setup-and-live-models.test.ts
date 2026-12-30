import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PersonalPlansConfig } from '../../contracts/ipc-channels';
import { needsChoiceMarker } from '../../src/main/ipc/choice-marker-guard';
import { createDynamicModelCatalog, formatModelDisplayName, resolveActiveCliModel } from '../../src/main/models/dynamic-catalog';
import { probeDeepSeekLiveModels, probeDeepSeekModelEntries } from '../../src/main/models/provider-probes';
import { ingestSetupAttachments } from '../../src/main/setup-session/attachments';
import { applyAiExtractedInterview, emptyAxes, emptyPlanSummary } from '../../src/main/setup-session/interview';
import { createSetupSession } from '../../src/main/setup-session/session';

const tempDirs: string[] = [];
async function tempDirectory() {
  const dir = await mkdtemp(path.join(tmpdir(), 'ai-stro-v201-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

const setup = (topic?: string) => createSetupSession({
  projectName: '일기',
  plans: {} as PersonalPlansConfig,
  topic,
});
const encoded = (text: string) => Buffer.from(text).toString('base64');

describe('Set-UP 인터뷰', () => {
  it('목표와 핵심 동작만으로 요약 검토에 들어간다', () => {
    const state = setup().recordInterviewAnswer([
      '## 목표', '매일의 관찰을 정리해서 지난 기록을 다시 찾아볼 수 있는 일기를 만들고 싶어요.',
      '## 핵심 기능', '1. 관찰 날짜와 사진을 저장합니다', '2. 날짜별 기록을 검색합니다',
    ].join('\n')).state;
    expect(state.phase).toBe('plan-review');
    expect(state.interview.clarityPct).toBeGreaterThanOrEqual(80);
    expect(state.interview.lastQuestion).toBeNull();
    expect(state.interview.planDraft).toMatchObject({
      audience: '', stackAndConstraints: '', outOfScope: '',
      mvpFeatures: ['관찰 날짜와 사진을 저장합니다', '날짜별 기록을 검색합니다'],
    });
  });

  it('목표만 받으면 핵심 기능을 묻고, 직접 언급된 부가 정보를 합친다', () => {
    const session = setup('관찰 일기를 만들고 싶어요');
    expect(session.getState().interview.clarityPct).toBe(50);
    expect(session.nextInterviewQuestion()).toContain('핵심 기능');
    const result = session.recordInterviewAnswer('핵심 기능: 사진 저장\n대상: 학생\n기술 스택: SQLite\n제외 범위: 로그인');
    expect(result.state.interview.planDraft).toMatchObject({
      audience: '학생', stackAndConstraints: 'SQLite', outOfScope: '로그인', mvpFeatures: ['사진 저장'],
    });
    expect(result.state.phase).toBe('plan-review');
    expect(session.nextInterviewQuestion()).toBeNull();
  });

  it('라벨 없이 여러 문장으로 설명해도 목표와 동작을 한 번에 인식한다', () => {
    const state = setup([
      '여행 중에 적은 생각을 한곳에 모아서 다음 여행을 준비할 때 다시 살펴볼 수 있는 도구를 만들고 싶어요.',
      '사진을 저장하면 날짜별로 묶어서 보여 줍니다.',
      '같은 장소에서 작성한 기록을 한 화면에 모아 줍니다.',
    ].join(' ')).getState();
    expect(state.phase).toBe('plan-review');
    expect(state.interview.planDraft).toMatchObject({
      audience: '', stackAndConstraints: '', outOfScope: '',
      mvpFeatures: ['사진을 저장하면 날짜별로 묶어서 보여 줍니다', '같은 장소에서 작성한 기록을 한 화면에 모아 줍니다'],
    });
  });

  it('AI 추출값을 기존 요약에 순수 병합한다', () => {
    const original = emptyPlanSummary();
    const updated = applyAiExtractedInterview(original, emptyAxes(), { goal: '일기', mvpFeatures: ['사진 저장'] });
    expect(updated.axes).toMatchObject({ goal: true, mvpFeatures: true });
    expect(original.mvpFeatures).toEqual([]);
  });

  it('첨부를 복사하고 이름 충돌을 해결하며 문서 본문과 경로를 세션에 반영한다', async () => {
    const projectDir = await tempDirectory();
    const goal = '# 목표\n관찰 일기';
    const json = JSON.stringify({ mvpFeatures: ['사진 저장'], audience: '학생' });
    const attachments = await ingestSetupAttachments({ projectDir, files: [
      { name: 'plan.md', bytesBase64: encoded(goal) },
      { name: 'plan.md', bytesBase64: encoded('제외 범위: 로그인') },
      { name: 'options.json', bytesBase64: encoded(json) },
      { name: 'other.any', bytesBase64: encoded('raw') },
    ] });
    const references = ['plan.md', 'plan-2.md', 'options.json', 'other.any'].map((file) => 'docs/references/' + file);
    expect(attachments.map(({ relativePath }) => relativePath)).toEqual(references);
    expect(await readFile(path.join(projectDir, references[0]!), 'utf8')).toBe(goal);
    expect(attachments[2]?.extractedText).toBe(json);
    const session = createSetupSession({ projectName: '일기', plans: {} as PersonalPlansConfig, attachments });
    expect(session.getState().phase).toBe('plan-review');
    expect(session.getState().interview.planDraft).toMatchObject({
      goal: '관찰 일기', audience: '학생', mvpFeatures: ['사진 저장'], outOfScope: '로그인', referenceFiles: references,
    });
    expect(session.revisePlan('', attachments).state.interview.planDraft.referenceFiles).toEqual(references);
  });

  it('비밀 이름, 경로 탈출, 예약 장치, 심볼릭 링크를 거부한다', async () => {
    const projectDir = await tempDirectory();
    for (const name of ['.env', '.npmrc', '../plan.md', 'NUL.txt', 'client.pem']) {
      await expect(ingestSetupAttachments({ projectDir, files: [{ name, bytesBase64: encoded('x') }] })).rejects.toThrow();
    }
    const outside = await tempDirectory();
    await mkdir(path.join(projectDir, 'docs'));
    await symlink(outside, path.join(projectDir, 'docs', 'references'), 'junction');
    await expect(ingestSetupAttachments({
      projectDir, files: [{ name: 'plan.md', bytesBase64: encoded('x') }],
    })).rejects.toThrow();
  });
});

describe('실시간 모델 메타데이터', () => {
  it.each([
    ['claude-sonnet-6-0', 'Claude Sonnet 6.0'],
    ['gpt-6.5-codex', 'GPT-6.5 Codex'],
    ['gemini-5-pro', 'Gemini 5 Pro'],
    ['copilot-8-preview', 'Copilot 8 Preview'],
    ['deepseek-v5', 'DeepSeek V5'],
    ['grok-5.0', 'Grok 5.0'],
  ])('%s 표시명을 만든다', (id, displayName) => {
    expect(formatModelDisplayName(id)).toBe(displayName);
    expect(formatModelDisplayName(id, '\u0000 공식 표시명\n ')).toBe('공식 표시명');
  });

  it('DeepSeek 목록에서 유효한 모델과 공식 표시명을 추출한다', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({
      data: [{ id: 'deepseek-v5', name: 'DeepSeek V5 공식' }, { id: 'invalid id' }, { id: 'deepseek-v5' }],
    }));
    const options = { apiKey: 'mock-key', fetchImpl };
    expect(await probeDeepSeekLiveModels(options)).toEqual(['deepseek-v5']);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://api.deepseek.com/v1/models');
    expect(await probeDeepSeekModelEntries(options)).toEqual([{ id: 'deepseek-v5', displayName: 'DeepSeek V5 공식' }]);
    fetchImpl.mockRejectedValueOnce(new Error('timeout'));
    expect(await probeDeepSeekLiveModels(options)).toEqual([]);
  });

  it('수집 목록을 우선 반영하고 공식 이름을 캐시에서 복원한다', async () => {
    const userDataDir = await tempDirectory();
    const catalog = createDynamicModelCatalog({
      userDataDir, providerProbes: { copilot: async () => [{ id: 'gpt-6.5', displayName: 'Copilot GPT 6.5' }] },
    });
    await catalog.ingestProviderModels('copilot', ['gpt-6.2']);
    await catalog.refreshProviderModels('copilot');
    await catalog.ingestProviderModels('copilot', ['gpt-6.4']);
    expect(createDynamicModelCatalog({ userDataDir }).getSnapshot().providers.copilot).toMatchObject([
      { id: 'gpt-6.5', displayName: 'Copilot GPT 6.5' }, { id: 'gpt-6.4' },
    ]);
  });

  it('동일 계열 최신 버전만 고르고 등급 상승과 사용자 고정 변경을 차단한다', () => {
    const liveModels = ['claude-opus-9-0', 'claude-sonnet-6-2', 'claude-sonnet-6-10'];
    const input = { cli: 'claude' as const, requestedModel: 'claude-sonnet-5-5', liveModels };
    expect(resolveActiveCliModel(input)).toBe('claude-sonnet-6-10');
    expect(resolveActiveCliModel({ ...input, liveModels: ['claude-opus-9-0'] })).toBe(input.requestedModel);
    expect(resolveActiveCliModel({ ...input, pinnedByUser: true })).toBe(input.requestedModel);
    expect(resolveActiveCliModel({ ...input, requestedModel: 'auto' })).toBe('claude-sonnet-6-10');
    expect(resolveActiveCliModel({ cli: 'grok', requestedModel: 'grok-4.6', liveModels: ['grok-5.0'] })).toBe('grok-5.0');
    expect(resolveActiveCliModel({ cli: 'codex', requestedModel: 'gpt-6.2-sol', liveModels: ['gpt-6.5-sol'] })).toBe('gpt-6.5-sol');
  });
});

it.each(['안건', '선택지', 'Q-386'])('%s가 붙은 두 선택안의 누락된 마커를 감지한다', (subject) => {
  expect(needsChoiceMarker(subject + '\n1안: 가\n2안: 나')).toBe(true);
});
