/**
 * The rest of the machine chats' restarts (C9; machines-c9-restore.test.mjs has what a page is given across one): a
 * message or an open that starts a CLI again on the machine, one that ended while agents-api was down, a rest whose
 * history cannot be copied, and an agents-api that is killed. SIGKILL keeps nothing: the chat is read back from the
 * machine's transcript, and what it says after the byte it had comes in one turn that its end ends.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { chatSocketQuery } from '../chat-socket.mjs';
import { CLAUDE_MODELS } from '../seed/claude-defaults.mjs';
import {
  agents, dir, done, holder, machineHome, MID, pageState, port, post, read, restart, said, sleep, startAgents, steps, TOKEN, until, view,
} from './machines-c9-rig.mjs';
import { pageTurns } from './page-turns-rig.mjs';

/** A page's chat socket on chat `id`: every frame it is sent, and `cmd` to send one of the page's commands. */
function chatSocket(id, cli, adapter) {
  const url = `ws://127.0.0.1:${ port }/conversations/chat?id=${ id }&${ chatSocketQuery({
    off: 0, soff: 0, sub: '', proj: '-workspace-conversations', home: path.join(dir, 'agent/.home'), cli, adapter,
  }) }`;
  const ws = new WebSocket(url, { headers: { 'x-state-token': TOKEN } });
  const frames = [];
  const times = [];
  const had = pageTurns();
  let openedAt = 0;

  ws.onopen = () => (openedAt = Date.now());
  ws.onmessage = (event) => frames.push(had(JSON.parse(event.data))) && times.push(Date.now());
  ws.onerror = () => {};

  return {
    frames,
    // Its states, and how long after its open the first came.
    states: () => frames.filter((f) => f.kind === 'adapter_state').map((f) => f.state),
    firstIn: () => times[frames.findIndex((f) => f.kind === 'adapter_state')] - openedAt,
    open: until(() => ws.readyState === 1, 'the chat socket to open'),
    cmd:  (got) => ws.send(JSON.stringify(got)),
    close: () => ws.close(),
  };
}

test('machine agy: a message that starts an agy slow to open its session says waking, and goes once though its page took the socket for lost meanwhile (10046)', async() => {
  const [cli, adapter] = ['agy', 'acp'];
  const folder = path.join(machineHome(), 'proj');
  const { body: { id } } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter });
  const slow = path.join(machineHome(), '.agy-open-ms');

  assert.equal((await post('/conversations/start', { id, cli })).status, 200);
  await post('/conversations/type', { id, text: 'first' });
  await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 2, 'the first reply');
  const a = chatSocket(id, cli, adapter);

  try {
    await a.open;
    await until(() => a.frames.some((f) => f.kind === 'adapter_state' && f.state.phase === 'idle'), 'page A to have the chat');
    // To an agy that runs: no waking said.
    a.cmd({ cmd: 'send_turn', text: 'second', cmdId: 'a-0' });
    assert.equal((await until(() => a.frames.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'a-0'), 'the ack to a running agy')).ok, true);
    await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.at(-1)?.text?.includes('Reply: second'), 'the second reply');
    assert.equal(a.frames.some((f) => f.state?.waking), false);
    // agy gone on the machine, and the next one opens its session 4 s after it starts, as agy waits on its backend.
    fs.writeFileSync(slow, '4000');
    process.kill(Number(read(path.join(holder(id), 'pid'))), 'SIGKILL');
    await until(() => a.frames.some((f) => f.kind === 'adapter_state' && f.state.phase === 'gone'), 'page A to see agy gone');
    a.cmd({ cmd: 'send_turn', text: 'again', cmdId: 'a-1' });
    // Waking, as a warm's start says: the page's own waking state, not a chat gone quiet.
    await until(() => a.frames.some((f) => f.kind === 'adapter_state' && f.state.waking === true), 'page A to be told it wakes');
    assert.equal(a.frames.some((f) => f.cmdId === 'a-1'), false, 'no ack before agy has the turn');
    // Page A gives up on its ack and opens another socket, B, which sends the message again (SEND_TURN_ACK_MS).
    a.close();
    const b = chatSocket(id, cli, adapter);

    try {
      await b.open;
      await until(() => b.frames.some((f) => f.kind === 'adapter_state'), 'page B to have a state');
      b.cmd({ cmd: 'send_turn', text: 'again', cmdId: 'b-1' });
      await until(() => b.frames.some((f) => f.kind === 'adapter_state' && f.state.waking === true), 'page B to be told it wakes');
      const ack = await until(() => b.frames.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'b-1'), 'the ack, once agy has the turn');

      assert.equal(ack.ok, true, JSON.stringify(ack));
      const states = b.frames.filter((f) => f.kind === 'adapter_state').map((f) => f.state);

      // Waking until agy has the session: no state between says otherwise, as one would end the page's waking line.
      assert.equal(states[states.findIndex((st) => st.waking) + 1]?.phase, 'idle', JSON.stringify(states.map((st) => st.phase)));
      const next = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.at(-1)?.text?.includes('Reply: again'), 'the reply'));

      // Once: page A's send, whose socket went, is not run as well.
      assert.deepEqual(next.turns.filter((t) => t.role === 'user').map((t) => t.text), ['first', 'second', 'again']);
      await sleep(500);
      assert.deepEqual(view(await pageState(id, cli, adapter, (s) => s.phase === 'idle', 'the chat after')).turns.filter((t) => t.role === 'user').length, 3);
      // Gone again, and its session not to be had: waking, then gone as the reopen failed, and the message refused with
      // its code, which the page draws "not sent" with Send again (drainHeld).
      fs.rmSync(slow);
      const sessionId = states.at(-1).sessionId;

      const live = b.frames.length;

      process.kill(Number(read(path.join(holder(id), 'pid'))), 'SIGKILL');
      await until(() => b.frames.slice(live).some((f) => f.state?.phase === 'gone'), 'page B to see agy gone');
      await sleep(200);
      fs.rmSync(path.join(machineHome(), '.gemini', 'antigravity-cli', 'brain', sessionId), { recursive: true });
      const from = b.frames.length;

      b.cmd({ cmd: 'send_turn', text: 'lost', cmdId: 'b-2' });
      const refused = await until(() => b.frames.find((f) => f.cmdId === 'b-2'), 'the refusal');
      const after = b.frames.slice(from).filter((f) => f.kind === 'adapter_state').map((f) => f.state);

      assert.deepEqual([refused.ok, refused.code], [false, 'resume-failed'], JSON.stringify(refused));
      assert.deepEqual(after.map((st) => [!!st.waking, st.phase, st.closedReason || '']), [[true, 'gone', ''], [false, 'gone', 'resume-failed']]);
    } finally {
      b.close();
    }
  } finally {
    a.close();
    fs.rmSync(slow, { force: true });
  }
});

test('machine agy: a chat opened on an agy that went wakes it: each socket says waking at once and never gone, a message meanwhile goes once agy has the session; one whose open fails is refused, never asked, and Send again goes once (10046)', async() => {
  const [cli, adapter] = ['agy', 'acp'];
  const folder = path.join(machineHome(), 'proj');
  const { body: { id } } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter });
  const slow = path.join(machineHome(), '.agy-open-ms');
  const asked = path.join(machineHome(), '.agy-asked');
  const sockets = [];
  const socket = async() => {
    const s = chatSocket(id, cli, adapter);

    sockets.push(s);
    await s.open;

    return s;
  };
  const log = () => read(asked).split('\n').filter(Boolean);
  // Its session reopened: by resume or load, whichever the adapter asks.
  const opens = (said) => log().filter((l) => new RegExp(`^${ said } session/(resume|load)$`).test(l));
  // Gone on the machine, its next agy opening its session `ms` after it starts.
  const kill = async(s, ms) => {
    const from = s.frames.length;

    fs.writeFileSync(slow, String(ms));
    fs.rmSync(asked, { force: true });
    process.kill(Number(read(path.join(holder(id), 'pid'))), 'SIGKILL');
    await until(() => s.frames.slice(from).some((f) => f.state?.phase === 'gone'), 'agy gone');
  };
  // A socket opened in the wake: its first state at once, waking, and every state waking until agy is idle.
  const woke = (s) => {
    const states = s.states();
    const idle = states.findIndex((st) => st.phase === 'idle');

    assert.ok(s.firstIn() < 1_000, `its first state ${ s.firstIn() } ms after its open`);
    assert.ok(idle > 0, JSON.stringify(states.map((st) => st.phase)));
    assert.deepEqual(states.slice(0, idle).map((st) => [st.phase, st.waking]), states.slice(0, idle).map(() => ['gone', true]));
  };
  const users = async() => view(await pageState(id, cli, adapter, (st) => st.phase === 'idle', 'the chat')).turns.filter((t) => t.role === 'user').map((t) => t.text);

  assert.equal((await post('/conversations/start', { id, cli })).status, 200);
  await post('/conversations/type', { id, text: 'first' });
  await pageState(id, cli, adapter, (st) => st.phase === 'idle' && st.turns.length === 2, 'the first reply');
  try {
    const a = await socket();

    await until(() => a.states().some((st) => st.phase === 'idle'), 'page A to have the chat');
    await kill(a, 3000);
    // The page reloaded: its new socket's open wakes agy, and a second socket joins the wake, which sends Continue.
    a.close();
    const b = await socket();

    await sleep(1_000);
    const c = await socket();

    c.cmd({ cmd: 'send_turn', text: 'Continue.', cmdId: 'c-1' });
    const sent = await until(() => c.frames.find((f) => f.cmdId === 'c-1'), 'the ack');

    assert.equal(sent.ok, true, JSON.stringify(sent));
    woke(b);
    woke(c);
    await pageState(id, cli, adapter, (st) => st.phase === 'idle' && st.turns.at(-1)?.text === 'Reply: Continue.', 'the reply');
    // agy asked the prompt after it answered the open, and once.
    assert.ok(opens('answered').length === 1 && log().indexOf(opens('answered')[0]) < log().indexOf('asked session/prompt'), log().join(', '));
    assert.equal(log().filter((l) => l === 'asked session/prompt').length, 1);
    assert.deepEqual(await users(), ['first', 'Continue.']);

    // Again, and its session not there to open: the message sent in the wake is refused with the open's code, and agy
    // was never asked it.
    const session = path.join(machineHome(), '.gemini', 'antigravity-cli', 'brain', b.states().at(-1).sessionId);

    await kill(c, 1500);
    fs.renameSync(session, `${ session }.aside`);
    b.close();
    c.close();
    const d = await socket();

    d.cmd({ cmd: 'send_turn', text: 'lost', cmdId: 'd-1' });
    const refused = await until(() => d.frames.find((f) => f.cmdId === 'd-1'), 'the refusal');

    assert.deepEqual([refused.ok, refused.code], [false, 'resume-failed'], JSON.stringify(refused));
    assert.deepEqual([d.states()[0].waking, d.states().at(-1).waking, d.states().at(-1).closedReason], [true, undefined, 'resume-failed']);
    assert.equal(log().includes('asked session/prompt'), false, log().join(', '));
    assert.equal(opens('asked').length, 1, `one open for both: ${ log().join(', ') }`);
    // Send again, once the session is there: it goes, once.
    fs.renameSync(`${ session }.aside`, session);
    d.cmd({ cmd: 'send_turn', text: 'lost', cmdId: 'd-2' });
    assert.equal((await until(() => d.frames.find((f) => f.cmdId === 'd-2'), 'the second ack')).ok, true);
    await pageState(id, cli, adapter, (st) => st.phase === 'idle' && st.turns.at(-1)?.text === 'Reply: lost', 'its reply');
    assert.equal(log().filter((l) => l === 'asked session/prompt').length, 1);
    assert.deepEqual(await users(), ['first', 'Continue.', 'lost']);
  } finally {
    sockets.forEach((s) => s.close());
    fs.rmSync(slow, { force: true });
    fs.rmSync(asked, { force: true });
  }
});

test('machine agy: a turn whose agy ended while agents-api was down is said interrupted, and the chat goes on with a new agy', async() => {
  const [cli, adapter] = ['agy', 'acp'];
  const folder = path.join(machineHome(), 'proj');
  const { body: { id } } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter });

  assert.equal((await post('/conversations/start', { id, cli })).status, 200);
  await post('/conversations/type', { id, text: 'STEPS 6 2000' });
  await until(() => read(path.join(holder(id), 'out')).includes('Done 2.'), 'two steps said on the machine');
  // agents-api down, and agy with it on the machine: at the next attach its holder starts a new one (`new`).
  const log = path.join(dir, 'agents.log');
  const had = read(log).split(`restored structured session ${ id } (`).length;
  const gone = new Promise((resolve) => agents.on('exit', resolve));

  agents.kill('SIGTERM');
  await gone;
  process.kill(Number(read(path.join(holder(id), 'pid'))), 'SIGKILL');
  await until(() => fs.existsSync(path.join(holder(id), 'exit')), 'the holder to see agy end');
  await startAgents();
  await until(() => read(log).split(`restored structured session ${ id } (`).length > had, `${ id } attached again`);
  const cut = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 2, 'the restored state'));

  // What it said after the byte the last agents-api had went with its holder: the steps up to there, in order.
  assert.deepEqual([cut.turn, cut.turns[1].status, said(cut).slice(0, 1)], [null, 'interrupted', ['Done 1.']]);
  assert.deepEqual(said(cut), steps(6).slice(0, said(cut).length));
  // The new agy was opened as any is, in the chat's session, and the chat goes on in it.
  const [init, reopen] = read(path.join(holder(id), 'in')).split('\n').filter(Boolean).map((l) => JSON.parse(l));

  assert.equal(init.method, 'initialize');
  assert.match(reopen.method, /^session\/(resume|load)$/);
  assert.equal(reopen.params.sessionId, read(path.join(dir, 'agent/sessions', `${ id }.id`)).trim());
  await post('/conversations/type', { id, text: 'again' });
  const next = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 4, 'the next turn'));

  assert.deepEqual(said(next), [...said(cut), 'Reply: again']);
  // Mutations: the holder taken as live (nothing opens the new agy), or the kept prompt left waiting (working for ever).
});

test('machine claude: a chat whose history cannot be copied at its rest rests all the same', async() => {
  const folder = path.join(machineHome(), 'proj');
  const { body: { id } } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter: 'stream-json' });

  assert.equal((await post('/conversations/start', { id, cli: 'claude' })).status, 200);
  await post('/conversations/type', { id, text: 'STEPS 1 40' });
  await pageState(id, 'claude', 'stream-json', done(1), 'the turn to end');
  // Its claude was given the models its aliases run (claude-defaults.mjs), the machine's env naming none.
  const environ = fs.readFileSync(`/proc/${ read(path.join(holder(id), 'pid')).trim() }/environ`, 'utf8').split('\0');

  assert.deepEqual(Object.entries(CLAUDE_MODELS).filter(([key, value]) => environ.includes(`${ key }=${ value }`)).length, 2, environ.filter((e) => /^ANTHROPIC/.test(e)).join(' '));
  // Its cache made a file, so the copy into it fails.
  const cache = path.join(dir, 'agent/.machine-cache', id);

  fs.rmSync(cache, { recursive: true, force: true });
  fs.writeFileSync(cache, '');
  assert.equal((await post('/conversations/rest', { id })).status, 200);
  assert.ok(fs.existsSync(path.join(dir, 'agent/sessions', `${ id }.resting`)));
  assert.match(read(path.join(dir, 'agents.log')), new RegExp(`RESTED ${ id } stream-json rest`));
  // Mutation: the copy's failure not caught - the rest answers 500 and the agent is left running.
});

test('machine claude: an agents-api killed in the middle of a turn keeps nothing, and the rest of the turn comes in one turn that its end ends', async() => {
  const cli = 'claude';
  const adapter = 'stream-json';
  const folder = path.join(machineHome(), 'proj');
  const { body: { id } } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter });

  assert.equal((await post('/conversations/start', { id, cli })).status, 200);
  await post('/conversations/type', { id, text: 'STEPS 6 1500' });
  await until(() => read(path.join(holder(id), 'out')).includes('Done 2.'), 'two steps said on the machine');
  await restart(id, 'SIGKILL');
  const ended = view(await pageState(id, cli, adapter, done(6), 'the turn to end'));
  const words = said(ended);

  // Nothing stuck working, and nothing lost. What claude said between the byte the killed agents-api had and the
  // restart can be both in the history read back and in the turn after it: that is what keeping the state is for.
  assert.equal(ended.phase, 'idle');
  assert.deepEqual([...new Set(words)], steps(6));
  assert.equal(ended.model, 'claude-stand-in-5');
  // Mutation: no turn of claude's own after an attach - a turn a frame, the last working for ever.
});
