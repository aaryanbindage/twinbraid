'use strict';
// The MCP server end to end over stdio, with the simulated Codex + simulated local model (real adapters).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

function client() {
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'cli.js'), 'mcp'], {
    env: { ...process.env, FAKE_CODEX_SPEED: '0.02', FAKE_CLI_SPEED: '0.02' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  readline.createInterface({ input: p.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  });
  let n = 0;
  const call = (method, params = {}) => new Promise((resolve) => {
    const id = ++n;
    pending.set(id, resolve);
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const tool = async (name, args = {}) => {
    const r = (await call('tools/call', { name, arguments: args })).result;
    return { text: r.content[0].text, err: r.isError };
  };
  return { call, tool, close: () => p.stdin.end(), proc: p };
}

test('MCP: handshake, pair two simulated agents, follow up, stop', { timeout: 90000 }, async () => {
  const c = client();
  try {
    const init = (await c.call('initialize', { protocolVersion: '2025-06-18', capabilities: {} })).result;
    assert.strictEqual(init.serverInfo.name, 'twinbraid');
    const names = (await c.call('tools/list')).result.tools.map((t) => t.name);
    assert.ok(names.includes('twinbraid_pair'));
    assert.match((await c.tool('twinbraid_agents')).text, /ollama/);

    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'twinbraid-mcp-'));
    fs.writeFileSync(path.join(cwd, 'package.json'), '{}');
    const r = await c.tool('twinbraid_pair', { task: 'Build a tiny add() function with a test.', cwd, a: 'codex-sim', b: 'local-sim', max_wait_seconds: 60 });
    assert.ok(!r.err, r.text);
    assert.match(r.text, /^session s1 in /);
    assert.match(r.text, /status: /);
    assert.match(r.text, /--- conversation ---/);
    assert.match(r.text, /files changed since last read:/);
    assert.ok(fs.readdirSync(cwd).length > 1, 'the agents should have written files');

    // reading again only returns what's new
    assert.match((await c.tool('twinbraid_read', { session: 's1' })).text, /nothing new said/);
    assert.match((await c.tool('twinbraid_send', { session: 's1', text: 'Thanks, add a README too.' })).text, /sent to both/);
    assert.match((await c.tool('twinbraid_stop', { session: 's1' })).text, /stopped/);
    assert.match((await c.tool('twinbraid_stop', { session: 's1', end: true })).text, /ended/);
    assert.ok((await c.tool('twinbraid_read', { session: 's1' })).err);
    assert.strictEqual((await c.call('nope')).error.code, -32601);
  } finally {
    c.close();
  }
});
