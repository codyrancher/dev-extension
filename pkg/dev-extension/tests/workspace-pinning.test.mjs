// Workspace pinning: prefs schema, Pinned group partitioning/ordering, WorkspacesPage controls
// (desktop icon button + caret menu, mobile action sheet only), and WorkspacesWidget sorting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PREFS_PATCH_FIELDS, prefsPatchApply, prefsPatchCheck } from '../prefs-patch.mjs';
import { prefsFromStored } from '../prefs-of.mjs';
import { PINNED_GROUP, partitionPinned } from '../workspace-inventory.mjs';
import { page, mounted } from './workspaces-page-rig.mjs';
import { flush, click } from './sfc-mount-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('AC-1: pinnedWorkspaces is in PREFS_PATCH_FIELDS (list), supports add/remove, and survives prefsFromStored', () => {
  assert.equal(PREFS_PATCH_FIELDS.pinnedWorkspaces, 'list');
  assert.equal(prefsPatchCheck([{ op: 'add', path: 'pinnedWorkspaces', value: 'lte-foo' }]), '');
  assert.equal(prefsPatchCheck([{ op: 'remove', path: 'pinnedWorkspaces', value: 'lte-foo' }]), '');

  const added = prefsPatchApply({}, [{ op: 'add', path: 'pinnedWorkspaces', value: 'lte-foo' }, { op: 'add', path: 'pinnedWorkspaces', value: 'machine:dev' }]);

  assert.deepEqual(added.pinnedWorkspaces, ['lte-foo', 'machine:dev']);

  const removed = prefsPatchApply(added, [{ op: 'remove', path: 'pinnedWorkspaces', value: 'lte-foo' }]);

  assert.deepEqual(removed.pinnedWorkspaces, ['machine:dev']);

  // prefsFromStored filters non-strings and drops non-array shapes.
  assert.deepEqual(prefsFromStored({ pinnedWorkspaces: ['lte-a', 42, null, 'machine:b'] }).pinnedWorkspaces, ['lte-a', 'machine:b']);
  assert.equal(prefsFromStored({ pinnedWorkspaces: 'bad' }).pinnedWorkspaces, undefined);
});

test('AC-2: partitionPinned pulls matching rows into Pinned ordered by inventoryOrder and ignores deleted keys', () => {
  assert.deepEqual(PINNED_GROUP, { id: 'pinned', label: 'Pinned' });

  const rows = [
    { key: 'lte-rest', name: 'lte-rest', rank: 4, fresh: false, movedAt: 100 },
    { key: 'lte-needs', name: 'lte-needs', rank: 1, fresh: true, movedAt: 200 },
    { key: 'machine:dev', name: 'dev', rank: 2, fresh: false, movedAt: 300 },
    { key: 'lte-other', name: 'lte-other', rank: 1, fresh: false, movedAt: 500 },
  ];

  // Missing/deleted key 'lte-gone' is ignored cleanly; pinned rows sort by inventoryOrder (rank 1 before 2 before 4).
  const { pinned, rest } = partitionPinned(rows, ['lte-rest', 'machine:dev', 'lte-needs', 'lte-gone']);

  assert.deepEqual(pinned.map((r) => r.key), ['lte-needs', 'machine:dev', 'lte-rest']);
  assert.deepEqual(rest.map((r) => r.key), ['lte-other']);

  // Empty pin set leaves all rows in rest.
  const none = partitionPinned(rows, []);

  assert.deepEqual(none.pinned, []);
  assert.equal(none.rest.length, 4);
});

test('AC-2 & AC-3: WorkspacesPage pins/unpins via caret menu with icon-pin, shows icon-pin on Pinned group header, and has no standalone row pin button', async(t) => {
  const patches = [];
  const kept = new Map();
  const ws = (name, title) => ({ name, title, state: 'running', createdAt: '2027-01-01T00:00:00Z' });
  const { Page } = page({
    list: [ws('lte-alpha', 'Alpha'), ws('lte-beta', 'Beta')],
    over: {
      readPrefs:  async() => ({ pinnedWorkspaces: [] }),
      patchPrefs: async(ops) => {
        patches.push(ops);

        return {};
      },
      readKept:  (k) => kept.get(k) || '',
      writeKept: (k, v) => kept.set(k, v),
    },
  });

  const shown = mounted(Page);

  t.after(() => shown.unmount());
  await flush();

  // Initially no Pinned group, and no standalone row pin button beside Open.
  assert.equal(shown.host.querySelector('[data-testid="dev-workspaces-group-pinned"]'), null);
  assert.equal(shown.host.querySelector('[data-testid="dev-workspaces-pin-lte-alpha"]'), null, 'no standalone pin button beside Open');

  // Caret menu offers Pin to top with icon-pin.
  const alphaPin = shown.host.querySelector('[data-testid="dev-workspaces-actions-lte-alpha"] button[data-id="pin"]');

  assert.ok(alphaPin, 'unpinned row caret offers Pin to top');
  assert.equal(alphaPin.getAttribute('data-icon'), 'icon-pin', 'Pin to top carries icon-pin');

  // Clicking Pin to top moves Alpha into Pinned group at index 0 with accent icon-pin header, writes local fallback + patchPrefs.
  click(alphaPin);
  await flush();

  const pinnedGroup = shown.host.querySelector('[data-testid="dev-workspaces-group-pinned"]');

  assert.ok(pinnedGroup, 'Pinned group rendered after pinning');
  const headerIcon = pinnedGroup.querySelector('[data-stub="UiIcon"][name="icon-pin"]');

  assert.ok(headerIcon, 'Pinned group header renders accent icon-pin');
  assert.equal(headerIcon.getAttribute('tone'), 'accent');
  assert.ok(pinnedGroup.querySelector('[data-row="lte-alpha"]'), 'Alpha is in Pinned group');
  assert.equal(shown.host.querySelectorAll('[data-row="lte-alpha"]').length, 1, 'Alpha appears once (removed from regular group)');
  assert.deepEqual(patches[0], [{ op: 'add', path: 'pinnedWorkspaces', value: 'lte-alpha' }]);
  assert.deepEqual(JSON.parse(kept.get('pinned-workspaces')), ['lte-alpha']);

  // Caret menu now offers Unpin with icon-pin for Alpha and Pin to top for Beta.
  const alphaUnpin = shown.host.querySelector('[data-testid="dev-workspaces-actions-lte-alpha"] button[data-id="unpin"]');
  const betaPin = shown.host.querySelector('[data-testid="dev-workspaces-actions-lte-beta"] button[data-id="pin"]');

  assert.ok(alphaUnpin, 'pinned row caret offers Unpin');
  assert.equal(alphaUnpin.getAttribute('data-icon'), 'icon-pin', 'Unpin carries icon-pin');
  assert.ok(betaPin, 'unpinned row caret offers Pin to top');

  // Clicking Unpin in caret returns Alpha to its normal group and hides Pinned group.
  click(alphaUnpin);
  await flush();
  assert.equal(shown.host.querySelector('[data-testid="dev-workspaces-group-pinned"]'), null);
  assert.deepEqual(patches[1], [{ op: 'remove', path: 'pinnedWorkspaces', value: 'lte-alpha' }]);

  // Mobile (narrow): single full-width split button with Pin to top in action sheet.
  const mobile = mounted(page({ list: [ws('lte-alpha', 'Alpha')], narrow: true }).Page);

  t.after(() => mobile.unmount());
  await flush();
  assert.equal(mobile.host.querySelector('[data-testid="dev-workspaces-pin-lte-alpha"]'), null);
  assert.equal(mobile.host.querySelector('[data-testid="dev-workspaces-actions-lte-alpha"] button[data-id="pin"]')?.getAttribute('data-icon'), 'icon-pin');
});

test('AC-4: WorkspacesWidget sorts pinned workspaces above unpinned and shows icon-pin', () => {
  const widget = read('components/home/widgets/WorkspacesWidget.vue');

  assert.match(widget, /Number\(b\.pinned\) - Number\(a\.pinned\) \|\| b\.openedAt - a\.openedAt/);
  assert.match(widget, /<UiIcon\n\s+v-if="row\.pinned"\n\s+name="icon-pin"\n\s+size="xs"\n\s+tone="accent"\n\s+label="Pinned"\n\s+\/>/);
});
