// Multi-user phase 2's GitHub stores per person, dev-api's half (P2.5, S18; designs/multi-user/handoffs/p2-5-c.md):
// each person's store is told only their own workspaces' items, the events poll's watch goes to the agent pod's person,
// and each store's change stream is followed under its owner. A service older than 8 keeps one store, told and
// followed as before. server.mjs's own functions, sliced out as they ship, and the client itself over a fake fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extServicesClient, EXT_SERVICES_VERSION, EXT_SERVICES_SINCE } from '../dev-api/external-services.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const A = 'local---u-a';
const C = 'local---u-c';
const D = 'local---u-d';

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const instance = (name, owner) => ({ metadata: { name, labels: owner ? { 'dev.rancher.io/owner': owner } : {} } });

/** githubStores and githubWantedSay over people A (the agent pod's), C and D, and three workspaces. */
function wanted({ speaks = true, adopted = true } = {}) {
  const sent = [];
  const records = { [A]: { owner: A }, [C]: { owner: C }, [D]: { owner: D } };
  const fns = built({
    extServices: { speaks: (what) => what === 'person' && speaks },
    githubCall:  async(p, o) => sent.push({ path: p, ...o }),
    people:      {
      agent:   async() => ({ owner: A }),
      adopted: async() => adopted,
      people:  async() => Object.values(records),
      // A legacy label is the same person, under the canonical name.
      byOwner: async(label) => records[label] || (label === 'github---1' ? records[C] : { owner: label, record: false }),
    },
    kubeList:  () => ({ items: [instance('lte-a', A), instance('lte-c', 'github---1'), instance('lte-none', ''), instance('lte-e', 'local---u-e')] }),
    k8s:       async() => ({ items: [] }),
    INSTANCES: '',
  }, [slice('githubStores'), slice('githubWantedSay')].join('\n'), ['githubStores', 'githubWantedSay']);
  const items = [
    { repo: 'o/r', number: 1, kind: 'pr', workspace: 'lte-a' },
    { repo: 'o/r', number: 2, kind: 'pr', workspace: 'lte-c' },
    { repo: 'o/r', number: 3, kind: 'issue', workspace: 'lte-none' },
    { repo: 'o/r', number: 4, kind: 'pr', workspace: 'lte-e' },
  ];
  const watch = [{ repo: 'o/r', number: 9, roles: { requested: true } }];

  return {
    ...fns, sent, items, watch,
  };
}

test('each person\'s store is told their own workspaces\' items; the poll\'s watch goes to the agent pod\'s person', async() => {
  const w = wanted();

  await w.githubWantedSay(w.items, w.watch);
  const by = Object.fromEntries(w.sent.map((s) => [s.owner, s]));

  assert.deepEqual(Object.keys(by).sort(), [A, C, D, 'local---u-e']);
  for (const s of w.sent) {
    assert.equal(s.path, '/github/wanted');
    assert.equal(s.method, 'PUT');
  }
  // A's own, and the one nobody owns; C's under a legacy label is C's; the poll's watch is A's alone.
  assert.deepEqual(by[A].body, { items: [w.items[0], w.items[2]], watch: w.watch });
  assert.deepEqual(by[C].body, { items: [w.items[1]], watch: [] });
  // D has no workspace and is told so, so their store lets go of what they no longer want.
  assert.deepEqual(by[D].body, { items: [], watch: [] });
  // A workspace's owner with no record yet still has their store told.
  assert.deepEqual(by['local---u-e'].body.items, [w.items[3]]);
});

test('a service older than 8 is told the whole list once, as the loop\'s person; before Finish, no store is told anything', async() => {
  const old = wanted({ speaks: false });

  await old.githubWantedSay(old.items, old.watch);
  assert.deepEqual(old.sent, [{
    path: '/github/wanted', method: 'PUT', body: { items: old.items, watch: old.watch },
  }]);
  const before = wanted({ adopted: false });

  // R2 (P2.15): before Finish there is nobody, so no store, the agent pod's included (R1 told the legacy person's).
  await before.githubWantedSay(before.items, before.watch);
  assert.deepEqual(before.sent, []);
  assert.deepEqual((await before.githubStores()).owners, []);
});

/**
 * followGithubAll's loop over stubs: `speaks` and `owners` change between passes; each pass waits on `next()`.
 * followGithub records each stream it is asked for, and runs until its signal stops it.
 */
function streams() {
  const state = { speaks: false, owners: [A] };
  const opened = [];
  let wake = null;
  const githubStreams = new Map();
  const { followGithubAll } = built({
    extServices:       { speaks: () => state.speaks },
    githubStores:      async() => (state.owners ? { owners: state.owners } : Promise.reject(new Error('no records'))),
    githubStreams,
    GITHUB_STREAMS_MS: 1,
    followGithub:      (owner, signal) => {
      opened.push(owner);

      return new Promise((resolve) => signal.addEventListener('abort', resolve));
    },
    setTimeout: (resolve) => {
      wake = resolve;
    },
  }, slice('followGithubAll'), ['followGithubAll']);
  const pass = async() => {
    const w = wake;

    wake = null;
    w();
    await new Promise((resolve) => setImmediate(resolve));
  };

  followGithubAll();

  return {
    state, opened, githubStreams, pass,
  };
}

test('one stream per person once the service speaks 8; one of its own before; an owner gone is stopped', async() => {
  const s = streams();

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(s.opened, [''], 'not heard from yet: the service\'s own stream, whose answer says its version');
  s.state.speaks = true;
  s.state.owners = [A, C];
  await s.pass();
  assert.deepEqual(s.opened, ['', A, C]);
  assert.deepEqual([...s.githubStreams.keys()], [A, C], 'the service\'s own is stopped');
  s.state.owners = null;
  await s.pass();
  assert.deepEqual([...s.githubStreams.keys()], [A, C], 'people unreadable: the streams stay as they are');
  s.state.owners = [A];
  await s.pass();
  assert.deepEqual([...s.githubStreams.keys()], [A]);
  assert.deepEqual(s.opened, ['', A, C], 'nothing opened twice');
});

test('only the agent pod\'s person\'s stream feeds the events shadow; each stream names its owner', () => {
  const follow = slice('followGithub');

  assert.match(follow, /const shadowed = !owner \|\| owner === String\(\(await people\.agent\(\)\.catch\(\(\) => null\)\)\?\.owner \|\| ''\);/);
  assert.match(follow, /shadowed \? \(frame\) => \{\n\s+githubFrame\(frame\);\n\s+shadowFrame\(frame\);\n\s+\} : githubFrame, \{ signal, owner \}\);/);
  assert.match(follow, /if \(signal\?\.aborted\) \{\n\s+return;\n\s+\}/, 'a stopped stream is not opened again');
});

/** The client over a fetch that answers each request with an event stream that closes at once. */
function client(version) {
  const asked = [];
  const api = extServicesClient({
    fetch: async(url, init) => {
      asked.push({ url, headers: init.headers });

      return new Response('data: {"kind":"full","items":[]}\n\n', { status: 200, headers: { 'x-external-services-api': String(version), 'content-type': 'text/event-stream' } });
    },
    mint: async() => ({ token: 't', expiresAt: Date.now() + 3_600_000 }),
  });

  return { api, asked };
}

test('the client: a person\'s stream names them and needs version 8; the service\'s own names nobody; speaks says which', async() => {
  assert.equal(EXT_SERVICES_VERSION, 8);
  assert.equal(EXT_SERVICES_SINCE.person, 8);
  const now = client(8);

  assert.equal(now.api.speaks('person'), false, 'not heard from yet');
  const frames = [];

  assert.equal(await now.api.follow('/github/stream', (f) => frames.push(f), { owner: A }), 'the service closed it');
  assert.equal(now.asked[0].headers['x-dev-owner'], A);
  assert.deepEqual(frames, [{ kind: 'full', items: [] }]);
  assert.equal(now.api.speaks('person'), true);
  await now.api.follow('/github/stream', () => {});
  assert.equal(now.asked[1].headers['x-dev-owner'], undefined);
  assert.equal(now.api.report().stream.open, false);
  // A service of 7 serves the service's own stream, and not a person's.
  const old = client(7);

  await old.api.follow('/github/stream', () => {});
  assert.equal(old.api.speaks('person'), false);
  assert.match(await old.api.follow('/github/stream', () => {}, { owner: A }), /served from version 8/);
});
