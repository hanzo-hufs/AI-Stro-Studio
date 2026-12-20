/**
 * TASK-327: 앱 버전 교체 감지 · 인앱 사용설명서 패치노트 추출 · Head 첫 턴 브리핑 지시문 포맷.
 * 순수 모듈이며 파일 읽기·쓰기는 호출자가 넘긴 경로에만 수행한다.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const VERSION_HEADING = /^###\s+v?(\S+)(?:\s|$)/;
const VERSION_TOKEN = /^v?(\d+(?:\.\d+)*)(?=$|\s|\()/;
const ELLIPSIS = '…';

function normalizeVersion(version: string): string {
  const trimmed = version.trim();
  const match = /^v?(\d+(?:\.\d+)*)$/.exec(trimmed);
  return match ? match[1]! : trimmed;
}

function findPatchNotesRange(lines: readonly string[]): { readonly start: number; readonly end: number } | null {
  const pnIndex = lines.findIndex(line => /^##\s+\[PN\]/.test(line));
  if (pnIndex === -1) return null;
  const nextSection = lines.findIndex((line, index) => index > pnIndex && /^##\s+/.test(line));
  return { start: pnIndex + 1, end: nextSection === -1 ? lines.length : nextSection };
}

function findVersionBlock(lines: readonly string[], start: number, end: number, version: string): { readonly start: number; readonly end: number } | null {
  const wanted = normalizeVersion(version);
  const blockStart = lines.findIndex((line, index) => {
    if (index < start || index >= end) return false;
    const match = VERSION_HEADING.exec(line);
    if (!match) return false;
    const token = VERSION_TOKEN.exec(match[1] ?? '');
    return token !== null && token[1] === wanted;
  });
  if (blockStart === -1) return null;
  let blockEnd = end;
  for (let index = blockStart + 1; index < end; index += 1) {
    if (/^###\s+/.test(lines[index]!) || /^##\s+/.test(lines[index]!)) {
      blockEnd = index;
      break;
    }
  }
  return { start: blockStart, end: blockEnd };
}

function truncatePatchNotes(block: string, maxChars: number): string {
  if (block.length <= maxChars) return block;
  if (maxChars <= ELLIPSIS.length) return ELLIPSIS;
  const limit = maxChars - ELLIPSIS.length;
  const head = block.slice(0, limit + 1);
  const lastNewline = head.lastIndexOf('\n');
  const cut = lastNewline > 0 ? head.slice(0, lastNewline) : block.slice(0, limit);
  return `${cut.trimEnd()}${ELLIPSIS}`;
}

/**
 * `[PN]` 패치노트 섹션 안에서 `### v${version}` 블록을 다음 `###`/`##` 헤딩 직전까지 추출한다.
 * 버전 블록이 없으면 `null`, `maxChars`를 넘으면 줄 경계(한 줄이면 글자 경계)에서 자르고 `…`를 붙인다.
 */
export function extractVersionPatchNotes(manualMarkdown: string, version: string, maxChars = 1_200): string | null {
  const lines = manualMarkdown.split(/\r?\n/);
  const section = findPatchNotesRange(lines);
  if (section === null) return null;
  const block = findVersionBlock(lines, section.start, section.end, version);
  if (block === null) return null;
  const text = lines.slice(block.start, block.end).join('\n').trimEnd();
  if (text === '') return null;
  return truncatePatchNotes(text, maxChars);
}

interface VersionState { readonly lastVersion: string }

function readLastVersion(stateFilePath: string): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(stateFilePath, 'utf8'));
    if (parsed === null || typeof parsed !== 'object') return null;
    const lastVersion = (parsed as Partial<VersionState>).lastVersion;
    if (typeof lastVersion !== 'string') return null;
    const trimmed = lastVersion.trim();
    return trimmed === '' ? null : trimmed;
  } catch {
    return null;
  }
}

function sameVersion(a: string, b: string): boolean {
  return normalizeVersion(a) === normalizeVersion(b);
}

/**
 * `stateFilePath`의 `{ lastVersion }` 기준으로 앱 업그레이드 여부를 판정한다.
 * - 파일 없음·손상: `previousVersion`은 `null`. `hasExistingProjects`가 참이면 기존 설치판의 업그레이드로 보고 `upgraded: true`.
 * - `previousVersion === null`이고 기존 프로젝트도 없으면 완전 첫 설치 신규 유저이므로 `upgraded: false`.
 *   이 경우 호출자가 `markVersionBriefed(stateFilePath, currentVersion)`로 기준 버전을 기록하면 다음 실행부터 비교 기준이 생긴다.
 * - `previousVersion !== null`: 버전이 다르면 `upgraded: true`, 같으면 `upgraded: false`.
 */
export function checkAppVersionUpgrade(input: {
  readonly stateFilePath: string;
  readonly currentVersion: string;
  readonly hasExistingProjects: boolean;
}): { readonly upgraded: boolean; readonly previousVersion: string | null; readonly currentVersion: string } {
  const previousVersion = readLastVersion(input.stateFilePath);
  let upgraded = false;
  if (previousVersion !== null) {
    upgraded = !sameVersion(previousVersion, input.currentVersion);
  } else {
    upgraded = input.hasExistingProjects;
  }
  return { upgraded, previousVersion, currentVersion: input.currentVersion };
}

/** 브리핑 완료 버전을 `{ lastVersion }` JSON으로 원자 저장한다. 부모 폴더를 만들고 실패는 무해 처리한다. */
export function markVersionBriefed(stateFilePath: string, version: string): void {
  const temp = `${stateFilePath}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    mkdirSync(path.dirname(stateFilePath), { recursive: true });
    writeFileSync(temp, `${JSON.stringify({ lastVersion: version })}\n`, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, stateFilePath);
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* 정리 실패는 저장 실패와 무관하다. */ }
  }
}

/**
 * Head 세션 첫 턴 `handover`에 합쳐 넣을 한국어 브리핑 지시 블록을 만든다.
 * 패치노트 원문이 없으면 버전 교체 사실만 안내한다.
 */
export function formatVersionUpgradeHandover(input: {
  readonly previousVersion: string | null;
  readonly currentVersion: string;
  readonly patchNotes: string | null;
}): string {
  const current = input.currentVersion.trim();
  const previous = input.previousVersion?.trim() ?? '';
  const currentLabel = current.startsWith('v') ? current : `v${current}`;
  const previousLabel = previous === '' ? '' : (previous.startsWith('v') ? previous : `v${previous}`);
  const header = previousLabel === ''
    ? `## 앱 버전 업데이트 브리핑 (${currentLabel} 업데이트)`
    : `## 앱 버전 업데이트 브리핑 (${previousLabel} → ${currentLabel})`;
  const instruction = '방금 앱이 새 버전으로 업데이트되었습니다. 이번 첫 응답에서 사용자에게 새롭게 바뀐 핵심 기능을 쉬운 한국어 3~5줄로 간략히 브리핑해 주세요.';
  const parts = [header, instruction];
  const notes = input.patchNotes?.trim() ?? '';
  parts.push(notes === '' ? '- 별도 패치노트 원문이 없습니다. 버전이 교체된 사실만 간결히 안내하세요.' : `### 패치노트 원문 요약\n${notes}`);
  return parts.join('\n\n');
}
