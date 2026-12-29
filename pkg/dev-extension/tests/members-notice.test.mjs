// The Members sheet's two notices with something to press (components/MembersSheet.vue): "Add back" after somebody was
// removed, and "Try again" when the members could not be read. Neither was ever drawn before: the sheet gave UiNoticeRow
// its words under a name it does not have, so nobody had pressed them. And where the focus goes when a press has taken its
// own button away.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  click, compile, flush, mount, stub, Vue
} from './sfc-mount-rig.mjs';

const UiNoticeRow = compile('ui/base/UiNoticeRow.vue', { SplitButton: stub('SplitButton') });
const BO = {
  userId: 'u-bo', principalId: 'local://u-bo', displayName: 'Bo Park', login: 'bpark', role: 'collaborator', activeConversations: 2, bindings: [{ name: 'b-bo' }],
};
const kai = {
  userId: 'u-kai', principalId: 'local://u-kai', displayName: 'Kai Ito', login: 'kito', role: 'viewer', activeConversations: 0, bindings: [{ name: 'b-kai' }],
};

/** A field and a button as the real ones have them, to be focused. */
const UiCombobox = { inheritAttrs: false, render: () => Vue.h('div', [Vue.h('input', { 'data-testid': 'members-search' })]) };
const UiSplitButton = {
  props: ['testid'], inheritAttrs: false, render() {
    return Vue.h('div', [Vue.h('button', { 'data-testid': this.testid })]);
  },
};

/** The sheet over a project whose members its own writes change. `refuse` is what the next write is answered with. */
async function sheet(t, { unread = 0, bo = BO } = {}) {
  const project = { members: [kai, bo], unread, reads: 0, added: [], refuse: '', held: null };
  const api = {
    currentUserId: async() => 'u-me',
    listMembers:   async() => {
      project.reads++;
      if (project.unread-- > 0) {
        throw new Error('no');
      }

      return { projectId: 'local:p-1', backingNamespace: 'p-1-ns', members: project.members };
    },
    deleteMemberBinding: async({ bindingName }) => {
      if (project.refuse) {
        throw new Error(project.refuse);
      }
      project.members = project.members.filter((m) => m.bindings[0].name !== bindingName);
    },
    createMemberBinding: async(asked) => {
      project.added.push(asked);
      await project.held;
      if (project.refuse) {
        throw new Error(project.refuse);
      }
      project.members = [...project.members, bo];
    },
    searchMembers: async() => [], notifyMembers: async() => ({}), patchMemberBinding: async() => ({}),
  };
  const drawn = Object.fromEntries(['Row', 'Stack', 'UiField', 'UiInput', 'UiList', 'UiResultLine', 'UiSkeleton', 'UiStatusLine', 'UiText', 'UiDialog'].map((name) => [name, stub(name)]));
  const MembersSheet = compile('components/MembersSheet.vue', {
    ...api, ...drawn, UiCombobox, UiSplitButton, UiNoticeRow, UiModal: stub('UiModal', { slots: ['footer'] }), UiListRow: stub('UiListRow', { slots: ['title', 'meta', 'actions'] }), NarrowMixin: { data: () => ({ narrow: false }) },
  });
  const held = { sheet: null, changed: 0 };
  const page = mount(() => Vue.h(MembersSheet, { ref: (vm) => { held.sheet = vm; }, onChanged: () => { held.changed++; } }));

  t.after(() => page.unmount());
  await flush(8);
  const at = (testid) => page.host.querySelector(`[data-testid="${ testid }"]`);

  return {
    project,
    held,
    at,
    focused: () => document.activeElement?.dataset.testid || document.activeElement?.textContent.trim(),
    /** The button in a notice, by its words. */
    button: (testid, words) => [...(at(testid)?.querySelectorAll('button') || [])].find((b) => b.textContent.trim() === words),
    async remove() {
      await held.sheet.onRowAction(bo, 'remove');
      await held.sheet.confirmPendingDialog();
      await flush(8);
    },
  };
}

test('"Add back" gives the removed person the role they had, and the notice goes', async(t) => {
  const page = await sheet(t);

  await page.remove();
  assert.equal(page.at('member-row-u-bo'), null);
  assert.match(page.at('members-removed-notice').textContent, /Bo Park was removed\. Their 2 conversations in your workspaces ended\./);
  let let_go;

  page.project.held = new Promise((resolve) => { let_go = resolve; });
  click(page.button('members-removed-notice', 'Add back'));
  await flush();
  assert.equal(page.button('members-removed-notice', 'Add back').disabled, true, 'one press, while Rancher is asked');
  let_go();
  await flush(8);
  assert.deepEqual(page.project.added, [{ projectId: 'local:p-1', userId: 'u-bo', principalId: 'local://u-bo', roleTemplateName: 'workbench-collaborator' }]);
  assert.equal(page.at('members-removed-notice'), null);
  assert.ok(page.at('member-row-u-bo'), 'back in the list');
  assert.equal(page.held.changed, 2, 'the page under it hears of both');
});

test('"Add back" that Rancher refuses says why and can be pressed again', async(t) => {
  const page = await sheet(t);

  await page.remove();
  page.project.refuse = 'not allowed';
  click(page.button('members-removed-notice', 'Add back'));
  await flush(8);
  assert.match(page.at('members-add-error').textContent, /Rancher refused: not allowed\./);
  assert.equal(page.button('members-removed-notice', 'Add back').disabled, false);
});

test('"Try again" reads the members again, and says so again when they still cannot be read', async(t) => {
  const page = await sheet(t, { unread: 2 });

  assert.match(page.at('members-read-error').textContent, /Could not read your members\./);
  click(page.button('members-read-error', 'Try again'));
  await flush(8);
  assert.ok(page.button('members-read-error', 'Try again'), 'still unread');
  click(page.button('members-read-error', 'Try again'));
  await flush(8);
  assert.equal(page.at('members-read-error'), null);
  assert.ok(page.at('member-row-u-bo') && page.at('member-row-u-kai'));
  assert.equal(page.project.reads, 3);
});

test('the notice says how many conversations ended, and which of the two notices is an error', async(t) => {
  for (const [activeConversations, said] of [[0, 'Bo Park was removed.'], [1, 'Bo Park was removed. Their conversation in your workspaces ended.'], [2, 'Bo Park was removed. Their 2 conversations in your workspaces ended.']]) {
    const page = await sheet(t, { bo: { ...BO, activeConversations } });

    await page.remove();
    assert.equal(page.at('members-removed-notice').querySelector('.ui-notice-row__message').textContent.trim(), `${ said } If Bo may still have a shell open from Rancher, pause the workspace and start it again.`);
    assert.ok(page.at('members-removed-notice').querySelector('.icon-info'));
  }
  assert.ok((await sheet(t, { unread: 1 })).at('members-read-error').querySelector('.icon-warning'));
});

test('somebody who had one of Rancher\'s own roles is added back as a viewer, and the button says so', async(t) => {
  const stock = { ...BO, role: 'none', stockRoles: [{ kind: 'stock-member' }] };
  const page = await sheet(t, { bo: stock });

  await page.remove();
  assert.equal(page.button('members-removed-notice', 'Add back'), undefined);
  click(page.button('members-removed-notice', 'Add back as viewer'));
  await flush(8);
  assert.equal(page.project.added[0].roleTemplateName, 'workbench-viewer');
  // Beside a role of Workbench's, that one is what they had.
  const both = await sheet(t, { bo: { ...stock, role: 'collaborator' } });

  await both.remove();
  assert.ok(both.button('members-removed-notice', 'Add back'));
});

test('a role changed without a question leaves the focus on that row, or on Try again when the list is not read', async(t) => {
  const stock = { ...BO, activeConversations: 0, stockRoles: [{ kind: 'stock-member', bindingName: 'b-stock' }] };

  for (const [action, role] of [['viewer', 'none'], ['remove-stock', 'collaborator']]) {
    const quiet = { ...stock, role };
    const page = await sheet(t, { bo: quiet });

    page.at('members-search').focus();
    page.held.sheet.onRowAction(quiet, action);
    await flush(8);
    assert.equal(page.focused(), 'member-row-action-u-bo', action);
    page.project.unread = 1;
    page.held.sheet.onRowAction(quiet, action);
    await flush(8);
    assert.equal(page.focused(), 'Try again', action);
  }
});

test('the question that is answered no gives the focus back to the button that asked', async(t) => {
  const page = await sheet(t);

  await page.held.sheet.onRowAction(BO, 'viewer');
  // A browser takes the focus off the button while the members are read.
  page.at('members-search').focus();
  page.held.sheet.cancelPendingDialog();
  await flush(8);
  assert.equal(page.focused(), 'member-row-action-u-bo');
});

test('the focus goes on to what a press led to, never to nothing', async(t) => {
  const page = await sheet(t);

  // Refused: that person is still there, and so is their button.
  page.project.refuse = 'not allowed';
  await page.remove();
  assert.equal(page.focused(), 'member-row-action-u-bo');
  page.project.refuse = '';
  await page.remove();
  assert.equal(page.focused(), 'Add back');
  page.project.refuse = 'not allowed';
  let answer;

  page.project.held = new Promise((resolve) => { answer = resolve; });
  click(page.button('members-removed-notice', 'Add back'));
  await flush();
  // A browser takes the focus off a button that is turned off, which jsdom does not: it is put somewhere else here.
  page.at('members-search').focus();
  answer();
  await flush(8);
  assert.equal(page.focused(), 'Add back', 'to press it again');
  page.project.refuse = '';
  click(page.button('members-removed-notice', 'Add back'));
  await flush(8);
  assert.equal(page.focused(), 'member-row-action-u-bo');
  // Added back, and then the list could not be read: what is left to press is that.
  await page.remove();
  page.project.unread = 1;
  click(page.button('members-removed-notice', 'Add back'));
  await flush(8);
  assert.equal(page.focused(), 'Try again');

  const unread = await sheet(t, { unread: 2 });

  for (const next of ['Try again', 'members-search']) {
    click(unread.button('members-read-error', 'Try again'));
    await flush(8);
    assert.equal(unread.focused(), next);
  }
});
