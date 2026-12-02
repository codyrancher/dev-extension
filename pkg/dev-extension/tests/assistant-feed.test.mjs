// The Assistant's feed as the page draws it (assistant-feed.mjs, spec step 2a): sections, the person's marks, the badge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  feedOf, markKey, actionsOf, agoOf,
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
  assert.equal(feedOf([{ ...review, resolvedAt: '2026-12-02T14:59:00Z' }], {}, NOW).sections[0].id, 'today', 'resolved: no longer Needs you');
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
  assert.deepEqual(actionsOf({ ...run, state: 'running' }).map((a) => a.label), ['Watch', 'Automations']);
  assert.deepEqual(actionsOf(run).map((a) => a.label), ['Read the run', 'Automations']);
  assert.deepEqual(actionsOf({ ...review, resolvedAt: 'x' }), [], 'done elsewhere: nothing to press');
  assert.equal(agoOf('2026-12-02T14:57:00Z', NOW), '3 min ago');
  assert.equal(agoOf('2026-12-02T12:00:00Z', NOW), '3 h ago');
  assert.equal(agoOf('2026-12-01T12:00:00Z', NOW), 'yesterday');
});

import { agentItems } from '../next-up.mjs';

test('an ask of the Assistant\'s is never "The agent reported back" in the Workbench', () => {
  const rows = [
    { id: 'agent_assistant-9', state: 'idle', said: 'Plan: two picks', changedAt: '2026-12-02T14:59:00Z' },
    { id: 'agent-3', state: 'idle', said: 'Done', changedAt: '2026-12-02T14:59:00Z' },
  ];
  const ids = agentItems(rows, {}).map((i) => i.conversation || i.key);

  assert.equal(ids.some((id) => String(id).includes('agent_assistant-9')), false);
  assert.equal(ids.some((id) => String(id).includes('agent-3')), true, 'another drawer conversation still reports back');
});
