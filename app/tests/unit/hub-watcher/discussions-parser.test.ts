/**
 * TASK-260 REQ-2: 작업 트리 `논의·안건` 파서 (app/src/main/hub-watcher/discussions-parser.ts).
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProjectDiscussions } from '../../../src/main/hub-watcher/discussions-parser';

const LOG = [
  '# 로그',
  '| ID | 결정 항목 | 확정 내용 | 이유 |',
  '| :--- | :--- | :--- | :--- |',
  '| `DEC-300` | **`1.3.5` 안정화 (`TASK-210`)** | 본문 `Q-250:1` 반영 | 이유 A |',
  '| `DEC-301` | **버전 표기 없는 후속 결정** | 본문 | 이유 B |',
  '| `DEC-410` | **`1.4.0` 슬롯 통합 (`C-02 3.0.0`)** | `TASK-253` 구현 | 이유 C |',
  '| `DEC-428` | **`1.5.0` 착수 전 논의 안건 예약 — 설정창 목차** | 설정창을 재구성한다 | 이유 D |',
  '| `DEC-440` | **`1.5.0` 착수 전 시각 초안 선행 예약 — Set-UP UI** | 초안 컨펌 후 구현 | 이유 E |',
  '| `DEC-442` | **`1.4.0` 재시작 후 논의 안건 예약 — 자동 업데이트** | GitHub Releases | 이유 F |',
  '| `DEC-500` | **1.5.0 확정** | 마지막 칸 없음 |',
  '| 깨진 행 | 아무거나',
  '| `DEC-xyz` | 숫자 아님 | x | y |',
].join('\n');

const ARCHIVE = [
  '| ID | 항목 | 내용 | 이유 |',
  '| :--- | :--- | :--- | :--- |',
  '| `DEC-01` | **실행 환경** | 공유 폴더 | 이유 |',
  '| `DEC-300` | **중복 id** | 무시되어야 함 | 이유 |',
  '| `DEC-120` | **`v1.2.0` 구현** | 내용 | 이유 |',
].join('\n');

const HEAD = [
  '## 현재 진행',
  '  - **`1.5.0` (`MINOR`, 최우선):**',
  '    - **[착수 시 함께 논의 (`DEC-428`)]** 설정창 목차 재구성 — 과밀 목차 분리',
  '    - **[착수 시 함께 논의 (`DEC-999`)]** 새 안건 — 설명',
  '- 미결 질문: Q-300 미결 — 답변 대기',
  '- 다음 질문 번호: `Q-287` *(미결 0건)*',
].join('\n');

describe('parseProjectDiscussions (합성 픽스처)', () => {
  const result = parseProjectDiscussions({ decisionLog: LOG, decisionArchive: ARCHIVE, headState: HEAD });

  it('확정 결정 총계는 로그+아카이브(중복 id 제외)이며 깨진 행은 건너뛴다', () => {
    // 로그 DEC-300/301/410/428/440/442/500 = 7, 아카이브 DEC-01/DEC-120 = 2 (DEC-300 중복 제외)
    expect(result.summary.decidedTotal).toBe(9);
  });

  it('버전 그룹은 최신순이고 라벨 규칙(1.5.0/1.4.0/1.3.x/1.2.x/초기·기타)을 따른다', () => {
    expect(result.groups.map((g) => g.version)).toEqual(['1.5.0', '1.4.0', '1.3.x', '1.2.x', '초기/기타']);
    expect(result.summary.latestVersion).toBe('1.5.0');
  });

  it('버전이 없는 행은 직전 행의 버전을 따르고, C-02 계약 버전을 앱 버전으로 오인하지 않는다', () => {
    const g13 = result.groups.find((g) => g.version === '1.3.x')!;
    expect(g13.items.map((i) => i.id).sort()).toEqual(['DEC-300', 'DEC-301']);
    const g14 = result.groups.find((g) => g.version === '1.4.0')!;
    expect(g14.items.some((i) => i.id === 'DEC-410')).toBe(true);
    expect(result.groups.some((g) => g.version.startsWith('3.'))).toBe(false);
  });

  it('그룹 안은 최신 DEC 번호가 먼저이고 관련 TASK·Q와 archived 플래그를 채운다', () => {
    const g13 = result.groups.find((g) => g.version === '1.3.x')!;
    expect(g13.items[0]!.id).toBe('DEC-301');
    const dec300 = g13.items.find((i) => i.id === 'DEC-300')!;
    expect(dec300.relatedTasks).toEqual(['TASK-210']);
    expect(dec300.relatedQuestions).toEqual(['Q-250:1']);
    expect(dec300.archived).toBe(false);
    expect(dec300.rationale).toBe('이유 A');
    const archived = result.groups.find((g) => g.version === '1.2.x')!.items[0]!;
    expect(archived.archived).toBe(true);
  });

  it('예약 안건과 종류(reserved/draft-pending/open-question)를 추출하고 하위 버전 예약은 제외한다', () => {
    const byId = new Map(result.upcoming.map((u) => [u.id, u]));
    expect(byId.get('DEC-428')).toMatchObject({ kind: 'reserved-discussion', targetVersion: '1.5.0', sourcePath: '_ai_hub/00_plan/DECISION_LOG.md' });
    expect(byId.get('DEC-440')?.kind).toBe('draft-pending');
    expect(byId.has('DEC-442')).toBe(false); // latestShipped(1.5.0) 미만인 1.4.0 예약 안건은 제외
    expect(byId.get('DEC-999')).toMatchObject({ kind: 'reserved-discussion', targetVersion: '1.5.0', sourcePath: '_ai_hub/00_plan/HEAD_STATE.md' });
    expect(byId.get('Q-300')?.kind).toBe('open-question');
    expect(byId.has('Q-287')).toBe(false); // "미결 0건" 줄은 안건이 아니다
  });

  it('미결 질문이 먼저 오고 같은 id 는 한 번만 나온다', () => {
    expect(result.upcoming[0]!.id).toBe('Q-300');
    expect(result.upcoming.filter((u) => u.id === 'DEC-428')).toHaveLength(1);
    expect(result.summary.upcomingCount).toBe(result.upcoming.length);
  });

  it('STATUS 표의 미결 Q 행도 미결 질문으로 잡는다', () => {
    const r = parseProjectDiscussions({ decisionLog: '', statusText: '| `Q-310` | 배포 방식 | 미결 — 답변 대기 |\n| `Q-311` | 끝난 일 | 확정 |' });
    expect(r.upcoming.map((u) => u.id)).toEqual(['Q-310']);
  });
});

describe('parseProjectDiscussions (빈·깨진 입력)', () => {
  it('null/undefined/빈 문자열은 빈 결과를 낸다', () => {
    const empty = { summary: { upcomingCount: 0, decidedTotal: 0, latestVersion: null }, upcoming: [], groups: [] };
    expect(parseProjectDiscussions()).toEqual(empty);
    expect(parseProjectDiscussions({ decisionLog: null, decisionArchive: null, headState: null, statusText: null })).toEqual(empty);
    expect(parseProjectDiscussions({ decisionLog: '' })).toEqual(empty);
  });

  it('불규칙한 마크다운에도 예외 없이 가능한 만큼 파싱한다', () => {
    const weird = '|||\n| `DEC-7` |\n| `DEC-8` | 제목만 |\n| `DEC-9` | a \\| b | c |\n\u0000\n[착수 (`DEC-`)]';
    expect(() => parseProjectDiscussions({ decisionLog: weird, headState: weird, statusText: weird })).not.toThrow();
    const r = parseProjectDiscussions({ decisionLog: weird });
    expect(r.groups[0]!.items.map((i) => i.id)).toEqual(['DEC-9', 'DEC-8']);
    expect(r.groups[0]!.items[0]!.title).toBe('a | b');
  });
});

const PLAN = path.resolve(__dirname, '../../../../_ai_hub/00_plan');
const read = (name: string): string | null => (existsSync(path.join(PLAN, name)) ? readFileSync(path.join(PLAN, name), 'utf8') : null);

describe.skipIf(!existsSync(path.join(PLAN, 'DECISION_LOG.md')))('parseProjectDiscussions (실제 프로젝트 파일)', () => {
  const result = parseProjectDiscussions({
    decisionLog: read('DECISION_LOG.md'),
    decisionArchive: read('DECISION_ARCHIVE.md'),
    headState: read('HEAD_STATE.md'),
  });
  const upcoming = new Map(result.upcoming.map((u) => [u.id, u]));

  it('구버전(1.4.0~1.6.0) 예약 안건(DEC-442·440·428·427)은 제외하고 현재/미래 버전 안건만 남긴다', () => {
    const parseVer = (v: string): readonly [number, number, number] => {
      const [maj = 0, min = 0, pat = 0] = v.split('.').map(Number);
      return [maj, min, pat];
    };
    const isOlder = (a: string, b: string): boolean => {
      const [a0, a1, a2] = parseVer(a);
      const [b0, b1, b2] = parseVer(b);
      return a0 !== b0 ? a0 < b0 : a1 !== b1 ? a1 < b1 : a2 < b2;
    };
    expect(result.summary.latestVersion).not.toBeNull();
    expect(isOlder('1.6.0', result.summary.latestVersion!)).toBe(true);
    expect(upcoming.has('DEC-442')).toBe(false);
    expect(upcoming.has('DEC-440')).toBe(false);
    expect(upcoming.has('DEC-428')).toBe(false);
    expect(upcoming.has('DEC-427')).toBe(false);
    for (const item of result.upcoming) {
      if (item.kind !== 'open-question' && item.targetVersion !== null) {
        expect(isOlder(item.targetVersion, result.summary.latestVersion!)).toBe(false);
      }
    }
  });

  it('확정 결정이 수백 건 규모로 버전 그룹에 묶이고 최신 버전이 앞에 온다', () => {
    expect(result.summary.decidedTotal).toBeGreaterThan(200);
    const labels = result.groups.map((g) => g.version);
    expect(labels).toContain('1.5.0');
    expect(labels.indexOf('1.5.0')).toBeLessThan(labels.indexOf('1.4.0'));
    expect(labels.at(-1)).toBe('초기/기타');
    const all = result.groups.flatMap((g) => g.items);
    expect(new Set(all.map((i) => i.id)).size).toBe(all.length);
    expect(all.find((i) => i.id === 'DEC-442')?.title).toContain('자동 업데이트');
  });

  it('HEAD_STATE 의 "미결 0건" 은 미결 질문으로 잡히지 않는다', () => {
    expect([...upcoming.values()].filter((u) => u.kind === 'open-question')).toHaveLength(0);
  });
});
