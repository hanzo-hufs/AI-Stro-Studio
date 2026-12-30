/**
 * 실험실 AI 커스텀 테마 스튜디오 기본 제공 감성 일러스트 WebP(1280×800) 정적 에셋 맵.
 * Vite 빌드 시 별도 `.webp` 파일로 분리되어 초기 JS 번들을 비대화하지 않는다.
 */
import christmasTreeUrl from './christmas-tree.webp';
import hanRiverBridgeUrl from './han-river-bridge.webp';
import rainyWindowUrl from './rainy-window.webp';
import warmCafeUrl from './warm-cafe.webp';
import starryCosmosUrl from './starry-cosmos.webp';
import sunsetOceanUrl from './sunset-ocean.webp';

export const BUILTIN_SCENE_ASSET_URLS: Readonly<Record<string, string>> = {
  'christmas-tree': christmasTreeUrl,
  'han-river-bridge': hanRiverBridgeUrl,
  'rainy-window': rainyWindowUrl,
  'warm-cafe': warmCafeUrl,
  'starry-cosmos': starryCosmosUrl,
  'sunset-ocean': sunsetOceanUrl,
};
