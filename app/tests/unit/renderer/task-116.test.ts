import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addDismissedDoneBadge,
  isDismissedDoneBadge,
  parseDismissedDoneBadges,
} from '../../../src/renderer/logic/dismissed-done-badges';
import { composerHeightForLineCount } from '../../../src/renderer/logic/composer-size';
import { modelPillText } from '../../../src/renderer/logic/model-pill';

const src = (p: string) => readFileSync(resolve(__dirname, '../../../src/renderer', p), 'utf8');

describe('TASK-116 모델 알약', () => {
  it('팝업 문구에 출처·모델·강도·고비용 경고를 포함한다', () => {
    expect(modelPillText({ fromSession: true, model: 'GPT-6.2 Sol', effort: 'medium', highCost: true }))
      .toBe('세션이 알린 모델\n적용 · GPT-6.2 Sol + medium\n고비용 모델 경고');
  });

  it('알약 소스는 title 대신 aria-label과 호버 팝업을 사용한다', () => {
    const stage = src('components/session/SessionStage.tsx');
    expect(stage).toContain('aria-label={modelPillText');
    expect(stage).toContain('model-pill-popup');
    expect(stage).not.toMatch(/<span className=\{`model-pill[\s\S]*title=/);
  });
});

describe('TASK-116 오피스 완료 배지 닫기', () => {
  it('봇과 작업 ID 단위로 추가·조회하고 새 작업은 다시 표시한다', () => {
    let dismissed = addDismissedDoneBadge([], 'role-1', 'TASK-050');
    expect(isDismissedDoneBadge(dismissed, 'role-1', 'TASK-050')).toBe(true);
    expect(isDismissedDoneBadge(dismissed, 'role-1', 'TASK-051')).toBe(false);
  });

  it('깨진 JSON은 빈 상태로 시작하고 200개 상한을 유지한다', () => {
    expect(parseDismissedDoneBadges('{broken')).toEqual([]);
    let dismissed = [] as readonly (readonly [string, string])[];
    for (let i = 0; i < 205; i++) dismissed = addDismissedDoneBadge(dismissed, 'role-1', `TASK-${i}`);
    expect(dismissed).toHaveLength(200);
  });

  it('OfficeView 소스에 localStorage 저장과 닫기 동작이 있다', () => {
    const office = src('components/office/OfficeView.tsx');
    expect(office).toContain('DISMISSED_DONE_BADGES_KEY');
    expect(office).toContain('완료 배지 닫기');
  });
});

describe('TASK-116 입력창 크기와 빠른 지시 제거', () => {
  it('줄 수를 최소 38px부터 최대 160px로 계산한다', () => {
    expect(composerHeightForLineCount(1)).toBe(38);
    expect(composerHeightForLineCount(8)).toBe(160);
    expect(composerHeightForLineCount(20)).toBe(160);
  });

  it('빠른 지시 라벨·상수·칩 스타일이 제거되고 첨부·예약 UI는 남는다', () => {
    const composer = src('components/session/Composer.tsx');
    expect(composer).not.toContain('빠른 지시');
    expect(composer).not.toContain('const QUICK');
    expect(composer).toContain('onStageImage');
    expect(composer).toContain('예약');
    const css = src('styles/layout.css');
    expect(css).not.toContain('.q-chip');
    expect(css).toContain('resize: vertical');
  });
});
