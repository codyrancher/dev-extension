// The Assistant's cards as the browser gets them (assistant-cards review round 1, 3, 8, 9, 11, 13 and 19): the feed and
// the card's buttons, and the host that runs the board off My Work, compiled from their .vue files and mounted in a DOM.
// The ui/ primitives are stand-ins that draw their slots and keep their attributes, so what is checked is the feed's own
// template and script: what a press does, what asks first, what is said, and what is held.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileTemplate } from '@vue/compiler-sfc';
import * as feedLib from '../assistant-feed.mjs';
import { layoutOf } from '../home-layout.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');

// Vue's DOM runtime looks for a document when it loads, so the DOM comes first.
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
      if (name === 'UiButton') {
        attrs.type = 'button';
      }
      const slots = Object.entries(this.$slots).map(([slot, fn]) => (slot === 'default' ? fn() : h('div', { 'data-slot': slot }, fn())));

      return h(name === 'UiButton' ? 'button' : 'div', attrs, slots.flat());
    },
  };
}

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

const ui = (name, from) => (/\/ui$/.test(from) ? primitive(name) : undefined);
const CardActions = sfc('components/assistant/AssistantCardActions.vue', ui);
const lib = (name, from) => (from.endsWith('assistant-feed.mjs') ? feedLib[name] : ui(name, from));
const own = { AssistantCardActions: CardActions, AssistantAlongside: sfc('components/assistant/AssistantAlongside.vue', lib) };
const Feed = sfc('components/assistant/AssistantFeed.vue', (name, from) => own[name] || lib(name, from));

const REPO = 'rancher/dashboard';
const NOW = Date.parse('2026-12-09T12:00:00Z');
const ref = (n) => `${ REPO }#${ n }`;
const message = (n, extra = {}) => ({
  key: ref(n), fp: `rr|${ n }`, kind: 'review-requested', level: 'needs', title: `Pull request ${ n }`, url: `https://github.com/${ REPO }/pull/${ n }`, subject: { ref: ref(n) }, updatedAt: new Date(NOW - 60_000).toISOString(), ...extra,
});
/** A Workbench card as the board lends it (NextUpWidget assistantCard). */
const card = (extra = {}) => ({
  label: 'Start the review', starts: true, does: 'starts a review agent in its workspace', section: 'mine', sectionTitle: 'Your turn', line: 'Your review was asked for', busy: false, error: '', note: '', openWorkspace: { label: 'Open workspace', makes: true, hint: 'None yet: makes one, starts no agent', making: false, press: () => {} }, press: () => {}, ...extra,
});

/** The feed mounted with what the dock hands it; `state` changes it as the dock would. */
function mountFeed({ messages, cards, waiting = false }) {
  const state = reactive({ messages, cards, waiting });
  const emitted = [];
  const host = document.createElement('div');
  const view = () => feedLib.feedOf(state.messages, {}, NOW, { sectionOf: (r) => state.cards[r]?.section || '', waiting: state.waiting });

  document.body.appendChild(host);
  const app = Vue.createApp({
    render: () => h(Feed, {
      sections:         view().sections,
      waiting:          view().waiting,
      now:              NOW,
      pickButton:       (r) => state.cards[r] || null,
      onPick:           (e) => emitted.push(['pick', e.pick.ref]),
      onAct:            (e) => emitted.push(['act', e.action.id]),
      onOpenWorkspace:  (e) => emitted.push(['open-workspace', e.pick.ref]),
      onDismiss:        (m) => emitted.push(['dismiss', m.key]),
    }),
  });

  app.mount(host);
  const all = (id) => [...host.querySelectorAll(`[data-testid="${ id }"]`)];
  // A message's own block: its card or its row, by the title it reads by.
  const block = (title) => [...host.querySelectorAll('[data-testid^="assistant-message-"]')].find((el) => el.querySelector('[data-slot="title"]')?.textContent.includes(title));

  return {
    host, state, emitted, all, block, unmount: () => app.unmount(),
  };
}

const click = async(el) => {
  assert.ok(el, 'there is something to press');
  el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await nextTick();
};
const inside = (el, id) => el?.querySelector(`[data-testid="${ id }"]`) || null;

test('every start asks first in its place, on a Needs-you card, on a held row and on a pick; Not now takes it back', async() => {
  const cards = {
    [ref(1)]: card(),
    [ref(4)]: card({ section: 'theirs', sectionTitle: 'Waiting on others' }),
    [ref(5)]: card(),
  };
  const messages = [message(1), message(4), {
    key: 'ask-1', fp: 's|1', kind: 'suggestion', level: 'idea', title: 'What next', updatedAt: new Date(NOW).toISOString(), picks: [{ ref: ref(5), title: 'Pick five', url: `https://github.com/${ REPO }/pull/5` }],
  }];
  const feed = mountFeed({ messages, cards });
  const places = [
    ['a Needs-you card', feed.block('Pull request 1'), 'assistant-message-card', 'assistant-message-confirm', 'assistant-message-cancel', ref(1)],
    ['a held row', feed.block('Pull request 4'), 'assistant-message-card', 'assistant-message-confirm', 'assistant-message-cancel', ref(4)],
    ['a pick', feed.host.querySelector('[data-testid="assistant-pick-1"]'), 'assistant-pick-press', 'assistant-pick-confirm', 'assistant-pick-cancel', ref(5)],
  ];

  assert.equal(feed.block('Pull request 4').getAttribute('data-p-data-held') ?? feed.block('Pull request 4').getAttribute('data-held'), 'theirs', 'Waiting on others: a held row');
  for (const [where, el, face, confirm, cancel, r] of places) {
    await click(inside(el, face));
    assert.deepEqual(feed.emitted, [], `${ where }: the first press only asks`);
    assert.match(el.textContent, new RegExp(`Start the review on dashboard#${ r.split('#')[1] }\\? It starts a review agent in its workspace\\.`), `${ where }: says what it does`);
    await click(inside(el, cancel));
    assert.equal(inside(el, confirm), null, `${ where }: Not now takes it back`);
    await click(inside(el, face));
    await click(inside(el, confirm));
    assert.deepEqual(feed.emitted, [['pick', r]], `${ where }: the confirm starts it, once`);
    feed.emitted.length = 0;
  }
  feed.unmount();
});

test('a run that waits for room says its place in its row, under a card, and beside a start, never that it is on it', async() => {
  const waits = (n, extra = {}) => message(n, {
    key: `run:triage:r${ n }`, fp: 'requested', kind: 'automation-run', level: 'fyi', state: 'requested', title: 'triage is waiting for room', text: '', url: '', source: { type: 'automation', name: 'triage' }, line: { place: 2 }, ...extra,
  });
  const feed = mountFeed({ messages: [message(1), waits(1), waits(2, { subject: null })], cards: { [ref(1)]: card() } });
  const words = (el) => el.textContent.replace(/\s+/g, ' ').trim();
  const row = () => feed.block('triage is');

  assert.match(words(row()), /Your triage automation · waiting for room, 2nd in line · /);
  assert.deepEqual(feed.all('assistant-message-alongside').map(words), ['Your triage automation is waiting for room, 2nd in line']);
  await click(inside(feed.block('Pull request 1'), 'assistant-message-card'));
  assert.match(words(feed.block('Pull request 1')), /It starts a review agent in its workspace\. Your triage automation is waiting for room, 2nd in line\./);
  // Its wait over, dev-api sends no `line`.
  feed.state.messages = [message(1), waits(1, { line: undefined }), waits(2, { subject: null, line: undefined, title: 'triage is about to start' })];
  await nextTick();
  assert.match(words(row()), /Your triage automation · about to start · /);
  assert.match(words(feed.block('Pull request 1')), /Your triage automation is on it already\./);
  feed.unmount();
});

test('a face that starts nothing goes at once; a face whose start is under way does nothing', async() => {
  const feed = mountFeed({
    messages: [message(1), message(2)],
    cards:    { [ref(1)]: card({ label: 'Go through 4 findings', starts: false }), [ref(2)]: card({ busy: true }) },
  });

  await click(inside(feed.block('Pull request 1'), 'assistant-message-card'));
  assert.deepEqual(feed.emitted, [['pick', ref(1)]]);
  feed.emitted.length = 0;
  const busy = inside(feed.block('Pull request 2'), 'assistant-message-card');

  assert.equal(busy.getAttribute('data-p-busy'), 'true', 'drawn busy');
  assert.notEqual(busy.getAttribute('data-p-keep-focus'), null, 'busy without giving up focus');
  await click(busy);
  assert.deepEqual(feed.emitted, [], 'pressed again while it starts: nothing');
  feed.unmount();
});

test('a face being counted is the board\'s placeholder, beside Open workspace, and nothing else is offered in its place', async() => {
  const feed = mountFeed({ messages: [message(1)], cards: { [ref(1)]: card({ label: '', counting: true, starts: false }) } });
  const el = feed.block('Pull request 1');

  assert.ok(inside(el, 'assistant-message-card-counting'), 'the placeholder');
  assert.equal(inside(el, 'assistant-message-card'), null, 'no face yet');
  assert.equal(inside(el, 'assistant-message-open-url'), null, 'and never the message\'s own Open the pull request meanwhile');
  await click(inside(el, 'assistant-message-open-workspace'));
  assert.deepEqual(feed.emitted, [['open-workspace', ref(1)]], 'Open workspace is there already');
  feed.state.cards = { [ref(1)]: card({ label: 'Go through 4 findings', starts: false }) };
  await nextTick();
  assert.equal(inside(feed.block('Pull request 1'), 'assistant-message-card').textContent.trim(), 'Go through 4 findings', 'counted: its face');
  feed.unmount();
});

test('the card\'s buttons say nothing while its start or its workspace is under way, wherever they are drawn', async() => {
  const state = reactive({ card: card({ busy: true, openWorkspace: { ...card().openWorkspace, making: true } }) });
  const emitted = [];
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => h(CardActions, { card: state.card, title: 'Pull request 1', onPress: () => emitted.push('press'), onOpenWorkspace: () => emitted.push('open-workspace') }) });

  app.mount(host);
  await click(inside(host, 'assistant-message-card'));
  await click(inside(host, 'assistant-message-open-workspace'));
  assert.deepEqual(emitted, [], 'busy and making: nothing');
  state.card = card();
  await nextTick();
  await click(inside(host, 'assistant-message-card'));
  await click(inside(host, 'assistant-message-open-workspace'));
  assert.deepEqual(emitted, ['press', 'open-workspace'], 'once done: each goes');
  app.unmount();
});

test('a held row says where its card is, keeps its state mark, its line, Open workspace and the error line', async() => {
  const cards = {
    [ref(2)]: card({
      label: 'Open it', starts: false, section: 'moving', sectionTitle: 'In progress', line: 'The agent is at it', error: 'Could not open the workspace.',
    }),
    [ref(3)]: card({
      label: 'Unsnooze', starts: false, section: 'snoozed', sectionTitle: 'Snoozed until Thu 9:00 AM', openWorkspace: null,
    }),
  };
  const run = {
    key: 'run-2', fp: 'run|2', kind: 'automation-run', level: 'fyi', title: 'Pull request 2', subject: { ref: ref(2) }, source: { name: 'review-when-ready' }, state: 'running', conversation: 'c2', updatedAt: new Date(NOW).toISOString(),
  };
  const feed = mountFeed({ messages: [message(2), run, message(3)], cards });
  const running = feed.block('Pull request 2');
  const snoozed = feed.block('Pull request 3');

  assert.equal(inside(running, 'assistant-message-held').textContent.trim(), 'In progress');
  assert.equal(running.getAttribute('data-p-state'), 'running', 'its state mark: running');
  assert.equal(inside(running, 'assistant-message-card-line').textContent.trim(), 'The agent is at it', 'the card\'s own words come with its face');
  assert.equal(inside(running, 'assistant-message-open-workspace').textContent.trim(), 'Open workspace');
  assert.equal(inside(running, 'assistant-message-card-error').getAttribute('role'), 'alert');
  assert.equal(inside(running, 'assistant-message-card-error').textContent.trim(), 'Could not open the workspace.');
  assert.equal(inside(snoozed, 'assistant-message-held').textContent.trim(), 'Snoozed until Thu 9:00 AM');
  assert.match(inside(running, 'assistant-message-alongside').textContent, /Your review-when-ready automation/, 'the automation on it stays said on it');
  assert.equal(feed.all('assistant-message-automation-run').length, 0, 'folded under its held message, not a row of its own');
  assert.equal(inside(snoozed, 'assistant-message-card').textContent.trim(), 'Unsnooze', 'a snoozed card lends Unsnooze');
  await click(inside(snoozed, 'assistant-message-card'));
  assert.deepEqual(feed.emitted, [['pick', ref(3)]], 'Unsnooze starts nothing, so it does not ask');
  feed.unmount();
});

test('Open workspace that makes one says so where it is seen, says it is making one, and a pick keeps its error line', async() => {
  const making = card({ openWorkspace: { label: 'Open workspace', makes: true, hint: 'None yet: makes one, starts no agent', making: true, press: () => {} } });
  const feed = mountFeed({
    messages: [message(1), message(7), {
      key: 'ask-1', fp: 's|1', kind: 'suggestion', level: 'idea', title: 'What next', updatedAt: new Date(NOW).toISOString(), picks: [{ ref: ref(8), title: 'Pick eight', url: '' }],
    }],
    cards: { [ref(1)]: card(), [ref(7)]: making, [ref(8)]: card({ error: 'The workspace could not be made.' }) },
  });
  const fresh = feed.block('Pull request 1');

  assert.equal(inside(fresh, 'assistant-message-open-hint').textContent.trim(), 'None yet: makes one, starts no agent');
  await click(inside(fresh, 'assistant-message-open-workspace'));
  assert.deepEqual(feed.emitted, [['open-workspace', ref(1)]], 'it makes one, with no confirm: no agent starts');
  const busy = inside(feed.block('Pull request 7'), 'assistant-message-open-workspace');

  assert.equal(busy.textContent.trim(), 'Making a workspace…');
  assert.notEqual(busy.getAttribute('data-p-keep-focus'), null);
  assert.match([...feed.block('Pull request 7').querySelectorAll('[role="status"]')].map((el) => el.textContent).join(''), /Making a workspace for “Pull request 7”…/, 'announced');
  await click(busy);
  assert.equal(feed.emitted.length, 1, 'pressed again while it is made: nothing');
  const pick = feed.host.querySelector('[data-testid="assistant-pick-1"]');

  assert.equal(inside(pick, 'assistant-pick-card-error').textContent.trim(), 'The workspace could not be made.');
  feed.unmount();
});

test('Needs you holds its order while the pointer or the focus is in it, and takes the new one once both leave', async() => {
  const cards = { [ref(1)]: card({ label: 'Open it', starts: false }), [ref(2)]: card({ label: 'Open it', starts: false }) };
  const feed = mountFeed({ messages: [message(1), message(2)], cards });
  const root = feed.host.querySelector('[data-testid="assistant-feed"]');
  const needsYou = () => [...feed.host.querySelectorAll('[data-testid="assistant-feed-now"] [data-slot="title"]')].map((el) => el.textContent.trim());

  assert.deepEqual(needsYou(), ['Pull request 1', 'Pull request 2']);
  root.dispatchEvent(new dom.window.Event('pointerenter'));
  await nextTick();
  feed.state.cards = { ...cards, [ref(1)]: card({ label: 'Open it', starts: false, section: 'moving' }) };
  feed.state.messages = [message(3), message(1), message(2)];
  await nextTick();
  assert.deepEqual(needsYou(), ['Pull request 1', 'Pull request 2', 'Pull request 3'], 'held: the one that left stays, the new one comes last');
  root.dispatchEvent(new dom.window.Event('pointerleave'));
  root.dispatchEvent(new dom.window.FocusEvent('focusin'));
  await nextTick();
  assert.deepEqual(needsYou(), ['Pull request 1', 'Pull request 2', 'Pull request 3'], 'the focus in it holds it too');
  root.dispatchEvent(new dom.window.FocusEvent('focusout', { relatedTarget: null }));
  await nextTick();
  assert.deepEqual(needsYou(), ['Pull request 3', 'Pull request 2'], 'let go: In progress leaves Needs you');
  feed.unmount();
});

test('while the board is read, the messages about its cards wait, and the feed says so', async() => {
  const feed = mountFeed({
    messages: [message(1), message(9, { kind: 'agent-asking', level: 'asking', conversation: 'c9', live: true })], cards: {}, waiting: true,
  });

  assert.equal(feed.all('assistant-feed-waiting')[0].textContent.trim(), 'Reading your Workbench…');
  assert.equal(feed.block('Pull request 1'), undefined, 'no fallback button that changes a moment later');
  assert.ok(feed.block('Pull request 9'), 'an agent asking does not wait');
  feed.state.waiting = false;
  feed.state.cards = { [ref(1)]: card() };
  await nextTick();
  assert.deepEqual(feed.all('assistant-feed-waiting'), []);
  assert.equal(inside(feed.block('Pull request 1'), 'assistant-message-card').textContent.trim(), 'Start the review');
  feed.unmount();
});

// ── The host that runs the board off My Work (WorkbenchCards.vue) ──

/** WorkbenchCards with what it reads and holds counted; `timers` runs its timeouts when the test says. */
function cardsHost() {
  const live = reactive({ boardDrawn: false, cardsExpected: false });
  const layoutSource = reactive({ read: false, doc: undefined });
  const counts = {
    layoutReads: 0, holds: 0, releases: 0,
  };
  const timers = [];
  const hold = () => {
    counts.holds += 1;

    return () => {
      counts.releases += 1;
    };
  };
  const Board = { name: 'NextUpWidget', props: ['widget', 'headless'], render: () => h('i', { 'data-testid': 'hidden-board' }) };
  const deps = {
    defineAsyncComponent: () => Board,
    reactive,
    assistantLive:        live,
    layoutOf,
    layoutSource,
    readLayout:           () => {
      counts.layoutReads += 1;
    },
    useSources:    hold,
    setHomeStore:  () => {},
    watchNextUp:   () => () => {},
    watchDuty:     () => () => {},
    WIDGETS:       { 'next-up': { sources: ['queue'] } },
  };
  const { descriptor } = parse(read('components/assistant/WorkbenchCards.vue'), { filename: 'WorkbenchCards.vue' });
  const script = descriptor.script.content.replace(/^import[\s\S]*?;$/gm, '').replace('export default', 'return');
  // Its timers are the test's, so "a few seconds later" is a step of the test.
  // eslint-disable-next-line no-new-func
  const component = new Function(...Object.keys(deps), 'setTimeout', 'clearTimeout', script)(...Object.values(deps), (fn, ms) => timers.push({ fn, ms }) - 1, (id) => {
    if (timers[id]) {
      timers[id].fn = () => {};
    }
  });
  const { code } = compileTemplate({ source: descriptor.template.content, filename: 'WorkbenchCards.vue', id: 'wc', compilerOptions: { mode: 'function' } });

  // eslint-disable-next-line no-new-func
  component.render = new Function('Vue', code)(Vue);
  const mount = () => {
    const el = document.createElement('div');

    document.body.appendChild(el);
    const app = Vue.createApp({ render: () => h(component) });

    app.mount(el);

    return { el, unmount: () => app.unmount() };
  };
  const run = (ms) => timers.filter((t) => t.ms === ms).forEach((t) => {
    const fn = t.fn;

    t.fn = () => {};
    fn();
  });

  return {
    live, layoutSource, counts, mount, run,
  };
}

test('one host runs the board where My Work does not draw it, reading the layout once; the next host takes over with no restart', async() => {
  const { live, layoutSource, counts, mount, run } = cardsHost();
  const page = mount();
  const dock = mount();

  assert.equal(counts.layoutReads, 1, 'read once, not followed');
  assert.equal(live.cardsExpected, true, 'the Assistant waits for it');
  Object.assign(layoutSource, { read: true, doc: undefined });
  await nextTick();
  assert.equal(page.el.querySelectorAll('[data-testid="hidden-board"]').length + dock.el.querySelectorAll('[data-testid="hidden-board"]').length, 1, 'one board, whatever mounts a host');
  assert.equal(page.el.querySelectorAll('[data-testid="hidden-board"]').length, 1, 'the first host runs it');
  assert.equal(counts.holds, 1);
  // My Work draws its own: the hidden board goes, what it reads stays.
  live.boardDrawn = true;
  await nextTick();
  assert.equal(page.el.querySelectorAll('[data-testid="hidden-board"]').length, 0);
  assert.deepEqual([counts.holds, counts.releases], [1, 0], 'no restart on entering My Work');
  live.boardDrawn = false;
  await nextTick();
  // The page's host goes (to a Rancher page); the dock's takes over, and what was read is let go only after it has.
  page.unmount();
  await nextTick();
  assert.equal(dock.el.querySelectorAll('[data-testid="hidden-board"]').length, 1, 'the dock runs it now');
  assert.deepEqual([counts.holds, counts.releases], [2, 0], 'the dock holds it before the page\'s hold is let go');
  run(5000);
  assert.deepEqual([counts.holds, counts.releases], [2, 1], 'the page host\'s hold let go after the dock\'s began: never at zero');
  dock.unmount();
  assert.equal(live.cardsExpected, false);
});

test('nothing runs or is read past the layout when My Work\'s layout has no Next up; a board that never comes stops the wait', async() => {
  const { live, layoutSource, counts, mount, run } = cardsHost();
  const host = mount();

  run(15_000);
  assert.equal(live.cardsExpected, false, 'waited long enough: the messages show with their own buttons');
  Object.assign(layoutSource, { read: true, doc: { widgets: [{ type: 'pull-requests', id: 'prs' }] } });
  await nextTick();
  assert.deepEqual([counts.layoutReads, counts.holds, host.el.querySelectorAll('[data-testid="hidden-board"]').length, live.cardsExpected], [1, 0, 0, false]);
  host.unmount();
});
