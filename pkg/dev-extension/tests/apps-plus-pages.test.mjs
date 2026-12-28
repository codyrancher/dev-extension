// The Apps Plus pages this package adds to Rancher (models/, edit/, detail/, list/), which Rancher finds by file name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  Vue, compile, stub, mount, flush, PKG,
} from './sfc-mount-rig.mjs';

const { h } = Vue;

test('no file here stands in for one of Rancher\'s own: a file named for its type replaces it on every page', () => {
  for (const folder of ['models', 'edit', 'detail', 'list']) {
    for (const file of fs.readdirSync(path.join(PKG, folder))) {
      assert.match(file, /^appsplus\.io\./, `${ folder }/${ file }`);
    }
  }
});

/** Rancher's YAML editor: it takes its text once, as it is made, and says what is typed into it. */
const YamlEditor = {
  props: ['value'],
  emits: ['update:value'],
  data() {
    return { text: this.value };
  },
  render() {
    return h('textarea', { value: this.text, onInput: (e) => this.$emit('update:value', e.target.value) });
  },
};
const CreateEditView = {
  props:   ['value', 'mode'],
  data:    () => ({ errors: [] }),
  computed: {
    isView: () => false, isCreate: () => false, doneRoute: () => '',
  },
  methods: {
    t: (key, args) => (args?.name ? `${ key } ${ args.name }` : key), save() {}, done() {}, registerBeforeHook() {},
  },
};

function editor(files) {
  const render = { requiredValues: () => [], appVariables: () => [], undeclaredWarnings: () => [], referencedVariables: () => [], DOCUMENTED_VALUES: [], BUILT_IN_VALUES: [] };
  const CruApp = compile('edit/appsplus.io.app.vue', {
    CreateEditView,
    YamlEditor,
    DEFAULT_CLUSTER_TEMPLATE: '',
    ...render,
    ...Object.fromEntries(['CruResource', 'NameNsDescription', 'LabeledInput', 'ValuesEditor', 'FieldPicker', 'ImportResourceModal', 'Tabbed', 'Tab', 'Banner'].map((n) => [n, stub(n)])),
    RcButton:     stub('RcButton', { tag: 'button' }),
    UiIconButton: stub('UiIconButton', { tag: 'button' }),
  });
  const value = Vue.reactive({ metadata: { name: 'demo' }, spec: { templates: files.map((name) => ({ name, content: `in ${ name }` })), clusterTemplate: '' } });
  const page = mount(() => h(CruApp, { value, mode: 'edit' }));
  const press = async(el) => {
    el.click();
    await flush();
  };

  return {
    ...page,
    value,
    open:   (name) => press([...page.host.querySelectorAll('.file-name')].find((b) => b.textContent.trim() === name)),
    remove: (name) => press(page.host.querySelector(`[aria-label="appsPlus.app.removeTemplate ${ name }"]`)),
    yaml:   () => press([...page.host.querySelectorAll('.body-tabs__tab')][1]),
    box:    () => page.host.querySelector('textarea'),
    shown:  () => page.host.querySelector('.file-name[aria-current="true"]')?.textContent.trim(),
  };
}

test('an App\'s file removed: the editor holds the file it says it does, so typing never writes one file over another', async(t) => {
  const page = editor(['a.yaml', 'b.yaml', 'c.yaml', 'd.yaml']);

  t.after(() => page.unmount());
  await page.yaml();
  await page.remove('a.yaml');
  assert.deepEqual([page.shown(), page.box().value], ['b.yaml', 'in b.yaml']);
  page.box().value += ', typed';
  page.box().dispatchEvent(new window.Event('input'));
  assert.deepEqual(page.value.spec.templates.map((f) => f.content), ['in b.yaml, typed', 'in c.yaml', 'in d.yaml']);

  await page.open('c.yaml');
  await page.remove('b.yaml');
  assert.deepEqual([page.shown(), page.box().value], ['c.yaml', 'in c.yaml'], 'one above the file being edited');
});
