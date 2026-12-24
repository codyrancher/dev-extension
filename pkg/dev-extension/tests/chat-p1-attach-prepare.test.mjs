// Surprise 8: ProviderAdapterManager.attach asks for `prepare()` (A5: the credential and the guide) only when it starts
// or restarts the agent. One running in the mode asked for is handed back as it is, with nothing prepared: opening a
// running chat paid ~400 ms of scripts for opts attach never read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ProviderAdapter, ProviderAdapterManager } from '../seed/agent/provider-adapter.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async(check) => {
  for (let i = 0; i < 200 && !check(); i++) {
    await sleep(5);
  }
  assert.ok(check(), 'timed out');
};

class FakeAdapter extends ProviderAdapter {
  async startSession(opts = {}) {
    this.started = true;
    this.paused = false;
    this._exited = false;
    this.startedWith = [...(this.startedWith || []), opts];
    this.updateState({ phase: 'idle', sessionId: opts.sessionId || 'FAKE-cli-1' });
  }
}

/** A manager over a scratch folder, and a `prepare` that counts its calls and answers what a start needs. */
function rig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attach-prepare-'));
  const manager = new ProviderAdapterManager({ sessionsDir: dir });
  const made = [];
  let prepared = 0;

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const mode of ['acp', 'stream-json']) {
    manager.register(mode, (opts) => {
      const adapter = new FakeAdapter(opts);

      made.push(adapter);

      return adapter;
    });
  }
  const prepare = async() => {
    prepared += 1;

    return { cwd: '/tmp/FAKE-work', env: { FAKE_PREPARED: String(prepared) } };
  };

  return {
    manager, made, prepare, prepared: () => prepared,
  };
}

test('attach prepares a new agent first, and hands one running in that mode back as it is, preparing nothing', async(t) => {
  const r = rig(t);
  const first = await r.manager.attach('FAKE-c1', { adapter: 'stream-json', prepare: r.prepare });

  assert.equal(r.prepared(), 1);
  assert.equal(first.startedWith.at(-1).env.FAKE_PREPARED, '1', 'started with what was prepared');
  assert.equal('prepare' in first.startedWith.at(-1), false, 'prepare is not an opt the adapter is given');
  for (let n = 0; n < 3; n++) {
    assert.equal(await r.manager.attach('FAKE-c1', { adapter: 'stream-json', prepare: r.prepare }), first);
  }
  assert.equal(r.prepared(), 1, 'nothing prepared for the one running');
  assert.equal(first.startedWith.length, 1, 'and nothing started');
  // Mutation: prepare before looking at what runs - 4 preparations.
});

test('attach prepares again for a paused or exited agent, before starting it again', async(t) => {
  for (const how of ['paused', '_exited']) {
    const r = rig(t);
    const adapter = await r.manager.attach('FAKE-c2', { adapter: 'acp', prepare: r.prepare });

    adapter[how] = true;
    assert.equal(await r.manager.attach('FAKE-c2', { adapter: 'acp', prepare: r.prepare }), adapter, how);
    assert.equal(r.prepared(), 2, `${ how }: prepared again`);
    assert.deepEqual(adapter.startedWith.map((o) => o.env.FAKE_PREPARED), ['1', '2'], `${ how }: started again with it`);
  }
  // Mutation: no prepare on the restart path - the second start has the first's opts.
});

test('attach prepares for a start in another mode, and calls prepare once for attaches that wait on one start', async(t) => {
  const r = rig(t);
  const acp = await r.manager.attach('FAKE-c3', { adapter: 'acp', prepare: r.prepare });
  const claude = await r.manager.attach('FAKE-c3', { adapter: 'stream-json', prepare: r.prepare });

  assert.notEqual(claude, acp);
  assert.equal(r.prepared(), 2, 'the other mode is a start');

  const both = await Promise.all([
    r.manager.attach('FAKE-c4', { adapter: 'acp', prepare: r.prepare }),
    r.manager.attach('FAKE-c4', { adapter: 'acp', prepare: r.prepare }),
  ]);

  assert.equal(both[0], both[1]);
  assert.equal(r.prepared(), 3, 'one start, one preparation');
  // A caller with opts and no prepare is as it was.
  const plain = await r.manager.attach('FAKE-c5', { adapter: 'acp', cwd: '/tmp/FAKE-plain' });

  assert.equal(plain.startedWith.at(-1).cwd, '/tmp/FAKE-plain');
});

test('a restart of an agent that went is a start in flight: what comes meanwhile waits on it, a turn goes after it, and one it fails is never sent (10046)', async(t) => {
  const r = rig(t);
  const adapter = await r.manager.attach('FAKE-c6', { adapter: 'acp', prepare: r.prepare });
  const said = [];
  let open;

  // Its restarts open as the test says, as agy's waits on its backend, and as agy's it is not `_exited` meanwhile.
  adapter.startSession = async function(opts) {
    said.push('start');
    this._exited = false;
    try {
      await new Promise((resolve, reject) => (open = { resolve, reject }));
    } catch (e) {
      this._exited = true;
      throw e;
    }
    this.startedWith.push(opts);
  };
  adapter.sendTurn = async(text) => said.push(`turn ${ text }`);

  for (const [how, end] of [['opened', () => open.resolve()], ['failed', () => open.reject(Object.assign(new Error('FAKE could not reopen'), { code: 'resume-failed' }))]]) {
    adapter._exited = true;
    said.length = 0;
    const first = r.manager.attach('FAKE-c6', { adapter: 'acp', prepare: r.prepare });

    await until(() => open && said.length === 1);
    assert.ok(r.manager.starting('FAKE-c6'), `${ how }: starting`);
    const second = r.manager.attach('FAKE-c6', { adapter: 'acp', prepare: r.prepare });
    const turn = r.manager.submitTurn('FAKE-c6', 'FAKE meanwhile');

    await sleep(20);
    assert.deepEqual(said, ['start'], `${ how }: one start, and no turn before it is over`);
    end();
    open = null;
    if (how === 'opened') {
      assert.deepEqual([await first, await second], [adapter, adapter]);
      await turn;
      assert.deepEqual(said, ['start', 'turn FAKE meanwhile']);
    } else {
      for (const p of [first, second, turn]) {
        await assert.rejects(p, { code: 'resume-failed' });
      }
      assert.deepEqual(said, ['start'], 'never sent');
    }
    assert.equal(r.manager.starting('FAKE-c6'), null, `${ how }: over`);
  }
  // A turn's own restart (_live) is one too, and its waiters get the adapter.
  adapter._exited = true;
  said.length = 0;
  const turn = r.manager.submitTurn('FAKE-c6', 'FAKE after');

  await until(() => open);
  const waiting = r.manager.starting('FAKE-c6');

  assert.ok(waiting);
  open.resolve();
  assert.equal(await waiting, adapter);
  await turn;
  assert.deepEqual(said, ['start', 'turn FAKE after']);
});
