// 메인 권한 메타데이터와의 일치는 v262-custom-permission-ui.test.tsx에서 검증한다.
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

const proactiveGrants: ReadonlySet<CustomPermissionGrant> = new Set([
  'file-read', 'file-write', 'shell-readonly', 'shell-build-test', 'ai-auto-dispatch', 'remote-detect', 'net-web',
]);
const allGrants = CUSTOM_PERMISSION_CATEGORIES.flatMap(category => category.items.map(item => item.id));

export type CustomPermissionGrants = CustomPermissionProfile['grants'];
export type CustomPermissionPreset = 'ask' | 'proactive' | 'full-access';

export function getCategoryCheckState(categoryId: CustomPermissionCategory, grants: CustomPermissionGrants):
'checked' | 'unchecked' | 'indeterminate' {
  const items = CUSTOM_PERMISSION_CATEGORIES.find(category => category.id === categoryId)!.items;
  const count = items.filter(item => grants[item.id] === true).length;
  if (count === 0) return 'unchecked';
  return count === items.length ? 'checked' : 'indeterminate';
}

export function toggleCategoryGrants(categoryId: CustomPermissionCategory, grants: CustomPermissionGrants): CustomPermissionGrants {
  const items = CUSTOM_PERMISSION_CATEGORIES.find(category => category.id === categoryId)!.items;
  const checked = getCategoryCheckState(categoryId, grants) !== 'checked';
  const nextGrants = { ...grants };
  for (const item of items) nextGrants[item.id] = checked;
  return nextGrants;
}

export function toggleSubtopicGrant(subtopicId: CustomPermissionGrant, grants: CustomPermissionGrants): CustomPermissionGrants {
  return { ...grants, [subtopicId]: grants[subtopicId] !== true };
}

export function buildPresetCustomProfile(preset: CustomPermissionPreset, name?: string): CustomPermissionProfile {
  return {
    name: normalizeCustomPermissionName(name),
    grants: Object.fromEntries(allGrants.map(id => [id, preset === 'full-access' || (preset === 'proactive' && proactiveGrants.has(id))])),
  };
}

export function summarizeCustomProfile(profile: CustomPermissionProfile): string {
  const granted = allGrants.filter(id => profile.grants[id] === true).length;
  return `${granted}/${allGrants.length}개 자동 허용`;
}
