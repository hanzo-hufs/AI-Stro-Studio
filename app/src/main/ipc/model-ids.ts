import { DEEPSEEK_MODELS, SUPPORTED_EFFORTS, type CliId, type ModelSelection } from '../../../contracts/cli-adapter';

/**
 * 마법사 표시용 모델명(예: 'Opus 5.6', 'GPT-6.2 Astra (Ultrafast)')을 CLI `--model`/`-m` 값으로 바꾼다.
 * - Claude 표시명은 공개 모델 ID 형식(claude-<family>-<major>-<minor>)으로 매핑한다.
 * - 그 밖은 괄호 꼬리표(요금제 표기)를 떼고 소문자·하이픈 슬러그로 만든다.
 * - 결과는 `[a-z0-9][a-z0-9._-]*`만 허용한다(선행 '-' 불가 → CLI 플래그 주입 차단).
 * 실제 CLI가 받는 ID 표기는 실기동으로 확인해야 하며 미확인 항목은 보고서 §6에 둔다.
 */
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const SAFE_VENDOR_MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,39}\/[a-z0-9][a-z0-9._-]{0,79}$/;
const CLAUDE_FAMILY = /^(opus|sonnet|haiku|fable)\s+(\d{1,2})(?:\.(\d{1,2}))?$/i;

export function toCliModelId(cli: CliId, display: string): string | null {
  if (typeof display !== 'string') return null;
  const base = display.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  if (base === '') return null;
  // 딥시크 모델 ID는 Deploy.com 계열에 '/'가 들어 있다 — 알려진 ID뿐 아니라 동적 감지된 vendor/model ID도 슬러그 변환 없이 보존한다.
  if (cli === 'deepseek') {
    const lowered = base.toLowerCase();
    const known = DEEPSEEK_MODELS.find(id => id === lowered);
    if (known !== undefined) return known;
    if (SAFE_VENDOR_MODEL_ID.test(lowered)) return lowered;
  }
  if (cli === 'claude') {
    const m = CLAUDE_FAMILY.exec(base);
    if (m) return `claude-${m[1]!.toLowerCase()}-${m[2]}${m[3] === undefined ? '' : `-${m[3]}`}`;
  }
  const slug = base.toLowerCase().replace(/[\s/]+/g, '-').replace(/-{2,}/g, '-');
  if (cli === 'codex' && slug === 'gpt-6-luna-mini') return 'gpt-6.2-mini';
  return SAFE_ID.test(slug) ? slug : null;
}

const EFFORT_ALIASES: Readonly<Record<string, string>> = { 'extra high': 'xhigh', 'extra-high': 'xhigh', 'x-high': 'xhigh' };

/** 선택 전체 정규화. 모델이 비면 null(CLI 기본값), 모델·effort가 해석되지 않으면 throw. */
export function normalizeSelection(cli: CliId, selection: ModelSelection | null): ModelSelection | null {
  if (selection === null || selection.model.trim() === '') return null;
  const model = toCliModelId(cli, selection.model);
  if (model === null) throw new Error('모델 이름을 CLI 모델 ID로 바꿀 수 없습니다.');
  let effort: string | null = null;
  if (selection.effort !== null && selection.effort.trim() !== '') {
    const lowered = selection.effort.trim().toLowerCase();
    effort = EFFORT_ALIASES[lowered] ?? lowered;
    if (!SUPPORTED_EFFORTS[cli].includes(effort)) throw new Error('지원하지 않는 추론 수준입니다.');
  }
  return { model, effort };
}
