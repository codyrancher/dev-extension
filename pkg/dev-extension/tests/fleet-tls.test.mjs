/**
 * Setup's Fleet check (fleet-tls.mjs, install-checks.mjs's `fleet` line): a Rancher whose certificate is from a public
 * authority, with agent-tls-mode Strict and cacerts empty, leaves Fleet's agents nothing to trust it with, so setup
 * would finish and no workspace would start. Found on a fresh Rancher v2.15.3 while verifying issue #138.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  fleetTlsBlocked, fleetTlsSetting, FLEET_TLS_FIX, FLEET_TLS_SETTING, FLEET_TLS_SYSTEM_STORE, FLEET_TLS_SETTING_PAGE,
} from '../fleet-tls.mjs';
import { installChecksFrom, installCheckFleet, installCheckPreview, INSTALL_CHECK_PREVIEWS } from '../install-checks.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const strict = { id: 'agent-tls-mode', value: '', default: 'strict' };
const store = { id: 'agent-tls-mode', value: 'system-store', default: 'strict' };
const empty = { id: 'cacerts', value: '', default: '' };
const ca = { id: 'cacerts', value: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----', default: '' };

test('blocked only by Strict with cacerts empty; anything unread or missing is not called blocked', () => {
  assert.equal(fleetTlsSetting(strict), 'strict', 'the default when nothing was set');
  assert.equal(fleetTlsBlocked(strict, empty), true, 'a public certificate on a new Rancher');
  assert.equal(fleetTlsBlocked(strict, ca), false, 'Rancher\'s own certificate: its CA is in cacerts');
  assert.equal(fleetTlsBlocked(store, empty), false, 'System Store trusts the public roots');
  assert.equal(fleetTlsBlocked(null, empty), false, 'a Rancher from before agent-tls-mode existed');
  assert.equal(fleetTlsBlocked(strict, { error: 'forbidden' }), false, 'cacerts unread: not known to be empty');
  assert.equal(fleetTlsBlocked(strict, null), false);
});

test('the setup line: ok, or a blocking error that says which settings and what to change', () => {
  assert.deepEqual(installCheckFleet({ blocked: false, mode: 'system-store' }), {
    id: 'fleet', state: 'ok', text: 'Fleet can trust this Rancher\'s certificate.', fix: '', quote: '', blocks: false,
  });
  const bad = installCheckFleet({ blocked: true, mode: 'strict', fix: FLEET_TLS_FIX });

  assert.equal(bad.state, 'error');
  assert.equal(bad.blocks, true, 'setup would finish and no workspace would ever start');
  assert.equal(bad.text, 'Fleet can\'t trust this Rancher\'s certificate, so no workspace would start.');
  assert.equal(bad.quote, 'agent-tls-mode is strict and cacerts is empty');
  assert.match(bad.fix, /Press Set it for me to set agent-tls-mode to System Store, or set it yourself in Rancher's Global Settings and press Check again\.$/);
});

// The fresh-install test, C4: the card offers the change itself and a link straight to the setting, then checks again.
test('Set it for me: the setup card changes agent-tls-mode as the administrator and checks again; the setting\'s page is one press away', () => {
  const reader = fs.readFileSync(path.join(HERE, '..', 'install-checks.ts'), 'utf8');
  const card = fs.readFileSync(path.join(HERE, '..', 'components', 'setup', 'ClusterSetup.vue'), 'utf8');
  const sites = fs.readFileSync(path.join(HERE, 'page-write-sites.mjs'), 'utf8');

  assert.equal(FLEET_TLS_SETTING, 'agent-tls-mode');
  assert.equal(FLEET_TLS_SYSTEM_STORE, 'system-store');
  assert.equal(FLEET_TLS_SETTING_PAGE, '/dashboard/c/_/settings/management.cattle.io.setting/agent-tls-mode?mode=edit');
  assert.match(reader, /export async function setAgentTlsModeSystemStore\(\)[\s\S]*?method: 'PUT'[\s\S]*?value: FLEET_TLS_SYSTEM_STORE/);
  assert.match(card, /await setAgentTlsModeSystemStore\(\);\n\s+this\.check\(\);/, 'then every check again');
  assert.match(card, /\{ id: 'fix-fleet', label: 'Set it for me' \}/);
  assert.match(card, /\{ id: 'open-fleet-setting', label: 'Open the agent-tls-mode setting' \}/);
  assert.match(sites, /'install-checks\.ts:setAgentTlsModeSystemStore':\s+\['admin-choice'\]/);
});

test('the line runs with the others, says an unread setting as such, and has a preview', () => {
  const ids = (lines) => lines.map((l) => `${ l.id }:${ l.state }`);

  assert.ok(ids(installChecksFrom({})).includes('fleet:running'));
  assert.ok(ids(installChecksFrom({ fleet: { error: 'No answer in 10 seconds.' } })).includes('fleet:error'));
  assert.ok(INSTALL_CHECK_PREVIEWS.includes('fleet'));
  const { reads } = installCheckPreview('fleet');
  const line = installChecksFrom(reads).find((l) => l.id === 'fleet');

  assert.equal(line.state, 'error');
  assert.equal(installChecksFrom(installCheckPreview('local').reads).find((l) => l.id === 'fleet').state, 'ok', 'a healthy preview passes it');
});

test('the page reads both settings with the other checks; dev-api\'s timeout names the cause', () => {
  const reader = fs.readFileSync(path.join(HERE, '..', 'install-checks.ts'), 'utf8');
  const server = fs.readFileSync(path.join(HERE, '..', 'dev-api', 'server.mjs'), 'utf8');

  assert.match(reader, /read\('\/v1\/management\.cattle\.io\.settings\/agent-tls-mode'\),\n\s+read\('\/v1\/management\.cattle\.io\.settings\/cacerts'\),/);
  assert.match(reader, /blocked: fleetTlsBlocked\(tlsMode, cacerts\)/);
  assert.match(server, /Fleet has not applied the workspace's Bundle\. When Fleet's agent cannot trust this Rancher's certificate/);
});
