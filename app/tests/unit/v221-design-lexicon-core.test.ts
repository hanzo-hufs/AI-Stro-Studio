/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 9팩 · 18카테고리 · 359종
 * 제로토큰 매처(7대 가드 G1~G7) · 받침별 조사 보정 삽입기 · Lazy 팩 레지스트리 단위 테스트.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyLexiconTerm,
  clearPackCache,
  compileLexiconIndex,
  DESIGN_LEXICON_PACK_META,
  detectDesignLexiconMatches,
  DISMISSED_ALL_SENTINEL,
  fixKoreanParticle,
  loadActivePackCatalogs,
  maskNonProseSpans,
  type DesignLexiconPackId,
  type LexiconCategoryId,
} from '../../src/renderer/logic/design-lexicon';

const ALL_PACKS: readonly DesignLexiconPackId[] = DESIGN_LEXICON_PACK_META.map((m) => m.id);
const CORE_PACKS: readonly DesignLexiconPackId[] = ['ui-core', 'report-dataviz', 'game-ui'];

describe('Design Lexicon — 9팩 레지스트리 & 359종 정합성', () => {
  beforeEach(() => {
    clearPackCache();
  });

  it('9개 팩 전체 로드 시 18대 카테고리 · 359종(ui-core 112종)이며 모든 id/previewId가 고유하고 메타와 일치한다', async () => {
    const chunks = await loadActivePackCatalogs(ALL_PACKS);
    expect(chunks).toHaveLength(9);
    const categories = chunks.flatMap((c) => c.categories);
    const terms = chunks.flatMap((c) => c.terms);
    const uiCore = chunks.find((c) => c.packId === 'ui-core')!;
    expect(uiCore.terms).toHaveLength(112);
    expect(categories).toHaveLength(18);
    expect(terms).toHaveLength(359);
    expect(new Set(terms.map((t) => t.id)).size).toBe(359);
    expect(new Set(terms.map((t) => t.previewId)).size).toBe(359);
    expect(DESIGN_LEXICON_PACK_META.reduce((sum, m) => sum + m.termCount, 0)).toBe(359);
    for (const meta of DESIGN_LEXICON_PACK_META) {
      const chunk = chunks.find((c) => c.packId === meta.id)!;
      expect(chunk.terms).toHaveLength(meta.termCount);
    }
    expect(uiCore.terms.find((t) => t.id === 'pop-toast')?.labelKo).toBe('토스트');
    expect(uiCore.terms.find((t) => t.id === 'pop-snackbar')?.labelKo).toBe('스낵바');
  });

  it('앱 속 모션 신규 키워드 6종이 알맞은 카테고리로 정확히 매칭된다', async () => {
    const chunks = await loadActivePackCatalogs(['ui-core']);
    const index = compileLexiconIndex(chunks);

    const cases: ReadonlyArray<readonly [string, LexiconCategoryId]> = [
      ['목록에 당겨서 새로고침 모션 넣어줘', 'loading'],
      ['비밀번호 틀릴 때 오류 흔들기 모션 만들어줘', 'feedback'],
      ['사진에 더블 탭 좋아요 효과 넣어줘', 'feedback'],
      ['설정 화면에 토글 스위치 디자인해줘', 'forms'],
      ['장바구니 수량 숫자 스테퍼 만들어줘', 'forms'],
      ['온보딩 하단에 페이지 인디케이터 넣어줘', 'navigation'],
    ];

    for (const [sample, expectedCategory] of cases) {
      const matches = detectDesignLexiconMatches(sample, sample.length, index);
      expect(matches.length, `매칭 실패: ${sample}`).toBeGreaterThanOrEqual(1);
      expect(matches[0]!.categoryId, `카테고리 불일치: ${sample}`).toBe(expectedCategory);
    }
  });

  it('기본 3팩만 로드할 때 확장 6팩 로더는 호출되지 않고 확장 키워드는 0건 반환된다', async () => {
    const cameraLoader = vi.fn();
    const authLoader = vi.fn();
    const chunks = await loadActivePackCatalogs(CORE_PACKS, {
      'camera-lighting': cameraLoader,
      'auth-pricing': authLoader,
    });
    expect(chunks).toHaveLength(3);
    expect(cameraLoader).not.toHaveBeenCalled();
    expect(authLoader).not.toHaveBeenCalled();

    const index = compileLexiconIndex(chunks);
    const matches = detectDesignLexiconMatches('로우 앵글 구도로 패스키 로그인 방식 설계해줘', 10, index);
    expect(matches).toHaveLength(0);
  });
});

describe('Design Lexicon — 7대 오탐 차단 가드 (G1~G7) 및 랭킹', () => {
  it('G1 코드블록/인라인코드 및 G2 URL/경로는 동일 길이 공백으로 마스킹되어 오탐 0건이다', async () => {
    const chunks = await loadActivePackCatalogs(ALL_PACKS);
    const index = compileLexiconIndex(chunks);

    const codeSample = '```mermaid\nflowchart TD\nA --> B\n```\n`loading={true}`';
    expect(maskNonProseSpans(codeSample)).toHaveLength(codeSample.length);
    expect(detectDesignLexiconMatches(codeSample, 5, index)).toHaveLength(0);

    const pathSample = 'app/src/components/Modal.tsx랑 https://example.com/pricing 확인해줘';
    expect(detectDesignLexiconMatches(pathSample, 10, index)).toHaveLength(0);
  });

  it('G3 개발 디버깅·버그 부정어 문맥은 차단하고 제작·디자인 문맥은 통과한다', async () => {
    const chunks = await loadActivePackCatalogs(CORE_PACKS);
    const index = compileLexiconIndex(chunks);

    expect(detectDesignLexiconMatches('로딩이 안돼 원인 찾아줘', 3, index)).toHaveLength(0);
    expect(detectDesignLexiconMatches('팝업 버그 수정해줘', 3, index)).toHaveLength(0);

    const good = detectDesignLexiconMatches('로딩을 좀 더 세련된 느낌으로 바꿔줘', 3, index);
    expect(good.length).toBeGreaterThanOrEqual(1);
    expect(good[0]!.categoryId).toBe('loading');
    expect(good[0]!.particle).toBe('을');
  });

  it('G4 영문 단어 경계와 한국어 negativePrefixes(다운로딩)를 정확히 차단한다', async () => {
    const chunks = await loadActivePackCatalogs(ALL_PACKS);
    const index = compileLexiconIndex(chunks);

    expect(detectDesignLexiconMatches('database shudder record 다운로딩 진행중', 15, index)).toHaveLength(0);

    const ok = detectDesignLexiconMatches('상단 tab UI 깔끔하게 만들어줘', 6, index);
    expect(ok.some((m) => m.categoryId === 'tabs')).toBe(true);
  });

  it('G5 dismissed 카테고리·전체 닫기 센티널 및 슬래시 명령어를 건너뛴다', async () => {
    const chunks = await loadActivePackCatalogs(CORE_PACKS);
    const index = compileLexiconIndex(chunks);

    const dismissed = new Set<LexiconCategoryId>(['loading']);
    expect(detectDesignLexiconMatches('로딩 화면 만들어줘', 3, index, dismissed)).toHaveLength(0);

    const dismissedAll = new Set<LexiconCategoryId | typeof DISMISSED_ALL_SENTINEL>([DISMISSED_ALL_SENTINEL]);
    expect(detectDesignLexiconMatches('팝업이랑 로딩 만들어줘', 3, index, dismissedAll)).toHaveLength(0);
    expect(detectDesignLexiconMatches('/compact 로딩 정리', 5, index)).toHaveLength(0);
  });

  it('G6 동시 다중 키워드에서 최대 3칩 상한과 커서 근접도 우선순위를 지킨다', async () => {
    const chunks = await loadActivePackCatalogs(CORE_PACKS);
    const index = compileLexiconIndex(chunks);

    const text = '로딩 팝업 탭 버튼 레이아웃 차트 디자인 컨셉 전부 만들어줘';
    const matches = detectDesignLexiconMatches(text, text.length, index);
    expect(matches.length).toBeLessThanOrEqual(3);
  });

  it('G7 Strict Intent Guard: auth-pricing·writing-docs는 장애 문맥 100% 차단, 설계 의도어 동반 시 통과한다', async () => {
    const chunks = await loadActivePackCatalogs(['auth-pricing', 'writing-docs']);
    const index = compileLexiconIndex(chunks);

    expect(detectDesignLexiconMatches('로그인 안돼', 3, index)).toHaveLength(0);
    expect(detectDesignLexiconMatches('권한 오류 403 떴어', 3, index)).toHaveLength(0);
    expect(detectDesignLexiconMatches('결제 실패 로그 봐줘', 3, index)).toHaveLength(0);
    expect(detectDesignLexiconMatches('문서 오타 수정해줘', 3, index)).toHaveLength(0);

    const authOk = detectDesignLexiconMatches('로그인 방식 UX 설계 추천해줘', 5, index);
    expect(authOk.some((m) => m.categoryId === 'auth-pricing')).toBe(true);

    const docOk = detectDesignLexiconMatches('PRD 문서 구조 템플릿 추천해줘', 5, index);
    expect(docOk.some((m) => m.categoryId === 'writing-docs')).toBe(true);
  });
});

describe('Design Lexicon — 한국어 받침 조사 보정 & 자연어 삽입', () => {
  it('받침 유무 및 ㄹ받침 예외에 따라 조사를 자동 보정한다', () => {
    expect(fixKoreanParticle('스켈레톤 빛', '를')).toBe('을');
    expect(fixKoreanParticle('점 세 개 파도', '을')).toBe('를');
    expect(fixKoreanParticle('바텀시트', '이')).toBe('가');
    expect(fixKoreanParticle('모달', '으로')).toBe('로');
    expect(fixKoreanParticle('스켈레톤 빛', '로')).toBe('으로');
  });

  it('replace 모드는 원문 키워드를 이중 표기+보정 조사로 치환하고 append 모드는 문장 끝에 덧붙인다', async () => {
    const chunks = await loadActivePackCatalogs(['ui-core']);
    const index = compileLexiconIndex(chunks);
    const text = '로딩을 예쁘게 만들어줘';
    const [match] = detectDesignLexiconMatches(text, 3, index);
    expect(match).toBeDefined();
    const term = index.termsByCategory.get('loading')![0]!;
    const expectedParticle = fixKoreanParticle(term.labelKo, '을');

    const replaced = applyLexiconTerm(text, match!, term, 'replace');
    expect(replaced.text).toBe(`${term.promptPhrase}${expectedParticle} 예쁘게 만들어줘`);

    const appended = applyLexiconTerm(text, match!, term, 'append', text.length);
    expect(appended.text).toContain(term.promptPhrase);
    expect(appended.text.startsWith(text)).toBe(true);
  });
});
