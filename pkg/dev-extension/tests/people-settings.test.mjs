// Settings → People, mounted: what it says of a person is what was read of them, and never a number nobody sent; what a
// press could not do is said without taking the people off the page; and on a phone a row still has all of its parts.
import test from 'node:test';
import assert from 'node:assert/strict';

import * as access from '../components/settings/person-access.mjs';
import { agoWords } from '../time-format.mjs';
import {
  Vue, click, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

const stubs = (names) => Object.fromEntries(names.map((name) => [name, stub(name)]));
const DAY = 24 * 60 * 60_000;

// ask.ts's own rules, with the dialog answered at once: a yes with a reason, and what `failed` says kept to look at.
const asked = [];
const ask = {
  data:    () => ({ asking: null }),
  methods: {
    async askText(question) {
      asked.push(question);
      await question.work('a reason');

      return 'a reason';
    },
  },
};
const UiRowTable = {
  props: ['columns', 'rows'],
  render() {
    return Vue.h('div', this.rows.map((row) => Vue.h('div', { 'data-row': row.key }, this.columns.map((_, col) => this.$slots.cell({ row, col })))));
  },
};
const UiSplitButton = {
  props: ['options', 'menu', 'testid', 'faceDisabled'],
  emits: ['pick'],
  render() {
    return Vue.h('span', { 'data-button': this.testid }, [...this.options, ...(this.menu || [])].filter((o) => !o.divider).map((o) => Vue.h('button', { 'data-pick': o.id, disabled: this.faceDisabled, onClick: () => this.$emit('pick', o.id) }, o.label)));
  },
};
const UiNoticeRow = { props: ['message', 'action'], render() { return Vue.h('p', { role: 'status' }, `${ this.message }${ this.action ? ` [${ this.action }]` : '' }`); } };
const Section = { props: ['meta'], render() { return Vue.h('section', [Vue.h('h2', this.meta), this.$slots.actions?.(), this.$slots.default?.()]); } };
const PersonSheet = { props: ['person'], render() { return Vue.h('aside', this.person.name); } };

function people({ list, narrow = false, ...api }) {
  asked.length = 0;
  const Page = compile('components/settings/PeopleSection.vue', {
    ...stubs(['Box', 'Row', 'Stack', 'UiDialog', 'UiDisclosure', 'UiDot', 'UiInput', 'UiSkeleton', 'UiText', 'GiveAccessSheet', 'GroupAccessSheet']),
    Section, UiRowTable, UiSplitButton, UiNoticeRow, PersonSheet,
    ...access, ask, agoWords, NarrowMixin: { data: () => ({ narrow }) }, meNow: { record: { userId: 'u-me' } },
    listPeople: list,
    ...Object.fromEntries(['stopPersonAgent', 'removePersonAccess', 'restorePersonAccess', 'removePersonData', 'clearAccessGroup'].map((name) => [name, api[name] || (async() => {})])),
  });

  return mount(() => Vue.h(Page));
}
const sam = { userId: 'u-sam', username: 'sam', name: 'Sam Doe', access: 'direct', state: 'active', agentState: 'running', workspacesCount: 1 };
const lee = { userId: 'u-lee', username: 'lee', name: 'Lee Doe', access: 'none', state: 'removed', agentState: 'never', workspacesCount: 2, removedBy: 'Sam Doe', removedOn: new Date(Date.now() - 3 * DAY).toISOString() };
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();

test('on a phone a row has every part: someone removed can be given access again', async() => {
  const restored = [];
  const page = people({ narrow: true, list: async() => ({ people: [sam, lee] }), restorePersonAccess: async(id) => restored.push(id) });

  await flush();
  assert.match(text(page.host.querySelector('[data-row=u-sam]')), /Running · 1 workspace(?!s)/);
  const row = page.host.querySelector('[data-row=u-lee]');

  assert.match(text(row), /Removed by Sam Doe 3 days ago · 2 workspaces/);
  click(row.querySelector('[data-pick=restore]'));
  await flush();
  assert.deepEqual(restored, ['u-lee']);
  page.unmount();
});

test('a state that could not be read is not Stopped, and nothing is said that was never read', async() => {
  const page = people({ list: async() => ({ people: [{ ...sam, agentState: undefined }, lee] }) });

  await flush();
  const row = text(page.host.querySelector('[data-row=u-sam]'));

  assert.match(row, /n\/a/);
  assert.doesNotMatch(row, /Stopped|\$/);
  assert.doesNotMatch(text(page.host), /\b0 B\b|kept/);
  click(page.host.querySelector('[data-row=u-lee] [data-pick=remove-data]'));
  assert.match(asked[0].message, /^2 workspaces, and every conversation, note and setting they kept\. This can't be undone\.$/);
  page.unmount();
});

test('what a press could not do is said over the people, who stay', async() => {
  const page = people({
    list:                async() => ({ people: [sam, lee] }),
    restorePersonAccess: async() => { throw new Error('refused'); },
    stopPersonAgent:     async() => { throw new Error('not now'); },
  });

  await flush();
  click(page.host.querySelector('[data-pick=restore]'));
  await flush();
  assert.equal(text(page.host.querySelector('[role=status]')), 'Could not give Lee Doe access again: refused.');
  assert.ok(page.host.querySelector('[data-row=u-sam]'));
  click(page.host.querySelector('[data-pick=stop-agent]'));
  await flush();
  assert.equal(text(page.host.querySelector('[role=status]')), 'Could not stop Sam\'s agent: not now.');
  assert.ok(page.host.querySelector('[data-row=u-sam]'));
  page.unmount();
});

test('people who could not be read are not nobody, and those read before stay', async() => {
  let fail = true;
  const page = people({
    list: async() => {
      if (fail) {
        throw new Error('away');
      }

      return { people: [sam] };
    },
  });

  await flush();
  assert.equal(text(page.host.querySelector('h2')), '', 'no "0 people use Workbench"');
  assert.equal(text(page.host.querySelector('[role=status]')), 'Could not read who uses Workbench. [Try again]');
  assert.doesNotMatch(text(page.host), /Only you use Workbench/);
  page.unmount();

  fail = false;
  const read = people({
    list: async() => {
      if (fail) {
        throw new Error('away');
      }

      return { people: [sam] };
    },
  });

  await flush();
  fail = true;
  click(read.host.querySelector('[data-pick=stop-agent]'));
  await flush();
  assert.ok(read.host.querySelector('[data-row=u-sam]'));
  assert.match(text(read.host), /Could not read who uses Workbench/);
  read.unmount();
});

test('a person\'s sheet: when access was given, in words, and no count nobody sent', async() => {
  const Sheet = compile('components/settings/PersonSheet.vue', {
    ...stubs(['Row', 'Stack', 'UiButton', 'UiDialog', 'UiDisclosure', 'UiDot', 'UiList', 'UiListRow', 'UiResultLine', 'UiSkeleton', 'UiText']),
    UiModal: stub('UiModal', { slots: ['footer'] }),
    UiFacts: { props: ['rows'], render() { return Vue.h('dl', this.rows.map((r) => Vue.h('dd', `${ r.k }: ${ r.v }`))); } },
    UiSplitButton, ...access, ask, agoWords, NarrowMixin: { data: () => ({ narrow: false }) },
    getPersonHooks: async() => ({ total: 0, hooks: [] }),
    ...Object.fromEntries(['stopPersonAgent', 'removePersonAccess', 'removeOldCopy', 'adminSetPersonHookEnabled', 'adminSetPersonAllHooksEnabled', 'adminStopUserTool'].map((name) => [name, async() => {}])),
  });
  const sheet = mount(() => Vue.h(Sheet, { person: { ...sam, givenBy: 'Kim Doe', givenOn: new Date(Date.now() - DAY).toISOString() } }));

  await flush();
  assert.deepEqual([...sheet.host.querySelectorAll('dd')].map(text), ['Agent: Running', 'Workspaces: 1', 'Access: Given by Kim Doe a day ago', 'Hooks:']);
  assert.doesNotMatch(text(sheet.host), /conversations|on disk|cost/);
  sheet.unmount();
});

test('a search that failed does not say that nobody matches', async() => {
  let away = false;
  const UiCombobox = { props: ['empty', 'options'], emits: ['update:query', 'update:modelValue', 'select'], render() { return Vue.h('input', { 'data-empty': this.empty, onInput: (e) => { this.$emit('update:modelValue', e.target.value); this.$emit('update:query', e.target.value); } }); } };
  const AccessPicker = compile('components/settings/AccessPicker.vue', {
    ...stubs(['Row', 'Stack', 'UiField', 'UiModal', 'UiResultLine', 'UiText']), UiSplitButton, UiNoticeRow, UiCombobox, NarrowMixin: { data: () => ({ narrow: false }) },
  });
  const Sheet = compile('components/settings/GiveAccessSheet.vue', {
    AccessPicker,
    searchRancherUsers: async(q) => {
      if (away) {
        throw new Error('away');
      }

      return q ? [] : [{ id: 'u-sam', name: 'Sam Doe' }];
    },
    givePersonAccess: async() => {},
  });
  const sheet = mount(() => Vue.h(Sheet));
  const type = async(value) => {
    const box = sheet.host.querySelector('input');

    box.value = value;
    box.dispatchEvent(new window.Event('input'));
    await flush();

    return sheet.host.querySelector('input').dataset.empty;
  };

  await flush();
  assert.equal(await type('zed'), 'No Rancher user matches “zed”.');
  away = true;
  assert.equal(await type('zedd'), 'Rancher\'s users could not be searched. Type again to try again.');
  sheet.unmount();
});

for (const [file, call, option] of [
  ['GiveAccessSheet', 'givePersonAccess', { id: 'u-lee', name: 'Lee Doe', username: 'lee' }],
  ['GroupAccessSheet', 'setAccessGroup', { id: 'group://team', name: 'The team' }],
]) {
  test(`${ file }: the one picked in Workbench's own box is the one who gets access, and a refusal names them`, async() => {
    const given = [];
    let refuse = 'Rancher did not answer.';
    const UiCombobox = compile('ui/base/UiCombobox.vue', { openSuggestions: () => () => {} });
    const AccessPicker = compile('components/settings/AccessPicker.vue', {
      ...stubs(['Row', 'Stack', 'UiField', 'UiText']),
      UiModal: stub('UiModal', { slots: ['footer'] }), UiResultLine: { render() { return Vue.h('p', { role: 'alert' }, this.$slots.default()); } },
      UiSplitButton, UiNoticeRow, UiCombobox, NarrowMixin: { data: () => ({ narrow: false }) },
    });
    const save = async(...sent) => {
      if (refuse) {
        throw new Error(refuse);
      }
      given.push(sent);
    };
    const Sheet = compile(`components/settings/${ file }.vue`, {
      AccessPicker, searchRancherUsers: async() => [option], searchRancherGroups: async() => [option], [call]: save,
    });
    const sheet = mount(() => Vue.h(Sheet));

    await flush();
    sheet.host.querySelector('input').dispatchEvent(new window.Event('focus'));
    await flush();
    sheet.host.querySelector('[role="option"]').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await flush();
    assert.equal(sheet.host.querySelector('input').value, option.name);
    click(sheet.host.querySelector('[data-pick="save"]'));
    await flush();
    const said = text(sheet.host.querySelector('[role="alert"]'));

    assert.ok(said.includes(option.name) && said.endsWith(': Rancher did not answer.') && !said.endsWith('..'), said);
    refuse = '';
    click(sheet.host.querySelector('[data-pick="save"]'));
    await flush();
    assert.deepEqual(given.map(([id]) => id), [option.id]);
    sheet.unmount();
  });
}

test('nobody to pick: the button that opens Rancher\'s users is there, in Workbench\'s own row', async() => {
  const opened = [];
  const was = window.open;

  window.open = (url) => opened.push(url);
  const AccessPicker = compile('components/settings/AccessPicker.vue', {
    ...stubs(['Row', 'Stack', 'UiField', 'UiModal', 'UiResultLine', 'UiText', 'UiCombobox', 'UiSplitButton']),
    UiNoticeRow: compile('ui/base/UiNoticeRow.vue', { SplitButton: stub('SplitButton') }), NarrowMixin: { data: () => ({ narrow: false }) },
  });
  const Sheet = compile('components/settings/GiveAccessSheet.vue', { AccessPicker, searchRancherUsers: async() => [], givePersonAccess: async() => {} });
  const sheet = mount(() => Vue.h(Sheet));

  await flush();
  const button = [...sheet.host.querySelectorAll('button')].find((b) => text(b) === 'Open Users in Rancher');

  assert.ok(button, text(sheet.host));
  click(button);
  assert.deepEqual(opened, ['/dashboard/c/_/auth/management.cattle.io.user']);
  window.open = was;
  sheet.unmount();
});

test('who takes access away is told what stops, what is kept, and that the sharing does not come back', async() => {
  const viaGroup = (n) => Array.from({ length: n }, (_, i) => ({ ...sam, userId: `u-group-${ i }`, access: 'group' }));
  const lost = 'The workspaces, conversations and notes are kept. The sharing isn\'t, and giving access again doesn\'t bring it back';

  for (const [n, who] of [[1, 'The 1 person who has access only through it loses it, and their agent and workspaces stop.'], [3, 'The 3 people who have access only through it lose it, and their agents and workspaces stop.']]) {
    const page = people({ list: async() => ({ people: [sam, ...viaGroup(n)], group: { id: 'g-1', name: 'team-ui' } }) });

    await flush();
    click(page.host.querySelector('[data-row=u-sam] [data-pick=remove-access]'));
    click(page.host.querySelector('[data-pick=stop-group]'));
    assert.deepEqual(asked.map((question) => question.message), [
      `Sam can no longer open Workbench, and Sam's agent and workspaces stop. ${ lost }: Sam leaves other people's workspaces, and collaborators in Sam's become viewers.`,
      `${ who } ${ lost }.`,
    ]);
    await flush();
    page.unmount();
  }
});
