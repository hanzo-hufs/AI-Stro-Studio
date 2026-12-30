/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 9팩 공용 프리뷰 라우터.
 * - 반드시 9개 팩 프리뷰를 `React.lazy(() => import('./packs/...'))`로 동적 분리(정적 import 금지).
 * - DEC-33 준수: 인라인 스타일 속성 0건.
 */
import { Suspense, lazy } from 'react';
import type { ComponentType, LazyExoticComponent } from 'react';
import type { DesignLexiconPackId } from '../../../logic/design-lexicon';

export interface PackPreviewProps {
  readonly previewId: string;
  readonly audioPresetId?: string;
  readonly audioMuted?: boolean;
}

export interface PackPreviewRouterProps extends PackPreviewProps {
  readonly packId: DesignLexiconPackId;
}

type LazyPackPreview = LazyExoticComponent<ComponentType<PackPreviewProps>>;

const PACK_PREVIEW_COMPONENTS: Readonly<Record<DesignLexiconPackId, LazyPackPreview>> = {
  'ui-core': lazy(() => import('./packs/UiCorePreviews')),
  'report-dataviz': lazy(() => import('./packs/ReportDatavizPreviews')),
  'game-ui': lazy(() => import('./packs/GameUiPreviews')),
  'camera-lighting': lazy(() => import('./packs/CameraLightingPreviews')),
  'diagrams-flow': lazy(() => import('./packs/DiagramsFlowPreviews')),
  'writing-docs': lazy(() => import('./packs/WritingDocsPreviews')),
  'audio-haptics': lazy(() => import('./packs/AudioHapticsPreviews')),
  'auth-pricing': lazy(() => import('./packs/AuthPricingPreviews')),
  'threed-materials': lazy(() => import('./ThreeDMaterialsPreviews')),
};

interface AudioPreviewModuleLike {
  readonly stopAllLexiconAudio?: () => void;
}

interface LexiconAudioWindow {
  readonly stopAllLexiconAudio?: () => void;
}

/**
 * 사운드·햅틱 팩 피커가 닫히거나 음소거될 때 재생 중인 프리뷰 오디오·진동을 안전하게 정리한다.
 * - 오디오 팩이 실제로 활성화된 적이 있을 때만 호출하므로 미선택 팩 청크를 불필요하게 내려받지 않는다.
 */
export function stopLexiconAudioSafely(): void {
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('dlx:stop-audio'));
    } catch {
      // CustomEvent 미지원 환경 무시
    }
    try {
      (window as unknown as LexiconAudioWindow).stopAllLexiconAudio?.();
    } catch {
      // 전역 훅 미존재/오류 무시
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(0);
    } catch {
      // 진동 API 제한 환경 무시
    }
  }

  void import('./packs/AudioHapticsPreviews')
    .then((mod) => {
      const audioMod = mod as unknown as AudioPreviewModuleLike;
      if (typeof audioMod.stopAllLexiconAudio === 'function') {
        audioMod.stopAllLexiconAudio();
      }
    })
    .catch(() => {
      // 선택적 오디오 모듈 미로드/미지원 시 무시
    });
}

export function PackPreviewRouter({
  packId,
  previewId,
  audioPresetId,
  audioMuted = true,
}: PackPreviewRouterProps) {
  const PackComponent = PACK_PREVIEW_COMPONENTS[packId];
  if (!PackComponent) {
    return <div className="dlx-preview" aria-hidden="true" />;
  }

  return (
    <Suspense fallback={<div className="dlx-preview" aria-hidden="true" />}>
      <PackComponent
        previewId={previewId}
        audioPresetId={audioPresetId}
        audioMuted={audioMuted}
      />
    </Suspense>
  );
}
