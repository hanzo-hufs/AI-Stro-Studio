import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { createImeGuard, type ImeGuard } from '../../logic/ime';
import {
  DIRECT_INPUT_MAX, choiceDraftKey, clearChoiceDraft, createChoiceSubmission, getChoiceDraft, normalizeDirectInput, resolveChoiceSendValue, setChoiceDraft,
  type ChoiceSender, type ChoiceSubmission, type UserChoice,
} from '../../logic/user-choice';

/**
 * Head가 `USER-CHOICE` 마커로 낸 결정 카드: 선택지 버튼(세로 목록) + `기타` 직접 입력 칸(TASK-076 / TASK-080, DEC-88).
 * 버튼과 직접 입력은 합쳐서 정확히 한 번만 전송되고(`createChoiceSubmission`), 한쪽을 쓰면 다른 쪽도 잠긴다.
 * 입력 중인 직접 입력 초안은 선택지 내용으로 만든 키로 보관해, 같은 카드가 다른 화면(대화·컨펌함)으로 다시 그려져도 남는다.
 * 작성창(Composer)의 상태는 건드리지 않는다.
 */
export function DirectChoiceCard({ choice, onSend, disabled = false }: { readonly choice: UserChoice; readonly onSend: ChoiceSender; readonly disabled?: boolean }) {
  const inputId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const draftKey = choiceDraftKey(choice);
  const [draft, setDraft] = useState(() => getChoiceDraft(draftKey));
  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;
  const choiceRef = useRef(choice);
  choiceRef.current = choice;
  const submissionRef = useRef<ChoiceSubmission | null>(null);
  if (submissionRef.current === null) submissionRef.current = createChoiceSubmission((value) => onSendRef.current(value), () => choiceRef.current);
  const imeRef = useRef<ImeGuard | null>(null);
  if (imeRef.current === null) imeRef.current = createImeGuard();
  const locked = disabled || selected !== null;
  const canSendDirect = !locked && normalizeDirectInput(draft) !== null;

  const sendDirect = () => {
    if (disabled || !submissionRef.current?.sendDirect(draft)) return;
    clearChoiceDraft(draftKey);
    setSelected('direct');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!imeRef.current?.shouldSubmit({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return;
    e.preventDefault();
    sendDirect();
  };

  return (
    <section className="direct-choice-card" aria-label="직보 선택지">
      <strong>{choice.title}</strong>
      {choice.summary && <p className="small secondary">{choice.summary}</p>}
      <div className="direct-choice-options" role="group" aria-label="선택지">
        {choice.options.map((option) => {
          const sendValue = resolveChoiceSendValue(option);
          return (
            <button
              key={option.id}
              type="button"
              className="btn btn-sm direct-choice-option"
              disabled={locked}
              title={sendValue !== option.label ? sendValue : undefined}
              onClick={() => {
                if (disabled || !submissionRef.current?.sendOption(option)) return;
                clearChoiceDraft(draftKey);
                setSelected(option.id);
              }}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      <div className="direct-choice-input">
        <label className="small secondary direct-choice-input-label" htmlFor={inputId}>기타 (직접 입력)</label>
        <textarea
          id={inputId}
          className="textarea direct-choice-textarea"
          rows={2}
          maxLength={DIRECT_INPUT_MAX}
          placeholder="위 선택지에 없는 안건이나 의견을 입력하세요 — Enter로 전송, Shift+Enter로 줄바꿈"
          aria-label="기타 (직접 입력)"
          value={draft}
          disabled={locked}
          onChange={(e) => {
            setDraft(e.target.value);
            setChoiceDraft(draftKey, e.target.value);
          }}
          onCompositionStart={() => imeRef.current?.compositionStart()}
          onCompositionEnd={() => imeRef.current?.compositionEnd()}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="btn btn-sm btn-accent direct-choice-send" aria-label="직접 입력 전송" disabled={!canSendDirect} onClick={sendDirect}>
          전송
        </button>
      </div>
      {selected && <span className="small muted" role="status">선택을 전송했습니다.</span>}
    </section>
  );
}
