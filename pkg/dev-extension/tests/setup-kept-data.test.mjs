// V64, the page's side: a setup over the notes and conversations an earlier Workbench kept. It is done only when somebody
// can open Workbench, says why when they cannot, and asks an administrator when nothing says whose those are. The page's
// own modules, over a dev-api that answers as kept-data.test.mjs holds the real one to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';

import * as phases from '../install-phase.mjs';
import * as messages from '../install-messages.mjs';
import * as situation from '../install-situation.mjs';
import { meRecordFinishForm } from '../me-record.mjs';
import { gateView } from '../gate-view.mjs';
import { installLeftover } from '../install-checks.mjs';
import { previewSetupRows, SETUP_PREVIEWS } from '../install-previews.mjs';
import { moduleOf } from './module-of.mjs';
import {
  compile, flush, mount, read, stub, Vue,
} from './sfc-mount-rig.mjs';

const refused = (status, message, more = {}) => Object.assign(new Error(message), { status, ...more });
const owner = (userId) => `local---${ userId }`;
const NAMES = { 'u-dana': 'Dana Shah', 'u-bo': 'Bo Park', 'u-kai': 'Kai' };

/**
 * One Rancher: its dev-api's POST /system/adopt and GET /me, and the marker of its setup, which only dev-api may end here
 * (V70). `earlier` set Workbench up before; `at.unrecorded` is why the end could not be recorded.
 */
function rancher({ kept = true, earlier = '', fails = null } = {}) {
  const records = new Map();
  const at = {
    marker: { startedAt: 1 }, posts: [], fails, records, first: '',
  };
  const whose = () => refused(409, 'Workbench\'s setup isn\'t finished.', { finish: 'whose' });
  const asks = () => kept && !earlier && !at.first;
  const answer = (userId, wrote) => ({
    adopted: true, owner: owner(userId), userId, name: NAMES[userId], wrote,
  });

  at.me = (userId, admin = true) => {
    if (!records.size) {
      throw asks() ? whose() : refused(409, 'Workbench\'s setup isn\'t finished.', { finish: at.older ? 'needed' : 'setup' });
    }
    if (admin && !records.has(userId) && asks()) {
      throw whose();
    }
    records.set(userId, true);

    return { owner: owner(userId), userId };
  };
  at.adopt = (userId, body) => {
    const answered = adopted(userId, body);

    if (!body?.done) {
      return answered;
    }
    if (at.unrecorded) {
      throw refused(502, `Workbench is set up, but this cluster could not record that: ${ at.unrecorded }`);
    }
    at.marker = { ...at.marker, ...body.done, doneAt: Date.now() };

    return { ...answered, doneAt: at.marker.doneAt };
  };
  const adopted = (userId, body) => {
    at.posts.push([userId, body?.mine]);
    if (at.fails) {
      throw at.fails;
    }
    const standing = at.first || [...records.keys()][0];

    if (standing && (records.has(userId) || !asks())) {
      return answer(standing, []);
    }
    if (asks() && typeof body?.mine !== 'boolean') {
      throw whose();
    }
    if (asks() && !body.mine) {
      records.set(userId, true);

      return answer(userId, ['record']);
    }
    at.first = earlier || userId;
    records.set(at.first, true);

    return answer(at.first, ['record']);
  };

  return at;
}

/** A page of `userId` on that Rancher: the state, the setup's end, the rows' read and the probe, as they ship. */
function page(at, userId, { admin = true, setUp = false, kept = true } = {}) {
  const src = read('install-state.ts');
  const exported = [...src.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((m) => m[1]);
  const state = moduleOf('install-state.ts', {
    ...phases, ...messages, reactive: Vue.reactive, ref: Vue.ref, meRecordFinishForm, uiAggOnGroup: () => {}, markSetupPending: () => {}, releaseSetupHold: () => {}, SHARED_BROWSER_USE: '', setTimeout: () => 0, setInterval: () => 0, clearInterval: () => {}, clearTimeout: () => {},
  }, exported);
  const { installState } = state;
  const meNow = { record: null, known: false, finish: '' };
  const api = {
    CHANNEL:               'stable',
    DEV_API:               '/dev-api',
    DEV_SYSTEM_NAMESPACE:  'dev-system',
    AGENT_NS:              'dev-agents',
    OUR_VERSION:           '1.0.0',
    RELEASE_TRACK_GOOD:    'good',
    clusterBase:           () => '',
    removalFoldersOf:      () => null,
    writeReleaseRecord:    async() => true,
    forgetSecretStore:     () => {},
    currentOwner:          async() => owner(userId),
    meNow,
    readMe:                async() => {
      try {
        Object.assign(meNow, { record: at.me(userId, admin), known: true, finish: '' });
      } catch (e) {
        meNow.finish = meRecordFinishForm(e) || meNow.finish;
      }

      return meNow.record;
    },
    devFetch:              async(url, init = {}) => {
      if (url === '/dev-api/system/adopt') {
        return at.adopt(userId, init.body && JSON.parse(init.body));
      }
      if (init.method === 'PATCH') {
        if (init.body.includes('doneAt')) {
          throw refused(403, 'not for them');
        }
        at.marker = JSON.parse(JSON.parse(init.body).metadata.annotations[situation.SETUP_MARKER]);
      }

      return {
        metadata: { uid: 'p', annotations: { [situation.SETUP_MARKER]: JSON.stringify(at.marker) } }, data: [], status: { conditions: [{ type: 'Established', status: 'True' }] },
      };
    },
  };
  const shared = {
    ...situation, ...phases, ...messages, ...state, ...api, setTimeout: (fn) => setImmediate(fn), sessionStorage: { getItem: () => userId, setItem: () => {} }, window: { addEventListener: () => {}, removeEventListener: () => {} },
  };
  const setup = moduleOf('install-setup.ts', shared, ['adoptInstaller', 'markSetupDone', 'answerKept', 'setupEnded']);
  const probe = read('api-bootstrap.ts');
  const slice = (head) => probe.slice(probe.indexOf(head), probe.indexOf('\n}\n', probe.indexOf(head)) + 3);
  const code = stripTypeScriptTypes(`let adoptRefused = false;\n${ slice('export async function probeDevApiHealth(') }${ slice('async function probeAsPerson(') }`).replace(/^export /gm, '').replace(/await import\(/g, 'await load(').replace(/ import\(/g, ' load(');
  const deps = {
    ...shared, load: async() => setup, meRecordFinishForm, lastMeStatus: () => 0,
  };
  const { readInstallReadiness } = moduleOf('install-readiness.ts', {
    ...shared, load: async() => setup, resetUiAggReadRoad: () => {}, releaseSetupHold: () => {}, serviceReadinessOf: () => ({ state: 'ready', reason: '' }), serviceReadinessApiService: () => ({ state: 'ready' }), DEFAULT_APP: 'workspace', probeDevApiHealth: async() => true,
  }, ['readInstallReadiness']);

  for (const row of [...installState.steps]) {
    state.setInstallStep(row.id, 'ready');
  }
  Object.assign(installState, { admin, setUp, setupStartedAt: setUp ? 0 : 1 });
  if (kept && !setUp) {
    state.markKept('pending');
  }
  state.registerInstallVerify(readInstallReadiness);

  return {
    installState,
    setup,
    state,
    pass:  readInstallReadiness,
    probe: new Function(...Object.keys(deps), `${ code }\nreturn probeDevApiHealth;`)(...Object.values(deps)),
    view:  () => gateView(installState),
    row:   () => (({ status, said }) => [status, said])(state.keptRow() || {}),
    line:  () => messages.installKeptLine(installState.kept),
  };
}

test('nothing says whose they are: the setup asks, once, and is done only with an answer', async() => {
  const at = rancher();
  const mine = page(at, 'u-dana');

  assert.equal(phases.installSetupReady(mine.installState.steps), true, 'their row waits for the others, which wait for nothing');
  for (let n = 0; n < 3; n++) {
    assert.equal(await mine.pass(), true, 'read again');
  }
  assert.deepEqual(at.posts, [['u-dana', undefined]], 'dev-api is not asked again before somebody answers');
  assert.deepEqual([mine.installState.setupDoneAt, mine.installState.readyCard, at.marker.doneAt, at.records.size], [0, false, undefined, 0]);
  assert.deepEqual([mine.view(), mine.row()], ['progress', ['pending', 'Waiting for your answer']]);

  await mine.setup.answerKept(true);
  assert.deepEqual(at.posts[1], ['u-dana', true]);
  assert.ok(mine.installState.setupDoneAt && at.marker.doneAt);
  assert.deepEqual([mine.view(), mine.row(), mine.line()], ['ready', ['ready', 'Ready'], 'Your notes and conversations from before are back.']);
});

test('"They\'re not mine": theirs start empty, and the next administrator without a record is asked, once', async() => {
  const at = rancher();
  const first = page(at, 'u-bo');

  await first.pass();
  await first.setup.answerKept(false);
  assert.ok(first.installState.setupDoneAt);
  assert.equal(first.line(), 'The notes and conversations from before are kept. The next administrator to open Workbench is asked if they are theirs.');

  // A member opens Workbench meanwhile, as before.
  const member = page(at, 'u-kai', { admin: false, setUp: true });

  await member.probe();
  assert.equal(member.view(), '');

  const next = page(at, 'u-dana', { setUp: true });

  await next.probe();
  await next.probe();
  assert.deepEqual([next.view(), next.row()], ['progress', ['pending', 'Waiting for your answer']], 'on a Rancher whose setup is done');
  assert.equal(at.posts.filter(([who]) => who === 'u-dana').length, 0, 'and nothing is asked of dev-api for them');
  await next.setup.answerKept(true);
  assert.deepEqual([next.view(), next.state.keptRow(), at.first], ['', undefined, 'u-dana'], 'Workbench opens');
  await next.probe();
  assert.equal(next.view(), '');
});

test('two administrators are asked at once: whoever is second hears whose they are, and Workbench opens', async() => {
  for (const answers of [true, false]) {
    const at = rancher();
    const bo = page(at, 'u-bo');

    await bo.pass();
    await bo.setup.answerKept(false);
    const [dana, kai] = ['u-dana', 'u-kai'].map((who) => page(at, who, { setUp: true }));

    await dana.probe();
    await kai.probe();
    await dana.setup.answerKept(true);
    // By their own press, or found by the page while it asked.
    await (answers ? kai.setup.answerKept(true) : kai.probe());
    assert.equal(kai.line(), 'Dana Shah said the notes and conversations from before are theirs. You start with your own.');
    assert.equal(kai.view(), 'ready');
    kai.installState.readyCard = false;
    await kai.probe();
    assert.equal(kai.view(), '');
  }
});

test('a tab that follows the setup asks too, and its answer ends the setup', async() => {
  const at = rancher();
  const [runs, follows] = [page(at, 'u-dana'), page(at, 'u-dana')];

  follows.installState.following = true;
  await follows.pass();
  assert.deepEqual([at.posts, follows.row()], [[], ['pending', 'Waiting for your answer']], 'by GET /me alone');
  await runs.pass();
  await follows.setup.answerKept(true);
  assert.ok(follows.installState.setupDoneAt && at.marker.doneAt);
  await runs.pass();
  assert.ok(runs.installState.setupDoneAt);
  assert.equal(runs.view(), 'ready');
});

test('whoever set Workbench up before has theirs, and the setup says so, by name when it has one', async() => {
  const same = page(rancher({ earlier: 'u-dana' }), 'u-dana');

  await same.pass();
  assert.deepEqual([same.view(), same.line()], ['ready', 'Your notes and conversations from before are back.']);

  const other = page(rancher({ earlier: 'u-dana' }), 'u-bo');

  await other.pass();
  assert.deepEqual([other.view(), other.line()], ['ready', 'Dana Shah\'s notes and conversations are kept, and are there when Dana opens Workbench.']);
  assert.equal(messages.installKeptLine({ how: 'theirs' }), 'Somebody else\'s notes and conversations are kept, and are there when they open Workbench.');

  const fresh = page(rancher({ kept: false }), 'u-dana', { kept: false });

  await fresh.pass();
  assert.deepEqual([fresh.view(), fresh.state.keptRow(), fresh.line()], ['ready', undefined, ''], 'nothing kept, nothing said');
});

test('a refusal is the row\'s, with what to press, and the setup is not done', async() => {
  // On a page that did not know that anything was kept, too.
  for (const kept of [true, false]) {
    const at = rancher({ earlier: 'u-dana', fails: refused(409, 'dev-api holds older data.') });
    const { installState, pass, view, state } = page(at, 'u-dana', { kept });

    await pass();
    await pass();
    const row = state.keptRow();

    assert.deepEqual([installState.setupDoneAt, at.marker.doneAt, view(), row.status], [0, undefined, 'progress', 'failed']);
    assert.deepEqual(row.failure, {
      id: 'kept', what: 'The notes and conversations from before are not back yet.', fix: 'Nothing is lost. Press Retry setup. If it repeats, copy the details and report it.', quote: messages.installQuote('dev-api holds older data.'),
    });
    assert.ok(installState.steps.every((s) => s === row || s.status === 'ready'), 'no other row takes the blame');
    at.fails = null;
    installState.retrying = true;
    await pass();
    assert.ok(installState.setupDoneAt && at.marker.doneAt);
  }
});

test('a setup that could not be recorded as done says so, and the notes stay back (V70)', async() => {
  for (const kept of [true, false]) {
    const at = rancher({ kept, earlier: kept ? 'u-dana' : '' });
    const { installState, pass, view, state, line } = page(at, 'u-dana', { kept });

    at.unrecorded = 'not for them';
    for (let n = 0; n < 2; n++) {
      assert.equal(await pass(), true, 'read again');
      const row = installState.steps.find((s) => s.id === 'devApi');

      assert.deepEqual([row.status, row.detail, row.reason], ['failed', 'Running, but setup is not recorded as done yet. Trying again.', 'Workbench is set up, but this cluster could not record that: not for them']);
      assert.deepEqual([state.keptRow()?.status, installState.setupDoneAt, view()], [kept ? 'ready' : undefined, 0, 'progress'], 'no other row takes the blame');
    }
    at.unrecorded = '';
    await pass();
    assert.ok(installState.setupDoneAt && at.marker.doneAt);
    assert.deepEqual([view(), line()], ['ready', kept ? 'Your notes and conversations from before are back.' : ''], 'the last card still knows');
  }
});

test('a dev-api that is not there for a moment is asked again, and nothing is called wrong', async() => {
  const at = rancher({ earlier: 'u-dana', fails: refused(503, 'ask again') });
  const { installState, pass, row } = page(at, 'u-dana');

  await pass();
  assert.deepEqual([row(), installState.setupDoneAt], [['running', 'Bringing them back'], 0]);
  at.fails = null;
  await pass();
  assert.ok(installState.setupDoneAt);
});

test('an answer dev-api refused is not lost: its row says why, and Retry setup asks again', async() => {
  const at = rancher();
  const { installState, pass, setup, row, state } = page(at, 'u-dana');

  await pass();
  at.fails = refused(500, 'no space left on device');
  await setup.answerKept(true);
  await pass();
  assert.deepEqual([row()[0], installState.setupDoneAt], ['failed', 0]);
  assert.match(state.keptRow().failure.quote, /no space left/);
  at.fails = null;
  installState.retrying = true;
  await pass();
  assert.deepEqual(row(), ['pending', 'Waiting for your answer']);
});

test('an answer that did not get through waits for another press, and nothing says that it is on its way', async() => {
  // In a setup, and for the next administrator of a Rancher that was set up long ago.
  for (const setUp of [false, true]) {
    const at = rancher();

    if (setUp) {
      at.records.set('u-bo', true);
    }
    const { installState, pass, probe, setup, row, view } = page(at, 'u-dana', { setUp });
    const look = setUp ? probe : pass;

    await look();
    for (const status of [503, 0]) {
      at.fails = refused(status, 'no answer');
      assert.equal(await setup.answerKept(true), false);
      await look();
      assert.deepEqual([row(), installState.finish, view()], [['pending', 'Waiting for your answer'], 'whose', 'progress']);
    }
    at.fails = null;
    assert.equal(await setup.answerKept(true), true);
    assert.deepEqual([at.first, installState.finish, view()], ['u-dana', '', setUp ? '' : 'ready']);
  }

  // One that was refused did get through: its row says why.
  const at = rancher();
  const { pass, setup, row } = page(at, 'u-dana');

  await pass();
  at.fails = refused(500, 'no space left on device');
  assert.equal(await setup.answerKept(true), true);
  assert.equal(row()[0], 'failed');
});

test('a Rancher that was locked opens at an administrator\'s page, by the update alone', async() => {
  const at = rancher({ earlier: 'u-dana' });

  Object.assign(at, { marker: { startedAt: 1, doneAt: 2 }, older: true });
  const { installState, probe, view, state, line } = page(at, 'u-dana', { setUp: true });

  await probe();
  assert.deepEqual([at.posts, view()], [[], 'progress'], 'the dev-api before the update would refuse it');
  at.older = false;
  await probe();
  assert.deepEqual([at.posts.length, view(), state.keptRow(), installState.readyCard], [1, '', undefined, false]);
  assert.equal(at.marker.doneAt, 2);
  assert.ok(line(), 'known, and said nowhere: no card is drawn');

  // Refused there, it says so in place of pages that all fail, and Retry setup asks again.
  const bad = rancher({ earlier: 'u-dana', fails: refused(409, 'no') });

  bad.marker = { startedAt: 1, doneAt: 2 };
  const stuck = page(bad, 'u-dana', { setUp: true });

  await stuck.probe();
  await stuck.probe();
  assert.deepEqual([bad.posts.length, stuck.view(), stuck.row()[0]], [1, 'progress', 'failed']);
  assert.equal(stuck.state.installersLeft(true), '', 'the update that brought it is not taken back for this');
  bad.fails = null;
  stuck.installState.retrying = true;
  await stuck.probe();
  assert.equal(stuck.view(), '');
});

test('anyone else waits on the card that asks for an administrator, and it opens by itself', async() => {
  const at = rancher();
  const member = page(at, 'u-kai', { admin: false, setUp: true });

  await member.probe();
  assert.deepEqual([member.view(), member.state.keptRow()], ['blocked', undefined]);
  assert.deepEqual(at.posts, []);
  at.adopt('u-dana', { mine: true });
  await member.probe();
  assert.equal(member.view(), '');
});

/** ClusterSetup.vue over a page's state; `asked` is what it called. */
function card(installState, props = {}) {
  const file = 'components/setup/ClusterSetup.vue';
  const names = [...read(file).matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].replace(/[{}]/g, '').split(',')).map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean);
  const asked = [];
  const clocks = [];
  const deps = {
    ...Object.fromEntries(names.map((n) => [n, /^[A-Z]/.test(n) ? stub(n) : () => undefined])),
    ...Object.fromEntries(names.filter((n) => n in messages).map((n) => [n, messages[n]])),
    installState,
    gateView,
    previewSetupRows,
    OUR_VERSION:       '1.0.0',
    DEV_PRODUCT:       'dev',
    checksState:       { lines: [], running: false, at: 0 },
    removalState:      { active: false, done: false, rows: [], choices: {} },
    releaseNotice:     { installed: '' },
    installCreates:    () => [],
    sharedBrowserRow:  (row) => row,
    whenAdminKnown:    async() => false,
    subscribeNow:      (ms, fn) => {
      clocks.push([ms, fn]);

      return () => {};
    },
    probeDevApiHealth: async() => asked.push('probe'),
    answerKept:        (mine) => new Promise((resolve) => asked.push(mine, resolve)),
    SetupAction:       {
      props:  ['face', 'menu', 'busy', 'pulse', 'testid', 'about'],
      emits:  ['pick'],
      render() {
        return Vue.h('div', { 'data-testid': this.testid, 'data-busy': String(this.busy), 'data-pulse': String(this.pulse), 'data-about': this.about }, [this.face, ...this.menu].filter((one) => !one.divider).map((one) => Vue.h('button', { onClick: () => this.$emit('pick', one.id) }, one.label)));
      },
    },
  };
  const Card = compile(file, deps);

  return { ...mount(() => Vue.h(Card, props)), asked, clocks };
}
const buttons = (host, id) => [...host.querySelectorAll(`[data-testid="${ id }"] button`)];

test('the question stands in place of the heading, filled, with the honest no in its caret', async(t) => {
  const { installState, pass } = page(rancher(), 'u-dana');

  await pass();
  const { host, asked, unmount } = card(installState);

  t.after(unmount);
  const said = () => host.textContent.replace(/\s+/g, ' ');

  assert.match(said(), /Whose notes and conversations are these\?\s*An earlier Workbench left them here, and nothing says whose they are\. “They're mine” also gives you the GitHub and Claude sign-ins left with them, so press it only if all of it is yours\./);
  assert.doesNotMatch(said(), /Setting up Workbench|Retry setup/);
  assert.deepEqual(buttons(host, 'dev-setup-whose').map((b) => b.textContent), ['They\'re mine', 'They\'re not mine']);
  const action = host.querySelector('[data-testid="dev-setup-whose"]');

  assert.equal(action.dataset.pulse, 'true');
  buttons(host, 'dev-setup-whose')[1].click();
  buttons(host, 'dev-setup-whose')[0].click();
  await flush();
  assert.deepEqual([asked[0], asked.length, action.dataset.busy, action.dataset.pulse], [false, 2, 'true', 'false'], 'one answer, though pressed twice');
});

test('while it asks there is the question and its button alone; an answer that did not get through is said until the next press', async(t) => {
  const { installState, pass, state } = page(rancher(), 'u-dana');

  await pass();
  const { host, asked, unmount } = card(installState);
  const drawn = () => ['[data-testid="dev-setup-counter"]', '[data-stub="UiProgressBar"]', '[data-stub="SetupRows"]'].map((one) => !!host.querySelector(one));
  const lost = () => host.querySelector('[data-testid="dev-setup-answer-lost"]');

  t.after(unmount);
  assert.deepEqual([drawn(), lost()], [[false, false, false], null]);
  assert.equal(host.querySelector('[data-testid="dev-setup-whose"]').dataset.about, 'Notes and conversations from before');

  buttons(host, 'dev-setup-whose')[0].click();
  await flush();
  asked[1](false);
  await flush();
  assert.equal(lost().getAttribute('state'), 'warn');
  assert.equal(lost().textContent.trim(), 'Your answer did not get through. Press it again.');
  assert.equal(host.querySelector('[data-testid="dev-setup-whose"]').dataset.busy, 'false');
  buttons(host, 'dev-setup-whose')[0].click();
  await flush();
  assert.equal(lost(), null, 'not beside an answer on its way');
  asked[3](true);
  await flush();
  assert.equal(lost(), null);

  // A service in trouble can be why: its row is there to say so.
  assert.deepEqual(buttons(host, 'dev-setup-whose').map((b) => b.textContent), ['They\'re mine', 'They\'re not mine']);
  state.setInstallStep('devApi', 'failed', 'It stopped.');
  await flush();
  assert.deepEqual(drawn(), [true, true, true]);
  assert.deepEqual(buttons(host, 'dev-setup-whose').map((b) => b.textContent), ['They\'re mine', 'They\'re not mine', 'Retry setup'], 'which the row says to press');
  state.setInstallStep('devApi', 'ready');
  installState.finish = '';
  await flush();
  assert.deepEqual(drawn(), [true, true, true], 'the rows are back after the answer');
});

test('its row says what it waits for, and stands out', async(t) => {
  const { installState, pass } = page(rancher(), 'u-dana');

  await pass();
  const Rows = compile('components/setup/SetupRows.vue', {
    ...messages,
    ...Object.fromEntries(['Row', 'Stack', 'UiButton', 'UiIcon', 'UiLink', 'UiList', 'UiText', 'UiStatusLine'].map((name) => [name, stub(name)])),
    UiListRow: stub('UiListRow', { slots: ['title', 'meta', 'actions', 'detail'] }),
  });
  const { host, unmount } = mount(() => Vue.h(Rows, { now: Date.now(), rows: installState.steps }));
  const row = host.querySelector('[data-testid="dev-setup-row-kept"]');

  t.after(unmount);
  assert.equal(host.querySelector('[data-stub="UiList"]').lastElementChild, row);
  assert.deepEqual([row.getAttribute('state'), row.querySelector('[data-testid="dev-setup-row-words"]').getAttribute('tone')], ['warn', 'attention']);
  assert.match(row.textContent, /Notes and conversations from before\s*Waiting for your answer/);
});

test('a refused row offers Retry setup and no question', async(t) => {
  const { installState, pass, state } = page(rancher(), 'u-dana');

  await pass();
  state.markKept('failed', 'no space left on device');
  const { host, unmount } = card(installState);

  t.after(unmount);
  assert.match(host.textContent, /Setup needs a fix/);
  assert.equal(buttons(host, 'dev-setup-whose').length, 0);
  assert.equal(buttons(host, 'dev-setup-retry')[0].textContent, 'Retry setup');
});

test('the last card says what became of them; the card for anyone else asks for an administrator and looks again by itself', async(t) => {
  const { installState, pass } = page(rancher({ earlier: 'u-dana' }), 'u-bo');

  await pass();
  const done = card(installState);

  t.after(done.unmount);
  const kept = () => done.host.querySelector('[data-testid="dev-setup-kept"]');

  assert.match(kept().textContent, /^\s*Dana Shah's notes and conversations are kept/);
  assert.equal(kept().getAttribute('state'), 'ok');
  installState.kept = { how: 'said', name: 'Dana Shah' };
  await flush();
  assert.equal(kept().getAttribute('state'), 'info', 'news, not something that went well');
  assert.match(done.host.textContent, /Set up in/);

  const member = page(rancher(), 'u-kai', { admin: false, setUp: true });

  await member.probe();
  const waits = card(member.installState);

  t.after(waits.unmount);
  assert.match(waits.host.textContent, /Workbench is almost set up\s*An administrator has one question to answer first\. This page opens Workbench then\./);
  waits.clocks.find(([ms]) => ms === 30_000)[1]();
  assert.deepEqual(waits.asked, ['probe']);
});

test('its previews draw it, and the consent card says before the setup what comes back, and to whom', () => {
  for (const id of ['progress-whose', 'progress-whose-lost', 'progress-whose-slow', 'progress-failed-kept', 'ready-kept-back', 'ready-kept-theirs', 'ready-kept-left', 'ready-kept-said', 'down-whose']) {
    assert.ok(SETUP_PREVIEWS.includes(id), id);
    assert.ok(gateView({ preview: id }), id);
  }
  assert.deepEqual(previewSetupRows('whose').at(-1).said, 'Waiting for your answer');
  assert.deepEqual(previewSetupRows('whose-lost').at(-1).said, 'Waiting for your answer');
  assert.equal(previewSetupRows('failed-kept').at(-1).status, 'failed');
  assert.ok(previewSetupRows('progress').every((r) => r.id !== 'kept'));
  assert.equal(installLeftover({ keptFolders: { at: 'then' } }).line.text, 'Notes and conversations from an earlier Workbench are still here. Setup brings them back for whoever they belong to.');
});
