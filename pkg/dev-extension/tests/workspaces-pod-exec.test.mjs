// What the page reads out of a workspace's pod by exec, when the exec is dropped (the pod being replaced, a network
// blip): it came back as nothing printed, which the chat remembered as "that picture is missing" for the tab's life and
// the file viewer said as "not readable from this pod". A read that never ran is an error, not an answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = stripTypeScriptTypes(fs.readFileSync(path.join(PKG, 'pod.ts'), 'utf8')).replace(/^import [^\n]*\n/gm, '');
const forgotten = [];
const pod = await import(`data:text/javascript;base64,${ Buffer.from(`const CHANNEL = 'release'; const devFetch = null; const forgetPod = (...a) => globalThis.__forgotten.push(a);\n${ src }`).toString('base64') }`);

globalThis.__forgotten = forgotten;
globalThis.window = { location: { origin: 'https://rancher.test' } };

/** The apiserver's exec: `answer(script)` is what it prints, or null for a socket that closes without a word. */
function execAnswering(answer) {
  globalThis.WebSocket = class {
    constructor(url) {
      const script = new URL(url).searchParams.getAll('command').at(-1);

      setTimeout(() => {
        const out = answer(script);

        if (out !== null) {
          this.onmessage({ data: `1${ btoa(out) }` });
          this.onmessage({ data: `3${ btoa(JSON.stringify({ status: 'Success' })) }` });
        }
        this.onclose();
      });
    }

    close() {}
  };
}

const target = { pod: 'p-1', container: 'dev', namespace: 'ns' };

test('a dropped exec is said as one: not a missing file, and not an empty directory', async() => {
  execAnswering(() => null);
  await assert.rejects(pod.statPodPath(target, '/workspace/a.png'), /The pod could not be reached: the exec was refused or dropped/);
  await assert.rejects(pod.listPodDir(target, '/workspace'), /could not be reached/);
  await assert.rejects(pod.readPodFileBase64(target, '/workspace/a.png'), /could not be reached/);
  assert.deepEqual(forgotten[0], ['ns', 'p-1'], 'and the pod is looked up again');

  execAnswering((script) => (script.includes('[ -d') ? 'none\n0\n' : 'b\na/\n'));
  assert.deepEqual(await pod.statPodPath(target, '/workspace/gone.png'), { kind: 'none', size: 0 }, 'an answer of "none" is still one');
  assert.deepEqual(await pod.listPodDir(target, '/workspace'), [{ name: 'a', dir: true }, { name: 'b', dir: false }]);
});

test('a picture that landed short is refused rather than handed over as whole', async() => {
  const picture = new Uint8Array(5000).buffer;

  execAnswering((script) => (script.includes('base64 -d') ? '3072\n' : ''));
  await assert.rejects(pod.writeImageToPod(target, '/workspace/.images/a.png', picture, 'the workspace'), /the image did not land in the workspace/);
  execAnswering((script) => (script.includes('base64 -d') ? '5000\n' : ''));
  await pod.writeImageToPod(target, '/workspace/.images/a.png', picture);
});
