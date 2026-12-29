// Next up's left edge (next-up-tone.mjs): the sidebar's "is this waiting on me?" tone, on every card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextUpTone, TONE_REASONS, EDGE_TONES } from '../next-up-tone.mjs';

const tone = (item, opts) => nextUpTone(item, opts).tone;

test('every tone has its sentence', () => {
  assert.deepEqual(Object.keys(TONE_REASONS).sort(), [...EDGE_TONES].sort());
});

test('an agent asking or working is the louder fact, on any card about its workspace', () => {
  const asking = { tone: 'asking', reason: 'An agent asked something and stopped until it hears back' };

  assert.equal(tone({ origin: 'pr', task: 'pr-red', workspace: 'ws' }, { workspace: asking }), 'asking');
  assert.equal(tone({ origin: 'workspace', task: 'review-findings' }, { workspace: { tone: 'working', reason: 'An agent is working' } }), 'working');
  assert.equal(nextUpTone({ origin: 'pr', task: 'merge' }, { started: true }).reason, 'An agent is working', 'a press just started it');
});

test('a task says it where it is plain: agents, broken things, ready things, the pool', () => {
  assert.deepEqual(['agent-plan', 'agent-permission', 'agent-question'].map((task) => tone({ task })), ['asking', 'asking', 'asking']);
  assert.deepEqual(['agent-stuck', 'pr-red', 'conflicts', 'jira-urgent'].map((task) => tone({ task })), ['error', 'error', 'error', 'error']);
  assert.deepEqual(['merge', 'draft-green', 'review-post'].map((task) => tone({ task })), ['done', 'done', 'done']);
  assert.equal(tone({ task: 'reviewing-open' }), 'waiting');
  assert.equal(tone({ task: 'pick-up' }), 'muted');
  assert.equal(nextUpTone({ task: 'pr-red' }).reason, 'Checks are failing');
});

test('a workspace\'s own card takes its tone, its green said as done; a PR card does not take a quiet workspace\'s', () => {
  assert.equal(tone({ origin: 'workspace', task: 'review-response' }, { workspace: { tone: 'waiting', reason: 'Waiting on somebody else' } }), 'waiting');
  assert.equal(tone({ origin: 'workspace', task: 'no-pr' }, { workspace: { tone: 'green' } }), 'done');
  assert.equal(nextUpTone({ origin: 'workspace', task: 'no-pr' }, { workspace: { tone: 'green' } }).reason, TONE_REASONS.done);
  assert.equal(tone({ origin: 'pr', task: 'changes-requested', workspace: 'ws' }, { workspace: { tone: 'waiting' } }), 'attention');
});

test('a review: waiting once the person reviewed and nobody asked again, else theirs to do', () => {
  const badges = (...labels) => ({ badges: labels.map((label) => ({ label })) });

  assert.deepEqual(nextUpTone({ origin: 'pr', task: 'review-response' }, { review: badges('You reviewed') }), {
    tone: 'waiting', reason: 'You reviewed it; it waits until you are asked to look again',
  });
  assert.equal(nextUpTone({ origin: 'pr', task: 'review-asked' }, { review: badges('Your review needed') }).reason, 'Your review is needed');
  assert.equal(nextUpTone({ origin: 'pr', task: 'review-look-again' }, { review: badges('Re-review requested') }).reason, 'You are asked to look again');
  assert.equal(tone({ origin: 'pr', task: 'review-asked' }), 'attention');
});

test('Dependabot by its review\'s verdict; issues and everything else on the person', () => {
  assert.equal(tone({ task: 'dependabot', data: { kind: 'cleared' } }), 'done');
  assert.equal(tone({ task: 'dependabot', data: { kind: 'cleared', waits: 'checks are running' } }), 'waiting', 'not ready to wrap up yet');
  assert.equal(tone({ task: 'dependabot', data: { kind: 'red' } }), 'error');
  assert.equal(tone({ task: 'dependabot', data: { kind: 'green' } }), 'attention');
  assert.equal(tone({ origin: 'issue', task: 'issue-not-started' }), 'attention');
  assert.equal(tone({ origin: 'pr', task: 'changes-requested' }), 'attention');
  assert.equal(tone(null), 'attention');
});
