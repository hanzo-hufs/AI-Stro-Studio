/**
 * CLI 버전 가드(G-17).
 * 드라이버의 `supportedVersions` 범위 밖이거나 버전을 알 수 없으면 CLI를 띄우지 않는다.
 * 범위 판정은 기존 `adapters/common.ts`의 `parseVersion`·`satisfiesRange`를 그대로 쓴다.
 * TASK-216: 판정 규칙은 그대로 두고, 조회 실패 원인 한 구절만 문구에 덧붙인다.
 */

import { parseVersion, satisfiesRange } from '../../adapters/common';
import type { ChatEventInput } from './event-bus';

export type VersionCheck =
  | { readonly ok: true; readonly version: string }
  | { readonly ok: false; readonly version: string | null; readonly reason: 'unknown-version' | 'out-of-range'; readonly cause?: string };

export type FailedVersionCheck = Extract<VersionCheck, { ok: false }>;

/** probeVersion이 드라이버에 넘기는 실패 표식. parseVersion이 x.y.z로 읽지 않는다. */
export const VERSION_PROBE_FAIL_PREFIX = 'AI-STRO-PROBE-FAIL:';

export type VersionProbeFailure =
  | { readonly type: 'not-found' }
  | { readonly type: 'timeout'; readonly seconds: number }
  | { readonly type: 'exit'; readonly code: number }
  | { readonly type: 'no-version'; readonly output: string };

/** 비밀·제어문자가 문구에 새지 않게 출력 앞 80자만 남긴다. */
export function sanitizeProbeSnippet(output: string): string {
  return output.replace(/[\u0000-\u001F\u007F-\u009F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function encodeVersionProbeFailure(failure: VersionProbeFailure): string {
  switch (failure.type) {
    case 'not-found':
      return `${VERSION_PROBE_FAIL_PREFIX}not-found`;
    case 'timeout':
      return `${VERSION_PROBE_FAIL_PREFIX}timeout:${failure.seconds}`;
    case 'exit':
      return `${VERSION_PROBE_FAIL_PREFIX}exit:${failure.code}`;
    case 'no-version':
      return `${VERSION_PROBE_FAIL_PREFIX}no-version:${sanitizeProbeSnippet(failure.output)}`;
  }
}

export function versionProbeFailureCause(output: string | null): string | undefined {
  if (output === null || !output.startsWith(VERSION_PROBE_FAIL_PREFIX)) return undefined;
  const body = output.slice(VERSION_PROBE_FAIL_PREFIX.length);
  if (body === 'not-found') return '실행 파일을 PATH에서 못 찾음';
  const timeout = /^timeout:(\d+)$/.exec(body);
  if (timeout?.[1] !== undefined) return `제한 시간 ${timeout[1]}초 안에 응답 없음`;
  const exit = /^exit:(\d+)$/.exec(body);
  if (exit?.[1] !== undefined) return `종료 코드 ${exit[1]}으로 비정상 종료`;
  if (body.startsWith('no-version:')) return `출력에서 버전 숫자를 찾지 못함(${body.slice('no-version:'.length)})`;
  return undefined;
}

/**
 * @param versionOutput `--version` 출력 또는 버전 문자열. 조회에 실패했으면 null.
 * @param supportedRange 공백으로 구분한 범위(예: ">=2.1.0 <3.0.0"). 해석할 수 없는 범위는 통과시키지 않는다.
 */
export function checkCliVersion(versionOutput: string | null, supportedRange: string): VersionCheck {
  const version = versionOutput === null ? null : parseVersion(versionOutput);
  if (version === null) {
    const cause = versionProbeFailureCause(versionOutput);
    return cause === undefined
      ? { ok: false, version: null, reason: 'unknown-version' }
      : { ok: false, version: null, reason: 'unknown-version', cause };
  }
  if (!satisfiesRange(version, supportedRange)) return { ok: false, version, reason: 'out-of-range' };
  return { ok: true, version };
}

export function versionGateMessage(check: FailedVersionCheck, cliName: string, supportedRange: string): string {
  const base = check.reason === 'unknown-version'
    ? `${cliName} 버전을 확인하지 못해 실행하지 않았습니다. 지원 범위: ${supportedRange}`
    : `${cliName} ${check.version} 버전은 지원 범위(${supportedRange}) 밖이라 실행하지 않았습니다.`;
  return check.cause === undefined ? base : `${base} — ${check.cause}`;
}

/** 막힌 결과를 `turn.error(code: 'protocol', gateRule: 'G-17')`로 바꾼다. */
export function versionGateEvent(
  check: FailedVersionCheck,
  cliName: string,
  supportedRange: string,
): Extract<ChatEventInput, { type: 'turn.error' }> {
  return {
    type: 'turn.error',
    turnId: null,
    code: 'protocol',
    message: versionGateMessage(check, cliName, supportedRange),
    retryable: false,
    gateRule: 'G-17',
  };
}
