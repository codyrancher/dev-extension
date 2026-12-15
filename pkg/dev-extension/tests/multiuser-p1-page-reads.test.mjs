// Multi-user P1.3, the page's half: every read the page makes of dev-api has a road that tells dev-api who
// the person is (designs/multi-user/phase1-plan.md, "P1.3"). devFetch sends a GET on the local dev-api's
// service proxy through ui-aggregator-api's devapis/proxy (ui-aggregator-write.mjs, uiAggDevApiReadOr), and
// falls back to the service proxy only when the aggregator is not there for reads: a 404, a 405 or a 503
// nobody marked as dev-api's. The released aggregator answers a GET there 405, so this page has to keep
// working against it, which is checked here with the page's own devFetch. The URLs a browser loads by
// itself (pictures, videos, links, the event stream, a preview's tarball) are built by one helper, in the
// aggregator's form once a read found it there.
//
// What is checked:
//   - no page module builds a URL on dev-api's service proxy outside devFetch's two roads and that helper,
//     but for the one handed to its owner (pod-state.ts);
//   - uiAggDevApiReadOr falls back on 404, 405 and 503 only when the aggregator answered them, holds the
//     page on the old road after a 404 or 405, and never after a 503; dev-api's own 404 and the person's
//     403 are shown and never sent again by the other road;
//   - devFetch against the released aggregator (405 to every GET), against one of P1.3, and with the
//     `unproven` 401 that P1.4 answers a tab from before it;
//   - the byte helper, the group wait, the event stream's road and the preview migration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  uiAggDevApiReadOr, uiAggDevApiReadAbsent, uiAggReadRoad, uiAggDevApiLoadUrl, uiAggDevApiPlainUrl, uiAggDevApiUrl, UI_AGG_READ_ABSENT,
} from '../ui-aggregator-write.mjs';
import {
  UI_AGG_ANSWERED_BY, UI_AGG_ANSWERED_HEADER, UI_AGG_GROUP, UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL, UI_AGG_VERSION, uiAggUseGroup,
} from '../ui-aggregator-api/names.mjs';
import { migrateP1PreviewsTo, MIGRATE_P1_PREVIEWS } from '../dev-api/migrate-p1-previews.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
const devapis = (area, rest = '', group = UI_AGG_GROUP) => `/k8s/clusters/local/apis/${ group }/${ UI_AGG_VERSION }/namespaces/dev-system/devapis/${ area }/proxy${ rest }`;
const fresh = () => Object.assign(uiAggReadRoad, { state: 'unknown', why: '' });
const failure = (status, message, marked = false) => Object.assign(new Error(message), { status, ...(marked ? { [UI_AGG_ANSWERED_BY]: 'dev-api' } : {}) });

/** A function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

/** The page's own modules: what the browser runs, not dev-api, the processes, the seeds or the tests. */
function pageFiles() {
  const skip = /(^|\/)(node_modules|\.shell|tests|dist|dist-pkg|e2e|dev-api|ext-api|ui-aggregator-api|seed|agent-seed|scripts)(\/|$)|\.generated\.ts$/;

  return fs.readdirSync(PKG, { recursive: true })
    .map((f) => String(f))
    .filter((f) => !skip.test(f) && /\.(ts|mjs|js|vue)$/.test(f));
}

// ── The page builds no URL on dev-api's service proxy outside the roads ──────────────────────────

test('no page module builds a dev-api URL outside devFetch\'s two roads and the byte helper', () => {
  const outside = [];

  for (const file of pageFiles()) {
    read(file).split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line) || !/\$\{ (DEV_API|devApiOn\([^)]*\)) \}/.test(line)) {
        return;
      }
      if (/\bdevFetch\(|\bdevApiLoadUrl\(/.test(line)) {
        return;
      }
      outside.push(`${ file }:${ line.trim() }`);
    });
  }
  assert.deepEqual(outside.sort(), [
    'events.ts:const url = `${ DEV_API }/events/stream${ paths ? `?${ paths }` : \'\' }`;',
    'pod-state.ts:const PASS = `${ DEV_API }/agents-api`;',
    'prefs.ts:const DEV_API_PREFS = `${ DEV_API }/prefs/`;',
    'settings-source.ts:export const SETTINGS_PATH = `${ DEV_API }/settings`;',
    // Not a URL anything loads: the form a picture drawn before the switch has, turned back into Strata's path.
    'strata/api.ts:const kept = [devApiUrl(\'/strata/images/\'), `${ DEV_API }/strata/images/`].reduce((text, drawn) => text.split(drawn).join(IMAGE_PATH), html);',
  ]);
  // The event stream's URL is the byte helper's but for the one open after one through the aggregator failed.
  assert.match(fnOf(read('events.ts'), 'function endpoint('), /return streamAround \? url : devApiLoadUrl\(url\);/);
  // The preferences' base is only ever handed to devFetch.
  const prefs = read('prefs.ts').split('\n').filter((line) => /DEV_API_PREFS/.test(line) && !/^const DEV_API_PREFS =/.test(line));

  assert.ok(prefs.length && prefs.every((line) => /devFetch\(`\$\{ DEV_API_PREFS \}/.test(line)), prefs.join('\n'));
  // pod-state.ts reads agents-api as a Response, for two headers devFetch does not hand back: by devFetch's road for a
  // read, so through the aggregator from the page's first read (multiuser-p2-guard-reads.test.mjs).
  assert.match(read('pod-state.ts'), /await devApiResponse\(`\$\{ PASS \}\$\{ path \}`, \{/);
  assert.doesNotMatch(read('pod-state.ts'), /fetch\((devApiLoadUrl\()?`\$\{ PASS \}\$\{ path \}`/);
  // No page module opens an EventSource but events.ts, and that one on endpoint()'s URL.
  const sources = pageFiles().filter((file) => /new EventSource\(/.test(read(file)));

  assert.deepEqual(sources, ['events.ts']);
  assert.match(fnOf(read('events.ts'), 'function connectStream('), /const url = endpoint\(\);[\s\S]+stream = new EventSource\(url\);/);
});

test('the byte URLs: reviews.ts\' devApiUrl is the one helper for gh-asset, artifacts, Jira attachments and Strata images; media and the share tarball use it too', () => {
  const reviews = read('reviews.ts');
  const api = read('api.ts');

  assert.match(fnOf(read('http.ts'), 'export function devApiUrl('), /return devApiLoadUrl\(/);
  assert.match(fnOf(reviews, 'export function ghAssetUrl('), /return devApiUrl\(/);
  assert.match(fnOf(reviews, 'export function artifactUrl('), /return devApiUrl\(/);
  // Jira attachments and recommendations' evidence (workspace-rail.ts) and Strata's API and images (strata/api.ts) through it.
  assert.match(read('workspace-rail.ts'), /url: `\$\{ devApiUrl\(a\.url\) \}`/);
  assert.match(read('strata/api.ts'), /return devApiUrl\(`\/strata\$\{ path \}`\);/);
  assert.match(fnOf(api, 'export function devApiLoadUrl('), /return uiAggDevApiLoadUrl\(url\);/);
  assert.match(fnOf(api, 'function workspaceMediaBase('), /return devApiLoadUrl\(`\$\{ devApiOn\(currentCluster\) \}/);
  // A read waits for the page's group, and asks for it on a page whose install gate never will (a person's, not an administrator's).
  assert.match(fnOf(api, 'export async function devFetch('), /ready: {9}devApiReadsReady,/);
  assert.match(fnOf(api, 'function devApiReadsReady('), /whenInstallNamesKnown\(\)\.catch\(\(\) => false\);\n\n\s+return uiAggGroupReady\(\);/);
  assert.match(fnOf(read('previews.ts'), 'export function shareTarballUrl('), /devApiLoadUrl\(`\$\{ DEV_API \}\/share\//);
});

test('Strata\'s storedHtml turns back a picture drawn by either road, so a note saved after the switch keeps Strata\'s own path', async() => {
  const strata = read('strata/api.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p13-strata-'));
  const aggregated = (p) => devapis('strata', p.replace(/^\/strata/, ''));

  fs.writeFileSync(path.join(dir, 'stored.ts'), [
    `const DEV_API = '${ DEV_API }';`,
    'const IMAGE_PATH = \'/api/images/\';',
    'let STRATA_STORE = \'\';',
    'export const useStore = (s: string) => { STRATA_STORE = s; };',
    // devApiUrl once this page's reads found the aggregator.
    `const devApiUrl = (p: string) => '/k8s/clusters/local/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/dev-system/devapis/strata/proxy' + p.replace(/^\\/strata/, '');`,
    fnOf(strata, 'export function storedHtml('),
  ].join('\n'));
  const { storedHtml, useStore } = await import(pathToFileURL(path.join(dir, 'stored.ts')).href);

  fs.rmSync(dir, { recursive: true, force: true });
  const before = `<img src="${ DEV_API }/strata/images/a.png">`;
  const after = `<img src="${ aggregated('/strata/images/b.png') }">`;

  assert.equal(storedHtml(`<p>x</p>${ before }${ after }`), '<p>x</p><img src="/api/images/a.png"><img src="/api/images/b.png">');
  useStore('test');
  assert.equal(storedHtml(`<img src="${ DEV_API }/strata/images/c.png?store=test">`), '<img src="/api/images/c.png">');
  assert.equal(storedHtml('<img src="https://example.com/x.png">'), '<img src="https://example.com/x.png">');
});

// ── uiAggDevApiReadOr ───────────────────────────────────────────────────────────────────────────

/** One read through uiAggDevApiReadOr with roads that answer as given, and what each was asked and noted. */
async function readWith({ aggregator, fallback = async() => ({ via: 'service proxy' }), ready = async() => true, route = '/registrar' }) {
  const asked = [];
  const notes = [];
  let answer;
  let thrown;

  try {
    answer = await uiAggDevApiReadOr({
      route,
      ready,
      viaAggregator: async() => {
        asked.push('aggregator');

        return aggregator();
      },
      viaFallback: async() => {
        asked.push('service proxy');

        return fallback();
      },
      note: (n) => notes.push(n),
      now:  () => Date.parse('2026-12-08T10:00:00Z'),
    });
  } catch (e) {
    thrown = e;
  }

  return {
    answer, thrown, asked, notes,
  };
}

test('uiAggDevApiReadOr: through the aggregator, noted as such, and the road is found', async() => {
  fresh();
  const one = await readWith({ aggregator: async() => ({ rev: 4 }), route: '/workspaces/lte-a/media' });

  assert.deepEqual(one.answer, { rev: 4 });
  assert.deepEqual(one.asked, ['aggregator']);
  assert.deepEqual(one.notes, [{
    resource: 'GET /workspaces/{name}/media', path: 'ui-aggregator-api', status: 200, why: '', at: '2026-12-08T10:00:00.000Z',
  }]);
  assert.equal(uiAggReadRoad.state, 'aggregator');
});

test('uiAggDevApiReadOr: the released aggregator\'s 405, or no aggregator (404), sends this read and every later one by the service proxy, without asking again', async() => {
  for (const status of [405, 404]) {
    fresh();
    const first = await readWith({ aggregator: async() => Promise.reject(failure(status, status === 405 ? 'the method is not allowed' : 'the server could not find the requested resource')) });

    assert.deepEqual(first.answer, { via: 'service proxy' });
    assert.deepEqual(first.asked, ['aggregator', 'service proxy']);
    assert.equal(uiAggReadRoad.state, 'absent');
    assert.match(uiAggReadRoad.why, new RegExp(`^ui-aggregator-api answered ${ status }: `));
    assert.deepEqual(first.notes.map((n) => [n.path, n.status]), [['dev-api', 200]]);
    assert.match(first.notes[0].why, new RegExp(`answered ${ status }`));
    // For the rest of the page's life: the aggregator is not asked, and the note says why.
    const later = await readWith({ aggregator: async() => assert.fail('not asked once absent') });

    assert.deepEqual(later.asked, ['service proxy']);
    assert.equal(later.notes[0].path, 'dev-api');
    assert.match(later.notes[0].why, new RegExp(`answered ${ status }`));
  }
});

test('uiAggDevApiReadOr: a 503 nobody marked sends that read alone the other way; the next asks the aggregator again', async() => {
  fresh();
  const down = await readWith({ aggregator: async() => Promise.reject(failure(503, 'service unavailable')) });

  assert.deepEqual(down.answer, { via: 'service proxy' });
  assert.equal(uiAggReadRoad.state, 'unknown');
  const back = await readWith({ aggregator: async() => ({ ok: 1 }) });

  assert.deepEqual(back.asked, ['aggregator']);
  assert.equal(uiAggReadRoad.state, 'aggregator');
});

test('uiAggDevApiReadOr: dev-api\'s own 404, 405 or 503, the person\'s 403, a 401 and a network failure are thrown as they came, never sent again', async() => {
  for (const [why, error] of [
    ['dev-api\'s 404', failure(404, 'No such path.', true)],
    ['dev-api\'s 405', failure(405, 'Method not allowed.', true)],
    ['dev-api\'s 503', failure(503, 'external-services-api is not answering', true)],
    ['the person\'s 403', failure(403, 'devapis.x "registrar" is forbidden')],
    ['the unproven 401', failure(401, 'reload', true)],
    ['a network failure', new TypeError('Failed to fetch')],
  ]) {
    fresh();
    const it = await readWith({ aggregator: async() => Promise.reject(error) });

    assert.equal(it.thrown, error, why);
    assert.deepEqual(it.asked, ['aggregator'], why);
    assert.equal(it.notes[0].path, 'ui-aggregator-api', why);
    // Only dev-api's own answer says the road is there.
    assert.equal(uiAggReadRoad.state, error[UI_AGG_ANSWERED_BY] ? 'aggregator' : 'unknown', why);
  }
  assert.deepEqual(UI_AGG_READ_ABSENT, [404, 405, 503]);
  assert.equal(uiAggDevApiReadAbsent(failure(405, 'x')), true);
  assert.equal(uiAggDevApiReadAbsent(failure(405, 'x', true)), false);
  assert.equal(uiAggDevApiReadAbsent(failure(500, 'x')), false);
});

test('uiAggDevApiReadOr: found once, it is not lost: a later 404 nobody marked (the APIService made again) falls back for that read only', async() => {
  fresh();
  await readWith({ aggregator: async() => ({}) });
  const blip = await readWith({ aggregator: async() => Promise.reject(failure(404, 'the server could not find the requested resource')) });

  assert.deepEqual(blip.asked, ['aggregator', 'service proxy']);
  assert.equal(uiAggReadRoad.state, 'aggregator');
});

test('uiAggDevApiReadOr: before the page knows its group the read goes by the service proxy, and nothing is decided', async() => {
  fresh();
  const early = await readWith({ aggregator: async() => assert.fail('not asked before the group is known'), ready: async() => false });

  assert.deepEqual(early.asked, ['service proxy']);
  assert.equal(uiAggReadRoad.state, 'unknown');
  assert.match(early.notes[0].why, /which group ui-aggregator-api is served as is not known yet/);
  // The fallback failing is thrown, and noted with both reasons.
  const failed = await readWith({ aggregator: async() => Promise.reject(failure(405, 'no')), fallback: async() => Promise.reject(failure(502, 'bad gateway')) });

  assert.equal(failed.thrown.status, 502);
  assert.deepEqual(failed.notes.map((n) => [n.path, n.status]), [['dev-api', 502]]);
  assert.match(failed.notes[0].why, /answered 405: no; then dev-api: bad gateway$/);
});

// ── The byte helper and the forms ───────────────────────────────────────────────────────────────

test('uiAggDevApiLoadUrl: the aggregator\'s form only once a read found it there; anything else as it is', () => {
  const asset = `${ DEV_API }/my-work/gh-asset?url=https%3A%2F%2Fgithub.com%2Fx.png`;
  const other = '/k8s/clusters/c-m-abc/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/workspace/w/media';

  fresh();
  assert.equal(uiAggDevApiLoadUrl(asset), asset, 'not known yet: nothing can fall back for an <img>');
  uiAggReadRoad.state = 'absent';
  assert.equal(uiAggDevApiLoadUrl(asset), asset);
  uiAggReadRoad.state = 'aggregator';
  assert.equal(uiAggDevApiLoadUrl(asset), devapis('my-work', '/gh-asset?url=https%3A%2F%2Fgithub.com%2Fx.png'));
  assert.equal(uiAggDevApiLoadUrl(other), other, 'another cluster\'s dev-api has no aggregator in front of it here');
  assert.equal(uiAggDevApiLoadUrl('/v3/users?me=true'), '/v3/users?me=true');
  fresh();
});

test('uiAggDevApiPlainUrl takes either group\'s devapis form back to the service proxy\'s, and leaves anything else', () => {
  for (const group of [UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL]) {
    assert.equal(uiAggDevApiPlainUrl(devapis('events', '/stream?sub=%2Ftools', group)), `${ DEV_API }/events/stream?sub=%2Ftools`);
    assert.equal(uiAggDevApiPlainUrl(devapis('registrar', '', group)), `${ DEV_API }/registrar`);
  }
  const url = `${ DEV_API }/workspace/set%2Fold/media/file?path=a%2Fb.webm`;

  assert.equal(uiAggDevApiPlainUrl(uiAggDevApiUrl(url).url), url);
  for (const other of ['/k8s/clusters/local/apis/apps/v1/namespaces/dev-system/deployments/x', `/k8s/clusters/c-m-x/apis/${ UI_AGG_GROUP }/${ UI_AGG_VERSION }/namespaces/dev-system/devapis/events/proxy/stream`, DEV_API]) {
    assert.equal(uiAggDevApiPlainUrl(other), other);
  }
});

test('uiAggGroupReady: waits for install-names.ts\'s choice, gives up after its wait, and then answers at once', async() => {
  const group = await import(`${ pathToFileURL(path.join(PKG, 'ui-aggregator-group.mjs')).href }?ready-1`);
  const waiting = group.uiAggGroupReady(5_000);
  const started = Date.now();

  group.uiAggChooseGroup(UI_AGG_GROUP);
  assert.equal(await waiting, true);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(await group.uiAggGroupReady(), true);
  const other = await import(`${ pathToFileURL(path.join(PKG, 'ui-aggregator-group.mjs')).href }?ready-2`);

  assert.equal(await other.uiAggGroupReady(20), false);
  const again = Date.now();

  assert.equal(await other.uiAggGroupReady(5_000), false, 'no second wait');
  assert.ok(Date.now() - again < 1_000);
  other.uiAggChooseGroup(UI_AGG_GROUP);
  assert.equal(await other.uiAggGroupReady(), true);
});

// ── devFetch, run for real ──────────────────────────────────────────────────────────────────────

/** api.ts's devFetch over node's type stripping, with a fetch that answers as `answer` says. */
async function devFetchRig() {
  const api = read('api.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p13-devfetch-'));
  const decl = (name) => new RegExp(`^(?:export )?const ${ name } = [^\\n]+;$`, 'm').exec(api)[0];
  const real = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);

  fs.writeFileSync(path.join(dir, 'devfetch.ts'), [
    `import { uiAggDevApiUrl, uiAggDevApiWriteOr, uiAggDevApiReadOr, uiAggDevApiPlainUrl } from ${ real('ui-aggregator-write.mjs') };`,
    `import { UI_AGG_ANSWERED_BY, UI_AGG_ANSWERED_HEADER } from ${ real('ui-aggregator-api/names.mjs') };`,
    'type Json = any;',
    decl('COMING_BACK'), 'const RETRY_PAUSE_MS = [0];', decl('PROXIED_API'), decl('UNPROVEN_MESSAGE'),
    'const csrfHeader = () => ({ \'X-Api-Csrf\': \'csrf\' });',
    'const notePageWrite = (write) => globalThis.p13Rig.writes.push(write);',
    'const notePageRead = (r) => globalThis.p13Rig.reads.push(r);',
    'const noteRancherAnswer = () => {};',
    // An administrator's page (admin-hold.mjs): nothing is held.
    'const holdForAdmin = async() => undefined;',
    'const devApiReadsReady = async() => (globalThis.p13Rig.ready ? globalThis.p13Rig.ready() : true);',
    'const fetch = (url, init) => globalThis.p13Rig.fetch(url, init);',
    fnOf(api, 'export async function devFetch('),
  ].join('\n'));
  const it = {
    calls: [], reads: [], writes: [], answer: () => [200, {}],
  };

  globalThis.p13Rig = {
    reads:  it.reads,
    writes: it.writes,
    fetch:  async(url, init) => {
      it.calls.push({ url: String(url), method: init.method || 'GET' });
      const [status, body, headers = {}] = it.answer(String(url), init);

      return {
        ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async() => (typeof body === 'string' ? JSON.parse(body) : body),
      };
    },
  };
  const mod = await import(pathToFileURL(path.join(dir, 'devfetch.ts')).href);

  fs.rmSync(dir, { recursive: true, force: true });

  return { it, devFetch: mod.devFetch, UNPROVEN_MESSAGE: /'(.+)'/.exec(decl('UNPROVEN_MESSAGE'))[1].replace(/\\'/g, '\'') };
}

test('a cluster that serves the aggregator as `.internal`, at enforce: a read made before the page knew the group, or while it was choosing, ends on the aggregator and never marks the road absent (D, p1-verify-d4)', async() => {
  const was = UI_AGG_GROUP;
  // The first group's path is not registered on this cluster (404, the apiserver's), the neutral one serves, and
  // the service proxy refuses an unproven caller (enforce).
  const enforce = (url) => {
    if (url.includes(`/apis/${ UI_AGG_GROUP_NEUTRAL }/`)) {
      return [200, { through: 'internal' }];
    }
    if (url.includes('/devapis/')) {
      return [404, { kind: 'Status', code: 404 }];
    }

    return [401, { unproven: true, message: 'unproven' }];
  };

  try {
    // 1. The read is made while install-names.ts is still asking; it chooses `.internal` before ready() answers.
    uiAggUseGroup(UI_AGG_GROUP_FIRST);
    fresh();
    let rig = await devFetchRig();

    rig.it.answer = enforce;
    globalThis.p13Rig.ready = async() => {
      uiAggUseGroup(UI_AGG_GROUP_NEUTRAL);

      return true;
    };
    assert.deepEqual(await rig.devFetch(`${ DEV_API }/system/secret-owner`), { through: 'internal' });
    assert.deepEqual(rig.it.calls.map((c) => c.url), [devapis('system', '/secret-owner', UI_AGG_GROUP_NEUTRAL)], 'straight to the chosen group');
    assert.equal(uiAggReadRoad.state, 'aggregator');

    // 2. The group changes while the request is out: its 404 sends it again to the chosen group, once.
    uiAggUseGroup(UI_AGG_GROUP_FIRST);
    fresh();
    rig = await devFetchRig();
    rig.it.answer = (url, init) => {
      if (url.includes(`/apis/${ UI_AGG_GROUP_FIRST }/`)) {
        uiAggUseGroup(UI_AGG_GROUP_NEUTRAL);
      }

      return enforce(url, init);
    };
    assert.deepEqual(await rig.devFetch(`${ DEV_API }/live`), { through: 'internal' });
    assert.deepEqual(rig.it.calls.map((c) => c.url), [devapis('live', '', UI_AGG_GROUP_FIRST), devapis('live', '', UI_AGG_GROUP_NEUTRAL)]);
    assert.equal(uiAggReadRoad.state, 'aggregator', 'a 404 from the group the page moved off is not "no aggregator"');
    for (const route of ['/registrar', '/conversations', '/workspaces/setup']) {
      assert.deepEqual(await rig.devFetch(`${ DEV_API }${ route }`), { through: 'internal' }, route);
    }
    assert.equal(rig.it.calls.filter((c) => c.url.startsWith(DEV_API)).length, 0, 'nothing went by the service proxy');

    // 3. A write made in the page's first moments waits for the group too.
    uiAggUseGroup(UI_AGG_GROUP_FIRST);
    fresh();
    rig = await devFetchRig();
    rig.it.answer = enforce;
    globalThis.p13Rig.ready = async() => {
      uiAggUseGroup(UI_AGG_GROUP_NEUTRAL);

      return true;
    };
    await rig.devFetch(`${ DEV_API }/prefs/u-abc`, { method: 'PATCH', body: '{}' });
    assert.deepEqual(rig.it.calls.map((c) => c.url), [devapis('prefs', '/u-abc', UI_AGG_GROUP_NEUTRAL)]);
    assert.equal(rig.it.writes.at(-1).path, 'ui-aggregator-api');
  } finally {
    uiAggUseGroup(was);
    delete globalThis.p13Rig;
  }
});

/** The page's reads of dev-api as its modules make them: a sample of each area, with and without a query. */
const PAGE_DEV_API_READS = [
  '/registrar', '/workspaces/status', '/prefs/u-abc', '/conversations', '/live', '/tools', '/automations/defs', '/strata/notes?format=markdown',
  '/my-work/queue', '/my-work/pr/rancher/dashboard/19838/review', '/github/session', '/system/agent-tools', '/workspace/lte-a/media?groups=4',
];

test('devFetch against the RELEASED aggregator (405 to every GET): every read works, by the service proxy, and the aggregator is asked once', async() => {
  fresh();
  const { it, devFetch } = await devFetchRig();
  const released = (url) => (url.includes('/devapis/') ? [405, { kind: 'Status', status: 'Failure', message: 'the server does not allow this method on the requested resource', code: 405 }] : [200, { served: url }]);

  it.answer = released;
  for (const route of PAGE_DEV_API_READS) {
    assert.deepEqual(await devFetch(`${ DEV_API }${ route }`), { served: `${ DEV_API }${ route }` }, route);
  }
  assert.equal(it.calls.filter((c) => c.url.includes('/devapis/')).length, 1, 'asked once, on the first read');
  assert.equal(it.calls.length, PAGE_DEV_API_READS.length + 1);
  assert.ok(it.reads.every((r) => r.path === 'dev-api' && /answered 405/.test(r.why)));
  assert.equal(uiAggReadRoad.state, 'absent');
  // A byte URL stays on the service proxy for this page: the released aggregator would refuse it too.
  assert.equal(uiAggDevApiLoadUrl(`${ DEV_API }/my-work/pr/1/artifact?path=a.png`), `${ DEV_API }/my-work/pr/1/artifact?path=a.png`);
  // A write still goes through the aggregator first: the released one serves writes.
  it.answer = () => [200, { written: true }];
  await devFetch(`${ DEV_API }/workspaces/lte-a/running`, { method: 'POST', body: '{}' });
  assert.equal(it.writes.at(-1).path, 'ui-aggregator-api');
  delete globalThis.p13Rig;
});

test('devFetch against no aggregator at all (404), and one not available (503): the reads still work', async() => {
  for (const [status, sticky] of [[404, true], [503, false]]) {
    fresh();
    const { it, devFetch } = await devFetchRig();

    // kube-aggregator's own 503 is text; the apiserver's 404 a Status.
    it.answer = (url) => (url.includes('/devapis/') ? [status, status === 503 ? '{}' : { kind: 'Status', code: 404 }] : [200, { via: 'service proxy' }]);
    assert.deepEqual(await devFetch(`${ DEV_API }/registrar`), { via: 'service proxy' });
    assert.deepEqual(await devFetch(`${ DEV_API }/registrar`), { via: 'service proxy' });
    assert.equal(it.calls.filter((c) => c.url.includes('/devapis/')).length, sticky ? 1 : 2, String(status));
    assert.equal(uiAggReadRoad.state, sticky ? 'absent' : 'unknown');
    delete globalThis.p13Rig;
  }
});

test('devFetch against the P1.3 aggregator: reads go through it, either form; dev-api\'s own failure (the header) is shown and not sent again; the unproven 401 says reload', async() => {
  fresh();
  const { it, devFetch, UNPROVEN_MESSAGE } = await devFetchRig();

  it.answer = (url) => [200, { through: url }];
  for (const route of PAGE_DEV_API_READS) {
    const url = uiAggDevApiUrl(`${ DEV_API }${ route }`).url;

    assert.deepEqual(await devFetch(`${ DEV_API }${ route }`), { through: url }, route);
  }
  assert.ok(it.calls.every((c) => c.url.includes('/devapis/')));
  assert.ok(it.reads.every((r) => r.path === 'ui-aggregator-api' && r.status === 200));
  assert.equal(uiAggReadRoad.state, 'aggregator');
  // A URL the byte helper built, handed to devFetch: its road chosen there, the same one request.
  it.calls.length = 0;
  const loaded = uiAggDevApiLoadUrl(`${ DEV_API }/strata/notes?store=test`);

  assert.equal(loaded, devapis('strata', '/notes?store=test'));
  await devFetch(loaded);
  assert.deepEqual(it.calls.map((c) => c.url), [loaded]);
  // And it falls back like any other, a read and a write: to the service proxy's form, not to the same URL again.
  it.answer = (url) => (url.includes('/devapis/') ? [503, '{}'] : [200, { via: 'service proxy' }]);
  for (const method of ['GET', 'POST']) {
    it.calls.length = 0;
    assert.deepEqual(await devFetch(loaded, method === 'GET' ? {} : { method, body: '{}' }), { via: 'service proxy' }, method);
    assert.deepEqual(it.calls.map((c) => c.url), [loaded, `${ DEV_API }/strata/notes?store=test`], method);
  }
  // dev-api's 404 through the aggregator: marked in the header since P1.3, thrown with the mark, not resent.
  it.calls.length = 0;
  it.answer = () => [404, { error: 'No such path.' }, { [UI_AGG_ANSWERED_HEADER]: 'dev-api' }];
  await assert.rejects(devFetch(`${ DEV_API }/workspaces/gone/media`), (e) => e.status === 404 && e[UI_AGG_ANSWERED_BY] === 'dev-api' && e.message === 'No such path.');
  assert.equal(it.calls.length, 1);
  // P1.4's refusal of a caller it cannot prove: what to do about it, not dev-api's words.
  it.calls.length = 0;
  it.answer = () => [401, { error: 'the caller is not proven', unproven: true }, { [UI_AGG_ANSWERED_HEADER]: 'dev-api' }];
  await assert.rejects(devFetch(`${ DEV_API }/registrar`), (e) => e.status === 401 && e.message === UNPROVEN_MESSAGE);
  assert.equal(it.calls.length, 1);
  assert.equal(UNPROVEN_MESSAGE, 'This tab predates Workbench\'s update; reload the page.');
  // Any other 401 keeps its own words; another cluster's dev-api and Steve are not dev-api's reads here.
  it.answer = () => [401, { message: 'Bad credentials' }];
  await assert.rejects(devFetch(`${ DEV_API }/my-work/dependabot/reviews`), (e) => e.message === 'Bad credentials');
  it.calls.length = 0;
  it.answer = () => [200, {}];
  for (const url of ['/k8s/clusters/c-m-abc/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/registrar', '/k8s/clusters/local/v1/configmaps', '/v3/users?me=true']) {
    await devFetch(url);
  }
  assert.deepEqual(it.calls.map((c) => c.url), ['/k8s/clusters/c-m-abc/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/registrar', '/k8s/clusters/local/v1/configmaps', '/v3/users?me=true']);
  delete globalThis.p13Rig;
  fresh();
});

// ── The event stream ────────────────────────────────────────────────────────────────────────────

/** events.ts as it ships, over stubs for the page's API whose byte helper is the real one, loaded fresh for each `name`. */
async function hubModule(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p13-hub-'));
  const real = (file) => pathToFileURL(path.join(PKG, file)).href;

  fs.writeFileSync(path.join(dir, 'page-calls.mjs'), 'export function countPageCall() {}\nexport function notePageStream(note) { globalThis.p13Hub.notes.push(note); }\n');
  fs.writeFileSync(path.join(dir, 'admin-hold.mjs'), `${ read('admin-hold.mjs') }\n// An administrator's page: the shell has answered.\ntakeAdminAnswer(true);\n`);
  fs.writeFileSync(path.join(dir, 'setup-hold.mjs'), read('setup-hold.mjs'));
  fs.writeFileSync(path.join(dir, 'api.mjs'), [
    `import { uiAggDevApiLoadUrl } from '${ real('ui-aggregator-write.mjs') }';`,
    `export const DEV_API = '${ DEV_API }';`,
    'export const devApiLoadUrl = (url) => uiAggDevApiLoadUrl(url);',
    'export async function devFetch() { return {}; }',
    'export const readRegistrarDoc = async() => ({});',
    'export const readWorkspaceStatusDoc = async() => ({});',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'http.mjs'), 'export async function devApi() { return {}; }\n');
  fs.writeFileSync(path.join(dir, 'dev-log.mjs'), 'export function note() {}\n');
  fs.writeFileSync(path.join(dir, 'events.ts'), read('events.ts')
    .replace("from './page-calls';", "from './page-calls.mjs';")
    .replace("from './api';", "from './api.mjs';")
    .replace("from './http';", "from './http.mjs';")
    .replace("from './call-counter.mjs';", `from '${ real('call-counter.mjs') }';`)
    .replace("from './events-retry.mjs';", `from '${ real('events-retry.mjs') }';`)
    .replace("from './ui-aggregator-stream.mjs';", `from '${ real('ui-aggregator-stream.mjs') }';`)
    .replace("from './dev-api/news.mjs';", `from '${ real('dev-api/news.mjs') }';`));

  return import(`${ pathToFileURL(path.join(dir, 'events.ts')).href }?${ name }`);
}

async function until(check, what, ms = 5_000) {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) {
      assert.fail(`waited ${ ms } ms for ${ what }`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('the event stream: through devapis/events/proxy/stream once reads found the aggregator; one that fails before it opens sends the next open by the service proxy, for that open', async(t) => {
  const sockets = [];
  const streams = [];
  const saved = {
    window: globalThis.window, document: globalThis.document, WebSocket: globalThis.WebSocket, EventSource: globalThis.EventSource, fetch: globalThis.fetch, setTimeout: globalThis.setTimeout,
  };
  const realTimeout = globalThis.setTimeout;

  globalThis.p13Hub = { notes: [] };
  // The page knows its cluster's group (install-names.ts), so a socket opens at once; multiuser-p3-u1-dry-run waits.
  (await import(pathToFileURL(path.join(PKG, 'ui-aggregator-group.mjs')).href)).uiAggChooseGroup(UI_AGG_GROUP);
  globalThis.window = { location: { protocol: 'https:', host: 'rancher.example', origin: 'https://rancher.example' } };
  globalThis.document = { visibilityState: 'visible', addEventListener() {} };
  // A socket through the aggregator that is there (426) and never opens: the chain carries no socket, so the stream.
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }

    close() {
      this.onclose?.({ code: 1006 });
    }
  };
  globalThis.fetch = async() => new Response('', { status: 426 });
  globalThis.EventSource = class {
    constructor(url) {
      this.url = url;
      streams.push(this);
    }

    close() {}
  };
  globalThis.setTimeout = (fn, ms, ...rest) => realTimeout(fn, Math.min(ms, 5), ...rest);
  t.after(() => {
    Object.assign(globalThis, saved);
    delete globalThis.p13Hub;
    fresh();
  });
  const aggregator = devapis('events', '/stream?sub=%2Ftools');
  const serviceProxy = `${ DEV_API }/events/stream?sub=%2Ftools`;

  // Before any read found the aggregator (the released one, say): the service proxy, as before P1.3.
  fresh();
  let events = await hubModule('unknown');
  let unwatch = events.watch('/tools', () => {}, { read: async() => ({}) });

  sockets[0].close();
  await until(() => streams.length === 1, 'the event stream');
  assert.equal(streams[0].url, serviceProxy);
  unwatch();

  // Found: through the aggregator, opened and noted.
  streams.length = 0;
  sockets.length = 0;
  globalThis.p13Hub.notes.length = 0;
  uiAggReadRoad.state = 'aggregator';
  events = await hubModule('found');
  unwatch = events.watch('/tools', () => {}, { read: async() => ({}) });
  sockets[0].close();
  await until(() => streams.length === 1, 'the event stream');
  assert.equal(streams[0].url, aggregator);
  streams[0].onopen();
  assert.deepEqual(globalThis.p13Hub.notes.at(-1).path, 'ui-aggregator-api');
  // Dropped after it opened: the aggregator again.
  streams[0].onerror();
  await until(() => streams.length === 2, 'the reopen');
  assert.equal(streams[1].url, aggregator);
  // Failed before it opened: the next open by the service proxy, and the one after that back on the aggregator.
  streams[1].onerror();
  await until(() => streams.length === 3, 'the fallback');
  assert.equal(streams[2].url, serviceProxy);
  streams[2].onopen();
  assert.equal(globalThis.p13Hub.notes.at(-1).path, 'dev-api');
  streams[2].onerror();
  await until(() => streams.length === 4, 'the reopen');
  assert.equal(streams[3].url, aggregator);
  // Once more by the service proxy; it opens, and then the page wants another path: the new stream is on the aggregator.
  streams[3].onerror();
  await until(() => streams.length === 5, 'the fallback');
  streams[4].onopen();
  const unwatchLive = events.watch('/live', () => {}, { read: async() => ({}) });

  await until(() => streams.length === 6, 'the stream for the new paths');
  assert.equal(streams[5].url, devapis('events', '/stream?sub=%2Ftools&sub=%2Flive'));
  unwatchLive();
  unwatch();
});

// ── The preview migration ───────────────────────────────────────────────────────────────────────

const GV = `${ UI_AGG_GROUP_NEUTRAL }/${ UI_AGG_VERSION }`;
const OLD = `https://rancher.example${ DEV_API }/share/lte-pr-1/dashboard.tar.gz?base=%2Fpreview%2F`;
const NEW = `https://rancher.example/k8s/clusters/local/apis/${ GV }/namespaces/dev-system/devapis/share/proxy/lte-pr-1/dashboard.tar.gz?base=%2Fpreview%2F`;

/** AppInstances in memory, served as the apiserver would at `/apis/appsplus.io/v1alpha1/appinstances/<name>`, with merge patches. */
function cluster(items) {
  const byName = new Map(items.map((i) => [i.metadata.name, structuredClone(i)]));
  const patches = [];

  return {
    patches,
    deps: {
      groupVersion: GV,
      instances:    async() => ({ items: [...byName.values()].map((i) => structuredClone(i)) }),
      k8s:          async(at, init = {}) => {
        const name = decodeURIComponent(at.split('/').pop());
        const object = byName.get(name);

        if (!object) {
          throw Object.assign(new Error('not found'), { status: 404 });
        }
        if (init.method === 'PATCH') {
          const body = JSON.parse(init.body);

          patches.push([name, body]);
          if (body.metadata?.uid && body.metadata.uid !== object.metadata.uid) {
            throw Object.assign(new Error('Precondition failed: UID'), { status: 409 });
          }
          object.spec.values.sourceUrl = body.spec.values.sourceUrl;
        }

        return structuredClone(object);
      },
    },
    byName,
  };
}

const preview = (name, sourceUrl, uid = `uid-${ name }`, app = 'dashboard-preview') => ({ metadata: { name, uid }, spec: { app, values: { sourceUrl } } });

test('migrate-p1-previews: the URL moves to the aggregator\'s devapis/share/proxy and keeps the Rancher, the route and the query', () => {
  assert.equal(migrateP1PreviewsTo(OLD, GV), NEW);
  assert.equal(migrateP1PreviewsTo(NEW, GV), '', 'already moved');
  assert.equal(migrateP1PreviewsTo('none', GV), '');
  assert.equal(migrateP1PreviewsTo('https://r/k8s/clusters/c-m-x/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/share/w/d.tar.gz', GV), '');
  assert.equal(migrateP1PreviewsTo(OLD, ''), '', 'no group, no move');
  // What previews.ts builds now for the same preview, once the page found the aggregator, is what the migration writes.
  assert.equal(`https://rancher.example${ devapis('share', '/lte-pr-1/dashboard.tar.gz?base=%2Fpreview%2F', GV.split('/')[0]) }`, NEW);
  // The bundler's rules for a module inlined into server.mjs.
  const source = read('dev-api/migrate-p1-previews.mjs');

  assert.doesNotMatch(source, /import\.meta|^import /m);
  for (const [, name] of source.matchAll(/^(?:export )?(?:async )?(?:function|const|let) ([A-Za-z_]\w*)/gm)) {
    assert.match(name, /^(migrateP1Previews|MIGRATE_P1_PREVIEWS)/, name);
  }
});

test('migrate-p1-previews: plan lists each preview to move by name, uid and field, and writes nothing; apply, a second apply, restore', async() => {
  const { deps, patches, byName } = cluster([
    preview('lte-pr-1-dashboard', OLD),
    preview('lte-pr-2-dashboard', 'none'),
    preview('lte-pr-3-dashboard', NEW),
    preview('lte-pr-4', OLD, 'uid-4', 'dashboard'),
  ]);
  const plan = await MIGRATE_P1_PREVIEWS.plan(deps);

  assert.equal(MIGRATE_P1_PREVIEWS.name, 'preview-sources');
  assert.deepEqual(plan.items.map(({ will, ...item }) => item), [{
    id: 'preview:lte-pr-1-dashboard', kind: 'preview', name: 'lte-pr-1-dashboard', uid: 'uid-lte-pr-1-dashboard', path: 'spec.values.sourceUrl', from: OLD, to: NEW,
  }]);
  assert.deepEqual(plan.counts, { previews: 3, moved: 1, left: 0 });
  assert.equal(patches.length, 0, 'the plan writes nothing');
  const [item] = plan.items;

  assert.deepEqual(await MIGRATE_P1_PREVIEWS.apply(item, deps), { id: item.id, state: 'applied' });
  assert.equal(byName.get('lte-pr-1-dashboard').spec.values.sourceUrl, NEW);
  assert.deepEqual(patches[0], ['lte-pr-1-dashboard', { metadata: { uid: 'uid-lte-pr-1-dashboard' }, spec: { values: { sourceUrl: NEW } } }]);
  assert.deepEqual(await MIGRATE_P1_PREVIEWS.apply(item, deps), { id: item.id, state: 'already' });
  assert.equal(patches.length, 1, 'a second apply writes nothing');
  assert.deepEqual(await MIGRATE_P1_PREVIEWS.restore(item, deps), { id: item.id, state: 'restored' });
  assert.equal(byName.get('lte-pr-1-dashboard').spec.values.sourceUrl, OLD);
  assert.equal((await MIGRATE_P1_PREVIEWS.restore(item, deps)).state, 'nothing');
});

test('migrate-p1-previews: apply touches nothing that is not what the plan saw', async() => {
  const { deps, patches, byName } = cluster([preview('p', OLD)]);
  const [item] = (await MIGRATE_P1_PREVIEWS.plan(deps)).items;

  // Changed since the plan.
  byName.get('p').spec.values.sourceUrl = `${ OLD }&x=1`;
  assert.deepEqual(await MIGRATE_P1_PREVIEWS.apply(item, deps), { id: item.id, state: 'skipped', why: 'the field changed since the plan' });
  // Made again under the same name.
  byName.get('p').spec.values.sourceUrl = OLD;
  byName.get('p').metadata.uid = 'uid-new';
  assert.equal((await MIGRATE_P1_PREVIEWS.apply(item, deps)).state, 'skipped');
  // Gone.
  byName.delete('p');
  assert.equal((await MIGRATE_P1_PREVIEWS.apply(item, deps)).state, 'skipped');
  assert.equal(patches.length, 0);
  // A group dev-api was not told: listed as left, not planned.
  const unset = cluster([preview('q', OLD)]);
  const plan = await MIGRATE_P1_PREVIEWS.plan({ ...unset.deps, groupVersion: '' });

  assert.deepEqual([plan.items.length, plan.notes.left.map((l) => l.name)], [0, ['q']]);
});
