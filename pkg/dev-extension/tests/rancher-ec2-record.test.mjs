// The record of the Ranchers made directly on EC2, from the tool that writes it (/seed/rancher-ec2.mjs) to the list the
// page draws (ranchers.ts): its password Secret, when the record is written, and what an unread list means. No AWS and
// no cluster: kubectl is a script that keeps what it was given.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { savePassword, untilAddressed } from '../seed/agent/rancher-ec2.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ec2-record-'));

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A kubectl first on the PATH that keeps its arguments and stdin, and answers `create` as `create` says. */
function kubectl(t, create = '') {
  const bin = fs.mkdtempSync(path.join(dir, 'bin-'));
  const log = path.join(bin, 'log');

  fs.writeFileSync(path.join(bin, 'kubectl'), `#!/bin/sh
printf 'ARGS %s\\n' "$*" >> '${ log }'
cat >> '${ log }'
echo >> '${ log }'
case "$1:${ create }" in
  create:exists) echo 'Error from server (AlreadyExists): secrets "x" already exists' >&2; exit 1 ;;
  create:refused) echo 'Error from server (Forbidden): secrets is forbidden' >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const was = process.env.PATH;

  process.env.PATH = `${ bin }:${ was }`;
  t.after(() => {
    process.env.PATH = was;
  });

  return () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
}

const PASSWORD = 'not-a-real-one';

test('the password goes into its Secret on stdin, by create, and never by apply', (t) => {
  const said = kubectl(t);

  savePassword('demo', PASSWORD, 'dev-u-u-aaaaa');
  const [args, body, ...rest] = said();

  assert.equal(args, 'ARGS create -f -');
  assert.deepEqual(rest, []);
  const secret = JSON.parse(body);

  assert.deepEqual(secret.metadata, { name: 'dev-rancher-ec2-demo', namespace: 'dev-u-u-aaaaa' }, 'no annotation holds a second copy');
  assert.equal(Buffer.from(secret.data.password, 'base64').toString(), PASSWORD);
});

test('a Secret already there is replaced whole, which drops the copy an earlier apply left in its metadata', (t) => {
  const said = kubectl(t, 'exists');

  savePassword('demo', PASSWORD);
  const lines = said();

  assert.deepEqual(lines.filter((l) => l.startsWith('ARGS')), ['ARGS create -f -', 'ARGS replace -f -']);
  assert.equal(lines[1], lines[3], 'the same object, with no metadata but its name and namespace');
  assert.ok(!lines.some((l) => l.startsWith('ARGS') && l.includes(PASSWORD)), 'the password is in no argument list');
});

test('a refused write is an error, not a replace', (t) => {
  const said = kubectl(t, 'refused');

  assert.throws(() => savePassword('demo', PASSWORD), /Forbidden/);
  assert.equal(said().filter((l) => l.startsWith('ARGS')).length, 1);
});

test('nothing in the tool applies a Secret', () => {
  const src = read('seed/agent/rancher-ec2.mjs');
  const applies = [...src.matchAll(/execFileSync\('kubectl', \['apply'[^\n]*/g)].map((m) => m[0]);

  assert.equal(applies.length, 1);
  assert.match(applies[0], /input: labelled/, 'the one apply is the ConfigMap the sidebar reads');
});

test('a new instance is recorded once AWS gives it an address, and anyway after the last look', async() => {
  const answers = [
    [], // DescribeInstances does not list an instance the moment it is launched
    [{ name: 'demo', ip: '' }, { name: 'other', ip: '192.0.2.9' }],
    new Error('RequestLimitExceeded'),
    [{ name: 'demo', ip: '192.0.2.4' }],
  ];
  let waits = 0;
  const look = async() => {
    const next = answers.shift();

    if (next instanceof Error) {
      throw next;
    }

    return next;
  };

  assert.deepEqual(await untilAddressed(look, 'demo', { wait: async() => { waits += 1; } }), { name: 'demo', ip: '192.0.2.4' });
  assert.equal(waits, 3);
  assert.equal(await untilAddressed(async() => [], 'demo', { tries: 2, wait: async() => undefined }), null);
});

test('create waits for the address before it records, and configure records whatever became of it', () => {
  const src = read('seed/agent/rancher-ec2.mjs');
  const main = src.slice(src.indexOf('async function main('));

  assert.match(main, /if \(await create\(cred, name, opts\)\) \{\n\s+await untilAddressed\(\(\) => list\(cred\), name\);\n\s+\}\n\s+await recordAfter\(cred, opts\);/);
  assert.match(main, /try \{\n\s+await configure\(cred, name, opts\);\n\s+\} finally \{\n\s+await recordAfter\(cred, opts\);/);
});

// ── The page's list ───────────────────────────────────────────────────────────────────────────

const sliceOf = (src, start) => {
  const at = src.indexOf(start);

  assert.notEqual(at, -1, start);

  return src.slice(at, src.indexOf('\n}\n', at) + 3);
};

/** ranchers.ts's list and its star, with the reads and the preference as `globalThis.ec2list` answers them. */
async function rancherList() {
  const src = read('ranchers.ts');
  const file = path.join(dir, `list-${ Math.random() }.ts`);

  fs.writeFileSync(file, [
    'type Json = any; type Store = any; type RancherTarget = any;',
    'const RANCHER_HA_APP = "rancher-ha"; const RANCHER_SINGLE_APP = "rancher-single"; const APP_INSTANCE = "appsplus.io.appinstance"; const DEV_API = "/dev-api";',
    'const rig = () => (globalThis as any).ec2list;',
    'const devFetch = (url: string) => rig().devFetch(url); const currentOwner = async() => "local---u-aaaaa"; const readClusters = async() => ({ data: [] });',
    'const ownRancherUrl = async() => "https://here.example"; const defaultRancher = async() => rig().star; const setDefaultRancher = async(url: string) => { rig().star = url; };',
    'const instanceTargetKept = async(name: string) => rig().targets[name];',
    sliceOf(src, 'async function ec2Ranchers('),
    sliceOf(src, 'export async function listRanchers('),
    sliceOf(src, 'export async function talksToDefault('),
  ].join('\n'));

  return import(pathToFileURL(file).href);
}

const instance = (name) => ({ metadata: { name, labels: { 'dev.rancher.io/owner': 'local---u-aaaaa' } }, spec: { app: 'rancher-single' } });
const STAR = 'https://alpha.dev-extension.192.0.2.7.sslip.io';

test('an EC2 Rancher is up only once Rancher answered, and says it is not a cluster of this one', async() => {
  const { listRanchers } = await rancherList();
  const at = async(record) => {
    globalThis.ec2list = { star: '', targets: {}, devFetch: async() => ({ at: '2026-01-02T00:00:00Z', instances: [{ name: 'demo', ...record }] }) };

    return (await listRanchers({ dispatch: async() => [] }))[1];
  };
  const box = { ip: '192.0.2.4', url: 'https://192.0.2.4.sslip.io', since: '2026-01-01T00:00:00Z' };

  const up = await at({ ...box, state: 'running', up: true });

  assert.deepEqual([up.phase, up.step, up.detail, up.direct, up.since], ['ready', 3, '', true, '2026-01-01T00:00:00Z']);
  const starting = await at({ ...box, state: 'running', up: false });

  assert.deepEqual([starting.phase, starting.step, starting.detail], ['installing', 2, 'Rancher did not answer when last checked']);
  assert.equal((await at({ ...box, state: 'running' })).phase, 'ready', 'a record from before `up` was kept');
  assert.deepEqual([(await at({ state: 'pending', up: false, ip: '', url: '' })).phase, (await at({ state: 'stopped', up: false, ip: '', url: '' })).detail], ['created', 'EC2 instance stopped']);
});

test('the starred Rancher is forgotten only when a whole list says it is gone', async() => {
  const { talksToDefault } = await rancherList();
  const ask = async(rig, dispatch) => {
    globalThis.ec2list = { star: STAR, targets: {}, devFetch: async() => ({ data: [], instances: [] }), ...rig };

    return [await talksToDefault({ dispatch }), globalThis.ec2list.star];
  };

  assert.deepEqual(await ask({}, async() => { throw new Error('504'); }), [STAR, STAR], 'the Installations could not be read');
  assert.deepEqual(await ask({ devFetch: async() => { throw new Error('503'); } }, async() => []), [STAR, STAR], 'the EC2 list could not be read');
  assert.deepEqual(await ask({ targets: { alpha: { url: '', nodeIp: '192.0.2.7' } } }, async() => [instance('alpha')]), [STAR, STAR], 'still there, and not answering just now');
  assert.deepEqual(await ask({ targets: { alpha: { url: '', nodeIp: '192.0.2.70' } } }, async() => [instance('alpha')]), ['https://here.example', ''], 'made again on another node');
  assert.deepEqual(await ask({}, async() => []), ['https://here.example', ''], 'deleted');
});
