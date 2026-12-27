// Slow is not gone: dev-api ran `state-api.sh start` in the agent pod 49 times in four hours, always at a service that was
// already running and only slow under a full machine (2026-12-27). Here a real server that takes the connection and
// answers late, breaks off, or is not there, with dev-api's own client (dev-api/agents-api.mjs) over real sockets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

import { agentsApiSupervisor, AGENTS_API_VERSION } from '../dev-api/agents-api.mjs';

const TOKEN = 'ab'.repeat(32);

/** agents-api as slow as `pod.late` ms, breaking off instead while `pod.breaks`, and dev-api's client of it. */
async function rig(t) {
  const pod = { late: 0, breaks: false, execs: [], asked: 0 };
  const server = http.createServer((req, res) => {
    pod.asked++;
    if (pod.breaks) {
      req.socket.destroy();

      return;
    }
    setTimeout(() => {
      res.writeHead(200, { 'x-state-api': String(AGENTS_API_VERSION), 'content-type': 'application/json' });
      res.end(JSON.stringify({ version: AGENTS_API_VERSION, ok: true, service: { pid: 7 } }));
    }, pod.late);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const stop = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });

  t.after(stop);
  pod.api = agentsApiSupervisor({
    url:    `http://127.0.0.1:${ port }`,
    fetch,
    readMs: 120,
    dial:   (at) => net.connect(at),
    exec:   async(verb) => {
      pod.execs.push(verb);
      if (!server.listening) {
        await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
      }

      return { pod: 'agent-x', out: `state-api started (7) on 8111\ntoken ${ TOKEN }\n` };
    },
  });
  pod.stop = stop;

  return pod;
}

test('a service that takes the connection and is late is waited for, whoever asks, and nothing is run in its pod', async(t) => {
  const pod = await rig(t);

  pod.late = 400;
  for (let i = 0; i < 3; i++) {
    await assert.rejects(pod.api.call('/conversations'), (e) => e.status === 503 && e.upstream === 0);
  }
  await assert.rejects(pod.api.write('/conversations/rename', { id: 'agent-1' }, { timeoutMs: 120 }), /it may have done it/);
  assert.equal((await pod.api.relay('/sessions')).status, 0);
  assert.equal((await pod.api.upgrade('/conversations/terminal', { timeoutMs: 120 })).status, 0);
  pod.breaks = true;
  await assert.rejects(pod.api.call('/conversations'), (e) => e.status === 503);
  assert.deepEqual(pod.execs, []);
  assert.equal(pod.asked, 7, 'and each asked once');

  Object.assign(pod, { late: 0, breaks: false });
  assert.equal((await pod.api.call('/conversations')).ok, true);
  assert.equal(pod.api.report().ok, true, 'it answers again, and that is all it took');
});

test('one that is not there is still started, with one exec', async(t) => {
  const pod = await rig(t);

  await pod.stop();
  assert.equal((await pod.api.call('/conversations')).ok, true);
  assert.deepEqual(pod.execs, ['start']);
});
