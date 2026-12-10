// Step B2 of the data-model refactor: Jira and Confluence, and their tokens, moved out of dev-api into
// external-services-api, which step B1 made for GitHub (agents/docs/data-model/refactor-plan.md, step B).
//
// What is pinned here:
//   - Jira's and Confluence's clients in their new home, run whole against a fake Jira and a fake
//     Confluence: whose token each call carries, the paths and methods they refuse, the answers they
//     pass on, an attachment's bytes each way, and that a record pointing elsewhere is not handed
//     the token;
//   - the routes over HTTP, and that no answer carries any of the three tokens;
//   - the service's counters (`jira:*`, `confluence:*`) and its version, and dev-api's client asking
//     for the version that serves what it calls: a B1 service still answers GitHub, and Jira's
//     calls are the 503 that says why;
//   - dev-api's half: the triage code's `jiraFetch` keeping the contract it had, the reads a route
//     can do without falling back only for Jira's refusal, the routes' paths and an answer's shape
//     through the whole chain, and that dev-api reads neither token any more;
//   - the page keeping its stale queue, the install needing no new rights, and both size budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { jiraService, jiraIssueKey, jiraFileName, JIRA_ATTACHMENT_MAX_BYTES } from '../ext-api/jira-service.mjs';
import { confluenceService } from '../ext-api/confluence-service.mjs';
import { devSettingsMissing } from '../dev-settings.mjs';
import { atlassianToken, atlassianRestPath } from '../ext-api/atlassian.mjs';
import {
  extHttpHandler, extHttpRoutes, EXT_HTTP_VERSION, EXT_HTTP_JIRA_BYTES, EXT_HTTP_JIRA_ATTACH,
} from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { GH_SERVICE_VERSION } from '../ext-api/github-service.mjs';
import { callCounter, k8sCall, shapeOf } from '../call-counter.mjs';
import {
  extServicesClient, EXT_SERVICES_VERSION, EXT_SERVICES_SINCE,
} from '../dev-api/external-services.mjs';
import { extApiObjects } from '../ext-api-install.mjs';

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
const extServer = read('ext-api/server.mjs');

/** One top-level function of a source, from its first line to the `}` that closes it. */
function slice(head, source = server) {
  const start = source.indexOf(head);

  assert.ok(start >= 0, `the source has ${ head }`);

  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}

/** Everything between two markers of dev-api's source. */
function between(from, to) {
  const start = server.indexOf(from);
  const end = server.indexOf(to, start);

  assert.ok(start >= 0 && end > start, `server.mjs has ${ from } before ${ to }`);

  return server.slice(start, end);
}

/** One entry of dev-api's route table, `['GET', /.../, handler]`, as written: one line, or until its `}],`. */
function routeEntry(head) {
  const start = server.indexOf(`  ${ head }`);

  assert.ok(start >= 0, `the route table has ${ head }`);
  const line = server.slice(start, server.indexOf('\n', start));

  if (/\],$/.test(line)) {
    return line.slice(0, -1);
  }

  // Since multi-user P1.1 an entry ends with its class: `}, 'p'],`.
  const end = /\n {2}\}(?:, '[^'\n]+')?\]/g;

  end.lastIndex = start;
  const closed = end.exec(server);

  return server.slice(start, closed.index + closed[0].length);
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

const failure = (status, message) => Object.assign(new Error(message), { status });

// ── A fake Jira and a fake Confluence ─────────────────────────────────────────────────────────
//
// Each call is recorded with whose token it carried - by name, so no test needs to print a token
// to say so - and with the host it went to, so a token sent anywhere else is seen.

const JIRA = 'https://jira.example';
const CONFLUENCE = 'https://confluence.example';
const TOKENS = {
  alice: { JIRA_TOKEN: 'jira_alice_DO_NOT_PRINT_0001', CONFLUENCE_TOKEN: 'conf_alice_DO_NOT_PRINT_0001' },
  bob:   { JIRA_TOKEN: 'jira_bob_DO_NOT_PRINT_000002', CONFLUENCE_TOKEN: 'conf_bob_DO_NOT_PRINT_000002' },
};
const ALL_TOKENS = Object.values(TOKENS).flatMap((t) => Object.values(t));
const b64 = (s) => Buffer.from(s).toString('base64');
const stores = (names, keys = ['JIRA_TOKEN', 'CONFLUENCE_TOKEN']) => ({
  items: names.map((n) => ({ metadata: { name: `dev-secrets-${ n }` }, data: Object.fromEntries(keys.map((k) => [k, b64(TOKENS[n][k])])) })),
});
/** One person's store, read by name, as ext-api's server.mjs reads it since multi-user phase 2 (person-store.mjs). */
const storeOf = (names, keys) => async(owner) => stores(names, keys).items.find((s) => s.metadata.name === `dev-secrets-${ owner }`) || null;

function fakeAtlassian() {
  const calls = [];
  const whose = (auth) => {
    for (const [name, held] of Object.entries(TOKENS)) {
      for (const [key, token] of Object.entries(held)) {
        if (auth === `Bearer ${ token }`) {
          return `${ name }:${ key === 'JIRA_TOKEN' ? 'jira' : 'confluence' }`;
        }
      }
    }

    return auth ? 'unknown' : 'none';
  };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const call = {
      origin: u.origin, method, path: `${ u.pathname }${ u.search }`, who: whose(headers.authorization), body: init.body, headers,
    };
    const p = u.pathname;

    calls.push(call);
    if (u.origin === JIRA) {
      if (p === '/rest/api/2/myself') {
        return json(200, { name: call.who });
      }
      if (p === '/rest/api/2/issue/SURE-1' && method === 'GET') {
        return json(200, {
          key:    'SURE-1',
          fields: {
            summary: 'The list is empty', status: { name: 'New' }, created: '2026-11-01T10:00:00.000+0000', updated: '2026-11-02T10:00:00.000+0000', description: 'It is.', labels: ['ui'], versions: [], fixVersions: [], comment: { comments: [{ id: '1', author: { displayName: 'Rep' }, body: 'Still empty' }] }, attachment: [{ id: '7', filename: 'shot.png', mimeType: 'image/png', size: 8, author: { name: 'rep' } }], customfield_10001: [{ value: 'UI' }],
          },
        });
      }
      if (p === '/rest/api/2/issue/SURE-1/transitions' && method === 'POST') {
        return new Response(null, { status: 204 });
      }
      if (p === '/rest/api/2/issue/SURE-1/transitions') {
        return json(200, { transitions: [{ id: '11', to: { name: 'In Triage' } }] });
      }
      if (p === '/rest/api/2/issue/SURE-404') {
        return json(404, { errorMessages: ['Issue Does Not Exist'] });
      }
      if (p === '/rest/api/2/html') {
        return new Response('<html>Service Unavailable</html>', { status: 503 });
      }
      // A Jira that says back what it was sent: the guard against a token in an answer.
      if (p === '/rest/api/2/echo') {
        return json(200, { sent: headers.authorization });
      }
      if (p === '/rest/api/2/attachment/7') {
        return json(200, {
          id: '7', filename: 'shot.png', mimeType: 'image/png', size: 8, content: `${ JIRA }/secure/attachment/7/shot.png`,
        });
      }
      if (p === '/rest/api/2/attachment/8') {
        return json(200, { id: '8', filename: 'x.har', content: 'https://elsewhere.example/attachment/8' });
      }
      if (p === '/rest/api/2/attachment/9') {
        return json(403, { errorMessages: ['You may not'] });
      }
      if (p === '/secure/attachment/7/shot.png') {
        return new Response(Buffer.from('PNGBYTES'), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
      }
      if (p === '/rest/api/2/issue/SURE-1/attachments' && method === 'POST') {
        const file = init.body.get('file');

        call.upload = { name: file.name, text: await file.text(), noCheck: headers['X-Atlassian-Token'] };

        return json(200, [{ filename: file.name }]);
      }

      return json(404, { errorMessages: [`Not here: ${ method } ${ p }`] });
    }
    if (u.origin === CONFLUENCE) {
      if (p === '/rest/api/content/search') {
        return json(200, {
          totalSize: 1, results: [{ id: '42', title: 'Fleet', space: { key: 'RAN' }, version: { when: 'w' }, _links: { webui: '/display/RAN/Fleet' } }],
        });
      }
      if (p === '/rest/api/content/42') {
        return json(200, {
          id: '42', title: 'Fleet', space: { key: 'RAN' }, version: { number: 3, when: 'w' }, _links: { webui: '/x' }, body: { view: { value: '<h2>Install</h2><p>Run it</p>' } }, ancestors: [{ title: 'Docs' }],
        });
      }
      if (p === '/rest/api/space') {
        return json(200, { results: [{ key: 'RAN' }] });
      }
      if (p === '/rest/api/echo') {
        return json(200, { sent: headers.authorization });
      }

      return json(404, { message: `Not here: ${ p }` });
    }

    // Anywhere else: a place that would keep what it was sent.
    return json(200, { kept: headers.authorization });
  }

  return { fetch, calls };
}

function made({
  names = ['alice'], keys, owner = names[0], asking,
} = {}) {
  const fake = fakeAtlassian();
  const ctx = { current: {} };
  const deps = {
    fetch: fake.fetch, store: storeOf(names, keys), asking: asking || (() => ({ owner, ...ctx.current })),
  };

  return {
    jira: jiraService({ ...deps, base: JIRA }), confluence: confluenceService({ ...deps, base: CONFLUENCE }), fake, ctx,
  };
}

// ── Jira and Confluence, in their new home ────────────────────────────────────────────────────

test('a Jira call is made with the token of the person it names, and one naming nobody with nobody\'s (multi-user phase 2, S18)', async() => {
  const { jira, confluence, fake, ctx } = made({ names: ['alice', 'bob'], owner: '' });

  ctx.current = { owner: 'bob' };
  assert.deepEqual(await jira.rest({ path: '/rest/api/2/myself' }), { status: 200, body: { name: 'bob:jira' } });
  ctx.current = { owner: 'alice', secretOwner: 'bob' };
  assert.equal((await jira.rest({ path: '/rest/api/2/myself' })).body.name, 'alice:jira', 'dev-api\'s DEV_SECRET_OWNER chooses nothing');
  // Nobody named: no store is read, nothing is sent, and the answer is the one for no token.
  const sent = fake.calls.length;

  ctx.current = { secretOwner: 'alice' };
  await assert.rejects(jira.rest({ path: '/rest/api/2/myself' }), (e) => e.status === 400 && /No Jira token/.test(e.message));
  assert.equal(fake.calls.length, sent);

  ctx.current = { owner: 'bob' };
  await confluence.rest('/rest/api/space');
  assert.equal(fake.calls.at(-1).who, 'bob:confluence', 'Confluence by the same rule, with its own key');

  // A caller whose own store holds no Jira token is not answered with anybody else's (onboarding P3, P-6): no token,
  // the 400 that asks them to connect theirs.
  const one = made({ names: ['alice'] });

  one.ctx.current = { owner: 'carol', secretOwner: 'alice' };
  await assert.rejects(one.jira.rest({ path: '/rest/api/2/myself' }), (e) => e.status === 400 && /No Jira token/.test(e.message));
  assert.ok([...fake.calls, ...one.fake.calls].every((c) => c.who !== 'unknown'));
});

test('a token is held a minute per person, never one for everybody, and nobody\'s store is never read', async() => {
  let lists = 0;
  const clock = { now: 0 };
  const ctx = { current: {} };
  const store = storeOf(['alice', 'bob']);
  const reader = atlassianToken({
    key:   'JIRA_TOKEN',
    store: async(owner) => {
      lists++;

      return store(owner);
    },
    asking: () => ctx.current,
    now:    () => clock.now,
  });

  assert.equal(await reader.token(), '');
  assert.equal(lists, 0, 'a call naming nobody reads no store');
  ctx.current = { owner: 'alice' };
  assert.equal(await reader.token(), TOKENS.alice.JIRA_TOKEN);
  ctx.current = { owner: 'bob' };
  assert.equal(await reader.token(), TOKENS.bob.JIRA_TOKEN, 'the second caller is not handed the first one\'s');
  ctx.current = { owner: 'alice' };
  await reader.token();
  assert.equal(lists, 2, 'held for the same caller');
  clock.now += 60_000;
  await reader.token();
  assert.equal(lists, 3, 'and asked again a minute on');
  assert.deepEqual(reader.values().sort(), [TOKENS.alice.JIRA_TOKEN, TOKENS.bob.JIRA_TOKEN].sort());
});

test('no token is the 400 that has always said what to do, for each', async() => {
  const { jira, confluence, fake } = made({ names: ['alice'], keys: [] });

  await assert.rejects(jira.rest({ path: '/rest/api/2/myself' }), (e) => e.status === 400 && e.message === 'No Jira token. Connect Jira when Workbench asks for it.');
  await assert.rejects(confluence.search(new URLSearchParams({ q: 'x' })), (e) => e.status === 400 && e.message === 'No Confluence token. Connect Confluence when Workbench asks for it.');
  assert.equal(fake.calls.length, 0, 'nothing was sent without one');
});

test('only a REST path on the product\'s own host is sent the token, and only GET, PUT and POST to Jira', async() => {
  const bad = ['', 'rest/api/2/myself', '/secure/Dashboard.jspa', '//elsewhere.example/rest/x', '/rest/../secure/x', '/rest/%2e%2e/secure/x', '/rest/api/2/x y', `/rest/${ 'a'.repeat(4000) }`];

  for (const p of bad) {
    assert.throws(() => atlassianRestPath(p, JIRA, 'no'), (e) => e.status === 400, JSON.stringify(p.slice(0, 30)));
  }
  assert.equal(atlassianRestPath('/rest/api/2/search?jql=filter%20%3D%201', JIRA, 'no'), '/rest/api/2/search?jql=filter%20%3D%201');
  assert.equal(atlassianRestPath('/rest/api/2/x', 'https://host.example/jira', 'no'), '/rest/api/2/x', 'a Jira under a path of its own');

  const { jira, confluence, fake } = made();

  await assert.rejects(jira.rest({ path: '/secure/x' }), (e) => e.status === 400 && /Only Jira REST paths/.test(e.message));
  await assert.rejects(confluence.rest('/rest/../x'), (e) => e.status === 400 && /Only Confluence REST paths/.test(e.message));
  for (const method of ['DELETE', 'PATCH']) {
    await assert.rejects(jira.rest({ method, path: '/rest/api/2/issue/SURE-1' }), (e) => e.status === 400, method);
  }
  assert.equal(fake.calls.length, 0);
});

test('Jira\'s answer is passed on whatever its status: JSON, null for a 204, text when it is not JSON', async() => {
  const { jira, fake } = made();

  assert.equal((await jira.rest({ path: '/rest/api/2/issue/SURE-1' })).body.key, 'SURE-1');
  assert.deepEqual(await jira.rest({ method: 'post', path: '/rest/api/2/issue/SURE-1/transitions', body: { transition: { id: '11' } } }), { status: 204, body: null });
  const sent = fake.calls.at(-1);

  assert.equal(sent.method, 'POST');
  assert.equal(sent.body, '{"transition":{"id":"11"}}');
  assert.equal(sent.headers['content-type'], 'application/json');
  assert.deepEqual(await jira.rest({ path: '/rest/api/2/issue/SURE-404' }), { status: 404, body: { errorMessages: ['Issue Does Not Exist'] } });
  assert.deepEqual(await jira.rest({ path: '/rest/api/2/html' }), { status: 503, body: '<html>Service Unavailable</html>' });
  assert.equal(fake.calls[0].headers['content-type'], undefined, 'a GET says no body');
});

test('an attachment\'s bytes come from Jira\'s own origin only, typed as Jira\'s record says', async() => {
  const { jira, fake } = made();
  const got = await jira.attachment('7');

  assert.equal(got.type, 'image/png');
  assert.equal(got.name, 'shot.png');
  assert.equal(Buffer.from(await got.response.arrayBuffer()).toString(), 'PNGBYTES');
  assert.deepEqual(fake.calls.map((c) => `${ c.origin }${ c.path } ${ c.who }`), [
    `${ JIRA }/rest/api/2/attachment/7 alice:jira`, `${ JIRA }/secure/attachment/7/shot.png alice:jira`,
  ]);

  await assert.rejects(jira.attachment('8'), (e) => e.status === 502 && /not Jira/.test(e.message));
  assert.ok(!fake.calls.some((c) => c.origin === 'https://elsewhere.example'), 'the token was not sent where the record pointed');
  await assert.rejects(jira.attachment('9'), (e) => e.status === 403 && /Jira answered 403/.test(e.message));
  await assert.rejects(jira.attachment('7/../8'), (e) => e.status === 400);
});

test('a file goes onto an issue as Jira\'s multipart wants it, with the no-check header; a bad name or no bytes is refused', async() => {
  const { jira, fake } = made();

  assert.deepEqual(await jira.attach('sure-1', 'repro.webm', Buffer.from('VIDEO')), { status: 200, body: [{ filename: 'repro.webm' }] });
  assert.deepEqual(fake.calls.at(-1).upload, { name: 'repro.webm', text: 'VIDEO', noCheck: 'no-check' });
  assert.equal(fake.calls.at(-1).path, '/rest/api/2/issue/SURE-1/attachments');

  for (const name of ['', '../x', 'a/b', 'a\\b', 'a\nb', '..']) {
    assert.throws(() => jiraFileName(name), (e) => e.status === 400, JSON.stringify(name));
  }
  assert.throws(() => jiraIssueKey('SURE-1/../x'), (e) => e.status === 400);
  await assert.rejects(jira.attach('SURE-1', 'x.png', Buffer.alloc(0)), (e) => e.status === 400);
  const calls = fake.calls.length;
  const big = { length: JIRA_ATTACHMENT_MAX_BYTES + 1 };

  await assert.rejects(jira.attach('SURE-1', 'x.webm', big), (e) => e.status === 413);
  assert.equal(fake.calls.length, calls);
});

test('Confluence: a search is words as words with links on Confluence\'s own address, a page is text, and its refusal keeps its status', async() => {
  const { confluence, fake } = made();
  const found = await confluence.search(new URLSearchParams({ q: 'fleet "upgrade"', space: 'RAN', limit: '3' }));

  assert.deepEqual(found, {
    cql: 'text ~ "fleet \\"upgrade\\"" AND type = page AND space = "RAN"', total: 1, results: [{ id: '42', title: 'Fleet', space: 'RAN', updated: 'w', url: `${ CONFLUENCE }/display/RAN/Fleet` }],
  });
  assert.match(fake.calls[0].path, /^\/rest\/api\/content\/search\?cql=.*&limit=3&expand=space,version$/);
  const page = await confluence.page('42');

  assert.equal(page.text, '## Install\nRun it');
  assert.deepEqual(page.ancestors, ['Docs']);
  assert.equal(page.url, `${ CONFLUENCE }/x`);
  await assert.rejects(confluence.search(new URLSearchParams()), (e) => e.status === 400 && /Say what to search for/.test(e.message));
  await assert.rejects(confluence.page('43'), (e) => e.status === 404 && /Confluence answered 404/.test(e.message));
  await assert.rejects(confluence.page('x'), (e) => e.status === 400);
  assert.ok(fake.calls.every((c) => c.method === 'GET'), 'read-only');
  // No default server: with the setting unset, each answers 400 naming it, and asks nothing of anybody.
  const unset = { fetch: async() => assert.fail('nothing is fetched'), secrets: async() => ({ items: [] }) };

  await assert.rejects(confluenceService(unset).search(new URLSearchParams('q=fleet')), (e) => e.status === 400 && /confluenceBase is not set/.test(e.message));
  await assert.rejects(confluenceService({ ...unset, base: () => '' }).page('42'), (e) => e.status === 400 && /confluenceBase/.test(e.message));
  await assert.rejects(jiraService(unset).rest({ path: '/rest/api/2/myself' }), (e) => e.status === 400 && /Jira is not connected: jiraBase is not set/.test(e.message));
  await assert.rejects(jiraService(unset).attachment('7'), (e) => e.status === 400 && /jiraBase/.test(e.message));
  assert.doesNotMatch(read('ext-api/jira-service.mjs') + read('ext-api/confluence-service.mjs'), /BASE_DEFAULT|https:\/\/(jira|confluence)\./);
});

// ── Over HTTP ─────────────────────────────────────────────────────────────────────────────────

/** GitHub's half, which B1's tests run whole: here only what the handler asks of it. */
const quietGithub = () => ({ heard: () => {}, tokens: () => [] });

/** The HTTP handler on a port, with all three services and a gate that lets `Bearer good` and `Bearer minted-1` in. */
async function listening(parts, als) {
  const gate = {
    check:  async(header) => (['Bearer good', 'Bearer minted-1'].includes(header) ? { ok: true, user: 'system:serviceaccount:dev-system:dev-api' } : { ok: false, status: 401, reason: 'Who are you?' }),
    report: () => ({}),
  };
  const srv = http.createServer(extHttpHandler({
    service: quietGithub(), jira: parts.jira, confluence: parts.confluence, auth: gate, calls: callCounter(), asking: als, openapi: EXT_OPENAPI,
  }));

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${ srv.address().port }`, close: () => new Promise((resolve) => srv.close(resolve)) };
}

const concrete = (spec) => spec.replace('{key}', 'SURE-1').replace('{id}', '7').replace('{pageId}', '42');

test('over HTTP: every Jira and Confluence route, as each owner, and no answer carries a token - one that Jira says back is withheld', async() => {
  const als = new AsyncLocalStorage();
  const parts = made({ names: ['alice', 'bob'], asking: () => als.getStore() || {} });
  const at = await listening(parts, als);
  const seen = [];
  const ask = (target, init = {}) => fetch(`${ at.url }${ target }`, {
    ...init, headers: {
      authorization: 'Bearer good', 'x-dev-owner': 'alice', ...(init.headers || {}),
    },
  });

  try {
    const health = await fetch(`${ at.url }/`);

    assert.equal(health.headers.get('x-external-services-api'), String(EXT_HTTP_VERSION));
    // Step B3 added the workspaces' credentials beside the three.
    assert.deepEqual((await health.json()).serves, ['github', 'jira', 'confluence', 'credentials']);

    const paths = Object.keys(EXT_OPENAPI.paths).filter((p) => /^\/(jira|confluence)\//.test(p));

    assert.deepEqual(paths, ['/jira/rest', '/jira/attachments/{id}', '/jira/issues/{key}/attachments', '/confluence/search', '/confluence/pages/{pageId}', '/confluence/rest']);
    for (const owner of ['bob', '', 'alice']) {
      for (const spec of paths) {
        for (const verb of Object.keys(EXT_OPENAPI.paths[spec])) {
          let target = concrete(spec);
          let init = { method: verb.toUpperCase(), headers: { 'x-dev-owner': owner } };

          if (spec === '/jira/rest') {
            init = { ...init, body: JSON.stringify({ path: '/rest/api/2/myself' }) };
          }
          if (spec === '/jira/issues/{key}/attachments') {
            target += '?name=a.txt';
            init = { ...init, body: Buffer.from('A'), headers: { ...init.headers, 'content-type': 'application/octet-stream' } };
          }
          if (spec === '/confluence/search') {
            target += '?q=fleet';
          }
          if (spec === '/confluence/rest') {
            target += `?path=${ encodeURIComponent('/rest/api/space') }`;
          }
          const sent = parts.fake.calls.length;
          const resp = await ask(target, init);

          // Since version 8 (multi-user phase 2, S18) a call naming nobody is refused, and nothing is sent for it.
          assert.equal(resp.status, owner ? 200 : 400, `${ verb } ${ target } as ${ owner || 'nobody' }`);
          seen.push(`${ resp.status } ${ JSON.stringify([...resp.headers]) } ${ await resp.text() }`);
          assert.equal(parts.fake.calls.length > sent, Boolean(owner), `${ verb } ${ target } as ${ owner || 'nobody' }`);
        }
      }
    }
    // Whose token: the owner header chose it, over HTTP as in the factory.
    const mine = await ask('/jira/rest', { method: 'POST', headers: { 'x-dev-owner': 'bob' }, body: JSON.stringify({ path: '/rest/api/2/myself' }) });

    assert.deepEqual(await mine.json(), { status: 200, body: { name: 'bob:jira' } });

    // A Jira and a Confluence that echo what they were sent: withheld rather than sent.
    for (const [target, init] of [
      ['/jira/rest', { method: 'POST', body: JSON.stringify({ path: '/rest/api/2/echo' }) }],
      [`/confluence/rest?path=${ encodeURIComponent('/rest/api/echo') }`, {}],
    ]) {
      const echo = await ask(target, { ...init, headers: { 'x-dev-owner': 'bob' } });
      const text = await echo.text();

      seen.push(text);
      assert.equal(echo.status, 500, target);
      assert.match(text, /withheld/);
    }
    // The bytes routes, which are not JSON.
    const bytes = await ask('/jira/attachments/7');

    assert.equal(bytes.headers.get('content-type'), 'image/png');
    assert.equal(bytes.headers.get('x-jira-status'), '200');
    assert.equal(await bytes.text(), 'PNGBYTES');
    const refused = await ask('/jira/attachments/9');

    assert.equal(refused.status, 403, 'Jira\'s refusal is the route\'s status');
    assert.equal(refused.headers.get('x-caller-refused'), null, 'and not marked as the caller refused');
    assert.match((await refused.json()).error, /Jira answered 403/);
    const upload = await ask('/jira/issues/SURE-1/attachments?name=repro.webm', { method: 'POST', body: Buffer.from('VIDEO'), headers: { 'content-type': 'application/octet-stream' } });

    assert.deepEqual(await upload.json(), { status: 200, body: [{ filename: 'repro.webm' }] });
    assert.equal(parts.fake.calls.at(-1).upload.text, 'VIDEO');
    const lowercase = await ask('/jira/issues/sure-1/attachments?name=x', { method: 'POST', body: 'A' });

    assert.equal(lowercase.status, 404, 'a key is upper case on this route, as dev-api sends it');
  } finally {
    await at.close();
  }
  const all = seen.join('\n');

  assert.ok(seen.length >= 20, `${ seen.length } answers read`);
  for (const token of ALL_TOKENS) {
    assert.ok(!all.includes(token), 'a token appeared in an answer');
    assert.ok(!all.includes(b64(token)), 'a token appeared base64\'d in an answer');
  }
});

test('the spec and the routes agree for Jira and Confluence', () => {
  const table = extHttpRoutes({}, {}, {}, {}, {});

  for (const [spec, ops] of Object.entries(EXT_OPENAPI.paths).filter(([p]) => /^\/(jira|confluence)\//.test(p))) {
    for (const verb of Object.keys(ops)) {
      const target = concrete(spec);
      const served = table.some(([method, re]) => method === verb.toUpperCase() && re.test(target))
        || (verb === 'get' && EXT_HTTP_JIRA_BYTES.test(target))
        || (verb === 'post' && EXT_HTTP_JIRA_ATTACH.test(target));

      assert.ok(served, `${ verb } ${ spec }`);
    }
  }
  assert.equal(EXT_OPENAPI.info.version, String(EXT_HTTP_VERSION));
});

// ── Counting, and the version ─────────────────────────────────────────────────────────────────

test('the service counts its Jira and Confluence calls by the hosts it was pointed at', () => {
  const keyOfCall = built({
    ROOT:        'https://kubernetes.default.svc',
    k8sCall,
    shapeOf,
    hostOf:      (base) => (base ? new URL(base).host : ''),
    devSettings: () => ({ jiraBase: JIRA, confluenceBase: CONFLUENCE }),
  }, slice('function keyOfCall(', extServer), 'keyOfCall');

  assert.equal(keyOfCall('GET', `${ JIRA }/rest/api/2/search?jql=x`), 'jira:rest GET');
  assert.equal(keyOfCall('POST', `${ JIRA }/rest/api/2/issue/SURE-1/comment`), 'jira:rest POST');
  assert.equal(keyOfCall('GET', `${ JIRA }/secure/attachment/7/shot.png`), 'jira:rest GET', 'an attachment\'s bytes are a Jira call');
  assert.equal(keyOfCall('GET', `${ CONFLUENCE }/rest/api/content/search`), 'confluence:rest GET');
  assert.equal(keyOfCall('POST', 'https://api.github.com/graphql'), 'github:graphql');
  // Where each is, the cluster's settings, read when a call is made: DEV_JIRA_BASE and DEV_CONFLUENCE_BASE still win (dev-settings.mjs).
  assert.match(extServer, /base: +\(\) => devSettings\(\)\.jiraBase,/);
  assert.match(extServer, /base: +\(\) => devSettings\(\)\.confluenceBase,/);
  assert.match(extServer, /devSettingsUse\(devSettingsFrom\(\{\}, process\.env\)\);/);
  assert.match(extServer, /jira,\n\s+confluence,\n(\s+connections,\n)?\s+auth,/, 'both are handed to the HTTP layer');
});

test('the version: the service says 2 or later, GitHub\'s frames keep 1, and dev-api wants 2 for Jira and Confluence and 1 for GitHub', () => {
  // Step B3 moved it to 3, for the credentials, and left Jira's and Confluence's at 2.
  assert.ok(EXT_HTTP_VERSION >= 2);
  assert.equal(GH_SERVICE_VERSION, 1);
  assert.equal(EXT_SERVICES_VERSION, EXT_HTTP_VERSION);
  assert.equal(EXT_SERVICES_SINCE.github, 1);
  assert.equal(EXT_SERVICES_SINCE.jira, 2);
  assert.equal(EXT_SERVICES_SINCE.confluence, 2);
});

// ── dev-api's client ──────────────────────────────────────────────────────────────────────────

async function fakeService(respond) {
  const seen = [];
  const srv = http.createServer(async(req, res) => {
    const chunks = [];

    for await (const chunk of req) {
      chunks.push(chunk);
    }
    seen.push({
      method: req.method, url: req.url, headers: req.headers, bytes: Buffer.concat(chunks),
    });
    await respond(req, res, seen.length);
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${ srv.address().port }`, seen, close: () => new Promise((resolve) => srv.close(resolve)) };
}

async function closedPort() {
  const srv = http.createServer();

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();

  await new Promise((resolve) => srv.close(resolve));

  return `http://127.0.0.1:${ port }`;
}

const answerJson = (res, status, body, version = EXT_SERVICES_VERSION) => {
  res.writeHead(status, { 'content-type': 'application/json', ...(version ? { 'x-external-services-api': String(version) } : {}) });
  res.end(JSON.stringify(body));
};

function clientOf(url) {
  const clock = { now: 1_000_000 };
  const client = extServicesClient({
    url,
    fetch:       globalThis.fetch,
    mint:        async() => ({ token: 'minted-1', expiresAt: clock.now + 3_600_000 }),
    secretOwner: 'alice',
    now:         () => clock.now,
    sleep:       async(ms) => {
      clock.now += ms;
    },
  });
  // Multi-user P2.4: a call that names nobody is refused before it is sent; each call here is someone's unless it says.
  const someone = (fn) => (p, options = {}) => fn(p, { owner: 'bob', ...options });

  return {
    clock,
    client: {
      ...client, call: someone(client.call), raw: someone(client.raw),
    },
  };
}

test('a B1 service: Jira and Confluence are the 503 that says why, GitHub is still answered, and nothing is marked down', async() => {
  const old = await fakeService((req, res) => answerJson(res, req.url === '/jira/rest' ? 404 : 200, req.url === '/jira/rest' ? { error: 'No such path.' } : { login: 'alice' }, 1));
  const { client } = clientOf(old.url);

  try {
    await assert.rejects(client.call('/jira/rest', { method: 'POST', what: 'jira', body: {} }), (e) => e.status === 503 && e.unavailable
      && e.message === 'external-services-api is not answering (it speaks version 1, and Jira is served from version 2), so Jira cannot be reached from dev-api; trying again.');
    await assert.rejects(client.call('/confluence/search?q=x', { what: 'confluence' }), (e) => e.unavailable && /so Confluence cannot be reached/.test(e.message));
    assert.equal(client.waiting(), false, 'the GitHub loops have no window to wait out');
    assert.deepEqual(await client.call('/github/viewer'), { login: 'alice' }, 'GitHub is answered by the service that serves it');
    assert.equal(client.report().reachable, true);
    assert.match(client.report().lastError, /is served from version 2/);
    assert.deepEqual(client.report().since, EXT_SERVICES_SINCE);
  } finally {
    await old.close();
  }

  const nobody = clientOf(await closedPort());

  await assert.rejects(nobody.client.call('/jira/rest', { method: 'POST', what: 'jira', body: {} }), (e) => e.status === 503 && /ECONNREFUSED/.test(e.message) && /so Jira cannot be reached from dev-api/.test(e.message));
  assert.equal(nobody.client.waiting(), true, 'no service at all is the window');
});

test('the client sends a file\'s bytes as they are, and the service\'s own errors pass through with their status', async() => {
  const svc = await fakeService((req, res, n) => (n === 1 ? answerJson(res, 200, { status: 200, body: [] }) : answerJson(res, 400, { error: 'No Jira token. Add JIRA_TOKEN in Settings.' })));
  const { client } = clientOf(svc.url);

  try {
    await client.call('/jira/issues/SURE-1/attachments?name=a.png', {
      method: 'POST', what: 'jira', bytes: Buffer.from([0, 1, 2, 255]), owner: 'bob',
    });
    const [sent] = svc.seen;

    assert.equal(sent.headers['content-type'], 'application/octet-stream');
    assert.deepEqual([...sent.bytes], [0, 1, 2, 255]);
    assert.equal(sent.headers['x-dev-owner'], 'bob');
    await assert.rejects(client.call('/jira/rest', { method: 'POST', what: 'jira', body: {} }), (e) => e.status === 400 && !e.unavailable && /No Jira token/.test(e.message));
  } finally {
    await svc.close();
  }
});

// ── dev-api's half ────────────────────────────────────────────────────────────────────────────

/**
 * dev-api's Jira and Confluence client block and its triage helpers, taken out of its source and
 * run against `extServices` - a real client, in the end-to-end tests below.
 */
function devApiJira({ extServices, owner = '', disk = {} }) {
  const stubs = {
    extServices,
    githubOwner:        async(asked) => asked ?? owner,
    failure,
    process:            { env: {} },
    reviewStore:        () => '/store',
    partsRoot:          () => '/store',
    partsPerson:        () => null,
    readStoreDoc:       (file) => disk[file] ?? null,
    writeStoreDoc:      (file, value) => {
      disk[file] = value;
    },
    fs:                 disk.fs || fs,
    path,
    WORKSPACES_ROOT:    '/nowhere',
    workspaceMediaPath: disk.media || (() => ''),
    console:            { error: () => {} },
    // The cluster's settings as this cluster would have them: placeholders for the team's field, value and triage lead.
    devSettings:        () => ({
      jiraBase: 'https://jira.example.com', jiraQueue: { teamField: 'customfield_10001', team: 'UI' }, jiraTriageOwner: { login: 'triage-lead', label: 'Triage Lead' },
    }),
    devSettingsMissing,
    // The Lab's page hold, made as the section is evaluated (multi-user P2.12): not this test's.
    labPagesBy:         () => async() => ({}),
  };
  // The client ends where the Releases page's reads begin: they are another reader of Confluence, not the client, and
  // their caches are made when the section is evaluated.
  const client = between('// ── Jira and Confluence, through external-services-api', '// The Releases page (releases-read.mjs says why');
  const triage = between('// ── Jira triage: the steps the team\'s process runs a bug through', '// ── GitHub, through external-services-api');
  const names = ['jiraBase', 'JIRA_ATTACHMENT_MAX', 'atlassianCall', 'jiraFetch', 'jiraOr', 'confluenceCall', 'jiraKey', 'jiraTeamOf', 'jiraStateChecks', 'businessDaysSince', 'jiraTeamField', 'jiraTeam', 'jiraTriageOwner', 'attachJiraFile', 'jiraChanges'];

  return built(stubs, `${ client }\n${ triage }`, `{ ${ names.join(', ') } }`);
}

/** A route of dev-api's table, built over `fns`. */
function devApiRoute(head, fns) {
  return built(fns, `const entry = ${ routeEntry(head).trim() };`, 'entry')[2];
}

test('dev-api\'s jiraFetch keeps the contract the triage code was written against', async() => {
  const sent = [];
  let answer = { status: 200, body: { key: 'SURE-1' } };
  const extServices = {
    call: async(p, options) => {
      sent.push({ path: p, ...options });

      return answer;
    },
  };
  const { jiraFetch, jiraOr, confluenceCall } = devApiJira({ extServices, owner: 'bob' });

  assert.deepEqual(await jiraFetch('/rest/api/2/issue/SURE-1?fields=status'), { key: 'SURE-1' });
  assert.deepEqual(sent[0], {
    path: '/jira/rest', what: 'jira', method: 'POST', body: { method: 'GET', path: '/rest/api/2/issue/SURE-1?fields=status' }, bytes: undefined, owner: 'bob',
  });
  // The triage code sends JSON text, the passthrough an object: both arrive as JSON.
  await jiraFetch('/rest/api/2/issue/SURE-1', { method: 'put', body: JSON.stringify({ fields: { labels: ['x'] } }) });
  assert.deepEqual(sent[1].body, { method: 'PUT', path: '/rest/api/2/issue/SURE-1', body: { fields: { labels: ['x'] } } });
  await jiraFetch('/rest/api/2/issue/SURE-1/comment', { method: 'POST', body: { body: 'hi' } });
  assert.deepEqual(sent[2].body.body, { body: 'hi' });

  answer = { status: 204, body: null };
  assert.equal(await jiraFetch('/rest/api/2/issue/SURE-1/transitions', { method: 'POST', body: '{}' }), null);
  answer = { status: 404, body: { errorMessages: ['Issue Does Not Exist'] } };
  await assert.rejects(jiraFetch('/rest/api/2/issue/SURE-404'), (e) => e.status === 404 && e.message === 'Jira answered 404: {"errorMessages":["Issue Does Not Exist"]}');
  answer = { status: 503, body: '<html>down</html>' };
  await assert.rejects(jiraFetch('/rest/api/2/x'), (e) => e.status === 503 && !e.unavailable && e.message === 'Jira answered 503: <html>down</html>', 'Jira\'s own 503 is not the service\'s');

  const soft = jiraOr([]);

  assert.deepEqual(soft(failure(404, 'Jira answered 404')), [], 'Jira\'s refusal falls back, as it did');
  assert.throws(() => soft(Object.assign(new Error('external-services-api is not answering'), { status: 503, unavailable: true })), (e) => e.unavailable, 'the service not answering does not');

  await confluenceCall('/confluence/search?q=x');
  assert.deepEqual(sent.at(-1), {
    path: '/confluence/search?q=x', what: 'confluence', method: 'GET', body: undefined, bytes: undefined, owner: 'bob',
  });
});

test('end to end: a dev-api route through its client, the caller check and the service to Jira, and the answer\'s shape as before', async() => {
  const als = new AsyncLocalStorage();
  const parts = made({ names: ['alice', 'bob'], asking: () => als.getStore() || {} });
  const at = await listening(parts, als);
  const { client } = clientOf(at.url);
  const fns = devApiJira({ extServices: client, owner: 'bob' });

  try {
    const detail = await devApiRoute('[\'GET\', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/detail$/', fns)(['', 'sure-1']);

    assert.deepEqual(Object.keys(detail), ['key', 'url', 'summary', 'status', 'priority', 'assignee', 'reporter', 'created', 'updated', 'description', 'labels', 'components', 'affectsVersions', 'fixVersions', 'resolution', 'links', 'team', 'ageDays', 'checks', 'comments', 'attachments']);
    assert.equal(detail.url, 'https://jira.example.com/browse/SURE-1');
    assert.equal(detail.team, 'UI');
    assert.deepEqual(detail.attachments.map((a) => a.url), ['/jira-attachment/7/shot.png'], 'still this service\'s route for the bytes');
    assert.deepEqual(detail.comments.map((c) => c.body), ['Still empty']);
    assert.ok(detail.checks.some((c) => c.field === 'affectsVersions'));
    assert.equal(parts.fake.calls.at(-1).who, 'bob:jira', 'the owner dev-api placed its caller as');

    const options = await devApiRoute('[\'GET\', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/options$/', fns)(['', 'SURE-1']);

    assert.deepEqual(options.transitions, [{ id: '11', name: 'In Triage' }]);
    assert.deepEqual(options.linkTypes, [], 'what Jira refused falls back, as before');
    assert.deepEqual(options.defaults, { assignee: 'triage-lead', assigneeLabel: 'Triage Lead', team: 'UI' });

    const search = await devApiRoute('[\'GET\', /^\\/confluence\\/search$/', fns)([], new URL('http://dev-api/confluence/search?q=fleet&limit=2'));

    assert.equal(search.results[0].url, `${ CONFLUENCE }/display/RAN/Fleet`);
    assert.match(parts.fake.calls.at(-1).path, /limit=2/, 'the query passed on as it came');
    const page = await devApiRoute('[\'GET\', /^\\/confluence\\/pages\\/(\\d+)$/', fns)(['', '42']);

    assert.equal(page.title, 'Fleet');
  } finally {
    await at.close();
  }

  // With nothing answering, the reads a route can do without do not hide it: the route is the 503.
  const down = devApiJira({ extServices: clientOf(await closedPort()).client, owner: 'bob' });

  await assert.rejects(devApiRoute('[\'GET\', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/options$/', down)(['', 'SURE-1']), (e) => e.status === 503 && e.unavailable && /so Jira cannot be reached/.test(e.message));
});

test('a file from a workspace goes to the service as bytes with its name; one too long is a 413 before it is read', async() => {
  const sent = [];
  const disk = {
    media: (ws, rel) => (rel === 'jira/repro.webm' ? `/w/${ ws }/artifacts/jira/repro.webm` : ''),
    fs:    {
      statSync:     () => ({ size: 5 }),
      readFileSync: () => Buffer.from('VIDEO'),
    },
  };
  const fns = devApiJira({
    extServices: {
      call: async(p, options) => {
        sent.push({ path: p, ...options });

        return { status: 200, body: [{ filename: 'repro.webm' }] };
      },
    },
    disk,
  });

  assert.equal(await fns.attachJiraFile('SURE-1', 'lte-sure-1', '/workspaces/lte-sure-1/artifacts/jira/repro.webm'), 'repro.webm');
  assert.equal(sent[0].path, '/jira/issues/SURE-1/attachments?name=repro.webm');
  assert.equal(sent[0].what, 'jira');
  assert.equal(String(sent[0].bytes), 'VIDEO');
  assert.equal(disk['/store/.jira/changes.json'].changes[0].comment, 'attached repro.webm', 'recorded in dev-api\'s own log, as before');

  disk.fs.statSync = () => ({ size: fns.JIRA_ATTACHMENT_MAX + 1 });
  disk.fs.readFileSync = () => assert.fail('a file too long was read');
  await assert.rejects(fns.attachJiraFile('SURE-1', 'lte-sure-1', 'jira/repro.webm'), (e) => e.status === 413);
  assert.equal(fns.JIRA_ATTACHMENT_MAX, JIRA_ATTACHMENT_MAX_BYTES, 'the two services agree on the most of one file');
});

test('dev-api\'s routes keep their paths, the page\'s topic is dev-api\'s own disk, and the passthroughs run as the caller', () => {
  for (const route of [
    "['GET', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/detail$/",
    "['GET', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/options$/",
    "['POST', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/recommendation$/",
    "['GET', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/recommendation$/",
    "['PUT', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/recommendation$/",
    "['POST', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/recommendation\\/github$/",
    "['POST', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/recommendation\\/dismiss$/",
    "['POST', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/apply$/",
    "['POST', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/attach$/",
    "['GET', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/run\\/([a-z]+)$/",
    "['POST', /^\\/my-work\\/jira\\/([A-Za-z]+-\\d+)\\/run\\/([a-z]+)$/",
    "['GET', /^\\/my-work\\/jira\\/changes$/",
    "['DELETE', /^\\/my-work\\/jira\\/changes$/",
    "['GET', /^\\/confluence\\/search$/",
    "['GET', /^\\/confluence\\/pages\\/(\\d+)$/",
    "url.pathname.startsWith('/jira/') && ['GET', 'PUT', 'POST'].includes(req.method)",
    'const jiraAsset = /^\\/jira-attachment\\/(\\d+)(?:\\/.*)?$/.exec(url.pathname);',
    "url.pathname.startsWith('/confluence/rest/') && req.method === 'GET'",
  ]) {
    assert.ok(server.includes(route), route);
  }
  // The one Jira topic a page watches is dev-api's log of what it changed: its shape cannot move.
  assert.ok(server.includes('[/^\\/my-work\\/jira\\/changes$/, 30_000],'));
  assert.doesNotMatch(slice('function jiraChanges('), /jiraFetch|atlassianCall|extServices/);
  assert.match(server, /send\(res, 200, \{ answer: await callerRequest\.run\(req, \(\) => jiraFetch\(rest, \{ method: req\.method, \.\.\.\(body \? \{ body \} : \{\}\) \}\)\) \}\);/);
  assert.match(server, /send\(res, 200, \{ answer: await callerRequest\.run\(req, \(\) => confluenceCall\(`\/confluence\/rest\?path=\$\{ encodeURIComponent\(asked\) \}`\)\) \}\);/);
  assert.match(server, /await extServices\.raw\(`\/jira\/attachments\/\$\{ jiraAsset\[1\] \}`, \{ what: 'jira', owner: await personOwnerOf\(req\), timeoutMs: 125_000 \}\);/);
  // Filing an agent's conclusion does not fail for want of Jira: the status is left null.
  assert.match(server, /const issue = await jiraFetch\(`\/rest\/api\/2\/issue\/\$\{ key \}\?fields=status`\)\.catch\(\(\) => null\);/);
  assert.equal((server.match(/jiraFetch\([^;]*\.catch\(\(\) => (null|\[\])\)/g) || []).length, 1, 'every other soft read lets the service\'s 503 through');
});

test('dev-api reads neither token and calls neither service itself', () => {
  const bundle = devApiSource();

  assert.doesNotMatch(server, /JIRA_TOKEN'\)|CONFLUENCE_TOKEN'\)/, 'no read of either key');
  assert.doesNotMatch(bundle, /jiraToken|confluenceTokenCache|confluenceFetch|X-Atlassian-Token|\bCONFLUENCE_BASE\b/);
  assert.doesNotMatch(bundle, /searchCql|pageText|pageAnswer/, 'Confluence\'s helpers left dev-api\'s bundle');
  assert.doesNotMatch(server, /from '\.\/confluence\.mjs'/);
  assert.ok(!fs.existsSync(path.join(here, '..', 'dev-api', 'confluence.mjs')));
  // The counters still name both, so a call made from here after all would show as what it is.
  const keyOfServerCall = built({ ROOT: 'https://kubernetes.default.svc', k8sCall, shapeOf }, slice('function keyOfServerCall('), 'keyOfServerCall');

  assert.equal(keyOfServerCall('GET', 'https://jira.example.com/rest/api/2/myself'), 'jira:rest');
  assert.equal(keyOfServerCall('GET', 'https://confluence.example.com/rest/api/space'), 'confluence:rest');
  assert.equal(keyOfServerCall('POST', 'http://external-services-api.dev-system.svc:8080/jira/rest'), 'http:external-services-api.dev-system.svc');
  // One Jira and one Confluence address in dev-api, dev-settings.mjs's fixed servers (the person, 2026-11-30): the links an
  // answer carries are built from the jiraBase setting, which is that server unless the ConfigMap or env names another.
  assert.equal((bundle.match(/https:\/\/jira\./g) || []).length, 1);
  assert.equal((bundle.match(/https:\/\/confluence\./g) || []).length, 1);
});

// ── The page, the install, the sizes ──────────────────────────────────────────────────────────

test('the page: a queue already drawn stays drawn when the service is not answering, and 5xx is not "no token"', () => {
  const jira = read('jira.ts');
  // My Work's Jira tab is the SURE bugs widget since the editable home: its read is the shared store's.
  const page = read('components/home/widgets/JiraWidget.vue');
  const store = read('home/home-data.ts');
  const api = read('api.ts');
  const refresh = store.slice(store.indexOf('export async function readJira('), store.indexOf('\n}\n', store.indexOf('export async function readJira(')));

  assert.ok(refresh.includes('jiraQueue('), 'the widget\'s read is found');

  // Since C4a the error also says whether ui-aggregator-api's 404 or 503 was dev-api's own answer; since P1.3 a
  // 401 that dev-api could not prove the caller of says to reload instead of dev-api's words.
  // Since multi-user R2 (P2.15) the 409's `finish` is taken between the two (multiuser-p2-gate).
  assert.match(api, /const message = resp\.status === 401 && data\?\.unproven \? UNPROVEN_MESSAGE : data\.message \|\| data\.error \|\| `HTTP \$\{ resp\.status \}`;\n(?:[^\n]*\n){0,3}\n\s+throw Object\.assign\(new Error\(message\), \{ status: resp\.status, /);
  // Since step B4b the queue is assembled by jira-queue.mjs, in dev-api and (for a dev-api older than
  // its route) in the page: a refusal of myself (4xx) is "no token", anything else is thrown.
  assert.match(read('jira-queue.mjs'), /if \(e\?\.unavailable \|\| !\(Number\(e\?\.status\) >= 400 && Number\(e\?\.status\) < 500\)\) \{\n\s+throw e;\n\s+\}\n\n\s+return null;/);
  assert.match(jira, /if \(Number\(\(e as \{ status\?: number \}\)\?\.status\) !== 404\) \{\n\s+throw e;\n\s+\}/);
  assert.doesNotMatch(refresh, /home\.jira\.queue = null/, 'an error does not throw away what was drawn');
  assert.match(refresh, /home\.jira\.error = \(e as Error\)\?\.message \|\| String\(e\);/);
  assert.match(page, /v-if="jira\.error"\n\s+color="warning"\n\s+data-testid="my-work-jira-error"/);
  assert.match(page, /data-testid="my-work-connect-jira"/);
  assert.match(page, /data-testid="my-work-jira-who"/);
  assert.match(read('components/JiraTriage.vue'), /data-testid="jira-triage-status"/);
});

test('the install needs no new rights: a person\'s one store carries both keys', () => {
  const o = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/var/lib/rancher/dev-workspaces' });

  // Since P1 (2026-11-28) the cluster's settings, one ConfigMap by name, for where Jira and Confluence are; since R2
  // (P2.15, S18) no LIST of the stores, which are read by name in each person's namespace.
  assert.deepEqual(o.role.rules, [{ apiGroups: [''], resources: ['configmaps'], resourceNames: ['dev-settings'], verbs: ['get'] }]);
  assert.deepEqual(o.clusterRole.rules, [{ apiGroups: ['authentication.k8s.io'], resources: ['tokenreviews'], verbs: ['create'] }]);
  const env = o.deployment.spec.template.spec.containers[0].env;

  assert.ok(!env.some((e) => /TOKEN|JIRA|CONFLUENCE/.test(e.name)), 'no token, and the default addresses');
  assert.doesNotMatch(extServer, /labelSelector=/, 'no store is found by label');
});

test('both size budgets hold, and Jira and Confluence moved from one bundle to the other', () => {
  const devSource = devApiSource();
  const extSource = shipped('ext-api.generated.ts', 'EXT_API_SERVER');
  // Since dev-api went behind a loader, its PUT carries the loader and the gzipped server rather than
  // the server itself (tests/dev-api-size.test.mjs), and that is what the budget is about.
  const dev = devApiAsSent();
  const ext = JSON.stringify({ 'server.mjs': extSource }).length;

  assert.ok(dev < 900_000, `dev-api as the PUT carries it: ${ dev }`);
  assert.ok(ext < 350_000, `external-services-api as the PUT carries it: ${ ext }`);
  for (const name of ['function jiraService(', 'function confluenceService(', 'function atlassianToken(', 'function searchCql(', 'function pageText(']) {
    assert.ok(extSource.includes(name), name);
  }
  // B1 shipped dev-api at 688,823 bytes: B2 took Confluence's helpers and both clients out of it.
  // Step B3 then added the workspaces' credential helper, which dev-api lays out, so that is
  // measured out of it here (tests/refactor-stepB3.test.mjs holds the B3 sizes).
  const b3 = devSource.slice(devSource.indexOf('const CREDENTIAL_HELPER_LABEL'), devSource.indexOf('echo CREDENTIAL-OK'));
  // And step B4b added My Work's queues, B4c the events shadow, C3 the caller gate, C4a the callers'
  // writes and C4b the automation writes, measured out the same way (tests/b4b-share.mjs,
  // tests/b4c-share.mjs, tests/c3-share.mjs, tests/c4-share.mjs, tests/c4b-share.mjs).
  const b4b = b4bShare(devSource) + B4B_SCATTERED + b4cShare(devSource) + B4C_SCATTERED + c3Share(devSource) + C3_SCATTERED + c4Share(devSource) + C4_SCATTERED + c4bShare(devSource) + C4B_SCATTERED + c5Share(devSource) + C5_SCATTERED + step9Share(devSource) + STEP9_SCATTERED + step10Share(devSource) + STEP10_SCATTERED + step11Share(devSource) + STEP11_SCATTERED + step12Share(devSource) + STEP12_SCATTERED + step13Share(devSource) + STEP13_SCATTERED + step14Share(devSource) + STEP14_SCATTERED + step17Share(devSource) + STEP17_SCATTERED + step21Share(devSource) + STEP21_SCATTERED + livedevP0bShare(devSource) + LIVEDEV_P0B_SCATTERED + livedevP1Share(devSource) + LIVEDEV_P1_SCATTERED + livedevP3Share(devSource) + LIVEDEV_P3_SCATTERED + livedevP5aShare(devSource) + LIVEDEV_P5A_SCATTERED + livedevP5bShare(devSource) + LIVEDEV_P5B_SCATTERED + livedevP5cShare(devSource) + LIVEDEV_P5C_SCATTERED + afterP5bShare(devSource) + AFTER_P5B_SCATTERED;

  assert.ok(b3.length > 1000, 'the credential section is found');
  assert.ok(devSource.length - b3.length - b4b < 688_823, `dev-api ships at ${ devSource.length }, ${ b3.length } of it step B3's helper and ${ b4b } step B4b's queues`);
});
