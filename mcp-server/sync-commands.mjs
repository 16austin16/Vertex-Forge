#!/usr/bin/env node
// Refresh commands.json, the list of app commands the MCP server turns into tools.
// Run it with Vertex Forge open after adding or changing a command:
//   node mcp-server/sync-commands.mjs [bridge port, default 7878]
// The server registers a typed tool for every command in that file that has no hand-written tool,
// and adds any parameter a hand-written tool lacks, so new features reach MCP without extra code.
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = parseInt(process.argv[2] || process.env.VF_BRIDGE_PORT || '7878', 10);
const token = readFileSync(join(homedir(), '.vertex-forge', `bridge-${port}.token`), 'utf8').trim();
const res = await fetch(`http://127.0.0.1:${port}/rpc`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-VF-Token': token },
  body: JSON.stringify({ method: 'list_commands', params: {} }),
});
const body = await res.json();
if (body.error) throw new Error(body.error);
const list = body.result.map(({ name, description, params, extension }) => ({ name, description, params, extension }))
  .sort((a, b) => a.name.localeCompare(b.name));
const file = join(dirname(fileURLToPath(import.meta.url)), 'commands.json');
let before = [];
try { before = JSON.parse(readFileSync(file, 'utf8')); } catch {}
writeFileSync(file, JSON.stringify(list, null, 1) + '\n');
const old = new Set(before.map((c) => c.name)), now = new Set(list.map((c) => c.name));
console.log(`${list.length} commands written to ${file}`);
const added = list.filter((c) => !old.has(c.name)).map((c) => c.name), gone = before.filter((c) => !now.has(c.name)).map((c) => c.name);
if (added.length) console.log('new:', added.join(', '));
if (gone.length) console.log('removed:', gone.join(', '));
