// V82: an agent of somebody who is no administrator asked for its browser's sign-in, and for who commits. dev-api kept
// both for them alone, and their open page said nothing: the bell and the shell followed the asks for administrators only,
// so the agent waited ten minutes and its commit failed. So a page is opened here as each kind of person (person-bell-rig.mjs)
// with dev-api's own guard behind it, and something is asked while they look at it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pageRigOpener } from './page-rig-wait.mjs';

const RIG = path.join(path.dirname(fileURLToPath(import.meta.url)), 'person-bell-rig.mjs');
/** Held on every page of somebody who is no administrator, none of it for the bell (own-workspace-page.test.mjs). */
const AROUND = /\/(?:dev-agents\/deployments\/agent|catalog\.cattle\.io\.(?:apps|clusterrepos)(?:\/.*)?|dev-system\/dev-(?:my-work|release))$/;
const open = pageRigOpener(RIG);

/**
 * Opens `scenario`, waits for what its `steps` name, however busy the computer is, and runs `check` on what the page asked,
 * drew and saved, with nothing held, refused or thrown on the way.
 */
function opened(name, scenario, check) {
  const loading = open(scenario);

  loading.catch(() => {});
  test(name, async() => {
    const page = await loading;

    assert.deepEqual(page.errors, [], 'nothing went wrong, and everything waited for came');
    if (scenario.is !== 'none') {
      assert.deepEqual(page.held.map((h) => h.where.split('?')[0]).filter((at_) => !AROUND.test(at_)), []);
      assert.deepEqual(page.calls.filter((c) => [401, 403].includes(c.status)).map((c) => c.where), []);
    }
    check(page);
  });
}

const DRAWN = { bell: /^Notifications, nothing new$/ };
const ONE = /, 1 new, 1 needs you$/;
const SHEET = /Sign in to GitHub ?Waiting for it: ?lte-issue-101/;
const AUTHOR = /A fix needs its commit author confirmed before it can push/;
const AUTHOR_SHEET = /Commit author and agent credit ?The name and email on your commits/;
const FIGMA_SHEET = /Connect Figma/;
const last = (page) => page.looks.at(-1);
const ever = (page, words) => page.looks.some((look) => words.test(look.text));
/** The dev-api paths the page asked for, on its own or by the hub, each once. */
const paths = (page) => [...new Set(page.calls.filter((c) => ['dev-api', 'hub'].includes(c.kind)).map((c) => c.route))];
/** The times the page read a path by itself, whatever the hub told it, since something was asked. */
const read = (page, at) => page.calls.slice(page.before).filter((c) => c.kind === 'dev-api' && c.method === 'GET' && c.route === at).length;
const BELL = ['/secrets/asks', '/github/signin', '/assistant', '/tours'];

opened('their agent asks for its browser\'s sign-in while they look at any page: the sheet and the bell say it as the hub tells it', {
  asks: ['browser'], steps: [{ ...DRAWN, asked: BELL }, 'ask', { text: SHEET, bell: ONE }],
}, (page) => {
  assert.equal(read(page, '/github/signin'), 0, 'told, not found at the next look, which may be half a minute away');
  assert.equal(last(page).bell, 'Notifications, 1 new, 1 needs you');
  assert.equal(paths(page).includes('/vpn'), false, 'the shared VPN tells them nothing');
});

opened('where no socket carries the hub, the page\'s own reads bring it', { asks: ['browser'], hub: false, steps: [{ text: SHEET, asked: BELL }] }, (page) => {
  assert.ok(read(page, '/github/signin') > 0);
  assert.deepEqual(page.calls.filter((c) => BELL.includes(c.route) && c.kind === 'dev-api').map((c) => c.status).filter((s) => s !== 200), []);
});

opened('who commits: their GitHub account says it, it is saved, and the bell has nothing more to ask', {
  asks: ['author'], steps: [DRAWN, 'ask', { text: AUTHOR, bell: ONE }, { ...DRAWN, saved: 'GIT_EMAIL' }],
}, (page) => {
  assert.deepEqual([page.store.GIT_NAME, page.store.GIT_EMAIL], ['Sam Lee', '7+sam@users.noreply.github.com']);
  assert.equal(last(page).bell, 'Notifications, nothing new', 'dev-api keeps the ask for a day all the same');
  assert.equal(ever(page, AUTHOR_SHEET), false);
});

opened('who commits, with no GitHub token saved to say it: they are asked, and the bell keeps it until it is saved', { asks: ['author'], token: false, steps: [{ text: AUTHOR_SHEET }] }, (page) => {
  assert.equal(last(page).bell, 'Notifications, 1 new, 1 needs you');
  assert.equal(page.store.GIT_EMAIL, undefined);
});

// In these two something else is asked with it, which comes by the same road: once that is there, so would the other be.
opened('who commits, saved before: a new tab asks nothing', {
  asks: ['figma', 'author'], saved: { GIT_NAME: 'Sam', GIT_EMAIL: 'sam@example.com' }, steps: [{ text: FIGMA_SHEET, bell: ONE }],
}, (page) => {
  assert.equal(last(page).bell, 'Notifications, 1 new, 1 needs you', 'Figma alone');
  assert.equal(ever(page, AUTHOR_SHEET), false);
});

opened('the VPN is an administrator\'s: somebody else is asked nothing they can\'t give', { asks: ['figma', 'vpn'], lab: true, steps: [{ text: FIGMA_SHEET }] }, (page) => {
  assert.equal(last(page).bell, 'Notifications, 1 new, 1 needs you', 'Figma alone');
  assert.equal(ever(page, /VPN/), false);
});

opened('somebody who has the first agent and is no administrator any more asks nothing of its browser', { is: 'first', asks: ['browser', 'author'], token: false, steps: [{ text: AUTHOR_SHEET }] }, (page) => {
  assert.equal(paths(page).includes('/github/signin'), false, 'dev-api refuses them that, and the rest is theirs');
});

opened('somebody shared their workspaces with them: the bell of any page says it', { asks: ['share'], steps: [{ bell: /1 for your information/ }] }, (page) => {
  assert.equal(last(page).bell, 'Notifications, 1 new, 1 for your information');
});

opened('somebody with no access has none of it read', { is: 'none', asks: ['browser', 'author'], steps: [{ text: /You don't have access to Workbench yet/ }] }, (page) => {
  assert.deepEqual(paths(page).filter((at) => [...BELL, '/vpn', '/me/hooks', '/me/token-ends', '/me/session-asks', '/members', '/members/notifications', '/me/usage'].includes(at)), []);
  assert.equal(page.calls.some((c) => c.route === '/v1/subscribe'), false);
});

const ADMIN_FOLLOWS = [
  '/assistant', '/capacity', '/conversations', '/github/signin', '/live', '/me/hooks', '/me/machines', '/me/session-asks', '/me/token-ends',
  '/me/usage', '/members', '/members/notifications', '/my-work/queue', '/prefs/local---u-rigb', '/registrar', '/secrets/asks', '/settings', '/system/health',
  '/system/stats', '/tours', '/vpn', '/workspaces/setup', '/workspaces/status',
];

// A path dev-api's hub does not read is asked for by each open tab on its own, once a beat (events.ts onFrame).
test('the hub reads every path an open page follows, once for all the person\'s tabs', () => {
  const server = fs.readFileSync(path.join(path.dirname(RIG), '../dev-api/server.mjs'), 'utf8');
  const at = server.indexOf('const WATCHABLE = [');
  const hubReads = [...server.slice(at, server.indexOf('\n];\n', at)).matchAll(/^ {2}\[\/(\^.*?\$)\/, /gm)].map((m) => new RegExp(m[1]));

  assert.ok(hubReads.length > 30, 'the list is found');
  assert.deepEqual(ADMIN_FOLLOWS.filter((followed) => !hubReads.some((re) => re.test(followed))), []);
});

opened('an administrator\'s page follows what it did, each path once', { is: 'admin', asks: ['browser', 'author'], steps: [{ asked: ADMIN_FOLLOWS }, 'ask', { text: SHEET }] }, (page) => {
  assert.deepEqual(page.calls.filter((c) => c.kind === 'hub').map((c) => c.route).sort(), ADMIN_FOLLOWS);
  assert.equal(read(page, '/github/signin'), 0);
});
