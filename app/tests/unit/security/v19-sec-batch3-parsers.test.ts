import { link, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { verifyWorkspaceContract } from '../../../src/main/hub-watcher/contract-verifier';
import { proseLines } from '../../../src/main/hub-watcher/markdown';
import { parseTaskResult } from '../../../src/main/hub-watcher/task-parser';
import { workspaceFile } from '../../../src/main/hub-watcher/workspace-path';
import { createDynamicModelCatalog } from '../../../src/main/models/dynamic-catalog';
import { parseDocxBuffer, parseXlsxBuffer } from '../../../src/main/preview/office-parsers';
import { inspectProjectDir } from '../../../src/main/projects/organization';
import { normalizeCustomModelId } from '../../../src/renderer/logic/dynamic-models';

const { statSpy } = vi.hoisted(() => ({ statSpy: vi.fn() }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, stat: (...args: Parameters<typeof fs.stat>) => {
    statSpy(...args);
    return fs.stat(...args);
  } };
});

function storedZip(files: Record<string, string>): Buffer {
  const entries = Object.entries(files);
  const localParts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  let directorySize = 0;
  for (const [filename, xml] of entries) {
    const name = Buffer.from(filename);
    const data = Buffer.from(xml);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
    directorySize += central.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...directory, end]);
}

it('동일한 XLSX 시트 경로의 중복 참조를 거부한다', () => {
  const workbook = '<workbook><sheets><sheet r:id="r1"/><sheet r:id="r2"/></sheets></workbook>';
  const rels = '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="/xl/worksheets/./sheet1.xml"/></Relationships>';
  expect(parseXlsxBuffer(storedZip({
    'xl/workbook.xml': workbook,
    'xl/_rels/workbook.xml.rels': rels,
    'xl/worksheets/sheet1.xml': '<worksheet><row><c><v>1</v></c></row></worksheet>',
  }))).toMatchObject({ ok: false, error: expect.stringContaining('중복') });
});

it('DOCX의 표 100개 중첩을 오류 결과로 처리한다', () => {
  const open = '<w:tbl><w:tr><w:tc>';
  const close = '</w:tc></w:tr></w:tbl>';
  const doc = '<w:document><w:body>' + open.repeat(100) + '<w:p><w:t>본문</w:t></w:p>'
    + close.repeat(100) + '</w:body></w:document>';
  expect(parseDocxBuffer(storedZip({ 'word/document.xml': doc })).ok).toBe(false);
});

it('긴 참조 계약 행을 50ms 이내에 거부한다', () => {
  const input = [
    '# 지시서 TASK-381', '- **작업 ID:** TASK-381', '- **작업 크기:** M',
    '- **의존 등급:** D0', '- **참조 계약:** C-01' + ' '.repeat(2_000) + 'x',
  ].join('\n');
  const start = performance.now();
  const result = parseTaskResult(input, 'codex', 'TASK-381');
  const elapsed = performance.now() - start;
  expect(result).toMatchObject({ rejection: { code: 'contract-refs-format' } });
  expect(elapsed).toBeLessThan(50);
});

it('인라인 백틱 줄 다음의 실제 코드 블록만 가린다', () => {
  const fence = String.fromCharCode(96).repeat(3);
  const inline = fence + 'inline' + fence;
  expect(proseLines([inline, fence, '숨긴 본문', fence, '보이는 본문'].join('\n')))
    .toEqual([inline, '', '', '', '보이는 본문']);
});

it('계약 파일 크기 상한과 작업 공간 하드링크 제한을 검사한다', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'task-381-'));
  try {
    const name = 'contract.md';
    const filename = path.join(root, name);
    await writeFile(filename, '');
    await truncate(filename, 4 * 1024 * 1024 + 1);
    const read = vi.fn(async () => Buffer.alloc(0));
    await expect(verifyWorkspaceContract(root, { path: name, id: 'C-01', version: '1.0', sha256: '' }, undefined, read))
      .rejects.toThrow('size limit');
    expect(read).not.toHaveBeenCalled();
    await link(filename, path.join(root, 'other.md'));
    await expect(workspaceFile(root, name)).rejects.toThrow('regular workspace file');
  } finally {
    await rm(root, { recursive: true });
  }
});

it('UNC는 허브 상태 조회 전에 반환한다', async () => {
  statSpy.mockClear();
  await expect(inspectProjectDir('\\\\attacker\\share')).resolves.toEqual({ hasHub: false, orgPreset: null, roles: null });
  expect(statSpy).not.toHaveBeenCalled();
});

it('동시·연속 모델 조회를 병합하고 쿨다운이 끝나면 다시 조회한다', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'task-381-catalog-'));
  try {
    let time = 0;
    const execAgyModels = vi.fn(async () => ({ ok: true, stdout: 'gemini-helium' }));
    const catalog = createDynamicModelCatalog({ userDataDir: root, execAgyModels, now: () => new Date(time) });
    const first = catalog.refreshAgyModels();
    expect(catalog.refreshAgyModels()).toBe(first);
    await first;
    await catalog.refreshAgyModels();
    expect(execAgyModels).toHaveBeenCalledTimes(1);
    time = 15_000;
    await catalog.refreshAgyModels();
    expect(execAgyModels).toHaveBeenCalledTimes(2);
  } finally {
    await rm(root, { recursive: true });
  }
});

it('플래그 형태의 모델 ID를 거부한다', () => {
  expect(normalizeCustomModelId('-evil')).toBeNull();
  expect(normalizeCustomModelId('Gemini/model:1.0')).toBe('Gemini/model:1.0');
});
