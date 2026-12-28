// The Assistant's feed as the page draws it (assistant-feed.mjs, spec step 2a): sections, the person's marks, the badge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  feedOf, markKey, actionsOf, agoOf, faceOf, shortRef, rowStateOf, pressedSay, resolvedSay, alongsideSay,
} from '../assistant-feed.mjs';

const NOW = Date.parse('2026-12-02T15:00:00Z');
const review = {
  key: 'rancher/dashboard#16021', fp: 'rr|1', kind: 'review-requested', level: 'needs', title: 'Review requested', url: 'https://github.com/rancher/dashboard/pull/16021', updatedAt: '2026-12-02T14:55:00Z',
};
const asking = {
  key: 'conv:agent-7', fp: 'q1', kind: 'agent-asking', level: 'asking', title: 'Review #16021 is asking you', conversation: 'agent-7', live: true, updatedAt: '2026-12-02T14:58:00Z',
};
const run = {
  key: 'run:fix:r1', fp: 'done', kind: 'automation-run', level: 'fyi', title: 'fix finished', conversation: 'agent_auto-fix-3', state: 'done', updatedAt: '2026-12-02T13:00:00Z',
};
const old = {
  key: 'run:fix:r0', fp: 'done', kind: 'automation-run', level: 'fyi', title: 'fix finished', state: 'done', updatedAt: '2026-11-29T13:00:00Z',
};

test('sections: what needs the person and is open, then today, then earlier; dismissed ones gone', () => {
  const feed = feedOf([asking, review, run, old], {}, NOW);

  assert.deepEqual(feed.sections.map((s) => [s.id, s.items.map((m) => m.key)]), [['now', ['conv:agent-7', 'rancher/dashboard#16021']], ['today', ['run:fix:r1']], ['earlier', ['run:fix:r0']]]);
  const dismissed = feedOf([asking, review, run], { [markKey(review)]: { fp: 'rr|1', dismissed: 1 } }, NOW);

  assert.equal(dismissed.shown.some((m) => m.key === review.key), false);
  assert.equal(feedOf([review], { [markKey(review)]: { fp: 'rr|0', dismissed: 1 } }, NOW).shown.length, 1, 'dismissed at another fingerprint: news again');
  assert.equal(feedOf([asking], { [markKey(asking)]: { fp: 'q1', dismissed: 1 } }, NOW).shown.length, 1, 'an agent asking now cannot be dismissed away');
  assert.equal(feedOf([{ ...review, resolvedAt: '2026-12-02T14:59:00Z' }], {}, NOW).sections[0].id, 'earlier', 'resolved: no longer Needs you, and not news');
});

test('the badge: red with an agent asking, amber with someone waiting, else unseen news; it pulses while anything is unseen', () => {
  assert.deepEqual(feedOf([asking, review, run], {}, NOW).badge, { count: 2, tone: 'error', pulse: true });
  assert.deepEqual(feedOf([review, run], {}, NOW).badge, { count: 1, tone: 'attention', pulse: true });
  const seen = { [markKey(review)]: { fp: 'rr|1', seen: 1 }, [markKey(run)]: { fp: 'done', seen: 1 } };

  assert.deepEqual(feedOf([review, run], seen, NOW).badge, { count: 1, tone: 'attention', pulse: false }, 'seen, still waiting: counted, quiet');
  assert.deepEqual(feedOf([run], {}, NOW).badge, { count: 1, tone: 'neutral', pulse: true }, 'news only');
  assert.deepEqual(feedOf([run], seen, NOW).badge, { count: 0, tone: 'neutral', pulse: false });
});

test('an ask\'s picks have their own section, under Needs you; they count as news, not as waiting', () => {
  const picks = {
    key: 'ask:agent_assistant-9', fp: 'p1', kind: 'suggestion', level: 'idea', title: 'What should I develop next?', conversation: 'agent_assistant-9', picks: [{ ref: 'rancher/dashboard#18309' }], updatedAt: '2026-12-02T14:59:00Z',
  };
  const feed = feedOf([review, picks, run], {}, NOW);

  assert.deepEqual(feed.sections.map((s) => s.id), ['now', 'suggested', 'today']);
  assert.equal(feed.badge.count, 1, 'the review waits; the picks are news');
  assert.deepEqual(actionsOf(picks), [], 'a pick\'s buttons are its own, not the message\'s');
});

test('each message\'s buttons follow what it is about', () => {
  assert.deepEqual(actionsOf(asking).map((a) => a.label), ['Answer']);
  assert.deepEqual(actionsOf(review).map((a) => a.label), ['Open the pull request']);
  assert.deepEqual(actionsOf({ ...run, state: 'running' }).map((a) => a.label), ['Watch'], 'one button: the automation\'s page is its name');
  assert.deepEqual(actionsOf(run).map((a) => a.label), ['Read the run']);
  assert.deepEqual(actionsOf({ ...run, state: 'waiting', level: 'needs' }).map((a) => [a.label, !!a.primary]), [['Answer', true]], 'a run waiting on the person is answered');
  assert.equal(actionsOf({ ...review, subject: { ref: 'rancher/dashboard#16021' } })[0].ref, 'rancher/dashboard#16021', 'the card\'s own button, when the Workbench has it');
  assert.deepEqual(actionsOf({ ...review, resolvedAt: 'x' }), [], 'done elsewhere: nothing to press');
  assert.equal(agoOf('2026-12-02T14:57:00Z', NOW), '3 min ago');
  assert.equal(agoOf('2026-12-02T12:00:00Z', NOW), '3 h ago');
  assert.equal(agoOf('2026-12-01T12:00:00Z', NOW), 'yesterday');
});

test('each message reads by the words the person knows it by; the rest in one line', () => {
  const rr = faceOf({
    kind: 'review-requested', title: 'Review requested · rancher/dashboard#20015', text: 'Fleet: show the deploy errors', why: 'octo-reviewer asked you by name', url: 'u', subject: { ref: 'rancher/dashboard#20015' },
  });

  assert.deepEqual([rr.title, rr.lead, rr.ref, rr.note], ['Fleet: show the deploy errors', 'octo-reviewer asked for your review', 'rancher/dashboard#20015', '']);
  const waiting = faceOf({
    kind: 'automation-run', level: 'needs', state: 'waiting', title: 'fix-when-assigned is waiting on you on rancher/dashboard#19990', text: 'Tooltip hides the cluster name', why: 'Your automation, on issue.assigned', source: { name: 'fix-when-assigned' }, subject: { ref: 'rancher/dashboard#19990' },
  });

  assert.deepEqual([waiting.title, waiting.automation, waiting.lead], ['Tooltip hides the cluster name', 'fix-when-assigned', 'waiting on you'], 'no event name, no slug in the title');
  const done = faceOf({
    kind: 'automation-run', state: 'done', text: 'Show chart defaults', result: 'Opened draft PR #20008', source: { name: 'fix-when-assigned' },
  });

  assert.deepEqual([done.lead, done.note], ['finished', 'Opened draft PR #20008']);
  const asking = faceOf({
    kind: 'agent-asking', title: 'Review dashboard#19994 is asking you', text: 'Keep the old wizard step?', why: 'Options: Keep it · Fold it in',
  });

  assert.deepEqual([asking.title, asking.lead, asking.note], ['Keep the old wizard step?', 'Your agent in “Review dashboard#19994”', 'Its choices: Keep it · Fold it in'], 'not an order to review');
  assert.equal(faceOf({ kind: 'something-new', title: 'As dev-api says', why: 'w' }).title, 'As dev-api says', 'a kind it does not know reads as before');
  assert.equal(shortRef('rancher/dashboard#20015'), 'dashboard#20015');
  assert.deepEqual([rowStateOf({ state: 'done' }), rowStateOf({ state: 'failed' }), rowStateOf({ state: 'running' }), rowStateOf({ resolvedAt: 'x' }), rowStateOf({})], ['ok', 'error', 'running', 'ok', '']);
  assert.deepEqual(feedOf([run, old], {}, NOW).sections.map((x) => [x.id, !!x.compact]), [['today', true], ['earlier', true]], 'Today and Earlier are rows');
  assert.equal(pressedSay('Start fix'), 'Fix started. Follow it on its Workbench card.');
  assert.equal(pressedSay('Start the review'), 'Review started. Follow it on its Workbench card.', 'not "The started."');
  assert.equal(pressedSay('Open the pull request'), 'Pressed “Open the pull request”. Follow it on its Workbench card.');
  assert.deepEqual([alongsideSay({ automation: 'review-requests', state: 'running' }).words, alongsideSay({ automation: 'r', state: 'done' }).action, alongsideSay({ state: 'failed' }).words], ['Your review-requests automation is on it', 'Read the run', 'Your automation failed'], 'a finished run is not "on it"');
  assert.equal(resolvedSay({ resolvedWhy: 'You reviewed it' }), 'done, you reviewed it');
});

test('a run that waits for room says its place, in its row and under the item it is about; only then is it about to start', () => {
  const waits = {
    ...run, state: 'requested', fp: 'requested', conversation: '', line: { place: 2 },
  };
  const { line, ...free } = waits;

  assert.deepEqual([faceOf(waits).lead, faceOf({ ...waits, line: { place: 1 } }).lead, faceOf(free).lead], ['waiting for room, 2nd in line', 'waiting for room, next in line', 'about to start']);
  assert.deepEqual([rowStateOf(waits), rowStateOf(free)], ['idle', 'running'], 'nothing of it runs');
  const about = { subject: { ref: 'rancher/dashboard#16021', type: 'pr' } };
  const [beside] = feedOf([{ ...review, ...about }, { ...waits, ...about }], {}, NOW).sections[0].items[0].alongside;

  assert.deepEqual([alongsideSay(beside).words, alongsideSay(beside).running], ['Your automation is waiting for room, 2nd in line', true]);
});

test('an automation\'s run on what a Needs you item is about is said on that item, not as a row of its own', () => {
  const rr = { ...review, subject: { ref: 'rancher/dashboard#16021', type: 'pr' } };
  const running = {
    ...run, key: 'run:review-requests:r1', fp: 'running', state: 'running', subject: { ref: 'Rancher/Dashboard#16021', type: '' }, source: { name: 'review-requests' }, conversation: 'agent_auto-review-requests-2',
  };
  const feed = feedOf([rr, running, old], {}, NOW);

  assert.deepEqual(feed.sections.map((s) => [s.id, s.items.map((m) => m.key)]), [['now', ['rancher/dashboard#16021']], ['earlier', ['run:fix:r0']]]);
  assert.deepEqual(feed.sections[0].items[0].alongside, [{
    key: 'run:review-requests:r1', automation: 'review-requests', state: 'running', conversation: 'agent_auto-review-requests-2', workspace: '',
  }]);
  assert.equal(feedOf([rr, { ...running, resolvedAt: 'x' }], {}, NOW).sections.length, 2, 'a run that is done keeps its own row');
});

import { agentItems } from '../next-up.mjs';

test('an ask of the Assistant\'s is never "The agent reported back" in the Workbench', () => {
  const rows = [
    { id: 'agent_assistant-9', state: 'idle', said: 'Plan: two picks', changedAt: '2026-12-02T14:59:00Z' },
    { id: 'agent-3', state: 'idle', said: 'Done', changedAt: '2026-12-02T14:59:00Z' },
  ];
  // At a fixed time: a report stops being news STOPPED_FOR_MS after it, so the wall clock made this fail from 12-05.
  const ids = agentItems(rows, { now: Date.parse('2026-12-02T15:00:00Z') }).map((i) => i.conversation || i.key);

  assert.equal(ids.some((id) => String(id).includes('agent_assistant-9')), false);
  assert.equal(ids.some((id) => String(id).includes('agent-3')), true, 'another drawer conversation still reports back');
});
