// Settings, Hooks, "Who may add them": a person is let in when they are picked. The section took each letter typed into
// the box for a pick, and saved a person called by that letter. Mounted with the real box: a stand-in only ever picks.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';

const SECTION = 'components/settings/HooksSettingsSection.vue';
const names = [...read(SECTION).matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g));
const people = [{ userId: 'u-alex', displayName: 'Alex Sample', login: 'alex' }, { userId: 'u-bo', displayName: 'Bo Sample', login: 'bo' }];

function section(deps = {}, props = {}) {
  const saved = [];
  const Section = compile(SECTION, {
    ...Object.fromEntries(names.map((name) => [name, /^[A-Z][a-z]/.test(name) ? stub(name) : () => ''])),
    Section:             stub('Section'),
    UiListRow:           stub('UiListRow', { slots: ['title', 'meta', 'actions'] }),
    UiCombobox:          compile('ui/base/UiCombobox.vue', { openSuggestions: () => () => {} }),
    UiNoticeRow:         compile('ui/base/UiNoticeRow.vue', { SplitButton: stub('SplitButton') }),
    DEFAULT_TOOL_IMAGES: [],
    DEFAULT_TOOL_LIMITS: {},
    settingsSource:      { settings: {} },
    hooksState:          { hooks: [] },
    patchDevSettings:    async(change) => saved.push(change),
    ...deps,
  });
  const page = mount(() => Vue.h(Section, { open: true, ...props }));

  return { ...page, saved };
}

test('typing a name looks for the person; only a pick lets them in', async() => {
  const page = section({}, { initialData: { hooksToolsUsers: [], people } });
  const box = page.host.querySelector('[data-testid="settings-hooks-tools-add-user"]');

  box.dispatchEvent(new window.Event('focus'));
  for (const typed of ['b', 'bo']) {
    box.value = typed;
    box.dispatchEvent(new window.Event('input', { bubbles: true }));
    await flush();
  }
  assert.deepEqual(page.saved, []);
  assert.equal(box.value, 'bo', 'what was typed stays in the box');
  const options = [...page.host.querySelectorAll('[role="option"]')];

  assert.deepEqual(options.map((o) => o.textContent), ['Bo Sample@bo']);
  options[0].dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await flush();
  assert.deepEqual(page.saved, [{ hooksToolsUsers: [{ id: 'u-bo', login: 'bo', name: 'Bo Sample' }] }]);
  assert.equal(box.value, '');
  page.unmount();
});

test('settings that could not be read are read again on Try again', async() => {
  let reads = 0;
  const page = section({
    readDevSettings: async() => {
      reads++;
      throw new Error('no');
    },
    getHooksSummary: async() => ({}),
    listPeople:      async() => ({}),
  });

  await flush(4);
  const again = page.host.querySelector('.ui-notice-row__action');

  assert.equal(again?.textContent.trim(), 'Try again');
  again.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await flush(4);
  assert.equal(reads, 2);
  page.unmount();
});
