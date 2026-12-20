// Surprise 12: a message typed in the composer that answers the open card is that answer alone, never a turn as well.
// On 10024 "yellow" typed under a structured question went as respond_input and then as send_turn: the message was
// held for the socket while its answer was on its way, and the adapter's state that came meanwhile sent what was held.
// Every road where the composer answers a card, with every frame the socket is sent recorded: a structured question
// (one, stepped, several), agy's, the terminal's; and the cards a message never answers, a permission and a plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import {
  makeRig, flush, socketOf, connected,
} from './chat-p1-page-rig.mjs';

const QUESTION = { question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue' }] };
const ANSWERS = ['respond_input', 'respond_request'];

/** claude's can_use_tool for `tool`, as claude-stream-adapter.mjs opens it. */
function claudeRequest(tool, input) {
  const adapter = new ClaudeStreamAdapter({ id: 'conv-composer', spawn: () => null });

  adapter._writeJson = () => {};
  adapter._handleControlRequest({
    type: 'control_request', request_id: 'cr-1', request: { subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: `toolu_${ tool }` },
  });

  return adapter.state.activeRequests[0];
}

function say(mod, adapter, requests) {
  socketOf(mod).say({
    kind: 'adapter_state', adapter, state: { phase: requests.length ? requests[0].kind : 'idle', turns: [], activeRequests: requests },
  });
}

async function chatWith(adapter, cliName, request) {
  const mod = await makeRig({ adapter, cliName });

  await connected(mod);
  say(mod, adapter, [request]);
  await flush();

  return mod;
}

/** What went on the socket for the message: its answer, its turn, or both. */
const sent = (mod) => mod.rig.frames.filter((f) => ANSWERS.includes(f.cmd) || f.cmd === 'send_turn').map((f) => f.cmd);

/**
 * `text` sent from the composer with the answer's ack held back, while the adapter's state comes again (as it does when
 * the request resolves, before the ack): what was on 10024.
 */
async function typedWhileStateComes(mod, adapter, text, requests) {
  mod.rig.answer = (msg) => (ANSWERS.includes(msg.cmd) ? null : { ok: true });
  mod.draft.value = text;
  const going = mod.send();

  await flush();
  say(mod, adapter, requests);
  await flush();
  for (const f of mod.rig.frames.filter((x) => ANSWERS.includes(x.cmd))) {
    socketOf(mod).say({
      kind: 'adapter_ack', cmd: f.cmd, cmdId: f.cmdId, ok: true,
    });
  }
  await going;
  await flush();
}

test('a structured question answered from the composer is one respond_input and no turn, whatever comes meanwhile', async() => {
  const asked = claudeRequest('AskUserQuestion', { questions: [QUESTION] });
  const cases = [
    ['claude, one question (stepped)', 'stream-json', 'claude', asked, { 'Which color?': 'yellow' }],
    ['claude, a card without its questions', 'stream-json', 'claude', { ...asked, questions: [] }, { 'cr-1': 'yellow' }],
    ['agy, a question with a box of its own', 'acp', 'agy', {
      requestId: 'q-1', kind: 'question', title: 'Color', prompt: 'Which color?', options: [{ optionId: 'red', name: 'Red' }, { optionId: 'other', name: 'Other', input: true, action: 'other' }],
    }, { 'q-1': 'yellow' }],
  ];

  for (const [name, adapter, cliName, request, answers] of cases) {
    const mod = await chatWith(adapter, cliName, request);

    assert.equal(mod.pane.value.dialog.reply, 'other', `${ name }: the card takes the message`);
    await typedWhileStateComes(mod, adapter, 'yellow', [request]);
    assert.deepEqual(sent(mod), ['respond_input'], `${ name }: the answer alone`);
    assert.deepEqual(mod.rig.frames.find((f) => f.cmd === 'respond_input').answers, answers, name);
    assert.deepEqual([mod.pending.value, mod.draft.value], [[], ''], `${ name }: no bubble left, the box empty`);
    // And nothing goes on a later state either: the message is not held anywhere.
    say(mod, adapter, []);
    await flush();
    assert.deepEqual(sent(mod), ['respond_input'], `${ name }: still the answer alone`);
  }
});

test('a step of several answered from the composer sends nothing yet, and never a turn', async() => {
  const request = claudeRequest('AskUserQuestion', { questions: [QUESTION, { ...QUESTION, question: 'Which shade?', header: 'Shade' }] });
  const mod = await chatWith('stream-json', 'claude', request);

  await typedWhileStateComes(mod, 'stream-json', 'yellow', [request]);
  assert.deepEqual(sent(mod), []);
  assert.deepEqual([mod.pane.value.dialog.header, mod.steps.value.answers], ['Shade', { 'Which color?': 'yellow' }]);
  await typedWhileStateComes(mod, 'stream-json', 'pale', [request]);
  await mod.choose({ key: 'submit', label: 'Submit answers' });
  await flush();
  assert.deepEqual(sent(mod), ['respond_input'], 'once, at the end');
});

test('a permission or a plan is never answered from the composer: the message is one turn and nothing else', async() => {
  for (const [tool, input] of [['Bash', { command: 'touch fake-file', description: 'make a file' }], ['ExitPlanMode', { plan: '1. Make a file.' }]]) {
    const request = claudeRequest(tool, input);
    const mod = await chatWith('stream-json', 'claude', request);

    await typedWhileStateComes(mod, 'stream-json', 'wait', [request]);
    assert.deepEqual(sent(mod), ['send_turn'], tool);
    assert.ok(mod.pane.value.dialog, `${ tool }: the card is still open`);
  }
});

test('the terminal\'s card answered from the composer is the keys into its box, and the message is never said as well', async() => {
  const mod = await makeRig({ adapter: 'tmux', cliName: 'agy' });

  mod.attached.value = true;
  mod.alive.value = true;
  mod.polledAt.value = new Date().toISOString();
  mod.pane.value = {
    ...mod.pane.value,
    dialog: {
      kind: 'options', type: 'question', cli: 'agy', prompt: 'Which color?', press: 'agy', reply: 'other', otherKey: 'w', options: [{ key: '1', label: 'Red', selected: false }, { key: 'w', label: 'Write-in', selected: false, input: true, action: 'other' }],
    },
  };
  mod.draft.value = 'yellow';
  await mod.send();
  await flush();
  const keyed = mod.rig.requests.filter((r) => r[0] === 'agyKeys' || r[0] === 'keys' || r[0] === 'type');

  assert.deepEqual(keyed.map((r) => (r[0] === 'keys' ? r[2].join('') : r[0])), ['agyKeys', 'yellow', 'Enter'], 'its box, the words, then Enter');
  assert.deepEqual(mod.rig.floor.filter((f) => f === 'say' || f === 'typeText'), ['typeText'], 'typed into the box once, never said as a message');
  assert.deepEqual([mod.pending.value, mod.rig.frames.filter((f) => f.cmd)], [[], []]);
});
