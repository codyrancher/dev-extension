// The ready stamp: its shape, and the pod's real service reading files a tree could have planted.
// The page no longer writes one - dev-api prepares workspaces now - and the last test says so.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { READY_TTL_MS, readyFields, readyStampCurrent } from '../agent-reads.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'b'.repeat(64);
const PORT = 21000 + (process.pid % 2000);
const WS = 'issue-123-thing';
const IDENTITY = 'c'.repeat(64);
const NOW_S = 1_800_000_000;
// What dev-api's seedVersion really serves. See the test that holds this to its source.
const SERVED = '4f1a2b3c+0123456789ab';

const stampOf = (over = {}) => ({
  workspace: WS,
  pod:       'dev-issue-123-thing-5f7-abcde',
  boot:      0,
  seed:      `${ SERVED }:123::issue-123-thing`,
  tools:     'gh-2.76.1,jq-1.7.1',
  rancher:   'https://rancher.example.com',
  identity:  IDENTITY,
  bundle:    '0.3.622',
  at:        NOW_S,
  expires:   0,
  ...over,
});

/* ── What the file may say ───────────────────────────────────────────────────────────────────── */

test('a stamp keeps the fields it should and nothing else', () => {
  const read = readyFields(JSON.stringify({ ...stampOf(), token: 'token-x:secret', extra: 1 }), WS);

  assert.deepEqual(read, stampOf());
});

test('a stamp with any field wrong is no stamp', () => {
  const bad = {
    workspace: 'other',
    pod:       'POD/../x',
    boot:      -1,
    seed:      "x'; touch /tmp/owned; '",
    tools:     'gh',
    rancher:   'javascript:alert(1)',
    identity:  'token-abc:secret',
    at:        0,
    expires:   1.5,
  };

  for (const [field, value] of Object.entries(bad)) {
    assert.equal(readyFields(JSON.stringify(stampOf({ [field]: value })), WS), null, field);
  }
  for (const field of Object.keys(stampOf())) {
    const missing = stampOf();

    delete missing[field];
    assert.equal(readyFields(JSON.stringify(missing), WS), null, `without ${ field }`);
  }
  for (const text of ['', 'nope', '[]', 'null', 'RANCHER_TOKEN=token-x:secret\n']) {
    assert.equal(readyFields(text, WS), null, text);
  }
});

test('every seed version dev-api can serve fits the shape, and seedVersion still says what this assumes', () => {
  const skills = fs.readFileSync(path.join(PKG, 'dev-api/ai-skills-store.mjs'), 'utf8');

  assert.match(skills, /return `\$\{ bakedVersion \}\+\$\{ sha\.slice\(0, 12\) \}\$\{ version \? `\+\$\{ version \}` : '' \}`;/);
  for (const served of [SERVED, `${ SERVED }+77`, 'a+0123456789ab']) {
    for (const [issue, pr] of [['123', ''], ['', '45'], ['', '']]) {
      const seed = `${ served }:${ issue }:${ pr }:${ WS }`;

      assert.equal(readyFields(JSON.stringify(stampOf({ seed })), WS)?.seed, seed);
    }
  }
});

test('no field takes a token as it is written', () => {
  const token = 'token-abcde:shhhhsecretvalue';
  const github = 'ghp_0123456789abcdefABCDEF';

  for (const field of ['seed', 'rancher', 'pod', 'tools', 'identity', 'bundle']) {
    for (const value of [token, github, `https://${ token }/`, `https://${ token }@rancher.example.com`, `${ token }:1::${ WS }`, `${ SERVED }+${ github }:1::${ WS }`]) {
      assert.equal(readyFields(JSON.stringify(stampOf({ [field]: value })), WS), null, `${ field }: ${ value }`);
    }
  }
  for (const rancher of ['https://rancher.example.com', 'https://rancher.example.com:8443', 'http://10.0.0.1:30443', 'https://[fd00::1]:8443']) {
    assert.equal(readyFields(JSON.stringify(stampOf({ rancher })), WS)?.rancher, rancher);
  }
});

test('what it matches: every input, the age, and a token running out', () => {
  const now = NOW_S * 1000;
  const wanted = stampOf();

  assert.equal(readyStampCurrent(stampOf(), wanted, now), true);
  for (const field of ['workspace', 'pod', 'seed', 'tools', 'rancher', 'identity', 'bundle']) {
    assert.equal(readyStampCurrent(stampOf(), { ...wanted, [field]: 'different' }, now), false, field);
  }
  assert.equal(readyStampCurrent(stampOf(), { ...wanted, boot: 1 }, now), false, 'a restarted container');
  assert.equal(readyStampCurrent(stampOf(), wanted, now + READY_TTL_MS - 1), true);
  assert.equal(readyStampCurrent(stampOf(), wanted, now + READY_TTL_MS), false, 'as old as the TTL');
  assert.equal(readyStampCurrent(stampOf(), wanted, now - 120_000), false, 'from the future');
  assert.equal(readyStampCurrent(stampOf({ expires: NOW_S + 3600 }), wanted, now), false, 'expires inside the TTL');
  assert.equal(readyStampCurrent(stampOf({ expires: NOW_S + 3601 }), wanted, now), true);
  assert.equal(readyStampCurrent(null, wanted, now), false);
  assert.equal(readyStampCurrent(stampOf(), null, now), false);
  assert.equal(readyStampCurrent(stampOf(), wanted, NaN), false);
});

/* ── The service, reading what a tree could have planted ─────────────────────────────────────── */

let dir;
let trees;
let child;

const treeOf = (name) => path.join(trees, name);
const mountTable = () => path.join(dir, 'mountinfo');
// proc(5)'s format: the mount point is the fifth field.
const MOUNT_LINE = (at, type = 'ext4') => `36 35 98:0 / ${ at } rw,noatime master:1 - ${ type } /dev/root rw\n`;

/** What provisioning leaves that a stamp vouches for, so a test's stamp is refused for its own reason. */
function furnish(name) {
  const root = treeOf(name);

  for (const file of ['.env', '.git-credentials', 'bin/dev-shell', '.kube/config']) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), '#\n');
  }
  fs.chmodSync(path.join(root, 'bin/dev-shell'), 0o755);
}

function plant(name, text) {
  furnish(name);
  fs.writeFileSync(path.join(treeOf(name), '.dev-ready'), text);
}

// The real one: the tests of the browser's half replace the global with GitHub's stand-in.
const realFetch = globalThis.fetch;

async function ask(url) {
  const resp = await realFetch(`http://127.0.0.1:${ PORT }${ url }`, { headers: { 'x-state-token': TOKEN } });

  return { status: resp.status, header: resp.headers.get('x-state-api'), answer: await resp.json() };
}

const ready = async(name) => (await ask(`/ready?workspace=${ encodeURIComponent(name) }`)).answer;
const good = (name) => JSON.stringify(stampOf({ workspace: name }));

before(async() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-stamp-'));
  fs.chmodSync(dir, 0o755);
  trees = path.join(dir, 'workspaces');
  fs.mkdirSync(trees);

  const seed = path.join(dir, 'seed');

  fs.mkdirSync(seed);
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  fs.copyFileSync(path.join(PKG, 'agent-reads.mjs'), path.join(seed, 'agent-reads.mjs'));
  fs.writeFileSync(path.join(dir, 'token'), TOKEN);
  fs.writeFileSync(mountTable(), MOUNT_LINE('/'));
  child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      STATE_API_PORT:       String(PORT),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(dir, 'token'),
      STATE_API_WORKSPACES: trees,
      STATE_API_MOUNT_TABLE: mountTable(),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try {
      await ask('/healthz');
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
});

after(() => {
  child?.kill('SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('/ready answers with the validated fields, the pod\'s clock and the unchanged version', async() => {
  plant('fine', `${ JSON.stringify({ ...stampOf({ workspace: 'fine' }), token: 'token-x:secret' }) }\n`);

  const before = Date.now();
  const { status, header, answer } = await ask('/ready?workspace=fine');
  const fields = JSON.parse(answer.text);

  assert.equal(status, 200);
  assert.equal(header, '3');
  assert.equal(answer.ok, true);
  assert.equal(answer.age, 0);
  assert.equal(fields.now >= before, true);
  assert.equal(fields.autoShared, false);
  delete fields.now;
  delete fields.autoShared;
  assert.deepEqual(fields, stampOf({ workspace: 'fine' }));
  assert.doesNotMatch(answer.text, /secret/);
});

test('/ready wants the token like every other route', async() => {
  const resp = await realFetch(`http://127.0.0.1:${ PORT }/ready?workspace=fine`);

  assert.equal(resp.status, 401);
});

test('/ready refuses a name that is not one before touching the disk', async() => {
  for (const name of ['', '..', '../fine', 'a/b', 'a b', '.hidden', 'x'.repeat(121)]) {
    const answer = await ready(name);

    assert.equal(answer.ok, false, name);
    assert.equal(answer.text, '', name);
  }
});

test('/ready has nothing to say about what is not there, or is another workspace\'s', async() => {
  assert.deepEqual([(await ready('no-such-tree')).ok, (await ready('no-such-tree')).text], [true, '']);
  furnish('empty');
  assert.equal((await ready('empty')).text, '');
  plant('copied', good('someone-else'));
  assert.equal((await ready('copied')).text, '');
  plant('not-a-stamp', 'RANCHER_TOKEN=token-x:secret\nGH_TOKEN=ghp_secret\n');

  const answer = await ready('not-a-stamp');

  assert.equal(answer.text, '');
  assert.doesNotMatch(JSON.stringify(answer), /secret/);
});

test('/ready follows no link, opens no FIFO, reads no giant and takes no second name', async() => {
  const secret = path.join(dir, 'outside-stamp');

  fs.writeFileSync(secret, good('linked'));
  furnish('linked');
  fs.symlinkSync(secret, path.join(treeOf('linked'), '.dev-ready'));
  assert.equal((await ready('linked')).text, '', 'the file is a symlink');

  fs.mkdirSync(path.join(dir, 'elsewhere'));
  fs.writeFileSync(path.join(dir, 'elsewhere', '.dev-ready'), good('tree-link'));
  fs.symlinkSync(path.join(dir, 'elsewhere'), treeOf('tree-link'));
  assert.equal((await ready('tree-link')).text, '', 'the tree is a symlink');

  furnish('hardlinked');
  fs.writeFileSync(path.join(dir, 'other-file'), good('hardlinked'));
  fs.linkSync(path.join(dir, 'other-file'), path.join(treeOf('hardlinked'), '.dev-ready'));
  assert.equal((await ready('hardlinked')).text, '', 'the file has a second name');

  furnish('fifo');
  execFileSync('mkfifo', [path.join(treeOf('fifo'), '.dev-ready')]);
  assert.equal((await ready('fifo')).text, '', 'a FIFO');

  furnish('directory');
  fs.mkdirSync(path.join(treeOf('directory'), '.dev-ready'));
  assert.equal((await ready('directory')).text, '', 'a directory');

  plant('huge', JSON.stringify({ ...stampOf({ workspace: 'huge' }), padding: 'x'.repeat(4096) }));
  assert.equal((await ready('huge')).text, '', 'over the cap, even with good fields');

  const healthy = await ask('/healthz');

  assert.equal(healthy.status, 200, 'and the service is still up');
});

test('/ready does not touch a tree that is a mount, however good the stamp in it', async() => {
  plant('mounted', good('mounted'));
  plant('mounted-too', good('mounted-too'));
  plant('inside', good('inside'));
  assert.notEqual((await ready('mounted')).text, '', 'believed while it is a plain directory');

  fs.appendFileSync(mountTable(), MOUNT_LINE(treeOf('mounted'), 'fuse.sshfs') + MOUNT_LINE(path.join(treeOf('inside'), 'dashboard'), 'fuse.sshfs'));
  assert.equal((await ready('mounted')).text, '', 'the tree itself');
  assert.equal((await ready('inside')).text, '', 'something under it');
  assert.notEqual((await ready('mounted-too')).text, '', 'a name that only starts the same is another tree');

  const table = fs.readFileSync(mountTable());

  fs.rmSync(mountTable());
  assert.equal((await ready('mounted-too')).text, '', 'a table that cannot be read is not a local tree');
  fs.writeFileSync(mountTable(), table);
});

test('/ready has no stamp for a tree that has lost what the stamp vouches for', async() => {
  const elsewhere = path.join(dir, 'elsewhere-needs');

  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'dev-shell'), '#!/bin/sh\n');
  fs.chmodSync(path.join(elsewhere, 'dev-shell'), 0o755);

  for (const need of ['.env', 'bin/dev-shell', '.git-credentials', '.kube/config']) {
    const name = `lost${ need.replace(/\W/g, '-') }`;
    const file = path.join(treeOf(name), need);

    plant(name, good(name));
    assert.notEqual((await ready(name)).text, '', `${ need }: believed with everything there`);
    fs.rmSync(file);
    assert.equal((await ready(name)).text, '', `${ need }: gone`);
    fs.symlinkSync(path.join(elsewhere, 'dev-shell'), file);
    assert.equal((await ready(name)).text, '', `${ need }: a link`);
    fs.rmSync(file);
    fs.mkdirSync(file);
    assert.equal((await ready(name)).text, '', `${ need }: a directory`);
  }

  plant('shell-link', good('shell-link'));
  fs.rmSync(path.join(treeOf('shell-link'), 'bin'), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(treeOf('shell-link'), 'bin'));
  assert.equal((await ready('shell-link')).text, '', 'a link on the way to it');

  plant('shell-plain', good('shell-plain'));
  fs.chmodSync(path.join(treeOf('shell-plain'), 'bin/dev-shell'), 0o644);
  assert.equal((await ready('shell-plain')).text, '', 'a dev-shell that cannot run');
});

test('/ready says whether the default share has been made, through no link', async() => {
  const shared = async(name) => JSON.parse((await ready(name)).text).autoShared;

  plant('share-yes', good('share-yes'));
  assert.equal(await shared('share-yes'), false);
  fs.mkdirSync(path.join(treeOf('share-yes'), '.share'));
  fs.writeFileSync(path.join(treeOf('share-yes'), '.share/auto'), '');
  assert.equal(await shared('share-yes'), true);

  plant('share-link', good('share-link'));
  fs.symlinkSync(path.join(treeOf('share-yes'), '.share'), path.join(treeOf('share-link'), '.share'));
  assert.equal(await shared('share-link'), false);
});

test('/ready is plain file reads: the route and its reader start no process', () => {
  const service = fs.readFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), 'utf8');
  const reader = service.slice(service.indexOf('async function treeIsMounted'), service.indexOf('const ROUTES = ['));
  const route = service.slice(service.indexOf("['/ready', async"), service.indexOf("['/origins'"));

  assert.match(reader, /O_NOFOLLOW/);
  for (const text of [reader, route]) {
    assert.doesNotMatch(text, /runScript|runOnce|settled|cached\(|spawn|asPane|execFile/);
  }
  assert.match(service, /^const VERSION = 3;$/m);
  assert.match(fs.readFileSync(path.join(PKG, 'pod-state.ts'), 'utf8'), /^const WANT_VERSION = 3;$/m);
});

/* ── Who prepares a workspace now ───────────────────────────────────────────────────────────── */

// The page used to provision a workspace itself and write this stamp to skip doing it again on the
// next load. dev-api prepares workspaces now (workspace-service.ts asks; server.mjs's wsPrepare does
// it, and remembers what it last prepared for). The route above stays for the default-share marker.
test('the wiring: a page opening a workspace asks dev-api to prepare it', () => {
  const rail = fs.readFileSync(path.join(PKG, 'components/WorkspaceRail.vue'), 'utf8');
  const reviews = fs.readFileSync(path.join(PKG, 'reviews.ts'), 'utf8');
  const tunnel = rail.slice(rail.indexOf('async ensureTunnel()'), rail.indexOf('noteError(e)'));
  const prepare = reviews.slice(reviews.indexOf('export async function prepareWorkspace'));

  assert.match(tunnel, /prepareWorkspaceNow\(this\.workspace\.name\)/);
  assert.match(prepare.slice(0, 120), /prepareWorkspaceNow\(workspace\)/);
  for (const file of ['components/WorkspaceRail.vue', 'components/WorkspaceReview.vue', 'skills.ts', 'reviews.ts', 'workspace-tools.ts']) {
    assert.doesNotMatch(fs.readFileSync(path.join(PKG, file), 'utf8'), /ensureWorkspaceReady\(|ensureWorkspaceOnOpen\(/, file);
  }
});
