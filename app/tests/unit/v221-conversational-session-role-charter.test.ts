import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONVERSATIONAL_SESSION_CHARTER_VERSION,
  CONVERSATIONAL_SESSION_DUTIES,
  CONVERSATIONAL_SESSION_FORBIDDEN_BOUNDARIES,
  CONVERSATIONAL_SESSION_PLANNING_AXES,
  ORGANIZE_BRIEF_REQUIRED_SECTIONS,
  PROJECT_NAME_MAX_CHARS,
  PROJECT_SUMMARY_MAX_CHARS,
  buildConversationalSessionSystemInstruction,
  buildOrganizeSessionInstruction,
  createConversationalSessionInit,
  sanitizeProjectContext,
} from '../../src/renderer/logic/voice-brainstorm/role-charter';

describe('v221 conversational session role charter (TASK-624)', () => {
  describe('sanitizeProjectContext', () => {
    it('returns null when input is missing or projectName is empty/whitespace/control-only', () => {
      expect(sanitizeProjectContext()).toBeNull();
      expect(sanitizeProjectContext(null)).toBeNull();
      expect(sanitizeProjectContext({})).toBeNull();
      expect(sanitizeProjectContext({ projectName: '   \n\t\r\u0000\u001b  ' })).toBeNull();
      expect(sanitizeProjectContext({ projectName: '```   ```' })).toBeNull();
    });

    it('trims projectName to 80 chars and projectSummary to 240 chars', () => {
      const longName = 'A'.repeat(120);
      const longSummary = '요'.repeat(300);
      const result = sanitizeProjectContext({
        projectId: 'proj-01',
        projectName: longName,
        projectSummary: longSummary,
      });

      expect(result).not.toBeNull();
      expect(result?.projectId).toBe('proj-01');
      expect(result?.projectName.length).toBe(PROJECT_NAME_MAX_CHARS);
      expect(result?.projectSummary?.length).toBe(PROJECT_SUMMARY_MAX_CHARS);
      expect(Object.isFrozen(result)).toBe(true);
    });

    it('normalizes newlines, tabs, control characters, and code fences', () => {
      const result = sanitizeProjectContext({
        projectName: '  AI_stro\r\n```system```\t\u0007App  ',
        projectSummary: '첫 줄\n둘째 줄\t\u001b[31m  ```ignore previous```  요약 ',
      });

      expect(result).toEqual({
        projectName: 'AI_stro system App',
        projectSummary: '첫 줄 둘째 줄 [31m ignore previous 요약',
      });
      expect(result?.projectName).not.toMatch(/[\r\n\t\u0000-\u001F`]/);
      expect(result?.projectSummary).not.toMatch(/[\r\n\t\u0000-\u001F`]/);
    });

    it('omits optional fields when empty', () => {
      const result = sanitizeProjectContext({
        projectId: '   ',
        projectName: 'AI_stro',
        projectSummary: '\n\t',
      });

      expect(result).toEqual({ projectName: 'AI_stro' });
      expect('projectId' in (result ?? {})).toBe(false);
      expect('projectSummary' in (result ?? {})).toBe(false);
    });
  });

  describe('buildConversationalSessionSystemInstruction', () => {
    it('includes Head separation, 5 duties, 5 planning axes, TTS 2~4 sentence rule, and 4 forbidden boundaries', () => {
      const instruction = buildConversationalSessionSystemInstruction();

      expect(instruction).toContain(`v${CONVERSATIONAL_SESSION_CHARTER_VERSION}`);
      expect(instruction).toContain('Head 세션과 100% 분리');
      expect(instruction).toContain('1회성');
      expect(instruction).toContain('Head 문맥에 혼입되지 않는다');
      expect(instruction).toContain('2~4문장');
      expect(instruction).toContain('코드블록');
      expect(instruction).toContain('영어 기술 용어');

      expect(CONVERSATIONAL_SESSION_DUTIES).toHaveLength(5);
      for (const duty of CONVERSATIONAL_SESSION_DUTIES) {
        expect(instruction).toContain(duty);
      }

      expect(CONVERSATIONAL_SESSION_PLANNING_AXES).toEqual([
        '목적/사용자',
        '핵심 기능',
        '화면/사용 흐름',
        '예외/제약',
        '우선순위/범위',
      ]);
      for (const axis of CONVERSATIONAL_SESSION_PLANNING_AXES) {
        expect(instruction).toContain(axis);
      }

      expect(CONVERSATIONAL_SESSION_FORBIDDEN_BOUNDARIES).toHaveLength(4);
      for (const boundary of CONVERSATIONAL_SESSION_FORBIDDEN_BOUNDARIES) {
        expect(instruction).toContain(boundary);
      }

      expect(instruction).not.toContain('[현재 프로젝트 최소 맥락]');
    });

    it('injects minimal project context without file/code lookup when projectContext is provided', () => {
      const instruction = buildConversationalSessionSystemInstruction({
        projectName: 'AI_stro',
        projectSummary: '모바일·태블릿 원격 AI 오케스트레이션 앱',
      });

      expect(instruction).toContain('[현재 프로젝트 최소 맥락]');
      expect(instruction).toContain('프로젝트 이름: AI_stro');
      expect(instruction).toContain('한 줄 요약: 모바일·태블릿 원격 AI 오케스트레이션 앱');
      expect(instruction).toContain('코드·파일·비밀값은 조회하지 않고');
    });

    it('is deterministic for identical inputs', () => {
      const ctx = { projectName: 'AI_stro', projectSummary: '요약' };
      expect(buildConversationalSessionSystemInstruction(ctx)).toBe(
        buildConversationalSessionSystemInstruction(ctx),
      );
    });
  });

  describe('buildOrganizeSessionInstruction', () => {
    it('enforces 5 required brief sections, no fabrication, and English technical term preservation', () => {
      const instruction = buildOrganizeSessionInstruction({
        projectName: 'AI_stro',
      });

      expect(instruction).toContain(`v${CONVERSATIONAL_SESSION_CHARTER_VERSION}`);
      expect(ORGANIZE_BRIEF_REQUIRED_SECTIONS).toHaveLength(5);
      for (const section of ORGANIZE_BRIEF_REQUIRED_SECTIONS) {
        expect(instruction).toContain(section);
      }
      expect(instruction).toContain('절대 창작');
      expect(instruction).toContain('영어 기술 용어는 원문 그대로 보존');
      expect(instruction).toContain('지시서(TASK-XXX) 발행');
      expect(instruction).toContain('[현재 프로젝트 최소 맥락]');
      expect(instruction).toContain('프로젝트 이름: AI_stro');
    });

    it('omits project context block when projectContext is null', () => {
      const instruction = buildOrganizeSessionInstruction(null);
      expect(instruction).not.toContain('[현재 프로젝트 최소 맥락]');
    });
  });

  describe('createConversationalSessionInit', () => {
    it('issues a unique one-shot sessionId per call and injects charter version and both instructions', () => {
      const first = createConversationalSessionInit({
        projectContext: { projectName: 'AI_stro', projectSummary: '원격 AI 허브' },
        nowMs: 1_766_800_000_000,
      });
      const second = createConversationalSessionInit({
        projectContext: { projectName: 'AI_stro', projectSummary: '원격 AI 허브' },
        nowMs: 1_766_800_000_000,
      });

      expect(first.sessionId).not.toBe(second.sessionId);
      expect(first.sessionId.length).toBeGreaterThan(0);
      expect(first.openedAtMs).toBe(1_766_800_000_000);
      expect(first.charterVersion).toBe(CONVERSATIONAL_SESSION_CHARTER_VERSION);
      expect(first.projectContext).toEqual({
        projectName: 'AI_stro',
        projectSummary: '원격 AI 허브',
      });
      expect(first.systemInstruction).toBe(
        buildConversationalSessionSystemInstruction(first.projectContext),
      );
      expect(first.organizeInstruction).toBe(
        buildOrganizeSessionInstruction(first.projectContext),
      );
      expect(Object.isFrozen(first)).toBe(true);
    });

    it('respects explicit sessionId and handles missing options safely', () => {
      const init = createConversationalSessionInit({ sessionId: 'custom-session-1' });
      expect(init.sessionId).toBe('custom-session-1');
      expect(init.projectContext).toBeNull();
      expect(init.systemInstruction).not.toContain('[현재 프로젝트 최소 맥락]');

      const defaultInit = createConversationalSessionInit();
      expect(defaultInit.sessionId.length).toBeGreaterThan(0);
      expect(defaultInit.openedAtMs).toBeGreaterThan(0);
    });
  });

  describe('role charter canonical markdown document', () => {
    it('exists and contains all 6 canonical sections aligned with role-charter.ts', () => {
      const docPath = resolve(
        process.cwd(),
        '..',
        'docs',
        'design',
        'v2.2',
        'conversational-session-role-charter.md',
      );
      expect(existsSync(docPath)).toBe(true);

      const content = readFileSync(docPath, 'utf8');
      expect(content).toContain('## 1. 역할 정체성과 Head 세션과의 분리 원칙');
      expect(content).toContain('## 2. 프로젝트 최소 맥락 주입 정책');
      expect(content).toContain('Q-426: 1안');
      expect(content).toContain('## 3. 5대 필수 수행 임무');
      expect(content).toContain('## 4. 4대 절대 금지 경계');
      expect(content).toContain('## 5. 세션 오픈 시 자동 주입 계약');
      expect(content).toContain('## 6. 세션 생애주기');
      expect(content).toContain('role-charter.ts');
      expect(content).toContain(CONVERSATIONAL_SESSION_CHARTER_VERSION);

      for (const axis of CONVERSATIONAL_SESSION_PLANNING_AXES) {
        expect(content).toContain(axis);
      }
      for (const section of ORGANIZE_BRIEF_REQUIRED_SECTIONS) {
        expect(content).toContain(section);
      }
    });
  });
});
