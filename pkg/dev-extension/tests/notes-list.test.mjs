// The small things around a note: a label's × and a card's chips reached by keyboard, a label made with Enter pressed
// twice, the card's preview, a copy as Markdown, and a checklist box that leaves the page where it was scrolled.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, stub, mount, flush, key, read,
} from './sfc-mount-rig.mjs';
import { setupComponent } from './notes-rig.mjs';
import { openEditor } from './notes-editor-rig.mjs';

const { h } = Vue;
const UiChip = compile('ui/base/UiChip.vue', {});
const UiRichText = compile('ui/base/UiRichText.vue', {
  h, render: Vue.render, UiButton: stub('UiButton', { tag: 'button' }), UiCopyButton: stub('UiCopyButton'), decorateCopyBlocks: () => [],
});
const drawn = (names) => Object.fromEntries(names.map((name) => [name, stub(name)]));
const ui = {
  ...drawn(['Box', 'Row', 'Spacer', 'Stack', 'UiDialog', 'UiDot', 'UiHeading', 'UiIcon', 'UiText']),
  Card:         stub('Card', { tag: 'article' }),
  UiIconButton: stub('UiIconButton', { tag: 'button' }),
  UiInput:      {
    props: ['modelValue'], emits: ['update:modelValue'], methods: { focus() { this.$refs.input.focus(); } }, render() { return h('div', [h('input', { ref: 'input', value: this.modelValue, onInput: (e) => this.$emit('update:modelValue', e.target.value) })]); },
  },
  UiChip,
  UiRichText,
};
const colors = { LONG_PRESS_MS: 500, randomLabelColor: () => '#60a5fa' };
const LabelChip = setupComponent('components/strata/LabelChip.vue', { vue: Vue, '../../strata/colors': colors, '../../ui': ui });

/** Enter on a focused control as a browser does it: the key first, then the click unless a handler took the key. */
function enter(target) {
  if (!key(target, 'Enter').defaultPrevented && target.tagName === 'BUTTON') {
    target.click();
  }
}

test('Enter on a label\'s × removes it, and on the label opens it', () => {
  const said = [];
  const page = mount(() => h(LabelChip, {
    name: 'work', removable: true, onClick: () => said.push('open'), onRemove: () => said.push('remove'),
  }));

  enter(page.host.querySelector('[data-testid="strata-chip-remove"]'));
  assert.deepEqual(said, ['remove']);
  enter(page.host.querySelector('[data-testid="strata-chip"]'));
  assert.deepEqual(said, ['remove', 'open']);
  page.unmount();
});

const STYLED = '<ul data-type="taskList"><li data-checked="false" data-type="taskItem"><label><input type="checkbox"></label><div><p>milk <a href="https://example.test/">list</a></p></div></li></ul>';

function card(note = {}) {
  const NoteCard = setupComponent('components/strata/NoteCard.vue', {
    vue:                    Vue,
    lowlight:               { common: {}, createLowlight: () => ({}) },
    'hast-util-to-html':    { toHtml: () => '' },
    './LabelChip.vue':      { default: LabelChip },
    '../../strata/stores':  { useLabelsStore: () => ({ getLabelById: (id) => ({ id, name: id, color: '#60a5fa' }) }) },
    '../../strata/api':     { IMAGE_PATH: '/api/images/', imageSrc: (src) => `/drawn${ src }` },
    '../../strata/dates':   { relativeStamp: () => 'now' },
    '../../strata/parseHtml': { parseNoteHtml: (html) => new window.DOMParser().parseFromString(html, 'text/html').body },
    '../../ui':             ui,
  });
  const said = [];
  const page = mount(() => h(NoteCard, {
    note: { title: 'Shopping', content: STYLED, label_ids: ['home'], ...note }, onOpen: () => said.push('open'), onLabelClick: (id) => said.push(id),
  }));

  return { ...page, said };
}

test('Enter on a card opens the note; on a label in it, the label only', () => {
  const page = card();

  enter(page.host.querySelector('[data-testid="strata-chip"]'));
  assert.deepEqual(page.said, ['home']);
  enter(page.host.querySelector('[data-testid="strata-note-card"]'));
  assert.deepEqual(page.said, ['home', 'open']);
  page.unmount();
});

test('a card\'s preview is drawn in the notes\' own style, with nothing in it to press, and fades only when it is cut', async() => {
  const heights = { scrollHeight: 60, clientHeight: 60 };

  for (const name of ['scrollHeight', 'clientHeight']) {
    mock.getter(window.HTMLElement.prototype, name, () => heights[name], { configurable: true });
  }
  const short = card();
  const preview = (page) => page.host.querySelector('.ui-rich-preview');

  await flush();
  assert.ok(preview(short).querySelector(':scope > .strata-rich.strata-rich--preview > ul[data-type="taskList"]'));
  assert.ok(preview(short).hasAttribute('inert'), 'its link and its box are not stops inside the card\'s link');
  assert.ok(!preview(short).classList.contains('ui-rich'), 'none of a description\'s spacing');
  assert.ok(!preview(short).classList.contains('ui-rich-preview--cut'));
  short.unmount();
  heights.scrollHeight = 200;
  const long = card();

  await flush();
  assert.ok(preview(long).classList.contains('ui-rich-preview--cut'));
  long.unmount();
  mock.restoreAll();
});

test('Enter twice on a new label\'s name adds it once, and Escape goes back to the button that opened the box', async() => {
  const labels = Vue.reactive([]);
  const toggled = [];
  let made;
  const store = {
    labels,
    getLabelById: (id) => labels.find((l) => l.id === id),
    createLabel:  (label) => {
      labels.push({ id: 'l1', ...label });

      return new Promise((resolve) => {
        made = () => resolve(labels[0]);
      });
    },
  };
  const LabelSearchInput = setupComponent('components/strata/LabelSearchInput.vue', {
    vue: Vue, '../../strata/stores': { useLabelsStore: () => store }, '../../strata/colors': colors, './LabelChip.vue': { default: LabelChip }, '../../ui': ui,
  });
  const page = mount(() => h(LabelSearchInput, { selectedIds: [], onToggle: (id) => toggled.push(id) }));
  const add = () => page.host.querySelector('[data-testid="strata-label-add"]');

  add().click();
  await flush();
  const input = page.host.querySelector('input');

  input.value = 'urgent';
  input.dispatchEvent(new window.Event('input'));
  await flush();
  key(input, 'Enter');
  await flush();
  key(input, 'Enter');
  made();
  await flush();
  assert.deepEqual(toggled, ['l1']);
  key(input, 'Escape');
  await flush();
  assert.equal(document.activeElement, add());
  page.unmount();
});

test('a note copied as Markdown keeps its links, its rules and its checklist', async() => {
  const note = await openEditor(`${ STYLED }<hr><p>see <a href="https://example.test/">this</a></p>`);
  let copied = '';

  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async(text) => { copied = text; } }, configurable: true });
  await note.page.press('copy');
  assert.equal(copied, '- [ ] milk [list](https://example.test/)\n\n---\n\nsee [this](https://example.test/)');
  note.page.unmount();
});

test('ticking a box leaves the note scrolled where it was', async() => {
  const note = await openEditor(STYLED);
  const box = note.page.host.querySelector('input[type="checkbox"]');
  const scroller = note.page.host.querySelector('[data-strata-scroll]');

  scroller.scrollTop = 300;
  note.editor.on('update', () => {
    scroller.scrollTop = 0;
  });
  box.checked = true;
  box.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.match(await note.text(), /data-checked="true"/);
  assert.equal(scroller.scrollTop, 300);
  note.page.unmount();
});

test('a drag in the pinned bar writes only the items whose place changed', () => {
  const source = read('components/strata/PinnedBar.vue');
  const writes = [];
  const body = source.slice(source.indexOf('function commitReorder('), source.indexOf('function isGhost(')).replace(/: number|: PinnedItem\)?: boolean/g, '');
  const items = { value: ['a', 'b', 'c', 'd'].map((id, i) => ({ type: id === 'c' ? 'label' : 'note', id, pin_order: i })) };
  const store = { setPinOrder: (id, order) => writes.push([id, order]) };

  // eslint-disable-next-line no-new-func
  new Function('items', 'notesStore', 'labelsStore', `${ body }; return commitReorder;`)(items, store, store)(2, 1);
  assert.deepEqual(writes, [['c', 1], ['b', 2]]);
});

