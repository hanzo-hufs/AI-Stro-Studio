import { TextDecoder } from 'node:util';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { CliId } from '../../../contracts/cli-adapter';
import type { OrgPresetId, ProjectRoleSpec, ProjectSummary } from '../../../contracts/ipc-channels';
import { assertProjectDirectory } from './rules';
import { readPlanFile, stagePlanFile } from './plan-files';

const headers = ['발령 번호', '표준 세션 이름', 'AI', '지휘 직책', '소속 부서', '권장 모델 / 추론'];
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const labels = {
  claude: { name: 'Claude', id: 'claude' },
  codex: { name: 'Codex', id: 'codex' },
  agy: { name: 'Gemini', id: 'gemini' },
  copilot: { name: 'Copilot', id: 'copilot' },
  deepseek: { name: 'DeepSeek', id: 'deepseek' },
  grok: { name: 'Grok', id: 'grok' },
};

function cell(value: string): string {
  return value.replace(/\s+/g, ' ').trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('|', '&#124;').replaceAll('`', '&#96;');
}

function row(cells: readonly string[]): string {
  return `| ${cells.join(' | ')} |`;
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((item) => item.trim());
}

const columnNames = [
  ['발령 번호', 'assignment'], ['표준 세션 이름', 'session'], ['ai', 'cli'], ['지휘 직책', '직책', 'rank', 'role'],
  ['소속 부서', '부서', 'department', 'dept'], ['권장 모델 / 추론', 'model / effort'], ['모델', 'model'], ['추론', 'effort'],
];

function column(label: string): number {
  const normalized = label.toLowerCase().replace(/\s+\(.*\)$/, '');
  return columnNames.findIndex((names) => names.includes(normalized));
}

function withOrganization(content: string, project: ProjectSummary): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  const start = lines.findIndex((line, index) => /^\s*\|/.test(line) &&
    /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(lines[index + 1] ?? '') &&
    [2, 3, 4].every((expected) => tableCells(line).some((label) => column(label) === expected)));
  const fields = start < 0 ? headers : tableCells(lines[start]!);
  const columns = fields.map(column);
  const departmentColumn = columns.indexOf(4);
  let end = start + 2;
  while (start >= 0 && end < lines.length && /^\s*\|/.test(lines[end]!)) end++;
  const oldRows = start < 0 ? [] : lines.slice(start + 2, end).map(tableCells);
  const rows = project.roles.map((role, index) => {
    const label = labels[role.cli];
    const department = cell(role.dept);
    const prior = oldRows.find((item) => item[departmentColumn]?.toLowerCase() === department.toLowerCase());
    const values = [
      `${role.rank === 'Head' ? 'H' : 'B'}-${String(index + 1).padStart(2, '0')}`,
      `[ ${cell(project.name)} : ${label.name} / ${role.rank} ]`, label.id, role.rank, department,
      cell(`${role.model} + ${role.effort}`), cell(role.model), cell(role.effort),
    ];
    return row(columns.map((field, index) => values[field] ?? prior?.[index] ?? ''));
  });
  if (start < 0) {
    const prefix = content.length === 0 ? '' : content.replace(/(?:\r?\n)*$/, '') + eol + eol;
    return prefix + ['## 직책 × 부서 배정', '', row(headers), row(headers.map(() => ':---')), ...rows, ''].join(eol);
  }
  lines.splice(start + 2, end - start - 2, ...rows);
  return lines.join(eol);
}

function unescapeCell(value: string): string {
  return value.replace(/`/g, '').replaceAll('&#96;', '`').replaceAll('&#124;', '|')
    .replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&amp;', '&').trim();
}

function parseCli(raw: string): CliId | null {
  const token = raw.trim().toLowerCase().split(/[\s(]/)[0] ?? '';
  if (token === 'claude') return 'claude';
  if (token === 'codex') return 'codex';
  if (token === 'gemini' || token === 'agy') return 'agy';
  if (token === 'copilot') return 'copilot';
  if (token === 'deepseek') return 'deepseek';
  if (token === 'grok') return 'grok';
  return null;
}

function parseModelAndEffort(combined: string, modelCol: string, effortCol: string): { model: string; effort: string } {
  if (modelCol) return { model: modelCol, effort: effortCol || 'medium' };
  const plus = combined.split(/\s+\+\s+/);
  if (plus.length >= 2) {
    return { model: plus[0]!.trim(), effort: plus[1]!.trim().split(/\s/)[0] || 'medium' };
  }
  const trimmed = combined.trim();
  return { model: trimmed || 'auto', effort: effortCol || 'medium' };
}

/** `_ai_hub/00_plan/ROSTER.md`(또는 `ORG.md`)에서 조직도 프리셋과 4-AI 역할 편성을 읽어낸다. */
export function parseRosterDocument(content: string): { readonly orgPreset: OrgPresetId | null; readonly roles: readonly ProjectRoleSpec[] } {
  const lines = content.split(/\r?\n/);
  let orgPreset: OrgPresetId | null = null;
  for (const line of lines) {
    const presetMatch = /^\s*[-*]\s+\*\*조직도 프리셋:\*\*\s*`?([ABCD])`?/i.exec(line);
    if (presetMatch) {
      orgPreset = presetMatch[1]!.toUpperCase() as OrgPresetId;
      break;
    }
  }
  const start = lines.findIndex((line, index) => /^\s*\|/.test(line) &&
    /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(lines[index + 1] ?? '') &&
    [2, 3, 4].every((expected) => tableCells(line).some((label) => column(label) === expected)));
  if (start < 0) return { orgPreset, roles: [] };
  const columns = tableCells(lines[start]!).map(column);
  const aiIdx = columns.indexOf(2);
  const rankIdx = columns.indexOf(3);
  const deptIdx = columns.indexOf(4);
  const combinedIdx = columns.indexOf(5);
  const modelIdx = columns.indexOf(6);
  const effortIdx = columns.indexOf(7);

  const roles: ProjectRoleSpec[] = [];
  for (let i = start + 2; i < lines.length && /^\s*\|/.test(lines[i]!); i += 1) {
    const cells = tableCells(lines[i]!);
    const cli = parseCli(unescapeCell(cells[aiIdx] ?? ''));
    const rankRaw = unescapeCell(cells[rankIdx] ?? '');
    const rank = /^Head(?:\s|\(|$)/i.test(rankRaw) ? 'Head' : /^Body(?:\s|\(|$)/i.test(rankRaw) ? 'Body' : null;
    const dept = unescapeCell(cells[deptIdx] ?? '');
    if (cli === null || rank === null || dept === '') continue;
    const combined = combinedIdx >= 0 ? unescapeCell(cells[combinedIdx] ?? '') : '';
    const modelCell = modelIdx >= 0 ? unescapeCell(cells[modelIdx] ?? '') : '';
    const effortCell = effortIdx >= 0 ? unescapeCell(cells[effortIdx] ?? '') : '';
    const { model, effort } = parseModelAndEffort(combined, modelCell, effortCell);
    roles.push({ rank, dept, cli, model, effort });
  }
  return { orgPreset, roles };
}

export async function inspectProjectDir(dirPath: string): Promise<{
  readonly hasHub: boolean;
  readonly orgPreset: OrgPresetId | null;
  readonly roles: readonly ProjectRoleSpec[] | null;
}> {
  try {
    await assertProjectDirectory(dirPath);
  } catch {
    return { hasHub: false, orgPreset: null, roles: null };
  }
  const hasHub = await stat(path.join(dirPath, '_ai_hub')).then((st) => st.isDirectory(), () => false);
  if (!hasHub) return { hasHub: false, orgPreset: null, roles: null };
  for (const name of ['ROSTER.md', 'ORG.md'] as const) {
    let file: Awaited<ReturnType<typeof readPlanFile>>;
    try {
      file = await readPlanFile(dirPath, name);
    } catch (error) {
      // 일시 잠금(EBUSY/EPERM/EACCES)만 건너뛴다. 링크·위치 검증 같은 보안 거부는 기존처럼 전파한다.
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') continue;
      throw error;
    }
    if (file === null) continue;
    try {
      const parsed = parseRosterDocument(decoder.decode(file.bytes));
      const headCount = parsed.roles.filter((r) => r.rank === 'Head').length;
      if (parsed.roles.length > 0 && headCount === 1) {
        return { hasHub: true, orgPreset: parsed.orgPreset, roles: parsed.roles };
      }
    } catch {
      continue;
    }
  }
  return { hasHub: true, orgPreset: null, roles: null };
}

export async function stageOrganizationUpdate(project: ProjectSummary) {
  for (const name of ['ORG.md', 'ROSTER.md'] as const) {
    // 경로·링크 안전 검사(readPlanFile) 실패는 기존처럼 호출부로 전파한다.
    const file = await readPlanFile(project.dirPath, name);
    if (file === null) continue;
    let original: string;
    try {
      original = decoder.decode(file.bytes);
    } catch {
      // UTF-8로 읽을 수 없는 조직도 파일은 덮어쓰지 않고 다음 후보로 넘긴다.
      continue;
    }
    const updated = withOrganization(original, project);
    return updated === original ? null : stagePlanFile(project.dirPath, name, file, updated);
  }
  return null;
}
