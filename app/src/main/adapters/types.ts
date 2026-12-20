import type { CliAdapter, CliId, CliLaunchSpec, ModelSelection, SessionRole } from '../../../contracts/cli-adapter';

/** 대화 기록 위치 탐색에 쓰는 파일 시스템 접근(테스트에서 메모리 구현으로 바꿔 끼운다). */
export interface AdapterFs {
  /** 디렉터리 자식 이름 목록. 없거나 읽을 수 없으면 빈 배열. */
  readdir(dir: string): Promise<readonly string[]>;
  /** 파일 수정 시각(ms). 없으면 null. */
  mtimeMs(path: string): Promise<number | null>;
  exists(path: string): Promise<boolean>;
  /** 파일 첫 줄(최대 maxBytes까지만 읽음). 없으면 null. */
  readFirstLine(path: string, maxBytes: number): Promise<string | null>;
}

/** `--version` 전용 실행기. 프롬프트를 보내는 호출에는 쓰지 않는다(DEC-12). */
export type VersionRunner = (command: string, args: readonly string[]) => Promise<{ readonly exitCode: number | null; readonly output: string }>;

export interface AdapterDeps {
  /** 실행 파일 이름 → 절대 경로(레지스트리 PATH 병합 기준). 없으면 null. */
  readonly resolveExecutable: (name: string) => string | null;
  readonly platform: NodeJS.Platform;
  /** Windows 빌드 번호(예: 19045). 모르면 null → 제약을 보수적으로 적용. */
  readonly osBuild: number | null;
  readonly homeDir: string;
  /** 자식 프로세스 환경(pty/env.ts buildChildEnv 결과). 어댑터는 여기에 값을 더하지 않는다. */
  readonly env: Readonly<Record<string, string>>;
  readonly comSpec?: string;
  readonly fs: AdapterFs;
  readonly runVersion: VersionRunner;
  /** 사용자가 설정한 추가 인자. 금지 플래그 검사·플랫폼 제약을 똑같이 거친다. */
  readonly extraArgs?: Partial<Record<CliId, readonly string[]>>;
  readonly cols?: number;
  readonly rows?: number;
}

/** C-01 CliAdapter + 모델 전환용 resume 실행 명세. */
export interface AiStroCliAdapter extends CliAdapter {
  launchResumed(role: SessionRole, cwd: string, sessionRef: string, selection: ModelSelection | null): CliLaunchSpec;
}
