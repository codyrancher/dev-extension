// agents-api loads seed modules through the mount and says which seed it runs; dev-api replaces one
// whose seed is stale (2026-11-15: a process started before the kubelet swapped a new seed in lost
// every module it had not loaded yet, and typing failed with "pane-send.mjs is not in its seed").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { mountSeed, seedFiles } from './seed-mount-rig.mjs';
import { agentsApiSupervisor, agentsApiSeedStale, AGENTS_API_VERSION } from '../dev-api/agents-api.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const service = fs.readFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), 'utf8');
const server = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');

test('no seed module is imported relative to this file; each goes through the mount and is tried again', () => {
  const code = service.split('\n').filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line)).join('\n');

  assert.doesNotMatch(code, /import\(['`]\.\//, 'a relative import names the timestamped directory');
  assert.match(service, /const SEED_IMPORT_RETRY_MS = 30_000;/);
  for (const loader of ['chatReader', 'agentReads', 'conversationReads', 'paneForks', 'seedModule']) {
    const at = service.indexOf(`function ${ loader }(`);
    const body = service.slice(at, service.indexOf('\n}\n', at));

    assert.match(body, /seedImport\(/, `${ loader } loads through seedImport`);
  }
});

test('every seed module agents-api names loads after an update, from the seed that is there, though it had loaded others before (V49)', async(t) => {
  const seed = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));

  t.after(() => fs.rmSync(seed, { recursive: true, force: true }));
  const files = seedFiles();
  const first = mountSeed(seed, { ...files, 'probe.mjs': 'export const said = "first";\n' });
  // The loader as it ships, against this seed.
  const start = service.indexOf('const SEED_DATA = ');
  const end = service.indexOf('\n}\n', service.indexOf('function seedImport(')) + 3;
  const said = [];
  // eslint-disable-next-line no-new-func
  const make = new Function('SEED', 'fs', 'crypto', 'pathToFileURL', 'say', `${ service.slice(start, end) }\nreturn { seedImport, seedHeader };`);
  const loader = make(seed, fs, crypto, pathToFileURL, (line) => said.push(line));

  assert.equal(loader.seedHeader(), first);
  assert.equal((await loader.seedImport('probe.mjs')).said, 'first');
  const second = mountSeed(seed, { ...files, 'probe-2.mjs': 'export const said = "second";\n' });

  assert.equal((await loader.seedImport('probe-2.mjs'))?.said, 'second');
  assert.equal(loader.seedHeader(), `stale ${ first } ${ second }`);
  const names = new Set(service.split('\n').filter((line) => /seed(Import|Module)\b/.test(line)).flatMap((line) => line.match(/(?<=')[\w-]+\.mjs(?=')/g) || []));

  assert.ok(names.size > 20 && names.has('ws-frame.mjs') && names.has('mcp-sync.mjs'), [...names].join(' '));
  for (const name of names) {
    assert.ok(await loader.seedImport(name), `${ name }: ${ said.join('; ') }`);
  }
  assert.deepEqual(said, []);
  // One that is not there is null, said once with what is missing for it, and not remembered for ever.
  assert.equal(await loader.seedImport('missing.mjs', 'nothing works'), null);
  assert.equal(await loader.seedImport('missing.mjs', 'nothing works'), null);
  assert.equal(said.length, 1);
  assert.match(said[0], /^missing\.mjs could not be loaded, so nothing works: .*; trying again in 30s$/s);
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
