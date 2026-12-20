/**
 * TASK-319 REQ-3 (DEC-407): Discord 일반 문자 알림 `<!-- DISCORD-NOTICE: ... -->` 파서 · 비밀 마스킹 · 중복/속도 제한 · 서비스 발송.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  NOTICE_COOLDOWN_MS, NOTICE_MAX_CHARS, NOTICE_PER_MINUTE, buildDiscordNoticeMessage, createDiscordNoticeLimiter, createRemoteApprovalService,
  extractDiscordNotices, redactSecrets, type DiscordNoticeMessage, type RemoteApprovalSettings,
} from '../../../src/main/remote-approval';

const REDACTED = '***REDACTED***';
const CHANNEL = '123456789012345678';
const OWNER = '111122223333444455';

describe('extractDiscordNotices', () => {
  it('한 줄 단순 텍스트 마커를 info 알림으로 읽는다', () => {
    expect(extractDiscordNotices('작업을 마쳤습니다.\n<!-- DISCORD-NOTICE: 빌드가 끝났습니다 -->\n')).toEqual([{ body: '빌드가 끝났습니다', level: 'info' }]);
  });

  it('JSON 마커를 읽는다(title·body·level)', () => {
    const text = '<!-- DISCORD-NOTICE: {"title":"완료","body":"TASK-319 끝","level":"done"} -->';
    expect(extractDiscordNotices(text)).toEqual([{ title: '완료', body: 'TASK-319 끝', level: 'done' }]);
  });

  it('level이 없거나 알 수 없으면 info로 본다', () => {
    expect(extractDiscordNotices('<!-- DISCORD-NOTICE: {"body":"a"} -->')[0]?.level).toBe('info');
    expect(extractDiscordNotices('<!-- DISCORD-NOTICE: {"body":"a","level":"critical"} -->')[0]?.level).toBe('info');
    expect(extractDiscordNotices('<!-- DISCORD-NOTICE: {"body":"a","level":"warn"} -->')[0]?.level).toBe('warn');
  });

  it('코드펜스 안의 마커는 무시한다(``` 와 ~~~, 더 긴 펜스)', () => {
    const text = [
      '설명입니다.', '```md', '<!-- DISCORD-NOTICE: 예시 문구 -->', '```',
      '~~~', '<!-- DISCORD-NOTICE: 물결 펜스 -->', '~~~',
      '````', '```', '<!-- DISCORD-NOTICE: 안쪽 펜스 -->', '```', '````',
      '<!-- DISCORD-NOTICE: 진짜 -->',
    ].join('\n');
    expect(extractDiscordNotices(text)).toEqual([{ body: '진짜', level: 'info' }]);
  });

  it('닫히지 않은 펜스 뒤의 마커는 무시한다', () => {
    expect(extractDiscordNotices('```\n<!-- DISCORD-NOTICE: 펜스 안 -->')).toEqual([]);
  });

  it('들여쓴 코드 블록·인라인 코드·문장 속 마커는 무시한다', () => {
    expect(extractDiscordNotices('    <!-- DISCORD-NOTICE: 들여쓰기 -->')).toEqual([]);
    expect(extractDiscordNotices('\t<!-- DISCORD-NOTICE: 탭 -->')).toEqual([]);
    expect(extractDiscordNotices('마커는 `<!-- DISCORD-NOTICE: 인라인 -->` 처럼 씁니다')).toEqual([]);
    expect(extractDiscordNotices('앞 글자 <!-- DISCORD-NOTICE: 문장 속 -->')).toEqual([]);
  });

  it('여러 마커를 순서대로 읽고 CRLF도 처리한다', () => {
    const text = '<!-- DISCORD-NOTICE: 하나 -->\r\n중간\r\n<!-- DISCORD-NOTICE: 둘 -->';
    expect(extractDiscordNotices(text).map((n) => n.body)).toEqual(['하나', '둘']);
  });

  it('한 번에 최대 10개만 읽는다', () => {
    const text = Array.from({ length: 30 }, (_, i) => `<!-- DISCORD-NOTICE: n${i} -->`).join('\n');
    expect(extractDiscordNotices(text)).toHaveLength(10);
  });

  it('깨진 JSON·배열·잘못된 형식은 무시한다(원문을 그대로 보내지 않는다)', () => {
    for (const payload of ['{"body":"a"', '{"body":5}', '{"title":5,"body":"a"}', '[1,2]', '{}', '{"body":""}', '']) {
      expect(extractDiscordNotices(`<!-- DISCORD-NOTICE: ${payload} -->`), payload).toEqual([]);
    }
  });

  it('페이로드 안에 -->가 있으면 무시한다', () => {
    expect(extractDiscordNotices('<!-- DISCORD-NOTICE: a --> b -->')).toEqual([]);
    expect(extractDiscordNotices('<!-- DISCORD-NOTICE: {"body":"a --> b"} -->')).toEqual([]);
  });

  it('JSON 이스케이프로 숨긴 비밀도 해석 뒤의 값으로 가린다', () => {
    const [notice] = extractDiscordNotices('<!-- DISCORD-NOTICE: {"body":"key \\u0073k-ABCDEFGHIJKLMNOP end"} -->');
    expect(buildDiscordNoticeMessage(notice!)?.content).not.toContain('ABCDEFGH');
  });

  it('title만 있어도 알림이 된다', () => {
    expect(extractDiscordNotices('<!-- DISCORD-NOTICE: {"title":"제목만"} -->')).toEqual([{ title: '제목만', body: '', level: 'info' }]);
  });

  it('입력이 문자열이 아니면 빈 목록이다', () => {
    expect(extractDiscordNotices(undefined as never)).toEqual([]);
    expect(extractDiscordNotices(null as never)).toEqual([]);
    expect(extractDiscordNotices(5 as never)).toEqual([]);
  });

  it('보이지 않는 글자·제어 문자를 지운다', () => {
    const [notice] = extractDiscordNotices('<!-- DISCORD-NOTICE: 안\u200b녕\u0007하\u202e세요 -->');
    expect(notice?.body).toBe('안녕하세요');
  });
});

describe('redactSecrets', () => {
  const secrets = [
    'sk-abcdefghijklmnop1234', 'sk-ant-api03-AbCdEfGhIjKlMnOpQrSt', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'gho_abcdefghijklmnopqrstuvwxyz0123',
    'github_pat_11ABCDEFG0abcdefghijklmnop', 'AIzaSyA-abcdefghijklmnopqrstuvwxyz01234', 'xai-AbCdEfGhIjKlMnOpQrStUv', 'xoxb-1234-abcdef-ABCDEF',
    'AKIAIOSFODNN7EXAMPLE', 'sk_live_abcdefgh12345678', 'glpat-abcdefghijklmnopqrst', 'npm_abcdefghijklmnopqrstuvwxyz0123',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_-xyz',
  ];

  it.each(secrets)('%s 를 가린다', (secret) => {
    const out = redactSecrets(`앞 ${secret} 뒤`);
    expect(out).toContain(REDACTED);
    expect(out).not.toContain(secret);
    expect(out).not.toContain(secret.slice(4, 14));
  });

  it('Bearer 토큰과 Authorization 헤더를 가린다', () => {
    expect(redactSecrets('Authorization: Bearer abc.DEF-123_xyz==')).not.toContain('abc.DEF');
    expect(redactSecrets('bearer   TOKENVALUE123456')).not.toContain('TOKENVALUE');
  });

  it('이름=값 / 이름: 값 형태의 비밀번호·토큰·키를 가리고 이름은 남긴다', () => {
    const out = redactSecrets('password=hunter2 api_key: ZZZ999 DISCORD_BOT_TOKEN="qwerty123" secret : s3cr3t "passwd": "pw!1"');
    for (const leaked of ['hunter2', 'ZZZ999', 'qwerty123', 's3cr3t', 'pw!1']) expect(out).not.toContain(leaked);
    for (const label of ['password', 'api_key', 'DISCORD_BOT_TOKEN', 'passwd']) expect(out).toContain(label);
  });

  it('한국어 라벨의 비밀번호·토큰을 가린다', () => {
    const out = redactSecrets('비밀번호: abc12345 토큰=XYZ-987 암호：가나다라');
    for (const leaked of ['abc12345', 'XYZ-987', '가나다라']) expect(out).not.toContain(leaked);
  });

  it('PEM 개인 키 블록을 통째로 가린다(끝줄이 잘려도)', () => {
    const pem = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\nabcdef\n-----END PRIVATE KEY-----';
    expect(redactSecrets(`키:\n${pem}\n끝`)).not.toContain('MIIEvQ');
    expect(redactSecrets('-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA')).not.toContain('MIIEow');
  });

  it('40자 이상 불투명 문자열(영문+숫자)을 가린다', () => {
    const opaque = 'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7aB3dE6gH9jK2mN5pQ';
    expect(redactSecrets(`값 ${opaque} 끝`)).not.toContain(opaque);
  });

  it('일반 문장·작업 ID·경로·짧은 해시는 건드리지 않는다', () => {
    for (const plain of ['TASK-319 완료', '빌드가 끝났습니다', 'disk-usage ask-me task-12345678901', 'e2b26b9 커밋', 'C:\\Users\\a\\b\\c.ts', '비밀번호는 안전하게 보관합니다', '토큰 사용량 12%']) {
      expect(redactSecrets(plain), plain).toBe(plain);
    }
  });

  it('보이지 않는 글자를 끼워 넣어도 가린다', () => {
    const out = redactSecrets('s\u200bk-ABCDEFGHIJKLMNOPQR gh\u00adp_abcdefghijklmnopqrstuvwxyz0123');
    expect(out).not.toContain('ABCDEFGH');
    expect(out).not.toContain('abcdefghijklmnop');
  });

  it('여러 번 적용해도 결과가 같다(idempotent)', () => {
    const once = redactSecrets('password=a sk-abcdefghijklmnop1234');
    expect(redactSecrets(once)).toBe(once);
  });

  it('줄바꿈 뒤의 다음 줄 내용은 값으로 보지 않는다', () => {
    expect(redactSecrets('password=\nhello')).toContain('hello');
  });
});

describe('buildDiscordNoticeMessage', () => {
  it('level별 아이콘과 제목·본문을 만든다', () => {
    expect(buildDiscordNoticeMessage({ title: '끝', body: '본문', level: 'done' })?.content).toBe('✅ **끝**\n본문');
    expect(buildDiscordNoticeMessage({ body: '조심', level: 'warn' })?.content).toBe('⚠️ 조심');
    expect(buildDiscordNoticeMessage({ body: '안내', level: 'info' })?.content).toBe('ℹ️ 안내');
  });

  it('멘션을 켜지 않는다(@everyone·@here·사용자·역할)', () => {
    const message = buildDiscordNoticeMessage({ body: '@everyone @here <@123456789012345678> <@&123456789012345678>', level: 'info' });
    expect(message?.allowed_mentions).toEqual({ parse: [] });
  });

  it(`${NOTICE_MAX_CHARS}자를 넘으면 자른다(제목·아이콘 포함 총길이)`, () => {
    const message = buildDiscordNoticeMessage({ title: 't'.repeat(50), body: '가'.repeat(5_000), level: 'info' });
    expect(message?.content.length).toBeLessThanOrEqual(NOTICE_MAX_CHARS);
    expect(message?.content.endsWith('…')).toBe(true);
  });

  it('자르다가 서로게이트 쌍을 깨지 않는다', () => {
    const message = buildDiscordNoticeMessage({ body: '😀'.repeat(2_000), level: 'info' });
    const text = message!.content;
    expect(text.length).toBeLessThanOrEqual(NOTICE_MAX_CHARS);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text)).toBe(false);
  });

  it('비밀은 제목·본문 모두에서 가린다', () => {
    const message = buildDiscordNoticeMessage({ title: 'key sk-abcdefghijklmnop1234', body: 'password=hunter2', level: 'warn' });
    expect(message?.content).not.toMatch(/abcdefghijklmnop|hunter2/);
    expect(message?.content).toContain(REDACTED);
  });

  it('자르기 경계에 걸친 비밀의 앞부분도 남기지 않는다', () => {
    const secret = 'sk-' + 'A1b2C3d4'.repeat(8);
    const body = 'x'.repeat(NOTICE_MAX_CHARS - 20) + ' ' + secret;
    const content = buildDiscordNoticeMessage({ body, level: 'info' })!.content;
    expect(content).not.toContain('sk-A1b2');
    expect(content).not.toContain('A1b2C3d4');
  });

  it('제목과 본문이 모두 비면 null이다', () => {
    expect(buildDiscordNoticeMessage({ body: '   ', level: 'info' })).toBeNull();
    expect(buildDiscordNoticeMessage({ title: '', body: '\u200b\u0007', level: 'info' })).toBeNull();
  });

  it('제목은 한 줄로 만든다', () => {
    expect(buildDiscordNoticeMessage({ title: '가\n나', body: 'b', level: 'info' })?.content).toBe('ℹ️ **가 나**\nb');
  });
});

describe('createDiscordNoticeLimiter', () => {
  const make = (over: { cooldownMs?: number; perMinute?: number } = {}) => {
    const clock = { now: 1_000_000 };
    return { clock, limiter: createDiscordNoticeLimiter({ now: () => clock.now, ...over }) };
  };

  it('기본값은 쿨다운 60초 · 분당 5건이다', () => {
    expect(NOTICE_COOLDOWN_MS).toBe(60_000);
    expect(NOTICE_PER_MINUTE).toBe(5);
  });

  it('같은 내용은 쿨다운 동안 중복으로 막고, 지나면 다시 허용한다', () => {
    const { clock, limiter } = make({ perMinute: 100 });
    expect(limiter.check('같은 글')).toBe('ok');
    clock.now += 59_999;
    expect(limiter.check('같은 글')).toBe('duplicate');
    clock.now += 1;
    expect(limiter.check('같은 글')).toBe('ok');
  });

  it('중복으로 거부된 시도는 쿨다운을 늘리지 않는다', () => {
    const { clock, limiter } = make();
    limiter.check('a');
    clock.now += 30_000;
    expect(limiter.check('a')).toBe('duplicate');
    clock.now += 30_000;
    expect(limiter.check('a')).toBe('ok');
  });

  it('서로 다른 내용은 분당 5건까지 허용하고 6번째를 막는다', () => {
    const { clock, limiter } = make();
    for (let i = 0; i < 5; i += 1) { expect(limiter.check(`m${i}`)).toBe('ok'); clock.now += 1_000; }
    expect(limiter.check('m5')).toBe('rate-limited');
  });

  it('1분이 지나면 속도 제한이 풀린다', () => {
    const { clock, limiter } = make();
    for (let i = 0; i < 5; i += 1) limiter.check(`m${i}`);
    expect(limiter.check('late')).toBe('rate-limited');
    clock.now += 60_000;
    expect(limiter.check('late')).toBe('ok');
  });

  it('거부된 시도는 속도 제한 횟수를 쓰지 않는다', () => {
    const { clock, limiter } = make();
    for (let i = 0; i < 5; i += 1) limiter.check(`m${i}`);
    for (let i = 0; i < 100; i += 1) expect(limiter.check('spam')).toBe('rate-limited');
    clock.now += 60_000;
    expect(limiter.check('spam')).toBe('ok');
  });

  it('내용만 조금씩 바꿔 중복 검사를 피해도 분당 상한은 그대로다', () => {
    const { limiter } = make();
    const results = Array.from({ length: 50 }, (_, i) => limiter.check(`같은 글 ${i}`));
    expect(results.filter((r) => r === 'ok')).toHaveLength(5);
  });

  it('옵션으로 분당 상한을 바꿀 수 있고, 이상한 값은 기본값으로 되돌린다', () => {
    const { limiter } = make({ perMinute: 1 });
    expect(limiter.check('a')).toBe('ok');
    expect(limiter.check('b')).toBe('rate-limited');
    const bad = make({ cooldownMs: Number.NaN, perMinute: -3 });
    for (let i = 0; i < 5; i += 1) expect(bad.limiter.check(`m${i}`)).toBe('ok');
    expect(bad.limiter.check('x')).toBe('rate-limited');
  });

  it('기억하는 내용 수에 상한이 있어 메모리가 늘지 않는다', () => {
    const { clock, limiter } = make({ perMinute: 10_000 });
    for (let i = 0; i < 2_000; i += 1) { limiter.check(`m${i}`); clock.now += 1; }
    expect(limiter.size()).toBeLessThanOrEqual(256);
  });
});

describe('RemoteApprovalService.sendNotice', () => {
  function harness(over: { settings?: Partial<RemoteApprovalSettings> | null; post?: 'ok' | 'offline' | 'throw' | 'none' } = {}) {
    const clock = { now: 1_800_000_000_000 };
    const posts: { channelId: string; message: DiscordNoticeMessage }[] = [];
    const settings = over.settings === null ? undefined : { enabled: true, allowedUserIds: [OWNER], autoRejectMinutes: 30, channelId: CHANNEL, ...over.settings };
    const mode = over.post ?? 'ok';
    const service = createRemoteApprovalService({
      settings: () => settings,
      now: () => clock.now,
      schedule: () => () => undefined,
      decide: async () => false,
      challenge: () => undefined,
      audit: () => undefined,
      ...(mode === 'none' ? {} : {
        postNotice: async (channelId, message) => {
          if (mode === 'throw') throw new Error('discord 500');
          if (mode === 'offline') return false;
          posts.push({ channelId, message });
          return true;
        },
      }),
    });
    return { service, clock, posts };
  }

  it('설정이 켜져 있고 연결되어 있으면 지정 채널에 보낸다', async () => {
    const h = harness();
    expect(await h.service.sendNotice('빌드 완료')).toEqual({ sent: true });
    expect(h.posts).toEqual([{ channelId: CHANNEL, message: { content: 'ℹ️ 빌드 완료', allowed_mentions: { parse: [] } } }]);
  });

  it('지시문 객체도 받는다', async () => {
    const h = harness();
    await h.service.sendNotice({ title: '완료', body: '끝', level: 'done' });
    expect(h.posts[0]?.message.content).toBe('✅ **완료**\n끝');
  });

  it('전송 전에 비밀을 가린다', async () => {
    const h = harness();
    await h.service.sendNotice('token=abcd1234efgh sk-abcdefghijklmnop1234');
    expect(h.posts[0]?.message.content).not.toMatch(/abcd1234|abcdefghijklmnop/);
  });

  it.each([
    ['설정 없음', null], ['꺼짐', { enabled: false }], ['채널 ID 없음', { channelId: undefined }],
    ['채널 ID 형식 오류', { channelId: '12345' }], ['채널 ID가 숫자가 아님', { channelId: 'abc123456789012345678' }],
  ] as const)('%s이면 예외 없이 보내지 않는다', async (_label, settings) => {
    const h = harness({ settings: settings as never });
    const result = await h.service.sendNotice('안녕');
    expect(result.sent).toBe(false);
    expect(h.posts).toEqual([]);
  });

  it('설정 조회가 예외를 던져도 보내지 않고 예외를 내지 않는다', async () => {
    const service = createRemoteApprovalService({
      settings: () => { throw new Error('disk'); }, now: () => 0, schedule: () => () => undefined, decide: async () => false,
      challenge: () => undefined, audit: () => undefined, postNotice: async () => true,
    });
    expect(await service.sendNotice('a')).toMatchObject({ sent: false });
  });

  it('Discord 전송 수단이 없거나 연결이 끊겼으면 not-connected', async () => {
    expect(await harness({ post: 'none' }).service.sendNotice('a')).toEqual({ sent: false, reason: 'not-connected' });
    expect(await harness({ post: 'offline' }).service.sendNotice('a')).toEqual({ sent: false, reason: 'not-connected' });
  });

  it('전송이 예외를 던지면 send-failed(예외 전파 없음)', async () => {
    expect(await harness({ post: 'throw' }).service.sendNotice('a')).toEqual({ sent: false, reason: 'send-failed' });
  });

  it('빈 알림은 empty', async () => {
    const h = harness();
    expect(await h.service.sendNotice('   ')).toEqual({ sent: false, reason: 'empty' });
    expect(await h.service.sendNotice({ body: '', level: 'info' })).toEqual({ sent: false, reason: 'empty' });
    expect(await h.service.sendNotice(undefined as never)).toEqual({ sent: false, reason: 'empty' });
    expect(await h.service.sendNotice(42 as never)).toEqual({ sent: false, reason: 'empty' });
    expect(h.posts).toEqual([]);
  });

  it('같은 내용은 60초 안에 한 번만 보낸다', async () => {
    const h = harness();
    expect(await h.service.sendNotice('같음')).toEqual({ sent: true });
    expect(await h.service.sendNotice('같음')).toEqual({ sent: false, reason: 'duplicate' });
    h.clock.now += NOTICE_COOLDOWN_MS;
    expect(await h.service.sendNotice('같음')).toEqual({ sent: true });
    expect(h.posts).toHaveLength(2);
  });

  it('분당 5건을 넘으면 rate-limited', async () => {
    const h = harness();
    const results = [];
    for (let i = 0; i < 8; i += 1) results.push(await h.service.sendNotice(`알림 ${i}`));
    expect(results.filter((r) => r.sent)).toHaveLength(5);
    expect(results[5]).toEqual({ sent: false, reason: 'rate-limited' });
    expect(h.posts).toHaveLength(5);
  });

  it('보내지 못한 시도(꺼짐)는 속도 제한 횟수를 쓰지 않는다', async () => {
    const h = harness({ settings: { enabled: false } });
    for (let i = 0; i < 20; i += 1) await h.service.sendNotice(`a${i}`);
    h.service.dispose();
    const live = harness();
    for (let i = 0; i < 5; i += 1) expect(await live.service.sendNotice(`b${i}`)).toEqual({ sent: true });
  });

  it('동시에 여러 건을 불러도 상한을 넘기지 않는다', async () => {
    const h = harness();
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => h.service.sendNotice(`동시 ${i}`)));
    expect(results.filter((r) => r.sent)).toHaveLength(5);
    expect(h.posts).toHaveLength(5);
  });

  it('dispose 뒤에는 보내지 않는다', async () => {
    const h = harness();
    h.service.dispose();
    expect(await h.service.sendNotice('a')).toMatchObject({ sent: false });
    expect(h.posts).toEqual([]);
  });

  it('알림 전송이 승인 요청 흐름과 상태를 공유하지 않는다', async () => {
    const h = harness();
    await h.service.sendNotice('a');
    expect(h.service.size()).toBe(0);
  });

  it('extract → sendNotice 연결: 코드펜스 밖 마커만 나간다', async () => {
    const h = harness();
    const text = '```\n<!-- DISCORD-NOTICE: 예시 -->\n```\n<!-- DISCORD-NOTICE: {"title":"끝","body":"api_key=SECRETVALUE99","level":"done"} -->';
    for (const notice of extractDiscordNotices(text)) await h.service.sendNotice(notice);
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0]?.message.content).toContain('✅ **끝**');
    expect(h.posts[0]?.message.content).not.toContain('SECRETVALUE99');
  });

  it('postNotice 인자에 허용 사용자 ID가 섞이지 않는다', async () => {
    const postNotice = vi.fn(async (_channelId: string, _message: DiscordNoticeMessage) => true);
    const service = createRemoteApprovalService({
      settings: () => ({ enabled: true, allowedUserIds: [OWNER], autoRejectMinutes: 30, channelId: CHANNEL }),
      now: () => 0, schedule: () => () => undefined, decide: async () => false, challenge: () => undefined, audit: () => undefined, postNotice,
    });
    await service.sendNotice('a');
    expect(JSON.stringify(postNotice.mock.calls)).not.toContain(OWNER);
  });
});
