/**
 * 프로젝트 불러오기 3단계 안전 흐름(TASK-656 · DEC-643): ① 파일·위험검사 → ② 복원 위치·충돌 확인 → ③ 복원 실행.
 * PC 로컬 전용(`project:import-*`는 LOCAL_ONLY). 판단은 logic/project-transfer.ts, 마법사 패널은 ProjectWizard가 감싼다.
 */

import { useEffect, useRef, useState } from 'react';
import type { AiStroIpcBridge } from '../../../../contracts/ipc-channels';
import { CLI_LABEL, errorText, type ProjectRecord, type ProjectTransferProgress } from '../../data/bridge';
import { pctClass } from '../../logic/gauge';
import type { QuotaSnapshots } from '../../logic/quota';
import {
  FALLBACK_APP_VERSION,
  defaultImportNames,
  evaluateBundleVersionCompat,
  formatTransferBytes,
  importInspectBlockReason,
  importTargetBlockReason,
  joinDestination,
  markImportedProject,
  transferPhaseLabel,
  type ImportInspection,
} from '../../logic/project-transfer';
import { detectCloudPath } from '../../logic/wizard';

export const IMPORT_STEPS = [
  { label: '파일 · 위험검사', desc: '위험 · 버전 검사' },
  { label: '복원 위치 · 충돌 확인', desc: '폴더 · 이름' },
  { label: '복원 실행', desc: '진행 · 입장' },
] as const;

interface Props {
  readonly ipc: AiStroIpcBridge | null;
  readonly onBack: () => void;
  readonly onSelectExistingFolder?: () => void;
  readonly onImported: (project: ProjectRecord) => void;
  /** 복원 중에는 마법사 닫기·Esc를 막는다. */
  readonly onBusyChange: (busy: boolean) => void;
  /** 복원 중 [취소] 버튼 클릭 시 추가 취소 처리(선택). */
  readonly onCancelImport?: () => void;
  /** 이 PC의 CLI 설치·로그인 상태(부서 배지 미설치·로그인 필요 경고용). */
  readonly quota?: QuotaSnapshots | null;
  /** 전역 설정의 기본 프로젝트 저장 폴더(빈 문자열·미전달 시 'C:\\Dev' 폴백). */
  readonly defaultProjectsDir?: string;
}

export function ProjectImportFlow({
  ipc,
  onBack,
  onSelectExistingFolder,
  onImported,
  onBusyChange,
  onCancelImport,
  quota = null,
  defaultProjectsDir,
}: Props) {
  const [step, setStep] = useState(1);
  const [archivePath, setArchivePath] = useState('');
  const [inspection, setInspection] = useState<ImportInspection | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [appVersion, setAppVersion] = useState(FALLBACK_APP_VERSION);
  const [destParentDir, setDestParentDir] = useState(() => (defaultProjectsDir ?? '').trim() || 'C:\\Dev');
  const [folderName, setFolderName] = useState('');
  const [projectName, setProjectName] = useState('');
  const [progress, setProgress] = useState<ProjectTransferProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canceledRef = useRef(false);

  useEffect(() => {
    if (ipc === null) return;
    let alive = true;
    void ipc.invoke('app:update-state', {}).then(({ state }) => {
      if (alive && state.currentVersion && state.currentVersion !== '0.0.0') setAppVersion(state.currentVersion);
    }).catch(() => {
      // 조회 실패 시 FALLBACK_APP_VERSION 기준으로 비교한다.
    });
    return () => { alive = false; };
  }, [ipc]);

  useEffect(() => {
    if (ipc === null) return;
    return ipc.on('project:transfer-progress', (next) => {
      if (next.op === 'import') setProgress(next);
    });
  }, [ipc]);

  const manifest = inspection?.ok ? inspection.manifest : undefined;
  const inspectBlock = importInspectBlockReason(inspection);
  const targetBlock = importTargetBlockReason({ destParentDir, folderName, projectName });
  const destination = joinDestination(destParentDir, folderName);
  const cloud = detectCloudPath(destination);
  const compat = manifest ? evaluateBundleVersionCompat(manifest.appVersion, appVersion) : null;

  const pickFile = async () => {
    if (ipc === null) return;
    setError(null);
    try {
      const picked = await ipc.invoke('project:import-pick-file', {});
      if (picked.canceled || !picked.filePath) return;
      setArchivePath(picked.filePath);
      setInspection(null);
      setInspecting(true);
      const result = await ipc.invoke('project:import-inspect', { archivePath: picked.filePath });
      setInspection(result);
      if (result.ok) {
        const names = defaultImportNames(result);
        setFolderName(names.folderName);
        setProjectName(names.projectName);
      }
    } catch (e) {
      setInspection({ ok: false, error: errorText(e) });
    } finally {
      setInspecting(false);
    }
  };

  const pickParent = async () => {
    if (ipc === null) return;
    try {
      const r = await ipc.invoke('project:pick-dir', { defaultPath: destParentDir });
      if (!r.canceled && r.dirPath) setDestParentDir(r.dirPath);
    } catch (e) {
      setError(`폴더 선택 실패: ${errorText(e)}`);
    }
  };

  const runImport = async () => {
    if (ipc === null || busy || inspectBlock !== null || targetBlock !== null) return;
    canceledRef.current = false;
    setError(null);
    setProgress(null);
    setBusy(true);
    onBusyChange(true);
    let restored: ProjectRecord | null = null;
    try {
      const r = await ipc.invoke('project:import', {
        archivePath,
        destParentDir: destParentDir.trim(),
        folderName,
        projectName: projectName.trim(),
      });
      if (canceledRef.current) return;
      if (r.ok && r.project) restored = r.project;
      else setError(`불러오기 실패: ${r.error ?? '사유 미상'}`);
    } catch (e) {
      if (!canceledRef.current) setError(`불러오기 실패: ${errorText(e)}`);
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
    if (restored !== null && !canceledRef.current) {
      markImportedProject(restored.id);
      onImported(restored);
    }
  };

  const cancelImport = () => {
    if (!busy) return;
    canceledRef.current = true;
    onCancelImport?.();
    setBusy(false);
    onBusyChange(false);
    setError('복원 취소를 요청했습니다.');
  };

  const roleStatusWarning = (cli: keyof typeof CLI_LABEL): 'uninstalled' | 'login' | null => {
    const snap = quota?.[cli];
    if (!snap) return null;
    if (snap.installed === false) return 'uninstalled';
    if (snap.loggedIn === false) return 'login';
    return null;
  };
  const hasRoleCliWarning = manifest !== undefined && manifest.rolesSummary.some((r) => roleStatusWarning(r.cli) !== null);

  const reachable = (n: number) => !busy && (n === 1 || (inspectBlock === null && (n === 2 || targetBlock === null)));

  return (
    <>
      <nav className="stepper stepper-3" aria-label="불러오기 단계">
        {IMPORT_STEPS.map((s, i) => (
          <button key={s.label} type="button" aria-current={step === i + 1 ? 'step' : undefined} className={`step-tab${step === i + 1 ? ' active' : ''}`} disabled={!reachable(i + 1)} onClick={() => setStep(i + 1)}>
            <span className="step-num">{i + 1}</span>
            <span>
              <span className="step-label">{s.label}</span>
              <br />
              <span className="step-desc">{s.desc}</span>
            </span>
          </button>
        ))}
      </nav>

      <div className="panel-body">
        {step === 1 && (
          <>
            <div className="grid-2" aria-label="불러오기 방식 안내">
              <button type="button" className="select-card selected" aria-pressed={true}>
                <span className="select-card-title">내보낸 파일(.aistro.zip)</span>
                <span className="select-card-desc">다른 PC에서 내보낸 압축 파일로 대화·부서·산출물을 복원합니다.</span>
              </button>
              <button type="button" className="select-card" aria-pressed={false} onClick={() => (onSelectExistingFolder ?? onBack)()}>
                <span className="select-card-title">내 PC의 기존 폴더</span>
                <span className="select-card-desc">이미 PC에 있는 폴더를 열려면 새 프로젝트 화면에서 해당 폴더를 선택하세요.</span>
              </button>
            </div>
            <div className="row">
              <button type="button" className="btn btn-accent" disabled={ipc === null || inspecting} onClick={() => void pickFile()}>
                압축 파일 선택
              </button>
              <span className="mono small selectable transfer-path">{archivePath || 'AI-Stro에서 내보낸 .aistro.zip 파일'}</span>
            </div>
            {inspecting && (
              <div className="alert alert-info" role="status">
                <span className="alert-badge">검사</span>
                <span>경로·링크·매니페스트를 검사하고 있습니다…</span>
              </div>
            )}
            {inspection !== null && manifest === undefined && (
              <div className="alert alert-err" role="alert">
                <span className="alert-badge">차단</span>
                <span className="selectable">{inspectBlock}</span>
              </div>
            )}
            {manifest !== undefined && compat !== null && (
              <>
                <div className="alert alert-ok" role="status">
                  <span className="alert-badge">안전</span>
                  <span>안전 · 경로 탈출/링크 없음 · 매니페스트 검증 완료</span>
                </div>
                <div className={`alert ${compat.status === 'compatible' ? 'alert-ok' : 'alert-warn'}`} role="status">
                  <span className="alert-badge">{compat.label}</span>
                  <span>{compat.detail}</span>
                </div>
                <div className="card stack" aria-label="번들 요약">
                  <strong>{manifest.projectName}</strong>
                  <dl className="transfer-summary">
                    <dt>내보낸 시각</dt>
                    <dd>{new Date(manifest.exportedAt).toLocaleString('ko-KR')}</dd>
                    <dt>대화 수</dt>
                    <dd>{manifest.chatMessageCount}개</dd>
                    <dt>첨부 수</dt>
                    <dd>{manifest.attachmentCount}개</dd>
                    <dt>Git</dt>
                    <dd>{manifest.hasGit ? '포함' : '없음'}</dd>
                    <dt>압축 크기</dt>
                    <dd>{formatTransferBytes(inspection?.archiveSizeBytes)}</dd>
                    <dt>파일 수</dt>
                    <dd>{inspection?.entryCount ?? '알 수 없음'}</dd>
                  </dl>
                  <div className="row row-wrap" aria-label="부서 · AI 구성">
                    {manifest.rolesSummary.length === 0 && <span className="small muted">부서 구성 없음</span>}
                    {manifest.rolesSummary.map((role, i) => {
                      const warn = roleStatusWarning(role.cli);
                      return (
                        <span className={`pill ${warn !== null ? 'tone-warn' : 'tone-muted'}`} key={i}>
                          {role.rank} · {role.dept} · {CLI_LABEL[role.cli]}
                          {warn === 'uninstalled' ? ' · 이 PC 미설치' : warn === 'login' ? ' · 로그인 필요' : ''}
                        </span>
                      );
                    })}
                  </div>
                </div>
                {hasRoleCliWarning && (
                  <div className="alert alert-warn" role="status">
                    <span className="alert-badge">AI 준비</span>
                    <span>일부 부서의 AI가 이 PC에 설치되지 않았거나 로그인이 필요합니다. 불러온 뒤 설정 도우미에서 설치·로그인해 주세요.</span>
                  </div>
                )}
                {inspection?.nameConflict === true && (
                  <div className="alert alert-warn" role="status">
                    <span className="alert-badge">이름</span>
                    <span>현재 목록에 같은 이름이 있어 다음 단계에서 새 이름으로 자동 구분됩니다.</span>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {step === 2 && (
          <>
            <div>
              <label className="label" htmlFor="imp-parent">
                복원할 상위 폴더
              </label>
              <div className="row">
                <input id="imp-parent" className="input" value={destParentDir} onChange={(e) => setDestParentDir(e.target.value)} />
                <button type="button" className="btn" disabled={ipc === null} onClick={() => void pickParent()}>
                  폴더 선택
                </button>
              </div>
            </div>
            <div className="grid-2">
              <div>
                <label className="label" htmlFor="imp-folder">
                  생성할 폴더 이름
                </label>
                <input id="imp-folder" className="input" value={folderName} onChange={(e) => setFolderName(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="imp-name">
                  프로젝트 표시 이름
                </label>
                <input id="imp-name" className="input" value={projectName} onChange={(e) => setProjectName(e.target.value)} />
              </div>
            </div>
            <p className="small muted">
              복원 경로 <span className="mono selectable transfer-path">{destination}</span>
              <br />
              비어 있지 않은 기존 폴더는 덮어쓰지 않고 차단 · 원본과 독립된 ID로 격리 복원
            </p>
            {targetBlock !== null ? (
              <div className="alert alert-err" role="alert">
                <span className="alert-badge">차단</span>
                <span>{targetBlock}</span>
              </div>
            ) : cloud ? (
              <div className="alert alert-warn" role="alert">
                <span className="alert-badge">경고</span>
                <span>클라우드 동기화 폴더입니다. 병렬 AI 작업 중 파일 잠금·충돌 사본이 생길 수 있으니 C:\Dev 같은 로컬 경로를 권장합니다.</span>
              </div>
            ) : (
              <div className="alert alert-ok">
                <span className="alert-badge">안전</span>
                <span>로컬 비동기화 경로입니다.</span>
              </div>
            )}
          </>
        )}

        {step === 3 && (
          <>
            <p className="small secondary">
              <strong>{projectName}</strong> 프로젝트를 <span className="mono selectable transfer-path">{destination}</span>에 복원합니다. 완료되면 Set-UP 없이 바로 지휘실로 입장합니다.
            </p>
            {progress !== null && (
              <div className="stack" role="status">
                <div className="row-between">
                  <strong>{transferPhaseLabel(progress.phase)}</strong>
                  <span className="mono">{progress.percent}%</span>
                </div>
                <div className="track" role="progressbar" aria-label="불러오기 진행률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
                  <span className={`fill-progress ${pctClass(progress.percent)}`} />
                </div>
                <span className="small muted">{progress.detail}</span>
              </div>
            )}
          </>
        )}

        {error !== null && (
          <div className="alert alert-err" role="alert">
            <span className="alert-badge">오류</span>
            <span className="selectable">{error}</span>
          </div>
        )}
      </div>

      <div className="panel-foot">
        <span className="small muted">
          단계 {step} / 3 · {IMPORT_STEPS[step - 1]?.label}
        </span>
        <div className="row">
          {busy && step === 3 && (
            <button type="button" className="btn btn-ghost" onClick={cancelImport}>
              취소
            </button>
          )}
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => (step === 1 ? onBack() : setStep(step - 1))}>
            이전
          </button>
          {step < 3 ? (
            <button type="button" className="btn btn-accent" disabled={!reachable(step + 1) || inspecting} onClick={() => setStep(step + 1)}>
              다음 단계 →
            </button>
          ) : (
            <button type="button" className="btn btn-accent" disabled={busy || ipc === null || inspectBlock !== null || targetBlock !== null} onClick={() => void runImport()}>
              {busy ? '불러오는 중…' : '불러오기 실행'}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
