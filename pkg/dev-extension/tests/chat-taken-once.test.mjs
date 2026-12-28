// A page that never heard its message was taken sends it again, by the same name (`messageId`). The agent gets it once:
// while it waits in the queue, once it has been read, and over a restart of agents-api, whose queue is kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { ProviderAdapterManager } from '../seed/agent/provider-adapter.mjs';

const tick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
const ID = 'unit-once-1';

/** An agents-api's manager over a claude that keeps what it is sent. `reads(n)`: claude says it has read its nth message. */
async function service(dir, { machine = '', silent = false } = {}) {
  const got = [];
  const at = { got, gone: false };
  const spawn = () => {
    const proc = Object.assign(new EventEmitter(), { pid: 4200, stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
    let buf = '';

    at.say = (o) => proc.stdout.write(`${ JSON.stringify(o) }\n`);
    proc.kill = () => {
      proc.emit('exit', 1, null);
      proc.emit('close', 1, null);
    };
    proc.stdin.on('data', (chunk) => {
      buf += chunk;
      for (let i; (i = buf.indexOf('\n')) !== -1; buf = buf.slice(i + 1)) {
        const msg = JSON.parse(buf.slice(0, i));

        if (msg.request?.subtype === 'initialize') {
          at.say({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
        } else if (msg.type === 'user') {
          got.push(msg);
          silent || at.say({ type: 'command_lifecycle', command_uuid: msg.uuid, state: 'queued' });
        }
      }
    });
    at.proc = proc;

    return proc;
  };
  const mgr = new ProviderAdapterManager({ sessionsDir: dir });

  mgr.register('stream-json', (opts) => new ClaudeStreamAdapter({ ...opts, ...(machine ? { machine } : {}), spawn, exitGraceMs: 30, killGraceMs: 30 }));
  at.adapter = await mgr.attach(ID, { adapter: 'stream-json', cwd: dir, home: dir, sessionsDir: dir });
  at.words = () => got.map((m) => m.message.content[0].text);
  at.queue = () => at.adapter.state.queuedFollowUps.map((q) => q.text);
  at.reads = (n) => {
    at.say({ ...got[n], isReplay: true });
    at.say({ type: 'command_lifecycle', command_uuid: got[n].uuid, state: 'started' });
  };
  at.send = (text, name) => mgr.submitTurn(ID, text, [], name);

  return at;
}

function place(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taken-once-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

/** The first message read, and its turn running. */
async function busy(s) {
  const first = s.send('FAKE first', 'm-0');

  await tick();
  s.reads(0);
  await first;
}

test('a message sent again while it is queued, or once it was read, is taken once; another in the same words is another', async(t) => {
  const s = await service(place(t));

  await busy(s);
  assert.equal((await s.send('FAKE go on', 'm-1')).queued, true);
  assert.deepEqual(await s.send('FAKE go on', 'm-1').then((a) => [a.queued, a.already]), [true, true]);
  assert.deepEqual(await s.send('FAKE first', 'm-0').then((a) => [a.accepted, a.already]), [true, true]);
  await tick();
  assert.deepEqual(s.words(), ['FAKE first', 'FAKE go on']);
  s.reads(1);
  await tick();
  await s.send('FAKE go on', 'm-1');
  await s.send('FAKE go on', 'm-2');
  await tick();
  assert.deepEqual(s.words(), ['FAKE first', 'FAKE go on', 'FAKE go on']);
  // An older page names none: each is a message, as ever.
  await s.send('FAKE go on');
  await s.send('FAKE go on');
  await tick();
  assert.equal(s.words().length, 5);
});

test('one the agent never got is not taken: the same name goes again', async(t) => {
  const s = await service(place(t), { silent: true });

  s.adapter.sendTurn = async() => {
    throw Object.assign(new Error('claude exited'), { code: 'not-sent' });
  };
  const both = await Promise.allSettled([s.send('FAKE lost', 'm-1'), s.send('FAKE lost', 'm-1')]);

  assert.deepEqual(both.map((b) => b.reason?.code), ['not-sent', 'not-sent'], 'both asks hear so');
  delete s.adapter.sendTurn;
  const again = s.send('FAKE lost', 'm-1');

  await tick();
  s.say({ ...s.got[0], isReplay: true });
  assert.equal((await again).already, undefined);
  assert.deepEqual(s.words(), ['FAKE lost']);
});

for (const machine of ['', 'fake-machine']) {
  test(`agents-api restarted with a message waiting: sent again by its page, it is taken once (${ machine || 'in the pod' })`, async(t) => {
    const dir = place(t);
    const was = await service(dir, { machine });

    await busy(was);
    await was.send('FAKE go on', 'm-1');
    await tick();
    assert.equal(was.words().length, 2, 'claude was given it');
    const now = await service(dir, { machine });

    assert.equal((await now.send('FAKE go on', 'm-1')).already, true);
    await tick();
    assert.deepEqual([now.words(), now.queue()], machine ? [[], ['FAKE go on']] : [['FAKE go on'], []], 'a machine\'s claude has it still, and is waited on; a new one is given it');
  });
}
