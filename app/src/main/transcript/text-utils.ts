const DEFAULT_SUMMARY_CHARS = 160;
const INPUT_SUMMARY_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt'] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** JSON 파싱 실패 시 undefined. 예외를 밖으로 내지 않는다. */
export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** 공백·개행을 한 칸으로 접고 max 글자에서 자른 1줄 요약. */
export function oneLine(text: string, max = DEFAULT_SUMMARY_CHARS): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** 여러 줄을 유지한 채 길이만 자른다(접힘 표시용). */
export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** 도구 입력을 화면용 1줄로 요약한다. 대표 키(command·file_path 등)를 우선한다. */
export function summarizeToolInput(input: unknown): string {
  if (typeof input === 'string') return oneLine(input);
  if (isRecord(input)) {
    for (const key of INPUT_SUMMARY_KEYS) {
      const value = input[key];
      if (typeof value === 'string' && value.trim() !== '') return oneLine(value);
    }
    try {
      return oneLine(JSON.stringify(input));
    } catch {
      return '';
    }
  }
  return '';
}

/** 도구 출력(string | {text}[] | {output})을 화면용 1줄로 요약한다. */
export function summarizeToolOutput(content: unknown): string {
  if (typeof content === 'string') return oneLine(content);
  if (Array.isArray(content)) {
    const texts = content
      .map((item) => (isRecord(item) ? (str(item['text']) ?? str(item['output'])) : str(item)))
      .filter((t): t is string => typeof t === 'string' && t !== '');
    return oneLine(texts.join(' '));
  }
  if (isRecord(content)) return oneLine(str(content['output']) ?? str(content['text']) ?? '');
  return '';
}
