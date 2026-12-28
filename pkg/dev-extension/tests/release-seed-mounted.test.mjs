// A release is verified only once agents-api runs the seed its page wrote (V47). The node brings a new ConfigMap into the
// agent's pod up to a minute or two after it was written; until then the last release's seed is the one mounted, and
// 0.3.10079 was called verified on it 22 s early, and eleven minutes before its own chat service ran.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { mountSeed, seedFiles } from './seed-mount-rig.mjs';
import { releaseVerifyChecks, releaseVerifyNext } from '../dev-api/release-verify.mjs';
import { releaseTrackRows } from '../release-track.mjs';
import { releaseUpdatesRollBlock } from '../release-updates.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-28T08:54:13Z');
const V = '0.3.900';
const facts = (seed) => ({
  labels: { 'dev-api': V, 'external-services-api': V, 'ui-aggregator-api': V }, devApi: [{ pod: 'dev-api-1', ready: true, release: V }], aggregator: { ready: true, release: V }, seed: { ok: true, label: V, ...seed },
});
const record = {
  version: V, purpose: 'release', state: 'installed', from: '0.3.899', loadedAt: new Date(NOW).toISOString(), ranAt: new Date(NOW).toISOString(),
};

/** agents-api's sum of the seed at `seed`, and dev-api's of a ConfigMap's data, each as it ships. */
const service = read('seed/agent/state-api.mjs');
const sumCode = service.slice(service.indexOf('const SEED_SUM = '), service.indexOf('\n})();\n', service.indexOf('const SEED_SUM = ')) + 6);
const loadedSum = (seed) => new Function('SEED', 'SEED_LOADED', 'fs', 'crypto', `${ sumCode }\nreturn SEED_SUM;`)(seed, fs.readlinkSync(path.join(seed, '..data')), fs, crypto);
const server = read('dev-api/server.mjs');
const heldCode = server.slice(server.indexOf('function releaseVerifySeedSum('), server.indexOf('\n}\n', server.indexOf('function releaseVerifySeedSum(')) + 2);
const heldSum = new Function('crypto', `${ heldCode }\nreturn releaseVerifySeedSum;`)(crypto);

test('agents-api and dev-api give one seed one sum, and any change to it another', (t) => {
  const seed = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-sum-'));

  t.after(() => fs.rmSync(seed, { recursive: true, force: true }));
  const files = { ...seedFiles(), 'accents.md': 'é 漢 🙂\r\n', empty: '' };

  mountSeed(seed, files);
  const first = loadedSum(seed);

  assert.match(first, /^[0-9a-f]{16}$/);
  assert.equal(heldSum(Object.fromEntries(Object.entries(files).reverse())), first, 'whatever order the keys come in');
  assert.notEqual(heldSum({ ...files, empty: ' ' }), first);
  assert.notEqual(heldSum({ ...files, more: '' }), first);
  mountSeed(seed, { ...files, empty: ' ' });
  assert.equal(loadedSum(seed), heldSum({ ...files, empty: ' ' }));
  assert.match(service, /\['\/seed', [^\n]*\n[^\n]*\bsum: SEED_SUM\b/);
});

test('verified waits for the node to bring the new seed, and for agents-api to start on it', () => {
  // V47's times: the page wrote the seed at 0; the services answered at 9 s, the node had it at 31 s, a held restart came.
  const at = (ms) => ms < 31_000 ? facts({ seed: '..a', sum: { loaded: 'old', held: 'new' } })
    : ms < 120_000 ? facts({ seed: 'stale ..a ..b', sum: { loaded: 'old', held: 'new' }, held: { busy: 1 } })
      : facts({ seed: '..b', sum: { loaded: 'new', held: 'new' } });
  let release = { state: 'verifying', version: V };
  const seen = [];

  for (let ms = 9_000; release.state === 'verifying' && ms < 10 * 60_000; ms += 15_000) {
    release = { ...release, ...releaseVerifyNext({ release, record, facts: at(ms), now: NOW + ms, versions: [V, '0.3.899'] }).release };
    seen.push([ms, release.state]);
  }
  assert.deepEqual(seen.at(-1), [129_000, 'verified']);
  assert.equal(release.checks.find((c) => c.name === 'seed').said, `agents-api runs the seed mounted now, which ${ V } wrote`);
});

test('a release that left the seed alone passes at the first look, and one nobody could compare does not', () => {
  const check = (seed) => releaseVerifyChecks(V, facts({ seed: '..a', label: '0.3.850', ...seed })).checks[3];

  assert.equal(check({ sum: { loaded: 'same', held: 'same' } }).ok, true);
  assert.deepEqual(check({ sum: { loaded: 'old', held: 'new' } }), { name: 'seed', ok: false, said: 'agents-api runs an earlier seed: the node has not brought the new one into its pod yet' });
  // An agents-api from before it gave a sum runs an earlier release's seed; an unread ConfigMap says nothing.
  assert.deepEqual(check({ sum: { loaded: '', held: 'new' } }), { name: 'seed', ok: false, said: 'agents-api does not say which seed it runs: the node has not brought the new one into its pod yet' });
  assert.deepEqual(check({ sum: { loaded: 'old', held: '' } }), { name: 'seed', ok: false, said: 'the seed\'s ConfigMap could not be read' });
  assert.equal(check({ sum: { loaded: '', held: '' } }).ok, false);
});

test('where there is no runner, the row says what it waits for, and is not called late for the node\'s minute', () => {
  const row = (seed) => releaseUpdatesRollBlock({
    verify: { version: V, rows: releaseTrackRows(V, facts(seed), {}, NOW) }, record, version: V, now: NOW + 80_000,
  }).rows.find((r) => r.id === 'agent');

  assert.deepEqual(row({ seed: '..a', sum: { loaded: 'old', held: 'new' } }), {
    ...row({ seed: '..a', sum: { loaded: 'old', held: 'new' } }), status: 'running', words: 'Waiting for the new files to reach the chat service · 1 min 20 s',
  });
  assert.equal(row({ seed: '..a', sum: { loaded: 'new', held: 'new' } }).status, 'ready');
});
