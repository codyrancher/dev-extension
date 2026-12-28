// P1, C2: a structured chat is never routed through tmux.
//
// The page rig (chat-p1-page-rig.mjs) is chat-conversation.ts itself, sliced: the real send, resend, stop, choose,
// answerOther, applyOption, restartNow, every function that types into or reads a terminal (keys, say, start, wake,
// screenNow, typeText, questionOnScreen, nextQuestion, submitCode, cancelResume, escapePane, openManager,
// applyAgyOption, login) and the whole push section.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { heldBadge } from '../chat-state.mjs';
import {
  PKG, chatSource, fnOf, innerFn, FLOOR, NO_TMUX, TMUX_WRITES, makeRig, flush, socketOf, stateFrame, turnsOf, tmuxRequests, connected, typed,
} from './chat-p1-page-rig.mjs';

test('a structured send with the socket closed is held: no request to the pane, the box free at once', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  await typed(mod, 'first message');
  assert.deepEqual(tmuxRequests(mod), [], 'nothing typed, keyed, started or read off a screen');
  assert.equal(mod.draft.value, '', 'the box is free for the next one');
  assert.deepEqual(mod.pending.value.map((p) => [p.text, p.structured, p.held]), [['first message', true, true]]);
  assert.equal(mod.canSend.value, false, 'nothing typed yet');
  mod.draft.value = 'second';
  assert.equal(mod.canSend.value, true, 'a second message is taken while the first is held');
  assert.ok(mod.rig.sockets.length >= 1, 'the hold asked for the socket');
  assert.deepEqual(turnsOf(mod), [], 'nothing on a socket that has not opened');
});

test('a slash command is held as an entry, like any message, and goes on the socket', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  await typed(mod, '/compact');
  assert.deepEqual(mod.pending.value.map((p) => [p.text, p.held]), [['/compact', true]]);
  socketOf(mod).open();
  socketOf(mod).say(stateFrame());
  await flush();
  assert.deepEqual(turnsOf(mod), ['/compact']);
  assert.deepEqual(mod.pending.value, []);
  assert.ok(!mod.rig.calls.some((c) => c[0] === 'taskDone'), 'a command is not a reply');
});

test('held messages go in order, one at a time on each ack, and one sent meanwhile goes third', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();
  const acks = [];

  mod.rig.answer = (msg) => {
    acks.push(msg);

    return null;
  };
  await typed(mod, 'one');
  await typed(mod, 'two');
  socketOf(mod).open();
  socketOf(mod).say(stateFrame());
  await flush();
  assert.deepEqual(turnsOf(mod), ['one'], 'the second waits for the first one\'s ack');
  assert.deepEqual(mod.pending.value.map((p) => [p.text, !!p.held]), [['one', false], ['two', true]], 'on its way, not cleared before its ack');
  await typed(mod, 'three');
  assert.deepEqual(turnsOf(mod), ['one'], 'a message sent while two drain never goes ahead');
  const ack = (msg) => socketOf(mod).say({
    kind: 'adapter_ack', cmd: msg.cmd, cmdId: msg.cmdId, ok: true
  });

  ack(acks[0]);
  await flush();
  assert.deepEqual(turnsOf(mod), ['one', 'two']);
  assert.deepEqual(mod.pending.value.map((p) => p.text), ['two', 'three']);
  ack(acks[1]);
  await flush();
  ack(acks[2]);
  await flush();
  assert.deepEqual(turnsOf(mod), ['one', 'two', 'three'], 'each once, in order');
  assert.deepEqual(mod.pending.value, []);
});

test('an ack 20 s late is delivered; one past 45 s puts the message back to held, the box and error untouched, and a new socket sends it', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();
  let held = null;

  await connected(mod);
  mod.rig.answer = (msg) => {
    held = msg;

    return null;
  };
  await typed(mod, 'slow one');
  t.mock.timers.tick(20_000);
  await flush();
  socketOf(mod).say({
    kind: 'adapter_ack', cmd: held.cmd, cmdId: held.cmdId, ok: true
  });
  await flush();
  assert.deepEqual(mod.pending.value, [], 'twenty seconds is an ack, not a failure');

  await typed(mod, 'never acked');
  const first = socketOf(mod);

  t.mock.timers.tick(46_000);
  await flush();
  assert.deepEqual(mod.pending.value.map((p) => [p.text, !!p.held, !!p.failed]), [['never acked', true, false]]);
  assert.equal(mod.draft.value, '', 'never put back in the box');
  assert.equal(mod.error.value, '', 'never in red');
  assert.equal(first.readyState, 3, 'the silent socket is closed');
  t.mock.timers.tick(61_000);
  await flush();
  const second = socketOf(mod);

  assert.notEqual(second, first, 'and opened again');
  mod.rig.answer = null;
  second.open();
  second.say(stateFrame());
  await flush();
  assert.deepEqual(turnsOf(mod), ['slow one', 'never acked', 'never acked'], 'it goes again on the new socket');
  assert.deepEqual(mod.pending.value, []);
});

test('a drop before the ack holds the message again, with no error; an ack that says no marks it not sent', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  await connected(mod);
  mod.rig.answer = () => null;
  await typed(mod, 'dropped');
  socketOf(mod).drop();
  await flush();
  assert.deepEqual(mod.pending.value.map((p) => [p.text, !!p.held, !!p.failed]), [['dropped', true, false]]);
  assert.equal(mod.error.value, '');
  assert.equal(mod.draft.value, '');
  assert.equal(mod.reconnecting.value, true);
  mod.draft.value = 'next';
  assert.equal(mod.canSend.value, true, 'reconnecting takes the next message too');
  mod.draft.value = '';

  mod.rig.answer = () => ({ ok: false, error: 'No active adapter session for conversation "conv-fake-1"', code: '' });
  t.mock.timers.tick(61_000);
  await flush();
  socketOf(mod).open();
  socketOf(mod).say(stateFrame());
  await flush();
  assert.deepEqual(mod.pending.value.map((p) => [p.text, !!p.failed, !!p.held]), [['dropped', true, false]], 'refused: not sent');
  assert.equal(mod.error.value, '', 'its bubble says it (BD-4), not the error line');
  assert.equal(heldBadge(mod.pending.value[0], 'Antigravity').word, 'not sent');
  assert.ok(mod.rig.notes.some((n) => String(n[2]?.message || '').includes('No active adapter session')), 'agents-api\'s words are logged');
});

/**
 * Every error the adapters can write themselves, read from their sources (M6): each `new Error(...)` with words of its
 * own, the exit's two reasons and the failed turn's fallback. A template's `${ … }` is a sample value.
 */
function adapterErrors() {
  const found = [];

  for (const file of ['claude-stream-adapter.mjs', 'agy-acp-adapter.mjs', 'provider-adapter.mjs', 'claude-stream-connection.mjs']) {
    const src = fs.readFileSync(path.join(PKG, 'seed/agent', file), 'utf8');
    const words = (lit) => lit.slice(1, -1).replace(/\$\{[^}]*\}/g, '1').replace(/\\(.)/g, '$1');

    for (const line of src.split('\n').filter((l) => /new Error\(/.test(l))) {
      // The words of a comparison, and an error's code, are no part of the message.
      for (const m of line.replace(/[!=]== '[^']*'|\bcode: '[^']*'/g, '').matchAll(/`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'/g)) {
        found.push({ file, text: words(m[0]) });
      }
    }
    for (const m of src.matchAll(/const reason = err\s*\?\s*(`[^`]*`)\s*:\s*(`[^`]*`)/g)) {
      found.push({ file, text: words(m[1]), exit: true }, { file, text: words(m[2]), exit: true });
    }
    for (const m of src.matchAll(/msg\.result : ('[^']+')\);/g)) {
      found.push({ file, text: words(m[1]) });
    }
    // What a not-sent turn says (`_notSent`), and any other error said through a `said` of its own.
    for (const m of src.matchAll(/const said = (`[^`]*`|'[^']*');/g)) {
      found.push({ file, text: words(m[1]), exit: /exited/.test(m[1]) });
    }
  }

  return found.filter((e) => e.text);
}

test('M6: no error the adapters write reaches the page as it is; an exit is the status row\'s, any other is ER-4', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const all = adapterErrors();
  const texts = all.map((e) => e.text);

  // The list is read, not typed here: a shape the reader no longer finds fails, and so does a new error in no list.
  for (const known of [
    'Claude stream process exited (code=1, signal=1)', 'Claude stream process error: 1', 'ACP process exited (code=1, signal=1)',
    'ACP process error: 1', 'Claude stream turn failed', 'ACP RPC "1" timed out after 1ms', 'ACP RPC error (1)',
    'No active adapter session for conversation "1"', 'Claude stream session closed', 'ACP session closed',
  ]) {
    assert.ok(texts.includes(known), `read from the adapters: ${ known }`);
  }
  assert.ok(all.length >= 30, `${ all.length } errors read`);
  const ER4 = (agent) => `Something went wrong reaching ${ agent }. Try again in a moment.`;
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  await connected(mod);
  for (const { file, text, exit } of all) {
    const line = mod.adapterErrorLine(text, 'Claude');
    const gone = exit || mod.ADAPTER_EXIT_WORDS.some((re) => re.test(text));

    assert.notEqual(line, text, `${ file }: "${ text }" is never shown as it is`);
    assert.equal(line, gone ? '' : ER4('Claude'), `${ file }: "${ text }"`);
    // On the state, as the adapter writes it, and on its error event: neither the red line nor the status row has it.
    socketOf(mod).say(stateFrame({ phase: gone ? 'gone' : 'idle', error: text }));
    await flush();
    assert.equal(mod.error.value, gone ? '' : ER4('Claude'), `state: "${ text }"`);
    assert.equal(mod.state.value.error, gone ? '' : ER4('Claude'), `status row: "${ text }"`);
    socketOf(mod).say(stateFrame());
    socketOf(mod).say({ kind: 'adapter_event', adapter: 'stream-json', event: { type: 'error', error: text, ...(gone ? { phase: 'gone' } : {}) } });
    await flush();
    assert.equal(mod.error.value, gone ? '' : ER4('Claude'), `event: "${ text }"`);
    assert.equal(mod.state.value.error, gone ? '' : ER4('Claude'), `event, status row: "${ text }"`);
    socketOf(mod).say(stateFrame());
    await flush();
  }

  // N=2's line: the CLI exited with code 1. The status row says it is not running (ST-6); nothing is red.
  socketOf(mod).say(stateFrame({ phase: 'gone', error: 'Claude stream process exited (code=1, signal=null)' }));
  await flush();
  assert.deepEqual([mod.error.value, mod.state.value.error, mod.pane.value.gone], ['', '', true]);
  assert.ok(mod.rig.notes.some((n) => String(n[2] || '').includes('Claude stream process exited (code=1, signal=null)')), 'logged');
  // A claude that never started (spawn failed): the same.
  socketOf(mod).say(stateFrame({ phase: 'gone', error: 'Claude stream process error: spawn claude ENOENT' }));
  await flush();
  assert.deepEqual([mod.error.value, mod.state.value.error], ['', '']);

  // The CLI's own words still stand, on the state and on an event.
  socketOf(mod).say(stateFrame({ error: 'FAKE API error: overloaded' }));
  await flush();
  assert.deepEqual([mod.error.value, mod.state.value.error], ['FAKE API error: overloaded', 'FAKE API error: overloaded']);
  assert.equal(mod.adapterErrorLine('FAKE quota exceeded', 'Antigravity'), 'FAKE quota exceeded');
  assert.equal(mod.adapterErrorLine('', 'Claude'), '');

  // An error event whose `failure` says the CLI exited is never red, whatever its words.
  for (const failure of ['not-sent', 'cli-exited']) {
    socketOf(mod).say(stateFrame());
    socketOf(mod).say({ kind: 'adapter_event', adapter: 'stream-json', event: { type: 'error', error: 'FAKE words of an exit', failure, phase: 'gone' } });
    await flush();
    assert.deepEqual([mod.error.value, mod.state.value.error], ['', ''], failure);
    assert.ok(mod.rig.notes.some((n) => String(n[2] || '') === 'FAKE words of an exit'), `${ failure }: logged`);
  }
  assert.equal(mod.adapterErrorLine('The message was not sent: Claude exited before taking it (Claude stream process exited (code=1, signal=null)).', 'Claude'), '');
});

/** ChatPane's own computed, run over a state: what its warning box under the transcript says. */
function chatPaneLine(name, self) {
  const pane = fs.readFileSync(path.join(PKG, 'components/ChatPane.vue'), 'utf8');
  const at = pane.indexOf(`    ${ name }() {`);

  assert.ok(at >= 0, `ChatPane has ${ name }`);
  // eslint-disable-next-line no-new-func
  return new Function(`return function ${ pane.slice(at + 4, pane.indexOf('\n    },', at) + 6) }`)().call(self);
}

/** Text the page never draws as it is (N=2: agy's "Session not found: <uuid>" in a warning box beside ST-7). */
const RAW = [
  'Session not found: eb5e0553-1c2d-4e5f-8a9b-0c1d2e3f4a5b',
  'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
  'TypeError: fake.read is not a function\n    at readIt (/opt/fake/index.js:1:2)',
  'TypeError: fake.read is not a function\n    at readIt (index.js:1:2)',
  'Could not read /workspace/.home/.claude/projects/fake/session.jsonl',
  'spawn agy ENOENT',
  'Request failed (code=1)',
  'No session 4f0a9c1e2b3d4e5f6a7b8c9d0e1f2a3b',
];

test('M6, every surface: no adapter or CLI plumbing reaches the red line, the warning box, a status row, a bubble or a toast', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ER4 = (agent) => `Something went wrong reaching ${ agent }. Try again in a moment.`;

  for (const [cliName, adapter, agent] of [['claude', 'stream-json', 'Claude'], ['agy', 'acp', 'Antigravity']]) {
    const mod = await makeRig({ adapter, cliName });

    await connected(mod);
    mod.cli.value = cliName;
    const drawn = () => {
      const self = { state: mod.state.value, agentName: agent, warmFailed: mod.warmFailed?.value || null, typedBy: '' };

      return [
        mod.error.value, chatPaneLine('statusLine', self), chatPaneLine('goneWords', self), chatPaneLine('restingWords', self),
        ...mod.messages.value.flatMap((m) => [m.text, ...(m.tools || []).map((x) => x.result || '')]), ...mod.pending.value.map((p) => p.text),
      ].join('\n');
    };
    const raws = [...adapterErrors().map((e) => e.text), ...RAW];

    for (const text of raws) {
      for (const where of ['state', 'event']) {
        socketOf(mod).say(stateFrame());
        if (where === 'state') {
          socketOf(mod).say({ ...stateFrame({ error: text }), adapter });
        } else {
          socketOf(mod).say({ kind: 'adapter_event', adapter, event: { type: 'error', error: text } });
        }
        await flush();
        assert.ok(!drawn().includes(text), `${ cliName }, ${ where }: "${ text }" is drawn somewhere`);
        assert.ok([ER4(agent), ''].includes(mod.error.value), `${ cliName }, ${ where }: "${ text }" is ER-4 or nothing`);
      }
    }
    // The CLI's own plain words (a rate limit, an API error with no body) still stand: M6.
    socketOf(mod).say({ ...stateFrame({ error: 'FAKE quota exceeded, try again later.' }), adapter });
    await flush();
    assert.deepEqual([mod.error.value, mod.state.value.error], ['FAKE quota exceeded, try again later.', 'FAKE quota exceeded, try again later.']);
    assert.equal(chatPaneLine('statusLine', { state: mod.state.value, agentName: agent }), 'FAKE quota exceeded, try again later.');
    assert.equal(chatPaneLine('statusLine', { state: mod.state.value, agentName: agent, error: mod.error.value }), '', 'the red line has said it: not in a box over it too');

    // Beside a status row that says why (ST-7: a failed reopen; ST-9: a failed warm), no words of anyone's, plain or not.
    for (const said of [{ phase: 'gone', closedReason: 'resume-failed' }, { phase: 'absent', resting: true }]) {
      for (const text of ['FAKE plain words of a reopen that failed.', RAW[0]]) {
        socketOf(mod).say({ ...stateFrame({ ...said, error: text }), adapter });
        await flush();
        assert.deepEqual([mod.error.value, mod.state.value.error], ['', ''], `${ JSON.stringify(said) }: "${ text }"`);
        assert.equal(chatPaneLine('statusLine', { state: mod.state.value, agentName: agent }), '');
        // An error event on that state: the same.
        socketOf(mod).say({ kind: 'adapter_event', adapter, event: { type: 'error', error: text } });
        await flush();
        assert.deepEqual([mod.error.value, mod.state.value.error], ['', ''], `${ JSON.stringify(said) }, event: "${ text }"`);
        assert.ok(!drawn().includes(text));
      }
    }
    assert.ok(mod.rig.notes.some((n) => String(n[2] || '').includes(RAW[0])), 'the words go to the log');
  }

  // Where adapter words could otherwise be drawn: the chat's templates bind only the mapped lines, and nothing toasts.
  for (const file of ['components/ChatPane.vue', 'components/chat/InlineChat.vue']) {
    const template = fs.readFileSync(path.join(PKG, file), 'utf8').split('<script')[0];

    assert.doesNotMatch(template, /\{\{[^}]*\b(?:state|snap|frame|ack|ev|event)\??\.(?:error|message|detail|reason)\b[^}]*\}\}/, `${ file }: raw words bound`);
  }
  for (const file of ['chat-conversation.ts', 'components/ChatPane.vue', 'components/chat/InlineChat.vue']) {
    assert.doesNotMatch(fs.readFileSync(path.join(PKG, file), 'utf8'), /growl|\$toast|toast\(/i, `${ file } toasts`);
  }
});

test('a message the CLI exited before taking is not sent (BD-4), whatever the code; the red line says nothing', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const refusal of [
    { ok: false, code: 'cli-exited', error: 'Claude exited before it took the message' },
    { ok: false, code: 'cli-exited', error: 'Claude stream process exited (code=1, signal=null)' },
    { ok: false, error: 'Claude stream process error: spawn claude ENOENT' },
  ]) {
    const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

    await connected(mod);
    mod.rig.answer = (msg) => (msg.cmd === 'send_turn' ? refusal : { ok: true });
    await typed(mod, 'never taken');
    socketOf(mod).say(stateFrame({ phase: 'gone', error: 'Claude stream process exited (code=1, signal=null)' }));
    await flush();
    assert.deepEqual(mod.pending.value.map((p) => [p.text, !!p.failed, !!p.held]), [['never taken', true, false]], refusal.error);
    assert.equal(heldBadge(mod.pending.value[0], 'Claude').word, 'not sent');
    assert.deepEqual([mod.error.value, mod.state.value.error], ['', ''], 'BD-4 and ST-6 say it; nothing red');
  }
});

test('Send again on a structured message asks nothing of the transcript and sends it once, even after the same words', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  await connected(mod);
  mod.messages.value = [{
    key: 'u0', role: 'user', text: 'again', tools: [], images: []
  }];
  mod.rig.answer = () => ({ ok: false, error: 'busy' });
  await typed(mod, 'again');
  assert.equal(mod.pending.value[0].failed, true);
  mod.rig.answer = null;
  mod.rig.frames.length = 0;
  await mod.resend(mod.pending.value[0]);
  await flush();
  assert.ok(!mod.rig.requests.some((r) => r[0] === 'askSent'), 'no transcript read');
  assert.deepEqual(turnsOf(mod), ['again'], 'one send_turn');
  assert.deepEqual(mod.pending.value, []);
});

test('a structured message that arrived before a drop is not sent twice: a turn with its words came since it went', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  await connected(mod);
  mod.rig.answer = () => null;
  await typed(mod, 'went once');
  socketOf(mod).drop();
  await flush();
  mod.rig.answer = null;
  t.mock.timers.tick(61_000);
  await flush();
  socketOf(mod).open();
  // Nothing goes before the socket has said where the conversation is: that is what says it arrived.
  await typed(mod, 'later');
  assert.deepEqual(turnsOf(mod), ['went once'], 'held until the first state');
  socketOf(mod).say(stateFrame({ turns: [{ role: 'user', text: 'went once' }] }));
  await flush();
  assert.deepEqual(turnsOf(mod), ['went once', 'later'], 'once each');
  // Its ack was lost: settled as not sent, which its turn hides unless the turn goes (chat-p1-copy-until-ack).
  assert.deepEqual(mod.pending.value.map((p) => [p.text, p.failed, mod.hiddenByTurn(p)]), [['went once', true, true]]);
});

test('a held message is not taken off the log by an earlier turn with the same words', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  mod.messages.value = [{
    key: 'u0', role: 'user', text: 'yes', tools: [], images: []
  }];
  await typed(mod, 'yes');
  socketOf(mod).say(stateFrame({ turns: [{ role: 'user', text: 'yes' }] }));
  await flush();
  assert.equal(mod.pending.value.length, 1, 'still held: the turn was the earlier one');
  socketOf(mod).open();
  socketOf(mod).say(stateFrame({ turns: [{ role: 'user', text: 'yes' }] }));
  await flush();
  assert.deepEqual(turnsOf(mod), ['yes']);
});

test('M7: none of the terminal\'s functions does tmux work for a structured chat, and each still does for tmux', async() => {
  const mod = await makeRig();

  mod.code.value = 'FAKE-CODE';
  mod.pane.value = {
    ...mod.pane.value, dialog: {
      type: 'question', press: 'claude', options: []
    }
  };
  for (const name of [...FLOOR, ...NO_TMUX]) {
    mod.rig.floor.length = 0;
    await mod[name](...(name === 'applyAgyOption' ? ['model', 'Fake Family'] : name === 'openManager' ? ['mcp'] : name === 'say' || name === 'typeText' ? ['words'] : name === 'keys' ? ['Escape'] : []));
    assert.deepEqual(tmuxRequests(mod), [], `${ name } made no request`);
    // Each returns on its own guard, not on the floor's: a guard lost above the floor is seen here.
    assert.deepEqual(mod.rig.floor, FLOOR.includes(name) ? [name] : [], `${ name } reached no terminal function`);
  }
  assert.equal(mod.manager.value, '', 'no manager taken for open');
  assert.equal(mod.code.value, 'FAKE-CODE', 'the code is not typed, so not cleared');
  assert.equal(await mod.screenNow(), mod.paneText.value);
  assert.equal(await mod.questionOnScreen(), false);
  mod.rig.calls.length = 0;
  await mod.login();
  assert.deepEqual(tmuxRequests(mod), [], 'login is the sign-in sheet, a conversation of its own');
  assert.deepEqual(mod.rig.calls, [['signin']]);

  const tmux = await makeRig({ adapter: 'tmux', cliName: 'claude' });

  tmux.code.value = 'FAKE-CODE';
  const asks = {
    keys: ['Escape'], say: ['words'], start: [], wake: [], screenNow: [], typeText: ['words'], cancelResume: [], escapePane: [], openManager: ['mcp'], submitCode: [],
  };

  for (const [name, args] of Object.entries(asks)) {
    tmux.rig.requests.length = 0;
    await tmux[name](...args).catch(() => {});
    assert.ok(tmuxRequests(tmux).length > 0, `${ name } still reaches a tmux pane`);
  }
});

test('the floor: every function that writes to or starts a pane is one of the guarded few, guarded first', () => {
  const heads = [...chatSource.matchAll(/\n {2}(?:async )?function (\w+)\(/g)];
  const writers = heads.filter((m) => {
    const body = chatSource.slice(m.index, chatSource.indexOf('\n  }\n', m.index));

    return TMUX_WRITES.some((w) => new RegExp(`\\b${ w }\\(`).test(body));
  }).map((m) => m[1]).sort();

  // restartNow starts a structured conversation on purpose (rest, then start); the rest type into or start a terminal.
  assert.deepEqual(writers, ['keys', 'restartNow', 'say', 'start', 'typeText', 'wake'].sort(), 'a new way into a pane is guarded here and added');
  for (const name of [...FLOOR, ...NO_TMUX]) {
    const body = innerFn(chatSource, `  async function ${ name }(`);
    const first = body.split('\n').slice(1).find((l) => /^\s+(if|const|\/\/)/.test(l) && !/^\s+\/\//.test(l));

    assert.ok(/isStructuredConversation\(\)/.test(body.split('\n').slice(0, 8).join('\n')), `${ name } returns for a structured chat before anything else`);
    assert.ok(first, name);
  }
  // Everything that reaches the floor without a guard of its own is reached only through it.
  const restart = innerFn(chatSource, '  async function restartNow(');

  assert.match(restart, /if \(typeof isStructuredConversation === 'function' && isStructuredConversation\(\)\) \{[^}]*await restConversation\(id\);\n\s+await startConversationPane\(id\);\n\s+\} else \{/);
});

test('restartNow rests and starts a structured conversation with no wait on a terminal\'s prompt', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  await mod.restartNow();
  assert.deepEqual(mod.rig.requests.map((r) => r[0]), ['rest', 'start']);
  const tmux = await makeRig({ adapter: 'tmux', cliName: 'claude' });

  await tmux.restartNow();
  assert.deepEqual(tmux.rig.requests.map((r) => r[0]), ['rest', 'start', 'ready']);
});

test('takenOver is never true for a structured chat, whatever a manager or picker says', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  mod.manager.value = 'mcp';
  assert.equal(mod.takenOver.value, false);
  const tmux = await makeRig({ adapter: 'tmux', cliName: 'claude' });

  tmux.manager.value = 'mcp';
  assert.equal(tmux.takenOver.value, true);
});

test('Stop with no socket: busy at once, nothing keyed, ER-1 after 10 s; a second press sends nothing more', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  mod.state.value = { ...mod.state.value, phase: 'working' };
  const first = mod.stop();

  assert.equal(mod.stopping.value, true, 'busy at once');
  const second = mod.stop();

  t.mock.timers.tick(10_000);
  await flush();
  assert.deepEqual(tmuxRequests(mod), [], 'no Escape');
  assert.deepEqual(mod.rig.floor, [], 'not even asked of the terminal');
  assert.equal(mod.error.value, 'Not connected, so Antigravity did not stop. Try again in a moment.');
  assert.equal(mod.stopping.value, false);
  await first;
  await second;
  assert.equal(mod.rig.frames.filter((f) => f.cmd === 'interrupt').length, 0);
});

test('Stop waits for the socket and goes on it once it opens; a second press while it waits sends one interrupt', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();
  const first = mod.stop();
  const second = mod.stop();

  socketOf(mod).open();
  await flush();
  await first;
  await second;
  assert.equal(mod.rig.frames.filter((f) => f.cmd === 'interrupt').length, 1);
  assert.equal(mod.error.value, '');
});

test('an answer with no socket: answering at once, nothing keyed, ER-2 after 10 s; a second press is ignored', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();
  const dialog = {
    type: 'question', press: 'adapter', requestId: 'req-1', options: [{ key: 'a', label: 'Yes' }]
  };

  mod.pane.value = { ...mod.pane.value, dialog };
  const first = mod.choose({ key: 'a', label: 'Yes' });

  assert.equal(mod.answering.value, true);
  const second = mod.choose({ key: 'a', label: 'Yes' });

  t.mock.timers.tick(10_000);
  await flush();
  assert.deepEqual(tmuxRequests(mod), []);
  assert.deepEqual(mod.rig.floor, []);
  assert.equal(mod.error.value, 'Not connected, so your answer was not sent. Try again in a moment.');
  assert.equal(mod.answering.value, false);
  await first;
  await second;

  mod.error.value = '';
  const other = mod.answerOther('my own words').catch((e) => e);

  t.mock.timers.tick(10_000);
  await flush();
  assert.ok((await other) instanceof Error, 'Other keeps its words in its box');
  assert.equal(mod.error.value, 'Not connected, so your answer was not sent. Try again in a moment.');
  assert.deepEqual(tmuxRequests(mod), []);
});

test('an answer goes on the socket once it opens: respond_input for a question, respond_request for a permission, once', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  mod.pane.value = {
    ...mod.pane.value, dialog: {
      type: 'permission', press: 'adapter', requestId: 'req-2', options: []
    }
  };
  const first = mod.choose({ key: 'allow', label: 'Allow' });
  const again = mod.choose({ key: 'allow', label: 'Allow' });

  socketOf(mod).open();
  await flush();
  await first;
  await again;
  assert.deepEqual(mod.rig.frames.filter((f) => f.cmd).map((f) => [f.cmd, f.requestId, f.decision]), [['respond_request', 'req-2', 'allow']]);
});

test('a model, effort or mode change with no socket: busy, nothing typed, ER-3 with its word after 10 s', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [kind, value, word] of [['model', 'Fake Family', 'model'], ['effort', 'high', 'effort'], ['mode', 'plan', 'mode']]) {
    const mod = await makeRig();
    const going = mod.applyOption(kind, value);

    assert.equal(mod.optionBusy.value, kind);
    const second = mod.applyOption(kind, value);

    t.mock.timers.tick(10_000);
    await flush();
    assert.deepEqual(tmuxRequests(mod), [], kind);
    assert.deepEqual(mod.rig.floor, [], kind);
    assert.equal(mod.error.value, `Not connected, so the ${ word } did not change. Try again in a moment.`);
    await going;
    await second;
    assert.equal(mod.rig.frames.filter((f) => f.cmd).length, 0);
  }
});

test('a tmux conversation keeps its own roads: send types, stop keys Escape', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig({ adapter: 'tmux', cliName: 'claude' });

  assert.equal(mod.structured.value, false);
  mod.draft.value = 'typed in';
  mod.send().catch(() => {});
  await flush();
  assert.ok(mod.rig.requests.some((r) => r[0] === 'type' && r[2] === 'typed in'), 'say() into the pane');
  mod.rig.requests.length = 0;
  mod.stop().catch(() => {});
  await flush();
  assert.ok(mod.rig.requests.some((r) => r[0] === 'keys' && r[2].includes('Escape')));
  assert.equal(mod.rig.sockets.filter((s) => s.readyState === 1).length, 0);
});

test('connecting: not said before 1 s, said at once when a message is held, cleared by the first state', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  mod.begin();
  assert.equal(mod.connecting.value, false, 'not in the first second');
  t.mock.timers.tick(1_000);
  assert.equal(mod.connecting.value, true);
  t.mock.timers.tick(9_000);
  assert.equal(mod.reconnectFailed.value, true, 'still connecting after 10 s');
  socketOf(mod).open();
  socketOf(mod).say(stateFrame());
  await flush();
  assert.equal(mod.connecting.value, false);
  assert.equal(mod.reconnectFailed.value, false);

  const held = await makeRig();

  await typed(held, 'held');
  assert.equal(held.connecting.value, true, 'at once, with something held');
  assert.equal(held.heldNote.value, '1 message will send once connected.');
  await typed(held, 'and another');
  assert.equal(held.heldNote.value, '2 messages will send once connected.');

  const tmux = await makeRig({ adapter: 'tmux', cliName: 'claude' });

  tmux.begin();
  t.mock.timers.tick(1_000);
  assert.equal(tmux.connecting.value, false, 'a terminal has no connecting');
});

test('M6: each raw failure is said as its ER line, and the raw words go to the log', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const raw = [
    'Adapter "acp" is not available in this pod.',
    'ProviderAdapterManager is not available in this pod.',
    'No active adapter session for conversation "conv-fake-1"',
  ];

  for (const words of raw) {
    // On the socket's error frame (agents-api could not open the adapter).
    const mod = await makeRig();

    await connected(mod);
    socketOf(mod).say({ kind: 'error', error: words, asked: 0 });
    await flush();
    assert.equal(mod.error.value, 'Something went wrong reaching Antigravity. Try again in a moment.', words);
    assert.ok(mod.rig.notes.some((n) => String(n[2]?.message || n[2] || '').includes(words)), `${ words } logged`);

    // And on a command's ack that says no.
    mod.error.value = '';
    mod.rig.answer = () => ({ ok: false, error: words });
    await mod.stop();
    await flush();
    assert.equal(mod.error.value, 'Something went wrong reaching Antigravity. Try again in a moment.', `stop: ${ words }`);
  }

  // An error event with no words of its own is never "Adapter error".
  const bare = await makeRig();

  await connected(bare);
  socketOf(bare).say({ kind: 'adapter_event', adapter: 'acp', event: { type: 'error' } });
  await flush();
  assert.equal(bare.state.value.error, 'Something went wrong reaching Antigravity. Try again in a moment.');
  socketOf(bare).say({ kind: 'adapter_event', adapter: 'acp', event: { type: 'error', error: 'FAKE rate limit' } });
  await flush();
  assert.equal(bare.state.value.error, 'FAKE rate limit', 'the CLI\'s own words stand');

  const claude = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  await connected(claude);
  claude.rig.answer = () => ({ ok: false, error: 'Adapter command failed' });
  await claude.applyOption('effort', 'high');
  assert.equal(claude.error.value, 'Something went wrong reaching Claude. Try again in a moment.');
  // A drop while the command waits is "not connected".
  claude.rig.answer = () => null;
  const stopping = claude.stop();

  await flush();
  socketOf(claude).drop();
  await stopping;
  assert.equal(claude.error.value, 'Not connected, so Claude did not stop. Try again in a moment.');
});

test('CC-2: agy\'s failed resume closes the chat with its reason, and says no error line', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  await connected(mod);
  socketOf(mod).say({
    kind: 'error', error: 'agy could not load the conversation', code: 'resume-failed', asked: 0
  });
  await flush();
  assert.equal(mod.state.value.phase, 'gone');
  assert.equal(mod.state.value.closedReason, 'resume-failed');
  assert.equal(mod.pane.value.gone, true);
  assert.equal(mod.error.value, '');

  const refused = await makeRig();

  await connected(refused);
  refused.rig.answer = () => ({ ok: false, error: 'could not resume', code: 'resume-failed' });
  await typed(refused, 'hello');
  assert.equal(refused.pending.value[0].failed, true);
  assert.equal(refused.pending.value[0].code, 'resume-failed');
  assert.equal(refused.state.value.closedReason, 'resume-failed');
});

test('projectAdapterState keeps closedReason, and gone with none stays gone', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  socketOf(mod) || mod.begin();
  socketOf(mod).open();
  socketOf(mod).say(stateFrame({ phase: 'gone' }));
  await flush();
  assert.equal(mod.state.value.phase, 'gone');
  assert.equal(mod.state.value.closedReason, '');
  socketOf(mod).say(stateFrame({ phase: 'gone', closedReason: 'resume-failed' }));
  await flush();
  assert.equal(mod.state.value.closedReason, 'resume-failed');
});

test('heldBadge: BD-1 to BD-4 with the agent\'s name, and BD-1w while the agent is waking', () => {
  assert.equal(heldBadge(null), null);
  assert.deepEqual(heldBadge({ held: true, queued: true }, 'Antigravity'), { word: 'queued', tone: 'waiting', title: 'Sends once connected' });
  assert.deepEqual(heldBadge({ queued: true }, 'Antigravity'), { word: 'sending', tone: 'working', title: 'Sent; waiting for Antigravity to record it' });
  assert.deepEqual(heldBadge({ queued: true, inQueue: true }, 'Antigravity'), {
    word: 'in Antigravity\'s queue', tone: 'waiting', title: 'In Antigravity\'s input queue: it starts on this when the current turn ends'
  });
  // claude reads one between two steps of the turn it is on.
  assert.deepEqual(heldBadge({ queued: true, inQueue: true }, 'Claude'), {
    word: 'in Claude\'s queue', tone: 'waiting', title: 'Claude has this, and reads it at its next step'
  });
  assert.deepEqual(heldBadge({ queued: true, failed: true }, 'Antigravity'), { word: 'not sent', tone: 'error', title: 'Antigravity didn\'t get this message.' });
  assert.deepEqual(heldBadge({ queued: true }, 'Claude', { waking: true }), { word: 'queued', tone: 'waiting', title: 'Sends once Claude is ready' });
  assert.equal(heldBadge({ queued: true }, 'Claude', { waking: false }).word, 'sending', 'BD-2 once the state is ready');
});

test('the socket names the conversation\'s own adapter or none, never the page\'s wish', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // The host would like structured; the conversation's row says nothing (it ran in tmux): no adapter on the socket.
  const ranInTmux = await makeRig({ adapter: 'acp', listing: { conversations: [{ id: 'conv-fake-1' }] } });

  ranInTmux.begin();
  assert.equal(new URL(socketOf(ranInTmux).url).searchParams.get('adapter'), null);

  const listed = await makeRig({ adapter: 'acp', listing: { conversations: [{ id: 'conv-fake-1', adapter: 'stream-json' }] } });

  listed.begin();
  assert.equal(new URL(socketOf(listed).url).searchParams.get('adapter'), 'stream-json', 'the row\'s');

  const made = await makeRig({ adapter: 'acp', launch: { cli: 'agy', adapter: 'acp' } });

  made.begin();
  assert.equal(new URL(socketOf(made).url).searchParams.get('adapter'), 'acp', 'dev-api\'s answer when this tab made it');

  const unknown = await makeRig({ adapter: 'acp' });

  unknown.begin();
  assert.equal(new URL(socketOf(unknown).url).searchParams.get('adapter'), null, 'agents-api reads the flag itself');
});

test('readAgain keeps a structured conversation structured; another conversation starts from what its host says', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-readagain-'));
  const file = path.join(dir, 'rig.ts');
  const names = ['stale', 'fromCache', 'polledAt', 'messages', 'lines', 'remainder', 'offset', 'file', 'entries', 'hook', 'paneText', 'tails', 'sentSubagents', 'view', 'sub', 'pending', 'options', 'state', 'picked', 'agyRead', 'agyPicked', 'media', 'canForceSend', 'forcing', 'error', 'restarted', 'enabled'];

  fs.writeFileSync(file, [
    'const ref = <T>(value: T) => ({ value });',
    ...names.map((n) => `const ${ n } = ref<any>(${ n === 'state' ? '{}' : n === 'restarted' ? '0' : 'null' });`),
    'const from = ref<any>({ adapter: undefined });',
    'const adapterMode = ref<any>("acp");',
    'let heldFor = "conv-fake-1"; let trouble: any = null; let checkingNow = ""; let seekingModelIn = ""; let adapterSnapshot: any = null; let pendingHandoff = ""; let attempts = 0; let refusedFor = ""; let sendAfter = false; let enterOnEmpty = 0;',
    'const leanMemo = new Map(); const checkAgain = new Map();',
    'const keepNow = () => {}; const chatTroubleNone = () => null; const readPending = () => []; const noOptions = () => ({}); const noModelEvidence = () => ({});',
    'const resetConnecting = () => {}; const unfollow = () => {}; const startReading = () => {};',
    innerFn(chatSource, '  function adapterAtStart('),
    innerFn(chatSource, '  function readAgain('),
    'export const pressed = (o?: any) => { if (o) { sendAfter = o.sendAfter; enterOnEmpty = o.enterOnEmpty; } return { sendAfter, enterOnEmpty }; };',
    'export { readAgain, adapterMode, from };',
  ].join('\n'));
  const mod = await import(pathToFileURL(file).href);

  fs.rmSync(dir, { recursive: true, force: true });
  mod.readAgain('conv-fake-1');
  assert.equal(mod.adapterMode.value, 'acp', 'its CLI learned late is no reason to type into it');
  mod.from.value = { adapter: 'stream-json' };
  mod.readAgain('conv-fake-2');
  assert.equal(mod.adapterMode.value, 'stream-json');
  mod.from.value = { adapter: undefined };
  mod.readAgain('conv-fake-3');
  assert.equal(mod.adapterMode.value, 'tmux', 'another conversation the host says nothing of is a terminal until it says');
  // An Enter pressed in the last conversation is not this one's (D22).
  mod.pressed({ sendAfter: true, enterOnEmpty: 1 });
  mod.readAgain('conv-fake-4');
  assert.deepEqual(mod.pressed(), { sendAfter: false, enterOnEmpty: 0 });
});

test('after a reload a structured message is held again, its "seen" kept so the drain knows whether it arrived', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-kept-'));
  const file = path.join(dir, 'rig.ts');
  const kept = {
    'conv-fake-1': [
      { key: 'a', text: 'on its way', structured: true, held: false, seen: 1, queued: true },
      { key: 'b', text: 'refused', structured: true, failed: true, queued: true },
      { key: 'c', text: 'a terminal\'s', queued: true, failed: true },
    ],
  };

  fs.writeFileSync(file, [
    `import { storedPending } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'chat-state.mjs')).href) };`,
    `const readSending = (id) => (${ JSON.stringify(kept) })[id] || [];`,
    fnOf(chatSource, 'function readPending('),
    'export { readPending };',
  ].join('\n'));
  const { readPending } = await import(pathToFileURL(file).href);

  fs.rmSync(dir, { recursive: true, force: true });
  const back = readPending('conv-fake-1');

  assert.deepEqual(back.map((p) => [p.key, !!p.held, !!p.failed, p.seen]), [['a', true, false, 1], ['b', false, true, undefined], ['c', false, false, undefined]]);
});

const OWN_ROW = { conversations: [{ id: 'conv-fake-1', owner: 'fake-owner', adapter: 'acp' }] };
const handoffsOf = (mod) => mod.rig.frames.filter((f) => /^handoff_to_|^set_adapter$/.test(String(f.cmd || ''))).map((f) => f.cmd);

test('plan 8.4: the owner\'s Chat/Terminal switch hands over; another person\'s conversation is never handed over', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const own = await makeRig({ listing: OWN_ROW });

  await connected(own);
  assert.equal(await own.handoffToTmux(), true);
  assert.equal(await own.handoffToAdapter('acp'), true);
  assert.deepEqual(handoffsOf(own), ['handoff_to_tmux', 'handoff_to_adapter']);

  const shared = await makeRig({ listing: { conversations: [{ id: 'conv-fake-1', owner: 'fake-other', adapter: 'acp', readOnly: true }] } });

  await connected(shared);
  assert.equal(await shared.handoffToTmux(), false);
  assert.equal(await shared.handoffToAdapter('stream-json'), false);
  assert.deepEqual(handoffsOf(shared), [], 'a readOnly row: nothing sent');
  assert.equal(shared.adapterMode.value, 'acp', 'and nothing changed here either');
});

test('plan 8.7: a switch with no socket is a command: it says it waits, sends nothing and fails with its line after 10 s, and is never sent on a later open', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig({ listing: OWN_ROW });
  let settled = null;
  const going = mod.handoffToAdapter('acp').then((ok) => {
    settled = ok;
  });

  await flush();
  assert.equal(mod.connecting.value, true, 'it says it waits');
  assert.equal(await mod.handoffToAdapter('acp'), false, 'a second press while it waits sends nothing more');
  t.mock.timers.tick(9_000);
  await flush();
  assert.equal(settled, null, 'still waiting at 9 s');
  t.mock.timers.tick(2_000);
  await flush();
  await going;
  assert.equal(settled, false, 'failed at 10 s');
  assert.equal(mod.error.value, 'Not connected, so the chat did not open. Try again in a moment.', 'ER-5, for the view pressed');
  assert.equal(mod.connecting.value, false);
  assert.deepEqual(handoffsOf(mod), []);
  // Forgotten: the socket opening later, and reconnecting, hands nothing over.
  socketOf(mod).open();
  socketOf(mod).say(stateFrame());
  await flush();
  for (let i = 0; i < 2; i++) {
    socketOf(mod).drop(1006);
    await flush();
    mod.retryReconnect();
    socketOf(mod).open();
    socketOf(mod).say(stateFrame());
    await flush();
  }
  assert.deepEqual(handoffsOf(mod), [], 'never sent on a later open');

  // A socket that opens at 3 s takes it once.
  const soon = await makeRig({ listing: OWN_ROW });
  const sent = soon.handoffToAdapter('acp');

  t.mock.timers.tick(3_000);
  socketOf(soon).open();
  await flush();
  assert.equal(await sent, true);
  assert.deepEqual(handoffsOf(soon), ['handoff_to_adapter']);
  socketOf(soon).drop(1006);
  await flush();
  soon.retryReconnect();
  socketOf(soon).open();
  socketOf(soon).say(stateFrame());
  await flush();
  assert.deepEqual(handoffsOf(soon), ['handoff_to_adapter'], 'once');

  // The view moved to another conversation while it waited: that one's socket hands nothing over.
  const moved = await makeRig({ listing: OWN_ROW });
  const waiting = moved.handoffToAdapter('acp');

  moved.paneId.value = 'conv-fake-other';
  socketOf(moved).open();
  await flush();
  assert.equal(await waiting, false);
  assert.deepEqual(handoffsOf(moved), []);

  // To the terminal: the same wait, and ER-5 for the terminal; nothing changes here and nothing goes later.
  const toTerminal = await makeRig({ listing: OWN_ROW });

  toTerminal.adapterMode.value = 'acp';
  let handed = null;
  const leaving = toTerminal.handoffToTmux().then((ok) => {
    handed = ok;
  });

  await flush();
  assert.equal(toTerminal.connecting.value, true, 'it says it waits');
  assert.equal(await toTerminal.handoffToTmux(), false, 'a second press while it waits sends nothing more');
  t.mock.timers.tick(9_000);
  await flush();
  assert.equal(handed, null, 'still waiting at 9 s');
  t.mock.timers.tick(2_000);
  await flush();
  await leaving;
  assert.equal(handed, false);
  assert.equal(toTerminal.error.value, 'Not connected, so the terminal did not open. Try again in a moment.');
  assert.equal(toTerminal.adapterMode.value, 'acp', 'still the chat');
  socketOf(toTerminal).open();
  socketOf(toTerminal).say(stateFrame());
  await flush();
  assert.deepEqual(handoffsOf(toTerminal), [], 'never sent on a later open');

  const quiet = await makeRig({ listing: OWN_ROW });

  await connected(quiet);
  socketOf(quiet).drop(1006);
  await flush();
  quiet.retryReconnect();
  socketOf(quiet).open();
  socketOf(quiet).say(stateFrame());
  await flush();
  assert.deepEqual(handoffsOf(quiet), [], 'a reconnect, or a re-read, never hands anything over');
});

test('plan 8.4: the hand-off commands are sent from the two hand-offs alone, which the Chat/Terminal switch alone calls', () => {
  const sends = [...chatSource.matchAll(/'(handoff_to_tmux|handoff_to_adapter|set_adapter)'/g)]
    .map((m) => [m[1], [...chatSource.slice(0, m.index).matchAll(/\n {2}(?:async )?function (\w+)\(/g)].at(-1)[1]]);

  assert.deepEqual(sends, [
    ['handoff_to_adapter', 'handoffToAdapter'],
    ['handoff_to_tmux', 'handoffToTmux'],
  ]);
  // Nothing is kept for a later open (plan 8.7): the switch waits as the commands do, or fails.
  assert.doesNotMatch(chatSource, /pendingHandoff/);
  assert.match(innerFn(chatSource, '  async function switchSocket('), /const opened = await socketWithin\(COMMAND_SOCKET_MS\);/);
  assert.match(innerFn(chatSource, '  async function handoffToAdapter('), /if \(!await switchSocket\('chat'\)\) \{\n\s+return false;/);
  assert.match(innerFn(chatSource, '  async function handoffToTmux('), /if \(!await switchSocket\('terminal'\)\) \{\n\s+return false;/);
  for (const fn of ['handoffToAdapter', 'handoffToTmux']) {
    const body = innerFn(chatSource, `  async function ${ fn }(`);

    assert.match(body, /if \(!ownRow\(\)\) \{\n\s+return false;\n\s+\}/, `${ fn }: the owner's alone`);
  }
  const callers = fs.readdirSync(path.join(PKG, 'components'), { recursive: true })
    .filter((f) => /\.(vue|ts)$/.test(f))
    .flatMap((f) => {
      const text = fs.readFileSync(path.join(PKG, 'components', f), 'utf8');

      return [...text.matchAll(/\b(handoffToTmux|handoffToAdapter)\b/g)].map((m) => [f, m[1], [...text.slice(0, m.index).matchAll(/\n {4}(?:async )?(\w+)\(/g)].at(-1)?.[1]]);
    });

  assert.deepEqual(callers, [
    ['PodTerminal.vue', 'handoffToTmux', 'setView'],
    ['PodTerminal.vue', 'handoffToAdapter', 'setView'],
  ], 'the view switch, and nothing else');
});

// ── PodTerminal's switch, over a `this` of the test's own (ER-5) ──

/** A method (or computed) of PodTerminal, as a function over a `this` of the test's; `globals` are the module names it reads. */
function terminalMethod(signature, globals = {}) {
  const term = fs.readFileSync(path.join(PKG, 'components/PodTerminal.vue'), 'utf8');
  const start = term.indexOf(`    ${ signature } {\n`);

  assert.ok(start > 0, `PodTerminal has ${ signature }`);
  const body = term.slice(start + signature.length + 7, term.indexOf('\n    },\n', start));
  const params = /\(([^)]*)\)/.exec(signature)[1].split(',').map((p) => p.trim()).filter(Boolean);
  const Fn = signature.startsWith('async ') ? Object.getPrototypeOf(async() => {}).constructor : Function;
  // eslint-disable-next-line no-new-func
  const fn = new Fn(...Object.keys(globals), ...params, body);

  return function(...args) {
    return fn.call(this, ...Object.values(globals), ...args);
  };
}

const stored = {};
/** The terminal's own code (a file of its own): there, unless a test says it went. */
let codeGone = false;
const setView = terminalMethod('async setView(view)', {
  terminalCode: async() => {
    if (codeGone) {
      throw new Error('gone');
    }

    return {};
  },
  VIEW_KEY:     (session) => `agents.view.${ session }`,
  localStorage: { setItem: (k, v) => { stored[k] = v; } },
});
const switchWords = terminalMethod('switchWords()');
const onChatAdapter = terminalMethod('onChatAdapter(mode)');

/** A pane on `view` whose chat's hand-off answers when `answer` is called, with its error line as the chat would set it. */
function paneOn(view) {
  delete stored['agents.view.conv-fake-1'];
  let answer;
  const calls = [];
  const chat = {
    error:            '',
    handoffToTmux:    () => new Promise((resolve) => {
      calls.push('tmux');
      answer = (ok, error = '') => {
        chat.error = error; resolve(ok);
      };
    }),
    handoffToAdapter: (adapter) => new Promise((resolve) => {
      calls.push(`adapter:${ adapter }`);
      answer = (ok, error = '') => {
        chat.error = error; resolve(ok);
      };
    }),
  };
  const pane = {
    view,
    session:           'conv-fake-1',
    prefAdapter:       'acp',
    switching:         '',
    switchFailed:      '',
    state:             'open',
    socket:            { disconnect() { pane.disconnected = true; } },
    attachAsked:       true,
    $refs:             { chat },
    $nextTick:         (cb) => (cb ? Promise.resolve().then(cb) : Promise.resolve()),
    structuredAdapter: () => pane.prefAdapter,
    detachClient()     { pane.detached = true; },
    attachTerminal()   { pane.attached = true; },
    get switchWords()  { return switchWords.call(pane); },
  };

  return { pane, calls, answer: (...a) => answer(...a) };
}

test('ER-5: a switch to the terminal that did not open leaves the person in the chat, inert while it waits', async() => {
  const { pane, calls, answer } = paneOn('chat');
  const going = setView.call(pane, 'terminal');

  await flush();
  assert.equal(pane.switching, 'terminal');
  assert.equal(pane.view, 'chat', 'not moved while it waits');
  await setView.call(pane, 'terminal');
  assert.deepEqual(calls, ['tmux'], 'a second press does nothing');
  answer(false, 'Not connected, so the terminal did not open. Try again in a moment.');
  await going;
  assert.equal(pane.view, 'chat', 'stays on the chat, whose error line says why');
  assert.equal(pane.switching, '');
  assert.equal(pane.attached, undefined, 'the terminal was not attached');
  assert.equal(stored['agents.view.conv-fake-1'], undefined, 'nor kept as the choice');

  const ok = paneOn('chat');
  const moving = setView.call(ok.pane, 'terminal');

  await flush();
  ok.answer(true);
  await moving;
  assert.equal(ok.pane.view, 'terminal', 'handed over: the terminal');
  assert.equal(ok.pane.attached, true);
});

test('a terminal whose code went with an update is not handed the conversation: the chat stays as it is (V25)', async() => {
  const { pane, calls } = paneOn('chat');

  codeGone = true;
  setView.call(pane, 'terminal');
  await flush();
  codeGone = false;
  assert.deepEqual([calls, pane.view, pane.switching], [[], 'chat', '']);
});

test('ER-5: a switch to the chat that did not open leaves the person in the terminal, which says why', async() => {
  const { pane, calls, answer } = paneOn('terminal');
  const going = setView.call(pane, 'chat');

  await flush();
  assert.equal(pane.switching, 'chat', 'the chat is mounted out of sight to hand it over');
  assert.equal(pane.view, 'terminal', 'not moved while it waits');
  assert.equal(pane.switchWords, 'Connecting…', 'ST-1 over the terminal while it waits');
  assert.equal(pane.detached, undefined, 'the terminal is kept until it is done');
  await setView.call(pane, 'chat');
  assert.deepEqual(calls, ['adapter:acp'], 'a second press does nothing');
  answer(false, 'Not connected, so the chat did not open. Try again in a moment.');
  await going;
  assert.equal(pane.view, 'terminal');
  assert.equal(pane.switching, '');
  assert.equal(pane.switchWords, 'Not connected, so the chat did not open. Try again in a moment.', 'ER-5 over the terminal');
  assert.equal(pane.detached, undefined);
  assert.equal(pane.state, 'open', 'the terminal still attached');
  assert.equal(stored['agents.view.conv-fake-1'], undefined);

  // The next press starts clean.
  const again = setView.call(pane, 'chat');

  await flush();
  assert.equal(pane.switchWords, 'Connecting…');
  answer(true);
  await again;
  assert.equal(pane.view, 'chat', 'handed over: the chat');
  assert.equal(pane.switchFailed, '');
  assert.equal(pane.detached, true, 'and the terminal let go');
  assert.equal(pane.state, 'closed');
  assert.equal(stored['agents.view.conv-fake-1'], 'chat');
});

test('ER-5: the chat mounted for a switch does not move the view itself, and shows only when it is the view', () => {
  const term = fs.readFileSync(path.join(PKG, 'components/PodTerminal.vue'), 'utf8');
  const pane = { view: 'terminal', switching: 'chat', prefAdapter: '' };

  onChatAdapter.call(pane, 'acp');
  assert.equal(pane.view, 'terminal', 'the switch moves it, once handed over');
  pane.switching = '';
  onChatAdapter.call(pane, 'acp');
  assert.equal(pane.view, 'chat', 'a chat that turns out structured otherwise opens as the chat');
  assert.match(term, /<ChatPane\n\s+v-if="view === 'chat' \|\| switching === 'chat'"\n\s+v-show="view === 'chat'"/);
  // Said over the terminal in its state box, whose words are the switch's while it has any.
  const statusText = terminalMethod('statusText()');

  assert.equal(statusText.call({ state: 'open', switchWords: 'Connecting…' }), 'Connecting…');
  assert.equal(statusText.call({ state: 'closed', switchWords: 'Not connected, so the chat did not open. Try again in a moment.' }), 'Not connected, so the chat did not open. Try again in a moment.');
  assert.equal(statusText.call({ state: 'closed', switchWords: '' }), 'Disconnected');
  assert.equal(statusText.call({ state: 'open', switchWords: '' }), '');
});
