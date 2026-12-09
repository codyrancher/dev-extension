// Multi-user phase 1, from D's verification run: a running workspace whose `dev-terminal` map was written before a
// release added a file (`dev-proof`) gets it without a restart. dev-api's repair rewrites a map that lacks a file of
// WS_TERMINAL_FILES, not only a missing map; the kubelet then fills the pod's /seed. terminalsToRepair over lists, and
// server.mjs's repairTerminals from its source over a fake apiserver, as tests/refactor-step4.test.mjs runs it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { terminalsToRepair } from '../dev-api/workspace-setup.mjs';
import { singleFlight } from '../dev-api/housekeeping.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const LABEL = 'dev.rancher.io/workspace';
const FILES = server.match(/^const WS_TERMINAL_FILES = (\[[^\]]*\]);$/m)[1];
const WS_TERMINAL_FILES = JSON.parse(FILES.replace(/'/g, '"'));
const ns = (name) => ({ metadata: { name: `dev-${ name }`, labels: { [LABEL]: name } }, status: { phase: 'Active' } });
const map = (name, files) => ({ metadata: { namespace: `dev-${ name }`, name: 'dev-terminal' }, data: Object.fromEntries(files.map((f) => [f, `# ${ f }`])) });

test('a map lacking a file it should hold is repaired like a missing one; a whole map, or one with more, is not', () => {
  assert.ok(WS_TERMINAL_FILES.includes('dev-proof'), 'dev-proof is one of the files');
  const before = WS_TERMINAL_FILES.filter((f) => f !== 'dev-proof');
  const terminals = [map('old', before), map('whole', WS_TERMINAL_FILES), map('more', [...WS_TERMINAL_FILES, 'retired.sh'])];
  const namespaces = [ns('old'), ns('whole'), ns('more'), ns('none')];
  const opts = { label: LABEL, files: WS_TERMINAL_FILES, now: 1_000_000, gapMs: 600_000 };

  assert.deepEqual(terminalsToRepair(namespaces, terminals, opts), ['old', 'none']);
  assert.deepEqual(terminalsToRepair(namespaces, terminals, { ...opts, tried: new Map([['dev-old', 900_000]]) }), ['none'], 'not again within the gap');
  assert.deepEqual(terminalsToRepair(namespaces, terminals, { ...opts, files: [] }), ['none'], 'without files, only a missing map, as before');
});

/** repairTerminals from server.mjs's source, over a fake LIST and a recorded wsFinishNamespace. */
function repairer(items) {
  const finished = [];
  const said = [];
  const start = server.indexOf('const TERMINAL_REPAIR_GAP_MS');
  const code = server.slice(start, server.indexOf('\n});\n', start) + 5);
  const deps = {
    k8s:               async() => ({ items }),
    kubeList:          () => null,
    terminalsToRepair,
    singleFlight,
    LABEL_WORKSPACE:   LABEL,
    wsDeletingNames:   () => new Set(),
    wsFinishNamespace: async(name, title) => finished.push([name, title]),
    WS_TERMINAL_MAP:   'dev-terminal',
    WS_TERMINAL_FILES,
    console:           { log: (line) => said.push(line), error: (...a) => said.push(a.join(' ')) },
  };
  const names = Object.keys(deps);

  return {
    finished, said, repair: new Function(...names, `${ code }\nreturn repairTerminals;`)(...names.map((n) => deps[n])),
  };
}

test('repairTerminals writes a lacking map again through wsFinishNamespace, and says which file it lacked', async() => {
  const r = repairer([map('old', WS_TERMINAL_FILES.filter((f) => f !== 'dev-proof')), map('whole', WS_TERMINAL_FILES)]);

  await r.repair([ns('old'), ns('whole'), ns('none')]);
  assert.deepEqual(r.finished, [['old', ''], ['none', '']]);
  assert.deepEqual(r.said, [
    '[dev-api] dev-old had a dev-terminal without dev-proof: its terminal scripts and ServiceAccount are written again',
    '[dev-api] dev-none had no dev-terminal: its terminal scripts and ServiceAccount are written again',
  ]);
  await r.repair([ns('old'), ns('whole'), ns('none')]);
  assert.equal(r.finished.length, 2, 'not again on the next tick');
});

test('wsFinishNamespace patches a map that exists and lacks a file the agent seed has', () => {
  const finish = server.slice(server.indexOf('async function wsFinishNamespace('), server.indexOf('\n}\n', server.indexOf('async function wsFinishNamespace(')));

  assert.match(finish, /\} else if \(WS_TERMINAL_FILES\.some\(\(f\) => data\[f\] && held\.data\?\.\[f\] !== data\[f\]\)\) \{\n\s+await k8s\(url, \{ method: 'PATCH', body: JSON\.stringify\(\{ data \}\) \}\);/);
});
