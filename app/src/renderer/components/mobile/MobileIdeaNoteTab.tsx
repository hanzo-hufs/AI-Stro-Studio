/**
 * TASK-639: 모바일 `노트` 탭 — 아이디어 노트 시작 버튼과 보관된 아이디어 모음집 (`DEC-33` 인라인 스타일 0건)
 */
import type { VoiceBrainstormMode } from '../../logic/voice-brainstorm/types';
import { VoiceIdeaInboxPanel } from '../voice/VoiceIdeaInboxDrawer';
import type { MobileVoiceInbox } from './MobileShell';

export function MobileIdeaNoteTab({
  inbox,
  connected,
  readonly,
}: {
  readonly inbox: MobileVoiceInbox;
  readonly connected: boolean;
  readonly readonly: boolean;
}) {
  const start = (mode: VoiceBrainstormMode) => (inbox.onStartMode ?? inbox.onNewMemo)(mode);
  return (
    <div className="mobile-note-tab">
      <section className="mobile-note-start" aria-label="아이디어 노트 시작">
        <h2 className="mobile-note-title">아이디어 노트</h2>
        <p className="mobile-note-hint">
          {connected
            ? '말로 아이디어를 풀면 정리해서 Head에게 보내거나 모음집에 보관합니다.'
            : '집 PC 연결이 끊겨 있습니다. 음성 메모를 기록해 모음집에 보관할 수 있습니다.'}
        </p>
        <button type="button" className="mobile-voice-memo-btn" data-action="note-conversational" onClick={() => start('conversational')}>
          🗣️ 대화형 정리 시작
        </button>
        <button type="button" className="mobile-voice-memo-btn" data-action="note-dictation" onClick={() => start('dictation')}>
          {connected ? '🎙️ 자유 받아쓰기 시작' : '🎙️ 오프라인 음성 메모 기록'}
        </button>
      </section>
      <VoiceIdeaInboxPanel
        ideas={inbox.ideas}
        connected={connected}
        readonly={readonly}
        targetProjectName={inbox.targetProjectName}
        onSendSelected={inbox.onSendSelected}
        onUpdateIdea={inbox.onUpdateIdea}
        onDeleteIdea={inbox.onDeleteIdea}
      />
    </div>
  );
}
