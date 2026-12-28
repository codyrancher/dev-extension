/**
 * The restore rig for machine chats (C9): what a page is given for a machine's structured chat before agents-api
 * restarts and after it, for claude (stream-json) and agy (ACP). On a machine the CLI goes on while agents-api is down,
 * so a turn running at a restart is still running after it: the restored chat says so, takes the rest of it, and ends
 * it, every step once. The stand is machines-c9-rig.mjs's.
 *
 * SIGTERM is a release's restart (state-api.sh): the chat keeps what it has drawn as of the byte it has had
 * (machine-transport.mjs, detach) and the next agents-api goes on from both.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { dir, done, holder, machineHome, MID, pageState, post, read, restart, said, steps, until, view } from './machines-c9-rig.mjs';

let made = 0;

for (const [cli, adapter, model] of [['claude', 'stream-json', 'claude-stand-in-5'], ['agy', 'acp', 'agy-stand-in-model']]) {
  /** A machine chat on the stand-in, started, and its holder's `out` on the machine. */
  const begin = async() => {
    const folder = path.join(machineHome(), 'proj');
    const { body } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter });

    assert.equal(body.id, `m-rig-${ ++made }`, JSON.stringify(body));
    assert.equal((await post('/conversations/start', { id: body.id, cli })).status, 200);

    return { id: body.id, out: () => read(path.join(holder(body.id), 'out')) };
  };
  const type = async(id, text) => {
    const typed = await post('/conversations/type', { id, text });

    assert.equal(typed.status, 200, JSON.stringify(typed.body));
  };

  test(`machine ${ cli }: a restart after a turn of several steps gives the page the chat it had`, async() => {
    const { id } = await begin();

    await type(id, 'STEPS 4 40');
    const was = view(await pageState(id, cli, adapter, done(4), 'the turn to end'));

    assert.deepEqual(said(was), steps(4), 'the live chat itself');
    assert.equal(was.model, model);
    await restart(id);
    // Every turn, every text once and in order, the tool calls, idle, and the model its replies ran on.
    assert.deepEqual(view(await pageState(id, cli, adapter, done(4), 'the restored state')), was);
    // Mutations: nothing kept at the detach, or the kept state not read - the history read back (agy's text joined,
    // claude's model the launch's).
  });

  test(`machine ${ cli }: rested, the chat draws its turns from the history cached here, and the machine is not asked`, async() => {
    const { id } = await begin();

    await type(id, 'STEPS 3 40');
    const was = view(await pageState(id, cli, adapter, done(3), 'the turn to end'));

    assert.equal((await post('/conversations/rest', { id })).status, 200);
    await until(() => fs.existsSync(path.join(dir, 'agent/sessions', `${ id }.resting`)), 'the rest');
    // The machine out of reach, and every ask of it written down: a resting chat is read here or not at all.
    const ssh = path.join(dir, 'bin/ssh');
    const asked = path.join(dir, `asked-${ id }`);

    fs.renameSync(ssh, `${ ssh }.kept`);
    fs.writeFileSync(ssh, `#!/bin/sh\necho "$*" >> ${ asked }\nexit 255\n`, { mode: 0o755 });
    try {
      const rested = await pageState(id, cli, adapter, (s) => s.resting, 'the resting chat');

      assert.deepEqual(view(rested).turns, was.turns, 'every turn, as the live chat had it');
      assert.equal(read(asked), '', 'the machine is not asked');
    } finally {
      fs.renameSync(`${ ssh }.kept`, ssh);
    }
    // Mutation: the page's home and the pod's folder for it, as a pod chat's - no turns ("Nothing has been said yet").
  });

  test(`machine ${ cli }: a restart in the middle of a turn says it is working, then takes the rest of it, every step once, a message sent meanwhile after it, and a restart after it changes nothing`, async() => {
    const { id, out } = await begin();
    let ended;

    // Twice: a turn on its own, and one with a message sent while it runs, which waits for it as with no restart.
    for (const [n, typed, said2, all, turns] of [[6, '', 1, steps(6), 2], [4, 'hello', 2, [...steps(6), ...steps(4), 'Reply: hello'], 6]]) {
      await type(id, `STEPS ${ n } 2000`);
      await until(() => (out().match(/Done 2\./g) || []).length === said2, 'two steps said on the machine');
      await restart(id);
      const running = view(await pageState(id, cli, adapter, (s) => s.turns.at(-1)?.role === 'assistant', 'the restored state'));

      // Not "Interrupted before replying", not idle with Stop gone: the turn is running on the machine.
      assert.equal(running.phase, 'working', JSON.stringify(running));
      assert.equal(running.turns.at(-1).status, 'working');
      typed && await type(id, typed);
      ended = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === turns, 'the turns to end'));
      assert.deepEqual(said(ended), all, 'each step once, in order, none lost');
      const turn = ended.turns[ended.turns.length - (typed ? 3 : 1)];

      assert.deepEqual([turn.tools, turn.status, ended.turn, ended.model], [n, 'completed', null, model]);
    }
    await restart(id);
    assert.deepEqual(view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 6, 'the state after a restart')), ended);
    // And it goes on.
    await type(id, 'again');
    const next = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 8, 'the next turn'));

    assert.deepEqual(said(next), [...said(ended), 'Reply: again']);
    if (cli === 'agy') {
      // One agy hears four agents-apis here: an answer still due to the last one must not be taken for one of this
      // one's, so no request id is used twice in all it is sent.
      const ids = read(path.join(holder(id), 'in')).split('\n').filter((l) => l.includes('"method"')).map((l) => JSON.parse(l).id).filter((n) => n !== undefined);

      assert.ok(ids.length >= 7, ids.join());
      assert.equal(new Set(ids).size, ids.length, `request ids: ${ ids.join() }`);
    }
    // Mutations: the running turn not taken back - its frames in a turn each, the text twice, working for ever; agy's
    // ids from 1; the phase idle at the start's end; the kept turn's end leaving it working or running, or not sending
    // what waited.
  });

  test(`machine ${ cli }: its CLI gone on the machine in the middle of a turn kept across a restart is said interrupted, and the chat goes on (10045)`, async() => {
    const { id, out } = await begin();

    await type(id, 'STEPS 8 1500');
    await until(() => out().includes('Done 2.'), 'two steps said on the machine');
    await restart(id);
    await until(() => out().includes('Done 3.'), 'a step said with this agents-api attached');
    process.kill(Number(read(path.join(holder(id), 'pid'))), 'SIGKILL');
    const cut = view(await pageState(id, cli, adapter, (s) => s.turns.at(-1)?.role === 'assistant' && s.turns.at(-1).status !== 'working', 'the turn to end'));

    // Not an error, and not a turn that ended quietly: the page says it stopped before it finished, with Continue.
    assert.deepEqual([cut.turn, cut.turns.length, cut.turns.at(-1).status], [null, 2, 'interrupted'], JSON.stringify(cut));
    assert.deepEqual(said(cut), steps(8).slice(0, said(cut).length));
    assert.ok(said(cut).includes('Done 3.'), said(cut).join(' '));
    await type(id, 'again');
    const next = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 4, 'the next turn'));

    assert.deepEqual(said(next), [...said(cut), 'Reply: again']);
  });
}
