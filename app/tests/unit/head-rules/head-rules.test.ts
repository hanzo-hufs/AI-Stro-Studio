/**
 * TASK-069 REQ-1 (DEC-80): Head 고정 규칙 고정본·해시·일치 검사.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HEAD_RULES_RELATIVE_PATH, HEAD_RULES_SHA256, HEAD_RULES_TEXT, normalizeNewlines, sha256, verifyHeadRules,
} from '../../../src/main/head-rules';

const CANONICAL = resolve(__dirname, '../../../../', HEAD_RULES_RELATIVE_PATH);
const PINNED = '870d5fb986892d15d394c95cadc7e3b04d649c6af16836c96c4a90b90ba2f750';

describe('Head 고정 규칙 고정본', () => {
  it('고정본의 SHA-256이 고정 해시이며 지시서가 정한 값(870d5fb9…f750)과 같다', () => {
    expect(HEAD_RULES_SHA256).toBe(PINNED);
    expect(sha256(HEAD_RULES_TEXT)).toBe(HEAD_RULES_SHA256);
  });

  it('정본 HEAD_RULES.md의 원시 바이트와 동일하다(파일이 없으면 건너뛰지 않고 실패)', () => {
    expect(existsSync(CANONICAL), `정본이 있어야 합니다: ${CANONICAL}`).toBe(true);
    const bytes = readFileSync(CANONICAL);
    expect(Buffer.from(HEAD_RULES_TEXT, 'utf8').equals(bytes)).toBe(true);
    expect(bytes.length).toBe(2588);
    expect(bytes.includes(0x0d)).toBe(false); // CR 0
    expect(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false); // BOM 없음
    expect(sha256(bytes)).toBe(HEAD_RULES_SHA256);
  });

  it('R1~R4와 고정 규칙 머리말을 모두 담는다', () => {
    for (const heading of ['## R1.', '## R2.', '## R3.', '## R4.']) expect(HEAD_RULES_TEXT).toContain(heading);
    expect(HEAD_RULES_TEXT.startsWith('# HEAD_RULES — Head 답변 고정 규칙\n')).toBe(true);
    expect(HEAD_RULES_TEXT.endsWith('먼저 확인한다.\n')).toBe(true);
  });
});

describe('verifyHeadRules', () => {
  it('고정본과 같으면 ok이고 원시 해시도 같다', () => {
    expect(verifyHeadRules(HEAD_RULES_TEXT)).toEqual({
      ok: true, rawOk: true, expected: PINNED, actual: PINNED, rawActual: PINNED,
    });
  });

  it('CRLF로 저장된 같은 내용은 ok이지만 원시 바이트 해시는 다르다(구분해 기록)', () => {
    const crlf = HEAD_RULES_TEXT.replace(/\n/g, '\r\n');
    const result = verifyHeadRules(crlf);
    expect(result.ok).toBe(true);
    expect(result.actual).toBe(PINNED);
    expect(result.rawOk).toBe(false);
    expect(result.rawActual).not.toBe(PINNED);
    expect(result.rawActual).toBe(sha256(crlf));
  });

  it('한 글자만 바뀌어도 실패한다', () => {
    const tampered = HEAD_RULES_TEXT.replace('45% 이상', '46% 이상');
    expect(tampered).not.toBe(HEAD_RULES_TEXT);
    const result = verifyHeadRules(tampered);
    expect(result.ok).toBe(false);
    expect(result.rawOk).toBe(false);
    expect(result.actual).not.toBe(PINNED);
    expect(result.expected).toBe(PINNED);
  });

  it('글자가 빠지거나 덧붙거나 BOM이 붙어도 실패한다', () => {
    expect(verifyHeadRules(HEAD_RULES_TEXT.slice(0, -1)).ok).toBe(false);
    expect(verifyHeadRules(`${HEAD_RULES_TEXT} `).ok).toBe(false);
    expect(verifyHeadRules(`﻿${HEAD_RULES_TEXT}`).ok).toBe(false);
    expect(verifyHeadRules('').ok).toBe(false);
  });

  it('줄바꿈 정규화는 CRLF와 단독 CR만 LF로 바꾼다', () => {
    expect(normalizeNewlines('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
  });
});
