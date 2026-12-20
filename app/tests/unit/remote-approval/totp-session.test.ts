import { expect, it } from 'vitest';
import { createTotpSession, DEFAULT_TOTP_SESSION_TTL_MS } from '../../../src/main/remote-approval/totp-session';

it('사용자별 1시간 만료를 적용하고 조회로 세션을 연장하지 않는다', () => {
  let now = 10;
  const store = createTotpSession({ now: () => now });
  const expiresAt = store.grant('owner');
  expect(expiresAt).toBe(10 + 3_600_000);
  expect(store.isActive('other')).toBe(false);
  now = expiresAt - 1;
  expect(store.remainingMs('owner')).toBe(1);
  now = expiresAt;
  expect(store.isActive('owner')).toBe(false);
  now -= DEFAULT_TOTP_SESSION_TTL_MS;
  expect(store.isActive('owner')).toBe(false);
});

it('개별 폐기와 OTP 초기화에 필요한 전체 폐기를 지원한다', () => {
  const store = createTotpSession({ now: () => 0 });
  store.grant('owner');
  store.grant('other');
  store.revoke('owner');
  expect(store.isActive('owner')).toBe(false);
  expect(store.isActive('other')).toBe(true);
  store.clear();
  expect(store.remainingMs('other')).toBe(0);
  expect(createTotpSession({ now: () => 0 }).isActive('other')).toBe(false);
});

it.each(['', ' \t\n', ' owner', 'owner '])('빈 값과 공백이 섞인 계정 ID %j를 저장하지 않는다', userId => {
  const store = createTotpSession({ now: () => 0 });
  store.grant('owner');
  expect(store.grant(userId)).toBe(0);
  expect(store.remainingMs(userId)).toBe(0);
  expect(store.isActive(userId)).toBe(false);
  store.revoke(userId);
  expect(store.isActive('owner')).toBe(true);
});

it.each([NaN, Infinity, -Infinity])('유한하지 않은 시계 %s에서 발급과 조회를 거부한다', invalidTime => {
  let time = 0;
  const store = createTotpSession({ now: () => time });
  store.grant('owner');
  time = invalidTime;
  expect(store.remainingMs('owner')).toBe(0);
  expect(store.isActive('owner')).toBe(false);
  expect(store.grant('another')).toBe(0);
  time = 0;
  expect(store.isActive('another')).toBe(false);
});

it('시계가 뒤로 이동해도 남은 시간이 한 시간을 넘지 않는다', () => {
  let time = 1_000;
  const store = createTotpSession({ now: () => time });
  store.grant('owner');
  time = 0;
  expect(store.remainingMs('owner')).toBe(DEFAULT_TOTP_SESSION_TTL_MS);
});

it('발급 상한에서 가장 오래된 활성 항목을 비우고 갱신 시에는 다른 항목을 유지한다', () => {
  const store = createTotpSession({ now: () => 0 });
  const users = Array.from({ length: 257 }, (_, index) => String(index));
  for (const user of users.slice(0, 256)) store.grant(user);
  store.grant('0');
  expect(users.filter(user => store.isActive(user))).toHaveLength(256);
  store.grant('256');
  expect(users.filter(user => store.isActive(user))).toHaveLength(256);
  expect(store.isActive('0')).toBe(true);
  expect(store.isActive('1')).toBe(false);
});

it('발급 상한을 판단하기 전에 만료된 항목부터 비운다', () => {
  let time = 100;
  const store = createTotpSession({ now: () => time });
  store.grant('oldest-active');
  time = 0;
  for (let index = 0; index < 255; ++index) store.grant(String(index));
  time = DEFAULT_TOTP_SESSION_TTL_MS;
  store.grant('new');
  expect(store.isActive('oldest-active')).toBe(true);
  expect(store.isActive('0')).toBe(false);
  expect(store.isActive('new')).toBe(true);
});
