// The Workspaces page's filter: a field and its pickers, which read and write the field's own words. On a phone they were
// five controls over the first row, and are one Filter button beside the field.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compile, flush, mount, stub, Vue } from './sfc-mount-rig.mjs';
import { viewChoice, withViewChoice } from '../workbench-views.mjs';
import { nextUpRepoId, nextUpRepoLabel } from '../next-up-filter.mjs';
import { ownerHue } from '../next-up-refs.mjs';
import { ROLES } from '../workspace-roles.mjs';
import { RUN_STATES } from '../workspace-inventory.mjs';
import { workspaceOptions, workspaceRepoGroups, workspaceStateLabel } from '../workspace-filter.mjs';

const narrow = Vue.ref(false);
const UiPopover = {
  props:  { open: Boolean, sheet: Boolean, ariaLabel: String, anchor: null },
  render() {
    return this.open ? Vue.h('section', { 'aria-label': this.ariaLabel, 'data-sheet': String(this.sheet), 'data-under': this.anchor?.dataset.testid || '' }, this.$slots.default()) : null;
  },
};
const Bar = compile('components/WorkspacesFilterBar.vue', {
  ...Object.fromEntries(['Box', 'Divider', 'Row', 'Spacer', 'Stack', 'UiDot', 'UiIcon', 'UiSkeleton', 'UiText'].map((n) => [n, stub(n)])),
  ...Object.fromEntries(['UiButton', 'UiIconButton', 'UiInput', 'UiMenuItem'].map((n) => [n, stub(n, { tag: 'button' })])),
  UiPopover, NarrowMixin: { computed: { narrow: () => narrow.value } },
  viewChoice, withViewChoice, nextUpRepoId, nextUpRepoLabel, ownerHue, ROLES, workspaceRepoGroups, workspaceOptions, workspaceStateLabel,
});
const row = (repo, role, state) => ({ name: 'w', title: 'w', repo, role, run: { state } });
const rows = [row('acme/app', 'developer', 'running'), row('acme/app', 'reviewer', 'stopped'), row('acme/docs', 'developer', 'running')];

function bar(value = '', of = rows) {
  const said = Vue.ref(value);
  const at = mount(() => Vue.h(Bar, { modelValue: said.value, rows: of, 'onUpdate:modelValue': (v) => { said.value = v; } }));
  const q = (id) => at.host.querySelector(`[data-testid="dev-workspaces-${ id }"]`);

  return { ...at, said, q, press: async(id) => { q(id).click(); await flush(); }, words: (id) => q(id)?.textContent.replace(/\s+/g, ' ').trim() };
}

test('a wide page: a button per picker, one open at a time, each writing its term and saying what is chosen', async(t) => {
  narrow.value = false;
  const b = bar();

  t.after(() => b.unmount());
  assert.deepEqual(['repo', 'role', 'state'].map((id) => b.words(`${ id }-button`)), ['Repository', 'Role', 'State']);
  await b.press('role-button');
  assert.ok(b.q('role-picker'));
  await b.press('state-button');
  assert.deepEqual([!!b.q('role-picker'), !!b.q('state-picker')], [false, true]);
  assert.equal(b.host.querySelector('section').dataset.under, 'dev-workspaces-state-button');
  await b.press('state-paused');
  assert.equal(b.said.value, 'state:paused');
  assert.deepEqual([b.words('state-button'), b.q('state-picker')], [`State: ${ RUN_STATES.stopped.label }`, null]);
  await b.press('repo-button');
  await b.press('repo-owner-acme');
  assert.match(b.words('repo-button'), /^Repo: all of acme/);
  await b.press('state-button');
  await b.press('state-any');
  assert.doesNotMatch(b.said.value, /state:/);
  b.said.value = 'role:developer,reviewer';
  await flush();
  assert.equal(b.words('role-button'), 'Roles: 2');
});

test('a picker with one thing to choose is not drawn, unless something is chosen in it', async(t) => {
  narrow.value = false;
  const b = bar('', [rows[0], rows[0]]);

  t.after(() => b.unmount());
  assert.deepEqual(['repo', 'role', 'state'].map((id) => !!b.q(`${ id }-button`)), [false, false, false]);
  b.said.value = 'state:running';
  await flush();
  assert.deepEqual(['repo', 'role', 'state'].map((id) => !!b.q(`${ id }-button`)), [false, false, true]);
});

test('a phone: the field and one Filter button, whose sheet holds every picker', async(t) => {
  narrow.value = true;
  const b = bar();

  t.after(() => b.unmount());
  assert.deepEqual([b.words('filter-button'), !!b.q('repo-button'), b.q('search').getAttribute('placeholder')], ['Filter', false, 'Filter']);
  await b.press('filter-button');
  assert.deepEqual(['repo', 'role', 'state'].map((id) => !!b.q(`${ id }-picker`)), [true, true, true]);
  assert.equal(b.host.querySelector('section').dataset.sheet, 'true');
  await b.press('role-reviewer');
  assert.deepEqual([b.said.value, !!b.host.querySelector('section')], ['role:reviewer', false]);
  assert.match(b.q('filter-button').getAttribute('aria-label'), /Role: /, 'what is on, for a screen reader');
});
