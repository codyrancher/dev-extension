// Access removed while the page is open (V60): every read was refused, and the page went on showing My Work and the
// workspaces until a reload. The shell learns it from those refusals, and only the person's own record saying "removed"
// takes the pages away: the shell's own code over the real count of reads (service-away.mjs, page-calls.ts).
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { flush, read } from './sfc-mount-rig.mjs';
import { accessLookDue, serviceAway } from '../service-away.mjs';
import { countPageCall, notePageRead } from '../page-calls.ts';

const S = 1000;
const SHELL = read('pages/DevShell.vue');
/** The count is the page's, not one shell's, so each test goes on an hour after the one before. */
let now = 1_000_000;

function method(head) {
  const at = SHELL.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, head);

  return SHELL.slice(at + 1, SHELL.indexOf('\n    },\n', at) + 7);
}

const reads = (status, ...routes) => {
  for (const route of routes) {
    notePageRead({
      resource: `GET ${ route }`, path: 'ui-aggregator-api', status, why: '', at: '',
    });
  }
};

/** An open page. `said` is what the look answers; `after(s)` is that many seconds of the shell's own five-second tick. */
function open(said, { visible = true } = {}) {
  const T = { asked: 0, said, tick: null };
  const install = { noAccess: false, accessRemoved: false };
  const deps = {
    registerAskHost: () => () => undefined,
    notesKept:       () => false,
    subscribeNow:    (every, fn) => {
      T.tick = fn;

      return () => undefined;
    },
    serviceAway,
    accessLookDue,
    checkAccess: async() => {
      T.asked++;
      reads(T.said.allowed ? 200 : 403, '/access/check');

      return T.said;
    },
    markNoAccess: () => {
      install.noAccess = true;
    },
    readMe: async() => reads(200, '/me'),
    meNow:  { record: { owner: 'local---u-dana' }, finish: '' },

    probeDevApiHealth: () => undefined,
  };
  // eslint-disable-next-line no-new-func
  const shell = new Function(...Object.keys(deps), `return {${ method('startForEveryone()') }${ method('async lookAtAccess(now)') }${ method('async onAccessGranted()') }};`)(...Object.values(deps));

  Object.assign(shell, {
    install, visible, onVisibility() {}, onKey() {}, closeListOnNavigation() {}, startHooksForSession() {},
  });
  shell.startForEveryone();

  return {
    T, install, shell,
    async after(seconds, each = () => undefined) {
      for (let at = 0; at < seconds; at += 5) {
        now += 5 * S;
        each();
        T.tick(now);
        await flush();
      }
    },
  };
}

beforeEach(() => {
  now += 3600 * S;
  reads(200, '/me');
});

test('access removed while the page is open: two refusals, one look, and the gate that says it was removed', async() => {
  const page = open({ allowed: false, removed: true });

  await page.after(30);
  assert.equal(page.T.asked, 0, 'nothing refused, nothing asked');
  reads(403, '/usage', '/my-work');
  await page.after(5);
  assert.deepEqual([page.T.asked, page.install.noAccess, page.install.accessRemoved], [1, true, true]);
  await page.after(300, () => reads(403, '/usage'));
  assert.equal(page.T.asked, 1, 'from here the gate asks');
});

test('given again, the page goes on, and asks nothing', async() => {
  const page = open({ allowed: false, removed: true });

  reads(403, '/usage', '/my-work');
  await page.after(5);
  await page.shell.onAccessGranted();
  assert.deepEqual([page.install.noAccess, page.install.accessRemoved], [false, false]);
  await page.after(300);
  assert.equal(page.T.asked, 1);
});

test('nobody is thrown out by anything less than their own record saying it', async() => {
  const answers = {
    'the look was not answered':          { allowed: false },
    'the record could not be read':       { allowed: false, removed: undefined, groupName: '' },
    'the record says they have it still': { allowed: false, removed: false },
    'only those routes were not theirs':  { allowed: true },
    'an answer that contradicts itself':  { allowed: true, removed: true },
  };

  for (const [why, said] of Object.entries(answers)) {
    const page = open(said);

    now += 60 * S;
    reads(403, '/usage', '/my-work');
    await page.after(5);
    assert.deepEqual([page.T.asked, page.install.noAccess, page.install.accessRemoved], [1, false, false], why);
  }
});

test('a tab asks only when it is refused: not for one refusal, for one with an answer after it, or for any other failure', async() => {
  const page = open({ allowed: false, removed: true });

  reads(403, '/people');
  await page.after(60);
  await page.after(300, () => {
    reads(403, '/people');
    reads(200, '/usage');
  });
  for (const status of [0, 401, 404, 500, 503]) {
    await page.after(60, () => reads(status, '/usage', '/my-work'));
  }
  assert.equal(page.T.asked, 0);
});

test('a push between two refusals changes nothing: a socket opened before the removal goes on', async() => {
  const page = open({ allowed: false, removed: true });

  reads(403, '/usage');
  countPageCall('push:/system/stats');
  reads(403, '/my-work');
  await page.after(5);
  assert.equal(page.install.noAccess, true);
});

test('refused on and on without a clear answer, it asks once a minute, and learns it when the record says it', async() => {
  const page = open({ allowed: false, removed: false });

  await page.after(600, () => reads(403, '/usage', '/my-work'));
  assert.equal(page.T.asked, 10);
  page.T.said = { allowed: false, removed: true };
  await page.after(60, () => reads(403, '/usage'));
  assert.equal(page.install.noAccess, true);
});

test('a hidden tab asks nothing, and looks as it comes back', async() => {
  const page = open({ allowed: false, removed: true }, { visible: false });

  await page.after(300, () => reads(403, '/usage', '/my-work'));
  assert.equal(page.T.asked, 0);
  page.shell.visible = true;
  await page.after(5);
  assert.deepEqual([page.T.asked, page.install.noAccess], [1, true]);
});

test('the gate says "removed" from its first frame, whatever it is told after', () => {
  assert.match(SHELL, /<AccessGate\n\s+:removed="gate === 'access-removed' \|\| Boolean\(install\.accessRemoved\)"/);
});
