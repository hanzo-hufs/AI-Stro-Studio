import { describe, expect, it } from 'vitest';
import { START_KICKOFF_PROMPT, canEnterStudio, createKickoffLedger, setupPhase } from '../../../src/renderer/logic/setup-phase';

/**
 * TASK-020 E2E 발견 버그 회귀: 초기 셋업 팝업이 Head 세션 "종료"와 "시작 실패"를 구분하지 못해
 * 시작 실패 시 끝없이 "초기화 중"으로 남았다. 팝업이 보여 줄 단계를 한 곳에서 판정한다.
 */
describe('setupPhase', () => {
  it('Head 세션이 입력 대기에 도달하면 준비 완료', () => {
    expect(setupPhase('IDLE_PROMPT', null)).toBe('ready');
  });

  it('최초 동의·신뢰 화면은 터미널 확인 단계', () => {
    expect(setupPhase('AWAITING_USER_TUI', null)).toBe('tui');
  });

  it('세션이 종료되면 종료 단계', () => {
    expect(setupPhase('EXITED', null)).toBe('exited');
  });

  it('세션이 만들어지지 않았고 시작 오류가 있으면 시작 실패(무한 대기 금지)', () => {
    expect(setupPhase(undefined, 'codex.cmd을(를) PATH에서 찾지 못했습니다.')).toBe('failed');
  });

  it('아직 상태가 없고 오류도 없으면 진행 중', () => {
    expect(setupPhase(undefined, null)).toBe('running');
    expect(setupPhase('STARTING', null)).toBe('running');
    expect(setupPhase('BUSY', null)).toBe('running');
  });

  it('살아 있는 세션 상태가 지난 시작 오류보다 우선한다', () => {
    expect(setupPhase('IDLE_PROMPT', '이전 시도 실패')).toBe('ready');
    expect(setupPhase('BUSY', '이전 시도 실패')).toBe('running');
  });

  it('종료된 세션을 다시 시작하다 실패하면 시작 실패로 알린다', () => {
    expect(setupPhase('EXITED', '다시 시작 실패')).toBe('failed');
  });
});

/**
 * TASK-021 REQ-2(DEC-35): 새 프로젝트를 만든 직후 Head 세션이 처음 입력 대기에 도달하면
 * START.md 킥오프 지시를 프로젝트당 정확히 한 번만 보낸다.
 */
describe('START.md 킥오프', () => {
  const PROJECT = 'proj-a';
  const armed = () => {
    const ledger = createKickoffLedger();
    const token = {};
    ledger.arm(PROJECT, token);
    return { ledger, token };
  };

  it('킥오프 문장은 지시서(DEC-35)의 문장에서 질문 형식만 Head 고정 규칙 R4(DEC-80)로 바꾼 것 그대로다', () => {
    expect(START_KICKOFF_PROMPT).toBe(
      'START.md와 _ai_hub/00_plan/ROSTER.md를 읽고, 프로젝트 주제에 대해 80% 이상 이해할 수 있도록 핵심 질문 3~5개를 논안과 1안·2안(필요하면 추천안과 이유) 형식으로 한국어로 먼저 물어봐 주세요.',
    );
    expect(START_KICKOFF_PROMPT).not.toContain('선택지+추천안');
    expect(START_KICKOFF_PROMPT).not.toMatch(/[\r\n]/);
  });

  it('① 최초 동의·신뢰 화면(TUI)이나 준비 전 상태에서는 보내지 않는다', () => {
    const { ledger } = armed();
    for (const state of ['AWAITING_USER_TUI', 'STARTING', 'BUSY', 'PAUSED', 'SWITCHING_MODEL', 'EXITED', undefined] as const) {
      expect(ledger.claim(PROJECT, state), String(state)).toBe(false);
    }
    expect(ledger.status(PROJECT)).toBe('waiting');
  });

  it('② 동의를 마치고 입력 대기에 도달하면 정확히 한 번 보낸다', () => {
    const { ledger } = armed();
    expect(ledger.claim(PROJECT, 'AWAITING_USER_TUI')).toBe(false);
    expect(ledger.claim(PROJECT, 'IDLE_PROMPT')).toBe(true);
    expect(ledger.status(PROJECT)).toBe('sent');
    expect(ledger.claim(PROJECT, 'IDLE_PROMPT')).toBe(false);
  });

  it('③ 세션 재시작·화면 이동(같은 셋업 다시 표시)에도 다시 보내지 않는다', () => {
    const { ledger, token } = armed();
    expect(ledger.claim(PROJECT, 'IDLE_PROMPT')).toBe(true);
    // 킥오프 응답 → 다시 입력 대기
    expect(ledger.claim(PROJECT, 'BUSY')).toBe(false);
    expect(ledger.claim(PROJECT, 'IDLE_PROMPT')).toBe(false);
    // Head 세션 종료 → 다시 시작 → 입력 대기
    expect(ledger.claim(PROJECT, 'EXITED')).toBe(false);
    expect(ledger.claim(PROJECT, 'STARTING')).toBe(false);
    expect(ledger.claim(PROJECT, 'IDLE_PROMPT')).toBe(false);
    // 화면이 다시 그려져 같은 셋업이 또 등록돼도 상태는 유지된다.
    ledger.arm(PROJECT, token);
    expect(ledger.status(PROJECT)).toBe('sent');
    expect(ledger.claim(PROJECT, 'IDLE_PROMPT')).toBe(false);
  });

  it('셋업을 거치지 않은 프로젝트(기존 프로젝트 열기·앱 재시작 뒤)에는 보내지 않는다', () => {
    const ledger = createKickoffLedger();
    expect(ledger.status('opened')).toBeNull();
    expect(ledger.claim('opened', 'IDLE_PROMPT')).toBe(false);
    expect(ledger.status('opened')).toBeNull();
  });

  it('프로젝트마다 따로 센다', () => {
    const { ledger } = armed();
    ledger.arm('proj-b', {});
    expect(ledger.claim(PROJECT, 'IDLE_PROMPT')).toBe(true);
    expect(ledger.status('proj-b')).toBe('waiting');
    expect(ledger.claim('proj-b', 'IDLE_PROMPT')).toBe(true);
    expect(ledger.claim('proj-b', 'IDLE_PROMPT')).toBe(false);
  });

  it('같은 경로에 프로젝트를 새로 만들면(새 셋업) 그 프로젝트의 킥오프를 한 번 보낸다', () => {
    const { ledger } = armed();
    expect(ledger.claim(PROJECT, 'IDLE_PROMPT')).toBe(true);
    ledger.arm(PROJECT, {});
    expect(ledger.status(PROJECT)).toBe('waiting');
    expect(ledger.claim(PROJECT, 'IDLE_PROMPT')).toBe(true);
    expect(ledger.claim(PROJECT, 'IDLE_PROMPT')).toBe(false);
  });

  it('킥오프를 보낸 뒤에는 Head가 응답 중(BUSY)이어도 준비 완료로 보고 입장할 수 있다', () => {
    expect(setupPhase('BUSY', null, 'waiting')).toBe('running');
    expect(setupPhase('BUSY', null, 'sent')).toBe('ready');
    expect(setupPhase('IDLE_PROMPT', null, 'sent')).toBe('ready');
    // 세션 정보가 아직 없으면(다시 시작 직후 등) 진행 중으로 둔다.
    expect(setupPhase(undefined, null, 'sent')).toBe('running');
    expect(canEnterStudio('ready', 'waiting')).toBe(true);
    expect(canEnterStudio('running', 'waiting')).toBe(false);
    expect(canEnterStudio('tui', 'waiting')).toBe(false);
    // 킥오프 뒤 Head가 권한 확인 화면을 띄워도 지휘실로 들어갈 수 있다(터미널 안내는 그대로 보여 준다).
    expect(setupPhase('AWAITING_USER_TUI', null, 'sent')).toBe('tui');
    expect(canEnterStudio('tui', 'sent')).toBe(true);
    // 끝난 세션은 킥오프 여부와 무관하게 종료·실패로 알린다.
    expect(setupPhase('EXITED', null, 'sent')).toBe('exited');
    expect(setupPhase('EXITED', '다시 시작 실패', 'sent')).toBe('failed');
    expect(canEnterStudio('exited', 'sent')).toBe(false);
    expect(canEnterStudio('failed', 'sent')).toBe(false);
  });
});
