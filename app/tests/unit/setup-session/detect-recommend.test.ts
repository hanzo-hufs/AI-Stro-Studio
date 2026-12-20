/**
 * TASK-261 REQ-1: ROSTER.md 분기 + 6-AI 요금제 조합별 최고 성능 모델 추천.
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PersonalPlansConfig, SetupDiagnoseResult, SetupToolStatus } from '../../../contracts/ipc-channels';
import { needsSetupSession, recommendSetupModel } from '../../../src/main/setup-session';
import { SETUP_PLAN_MODELS, setupModelScore } from '../../../src/main/setup-session/catalog';

const scratch: string[] = [];
afterEach(async () => {
  const { rm } = await import('node:fs/promises');
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'setup-detect-'));
  scratch.push(dir);
  return dir;
}

const off: PersonalPlansConfig = {
  claude: 'disabled', codex: 'disabled', gemini: 'disabled', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled',
};

function plans(over: Partial<PersonalPlansConfig> = {}): PersonalPlansConfig {
  return { ...off, ...over };
}

function tool(id: SetupToolStatus['id'], installed: boolean, loggedIn: boolean | null = true): SetupToolStatus {
  return { id, installed, version: installed ? '1' : null, path: installed ? 'x' : null, supportsFreePlan: id !== 'claude', loggedIn, bundled: false, detail: null };
}

function diagnose(over: Partial<SetupDiagnoseResult> = {}, toolOver: Partial<Record<SetupToolStatus['id'], Partial<SetupToolStatus>>> = {}): SetupDiagnoseResult {
  const ids = ['git', 'node', 'claude', 'codex', 'agy', 'copilot'] as const;
  return {
    tools: ids.map((id) => ({ ...tool(id, true, id === 'git' || id === 'node' ? null : true), ...toolOver[id] })),
    readyForFreeStart: true,
    checkedAt: '2026-12-19T00:00:00.000Z',
    deepseek: { claudeInstalled: true, keyDetected: true },
    grok: { installed: true, version: '1.0.0' },
    ...over,
  };
}

describe('REQ-1 needsSetupSession', () => {
  it('ROSTER.md 파일이 있으면 false (기존 프로젝트 바로 입장)', async () => {
    const dir = await tempDir();
    await mkdir(path.join(dir, '_ai_hub', '00_plan'), { recursive: true });
    await writeFile(path.join(dir, '_ai_hub', '00_plan', 'ROSTER.md'), '# roster\n', 'utf8');
    expect(await needsSetupSession(dir)).toBe(false);
  });

  it('폴더가 비었거나 ROSTER.md가 없으면 true (Set-UP 진입)', async () => {
    const empty = await tempDir();
    expect(await needsSetupSession(empty)).toBe(true);
    const hubOnly = await tempDir();
    await mkdir(path.join(hubOnly, '_ai_hub', '00_plan'), { recursive: true });
    expect(await needsSetupSession(hubOnly)).toBe(true);
    expect(await needsSetupSession('')).toBe(true);
  });
});

describe('REQ-1 recommendSetupModel', () => {
  it('Claude Max는 Opus 5.5를 1순위로 추천하고 다른 후보는 비활성', () => {
    const result = recommendSetupModel(plans({ claude: 'max' }));
    expect(result.primary).toMatchObject({ aiKey: 'claude', model: 'Opus 5.5', recommended: true, plan: 'max' });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.recommended).toBe(true);
  });

  it('Gemini Pro만 있으면 gemini-4-neon', () => {
    const result = recommendSetupModel(plans({ gemini: 'pro' }));
    expect(result.primary?.model).toBe('gemini-4-neon');
    expect(result.primary?.cli).toBe('agy');
  });

  it('gemini-helium 은 ultra·pro·plus 목록에 있고 점수는 neon>carbon>helium>hydrogen 이며 구 별칭(gemini-4-helium)도 동일 점수다', () => {
    const gemini = SETUP_PLAN_MODELS.gemini;
    const modelsOf = (id: string) => gemini.find((entry) => entry.id === id)?.models ?? [];
    expect(modelsOf('ultra_20x')).toContain('gemini-helium');
    expect(modelsOf('ultra_5x')).toContain('gemini-helium');
    expect(modelsOf('pro')).toContain('gemini-helium');
    expect(modelsOf('plus')).toContain('gemini-helium');
    expect(modelsOf('free')).toEqual(['gemini-4-hydrogen (무료)']);
    expect(setupModelScore('gemini-4-neon')).toBeGreaterThan(setupModelScore('gemini-4-carbon'));
    expect(setupModelScore('gemini-4-carbon')).toBeGreaterThan(setupModelScore('gemini-helium'));
    expect(setupModelScore('gemini-helium')).toBeGreaterThan(setupModelScore('gemini-4-hydrogen'));
    expect(setupModelScore('gemini-helium')).toBe(79);
    expect(setupModelScore('gemini-4-helium')).toBe(79);
  });

  it('Grok Pro만 있으면 grok-4.6', () => {
    const result = recommendSetupModel(plans({ grok: 'pro' }));
    expect(result.primary).toMatchObject({ aiKey: 'grok', model: 'grok-4.6', plan: 'pro' });
  });

  it('Codex Plus만 있으면 GPT-6.2 Sol', () => {
    const result = recommendSetupModel(plans({ codex: 'plus' }));
    expect(result.primary?.model).toBe('GPT-6.2 Sol');
  });

  it('Claude Max + Gemini Pro면 성능 상위 Claude Opus가 1순위, Gemini는 후보', () => {
    const result = recommendSetupModel(plans({ claude: 'max', gemini: 'pro' }));
    expect(result.primary?.aiKey).toBe('claude');
    expect(result.primary?.model).toBe('Opus 5.5');
    expect(result.candidates.map((item) => item.aiKey)).toEqual(['claude', 'gemini']);
    expect(result.candidates.filter((item) => item.recommended)).toHaveLength(1);
  });

  it('6-AI가 모두 켜져 있으면 성능 순 후보 6개, 1순위만 recommended', () => {
    const result = recommendSetupModel({
      claude: 'ultra', codex: 'pro_500', gemini: 'ultra_20x', copilot: 'pro_plus', deepseek: 'pay-as-you-go', grok: 'pro',
    });
    expect(result.candidates).toHaveLength(6);
    expect(result.primary?.aiKey).toBe('claude');
    expect(result.primary?.model).toBe('Opus 5.5');
    expect(result.candidates[0]?.recommended).toBe(true);
    expect(result.candidates.slice(1).every((item) => item.recommended === false)).toBe(true);
  });

  it('전부 disabled면 추천 없음', () => {
    const result = recommendSetupModel(off);
    expect(result.primary).toBeNull();
    expect(result.candidates).toEqual([]);
  });

  it('진단에서 Claude가 미설치면 요금제가 Max여도 건너뛰고 다음 후보를 추천', () => {
    const result = recommendSetupModel(
      plans({ claude: 'max', gemini: 'pro' }),
      diagnose({}, { claude: { installed: false, loggedIn: false } }),
    );
    expect(result.primary?.aiKey).toBe('gemini');
    expect(result.candidates.map((item) => item.aiKey)).toEqual(['gemini']);
  });

  it('DeepSeek 키 미감지·Grok 미설치면 해당 후보를 뺀다', () => {
    const result = recommendSetupModel(
      plans({ deepseek: 'pay-as-you-go', grok: 'pro', gemini: 'free' }),
      diagnose({ deepseek: { claudeInstalled: true, keyDetected: false }, grok: { installed: false, version: null } }),
    );
    expect(result.primary?.aiKey).toBe('gemini');
    expect(result.candidates.map((item) => item.aiKey)).toEqual(['gemini']);
  });
});
