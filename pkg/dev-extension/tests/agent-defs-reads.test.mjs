// The automations read from the cluster (agent-defs.ts): a read that failed is said to have failed. As "none" it drew
// "No automations yet.", and Edit opened an empty form that was saved over the one that was there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(PKG, 'agent-defs.ts'), 'utf8');
const cut = (name) => new RegExp(`^export async function ${ name }\\([\\s\\S]*?^\\}\\n`, 'm').exec(source)[0].replace('export ', '');
const NAMES = ['listAgents', 'getAgent', 'listRuns'];

/** The three reads, over a cluster and a dev-api that answer `answer()`. */
function reads(answer) {
  const js = stripTypeScriptTypes(NAMES.map(cut).join('\n'));
  const given = {
    BASE:       '', KIND_LABEL: 'kind', devFetch: async() => answer(), devApi: async() => answer(), defsPlace: async() => ({ namespace: 'someone', name: (n) => `automation-${ n }` }), parseDef: (cm) => ({ name: cm.metadata.name }),
  };

  return new Function(...Object.keys(given), `${ js }\nreturn { ${ NAMES.join(', ') } };`)(...Object.values(given));
}

const refused = (status) => () => {
  throw Object.assign(new Error(`answered ${ status }`), { status });
};

test('a read Rancher did not answer throws, from all three', async() => {
  const { listAgents, getAgent, listRuns } = reads(refused(503));

  await assert.rejects(listAgents(), /answered 503/);
  await assert.rejects(getAgent('nightly'), /answered 503/);
  await assert.rejects(listRuns('nightly'), /answered 503/);
});

test('one that is not there is null, and a cluster with none has an empty list', async() => {
  assert.equal(await reads(refused(404)).getAgent('nightly'), null);
  const none = reads(() => ({ data: [], runs: [] }));

  assert.deepEqual(await none.listAgents(), []);
  assert.deepEqual(await none.listRuns('nightly'), []);
  assert.deepEqual(await reads(() => ({ data: [{ metadata: { name: 'nightly', labels: { kind: 'agent' } } }] })).listAgents(), [{ name: 'nightly' }]);
});
