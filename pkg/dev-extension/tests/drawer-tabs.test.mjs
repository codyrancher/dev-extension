// The drawer's tabs. A rename read the list again and took it whole, and the list just after one can be from before a
// conversation started a moment ago: its tab, and the chat in it, went. And what went wrong with a press on the Assistant's
// tab was said only when there were no conversations at all, so a prompt that could not start one did nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AGENT_LIST_UNREAD } from '../agent-start.mjs';
import { compile, read, Vue } from './sfc-mount-rig.mjs';

const SOURCE = read('components/AgentPanel.vue');

/** A component's options, its imports stood in for by `deps` or by nothing. */
function optionsOf(file, deps) {
  const source = read(file).replace(/^import '[^']+';$/gm, '');
  const names = [...source.matchAll(/^import\s+([\s\S]*?)\s+from\s+'[^']+';$/gm)].flatMap(([, what]) => what.replace(/[{}]/g, ',').split(',').map((n) => n.trim().split(/\s+as\s+/).at(-1)).filter(Boolean));

  return compile(file, { ...Object.fromEntries(names.map((n) => [n, () => undefined])), ...deps }, source);
}

/** The open drawer, as far as its tabs need one. */
const drawer = (deps, state) => Vue.reactive({
  ...optionsOf('components/AgentPanel.vue', deps).methods, remember() {}, sessions: [], optimisticIds: [], seen: [], active: '', defaultCli: '', narrow: false, error: '', ...state,
});
const names = (panel) => panel.sessions.map((s) => `${ s.id }:${ s.title }`);

test('a rename keeps the tab of a conversation the list has not caught up with', async() => {
  const panel = drawer({
    renameAgentSession: async() => {}, panelSessions: async() => [{ id: 'one', title: 'One' }], conversationLabel: () => 'New',
  }, { sessions: [{ id: 'one', title: 'One' }] });

  panel.select('two');
  await panel.renameTo('one', 'The first');
  assert.deepEqual(names(panel), ['one:The first', 'two:New']);
});

test('a rename the pod refuses is put back, and said', async() => {
  const panel = drawer({
    renameAgentSession: async() => {
      throw new Error('not now');
    },
  }, { sessions: [{ id: 'one', title: 'One' }] });
  const going = panel.renameTo('one', 'The first');

  assert.deepEqual(names(panel), ['one:The first'], 'at once');
  await going;
  assert.deepEqual([names(panel), panel.error], [['one:One'], 'not now']);
});

test('a fork opens on a phone though the list has not caught up with it', async() => {
  const opened = [];
  const list = Vue.reactive({
    ...optionsOf('components/GlobalConversations.vue', { forkAgentSession: async() => 'two' }).methods,
    sessions: [{ id: 'one', title: 'One', cli: 'agy' }],
    forking:  '',
    async refresh() {},
    open:     (s) => opened.push([s.id, s.cli]),
  });

  await list.fork(list.sessions[0]);
  assert.deepEqual([opened, list.error, list.forking], [[['two', 'agy']], '', '']);
});

test('what went wrong is said on the Assistant\'s tab too, where a prompt or an ask is pressed', () => {
  for (const what of ['quietLine', 'error']) {
    assert.match(SOURCE, new RegExp(`v-if="${ what } && !byId\\(active\\)"`), what);
  }
});

test('Suggested work asks for GitHub with the agent, and starts nothing while either is not there', async() => {
  const asked = [];
  const made = [];
  let ready = false;
  const panel = drawer({
    requireSetup:       async(needs, why) => (asked.push([...needs, why]), ready),
    createConversation: async(body) => (made.push(body.prompt), { id: 'one' }),
    whenAgentUp:        (make) => make(),
  }, { $refs: {}, watchPending() {} });

  await panel.askAssistant({ text: 'What should I review next?' });
  assert.deepEqual([asked, made, panel.assistantBusy], [[['agent', 'github', 'Suggested work is picked from your pull requests and issues on GitHub.']], [], undefined]);
  ready = true;
  await panel.askAssistant({ text: 'What should I review next?' });
  assert.deepEqual([made, panel.assistantError], [['What should I review next?'], '']);
});

/** What the panel needs to read its list: an agent that answers `lists` in turn (an Error is a refusal), and the kept drawer. */
function reading(lists, { kept = {}, ...state } = {}) {
  const store = { active: '', order: [], ...kept };
  const deps = {
    ensureAgentCredential: async() => 'user-a',
    panelSessions:         async() => {
      const next = lists.length > 1 ? lists.shift() : lists[0];

      if (next instanceof Error) {
        throw next;
      }

      return next;
    },
    agentSessions:         async() => [],
    whenAgentUp:           (make) => make(),
    arrange:               (list) => list,
    readDrawerState:       () => ({ ...store }),
    writeDrawerState:      (now) => Object.assign(store, now),
    conversationLabel:     (id) => id,
    AGENT_LIST_UNREAD,
  };
  const options = optionsOf('components/AgentPanel.vue', deps);

  return {
    store,
    panel: Vue.reactive({
      ...options.methods, sessions: [], optimisticIds: [], seen: [], active: '', defaultCli: '', narrow: false, error: '', unread: false, loading: false, restoredTab: false, open: true, placement: 'right', geometry: {}, order: [], $refs: {}, ...state,
    }),
    quiet: (panel) => options.computed.quietLine.call({ tokenEnded: false, agentLine: null, ...panel }),
  };
}
const refused = Object.assign(new Error('dev-api answered 502: agents-api did not answer (stopped)'), { status: 502 });

test('a list that could not be read is said quietly, without a service\'s name, and read again until it is', async() => {
  const { panel, quiet } = reading([refused, refused, [{ id: 'one', title: 'One' }]]);

  await panel.refresh();
  assert.equal(panel.error, '');
  assert.match(quiet(panel), /^Your conversations can't be read just now\. /);
  assert.doesNotMatch(quiet(panel), /502|agents-api|dev-api/);
  assert.equal(quiet({ ...panel, agentLine: { state: 'starting' } }), '', 'the agent\'s own line says why');
  await panel.pollStates();
  assert.ok(quiet(panel), 'still not answered');
  await panel.pollStates();
  assert.deepEqual([quiet(panel), names(panel)], ['', ['one:One']], 'nobody pressed anything');
});

test('the phone\'s list says it and reads it again the same way, and keeps a conversation started while it was read', async() => {
  let answer;
  const list = Vue.reactive({
    ...optionsOf('components/GlobalConversations.vue', {
      ensureAgentCredential: async() => {}, panelSessions: () => answer(), whenAgentUp: (make) => make(), arrange: (l) => l, readDrawerState: () => ({}),
    }).methods,
    sessions: [], error: '', unread: false, loading: false, chat: '',
  });

  answer = async() => {
    throw refused;
  };
  await list.refresh();
  assert.deepEqual([list.error, list.unread], ['', true]);
  answer = async() => {
    list.sessions = [...list.sessions, { id: 'new', title: 'New' }];

    return [{ id: 'one', title: 'One' }];
  };
  await list.pollStates();
  assert.deepEqual([list.unread, names(list)], [false, ['one:One', 'new:New']]);
});

const TWO = [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }];

test('a reload comes back on the chat it left, though the strip opened the Assistant before the list was read', async() => {
  const { panel, store } = reading([TWO], { kept: { active: 'two' } });

  panel.onTabChanged({ tab: { name: 'assistant' } });
  panel.remember();
  assert.equal(store.active, 'two', 'the strip\'s own choice is nobody\'s');
  await panel.refresh();
  assert.deepEqual([panel.active, store.active], ['two', 'two']);
  panel.onTabChanged({ tab: { name: 'assistant' } });
  assert.equal(store.active, 'assistant', 'a press is remembered');
});

test('somebody already typing on the Assistant is not moved to the chat the drawer remembers', async() => {
  const { panel } = reading([TWO], { kept: { active: 'two' }, $refs: { tabs: { $el: { contains: () => true } } } });

  panel.onTabChanged({ tab: { name: 'assistant' } });
  await panel.refresh();
  assert.equal(panel.active, 'assistant');
});
