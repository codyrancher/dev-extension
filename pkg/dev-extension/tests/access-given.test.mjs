// Someone who waits on "You don't have access to Workbench yet" is let in when access is given, and their page never asks
// more than its once in 30 seconds. It read back the refusal its load was told, put the gate up again, and the new gate
// asked at once: about 80 requests a second until a reload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  PKG, Vue, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const cut = (source, head, end) => source.slice(source.indexOf(head), source.indexOf(end, source.indexOf(head)) + end.length);
const settle = () => flush(20);

/** The shell's gate over the real AccessGate, readMe and probe. `me` and `allowed` are what dev-api answers now. */
async function waiting(t, answers) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const api = `${ read('api.ts') }\n${ read('api-bootstrap.ts') }`;
  const install = Vue.reactive({ noAccess: false, accessRemoved: false, admin: false, finish: '' });
  const T = { install, asked: [], answers };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'access-given-')), 'probe.ts');

  globalThis.accessGiven = T;
  fs.writeFileSync(file, [
    `import { meRecordFinishForm } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'me-record.mjs')).href) };`,
    'type Json = any; type MeRecord = any;',
    'const T = (globalThis as any).accessGiven; const DEV_API = \'/api\'; const reactive = <O>(o: O): O => o; const installState = T.install;',
    'const markFinish = () => {}; const markDevApiReachable = () => {}; const markNoAccess = () => { installState.noAccess = true; };',
    'const devApiSaid = () => false;',
    'const devFetch = async() => { T.asked.push(\'/me\'); if (!T.answers.me) { throw Object.assign(new Error(\'no\'), { status: 403 }); } return { owner: \'local---u-lee\' }; };',
    cut(api, 'export const meNow = reactive<', '\nlet meReading: Promise<MeRecord | null> | null = null;\n'),
    cut(api, 'export async function readMe(', '\n}\n'),
    cut(api, 'async function probeAsPerson(', '\n}\n').replace('async function', 'export async function'),
  ].join('\n'));
  const probe = await import(pathToFileURL(file).href);

  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  const Gate = compile('components/AccessGate.vue', {
    ...Object.fromEntries(['Card', 'Row', 'Stack', 'UiHeading', 'UiLink', 'UiSkeleton', 'UiText', 'SetupAction'].map((name) => [name, stub(name)])),
    checkAccess: async() => {
      T.asked.push('/access/check');

      return { allowed: T.answers.allowed };
    },
  });
  const method = cut(read('pages/DevShell.vue'), '    async onAccessGranted() {', '\n    },\n').replace(/,\n$/, '');
  // eslint-disable-next-line no-new-func
  const { onAccessGranted } = new Function('readMe', 'meNow', 'probeDevApiHealth', `return {${ method }};`)(probe.readMe, probe.meNow, probe.probeAsPerson);
  const host = { install, stopSetupHost: null, started: 0, startForEveryone() { this.started++; }, startHooksForSession() {} };

  await probe.probeAsPerson();
  const page = mount(() => (install.noAccess ? Vue.h(Gate, { onGranted: () => onAccessGranted.call(host) }) : Vue.h('main', 'Workbench')));

  await settle();

  return {
    T, install, host, page,
    async later(seconds) {
      T.asked.length = 0;
      for (let i = 0; i < seconds; i++) {
        t.mock.timers.tick(1000);
        await settle();
      }

      return [...T.asked];
    },
  };
}

test('access given while the page waits: Workbench opens at the next look, after one GET /me', async(t) => {
  const w = await waiting(t, { me: false, allowed: false });

  assert.equal(w.install.noAccess, true);
  assert.deepEqual(await w.later(60), ['/access/check', '/access/check']);
  w.T.answers.me = true;
  w.T.answers.allowed = true;
  assert.deepEqual(await w.later(30), ['/access/check', '/me']);
  assert.equal(w.page.host.textContent, 'Workbench');
  assert.equal(w.host.started, 1);
  assert.deepEqual(await w.later(60), []);
  w.page.unmount();
});

test('the two answers disagree: the gate stays and asks once in 30 seconds, and opens when they agree', async(t) => {
  const w = await waiting(t, { me: false, allowed: true });

  assert.equal(w.install.noAccess, true);
  assert.deepEqual(await w.later(60), ['/access/check', '/me', '/access/check', '/me']);
  assert.equal(w.host.started, 0);
  w.T.answers.me = true;
  await w.later(30);
  assert.equal(w.page.host.textContent, 'Workbench');
  w.page.unmount();
});

test('a gate that comes back up does not ask before its 30 seconds are over', async(t) => {
  const w = await waiting(t, { me: false, allowed: false });

  w.T.asked.length = 0;
  for (let i = 0; i < 20; i++) {
    w.install.noAccess = false;
    await settle();
    w.install.noAccess = true;
    await settle();
  }
  assert.deepEqual(w.T.asked, []);
  assert.equal((await w.later(30)).length, 1);
  w.page.unmount();
});
