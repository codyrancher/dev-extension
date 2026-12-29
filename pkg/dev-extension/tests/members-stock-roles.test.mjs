// People who have one of Rancher's own roles in somebody's project: no Workbench access, and still a way into the pods.
// dev-api lists them apart, and Members and the bell are where the owner learns of them (design.md 4.3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectMembersResolveBindings } from '../dev-api/project-members.mjs';
import { membersListForOwner } from '../dev-api/members.mjs';
import { moduleOf } from './module-of.mjs';
import {
  click, compile, flush, mount, stub, Vue,
} from './sfc-mount-rig.mjs';

const USERS = [['u-ann', 'Ann Lee', 'alee'], ['u-bo', 'Bo Park', 'bpark'], ['u-kai', 'Kai Ito', 'kito'], ['u-sam', 'Sam Lee', 'slee']].map(([name, displayName, username]) => ({ metadata: { name }, displayName, username }));
const binding = (userName, roleTemplateName) => ({ metadata: { name: `${ userName }-${ roleTemplateName }` }, userName, roleTemplateName });

/** The page's listMembers over dev-api's own answer to the bindings `at.prtbs` holds, and `at.talks`: how many conversations each has. */
function lister(at) {
  const { listMembers } = moduleOf('api-members.ts', {
    DEV_API:  '/dev-api',
    devFetch: async() => {
      const project = projectMembersResolveBindings({ ownerUserId: 'u-dana', prtbs: at.prtbs, projectId: 'local:p-dana', backingNamespace: 'local-p-dana' });
      const records = USERS.map((u) => ({ userId: u.metadata.name }));

      return JSON.parse(JSON.stringify(membersListForOwner({ ownerUserId: 'u-dana', memberships: { byOwnerUserId: new Map([['u-dana', project]]) }, users: USERS, records, activeConvsByUser: new Map(Object.entries(at.talks || {})) })));
    },
  }, ['listMembers']);

  return listMembers;
}

/** The sheet over that project, whose bindings its presses change. */
async function sheet(t, prtbs) {
  const at = { prtbs, told: [], refuse: '' };
  const UiSplitButton = {
    props: ['testid', 'options', 'menu', 'busy'], emits: ['pick'], inheritAttrs: false, render() {
      return Vue.h('div', { 'data-testid': this.testid, 'data-menu': this.menu.map((one) => (one.divider ? '-' : one.label)).join(' | ') }, [...this.options, ...this.menu].filter((one) => one.id).map((one) => Vue.h('button', { onClick: () => this.$emit('pick', one.id) }, one.label)));
    },
  };
  const list = lister(at);
  const Sheet = compile('components/MembersSheet.vue', {
    ...Object.fromEntries(['Row', 'Stack', 'UiCombobox', 'UiField', 'UiInput', 'UiList', 'UiNoticeRow', 'UiResultLine', 'UiSkeleton', 'UiStatusLine', 'UiText', 'UiDialog'].map((name) => [name, stub(name)])),
    UiSplitButton,
    UiModal:       stub('UiModal', { slots: ['footer'] }),
    UiListRow:     stub('UiListRow', { slots: ['title', 'meta', 'actions', 'detail'] }),
    NarrowMixin:   { data: () => ({ narrow: false }) },
    currentUserId: async() => 'u-dana',
    listMembers:   async() => (at.reads = (at.reads || 0) + 1, at.unread ? at.unread() : list()),
    // The two waits, for the test to end: a read that takes too long, and how long a button says what it did.
    setTimeout:    (fn, ms) => (ms === 4000 ? (at.late = fn, 0) : ms === 1800 ? (at.said = fn, 0) : setTimeout(fn, ms)),
    searchMembers: async() => [],
    notifyMembers: async(payload = {}) => {
      at.told.push(payload);
    },
    deleteMemberBinding: async({ bindingName }) => {
      if (at.refuse) {
        throw new Error(at.refuse);
      }
      at.prtbs = at.prtbs.filter((one) => one.metadata.name !== bindingName);
    },
    patchMemberBinding: async({ bindingName, roleTemplateName }) => {
      at.prtbs = at.prtbs.map((one) => (one.metadata.name === bindingName ? { ...one, roleTemplateName } : one));
    },
    createMemberBinding: async() => {},
  });
  const { host, unmount } = mount(() => Vue.h(Sheet));

  t.after(unmount);
  await flush(8);
  const row = (id) => host.querySelector(`[data-testid="member-row-${ id }"]`);
  const words = (el) => el.textContent.replace(/\s+/g, ' ').trim();

  return {
    at,
    row,
    host,
    ids:     () => [...host.querySelectorAll('[data-stub="UiListRow"]')].map((one) => one.dataset.testid.slice('member-row-'.length)),
    face:    (id) => words(row(id).querySelector('button')),
    menu:    (id) => row(id).querySelector('[data-menu]').dataset.menu,
    asks:    () => host.querySelector('[data-stub="UiDialog"]')?.getAttribute('message') || '',
    press:   async(id, label) => {
      click([...row(id).querySelectorAll('button')].find((b) => words(b) === label));
      await flush(8);
    },
    confirm: async() => {
      host.querySelector('[data-stub="UiDialog"]').dispatchEvent(new window.Event('confirm'));
      await flush(8);
    },
  };
}

test('whoever has one of Rancher\'s own roles is listed first, and once, with a role of Workbench\'s or without', async() => {
  const prtbs = [
    binding('u-dana', 'project-owner'), binding('u-ann', 'read-only'), binding('u-bo', 'project-member'), binding('u-bo', 'workbench-collaborator'), binding('u-kai', 'workbench-viewer'),
  ];

  assert.deepEqual((await lister({ prtbs })()).members.map((m) => [m.userId, m.role, m.stockRoles.map((s) => s.kind)]), [
    ['u-ann', 'none', ['stock-readonly']],
    ['u-bo', 'collaborator', ['stock-member']],
    ['u-kai', 'viewer', []],
  ]);
  assert.deepEqual((await lister({ prtbs: [] })()).members, []);
});

test('each row says what Rancher\'s role gives, beside a role of Workbench\'s too, by the strongest', async(t) => {
  const page = await sheet(t, [
    binding('u-ann', 'read-only'), binding('u-bo', 'workbench-collaborator'), binding('u-bo', 'project-member'), binding('u-kai', 'workbench-viewer'), binding('u-sam', 'read-only'), binding('u-sam', 'project-owner'),
  ]);

  assert.deepEqual(page.ids(), ['u-ann', 'u-bo', 'u-sam', 'u-kai']);
  assert.match(page.row('u-ann').textContent, /@alee · Rancher's Read-only role\s*Rancher's Read-only role gives Ann no Workbench access, but lets Ann read your workspace pods\./);
  assert.match(page.row('u-bo').textContent, /@bpark · Collaborator\s*Rancher's Member role also gives Bo a shell in your workspace pods\.\s*Remove Rancher's role/, 'above the button on a phone too');
  assert.match(page.row('u-sam').textContent, /@slee · Rancher's Owner role\s*Rancher's Owner role gives Sam no Workbench access, but full control of your workspace pods\./);
  assert.doesNotMatch(page.row('u-kai').textContent, /Rancher/);
  assert.deepEqual(['u-ann', 'u-bo', 'u-sam', 'u-kai'].map((id) => [page.row(id).getAttribute('state'), page.face(id), page.menu(id)]), [
    ['warn', 'Make viewer', 'Make collaborator | - | Remove from your workspaces'],
    ['warn', 'Remove Rancher\'s role', 'Make viewer | - | Remove from your workspaces'],
    ['warn', 'Make collaborator', 'Make viewer | - | Remove from your workspaces'],
    ['', 'Make collaborator', 'Remove from your workspaces'],
  ]);
});

test('"Remove Rancher\'s role" takes away that role alone, asks nothing and tells nobody', async(t) => {
  const page = await sheet(t, [binding('u-bo', 'project-member'), binding('u-bo', 'read-only'), binding('u-bo', 'workbench-collaborator')]);

  page.at.refuse = 'not allowed';
  await page.press('u-bo', 'Remove Rancher\'s role');
  assert.match(page.host.querySelector('[data-testid="members-add-error"]').textContent, /Rancher refused: not allowed\./);
  assert.equal(page.at.prtbs.length, 3);
  page.at.refuse = '';
  await page.press('u-bo', 'Remove Rancher\'s role');
  assert.equal(page.asks(), '');
  assert.deepEqual(page.at.prtbs, [binding('u-bo', 'workbench-collaborator')]);
  assert.deepEqual(page.at.told, [{}], 'dev-api reads the project again, and has nobody to write to');
  assert.equal(page.face('u-bo'), 'Removed');
  assert.equal(page.row('u-bo').getAttribute('state'), '');
  assert.match(page.row('u-bo').textContent, /@bpark · Collaborator/);
});

test('removing somebody says what they lose, and only who saw the workspaces is told', async(t) => {
  for (const [role, lost] of [['project-member', 'Member role, and with it Sam\'s shell in'], ['project-owner', 'Owner role, and with it Sam\'s full control of'], ['read-only', 'Read-only role, and with it Sam\'s view of']]) {
    const page = await sheet(t, [binding('u-sam', role)]);

    await page.press('u-sam', 'Remove from your workspaces');
    assert.equal(page.asks(), `This takes away Rancher's ${ lost } your workspace pods.`);
    await page.confirm();
    assert.deepEqual([page.at.prtbs, page.at.told], [[], [{}]]);
  }
  const both = await sheet(t, [binding('u-bo', 'project-member'), binding('u-bo', 'workbench-viewer')]);

  await both.press('u-bo', 'Remove from your workspaces');
  assert.equal(both.asks(), 'Bo stops seeing your workspaces within a minute. Rancher\'s Member role goes too.');
  await both.confirm();
  assert.deepEqual([both.at.prtbs, both.at.told], [[], [{ action: 'remove', userId: 'u-bo' }]]);
});

const RESTARTS = ' Bo\'s agent restarts if it is running, so anything it is doing elsewhere stops.';

test('"Make viewer" of a collaborator always asks, with what ends as it is now and that their agent restarts (Q54)', async(t) => {
  for (const [talks, said] of [
    [0, 'Bo still sees your workspaces but can\'t work in them anymore.'],
    [1, 'Bo\'s conversation in your workspaces ends, and Bo keeps the transcript.'],
    [2, 'Bo\'s 2 conversations in your workspaces end, and Bo keeps the transcripts.'],
  ]) {
    const page = await sheet(t, [binding('u-bo', 'workbench-collaborator')]);

    // Begun since the sheet was opened.
    page.at.talks = { 'u-bo': talks };
    await page.press('u-bo', 'Make viewer');
    assert.equal(page.asks(), said + RESTARTS);
    assert.deepEqual(page.at.told, [], 'nothing before the answer');
    await page.confirm();
    assert.deepEqual(page.at.told, [{ action: 'change', userId: 'u-bo', roleTemplateName: 'workbench-viewer' }]);
    assert.equal(page.asks(), '');
  }
});

test('"Remove" says it of a collaborator, after what it said before, and not of a viewer', async(t) => {
  const page = await sheet(t, [binding('u-bo', 'project-member'), binding('u-bo', 'workbench-collaborator'), binding('u-kai', 'workbench-viewer')]);

  page.at.talks = { 'u-bo': 1 };
  await page.press('u-bo', 'Remove from your workspaces');
  assert.equal(page.asks(), `Bo stops seeing your workspaces within a minute, and Bo's conversation in them ends. Bo keeps the transcript. Rancher's Member role goes too.${ RESTARTS }`);
  await page.confirm();
  await page.press('u-kai', 'Remove from your workspaces');
  assert.equal(page.asks(), 'Kai stops seeing your workspaces within a minute.');
});

const notice = (page) => page.host.querySelector('[data-testid="members-removed-notice"]')?.getAttribute('message') || '';

test('once a collaborator is a viewer or gone, a shell they may still have open is said, and until they are let in again (Q58)', async(t) => {
  const SHELL = ' If Bo may still have a shell open from Rancher, pause the workspace and start it again.';

  for (const [label, said] of [['Make viewer', `Bo Park is a viewer now.${ SHELL }`], ['Remove from your workspaces', `Bo Park was removed.${ SHELL }`]]) {
    const page = await sheet(t, [binding('u-bo', 'workbench-collaborator')]);

    await page.press('u-bo', label);
    assert.equal(notice(page), '', 'not in the question\'s time');
    await page.confirm();
    assert.equal(notice(page), said);
  }
  const page = await sheet(t, [binding('u-bo', 'workbench-collaborator'), binding('u-kai', 'workbench-viewer')]);

  await page.press('u-bo', 'Make viewer');
  await page.confirm();
  page.at.said();
  await flush(2);
  await page.press('u-bo', 'Make collaborator');
  await page.confirm();
  assert.equal(page.at.told.at(-1).roleTemplateName, 'workbench-collaborator');
  assert.equal(notice(page), '');
  await page.press('u-kai', 'Remove from your workspaces');
  await page.confirm();
  assert.equal(notice(page), 'Kai Ito was removed.', 'a viewer had none');
});

test('members that can\'t be read again, or not in a few seconds, are asked about as they were read last', async(t) => {
  for (const unread of [async() => {
    throw new Error('503');
  }, () => new Promise(() => {})]) {
    const page = await sheet(t, [binding('u-bo', 'workbench-collaborator')]);

    page.at.unread = unread;
    await page.press('u-bo', 'Make viewer');
    page.at.late();
    await flush(8);
    assert.match(page.asks(), /^Bo still sees your workspaces/);
    assert.equal(page.host.querySelector('[data-testid="members-read-error"]'), null);
  }
});

test('somebody who has gone, or is a viewer already, is not asked about: the list says so', async(t) => {
  for (const [now, left] of [[[], []], [[binding('u-bo', 'workbench-viewer')], ['u-bo']]]) {
    const page = await sheet(t, [binding('u-bo', 'workbench-collaborator')]);

    page.at.prtbs = now;
    await page.press('u-bo', 'Make viewer');
    assert.deepEqual([page.asks(), page.ids()], ['', left]);
  }
});

test('a first role of Workbench\'s is told as a share, a later one as a change', async(t) => {
  const page = await sheet(t, [binding('u-sam', 'project-member'), binding('u-bo', 'workbench-collaborator')]);

  await page.press('u-sam', 'Make viewer');
  assert.equal(page.asks(), '', 'it gives them something');
  await page.press('u-bo', 'Make viewer');
  await page.confirm();
  assert.deepEqual(page.at.told, [
    { action: 'add', userId: 'u-sam', roleTemplateName: 'workbench-viewer' }, { action: 'change', userId: 'u-bo', roleTemplateName: 'workbench-viewer' },
  ]);
});

test('a further binding that could not be deleted is told, and nobody hears of a change', async(t) => {
  const page = await sheet(t, [binding('u-bo', 'workbench-viewer'), binding('u-bo', 'workbench-collaborator')]);

  page.at.refuse = 'not allowed';
  await page.press('u-bo', 'Make viewer');
  await page.confirm();
  assert.match(page.host.querySelector('[data-testid="members-add-error"]').textContent, /not allowed/);
  assert.deepEqual(page.at.told, []);
});

test('after a change that stopped halfway the row says what they are now', async(t) => {
  const page = await sheet(t, [binding('u-bo', 'workbench-collaborator'), binding('u-bo', 'workbench-viewer')]);

  page.at.refuse = 'not allowed';
  await page.press('u-bo', 'Make viewer');
  await page.confirm();
  assert.match(page.menu('u-bo') + page.face('u-bo'), /Make collaborator/);
});
