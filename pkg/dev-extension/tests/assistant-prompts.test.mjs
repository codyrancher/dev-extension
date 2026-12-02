// The Assistant's asks (assistant-prompts.mjs): options that write the sentence, the context the agent gets, and the
// person's asks kept to reuse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  composeAsk, askTitle, askContext, snapshotText, withRecent, withStar, withoutAsk, recentOrder, RECENT_MAX, ANSWER_FORMAT, depthLaunch, defaultIntent,
} from '../assistant-prompts.mjs';

test('the ask opens on an intent with cards to rank: review, then catching up, then developing', () => {
  assert.equal(defaultIntent({ review: 0, attention: 15, develop: 22 }), 'attention');
  assert.equal(defaultIntent({ review: 3, attention: 15, develop: 22 }), 'review');
  assert.equal(defaultIntent({ review: 0, attention: 0, develop: 0 }), 'develop');
  assert.equal(defaultIntent(null), 'review', 'no Workbench on the page: the default');
});

test('an ask is Quick (Sonnet, medium) unless the person asks for Thorough (their own default)', () => {
  assert.deepEqual(depthLaunch('quick'), { model: 'sonnet', effort: 'medium' });
  assert.deepEqual(depthLaunch('thorough'), {});
  assert.deepEqual(depthLaunch(''), { model: 'sonnet', effort: 'medium' });
});

test('the options write an editable sentence: the intent, the time box, and the view when it narrows the work', () => {
  assert.equal(composeAsk({ intent: 'review', scope: 'view', time: '2h', viewName: 'Fleet' }), 'What should I review next? I have about 2 hours. Only my Fleet work.');
  assert.equal(composeAsk({ intent: 'develop', scope: 'all', time: '30m', viewName: 'Fleet' }), 'What should I develop next? I have 30 minutes.');
  assert.equal(composeAsk({ intent: 'attention', scope: 'view', time: 'day' }), 'What needs my attention right now? I have the rest of the day.', 'no view, nothing said about it');
  assert.equal(composeAsk({}), 'What should I review next? I have about 2 hours.', 'the defaults');
  assert.equal(askTitle({ intent: 'develop', time: 'day' }), 'What to develop · Today');
});

test('the agent gets the answer\'s shape and the Workbench as it is, or where to read it', () => {
  const withSnapshot = askContext({ snapshot: '## Your turn (1)\n- rancher/dashboard#1 · A' });

  assert.ok(withSnapshot.startsWith(ANSWER_FORMAT));
  assert.match(withSnapshot, /What Workbench shows the person now/);
  assert.match(withSnapshot, /rancher\/dashboard#1/);
  assert.doesNotMatch(withSnapshot, /my-work\/queue/);
  const without = askContext({});

  assert.match(without, /curl -s "\$API\/my-work\/queue"/);
  assert.match(ANSWER_FORMAT, /30 minutes is 1 pick,\n\s+about 2 hours is 2 or 3/);
  assert.match(ANSWER_FORMAT, /Nothing it does not say/);
  // The picks posted for the Assistant's cards (step 2b), to dev-api from the pod, as the asking conversation.
  assert.match(ANSWER_FORMAT, /\/assistant\/messages\?conversation=\$MC_SESSION/);
  assert.match(ANSWER_FORMAT, /"kind":"suggestion"/);
  assert.match(ANSWER_FORMAT, /\*\*1\. \[owner\/repo#n\]\(https:\/\/github\.com\/owner\/repo\/issues\/n\) · The title\*\*/);
  assert.match(ANSWER_FORMAT, /Do not start, post or change anything/);
});

test('the Workbench as text: tab, view and filter, then each section\'s cards, and a count past the cap', () => {
  const text = snapshotText({
    tab: 'Development', view: 'Fleet', filter: 'label:area/fleet',
    sections: [
      { title: 'Your turn', items: [{ ref: 'rancher/dashboard#15411', title: 'Fleet counts', next: 'See the conflicts', milestone: 'v2.17.0 (due in 9 days)', board: 'In Review', labels: '', why: 'Conflicts with the base branch' }] },
      { title: 'Waiting on others', items: [{ ref: 'rancher/dashboard#19718', title: 'Wizards', next: 'Open it' }, { ref: 'rancher/dashboard#19816', title: 'Secrets' }] },
      { title: 'Empty', items: [] },
    ],
    max: 2,
  });

  assert.match(text, /^Tab: Development · View: Fleet · Filter: label:area\/fleet/);
  assert.match(text, /## Your turn \(1\)\n- rancher\/dashboard#15411 · Fleet counts · next: See the conflicts · milestone v2\.17\.0 \(due in 9 days\) · board: In Review · why: Conflicts with the base branch/);
  assert.match(text, /## Waiting on others \(2\)\n- rancher\/dashboard#19718 · Wizards · next: Open it/);
  assert.doesNotMatch(text, /19816/);
  assert.match(text, /\(1 more cards not listed\.\)/);
  assert.doesNotMatch(text, /## Empty/);
});

test('the person\'s asks: the same words again are a use, a new one goes first, starred ones are always kept', () => {
  let list = withRecent([], { text: 'What should I review next?', intent: 'review' }, '2026-12-02T10:00:00Z');

  list = withRecent(list, { text: 'What needs my attention?', intent: 'attention' }, '2026-12-02T11:00:00Z');
  list = withRecent(list, { text: '  What should I review   next? ', intent: 'review', time: '30m' }, '2026-12-02T12:00:00Z');
  assert.equal(list.length, 2);
  assert.equal(list[0].text, 'What should I review next?');
  assert.equal(list[0].uses, 2);
  assert.equal(list[0].time, '30m', 'its options follow the last use');
  list = withStar(list, 'What needs my attention?', true);
  assert.equal(recentOrder(list)[0].text, 'What needs my attention?', 'starred first');
  for (let i = 0; i < RECENT_MAX + 5; i++) {
    list = withRecent(list, { text: `ask ${ i }` }, `2026-12-03T${ String(i % 24).padStart(2, '0') }:00:00Z`);
  }
  assert.equal(list.filter((a) => !a.starred).length, RECENT_MAX);
  assert.ok(list.some((a) => a.text === 'What needs my attention?'), 'a starred ask is never trimmed');
  assert.equal(withoutAsk(list, 'What needs my attention?').some((a) => a.text === 'What needs my attention?'), false);
  assert.deepEqual(withRecent(list, { text: '   ' }), list, 'nothing to keep');
});
