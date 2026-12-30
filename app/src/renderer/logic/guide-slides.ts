/**
 * 사용 가이드 슬라이드 · 콜아웃 핀 카탈로그.
 * WebP 이미지는 Vite 정적 import 로 오프라인 번들한다.
 */

import type { GuideTrackId } from './guide-docs';
import { getGuideTrack, parseGuideSections } from './guide-docs';
import officeOverviewUrl from '../assets/guide-slides/01-office-overview.webp';
import headChatUrl from '../assets/guide-slides/02-head-chat.webp';
import inspectorMemoUrl from '../assets/guide-slides/03-inspector-memo.webp';
import approvalCenterUrl from '../assets/guide-slides/04-approval-center.webp';
import workTreeUrl from '../assets/guide-slides/05-work-tree.webp';
import previewPaneUrl from '../assets/guide-slides/06-preview-pane.webp';
import settingsPermissionsUrl from '../assets/guide-slides/07-settings-permissions.webp';
import settingsOrgUrl from '../assets/guide-slides/08-settings-org.webp';
import setupWizardUrl from '../assets/guide-slides/09-setup-wizard.webp';
import sidebarQuotaUrl from '../assets/guide-slides/10-sidebar-quota.webp';
import officeAtelierUrl from '../assets/guide-slides/11-office-atelier.webp';
import mcpToolboxUrl from '../assets/guide-slides/12-mcp-toolbox.webp';
import bodyProgressModelUrl from '../assets/guide-slides/13-body-progress-model.webp';
import orgProposalMcpUrl from '../assets/guide-slides/14-org-proposal-mcp.webp';
import remoteMobilePairUrl from '../assets/guide-slides/15-remote-mobile-pair.webp';
import projectImportExportUrl from '../assets/guide-slides/16-project-import-export.webp';
import tabletPortraitOfficeUrl from '../assets/guide-slides/17-tablet-portrait-office.webp';
import settingsLabsUrl from '../assets/guide-slides/18-settings-labs.webp';

export interface GuideCalloutPin {
  readonly num: number;
  readonly xPct: number;
  readonly yPct: number;
  readonly label: string;
  readonly detail: string;
}

export interface GuideSlide {
  readonly id: string;
  readonly imageUrl: string;
  readonly title: string;
  readonly caption: string;
  readonly pins: readonly GuideCalloutPin[];
}

const pin = (num: number, xPct: number, yPct: number, label: string, detail: string): GuideCalloutPin =>
  Object.freeze({ num, xPct, yPct, label, detail });

export const GUIDE_SLIDES: readonly GuideSlide[] = Object.freeze([
  Object.freeze({
    id: '01-office-overview',
    imageUrl: officeOverviewUrl,
    title: '3층 오피스 한눈에 보기',
    caption: '지휘실·컨펌 보드·보건실과 실무 봇이 한 건물에 모여 있습니다. 왼쪽 위 간판이 지금 연 프로젝트 이름입니다.',
    pins: Object.freeze([
      pin(1, 16, 8, '프로젝트 간판', '지금 연 예시 프로젝트 이름이 건물 위에 붙습니다.'),
      pin(2, 48, 22, '3층 지휘실', 'Head 가 계획을 세우고 실무팀에 일을 나누는 자리입니다.'),
      pin(3, 74, 28, '컨펌 보드', '승인이 필요한 일이 게시판처럼 모여 보입니다.'),
      pin(4, 38, 52, '2층 실무석', '각 AI 봇이 맡은 부서 자리에 앉아 작업 상태를 보여 줍니다.'),
      pin(5, 58, 78, '1층 공용 공간', '대기·이동 중인 봇과 출입 동선이 보입니다.'),
    ]),
  }),
  Object.freeze({
    id: '02-head-chat',
    imageUrl: headChatUrl,
    title: '지휘실 대화창',
    caption: 'Head 에게 할 일을 글로 보냅니다. 입력창에 / 를 치면 명령어가, @ 를 치면 부서 이름이 뜹니다.',
    pins: Object.freeze([
      pin(1, 42, 18, '대화 본문', '주고받은 말과 진행 상태가 여기에 쌓입니다.'),
      pin(2, 42, 78, '입력창', '메시지를 쓰고 전송합니다. Shift+Enter 로 줄을 바꿀 수 있습니다.'),
      pin(3, 42, 68, '명령 자동완성', '/ 를 누르면 문맥 압축·새 대화·중단 같은 명령이 목록으로 열립니다.'),
      pin(4, 72, 86, '전송', '작성이 끝나면 전송 버튼으로 Head 에게 보냅니다.'),
    ]),
  }),
  Object.freeze({
    id: '03-inspector-memo',
    imageUrl: inspectorMemoUrl,
    title: '오른쪽 세션 관제',
    caption: '지시서 배정, 아이디어 메모, 진행 중·대기열을 한 칸에서 살핍니다.',
    pins: Object.freeze([
      pin(1, 82, 16, '지시서 배정', '새로 나온 지시서가 실무 세션으로 넘어가기 전 대기합니다.'),
      pin(2, 82, 42, '아이디어 메모', '이 PC 에만 저장되는 짧은 메모입니다. 보낼 항목만 Head 에게 전달됩니다.'),
      pin(3, 82, 68, '진행 중', '지금 손이 가고 있는 작업 목록입니다.'),
      pin(4, 82, 86, '대기열', '아직 시작하지 않은 예약 메시지가 줄 서 있습니다.'),
    ]),
  }),
  Object.freeze({
    id: '04-approval-center',
    imageUrl: approvalCenterUrl,
    title: '통합 컨펌함',
    caption: '파일 수정·명령 실행·민감 작업처럼 한 번 더 확인이 필요한 일이 한곳에 모입니다.',
    pins: Object.freeze([
      pin(1, 28, 12, '화면 제목', '지금 열려 있는 컨펌함과 대기 건수를 보여 줍니다.'),
      pin(2, 48, 22, '필터', '승인·거절·전체 보기 등으로 목록을 좁힐 수 있습니다.'),
      pin(3, 48, 48, '대기 카드', '각 카드에서 무엇을 허용할지 고릅니다.'),
      pin(4, 78, 18, '원격 안내', '자리비움 중에도 모바일·태블릿·노트북 전용 앱에서 같은 승인 목록을 확인할 수 있습니다.'),
    ]),
  }),
  Object.freeze({
    id: '05-work-tree',
    imageUrl: workTreeUrl,
    title: '작업 트리',
    caption: '할 일의 앞뒤 관계와 타임라인을 그림으로 봅니다. 검색과 확대율로 원하는 칸을 찾습니다.',
    pins: Object.freeze([
      pin(1, 22, 12, '보기 탭', '트리·표·타임라인·논의 칸을 오갑니다.'),
      pin(2, 48, 12, '검색', '접혀 있는 끝난 기록까지 찾아 펼칩니다.'),
      pin(3, 78, 12, '확대율', '그림이 작으면 키우고, 한눈에 보려면 줄입니다.'),
      pin(4, 48, 48, '작업 카드', '담당 AI 와 상태가 카드로 이어져 있습니다.'),
    ]),
  }),
  Object.freeze({
    id: '06-preview-pane',
    imageUrl: previewPaneUrl,
    title: '문서·코드 미리보기',
    caption: '라이브러리에서 고른 마크다운·코드·미디어를 앱 안에서 바로 봅니다. 작업 폴더 밖 파일은 열리지 않습니다.',
    pins: Object.freeze([
      pin(1, 78, 10, '라이브러리 제목', '미리보기 칸의 이름과 닫기 버튼이 있습니다.'),
      pin(2, 78, 22, '목록·종류', '문서·코드·영상 같은 종류 표시와 목록 돌아가기가 있습니다.'),
      pin(3, 60, 52, '미리보기 본문', '고른 파일이 여기에 그려집니다.'),
    ]),
  }),
  Object.freeze({
    id: '07-settings-permissions',
    imageUrl: settingsPermissionsUrl,
    title: '보안·권한 설정',
    caption: '기본 편집 권한과 AI 안전 심사, 화면 조작(Computer Use)을 켜고 끕니다. 화면 조작은 AI 다섯까지 고를 수 있습니다.',
    pins: Object.freeze([
      pin(1, 18, 22, '설정 목차', '보안 · 기본 권한 탭을 열면 안전과 권한 설정을 확인할 수 있습니다.'),
      pin(2, 58, 28, 'AI 안전 심사', '모호한 로컬 명령을 두 단계로 걸러 자동 판별합니다.'),
      pin(3, 58, 52, '편집 권한', '직접 확인부터 읽기 전용까지 기본 모드를 고릅니다.'),
      pin(4, 58, 76, '화면 조작', 'Claude·Codex·Grok·Gemini·Copilot 중 쓸 AI 만 켭니다. 기본은 모두 꺼짐입니다.'),
    ]),
  }),
  Object.freeze({
    id: '08-settings-org',
    imageUrl: settingsOrgUrl,
    title: '조직·배정·권한대행',
    caption: '누가 일을 맡을지, 한도가 닳았을 때 누구로 넘길지를 정합니다. 부서 이름 수정은 왼쪽 조직도에서도 할 수 있습니다.',
    pins: Object.freeze([
      pin(1, 18, 28, '배정 목차', '자동 배정과 권한대행 설정으로 들어갑니다.'),
      pin(2, 58, 32, '자동 배정', '새 지시서를 어느 부서·모델에 줄지 규칙을 정합니다.'),
      pin(3, 58, 58, '권한대행', 'Head 나 Body 가 멈추면 미리 정한 순서로 자리를 넘깁니다.'),
      pin(4, 58, 78, '요금제 힌트', '모델 추천은 구독 한도를 함께 봅니다. 상세 요금제는 AI 요금제 칸에 있습니다.'),
    ]),
  }),
  Object.freeze({
    id: '09-setup-wizard',
    imageUrl: setupWizardUrl,
    title: '새 프로젝트 Set-UP',
    caption: '프로젝트를 만든 뒤 인터뷰와 조직 구성을 안내합니다. 가운데 슬라이더로 속도(1)와 토큰 절약(5) 사이를 고릅니다.',
    pins: Object.freeze([
      pin(1, 22, 10, '진행 단계', '기획 파악 → 조직도 → 자동 셋업 → 지휘실 인계 순입니다.'),
      pin(2, 68, 42, '속도·절약 슬라이더', '1은 가장 빠르고 5는 토큰을 가장 아끼는 구성입니다.'),
      pin(3, 68, 62, '역할 카드', '지휘실과 실무팀의 AI·모델·담당 범위가 미리 짜입니다.'),
      pin(4, 32, 78, '안내 확인', '권한 부여와 비상 정지 안내를 읽은 뒤에 자동 셋업이 시작됩니다.'),
    ]),
  }),
  Object.freeze({
    id: '10-sidebar-quota',
    imageUrl: sidebarQuotaUrl,
    title: '한도·자리비움·긴급 정지',
    caption: '왼쪽 아래에서 AI 남은 한도를 보고, 자리비움과 긴급 정지를 바로 누릅니다.',
    pins: Object.freeze([
      pin(1, 14, 72, 'AI 잔여 한도', '구독별로 남은 양을 막대로 보여 줍니다. 줄에 마우스를 올리면 자세한 창이 뜹니다.'),
      pin(2, 28, 58, '한도 팝오버', '창별 남은 양과 이번 대화가 쓴 토큰을 펼쳐 봅니다.'),
      pin(3, 14, 88, '자리비움', '자리를 비울 때 켭니다. 켜져 있으면 더 엄격한 보호가 적용됩니다.'),
      pin(4, 22, 88, '긴급 정지', '두 번 누르면 모든 자동 실행과 화면 조작을 즉시 멈춥니다.'),
    ]),
  }),
  Object.freeze({
    id: '11-office-atelier',
    imageUrl: officeAtelierUrl,
    title: '소규모 아틀리에 오피스',
    caption: '1~4명 단층 와이드 스튜디오에서 지휘실·협업 데스크·컨펌 보드·보건 코너·야외 묘지가 한 화면에 보입니다.',
    pins: Object.freeze([
      pin(1, 28, 41, '프로젝트 간판', '지금 연 예시 프로젝트 이름이 건물 위에 붙습니다.'),
      pin(2, 27, 56, '좌측 지휘실', 'Head가 계획을 세우고 실무팀에 일을 나누는 자리입니다.'),
      pin(3, 42, 56, '3인 협업 데스크', '실무 봇 세 명이 한 스튜디오 책상에 모여 작업 상태를 보여 줍니다.'),
      pin(4, 53, 46, '컨펌·보건·묘지', '우상단 컨펌 보드, 우측 보건 침대, 바깥 묘지가 단층 동선에 붙어 있습니다.'),
    ]),
  }),
  Object.freeze({
    id: '12-mcp-toolbox',
    imageUrl: mcpToolboxUrl,
    title: 'MCP 도구함 2단 현황판',
    caption: '프로젝트 설정의 MCP 도구함에서 연결된 도구와 아직 꺼 둔 도구를 확인하고 조직 개편으로 도입을 시작합니다.',
    pins: Object.freeze([
      pin(1, 33, 34, 'MCP 도구함', 'MCP 현황판은 프로젝트 설정의 MCP 도구함에 있습니다.'),
      pin(2, 52, 26, '연결된 MCP', '이미 켜 둔 Local Verify가 위쪽 카드로 모입니다.'),
      pin(3, 50, 42, '미연결 MCP', '아직 꺼 둔 공식 프리셋이 흐림 카드로 아래에 남습니다.'),
      pin(4, 64, 40, '조직 개편으로 도입하기', '미연결 도구를 Head 조직 개편 제안으로 넘기는 버튼입니다.'),
    ]),
  }),
  Object.freeze({
    id: '13-body-progress-model',
    imageUrl: bodyProgressModelUrl,
    title: '실무진 채팅과 모델 전환',
    caption: 'Body 채팅 상단에서 현재 모델을 확인하고, 입력창에서 바로 끼어들거나 예약 전송합니다.',
    pins: Object.freeze([
      pin(1, 30, 11, '실무진 헤더', '문서팀 Codex Body 채팅방입니다.'),
      pin(2, 44, 11, '모델 전환 칩', '현재 모델은 기본 · GPT-6.2 Sol + medium 입니다.'),
      pin(3, 40, 90, '입력창', '실무진에게 보낼 본문이 여기에 모입니다.'),
      pin(4, 58, 90, '강제 전송', '진행 중인 턴을 중단하고 강제 전송하거나 예약 전송합니다.'),
    ]),
  }),
  Object.freeze({
    id: '14-org-proposal-mcp',
    imageUrl: orgProposalMcpUrl,
    title: '조직 개편 제안과 연결 예정 MCP',
    caption: '지휘실 대화에 전·후 조직도, 연결 예정 MCP 배지, 근거 지표가 한 카드로 모입니다.',
    pins: Object.freeze([
      pin(1, 38, 36, '전·후 조직도', '지금 조직과 개편 후 조직을 나란히 비교합니다.'),
      pin(2, 32, 48, '연결 예정 MCP', '승인하면 자동으로 켜질 MCP 도구 배지입니다.'),
      pin(3, 42, 58, '근거 지표', '대기 작업 12건, 조사 요청 비율 38%, 예상 단축 하루 2시간을 숫자로 보여 줍니다.'),
      pin(4, 70, 12, '나중에 결정', '지금 승인하기 어려우면 팝업을 닫고 인스펙터에서 다시 열 수 있습니다.'),
    ]),
  }),
  Object.freeze({
    id: '15-remote-mobile-pair',
    imageUrl: remoteMobilePairUrl,
    title: '스마트폰·태블릿을 집 PC에 연결하기',
    caption: '원격 호스트를 켜고 저장한 뒤 새 기기를 등록하세요. 연결할 때는 PC에서 새 QR을 만드세요.',
    pins: Object.freeze([
      pin(1, 44, 48, 'QR 코드', 'AI-Stro 앱의 [QR 코드 스캔]으로 찍으세요. PC에서 코드를 클릭하면 커집니다.'),
      pin(2, 48, 63, '6자리 코드', '직접 연결 정보를 입력할 때는 PC에 표시된 6자리 코드를 확인하세요.'),
      pin(3, 54, 35, 'USB 바로 연결', 'USB 디버깅을 켠 Android 기기를 케이블로 꽂고 이 버튼을 누르세요.'),
      pin(4, 50, 18, 'Quick+Gist', '집 밖에서 연결하려면 PC에서 한 번 설정하세요.'),
    ]),
  }),
  Object.freeze({
    id: '16-project-import-export',
    imageUrl: projectImportExportUrl,
    title: '내보낸 프로젝트를 새 폴더에 복원하기',
    caption: '새 프로젝트 마법사에서 [프로젝트 불러오기]를 누르면 안전 검사부터 시작합니다.',
    pins: Object.freeze([
      pin(1, 19, 43, '파일 · 위험검사', '압축 파일의 형식, 버전과 위험 항목을 검사합니다.'),
      pin(2, 35, 43, '복원 위치 · 충돌 확인', '복원할 폴더를 고르고 기존 폴더와 겹치는지 확인합니다.'),
      pin(3, 48, 43, '복원 실행', '검사 결과와 복원 위치를 확인한 뒤 프로젝트를 복원합니다.'),
      pin(4, 9, 58, '압축 파일 선택', 'AI-Stro에서 내보낸 .aistro.zip 파일을 선택하세요.'),
    ]),
  }),
  Object.freeze({
    id: '17-tablet-portrait-office',
    imageUrl: tabletPortraitOfficeUrl,
    title: '태블릿을 세로로 돌려 오피스 보기',
    caption: '화면이 세로로 좁아지면 2D 오피스가 세로 배치로 바뀝니다.',
    pins: Object.freeze([
      pin(1, 47, 30, '지휘 브리지', '사옥 위층에서 지휘실 상태를 확인하세요.'),
      pin(2, 64, 30, '통합 컨펌 보드', '위층 오른쪽 보드에서 대기 중인 승인 요청을 확인합니다.'),
      pin(3, 47, 42, '2열 스튜디오', '중앙 복도 양쪽에서 각 실무 부서의 상태를 볼 수 있습니다.'),
      pin(4, 47, 74, '보건실과 야외 묘지', '아래쪽 왼편은 보건실, 오른편은 야외 묘지입니다.'),
    ]),
  }),
  Object.freeze({
    id: '18-settings-labs',
    imageUrl: settingsLabsUrl,
    title: '전역 설정에서 실험 기능 찾기',
    caption: '시스템 · CLI · 업데이트 탭 위쪽에 실험 기능 세 가지가 모여 있습니다. 필요한 기능만 켜세요.',
    pins: Object.freeze([
      pin(1, 40, 71, '시스템 · CLI · 업데이트', '전역 설정에서 이 탭을 엽니다.'),
      pin(2, 54, 13, '디자인·전문 용어 도우미', '디자인 용어를 쓰면서 뜻과 쓰임을 확인할 수 있습니다.'),
      pin(3, 53, 26, '대용량 파일 드라이브 백업', '드라이브 백업 기능을 켜면 연결과 백업 설정이 펼쳐집니다.'),
      pin(4, 51, 37, 'Claude Code Mode', '기능을 켜면 다음에 시작하는 Claude 세션부터 적용됩니다.'),
    ]),
  }),
]);

const SLIDE_BY_ID = new Map(GUIDE_SLIDES.map((slide) => [slide.id, slide]));

const HOW_TO_USE_SECTION_SLIDES: Readonly<Record<string, readonly string[]>> = {
  'chapter-1': ['07-settings-permissions', '10-sidebar-quota'],
  'chapter-2': ['09-setup-wizard', '08-settings-org', '11-office-atelier', '16-project-import-export'],
  'chapter-3': ['02-head-chat', '06-preview-pane'],
  'chapter-4': ['11-office-atelier', '01-office-overview', '13-body-progress-model', '05-work-tree', '17-tablet-portrait-office'],
  'chapter-5': ['12-mcp-toolbox', '14-org-proposal-mcp', '18-settings-labs'],
  'chapter-6': ['15-remote-mobile-pair', '10-sidebar-quota', '08-settings-org', '13-body-progress-model'],
  'chapter-7': ['04-approval-center', '03-inspector-memo', '05-work-tree'],
};

const PRODUCT_MANUAL_SECTION_SLIDES: Readonly<Record<string, readonly string[]>> = {
  pn: ['01-office-overview'],
  'chapter-2': ['01-office-overview', '05-work-tree'],
  'm-01': ['07-settings-permissions', '09-setup-wizard'],
  'm-02': ['09-setup-wizard', '08-settings-org', '16-project-import-export'],
  'm-03': ['01-office-overview', '02-head-chat', '03-inspector-memo'],
  'm-04': ['02-head-chat', '13-body-progress-model'],
  'm-05': ['02-head-chat', '10-sidebar-quota'],
  'm-06': ['06-preview-pane', '14-org-proposal-mcp'],
  'm-07': ['05-work-tree'],
  'm-08': ['04-approval-center', '07-settings-permissions'],
  'm-09': ['15-remote-mobile-pair', '10-sidebar-quota'],
  'm-10': ['10-sidebar-quota', '08-settings-org'],
  'm-11': ['01-office-overview', '11-office-atelier', '17-tablet-portrait-office'],
  'm-12': ['05-work-tree', '06-preview-pane'],
  'm-13': ['07-settings-permissions', '08-settings-org', '12-mcp-toolbox', '18-settings-labs'],
  'm-14': ['10-sidebar-quota'],
};

const SECTION_SLIDES: Readonly<Record<GuideTrackId, Readonly<Record<string, readonly string[]>>>> = {
  'how-to-use': HOW_TO_USE_SECTION_SLIDES,
  'product-manual': PRODUCT_MANUAL_SECTION_SLIDES,
};

function slidesFromIds(ids: readonly string[] | undefined): readonly GuideSlide[] {
  if (!ids) return [];
  const out: GuideSlide[] = [];
  for (const id of ids) {
    const slide = SLIDE_BY_ID.get(id);
    if (slide) out.push(slide);
  }
  return out;
}

export function getSlidesForGuideSection(trackId: GuideTrackId, sectionId: string): readonly GuideSlide[] {
  return slidesFromIds(SECTION_SLIDES[trackId]?.[sectionId]);
}

export function getAllSlidesForTrack(trackId: GuideTrackId): readonly GuideSlide[] {
  const seen = new Set<string>();
  const out: GuideSlide[] = [];
  for (const section of parseGuideSections(getGuideTrack(trackId).source)) {
    for (const slide of getSlidesForGuideSection(trackId, section.id)) {
      if (seen.has(slide.id)) continue;
      seen.add(slide.id);
      out.push(slide);
    }
  }
  return out;
}

const CIRCLED_DIGITS = [
  '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩',
  '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳',
] as const;

export function formatCircledPinNumber(num: number): string {
  if (Number.isInteger(num) && num >= 1 && num <= CIRCLED_DIGITS.length) {
    return CIRCLED_DIGITS[num - 1]!;
  }
  return String(num);
}

export function stepSlideIndex(current: number, delta: number, count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const total = Math.floor(count);
  const safeCurrent = Number.isFinite(current) ? Math.floor(current) : 0;
  const safeDelta = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return (((safeCurrent + safeDelta) % total) + total) % total;
}

export function clampSlideIndex(index: number, count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const total = Math.floor(count);
  const safe = Number.isFinite(index) ? Math.floor(index) : 0;
  return Math.max(0, Math.min(safe, total - 1));
}
