// Chats P1, N=2 on 0.3.10006: six tabs loading a new release at once raced on dev-api's source ConfigMap, and the
// losers logged Steve's 409 ("the object has been modified") as console.error. A conflict is the tabs taking turns:
// read again; already this release's, or a later one's, and nothing more is done; else one more write over what is
// there now. Never said as a failure. Run over api-bootstrap.ts's own ensureSourceConfigMap and a fake Steve that
// refuses a write on a stale resourceVersion, as the apiserver does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { fnFrom } from './livedev-installers.mjs';
import { read } from './chat-p1-page-rig.mjs';

const OURS = '0.3.2000';
const VL = 'dev.rancher.io/version';
const AT = '/k8s/clusters/local/v1/configmaps/dev-system/dev-api';
const api = read('api-bootstrap.ts');

let module;

async function installer() {
  if (!module) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-conflict-'));
    const file = path.join(dir, 'installer.mjs');

    fs.writeFileSync(file, [
      // Each test's own Steve, read when called: the module is imported once.
      'const T = () => globalThis.__sourceConflict;',
      'const CHANNEL = "stable";',
      `const OUR_VERSION = "${ OURS }";`,
      `const VERSION_LABEL = "${ VL }";`,
      'const devFetch = (url, init = {}) => T().fetch(url, init);',
      'const installPinned = async() => false;',
      'const pinnedHere = () => false;',
      'const noteInstall = (what, why) => T().notes.push([what, why]);',
      fnFrom(api, 'noteFailed'),
      'const console = { error: (...a) => T().errors.push(a.join(" ")) };',
      'export const sourcesHeld = new Set();',
      fnFrom(api, 'sourceKey'),
      fnFrom(api, 'laterThan'),
      `export ${ fnFrom(api, 'ensureSourceConfigMap') }`,
    ].join('\n'));
    module = await import(pathToFileURL(file).href);
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  }

  return module;
}

/** dev-api's source as an older release left it, and a Steve that answers 409 to a write on a stale resourceVersion. */
function steve({ racers = [] } = {}) {
  let rv = 7;
  let object = { metadata: { namespace: 'dev-system', name: 'dev-api', resourceVersion: String(rv), labels: { app: 'dev-api', [VL]: '0.3.1999' } }, data: { 'server.mjs': 'old', version: '0.3.1999' } };
  const T = { errors: [], puts: [], notes: [] };

  T.fetch = async(url, init) => {
    const method = String(init.method || 'GET').toUpperCase();
    const copy = JSON.parse(JSON.stringify(object));

    if (method === 'GET') {
      if (/exclude=data/.test(url)) {
        delete copy.data;
      }

      return copy;
    }
    assert.equal(method, 'PUT');
    const body = JSON.parse(init.body);

    T.puts.push(body.metadata.resourceVersion);
    // Another tab's write lands between this tab's read and its write.
    const racer = racers.shift();

    if (racer) {
      object = { ...racer(object), metadata: { ...racer(object).metadata, resourceVersion: String(++rv) } };
    }
    if (body.metadata.resourceVersion !== object.metadata.resourceVersion) {
      throw Object.assign(new Error('Operation cannot be fulfilled on configmaps "dev-api": the object has been modified; please apply your changes to the latest version and try again'), { status: 409 });
    }
    object = { ...body, metadata: { ...body.metadata, resourceVersion: String(++rv) } };

    return object;
  };
  T.now = () => object;
  globalThis.__sourceConflict = T;

  return T;
}

const DATA = { 'server.mjs': 'new', version: OURS };
const wroteBy = (version, data = { 'server.mjs': version === OURS ? 'new' : 'theirs', version }) => (o) => ({ ...o, metadata: { ...o.metadata, labels: { ...o.metadata.labels, [VL]: version } }, data });
const run = async(m) => m.ensureSourceConfigMap('/k8s/clusters/local', 'dev-system', 'dev-api', { app: 'dev-api' }, DATA);

test('another tab wrote this release first: the 409 is read again, nothing more is written, nothing is said', async() => {
  const m = await installer();
  const T = steve({ racers: [wroteBy(OURS)] });

  assert.equal(await run(m), false, 'that tab rolls the pods, not this one');
  assert.deepEqual(T.puts, ['7'], 'one write, refused; none after it');
  assert.deepEqual(T.errors, [], 'never said as a failure');
  assert.ok(m.sourcesHeld.has('/k8s/clusters/local dev-system/dev-api'), 'the source is this release\'s');
  assert.equal(T.now().metadata.labels[VL], OURS);
});

test('a later release wrote it first: left as it is, quietly', async() => {
  const m = await installer();
  const T = steve({ racers: [wroteBy('0.3.2001')] });

  m.sourcesHeld.clear();
  assert.equal(await run(m), false);
  assert.deepEqual(T.puts, ['7']);
  assert.deepEqual(T.errors, []);
  assert.equal(m.sourcesHeld.size, 0, 'not this release\'s source');
  assert.equal(T.now().metadata.labels[VL], '0.3.2001');
});

test('an older release, or a change of anyone else\'s, came first: one more write over what is there, and it is rolled', async() => {
  const m = await installer();
  const T = steve({ racers: [wroteBy('0.3.1999', { 'server.mjs': 'older again', version: '0.3.1999' })] });

  assert.equal(await run(m), true, 'this tab wrote it, so this tab rolls');
  assert.deepEqual(T.puts, ['7', '8'], 'again, on the resourceVersion read after the 409');
  assert.deepEqual(T.errors, []);
  assert.deepEqual(T.now().data, DATA);
  assert.equal(T.now().metadata.labels[VL], OURS);
});

test('refused twice: still quiet, and the source is not held as this release\'s', async() => {
  const m = await installer();
  const older = wroteBy('0.3.1999', { 'server.mjs': 'older again', version: '0.3.1999' });
  const T = steve({ racers: [older, older] });

  m.sourcesHeld.clear();
  assert.equal(await run(m), false);
  assert.deepEqual(T.puts, ['7', '8'], 'once more, no more');
  assert.deepEqual(T.errors, []);
  assert.equal(m.sourcesHeld.size, 0);
});

test('any other failure is still said, and nothing is rolled', async() => {
  const m = await installer();
  const T = steve();

  T.fetch = ((inner) => async(url, init) => {
    if (String(init.method || 'GET').toUpperCase() === 'PUT') {
      T.puts.push('7');
      throw Object.assign(new Error('HTTP 413'), { status: 413 });
    }

    return inner(url, init);
  })(T.fetch);
  m.sourcesHeld.clear();
  assert.equal(await run(m), false);
  assert.deepEqual(T.puts, ['7'], 'no second write for anything but a conflict');
  assert.equal(T.errors.length, 1);
  assert.match(T.errors[0], /dev-api's source for 0\.3\.2000 could not be written, so dev-api was left as it is: HTTP 413/);
  assert.equal(m.sourcesHeld.size, 0);
  assert.deepEqual(T.notes, [['configmaps/dev-api', 'HTTP 413']], 'and setup and the bell are told, not only the console');
});

test('a first install whose source could not be made says so; another tab making it first is not a failure', async() => {
  const m = await installer();

  for (const [status, why] of [[403, 'HTTP 403'], [409, null]]) {
    const T = steve();

    T.fetch = async(url, init) => {
      throw Object.assign(new Error(`HTTP ${ init.method ? status : 404 }`), { status: init.method ? status : 404 });
    };
    assert.equal(await run(m), false);
    assert.deepEqual(T.notes, [['configmaps/dev-api', why]]);
  }
  // A later pass that finds this release's source there takes the note away.
  const T = steve();

  T.fetch = async() => ({ metadata: { labels: { [VL]: OURS } } });
  await run(m);
  assert.deepEqual(T.notes, [['configmaps/dev-api', null]]);
});
