// Step B1 of the data-model refactor: external-services-api, which owns GitHub and its token, and
// dev-api consuming it over HTTP (agents/docs/data-model/refactor-plan.md, step B).
//
// What is pinned here:
//   - the GitHub store's behaviour in its new home, run whole against a fake GitHub: parts and their
//     ETags, revalidation, the clock, the feeds, detail reads, writes, who wants what, the disk, the
//     status, and the change stream it publishes;
//   - who may call it (a TokenReview of the caller's ServiceAccount token, for this audience, of an
//     allowed account), and that no route answers with a token;
//   - dev-api's client and its following of the stream, against a fake external-services-api;
//   - the hub topics dev-api publishes from the stream, which keep the shapes and the paths pages
//     watched when the store was in dev-api;
//   - the install bodies, and both size budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { githubService, ghApiPath, GH_SERVICE_VERSION } from '../ext-api/github-service.mjs';
import { callerAuth, callerAuthToken, CALLER_AUTH_AUDIENCE, CALLER_AUTH_ALLOWED } from '../ext-api/caller-auth.mjs';
import { extHttpHandler, extHttpOwner, extHttpRoutes, EXT_HTTP_VERSION } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { callCounter } from '../call-counter.mjs';
import { itemSummary, newItem } from '../ext-api/github-store.mjs';
import {
  extServicesClient, extServicesRetry, extServicesFrames, EXT_SERVICES_URL, EXT_SERVICES_VERSION, EXT_SERVICES_AUDIENCE, EXT_SERVICES_PATIENCE_MS,
  EXT_SERVICES_RETRY_MS, EXT_SERVICES_RETRY_MAX_MS,
} from '../dev-api/external-services.mjs';
import { extApiObjects, EXT_API_NAME, EXT_API_PORT } from '../ext-api-install.mjs';
import { identityOf } from '../workspace-identity.mjs';

import { b4bShare, B4B_SCATTERED } from './b4b-share.mjs';
import { b4cShare, B4C_SCATTERED } from './b4c-share.mjs';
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

/** One top-level function of dev-api's source, from its first line to the `}` that closes it. */
function slice(head) {
  const start = server.indexOf(head);

  assert.ok(start >= 0, `server.mjs has ${ head }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

function built(stubs, code, name) {
  const names = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...names, `${ code }\nreturn ${ name };`)(...names.map((n) => stubs[n]));
}

const shipped = (file, name) => {
  const text = read(file);
  const line = text.split('\n').find((l) => l.startsWith(`export const ${ name } = `));

  return JSON.parse(line.slice(`export const ${ name } = `.length).replace(/;\s*$/, ''));
};

// ── A fake GitHub ─────────────────────────────────────────────────────────────────────────────
//
// One repository, o/r, with one pull request, #5: its eight REST parts each with an ETag, a clock
// for GraphQL, an event feed, a review to post. Each call is recorded with whose token it carried -
// by name, so no test needs to print a token to say so.

const TOKENS = { alice: 'ghp_alice_DO_NOT_PRINT_0001', bob: 'ghp_bob_DO_NOT_PRINT_00002' };
const b64 = (s) => Buffer.from(s).toString('base64');
const stores = (names) => ({ items: names.map((n) => ({ metadata: { name: `dev-secrets-${ n }` }, data: { GH_TOKEN: b64(TOKENS[n]) } })) });

function fakeGithub() {
  const calls = [];
  const gh = {
    meta: {
      number: 5, title: 'Fix it', body: '', html_url: 'https://github.com/o/r/pull/5', user: { login: 'dev' }, state: 'open', draft: false, base: { ref: 'main' },
      head: { ref: 'fix', sha: 'abc', repo: { full_name: 'o/r' } }, additions: 1, deletions: 0, changed_files: 1, requested_reviewers: [{ login: 'alice' }],
      requested_teams: [], merged: false, mergeable: true, mergeable_state: 'clean', labels: [], assignees: [], updated_at: '2026-11-14T10:00:00Z',
    },
    files:      [{ filename: 'a.js', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1 @@' }],
    comments:   [],
    discussion: [],
    reviews:    [],
    commits:    [{ sha: 'abc', commit: { message: 'Fix it', author: { name: 'dev' }, committer: { date: '2026-11-14T10:00:00Z' } }, author: { login: 'dev' } }],
    checkRuns:  { check_runs: [] },
    status:     { statuses: [] },
    clock:      { updatedAt: '2026-11-14T10:00:00Z', state: 'OPEN', head: 'abc', checks: 'SUCCESS' },
    events:     [],
  };
  const tag = (text) => `"${ crypto.createHash('sha1').update(text).digest('hex').slice(0, 12) }"`;
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const whose = (auth) => Object.entries(TOKENS).find(([, t]) => auth === `Bearer ${ t }`)?.[0] || (auth ? 'unknown' : 'none');

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const call = {
      method, path: `${ u.pathname }${ u.search }`, who: whose(headers.authorization), etag: headers['if-none-match'] || '', status: 0,
    };
    const answer = (response) => {
      call.status = response.status;

      return response;
    };

    calls.push(call);
    const conditional = (value, extra = {}) => {
      const text = JSON.stringify(value);
      const etag = tag(text);

      if (call.etag === etag) {
        return answer(new Response(null, { status: 304, headers: { etag } }));
      }

      return answer(new Response(text, {
        status: 200, headers: {
          'content-type': 'application/json', etag, 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': '1800000000', ...extra,
        },
      }));
    };

    if (u.pathname === '/graphql') {
      const { query } = JSON.parse(init.body);
      const data = {};

      if (query.includes('rateLimit')) {
        data.rateLimit = { remaining: 4900, resetAt: '2026-11-14T11:00:00Z' };
      }
      for (const m of query.matchAll(/(c\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ issueOrPullRequest\(number: (\d+)\)/g)) {
        data[m[1]] = {
          issueOrPullRequest: m[4] === '5' ? {
            __typename: 'PullRequest', updatedAt: gh.clock.updatedAt, state: gh.clock.state, headRefOid: gh.clock.head, commits: { nodes: [{ commit: { statusCheckRollup: { state: gh.clock.checks } } }] },
          } : null,
        };
      }
      if (!Object.keys(data).length) {
        data.viewer = { login: call.who };
      }

      return answer(json(200, { data }, { 'x-ratelimit-remaining': '4321', 'x-ratelimit-reset': '1800000000' }));
    }
    const p = u.pathname;
    const parts = {
      '/repos/o/r/pulls/5':                gh.meta,
      '/repos/o/r/pulls/5/files':          gh.files,
      '/repos/o/r/pulls/5/comments':       gh.comments,
      '/repos/o/r/issues/5/comments':      gh.discussion,
      '/repos/o/r/pulls/5/reviews':        gh.reviews,
      '/repos/o/r/pulls/5/commits':        gh.commits,
      '/repos/o/r/commits/abc/check-runs': gh.checkRuns,
      '/repos/o/r/commits/abc/status':     gh.status,
    };

    if (method === 'GET' && parts[p]) {
      return conditional(parts[p]);
    }
    if (p === '/user') {
      return answer(json(200, { login: call.who }));
    }
    if (p === '/repos/o/r/events') {
      return conditional(gh.events, { 'x-poll-interval': '60' });
    }
    if (method === 'POST' && p === '/repos/o/r/pulls/5/reviews') {
      const body = JSON.parse(init.body);

      return answer(json(200, {
        id: 77, user: { login: call.who }, state: body.event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : 'COMMENTED', submitted_at: '2026-11-14T10:05:00Z',
      }));
    }
    // A GitHub that says back what it was sent: the guard against a token in an answer.
    if (p === '/repos/o/r/echo') {
      return answer(json(200, { sent: headers.authorization }));
    }
    if (p === '/repos/o/r/tarball/abc') {
      return answer(new Response(Buffer.from('TARBYTES'), { status: 200, headers: { 'content-type': 'application/x-gzip' } }));
    }

    return answer(json(404, { message: `Not Found: ${ method } ${ p }` }));
  }

  return { fetch, calls, gh };
}

/** One person's store, as ext-api's server.mjs reads it by name since multi-user phase 2 (person-store.mjs). */
const storeOf = (names) => async(owner) => stores(names).items.find((s) => s.metadata.name === `dev-secrets-${ owner }`) || null;

/** A GitHub service as server.mjs makes one per person since multi-user phase 2: its loops act as `owner`. */
function made({
  gh = fakeGithub(), names = ['alice'], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-store-')), owner = names[0], asking,
} = {}) {
  const ctx = { current: {} };
  const svc = githubService({
    fetch: gh.fetch, store: storeOf(names), asking: asking || (() => ({ owner, ...ctx.current })), fs, path, dir,
  });

  return {
    svc, gh, dir, ctx,
  };
}

/** Until no read is under way or due: the store's reads are started from setImmediate. */
async function settle(svc) {
  for (let i = 0; i < 400; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    const items = [...svc.state.items.values()];

    if (!svc.state.draining && items.every((item) => !item.inflight && (!item.dirty || item.retryAt > Date.now()))) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('the store did not settle');
}

const WANTED = { items: [{ repo: 'o/r', number: 5, kind: 'pr', workspace: 'lte-pr-5' }], watch: [{ repo: 'o/r', number: 5, roles: { requested: true } }] };
const restCalls = (gh, part) => gh.calls.filter((c) => c.method === 'GET' && c.path.startsWith(part));

// ── The store, in its new home ────────────────────────────────────────────────────────────────

test('a detail read puts a pull request together from its parts and keeps it on disk, and a new process loads it', async() => {
  const { svc, dir } = made();
  const answer = await svc.detail('o/r', 5, 'pr');

  assert.deepEqual(Object.keys(answer), ['key', 'repo', 'number', 'kind', 'rev', 'gen', 'checkedAt', 'changedAt', 'error', 'detail'], 'the shape GET /github/items/{o}/{r}/{n} always had');
  assert.equal(answer.kind, 'pr');
  assert.equal(answer.rev, 1);
  assert.equal(answer.detail.meta.title, 'Fix it');
  assert.deepEqual(answer.detail.meta.reviewers, ['alice']);
  assert.ok(fs.existsSync(path.join(dir, 'o__r__5.json')), 'saved where dev-api saved it, by the same name');

  const again = made({ dir });
  const listed = again.svc.list();

  assert.equal(listed.items.length, 1, 'held from the disk, as if a page had asked');
  assert.equal(listed.items[0].rev, 1);
  assert.equal(listed.items[0].title, 'Fix it');
  assert.equal(listed.items[0].gen, answer.gen, 'the same gen across a restart');
});

test('revalidation sends each part\'s ETag; unchanged parts answer 304 and the rev stays', async() => {
  const { svc, gh } = made();

  await svc.detail('o/r', 5, 'pr');
  const before = gh.calls.length;

  // Due for revalidation: since step B4a an open item is, an hour after its last whole read.
  svc.state.items.get('o/r#5').fullAt = 0;
  svc.wanted(WANTED);
  await svc.tick();
  await settle(svc);
  const reads = gh.calls.slice(before).filter((c) => c.path.startsWith('/repos/o/r/pulls/5') || c.path.startsWith('/repos/o/r/commits/abc') || c.path.startsWith('/repos/o/r/issues/5'));

  assert.ok(reads.length >= 8, 'every part read again');
  assert.ok(reads.every((c) => c.etag && c.status === 304), 'each with its ETag, each a 304');
  assert.equal(svc.list().items[0].rev, 1);
});

test('a part that changed moves the rev, and the stream says so with the item\'s line and workspaces', async() => {
  const { svc, gh } = made();
  const frames = [];

  svc.wanted(WANTED);
  await svc.tick();
  await settle(svc);
  const close = svc.stream((frame) => frames.push(frame));

  gh.gh.meta.title = 'Fix it properly';
  await svc.refresh([{ repo: 'o/r', number: 5 }]);
  close();

  assert.equal(frames[0].kind, 'full');
  const moved = frames.find((f) => f.kind === 'item' && f.moved);

  assert.ok(moved, 'an item frame');
  assert.equal(moved.version, GH_SERVICE_VERSION);
  assert.equal(moved.gen, svc.state.gen);
  assert.equal(moved.rev, svc.state.rev, 'the store\'s rev');
  assert.equal(moved.why, 'refresh');
  assert.equal(moved.item.title, 'Fix it properly');
  assert.equal(moved.item.rev, 2);
  assert.deepEqual(moved.item.workspaces, ['lte-pr-5']);
  assert.deepEqual(moved.item.watch, { requested: true });
});

test('the clock: an item whose clock moved is read, one whose clock did not is not', async() => {
  const { svc, gh } = made();

  svc.wanted(WANTED);
  await svc.tick();
  await settle(svc);
  assert.ok(gh.calls.some((c) => c.path === '/graphql'), 'the clock was read');
  assert.equal(svc.state.graphRate.remaining, 4900, 'the rate the clock query asks for, kept');
  assert.equal(svc.state.headerRate.remaining, 4321, 'and the headers\' rate');

  const metaReads = restCalls(gh, '/repos/o/r/pulls/5?').length + restCalls(gh, '/repos/o/r/pulls/5').filter((c) => c.path === '/repos/o/r/pulls/5').length;

  svc.state.clock.nextAt = 0;
  await svc.tick();
  await settle(svc);
  assert.equal(restCalls(gh, '/repos/o/r/pulls/5').filter((c) => c.path === '/repos/o/r/pulls/5').length + restCalls(gh, '/repos/o/r/pulls/5?').length, metaReads, 'a still clock reads nothing');

  // Since step B4a a moved clock reads the parts it moved: a rollup that moved is the checks alone.
  const checkReads = restCalls(gh, '/repos/o/r/commits/abc/check-runs').length;

  gh.gh.clock.checks = 'FAILURE';
  svc.state.clock.nextAt = 0;
  await svc.tick();
  await settle(svc);
  assert.ok(restCalls(gh, '/repos/o/r/commits/abc/check-runs').length > checkReads, 'a moved clock reads the item');
  assert.equal(restCalls(gh, '/repos/o/r/pulls/5').filter((c) => c.path === '/repos/o/r/pulls/5').length, metaReads, 'and only what moved');
});

test('the feed: what it names is read, what concerns the viewer is streamed, and a quiet feed is a 304', async() => {
  const { svc, gh } = made();
  const frames = [];

  svc.wanted(WANTED);
  await svc.tick();
  await settle(svc);
  assert.equal(svc.state.feeds.get('o/r').at > 0, true, 'the feed was read');
  const close = svc.stream((frame) => frames.push(frame));

  gh.gh.events = [
    { id: '102', type: 'PullRequestEvent', payload: { action: 'review_requested', number: 9, requested_reviewer: { login: 'alice' } } },
    { id: '101', type: 'IssueCommentEvent', payload: { issue: { number: 5 } } },
  ];
  // The first read of a feed reports nothing: it all happened before anybody listened.
  svc.state.feeds.get('o/r').nextAt = 0;
  gh.gh.events.push({ id: '100', type: 'WatchEvent', payload: {} });
  await svc.tick();
  await settle(svc);
  assert.equal(svc.state.feeds.get('o/r').newest, '102');
  assert.equal(svc.state.feeds.get('o/r').moved, 0, 'what happened before anybody listened moves nothing');

  gh.gh.events.unshift({ id: '103', type: 'IssueCommentEvent', payload: { issue: { number: 5 } } }, { id: '104', type: 'PullRequestEvent', payload: { action: 'review_requested', number: 9, requested_reviewer: { login: 'alice' } } });
  gh.gh.events.sort((a, b) => Number(b.id) - Number(a.id));
  svc.state.feeds.get('o/r').nextAt = 0;
  await svc.tick();
  await settle(svc);
  assert.ok(svc.state.feeds.get('o/r').moved >= 1, 'the item it named was marked');
  assert.ok(frames.some((f) => f.kind === 'concerns' && f.repo === 'o/r'), 'a review asked of the viewer is told, so the events poll looks now');

  const before = gh.calls.length;

  svc.state.feeds.get('o/r').nextAt = 0;
  await svc.tick();
  const feedRead = gh.calls.slice(before).find((c) => c.path.startsWith('/repos/o/r/events'));

  assert.equal(feedRead.status, 304, 'with its ETag, a quiet feed costs nothing');
  close();
});

test('who wants what is dev-api\'s word: held with its workspaces, let go with its file when nobody wants it, and nothing let go before dev-api has said', async() => {
  const { svc, dir } = made();
  const frames = [];

  svc.stream((frame) => frames.push(frame));
  svc.wanted(WANTED);
  await svc.tick();
  await settle(svc);
  assert.deepEqual(svc.list().items[0].workspaces, ['lte-pr-5']);
  assert.ok(fs.existsSync(path.join(dir, 'o__r__5.json')));

  // A new process over the same disk, told nothing yet, lets nothing go.
  const fresh = made({ dir });

  await fresh.svc.tick();
  assert.equal(fresh.svc.list().items.length, 1);

  svc.wanted({ items: [], watch: [] });
  await svc.tick();
  assert.equal(svc.list().items.length, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'o__r__5.json')), 'its file goes with it');
  assert.ok(frames.some((f) => f.kind === 'list' && f.gone.includes('o/r#5')), 'and the stream says it went');
  assert.match(String(svc.status().wanted.at), /^\d{4}-/);
});

test('a mark reads again only what is held', async() => {
  const { svc } = made();

  svc.wanted(WANTED);
  await svc.tick();
  await settle(svc);
  assert.deepEqual(svc.mark({ items: [{ repo: 'o/r', number: 5 }, { repo: 'o/r', number: 99 }], why: 'events-poll' }), { marked: 1 });
  assert.ok(!svc.state.items.has('o/r#99'), 'a search mentioning an item does not take it on');
  await settle(svc);
});

test('a write goes onto the item at once and is streamed; one off the list is refused', async() => {
  const { svc, gh, ctx } = made({ names: ['alice', 'bob'] });
  const frames = [];

  gh.gh.meta.requested_reviewers = [{ login: 'bob' }];
  svc.wanted(WANTED);
  await svc.tick();
  await settle(svc);
  svc.stream((frame) => frames.push(frame));

  ctx.current = { owner: 'bob' };
  const done = await svc.write({ method: 'POST', path: '/repos/o/r/pulls/5/reviews', body: { event: 'REQUEST_CHANGES', body: 'Not yet' } });
  const posted = gh.calls.find((c) => c.method === 'POST' && c.path === '/repos/o/r/pulls/5/reviews');

  assert.equal(posted.who, 'bob', 'made with the caller\'s token');
  assert.equal(done.answer.id, 77);
  assert.equal(done.item.changed, true);
  assert.equal(svc.list().items[0].rev, done.item.rev);
  const frame = frames.find((f) => f.kind === 'item' && f.why === 'write');

  assert.ok(frame?.moved, 'streamed as a move');
  assert.deepEqual(frame.item.reviewers, [], 'the review answered the request for one');

  await assert.rejects(svc.write({ method: 'DELETE', path: '/repos/o/r' }), (e) => e.status === 403);
});

test('a read that fails is streamed with its error, not as a move', async() => {
  const { svc } = made();
  const frames = [];

  svc.stream((frame) => frames.push(frame));
  await assert.rejects(svc.detail('o/r', 6, 'pr'), (e) => e.status === 404);
  const frame = frames.find((f) => f.kind === 'item' && f.item.key === 'o/r#6');

  assert.equal(frame.moved, false);
  assert.equal(frame.why, 'error');
  assert.match(frame.item.error, /404/);
});

test('the status says what the loops are doing', async() => {
  const { svc } = made();

  svc.wanted(WANTED);
  await svc.tick();
  await settle(svc);
  const status = svc.status();

  for (const key of ['running', 'rev', 'items', 'reading', 'waiting', 'failing', 'reads', 'changes', 'clock', 'feeds', 'revalidated', 'rate', 'recent', 'wanted']) {
    assert.ok(key in status, key);
  }
  assert.equal(status.running, true);
  assert.equal(status.wanted.items, 1);
  assert.ok(status.feeds['o/r']);
  svc.stop();
  assert.equal(svc.status().running, false);
});

test('the stream: a full frame of every held line first, then each move, until it is closed', async() => {
  const { svc } = made();

  svc.wanted(WANTED);
  await svc.tick();
  await settle(svc);
  const frames = [];
  const close = svc.stream((frame) => frames.push(frame));

  assert.deepEqual(Object.keys(frames[0]).sort(), ['at', 'gen', 'items', 'kind', 'rev', 'version'].sort());
  assert.deepEqual(frames[0].items, svc.list().items);
  close();
  await svc.refresh([{ repo: 'o/r', number: 5 }]);
  assert.equal(frames.length, 1, 'nothing after it is closed');
});

// ── Tokens: per caller, and never in an answer ────────────────────────────────────────────────

test('a call is made with the token of the person it names; a call naming nobody reads no store (multi-user phase 2, S18)', async() => {
  const read = [];
  const { svc, gh, ctx } = made({
    names: ['alice', 'bob'], owner: '', asking: () => ctx.current,
  });
  const store = storeOf(['alice', 'bob']);

  ctx.current = { owner: 'bob' };
  assert.equal((await svc.rest({ path: '/user' })).body.login, 'bob');
  ctx.current = { owner: 'alice', secretOwner: 'bob' };
  assert.equal((await svc.rest({ path: '/user' })).body.login, 'alice', 'dev-api\'s DEV_SECRET_OWNER chooses nothing');
  ctx.current = { secretOwner: 'alice' };
  const before = gh.calls.length;

  await assert.rejects(svc.rest({ path: '/user' }), (e) => e.status === 503);
  assert.equal(await svc.viewer(), '', 'nobody\'s viewer is nobody');
  assert.equal(gh.calls.length, before, 'no call goes out for nobody');
  assert.ok(gh.calls.every((c) => c.who !== 'unknown'));

  const counted = githubService({
    fetch: gh.fetch, store: async(owner, fresh) => (read.push(owner), store(owner, fresh)), asking: () => ({}), fs, path, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'gh-store-')),
  });

  assert.equal(await counted.token(), '');
  assert.deepEqual(read, [], 'no store is read for nobody');
});

test('a path that is not a GitHub API path is refused', () => {
  for (const bad of ['', 'repos/o/r', '//evil.example/x', '/\\evil', '/repos/o/r x', `/${ 'a'.repeat(2001) }`]) {
    assert.throws(() => ghApiPath(bad), (e) => e.status === 400, JSON.stringify(bad.slice(0, 20)));
  }
  assert.equal(ghApiPath('/repos/o/r/pulls/5?per_page=100'), '/repos/o/r/pulls/5?per_page=100');
});

/** The HTTP handler on a port, with a gate that lets `Bearer good` in. */
async function listening(svc, als, { auth } = {}) {
  const gate = auth || {
    check:  async(header) => (header === 'Bearer good' ? { ok: true, user: 'system:serviceaccount:dev-system:dev-api' } : { ok: false, status: 401, reason: 'Who are you?' }),
    report: () => ({ audience: CALLER_AUTH_AUDIENCE }),
  };
  const srv = http.createServer(extHttpHandler({
    service: svc, auth: gate, calls: callCounter(), asking: als, openapi: EXT_OPENAPI,
  }));

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${ srv.address().port }`, close: () => new Promise((resolve) => srv.close(resolve)) };
}

function concrete(spec) {
  // `{key}`, `{id}` and `{pageId}` are step B2's: a Jira issue key, an attachment's id, a Confluence page's.
  return spec.replace('{owner}', 'o').replace('{name}', 'r').replace('{num}', '5').replace('{checkId}', '42')
    .replace('{key}', 'SURE-1').replace('{id}', '7').replace('{pageId}', '7');
}

test('no route answers with a token: every documented route, and a GitHub that says one back is withheld', async() => {
  const als = new AsyncLocalStorage();
  const { svc } = made({ names: ['alice', 'bob'], asking: () => als.getStore() || {} });
  const at = await listening(svc, als);
  const bodies = {
    '/github/write':   { method: 'POST', path: '/repos/o/r/pulls/5/reviews', body: { event: 'COMMENT', body: 'ok' } },
    '/github/refresh': { items: [{ repo: 'o/r', number: 5 }] },
    '/github/wanted':  WANTED,
    '/github/mark':    { items: [{ repo: 'o/r', number: 5 }] },
    '/github/rest':    { method: 'GET', path: '/repos/o/r/pulls/5' },
    '/github/graphql': { query: 'query { viewer { login } }' },
  };
  const seen = [];

  try {
    for (const [spec, ops] of Object.entries(EXT_OPENAPI.paths)) {
      for (const verb of Object.keys(ops)) {
        let target = concrete(spec);

        if (target === '/github/raw') {
          target += `?path=${ encodeURIComponent('/repos/o/r/tarball/abc') }`;
        }
        if (target === '/github/stream') {
          continue;
        }
        for (const owner of ['bob', '', 'alice']) {
          const resp = await fetch(`${ at.url }${ target }`, {
            method:  verb.toUpperCase(),
            headers: {
              authorization: 'Bearer good', 'x-dev-owner': owner, 'content-type': 'application/json',
            },
            ...(verb === 'get' ? {} : { body: JSON.stringify(bodies[spec] || {}) }),
          });

          seen.push(`${ resp.status } ${ JSON.stringify([...resp.headers]) } ${ await resp.text() }`);
        }
      }
    }
    // The stream: its first frame.
    const stream = await fetch(`${ at.url }/github/stream`, { headers: { authorization: 'Bearer good', 'x-dev-owner': 'bob' } });
    const reader = stream.body.getReader();
    const first = await reader.read();

    seen.push(new TextDecoder().decode(first.value));
    await reader.cancel();

    // A GitHub that echoes what it was sent: the answer is withheld rather than sent.
    const echo = await fetch(`${ at.url }/github/rest`, {
      method: 'POST', headers: { authorization: 'Bearer good', 'x-dev-owner': 'bob' }, body: JSON.stringify({ path: '/repos/o/r/echo' }),
    });
    const echoed = await echo.text();

    seen.push(echoed);
    assert.equal(echo.status, 500);
    assert.match(echoed, /withheld/);
  } finally {
    await at.close();
  }
  const all = seen.join('\n');

  assert.ok(seen.length > 40, `${ seen.length } answers read`);
  for (const [who, token] of Object.entries(TOKENS)) {
    assert.ok(!all.includes(token), `${ who }'s token appeared in an answer`);
    assert.ok(!all.includes(b64(token)), `${ who }'s token appeared base64'd in an answer`);
  }
});

test('the raw route passes GitHub\'s body on, and GitHub\'s refusal as a 502 with its status', async() => {
  const als = new AsyncLocalStorage();
  const { svc } = made({ asking: () => als.getStore() || {} });
  const at = await listening(svc, als);

  try {
    const ok = await fetch(`${ at.url }/github/raw?path=${ encodeURIComponent('/repos/o/r/tarball/abc') }&accept=application/vnd.github%2Bjson`, { headers: { authorization: 'Bearer good', 'x-dev-owner': 'alice' } });

    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('x-github-status'), '200');
    assert.equal(ok.headers.get('content-type'), 'application/x-gzip');
    assert.equal(await ok.text(), 'TARBYTES');

    const refused = await fetch(`${ at.url }/github/raw?path=${ encodeURIComponent('/repos/o/r/nothing') }`, { headers: { authorization: 'Bearer good', 'x-dev-owner': 'alice' } });

    assert.equal(refused.status, 502);
    assert.equal((await refused.json()).status, 404);
  } finally {
    await at.close();
  }
});

// ── Who may call ──────────────────────────────────────────────────────────────────────────────

const DEV_API_ACCOUNT = 'system:serviceaccount:dev-system:dev-api';

function gate(answers) {
  const asked = [];
  const clock = { now: 0 };
  const auth = callerAuth({
    review: async(token, audience) => {
      asked.push({ token, audience });
      const answer = answers[token];

      if (answer instanceof Error) {
        throw answer;
      }

      return answer || { authenticated: false };
    },
    hash: (token) => crypto.createHash('sha256').update(token).digest('hex'),
    now:  () => clock.now,
  });

  return { auth, asked, clock };
}

test('a caller is let in only with a token the apiserver vouches for, for this audience, of an allowed account', async() => {
  const { auth, asked } = gate({
    dev:      { authenticated: true, user: { username: DEV_API_ACCOUNT }, audiences: [CALLER_AUTH_AUDIENCE] },
    other:    { authenticated: true, user: { username: 'system:serviceaccount:dev-agents:barn-extension' }, audiences: [CALLER_AUTH_AUDIENCE] },
    apiToken: { authenticated: true, user: { username: DEV_API_ACCOUNT }, audiences: ['https://kubernetes.default.svc.cluster.local'] },
    forged:   { authenticated: false, error: 'invalid bearer token' },
  });

  assert.deepEqual(await auth.check('Bearer dev'), { ok: true, user: DEV_API_ACCOUNT });
  assert.equal((await auth.check('')).status, 401, 'no token');
  assert.equal((await auth.check('Basic dev')).status, 401, 'not a bearer');
  assert.equal((await auth.check('Bearer forged')).status, 401, 'one the apiserver does not vouch for');
  assert.equal((await auth.check('Bearer apiToken')).status, 401, 'dev-api\'s own apiserver token is not a token for this service');
  const refused = await auth.check('Bearer other');

  assert.equal(refused.status, 403, 'an account not on the list');
  assert.match(refused.reason, /barn-extension may not call this service/);
  assert.ok(asked.every((a) => a.audience === CALLER_AUTH_AUDIENCE), 'every review names the audience');
  assert.deepEqual(CALLER_AUTH_ALLOWED, [DEV_API_ACCOUNT], 'dev-api\'s account, and only it: since step B3 a workspace\'s own account is let in beside the list, for its credentials alone');
  assert.equal(auth.report().lastRefusal.status, 403);
  assert.deepEqual(auth.report().allowed, CALLER_AUTH_ALLOWED);
  assert.equal(auth.report().admitted, 1);
  assert.ok(!JSON.stringify(auth.report()).includes('Bearer'), 'the report holds no token');
});

test('a review is held a minute and a refusal ten seconds, keyed by a hash; an apiserver that cannot answer is a 503 and not remembered', async() => {
  const { auth, asked, clock } = gate({
    dev:  { authenticated: true, user: { username: DEV_API_ACCOUNT }, audiences: [CALLER_AUTH_AUDIENCE] },
    nope: { authenticated: false },
    down: new Error('connect ECONNREFUSED'),
  });

  await auth.check('Bearer dev');
  await auth.check('Bearer dev');
  clock.now = 59_000;
  await auth.check('Bearer dev');
  assert.equal(asked.filter((a) => a.token === 'dev').length, 1);
  clock.now = 61_000;
  await auth.check('Bearer dev');
  assert.equal(asked.filter((a) => a.token === 'dev').length, 2);

  await auth.check('Bearer nope');
  clock.now += 9_000;
  await auth.check('Bearer nope');
  assert.equal(asked.filter((a) => a.token === 'nope').length, 1);
  clock.now += 2_000;
  await auth.check('Bearer nope');
  assert.equal(asked.filter((a) => a.token === 'nope').length, 2);

  assert.equal((await auth.check('Bearer down')).status, 503);
  await auth.check('Bearer down');
  assert.equal(asked.filter((a) => a.token === 'down').length, 2);
  assert.equal(callerAuthToken('Bearer  abc '), 'abc');
});

test('over HTTP: only the health check and the spec answer without a token, and a refusal says why', async() => {
  const als = new AsyncLocalStorage();
  const { svc } = made({ asking: () => als.getStore() || {} });
  const { auth } = gate({ dev: { authenticated: true, user: { username: DEV_API_ACCOUNT }, audiences: [CALLER_AUTH_AUDIENCE] } });
  const at = await listening(svc, als, { auth });

  try {
    const health = await fetch(`${ at.url }/`);

    assert.equal(health.status, 200);
    // The service's version, which step B2 moved to 2; GitHub's frames keep GH_SERVICE_VERSION.
    assert.equal(health.headers.get('x-external-services-api'), String(EXT_HTTP_VERSION));
    assert.equal((await fetch(`${ at.url }/openapi.json`)).status, 200);
    for (const p of ['/github/items', '/github/status', '/system/calls', '/github/viewer', '/github/stream']) {
      const resp = await fetch(`${ at.url }${ p }`);

      assert.equal(resp.status, 401, p);
      assert.equal(resp.headers.get('x-caller-refused'), '1', 'marked as the caller refused, not GitHub');
      assert.match((await resp.json()).error, /ServiceAccount token/);
    }
    const allowed = await fetch(`${ at.url }/github/items`, { headers: { authorization: 'Bearer dev', 'x-dev-owner': 'alice' } });

    assert.equal(allowed.status, 200);
    assert.deepEqual(await allowed.json(), { rev: 0, items: [] });
    // Since version 8 (multi-user phase 2, S18) an allowed caller still names a person, or nothing is read for it.
    const nobody = await fetch(`${ at.url }/github/items`, { headers: { authorization: 'Bearer dev' } });

    assert.equal(nobody.status, 400);
    assert.equal((await nobody.json()).noPerson, true);
  } finally {
    await at.close();
  }
});

test('the owner headers are believed only as names', () => {
  assert.equal(extHttpOwner('alice'), 'alice');
  assert.equal(extHttpOwner('dev-secrets-alice'), 'dev-secrets-alice');
  for (const bad of ['', 'Alice', '../x', 'a b', 'a/b', '-a']) {
    assert.equal(extHttpOwner(bad), '', bad);
  }
});

// ── dev-api's client, against a fake external-services-api ───────────────────────────────────

/** A fake service: `respond(req, body)` answers; every request is kept. */
async function fakeService(respond) {
  const seen = [];
  const srv = http.createServer(async(req, res) => {
    let body = '';

    for await (const chunk of req) {
      body += chunk;
    }
    seen.push({
      method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : undefined,
    });
    await respond(req, res, seen.length);
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${ srv.address().port }`, seen, close: () => new Promise((resolve) => srv.close(resolve)) };
}

/** An address nothing listens on: a port just let go. */
async function closedPort() {
  const srv = http.createServer();

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();

  await new Promise((resolve) => srv.close(resolve));

  return `http://127.0.0.1:${ port }`;
}

const answerJson = (res, status, body, version = EXT_SERVICES_VERSION, extra = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...(version ? { 'x-external-services-api': String(version) } : {}), ...extra });
  res.end(JSON.stringify(body));
};

function clientOf(url, extra = {}) {
  const clock = { now: 1_000_000 };
  const minted = [];
  const client = extServicesClient({
    url,
    fetch:       globalThis.fetch,
    mint:        async() => {
      minted.push(clock.now);

      return { token: `minted-${ minted.length }`, expiresAt: clock.now + 3_600_000 };
    },
    now:         () => clock.now,
    sleep:       async(ms) => {
      clock.now += ms;
    },
    ...extra,
  });
  // Multi-user P2.4: a call that names nobody is refused before it is sent, and these tests are about the transport,
  // so each call here is someone's unless it says whose.
  const someone = (fn) => (p, options = {}) => fn(p, { owner: 'bob', ...options });

  return {
    client: {
      ...client, call: someone(client.call), raw: someone(client.raw),
    },
    clock,
    minted,
  };
}

test('a call carries a token minted for the service and whose request it is; a token is minted again before it ends', async() => {
  const svc = await fakeService((req, res) => answerJson(res, 200, { ok: true }));
  const { client, clock, minted } = clientOf(svc.url);

  try {
    assert.deepEqual(await client.call('/github/items', { owner: 'bob' }), { ok: true });
    await client.call('/github/rest', { method: 'POST', body: { path: '/user' } });
    const [first, second] = svc.seen;

    assert.equal(first.headers.authorization, 'Bearer minted-1');
    assert.equal(first.headers['x-dev-owner'], 'bob');
    // Since R2 (P2.15, I5) no call names a standing owner: the request's person is the only one it carries.
    assert.equal('x-dev-secret-owner' in first.headers, false);
    assert.equal(second.headers['x-dev-owner'], 'bob');
    assert.deepEqual(second.body, { path: '/user' });
    assert.equal(minted.length, 1, 'one token for both');

    clock.now += 3_600_000 - 9 * 60_000;
    await client.call('/github/items');
    assert.equal(minted.length, 2, 'minted again ten minutes before the last one ends');
    assert.equal(svc.seen[2].headers.authorization, 'Bearer minted-2');
    assert.ok(!JSON.stringify(client.report()).includes('minted-'), 'the report holds no token');
  } finally {
    await svc.close();
  }
});

test('the service not answering is a 503 marked unavailable, waited out by a patient caller and nobody else', async() => {
  // Two answers from something that is not the service - an endpoint not ready - then the service.
  const svc = await fakeService((req, res, n) => (n <= 2 ? answerJson(res, 503, { error: 'no endpoints' }, 0) : answerJson(res, 200, { login: 'alice' })));
  const { client, clock } = clientOf(svc.url);

  try {
    await assert.rejects(client.call('/github/viewer'), (e) => e.status === 503 && e.unavailable === true && /not answering/.test(e.message));
    assert.equal(client.waiting(), true, 'in the window');
    assert.equal(client.report().reachable, false);
    assert.deepEqual(await client.call('/github/viewer', { patient: true }), { login: 'alice' });
    assert.equal(client.waiting(), false);
    assert.equal(client.report().reachable, true);
    assert.ok(clock.now > 1_000_000, 'the patient call slept between its asks');
  } finally {
    await svc.close();
  }

  const nobody = clientOf(await closedPort());

  await assert.rejects(nobody.client.call('/github/items'), (e) => e.unavailable && /ECONNREFUSED/.test(e.message));
  nobody.clock.now += EXT_SERVICES_PATIENCE_MS + 1;
  assert.equal(nobody.client.waiting(), false, 'past the window, a failure like any other');
  await assert.rejects(nobody.client.call('/github/items', { patient: true }), (e) => e.unavailable);
});

test('an older service, a refused token and a token that cannot be minted are unavailable; a refusal drops the token', async() => {
  // A B1 service: older than Jira (2) and the credentials (3), and still GitHub's.
  const old = await fakeService((req, res) => answerJson(res, 200, {}, 1));
  const refusing = await fakeService((req, res, n) => (n === 1
    ? answerJson(res, 401, { error: 'The apiserver does not vouch for that token' }, EXT_SERVICES_VERSION, { 'x-caller-refused': '1' })
    : answerJson(res, 200, { ok: n })));

  try {
    // Since step B2 an older service is unavailable for what it does not serve - Jira, from a B1
    // service - and still answers GitHub's calls: tests/refactor-stepB2.test.mjs has the rest.
    if (EXT_SERVICES_VERSION > 1) {
      await assert.rejects(clientOf(old.url).client.call('/x', { what: 'jira' }), (e) => e.unavailable && /speaks version/.test(e.message));
      assert.deepEqual(await clientOf(old.url).client.call('/x'), {});
    }
    const { client, minted } = clientOf(refusing.url);

    await assert.rejects(client.call('/github/items'), (e) => e.unavailable && /refused dev-api \(401/.test(e.message));
    assert.deepEqual(await client.call('/github/items'), { ok: 2 });
    assert.equal(minted.length, 2, 'the refused token was dropped and another minted');

    const unminted = clientOf(refusing.url, { mint: async() => Promise.reject(Object.assign(new Error('403 from /api/v1/namespaces/dev-system/serviceaccounts/dev-api/token'), { status: 403 })) });

    await assert.rejects(unminted.client.call('/github/items'), (e) => e.unavailable && /could not mint its token/.test(e.message));
  } finally {
    await old.close();
    await refusing.close();
  }
});

test('the service\'s own errors - GitHub\'s refusal, no token - pass through with their status, and are not unavailability', async() => {
  const svc = await fakeService((req, res, n) => (n === 1
    ? answerJson(res, 409, { error: '2 secret stores hold GH_TOKEN and this service cannot tell which person is calling.' })
    : answerJson(res, 403, { error: 'GitHub POST /repos/o/r/pulls/5/merge answered 403: Resource not accessible' })));
  const { client, minted } = clientOf(svc.url);

  try {
    await assert.rejects(client.call('/github/rest', { method: 'POST', body: {} }), (e) => e.status === 409 && !e.unavailable && /2 secret stores/.test(e.message));
    // GitHub's own 403 on a write, passed on: the page hears it, and dev-api's token is kept.
    await assert.rejects(client.call('/github/write', { method: 'POST', body: {} }), (e) => e.status === 403 && !e.unavailable && /Resource not accessible/.test(e.message));
    assert.equal(minted.length, 1);
    assert.equal(client.waiting(), false);
  } finally {
    await svc.close();
  }
});

test('following the stream: each frame as it arrives, and why it ended', async() => {
  const frames = [{ kind: 'full', rev: 3, items: [] }, { kind: 'item', rev: 4, item: { key: 'o/r#5' }, moved: true }];
  const svc = await fakeService((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-external-services-api': String(EXT_SERVICES_VERSION) });
    res.write(': open\n\n');
    for (const frame of frames) {
      res.write(`data: ${ JSON.stringify(frame) }\n\n`);
    }
    res.write(': beat\n\n');
    res.end();
  });
  const { client } = clientOf(svc.url);
  const heard = [];

  try {
    assert.equal(await client.follow('/github/stream', (frame) => heard.push(frame)), 'the service closed it');
    assert.deepEqual(heard, frames);
    assert.equal(svc.seen[0].headers.accept, 'text/event-stream');
    assert.equal(client.report().stream.frames, 2);
    assert.match(await clientOf(await closedPort()).client.follow('/github/stream', () => {}), /it failed \(external-services-api is not answering/);
  } finally {
    await svc.close();
  }
  assert.deepEqual(extServicesFrames('data: {"a":1}\n\n: beat\n\ndata: {"b"').frames, [{ a: 1 }]);
});

test('the stream is opened again soon after one that was up, and later each time one fails', () => {
  assert.equal(extServicesRetry(0, 10), EXT_SERVICES_RETRY_MS);
  assert.equal(extServicesRetry(2_000, 10), 4_000);
  assert.equal(extServicesRetry(EXT_SERVICES_RETRY_MAX_MS, 10), EXT_SERVICES_RETRY_MAX_MS);
  assert.equal(extServicesRetry(32_000, 120_000), EXT_SERVICES_RETRY_MS, 'a stream that lasted was a working one');
});

test('end to end: dev-api\'s client through the caller check to the service, a write\'s move arriving on the stream it follows', async() => {
  const als = new AsyncLocalStorage();
  const { svc, gh } = made({ names: ['alice', 'bob'], asking: () => als.getStore() || {} });
  const { auth, asked } = gate({ 'minted-1': { authenticated: true, user: { username: DEV_API_ACCOUNT }, audiences: [CALLER_AUTH_AUDIENCE] } });
  const at = await listening(svc, als, { auth });
  const { client } = clientOf(at.url);
  const heard = [];
  const stop = new AbortController();

  try {
    await client.call('/github/wanted', { method: 'PUT', body: WANTED });
    await svc.tick();
    await settle(svc);
    // Since R2 (P2.15) the stream is a person's too, and one naming nobody is refused.
    const following = client.follow('/github/stream', (frame) => heard.push(frame), { signal: stop.signal, owner: 'bob' });

    for (let i = 0; i < 100 && !heard.length; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(heard[0].kind, 'full');
    assert.equal(heard[0].items[0].key, 'o/r#5');

    const done = await client.call('/github/write', {
      method: 'POST', owner: 'bob', body: { method: 'POST', path: '/repos/o/r/pulls/5/reviews', body: { event: 'COMMENT', body: 'Fine' } },
    });

    assert.equal(done.answer.id, 77);
    assert.equal(gh.calls.find((c) => c.method === 'POST' && c.path === '/repos/o/r/pulls/5/reviews').who, 'bob', 'the owner dev-api named');
    for (let i = 0; i < 100 && !heard.some((f) => f.why === 'write'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(heard.some((f) => f.kind === 'item' && f.why === 'write' && f.moved), 'the write arrived on the stream');
    assert.equal(asked.length, 1, 'one review for the token, held for the calls after it');
    stop.abort();
    assert.equal(await following, 'it was stopped');
  } finally {
    stop.abort();
    await at.close();
  }
});

// ── dev-api: the hub topics it publishes from the stream ──────────────────────────────────────

/** dev-api's frame handling, taken out of its source and run with a hub that records what it is told. */
function frameHandler() {
  const code = server.slice(server.indexOf('const githubHeld = new Map();'), server.indexOf('/**\n * external-services-api\'s change stream, followed'));
  const published = [];
  const moved = [];
  const stubs = {
    hubPublish:       (pick) => published.push(pick),
    workspaceMoved:   (name) => moved.push(name),
    kickStatusTick:   () => moved.push('(status tick)'),
    kickGithubWanted: () => moved.push('(wanted)'),
    auto:             { pollNext: 123 },
  };
  const githubFrame = built(stubs, code, 'githubFrame');
  const TOPICS = ['/github/items', '/github/items/o/r/5', '/github/items/o/r/6', '/github/items/x/y/5', '/my-work/pr/5', '/my-work/pr/6', '/workspaces/status', '/github/status'];

  return {
    githubFrame,
    stubs,
    moved,
    /** The watched topics the last publish picked. */
    told: () => {
      const pick = published.pop();

      published.length = 0;

      return pick ? TOPICS.filter((t) => pick(t, t)) : [];
    },
  };
}

// Since step 14 a pull request's change is no longer published to the number-only composite /my-work/pr/{n}:
// nothing watched it, and matched on the number alone it reached another repository's of the same number.
test('the hub topics keep their paths: a moved pull request is its line and its item (its composite since step 14 no topic), and its workspaces\' stages', async() => {
  const { svc } = made();
  const hub = frameHandler();
  const frames = [];

  svc.wanted(WANTED);
  await svc.tick();
  await settle(svc);
  svc.stream((frame) => frames.push(frame));
  hub.githubFrame(frames.shift());
  assert.deepEqual(hub.told(), ['/github/items', '/github/items/o/r/5', '/github/items/o/r/6', '/github/items/x/y/5'], 'a new connection reads every GitHub topic again');
  assert.deepEqual(hub.moved, ['(wanted)'], 'and says who wants what again');
  hub.moved.length = 0;

  await svc.refresh([{ repo: 'o/r', number: 5 }]);
  // Nothing changed on GitHub: no frame, nothing told.
  assert.equal(frames.filter((f) => f.kind === 'item').length, 0);

  const before = frames.length;

  await svc.write({ method: 'POST', path: '/repos/o/r/pulls/5/reviews', body: { event: 'COMMENT', body: 'Looks fine' } });
  const moved = frames.slice(before).find((f) => f.kind === 'item' && f.moved);

  hub.githubFrame(moved);
  assert.deepEqual(hub.told(), ['/github/items', '/github/items/o/r/5'], 'what ghStoreChanged published when the store was in dev-api, less the composite');
  assert.deepEqual(hub.moved, ['lte-pr-5', '(status tick)'], 'its workspace\'s stage derived again now');
});

test('the hub topics: an error is its line and its item only; the list is the list; concerns wake the events poll', () => {
  const hub = frameHandler();
  const line = (rest) => ({
    key: 'o/r#6', repo: 'o/r', number: 6, kind: 'pr', rev: 1, gen: 'g', workspaces: ['lte-pr-6'], ...rest,
  });

  hub.githubFrame({
    kind: 'item', moved: false, why: 'error', item: line({ error: 'GitHub GET -> 404' }),
  });
  assert.deepEqual(hub.told(), ['/github/items', '/github/items/o/r/6'], 'what ghStoreRead\'s failure published');
  assert.deepEqual(hub.moved, [], 'a failure is no move');

  hub.githubFrame({ kind: 'list', items: [line({})], gone: ['o/r#5'] });
  assert.deepEqual(hub.told(), ['/github/items']);

  hub.githubFrame({ kind: 'concerns', repo: 'o/r' });
  assert.equal(hub.stubs.auto.pollNext, 0);

  // A reconnect after a gap: an item whose rev moved meanwhile has its workspaces' stages derived.
  hub.githubFrame({ kind: 'full', items: [line({ rev: 1 })] });
  hub.moved.length = 0;
  hub.githubFrame({ kind: 'full', items: [line({ rev: 3 })] });
  assert.deepEqual(hub.moved, ['lte-pr-6', '(status tick)', '(wanted)']);
});

test('the topics\' shapes: the list and an item are the store\'s answers, passed through as they come', () => {
  const item = newItem('o/r', 5, Date.parse('2026-11-14T12:00:00Z'));

  item.roles.workspaces = ['lte-pr-5'];
  assert.deepEqual(Object.keys(itemSummary(item, 0)), ['key', 'repo', 'number', 'kind', 'rev', 'gen', 'checkedAt', 'changedAt', 'error', 'workspaces', 'watch', 'viewed']);
  for (const [route, call] of [
    ["['GET', /^\\/github\\/items$/, async() => ", "githubCall('/github/items')"],
    ["['GET', /^\\/github\\/items\\/([\\w.-]+)\\/([\\w.-]+)\\/(\\d+)$/, async(m) => ", 'githubCall(`/github/items/${ m[1] }/${ m[2] }/${ m[3] }`)'],
    ["['GET', /^\\/github\\/status$/, async() => ", "githubCall('/github/status')"],
    ["['POST', /^\\/github\\/write$/, async(m, url, body) => ", 'ghWrite(body)'],
  ]) {
    assert.ok(server.includes(`${ route }${ call }`), `${ route } passes through`);
  }
  assert.match(slice('async function prDetail('), /githubCall\(`\/github\/items\/\$\{ repo \}\/\$\{ num \}\?kind=pr`\);\n\n  if \(item\.kind !== 'pr' \|\| !item\.detail\)/);
  // The watchable list is unchanged, so a page's watch reaches the same loop with the same floors; the
  // number-only composite is no topic since step 14 (no page watched it).
  for (const watched of ["[/^\\/github\\/items$/, 60_000]", "[/^\\/github\\/items\\/[\\w.-]+\\/[\\w.-]+\\/\\d+$/, 60_000]", "[/^\\/github\\/status$/, 10_000]"]) {
    assert.ok(server.includes(watched), watched);
  }
  assert.ok(!server.includes("[/^\\/my-work\\/pr\\/\\d+$/, 30_000]"));
});

// ── dev-api: who wants what, and waiting out the window ───────────────────────────────────────

function wantedRun({ holder = true, failed = false, list } = {}) {
  const sent = [];
  const follow = {
    wantedAt: 0, wantedText: '', wantedError: '', wantedItems: 0,
  };
  const githubWanted = built({
    auto: {
      holder, state: { github: { items: { a: { repo: 'o/r', number: 9, roles: { requested: true } }, b: { repo: '', number: 0 } } } },
    },
    workspacesForStatus: async() => ({
      list: list || [
        { name: 'lte-pr-5', repo: 'o/r' }, { name: 'lte-issue-7', repo: 'o/r' }, { name: 'lte-sure-1234', repo: 'o/r' }, { name: 'dev-mine', repo: 'o/r' },
      ],
      failed,
    }),
    // Since step 17 each workspace's identity; these rows carry none, so their names are read.
    identityOf,
    wsStatus:               { inputs: { 'lte-issue-7': { pr: 12 }, 'dev-mine': { pr: 40 } } },
    githubFollow:           follow,
    GITHUB_WANTED_AGAIN_MS: 60_000,
    githubCall:             async(p, o) => {
      sent.push({ path: p, ...o });

      return { items: 1 };
    },
    // A service older than multi-user P2.5's: one store, the whole list (multiuser-p2-github-wanted has the rest).
    extServices: { speaks: () => false },
  }, `${ slice('async function githubWanted(') }\n${ slice('async function githubWantedSay(') }`, 'githubWanted');

  return { githubWanted, sent, follow };
}

test('dev-api says who wants what: each workspace\'s item, a fix\'s pull request, the poll\'s roles; not when it cannot list them; again only when it changed', async() => {
  const run = wantedRun();

  await run.githubWanted();
  assert.equal(run.sent.length, 1);
  assert.equal(run.sent[0].path, '/github/wanted');
  assert.equal(run.sent[0].method, 'PUT');
  // Multi-user P2.4: as the person the loop runs for (kickGithubWanted), never `owner: ''`.
  assert.equal(run.sent[0].owner, undefined, 'githubOwner\'s, as the loop\'s person');
  assert.deepEqual(run.sent[0].body.items, [
    {
      repo: 'o/r', number: 5, kind: 'pr', workspace: 'lte-pr-5',
    },
    {
      repo: 'o/r', number: 7, kind: 'issue', workspace: 'lte-issue-7',
    },
    {
      repo: 'o/r', number: 12, kind: 'pr', workspace: 'lte-issue-7',
    },
    {
      repo: 'o/r', number: 40, kind: 'pr', workspace: 'dev-mine',
    },
  ]);
  assert.deepEqual(run.sent[0].body.watch, [{ repo: 'o/r', number: 9, roles: { requested: true } }]);

  await run.githubWanted();
  assert.equal(run.sent.length, 1, 'the same again within the minute is not sent');

  const failed = wantedRun({ failed: true });

  await failed.githubWanted();
  assert.equal(failed.sent.length, 0, 'without the Installations nothing is said, so nothing is let go');

  const follower = wantedRun({ holder: false });

  await follower.githubWanted();
  assert.equal(follower.sent.length, 0, 'only the lease holder says it');
});

test('the background loops wait out external-services-api\'s window rather than fail', () => {
  const poll = slice('async function pollGithubEvents(');

  assert.match(poll, /if \(e\?\.unavailable && extServices\.waiting\(\)\) \{[\s\S]{0,700}waitOut = true;[\s\S]{0,200}waiting: String\(e\.message\)/);
  assert.match(poll, /auto\.pollNext = waitOut \? Date\.now\(\) \+ GITHUB_WAIT_RETRY_MS : Math\.max\(Date\.now\(\) \+ GITHUB_POLL_MS, resetAt\);/);
  assert.match(poll, /await githubCall\('\/github\/mark', \{ method: 'POST', body: \{ items: marks, why: 'events-poll' \} \}\)/);
  assert.match(server, /if \(e\?\.unavailable && extServices\.waiting\(\)\) \{\n\s+i\.retryAt = nowMs \+ GITHUB_WAIT_RETRY_MS;\n\s+\} else \{\n\s+i\.error = /, 'the status tick keeps its last inputs and marks nothing failing');
  // Both kinds of workspace (step B3): the one with the helper asks as its owner, and both wait.
  assert.match(slice('async function wsPrepare('), /const login = helper\n\s+\? await githubViewer\(\{ patient: true, owner: [^\n]+\}\)\n\s+: await githubViewer\(\{ patient: true \}\);/, 'a workspace\'s setup waits for it');
  // One stream per person since multi-user P2.5 (followGithubAll), each as followGithub was.
  assert.match(server, /setTimeout\(\(\) => followGithubAll\(\)\.catch\(/);
  assert.match(server, /setInterval\(kickGithubWanted, GITHUB_WANTED_MS\);/);
  assert.doesNotMatch(server, /ghStoreTick|GH_STORE_TICK_MS/, 'the store\'s loops are not run here any more');
});

test('dev-api calls no GitHub itself and reads GH_TOKEN for nothing but a workspace\'s environment', () => {
  const bundle = devApiSource();

  assert.doesNotMatch(bundle, /https:\/\/api\.github\.com/, 'no GitHub URL to call');
  assert.equal((bundle.match(/api\.github\.com/g) || []).length, (bundle.match(/u\.hostname === ['"]api\.github\.com['"]/g) || []).length, 'the name only where the counters would count a direct call');
  assert.equal((server.match(/secretFromStores\('GH_TOKEN'/g) || []).length, 1);
  assert.match(slice('async function workspaceGithubToken('), /return secretFromStores\('GH_TOKEN', ''\);/);
  assert.doesNotMatch(bundle, /ghStoreDrain|readPullItem|ghConditional|jobLogTail|failureExcerpt|openDependabotPrs/, 'the store, the client, CI and Dependabot left dev-api');
  assert.doesNotMatch(server, /from '\.\/github-store\.mjs'/);
});

// ── Install, and the two services agreeing ────────────────────────────────────────────────────

test('the install: a ServiceAccount, the RBAC it uses and no more, a Deployment on the store\'s old disk, a ClusterIP Service', () => {
  const o = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/var/lib/rancher/dev-workspaces' });

  assert.deepEqual(o.labels, { app: EXT_API_NAME });
  // Each rule's keys as the apiserver hands them back, so ensureRules does not rewrite them every load.
  for (const rule of [...o.clusterRole.rules, ...o.role.rules]) {
    assert.deepEqual(Object.keys(rule), [...Object.keys(rule)].sort());
  }
  assert.equal(o.serviceAccount.metadata.name, EXT_API_NAME);
  assert.deepEqual(o.clusterRole.rules, [{ apiGroups: ['authentication.k8s.io'], resources: ['tokenreviews'], verbs: ['create'] }]);
  // Since R2 (P2.15, S18) no LIST of the stores: a person's is read by name in their own namespace.
  assert.deepEqual(o.role.rules, [{ apiGroups: [''], resources: ['configmaps'], resourceNames: ['dev-settings'], verbs: ['get'] }], 'the settings by name, nothing else in dev-system and nothing cluster-wide');
  assert.equal(o.role.metadata.namespace, 'dev-system');
  for (const binding of [o.clusterRoleBinding, o.roleBinding]) {
    assert.deepEqual(binding.subjects, [{ kind: 'ServiceAccount', name: EXT_API_NAME, namespace: 'dev-system' }]);
    assert.equal(binding.roleRef.name, EXT_API_NAME);
  }
  assert.equal(o.roleBinding.roleRef.kind, 'Role');
  assert.equal(o.clusterRoleBinding.roleRef.kind, 'ClusterRole');

  const spec = o.deployment.spec;
  const pod = spec.template.spec;
  const container = pod.containers[0];

  assert.equal(spec.replicas, 1);
  assert.deepEqual(spec.strategy, { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } });
  assert.equal(pod.serviceAccountName, EXT_API_NAME);
  assert.deepEqual(container.command, ['node', '/seed/server.mjs']);
  assert.deepEqual(container.readinessProbe.httpGet, { path: '/', port: EXT_API_PORT });
  assert.deepEqual(pod.volumes.find((v) => v.name === 'seed'), { name: 'seed', configMap: { name: EXT_API_NAME } });
  assert.deepEqual(pod.volumes.find((v) => v.name === 'github-store').hostPath, { path: '/var/lib/rancher/dev-workspaces/.github-store', type: 'DirectoryOrCreate' }, 'where dev-api kept the store');
  assert.equal(container.env.find((e) => e.name === 'GITHUB_STORE_DIR').value, '/github-store/items');
  assert.ok(!container.env.some((e) => /TOKEN/.test(e.name)), 'no token in its environment: it reads the stores');
  assert.equal(o.service.spec.type, 'ClusterIP');
  assert.deepEqual(o.service.spec.ports, [{ name: 'http', port: EXT_API_PORT, targetPort: 'http' }]);
  assert.equal(EXT_SERVICES_URL, `http://${ EXT_API_NAME }.dev-system.svc:${ EXT_API_PORT }`, 'dev-api calls the Service the page makes');
});

test('api.ts installs external-services-api before dev-api, through the one source helper, and lets dev-api mint its own token only', () => {
  const api = read('api.ts');
  const ensureDev = api.slice(api.indexOf('export async function ensureWorkspaceApi('), api.indexOf('\n}\n', api.indexOf('export async function ensureWorkspaceApi(')));
  const ensureExt = api.slice(api.indexOf('export async function ensureExternalServicesApi('), api.indexOf('\n}\n', api.indexOf('export async function ensureExternalServicesApi(')));
  const helper = api.slice(api.indexOf('async function ensureSourceConfigMap('), api.indexOf('\n}\n', api.indexOf('async function ensureSourceConfigMap(')));

  assert.ok(ensureDev.indexOf('await ensureExternalServicesApi(cluster)') < ensureDev.indexOf('ensureSourceConfigMap(base, namespace, API_NAME'), 'before dev-api is rolled onto code that calls it');
  assert.match(ensureExt, /ensureSourceConfigMap\(base, namespace, EXT_API_NAME, objects\.labels, \{ 'server\.mjs': EXT_API_SERVER, version: OUR_VERSION \}\)/);
  const order = ['ensureSourceConfigMap(', "ensure('serviceaccounts'", "'rbac.authorization.k8s.io.clusterroles'", "'rbac.authorization.k8s.io.clusterrolebindings'", "'rbac.authorization.k8s.io.roles'", "'rbac.authorization.k8s.io.rolebindings'", "ensure('apps.deployments'", "ensure('services'"].map((s) => ensureExt.indexOf(s));

  assert.deepEqual([...order].sort((a, b) => a - b), order, 'the source, then who it is, then its pod, then its Service');
  assert.ok(order.every((at) => at > 0));
  // The lessons, once, for both: the cheap version read, a later release left alone, key by key, the
  // label, and no last-applied annotation.
  assert.match(helper, /\?exclude=data&exclude=metadata\.annotations/);
  // Live dev's Phase 5c: unless the release pin names this release (api.ts pinnedHere), which puts it back.
  assert.match(helper, /if \(slim && stamped && laterThan\(stamped, OUR_VERSION\)(?: && !pinnedHere\(\))?\) \{\s+return false;/);
  assert.match(helper, /if \(laterThan\(String\(\(existing\.data \|\| \{\}\)\.version \|\| ''\), OUR_VERSION\)(?: && !pinnedHere\(\))?\) \{/);
  assert.match(helper, /Object\.keys\(data\)\.some\(\(key\) => \(existing\.data \|\| \{\}\)\[key\] !== data\[key\]\)/);
  assert.match(helper, /\[VERSION_LABEL\]: OUR_VERSION/);
  assert.match(helper, /delete \(metadata\.annotations \|\| \{\}\)\['kubectl\.kubernetes\.io\/last-applied-configuration'\];/);
  assert.match(api, /apiGroups: \[''\], resourceNames: \[API_NAME\], resources: \['serviceaccounts\/token'\], verbs: \['create'\]/);
});

test('the two services agree: the version, the audience, the allowlist names dev-api\'s account', () => {
  // The service's version, which is what its header says; GH_SERVICE_VERSION is its GitHub frames' shape.
  assert.equal(EXT_SERVICES_VERSION, EXT_HTTP_VERSION);
  assert.equal(EXT_SERVICES_AUDIENCE, CALLER_AUTH_AUDIENCE);
  assert.ok(CALLER_AUTH_ALLOWED.includes(`system:serviceaccount:dev-system:${ 'dev-api' }`));
  assert.match(slice('async function mintExtServicesToken('), /spec: \{ audiences: \[EXT_SERVICES_AUDIENCE\], expirationSeconds: EXT_SERVICES_TOKEN_SECONDS \}/);
});

test('external-services-api\'s spec and its routes agree', () => {
  const table = extHttpRoutes({}, {}, {});
  // Served by the handler itself rather than the table: they are not JSON, or need no token. Two
  // are step B2's, a Jira attachment's bytes each way; then step B3's, a workspace's own credential
  // routes, which only its account reaches (tests/refactor-stepB3.test.mjs), and multi-user P1.6a's
  // Rancher route and proof redeem beside them (tests/multiuser-p1-workspace-token.test.mjs).
  const imperative = [['GET', '/'], ['GET', '/openapi.json'], ['GET', '/github/stream'], ['GET', '/github/raw'], ['GET', '/jira/attachments/{id}'], ['POST', '/jira/issues/{key}/attachments'],
    ['POST', '/credentials/git'], ['GET', '/credentials/gh'], ['GET', '/credentials/whoami'], ['GET', '/credentials/rancher'], ['POST', '/credentials/proofs/redeem']];
  const documented = Object.entries(EXT_OPENAPI.paths).flatMap(([p, ops]) => Object.keys(ops).map((verb) => [verb.toUpperCase(), p]));

  for (const [verb, spec] of documented) {
    const path = concrete(spec);
    const served = table.some(([method, re]) => method === verb && re.test(path)) || imperative.some(([method, p]) => method === verb && p === spec);

    assert.ok(served, `${ verb } ${ spec } is documented and served`);
  }
  for (const [method, re] of table) {
    assert.ok(documented.some(([verb, spec]) => verb === method && re.test(concrete(spec))), `${ method } ${ re } is served and documented`);
  }
});

// ── Both size budgets ─────────────────────────────────────────────────────────────────────────

test('both size budgets hold, and the GitHub code left dev-api\'s bundle', () => {
  // Since dev-api went behind a loader, its PUT carries the loader and the gzipped server rather than
  // the server itself (tests/dev-api-size.test.mjs), and that is what the budget is about.
  const dev = devApiAsSent();
  const ext = JSON.stringify({ 'server.mjs': shipped('ext-api.generated.ts', 'EXT_API_SERVER') }).length;

  assert.ok(dev < 900_000, `dev-api as the PUT carries it: ${ dev }`);
  assert.ok(ext < 350_000, `external-services-api as the PUT carries it: ${ ext }`);
  // 0.3.777 shipped dev-api at 731,082 bytes (756,250 as the PUT carries it), the store and the client in it.
  // Step B4b then added My Work's queues to dev-api, B4c the events shadow, C3 the caller gate, C4a the
  // callers' writes and C4b the automation writes, which are measured out (tests/b4b-share.mjs,
  // tests/b4c-share.mjs, tests/c3-share.mjs, tests/c4-share.mjs, tests/c4b-share.mjs).
  const devSource = devApiSource();
  const later = b4bShare(devSource) + B4B_SCATTERED + b4cShare(devSource) + B4C_SCATTERED + c3Share(devSource) + C3_SCATTERED + c4Share(devSource) + C4_SCATTERED + c4bShare(devSource) + C4B_SCATTERED + c5Share(devSource) + C5_SCATTERED + step9Share(devSource) + STEP9_SCATTERED + step10Share(devSource) + STEP10_SCATTERED + step11Share(devSource) + STEP11_SCATTERED + step12Share(devSource) + STEP12_SCATTERED + step13Share(devSource) + STEP13_SCATTERED + step14Share(devSource) + STEP14_SCATTERED + step17Share(devSource) + STEP17_SCATTERED + step21Share(devSource) + STEP21_SCATTERED + livedevP0bShare(devSource) + LIVEDEV_P0B_SCATTERED + livedevP1Share(devSource) + LIVEDEV_P1_SCATTERED + livedevP3Share(devSource) + LIVEDEV_P3_SCATTERED + livedevP5aShare(devSource) + LIVEDEV_P5A_SCATTERED + livedevP5bShare(devSource) + LIVEDEV_P5B_SCATTERED + livedevP5cShare(devSource) + LIVEDEV_P5C_SCATTERED + afterP5bShare(devSource) + AFTER_P5B_SCATTERED;

  assert.ok(devSource.length - later < 731_082 - 30_000, 'dev-api is smaller by at least the store');
});
