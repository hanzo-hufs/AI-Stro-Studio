'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');

const argv = process.argv.slice(2);
function option(flag) {
  const index = argv.indexOf(flag);
  const value = index >= 0 && argv[index + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

function requireArgs(valid, usage) {
  if (!valid) {
    process.stderr.write(usage + '\n');
    process.exit(2);
  }
}

function listen(handle) {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on('line', line => {
    if (!line.trim()) return;
    const frame = JSON.parse(line);
    if (process.env.AISTRO_MOCK_LOG) {
      fs.appendFileSync(process.env.AISTRO_MOCK_LOG, JSON.stringify(frame) + '\n');
    }
    handle(frame);
  });
}

function send(frame) {
  process.stdout.write(JSON.stringify(frame) + '\n');
}

function promptText(content) {
  if (typeof content === 'string') return content;
  return (content ?? []).filter(block => block.type === 'text').map(block => block.text).join(' ');
}

function scenario(content) {
  return promptText(content).trim().split(/\s+/)[0] || 'text';
}

// Supplying a test-owned directory lets a restarted CLI resume the same fixture.
function sessions(provider) {
  const records = new Map();
  const dir = process.env.AISTRO_MOCK_STATE_DIR;
  function filename(id) { return path.join(dir, provider + '-' + id + '.json'); }
  return {
    put(record) {
      records.set(record.id, record);
      if (dir) {
        fs.mkdirSync(dir, { recursive: true });
        const temp = filename(record.id) + '.' + randomUUID();
        fs.writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
        fs.renameSync(temp, filename(record.id));
      }
    },
    get(id) {
      if (records.has(id)) return records.get(id);
      if (!dir || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return;
      try { return JSON.parse(fs.readFileSync(filename(id), 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
  };
}

module.exports = { argv, option, requireArgs, listen, send, promptText, scenario, sessions, randomUUID };
