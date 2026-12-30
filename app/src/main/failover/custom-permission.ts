export const DEFAULT_CUSTOM_PERMISSION_NAME = '사용자지정 권한';

export function normalizeCustomPermissionName(name: unknown): string {
  return typeof name === 'string'
    ? Array.from(name.replace(/[\u0000-\u001f\u007f]/g, '').trim()).slice(0, 32).join('').trimEnd() || DEFAULT_CUSTOM_PERMISSION_NAME
    : DEFAULT_CUSTOM_PERMISSION_NAME;
}

export const CUSTOM_PERMISSION_CATEGORIES = [
  { id: 'files', label: '파일 · 코드 작업', items: [
    { id: 'file-read', label: '프로젝트 안 읽기·검색' },
    { id: 'file-write', label: '수정·생성' },
    { id: 'file-delete', label: '삭제' },
    { id: 'file-outside', label: '바깥 폴더 접근', risk: 'caution' },
  ] },
  { id: 'shell', label: '터미널 · 빌드 · 테스트', items: [
    { id: 'shell-readonly', label: '읽기 전용 조회' },
    { id: 'shell-build-test', label: '빌드·테스트·린트' },
    { id: 'shell-package', label: '패키지 설치·변경', risk: 'caution' },
    { id: 'shell-general', label: '일반 셸 실행' },
  ] },
  { id: 'git', label: 'Git · 버전 관리', items: [
    { id: 'git-local', label: '로컬 커밋·브랜치 전환' },
    { id: 'git-push', label: '원격 푸시', risk: 'caution' },
    { id: 'git-destructive', label: '되돌리기·강제 덮어쓰기', risk: 'high' },
  ] },
  { id: 'ai', label: 'AI 협업 · 자동 전달 · 모델', items: [
    { id: 'ai-auto-dispatch', label: '일반 지시서 자동 전달' },
    { id: 'ai-high-cost-dispatch', label: '고비용 모델 지시서 자동 전달', risk: 'caution' },
    { id: 'ai-global-theme', label: '커스텀 테마 전체 클라이언트 적용' },
  ] },
  { id: 'remote', label: '원격 PC · 연결 기기 제어', items: [
    { id: 'remote-detect', label: '보조 PC·USB 기기 감지' },
    { id: 'remote-patch', label: '원격 휴대폰 APK 패치·파일 전달' },
    { id: 'remote-shell', label: '보조 PC 명령 실행', risk: 'caution' },
  ] },
  { id: 'system', label: '외부 네트워크 · 시스템 설정', items: [
    { id: 'net-web', label: '웹 검색·외부 문서 조회' },
    { id: 'sys-control', label: '화면 조작·시스템·방화벽 변경', risk: 'high' },
  ] },
] as const;

export type CustomPermissionCategory = typeof CUSTOM_PERMISSION_CATEGORIES[number]['id'];
export type CustomPermissionGrant = typeof CUSTOM_PERMISSION_CATEGORIES[number]['items'][number]['id'];
export interface CustomPermissionProfile {
  readonly name: string;
  readonly grants: Readonly<Partial<Record<CustomPermissionGrant, boolean>>>;
}

export const LOCKED_SAFETY_INVARIANTS = Object.freeze([
  Object.freeze({ id: 'stopped', label: '긴급 정지(E-STOP)' }),
  Object.freeze({ id: 'secret-file', label: '비밀키·인증정보 노출 차단' }),
  Object.freeze({ id: 'protected-meta-path', label: '앱 설정·규칙 위변조 방어' }),
] as const);

/**
 * TASK-274 (DEC-456 · DEC-463): 하드 치명 6종(+시스템 불변 차단)의 사유 코드. 이 중 하나라도 붙은 요청은 1단계 규칙에서도 2단계 AI 안전 분류기에서도 **절대 자동 허용·위임할 수 없고** 항상 사용자 카드다.
 * 1단계 판정(`triageApproval`)과 2단계 분류기(`safety-classifier`)가 같은 경계를 쓰도록 이 집합을 단일 출처로 공개한다. 항목을 줄이는 변경은 보안 회귀다(시험이 6종을 모두 고정한다).
 */
export const HARD_BLOCKED_REASONS: ReadonlySet<string> = new Set([
  // 1. 원격 git push · 배포 · 결제 · 파괴
  'git-remote-push', 'destructive-or-deploy', 'critical-gate:G-05', 'critical-gate:G-06', 'critical-gate:G-09', 'critical-gate:G-10', 'critical-gate:G-18', 'critical-gate:G-19',
  // 2. 외부 네트워크 반출·업로드
  'network-upload', 'web-request-sensitive', 'external-service-write',
  // 3. 디스크·홈·드라이브 루트·워크스페이스 통째 삭제
  'dangerous-delete-target',
  // 4. 비밀 파일·자격증명 접근
  'secret-file',
  // TASK-304: 워크스페이스 내부 보호 메타 경로 쓰기(.git · .claude · .codex · .agents · .aws)
  'protected-meta-path',
  // 5. OS 보안·부팅·권한·지속성·안전 우회
  'critical-system-setting', 'safety-bypass', 'target-swap', 'review-or-permission', 'git-history-or-remote', 'invisible-character',
  // 6. 웹 오염 턴·긴급 정지·권한/질문 변경 및 판정 불가·제한 초과
  'web-content-tainted', 'stopped', 'permission-change', 'user-question', 'unknown-kind', 'allow-once-unavailable', 'workspace-unavailable', 'mode-not-proactive', 'oversize-command', 'policy-error',
]);

const lockedReasons: ReadonlySet<string> = new Set([
  ...LOCKED_SAFETY_INVARIANTS.map(item => item.id),
  'sensitive-config-edit', 'safety-bypass', 'web-content-tainted', 'obfuscated-command',
]);
const proactiveGrants: ReadonlySet<CustomPermissionGrant> = new Set([
  'file-read', 'file-write', 'shell-readonly', 'shell-build-test', 'ai-auto-dispatch', 'remote-detect', 'net-web',
]);
const allGrants = CUSTOM_PERMISSION_CATEGORIES.flatMap(category => category.items.map(item => item.id));
const knownGrants = new Set<CustomPermissionGrant>(allGrants);

export function buildCustomPermissionPreset(preset: 'ask' | 'proactive' | 'full-access'): CustomPermissionProfile {
  return {
    name: DEFAULT_CUSTOM_PERMISSION_NAME,
    grants: Object.fromEntries(allGrants.map(id => [id, preset === 'full-access' || (preset === 'proactive' && proactiveGrants.has(id))])),
  };
}

export function customPermissionCategoryState(profile: CustomPermissionProfile, id: CustomPermissionCategory):
'checked' | 'unchecked' | 'indeterminate' {
  const items = CUSTOM_PERMISSION_CATEGORIES.find(category => category.id === id)!.items;
  const count = items.filter(item => profile.grants[item.id] === true).length;
  if (count === 0) return 'unchecked';
  return count === items.length ? 'checked' : 'indeterminate';
}

export function toggleCustomPermissionCategory(profile: CustomPermissionProfile, id: CustomPermissionCategory, checked: boolean): CustomPermissionProfile {
  const items = CUSTOM_PERMISSION_CATEGORIES.find(category => category.id === id)!.items;
  const grants = { ...profile.grants };
  for (const item of items) grants[item.id] = checked;
  return { ...profile, grants };
}

export function evaluateCustomPermissionApproval(
  profile: CustomPermissionProfile,
  required: readonly CustomPermissionGrant[],
  reasons: readonly string[] = [],
): 'allow' | 'escalate' {
  if (reasons.some(reason => HARD_BLOCKED_REASONS.has(reason) || lockedReasons.has(reason))) return 'escalate';
  return required.length > 0 && required.every(id => knownGrants.has(id) && profile.grants[id] === true) ? 'allow' : 'escalate';
}

export interface HighCostDispatchPolicy {
  readonly permissionMode?: string;
  readonly customProfile?: CustomPermissionProfile;
  readonly allowHighCostAutoDispatch?: boolean;
}

export function shouldAutoAllowHighCostDispatch(policy: HighCostDispatchPolicy): boolean {
  if (policy.permissionMode === 'full-access') return policy.allowHighCostAutoDispatch !== false;
  if (policy.customProfile !== undefined || policy.permissionMode === 'custom') {
    return policy.customProfile?.grants['ai-high-cost-dispatch'] === true;
  }
  return policy.allowHighCostAutoDispatch === true;
}
