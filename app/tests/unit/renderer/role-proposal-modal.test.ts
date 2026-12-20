/**
 * TASK-309(DEC-477 · Q-300): 조직 개편 제안 중앙 팝업 —
 * hasUnseenProposal 헬퍼 · RoleProposalModal SSR · 카드 [팝업으로 크게 보기] · OrgSidebar 버튼 · Studio 연결 · DEC-33.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { RoleProposalCard } from '../../../src/renderer/components/project/RoleProposalCard';
import { PROPOSAL_MODAL_HINT, RoleProposalModal, hasUnseenProposal } from '../../../src/renderer/components/project/RoleProposalModal';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const PLANS: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'disabled' };
const HEAD: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' };
const DEV: ProjectRoleSpec = { rank: 'Body', dept: '코어·UI 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' };
const ROLES = [HEAD, DEV];

function proposal(id: string, patch: Partial<RoleProposalPayload> = {}): RoleProposalPayload {
  return {
    proposalId: id,
    proposedBy: 'head',
    reason: '데이터 분석 부서를 신설할까요?',
    role: { rank: 'Body', dept: '데이터 분석', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' },
    status: 'pending',
    createdAt: '2026-12-19T00:00:00Z',
    ...patch,
  };
}
const split = (id: string) =>
  proposal(id, { kind: 'split', title: '코어·UI 분리', beforeRoles: ROLES, afterRoles: ROLES, effects: ['효과'], tradeoffs: ['대가'] });

const base = { roles: ROLES, plans: PLANS, onDecide: async () => null };
const renderModal = (proposals: readonly RoleProposalPayload[], over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(RoleProposalModal, { proposals, ...base, onClose: () => undefined, ...over }));
const renderCard = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(RoleProposalCard, { proposals: [proposal('a')], ...base, ...over }));

describe('REQ-1 hasUnseenProposal (Q-300:1안)', () => {
  it('새 제안은 true, 내린 같은 ID는 false, 새 ID가 오면 다시 true, 빈 목록은 false', () => {
    expect(hasUnseenProposal([proposal('a')], new Set())).toBe(true);
    expect(hasUnseenProposal([proposal('a')], new Set(['a']))).toBe(false);
    expect(hasUnseenProposal([proposal('a'), proposal('b')], new Set(['a']))).toBe(true);
    expect(hasUnseenProposal([], new Set())).toBe(false);
    expect(hasUnseenProposal([], new Set(['a']))).toBe(false);
  });
});

describe('REQ-1 RoleProposalModal SSR', () => {
  it('dialog 접근성 속성 · 나중에 결정 버튼 · 카드 본문 · 안내 문구', () => {
    const html = renderModal([split('s1')]);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="조직 개편 · 부서 제안 확인"');
    expect(html).toContain('조직 개편 제안 확인');
    expect(html).toContain('나중에 결정');
    expect(html).toContain('org-restructure-card');
    expect(html).toContain(PROPOSAL_MODAL_HINT.replace(/'/g, '&#x27;'));
    expect(html).not.toContain('팝업으로 크게 보기');
  });

  it('단건 신설만이면 제목이 부서 신설 제안 확인, 빈 목록이면 렌더하지 않는다', () => {
    expect(renderModal([proposal('a')])).toContain('부서 신설 제안 확인');
    expect(renderModal([])).toBe('');
  });

  it('개편 실행 중(running)에는 닫기 버튼이 비활성이다', () => {
    const running = { projectId: 'p1', phase: 'running', proposalId: 's1', summary: '', frozen: true, updatedAt: '2026-12-19T00:00:00Z', error: null };
    const closeBtn = /<button[^>]*org-proposal-modal-close[^>]*>/;
    expect(renderModal([split('s1')], { restructureState: running }).match(closeBtn)?.[0]).toContain('disabled=""');
    expect(renderModal([split('s1')]).match(closeBtn)?.[0]).not.toContain('disabled');
  });
});

describe('REQ-2 RoleProposalCard 팝업 재호출 버튼', () => {
  it('onOpenModal이 있으면 노출, inModal이면 미노출, 미전달이면 기존과 동일', () => {
    expect(renderCard({ onOpenModal: () => undefined })).toContain('팝업으로 크게 보기');
    expect(renderCard({ onOpenModal: () => undefined, inModal: true })).not.toContain('팝업으로 크게 보기');
    expect(renderCard()).not.toContain('팝업으로 크게 보기');
  });
});

describe('REQ-2 OrgSidebar · Studio 연결(소스)', () => {
  it('제안 N 버튼에 title·aria-label', () => {
    const side = src('components/shell/OrgSidebar.tsx');
    expect(side).toContain('title="조직 개편 · 부서 제안 팝업 열기"');
    expect(side).toContain('aria-label={`조직 개편 제안 ${props.proposalCount}건 팝업 열기`}');
  });

  it('Studio: onShowProposals→팝업 열기 · anyModalOpen 포함 · 자동 오픈 · 내림 목록 · 모달 렌더', () => {
    const studio = stripComments(src('components/shell/Studio.tsx'));
    expect(studio).toContain('onShowProposals={openProposalModal}');
    expect(studio).not.toContain('onShowProposals={closePreview}');
    expect(studio).toMatch(/const anyModalOpen = [^;]*proposalModalOpen;/);
    expect(studio).toContain('hasUnseenProposalLocal(data.roleProposals, dismissedProposalIds)');
    expect(studio).toContain('onOpenModal={openProposalModal}');
    expect(studio).toContain('<RoleProposalModal');
    expect(studio).toContain('onClose={closeProposalModal}');
  });
});

describe('REQ-3 DEC-33', () => {
  it('신규·수정 TSX 인라인 style 0건, org-restructure.css HEX 0건', () => {
    for (const f of ['components/project/RoleProposalModal.tsx', 'components/project/RoleProposalCard.tsx', 'components/shell/OrgSidebar.tsx', 'components/shell/Studio.tsx']) {
      expect(stripComments(src(f)), f).not.toMatch(/\sstyle=\{/);
    }
    const css = stripComments(src('styles/org-restructure.css'));
    expect(css).not.toMatch(HEX);
    expect(css).toContain('.org-proposal-modal-backdrop');
    expect(css).toContain('.org-proposal-modal ');
  });
});
