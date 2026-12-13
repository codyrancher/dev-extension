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
import {
  FINISH_UPDATE_UNDO,
  FINISH_UPDATE_BROWSER_STATES,
  FINISH_UPDATE_BROWSER_LABEL,
  finishUpdateFormFrom,
  finishUpdateUndoSteps,
  finishUpdateOwnSteps,
  finishUpdateCountsDiffer,
  finishUpdateVersion,
  finishUpdateSheet,
  finishUpdatePreview,
} from '../finish-update.mjs';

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

test('P4.9 Settings.vue has Designer §6.1 copy, role split, and strictly admin-only instanceAdminOrgs', () => {
  const src = read('pages/Settings.vue');

  assert.match(src, /lede="Your connections and defaults\."/);
  assert.match(src, /of your cloud credentials go into your new Ranchers/);
  assert.match(src, /meta="Choose which of your cloud credentials are copied into the Ranchers you create\."/);
  assert.match(src, /You have no cloud credentials on this Rancher yet\. Workbench asks for one the first time you create a Rancher\./);
  assert.match(src, /<Divider[\s\S]*?v-if="isAdmin \|\| canEditDefaults"[\s\S]*?label="For everyone on this Rancher"/);
  assert.match(src, /title="Defaults for everyone"/);
  assert.match(src, /title="New conversations start with"/);
  assert.match(src, /meta="What a person's conversations start with until they choose their own\."/);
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
  assert.match(src, /<LiveTourRow\n\s+v-else-if="entry\.kind === 'tour'"/);
  assert.match(src, /<VpnLogin[\s\S]*?v-if="install\.admin === true && vpnPrompt"/);
  assert.match(src, /return this\.install\.admin === true && this\.switcherSeen !== null/);
  assert.match(src, /syncPlayedTours/);
});

// ── P4.10: browser-adopt Finish form and GoBackSheet browser lines ───────────────────────────────────

test('P4.10 finish-update.mjs supports browser-adopt form with exact Designer §2.2 copy', () => {
  assert.equal(FINISH_UPDATE_UNDO, false);
  assert.equal(FINISH_UPDATE_BROWSER_LABEL, 'Keep the GitHub browser session with its person');
  assert.ok(FINISH_UPDATE_BROWSER_STATES.includes('planned'));
  assert.ok(!FINISH_UPDATE_BROWSER_STATES.includes('choose'));

  const migrations = [
    { name: 'person-adopt', phase: 2, applied: true },
    { name: 'agent-login', phase: 3, applied: true },
    { name: 'browser-adopt', phase: 4, applied: false },
  ];

  assert.equal(finishUpdateFormFrom(migrations, null), 'browser');
  assert.deepEqual(finishUpdateOwnSteps(migrations, 'browser'), ['browser-adopt']);
  assert.deepEqual(finishUpdateUndoSteps(migrations), ['browser-adopt']);

  const alex = { userId: 'u-alex', name: 'Alex Chen' };
  const vMine = finishUpdateVersion('browser', '0.3.917', { person: alex, mine: true });
  const vOther = finishUpdateVersion('browser', '0.3.917', { person: alex, mine: false });
  const vUnread = finishUpdateVersion('browser', '0.3.917', {});

  assert.equal(vMine.text, 'One more step makes your GitHub browser yours alone, as everyone else has their own.');
  assert.equal(vOther.text, 'One more step makes Alex Chen\'s GitHub browser theirs alone, as everyone else has their own.');
  assert.equal(vUnread.text, 'One more step makes Workbench\'s first GitHub browser its owner\'s alone, as everyone else has their own.');
  assert.equal(vMine.fix, 'Until then Workbench works as it does now.');
  assert.equal(vMine.bell, 'Workbench 0.3.917 needs one more step to finish its update.');
  assert.equal(vMine.face.label, 'Finish the update');

  const sheetA = finishUpdateSheet(finishUpdatePreview('browser-planned'));
  const sheetD = finishUpdateSheet(finishUpdatePreview('browser-planned-for'));
  const sheetUnread = finishUpdateSheet({ ...finishUpdatePreview('browser-planned-for'), choice: { adopt: null, candidates: [], picked: '', hint: '', others: 0 } });

  assert.equal(sheetA.title, 'Finish the update');
  assert.equal(sheetA.blocks[0].text, 'This step makes your GitHub browser session yours alone.');
  assert.equal(sheetD.blocks[0].text, 'This step makes Alex Chen\'s GitHub browser session theirs alone.');
  assert.equal(sheetUnread.blocks[0].text, 'This step makes Workbench\'s first GitHub browser session its owner\'s alone.');
  assert.equal(sheetA.blocks[1].text, 'From now on each person\'s agents use only their own GitHub browser. Nobody signs in again, and nothing you see changes.');
  assert.ok(!sheetA.blocks.some((b) => b.kind === 'chooser' || b.kind === 'facts'), 'no chooser or tiles');

  const changed = finishUpdateSheet(finishUpdatePreview('browser-changed'));

  assert.equal(changed.blocks[2].text, 'Something changed while this was open. Workbench checked again.');

  const done = finishUpdateSheet(finishUpdatePreview('browser-done'));

  assert.equal(done.blocks[0].text, 'The update is finished.');
  assert.equal(done.blocks[0].fix, 'Everything is where it was.');

  assert.deepEqual(
    finishUpdateCountsDiffer({ counts: { githubSigninAsks: 1 } }, { counts: { githubSigninAsks: 0 } }),
    { kind: 'githubSigninAsks', before: 1, after: 0 },
  );
  assert.deepEqual(
    finishUpdateCountsDiffer({ counts: { browserContexts: 2 } }, { counts: { browserContexts: 1 } }),
    { kind: 'browserContexts', before: 2, after: 1 },
  );
  const diffAsks = finishUpdateSheet({ ...finishUpdatePreview('browser-counts-differ'), differ: { kind: 'githubSigninAsks', before: 1, after: 0 } });
  const diffContexts = finishUpdateSheet(finishUpdatePreview('browser-counts-differ'));

  assert.match(diffAsks.blocks[0].fix, /^1 GitHub sign-in request before, 0 now\./);
  assert.match(diffContexts.blocks[0].fix, /^2 browser sessions before, 1 now\./);
  assert.equal(finishUpdatePreview('browser-choose'), null);
});

test('P4.10 finish-update.ts and GoBackSheet.vue support browser-adopt and browser pod stop copy', () => {
  const ts = read('finish-update.ts');

  assert.match(ts, /form: 'needed' \| 'setup' \| 'agent' \| 'browser'/);
  assert.match(ts, /\['agent', 'browser'\]\.includes\(finishUpdateFormFrom/);
  assert.match(ts, /finishRun\.form === 'agent' \|\| finishRun\.form === 'browser'/);

  const goBack = read('components/version/GoBackSheet.vue');

  assert.match(goBack, /Your agents\\' browser stops until Workbench is updated again\./);
  assert.match(goBack, /Your GitHub sign-in is kept\./);
  assert.match(goBack, /GitHub browser stops/);
  assert.match(goBack, /GitHub browsers stop/);
  assert.match(goBack, /Their GitHub sign-in is kept\./);
  assert.match(goBack, /Their GitHub sign-ins are kept\./);
  assert.match(goBack, /data-testid="line\.id === 'browser-own' \? 'go-back-browser' : 'go-back-browser-others'"/);
});
