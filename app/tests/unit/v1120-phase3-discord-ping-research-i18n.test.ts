import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RemoteApprovalSettings } from '../../contracts/ipc-channels';
import {
  createHeadChatBridge,
  parseDiscordCallMarker,
  type HeadChatAuditRecord,
} from '../../src/main/remote-approval/discord/head-chat-bridge';
import {
  buildResearchExportMarkdown,
  extractResearchCitations,
} from '../../src/renderer/logic/deep-research-viewer';
import { DeepResearchReportCard } from '../../src/renderer/components/session/DeepResearchReportCard';
import { resolveAppLanguage, t } from '../../src/renderer/logic/i18n';
import {
  KOREA_ONLY_SEASONS,
  resolveOfficeSeason,
  seasonOptions,
  visibleOfficeSeasons,
} from '../../src/renderer/logic/office-season';
import { SettingsView } from '../../src/renderer/components/views/SettingsView';
import type { GlobalData } from '../../src/renderer/data/useGlobal';
import { DEFAULT_REMOTE_APPROVAL_SETTINGS } from '../../src/renderer/logic/remote-approval';

const SNOWFLAKE_1 = '111111111111111111';
const SNOWFLAKE_2 = '222222222222222222';
const CHANNEL_ID = '333333333333333333';

function createCallBridge(opts?: {
  settings?: Partial<RemoteApprovalSettings>;
  estop?: boolean;
  startNow?: number;
}) {
  let now = opts?.startNow ?? 1_000_000;
  const audits: HeadChatAuditRecord[] = [];
  const createMessage = vi.fn(async (channelId: string, _body: { content: string; allowed_mentions?: unknown }) => ({
    id: '999999999999999999',
    channelId,
  }));
  const settings: RemoteApprovalSettings = {
    ...DEFAULT_REMOTE_APPROVAL_SETTINGS,
    enabled: true,
    chatBridgeEnabled: true,
    channelId: CHANNEL_ID,
    allowedUserIds: [SNOWFLAKE_1],
    ...opts?.settings,
  };
  const bridge = createHeadChatBridge({
    settings: () => settings,
    botUserId: () => '444444444444444444',
    isEstopActive: () => opts?.estop === true,
    isAwayActive: () => false,
    askHead: async () => 'ok',
    rest: { createMessage },
    now: () => now,
    audit: (record) => audits.push(record),
    onError: () => undefined,
  });
  return {
    bridge,
    createMessage,
    audits,
    advance: (ms: number) => { now += ms; },
  };
}

describe('TASK-468 DEC-552: Discord @tag 본인 호출 알림', () => {
  it('parseDiscordCallMarker는 DISCORD-CALL을 우선하고 없으면 USER-CHOICE를 감지한다', () => {
    expect(parseDiscordCallMarker('완료했습니다.')).toBeNull();
    expect(parseDiscordCallMarker('안내 <!-- DISCORD-CALL: {"reason":"긴급 승인 필요"} -->')).toEqual({
      reason: '긴급 승인 필요',
      kind: 'explicit',
    });
    expect(parseDiscordCallMarker('선택 <!-- USER-CHOICE: {"title":"배포 방식 결정"} -->')).toEqual({
      reason: '배포 방식 결정',
      kind: 'user-choice',
    });
    expect(
      parseDiscordCallMarker('<!-- USER-CHOICE: {"title":"선택"} --> <!-- DISCORD-CALL: {"reason":"직접 호출"} -->'),
    ).toEqual({
      reason: '직접 호출',
      kind: 'explicit',
    });
    expect(parseDiscordCallMarker('<!-- DISCORD-CALL: {broken} -->')).toBeNull();
  });

  it('callUser는 allowed_mentions.users로 본인만 멘션하고 @everyone/@here를 무력화한다', async () => {
    const { bridge, createMessage, audits } = createCallBridge({
      settings: { allowedUserIds: [SNOWFLAKE_1, 'not-a-snowflake', SNOWFLAKE_2, SNOWFLAKE_1] },
    });
    const ok = await bridge.callUser('@everyone 확인 필요', '상세 @here 내용');
    expect(ok).toBe(true);
    expect(createMessage).toHaveBeenCalledTimes(1);
    const firstCall = createMessage.mock.calls[0];
    expect(firstCall).toBeDefined();
    const [targetChannel, body] = firstCall!;
    expect(targetChannel).toBe(CHANNEL_ID);
    expect(body.allowed_mentions).toEqual({ parse: [], users: [SNOWFLAKE_1, SNOWFLAKE_2] });
    expect(body.content).toContain(`<@${SNOWFLAKE_1}>`);
    expect(body.content).toContain(`<@${SNOWFLAKE_2}>`);
    expect(body.content).not.toMatch(/@everyone\b/i);
    expect(body.content).not.toMatch(/@here\b/i);
    expect(audits.some((a) => a.action === 'discord-call-out' && a.reason === 'sent')).toBe(true);
  });

  it('callUser는 60초 쿨다운 및 E-STOP 시 발송을 차단한다', async () => {
    const normal = createCallBridge();
    expect(await normal.bridge.callUser('첫 호출')).toBe(true);
    expect(await normal.bridge.callUser('중복 호출')).toBe(false);
    expect(normal.createMessage).toHaveBeenCalledTimes(1);
    normal.advance(60_001);
    expect(await normal.bridge.callUser('재호출')).toBe(true);
    expect(normal.createMessage).toHaveBeenCalledTimes(2);

    const estop = createCallBridge({ estop: true });
    expect(await estop.bridge.callUser('E-STOP 중 호출')).toBe(false);
    expect(estop.createMessage).toHaveBeenCalledTimes(0);
    expect(estop.audits.some((a) => a.action === 'discord-call-out' && a.reason === 'estop')).toBe(true);
  });
});

describe('TASK-468 축 C-1: 딥리서치 출처 추출 및 보고서 카드', () => {
  it('안전한 http/https URL 및 로컬 파일 경로만 추출하고 위험 스킴은 차단한다', () => {
    const md = [
      '요약 내용입니다.',
      '- [1] 공식 문서: https://example.com/docs',
      '[2] [React 안내](https://react.dev/learn)',
      '[3] 위험 스크립트: javascript:alert(1)',
      '[4] [데이터](data:text/html,<script>alert(1)</script>)',
      '[5] VB 스크립트: vbscript:msgbox(1)',
      '[6] 로컬 파일 스킴: file:///etc/passwd',
      '[7] 구현 코드: app/src/main/index.ts:42',
      '[1] 중복 번호: https://duplicate.example.com',
    ].join('\n');

    const citations = extractResearchCitations(md);
    expect(citations).toEqual([
      { index: 1, label: '공식 문서', target: 'https://example.com/docs', kind: 'url' },
      { index: 2, label: 'React 안내', target: 'https://react.dev/learn', kind: 'url' },
      { index: 7, label: '구현 코드', target: 'app/src/main/index.ts:42', kind: 'file' },
    ]);

    const exported = buildResearchExportMarkdown('본문', citations);
    expect(exported).toContain('## 출처 요약 (3건)');
    expect(exported).toContain('- [1] [공식 문서](https://example.com/docs)');
    expect(exported).toContain('- [7] `app/src/main/index.ts:42`');
  });

  it('DeepResearchReportCard는 출처 2건 이상일 때만 렌더하고 링크에 보안 속성을 포함한다', () => {
    const one = [{ index: 1, label: '단일', target: 'https://example.com', kind: 'url' as const }];
    expect(renderToStaticMarkup(createElement(DeepResearchReportCard, { markdown: '본문', citations: one }))).toBe('');

    const two = [
      { index: 1, label: '첫 출처', target: 'https://example.com/1', kind: 'url' as const },
      { index: 2, label: '둘째 출처', target: 'src/app.ts:10', kind: 'file' as const },
    ];
    const html = renderToStaticMarkup(createElement(DeepResearchReportCard, { markdown: '본문', citations: two }));
    expect(html).toContain('딥리서치 출처 요약 (2건)');
    expect(html).toContain('보고서 복사');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('src/app.ts:10');
  });
});

describe('TASK-468 축 D-1: i18n 코어 & 영어 모드 한국 전용 시즌 숨김', () => {
  it('resolveAppLanguage와 t 헬퍼는 기본 ko, en 선택 시 영어 문자열을 반환한다', () => {
    expect(resolveAppLanguage(undefined)).toBe('ko');
    expect(resolveAppLanguage('ko')).toBe('ko');
    expect(resolveAppLanguage('en')).toBe('en');
    expect(resolveAppLanguage('fr')).toBe('ko');
    expect(t('ko', 'settings.title.global')).toBe('전역 / 클라이언트 설정');
    expect(t('en', 'settings.title.global')).toBe('Global / Client Settings');
  });

  it('visibleOfficeSeasons("en")와 resolveOfficeSeason("en")은 한국 전용 시즌 3종을 숨긴다', () => {
    const enSeasons = visibleOfficeSeasons('en');
    for (const kr of KOREA_ONLY_SEASONS) {
      expect(enSeasons).not.toContain(kr);
    }
    expect(visibleOfficeSeasons('ko')).toContain('liberation');
    expect(visibleOfficeSeasons('ko')).toContain('hangul');
    expect(visibleOfficeSeasons('ko')).toContain('seollal');

    const aug15 = new Date(2026, 7, 15, 12, 0, 0);
    const oct9 = new Date(2026, 9, 9, 12, 0, 0);
    expect(resolveOfficeSeason('auto', aug15, 'ko')).toBe('liberation');
    expect(resolveOfficeSeason('auto', aug15, 'en')).toBe('summer');
    expect(resolveOfficeSeason('liberation', aug15, 'en')).toBe('summer');
    expect(resolveOfficeSeason('auto', oct9, 'ko')).toBe('hangul');
    expect(resolveOfficeSeason('auto', oct9, 'en')).toBe('autumn');
    expect(resolveOfficeSeason('hangul', oct9, 'en')).toBe('autumn');

    const enOpts = seasonOptions(aug15, 'en');
    expect(enOpts.some((o) => KOREA_ONLY_SEASONS.includes(o.value))).toBe(false);
    expect(enOpts[0]?.label).toContain('Auto Season');
  });

  it('SettingsView는 display 탭에 언어 선택 UI를 렌더링하고 영어 라벨을 적용한다', () => {
    const global = {
      settings: {
        theme: 'nocturne',
        defaultStartView: 'chat',
        officeTimeMode: 'auto',
        officeSeasonMode: 'auto',
        language: 'en',
        terminalFontSize: 13,
        notifications: {
          onApproval: true,
          onReportComplete: true,
          onQuotaWarn: true,
          onError: true,
        },
      },
      policy: null,
      error: null,
      updateSettings: vi.fn(async () => true),
      refreshSettings: vi.fn(async () => undefined),
    } as unknown as GlobalData;

    const html = renderToStaticMarkup(createElement(SettingsView, {
      scope: 'global',
      initialTab: 'display',
      policy: null,
      diagnose: null,
      projectId: 'test-project',
      global,
      theme: 'nocturne',
      onTheme: () => undefined,
      onPolicy: () => undefined,
      onOpenSetup: () => undefined,
    }));
    expect(html).toContain('Global / Client Settings');
    expect(html).toContain('Language / 언어');
    expect(html).toContain('Display Language');
    expect(html).not.toContain('value="liberation"');
    expect(html).not.toContain('value="hangul"');
    expect(html).not.toContain('value="seollal"');
  });

  it('신규 렌더러 파일은 DEC-33(#HEX 0 · 인라인 style= 0)을 준수한다', () => {
    const cardPath = resolve(__dirname, '../../src/renderer/components/session/DeepResearchReportCard.tsx');
    const cardSrc = readFileSync(cardPath, 'utf8');
    expect(cardSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(cardSrc).not.toMatch(/\bstyle\s*=/);
  });
});
