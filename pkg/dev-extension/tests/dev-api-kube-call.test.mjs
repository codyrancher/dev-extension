// A call to the apiserver that is never answered used to hold what waited on it for node's own five minutes: every
// loop is one run at a time, and a page's watch reads its path again only when the last read is over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');

/** server.mjs's two calls, with a minute of `ms`. */
function kube(fetch, ms) {
  const slice = (name) => server.slice(server.indexOf(`async function ${ name }(`), server.indexOf('\n}\n', server.indexOf(`async function ${ name }(`)) + 2);

  return new Function('fetch', 'ROOT', 'saToken', 'K8S_WAIT_MS', `${ slice('k8s') } ${ slice('k8sText') } return { k8s, k8sText };`)(fetch, 'https://kube', () => 'token', ms);
}

test('an apiserver that never answers fails the call, whatever it was asked for', async() => {
  const { k8s, k8sText } = kube((url, { signal } = {}) => new Promise((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason));
    // Holds the process open as a socket would, and stands for the five minutes.
    setTimeout(() => reject(new Error('five minutes later')), 500);
  }), 20);

  await assert.rejects(k8s('/api/v1/pods'), { name: 'TimeoutError' });
  await assert.rejects(k8s('/api/v1/pods', { method: 'POST', body: '{}' }), { name: 'TimeoutError' });
  await assert.rejects(k8sText('/api/v1/namespaces/a/pods/b/log'), { name: 'TimeoutError' });
  assert.match(server, /^const K8S_WAIT_MS = 60_000;$/m);
});

test('a caller with a limit of its own keeps it', async() => {
  let seen;
  const mine = AbortSignal.timeout(5_000);

  await kube(async(url, { signal }) => {
    seen = signal;

    return { ok: true, text: async() => '{}' };
  }, 20).k8s('/api/v1/pods', { signal: mine });
  assert.equal(seen, mine);
});
