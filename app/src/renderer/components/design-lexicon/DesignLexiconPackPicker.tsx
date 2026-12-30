/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 9팩 아코디언 체크박스 칩 그리드.
 * PC(`SettingsView.tsx`)와 모바일·태블릿(`RemotePcSettingsSection.tsx`) 공용.
 * DEC-33 준수: 인라인 style= 0건.
 */
import type { DesignLexiconPackId } from '../../../../contracts/ipc-channels';
import { DESIGN_LEXICON_PACK_META } from '../../logic/design-lexicon/pack-registry';
import {
  DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
  DESIGN_LEXICON_PACK_IDS,
} from '../../logic/settings';
import '../../styles/v22-design-lexicon.css';

export interface DesignLexiconPackPickerProps {
  readonly open: boolean;
  readonly selectedPacks: readonly DesignLexiconPackId[];
  readonly disabled?: boolean;
  readonly variant?: 'desktop' | 'remote';
  readonly id?: string;
  readonly onChange: (nextPacks: readonly DesignLexiconPackId[]) => void;
}

const CORE_META = DESIGN_LEXICON_PACK_META.filter((m) => m.group === 'core');
const EXTENDED_META = DESIGN_LEXICON_PACK_META.filter((m) => m.group === 'extended');
const CORE_TERM_COUNT = CORE_META.reduce((sum, m) => sum + m.termCount, 0);
const EXTENDED_TERM_COUNT = EXTENDED_META.reduce((sum, m) => sum + m.termCount, 0);

export function DesignLexiconPackPicker({
  open,
  selectedPacks,
  disabled = false,
  variant = 'desktop',
  id = 'dlx-pack-accordion',
  onChange,
}: DesignLexiconPackPickerProps) {
  const selectedSet = new Set<DesignLexiconPackId>(selectedPacks);

  const activeCategoryCount = DESIGN_LEXICON_PACK_META.reduce(
    (sum, meta) => (selectedSet.has(meta.id) ? sum + meta.categoryCount : sum),
    0,
  );
  const activeTermCount = DESIGN_LEXICON_PACK_META.reduce(
    (sum, meta) => (selectedSet.has(meta.id) ? sum + meta.termCount : sum),
    0,
  );

  const togglePack = (packId: DesignLexiconPackId) => {
    if (disabled) return;
    const next = new Set(selectedSet);
    if (next.has(packId)) next.delete(packId);
    else next.add(packId);
    onChange(DESIGN_LEXICON_PACK_IDS.filter((idItem) => next.has(idItem)));
  };

  const renderGroup = (title: string, items: typeof CORE_META) => (
    <div className="dlx-pack-group">
      <div className="dlx-pack-group-title">{title}</div>
      <div className="dlx-pack-grid">
        {items.map((meta) => {
          const checked = selectedSet.has(meta.id);
          const extraTag =
            meta.intentMode === 'strict'
              ? ' · 엄격 감지'
              : meta.hasAudioPreview
                ? ' · 기본 음소거'
                : '';
          return (
            <label
              key={meta.id}
              className={`dlx-pack-chip${checked ? ' is-checked' : ''}${disabled ? ' is-disabled' : ''}`}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={disabled}
                onChange={() => togglePack(meta.id)}
              />
              <span className="dlx-pack-chip-body">
                <span className="dlx-pack-chip-label">{meta.labelKo}</span>
                <span className="dlx-pack-chip-meta">
                  {meta.termCount}종{extraTag}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );

  return (
    <div id={id} className={`dlx-pack-accordion${open ? ' is-open' : ''}`} aria-hidden={!open}>
      <div className="dlx-pack-accordion-inner">
        <div className={`dlx-pack-panel${variant === 'remote' ? ' is-remote' : ''}`}>
          <div className="dlx-pack-header">
            <span className="dlx-pack-count">
              활성 분야: {selectedSet.size} / {DESIGN_LEXICON_PACK_META.length}팩 ({activeCategoryCount}카테고리 · {activeTermCount}종)
            </span>
            <div className="dlx-pack-quick-actions">
              <button
                type="button"
                className="dlx-pack-quick-btn"
                disabled={disabled}
                onClick={() => onChange([...DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS])}
              >
                기본 3팩
              </button>
              <button
                type="button"
                className="dlx-pack-quick-btn"
                disabled={disabled}
                onClick={() => onChange([...DESIGN_LEXICON_PACK_IDS])}
              >
                전체 선택
              </button>
            </div>
          </div>

          {renderGroup(`기본 3팩 (웹·앱 · 보고서 · 게임 ${CORE_TERM_COUNT}종)`, CORE_META)}
          {renderGroup(`선택 확장 6팩 (켜둔 분야만 로드 · ${EXTENDED_TERM_COUNT}종)`, EXTENDED_META)}

          {selectedSet.size === 0 && (
            <p className="dlx-pack-empty-hint" role="status">
              선택된 분야 팩이 없어 자동 감지가 일시 중지됩니다. 1개 이상 선택하거나 [기본 3팩]을 눌러주세요.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
