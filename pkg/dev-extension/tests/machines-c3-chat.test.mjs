// A machine chat whose CLI is not signed in on the machine (C3, M=2's finding on 0.3.10037), as its page says it.
// agents-api ends the turn with the code `signed-out` and tells the machine (`signedOut`), so the line over the chat
// says it once, with a terminal on the machine as its button, where the fix is; the red line and the warning box under
// the transcript say nothing for that code on a machine chat. A connection line says first, and a pod chat keeps the
// CLI's words.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, compile, stub, flush as flushVue, click,
} from './sfc-mount-rig.mjs';
import { machine, machinePage, page } from './machines-c-rig.mjs';
import {
  makeRig, flush, socketOf, stateFrame, connected,
} from './chat-p1-page-rig.mjs';
import { machineChatNotice } from '../machine-workspace-page.mjs';
import { machineSignedOutWords } from '../machine-words.mjs';

const { h } = Vue;
const SIGNED_OUT = 'Not logged in · Please run /login';
const out = (over = {}) => machine({ signedOut: ['claude'], ...over });

test('the line says a CLI the machine is signed out of, for that CLI\'s chat alone, with a terminal there as its button', () => {
  const words = machineSignedOutWords(out(), 'claude');

  assert.ok(words?.text.includes('home'), 'the words are the machine\'s');
  assert.deepEqual(machineChatNotice(out(), 'claude'), { ...words, tone: 'attention', action: 'terminal' });
  assert.deepEqual(machineChatNotice(out()), machineChatNotice(out(), 'claude'), 'a chat with no CLI recorded is claude\'s');
  assert.equal(machineChatNotice(out(), 'agy'), null, 'another CLI\'s chat');
  assert.deepEqual(machineChatNotice(out({ signedOut: ['claude', 'agy'] }), 'agy'), { ...machineSignedOutWords(out(), 'agy'), tone: 'attention', action: 'terminal' });
  assert.equal(machineChatNotice(machine(), 'claude'), null, 'signed in');
  assert.equal(machineChatNotice(machine({ signedOut: [] }), 'claude'), null);
  assert.equal(machineChatNotice(machine({ signedOut: 'claude' }), 'claude'), null, 'only a list names CLIs');
  assert.equal(machineChatNotice(out({ signedOut: ['other'] }), 'other'), null, 'a CLI with no words says nothing');
});

test('a connection line says first: the sign-in on the machine is for once it is signed in to', () => {
  for (const state of ['new', 'connecting', 'unreachable', 'key-refused', 'password-refused', 'host-key-changed']) {
    assert.deepEqual(machineChatNotice(out({ state }), 'claude'), machineChatNotice(machine({ state }), 'claude'), state);
    assert.notEqual(machineChatNotice(out({ state }), 'claude')?.action, 'terminal', state);
  }
});

function machineChat(props) {
  const Chat = compile('components/machines/MachineChat.vue', {
    PodTerminal: { name: 'PodTerminal', render: () => h('div', { 'data-stub': 'PodTerminal' }) },
    Box:         stub('Box'),
    Row:         stub('Row'),
    Stack:       stub('Stack'),
    UiButton:    stub('UiButton', { tag: 'button' }),
    UiSpinner:   stub('UiSpinner'),
    UiText:      stub('UiText'),
    machineChatNotice,
  });
  const fixes = [];
  const host = document.createElement('div');

  document.body.appendChild(host);
  const state = Vue.reactive({ ...props });
  const app = Vue.createApp({ render: () => h(Chat, { ...state, onFix: (id) => fixes.push(id) }) });

  app.mount(host);

  return {
    state, fixes, $: (sel) => host.querySelector(sel), unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

test('a chat tab draws the line for its own CLI, and its button asks the page for a terminal', async(t) => {
  const c = machineChat({ chat: { id: 'm-home-server-1', cli: '' }, machine: out() });

  t.after(c.unmount);
  await flushVue();
  assert.equal(c.$('[data-testid="machine-chat-notice"] [role="status"]').textContent.trim(), machineSignedOutWords(out(), 'claude').text);
  assert.equal(c.$('[data-testid="machine-chat-notice"] [role="status"]').getAttribute('tone'), 'attention');
  click(c.$('[data-testid="machine-chat-notice-action"]'));
  assert.deepEqual(c.fixes, ['terminal']);
  c.state.chat = { id: 'm-home-server-2', cli: 'agy' };
  await flushVue();
  assert.equal(c.$('[data-testid="machine-chat-notice"]'), null, 'agy is signed in there');
});

test('the page opens a new terminal on the machine for a chat\'s `terminal`', async(t) => {
  const p = machinePage({ doc: page(machine(), []) });

  t.after(p.unmount);
  await flushVue();
  const before = p.calls.added.length;

  await p.vm().act('terminal');
  await flushVue();
  assert.equal(p.calls.added.length, before + 1);
});

test('signed-out says nothing in the red line or the warning box of a machine chat; a pod chat keeps the CLI\'s words', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [session, said] of [['m-home-server-1', ''], ['conv-fake-1', SIGNED_OUT]]) {
    const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude', session });

    await connected(mod);
    socketOf(mod).say({ ...stateFrame({ phase: 'idle', error: SIGNED_OUT, errorCode: 'signed-out' }), adapter: 'stream-json' });
    await flush();
    assert.deepEqual([mod.error.value, mod.state.value.error], [said, said], `${ session }: the state`);
    socketOf(mod).say({ ...stateFrame({ phase: 'idle' }), adapter: 'stream-json' });
    socketOf(mod).say({ kind: 'adapter_event', adapter: 'stream-json', event: { type: 'error', error: SIGNED_OUT, code: 'signed-out' } });
    await flush();
    assert.deepEqual([mod.error.value, mod.state.value.error], [said, said], `${ session }: the event`);
    // Any other code is said on a machine chat as anywhere.
    socketOf(mod).say({ kind: 'adapter_event', adapter: 'stream-json', event: { type: 'error', error: 'FAKE later failure' } });
    await flush();
    assert.deepEqual([mod.error.value, mod.state.value.error], ['FAKE later failure', 'FAKE later failure'], `${ session }: another error`);
  }
});

test('the rule is adapterErrorOf\'s, so every road keeps it', async() => {
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });
  const src = { phase: 'idle', error: SIGNED_OUT, errorCode: 'signed-out' };

  assert.deepEqual([...mod.MACHINE_SAID_CODES], ['signed-out']);
  assert.equal(mod.adapterErrorOf(src, 'Claude', true), '');
  assert.equal(mod.adapterErrorOf(src, 'Claude'), SIGNED_OUT);
  assert.equal(mod.adapterErrorOf({ ...src, errorCode: 'max-turns' }, 'Claude', true), mod.ADAPTER_CODE_WORDS['max-turns']('Claude'));
  assert.equal(mod.projectAdapterState(src, 'claude', true).state.error, '');
  assert.equal(mod.projectAdapterState(src, 'claude').state.error, SIGNED_OUT);
});

test('signed out is said on a chat of Workbench\'s own agent on a machine: the sign-in that is out is the pod\'s', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = 'm-home-server-1';
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude', session, listing: { conversations: [{ id: session, machineWorkspace: 'home-server', machineAgent: 'workbench' }] } });

  await connected(mod);
  socketOf(mod).say({ ...stateFrame({ phase: 'idle', error: SIGNED_OUT, errorCode: 'signed-out' }), adapter: 'stream-json' });
  await flush();
  assert.equal(mod.error.value, SIGNED_OUT);
});
