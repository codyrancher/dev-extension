// Delete on the Workspaces page and on a workspace's own page says what only the workspace holds, as My Work's does
// (workspace-holds.mjs). The question is up at once and is read for once; its button waits for the answer a few seconds at
// most. The real question (components/ask.ts) in the real dialog (DevDialog.vue).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, click, compile, flush, read, stub,
} from './sfc-mount-rig.mjs';
import { mounted, page } from './workspaces-page-rig.mjs';
import { deleteQuestion } from '../workspace-inventory.mjs';
import { HOLDS_BUTTON_MS, questionCheckingHolds } from '../workspace-holds.mjs';

const { default: ask } = await import('../components/ask.ts');

const RcButton = {
  props: ['disabled'], expose: ['focus'], methods: { focus() {} }, render() { return Vue.h('button', { disabled: this.disabled }, this.$slots.default()); },
};
const UiDialog = compile('components/DevDialog.vue', { DevModal: stub('DevModal', { slots: ['footer'] }), RcButton, UiField: stub('UiField') });

const CHECKING = /^Checking for work that is not on GitHub… /;
const UNREAD = /^It could not be checked for work that is not on GitHub, which would be lost\. /;
const SAFE = /^All its work is on GitHub\. /;
const LOST = /^Deleting it loses work that is not on GitHub: 2 commits on sort and 1 uncommitted file\. /;
const lost = { known: true, changed: 1, stashed: 0, ahead: [{ branch: 'sort', commits: 2 }] };
const safe = { known: true, changed: 0, stashed: 0, ahead: [] };

/** What the dialog under `host` says, and whether its button can be pressed; null for no dialog. */
function dialog(host) {
  const at = host.querySelector('[data-stub="DevModal"]');
  const button = at?.querySelector('button');

  return at && {
    says: at.querySelector('.dev-dialog__message').textContent.trim(), button: button.textContent.trim(), held: button.disabled, spins: !!button.querySelector('.icon-spin'), box: at.querySelector('input'), yes: () => click(button),
  };
}

/** A read that a test answers when it wants to. */
function later() {
  const it = {};

  it.answer = new Promise((resolve, reject) => Object.assign(it, { say: resolve, fail: reject }));

  return it;
}

const me = { owner: 'u-alex', adopted: true };
const own = { name: 'lte-pr-9', title: 'Sort the list', repo: 'acme/app', state: 'running', replicas: 1, ready: 1, owner: 'u-alex' };
const theirs = { ...own, name: 'lte-issue-101', title: 'Menu stays open', owner: 'u-bo', ownerDisplayName: 'Bo Park' };

async function workspaces(t, options = {}) {
  const { Page, calls } = page({
    list: [own], me, ...options, over: { ask, UiDialog, knownStatus: (name) => (name === 'lte-pr-9' ? { pr: 9, links: [] } : null), statusLine: () => '', ...options.over },
  });
  const it = mounted(Page);

  t.after(() => it.unmount());
  await flush(12);

  return {
    ...it, calls,
    async pick(name, id) {
      click(it.host.querySelector(`[data-row="${ name }"] [data-id="${ id }"]`));
      await flush(12);
    },
    dialog: () => dialog(it.host),
  };
}

test('Workspaces: the question is up at once, its button waits for the one read, and says what would be lost', async(t) => {
  const read1 = later();
  const it = await workspaces(t, { holds: () => read1.answer });

  await it.pick('lte-pr-9', 'delete');
  assert.match(it.dialog().says, CHECKING);
  assert.deepEqual([it.dialog().held, it.dialog().spins], [true, true]);
  it.dialog().yes();
  await flush(12);
  assert.deepEqual(it.calls.deleted, [], 'a held button deletes nothing');

  read1.say(lost);
  await flush(12);
  assert.match(it.dialog().says, LOST);
  assert.match(it.dialog().says, /The PR and the conversations' transcripts stay\.$/);
  assert.deepEqual([it.dialog().button, it.dialog().held, it.dialog().spins], ['Delete anyway', false, false]);
  assert.deepEqual(it.calls.holds, [['lte-pr-9', { repo: 'acme/app', pr: 9 }]], 'read once, with its pull request');

  it.dialog().yes();
  await flush(12);
  assert.deepEqual(it.calls.deleted, [['lte-pr-9']]);
  assert.equal(it.dialog(), null);
});

test('Workspaces: all of it on GitHub is said, and a read that fails never says so', async(t) => {
  for (const [holds, says] of [[async() => safe, SAFE], [async() => ({ known: false }), UNREAD], [() => Promise.reject(new Error('no pod')), UNREAD]]) {
    const it = await workspaces(t, { holds });

    await it.pick('lte-pr-9', 'delete');
    assert.match(it.dialog().says, says);
    assert.deepEqual([it.dialog().button, it.dialog().held], ['Delete', false]);
  }
});

test('Workspaces: closed while it was being read, nothing is deleted and the question does not come back', async(t) => {
  const read1 = later();
  const it = await workspaces(t, { holds: () => read1.answer });

  await it.pick('lte-pr-9', 'delete');
  it.view.asking.answer(false);
  await flush(12);
  assert.equal(it.dialog(), null);
  read1.say(lost);
  await flush(12);
  assert.equal(it.dialog(), null);
  assert.deepEqual(it.calls.deleted, []);
});

test('Workspaces: an administrator deleting somebody else\'s hears it too, and what they typed meanwhile stays', async(t) => {
  const read1 = later();
  const it = await workspaces(t, { all: [own, theirs], holds: () => read1.answer });

  it.view.scope = 'all';
  await flush(12);
  await it.pick('lte-issue-101', 'admin-delete');
  assert.match(it.dialog().says, CHECKING);
  const { box } = it.dialog();

  box.value = 'It is not used';
  box.dispatchEvent(new window.Event('input'));
  read1.say(lost);
  await flush(12);
  assert.match(it.dialog().says, LOST);
  assert.match(it.dialog().says, /“Menu stays open” is deleted; its pull request and Bo's transcripts stay\. Bo sees that you deleted it, and why\.$/);
  assert.equal(it.dialog().button, 'Delete anyway');
  it.dialog().yes();
  await flush(12);
  assert.deepEqual(it.calls.deleted, [['lte-issue-101', 'It is not used']]);
  assert.equal(it.calls.holds.length, 1);
});

test('Workspaces: a start somebody else\'s is asked about without a check, and so is one that was never made', async(t) => {
  const paused = { ...theirs, state: 'stopped', replicas: 0, ready: 0 };
  const unmade = { ...own, name: 'lte-issue-104', title: 'Not made', state: 'creating', takenOut: true };
  const it = await workspaces(t, { list: [own, unmade], all: [own, unmade, paused] });

  await it.pick('lte-issue-104', 'delete');
  assert.deepEqual([it.dialog().says, it.dialog().held], [deleteQuestion('').message, false]);
  it.view.asking.answer(false);
  it.view.scope = 'all';
  await flush(12);
  await it.pick('lte-issue-101', 'admin-start');
  assert.match(it.dialog().says, /^“Menu stays open” starts again\./);
  assert.deepEqual(it.calls.holds, []);
});

/** The rail's own Delete, in a component that draws its question. */
function rail(holds) {
  const source = read('components/WorkspaceRail.vue');
  const at = source.indexOf('\n    async remove() {\n');
  const body = source.slice(at + 5, source.indexOf('\n    },\n', at) + 6);
  const calls = { deleted: [], holds: [], went: [] };
  const names = {
    deleteQuestion, questionCheckingHolds, DEV_PRODUCT: 'dev', BLANK_CLUSTER: '_', WORKSPACES_ROUTE: 'workspaces',
    deleteWorkspace: async(store, name) => calls.deleted.push(name),
    workspaceHolds:  (...of) => {
      calls.holds.push(of);

      return holds();
    },
  };
  const { remove } = new Function(...Object.keys(names), `return ({ ${ body } });`)(...Object.values(names));
  const host = document.createElement('div');
  const app = Vue.createApp({
    mixins:  [ask],
    data:    () => ({ title: 'Sort the list', workspace: { name: 'lte-pr-9' }, repo: 'acme/app', status: { pr: 9 }, embedded: true }),
    methods: { remove },
    render() {
      return this.asking && Vue.h(UiDialog, { ...this.asking.question, onConfirm: (text) => this.asking.answer(true, text), onCancel: () => this.asking.answer(false) });
    },
  }, { onDeleted: () => calls.went.push('closed') });

  document.body.appendChild(host);

  return { calls, view: app.mount(host), dialog: () => dialog(host), close: () => { app.unmount(); host.remove(); } };
}

test('a workspace\'s own page asks it in the same way', async(t) => {
  const read1 = later();
  const it = rail(() => read1.answer);

  t.after(it.close);
  it.view.remove();
  await flush(12);
  assert.match(it.dialog().says, CHECKING);
  assert.equal(it.dialog().held, true);
  read1.say(lost);
  await flush(12);
  assert.match(it.dialog().says, LOST);
  assert.deepEqual(it.calls.holds, [['lte-pr-9', { repo: 'acme/app', pr: 9 }]]);
  it.dialog().yes();
  await flush(12);
  assert.deepEqual([it.calls.deleted, it.calls.went], [['lte-pr-9'], ['closed']]);
});

// ── How long the button waits ──

test('no answer in a few seconds: the button is let go, says it could not be checked, and the answer is still put in', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const read1 = later();
  const said = [];
  let reads = 0;

  assert.ok(HOLDS_BUTTON_MS <= 5000, 'a few seconds');
  questionCheckingHolds(deleteQuestion('Sort the list'), () => {
    reads++;

    return read1.answer;
  }).check((more) => said.push(more.message));
  await flush();
  t.mock.timers.tick(HOLDS_BUTTON_MS - 1);
  assert.deepEqual(said, []);
  t.mock.timers.tick(1);
  assert.equal(said.length, 1);
  assert.match(said[0], UNREAD);
  read1.say(lost);
  await flush();
  assert.match(said[1], LOST);
  t.mock.timers.tick(60_000);
  assert.deepEqual([said.length, reads], [2, 1]);
});

test('an answer in time is the only thing said', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said = [];

  questionCheckingHolds(deleteQuestion('Sort the list'), async() => safe).check((more) => said.push(more.message));
  await flush();
  t.mock.timers.tick(60_000);
  assert.equal(said.length, 1);
  assert.match(said[0], SAFE);
});

test('a delete that failed keeps saying so when the read ends after it, and a second try takes it away', async() => {
  const shown = [];
  let say;
  const tries = [Promise.reject(new Error('timed out')), new Promise(() => {})];

  tries[0].catch(() => {});
  const page1 = Object.assign({ set asking(it) { shown.push(it.question); this.answer = it.answer; } }, ask.methods);

  page1.askQuestion({ title: 'Delete it?', check: (it) => { say = it; }, work: () => tries.shift(), failed: (e) => `It was not deleted: ${ e.message }` });
  assert.deepEqual(shown.at(-1), { title: 'Delete it?', busy: true });
  say({ message: 'It could not be checked.' });
  assert.deepEqual(shown.at(-1), { title: 'Delete it?', message: 'It could not be checked.', busy: false });
  page1.answer(true);
  assert.equal(shown.at(-1).busy, true);
  await flush();
  assert.equal(shown.at(-1).error, 'It was not deleted: timed out');
  say({ message: 'All its work is on GitHub.' });
  assert.deepEqual(shown.at(-1), { title: 'Delete it?', message: 'All its work is on GitHub.', busy: false, error: 'It was not deleted: timed out' });
  page1.answer(true);
  assert.deepEqual([shown.at(-1).busy, shown.at(-1).error], [true, undefined]);
  const drawn = shown.length;

  say({ message: 'Later still.' });
  assert.equal(shown.length, drawn, 'nothing is drawn over a delete on its way');
});
