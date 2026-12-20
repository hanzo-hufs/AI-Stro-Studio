/**
 * DEC-48(B-2): 멀티 프로젝트 백그라운드 현황 → 프로젝트 레일 배지.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectBackgroundStatus } from '../../../contracts/ipc-channels';
import { ProjectRail } from '../../../src/renderer/components/shell/ProjectRail';
import { DEMO_PROJECTS } from '../../../src/renderer/data/demo';
import { railBadges, toBgStatusMap } from '../../../src/renderer/logic/bg-status';

const status = (projectId: string, busyCount: number, approvalCount: number): ProjectBackgroundStatus => ({ projectId, busyCount, approvalCount, activeClis: busyCount > 0 ? ['claude'] : [], watching: true });

describe('배지 계산', () => {
  it('projectId로 찾고, 현황이 없으면 배지도 없다', () => {
    const map = toBgStatusMap([status('a', 2, 1)]);
    expect(map['a']).toMatchObject({ busyCount: 2, approvalCount: 1 });
    expect(railBadges(map['none'], false, 0)).toEqual({ approval: 0, busy: 0 });
  });

  it('현재 프로젝트에 승인 점이 이미 있으면 !N을 겹치지 않는다', () => {
    expect(railBadges(status('a', 1, 2), true, 2)).toEqual({ approval: 0, busy: 1 });
    expect(railBadges(status('a', 1, 2), false, 2)).toEqual({ approval: 2, busy: 1 });
    expect(railBadges(status('a', 0, 2), true, 0)).toEqual({ approval: 2, busy: 0 });
  });
});

describe('프로젝트 레일 렌더', () => {
  const noop = () => undefined;
  const render = (bgStatusMap: ReturnType<typeof toBgStatusMap>) =>
    renderToStaticMarkup(
      createElement(ProjectRail, { projects: DEMO_PROJECTS, activeId: 'demo-pnp', pendingCount: 0, settingsActive: false, bgStatusMap, onSelect: noop, onCreate: noop, onManage: noop, onSettings: noop }),
    );

  it('백그라운드 프로젝트에 가동 ●N · 승인 !N 배지와 안내 문구', () => {
    const html = render(toBgStatusMap([status('demo-ais', 2, 1)]));
    expect(html).toContain('●2');
    expect(html).toContain('!1');
    expect(html).toContain('백그라운드 2명 작업 중 · 전환해도 유지됨');
    expect(html).toContain('승인 요청 1건 대기 중');
  });

  it('가동·승인이 0이면 배지를 그리지 않는다', () => {
    const html = render(toBgStatusMap([status('demo-ais', 0, 0)]));
    expect(html).not.toContain('proj-badge');
  });
});
