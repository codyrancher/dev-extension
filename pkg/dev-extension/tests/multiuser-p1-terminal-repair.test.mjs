// Multi-user phase 1, from D's verification run: a running workspace whose `dev-terminal` map was written before a
// release added a file (`dev-proof`) gets it without a restart. dev-api's repair rewrites a map that lacks a file of
// WS_TERMINAL_FILES, not only a missing map; the kubelet then fills the pod's /seed. terminalsToRepair over lists, and
// server.mjs's repairTerminals from its source over a fake apiserver, as tests/refactor-step4.test.mjs runs it.
//
// And from 0.3.896 on the person's Rancher: dev-api starts before the page writes the release's seed into the agent
// pod's ConfigMap, so the first sweep reached dev-issue-18062 and dev-lte-3d-print while the seed had no dev-proof,
// wrote nothing new, said "written again" and held both for ten minutes. A repair now says what it waits for, and
// the seed's change ends the hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { terminalsToRepair, terminalRepairOutcome } from '../dev-api/workspace-setup.mjs';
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

/**
 * repairTerminals from server.mjs's source, over a fake LIST and a recorded wsFinishNamespace, which answers the files
 * the agent seed lacks as the real one does: none unless `seedLacks()` says otherwise.
 */
function repairer(items, seedLacks = () => []) {
  const finished = [];
  const said = [];
  const start = server.indexOf('const TERMINAL_REPAIR_GAP_MS');
  const code = server.slice(start, server.indexOf('\n});\n', start) + 5);
  const deps = {
    k8s:               async() => ({ items }),
    kubeList:          () => null,
    terminalsToRepair,
    terminalRepairOutcome,
    singleFlight,
    LABEL_WORKSPACE:   LABEL,
    wsDeletingNames:   () => new Set(),
    wsFinishNamespace: async(name, title) => {
      finished.push([name, title]);

      return seedLacks();
    },
    WS_TERMINAL_MAP:   'dev-terminal',
    WS_TERMINAL_FILES,
    console:           { log: (line) => said.push(line), error: (...a) => said.push(a.join(' ')) },
  };
  const names = Object.keys(deps);
  const built = new Function(...names, `${ code }\nreturn { repairTerminals, terminalRepairs };`)(...names.map((n) => deps[n]));

  return {
    finished, said, repair: built.repairTerminals, holds: built.terminalRepairs,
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

test('a sweep that reaches a map before the release\'s seed is in the agent pod says it waits, and the seed\'s change ends the hold', async() => {
  const before = WS_TERMINAL_FILES.filter((f) => f !== 'dev-proof');
  let seed = before;
  const r = repairer([map('issue-18062', before), map('lte-3d-print', before)], () => WS_TERMINAL_FILES.filter((f) => !seed.includes(f)));
  const namespaces = [ns('issue-18062'), ns('lte-3d-print')];

  await r.repair(namespaces);
  assert.deepEqual(r.said, [
    '[dev-api] dev-issue-18062\'s dev-terminal lacks dev-proof, which the agent pod\'s seed does not hold yet: it is written again when the seed changes',
    '[dev-api] dev-lte-3d-print\'s dev-terminal lacks dev-proof, which the agent pod\'s seed does not hold yet: it is written again when the seed changes',
  ], 'not "written again" while nothing new could be written');
  await r.repair(namespaces);
  assert.equal(r.finished.length, 2, 'held, so the next tick does not ask the same seed again');

  // The page writes the release's seed: the agentSeed watch clears every hold, and the next sweep writes it.
  seed = WS_TERMINAL_FILES;
  r.holds.clear();
  await r.repair(namespaces);
  assert.equal(r.finished.length, 4);
  assert.equal(r.said.at(-1), '[dev-api] dev-lte-3d-print had a dev-terminal without dev-proof: its terminal scripts and ServiceAccount are written again');
});

test('the outcome names only what the seed lacks too, and a namespace with no map waits for every file the seed lacks', () => {
  const opts = { map: 'dev-terminal', had: true, lacked: ['dev-proof', 'tmux.conf'] };

  assert.deepEqual(terminalRepairOutcome('dev-a', { ...opts, seedLacks: ['dev-proof'] }).waits, ['dev-proof']);
  assert.deepEqual(terminalRepairOutcome('dev-a', { ...opts, seedLacks: ['claude-session.sh'] }).waits, [], 'a file the map holds is not waited for');
  assert.equal(terminalRepairOutcome('dev-a', { ...opts, seedLacks: [] }).line, 'dev-a had a dev-terminal without dev-proof, tmux.conf: its terminal scripts and ServiceAccount are written again');
  assert.equal(terminalRepairOutcome('dev-b', { map: 'dev-terminal', had: false, lacked: WS_TERMINAL_FILES, seedLacks: WS_TERMINAL_FILES }).line,
    `dev-b's dev-terminal lacks ${ WS_TERMINAL_FILES.join(', ') }, which the agent pod's seed does not hold yet: it is written again when the seed changes`, 'an agent ConfigMap that could not be read writes nothing either');
});

/** wsFinishNamespace from server.mjs's source, over a fake apiserver holding the agent seed and one terminal map. */
async function finishing(seedFiles, heldFiles) {
  const writes = [];
  const start = server.indexOf('async function wsFinishNamespace(');
  const code = server.slice(start, server.indexOf('\n}\n', start) + 3);
  const files = (list) => Object.fromEntries(list.map((f) => [f, `# ${ f }`]));
  const deps = {
    k8s: async(url, init) => {
      if (init?.method) {
        if (url.includes('dev-terminal')) {
          writes.push([init.method, url, Object.keys(JSON.parse(init.body).data || {}).sort()]);
        }

        return {};
      }
      if (url === '/api/v1/namespaces/dev-a') {
        return { metadata: { name: 'dev-a' } };
      }
      if (url === '/api/v1/namespaces/dev-agents/configmaps/agent') {
        return { data: files(seedFiles) };
      }
      if (url === '/api/v1/namespaces/dev-a/configmaps/dev-terminal') {
        return { data: files(heldFiles) };
      }
      throw Object.assign(new Error(`no ${ url }`), { status: 404 });
    },
    create:            async() => ({}),
    WS_SA:             'dev-workspace',
    AGENT_NAMESPACE:   'dev-agents',
    AGENT_SEED_MAP:    server.match(/^const AGENT_SEED_MAP = '([a-z-]+)';$/m)[1],
    WS_TERMINAL_MAP:   'dev-terminal',
    WS_TERMINAL_FILES,
    TITLE_ANNOTATION:                 'dev.rancher.io/title',
    INSTANCES:                        '/apis/appsplus.io/v1alpha1/appinstances',
    treeVolumesNamespacePatch:        () => ({ metadata: {} }),
    projectMembersPlaceNew:           async() => {},
    treeVolumesEnsure:                async() => {},
  };
  const names = Object.keys(deps);
  const finish = new Function(...names, `${ code }\nreturn wsFinishNamespace;`)(...names.map((n) => deps[n]));

  return { lacks: await finish('a', '', () => {}), writes };
}

test('wsFinishNamespace answers the files the agent seed lacks, and writes dev-proof once the seed has it', async() => {
  const before = WS_TERMINAL_FILES.filter((f) => f !== 'dev-proof');
  const early = await finishing(before, before);

  assert.deepEqual(early.lacks, ['dev-proof']);
  assert.deepEqual(early.writes, [], 'the seed had nothing the map lacked');
  const late = await finishing(WS_TERMINAL_FILES, before);

  assert.deepEqual(late.lacks, []);
  assert.deepEqual(late.writes, [['PATCH', '/api/v1/namespaces/dev-a/configmaps/dev-terminal', [...WS_TERMINAL_FILES].sort()]]);
});

test('dev-api watches the agent pod\'s seed, and its change ends every hold and sweeps again', () => {
  const at = server.indexOf("  kube.add('agentSeed', {");

  assert.ok(at > server.indexOf('function watchKubernetes() {'), 'in watchKubernetes');
  assert.equal(server.slice(at, server.indexOf('\n  });\n', at) + 7), `  kube.add('agentSeed', {
    path:     \`/api/v1/namespaces/\${ AGENT_NAMESPACE }/configmaps\`,
    query:    named(AGENT_SEED_MAP),
    onChange: () => {
      terminalRepairs.clear();
      terminalsSoon();
    },
  });
`);
});
