// The bell had two kinds of buttons (Q39): two words at the left for most notices, a filled split button at the right for
// the version and for a broken hook. Every notice has one outlined split button at the right now, its Dismiss in the
// caret, filled only when it is Blocking. The panel, the row and the split button are the real ones.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, click, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';
import * as items from '../inbox-items.mjs';
import { hookUpgradeInboxItems } from '../hooks/ui-state.mjs';

const { h } = Vue;
const none = () => undefined;
// The caret's menu, open: what is tested is what is in it.
const SMenu = {
  props: { items: Array }, emits: ['select'],
  render() {
    return h('ul', this.items.map((row) => (row.id ? h('li', { onClick: () => this.$emit('select', row.id) }, row.label) : h('hr'))));
  },
};
const SplitButton = compile('components/SplitButton.vue', { SMenu, behindDialog: () => false, modalStack: Vue.reactive({ dialogs: 0 }) });
const UiNoticeRow = compile('ui/base/UiNoticeRow.vue', { SplitButton });
const item = (id, group, more = {}) => ({
  id, group, title: `About ${ id }.`, action: null, at: '', fp: id, dismissible: group !== 'blocking', ...more,
});
const version = (more) => item('dev-version', 'fyi', { menu: [], declineInCaret: true, ...more });
let view = null;

afterEach(() => {
  view?.unmount();
  view = null;
  window.history.replaceState(null, '', '/');
});

/** The panel with these items, and what its presses came to. */
async function panel(shown, dismissed = [], run = null) {
  const did = [];
  const note = (what) => async(...args) => {
    did.push([what, ...args.map((a) => a?.id || a).filter((a) => typeof a === 'string')]);

    return what === 'run';
  };
  const Panel = compile('components/InboxPanel.vue', {
    ...Object.fromEntries(['Box', 'Row', 'Spacer', 'Stack', 'UiIconButton', 'UiList', 'UiText'].map((name) => [name, stub(name)])),
    ...items,
    UiHeading:         { methods: { focus: () => true }, render: () => h('h2') },
    UiNoticeRow,
    inboxState:        Vue.reactive({ view: { shown, dismissed }, focusId: '' }),
    closeInbox:        async() => {},
    dismissInboxItem:  note('dismiss'),
    restoreInboxItem:  note('restore'),
    runInboxAction:    run || note('run'),
    runVersionAction:  note('version'),
    updatesView:       () => 0,
    updates:           Vue.reactive({ busy: '' }),
    openHooksWorkspaceFor: note('hook'),
    subscribeNow:      () => none,
    DEV_PRODUCT: 'dev', BLANK_CLUSTER: '_', HOOKS_ROUTE: 'hooks', TOOLS_ROUTE: 'tools', WORKSPACES_ROUTE: 'workspaces',
  });

  view = mount(() => h(Panel));
  await flush();

  return did;
}

const row = (id) => view.host.querySelector(`[data-inbox-item="${ id }"]`);
const face = (id) => row(id).querySelector('.split-btn__main');
/** A notice's button as it is drawn: its look, its face and its caret's rows, a divider as "–". */
const button = (id) => {
  const main = face(id);

  assert.equal(row(id).querySelector('.ui-notice-row__actions'), null, 'no words at the left');

  return main && [
    /split-btn__(primary|secondary)/.exec(main.className)[1], main.textContent.trim(),
    ...[...row(id).querySelectorAll('ul > *')].map((el) => (el.tagName === 'HR' ? '–' : el.textContent)),
  ];
};
const press = async(id, label) => {
  click(label ? [...row(id).querySelectorAll('li')].find((li) => li.textContent === label) : face(id));
  await flush();
};

test('every notice has one outlined button, with Dismiss in its caret, and a Blocking one is filled', async() => {
  const [hook] = hookUpgradeInboxItems({ hooks: [{ id: 'notes', kind: 'page', title: 'Notes', version: 3 }], statuses: { notes: { state: 'failed', reason: 'unstable-removed' } } }, '0.0.1');

  assert.ok(hook?.hookUpgrade, 'a hook that a release broke is one of them');
  await panel([
    item('service', 'blocking', { action: { id: 'retry', label: 'Try again' } }),
    item('vpn', 'needs', { action: { id: 'vpn', label: 'Log in' } }),
    { ...hook, id: 'broken' },
    item('told', 'fyi'),
    version({ action: { id: 'update', label: 'Update' }, menu: [{ id: 'changed', label: 'What changed' }, { divider: true }, { id: 'dismiss', label: 'Not now' }] }),
  ]);
  assert.deepEqual(button('service'), ['primary', 'Try again']);
  assert.deepEqual(button('vpn'), ['secondary', 'Log in', 'Dismiss']);
  assert.deepEqual(button('broken'), ['secondary', hook.action.label, ...hook.menu.map((r) => r.label)]);
  assert.deepEqual(button('told'), ['secondary', 'Dismiss']);
  assert.deepEqual(button('dev-version'), ['secondary', 'Update', 'What changed', '–', 'Not now']);
  // Eight Dismiss buttons with one name would be eight times the same to a screen reader.
  assert.equal(face('told').getAttribute('aria-label'), 'Dismiss: About told.');
});

test('a version notice that can be dismissed has a Dismiss, and one with nothing to press has no button', async() => {
  await panel([version({ action: { id: 'copy-member-first', label: 'Copy a note' } })]);
  assert.deepEqual(button('dev-version'), ['secondary', 'Copy a note', 'Dismiss']);
  view.unmount();
  await panel([version({ dismissible: false, spinner: true })]);
  assert.equal(button('dev-version'), null);
});

test('each press goes the road of its own kind of notice', async() => {
  const did = await panel([
    item('vpn', 'needs', { action: { id: 'vpn', label: 'Log in' } }),
    item('told', 'fyi'),
    item('broken', 'needs', { hookUpgrade: true, hookId: 'notes', action: { id: 'fix-agent', label: 'Fix it' }, menu: [{ id: 'dismiss', label: 'Dismiss' }] }),
    version({ action: { id: 'update', label: 'Update' }, menu: [{ id: 'dismiss', label: 'Not now' }] }),
  ]);

  await press('vpn');
  await press('vpn', 'Dismiss');
  await press('told');
  await press('broken', 'Dismiss');
  await press('broken');
  await press('dev-version');
  await press('dev-version', 'Not now');
  assert.deepEqual(did, [
    ['run', 'vpn'], ['dismiss', 'vpn'], ['dismiss', 'told'], ['dismiss', 'broken'], ['hook', 'notes'], ['version', 'update', 'update'], ['version', 'dismiss', 'dismiss'],
  ]);
});

test('what a press came to is red only when it is known to have failed', async() => {
  const retried = 'Tried again. If it worked, this goes away within two minutes.';
  const retry = { action: { id: 'retry', label: 'Try again' } };
  const said = (id) => [...row(id).querySelectorAll('[role="alert"], [role="status"]')].map((el) => [el.getAttribute('role'), el.getAttribute('tone'), el.textContent.trim()]);

  await panel([item('rules', 'blocking', { ...retry, retried }), item('service', 'blocking', retry)], [], async({ id }) => {
    throw new Error(id === 'rules' ? retried : 'Still not working.');
  });
  assert.deepEqual(said('rules'), []);
  await press('rules');
  await press('service');
  assert.deepEqual(said('rules'), [['status', 'muted', retried]]);
  assert.deepEqual(said('service'), [['alert', 'error', 'Still not working.']]);
});

test('a preview of a version notice does nothing on any press, the Dismiss it now has included', async() => {
  const did = await panel([version({ action: { id: 'copy-member-first', label: 'Copy a note' } })]);

  window.history.replaceState(null, '', '/?update=member-first');
  globalThis.URLSearchParams ||= window.URLSearchParams;
  await press('dev-version');
  await press('dev-version', 'Dismiss');
  assert.deepEqual(did, []);
});

test('a notice that opens its notes says whether they are open, and a dismissed one has Restore as its button', async() => {
  const did = await panel([item('news', 'fyi', { notes: 'All of it.', action: { id: 'notes', label: 'Read more' } })], [item('old', 'fyi')]);

  assert.equal(face('news').getAttribute('aria-expanded'), 'false');
  await press('news');
  assert.equal(face('news').getAttribute('aria-expanded'), 'true');
  assert.match(row('news').textContent, /All of it\./);
  const shown = [...view.host.querySelectorAll('.ui-notice-row__action')].find((el) => /Show dismissed \(1\)/.test(el.textContent));

  assert.ok(shown, 'the list\'s own footer is no notice: it stays a word');
  click(shown);
  await flush();
  const restore = view.host.querySelector('[data-testid="dev-inbox-dismissed-old"] .split-btn__main');

  assert.equal(restore.textContent.trim(), 'Restore');
  click(restore);
  assert.deepEqual(did, [['restore', 'old']]);
});
