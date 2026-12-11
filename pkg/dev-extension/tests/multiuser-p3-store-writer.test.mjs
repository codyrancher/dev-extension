// Multi-user phase 3, P3.5 wave 1 (designs/multi-user/phase3-plan.md): ui-aggregator-api writes no person's secret
// store. Since phase 2 the page writes one through dev-api's PATCH /me/secrets, which finds the store from the proven
// caller, and R2 reads no store in dev-system. So the process that may act as anyone loses the write, its discovery
// entry, its name and its RBAC, and no page code asks for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { uiAggKubeTarget } from '../ui-aggregator-api/kube-writes.mjs';
import { uiAggResourceList, uiAggAnswer } from '../ui-aggregator-api/documents.mjs';
import * as names from '../ui-aggregator-api/names.mjs';
import { uiAggregatorObjects } from '../ui-aggregator-install.mjs';
import { pageFiles } from './page-write-sites.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const BASE = `/apis/${ names.UI_AGG_GROUP }/${ names.UI_AGG_VERSION }`;
const STORE = `${ BASE }/namespaces/dev-system/secretstores/local---u-abc12`;
const me = {
  user: { username: 'u-abc12', groups: ['system:authenticated'], extra: { principalid: ['local://u-abc12'] } }, frontProxy: 'system:auth-proxy',
};
/** A file's code, without its comments, which may still say what was here. */
const code = (text) => text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');

test('the aggregator makes no secretstores write: not a path it takes, not in discovery, not a name; asked anyway, the path is not served', () => {
  assert.equal(uiAggKubeTarget(STORE), null);
  assert.equal(uiAggKubeTarget(`${ BASE }/namespaces/dev-system/secretstores`), null);
  const list = uiAggResourceList();

  assert.deepEqual(list.resources.filter((r) => /secretstore/i.test(`${ r.name } ${ r.singularName } ${ r.kind }`)), []);
  assert.ok(!('UI_AGG_SECRET_STORES' in names));
  assert.ok(!Object.values(names).includes('secretstores'));
  // What the aggregator answers a path no write takes: the documents' 404, made before anyone is acted as.
  const answer = uiAggAnswer({
    method: 'PATCH', path: STORE, query: new URLSearchParams(), identity: me,
  });

  assert.equal(answer.status, 404);
  assert.match(answer.body.message, /is not served by/);
});

test('the shipped process neither writes nor names a person\'s store', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

  assert.doesNotMatch(shipped, /secretstores|SecretStore|uiAggSecretStore|dev-secrets-|uiAggOwnerName/);
  // The page names its store with the owner rule still (api.ts), so that module stays, out of the process.
  assert.match(read('api.ts'), /import \{ uiAggOwnerName \} from '\.\/ui-aggregator-api\/owner-name\.mjs';/);
  assert.doesNotMatch(code(read('ui-aggregator-api/kube-writes.mjs')), /owner-name|dev-secrets-/);
});

test('the role that grants the aggregator\'s writes grants no secretstores', () => {
  const objects = uiAggregatorObjects({ namespace: 'dev-system' });
  const granted = objects.kubeWritersRole.rules.flatMap((rule) => rule.resources);

  assert.deepEqual(granted.sort(), ['agentcredentials', 'cloudcredentials/propagate', 'installations', 'installationvalues', 'ranchercredentials']);
  assert.doesNotMatch(JSON.stringify(objects), /secretstores/);
});

test('no page code writes or names secretstores; saveSecrets has dev-api\'s route and, on a dev-api without it, Steve', () => {
  const files = pageFiles();

  assert.ok(files.includes('api.ts') && files.includes('ui-aggregator-install.mjs') && files.length > 50);
  for (const file of [...files, 'page-calls.ts']) {
    assert.doesNotMatch(code(read(file)), /\bsecretstores\b|SECRET_STORES|\bSecretStore\b/, file);
  }
  const api = read('api.ts');
  const head = 'export async function saveSecrets(';
  const save = api.slice(api.indexOf(head), api.indexOf('\n}\n', api.indexOf(head)));

  assert.doesNotMatch(save, /uiAggKubeWriteOr|uiAggKubePath|viaAggregator/);
  assert.match(save, /await devFetch\(`\$\{ DEV_API \}\/me\/secrets`, \{\n\s+method: 'PATCH'/);
  assert.match(save, /if \(e\?\.status !== 404 && e\?\.status !== 405\) \{\n\s+forgetSecretStore\(\);\n\s+throw e;\n\s+\}\n\s+\}\n {2}await saveSecretsViaSteve\(changes\);\n/);
});
