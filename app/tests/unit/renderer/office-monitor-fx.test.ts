import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { computeOfficeScene, monitorFxClasses, monitorRect, workingMonitorDesks } from '../../../src/renderer/logic/office-scene';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';

describe('office monitor terminal-scroll animation', () => {
  it('작업 중인 Head와 Body의 책상을 모니터 애니메이션 대상으로 고른다', () => {
    const scene = computeOfficeScene(
      'startup',
      [
        { key: 'head', zone: 'war-room', working: true, active: true },
        { key: 'body-working', zone: 'island', working: true, active: true },
        { key: 'body-waiting', zone: 'island', working: false, active: true },
        { key: 'body-grave', zone: 'grave', working: true, active: true },
        { key: 'body-clinic', zone: 'clinic', working: true, active: true },
      ],

    );

    const desks = workingMonitorDesks(scene.desks);
    expect(desks.map((desk) => desk.botKey)).toEqual(['head', 'body-working']);
    const headMonitor = monitorRect(desks[0]!);
    expect(headMonitor.y + headMonitor.h).toBeLessThanOrEqual(scene.placements['head']!.y);
    expect(headMonitor.x + headMonitor.w).toBeLessThanOrEqual(scene.warRoom.x + scene.warRoom.w);
  });

  it('Head의 실제 SVG 효과는 BUSY에서만 나오고 애니메이션 설정을 따른다', () => {
    const head = { key: 'head', title: 'Head', sessionId: 's-head', role: { rank: 'Head' as const, dept: 'Head', cli: 'codex' as const, model: 'm', effort: 'high' as const } };
    const render = (state: 'IDLE_PROMPT' | 'BUSY', animated: boolean) =>
      renderToStaticMarkup(createElement(OfficeView, {
        sessions: [head], chats: {}, states: { head: state }, quota: null,
        settings: { ...DEFAULT_GLOBAL_SETTINGS, officeAnimation: animated ? '2fps' : 'static' }, theme: 'nocturne',
        selectedKey: null, onSelect: () => undefined,
      }));
    const busy = render('BUSY', true);
    expect(busy).toContain(`office-monitor-fx-scroll ${monitorFxClasses('head', true)}`);
    expect(busy).toMatch(/<clipPath[^>]+><rect x="0" y="0" width="22" height="8"/);
    expect(render('IDLE_PROMPT', true)).not.toContain('office-monitor-fx-scroll');
    expect(render('BUSY', false)).toContain(`office-monitor-fx-scroll ${monitorFxClasses('head', false)}`);
  });

  it('봇 키마다 결정적인 위상을 주고 애니메이션 비활성은 정지 클래스를 쓴다', () => {
    expect(monitorFxClasses('role-3', true)).toBe(monitorFxClasses('role-3', true));
    expect(monitorFxClasses('role-3', true)).toMatch(/^fx-phase-[0-7] is-animated$/);
    expect(monitorFxClasses('role-3', false)).toMatch(/^fx-phase-[0-7] is-paused$/);
  });
});
