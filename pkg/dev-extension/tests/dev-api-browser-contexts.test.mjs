// The browser contexts' records are one document per person: two workspaces asking at once must both be in it, and a
// read that failed must not be taken for an empty one (the context it forgets stays open, and no sweep closes it).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(root, 'dev-api/server.mjs'), 'utf8');

function between(from, to) {
  const start = server.indexOf(from);
  const end = server.indexOf(to, start);

  assert.ok(start > 0 && end > start, `${ from } is in server.mjs`);

  return server.slice(start, end);
}

const PERSON = { owner: 'local---user-a', userId: 'user-a' };
const later = (value) => new Promise((resolve) => setTimeout(resolve, 5, value));

/** The section as it ships, on a browser and a document of its own. */
function rig({ contexts = {}, open = [], readFails = () => false, writeFails = () => false } = {}) {
  const state = { doc: { contexts }, open: new Set(open), made: 0 };
  const session = {
    close() {},
    async send(method, params = {}) {
      if (method === 'Target.createBrowserContext') {
        const id = `NEW${ ++state.made }`;

        state.open.add(id);

        return { browserContextId: id };
      }
      if (method === 'Target.disposeBrowserContext') {
        state.open.delete(params.browserContextId);
      }

      return { browserContextIds: [...state.open], targetInfos: [], cookies: [] };
    },
  };
  const make = new Function('deps', `
    const { personBrowserPlaces, browserDocRead, browserDocWrite, hubPublish, cdpBase, fetch, cdpSession, githubCookieParams, githubSessionValue, browserCookieParams,
      personHere, callerOf, browserHomeNeeded, BROWSER_HOME_URL, BROWSER_CONTEXT_NAME, BROWSER_AGENT_NAME, BROWSER_CONTEXT_TOUCH_MS, BROWSER_CONTEXT_IDLE_MS } = deps;
    ${ between('const toolStartTurns = new Map();', '/** Who holds a kind now') }
    ${ between('// Per-person workspace browser contexts', '/** DELETE /browser/tabs/{targetId}') }
    return { browserContextFor, browserContextClose, turns: toolStartTurns };`); // eslint-disable-line no-new-func
  const api = make({
    personBrowserPlaces: () => ({ contexts: { namespace: 'dev-u-user-a', name: 'browser-contexts', key: 'contexts.json' } }),
    browserDocRead:      async() => {
      if (readFails()) {
        throw Object.assign(new Error('the apiserver timed out'), { status: 504 });
      }

      return later(structuredClone(state.doc));
    },
    browserDocWrite: async(place, value) => {
      if (writeFails()) {
        throw Object.assign(new Error('the apiserver timed out'), { status: 504 });
      }
      state.doc = await later(structuredClone(value));
    },
    hubPublish:               () => {},
    cdpBase:                  async() => 'http://browser',
    fetch:                    async() => ({ ok: true, json: async() => ({ webSocketDebuggerUrl: 'ws://browser' }) }),
    cdpSession:               () => session,
    githubCookieParams:       () => [],
    githubSessionValue:       () => '',
    browserCookieParams:      () => [],
    personHere:               async() => PERSON,
    callerOf:                 async() => ({}),
    browserHomeNeeded:        () => false,
    BROWSER_HOME_URL:         'https://github.com/',
    BROWSER_CONTEXT_NAME:     /^[a-z0-9-]+$/,
    BROWSER_AGENT_NAME:       /^[a-z0-9-]+$/,
    BROWSER_CONTEXT_TOUCH_MS: 60_000,
    BROWSER_CONTEXT_IDLE_MS:  1,
  });

  return { ...api, state };
}

test('two workspaces asking at once are both written down, and so is one closing while another asks', async() => {
  const { browserContextFor, browserContextClose, turns, state } = rig();

  await Promise.all([browserContextFor({}, 'lte-one'), browserContextFor({}, 'lte-two'), browserContextFor({}, 'lte-one', 'agent-a')]);
  assert.deepEqual(Object.keys(state.doc.contexts).sort(), ['lte-one', 'lte-one/agent-a', 'lte-two']);

  await Promise.all([browserContextClose('lte-one', PERSON), browserContextFor({}, 'lte-three')]);
  assert.deepEqual(Object.keys(state.doc.contexts).sort(), ['lte-one/agent-a', 'lte-three', 'lte-two']);
  assert.deepEqual([...state.open].sort(), Object.values(state.doc.contexts).map((c) => c.id).sort(), 'every open context is one a sweep can close');
  await later();
  assert.equal(turns.size, 0, 'and no turn is kept once it is done');
});

test('records that could not be read are not taken for none: nothing is made again or written away', async() => {
  const contexts = { 'lte-one': { id: 'ONE', created: '2026-01-01T00:00:00Z', used: '2026-01-01T00:00:00Z' }, 'lte-two': { id: 'TWO', created: '2026-01-01T00:00:00Z', used: '2026-01-01T00:00:00Z' } };
  let reads = 0;
  const { browserContextFor, state } = rig({ contexts, open: ['ONE', 'TWO'], readFails: () => ++reads === 1 });

  await browserContextFor({}, 'lte-one').catch(() => {});
  assert.deepEqual([...state.open], ['ONE', 'TWO'], 'its own context is still the one it has');
  assert.equal((await browserContextFor({}, 'lte-one')).id, 'ONE');
  assert.deepEqual(Object.keys(state.doc.contexts), ['lte-one', 'lte-two']);
});

test('a new context that could not be written down is closed again', async() => {
  const { browserContextFor, state } = rig({ writeFails: () => true });

  await assert.rejects(browserContextFor({}, 'lte-one'), /timed out/);
  assert.deepEqual([...state.open], []);
});

test('a person with no browser yet is signed out, where one that could not be asked is an error', async() => {
  const span = (from) => server.slice(server.indexOf(from), server.indexOf('\n}\n', server.indexOf(from)) + 2);
  const failing = (code, place) => {
    const down = async() => Promise.reject(Object.assign(new Error(`getaddrinfo ${ code } browser.fake`), { code }));
    const deps = {
      cdpBase: down, browserSession: down, personBrowserPlace: () => place, fetch: async() => assert.fail('nothing to ask'), browserContextRecords: async() => ({}), browserContextsView: () => ({ contexts: [] }), BROWSER_CONTEXT_IDLE_MS: 1,
    };

    return new Function(...Object.keys(deps), `${ between('const BROWSER_NONE =', '/**\n * Whether `person`') }\n${ span('async function githubBrowserSession(') }\n${ span('async function browserContextsList(') }\nreturn { session: githubBrowserSession, contexts: browserContextsList };`)(...Object.values(deps)); // eslint-disable-line no-new-func
  };
  const none = failing('ENOTFOUND', { adopted: false });
  const session = await none.session(PERSON);
  const contexts = await none.contexts(PERSON);

  assert.deepEqual([session.signedIn, session.reachable, session.none], [false, false, true]);
  assert.deepEqual([contexts.reachable, contexts.none, contexts.detail], [false, true, session.detail]);
  assert.doesNotMatch(session.detail, /browser\.fake|getaddrinfo/, 'no inner host name');
  for (const [other, why] of [
    [failing('EAI_AGAIN', { adopted: false }), 'a lookup that failed says nothing of the browser'],
    [failing('ENOTFOUND', { adopted: true }), 'the shared browser is always there: gone is a fault'],
    [failing('ENOTFOUND', null), 'and so it is for a call with no person'],
  ]) {
    await assert.rejects(other.session(PERSON), /getaddrinfo/, why);
    assert.equal((await other.contexts(PERSON)).none, undefined, why);
  }
});

test('a browser at rest is said to rest, and one that can\'t be told to be at rest is not answering', async() => {
  const span = (from) => server.slice(server.indexOf(from), server.indexOf('\n}\n', server.indexOf(from)) + 2);
  const silent = (state, place = { adopted: false, namespace: 'dev-u-x', service: 'browser' }) => {
    const deps = {
      cdpBase: async() => 'http://10.0.0.1:9222', fetch: async() => Promise.reject(new Error('refused')), personBrowserPlace: () => place, personBrowserLook: async() => state(), browserNoneYet: () => false, BROWSER_NONE: {}, cdpSession: () => assert.fail('no session'),
      failure: (status, message) => Object.assign(new Error(message), { status }), browserContextRecords: async() => ({}), browserContextsView: () => ({ contexts: [] }), BROWSER_CONTEXT_IDLE_MS: 1,
    };

    return new Function(...Object.keys(deps), `${ ['browserSilent', 'githubBrowserSession', 'browserSession', 'browserContextsList'].map((name) => span(`async function ${ name }(`)).join('\n') }\nreturn { session: githubBrowserSession, open: browserSession, contexts: browserContextsList };`)(...Object.values(deps)); // eslint-disable-line no-new-func
  };
  const stopped = () => ({ state: { state: 'stopped' } });
  const rests = silent(stopped);

  assert.deepEqual(await rests.session(PERSON), { signedIn: false, reachable: false, resting: true, detail: 'Your agents\' browser is resting.' });
  await assert.rejects(rests.open(PERSON), { status: 503, message: 'Your agents\' browser is resting.' });
  assert.deepEqual(await rests.contexts(PERSON), { reachable: false, resting: true, detail: 'Your agents\' browser is resting.', idleMs: 1, contexts: [] });
  for (const [other, why] of [
    [silent(() => ({ state: { state: 'running' } })), 'it is there and gives no answer'],
    [silent(() => { throw new Error('timed out'); }), 'its Deployment could not be read'],
    [silent(stopped, { adopted: true, namespace: 'dev-system', service: 'browser' }), 'the first browser is never at rest, and nobody can start it from here'],
    [silent(stopped, null), 'a call with no person'],
  ]) {
    assert.deepEqual(await other.session(PERSON), { signedIn: false, reachable: false, detail: 'Your agents\' browser is not answering.' }, why);
    assert.equal((await other.contexts(PERSON)).resting, undefined, why);
  }
});

test('the contexts and tabs the browser has are one reading, for the list and for the window it always keeps', async() => {
  const span = (from) => server.slice(server.indexOf(from), server.indexOf('\n}\n', server.indexOf(from)) + 2);
  const sent = [];
  const answers = { 'Target.getBrowserContexts': { browserContextIds: ['ONE'] }, 'Target.getTargets': { targetInfos: [{ targetId: 'T1' }] } };
  const session = { close() {}, send: async(method) => sent.push(method) && (answers[method] || {}) };
  const deps = {
    browserSession: async() => session, browserContextRecords: async() => ({ 'lte-one': { id: 'ONE' } }), browserContextsView: (given) => given, BROWSER_CONTEXT_IDLE_MS: 1, browserHomeNeeded: ({ contextIds, targets, closing }) => contextIds.length + targets.length === closing.length, BROWSER_HOME_URL: 'https://home.test/',
  };
  const { list, keep } = new Function(...Object.keys(deps), `${ ['browserTargets', 'browserKeepWindow', 'browserContextsList'].map((name) => span(`async function ${ name }(`)).join('\n') }\nreturn { list: browserContextsList, keep: browserKeepWindow };`)(...Object.values(deps)); // eslint-disable-line no-new-func

  assert.deepEqual(await list(PERSON), {
    reachable: true, idleMs: 1, records: { 'lte-one': { id: 'ONE' } }, contextIds: ['ONE'], targets: [{ targetId: 'T1' }],
  });
  await keep(session);
  assert.ok(!sent.includes('Target.createTarget'), 'something is left in it');
  await keep(session, ['T1', 'T2']);
  assert.equal(sent.at(-1), 'Target.createTarget', 'nothing would be');
});

test('signing out asks the browser itself, and one that does not answer is a 503', async() => {
  const at = server.indexOf('async function githubBrowserSignOut(');
  const written = [];
  const make = (browserSession) => new Function('browserSession', 'GITHUB_SESSION_COOKIES', 'hubPublish', `${ server.slice(at, server.indexOf('\n}\n', at) + 2) }\nreturn githubBrowserSignOut;`)(browserSession, ['user_session'], () => {}); // eslint-disable-line no-new-func
  const session = {
    send: async(method, params) => {
      if (params?.cookies) {
        written.push(...params.cookies.map((c) => [c.name, c.value]));
      }

      return { cookies: [{ name: 'user_session', domain: '.github.com' }, { name: 'user_session', domain: 'other.test' }] };
    },
  };

  assert.deepEqual(await make(async() => session)(PERSON), { signedOut: true, cookies: 1 });
  assert.deepEqual(written, [['user_session', '']]);
  await assert.rejects(make(async() => Promise.reject(Object.assign(new Error('not answering'), { status: 503 })))(PERSON), (e) => e.status === 503);
});
