// Refused means refused (2026-12-03). Confluence went into maintenance and answered the daily check with a 503 page;
// the check called that a refusal, kept it beside the token, and the inbox said "Your Confluence token stopped working
// (it was refused)." Only a provider turning the credential down (401, or a 403 that is not a rate limit) is a refusal.
// Jira's and Confluence's 403 is neither: they know the token, and do not let its account in. GitHub's says nothing.
// A 5xx, a maintenance or sign-in page, a rate limit, a timeout or no network is the provider not serving the read:
// `unreachable`, which writes nothing, so the last known state stands. The same rule for GitHub, Jira, Confluence,
// Figma and the registry, from the provider's answer to the inbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectionCheckService, connectionCheckState } from '../ext-api/connection-check.mjs';
import { connectionCheckOutcome, connectionGithubOutcome } from '../connections.mjs';
import { githubTokenVerdict } from '../github-token.mjs';
import { setupStatusOf } from '../setup-status.mjs';
import { inboxItems } from '../inbox-items.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const VALUE = 'EXAMPLEvalueEXAMPLE';
const MAINTENANCE = '<!DOCTYPE html><html><body><h1>Confluence is down for maintenance</h1></body></html>';
const REALM = { 'www-authenticate': 'Bearer realm="https://auth.example.com/token",service="registry.rancher.com"' };

/** A provider's answer as fetch gives it: a status, a body as text, headers. */
const answer = (status, text = '', headers = {}) => ({ status, text: async() => text, headers: new Map(Object.entries(headers)) });
const json = (status, body, headers = {}) => answer(status, JSON.stringify(body), headers);

/** What each service's own API says when it serves the read, for a good credential. */
const GOOD = {
  github:     () => json(200, { login: 'octocat' }, { 'x-oauth-scopes': 'repo' }),
  jira:       () => json(200, { displayName: 'Mona Lisa', name: 'mona' }),
  confluence: () => json(200, { type: 'known', displayName: 'Mona Lisa', username: 'mona' }),
  figma:      () => json(200, { handle: 'mona', email: 'mona@example.com' }),
  registry:   () => json(200, { token: 'example' }),
};
const HOST = {
  github: 'api.github.com', jira: 'jira.example.com', confluence: 'wiki.example.com', figma: 'api.figma.com', registry: 'registry.rancher.com',
};

/** The service with every provider answering `scenario` to the credential read (the registry's /v2/ still points at its realm). */
function serviceAnswering(scenario) {
  return connectionCheckService({
    fetch: async(url) => {
      if (url === 'https://registry.rancher.com/v2/') {
        return answer(401, '', REALM);
      }

      return scenario(url);
    },
    settings: () => ({ jiraBase: 'https://jira.example.com', confluenceBase: 'https://wiki.example.com' }),
  });
}

const check = (svc, id) => svc.check({ id, value: VALUE, username: 'mona' });
const IDS = ['github', 'jira', 'confluence', 'figma', 'registry'];

test('a provider that is down, in maintenance or rate limiting is unreachable with its status, never refused', async() => {
  const scenarios = {
    'a 503 maintenance page':             [() => answer(503, MAINTENANCE, { 'content-type': 'text/html' }), 503],
    'a maintenance page served as a 200': [() => answer(200, MAINTENANCE, { 'content-type': 'text/html' }), 200],
    'a 502 from a proxy':                 [() => answer(502, 'Bad Gateway'), 502],
    'a 500 in its own JSON':              [() => json(500, { message: 'Internal error' }), 500],
    'a 429':                              [() => json(429, { message: 'Too many requests' }), 429],
    'a 403 with no requests left':        [() => json(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' }), 403],
    'a redirect to a sign-in page':       [() => answer(302, '', { location: 'https://sso.example.com/login' }), 302],
  };

  for (const [what, [respond, status]] of Object.entries(scenarios)) {
    const svc = serviceAnswering(respond);

    for (const id of IDS) {
      assert.deepEqual(await check(svc, id), { state: 'unreachable', host: HOST[id], status }, `${ id }: ${ what }`);
    }
  }
  const offline = serviceAnswering(() => {
    throw new TypeError('fetch failed');
  });

  for (const id of IDS) {
    assert.deepEqual(await check(offline, id), { state: 'unreachable', host: HOST[id] }, `${ id }: no network`);
  }
});

test('a 401, a 403 and Confluence\'s anonymous answer are refusals, but for Jira\'s and Confluence\'s 403, which is about the account, and GitHub\'s, which may be a limit', async() => {
  for (const status of [401, 403]) {
    const svc = serviceAnswering(() => json(status, { message: `no ${ VALUE }` }));

    for (const id of IDS) {
      const got = await check(svc, id);
      const about = { jira: { state: 'forbidden' }, confluence: { state: 'forbidden' }, github: { state: 'unreachable', status } };

      assert.deepEqual(got, { host: HOST[id], ...((status === 403 && about[id]) || { state: 'refused' }) }, `${ id }: ${ status }`);
      assert.ok(!JSON.stringify(got).includes(VALUE), 'the provider\'s words, which may quote the value, are not passed back');
    }
  }
  const anonymous = serviceAnswering(() => json(200, { type: 'anonymous' }));

  assert.deepEqual(await check(anonymous, 'confluence'), { state: 'refused', host: 'wiki.example.com' });
  assert.deepEqual(await check(anonymous, 'jira'), { state: 'refused', host: 'jira.example.com' }, 'JSON with nobody in it');
});

test('GitHub\'s secondary rate limit, a 403 or a 429 with requests left, never calls a working token refused', async() => {
  const limits = [
    [{ message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.' }, { 'retry-after': '60', 'x-ratelimit-remaining': '4999' }],
    [{ message: 'You have exceeded a secondary rate limit.' }, {}],
    [{ message: 'Maximum number of login attempts exceeded. Please try again later.' }, { 'x-ratelimit-remaining': '4999' }],
  ];

  for (const status of [403, 429]) {
    for (const [body, headers] of limits) {
      assert.deepEqual(await check(serviceAnswering(() => json(status, body, headers)), 'github'), { state: 'unreachable', host: HOST.github, status }, `${ status }: ${ body.message }`);
    }
  }
});

test('each provider\'s own answer for a good credential is still ok', async() => {
  for (const id of IDS) {
    const svc = serviceAnswering(GOOD[id]);

    assert.equal((await check(svc, id)).state, 'ok', id);
  }
});

test('the address checks: a provider down or in maintenance is not a wrong address', async() => {
  const down = serviceAnswering(() => answer(503, MAINTENANCE));

  assert.deepEqual(await down.check({ id: 'confluence-address', base: 'https://wiki.example.com' }), { state: 'unreachable', host: 'wiki.example.com', status: 503 });
  assert.deepEqual(await down.check({ id: 'jira-address', base: 'https://jira.example.com' }), { state: 'unreachable', host: 'jira.example.com', status: 503 });
  const elsewhere = serviceAnswering(() => answer(200, '<html>Some other site</html>'));

  assert.deepEqual(await elsewhere.check({ id: 'confluence-address', base: 'https://wiki.example.com' }), { state: 'not-found', host: 'wiki.example.com' }, 'a site that is not Confluence is still the wrong address');
  const registryDown = connectionCheckService({ fetch: async() => answer(503, MAINTENANCE) });

  assert.deepEqual(await registryDown.check({ id: 'registry', value: VALUE, username: 'mona' }), { state: 'unreachable', host: 'registry.rancher.com', status: 503 });
});

test('the rule itself, by status', () => {
  const of = (status, body = {}, headers = {}) => connectionCheckState({ status, body, headers: new Map(Object.entries(headers)) });

  assert.deepEqual([200, 204].map((s) => of(s)), ['ok', 'ok']);
  assert.equal(of(200, null), 'unreachable', 'a 2xx with no JSON in it is not the API answering');
  assert.deepEqual([401, 403].map((s) => of(s)), ['refused', 'refused']);
  assert.equal(of(403, {}, { 'x-ratelimit-remaining': '0' }), 'unreachable');
  assert.equal(of(404), 'not-found');
  assert.deepEqual([0, 301, 302, 400, 408, 429, 500, 502, 503, 504].map((s) => of(s)), Array(10).fill('unreachable'));
});

test('the page reads an unreachable answer as not checked, with what the provider answered, and an unknown state never as refused', () => {
  const confluence = connectionCheckOutcome('confluence', { state: 'unreachable', host: 'wiki.example.com', status: 503 });

  assert.deepEqual([confluence.state, confluence.tone, confluence.canSave], ['unreachable', 'attention', false]);
  assert.equal(confluence.sentence, 'Confluence is not answering at wiki.example.com right now (503), so the token was not checked. Nothing was saved. Try again later.');
  assert.equal(connectionCheckOutcome('registry', { state: 'unreachable', host: 'registry.rancher.com', status: 502 }).sentence, 'The SUSE registry is not answering at registry.rancher.com right now (502), so the password was not checked. Nothing was saved. Try again later.');
  assert.equal(connectionCheckOutcome('confluence-address', { state: 'unreachable', host: 'wiki.example.com', status: 503 }).sentence, 'wiki.example.com is not answering right now (503), so the address was not checked. Nothing was saved. Try again later.');
  assert.match(connectionCheckOutcome('jira', { state: 'unreachable', host: 'jira.example.com' }).sentence, /^Could not reach jira\.example\.com from this Rancher\./, 'no answer at all keeps its own sentence');
  for (const state of ['unavailable', 'maintenance', '', undefined]) {
    assert.equal(connectionCheckOutcome('confluence', { state, host: 'wiki.example.com' }).state, 'unreachable', String(state));
  }
  assert.equal(connectionCheckOutcome('confluence', { state: 'refused', host: 'wiki.example.com' }).state, 'refused');
});

test('GitHub from the browser: only a 401 is a refusal in the connect sheet, and a 403 that is no rate limit in the setup verdict too', () => {
  for (const status of [500, 502, 503, 429]) {
    const outcome = connectionGithubOutcome({ status, scopes: null, login: '' }, '', VALUE);

    assert.deepEqual([outcome.state, outcome.tone, outcome.canSave], ['unreachable', 'attention', false], String(status));
    assert.equal(outcome.sentence, `GitHub is not answering right now (${ status }), so the token was not checked. Nothing was saved. Try again later.`);
    const verdict = githubTokenVerdict({ status, body: { message: 'Server Error' } });

    assert.deepEqual([verdict.state, verdict.fatal], ['unreachable', false], String(status));
    assert.equal(verdict.detail, `GitHub is not answering right now (${ status }), so the token was not checked.`);
  }
  assert.deepEqual([401, 403].map((status) => connectionGithubOutcome({ status }, '', VALUE).state), ['refused', 'unreachable']);
  assert.deepEqual(['state', 'fatal'].map((k) => githubTokenVerdict({ status: 403, body: { message: 'Resource not accessible by personal access token' } })[k]), ['forbidden', true]);
  assert.deepEqual(['state', 'fatal'].map((k) => githubTokenVerdict({ status: 403, body: { message: 'API rate limit exceeded for user ID 1.' } })[k]), ['unreachable', false], 'a rate limit is not a refusal');
  assert.deepEqual(['state', 'fatal'].map((k) => githubTokenVerdict({ status: 401, body: { message: 'Bad credentials' } })[k]), ['refused', true]);
});

test('end to end: Confluence in maintenance leaves no "stopped working" item, a real refusal makes one', async() => {
  // connect.ts's checkSaved keeps a problem beside the token only for these states; a check that was not made keeps nothing.
  assert.match(read('connect.ts'), /\['refused', 'forbidden', 'expired', 'missing-required'\]\.includes\(outcome\.state\) && !id\.endsWith\('-address'\)\) \{\n\s+\/\/ A refusal is kept beside it/);
  const KEPT = ['refused', 'forbidden', 'expired', 'missing-required'];
  const install = { checked: true, phase: 'ready', devApiReachable: true, admin: true, steps: [] };
  const listFor = async(respond) => {
    const outcome = connectionCheckOutcome('confluence', await check(serviceAnswering(respond), 'confluence'));
    const meta = { confluence: KEPT.includes(outcome.state) ? { problem: 'Confluence did not accept this token.' } : {} };

    return inboxItems({
      install,
      setup:         setupStatusOf({ install, keys: ['GH_TOKEN'], github: githubTokenVerdict({ status: 503 }), prefs: { cli: 'claude' }, health: null, workspaces: [], owner: 'me', read: true }),
      health:        null,
      update:        { ours: '0.3.882', installed: '0.3.882', release: null },
      credential:    null,
      asks:          [],
      connections:   { set: ['confluence'], meta },
      announcements: [],
      now:           Date.parse('2026-12-03T06:15:00Z'),
    }).map((item) => item.id);
  };

  const maintenance = await listFor(() => answer(503, MAINTENANCE));

  assert.ok(!maintenance.includes('connection-confluence'), 'no "stopped working" for a 503 page');
  assert.ok(!maintenance.includes('connection-github'), 'nor for GitHub answering 503');
  assert.ok((await listFor(() => json(401, { message: 'Unauthorized' }))).includes('connection-confluence'), 'a 401 still says it');
});
