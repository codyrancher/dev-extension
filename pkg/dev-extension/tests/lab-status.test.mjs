// The lab before an agent tries it (2026-11-20): agents went at the lab without knowing whether it answered,
// pointed at a Confluence page by hand. GET /lab reads that page's table (never its credentials), the VPN, and
// knocks on each instance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { labInstancesFrom, labTarget, labPageId } from '../dev-api/lab-status.mjs';
import { devSettingsUse, devSettingsFrom } from '../dev-settings.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The page's shape, as dev-api's Confluence read gives it as text; the secrets here are made up.
const PAGE = [
  'The table below contains the links to shared instances to test Harvester.',
  'Product | Location | Version | URL | Node Name | Credentials | SSH password  |',
  'Harvester | lab',
  ' | master-head (f050bfe1)',
  'Official Harvester master build of 2026-11-19 (Kube-OVN v1.17.0), upgraded from v1.10.0-rc1.',
  ' | https://10.0.0.5',
  ' | hp-159',
  ' | admin / not-a-password | NOTASECRET |',
  'Harvester | lab | v1.9.0-rc4 | https://10.0.0.6',
  ' | hp-151',
  ' | admin / not-a-password | ALSONOTASECRET',
  ' |',
  'Rancher  | lab | 2.15.1 | https://10.0.0.7/ |',
  ' | admin /not-a-password',
  ' |',
  '### Manage Harvester machine in LAB',
  '- kubectl get clusters.metal -n tink-system',
].join('\n');

test('the instances, without a credential among them', () => {
  const found = labInstancesFrom(PAGE);

  assert.deepEqual(found, [
    {
      product: 'Harvester', location: 'lab', version: 'master-head (f050bfe1)', url: 'https://10.0.0.5', node: 'hp-159',
    },
    {
      product: 'Harvester', location: 'lab', version: 'v1.9.0-rc4', url: 'https://10.0.0.6', node: 'hp-151',
    },
    {
      product: 'Rancher', location: 'lab', version: '2.15.1', url: 'https://10.0.0.7', node: '',
    },
  ]);
  assert.ok(!/not-a-password|SECRET/.test(JSON.stringify(found)), 'no credentials leave');
  assert.deepEqual(labInstancesFrom(''), []);
});

test('where to knock, and the route that does', () => {
  assert.deepEqual(labTarget('https://10.0.0.5'), { host: '10.0.0.5', port: 443 });
  assert.deepEqual(labTarget('http://x.example:8080/y'), { host: 'x.example', port: 8080 });
  assert.equal(labTarget('not a url'), null);
  // The page is the cluster's `labPage` setting: none in code.
  devSettingsUse(devSettingsFrom({ labPage: '1000003' }));
  assert.equal(labPageId(), '1000003');
  devSettingsUse(devSettingsFrom({}));
  assert.equal(labPageId(), '');
  const server = fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8');

  assert.match(server, /\['GET', \/\^\\\/lab\$\/, async\(m, url, body, req\) => labStatus\(url\.searchParams, await personOf\(req\)\), 'p'\],/);
  assert.match(server, /socket\.setTimeout\(ms, \(\) => done\(false\)\);/);
});

// Cached master builds, served alongside a PR's (2026-11-20): rancher-master kept builds by commit but served one
// to everybody. A browser picks a kept build by cookie (/.pick?sha=), so an agent's own context can look at master
// as it was while the PR's build is on its dev server, and nobody else's view moves.
test('rancher-master serves a kept build to the browser that picked it, and the served one to everybody else', () => {
  const app = fs.readFileSync(path.join(PKG, 'apps-rancher.ts'), 'utf8');

  assert.match(app, /map \$cookie_rm_build \$rm_sha \{ "~\^\(\?<s>\[0-9a-f\]\{7,12\}\)\$" \$s; default "none"; \}/, 'only a commit, never a path');
  assert.match(app, /location \/dashboard\/ \{ set \$pick \/builds\/\.serve; if \(-d \/builds\/\.by\/\$rm_sha\) \{ set \$pick \/builds\/\.by\/\$rm_sha; \} root \$pick;/);
  assert.match(app, /location = \/\.pick \{[^\n]*add_header Set-Cookie "rm_build=\$rm_pick; Path=\/; SameSite=Lax"; return 302 \/dashboard\/; \}/);
  assert.match(app, /absolute_redirect off;/, 'the redirect as a path, not this pod\'s port over http');
  assert.match(app, /for d in \$\(ls \$B\); do \[ -e \$B\/\.by\/\$d\/dashboard \] \|\| \{ mkdir -p \$B\/\.by\/\$d && ln -sfn \$B\/\$d \$B\/\.by\/\$d\/dashboard; \}; done/);
  assert.match(fs.readFileSync(path.join(PKG, 'dev-api/server.mjs'), 'utf8'), /pick: {6}where\.host \? `https:\/\/\$\{ where\.host \}\/\.pick\?sha=` : '',/);
});
