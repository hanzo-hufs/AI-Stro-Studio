/**
 * C-02 3.21.0 실험실 디자인·전문 용어 실시간 도우미(9팩) 설정·스키마·원격 안전 RPC 단위 테스트.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXPERIMENTAL_DESIGN_LEXICON,
  DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
  GLOBAL_SETTINGS_SCHEMA,
} from '../../src/main/ipc/schemas';
import { createGlobalSettings } from '../../src/main/projects/global-settings';
import { classifyRemoteInvokeChannel, REMOTE_SAFE_GLOBAL_SETTINGS_FIELDS } from '../../src/main/remote-host/rpc-policy';
import {
  DESIGN_LEXICON_PACK_IDS,
  resolveExperimentalDesignLexicon,
  resolveExperimentalDesignLexiconPacks,
} from '../../src/renderer/logic/settings';

describe('C-02 3.21.0 실험실 디자인·전문 용어 도우미 설정 & 원격 안전 정책', () => {
  it('구버전 settings.json(2필드 누락) 로드 시 기본 OFF · 기본 3팩으로 안전 보정된다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aistro-lexicon-settings-'));
    try {
      const legacy = {
        theme: 'nocturne',
        defaultStartView: 'office',
        officeTimeMode: 'auto',
        officeAnimation: '2fps',
        quotaTiredMaxPct: 30,
        quotaOverheatedMaxPct: 15,
        allowAutoRecommendHighCost: false,
        fallbackPlans: { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'disabled' },
        notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true },
        defaultProjectsDir: '',
        terminalFontSize: 14,
      };
      await writeFile(path.join(dir, 'settings.json'), JSON.stringify(legacy), 'utf8');
      const store = createGlobalSettings({ userDataDir: dir });
      const loaded = await store.read();
      expect(loaded.settings.experimentalDesignLexicon).toBe(false);
      expect(loaded.settings.experimentalDesignLexiconPacks).toEqual(['ui-core', 'report-dataviz', 'game-ui']);
      const updated = await store.update({
        patch: {
          experimentalDesignLexicon: true,
          experimentalDesignLexiconPacks: ['ui-core', 'auth-pricing'],
        },
      });
      expect(updated.ok).toBe(true);
      expect(updated.settings.experimentalDesignLexicon).toBe(true);
      expect(updated.settings.experimentalDesignLexiconPacks).toEqual(['ui-core', 'auth-pricing']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('9팩 유효성 검증·중복 제거·명시적 빈 배열([]) 보존 및 알 수 없는 팩 ID 차단이 동작한다', () => {
    const base = {
      theme: 'nocturne' as const,
      defaultStartView: 'office' as const,
      officeTimeMode: 'auto' as const,
      officeAnimation: '2fps' as const,
      quotaTiredMaxPct: 30,
      quotaOverheatedMaxPct: 15,
      allowAutoRecommendHighCost: false,
      fallbackPlans: { claude: 'pro' as const, codex: 'free' as const, gemini: 'free' as const, copilot: 'disabled' as const },
      notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true },
      defaultProjectsDir: '',
      terminalFontSize: 14,
    };

    const dedup = GLOBAL_SETTINGS_SCHEMA.parse({
      ...base,
      experimentalDesignLexicon: true,
      experimentalDesignLexiconPacks: ['ui-core', 'auth-pricing', 'ui-core'],
    });
    expect(dedup.experimentalDesignLexicon).toBe(true);
    expect(dedup.experimentalDesignLexiconPacks).toEqual(['ui-core', 'auth-pricing']);

    const empty = GLOBAL_SETTINGS_SCHEMA.parse({
      ...base,
      experimentalDesignLexicon: true,
      experimentalDesignLexiconPacks: [],
    });
    expect(empty.experimentalDesignLexiconPacks).toEqual([]);

    const bad = GLOBAL_SETTINGS_SCHEMA.safeParse({
      ...base,
      experimentalDesignLexiconPacks: ['unknown-pack'],
    });
    expect(bad.success).toBe(false);
  });

  it('원격 안전 화이트리스트에 2필드가 포함되며 비안전 필드 혼합 시 TOTP_REQUIRED를 유지한다', () => {
    expect(REMOTE_SAFE_GLOBAL_SETTINGS_FIELDS.has('experimentalDesignLexicon')).toBe(true);
    expect(REMOTE_SAFE_GLOBAL_SETTINGS_FIELDS.has('experimentalDesignLexiconPacks')).toBe(true);

    expect(
      classifyRemoteInvokeChannel('settings:global-update', {
        patch: {
          experimentalDesignLexicon: true,
          experimentalDesignLexiconPacks: ['ui-core', 'camera-lighting', 'auth-pricing'],
        },
      }),
    ).toBe('ALLOW');

    expect(
      classifyRemoteInvokeChannel('settings:global-update', {
        patch: {
          experimentalDesignLexicon: true,
          defaultProjectsDir: 'C:\\Temp',
        },
      }),
    ).toBe('TOTP_REQUIRED');
  });

  it('렌더러 해석기가 기본값·정본 순서·명시적 빈 배열을 정확히 해석한다', () => {
    expect(DEFAULT_EXPERIMENTAL_DESIGN_LEXICON).toBe(false);
    expect(DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS).toEqual(['ui-core', 'report-dataviz', 'game-ui']);
    expect(DESIGN_LEXICON_PACK_IDS).toHaveLength(9);

    expect(resolveExperimentalDesignLexicon(undefined)).toBe(false);
    expect(resolveExperimentalDesignLexicon({ experimentalDesignLexicon: true })).toBe(true);
    expect(resolveExperimentalDesignLexiconPacks(undefined)).toEqual(['ui-core', 'report-dataviz', 'game-ui']);
    expect(resolveExperimentalDesignLexiconPacks({ experimentalDesignLexiconPacks: [] })).toEqual([]);
    expect(
      resolveExperimentalDesignLexiconPacks({
        experimentalDesignLexiconPacks: ['threed-materials', 'ui-core', 'ui-core'],
      }),
    ).toEqual(['ui-core', 'threed-materials']);
  });
});
