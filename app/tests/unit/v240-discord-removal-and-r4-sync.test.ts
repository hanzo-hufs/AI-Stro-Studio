import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGlobalSettings } from '../../src/main/projects/global-settings';
import { createTotpStore } from '../../src/main/remote-approval';
import { decodeBase32, generateTotp } from '../../src/main/remote-approval/totp';

const appRoot = path.resolve(__dirname, '../..');
const source = (relative: string) => readFileSync(path.join(appRoot, 'src', relative), 'utf8');

describe('TASK-643 디스코드 제거와 R4 동기화', () => {
  it('디스코드 전송 파일과 설정 입력이 제거되고 종료 이벤트 채널은 유지된다', () => {
    for (const removed of [
      'src/main/remote-approval/discord',
      'src/main/remote-approval/discord-notice.ts',
      'src/renderer/components/settings/DiscordHeadChatSettings.tsx',
    ]) {
      expect(existsSync(path.join(appRoot, removed)), removed).toBe(false);
    }
    const settingsView = source('renderer/components/views/SettingsView.tsx');
    expect(settingsView).not.toMatch(/디스코드|Discord|DISCORD_BOT_TOKEN/);
    expect(settingsView).toMatch(/tab === 'remote-host'[\s\S]*?<RemoteHostPanel[\s\S]*?<RemoteTotpSettings \/>/);
    expect(source('main/ipc/app-services.ts')).toContain(
      "'remote-approval:status', { state: 'disabled', channelId: null, hasToken: false",
    );
  });

  it('구형 settings.json을 읽고 저장해도 공용 설정을 보존한다', async () => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'task643-settings-'));
    try {
      const settings = createGlobalSettings({ userDataDir });
      const defaults = (await settings.read()).settings;
      await writeFile(path.join(userDataDir, 'settings.json'), JSON.stringify({
        ...defaults,
        terminalFontSize: 19,
        remoteApproval: {
          enabled: true,
          secondFactor: 'totp',
          botTokenEnv: 'OLD_TOKEN_ENV',
          channelId: '123456789012345678',
          projectChannels: { old: { chatChannelId: 'stale' } },
        },
      }));
      const remoteApproval = { enabled: true, secondFactor: 'totp', allowedUserIds: [], autoRejectMinutes: 30 };
      expect((await settings.read()).settings).toMatchObject({ terminalFontSize: 19, remoteApproval });
      expect((await settings.update({ patch: { terminalFontSize: 20 } })).ok).toBe(true);
      const stored = JSON.parse(await readFile(path.join(userDataDir, 'settings.json'), 'utf8'));
      expect(stored.remoteApproval).toEqual(remoteApproval);
    } finally {
      await rm(userDataDir, { recursive: true, force: true });
    }
  });

  it('원격 호스트의 검증 콜백이 공용 TOTP 등록과 검증을 사용한다', async () => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'task643-totp-'));
    const now = 1_800_000_000_000;
    const store = createTotpStore({
      filePath: path.join(userDataDir, 'remote-totp.bin'),
      now: () => now,
      encryption: {
        isAvailable: () => true,
        encrypt: value => Buffer.from(value),
        decrypt: value => value.toString(),
      },
    });
    try {
      const enrollment = store.begin();
      expect(enrollment.secretBase32).toBeTruthy();
      const code = generateTotp(decodeBase32(enrollment.secretBase32!), now);
      expect(store.confirm(code).ok).toBe(true);
      expect(store.verify(code)).toBe('accepted');
      expect(store.verify(code)).toBe('wrong');
      expect(source('main/ipc/app-services.ts')).toMatch(
        /createRemoteHostService\(\{[\s\S]*?verifyTotp: code => totp\.verify\(code\) === 'accepted'/,
      );
    } finally {
      store.dispose();
      await rm(userDataDir, { recursive: true, force: true });
    }
  });

  it.each(['main/setup/project-documents.ts', 'main/chat/driver-factory.ts'])(
    '%s의 안내가 R4 질문 형식을 명시한다',
    file => {
      const body = source(file);
      for (const rule of ['4~5문장', '6~7문장', '1안·2안·n안', '기타(직접 입력)', 'USER-CHOICE']) {
        expect(body).toContain(rule);
      }
      expect(body).toMatch(/논안 및 기계적 라벨(?:을 쓰지 말라|을 쓰지 않는다| 금지)/);
      expect(body).not.toMatch(/논안과 1안|\*\*논안\*\*|방치 시 불편/);
    },
  );

  it('Studio 설정값이 SessionStage를 거쳐 NativeChatView에 전달된다', () => {
    expect(source('renderer/components/shell/Studio.tsx')).toMatch(
      /<SessionStage\b[\s\S]*?deepResearchMode=\{global\.settings\.deepResearchMode === true\}/,
    );
    expect(source('renderer/components/session/SessionStage.tsx')).toMatch(
      /<NativeChatView\b[\s\S]*?deepResearchMode=\{props\.deepResearchMode\}/,
    );
  });
});
