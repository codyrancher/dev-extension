// Step 1 of the data-model refactor: correctness hotfixes (docs/data-model/refactor-plan.md).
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

test('a Focus card reads and acts on its own repository, not rancher/dashboard by default', () => {
  const artifacts = source('focus-artifacts.ts');
  const focus = source('pages/Focus.vue');
  const subjectOf = artifacts.slice(artifacts.indexOf('export function subjectOf('), artifacts.indexOf('\n}\n', artifacts.indexOf('export function subjectOf(')));

  assert.match(subjectOf, /github\\\.com\\\/\(\[\^\/\\s\]\+\\\/\[\^\/\\s#\?\]\+\)\\\/\(\?:pull\|issues\)\\\//, 'the repository off the card\'s link');
  assert.match(subjectOf, /repo:\s+linked \|\| \(task\.workspace \? repoOf\(task\.workspace\) : DEFAULT_REPO\),/);
  assert.match(artifacts, /prDetail\(subject\.pr, subject\.repo\)/);
  assert.match(artifacts, /ciOf\(subject\.pr, subject\.repo, detail,/);
  assert.match(artifacts, /ciFailures\(pr, repo\)/);
  assert.match(artifacts, /ciFailureDetail\(pr, Number\(pick\.id\), repo\)/);
  assert.doesNotMatch(artifacts, /issueBody\(DEFAULT_REPO,/);
  assert.doesNotMatch(artifacts, /`(Pull request|Issue): \$\{ DEFAULT_REPO \}#/);
  assert.match(focus, /startPrReview\(store, \{ number: pr, title: task\.title \}, repo\)/);
  assert.match(focus, /startIssueFix\(store, \{ number: issue, title: task\.title \}, repo\)/);
});

test('a conversation\'s pane is read in the agent pod, where it runs', () => {
  assert.doesNotMatch(source('workspace-tools.ts'), /conversationPane/, 'the workspace-pod reader is gone');
  assert.match(source('reviews.ts'), /await sessionPane\(attach\.id, 80\)/);
  assert.match(source('focus-artifacts.ts'), /await sessionPane\(session\.id, 40\)/);
});
