/**
 * 디자인·전문 용어 도우미 — 기본 팩 3: `game-ui` (게임 UI·HUD · 1카테고리 · 10종).
 * 동적 청크(`import('./packs/game-ui')`)로만 로드된다.
 */
import type { LexiconCategoryDef, LexiconPackCatalogChunk, LexiconTerm } from '../types';

const PACK_ID = 'game-ui' as const;
const CATEGORY_ID = 'game-ui' as const;

const CATEGORIES: readonly LexiconCategoryDef[] = Object.freeze([
  Object.freeze({
    id: CATEGORY_ID,
    packId: PACK_ID,
    labelKo: '게임 UI·HUD',
    intentMode: 'standard',
    triggersKo: Object.freeze([
      '게임',
      '허드',
      '인게임',
      '체력바',
      '스킬',
      '쿨다운',
      '데미지',
      '미니맵',
      '레이더',
      '인벤토리',
      '대화창',
      '퀘스트',
      '무기휠',
      '방사형',
      '다이제틱',
      '논다이제틱',
      '비네팅',
    ]),
    triggersEn: Object.freeze([
      'game',
      'hud',
      'diegetic',
      'radial',
      'cooldown',
      'minimap',
      'inventory',
      'floater',
    ]),
    specificityBonus: 15,
  }),
]);

function term(id: string, labelKo: string, labelEn: string, summaryKo: string): LexiconTerm {
  return Object.freeze({
    id,
    packId: PACK_ID,
    categoryId: CATEGORY_ID,
    labelKo,
    labelEn,
    summaryKo,
    promptPhrase: `${labelKo}(${labelEn})`,
    previewId: id,
  });
}

const TERMS: readonly LexiconTerm[] = Object.freeze([
  term('gm-diegetic', '다이제틱 UI · 월드 내장', 'Diegetic UI', '무기 탄창이나 우주복 등 게임 세계관 물체 안에 정보를 직접 표시합니다.'),
  term('gm-nondiegetic', '논다이제틱 HUD', 'Non-Diegetic HUD', '화면 가장자리에 HP/MP 바와 스킬 단축키를 띄우는 전통적인 HUD입니다.'),
  term('gm-spatial', '스페이셜 · 3D 마커', 'Spatial UI', '3D 공간 속 적 머리 위 체력바나 퀘스트 목적지 핀처럼 좌표에 고정됩니다.'),
  term('gm-meta', '메타 UI · 피격 비네팅', 'Meta UI', '화면 테두리 붉은 점멸이나 핏자국처럼 감각적으로 위험 상태를 전달합니다.'),
  term('gm-radial', '방사형 스킬/무기 휠', 'Radial Wheel', '원형 조각 메뉴에서 방향만 살짝 밀어 무기·감정표현을 빠르게 고릅니다.'),
  term('gm-cooldown', '시계방향 쿨다운', 'Cooldown Sweep', '스킬 아이콘 위를 시계방향 부채꼴 그림자가 걷히며 재사용 대기시간을 알립니다.'),
  term('gm-floater', '떠오르는 데미지 숫자', 'Damage Floater', '타격 지점에서 치명타·피해 수치가 위로 솟구치며 타격감을 극대화합니다.'),
  term('gm-radar', '레이더 미니맵', 'Minimap Radar', '회전하는 레이더 스캔선과 적·목표 위치 점으로 주변 지형을 파악합니다.'),
  term('gm-inv', '인벤토리 슬롯', 'Inventory Grid', '등급별 테두리 색상과 수량 배지로 장비·아이템을 관리하는 격자창입니다.'),
  term('gm-dialog', '타이핑 대화창', 'Dialogue Box', '캐릭터 초상화와 한 글자씩 출력되는 스토리 대사 및 선택지 창입니다.'),
]);

const GAME_UI_PACK: LexiconPackCatalogChunk = Object.freeze({
  packId: PACK_ID,
  categories: CATEGORIES,
  terms: TERMS,
});

export default GAME_UI_PACK;
