// What external-services-api makes of an answer that is not the plain one: a token replaced since it was read, a limit
// that is spent, a list longer than a page, a part that would not read, and a refusal, whose reason a person is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { githubService } from '../ext-api/github-service.mjs';
import { jiraService } from '../ext-api/jira-service.mjs';
import { confluenceService } from '../ext-api/confluence-service.mjs';
import { extPersonGithub } from '../ext-api/person-store.mjs';
import { extHttpHandler } from '../ext-api/ext-http.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const secret = (data) => ({ data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Buffer.from(v).toString('base64')])) });
const json = (status, body, headers = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers });

/** Pull request o/r#5 on a GitHub that pages, revalidates, and answers what `gh.refuse(path, call)` says instead. */
function fakeGithub() {
  const gh = {
    refuse:  () => null,
    lists:   { comments: [], files: [], discussion: [], reviews: [], commits: [], pending: [] },
    checks:  [],
    threads: [],
    calls:   [],
  };
  const page = (list, u) => list.slice((Number(u.searchParams.get('page') || 1) - 1) * 100, Number(u.searchParams.get('page') || 1) * 100);

  gh.fetch = async(url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname;
    const call = { method: init.method || 'GET', path: `${ p }${ u.search }`, token: String(init.headers?.authorization || '').slice(7) };

    gh.calls.push(call);
    const said = gh.refuse(p, call, init);

    if (said) {
      return said;
    }
    if (p === '/graphql') {
      const { query } = JSON.parse(init.body);

      return json(200, { data: /reviewThreads/.test(query) ? { repository: { pullRequest: { reviewThreads: { nodes: gh.threads } } } } : {} });
    }
    const of = [
      [/\/pulls\/5$/, () => ({ number: 5, title: 'Fix it', state: 'open', head: { ref: 'fix', sha: 'abc' }, base: { ref: 'master' } })],
      [/\/pulls\/5\/reviews\/\d+\/comments$/, () => gh.lists.pending], [/\/pulls\/5\/comments$/, () => page(gh.lists.comments, u)],
      [/\/issues\/5\/comments$/, () => page(gh.lists.discussion, u)], [/\/pulls\/5\/(files|reviews|commits)$/, (m) => page(gh.lists[m[1]], u)],
      [/\/check-runs$/, () => ({ check_runs: page(gh.checks, u) })], [/\/status$/, () => ({ statuses: [] })], [/\/events$/, () => []], [/^\/user$/, () => ({ login: `login-of-${ call.token }` })],
    ].map(([re, answer]) => [re.exec(p), answer]).find(([m]) => m);

    if (!of) {
      return json(404, { message: 'Not Found' });
    }
    const body = of[1](of[0]);
    const etag = `"${ JSON.stringify(body).length }-${ JSON.stringify(body).slice(-20).replace(/[^\w]/g, '') }"`;

    return init.headers?.['if-none-match'] === etag ? json(304, null, { etag }) : json(200, body, { etag });
  };

  return gh;
}

/** A person's GitHub store on that GitHub, with the token their Secret holds (`held.stale` is what a held read still says). */
function made(gh, held = { token: 'first' }) {
  const svc = githubService({
    fetch:  gh.fetch, fs, path, asking: () => ({ owner: 'alice' }), dir:    fs.mkdtempSync(path.join(os.tmpdir(), 'ext-calls-')),
    store:  async(owner, fresh = false) => {
      const value = fresh ? held.token : held.stale ?? held.token;

      return value ? secret({ GH_TOKEN: value }) : null;
    },
  });

  return { svc, held };
}

async function settle(svc) {
  for (let i = 0; i < 400; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    if (!svc.state.draining && [...svc.state.items.values()].every((item) => !item.inflight && (!item.dirty || item.retryAt > Date.now()))) {
      return;
    }
  }
  throw new Error('the store did not settle');
}

/** The store with o/r#5 wanted by a workspace and read once. */
async function primed(gh = fakeGithub(), held) {
  const it = made(gh, held);

  it.svc.wanted({ items: [{ repo: 'o/r', number: 5, kind: 'pr', workspace: 'pr-5' }], watch: [] });
  await it.svc.tick();
  await settle(it.svc);

  return { ...it, gh, item: () => it.svc.state.items.get('o/r#5') };
}

/** Read those parts of o/r#5 now, as a mark does. */
async function again({ svc, item }, why, parts) {
  Object.assign(item(), { dirty: why, dirtyParts: parts, retryAt: 0 });
  await svc.tick();
  await settle(svc);
}

const comment = (id) => ({ id, path: 'a.ts', line: 1, user: { login: 'bob' }, body: `c${ id }`, created_at: '2026-01-01T00:00:00Z' });
const commentIds = (item) => item.detail.reviewComments.map((c) => c.id);
const many = (n, one, from = 1) => Array.from({ length: n }, (_, i) => one(from + i));

test('a GraphQL call GitHub refuses says why, rather than that there is nothing there', async() => {
  const gh = fakeGithub();
  const { svc } = made(gh);

  gh.refuse = (p) => (p === '/graphql' ? json(403, { message: 'Resource protected by organization SAML enforcement.' }) : null);
  await assert.rejects(svc.write({ action: 'mark-ready', item: { repo: 'o/r', number: 5 } }), /SAML enforcement/);
  await assert.rejects(svc.write({ action: 'set-issue-status', item: { repo: 'o/r', number: 5 } }), /SAML enforcement/);
  gh.refuse = (p) => (p === '/graphql' ? json(403, { message: 'Resource protected by organization SAML enforcement.' }) : json(200, []));
  await assert.rejects(svc.dependabot('o/r'), /SAML enforcement/, 'Dependabot does not show its alerts as having no pull requests');
});

test('a token replaced since it was read is used at once, and the one GitHub refused is not sent again', async() => {
  const gh = fakeGithub();
  const { svc, held } = made(gh);

  gh.refuse = (p, call) => (call.token === 'second' ? null : json(401, { message: 'Bad credentials' }));
  assert.equal((await svc.rest({ path: '/user' })).status, 401);
  assert.equal(gh.calls.length, 1, 'the same token is not sent twice');
  Object.assign(held, { stale: 'first', token: 'second' });
  assert.equal((await svc.rest({ path: '/user' })).status, 200);
  assert.deepEqual(gh.calls.map((c) => c.token), ['first', 'second']);
  await svc.rest({ path: '/user' });
  assert.equal(gh.calls.at(-1).token, 'second', 'and the newer one is used from then on');
});

test('whose token it is follows the token: another account\'s is not named by the login held from before', async() => {
  const gh = fakeGithub();
  const { svc, held } = made(gh);

  assert.equal(await svc.viewer(), 'login-of-first');
  held.token = 'second';
  await svc.token('alice', true);
  assert.equal(await svc.viewer(), 'login-of-second');
});

test('a spent limit holds the store\'s reads until it resets, and one that says to wait until then', async() => {
  for (const [status, headers] of [[403, { 'retry-after': '120' }], [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 900) }]]) {
    const it = await primed();

    it.gh.refuse = () => json(status, { message: 'rate limit exceeded' }, headers);
    await again(it, 'refresh', null);
    const asked = it.gh.calls.length;

    it.item().retryAt = 0;
    await it.svc.tick();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(it.gh.calls.slice(asked).filter((c) => c.path !== '/graphql').length, 0, 'nothing is asked while the limit is spent');
    assert.ok(Date.parse(it.svc.status().rate.heldUntil) > Date.now(), 'and the status says until when');
    it.gh.refuse = () => null;
    it.svc.state.holdUntil.rest = 0;
    await again(it, 'refresh', null);
    assert.ok(it.gh.calls.length > asked, 'then it reads again');
    assert.equal(it.item().dirty, '');
  }
});

test('a search limit is not the store\'s, and holds nothing', async() => {
  const it = await primed();

  it.gh.refuse = () => json(200, {}, { 'x-ratelimit-resource': 'search', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9999999999' });
  await it.svc.rest({ path: '/search/issues?q=x' });
  assert.equal(it.svc.state.holdUntil.rest, 0);
});

test('a pull request with more than a page of comments and checks shows them all, and a new one on the last page', async() => {
  const gh = fakeGithub();

  gh.lists.comments = many(230, comment);
  gh.checks = many(120, (id) => ({ id, name: `check-${ id }`, status: 'completed', conclusion: id === 115 ? 'failure' : 'success' }));
  const it = await primed(gh);

  assert.equal(commentIds(it.item()).length, 230);
  assert.equal(it.item().detail.meta.ci.failing, 1, 'a check that failed past the first hundred is a failure');
  const asked = gh.calls.length;

  await again(it, 'refresh', ['comments']);
  assert.deepEqual(gh.calls.slice(asked).filter((c) => c.path.includes('/pulls/5/comments')).map((c) => new URL(`http://x${ c.path }`).searchParams.get('page')), [null, '2', '3']);
  assert.equal(commentIds(it.item()).length, 230, 'pages that have not moved keep what they held');
  gh.lists.comments.push(comment(231));
  await again(it, 'refresh', ['comments']);
  assert.deepEqual(commentIds(it.item()).slice(-2), [230, 231]);
  gh.lists.comments.splice(5, 150);
  await again(it, 'refresh', ['comments']);
  assert.deepEqual(commentIds(it.item()), gh.lists.comments.map((c) => c.id), 'and comments deleted leave it');
});

test('a list held from a release that read one page is read to its end', async() => {
  const it = await primed();

  it.gh.lists.comments = many(130, comment);
  await again(it, 'refresh', ['comments']);
  const part = it.item().parts.comments;

  it.item().parts.comments = { path: part.path, etag: part.etag, shape: part.shape, value: part.value.slice(0, 100) };
  await again(it, 'refresh', ['comments']);
  assert.equal(commentIds(it.item()).length, 130);
});

test('Dependabot reads every page of alerts', async() => {
  const gh = fakeGithub();
  const { svc } = made(gh);
  const alert = (n) => ({ number: n, security_advisory: { summary: `Advisory ${ n }` }, dependency: { package: { name: `p${ n }` } }, security_vulnerability: {} });

  gh.refuse = (p, call) => {
    if (!p.endsWith('/dependabot/alerts')) {
      return null;
    }

    return call.path.includes('after=') ? json(200, many(3, alert, 101)) : json(200, many(100, alert), { link: '<https://api.github.com/repos/o/r/dependabot/alerts?state=open&per_page=100&after=xyz>; rel="next", <https://api.github.com/x>; rel="last"' });
  };
  assert.equal((await svc.dependabot('o/r')).groups.length, 103);
});

test('a part that would not read is read again soon, once, and keeps what it held until then', async() => {
  const it = await primed();

  it.gh.lists.comments = [comment(1)];
  it.gh.lists.discussion = [{ id: 7, user: { login: 'bob' }, body: 'hi', created_at: '2026-01-01T00:00:00Z' }];
  it.gh.refuse = (p) => (p.endsWith('/pulls/5/comments') ? json(502, { message: 'Server Error' }) : null);
  await again(it, 'refresh', ['comments', 'discussion']);
  assert.equal(it.item().detail.discussion.length, 1, 'the part that read is shown');
  assert.deepEqual(commentIds(it.item()), []);
  assert.ok(it.item().recheckAt > Date.now());
  assert.deepEqual(it.item().recheckParts, ['comments']);

  it.gh.refuse = () => null;
  it.item().recheckAt = 1;
  await it.svc.tick();
  await settle(it.svc);
  assert.deepEqual(commentIds(it.item()), [1]);

  it.gh.refuse = (p) => (p.endsWith('/pulls/5/comments') ? json(403, { message: 'Forbidden' }) : null);
  await again(it, 'recheck', ['comments']);
  assert.ok(!it.item().recheckAt, 'a part this token may not read is not asked for over and over');
});

test('the comments of an unsent review stay when a read of them fails', async() => {
  const gh = fakeGithub();

  gh.lists.reviews = [{ id: 3, user: { login: 'me' }, state: 'PENDING' }];
  gh.lists.pending = [comment(50)];
  const it = await primed(gh);

  assert.deepEqual(commentIds(it.item()), [50]);
  gh.refuse = (p) => (p.endsWith('/reviews/3/comments') ? json(502, {}) : null);
  gh.lists.discussion = [{ id: 7, user: { login: 'bob' }, body: 'hi', created_at: '2026-01-01T00:00:00Z' }];
  await again(it, 'refresh', ['reviews', 'discussion']);
  assert.equal(it.item().detail.discussion.length, 1);
  assert.deepEqual(commentIds(it.item()), [50]);
});

test('a check whose log GitHub no longer has says so', async() => {
  const gh = fakeGithub();
  const { svc } = made(gh);

  gh.refuse = (p) => (p.endsWith('/check-runs/9') ? json(200, { id: 9, name: 'e2e', status: 'completed', conclusion: 'failure', details_url: 'https://github.com/o/r/actions/runs/1/job/22', output: {} })
    : p.endsWith('/annotations') ? json(200, []) : p.endsWith('/logs') ? json(410, { message: 'Gone' }) : null);
  const detail = await svc.ciDetail('o/r', 5, 9);

  assert.equal(detail.log, null);
  assert.match(detail.logError, /no longer keeps/);
  await assert.rejects(svc.ciLog('o/r', 5, 9), /no longer keeps/);
});

test('Jira and Confluence find a token saved a moment ago, and a newer one when the held one is refused', async() => {
  for (const [key, build] of [
    ['JIRA_TOKEN', (deps) => (path) => jiraService(deps).rest({ path }).then((r) => r.status)],
    ['CONFLUENCE_TOKEN', (deps) => (path) => confluenceService(deps).rest(path).then(() => 200)],
  ]) {
    const sent = [];
    const held = { stale: '', token: 'first' };
    const deps = {
      base:   'https://atlassian.example', asking: () => ({ owner: 'alice' }),
      store:  async(owner, fresh) => ((fresh ? held.token : held.stale) ? secret({ [key]: fresh ? held.token : held.stale }) : null),
      fetch:  async(url, init) => {
        sent.push(init.headers.authorization);

        return json(sent.at(-1) === `Bearer ${ held.token }` ? 200 : 401, {});
      },
    };
    const get = build(deps);

    assert.equal(await get('/rest/api/x'), 200, `${ key } just saved`);
    held.stale = 'old';
    assert.equal(await get('/rest/api/x'), 200, `${ key } just replaced`);
    assert.deepEqual(sent, ['Bearer first', 'Bearer old', 'Bearer first']);
  }
});

/** The handler on a port of its own, with one caller who may. */
async function served(t, service) {
  const server = http.createServer(extHttpHandler({
    service, auth: { check: async() => ({ ok: true, user: 'dev-api' }), report: () => ({}) }, calls: () => ({}), openapi: {},
    asking: { run: (_, fn) => fn(), getStore: () => ({}) },
  }));

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  return (target) => new Promise((resolve, reject) => {
    http.get({
      host: '127.0.0.1', port: server.address().port, path: target, headers: { authorization: 'Bearer x', 'x-dev-owner': 'alice' },
    }, resolve).on('error', reject);
  });
}

test('a raw body is read from GitHub no faster than its reader takes it, and arrives whole', async(t) => {
  const size = 32 * 1024 * 1024;
  const chunk = new Uint8Array(256 * 1024);
  let made = 0;
  const body = () => new ReadableStream({
    pull(controller) {
      made += chunk.length;
      controller.enqueue(chunk);
      if (made >= size) {
        controller.close();
      }
    },
  });
  const get = await served(t, { tokens: () => [], raw: async() => new Response(body()) });
  const res = await get('/github/raw?path=/repos/o/r/tarball/x');

  res.pause();
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.ok(made < size, `${ made } of ${ size } bytes were taken for a reader that has read none`);
  let got = 0;

  for await (const part of res) {
    got += part.length;
  }
  assert.equal(got, size);
});

test('a stream whose person\'s store could not be made ends, so its follower opens it again', async(t) => {
  const service = extPersonGithub({
    people: { personKey: () => Promise.reject(new Error('the apiserver would not answer')) }, make: () => assert.fail('no store'), asking: () => ({ owner: 'alice' }),
  });
  const get = await served(t, service);
  const res = await get('/github/stream');
  const ended = await Promise.race([
    (async() => {
      for await (const part of res) {
        assert.match(String(part), /^:/);
      }

      return true;
    })(),
    new Promise((resolve) => setTimeout(resolve, 2_000, false)),
  ]);

  assert.equal(ended, true);
});

test('a stream ends when its store is made again elsewhere', async() => {
  const { svc } = made(fakeGithub());
  let ended = 0;
  const close = svc.stream(() => {}, () => ended++);

  svc.stop();
  assert.equal(ended, 1);
  close();
  svc.stop();
  assert.equal(ended, 1);
});

test('one failed read of the users does not leave a person with no token for a minute', async() => {
  const source = fs.readFileSync(path.join(here, '..', 'ext-api', 'server.mjs'), 'utf8');
  const from = source.indexOf('let usersHeld =');
  const clock = { now: 1_000_000 };
  let users = { items: [{ id: 'u-1' }] };
  const build = new Function('k8s', 'personIdOf', 'Date', `${ source.slice(from, source.indexOf('\n}\n', from) + 2) }\nreturn personOf;`);
  const personOf = build(async() => users || Promise.reject(new Error('503')), (owner, held) => (held?.items?.[0]?.id || ''), { now: () => clock.now });

  assert.equal(await personOf('github_user---1'), 'u-1');
  clock.now += 61_000;
  users = null;
  assert.equal(await personOf('github_user---1'), 'u-1', 'the last answer stands');
  users = { items: [{ id: 'u-2' }] };
  clock.now += 6_000;
  assert.equal(await personOf('github_user---1'), 'u-2', 'and it is read again in seconds');
});
