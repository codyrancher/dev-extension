// A GitHub token that GitHub refuses (V19). It was sent again by every tick of its person's store, twelve times a minute
// for as long as it was saved, and GitHub answers several bad tokens by turning away that user's good ones for a while.
//
// The service runs whole over a fake GitHub, a tick every five seconds on a clock the test moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { githubService, GH_REFUSED_MS } from '../ext-api/github-service.mjs';
import { extPersonGithub } from '../ext-api/person-store.mjs';

const TICK_MS = 5_000;
const MINUTE = 60_000;
const START = Date.parse('2027-01-04T10:00:00Z');
const WANTED = { items: [{ repo: 'o/r', number: 5, kind: 'pr', workspace: 'ws-5' }, { repo: 'o/s', number: 5, kind: 'pr', workspace: 'ws-6' }], watch: [] };

/** A GitHub that takes the tokens in `good`; `fails` is the status it answers everybody with, 0 for no answer at all. */
function fakeGithub(good = {}) {
  const gh = { good, fails: null, calls: [] };
  const json = (status, body) => new Response(JSON.stringify(body), { status });

  gh.fetch = async(url, init) => {
    const { pathname } = new URL(url);
    const token = init.headers.authorization.replace('Bearer ', '');
    const login = gh.good[token];

    gh.calls.push({ token, at: Date.now(), path: pathname, method: init.method || 'GET' });
    await null;
    if (gh.fails !== null) {
      if (!gh.fails) {
        throw new TypeError('fetch failed');
      }

      return json(gh.fails, { message: 'Not now' });
    }
    if (!login) {
      return json(401, { message: 'Bad credentials' });
    }
    if (pathname === '/user') {
      return json(200, { login });
    }
    if (pathname === '/graphql') {
      const clock = { __typename: 'PullRequest', updatedAt: '2027-01-04T09:00:00Z', state: 'OPEN', headRefOid: 'abc', commits: { nodes: [] } };

      return json(200, { data: { c0: { issueOrPullRequest: clock }, c1: { issueOrPullRequest: clock } } });
    }
    if (/\/pulls\/5$/.test(pathname)) {
      return json(200, { number: 5, title: 'Fix it', user: { login: 'dev' }, state: 'open', base: { ref: 'main' }, head: { ref: 'fix', sha: 'abc' }, requested_reviewers: [], labels: [] });
    }

    return json(200, /check-runs$/.test(pathname) ? { check_runs: [] } : /status$/.test(pathname) ? { statuses: [] } : []);
  };
  gh.since = (at, token) => gh.calls.filter((c) => c.at >= at && (!token || c.token === token));

  return gh;
}

const b64 = (text) => Buffer.from(text).toString('base64');
const dirOf = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gh-refused-'));

/** One person's service, their saved token in `saved.token`, as server.mjs makes it. */
function made(gh, token, owner = 'user-mona') {
  const saved = { token };
  const held = { token, at: Date.now() };
  const svc = githubService({
    fetch: gh.fetch, asking: () => ({ owner }), fs, path, dir: dirOf(),
    // The store as person-store.mjs answers it: held a minute unless asked for fresh.
    store: async(asked, fresh) => {
      if (fresh || Date.now() - held.at >= MINUTE) {
        Object.assign(held, { token: saved.token, at: Date.now() });
      }

      return { data: { GH_TOKEN: b64(held.token) } };
    },
  });

  svc.wanted(WANTED);

  return { svc, saved };
}

/** Ticks for `ms`, each five seconds after the last and its reads done; `each` runs before a tick with the minutes gone. */
async function run(t, svcs, ms, each = async() => {}) {
  for (let gone = 0; gone < ms; gone += TICK_MS) {
    await each(gone / MINUTE);
    for (const svc of [svcs].flat()) {
      await svc.tick();
      for (let i = 0; i < 500 && (i < 3 || svc.state.draining); i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.equal(svc.state.draining, 0);
    }
    t.mock.timers.tick(TICK_MS);
  }
}

const clock = (t) => t.mock.timers.enable({ apis: ['Date'], now: START });
const minutesOf = (calls) => calls.map((c) => (c.at - START) / MINUTE);

test('a refused token is asked about once in five minutes, by the ticks and by whatever else repeats', async(t) => {
  clock(t);
  const gh = fakeGithub();
  const { svc } = made(gh, 'tok-old');

  await run(t, svc, 12 * MINUTE);
  assert.deepEqual(gh.calls.map((c) => c.path), ['/user', '/user', '/user'], 'twelve minutes of ticks');
  assert.deepEqual(minutesOf(gh.calls), [0, 5, 10]);

  // dev-api's loops and an open page, every half minute: the poll's searches, the status tick's viewer, a pull request.
  const from = Date.now();
  let said = null;

  await run(t, svc, 12 * MINUTE, async(minutes) => {
    if (minutes % 0.5) {
      return;
    }
    said = [await svc.rest({ path: '/repos/o/r' }), await svc.graphql({ query: 'query { viewer { login } }' })];
    assert.equal(await svc.viewer(), '');
    assert.equal((await svc.raw({ path: '/repos/o/r/tarball/abc' })).status, 401);
    await assert.rejects(svc.detail('o/r', 5, 'pr'), /401/);
    await svc.refresh([{ repo: 'o/s', number: 5 }]);
    await assert.rejects(svc.ci('o/r', 5), /401/);
  });
  assert.ok(gh.since(from).length <= 3, `${ gh.since(from).length } calls in twelve minutes`);
  assert.deepEqual(said.map((answer) => [answer.status, answer.body.message]), [[401, 'Bad credentials'], [401, 'Bad credentials']], 'the callers hear what GitHub said');
  assert.equal(svc.status().failing.length, 2);

  // Five minutes on, everything asks in the same moment.
  t.mock.timers.tick(GH_REFUSED_MS);
  const at = Date.now();

  await Promise.all([svc.viewer(), svc.rest({ path: '/repos/o/r' }), svc.graphql({ query: 'query { viewer { login } }' }), svc.raw({ path: '/repos/o/r' })]);
  assert.equal(gh.since(at).length, 1, 'one finds out for them all');
});

test('a token that stops working while its store runs is held back the same, whatever was asked with it first', async(t) => {
  clock(t);
  const gh = fakeGithub({ 'tok-old': 'mona' });
  const { svc } = made(gh, 'tok-old');

  await run(t, svc, 2 * MINUTE);
  assert.ok(gh.calls.some((c) => c.path === '/repos/o/r/events') && gh.calls.some((c) => c.path === '/graphql'));
  gh.good = {};
  const ended = Date.now();

  await run(t, svc, 12 * MINUTE);
  const calls = gh.since(ended);

  // The clock and a feed go out together, before either is refused.
  assert.ok(calls.length >= 3 && calls.length <= 5, `${ calls.length } calls in twelve minutes: ${ minutesOf(calls) }`);
  assert.ok(new Set(calls.map((c) => c.at)).size <= 3, 'three moments');
});

test('a new token saved is asked at once, with all that waited, and the old one no more', async(t) => {
  clock(t);
  const gh = fakeGithub({ 'tok-new': 'mona' });
  const { svc, saved } = made(gh, 'tok-old');

  // At a moment when neither the clock, a feed, a pull request that would not read nor the held token is due.
  await run(t, svc, 2 * MINUTE + TICK_MS);
  await assert.rejects(svc.detail('o/r', 5, 'pr'), /401/);
  saved.token = 'tok-new';
  const at = Date.now();

  await run(t, svc, 2 * TICK_MS);
  const calls = gh.since(at);

  assert.ok(calls.every((c) => c.token === 'tok-new'));
  assert.deepEqual([calls[0].path, calls[0].at], ['/user', at], 'the first tick after it');
  assert.deepEqual([svc.status().clock.at, svc.status().clock.error], [new Date(at).toISOString(), ''], 'the clock');
  for (const asked of ['/repos/o/r/events', '/repos/o/s/events', '/repos/o/r/pulls/5', '/repos/o/s/pulls/5']) {
    assert.ok(calls.some((c) => c.path === asked), `${ asked } does not wait out the refusal`);
  }
  assert.equal(await svc.viewer(), 'mona');
  assert.equal(svc.status().failing.length, 0);

  // Another account's, over one that still works: whose it is, is asked again once it is read, not when the login is ten minutes old.
  gh.good['tok-other'] = 'lisa';
  saved.token = 'tok-other';
  await run(t, svc, 3 * MINUTE);
  assert.equal(await svc.viewer(), 'lisa');
});

test('no answer, a 5xx, a 403 and a 429 are no refusal: asked again within a minute, and sooner of a token refused before', async(t) => {
  for (const fails of [0, 503, 403, 429]) {
    t.mock.timers.reset();
    clock(t);
    const gh = fakeGithub({ 'tok-good': 'mona' });
    const { svc } = made(gh, 'tok-good');

    gh.fails = fails;
    await run(t, svc, 3 * MINUTE);
    const asks = gh.calls.filter((c) => c.path === '/user').length;
    const turnedAway = [403, 429].includes(fails);

    assert.ok(turnedAway ? asks === 3 : asks >= 36, `${ fails }: the next tick asks again, and once a minute when GitHub turns the person away (${ asks })`);
    gh.fails = null;
    const back = Date.now();

    await run(t, svc, turnedAway ? MINUTE : TICK_MS);
    assert.ok(gh.since(back).some((c) => c.path === '/user'));
    assert.equal(await svc.viewer(), 'mona');

    // Refused, then no word on it at the five minutes: a minute, not five more.
    const old = fakeGithub();
    const one = made(old, 'tok-old');
    const from = Date.now();

    await run(t, one.svc, GH_REFUSED_MS - TICK_MS);
    old.fails = fails;
    await run(t, one.svc, 2 * MINUTE);
    old.fails = null;
    await run(t, one.svc, 6 * MINUTE);
    assert.deepEqual(old.calls.map((c) => Math.round((c.at - from) / MINUTE)), [0, 5, 6, 7, 12], `${ fails }`);
  }
});

test('a token GitHub takes again, after one refusal that was a mistake, is used at the next try', async(t) => {
  clock(t);
  const gh = fakeGithub();
  const { svc } = made(gh, 'tok-old');

  await run(t, svc, MINUTE);
  gh.good = { 'tok-old': 'mona' };
  await run(t, svc, 4 * MINUTE + 2 * TICK_MS);
  assert.equal(svc.status().failing.length, 0);
  assert.equal(await svc.viewer(), 'mona');
});

test('what a person presses is sent all the same', async(t) => {
  clock(t);
  const gh = fakeGithub();
  const { svc } = made(gh, 'tok-old');

  await run(t, svc, MINUTE);
  const at = Date.now();

  await assert.rejects(svc.write({ method: 'POST', path: '/repos/o/r/issues/5/comments', body: { body: 'Hello' } }), /401/);
  await svc.rest({ method: 'PUT', path: '/repos/o/r/contents/a', body: {} });
  await svc.graphql({ query: '\n  mutation Move { a }' });
  await svc.graphql({ query: '\n  query Mutation { mutation }' });
  assert.deepEqual(gh.since(at).map((c) => `${ c.method } ${ c.path }`), ['POST /repos/o/r/issues/5/comments', 'PUT /repos/o/r/contents/a', 'POST /graphql']);
});

test('a 401 from where GitHub sent the call on to is not GitHub refusing the token', async(t) => {
  clock(t);
  const gh = fakeGithub({ 'tok-good': 'mona' });
  const { svc } = made({ fetch: async(url, init) => {
    const response = await gh.fetch(url, init);

    return /tarball/.test(url) ? Object.defineProperty(new Response('', { status: 401 }), 'redirected', { value: true }) : response;
  } }, 'tok-good');

  assert.equal((await svc.raw({ path: '/repos/o/r/tarball/abc' })).status, 401);
  assert.equal(await svc.viewer(), 'mona');
});

test('one person\'s refused token holds back nobody else\'s', async(t) => {
  const callsOf = async(tokens) => {
    t.mock.timers.reset();
    clock(t);
    const gh = fakeGithub({ 'tok-lisa': 'lisa' });
    const services = [];
    let owner = '';
    const github = extPersonGithub({
      people: { personKey: async(name) => ({ key: name }), dirOf: async() => dirOf() },
      asking: () => ({ owner }),
      make:   (name) => {
        const { svc } = made(gh, tokens[name], name);

        services.push(svc);

        return svc;
      },
    });

    for (owner of Object.keys(tokens)) {
      await github.viewer();
    }
    await run(t, services, 6 * MINUTE);
    github.stop();

    return gh;
  };
  const both = await callsOf({ 'user-mona': 'tok-old', 'user-lisa': 'tok-lisa' });
  const alone = await callsOf({ 'user-lisa': 'tok-lisa' });

  assert.equal(both.since(0, 'tok-old').length, 2);
  assert.ok(alone.calls.length > 20);
  assert.deepEqual(both.since(0, 'tok-lisa').map((c) => c.path), alone.calls.map((c) => c.path));
});
