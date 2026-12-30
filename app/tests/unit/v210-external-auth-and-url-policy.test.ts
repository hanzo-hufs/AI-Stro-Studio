import { describe, expect, it } from 'vitest';

import { isAllowedExternalBrowserUrl } from '../../src/main/security/external-url';
import { stripInternalBackendMarkers } from '../../src/renderer/logic/backend-markers';

describe('외부 브라우저 URL 정책', () => {
  it.each([
    'https://github.com/owner/repo/releases',
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture&redirect_uri=http%3A%2F%2F127.0.0.1%2Fcallback',
    'https://drive.google.com/',
    'https://console.anthropic.com/',
    'https://auth.openai.com/',
    'https://dash.cloudflare.com/',
  ])('공식 HTTPS 주소를 허용한다 (%s)', (url) => {
    expect(isAllowedExternalBrowserUrl(url)).toBe(true);
  });

  it.each([
    'http://accounts.google.com/',
    'javascript:alert(1)',
    'file:///C:/Windows',
    'data:text/plain,hello',
    'mailto:example@example.com',
    'ms-settings:',
    'https://user:pass@github.com/',
    'https://@github.com/',
    'https://evil.example.com/',
    'https://github.com.evil.com/',
    'https://localhost/',
    'https://127.0.0.1/callback',
    'https://10.0.0.1/',
    'https://192.168.0.1/',
    'https://172.31.0.1/',
    'https://[::1]/',
    'https://github.com/a b',
    'https://github.com/a\u0001b',
    ' https://github.com/',
    'https://git\thub.com/',
    'https://github.com:8443/',
    'https:///github.com/',
    'https:\\github.com\\',
  ])('허용 범위 밖 주소를 차단한다 (%j)', (url) => {
    expect(isAllowedExternalBrowserUrl(url)).toBe(false);
  });
});

describe('외부 플러그인 카드', () => {
  const card = '<plugin-card catalog-id="gdrive"></plugin-card>';
  const notice = '🔌 외부 플러그인 로그인 필요 (gdrive) — 외부 브라우저 로그인 링크 또는 해당 CLI에서 인증을 완료해 주세요.';

  it('닫는 태그와 자체 닫힘 태그를 안내로 변환한다', () => {
    expect(stripInternalBackendMarkers(card)).toBe(notice);
    expect(stripInternalBackendMarkers('<plugin-card catalog-id="gdrive" />')).toBe(notice);
  });

  it('코드펜스 안의 예시와 펜스 밖의 안내를 함께 보존한다', () => {
    for (const fence of ['```', '~~~']) {
      const example = [fence, card, fence].join('\n');
      expect(stripInternalBackendMarkers(example)).toBe(example);
      expect(stripInternalBackendMarkers(`${example}\n\n${card}`)).toBe(`${example}\n\n${notice}`);
    }
  });

  it('잘못된 ID와 추가 속성은 로그인 안내로 변환하지 않는다', () => {
    const invalid = '<plugin-card catalog-id="invalid.id" />';
    const extra = '<plugin-card catalog-id="gdrive" href="https://example.com" />';
    expect(stripInternalBackendMarkers(invalid)).toBe(invalid);
    expect(stripInternalBackendMarkers(extra)).toBe(extra);
  });
});
