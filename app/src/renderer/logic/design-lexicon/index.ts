/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 공용 코어 배럴 모듈.
 *
 * 주의: `./packs/*` 팩 본문 청크는 여기서 절대 정적 재수출하지 않는다
 * (`pack-registry.ts`의 `loadActivePackCatalogs`로 켜진 팩만 동적 로드).
 */
export * from './types';
export * from './pack-registry';
export * from './matcher';
export * from './inserter';
