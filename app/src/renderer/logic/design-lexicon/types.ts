/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 공용 타입 계약 (순수 TS · DOM/IPC 비의존).
 * 9개 분야 팩 · 18대 카테고리 · 162종 사전 및 매처·삽입기·프리뷰 라우터가 이 계약을 공유한다.
 */
import type { DesignLexiconPackId } from '../../../../contracts/ipc-channels';

export type { DesignLexiconPackId };

export type LexiconCategoryId =
  // 기본 3팩 (12대 카테고리)
  | 'overlay'
  | 'loading'
  | 'feedback'
  | 'tabs'
  | 'style-mood'
  | 'layout'
  | 'buttons'
  | 'forms'
  | 'navigation'
  | 'color-typo'
  | 'report-dataviz'
  | 'game-ui'
  // 선택 확장 6팩 (6대 카테고리)
  | 'camera-lighting'
  | 'diagrams-flow'
  | 'writing-docs'
  | 'audio-haptics'
  | 'auth-pricing'
  | 'threed-materials';

export type LexiconIntentMode = 'standard' | 'strict';

export interface LexiconCategoryDef {
  readonly id: LexiconCategoryId;
  readonly packId: DesignLexiconPackId;
  readonly labelKo: string;
  readonly intentMode: LexiconIntentMode;
  readonly triggersKo: readonly string[];
  readonly triggersEn: readonly string[];
  readonly negativePrefixes?: readonly string[];
  readonly specificityBonus?: number;
}

export interface LexiconTerm {
  readonly id: string;
  readonly packId: DesignLexiconPackId;
  readonly categoryId: LexiconCategoryId;
  readonly labelKo: string;
  readonly labelEn: string;
  readonly summaryKo: string;
  readonly promptPhrase: string;
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly tags?: readonly string[];
}

export interface LexiconPackCatalogChunk {
  readonly packId: DesignLexiconPackId;
  readonly categories: readonly LexiconCategoryDef[];
  readonly terms: readonly LexiconTerm[];
}

export interface DesignLexiconPackMeta {
  readonly id: DesignLexiconPackId;
  readonly group: 'core' | 'extended';
  readonly labelKo: string;
  readonly shortDescKo: string;
  readonly categoryCount: number;
  readonly termCount: number;
  readonly intentMode: LexiconIntentMode;
  readonly hasAudioPreview?: boolean;
}

export interface LexiconMatch {
  readonly packId: DesignLexiconPackId;
  readonly categoryId: LexiconCategoryId;
  readonly categoryLabel: string;
  readonly matchedText: string;
  readonly stemStart: number;
  readonly stemEnd: number;
  readonly tokenEnd: number;
  readonly particle: string;
  readonly score: number;
}

export type LexiconInsertMode = 'replace' | 'append';

export interface AppliedLexiconTerm {
  readonly text: string;
  readonly cursor: number;
}
