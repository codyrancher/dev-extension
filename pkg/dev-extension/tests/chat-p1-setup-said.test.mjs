// P1, D20: a setup step that failed and is tried again stays `working`, and the stage said only "Taking longer than
// usual" over dev-api's own sentence for why (B4's: an agent that did not get its first message). A sentence written for
// a person shows in any state; anything raw (M6) or about an update (CC-5) still does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RAW_WORDS } from '../chat-state.mjs';
import { setupStageView, SETUP_STAGE_USUAL } from '../setup-stage.mjs';
import { read } from './chat-p1-page-rig.mjs';

const T0 = Date.parse('2026-12-19T10:00:00.000Z');
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const MISSED = 'fake-ws did not get its first message, so it is still waiting.';
const at = (extra) => ({
  repo: 'octocat/reading-list', requestedAt: iso(0), state: 'working', step: 'delivered',
  done: { bundle: iso(1), namespace: iso(3), pod: iso(40), prepare: iso(60), conversation: iso(70) }, ...extra,
});
const LATE = T0 + 70_000 + 3 * SETUP_STAGE_USUAL.start * 1000;
const drawn = (view) => [view.line, ...view.rows.map((r) => r.time), view.problem?.sentence || '', view.problem?.quote || ''].join('\n');

test('D20: a working step\'s sentence for a person is said, slow or not, as the stage\'s problem', () => {
  const slow = setupStageView(at({ error: MISSED, attempts: 1, retryAt: LATE + 60_000 }), { now: LATE });

  assert.deepEqual(slow.problem, { sentence: MISSED, quote: '' });
  assert.equal(slow.slow, true, 'and still taking longer than usual');
  assert.equal(slow.retry, true);
  assert.ok(drawn(slow).includes(MISSED));

  const soon = setupStageView(at({ step: 'conversation', done: { ...at({}).done, conversation: undefined }, error: MISSED, attempts: 1 }), { now: T0 + 62_000 });

  assert.deepEqual(soon.problem, { sentence: MISSED, quote: '' }, 'before it is slow too');
  assert.equal(soon.retry, false, 'dev-api tries again itself');
  assert.equal(setupStageView(at({}), { now: LATE }).problem, null, 'no error, no problem');
  assert.equal(setupStageView(at({ error: '' }), { now: LATE }).problem, null);
});

test('D20: anything raw, an update\'s words, or a held step\'s error is not said while it works', () => {
  const raws = [
    'Session not found: 4f0a9c1e-2b3d-4e5f-6a7b-8c9d0e1f2a3b',
    'agents-api answered {"error":"boom"}',
    'Could not read /var/lib/fake/state.json',
    'Claude stream process exited (code=1, signal=null)',
    'connect ECONNREFUSED 10.0.0.1:8080',
    'at start (file.js:10:5)',
  ];

  for (const error of raws) {
    assert.ok(RAW_WORDS.some((re) => re.test(error)), `"${ error }" is M6's raw`);
    const view = setupStageView(at({ error }), { now: LATE });

    assert.equal(view.problem, null, error);
    assert.ok(!drawn(view).includes(error), error);
  }
  assert.equal(setupStageView(at({ error: 'Workbench is updating. It waits for 2 replies to finish first, until 10:20 UTC at the latest.' }), { now: LATE }).problem, null, 'CC-5');
  assert.equal(setupStageView(at({ error: MISSED, held: { busy: 1, until: iso(900) } }), { now: LATE }).problem, null, 'UP-3 says a held step');
  // Failed and waiting are as they were: their own sentence, and dev-api's words as the quote.
  assert.deepEqual(setupStageView(at({ state: 'waiting', error: MISSED }), { now: LATE }).problem, { sentence: 'Setup is waiting on something before it can go on.', quote: MISSED });
  assert.equal(setupStageView(at({ state: 'failed', error: MISSED, finishedAt: iso(90) }), { now: LATE }).problem.quote, MISSED);
});

test('the chat and the stage read one list of raw words', () => {
  assert.match(read('setup-stage.mjs'), /import \{ updateWords, RAW_WORDS \} from '\.\/chat-state\.mjs';/);
  assert.match(read('chat-conversation.ts'), /updateWords, RAW_WORDS,\n\} from '\.\/chat-state\.mjs';/);
  assert.doesNotMatch(read('chat-conversation.ts'), /const RAW_WORDS\b/, 'not a copy of its own');
});
