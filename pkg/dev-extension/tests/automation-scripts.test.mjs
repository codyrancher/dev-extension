// The review scripts the Automations page offers, run with sh against a dev-api that only records.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import {
  REVIEW_PR_SCRIPT, REVIEW_PR_CONDITION, REVIEW_NEW_COMMITS_SCRIPT, REVIEW_NEW_COMMITS_CONDITION, ADDRESS_FEEDBACK_SCRIPT, ADDRESS_FEEDBACK_CONDITION, FIX_ASSIGNED_SCRIPT, FIX_ASSIGNED_CONDITION,
  withoutReviewAction,
} from '../automation-scripts.mjs';
import { actionOf } from '../dev-api/automation-rules.mjs';

const hasShell = spawnSync('sh', ['-c', 'command -v curl']).status === 0;

/** Runs `script` on `payload` against a server answering `answer`; what it printed, exited with, and was asked. */
async function run(script, payload, answer = { status: 200, body: { note: 'Started Review #7 in lte-pr-7.' } }, extraEnv = {}) {
  const asked = [];
  const server = http.createServer((req, res) => {
    let body = '';

    req.on('data', (d) => { body += d; }).on('end', () => {
      asked.push({ method: req.method, url: req.url, type: req.headers['content-type'] || '', body });
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer.body));
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-script-'));
  const file = path.join(dir, 'event.json');

  fs.writeFileSync(file, JSON.stringify({ source: payload ? 'github' : 'manual', payload: payload || {} }));
  fs.writeFileSync(path.join(dir, 'script'), script);
  const out = await new Promise((resolve) => {
    const child = spawn('sh', [path.join(dir, 'script')], {
      env: {
        ...process.env, EVENT_WORKSPACE: '', ...extraEnv, EVENT_FILE: file, DEV_API: `http://127.0.0.1:${ server.address().port }`,
      },
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });

  server.close();
  fs.rmSync(dir, { recursive: true, force: true });

  return { ...out, asked };
}

test('a definition saved with the old review action reads as the script that does it now', () => {
  const old = {
    name: 'review-when-ready', action: 'review', prompt: '', script: '', timeoutSec: 600, triggers: [{ type: 'manual' }],
  };
  const now = withoutReviewAction(old);

  assert.equal(now.action, 'script');
  assert.equal(now.script, REVIEW_PR_SCRIPT);
  assert.equal(now.timeoutSec, 1800);
  assert.deepEqual(now.triggers, old.triggers);
  assert.equal(actionOf(now), 'script');
  const agent = { name: 'a', action: 'agent', prompt: 'hi' };

  assert.equal(withoutReviewAction(agent), agent, 'anything else is left as it is');
  assert.equal(withoutReviewAction(null), null);
});

test('the review condition: asked by name, not mine, not a draft, not reviewed by me yet', () => {
  assert.deepEqual(REVIEW_PR_CONDITION.split('\n'), ['!p.draft', '!p.roles.author', 'p.roles.requested', '!p.roles.reviewer']);
});

/** The one request a script makes: POST /workspaces, waiting for the setup to settle. */
const sent = (r) => {
  assert.equal(r.asked.length, 1);
  assert.equal(r.asked[0].method, 'POST');
  assert.equal(r.asked[0].url, '/workspaces?wait=480');
  assert.equal(r.asked[0].type, 'application/json');

  return JSON.parse(r.asked[0].body);
};

test('review script: one request to the workspace API, the review as its first message, and its one sentence', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(REVIEW_PR_SCRIPT, {
    kind: 'pr', repo: 'rancher/dashboard', number: 7, title: 'Fix "quotes" & things',
  });

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(sent(r), {
    name:    'pr-7',
    repo:    'rancher/dashboard',
    title:   'Fix "quotes" & things',
    context: { pr: 7 },
    message: {
      title: 'Review #7', template: 'review', pr: 7, from: 'pr-7-review', open: 'leave',
    },
  }, 'no team set is everyone');
  assert.equal(r.stdout.trim().split('\n').pop(), 'Started Review #7 in lte-pr-7.', 'the last line is what the run shows');
});

test('review script: by hand there is no pull request, so it says how to try it and asks nothing', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(REVIEW_PR_SCRIPT, null);

  assert.equal(r.code, 2);
  assert.equal(r.asked.length, 0);
  assert.match(r.stderr, /Run an automation on this/);
});

test('review script: dev-api refusing is a failed run with its answer', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(REVIEW_PR_SCRIPT, { kind: 'pr', repo: 'rancher/dashboard', number: 7 }, { status: 500, body: { error: 'no pod' } });

  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /no pod/);
});

test('a conversation waiting on my answer is said, and is not a failed run; any other refusal is', { skip: !hasShell && 'no sh/curl' }, async() => {
  const event = {
    kind: 'pr', repo: 'rancher/dashboard', number: 12, review: { state: 'changes_requested', author: 'someone' },
  };
  const waiting = await run(ADDRESS_FEEDBACK_SCRIPT, event, { status: 409, body: { error: 'Fix #11 is waiting on your answer, so nothing was typed into it.' } }, { EVENT_WORKSPACE: 'issue-11' });

  assert.equal(waiting.code, 0, waiting.stderr);
  assert.match(waiting.stdout.trim().split('\n').pop(), /waiting on your answer/);
  const deleting = await run(ADDRESS_FEEDBACK_SCRIPT, event, { status: 409, body: { error: 'issue-11 is being deleted.' } }, { EVENT_WORKSPACE: 'issue-11' });

  assert.notEqual(deleting.code, 0);
  assert.match(deleting.stderr, /being deleted/);
});

test('new-commits script: posts the head and prints the note', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(REVIEW_NEW_COMMITS_SCRIPT, {
    kind: 'pr', repo: 'rancher/dashboard', number: 9, head: 'abc123', commitsSince: 2,
  }, { status: 200, body: { note: 'Resumed Review #9 in lte-pr-9.' } });

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(sent(r).message, {
    newTitle: 'Review #9', template: 'review-again', pr: 9, from: 'pr-9-again', find: 'any', open: 'send', once: 'review-again:rancher/dashboard#9@abc123',
  }, 'the workspace\'s own work on the PR, typed in or resumed - where the button sends it');
  assert.equal(r.stdout.trim().split('\n').pop(), 'Resumed Review #9 in lte-pr-9.');
  const headless = await run(REVIEW_NEW_COMMITS_SCRIPT, { kind: 'pr', repo: 'rancher/dashboard', number: 9 });

  assert.equal('once' in sent(headless).message, false, 'no head, no key: it would hold back every later pass');
});

test('address-feedback script: into the event\'s workspace, for that PR, and prints the note', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(ADDRESS_FEEDBACK_SCRIPT, {
    kind: 'pr', repo: 'rancher/dashboard', number: 12, review: { state: 'changes_requested', author: 'someone' },
  }, { status: 200, body: { note: 'Sent to Fix #11 in issue-11.' } }, { EVENT_WORKSPACE: 'issue-11' });

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(sent(r), {
    name:    'issue-11',
    repo:    'rancher/dashboard',
    create:  false,
    message: {
      template: 'address-feedback', pr: 12, find: 'any', newTitle: 'Feedback on #12', from: 'pr-12-feedback',
    },
  });
  assert.match(r.stdout, /someone's review of rancher\/dashboard#12 in issue-11/);
  assert.equal(r.stdout.trim().split('\n').pop(), 'Sent to Fix #11 in issue-11.');
});

test('address-feedback script: no workspace is nothing to do, and says so', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(ADDRESS_FEEDBACK_SCRIPT, { kind: 'pr', repo: 'rancher/dashboard', number: 12 });

  assert.equal(r.code, 2);
  assert.equal(r.asked.length, 0);
});

test('address-feedback condition: my PR, changes asked for, a workspace that holds it', () => {
  assert.deepEqual(ADDRESS_FEEDBACK_CONDITION.split('\n'), ['p.roles.author', "p.review.state === 'changes_requested'", 'workspace']);
});

test('new-commits condition: asked again by name, or any review of mine but an approval that stands', async() => {
  const vm = await import('node:vm');
  const { conditionScope } = await import('../dev-api/automation-rules.mjs');
  const holds = (payload) => REVIEW_NEW_COMMITS_CONDITION.split('\n').every((line) => vm.runInContext(`(${ line }\n)`, vm.createContext(conditionScope({ payload }, 'me'))));
  const base = {
    draft: false, roles: { author: false, requested: false }, newCommits: true, myReview: { state: 'APPROVED' },
  };

  assert.equal(holds(base), false, 'new commits alone: nobody asked, and my approval stands');
  assert.equal(holds({ ...base, roles: { author: false, requested: true } }), true, 'asked again by name');
  assert.equal(holds({ ...base, myReview: { state: 'DISMISSED' } }), true, 'the push dismissed my review (rancher/dashboard#19811)');
  assert.equal(holds({ ...base, myReview: { state: 'DISMISSED' }, newCommits: false }), false, 'nothing new to review');
  assert.equal(holds({ ...base, myReview: null }), false, 'never reviewed it');
  assert.equal(holds({ ...base, myReview: { state: 'CHANGES_REQUESTED' } }), true, 'commits after the changes I asked for, nobody asking again (rancher/dashboard#20151)');
  assert.equal(holds({ ...base, myReview: { state: 'COMMENTED' } }), true, 'commits after my comments');
  assert.equal(holds({ ...base, myReview: { state: 'CHANGES_REQUESTED' }, newCommits: false }), false, 'a reply with no commits is not this');
  assert.equal(holds({ ...base, roles: { author: true, requested: false }, myReview: { state: 'CHANGES_REQUESTED' } }), false, 'never my own');
});

const TEAM = 'reviewer-one reviewer-two reviewer-three reviewer-four';

test('review script: a teammate\'s PR is reviewed, anyone else\'s only gets its workspace', { skip: !hasShell && 'no sh/curl' }, async() => {
  const pr = (author) => ({
    kind: 'pr', repo: 'rancher/dashboard', number: 7, title: 'T', author,
  });
  const mate = await run(REVIEW_PR_SCRIPT, pr('Reviewer-Three'), undefined, { TEAM });

  assert.equal(mate.code, 0, mate.stderr);
  assert.equal(sent(mate).message.template, 'review', 'case does not matter: GitHub logins are not case-sensitive');
  const other = await run(REVIEW_PR_SCRIPT, pr('someone-else'), { status: 200, body: { note: 'Made lte-pr-7 for rancher/dashboard#7; no review was started in it.' } }, { TEAM });

  assert.equal(other.code, 0, other.stderr);
  assert.deepEqual(sent(other).message, { title: 'Conversation', prompt: '', find: 'any' }, 'the workspace, and a conversation nothing is said to');
  assert.match(other.stdout, /@someone-else is not on my team/);
  const prefix = await run(REVIEW_PR_SCRIPT, pr('nwma'), undefined, { TEAM });

  assert.equal(sent(prefix).message.prompt, '', 'a login that is only part of a teammate\'s is not on the team');
});

test('new-commits script: a PR I reviewed before is reviewed again whoever wrote it', { skip: !hasShell && 'no sh/curl' }, async() => {
  const payload = (author) => ({
    kind: 'pr', repo: 'rancher/dashboard', number: 9, head: 'abc', commitsSince: 1, author,
  });

  // The first review is the team's call (REVIEW_PR_SCRIPT); a second pass only follows one I made.
  assert.equal(sent(await run(REVIEW_NEW_COMMITS_SCRIPT, payload('reviewer-two'), undefined, { TEAM })).message.template, 'review-again');
  assert.equal(sent(await run(REVIEW_NEW_COMMITS_SCRIPT, payload('rushk014'), undefined, { TEAM })).message.template, 'review-again');
});

test('address-feedback script: a reviewer off the team is left for me, and nothing is asked', { skip: !hasShell && 'no sh/curl' }, async() => {
  const review = (author) => ({
    kind: 'pr', repo: 'rancher/dashboard', number: 12, review: { state: 'changes_requested', author },
  });
  const other = await run(ADDRESS_FEEDBACK_SCRIPT, review('copilot-pull-request-reviewer'), undefined, { TEAM, EVENT_WORKSPACE: 'issue-11' });

  assert.equal(other.code, 0, other.stderr);
  assert.equal(other.asked.length, 0);
  assert.match(other.stdout, /not on my team.*nothing was sent to the agent/);
  const mate = await run(ADDRESS_FEEDBACK_SCRIPT, review('reviewer-four'), { status: 200, body: { note: 'Sent to Fix #11 in issue-11.' } }, { TEAM, EVENT_WORKSPACE: 'issue-11' });

  assert.equal(mate.asked.length, 1);
  assert.equal(mate.stdout.trim().split('\n').pop(), 'Sent to Fix #11 in issue-11.');
});

/** An issue assigned to me, as the events poll records it (issue.assigned on rancher/dashboard#4152). */
const assignedIssue = (over = {}) => ({
  kind:      'issue',
  repo:      'rancher/dashboard',
  number:    4152,
  title:     'Cannot redirect back to "previous" page & after login',
  url:       'https://github.com/rancher/dashboard/issues/4152',
  state:     'open',
  draft:     false,
  author:    'link-duan',
  labels:    ['area/auth', 'kind/bug'],
  assignees: ['octocat', 'izaac'],
  roles:     {
    assignee: true, requested: false, reviewer: false, author: false, workspace: false
  },
  self: false,
  ...over,
});

test('fix script: one request to the workspace API, the fix as the issue workspace\'s first message, and its one sentence', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(FIX_ASSIGNED_SCRIPT, assignedIssue(), { status: 200, body: { note: 'Fix #4152 in lte-issue-4152 took its first message.' } });

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(sent(r), {
    name:    'issue-4152',
    repo:    'rancher/dashboard',
    title:   'Cannot redirect back to "previous" page & after login',
    context: { issue: 4152 },
    message: {
      title: 'Fix #4152', template: 'fix', issue: 4152, from: 'issue-4152-fix', open: 'leave',
    },
  });
  assert.match(r.stdout, /Fixing rancher\/dashboard#4152/);
  assert.equal(r.stdout.trim().split('\n').pop(), 'Fix #4152 in lte-issue-4152 took its first message.', 'the last line is what the run shows');
});

test('fix script: the team does not come into it - an issue is mine because it was assigned to me', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(FIX_ASSIGNED_SCRIPT, assignedIssue({ author: 'someone-off-the-team' }), undefined, { TEAM });

  assert.equal(r.code, 0, r.stderr);
  assert.equal(sent(r).message.template, 'fix');
});

test('fix script: a pull request assigned to me starts no fix, and asks nothing', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(FIX_ASSIGNED_SCRIPT, assignedIssue({ kind: 'pr', number: 19836, branch: 'fix-4152' }));

  assert.equal(r.code, 2);
  assert.equal(r.asked.length, 0);
  assert.match(r.stderr, /rancher\/dashboard#19836 is a pull request/);
});

test('fix script: by hand there is no issue, so it says how to try it and asks nothing', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(FIX_ASSIGNED_SCRIPT, null);

  assert.equal(r.code, 2);
  assert.equal(r.asked.length, 0);
  assert.match(r.stderr, /No issue to fix.*Run an automation on this/);
});

test('fix script: dev-api refusing is a failed run with its answer', { skip: !hasShell && 'no sh/curl' }, async() => {
  const r = await run(FIX_ASSIGNED_SCRIPT, assignedIssue(), { status: 400, body: { error: 'A "fix" message is about an issue.' } });

  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /about an issue/);
});

test('fix condition: an open issue assigned to me that has no workspace yet', async() => {
  const vm = await import('node:vm');
  const { conditionScope } = await import('../dev-api/automation-rules.mjs');
  const holds = (payload, workspace = '') => FIX_ASSIGNED_CONDITION.split('\n').every((line) => vm.runInContext(`(${ line }\n)`, vm.createContext(conditionScope({ payload, workspace }, 'octocat'))));

  assert.deepEqual(FIX_ASSIGNED_CONDITION.split('\n'), ["p.kind === 'issue'", "p.state === 'open'", 'p.roles.assignee', '!workspace']);
  assert.equal(holds(assignedIssue()), true);
  assert.equal(holds(assignedIssue(), 'lte-issue-4152'), false, 'a workspace for it is work already started: a stopped fix would be started over');
  assert.equal(holds(assignedIssue({ kind: 'pr' })), false, 'a pull request is not an issue to fix');
  assert.equal(holds(assignedIssue({ state: 'closed' })), false, 'nothing to fix in a closed issue');
  assert.equal(holds(assignedIssue({ roles: { assignee: false } })), false, 'somebody else\'s');
});
