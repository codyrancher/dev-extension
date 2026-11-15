// agents-api loads seed modules through the mount and says which seed it runs; dev-api replaces one
// whose seed is stale (2026-11-15: a process started before the kubelet swapped a new seed in lost
// every module it had not loaded yet, and typing failed with "pane-send.mjs is not in its seed").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { agentsApiSupervisor, agentsApiSeedStale, AGENTS_API_VERSION } from '../dev-api/agents-api.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const service = fs.readFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), 'utf8');
const server = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');

test('no seed module is imported relative to this file; each goes through the mount and is tried again', () => {
  const code = service.split('\n').filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line)).join('\n');

  assert.doesNotMatch(code, /import\(['`]\.\//, 'a relative import names the timestamped directory');
  assert.match(service, /import\(`\$\{ pathToFileURL\(`\$\{ SEED \}\/\$\{ name \}`\)\.href \}\?seed=/);
  assert.match(service, /const SEED_IMPORT_RETRY_MS = 30_000;/);
  for (const loader of ['chatReader', 'agentReads', 'conversationReads', 'paneForks', 'seedModule']) {
    const at = service.indexOf(`function ${ loader }(`);
    const body = service.slice(at, service.indexOf('\n}\n', at));

    assert.match(body, /seedImport\(/, `${ loader } loads through seedImport`);
  }
});

test('a module first imported after the mount moved on comes from the seed that is there', async() => {
  // A mount as the kubelet makes one: <seed>/..data -> a timestamped directory, files linked through it.
  const seed = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  const first = path.join(seed, '..2026_11_15_02_29_59.1');

  fs.mkdirSync(first);
  fs.symlinkSync(path.basename(first), path.join(seed, '..data'));
  fs.writeFileSync(path.join(first, 'probe.mjs'), 'export const said = "first";\n');
  fs.symlinkSync('..data/probe.mjs', path.join(seed, 'probe.mjs'));
  // The loader as it ships, against this seed.
  const start = service.indexOf('const SEED_DATA = ');
  const end = service.indexOf('\n}\n', service.indexOf('function seedImport(')) + 3;
  const { pathToFileURL } = await import('node:url');
  const said = [];
  // eslint-disable-next-line no-new-func
  const make = new Function('SEED', 'fs', 'pathToFileURL', 'say', `${ service.slice(start, end) }\nreturn { seedImport, seedHeader, seedNow };`);
  const loader = make(seed, fs, pathToFileURL, (line) => said.push(line));

  assert.equal(loader.seedHeader(), path.basename(first));
  // The kubelet swaps a new seed in and deletes the old directory.
  const second = path.join(seed, '..2026_11_15_02_31_10.2');

  fs.mkdirSync(second);
  fs.writeFileSync(path.join(second, 'probe.mjs'), 'export const said = "second";\n');
  fs.symlinkSync(path.basename(second), path.join(seed, '..data.tmp'));
  fs.renameSync(path.join(seed, '..data.tmp'), path.join(seed, '..data'));
  fs.rmSync(first, { recursive: true, force: true });

  assert.equal((await loader.seedImport('probe.mjs'))?.said, 'second', 'loaded through the mount, not the deleted directory');
  assert.equal(loader.seedHeader(), `stale ${ path.basename(first) } ${ path.basename(second) }`);
  // A module that is not there is null, said once, and not remembered for ever.
  assert.equal(await loader.seedImport('missing.mjs', 'nothing'), null);
  assert.equal(said.length, 1);
  fs.rmSync(seed, { recursive: true, force: true });
});

test('dev-api replaces an agents-api that says its seed is stale, once per backoff, and only then', async() => {
  const execs = [];
  let seed = 'stale ..a ..b';
  const fetchFn = async() => new Response(JSON.stringify({ version: AGENTS_API_VERSION, ok: true }), {
    status: 200, headers: { 'x-state-api': String(AGENTS_API_VERSION), 'x-state-seed': seed },
  });
  const client = agentsApiSupervisor({
    url: "http://agents-api", fetch: fetchFn, holder: () => true, log: () => {},
    exec: async(verb) => {
      execs.push(verb);

      return { out: 'state-api started (1) on 8111\ntoken abc', pod: 'agent-x' };
    },
  });

  await client.call('/healthz').catch(() => {});
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(execs, ['restart'], 'replaced');
  await client.call('/healthz').catch(() => {});
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(execs, ['restart'], 'not again inside the backoff');
  seed = '..b';
  assert.equal(agentsApiSeedStale(seed), false);
  assert.equal(agentsApiSeedStale(''), false, 'an answer that says nothing is no reason');
  assert.equal(agentsApiSeedStale('stale ..a ..b'), true);
});

test('dev-api asks /seed once at start, patiently, so a process from before seed reporting is replaced', () => {
  const at = server.indexOf('async function followAgents()');

  assert.match(server.slice(at, at + 900), /agentsApiClient\.patiently\('\/seed', \(\) => agentsApiClient\.call\('\/seed'\)\)/);
  assert.match(service, /\['\/seed', async\(\) => \(\{/, 'agents-api serves /seed');
});
