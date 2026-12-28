// GET /system/fs says which pod it read: the page opens a file from that pod, and could open none without it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');
const slice = (head) => {
  const at = server.indexOf(head);

  assert.ok(at > 0, head);

  return server.slice(at, server.indexOf('\n}\n', at) + 2);
};
const code = ['function systemFsPath(', 'function systemFsQuote(', 'async function systemFsPod(', 'function systemFsRun(', 'async function systemFsList('].map(slice).join('\n');

function listing(pod) {
  const free = {
    AGENT_CONTAINER: 'agent',
    FIND_FORMAT:     '%f',
    agentPod:        async() => pod,
    failure:         (status, message) => Object.assign(new Error(message), { status }),
    parseListing:    () => ({ entries: [{ name: 'notes' }], omitted: 0, total: 1 }),
    podExec:         async(namespace, name) => (namespace === 'dev-agents' && name === 'agent-1' ? 'notes\nFS-RC 0\n' : ''),
  };

  return new Function(...Object.keys(free), `${ code }\nreturn systemFsList;`)(...Object.values(free))(new URL('http://x/system/fs?path=/workspace'));
}

test('a listing names the pod it was read from', async() => {
  assert.deepEqual(await listing({ metadata: { name: 'agent-1', namespace: 'dev-agents' } }), {
    path: '/workspace', pod: 'agent-1', namespace: 'dev-agents', entries: [{ name: 'notes' }], omitted: 0, total: 1,
  });
});

test('a stopped agent pod is a 503 that says so', async() => {
  await assert.rejects(listing(null), (e) => e.status === 503 && /not running/.test(e.message));
});
