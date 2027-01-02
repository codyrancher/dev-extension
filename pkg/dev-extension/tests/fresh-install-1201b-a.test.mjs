/**
 * The second fresh install of Workbench (0.3.877, onboarding-program/fresh-install-2026-12-01b, problems.md): the fixes
 * for N1, N2, N4, N5, N7, N8, N11 and N13, each held to what the write-up said a person needed.
 *
 * `node --test pkg/dev-extension/tests/fresh-install-1201b-a.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  skillsRowAwaitingToken, skillsNoticeAfter, skillsRowOf, SKILLS_NOTICE_WAIT_MS, SKILLS_NOTICE_RETRY_MS,
} from '../skills-row.mjs';
import { githubService } from '../ext-api/github-service.mjs';
import { extPersonStoresFor } from '../ext-api/person-store.mjs';
import {
  apiserver, seedRecord, sha, b64,
} from './multiuser-p2-migrate-rig.mjs';
import { inboxItems, INBOX_SETTLE_MS } from '../inbox-items.mjs';
import {
  signinLinkAge, signinKeptOf, signinKeepable, signinResume, signinAlive, agentSigninRow, SIGNIN_STEPS, SIGNIN_COPY,
  SIGNIN_KEEP_MS, SIGNIN_OLD_MS, SIGNIN_DRAWER,
} from '../agent-signin.mjs';
import {
  queueSyncRetry, queueSyncLine, QUEUE_SYNC_MAX_MS, QUEUE_SYNC_RETRY_MS,
} from '../my-work-standing.mjs';
import { connectionGroups, connectionRow } from '../connections.mjs';
import { githubScopesWithout } from '../github-scopes.mjs';
import { FIRST_RUN_EMPTY } from '../first-run-copy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');

// ── N1: the skills row after Connect GitHub ─────────────────────────────────────────────────────

const NO_TOKEN = { status: 503, message: 'No GitHub token is set. Add one in Workbench\'s Settings.' };

test('N1: a skills read that only lacks the token shows nothing on My Work and is read again, until the wait is over', () => {
  const now = 1_000_000;

  assert.equal(skillsRowAwaitingToken(NO_TOKEN), true);
  assert.equal(skillsRowAwaitingToken({ status: 502, message: 'GitHub could not resolve o/r@main: Not Found' }), false);
  assert.equal(skillsRowAwaitingToken(null), false);
  assert.deepEqual(skillsNoticeAfter({ answer: null, failure: NO_TOKEN }, { since: now - 5_000, now }), { shown: false, retry: true }, 'the moment after Connect GitHub');
  assert.deepEqual(skillsNoticeAfter({ answer: null, failure: NO_TOKEN }, { since: now - SKILLS_NOTICE_WAIT_MS, now }), { shown: true, retry: false }, 'past the wait it is a problem to show');
  assert.deepEqual(skillsNoticeAfter({ answer: { repo: 'o/skills', source: 'default', skills: [{ name: 'my-issue-fix' }] }, failure: null }, { since: now, now }), { shown: false, retry: false }, 'read: nothing to say');
  assert.deepEqual(skillsNoticeAfter({ answer: null, failure: { status: 409, message: 'No skills repository is set' } }, { since: now, now }), { shown: true, retry: false }, 'no repository is said at once');
  assert.deepEqual(skillsNoticeAfter({ answer: { repo: 'o/skills', skills: [] }, failure: null }, { kept: true, since: now, now }), { shown: true, retry: false }, 'a repository the person just chose stays to say Ready');
  assert.equal(skillsRowOf({ failure: NO_TOKEN }).statusText, 'Agents cannot start', 'Settings still says it as it is');
  assert.ok(SKILLS_NOTICE_RETRY_MS <= 15_000);
});

test('N1: My Work reads the skills again when GitHub is saved and on Refresh, and draws the read it made', () => {
  const notice = read('components/home/SkillsNotice.vue');

  assert.doesNotMatch(notice, /if \(this\.shown\) \{\n\s+return;/, 'no longer read once and never again');
  assert.match(notice, /onConnectionSaved\(\(id\) => \{\n\s+if \(id === 'github'\) \{\n\s+this\.restart\(\);/);
  assert.match(notice, /refreshes\(\) \{\n\s+return home\.refreshes;/);
  assert.match(notice, /const next = skillsNoticeAfter\(state, \{ kept: this\.kept, since: this\.since \}\);/);
  assert.match(notice, /this\.timer = setTimeout\(\(\) => this\.read\(\), SKILLS_NOTICE_RETRY_MS\);/);
  assert.match(notice, /<SkillsRow\n\s+:held="state"\n\s+@saved="kept = true"/);
  const row = read('components/connect/SkillsRow.vue');

  assert.match(row, /if \(this\.held\) \{\n\s+this\.take\(this\.held\);\n\s+\} else \{\n\s+this\.read\(\);/);
  assert.match(row, /this\.\$emit\('saved'\);/);
  const data = read('home/home-data.ts');

  assert.match(data, /export async function refreshHome\(github = false, pressed = false\): Promise<void> \{\n\s+if \(pressed\) \{\n\s+home\.refreshes\+\+;/);
  assert.match(read('pages/MyWork.vue'), /refreshHome\(id === 'github', true\);/, 'the page\'s Refresh is a press');
  assert.match(read('skills-gate.ts'), /Date\.now\(\) - held\.at > \(held\.failure \? 5_000 : 60_000\)/, 'a press a moment later reads again');
});

test('N1 and N7: external-services-api looks for a token it did not find in a new read of the store, not one held a minute', async() => {
  const TOKEN = 'ghp_fresh_install_DO_NOT_PRINT_0001';
  const store = { metadata: { name: 'dev-secrets-alice' }, data: { GH_TOKEN: Buffer.from(TOKEN).toString('base64') } };
  const lists = [];
  // Since multi-user phase 2 the person's store is read by name (ext-api/person-store.mjs), `fresh` passed through.
  const svc = githubService({
    fetch: async() => assert.fail('nothing is fetched'),
    store: async(owner, fresh = false) => {
      lists.push(fresh);

      return lists.length === 1 || owner !== 'alice' ? null : store;
    },
    asking: () => ({ owner: 'alice' }),
    fs,
    path,
    dir:    fs.mkdtempSync(path.join(os.tmpdir(), 'n1-')),
  });

  assert.equal(await svc.token(), TOKEN, 'saved a moment ago, after the held LIST was made');
  assert.deepEqual(lists, [false, true]);
  assert.equal(await svc.token(), TOKEN);
  assert.equal(lists.length, 2, 'a token found is held as before');
  assert.match(read('ext-api/server.mjs'), /store: +\(asked, fresh\) => people\.storeOf\(asked, fresh\),/, 'passed through to the person\'s store');

  // Since R2 (P2.15) there is no LIST: the person's store is read by name, held a minute, and a miss reads one held
  // more than two seconds again.
  const api = apiserver();
  const clock = { now: 1_000_000 };
  const at = '/api/v1/namespaces/dev-u-u-early1/secrets/secrets';
  const saved = (data) => api.seed(at, { metadata: { name: 'secrets', namespace: 'dev-u-u-early1' }, data });
  const people = extPersonStoresFor({
    k8s: (p, init) => api.k8s(p, init), personOf: async(owner) => (owner === 'local---u-early1' ? 'u-early1' : ''), hash: sha, dir: '/github-store/items', now: () => clock.now,
  });

  seedRecord(api, { userId: 'u-early1', moved: ['secrets'] });
  saved({});
  assert.equal((await people.storeOf('local---u-early1')).data.GH_TOKEN, undefined);
  saved({ GH_TOKEN: b64(TOKEN) });
  clock.now += 1_000;
  assert.equal((await people.storeOf('local---u-early1', true)).data.GH_TOKEN, undefined, 'a store read a second ago is new enough');
  clock.now += 1_500;
  assert.equal((await people.storeOf('local---u-early1')).data.GH_TOKEN, undefined, 'held for a call that found what it wanted');
  assert.equal((await people.storeOf('local---u-early1', true)).data.GH_TOKEN, b64(TOKEN), 'read again for one that did not');
});

// ── N2: the bell right after setup ─────────────────────────────────────────────────────────────

test('N2: right after setup, and while the aggregator\'s pod is starting, the bell says nothing about the APIService', () => {
  const now = 10_000_000;
  const health = (aggregator) => ({
    services: [
      { id: 'ui-aggregator-api', state: aggregator, reason: '' },
      { id: 'aggregator-apiservice', state: 'down', reason: 'the apiserver answered 503 for it' },
    ],
  });
  const ids = (src) => inboxItems({ now, ...src }).map((i) => i.id);

  assert.ok(!ids({ install: { setupDoneAt: now - 30_000 }, health: health('ready') }).includes('apiservice'), 'setup said ready half a minute ago');
  assert.ok(!ids({ install: {}, health: health('starting') }).includes('apiservice'), 'its pod is still starting');
  assert.ok(!ids({ install: {}, health: { services: [{ id: 'ui-aggregator-api', state: 'ready', rolling: true }, health('ready').services[1]] } }).includes('apiservice'), 'or rolling');
  assert.ok(ids({ install: { setupDoneAt: now - INBOX_SETTLE_MS }, health: health('ready') }).includes('apiservice'), 'still down once settled: a real problem');
  assert.ok(ids({ install: {}, health: health('ready') }).includes('apiservice'));
  assert.ok(!ids({ install: { setupDoneAt: now - 10_000 }, health: { services: [{ id: 'agent', state: 'down', reason: 'x' }] } }).includes('service-agent'), 'nor any service while setup settles');
});

// ── N4: the sign-in sheet's link ───────────────────────────────────────────────────────────────

const SHORT_URL = 'https://claude.ai/oauth/authorize?Xq9fK2mT';
const PAGE = [
  ' Browser didn\'t open? Use the URL below to sign in (c to copy)',
  '',
  SHORT_URL,
  '',
  ' Paste code here if prompted > ',
].join('\n');
const PROMPT = [
  '╭──────╮',
  '│ >    │',
  '╰──────╯',
  '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
].join('\n');

function io({ health = { cli: { claude: { state: 'signed-out' } } }, screen = PAGE, now = 5_000_000 } = {}) {
  const log = { ended: [], typed: [], created: 0 };

  return {
    log,
    health: async() => health,
    create: async() => {
      log.created++;

      return { id: 'agent-9' };
    },
    screen: async() => {
      if (screen instanceof Error) {
        throw screen;
      }

      return screen;
    },
    type:   async(id, text) => log.typed.push(text),
    end:    async(id) => log.ended.push(id),
    now:    () => now,
  };
}

test('N4: the sheet says when its link was made, and once it is old, what to do if it stopped working', () => {
  const now = 100 * 60_000;

  assert.equal(signinLinkAge(0, now), '');
  assert.equal(signinLinkAge(now - 20_000, now), 'Link made just now.');
  assert.equal(signinLinkAge(now - 60_000, now), 'Link made 1 minute ago.');
  assert.equal(signinLinkAge(now - 3 * 60_000, now), 'Link made 3 minutes ago.');
  assert.equal(signinLinkAge(now - SIGNIN_OLD_MS, now), `Link made ${ SIGNIN_OLD_MS / 60_000 } minutes ago. If it has stopped working, choose Get a new link.`);
  assert.match(signinLinkAge(now - 60 * 60_000, now), /^Link made 60 minutes ago\. If it has stopped working/);
  assert.equal(SIGNIN_COPY.newLink, 'Get a new link');
  assert.ok(SIGNIN_STEPS.includes('expired'));
  assert.match(SIGNIN_COPY.expired, /Get a new link/);
});

test('N4: a sign-in the sheet was closed on is kept, and shown again while its claude still waits for the code', async() => {
  const at = 4_000_000;
  const kept = signinKeptOf(JSON.stringify({ id: 'agent-7', url: SHORT_URL, at }));

  assert.deepEqual(kept, { id: 'agent-7', url: SHORT_URL, at });
  assert.equal(signinKeptOf('nope'), null);
  assert.equal(signinKeptOf(JSON.stringify({ id: 'agent-7', url: SHORT_URL })), null, 'no time, no keep');
  assert.equal(signinKeepable(kept, at + SIGNIN_KEEP_MS - 1), true);
  assert.equal(signinKeepable(kept, at + SIGNIN_KEEP_MS), false);

  const waiting = io();

  assert.deepEqual(await signinResume(waiting, kept), {
    step: 'url', id: 'agent-7', url: SHORT_URL, at,
  }, 'the same page, the same age; a short link is a whole one');
  assert.deepEqual(waiting.log, { ended: [], typed: [], created: 0 }, 'nothing started, typed or ended');

  const signedIn = io({ health: { cli: { claude: { state: 'signed-in' } } } });

  assert.deepEqual(await signinResume(signedIn, kept), { step: 'already' });
  assert.deepEqual(signedIn.log.ended, ['agent-7'], 'signed in meanwhile: the kept one ends');

  const gone = io({ screen: PROMPT });

  assert.equal(await signinResume(gone, kept), null);
  assert.deepEqual(gone.log.ended, ['agent-7'], 'no longer waiting: ended, and a new one is the caller\'s');
  assert.equal(gone.log.created, 0);
});

test('N4: an open sheet tells a sign-in that went away from one it could not look at', async() => {
  assert.equal(await signinAlive(io(), 'agent-7'), true);
  assert.equal(await signinAlive(io({ screen: PROMPT }), 'agent-7'), false);
  assert.equal(await signinAlive(io({ screen: Object.assign(new Error('gone'), { status: 404 }) }), 'agent-7'), false);
  assert.equal(await signinAlive(io({ screen: Object.assign(new Error('slow'), { status: 504 }) }), 'agent-7'), true, 'a failed look is not evidence');
});

test('N4: the button\'s menu always has Get a new link; Not now keeps the page; Get a new link starts over', () => {
  const sheet = read('components/AgentSignin.vue');

  // While the agent itself is not up (multi-user phase 3), the face is its Try again and there is no link to replace.
  assert.match(sheet, /return this\.step === 'url' && !this\.agentLine \? \[\{ id: 'over', label: this\.copy\.newLink \}\] : \[\];/);
  assert.match(sheet, /:face-disabled="disabled && step !== 'checking'"/, 'only the face waits for a code; the caret stays live');
  assert.doesNotMatch(sheet, /:disabled="disabled && step !== 'checking'"/);
  assert.match(sheet, /return this\.step === 'url' \? signinLinkAge\(this\.ask\.at, this\.now\) : '';/);
  assert.match(sheet, /data-testid="agent-signin-age"/);
  const flow = read('agent-signin.ts');

  assert.match(flow, /const keep = !ok && !attached && signinAsk\.step === 'url' && !!conversation;/);
  assert.match(flow, /const left = ok \|\| keep \? '' : conversation;/);
  assert.match(flow, /if \(kept && !fresh && !force && signinKeepable\(kept\)\) \{\n\s+const resumed = await signinResume\(io, kept\);/);
  assert.match(flow, /await begin\(true, force, force\);\n\}/, 'Get a new link never reuses');
  assert.match(flow, /signinAsk\.note = replaced \? SIGNIN_COPY\.replaced : '';/, 'a page that replaced a kept one says so');
  assert.match(flow, /if \(!ok && mine === run && signinAsk\.step === 'url' && conversation === id\) \{[\s\S]{0,400}signinAsk\.step = 'expired';/);
});

// ── N5: the empty drawer ─────────────────────────────────────────────────────────────────────

test('N5: the empty drawer asks for the sign-in while Claude Code is signed out, and never points at a box that is not there', () => {
  const panel = read('components/AgentPanel.vue');

  assert.doesNotMatch(panel, /Pick a prompt to put it in the box/);
  assert.match(panel, /Pick a prompt to start a conversation with it, then change it or send it\./);
  assert.match(panel, /return signinNeeded\(this\.cliHealth, \{ cli: this\.defaultCli \|\| 'claude', signedInAt: agentSignedInAt\(this\.defaultCli\) \}\);/);
  assert.match(panel, /this\.cliHealth = setupHealth\(\);/);
  assert.match(panel, /<Box\n\s+v-if="signedOut && !refused"\n\s+pad="4"\n\s+>\n\s+<Stack\n[\s\S]{0,200}data-testid="agent-panel-signin"/);
  assert.match(panel, /if \(askHosted\(\)\) \{\n\s+await askAgentSignin\(null, \{ cli: this\.defaultCli \}\);/);
  assert.match(panel, /hash: '#connections\/agent'/, 'over a Rancher page, Settings\' row for it');
  assert.equal(SIGNIN_DRAWER.line, 'Sign in to Claude Code to talk to your agent.');
});

// ── N7: My Work's first read ─────────────────────────────────────────────────────────────────

test('N7: while the first read after Connect GitHub found no token, My Work asks again every few seconds', () => {
  const connectedAt = 1_000_000;
  const setup = { state: 'setup' };

  assert.equal(queueSyncRetry({ syncing: true, standing: setup, connectedAt, now: connectedAt + QUEUE_SYNC_RETRY_MS }), true);
  assert.equal(queueSyncRetry({ syncing: true, standing: setup, connectedAt, reading: true, now: connectedAt + 1 }), false, 'one ask at a time');
  assert.equal(queueSyncRetry({ syncing: true, standing: { state: 'fresh' }, connectedAt, now: connectedAt + 1 }), false, 'the token was seen: the read is under way');
  assert.equal(queueSyncRetry({ syncing: false, standing: setup, connectedAt, now: connectedAt + 1 }), false);
  assert.equal(queueSyncRetry({ syncing: true, standing: setup, connectedAt: 0, now: 1 }), false, 'not connected in this tab');
  assert.equal(queueSyncRetry({ syncing: true, standing: setup, connectedAt, now: connectedAt + QUEUE_SYNC_MAX_MS }), false, 'not for ever');
  assert.ok(QUEUE_SYNC_RETRY_MS <= 15_000);
  const data = read('home/home-data.ts');

  assert.match(data, /refreshHome\(true\)\.catch\(\(\) => undefined\);\n\s+followFirstRead\(\);/);
  assert.match(data, /if \(queueSyncRetry\(\{\n\s+syncing: true, standing: home\.queue\.standing, connectedAt: home\.queue\.connectedAt, reading: home\.queue\.reading,\n\s+\}\)\) \{\n\s+refreshHome\(true\)/);
});

test('N7: the loading line says what it waits on, how long it has taken and, once known, how many items it reads', () => {
  const connectedAt = 1_000_000;

  assert.equal(queueSyncLine({ standing: { state: 'setup' }, connectedAt, now: connectedAt + 12_000 }), 'Connecting to GitHub… 12\u00a0s so far.');
  assert.equal(queueSyncLine({ standing: { state: 'fresh' }, connectedAt, now: connectedAt + 75_000 }), 'Loading your issues and pull requests from GitHub… 1\u00a0min 15\u00a0s so far. The first read can take a minute or two.');
  assert.equal(queueSyncLine({ standing: { state: 'fresh' }, connectedAt, missing: 93, now: connectedAt + 5_000 }), 'Loading 93 issues and pull requests from GitHub… 5\u00a0s so far. The first read can take a minute or two.', 'a number never wraps away from its unit');
  assert.equal(queueSyncLine({ standing: { state: 'fresh' } }), 'Loading your issues and pull requests from GitHub… The first read can take a minute or two.', 'a reloaded tab has no time to count from');
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /<QueueSyncLine v-if="syncing" \/>/);
  const line = read('components/home/QueueSyncLine.vue');

  assert.match(line, /aria-hidden="true"\n\s+data-testid="next-up-syncing"\n\s+>\n\s+\{\{ line \}\}/);
  assert.match(line, /role="status"\n\s+sr-only\n\s+>\n\s+\{\{ words \}\}/, 'a screen reader hears the line once, without the seconds');
  assert.match(line, /this\.stopClock = subscribeNow\(1000, \(t\) => \{\n\s+this\.now = t;\n\s+\}\);/);
});

// ── N8: Claude Code's sign-in in Settings ──────────────────────────────────────────────────────

test('N8: the Agent CLI card says whether Claude Code is signed in, with Sign in, and Connections never folds it away', () => {
  const out = agentSigninRow({ cli: { claude: { state: 'signed-out' } } });

  assert.deepEqual([out.state, out.statusText, out.tone, out.face.label], ['signed-out', 'Not signed in', 'attention', 'Sign in']);
  // Since multi-user phase 3 the person's own (design review of phase 3, 6.2).
  assert.match(out.note, /^None of your conversations, fixes or reviews can start until you sign in to Claude Code\.$/);
  assert.equal(agentSigninRow({ cli: { claude: { state: 'signed-out' } } }, { cli: 'agy' }).note, 'Your Claude Code conversations can\'t start until you sign in to it.', 'Antigravity\'s still start');
  const inside = agentSigninRow({ cli: { claude: { state: 'signed-in', account: 'someone@example.com', plan: 'Max' } } });

  assert.deepEqual([inside.statusText, inside.tone, inside.face.label], ['Signed in', 'done', 'Open the agent']);
  assert.deepEqual(inside.line, ['so•••@example.com', 'Max'], 'the account as the Connections row masks it');
  assert.equal(agentSigninRow({ cli: { claude: { state: 'signed-out' } } }, { signedInAt: Date.now() }).statusText, 'Signed in', 'signed in from this tab just now');
  assert.equal(agentSigninRow(null).statusText, 'Not checked yet');
  const settings = read('pages/Settings.vue');

  assert.match(settings, /<UiList label="Agent sign-ins">\n\s+<ConnectionRow\n\s+:row="agentRow"\n\s+@pick="pickAgent"\n\s+\/>\n\s+<ConnectionRow\n\s+:row="agyRow"\n\s+@pick="\(id\) => pickAgent\(id, 'agy'\)"/);
  assert.match(settings, /return agy && this\.agentRow\.state === 'signed-out' \? `\$\{ label \} · Claude Code is not signed in` : label;/, 'said on the shut card too');
  const fresh = connectionGroups({});

  assert.deepEqual(fresh.yours.map((r) => r.id), ['github', 'agent'], 'a fresh install: GitHub and Claude Code, nothing folded over them');
  assert.ok(!fresh.fold.some((r) => r.id === 'agent'));
  assert.ok(fresh.services.some((g) => g.id === 'agent'));
  assert.deepEqual(connectionGroups({ github: { set: true }, figma: { set: true } }).yours.map((r) => r.id), ['github', 'agent', 'figma'], 'in its place in the order');
  assert.equal(connectionRow('agent', {}).statusText, 'Not signed in');
});

// ── N11: Connect GitHub's optional scopes ───────────────────────────────────────────────────────

test('N11: without user:email the sheet says what is really lost, since the commit email is still filled in', () => {
  const said = githubScopesWithout(['user:email']);

  assert.equal(said, 'This token is missing user:email, which is optional. Without it, your commit email comes from your public profile or is GitHub\'s noreply address.');
  assert.doesNotMatch(said, /type your commit email/);
});

// ── N13: the empty Workspaces page ──────────────────────────────────────────────────────────────

test('N13: the Workspaces page with none says what a workspace is and how one is made, with My Work linked', () => {
  // The page of its own since 2026-12-05 (WorkspacesPage.vue), not the nav's list drawn wide.
  const page = read('pages/WorkspacesPage.vue');

  assert.match(page, /emptySentence\(\) \{\n\s+return FIRST_RUN_EMPTY\.workspaces;/);
  assert.match(page, /:title="scope === 'all' \? 'Nobody has a workspace yet' : 'No workspaces yet'"\n\s+:description="scope === 'all' \? '' : emptySentence"/);
  assert.match(page, /Start one from <UiLink\n\s+:to="myWorkLink"\n\s+data-testid="dev-workspaces-empty-my-work"/);
  assert.match(page, /return \{ name: MY_WORK_ROUTE, params: \{ product: DEV_PRODUCT, cluster: BLANK_CLUSTER \} \};/);
  assert.match(FIRST_RUN_EMPTY.workspaces, /Workbench makes one when you start a fix or a review\./);
});
