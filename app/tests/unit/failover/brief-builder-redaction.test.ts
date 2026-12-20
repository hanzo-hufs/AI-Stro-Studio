import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { redactHandoverText } from '../../../src/main/failover/brief-builder';

const mask = '[비밀값 마스킹]';

describe('인계 브리핑 마스킹', () => {
  it.each([
    ['AWS 액세스 키', 'AKIA0000000000000000'],
    ['AWS 임시 액세스 키', 'ASIA0000000000000000'],
    ['JWT', 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0ZXN0In0.synthetic'],
    ['Slack', 'xoxb-00000000-00000000-synthetic'],
    ['Google API 키', 'AIza' + '0'.repeat(35)],
    ['Anthropic', 'sk-ant-synthetic-placeholder'],
    ['OpenAI 프로젝트 키', 'sk-proj-synthetic-placeholder'],
    ['Stripe 비밀키', 'sk_live_synthetic_placeholder'],
    ['Stripe 제한 키', 'rk_live_synthetic_placeholder'],
    ['GitHub 클래식 토큰', 'ghp_' + '0'.repeat(20)],
    ['GitHub 세분화 토큰', 'github_pat_' + '0'.repeat(20)],
  ])('%s를 가린다', (_label, value) => {
    expect(redactHandoverText('값 (' + value + ') 확인')).toBe('값 (' + mask + ') 확인');
  });

  it.each(['aws_secret_access_key', 'password', 'passwd', 'pwd', 'secret', 'token', 'api_key', 'api-key', 'apiKey', 'client_secret'])
    ('%s 할당의 값만 가린다', (key) => {
      expect(redactHandoverText(key + ' = synthetic-value;')).toBe(key + ' = ' + mask + ';');
    });

  it('JSON 키와 이스케이프된 따옴표가 포함된 문자열 값을 처리한다', () => {
    expect(redactHandoverText('{"password": "demo \\"quoted\\" value", "enabled": true}'))
      .toBe('{"password": "' + mask + '", "enabled": true}');
  });

  it('작은따옴표 안의 공백을 포함한 비밀값을 전부 가린다', () => {
    expect(redactHandoverText("token: 'synthetic value'")).toBe("token: '" + mask + "'");
  });

  it('여러 줄 개인키 블록 전체를 가리고 주변 문장을 보존한다', () => {
    const block = '-----BEGIN RSA PRIVATE KEY-----\r\nsynthetic\r\n-----END RSA PRIVATE KEY-----';
    expect(redactHandoverText('이전\r\n' + block + '\r\n다음')).toBe('이전\r\n' + mask + '\r\n다음');
  });

  it('끝이 잘린 개인키도 가린다', () => {
    expect(redactHandoverText('앞\n-----BEGIN OPENSSH PRIVATE KEY-----\nsynthetic')).toBe('앞\n' + mask);
  });

  it('URL 사용자정보를 가리고 호스트와 경로를 보존한다', () => {
    expect(redactHandoverText('https://demo:sample%40value@example.test/docs'))
      .toBe('https://' + mask + '@example.test/docs');
  });

  it.each(['010-0000-0000', '0110000000', '01900000000'])('휴대전화번호 %s를 가린다', (value) => {
    expect(redactHandoverText('연락처 ' + value)).toBe('연락처 [전화번호 마스킹]');
  });

  it('Bearer와 이메일의 기존 마스킹 형식을 보존한다', () => {
    expect(redactHandoverText('Bearer demo.value= / dev@example.test'))
      .toBe('Bearer ' + mask + ' / [이메일 마스킹]');
  });

  it.each([
    ['40자 커밋 해시', 'a105d41c80d6bf204594b06d4408b47c68b0616e'],
    ['SHA-256', '23511056e74d14460833b2df12f7e4c4e1d367800edade3bb70c450a9cf59d22'],
    ['UUID', '415feaf0-9bb1-42ab-8ff5-636b05d872ec'],
    ['Windows 경로', 'C:\\projects\\example\\README.md'],
    ['상대 파일 경로', 'app/src/main/failover/brief-builder.ts'],
    ['작업 ID', 'TASK-042-R1'],
    ['비밀번호 단어', 'password 단어의 의미를 설명합니다.'],
    ['함수 호출', 'const token = getToken()'],
    ['공백이 있는 멤버 함수 호출', 'const token = service.getToken ()'],
    ['한국어 문장', '보고서를 업데이트하고 검증 결과를 정리합니다.'],
    ['버전', 'v1.1.3-beta.1'],
    ['일반 URL', 'https://example.test:3080/docs?q=intro'],
    ['긴 숫자 식별자', '번호 00101000000001'],
    ['일반 이메일 문서 경로', 'docs/email/templates.md'],
  ])('%s를 보존한다', (_label, value) => {
    expect(redactHandoverText(value)).toBe(value);
  });

  it('10만 자 입력의 마스킹을 100ms 이내에 마친다', () => {
    const sample = ' token : '.repeat(4_000) + ' 이 문장은 그대로 유지 ' + ' AKIA0000000000000000';
    const input = sample.padStart(100_000, 'a');
    expect(input.length).toBe(100_000);
    const start = performance.now();
    const result = redactHandoverText(input);
    const elapsed = performance.now() - start;
    expect(result).toContain(mask);
    expect(result).not.toContain('AKIA0000000000000000');
    expect(elapsed).toBeLessThan(100);
  });
});
