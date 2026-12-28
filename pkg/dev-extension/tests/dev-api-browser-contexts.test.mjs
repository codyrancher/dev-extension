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
  const at = server.indexOf('async function githubBrowserSession(');
  const failing = (code, place) => new Function('cdpBase', 'personBrowserPlace', 'fetch', `${ server.slice(at, server.indexOf('\n}\n', at) + 2) }\nreturn githubBrowserSession;`)( // eslint-disable-line no-new-func
    async() => Promise.reject(Object.assign(new Error(`getaddrinfo ${ code } browser.fake`), { code })), () => place, async() => assert.fail('nothing to ask'),
  );
  const none = await failing('ENOTFOUND', { adopted: false })(PERSON);

  assert.deepEqual([none.signedIn, none.reachable], [false, false]);
  assert.doesNotMatch(none.detail, /browser\.fake|getaddrinfo/, 'no inner host name');
  await assert.rejects(failing('EAI_AGAIN', { adopted: false })(PERSON), /EAI_AGAIN/, 'a lookup that failed says nothing of the browser');
  await assert.rejects(failing('ENOTFOUND', { adopted: true })(PERSON), /ENOTFOUND/, 'the shared browser is always there: gone is a fault');
  await assert.rejects(failing('ENOTFOUND', null)(), /ENOTFOUND/);
});
