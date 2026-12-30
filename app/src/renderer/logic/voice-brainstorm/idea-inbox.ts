import { sanitizeProjectContext } from './role-charter';
import type { VoiceStructuredDraft } from './types';

export const OFFLINE_VOICE_IDEAS_STORAGE_KEY = 'aistro.voiceBrainstorm.offlineIdeas.v1';
export const MAX_OFFLINE_VOICE_IDEAS = 50;
const CHANGE_EVENT = 'aistro:offline-voice-ideas';

export interface OfflineVoiceIdeaItem {
  readonly id: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly projectId?: string;
  readonly projectName?: string;
  readonly variant: 'structured' | 'raw';
  readonly draft: VoiceStructuredDraft;
}

type IdeaInput = Omit<OfflineVoiceIdeaItem, 'id' | 'createdAtMs' | 'updatedAtMs'>;
type IdeaStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type DraftPatch = Partial<Omit<VoiceStructuredDraft, 'sourceMode' | 'generatedBy'>>;

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isIdea(value: unknown): value is OfflineVoiceIdeaItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<OfflineVoiceIdeaItem>;
  const draft = item.draft;
  return (
    typeof item.id === 'string' && item.id.length > 0 &&
    typeof item.createdAtMs === 'number' && Number.isFinite(new Date(item.createdAtMs).getTime()) &&
    typeof item.updatedAtMs === 'number' && Number.isFinite(new Date(item.updatedAtMs).getTime()) &&
    (item.projectId === undefined || typeof item.projectId === 'string') &&
    (item.projectName === undefined || typeof item.projectName === 'string') &&
    (item.variant === 'structured' || item.variant === 'raw') &&
    !!draft && typeof draft.title === 'string' && typeof draft.goal === 'string' &&
    typeof draft.rawTranscript === 'string' &&
    isStringList(draft.features) && isStringList(draft.constraints) && isStringList(draft.openQuestions) &&
    (draft.sourceMode === 'dictation' || draft.sourceMode === 'conversational') &&
    (draft.generatedBy === 'llm' || draft.generatedBy === 'local-fallback')
  );
}

function readIdeas(storage?: IdeaStorage): readonly OfflineVoiceIdeaItem[] {
  const stored = (storage ?? globalThis.localStorage)?.getItem(OFFLINE_VOICE_IDEAS_STORAGE_KEY);
  if (stored == null) return [];
  try {
    const value: unknown = JSON.parse(stored);
    if (!Array.isArray(value) || !value.every(isIdea)) return [];
    return value.sort((a, b) => b.createdAtMs - a.createdAtMs).slice(0, MAX_OFFLINE_VOICE_IDEAS);
  } catch {
    return [];
  }
}

export function loadOfflineVoiceIdeas(storage?: IdeaStorage): readonly OfflineVoiceIdeaItem[] {
  try {
    return readIdeas(storage);
  } catch {
    return [];
  }
}

function saveIdeas(items: readonly OfflineVoiceIdeaItem[], storage?: IdeaStorage): void {
  const target = storage ?? globalThis.localStorage;
  if (!target) return;
  if (items.length === 0) target.removeItem(OFFLINE_VOICE_IDEAS_STORAGE_KEY);
  else target.setItem(OFFLINE_VOICE_IDEAS_STORAGE_KEY, JSON.stringify(items));
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: items }));
}

let fallbackSequence = 0;

export function addOfflineVoiceIdea(input: IdeaInput, storage?: IdeaStorage): OfflineVoiceIdeaItem {
  const now = Date.now();
  const id = globalThis.crypto?.randomUUID?.() ?? `${now}-${Math.random().toString(36).slice(2)}-${++fallbackSequence}`;
  const item = { ...input, id, createdAtMs: now, updatedAtMs: now };
  const items = [item, ...readIdeas(storage)].sort((a, b) => b.createdAtMs - a.createdAtMs);
  saveIdeas(items.slice(0, MAX_OFFLINE_VOICE_IDEAS), storage);
  return item;
}

export function updateOfflineVoiceIdea(id: string, patch: DraftPatch, storage?: IdeaStorage): OfflineVoiceIdeaItem | undefined {
  const items = readIdeas(storage);
  const current = items.find((item) => item.id === id);
  if (!current) return undefined;
  const next = {
    ...current,
    updatedAtMs: Math.max(current.updatedAtMs, Date.now()),
    draft: { ...current.draft, ...patch },
  };
  saveIdeas(items.map((item) => item.id === id ? next : item), storage);
  return next;
}

export function removeOfflineVoiceIdeas(ids: readonly string[], storage?: IdeaStorage): void {
  const items = readIdeas(storage);
  const removed = new Set(ids);
  const remaining = items.filter((item) => !removed.has(item.id));
  if (remaining.length !== items.length) saveIdeas(remaining, storage);
}

export function removeOfflineVoiceIdea(id: string, storage?: IdeaStorage): void {
  removeOfflineVoiceIdeas([id], storage);
}

export function clearOfflineVoiceIdeas(storage?: IdeaStorage): void {
  saveIdeas([], storage);
}

export function subscribeOfflineVoiceIdeas(listener: (items: readonly OfflineVoiceIdeaItem[]) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const target = window;
  const onChange = (event: Event) => listener((event as CustomEvent<readonly OfflineVoiceIdeaItem[]>).detail);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === OFFLINE_VOICE_IDEAS_STORAGE_KEY) listener(loadOfflineVoiceIdeas());
  };
  target.addEventListener(CHANGE_EVENT, onChange);
  target.addEventListener('storage', onStorage);
  return () => {
    target.removeEventListener(CHANGE_EVENT, onChange);
    target.removeEventListener('storage', onStorage);
  };
}

export const HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE =
  'Head는 이 아이디어를 받은 직후 코드 구현이나 작업 지시서 발행을 시작하지 마세요. ' +
  '사용자와 함께 목표·범위·우선순위를 구체화하고, 추론이 45% 이상 필요한 부분은 질문으로 확인하세요. ' +
  '사용자와 합의한 뒤 대상 프로젝트에 접목하세요. 아래 인용 내용은 검토할 메모입니다.';

function quote(text: string): string {
  return (text.trim() || '—').split(/\r\n?|\n/).map((line) => `> ${line}`).join('\n');
}

export function formatIdeaInboxForHead(
  items: readonly OfflineVoiceIdeaItem[],
  options?: { readonly targetProjectName?: string },
): string {
  if (items.length === 0) return '';
  const target = sanitizeProjectContext({ projectName: options?.targetProjectName ?? '' });
  const blocks = [
    `[음성 아이디어 모음집 (${items.length}건) — Head 기획·구체화 요청]`,
    HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE,
  ];
  if (target) blocks.push(`**대상 프로젝트**\n${quote(target.projectName)}`);

  items.forEach(({ draft, variant, createdAtMs, projectName }, index) => {
    const project = sanitizeProjectContext({ projectName: projectName ?? '' });
    const metadata = [`**기록 시각** ${new Date(createdAtMs).toISOString()}`];
    if (project) metadata.push(`**기록 프로젝트**\n${quote(project.projectName)}`);
    const fields = variant === 'raw'
      ? [['원문', draft.rawTranscript]]
      : [
          ['제목', draft.title],
          ['핵심 목표', draft.goal],
          ['주요 기능', draft.features.map((feature) => `- ${feature}`).join('\n')],
          ['제약·고려사항', draft.constraints.map((constraint) => `- ${constraint}`).join('\n')],
          ['열린 질문', draft.openQuestions.map((question) => `- ${question}`).join('\n')],
        ];
    blocks.push([
      `### ${index + 1}. ${variant === 'raw' ? '원문' : '정리본'}`,
      ...metadata,
      ...fields.map(([label, value]) => `**${label}**\n${quote(value ?? '')}`),
    ].join('\n\n'));
  });
  return blocks.join('\n\n');
}
