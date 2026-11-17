// An older tab leaves a newer agent seed and Deployment alone (2026-11-15): replaceIfStale compared
// fingerprints only, so a tab left open across a release put the older seed back on its next load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('replaceIfStale leaves an object a later release wrote, by its release label', () => {
  const ensure = read('ensure.ts');
  const body = ensure.slice(ensure.indexOf('async function replaceIfStale'), ensure.indexOf('\n}\n', ensure.indexOf('async function replaceIfStale')));

  assert.match(body, /const ours = \(step\.body\(\)\.metadata as any\)\?\.labels\?\.\[VERSION_LABEL\];/);
  // Unless the release pin names this release (live dev's Phase 5c, api.ts pinnedHere): then it is put back.
  assert.match(body, /if \(ours && theirs && laterThan\(theirs, ours\)(?: && !pinnedHere\(\))?\) \{\s+return;/);
  assert.ok(body.indexOf('laterThan(theirs, ours)') < body.indexOf("method: 'PUT'"), 'checked before the PUT');
});

test('the agent seed and Deployment carry the release, and the pod template does not', () => {
  const agent = read('agent.ts');
  const cm = agent.slice(agent.indexOf('export function agentConfigMapBody'), agent.indexOf('\n}\n', agent.indexOf('export function agentConfigMapBody')));
  const dep = agent.slice(agent.indexOf('function deploymentSpec'), agent.indexOf('\n}\n', agent.indexOf('function deploymentSpec')));

  assert.match(cm, /labels: +\{ app: AGENT_OBJECT, \[VERSION_LABEL\]: OUR_VERSION \}/);
  assert.match(dep, /labels: +\{ app: AGENT_OBJECT, \[VERSION_LABEL\]: OUR_VERSION \}/);
  const template = dep.slice(dep.indexOf('template:'));

  assert.doesNotMatch(template, /VERSION_LABEL|OUR_VERSION/, 'a release label on the pod template would roll the agent pod on every release');
});
