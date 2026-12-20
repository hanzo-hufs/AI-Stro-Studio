import { useEffect, useId, useState } from 'react';
import type { RemoteApprovalProjectChannels, RemoteApprovalSettings } from '../../../../contracts/ipc-channels';

const SNOWFLAKE_RE = /^\d{17,20}$/;

export function DiscordHeadChatSettings({ settings, save, projectId, projectName }: {
  readonly settings: RemoteApprovalSettings;
  readonly save: (settings: RemoteApprovalSettings, message: string) => void;
  readonly projectId?: string;
  readonly projectName?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const channelId = (draft ?? settings.chatChannelId ?? '').trim();
  const invalid = channelId !== '' && !SNOWFLAKE_RE.test(channelId);

  const currentOverride = projectId ? settings.projectChannels?.[projectId] : undefined;
  const [projApprovalDraft, setProjApprovalDraft] = useState<string | null>(null);
  const [projChatDraft, setProjChatDraft] = useState<string | null>(null);

  useEffect(() => {
    setProjApprovalDraft(null);
    setProjChatDraft(null);
  }, [projectId]);

  const projApprovalId = (projApprovalDraft ?? currentOverride?.channelId ?? '').trim();
  const projChatId = (projChatDraft ?? currentOverride?.chatChannelId ?? '').trim();
  const projApprovalInvalid = projApprovalId !== '' && !SNOWFLAKE_RE.test(projApprovalId);
  const projChatInvalid = projChatId !== '' && !SNOWFLAKE_RE.test(projChatId);
  const hasProjectOverride = Boolean(currentOverride?.channelId || currentOverride?.chatChannelId);

  const saveProjectChannels = (nextApproval: string, nextChat: string, okText: string) => {
    if (!projectId) return;
    const nextMap: Record<string, RemoteApprovalProjectChannels> = { ...(settings.projectChannels ?? {}) };
    if (nextApproval === '' && nextChat === '') {
      delete nextMap[projectId];
    } else {
      nextMap[projectId] = {
        ...(nextApproval !== '' ? { channelId: nextApproval } : {}),
        ...(nextChat !== '' ? { chatChannelId: nextChat } : {}),
      };
    }
    const hasAny = Object.keys(nextMap).length > 0;
    save(
      { ...settings, projectChannels: hasAny ? nextMap : undefined },
      okText,
    );
    setProjApprovalDraft(null);
    setProjChatDraft(null);
  };

  return (
    <>
      <label htmlFor={id}>
        <input id={id} type="checkbox" className="check" checked={settings.chatBridgeEnabled === true}
          aria-describedby={id + '-help'}
          onChange={event => save({ ...settings, chatBridgeEnabled: event.target.checked }, '디스코드 Head 대화 설정을 저장했습니다.')} />
        디스코드 실시간 Head 대화
      </label>
      <label htmlFor={id + '-away'}>
        <input id={id + '-away'} type="checkbox" className="check" checked={settings.chatBridgeAwayOnly === true}
          disabled={settings.chatBridgeEnabled !== true}
          onChange={event => save({ ...settings, chatBridgeAwayOnly: event.target.checked }, '자리비움 전용 대화 설정을 저장했습니다.')} />
        자리비움 중에만 디스코드 대화 허용
      </label>
      <p className="small muted">Head가 한쪽에 응답하는 동안 다른 쪽의 입력은 무전기 잠금으로 차단됩니다.</p>
      <p id={id + '-help'} className="small muted">
        허용된 본인 Discord 계정이 비공개 채널에 메시지를 보내면 현재 프로젝트 Head와 실시간으로 대화할 수 있습니다. 치명 행동은 기존 OTP를 유지합니다.
        Discord 개발자 포털에서 봇의 Message Content Intent를 켜세요.
      </p>
      <div className="ins-row">
        <label htmlFor={id + '-channel'}>대화 전용 채널 ID (선택)</label>
        <input id={id + '-channel'} className="input" value={draft ?? settings.chatChannelId ?? ''}
          inputMode="numeric" placeholder="숫자 17~20자리" aria-invalid={invalid}
          aria-describedby={id + '-channel-help'} onChange={event => setDraft(event.target.value)} />
        <button type="button" className="btn btn-sm" disabled={invalid} onClick={() => {
          save({ ...settings, chatChannelId: channelId || undefined }, '대화 채널 설정을 저장했습니다.');
        }}>대화 채널 저장</button>
      </div>
      <p id={id + '-channel-help'} className="small muted">
        {invalid ? '채널 ID는 숫자 17~20자리여야 합니다.' : '비워 두면 컨펌 채널을 함께 사용합니다.'}
      </p>
      {projectId && (
        <div className="project-discord-override" data-testid="project-discord-channels">
          <div className="ins-head">
            <span>이 프로젝트 전용 디스코드 채널{projectName ? ` · ${projectName}` : ''} (선택 · 비워두면 전역 기본 채널 사용)</span>
            {hasProjectOverride && (
              <span className="pill tone-accent">오버라이드 적용 중</span>
            )}
          </div>
          <div className="ins-row">
            <label htmlFor={id + '-proj-approval'}>이 프로젝트 승인 채널 ID</label>
            <input
              id={id + '-proj-approval'}
              className="input"
              value={projApprovalDraft ?? currentOverride?.channelId ?? ''}
              inputMode="numeric"
              placeholder="숫자 17~20자리 (비우면 전역 기본)"
              aria-invalid={projApprovalInvalid}
              onChange={(event) => setProjApprovalDraft(event.target.value)}
            />
          </div>
          <div className="ins-row">
            <label htmlFor={id + '-proj-chat'}>이 프로젝트 실시간 대화 채널 ID</label>
            <input
              id={id + '-proj-chat'}
              className="input"
              value={projChatDraft ?? currentOverride?.chatChannelId ?? ''}
              inputMode="numeric"
              placeholder="숫자 17~20자리 (비우면 승인 채널/전역 기본)"
              aria-invalid={projChatInvalid}
              onChange={(event) => setProjChatDraft(event.target.value)}
            />
          </div>
          {(projApprovalInvalid || projChatInvalid) && (
            <p className="small muted" role="alert">프로젝트 채널 ID는 숫자 17~20자리이거나 비워 두어야 합니다.</p>
          )}
          <div className="row">
            <button
              type="button"
              className="btn btn-sm"
              disabled={projApprovalInvalid || projChatInvalid}
              onClick={() => saveProjectChannels(projApprovalId, projChatId, '이 프로젝트 디스코드 채널 설정을 저장했습니다.')}
            >
              프로젝트 채널 저장
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={!hasProjectOverride && projApprovalId === '' && projChatId === ''}
              onClick={() => saveProjectChannels('', '', '이 프로젝트 디스코드 채널을 전역 기본값으로 초기화했습니다.')}
            >
              전역 기본값 사용(초기화)
            </button>
          </div>
        </div>
      )}
    </>
  );
}
