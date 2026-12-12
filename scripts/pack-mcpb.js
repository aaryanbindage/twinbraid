'use strict';
// Builds twinbraid.mcpb (Claude Desktop extension) and twinbraid-skill.zip (Agensi) into dist/. Needs `zip`.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });
const { version } = require('../package.json');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
if (manifest.version !== version) throw new Error(`manifest.json ${manifest.version} != package.json ${version}`);

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'twinbraid-mcpb-'));
for (const f of ['manifest.json', 'icon.png', 'package.json', 'LICENSE', 'src/cli.js', 'src/mcp.js', 'src/core', 'src/sim']) {
  fs.cpSync(path.join(root, f), path.join(stage, f), { recursive: true });
}
const out = path.join(dist, 'twinbraid.mcpb');
fs.rmSync(out, { force: true });
execFileSync('zip', ['-qr', out, '.'], { cwd: stage });
const skill = path.join(dist, 'twinbraid-skill.zip');
fs.rmSync(skill, { force: true });
execFileSync('zip', ['-qr', skill, 'twinbraid'], { cwd: path.join(root, 'agensi') });
for (const f of [out, skill]) console.log(`${f}  (${Math.round(fs.statSync(f).size / 1024)} KB)`);
