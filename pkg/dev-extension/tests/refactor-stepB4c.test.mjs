// Step B4c of the data-model refactor: the store-backed automation events, in shadow (proposed-model.md
// §6, step 20; agents/docs/data-model/refactor-plan.md, step B).
//
// What is pinned here:
//   - the store-diff rules: for every GitHub event name, the same change rendered as the poll's GraphQL
//     nodes and as the store's detail (tests/b4c-fixtures.mjs) gives the same names and subjects from
//     both generators; the differences are only the ones the rules name (an edit's time, a merge's actor);
//   - a replay of the 432 GitHub events the live cluster recorded (tests/b4c-corpus.mjs), each through
//     the store-diff generator;
//   - what stays on the poll (a COMMENTED review) and what the store cannot see past (a list's first
//     hundred), the baseline, and the person's own review against a later push;
//   - the shadow never fires: its section of server.mjs, run against fakes, writes its own log and
//     state and nothing else, and names nothing that evaluates, records or runs;
//   - the comparison report: matched, only-poll (expected or not), only-shadow, latency, the window,
//     the tolerance and the payload facts;
//   - the poll is unchanged: its output on the fixtures and its code, against what they were at
//     037c7ef8, before B4c;
//   - external-services-api: the items the poll watches are held, a peek reads nothing and holds
//     nothing longer, and the poll's wake-ups come from the feeds they came from before; version 5;
//   - the route and its spec, the seed files, and both size budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  EVENT_NAMES, itemEvents, githubRound, workspaceForItem, GITHUB_NODES_QUERY,
} from '../dev-api/automation-events.mjs';
import { evaluateEvent, conditionScope } from '../dev-api/automation-rules.mjs';
import {
  SHADOW_RULES, SHADOW_REVIEW_SAYS, SHADOW_PAGE, SHADOW_TOLERANCE_MS, SHADOW_FACTS, shadowInScope, shadowInvolved, shadowChecks,
  shadowSnapshot, shadowItemEvents, shadowExpected, shadowCompare,
} from '../dev-api/automation-shadow.mjs';
import { singleFlight } from '../dev-api/housekeeping.mjs';
import {
  extServicesClient, EXT_SERVICES_VERSION, EXT_SERVICES_SINCE,
} from '../dev-api/external-services.mjs';
import { githubService, GH_SERVICE_VERSION } from '../ext-api/github-service.mjs';
import { isWanted, newItem } from '../ext-api/github-store.mjs';
import { extHttpRoutes, EXT_HTTP_VERSION } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import {
  ME, SOMEONE, T0, T1, TC, B4C_CASES, b4cCase, pollNode, storeItem, world, b4cPollRounds,
} from './b4c-fixtures.mjs';
import { B4C_CORPUS, B4C_CORPUS_COUNTS } from './b4c-corpus.mjs';
import { b4cShare, B4C_SCATTERED, B4B_DEV_API } from './b4c-share.mjs';
import { c3Share, C3_SCATTERED } from './c3-share.mjs';
import { c4Share, C4_SCATTERED } from './c4-share.mjs';
import { c4bShare, C4B_SCATTERED } from './c4b-share.mjs';
import { c5Share, C5_SCATTERED } from './c5-share.mjs';
import { step9Share, STEP9_SCATTERED } from './step9-share.mjs';
import { step10Share, STEP10_SCATTERED } from './step10-share.mjs';
import { step11Share, STEP11_SCATTERED } from './step11-share.mjs';
import { step12Share, STEP12_SCATTERED } from './step12-share.mjs';
import { step13Share, STEP13_SCATTERED } from './step13-share.mjs';
import { step14Share, STEP14_SCATTERED } from './step14-share.mjs';
import { step17Share, STEP17_SCATTERED } from './step17-share.mjs';
import { step21Share, STEP21_SCATTERED } from './step21-share.mjs';
import { livedevP0bShare, LIVEDEV_P0B_SCATTERED } from './livedev-p0b-share.mjs';
import { livedevP1Share, LIVEDEV_P1_SCATTERED } from './livedev-p1-share.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED } from './after-p5b-share.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = read('dev-api/server.mjs');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** One top-level function of a source, from its first line to the `}` that closes it. */
function slice(head, source = server) {
  const start = source.indexOf(head);

  assert.ok(start >= 0, `the source has ${ head }`);

  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}

/** Code from server.mjs, run with what it names handed in. */
function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const shipped = (file, name) => {
  const text = read(file);
  const line = text.split('\n').find((l) => l.startsWith(`export const ${ name } = `));

  return JSON.parse(line.slice(`export const ${ name } = `.length).replace(/;\s*$/, ''));
};

/** One change through the poll: its snapshot of `before`, then the diff against `after`. */
function pollRun(before, after, { quiet = false } = {}) {
  const was = before ? itemEvents(null, pollNode(before), { me: ME, now: T0, quiet: true }).snapshot : null;

  return itemEvents(was, pollNode(after), { me: ME, now: T1, quiet });
}

/** The same change through the shadow: the store's detail before, then after. */
function shadowRun(before, after, { quiet = false, line } = {}) {
  const was = before ? shadowItemEvents(null, storeItem(before, { line }), { me: ME, now: T0, quiet: true }).snapshot : null;

  return shadowItemEvents(was, storeItem(after, { rev: 2, line }), { me: ME, now: T1, quiet });
}

const brief = (e) => ({ name: e.name, subject: e.subject });
const sorted = (events) => events.map(brief).sort((a, b) => `${ a.name }${ a.subject }`.localeCompare(`${ b.name }${ b.subject }`));

// ── The store-diff rules ──────────────────────────────────────────────────────────────────────

test('every name the poll can emit, and every GitHub name in the recorded corpus, has a store-diff rule', () => {
  const corpusNames = Object.keys(B4C_CORPUS_COUNTS).filter((name) => name !== 'stage.changed');

  assert.equal(corpusNames.length, 21);
  for (const name of [...EVENT_NAMES.github, ...corpusNames]) {
    assert.ok(SHADOW_RULES[name], `${ name } has a rule`);
    assert.ok(B4C_CASES[name], `${ name } has a fixture`);
    assert.ok(['store', 'part'].includes(SHADOW_RULES[name].from));
  }
  assert.deepEqual(Object.keys(SHADOW_RULES).sort(), [...EVENT_NAMES.github].sort(), 'no rule for a name the poll does not have');
  // The one kind that stays on the poll in part, and why: the store keeps no review body.
  assert.deepEqual(Object.entries(SHADOW_RULES).filter(([, r]) => r.from !== 'store').map(([name]) => name), ['pr.reviewed']);
  assert.match(SHADOW_RULES['pr.reviewed'].note, /COMMENTED review stays on the poll/);
  assert.deepEqual([...SHADOW_REVIEW_SAYS].sort(), ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);
});

test('the same change, as the poll\'s nodes and as the store\'s detail, gives the same names and subjects for every event name', () => {
  for (const name of EVENT_NAMES.github) {
    for (const who of ['me', 'someone']) {
      const [before, after] = b4cCase(name, { who });
      const poll = pollRun(before, after).events;
      const shadow = shadowRun(before, after).events;

      assert.ok(poll.some((e) => e.name === name), `the poll makes ${ name } (${ who })`);
      assert.deepEqual(sorted(shadow), sorted(poll), `${ name } (${ who }): the store makes what the poll makes`);
      for (const [p, s] of poll.map((e, i) => [e, shadow[i]])) {
        // A merge's actor is the one the store cannot know (no merged_by); every other actor is the same.
        assert.equal(s.actor, name === 'pr.merged' ? '' : p.actor, `${ name } (${ who }): the actor`);
        assert.equal(s.payload.self, name === 'pr.merged' ? false : p.payload.self);
        // A comment's, a review's and a merge's time is GitHub's on both sides; an edit's is not, since
        // the store keeps no edit stamp, so the shadow's is when it saw it.
        if (!/comment-edited$/.test(name)) {
          assert.equal(s.at, p.at, `${ name } (${ who }): the time`);
        }
        assert.equal(s.title, p.title);
        if (/commented$/.test(name) || /comment-edited$/.test(name)) {
          assert.equal(s.url, p.url, `${ name }: a comment's url is GitHub's anchor for its id`);
          assert.equal(s.payload.comment.body, p.payload.comment.body);
        }
        for (const fact of ['kind', 'repo', 'number', 'state', 'draft', 'author', 'labels', 'assignees', 'branch', 'base', 'head']) {
          assert.deepEqual(s.payload[fact], p.payload[fact], `${ name } (${ who }): payload.${ fact }`);
        }
        for (const role of ['assignee', 'requested', 'reviewer', 'author']) {
          assert.equal(s.payload.roles[role], p.payload.roles[role], `${ name } (${ who }): roles.${ role }`);
        }
      }
    }
  }
});

test('a replay of the 432 GitHub events the cluster recorded: each, as the store sees its change, is that name and subject', () => {
  const replayed = {};

  assert.equal(B4C_CORPUS.length, 432);
  for (const [name, subject, who] of B4C_CORPUS) {
    const [, repo, number] = subject.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
    const [before, after] = b4cCase(name, { repo, number: Number(number), who: who || 'someone' });
    const shadow = shadowRun(before, after).events;
    const poll = pollRun(before, after).events;
    const made = shadow.find((e) => e.name === name);

    assert.ok(made, `${ name } on ${ subject }`);
    assert.equal(made.subject, subject);
    assert.ok(poll.some((e) => e.name === name && e.subject === subject), `and the poll's own makes it from the same change: ${ name } on ${ subject }`);
    if (who && name !== 'pr.merged') {
      assert.equal(made.payload.self, who === 'me', `${ name } on ${ subject }: who did it`);
    }
    replayed[name] = (replayed[name] || 0) + 1;
  }
  assert.deepEqual(replayed, Object.fromEntries(Object.entries(B4C_CORPUS_COUNTS).filter(([name]) => name !== 'stage.changed')));
});

test('an item new to the shadow is announced as the poll announces one, and the baseline is quiet', () => {
  const asked = world('pr', { reviewers: [ME], updatedAt: TC });
  const assigned = world('issue', { assignees: [ME], updatedAt: TC });
  const mine = world('pr', { author: ME, updatedAt: TC });
  const reviewedOnly = world('pr', { reviews: [{ id: 1, author: ME, state: 'APPROVED', body: '', at: T0, commit: 'aaa111' }], updatedAt: TC });

  for (const [w, want] of [[asked, ['pr.review-requested']], [assigned, ['issue.assigned']], [mine, ['pr.opened']], [reviewedOnly, []]]) {
    assert.deepEqual(shadowRun(null, w).events.map((e) => e.name), want);
    assert.deepEqual(pollRun(null, w).events.map((e) => e.name), want, 'which is what the poll says of it');
    assert.deepEqual(shadowRun(null, w, { quiet: true }).events, [], 'and the baseline says nothing');
  }
  // A closed one is history, whatever the person's part in it.
  assert.deepEqual(shadowRun(null, world('pr', { reviewers: [ME], state: 'closed' })).events, []);
});

test('what stays on the poll: a COMMENTED review, which is an event only when it has a body, and the store keeps none', () => {
  const before = world('pr', { reviewers: [ME] });
  const said = { ...before, updatedAt: TC, reviews: [{ id: 9, author: SOMEONE, state: 'COMMENTED', body: 'Some thoughts.', at: TC, commit: 'aaa111' }] };
  const reply = { ...before, updatedAt: TC, reviews: [{ id: 9, author: SOMEONE, state: 'COMMENTED', body: '', at: TC, commit: 'aaa111' }] };
  const poll = pollRun(before, said).events;

  assert.deepEqual(poll.map((e) => e.name), ['pr.reviewed']);
  assert.deepEqual(shadowRun(before, said).events, [], 'the shadow cannot tell it from a reply in a thread');
  assert.match(shadowExpected(poll[0]), /stays on the poll/, 'and the comparison expects it only from the poll');
  assert.deepEqual(pollRun(before, reply).events, [], 'a reply in a thread is its comment\'s event, on both');
  assert.deepEqual(shadowRun(before, reply).events, []);
  assert.equal(shadowExpected({ name: 'pr.reviewed', payload: { review: { state: 'approved' } } }), '');
  // The DD-6 risk, as it turned out: no event reads a review thread's resolution, which REST lacks.
  assert.doesNotMatch(GITHUB_NODES_QUERY, /isResolved|resolvedBy/);
});

test('past a list\'s first hundred the store sees nothing new, so an entry that slides in is not news; an issue keeps the poll\'s window', () => {
  const many = Array.from({ length: SHADOW_PAGE }, (_, i) => ({
    id: 6000 + i, author: SOMEONE, body: `#${ i }`, at: `2026-11-10T${ String(Math.floor(i / 60)).padStart(2, '0') }:${ String(i % 60).padStart(2, '0') }:00Z`, editedAt: null,
  }));
  const before = world('pr', { reviewers: [ME], comments: many });
  // One of the hundred deleted, and the hundred-and-first - an old comment - comes into the page.
  const after = {
    ...before, updatedAt: TC, comments: [...many.slice(1), { id: 6100, author: SOMEONE, body: 'old', at: '2026-11-10T02:00:00Z', editedAt: null }],
  };
  const kept = shadowSnapshot(storeItem(before), ME);

  assert.equal(kept.talkFull, true);
  assert.deepEqual(shadowRun(before, after).events, []);
  // An issue holds its last thirty, as the poll does: an older one coming back is below the floor.
  const thirty = many.slice(0, 30);
  const issue = world('issue', { assignees: [ME], comments: thirty.slice(1) });
  const back = { ...issue, updatedAt: TC, comments: [{ ...thirty[0], at: '2026-11-09T00:00:00Z' }, ...thirty.slice(1)] };

  assert.deepEqual(shadowRun({ ...issue, comments: thirty }, back).events, []);
  assert.deepEqual(pollRun({ ...issue, comments: thirty }, back).events, []);
});

test('the person\'s own review against a later push: newCommits and commitsSince as the poll has them, worked out without the review\'s commit', () => {
  const reviewed = world('pr', { reviews: [{ id: 3, author: ME, state: 'CHANGES_REQUESTED', body: 'No.', at: '2026-11-11T12:00:00Z', commit: 'aaa111' }] });
  const pushed = {
    ...reviewed, updatedAt: TC, head: 'bbb222', commits: [...reviewed.commits, { sha: 'bbb222', msg: 'Fix', login: SOMEONE, date: TC }], reviewers: [ME],
  };
  const poll = pollRun(reviewed, pushed).events;
  const shadow = shadowRun(reviewed, pushed).events;

  assert.deepEqual(poll.map((e) => e.name).sort(), ['pr.pushed', 'pr.review-requested']);
  assert.deepEqual(shadow.map((e) => e.name).sort(), ['pr.pushed', 'pr.review-requested']);
  for (const [p, s] of [[poll[0], shadow[0]], [poll[1], shadow[1]]]) {
    assert.equal(s.payload.newCommits, p.payload.newCommits);
    assert.equal(s.payload.newCommits, true);
    assert.equal(s.payload.commitsSince, p.payload.commitsSince);
    assert.equal(s.payload.myReview.state, p.payload.myReview.state);
    assert.equal(s.payload.myReview.commit, 'aaa111');
  }
  // Commits made before the review and pushed after it: the head when the review was first seen.
  const early = { ...world('pr'), commits: [...reviewed.commits, { sha: 'ccc333', msg: 'Earlier', login: SOMEONE, date: '2026-11-11T11:00:00Z' }] };
  const seen = shadowRun(world('pr'), { ...early, reviews: reviewed.reviews, head: 'aaa111' }).snapshot;

  assert.equal(seen.mine.commit, 'aaa111', 'not the newer-dated commit nobody had pushed yet');
  // What review-new-commits reads (p.newCommits, p.roles.requested, p.myReview.state) is what decides it.
  const def = {
    name: 'review-new-commits', triggers: [{ type: 'event', event: { source: 'github', names: ['pr.pushed'], condition: 'p.newCommits\n!p.draft' } }],
  };
  const check = (event) => (line) => vmCheck(conditionScope(event, ME), line);

  assert.equal(evaluateEvent(def, poll.find((e) => e.name === 'pr.pushed'), { check: check(poll.find((e) => e.name === 'pr.pushed')) })?.outcome, 'run');
  assert.equal(evaluateEvent(def, shadow.find((e) => e.name === 'pr.pushed'), { check: check(shadow.find((e) => e.name === 'pr.pushed')) })?.outcome, 'run', 'the shadow\'s payload would decide it the same way at the switch');
});

/** A condition line against an event's scope, as dev-api's conditionChecker reads one. */
function vmCheck(scope, line) {
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(scope), `return (${ line });`)(...Object.values(scope));
}

test('the scope: the shadow covers what the poll covers, and the checks rollup from the store\'s counts', () => {
  assert.equal(shadowInScope({ watch: { requested: true }, workspaces: [] }), true);
  assert.equal(shadowInScope({ watch: {}, workspaces: ['lte-pr-1'] }), true);
  assert.equal(shadowInScope({ watch: {}, workspaces: [] }), false, 'held only because a page looked: the poll makes nothing of it');
  assert.equal(shadowInvolved({ roles: { author: true } }, { watch: {}, workspaces: [] }), true);
  assert.equal(shadowInvolved({ roles: {} }, { watch: {}, workspaces: [] }), false);
  assert.equal(shadowChecks(null), '');
  assert.equal(shadowChecks({ total: 3, pending: 1, failing: 1 }), 'FAILURE', 'a failure wins over what is still running, as GitHub\'s rollup');
  assert.equal(shadowChecks({ total: 3, pending: 1, failing: 0 }), 'PENDING');
  assert.equal(shadowChecks({ total: 3, pending: 0, failing: 0 }), 'SUCCESS');
});

// ── The comparison ────────────────────────────────────────────────────────────────────────────

test('the comparison pairs by name, subject and time, says what only one side made and how far apart the pairs were', () => {
  const at = (s) => Date.parse(`2026-11-12T${ s }Z`);
  const ev = (name, subject, extra = {}) => ({
    id: `gh-${ crypto.randomBytes(6).toString('hex') }`, source: 'github', name, subject, at: '2026-11-12T10:00:00Z', title: 't', url: 'u', payload: { roles: { requested: true }, draft: false }, ...extra,
  });
  const p1 = ev('pr.review-requested', 'o/r#1');
  const p2 = ev('pr.reviewed', 'o/r#2', { payload: { review: { state: 'commented' } } });
  const p3 = ev('pr.pushed', 'o/r#3');
  const p4 = ev('pr.review-commented', 'o/r#4', { at: '2026-11-12T10:00:00Z' });
  const p5 = ev('pr.review-commented', 'o/r#4', { at: '2026-11-12T10:00:30Z' });
  const stage = { ...ev('stage.changed', 'lte-pr-1'), source: 'workspace' };
  const seen = {
    [p1.id]: at('10:03:00'), [p2.id]: at('10:03:00'), [p3.id]: at('10:03:00'), [p4.id]: at('10:03:00'), [p5.id]: at('10:06:00'), [stage.id]: at('10:00:01'),
  };
  const s1 = ev('pr.review-requested', 'o/r#1', { seenAt: '2026-11-12T10:00:20Z', payload: { roles: { requested: true }, draft: true } });
  // The same name and subject but past the tolerance: not a pair.
  const s3 = ev('pr.pushed', 'o/r#3', { seenAt: '2026-11-12T10:40:00Z' });
  // Two comments on one item, the poll seeing them in two rounds: each pairs with its own GitHub
  // time, although the second's shadow event is nearer the first's poll event.
  const s4 = ev('pr.review-commented', 'o/r#4', { at: '2026-11-12T10:00:00Z', seenAt: '2026-11-12T10:00:22Z' });
  const s5 = ev('pr.review-commented', 'o/r#4', { at: '2026-11-12T10:00:30Z', seenAt: '2026-11-12T10:02:58Z' });
  const s6 = ev('pr.merged', 'o/r#6', { seenAt: '2026-11-12T10:05:00Z' });
  const report = shadowCompare({
    poll: [p1, p2, p3, p4, p5, stage], shadow: [s1, s3, s5, s4, s6], from: at('09:00:00'), to: at('11:00:00'), seen,
  });

  assert.deepEqual(report.totals, {
    poll: 5, shadow: 5, matched: 3, onlyPoll: 2, expected: 1, onlyShadow: 2,
  });
  assert.deepEqual(report.byName['pr.review-commented'].latency, {
    count: 2, min: -182, median: -158, p90: -158, max: -158, shadowFirst: 2,
  }, 'paired by their own times (crosswise would be -338 and -2)');
  assert.equal(report.byName['pr.review-requested'].latency.median, -160, 'the shadow first: negative');
  assert.equal(report.byName['pr.reviewed'].expected, 1);
  assert.match(report.onlyPoll.find((e) => e.name === 'pr.reviewed').expected, /COMMENTED/);
  assert.equal(report.onlyPoll.find((e) => e.name === 'pr.pushed').expected, '');
  assert.deepEqual(report.onlyShadow.map((e) => e.name).sort(), ['pr.merged', 'pr.pushed']);
  assert.equal(report.byName['stage.changed'], undefined, 'only GitHub\'s events are compared');
  assert.deepEqual(report.facts.draft, { agree: 2, differ: 1 }, 'the payload facts automations read, compared on each pair');
  assert.deepEqual(report.facts['roles.requested'], { agree: 3, differ: 0 });
  assert.deepEqual(report.facts['review.state'], { agree: 0, differ: 0 }, 'a fact neither carries is not a disagreement');
  assert.deepEqual(Object.keys(report.facts), SHADOW_FACTS);
  assert.equal(report.window.toleranceS, SHADOW_TOLERANCE_MS / 1000);
  assert.deepEqual(report.unruled, []);

  // A wider tolerance pairs the late push; a window that ends before the poll saw anything has none of it.
  assert.equal(shadowCompare({ poll: [p3], shadow: [s3], from: at('09:00:00'), to: at('11:00:00'), seen, toleranceMs: 60 * 60_000 }).totals.matched, 1);
  assert.equal(shadowCompare({ poll: [p1], shadow: [s1], from: at('09:00:00'), to: at('10:01:00'), seen }).totals.poll, 0);
  // A poll event recorded before anybody noted when falls back on its own `at`.
  assert.equal(shadowCompare({ poll: [p1], shadow: [s1], from: at('09:00:00'), to: at('11:00:00'), seen: {} }).byName['pr.review-requested'].latency.median, 20);
  assert.deepEqual(shadowCompare({ poll: [ev('pr.new-thing', 'o/r#9')], shadow: [], from: at('09:00:00'), to: at('11:00:00'), seen: {} }).unruled, ['pr.new-thing']);
});

// ── The shadow in dev-api, against fakes ──────────────────────────────────────────────────────

const SECTION = (() => {
  const start = server.indexOf('// ── The events shadow (step B4c)');
  const end = server.indexOf('\n/** The tail of a run\'s output', start);

  assert.ok(start > 0 && end > start, 'the shadow\'s section is where it was');

  return server.slice(start, end);
})();

function shadowHarness({ peek, pollEvents = [], login = ME } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b4c-shadow-'));
  const calls = [];
  const trap = (name) => () => {
    throw new Error(`the shadow called ${ name }`);
  };
  const auto = {
    holder: true,
    events: pollEvents,
    ids:    new Set(pollEvents.map((e) => e.id)),
    state:  { github: { login, baselined: true, items: { a: { repo: 'rancher/dashboard', number: 202 } } }, stages: {} },
  };
  const stubs = {
    fs,
    AUTO_DIR:         dir,
    AUTO_EVENTS_KEEP: 2000,
    autoPath:         (...parts) => path.join(dir, ...parts),
    autoReadJson:     (file, fallback) => {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return fallback;
      }
    },
    autoWriteJson: (file, value) => fs.writeFileSync(file, JSON.stringify(value)),
    autoFresh:     () => {},
    // The shadow's report names the Lease's holder since step 21, which dropped step 12's lease.json.
    holderLease:   { holderPod: () => 'dev-api-test' },
    auto,
    githubCall:    async(p, options) => {
      calls.push({ path: p, ...options });

      return peek(p);
    },
    workspaceDirs:    () => ['lte-pr-202'],
    workspaceForItem,
    singleFlight,
    SHADOW_RULES,
    SHADOW_TOLERANCE_MS,
    shadowInScope,
    shadowInvolved,
    shadowItemEvents,
    shadowCompare,
    // Everything that evaluates, records into the real log or starts a run: called, it fails the test.
    evaluateEvent:    trap('evaluateEvent'),
    recordAutoEvents: trap('recordAutoEvents'),
    autoAppend:       trap('autoAppend'),
    startAutoRun:     trap('startAutoRun'),
    newAutoRun:       trap('newAutoRun'),
  };
  const api = built(stubs, SECTION, ['shadow', 'shadowFrame', 'shadowTick', 'shadowDrain', 'shadowAnswer']);

  return {
    ...api, dir, calls, auto,
  };
}

const lineOf = (item, rev) => ({
  key: item.key, repo: item.repo, number: item.number, kind: item.kind, rev, gen: item.gen, watch: { requested: true }, workspaces: ['lte-pr-202'],
});
const drained = async(h) => {
  for (let i = 0; i < 20 && (h.shadow.queue.size || i < 3); i++) {
    // What is kept is saved at most every tick's length; here every pass saves.
    h.shadow.savedAt = 0;
    await h.shadowTick();
    await new Promise((resolve) => setImmediate(resolve));
  }
};

test('the shadow in dev-api: the baseline is quiet, a moved item is diffed into its own log, and nothing is evaluated, recorded or run', async() => {
  const before = world('pr', { reviewers: [] });
  const after = { ...before, updatedAt: TC, reviewers: [ME] };
  let held = storeItem(before);
  const pollEvent = {
    id: 'gh-0123456789ab', source: 'github', name: 'pr.review-requested', subject: 'rancher/dashboard#202', at: T1, payload: { roles: { requested: true } },
  };
  const h = shadowHarness({ peek: () => ({ ...held, line: undefined }), pollEvents: [pollEvent] });

  h.shadowFrame({ kind: 'full', items: [lineOf(held, 1)] });
  await drained(h);
  assert.equal(h.shadow.state.baselined, true);
  assert.deepEqual(h.shadow.state.baseKeys, [], 'read once, quietly, and no longer the baseline\'s');
  assert.ok(h.shadow.state.items['rancher/dashboard#202'], 'the baseline keeps what is held');
  assert.equal(h.shadow.events.length, 0, 'and says nothing of it');
  assert.equal(h.calls[0].path, '/github/items/rancher/dashboard/202?peek=1');
  assert.equal(h.calls[0].what, 'githubPeek', 'a service older than 5 is the 503 that says so');
  assert.equal(h.shadow.state.pollSeen[pollEvent.id], 0, 'a poll event already in the log has no time anybody noted');

  held = storeItem(after, { rev: 2 });
  h.shadowFrame({
    kind: 'item', item: lineOf(held, 2), why: 'clock', moved: true,
  });
  await drained(h);
  assert.deepEqual(h.shadow.events.map((e) => [e.name, e.subject, e.via, e.workspace]), [['pr.review-requested', 'rancher/dashboard#202', 'clock', 'lte-pr-202']]);
  assert.ok(h.shadow.events[0].seenAt);
  const logged = fs.readFileSync(path.join(h.dir, 'events-shadow.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  assert.deepEqual(logged.map((e) => e.name), ['pr.review-requested']);
  assert.equal(logged[0].matches, undefined, 'no automation was asked');
  assert.equal(fs.existsSync(path.join(h.dir, 'events.jsonl')), false, 'the real log is not touched');
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.dir, 'shadow-state.json'), 'utf8')).items['rancher/dashboard#202'].rev, 2);

  // The poll's event lands after the shadow's: noted with the time it was seen, and the two pair.
  const later = { ...pollEvent, id: 'gh-ba9876543210', at: new Date().toISOString() };

  h.auto.events.push(later);
  h.auto.ids.add(later.id);
  await h.shadowTick();
  assert.ok(h.shadow.state.pollSeen[later.id] > 0);
  const answer = h.shadowAnswer(new URL('http://x/automations/events/shadow?events=5'));

  assert.equal(answer.report.totals.matched, 1);
  assert.equal(answer.report.totals.onlyShadow, 0);
  assert.ok(answer.report.latency.median <= 0, 'the shadow saw it first');
  assert.equal(answer.events.length, 1);
  assert.equal(answer.shadow.baselined, true);
  assert.equal(answer.shadow.items, 1);
  assert.equal(answer.rules, SHADOW_RULES);

  // The same move told again (a reconnect's full frame) makes nothing new.
  h.shadowFrame({ kind: 'full', items: [lineOf(held, 2)] });
  await drained(h);
  assert.equal(h.shadow.events.length, 1);
  // Let go by the store: forgotten, so its return is news again.
  h.shadowFrame({ kind: 'list', items: [], gone: ['rancher/dashboard#202'] });
  await drained(h);
  assert.equal(h.shadow.state.items['rancher/dashboard#202'], undefined);
});

test('the shadow waits out a service that does not serve its read yet, and reads nothing the poll does not cover', async() => {
  let answer = () => {
    throw Object.assign(new Error('external-services-api is not answering (it speaks version 4, and the GitHub store\'s held items for the events shadow is served from version 5)'), { status: 503, unavailable: true });
  };
  const item = storeItem(world('pr', { reviewers: [ME] }));
  const h = shadowHarness({ peek: () => answer() });

  h.shadowFrame({ kind: 'full', items: [lineOf(item, 1), { ...lineOf({ ...item, key: 'o/r#9', repo: 'o/r', number: 9 }, 1), watch: {}, workspaces: [] }] });
  await h.shadowTick();
  assert.match(h.shadow.waiting, /served from version 5/);
  assert.equal(h.shadow.queue.has('rancher/dashboard#202'), true, 'kept for when it does');
  assert.equal(h.calls.filter((c) => c.path.includes('/o/r/9')).length, 0, 'an item only a page looked at is not read');
  answer = () => item;
  h.shadow.waitUntil = 0;
  await drained(h);
  assert.equal(h.shadow.waiting, '');
  assert.ok(h.shadow.state.items['rancher/dashboard#202']);
});

test('the shadow\'s code names nothing that evaluates, records into the real log or starts a run', () => {
  for (const name of ['evaluateEvent', 'recordAutoEvents', 'autoAppend(', 'startAutoRun', 'newAutoRun', 'conditionChecker', "'events.jsonl'", 'auto.events.push', 'auto.ids.add']) {
    assert.ok(!SECTION.includes(name), `the shadow does not use ${ name }`);
  }
  const module = read('dev-api/automation-shadow.mjs');

  assert.doesNotMatch(module, /evaluateEvent|automation-rules|recordAutoEvents/);
  // It follows the stream after the pages are told, and githubFrame is as it was.
  assert.match(slice('async function followGithub('), /githubFrame\(frame\);\s+shadowFrame\(frame\);/);
  assert.match(server, /setInterval\(\(\) => shadowTick\(\)\.catch\(/);
});

// ── The poll, unchanged ───────────────────────────────────────────────────────────────────────

test('the poll is as it was: its output on the fixtures and its code, against 037c7ef8', () => {
  const { first, second } = b4cPollRounds(githubRound);

  // Computed with the poll at 037c7ef8 (before B4c) on these fixtures, and again after: the same. Re-pinned 2026-11-28 when
  // the fixtures' logins and ids became placeholders (P1): the poll's code is as it was, which the pins below hold.
  assert.equal(sha(JSON.stringify({ first, second })), 'ac097933edbc8fde3d8d87a2464ed1fd61b4155287ea09b255f97ec5fd2e3d56');
  assert.deepEqual(second.events.map((e) => e.name).sort(), [...EVENT_NAMES.github].sort(), 'every name, once');
  // Re-pinned 2026-12-03 (our fork): a comment's author says whether it is a Bot (COMMENT), so a bot's comment never wakes
  // a card snoozed for a reason (my-work-queue.mjs myWorkHeard); the poll's output on the fixtures is as it was.
  assert.equal(sha(read('dev-api/automation-events.mjs')), '659f55c43c462224935346f71c64037b769ec3c19ff30004863856d465108b0a');
  assert.equal(sha(read('dev-api/automation-rules.mjs')), '9e404ac2024e795b233af0b960516cd37db5d4812b30a671b0e50eeddfcbf849');
  // Re-pinned 2026-11-27: Next up reads each PR's `mergeStateStatus` (conflicts, behind), one field more in MY_WORK_PR_FIELDS;
  // and again that day for the person's own reviews (latestReviews' `state`; read from the poll's reviews(last: 20), the
  // separate reviews(last: 100) timed the poll out at GitHub in 0.3.864): rancher/security-ui-exts#867.
  // Re-pinned 2026-12-01: an issue's own pull requests, read from its timeline (MY_WORK_ISSUE_FIELDS' `myWorkRefs`, the
  // last 20 cross-references), so a merged one still links its open issue: harvester/harvester#12135.
  // And again that day: a pull request's milestone and the milestone of the issue it closes (MY_WORK_PR_FIELDS), for
  // the milestone on every Next up card; and an issue's labels' colors (MY_WORK_ISSUE_FIELDS' `myWorkLabels`), for its
  // label pills.
  // Re-pinned 2026-12-01: an issue's count of open linked pull requests (closedByPullRequestsReferences' totalCount, one field
  // more in MY_WORK_ISSUE_FIELDS), so First steps never offers to start a fix that already has one (the fresh-install test, W1).
  // Re-pinned 2026-12-01: the pull requests that close an issue, not only their count (`closingPrs`, number, state and
  // merged, whoever wrote them), so a fix workspace knows its issue was fixed without it (rancher/dashboard#20010).
  // Re-pinned again 2026-12-01: a pull request's own labels (`myWorkLabels`), for the Workbench's views; then each
  // timeline PR's description (`bodyText`), so only Fixes #n and Related Issue link a PR to an issue, never a mention.
  // Re-pinned 2026-12-03 (our fork): each comment's author's `__typename`, for the same bot check.
  assert.equal(sha(GITHUB_NODES_QUERY), '43cbe24e55fc324efbf4e2283081447c7b9a9eb21366c1db58e75f808f8cbd7c', 'GITHUB_NODES_QUERY is still read');
  const pins = {
    // Re-pinned 2026-11-28: a batch GitHub could not answer (cut off, ~29s) is read again in sevens (myWorkNodesRead),
    // and the status counts what came back with nothing (`unread`); the poll is otherwise as it was.
    // Re-pinned 2026-12-01: the pull requests read whole have their "Related Issue"'s milestone read by its url
    // (myWorkRelatedMilestones), one query after the shows are made; the poll is otherwise as it was.
    // And again that day: a search GitHub did not answer keeps its set (myWorkMembers), said in the log and the
    // status's `kept`, rather than emptying My Work until the next poll. And once more: each pull request's issue's board
    // status read after the shows (myWorkIssueBoards), a query of its own.
    // Re-pinned 2026-12-10 (multi-user P2.4): its /github/mark is the loop's person's, with no `owner: ''`.
    'async function pollGithubEvents(': '2338fb8462ccb5f67d979a3101d84780f926c58a2196d5ee4d763e916b58258b',
    // Re-pinned 2026-12-01: it says which searches GitHub did not answer (`failed`: a field null, a page cut off).
    // Re-pinned 2026-12-02: the four searches together past GitHub's ten seconds (a 5xx, every poll) are read each
    // alone, at once; the query and what a read answers are as they were.
    'async function lightGithubRead(':  '9f095d427d269d69657b0bfba5c04398796f1770396970a9ee5d7860f213e5d8',
    // Re-pinned 2026-12-02: after the events are appended, the Assistant says the ones meant for the person (a review
    // asked of them, and that request taken back once done: assistantFromEvents); what it evaluates and runs is as it was.
    'async function recordAutoEvents(': '4f8d5a82766d30d43b3782f5ff570ee5fbcd327591d4819b5320eaca775b98c0',
    'function autoAppend(':             '2c5ebf4c4ec7160c5420d6fb40547ef6dd3ee1446f2f1d3490c5d2ddea78ac2d',
    // Step 14 took the number-only composite out of what a frame publishes; the shadow's part is as it was.
    'function githubFrame(':            'e608405139c9ee89ce84f4f31aa69660f9a5e873247f3dc7baa07e8e827386ff',
  };

  for (const [head, pin] of Object.entries(pins)) {
    assert.equal(sha(slice(head)), pin, `${ head } is as it was`);
  }
  const tick = server.indexOf('const automationTick = singleFlight(');

  assert.equal(sha(server.slice(tick, server.indexOf('\n});\n', tick) + 5)), '3f67995c5d1332b0ffcbed89b2706c91f94ffb0945e197073556e8b572a5152c', 'the automations tick');
});

test('automations that fire on pr.review-requested still fire, from the poll, and never from the shadow', () => {
  const [before, after] = b4cCase('pr.review-requested', { who: 'someone' });
  const event = pollRun(before, after).events[0];
  const def = {
    name: 'review-when-ready', triggers: [{ type: 'event', event: { source: 'github', names: ['pr.review-requested'], condition: '!p.roles.author\n!p.roles.reviewer' } }],
  };

  assert.equal(evaluateEvent(def, event, { check: (line) => vmCheck(conditionScope(event, ME), line) })?.outcome, 'run');
  // The poll records through recordAutoEvents, which evaluates; the shadow's section has no path to it.
  assert.match(slice('async function recordAutoEvents('), /evaluateEvent\(def, event/);
  assert.match(slice('async function pollGithubEvents('), /await recordAutoEvents\(round\.events\);/);
  assert.ok(!SECTION.includes('recordAutoEvents'));
});

// ── external-services-api ─────────────────────────────────────────────────────────────────────

/** A GitHub with one repository, o/r: pull request #5 and its parts, a clock, a feed. */
function fakeGithub() {
  const calls = [];
  const gh = {
    meta: {
      number: 5, title: 'Fix it', body: '', html_url: 'https://github.com/o/r/pull/5', user: { login: 'dev' }, state: 'open', draft: false, base: { ref: 'main' },
      head: { ref: 'fix', sha: 'abc', repo: { full_name: 'o/r' } }, additions: 1, deletions: 0, changed_files: 1, requested_reviewers: [{ login: 'alice' }],
      requested_teams: [], merged: false, labels: [], assignees: [], updated_at: '2026-11-14T10:00:00Z',
    },
    events: [],
  };
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const call = { method: String(init.method || 'GET'), path: `${ u.pathname }${ u.search }`, body: init.body ? String(init.body) : '' };

    calls.push(call);
    if (u.pathname === '/graphql') {
      const { query } = JSON.parse(init.body);
      const data = {};

      for (const m of query.matchAll(/(c\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ issueOrPullRequest\(number: (\d+)\)/g)) {
        data[m[1]] = {
          issueOrPullRequest: m[4] === '5' ? {
            __typename: 'PullRequest', updatedAt: gh.meta.updated_at, state: 'OPEN', headRefOid: 'abc', commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
          } : null,
        };
      }
      if (!Object.keys(data).length) {
        data.viewer = { login: 'alice' };
      }

      return json(200, { data });
    }
    const parts = {
      '/repos/o/r/pulls/5':                gh.meta,
      '/repos/o/r/pulls/5/files':          [{ filename: 'a.js', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1 @@ a long patch' }],
      '/repos/o/r/pulls/5/comments':       [{ id: 70, path: 'a.js', line: 1, user: { login: 'bob' }, body: 'Why?', created_at: '2026-11-14T09:00:00Z', diff_hunk: '@@ -1 +1 @@ a long hunk' }],
      '/repos/o/r/issues/5/comments':      [],
      '/repos/o/r/pulls/5/reviews':        [],
      '/repos/o/r/pulls/5/commits':        [{ sha: 'abc', commit: { message: 'Fix it', author: { name: 'dev' }, committer: { date: '2026-11-14T10:00:00Z' } }, author: { login: 'dev' } }],
      '/repos/o/r/commits/abc/check-runs': { check_runs: [] },
      '/repos/o/r/commits/abc/status':     { statuses: [] },
    };

    if (parts[u.pathname]) {
      return json(200, parts[u.pathname], { etag: '"e"' });
    }
    if (u.pathname === '/user') {
      return json(200, { login: 'alice' });
    }
    if (u.pathname === '/repos/o/r/events') {
      return json(200, gh.events, { etag: `"f${ gh.events.length }"` });
    }

    return json(404, { message: 'Not Found' });
  }

  return { fetch, calls, gh };
}

function madeService() {
  const gh = fakeGithub();
  // Alice's GitHub store, as ext-api's server.mjs makes one per person since multi-user phase 2.
  const svc = githubService({
    fetch:  gh.fetch,
    store:  async(owner) => (owner === 'alice' ? { data: { GH_TOKEN: Buffer.from('ghp_test_DO_NOT_PRINT_0001').toString('base64') } } : null),
    asking: () => ({ owner: 'alice' }),
    fs,
    path,
    dir:    fs.mkdtempSync(path.join(os.tmpdir(), 'gh-b4c-')),
  });

  return { svc, gh };
}

async function settled(svc) {
  for (let i = 0; i < 400; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    if (!svc.state.draining && [...svc.state.items.values()].every((item) => !item.inflight && (!item.dirty || item.retryAt > Date.now()))) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('the store did not settle');
}

test('the store holds what the poll watches, for that alone, with the kind the poll knows', async() => {
  const { svc, gh } = madeService();
  const frames = [];

  svc.stream((frame) => frames.push(frame));
  svc.wanted({ items: [], watch: [{ repo: 'o/r', number: 5, kind: 'pr', roles: { requested: true } }, { repo: 'o/r', number: 6, roles: {} }] });
  await svc.tick();
  await settled(svc);
  const item = svc.state.items.get('o/r#5');

  assert.ok(item?.detail, 'read and held');
  assert.deepEqual(item.roles.watch, { requested: true });
  assert.deepEqual(item.roles.workspaces, []);
  assert.equal(isWanted(item, Date.now() + 3_600_000), true, 'held for the watch alone, not for a page\'s half hour');
  assert.equal(svc.state.items.has('o/r#6'), false, 'an entry with no role is not held');
  assert.deepEqual(svc.state.wanted.watch.map((w) => w.kind), ['pr', ''], 'the kind came with it, so no clock query finds it out');
  assert.equal(gh.calls.filter((c) => c.path === '/repos/o/r/pulls/5').length, 1, 'read whole once');
  assert.ok(frames.some((f) => f.kind === 'list' && f.items.some((line) => line.key === 'o/r#5' && line.watch.requested)), 'and its line says so, for the shadow');
  // Without a watch role it is let go again, as before B4c.
  svc.wanted({ items: [], watch: [] });
  await svc.tick();
  assert.equal(svc.state.items.has('o/r#5'), false);
  const bare = newItem('o/r', 1);

  assert.equal(isWanted(bare, 0), false);
  bare.roles.watch = { assigned: true };
  assert.equal(isWanted(bare, 0), true);
});

test('a peek answers what is held, reads no GitHub, holds nothing longer, and leaves out the patches and hunks', async() => {
  const { svc, gh } = madeService();

  svc.wanted({ items: [], watch: [{ repo: 'o/r', number: 5, kind: 'pr', roles: { requested: true } }] });
  await svc.tick();
  await settled(svc);
  const item = svc.state.items.get('o/r#5');
  const viewedUntil = item.roles.viewedUntil;
  const before = gh.calls.length;
  const peeked = svc.peek('o/r', 5);

  assert.equal(gh.calls.length, before, 'no GitHub call');
  assert.equal(item.roles.viewedUntil, viewedUntil, 'not held a half hour longer, as a page\'s read would be');
  assert.equal(peeked.rev, item.rev);
  assert.deepEqual(peeked.detail.files, []);
  assert.equal(peeked.detail.reviewComments[0].diffHunk, '');
  assert.equal(peeked.detail.reviewComments[0].body, 'Why?');
  assert.equal(item.detail.files.length, 1, 'the held detail keeps them');
  assert.throws(() => svc.peek('o/r', 99), (e) => e.status === 404);
  assert.equal(svc.state.items.has('o/r#99'), false, 'and an item nothing holds is not taken on by being peeked at');
  // The route: ?peek=1 is the peek; without it, a page's read as before.
  const route = extHttpRoutes(svc, {}, {}, {}, {}, {}).find(([m, re]) => m === 'GET' && re.test('/github/items/o/r/5'));
  const got = await route[2]('/github/items/o/r/5'.match(route[1]), new URL('http://x/github/items/o/r/5?peek=1'));

  assert.deepEqual(got.detail.files, []);
});

test('the poll is woken by the feeds that woke it before B4c, not by the ones the watch set added', async() => {
  const { svc, gh } = madeService();
  const frames = [];
  const concern = (id) => ({ id: String(id), type: 'PullRequestEvent', payload: { action: 'review_requested', number: 5, requested_reviewer: { login: 'alice' } } });

  svc.stream((frame) => frames.push(frame));
  svc.wanted({ items: [], watch: [{ repo: 'o/r', number: 5, kind: 'pr', roles: { requested: true } }] });
  await svc.tick();
  await settled(svc);
  gh.gh.events = [concern(100)];
  svc.state.feeds.get('o/r').nextAt = 0;
  await svc.tick();
  gh.gh.events = [concern(101), concern(100)];
  svc.state.feeds.get('o/r').nextAt = 0;
  await svc.tick();
  await settled(svc);
  assert.equal(frames.filter((f) => f.kind === 'concerns').length, 0, 'a repository followed for the watch set alone wakes nothing');

  svc.wanted({ items: [{ repo: 'o/r', number: 5, kind: 'pr', workspace: 'lte-pr-5' }], watch: [{ repo: 'o/r', number: 5, kind: 'pr', roles: { requested: true } }] });
  await svc.tick();
  gh.gh.events = [concern(102), concern(101), concern(100)];
  svc.state.feeds.get('o/r').nextAt = 0;
  await svc.tick();
  await settled(svc);
  assert.equal(frames.filter((f) => f.kind === 'concerns').length, 1, 'one with a workspace\'s item wakes the poll, as before');
});

test('the version: 5 for the shadow\'s read of the store, and only for that', async() => {
  // Onboarding P3 moved the service to 6 for a credential checked before it is saved (`connections`), and only for that.
  // Multi-user P1.6a moved it to 7 for the command proof's redeem route, which only a workspace's broker calls.
  // Multi-user phase 2 moved it to 8 for one named person per call and a GitHub store per person (`person`).
  assert.equal(EXT_HTTP_VERSION, 8);
  assert.equal(EXT_SERVICES_VERSION, EXT_HTTP_VERSION);
  assert.equal(EXT_OPENAPI.info.version, '8');
  assert.deepEqual(EXT_SERVICES_SINCE, {
    github: 1, jira: 2, confluence: 2, credentials: 3, issueStatus: 4, githubPeek: 5, connections: 6, person: 8,
  });
  assert.equal(GH_SERVICE_VERSION, 1, 'the stream\'s frames are as they were');
  const fake = async() => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'x-external-services-api': '4', 'content-type': 'application/json' } });
  const client = extServicesClient({ fetch: fake, mint: async() => ({ token: 'minted', expiresAt: Date.now() + 3_600_000 }) });

  // Each call someone's (multi-user P2.4: one that names nobody is refused before it is sent).
  await assert.rejects(client.call('/github/items/o/r/5?peek=1', { what: 'githubPeek', owner: 'bob' }), (e) => e.status === 503 && e.unavailable && /it speaks version 4, and the GitHub store's held items for the events shadow is served from version 5/.test(e.message));
  assert.deepEqual(await client.call('/github/items/o/r/5', { owner: 'bob' }), { ok: true }, 'GitHub\'s other calls still go to a B4b service');
  assert.match(EXT_OPENAPI.paths['/github/items/{owner}/{name}/{num}'].get.summary, /peek=1/);
  assert.ok(EXT_OPENAPI.paths['/github/items/{owner}/{name}/{num}'].get.parameters.some((p) => p.name === 'peek'));
});

// ── dev-api's route, its spec, who-wants-what ────────────────────────────────────────────────

test('GET /automations/events/shadow is served before the event-id route and documented', () => {
  const at = server.indexOf("['GET', /^\\/automations\\/events\\/shadow$/, async(m, url) => shadowAnswer(url), 'p'],");
  const byId = server.indexOf("['GET', /^\\/automations\\/events\\/([a-z]{2}-[0-9a-f]{12})$/");

  assert.ok(at > 0 && at < byId);
  const spec = server.slice(server.indexOf("'/automations/events/shadow': {"), server.indexOf("'/automations/events/{eventId}': {"));

  assert.match(spec, /operationId: 'automationEventsShadow'/);
  for (const word of ['hours', 'since', 'tolerance', 'events', 'matched', 'onlyPoll', 'onlyShadow', 'latency', 'facts', 'never put to an automation']) {
    assert.ok(spec.includes(word), `the spec says ${ word }`);
  }
});

test('dev-api tells the store the kind of what the poll watches, so it need not look it up', async() => {
  const sent = [];
  const githubWanted = built({
    auto: {
      holder: true, state: { github: { items: { a: { repo: 'o/r', number: 9, kind: 'pr', roles: { requested: true } }, b: { repo: 'o/r', number: 3, roles: { assignee: true } } } } },
    },
    workspacesForStatus:    async() => ({ list: [], failed: false }),
    identityOf:             () => ({}),
    wsStatus:               { inputs: {} },
    githubFollow:           { wantedAt: 0, wantedText: '' },
    GITHUB_WANTED_AGAIN_MS: 60_000,
    githubCall:             async(p, o) => sent.push(o.body),
    // A service older than multi-user P2.5's: one store, the whole list.
    extServices:            { speaks: () => false },
  }, `${ slice('async function githubWanted(') }\n${ slice('async function githubWantedSay(') }`, ['githubWanted']).githubWanted;

  await githubWanted();
  assert.deepEqual(sent[0].watch, [{ repo: 'o/r', number: 9, kind: 'pr', roles: { requested: true } }, { repo: 'o/r', number: 3, roles: { assignee: true } }]);
});

// ── What did not move, and the sizes ──────────────────────────────────────────────────────────

test('agents-api and the agent pod\'s hashed files are as they were', () => {
  const file = (name) => crypto.createHash('sha256').update(fs.readFileSync(path.join(here, '..', name))).digest('hex');

  assert.match(read('seed/agent/state-api.mjs'), /^const VERSION = 3;$/m);
  assert.equal(file('seed/agent/boot.sh'), '0111b73f26c4b9c0f379ff25d907ca7594803dd1eacdb4763dfd2e6618eaa111');
  // terminal-tools.sh rolls no pod since 2026-12-07 (agent.ts agentBootVersion); multi-user P3.2 added TOOLS_SHARED to it.
  assert.equal(file('seed/terminal-tools.sh'), 'd3b6170bef3057f336f5b699886651e0be4d7c0544b746a63ab3c2fd0bda8e92');
  assert.equal(file('seed/tmux.conf'), '83dcb71db9ace93ae97854d30091623eb0c4de08c14509f7ad3013e350bc3d31');
});

test('both size budgets hold, and B4c\'s pieces are what dev-api grew by', () => {
  const devSource = devApiSource();
  const extSource = shipped('ext-api.generated.ts', 'EXT_API_SERVER');
  // Since dev-api went behind a loader, its PUT carries the loader and the gzipped server rather than
  // the server itself (tests/dev-api-size.test.mjs), and that is what the budget is about.
  const dev = devApiAsSent();
  const ext = JSON.stringify({ 'server.mjs': extSource, version: '0.0.0' }).length;

  assert.ok(dev < 900_000, `dev-api as the PUT carries it: ${ dev }`);
  assert.ok(ext < 350_000, `external-services-api as the PUT carries it: ${ ext }`);
  for (const name of ['function shadowItemEvents(', 'function shadowCompare(', 'function shadowAnswer(', 'function shadowFrame(']) {
    assert.ok(devSource.includes(name), name);
  }
  assert.ok(extSource.includes('function ghStorePeek('));
  const share = b4cShare(devSource);

  assert.ok(share > 20_000 && share < 34_000, `B4c's pieces: ${ share } bytes`);
  // Step C3's caller gate, C4a's callers' writes and C4b's automation writes came after, measured out as
  // this measures B4c's (tests/c3-share.mjs, tests/c4-share.mjs, tests/c4b-share.mjs).
  const c3 = c3Share(devSource) + C3_SCATTERED + c4Share(devSource) + C4_SCATTERED + c4bShare(devSource) + C4B_SCATTERED + c5Share(devSource) + C5_SCATTERED + step9Share(devSource) + STEP9_SCATTERED + step10Share(devSource) + STEP10_SCATTERED + step11Share(devSource) + STEP11_SCATTERED + step12Share(devSource) + STEP12_SCATTERED + step13Share(devSource) + STEP13_SCATTERED + step14Share(devSource) + STEP14_SCATTERED + step17Share(devSource) + STEP17_SCATTERED + step21Share(devSource) + STEP21_SCATTERED + livedevP0bShare(devSource) + LIVEDEV_P0B_SCATTERED + livedevP1Share(devSource) + LIVEDEV_P1_SCATTERED + livedevP3Share(devSource) + LIVEDEV_P3_SCATTERED + livedevP5aShare(devSource) + LIVEDEV_P5A_SCATTERED + livedevP5bShare(devSource) + LIVEDEV_P5B_SCATTERED + livedevP5cShare(devSource) + LIVEDEV_P5C_SCATTERED + afterP5bShare(devSource) + AFTER_P5B_SCATTERED;

  assert.ok(devSource.length - share - c3 < B4B_DEV_API + B4C_SCATTERED, `dev-api ships at ${ devSource.length }, ${ share } of it B4c's pieces and ${ c3 } C3's`);
});
