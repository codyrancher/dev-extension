// What sets an automation off, as a sentence: no event id and no cron field reaches the list where there are words for it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { cronWords, eventHappens, triggerWords } from '../automation-words.mjs';
import { EVENT_NAMES } from '../dev-api/automation-events.mjs';
import { WORKSPACE_COST_EVENT } from '../dev-api/workspace-cost-events.mjs';

test('every event dev-api can send has words of its own', () => {
  for (const name of [...EVENT_NAMES.github, ...EVENT_NAMES.workspace, WORKSPACE_COST_EVENT]) {
    assert.doesNotMatch(eventHappens(name), /\.| happens$|#/, name);
  }
  assert.equal(eventHappens('apps.deployment.updated'), 'an apps.deployment is updated');
  assert.equal(eventHappens('some.new-event'), 'some.new-event happens', 'one it does not know keeps its name');
});

test('triggers as sentences', () => {
  const on = (event) => triggerWords([{ type: 'event', event }])[0];

  assert.equal(on({ source: 'github', names: ['pr.review-requested', 'pr.pushed'], repos: ['octo/app', 'octo/docs'], authors: ['@ann', 'bo'] }), 'When your review is requested or new commits are pushed in octo/app or octo/docs on work by @ann or @bo');
  assert.equal(on({ source: 'github', names: ['pr.*'] }), 'When anything happens on a pull request');
  assert.equal(on({ source: 'github', names: [] }), 'When anything happens on GitHub');
  assert.equal(on({ names: ['*'] }), 'When anything happens');
  assert.equal(on({ names: ['pr.merged', 'pr.closed', 'pr.pushed', 'issue.closed', 'issue.assigned'] }), 'When a pull request is merged, a pull request is closed, new commits are pushed or 2 other things happen');
  assert.deepEqual(triggerWords([{ type: 'api' }, { type: 'resource', resource: { type: 'configmap', event: 'any' } }, { type: 'resource', resource: { type: 'pod', event: 'created' } }]), ['When its address is called', 'When a configmap is changed', 'When a pod is created']);
  assert.deepEqual(triggerWords([{ type: 'manual' }]), ['By hand only']);
  assert.deepEqual(triggerWords(undefined), ['By hand only']);
  assert.deepEqual(triggerWords([{ type: 'cron', cron: '0 9 * * 1-5' }], 'Europe/Paris'), ['Weekdays at 09:00 (Europe/Paris)']);
});

test('a schedule in words where they are plain, else as it was written', () => {
  for (const [cron, words] of [
    ['0 * * * *', 'Every hour'], ['5 * * * *', 'Every hour at :05'], ['* * * * *', 'Every minute'], ['*/15 * * * *', 'Every 15 minutes'],
    ['30 7 * * *', 'Every day at 07:30'], ['0 9 * * 1', 'Every Monday at 09:00'], ['0 9 * * 7', 'Every Sunday at 09:00'],
    ['0 9 1 * *', 'On the schedule 0 9 1 * *'], ['0 9-17 * * *', 'On the schedule 0 9-17 * * *'], ['0 9 * * 1,3', 'On the schedule 0 9 * * 1,3'], ['', 'On the schedule '],
  ]) {
    assert.equal(cronWords(cron), words, cron);
  }
});
