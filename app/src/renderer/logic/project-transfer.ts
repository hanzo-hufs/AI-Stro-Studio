/**
 * 프로젝트 내보내기/불러오기 렌더러 순수 로직(TASK-656 · DEC-643).
 * 파일·IPC 접근 없음. 폴더명 규칙은 main `projects/project-transfer.ts`의 `safeSegment`와 같다.
 */

import type { IpcInvokeMap, ProjectTransferProgress } from '../../../contracts/ipc-channels';
import { detectSensitiveProjectDir } from './wizard-path-check';

export type ImportInspection = IpcInvokeMap['project:import-inspect']['response'];

/** `app:update-state`가 버전을 못 줄 때 쓰는 기준 버전. */
export const FALLBACK_APP_VERSION = '2.6.1';

export type VersionCompat = 'compatible' | 'newer-warning' | 'unknown';

export interface VersionCompatResult {
  readonly status: VersionCompat;
  readonly label: string;
  readonly detail: string;
}

function parseSemVer(value: string): { readonly core: readonly number[]; readonly pre: string } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  return m === null ? null : { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' };
}

/** 양수면 a가 더 높은 버전. 같은 core라면 정식판이 프리릴리스보다 높다. */
function compareSemVer(a: NonNullable<ReturnType<typeof parseSemVer>>, b: NonNullable<ReturnType<typeof parseSemVer>>): number {
  for (let i = 0; i < 3; i += 1) {
    const diff = a.core[i]! - b.core[i]!;
    if (diff !== 0) return diff;
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === '') return 1;
  if (b.pre === '') return -1;
  return a.pre.localeCompare(b.pre, 'en', { numeric: true });
}

export function evaluateBundleVersionCompat(bundleAppVersion: string, currentAppVersion: string): VersionCompatResult {
  const bundle = parseSemVer(bundleAppVersion);
  const current = parseSemVer(currentAppVersion);
  if (bundle === null || current === null) {
    return { status: 'unknown', label: '미지원', detail: '버전 형식을 확인할 수 없어 호환을 보장할 수 없습니다.' };
  }
  if (compareSemVer(bundle, current) > 0) {
    return {
      status: 'newer-warning',
      label: '상위 버전 주의',
      detail: `더 새로운 버전(${bundleAppVersion})에서 내보낸 파일입니다. 일부 신규 기능 차이가 있을 수 있습니다.`,
    };
  }
  return { status: 'compatible', label: '호환 가능', detail: `내보낸 버전 ${bundleAppVersion} · 현재 버전 ${currentAppVersion}` };
}

const RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/iu;

export function isSafeImportFolderName(value: string): boolean {
  return value.length > 0 && value !== '.' && value !== '..'
    && !/[/\\:\x00-\x1f\x7f<>|?*"]|[. ]$/u.test(value)
    && !RESERVED_NAME.test(value);
}

export function sanitizeImportFolderName(raw: string): string {
  const cleaned = raw.replace(/[/\\:\x00-\x1f\x7f<>|?*"]/gu, '_').trim().replace(/[. ]+$/u, '');
  if (cleaned === '') return 'imported-project';
  return RESERVED_NAME.test(cleaned) ? `_${cleaned}` : cleaned;
}

/** 2단계 시작값. 목록에 같은 이름이 있으면 접미사로 구분한다(main 레지스트리는 이름을 자동 구분하지 않는다). */
export function defaultImportNames(inspection: ImportInspection): { readonly folderName: string; readonly projectName: string } {
  const base = inspection.suggestedName ?? inspection.manifest?.projectName ?? '';
  const name = inspection.nameConflict === true ? `${base} (불러옴)` : base;
  return { folderName: sanitizeImportFolderName(name), projectName: name };
}

export function joinDestination(parentDir: string, folderName: string): string {
  return `${parentDir.trim().replace(/[\\/]+$/, '')}\\${folderName}`;
}

export function importInspectBlockReason(inspection: ImportInspection | null): string | null {
  if (inspection === null) return '압축 파일을 선택해 검사해 주세요.';
  if (!inspection.ok || inspection.manifest === undefined) return inspection.error ?? '압축 파일을 검증하지 못했습니다.';
  return null;
}

export function importTargetBlockReason(input: {
  readonly destParentDir: string;
  readonly folderName: string;
  readonly projectName: string;
}): string | null {
  if (input.destParentDir.trim() === '') return '복원할 상위 폴더를 지정해 주세요.';
  if (input.folderName.trim() === '') return '생성할 폴더 이름을 입력해 주세요.';
  if (!isSafeImportFolderName(input.folderName)) {
    return '폴더 이름에는 \\ / : * ? " < > | 를 쓸 수 없고, 점·공백으로 끝나거나 예약된 이름(CON 등)일 수 없습니다.';
  }
  if (input.projectName.trim() === '') return '프로젝트 표시 이름을 입력해 주세요.';
  return detectSensitiveProjectDir(joinDestination(input.destParentDir, input.folderName));
}

export function exportStartBlockReason(destPath: string): string | null {
  if (destPath.trim() === '') return '저장할 파일 위치를 먼저 선택해 주세요.';
  if (!destPath.toLowerCase().endsWith('.aistro.zip')) return '파일 이름은 .aistro.zip으로 끝나야 합니다.';
  return null;
}

export function formatTransferBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '알 수 없음';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

const PHASE_LABEL: Readonly<Record<ProjectTransferProgress['phase'], string>> = {
  preparing: '준비 중',
  archiving: '압축 중',
  verifying: '검증 중',
  extracting: '압축 푸는 중',
  restoring: '설정·대화 복원 중',
  done: '완료',
  error: '실패',
};

export function transferPhaseLabel(phase: ProjectTransferProgress['phase']): string {
  return PHASE_LABEL[phase];
}

// App.tsx의 생성 콜백은 항상 첫 Set-UP 팝업을 예약한다. 불러온 프로젝트(항상 새 id)는 Studio가 여기서 확인해 건너뛴다.
const importedProjectIds = new Set<string>();

export function markImportedProject(projectId: string): void {
  importedProjectIds.add(projectId);
}

export function isImportedProject(projectId: string): boolean {
  return importedProjectIds.has(projectId);
}
