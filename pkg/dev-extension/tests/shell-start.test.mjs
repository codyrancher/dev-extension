// What DevShell starts, and for whom (pages/DevShell.vue `mounted`): its own code, with its imports stood in for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parse } from '@vue/compiler-sfc';
import { Vue, read, compile, flush } from './sfc-mount-rig.mjs';

const FILE = 'pages/DevShell.vue';

/** The shell as one person's page mounts it: what it started, and what has gone again. */
async function shell({ admin, noAccess = false }) {
  const source = read(FILE).replace(/^(import [^\n]*';) \/\/[^\n]*$/gm, '$1');
  const script = parse(source, { filename: path.basename(FILE) }).descriptor.script.content;
  const names = (script.match(/^import[\s\S]*?from '[^']+';$/gm) || []).flatMap((line) => {
    const inner = /\{([\s\S]*)\}/.exec(line);
    const head = /^import\s+(\w+)/.exec(line);

    return [...(head ? [head[1]] : []), ...(inner ? inner[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean) : [])];
  });
  const T = {
    hosts: 0, moves: [], hooks: [], release: null, tick: null, away: '', reads: [],
  };
  /** What reads for the person, by its name; a watch of dev-api's by its path. */
  const reads = (name, answer) => (at) => {
    T.reads.push(typeof at === 'string' ? at : name);

    return answer;
  };
  const install = { noAccess, checked: true, admin, phase: '' };
  const me = { record: null, finish: '' };
  const nothing = () => () => undefined;
  const Shell = compile(FILE, {
    ...Object.fromEntries(names.map((n) => [n, Vue[n] || nothing])),
    require:            () => '',
    readKept:           () => '',
    writeKept:          () => undefined,
    installState:       install,
    whenAdminKnown:     async() => admin,
    probeDevApiHealth:  async() => true,
    currentOwner:       async() => 'local---u-dana',
    startHooksLoader:   (o) => {
      T.hooks.push(o);

      return () => undefined;
    },
    registerAskHost:    () => {
      T.hosts++;

      return () => {
        T.hosts--;
      };
    },
    serviceAway:        () => T.away,
    subscribeNow:       (every, fn) => {
      T.tick = fn;

      return () => {
        T.tick = null;
      };
    },
    meNow:              me,
    readMe:             async() => {
      T.away = '';
      me.record = { owner: 'local---u-dana' };
    },
    whenSetupReleased:  (fn) => {
      T.release = fn;

      return () => undefined;
    },
    VPN_PATH:           '/vpn',
    watchApi:           reads('watchApi', () => undefined),
    ...Object.fromEntries(['followBrowserSignin', 'watchSetupStatus', 'watchInterruptDuty'].map((name) => [name, reads(name, () => undefined)])),
    ...Object.fromEntries(['followAssistant', 'loadAnswered', 'syncPlayedTours'].map((name) => [name, reads(name)])),
    pageVisit:          () => ({ onVisit: reads('onVisit', () => undefined) }),
    suseLabShown:       reads('suseLabShown', Promise.resolve(false)),
    socketsWork:        reads('socketsWork', Promise.resolve('ok')),
  }, source);
  const self = {
    ...Shell.data.call({}),
    $route:   { path: '/dev/c/_/workspaces', query: {} },
    $router:  {
      afterEach(fn) {
        T.moves.push(fn);

        return () => {
          T.moves = T.moves.filter((f) => f !== fn);
        };
      },
    },
    $nextTick:           async() => undefined,
    startDrawerHistory:  () => undefined,
    stopDrawerHistory:   () => undefined,
    activePageHookTitle: '',
  };

  for (const [name, fn] of Object.entries(Shell.methods)) {
    self[name] ||= fn.bind(self);
  }
  await Shell.mounted.call(self);
  await flush();

  return {
    T, self, leave: () => Shell.beforeUnmount.call(self),
    /** The list open and the drawer too, then a move to another page and Escape. */
    async moveAndEscape() {
      self.conversations = true;
      self.drawer = true;
      T.moves.forEach((fn) => fn({ path: '/dev/c/_/settings' }, { path: '/dev/c/_/workspaces' }));
      document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));

      return { conversations: self.conversations, drawer: self.drawer };
    },
  };
}

test('anyone the pages open for has a place for a sign-in to be asked, the list going as the page does, and Escape', async() => {
  for (const admin of [true, false]) {
    const page = await shell({ admin });

    assert.equal(page.T.hosts, 1, `${ admin ? 'an administrator' : 'anyone else' }: with no host every ask answers no`);
    assert.deepEqual(await page.moveAndEscape(), { conversations: false, drawer: false });
    page.leave();
    assert.deepEqual([page.T.hosts, page.T.moves.length], [0, 0], 'and all of it let go');
  }
});

/** What dev-api answers each person for themselves, in the order the page starts it; the shared VPN is an administrator's. */
const OWN = ['followAssistant', 'onVisit', 'loadAnswered', 'syncPlayedTours', 'watchInterruptDuty', 'suseLabShown', 'watchSetupStatus', '/tours', 'followBrowserSignin', 'socketsWork'];

test('everybody\'s page follows what is theirs, an administrator\'s the shared VPN too, and none of it before Workbench is set up', async(t) => {
  for (const admin of [true, false]) {
    const page = await shell({ admin });

    t.after(page.leave);
    assert.deepEqual([page.T.reads, page.T.hooks.length], [[], 0], 'held');
    await page.T.release();
    await flush();
    assert.deepEqual(page.T.reads, admin ? OWN.toSpliced(OWN.indexOf('/tours'), 0, '/vpn') : OWN);
    assert.deepEqual(page.T.hooks, [{ owner: 'local---u-dana', admin }]);
  }
});

test('someone refused starts nothing until access comes, then all of it, once', async() => {
  const page = await shell({ admin: false, noAccess: true });

  assert.deepEqual([page.T.hosts, page.T.moves.length, page.T.release], [0, 0, null]);
  page.self.onAccessGranted();
  await flush();
  assert.equal(page.T.hosts, 1);
  await page.T.release();
  await flush();
  assert.deepEqual([page.T.reads, page.T.hooks.map((o) => o.owner)], [OWN, ['local---u-dana']]);
  page.T.release = null;
  page.self.onAccessGranted();
  await flush();
  assert.deepEqual([page.T.hosts, page.T.release], [1, null], 'access taken away and given back');
  page.leave();
  assert.equal(page.T.hosts, 0);
});

test('the service going away, and coming back, is seen by everyone\'s shell, and by Try again at once', async() => {
  const page = await shell({ admin: false });

  page.T.away = 'restarting';
  page.T.tick(0);
  assert.equal(page.self.away, 'restarting');
  await page.self.askAgain();
  assert.deepEqual([page.self.away, page.self.asking], ['', false]);
  page.leave();
  assert.equal(page.T.tick, null);
});

test('its line is one banner under the bar, on every page the gate lets through', () => {
  const template = read(FILE).slice(read(FILE).indexOf('\n<template>'));

  assert.match(template, /<UiBanner\n\s+v-if="away && !blockingSetup"\n\s+color="warning"\n\s+role="status"/);
  assert.match(template, /away === 'silent' \? 'Workbench is not answering\.' : 'Workbench is restarting\. This page comes back by itself\.'/);
});
