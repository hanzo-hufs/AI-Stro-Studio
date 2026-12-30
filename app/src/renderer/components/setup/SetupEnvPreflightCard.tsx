/**
 * AI-Stro Beta 2.0.0 Set-UP 통합 사전 환경 준비 카드 (`DEC-568` · `DEC-33` 0위반)
 *
 * - 프로젝트 주제/요약/추천 MCP를 분석해 Android 빌드 도구 및 MCP 사전 준비 항목(브라우저·uvx·OS 환경변수·5초 예열)을 자동 감지한다.
 * - API 키 입력 `<input>`을 절대 두지 않으며, `envPresent` boolean과 1줄 OS 환경변수 설정 안내만 제공한다(비밀 값 0바이트).
 * - 하단 `[나중에 설정에서 설치]`로 언제든 건너뛸 수 있어 Set-UP 진행을 강제 차단하지 않는다.
 */
import { useEffect, useRef, useState } from 'react';
import { getIpc } from '../../data/bridge';
import { MCP_PRESET_SEEDS } from '../settings/McpToolboxPanel';

export interface DetectProjectEnvNeedsInput {
  readonly topic?: string;
  readonly summary?: string;
  readonly mcpIds?: readonly string[];
  readonly workspaceHints?: readonly string[];
}

export type SetupPreflightCategory =
  | 'android-sdk'
  | 'android-emulator'
  | 'mcp-browser'
  | 'mcp-uvx'
  | 'mcp-env'
  | 'mcp-warmup';

export interface SetupPreflightItem {
  readonly id: string;
  readonly category: SetupPreflightCategory;
  readonly label: string;
  readonly description: string;
  readonly ready: boolean;
  readonly optional?: boolean;
  readonly mcpId?: string;
  readonly envVar?: string;
  readonly envSetupHint?: string;
  readonly warmupCapable?: boolean;
}

export interface ProjectEnvNeedsResult {
  readonly needsAndroid: boolean;
  readonly browserMcpIds: readonly string[];
  readonly uvxMcpIds: readonly string[];
  readonly envKeyMcpIds: readonly string[];
  readonly freeWarmupMcpIds: readonly string[];
  readonly items: readonly SetupPreflightItem[];
}

export interface SetupEnvPreflightCardProps {
  readonly needs: ProjectEnvNeedsResult;
  readonly readyById?: Readonly<Record<string, boolean>>;
  readonly envPresent?: Readonly<Record<string, boolean>>;
  readonly onInstallAndroidSdk?: () => void | Promise<void>;
  readonly onInstallAndroidEmulator?: () => void | Promise<void>;
  readonly onCancelInstall?: (target: 'android-sdk' | 'android-emulator') => void;
  readonly onWarmupMcp?: (
    mcpIds: readonly string[],
  ) => void | Promise<Readonly<Record<string, boolean>> | void>;
  readonly onDismiss?: () => void;
  readonly initialShowUsbGuide?: boolean;
}

export const ANDROID_ENV_KEYWORDS: readonly string[] = [
  '안드로이드',
  'android',
  'apk',
  'capacitor',
  'kotlin',
  'flutter',
  'react native',
  '모바일 앱',
  'build.gradle',
] as const;

export const USB_DEBUGGING_GUIDE_STEPS: readonly string[] = [
  '1. 휴대전화 [설정 → 휴대전화 정보 → 소프트웨어 정보 → 빌드 번호]를 7회 연속 탭해 개발자 옵션을 켭니다 (갤럭시·픽셀 공통).',
  '2. [설정 → 개발자 옵션]으로 들어가 [USB 디버깅] 스위치를 켭니다.',
  '3. 데이터 전송을 지원하는 USB-C 케이블로 휴대전화와 PC를 연결합니다.',
  '4. 휴대전화 화면에 뜨는 [USB 디버깅 허용] 팝업에서 [항상 허용]을 누르면 즉시 APK 설치·테스트가 가능합니다.',
] as const;

const BROWSER_MCP_IDS = new Set(['playwright', 'chrome-devtools']);
const UVX_MCP_IDS = new Set(['fetch']);
const PRESET_BY_ID = new Map(MCP_PRESET_SEEDS.map((seed) => [seed.id, seed] as const));

function normalizeMcpIds(mcpIds: readonly string[] | undefined): string[] {
  if (!mcpIds || mcpIds.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of mcpIds) {
    const id = raw.trim().toLowerCase();
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function hasAndroidKeyword(haystack: string): boolean {
  const lower = haystack.toLowerCase();
  return ANDROID_ENV_KEYWORDS.some((keyword) => lower.includes(keyword));
}

/**
 * 프로젝트 주제·요약·추천 MCP·워크스페이스 힌트에서 사전 환경 준비 항목을 순수하게 감지한다.
 */
export function detectProjectEnvNeeds(input: DetectProjectEnvNeedsInput): ProjectEnvNeedsResult {
  const haystack = [
    input.topic ?? '',
    input.summary ?? '',
    ...(input.workspaceHints ?? []),
  ].join(' ');

  const needsAndroid = hasAndroidKeyword(haystack);
  const normalizedMcps = normalizeMcpIds(input.mcpIds);

  const browserMcpIds: string[] = [];
  const uvxMcpIds: string[] = [];
  const envKeyMcpIds: string[] = [];
  const freeWarmupMcpIds: string[] = [];
  const items: SetupPreflightItem[] = [];

  if (needsAndroid) {
    items.push(
      {
        id: 'android-sdk',
        category: 'android-sdk',
        label: 'Android 빌드 도구 (~450MB)',
        description: 'JDK + Android Commandline Tools + Gradle 빌드에 필요한 최소 SDK 구성입니다.',
        ready: false,
      },
      {
        id: 'android-emulator',
        category: 'android-emulator',
        label: 'Android 에뮬레이터 (~1.8GB · 선택)',
        description: '실기기 USB 연결 없이 PC에서 가상 Android 화면을 띄울 때만 선택 설치합니다.',
        ready: false,
        optional: true,
      },
    );
  }

  for (const mcpId of normalizedMcps) {
    const preset = PRESET_BY_ID.get(mcpId);
    const displayName = preset?.name ?? mcpId;

    if (BROWSER_MCP_IDS.has(mcpId)) {
      browserMcpIds.push(mcpId);
      freeWarmupMcpIds.push(mcpId);
      items.push({
        id: `mcp:${mcpId}`,
        category: 'mcp-browser',
        label: `${displayName} 브라우저 도구`,
        description: '웹 자동화·화면 확인용 브라우저 도구 연결 상태를 빠르게 점검합니다.',
        ready: false,
        mcpId,
        warmupCapable: true,
      });
      continue;
    }

    if (UVX_MCP_IDS.has(mcpId)) {
      uvxMcpIds.push(mcpId);
      freeWarmupMcpIds.push(mcpId);
      items.push({
        id: `mcp:${mcpId}`,
        category: 'mcp-uvx',
        label: `${displayName} (Python 웹 읽기 도구)`,
        description: '웹페이지 내용을 읽어 오는 무료 도구의 연결 상태를 빠르게 점검합니다.',
        ready: false,
        mcpId,
        warmupCapable: true,
      });
      continue;
    }

    if (preset?.envVar) {
      envKeyMcpIds.push(mcpId);
      items.push({
        id: `mcp:${mcpId}`,
        category: 'mcp-env',
        label: `${displayName} OS 환경변수 (${preset.envVar})`,
        description: '비밀 키는 앱에 입력하지 않고 OS 환경변수로만 감지합니다.',
        ready: false,
        mcpId,
        envVar: preset.envVar,
        envSetupHint: preset.envSetupHint,
      });
      continue;
    }

    freeWarmupMcpIds.push(mcpId);
    items.push({
      id: `mcp:${mcpId}`,
      category: 'mcp-warmup',
      label: `${displayName} 무료 도구`,
      description: 'API 키 없이 바로 사용할 수 있는 무료 외부 도구 연결을 빠르게 확인합니다.',
      ready: false,
      mcpId,
      warmupCapable: true,
    });
  }

  return {
    needsAndroid,
    browserMcpIds,
    uvxMcpIds,
    envKeyMcpIds,
    freeWarmupMcpIds,
    items,
  };
}

/**
 * Set-UP 화면에 마운트되는 통합 사전 환경 준비 카드 (`DEC-568` · `DEC-33` 0위반).
 */
export function SetupEnvPreflightCard({
  needs,
  readyById,
  envPresent,
  onInstallAndroidSdk,
  onInstallAndroidEmulator,
  onCancelInstall,
  onWarmupMcp,
  onDismiss,
  initialShowUsbGuide = false,
}: SetupEnvPreflightCardProps) {
  const [dismissed, setDismissed] = useState(false);
  const [showUsbGuide, setShowUsbGuide] = useState(initialShowUsbGuide);
  const [busyAction, setBusyAction] = useState<'android-sdk' | 'android-emulator' | 'mcp-warmup' | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [localReady, setLocalReady] = useState<Readonly<Record<string, boolean>>>({});
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const canceledRef = useRef(false);

  useEffect(() => {
    if (busyAction !== 'android-sdk' && busyAction !== 'android-emulator') {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    setElapsedSec(0);
    const id = window.setInterval(() => {
      setElapsedSec(Math.max(1, Math.floor((Date.now() - started) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [busyAction]);

  if (dismissed || needs.items.length === 0) {
    return null;
  }

  const isItemReady = (item: SetupPreflightItem): boolean => {
    if (localReady[item.id] === true) return true;
    if (readyById?.[item.id] === true) return true;
    if (item.envVar && envPresent?.[item.envVar] === true) return true;
    return item.ready;
  };

  const missingEnvItems = needs.items.filter(
    (item) => item.category === 'mcp-env' && item.envVar && !isItemReady(item),
  );

  const handleInstallAndroidSdk = async () => {
    if (busyAction !== null) return;
    canceledRef.current = false;
    setBusyAction('android-sdk');
    setStatusMessage(null);
    try {
      if (onInstallAndroidSdk) {
        await onInstallAndroidSdk();
        if (canceledRef.current) return;
        setLocalReady((prev) => ({ ...prev, 'android-sdk': true }));
        setStatusMessage('Android 빌드 도구 설치 요청을 완료했습니다.');
        return;
      }
      const ipc = getIpc();
      if (!ipc) {
        setStatusMessage('설정 → 원격 호스트 · 모바일에서 Android 빌드 도구를 설치할 수 있습니다.');
        return;
      }
      const res = await ipc.invoke('android-builder:install-toolchain', {});
      if (canceledRef.current) return;
      if (res.ok) {
        setLocalReady((prev) => ({ ...prev, 'android-sdk': true }));
        setStatusMessage('Android 빌드 도구 설치를 완료했습니다.');
      } else {
        setStatusMessage(res.error ?? 'Android 빌드 도구 설치에 실패했습니다.');
      }
    } catch (error) {
      if (!canceledRef.current) setStatusMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallAndroidEmulator = async () => {
    if (busyAction !== null) return;
    canceledRef.current = false;
    setBusyAction('android-emulator');
    setStatusMessage(null);
    try {
      if (onInstallAndroidEmulator) {
        await onInstallAndroidEmulator();
        if (canceledRef.current) return;
        setLocalReady((prev) => ({ ...prev, 'android-emulator': true }));
        setStatusMessage('Android 에뮬레이터 설치 요청을 완료했습니다.');
        return;
      }
      const ipc = getIpc();
      if (!ipc) {
        setStatusMessage('설정 → 원격 호스트 · 모바일에서 에뮬레이터를 선택 설치할 수 있습니다.');
        return;
      }
      const res = await ipc.invoke('android-emulator:install', {});
      if (canceledRef.current) return;
      if (res.ok) {
        setLocalReady((prev) => ({ ...prev, 'android-emulator': true }));
        setStatusMessage('Android 에뮬레이터 설치를 완료했습니다.');
      } else {
        setStatusMessage(res.error ?? 'Android 에뮬레이터 설치에 실패했습니다.');
      }
    } catch (error) {
      if (!canceledRef.current) setStatusMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelAndroidInstall = () => {
    if (busyAction !== 'android-sdk' && busyAction !== 'android-emulator') return;
    canceledRef.current = true;
    onCancelInstall?.(busyAction);
    setBusyAction(null);
    setStatusMessage('Android 도구 설치 취소를 요청했습니다.');
  };

  const handleWarmupAllMcp = async () => {
    if (busyAction !== null || needs.freeWarmupMcpIds.length === 0) return;
    setBusyAction('mcp-warmup');
    setStatusMessage(null);
    try {
      if (onWarmupMcp) {
        const result = await onWarmupMcp(needs.freeWarmupMcpIds);
        if (result) {
          const patch: Record<string, boolean> = {};
          for (const mcpId of needs.freeWarmupMcpIds) {
            if (result[mcpId]) patch[`mcp:${mcpId}`] = true;
          }
          setLocalReady((prev) => ({ ...prev, ...patch }));
        }
        setStatusMessage(`무료 도구 ${needs.freeWarmupMcpIds.length}종 빠른 연결 확인을 완료했습니다.`);
        return;
      }

      const ipc = getIpc();
      if (!ipc) {
        setStatusMessage('데스크톱 앱 연결 후 무료 도구 빠른 연결 확인을 실행할 수 있습니다.');
        return;
      }

      const patch: Record<string, boolean> = {};
      let okCount = 0;
      for (const serverId of needs.freeWarmupMcpIds) {
        try {
          const res = await ipc.invoke('mcp-toolbox:test-connection', { serverId });
          if (res?.ok) {
            patch[`mcp:${serverId}`] = true;
            okCount += 1;
          }
        } catch {
          // 개별 서버 실패 시 나머지 무료 도구 연결 확인을 계속 진행한다.
        }
      }
      setLocalReady((prev) => ({ ...prev, ...patch }));
      setStatusMessage(`무료 도구 빠른 연결 확인 완료: ${okCount}/${needs.freeWarmupMcpIds.length}종 준비됨`);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDismiss = () => {
    setDismissed(true);
    onDismiss?.();
  };

  const readyCount = needs.items.filter(isItemReady).length;

  return (
    <section className="setup-bp-section setup-preflight-card" aria-label="사전 환경 준비 카드">
      <div className="setup-bp-head">
        <strong>사전 환경 준비 (선택)</strong>
        <span className={`setup-badge ${readyCount === needs.items.length ? 'done' : 'warn'}`}>
          {readyCount}/{needs.items.length} 준비됨
        </span>
      </div>

      <p className="setup-muted setup-hint">
        프로젝트 주제와 추천 MCP에서 필요한 사전 도구를 감지했습니다. 지금 준비하거나 나중에 설정에서 설치할 수 있습니다.
      </p>

      <ul className="setup-files-list" aria-label="사전 환경 준비 항목 목록">
        {needs.items.map((item) => {
          const ready = isItemReady(item);
          return (
            <li key={item.id} className={`setup-file-item ${ready ? 'is-done' : 'is-pending'}`}>
              <div>
                <strong>{item.label}</strong>
                <p className="setup-muted setup-hint">{item.description}</p>
              </div>
              <span className={`setup-badge ${ready ? 'done' : 'warn'}`}>
                {ready ? '✅ 준비 완료' : '⬜ 준비 필요'}
              </span>
            </li>
          );
        })}
      </ul>

      {needs.needsAndroid && (
        <div className="setup-action-row" role="group" aria-label="Android 사전 준비 작업">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleInstallAndroidSdk()}
          >
            📱 Android 빌드 도구 선택 설치 (~450MB)
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleInstallAndroidEmulator()}
          >
            📲 에뮬레이터 선택 설치 (~1.8GB)
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-expanded={showUsbGuide}
            onClick={() => setShowUsbGuide((prev) => !prev)}
          >
            ❓ USB 연결 가이드
          </button>
        </div>
      )}

      {needs.needsAndroid && showUsbGuide && (
        <div className="setup-tradeoffs" role="region" aria-label="갤럭시·픽셀 USB 디버깅 4단계 가이드">
          <div className="setup-tradeoffs-title">갤럭시 · 픽셀 USB 디버깅 4단계 가이드</div>
          <ol className="setup-tradeoffs-list">
            {USB_DEBUGGING_GUIDE_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </div>
      )}

      {missingEnvItems.length > 0 && (
        <div className="setup-tradeoffs" role="region" aria-label="누락 OS 환경변수 1줄 설정 안내">
          <div className="setup-tradeoffs-title">누락 OS 환경변수 1줄 설정 안내 (PowerShell)</div>
          <ul className="setup-tradeoffs-list">
            {missingEnvItems.map((item) => (
              <li key={item.id}>
                <strong>{item.envVar}:</strong>{' '}
                <code className="setup-file-path">
                  {item.envSetupHint ?? `[Environment]::SetEnvironmentVariable("${item.envVar}","<YOUR_KEY>","User")`}
                </code>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(busyAction === 'android-sdk' || busyAction === 'android-emulator') && (
        <div className="alert alert-info" role="status">
          <span className="alert-badge">설치 중</span>
          <div className="row-between">
            <span>
              {busyAction === 'android-sdk' ? 'Android 빌드 도구' : 'Android 에뮬레이터'} 설치를 진행 중입니다… (경과 {elapsedSec}초 · 네트워크 속도에 따라 몇 분 걸릴 수 있습니다)
            </span>
            <button type="button" className="btn btn-sm btn-ghost" onClick={handleCancelAndroidInstall}>
              취소
            </button>
          </div>
        </div>
      )}

      {needs.freeWarmupMcpIds.length > 0 && (
        <div className="setup-action-row">
          <button
            type="button"
            className="btn btn-sm btn-accent"
            disabled={busyAction !== null}
            onClick={() => void handleWarmupAllMcp()}
          >
            {busyAction === 'mcp-warmup' ? '연결 확인 중…' : '⚡ 무료 도구 한 번에 연결 확인'}
          </button>
        </div>
      )}

      {statusMessage && (
        <p className="setup-muted setup-hint" role="status">
          {statusMessage}
        </p>
      )}

      <div className="setup-action-row">
        <button type="button" className="btn btn-sm btn-ghost" onClick={handleDismiss}>
          나중에 설정에서 설치
        </button>
      </div>
    </section>
  );
}
