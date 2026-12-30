import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GEMINI_LIVE_API_KEY_VAULT_KEY,
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_ENDPOINT,
  VOICE_CONVERSATION_HISTORY_MAX_CHARS,
  VOICE_ORGANIZE_HISTORY_MAX_CHARS,
  buildConversationalTurnPrompt,
  buildLocalStructuredDraft,
  buildOrganizeDraftPrompt,
  createApiKeyVault,
  createGeminiLiveAdapter,
  formatDraftForHead,
  maskApiKey,
  mergeRawTranscript,
  parseStructuredDraftResponse,
  sanitizeErrorMessage,
  type GeminiLiveEvent,
  type GeminiLiveSocket,
  type VoiceStructuredDraft,
  type VoiceTurn,
} from '../../src/renderer/logic/voice-brainstorm';

const API_KEY = 'AIzaTestKey_1234567890abcdef';

const turn = (speaker: VoiceTurn['speaker'], text: string, index = 0): VoiceTurn => ({
  id: `t${index}`,
  speaker,
  text,
  timestampMs: index,
});

const draft: VoiceStructuredDraft = {
  title: '메모 앱',
  goal: '음성 메모를 정리한다',
  features: ['검색 기능', ' '],
  constraints: ['광고 없이'],
  openQuestions: [],
  rawTranscript: '음 메모 앱 만들고 싶어',
  sourceMode: 'dictation',
  generatedBy: 'llm',
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('REQ-1 프롬프트 빌더', () => {
  it('대화 프롬프트에 코딩 금지와 짧은 질문 규칙을 담는다', () => {
    const prompt = buildConversationalTurnPrompt([], '  React 앱 idea가 있어  ');
    expect(prompt).toContain('코딩, 파일 수정, 지시서 발행을 절대 시작하지 않는다');
    expect(prompt).toContain('질문을 1~2개만');
    expect(prompt).toContain('2~4문장');
    expect(prompt).toContain('React 앱 idea가 있어');
    expect(prompt).toContain('(없음)');
  });

  it('빈 발화를 안전하게 처리한다', () => {
    expect(buildConversationalTurnPrompt([], '   ')).toContain('인식된 말이 없다');
    expect(buildOrganizeDraftPrompt([], 'dictation')).toContain('(없음)');
  });

  it('이력에 이미 있는 최신 발화를 두 번 싣지 않는다', () => {
    const prompt = buildConversationalTurnPrompt([turn('user', '캘린더 연동')], '캘린더 연동');
    expect(prompt.split('캘린더 연동')).toHaveLength(2);
  });

  it('긴 대화는 처음과 최근을 남기고 중간을 자른다', () => {
    const turns = [
      turn('user', `처음아이디어 ${'가'.repeat(30000)}`),
      turn('assistant', '중간', 1),
      turn('user', `${'나'.repeat(3000)} 마지막말`, 2),
    ];
    const conversation = buildConversationalTurnPrompt(turns, '다음');
    const organize = buildOrganizeDraftPrompt(turns, 'conversational');
    for (const prompt of [conversation, organize]) {
      expect(prompt).toContain('처음아이디어');
      expect(prompt).toContain('(중략)');
      expect(prompt).toContain('마지막말');
    }
    expect(conversation.length).toBeLessThan(VOICE_CONVERSATION_HISTORY_MAX_CHARS + 1000);
    expect(organize.length).toBeLessThan(VOICE_ORGANIZE_HISTORY_MAX_CHARS + 1000);
  });

  it('정리 프롬프트는 지정 JSON 형식을 요청한다', () => {
    const prompt = buildOrganizeDraftPrompt([turn('user', 'API 캐시')], 'conversational');
    for (const field of ['title', 'goal', 'features', 'constraints', 'openQuestions']) {
      expect(prompt).toContain(`"${field}"`);
    }
  });

  it('Head 전달 문구를 정리본과 원문으로 만든다', () => {
    const structured = formatDraftForHead(draft, 'structured');
    expect(structured.startsWith('[아이디어 노트 정리본]')).toBe(true);
    expect(structured).toContain('## 주요 기능\n- 검색 기능');
    expect(structured).toContain('## 제약 조건\n- 광고 없이');
    expect(structured).not.toContain('## 열린 질문');
    expect(formatDraftForHead(draft, 'raw')).toBe('[아이디어 노트 원문]\n음 메모 앱 만들고 싶어');
  });

  it('보낼 내용이 없으면 빈 문자열', () => {
    const empty = { ...draft, title: '', goal: '', features: [], constraints: [], rawTranscript: ' ' };
    expect(formatDraftForHead(empty, 'structured')).toBe('');
    expect(formatDraftForHead(empty, 'raw')).toBe('');
  });
});

describe('REQ-2 파서와 오프라인 구조화', () => {
  it('원문 직렬화는 본문을 고치지 않는다', () => {
    expect(mergeRawTranscript([turn('user', '음  하나'), turn('user', ' '), turn('user', '둘')])).toBe('음  하나\n둘');
    expect(mergeRawTranscript([turn('user', '하나'), turn('assistant', '둘')])).toBe('사용자: 하나\nAI: 둘');
  });

  it('추임새를 걷고 분류하되 원문은 보존한다', () => {
    const turns = [
      turn('user', '음 그니까 메모 앱을 만들고 싶어. 막 검색 검색 기능도 넣어줘.'),
      turn('assistant', '어떤 기능이 필요할까요?', 1),
      turn('user', '어... 로그인 없이 써야 해. 동기화를 넣을까', 2),
    ];
    const result = buildLocalStructuredDraft(turns, 'conversational');
    expect(result.goal).toBe('메모 앱을 만들고 싶어.');
    expect(result.features).toEqual(['메모 앱을 만들고 싶어.', '검색 기능도 넣어줘.']);
    expect(result.constraints).toEqual(['로그인 없이 써야 해.']);
    expect(result.openQuestions).toEqual(['동기화를 넣을까']);
    expect(result.rawTranscript).toBe(mergeRawTranscript(turns));
    expect(result.generatedBy).toBe('local-fallback');
  });

  it('"내일까지"는 질문으로 보지 않고, 필러로 시작하는 낱말은 지우지 않는다', () => {
    const result = buildLocalStructuredDraft([turn('user', '어제 말한 화면을 내일까지 추가')], 'dictation');
    expect(result.openQuestions).toEqual([]);
    expect(result.goal).toBe('어제 말한 화면을 내일까지 추가');
  });

  it('빈 입력에서도 편집 가능한 카드를 만든다', () => {
    expect(buildLocalStructuredDraft([], 'dictation')).toMatchObject({
      title: '아이디어 노트',
      goal: '',
      features: [],
      rawTranscript: '',
    });
  });

  const json = '{"title":"T","goal":"G","features":["A",1,""],"constraints":"C","openQuestions":[]}';

  it.each([
    ['순수 JSON', json],
    ['코드펜스', `정리했습니다.\n\`\`\`json\n${json}\n\`\`\``],
    ['앞뒤 설명', `결과 ${json} 입니다`],
  ])('%s 응답을 파싱한다', (_name, response) => {
    expect(parseStructuredDraftResponse(response, '원문', 'dictation')).toEqual({
      title: 'T',
      goal: 'G',
      features: ['A'],
      constraints: ['C'],
      openQuestions: [],
      rawTranscript: '원문',
      sourceMode: 'dictation',
      generatedBy: 'llm',
    });
  });

  it.each(['', '{', '[1,2]', 'null', '{"error":"quota"}', '```json\n{broken}\n```', undefined])(
    '깨진 응답 %j는 사용자 발화로 폴백한다',
    (response) => {
      const raw = '사용자: 알림 기능 추가\nAI: 비용 제한이 있나요?\n사용자: 비용 없이';
      const result = parseStructuredDraftResponse(response as string, raw, 'conversational');
      expect(result.generatedBy).toBe('local-fallback');
      expect(result.features).toEqual(['알림 기능 추가']);
      expect(result.constraints).toEqual(['비용 없이']);
      expect(result.openQuestions).toEqual([]);
      expect(result.rawTranscript).toBe(raw);
    },
  );
});

describe('REQ-3 API 키 보관소', () => {
  it('SecureVault가 있으면 지정 키로 저장·조회·삭제한다', async () => {
    let stored: string | null = null;
    const plugin = {
      save: vi.fn(async ({ value }: { key: string; value: string }) => { stored = value; }),
      load: vi.fn(async () => ({ value: stored })),
      clear: vi.fn(async () => { stored = null; }),
    };
    const vault = createApiKeyVault({ plugin });
    await expect(vault.save(`  ${API_KEY} `)).resolves.toBe('secure');
    expect(plugin.save).toHaveBeenCalledWith({ key: GEMINI_LIVE_API_KEY_VAULT_KEY, value: API_KEY });
    await expect(vault.load()).resolves.toBe(API_KEY);
    await vault.clear();
    expect(plugin.clear).toHaveBeenCalledWith({ key: GEMINI_LIVE_API_KEY_VAULT_KEY });
    await expect(vault.load()).resolves.toBeNull();
  });

  it('SecureVault가 없으면 메모리에만 두고 웹 저장소에 쓰지 않는다', async () => {
    const storage = { setItem: vi.fn(), getItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
    const vault = createApiKeyVault({ plugin: null });
    expect(vault.isPersistent()).toBe(false);
    await expect(vault.save(API_KEY)).resolves.toBe('memory');
    await expect(createApiKeyVault({ plugin: null }).load()).resolves.toBe(API_KEY);
    await vault.clear();
    await expect(vault.load()).resolves.toBeNull();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('네이티브 오류에 담긴 키를 밖으로 넘기지 않는다', async () => {
    const boom = async () => { throw new Error(`native ${API_KEY}`); };
    const vault = createApiKeyVault({ plugin: { save: boom, load: boom, clear: boom } });
    for (const action of [() => vault.save(API_KEY), () => vault.clear()]) {
      const error = await action().then(() => null, (reason: Error) => reason);
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).not.toContain(API_KEY);
    }
    await expect(vault.load()).resolves.toBeNull();
  });

  it('빈 키는 거부하고, 표시용 문구는 키를 가린다', async () => {
    await expect(createApiKeyVault({ plugin: null }).save('  ')).rejects.toThrow('비어');
    expect(maskApiKey(API_KEY)).toBe('••••cdef');
    expect(maskApiKey('short')).toBe('••••');
    expect(maskApiKey(null)).toBe('');
  });
});

class MockSocket implements GeminiLiveSocket {
  binaryType = 'blob';
  onopen: GeminiLiveSocket['onopen'] = null;
  onmessage: GeminiLiveSocket['onmessage'] = null;
  onerror: GeminiLiveSocket['onerror'] = null;
  onclose: GeminiLiveSocket['onclose'] = null;
  sent: unknown[] = [];
  closed = false;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

function setup(apiKey = API_KEY) {
  const sockets: MockSocket[] = [];
  const events: GeminiLiveEvent[] = [];
  const createWebSocket = vi.fn((_url: string) => {
    const socket = new MockSocket();
    sockets.push(socket);
    return socket;
  });
  const adapter = createGeminiLiveAdapter({ apiKey, createWebSocket, onEvent: (event) => events.push(event) });
  return { adapter, sockets, events, createWebSocket };
}

describe('REQ-3 Gemini Live 어댑터', () => {
  it('connect 전에는 네트워크 요청이 없고, 빈 키는 소켓을 만들지 않는다', async () => {
    const { adapter, createWebSocket } = setup('  ');
    expect(createWebSocket).not.toHaveBeenCalled();
    await expect(adapter.connect()).rejects.toThrow('API 키가 없습니다');
    expect(createWebSocket).not.toHaveBeenCalled();
  });

  it('setup → 송신 → 수신 → interrupt → disconnect 전 주기', async () => {
    const { adapter, sockets, events, createWebSocket } = setup();
    const connecting = adapter.connect();
    expect(adapter.connect()).toBe(connecting);
    expect(createWebSocket).toHaveBeenCalledTimes(1);
    expect(createWebSocket).toHaveBeenCalledWith(`${GEMINI_LIVE_ENDPOINT}?key=${API_KEY}`);
    const socket = sockets[0]!;
    expect(socket.binaryType).toBe('arraybuffer');
    expect(adapter.sendTextTurn('아직')).toBe(false);

    socket.onopen?.({});
    expect(socket.sent[0]).toMatchObject({
      setup: {
        model: GEMINI_LIVE_DEFAULT_MODEL,
        generationConfig: { responseModalities: ['AUDIO'] },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
    });
    expect(JSON.stringify(socket.sent[0])).toContain('ko-KR');
    // 바이너리 프레임
    socket.onmessage?.({ data: new TextEncoder().encode('{"setupComplete":{}}').buffer });
    await connecting;
    expect(adapter.isReady()).toBe(true);

    expect(adapter.sendTextTurn('안녕')).toBe(true);
    expect(adapter.sendTextTurn(' ')).toBe(false);
    expect(adapter.sendPcmAudioChunk('AAAA')).toBe(true);
    expect(adapter.interrupt()).toBe(true);
    expect(socket.sent.slice(1)).toEqual([
      { clientContent: { turns: [{ role: 'user', parts: [{ text: '안녕' }] }], turnComplete: true } },
      { realtimeInput: { audio: { data: 'AAAA', mimeType: 'audio/pcm;rate=16000' } } },
      { clientContent: { turnComplete: false } },
    ]);

    socket.receive({ serverContent: { inputTranscription: { text: '내 말' } } });
    socket.receive({
      serverContent: {
        modelTurn: {
          parts: [
            { text: '생각', thought: true },
            { text: '답' },
            { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'BBBB' } },
          ],
        },
        outputTranscription: { text: '전사' },
      },
    });
    socket.receive({ serverContent: { interrupted: true, turnComplete: true } });
    expect(events).toEqual([
      { type: 'ready' },
      { type: 'input-transcript', text: '내 말' },
      { type: 'model-text', text: '답' },
      { type: 'model-audio', data: 'BBBB', mimeType: 'audio/pcm;rate=24000' },
      { type: 'output-transcript', text: '전사' },
      { type: 'interrupted' },
      { type: 'turn-complete' },
    ]);

    adapter.disconnect();
    adapter.disconnect();
    expect(socket.closed).toBe(true);
    expect(adapter.isReady()).toBe(false);
    expect(adapter.sendTextTurn('끝')).toBe(false);
    expect(events.filter((event) => event.type === 'closed')).toHaveLength(1);

    const again = adapter.connect();
    expect(createWebSocket).toHaveBeenCalledTimes(2);
    sockets[1]!.receive({ setupComplete: {} });
    await again;
  });

  it('닫힘 사유와 서버 오류에서 키를 지운다', async () => {
    const { adapter, sockets, events } = setup();
    const connecting = adapter.connect();
    const socket = sockets[0]!;
    socket.receive({ error: { message: `bad key ${API_KEY}` } });
    socket.onerror?.({});
    socket.onclose?.({ code: 1008, reason: `denied ?key=${API_KEY}` });
    const error = await connecting.then(() => null, (reason: Error) => reason);
    expect(error?.message).toContain('1008');
    expect(`${error?.message} ${JSON.stringify(events)}`).not.toContain(API_KEY);
  });

  it('소켓 생성 실패 문구에서 키를 지우고 다시 시도할 수 있다', async () => {
    const createWebSocket = vi.fn((url: string): GeminiLiveSocket => {
      throw new Error(`Failed to construct '${url}'`);
    });
    const adapter = createGeminiLiveAdapter({ apiKey: API_KEY, createWebSocket, onEvent: () => {} });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const error = await adapter.connect().then(() => null, (reason: Error) => reason);
      expect(error?.message).toContain('key=***');
      expect(error?.message).not.toContain(API_KEY);
    }
    expect(createWebSocket).toHaveBeenCalledTimes(2);
  });

  it('응답이 없으면 시간 초과, 연결 중 disconnect는 취소', async () => {
    vi.useFakeTimers();
    const slow = setup();
    const timedOut = expect(slow.adapter.connect()).rejects.toThrow('시간이 초과');
    await vi.advanceTimersByTimeAsync(10_000);
    await timedOut;
    expect(slow.sockets[0]!.closed).toBe(true);

    const cancelled = setup();
    const rejected = expect(cancelled.adapter.connect()).rejects.toThrow('취소');
    cancelled.adapter.disconnect();
    await rejected;
  });

  it('해석할 수 없는 프레임은 오류 이벤트로 알린다', () => {
    const { adapter, sockets, events } = setup();
    void adapter.connect().catch(() => {});
    sockets[0]!.onmessage?.({ data: 'not json' });
    expect(events).toEqual([{ type: 'error', message: 'Gemini Live 응답을 해석하지 못했습니다.' }]);
    adapter.disconnect();
  });

  it('sanitizeErrorMessage는 모르는 키와 URL 파라미터도 지운다', () => {
    expect(sanitizeErrorMessage(`wss://x?key=abc&v=1 ${API_KEY}`)).toBe('wss://x?key=***&v=1 ***');
    expect(sanitizeErrorMessage(new Error('a b/c'), 'b/c')).toBe('a ***');
    expect(sanitizeErrorMessage(undefined)).toBe('');
  });
});
