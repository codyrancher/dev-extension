// Quiet repeats as the browser gets them (quiet-runs spec v2): the feed and the Feed list compiled from their .vue files
// and mounted in a DOM, with ui/ stand-ins that draw their slots and keep their attributes. What is checked is the
// templates' own: a folded row's words and button, a row's mode menu, what is never offered one, and the Feed list.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileTemplate } from '@vue/compiler-sfc';
import * as feedLib from '../assistant-feed.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const dom = new JSDOM('<!doctype html><html><body></body></html>');

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Element = dom.window.Element;
globalThis.SVGElement = dom.window.SVGElement;

const Vue = await import('vue');
const { h, reactive, nextTick } = Vue;

/** A ui/ primitive's stand-in: its slots in order, its DOM attributes and listeners kept, its other props as data-p-*. */
function primitive(name) {
  return {
    name,
    inheritAttrs: false,
    render() {
      const attrs = {};

      for (const [key, value] of Object.entries(this.$attrs)) {
        if (/^(data-|aria-|on[A-Z])/.test(key) || key === 'role') {
          attrs[key] = value;
        } else if (value !== false && value !== undefined && value !== null && typeof value !== 'object') {
          attrs[`data-p-${ key }`] = String(value);
        }
      }
      const slots = Object.entries(this.$slots).map(([slot, fn]) => (slot === 'default' ? fn() : h('div', { 'data-slot': slot }, fn())));

      return h(name === 'UiButton' || name === 'UiIconButton' ? 'button' : 'div', attrs, slots.flat());
    },
  };
}

/** UiMenu's stand-in: its control (the `toggle` slot), and its rows as buttons that choose, the row in force marked. */
const Menu = {
  name:  'UiMenu',
  props: { items: { type: Array, default: () => [] }, value: { type: String, default: '' } },
  emits: ['select'],
  render() {
    return h('div', { 'data-testid': this.$attrs['data-testid'] || 'menu' }, [
      ...(this.$slots.toggle?.({ open: false, toggle: () => {} }) || []),
      ...this.items.map((item) => (item.caption ? h('p', { 'data-caption': '' }, item.caption) : h('button', {
        type: 'button', 'data-menu': item.id, 'data-on': item.id === this.value ? 'true' : null, 'data-note': item.note || null, 'aria-label': item.ariaLabel || null, onClick: () => this.$emit('select', item.id),
      }, item.label))),
    ]);
  },
};

/** UiSplitButton's stand-in: its face, then the rows behind its caret as Menu draws them, the icon of each kept. */
const Split = {
  name:  'UiSplitButton',
  props: {
    options: { type: Array, default: () => [] }, menu: { type: Array, default: () => [] }, testid: { type: String, default: '' }, moreLabel: { type: String, default: '' },
  },
  emits: ['pick'],
  render() {
    return h('div', { 'data-split': '', 'aria-label': this.moreLabel }, [
      h('button', { 'data-testid': this.testid, onClick: () => this.$emit('pick', this.options[0].id) }, this.$slots.default()),
      ...this.menu.map((item) => (item.caption ? h('p', { 'data-caption': '' }, item.caption) : h('button', {
        type: 'button', 'data-menu': item.id, 'data-icon': item.icon || null, 'data-note': item.note || null, 'aria-label': item.ariaLabel || null, onClick: () => this.$emit('pick', item.id),
      }, item.label))),
    ]);
  },
};

/** A .vue file as the page builds it: its script, with its imports handed in by name, and its compiled template. */
function sfc(rel, provide) {
  const { descriptor } = parse(read(rel), { filename: path.basename(rel) });
  const names = [];
  const values = [];
  const script = descriptor.script.content.replace(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';$/gm, (_, what, from) => {
    const list = what.startsWith('{') ? what.replace(/[{}]/g, '').split(',').map((n) => n.trim()).filter(Boolean) : [what.trim()];

    for (const name of list) {
      names.push(name);
      values.push(provide(name, from));
    }

    return '';
  }).replace('export default', 'return');
  // eslint-disable-next-line no-new-func
  const component = new Function(...names, script)(...values);
  const { code, errors } = compileTemplate({
    source: descriptor.template.content, filename: path.basename(rel), id: rel, compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, [], `${ rel } compiles`);
  // eslint-disable-next-line no-new-func
  component.render = new Function('Vue', code)(Vue);

  return component;
}

const provide = (name, from) => {
  if (from.endsWith('assistant-feed.mjs')) {
    return feedLib[name];
  }
  if (name === 'AssistantAlongside') {
    return sfc('components/assistant/AssistantAlongside.vue', provide);
  }

  return { UiMenu: Menu, UiSplitButton: Split }[name] || primitive(name);
};
const Feed = sfc('components/assistant/AssistantFeed.vue', provide);
const Sources = sfc('components/assistant/AssistantFeedSources.vue', provide);

const at = (d, h, min = 0) => new Date(2026, 11, d, h, min).toISOString();
const NOW = Date.parse(at(9, 15));
const cost = (i) => ({
  key: `run:workspace-costs:r${ i }`, fp: 'done', kind: 'automation-run', level: 'fyi', title: 'workspace-costs finished on lte-live', text: '$1 → $2', url: '/dashboard/dev/c/_/workspaces/lte-live', subject: { ref: 'lte-live' }, source: { type: 'automation', name: 'workspace-costs', run: `r${ i }` }, state: 'done', result: `lte-live: $${ 440 + i }.88 (Claude), row updated.`, updatedAt: at(9, 14, i),
});
// A failure from yesterday that dev-api left at fyi: still not routine, so in Earlier (open while it is new).
const failedOld = {
  ...cost(50), key: 'run:workspace-costs:f', state: 'failed', updatedAt: at(8, 10),
};

function mountFeed(messages, modes = {}, modeErrors = {}) {
  const state = reactive({ messages, modes, modeErrors });
  const emitted = [];
  const chosen = { row: '' };
  const host = document.createElement('div');
  const view = () => feedLib.feedOf(state.messages, {}, NOW, { modes: state.modes });

  document.body.appendChild(host);
  const app = Vue.createApp({
    render: () => h(Feed, {
      sections:   view().sections,
      now:        NOW,
      pickButton: () => null,
      modeErrors: state.modeErrors,
      onAct:      (e) => emitted.push(['act', e.action.id, e.action.automation || '']),
      onDismiss:  (m) => emitted.push(['dismiss', m.key]),
      onMode:     (e) => {
        emitted.push(['mode', e.key, e.mode]);
        chosen.row = e.row;
      },
    }),
  });

  app.mount(host);

  return {
    host, state, emitted, chosen, unmount: () => app.unmount(), all: (id) => [...host.querySelectorAll(`[data-testid="${ id }"]`)],
  };
}

const click = async(el) => {
  assert.ok(el, 'there is something to press');
  el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await nextTick();
};

test('a busy source folds by default: one row, its words, See its runs, and no Open on GitHub', async() => {
  const feed = mountFeed(Array.from({ length: 8 }, (_, i) => cost(8 - i)));
  const [row] = feed.all('assistant-message-group');

  assert.equal(feed.all('assistant-message-automation-run').length, 0, 'no run has a row of its own');
  assert.match(row.querySelector('[data-slot="title"]').textContent, /^\s*New:\s*workspace-costs\s*$/, 'new, said to a screen reader');
  assert.match(row.querySelector('[data-slot="meta"]').textContent.replace(/\s+/g, ' '), /ran 8 times today · last: lte-live \$448\.88 · 52 min ago/);
  assert.equal(row.querySelector('[data-testid="assistant-message-open-url"]'), null);
  await click(row.querySelector('[data-testid="assistant-message-open-runs"]'));
  assert.deepEqual(feed.emitted, [['act', 'open-runs', 'workspace-costs']]);
  feed.unmount();
});

test('a row\'s menu names the source, marks the mode in force and the default, and a choice is said for the source', async() => {
  const feed = mountFeed([cost(3), cost(2), cost(1)], {});
  const rows = feed.all('assistant-message-automation-run');
  const menu = rows[0].querySelector('[data-split]');

  assert.equal(rows.length, 3, 'three a day: each its own row, as before');
  assert.equal(menu.querySelector('[data-caption]').textContent, 'Show in your feed');
  assert.deepEqual([...menu.querySelectorAll('[data-menu]')].map((b) => [b.textContent, b.getAttribute('data-icon'), b.getAttribute('data-note')]), [
    ['Dismiss', null, null], ['Show each', 'icon-checkmark', 'default'], ['One row a day', null, null], ['Only what needs me', null, null],
  ]);
  assert.equal(menu.querySelector('[data-menu="mode:each"]').getAttribute('aria-label'), 'Show each, in use, the default');
  await click(menu.querySelector('[data-menu="mode:quiet"]'));
  assert.deepEqual(feed.emitted, [['mode', 'automation:workspace-costs', 'quiet']]);
  feed.state.modes = { 'automation:workspace-costs': 'quiet' };
  await nextTick();
  assert.equal(feed.all('assistant-message-automation-run').length, 0, 'saved: its routine rows go');
  feed.unmount();
});

test('a failure keeps its own row and is offered no mode', async() => {
  const feed = mountFeed([cost(2), cost(1), failedOld], { 'automation:workspace-costs': 'quiet' });
  const rows = feed.all('assistant-message-automation-run');

  assert.equal(rows.length, 1);
  assert.match(rows[0].querySelector('[data-slot="meta"]').textContent, /failed/);
  assert.equal(rows[0].querySelector('[data-menu^="mode:"]'), null);
  feed.unmount();
});

test('dismissing a folded row dismisses it as a whole', async() => {
  const feed = mountFeed([cost(2), cost(1)], { 'automation:workspace-costs': 'day' });

  await click(feed.all('assistant-message-group')[0].querySelector('[data-menu="dismiss"]'));
  assert.equal(feed.emitted[0][0], 'dismiss');
  assert.match(feed.emitted[0][1], /^group:automation:workspace-costs\|2026-12-09\|$/);
  feed.unmount();
});

test('the Feed list: each source with its mode, whose it is, a choice and Reset for one the person set', async() => {
  const sources = feedLib.feedSources([...Array.from({ length: 7 }, (_, i) => cost(i)), {
    ...cost(1), key: 'run:other:1', source: { type: 'automation', name: 'review-new-commits' },
  }], { 'automation:review-new-commits': 'quiet' }, NOW);
  const emitted = [];
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => h(Sources, { sources, onMode: (e) => emitted.push([e.key, e.mode]), onClose: () => emitted.push(['close']) }) });

  app.mount(host);
  const rows = [...host.querySelectorAll('[data-testid="assistant-feed-source"]')];

  assert.deepEqual(rows.map((r) => [r.querySelector('[data-slot="title"]').textContent.trim(), r.querySelector('[data-slot="meta"]').textContent.trim(), r.querySelector('[data-testid="assistant-feed-source-mode"]').textContent.trim()]), [
    ['workspace-costs', 'Automation · the default · 7 this week', 'One row a day'],
    ['review-new-commits', 'Automation · set by you · 1 this week', 'Only what needs me'],
  ]);
  assert.equal(rows[0].querySelector('[data-testid="assistant-feed-source-reset"]'), null, 'the default: nothing to reset');
  await click(rows[0].querySelector('[data-menu="mode:each"]'));
  await click(rows[1].querySelector('[data-testid="assistant-feed-source-reset"]'));
  assert.deepEqual(emitted, [['automation:workspace-costs', 'each'], ['automation:review-new-commits', '']]);
  app.unmount();
});

// The review of 2026-12-09 (quiet-runs review, 1 and 3).

test('a refused save is said on the row it was chosen on, and nowhere else in the feed', async() => {
  const GROUP = 'group:automation:workspace-costs|2026-12-09|';
  const feed = mountFeed(Array.from({ length: 8 }, (_, i) => cost(8 - i)), {}, {
    'automation:workspace-costs': { say: 'Couldn\'t save this: the Workbench service does not know this setting yet', row: GROUP },
  });
  const [row] = feed.all('assistant-message-group');
  const line = row.querySelector('[data-testid="assistant-message-mode-error"]');

  assert.equal(line.textContent.trim(), 'Couldn\'t save this: the Workbench service does not know this setting yet');
  assert.equal(line.getAttribute('role'), 'alert', 'read out when it comes');
  await click(row.querySelector('[data-menu="mode:each"]'));
  assert.deepEqual(feed.emitted, [['mode', 'automation:workspace-costs', 'each']]);
  assert.equal(feed.chosen.row, GROUP, 'a choice carries the row it was made on');
  feed.state.modeErrors = { 'automation:workspace-costs': { say: 'Couldn\'t save this: HTTP 503', row: 'run:workspace-costs:r1' } };
  await nextTick();
  assert.equal(feed.all('assistant-message-mode-error').length, 0, 'chosen from another row (or the Feed list): not on this one');
  feed.unmount();
});

test('under a failure\'s card: its running run as it is, and a day\'s finished runs in one line that opens them', async() => {
  const failed = {
    ...cost(99), key: 'run:workspace-costs:failed', state: 'failed', level: 'needs', updatedAt: at(9, 14, 59),
  };
  const running = {
    ...cost(98), key: 'run:workspace-costs:running', state: 'running', fp: 'running', result: '', updatedAt: at(9, 14, 58),
  };
  const finished = Array.from({ length: 216 }, (_, i) => ({ ...cost(i), updatedAt: at(9, 10 + Math.floor((215 - i) / 60), (215 - i) % 60) }));
  const feed = mountFeed([failed, running, ...finished]);
  const lines = feed.all('assistant-message-alongside');

  assert.deepEqual(lines.map((l) => l.textContent.replace(/\s+/g, ' ').trim()), [
    'Your workspace-costs automation is on it',
    'and 216 finished runs today · See its runs',
  ]);
  await click(lines[1].querySelector('[data-testid="assistant-message-alongside-runs"]'));
  assert.deepEqual(feed.emitted, [['act', 'open-runs', 'workspace-costs']]);
  feed.state.modes = { 'automation:workspace-costs': 'quiet' };
  await nextTick();
  assert.deepEqual(feed.all('assistant-message-alongside').map((l) => l.textContent.replace(/\s+/g, ' ').trim()), ['Your workspace-costs automation is on it'], 'Only what needs me: none of the finished');
  feed.state.modes = { 'automation:workspace-costs': 'each' };
  await nextTick();
  assert.equal(feed.all('assistant-message-alongside').length, 217, 'Show each: a line a run');
  feed.unmount();
});

test('the Feed list says a refused save on its source\'s row', () => {
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({
    render: () => h(Sources, {
      sources: [
        { key: 'automation:workspace-costs', kind: 'automation', name: 'workspace-costs', mode: 'day', default: 'day', saved: false, week: 282 },
        { key: 'automation:review-new-commits', kind: 'automation', name: 'review-new-commits', mode: 'each', default: 'each', saved: false, week: 5 },
      ],
      errors: { 'automation:review-new-commits': { say: 'Couldn\'t save this: HTTP 503', row: '' } },
    }),
  });

  app.mount(host);
  const rows = [...host.querySelectorAll('[data-testid="assistant-feed-source"]')];

  assert.deepEqual(rows.map((r) => r.querySelector('[data-testid="assistant-feed-source-error"]')?.textContent.trim() || ''), ['', 'Couldn\'t save this: HTTP 503']);
  assert.equal(rows[1].querySelector('[data-testid="assistant-feed-source-error"]').getAttribute('role'), 'alert');
  app.unmount();
});
