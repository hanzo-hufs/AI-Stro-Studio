'use strict';

const { argv, requireArgs, listen, send, promptText, scenario, sessions, randomUUID } = require('./common.cjs');
requireArgs(argv[0] === 'acp', 'Expected acp');
const store = sessions('agy');
const emit = frame => send({ jsonrpc: '2.0', ...frame });
const reply = (id, result) => emit({ id, result });
const reject = (id, message, code = -32602) => emit({ id, error: { code, message } });
const modes = ['default', 'accept-edits', 'plan'];
const modelIds = ['gemini-4-hydrogen-low', 'gemini-4-hydrogen'];
const usage = { inputTokens: 20, outputTokens: 3, cachedReadTokens: 0, cachedWriteTokens: 0,
  thoughtTokens: 1, totalTokens: 23 };
let active;
let nextRequest = 1;

function config(session) {
  const options = values => values.map(value => ({ value, name: value }));
  return { sessionId: session.id,
    modes: { currentModeId: session.mode, availableModes: modes.map(id => ({ id, name: id })) },
    models: { currentModelId: session.model, availableModels: modelIds.map(modelId => ({ modelId, name: modelId })) },
    configOptions: [
      { id: 'model', name: 'Model', type: 'select', currentValue: session.model, options: options(modelIds) },
      { id: 'thought_level', name: 'Thought level', type: 'select', currentValue: 'low', options: options(['low', 'high']) },
      { id: 'mode', name: 'Mode', type: 'select', currentValue: session.mode, options: options(modes) },
    ] };
}
function notify(session, update) {
  emit({ method: 'session/update', params: { sessionId: session.id, update } });
}
function update(data) {
  active.session.history.push(data);
  notify(active.session, data);
}
function chunk(sessionUpdate, text, messageId) {
  return { sessionUpdate, messageId, content: { type: 'text', text } };
}
function finish(stopReason = 'end_turn') {
  const { id, session } = active;
  notify(session, { sessionUpdate: 'usage_update', used: usage.totalTokens, size: 1048576,
    _meta: { antigravity: { turnUsage: usage } } });
  store.put(session);
  reply(id, { stopReason, usage });
  active = undefined;
}
function toolUpdate(status, extra = {}) {
  update({ ...active.tool, sessionUpdate: 'tool_call_update', status, ...extra });
}
function answer() {
  const messageId = 'step-' + randomUUID();
  for (const text of ['PI', 'NG']) update(chunk('agent_message_chunk', text, messageId));
  finish();
}
function begin(id, session, prompt) {
  const script = scenario(prompt);
  if (script === 'crash') process.exit(1);
  session.history.push(chunk('user_message_chunk', promptText(prompt), 'step-' + randomUUID()));
  active = { id, session };
  notify(session, { sessionUpdate: 'usage_update', used: 0, size: 1048576 });
  if (script === 'slow') return;
  if (script === 'quota') {
    reject(id, 'Usage limit reached', -32000);
    active = undefined;
    return;
  }
  if (script === 'thinking') update(chunk('agent_thought_chunk', 'Checking input', 'step-' + randomUUID()));
  if (['tool', 'diff', 'image', 'approval'].includes(script)) {
    const filePath = require('node:path').join(session.cwd, 'ping.txt');
    const specs = {
      edit: { name: 'write_file', kind: 'edit', title: 'File ping.txt', locations: [{ path: filePath }],
        args: { Path: filePath, Content: 'pong\n' } },
      image: { name: 'invoke_subagent', kind: 'other', title: 'Run invoke_subagent',
        args: { Role: 'Image Generator', TypeName: 'image-generator', Prompt: 'Draw a daisy' } },
      approval: { name: 'run_command', kind: 'execute', title: 'Write-Output PING',
        args: { CommandLine: 'Write-Output PING', WaitMsBeforeAsync: 5000, toolSummary: 'Run Write-Output PING' } },
    };
    const spec = specs[script] || specs.edit;
    active.tool = { ...spec, rawInput: spec.args, sessionUpdate: 'tool_call', toolCallId: 'call_' + randomUUID(),
      status: 'in_progress' };
    update(active.tool);
    if (script === 'approval') {
      toolUpdate('pending');
      active.requestId = String(nextRequest++);
      return emit({ id: active.requestId, method: 'session/request_permission', params: { sessionId: session.id,
        toolCall: { ...active.tool, status: 'pending' }, options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } });
    }
    if (script === 'image') {
      toolUpdate('completed', { rawOutput: {} });
      const uri = 'file:///C:/mock/.gemini/antigravity-cli/brain/' + session.id + '/daisy.png';
      update(chunk('agent_message_chunk', '[daisy.png](' + uri + ')', 'step-' + randomUUID()));
      return finish();
    }
    toolUpdate('completed', { rawOutput: {}, content: [{ type: 'diff', path: filePath, newText: spec.args.Content }] });
  }
  answer();
}
listen(({ id, method, params = {}, result }) => {
  if (!method && active?.requestId && id === active.requestId && result) {
    const allowed = !active.cancelled && result.outcome?.outcome === 'selected' && result.outcome.optionId === 'allow';
    toolUpdate('in_progress');
    const output = allowed ? 'PING' : 'User denied permission to run command';
    toolUpdate(allowed ? 'completed' : 'failed', { rawOutput: allowed ? { exit_code: 0, output } : output,
      content: [{ type: 'content', content: { type: 'text', text: output } }] });
    if (active.cancelled || result.outcome?.outcome === 'cancelled') return finish('cancelled');
    return answer();
  }
  if (method === 'initialize') return reply(id, { protocolVersion: 1, agentCapabilities: {
    loadSession: true, load_session: true, sessionCapabilities: { load: {}, resume: {} },
    promptCapabilities: { image: true, audio: true, embeddedContext: true } },
    agentInfo: { name: 'Antigravity ACP Server', version: '1.5.30' }, authMethods: [] });
  if (method === 'session/new') {
    const session = { id: randomUUID(), model: modelIds[0], mode: 'default', cwd: params.cwd || process.cwd(), history: [] };
    store.put(session);
    return reply(id, config(session));
  }
  if (method === 'session/cancel') {
    if (active && params.sessionId === active.session.id) {
      if (active.requestId) active.cancelled = true;
      else finish('cancelled');
    }
    return;
  }
  if (id === undefined || !method) return;
  const session = store.get(params.sessionId);
  if (!session) return reject(id, 'Unknown session');
  switch (method) {
    case 'session/load':
      for (const item of session.history) notify(session, item);
      return reply(id, config(session));
    case 'session/resume': return reply(id, config(session));
    case 'session/set_model':
      session.model = params.modelId;
      store.put(session);
      reply(id, {});
      return notify(session, { sessionUpdate: 'config_option_update', configOptions: config(session).configOptions });
    case 'session/set_mode':
      if (!modes.includes(params.modeId)) return reject(id, params.modeId === 'auto' ?
        'Auto mode is not available: it needs the OS terminal sandbox and may not be rolled out to you yet' : 'Unknown mode');
      session.mode = params.modeId;
      store.put(session);
      reply(id, {});
      return notify(session, { sessionUpdate: 'current_mode_update', currentModeId: session.mode });
    case 'session/prompt':
      if (active) return reject(id, 'Turn already active');
      return begin(id, session, params.prompt);
    default: return reject(id, 'Unknown method', -32601);
  }
});
