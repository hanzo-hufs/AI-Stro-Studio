import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import type { IpcInvokeMap, ProjectRuleFileName } from '../../../contracts/ipc-channels';
import { MAX_WORKSPACE_READ_BYTES, readBoundedFile } from '../hub-watcher/workspace-path';
import { stageAtomicFile } from './atomic-file';

const RULE_FILES = ['START.md', 'GEMINI.md', 'CLAUDE.md', 'GPT.md', 'DEEPSEEK.md', 'GROK.md', 'AGENTS.md', 'COPILOT.md'] as const satisfies readonly ProjectRuleFileName[];
/** 사용자가 링크로 바꿔 둔 경우가 많은 문서. 링크면 전체 읽기·공통 규칙 저장을 막지 않고 그 파일만 건너뛴다. */
const isLinkTolerant = (name: ProjectRuleFileName): boolean => name === 'AGENTS.md' || name === 'COPILOT.md';
const COMMON_START = '<!-- AISTRO-COMMON-RULES:START -->';
const COMMON_END = '<!-- AISTRO-COMMON-RULES:END -->';
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

type RuleWrite = IpcInvokeMap['project:rules-write']['request'];
type StagedFile = Awaited<ReturnType<typeof stageAtomicFile>>;
type RuleFile = { readonly bytes: Buffer; readonly content: string; readonly mode: number };
export interface ProjectRulesSnapshot {
  readonly commonRules: string;
  readonly files: Record<ProjectRuleFileName, string | null>;
  /** 파일이 없음. 새로 만들어도 안전하다. */
  readonly missing: readonly string[];
  /** 파일은 있으나 읽지 못함(인코딩 손상·잠금·링크). 덮어쓰면 원문을 잃는다. */
  readonly unreadable: readonly string[];
}
type RuleReplacement = {
  readonly name: ProjectRuleFileName;
  readonly file: string;
  readonly previous: RuleFile;
  readonly backup: StagedFile;
  readonly replacement: StagedFile;
};

function pathKey(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

/** root별 규칙 읽기·쓰기를 한 줄로 세워 동시 호출이 서로의 중간 상태를 읽지 않게 한다. */
const rootQueues = new Map<string, Promise<unknown>>();

function serializedByRoot<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const key = pathKey(path.resolve(root));
  const previous = rootQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  rootQueues.set(key, next);
  void next.finally(() => { if (rootQueues.get(key) === next) rootQueues.delete(key); }).catch(() => undefined);
  return next;
}

const TRANSIENT_READ_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const READ_RETRY_MS = [40, 120, 240] as const;

function isTransientError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && TRANSIENT_READ_CODES.has(code);
}

async function withTransientRetry<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientError(error) || attempt >= READ_RETRY_MS.length) throw error;
      await new Promise((resolve) => { setTimeout(resolve, READ_RETRY_MS[attempt]!); });
    }
  }
}

class RuleDecodeError extends Error {}
class RuleKindError extends Error {}

/** 마지막 읽기에서 읽지 못한 파일(root별). 빈 편집 화면의 내용으로 원문을 덮어쓰는 저장을 막는 데 쓴다. */
const unreadableByRoot = new Map<string, ReadonlySet<string>>();

export async function assertProjectDirectory(root: string): Promise<void> {
  if (!path.isAbsolute(root) || path.resolve(root) === path.parse(root).root || /^[\\/]{2}/.test(root)) {
    throw new Error('등록된 로컬 프로젝트 폴더가 필요합니다.');
  }
  if (pathKey(await realpath(root)) !== pathKey(root) || !(await lstat(root)).isDirectory()) {
    throw new Error('등록된 프로젝트 폴더의 위치를 확인할 수 없습니다.');
  }
}

async function readRule(file: string): Promise<RuleFile | null> {
  return withTransientRetry(async () => {
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (info === null) return null;
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_WORKSPACE_READ_BYTES) throw new RuleKindError('프로젝트 규칙은 일반 파일이어야 합니다.');
    const source = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const opened = await source.stat();
      if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== info.ino || opened.dev !== info.dev) {
        throw new Error('규칙 파일이 읽는 도중 변경되었습니다.');
      }
      const bytes = await readBoundedFile(source, opened.size, MAX_WORKSPACE_READ_BYTES);
      let content: string;
      try {
        content = decoder.decode(bytes);
      } catch {
        throw new RuleDecodeError('규칙 파일을 UTF-8 텍스트로 읽을 수 없습니다.');
      }
      return { bytes, content, mode: opened.mode & 0o777 };
    } finally {
      await source.close().catch(() => undefined);
    }
  });
}

function commonBlock(content: string): { start: number; end: number; rules: string } | null {
  const start = content.indexOf(COMMON_START);
  const close = content.indexOf(COMMON_END);
  if (start === -1 && close === -1) return null;
  if (start === -1 || close < start || content.indexOf(COMMON_START, start + COMMON_START.length) !== -1 ||
      content.indexOf(COMMON_END, close + COMMON_END.length) !== -1) {
    throw new Error('공통 규칙의 시작 또는 끝 표시를 확인하세요.');
  }
  const end = close + COMMON_END.length;
  const body = content.slice(start + COMMON_START.length, close);
  if (!/^[\t ]*\r?\n/.test(body) || !/\r?\n[\t ]*$/.test(body)) {
    throw new Error('공통 규칙의 시작 또는 끝 표시를 확인하세요.');
  }
  const rules = body.replace(/^[\t ]*\r?\n/, '').replace(/\r?\n[\t ]*$/, '').replace(/\r\n/g, '\n');
  return { start, end, rules };
}

function withCommonRules(content: string, rules: string): string {
  const previous = commonBlock(content);
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const block = `${COMMON_START}${eol}${rules.replace(/\r?\n/g, eol)}${eol}${COMMON_END}`;
  if (previous !== null) return content.slice(0, previous.start) + block + content.slice(previous.end);
  let separator = '';
  if (content !== '' && !content.endsWith(eol + eol)) separator = content.endsWith(eol) ? eol : eol + eol;
  return `${content}${separator}${block}${eol}`;
}

async function readProjectRulesUnlocked(root: string): Promise<ProjectRulesSnapshot> {
  await assertProjectDirectory(root);
  const files = { 'START.md': null, 'GEMINI.md': null, 'CLAUDE.md': null, 'GPT.md': null, 'DEEPSEEK.md': null, 'GROK.md': null, 'AGENTS.md': null, 'COPILOT.md': null } as Record<ProjectRuleFileName, string | null>;
  const missing: string[] = [];
  const unreadable: string[] = [];
  let commonRules: string | undefined;
  for (const file of RULE_FILES) {
    let document: RuleFile | null;
    try {
      document = await readRule(path.join(root, file));
    } catch (error) {
      // 링크·일반 파일이 아닌 대상은 기존처럼 거부하되, 인코딩 손상·일시 잠금 파일은 null로 격리해 나머지를 읽는다.
      if (error instanceof RuleDecodeError || isTransientError(error) || (isLinkTolerant(file) && error instanceof RuleKindError)) {
        unreadable.push(file);
        continue;
      }
      throw error;
    }
    if (document === null) {
      missing.push(file);
      continue;
    }
    files[file] = document.content;
    if (commonRules !== undefined) continue;
    try {
      commonRules = commonBlock(document.content)?.rules;
    } catch {
      // 편집 화면에서 깨진 표시를 직접 확인하고 복구할 수 있도록 원문을 반환한다.
    }
  }
  unreadableByRoot.set(pathKey(path.resolve(root)), new Set(unreadable));
  return { commonRules: commonRules ?? '', files, missing, unreadable };
}

export function readProjectRules(root: string): Promise<ProjectRulesSnapshot> {
  return serializedByRoot(root, () => readProjectRulesUnlocked(root));
}

async function assertRuleUnchanged(file: string, previous: RuleFile | null): Promise<void> {
  const current = await readRule(file);
  const equal = previous === null ? current === null : current?.bytes.equals(previous.bytes) && current.mode === previous.mode;
  if (!equal) throw new Error('규칙 파일이 다른 곳에서 변경되었습니다. 다시 열어 확인하세요.');
}

async function writeCommonRules(root: string, rules: string): Promise<readonly ProjectRuleFileName[]> {
  if (rules.includes(COMMON_START) || rules.includes(COMMON_END)) {
    throw new Error('공통 규칙에 예약된 시작 또는 끝 표시를 넣을 수 없습니다.');
  }
  const staged: StagedFile[] = [];
  const committed: RuleReplacement[] = [];
  const entries: RuleReplacement[] = [];
  const preserveBackups = new Set<StagedFile>();
  try {
    for (const name of RULE_FILES) {
      const file = path.join(root, name);
      const previous = await readRule(file).catch((error: unknown) => {
        if (isLinkTolerant(name) && (error instanceof RuleDecodeError || error instanceof RuleKindError)) return null;
        throw error;
      });
      if (previous === null) continue;
      const content = withCommonRules(previous.content, rules);
      const backup = await stageAtomicFile(file, previous.bytes, previous.mode);
      staged.push(backup);
      const replacement = await stageAtomicFile(file, content, previous.mode);
      staged.push(replacement);
      entries.push({ name, file, previous, backup, replacement });
    }
    await assertProjectDirectory(root);
    for (const entry of entries) {
      await assertRuleUnchanged(entry.file, entry.previous);
      await entry.replacement.publish();
      committed.push(entry);
    }
    // `AGENTS.md`·`COPILOT.md`는 함께 저장하지만 응답 목록에는 싣지 않는다(기존 응답 유지).
    return entries.flatMap(({ name }) => isLinkTolerant(name) ? [] : [name]);
  } catch (error) {
    const failures: unknown[] = [];
    for (const entry of committed.reverse()) {
      try { await entry.backup.publish(); }
      catch (failure) {
        preserveBackups.add(entry.backup);
        failures.push(failure);
      }
    }
    if (failures.length > 0) throw new AggregateError([error, ...failures], '저장에 실패한 규칙을 모두 복구하지 못했습니다.');
    throw error;
  } finally {
    await Promise.all(staged.filter((file) => !preserveBackups.has(file)).map((file) => file.dispose()));
  }
}

async function writeProjectRulesUnlocked(root: string, request: RuleWrite): Promise<readonly ProjectRuleFileName[]> {
  await assertProjectDirectory(root);
  if (request.mode === 'common' && typeof request.commonRules === 'string') return writeCommonRules(root, request.commonRules);
  if (request.mode !== 'single' || request.fileName === undefined || !RULE_FILES.includes(request.fileName) || typeof request.content !== 'string') {
    throw new Error('저장할 규칙 파일과 내용을 확인하세요.');
  }
  if (unreadableByRoot.get(pathKey(path.resolve(root)))?.has(request.fileName)) {
    throw new Error('이 규칙 파일은 읽지 못한 상태입니다. 다시 열어 내용을 확인한 뒤 저장하세요.');
  }
  const file = path.join(root, request.fileName);
  const previous = await readRule(file);
  const temporary = await stageAtomicFile(file, request.content, previous?.mode);
  try {
    await assertProjectDirectory(root);
    await assertRuleUnchanged(file, previous);
    await temporary.publish();
    return [request.fileName];
  } finally {
    await temporary.dispose();
  }
}

export function writeProjectRules(root: string, request: RuleWrite): Promise<readonly ProjectRuleFileName[]> {
  return serializedByRoot(root, () => writeProjectRulesUnlocked(root, request));
}
