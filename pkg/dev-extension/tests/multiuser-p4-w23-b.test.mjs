import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CONNECTIONS,
  CONNECTION_AGENT_ONLY,
  CONNECTION_ADMIN_ONLY,
  CONNECTION_ADOPTED_ONLY,
  connectionGroups,
  connectionSharedRow,
  connectionRemoveText,
  connectionInboxItem,
} from '../connections.mjs';
import { browserSessionLine } from '../browser-session.mjs';
import {
  inboxItems,
  INBOX_ADMIN_ONLY,
  INBOX_AGENT_ONLY,
  INBOX_ADOPTED_ONLY,
} from '../inbox-items.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');

// ── P4.8: Announcements audience, per-person playedTours, Filesystem admin gate ──────────────────────

test('P4.8 inbox-items honors audience: admins on announcements and gates VPN/live-differs to admins', () => {
  const announcements = [
    { id: 'everyone-note', title: 'Hello everyone', body: 'Body', since: '0.3.917', audience: 'everyone', action: { label: 'Open', route: 'home' } },
    { id: 'admins-note', title: 'Admins only note', body: 'Admin body', since: '0.3.917', audience: 'admins', action: { label: 'Open', route: 'settings' } },
  ];

  const forNonAdmin = inboxItems({ install: { admin: false }, announcements, agentOwn: true, adopted: false });
  const forNonAdminFlag = inboxItems({ isAdmin: false, announcements, agentOwn: true, adopted: false });
  const forAdmin = inboxItems({ install: { admin: true }, announcements, agentOwn: true, adopted: false });

  assert.ok(forNonAdmin.some((i) => i.id === 'announcement-everyone-note'));
  assert.ok(!forNonAdmin.some((i) => i.id === 'announcement-admins-note'), 'audience: admins hidden for non-admin');
  assert.ok(!forNonAdminFlag.some((i) => i.id === 'announcement-admins-note'), 'audience: admins hidden when isAdmin is false');
  assert.ok(forAdmin.some((i) => i.id === 'announcement-everyone-note'));
  assert.ok(forAdmin.some((i) => i.id === 'announcement-admins-note'), 'audience: admins shown for admin');

  // Phase 4: browser signin is per person with an agent; VPN and live-differs are admin-only.
  assert.deepEqual(INBOX_AGENT_ONLY, ['cli', 'github-signin', 'ask-github-signin']);
  assert.deepEqual(INBOX_ADOPTED_ONLY, []);
  assert.ok(INBOX_ADMIN_ONLY.test('vpn'));
  assert.ok(INBOX_ADMIN_ONLY.test('ask-vpn'));
  assert.ok(INBOX_ADMIN_ONLY.test('live-differs'));

  const bellNonAdmin = inboxItems({
    install:  { admin: false },
    agentOwn: true,
    adopted:  false,
    vpn:      { at: '2026-12-12T10:00:00Z', reason: 'lab' },
    signin:   { at: '2026-12-12T10:01:00Z' },
    live:     false,
    liveDiff: { differs: true, why: 'new build' },
  });

  assert.ok(!bellNonAdmin.some((i) => i.id === 'vpn'), 'VPN bell hidden for non-admin');
  assert.ok(!bellNonAdmin.some((i) => i.id === 'live-differs'), 'live-differs hidden for non-admin');
  const ghItem = bellNonAdmin.find((i) => i.id === 'github-signin');

  assert.ok(ghItem, 'non-adopted user with own agent sees github-signin bell');
  assert.equal(ghItem.title, 'Your agents\' browser needs a GitHub sign-in before screenshots and recordings can go to GitHub.');

  const bellAdmin = inboxItems({
    install:  { admin: true },
    agentOwn: true,
    adopted:  false,
    vpn:      { at: '2026-12-12T10:00:00Z', reason: 'lab' },
  });
  const vpnItem = bellAdmin.find((i) => i.id === 'vpn');

  assert.ok(vpnItem, 'admin sees VPN bell');
  assert.equal(vpnItem.title, 'One of your workspaces needs the VPN and can\'t reach internal networks until you log in.');
});

test('P4.8 tour-play.ts persists playedTours per person in prefs with adopted-only localStorage seed', () => {
  const src = read('tour-play.ts');

  assert.match(src, /import \{ readPrefs, patchPrefs \} from '\.\/prefs';/);
  assert.match(src, /export async function syncPlayedTours/);
  assert.match(src, /prefs\?\.playedTours/);
  assert.match(src, /me\?\.adopted === true/);
  assert.match(src, /patchPrefs\(\[\{ op: 'set', path: 'playedTours', value:/);
  assert.doesNotMatch(src, /window\.localStorage\.setItem\(PLAYED_KEY/, 'does not write playedTours to shared localStorage');
});

test('P4.8 FileExplorer.vue gates filesystem browsing to admins and calls /system/fs', () => {
  const src = read('components/FileExplorer.vue');

  assert.match(src, /import \{ installState \} from '\.\.\/install-state';/);
  assert.match(src, /if \(this\.install\.admin === false\)/);
  assert.match(src, /Only administrators can browse the filesystem\./);
  assert.match(src, /devApi\(`\/system\/fs\?path=\$\{ encodeURIComponent\(asked\) \}`\)/);
});

// ── P4.9: Settings, Tools, Skills, GithubSignin, browser-session, connections, DevShell ──────────────

test('P4.9 browser-session.mjs and connections.mjs use per-person "your agents" copy and role gates', () => {
  const signedOut = browserSessionLine({ signedIn: false });

  assert.equal(signedOut.text, 'Sign in so your agents can upload evidence to GitHub.');

  assert.equal(CONNECTIONS.browser.what, 'A github.com sign-in for your agents\' browser.');
  assert.equal(CONNECTIONS.browser.why, 'Your agents drive it to record repros and upload evidence to GitHub as you, and uploading needs this sign-in.');
  assert.equal(CONNECTIONS.browser.stops, 'Your agents can\'t attach recordings until you sign in again.');
  assert.equal(CONNECTIONS.browser.group, 'yours');
  assert.equal(CONNECTIONS.vpn.why, 'Your agents reach the shared Harvester instances in the lab through it, to develop or review against.');
  assert.equal(CONNECTIONS['rancher-oauth'].group, 'yours');
  assert.equal(CONNECTIONS['cert-email'].group, 'yours');

  assert.deepEqual(CONNECTION_AGENT_ONLY, ['agent', 'browser']);
  assert.deepEqual(CONNECTION_ADMIN_ONLY, ['vpn']);
  assert.deepEqual(CONNECTION_ADOPTED_ONLY, []);

  // Non-admin with own agent (not adopted): sees browser, does NOT see VPN.
  const nonAdminGroups = connectionGroups(
    { github: { set: true }, agent: { set: true }, browser: { set: false }, vpn: { set: false } },
    { admin: false, lab: true, agentOwn: true, adopted: false },
  );
  const nonAdminIds = [...nonAdminGroups.yours, ...nonAdminGroups.fold, ...nonAdminGroups.shared, ...nonAdminGroups.lab].map((r) => r.id);

  assert.ok(nonAdminIds.includes('browser'), 'non-adopted person with agent sees browser row');
  assert.ok(!nonAdminIds.includes('vpn'), 'non-admin does not see VPN row');

  // Admin: sees VPN when lab is on.
  const adminGroups = connectionGroups(
    { github: { set: true }, agent: { set: true }, browser: { set: false }, vpn: { set: false } },
    { admin: true, lab: true, agentOwn: true, adopted: false },
  );
  const adminIds = [...adminGroups.yours, ...adminGroups.fold, ...adminGroups.shared, ...adminGroups.lab].map((r) => r.id);

  assert.ok(adminIds.includes('vpn'), 'admin sees VPN row');

  // Retry button offered to non-admin owner of the browser with updated label.
  const failingBrowser = connectionSharedRow('browser', {
    admin: false,
    setup: { state: 'failed', words: 'Failed', sentence: 'Browser failed.' },
  });

  assert.deepEqual(failingBrowser.face, { id: 'retry-browser', label: 'Retry your agents\' browser' });

  assert.equal(connectionRemoveText('browser').title, 'Sign out of github.com in your agents\' browser?');
  assert.equal(connectionInboxItem('browser', { set: true, problem: 'expired' }).title, 'Your agents\' github.com session ended.');
});

test('P4.9 Settings.vue has Designer §6.1 copy, role split, personal-only CLI settings, and strictly admin-only instanceAdminOrgs', () => {
  const src = read('pages/Settings.vue');

  assert.match(src, /lede="Your connections and defaults\."/);
  assert.match(src, /of your cloud credentials go into your new Ranchers/);
  assert.match(src, /meta="Choose which of your cloud credentials are copied into the Ranchers you create\."/);
  assert.match(src, /You have no cloud credentials on this Rancher yet\. Workbench asks for one the first time you create a Rancher\./);
  assert.match(src, /<Divider[\s\S]*?v-if="isAdmin"[\s\S]*?label="For everyone on this Rancher"/);
  assert.doesNotMatch(src, /title="Defaults for everyone"/);
  assert.doesNotMatch(src, /title="New conversations start with"/);
  assert.match(src, /<Section[\s\S]*?v-if="isAdmin"[\s\S]*?id="instance-admins"/);
  assert.match(src, /<Section[\s\S]*?v-if="isAdmin"[\s\S]*?title="Filesystem"/);
  assert.match(src, /<UiModal[\s\S]*?v-if="isAdmin && showFiles"/);
});

test('P4.9 Tools.vue has per-person limits, clusterFull waiting copy, admin-only VPN/master, and updated browser copy', () => {
  const src = read('pages/Tools.vue');

  assert.doesNotMatch(src, /adoptedAgent/, 'dropped adoptedAgent gate on Browser card');
  assert.match(src, /tool\.kind === 'browser' && agentOwn/);
  assert.match(src, /if \(!this\.isAdmin \|\| !v \|\| v\.adminOnly\)/, 'vpnKnown hides VPN for non-admins and adminOnly');
  assert.match(src, /v-if="isAdmin && vpnWas"/, 'VPN loading skeleton hidden for non-admins');
  assert.match(src, /Your agents' browser is not answering\./);
  assert.doesNotMatch(src, /The shared browser is not answering/);
  assert.match(src, /v-if="isAdmin && browserAdopted && browserDeployment"/, 'github-browser Deployment link adopted-admin-only');
  assert.match(src, /testid="tools-browser-start"/, 'non-adopted browser Start action present');
  assert.match(src, /Rancher master · everyone can use it/);
  assert.match(src, /v-if="isAdmin && tool\.kind === 'rancher-master' && master && master\.installed && masterFace"/);
  assert.match(src, /v-else-if="isAdmin && master"/, 'rancher-master Install form admin-only');
  assert.match(src, /\{\{ tool\.inUse \}\} of \{\{ tool\.perPersonLimit \}\} in use/);
  assert.match(src, /You can run 1 at a time\. Another start waits until you stop it or its lease ends\./);
  assert.match(src, /You can run up to \$\{ perPersonLimit \} at a time\. Another start waits until you stop one or its lease ends\./);
  assert.match(src, /state="waiting"[\s\S]*?data-testid="dev-tools-cluster-full"/);
  assert.match(src, /All \$\{ clusterLimit \} \$\{ limitLabel \} on this Rancher are in use right now\. Another can start once one stops or its lease ends\./);
});

test('P4.9 GithubSignin.vue shows starting state for scaling browser pod and updated copy', () => {
  const src = read('components/GithubSignin.vue');

  assert.match(src, /Your agents' browser is signed out of GitHub\./);
  assert.doesNotMatch(src, /The shared browser is signed out of GitHub\./);
  assert.match(src, /\/me\/browser\/start/);
  assert.match(src, /Starting your agents' browser…/);
  assert.match(src, /This takes about a minute\./);
});

test('P4.9 Skills.vue is read-only for non-admins without defaults edit access', () => {
  const src = read('pages/Skills.vue');

  assert.match(src, /canEdit\(\)/);
  assert.match(src, /<template[\s\S]*?v-if="canEdit"[\s\S]*?#actions/);
  assert.match(src, /<UiField[\s\S]*?v-if="canEdit"[\s\S]*?label="Commit message"/);
  assert.match(src, /<UiTextarea[\s\S]*?:readonly="!canEdit"/);
});

test('P4.9 DevShell.vue gates LiveMenu, LiveTourRow, switcher pulse, and VpnLogin to admins', () => {
  const src = read('pages/DevShell.vue');
  const navSurface = read('hooks/nav-surface.mjs');

  assert.match(src, /resolveWorkbenchMenu\(\{[\s\S]*?admin:\s+this\.install\.admin === true,/);
  assert.match(navSurface, /const admin = ctx\.admin === true;/);
  assert.match(navSurface, /id:\s+'tour',[\s\S]*?kind:\s+'tour',[\s\S]*?visible:\s+admin,/);
  assert.match(navSurface, /id:\s+'live',[\s\S]*?kind:\s+'live',[\s\S]*?visible:\s+admin,/);
  assert.match(navSurface, /hiddenStockIds\.has\(item\.id\)/);
  assert.match(src, /<LiveMenu\n\s+v-else-if="entry\.kind === 'live'"/);
  assert.match(src, /v-if="liveTourInMenu"[\s\S]{0,120}<LiveTourRow\n\s+inline/);
  assert.match(src, /<VpnLogin[\s\S]*?v-if="install\.admin === true && vpnPrompt"/);
  assert.match(src, /return this\.install\.admin === true && this\.switcherSeen !== null/);
  assert.match(src, /syncPlayedTours/);
});

// ── P4.10: browser-adopt Finish form and GoBackSheet browser lines ───────────────────────────────────


