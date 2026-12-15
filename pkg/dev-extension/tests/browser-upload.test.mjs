// Unit tests for dev-api/browser-upload.mjs (cleanAttachments, evaluate, fetchGithubAsset, uploadToGithub).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluate, cleanAttachments, browserUploadFor,
} from '../dev-api/browser-upload.mjs';

function makeFailure(status, message) {
  return Object.assign(new Error(message), { status });
}

test('cleanAttachments: filters invalid entries and trims/clamps strings', () => {
  assert.deepEqual(cleanAttachments(null), []);
  assert.deepEqual(cleanAttachments([null, { path: '' }, { path: '   ' }, { path: ' a/b.png ', caption: 123 }]), [
    { path: 'a/b.png', caption: '' },
  ]);
  const long = 'x'.repeat(500);
  const [out] = cleanAttachments([{ path: long, caption: long }]);

  assert.equal(out.path.length, 400);
  assert.equal(out.caption.length, 400);
});

test('evaluate: returns value on success and throws exceptionDetails description on failure', async() => {
  const okSession = { send: async() => ({ result: { value: 42 } }) };

  assert.equal(await evaluate(okSession, (x) => x, 42), 42);

  const errSession = {
    send: async() => ({
      exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: boom' } },
    }),
  };

  await assert.rejects(() => evaluate(errSession, () => {}), /Error: boom/);
});

test('browserUploadFor: fetchGithubAsset serves direct public asset and caches it', async() => {
  let fetches = 0;
  const upload = browserUploadFor({
    cdpBase:         async() => 'http://127.0.0.1:9222',
    githubSigninAsk: async() => {},
    githubSigninWho: () => 'who',
    uploadTypes:     { '.png': 'image/png' },
    extOf:           (f) => `.${ f.split('.').pop() }`,
    failure:         makeFailure,
    fetch:           async() => {
      fetches++;

      return {
        ok:          true,
        headers:     new Headers({ 'content-type': 'image/png' }),
        arrayBuffer: async() => Buffer.from('PNGDATA'),
      };
    },
  });

  const a = await upload.fetchGithubAsset('https://github.com/user-attachments/assets/1');
  const b = await upload.fetchGithubAsset('https://github.com/user-attachments/assets/1');

  assert.equal(a.type, 'image/png');
  assert.equal(a.body.toString('utf8'), 'PNGDATA');
  assert.equal(b.body.toString('utf8'), 'PNGDATA');
  assert.equal(fetches, 1);
});

test('browserUploadFor: uploadToGithub rejects unsupported extensions and refuses when signed out', async() => {
  const asks = [];
  let closed = false;
  const upload = browserUploadFor({
    cdpBase:         async() => 'http://127.0.0.1:9222',
    githubSigninAsk: async(who, why) => {
      asks.push({ who, why });
    },
    githubSigninWho: () => 'workspace-1',
    uploadTypes:     { '.png': 'image/png' },
    extOf:           (f) => `.${ f.split('.').pop() }`,
    failure:         makeFailure,
    fs:              { statSync: () => ({ size: 10, mtimeMs: 1 }), readFileSync: () => Buffer.from('abc') },
    fetch:           async(url) => {
      if (String(url).includes('/json/close/')) {
        closed = true;

        return { ok: true };
      }

      return { ok: true, json: async() => ({ id: 'tab-1', webSocketDebuggerUrl: 'ws://127.0.0.1/tab-1' }) };
    },
    connect:         () => ({ on: () => {}, send: async() => ({}), close: () => {} }),
    evalInPage:      async() => ({ ready: false, loaded: true, signedOut: true }),
    pollMs:          1,
  });

  await assert.rejects(() => upload.uploadToGithub('/tmp/notes.txt', 'https://github.com/o/r/pull/1'), /not an image or a recording/);

  await assert.rejects(
    () => upload.uploadToGithub('/tmp/shot.png', 'https://github.com/o/r/pull/1'),
    /signed out of GitHub/,
  );
  assert.equal(asks.length, 1);
  assert.equal(asks[0].who, 'workspace-1');
  assert.equal(closed, true);
});
