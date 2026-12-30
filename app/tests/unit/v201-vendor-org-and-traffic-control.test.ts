/**
 * TASK-526 REQ-3: Beta 2.0.1 AI 회사 공식 모델 가이드라인 기반 Set-UP 역할 편성
 * (`vendor-guidelines.ts` · `org.ts` · `apply.ts`) + 서버·클라이언트 교통정리 엔진(`traffic-control.ts`) TDD.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../contracts/ipc-channels';
import {
  VENDOR_MODEL_GUIDELINES,
  buildVendorGuidelinesMarkdown,
  resolveVendorGuideline,
  scoreRoleAssignmentByVendorGuideline,
} from '../../src/main/setup-session/vendor-guidelines';
import {
  buildOrgForEfficiencyStage,
  createSetupSession,
  recommendOrgRoles,
  tradeoffsNoteFor,
  validateCustomRoles,
} from '../../src/main/setup-session';
import {
  DEFAULT_APPROVAL_TTL_MS,
  DEFAULT_COMMANDER_LEASE_TTL_MS,
  DEFAULT_IDEMPOTENCY_TTL_MS,
  createAtomicApprovalGate,
  createCommanderLease,
  createIdempotencyWindow,
  detectRemoteProjectOverlap,
  normalizeGitRemoteUrl,
} from '../../src/main/remote-host';

const scratch: string[] = [];
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'v201-vendor-traffic-'));
  scratch.push(dir);
  return dir;
}

const fullPlans: PersonalPlansConfig = {
  claude: 'max',
  codex: 'pro_200',
  gemini: 'ultra_5x',
  copilot: 'pro',
  deepseek: 'pay-as-you-go',
  grok: 'pro',
};

const RICH_TOPIC = [
  '## 목표',
  '팀 사용자가 쓰는 웹 대시보드를 구축합니다.',
  '## 핵심 기능',
  '1. 로그인과 권한 관리를 제공합니다',
  '2. 보안 감사 로그와 실시간 알림을 표시합니다',
  '대상: 팀 내부 운영자',
  '기술 스택: Next.js + Supabase + TypeScript',
  '제외 범위: 네이티브 앱',
].join('\n');

describe('REQ-1 AI 회사 공식 최신 모델 가이드라인 & Set-UP 역할 편성', () => {
  it('6대 AI 공급자 프로필을 모두 정의하고 공식 핵심 강점을 포함한다', () => {
    expect(Object.keys(VENDOR_MODEL_GUIDELINES).sort()).toEqual([
      'agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok',
    ]);
    expect(VENDOR_MODEL_GUIDELINES.claude.vendor).toBe('Anthropic');
    expect(VENDOR_MODEL_GUIDELINES.claude.strengths.join(' ')).toContain('아키텍처');
    expect(VENDOR_MODEL_GUIDELINES.codex.vendor).toBe('OpenAI');
    expect(VENDOR_MODEL_GUIDELINES.codex.strengths.join(' ')).toContain('TDD');
    expect(VENDOR_MODEL_GUIDELINES.agy.vendor).toBe('Google DeepMind');
    expect(VENDOR_MODEL_GUIDELINES.agy.strengths.join(' ')).toContain('기획/PM');
    expect(VENDOR_MODEL_GUIDELINES.grok.vendor).toBe('xAI');
    expect(VENDOR_MODEL_GUIDELINES.grok.strengths.join(' ')).toContain('크로스 리뷰');
    expect(VENDOR_MODEL_GUIDELINES.deepseek.vendor).toBe('DeepSeek');
    expect(VENDOR_MODEL_GUIDELINES.deepseek.strengths.join(' ')).toContain('고가성비');
    expect(VENDOR_MODEL_GUIDELINES.copilot.vendor).toBe('GitHub Copilot');
    expect(VENDOR_MODEL_GUIDELINES.copilot.strengths.join(' ')).toContain('PR');
  });

  it('미래 버전 모델 ID도 계열 패턴으로 정확히 매칭한다', () => {
    const claudeFuture = resolveVendorGuideline('claude', 'claude-opus-5-6');
    expect(claudeFuture.cli).toBe('claude');
    expect(claudeFuture.vendor).toBe('Anthropic');
    expect(claudeFuture.matchedByModelId).toBe(true);
    expect(claudeFuture.requestedModelId).toBe('claude-opus-5-6');

    const codexFuture = resolveVendorGuideline('codex', 'gpt-6.5-codex');
    expect(codexFuture.cli).toBe('codex');
    expect(codexFuture.vendor).toBe('OpenAI');
    expect(codexFuture.matchedByModelId).toBe(true);

    const geminiFuture = resolveVendorGuideline('agy', 'gemini-5-neon');
    expect(geminiFuture.cli).toBe('agy');
    expect(geminiFuture.vendor).toBe('Google DeepMind');
    expect(geminiFuture.matchedByModelId).toBe(true);

    const fallback = resolveVendorGuideline('grok', 'unknown-custom-model');
    expect(fallback.cli).toBe('grok');
    expect(fallback.matchedByModelId).toBe(false);
  });

  it('부서·주제별 적합도 점수 및 한국어 근거를 산출한다', () => {
    const claudeArch = scoreRoleAssignmentByVendorGuideline('claude', '코어 아키텍처팀', '보안 감사 리팩토링');
    const copilotArch = scoreRoleAssignmentByVendorGuideline('copilot', '코어 아키텍처팀', '보안 감사 리팩토링');
    expect(claudeArch.score).toBeGreaterThan(copilotArch.score);
    expect(claudeArch.reason).toContain('Anthropic');
    expect(claudeArch.reason).toContain('코어 아키텍처팀');

    const codexTdd = scoreRoleAssignmentByVendorGuideline('codex', '테스트 · 빌드 자동화팀', 'TypeScript API 계약 TDD');
    expect(codexTdd.score).toBeGreaterThanOrEqual(80);
    expect(codexTdd.reason).toContain('OpenAI');
  });

  it('org.ts tradeoffsNote에 편성 AI의 공식 모델 강점 요약을 포함하고 복수 AI를 부서 강점에 맞춰 배치한다', () => {
    const roles = recommendOrgRoles(fullPlans, 'recommended', '보안 아키텍처 백엔드 TDD');
    expect(validateCustomRoles(roles, fullPlans)).toBeNull();
    expect(roles.find((role) => role.rank === 'Head')?.cli).toBe('agy');
    expect(roles.find((role) => role.cli === 'claude')?.dept).toMatch(/아키텍처|보안/);
    expect(roles.find((role) => role.cli === 'codex')?.dept).toMatch(/백엔드|테스트/);

    const note = tradeoffsNoteFor(fullPlans, 'recommended');
    expect(note).toContain('공식 모델 강점 반영');
    expect(note).toContain('Anthropic');
    expect(note).toContain('OpenAI');
    expect(note).toContain('Google DeepMind');

    const stageOrg = buildOrgForEfficiencyStage(fullPlans, 3);
    expect(validateCustomRoles(stageOrg.roles, fullPlans)).toBeNull();
    expect(stageOrg.tradeoffsNote).toContain('공식 모델 강점 반영');
    expect(stageOrg.tradeoffsNote).toContain('Anthropic');
  });

  it('apply.ts Set-UP 자동 문서 생성 시 AI_DISPATCH_POLICY.md에 공식 가이드라인 섹션을 생성하고 기존 필수 파일 계약을 유지한다', async () => {
    const dir = await tempDir();
    const session = createSetupSession({ projectName: 'AlphaDesk', plans: fullPlans, topic: RICH_TOPIC });
    expect(session.confirmPlan().ok).toBe(true);
    expect(session.acknowledgeNotice().ok).toBe(true);

    const applied = await session.runApply({
      dirPath: dir,
      isStopped: () => false,
      createSessions: () => undefined,
      transcript: '사용자: 대시보드 프로젝트 셋업\nSet-UP: 완료',
    });

    expect(applied.state.phase).toBe('completed');
    const dispatchPolicy = await readFile(path.join(dir, '_ai_hub', '00_plan', 'AI_DISPATCH_POLICY.md'), 'utf8');
    expect(dispatchPolicy).toContain('# AI_DISPATCH_POLICY.md');
    expect(dispatchPolicy).toContain('AI 회사 공식 최신 모델 가이드라인');
    expect(dispatchPolicy).toContain('Anthropic');
    expect(dispatchPolicy).toContain('OpenAI');
    expect(dispatchPolicy).toContain('Google DeepMind');
    expect(dispatchPolicy).toContain('xAI');
    expect(dispatchPolicy).toContain('DeepSeek');
    expect(dispatchPolicy).toContain('GitHub Copilot');

    // 기존 필수 5종 생성 파일 계약 유지 확인
    const requiredFiles = [
      path.join('_ai_hub', '00_plan', 'STATUS.md'),
      path.join('_ai_hub', '00_plan', 'PLAN.md'),
      path.join('_ai_hub', '00_plan', 'ROSTER.md'),
      path.join('_ai_hub', '00_plan', 'DECISION_LOG.md'),
      path.join('_ai_hub', '00_plan', 'SETUP_TRANSCRIPT.md'),
    ];
    for (const rel of requiredFiles) {
      const content = await readFile(path.join(dir, rel), 'utf8');
      expect(content.trim().length).toBeGreaterThan(0);
    }

    const customRoles: ProjectRoleSpec[] = [
      { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-5-neon', effort: 'high' },
      { rank: 'Body', dept: '코어 보안팀', cli: 'claude', model: 'claude-opus-5-6', effort: 'high' },
    ];
    const md = buildVendorGuidelinesMarkdown(customRoles);
    expect(md).toContain('gemini-5-neon');
    expect(md).toContain('claude-opus-5-6');
  });
});

describe('REQ-2 서버·클라이언트 교통정리 엔진 (traffic-control.ts)', () => {
  it('AtomicApprovalGate: 3기기 동시 경합 시 최초 1건만 수락하고 후속 2건은 승자 정보와 함께 차단한다', () => {
    let clock = 1_000_000;
    const gate = createAtomicApprovalGate({ now: () => clock, maxEntries: 3 });

    const first = gate.resolve('apr-001', { deviceId: 'home-pc', deviceName: '집 PC', decision: 'approve' });
    const second = gate.resolve('apr-001', { deviceId: 'laptop-1', deviceName: '출장 노트북', decision: 'approve' });
    const third = gate.resolve('apr-001', { deviceId: 'phone-1', deviceName: '모바일', decision: 'deny' });

    expect(first).toEqual({
      accepted: true,
      winner: { deviceId: 'home-pc', deviceName: '집 PC', decision: 'approve' },
      resolvedAt: 1_000_000,
    });
    expect(second).toEqual({
      accepted: false,
      alreadyResolvedBy: { deviceId: 'home-pc', deviceName: '집 PC', decision: 'approve' },
      resolvedAt: 1_000_000,
    });
    expect(third).toEqual({
      accepted: false,
      alreadyResolvedBy: { deviceId: 'home-pc', deviceName: '집 PC', decision: 'approve' },
      resolvedAt: 1_000_000,
    });

    // LRU 용량 제한(maxEntries: 3) 검증
    gate.resolve('apr-002', { deviceId: 'home-pc' });
    gate.resolve('apr-003', { deviceId: 'home-pc' });
    expect(gate.size()).toBe(3);
    gate.resolve('apr-004', { deviceId: 'home-pc' });
    expect(gate.size()).toBe(3);
    expect(gate.peek('apr-001')).toBeNull();

    // TTL 1시간 만료 후 재수락 가능
    clock += DEFAULT_APPROVAL_TTL_MS + 1;
    expect(gate.size()).toBe(0);
    const afterTtl = gate.resolve('apr-004', { deviceId: 'phone-1' });
    expect(afterTtl.accepted).toBe(true);
  });

  it('IdempotencyWindow: 5분 이내 동일 (deviceId, clientRequestId) 재전송을 차단하고 TTL 만료 후 다시 허용한다', () => {
    let clock = 2_000_000;
    const window = createIdempotencyWindow({ now: () => clock, maxEntries: 2 });

    expect(window.check('phone-1', 'req-abc')).toEqual({ duplicate: false, firstSeenAt: 2_000_000 });
    expect(window.check('phone-1', 'req-abc')).toEqual({ duplicate: true, firstSeenAt: 2_000_000 });
    // 다른 기기의 동일 clientRequestId는 별개 키
    expect(window.check('laptop-1', 'req-abc')).toEqual({ duplicate: false, firstSeenAt: 2_000_000 });

    // LRU 2건 제한: 새 항목 추가 시 가장 오래된 항목 퇴거
    window.check('phone-1', 'req-def');
    expect(window.size()).toBe(2);

    // 5분 TTL 만료 후 재전송은 신규 요청으로 통과
    clock += DEFAULT_IDEMPOTENCY_TTL_MS + 1;
    expect(window.check('phone-1', 'req-def')).toEqual({ duplicate: false, firstSeenAt: clock });
  });

  it('CommanderLease: shared 직렬화 → exclusive 타 기기 차단 → chain:estop 상시 통과 → 호스트 강제 회수 및 TTL 자동 복귀', () => {
    let clock = 3_000_000;
    const lease = createCommanderLease({ now: () => clock });

    // 기본 shared 모드: 단일 대기열 순번 직렬화 + 발신 기기 메타 부착
    expect(lease.getState().mode).toBe('shared');
    const shared1 = lease.authorizeWrite({ deviceId: 'laptop-1', deviceName: '노트북', channel: 'chat:send' });
    const shared2 = lease.authorizeWrite({ deviceId: 'phone-1', deviceName: '모바일', channel: 'chat:send' });
    expect(shared1.allowed && shared1.mode === 'shared' && shared1.queueOrder).toBe(1);
    expect(shared1.allowed && shared1.senderMeta).toEqual({
      deviceId: 'laptop-1',
      deviceName: '노트북',
      receivedAt: 3_000_000,
    });
    expect(shared2.allowed && shared2.queueOrder).toBe(2);

    // 단독 제어권(exclusive) 획득
    const acquired = lease.acquireExclusive({ deviceId: 'laptop-1', deviceName: '노트북', platform: 'win32' });
    expect(acquired.ok).toBe(true);
    expect(lease.getState().mode).toBe('exclusive');

    // 보유 기기는 쓰기 허용, 타 기기 일반 쓰기는 EXCLUSIVE_COMMANDER_ACTIVE 차단
    const ownerWrite = lease.authorizeWrite({ deviceId: 'laptop-1', channel: 'chat:send' });
    expect(ownerWrite.allowed).toBe(true);

    const blockedWrite = lease.authorizeWrite({ deviceId: 'phone-1', deviceName: '모바일', channel: 'chat:send' });
    expect(blockedWrite).toEqual({
      allowed: false,
      code: 'EXCLUSIVE_COMMANDER_ACTIVE',
      holder: { deviceId: 'laptop-1', deviceName: '노트북', platform: 'win32' },
      expiresAt: 3_000_000 + DEFAULT_COMMANDER_LEASE_TTL_MS,
    });

    // 타 기기 단독 제어 탈취 시도도 차단
    const hijack = lease.acquireExclusive({ deviceId: 'phone-1', deviceName: '모바일' });
    expect(hijack.ok).toBe(false);
    if (!hijack.ok) expect(hijack.code).toBe('EXCLUSIVE_COMMANDER_ACTIVE');

    // 핵심 불변식: chain:estop은 단독 제어 중에도 타 기기 상시 허용
    const estop = lease.authorizeWrite({ deviceId: 'phone-1', deviceName: '모바일', channel: 'chain:estop' });
    expect(estop.allowed).toBe(true);
    if (estop.allowed) {
      expect(estop.estopBypass).toBe(true);
      expect(estop.senderMeta.deviceId).toBe('phone-1');
    }

    // 호스트 상시 강제 회수
    const reclaimed = lease.reclaimByHost();
    expect(reclaimed.reclaimed).toBe(true);
    expect(reclaimed.previousHolder?.deviceId).toBe('laptop-1');
    expect(reclaimed.state.mode).toBe('shared');

    // 재획득 후 TTL(기본 30분) 만료 시 자동 shared 복귀
    expect(lease.acquireExclusive({ deviceId: 'phone-1', deviceName: '모바일' }).ok).toBe(true);
    clock += DEFAULT_COMMANDER_LEASE_TTL_MS + 1;
    expect(lease.getState().mode).toBe('shared');
    const afterExpiry = lease.authorizeWrite({ deviceId: 'laptop-1', channel: 'chat:send' });
    expect(afterExpiry.allowed).toBe(true);
  });

  it('detectRemoteProjectOverlap: Git 원격 URL(SSH/HTTPS 정규화) 또는 프로젝트명 일치 시 경고 배너와 서버 활성 여부를 반환한다', () => {
    expect(normalizeGitRemoteUrl('git@github.com:User/AI_stro.git')).toBe('github.com/user/ai_stro');
    expect(normalizeGitRemoteUrl('https://github.com/user/AI_stro/')).toBe('github.com/user/ai_stro');

    const remoteProjects = [
      { id: 'r1', name: 'AI_stro', gitRemoteUrl: 'https://github.com/User/AI_stro.git', active: true, sessionCount: 3 },
      { id: 'r2', name: 'SideApp', gitRemoteUrl: null, active: false, sessionCount: 0 },
    ];

    const byRemote = detectRemoteProjectOverlap({
      localProject: { name: 'ai-stro-local-clone', gitRemoteUrl: 'git@github.com:user/ai_stro.git' },
      remoteProjects,
    });
    expect(byRemote.overlapped).toBe(true);
    if (byRemote.overlapped) {
      expect(byRemote.matchedBy).toBe('git-remote');
      expect(byRemote.remoteProject.id).toBe('r1');
      expect(byRemote.serverActive).toBe(true);
      expect(byRemote.bannerMessage).toContain('이미 실행 중');
    }

    const byName = detectRemoteProjectOverlap({
      localProject: { name: '  sideapp ', gitRemoteUrl: null },
      remoteProjects,
    });
    expect(byName.overlapped).toBe(true);
    if (byName.overlapped) {
      expect(byName.matchedBy).toBe('project-name');
      expect(byName.remoteProject.id).toBe('r2');
      expect(byName.serverActive).toBe(false);
      expect(byName.bannerMessage).toContain('이미 등록되어');
    }

    const noMatch = detectRemoteProjectOverlap({
      localProject: { name: 'CompletelyNewRepo', gitRemoteUrl: 'https://github.com/other/new.git' },
      remoteProjects,
    });
    expect(noMatch).toEqual({
      overlapped: false,
      matchedBy: null,
      remoteProject: null,
      serverActive: false,
      bannerMessage: null,
    });
  });
});
