import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectSummary, RemoteQueuedChatItem } from '../../contracts/ipc-channels';
import {
  mapDeskIdToRoleKey,
  mapSessionStateToDeskStatus,
  projectDeskStatusesByKey,
  projectQueuedByRoleToDesks,
} from '../../src/renderer/mobile/mobile-entry';

const sampleProject: Pick<ProjectSummary, 'id' | 'roles'> = {
  id: 'proj-1',
  roles: [
    { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high', scope: '', group: '지휘' },
    { rank: 'Body', dept: '코어팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium', scope: '', group: '코어' },
  ],
};

describe('v2.2.1 태블릿·모바일 예약 메시지 roleKey 매핑 및 초기 실행 상태 동기화', () => {
  it('SessionState를 모바일·태블릿 부서 상태로 정확히 매핑한다', () => {
    expect(mapSessionStateToDeskStatus('BUSY')).toBe('running');
    expect(mapSessionStateToDeskStatus('STARTING')).toBe('running');
    expect(mapSessionStateToDeskStatus('SWITCHING_MODEL')).toBe('running');
    expect(mapSessionStateToDeskStatus('AWAITING_USER_TUI')).toBe('waiting');
    expect(mapSessionStateToDeskStatus('PAUSED')).toBe('waiting');
    expect(mapSessionStateToDeskStatus('IDLE_PROMPT')).toBe('idle');
    expect(mapSessionStateToDeskStatus('EXITED')).toBe('idle');
    expect(mapSessionStateToDeskStatus(null)).toBeUndefined();
  });

  it('statusByKey(role-N)와 queuedByRole(role-N)을 deskId로 정확히 투영하고 역변환한다', () => {
    const statusProjected = projectDeskStatusesByKey(sampleProject, {
      'proj-1:role-0': 'running',
      'proj-1:role-1': 'waiting',
    });
    expect(statusProjected['proj-1:head']).toBe('running');
    expect(statusProjected['proj-1:body-1']).toBe('waiting');

    const item: RemoteQueuedChatItem = { id: 'q-1', text: '다음 작업', createdAt: '2026-12-26T00:00:00Z' };
    const queuedProjected = projectQueuedByRoleToDesks(sampleProject, { 'role-0': [item] });
    expect(queuedProjected['proj-1:head']).toEqual([item]);
    expect(mapDeskIdToRoleKey(sampleProject, 'proj-1:head')).toBe('role-0');
    expect(mapDeskIdToRoleKey(sampleProject, 'proj-1:body-1')).toBe('role-1');
  });

  it('tablet-entry.tsx는 raw deskId 대신 roleKey 변환과 projectQueuedByRoleToDesks를 사용한다', () => {
    const src = readFileSync(path.resolve(__dirname, '../../src/renderer/tablet/tablet-entry.tsx'), 'utf8');
    expect(src).toContain('projectQueuedByRoleToDesks(project, queuedByRole)');
    expect(src).toContain('mapDeskIdToRoleKey(project, deskId)');
    expect(src).toContain('projectDeskStatusesByKey(project, deskSessions.statusByKey)');
    expect(src).not.toContain('roleKey: deskId');
  });
});
