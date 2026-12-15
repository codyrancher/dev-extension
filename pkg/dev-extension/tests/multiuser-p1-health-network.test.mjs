// Multi-user phase 1, P1.10 on /system/health: a NetworkPolicy look that kept nothing (`network.failed`) is a warning
// and counts in `attention`, naming the tools. The failure read is the one network-policies.mjs's own self-check
// throws for a tool policy that would shut its owner's tools out, cut as the loop keeps it, and a policy the
// apiserver refused. A mutation of system-health.mjs shows the tests fail when a failed look asks for nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { systemHealthNetwork, systemHealthOf } from '../dev-api/system-health.mjs';
import { networkPoliciesWanted, networkPoliciesTool } from '../dev-api/network-policies.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.join(here, '..', 'dev-api', 'system-health.mjs');
const AT = '2026-12-09T22:20:48.000Z';

const world = {
  workspaces: [
    { name: 'mu-a-ws1', namespace: 'dev-mu-a-ws1', owner: 'u-a' },
    { name: 'mu-c-ws', namespace: 'dev-mu-c-ws', owner: 'u-c' },
  ],
  tools: [
    { namespace: 'dev-mu-a-ws1-dev-server', workspace: 'mu-a-ws1' },
    { namespace: 'dev-mu-a-ws1-e2e', workspace: 'mu-a-ws1' },
    { namespace: 'dev-mu-c-ws-rancher', workspace: 'mu-c-ws' },
  ],
  browserOwner:     'u-a',
  apiserverSources: ['10.42.0.1'],
};

/** The self-check's refusal, from a tool policy built without the owner's tools, as the loop keeps it (200 characters). */
function refused() {
  try {
    networkPoliciesWanted({ ...world, tool: ({ toolNamespaces, ...rest }) => networkPoliciesTool(rest) });
  } catch (e) {
    return String(e?.message || e).slice(0, 200);
  }
  assert.fail('the self-check let a tool policy through that shuts out its owner\'s tools');
}

test('a look the self-check refused warns and asks for attention, naming the tools', () => {
  const failed = refused();

  assert.match(failed, /^no policy was written, because 2 tool policies would cut off its owner /);
  const network = systemHealthNetwork({ at: AT, failed, held: 3 });

  assert.deepEqual(network.tools, ['dev-mu-a-ws1-dev-server', 'dev-mu-a-ws1-e2e']);
  assert.equal(network.failed, failed);
  assert.match(network.warn, /^The NetworkPolicies of dev-mu-a-ws1-dev-server, dev-mu-a-ws1-e2e were not kept: no policy was written, because /);
  assert.match(network.warn, /What is on the cluster stays as it was\.$/);
  assert.equal(systemHealthOf({ network: { at: AT, failed } }).attention, 1);
});

test('a policy the apiserver refused is named the same way; any other failure still warns; none is clear', () => {
  const partly = systemHealthNetwork({ at: AT, failed: '1 could not be written: dev-lte-a-dev-server/dev-tool: namespace dev-lte-a-dev-server is being terminated' });

  assert.deepEqual(partly.tools, ['dev-lte-a-dev-server']);
  assert.match(partly.warn, /^The NetworkPolicies of dev-lte-a-dev-server were not kept: 1 could not be written/);
  const blind = systemHealthNetwork({ at: AT, failed: 'the tools could not be read: 503' });

  assert.deepEqual(blind.tools, []);
  assert.match(blind.warn, /^The NetworkPolicies were not kept: the tools could not be read: 503\./);
  const clear = systemHealthNetwork({ at: AT, held: 4 });

  assert.equal(clear.warn, undefined);
  assert.equal('failed' in clear, false);
  assert.equal(systemHealthOf({ network: { at: AT, held: 4 } }).attention, 0);
  // Put back and failed in one look: both said, one attention.
  const both = systemHealthOf({
    network: {
      at: AT, failed: refused(), rolledBack: [{ policy: 'dev-mu-a-ws1-dev-server/dev-tool', why: 'it cut its target off', at: AT }],
    },
  });

  assert.match(both.network.warn, /were not kept: .* A NetworkPolicy was put back because it cut off what it guards/);
  assert.equal(both.attention, 1);
});

test('mutation: a failed look that asks for nothing is caught', async() => {
  const source = fs.readFileSync(MODULE, 'utf8');
  const from = '    ...(failed ? [`The NetworkPolicies';

  assert.equal(source.split(from).length, 2);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-health-network-mutant-')), 'system-health.mjs');

  fs.writeFileSync(file, source.replace(from, '    ...(false ? [`The NetworkPolicies').replace("'../service-readiness.mjs'", `'${ pathToFileURL(path.join(here, '..', 'service-readiness.mjs')).href }'`).replace("'../claude-connection.mjs'", `'${ pathToFileURL(path.join(here, '..', 'claude-connection.mjs')).href }'`).replace("'./shared-browser.mjs'", `'${ pathToFileURL(path.join(here, '..', 'dev-api', 'shared-browser.mjs')).href }'`));
  const mutant = await import(pathToFileURL(file).href);

  assert.equal(mutant.systemHealthNetwork({ at: AT, failed: refused() }).warn, undefined);
  assert.equal(mutant.systemHealthOf({ network: { at: AT, failed: refused() } }).attention, 0, 'what the first test refuses');
});
