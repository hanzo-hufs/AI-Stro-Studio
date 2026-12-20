'use strict';

const { argv, requireArgs, listen, send, scenario, sessions, randomUUID } = require('./common.cjs');
const fs = require('node:fs');
const path = require('node:path');
requireArgs(argv[0] === 'app-server', 'Expected app-server');
const threads = sessions('codex');
let initialized = false;
let ready = false;
let active;
let approvalNumber = 0;
const modeFile = path.join(__dirname, '..', 'mode.txt');
const mode = () => fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf8').trim() : 'idle';
const notify = (method, params) => send({ method, params });
const error = (id, code, message) => send({ id, error: { code, message } });
const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const models = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-astra',
  'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'].map((model, index) => ({
  model, id: model, displayName: model, isDefault: index === 0, defaultReasoningEffort: index < 5 ? 'low' : 'medium',
  supportedReasoningEfforts: efforts.slice(0, model.endsWith('luna') ? 5 : 6)
    .map(reasoningEffort => ({ reasoningEffort, description: reasoningEffort })),
}));

function event(method, params) { notify(method, { ...active.ids, ...params }); }
function tokenUsage(inputTokens, outputTokens) {
  const { thread } = active;
  const last = { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
    cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0 };
  for (const [key, value] of Object.entries(last)) thread.total[key] = (thread.total[key] || 0) + value;
  event('thread/tokenUsage/updated', { tokenUsage: { total: thread.total, last, modelContextWindow: 258400 } });
}
function complete(status = 'completed', failure = null) {
  const { turn, thread } = active;
  notify('thread/status/changed', { threadId: thread.id, status: { type: 'idle' } });
  Object.assign(turn, { status, error: failure, completedAt: Math.floor(Date.now() / 1000),
    durationMs: Date.now() - active.startedMs });
  thread.turns.push(turn);
  threads.put(thread);
  notify('turn/completed', { threadId: thread.id, turn });
  active = undefined;
}
function itemCompleted(item) {
  event('item/completed', { item });
  active.turn.items.push(item);
}
function answer() {
  tokenUsage(12, 2);
  const item = { id: randomUUID(), type: 'agentMessage', phase: 'final_answer', text: '' };
  event('item/started', { item });
  const chunks = active.script === 'kickoff' ? [
    'START.md 와 ROSTER.md 를 읽었습니다.\n\n',
    '**질문 1. 궁극 목표와 성공 기준**\n\n**질문 2. 필수 기능과 제외 범위**\n\n**질문 3. 품질·속도 우선순위**',
  ] : ['PI', 'NG'];
  for (const delta of chunks) event('item/agentMessage/delta', { itemId: item.id, delta });
  itemCompleted({ ...item, text: chunks.join('') });
  tokenUsage(14, 1);
  complete();
}
function begin(id, thread, input) {
  const start = input?.some(part => part.type === 'text' && part.text.includes('START.md'));
  const script = start ? (mode() === 'tui' ? 'approval' : 'kickoff') : scenario(input);
  if (start) {
    for (const file of ['START.md', '_ai_hub/00_plan/ROSTER.md']) {
      let bytes = 0;
      let ok = false;
      try { bytes = fs.readFileSync(path.join(thread.cwd, file)).length; ok = true; } catch {}
      fs.appendFileSync(path.join(__dirname, '..', 'reads.jsonl'), JSON.stringify({ file, ok, bytes }) + '\n');
    }
  }
  if (script === 'crash') process.exit(1);
  const startedMs = Date.now();
  const turn = { id: randomUUID(), status: 'inProgress', error: null,
    startedAt: Math.floor(startedMs / 1000), completedAt: null, durationMs: null, items: [] };
  active = { ids: { threadId: thread.id, turnId: turn.id }, thread, turn, startedMs, script };
  send({ id, result: { turn } });
  if (mode() === 'exit') return setTimeout(() => process.exit(3), 30);
  notify('thread/status/changed', { threadId: thread.id, status: { type: 'active', activeFlags: [] } });
  notify('turn/started', { threadId: thread.id, turn });
  const userItem = { type: 'userMessage', id: randomUUID(), content: input };
  event('item/started', { item: userItem });
  itemCompleted(userItem);
  if (script === 'slow') return;
  if (script === 'quota') return complete('failed', { message: 'Usage limit reached', codexErrorInfo: 'usageLimitExceeded' });
  if (script === 'thinking') {
    const item = { type: 'reasoning', id: randomUUID(), summary: [], content: [] };
    event('item/started', { item });
    event('item/reasoning/summaryTextDelta', { itemId: item.id, summaryIndex: 0, delta: 'Checking input' });
    itemCompleted({ ...item, summary: ['Checking input'] });
  }
  if (script === 'tool' || script === 'approval') {
    const item = { type: 'commandExecution', id: 'exec-' + randomUUID(), command: 'Write-Output PING',
      cwd: thread.cwd, status: 'inProgress', exitCode: null, durationMs: null };
    if (script === 'approval') notify('thread/status/changed', { threadId: thread.id,
      status: { type: 'active', activeFlags: ['waitingOnApproval'] } });
    event('item/started', { item });
    if (script === 'approval') {
      active.approval = { id: approvalNumber++, item };
      return send({ method: 'item/commandExecution/requestApproval', id: active.approval.id,
        params: { ...active.ids, itemId: item.id, command: item.command, cwd: thread.cwd,
          reason: 'Run the mock command?', availableDecisions: ['accept',
            { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['Write-Output', 'PING'] } }, 'cancel'] } });
    }
    itemCompleted({ ...item, status: 'completed', exitCode: 0, durationMs: 1 });
  }
  answer();
}
listen(({ method, id, params = {}, result }) => {
  if (!method && active?.approval && id === active.approval.id && result) {
    const accepted = ['accept', 'acceptForSession'].includes(result.decision) ||
      Boolean(result.decision?.acceptWithExecpolicyAmendment);
    notify('serverRequest/resolved', { threadId: active.thread.id, requestId: id });
    itemCompleted({ ...active.approval.item, status: accepted ? 'completed' : 'declined', exitCode: accepted ? 0 : null });
    return answer();
  }
  const reply = value => send({ id, result: value });
  if (method === 'initialize') {
    const quota = params.clientInfo?.name === 'ai-stro-quota-probe';
    const initialize = () => {
      initialized = true;
      reply({ userAgent: 'codex-mock/0.172.0', platformFamily: 'windows', platformOs: 'windows' });
    };
    if (!quota && mode() === 'fail') return error(id, -32600, '모의 초기화 실패');
    if (!quota && mode() === 'hold') {
      const timer = setInterval(() => {
        if (mode() === 'hold') return;
        clearInterval(timer);
        initialize();
      }, 25);
      timer.unref();
      return;
    }
    return initialize();
  }
  if (method === 'initialized') { ready = initialized; return; }
  if (id === undefined) return;
  if (!ready) return error(id, -32600, 'Not initialized');
  switch (method) {
    case 'windowsSandbox/readiness': return reply({ status: 'ready' });
    case 'account/read': return reply({ account: { type: 'chatgpt', planType: 'plus' } });
    case 'account/rateLimits/read': return reply({ rateLimits: { planType: 'plus',
      primary: { usedPercent: 30 }, secondary: { usedPercent: 15 } } });
    case 'model/list': return reply({ data: models, nextCursor: null });
    case 'thread/start':
    case 'thread/resume': {
      const thread = method === 'thread/start' ? { id: randomUUID(), cwd: params.cwd || process.cwd(),
        model: params.model || models[0].model, turns: [], total: {} } : threads.get(params.threadId);
      if (!thread) return error(id, -32600, 'no rollout found for thread id ' + params.threadId);
      threads.put(thread);
      const summary = { id: thread.id, cwd: thread.cwd, turns: thread.turns, status: { type: 'idle' } };
      reply({ thread: summary, model: thread.model, modelProvider: 'openai', cwd: thread.cwd,
        approvalPolicy: params.approvalPolicy || 'on-request', reasoningEffort: 'high',
        sandbox: { type: params.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite' } });
      if (method === 'thread/start') notify('thread/started', { thread: summary });
      return;
    }
    case 'turn/start': {
      const thread = threads.get(params.threadId);
      if (!thread || active) return error(id, -32600, 'Unknown thread or turn already active');
      return begin(id, thread, params.input);
    }
    case 'turn/interrupt':
      if (!active || params.turnId !== active.turn.id || params.threadId !== active.thread.id)
        return error(id, -32600, 'Unknown turn');
      reply({});
      if (active.approval) notify('serverRequest/resolved', { threadId: active.thread.id, requestId: active.approval.id });
      return complete('interrupted');
    default: return error(id, -32601, 'Unknown method');
  }
});
