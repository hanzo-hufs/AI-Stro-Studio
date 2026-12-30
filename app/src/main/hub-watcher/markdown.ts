export const taskIdPattern = /^TASK-\d{3,}(?:-(?:R|H)\d+)?$/;

export function taskIds(text: string): string[] {
  return [...new Set(text.match(/\bTASK-\d{3,}(?:-(?:R|H)\d+)?(?![\w-])/g) ?? [])];
}

export function proseLines(text: string): string[] {
  let fence: string | undefined;
  return text.split(/\r?\n/).map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      const token = marker[1]!;
      if (!fence && token[0] === '`' && marker[2]?.includes('`')) return line;
      if (!fence) fence = token;
      else if (token[0] === fence[0] && token.length >= fence.length && !marker[2]?.trim()) fence = undefined;
      return '';
    }
    return fence || /^\s*>|^(?: {4}|\t)/.test(line) ? '' : line;
  });
}

export function unmark(text: string): string {
  return text.trim().replace(/^`([^`]*)`$/, '$1').trim();
}

/** 헤더 값의 첫 토큰. 백틱으로 감싼 값이 있으면 그 안, 없으면 맨 앞 단어. 뒤 설명은 무시. */
export function firstHeaderToken(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('`')) {
    const end = trimmed.indexOf('`', 1);
    return end > 0 ? trimmed.slice(1, end).trim() : '';
  }
  return /^\S+/.exec(trimmed)?.[0] ?? '';
}

export function headerFields(lines: readonly string[]): Map<string, string> {
  const result = new Map<string, string>();
  let key: string | undefined;
  for (const line of lines) {
    if (/^##\s/.test(line)) break;
    const field = /^\s*[-*]\s+\*\*(.+?)\*\*\s*:?\s*(.*)$/.exec(line);
    if (field) {
      key = field[1]!.replace(/:\s*$/, '').trim();
      result.set(key, result.has(key) ? '' : field[2]!.trim());
    } else if (key && /^\s{2,}-\s/.test(line)) {
      result.set(key, (result.get(key) ?? '') + '\n' + line.trim());
    }
  }
  return result;
}

export function tableCells(line: string): string[] {
  const value = line.trim();
  if (!value.startsWith('|') || !value.endsWith('|')) return [];
  return value.slice(1, -1).split(/(?<!\\)\|/).map((cell) => unmark(cell.replace(/\\\|/g, '|')));
}

/** 표 셀이 파일 경로인지(구분자 또는 확장자). */
export function looksLikePath(value: string): boolean {
  return /[\\/]|\.[A-Za-z0-9]+$/.test(value);
}

/** §3 변경 파일 표의 한 행. `[상태 | 경로]`와 `[경로 | 상태]` 순서를 모두 읽고, 변경 행이 아니면 null. */
export function changedFileRow(line: string): { readonly action: string; readonly path: string } | null {
  const cells = tableCells(line);
  const actionOf = (cell = '') => {
    const text = cell.replace(/`/g, '').trim();
    return /없음/.test(text) ? undefined : /^(?:신규(?:\s*생성)?|생성|추가|복사|수정|삭제)(?=$|[\s(·,/])/.exec(text)?.[0];
  };
  const pathOf = (cell = '') => /^`([^`]+)`/.exec(cell)?.[1]?.trim() ?? cell;
  const first = actionOf(cells[0]);
  if (first) return cells[1] ? { action: first, path: pathOf(cells[1]) } : null;
  const second = actionOf(cells[1]);
  const file = pathOf(cells[0]);
  return second && looksLikePath(file) ? { action: second, path: file } : null;
}

export function section(lines: readonly string[], number: number): string[] {
  const heading = new RegExp(`^##\\s+(?:§\\s*)?${number}(?:\\.(?!\\d)|\\s|$)`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return [];
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end);
}
