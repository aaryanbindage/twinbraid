'use strict';
/**
 * Twinbraid MCP server (stdio). Lets Claude, Codex or any MCP client start a paired session
 * (any two agents in one workspace), follow it, message the agents and stop it.
 *   npx -y twinbraid mcp
 * No dependencies: the same engine as the desktop app and the CLI.
 */
const path = require('node:path');
const readline = require('node:readline');
const { buildRoom } = require('./core/factory');
const { KINDS } = require('./core/registry');
const { version } = require('../package.json');

const PROTOCOL = '2025-06-18';
const sessions = new Map();
let nextId = 1;

const AGENT = { type: 'string', description: 'Agent kind, optionally with a model: claude, codex, ollama:qwen2.5-coder, lmstudio, gemini, aider, opencode, openai:gpt-4.1, openrouter:<model> ...' };
const TOOLS = [
  {
    name: 'twinbraid_pair',
    description: 'Start two coding agents working together on a task in a project folder (for example Codex plus a local model, or two Claude Code instances), wait until they finish, pause, or need the user, and return what they said and which files they changed. Use for tasks that benefit from a second agent reviewing or splitting the work.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'What the two agents should do' },
        cwd: { type: 'string', description: 'Project folder (default: current working directory)' },
        a: { ...AGENT, description: AGENT.description + ' (default claude)' },
        b: { ...AGENT, description: AGENT.description + ' (default codex)' },
        lead: { type: 'string', enum: ['a', 'b', 'none'], description: 'Which agent leads (default a)' },
        permission: { type: 'string', enum: ['workspace', 'careful', 'full'], description: 'What the agents may do (default workspace: edit files in the folder and run commands there)' },
        max_exchanges: { type: 'integer', description: 'Pause after this many agent-to-agent messages (default 14)' },
        base_url: { type: 'string', description: 'Base URL for OpenAI-compatible local servers' },
        max_wait_seconds: { type: 'number', description: 'Return after this long even if still working (default 600); keep following with twinbraid_wait' },
      },
      required: ['task'],
    },
  },
  {
    name: 'twinbraid_wait',
    description: 'Wait for a Twinbraid session to go idle (done, paused, needs the user) and return everything that happened since the last read.',
    inputSchema: { type: 'object', properties: { session: { type: 'string' }, max_wait_seconds: { type: 'number' } }, required: ['session'] },
  },
  {
    name: 'twinbraid_read',
    description: 'Return what happened in a Twinbraid session since the last read, without waiting.',
    inputSchema: { type: 'object', properties: { session: { type: 'string' } }, required: ['session'] },
  },
  {
    name: 'twinbraid_send',
    description: 'Send a message to one agent or both in a Twinbraid session (answers a question, redirects them, or resumes a paused session).',
    inputSchema: {
      type: 'object',
      properties: {
        session: { type: 'string' },
        text: { type: 'string' },
        to: { type: 'string', description: "'both' (default) or an agent id from the session" },
        interrupt: { type: 'boolean', description: 'Cut into the current turn instead of queueing' },
      },
      required: ['session', 'text'],
    },
  },
  {
    name: 'twinbraid_stop',
    description: 'Stop both agents in a Twinbraid session (they can be resumed with twinbraid_send) or end it with end: true.',
    inputSchema: { type: 'object', properties: { session: { type: 'string' }, end: { type: 'boolean' } }, required: ['session'] },
  },
  {
    name: 'twinbraid_agents',
    description: 'List the agent kinds Twinbraid can pair and what each needs.',
    inputSchema: { type: 'object', properties: {} },
  },
];

const clip = (s, n = 1500) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function spec(v, baseUrl) {
  const i = v.indexOf(':');
  const kind = i < 0 ? v : v.slice(0, i);
  const s = { kind };
  if (i >= 0 && v.slice(i + 1)) s.model = v.slice(i + 1);
  if (baseUrl && !['claude', 'codex'].includes(kind)) s.baseUrl = baseUrl;
  return s;
}

function start(a) {
  const cwd = path.resolve(a.cwd || process.cwd());
  const room = buildRoom({
    cwd,
    lead: a.lead || 'a',
    permission: a.permission || 'workspace',
    maxExchanges: Number(a.max_exchanges || 14),
    agents: [spec(a.a || 'claude', a.base_url), spec(a.b || 'codex', a.base_url)],
  });
  const id = `s${nextId++}`;
  const s = { id, room, cwd, task: a.task, events: [], cursor: 0, idle: null, waiters: [] };
  room.on('event', (e) => {
    if (e.t === 'stats' || e.t === 'thinking' || e.t === 'inbox') return;
    s.events.push(e);
    if (e.t === 'room') {
      s.idle = e.state === 'idle' ? e.reason : null;
      if (s.idle) s.waiters.splice(0).forEach((w) => w());
    }
  });
  sessions.set(id, s);
  room.start(a.task);
  return s;
}

function get(id) {
  const s = sessions.get(id);
  if (!s) throw new Error(`no session ${id}; start one with twinbraid_pair`);
  return s;
}

function waitIdle(s, seconds) {
  if (s.idle) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => { s.waiters = s.waiters.filter((w) => w !== done); resolve(false); }, 1000 * Number(seconds || 600));
    const done = () => { clearTimeout(t); resolve(true); };
    s.waiters.push(done);
  });
}

const REASONS = { done: 'both agents agree the task is complete', 'ask-user': 'an agent is waiting for an answer from you (reply with twinbraid_send)', paused: 'paused (resume with twinbraid_send)', limit: 'paused after the agent-to-agent message limit (send a message to continue)', quiet: 'idle' };

function report(s) {
  const fresh = s.events.slice(s.cursor);
  s.cursor = s.events.length;
  const lines = [];
  const changed = new Map();
  let tools = 0;
  for (const e of fresh) {
    if (e.t === 'chat') {
      if (e.kind === 'task') continue;
      if (e.kind === 'note') lines.push(`  (${e.from}: ${clip(e.text, 300)})`);
      else lines.push(`${e.from} → ${e.to}${e.kind === 'ask' ? ' (asks you)' : ''}:\n${clip(e.text).replace(/^/gm, '  ')}`);
    } else if (e.t === 'tool' && e.phase === 'end') {
      tools++;
    } else if (e.t === 'change') {
      for (const f of e.files) {
        const c = changed.get(f.file) || { add: 0, del: 0, by: new Set() };
        c.add += f.add; c.del += f.del; c.by.add(e.agent);
        changed.set(f.file, c);
      }
    }
  }
  const snap = s.room.snapshot();
  const head = [`session ${s.id} in ${s.cwd}`,
    `status: ${s.idle ? REASONS[s.idle] || s.idle : 'agents are working'}`,
    `elapsed ${(snap.elapsedMs / 1000).toFixed(0)}s, ${snap.exchanges} agent-to-agent messages, ${tools} tool calls since last read`];
  for (const [id, a] of Object.entries(snap.agents)) head.push(`  ${id}: ${a.state}, ${a.tokens} tokens, +${a.add}/-${a.del} lines in ${a.files} files${a.cost ? `, $${a.cost.toFixed(3)}` : ''}`);
  const files = [...changed].map(([f, c]) => `  ${f}  +${c.add} -${c.del}  (${[...c.by].join(', ')})`);
  return [head.join('\n'), files.length ? `files changed since last read:\n${files.join('\n')}` : '',
    lines.length ? `--- conversation ---\n${lines.join('\n\n')}` : '(nothing new said)'].filter(Boolean).join('\n\n');
}

async function callTool(name, a) {
  if (name === 'twinbraid_agents') {
    return Object.entries(KINDS).filter(([k]) => k !== 'mock').map(([k, v]) => `${k.padEnd(14)} ${v.label}: ${v.hint || ''}`).join('\n');
  }
  if (name === 'twinbraid_pair') {
    const s = start(a);
    await waitIdle(s, a.max_wait_seconds);
    return report(s);
  }
  const s = get(a.session);
  if (name === 'twinbraid_wait') { await waitIdle(s, a.max_wait_seconds); return report(s); }
  if (name === 'twinbraid_read') return report(s);
  if (name === 'twinbraid_send') {
    s.idle = null;
    s.room.send({ to: a.to || 'both', text: a.text, interrupt: !!a.interrupt });
    return `sent to ${a.to || 'both'}; follow with twinbraid_wait`;
  }
  if (name === 'twinbraid_stop') {
    if (a.end) { s.room.dispose(); sessions.delete(s.id); return `session ${s.id} ended`; }
    s.room.stopAll();
    return `session ${s.id} stopped; resume with twinbraid_send`;
  }
  throw new Error(`unknown tool ${name}`);
}

async function handle(msg) {
  const { id, method, params = {} } = msg;
  if (id === undefined || id === null) return null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') {
    const want = params.protocolVersion || PROTOCOL;
    return ok({
      protocolVersion: want <= PROTOCOL ? want : PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: { name: 'twinbraid', title: 'Twinbraid', version },
      instructions: 'Twinbraid runs two coding agents together on one project. Use twinbraid_pair to start them on a task.',
    });
  }
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: TOOLS });
  if (method === 'tools/call') {
    if (!TOOLS.some((t) => t.name === params.name)) return { jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool ${params.name}` } };
    try {
      return ok({ content: [{ type: 'text', text: await callTool(params.name, params.arguments || {}) }], isError: false });
    } catch (e) {
      return ok({ content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } };
}

function serve(input = process.stdin, output = process.stdout) {
  // stdout is the protocol channel: keep agent logs off it
  console.log = console.info = (...x) => process.stderr.write(x.join(' ') + '\n');
  const rl = readline.createInterface({ input });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n'); return; }
    const res = Array.isArray(msg) ? (await Promise.all(msg.map(handle))).filter(Boolean) : await handle(msg);
    if (res && (!Array.isArray(res) || res.length)) output.write(JSON.stringify(res) + '\n');
  });
  rl.on('close', () => { for (const s of sessions.values()) s.room.dispose(); process.exit(0); });
}

module.exports = { serve, handle, TOOLS };
