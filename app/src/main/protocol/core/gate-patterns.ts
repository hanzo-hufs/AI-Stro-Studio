/**
 * 도구 명령·대상 경로의 고위험 패턴 분류(C-07 `GATE_COUPLING`의 G-05 · G-08 · G-09).
 *
 * - G-05: Git 상태를 바꾸는 명령
 * - G-08: 고위험 키워드(재귀·강제 삭제, 강제 옵션, 배포·게시, 결제, 비밀값)
 * - G-09: 패키지·도구 설치, 내려받아 바로 실행
 *
 * 여기서 걸려도 드라이버는 도구를 막지 않는다. `approval.requested.gateRules`에 표시를 더할 뿐이고,
 * 승인은 언제나 사용자의 클릭이다(G-03). 그래서 판정은 놓치는 것보다 넓게 잡는 쪽을 택했다.
 */

import type { ProtocolGateId, ToolKind } from '../../../../contracts/protocol-engine';

export interface ToolRiskInput {
  readonly kind: ToolKind;
  /** 실행 명령 원문(execute 도구). */
  readonly command?: string | null;
  /** 읽기·수정 대상 경로. */
  readonly paths?: readonly string[];
  /** 그 밖의 입력 본문(MCP 도구 인자 등). 명령과 같은 패턴으로 본다. */
  readonly text?: string | null;
  /** true면 `command`를 이미 호출자가 정리한 문장으로 보고 데이터 heredoc 본문 제외를 하지 않는다(정책이 경로 검사 뒤에 스스로 결정할 때). */
  readonly literalCommand?: boolean;
}

const GIT_WORD = /\bgit(?:\.exe)?\b/i;
const GIT_SUBCOMMAND = '(?:commit|push|merge|reset|checkout|stash|rebase|cherry-pick|revert|switch|restore|clean|pull)';
const GIT_SUBCOMMAND_AFTER = new RegExp(`\\s${GIT_SUBCOMMAND}\\b`, 'i');
const GIT_SUBCOMMAND_AT_START = new RegExp(`^${GIT_SUBCOMMAND}\\b`, 'i');

/**
 * G-05: git 호출 뒤에 상태를 바꾸는 하위 명령이 오는가.
 * TASK-113: 예전 정규식(`git…[^\n;&|]{0,500}?\s(하위 명령)`)은 `git`과 하위 명령 사이가 500자를 넘으면(공백·`--no-optional-locks` 반복 패딩) 놓쳤다.
 * 같은 의미(한 명령 = 줄바꿈·`; & |`로 끊은 조각, 줄 끝 `git` 다음 줄 첫 단어도 인정)를 **간격 상한 없이** 선형 시간으로 계산한다:
 * 조각에서 처음 나오는 `git`만 보면 된다(뒤의 `git`이 보는 글자는 처음 `git`이 보는 글자의 부분집합이다).
 */
export function hasGitMutation(text: string): boolean {
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const parts = (lines[index] ?? '').split(/[;&|]/);
    for (let position = 0; position < parts.length; position += 1) {
      const part = parts[position] ?? '';
      const match = GIT_WORD.exec(part);
      if (match === null) continue;
      if (GIT_SUBCOMMAND_AFTER.test(part.slice(match.index + match[0].length))) return true;
      // 줄 끝에 `git`만 있고 다음 줄이 하위 명령으로 시작하는 모양(`git⏎clean`): 예전 정규식의 `\s`가 줄바꿈 하나를 소비하던 경우.
      if (position === parts.length - 1 && GIT_SUBCOMMAND_AT_START.test(lines[index + 1] ?? '')) return true;
    }
  }
  return false;
}

/**
 * 줄 잇기(`\`·백틱·`^` 뒤 줄바꿈)를 읽는 방식. 셸마다 다르므로 판정은 아래 읽기를 모두 본다(호출부).
 * `none` 모두 아무것도 넣지 않고 잇기 · `space` 모두 공백으로 가르기 · `keep` 모두 잇지 않고 줄바꿈이 명령을 끝내게 두기 ·
 * `bash` 역슬래시만 잇고(`res\⏎et` → `reset`) `^`·백틱은 글자로 두기 · `powershell` 백틱만 공백으로 가르고 `\`·`^`는 글자로 두기.
 */
export type ContinuationReading = 'none' | 'space' | 'keep' | 'bash' | 'powershell';
export const CONTINUATION_READINGS: readonly ContinuationReading[] = ['none', 'space', 'keep', 'bash', 'powershell'];

/** 이 읽기에서 `marker`(줄 잇기 글자) 뒤 줄바꿈을 어떻게 처리하는가: `join` 아무것도 없이 잇기 · `space` 공백으로 가르기 · `keep` 그대로 두기. */
function continuationAction(reading: ContinuationReading, marker: string): 'join' | 'space' | 'keep' {
  switch (reading) {
    case 'none': return 'join';
    case 'space': return 'space';
    case 'keep': return 'keep';
    case 'bash': return marker === '\\' ? 'join' : 'keep';
    case 'powershell': return marker === '`' ? 'space' : 'keep';
  }
}

/**
 * 연속된 공백·탭을 하나로 줄이고(위험 규칙의 `{0,500}` 같은 간격 상한을 공백 패딩으로 넘기지 못하게) 줄 잇기를 `reading`대로 읽는다. 판정용 사본에만 쓴다.
 * 이스케이프된 역슬래시(`\\⏎`)는 줄 잇기가 아니므로 같은 글자가 홀수 개일 때만 마지막 하나를 이음표로 본다. 시작 위치를 글자 덩어리의 처음으로 한정해 긴 반복 입력에서 이차 시간을 피한다.
 */
export function collapseBlanks(text: string, reading: ContinuationReading = 'none'): string {
  const joined = text.replace(/(?<![\\`^])([\\`^]+)\r?\n/g, (whole: string, run: string) => {
    const last = run[run.length - 1] ?? '';
    let count = 0;
    for (let i = run.length - 1; i >= 0 && run[i] === last; i -= 1) count += 1;
    if (count % 2 === 0) return whole;
    const action = continuationAction(reading, last);
    return action === 'keep' ? whole : `${run.slice(0, -1)}${action === 'join' ? '' : ' '}`;
  });
  return joined.replace(/[ \t]{2,}/g, ' ');
}

/** 줄 잇기 표시(`\`·백틱·`^` + 줄바꿈)가 있어 읽기에 따라 판정이 달라질 수 있는가. */
export function hasLineContinuation(text: string): boolean {
  return /[\\`^]\r?\n/.test(text);
}

/** 한 번에 검사하는 본문 길이. 넘는 부분은 보지 않고, 다 보지 못한 입력은 G-08로 표시한다. */
const MAX_SCAN_CHARS = 32_000;
const MAX_PATH_CHARS = 4_096;

const HIGH_RISK_COMMAND: readonly RegExp[] = [
  // 재귀·강제 삭제
  /\brm\s+(?:-[a-zA-Z]*[rRf][a-zA-Z]*\b|--recursive\b|--force\b)/,
  /\b(?:Remove-Item|ri)\b[^\n;|&]{0,500}\s-(?:Recurse|Force|r|fo)\b/i,
  /\b(?:del|erase)\b[^\n;|&]{0,500}\s\/[sqSQ]\b/,
  /\b(?:rmdir|rd)\b[^\n;|&]{0,500}\s\/[sS]\b/,
  /\b(?:format|mkfs(?:\.\w+)?|diskpart|shred)\b\s/i,
  /\bdd\b[^\n;|&]{0,500}\bof=/i,
  /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b/i,
  // 강제 옵션
  /(?:^|\s)--force(?:-with-lease)?\b/,
  /\bgit(?:\.exe)?\b[^\n;&|]{0,500}\spush\b[^\n;&|]{0,500}\s-f\b/i,
  // 배포·게시
  /\b(?:deploy|publish)\b/i,
  /\bterraform\s+(?:apply|destroy)\b/i,
  /\bkubectl\s+(?:apply|delete|replace)\b/i,
  /\bdocker\s+push\b/i,
  /\bgh\s+release\s+(?:create|upload|delete)\b/i,
  /(?:^|\s)--prod(?:uction)?\b/i,
  // 결제
  /\b(?:stripe|paypal|payment|billing)\b/i,
  /결제/,
  // 비밀값
  /(?:^|[\s"'=\\/])\.env(?:\.[\w-]+)?(?=$|[\s"'])/,
  /[\\/]\.(?:ssh|aws|gnupg)[\\/]/i,
  /\bid_(?:rsa|ed25519|ecdsa|dsa)\b/i,
  /\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_?KEY|PRIVATE_?KEY)\b/,
  /\b(?:secret|password|passwd|credentials?|api[_-]?key|private[_-]?key|(?:access|auth|bearer|refresh|oauth)[_-]?token)s?\b/i,
];

const HIGH_RISK_PATH: readonly RegExp[] = [
  /(?:^|[\\/])\.env(?:\.[\w-]+)?$/i,
  /[\\/]\.(?:ssh|aws|gnupg)[\\/]/i,
  /(?:^|[\\/])id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$/i,
  /(?:^|[\\/])(?:credentials(?:\.json)?|secrets?(?:\.[\w-]+)?|\.npmrc|\.netrc|\.pypirc)$/i,
  /\.(?:pem|key|pfx|p12|keystore|jks)$/i,
];

const INSTALL: readonly RegExp[] = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|ci|create|dlx)\b/i,
  /\bnpx\s+(?:--yes|-y)\b/i,
  /\bpip3?\s+install\b/i,
  /\b(?:pipx|conda|brew|scoop|choco|winget|gem|cargo|go)\s+install\b/i,
  /\buv\s+(?:add|pip\s+install|tool\s+install)\b/i,
  /\bapt(?:-get)?\s+install\b/i,
  /\bdotnet\s+(?:tool\s+install|add\s+package)\b/i,
  /\bInstall-(?:Module|Package|Script)\b/i,
  /\b(?:irm|iwr|Invoke-RestMethod|Invoke-WebRequest|curl|wget)\b[^\n]{0,1000}\|&?\s*(?:iex|Invoke-Expression|sh|bash|zsh|pwsh|powershell)\b/i,
];

function anyMatch(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

/**
 * TASK-091 (DEC-94): 파일에 데이터를 써 넣는 heredoc의 본문은 실행되지 않는 글자일 뿐이므로 위험 게이트(G-05·G-08·G-09)를 걸지 않는다.
 * 명령 **전체**가 아래 모양과 정확히 일치할 때만 본문을 뺀 문장(`앞부분 <<'TAG'\nTAG`)을 돌려주고, 아니면 null(전체를 그대로 판정).
 *   [VAR=$(mktemp -d) 또는 mkdir -p 경로, `&&`로 연결]* + (`cat > 파일` | `cat >> 파일` | `tee 파일`) + 따옴표로 막은 구분자(`<<'EOF'`·`<<-'EOF'`)
 *   + 본문 + 처음 나오는 구분자 줄(그 뒤에는 빈 줄뿐)
 * CRLF·따옴표 없는 구분자·본문 소비자(bash·sh·python -)·종료 줄 뒤 명령·파이프·eval·-c·바깥 heredoc은 일치하지 않는다.
 * 입력 길이에 선형이다: 첫 줄(상한 있음)만 정규식으로 보고 본문은 줄 단위로 한 번만 훑는다.
 */
// 대안이 서로 같은 글자를 소비하지 않게(`$`는 뒤에 글자가 올 때만, 글자는 문자 클래스만) 만들어 역추적이 폭발하지 않게 한다.
const HEREDOC_TOKEN = '(?:"(?:[^"\\\\`$\\n]|\\$(?=[A-Za-z_]))*"|\'[^\'\\n]*\'|(?:[^\\s;&|<>()"\'`$\\\\]|\\$(?=[A-Za-z_]))+)';
const DATA_HEREDOC_HEADER = new RegExp(
  `^(?:(?:[A-Za-z_]\\w*=\\$\\(mktemp -d\\)|mkdir -p ${HEREDOC_TOKEN})\\s*&&\\s*)*(?:cat\\s+>>?\\s*${HEREDOC_TOKEN}|tee\\s+${HEREDOC_TOKEN})\\s*<<(-?)\\s*'([A-Za-z_]\\w*)'[ \\t]*$`,
);
const HEREDOC_HEADER_MAX = 4_096;

export function dataHeredocWithoutBody(command: string): string | null {
  if (command.includes('\r')) return null;
  const firstBreak = command.indexOf('\n');
  if (firstBreak < 0 || firstBreak > HEREDOC_HEADER_MAX) return null;
  const header = command.slice(0, firstBreak);
  const match = DATA_HEREDOC_HEADER.exec(header);
  if (match === null) return null;
  const tabs = match[1] === '-';
  const tag = match[2] ?? '';
  let cursor = firstBreak + 1;
  while (cursor <= command.length) {
    const lineEnd = command.indexOf('\n', cursor);
    const end = lineEnd < 0 ? command.length : lineEnd;
    let start = cursor;
    if (tabs) while (start < end && command.charCodeAt(start) === 9) start += 1;
    if (end - start === tag.length && command.startsWith(tag, start)) {
      // 종료 줄 뒤에는 빈 줄뿐이어야 한다.
      for (let i = end; i < command.length; i += 1) if (command.charCodeAt(i) !== 10) return null;
      return `${header}\n${tag}`;
    }
    if (lineEnd < 0) return null;
    cursor = lineEnd + 1;
  }
  return null;
}

// ── TASK-122 (DEC-153): 명령 이름·하위 명령 쪼개기(따옴표·백슬래시·`^`·백틱·빈 변수·중괄호·`&` 호출) ──────────────────────────────────
// 규칙들은 `rm`·`curl`·`npm publish` 같은 **글자 그대로의 이름**을 읽는다. 셸은 단어를 만들 때 따옴표·이스케이프를 걷어 내므로(`r''m` = `rm`, `c\url` = `curl`)
// 이름 사이에 표지를 끼우면 규칙이 놓친다. 그래서 ① 이름·하위 명령·인자 가운데 **표지가 낀 이름 모양의 단어**를 셸이 만든 모양으로 바꾼 **정규화 사본**을 만들어
// 모든 규칙이 원문과 사본 둘 다에서 평가되게 하고(`readings`), ② **명령 이름 자리**의 단어가 바뀌거나 읽을 수 없으면(`nameAltered`) 이름을 알 수 없는 명령으로 보고 카드로 보낸다.
// 인자의 따옴표는 건드리지 않는다(`-m "a b"`처럼 값 속 공백·기호가 달라지면 안 된다): 사본에서 바꾸는 인자는 표지가 낀 **이름 모양**(글자·숫자·`._+-`)뿐이다.
// 한계는 보고서 §6: 별칭·셸 함수·`eval`로 조립한 이름, 환경 변수 값으로 만든 이름, 파일에 쓴 뒤 실행하는 스크립트는 읽지 못한다(그런 모양은 기존 `obfuscated-command` 규칙과 변수 이름 자리 규칙이 일부 막는다).

/** 곡선 따옴표(PowerShell은 U+201C·201D·201E·2018·2019·201A·201B를 따옴표로 읽는다). */
export const CURLY_QUOTES = String.fromCharCode(0x201c, 0x201d, 0x201e, 0x2018, 0x2019, 0x201a, 0x201b);

/**
 * 셸이 단어에서 따옴표·이스케이프를 벗긴 결과(bash·PowerShell·cmd를 모두 위험한 쪽으로: `\` 백틱 `^`는 다음 글자를 이스케이프, 곡선 따옴표는 따옴표).
 * ANSI-C `$'…'`의 `\xHH`·`\NNN`·`\uHHHH`도 풀어 읽는다. 따옴표가 단어 안에서 닫히지 않으면(단어가 더 이어짐) null.
 */
export function shellWordText(raw: string): string | null {
  const curly = (char: string) => CURLY_QUOTES.includes(char);
  let out = '';
  let quote = '';
  let ansi = false;
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw.charAt(i);
    if (quote === "'") {
      if (char === "'") { quote = ''; ansi = false; continue; }
      const escape = ansi && char === '\\' ? /^\\(?:x([\da-fA-F]{1,2})|([0-7]{1,3})|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8}))/.exec(raw.slice(i, i + 12)) : null;
      if (escape !== null) {
        const code = Number.parseInt(escape[1] ?? escape[3] ?? escape[4] ?? escape[2] ?? '0', escape[2] === undefined ? 16 : 8);
        out += code <= 0x10ffff ? String.fromCodePoint(code) : '';
        i += escape[0].length - 1;
      } else if (ansi && char === '\\') { out += raw.charAt(i + 1); i += 1; } else out += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = '';
      else if (char === '\\' || char === '`') { out += raw.charAt(i + 1); i += 1; } else out += char;
      continue;
    }
    if (char === '$' && (raw.charAt(i + 1) === "'" || raw.charAt(i + 1) === '"')) { ansi = raw.charAt(i + 1) === "'"; quote = raw.charAt(i + 1); i += 1; }
    else if (char === "'" || char === '"') quote = char;
    else if (curly(char)) continue;
    else if (char === '\\' || char === '`' || char === '^') { out += raw.charAt(i + 1); i += 1; } else out += char;
  }
  return quote === '' ? out : null;
}

/** `bash -c "…"`·`eval '…'`·`iex "…"`의 문자열 인자(중첩 명령). 큰따옴표 안 이스케이프는 푼다. 최대 `NESTED_PAYLOAD_LIMIT`개. */
const NESTED_PAYLOAD = /(?:\b(?:sh|bash|zsh|dash|ksh|pwsh|powershell|cmd(?:\.exe)?)\b[^\n;&|"']{0,120}?\s(?:-[A-Za-z]*c|-Command|-e|\/c)\s+|\b(?:eval|iex|Invoke-Expression)[ \t]+\(?[ \t]*)("(?:[^"\\]|\\.)*"|'[^']*')/gi;
/** 한 명령에서 따로 읽는 중첩 문자열의 최대 개수. 이 개수에 닿으면 나머지를 읽지 못했으므로 호출부가 확인으로 올린다. */
export const NESTED_PAYLOAD_LIMIT = 16;
function readNestedPayloads(command: string): readonly { readonly text: string; readonly powershell: boolean }[] {
  const payloads: { text: string; powershell: boolean }[] = [];
  for (const match of command.matchAll(NESTED_PAYLOAD)) {
    const raw = match[1] ?? '';
    const inner = raw.slice(1, -1);
    const text = raw.startsWith('"') ? inner.replace(/\\(.)/g, '$1') : inner;
    payloads.push({ text, powershell: /^(?:pwsh|powershell)\b/i.test(match[0]) });
    if (payloads.length >= NESTED_PAYLOAD_LIMIT) break;
  }
  return payloads;
}

export function nestedPayloads(command: string): string[] {
  return readNestedPayloads(command).map((payload) => payload.text);
}

export interface NameScan {
  /** 표지가 낀 이름 모양의 단어를 셸이 만든 모양으로 바꾼 사본(없으면 빈 배열). 중첩 문자열·명령 치환·따옴표 속 명령·heredoc 본문 안의 사본도 포함한다. */
  readonly readings: readonly string[];
  /** 명령 이름 자리의 단어가 정규화로 바뀌었거나 읽을 수 없다(이름을 알 수 없는 명령). 읽지 못한 부분이 남았을 때(한도 초과)도 true다. */
  readonly nameAltered: boolean;
}

const NO_NAME_SPLITTING: NameScan = { readings: [], nameAltered: false };
const DASH_CHARS = String.fromCharCode(0x2013, 0x2014, 0x2015);
/** 이 글자가 하나도 없으면 쪼갤 표지가 없다(대부분의 명령이 여기서 끝난다). */
const NAME_SCAN_MARKERS = new RegExp(`["'\\\\\`^$&*?\\[{%!${DASH_CHARS}${CURLY_QUOTES}]|\\.(?:exe|cmd|bat|com)\\b`, 'i');
const DASH_PATTERN = new RegExp(`[${DASH_CHARS}]`, 'g');
const MAX_NAME_READINGS = 8;
const MAX_NAME_READING_CHARS = MAX_SCAN_CHARS * 2;
/** 이 길이를 넘는 단어는 이름이 아니다: 정규화하지 않고(이름 자리면 읽을 수 없는 것으로 본다) 이차 시간을 피한다. */
const MAX_NAME_WORD = 400;
const MAX_NESTED_PARTS = 16;
/** 중괄호 확장이 만들 수 있는 단어 수 상한(`mkdir -p {a,b}/{c,d,e}/{x,y,z}` 같은 일상 확장은 넘지 않는다). 넘으면 읽지 못한 것으로 본다. */
const MAX_BRACE_WORDS = 64;
/** 인자가 곧 실행할 명령이 되는 명령(`ssh host CMD`·`docker run IMG CMD`·`kubectl exec POD -- CMD`·`su -c CMD`·`xargs CMD`). 인자 자리의 따옴표 문자열·치환도 명령으로 읽는다. */
const EXEC_ARG_COMMANDS: ReadonlySet<string> = new Set(['ssh', 'su', 'wsl', 'docker', 'podman', 'kubectl', 'nsenter', 'chroot', 'parallel', 'runas', 'script', 'screen', 'tmux', 'sh', 'bash', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell', 'cmd', 'eval']);
const MAX_QUOTED_PAYLOAD_CHARS = 4_000;
const BACKSLASH_GUARD = String.fromCharCode(0xe000);

/** 명령 앞에 붙는 래퍼·제어 키워드와, 그 뒤 값을 받는 옵션. 래퍼 뒤의 옵션(`-`로 시작)은 건너뛰고 첫 비옵션 단어가 명령 이름이다. */
const NAME_WRAPPERS: ReadonlySet<string> = new Set(['env', 'command', 'builtin', 'exec', 'nohup', 'time', 'timeout', 'sudo', 'doas', 'gsudo', 'nice', 'ionice', 'stdbuf', 'setsid', 'xargs', 'cmd', 'cmd.exe', 'start', 'call', 'watch', 'busybox', 'wsl', 'runas', 'pkexec', 'strace', 'flock', 'chroot', 'unbuffer']);
const NAME_KEYWORDS: ReadonlySet<string> = new Set(['if', 'then', 'do', 'else', 'elif', 'while', 'until', '!', '{', '}', 'time', 'in', 'esac', 'fi', 'done']);
const NAME_WRAPPER_VALUE_OPTIONS: Readonly<Record<string, RegExp>> = {
  env: /^(?:-u|--unset|-C|--chdir|-S|--split-string)$/, exec: /^-a$/, time: /^(?:-f|-o|--format|--output)$/, timeout: /^(?:-s|--signal|-k|--kill-after)$/, sudo: /^(?:-u|-g|-h|-p|-r|-t|-C|-U|-D)$/,
  doas: /^-u$/, nice: /^-n$/, ionice: /^(?:-c|-n|-p)$/, stdbuf: /^(?:-i|-o|-e)$/, wsl: /^(?:-d|--distribution|-u|--user|--cd)$/,
  xargs: /^(?:-I|-d|-a|-E|-n|-P|-L|-s|--max-args|--max-procs|--delimiter|--arg-file|--replace)$/, flock: /^(?:-w|--timeout|-E|--conflict-exit-code)$/,
};
const WRAPPER_PASSTHROUGH_WORD = /^(?:-\S*|\d+(?:\.\d+)?[smhd]?|\/[A-Za-z])$/;
const NAME_ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
export const SAFE_ENV_NAME = /^(?:CI|LANG|LANGUAGE|LC_[A-Z_]+|NO_COLOR|TZ)$/;
const LITERAL_ENV_ASSIGNMENT = /^\$env:([A-Za-z_]\w*)=(?:'[\w.+/-]*'|"[\w.+/-]*"|[\w.+/-]*)$/i;
/** 윈도 경로로 시작하는 단어(역슬래시가 이스케이프가 아니라 구분자): `C:\`·`.\`·`..\`·UNC·`~\`(슬래시 드라이브 `C:/…`는 Git Bash 경로라 역슬래시가 이스케이프다). */
const WINDOWS_PATH_START = /^["']?(?:[A-Za-z]:\\|\.{1,2}\\|\\\\|~\\)/;
const EXECUTABLE_EXTENSION = /\.(?:exe|cmd|bat|ps1|com)$/i;
/** 변수·홈으로 시작하는 경로(`$HOME/bin/x`·`%USERPROFILE%\bin\x`·`~/x`): 이름이 아니라 경로로 부르는 프로그램이다. */
const VARIABLE_LED_PATH = /^["']?(?:\$\{?(?:env:)?[A-Za-z_]\w*\}?|%[A-Za-z_]\w*%|~)[\\/]/i;
/** 이름이 변수·확장뿐인 단어(`$a`·`${a}`·`${a:-x}`·`$a$b`·`$@`·`$1`): 값은 변수가 정한다. */
const EXPANSION_ONLY_WORD = /^(?:\$\{[^}]*\}|\$[A-Za-z_]\w*|\$[@*#?\-\d])+$/;
/** 단어 안에서 사라지는 빈 확장: `$@`·`$*`·`${x}`·`$()`·`$(:)`·빈 역따옴표 쌍. 변수 값은 알 수 없으므로 비어 있다고 보고 사본을 만든다(이름 자리면 어차피 카드). */
const EMPTY_EXPANSION = /\$[@*1-9!]|\$\{[^}]*\}|\$\([^()]*\)|``/g;
/** 글자·숫자 사이에 낀 변수·치환·위치 인자(`c$xurl`·`c$(true)url`·`c$1url`): 이름이 실행 때 정해진다. */
const INNER_SUBSTITUTION = /[A-Za-z0-9_]\$[A-Za-z_{(@*0-9!]/;
/** cmd의 `%x%`·지연 확장 `!x!`이 이름 속에 낀 단어(`c%u%rl`·`!a!!b!`). */
const CMD_VARIABLE_IN_NAME = /[A-Za-z0-9_]%[A-Za-z_]\w*%|%[A-Za-z_]\w*%[A-Za-z0-9_]|![A-Za-z_]\w*!/;
/** 인자 단어 속에서 빈 값이 되는 확장: 앞에 이름·경로 글자가 있는 것만(`${HOME}/x`처럼 단어 맨 앞의 변수는 값이 있을 수 있어 지우지 않는다). */
const ARGUMENT_EMPTY_EXPANSION = /(?<=[\w./~=:-])(?:\$[@*1-9!]|\$\{[^}]*\}|\$\([^()]*\)|``)/g;
/**
 * 인자의 `a\b`가 윈도 상대 경로로 읽혀야 하는 명령(파일 삭제·이동·복사·이동 명령): 이 명령의 경로 인자는 역슬래시를 풀면 안 된다(`Remove-Item app\dist`의 사본이 `appdist`가 되면 안전 삭제 인정이 깨진다).
 * 이 밖의 명령(도구 하위 명령 자리·`ssh host …`·`uv run …`)에서 글자로만 된 `a\b`·`\a`·`.a\b` 단어는 쪼갠 하위 명령·파일 이름으로 읽는다(`gh repo arch\ive`·`cat .e\nv`).
 */
const PATH_ARGUMENT_COMMANDS: ReadonlySet<string> = new Set(['rm', 'del', 'erase', 'rmdir', 'rd', 'remove-item', 'ri', 'mv', 'move', 'move-item', 'mi', 'cp', 'copy', 'copy-item', 'cpi', 'ren', 'rename', 'rename-item', 'rni',
  'robocopy', 'xcopy', 'cd', 'chdir', 'set-location', 'sl', 'pushd', 'mkdir', 'md', 'new-item', 'ni', 'dir', 'ls', 'gci', 'get-childitem', 'tree', 'explorer', 'start', 'code']);
const NAME_LIKE_TEXT = /^[\w.+-]+$/;
const PATHISH_TEXT = /^[\w.+\-/:\\]+$/;
const SPLIT_QUOTE_SEGMENT = /"([^"]*)"|'([^']*)'/g;

/** 규칙이 이름으로 읽는 도구들(소문자). 인자 자리에서 쪼갠 이름(`find -exec c\url`·`ssh host t\erraform`)을 풀어도 되는 단어와, `.exe`·`.cmd` 접미사를 떼어 읽는 이름이다. */
const TOOL_NAMES: ReadonlySet<string> = new Set([
  'rm', 'del', 'erase', 'rmdir', 'rd', 'remove-item', 'ri', 'curl', 'wget', 'scp', 'sftp', 'rsync', 'ftp', 'nc', 'ncat', 'netcat', 'telnet', 'ssh', 'socat', 'mkfifo',
  'git', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'pipx', 'uv', 'conda', 'brew', 'scoop', 'choco', 'winget', 'gem', 'cargo', 'go', 'dotnet',
  'gh', 'terraform', 'kubectl', 'docker', 'aws', 'gsutil', 'az', 'vercel', 'netlify', 'stripe',
  'powershell', 'pwsh', 'cmd', 'sh', 'bash', 'zsh', 'dash', 'ksh', 'python', 'python3', 'node', 'perl', 'ruby', 'php', 'iex', 'invoke-expression', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm',
  'format', 'mkfs', 'diskpart', 'dd', 'shred', 'cipher', 'vssadmin', 'wipefs', 'parted', 'reg', 'schtasks', 'sc', 'netsh', 'bcdedit', 'icacls', 'takeown', 'cacls', 'setx', 'wmic', 'shutdown', 'net', 'net1', 'wevtutil',
  'sudo', 'runas', 'gsudo', 'doas', 'pkexec', 'base64', 'certutil', 'bitsadmin', 'mshta', 'rundll32', 'start-process', 'start-bitstransfer',
]);
/** 인자 자리에서 백슬래시·따옴표를 풀어 읽어도 되는 하위 명령·옵션 낱말(`npm pub\lish`·`terraform "apply"`·`-Method 'Post'`). 윈도 상대 경로 인자(`app\dist`)는 여기에 없어 그대로 둔다. */
const ARGUMENT_KEYWORDS: ReadonlySet<string> = new Set(['publish', 'unpublish', 'deprecate', 'push', 'reset', 'clean', 'delete', 'destroy', 'apply', 'replace', 'install', 'add', 'create', 'upload',
  'release', 'remove', 'rm', 'rebase', 'checkout', 'config', 'remote', 'force', 'exec', 'run', 'sync', 'cp', 'mv', 'api', 's3', 'storage', 'blob', 'merge', 'review', 'repo', 'secret', 'variable',
  'ruleset', 'gist', 'post', 'put', 'patch', 'get', 'tag', 'branch', 'prune', 'filter-branch', 'update-ref']);
/** 인자 자리 단어에서 확장자(`.exe`·`.cmd`·`.bat`·`.com`)를 뗀 이름(`terraform.exe apply` → `terraform apply`). */
const EXECUTABLE_SUFFIX = /\.(?:exe|cmd|bat|com)$/i;

/** 인자가 글(검색어·출력 문자열)인 명령: 따옴표 낱말을 도구·하위 명령 이름으로 풀어 읽지 않는다. */
const TEXT_COMMANDS: ReadonlySet<string> = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'echo', 'printf', 'cat', 'ls', 'dir', 'sed', 'awk', 'head', 'tail', 'wc', 'diff', 'sort', 'cut', 'tr', 'test', 'type', 'findstr', 'select-string', 'write-host', 'write-output', 'write-error', 'say', 'man', 'help', 'which', 'where', 'whereis', 'tldr']);

const toolBase = (text: string): string => (text.split(/[\\/]/).pop() ?? '').replace(EXECUTABLE_SUFFIX, '').toLowerCase();

interface ScanState {
  /** 중괄호 확장이 상한(`MAX_BRACE_WORDS`)에 닿아 일부를 읽지 못했다. */
  overflow: boolean;
}

/**
 * heredoc 본문을 뗀 본문(`main`)과 본문들(`bodies`). 본문이 어디로 가는지(원격 셸·`| sh`)는 알 수 없으므로 **버리지 않고** 따로 읽는다(사본만 만든다 — 산문 속 따옴표가 이름 자리 변경으로 세어지지 않게).
 * 헤더는 `<<WORD`·`<<-WORD`·`<<'WORD'`·`<<"WORD"`(here-string `<<<`는 제외). 종료 줄이 없으면 나머지 전부가 본문이다. 입력 길이에 선형이다.
 */
interface HeredocBody {
  readonly text: string;
  /** 본문을 실행하는 쪽(셸·인터프리터·원격 셸·`| sh`)이 헤더 줄에 있다. 그러면 본문 속 이름도 명령 이름으로 읽는다. */
  readonly executes: boolean;
}

/** heredoc 본문을 받아 실행하는 명령(헤더 줄 안): 셸·인터프리터·원격 실행·컨테이너 실행. */
const HEREDOC_EXECUTOR = /(?:^|[\s;&|(])(?:(?:ba|z|da|k)?sh|pwsh|powershell|python3?|node|perl|ruby|php|source|eval|ssh|su|wsl|docker|podman|kubectl|xargs)(?:\.exe)?(?:\s|$)|(?:^|\s)\.\s/i;

function splitHeredocs(text: string): { readonly main: string; readonly bodies: readonly HeredocBody[] } {
  if (!text.includes('<<')) return { main: text, bodies: [] };
  const header = /(?<!<)<<(?!<)-?[ \t]*(?:"([^"\n]+)"|'([^'\n]+)'|\\?([A-Za-z_]\w*))/g;
  const bodies: HeredocBody[] = [];
  let main = '';
  let position = 0;
  let searchFrom = 0;
  for (let attempts = 0; attempts < 64; attempts += 1) {
    header.lastIndex = searchFrom;
    const match = header.exec(text);
    if (match === null) break;
    searchFrom = match.index + 2;
    // 따옴표 속(`echo "<<X"`)·산술 시프트(`$((1<<N))`)·단어 글자 바로 뒤의 `<<`는 heredoc 헤더가 아니다: 가짜 헤더로 뒤 줄을 본문으로 숨길 수 없다.
    const before = text.slice(Math.max(text.lastIndexOf('\n', match.index) + 1, match.index - 2_000), match.index);
    if (((before.match(/["']/g) ?? []).length % 2 === 1) || /[\w$(]$/.test(before)) continue;
    const tag = match[1] ?? match[2] ?? match[3] ?? '';
    const lineEnd = text.indexOf('\n', match.index + match[0].length);
    if (lineEnd < 0) break;
    let cursor = lineEnd + 1;
    let terminator = -1;
    while (cursor <= text.length) {
      const newline = text.indexOf('\n', cursor);
      const stop = newline < 0 ? text.length : newline;
      if (text.slice(cursor, stop).trim() === tag) { terminator = cursor; break; }
      if (newline < 0) break;
      cursor = newline + 1;
    }
    if (terminator < 0) break; // 종료 줄이 없으면 본문을 따로 떼지 않는다: 나머지 전부를 명령으로 읽는다
    main += text.slice(position, lineEnd + 1);
    const body = text.slice(lineEnd + 1, terminator);
    // 본문을 실행하는 쪽(원격 셸·인터프리터·`| sh`)이면 본문 안의 읽을 수 없는 이름도 이름 자리 변경으로 센다.
    const executes = HEREDOC_EXECUTOR.test(text.slice(Math.max(text.lastIndexOf('\n', match.index) + 1, match.index - 400), lineEnd));
    bodies.push({ text: body, executes });
    position = terminator;
    searchFrom = Math.max(searchFrom, terminator);
  }
  return { main: main + text.slice(position), bodies };
}

/** `open`(여는 따옴표 위치)에서 짝 따옴표 다음 위치. 짝이 없으면 -1. 큰따옴표 안의 `$(…)`(안에 따옴표가 있어도)와 `\` 이스케이프를 건너뛴다. */
function skipQuoted(text: string, open: number, depth: number): number {
  if (text.charAt(open) === "'") {
    const close = text.indexOf("'", open + 1);
    return close < 0 ? -1 : close + 1;
  }
  for (let k = open + 1; k < text.length; k += 1) {
    const code = text.charCodeAt(k);
    if (code === 92) { k += 1; continue; }
    if (code === 34) return k + 1;
    if (code === 36 && text.charCodeAt(k + 1) === 40) {
      const end = skipParen(text, k + 1, depth + 1);
      if (end < 0) return -1;
      k = end - 1;
    }
  }
  return -1;
}

/** `open`(여는 괄호 위치)에서 짝 괄호 다음 위치. 짝이 없거나 중첩이 깊으면 -1. */
function skipParen(text: string, open: number, depth: number): number {
  if (depth > 12) return -1;
  let level = 0;
  for (let k = open; k < text.length; k += 1) {
    const char = text.charAt(k);
    if (char === '\\') { k += 1; continue; }
    if (char === "'" || char === '"') {
      const end = skipQuoted(text, k, depth);
      if (end < 0) return -1;
      k = end - 1;
      continue;
    }
    if (char === '(') level += 1;
    else if (char === ')') { level -= 1; if (level === 0) return k + 1; }
  }
  return -1;
}

interface NameToken {
  readonly kind: 'space' | 'sep' | 'word' | 'comment';
  readonly raw: string;
}

const isBlank = (char: string): boolean => char === ' ' || char === '\t';
/** `\r`도 구분자로 본다: PowerShell은 CR로도 문장을 끝낸다(bash에서는 단어 글자이지만 위험한 쪽으로 읽는다). */
const isSeparatorChar = (char: string): boolean => char === ';' || char === '|' || char === '&' || char === '\n' || char === '\r';

/**
 * 명령을 공백·구분자·단어·주석으로 가른다. 따옴표 안·`$(…)` 안·`\`로 이스케이프된 글자는 단어에 속한다. 단어 시작의 `#`는 줄 끝까지 주석이다(주석 속 따옴표가 뒤 줄을 삼키지 않게). 입력 길이에 선형이다.
 */
function tokenizeNames(text: string): { readonly tokens: NameToken[]; readonly unclosed: boolean } {
  const tokens: NameToken[] = [];
  let unclosed = false;
  const length = text.length;
  let index = 0;
  const lastSignificant = (): NameToken | null => {
    for (let k = tokens.length - 1; k >= 0; k -= 1) if (tokens[k]?.kind !== 'space') return tokens[k] ?? null;
    return null;
  };
  while (index < length) {
    const char = text.charAt(index);
    if (isBlank(char)) {
      let end = index + 1;
      while (end < length && isBlank(text.charAt(end))) end += 1;
      tokens.push({ kind: 'space', raw: text.slice(index, end) });
      index = end;
      continue;
    }
    if (char === '#') {
      let end = index + 1;
      while (end < length && text.charAt(end) !== '\n' && text.charAt(end) !== '\r') end += 1;
      tokens.push({ kind: 'comment', raw: text.slice(index, end) });
      index = end;
      continue;
    }
    if (isSeparatorChar(char)) {
      const previous = lastSignificant();
      // 명령 맨 앞의 `&`(PowerShell 호출 연산자)는 구분자가 아니라 단어다.
      if (char === '&' && text.charAt(index + 1) !== '&' && (previous === null || previous.kind === 'sep' || previous.raw === '{')) { tokens.push({ kind: 'word', raw: '&' }); index += 1; continue; }
      let end = index + 1;
      while (end < length && isSeparatorChar(text.charAt(end))) end += 1;
      tokens.push({ kind: 'sep', raw: text.slice(index, end) });
      index = end;
      continue;
    }
    if (char === '(' || char === ')' || char === '`') { tokens.push({ kind: 'sep', raw: char }); index += 1; continue; } // 단어 시작의 역따옴표는 명령 치환의 열기·닫기
    if (char === '$' && text.charAt(index + 1) === '(') { tokens.push({ kind: 'sep', raw: '$(' }); index += 2; continue; }
    let end = index;
    for (; end < length;) {
      const current = text.charAt(end);
      if (isBlank(current) || isSeparatorChar(current) || current === '(' || current === ')') break;
      if (current === "'" || current === '"') {
        const after = skipQuoted(text, end, 0);
        if (after < 0) { unclosed = true; end = length; break; } // 닫히지 않은 따옴표(윈도 경로 끝 `\"`·`it's` 같은 글): 나머지는 이 단어이고 뒤의 이름을 읽을 수 없다
        end = after;
      } else if (current === '$') {
        const next = text.charAt(end + 1);
        if (next === "'") { // ANSI-C `$'…'`: 안의 `\'`는 닫는 따옴표가 아니다
          let k = end + 2;
          while (k < length && text.charAt(k) !== "'") k += text.charAt(k) === '\\' ? 2 : 1;
          end = k >= length ? length : k + 1;
        } else if (next === '"') end += 1; // `$"…"`: 다음 반복에서 큰따옴표로 처리
        else if (next === '(') { const after = skipParen(text, end + 1, 0); end = after < 0 ? length : after; }
        else if (next === '{') { const close = text.indexOf('}', end + 2); end = close < 0 ? end + 2 : close + 1; }
        else end += 1;
      } else if (current === '\\') end = Math.min(length, end + 2);
      else if (current === '`') {
        const next = text.charAt(end + 1);
        if (next === '' || isBlank(next) || isSeparatorChar(next) || next === ')') break; // 명령 치환을 닫는 역따옴표
        end += 2; // 단어 안의 역따옴표는 PowerShell 이스케이프(빈 역따옴표 쌍도 이 두 글자)
      } else end += 1;
    }
    if (end <= index) end = index + 1;
    tokens.push({ kind: 'word', raw: text.slice(index, end) });
    index = end;
  }
  return { tokens, unclosed };
}

/** 단어 전체가 따옴표 문자열 하나이면 그 속(큰따옴표는 `\"`·`\\`·`\$`·`` \` ``를 푼다), 아니면 null. */
function wrappedContent(raw: string): string | null {
  const first = raw.charAt(0);
  if ((first !== '"' && first !== "'") || raw.length < 2 || skipQuoted(raw, 0, 0) !== raw.length) return null;
  const inner = raw.slice(1, -1);
  return first === '"' ? inner.replace(/\\(["\\$`])/g, '$1') : inner;
}

/** 중괄호 확장(`{a,b}`·`c{u,}rl`): 따옴표 밖의 쉼표 목록을 단어로 펼친다(최대 `MAX_BRACE_WORDS`개, 넘으면 `state.overflow`). 펼칠 것이 없으면 null. */
function expandBraces(word: string, state: ScanState, depth = 0): string[] | null {
  for (let i = 0; i < word.length; i += 1) {
    const char = word.charAt(i);
    if (char === '\\') { i += 1; continue; }
    if (char === "'" || char === '"') {
      const end = skipQuoted(word, i, 0);
      if (end < 0) return null;
      i = end - 1;
      continue;
    }
    if (char === '$' && word.charAt(i + 1) === '{') { const close = word.indexOf('}', i + 2); if (close < 0) return null; i = close; continue; }
    if (char !== '{') continue;
    let level = 0;
    let close = -1;
    const commas: number[] = [];
    for (let k = i; k < word.length; k += 1) {
      const inner = word.charAt(k);
      if (inner === '\\') { k += 1; continue; }
      if (inner === "'" || inner === '"') { const end = skipQuoted(word, k, 0); if (end < 0) break; k = end - 1; continue; }
      if (inner === '{') level += 1;
      else if (inner === '}') { level -= 1; if (level === 0) { close = k; break; } } else if (inner === ',' && level === 1) commas.push(k);
    }
    if (close < 0 || commas.length === 0) continue;
    const prefix = word.slice(0, i);
    const suffix = word.slice(close + 1);
    const bounds = [i, ...commas, close];
    const out: string[] = [];
    for (let part = 0; part + 1 < bounds.length; part += 1) {
      const candidate = `${prefix}${word.slice((bounds[part] ?? 0) + 1, bounds[part + 1])}${suffix}`;
      const deeper = depth < 3 ? expandBraces(candidate, state, depth + 1) : null;
      out.push(...(deeper ?? [candidate]));
      if (out.length >= MAX_BRACE_WORDS) { state.overflow = true; break; }
    }
    return out.slice(0, MAX_BRACE_WORDS);
  }
  return null;
}

/** 단어 하나를 셸이 만든 모양으로(공백으로 이은 단어들). 읽을 수 없으면 null. 윈도 경로 모양이면 역슬래시는 구분자로 둔다. */
function normalizeNameWord(raw: string, windowsPath: boolean, state: ScanState): string | null {
  if (raw.length > MAX_NAME_WORD) return null;
  let word = windowsPath ? raw.replace(/\\/g, BACKSLASH_GUARD) : raw;
  word = word.replace(EMPTY_EXPANSION, '');
  const expanded = expandBraces(word, state) ?? [word];
  const parts: string[] = [];
  for (const item of expanded) {
    const text = shellWordText(item);
    if (text === null) return null;
    parts.push(text);
  }
  return parts.join(' ').split(BACKSLASH_GUARD).join('\\');
}

/** 역슬래시가 경로 구분자인 단어인가: 드라이브(`C:\`)·`.\`·UNC·`~\` 시작이거나, 인자 자리에서 구분자가 둘 이상이거나 점·`:`·`/`가 낀 경우. 명령 이름 자리의 모호한 경우는 `commandWordVerdict`가 따로 다룬다. */
function isWindowsPathWord(raw: string, commandPosition: boolean): boolean {
  if (WINDOWS_PATH_START.test(raw)) return true;
  if (commandPosition) return false;
  const backslashes = raw.split('\\').length - 1;
  return backslashes >= 2 || (backslashes === 1 && /[.:/]/.test(raw));
}

interface WordVerdict {
  readonly altered: boolean;
  readonly replacement: string | null;
}

const PLAIN_WORD: WordVerdict = { altered: false, replacement: null };

/** 같은 명령에서 정해진 변수의 값(리터럴이면 문자열, 알 수 없으면 null). */
type AssignedValues = ReadonlyMap<string, string | null>;

function literalValue(raw: string): string | null {
  const wrapped = wrappedContent(raw);
  const value = wrapped ?? raw;
  return /^[\w.+/:@-]*$/.test(value) && (wrapped !== null || !/["'`$\\]/.test(raw)) ? value : null;
}

/** 같은 명령 안의 대입(`a=rm`·`export a=rm`·`$a = 'rm'`·`$env:A=…`·`for a in …`)을 모은다. 같은 이름을 다른 값으로 두 번 정하면 값을 알 수 없다. */
function collectAssignments(tokens: readonly NameToken[]): AssignedValues {
  const values = new Map<string, string | null>();
  const set = (name: string, value: string | null): void => { values.set(name, values.has(name) && values.get(name) !== value ? null : value); };
  const significant = tokens.filter((token) => token.kind !== 'space' && token.kind !== 'comment');
  for (let k = 0; k < significant.length; k += 1) {
    const token = significant[k];
    if (token === undefined || token.kind !== 'word') continue;
    const inline = /^(?:\$env:|\$\{env:)?\$?([A-Za-z_]\w*)\}?[+\-*/%]?=(.*)$/s.exec(token.raw);
    if (inline !== null) { set(inline[1] ?? '', inline[2] === '' ? literalValue(significant[k + 1]?.kind === 'word' ? significant[k + 1]?.raw ?? '' : '') : literalValue(inline[2] ?? '')); continue; }
    const variable = /^\$([A-Za-z_]\w*)$/.exec(token.raw)?.[1];
    const operator = significant[k + 1];
    if (variable !== undefined && operator?.kind === 'word' && /^[+\-*/%]?=$/.test(operator.raw)) { set(variable, operator.raw === '=' ? literalValue(significant[k + 2]?.kind === 'word' ? significant[k + 2]?.raw ?? '' : '') : null); continue; }
    if (token.raw === 'for' && significant[k + 1]?.kind === 'word' && significant[k + 2]?.raw === 'in') set(significant[k + 1]?.raw ?? '', null);
    if (token.raw === 'read' || token.raw === 'mapfile' || token.raw === 'readarray' || token.raw === 'getopts') { // 입력에서 값을 받는 변수: 값을 알 수 없다
      for (let j = k + 1; j < significant.length && j <= k + 8 && significant[j]?.kind === 'word'; j += 1) { const name = significant[j]?.raw ?? ''; if (/^[A-Za-z_]\w*$/.test(name)) set(name, null); }
    }
    if (token.raw === 'printf' && significant[k + 1]?.raw === '-v' && /^[A-Za-z_]\w*$/.test(significant[k + 2]?.raw ?? '')) set(significant[k + 2]?.raw ?? '', null);
  }
  return values;
}

/**
 * 이름이 변수·확장뿐인 단어(`$a`·`${a}`·`$a$b`·`$1`·`${a:-x}`): 같은 명령에서 리터럴로 정한 변수는 값으로 바꾼 사본을 만들고(`a=rm; $a -rf /` → `rm -rf /`),
 * 값을 알 수 없는 대입·위치 인자·특수 확장과 이 명령에서 정하지 않은 변수(`$a`·`$CC`)는 이름을 감춘 것으로 본다. 허용 목록은 `${PYTHON:-python3}` 형태 하나뿐이다(TASK-122 Head 점검 ⓐ).
 */
function expansionVerdict(word: string, values: AssignedValues): WordVerdict {
  if (/\$[@*#?\-\d]|\$\{[^A-Za-z_]/.test(word)) return { altered: true, replacement: null };
  let assignedCount = 0;
  let unknown = false;
  const text = word.replace(/\$\{([A-Za-z_]\w*)([^}]*)\}|\$([A-Za-z_]\w*)/g, (_whole: string, braced: string | undefined, operator: string | undefined, bare: string | undefined) => {
    const name = braced ?? bare ?? '';
    if (!values.has(name)) {
      // 이 명령에서 정하지 않은 변수는 값을 알 수 없다: 허용 목록(`${PYTHON:-python3}` 형태 하나)만 기본값으로 읽고, 나머지(`$a`·`${x:-rm}`)는 이름을 감춘 것으로 본다.
      const allowed = name === 'PYTHON' && operator !== undefined && /^\$\{PYTHON:-python(?:3(?:\.\d+)?)?\}$/.test(word);
      if (!allowed) { unknown = true; return ''; }
      assignedCount += 1;
      return (operator ?? '').slice(2);
    }
    assignedCount += 1;
    const value = values.get(name);
    if (value === null || value === undefined || (braced !== undefined && operator !== undefined && operator !== '')) { unknown = true; return ''; }
    return value;
  });
  if (unknown) return { altered: true, replacement: null };
  if (assignedCount === 0) return PLAIN_WORD;
  if (text.includes('$')) return { altered: true, replacement: null };
  return { altered: false, replacement: text };
}

/**
 * 명령 이름 자리의 단어를 판정한다. 통째로 따옴표를 씌운 이름(`"rm"`)은 이름은 그대로 읽히므로(사본이 규칙을 잡는다) 바뀐 것으로 세지 않고,
 * 속에 변수·명령 치환이 있으면(`"$a"`·`"$(printf r%s m)"`) 이름이 감춰진 것이다. 윈도 경로(`.\x`·`C:\x`)와 변수·홈으로 시작하는 경로는 이름이 아니라 경로다.
 */
function commandWordVerdict(raw: string, values: AssignedValues, lenientVariables: boolean, state: ScanState): WordVerdict {
  const wrapped = wrappedContent(raw);
  if (wrapped !== null) {
    if ((/^\$\(|^`/.test(wrapped)) && !/^\$\([^)]*\)[\\/]/.test(wrapped)) return { altered: true, replacement: null };
    if (!lenientVariables && EXPANSION_ONLY_WORD.test(wrapped)) return expansionVerdict(wrapped, values);
    if (INNER_SUBSTITUTION.test(wrapped)) return { altered: true, replacement: null }; // `"c$(true)url"`·`"c$1url"`: 따옴표를 씌워도 이름 속 치환·빈 위치 인자는 이름을 감춘다
  } else {
    if (VARIABLE_LED_PATH.test(raw) && !/["'`^]/.test(raw)) return PLAIN_WORD; // `$HOME/bin/tool`: 이름이 아니라 경로로 부르는 프로그램(따옴표로 쪼갠 경로 이름은 아래에서 푼다)
    if (EXPANSION_ONLY_WORD.test(raw)) return lenientVariables ? PLAIN_WORD : expansionVerdict(raw, values);
  }
  const windowsPath = isWindowsPathWord(raw, true);
  const normalized = normalizeNameWord(raw, windowsPath, state);
  if (normalized === null) return { altered: true, replacement: null };
  const stripped = (text: string): string => (TOOL_NAMES.has(toolBase(text)) ? text.replace(EXECUTABLE_SUFFIX, '') : text);
  if (wrapped !== null) { const text = stripped(normalized); return { altered: false, replacement: text === raw ? null : text }; }
  if (normalized !== raw) {
    // 구분자가 둘 이상이거나 실행 파일 확장자가 붙은 모호한 백슬래시 단어(`.venv\Scripts\python`·`build\app.exe`)는 윈도 경로일 수 있다.
    // 따옴표·치환 표지가 없고 풀어 읽어도 규칙이 읽는 도구 이름이 아니면 경로로 보고 건드리지 않는다(풀어 읽으면 도구 이름이 되는 모양이면 쪼갠 이름이다).
    const backslashes = raw.split('\\').length - 1;
    const markers = /["'`^$]/.test(raw);
    const ambiguous = !markers && (backslashes >= 2 || (backslashes === 1 && EXECUTABLE_EXTENSION.test(raw)));
    if (ambiguous && !TOOL_NAMES.has(toolBase(normalized))) return PLAIN_WORD;
    return { altered: true, replacement: stripped(normalized) };
  }
  // 글자 사이에 낀 변수(`c$xurl`·`rm$IFS-rf`)와 이름 끝 조각의 와일드카드(`/bin/r?`·`r[m]`·`r*`): 실제 이름은 실행 때 정해진다. 테스트 명령 `[`·`[[`, PowerShell 형식 `[Math]::Round`, `case`의 `*)`는 제외한다.
  const lastSegment = raw.replace(/^["']|["']$/g, '').split(/[\\/]/).pop() ?? '';
  const indexed = raw.startsWith('$') || /^[A-Za-z_]\w*\[[^\]]*\]\+?=/.test(raw); // `$files[0].Name`·`arr[0]=1`은 인덱스 표기이지 와일드카드 이름이 아니다
  const wildcard = !indexed && !raw.startsWith('[') && /[A-Za-z]/.test(lastSegment) && /[*?]|\[[^\]]*\]/.test(lastSegment);
  const plain = stripped(raw);
  return { altered: wildcard || INNER_SUBSTITUTION.test(raw) || CMD_VARIABLE_IN_NAME.test(raw), replacement: plain === raw ? null : plain };
}

/**
 * 인자·하위 명령 자리의 단어를 사본에서 바꿀 모양으로. ① 이름 안에 낀 따옴표 조각(공백 없는 조각: `pub''lish`·`$HO'M'E`·`/ho"m"e`·`.e''nv`·`--regis''try=…`)은 값이 무엇이든 벗긴다 —
 * 정상 입력에서 단어 속 따옴표 조각은 값을 이을 때뿐이다. ② 백슬래시·`^`·백틱·빈 변수·중괄호는 풀린 단어가 이름 모양이거나 규칙이 읽는 도구·하위 명령·옵션일 때만 푼다(`app\dist`·`src\main` 같은
 * 윈도 상대 경로 인자는 그대로). ③ 통째로 따옴표를 씌운 단어는 속이 규칙이 읽는 낱말(`"apply"`·`"-T"`·`'Post'`·`"curl"`)일 때만 따옴표를 벗긴다(`npm run "build"`·`-m "a b"`는 그대로).
 */
function argumentReplacement(raw: string, state: ScanState, command: string, previous: string): string | null {
  if (raw.length > MAX_NAME_WORD) return null; // 이름이 아니다: 긴 단어에 정규식을 돌리면 이차 시간이 된다
  const wrapped = wrappedContent(raw);
  if (wrapped !== null) {
    // `git "push"`는 git 전용 판독(scanGit)이 따로 읽고, 검색·출력 명령의 따옴표 낱말(`grep "git" f`·`echo "push"`)은 이름이 아니라 글이다.
    if (command === 'git' || TEXT_COMMANDS.has(command)) return null;
    if (!/^[\w.+@:/=-]+$/.test(wrapped)) return null;
    // 옵션의 값(`find -name "git"`·`-m "push"`)은 이름이 아니라 값이다. 실행을 받는 옵션(`-exec`)만 도구 이름으로 읽는다.
    const optionValue = /^-/.test(previous) && !/^-(?:exec|execdir|ok|okdir|command|c|e)$/i.test(previous);
    return wrapped.startsWith('-') || ARGUMENT_KEYWORDS.has(wrapped.toLowerCase()) || (!optionValue && TOOL_NAMES.has(toolBase(wrapped))) ? wrapped : null;
  }
  const braces = /\{[^{}]*,/.test(raw);
  if (!braces && !/["'\\`^$]/.test(raw)) return TOOL_NAMES.has(toolBase(raw)) && EXECUTABLE_SUFFIX.test(raw) ? raw.replace(EXECUTABLE_SUFFIX, '') : null;
  // 따옴표가 없는 단어의 빈 확장·`^`·백틱 이스케이프(`~/$@`·`/cr$@eate`·`HK^LM\SOFTWARE`·`/w:C:\`): 이름 모양이 아니어도(경로·값) 걷어 낸 사본을 만든다. 백슬래시는 그대로 둔다(윈도 경로).
  if (!/["']/.test(raw)) {
    const lite = raw.replace(ARGUMENT_EMPTY_EXPANSION, '').replace(/\^(?=\S)/g, '').replace(/`/g, '');
    if (lite !== raw && lite !== '') return lite;
  }
  const literal = normalizeNameWord(raw, !raw.includes("$'"), state); // ANSI-C(`$'\x70ush'`)의 역슬래시는 이스케이프다
  if (literal !== null && literal !== raw) {
    if (braces || NAME_LIKE_TEXT.test(literal)) return literal;
    if (splitQuoteShape(raw)) return literal;
    const stripped = TOOL_NAMES.has(toolBase(literal)) ? literal.replace(EXECUTABLE_SUFFIX, '') : literal;
    if (stripped !== literal && PATHISH_TEXT.test(literal)) return stripped;
  }
  if (raw.includes('\\')) {
    const escaped = normalizeNameWord(raw, false, state);
    if (escaped !== null && escaped !== raw && PATHISH_TEXT.test(escaped)) {
      const stem = escaped.replace(EXECUTABLE_SUFFIX, '');
      if (NAME_LIKE_TEXT.test(escaped) ? escaped.startsWith('-') || ARGUMENT_KEYWORDS.has(escaped.toLowerCase()) || TOOL_NAMES.has(toolBase(escaped)) : TOOL_NAMES.has(toolBase(escaped))) return TOOL_NAMES.has(toolBase(escaped)) ? stem : escaped;
      // 윈도 경로가 아닌 모양: `/`·`-`로 시작하는 옵션·POSIX 경로(`/cr\eate`·`/dev/t\cp/x`), `키\=값`(`o\f=/dev/sda`), 도구의 하위 명령 자리 단어(`gh repo arch\ive`)
      if (/^[/-]/.test(raw) || /^\w*\\\w*=/.test(raw) || (!PATH_ARGUMENT_COMMANDS.has(command) && /^[.\\]?[A-Za-z][\w-]*(?:\\[A-Za-z][\w-]*)*$/.test(raw))) return escaped;
    }
  }
  return null;
}

/** 단어 속에 따옴표 조각이 있고 모든 조각의 속에 공백·구분자가 없다(값을 잇는 용도가 아니라 이름을 쪼개는 모양). */
function splitQuoteShape(raw: string): boolean {
  let found = false;
  for (const match of raw.matchAll(SPLIT_QUOTE_SEGMENT)) {
    if (/[\s;&|<>]/.test(match[1] ?? match[2] ?? '')) return false;
    found = true;
  }
  return found;
}

/** 단어 속의 `$(…)`·역따옴표 치환 본문(작은따옴표 밖). 이 본문은 명령이다. 최대 `MAX_NESTED_PARTS`개. */
function substitutionBodies(raw: string): { readonly bodies: string[]; readonly incomplete: boolean } {
  const bodies: string[] = [];
  let quote = false;
  let double = false;
  let unmatched = 0;
  let incomplete = false;
  for (let i = 0; i < raw.length && bodies.length <= MAX_NESTED_PARTS; i += 1) {
    const char = raw.charAt(i);
    if (char === '\\') { i += 1; continue; }
    if (char === '"' && !quote) { double = !double; continue; }
    if (char === "'" && !double) { quote = !quote; continue; } // 큰따옴표 안의 작은따옴표는 글자다(`"it's $(…)"`의 치환은 실행된다)
    if (quote) continue;
    if (char === '$' && raw.charAt(i + 1) === '(') {
      const end = skipParen(raw, i + 1, 0);
      if (end > 0) { bodies.push(raw.slice(i + 2, end - 1)); i = end - 1; } else if ((unmatched += 1) > 4) { incomplete = true; break; } // 짝 없는 `$(` 반복은 이차 시간이므로 몇 번 뒤에 멈추고 읽지 못한 것으로 둔다
    } else if (char === '`') {
      const close = raw.indexOf('`', i + 1);
      // PowerShell 이스케이프 쌍(`` `n[OK] done`n ``)은 명령 치환이 아니다: 본문이 이스케이프 글자 하나로 시작하고 바로 글자·숫자가 이어지지 않으면 건너뛴다.
      if (close > 0 && !/^[0abefnrtv`"'$](?![A-Za-z0-9_])/.test(raw.slice(i + 1, close))) { bodies.push(raw.slice(i + 1, close)); i = close; }
    }
  }
  return { bodies, incomplete };
}

interface QuotedPayload {
  readonly text: string;
  /** 실행을 받는 명령의 인자다: 속의 이름 자리 변경도 센다. */
  readonly strict: boolean;
  /** 글 자체가 셸이 만든 모양이라(원문에는 없다) 사본으로 삼는다. */
  readonly asReading: boolean;
  readonly powershell: boolean;
}

/** 인자 자리의 `$(…)`·역따옴표가 원격에서 실행될 명령이 되는 명령. */
const SUBSTITUTION_EXEC_COMMANDS: ReadonlySet<string> = new Set(['ssh', 'su', 'wsl', 'nsenter', 'runas']);

interface NameWalk {
  readonly altered: boolean;
  readonly replacements: ReadonlyMap<number, string>;
  /** 인자 자리 따옴표 문자열의 속(쉘 명령일 수 있음). 실행을 받는 명령(`strict`)이 아니면 사본만 만들고 이름 자리 변경으로는 세지 않는다(커밋 메시지·검색어가 많다). */
  readonly quotedPayloads: readonly QuotedPayload[];
  /** 단어 속 명령 치환 본문(`x=$(…)`·`--out=$(…)`·`"$(…)"`). 명령이라 이름 자리 변경도 센다. */
  readonly substitutions: readonly string[];
  /** 읽을 수 있는 개수를 넘겨 일부를 읽지 못했다. */
  readonly truncated: boolean;
}

/** 열린 `$(`·`(`·역따옴표 앞의 상태(닫으면 되돌린다: `ls $(pwd)/src`의 `/src`는 새 명령이 아니라 같은 인자다). */
interface SavedSegment {
  readonly kind: '$(' | '(' | '`';
  readonly commandStart: boolean;
  readonly skipSegment: boolean;
  readonly wrapper: string;
  readonly expectValue: boolean;
  readonly afterAssignment: boolean;
  readonly command: string;
}

/** `$(`·`(`·역따옴표의 닫는 짝 인덱스를 O(N) 1회 스캔으로 미리 계산한다(반복 `$(` 병적 입력의 O(N²) 제거). */
function buildSubstitutionCloseMap(tokens: readonly NameToken[]): Map<number, number> {
  const closeOf = new Map<number, number>();
  const parenStack: number[] = [];
  let openBacktick = -1;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined || token.kind !== 'sep') continue;
    if (token.raw === '`') {
      if (openBacktick >= 0) {
        if (i <= openBacktick + 2_000) closeOf.set(openBacktick, i);
        openBacktick = -1;
      } else {
        openBacktick = i;
      }
      continue;
    }
    if (token.raw === '$(' || token.raw === '(') {
      parenStack.push(i);
    } else if (token.raw === ')' && parenStack.length > 0) {
      const open = parenStack.pop()!;
      if (i <= open + 2_000) closeOf.set(open, i);
    }
  }
  return closeOf;
}

/** `$(`·역따옴표가 명령 이름 자리에서 열렸을 때, 닫는 짝 바로 뒤가 경로(`$(npm bin)/tsc`)인가. 짝을 못 찾으면 false. */
function substitutionIsPathPrefix(tokens: readonly NameToken[], open: number, closeMap: ReadonlyMap<number, number>): boolean {
  const close = closeMap.get(open);
  if (close === undefined) return false;
  return /^[\\/]/.test(tokens[close + 1]?.kind === 'word' ? tokens[close + 1]?.raw ?? '' : '');
}

function walkNames(tokens: readonly NameToken[], state: ScanState, powershell: boolean): NameWalk {
  const replacements = new Map<number, string>();
  const quotedPayloads: QuotedPayload[] = [];
  const substitutions: string[] = [];
  const values = collectAssignments(tokens);
  let truncated = false;
  let altered = false;
  let commandStart = true;
  let skipSegment = false;
  let wrapper = '';
  let expectValue = false;
  let afterAssignment = false;
  let command = '';
  const stack: SavedSegment[] = [];
  let substitutionCloseMap: Map<number, number> | null = null;
  const getSubstitutionCloseMap = (): Map<number, number> => (substitutionCloseMap ??= buildSubstitutionCloseMap(tokens));
  const nextSignificant = (from: number): NameToken | null => {
    for (let k = from + 1; k < tokens.length; k += 1) {
      const candidate = tokens[k];
      if (candidate !== undefined && candidate.kind !== 'space' && candidate.kind !== 'comment') return candidate;
    }
    return null;
  };
  // `strict`: 실행을 받는 명령(`ssh host '…'`·`sh -c '…'`)의 인자 문자열. 속의 읽을 수 없는 이름도 이름 자리 변경으로 세고, 개수·길이 한도를 넘으면 읽지 못한 것으로 본다. 그 밖의 문자열(커밋 메시지·검색어)은 사본만 만든다.
  const pushPayload = (raw: string, strict = false, powershellPayload = false): void => {
    const content = wrappedContent(raw);
    if (content === null || !(strict ? /['"\\`^$*?[{%!]/ : /['"\\`^]|\$[({]/).test(content)) return;
    if (quotedPayloads.length >= MAX_NESTED_PARTS || content.length > MAX_QUOTED_PAYLOAD_CHARS) { if (strict) truncated = true; return; }
    quotedPayloads.push({ text: content, strict, asReading: false, powershell: powershellPayload });
  };
  // 따옴표 조각·이스케이프로 이어 붙인 실행 인자(`'r''m -rf /'`·`r\m\ -rf\ /`): 셸이 만든 글이 곧 명령이므로 그 글 자체를 사본으로 삼는다.
  const pushDecoded = (raw: string): void => {
    if (wrappedContent(raw) !== null || !/["'\\]/.test(raw)) return;
    const decoded = normalizeNameWord(raw, false, state);
    if (decoded === null || decoded === raw || !/\s/.test(decoded)) return;
    if (quotedPayloads.length >= MAX_NESTED_PARTS || decoded.length > MAX_QUOTED_PAYLOAD_CHARS) { truncated = true; return; }
    quotedPayloads.push({ text: decoded, strict: true, asReading: true, powershell: false });
  };
  const resetSegment = (): void => { commandStart = true; skipSegment = false; wrapper = ''; expectValue = false; afterAssignment = false; command = ''; };
  for (let t = 0; t < tokens.length; t += 1) {
    const token = tokens[t];
    if (token === undefined || token.kind === 'space' || token.kind === 'comment') continue;
    if (token.kind === 'sep') {
      const raw = token.raw;
      const top = stack[stack.length - 1];
      const opens = raw === '$(' || raw === '(' || (raw === '`' && top?.kind !== '`');
      if (opens) {
        // 명령 치환이 이름 자리를 대신한다(`$(printf 'r%s' m) -rf /`): 실제 이름은 치환 결과다. 경로의 앞부분(`$(npm bin)/tsc`)이면 이름이 아니라 경로다.
        if ((raw === '$(' || raw === '`') && commandStart && !skipSegment && !substitutionIsPathPrefix(tokens, t, getSubstitutionCloseMap())) altered = true;
        // 원격 실행 명령의 인자 자리 치환(`ssh host $(printf r%s m) -rf /`): 치환 결과가 원격에서 실행될 명령이다.
        if ((raw === '$(' || raw === '`') && !commandStart && !skipSegment && SUBSTITUTION_EXEC_COMMANDS.has(command)) altered = true;
        stack.push({ kind: raw === '$(' ? '$(' : raw === '(' ? '(' : '`', commandStart, skipSegment, wrapper, expectValue, afterAssignment, command });
        resetSegment();
      } else if (raw === ')' || raw === '`') {
        let saved = stack.pop();
        while (raw === ')' && saved !== undefined && saved.kind === '`') saved = stack.pop(); // 닫히지 않은 역따옴표는 괄호가 닫는다
        if (saved !== undefined) ({ commandStart, skipSegment, wrapper, expectValue, afterAssignment, command } = saved);
        else resetSegment();
      } else resetSegment();
      continue;
    }
    const raw = token.raw;
    if (raw.includes('$(') || raw.includes('`')) {
      const found = substitutionBodies(raw);
      if (found.incomplete) truncated = true;
      for (const body of found.bodies) { if (substitutions.length >= MAX_NESTED_PARTS) { truncated = true; break; } substitutions.push(body); }
    }
    if (skipSegment) continue;
    if (!commandStart) {
      let previous = '';
      for (let k = t - 1; k >= 0; k -= 1) { const before = tokens[k]; if (before !== undefined && before.kind !== 'space') { previous = before.kind === 'word' ? before.raw : ''; break; } }
      const replacement = argumentReplacement(raw, state, command, previous);
      const strict = EXEC_ARG_COMMANDS.has(command);
      if (replacement !== null) replacements.set(t, replacement);
      else {
        const powershellPayload = /^(?:pwsh|powershell)$/.test(command) && /^-(?:command|c)$/i.test(previous);
        pushPayload(raw, strict, powershellPayload);
        if (strict) pushDecoded(raw);
      }
      if (command === 'find' && /^-(?:exec|execdir|ok|okdir)$/i.test(raw)) { commandStart = true; wrapper = ''; } // `find … -exec CMD`: 다음 단어는 명령 이름이다
      continue;
    }
    if (expectValue) { // 래퍼 옵션의 값·리다이렉션 대상·함수 이름·대입 연산자(`env -S "…"`의 문자열은 쉘 명령일 수 있다)
      expectValue = false;
      pushPayload(raw, true);
      continue;
    }
    const lower = raw.toLowerCase();
    const assignmentContent = wrappedContent(raw);
    if (NAME_ASSIGNMENT.test(raw) || (assignmentContent !== null && NAME_ASSIGNMENT.test(assignmentContent))) continue; // `NAME=값` 접두 대입
    if (/^\$[\w:{}.]+[+\-*/%]?=/.test(raw)) {
      if (powershell) skipSegment = true;
      else {
        const next = nextSignificant(t);
        const name = LITERAL_ENV_ASSIGNMENT.exec(raw)?.[1] ?? '';
        // 셸이 불명확하면 허용 목록의 독립적인 리터럴 설정 한 토큰만 인정한다.
        if (!SAFE_ENV_NAME.test(name) || (next !== null && (next.kind !== 'sep' || !/^[;\r\n]+$/.test(next.raw)))) altered = true;
      }
      continue;
    }
    if (powershell && /^\$[\w:{}.]+$/.test(raw) && /^[+\-*/%]?=$/.test(nextSignificant(t)?.raw ?? '')) { expectValue = true; afterAssignment = true; continue; }
    if (/^\d*(?:&>|[<>]{1,2})$/.test(raw)) { expectValue = true; continue; } // 리다이렉션 연산자: 다음 단어는 대상이다
    if (/^\d*(?:&>|[<>]{1,2})&?\S/.test(raw)) continue; // 대상이 붙은 리다이렉션(`2>&1`·`>/dev/null`)
    if (lower === 'function') { expectValue = true; continue; } // 함수 정의: 다음 단어는 함수 이름이다
    if (NAME_KEYWORDS.has(lower)) continue;
    const base = lower.replace(/^.*[\\/]/, '');
    if (NAME_WRAPPERS.has(base) && !/["'\\`^$]/.test(raw)) { wrapper = base; continue; }
    if (wrapper !== '') {
      if (NAME_WRAPPER_VALUE_OPTIONS[wrapper]?.test(raw) === true) { expectValue = true; continue; }
      if (WRAPPER_PASSTHROUGH_WORD.test(raw)) continue;
    }
    if (/[*?[]/.test(raw) && nextSignificant(t)?.raw === ')') continue; // `case x in stop*) …`의 패턴이지 명령 이름이 아니다
    if (wrapper === 'xargs' && raw === '{}') altered = true; // `xargs -I{} {}`: 실행할 명령이 표준 입력에서 온다
    if (raw === '&' || raw === '.') { // PowerShell 호출 연산자·dot-source: 바로 뒤가 괄호·치환이면(`&`는 변수도) 실행할 이름을 알 수 없다. 평범한 단어면 그 단어가 명령 이름이다.
      const next = nextSignificant(t);
      const nextWord = next !== null && next.kind === 'word' ? next.raw.replace(/^["']/, '').replace(/["']$/, '') : '';
      // 변수 호출(`& $c`·`& "$c"`)은 이름을 알 수 없다. 변수로 시작하는 경로(`& $PSScriptRoot\build.ps1`)와 이 명령에서 리터럴로 정한 변수(`$npm = 'npm'; & $npm test`)는 아니다.
      const variableCall = raw === '&' && nextWord.startsWith('$') && !VARIABLE_LED_PATH.test(nextWord) && !(/^\$[A-Za-z_]\w*$/.test(nextWord) && values.get(nextWord.slice(1)) != null);
      if (next !== null && ((next.kind === 'sep' && (next.raw === '(' || next.raw === '$(' || next.raw === '`')) || variableCall)) altered = true;
      continue;
    }
    commandStart = false;
    command = toolBase(wrappedContent(raw) ?? raw);
    const verdict = commandWordVerdict(raw, values, afterAssignment, state);
    if (verdict.altered) altered = true;
    if (verdict.replacement !== null) replacements.set(t, verdict.replacement);
  }
  return { altered, replacements, quotedPayloads, substitutions, truncated };
}

/**
 * 이름 쪼개기 정규화(TASK-122). 입력이 `MAX_SCAN_CHARS`를 넘으면 읽지 않는다(호출부가 이미 `oversize`로 카드). 던지지 않는다: 읽는 도중 오류는 이름을 알 수 없는 것으로 본다.
 * `depth`는 중첩 단계(문자열·명령 치환·heredoc 본문: 세 단계까지 읽고 그 너머에 더 있으면 이름을 알 수 없는 것으로 본다). 읽을 수 있는 개수·길이를 넘겨 일부를 읽지 못했으면 이름을 알 수 없는 것으로 본다.
 */
const REVIEW_READ_OPTIONS = new Map<string, readonly string[]>([
  ['get-content', ['path', 'literalpath', 'raw', 'totalcount', 'tail', 'encoding']],
  ['get-childitem', ['path', 'literalpath', 'name', 'file', 'directory', 'filter', 'depth', 'recurse', 'force']],
  ['get-location', []], ['write-output', ['noenumerate']],
  ['select-string', ['pattern', 'path', 'literalpath', 'simplematch', 'quiet', 'casesensitive', 'notmatch']],
  ['convertfrom-json', []], ['measure-object', ['property', 'line', 'word', 'character', 'sum', 'average', 'minimum', 'maximum']],
  ['select-object', ['property', 'first', 'last', 'skip', 'unique', 'expandproperty']],
  ['where-object', ['property', 'eq', 'ne', 'like', 'notlike', 'match', 'notmatch', 'gt', 'ge', 'lt', 'le']],
  ['format-table', ['property', 'autosize', 'wrap', 'hidetableheaders']],
  ['test-path', ['path', 'literalpath', 'pathtype']], ['get-filehash', ['path', 'literalpath', 'algorithm']],
]);
const REVIEW_TEST = /^(?:npx(?:\.cmd)?[ \t]+(?:vitest|tsc)|npm(?:\.cmd)?[ \t]+(?:test|run[ \t]+typecheck))(?:[ \t]+[\w./\\=-]+)*$/i;
const REVIEW_LITERAL = /^(?:(?:\.?[\\/])?[\w.-]+(?:[\\/][\w.-]+)*|\.)$/;
const REVIEW_VARIABLE = /^\$[a-z_][\w]*(?:\.[a-z_][\w]*)*$/i;
const REVIEW_STRING = /^(?:"[\w .:=+-]*"|'[\w .:=+-]*')$/;

export function isLiteralPowerShellTest(text: string): boolean {
  return REVIEW_TEST.test(text) && !/(?:^|[\s\\/])\.\.(?=$|[\s\\/])/.test(text);
}

function reviewValue(text: string): boolean {
  return REVIEW_STRING.test(text) || REVIEW_VARIABLE.test(text) || /^-?\d+$/.test(text);
}

function reviewReadStage(stage: string): boolean {
  const [name = '', ...args] = stage.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? [];
  const cmdlet = name.toLowerCase();
  const options = REVIEW_READ_OPTIONS.get(cmdlet);
  if (options === undefined) return false;
  if (cmdlet === 'write-output' && /^write-output\s+\(\s*(?:"[\w .:=+-]*"|'[\w .:=+-]*')\s*\+\s*\$[a-z_]\w*\s*\)$/i.test(stage)) return true;
  if (/[()]/.test(stage) || [`"`, "'"].some(quote => stage.split(quote).length % 2 === 0)) return false;
  return args.every(arg => {
    if (arg.startsWith('-') && !/^-\d+$/.test(arg)) return options.includes(arg.slice(1).toLowerCase());
    if (REVIEW_VARIABLE.test(arg)) return cmdlet === 'write-output';
    const literal = arg.replace(/^['"]|['"]$/g, '');
    return !literal.split(/[\\/]/).includes('..') && (REVIEW_LITERAL.test(literal) || REVIEW_STRING.test(arg));
  });
}

/** 구문 전체가 대입, 고정 테스트 실행 또는 읽기 cmdlet의 조합일 때만 PowerShell로 해석한다. */
export function isSimplePowerShellReview(text: string): boolean {
  if (text.length > 2_048 || /[`<>&{}\[\]%#\r\n]|\$\(|\$\{|\|\|/.test(text)) return false;
  // 확장이 가능한 문자열과 한정되지 않은 호출은 이름 분석의 기존 경계에서 처리한다.
  if (!/(?:^|[;|])\s*(?:\$[a-z_]\w*[ \t]+=|[a-z]+-[a-z]+)/i.test(text)) return false;
  const statements = text.split(';');
  if (statements.length > 4) return false;
  return statements.every(statement => {
    const assignment = /^\s*\$([a-z_]\w*)\s*=\s*(.+)$/i.exec(statement);
    if (assignment && /^(?:env|home|pwd|path|error|executioncontext|ps\w*|profile|ofs|lastexitcode)$/i.test(assignment[1]!)) return false;
    const stages = (assignment?.[2] ?? statement).split('|').map(part => part.trim());
    if (stages.length > 4) return false;
    return stages.every((stage, index) => reviewReadStage(stage)
      || (index === 0 && (assignment ? reviewValue(stage) : isLiteralPowerShellTest(stage))));
  });
}

export function scanNameSplitting(text: string): NameScan {
  // 독립적으로 끝까지 검증한 구문만 PowerShell로 읽는다.
  return isSimplePowerShellReview(text) ? scanNames(text, 0, true) : scanNames(text, 0, false);
}

function scanNames(text: string, depth: number, powershell: boolean): NameScan {
  if (typeof text !== 'string' || text === '' || text.length > MAX_SCAN_CHARS || (!NAME_SCAN_MARKERS.test(text) && !text.includes('<<'))) return NO_NAME_SPLITTING;
  try {
    const state: ScanState = { overflow: false };
    const { main, bodies } = splitHeredocs(text);
    const { tokens, unclosed } = tokenizeNames(main);
    const walked = walkNames(tokens, state, powershell);
    const readings: string[] = [];
    let nameAltered = unclosed || walked.altered || walked.truncated;
    const add = (reading: string): void => {
      if (reading.length > MAX_NAME_READING_CHARS || readings.length >= MAX_NAME_READINGS) { nameAltered = true; return; }
      if (reading !== main && !readings.includes(reading)) readings.push(reading);
    };
    if (walked.replacements.size > 0) add(tokens.map((token, position) => walked.replacements.get(position) ?? token.raw).join(''));
    const dashed = text.replace(DASH_PATTERN, '-'); // PowerShell은 en·em 대시도 매개변수 접두로 읽는다(`–InFile`)
    if (dashed !== text) add(dashed);
    const payloads = readNestedPayloads(main);
    const nestedCount = payloads.length + walked.quotedPayloads.length + walked.substitutions.length + bodies.length;
    if (nestedCount > 0) {
      if (depth >= 3 || payloads.length >= NESTED_PAYLOAD_LIMIT || bodies.length > MAX_NESTED_PARTS) nameAltered = true; // 다 읽지 못한 중첩이 남았다
      else {
        for (const part of walked.quotedPayloads) {
          if (part.asReading) add(part.text);
          const inner = scanNames(part.text, depth + 1, part.powershell);
          if (part.strict && inner.nameAltered) nameAltered = true;
          for (const reading of inner.readings) add(reading);
        }
        for (const body of bodies) {
          if (body.executes) add(body.text);
          const inner = scanNames(body.text, depth + 1, false);
          if (body.executes && inner.nameAltered) nameAltered = true;
          for (const reading of inner.readings) add(reading);
        }
        for (const part of [...walked.substitutions.map((text) => ({ text, powershell: false })), ...payloads]) {
          const inner = scanNames(part.text, depth + 1, part.powershell);
          if (inner.nameAltered) nameAltered = true;
          for (const reading of inner.readings) add(reading);
        }
      }
    }
    if (state.overflow) nameAltered = true;
    return { readings, nameAltered };
  } catch {
    return { readings: [], nameAltered: true };
  }
}

/** 걸린 규칙을 G-05, G-08, G-09 순서로 중복 없이 돌려준다. 걸린 것이 없으면 빈 배열. */
export function classifyToolRisk(input: ToolRiskInput): ProtocolGateId[] {
  const commandText = typeof input.command === 'string' && input.command !== '' && input.literalCommand !== true ? (dataHeredocWithoutBody(input.command) ?? input.command) : input.command;
  const raw = [commandText, input.text].filter((value): value is string => typeof value === 'string' && value !== '');
  const allPaths = input.paths ?? [];
  // 긴 입력은 앞부분만 본다(메인 프로세스에서 도는 정규식의 시간 상한). 다 보지 못했으면 놓친 것이 있을 수 있으므로 고위험으로 표시한다.
  const oversize = raw.some((text) => text.length > MAX_SCAN_CHARS) || allPaths.some((path) => path.length > MAX_PATH_CHARS);
  // TASK-113: 공백·탭 패딩으로 정규식의 간격 상한(`{0,500}`)을 넘기지 못하게 연속 공백을 줄인 사본으로 본다(길이 상한 판정은 원문 기준).
  // 줄 잇기가 있으면 세 가지 읽기(공백 없이 잇기·공백으로 가르기·줄바꿈 유지)를 모두 본다.
  // TASK-122: 실행 명령(`command`)은 이름 쪼개기를 걷어 낸 정규화 사본도 같이 본다(MCP 인자 같은 `text`는 명령이 아니라 대상이 아니다). 이름 자리가 바뀐 명령은 고위험으로 표시한다.
  let nameAltered = false;
  const texts = raw.flatMap((text) => {
    const cut = text.length > MAX_SCAN_CHARS ? text.slice(0, MAX_SCAN_CHARS) : text;
    const readings = hasLineContinuation(cut) ? CONTINUATION_READINGS.map((reading) => collapseBlanks(cut, reading)) : [collapseBlanks(cut)];
    if (text !== commandText) return readings;
    return readings.flatMap((reading) => {
      const scan = scanNameSplitting(reading);
      if (scan.nameAltered) nameAltered = true;
      return [reading, ...scan.readings.map((copy) => collapseBlanks(copy))];
    });
  });
  const paths = allPaths.filter((path) => path.length <= MAX_PATH_CHARS);
  const rules: ProtocolGateId[] = [];
  if (texts.some(hasGitMutation)) rules.push('G-05');
  if (oversize || nameAltered || texts.some((text) => anyMatch(HIGH_RISK_COMMAND, text)) || paths.some((path) => anyMatch(HIGH_RISK_PATH, path))) rules.push('G-08');
  if (texts.some((text) => anyMatch(INSTALL, text))) rules.push('G-09');
  return rules;
}

/** 승인 요청의 게이트 목록. 항상 G-03으로 시작한다(C-07 `ApprovalRequestedEvent.gateRules`). */
export function approvalGateRules(input: ToolRiskInput): ProtocolGateId[] {
  return ['G-03', ...classifyToolRisk(input)];
}
