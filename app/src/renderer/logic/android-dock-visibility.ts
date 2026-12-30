/** TASK-538(DEC-594): 상단 [📱 Android 화면] 버튼 노출 판정(DOM·IPC 의존 없음). */
import type { AndroidEmulatorStatusDto, AndroidToolchainStatus, ProjectRoleSpec, ProjectSummary } from '../../../contracts/ipc-channels';

export interface AndroidDockVisibilityInput {
  /** 전역 설정 `showAndroidDockButton`. */
  readonly manualEnabled?: boolean;
  readonly dockOpen?: boolean;
  readonly hasApkPreview?: boolean;
  readonly toolchain?: Pick<AndroidToolchainStatus, 'lastApkPath' | 'lastBuiltAt' | 'capacitorReady'> | null;
  readonly emulatorStatus?: {
    readonly emulatorInstalled: AndroidEmulatorStatusDto['emulatorInstalled'];
    readonly avds: readonly unknown[];
    readonly devices: readonly unknown[];
  } | null;
  readonly scrcpyInstalled?: boolean;
  readonly project?: (Pick<ProjectSummary, 'name' | 'dirPath'> & {
    readonly topic?: string;
    readonly roles: readonly Pick<ProjectRoleSpec, 'dept' | 'scope'>[];
  }) | null;
  /** 프로젝트에서 알려진 파일 경로(상대·절대 모두 가능). */
  readonly fileHints?: readonly string[];
}

/**
 * `SetupEnvPreflightCard`의 `ANDROID_ENV_KEYWORDS`를 모두 포함한다(테스트가 포함 관계를 검사).
 * 그 컴포넌트를 import하면 지연 로드 중인 Set-UP 화면이 메인 번들에 들어오므로 목록만 따로 둔다.
 */
export const ANDROID_PROJECT_KEYWORDS: readonly string[] = [
  '안드로이드', 'android', 'apk', 'capacitor', 'kotlin', 'flutter', 'react native', 'react-native',
  '모바일 앱', 'build.gradle', '에뮬레이터',
];

const ANDROID_FILE = /(^|\/)(android\/|capacitor\.config(\.|$)|androidmanifest\.xml$)|\.apk$/;

const normalizePath = (value: string) => value.replace(/\\/g, '/').toLowerCase();

function isPathInsideDir(targetPath: string, dirPath: string): boolean {
  const root = normalizePath(dirPath).replace(/\/+$/, '');
  const target = normalizePath(targetPath).replace(/\/+$/, '');
  if (!root || !target) return false;
  return target.startsWith(`${root}/`);
}

function hasAndroidFile(fileHints: readonly string[], dirPath: string): boolean {
  // 프로젝트 바깥 상위 폴더 이름(예: C:\android\homepage)은 신호가 아니므로 떼어 낸다.
  const root = `${normalizePath(dirPath).replace(/\/+$/, '')}/`;
  return fileHints.some((hint) => {
    const file = normalizePath(hint);
    return ANDROID_FILE.test(root !== '/' && file.startsWith(root) ? file.slice(root.length) : file);
  });
}

/**
 * 상단 [📱 Android 화면] 버튼 노출 여부를 현재 프로젝트 기준으로 판정한다.
 * - 명시 설정(`manualEnabled`)·도킹 열림·APK 프리뷰 중에는 항상 보인다.
 * - 자동 활성화는 앱 전역 도구/타 프로젝트 빌드 이력이 아니라 현재 프로젝트의
 *   APK 패키징 이력(`dirPath` 내부 `lastApkPath`)·Android 파일·앱 개발 목적만 본다.
 */
export function shouldShowAndroidDockButton(input: AndroidDockVisibilityInput): boolean {
  const { toolchain, project } = input;
  if (input.manualEnabled === true || input.dockOpen === true || input.hasApkPreview === true) return true;
  if (!project) return false;
  if (toolchain?.lastApkPath && isPathInsideDir(toolchain.lastApkPath, project.dirPath)) return true;
  if (hasAndroidFile(input.fileHints ?? [], project.dirPath)) return true;
  const text = [project.name, project.topic ?? '', ...project.roles.flatMap((role) => [role.dept, role.scope])].join(' ').toLowerCase();
  return ANDROID_PROJECT_KEYWORDS.some((keyword) => text.includes(keyword));
}
