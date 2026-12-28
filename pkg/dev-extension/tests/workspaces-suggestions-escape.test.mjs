// The two fields that suggest as you type, a GitHub login and a cloud credential, each in a sheet: Escape puts the
// list away and leaves the sheet, and with no list up it is the sheet's.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, compile, stub, mount, flush, key,
} from './sfc-mount-rig.mjs';

const { openLayer, openSuggestions } = await import('../components/layers.ts');
const UiInput = {
  props: ['modelValue'],
  emits: ['update:modelValue'],
  render() {
    return Vue.h('input', { value: this.modelValue, onInput: (e) => this.$emit('update:modelValue', e.target.value) });
  },
  methods: { focus() {} },
};
const stubs = { UiInput };

for (const name of ['Box', 'Card', 'Row', 'Spacer', 'Stack', 'UiBadge', 'UiIcon', 'UiSpinner', 'UiText']) {
  stubs[name] = stub(name);
}

const FIELDS = {
  'components/GithubLoginInput.vue': {
    deps:  { collaboratorIdentities: async() => [{ login: 'octo-one', from: 'collaborator' }], searchGithubUsers: async() => [] },
    props: { value: 'octo' },
  },
  'components/CloudCredentialInput.vue': {
    deps:  {},
    props: { options: [{ id: 'cc-aaaaa', name: 'octo-cloud', driver: 'amazonec2' }] },
  },
};

for (const [file, { deps, props }] of Object.entries(FIELDS)) {
  test(`${ file }: Escape closes the list, then the sheet round it`, async() => {
    const field = compile(file, { ...stubs, ...deps, openSuggestions });
    const closed = [];
    const sheet = openLayer({ onKey: (e) => e.key === 'Escape' && !!closed.push('sheet') });
    const page = mount(() => Vue.h(field, props));
    const input = document.querySelector('input');
    const list = () => document.querySelector('[role="listbox"]');
    const type = async(text) => {
      input.value = text;
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
      await flush();
    };

    await flush();
    await type('octo');
    assert.ok(list(), 'suggested');
    key(input, 'Escape');
    await flush();
    assert.deepEqual([list(), closed], [null, []], 'the list alone');
    key(input, 'Escape');
    assert.deepEqual(closed, ['sheet']);

    // Nothing fits, so nothing shows, and Escape has nothing to put away.
    await type('zz');
    assert.equal(list(), null);
    key(input, 'Escape');
    assert.deepEqual(closed, ['sheet', 'sheet']);

    // Gone with its list up, it leaves nothing on the pile.
    await type('octo');
    assert.ok(list());
    page.unmount();
    key(document.body, 'Escape');
    assert.deepEqual(closed, ['sheet', 'sheet', 'sheet']);
    sheet();
  });
}
