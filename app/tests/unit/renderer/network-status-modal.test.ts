/**
 * TASK-325 — v1.7.0 인터넷 연결 끊김·복구 팝업 알림 + Studio.tsx 모달 Esc·배너 릴리스 노트 마무리 단위·SSR·정적 검증 테스트.
 * - REQ-1: `NetworkStatusModal` 상태 전이(오프라인 감지 · 닫기→상단 배지 폴백 · 재확인 피드백 · 온라인 복구 4초 알림) + SSR + `v17-ui.css`
 * - REQ-2: `Studio.tsx` `NetworkStatusModal` 마운트 · `anyModalOpen` 연동 · `matchGlobalShortcut` `modalOpen` · `UpdateBanner` `onOpenReleaseUrl`
 * - DEC-33: CSS HEX 0건 · TSX 인라인 스타일 속성 0건
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  NetworkStatusModal,
  RECOVERY_NOTICE_DURATION_MS,
  createInitialNetworkStatus,
  isNetworkModalOpen,
  reduceNetworkStatus,
} from '../../../src/renderer/components/shell/NetworkStatusModal';
import { isAllowedReleaseUrl } from '../../../src/renderer/logic/settings';

const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

describe('REQ-1: NetworkStatusModal 상태 전이(순수 리듀서)', () => {
  it('초기 navigator.onLine 값에 따라 online 또는 offline-modal로 시작한다', () => {
    const onlineState = createInitialNetworkStatus(true);
    expect(onlineState.mode).toBe('online');
    expect(isNetworkModalOpen(onlineState)).toBe(false);

    const offlineState = createInitialNetworkStatus(false);
    expect(offlineState.mode).toBe('offline-modal');
    expect(isNetworkModalOpen(offlineState)).toBe(true);
  });

  it('오프라인 감지 → 닫기 시 상단 배지로 전환되며, 이후 오프라인 이벤트가 와도 강제 재팝업하지 않는다', () => {
    const started = createInitialNetworkStatus(true);
    const offline = reduceNetworkStatus(started, { type: 'offline' });
    expect(offline.mode).toBe('offline-modal');
    expect(isNetworkModalOpen(offline)).toBe(true);

    const dismissed = reduceNetworkStatus(offline, { type: 'dismiss' });
    expect(dismissed.mode).toBe('offline-badge');
    expect(isNetworkModalOpen(dismissed)).toBe(false);

    const repeatedOffline = reduceNetworkStatus(dismissed, { type: 'offline' });
    expect(repeatedOffline.mode).toBe('offline-badge');
    expect(isNetworkModalOpen(repeatedOffline)).toBe(false);

    const reopened = reduceNetworkStatus(dismissed, { type: 'reopen' });
    expect(reopened.mode).toBe('offline-modal');
  });

  it('[연결 다시 확인]은 여전히 오프라인이면 1줄 피드백을 갱신하고, 온라인이면 팝업을 닫고 복구 알림으로 전환한다', () => {
    const offline = createInitialNetworkStatus(false);
    const check1 = reduceNetworkStatus(offline, { type: 'recheck', online: false });
    expect(check1.mode).toBe('offline-modal');
    expect(check1.checkCount).toBe(1);
    expect(check1.checkFeedback).toContain('아직 오프라인 상태입니다');

    const check2 = reduceNetworkStatus(check1, { type: 'recheck', online: false });
    expect(check2.checkCount).toBe(2);
    expect(check2.checkFeedback).toContain('2회 확인');

    const recovered = reduceNetworkStatus(check2, { type: 'recheck', online: true });
    expect(recovered.mode).toBe('recovered');
    expect(recovered.checkFeedback).toBeNull();
    expect(isNetworkModalOpen(recovered)).toBe(false);
  });

  it('online 이벤트는 팝업·배지 모두에서 4초 복구 알림으로 자동 전환하고, 타임아웃 후 online으로 돌아간다', () => {
    expect(RECOVERY_NOTICE_DURATION_MS).toBe(4000);

    const fromModal = reduceNetworkStatus(createInitialNetworkStatus(false), { type: 'online' });
    expect(fromModal.mode).toBe('recovered');

    const badge = reduceNetworkStatus(createInitialNetworkStatus(false), { type: 'dismiss' });
    const fromBadge = reduceNetworkStatus(badge, { type: 'online' });
    expect(fromBadge.mode).toBe('recovered');

    const cleared = reduceNetworkStatus(fromBadge, { type: 'recovery-timeout' });
    expect(cleared.mode).toBe('online');

    // 원래 온라인 상태에서 중복 online 이벤트는 불필요한 복구 알림을 띄우지 않는다.
    const spuriousOnline = reduceNetworkStatus(createInitialNetworkStatus(true), { type: 'online' });
    expect(spuriousOnline.mode).toBe('online');

    // 복구 알림 표시 중 다시 끊기면 즉시 중앙 팝업으로 복귀한다.
    const droppedAgain = reduceNetworkStatus(fromModal, { type: 'offline' });
    expect(droppedAgain.mode).toBe('offline-modal');
  });
});

describe('REQ-1: NetworkStatusModal SSR 렌더', () => {
  it('온라인 상태에서는 빈 마크업을 반환한다', () => {
    const html = renderToStaticMarkup(
      createElement(NetworkStatusModal, { checkOnline: () => true }),
    );
    expect(html).toBe('');
  });

  it('오프라인 감지 시 제목·안내·[연결 다시 확인]·[닫기] 버튼과 재확인 피드백을 중앙 팝업으로 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(NetworkStatusModal, { checkOnline: () => false }),
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('인터넷 연결이 끊겼습니다');
    expect(html).toContain('진행 중인 AI 응답·도구 실행이 중단되거나 응답이 지연될 수 있으며, 연결이 복구되면 자동으로 알림이 닫힙니다.');
    expect(html).toContain('연결 다시 확인');
    expect(html).toContain('닫기');
    expect(html).not.toContain('v17-net-feedback');

    const feedbackHtml = renderToStaticMarkup(
      createElement(NetworkStatusModal, {
        initialState: {
          mode: 'offline-modal',
          checkFeedback: '아직 오프라인 상태입니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.',
          checkCount: 1,
        },
      }),
    );
    expect(feedbackHtml).toContain('v17-net-feedback');
    expect(feedbackHtml).toContain('아직 오프라인 상태입니다.');
  });

  it('사용자가 닫은 뒤에는 모달 대신 상단 ⚠ 오프라인 상태 배지만 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(NetworkStatusModal, {
        initialState: { mode: 'offline-badge', checkFeedback: null, checkCount: 0 },
      }),
    );
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain('v17-net-offline-badge');
    expect(html).toContain('⚠ 오프라인 상태');
  });

  it('복구 상태에서는 모달 없이 상단 ✅ 인터넷 연결이 복구되었습니다 알림을 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(NetworkStatusModal, {
        initialState: { mode: 'recovered', checkFeedback: null, checkCount: 0 },
      }),
    );
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain('v17-net-recovered-toast');
    expect(html).toContain('✅ 인터넷 연결이 복구되었습니다');
  });
});

describe('REQ-2: Studio.tsx 마운트 · Esc anyModalOpen 마감 · UpdateBanner 릴리스 노트 연결', () => {
  it('Studio.tsx가 NetworkStatusModal을 마운트하고 anyModalOpen·inert에 연동한다', () => {
    const studio = readRenderer('components/shell/Studio.tsx');
    expect(studio).toContain("const NetworkStatusModal = lazy(() => import('./NetworkStatusModal').then((m) => ({ default: m.NetworkStatusModal })));");
    expect(studio).toContain('const [networkModalOpen, setNetworkModalOpen] = useState<boolean>(() => !readNavigatorOnlineLocal());');
    expect(studio).toContain('<NetworkStatusModal onModalOpenChange={setNetworkModalOpen} />');
    expect(studio).toContain('networkModalOpen ||');
  });

  it('Studio.tsx의 matchGlobalShortcut 호출부가 modalOpen에 shortcutHelpOpen || anyModalOpen을 반영한다', () => {
    const studio = readRenderer('components/shell/Studio.tsx');
    const globalShortcutIdx = studio.indexOf('matchGlobalShortcut(');
    expect(globalShortcutIdx).toBeGreaterThan(-1);
    const snippet = studio.slice(globalShortcutIdx, globalShortcutIdx + 850);
    expect(snippet).toContain('modalOpen: shortcutHelpOpen || anyModalOpen');
    expect(snippet).toContain("if (modalOpen && action !== 'close-modal') return;");
    expect(snippet).toContain('if (shortcutHelpOpen) run(() => setShortcutHelpOpen(false));');
  });

  it('Studio.tsx의 UpdateBanner 호출부가 isAllowedReleaseUrl 검증 후 릴리스 노트 URL을 안전하게 연다', () => {
    const studio = readRenderer('components/shell/Studio.tsx');
    expect(studio).toMatch(/import \{[^}]*\bisAllowedReleaseUrl\b[^}]*\} from '\.\.\/\.\.\/logic\/settings';/);
    const bannerIdx = studio.indexOf('<UpdateBanner');
    expect(bannerIdx).toBeGreaterThan(-1);
    const snippet = studio.slice(bannerIdx, bannerIdx + 420);
    expect(snippet).toContain('onOpenReleaseUrl={(url) => {');
    expect(snippet).toContain('if (!isAllowedReleaseUrl(url)) return;');
    expect(snippet).toContain("window.open(url, '_blank', 'noopener,noreferrer');");

    expect(isAllowedReleaseUrl('https://github.com/org/repo/releases/tag/v1.7.0')).toBe(true);
    expect(isAllowedReleaseUrl('http://github.com/org/repo')).toBe(false);
    expect(isAllowedReleaseUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedReleaseUrl('https://github.com/org/repo bad')).toBe(false);
  });
});

describe('DEC-33 정적 검사 (HEX=0 · 인라인 스타일=0)', () => {
  it('v17-ui.css에 HEX 색상 리터럴이 0건이고 네트워크 팝업·배지·복구 알림 클래스가 토큰을 사용한다', () => {
    const rawCss = readRenderer('styles/v17-ui.css');
    const css = stripComments(rawCss);
    expect(css).not.toMatch(HEX);
    for (const cls of [
      '.v17-net-backdrop',
      '.v17-net-modal',
      '.v17-net-feedback',
      '.v17-net-toast-anchor',
      '.v17-net-offline-badge',
      '.v17-net-recovered-toast',
    ]) {
      expect(css, cls).toContain(cls);
    }
    expect(css).toContain('var(--sem-caution)');
    expect(css).toContain('var(--sem-success)');
    expect(css).toContain('var(--sem-danger)');
    expect(css).toContain('var(--bg-elevated)');
  });

  it('NetworkStatusModal.tsx와 Studio.tsx에 JSX 인라인 스타일 속성이 0건이다', () => {
    const modalSrc = readRenderer('components/shell/NetworkStatusModal.tsx');
    const styleAttrPattern = new RegExp('style' + '=');
    expect(modalSrc).not.toMatch(styleAttrPattern);

    const studioSrc = stripComments(readRenderer('components/shell/Studio.tsx'));
    expect(studioSrc).not.toMatch(/\sstyle=\{/);
  });
});
