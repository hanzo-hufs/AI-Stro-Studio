/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 9팩 레지스트리 및 Lazy 청크 로더.
 *
 * - `DESIGN_LEXICON_PACK_META`는 설정 UI 렌더링용 경량 메타데이터만 포함한다(사전 본문 미포함).
 * - 모든 팩 사전 청크는 명시적 `dynamic import('./packs/...')` 맵으로만 로드하며,
 *   정적 `import`는 절대 사용하지 않는다(마스터 OFF 및 미선택 팩 초기 번들 0KB 보장).
 */
import type {
  DesignLexiconPackId,
  DesignLexiconPackMeta,
  LexiconPackCatalogChunk,
} from './types';

export type PackCatalogLoader = () => Promise<{ readonly default: LexiconPackCatalogChunk }>;

export type PackCatalogLoadersMap = Partial<Record<DesignLexiconPackId, PackCatalogLoader>>;

/** 9개 분야 팩(기본 3팩 12카테고리 172종 + 선택 확장 6팩 6카테고리 187종 = 18카테고리 359종) 경량 메타. */
export const DESIGN_LEXICON_PACK_META: readonly DesignLexiconPackMeta[] = Object.freeze([
  // 기본 3팩 (12카테고리 · 172종)
  Object.freeze({
    id: 'ui-core',
    group: 'core',
    labelKo: '웹·앱 UI 핵심',
    shortDescKo: '팝업·로딩·모션·상태표시·탭·컨셉·레이아웃·버튼·폼·메뉴·색감',
    categoryCount: 10,
    termCount: 112,
    intentMode: 'standard',
  }),
  Object.freeze({
    id: 'report-dataviz',
    group: 'core',
    labelKo: '보고서·차트',
    shortDescKo: 'KPI·폭포수·산키·히트맵·로드맵 등 50종',
    categoryCount: 1,
    termCount: 50,
    intentMode: 'standard',
  }),
  Object.freeze({
    id: 'game-ui',
    group: 'core',
    labelKo: '게임 UI·HUD',
    shortDescKo: '다이제틱·방사형 휠·쿨다운·미니맵 등 10종',
    categoryCount: 1,
    termCount: 10,
    intentMode: 'standard',
  }),
  // 선택 확장 6팩 (6카테고리 · 177종)
  Object.freeze({
    id: 'camera-lighting',
    group: 'extended',
    labelKo: '카메라·조명',
    shortDescKo: '구도·앵글·보케·3점 조명·림 라이트 10종',
    categoryCount: 1,
    termCount: 10,
    intentMode: 'standard',
  }),
  Object.freeze({
    id: 'diagrams-flow',
    group: 'extended',
    labelKo: '다이어그램·플로우',
    shortDescKo: '플로우차트·시퀀스·스윔레인·ERD·C4 50종',
    categoryCount: 1,
    termCount: 50,
    intentMode: 'standard',
  }),
  Object.freeze({
    id: 'writing-docs',
    group: 'extended',
    labelKo: '글쓰기·문서',
    shortDescKo: 'BLUF·PRD·RFC·ADR·SWOT·톤 구조 50종',
    categoryCount: 1,
    termCount: 50,
    intentMode: 'strict',
  }),
  Object.freeze({
    id: 'audio-haptics',
    group: 'extended',
    labelKo: '사운드·햅틱',
    shortDescKo: '타격감·UI 효과음·덕킹·앰비언트·햅틱 9종',
    categoryCount: 1,
    termCount: 9,
    intentMode: 'standard',
    hasAudioPreview: true,
  }),
  Object.freeze({
    id: 'auth-pricing',
    group: 'extended',
    labelKo: '인증·권한·결제 UX',
    shortDescKo: '패스키·2FA·RBAC·ABAC·요금표·과금 UX 50종',
    categoryCount: 1,
    termCount: 50,
    intentMode: 'strict',
  }),
  Object.freeze({
    id: 'threed-materials',
    group: 'extended',
    labelKo: '3D·재질·셰이더',
    shortDescKo: '로우폴리·셀 셰이딩·PBR·HDRI·노멀 맵·볼류메트릭 라이트·파티클 18종',
    categoryCount: 1,
    termCount: 18,
    intentMode: 'standard',
  }),
]);

const PACK_META_BY_ID: ReadonlyMap<DesignLexiconPackId, DesignLexiconPackMeta> = new Map(
  DESIGN_LEXICON_PACK_META.map((meta) => [meta.id, meta]),
);

/** Vite 코드 스플리팅을 보장하는 명시적 동적 import 맵(정적 import 금지). */
const PACK_CATALOG_LOADERS: Readonly<Record<DesignLexiconPackId, PackCatalogLoader>> = {
  'ui-core': () => import('./packs/ui-core'),
  'report-dataviz': () => import('./packs/report-dataviz'),
  'game-ui': () => import('./packs/game-ui'),
  'camera-lighting': () => import('./packs/camera-lighting'),
  'diagrams-flow': () => import('./packs/diagrams-flow'),
  'writing-docs': () => import('./packs/writing-docs'),
  'audio-haptics': () => import('./packs/audio-haptics'),
  'auth-pricing': () => import('./packs/auth-pricing'),
  'threed-materials': () => import('./packs/threed-materials'),
};

const packCatalogCache = new Map<DesignLexiconPackId, LexiconPackCatalogChunk>();
const inflightLoads = new Map<DesignLexiconPackId, Promise<LexiconPackCatalogChunk>>();

/** 팩 ID로 경량 메타 정보를 조회한다. */
export function getDesignLexiconPackMeta(
  packId: DesignLexiconPackId,
): DesignLexiconPackMeta | undefined {
  return PACK_META_BY_ID.get(packId);
}

/** 이미 메모리에 캐시된 팩 사전 청크를 동기 조회한다(미로드 시 `undefined`). */
export function getCachedPackCatalog(
  packId: DesignLexiconPackId,
): LexiconPackCatalogChunk | undefined {
  return packCatalogCache.get(packId);
}

/** 테스트 격리 및 캐시 초기화용: 로드된 팩 청크 캐시와 진행 중 로드를 모두 비운다. */
export function clearPackCache(): void {
  packCatalogCache.clear();
  inflightLoads.clear();
}

/**
 * 현재 켜진 `packIds`에 해당하는 사전 청크만 동적 로드해 반환한다.
 * - 중복 ID는 입력 순서를 유지하며 1회만 로드한다.
 * - 이미 캐시된 팩은 네트워크/디스크 재로드 없이 즉시 반환한다.
 * - `loadersOverride`는 단위 테스트용 DI 훅으로, 지정된 팩의 동적 로더를 대체한다.
 */
export async function loadActivePackCatalogs(
  packIds: readonly DesignLexiconPackId[],
  loadersOverride?: PackCatalogLoadersMap,
): Promise<readonly LexiconPackCatalogChunk[]> {
  if (packIds.length === 0) return [];

  const uniqueIds: DesignLexiconPackId[] = [];
  const seen = new Set<DesignLexiconPackId>();
  for (const id of packIds) {
    if (!seen.has(id) && PACK_META_BY_ID.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  if (uniqueIds.length === 0) return [];

  const tasks = uniqueIds.map(async (packId): Promise<LexiconPackCatalogChunk> => {
    const cached = packCatalogCache.get(packId);
    if (cached !== undefined) return cached;

    const existingPromise = inflightLoads.get(packId);
    if (existingPromise !== undefined) return existingPromise;

    const loader = loadersOverride?.[packId] ?? PACK_CATALOG_LOADERS[packId];
    const promise = loader()
      .then((mod) => {
        const chunk = mod.default;
        packCatalogCache.set(packId, chunk);
        return chunk;
      })
      .finally(() => {
        inflightLoads.delete(packId);
      });

    inflightLoads.set(packId, promise);
    return promise;
  });

  return Promise.all(tasks);
}
