// Multi-user phase 2, P2.13 part 2: own-only lists and someone else's address (design review B4, R2-B3, R2-S4, pm round
// 2 S5). From Finish on (GET /me has no `finish`), the Workspaces page, the sidebar's workspace rows,
// My Work's Workspaces widget, First steps, Next up and the Tools page keep only the viewer's own rows and those with no
// owner (me-record.mjs meRecordKeeps); before it, every row, as before. Someone else's workspace, an unknown note id
// without New note's `new=1`, and an unknown label draw "You can't open this …", and `new=1` leaves the address once the
// note is first saved. Each page's own filtering, load and save code runs here over stubs, sliced or with its imports
// replaced; node runs .ts by stripping types.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { meRecordKeeps } from '../me-record.mjs';
import { agentItems, discussionItems, workspaceItems } from '../next-up.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-lists-'));
const url = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
let loads = 0;

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const ME = 'local---u-me';
const THEM = 'local---u-them';
/** The viewer's GET /me record: finished, and waiting on Finish. */
const FINISHED = {
  owner: ME, userId: 'u-me', name: 'Me', agentPod: 'dev-agent', moved: [],
};
const WAITING = { ...FINISHED, finish: 'needed' };
/** One workspace of each kind: the viewer's, someone else's, nobody's, and one from a list that does not say. */
const ROWS = [
  { name: 'lte-mine', owner: ME, app: 'lte-workspace' },
  { name: 'lte-theirs', owner: THEM, app: 'lte-workspace' },
  { name: 'lte-nobody', owner: '', app: 'lte-workspace' },
  { name: 'lte-unsaid', app: 'lte-workspace' },
];
const names = (rows) => rows.map((r) => r.name);
const OWN = ['lte-mine', 'lte-nobody', 'lte-unsaid'];
const EVERY = names(ROWS);

/** A function or declaration of a source, from its head to the brace or line that closes it. */
function sliceOf(text, head, end = '\n}\n') {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf(end, at) + end.length);
}

/** One member of a component's `computed`, `methods` or `watch` (four-space indent), as written. */
const memberOf = (file, head) => sliceOf(read(file), `\n    ${ head }`, '\n    },\n').slice(1);

/** A module written into the scratch directory and imported. */
async function load(text, ext = 'mjs') {
  const file = path.join(dir, `m${ ++loads }.${ ext }`);

  fs.writeFileSync(file, text);

  return import(pathToFileURL(file).href);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

// ── The workspace lists ─────────────────────────────────────────────────────────────────────────

/** Computed members of a page, over `meNow` and the real meRecordKeeps and isWorkspaceRow. */
async function pageComputed(file, heads, extra = '') {
  const mod = await load([
    `import { meRecordKeeps } from ${ url('me-record.mjs') };`,
    `import { isWorkspaceRow } from ${ url('workspace-inventory.mjs') };`,
    'export const meNow = { record: null };',
    'export const registrarState = { list: null };',
    'const PREVIEW = \'\';',
    'const WORKSPACES_PREVIEW = \'\';',
    'const LEGACY_WORKSPACE_APPS = [\'rancher-workspace\'];',
    extra,
    `export const computed = {\n${ heads.map((head) => memberOf(file, head)).join('') }};`,
  ].join('\n'));

  return mod;
}

/** Each record the viewer may have, and the rows a list keeps for it. */
const CASES = [[FINISHED, OWN, 'finished: their own and nobody\'s'], [WAITING, EVERY, 'waiting on Finish: every row'], [null, EVERY, 'no record known: every row']];

test('meRecordKeeps, the one rule: every row until the record is finished, then the viewer\'s own and those with no owner', () => {
  for (const [record, kept, why] of CASES) {
    assert.deepEqual(names(ROWS.filter((w) => meRecordKeeps(record, w.owner))), kept, why);
  }
});

test('the Workspaces page keeps the viewer\'s own and unowned rows once finished, and every row before', async() => {
  const page = await pageComputed('pages/WorkspacesPage.vue', ['mineRows() {']);

  for (const [record, kept, why] of CASES) {
    page.meNow.record = record;
    // A preview App is not a workspace row whoever owns it: the existing rule still holds beside the new one.
    const self = {
      workspaces: [...ROWS, { name: 'share-x', owner: ME, app: 'preview' }], apps: [{ id: 'preview', workspace: false }, { id: 'lte-workspace', workspace: true }], heard: null, rowOf: (w) => w,
    };

    assert.deepEqual(names(page.computed.mineRows.call(self)), kept, why);
  }
});

test('the older Workspaces table (unrouted) lists and redirects to the viewer\'s own only', async() => {
  const page = await pageComputed('pages/Workspaces.vue', ['ownRows() {']);

  for (const [record, kept, why] of CASES) {
    page.meNow.record = record;
    assert.deepEqual(names(page.computed.ownRows.call({ rows: ROWS })), kept, why);
  }
  const source = read('pages/Workspaces.vue');

  assert.match(source, /:rows="ownRows"/, 'the table draws the kept rows');
  assert.match(source, /const going = asked \? null : \(this\.ownRows\.find\(\(row\) => row\.name === last\) \|\| this\.ownRows\[0\]\);/, 'and never lands on someone else\'s');
});

test('the sidebar\'s workspace rows keep the viewer\'s own and unowned rows once finished', async() => {
  const page = await pageComputed('components/DevSidebar.vue', ['roleGroups() {']);

  for (const [record, kept, why] of CASES) {
    page.meNow.record = record;
    const self = {
      apps: [], workspaces: ROWS, search: '', hits: () => true, rolesIn: (rows) => [{ id: 'all', rows }],
    };

    assert.deepEqual(names(page.computed.roleGroups.call(self)[0].rows), kept, why);
  }
});

test('the Tools page lists the tools of the viewer\'s own and unowned workspaces once finished; the in-use count stays the cluster\'s', async() => {
  const page = await pageComputed('pages/Tools.vue', ['tools() {', 'workspaceOwners() {'], [
    'const TOOL_ORDER = [\'storybook\'];',
    'const TOOLS = { storybook: { label: \'Storybook\', icon: \'\', what: \'\', multitenant: true } };',
    'const START_COMMANDS = {};',
    'const TOOL_LIMIT_PLURALS = {};',
    'const DEFAULT_PER_PERSON_LIMITS = {};',
    'const toolLimit = () => 5;',
  ].join('\n'));
  // A tool held by a workspace the list does not name has no owner known: kept, as a row with no owner is.
  const running = [...EVERY, 'lte-unlisted'].map((workspace) => ({ kind: 'storybook', workspace, running: true }));

  page.registrarState.list = { workspaces: ROWS };
  for (const [record, kept, why] of CASES) {
    page.meNow.record = record;
    const self = { running };

    self.workspaceOwners = page.computed.workspaceOwners.call(self);
    const [storybook] = page.computed.tools.call(self);

    assert.deepEqual(storybook.instances.map((i) => i.workspace), [...kept, 'lte-unlisted'], why);
    assert.equal(storybook.inUse, kept.length + 1, 'P4.4: inUse counts the viewer\'s own instances against the per-person limit');
  }
  // What it reads before it draws: the list (for the owners) and GET /me, with the tools.
  assert.match(read('pages/Tools.vue'), /await Promise\.all\(\[\s*this\.sources\.allTools\(\),[\s\S]{0,120}listAllWorkspaces\(\)\.catch\(\(\) => \[\]\),\s*readMe\(\)\.catch\(\(\) => null\),?\s*\]\)/);
});

// ── My Work: the list the widgets read, Next up and First steps ─────────────────────────────────

/**
 * home/home-data.ts, with first-steps.ts beside it, their imports replaced: `vue`'s watch and the registrar's topic
 * recorded rather than run, GET /me and the list from `it`.
 */
async function homeRig(record, list = ROWS) {
  const n = ++loads;
  const it = {
    meNow: { record, known: true }, list, vueWatches: [], topics: [], meReads: 0, patched: [], stopped: 0,
  };

  globalThis[`muP2Lists${ n }`] = it;
  const sub = path.join(dir, `home-${ n }`);

  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, 'vue.mjs'), `
const it = globalThis.muP2Lists${ n };
export const reactive = (o) => o;
export const watch = (get, fn) => { it.vueWatches.push({ get, fn }); return () => { it.stopped++; }; };
`);
  fs.writeFileSync(path.join(sub, 'events.mjs'), `
const it = globalThis.muP2Lists${ n };
export const watch = (topic, take) => { it.topics.push({ topic, take }); return () => { it.stopped++; }; };
`);
  fs.writeFileSync(path.join(sub, 'rest.mjs'), `
const it = globalThis.muP2Lists${ n };
const none = () => () => {};
export const everyWhileShown = none;
export const readMyWorkQueue = async() => ({});
export const refreshMyWorkQueue = async() => ({});
export const watchMyWorkQueue = none;
export const issuesByNumberRead = async() => ({ issues: [], unreadable: 0 });
export const queueSyncing = () => false;
export const queueSyncRetry = () => false;
export const QUEUE_SYNC_RETRY_MS = 1;
export const QUEUE_SYNC_MAX_MS = 1;
export const listAllWorkspaces = async() => it.list;
export const takeRegistrar = (doc) => (doc && Array.isArray(doc.workspaces) ? doc.workspaces : null);
export const meNow = it.meNow;
export const readMe = async() => { it.meReads++; return it.meNow.record; };
export const listApps = async() => [];
export const readPrefs = async() => ({});
export const onPrefs = none;
export const DEFAULT_APP = 'lte-workspace';
export const DEFAULT_REPO = 'rancher/dashboard';
export const dependabotData = async() => ({});
export const whenAdminKnown = async() => true;
export const dependabotReviews = async() => ({});
export const refreshDependabotReview = async(r) => r;
export const listConversations = async() => [];
export const jiraQueue = async() => null;
export const watchJiraQueue = none;
export const watchSetup = none;
export const patchPrefs = async(ops) => { it.patched.push(ops); };
export const knownStatus = () => null;
export const workspaceStatuses = async() => ({});
export const pageVisit = () => ({ onVisit: (fn) => (fn(), () => {}) });
`);
  const real = {
    '../me-record.mjs': 'me-record.mjs', '../workspace-identity.mjs': 'workspace-identity.mjs', '../row-actions.mjs': 'row-actions.mjs', '../first-steps.mjs': 'first-steps.mjs',
  };
  const wire = (text) => text.replace(/from '([^']+)';/g, (all, from) => {
    if (from === 'vue') {
      return 'from \'./vue.mjs\';';
    }
    if (from === '../events') {
      return 'from \'./events.mjs\';';
    }
    if (from === './home-data') {
      return 'from \'./home-data.ts\';';
    }

    return real[from] ? `from ${ url(real[from]) };` : 'from \'./rest.mjs\';';
  });

  fs.writeFileSync(path.join(sub, 'home-data.ts'), wire(read('home/home-data.ts')));
  fs.writeFileSync(path.join(sub, 'first-steps.ts'), wire(read('home/first-steps.ts')));
  const home = await import(pathToFileURL(path.join(sub, 'home-data.ts')).href);
  const first = await import(pathToFileURL(path.join(sub, 'first-steps.ts')).href);

  return { it, ...home, ...first };
}

test('My Work\'s list (Next up, First steps, the Workspaces widget) keeps the viewer\'s own and unowned workspaces once finished, and every one before', async() => {
  for (const [record, kept, why] of CASES) {
    const rig = await homeRig(record);
    const release = rig.useSources(['workspaces']);

    await tick();
    assert.equal(rig.home.workspacesLoaded, true);
    assert.deepEqual(names(rig.home.workspaces), kept, why);
    assert.ok(rig.it.meReads >= 1, 'GET /me is asked for with the list');
    // A registrar frame is kept by the same rule.
    rig.it.topics.find((t) => t.topic === '/registrar').take({ workspaces: [...ROWS].reverse() });
    assert.deepEqual(names(rig.home.workspaces), [...kept].reverse(), `${ why }, from a frame`);
    release();
    assert.equal(rig.it.stopped, 2, 'the record\'s watch and the topic both stop with the source');
  }
  // The owner is carried on each row the widgets get.
  const rig = await homeRig(FINISHED);

  rig.useSources(['workspaces']);
  await tick();
  assert.deepEqual(rig.home.workspaces.map((w) => w.owner), [ME, '', '']);
  // The widget draws home.workspaces as they are (mixed with sharedWorkspaces in Phase 6); its count (widgets.ts) and Next up read the same list.
  assert.match(read('components/home/widgets/WorkspacesWidget.vue'), /const own = \(home\.workspaces \|\| \[\]\)\.map\(/);
  assert.match(read('home/widgets.ts'), /home\.workspaces\.filter\(/);
});

test('My Work\'s list follows GET /me: the rows drawn before its answer, then only the viewer\'s once it says Finish is done', async() => {
  const rig = await homeRig(null);

  rig.useSources(['workspaces']);
  await tick();
  assert.deepEqual(names(rig.home.workspaces), EVERY, 'not known yet: as today');
  rig.it.meNow.record = FINISHED;
  for (const w of rig.it.vueWatches) {
    assert.equal(w.get(), FINISHED, 'the watch reads GET /me\'s record');
    w.fn();
  }
  assert.deepEqual(names(rig.home.workspaces), OWN, 'the list as last listed, taken again');
});

test('Next up builds only from the viewer\'s own workspaces and their conversations once finished', async() => {
  const rig = await homeRig(FINISHED);

  rig.useSources(['workspaces']);
  await tick();
  const statuses = Object.fromEntries(EVERY.map((name) => [name, { kind: 'fix', stage: 'feedback', title: name }]));
  const asking = EVERY.map((workspace) => ({
    id: `c-${ workspace }`, workspace, state: 'input', changedAt: '2026-12-10T00:00:00Z',
  }));

  // As NextUpWidget calls them, with home.workspaces: someone else's workspace has no card, nor do its conversations.
  assert.deepEqual(workspaceItems({ statuses, workspaces: rig.home.workspaces }).map((i) => i.workspace), OWN);
  assert.deepEqual(agentItems(asking, { statuses, workspaces: rig.home.workspaces, workspacesLoaded: true }).map((i) => i.workspace), OWN);
  // Before Finish, everyone's, as today.
  const before = await homeRig(WAITING);

  before.useSources(['workspaces']);
  await tick();
  assert.deepEqual(workspaceItems({ statuses, workspaces: before.home.workspaces }).map((i) => i.workspace), EVERY);
});

test('next-up.mjs keeps the viewer\'s own rows by the same rule when given their record: a conversation\'s owner is its own, else its workspace\'s', () => {
  const statuses = Object.fromEntries(EVERY.map((name) => [name, { kind: 'fix', stage: 'feedback', title: name }]));
  const asking = EVERY.map((workspace) => ({
    id: `c-${ workspace }`, workspace, state: 'input', changedAt: '2026-12-10T00:00:00Z',
  }));
  // A drawer conversation stamped with someone else's owner, and one of the viewer's.
  const drawer = [{ id: 'd-them', state: 'input', owner: THEM, kind: 'drawer' }, { id: 'd-me', state: 'input', owner: ME, kind: 'drawer' }];
  const discussions = Object.fromEntries(asking.map((c) => [`rancher/dashboard#1:${ c.id }`, { session: c.id }]));

  for (const [viewer, kept, why] of CASES) {
    assert.deepEqual(workspaceItems({ statuses, workspaces: ROWS, viewer }).map((i) => i.workspace), kept, `workspaces, ${ why }`);
    assert.deepEqual(agentItems([...asking, ...drawer], {
      statuses, workspaces: ROWS, workspacesLoaded: true, viewer,
    }).map((i) => i.conversation), [...kept.map((w) => `c-${ w }`), ...(viewer === FINISHED ? ['d-me'] : ['d-them', 'd-me'])], `conversations, ${ why }`);
    assert.deepEqual(discussionItems(asking, { discussions, workspaces: ROWS, viewer }).map((i) => i.workspace), kept, `discussions, ${ why }`);
  }
  // A conversation stamped with its owner is read by it, whatever its workspace's row says.
  assert.deepEqual(agentItems([{ ...asking[0], owner: THEM }], { workspaces: ROWS, workspacesLoaded: true, viewer: FINISHED }), []);
  // "Your review" and the threads compare with the login the caller passes, the viewer's own queue's (home.queue.work.login).
  assert.doesNotMatch(read('next-up.mjs'), /queue\.(work\.)?login|queueLogin/);
});

test('First steps start for a viewer whose only workspace is someone else\'s, once finished, and not before', async() => {
  const finished = await homeRig(FINISHED, [ROWS[1]]);

  finished.useSources(['workspaces']);
  await tick();
  finished.home.prefs = {};
  await finished.startFirstStepsIfNew();
  assert.equal(finished.it.patched.length, 1, 'no workspace of theirs: the list starts');
  const waiting = await homeRig(WAITING, [ROWS[1]]);

  waiting.useSources(['workspaces']);
  await tick();
  waiting.home.prefs = {};
  await waiting.startFirstStepsIfNew();
  assert.deepEqual(waiting.it.patched, [], 'before Finish the workspace counts, as today');
});

// ── Someone else's workspace ────────────────────────────────────────────────────────────────────

/** The top-level branches of a template (`v-if` / `v-else-if` / `v-else`), and which one a scope draws. */
function branchOf(source, scope) {
  const template = source.slice(source.indexOf('<template>') + '<template>'.length, source.lastIndexOf('</template>')).replace(/<!--[\s\S]*?-->/g, '');
  const tops = template.split(/\n(?= {2}<[A-Za-z])/).filter((part) => /^\s*<[A-Za-z]/.test(part));

  for (const part of tops) {
    // The element's own opening tag: its first line when that closes it, else up to its `>` or `/>` at two spaces.
    const lines = part.replace(/^\n/, '').split('\n');
    const close = /\/?>\s*$/.test(lines[0]) ? 0 : lines.findIndex((line) => /^ {2}\/?>$/.test(line));
    const opening = lines.slice(0, close + 1).join('\n');
    const [, cond] = /\bv-(?:if|else-if)="([^"]*)"/.exec(opening) || [null, null];

    if (cond === null && !/\bv-else\b/.test(opening)) {
      continue;
    }
    // eslint-disable-next-line no-new-func
    const drawn = cond === null || new Function(...Object.keys(scope), `return (${ cond });`)(...Object.values(scope));

    if (drawn) {
      return { tag: /<([A-Za-z]+)/.exec(part)[1], testid: /data-testid="([^"]+)"/.exec(part)?.[1] || '', text: part };
    }
  }

  return null;
}

test('the workspace page: someone else\'s, once finished, is "You can\'t open this workspace"; `?workspace-preview=not-yours` draws it over any', async() => {
  const page = await load([
    `import { meRecordKeeps } from ${ url('me-record.mjs') };`,
    'export const meNow = { record: null };',
    'const NOT_YOURS_PREVIEW = \'not-yours\';',
    `export const computed = {\n${ memberOf('pages/WorkspaceDetail.vue', 'notYours() {') }};`,
  ].join('\n'));
  const notYours = (owner, query = {}) => page.computed.notYours.call({ owner, $route: { query } });

  page.meNow.record = FINISHED;
  assert.equal(notYours(THEM), true);
  assert.equal(notYours(ME), false);
  assert.equal(notYours(''), false, 'nobody\'s is anybody\'s to open, as dev-api\'s guard lets it');
  assert.equal(notYours(ME, { 'workspace-preview': 'not-yours' }), true, 'the preview');
  assert.equal(notYours(ME, { 'workspace-preview': 'other' }), false);
  for (const record of [WAITING, null]) {
    page.meNow.record = record;
    assert.equal(notYours(THEM), false, 'before Finish, today\'s page');
  }
  // Drawn: the one state, with the review's words, before anything else of the page.
  const source = read('pages/WorkspaceDetail.vue');
  const scope = {
    $fetchState: { pending: false }, linkedPr: null, workspace: { name: 'lte-theirs' }, restarting: false, startInput: null, notYours: true,
  };
  const drawn = branchOf(source, scope);

  assert.equal(drawn.testid, 'workspace-cant-open');
  assert.match(drawn.text, /icon="icon-folder"\n\s+title="You can't open this workspace"\n\s+description="It isn't here, or it isn't yours\."/);
  assert.match(drawn.text, /<UiSplitButton\n\s+variant="primary"\n\s+:options="\[\{ id: 'workspaces', label: 'Go to your workspaces', icon: 'icon-folder' \}\]"[\s\S]*@pick="goToWorkspaces"\n\s+>\n\s+Go to your workspaces\n/);
  assert.equal(branchOf(source, { ...scope, notYours: false }).tag, 'Stack', 'their own: the page');
  // The modal hosts this page (embedded), so the state is drawn there too.
  assert.match(read('components/WorkspaceModal.vue'), /<WorkspaceDetail\n\s+v-if="name"\n\s+:name="name"\n\s+:link="link"\n\s+embedded\n\s+\/>/);
});

test('the workspace page reads, polls and starts nothing of someone else\'s, and a start waiting on the visit is called off', async() => {
  const refresh = memberOf('pages/WorkspaceDetail.vue', 'async refresh({ quick = false } = {}) {');
  const calls = [];
  const mod = await load([
    'export const stubs = {};',
    'const getWorkspace = (...a) => { stubs.calls.push(\'getWorkspace\'); return null; };',
    'const workspaceInstance = async() => { stubs.calls.push(\'workspaceInstance\'); return null; };',
    'const appsPlusAvailable = () => true;',
    'const workspaceLookupRefused = () => true;',
    'const setWorkspaceRunning = async() => { stubs.calls.push(\'start\'); };',
    'const setCluster = () => {};',
    `export const methods = {\n${ refresh }};`,
    `export const watch = {\n${ memberOf('pages/WorkspaceDetail.vue', 'notYours(on) {') }};`,
  ].join('\n'));

  mod.stubs.calls = calls;
  const page = {
    wsName: 'lte-theirs', $store: {}, workspace: { name: 'lte-theirs', state: 'stopped' }, restarting: true, clusterGone: false, notYours: true, polled: false,
    resolveCluster: async() => { calls.push('resolveCluster'); },
    pollWhileStarting: () => { page.polled = true; },
  };

  await mod.methods.refresh.call(page);
  assert.deepEqual(calls, ['resolveCluster'], 'only its Installation, which says whose it is: not its namespace, its pod or its start');
  assert.equal(page.workspace, null);
  assert.equal(page.restarting, false);
  assert.equal(page.polled, false);
  // Found to be someone else's while a start waits on the person's first press: called off.
  let cancelled = 0;
  const open = { startWait: () => { cancelled++; }, workspace: { name: 'lte-theirs', state: 'stopped' } };

  mod.watch.notYours.call(open, true);
  assert.equal(cancelled, 1);
  assert.equal(open.startWait, null);
  assert.equal(open.workspace, null);
  // Its owner is learned from its Installation's label and from its row in the list.
  const source = read('pages/WorkspaceDetail.vue');

  assert.match(memberOf('pages/WorkspaceDetail.vue', 'async resolveCluster() {'), /this\.owner = instance\?\.metadata\?\.labels\?\.\[LABEL_OWNER\] \|\| this\.owner;/);
  assert.match(source, /if \(listed\?\.owner\) \{\n\s+this\.owner = listed\.owner;/);
  assert.match(source, /async fetch\(\) \{\n[^\n]*\n\s+await readMe\(\)\.catch\(\(\) => null\);\n\s+await this\.refresh\(\);/, 'GET /me is known before the first read');
});

// ── Notes ───────────────────────────────────────────────────────────────────────────────────────

/**
 * NoteView's script, as it ships, with its imports replaced: `getNote` answers the read, and the store's writes and
 * the router's pushes are recorded. The save's 800 ms wait is made 0 so a test can wait for it.
 */
async function noteRig({ getNote, query = {}, noteId = 'n1' }) {
  const n = ++loads;
  const it = {
    created: [], updated: [], pushed: [], mounted: [], getNote, props: { noteId },
    route: {
      value: {
        path: `/dev/c/_/strata/note/${ noteId }`, params: { id: noteId }, query, hash: '',
      },
    },
  };

  globalThis[`muP2Note${ n }`] = it;
  const source = read('components/strata/NoteView.vue');
  const script = source.slice(source.indexOf('<script setup lang="ts">') + '<script setup lang="ts">'.length, source.indexOf('</script>'));
  const stubs = `
const it = globalThis.muP2Note${ n };
const ref = (value: any) => ({ value });
const onMounted = (fn: any) => { it.mounted.push(fn); };
const onBeforeUnmount = () => {};
const watch = () => {};
const nextTick = (fn: any) => fn();
const useHostRoute = () => it.route;
const useHostRouter = () => ({ push: (to: any) => { it.pushed.push(to); } });
const useNotesStore = () => ({
  upsert() {},
  createNote: async(note: any) => { it.created.push(note); return note; },
  updateNote: async(id: string, data: any) => { it.updated.push([id, data]); },
});
const loadStrata = async() => {};
const strataProblem = { value: '' };
const NO_SUCH_NOTE = 'No such note.';
const api = { getNote: (id: string) => it.getNote(id) };
const DEV_PRODUCT = 'dev'; const BLANK_CLUSTER = '_'; const STRATA_ROUTE = 'dev-strata';
`;
  const body = script
    .replace(/^import[\s\S]*?from '[^']+';\n/gm, '')
    .replace('const props = defineProps<{ noteId: string }>();', 'const props = it.props;')
    .replace('saveTimer = setTimeout(save, 800);', 'saveTimer = setTimeout(save, 0);');

  assert.doesNotMatch(body, /^import /m, 'every import replaced');
  const mod = await load(`${ stubs }\n${ body }\nexport { load, save, scheduleAutoSave, ensureCreated, toggleNoteLabel, handleTogglePin, title, content, loaded, isNew, cantOpen, unreadable };\n`, 'ts');

  return { it, ...mod };
}

const noSuchNote = () => Promise.reject(Object.assign(new Error('No such note.'), { status: 404 }));

test('an unknown note id without `new=1` draws "You can\'t open this note", and nothing typed, labeled or pinned creates it', async() => {
  const rig = await noteRig({ getNote: noSuchNote });

  await rig.load();
  assert.equal(rig.cantOpen.value, true);
  assert.equal(rig.isNew.value, false);
  assert.equal(rig.loaded.value, false, 'no editor is drawn');
  rig.title.value = 'typed';
  rig.scheduleAutoSave();
  await rig.ensureCreated();
  await tick();
  assert.deepEqual(rig.it.created, [], 'no note is made under the address\'s id');
  assert.deepEqual(rig.it.updated, []);
  assert.deepEqual(rig.it.pushed, []);
  // Drawn: the state, with the review's words, before the error's Try again.
  const source = read('components/strata/NoteView.vue');
  const drawn = branchOf(source, { loaded: false, cantOpen: true, unreadable: '' });

  assert.equal(drawn.testid, 'strata-note-cant-open');
  assert.match(drawn.text, /icon="icon-file"\n\s+title="You can't open this note"\n\s+description="It isn't here, or it isn't yours\."/);
  assert.match(drawn.text, /:options="\[\{ id: 'notes', label: 'Go to your notes', icon: 'icon-file' \}\]"[\s\S]*@pick="goToNotes"\n\s+>\n\s+Go to your notes\n/);
  // dev-api not answering keeps "The note could not be read" with Try again, and never the blank editor.
  const down = await noteRig({ getNote: () => Promise.reject(Object.assign(new Error('HTTP 503'), { status: 503 })), query: { new: '1' } });

  await down.load();
  assert.deepEqual([down.unreadable.value, down.cantOpen.value, down.isNew.value, down.loaded.value], ['HTTP 503', false, false, false]);
  assert.equal(branchOf(source, { loaded: false, cantOpen: false, unreadable: 'HTTP 503' }).testid, 'strata-note-unreadable');
  // A note that is there opens whatever the address says.
  const there = await noteRig({ getNote: async() => ({ title: 't', content: 'c', label_ids: [], pinned: 0 }) });

  await there.load();
  assert.deepEqual([there.cantOpen.value, there.isNew.value, there.loaded.value], [false, false, true]);
});

test('New note\'s address asks for a new one; the first save makes it and takes `new=1` off the address, keeping `hl`', async() => {
  // Strata.vue: New note opens an id nothing has, with `new=1`; any other note opens without it.
  const strata = read('pages/Strata.vue');
  const pages = await load([
    'export const pushed: any[] = [];',
    'const router = { push: (to: any) => { pushed.push(to); } };',
    'const crypto = { randomUUID: () => \'n-new\' };',
    'const DEV_PRODUCT = \'dev\'; const BLANK_CLUSTER = \'_\'; const STRATA_NOTE_ROUTE = \'dev-strata-note\';',
    sliceOf(strata, 'function openNote('),
    sliceOf(strata, 'function newNote() {'),
    'export { openNote, newNote };',
  ].join('\n'), 'ts');

  pages.newNote();
  pages.openNote('n-old');
  assert.deepEqual(pages.pushed.map((to) => [to.params.id, to.query]), [['n-new', { new: '1' }], ['n-old', {}]]);

  const rig = await noteRig({ getNote: noSuchNote, query: { new: '1', hl: 'p:1.0.0' } });

  await rig.load();
  assert.deepEqual([rig.cantOpen.value, rig.isNew.value, rig.loaded.value], [false, true, true], 'the blank editor');
  rig.title.value = 'First';
  rig.scheduleAutoSave();
  await tick();
  assert.deepEqual(rig.it.created.map((note) => [note.id, note.title]), [['n1', 'First']]);
  assert.deepEqual(rig.it.pushed, [{
    path: '/dev/c/_/strata/note/n1', query: { hl: 'p:1.0.0' }, hash: '', replace: true,
  }], 'replaced in place, `new=1` gone, the rest kept');
  // The next save is an update, and the address is left alone.
  rig.it.route.value = { ...rig.it.route.value, query: { hl: 'p:1.0.0' } };
  rig.title.value = 'Second';
  await rig.save();
  assert.deepEqual(rig.it.updated.map(([id, data]) => [id, data.title]), [['n1', 'Second']]);
  assert.equal(rig.it.pushed.length, 1);
  // The person went on before the first save came back: the address they are at now is not touched.
  const gone = await noteRig({ getNote: noSuchNote, query: { new: '1' } });

  await gone.load();
  gone.it.route.value = { path: '/dev/c/_/strata', params: {}, query: {}, hash: '' };
  await gone.handleTogglePin().catch(() => {});
  assert.equal(gone.it.created.length, 1);
  assert.deepEqual(gone.it.pushed, []);
});

// ── Labels ──────────────────────────────────────────────────────────────────────────────────────

test('an unknown label id draws "You can\'t open this label", whose one way on goes to the notes', async() => {
  const n = ++loads;
  const it = { pushed: [], mounted: [], labels: [{ id: 'l1', name: 'work', color: '#60a5fa' }] };

  globalThis[`muP2Label${ n }`] = it;
  const source = read('components/strata/LabelView.vue');
  const script = source.slice(source.indexOf('<script setup lang="ts">') + '<script setup lang="ts">'.length, source.indexOf('</script>'));
  const body = script
    .replace(/^import[\s\S]*?from '[^']+';\n/gm, '')
    .replace('const props = defineProps<{ labelId: string }>();', 'const props = it.props;');
  const view = async(labelId) => {
    it.props = { labelId };
    it.mounted = [];

    return load([
      `const it = globalThis.muP2Label${ n };`,
      'const ref = (value: any) => ({ value });',
      'const computed = (get: any) => ({ get value() { return get(); } });',
      'const watch = () => {};',
      'const onMounted = (fn: any) => { it.mounted.push(fn); };',
      'const useHostRouter = () => ({ push: (to: any) => { it.pushed.push(to); } });',
      'const theLabels = { loaded: true, getLabelById: (id: string) => it.labels.find((l: any) => l.id === id) };',
      'const useLabelsStore = () => theLabels;',
      'const loadStrata = async() => {};',
      'const strataProblem = { value: \'\' };',
      'const DEV_PRODUCT = \'dev\'; const BLANK_CLUSTER = \'_\'; const STRATA_ROUTE = \'dev-strata\';',
      body,
      'export { label, loaded, labelsStore, goToNotes };',
    ].join('\n'), 'ts');
  };
  const unknown = await view('l-unknown');

  await it.mounted[0]();
  const drawn = branchOf(source, { loaded: unknown.loaded.value, labelsStore: unknown.labelsStore, label: unknown.label.value });

  assert.equal(drawn.testid, 'strata-label-cant-open');
  assert.match(drawn.text, /icon="icon-tag-alt"\n\s+title="You can't open this label"\n\s+description="It isn't here, or it isn't yours\."/);
  assert.match(drawn.text, /<UiSplitButton\n\s+variant="primary"\n\s+:options="\[\{ id: 'notes', label: 'Go to your notes', icon: 'icon-file' \}\]"\n\s+label="Go to your notes"[\s\S]*@pick="goToNotes"\n\s+>\n\s+Go to your notes\n/);
  assert.doesNotMatch(source, /There is no such label/);
  unknown.goToNotes();
  assert.deepEqual(it.pushed, [{ name: 'dev-strata', params: { product: 'dev', cluster: '_' } }]);
  // A label of the viewer's is its page; labels that could not be read keep their Try again.
  const known = await view('l1');

  await it.mounted[0]();
  assert.equal(branchOf(source, { loaded: known.loaded.value, labelsStore: known.labelsStore, label: known.label.value }).testid, 'strata-label');
  assert.equal(branchOf(source, { loaded: true, labelsStore: { loaded: false }, label: undefined }).testid, 'strata-label-unreadable');
});
