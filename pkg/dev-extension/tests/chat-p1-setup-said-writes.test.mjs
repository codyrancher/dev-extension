// P1, surprise 5 of 10011: a first message waiting through agents-api's lacking window put "agents-api: it does not
// serve that path yet (404)" in the setup record's `error`, and the setup stage quoted it. The record now keeps a
// sentence for the person (`said`) apart from what the step threw (`error`, for logs and agents), and the stage draws
// only `said` (chat-p1-setup-said.test.mjs, the page's side). These pin dev-api's side: every write of `said` is a
// sentence, never an "x: y (404)" shape, and each sentence dev-api means for the person gets through as written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  newSetup, setupRequest, addConversation, addPending, setupFailed, setupOnHold, setupAdvance, setupResumed, setupSummary, setupSaid,
  setupGiving, SETUP_SAID, SETUP_SAID_RAW, SETUP_PENDING_MS,
} from '../dev-api/workspace-setup.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEV_API = path.join(PKG, 'dev-api');
const setupSrc = fs.readFileSync(path.join(DEV_API, 'workspace-setup.mjs'), 'utf8');
const server = fs.readFileSync(path.join(DEV_API, 'server.mjs'), 'utf8');
const T0 = Date.parse('2026-12-19T10:00:00.000Z');
const LACKING = 'agents-api: it does not serve that path yet (404)';

const RAW = [
  LACKING,
  'agents-api: it does not serve /conversations/queue yet (404).',
  'Session not found: 4f0a9c1e-2b3d-4e5f-6a7b-8c9d0e1f2a3b.',
  'agents-api answered {"error":"boom"}.',
  'connect ECONNREFUSED 10.0.0.1:8080.',
  'Workbench is updating. It waits for 2 replies to finish first, until 10:20 UTC at the latest.',
  'It answered 503 (503).',
  'The queue at /workspace/sessions/x.json is gone.',
  'See https://example.invalid/x for why.',
  'Started at 2026-12-19T10:00:00Z.',
  'the agent did not answer',
  'It stopped. Try it again.',
  'The answer was {"error":"boom"}.',
  'dev-api could not reach it.',
  '',
];

// The sentences dev-api writes for the person, each as it is made: B4's (server.mjs) and the setup's own.
const SENTENCES = [
  SETUP_SAID.kept,
  SETUP_SAID.overdue('Fix #12345'),
  SETUP_SAID.overdue(''),
  'Review #1 did not get its first message, so it is still waiting.',
  'Review #1 will not stay running, so its first message is still waiting.',
  'Review #1\'s pane will not stay up, so its first message is still waiting.',
  'Review #1 never took its first message, and sending it again failed: the agent didn\'t get the message.',
];

const record = () => newSetup(setupRequest({ name: 'ws-one', repo: 'octocat/reading-list' }), { name: 'ws-one', created: false, now: T0 });

test('setupSaid lets a sentence for a person through as written, and nothing raw', () => {
  for (const said of SENTENCES) {
    assert.equal(setupSaid(said), said, said);
  }
  for (const raw of RAW) {
    assert.equal(setupSaid(raw), '', raw);
  }
  assert.equal(setupSaid(undefined), '');
  assert.equal(setupSaid({ toString: () => SETUP_SAID.kept }), '', 'a string, not anything that prints as one');
  assert.equal(setupSaid(`  ${ SETUP_SAID.kept }\n`), SETUP_SAID.kept, 'trimmed');
  assert.equal(setupSaid(`${ 'a'.repeat(300) }.`), '', 'one sentence, not a page');
  assert.ok(SETUP_SAID_RAW[0].test(LACKING), 'the shape 10011 drew is the first refused');
  // Mutations: drop any one SETUP_SAID_RAW entry (one RAW line gets through); drop the period or sentence check.
});

test('every write of `said` in dev-api is a sentence or nothing: through setupSaid, in workspace-setup.mjs only', () => {
  const rhs = [...setupSrc.matchAll(/\brecord\.said\s*=(?!=)\s*([^;]+);/g)].map((m) => m[1].trim());
  const keys = [...setupSrc.matchAll(/^\s+said:\s+([^\n]+),$/gm)].map((m) => m[1].trim());
  const guarded = (value) => {
    const at = value.lastIndexOf(' ? ');
    const branches = at >= 0 ? value.slice(at + 3).split(' : ') : [value];

    return branches.every((b) => /^(?:''|setupSaid\(.*\))$/.test(b.trim()));
  };

  assert.ok(rhs.length >= 4 && keys.length >= 2, `${ rhs.length } writes, ${ keys.length } keys`);
  for (const value of [...rhs, ...keys]) {
    assert.ok(guarded(value), value);
  }
  // Nothing else writes the record's: not server.mjs, not any other dev-api module.
  for (const file of fs.readdirSync(DEV_API).filter((f) => f.endsWith('.mjs') && f !== 'workspace-setup.mjs')) {
    const src = fs.readFileSync(path.join(DEV_API, file), 'utf8');

    assert.doesNotMatch(src, /\b(?:record|setup|now|before)\.said\s*=(?!=)/, file);
  }
  // A step's sentence is written as one where it is made (saidError), never from what failed.
  const calls = [];

  for (let at = server.indexOf('saidError('); at >= 0; at = server.indexOf('saidError(', at + 1)) {
    if (server.startsWith('function ', at - 'function '.length)) {
      continue;
    }
    let depth = 0;
    let end = at + 'saidError'.length;

    do {
      depth += { '(': 1, ')': -1 }[server[end]] || 0;
      end++;
    } while (depth > 0 && end < server.length);
    const args = server.slice(at + 'saidError('.length, end - 1);
    let first = '';
    let nest = 0;

    for (const ch of args) {
      if (ch === ',' && nest === 0) {
        break;
      }
      nest += { '(': 1, '{': 1, '[': 1, ')': -1, '}': -1, ']': -1 }[ch] || 0;
      first += ch;
    }
    calls.push(first.trim());
  }
  assert.ok(calls.length >= 5, calls.join('\n'));
  for (const said of calls) {
    assert.doesNotMatch(said, /\bmessage\b|\berror\b|\be\??\.|\bString\(/, said);
  }
  // A wait for a Rancher token has no sentence of its own: the page says it from `needs`, in its own words.
  assert.match(server, /\nclass NeedsDashboard extends Error \{\}\n/);
  // Mutations: a write of `record.said = error.message`; saidError given `e.message`.
});

test('surprise 5: agents-api\'s raw words stay in `error`, and `said` is the sentence or nothing', () => {
  const lacking = Object.assign(new Error(LACKING), { status: 503, notYet: 'lacking' });
  const r = record();

  setupFailed(r, lacking, T0);
  assert.deepEqual([setupSummary(r).error, setupSummary(r).said], [LACKING, '']);
  // An error whose own sentence is not one is said as nothing.
  setupFailed(r, Object.assign(new Error('FAKE'), { said: LACKING }), T0);
  assert.equal(setupSummary(r).said, '');
  setupFailed(r, Object.assign(new Error('FAKE raw'), { said: SENTENCES[3] }), T0);
  assert.deepEqual([setupSummary(r).error, setupSummary(r).said], ['FAKE raw', SENTENCES[3]]);
  // A hold says nothing (the page says it from `held`), even with a sentence of its own.
  setupFailed(r, Object.assign(new Error('Workbench is updating.'), { said: 'Workbench is updating.', notYet: 'held', busy: 1, until: 'x' }), T0);
  assert.equal(r.said, '');
  r.said = SENTENCES[3];
  setupOnHold(r, { busy: 1, until: 'x', note: 'FAKE' }, T0);
  assert.equal(r.said, '', 'a hold met meanwhile');
  r.said = SENTENCES[3];
  assert.equal(setupOnHold(r, { busy: 1, until: 'x', note: 'FAKE' }, T0), true, 'the same hold, with something said, is a change');
  assert.equal(r.said, '');
  // An older record with none, or one with something raw read back from the disk: nothing.
  const old = record();

  delete old.said;
  assert.equal(setupSummary(old).said, '');
  old.said = LACKING;
  assert.equal(setupSummary(old).said, '');
  // Mutations: setupFailed keeps the old `said` on a failure without one; a hold keeps it; the summary unguarded.
});

test('`said` is the kept message\'s while it waits, nothing while it is given, and gone once the step goes on or Retry is pressed', () => {
  const r = record();

  addPending(r, { prompt: 'FAKE', newTitle: 'Fix it' }, null, T0);
  assert.equal(r.said, SETUP_SAID.kept);
  const rev = r.rev;
  const left = setupGiving(r, r.pending[0], T0 + 60_000);

  assert.equal(r.rev, rev + 1, 'a change the page is told of');

  assert.deepEqual([left, r.said, r.pending[0].until], [SETUP_PENDING_MS - 60_000, '', new Date(T0 + SETUP_PENDING_MS).toISOString()]);
  assert.equal(setupGiving(r, r.pending[0], T0 + SETUP_PENDING_MS + 1), 0, 'none left: tried once all the same');
  addPending(r, { prompt: 'FAKE 2', newTitle: 'Fix 2' }, null, T0);
  assert.equal(r.said, '', 'one is being given');
  delete r.pending[0].until;
  // A problem said stays said when another message is kept.
  r.said = SENTENCES[3];
  addPending(r, { prompt: 'FAKE 3' }, null, T0);
  assert.equal(r.said, SENTENCES[3]);
  // Retry: the kept one again, and each tried for as long again from now.
  r.state = 'failed';
  setupResumed(r, T0 + 30 * 60_000);
  assert.equal(r.said, SETUP_SAID.kept);
  assert.ok(r.pending.every((p) => p.at === new Date(T0 + 30 * 60_000).toISOString()));
  // Held: nothing, even for another message kept meanwhile, and the kept one again when the hold is over.
  setupOnHold(r, { busy: 1, until: 'x', note: 'FAKE' }, T0);
  assert.equal(r.said, '');
  addPending(r, { prompt: 'FAKE 4' }, null, T0);
  assert.equal(r.said, '', 'held');
  setupOnHold(r, null, T0);
  assert.equal(r.said, SETUP_SAID.kept);
  // Given and gone: nothing to say as the step goes on.
  r.pending = [];
  addConversation(r, { id: 'p-ws-one-1', title: 'Fix it', delivery: 'queued' }, { prompt: 'FAKE' }, T0);
  r.said = SENTENCES[3];
  setupAdvance(r, r.step, T0);
  assert.equal(r.said, '');
  // A failed setup given a conversation goes again, with nothing of its failure said.
  Object.assign(r, { state: 'failed', said: SENTENCES[3] });
  addConversation(r, { id: 'p-ws-one-2', title: 'Fix 2', delivery: 'queued' }, { prompt: 'FAKE' }, T0);
  assert.deepEqual([r.state, r.said], ['working', '']);
  // Mutations: addPending says it under a give or over a problem; setupGiving leaves `said`; setupResumed keeps `at`
  // or the old `said`; setupOnHold(null) leaves nothing said; setupAdvance keeps it.
});
