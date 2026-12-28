// Unit tests for dev-api/browser-upload.mjs (cleanAttachments, evaluate, fetchGithubAsset, uploadToGithub).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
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

/** An attachment's bytes as a player reads them: `start` to `end`, from a descriptor of its own. */
function bytesOf(got, start = 0, end = got.size - 1) {
  const fd = got.open();

  try {
    const bytes = Buffer.alloc(end - start + 1);

    return bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, start)).toString();
  } finally {
    fs.closeSync(fd);
  }
}

/** Attachments of `size` bytes, each `/assets/<id>` all of that character, over a hold of 100 bytes. */
function held({ size = 30, keepMs = 60_000, wait = async() => {} } = {}) {
  const fetched = [];
  const upload = browserUploadFor({
    cdpBase:     async() => Promise.reject(new Error('no browser here')),
    uploadTypes: {},
    extOf:       () => '',
    failure:     makeFailure,
    keepBytes:   100,
    keepMs,
    fetch:       async(url) => {
      fetched.push(url.at(-1));
      await wait(url.at(-1));

      return new Response(url.at(-1).repeat(size), { headers: { 'content-type': 'video/webm' } });
    },
  });

  return { fetched, get: (id, person) => upload.fetchGithubAsset(`https://github.com/user-attachments/assets/${ id }`, person) };
}

test('an attachment is fetched once for all the ranges a player asks for, together or one after another', async() => {
  const { fetched, get } = held({ size: 90 });
  const all = await Promise.all([get(1), get(1), get(1)]);

  assert.deepEqual(all.map((got) => [got.type, got.size, bytesOf(got, 80, 99)]), Array(3).fill(['video/webm', 90, '1'.repeat(10)]));
  assert.equal(bytesOf(await get(1)), '1'.repeat(90));
  assert.deepEqual(fetched, ['1']);
});

test('the attachments are held to a size, the oldest going first, and the newest stays though it is most of it', async() => {
  const { fetched, get } = held({ size: 45 });

  for (const id of [1, 2, 1, 2, 3, 2, 3, 1]) {
    assert.equal(bytesOf(await get(id)), String(id).repeat(45));
  }
  assert.deepEqual(fetched, ['1', '2', '3', '1'], 'a before and an after are both held; the first went for the third');
  const large = held({ size: 90 });

  for (const id of [1, 1, 2, 2]) {
    await large.get(id);
  }
  assert.deepEqual(large.fetched, ['1', '2'], 'one that leaves room for no other is held all the same');
  await assert.rejects(held({ size: 101 }).get(1), /no browser here/, 'one over all of it is the browser\'s to say the size of');
});

test('one that was asked for first and came last is not the one to go: it has only just been answered with', async() => {
  let come = () => {};
  const { fetched, get } = held({ size: 60, wait: (id) => (id === '1' ? new Promise((resolve) => {
    come = resolve;
  }) : null) });
  const slow = get(1);

  await get(2);
  come();
  assert.equal(bytesOf(await slow), '1'.repeat(60));
  await get(1);
  await get(2);
  assert.deepEqual(fetched, ['1', '2', '2'], 'the other made room for it');
});

test('an attachment goes by itself after its time, and a range being read is read to its end', async() => {
  const { fetched, get } = held({ keepMs: 30 });
  const got = await get(1);
  const fd = got.open();
  const file = fs.readlinkSync(`/proc/self/fd/${ fd }`);
  const open = () => fs.readdirSync('/proc/self/fd').filter((n) => {
    try {
      return fs.readlinkSync(`/proc/self/fd/${ n }`) === file;
    } catch {
      return false;
    }
  }).length;

  assert.equal(open(), 2, 'the one held, and the one being read');

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(fs.readFileSync(fd, 'utf8'), '1'.repeat(30));
  fs.closeSync(fd);
  assert.throws(() => got.open(), { status: 503 });
  // A close finishes in its own time.
  for (const until = Date.now() + 5000; open() && Date.now() < until;) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(open(), 0, 'its file is closed, and with it its room on the disk');
  await get(1);
  assert.deepEqual(fetched, ['1', '1']);
});

test('an attachment is held for whoever asked, and one nobody may read by its address is read in their own browser', async() => {
  const { fetched, get } = held();
  const [ann, bob] = ['u-ann', 'u-bob'].map((id) => ({ owner: `local---${ id }` }));

  await Promise.all([get(1, ann), get(1, ann), get(1, bob)]);
  assert.deepEqual(fetched, ['1', '1'], 'what one person\'s session sees is not the next one\'s');
  const asked = [];
  const upload = browserUploadFor({
    cdpBase:     async(person) => Promise.reject(new Error(`the browser of ${ asked.push(person) && person.owner }`)),
    uploadTypes: { '.png': 'image/png' },
    extOf:       () => '.png',
    failure:     makeFailure,
    fetch:       async() => new Response('', { status: 404 }),
  });

  await assert.rejects(upload.fetchGithubAsset('https://github.com/user-attachments/assets/1', bob), /the browser of local---u-bob/);
  await assert.rejects(upload.uploadToGithub(fileURLToPath(import.meta.url), 'https://github.com/owner/repo/pull/1', ann), /the browser of local---u-ann/);
  assert.deepEqual(asked, [bob, ann]);
});

test('a fetch that failed is not held', async() => {
  let fail = true;
  const { fetched, get } = held({ wait: async() => (fail ? Promise.reject(new Error('no network')) : null) });

  await assert.rejects(get(1), /no browser here/);
  fail = false;
  assert.equal((await get(1)).size, 30);
  assert.deepEqual(fetched, ['1', '1']);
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
