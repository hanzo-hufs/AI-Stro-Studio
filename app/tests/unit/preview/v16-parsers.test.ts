import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import {
  DEFAULT_ZIP_LIMITS,
  decodeXmlEntities,
  parseDocxBuffer,
  parseXlsxBuffer,
  readZipEntries,
} from '../../../src/main/preview/office-parsers';
import {
  detectCodeLanguage,
  parseDelimitedTable,
  parseUnifiedDiff,
  tokenizeCodeLine,
  type CodeLanguage,
} from '../../../src/renderer/preview/parsers';
import { GLB_MAX_TRIANGLES, parseGlbOrGltf } from '../../../src/renderer/preview/glb-parser';
import { renderMermaidToSvg } from '../../../src/renderer/preview/mermaid-svg';

// ───────────────────────── 합성 ZIP 빌더 ─────────────────────────

interface ZipFile {
  readonly name: string;
  readonly data: Buffer | string;
  readonly method?: 0 | 8;
  /** 헤더에 선언할 해제 크기를 실제와 다르게 속인다 */
  readonly declaredUsize?: number;
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}
function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
}

function buildZip(files: readonly ZipFile[], eocdCountOverride?: number): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const raw = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const method = file.method ?? 8;
    const stored = method === 8 ? deflateRawSync(raw) : raw;
    const usize = file.declaredUsize ?? raw.length;
    const name = Buffer.from(file.name, 'utf8');
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(method), u16(0), u16(0), u32(0), u32(stored.length), u32(usize), u16(name.length), u16(0), name, stored]);
    centrals.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(method), u16(0), u16(0), u32(0), u32(stored.length), u32(usize), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
    locals.push(local);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(eocdCountOverride ?? files.length), u16(eocdCountOverride ?? files.length), u32(cd.length), u32(offset), u16(0)]);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

// ───────────────────────── office-parsers: ZIP ─────────────────────────

describe('readZipEntries', () => {
  it('Stored(0)와 Deflate(8) 엔트리를 모두 해제한다', () => {
    const zip = buildZip([
      { name: 'a.txt', data: 'hello', method: 0 },
      { name: 'dir/b.txt', data: 'world'.repeat(100), method: 8 },
      { name: 'dir/', data: '', method: 0 },
    ]);
    const r = readZipEntries(zip);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(new TextDecoder().decode(r.entries.get('a.txt'))).toBe('hello');
    expect(new TextDecoder().decode(r.entries.get('dir/b.txt'))).toBe('world'.repeat(100));
    expect(r.entries.has('dir/')).toBe(false);
  });

  it('경로 탐색(../, 절대경로, 드라이브) 엔트리를 거부한다', () => {
    for (const name of ['../evil.txt', 'a/../../evil.txt', '/etc/passwd', 'C:\\x.txt', '..\\evil.txt']) {
      const r = readZipEntries(buildZip([{ name, data: 'x', method: 0 }]));
      expect(r.ok, name).toBe(false);
    }
  });

  it('엔트리당 10MB 초과(zip-bomb)를 해제 전에 거부한다', () => {
    const bomb = Buffer.alloc(11 * 1024 * 1024); // 0으로 채워져 deflate 시 수 KB
    const r = readZipEntries(buildZip([{ name: 'bomb.xml', data: bomb }]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('상한');
  });

  it('선언 크기를 속여도(작게 선언, 실제는 큼) 크래시 없이 거부한다', () => {
    const big = Buffer.alloc(12 * 1024 * 1024);
    const liar = readZipEntries(buildZip([{ name: 'x.xml', data: big, declaredUsize: 100 }]));
    expect(liar.ok).toBe(false);
    const mismatch = readZipEntries(buildZip([{ name: 'y.xml', data: Buffer.alloc(5000), declaredUsize: 10 }]));
    expect(mismatch.ok).toBe(false);
  });

  it('전체 합계 20MB 초과를 거부한다', () => {
    const chunk = Buffer.alloc(8 * 1024 * 1024);
    const r = readZipEntries(buildZip([
      { name: 'a.bin', data: chunk },
      { name: 'b.bin', data: chunk },
      { name: 'c.bin', data: chunk },
    ]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('전체');
  });

  it('엔트리 수 2,000개 초과를 거부한다', () => {
    const files: ZipFile[] = Array.from({ length: 2001 }, (_, i) => ({ name: `f${i}.txt`, data: 'x', method: 0 as const }));
    expect(readZipEntries(buildZip(files)).ok).toBe(false);
    expect(readZipEntries(buildZip(files.slice(0, 2000))).ok).toBe(true);
  });

  it('손상·잘림·무작위 바이트는 예외 없이 오류 객체로 환원한다', () => {
    const good = buildZip([{ name: 'a.txt', data: 'hello world', method: 8 }]);
    const cases: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array(10),
      good.subarray(0, good.length - 5),
      good.subarray(0, 30),
      new Uint8Array(Array.from({ length: 300 }, (_, i) => (i * 37) & 0xff)),
    ];
    for (const c of cases) expect(() => readZipEntries(c)).not.toThrow();
    for (const c of cases) expect(readZipEntries(c).ok).toBe(false);
    // 로컬 헤더 시그니처 파괴
    const bad = Uint8Array.from(good);
    bad[0] = 0;
    expect(readZipEntries(bad).ok).toBe(false);
    // Deflate 본문 파괴
    const garbled = Uint8Array.from(good);
    for (let i = 30 + 5; i < 30 + 5 + 6; i += 1) garbled[i] = 0xff;
    expect(() => readZipEntries(garbled)).not.toThrow();
  });

  it('기본 한도 상수가 지시서와 같다', () => {
    expect(DEFAULT_ZIP_LIMITS).toMatchObject({ maxEntryBytes: 10 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024, maxEntries: 2000 });
  });
});

describe('decodeXmlEntities', () => {
  it('표준·숫자 엔티티를 정확히, 이중 디코딩 없이 해석한다', () => {
    expect(decodeXmlEntities('a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;')).toBe('a & b <c> "d" \'e\'');
    expect(decodeXmlEntities('&#65;&#x42;&#x1F600;')).toBe('AB😀');
    expect(decodeXmlEntities('&amp;lt;')).toBe('&lt;');
    expect(decodeXmlEntities('&#0;&#xD800;&#99999999;')).toBe('\uFFFD\uFFFD\uFFFD');
    expect(decodeXmlEntities('&unknown;')).toBe('&unknown;');
  });
});

// ───────────────────────── XLSX ─────────────────────────

const WB_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function workbookFiles(sheets: readonly { name: string; xml: string }[], shared?: string[]): ZipFile[] {
  const files: ZipFile[] = [
    { name: 'xl/workbook.xml', data: `<?xml version="1.0"?><workbook ${WB_NS}><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<Relationships>${sheets.map((_s, i) => `<Relationship Id="rId${i + 1}" Type="x" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>` },
  ];
  sheets.forEach((s, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: s.xml }));
  if (shared) files.push({ name: 'xl/sharedStrings.xml', data: `<sst>${shared.map((t) => `<si><t>${t}</t></si>`).join('')}</sst>` });
  return files;
}

describe('parseXlsxBuffer', () => {
  it('다중 시트 + sharedStrings + inlineStr + 불리언 + 엔티티 + 희소 셀을 읽는다', () => {
    const s1 = '<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1"><v>42</v></c></row>'
      + '<row r="3"><c r="A3" t="inlineStr"><is><t>inline &amp; more</t></is></c><c r="B3" t="b"><v>1</v></c><c r="C3" t="e"><v>#DIV/0!</v></c></row>'
      + '</sheetData></worksheet>';
    const s2 = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>2</v></c></row></sheetData></worksheet>';
    const zip = buildZip(workbookFiles([{ name: 'Data &amp; Q1', xml: s1 }, { name: 'Second', xml: s2 }], ['Name', 'R&amp;D &lt;team&gt;', '&#65;&#x42;']));
    const r = parseXlsxBuffer(zip);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.totalSheets).toBe(2);
    expect(r.sheets.map((s) => s.name)).toEqual(['Data & Q1', 'Second']);
    expect(r.sheets[0]!.rows[0]).toEqual(['Name', 'R&D <team>', '', '42']);
    expect(r.sheets[0]!.rows[1]).toEqual([]);
    expect(r.sheets[0]!.rows[2]).toEqual(['inline & more', 'TRUE', '#DIV/0!']);
    expect(r.sheets[1]!.rows[0]).toEqual(['AB']);
    expect(r.sheets[0]!.truncated).toBe(false);
  });

  it('행 5,000 / 열 200 / 시트 50 상한을 truncated로 표시한다', () => {
    const rows = Array.from({ length: 5001 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join('');
    const wide = `<row r="1">${Array.from({ length: 201 }, (_, c) => {
      let n = c;
      let col = '';
      do {
        col = String.fromCharCode(65 + (n % 26)) + col;
        n = Math.floor(n / 26) - 1;
      } while (n >= 0);
      return `<c r="${col}1"><v>${c}</v></c>`;
    }).join('')}</row>`;
    const many = Array.from({ length: 51 }, (_, i) => ({ name: `S${i}`, xml: i === 0 ? `<worksheet><sheetData>${rows}</sheetData></worksheet>` : i === 1 ? `<worksheet><sheetData>${wide}</sheetData></worksheet>` : '<worksheet><sheetData/></worksheet>' }));
    const r = parseXlsxBuffer(buildZip(workbookFiles(many)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.totalSheets).toBe(51);
    expect(r.sheets).toHaveLength(50);
    expect(r.sheets[0]!.rows).toHaveLength(5000);
    expect(r.sheets[0]!.truncated).toBe(true);
    expect(r.sheets[1]!.rows[0]).toHaveLength(200);
    expect(r.sheets[1]!.truncated).toBe(true);
    expect(r.sheets[2]!.truncated).toBe(false);
  });

  it('zip-bomb·비-xlsx·손상 입력은 오류 객체를 돌려준다', () => {
    const bomb = parseXlsxBuffer(buildZip([{ name: 'xl/workbook.xml', data: Buffer.alloc(11 * 1024 * 1024) }]));
    expect(bomb.ok).toBe(false);
    expect(parseXlsxBuffer(buildZip([{ name: 'hello.txt', data: 'x' }])).ok).toBe(false);
    expect(parseXlsxBuffer(new Uint8Array([1, 2, 3])).ok).toBe(false);
    const empty = parseXlsxBuffer(buildZip([{ name: 'xl/workbook.xml', data: '<workbook><sheets/></workbook>' }]));
    expect(empty.ok).toBe(false);
  });

  it('수식 입력 셀의 위험 문자열은 평문 그대로(해석 없이) 남는다', () => {
    const xml = '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&lt;script&gt;alert(1)&lt;/script&gt;</t></is></c></row></sheetData></worksheet>';
    const r = parseXlsxBuffer(buildZip(workbookFiles([{ name: 'S', xml }])));
    expect(r.ok && r.sheets[0]!.rows[0]![0]).toBe('<script>alert(1)</script>');
  });
});

// ───────────────────────── DOCX ─────────────────────────

describe('parseDocxBuffer', () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const p = (text: string, style?: string, list = false): string =>
    `<w:p>${style || list ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${list ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : ''}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

  it('제목·문단·목록·표를 문서 순서대로 추출한다', () => {
    const body = [
      p('문서 제목', 'Title'),
      p('1장 개요', 'Heading1'),
      p('소제목', 'Heading3'),
      p('일반 문단 &amp; 엔티티'),
      p('목록 항목', undefined, true),
      '<w:p/>',
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p><w:p><w:r><w:t>줄2</w:t></w:r></w:p></w:tc></w:tr>'
        + '<w:tr><w:tc><w:p><w:r><w:t>A2</w:t><w:tab/><w:t>탭</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>',
      p('끝'),
    ].join('');
    const zip = buildZip([{ name: 'word/document.xml', data: `<w:document ${W}><w:body>${body}</w:body></w:document>` }]);
    const r = parseDocxBuffer(zip);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.truncated).toBe(false);
    expect(r.blocks).toEqual([
      { kind: 'heading', level: 1, text: '문서 제목' },
      { kind: 'heading', level: 1, text: '1장 개요' },
      { kind: 'heading', level: 3, text: '소제목' },
      { kind: 'paragraph', text: '일반 문단 & 엔티티' },
      { kind: 'paragraph', text: '• 목록 항목' },
      { kind: 'table', rows: [['A1', 'B1\n줄2'], ['A2\t탭', '']] },
      { kind: 'paragraph', text: '끝' },
    ]);
  });

  it('중첩 표는 바깥 셀 텍스트로 평탄화하고 w:tab 같은 태그를 w:t로 오인하지 않는다', () => {
    const inner = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>안쪽</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const body = `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>바깥</w:t></w:r></w:p>${inner}</w:tc></w:tr></w:tbl>`;
    const r = parseDocxBuffer(buildZip([{ name: 'word/document.xml', data: `<w:document ${W}><w:body>${body}</w:body></w:document>` }]));
    expect(r.ok && r.blocks).toEqual([{ kind: 'table', rows: [['바깥\n안쪽']] }]);
  });

  it('손상·비-docx 입력은 오류 객체', () => {
    expect(parseDocxBuffer(new Uint8Array(40)).ok).toBe(false);
    expect(parseDocxBuffer(buildZip([{ name: 'other.xml', data: '<a/>' }])).ok).toBe(false);
    expect(parseDocxBuffer(buildZip([{ name: 'word/document.xml', data: Buffer.alloc(11 * 1024 * 1024) }])).ok).toBe(false);
  });
});

// ───────────────────────── CSV / TSV ─────────────────────────

describe('parseDelimitedTable', () => {
  it('RFC 4180: 따옴표 안 쉼표·줄바꿈·"" 이스케이프·CRLF', () => {
    const t = parseDelimitedTable('a,b,c\r\n"x,1","line1\nline2","he said ""hi"""\r\n,,\r\n', '.csv');
    expect(t.delimiter).toBe(',');
    expect(t.rows).toEqual([['a', 'b', 'c'], ['x,1', 'line1\nline2', 'he said "hi"'], ['', '', '']]);
    expect(t.truncated).toBe(false);
  });

  it('.tsv 또는 탭 우세 시 탭으로 자동 감지하고, BOM/빈 줄/닫히지 않은 따옴표를 견딘다', () => {
    expect(parseDelimitedTable('a\tb\n1\t2', '.tsv').rows).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseDelimitedTable('a\tb\tc,d\n1\t2\t3', '.csv').delimiter).toBe('\t');
    expect(parseDelimitedTable('a,b\tc\n1,2', '.csv').delimiter).toBe(',');
    expect(parseDelimitedTable('\uFEFFa,b\n\n\n1,2', 'csv').rows).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseDelimitedTable('a,"unterminated,b\nc', 'csv').rows).toEqual([['a', 'unterminated,b\nc']]);
    expect(parseDelimitedTable('', 'csv').rows).toEqual([]);
    expect(parseDelimitedTable('"",x', 'csv').rows).toEqual([['', 'x']]);
  });

  it('5,000행 · 200열 상한을 truncated로 표시한다', () => {
    const rows = Array.from({ length: 5100 }, (_, i) => `${i},v`).join('\n');
    const t = parseDelimitedTable(rows, 'csv');
    expect(t.rows).toHaveLength(5000);
    expect(t.truncated).toBe(true);
    const wide = parseDelimitedTable(Array.from({ length: 250 }, (_, i) => i).join(','), 'csv');
    expect(wide.rows[0]).toHaveLength(200);
    expect(wide.truncated).toBe(true);
  });
});

// ───────────────────────── Unified Diff ─────────────────────────

describe('parseUnifiedDiff', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 111..222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,4 +1,5 @@ function x()',
    ' keep1',
    '-old line',
    '--- looks like header but is deletion',
    '+new line',
    '+added',
    ' keep2',
    '\\ No newline at end of file',
    'diff --git a/b.txt b/b.txt',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/b.txt',
    '@@ -0,0 +1 @@',
    '+only',
  ].join('\n');

  it('헤더·헌크·줄번호·종류를 구조화한다', () => {
    const d = parseUnifiedDiff(diff);
    expect(d.files).toEqual(['src/a.ts', 'b.txt']);
    expect(d.additions).toBe(3);
    expect(d.deletions).toBe(2);
    const kinds = d.lines.map((l) => l.kind);
    expect(kinds.slice(0, 5)).toEqual(['meta', 'meta', 'meta', 'meta', 'hunk']);
    const keep1 = d.lines[5]!;
    expect(keep1).toMatchObject({ kind: 'ctx', text: 'keep1', oldLine: 1, newLine: 1 });
    expect(d.lines[6]).toMatchObject({ kind: 'del', text: 'old line', oldLine: 2, newLine: null });
    // 헌크 본문 안의 "--- ..."는 삭제 줄
    expect(d.lines[7]).toMatchObject({ kind: 'del', text: '-- looks like header but is deletion', oldLine: 3 });
    expect(d.lines[8]).toMatchObject({ kind: 'add', text: 'new line', oldLine: null, newLine: 2 });
    expect(d.lines[9]).toMatchObject({ kind: 'add', newLine: 3 });
    expect(d.lines[10]).toMatchObject({ kind: 'ctx', text: 'keep2', oldLine: 4, newLine: 4 });
    expect(d.lines[11]).toMatchObject({ kind: 'meta', text: '\\ No newline at end of file' });
    const last = d.lines[d.lines.length - 1]!;
    expect(last).toMatchObject({ kind: 'add', text: 'only', newLine: 1 });
    expect(d.truncated).toBe(false);
  });

  it('빈 입력·쓰레기 입력에서 크래시하지 않는다', () => {
    expect(parseUnifiedDiff('').lines).toEqual([]);
    expect(parseUnifiedDiff('not a diff\nat all').lines.every((l) => l.kind === 'meta')).toBe(true);
    expect(() => parseUnifiedDiff('@@ -99999999999999999999,1 +1 @@\n+x')).not.toThrow();
  });
});

// ───────────────────────── 코드 토크나이저 ─────────────────────────

describe('tokenizeCodeLine / detectCodeLanguage', () => {
  it('확장자로 언어를 판별한다', () => {
    const table: [string, CodeLanguage][] = [
      ['a/b/c.ts', 'ts'], ['x.TSX', 'ts'], ['x.js', 'js'], ['x.json', 'json'], ['x.yml', 'yaml'], ['x.py', 'python'],
      ['x.css', 'css'], ['x.html', 'html'], ['x.sql', 'sql'], ['x.ps1', 'powershell'], ['x.sh', 'bash'], ['x.rs', 'rust'],
      ['x.go', 'go'], ['x.svg', 'xml'], ['README', 'plain'], ['x.unknown', 'plain'], ['C:\\dir.v2\\file', 'plain'],
    ];
    for (const [p, l] of table) expect(detectCodeLanguage(p), p).toBe(l);
  });

  it('TS: 키워드·문자열·숫자·주석·연산자를 구분한다', () => {
    const t = tokenizeCodeLine('const x = "a\\"b" + 42; // note', 'ts');
    expect(t).toEqual([
      { kind: 'kw', text: 'const' },
      { kind: 'plain', text: ' x ' },
      { kind: 'op', text: '=' },
      { kind: 'plain', text: ' ' },
      { kind: 'str', text: '"a\\"b"' },
      { kind: 'plain', text: ' ' },
      { kind: 'op', text: '+' },
      { kind: 'plain', text: ' ' },
      { kind: 'num', text: '42' },
      { kind: 'op', text: ';' },
      { kind: 'plain', text: ' ' },
      { kind: 'comment', text: '// note' },
    ]);
  });

  it('JSON/YAML 키, SQL 대소문자 무관 키워드, bash/python # 주석', () => {
    expect(tokenizeCodeLine('  "name": "v", "n": 1.5e3', 'json').filter((x) => x.kind === 'key').map((x) => x.text)).toEqual(['"name"', '"n"']);
    expect(tokenizeCodeLine('  build-step: true # c', 'yaml').map((x) => x.kind)).toEqual(['plain', 'key', 'op', 'plain', 'kw', 'plain', 'comment']);
    expect(tokenizeCodeLine('SELECT a FROM t -- x', 'sql').filter((x) => x.kind === 'kw').map((x) => x.text)).toEqual(['SELECT', 'FROM']);
    expect(tokenizeCodeLine('echo $HOME # c', 'bash').at(-1)).toEqual({ kind: 'comment', text: '# c' });
    expect(tokenizeCodeLine('echo a#b', 'bash').some((x) => x.kind === 'comment')).toBe(false);
    expect(tokenizeCodeLine('color: #fff; a:hover {', 'css').filter((x) => x.kind === 'key').map((x) => x.text)).toEqual(['color']);
  });

  it('HTML/XML 태그·속성·값·주석을 토큰화하되 마크업은 만들지 않는다', () => {
    const t = tokenizeCodeLine('<a href="x" data-id=\'1\'>hi</a><!-- c -->', 'html');
    expect(t.find((x) => x.kind === 'kw')?.text).toBe('a');
    expect(t.filter((x) => x.kind === 'key').map((x) => x.text)).toEqual(['href', 'data-id']);
    expect(t.filter((x) => x.kind === 'str').map((x) => x.text)).toEqual(['"x"', '\'1\'']);
    expect(t.at(-1)).toEqual({ kind: 'comment', text: '<!-- c -->' });
  });

  it('모든 언어에서 토큰을 이어 붙이면 원문과 같다(무손실·XSS 문자도 그대로 텍스트)', () => {
    const langs: CodeLanguage[] = ['ts', 'js', 'json', 'yaml', 'python', 'css', 'html', 'sql', 'powershell', 'bash', 'rust', 'go', 'xml', 'plain'];
    const samples = [
      '', '   ', '<script>alert("x")</script>', '"unterminated', '/* open', '\'\'\'', 'a\\', '`tpl ${x}`', 'é한글🙂 = 0x1F + 1_000', '<!-- c', '<a b="', '#!/bin/sh', '<div onclick="x()">',
      'x'.repeat(25_000),
    ];
    for (const l of langs) for (const s of samples) {
      const joined = tokenizeCodeLine(s, l).map((t) => t.text).join('');
      expect(joined === s, `${l}: ${s.slice(0, 20)}`).toBe(true);
    }
    // 토큰은 순수 문자열 데이터 — HTML 조립 필드가 없다
    const sample = tokenizeCodeLine('<b>x</b>', 'html')[0]!;
    expect(Object.keys(sample).sort()).toEqual(['kind', 'text']);
  });
});

// ───────────────────────── GLB / glTF ─────────────────────────

interface GlbSpec {
  readonly json: Record<string, unknown>;
  readonly bin: Buffer;
}

function buildGlb(spec: GlbSpec, opts: { declaredTotal?: number } = {}): Uint8Array {
  const jsonBytes = Buffer.from(JSON.stringify(spec.json), 'utf8');
  const jsonPad = Buffer.concat([jsonBytes, Buffer.alloc((4 - (jsonBytes.length % 4)) % 4, 0x20)]);
  const binPad = Buffer.concat([spec.bin, Buffer.alloc((4 - (spec.bin.length % 4)) % 4)]);
  const chunks = [u32(jsonPad.length), u32(0x4e4f534a), jsonPad, u32(binPad.length), u32(0x004e4942), binPad];
  const body = Buffer.concat(chunks);
  const total = 12 + body.length;
  return new Uint8Array(Buffer.concat([u32(0x46546c67), u32(2), u32(opts.declaredTotal ?? total), body]));
}

function f32(values: readonly number[]): Buffer {
  const b = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => b.writeFloatLE(v, i * 4));
  return b;
}
function u16s(values: readonly number[]): Buffer {
  const b = Buffer.alloc(values.length * 2);
  values.forEach((v, i) => b.writeUInt16LE(v, i * 2));
  return b;
}

/** 위치(+선택 인덱스/법선) 메시 하나를 가진 GLB 사양 */
function meshSpec(positions: number[], indices?: number[], extra: { normals?: number[]; node?: Record<string, unknown>; bufferViewOverride?: Record<string, unknown>; byteLengthOverride?: number } = {}): GlbSpec {
  const pos = f32(positions);
  const nor = extra.normals ? f32(extra.normals) : Buffer.alloc(0);
  const idx = indices ? u16s(indices) : Buffer.alloc(0);
  const idxPad = Buffer.alloc((4 - (idx.length % 4)) % 4);
  const bin = Buffer.concat([pos, nor, idx, idxPad]);
  const bufferViews: Record<string, unknown>[] = [{ buffer: 0, byteOffset: 0, byteLength: pos.length, ...extra.bufferViewOverride }];
  const accessors: Record<string, unknown>[] = [{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3' }];
  const attributes: Record<string, number> = { POSITION: 0 };
  if (extra.normals) {
    bufferViews.push({ buffer: 0, byteOffset: pos.length, byteLength: nor.length });
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: extra.normals.length / 3, type: 'VEC3' });
    attributes['NORMAL'] = accessors.length - 1;
  }
  const primitive: Record<string, unknown> = { attributes };
  if (indices) {
    bufferViews.push({ buffer: 0, byteOffset: pos.length + nor.length, byteLength: idx.length });
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5123, count: indices.length, type: 'SCALAR' });
    primitive['indices'] = accessors.length - 1;
  }
  return {
    bin,
    json: {
      asset: { version: '2.0', generator: 'test-gen' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, ...extra.node }],
      meshes: [{ primitives: [primitive] }],
      materials: [{}],
      buffers: [{ byteLength: extra.byteLengthOverride ?? bin.length }],
      bufferViews,
      accessors,
    },
  };
}

const TRI = [0, 0, 0, 1, 0, 0, 0, 1, 0];
const CUBE_V = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
const CUBE_I = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 6, 2, 3, 7, 6, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];

describe('parseGlbOrGltf', () => {
  it('정삼각형(인덱스 없음) GLB를 읽고 평면 법선을 계산한다', () => {
    const r = parseGlbOrGltf(buildGlb(meshSpec(TRI)), 'glb');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.mesh.triangleCount).toBe(1);
    expect(Array.from(r.mesh.positions)).toEqual(TRI);
    expect(Array.from(r.mesh.normals)).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    expect(r.mesh.bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 0] });
    expect(r.meta).toMatchObject({ version: 2, generator: 'test-gen', meshes: 1, nodes: 1, materials: 1 });
    expect(r.mesh.truncated).toBe(false);
  });

  it('큐브(UNSIGNED_SHORT 인덱스 12삼각형)와 NORMAL 속성 사용', () => {
    const cube = parseGlbOrGltf(buildGlb(meshSpec(CUBE_V, CUBE_I)), '.glb');
    expect(cube.ok && cube.mesh.triangleCount).toBe(12);
    expect(cube.ok && cube.mesh.positions.length).toBe(12 * 9);
    expect(cube.ok && cube.mesh.bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 1] });
    const withN = parseGlbOrGltf(buildGlb(meshSpec(TRI, undefined, { normals: [0, 0, -1, 0, 0, -1, 0, 0, -1] })), 'glb');
    expect(withN.ok && Array.from(withN.mesh.normals.subarray(0, 3))).toEqual([0, 0, -1]);
  });

  it('노드 변환(translation/scale)을 정점과 경계에 반영한다', () => {
    const r = parseGlbOrGltf(buildGlb(meshSpec(TRI, undefined, { node: { translation: [10, 0, 0], scale: [2, 2, 2] } })), 'glb');
    expect(r.ok && r.mesh.bounds).toEqual({ min: [10, 0, 0], max: [12, 2, 0] });
  });

  it('.gltf 내장 base64 버퍼를 읽는다', () => {
    const spec = meshSpec(TRI);
    (spec.json['buffers'] as Record<string, unknown>[])[0]!['uri'] = `data:application/octet-stream;base64,${spec.bin.toString('base64')}`;
    const r = parseGlbOrGltf(new TextEncoder().encode(JSON.stringify(spec.json)), 'gltf');
    expect(r.ok && r.mesh.triangleCount).toBe(1);
  });

  it('외부 .bin만 참조하는 .gltf는 안내 메시지와 메타를 돌려준다(크래시 없음)', () => {
    const spec = meshSpec(TRI);
    (spec.json['buffers'] as Record<string, unknown>[])[0]!['uri'] = 'scene.bin';
    const r = parseGlbOrGltf(new TextEncoder().encode(JSON.stringify(spec.json)), 'gltf');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toBe('external-buffer');
    expect(r.error).toContain('.bin');
    expect(r.meta).toMatchObject({ meshes: 1, nodes: 1 });
  });

  it('잘못된 오프셋·길이·인덱스·형식을 거부한다', () => {
    const cases: [string, Uint8Array][] = [
      ['bufferView가 버퍼 초과', buildGlb(meshSpec(TRI, undefined, { bufferViewOverride: { byteLength: 9999 } }))],
      ['bufferView 오프셋 초과', buildGlb(meshSpec(TRI, undefined, { bufferViewOverride: { byteOffset: 5000 } }))],
      ['buffer 선언이 실제보다 큼', buildGlb(meshSpec(TRI, undefined, { byteLengthOverride: 9999 }))],
      ['인덱스가 정점 수 초과', buildGlb(meshSpec(TRI, [0, 1, 7]))],
      ['GLB 선언 길이 초과', buildGlb(meshSpec(TRI), { declaredTotal: 999_999 })],
      ['너무 짧은 GLB', new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0])],
      ['쓰레기', new Uint8Array(Array.from({ length: 64 }, (_, i) => (i * 13) & 0xff))],
    ];
    for (const [label, bytes] of cases) {
      const r = parseGlbOrGltf(bytes, 'glb');
      expect(r.ok, label).toBe(false);
    }
    // 음수 오프셋/카운트
    const neg = meshSpec(TRI);
    (neg.json['accessors'] as Record<string, unknown>[])[0]!['byteOffset'] = -4;
    expect(parseGlbOrGltf(buildGlb(neg), 'glb').ok).toBe(false);
    const cnt = meshSpec(TRI);
    (cnt.json['accessors'] as Record<string, unknown>[])[0]!['count'] = 2 ** 31;
    expect(parseGlbOrGltf(buildGlb(cnt), 'glb').ok).toBe(false);
    // glTF 1.0·잘못된 JSON
    const v1 = meshSpec(TRI);
    (v1.json['asset'] as Record<string, unknown>)['version'] = '1.0';
    expect(parseGlbOrGltf(buildGlb(v1), 'glb')).toMatchObject({ ok: false, reason: 'unsupported' });
    expect(parseGlbOrGltf(new TextEncoder().encode('{nope'), 'gltf').ok).toBe(false);
    expect(parseGlbOrGltf(new TextEncoder().encode('[1,2]'), 'gltf').ok).toBe(false);
  });

  it('삼각형이 없거나 미지원 모드면 empty로 안내한다', () => {
    const lines = meshSpec(TRI);
    ((lines.json['meshes'] as Record<string, unknown>[])[0]!['primitives'] as Record<string, unknown>[])[0]!['mode'] = 1;
    expect(parseGlbOrGltf(buildGlb(lines), 'glb')).toMatchObject({ ok: false, reason: 'empty' });
  });

  it('삼각형 500,000 상한을 truncated로 처리한다', () => {
    const count = GLB_MAX_TRIANGLES + 1;
    const idx = new Array<number>(count * 3);
    for (let i = 0; i < idx.length; i += 1) idx[i] = i % 3;
    const r = parseGlbOrGltf(buildGlb(meshSpec(TRI, idx)), 'glb');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.mesh.triangleCount).toBe(GLB_MAX_TRIANGLES);
    expect(r.mesh.truncated).toBe(true);
  });
});

// ───────────────────────── Mermaid ─────────────────────────

const HEX = /#[0-9a-fA-F]{3,8}\b/;

function expectSafe(svg: string): void {
  expect(svg).not.toMatch(/<script/i);
  expect(svg).not.toMatch(/\son[a-z]+\s*=/i);
  expect(svg).not.toMatch(/javascript\s*:/i);
  expect(svg).not.toMatch(HEX);
  expect(svg).not.toMatch(/<foreignObject|<iframe|<image|<a\s|href=/i);
}

describe('renderMermaidToSvg', () => {
  it('flowchart: 노드 모양·라벨·여러 화살표 문법·체인·& 그룹', () => {
    const src = [
      '%% comment',
      'flowchart LR',
      '  A[시작] --> B{조건?}',
      '  B -->|예| C(처리)',
      '  B -- 아니오 --> D([종료])',
      '  C ==> E((끝)) --> F{{육각}}',
      '  A & C -.-> G[(DB)]',
      '  D --x H',
      '  subgraph sg',
      '  end',
      '  classDef x fill:#f00',
    ].join('\n');
    const r = renderMermaidToSvg(src);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe('flowchart');
    expect(r.nodeCount).toBe(8); // A B C D E F G H
    expect(r.edgeCount).toBe(8);
    expect(r.svg.startsWith('<svg')).toBe(true);
    for (const t of ['시작', '조건?', '예', '아니오', 'DB']) expect(r.svg).toContain(t);
    expect(r.svg).toContain('<polygon'); // 마름모/육각
    expect(r.svg).toContain('var(--');
    expectSafe(r.svg);
    expect(r.width).toBeGreaterThan(100);
    expect(r.height).toBeGreaterThan(100);
  });

  it('flowchart: 방향 TD/BT/RL, 순환·자기 연결·다중 연결도 멈추지 않는다', () => {
    const cyc = 'graph TD\nA-->B\nB-->C\nC-->A\nA-->A\nA-->B\nB-->A';
    for (const d of ['TD', 'TB', 'BT', 'LR', 'RL']) {
      const r = renderMermaidToSvg(cyc.replace('TD', d));
      expect(r.ok, d).toBe(true);
    }
    const td = renderMermaidToSvg('graph TD\nA-->B');
    const lr = renderMermaidToSvg('graph LR\nA-->B');
    expect(td.ok && lr.ok && td.height > lr.height && lr.width > td.width).toBe(true);
  });

  it('XSS: 라벨의 <script>·이벤트 핸들러·javascript: URL이 SVG에 살아남지 않는다', () => {
    const src = [
      'graph TD',
      'A["<script>alert(1)</script>"] --> B[<img src=x onerror=alert(1)>]',
      'B -->|"javascript:alert(1)"| C["\'"><svg onload=alert(1)>"]',
      'C --> D["onclick=steal()"]',
    ].join('\n');
    const r = renderMermaidToSvg(src);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.svg).toContain('&lt;script&gt;');
    expectSafe(r.svg);
    expect(r.svg).not.toMatch(/onerror\s*=/i);
    expect(r.svg).not.toMatch(/onload\s*=/i);
    expect(r.svg).not.toMatch(/onclick\s*=/i);
    // 노드 ID 자리에 공격 문자열이 와도 마크업에 쓰이지 않는다
    const evil = renderMermaidToSvg('graph TD\n"><script>x</script> --> B');
    if (evil.ok) expectSafe(evil.svg);
  });

  it('sequenceDiagram: 참여자·별칭·메시지 종류·노트·블록·자기 호출', () => {
    const src = [
      'sequenceDiagram',
      'participant U as 사용자',
      'actor S as 서버',
      'U->>S: 요청',
      'S-->>U: 응답',
      'U-xS: 취소',
      'S-)U: 비동기',
      'S->>S: 자기 호출',
      'Note over U,S: 노트 <b>',
      'loop 반복',
      'U->>DB: 조회',
      'alt 성공',
      'DB->>U: 결과',
      'else 실패',
      'DB-->>U: 오류',
      'end',
      'end',
      'autonumber',
    ].join('\n');
    const r = renderMermaidToSvg(src);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe('sequence');
    expect(r.nodeCount).toBe(3); // U S DB
    expect(r.edgeCount).toBe(8);
    for (const t of ['사용자', '서버', '요청', '응답', '자기 호출', 'loop', 'alt']) expect(r.svg).toContain(t);
    expect(r.svg).toContain('&lt;b&gt;');
    expectSafe(r.svg);
  });

  it('stateDiagram-v2: [*] 시작/종료, 라벨, 복합 상태, 설명', () => {
    const src = [
      'stateDiagram-v2',
      '  direction LR',
      '  [*] --> Idle',
      '  Idle --> Running : start',
      '  Running --> Idle : stop',
      '  state Running {',
      '    [*] --> Inner',
      '  }',
      '  state "긴 설명" as Long',
      '  Running --> Long',
      '  Long --> [*]',
      '  Idle : 대기 중',
      '  note right of Idle : 노트',
    ].join('\n');
    const r = renderMermaidToSvg(src);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe('state');
    expect(r.svg).toContain('start');
    expect(r.svg).toContain('긴 설명');
    expect(r.svg).toContain('대기 중');
    expectSafe(r.svg);
    expect(renderMermaidToSvg('stateDiagram\nA --> B').ok).toBe(true);
  });

  it('erDiagram: 엔터티·속성·키·관계 카디널리티', () => {
    const src = [
      'erDiagram',
      '  CUSTOMER ||--o{ ORDER : places',
      '  ORDER ||--|{ LINE_ITEM : contains',
      '  CUSTOMER }o..o| REGION : "lives in"',
      '  CUSTOMER {',
      '    string name PK',
      '    string email UK "unique"',
      '    int age',
      '  }',
      '  ORDER {',
      '    int id PK, FK',
      '  }',
    ].join('\n');
    const r = renderMermaidToSvg(src);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe('er');
    expect(r.nodeCount).toBe(4);
    expect(r.edgeCount).toBe(3);
    for (const t of ['CUSTOMER', 'LINE_ITEM', 'places', 'lives in', 'name', 'PK', '0..*', '1..*', '0..1']) expect(r.svg).toContain(t);
    expectSafe(r.svg);
  });

  it('미지원 유형·빈 입력은 supported:false로 폴백 신호를 준다', () => {
    for (const src of ['gantt\n  title x\n  section a', 'mindmap\n  root', 'pie\n "a": 1', 'journey\n title x', '', '   \n  ', '%% only comment']) {
      const r = renderMermaidToSvg(src);
      expect(r.ok, src).toBe(false);
      if (!r.ok) {
        expect(r.supported, src).toBe(false);
        expect(r.reason.length).toBeGreaterThan(0);
      }
    }
    const weird = renderMermaidToSvg('<script>alert(1)</script>');
    expect(weird.ok).toBe(false);
    if (!weird.ok) expect(weird.reason).not.toMatch(/[<>]/);
  });

  it('지원 유형이지만 내용이 없거나 상한을 넘으면 supported:true 오류', () => {
    expect(renderMermaidToSvg('flowchart TD')).toMatchObject({ ok: false, supported: true });
    expect(renderMermaidToSvg('sequenceDiagram')).toMatchObject({ ok: false, supported: true });
    expect(renderMermaidToSvg('erDiagram')).toMatchObject({ ok: false, supported: true });
    const many = `graph TD\n${Array.from({ length: 250 }, (_, i) => `N${i}-->N${i + 1}`).join('\n')}`;
    expect(renderMermaidToSvg(many)).toMatchObject({ ok: false, supported: true });
    expect(renderMermaidToSvg(`graph TD\n${'A-->B\n'.repeat(30_000)}`)).toMatchObject({ ok: false });
  });

  it('프론트매터·지시문·세미콜론·CRLF를 견딘다', () => {
    const src = '---\ntitle: T\n---\r\n%%{init: {"theme":"dark"}}%%\r\ngraph TD;\r\nA-->B;\r\nB-->C;';
    const r = renderMermaidToSvg(src);
    expect(r.ok && r.nodeCount).toBe(3);
  });
});
