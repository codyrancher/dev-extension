// Step 10 of the data-model refactor: one Kubernetes informer in dev-api.
//
// dev-api listed the same workspace objects on six clocks: the Installations about sixteen times a
// minute, the labelled namespaces, Deployments and pods four times each, every `dev-terminal`
// ConfigMap four times, the automation definitions six. Now each kind is listed once and watched
// (dev-api/informer.mjs): resumed from its resourceVersion when a watch ends or drops, listed again
// on a 410, with a doubling wait on errors. The loops read the copies; a watched change rebuilds the
// registrar and moves the workspace's status at once; a lost `dev-terminal` is put back seconds after
// it goes. The listing of conversations is the lease holder's alone and keeps its document in memory.
// The agent pod's registrar-state.sh asks dev-api which workspaces are downstream instead of listing
// every Installation. And step 9's leftovers - PUT /workspaces/stages and the stage store's watch -
// are gone.
//
// The informer runs here against a fake apiserver that serves a LIST and then a WATCH as chunked JSON
// lines; server.mjs's own readers run against the same fake through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  informerFor, informerSoon, informerBackoff, informerLines, informerDiff, informerExpired, informerKey, INFORMER_TIMEOUT_S,
} from '../dev-api/informer.mjs';
import { terminalsToRepair, terminalRepairOutcome } from '../dev-api/workspace-setup.mjs';
import { singleFlight } from '../dev-api/housekeeping.mjs';
import { hooksValidateToolTooLong } from '../dev-api/hooks-validate.mjs';
import { PERSON_POD_REASONS, personPodUnplaced } from '../dev-api/person-pod.mjs';
import { treeVolumesBaselineFixes } from '../dev-api/tree-volumes.mjs';
import { automationWriteNameOk } from '../dev-api/automation-writes.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { openCapacity } from './capacity-open.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { identityOf, identityRow } from '../workspace-identity.mjs';
import { workspaceOwnDeployment, workspaceOwnPods } from '../workspace-own.mjs';
import { workspacePausedBy } from '../workspace-paused.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

const WS = 'dev.rancher.io/workspace';
const TOOL = 'dev.rancher.io/tool';
const TOOL_OF = 'dev.rancher.io/tool-of';
const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

/** A top-level statement that ends with `});` at the start of a line. */
function callOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n});\n', start) + 4);
}

/** One line of a source, from where `prefix` starts it. */
function lineOf(text, prefix) {
  const at = text.indexOf(`\n${ prefix }`);

  assert.ok(at >= 0, `${ prefix } is there`);

  return text.slice(at + 1, text.indexOf('\n', at + 1));
}

/** Wait until `cond()` is true, or fail after `ms`. */
async function until(cond, ms = 4_000, what = 'the condition') {
  const end = Date.now() + ms;

  while (!(await cond())) {
    if (Date.now() > end) {
      assert.fail(`${ what } did not happen within ${ ms } ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── A fake apiserver: LIST, then WATCH as chunked JSON lines ─────────────────────────────────────

/**
 * Kinds are registered by path and selector. A LIST answers the items and the current
 * resourceVersion; a WATCH from a version replays what happened after it and then streams what
 * `emit` adds, one JSON object per line. `drop` cuts a watch's connection, `end` closes it as the
 * apiserver's timeout does, `expire` makes a watch from an older version a 410 (as a status or as an
 * ERROR event), `failLists`/`refuseWatches` answer the next n of each with a 500. Every request is
 * in `log`.
 */
async function fakeApiserver() {
  const kinds = new Map();
  const log = [];
  let rv = 100;
  const watchers = new Set();

  const keyOf = (pathname, params) => `${ pathname }|${ params.get('labelSelector') || '' }|${ params.get('fieldSelector') || '' }`;

  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://apiserver');
    const watch = url.searchParams.get('watch') === '1';
    const from = url.searchParams.get('resourceVersion') || '';

    log.push({
      method: req.method, path: url.pathname, query: url.search, watch, from, at: Date.now(),
    });
    if (req.method !== 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');

      return;
    }
    const kind = kinds.get(keyOf(url.pathname, url.searchParams));

    if (!kind) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ kind: 'Status', code: 404, message: 'not found' }));

      return;
    }
    if (!watch) {
      if (kind.failLists > 0) {
        kind.failLists--;
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ kind: 'Status', code: 500, message: 'etcd is having a day' }));

        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ kind: 'List', metadata: { resourceVersion: String(rv) }, items: [...kind.items.values()] }));

      return;
    }
    if (kind.refuseWatches > 0) {
      kind.refuseWatches--;
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ kind: 'Status', code: 500, message: 'not now' }));

      return;
    }
    if (kind.expiredBelow && Number(from) < kind.expiredBelow) {
      const status = { kind: 'Status', code: 410, reason: 'Expired', message: `too old resource version: ${ from } (${ kind.expiredBelow })` };

      if (kind.expireAs === 'status') {
        res.writeHead(410, { 'content-type': 'application/json' });
        res.end(JSON.stringify(status));
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(`${ JSON.stringify({ type: 'ERROR', object: status }) }\n`);
      }

      return;
    }
    res.writeHead(200, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' });
    res.flushHeaders();
    for (const e of kind.history) {
      if (e.rv > Number(from)) {
        res.write(`${ JSON.stringify({ type: e.type, object: e.object }) }\n`);
      }
    }
    const w = { kind, res };

    watchers.add(w);
    res.on('close', () => watchers.delete(w));
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));

  const api = {
    url: `http://127.0.0.1:${ httpServer.address().port }`,
    log,
    rv:  () => rv,
    /** Register a kind with its objects. */
    kind(pathname, { label = '', field = '' } = {}, items = []) {
      const kind = {
        items: new Map(), history: [], failLists: 0, refuseWatches: 0, expiredBelow: 0, expireAs: 'status',
      };

      for (const o of items) {
        o.metadata.resourceVersion = String(++rv);
        kind.items.set(informerKey(o), o);
      }
      kinds.set(`${ pathname }|${ label }|${ field }`, kind);

      return kind;
    },
    /** Something happened to an object: kept, remembered for a watch that resumes, and sent to every watch now. */
    emit(kind, type, object) {
      const o = JSON.parse(JSON.stringify(object));

      o.metadata.resourceVersion = String(++rv);
      if (type === 'DELETED') {
        kind.items.delete(informerKey(o));
      } else if (type !== 'BOOKMARK') {
        kind.items.set(informerKey(o), o);
      }
      if (type !== 'BOOKMARK') {
        kind.history.push({ rv, type, object: o });
      }
      for (const w of watchers) {
        if (w.kind === kind && !w.res.destroyed && !w.res.writableEnded) {
          w.res.write(`${ JSON.stringify({ type, object: o }) }\n`);
        }
      }

      return o;
    },
    /** Change what a LIST answers without a watch hearing it: the history a 410 makes unreachable. */
    quietly(kind, change) {
      change(kind.items);
      for (const o of kind.items.values()) {
        if (!o.metadata.resourceVersion) {
          o.metadata.resourceVersion = String(++rv);
        }
      }
      rv++;
    },
    watching: (kind) => [...watchers].filter((w) => w.kind === kind).length,
    drop(kind) {
      for (const w of [...watchers]) {
        if (w.kind === kind) {
          watchers.delete(w);
          w.res.socket.destroy();
        }
      }
    },
    end(kind) {
      for (const w of [...watchers]) {
        if (w.kind === kind) {
          watchers.delete(w);
          w.res.end();
        }
      }
    },
    async close() {
      for (const w of watchers) {
        w.res.socket?.destroy();
      }
      httpServer.closeAllConnections?.();
      await new Promise((resolve) => httpServer.close(resolve));
    },
  };

  return api;
}

const named = (name, extra = {}) => ({ metadata: { name, ...extra } });

// ── The informer ───────────────────────────────────────────────────────────────────────────────

test('the pieces: a key, the doubling wait, whole lines out of a stream, what moved between two copies, what a 410 says', () => {
  assert.equal(informerKey({ metadata: { name: 'dev-a' } }), 'dev-a');
  assert.equal(informerKey({ metadata: { namespace: 'dev-a', name: 'dev-terminal' } }), 'dev-a/dev-terminal');
  assert.deepEqual([0, 1_000, 2_000, 16_000, 30_000].map((w) => informerBackoff(w)), [1_000, 2_000, 4_000, 30_000, 30_000]);
  const { events, rest } = informerLines('{"type":"ADDED","object":{}}\n\nnot json\n{"type":"MOD');

  assert.deepEqual(events, [{ type: 'ADDED', object: {} }]);
  assert.equal(rest, '{"type":"MOD');
  const a = { metadata: { name: 'a', resourceVersion: '1' } };
  const b = { metadata: { name: 'b', resourceVersion: '2' } };
  const b2 = { metadata: { name: 'b', resourceVersion: '3' } };
  const c = { metadata: { name: 'c', resourceVersion: '4' } };

  assert.deepEqual(informerDiff(new Map([['a', a], ['b', b]]), new Map([['b', b2], ['c', c]])).map((m) => [m.type, m.object.metadata.name]), [['MODIFIED', 'b'], ['ADDED', 'c'], ['DELETED', 'a']]);
  assert.ok(informerExpired({ code: 410 }));
  assert.ok(informerExpired({ message: 'too old resource version: 5 (90)' }));
  assert.ok(!informerExpired({ code: 500, message: 'not now' }));
  // client-go's five to ten minutes, so the kinds do not all reconnect together.
  assert.deepEqual(INFORMER_TIMEOUT_S, [300, 600]);
});

test('a kind is listed once, then watched: every event moves the copy, and the copy is what is read', async() => {
  const api = await fakeApiserver();
  const kind = api.kind('/api/v1/namespaces', { label: WS }, [named('dev-a', { labels: { [WS]: 'a' } })]);
  const heard = [];
  const informer = informerFor({ fetch, root: api.url, backoffMs: [10, 80] });

  try {
    assert.equal(informer.list('ns'), null, 'nothing to read before it is added');
    informer.add('ns', { path: '/api/v1/namespaces', query: `labelSelector=${ encodeURIComponent(WS) }`, onChange: (type, o) => heard.push([type, o?.metadata?.name]) });
    await until(() => informer.current('ns') && api.watching(kind) === 1, 4_000, 'the first list and its watch');
    assert.deepEqual(informer.list('ns').map((o) => o.metadata.name), ['dev-a']);
    assert.deepEqual(heard, [['SYNCED', undefined]], 'the first list is a sync, not an ADDED per object');
    const lists = api.log.filter((l) => !l.watch);

    assert.equal(lists.length, 1);
    assert.equal(lists[0].query, `?labelSelector=${ encodeURIComponent(WS) }`, 'the selector is the kind\'s');
    const watch = api.log.find((l) => l.watch);

    assert.equal(watch.from, String(api.rv()), 'watched from the LIST\'s version, not an item\'s');
    assert.match(watch.query, /allowWatchBookmarks=true/);
    assert.match(watch.query, /timeoutSeconds=(\d+)/);
    assert.ok(Number(/timeoutSeconds=(\d+)/.exec(watch.query)[1]) >= 300);

    api.emit(kind, 'ADDED', named('dev-b', { labels: { [WS]: 'b' }, managedFields: [{ manager: 'kubectl' }] }));
    api.emit(kind, 'MODIFIED', named('dev-a', { labels: { [WS]: 'a' }, annotations: { title: 'A' } }));
    api.emit(kind, 'DELETED', named('dev-b', { labels: { [WS]: 'b' } }));
    await until(() => heard.length === 4, 4_000, 'three events');
    assert.deepEqual(heard.slice(1), [['ADDED', 'dev-b'], ['MODIFIED', 'dev-a'], ['DELETED', 'dev-b']]);
    assert.deepEqual(informer.list('ns').map((o) => o.metadata.annotations?.title), ['A']);
    assert.equal(informer.get('ns', 'dev-b'), null, 'gone is null');
    assert.equal(informer.get('ns', 'dev-a').metadata.annotations.title, 'A');
    assert.equal(api.log.filter((l) => !l.watch).length, 1, 'no LIST for any of it');
    const r = informer.report().ns;

    assert.equal(r.events, 3);
    assert.equal(r.lists, 1);
    assert.equal(r.items, 1);
    assert.equal(r.open, true);
    // An object a watch brings has no managedFields in the copy: most of an object, read by nobody.
    api.emit(kind, 'ADDED', named('dev-c', { managedFields: [{ manager: 'x' }] }));
    await until(() => informer.get('ns', 'dev-c'), 4_000, 'dev-c');
    assert.equal(informer.get('ns', 'dev-c').metadata.managedFields, undefined);
  } finally {
    informer.stop();
    await api.close();
  }
});

test('a watch that drops is resumed from the last version seen, and what happened meanwhile still arrives; a watch the apiserver ends is watched again', async() => {
  const api = await fakeApiserver();
  const kind = api.kind('/api/v1/pods', { label: WS }, [named('pod-a', { namespace: 'dev-a' })]);
  const heard = [];
  const informer = informerFor({ fetch, root: api.url, backoffMs: [10, 80] });

  try {
    informer.add('pods', { path: '/api/v1/pods', query: `labelSelector=${ encodeURIComponent(WS) }`, onChange: (type, o) => heard.push([type, o?.metadata?.name]) });
    await until(() => api.watching(kind) === 1);
    api.emit(kind, 'MODIFIED', named('pod-a', { namespace: 'dev-a', labels: { x: '1' } }));
    await until(() => heard.length === 2);
    const seen = String(api.rv());

    // Cut: no FIN, the socket just goes, as a node or a proxy losing it does.
    api.drop(kind);
    // Something happens while nobody is watching. The resumed watch replays it.
    api.emit(kind, 'ADDED', named('pod-b', { namespace: 'dev-b' }));
    await until(() => heard.some(([t, n]) => t === 'ADDED' && n === 'pod-b'), 4_000, 'the event from the gap');
    const resumed = api.log.filter((l) => l.watch);

    assert.equal(resumed.length, 2);
    assert.equal(resumed[1].from, seen, 'from the version of the last event, not a new LIST');
    assert.equal(api.log.filter((l) => !l.watch).length, 1, 'still the one LIST');
    let r = informer.report().pods;

    assert.equal(r.drops, 1);
    assert.equal(r.relists, 0);

    // The apiserver closes every watch after timeoutSeconds: watched again at once from the same place.
    await until(() => api.watching(kind) === 1);
    const before = String(api.rv());

    api.end(kind);
    await until(() => api.log.filter((l) => l.watch).length === 3, 4_000, 'the third watch');
    assert.equal(api.log.filter((l) => l.watch)[2].from, before);
    r = informer.report().pods;
    assert.equal(r.reconnects, 1);
    assert.equal(r.lists, 1);

    // A bookmark moves the version with nothing else: the next watch starts from it.
    await until(() => api.watching(kind) === 1);
    const mark = api.emit(kind, 'BOOKMARK', { metadata: { name: '' } });

    await until(() => informer.report().pods.bookmarks === 1);
    api.end(kind);
    await until(() => api.log.filter((l) => l.watch).length === 4, 4_000, 'the fourth watch');
    assert.equal(api.log.filter((l) => l.watch)[3].from, mark.metadata.resourceVersion, 'from the bookmark');
    assert.deepEqual(informer.list('pods').map((o) => o.metadata.name).sort(), ['pod-a', 'pod-b']);
  } finally {
    informer.stop();
    await api.close();
  }
});

test('a watch still open past its own timeout is a connection that died without saying so: given up and resumed from its version', async() => {
  const api = await fakeApiserver();
  const kind = api.kind('/apis/apps/v1/deployments', { label: WS }, [named('dev-a', { namespace: 'dev-a' })]);
  // The fake never ends a watch; asked for 0 s with 0.1 s of grace, the informer gives each up at 100 ms.
  const informer = informerFor({
    fetch, root: api.url, backoffMs: [10, 80], timeoutS: [0, 0], graceS: 0.1,
  });

  try {
    informer.add('deployments', { path: '/apis/apps/v1/deployments', query: `labelSelector=${ encodeURIComponent(WS) }` });
    await until(() => api.log.filter((l) => l.watch).length >= 3, 4_000, 'two watches given up');
    const watches = api.log.filter((l) => l.watch);

    assert.ok(watches.every((w) => w.from === watches[0].from), 'each resumed from the same version');
    assert.equal(api.log.filter((l) => !l.watch).length, 1, 'never listed again for it');
    assert.ok(informer.report().deployments.drops >= 2);
    assert.equal(informer.current('deployments'), true, 'a copy that is being watched again is current');
    assert.ok(api.watching(kind) <= 1);
  } finally {
    informer.stop();
    await api.close();
  }
});

for (const expireAs of ['status', 'event']) {
  test(`a version the apiserver has forgotten (a 410 ${ expireAs === 'status' ? 'on the open' : 'as an ERROR event' }) is listed again, and what moved across the gap is told as events`, async() => {
    const api = await fakeApiserver();
    const kind = api.kind(INSTANCES, {}, [named('a', { labels: { [WS]: 'a' } }), named('b', { labels: { [WS]: 'b' } })]);
    const heard = [];
    const informer = informerFor({ fetch, root: api.url, backoffMs: [10, 80] });

    try {
      informer.add('instances', { path: INSTANCES, onChange: (type, o) => heard.push([type, o?.metadata?.name]) });
      await until(() => api.watching(kind) === 1);
      // While it is away: `a` went, `b` changed and `c` came, and none of it is in the watch's history any more.
      api.quietly(kind, (items) => {
        items.delete('a');
        items.set('b', named('b', { labels: { [WS]: 'b', role: 'review' } }));
        items.set('c', named('c', { labels: { [WS]: 'c' } }));
      });
      kind.expiredBelow = api.rv();
      kind.expireAs = expireAs;
      // And then its connection goes: the watch it resumes from its old version is a 410.
      api.drop(kind);
      await until(() => informer.report().instances.relists === 1, 4_000, 'the relist');
      await until(() => api.watching(kind) === 1, 4_000, 'the watch after it');
      const r = informer.report().instances;

      assert.equal(r.gone, 1);
      assert.equal(r.lists, 2);
      assert.deepEqual(heard.slice(1).sort(), [['ADDED', 'c'], ['DELETED', 'a'], ['MODIFIED', 'b'], ['SYNCED', undefined]].sort());
      assert.deepEqual(informer.list('instances').map((o) => o.metadata.name).sort(), ['b', 'c']);
      assert.equal(informer.get('instances', 'b').metadata.labels.role, 'review');
      assert.equal(api.log.filter((l) => l.watch).at(-1).from, String(api.rv()), 'watched from the new LIST\'s version');
    } finally {
      informer.stop();
      await api.close();
    }
  });
}

test('errors wait, doubling: a LIST that fails, and a watch refused three times running is given up for a fresh LIST', async() => {
  const api = await fakeApiserver();
  const kind = api.kind('/api/v1/namespaces', { label: TOOL }, [named('lte-a-dev-server')]);
  const informer = informerFor({ fetch, root: api.url, backoffMs: [40, 320] });

  kind.failLists = 3;
  try {
    informer.add('tools', { path: '/api/v1/namespaces', query: `labelSelector=${ encodeURIComponent(TOOL) }` });
    await until(() => informer.current('tools'), 4_000, 'a list that succeeds');
    const lists = api.log.filter((l) => !l.watch).map((l) => l.at);
    const gaps = lists.slice(1).map((at, i) => at - lists[i]);

    assert.equal(lists.length, 4, 'three failures, then the one that worked');
    // 40, 80, 160 ms: each wait at least the one it doubles, give or take the clock.
    assert.ok(gaps[0] >= 35 && gaps[1] >= 75 && gaps[2] >= 150, `the waits were ${ gaps.join(', ') } ms`);
    assert.ok(gaps[2] > gaps[0], 'longer each time');
    assert.equal(informer.report().tools.errors, 3);
    assert.match(informer.report().tools.error, /^$/, 'the error is cleared by the LIST that worked');

    // Now the watch is refused, three times: the version is dropped and the kind listed afresh.
    kind.refuseWatches = 3;
    api.end(kind);
    await until(() => informer.report().tools.relists === 1, 4_000, 'the fresh list');
    const r = informer.report().tools;

    assert.equal(r.errors, 6);
    assert.equal(r.gone, 0, 'not a 410: refused');
    await until(() => api.watching(kind) === 1, 4_000, 'a watch that works again');
  } finally {
    informer.stop();
    await api.close();
  }
});

test('a type this cluster does not have is said once and looked for again slowly; a copy whose watch has been down too long is not answered from', async() => {
  const api = await fakeApiserver();
  const kind = api.kind('/api/v1/configmaps', { field: 'metadata.name=dev-terminal' }, [named('dev-terminal', { namespace: 'dev-a' })]);
  const lines = [];
  const informer = informerFor({
    fetch, root: api.url, backoffMs: [10, 80], staleMs: 150, log: (l) => lines.push(l),
  });

  try {
    informer.add('missing', { path: '/apis/nope.io/v1/things' });
    informer.add('terminals', { path: '/api/v1/configmaps', query: `fieldSelector=${ encodeURIComponent('metadata.name=dev-terminal') }` });
    await until(() => informer.absent('missing') && api.watching(kind) === 1);
    assert.equal(informer.list('missing'), null);
    assert.equal(informer.get('missing', 'x'), undefined, 'cannot say');
    assert.equal(api.log.filter((l) => l.path === '/apis/nope.io/v1/things').length, 1, 'asked once');
    assert.match(lines.join('\n'), /missing: this cluster has no such type/);
    await sleep(60);
    assert.equal(api.log.filter((l) => l.path === '/apis/nope.io/v1/things').length, 1, 'and not again for a minute');

    assert.equal(informer.current('terminals'), true);
    // The apiserver goes away: the copy is current for staleMs after the watch closed, then not.
    await api.close();
    await until(() => !informer.current('terminals'), 4_000, 'the copy going stale');
    assert.equal(informer.list('terminals'), null, 'null: the readers LIST, as when a LIST failed');
    assert.equal(informer.get('terminals', 'dev-a/dev-terminal'), undefined);
    assert.ok(informer.report().terminals.drops + informer.report().terminals.errors >= 1);
  } finally {
    informer.stop();
  }
});

test('informerSoon: asks close together are one run, and an ask during a run is one more run after it', async() => {
  let runs = 0;
  let release;
  const soon = informerSoon(async() => {
    runs++;
    if (runs === 1) {
      await new Promise((resolve) => {
        release = resolve;
      });
    }
  }, 10);

  soon();
  soon();
  soon();
  await until(() => runs === 1);
  soon();
  soon();
  await sleep(40);
  assert.equal(runs, 1, 'held while the first runs');
  release();
  await until(() => runs === 2);
  await sleep(40);
  assert.equal(runs, 2, 'one more, not one per ask');
});

// ── server.mjs's readers, on the informer's copies ──────────────────────────────────────────────

/** A workspace's objects as the fake apiserver keeps them. */
function workspaceObjects(name, { cluster = 'local', role = '' } = {}) {
  return {
    instance:   named(name, { labels: { [WS]: name, 'dev.rancher.io/cluster': cluster, ...(role ? { 'dev.rancher.io/role': role } : {}) }, uid: `uid-${ name }` }),
    namespace:  named(`dev-${ name }`, { labels: { [WS]: name }, creationTimestamp: '2026-11-15T10:00:00Z' }),
    deployment: named(`dev-${ name }`, { namespace: `dev-${ name }`, labels: { [WS]: name } }),
    pod:        named(`dev-${ name }-abc`, { namespace: `dev-${ name }`, labels: { [WS]: name, app: `dev-${ name }` } }),
    terminal:   named('dev-terminal', { namespace: `dev-${ name }` }),
  };
}

/**
 * The fake apiserver with every kind dev-api watches, the informer pointed at it, and server.mjs's
 * own readers and event wiring built over them: what the loops read, what an event sets off, and
 * every call that reaches the apiserver (`api.log`).
 */
async function rig({
  local = ['a'], unmade = [], downstream = [], tools = [], defs = [], setups = new Map(),
} = {}) {
  const api = await fakeApiserver();
  const objects = [...[...local, ...unmade].map((n) => workspaceObjects(n)), ...downstream.map((n) => workspaceObjects(n, { cluster: 'c-m-1' }))];
  const kinds = {
    // A share's Installation: not a workspace, so on no list here.
    instances:   api.kind(INSTANCES, {}, [...objects.map((o) => o.instance), { ...named('share-a', { labels: { 'dev.rancher.io/cluster': 'c-m-1' } }), spec: { app: 'rancher-share' } }]),
    namespaces:  api.kind('/api/v1/namespaces', { label: WS }, local.map((n) => objects.find((o) => o.instance.metadata.name === n).namespace)),
    deployments: api.kind('/apis/apps/v1/deployments', { label: WS }, local.map((n) => objects.find((o) => o.instance.metadata.name === n).deployment)),
    pods:        api.kind('/api/v1/pods', { label: WS }, local.map((n) => objects.find((o) => o.instance.metadata.name === n).pod)),
    downstream:  api.kind('/api/v1/namespaces/dev-system/configmaps', { field: 'metadata.name=dev-workspaces-downstream' }, [named('dev-workspaces-downstream', { namespace: 'dev-system' })]),
    terminals:   api.kind('/api/v1/configmaps', { field: 'metadata.name=dev-terminal' }, local.map((n) => objects.find((o) => o.instance.metadata.name === n).terminal)),
    tools:       api.kind('/api/v1/namespaces', { label: TOOL }, tools.map(([ws, kind]) => named(`${ ws }-${ kind }`, { labels: { [TOOL]: kind, [TOOL_OF]: ws } }))),
    // Every namespace's since multi-user P2.9 (each moved person's definitions are in theirs); dev-system's here.
    defs:        api.kind('/api/v1/configmaps', { label: 'dev.rancher.io/kind=agent' }, defs.map((d) => ({ metadata: { name: `dev-agent-${ d.name }`, namespace: 'dev-system' }, data: { 'agent.json': JSON.stringify(d) } }))),
    // Since step 11 the Apps too, whose changes render their Installations again (tests/refactor-step11.test.mjs).
    apps:        api.kind('/apis/appsplus.io/v1alpha1/apps', {}, []),
    // The teardown's own LISTs, which stay (a minute apart): the Fleet layer and the bindings.
    bundles:     api.kind('/apis/fleet.cattle.io/v1alpha1/bundles', {}, []),
    bds:         api.kind('/apis/fleet.cattle.io/v1alpha1/bundledeployments', {}, []),
    bindings:    api.kind('/apis/rbac.authorization.k8s.io/v1/namespaces/dev-system/rolebindings', {}, []),
  };
  const said = {
    moved: [], kicks: 0, published: [], written: [], finished: [], tools: [], renders: 0,
  };
  const k8s = async(p, init = {}) => {
    const r = await fetch(`${ api.url }${ p }`, { method: init.method || 'GET', body: init.body });
    const text = await r.text();

    if (!r.ok) {
      throw Object.assign(new Error(`${ r.status } from ${ p }`), { status: r.status });
    }

    return text ? JSON.parse(text) : {};
  };
  const kube = informerFor({ fetch, root: api.url, backoffMs: [10, 80] });
  const deps = {
    kube,
    k8s,
    // Live dev Phase 3: the sweep keeps the live UIPlugin in line with the slot (tests/livedev-phase3.test.mjs).
    liveSlotPluginKeep: async() => undefined,
    LIVE_SLOT_KIND:     'extension-live',
    informerSoon,
    singleFlight,
    terminalsToRepair,
    terminalRepairOutcome,
    treeVolumesBaselineFixes,
    workspaceOwnDeployment,
    workspacePausedBy,
    workspaceOwnPods,
    INSTANCES,
    APPS:               '/apis/appsplus.io/v1alpha1/apps',
    // Step 11's render check, which these events ask for; run for real in tests/refactor-step11.test.mjs.
    rendersSoon:        () => {
      said.renders++;
    },
    BUNDLES:            '/apis/fleet.cattle.io/v1alpha1/bundles',
    BUNDLE_DEPLOYMENTS: '/apis/fleet.cattle.io/v1alpha1/bundledeployments',
    APPS_PLUS_PREFIX:   'apps-plus-',
    CLEANUP_FINALIZER:  'appsplus.io/cleanup',
    CREDS_BINDING_RE:   /^creds-dev-workspace-dev-(.+)$/,
    PREVIEW_APP:        'dashboard-preview',
    LABEL_WORKSPACE:    WS,
    LABEL_APP:          'dev.rancher.io/app',
    LABEL_CLUSTER:      'dev.rancher.io/cluster',
    LABEL_ROLE:         'dev.rancher.io/role',
    LABEL_TOOL:         TOOL,
    LABEL_TOOL_OF:      TOOL_OF,
    LEASE_ANNOTATION:   'dev.rancher.io/lease-expires',
    NAMESPACE:          'dev-system',
    REGISTRAR:          'dev-workspaces',
    DOWNSTREAM_STATE:   'dev-workspaces-downstream',
    WS_TERMINAL_MAP:    'dev-terminal',
    AGENT_NAMESPACE:    'dev-agents',
    AGENT_SEED_MAP:     'agent',
    // No file asked for, so a deleted map is what is repaired here; a map lacking a file is
    // tests/multiuser-p1-terminal-repair.test.mjs's.
    WS_TERMINAL_FILES:  [],
    DEFAULT_REPO:       'rancher/dashboard',
    AUTOMATION_RE:      /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/,
    auto:               { defs: { at: 0, list: [], version: -1 }, holder: true },
    // Nobody's definitions (dev-system's), as phase 1 had them: multi-user P2.9 reads the acting person's.
    people:             { scope: () => null },
    partsPerson:        () => null,
    withoutReviewAction: (d) => d,
    failure:            (status, message) => Object.assign(new Error(message), { status }),
    workspaceDirs:      () => [...local],
    treeRepo:           () => '',
    wsDeletingNames:    () => new Set(),
    wsSetup:            { records: setups },
    workspaceFromDirectory: (name) => ({ name, state: 'stopped' }),
    workspaceFromLocal: (ns, dep, pod) => ({ name: ns.metadata.labels[WS], state: dep ? (pod ? 'running' : 'starting') : 'creating' }),
    workspaceFromInstance: (inst) => ({ name: inst.metadata.labels[WS], state: 'starting', repo: 'rancher/dashboard' }),
    readDoc:            async() => null,
    writeDoc:           async(name, key, value) => said.written.push([name, value]),
    hubPublish:         (pick) => said.published.push(['/registrar', '/automations/defs', '/tools/a', '/conversations'].filter((p) => pick(p))),
    workspaceMoved:     (name) => said.moved.push(name),
    kickStatusTick:     () => said.kicks++,
    toolsMoved:         (ws) => said.tools.push(ws),
    // As the real one, it answers the files the agent seed lacked: none.
    wsFinishNamespace:  async(name) => {
      said.finished.push(name);

      return [];
    },
    console:            { log: () => {}, error: () => {} },
    // Step 17: the registrar's rows and the status tick's list say what each workspace is for.
    identityOf,
    identityRow,
    USER_TOOL_OWNER_LABEL:       'dev.rancher.io/owner',
    USER_TOOL_OWNER_UID_LABEL:   'dev.rancher.io/owner-uid',
    userToolIsPersonalNamespace: () => false,
  };
  const heads = [
    lineOf(server, 'const noInstallations = new Set();'),
    fnOf(server, 'async function installations(who) {'),
    fnOf(server, 'function kubeList(kind) {'),
    lineOf(server, 'let registrarDoc = null;'),
    fnOf(server, 'async function keepRegistrar(workspaces) {'),
    fnOf(server, 'async function reconcileRegistrar(instances) {'),
    fnOf(server, 'function registrarDownstream() {'),
    fnOf(server, 'async function downstreamState() {'),
    lineOf(server, 'const TERMINAL_REPAIR_GAP_MS'),
    lineOf(server, 'const terminalRepairs = new Map();'),
    callOf(server, 'const repairTerminals = singleFlight('),
    callOf(server, 'const fitPodSecurity = singleFlight('),
    fnOf(server, 'async function finishDeletes(instances, bundles) {'),
    fnOf(server, 'async function reconcileWorkspaces() {'),
    fnOf(server, 'async function reconcileTeardown() {'),
    fnOf(server, 'async function toolNamespacesNow() {'),
    fnOf(server, 'async function reapTools() {'),
    fnOf(server, 'async function workspacesForStatus() {'),
    fnOf(server, 'async function automationDefs(force = false) {'),
  ];
  // The event wiring, with its waits shortened: 0.5 s and 3 s in the source, 20 and 60 ms here.
  const wiring = server.slice(server.indexOf('const registrarSoon = informerSoon('), server.indexOf('\n}\n', server.indexOf('function watchKubernetes() {')) + 2);

  assert.ok(wiring.includes('.message || e)), 500);') && wiring.includes('}, 3_000);'), 'the waits are where they were');
  const code = `${ heads.join('\n') }\n${ wiring.replace('.message || e)), 500);', '.message || e)), 20);').replace('}, 3_000);', '}, 60);') }\nreturn { installations, kubeList, reconcileWorkspaces, reconcileTeardown, reapTools, workspacesForStatus, automationDefs, registrarDownstream, watchKubernetes, terminalRepairs, registrar: () => registrarDoc };`;
  const names = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  const built = new Function(...names, code)(...names.map((n) => deps[n]));

  built.watchKubernetes();
  await until(() => ['instances', 'wsNamespaces', 'wsDeployments', 'wsPods', 'downstream', 'terminals', 'toolNamespaces', 'agentDefs', 'apps'].every((k) => kube.current(k)) &&
    Object.values(kinds).slice(0, 9).every((k) => api.watching(k) === 1), 4_000, 'every kind listed and watched');

  return {
    ...built, api, kinds, kube, said, objects, deps, stop: async() => {
      kube.stop();
      await api.close();
    },
  };
}

/** The LISTs in `log` (GETs that are not watches and not of one object by name). */
const listsIn = (log) => log.filter((l) => l.method === 'GET' && !l.watch).map((l) => `${ l.path }${ l.query }`);

test('dev-api watches the eight kinds the loops read, each with its own selector, and since step 11 the Apps', async() => {
  const r = await rig();

  try {
    const watched = r.api.log.filter((l) => l.watch).map((l) => `${ l.path }${ l.query.replace(/[?&](watch|allowWatchBookmarks|resourceVersion|timeoutSeconds)=[^&]*/g, '') }`).sort();

    assert.deepEqual(watched, [
      '/api/v1/configmaps?fieldSelector=metadata.name%3Ddev-terminal',
      '/api/v1/namespaces/dev-system/configmaps?fieldSelector=metadata.name%3Ddev-workspaces-downstream',
      '/api/v1/configmaps?labelSelector=dev.rancher.io%2Fkind%3Dagent',
      '/api/v1/namespaces?labelSelector=dev.rancher.io%2Ftool',
      '/api/v1/namespaces?labelSelector=dev.rancher.io%2Fworkspace',
      '/api/v1/pods?labelSelector=dev.rancher.io%2Fworkspace',
      '/apis/apps/v1/deployments?labelSelector=dev.rancher.io%2Fworkspace',
      INSTANCES,
      '/apis/appsplus.io/v1alpha1/apps',
    ].sort());
    // And the selectors are the ones the LISTs they replace used.
    assert.match(server, /kube\.add\('instances', \{ path: INSTANCES, onChange: instanceChanged \}\);/);
  } finally {
    await r.stop();
  }
});

test('a workspace taken out of line before it was made says so on its row, and one only paused does not', async() => {
  const setups = new Map([['d', { takenOut: 'workspace' }], ['c', { inLine: 'x1', title: 'Search keeps its words' }], ['a', { takenOut: 'start', title: 'As it was asked' }]]);
  const r = await rig({
    local: ['a', 'b'], unmade: ['c'], downstream: ['d'], setups,
  });
  const rows = async() => {
    await r.reconcileWorkspaces();

    return Object.fromEntries(r.registrar().workspaces.map((ws) => [ws.name, [ws.state, ws.detail, ws.takenOut]]));
  };

  try {
    const said = await rows();

    // Not `stopped`: opening the page of a stopped one starts it.
    assert.deepEqual(said.d, ['starting', 'not made', true]);
    // One not made yet is called what its own page and the line call it; one that is made has its namespace's title.
    assert.deepEqual(['a', 'c'].map((name) => r.registrar().workspaces.find((ws) => ws.name === name).title), [undefined, 'Search keeps its words']);
    assert.deepEqual([said.a[2], said.b[2]], [undefined, undefined]);
    setups.set('d', {});
    assert.deepEqual((await rows()).d, ['starting', undefined, undefined], 'made after all');
  } finally {
    await r.stop();
  }
});

test('the loops read the copies: no LIST of a watched kind is made by any of them, only the teardown\'s Fleet and bindings LISTs', async() => {
  const r = await rig({
    local: ['a', 'b'], downstream: ['d'], tools: [['a', 'dev-server']], defs: [{ name: 'review-mine', triggers: [] }],
  });

  try {
    r.api.log.length = 0;
    await r.reconcileWorkspaces();
    await r.reconcileWorkspaces();
    await r.reapTools();
    await r.reconcileTeardown();
    const status = await r.workspacesForStatus();

    assert.equal(status.failed, false);
    assert.deepEqual(status.list.map((w) => w.name).sort(), ['a', 'b', 'd'], 'the preview is another\'s');
    assert.deepEqual((await r.automationDefs()).map((d) => d.name), ['review-mine']);
    assert.deepEqual((await r.automationDefs(true)).map((d) => d.name), ['review-mine'], 'a forced read is the copy too while it is current');
    assert.equal((await r.installations('workspaces')).items.length, 4);
    assert.deepEqual(r.registrarDownstream(), { workspaces: [{ name: 'd', cluster: 'c-m-1' }] }, 'the preview left out, as the script leaves it');
    assert.deepEqual(listsIn(r.api.log).sort(), [
      '/apis/fleet.cattle.io/v1alpha1/bundledeployments',
      '/apis/fleet.cattle.io/v1alpha1/bundles',
      '/apis/rbac.authorization.k8s.io/v1/namespaces/dev-system/rolebindings',
    ], 'the reconcile\'s Bundle LIST only for a delete in flight; the rest from the copies');
    assert.deepEqual(r.registrar().workspaces.map((w) => [w.name, w.state]), [['a', 'running'], ['b', 'running'], ['d', 'starting']]);

    // An Installation waiting on its Bundles is what the Bundle LIST is for.
    r.api.emit(r.kinds.instances, 'MODIFIED', { ...r.objects[1].instance, metadata: { ...r.objects[1].instance.metadata, deletionTimestamp: '2026-11-15T11:00:00Z', finalizers: ['appsplus.io/cleanup'] } });
    await until(() => r.kube.get('instances', 'b')?.metadata?.deletionTimestamp);
    r.api.log.length = 0;
    await r.reconcileWorkspaces();
    assert.ok(listsIn(r.api.log).includes('/apis/fleet.cattle.io/v1alpha1/bundles'), 'listed for the delete');
  } finally {
    await r.stop();
  }
});

test('a copy the informer cannot vouch for is LISTed instead, as a failed LIST was always doubt', async() => {
  const r = await rig();

  try {
    r.kube.stop();
    await r.api.close();
    const blind = informerFor({ fetch, root: 'http://127.0.0.1:9' });
    const { installations, kubeList } = new Function('kube', 'k8s', 'INSTANCES', 'console', `${ lineOf(server, 'const noInstallations = new Set();') }\n${ fnOf(server, 'async function installations(who) {') }\n${ fnOf(server, 'function kubeList(kind) {') }\nreturn { installations, kubeList };`)(blind, async(p) => ({ items: [{ listed: p }] }), INSTANCES, { log: () => {}, error: () => {} });

    assert.equal(kubeList('instances'), null);
    assert.deepEqual(await installations('x'), { items: [{ listed: INSTANCES }] });
    // Every periodic reader of a watched kind goes to the copy first, and LISTs only behind it.
    const registrar = fnOf(server, 'async function reconcileRegistrar(instances) {');

    for (const kind of ['wsDeployments', 'wsPods', 'wsNamespaces']) {
      assert.match(registrar, new RegExp(`kubeList\\('${ kind }'\\) \\|\\| k8s\\(`));
    }
    assert.match(fnOf(server, 'async function reconcileTeardown() {'), /kubeList\('wsNamespaces'\) \|\| await k8s\(/);
    assert.doesNotMatch(fnOf(server, 'async function reconcileTeardown() {'), /k8s\(INSTANCES\)/, 'one Installations read, not two');
    assert.match(fnOf(server, 'async function toolNamespacesNow() {'), /kubeList\('toolNamespaces'\) \|\| await k8s\(/);
    assert.match(callOf(server, 'const repairTerminals = singleFlight('), /kubeList\('terminals'\) \|\| await k8s\(/);
    assert.match(fnOf(server, 'async function automationDefs(force = false) {'), /const held = kube\.list\('agentDefs'\);/);
    assert.match(fnOf(server, 'async function downstreamState() {'), /kube\.list\('downstream'\)/);
    blind.stop();
  } finally {
    r.kube.stop();
  }
});

test('an Installation made, moved or removed moves its workspace\'s status now and rebuilds the registrar, which is written and published', async() => {
  const r = await rig({ local: ['a'] });

  try {
    await r.reconcileWorkspaces();
    await until(() => r.said.written.length >= 1);
    r.said.published.length = 0;
    r.said.written.length = 0;
    r.api.log.length = 0;
    const b = workspaceObjects('b');

    r.api.emit(r.kinds.instances, 'ADDED', b.instance);
    await until(() => r.said.moved.includes('b') && r.said.written.some(([, v]) => v.workspaces.some((w) => w.name === 'b')), 4_000, 'the new workspace in the registrar');
    assert.ok(r.said.kicks >= 1, 'the status tick kicked');
    assert.ok(r.said.published.some((p) => p.includes('/registrar')), '/registrar published');
    // Its namespace, Deployment and pod arriving move its row along, each a rebuild from the copies.
    r.api.emit(r.kinds.namespaces, 'ADDED', b.namespace);
    r.api.emit(r.kinds.deployments, 'ADDED', b.deployment);
    r.api.emit(r.kinds.pods, 'ADDED', b.pod);
    await until(() => r.registrar().workspaces.find((w) => w.name === 'b')?.state === 'running', 4_000, 'b running');
    // A status write by Apps Plus is no move: the workspace's status is not read again for it.
    const moved = r.said.moved.length;

    r.api.emit(r.kinds.instances, 'MODIFIED', { ...b.instance, status: { summary: 'ok' } });
    await until(() => r.kube.get('instances', 'b')?.status?.summary === 'ok');
    await sleep(60);
    assert.equal(r.said.moved.length, moved);
    // Another role is.
    r.api.emit(r.kinds.instances, 'MODIFIED', { ...b.instance, metadata: { ...b.instance.metadata, labels: { ...b.instance.metadata.labels, 'dev.rancher.io/role': 'review' } } });
    await until(() => r.said.moved.length === moved + 1);
    r.api.emit(r.kinds.instances, 'DELETED', b.instance);
    await until(() => r.said.moved.length === moved + 2);
    assert.deepEqual(listsIn(r.api.log), [], 'all of it from events, no LIST');
  } finally {
    await r.stop();
  }
});

test('a deleted dev-terminal is written back seconds later; one whose namespace is going is not; a repair that worked does not hold back the next', async() => {
  const r = await rig({ local: ['a', 'b'] });

  try {
    r.api.log.length = 0;
    r.api.emit(r.kinds.terminals, 'DELETED', r.objects[0].terminal);
    await until(() => r.said.finished.includes('a'), 4_000, 'a\'s terminal scripts written again');
    assert.deepEqual(r.said.finished, ['a']);
    assert.deepEqual(listsIn(r.api.log), [], 'from the copies');
    assert.ok(r.terminalRepairs.has('dev-a'));
    // The ConfigMap arriving clears the mark, so losing it again is repaired again at once.
    r.api.emit(r.kinds.terminals, 'ADDED', r.objects[0].terminal);
    await until(() => !r.terminalRepairs.has('dev-a'));
    r.api.emit(r.kinds.terminals, 'DELETED', r.objects[0].terminal);
    await until(() => r.said.finished.length === 2, 4_000, 'the second repair');
    // A namespace on its way out loses its ConfigMap too, and is left alone.
    r.api.emit(r.kinds.namespaces, 'MODIFIED', { ...r.objects[1].namespace, metadata: { ...r.objects[1].namespace.metadata, deletionTimestamp: '2026-11-15T11:00:00Z' } });
    r.api.emit(r.kinds.terminals, 'DELETED', r.objects[1].terminal);
    await sleep(200);
    assert.deepEqual(r.said.finished, ['a', 'a']);
  } finally {
    await r.stop();
  }
});

test('a tool namespace moving publishes its workspace\'s /tools; a definition saved publishes /automations/defs and is read from the copy', async() => {
  const r = await rig({ local: ['a'], defs: [{ name: 'one' }] });

  try {
    r.said.tools.length = 0;
    r.said.published.length = 0;
    r.api.emit(r.kinds.tools, 'ADDED', named('a-storybook', { labels: { [TOOL]: 'storybook', [TOOL_OF]: 'a' } }));
    await until(() => r.said.tools.includes('a'));
    assert.deepEqual((await r.automationDefs()).map((d) => d.name), ['one']);
    r.api.emit(r.kinds.defs, 'ADDED', { metadata: { name: 'dev-agent-two', namespace: 'dev-system' }, data: { 'agent.json': JSON.stringify({ name: 'two' }) } });
    await until(() => r.said.published.some((p) => p.includes('/automations/defs')));
    r.api.log.length = 0;
    assert.deepEqual((await r.automationDefs()).map((d) => d.name).sort(), ['one', 'two'], 'parsed again because the copy moved');
    assert.deepEqual(listsIn(r.api.log), []);
  } finally {
    await r.stop();
  }
});

test('podTool answers a tool that is not running from the copy, and asks the apiserver for the one it has just started', async() => {
  const calls = [];
  const build = (held) => new Function('kube', 'k8s', 'toolNs', 'TOOL_PORTS', 'TOOL_SCHEMES', 'TOOL_DRIVE_PORTS', 'LEASE_ANNOTATION', 'LEASE_MINUTES_ANNOTATION', 'podTrouble', 'capacity', `${ fnOf(server, 'async function podTool(workspace, kind, fresh = false, nsOverride = \'\') {') }\nreturn podTool;`)(
    { get: () => held },
    async(p) => {
      calls.push(p);
      throw Object.assign(new Error('404'), { status: 404 });
    },
    (ws, kind) => `${ ws }-${ kind }`, {}, {}, {}, 'lease', 'minutes', () => '', openCapacity,
  );

  assert.deepEqual(await build(null)('a', 'storybook'), { kind: 'storybook', workspace: 'a', running: false });
  assert.deepEqual(calls, [], 'the copy says there is none: nothing asked');
  assert.deepEqual(await build(undefined)('a', 'storybook'), { kind: 'storybook', workspace: 'a', running: false });
  assert.deepEqual(calls, ['/api/v1/namespaces/a-storybook'], 'no copy to vouch: asked');
  await build(null)('a', 'storybook', true);
  assert.equal(calls.length, 2, 'just started: asked, whatever the copy says');
  // One that runs: why it does not answer yet, `noRoom` when the scheduler found no node with enough left, and
  // `problem` when waiting will not help.
  const running = (pods, status = {}, spec = undefined) => new Function('kube', 'k8s', 'toolNs', 'personPodUnplaced', 'PERSON_POD_REASONS', 'hooksValidateToolTooLong', `
    const TOOL_PORTS = {}, TOOL_SCHEMES = {}, TOOL_DRIVE_PORTS = {}, LEASE_ANNOTATION = 'lease', LEASE_MINUTES_ANNOTATION = 'minutes';
    const USER_TOOL_PORT_ANNOTATION = 'port', USER_TOOL_SCHEME_ANNOTATION = 'scheme', USER_TOOL_LABEL = 'user-tool', TOOL_EXEC_CONTAINERS = {};
    const userToolIsKind = () => false, userToolIsPersonalNamespace = () => false;
    ${ /^const TOOL_PROBLEMS = .*$/m.exec(server)[0] }
    ${ fnOf(server, 'function replicaFailure(') }
    ${ fnOf(server, 'function podTrouble(') }
    ${ fnOf(server, 'async function podTool(workspace, kind, fresh = false, nsOverride = \'\') {') }
    return podTool('a', 'storybook');
  `)(
    { get: () => ({ metadata: {} }) }, async(p) => (p.endsWith('/pods') ? { items: [pods].flat().map((s) => ({ spec, status: s })) } : { status }), (ws, kind) => `${ ws }-${ kind }`, personPodUnplaced, PERSON_POD_REASONS, hooksValidateToolTooLong,
  ).then(({ detail, noRoom, problem }) => [detail, noRoom, problem]);
  const refused = (message) => ({ phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message }] });
  const cpu = refused('0/1 nodes are available: 1 Insufficient cpu.');

  assert.deepEqual(await running(cpu), ['waiting for room on the node', true, undefined]);
  assert.deepEqual(await running(refused('0/1 nodes are available: 1 Too many pods.')), ['waiting for room on the node', true, undefined]);
  assert.deepEqual(await running(cpu, { readyReplicas: 1 }), ['', undefined, undefined], 'an older pod still answers');
  assert.deepEqual(await running(refused('1 node(s) had untolerated taint')), ['cannot be placed: 1 node(s) had untolerated taint', undefined, 'This Rancher refused to run it.']);
  assert.deepEqual(await running({ phase: 'Running' }), ['starting up', undefined, undefined]);
  const waits = (reason, message) => ({ phase: 'Pending', containerStatuses: [{ state: { waiting: { reason, message } } }] });

  // An ordinary wait is not told in Kubernetes' words, to anybody.
  for (const status of [{ phase: 'Pending' }, waits('ContainerCreating'), waits('PodInitializing')]) {
    assert.deepEqual(await running(status), ['starting', undefined, undefined]);
  }
  assert.deepEqual(await running(waits('ImagePullBackOff', 'no such image')), ['ImagePullBackOff: no such image', undefined, 'Something it needs can\'t be downloaded.']);
  assert.deepEqual(await running(waits('CrashLoopBackOff')), ['CrashLoopBackOff: the container will not start', undefined, 'It keeps stopping as it starts.']);
  // Why, where that is known: what it said last, a line of it, and a value it can't be started with (V111).
  const stopped = (message) => ({ phase: 'Running', containerStatuses: [{ state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off' } }, lastState: { terminated: { exitCode: 1, message } } }] });

  assert.deepEqual(await running(stopped('Starting\nError: no port\n')), ['CrashLoopBackOff: back-off', undefined, 'It keeps stopping as it starts. Its last line: “Error: no port”']);
  assert.equal((await running(stopped('x'.repeat(900))))[2], `It keeps stopping as it starts. Its last line: “${ 'x'.repeat(199) }…”`);
  assert.deepEqual(await running(stopped('exec node: argument list too long'), {}, { containers: [{ args: ['a'], env: [{ name: 'OF', valueFrom: {} }, { name: 'SCRIPT', value: 'x'.repeat(195_348) }] }] }),
    ['CrashLoopBackOff: back-off', undefined, 'It can\'t start: “env.SCRIPT” is too long. Put its text under “files” and update it.']);
  assert.deepEqual(await running(waits('CreateContainerConfigError', 'secret "x" not found')), ['CreateContainerConfigError: secret "x" not found', undefined, 'Something it needs is missing.']);
  // The pod a full node turned out stays beside its replacement, and says nothing of it.
  assert.deepEqual(await running([{ phase: 'Failed' }, cpu]), ['waiting for room on the node', true, undefined]);
  assert.deepEqual(await running({ phase: 'Failed' }), ['no pod yet', undefined, undefined]);
  // No pod at all, because the cluster takes none.
  assert.deepEqual(await running([], { conditions: [{ type: 'ReplicaFailure', status: 'True', message: 'exceeded quota' }] }), ['exceeded quota', undefined, 'It can\'t start.']);
  assert.match(fnOf(server, 'async function renderTool('), /podTool\(workspace, kind, true\)/);
  assert.match(fnOf(server, 'async function renewTool('), /podTool\(workspace, kind, true\)/);
});

// ── The listing: the lease holder's alone, its document in memory ───────────────────────────────

test('the conversation listing is lease-gated, and the holder reads its document once and then holds it', async() => {
  assert.match(fnOf(server, 'async function listingWork() {'), /if \(!auto\.holder\) \{\n\s+return;\n\s+\}/);
  assert.match(fnOf(server, 'async function absorb(records, pod, podStartedMs, started, unheard = () => \'\') {'), /const doc = await conversationDoc\(!listingDocHeld\);\n\n\s+listingDocHeld = true;/);
  // Since step 12 the Lease's keeper calls holderLost for every way the lease is lost, and holderTook on taking it.
  assert.match(fnOf(server, 'function holderLost(why) {'), /listingDocHeld = false;/, 'every way the lease is lost forgets the held document');
  assert.match(fnOf(server, 'function holderTook() {'), /auto\.holder = true;\n[\s\S]*\n\s+listingTick\(\)\.catch\(/, 'taking the lease lists at once');

  // conversationDoc as it ships, over a ConfigMap that counts its reads.
  const run = (state) => {
    let reads = 0;
    const fn = new Function('readDoc', 'CONVERSATIONS_DOC', 'CONVERSATIONS_KEY', 'AGENTS_LISTING_FLOOR_MS', 'freshDoc', 'auto', 'state', 'Date', `let memo = state.memo;\nlet listingDocHeld = state.held;\n${ fnOf(server, 'async function conversationDoc(force = false) {') }\nreturn conversationDoc;`)(
      async() => {
        reads++;
        if (state.fails) {
          throw state.fails;
        }

        return { items: { read: true } };
      }, 'dev-conversations', 'conversations.json', 60_000, () => ({ items: {} }), state.auto, state, { now: () => state.now },
    );

    return { fn, reads: () => reads };
  };
  const old = { at: 0, doc: { items: { held: true } } };
  const holder = run({
    memo: old, held: true, auto: { holder: true }, now: 10 * 60_000,
  });

  assert.deepEqual(await holder.fn(), old.doc, 'the holder\'s own document, however old');
  assert.equal(holder.reads(), 0);
  const other = run({
    memo: old, held: false, auto: { holder: false }, now: 10 * 60_000,
  });

  assert.deepEqual(await other.fn(), { items: { read: true } }, 'another process reads what the holder wrote');
  assert.equal(other.reads(), 1);
  const lost = run({
    memo: old, held: true, auto: { holder: false }, now: 10 * 60_000,
  });

  await lost.fn();
  assert.equal(lost.reads(), 1, 'a process that lost the lease does not trust its memory');
  // A read that fails is no empty document: a new holder folded into one and wrote it over everybody's.
  const failing = run({
    memo: { at: 0, doc: null }, held: false, auto: { holder: true }, now: 10 * 60_000, fails: Object.assign(new Error('timed out'), { status: 504 }),
  });

  await assert.rejects(failing.fn(true), /timed out/, 'so nothing is folded or written until it is read');
  await assert.rejects(failing.fn(), /timed out/);
  const behind = run({
    memo: old, held: false, auto: { holder: false }, now: 10 * 60_000, fails: new Error('timed out'),
  });

  assert.deepEqual(await behind.fn(), old.doc, 'a reader keeps what it last read');
  const torn = run({
    memo: old, held: false, auto: { holder: true }, now: 10 * 60_000, fails: new SyntaxError('Unexpected end of JSON input'),
  });

  assert.deepEqual(await torn.fn(true), { items: {} }, 'one no read could parse starts again');
});

// ── /automations/defs, /registrar/downstream ─────────────────────────────────────────────────────

test('/automations/defs is a route and a topic, and `defs` is no automation\'s name; the page watches it instead of a 15 s list', () => {
  assert.match(server, /\['GET', \/\^\\\/automations\\\/defs\$\/, async\(\) => \(\{ defs: await automationDefs\(\) \}\), 'p'\],/);
  assert.match(server, /\[\/\^\\\/automations\\\/defs\$\/, 60_000\],/);
  assert.match(read('dev-api/openapi.mjs'), /'\/automations\/defs': \{\n\s+get: \{\n\s+operationId: 'automationDefinitions',/);
  assert.match(fnOf(server, 'function watchKubernetes() {'), /kube\.add\('agentDefs', \{[^\n]*onChange: \(\) => hubPublish\(\(p\) => p === '\/automations\/defs'\) \}\);/);
  assert.equal(automationWriteNameOk('defs'), false);
  assert.equal(automationWriteNameOk('review-mine'), true);
  const defs = read('agent-defs.ts');

  assert.match(defs, /export const DEFS_PATH = '\/automations\/defs';/);
  assert.match(defs, /const RESERVED = new Set\(\[[^\]]*'defs'\]\);/);
  const tab = read('components/automations/AutomationsTab.vue');

  assert.match(tab, /this\.stopDefs = watch\(DEFS_PATH, \(value\) => \{\n\s+const defs = defsOf\(value\);/);
  assert.doesNotMatch(tab, /everyWhileShown|setInterval/);
});

test('/registrar/downstream: 503 while the copy cannot be vouched for, so the script lists for itself', () => {
  const build = (items) => new Function('kube', 'failure', 'LABEL_WORKSPACE', 'LABEL_CLUSTER', `${ fnOf(server, 'function registrarDownstream() {') }\nreturn registrarDownstream;`)(
    { list: () => items }, (status, message) => Object.assign(new Error(message), { status }), WS, 'dev.rancher.io/cluster',
  );

  assert.throws(() => build(null)(), (e) => e.status === 503);
  assert.deepEqual(build([
    { metadata: { labels: { [WS]: 'b', 'dev.rancher.io/cluster': 'c-1' } } },
    { metadata: { labels: { [WS]: 'a', 'dev.rancher.io/cluster': 'local' } } },
    { metadata: { labels: { [WS]: 'storybook-b', 'dev.rancher.io/cluster': 'c-1' } } },
    { metadata: { labels: { 'dev.rancher.io/cluster': 'c-1' } } },
    { metadata: { labels: { [WS]: 'a2' } } },
  ])(), { workspaces: [{ name: 'b', cluster: 'c-1' }] });
  assert.match(read('dev-api/openapi.mjs'), /'\/registrar\/downstream': \{\n\s+get: \{\n\s+operationId: 'readDownstreamWorkspaces',/);
});

// ── The agent pod ──────────────────────────────────────────────────────────────────────────────

test('registrar-state.sh asks dev-api, lists only when it cannot say, skips its loop with nothing downstream, and writes only on change', () => {
  const script = read('seed/agent/registrar-state.sh');

  assert.match(script, /curl -fsS -m 10 "\$DEV_API\/registrar\/downstream"/);
  assert.match(script, /DEV_API=\$\{DEV_API_URL:-http:\/\/dev-api\.dev-system\.svc:8080\}/);
  // The LIST it made every 15 s is the fallback behind dev-api's answer.
  const ask = script.indexOf('/registrar/downstream');
  const list = script.indexOf('kubectl get appinstances.appsplus.io -A');

  assert.ok(ask > 0 && list > ask, 'asked first');
  assert.match(script.slice(ask, list), /\n\s+elif ! KUBECONFIG=\/seed\/pod-kubeconfig $/);
  assert.match(script, /if \[ ! -s "\$DIR\/downstream" \]; then\n\s+sleep 15\n\s+continue\n\s+fi/, 'nothing downstream: no node pass, no apply');
  assert.match(script, /if \[ "\$said" = "changed" \] \|\| \[ "\$said" = "failed" \] \|\| \[ \$\(\(stamp - written\)\) -ge "\$HEARTBEAT" \]; then/);
  assert.match(script, /process\.stdout\.write\(facts\(out\) === facts\(prev\) \? "same" : "changed"\);/);
  // One loop per pod, and a copy replaces itself when the seed moves.
  assert.match(script, /pgrep -f '\^\(\/bin\/\)\?sh \/seed\/registrar-state\\\.sh'/);
  assert.match(script, /exec \/bin\/sh "\$0"/);
  const pattern = /^(\/bin\/)?sh \/seed\/registrar-state\.sh/;

  assert.ok(pattern.test('/bin/sh /seed/registrar-state.sh') && pattern.test('sh /seed/registrar-state.sh') && !pattern.test('cat /seed/registrar-state.sh'));
  // boot.sh starts it as the pattern expects; state-api.sh takes a new copy up in a pod already running.
  assert.match(read('seed/agent/boot.sh'), /\n\s+\/bin\/sh \/seed\/registrar-state\.sh\n/);
  const supervisor = read('seed/agent/state-api.sh');

  assert.match(supervisor, /setsid \/bin\/sh "\$SEED\/registrar-state\.sh" >> \/workspace\/\.registrar\.log 2>&1 &\n\s+fi\n\) \|\| true/);
  assert.match(supervisor, /SEED=\$\{SEED:-\/seed\}/);
  // Both are in the seed as it ships.
  const seed = read('seed.generated.ts');

  assert.ok(seed.includes('/registrar/downstream') && seed.includes('registrar-state.pid'));
  // dev-api reads only the state of a workspace on another cluster, never lastSeen: writing on change loses nothing.
  assert.doesNotMatch(server, /lastSeen/);
});

// ── Step 9's leftovers ─────────────────────────────────────────────────────────────────────────

test('PUT /workspaces/stages and the stage store\'s watch are gone; stage.changed comes from the writer', () => {
  assert.doesNotMatch(server, /\\\/workspaces\\\/stages\$|'\/workspaces\/stages'|callerWrites\.stages|watchStageStore|stageFeed\.pending = /);
  // caller-writes.mjs kept C4a's prefs route alone after this; step 21 took that out too, so it has no route.
  assert.doesNotMatch(read('dev-api/caller-writes.mjs'), /callerWritesFor/);
  assert.doesNotMatch(read('dev-api/caller-writes.mjs'), /callerWriteStages|writeStages/);
  // The writer records the events; the tick's read once a minute is the backstop for another replica's write.
  assert.match(fnOf(server, 'async function writeDerivedStages('), /await stageWritten\(written\.merged\)\.catch\(/);
  assert.match(server, /stageFeed: \{\n\s+live: false, error: '', pending: undefined, since: ''\n\s+\},/);
  assert.equal(uiAggDevApiAllowed('PUT', '/workspaces/stages'), false, 'nor does the aggregator forward it');
  // listen() starts the informer and no stage watch.
  const listen = server.slice(server.indexOf('server.listen(PORT, () => {'));

  assert.match(listen, /\n {2}watchKubernetes\(\);\n/);
  assert.doesNotMatch(listen, /watchStageStore/);
});

// ── RBAC ───────────────────────────────────────────────────────────────────────────────────────

test('dev-api\'s ClusterRole may watch exactly what it watches', () => {
  const api = read('api-bootstrap.ts');
  const at = api.indexOf("await ensureApiRules('rbac.authorization.k8s.io.clusterroles', API_NAME, {");
  const role = api.slice(at, api.indexOf('\n  });\n', at));
  const rules = [...role.matchAll(/apiGroups: \[([^\]]*)\],(?: resourceNames: \[[^\]]*\],)? resources: \[([^\]]*)\], verbs: \[([^\]]*)\]/g)].map((m) => ({
    groups: m[1].replace(/'/g, '').split(', '), resources: m[2].replace(/'/g, '').split(', '), verbs: m[3].replace(/'/g, '').split(', '),
  }));
  const can = (group, resource, verb) => rules.some((r) => r.groups.includes(group) && r.resources.includes(resource) && r.verbs.includes(verb));

  assert.ok(rules.length >= 15, `${ rules.length } rules read`);
  for (const [group, resource] of [['appsplus.io', 'appinstances'], ['', 'namespaces'], ['', 'configmaps'], ['', 'pods'], ['apps', 'deployments']]) {
    assert.ok(can(group, resource, 'watch'), `watch ${ resource }`);
    assert.ok(can(group, resource, 'list'), `list ${ resource }`);
  }
  // Nothing it does not watch.
  const watching = rules.filter((r) => r.verbs.includes('watch')).flatMap((r) => r.resources);

  assert.deepEqual([...new Set(watching)].sort(), ['appinstances', 'apps', 'configmaps', 'deployments', 'namespaces', 'pods', 'pods/log'].sort());
  // Every kind watchKubernetes adds is one of those.
  const wiring = fnOf(server, 'function watchKubernetes() {');

  for (const p of [/path: +INSTANCES/, /path: +'\/api\/v1\/namespaces'/, /path: +'\/apis\/apps\/v1\/deployments'/, /path: +'\/api\/v1\/pods'/, /path: +'\/api\/v1\/configmaps'/, /configmaps`/, /path: APPS/]) {
    assert.match(wiring, p);
  }
  // Eight since step 10, the Apps since step 11, and the agent pod's seed since R1 (tests/multiuser-p1-terminal-repair.test.mjs).
  assert.equal((wiring.match(/kube\.add\(/g) || []).length, 10);
  assert.ok(can('appsplus.io', 'apps', 'watch'), 'watch apps (step 11)');
});

// ── Sizes ──────────────────────────────────────────────────────────────────────────────────────

test('the size budgets hold: dev-api as sent, grown by step 10\'s pieces; the aggregator untouched', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;

  // Step 10 did not change it; step 11 adds two alternatives to one allowlist entry (its own test says so),
  // and step 14 the review's keyed paths and its submit (STEP14_AGGREGATOR).
  assert.ok(agg < 96_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  const devSource = devApiSource();

  for (const name of ['function informerFor(', 'function informerSoon(', 'function watchKubernetes(', 'function registrarDownstream(']) {
    assert.ok(devSource.includes(name), name);
  }
});
