'use strict';

const { argv, option, requireArgs, listen, send, scenario, randomUUID } = require('./common.cjs');
const sessionId = option('--session-id') || option('--resume');
requireArgs(argv.includes('--print') && argv.includes('--include-partial-messages') &&
  option('--input-format') === 'stream-json' && option('--output-format') === 'stream-json' &&
  option('--permission-mode') === 'manual' && option('--permission-prompt-tool') === 'stdio' &&
  sessionId, 'Expected stream-json print arguments, manual stdio permissions and a session ID.');

let model = option('--model') || 'claude-sonnet-5-5';
let mode = 'default';
let turn;
const usage = { input_tokens: 10, output_tokens: 4, output_tokens_details: { thinking_tokens: 0 } };

function emit(frame) {
  send({ ...frame, session_id: sessionId, uuid: randomUUID() });
}
function stream(type, data = {}) {
  emit({ type: 'stream_event', parent_tool_use_id: null, api_message_id: turn.messageId,
    event: { type, ...data } });
}
function block(start, deltas, completed) {
  const index = turn.index++;
  stream('content_block_start', { index, content_block: start });
  for (const delta of deltas) stream('content_block_delta', { index, delta });
  emit({ type: 'assistant', parent_tool_use_id: null, message: { type: 'message', role: 'assistant',
    id: turn.messageId, model, content: [completed], usage } });
  stream('content_block_stop', { index });
}
function startMessage() {
  turn.messageId = 'msg_' + randomUUID();
  turn.index = 0;
  stream('message_start', { message: { id: turn.messageId, type: 'message', role: 'assistant',
    model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
}
function endMessage(stop_reason) {
  stream('message_delta', { delta: { stop_reason, stop_sequence: null }, usage });
  stream('message_stop');
}
function finish(stopReason = 'end_turn', result = 'PING') {
  const failed = ['rate_limit', 'interrupted'].includes(stopReason);
  emit({ type: 'result', subtype: failed ? 'error_during_execution' : 'success', is_error: failed,
    result, stop_reason: stopReason, terminal_reason: failed ? stopReason : 'completed',
    num_turns: 1, usage, permission_denials: turn.denials });
  turn = undefined;
}
function textReply() {
  block({ type: 'text', text: '' }, ['PI', 'NG'].map(text => ({ type: 'text_delta', text })),
    { type: 'text', text: 'PING' });
  endMessage('end_turn');
  finish();
}
function toolResult(allowed, message, echo) {
  const { toolId, input } = turn;
  endMessage('tool_use');
  if (echo) send(echo);
  if (!allowed) turn.denials.push({ tool_name: 'Write', tool_use_id: toolId, tool_input: input });
  emit({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{
    type: 'tool_result', tool_use_id: toolId, content: message, is_error: !allowed }] },
    tool_use_result: allowed ? { type: 'create', filePath: input.file_path, content: input.content } : message,
    tool_result_meta: [{ id: toolId, permission_decision: { decision: allowed ? 'accept' : 'reject',
      source: allowed ? 'user_temporary' : 'user_reject' } }] });
  startMessage();
  textReply();
}
function begin(content) {
  const script = scenario(content);
  if (script === 'crash') process.exit(1);
  turn = { denials: [] };
  emit({ type: 'system', subtype: 'init', permissionMode: mode, model, tools: ['Write'] });
  startMessage();
  if (script === 'slow') return; // stays in flight until interrupt or EOF
  if (script === 'quota') {
    emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour',
      resetsAt: Math.floor(Date.now() / 1000) + 300 } });
    return finish('rate_limit', 'Rate limit reached');
  }
  if (script === 'thinking') {
    emit({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50, estimated_tokens_delta: 50 });
    block({ type: 'thinking', thinking: '', signature: '' },
      [{ type: 'thinking_delta', thinking: '', estimated_tokens: 50 }], { type: 'thinking', thinking: '', signature: 'mock' });
  }
  if (script === 'tool' || script === 'approval') {
    turn.toolId = 'toolu_' + randomUUID();
    turn.input = { file_path: 'ping.txt', content: 'pong\n' };
    const tool = { type: 'tool_use', id: turn.toolId, name: 'Write', input: {} };
    block(tool, [{ type: 'input_json_delta', partial_json: JSON.stringify(turn.input) }], { ...tool, input: turn.input });
    if (script === 'tool') return toolResult(true, 'Created ping.txt');
    turn.approvalId = randomUUID();
    return send({ type: 'control_request', request_id: turn.approvalId, request: { subtype: 'can_use_tool',
      tool_name: 'Write', display_name: 'Write', input: turn.input, description: 'ping.txt', tool_use_id: turn.toolId,
      permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] } });
  }
  textReply();
}

listen(frame => {
  if (frame.type === 'user' && !turn) return begin(frame.message.content);
  if (frame.type === 'control_response' && turn?.approvalId && frame.response?.request_id === turn.approvalId) {
    const decision = frame.response.response;
    return toolResult(decision?.behavior === 'allow', decision?.message || 'Created ping.txt', frame);
  }
  if (frame.type !== 'control_request') return;
  const reply = response => send({ type: 'control_response', response: { subtype: 'success',
    request_id: frame.request_id, response } });
  switch (frame.request.subtype) {
    case 'initialize':
      return reply({ commands: [], agents: [], models: [{ value: model, displayName: model }],
        claude_code_version: '2.1.332', current_permission_mode: mode, session_state: 'idle' });
    case 'set_model':
      model = frame.request.model === 'sonnet' ? 'claude-sonnet-5-5' : frame.request.model;
      return reply({ model });
    case 'set_permission_mode':
      mode = frame.request.mode;
      reply({ mode });
      return emit({ type: 'system', subtype: 'status', permissionMode: mode });
    case 'interrupt':
      reply({ still_queued: [] });
      if (turn) finish('interrupted', 'Interrupted');
      return;
    default:
      send({ type: 'control_response', response: { subtype: 'error', request_id: frame.request_id,
        error: 'Unsupported control request subtype: ' + frame.request.subtype, error_code: 'unsupported_request' } });
  }
});
