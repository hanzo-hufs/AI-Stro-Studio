/**
 * TASK-135 (DEC-127·DEC-128): 파일·폴더 원본 경로 첨부를 모델 입력(참조 문구)과 대화 기록(메타)으로 바꾸는 공용 함수.
 * 4개 드라이버(claude·codex·agy·copilot)가 같이 쓴다 — 내용은 읽지 않고 경로만 전한다(복사 없음). 입력은 문자열로만 다룬다.
 */
import type { ChatPathAttachment, UserInputPart } from '../../../../contracts/protocol-engine';

export type PathInputPart = Extract<UserInputPart, { readonly type: 'file' | 'folder' }>;

export const isPathInputPart = (part: UserInputPart): part is PathInputPart => part.type === 'file' || part.type === 'folder';

const MAX_FIELD_CHARS = 1_000;

/** 제어 문자·서식 문자(방향 제어·폭 없는 글자 등)·줄 구분자는 공백으로, 참조 문구의 괄호 `[`·`]`는 `(`·`)`로(파일 이름으로 문구 모양을 깨거나 가짜 첨부 줄을 만들 수 없게), 길이는 자른다. 이름에 든 글 자체는 데이터로만 전달된다. */
function clean(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\[/g, '(').replace(/\]/g, ')').replace(/\s+/g, ' ').trim().slice(0, MAX_FIELD_CHARS);
}

function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter((piece) => piece !== '');
  return parts.at(-1) ?? filePath;
}

/** 모델에 보내는 참조 문구. 예: `[첨부 파일: report.pdf | 경로: C:\docs\report.pdf]` · `[첨부 폴더: docs | 경로: C:\docs]`. */
export function attachmentReferenceText(part: PathInputPart): string {
  const label = part.type === 'folder' ? '폴더' : '파일';
  const name = clean(part.name ?? baseName(part.path)) || label;
  const extra = [
    part.missing === true ? '상태: 원본이 없음(삭제되었거나 옮겨짐)' : null,
    part.secretWarning === undefined ? null : '주의: 비밀 정보일 수 있음',
  ].filter((entry): entry is string => entry !== null);
  return `[첨부 ${label}: ${name} | 경로: ${clean(part.path)}${extra.length === 0 ? '' : ` | ${extra.join(' | ')}`}]`;
}

/** 대화 기록·`user.message`에 남길 메타(경로와 파일 정보만, 내용 없음). */
export function pathAttachmentMeta(part: PathInputPart): ChatPathAttachment {
  return {
    kind: part.type,
    path: part.path,
    name: part.name ?? baseName(part.path),
    ...(part.ext === undefined ? {} : { ext: part.ext }),
    ...(part.sizeBytes === undefined ? {} : { sizeBytes: part.sizeBytes }),
    ...(part.mime === undefined ? {} : { mime: part.mime }),
    ...(part.secretWarning === undefined ? {} : { secretWarning: part.secretWarning }),
    ...(part.missing === true ? { missing: true } : {}),
  };
}
