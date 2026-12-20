'use strict';

const { argv, requireArgs, listen, send, sessions, randomUUID } = require('./common.cjs');
requireArgs(argv.includes('--acp') && argv.includes('--stdio'), 'Expected --acp --stdio');
const saved = sessions('copilot');
const frame = value => send({ jsonrpc: '2.0', ...value });
const update = (sessionId, sessionUpdate, content) => frame({
  method: 'session/update', params: { sessionId, update: { sessionUpdate, content: { type: 'text', text: content } } },
});
listen(({ id, method, params = {} }) => {
  if (id === undefined) return;
  const reply = result => frame({ id, result });
  if (method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  if (method === 'session/new') {
    const session = { id: randomUUID(), turns: [] };
    saved.put(session);
    return reply({ sessionId: session.id });
  }
  const session = saved.get(params.sessionId);
  if (!session) return frame({ id, error: { code: -32602, message: 'Unknown session' } });
  switch (method) {
    case 'session/load':
      for (const turn of session.turns) update(session.id, 'agent_message_chunk', turn);
      return reply({});
    case 'session/set_config_option': return reply({ configOptions: [] });
    case 'session/prompt':
      update(session.id, 'agent_message_chunk', 'Copilot PING');
      session.turns.push('Copilot PING');
      saved.put(session);
      return reply({ stopReason: 'end_turn' });
    default: return frame({ id, error: { code: -32601, message: 'Unknown method' } });
  }
});
