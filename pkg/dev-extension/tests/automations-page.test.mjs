// The Automations page as a person meets it: a list that could not be read is not an empty one, each automation has one
// button that says what it came to in its own row, an event that repeats is one row, and a run or an event asked for
// from anywhere opens.
import test from 'node:test';
import assert from 'node:assert/strict';

import * as state from '../automation-run-state.mjs';
import * as rules from '../dev-api/automation-rules.mjs';
import { dayOf, daySay } from '../assistant-feed.mjs';
import { foldEvents } from '../automation-fold.mjs';
import * as automationWords from '../automation-words.mjs';
import * as roomWords from '../room-words.mjs';
import { agoWords } from '../time-format.mjs';
import { setupComponent } from './notes-rig.mjs';
import {
  Vue, click, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

const NOW = Date.parse('2026-05-06T12:00:00Z');

/** A split button as its presses: the face, then each row of its caret. */
const UiSplitButton = {
  props: ['options', 'menu', 'busy'],
  emits: ['pick'],
  render() {
    const press = (item, where) => Vue.h('button', { 'data-where': where, disabled: item.disabled, onClick: () => this.$emit('pick', item.id) }, item.label);

    return Vue.h('span', { 'data-split': '' }, [press(this.options[0], 'face'), ...this.menu.filter((m) => m.id).map((m) => press(m, 'caret'))]);
  },
};

/** A table as its cells, and its empty words only once it is not loading. */
const UiTable = {
  props: ['rows', 'loading', 'empty'],
  render() {
    if (this.loading) {
      return Vue.h('p', 'loading');
    }

    return Vue.h('div', this.rows.length ? this.rows.map((row) => Vue.h('div', { 'data-row': row.key || row.id }, Object.values(this.$slots).map((slot) => slot({ row })))) : [this.empty]);
  },
};
const UiEmptyState = {
  props: ['title'],
  render() {
    return Vue.h('div', [this.title, this.$slots.actions?.()]);
  },
};
const UiModal = {
  props: ['title', 'subtitle'],
  emits: ['close'],
  render() {
    return Vue.h('section', { 'data-modal': this.title }, [Vue.h('button', { 'data-close': '', onClick: () => this.$emit('close') }), this.subtitle, this.$slots.default?.()]);
  },
};
const UiDialog = { emits: ['confirm'], render() { return Vue.h('button', { 'data-confirm': '', onClick: () => this.$emit('confirm') }); } };
const ui = {
  ...Object.fromEntries(['Box', 'Card', 'Divider', 'Row', 'Spacer', 'Stack', 'UiBadge', 'UiBanner', 'UiCheckbox', 'UiChip', 'UiCode', 'UiCombobox', 'UiDot', 'UiFacts', 'UiIcon', 'UiIconButton', 'UiSkeleton', 'UiStatusLine', 'UiTab', 'UiText'].map((name) => [name, stub(name)])),
  Section:  stub('Section', { slots: ['title', 'badges', 'actions'] }),
  UiButton: stub('UiButton', { tag: 'button' }),
  UiLink:   stub('UiLink', { tag: 'a' }),
  UiSplitButton,
  UiTable,
  UiEmptyState,
  UiModal,
  UiDialog,
};
const constants = {
  DEV_PRODUCT: 'dev', BLANK_CLUSTER: '_', AGENT_EDIT_ROUTE: 'edit', DEV_API_IN_CLUSTER: 'http://dev-api', SETTINGS_ROUTE: 'settings', WORKSPACE_ROUTE: 'workspace',
};
const stamp = (iso) => `at ${ iso }`;
const defs = [{ name: 'review-mine', action: 'script', script: 'echo hi', triggers: [{ type: 'event', event: { source: 'github', names: ['pr.review-requested', 'pr.pushed'] } }] }];
const runs = [{ id: 'r1', state: 'skipped', startedAt: '2026-05-02T12:00:00Z', trigger: 'event' }];

/** room.ts's reading, for a run that waits in line. */
const roomOf = (capacity = null, takeOut = async() => {}) => ({
  room: Vue.reactive({ state: capacity ? 'read' : 'none', capacity }), watchRoom: () => () => {}, takeOut,
});

function automationsTab(over = {}) {
  const heard = {};
  const pushed = [];
  const emitted = [];
  const deps = {
    ...ui, ...constants, ...state, ...automationWords, ...roomWords, ...(over.room || roomOf()),
    exitNote:      rules.exitNote,
    NarrowMixin:   { data: () => ({ narrow: !!over.narrow }) },
    narrowed:      (headers) => headers,
    listAgents:    over.listAgents || (async() => defs),
    listRuns:      over.listRuns || (async() => runs),
    runAutomation: over.runAutomation || (async() => ({ id: 'r9' })),
    deleteAgent:   over.deleteAgent || (async() => {}),
    saveAgent:     over.saveAgent || (async() => {}),
    skillOf:       () => '',
    triggersOf:    (def) => def.triggers || [],
    DEFS_PATH:     'defs',
    STATUS_PATH:   'status',
    defsOf:        (answer) => answer?.defs || null,
    watch:         (path, cb) => {
      heard[path] = cb;

      return () => {};
    },
    subscribeNow: () => () => {},
    duration:     () => '3s',
    stamp,
    agoWords:     (at) => agoWords(at, NOW),
    EventOutcomes: stub('EventOutcomes'),
  };

  for (const name of ['AutomationAbout', 'AutomationActions', 'AutomationName', 'LastRun']) {
    deps[name] = compile(`components/automations/${ name }.vue`, deps);
  }
  const Tab = compile('components/automations/AutomationsTab.vue', deps);
  const page = mount(() => Vue.h({
    ...Tab,
    beforeCreate() {
      this.$route = { path: '/a', query: {}, hash: '' };
      this.$router = { push: (to) => pushed.push(to), replace: async() => {} };
    },
    created() {
      Tab.fetch.call(this);
    },
  }, { onRun: (id) => emitted.push(id) }));

  heard.status({ runs: { 'review-mine': runs }, attempts: {}, team: ['octo'] });

  return {
    ...page, heard, pushed, emitted,
    press: (label, where = '') => click([...page.host.querySelectorAll('button')].find((b) => b.textContent.trim() === label && (!where || b.dataset.where === where))),
    text:  () => page.host.textContent.replace(/\s+/g, ' '),
  };
}

test('a list that could not be read says so and can be tried again; only a good read says there are none', async() => {
  let answer = async() => {
    throw new Error('503');
  };
  const tab = automationsTab({ listAgents: () => answer() });

  await flush();
  assert.match(tab.text(), /Your automations could not be read\./);
  assert.doesNotMatch(tab.text(), /No automations yet/);
  answer = async() => [];
  tab.press('Try again');
  await flush();
  assert.match(tab.text(), /No automations yet/);
  assert.doesNotMatch(tab.text(), /could not be read/);
  tab.unmount();
});

test('one button: Edit on its face, the rest in its caret, and the row says a skipped run and its trigger in words', async() => {
  for (const narrow of [false, true]) {
    const tab = automationsTab({ narrow });

    await flush();
    const buttons = [...tab.host.querySelectorAll('[data-split] button')].map((b) => `${ b.dataset.where } ${ b.textContent }`);

    assert.deepEqual(buttons, ['face Edit', 'caret Run now', 'caret Disable', 'caret Delete']);
    assert.match(tab.text(), /When your review is requested or new commits are pushed/);
    assert.match(tab.text(), /Skipped\s*4 days ago/);
    assert.doesNotMatch(tab.text(), /pr\.pushed|didn't run/);
    tab.press('Edit');
    assert.equal(tab.pushed[0].params.name, 'review-mine');
    tab.unmount();
  }
});

test('a press that is refused is said in that automation\'s row, whatever the press was', async() => {
  const refuse = async() => {
    throw new Error('not yours');
  };
  const tab = automationsTab({ runAutomation: refuse, saveAgent: refuse, deleteAgent: refuse });
  const said = () => tab.host.querySelector('[data-row] [role=alert]')?.textContent.trim();

  await flush();
  tab.press('Run now');
  await flush();
  assert.equal(said(), 'Not started: not yours');
  tab.press('Disable');
  await flush();
  assert.equal(said(), 'Not disabled: not yours');
  tab.press('Delete');
  await flush();
  click(tab.host.querySelector('[data-confirm]'));
  await flush();
  assert.equal(said(), 'Not deleted: not yours');
  tab.unmount();
});

test('its runs: one that could not be read is not "Never run", and a new run is in the open list at once', async() => {
  let list = async() => {
    throw new Error('503');
  };
  const tab = automationsTab({ listRuns: () => list() });

  await flush();
  click(tab.host.querySelector('[data-testid="agent-card-review-mine"]'));
  await flush();
  assert.match(tab.text(), /Its runs could not be read/);
  assert.doesNotMatch(tab.text(), /Never run\./);
  list = async() => runs;
  tab.press('Try again');
  await flush();
  assert.equal(tab.host.querySelectorAll('[data-testid="automation-run-row"]').length, 1);
  const newer = { ...runs[0], id: 'r2', state: 'running' };

  list = async() => [newer, ...runs];
  tab.heard.status({ runs: { 'review-mine': [newer, ...runs] }, attempts: {}, team: ['octo'] });
  await flush();
  assert.equal(tab.host.querySelectorAll('[data-testid="automation-run-row"]').length, 2);
  tab.unmount();
});

// ── Events ──────────────────────────────────────────────────────────────────────────────────────────

const cost = (i, over = {}) => ({
  id: `c${ i }`, source: 'workspace', name: 'workspace.cost-update', subject: 'lte-issue-7', title: `lte-issue-7 $${ i }`, at: new Date(NOW - i * 60_000).toISOString(), matches: [], ...over,
});

function eventsTab(events, over = {}) {
  let hear;
  const emitted = [];
  const Tab = compile('components/automations/EventsTab.vue', {
    ...ui, ...constants, dayOf, daySay: (day) => daySay(day, NOW), foldEvents, agoWords, stamp,
    NarrowMixin:   { data: () => ({ narrow: false }) },
    narrowed:      (headers) => headers,
    subscribeNow:  () => () => {},
    watch:         (_path, cb) => {
      hear = cb;

      return () => {};
    },
    EVENTS_PATH:   'events',
    readEvent:     over.readEvent || (async(id) => ({ ...events.find((e) => e.id === id), payload: {} })),
    setMutes:      async(names) => names,
    OUTCOME_WORDS: {},
    outcomeTone:   () => 'done',
    listAgents:    async() => defs,
    runAutomation: over.runAutomation || (async() => ({ id: 'r9' })),
  });
  let vm;
  const page = mount(() => Vue.h(Tab, { ref: (el) => (vm = el || vm), onRun: (id) => emitted.push(id) }));

  hear({ events, mutes: [] });

  return {
    ...page, emitted, tab: () => vm, text: () => page.host.textContent.replace(/\s+/g, ' '),
  };
}

test('an event that repeats through a day is one row that says how often, and opens to the others', async() => {
  const other = cost(9, { id: 'other', name: 'stage.changed', title: 'moved' });
  const failed = cost(3, { id: 'failed', title: 'one that failed', matches: [{ automation: 'costs', outcome: 'error' }] });
  const page = eventsTab([cost(1), cost(2), failed, cost(4), cost(5), other]);

  await flush();
  assert.deepEqual([...page.host.querySelectorAll('[data-row]')].map((r) => r.dataset.row), ['c1', 'failed', 'other'], 'one that came to something else keeps its row');
  assert.match(page.text(), /4 times today/);
  click(page.host.querySelector('[data-testid="automation-event-c1"]'));
  await flush();
  assert.deepEqual([...page.host.querySelectorAll('[data-modal] [data-row]')].map((r) => r.dataset.row), ['c2', 'c4', 'c5']);
  page.unmount();
});

test('up to three of one event are drawn as they are, and never across days or subjects', () => {
  assert.equal(foldEvents([cost(1), cost(2), cost(3)]).length, 3);
  assert.equal(foldEvents([cost(1), cost(2), cost(3, { subject: 'lte-two' }), cost(4, { at: new Date(NOW - 5 * 86_400_000).toISOString() })]).length, 4);
  assert.equal(foldEvents([cost(1), cost(2), cost(3), cost(4)]).length, 1);
  assert.deepEqual(foldEvents(undefined), []);
});

test('an event panel closed while its automation is starting stays closed when that is refused', async() => {
  let refuse;
  const page = eventsTab([cost(1)], {
    runAutomation: () => new Promise((_resolve, reject) => {
      refuse = reject;
    }),
  });

  await flush();
  page.tab().show('c1');
  await flush();
  page.tab().runOn = 'review-mine';
  page.tab().runOnOpen();
  click(page.host.querySelector('[data-close]'));
  await flush();
  refuse(new Error('busy'));
  await flush();
  assert.equal(page.host.querySelector('[data-modal]'), null);
  assert.match(page.text(), /lte-issue-7/, 'and the list is still drawn');
  page.unmount();
});

test('an event no longer in the list opens from its own read, and one that is gone says so', async() => {
  const page = eventsTab([], { readEvent: async(id) => (id === 'old' ? cost(1, { id: 'old', payload: { self: true } }) : Promise.reject(new Error('No such event.'))) });

  await flush();
  page.tab().show('old');
  await flush();
  assert.ok(page.host.querySelector('[data-modal="workspace.cost-update"]'));
  page.tab().show('gone');
  await flush();
  assert.equal(page.host.querySelector('[data-modal]'), null);
  assert.equal(page.tab().error, 'That event could not be read: No such event.');
  page.unmount();
});

// ── Sources ─────────────────────────────────────────────────────────────────────────────────────────

test('a source says nothing of itself before the first answer, and offers the token first when that is what is wrong', async() => {
  let hear;
  const pushed = [];
  const UiFacts = { props: ['rows'], render() { return Vue.h('dl', this.rows.map((r) => `${ r.k } ${ r.v }`).join('; ')); } };
  const Tab = compile('components/automations/SourcesTab.vue', {
    ...ui, ...constants, UiFacts, agoWords: (at) => agoWords(at, NOW), subscribeNow: () => () => {}, EVENTS_PATH: 'events', pollNow: async() => ({}), setMutes: async(names) => names,
    watch: (_path, cb) => {
      hear = cb;

      return () => {};
    },
  });
  const page = mount(() => Vue.h({
    ...Tab,
    beforeCreate() {
      this.$router = { push: (to) => pushed.push(to.hash) };
    },
  }));
  const face = () => page.host.querySelector('[data-where=face]');

  assert.doesNotMatch(page.host.textContent, /Status/);
  assert.equal(page.host.querySelectorAll('[data-stub=UiSkeleton]').length, 3);
  hear({ sources: { github: { ok: true, login: 'octo', at: '2026-05-06T11:57:00Z' }, workspace: { live: true }, kubernetes: { watches: [], unresolved: [] } } });
  await flush();
  assert.match(page.host.textContent, /Status Connected \(@octo\); Last update 3 minutes ago/);
  assert.equal(face().textContent, 'Update now');
  hear({ sources: { github: { ok: false, login: 'octo', error: 'No GitHub token, or GitHub would not say whose it is.' } } });
  await flush();
  assert.equal(face().textContent, 'Configure token');
  click(face());
  assert.deepEqual(pushed, ['#GH_TOKEN']);
  page.unmount();
});

// ── A run ───────────────────────────────────────────────────────────────────────────────────────────

const waitingRun = { id: 'r5', kind: 'agent', state: 'requested', startedAt: '2026-05-06T11:59:00Z', trigger: 'manual' };
const entry = {
  id: 'q-5', kind: 'run', run: 'r5', automation: 'review-mine', what: 'review-mine', workspace: '', place: 4, of: 6, for: 'room', level: 'full', mine: true, mayTakeOut: true,
};

test('a run that waits for room says so, is not counted as running, and can be taken out of line; then it was skipped, not failed', async() => {
  const taken = [];
  const inLine = roomOf({ level: 'full', line: [entry], ended: [] }, async(ids) => taken.push(ids));
  const tab = automationsTab({ room: inLine, listRuns: async() => [waitingRun] });

  tab.heard.status({ runs: { 'review-mine': [waitingRun] }, attempts: {}, team: ['octo'] });
  await flush();
  assert.match(tab.text(), /Waiting for room/);
  assert.doesNotMatch(tab.text(), /Queued|1 running/);
  tab.press('Take it out of line');
  await flush();
  assert.deepEqual(taken, [['q-5']]);
  inLine.room.capacity = { level: 'full', line: [], ended: [] };
  tab.heard.status({ runs: { 'review-mine': [{ ...waitingRun, state: 'skipped', note: 'Taken out of line.' }] }, attempts: {}, team: ['octo'] });
  await flush();
  assert.match(tab.text(), /Skipped/);
  assert.equal(tab.host.querySelector('[data-stub="UiLink"][title]').title, 'at 2026-05-06T11:59:00Z · It was taken out of line.');
  assert.ok(![...tab.host.querySelectorAll('button')].some((b) => b.textContent === 'Take it out of line'));
  tab.unmount();
});

test('an older dev-api, or a reading that failed: a run is what its state says', () => {
  assert.equal(automationWords.runLine(waitingRun, null), null);
  assert.deepEqual(automationWords.runSaid(waitingRun), { word: 'Queued', tone: 'attention' });
  assert.deepEqual(automationWords.runLine({ ...waitingRun, line: entry }, null), entry, 'its own answer has it');
  assert.equal(automationWords.runLine({ ...waitingRun, line: entry }, { line: [], ended: [{ id: 'q-5' }] }), null, 'it started');
  assert.equal(automationWords.runLine({ ...waitingRun, state: 'failed', line: entry }, null), null);
  assert.equal(automationWords.runNote({ state: 'skipped', note: 'Your agent is still installing its tools.' }), 'Your agent is still installing its tools.');
});

test('the run itself says its place and that it runs by itself, with nothing to stop yet', async() => {
  let hear;
  const taken = [];
  const RunLog = setupComponent('components/automations/RunLog.vue', {
    vue:                                 Vue,
    '../../ui':                          { ...ui, UiFacts: { props: ['rows'], render() { return Vue.h('dl', this.rows.map((r) => [r.k, this.$slots[`value:${ r.k }`]?.() || r.v])); } } },
    '../../events':                      { watch: (_path, cb) => { hear = cb; return () => {}; } },
    '../../automations':                 { runPath: (id) => id, stamp, duration: () => '3s', stopRun: () => assert.fail('nothing to stop') },
    '../chat/InlineChat.vue':            { default: stub('InlineChat') },
    '../../dev-api/automation-rules.mjs': rules,
    '../../automation-run-state.mjs':    state,
    '../../automation-words.mjs':        automationWords,
    '../../room':                        roomOf({ level: 'full', line: [entry], ended: [] }, async(ids) => taken.push(ids)),
    '../../config/constants':            constants,
  });
  const page = mount(() => Vue.h(RunLog, { runId: 'r5' }));

  hear({ run: waitingRun, output: '', size: 0 });
  await flush();
  assert.match(page.host.textContent, /Waiting for room, 4th in line\. It runs by itself\./);
  assert.match(page.host.textContent, /Its conversation starts when it runs\./);
  assert.equal(page.host.querySelector('[data-testid="automation-run-stop"]'), null);
  click(page.host.querySelector('[data-testid="automation-run-take-out"]'));
  await flush();
  assert.deepEqual(taken, [['q-5']]);
  page.unmount();
});

test('a run\'s log stays when Stop is refused, and comes back after a read that failed', async() => {
  let hear;
  const RunLog = setupComponent('components/automations/RunLog.vue', {
    vue:                                 Vue,
    '../../ui':                          ui,
    '../../events':                      { watch: (_path, cb) => { hear = cb; return () => {}; } },
    '../../automations':                 { runPath: (id) => id, stamp, duration: () => '3s', stopRun: async() => Promise.reject(new Error('gone')) },
    '../chat/InlineChat.vue':            { default: stub('InlineChat') },
    '../../dev-api/automation-rules.mjs': rules,
    '../../automation-run-state.mjs':    state,
    '../../automation-words.mjs':        automationWords,
    '../../room':                        roomOf(),
    '../../config/constants':            constants,
  });
  const page = mount(() => Vue.h(RunLog, { runId: 'r1' }));
  const answer = { run: { id: 'r1', kind: 'script', state: 'running', startedAt: '2026-05-06T11:59:00Z', trigger: 'manual' }, output: 'line one', size: 8 };

  hear({ error: 'No such run.' });
  await flush();
  assert.match(page.host.textContent, /No such run\./);
  hear(answer);
  await flush();
  assert.match(page.host.textContent, /line one/);
  click(page.host.querySelector('[data-testid="automation-run-stop"]'));
  await flush();
  assert.match(page.host.textContent, /Not stopped: gone/);
  assert.match(page.host.textContent, /line one/);
  page.unmount();
});

// ── The page ────────────────────────────────────────────────────────────────────────────────────────

test('a link to a run opens it and leaves the address; its event opens in the Events tab', async() => {
  const shown = [];
  const replaced = [];
  const route = Vue.reactive({ path: '/a', query: { run: 'r7', x: '1' }, hash: '#events' });
  const RunLog = { props: ['runId'], emits: ['event'], render() { return Vue.h('button', { 'data-run': this.runId, onClick: () => this.$emit('event', 'e1') }); } };
  const tab = (name) => ({ name, methods: { show: (id) => shown.push(`${ name } ${ id }`) }, render: () => name });
  const UiTabs = { methods: { choose: (name) => shown.push(name) }, render() { return this.$slots.default(); } };
  const Page = compile('pages/Automations.vue', {
    ...ui, ...constants, Page: stub('Page'), RunLog, UiTabs,
    meNow:             { record: null, known: false },
    readMe:            async() => ({}),
    meRecordPanel:     () => ({ state: '' }),
    meRecordPanelCopy: () => ({}),
    STATUS_PATH:       'status',
    watch:             () => () => {},
    AutomationsTab:    tab('AutomationsTab'),
    EventsTab:         tab('EventsTab'),
    SourcesTab:        tab('SourcesTab'),
  });
  const page = mount(() => Vue.h({
    ...Page,
    beforeCreate() {
      this.$route = route;
      this.$router = {
        replace: async(to) => {
          replaced.push(to);
          Object.assign(route, { query: to.query, hash: to.hash });
        },
      };
    },
  }));

  await flush();
  assert.equal(page.host.querySelector('[data-run]').dataset.run, 'r7');
  assert.deepEqual(replaced[0], { path: '/a', query: { x: '1' }, hash: '#events' });
  click(page.host.querySelector('[data-run]'));
  await flush();
  assert.equal(page.host.querySelector('[data-run]'), null);
  assert.deepEqual(shown, ['events', 'EventsTab e1']);
  route.query = { run: 'r8' };
  await flush();
  assert.equal(page.host.querySelector('[data-run]').dataset.run, 'r8', 'asked for again');
  page.unmount();
});

test('until there is a team, the page\'s button sets one, whatever tab is open; then it is New automation', async() => {
  const pushed = [];
  const heard = {};
  const Tab = { props: ['teamUnset'], render() { return Vue.h('i', { 'data-unset': String(this.teamUnset) }); } };
  const Page = compile('pages/Automations.vue', {
    ...ui, ...constants, Page: stub('Page', { slots: ['actions'] }), RunLog: stub('RunLog'), UiTabs: stub('UiTabs'),
    meNow:             { record: null, known: false },
    readMe:            async() => ({}),
    meRecordPanel:     () => ({ state: '' }),
    meRecordPanelCopy: () => ({}),
    STATUS_PATH:       'status',
    watch:             (path, cb) => {
      heard[path] = cb;

      return () => {
        delete heard[path];
      };
    },
    AutomationsTab:    Tab,
    EventsTab:         stub('EventsTab'),
    SourcesTab:        stub('SourcesTab'),
  });
  const page = mount(() => Vue.h({
    ...Page,
    beforeCreate() {
      this.$route = { path: '/a', query: {}, hash: '#events' };
      this.$router = { push: (to) => pushed.push([to.name, to.hash || '']) };
    },
  }));

  assert.equal(page.host.querySelector('[data-stub="Page"]').getAttribute('phone-actions'), 'foot', 'on a phone it squeezed the line beside it into three');
  const button = () => page.host.querySelector('button');
  const said = async(status) => {
    heard.status(status);
    await flush();
    click(button());

    return [button().textContent.trim(), page.host.querySelector('[data-unset]').dataset.unset];
  };

  await flush();
  assert.equal(button().textContent.trim(), 'New automation', 'nothing is said before dev-api has answered');
  assert.deepEqual(await said({ team: [] }), ['Set your team in Settings', 'true']);
  assert.deepEqual(await said({ team: ['octo'] }), ['New automation', 'false']);
  assert.deepEqual(await said({ runs: {} }), ['New automation', 'false'], 'an answer with no team in it');
  assert.deepEqual(await said(null), ['New automation', 'false'], 'nor one that failed');
  assert.deepEqual(pushed, [['settings', '#team'], ['edit', ''], ['edit', ''], ['edit', '']]);
  assert.equal(page.host.querySelectorAll('button').length, 1);
  page.unmount();
  assert.deepEqual(Object.keys(heard), []);
});
