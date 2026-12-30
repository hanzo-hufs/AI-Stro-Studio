import { useEffect, useId, useRef, useState } from 'react';
import type { OfflineVoiceIdeaItem } from '../../logic/voice-brainstorm/idea-inbox';
import type { VoiceStructuredDraft } from '../../logic/voice-brainstorm/types';
import { registerAndroidBackHandler } from '../../remote/android-back';
import '../../styles/v22-voice-idea-inbox.css';

export interface VoiceIdeaReconnectBannerProps {
  count: number;
  connected: boolean;
  readonly?: boolean;
  sending?: boolean;
  dismissed?: boolean;
  onSendAll: () => void | Promise<void>;
  onOpenInbox: () => void;
  onDismiss: () => void;
}

export function VoiceIdeaReconnectBanner(props: VoiceIdeaReconnectBannerProps) {
  const { count, connected, dismissed } = props;
  if (!connected || count <= 0 || dismissed) return null;
  return <ReconnectActions {...props} />;
}

function ReconnectActions(props: VoiceIdeaReconnectBannerProps) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const locked = props.readonly || props.sending || sending;

  async function sendAll() {
    if (locked || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setFailed(false);
    try {
      await props.onSendAll();
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return (
    <section className="voice-idea-inbox voice-idea-inbox--banner" aria-label="음성 아이디어 재연결 알림">
      <strong role="status">📥 보관된 음성 아이디어 {props.count}건이 있습니다</strong>
      {props.readonly && <p>읽기 전용 연결에서는 보관함을 열람할 수 있습니다.</p>}
      {failed && <p role="alert">Head에 보내지 못했습니다. 다시 시도해 주세요.</p>}
      <div className="voice-idea-inbox__actions">
        <button className="voice-idea-inbox__primary" type="button" disabled={locked} onClick={sendAll}>모두 Head에 보내기</button>
        <button type="button" onClick={props.onOpenInbox}>골라 보내기</button>
        <button type="button" onClick={props.onDismiss}>닫기</button>
      </div>
    </section>
  );
}

export interface VoiceIdeaInboxDrawerProps {
  open: boolean;
  ideas: readonly OfflineVoiceIdeaItem[];
  connected: boolean;
  readonly?: boolean;
  targetProjectName?: string;
  onClose: () => void;
  onSendSelected: (items: readonly OfflineVoiceIdeaItem[]) => Promise<void> | void;
  onUpdateIdea: (id: string, nextDraft: VoiceStructuredDraft) => void;
  onDeleteIdea: (id: string) => void;
  onNewVoiceMemo?: () => void;
}

export function VoiceIdeaInboxDrawer(props: VoiceIdeaInboxDrawerProps) {
  if (!props.open) return null;
  return <OpenInbox {...props} />;
}

/** `노트` 탭처럼 화면 안에 그대로 펼치는 모음집(대화상자·뒤로가기 등록 없음). */
export function VoiceIdeaInboxPanel(props: Omit<VoiceIdeaInboxDrawerProps, 'open' | 'onClose' | 'onNewVoiceMemo'>) {
  return <OpenInbox {...props} open inline onClose={() => undefined} />;
}

function OpenInbox(props: VoiceIdeaInboxDrawerProps & { readonly inline?: boolean }) {
  const { inline = false, ideas, connected, targetProjectName, onClose, onNewVoiceMemo } = props;
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  const inFlight = useRef(false);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set());
  const [editor, setEditor] = useState<{ id: string; draft: VoiceStructuredDraft; featuresText: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const selected = ideas.filter(({ id }) => !excluded.has(id));
  const allSelected = ideas.length > 0 && selected.length === ideas.length;
  const sendLocked = sending || !connected || props.readonly || selected.length === 0;

  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (inline) return undefined;
    const element = dialog.current;
    element?.showModal();
    const unregister = registerAndroidBackHandler(() => {
      close.current();
      return true;
    });
    return () => {
      unregister();
      element?.close();
    };
  }, [inline]);

  function toggleIdea(id: string, checked: boolean) {
    setExcluded((previous) => {
      const next = new Set(previous);
      if (checked) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function changeDraft(patch: Partial<VoiceStructuredDraft>) {
    setEditor((previous) => previous && { ...previous, draft: { ...previous.draft, ...patch } });
  }

  function saveDraft(id: string, draft: VoiceStructuredDraft) {
    setError('');
    try {
      props.onUpdateIdea(id, draft);
      setEditor(null);
    } catch {
      setError('수정 내용을 저장하지 못했습니다. 다시 시도해 주세요.');
    }
  }

  function deleteIdea(id: string) {
    setError('');
    try {
      props.onDeleteIdea(id);
      if (editor?.id === id) setEditor(null);
    } catch {
      setError('아이디어를 삭제하지 못했습니다. 다시 시도해 주세요.');
    }
  }

  async function sendSelected() {
    if (sendLocked || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError('');
    try {
      await props.onSendSelected(selected);
    } catch {
      setError('Head에 보내지 못했습니다. 선택한 아이디어를 다시 보낼 수 있습니다.');
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const content = (
    <>
      <header className="voice-idea-inbox__header">
        <h2 id={titleId}>아이디어 모음집</h2>
        {!inline && <button type="button" onClick={onClose}>닫기</button>}
      </header>
      <div className="voice-idea-inbox__body">
        {ideas.length === 0 ? <p>보관된 음성 아이디어가 없습니다.</p> : (
          <>
            <button type="button" disabled={sending} onClick={() => setExcluded(new Set(allSelected ? ideas.map(({ id }) => id) : []))}>
              {allSelected ? '전체 선택 해제' : '전체 선택'}
            </button>
            <ul className="voice-idea-inbox__list">
              {ideas.map(({ id, createdAtMs, variant, draft }) => {
                const title = draft.title.trim() || '제목 없는 아이디어';
                const time = new Date(createdAtMs);
                const preview = variant === 'raw' ? draft.rawTranscript : draft.goal || draft.features[0] || draft.rawTranscript;
                const editing = editor?.id === id ? editor : null;
                return (
                  <li key={id} className="voice-idea-inbox__item">
                    <label className="voice-idea-inbox__selection">
                      <input type="checkbox" checked={!excluded.has(id)} disabled={sending} onChange={(event) => toggleIdea(id, event.currentTarget.checked)} />
                      <strong>{title}</strong>
                    </label>
                    <div className="voice-idea-inbox__meta">
                      <span>{variant === 'structured' ? '정리본' : '원문'}</span>
                      <time dateTime={time.toISOString()}>{time.toLocaleString('ko-KR')}</time>
                    </div>
                    {preview && <p className="voice-idea-inbox__preview">{preview}</p>}
                    {editing && (
                      <fieldset className="voice-idea-inbox__editor" disabled={sending} aria-label="아이디어 편집">
                        <label>제목<input value={editing.draft.title} onChange={(event) => changeDraft({ title: event.currentTarget.value })} /></label>
                        <label>핵심 목표<textarea value={editing.draft.goal} onChange={(event) => changeDraft({ goal: event.currentTarget.value })} /></label>
                        <label>
                          주요 기능 (한 줄에 하나)
                          <textarea value={editing.featuresText} onChange={(event) => {
                            const featuresText = event.currentTarget.value;
                            setEditor((previous) => previous && { ...previous, featuresText });
                          }} />
                        </label>
                        <label>원문<textarea value={editing.draft.rawTranscript} onChange={(event) => changeDraft({ rawTranscript: event.currentTarget.value })} /></label>
                        <div className="voice-idea-inbox__actions">
                          <button type="button" onClick={() => saveDraft(id, {
                            ...editing.draft,
                            features: editing.featuresText.split('\n').map((line) => line.trim()).filter(Boolean),
                          })}>저장</button>
                          <button type="button" onClick={() => setEditor(null)}>취소</button>
                        </div>
                      </fieldset>
                    )}
                    <div className="voice-idea-inbox__actions">
                      {!editing && <button type="button" disabled={sending} onClick={() => setEditor({ id, draft, featuresText: draft.features.join('\n') })}>수정</button>}
                      <button type="button" disabled={sending} onClick={() => deleteIdea(id)}>삭제</button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
      <footer className="voice-idea-inbox__footer">
        {targetProjectName && <p>대상 프로젝트 · {targetProjectName}</p>}
        {!connected && <p>집 PC에 연결되면 Head에 보낼 수 있습니다</p>}
        {connected && props.readonly && <p>읽기 전용 연결에서는 Head에 보낼 수 없습니다.</p>}
        {error && <p role="alert">{error}</p>}
        <div className="voice-idea-inbox__actions">
          <button className="voice-idea-inbox__primary" type="button" disabled={sendLocked} onClick={sendSelected}>
            선택한 {selected.length}건 Head에 보내기
          </button>
          {onNewVoiceMemo && <button type="button" onClick={onNewVoiceMemo}>+ 새 음성 메모</button>}
        </div>
      </footer>
    </>
  );

  if (inline) {
    return (
      <section className="voice-idea-inbox voice-idea-inbox--inline" aria-labelledby={titleId}>
        {content}
      </section>
    );
  }
  return (
    <dialog
      ref={dialog}
      className="voice-idea-inbox voice-idea-inbox--drawer"
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      {content}
    </dialog>
  );
}
