// When each saved token ends (2026-12-27): "Track the expiry of all tokens we can." Only GitHub's end was known, so a
// Jira token and a Claude Code sign-in ran out with nobody told. dev-api now has each of a person's saved tokens checked
// once a day (dev-api/token-ends.mjs, through ext-api/connection-check.mjs), and one list, GET /me/token-ends, is what
// Settings' rows and the bell are drawn from. The providers here are made up, and no value is a real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { connectionCheckService, connectionCheckOwnEnd } from '../ext-api/connection-check.mjs';
import { ghSecretValue } from '../ext-api/github-service.mjs';
import {
  tokenEndsFor, tokenEndsRead, tokenEndsDue, tokenEndsClaude, tokenEndsCopiesFollow, tokenEndsCopiesOf, TOKEN_ENDS_COPIES,
} from '../dev-api/token-ends.mjs';
import {
  CONNECTION_META_KEY, connectionKnown, connectionRow, connectionInlineFields, connectionFieldType, connectionDayTime,
  connectionMetaWrite, connectionCopiesText, connectionRefusedText, connectionForbiddenText, connectionCheckOutcome, connectionOf,
} from '../connections.mjs';
import { inboxItems, inboxView } from '../inbox-items.mjs';
import { personRoute } from '../admin-hold.mjs';
import * as words from '../connections.mjs';
import { compile, mount, stub, flush, Vue } from './sfc-mount-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const VALUE = 'EXAMPLEvalueEXAMPLE';
const MONA = { userId: 'u-mona', owner: 'local---u-mona' };
const HUBOT = { userId: 'u-hubot', owner: 'local---u-hubot' };
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2027-01-10T12:00:00Z');
const iso = (at) => new Date(at).toISOString();
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

// ── external-services-api: what a provider says of a token ──────────────────────────────────────────────

const json = (status, body, headers = {}) => ({ status, text: async() => JSON.stringify(body), headers: new Map(Object.entries({ date: new Date(NOW).toUTCString(), ...headers })) });

/** The service with one person's store, and Jira and Confluence listing `tokens`. */
function service({ tokens = [], list = () => json(200, tokens), me = () => json(200, { displayName: 'Mona Lisa', name: 'mona', type: 'known' }), store = {} } = {}) {
  const calls = [];
  const svc = connectionCheckService({
    fetch: async(url, init) => {
      calls.push(url);
      assert.ok(!url.includes(VALUE), 'a value travels in a header, never the address');
      assert.ok(JSON.stringify(init.headers).includes(VALUE));

      return /\/rest\/pat\//.test(url) ? list() : me();
    },
    settings: () => ({ jiraBase: 'https://jira.example.com', confluenceBase: 'https://wiki.example.com' }),
    stored:   async(key) => store[key] || '',
  });

  return { svc, calls };
}

const token = (id, { ends, used }) => ({ id, name: `token ${ id }`, createdAt: iso(NOW - 60 * DAY), expiringAt: ends ? iso(ends) : null, lastAccessedAt: used ? iso(used) : null });

test('Jira and Confluence say when the token asking ends: the only live one in its person\'s list, two calls and no value in the answer', async() => {
  for (const [id, key] of [['jira', 'JIRA_TOKEN'], ['confluence', 'CONFLUENCE_TOKEN']]) {
    const ended = token(1, { ends: NOW - DAY, used: NOW - 2 * DAY });
    const { svc, calls } = service({ tokens: [ended, token(2, { ends: NOW + 30 * DAY, used: NOW - HOUR })], store: { [key]: VALUE } });
    const saved = await svc.check({ id, saved: true });

    assert.equal(saved.state, 'ok');
    assert.equal(saved.saved, true);
    assert.equal(saved.expiresAt, iso(NOW + 30 * DAY));
    assert.equal(saved.at, iso(NOW), 'the provider\'s own clock');
    assert.equal(calls.length, 2);
    assert.ok(!JSON.stringify(saved).includes(VALUE));
    // The one typed into the sheet too, so its row says when it ends as soon as it is saved.
    assert.equal((await svc.check({ id, value: VALUE })).expiresAt, iso(NOW + 30 * DAY));
  }
});

test('among several, the only one used since this service last used ours; two used since, or no earlier check, is not known', () => {
  const since = iso(NOW - DAY);
  const ours = token(1, { ends: NOW + 9 * DAY, used: NOW - HOUR });
  const idle = token(2, { ends: NOW + 90 * DAY, used: NOW - 20 * DAY });
  const busy = token(3, { ends: NOW + 40 * DAY, used: NOW - 2 * HOUR });
  const never = token(4, { ends: NOW + 50 * DAY });
  const end = (tokens, at = since) => connectionCheckOwnEnd(tokens, { at: NOW, since: at });

  assert.equal(end([ours, idle, never]), iso(NOW + 9 * DAY));
  assert.equal(end([ours, busy]), '');
  assert.equal(end([ours, idle], ''), '', 'the first check has nothing to go by');
  // A minute after the last check ours may not say so yet, and the other, used since, would pass for it.
  assert.equal(end([ours, token(7, { ends: NOW + 70 * DAY, used: NOW - 30_000 })], iso(NOW - 60_000)), '');
  // Another used half a minute before that check counts as used since it: written late, the two cannot be told apart.
  assert.equal(end([ours, token(5, { ends: NOW + DAY, used: NOW - DAY - 30_000 })]), '');
  assert.equal(end([token(6, { used: NOW })]), '', 'a token that never ends has no end to say');
  assert.equal(end([]), '');
  assert.equal(end({ message: 'not a list' }), '');
});

test('a list that cannot be read leaves the token working with no end; a refusal, a store without it and a provider that is down are three answers', async() => {
  const store = { JIRA_TOKEN: VALUE };
  const ask = { id: 'jira', saved: true };

  for (const list of [() => json(500, {}), () => json(403, {}), () => json(404, {})]) {
    const said = await service({ list, store }).svc.check(ask);

    assert.deepEqual([said.state, said.expiresAt], ['ok', '']);
  }
  // A list that never answers is let go in time for the save that waits on it.
  const slow = connectionCheckService({
    fetch: (url, { signal }) => (/\/rest\/pat\//.test(url) ? new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) : json(200, { displayName: 'Mona Lisa' })),
    settings: () => ({ jiraBase: 'https://jira.example.com' }), stored: async() => VALUE,
  });
  const from = Date.now();

  assert.deepEqual([(await slow.check(ask)).state, Date.now() - from < 8_000], ['ok', true]);
  for (const [status, state] of [[401, 'refused'], [403, 'forbidden']]) {
    const turned = service({ me: () => json(status, { message: `no ${ VALUE }` }), store });

    assert.deepEqual(await turned.svc.check(ask), { state, host: 'jira.example.com', saved: true });
    assert.equal(turned.calls.length, 1, 'a token turned down is not asked for its list');
  }
  assert.equal((await service({ me: () => json(503, {}), store }).svc.check(ask)).state, 'unreachable');
  const none = service();

  assert.deepEqual(await none.svc.check(ask), { state: 'none', saved: true });
  assert.deepEqual(none.calls, [], 'nothing saved asks nobody');
  await assert.rejects(() => none.svc.check({ id: 'jira-address', saved: true }), (e) => e.status === 400);
});

test('external-services-api reads the value from the store of the person the call names, and a store it cannot read is no answer rather than nothing saved', async() => {
  const server = read('ext-api/server.mjs');
  const start = server.indexOf('async function savedValue(');
  const asked = [];
  const value = (owner, stores) => new Function('people', 'asking', 'ghSecretValue', `${ server.slice(start, server.indexOf('\n}\n', start) + 2) }\nreturn savedValue;`)( // eslint-disable-line no-new-func
    { storeOf: async(name, fresh) => (asked.push([name, fresh]), stores[name] ?? null) }, { getStore: () => ({ owner }) }, ghSecretValue)('JIRA_TOKEN');
  const stores = { [MONA.owner]: { data: { JIRA_TOKEN: b64(`${ VALUE }\n`) } }, [HUBOT.owner]: { data: {} } };

  assert.equal(await value(MONA.owner, stores), VALUE);
  assert.equal(await value(HUBOT.owner, stores), '');
  assert.deepEqual(asked, [[MONA.owner, true], [HUBOT.owner, true]]);
  await assert.rejects(value(MONA.owner, {}), (e) => e.status === 409 && !e.message.includes(MONA.owner));
  await assert.rejects(value('', stores), /no store/);
});

// ── dev-api: once a day, each person's own ─────────────────────────────────────────────────────────────

/** token-ends.mjs over ConfigMaps in memory; `answers[owner][id]` is what external-services-api answers for them. */
function rig({ answers = {}, live = async() => ({}), copies = async() => [], maps = new Map(), skip = () => [] } = {}) {
  const state = {
    now: NOW, asked: [], pushes: 0, maps, answers, failWrite: false, during: null,
  };
  const ends = tokenEndsFor({
    read:  async(person) => maps.get(person.userId) || '',
    write: async(person, text) => {
      if (state.failWrite) {
        throw new Error('the apiserver is not answering');
      }
      maps.set(person.userId, text);
    },
    check: async(person, id, since) => {
      state.asked.push([person.owner, id, since]);
      await state.during?.(person, id);
      const answer = state.answers[person.owner]?.[id];

      if (answer instanceof Error) {
        throw answer;
      }

      return answer ? { saved: true, ...answer } : { saved: true, state: 'none' };
    },
    copies, live, skip, changed: () => state.pushes++, now: () => state.now,
  });

  return { ends, state };
}

const ok = (endsAt = '', at = iso(NOW)) => ({ state: 'ok', expiresAt: endsAt, at });

test('each saved token is asked about once a day, across a restart, and its end is on its person\'s list alone', async() => {
  const answers = { [MONA.owner]: { jira: ok(iso(NOW + 5 * DAY)) }, [HUBOT.owner]: { github: ok(iso(NOW + 60 * DAY)) } };
  const { ends, state } = rig({ answers });

  await ends.look(MONA);
  await ends.look(HUBOT);
  assert.equal(state.asked.length, 10, 'five each, once');
  assert.deepEqual((await ends.list(MONA)).tokens, { jira: { state: 'ok', endsAt: iso(NOW + 5 * DAY), checkedAt: iso(NOW), refusedAt: '' } });
  assert.deepEqual(Object.keys((await ends.list(HUBOT)).tokens), ['github']);
  // Every tick of the next day, and a process started since: nobody is asked again.
  state.now += 23 * HOUR;
  await ends.look(MONA);
  const again = rig({ answers, maps: state.maps });

  again.state.now = state.now;
  await again.ends.look(MONA);
  assert.equal(state.asked.length + again.state.asked.length, 10);
  state.now += HOUR;
  await ends.look(MONA);
  assert.equal(state.asked.length, 15);
  assert.deepEqual(state.asked.find(([, id], i) => i > 9 && id === 'jira'), [MONA.owner, 'jira', iso(NOW)], 'told when it last used this one');
});

test('a provider that is down changes nothing and is asked twice a day at most; a refusal is said at once and stands until one passes', async() => {
  const { ends, state } = rig({ answers: { [MONA.owner]: { jira: ok(iso(NOW + 40 * DAY)) } } });
  const asks = () => state.asked.filter(([, id]) => id === 'jira').length;

  await ends.look(MONA);
  const known = await ends.list(MONA);

  state.answers[MONA.owner].jira = { state: 'unreachable', status: 503 };
  state.now += DAY;
  for (let i = 0; i < 96; i++) {
    await ends.look(MONA);
    state.now += 15 * 60_000;
  }
  assert.equal(asks(), 3, 'two more in the day it was down');
  assert.deepEqual(await ends.list(MONA), known);
  // No answer at all, and an external-services-api from before it knew the ask, which refuses the empty value it saw.
  for (const answer of [new Error('no answer'), { state: 'refused', saved: undefined }]) {
    state.answers[MONA.owner].jira = answer;
    state.now += 12 * HOUR;
    await ends.look(MONA);
    assert.deepEqual(await ends.list(MONA), known);
  }
  state.answers[MONA.owner].jira = { state: 'refused' };
  state.now += 12 * HOUR;
  const since = iso(state.now);

  await ends.look(MONA);
  assert.deepEqual((await ends.list(MONA)).tokens.jira, { state: 'refused', endsAt: iso(NOW + 40 * DAY), checkedAt: since, refusedAt: since });
  state.now += DAY;
  await ends.look(MONA);
  assert.equal((await ends.list(MONA)).tokens.jira.refusedAt, since, 'one refusal, not a new one each day');
  // Replaced by one whose account is not let in: another answer, said as new, and once.
  state.answers[MONA.owner].jira = { state: 'forbidden' };
  state.now += DAY;
  const kept = iso(state.now);

  await ends.look(MONA);
  state.now += DAY;
  await ends.look(MONA);
  assert.deepEqual((await ends.list(MONA)).tokens.jira, { state: 'forbidden', endsAt: iso(NOW + 40 * DAY), checkedAt: iso(state.now), refusedAt: kept });
  state.answers[MONA.owner].jira = ok();
  state.now += DAY;
  await ends.look(MONA);
  assert.deepEqual((await ends.list(MONA)).tokens.jira, { state: 'ok', endsAt: iso(NOW + 40 * DAY), checkedAt: iso(state.now), refusedAt: '' });
});

test('a list that cannot be written asks nobody, so a provider is not asked at every tick', async() => {
  const { ends, state } = rig({ answers: { [MONA.owner]: { jira: ok() } } });

  state.failWrite = true;
  for (let i = 0; i < 4; i++) {
    await assert.rejects(ends.look(MONA), /not answering/);
  }
  assert.deepEqual(state.asked, []);
});

test('a replaced token leaves the list at once and is asked about at the next tick; an answer about the old one is dropped', async() => {
  const { ends, state } = rig({ answers: { [MONA.owner]: { jira: { state: 'refused' }, figma: ok() } } });

  await ends.look(MONA);
  const pushes = state.pushes;

  await ends.forget(MONA, ['JIRA_TOKEN', CONNECTION_META_KEY]);
  assert.deepEqual(Object.keys((await ends.list(MONA)).tokens), ['figma']);
  assert.equal(state.pushes, pushes + 1);
  await ends.forget(MONA, [CONNECTION_META_KEY, 'GIT_NAME']);
  assert.equal(state.pushes, pushes + 1, 'a write that replaces no token pushes nothing');
  // Replaced again while the provider is answering for the one before.
  state.during = async(person, id) => {
    if (id === 'jira') {
      state.during = null;
      await ends.forget(MONA, ['JIRA_TOKEN']);
    }
  };
  await ends.look(MONA);
  assert.equal((await ends.list(MONA)).tokens.jira, undefined);
  state.answers[MONA.owner].jira = ok(iso(NOW + 90 * DAY));
  await ends.look(MONA);
  assert.equal((await ends.list(MONA)).tokens.jira.endsAt, iso(NOW + 90 * DAY));
  assert.equal(state.asked.at(-1)[2], '', 'nothing learned from the old one is used on the new');
});

test('connections this Rancher does not show are not asked about, and what is kept and answered holds no more than times', async() => {
  const { ends, state } = rig({
    answers: { [MONA.owner]: { github: { ...ok(iso(NOW + DAY)), identity: '@mona', scopes: 'repo', value: VALUE }, jira: ok() } },
    skip:    () => ['jira', 'confluence', 'registry'],
    copies:  async() => ['dev-release-packages'],
  });

  await ends.look(MONA);
  assert.deepEqual(state.asked.map(([, id]) => id).sort(), ['figma', 'github']);
  assert.doesNotMatch(state.maps.get(MONA.userId), /mona|EXAMPLE|scopes/);
  assert.deepEqual((await ends.list(MONA)).tokens, { github: { state: 'ok', endsAt: iso(NOW + DAY), checkedAt: iso(NOW), refusedAt: '', copies: ['dev-release-packages'] } });
  // Kept by hand, or by nobody we know: nothing known, and asked again.
  for (const text of ['', 'not json', '[]', '{"tokens":{"jira":7,"other":{"state":"ok"}}}']) {
    assert.deepEqual(tokenEndsRead(text), {});
  }
  assert.ok(tokenEndsDue(tokenEndsRead('{"tokens":{"jira":{"state":"ok","checkedAt":"soon"}}}').jira, NOW));
});

test('the Claude Code sign-in ends when its refresh token does, read with the list and never the hour-long access token\'s end', async() => {
  const end = NOW + 2 * DAY;
  const credentials = JSON.stringify({ claudeAiOauth: { accessToken: VALUE, refreshToken: VALUE, expiresAt: NOW + HOUR, refreshTokenExpiresAt: end } });

  assert.equal(tokenEndsClaude(credentials), iso(end));
  assert.equal(tokenEndsClaude(JSON.stringify({ claudeAiOauth: { expiresAt: NOW + HOUR } })), '', 'one that does not say is not known');
  assert.equal(tokenEndsClaude('{'), '');
  const { ends } = rig({ live: async(person) => (person === MONA ? { agent: tokenEndsClaude(credentials), workspaces: { token: 'token-abcde', via: 'ws-a', owner: MONA.owner } } : {}) });
  const first = await ends.list(MONA);

  assert.deepEqual(first.tokens.agent, { state: 'ok', endsAt: iso(end), checkedAt: '', refusedAt: '' });
  assert.deepEqual(first.workspaces, { token: 'token-abcde', via: 'ws-a', owner: MONA.owner });
  assert.ok(!JSON.stringify(first).includes(VALUE));
  assert.deepEqual(await ends.list(HUBOT), { tokens: {}, workspaces: null });
});

test('the cluster\'s copies of a GitHub token follow it only where they were that token', async() => {
  const secrets = { 'dev-release-packages': { data: { token: b64('old-token\n') } }, 'dev-extension-repo-token': { data: { GH_TOKEN: b64('somebody-elses') } } };
  const writes = [];
  const deps = { read: async(name) => secrets[name], write: async(name, data) => writes.push([name, data]) };

  assert.deepEqual(TOKEN_ENDS_COPIES.map((c) => c.name).sort(), Object.keys(secrets).sort());
  assert.deepEqual(await tokenEndsCopiesOf({ ...deps, token: 'old-token' }), ['dev-release-packages']);
  assert.deepEqual(await tokenEndsCopiesFollow({ ...deps, was: 'old-token', is: 'new-token' }), [{ name: 'dev-release-packages', updated: true }]);
  assert.deepEqual(writes, [['dev-release-packages', { token: b64('new-token') }]]);
  // One that was never saved, the same one saved again, and one taken out: nothing is written.
  for (const [was, is] of [['', 'new-token'], ['old-token', 'old-token'], ['old-token', '']]) {
    assert.deepEqual(await tokenEndsCopiesFollow({ ...deps, was, is }), []);
  }
  assert.equal(writes.length, 1);
  const failing = await tokenEndsCopiesFollow({ ...deps, write: async() => Promise.reject(new Error(VALUE)), was: 'old-token', is: 'new-token' });

  assert.deepEqual(failing, [{ name: 'dev-release-packages', updated: false }]);
  assert.deepEqual(await tokenEndsCopiesOf({ read: async() => Promise.reject(new Error('404')), token: 'old-token' }), []);
  assert.equal(connectionCopiesText([]), '');
  assert.equal(connectionCopiesText([{ name: 'dev-release-packages', updated: true }]), 'Releases use the new token too.');
  assert.equal(connectionCopiesText(failing), 'Releases still use the old token: Workbench could not update dev-release-packages in dev-system.');
});

test('server.mjs reads each person\'s sign-in and shared workspace token from their own namespace, and names neither value', async() => {
  const server = read('dev-api/server.mjs');
  const start = server.indexOf('async function tokenEndsLive(');
  const reads = [];
  const { agentPlaces } = await import('../dev-api/agent-places.mjs');
  const { personNamespaceTokenRead } = await import('../dev-api/person-namespace.mjs');
  const end = NOW + 2 * DAY;
  const secrets = {
    '/api/v1/namespaces/dev-u-u-mona/secrets/claude-login':    { data: { 'credentials.json': b64(JSON.stringify({ claudeAiOauth: { refreshToken: VALUE, refreshTokenExpiresAt: end } })) } },
    '/api/v1/namespaces/dev-u-u-mona/secrets/workspace-token': { data: { token: b64(`token-abcde:${ VALUE.toLowerCase() }`), rancher: b64('https://rancher.example.com') } },
  };
  const instance = (name, owner, more = {}) => ({ metadata: { name, labels: { 'dev.rancher.io/owner': owner, ws: name }, ...more } });
  const live = (via) => new Function('agentPlaces', 'k8s', 'claudeConnRead', 'personNamespaceTokenRead', 'kubeList', 'INSTANCES', 'LABEL_WORKSPACE', 'tokenEndsClaude', // eslint-disable-line no-new-func
    `${ server.slice(start, server.indexOf('\n}\n', start) + 2) }\nreturn tokenEndsLive;`)(agentPlaces, async(p) => {
    reads.push(p);
    if (!secrets[p]) {
      throw Object.assign(new Error('not found'), { status: 404 });
    }

    return secrets[p];
  }, async() => via, personNamespaceTokenRead, () => ({ items: [instance('ws-gone', MONA.owner, { deletionTimestamp: iso(NOW) }), instance('ws-h', HUBOT.owner), instance('ws-m', MONA.owner)] }), '', 'ws', tokenEndsClaude);
  const mona = await live({ via: 'login' })(MONA);

  assert.deepEqual(mona, { agent: iso(end), workspaces: { token: 'token-abcde', via: 'ws-m', owner: MONA.owner } });
  assert.equal((await live(null)(MONA)).agent, iso(end), 'no choice made is the login');
  assert.equal((await live({ via: 'aws' })(MONA)).agent, '', 'conversations that run on AWS do not stop when it ends');
  reads.length = 0;
  assert.deepEqual(await live(null)(HUBOT), { agent: '', workspaces: null });
  assert.ok(reads.length && reads.every((p) => p.startsWith('/api/v1/namespaces/dev-u-u-hubot/')));
});

// ── The page: the rows and the bell ─────────────────────────────────────────────────────────────────────

const setup = (agent = 'done', github = 'done') => ({ steps: [{ id: 'github', state: github, detail: 'GitHub did not accept your token.' }, { id: 'agent', label: 'Claude Code', state: agent, detail: 'Signed out.' }] });
const bell = ({ now = NOW, ends = null, meta = {}, set = Object.keys(meta), ...more } = {}) => inboxItems({
  install: { phase: 'ready', checked: true }, setup: setup(), connections: { meta, set }, ends, now, ...more,
}).filter((i) => i.id.startsWith('connection-'));
const entry = (endsAt, more = {}) => ({ state: 'ok', endsAt: endsAt ? iso(endsAt) : '', checkedAt: iso(NOW), refusedAt: '', ...more });

test('what the page kept and what dev-api found: the later check says whether it works, and an end either knows is kept', () => {
  const early = iso(NOW - DAY);
  const late = iso(NOW + HOUR);
  const refused = entry(0, { state: 'refused', refusedAt: iso(NOW) });

  assert.deepEqual(connectionKnown('jira', { checkedAt: early }, null), { checkedAt: early }, 'a dev-api from before the list');
  assert.equal(connectionKnown('jira', { checkedAt: early }, refused).problem, connectionRefusedText('jira'));
  assert.equal(connectionKnown('jira', { checkedAt: late }, refused).problem, undefined, 'Check now passed after it');
  assert.equal(connectionKnown('jira', { checkedAt: early, problem: 'x', problemAt: early }, entry(0)).problem, '');
  assert.equal(connectionKnown('jira', { checkedAt: early, problem: 'x', problemAt: late }, entry(0)).problem, 'x', 'Check now was refused after it');
  assert.equal(connectionKnown('figma', { checkedAt: early, expiresAt: late }, entry(0)).expiresAt, late, 'the date the person gave');
  assert.equal(connectionKnown('jira', { checkedAt: late }, entry(NOW + DAY)).expiresAt, iso(NOW + DAY));
  assert.equal(connectionKnown('jira', { checkedAt: early, expiresAt: early }, entry(NOW + DAY)).expiresAt, iso(NOW + DAY));
  // When it was refused is kept beside a refusal and goes with it.
  const kept = JSON.parse(connectionMetaWrite('', 'jira', { checkedAt: early, problem: 'x', problemAt: late })).jira;

  assert.equal(kept.problemAt, late);
  assert.equal(JSON.parse(connectionMetaWrite('', 'jira', { checkedAt: early, problem: '', problemAt: late })).jira.problemAt, undefined);
});

test('a row says Expires with its date, Expired once past, and nothing at all for an end nobody can read', () => {
  const row = (id, end) => connectionRow(id, { set: true, meta: { checkedAt: iso(NOW), ...(end ? { expiresAt: iso(end) } : {}) }, now: NOW });

  assert.ok(row('jira', NOW + 30 * DAY).line.includes('Expires Feb 9'));
  assert.equal(row('jira', NOW + 30 * DAY).status, 'connected');
  // Within the week it is beside the name, as the bell says it, and nowhere else on the row.
  for (const [id, end, said] of [['agent', NOW + 2 * DAY, 'Expires Jan 12'], ['github', NOW + HOUR, 'Expires Jan 10'], ['jira', NOW - DAY, 'Expired Jan 9']]) {
    assert.deepEqual([row(id, end).status, row(id, end).statusText, row(id, end).line], ['expiring', said, []]);
  }
  assert.ok(!/expire|never/i.test(JSON.stringify([row('jira').line, row('jira').statusText])));
});

test('the bell warns a week before, one item a token, and again the day before for Claude and GitHub alone', () => {
  assert.deepEqual(bell({ ends: { jira: entry(NOW + 8 * DAY) }, set: ['jira'] }), []);
  assert.deepEqual(bell({ ends: { jira: entry(0) }, set: ['jira'] }), [], 'an end nobody can read says nothing');
  const [week] = bell({ ends: { jira: entry(NOW + 7 * DAY) }, meta: { jira: { checkedAt: iso(NOW - DAY) } } });

  assert.deepEqual([week.id, week.group, week.title, week.action], ['connection-jira', 'fyi', 'Your Jira token expires on Jan 17.', { id: 'connection-replace', label: 'Replace it', service: 'jira' }]);
  const end = NOW + 5 * DAY;
  const at = (id, now) => bell({ now, ends: { [id]: entry(end) }, set: [id] })[0];

  for (const [id, title, action] of [['agent', 'Your Claude Code sign-in expires on Jan 15.', 'Sign in'], ['github', 'Your GitHub token expires on Jan 15.', 'Replace it']]) {
    const first = at(id, NOW);
    const last = at(id, end - 20 * HOUR);

    assert.deepEqual([first.title, first.group, first.action.label], [title, 'fyi', action]);
    assert.deepEqual([last.title, last.group], [title, 'needs']);
    // Dismissed in the week, it is back on the last day, and only then.
    const marks = { [first.id]: { fp: first.fp, dismissed: NOW } };

    assert.equal(inboxView([at(id, end - 2 * DAY)], marks, end - 2 * DAY).shown.length, 0);
    assert.equal(inboxView([last], marks, end - 20 * HOUR).shown.length, 1);
  }
  assert.equal(at('jira', NOW).fp, at('jira', end - 20 * HOUR).fp, 'Jira is said once');
  assert.match(at('jira', end + DAY).title, /^Your Jira token expired on Jan 15\.$/);
});

test('a refusal is in the bell at once, comes back for a new one, and is one item however it was found', () => {
  const refused = (refusedAt) => bell({ ends: { confluence: entry(0, { state: 'refused', refusedAt }) }, meta: { confluence: { checkedAt: iso(NOW - DAY) } } });
  const [item, ...rest] = refused(iso(NOW));

  assert.deepEqual(rest, []);
  assert.deepEqual([item.group, item.title], ['needs', 'Your Confluence token stopped working (it was refused).']);
  assert.notEqual(item.fp, refused(iso(NOW + 40 * DAY))[0].fp);
  // GitHub's own check says it before any date does; a signed-out Claude has its own item, and its old end is not news.
  const both = { github: entry(NOW - HOUR), agent: entry(NOW - HOUR) };

  assert.deepEqual(bell({ setup: setup('done', 'failed'), ends: both, set: ['github'] }).map((i) => i.id), ['connection-github', 'connection-agent']);
  assert.deepEqual(bell({ setup: setup('todo'), ends: { agent: both.agent } }), []);
  assert.deepEqual(bell({ ends: { jira: entry(NOW + DAY) }, set: [] }), [], 'a token taken out is not warned about');
});

test('an account Jira or Confluence does not let in is not told to replace its token: the row, the bell and the sheet say so and open it', async() => {
  const settings = { confluenceBase: 'https://wiki.example.com' };
  const words = 'Confluence does not let your account in. A new token will not help.';
  const at = iso(NOW - DAY);
  const end = entry(0, { state: 'forbidden', refusedAt: iso(NOW) });
  const known = connectionKnown('confluence', { checkedAt: at }, end);
  const rowOf = (problem, more = settings) => connectionRow('confluence', { set: true, meta: known, problem, settings: more, now: NOW });
  const row = rowOf(known.problem);

  assert.equal(known.problem, words);
  assert.deepEqual([row.status, row.line[0]], ['attention', words]);
  assert.deepEqual(row.face, { id: 'open-provider', label: 'Open Confluence' });
  assert.deepEqual(row.caret.map((r) => r.id), ['check', 'edit', 'remove', 'revoke-page']);
  assert.equal(rowOf(known.problem, {}).face.id, 'edit', 'no address to open');
  assert.equal(rowOf(connectionRefusedText('confluence')).face.id, 'edit', 'a refused token is still replaced');
  const [item, ...rest] = bell({ ends: { confluence: end }, meta: { confluence: { checkedAt: at } } });

  assert.deepEqual(rest, []);
  assert.deepEqual([item.group, item.title, item.action], ['needs', words, { id: 'connection-open', label: 'Open Confluence', service: 'confluence' }]);
  // Dismissed as refused, it is back when it turns out to be the account.
  const [refused] = bell({ ends: { confluence: entry(0, { state: 'refused', refusedAt: at }) }, meta: { confluence: { checkedAt: at } } });

  assert.equal(inboxView([item], { [refused.id]: { fp: refused.fp, dismissed: NOW } }, NOW).shown.length, 1);
  const typed = connectionCheckOutcome('confluence', { state: 'forbidden', host: 'wiki.example.com' }, NOW);

  assert.deepEqual([typed.state, typed.canSave, typed.clearField], ['forbidden', false, false]);
  assert.equal(typed.sentence, 'Confluence does not let your account in. Nothing was saved. Once it does, try this token again.');
  // Check now keeps the same sentence beside the token, so a reload and the bell say it too.
  const page = await connectPage({ store: { JIRA_TOKEN: VALUE, [CONNECTION_META_KEY]: JSON.stringify({ jira: { checkedAt: at } }) }, check: { state: 'forbidden' } });

  await page.mod.checkSaved('jira');
  assert.equal(page.meta().jira.problem, connectionForbiddenText('jira'));
  assert.deepEqual(bell({ meta: page.meta() }).map((i) => i.action.id), ['connection-open']);
});

test('Open Confluence, on the row and in the bell, opens the address this Rancher is set to', () => {
  const inbox = read('inbox.ts');
  const act = inbox.slice(inbox.indexOf("case 'connection-open'"), inbox.indexOf("case 'signin'"));

  assert.match(act, /connectionOf\(action\.service, connectContext\(\)\)\?\.base/);
  assert.ok(act.indexOf('window.open(') > 0 && act.indexOf('window.open(') < act.indexOf('await closeInbox()'), 'while the press still counts');
  assert.match(read('components/connect/ConnectionsSection.vue'), /action === 'open-provider'\) \{\n\s+window\.open\(def\.base, '_blank', 'noopener'\);/);
});

test('Figma\'s end is a date its person may give, asked beside the token, never required and never kept as a secret', () => {
  assert.deepEqual(connectionInlineFields('figma').map((f) => [f.key, f.kind]), [['FIGMA_API_KEY', 'token'], ['FIGMA_EXPIRES', 'date']]);
  assert.deepEqual(['email', 'url', 'date', 'text', 'region'].map((kind) => connectionFieldType({ kind })), ['email', 'url', 'date', 'text', 'text']);
  assert.ok(!connectionOf('figma', {}).keys.includes('FIGMA_EXPIRES'));
  assert.equal(connectionDayTime('2027-03-01'), '2027-03-01T23:59:59.000Z');
  const row = (now) => connectionRow('figma', { set: true, meta: { checkedAt: iso(NOW), expiresAt: connectionDayTime('2027-03-01') }, now }).statusText;

  assert.match(row(Date.parse('2027-03-01T20:00:00Z')), /Expires Mar 1/, 'the day itself is still a day it works');
  assert.match(row(Date.parse('2027-03-02T01:00:00Z')), /Expired Mar 1/);
  for (const day of ['', undefined, '2027-3-1', '2027-13-45', 'soon']) {
    assert.equal(connectionDayTime(day), '');
  }
  const [item] = bell({ meta: { figma: { checkedAt: iso(NOW), expiresAt: iso(NOW + 3 * DAY) } }, ends: { figma: entry(0) } });

  assert.equal(item.title, 'Your Figma token expires on Jan 13.');
});

// ── The page's own modules, run ─────────────────────────────────────────────────────────────────────────

const ts = createRequire(import.meta.url)('typescript');
let loads = 0;

/** A page module compiled as the build does, its imports the test's: a name a stub does not give fails when it is used. */
async function pageModule(file, stubs) {
  const js = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import\s*\{([^}]*)\}\s*from\s*'([^']+)';[^\n]*$/gm, (whole, names, from) => `const {${ names.replace(/\s+as\s+/g, ': ') }} = globalThis.__tokenEndsStubs[${ JSON.stringify(from) }] || {};`);

  assert.doesNotMatch(js, /^import\b/m, `${ file }: every import is given`);
  globalThis.__tokenEndsStubs = stubs;
  loads++;

  return import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// load ${ loads }\n`).toString('base64') }`);
}

/** connect.ts over a store in memory; `ends` is GET /me/token-ends' answer, or an error. */
async function connectPage({ store = {}, ends = null, check = { state: 'ok' }, copies = [] } = {}) {
  const kept = new Map();
  const asked = [];
  const saved = [];
  const mod = await pageModule('connect.ts', {
    vue:                 { reactive: (o) => o },
    './connections.mjs': words,
    './api':             {
      saveSecrets:      async(changes) => {
        saved.push(changes);
        Object.assign(store, changes);

        return copies;
      },
      readSecretStore:       async() => ({ ...store }),
      forgetSecretStore:     () => {},
      listCloudCredentials:  async() => [],
      DEV_API:               '/dev-api',
      devFetch:              async(url, init) => {
        asked.push(url);
        if (url === '/dev-api/me/token-ends') {
          if (!ends) {
            throw Object.assign(new Error('No such path.'), { status: 404 });
          }

          return ends;
        }
        if (url === '/dev-api/connections/check') {
          return { host: 'example.com', identity: 'mona', ...check, id: JSON.parse(init.body).id };
        }
        throw new Error(`unexpected ${ url }`);
      },
    },
    './dev-settings.mjs':  { devSettings: () => ({ jiraBase: 'https://jira.example.com' }) },
    './page-memory.mjs':   { readKept: (key) => kept.get(key) || '', writeKept: (key, value) => kept.set(key, value) },
    './install-state':     { installState: { admin: false } },
    './settings-source':   { readDevSettings: async() => ({}) },
  });

  return { mod, asked, saved, store, meta: () => JSON.parse(store[CONNECTION_META_KEY] || '{}') };
}

test('Settings draws each row from the list, for a member too, and leaves the asking to dev-api; one from before it is asked for as it was', async() => {
  const store = { JIRA_TOKEN: VALUE, FIGMA_API_KEY: VALUE, [CONNECTION_META_KEY]: JSON.stringify({ jira: { identity: 'mona', checkedAt: iso(NOW - 3 * DAY) } }) };
  const page = await connectPage({ store, ends: { tokens: { jira: entry(NOW + 5 * DAY) }, workspaces: null } });
  const states = await page.mod.readConnectionStates({});

  assert.equal(states.jira.meta.expiresAt, iso(NOW + 5 * DAY));
  assert.equal(states.jira.meta.checkedAt, iso(NOW));
  assert.equal(states.figma.meta.expiresAt, undefined);
  assert.deepEqual(await page.mod.dailyCheck(NOW), []);
  assert.ok(!page.asked.includes('/dev-api/connections/check'));
  const old = await connectPage({ store: { ...store } });

  assert.equal((await old.mod.readConnectionStates({})).jira.meta.identity, 'mona');
  assert.deepEqual(await old.mod.dailyCheck(NOW), ['jira', 'figma']);
  assert.equal(old.asked.filter((url) => url === '/dev-api/connections/check').length, 2);
});

test('Figma\'s date is saved beside its token, read back into the field, and kept by a check that says no end', async() => {
  const page = await connectPage();
  const outcome = await page.mod.saveConnectionInline('figma', { FIGMA_API_KEY: `figd_${ VALUE }`, FIGMA_EXPIRES: '2027-03-01' });

  assert.equal(outcome.state, 'ok');
  assert.deepEqual(Object.keys(page.saved[0]).sort(), [CONNECTION_META_KEY, 'FIGMA_API_KEY'].sort(), 'the date is no key of the store');
  assert.equal(page.meta().figma.expiresAt, '2027-03-01T23:59:59.000Z');
  assert.equal((await page.mod.readConnectionInlineInit('figma')).FIGMA_EXPIRES, '2027-03-01');
  await page.mod.checkSaved('figma');
  assert.equal(page.meta().figma.expiresAt, '2027-03-01T23:59:59.000Z');
  await page.mod.saveConnectionInline('figma', { FIGMA_API_KEY: `figd_${ VALUE }`, FIGMA_EXPIRES: '' });
  assert.equal(page.meta().figma.expiresAt, undefined, 'taken out again');
});

test('a replaced GitHub token says what became of the release Secrets that held the old one', async() => {
  const said = async(copies) => {
    const outcome = { sentence: 'Signed in as @mona.' };

    await (await connectPage({ copies })).mod.saveConnection('github', { GH_TOKEN: VALUE }, outcome, VALUE);

    return outcome;
  };

  assert.deepEqual(await said([]), { sentence: 'Signed in as @mona.' });
  assert.deepEqual(await said([{ name: 'dev-release-packages', updated: true }]), { sentence: 'Signed in as @mona. Releases use the new token too.', copiesLeft: false });
  const left = await said([{ name: 'dev-release-packages', updated: true }, { name: 'dev-extension-repo-token', updated: false }]);

  assert.equal(left.copiesLeft, true);
  assert.match(left.sentence, /Releases still use the old token: .*dev-extension-repo-token/);
});

/** workspace-service.ts in `count` tabs of one browser, over one Rancher and one dev-api. */
async function workspacePages(count, { tokenAnswer, held = { token: 'token-abcde', via: 'ws-a', owner: MONA.owner }, ends = { tokens: {}, workspaces: held } }) {
  const kept = new Map();
  const mints = [];
  const handed = [];
  const stubs = {
    vue:                  { reactive: (o) => o },
    './api':              {
      devFetch: async(url, init) => {
        await null;
        if (url === '/v3/tokens') {
          mints.push(JSON.parse(init.body));

          return { token: `token-new${ mints.length }:${ VALUE }` };
        }
        assert.equal(url, '/v3/tokens/token-abcde');
        if (tokenAnswer instanceof Error) {
          throw tokenAnswer;
        }

        return tokenAnswer;
      },
    },
    './http':             {
      devApi: async(url, init) => {
        await null;
        if (url === '/me/token-ends') {
          if (!ends) {
            throw Object.assign(new Error('No such path.'), { status: 404 });
          }

          return ends;
        }
        handed.push([url, JSON.parse(init.body)]);

        return { taken: true };
      },
    },
    './versioned-store.mjs': { versionedStore: () => ({}) },
    './page-memory.mjs':     { readKept: (key) => kept.get(key) || '', writeKept: (key, value) => kept.set(key, value) },
  };
  const tabs = [];

  for (let i = 0; i < count; i++) {
    tabs.push(await pageModule('workspace-service.ts', stubs));
  }

  return { tabs, mints, handed };
}

test('the Rancher token a person\'s workspaces share is replaced two weeks before it ends, once however many tabs are open', async() => {
  const soon = await workspacePages(3, { tokenAnswer: { expiresAt: iso(NOW + 13 * DAY) } });

  assert.deepEqual((await Promise.all(soon.tabs.map((tab) => tab.renewRancherToken(NOW)))).sort(), [false, false, true]);
  assert.deepEqual(soon.mints, [{ type: 'token', description: `dev workspaces ${ MONA.owner }`, ttl: 0 }]);
  assert.deepEqual(soon.handed, [['/workspaces/ws-a/rancher-token', { token: `token-new1:${ VALUE }`, rancher: 'https://example.test' }]]);
  assert.equal(await soon.tabs[1].renewRancherToken(NOW + 11 * HOUR), false);
  assert.equal(soon.mints.length, 1);
  const fail = (status) => Object.assign(new Error('answered'), { status });
  const minted = async(opts) => {
    const page = await workspacePages(1, opts);

    await page.tabs[0].renewRancherToken(NOW);

    return page.mints.length;
  };

  assert.equal(await minted({ tokenAnswer: { expired: true, expiresAt: iso(NOW - HOUR) } }), 1);
  assert.equal(await minted({ tokenAnswer: fail(404) }), 1, 'gone from Rancher');
  assert.equal(await minted({ tokenAnswer: { expiresAt: iso(NOW + 15 * DAY) } }), 0);
  assert.equal(await minted({ tokenAnswer: { expiresAt: '' } }), 0, 'one that never ends');
  assert.equal(await minted({ tokenAnswer: fail(503) }), 0, 'a read that failed is no reason to mint');
  assert.equal(await minted({ held: null }), 0);
  assert.equal(await minted({ ends: null }), 0, 'a dev-api from before the list');
});

test('the shell asks for it on a person\'s visit only, and the bell follows the list for everyone who has Workbench', () => {
  assert.match(read('pages/DevShell.vue'), /pageVisit\(\)\.onVisit\(\(\) => \{\n\s+dailyCheck\(\)[^\n]+\n\s+renewRancherToken\(\)/);
  const inbox = read('inbox.ts');

  assert.ok(inbox.indexOf("watchApi('/me/token-ends'") > inbox.indexOf('installState.admin === true, whenUp'), 'not among the watches an administrator alone has');
  assert.match(inbox, /\n {4}ends: +src\.ends,/);
  assert.ok(personRoute('GET', '/me/token-ends'), 'and is not held back until the page knows who is an administrator');
});

/** ConnectionsSection.vue's own updateInlineField. */
function updateInlineField() {
  const file = 'components/connect/ConnectionsSection.vue';
  const names = [...read(file).split('</script>')[0].matchAll(/import (?:\{([^}]*)\}|(\w+)) from/g)].flatMap((m) => (m[1] || m[2]).split(',').map((n) => n.trim().split(' as ').pop()).filter(Boolean));

  return compile(file, Object.fromEntries(names.map((name) => [name, words[name] || {}]))).methods.updateInlineField;
}

/** ConnectSheet.vue drawn for `connection`: `closed` is what its ask was answered, `saves` what it saved. */
async function sheet(connection, { copiesLeft = false, mode = 'connect' } = {}) {
  const saves = [];
  const closed = [];
  const names = [...read('components/connect/ConnectSheet.vue').split('</script>')[0].matchAll(/import \{([^}]*)\} from/g)].flatMap((m) => m[1].split(',').map((n) => n.trim()).filter(Boolean));
  const component = compile('components/connect/ConnectSheet.vue', {
    ...Object.fromEntries(names.map((name) => [name, /^Ui|^(Stack|Row|Grid|Box)$/.test(name) ? stub(name, { slots: name === 'UiModal' ? ['footer'] : [] }) : words[name] || (async() => null)])),
    UiInput:          { props: ['modelValue', 'type'], render() {
      return Vue.h('input', { type: this.type, onInput: (e) => this.$emit('update:modelValue', e.target.value) });
    } },
    NarrowMixin:      { data: () => ({ narrow: false }) },
    ask:              { data: () => ({ asking: null }) },
    askState:         { open: true, seq: 1 },
    connectContext:   () => ({ admin: false, settings: {} }),
    checkFromCluster: async() => ({ state: 'ok', canSave: true, sentence: 'Signed in as mona.', expiresAt: '' }),
    saveConnection:   async(id, values, outcome) => {
      saves.push([id, values, outcome.expiresAt]);
      outcome.copiesLeft = copiesLeft;
    },
    closeAsk:         (answer) => closed.push(answer),
  });
  const held = {};
  const page = mount(() => Vue.h(component, { connection, options: { mode }, ref: (vm) => {
    held.vm = vm;
  } }));

  await flush();

  return { ...page, vm: held.vm, saves, closed };
}

test('the Figma sheet has a date field that may be left empty, and what it saves is the token with the date beside it', async() => {
  for (const [day, end] of [['', ''], ['2027-03-01', '2027-03-01T23:59:59.000Z']]) {
    const page = await sheet('figma');
    const field = page.host.querySelector('input[type=date]');

    assert.ok(field, 'a date is asked for as a date');
    page.vm.values = { FIGMA_API_KEY: `figd_${ VALUE }`, ...(day ? { FIGMA_EXPIRES: day } : {}) };
    await page.vm.check();
    assert.deepEqual(page.saves, [['figma', { FIGMA_API_KEY: `figd_${ VALUE }` }, end]]);
    page.unmount();
  }
  const empty = await sheet('figma');

  empty.vm.values = { FIGMA_EXPIRES: '2027-03-01' };
  await empty.vm.check();
  assert.deepEqual(empty.saves, []);
  assert.match(empty.host.textContent, /Paste the (Figma )?token first/, 'a date alone is not a token');
  empty.unmount();
});

test('a sheet that replaces a token is named for it, and one that adds the first is not', async() => {
  for (const [id, mode, title] of [['figma', 'replace', 'Replace your Figma token'], ['jira', 'replace', 'Replace your Jira token'], ['figma', 'connect', connectionOf('figma', {}).title]]) {
    const page = await sheet(id, { mode });

    assert.equal(page.vm.title, title);
    page.unmount();
  }
});

test('another Figma token pasted in the row does not keep the date of the one before it, and a date given for it stands', () => {
  const change = (at, field) => {
    const vm = { inlineInit: { figma: { FIGMA_API_KEY: 'figd_old', FIGMA_EXPIRES: '2027-01-12' } }, editValues: { figma: at }, editOutcome: {} };

    updateInlineField().call(vm, 'figma', field);

    return vm.editValues.figma;
  };
  const saved = { FIGMA_API_KEY: 'figd_old', FIGMA_EXPIRES: '2027-01-12' };

  assert.deepEqual(change(saved, { key: 'FIGMA_API_KEY', value: 'figd_new' }), { FIGMA_API_KEY: 'figd_new', FIGMA_EXPIRES: '' });
  assert.deepEqual(change({ ...saved, FIGMA_EXPIRES: '2027-03-01' }, { key: 'FIGMA_API_KEY', value: 'figd_new' }), { FIGMA_API_KEY: 'figd_new', FIGMA_EXPIRES: '2027-03-01' });
  assert.deepEqual(change(saved, { key: 'FIGMA_EXPIRES', value: '2027-02-01' }), { FIGMA_API_KEY: 'figd_old', FIGMA_EXPIRES: '2027-02-01' });
  assert.deepEqual(change(saved, { key: 'FIGMA_API_KEY', value: 'figd_old' }), saved);
});

test('a sheet whose token left a release Secret behind stays open to say it, and closes as saved', async() => {
  const page = await sheet('figma', { copiesLeft: true });

  page.vm.values = { FIGMA_API_KEY: `figd_${ VALUE }` };
  await page.vm.check();
  assert.equal(page.vm.outcome.tone, 'attention');
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.deepEqual(page.closed, []);
  page.vm.notNow();
  assert.deepEqual(page.closed, [true]);
  page.unmount();
});
