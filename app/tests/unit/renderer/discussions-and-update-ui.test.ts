/**
 * TASK-263 (Q-281:1 · Q-284:1 · DEC-442 · DEC-33): DiscussionsTab · UpdateBanner · UpdateSettingsCard SSR/필터/정적 가드.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DiscussionsTab,
  filterDiscussions,
  type DiscussionsTabData,
} from '../../../src/renderer/components/worktree/DiscussionsTab';
import {
  UpdateBanner,
  UpdateSettingsCard,
  formatUpdateBytes,
  shouldShowUpdateBanner,
  updateStatusLabel,
  type AppUpdateStatus,
  type AppUpdateViewState,
} from '../../../src/renderer/components/shell/UpdateBanner';

const DATA: DiscussionsTabData = {
  summary: { upcomingCount: 3, decidedTotal: 4, latestVersion: '1.5.0' },
  upcoming: [
    { id: 'Q-300', title: '미결 질문 예시', targetVersion: '1.5.0', kind: 'open-question', summary: '무엇을 먼저 할까', sourcePath: '_ai_hub/00_plan/DECISION_LOG.md' },
    { id: 'DEC-460', title: '논의 예약 예시', targetVersion: '1.4.0', kind: 'reserved-discussion', summary: '다음 버전에서 논의', sourcePath: '_ai_hub/00_plan/DECISION_LOG.md' },
    { id: 'DEC-461', title: '시안 초안 검토', targetVersion: null, kind: 'draft-pending', summary: '시안 확인 대기', sourcePath: '_ai_hub/00_plan/HEAD_STATE.md' },
  ],
  groups: [
    {
      version: '1.5.0',
      count: 2,
      items: [
        { id: 'DEC-452', title: '모델 즉시 전환', summary: '수동 전환은 즉시 적용', rationale: '지연 체감 감소', version: '1.5.0', archived: false, relatedTasks: ['TASK-268'], relatedQuestions: ['Q-290:1'] },
        { id: 'DEC-447', title: '신규 UI 선행', summary: '독립 컴포넌트로 먼저 구축', rationale: '충돌 방지', version: '1.5.0', archived: false, relatedTasks: ['TASK-263'], relatedQuestions: [] },
      ],
    },
    {
      version: '1.3.x',
      count: 2,
      items: [
        { id: 'DEC-100', title: '옛 결정 Alpha', summary: '과거 내용', rationale: '과거 이유', version: '1.3.x', archived: false, relatedTasks: [], relatedQuestions: [] },
        { id: 'DEC-090', title: '아카이브된 결정', summary: '오래된 내용', rationale: '오래된 이유', version: '1.3.x', archived: true, relatedTasks: ['TASK-001'], relatedQuestions: [] },
      ],
    },
  ],
};

const html = (data: DiscussionsTabData | null | undefined, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(DiscussionsTab, { data, ...extra }));

describe('DiscussionsTab (REQ-1)', () => {
  it('data null/undefined/빈 데이터도 예외 없이 한국어 안내를 렌더한다', () => {
    expect(html(null)).toContain('아직 정리된 논의·안건이 없습니다');
    expect(html(undefined)).toContain('아직 정리된 논의·안건이 없습니다');
    const empty = html({ summary: { upcomingCount: 0, decidedTotal: 0, latestVersion: null }, upcoming: [], groups: [] });
    expect(empty).toContain('아직 정리된 논의·안건이 없습니다');
    expect(empty).toContain('>—<');
  });

  it('로딩 상태', () => {
    expect(renderToStaticMarkup(createElement(DiscussionsTab, { data: null, loading: true }))).toContain('불러오는 중');
  });

  it('upcoming 0건 + 결정 있음이면 보류 안건 없음 빈 상태', () => {
    expect(html({ ...DATA, upcoming: [] })).toContain('현재 보류 중인 논의 안건이 없습니다.');
  });

  it('3-KPI와 3종 kind 배지 · 대상 버전 칩', () => {
    const out = html(DATA);
    expect(out).toMatch(/data-kpi="upcoming">3</);
    expect(out).toMatch(/data-kpi="decided">4</);
    expect(out).toMatch(/data-kpi="latest">1\.5\.0</);
    expect(out).toContain('미결 질문');
    expect(out).toContain('논의 예정');
    expect(out).toContain('시안 검토');
    expect(out).toContain('v15-chip--ver');
  });

  it('최신 그룹만 기본 펼침, 이전 그룹은 접힘', () => {
    const out = html(DATA);
    expect(out).toContain('DEC-452');
    expect(out).not.toContain('DEC-100');
    expect(out).toMatch(/data-open="true"/);
    expect(out).toMatch(/data-open="false"/);
  });

  it('검색 시 일치 항목이 있는 과거 그룹이 자동 펼침된다', () => {
    const out = html(DATA, { initialQuery: 'alpha' });
    expect(out).toContain('DEC-100');
    expect(out).not.toContain('DEC-452');
  });

  it('아카이브 숨김 토글 · 아카이브 배지(한국어 보관됨)', () => {
    const archivedOut = html(DATA, { initialQuery: 'DEC-090' });
    expect(archivedOut).toContain('v15-badge--archived');
    expect(archivedOut).toContain('>보관됨</span>');
    expect(archivedOut).not.toContain('>archived</span>');
    expect(html(DATA, { initialQuery: 'DEC-090', initialIncludeArchived: false })).not.toContain('v15-badge--archived');
    expect(html(DATA, { initialIncludeArchived: false })).toContain('아카이브 숨김');
  });

  it('결정 상세 서랍: 이유 · 관련 작업/질문 · 출처, 닫기 버튼', () => {
    const out = html(DATA, { initialSelection: { type: 'decision', id: 'DEC-452' } });
    expect(out).toContain('role="dialog"');
    expect(out).toContain('지연 체감 감소');
    expect(out).toContain('TASK-268');
    expect(out).toContain('Q-290:1');
    expect(out).toContain('_ai_hub/00_plan/DECISION_LOG.md');
    expect(out).toContain('닫기');
  });

  it('콜백이 있으면 출처·작업 칩이 버튼으로 렌더된다', () => {
    const noop = () => undefined;
    const sel = { type: 'decision', id: 'DEC-452' };
    const out = html(DATA, { initialSelection: sel, onOpenFile: noop, onSelectTask: noop });
    expect(out).toContain('v15-link');
    expect(out).toContain('v15-chip--link');
    expect(html(DATA, { initialSelection: sel })).not.toContain('v15-link');
  });

  it('예정 안건 서랍은 sourcePath와 대상 버전(미정 포함)을 보여준다', () => {
    const out = html(DATA, { initialSelection: { type: 'upcoming', id: 'DEC-461' } });
    expect(out).toContain('_ai_hub/00_plan/HEAD_STATE.md');
    expect(out).toContain('미정');
  });
});

describe('filterDiscussions (REQ-1.3)', () => {
  const base = { query: '', version: 'all', includeArchived: true };
  it('필터 없음 → 전부', () => {
    const r = filterDiscussions(DATA, base);
    expect(r.upcoming).toHaveLength(3);
    expect(r.groups.map((g) => g.count)).toEqual([2, 2]);
  });
  it('대소문자 무시 + id/제목/요약/이유/관련 TASK·Q 부분 일치', () => {
    expect(filterDiscussions(DATA, { ...base, query: 'ALPHA' }).groups[0]?.items[0]?.id).toBe('DEC-100');
    expect(filterDiscussions(DATA, { ...base, query: '과거 이유' }).groups).toHaveLength(1);
    expect(filterDiscussions(DATA, { ...base, query: 'task-268' }).groups[0]?.items[0]?.id).toBe('DEC-452');
    expect(filterDiscussions(DATA, { ...base, query: 'q-290' }).groups[0]?.items[0]?.id).toBe('DEC-452');
  });
  it('버전 필터는 그룹과 예정 안건 모두에 적용', () => {
    const r = filterDiscussions(DATA, { ...base, version: '1.5.0' });
    expect(r.groups.map((g) => g.version)).toEqual(['1.5.0']);
    expect(r.upcoming.map((u) => u.id)).toEqual(['Q-300']);
  });
  it('아카이브 제외 + 빈 그룹 제거 + 조합', () => {
    const r = filterDiscussions(DATA, { query: '아카이브', version: '1.3.x', includeArchived: false });
    expect(r.groups).toHaveLength(0);
    expect(filterDiscussions(DATA, { ...base, includeArchived: false }).groups[1]?.count).toBe(1);
  });
  it('null 입력 안전', () => {
    expect(filterDiscussions(null, base)).toEqual({ upcoming: [], groups: [] });
  });
});

function upd(partial: Partial<AppUpdateViewState>): AppUpdateViewState {
  return {
    status: 'idle',
    reason: null,
    message: '대기 중입니다.',
    currentVersion: '1.4.0',
    latestVersion: null,
    releaseUrl: null,
    releaseNotes: null,
    progressPct: 0,
    transferredBytes: 0,
    totalBytes: 0,
    checksumProvided: false,
    checksumVerified: false,
    checkedAt: null,
    ...partial,
  };
}

const banner = (state: AppUpdateViewState | null, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(UpdateBanner, { state, ...extra }));

describe('UpdateBanner (REQ-2)', () => {
  it('비노출 상태와 null은 아무것도 렌더하지 않는다', () => {
    for (const status of ['idle', 'checking', 'not-available', 'unsupported'] as AppUpdateStatus[]) {
      expect(banner(upd({ status }))).toBe('');
    }
    expect(banner(null)).toBe('');
  });

  it('error: 오류 배너를 유지하고, 같은 버전을 닫으면 숨긴다', () => {
    const failed = upd({ status: 'error', latestVersion: '1.5.0' });
    const out = banner(failed, { onDownload: () => undefined });
    expect(out).toContain('role="alert"');
    expect(out).toContain('업데이트를 완료하지 못했습니다');
    expect(out).toContain('다시 받기');
    expect(banner(failed, { initialDismissedVersion: '1.5.0' })).toBe('');
  });

  it('available: 버전 · 다운로드 · 나중에 · 릴리스 노트 보기(콜백+URL일 때만)', () => {
    const state = upd({ status: 'available', latestVersion: '1.5.0', releaseUrl: 'https://github.com/x/y/releases/tag/v1.5.0' });
    const out = banner(state, { onDownload: () => undefined, onOpenReleaseUrl: () => undefined });
    expect(out).toContain('새 버전 v1.5.0 출시');
    expect(out).toContain('다운로드');
    expect(out).toContain('나중에');
    expect(out).toContain('릴리스 노트 보기');
    expect(banner(state, { onDownload: () => undefined })).not.toContain('릴리스 노트 보기');
  });

  it('같은 버전을 나중에로 닫으면 숨기고, 다운로드 단계로 가면 다시 보인다', () => {
    const avail = upd({ status: 'available', latestVersion: '1.5.0' });
    expect(banner(avail, { initialDismissedVersion: '1.5.0' })).toBe('');
    expect(banner(avail, { initialDismissedVersion: '1.4.9' })).not.toBe('');
    expect(shouldShowUpdateBanner(avail, '1.5.0')).toBe(false);
    expect(shouldShowUpdateBanner(upd({ status: 'downloading', latestVersion: '1.5.0' }), '1.5.0')).toBe(true);
    expect(shouldShowUpdateBanner(upd({ status: 'downloaded', latestVersion: '1.5.0' }), '1.5.0')).toBe(true);
    expect(shouldShowUpdateBanner(null)).toBe(false);
  });

  it('downloading: progress 요소 · 퍼센트 · 전송량', () => {
    const out = banner(upd({ status: 'downloading', latestVersion: '1.5.0', progressPct: 18, transferredBytes: 44564480, totalBytes: 246834995 }));
    expect(out).toContain('<progress');
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="18"');
    expect(out).toContain('18%');
    expect(out).toContain('42.5 MB / 235.4 MB');
  });

  it('downloaded: 무결성 배지 · 안전 종료 안내 · 설치 버튼 · installing 비활성', () => {
    const ok = banner(upd({ status: 'downloaded', latestVersion: '1.5.0', checksumVerified: true }), { onInstall: () => undefined });
    expect(ok).toContain('설치 준비 완료');
    expect(ok).toContain('무결성 확인됨');
    expect(ok).toContain('진행 중인 AI 작업을 안전하게 정리한 뒤 설치를 시작합니다');
    expect(ok).toContain('재시작해 설치');
    expect(ok).not.toContain('disabled');
    const bad = banner(upd({ status: 'downloaded', latestVersion: '1.5.0', checksumVerified: false }), { onInstall: () => undefined });
    expect(bad).toContain('검증 필요');
    expect(banner(upd({ status: 'downloaded', latestVersion: '1.5.0' }), { onInstall: () => undefined, installing: true })).toContain('disabled');
  });
});

describe('UpdateSettingsCard (REQ-2.3)', () => {
  const card = (state: AppUpdateViewState | null, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(UpdateSettingsCard, { state, ...extra }));
  const STATUSES: AppUpdateStatus[] = ['idle', 'checking', 'available', 'not-available', 'downloading', 'downloaded', 'unsupported', 'error'];

  it('8개 상태 모두 라벨 · 메시지 · 현재 버전을 렌더한다', () => {
    for (const status of STATUSES) {
      const out = card(upd({ status, message: `메시지-${status}`, latestVersion: '1.5.0', checkedAt: '2026-12-19T06:30:00Z' }), { onCheck: () => undefined });
      expect(out).toContain(updateStatusLabel(status));
      expect(out).toContain(`메시지-${status}`);
      expect(out).toContain('v1.4.0');
      expect(out).toContain('2026-12-19 06:30');
    }
  });

  it('확인 버튼은 checking/downloading 중 비활성, 그 외 활성', () => {
    const disabledCheck = (s: AppUpdateStatus) =>
      /<button[^>]*disabled[^>]*>(?:지금 업데이트 확인|다시 확인)</.test(card(upd({ status: s }), { onCheck: () => undefined }));
    expect(disabledCheck('checking')).toBe(true);
    expect(disabledCheck('downloading')).toBe(true);
    expect(disabledCheck('idle')).toBe(false);
    expect(disabledCheck('available')).toBe(false);
  });

  it('상태별 액션 버튼', () => {
    expect(card(upd({ status: 'available', latestVersion: '1.5.0' }), { onCheck: () => undefined, onDownload: () => undefined })).toContain('>다운로드<');
    expect(card(upd({ status: 'downloaded', latestVersion: '1.5.0', checksumVerified: true }), { onInstall: () => undefined })).toContain('재시작해 설치');
    expect(card(upd({ status: 'idle' }))).not.toContain('재시작해 설치');
    const withUrl = card(upd({ status: 'available', releaseUrl: 'https://github.com/x' }), { onOpenReleaseUrl: () => undefined });
    expect(withUrl).toContain('릴리스 노트 보기');
    expect(card(upd({ status: 'available', releaseUrl: 'https://github.com/x' }))).not.toContain('릴리스 노트 보기');
  });

  it('private-repo / offline / unsupported / error 는 친절 안내와 다시 확인 버튼', () => {
    const priv = card(upd({ status: 'not-available', reason: 'private-repo', message: '확인 불가' }), { onCheck: () => undefined });
    expect(priv).toContain('공개되지 않은 저장소');
    expect(priv).toContain('다시 확인');
    expect(card(upd({ status: 'error', reason: 'offline', message: '연결 실패' }), { onCheck: () => undefined })).toContain('인터넷에 연결');
    expect(card(upd({ status: 'unsupported', reason: 'platform' }), { onCheck: () => undefined })).toContain('다시 확인');
    expect(card(upd({ status: 'idle' }), { onCheck: () => undefined })).toContain('지금 업데이트 확인');
  });

  it('state null 이면 로딩 안내, downloading 은 진행 바', () => {
    expect(card(null)).toContain('불러오는 중');
    expect(card(upd({ status: 'downloading', progressPct: 50, transferredBytes: 1048576, totalBytes: 2097152 }))).toContain('<progress');
  });
});

describe('보조 헬퍼', () => {
  it('formatUpdateBytes', () => {
    expect(formatUpdateBytes(0)).toBe('0 B');
    expect(formatUpdateBytes(-5)).toBe('0 B');
    expect(formatUpdateBytes(Number.NaN)).toBe('0 B');
    expect(formatUpdateBytes(512)).toBe('512 B');
    expect(formatUpdateBytes(1536)).toBe('1.5 KB');
    expect(formatUpdateBytes(44564480)).toBe('42.5 MB');
    expect(formatUpdateBytes(246834995)).toBe('235.4 MB');
    expect(formatUpdateBytes(3 * 1024 ** 3)).toBe('3.0 GB');
  });
  it('updateStatusLabel', () => {
    expect(updateStatusLabel('available')).toBe('새 버전 있음');
    expect(updateStatusLabel('not-available')).toBe('최신 버전');
  });
});

describe('DEC-33 정적 가드', () => {
  const root = resolve(__dirname, '../../../src/renderer');
  const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');
  const TSX = ['components/worktree/DiscussionsTab.tsx', 'components/shell/UpdateBanner.tsx'];

  it('v15-panels.css 에 HEX 색상 리터럴 0건', () => {
    const css = read('styles/v15-panels.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });

  it('DiscussionsTab.tsx · UpdateBanner.tsx 에 JSX style= 0건', () => {
    for (const rel of TSX) expect(read(rel)).not.toMatch(/\sstyle=/);
  });

  it('두 컴포넌트는 main/ 런타임 코드를 import 하지 않는다', () => {
    for (const rel of TSX) expect(read(rel)).not.toMatch(/from\s+['"][^'"]*\/main\//);
  });
});
