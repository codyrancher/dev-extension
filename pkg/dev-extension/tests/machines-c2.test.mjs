// Machines P1, step C2 (designs/machines/p1-plan.md, wave 4): chat tabs on a machine workspace's page. + New offers the
// CLIs the machine's check found (N1, N3), a chat is made with the workspace's name (machineWorkspace), its tab shows
// the machine's state and that a message sent meanwhile waits (C8), with no Terminal face (C12), and the closed ones
// are opened again from the strip (C10). Each SFC is compiled and mounted in jsdom with its imports handed in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import {
  Vue, compile, flush, click, read, stub,
} from './sfc-mount-rig.mjs';
import {
  machine, terminal, chatRow, machinePage, page, mountPod,
} from './machines-c-rig.mjs';
import { machineNewChoices, machineNewFace } from '../agent-clis.mjs';
import {
  machineChatNotice, machinePageEmpty, machineTabs, machineWorkspaceChats,
} from '../machine-workspace-page.mjs';
import { conversationMachine } from '../conversation-id.mjs';

const { h } = Vue;

const found = (extra = {}) => machine({ tools: { tmux: '3.3a', claude: '2.1.3', agy: false }, ...extra });
const chats = (...rows) => ({ conversations: rows });

// ── + New's rows and face (N1, N3) ────────────────────────────────────────────────────────────────────────────────

test('+ New: Workbench\'s Claude, the machine\'s own CLIs, Choose model and effort…, a divider and Terminal; one not found stays, disabled, saying so', () => {
  const rows = (m) => machineNewChoices(m).map((r) => (r.divider ? '—' : [r.id, r.label, r.disabled ? r.description || 'disabled' : 'on']));

  assert.deepEqual(rows(found()), [
    ['claude', 'Claude Code', 'on'], ['machine-claude', 'home\'s Claude Code', 'on'], ['machine-agy', 'home\'s Antigravity', 'Not found on home'], ['choose', 'Choose model and effort…', 'on'], '—', ['terminal', 'Terminal', 'on'],
  ]);
  assert.deepEqual(rows(machine({ tools: { claude: false, agy: false } })), [
    ['claude', 'Claude Code', 'on'], ['machine-claude', 'home\'s Claude Code', 'Not found on home'], ['machine-agy', 'home\'s Antigravity', 'Not found on home'], ['choose', 'Choose model and effort…', 'on'], '—', ['terminal', 'Terminal', 'on'],
  ], 'nothing found there: Workbench\'s own needs nothing there');
  assert.deepEqual(rows(machine({ tools: null })).slice(1, 3), [['machine-claude', 'home\'s Claude Code', 'Not checked on home yet'], ['machine-agy', 'home\'s Antigravity', 'Not checked on home yet']]);
  assert.equal(machineNewChoices(null)[1].description, 'Not checked on the machine yet');
  assert.deepEqual(rows(machine({ os: 'windows', tools: { claude: '2.1.3', agy: '1.0.0' } })).map((r) => (r === '—' ? r : r[0])), ['claude', 'choose', '—', 'terminal'], 'Windows\' own are not run yet');
  assert.deepEqual(machineNewChoices(found()).slice(0, 2).map((r) => r.description), ['With your skills and tools', 'With its own sign-in'], 'what tells the two Claudes apart');
  assert.equal(machineNewChoices(machine({ os: 'windows' }))[0].description, undefined, 'one Claude: nothing to tell apart');
  assert.deepEqual(machineNewChoices(found()).filter((r) => r.cli).map((r) => [r.id, r.cli, r.machineAgent]), [['claude', 'claude', 'workbench'], ['machine-claude', 'claude', 'machine'], ['machine-agy', 'agy', 'machine']]);
});

test('+ New\'s face is Workbench\'s Claude, or the machine\'s Antigravity for whom Settings starts that', () => {
  const both = machine({ tools: { claude: '2.1.3', agy: '1.0.0' } });

  assert.equal(machineNewFace(found(), ''), 'claude', 'no setting is Claude Code');
  assert.equal(machineNewFace(found(), 'agy'), 'claude', 'Antigravity is not there');
  assert.equal(machineNewFace(both, 'agy'), 'machine-agy');
  assert.equal(machineNewFace({ ...both, os: 'windows' }, 'agy'), 'claude');
  assert.equal(machineNewFace(machine(), ''), 'claude');
});

test('with nothing open, the body says a terminal or a chat opens from New', () => {
  assert.equal(machinePageEmpty(found(), '~/home-server').text, 'Start a conversation or a terminal in ~/home-server on home.');
});

// ── The chats the workspace has ───────────────────────────────────────────────────────────────────────────────────

test('a workspace\'s chats are the document\'s rows with its name, oldest first, titled by the agent pod', () => {
  const answer = chats(
    chatRow(3, { cli: 'agy', state: 'working' }),
    // Rested, with no state word (dev-api's `none`); an ended one (`gone`) is no chat at all (machines-gone-chats).
    chatRow(1, { resting: true, alive: false, state: 'none' }),
    { ...chatRow(2), id: 'm-other-1', machineWorkspace: 'other' },
    { id: 'c-k3x9q2m7ab-4', kind: 'workspace', born: '2026-12-21T08:00:00.000Z' },
    { ...chatRow(5), id: 'm-home-server_loc-5', born: '', bornAt: '2026-12-21T09:05:00.000Z', cli: '' },
  );
  const names = new Map([['m-home-server-1', { title: 'deploy notes', cli: 'claude' }], ['m-home-server_loc-5', { title: '', cli: 'agy' }]]);

  assert.deepEqual(machineWorkspaceChats(answer, 'home-server', names).map((c) => [c.id, c.title, c.cli, c.agent, c.alive, c.resting]), [
    ['m-home-server-1', 'deploy notes', 'claude', '', false, true],
    ['m-home-server-3', '', 'agy', 'working', true, false],
    ['m-home-server_loc-5', '', 'agy', 'idle', true, false],
  ]);
  assert.deepEqual(machineWorkspaceChats(answer, 'other').map((c) => c.id), ['m-other-1']);
  assert.deepEqual(machineWorkspaceChats(chats(chatRow(1, { machineAgent: 'workbench' }), chatRow(2)), 'home-server').map((c) => c.ours), [true, false]);
  assert.deepEqual(machineWorkspaceChats(null, 'home-server'), []);
  assert.deepEqual(machineWorkspaceChats(answer, ''), [], 'no name, no chats');
});

test('the strip is terminals and chats in the order they were opened; one with no time yet is last', () => {
  const tabs = machineTabs(
    [terminal('a1', 'Terminal 1', { made: '2026-12-21T09:02:00.000Z' }), terminal('a2', 'build', { made: '' })],
    [{ id: 'm-home-server-1', title: '', born: Date.parse('2026-12-21T09:01:30.000Z') }, { id: 'm-home-server-3', title: 'notes', born: Date.parse('2026-12-21T09:03:30.000Z') }],
  );

  assert.deepEqual(tabs.map((t) => [t.key, t.kind, t.title]), [
    ['m-home-server-1', 'chat', 'Conversation'], ['a1', 'terminal', 'Terminal 1'], ['m-home-server-3', 'chat', 'notes'], ['a2', 'terminal', 'build'],
  ]);
  assert.equal(tabs[1].terminal.tab, 'a1');
  assert.equal(tabs[2].chat.id, 'm-home-server-3');
});

// ── The names, from the agent pod ─────────────────────────────────────────────────────────────────────────────────

/** conversations.ts's machineConversationNames, its TypeScript stripped, over a stand-in devFetch. */
function namesReader(fetch) {
  const source = read('conversations.ts');
  const start = source.indexOf('export async function machineConversationNames(');
  const end = source.indexOf('\n}\n', start);
  const body = stripTypeScriptTypes(source.slice(start, end + 2)).replace(/^export /, '');

  // eslint-disable-next-line no-new-func
  return new Function('devFetch', 'DEV_API', 'conversationMachine', `${ body }\nreturn machineConversationNames;`)(fetch, '/dev-api', conversationMachine);
}

test('the names are the agent pod\'s list for machine:<name>, its own rows only; nothing read is null', async() => {
  const asked = [];
  const reader = namesReader(async(url, opts) => {
    asked.push([url, opts.timeoutMs]);

    return { ok: true, text: 'm-home-server-1\tdeploy notes\tclaude\r\nm-home-server-2\t\tagy\nm-other-1\tnot this\tclaude\nc-k3x9q2m7ab-4\tpod\tclaude\n\n' };
  });
  const names = await reader('home-server');

  assert.deepEqual(asked, [['/dev-api/agents-api/project-sessions?project=machine%3Ahome-server', 10_000]]);
  assert.deepEqual([...names], [['m-home-server-1', { title: 'deploy notes', cli: 'claude' }], ['m-home-server-2', { title: '', cli: 'agy' }]]);
  assert.equal(await namesReader(async() => ({ ok: false, status: 400, text: 'bad project' }))('home-server'), null);
  assert.equal(await namesReader(async() => {
    throw new Error('offline');
  })('home-server'), null);
  assert.equal(await namesReader(async() => ({ ok: true, text: undefined }))('home-server'), null);
});

test('a chat is asked for with the workspace\'s name, which POST /conversations carries as it is', () => {
  const source = read('conversations.ts');

  assert.match(source, /export interface ConversationAsk \{[\s\S]*?\n {2}machineWorkspace\?: string;[\s\S]*?\n\}/);
  assert.match(source, /export async function createConversation\(ask: ConversationAsk\)[\s\S]*?body: {6}JSON\.stringify\(\{ \.\.\.ask, from: locationSlug\(ask\.from \|\| ''\), /);
});

// ── PodTerminal on a machine chat (C12) ───────────────────────────────────────────────────────────────────────────

test('a machine chat is the chat from its first frame, structured by its CLI, with no Terminal/Chat switch', async(t) => {
  const claude = mountPod({ session: 'm-home-server-2', mode: 'claude' });
  const agy = mountPod({ session: 'm-home-server_loc-3', mode: 'agy' });
  const pod = mountPod({ session: 'c-k3x9q2m7ab-4', mode: 'claude' });

  t.after(() => [claude, agy, pod].forEach((p) => p.unmount()));
  await flush();
  assert.deepEqual([claude.vm().view, claude.vm().prefAdapter, claude.vm().onMachine, claude.vm().showViewSwitch], ['chat', 'stream-json', true, false]);
  assert.deepEqual([agy.vm().view, agy.vm().prefAdapter, agy.vm().showViewSwitch], ['chat', 'acp', false]);
  assert.deepEqual([pod.vm().prefAdapter, pod.vm().onMachine, pod.vm().showViewSwitch], ['', false, true], 'a pod conversation keeps its switch');
});

test('a machine chat refuses the terminal face and keeps its adapter when the chat says tmux; a pod chat does not', async(t) => {
  const m = mountPod({ session: 'm-home-server-2', mode: 'claude' });
  const pod = mountPod({ session: 'c-k3x9q2m7ab-4', mode: 'claude' });

  t.after(() => [m, pod].forEach((p) => p.unmount()));
  await flush();
  const going = m.vm().setView('terminal');

  assert.equal(m.vm().switching, '', 'no hand-over begun to a terminal it cannot have');
  await going;
  assert.equal(m.vm().view, 'chat');
  assert.ok(!m.vm().attachAsked, 'no terminal socket asked for: agents-api refuses one for a machine chat');
  m.vm().onChatAdapter('tmux');
  assert.equal(m.vm().prefAdapter, 'stream-json');
  pod.vm().onChatAdapter('stream-json');
  pod.vm().onChatAdapter('tmux');
  assert.equal(pod.vm().prefAdapter, '');
});

// ── MachineChat: the line over a chat (C8) ────────────────────────────────────────────────────────────────────────

test('the line over a chat says the machine\'s state, that a message waits, and the card\'s fix', () => {
  const line = (extra) => {
    const n = machineChatNotice(machine(extra));

    return n && [n.text, n.tone, n.button || '', n.action || '', !!n.spinner];
  };

  assert.equal(machineChatNotice(machine()), null, 'signed in: no line');
  assert.equal(machineChatNotice(machine({ signedOut: ['claude'] }), 'claude', true), null, 'Workbench\'s Claude is not signed in there at all');
  assert.equal(machineChatNotice(machine({ state: 'unreachable' }), 'claude', true).text, 'home is not answering. Claude\'s work there waits until it answers.');
  assert.match(machineChatNotice(machine({ state: 'key-refused' }), 'claude', true).text, /Claude's work there waits until it signs in again\.$/);
  assert.equal(machineChatNotice(null), null);
  assert.deepEqual(line({ state: 'connecting' }), ['Connecting to home…', 'waiting', '', '', true]);
  assert.deepEqual(line({ state: 'unreachable' }), ['home is not answering. Anything you send waits until it answers.', 'attention', '', '', false]);
  assert.deepEqual(line({ state: 'key-refused' }), ['home refused the key. Anything you send waits until it signs in again.', 'error', 'Add the key line', 'key', false]);
  assert.deepEqual(line({ state: 'password-refused', signIn: 'password' }), ['home refused the password. Anything you send waits until it signs in again.', 'error', 'Enter the new password', 'password', false]);
  assert.deepEqual(line({ state: 'password-refused', signIn: 'password', detail: { prompt: 'Verification code:' } }), ['home asks for more than a password. Anything you send waits until it signs in again.', 'error', 'Check again', 'check', false]);
  assert.deepEqual(line({ state: 'host-key-changed', detail: { offered: 'SHA256:VMcZnew' } }), ['home\'s host key changed. Anything you send waits until it signs in again.', 'error', 'Compare the keys', 'compare', false]);
  assert.deepEqual(line({ state: 'host-key-changed' }), ['home\'s host key changed. Anything you send waits until it signs in again.', 'error', 'Check again', 'check', false], 'the new key not read: Check again');
  assert.deepEqual(line({ state: 'new' }), ['home is not set up.', 'attention', 'Finish adding', 'open', false]);
});

function machineChat(props) {
  const Chat = compile('components/machines/MachineChat.vue', {
    PodTerminal: {
      name: 'PodTerminal', props: ['session', 'mode'], render() {
        return h('div', { 'data-stub': 'PodTerminal', session: this.session, mode: this.mode });
      },
    },
    Box:       stub('Box'),
    Row:       stub('Row'),
    Stack:     stub('Stack'),
    UiButton:  stub('UiButton', { tag: 'button' }),
    UiSpinner: stub('UiSpinner'),
    UiText:    stub('UiText'),
    machineChatNotice,
  });
  const fixes = [];
  const host = document.createElement('div');

  document.body.appendChild(host);
  const state = Vue.reactive({ ...props });
  const app = Vue.createApp({ render: () => h(Chat, { ...state, onFix: (id) => fixes.push(id) }) });

  app.mount(host);

  return {
    host, state, fixes, $: (sel) => host.querySelector(sel), unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

test('a chat tab is its pane on the chat\'s id and CLI, under the machine\'s line, whose button is the fix', async(t) => {
  const p = machineChat({ chat: { id: 'm-home-server-2', cli: 'agy' }, machine: machine({ state: 'key-refused' }) });

  t.after(p.unmount);
  await flush();
  assert.equal(p.$('[data-stub="PodTerminal"]').getAttribute('session'), 'm-home-server-2');
  assert.equal(p.$('[data-stub="PodTerminal"]').getAttribute('mode'), 'agy');
  const line = p.$('[data-testid="machine-chat-notice"]');

  assert.equal(line.querySelector('[role="status"]').textContent, 'home refused the key. Anything you send waits until it signs in again.');
  assert.equal(line.querySelector('[role="status"]').getAttribute('tone'), 'error');
  click(p.$('[data-testid="machine-chat-notice-action"]'));
  assert.deepEqual(p.fixes, ['key']);
  p.state.machine = machine({ state: 'connecting' });
  await flush();
  assert.equal(p.$('[data-testid="machine-chat-notice"] [data-stub="UiSpinner"]').getAttribute('tone'), 'waiting', 'in the color of its words');
  assert.equal(p.$('[data-testid="machine-chat-notice-action"]'), null, 'nothing to mend while it connects');
  p.state.machine = machine();
  await flush();
  assert.equal(p.$('[data-testid="machine-chat-notice"]'), null);
  p.state.chat = { id: 'm-home-server-3', cli: '' };
  await flush();
  assert.equal(p.$('[data-stub="PodTerminal"]').getAttribute('mode'), '', 'no CLI recorded yet: the pane decides');
});

// ── The page ──────────────────────────────────────────────────────────────────────────────────────────────────────

const at = (n) => `2026-12-21T09:0${ n }:00.000Z`;

test('+ New\'s face is Workbench\'s Claude; a CLI not found on the machine is in place, disabled, and starts nothing (N1, N3)', async(t) => {
  const m = found();
  const p = machinePage({ doc: page(m), machines: [m] });

  t.after(p.unmount);
  await flush();
  const add = p.$('[data-testid="machine-terminal-new"]');

  assert.equal(add.querySelector('[data-face]').dataset.face, 'claude');
  assert.deepEqual([...add.querySelectorAll('[data-row]')].map((r) => [r.dataset.row, r.dataset.disabled || '', r.dataset.description || '']), [
    ['machine-claude', '', 'With its own sign-in'], ['machine-agy', '1', 'Not found on home'], ['choose', '', ''], ['terminal', '', ''],
  ]);
  click(add.querySelector('[data-row="machine-agy"]'));
  await flush();
  assert.deepEqual(p.calls.created, [], 'refused here, whatever the menu does with a disabled row');
  const named = p.calls.namesRead.length;

  click(add.querySelector('[data-face]'));
  await flush();
  assert.deepEqual(p.calls.created, [{ machineWorkspace: 'home-server', machineAgent: 'workbench', cli: 'claude', start: true }]);
  assert.ok(p.$('[data-head="m-home-server-2"] [data-stub="ConversationTab"]'), 'its tab, before any document carries it');
  assert.equal(p.$('[data-stub="ConversationTabbed"]').dataset.on, 'm-home-server-2', 'and on show');
  assert.equal(p.$('[data-stub="MachineChat"]').dataset.chat, 'm-home-server-2');
  assert.deepEqual(p.calls.focused, ['m-home-server-2'], 'the cursor goes to its box');
  assert.equal(p.calls.namesRead.length, named + 1, 'its name read again once made');
  click(p.$('[data-testid="machine-terminal-new"] [data-row="terminal"]'));
  await flush();
  assert.deepEqual(p.calls.added, [['home-server', undefined]], 'Terminal is still a row');
});

test('+ New is Claude on its face when Settings\' CLI was not found there, and the machine\'s where it was; its own Claude is asked for as such', async(t) => {
  const m = found();
  const p = machinePage({ doc: page(m), machines: [m], prefs: { cli: 'agy' } });

  t.after(p.unmount);
  await flush();
  assert.equal(p.$('[data-testid="machine-terminal-new"] [data-face]').dataset.face, 'claude');
  click(p.$('[data-testid="machine-terminal-new"] [data-row="machine-claude"]'));
  await flush();
  assert.deepEqual([p.calls.created[0].cli, p.calls.created[0].machineAgent], ['claude', 'machine']);
  assert.deepEqual([p.$('[data-head="m-home-server-2"] [data-stub="ConversationTab"]').dataset.cliOn], ['home'], 'its tab says whose it is');
  const both = machine({ tools: { claude: '2.1.3', agy: '1.0.0' } });
  const q = machinePage({ doc: page(both), machines: [both], prefs: { cli: 'agy' } });

  t.after(q.unmount);
  await flush();
  assert.equal(q.$('[data-testid="machine-terminal-new"] [data-face]').dataset.face, 'machine-agy');
  click(q.$('[data-testid="machine-terminal-new"] [data-face]'));
  await flush();
  assert.deepEqual([q.calls.created[0].cli, q.calls.created[0].machineAgent], ['agy', 'machine']);
});

test('Choose model and effort… opens the dialog on the face\'s CLI, whose start carries its launch and the workspace', async(t) => {
  const m = found();
  const p = machinePage({ doc: page(m), machines: [m] });

  t.after(p.unmount);
  await flush();
  assert.equal(p.$('[data-stub="NewConversationModal"]'), null);
  click(p.$('[data-testid="machine-terminal-new"] [data-row="choose"]'));
  await flush();
  assert.equal(p.$('[data-stub="NewConversationModal"]').dataset.cli, 'claude');
  assert.equal(p.$('[data-stub="NewConversationModal"]').dataset.clis, 'claude,machine-claude,machine-agy:Not found on home', 'as + New has them (N3)');
  click(p.$('[data-stub="NewConversationModal"] [data-start]'));
  await flush();
  assert.deepEqual(p.calls.created, [{
    cli: 'claude', model: 'opus', effort: 'high', mode: 'plan', machineWorkspace: 'home-server', machineAgent: 'workbench', start: true,
  }]);
  assert.equal(p.$('[data-stub="NewConversationModal"]'), null, 'closed once made');
  click(p.$('[data-testid="machine-terminal-new"] [data-row="choose"]'));
  await flush();
  click(p.$('[data-stub="NewConversationModal"] [data-cancel]'));
  await flush();
  assert.equal(p.$('[data-stub="NewConversationModal"]'), null);
  assert.equal(p.calls.created.length, 1);
});

test('a start held for a restart says so beside + New until it is made; one refused says why', async(t) => {
  const m = found();
  let finish;
  const p = machinePage({
    doc: page(m), machines: [m], create: (ask) => new Promise((resolve) => {
      finish = () => resolve({ id: 'm-home-server-4', title: '', cli: ask.cli });
    }),
  });

  t.after(p.unmount);
  p.state.held = 'agents-api is restarting';
  await flush();
  click(p.$('[data-testid="machine-terminal-new"] [data-face]'));
  await flush();
  assert.equal(p.$('[data-testid="rail-start-held"]').textContent, 'start held: agents-api is restarting');
  assert.equal(p.$('[data-testid="machine-terminal-new"] [data-face]').disabled, true, 'one at a time');
  finish();
  await flush();
  assert.equal(p.$('[data-testid="rail-start-held"]'), null);
  p.state.held = '';
  p.state.createFails = 'agents-api is not answering';
  click(p.$('[data-testid="machine-terminal-new"] [data-face]'));
  await flush();
  assert.equal(p.$('[data-stub="UiBanner"]').getAttribute('label'), 'agents-api is not answering');
});

test('the strip has the workspace\'s chats beside its terminals, in the order they were opened, named by the agent pod', async(t) => {
  const m = found();
  const p = machinePage({
    doc:           page(m, [terminal('a1', 'Terminal 1', { made: at(2) })]),
    machines:      [m],
    conversations: chats(chatRow(3, { cli: 'agy', state: 'working' }), chatRow(1), { ...chatRow(2), id: 'm-other-2', machineWorkspace: 'other' }),
    names:         new Map([['m-home-server-1', { title: 'deploy notes', cli: 'claude' }]]),
  });

  t.after(p.unmount);
  await flush();
  assert.deepEqual(p.$$('[data-head]').map((n) => n.dataset.head), ['m-home-server-1', 'a1', 'm-home-server-3']);
  const tabs = p.$$('[data-stub="ConversationTab"]');

  assert.deepEqual(tabs.map((n) => [n.querySelector('[data-title]').textContent, n.dataset.cli, n.dataset.agent, n.dataset.actions]), [
    ['deploy notes', 'claude', 'idle', 'stop'], ['Conversation', 'agy', 'working', 'stop'],
  ]);
  assert.deepEqual(p.calls.namesRead, ['home-server']);
  // A named chat at work, and an unnamed one as it was (machines-first-turn-name.test.mjs has its moves).
  p.hear(chats(chatRow(3, { cli: 'agy', state: 'working' }), chatRow(1, { state: 'working' })));
  await flush();
  assert.deepEqual(p.calls.namesRead, ['home-server'], 'the same chats: not read again');
  p.hear(chats(chatRow(3), chatRow(1), chatRow(5)));
  await flush();
  assert.deepEqual(p.calls.namesRead, ['home-server', 'home-server'], 'a new one: read again');
  assert.equal(p.$$('[data-head]').at(-1).dataset.head, 'm-home-server-5');
});

test('a chat\'s pane is mounted the first time its tab is shown, and stays', async(t) => {
  const m = found();
  const p = machinePage({
    doc: page(m, [terminal('a1', 'Terminal 1', { made: at(0) })]), machines: [m], conversations: chats(chatRow(1), chatRow(3)),
  });

  t.after(p.unmount);
  await flush();
  assert.equal(p.vm().shown, 'a1');
  assert.deepEqual(p.$$('[data-stub="MachineChat"]').map((n) => n.dataset.chat), [], 'none shown yet: no pane, so nothing woken');
  p.vm().show('m-home-server-3');
  await flush();
  p.vm().show('a1');
  await flush();
  assert.deepEqual(p.$$('[data-stub="MachineChat"]').map((n) => n.dataset.chat), ['m-home-server-3']);
  assert.equal(p.calls.chats.length, 1);
});

test('a link\'s chat is shown once the document has it (?open=conversation&focus=)', async(t) => {
  const m = found();
  const p = machinePage({
    doc:           page(m, [terminal('a1', 'Terminal 1', { made: at(0) })]),
    machines:      [m],
    conversations: chats(chatRow(1)),
    query:         { open: 'conversation', focus: 'm-home-server-3' },
  });

  t.after(p.unmount);
  await flush();
  assert.equal(p.vm().shown, 'a1');
  p.hear(chats(chatRow(1), chatRow(3)));
  await flush();
  assert.equal(p.vm().shown, 'm-home-server-3');
  p.vm().show('a1');
  p.hear(chats(chatRow(1), chatRow(3), chatRow(4)));
  await flush();
  assert.equal(p.vm().shown, 'a1', 'only once');
});

test('Close on a running chat asks, rests it and files it with the closed ones; Open brings it back (C10)', async(t) => {
  const m = found();
  const p = machinePage({
    doc:           page(m, [terminal('a1', 'Terminal 1', { made: at(0) })]),
    machines:      [m],
    conversations: chats(chatRow(1, { state: 'working' }), chatRow(3, { alive: false, resting: true, state: 'none' })),
    prefs:         { closedConversations: {} },
  });

  t.after(p.unmount);
  await flush();
  click(p.$('[data-head="m-home-server-1"] [data-close]'));
  await flush();
  const dialog = p.$('[data-stub="UiDialog"]');

  assert.equal(dialog.dataset.title, 'Close this conversation?');
  assert.match(dialog.dataset.message, /^Its agent is working and stops where it is\./);
  click(dialog.querySelector('[data-cancel]'));
  await flush();
  assert.deepEqual([p.calls.rested, p.calls.patched], [[], []], 'kept');
  click(p.$('[data-head="m-home-server-1"] [data-close]'));
  await flush();
  click(p.$('[data-stub="UiDialog"] [data-confirm]'));
  await flush();
  assert.deepEqual(p.calls.rested, ['m-home-server-1'], 'its CLI on the machine ends');
  assert.equal(p.calls.patched[0].op, 'set');
  assert.equal(p.calls.patched[0].path, 'closedConversations.m-home-server-1');
  assert.equal(p.$('[data-head="m-home-server-1"]'), null);
  const closed = p.$('[data-testid="machine-chat-closed"]');

  assert.equal(closed.querySelector('[data-face]').textContent.trim(), '1 closed conversation · Open');
  assert.equal(closed.querySelector('[data-face]').dataset.face, 'm-home-server-1');

  // Not running: closed at once, nothing to rest.
  click(p.$('[data-head="m-home-server-3"] [data-close]'));
  await flush();
  assert.equal(p.$('[data-stub="UiDialog"]'), null);
  assert.deepEqual(p.calls.rested, ['m-home-server-1']);
  assert.equal(p.$('[data-testid="machine-chat-closed"] [data-face]').textContent.trim(), '2 closed conversations · Open');

  // The newest closed is the face; the other is a row.
  const face = p.$('[data-testid="machine-chat-closed"] [data-face]').dataset.face;

  assert.deepEqual([face, p.$('[data-testid="machine-chat-closed"] [data-row]').dataset.row].sort(), ['m-home-server-1', 'm-home-server-3']);
  click(p.$('[data-testid="machine-chat-closed"] [data-face]'));
  await flush();
  assert.deepEqual(p.calls.patched.at(-1), { op: 'delete', path: `closedConversations.${ face }` });
  assert.ok(p.$(`[data-head="${ face }"]`));
  assert.equal(p.vm().shown, face, 'shown, which reads its history from the machine');
});

test('the closed chats follow another browser\'s, and a close the preferences refuse puts the tab back', async(t) => {
  const m = found();
  const p = machinePage({
    doc: page(m), machines: [m], conversations: chats(chatRow(1, { alive: false }), chatRow(3, { alive: false })), prefs: { closedConversations: { 'm-home-server-1': at(5) } },
  });

  t.after(p.unmount);
  await flush();
  assert.deepEqual(p.$$('[data-head]').map((n) => n.dataset.head), ['m-home-server-3']);
  p.prefsHeard({ closedConversations: {} });
  await flush();
  assert.deepEqual(p.$$('[data-head]').map((n) => n.dataset.head), ['m-home-server-1', 'm-home-server-3']);
  p.state.prefsFail = true;
  click(p.$('[data-head="m-home-server-3"] [data-close]'));
  await flush();
  assert.ok(p.$('[data-head="m-home-server-3"]'), 'still open');
  assert.equal(p.$('[data-stub="UiBanner"]').getAttribute('label'), 'Conversation: dev-api is not answering');
});

test('with every chat closed and no terminal, the body says so and opens the newest', async(t) => {
  const m = found();
  const p = machinePage({
    doc: page(m), machines: [m], conversations: chats(chatRow(1, { alive: false })), prefs: { closedConversations: { 'm-home-server-1': at(5) } },
  });

  t.after(p.unmount);
  await flush();
  const empty = p.$('[data-testid="machine-workspace-empty"]');

  assert.equal(empty.getAttribute('description'), '1 closed conversation. Everything said in it is kept.');
  assert.equal(p.$('[data-testid="machine-chat-closed"]'), null, 'the body\'s Open, not a second one in the strip');
  click(p.$('[data-testid="machine-chat-reopen"] [data-face]'));
  await flush();
  assert.ok(p.$('[data-head="m-home-server-1"]'));
});

test('Stop the agent asks only while it works, rests it, and keeps the tab', async(t) => {
  const m = found();
  const p = machinePage({
    doc: page(m), machines: [m], conversations: chats(chatRow(1, { state: 'working' }), chatRow(3)),
  });

  t.after(p.unmount);
  await flush();
  click(p.$('[data-head="m-home-server-3"] [data-stop]'));
  await flush();
  assert.equal(p.$('[data-stub="UiDialog"]'), null);
  assert.deepEqual(p.calls.rested, ['m-home-server-3']);
  click(p.$('[data-head="m-home-server-1"] [data-stop]'));
  await flush();
  assert.equal(p.$('[data-stub="UiDialog"]').dataset.title, 'Stop the agent?');
  click(p.$('[data-stub="UiDialog"] [data-confirm]'));
  await flush();
  assert.deepEqual(p.calls.rested, ['m-home-server-3', 'm-home-server-1']);
  assert.ok(p.$('[data-head="m-home-server-1"]'), 'the tab stays');
  p.hear(chats(chatRow(1, { resting: true, alive: false }), chatRow(3, { resting: true })));
  await flush();
  assert.deepEqual(p.$$('[data-stub="ConversationTab"]').map((n) => n.dataset.actions), ['', ''], 'nothing to stop once rested');
});

test('a chat renamed in its tab shows the name at once; a refused rename puts the old one back', async(t) => {
  const m = found();
  const p = machinePage({ doc: page(m), machines: [m], conversations: chats(chatRow(1)) });

  t.after(p.unmount);
  await flush();
  click(p.$('[data-head="m-home-server-1"] [data-rename]'));
  await flush();
  assert.deepEqual(p.calls.renamedChats, [['', 'm-home-server-1', 'Renamed']]);
  assert.equal(p.$('[data-head="m-home-server-1"] [data-title]').textContent, 'Renamed');
  assert.equal(p.calls.namesRead.length, 2, 'read again, for the record\'s word on it');
  p.state.renameFails = true;
  p.vm().renameChat(p.vm().chatOf('m-home-server-1'), 'Other');
  await flush();
  assert.equal(p.$('[data-head="m-home-server-1"] [data-title]').textContent, 'Renamed');
  assert.equal(p.$('[data-stub="UiBanner"]').getAttribute('label'), 'Renamed: dev-api is not answering');
});

test('a name the agent pod reads back takes over from the one this tab gave', async(t) => {
  const m = found();
  const p = machinePage({ doc: page(m), machines: [m], conversations: chats(chatRow(1)) });

  t.after(p.unmount);
  await flush();
  p.state.names = new Map([['m-home-server-1', { title: 'Renamed', cli: 'claude' }]]);
  click(p.$('[data-head="m-home-server-1"] [data-rename]'));
  await flush();
  assert.deepEqual(p.vm().retitled, {}, 'the record has it now');
  p.state.names = new Map([['m-home-server-1', { title: 'claude\'s own', cli: 'claude' }]]);
  await p.vm().nameChats(true);
  await flush();
  assert.equal(p.$('[data-head="m-home-server-1"] [data-title]').textContent, 'claude\'s own');
});

test('a chat\'s fix opens the machine sheet where its fix is', async(t) => {
  const m = found({ state: 'key-refused' });
  const p = machinePage({ doc: page(m), machines: [m], conversations: chats(chatRow(1)) });

  t.after(p.unmount);
  await flush();
  p.vm().show('m-home-server-1');
  await flush();
  p.calls.chats[0].$emit('fix', 'key');
  await flush();
  assert.equal(p.vm().sheet, true);
});

test('moved to another workspace, the page reads it and watches its path instead', async(t) => {
  const m = found();
  const p = machinePage({ doc: page(m), machines: [m] });

  t.after(p.unmount);
  await flush();
  const reads = p.calls.reads;

  p.vm().$route.params.name = 'lab';
  await flush();
  assert.equal(p.calls.reads, reads + 1);
  assert.ok(p.calls.watched['/me/machine-workspaces/lab'], 'its own path watched');
});

test('Close on a terminal reads the workspace again first, so a program started since asks (T5)', async(t) => {
  const m = found();
  const p = machinePage({ doc: page(m, [terminal('a1', 'Terminal 1'), terminal('a2', 'Terminal 2')]), machines: [m] });

  t.after(p.unmount);
  await flush();
  p.state.doc = page(m, [terminal('a1', 'Terminal 1', { running: true }), terminal('a2', 'Terminal 2')]);
  const reads = p.calls.reads;

  click(p.$('[data-head="a1"] [data-item="close"]'));
  await flush();
  assert.equal(p.calls.reads, reads + 1);
  assert.equal(p.$('[data-stub="UiDialog"]').dataset.message, 'A program is still running in it. Closing the tab ends it.');
  click(p.$('[data-stub="UiDialog"] [data-cancel]'));
  await flush();
  assert.deepEqual(p.calls.removed, []);
  p.state.doc = page(m, [terminal('a1', 'Terminal 1', { running: false })]);
  click(p.$('[data-head="a2"] [data-item="close"]'));
  await flush();
  assert.equal(p.$('[data-stub="UiDialog"]'), null);
  assert.deepEqual(p.calls.removed, [], 'closed in another browser meanwhile: nothing to close');
  assert.equal(p.$('[data-head="a2"]'), null);
  click(p.$('[data-head="a1"] [data-item="close"]'));
  await flush();
  assert.deepEqual(p.calls.removed, [['home-server', 'a1']], 'nothing running now: closed at once');
});

test('a phone: chats are rows beside the terminals, with Stop while one runs; Open is its sheet; New is a conversation', async(t) => {
  const m = found();
  const p = machinePage({
    doc:           page(m, [terminal('a1', 'Terminal 1', { made: at(0) })]),
    machines:      [m],
    narrow:        true,
    conversations: chats(chatRow(1), chatRow(3, { alive: false }), chatRow(4, { alive: false })),
    prefs:         { closedConversations: { 'm-home-server-4': at(5) } },
  });

  t.after(p.unmount);
  await flush();
  const rows = p.$$('[data-testid="machine-terminal-row-phone"]');

  assert.deepEqual(rows.map((r) => [r.querySelector('[data-face]').dataset.face, [...r.querySelectorAll('[data-row]')].map((b) => b.dataset.row).join(',')]), [
    ['open', 'rename,close'], ['open', 'stop,rename,close'], ['open', 'rename,close'],
  ]);
  const bar = p.$('[data-testid="machine-workspace-action-phone"]');

  assert.equal(bar.querySelector('[data-face]').textContent.trim(), 'New conversation');
  // The machine is connected: what the desktop's button does is in the caret, under + New's other rows.
  assert.deepEqual([...bar.querySelectorAll('[data-row]')].map((n) => n.dataset.row), ['machine-claude', 'machine-agy', 'choose', 'terminal', 'open', 'check', 'remove']);
  assert.equal(p.$('[data-testid="machine-chat-closed-phone"] [data-face]').textContent.trim(), '1 closed conversation · Open');
  click(rows[1].querySelector('[data-face]'));
  await flush();
  assert.equal(p.calls.modals.at(-1).title, 'Conversation');
  assert.equal(p.$('[data-stub="UiModal"] [data-stub="MachineChat"]').dataset.chat, 'm-home-server-1');
  p.calls.modals.at(-1).$emit('close');
  await flush();
  click(rows[1].querySelector('[data-row="stop"]'));
  await flush();
  assert.deepEqual(p.calls.rested, ['m-home-server-1']);
  click(p.$$('[data-testid="machine-terminal-row-phone"]')[2].querySelector('[data-row="close"]'));
  await flush();
  assert.equal(p.calls.patched.at(-1).path, 'closedConversations.m-home-server-3', 'a chat row closes its chat');
  assert.equal(p.$$('[data-testid="machine-terminal-row-phone"]').length, 2);
  click(bar.querySelector('[data-face]'));
  await flush();
  assert.equal(p.calls.created.length, 1);
  assert.equal(p.$('[data-stub="UiModal"] [data-stub="MachineChat"]').dataset.chat, 'm-home-server-2', 'a new chat opens in its sheet');
});

// ── The choose dialog on a machine (N3) ───────────────────────────────────────────────────────────────────────────

/** NewConversationModal with Settings' defaults and the model lists stood in for, and what it emits. */
function chooseDialog(props, { defaults = {} } = {}) {
  const Dialog = compile('components/NewConversationModal.vue', {
    Row:               stub('Row'),
    Stack:             stub('Stack'),
    UiButton:          stub('UiButton', { tag: 'button' }),
    // Its press is heard even when disabled, so what is tested is the dialog's own refusal.
    UiChip:            {
      name: 'UiChip', props: ['selected', 'disabled'], emits: ['click'], render() {
        return h('button', {
          ...this.$attrs, 'data-selected': this.selected ? '1' : null, 'data-disabled': this.disabled ? '1' : null, onClick: () => this.$emit('click'),
        }, this.$slots.default?.());
      },
    },
    UiModal:           stub('UiModal', { slots: ['footer'] }),
    UiText:            stub('UiText'),
    LaunchFields:      stub('LaunchFields'),
    CLI_CHOICES:       [{ id: 'claude', label: 'Claude Code' }, { id: 'agy', label: 'Antigravity' }],
    readAgentDefaults: async() => defaults,
    readAgentChoices:  async() => ({}),
  });
  const started = [];
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => h(Dialog, { ...props, onStart: (asked) => started.push(asked) }) });

  app.mount(host);

  return {
    started, $: (sel) => host.querySelector(sel), $$: (sel) => [...host.querySelectorAll(sel)], unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

test('the choose dialog offers only the machine\'s CLIs: one not found is shown, disabled, saying why (N3)', async(t) => {
  const clis = machineNewChoices(found()).filter((r) => r.cli);
  const d = chooseDialog({ clis, initialCli: 'machine-agy' }, { defaults: { cli: 'agy' } });

  t.after(d.unmount);
  await flush();
  assert.deepEqual(d.$$('[role="radio"]').map((c) => [c.dataset.testid, c.dataset.disabled || '', c.dataset.selected || '']), [
    ['newconv-cli-claude', '', '1'], ['newconv-cli-machine-claude', '', ''], ['newconv-cli-machine-agy', '1', ''],
  ], 'started on a CLI that is there, whatever it was asked to start on');
  assert.deepEqual(d.$$('[data-testid="newconv-cli-why"]').map((n) => n.textContent.trim()), ['home\'s Antigravity: Not found on home']);
  click(d.$('[data-testid="newconv-cli-machine-agy"]'));
  await flush();
  assert.equal(d.$('[data-testid="newconv-cli-machine-agy"]').dataset.selected, undefined, 'not chosen');
  click(d.$('[data-testid="newconv-start"]'));
  assert.deepEqual(d.started, [{ cli: 'claude' }]);
  const settings = chooseDialog({ clis }, { defaults: { cli: 'agy' } });

  t.after(settings.unmount);
  await flush();
  assert.equal(settings.$('[data-selected="1"]')?.dataset.testid, 'newconv-cli-claude', 'nor on Settings\' CLI when it is not there');
});

test('with no CLI found, the dialog has nothing to start; given none, it offers every CLI, Settings\' first', async(t) => {
  const none = chooseDialog({ clis: machineNewChoices(machine()).filter((r) => r.machineAgent === 'machine') });

  t.after(none.unmount);
  await flush();
  assert.equal(none.$('[data-testid="newconv-start"]').disabled, true);
  assert.equal(none.$('[data-stub="LaunchFields"]'), null);
  assert.equal(none.$$('[data-testid="newconv-cli-why"]').length, 2);
  const all = chooseDialog({}, { defaults: { cli: 'agy' } });

  t.after(all.unmount);
  await flush();
  assert.deepEqual(all.$$('[role="radio"]').map((c) => [c.dataset.disabled || '', c.dataset.selected || '']), [['', ''], ['', '1']]);
  assert.equal(all.$$('[data-testid="newconv-cli-why"]').length, 0);
  click(all.$('[data-testid="newconv-cli-claude"]'));
  await flush();
  click(all.$('[data-testid="newconv-start"]'));
  assert.deepEqual(all.started, [{ cli: 'claude' }]);
});
