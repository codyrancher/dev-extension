// The Assistant's messages (dev-api/assistant-messages.mjs, spec step 2a): what dev-api's own code says to the person,
// for nothing - a review asked of them, an automation's run, an agent stopped on a question - one message per key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assistantDoc, upsertMessage, resolveMessages, trimMessages, reviewRequestMessage, reviewRequestDone, runMessage,
  askingMessages, assistantAnswer, messageId, ASSISTANT_KEEP,
} from '../dev-api/assistant-messages.mjs';

const NOW = Date.parse('2026-12-02T15:00:00Z');
const event = {
  id: 'e1', name: 'pr.review-requested', subject: 'rancher/dashboard#16021', title: 'Fleet: tidy the wizard', url: 'https://github.com/rancher/dashboard/pull/16021', actor: 'octo-reviewer', key: 'rancher/dashboard#16021|pr.review-requested|rr|2026-12-02T14:00:00Z', at: '2026-12-02T14:55:00Z',
};

test('a review asked by name is a Needs you message about the pull request; asked again after a push, news again', () => {
  const m = reviewRequestMessage(event);

  assert.equal(m.key, 'rancher/dashboard#16021');
  assert.equal(m.level, 'needs');
  assert.equal(m.title, 'Review requested · rancher/dashboard#16021');
  assert.equal(m.why, 'octo-reviewer asked you by name');
  let { doc, changed } = upsertMessage(assistantDoc(null), m, NOW);

  assert.equal(changed, true);
  assert.equal(doc.messages[0].id, messageId('rancher/dashboard#16021'));
  ({ doc, changed } = upsertMessage(doc, m, NOW + 1000));
  assert.equal(changed, false, 'the same request again: nothing moved');
  ({ doc } = resolveMessages(doc, (x) => x.key === m.key, 'You reviewed it', NOW + 2000));
  assert.ok(doc.messages[0].resolvedAt);
  ({ doc, changed } = upsertMessage(doc, reviewRequestMessage({ ...event, key: `${ event.key }-again` }), NOW + 3000));
  assert.equal(changed, true);
  assert.equal(doc.messages[0].resolvedAt, undefined, 'asked again: news again');
  assert.equal(doc.messages.length, 1, 'one message per key');
});

test('the request is done by the person\'s own review, or by the pull request ending', () => {
  assert.equal(reviewRequestDone({ name: 'pr.reviewed', payload: { self: true } }), true);
  assert.equal(reviewRequestDone({ name: 'pr.reviewed', payload: { self: false } }), false, 'someone else\'s review');
  assert.equal(reviewRequestDone({ name: 'pr.merged' }), true);
  assert.equal(reviewRequestDone({ name: 'pr.closed' }), true);
  assert.equal(reviewRequestDone({ name: 'pr.pushed' }), false);
});

test('an automation\'s run: news as it starts and ends, Needs you when it waits or fails, one message updated in place', () => {
  const run = {
    id: 'r1', automation: 'fix-when-assigned', trigger: 'event', state: 'running', conversation: 'agent_auto-fix-when-assigned-3', event: { name: 'issue.assigned', subject: 'rancher/dashboard#19990', title: 'Tooltip hides', url: 'u' },
  };

  assert.equal(runMessage(run).title, 'fix-when-assigned started on rancher/dashboard#19990');
  assert.equal(runMessage(run).level, 'fyi');
  assert.equal(runMessage(run).why, 'Your automation, on issue.assigned');
  assert.equal(runMessage({ ...run, state: 'waiting' }).level, 'needs');
  assert.equal(runMessage({ ...run, state: 'failed', note: 'never started' }).level, 'needs');
  assert.equal(runMessage({ ...run, state: 'done', result: 'Draft PR #20010' }).result, 'Draft PR #20010');
  assert.equal(runMessage({ ...run, state: 'running', result: 'stale' }).result, '', 'no result until it ends');
  let { doc } = upsertMessage(assistantDoc(null), runMessage(run), NOW);

  ({ doc } = upsertMessage(doc, runMessage({ ...run, state: 'done', result: 'Draft PR #20010' }), NOW + 60_000));
  assert.equal(doc.messages.length, 1);
  assert.equal(doc.messages[0].title, 'fix-when-assigned finished on rancher/dashboard#19990');
  assert.equal(runMessage({ ...run, trigger: 'cron', event: null }).title, 'fix-when-assigned started');
});

test('an agent stopped on a question is Asking, read live; a run whose conversation asks is one message, raised', () => {
  const rows = [
    {
      id: 'agent-7', title: 'Review #16021', state: 'input', question: { tool: 'AskUserQuestion', header: 'Keep the old tooltip?', options: ['Yes', 'No'] }, changedAt: '2026-12-02T14:58:00Z',
    },
    { id: 'agent-8', title: 'Idle one', state: 'idle', question: null },
    {
      id: 'agent_auto-fix-3', title: 'fix · #19990', state: 'input', question: { header: 'Approve the plan?' }, changedAt: '2026-12-02T14:59:00Z',
    },
  ];
  const asking = askingMessages(rows);

  assert.equal(asking.length, 2);
  assert.equal(asking[0].title, 'Review #16021 is asking you');
  assert.equal(asking[0].why, 'Options: Yes · No');
  let { doc } = upsertMessage(assistantDoc(null), runMessage({
    id: 'r9', automation: 'fix-when-assigned', trigger: 'event', state: 'running', conversation: 'agent_auto-fix-3', event: { name: 'issue.assigned', subject: 'rancher/dashboard#19990' },
  }), NOW - 60_000);

  ({ doc } = upsertMessage(doc, reviewRequestMessage(event), NOW));
  const answer = assistantAnswer(doc, rows, NOW);

  // The most pressing first, then the newest: the run's question (14:59) before the review's (14:58).
  assert.deepEqual(answer.messages.map((m) => [m.kind, m.level]), [['automation-run', 'asking'], ['agent-asking', 'asking'], ['review-requested', 'needs']]);
  assert.equal(answer.messages[0].why, 'Approve the plan?', 'the run says what it asks');
  assert.equal(answer.messages.filter((m) => m.conversation === 'agent_auto-fix-3').length, 1, 'not twice');
});

test('kept for their time, the newest few hundred; a resolved one two days', () => {
  let doc = assistantDoc(null);

  for (let i = 0; i < ASSISTANT_KEEP + 10; i++) {
    ({ doc } = upsertMessage(doc, { key: `k${ i }`, fp: '1', level: 'fyi', title: `t${ i }` }, NOW + i));
  }
  assert.equal(trimMessages(doc, NOW + 1000).messages.length, ASSISTANT_KEEP);
  assert.equal(trimMessages(doc, NOW + 15 * 86_400_000).messages.length, 0, 'past fourteen days');
  let one = upsertMessage(assistantDoc(null), { key: 'x', fp: '1', level: 'idea', title: 'an idea' }, NOW).doc;

  assert.equal(trimMessages(one, NOW + 3 * 86_400_000).messages.length, 0, 'an idea lives two days');
  one = upsertMessage(assistantDoc(null), { key: 'y', fp: '1', level: 'needs', title: 'n' }, NOW).doc;
  one = resolveMessages(one, () => true, 'done', NOW).doc;
  assert.equal(trimMessages(one, NOW + 3 * 86_400_000).messages.length, 0, 'resolved, two days');
  assert.deepEqual(assistantDoc({ nope: 1 }), { messages: [] });
});

import { suggestionMessage, assistantCapVerdict, ASSISTANT_CAP } from '../dev-api/assistant-messages.mjs';

test('an ask\'s picks, as its agent posts them: checked, words only, one message per ask, never louder than an idea', () => {
  const body = {
    ask: 'What should I develop next? I have about 2 hours.', plan: 'Two picks, about 2 hours.',
    picks: [
      { ref: 'rancher/dashboard#18309', title: 'Empty OCI version fails late', why: 'kind/bug, target, v2.17.0', effort: '~1 hour', next: 'Start fix', button: 'Merge' },
      { ref: 'not a ref', title: 'dropped' },
      { ref: 'rancher/dashboard#19971', title: 'App Bundle deletion flow', why: 'target, no prototype needed', effort: '~1 hour', next: 'Start fix' },
    ],
    followups: ['Which is smallest?', 'Show the conflicts on #18229', 'A third', 'A fourth is dropped'],
    level: 'asking',
  };
  const { message } = suggestionMessage(body, 'agent_assistant-9');

  assert.equal(message.key, 'ask:agent_assistant-9');
  assert.equal(message.level, 'idea', 'the agent cannot raise its own answer');
  assert.deepEqual(message.picks.map((p) => p.ref), ['rancher/dashboard#18309', 'rancher/dashboard#19971']);
  assert.equal(message.picks[0].url, 'https://github.com/rancher/dashboard/issues/18309');
  assert.equal('button' in message.picks[0], false, 'nothing but words');
  assert.equal(message.followups.length, 3);
  assert.equal(message.why, '2 picks from your ask');
  assert.match(suggestionMessage({ picks: body.picks }).error, /conversation/);
  assert.match(suggestionMessage({ picks: [{ ref: 'nope' }] }, 'c').error, /picks/);
  assert.equal(suggestionMessage({ ...body, picks: Array.from({ length: 9 }, (_, i) => ({ ref: `o/r#${ i + 1 }` })) }, 'c').message.picks.length, 5);
});

test('the daily limit on asks: twenty runs, five dollars, an unknown cost counted at fifty cents', () => {
  assert.deepEqual(assistantCapVerdict([]), { ok: true, why: '', runs: 0, spent: 0 });
  assert.equal(assistantCapVerdict(Array.from({ length: ASSISTANT_CAP.runs }, () => ({ cost: 0.01 }))).ok, false);
  const pricey = assistantCapVerdict([{ cost: 2.5 }, { cost: 2.6 }]);

  assert.equal(pricey.ok, false);
  assert.match(pricey.why, /\$5\.10, at the \$5 limit/);
  assert.equal(assistantCapVerdict(Array.from({ length: 9 }, () => ({ cost: null }))).spent, 4.5, 'nine unknown: $4.50');
  assert.equal(assistantCapVerdict(Array.from({ length: 10 }, () => ({ cost: null }))).ok, false, 'ten unknown: at the limit');
});
