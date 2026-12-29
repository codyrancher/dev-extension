// Settings → Connections, Edit, the eye on a saved token: it shows the token, and hides it again. It never did: the box
// was a password field by a plain attribute and by a bound one, and Vue keeps the first of two.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseSfc } from '@vue/compiler-sfc';
import { parse as parseTemplate } from '@vue/compiler-dom';

import {
  PKG, Vue, click, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';
import { CONNECTION_SECRET_KINDS, connectionFieldType, connectionInlineFields } from '../connections.mjs';

const SAVED = 'saved-value-1';
const UiSecretInput = compile('ui/base/UiSecretInput.vue', {});
const parts = Object.fromEntries(['Stack', 'Row', 'UiText', 'UiField', 'UiResultLine', 'UiSplitButton', 'UiActionSheet', 'UiInput'].map((name) => [name, stub(name)]));
const ConnectionRow = compile('components/connect/ConnectionRow.vue', {
  ...parts,
  UiListRow:   stub('UiListRow', { slots: ['title', 'meta', 'actions'] }),
  UiSecretInput,
  NarrowMixin: { data: () => ({ narrow: false }) },
  CONNECTION_SECRET_KINDS,
  connectionFieldType,
});

/** The row of `id` in Settings, being edited, with `values` in its boxes. */
async function editing(t, id, values) {
  const state = Vue.reactive({ editing: true, values });
  const page = mount(() => Vue.h(ConnectionRow, {
    row:           { id, name: id, statusText: 'Connected', tone: 'done', line: [], face: { id: 'edit', label: 'Edit' }, caret: [], fields: connectionInlineFields(id) },
    editing:       state.editing,
    editValues:    state.values,
    onUpdateField: ({ key, value }) => {
      state.values = { ...state.values, [key]: value };
    },
  }));

  t.after(() => page.unmount());
  await flush();

  return {
    state,
    box: (key) => page.host.querySelector(`#inline-${ id }-${ key }`),
    eye: (key) => page.host.querySelector(`#inline-${ id }-${ key }`).parentElement.querySelector('button'),
  };
}

for (const [id, key] of [['github', 'GH_TOKEN'], ['jira', 'JIRA_TOKEN'], ['figma', 'FIGMA_API_KEY'], ['aws', 'AWS_SECRET_ACCESS_KEY']]) {
  test(`${ id }: Show shows what is saved, and Hide hides it`, async(t) => {
    const { box, eye } = await editing(t, id, { [key]: SAVED });

    assert.equal(box(key).type, 'password');
    assert.match(eye(key).getAttribute('aria-label'), /^Show /);
    click(eye(key));
    await flush();
    assert.equal(box(key).type, 'text');
    assert.equal(box(key).value, SAVED);
    assert.equal(box(key).getAttribute('value'), null, 'as the element\'s property only, never an attribute');
    assert.match(eye(key).getAttribute('aria-label'), /^Hide /);
    click(eye(key));
    await flush();
    assert.equal(box(key).type, 'password');
  });
}

test('what was shown is hidden when the row is edited the next time', async(t) => {
  const { state, box, eye } = await editing(t, 'github', { GH_TOKEN: SAVED });

  click(eye('GH_TOKEN'));
  await flush();
  assert.equal(box('GH_TOKEN').type, 'text');
  state.editing = false;
  await flush();
  assert.equal(box('GH_TOKEN'), null);
  state.editing = true;
  await flush();
  assert.equal(box('GH_TOKEN').type, 'password');
});

test('an empty box has nothing to show, and one being typed in has', async(t) => {
  const { box, eye } = await editing(t, 'github', { GH_TOKEN: '' });

  assert.equal(eye('GH_TOKEN'), null);
  box('GH_TOKEN').value = 'typed';
  box('GH_TOKEN').dispatchEvent(new window.Event('input'));
  await flush();
  click(eye('GH_TOKEN'));
  await flush();
  assert.equal(box('GH_TOKEN').type, 'text');
  assert.equal(box('GH_TOKEN').value, 'typed');
});

test('no element in any template is given an attribute both plainly and bound: Vue keeps the first and says nothing', () => {
  const twice = [];
  const look = (file, node) => {
    const plain = (node.props || []).filter((p) => p.type === 6).map((p) => p.name);

    for (const p of node.props || []) {
      const name = p.type === 7 && p.name === 'bind' && p.arg?.isStatic ? p.arg.content : '';

      if (name && !['class', 'style'].includes(name) && plain.includes(name)) {
        twice.push(`${ file }: ${ node.tag } ${ name }`);
      }
    }
    (node.children || []).forEach((child) => look(file, child));
  };

  for (const file of fs.readdirSync(PKG, { recursive: true }).filter((f) => f.endsWith('.vue') && !/node_modules|dist-pkg/.test(f))) {
    const { descriptor } = parseSfc(fs.readFileSync(path.join(PKG, file), 'utf8'));

    if (descriptor.template) {
      look(file, parseTemplate(descriptor.template.content));
    }
  }
  assert.deepEqual(twice, []);
});
