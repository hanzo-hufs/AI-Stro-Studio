import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import type { StagedAttachment, StageImageInput } from '../../data/useStudio';
import { createImeGuard, type ImeGuard } from '../../logic/ime';
import { composeFeedbackText, FEEDBACK_MAX_IMAGES, FEEDBACK_MAX_ITEMS, FEEDBACK_TEXT_MAX, type FeedbackMarker } from '../../logic/feedback-marker';

interface FeedbackItem {
  readonly number: number;
  readonly text: string;
  readonly attachments: readonly StagedAttachment[];
}

interface Props {
  readonly feedback: FeedbackMarker;
  readonly draftKey: string;
  readonly alreadySent?: boolean;
  readonly disabled?: boolean;
  readonly onSend: (text: string, attachments?: readonly StagedAttachment[]) => boolean;
  readonly onStageImage: (input: StageImageInput) => Promise<{ readonly ok: boolean; readonly path: string | null; readonly error: string | null }>;
}

const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const draftStore = new Map<string, readonly FeedbackItem[]>();
const sentDraftKeys = new Set<string>();

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('이미지 읽기에 실패했습니다.'));
    reader.readAsDataURL(file);
  });
}

function normalizeMime(type: string): StageImageInput['mime'] | null {
  const lower = type.toLowerCase();
  return ALLOWED_MIMES.has(lower) ? lower as StageImageInput['mime'] : null;
}

export function FeedbackCard({ feedback, draftKey, alreadySent = false, disabled = false, onSend, onStageImage }: Props) {
  const baseId = useId();
  const [items, setItems] = useState<readonly FeedbackItem[]>(() => draftStore.get(draftKey) ?? [{ number: 1, text: '', attachments: [] }]);
  const [sent, setSent] = useState(alreadySent || sentDraftKeys.has(draftKey));
  const [error, setError] = useState<string | null>(null);
  const [staging, setStaging] = useState(false);
  const sendLockRef = useRef(false);
  const fileInputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const imeRef = useRef<ImeGuard | null>(null);
  if (imeRef.current === null) imeRef.current = createImeGuard();

  useEffect(() => {
    if (alreadySent || sentDraftKeys.has(draftKey)) setSent(true);
  }, [alreadySent, draftKey]);

  const saveItems = (next: readonly FeedbackItem[]) => {
    let remaining = FEEDBACK_MAX_IMAGES;
    const capped = next.map((item) => {
      const attachments = item.attachments.slice(0, remaining);
      remaining -= attachments.length;
      return { ...item, attachments };
    });
    draftStore.set(draftKey, capped);
    setItems(capped);
  };

  const totalImages = items.reduce((sum, item) => sum + item.attachments.length, 0);
  const hasContent = items.some((item) => item.text.trim() !== '' || item.attachments.length > 0);
  const locked = disabled || sent;

  const stageFiles = async (itemNumber: number, files: readonly File[]) => {
    if (locked || files.length === 0) return;
    setError(null);
    const remaining = FEEDBACK_MAX_IMAGES - totalImages;
    if (remaining <= 0) {
      setError(`이미지는 한 카드에서 최대 ${FEEDBACK_MAX_IMAGES}장까지 첨부할 수 있습니다.`);
      return;
    }
    setStaging(true);
    try {
      const added: StagedAttachment[] = [];
      for (const file of files.slice(0, remaining)) {
        const mime = normalizeMime(file.type);
        if (!mime) {
          setError('PNG · JPG · WEBP · GIF 이미지만 첨부할 수 있습니다.');
          continue;
        }
        const dataUrl = await readFileAsDataUrl(file);
        const comma = dataUrl.indexOf(',');
        const result = await onStageImage({ mime, dataBase64: comma >= 0 ? dataUrl.slice(comma + 1) : '', name: file.name || 'clipboard.png' });
        if (!result.ok || !result.path) {
          setError(result.error ?? '이미지를 첨부하지 못했습니다.');
          continue;
        }
        added.push({ id: `fb-${draftKey}-${itemNumber}-${Date.now()}-${added.length}`, name: file.name || `이미지 ${totalImages + added.length + 1}`, path: result.path, previewUrl: dataUrl });
      }
      if (added.length > 0) {
        saveItems(items.map((item) => item.number === itemNumber ? { ...item, attachments: [...item.attachments, ...added].slice(0, FEEDBACK_MAX_IMAGES) } : item));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '이미지 첨부에 실패했습니다.');
    } finally {
      setStaging(false);
    }
  };

  const sendFeedback = () => {
    if (locked || !hasContent || sendLockRef.current) return;
    sendLockRef.current = true;
    const text = composeFeedbackText(feedback.title, items.map((item) => ({
      number: item.number,
      text: item.text,
      imageCount: item.attachments.length,
    })));
    const attachments = items.flatMap((item) => item.attachments);
    if (!text) {
      sendLockRef.current = false;
      return;
    }
    if (!onSend(text, attachments)) {
      sendLockRef.current = false;
      return;
    }
    draftStore.delete(draftKey);
    sentDraftKeys.add(draftKey);
    setSent(true);
  };

  const onItemKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>, itemNumber: number) => {
    if (!imeRef.current?.shouldSubmit({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode })) return;
    event.preventDefault();
    sendFeedback();
  };

  const onItemPaste = (event: ClipboardEvent<HTMLTextAreaElement>, itemNumber: number) => {
    const files: File[] = [];
    for (let i = 0; i < event.clipboardData.items.length; i += 1) {
      const item = event.clipboardData.items[i];
      if (item?.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      event.preventDefault();
      void stageFiles(itemNumber, files);
    }
  };

  const onItemDrop = (event: DragEvent<HTMLDivElement>, itemNumber: number) => {
    event.preventDefault();
    void stageFiles(itemNumber, [...event.dataTransfer.files]);
  };

  if (sent) {
    return <section className="feedback-card feedback-card-sent" aria-label={`${feedback.title} 피드백 전송 완료`}><strong>✓ 피드백 전송됨</strong></section>;
  }

  return (
    <section className="feedback-card" aria-label={`${feedback.title} 피드백`}>
      <strong>초안 피드백: {feedback.title}</strong>
      {feedback.summary && <p className="small secondary">{feedback.summary}</p>}
      <div className="feedback-card-items" role="group" aria-label="피드백 사항">
        {items.map((item) => (
          <div
            className="feedback-card-item"
            key={item.number}
            onDragOver={(event) => { if (!locked) event.preventDefault(); }}
            onDrop={(event) => onItemDrop(event, item.number)}
          >
            <label className="small feedback-card-label" htmlFor={`${baseId}-${item.number}`}>사항 {item.number}</label>
            {items.length > 1 && (
              <button
                type="button"
                className="btn btn-sm btn-ghost feedback-card-remove"
                aria-label={`사항 ${item.number} 삭제`}
                disabled={locked}
                onClick={() => saveItems(items.filter((candidate) => candidate.number !== item.number).map((candidate, index) => ({ ...candidate, number: index + 1 })))}
              >
                −
              </button>
            )}
            <textarea
              id={`${baseId}-${item.number}`}
              className="textarea feedback-card-textarea"
              rows={2}
              maxLength={FEEDBACK_TEXT_MAX}
              aria-label={`사항 ${item.number} 피드백`}
              placeholder="초안의 이 부분에 피드백을 남겨 주세요."
              value={item.text}
              disabled={locked}
              onChange={(event) => saveItems(items.map((candidate) => candidate.number === item.number ? { ...candidate, text: event.target.value } : candidate))}
              onCompositionStart={() => imeRef.current?.compositionStart()}
              onCompositionEnd={() => imeRef.current?.compositionEnd()}
              onKeyDown={(event) => onItemKeyDown(event, item.number)}
              onPaste={(event) => onItemPaste(event, item.number)}
            />
            <div className="feedback-card-attachments" aria-label={`사항 ${item.number} 첨부 이미지`}>
              {item.attachments.map((attachment, index) => (
                <span className="pill tone-accent feedback-card-image" key={attachment.id}>
                  📎 이미지 {index + 1}
                  <button
                    type="button"
                    className="link-btn"
                    aria-label={`사항 ${item.number} 이미지 ${index + 1} 삭제`}
                    disabled={locked}
                    onClick={() => saveItems(items.map((candidate) => candidate.number === item.number ? { ...candidate, attachments: candidate.attachments.filter((value) => value.id !== attachment.id) } : candidate))}
                  >
                    ✕
                  </button>
                </span>
              ))}
              <input
                ref={(el) => { fileInputRefs.current[item.number] = el; }}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="sr-only"
                tabIndex={-1}
                aria-label={`사항 ${item.number} 이미지 파일 선택`}
                disabled={locked || staging}
                onChange={(event) => {
                  void stageFiles(item.number, [...(event.target.files ?? [])]);
                  event.target.value = '';
                }}
              />
              <button
                type="button"
                className="btn btn-sm btn-ghost feedback-card-image-add"
                aria-label={`사항 ${item.number} 이미지 첨부`}
                disabled={locked || staging}
                onClick={() => fileInputRefs.current[item.number]?.click()}
              >
                이미지 첨부
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="feedback-card-actions">
        <button
          type="button"
          className="btn btn-sm"
          aria-label="피드백 사항 추가"
          disabled={locked || items.length >= FEEDBACK_MAX_ITEMS}
          onClick={() => saveItems([...items, { number: items.length + 1, text: '', attachments: [] }])}
        >
          + 사항 추가
        </button>
        {items.length >= FEEDBACK_MAX_ITEMS && <span className="small muted">최대 10개 항목</span>}
        <button type="button" className="btn btn-sm btn-accent feedback-card-send" aria-label="피드백 보내기" disabled={locked || !hasContent || staging} onClick={sendFeedback}>
          피드백 보내기
        </button>
      </div>
      {error && <span className="dispatch-error small" role="alert">{error}</span>}
      <span className="small muted feedback-card-image-rule">이미지 PNG · JPG · WEBP · GIF, 카드 합계 최대 5장</span>
    </section>
  );
}
