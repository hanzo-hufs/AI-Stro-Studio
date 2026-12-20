import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { redactHandoverText } from '../../../src/main/failover/brief-builder';
import { createErrorLog } from '../../../src/main/ipc/error-log';
import { redactSecrets } from '../../../src/main/shutdown/mask';
import { ChatStore } from '../../../src/main/chat-store/store';
import { TranscriptAggregator } from '../../../src/main/chat-store/transcript-aggregator';
import { MAX_TEXT_FIELD_BYTES, TRUNCATION_SUFFIX } from '../../../src/main/chat-store/validation';
import { AppErrorBoundary } from '../../../src/renderer/components/common/AppErrorBoundary';

const MASK = '[비밀값 마스킹]';

describe('TASK-380 보안 회귀 테스트 (SEC-202 · SEC-201 · SEC-203 · SEC-210 · SEC-08)', () => {
  describe('SEC-202 — shutdown/mask.ts 강화 및 brief-builder 동기화', () => {
    it('xai- 키, Discord 봇 토큰, Webhook URL, Bot/Token/콜론 Bearer, 무콜론 URL 자격증명, otp/totp/cookie/authorization을 마스킹한다', () => {
      const xaiKey = 'xai-' + 'A'.repeat(24);
      const discordBot = 'M' + 'a'.repeat(23) + '.BbCcDd.' + 'e'.repeat(27);
      const discordMfa = 'mfa.' + 'Z'.repeat(64);
      const webhook = 'https://ptb.discord.com/api/webhooks/1234567890/AbCdEfGhIjKlMnOp';

      expect(redactSecrets(`key=${xaiKey}`)).not.toContain(xaiKey);
      expect(redactSecrets(discordBot)).toBe(MASK);
      expect(redactSecrets(discordMfa)).toBe(MASK);
      expect(redactSecrets(`hook ${webhook}`)).toBe(`hook ${MASK}`);
      expect(redactSecrets('Authorization: Bot abc.def.ghi')).toBe(`Authorization: Bot ${MASK}`);
      expect(redactSecrets('Token secret_val_123')).toBe(`Token ${MASK}`);
      expect(redactSecrets('Bearer part1:part2:part3=')).toBe(`Bearer ${MASK}`);
      expect(redactSecrets('https://tok123@example.test/api')).toBe(`https://${MASK}@example.test/api`);
      expect(redactSecrets('otp=123456 totp=654321 cookie=sid=xyz')).toBe(
        `otp=${MASK} totp=${MASK} cookie=${MASK}`,
      );

      // brief-builder의 redactHandoverText가 동일 출처를 재사용한다.
      const sample = `xai=${xaiKey} hook=${webhook} https://tok@host.test/p`;
      expect(redactHandoverText(sample)).toBe(redactSecrets(sample));
    });

    it('정상 URL과 일반 텍스트는 손상시키지 않는다', () => {
      expect(redactSecrets('https://example.test:3080/docs?q=intro')).toBe(
        'https://example.test:3080/docs?q=intro',
      );
      expect(redactSecrets('일반 한국어 안내 문장입니다.')).toBe('일반 한국어 안내 문장입니다.');
    });
  });

  describe('SEC-201 — ipc/error-log.ts 전 항목 비밀 마스킹', () => {
    it('Error 메시지·스택·meta의 API 키·Discord 토큰·이메일을 평문 없이 마스킹한다', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'aistro-sec201-'));
      try {
        const filePath = path.join(dir, 'logs', 'error.log');
        const log = createErrorLog({ filePath });
        const xaiKey = 'xai-' + 'K'.repeat(24);
        const discordBot = 'N' + 'x'.repeat(23) + '.AbCdEf.' + 'y'.repeat(27);
        const err = new Error(`fail ${xaiKey} ${discordBot} dev@example.test`);
        await log.record('sync.test', err, { token: discordBot, email: 'user@example.test' });
        const raw = await readFile(filePath, 'utf8');
        expect(raw).not.toContain(xaiKey);
        expect(raw).not.toContain(discordBot);
        expect(raw).not.toContain('dev@example.test');
        expect(raw).not.toContain('user@example.test');
        expect(raw).toContain(MASK);
        expect(raw).toContain('[이메일 마스킹]');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('SEC-203 — chat-store 도구/diff/공지 선택 마스킹 및 user/assistant 보존', () => {
    it('tool 입력/출력/diff와 notice의 비밀값은 마스킹하고 user/assistant 원문은 보존한다', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'aistro-sec203-'));
      try {
        const store = new ChatStore(dir);
        await store.upsertSession({ projectId: 'p1', roleKey: 'r1', cli: 'claude' });
        const at = '2026-12-20T00:00:00.000Z';
        const skKey = 'sk-ant-synthetic-secret-value';
        const xaiKey = 'xai-' + 'M'.repeat(24);

        await store.appendItem('p1', 'r1', {
          kind: 'user',
          id: 'u1',
          at,
          turnId: 't1',
          origin: 'user',
          text: `문의 이메일 dev@example.test 와 예시 키 ${skKey}`,
        });
        await store.appendItem('p1', 'r1', {
          kind: 'assistant',
          id: 'a1',
          at,
          turnId: 't1',
          markdown: '답변 예시 이메일 hello@example.test',
        });
        await store.appendItem('p1', 'r1', {
          kind: 'tool',
          id: 'tool1',
          at,
          turnId: 't1',
          toolKind: 'execute',
          name: 'Bash',
          title: '실행',
          input: `echo ${xaiKey}`,
          output: `cat .env -> ${skKey}`,
          status: 'completed',
          exitCode: 0,
          changes: [{ path: '.env', kind: 'update', diff: `+API_KEY=${xaiKey}` }],
        });
        await store.appendItem('p1', 'r1', {
          kind: 'notice',
          id: 'n1',
          at,
          level: 'warning',
          text: `경고: ${xaiKey}`,
        });
        await store.flush();

        const page = await store.readPage('p1', 'r1');
        const user = page.items.find((it) => it.id === 'u1');
        const assistant = page.items.find((it) => it.id === 'a1');
        const tool = page.items.find((it) => it.id === 'tool1');
        const notice = page.items.find((it) => it.id === 'n1');

        expect(user?.kind === 'user' && user.text).toContain('dev@example.test');
        expect(user?.kind === 'user' && user.text).toContain(skKey);
        expect(assistant?.kind === 'assistant' && assistant.markdown).toContain('hello@example.test');

        expect(tool?.kind === 'tool' && tool.input).not.toContain(xaiKey);
        expect(tool?.kind === 'tool' && tool.output).not.toContain(skKey);
        expect(tool?.kind === 'tool' && tool.changes[0]?.diff).not.toContain(xaiKey);
        expect(notice?.kind === 'notice' && notice.text).not.toContain(xaiKey);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('SEC-210 — 2 MiB 안전 절단 저장 및 손상 행 정리 시 .bak 백업 생성', () => {
    it('2 MiB 초과 assistant 응답이 드롭되지 않고 안전 절단되어 저장된다', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'aistro-sec210-cap-'));
      try {
        const store = new ChatStore(dir);
        await store.upsertSession({ projectId: 'p1', roleKey: 'r1', cli: 'claude' });
        const aggregator = new TranscriptAggregator((item) => store.appendItem('p1', 'r1', item));
        const bigChunk = 'A'.repeat(MAX_TEXT_FIELD_BYTES + 10_000);
        const at = '2026-12-20T00:00:00.000Z';

        await aggregator.accept({
          sessionId: 's1',
          turnId: 't1',
          seq: 1,
          at,
          type: 'text.delta',
          messageId: 'm1',
          delta: bigChunk,
        });
        await aggregator.accept({
          sessionId: 's1',
          turnId: 't1',
          seq: 2,
          at,
          type: 'turn.completed',
          stopReason: 'end_turn',
          usage: null,
        });
        await store.flush();

        const { items } = await store.readPage('p1', 'r1');
        const assistant = items.find((it) => it.kind === 'assistant');
        expect(assistant?.kind).toBe('assistant');
        if (assistant?.kind === 'assistant') {
          expect(assistant.markdown.endsWith(TRUNCATION_SUFFIX)).toBe(true);
          expect(Buffer.byteLength(assistant.markdown, 'utf8')).toBeLessThanOrEqual(MAX_TEXT_FIELD_BYTES);
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it('sessions() 탈락 행 정리 및 undoToTurn() 손상 행 정리 시 .bak 백업을 보존한다', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'aistro-sec210-bak-'));
      try {
        const store = new ChatStore(dir);
        const session = await store.upsertSession({ projectId: 'p1', roleKey: 'r1', cli: 'claude' });
        const indexPath = path.join(dir, 'chat', 'index.json');
        await writeFile(
          indexPath,
          JSON.stringify({ schemaVersion: 1, sessions: [session, { broken: true }] }),
          'utf8',
        );
        expect(await store.listByProject('p1')).toHaveLength(1);
        const indexBak = await readFile(`${indexPath}.bak`, 'utf8');
        expect(indexBak).toContain('"broken":true');

        const historyPath = path.join(dir, 'chat', session.historyFile);
        const validUser = JSON.stringify({
          kind: 'user',
          id: 'u1',
          at: '2026-12-20T00:00:00.000Z',
          turnId: 't1',
          text: '되돌릴 질문',
          origin: 'user',
        });
        await writeFile(historyPath, `{corrupt-line\n${validUser}\n`, 'utf8');
        const res = await store.undoToTurn('p1', 'r1', 't1');
        expect(res.undone).toBe(true);
        const historyBak = await readFile(`${historyPath}.bak`, 'utf8');
        expect(historyBak).toContain('{corrupt-line');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('SEC-08 — AppErrorBoundary 오류 문구 마스킹 및 DEC-33/번들 규칙', () => {
    it('Error.message 내 API 키·Bearer·URL 자격증명·이메일을 [마스킹됨]으로 치환해 렌더링한다', () => {
      const sk = 'sk-proj-secret12345';
      const xai = 'xai-' + 'Q'.repeat(20);
      const ghp = 'ghp_' + '1'.repeat(22);
      const aiza = 'AIza' + 'a'.repeat(35);
      const err = new Error(
        `err ${sk} ${xai} ${ghp} ${aiza} Bearer tok.val https://u:p@host.test/x dev@example.test`,
      );
      const instance = new AppErrorBoundary({ children: createElement('div', null, 'ok') });
      instance.state = AppErrorBoundary.getDerivedStateFromError(err);
      const html = renderToStaticMarkup(instance.render() as ReturnType<typeof createElement>);

      expect(html).not.toContain(sk);
      expect(html).not.toContain(xai);
      expect(html).not.toContain(ghp);
      expect(html).not.toContain(aiza);
      expect(html).not.toContain('tok.val');
      expect(html).not.toContain('u:p@');
      expect(html).not.toContain('dev@example.test');
      expect(html).toContain('[마스킹됨]');
    });

    it('AppErrorBoundary.tsx는 style= 0건 및 node: import 0건을 유지한다', () => {
      const src = readFileSync(
        path.resolve(__dirname, '../../../src/renderer/components/common/AppErrorBoundary.tsx'),
        'utf8',
      );
      expect(src).not.toMatch(/style=/);
      expect(src).not.toMatch(/from\s+['"]node:/);
    });
  });
});
