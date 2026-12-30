/**
 * TASK-555 (DEC-608) 회귀 TDD:
 * 1. parseHeadUiAction: 화이트리스트 필드 정상 파싱.
 * 2. 코드펜스 안의 UI-ACTION 마커 무시.
 * 3. 보안·권한·위험 키 및 잘못된 타입/enum 100% 차단.
 * 4. stripInternalBackendMarkers가 UI-ACTION 마커를 숨김(펜스 내부 보존).
 * 5. Studio.tsx Head 전용·히스토리 차단·global.save·setEmulatorDock 연결 소스 검증.
 * 6. HEAD_PLAYBOOK.md 및 driver-factory Head 프롬프트 UI-ACTION 안내 포함 검증.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectCreateRequest } from '../../contracts/ipc-channels';
import { INTERNAL_BACKEND_MARKER_NAMES, stripInternalBackendMarkers } from '../../src/renderer/logic/backend-markers';
import {
  buildHeadUiSettingsPatch,
  describeHeadUiAction,
  HEAD_UI_ACTION_STORAGE_KEY,
  headUiActionKey,
  parseHeadUiAction,
} from '../../src/renderer/logic/head-ui-actions';
import { initialDocuments } from '../../src/main/setup/project-documents';
import { GLOBAL_SETTINGS_SCHEMA } from '../../src/main/ipc/schemas';
import { DEFAULT_GLOBAL_SETTINGS } from '../../src/renderer/logic/settings';

const parse = (fields: object) => parseHeadUiAction(`<!-- UI-ACTION: ${JSON.stringify(fields)} -->`);

describe('확장 설정 파싱 및 병합', () => {
  const now = '2026-12-24T14:23:00+09:00';
  const valid = {
    language: 'ko', terminalFontSize: 10, deepResearchMode: true,
    autoDispatch: false, claudeCodeMode: true, quotaPollIntervalSec: 60,
    quotaTiredMaxPct: 99, quotaOverheatedMaxPct: 1,
    notifications: { onApproval: false },
    headFailover: { enabled: false, takeoverMode: 'manual', autoReturnOnRecovery: false,
      candidatePriority: ['agy'], bodyPriority: [], handoverRecentTurns: 30 },
    awayMode: { active: true, autoOnScreenLock: false, autoOnLidClose: false, expiresAt: now },
    fallbackPlans: { claude: 'ultra', codex: 'go', gemini: 'ultra_5x' },
    planOverrides: { copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' },
  };

  it('모든 신규 설정을 파싱하고 실제 메인 스키마를 통과한다', () => {
    const action = parse(valid)!;
    expect(action.settingsPatch).toEqual(valid);
    const patch = buildHeadUiSettingsPatch(action, DEFAULT_GLOBAL_SETTINGS, now);
    expect(patch.notifications).toEqual({ ...DEFAULT_GLOBAL_SETTINGS.notifications, onApproval: false });
    expect(patch.awayMode).toEqual({ ...valid.awayMode, source: 'manual', updatedAt: now });
    expect(GLOBAL_SETTINGS_SCHEMA.safeParse({ ...DEFAULT_GLOBAL_SETTINGS, ...patch }).success).toBe(true);
    expect(describeHeadUiAction(action)).toContain('공식 요금제');
  });

  it.each([
    { terminalFontSize: 9 }, { terminalFontSize: 25 }, { terminalFontSize: 10.5 },
    { quotaPollIntervalSec: 59 }, { quotaPollIntervalSec: 901 }, { quotaPollIntervalSec: 60.5 },
    { quotaTiredMaxPct: 100 }, { quotaOverheatedMaxPct: 0 }, { quotaOverheatedMaxPct: 4.5 },
    { quotaTiredMaxPct: 15, quotaOverheatedMaxPct: 15 }, { language: 'ja' },
    { deepResearchMode: 'true' }, { autoDispatch: 1 }, { claudeCodeMode: null },
    { notifications: { onApproval: 1 } }, { headFailover: { takeoverMode: 'always' } },
    { headFailover: { candidatePriority: [] } }, { headFailover: { candidatePriority: ['gemini'] } },
    { headFailover: { bodyPriority: ['codex', 'codex'] } }, { headFailover: { handoverRecentTurns: 31 } },
    { awayMode: { enabled: true, expiresAt: '2026-02-30T00:00:00Z' } },
    { awayMode: { expiresAt: '2026-12-24T14:23:00' } },
    { fallbackPlans: { claude: 'free' } }, { planOverrides: { agy: 'pro', grok: 'plus' } },
  ])('허용 범위를 벗어난 값 제거 %j', (invalid) => {
    expect(parse(invalid)).toBeNull();
  });

  it('부분 패치와 기존 값에 대한 할당량 제약을 적용한다', () => {
    const { headFailover: _headFailover, ...defaults } = DEFAULT_GLOBAL_SETTINGS;
    const current = { ...defaults,
      quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15, planOverrides: { codex: 'plus' as const } };
    const patch = buildHeadUiSettingsPatch(parse({
      language: 'en', terminalFontSize: 24, quotaPollIntervalSec: 900,
      quotaOverheatedMaxPct: 30, headFailover: { handoverRecentTurns: 1 },
      awayMode: { autoOnLidClose: false }, fallbackPlans: { grok: 'disabled' },
      planOverrides: { claude: 'max' },
    })!, current, now);
    expect(patch.quotaOverheatedMaxPct).toBeUndefined();
    expect(patch).toMatchObject({ language: 'en', terminalFontSize: 24, quotaPollIntervalSec: 900,
      headFailover: { handoverRecentTurns: 1 }, awayMode: { active: false, autoOnLidClose: false },
      fallbackPlans: { ...current.fallbackPlans, grok: 'disabled' }, planOverrides: { codex: 'plus', claude: 'max' } });
    expect(GLOBAL_SETTINGS_SCHEMA.safeParse({ ...current, ...patch }).success).toBe(true);
    expect(buildHeadUiSettingsPatch(parse({ quotaTiredMaxPct: 15 })!, current)).toEqual({});
    expect(buildHeadUiSettingsPatch(parse({ quotaTiredMaxPct: 16 })!, current)).toEqual({ quotaTiredMaxPct: 16 });
  });

  it('중첩 객체에서 유효한 필드만 남긴다', () => {
    const action = parseHeadUiAction(`<!-- UI-ACTION: {
      "notifications":{"onApproval":false,"onReportComplete":"true","__proto__":{"onQuotaAlert":false}},
      "headFailover":{"takeoverMode":"auto","enabled":1,"constructor":{"enabled":true}},
      "awayMode":{"autoOnScreenLock":false,"source":"system-lock","prototype":{"active":true}},
      "planOverrides":{"codex":"plus","claude":"free","gpt":"pro"}
    } -->`);
    expect(action?.settingsPatch).toEqual({
      notifications: { onApproval: false }, headFailover: { takeoverMode: 'auto' },
      awayMode: { autoOnScreenLock: false }, planOverrides: { codex: 'plus' },
    });
  });

  it('자리비움 자동 감지와 수동 전환에 맞춰 출처와 만료 시각을 병합한다', () => {
    const current = { ...DEFAULT_GLOBAL_SETTINGS, awayMode: {
      active: true, source: 'system-lock' as const, expiresAt: now, updatedAt: now,
    } };
    expect(buildHeadUiSettingsPatch(parse({ awayMode: { autoOnScreenLock: false } })!, current, now).awayMode)
      .toEqual({ ...current.awayMode, autoOnScreenLock: false });
    expect(buildHeadUiSettingsPatch(parse({ awayMode: { active: false } })!, current, now).awayMode)
      .toEqual({ active: false, source: 'manual', expiresAt: null, updatedAt: now });
    expect(buildHeadUiSettingsPatch(parse({ awayMode: { active: true, expiresAt: null } })!, current, now).awayMode)
      .toEqual({ active: true, source: 'manual', expiresAt: null, updatedAt: now });
  });
});

// ──────────────────────────────────────────────────────────────
// 1. parseHeadUiAction 정상 파싱
// ──────────────────────────────────────────────────────────────

describe('parseHeadUiAction — 화이트리스트 정상 파싱', () => {
  it('showAndroidDockButton: true 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"showAndroidDockButton":true} -->');
    expect(result).not.toBeNull();
    expect(result?.settingsPatch.showAndroidDockButton).toBe(true);
  });

  it('showAndroidDockButton: false 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"showAndroidDockButton":false} -->');
    expect(result?.settingsPatch.showAndroidDockButton).toBe(false);
  });

  it('openAndroidDock: true 파싱 — showAndroidDockButton도 자동 true', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"openAndroidDock":true} -->');
    expect(result).not.toBeNull();
    expect(result?.openAndroidDock).toBe(true);
    expect(result?.settingsPatch.showAndroidDockButton).toBe(true);
  });

  it('openAndroidDock: false 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"openAndroidDock":false} -->');
    expect(result?.openAndroidDock).toBe(false);
  });

  it('theme: nocturne 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"theme":"nocturne"} -->');
    expect(result?.settingsPatch.theme).toBe('nocturne');
  });

  it('theme: paper 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"theme":"paper"} -->');
    expect(result?.settingsPatch.theme).toBe('paper');
  });

  it('officeAnimation: 2fps 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"officeAnimation":"2fps"} -->');
    expect(result?.settingsPatch.officeAnimation).toBe('2fps');
  });

  it('officeAnimation: static 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"officeAnimation":"static"} -->');
    expect(result?.settingsPatch.officeAnimation).toBe('static');
  });

  it('officeTimeMode: sunset 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"officeTimeMode":"sunset"} -->');
    expect(result?.settingsPatch.officeTimeMode).toBe('sunset');
  });

  it('officeSeasonMode: christmas 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"officeSeasonMode":"christmas"} -->');
    expect(result?.settingsPatch.officeSeasonMode).toBe('christmas');
  });

  it('officeHideBotNames: true 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"officeHideBotNames":true} -->');
    expect(result?.settingsPatch.officeHideBotNames).toBe(true);
  });

  it('officeHideRoomNames: false 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"officeHideRoomNames":false} -->');
    expect(result?.settingsPatch.officeHideRoomNames).toBe(false);
  });

  it('defaultStartView: chat 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"defaultStartView":"chat"} -->');
    expect(result?.settingsPatch.defaultStartView).toBe('chat');
  });

  it('autoListFormat: false 파싱', () => {
    const result = parseHeadUiAction('<!-- UI-ACTION: {"autoListFormat":false} -->');
    expect(result?.settingsPatch.autoListFormat).toBe(false);
  });

  it('복합 필드 파싱', () => {
    const result = parseHeadUiAction(
      '<!-- UI-ACTION: {"showAndroidDockButton":true,"openAndroidDock":true,"theme":"paper"} -->'
    );
    expect(result).not.toBeNull();
    expect(result?.settingsPatch.showAndroidDockButton).toBe(true);
    expect(result?.openAndroidDock).toBe(true);
    expect(result?.settingsPatch.theme).toBe('paper');
  });

  it('빈 객체 → null 반환', () => {
    expect(parseHeadUiAction('<!-- UI-ACTION: {} -->')).toBeNull();
  });

  it('마커 없음 → null 반환', () => {
    expect(parseHeadUiAction('일반 텍스트')).toBeNull();
  });
});

// ──────────────────────────────────────────────────────────────
// 2. 코드펜스 안 UI-ACTION 무시
// ──────────────────────────────────────────────────────────────

describe('parseHeadUiAction — 코드펜스 보호', () => {
  it('3-백틱 코드펜스 안 마커 무시', () => {
    const md = '```\n<!-- UI-ACTION: {"theme":"paper"} -->\n```';
    expect(parseHeadUiAction(md)).toBeNull();
  });

  it('3-틸드 코드펜스 안 마커 무시', () => {
    const md = '~~~\n<!-- UI-ACTION: {"theme":"nocturne"} -->\n~~~';
    expect(parseHeadUiAction(md)).toBeNull();
  });

  it('펜스 밖 마커는 정상 파싱', () => {
    const md = '```\n예시 코드\n```\n<!-- UI-ACTION: {"theme":"paper"} -->';
    const result = parseHeadUiAction(md);
    expect(result?.settingsPatch.theme).toBe('paper');
  });
});

// ──────────────────────────────────────────────────────────────
// 3. 보안·권한·위험 키 차단
// ──────────────────────────────────────────────────────────────

describe('parseHeadUiAction — 보안 차단', () => {
  const blockedKeys = [
    'defaultPermissionMode',
    'developerMode',
    'computerUse',
    'remoteHost',
    'apiTokenModes',
    'safetyClassifierEnabled',
    'allowAutoRecommendHighCost',
    'remoteApproval',
    'driveBackup',
    'localAi',
    'defaultProjectsDir',
    '__proto__',
    'constructor',
    'prototype',
  ] as const;

  for (const key of blockedKeys) {
    it(`보안 키 "${key}" 단독 → null`, () => {
      expect(parseHeadUiAction(`<!-- UI-ACTION: {"${key}":"value"} -->`)).toBeNull();
      expect(parseHeadUiAction(`<!-- UI-ACTION: {"${key}":{"enabled":true},"theme":"paper"} -->`))
        .toEqual({ settingsPatch: { theme: 'paper' } });
    });
  }

  it('보안 키 혼합 + 유효 키 → 유효 키만 통과', () => {
    const md = '<!-- UI-ACTION: {"defaultPermissionMode":"full-access","theme":"paper"} -->';
    const result = parseHeadUiAction(md);
    expect(result).not.toBeNull();
    expect(result?.settingsPatch.theme).toBe('paper');
    expect((result?.settingsPatch as Record<string, unknown>)['defaultPermissionMode']).toBeUndefined();
  });

  it('잘못된 enum 값 theme → null', () => {
    expect(parseHeadUiAction('<!-- UI-ACTION: {"theme":"dark"} -->')).toBeNull();
  });

  it('잘못된 enum 값 officeAnimation → null', () => {
    expect(parseHeadUiAction('<!-- UI-ACTION: {"officeAnimation":"60fps"} -->')).toBeNull();
  });

  it('잘못된 enum 값 officeTimeMode → null', () => {
    expect(parseHeadUiAction('<!-- UI-ACTION: {"officeTimeMode":"midnight"} -->')).toBeNull();
  });

  it('잘못된 타입(string → boolean 필드) → null', () => {
    expect(parseHeadUiAction('<!-- UI-ACTION: {"showAndroidDockButton":"yes"} -->')).toBeNull();
  });

  it('JSON 파싱 실패 → null', () => {
    expect(parseHeadUiAction('<!-- UI-ACTION: {broken json} -->')).toBeNull();
  });

  it('JSON이 배열 → null', () => {
    expect(parseHeadUiAction('<!-- UI-ACTION: [1,2,3] -->')).toBeNull();
  });
});

// ──────────────────────────────────────────────────────────────
// 4. stripInternalBackendMarkers — UI-ACTION 숨김
// ──────────────────────────────────────────────────────────────

describe('stripInternalBackendMarkers — UI-ACTION 숨김', () => {
  it('INTERNAL_BACKEND_MARKER_NAMES에 UI-ACTION 포함', () => {
    expect(INTERNAL_BACKEND_MARKER_NAMES).toContain('UI-ACTION');
  });

  it('코드펜스 밖 UI-ACTION 마커를 말풍선에서 제거', () => {
    const input = '안녕하세요.\n<!-- UI-ACTION: {"theme":"paper"} -->\n다음 작업을 시작합니다.';
    const result = stripInternalBackendMarkers(input);
    expect(result).not.toContain('UI-ACTION');
    expect(result).toContain('안녕하세요');
    expect(result).toContain('다음 작업을 시작합니다');
  });

  it('코드펜스 안 UI-ACTION 마커 보존', () => {
    const input = '```\n<!-- UI-ACTION: {"theme":"paper"} -->\n```';
    const result = stripInternalBackendMarkers(input);
    expect(result).toContain('UI-ACTION');
  });
});

// ──────────────────────────────────────────────────────────────
// 5. Studio.tsx Head 전용·히스토리 차단·global.save·setEmulatorDock 소스 검증
// ──────────────────────────────────────────────────────────────

describe('Studio.tsx — Head UI 액션 연결 소스 검증', () => {
  const studioSrc = readFileSync(
    resolve(__dirname, '../../src/renderer/components/shell/Studio.tsx'),
    'utf-8',
  );

  it('parseHeadUiAction import 포함', () => {
    expect(studioSrc).toContain('parseHeadUiAction');
  });

  it('HEAD_UI_ACTION_STORAGE_KEY import 포함', () => {
    expect(studioSrc).toContain('HEAD_UI_ACTION_STORAGE_KEY');
  });

  it("rank === 'Head' 조건으로 headSession 필터링", () => {
    expect(studioSrc).toMatch(/role\.rank\s*===\s*['"]Head['"]/);
  });

  it('headUiActionKey 호출 포함 (중복 차단)', () => {
    expect(studioSrc).toContain('headUiActionKey');
  });

  it('global.updateSettings 호출 포함 (설정 저장)', () => {
    expect(studioSrc).toContain('buildHeadUiSettingsPatch(action, global.settings)');
    expect(studioSrc).toContain('global.updateSettings(resolvedPatch)');
  });

  it('setEmulatorDock 호출 포함 (도킹 열기/닫기)', () => {
    expect(studioSrc).toContain('setEmulatorDock');
  });

  it('describeHeadUiAction import 포함 (안내 문구)', () => {
    expect(studioSrc).toContain('describeHeadUiAction');
  });

  it('히스토리 재생 차단 ref(headUiActionSeenRef) 포함', () => {
    expect(studioSrc).toContain('headUiActionSeenRef');
  });
});

// ──────────────────────────────────────────────────────────────
// 6. HEAD_PLAYBOOK.md 및 driver-factory Head 프롬프트 UI-ACTION 포함
// ──────────────────────────────────────────────────────────────

describe('HEAD_PLAYBOOK.md — UI-ACTION 안내 포함', () => {
  const project: ProjectCreateRequest = {
    mode: 'new', name: 'Test', dirPath: process.cwd(), initGit: false, kitVersion: '4.0.0',
    plans: { claude: 'max', codex: 'plus', gemini: 'disabled' },
    orgPreset: 'B', topic: '테스트 프로젝트',
    roles: [
      { rank: 'Head', dept: 'PM', cli: 'claude', model: 'test', effort: 'high' },
    ],
  };

  it('HEAD_PLAYBOOK.md에 UI-ACTION 마커 예시 포함', () => {
    const docs = initialDocuments(project);
    const playbook = docs['HEAD_PLAYBOOK.md'];
    expect(playbook).toContain('UI-ACTION');
  });

  it('HEAD_PLAYBOOK.md에 보안 불가 경고 포함', () => {
    const docs = initialDocuments(project);
    const playbook = docs['HEAD_PLAYBOOK.md'];
    expect(playbook).toContain('비민감 설정 20종');
    expect(playbook).toContain('로컬 AI·기본 프로젝트 폴더는 차단된다');
  });
});

describe('driver-factory Head appendSystemPrompt — UI-ACTION 안내 포함', () => {
  const factorySrc = readFileSync(
    resolve(__dirname, '../../src/main/chat/driver-factory.ts'),
    'utf-8',
  );

  it('appendSystemPrompt에 UI-ACTION 안내 포함', () => {
    expect(factorySrc).toContain('UI-ACTION');
  });

  it('appendSystemPrompt에 보안 불가 경고 포함', () => {
    expect(factorySrc).toContain('비민감 설정 20종');
    expect(factorySrc).toContain('로컬 AI·기본 프로젝트 폴더는 차단된다');
  });
});

// ──────────────────────────────────────────────────────────────
// 7. headUiActionKey 및 HEAD_UI_ACTION_STORAGE_KEY 헬퍼
// ──────────────────────────────────────────────────────────────

describe('headUiActionKey 헬퍼', () => {
  it('스토리지 키 접두사 포함', () => {
    const key = headUiActionKey('turn-abc-123');
    expect(key).toContain(HEAD_UI_ACTION_STORAGE_KEY);
    expect(key).toContain('turn-abc-123');
  });
});

describe('describeHeadUiAction 헬퍼', () => {
  it('theme 변경 요약 한국어', () => {
    const result = describeHeadUiAction({ settingsPatch: { theme: 'paper' } });
    expect(result).toContain('편의 설정 적용');
    expect(result).toContain('라이트');
  });

  it('빈 패치 → 변경 없음 메시지', () => {
    const result = describeHeadUiAction({ settingsPatch: {} });
    expect(result).toContain('변경 없음');
  });
});
