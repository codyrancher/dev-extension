// Step 1 of the data-model refactor: correctness hotfixes (agents/docs/data-model/refactor-plan.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = source('dev-api/server.mjs');

/** dev-api's `once`, with its two module variables, as a function of its own. */
function buildOnce() {
  const start = server.indexOf('function once(work) {');
  const end = server.indexOf('\n}\n', start) + 2;

  return new Function(`let ticking = null; let tickingAgain = null; ${ server.slice(start, end) } return once;`)();
}

test('a doorbell during a listing gets one more listing after it, not the one that may have missed it', async() => {
  const once = buildOnce();
  const runs = [];
  let release;
  const work = () => new Promise((resolve) => {
    const n = runs.length + 1;

    runs.push(n);
    if (n === 1) {
      release = () => resolve(n);
    } else {
      resolve(n);
    }
  });

  const first = once(work);
  // Two doorbells while the first listing is still reading: they share one trailing listing.
  const second = once(work);
  const third = once(work);

  assert.equal(second, third, 'asked twice during one listing, one listing after it');
  release();
  assert.equal(await first, 1);
  assert.equal(await second, 2, 'answered by the listing that started after the ring');
  assert.deepEqual(runs, [1, 2], 'and only one more');

  // Nothing running: a call starts a listing of its own, as before.
  assert.equal(await once(work), 3);
});

test('a failed listing still gets the one owed after it', async() => {
  const once = buildOnce();
  let calls = 0;
  let fail;
  const work = () => new Promise((resolve, reject) => {
    calls++;
    if (calls === 1) {
      fail = () => reject(new Error('exec timed out'));
    } else {
      resolve('ok');
    }
  });
  const first = once(work);
  const after = once(work);

  fail();
  await assert.rejects(first);
  assert.equal(await after, 'ok');
});

test('a changed conversation write moves the stage now and is pushed now', () => {
  const start = server.indexOf('async function writeConversations(doc, changed) {');
  const body = server.slice(start, server.indexOf('\n}\n', start));

  assert.match(body, /if \(!changed\) \{\n\s*return;\n\s*\}/, 'an unchanged one still writes nothing');
  assert.match(body, /kickStatusTick\(\);\n\s*hubPublish\(\(p\) => p === '\/conversations'\);/);
});

test('a conversation\'s pane is read in the agent pod, where it runs', () => {
  assert.doesNotMatch(source('workspace-tools.ts'), /conversationPane/, 'the workspace-pod reader is gone');
  assert.match(source('reviews.ts'), /await sessionPane\(attach\.id, 80\)/);
});
