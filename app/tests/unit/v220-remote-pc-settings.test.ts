/**
 * TASK-594 · DEC-625 · Q-414: 2안 — 원격 안전 설정 화이트리스트 확장 및 RemotePcSettingsSection 회귀.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  classifyRemoteInvokeChannel,
  isRemoteReadonlyChannel,
} from '../../src/main/remote-host/rpc-policy';
import {
  RemotePcSettingsSection,
  type RemotePcSettingsInvoke,
} from '../../src/renderer/components/remote/RemotePcSettingsSection';
import { DEFAULT_GLOBAL_SETTINGS } from '../../src/renderer/logic/settings';

vi.mock('../../src/renderer/styles/v22-remote-pc-settings.css', () => ({}));

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const COMPONENT_SRC = join(ROOT, 'src/renderer/components/remote/RemotePcSettingsSection.tsx');
const CSS_SRC = join(ROOT, 'src/renderer/styles/v22-remote-pc-settings.css');

const SAFE_FIELDS = [
  'notifications',
  'deepResearchMode',
  'autoDispatch',
  'headFailover',
  'quotaPollIntervalSec',
  'quotaTiredMaxPct',
  'quotaOverheatedMaxPct',
] as const;

const SECURITY_PATCHES: readonly Record<string, unknown>[] = [
  { defaultPermissionMode: 'ask' },
  { apiTokenModes: { claude: 'on-exhausted' } },
  { computerUse: { claude: true } },
  { developerMode: { enabled: true } },
  { safetyClassifierEnabled: false },
  { remoteApproval: { enabled: true } },
];

const invokeStub: RemotePcSettingsInvoke = async (channel) => {
  if (channel === 'settings:global-read') {
    return { settings: DEFAULT_GLOBAL_SETTINGS };
  }
  return { ok: true, settings: DEFAULT_GLOBAL_SETTINGS, error: null };
};

function render(readOnly = false, connected = true): string {
  return renderToStaticMarkup(createElement(RemotePcSettingsSection, {
    invoke: invokeStub,
    connected,
    readOnly,
  }));
}

describe('TASK-594 REQ-1 — 원격 안전 설정 7필드 ALLOW', () => {
  it('확장된 7개 안전 필드가 settings:global-update에서 ALLOW이다', () => {
    const patches: Record<string, unknown>[] = [
      { notifications: { onApproval: false, onReportComplete: true, onQuotaAlert: true } },
      { deepResearchMode: true },
      { autoDispatch: false },
      { headFailover: { enabled: false } },
      { quotaPollIntervalSec: 180 },
      { quotaTiredMaxPct: 30 },
      { quotaOverheatedMaxPct: 15 },
    ];
    expect(SAFE_FIELDS).toHaveLength(7);
    for (const patch of patches) {
      expect(classifyRemoteInvokeChannel('settings:global-update', { patch })).toBe('ALLOW');
    }
    expect(classifyRemoteInvokeChannel('settings:global-update', {
      patch: {
        notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: false },
        deepResearchMode: false,
        autoDispatch: true,
        headFailover: { enabled: true },
        quotaPollIntervalSec: 60,
        quotaTiredMaxPct: 20,
        quotaOverheatedMaxPct: 10,
      },
    })).toBe('ALLOW');
  });

  it('readonly 기기는 settings:global-read만 허용하고 settings:global-update는 차단한다', () => {
    expect(isRemoteReadonlyChannel('settings:global-read')).toBe(true);
    expect(isRemoteReadonlyChannel('settings:global-update')).toBe(false);
  });
});

describe('TASK-594 REQ-3 — 보안 필드는 TOTP_REQUIRED 유지', () => {
  it('보안·권한·결제·API 키 필드는 TOTP_REQUIRED이며 안전 필드와 섞어도 차단된다', () => {
    for (const patch of SECURITY_PATCHES) {
      expect(classifyRemoteInvokeChannel('settings:global-update', { patch }), JSON.stringify(patch)).toBe('TOTP_REQUIRED');
      expect(classifyRemoteInvokeChannel('settings:global-update', {
        patch: { autoDispatch: true, ...patch },
      })).toBe('TOTP_REQUIRED');
    }
  });
});

describe('TASK-594 REQ-2/3 — RemotePcSettingsSection SSR', () => {
  it('운영·오피스·한도 3섹션과 새로고침·하단 안내를 표시한다', () => {
    const html = render();
    expect(html).toContain('운영 제어');
    expect(html).toContain('PC 화면 · 오피스');
    expect(html).toContain('AI 한도 기준');
    expect(html).toContain('자동 배정');
    expect(html).toContain('자리비움 모드');
    expect(html).toContain('딥리서치 모드');
    expect(html).toContain('Head 자동 권한대행');
    expect(html).toContain('PC 알림');
    expect(html).toContain('PC 테마');
    expect(html).toContain('오피스 시간대');
    expect(html).toContain('오피스 계절');
    expect(html).toContain('오피스 애니메이션');
    expect(html).toContain('봇 이름 숨김');
    expect(html).toContain('호실 이름 숨김');
    expect(html).toContain('한도 조회 주기(초)');
    expect(html).toContain('피로 기준(%)');
    expect(html).toContain('과열 기준(%)');
    expect(html).toContain('새로고침');
    expect(html).toContain('보안·권한·결제 설정은 PC에서만 변경할 수 있습니다.');
  });

  it('readOnly이면 입력을 비활성화하고 관제 전용 안내를 표시한다', () => {
    const html = render(true);
    expect(html).toContain('관제 전용 기기는 PC 설정을 조회만 할 수 있습니다.');
    expect(html).toMatch(/disabled=""/);
    expect(html).not.toContain('style=');
  });
});

describe('TASK-594 REQ-3 — DEC-33 정적 가드', () => {
  it('RemotePcSettingsSection.tsx 인라인 style= 0건 · CSS 하드코딩 HEX 0건', () => {
    const tsx = readFileSync(COMPONENT_SRC, 'utf8');
    const css = readFileSync(CSS_SRC, 'utf8');
    expect(tsx).not.toMatch(/\bstyle=\{/);
    expect(tsx).not.toMatch(/\sstyle="/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(render()).not.toMatch(/\sstyle="/);
  });
});
