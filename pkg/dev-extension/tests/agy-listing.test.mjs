/**
 * An Antigravity (`agy`) conversation in the listing (agent-activity.mjs, agent-conversations.mjs and
 * agents-api's readIdentity): busy while agy works, `input` while it waits on its person, and back again.
 *
 * `node --test pkg/dev-extension/tests/agy-listing.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { activityBucket } from '../agent-activity.mjs';
import { foldConversation } from '../agent-conversations.mjs';
import { agyPendingQuestion } from '../agy-listing.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.parse('2026-11-26T08:00:00Z');
const quiet = (event, over = {}) => ({
  alive: true, resting: false, event, notification: '', at: new Date(NOW - 120_000).toISOString(), wroteAgo: 120, ...over,
});

test('a busy agy conversation is working by its own hook events, after its transcript has gone quiet (the PM\'s item 8)', () => {
  // agy's events: a turn it began itself, and the model calls inside a turn.
  for (const event of ['TurnStart', 'PreInvocation', 'PostInvocation']) {
    assert.equal(activityBucket(quiet(event), 0, NOW), 'working', event);
  }
  assert.equal(activityBucket(quiet('AgyWaiting'), 0, NOW), 'input');
  assert.equal(activityBucket(quiet('AgyIdle'), 0, NOW), 'idle');
  assert.equal(activityBucket(quiet('Stop'), 0, NOW), 'idle', 'unchanged');
});

test('the fold lists an agy conversation as input while its question is open or its title says it waits, and only while its pane runs', () => {
  const dir = {
    id: 'p-ws-3', born: '2026-11-26T07:00:00Z', stamped: true, title: 'Discuss draft #7', cli: 'agy', cost: null,
  };
  const fact = { ...quiet('UserPromptSubmit'), stamp: NOW - 120_000, wroteAgo: 3 };
  const fold = (d, f) => foldConversation(new Map(), d, f, { at: NOW, now: NOW }).record.state;

  assert.equal(fold(dir, fact), 'working', 'without a question');
  assert.equal(fold({ ...dir, asking: true }, fact), 'input', 'its transcript\'s last call is a question with no answer');
  assert.equal(fold(dir, { ...fact, event: 'AgyWaiting' }), 'input', 'even inside the transcript\'s working window');
  assert.notEqual(fold({ ...dir, asking: true }, { ...fact, alive: false }), 'input', 'a pane that is not there is not asking');
  assert.equal(fold({ ...dir, cli: 'claude', asking: true }, fact), 'working', 'claude\'s are the hooks\' to say');
});

test('agents-api reads "asking" off the tail of an agy transcript, again only when the file changed', async() => {
  const api = fs.readFileSync(path.join(ROOT, 'seed', 'agent', 'state-api.mjs'), 'utf8');
  const source = api.slice(api.indexOf('async function agyAskingOf('), api.indexOf('\n}\n', api.indexOf('async function agyAskingOf(')) + 3);
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-brain-'));
  const file = path.join(brain, 'c', '.system_generated', 'logs', 'transcript_full.jsonl');
  let imports = 0;

  fs.mkdirSync(path.dirname(file), { recursive: true });
  // eslint-disable-next-line no-new-func
  const agyAskingOf = new Function('fs', 'TRANSCRIPT', 'AGY_BRAIN_DIR', 'agyAskingHeld', 'AGY_ASK_TAIL', 'seedImport', 'readRange', `${ source }; return agyAskingOf;`)(
    fs, /^\/[A-Za-z0-9_./-]{1,400}\.jsonl$/, brain, new Map(), 128 * 1024,
    async() => {
      imports++;

      return { agyPendingQuestion };
    },
    async(handle, start, end) => {
      const buffer = Buffer.alloc(end - start);

      await handle.read(buffer, 0, buffer.length, start);

      return buffer.toString('utf8');
    },
  );

  try {
    const fixture = (name) => fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'agy', 'transcripts', name), 'utf8');

    fs.writeFileSync(file, fixture('02-ask-question-pending.jsonl'));
    assert.equal(await agyAskingOf(file), true);
    assert.equal(await agyAskingOf(file), true);
    assert.equal(imports, 1, 'the same file, unchanged: not read again');
    fs.writeFileSync(file, fixture('03-ask-question-answered.jsonl'));
    assert.equal(await agyAskingOf(file), false, 'answered');
    assert.equal(await agyAskingOf('/elsewhere/transcript.jsonl'), false, 'only a transcript in agy\'s brain');
  } finally {
    fs.rmSync(brain, { recursive: true, force: true });
  }
});
