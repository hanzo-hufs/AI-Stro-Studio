import { useEffect, useState } from 'react';
import type { DriveBackupSettings, IpcInvokeMap } from '../../../../contracts/ipc-channels';
import { useIpc, useIsRemoteIpc } from '../../data/bridge';

export const DRIVE_BACKUP_DEFAULTS: DriveBackupSettings = { enabled: false, mode: 'local-folder', minFileSizeMb: 10 };
const tokenFields = [
  ['accessToken', 'Access Token'], ['refreshToken', 'Refresh Token'],
  ['clientId', 'Client ID'], ['clientSecret', 'Client Secret'],
] as const;
type TokenFields = IpcInvokeMap['drive-backup:set-google-token']['request'];

export function DriveBackupPanel({ activeProjectId, settings, save, embedded = false }: {
  readonly activeProjectId: string | null | undefined;
  readonly settings?: DriveBackupSettings;
  readonly save: (settings: DriveBackupSettings) => Promise<string | null>;
  /** 실험실 카드 안에 넣을 때 true — 카드·제목·활성화 체크박스는 바깥 카드가 맡는다. */
  readonly embedded?: boolean;
}) {
  const config = settings ?? DRIVE_BACKUP_DEFAULTS;
  const [draft, setDraft] = useState(config);
  const [size, setSize] = useState(String(config.minFileSizeMb));
  const [dirty, setDirty] = useState(false);
  const [tokens, setTokens] = useState<TokenFields>({});
  const [history, setHistory] = useState<IpcInvokeMap['drive-backup:list']['response'] | null>(null);
  const [scan, setScan] = useState<IpcInvokeMap['drive-backup:scan']['response'] | null>(null);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const ipc = useIpc();
  // TASK-679: 폴더 선택과 토큰 저장·삭제는 메인 PC 전용.
  const isRemote = useIsRemoteIpc();

  useEffect(() => {
    if (dirty) return;
    setDraft(config);
    setSize(String(config.minFileSizeMb));
  }, [dirty, config.enabled, config.mode, config.minFileSizeMb, config.localFolderPath, config.googleDriveFolderId]);

  const updateDraft = (next: DriveBackupSettings) => {
    setDirty(true);
    setDraft(next);
  };
  const updateSize = (next: string) => {
    setDirty(true);
    setSize(next);
  };

  useEffect(() => {
    if (!ipc || !activeProjectId) return;
    let current = true;
    setHistory(null);
    void ipc.invoke('drive-backup:list', { projectId: activeProjectId }).then(result => {
      if (current) setHistory(result);
    }).catch(() => {
      if (current) setMessage('백업 이력을 불러오지 못했습니다.');
    });
    return () => { current = false; };
  }, [ipc, activeProjectId, config.mode, config.localFolderPath, config.googleDriveFolderId, revision]);

  async function perform(action: () => Promise<string>) {
    setBusy(true);
    setMessage('');
    try { setMessage(await action()); }
    catch { setMessage('요청을 처리하지 못했습니다.'); }
    finally { setBusy(false); }
  }

  const minFileSizeMb = Number(size);
  const validSize = Number.isInteger(minFileSizeMb) && minFileSizeMb >= 1 && minFileSizeMb <= 10_240;
  const localFolderPath = draft.localFolderPath?.trim() || undefined;
  const googleDriveFolderId = draft.googleDriveFolderId?.trim() || undefined;
  // embedded에서는 바깥 토글이 enabled의 정본이라 초안 값을 쓰지 않는다.
  const enabled = embedded ? config.enabled : draft.enabled;
  const hasChanges = config.enabled !== enabled || config.mode !== draft.mode
    || config.minFileSizeMb !== minFileSizeMb || config.localFolderPath !== localFolderPath
    || config.googleDriveFolderId !== googleDriveFolderId;

  return (
    <div className={embedded ? undefined : 'card'}>
      {!embedded && <h3>대용량 파일 드라이브 백업</h3>}
      <fieldset disabled={busy}>
        {!embedded && (
          <label><input type="checkbox" className="check" checked={draft.enabled}
            onChange={event => updateDraft({ ...draft, enabled: event.target.checked })} /> 백업 활성화</label>
        )}
        <div className="ins-row">
          <label>백업 모드 <select className="input" value={draft.mode}
            onChange={event => updateDraft({ ...draft, mode: event.target.value === 'google-drive' ? 'google-drive' : 'local-folder' })}>
            <option value="local-folder">PC 드라이브 폴더 (Google Drive Desktop·OneDrive·NAS)</option>
            <option value="google-drive">Google Drive API v3</option>
          </select></label>
        </div>
        {draft.mode === 'local-folder' ? (
          <div className="ins-row">
            <label>로컬 드라이브 폴더 <input className="input" value={draft.localFolderPath ?? ''}
              onChange={event => updateDraft({ ...draft, localFolderPath: event.target.value })} /></label>
            <button type="button" className="btn btn-sm" disabled={!ipc || isRemote} onClick={() => ipc && void perform(async () => {
              const result = await ipc.invoke('project:pick-dir', { defaultPath: localFolderPath });
              if (!result.canceled && result.dirPath) updateDraft({ ...draft, localFolderPath: result.dirPath });
              return '';
            })}>폴더 찾아보기</button>
          </div>
        ) : (
          <div>
            <label>대상 폴더 ID (선택) <input className="input" value={draft.googleDriveFolderId ?? ''}
              onChange={event => updateDraft({ ...draft, googleDriveFolderId: event.target.value })} /></label>
            <p><span className="pill">{history === null ? '토큰 보유 상태 확인 대기'
              : !history.encryptionAvailable ? '암호화 저장소 사용 불가'
              : history.hasGoogleToken ? '암호화 토큰 저장됨' : '저장된 토큰 없음'}</span></p>
            {tokenFields.map(([field, label]) => (
              <div key={field} className="ins-row">
                <label>{label} <input className="input" type="password" autoComplete="off" value={tokens[field] ?? ''}
                  onChange={event => setTokens({ ...tokens, [field]: event.target.value })} /></label>
              </div>
            ))}
            <button type="button" className="btn btn-sm" disabled={!ipc || isRemote || history?.encryptionAvailable === false}
              onClick={() => ipc && void perform(async () => {
                const request = {
                  accessToken: tokens.accessToken?.trim() || undefined,
                  refreshToken: tokens.refreshToken?.trim() || undefined,
                  clientId: tokens.clientId?.trim() || undefined,
                  clientSecret: tokens.clientSecret?.trim() || undefined,
                };
                setTokens({});
                const result = await ipc.invoke('drive-backup:set-google-token', request);
                setRevision(value => value + 1);
                return result.error ?? '토큰을 암호화 저장했습니다.';
              })}>토큰 암호화 저장</button>
            <button type="button" className="btn btn-sm" disabled={!ipc || isRemote || history?.hasGoogleToken === false}
              onClick={() => ipc && void perform(async () => {
                const result = await ipc.invoke('drive-backup:clear-google-token', {});
                setRevision(value => value + 1);
                return result.ok ? '토큰을 삭제했습니다.' : '토큰을 삭제하지 못했습니다.';
              })}>토큰 삭제</button>
          </div>
        )}
        {isRemote && <p className="small muted">폴더 선택과 토큰 저장·삭제는 메인 PC에서만 할 수 있습니다.</p>}
        <div className="ins-row">
          <label>최소 크기 (MB) <input className="input" type="number" min={1} max={10_240} value={size}
            aria-invalid={!validSize} onChange={event => updateSize(event.target.value)} /></label>
          <button type="button" className="btn btn-sm" disabled={!validSize || !hasChanges} onClick={() => void perform(async () => {
            const error = await save({ ...draft, enabled, minFileSizeMb, localFolderPath, googleDriveFolderId });
            if (error !== null) return error;
            setDirty(false);
            setScan(null);
            setSelected([]);
            return '백업 설정을 저장했습니다.';
          })}>백업 설정 저장</button>
        </div>
        {activeProjectId ? (
          <>
            <button type="button" className="btn btn-sm" disabled={!ipc || hasChanges}
              onClick={() => ipc && void perform(async () => {
                setScan(null);
                setSelected([]);
                const result = await ipc.invoke('drive-backup:scan', { projectId: activeProjectId });
                setScan(result);
                return result.error ?? `대용량 파일 ${result.files.length}개를 찾았습니다.`;
              })}>대용량 파일 스캔</button>
            {scan?.ok && (
              <>
                <p><span className="pill">비밀 파일 자동 제외 {scan.skippedSecrets}건</span></p>
                <ul>
                  {scan.files.map(file => (
                    <li key={file.relativePath}><label>
                      <input type="checkbox" className="check" checked={selected.includes(file.relativePath)}
                        disabled={selected.length >= 128 && !selected.includes(file.relativePath)}
                        onChange={event => setSelected(event.target.checked ? [...selected, file.relativePath]
                          : selected.filter(item => item !== file.relativePath))} />
                      {file.relativePath} ({(file.sizeBytes / 1024 ** 2).toFixed(2)} MB)
                    </label></li>
                  ))}
                </ul>
                <button type="button" className="btn btn-sm" disabled={!ipc || !config.enabled || hasChanges || selected.length === 0}
                  onClick={() => ipc && void perform(async () => {
                    const result = await ipc.invoke('drive-backup:run', { projectId: activeProjectId, relativePaths: selected });
                    if (result.ok) setRevision(value => value + 1);
                    return result.error ?? `${result.backedUpCount}개 파일을 백업했습니다.`;
                  })}>선택 파일 백업</button>
              </>
            )}
            <h4>최근 백업 이력</h4>
            {history && !history.ok && <p className="small muted">{history.error}</p>}
            {history?.ok && history.records.length === 0 && <p className="small muted">백업 이력이 없습니다.</p>}
            {history?.records.slice(0, 10).map(record => (
              <div key={record.backupId}>
                <p>{new Date(record.createdAt).toLocaleString('ko-KR')} · {record.targetSummary}</p>
                <ul>{record.files.map(file => (
                  <li key={file.relativePath}>
                    {file.relativePath}{' '}
                    <button type="button" className="btn btn-sm" disabled={!ipc || !config.enabled || hasChanges}
                      onClick={() => ipc && void perform(async () => {
                        const result = await ipc.invoke('drive-backup:restore', {
                          projectId: activeProjectId, backupId: record.backupId, relativePath: file.relativePath,
                        });
                        return result.error ?? '파일을 복원했습니다.';
                      })}>복원</button>
                  </li>
                ))}</ul>
              </div>
            ))}
          </>
        ) : <p className="small muted">파일을 스캔하거나 백업 이력을 보려면 프로젝트를 열어 주세요.</p>}
      </fieldset>
      <p role="status" className="small">{message}</p>
    </div>
  );
}
