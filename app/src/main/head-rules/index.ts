/**
 * Head 고정 규칙(`_ai_hub/00_plan/HEAD_RULES.md`, DEC-80) 고정본·해시·일치 검사.
 * - 고정본(`HEAD_RULES_TEXT`)은 정본과 바이트 동일하다. 대행 Head 브리핑과 새 프로젝트 문서가 원문 그대로 쓴다.
 * - 프로젝트 안의 `HEAD_RULES.md`가 고정본과 같은지는 `verifyHeadRules`로 판정한다.
 *   줄바꿈(CRLF/LF) 차이는 같은 규칙으로 보되, 원시 바이트 해시와 정규화 해시는 구분해 돌려준다.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { HEAD_RULES_TEXT } from './head-rules-text';

export { HEAD_RULES_TEXT };

/** 정본 `HEAD_RULES.md`(UTF-8 무 BOM · LF, 2,588바이트)의 SHA-256. 규칙을 바꿀 때만 DEC와 함께 갱신한다. */
export const HEAD_RULES_SHA256 = '870d5fb986892d15d394c95cadc7e3b04d649c6af16836c96c4a90b90ba2f750';

/** 프로젝트에 둔 규칙 파일의 상대 경로(프로젝트 루트 기준). */
export const HEAD_RULES_RELATIVE_PATH = '_ai_hub/00_plan/HEAD_RULES.md';

/** 브리핑 규칙 블록 바로 아래에 더하는 불일치 경고 한 줄. */
export const HEAD_RULES_MISMATCH_WARNING = '⚠ 프로젝트의 HEAD_RULES.md가 고정본과 다릅니다(고정본을 따르세요)';

export function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

/** CRLF·CR을 LF로 맞춘다(그 밖의 글자는 건드리지 않는다. BOM도 그대로 둬 다른 파일로 본다). */
export function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

export interface HeadRulesVerification {
  /** 줄바꿈을 정규화한 내용이 고정본과 같은가(경고 판단 기준). */
  readonly ok: boolean;
  /** 고정 해시(고정본). */
  readonly expected: string;
  /** 줄바꿈을 정규화한 내용의 해시. */
  readonly actual: string;
  /** 정규화하지 않은 원시 UTF-8 바이트의 해시(CRLF 파일이면 `actual`과 다르다). */
  readonly rawActual: string;
  /** 원시 바이트가 고정본과 완전히 같은가. */
  readonly rawOk: boolean;
}

export function verifyHeadRules(content: string): HeadRulesVerification {
  const actual = sha256(normalizeNewlines(content));
  const rawActual = sha256(content);
  return { ok: actual === HEAD_RULES_SHA256, expected: HEAD_RULES_SHA256, actual, rawActual, rawOk: rawActual === HEAD_RULES_SHA256 };
}

export type ProjectHeadRulesStatus = 'ok' | 'drift' | 'unreadable' | 'missing';

export interface ProjectHeadRulesCheck {
  readonly status: ProjectHeadRulesStatus;
  /** 사용자에게 보여 줘도 되는 한 줄 설명. 프로젝트 파일의 내용은 담지 않는다(상태만). */
  readonly detail: string;
}

const CHECK_DETAIL: Readonly<Record<ProjectHeadRulesStatus, string>> = {
  ok: '프로젝트의 HEAD_RULES.md가 고정본과 같습니다.',
  drift: '프로젝트의 HEAD_RULES.md가 고정본과 다릅니다.',
  unreadable: '프로젝트의 HEAD_RULES.md를 읽을 수 없습니다.',
  missing: '프로젝트에 HEAD_RULES.md가 없습니다(이전 프로젝트).',
};

/**
 * 프로젝트의 `_ai_hub/00_plan/HEAD_RULES.md`를 고정본과 대조한다(읽기 전용, 부수 효과 없음).
 * - `ok`: 줄바꿈(CRLF/LF)만 달라도 같은 내용이면 ok. `drift`: 내용이 다름. `unreadable`: 파일이 있는데 읽지 못함(폴더로 바뀜·권한 오류 등).
 *   `missing`: 파일이 없음(이전 프로젝트 — 대조하지 않는다).
 * - `failover/brief-builder.ts`의 경고 판정과 같은 의미다(drift·unreadable이면 경고, ok·missing이면 조용). 두 판정이 같다는 것은 테스트가 고정한다.
 *
 * 추후 "프로젝트를 열 때 점검"(1안)으로 올리는 방법: 프로젝트를 여는 지점(`ipc/app-services.ts`의 프로젝트 활성화 흐름)에서 이 함수를 불러
 * `drift`·`unreadable`이면 허브 경고로 화면에 표시한다. 그러려면 계약 `HubWarningCode`(`contracts/hub-events.ts`)에 새 코드(예: `HEAD_RULES_DRIFT`)를
 * 더하고 `hub-watcher/**`·`ipc/app-services.ts` 배선과 렌더러 표시가 필요하다(이 함수 자체는 바꾸지 않는다).
 */
export async function checkProjectHeadRules(input: { readonly projectRoot: string } | { readonly content: string }): Promise<ProjectHeadRulesCheck> {
  let content: string;
  if ('content' in input) {
    content = input.content;
  } else {
    try {
      content = await readFile(path.join(input.projectRoot, ...HEAD_RULES_RELATIVE_PATH.split('/')), 'utf8');
    } catch (error) {
      const status = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
      return { status, detail: CHECK_DETAIL[status] };
    }
  }
  const status = verifyHeadRules(content).ok ? 'ok' : 'drift';
  return { status, detail: CHECK_DETAIL[status] };
}
