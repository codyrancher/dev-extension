// SetupAction's bar belongs at the foot of a setup card only (the person, 2026-12-22, of the bell's version row: "I'm
// not sure why we have the dark sections wrapping the action. it should probably just be the action."). The bar keeps
// a card's one action in view while the card is taller than a phone's screen, on the card's own color; anywhere else it
// is a band of that color round the button, and it sticks to the bottom of whatever scrolls the row. `bare` is the
// same action with nothing round it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  Vue, compile, mount, flush, read, stub, PKG,
} from './sfc-mount-rig.mjs';

const { h } = Vue;

function setupAction(narrow) {
  const Split = {
    name:  'UiSplitButton',
    props: {
      variant: String, block: Boolean, moreSheet: Boolean, faceMin: String, label: String, testid: String,
    },
    emits: ['pick', 'more'],
    render() {
      return h('div', {
        'data-stub': 'UiSplitButton', 'data-block': String(!!this.block), 'data-sheet': String(!!this.moreSheet), 'data-face-min': this.faceMin || '', 'data-label': this.label,
      }, [
        h('button', { 'data-face': '', onClick: () => this.$emit('pick', 'go') }),
        h('button', { 'data-more': '', onClick: () => this.$emit('more') }),
      ]);
    },
  };
  const Sheet = {
    name:  'UiActionSheet',
    props: ['title', 'items'],
    emits: ['pick', 'close'],
    render() {
      return h('div', { 'data-stub': 'UiActionSheet', title: this.title }, h('button', { 'data-row': '', onClick: () => this.$emit('pick', 'other') }));
    },
  };
  const Bar = {
    name:         'StickyBar',
    inheritAttrs: false,
    props:        ['edge', 'tone'],
    render() {
      return h('div', { 'data-stub': 'StickyBar', 'data-edge': this.edge, 'data-tone': this.tone }, this.$slots.default?.());
    },
  };

  return compile('components/setup/SetupAction.vue', {
    Row: stub('Row'), Spacer: stub('Spacer'), Stack: stub('Stack'), StickyBar: Bar, UiActionSheet: Sheet, UiSplitButton: Split, UiText: stub('UiText'),
    NarrowMixin: { data: () => ({ narrow }) },
  });
}

const PROPS = {
  face: { id: 'go', label: 'What changed' }, menu: [{ id: 'other', label: 'Copy' }], about: 'Workbench\'s version', hint: 'One quiet line',
};

async function drawn(t, { narrow, bare }) {
  const picked = [];
  const view = mount(() => h(setupAction(narrow), { ...PROPS, ...(bare === undefined ? {} : { bare }), onPick: (id) => picked.push(id) }));

  t.after(() => view.unmount());
  await flush();

  return { ...view, picked, $: (sel) => view.host.querySelector(sel) };
}

test('by default, for a card\'s foot: the bar on the card\'s color, kept in view, on a desktop and a phone', async(t) => {
  for (const narrow of [false, true]) {
    // `bare` not given at all, as every card's foot leaves it.
    const v = await drawn(t, { narrow });
    const bar = v.host.firstElementChild;

    assert.deepEqual([bar.dataset.stub, bar.dataset.edge, bar.dataset.tone], ['StickyBar', 'bottom', 'raised'], `narrow ${ narrow }`);
    assert.ok(bar.querySelector('[data-stub="UiSplitButton"]'));
  }
});

test('bare on a desktop: the hint and the button in their row, with nothing round them', async(t) => {
  const v = await drawn(t, { narrow: false, bare: true });

  assert.equal(v.$('[data-stub="StickyBar"]'), null, 'no bar');
  const row = v.host.firstElementChild;

  assert.equal(row.dataset.stub, 'Row', 'the row is the control\'s own root');
  assert.deepEqual([...row.children].map((el) => el.dataset.stub), ['UiText', 'Spacer', 'UiSplitButton'], 'the hint left, the button right');
  const button = v.$('[data-stub="UiSplitButton"]');

  assert.deepEqual([button.dataset.block, button.dataset.faceMin, button.dataset.label], ['false', '136px', 'What changed: Workbench\'s version']);
  v.$('[data-face]').click();
  assert.deepEqual(v.picked, ['go']);
});

test('bare on a phone: the same full-width split button and its sheet, with no bar', async(t) => {
  const v = await drawn(t, { narrow: true, bare: true });

  assert.equal(v.$('[data-stub="StickyBar"]'), null, 'no bar');
  assert.equal(v.host.firstElementChild.dataset.stub, 'Stack');
  const button = v.$('[data-stub="UiSplitButton"]');

  assert.deepEqual([button.dataset.block, button.dataset.sheet], ['true', 'true'], 'full width, its caret a sheet');
  assert.equal(v.$('[data-stub="UiActionSheet"]'), null);
  v.$('[data-more]').click();
  await flush();
  assert.equal(v.$('[data-stub="UiActionSheet"]')?.getAttribute('title'), 'Workbench\'s version');
  v.$('[data-row]').click();
  await flush();
  assert.deepEqual(v.picked, ['other']);
  assert.equal(v.$('[data-stub="UiActionSheet"]'), null, 'the sheet goes as a row is picked');
});

// ── The rule, over every use ─────────────────────────────────────────────────────────────────────────────────────

/** Every .vue file under `dir`, relative to the package. */
function vueFiles(dir) {
  return fs.readdirSync(path.join(PKG, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? vueFiles(`${ dir }/${ e.name }`) : e.name.endsWith('.vue') ? [`${ dir }/${ e.name }`] : []));
}

/** The template's elements as a tree: `{ name, attrs, line, children }`. Comments are not elements. */
function tree(source) {
  const start = source.indexOf('<template>');
  const text = source.slice(start, source.lastIndexOf('</template>') + '</template>'.length);
  const root = { name: '#root', children: [] };
  const open = [root];
  const tag = /<!--[\s\S]*?-->|<\/([A-Za-z][\w-]*)\s*>|<([A-Za-z][\w-]*)((?:\s+[^\s=>/]+(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
  const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'wbr', 'source']);
  let m;

  while ((m = tag.exec(text))) {
    if (m[1]) {
      const at = open.map((e) => e.name).lastIndexOf(m[1]);

      assert.ok(at > 0, `a close tag with no open one: </${ m[1] }>`);
      open.length = at;
    } else if (m[2]) {
      const line = source.slice(0, start).split('\n').length + text.slice(0, m.index).split('\n').length - 1;
      const element = {
        name: m[2], attrs: (m[3] || '').trim().split(/\s+/).filter(Boolean), line, children: [],
      };

      open.at(-1).children.push(element);
      if (!m[4] && !VOID.has(m[2])) {
        open.push(element);
      }
    }
  }

  return root;
}

/** Every SetupAction with its parent, in `file`. */
function uses(file) {
  const found = [];
  const visit = (parent) => {
    for (const child of parent.children) {
      if (child.name === 'SetupAction') {
        found.push({ file, line: child.line, parent: parent.name, last: parent.children.at(-1) === child, bare: child.attrs.includes('bare') });
      }
      visit(child);
    }
  };

  visit(tree(read(file)));

  return found;
}

test('a SetupAction keeps its bar only as the last thing in a Card; in a row, notice, list, toast or footer it is bare', () => {
  const all = [...vueFiles('components'), ...vueFiles('pages')].filter((f) => read(f).includes('<SetupAction')).flatMap(uses);
  const where = (u) => `${ u.file }:${ u.line } (in ${ u.parent }${ u.last ? ', last' : '' })`;

  for (const u of all) {
    const foot = u.parent === 'Card' && u.last;

    assert.equal(u.bare, !foot, foot ? `${ where(u) }: a card's foot keeps its bar` : `${ where(u) }: not a card's foot, so bare`);
  }
  // Which they are, so a use moved or added is a decision someone makes.
  const kept = all.filter((u) => !u.bare).map((u) => u.file);

  assert.deepEqual(kept, [
    'components/AccessGate.vue', 'components/WorkspaceStart.vue', ...Array(6).fill('components/setup/ClusterSetup.vue'),
  ]);
  assert.deepEqual([...new Set(all.filter((u) => u.bare).map((u) => u.file))].sort(), [
    'components/AgentPanel.vue', 'components/GlobalConversations.vue', 'components/InboxPanel.vue', 'components/WorkspaceStart.vue',
    'components/room/RoomAction.vue', 'components/room/RoomSheet.vue',
    'components/setup/InstallNotice.vue', 'components/setup/RemoveDevSection.vue', 'components/version/DevVersionSection.vue',
    'components/version/StopConversationsSheet.vue', 'components/version/WhatChangedSheet.vue',
  ]);
  assert.equal(all.filter((u) => u.bare).length, 14);
});

test('the rule\'s reader finds a SetupAction\'s parent and whether it is last', () => {
  const at = (source) => {
    const file = 'components/__probe.vue';
    const real = fs.readFileSync;

    fs.readFileSync = (p, ...rest) => (String(p).endsWith('__probe.vue') ? source : real(p, ...rest));
    try {
      return uses(file).map((u) => [u.parent, u.last, u.bare]);
    } finally {
      fs.readFileSync = real;
    }
  };

  assert.deepEqual(at('<template>\n  <Card>\n    <UiText>a > b</UiText>\n    <SetupAction\n      :face="{ id: \'x\' }"\n      @pick="(id) => go(id)"\n    />\n  </Card>\n</template>'), [['Card', true, false]]);
  assert.deepEqual(at('<template>\n  <Card>\n    <SetupAction bare />\n    <!-- a note -->\n    <UiText />\n  </Card>\n</template>'), [['Card', false, true]]);
  assert.deepEqual(at('<template>\n  <UiNoticeRow>\n    <br>\n    <SetupAction bare />\n  </UiNoticeRow>\n</template>'), [['UiNoticeRow', true, true]]);
});
