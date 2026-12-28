// The sheet Workbench is removed from (components/setup/RemoveDevSheet.vue), drawn: for whom it is and the choice that
// deletes what people made come before the list of parts, which a person skims (designer's R11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as rules from '../install-removal.mjs';
import { plural } from '../format.mjs';
import { identityTitle } from '../workspace-identity.mjs';
import { compile, flush, mount, stub, Vue } from './sfc-mount-rig.mjs';

const PRIMITIVES = ['Row', 'Stack', 'UiButton', 'UiCheckbox', 'UiField', 'UiInput', 'UiRadioGroup', 'UiSkeleton', 'UiText'];
const UiRowTable = {
  name:  'UiRowTable',
  props: ['rows'],
  render() {
    return Vue.h('div', this.$attrs, this.rows.map((row) => this.$slots.cell({ row })));
  },
};
/** Its buttons are drawn under what it holds. */
const UiModal = {
  name: 'UiModal',
  render() {
    return Vue.h('div', this.$attrs, [this.$slots.default(), this.$slots.footer()]);
  },
};

async function sheet(facts, props = {}, holds = { unpushed: [{ name: 'Menu stays open', what: '1 unpushed commit' }], unchecked: ['issue-1'] }) {
  const Sheet = compile('components/setup/RemoveDevSheet.vue', {
    ...Object.fromEntries(PRIMITIVES.map((name) => [name, stub(name)])),
    ...rules,
    plural,
    identityTitle,
    UiRowTable,
    UiModal,
    UiStatusLine:     stub('UiStatusLine', { slots: ['quote', 'fix'] }),
    NarrowMixin:      { data: () => ({ narrow: false }) },
    readRemovalFacts: async() => facts,
    readRemovalHolds: async() => holds,
    startRemoval:     async() => {},
  });
  const m = mount(() => Vue.h(Sheet, props));

  await flush(8);

  return m;
}
const FACTS = {
  workspaces: 2, checkouts: [{ name: 'lte-issue-1' }], people: 2, clouds: [{ name: 'demo' }], perPerson: [{ name: 'First Person', workspaces: 2, machines: 0 }, { name: 'Someone without a name here', workspaces: 0, machines: 0 }],
};

test('what goes and for whom is said first, then the choice about what people made, then the parts', async(t) => {
  const { host, unmount } = await sheet(FACTS);

  t.after(unmount);
  const html = host.innerHTML;
  const order = [
    'This takes Workbench off this Rancher, for everyone who uses it.', 'First Person', 'Someone without a name here',
    'Delete everyone\'s notes, conversations and checkouts', 'Turn this off to keep them for a later setup.', '“Menu stays open” (1 unpushed commit)', 'for work that isn\'t on GitHub: “issue-1”.', 'data-testid="remove-dev-clouds"',
    ' What is removed ', ' What stays ', 'data-testid="remove-dev-word"', 'data-testid="remove-dev-face"',
  ].map((words) => [words, html.indexOf(words)]);

  assert.deepEqual(order.filter(([, at]) => at < 0), []);
  assert.deepEqual(order.map(([words]) => words), [...order].sort((a, b) => a[1] - b[1]).map(([words]) => words));
  assert.match(host.textContent, /One that is paused can't be read\./);
  assert.equal(host.querySelectorAll('[data-group="unpushed"], [data-group="unchecked"]').length, 2, 'each once');
  assert.doesNotMatch(host.textContent, /folders on the node|is stopped/i);
});

test('kept, they are named among what stays; each way in says what it takes', async(t) => {
  const { host, vm, unmount } = await sheet(FACTS);

  t.after(unmount);
  assert.doesNotMatch(host.textContent, /A later setup brings the notes and conversations back|They stay for a later setup/);
  vm.$.subTree.component.proxy.deleteFolders = false;
  await flush();
  assert.match(host.textContent, /They stay for a later setup, with the shared browser's GitHub sign-in\./);
  assert.doesNotMatch(host.textContent, /sign-in goes with them|Turn this off/);
  assert.match(host.textContent, /Everyone's notes, conversations and checkouts\. A later setup brings the notes and conversations back, and a checkout once a workspace with its name is made again\./);
  assert.doesNotMatch(host.innerHTML, /Push it first|data-group="un(pushed|checked)"/, 'nothing is lost, and the warnings are not moved down among the parts');
  vm.$.subTree.component.proxy.deleteFolders = true;
  await flush();
  assert.equal(host.querySelectorAll('[data-group="unpushed"], [data-group="unchecked"]').length, 2);

  for (const [props, words] of [[{ reinstall: true }, /so you can set it up again\./], [{ from: 'failed' }, /^\s*This takes what setup created off this Rancher\./]]) {
    const other = await sheet(FACTS, props);

    t.after(other.unmount);
    assert.match(other.host.textContent, words);
  }
});

test('while the workspaces are read for work that is nowhere else, the choice that deletes it says so', async(t) => {
  const { host, unmount } = await sheet(FACTS, {}, new Promise(() => {}));

  t.after(unmount);
  const html = host.innerHTML;

  assert.ok(html.indexOf('Turn this off') < html.indexOf('remove-dev-checking') && html.indexOf('remove-dev-checking') < html.indexOf(' What is removed '));
});

test('its button is off while the sheet reads what is there, and busy only once it was pressed', async(t) => {
  const reads = {};
  const [facts, holds] = ['facts', 'holds'].map((name) => new Promise((resolve) => {
    reads[name] = resolve;
  }));
  const { host, vm, unmount } = await sheet(facts, {}, holds);
  const button = () => ['disabled', 'busy'].map((name) => host.querySelector('[data-testid="remove-dev-face"]').getAttribute(name) === 'true');

  t.after(unmount);
  assert.deepEqual(button(), [true, false]);
  reads.facts({ ...FACTS, clouds: [] });
  await flush(8);
  assert.ok(host.querySelector('[data-testid="remove-dev-checking"]'));
  assert.deepEqual(button(), [true, false], 'the line above it says what is still read');
  reads.holds({ unpushed: [], unchecked: [] });
  await flush(8);
  assert.deepEqual(button(), [false, false]);
  vm.$.subTree.component.proxy.typed = 'remove';
  await flush();
  host.querySelector('[data-testid="remove-dev-face"]').click();
  await flush();
  assert.deepEqual(button(), [false, true]);
});
