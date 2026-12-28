// A bad release is taken back by the checks, and they start once its page says its installers finished. So the page has
// to say it whatever they did: installers that threw said nothing, and the release stayed, holding up the next one too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const body = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)) + to.length);

/** One page's two installers (product.ts's services, main.ts's agent) over install-state.ts's own promises. */
function page({ services = async() => {}, source = async() => {}, agent = async() => {} }) {
  const steps = ['cluster', 'devApi', 'agent'].map((id) => ({ id, label: id, status: 'pending', detail: '' }));
  const state = read('install-state.ts');
  const run = new Function('installState', 'setInstallStep', 'installDevResources', 'ensureAgentSource', 'ensureAgent', [
    'const store = {}, AGENT_AFTER_SERVICES_MS = 0, setupRunning = () => false, verifyInstallNow = () => {}, whenInstallAllowed = (fn) => { fn(); };',
    stripTypeScriptTypes(state.slice(state.indexOf('let clusterCheckedResolve'), state.indexOf('/** Whether a setup is running on this cluster'))).replace(/^export /gm, ''),
    'const page = { resolveClusterChecked, whenInstallersRan, installersLeft };',
    'installDevResources = installDevResources.bind(null, page);',
    stripTypeScriptTypes(body(read('main.ts'), 'whenInstallAllowed(async() => {', '\n  });')),
    stripTypeScriptTypes(body(read('product.ts'), 'whenInstallAllowed(() => {', '\n  });')),
    'return page;',
  ].join('\n'));

  return run({ steps }, (id, status, detail = '') => Object.assign(steps.find((s) => s.id === id), { status, detail }), services, source, agent);
}

const ended = ({ whenInstallersRan }) => Promise.race([whenInstallersRan().then(() => true), new Promise((resolve) => setTimeout(resolve, 500, false))]);
const passed = async({ resolveClusterChecked }) => resolveClusterChecked(true);

test('installers that throw have finished, and the record says which failed', async() => {
  const early = page({ services: async() => {
    throw new Error('the code for this step did not load');
  } });

  assert.equal(await ended(early), true, 'thrown before the Cluster check had an answer');
  assert.equal(early.installersLeft(true), 'cluster failed: the code for this step did not load');

  const seed = page({ services: passed, source: () => {
    throw new Error('its template does not read');
  } });

  assert.equal(await ended(seed), true, 'thrown before there was a promise to catch it on');
  assert.equal(seed.installersLeft(true), 'agent failed: its template does not read');

  const refused = page({ services: passed, agent: async() => {
    throw new Error('HTTP 500');
  } });

  assert.equal(await ended(refused), true);
  assert.equal(refused.installersLeft(true), 'agent failed: HTTP 500');
});

test('installers that did their work leave nothing to say; one that hangs is named by whoever stops waiting', async() => {
  const well = page({ services: passed });

  assert.equal(await ended(well), true);
  assert.equal(well.installersLeft(true), '');

  const hung = page({ services: passed, agent: () => new Promise(() => {}) });

  assert.equal(await ended(hung), false);
  assert.match(hung.installersLeft(false), /agent did not finish$/);
});
