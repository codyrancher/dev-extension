// N=25 (phase2-checks.md): the visit that installed R1 over R2 wrote the three services' sources by 20:12:26 and was
// closed at 20:12:28, before the agent's installer, which waited behind the whole services installer, and nothing but a
// page writes the agent's seed: R1's dev-api ran over R2's seed until a second visit (20:13:45). The seed is now written
// first, before the services' sources, and only the agent's Deployment and Service wait for them (main.ts, agent.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  OURS, K, agentSteps, cluster, stampedBy, variantFile,
} from './livedev-installers.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const body = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

const [major, minor, patch] = OURS.split('.').map(Number);
const EARLIER = `${ major }.${ minor }.${ patch - 1 }`;
const LATER = `${ major }.${ minor }.${ patch + 1 }`;
const SOURCE = `${ K }/v1/configmaps/dev-agents/dev-agent`;
const installers = variantFile('mu-p2-n25-agent-seed', { api: `${ read('api.ts') }\n${ read('api-bootstrap.ts') }`, ensure: read('ensure.ts'), apps: read('apps.ts') });
let runs = 0;

/**
 * One page's agent installers over a cluster `world` with `pin`, as main.ts runs them on an update: the seed alone
 * (ensureAgentSource: the source step, under the agent's whole name), then, after the services, everything (ensureAgent).
 */
async function agentPasses(world, pin) {
  const T = {
    reads: [], writes: [], timers: [], said: [], probe: null,
  };
  const fake = cluster(world, pin);

  T.fetch = (p, init) => fake.fetch(T, p, init);
  globalThis.__p5a = T;
  await import(`${ pathToFileURL(installers).href }?run=mu-p2-n25-agent-seed-${ ++runs }`);
  const steps = agentSteps(OURS, 'fp-ours');

  await T.fns.ensureCurrent(steps.filter((step) => step.id === 'agent-source'), steps.map((step) => step.label).join(', '));
  const early = T.writes.map((w) => w.split(' ').slice(0, 2).join(' '));

  await T.fns.ensureCurrent(steps);

  return {
    early, all: T.writes.map((w) => w.split(' ').slice(0, 2).join(' ')), skipped: T.fns.pinnedInstalls(), label: steps.map((step) => step.label).join(', '),
  };
}

test('N=25: an update writes the agent\'s seed before the services\' sources; its Deployment still waits for them', () => {
  const main = read('main.ts');
  const agent = body(main, 'whenInstallAllowed(async() => {', 'ensureAgent().then(');
  const at = (text) => agent.indexOf(text);

  assert.match(main, /import \{ ensureAgent, ensureAgentSource \} from '\.\/agent';/);
  assert.ok(at('await whenClusterChecked()') > 0, 'after the cluster check, which makes the namespace');
  assert.ok(at('await ensureAgentSource().catch(() => undefined);') > at('await whenClusterChecked()'), 'the seed once the check passed');
  assert.ok(at('await whenServicesInstalled(AGENT_AFTER_SERVICES_MS);') > at('await ensureAgentSource()'), 'before the wait for the services');
  // The services installer (api.ts) runs beside this from the same check: the seed's three requests land before the
  // dozens ahead of dev-api's source, so a tab that lived to write dev-api's had written the seed (N=25 wrote all three).
  assert.ok(read('api-bootstrap.ts').indexOf('resolveClusterChecked(true);') < read('api-bootstrap.ts').indexOf('await ensureWorkspaceApi().then('));

  const source = body(read('agent.ts'), 'export function ensureAgentSource(', '\n}\n');

  assert.match(source, /if \(CHANNEL === 'live'\) \{\s+return Promise\.resolve\(\);\s+\}/, 'a live build writes no agent object');
  assert.match(source, /const all = \[\.\.\.sharedSteps\(\), \.\.\.agentSteps\(\)\];/);
  assert.match(source, /return ensureCurrent\(all\.filter\(\(step\) => step\.id === 'agent-source'\), all\.map\(\(step\) => step\.label\)\.join\(', '\)\);/, 'the seed alone, under the agent\'s whole name');
  assert.match(read('agent.ts'), /ensureAgentInFlight \|\|= ensureAgentRequests\(\)\.catch\(\(\) => undefined\)\n\s+\.then\(\(\) => ensureCurrent\(\[\.\.\.sharedSteps\(\), \.\.\.agentSteps\(\)\]\)\)/, 'the same list ensureAgent names');
  const step = body(read('agent.ts'), 'id:          \'agent-source\',', '\n    },');

  assert.match(step, /type: {8}'configmaps',[^]*body: {8}agentConfigMapBody,/, 'the step is the seed\'s ConfigMap');
  // Writing it rolls nothing: the pod template carries the boot's fingerprint, never the seed's.
  const spec = body(read('agent.ts'), 'function deploymentSpec(', '\n}\n');

  assert.match(spec, /template: \{\s+metadata: \{\s+labels: +\{ app: AGENT_OBJECT \},\s+annotations: \{ \[VERSION_ANNOTATION\]: agentBootVersion\(\) \},\s+\},/);
  assert.doesNotMatch(spec, /agentSourceVersion/);
  assert.match(read('ensure.ts'), /export async function ensureCurrent\(steps: InstallStep\[\], what = steps\.map\(\(step\) => step\.label\)\.join\(', '\)\): Promise<void> \{[^]*?if \(await installPinned\(what\)\) \{/);
  // Mutation: the seed's line moved after the wait for the services, as before N=25, and the order assertions fail.
});

test('N=25: the seed is the first agent write whichever way the release moves, and an older tab still leaves a later one', async() => {
  // Forward (R1 over R2, or R2 over R1 as test-site.sh numbers them): the seed alone first, then the rest after the services.
  const forward = await agentPasses(stampedBy(EARLIER));

  assert.deepEqual(forward.early, [`PUT ${ SOURCE }`]);
  assert.deepEqual(forward.all, [`PUT ${ SOURCE }`, `PUT ${ K }/v1/apps.deployments/dev-agents/dev-agent`, `PUT ${ K }/v1/services/dev-agents/agents-api`], 'the seed is not written twice');
  // Back to an earlier number through Workbench's rollback: the pin names this release, which writes over the later stamp.
  const back = await agentPasses(stampedBy(LATER), OURS);

  assert.deepEqual(back.early, [`PUT ${ SOURCE }`]);
  // An older tab with no pin leaves the later release's seed and Deployment alone, as before (ensure.ts, replaceIfStale).
  const older = await agentPasses(stampedBy(LATER));

  assert.deepEqual(older.early, []);
  assert.ok(!older.all.some((w) => /dev-agent$/.test(w)), older.all.join(', '));
  // Pinned to another release: nothing written, and the agent held back under one name, though asked twice.
  for (const pin of [EARLIER, LATER]) {
    const held = await agentPasses(stampedBy(EARLIER), pin);

    assert.deepEqual(held.all, []);
    assert.deepEqual(held.skipped, [held.label], `pinned to ${ pin }`);
  }
  // Mutation: ensureCurrent asks the pin by its steps' own labels, ignoring `what`, and the pinned list has two names.
});
