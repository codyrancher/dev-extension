// Multi-user phase 2, P2.9's Assistant module (designs/multi-user/phase2-plan.md): each message names whose feed it is
// in (`owner`). server.mjs's half, a feed, an asks ledger and a cap per person, is multiuser-p2-assistant.test.mjs's.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  assistantAnswer, assistantDoc, resolveMessages, reviewRequestMessage, runMessage, upsertMessage,
} from '../dev-api/assistant-messages.mjs';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const A = 'local---u-early';
const C = 'local---u-later';

const asked = (subject, actor) => reviewRequestMessage({
  name: 'pr.review-requested', subject, actor, key: `rr-${ subject }`, title: 'Fix the thing', url: `https://github.com/${ subject.replace('#', '/pull/') }`,
});

test('a message keeps the owner it was put in with, and the feed answers it', () => {
  const { doc, changed } = upsertMessage(assistantDoc(null), { ...asked('o/r#5', 'someone'), owner: A }, NOW);

  assert.equal(changed, true);
  assert.equal(doc.messages[0].owner, A);
  assert.equal(assistantAnswer(doc, [], NOW).messages[0].owner, A);
  assert.equal(upsertMessage(doc, { ...asked('o/r#5', 'someone'), owner: A }, NOW + 1).changed, false, 'the same message again is not news');
});

test('a message from before P2.9, with no owner, is named once the feed is its person\'s', () => {
  const legacy = upsertMessage(assistantDoc(null), runMessage({ automation: 'nightly', id: 'r1', state: 'running', trigger: 'cron' }), NOW).doc;

  assert.equal(legacy.messages[0].owner, undefined);
  const named = upsertMessage(legacy, { ...runMessage({ automation: 'nightly', id: 'r1', state: 'running', trigger: 'cron' }), owner: A }, NOW + 1);

  assert.equal(named.changed, true, 'a new owner is a change, so it is written');
  assert.equal(named.doc.messages[0].owner, A);
  assert.equal(named.doc.messages.length, 1, 'the same message, not a second one');
});

test('two people\'s feeds are two documents: a request resolved in A\'s is still asked in C\'s', () => {
  let a = upsertMessage(assistantDoc(null), { ...asked('o/r#5', 'someone'), owner: A }, NOW).doc;
  const c = upsertMessage(assistantDoc(null), { ...asked('o/r#5', 'someone'), owner: C }, NOW).doc;

  a = resolveMessages(a, (m) => m.key === 'o/r#5', 'You reviewed it', NOW + 1).doc;
  assert.ok(a.messages[0].resolvedAt);
  assert.equal(c.messages[0].resolvedAt, undefined);
  assert.deepEqual(assistantAnswer(c, [], NOW).messages.map((m) => [m.owner, m.title]), [[C, 'Review requested · o/r#5']]);
});
