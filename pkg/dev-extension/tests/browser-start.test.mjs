// A person's own browser is up before a sign-in is typed into it (V38, 2026-12-28). A member with no browser yet, or one
// at rest, pressed Next in the connect sheet and read that github.com did not accept their password: github.com was never
// asked, and nothing started the browser. The connect sheet and the two prompts now share browser-start.ts, run here
// over a made-up dev-api, the clock turned by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';

import * as session from '../browser-session.mjs';
import * as words from '../connections.mjs';
import * as messages from '../install-messages.mjs';
import * as meRecord from '../me-record.mjs';
import { compile, mount, stub, flush, read, Vue } from './sfc-mount-rig.mjs';

const NOW = Date.parse('2027-01-10T12:00:00Z');
const DESKTOP = '/api/v1/namespaces/dev-u-mona/services/http:browser:3000/proxy/';
/** The first administrator's, signed in to GitHub as them. */
const SHARED = '/api/v1/namespaces/dev-system/services/http:github-browser:3000/proxy/';
const PASSWORD = 'made-up-password';
const NO_ANSWER = 'Your agents\' browser did not answer, so you are not signed in yet. Try again.';
let loads = 0;

/**
 * A person, their browser, and the dev-api between them. `pod` is what GET /me/browser says while the browser is on its
 * way; its pod runs `podMs` after the start and Chromium answers `chromiumMs` after that. `github` answers the sign-in,
 * `away` says which calls find nobody, and `gate` holds each one back until it settles.
 */
function person(t, {
  state = 'stopped', adopted = false, podMs = 10_000, chromiumMs = 20_000, pod = () => 'starting', github = () => ({ state: 'error', error: 'Incorrect username or password.' }), away = () => false, gate = null,
} = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
  const world = { calls: [], startedAt: state === 'running' ? NOW - 60 * 60_000 : 0, adopted };
  const browserState = () => {
    if (!world.startedAt) {
      return 'stopped';
    }

    return Date.now() - world.startedAt >= podMs ? 'running' : pod(Date.now() - world.startedAt);
  };
  const answers = () => !!world.startedAt && Date.now() - world.startedAt >= podMs + chromiumMs;

  world.rest = () => {
    world.startedAt = 0;
  };
  world.devFetch = async(url, init = {}) => {
    const call = `${ init.method || 'GET' } ${ url.replace('DEV', '') }`;

    world.calls.push(call);
    await gate;
    if (away(call)) {
      throw new Error('503: no endpoints available for service');
    }
    if (call === 'POST /me/browser/start') {
      world.startedAt ||= Date.now();
    }
    if (call.endsWith('/me/browser') || call.endsWith('/me/browser/start')) {
      return { adopted, desktopUrl: adopted ? SHARED : DESKTOP, state: browserState(), since: world.startedAt ? new Date(world.startedAt).toISOString() : '' };
    }
    if (call === 'GET /github/signin') {
      return { signedIn: false, reachable: answers() };
    }
    assert.fail(`nobody answers ${ call }`);
  };
  world.signIn = async(call, ...given) => {
    world.calls.push(call);
    await null;
    if (away(call)) {
      throw new Error('503: no endpoints available for service');
    }

    return answers() ? github(...given) : { state: 'error', error: 'The shared browser is not answering, so nothing could sign it in.' };
  };
  world.count = (call) => world.calls.filter((c) => c === call).length;
  /** Turns the clock until `done`, a second at a time, or fails after `limitMs`. */
  world.until = async(done, what, limitMs = 10 * 60_000) => {
    for (let gone = 0; !done(); gone += 1000) {
      assert.ok(gone <= limitMs, `${ what }: ${ world.calls.slice(-5).join(', ') }`);
      await new Promise((resolve) => setImmediate(resolve));
      await flush();
      if (!done()) {
        t.mock.timers.tick(1000);
      }
    }
  };

  return world;
}

/** browser-start.ts over `world`. */
async function starter(world) {
  const js = ts.transpileModule(read('browser-start.ts'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import\s*(\{[^}]*\})\s*from\s*'([^']+)';$/gm, 'const $1 = globalThis.__browserStart["$2"];');

  assert.doesNotMatch(js, /^import\b/m);
  globalThis.__browserStart = {
    './api':                  { devFetch: world.devFetch, DEV_API: 'DEV' },
    './github-signin':        { GITHUB_SIGNIN_PATH: '/github/signin' },
    './install-messages.mjs': messages,
  };
  loads++;

  return (await import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// load ${ loads }\n`).toString('base64') }`)).startPersonBrowser;
}

const importsOf = (file) => [...read(file).split('</script>')[0].matchAll(/import \{([^}]*)\} from/g)].flatMap((m) => m[1].split(',').map((n) => n.trim()).filter(Boolean));
const drawn = (names) => Object.fromEntries(names.filter((name) => /^(Ui|Stack$|Row$|Grid$|Box$)/.test(name)).map((name) => [name, stub(name, { slots: name === 'UiModal' ? ['head', 'footer'] : [] })]));

/** What is on the page still. Each goes after its test, also one that failed: a card that reads every few seconds would keep the file from ending. */
const onPage = new Set();

test.afterEach(() => onPage.forEach((unmount) => unmount()));

/** A component of `file` drawn over `deps`; `cut` leaves out what a test has no use for. */
async function draw(file, deps, props, cut = (component) => component) {
  const held = {};
  const component = cut(compile(file, deps));
  const page = mount(() => Vue.h(component, { ...props, ref: (vm) => {
    held.vm = vm || held.vm;
  } }));
  const unmount = () => {
    if (onPage.delete(unmount)) {
      page.unmount();
    }
  };

  onPage.add(unmount);
  await flush();

  return { ...page, vm: held.vm, unmount };
}

/** The connect sheet open on the GitHub browser session, a username and password typed. */
async function sheet(world) {
  const names = importsOf('components/connect/ConnectSheet.vue');
  const closed = [];
  const page = await draw('components/connect/ConnectSheet.vue', {
    ...Object.fromEntries(names.map((name) => [name, words[name] || (async() => null)])),
    ...drawn(names),
    NarrowMixin:        { data: () => ({ narrow: false }) },
    ask:                { data: () => ({ asking: null }) },
    askState:           { open: true, seq: 1 },
    connectContext:     () => ({ admin: false, settings: {} }),
    closeAsk:           (answer) => closed.push(answer),
    startPersonBrowser: await starter(world),
    githubSigninLogin:  (login, password) => world.signIn('login', login, password),
    githubSigninOtp:    (id, code) => world.signIn('otp', id, code),
  }, { connection: 'browser', options: {} });

  page.vm.values = { GITHUB_USERNAME: 'mona', GITHUB_PASSWORD: PASSWORD };
  await flush();
  const line = () => page.host.querySelector('[data-stub=UiResultLine]:last-of-type').textContent.trim();
  const press = async(what = 'the press ends') => {
    const pressed = page.vm.pick(page.vm.face.id);
    let over = false;

    Promise.resolve(pressed).then(() => {
      over = true;
    });
    await world.until(() => over && !page.vm.checking, what);
    await flush();
  };

  return { ...page, closed, line, press };
}

test('a member with no browser yet: Next starts it, says so, and github.com is asked once it answers', async(t) => {
  const world = person(t);
  const page = await sheet(world);

  page.vm.pick(page.vm.face.id);
  await world.until(() => world.count('POST /me/browser/start') === 1, 'the start');
  await flush();
  assert.match(page.line(), /^Starting your agents' browser…/);
  assert.equal(world.count('login'), 0);
  await world.until(() => world.count('login') === 1, 'the sign-in');
  assert.ok(Date.now() - world.startedAt >= 30_000, 'not while its pod runs and Chromium does not answer yet');
  await world.until(() => !page.vm.checking, 'the answer');
  await flush();
  assert.equal(page.line(), 'Incorrect username or password.', 'in GitHub\'s own words');
  assert.equal(world.count('POST /me/browser/start'), 1);
  assert.deepEqual({ ...page.vm.values }, { GITHUB_USERNAME: 'mona', GITHUB_PASSWORD: PASSWORD }, 'and what was typed is still there');

  // Its browser went to rest: the same again.
  world.rest();
  await page.press();
  assert.equal(world.count('POST /me/browser/start'), 2);
  assert.equal(world.count('login'), 2);
  assert.equal(page.line(), 'Incorrect username or password.');
  page.unmount();
});

test('a browser that is up is not started or waited for, nor is the first administrator\'s', async(t) => {
  const world = person(t, { state: 'running', github: (login) => ({ state: 'done', user: login }) });
  const page = await sheet(world);

  await page.press();
  assert.equal(world.calls.join(', '), 'GET /me/browser, login');
  assert.equal(page.vm.saved, true);
  assert.equal(page.line(), 'Signed in to github.com as @mona.');
  page.unmount();
  t.mock.timers.reset();
  // Setup starts the shared one: this asks where it is, and no more, whatever state its pod is in.
  const admin = person(t, { adopted: true, github: (login) => ({ state: 'done', user: login }) });
  const theirs = await sheet(admin);

  await theirs.press();
  assert.equal(admin.calls.join(', '), 'GET /me/browser, login');
  theirs.unmount();
});

test('a start that does not come up says so and asks github.com nothing; one that fails once and comes up is waited for', async(t) => {
  for (const [pod, sentence] of [['failed', /did not start\. Try again/], ['no-room', /waiting for room on this Rancher\. Try again/]]) {
    const world = person(t, { podMs: Infinity, pod: () => pod });
    const page = await sheet(world);

    await page.press();
    assert.match(page.line(), sentence);
    assert.doesNotMatch(page.line(), /accept|password/);
    assert.equal(world.count('login'), 0);
    assert.equal(page.vm.values.GITHUB_PASSWORD, PASSWORD);
    page.unmount();
    t.mock.timers.reset();
  }
  // Slow is not failing: an image downloads for minutes, and dev-api says when that is too long. A failure in between passes.
  const slow = person(t, { podMs: 4 * 60_000, pod: (ms) => (ms > 100_000 && ms < 130_000 ? 'failed' : 'starting') });
  const page = await sheet(slow);

  await page.press();
  assert.equal(slow.count('login'), 1);
  page.unmount();
});

test('dev-api or the browser not answering is never called a refused password', async(t) => {
  for (const [name, down] of [['the look', 'GET /me/browser'], ['the start', 'POST /me/browser/start'], ['the sign-in', 'login']]) {
    const world = person(t, { away: (call) => call === down });
    const page = await sheet(world);

    await page.press();
    assert.equal(page.line(), NO_ANSWER, name);
    assert.equal(page.vm.values.GITHUB_PASSWORD, PASSWORD);
    page.unmount();
    t.mock.timers.reset();
  }
  // Chromium that never answers: the wait ends, and the sign-in says what it met.
  const world = person(t, { chromiumMs: Infinity });
  const page = await sheet(world);

  await page.press();
  assert.match(page.line(), /is not answering/);
  page.unmount();
});

test('a sheet closed while the browser starts types no password into it, and stops asking', async(t) => {
  const world = person(t);
  const page = await sheet(world);

  page.vm.pick(page.vm.face.id);
  await world.until(() => world.count('POST /me/browser/start') === 1, 'the start');
  page.unmount();
  const wait = Date.now() + 60_000;

  await world.until(() => Date.now() >= wait, 'a minute');
  assert.equal(world.count('login'), 0);
  assert.ok(world.count('GET /me/browser') <= 2, 'one look, and the one it had begun to wait for');
});

test('the code: one GitHub does not take is said on its own step, and GitHub Mobile asks for none', async(t) => {
  const answers = [{ state: 'otp', kind: 'app', id: 'a1' }, { state: 'otp', kind: 'app', id: 'a1', error: '' }, { state: 'otp', kind: 'app', id: 'a1', error: 'Two-factor authentication failed.' }, { state: 'done', user: 'mona' }];
  const given = [];
  const world = person(t, { state: 'running', github: (...what) => {
    given.push(what);

    return answers.shift();
  } });
  const page = await sheet(world);

  await page.press();
  assert.equal(page.vm.current.id, 'otp');
  assert.equal(page.vm.values.GITHUB_PASSWORD, '', 'taken, so not kept');
  page.vm.values = { ...page.vm.values, GITHUB_OTP: '123456' };
  await page.press();
  assert.equal(page.vm.current.id, 'otp', 'not on to a step there is not');
  assert.equal(page.line(), 'GitHub did not take that code.');
  await page.press();
  assert.equal(page.line(), 'Two-factor authentication failed.');
  await page.press();
  assert.equal(page.line(), 'Signed in to github.com as @mona.');
  assert.deepEqual(given.slice(1), Array(3).fill(['a1', '123456']));
  page.unmount();
  t.mock.timers.reset();

  const cut = await sheet(person(t, { state: 'running', away: (call) => call === 'otp', github: () => ({ state: 'otp', kind: 'app', id: 'a1' }) }));

  await cut.press();
  cut.vm.values = { ...cut.vm.values, GITHUB_OTP: '123456' };
  await cut.press();
  assert.equal(cut.line(), NO_ANSWER, 'dev-api away is no word on the code');
  assert.equal(cut.vm.values.GITHUB_OTP, '123456');
  cut.unmount();
  t.mock.timers.reset();

  const steps = [{ state: 'mobile', id: 'm1', number: '42' }, { state: 'mobile', id: 'm1', number: '42' }, { state: 'done', user: 'mona' }];
  const phone = await sheet(person(t, { state: 'running', github: () => steps.shift() }));

  await phone.press();
  assert.deepEqual([...phone.vm.shownFields], []);
  assert.match(phone.host.textContent, /Approve the sign-in in GitHub Mobile: 42, then press Sign in\./);
  await phone.press();
  assert.match(phone.line(), /^Not approved yet\./);
  await phone.press();
  assert.equal(phone.vm.saved, true);
  phone.unmount();
});

/** One of the two prompts, drawn over `world`. */
async function prompt(file, world, props) {
  const names = importsOf(file);

  return draw(file, {
    ...Object.fromEntries(names.map((name) => [name, async() => null])),
    ...drawn(names),
    CONNECTIONS:        words.CONNECTIONS,
    stamp:              String,
    startPersonBrowser: await starter(world),
  }, props);
}

test('the prompt an agent\'s ask opens waits for the browser, then shows its form, and says why when there is none', async(t) => {
  const world = person(t);
  const page = await prompt('components/GithubSignin.vue', world, { status: {} });

  await world.until(() => world.count('POST /me/browser/start') === 1, 'the start');
  await flush();
  assert.ok(page.host.querySelector('[data-testid=github-signin-starting]'));
  page.vm.login = 'mona';
  await world.until(() => !page.vm.browserStarting, 'the form');
  await flush();
  assert.ok(page.host.querySelector('[data-testid=github-signin-password]'));
  assert.ok(Date.now() - world.startedAt >= 30_000, 'once Chromium answers');
  assert.equal(page.vm.error, '');
  page.unmount();
  t.mock.timers.reset();

  const none = person(t, { podMs: Infinity, pod: () => 'failed' });
  const failed = await prompt('components/GithubSignin.vue', none, { status: {} });

  await none.until(() => failed.vm.error, 'the reason');
  await flush();
  assert.match(failed.vm.error, /did not start/);
  assert.ok(failed.host.querySelector('[data-testid=github-signin-password]'), 'no spinner for ever');
  failed.unmount();
  t.mock.timers.reset();

  // Up already: the form was there from the start, so the focus stays where the person is typing.
  let look;
  const up = person(t, { state: 'running', gate: new Promise((resolve) => {
    look = resolve;
  }) });
  const typing = await prompt('components/GithubSignin.vue', up, { status: {} });
  let moved = 0;

  typing.vm.$.proxy.focusFirst = () => moved++;
  look();
  await up.until(() => typing.vm.browserDesktopUrl, 'the look');
  assert.equal(moved, 0);
  assert.equal(up.count('POST /me/browser/start'), 0);
  typing.unmount();
});

test('the sign-in a hook asks for shows the browser\'s desktop once it is up, or why there is none', async(t) => {
  const world = person(t);
  const page = await prompt('components/SessionSigninModal.vue', world, { ask: { label: 'Example', url: 'https://example.com/login' } });

  await world.until(() => page.vm.starting, 'the start');
  await flush();
  assert.ok(page.host.querySelector('[data-testid=dev-session-signin-loading]'));
  await world.until(() => !page.vm.starting, 'the desktop');
  await flush();
  assert.match(page.host.querySelector('[data-testid=dev-session-signin-frame]').getAttribute('src'), /dev-u-mona\/services\/http:browser:3000\/proxy\/\?url=https/);
  page.unmount();
  t.mock.timers.reset();

  const down = await prompt('components/SessionSigninModal.vue', person(t, { away: () => true }), { ask: { label: 'Example' } });

  await flush();
  assert.match(down.host.querySelector('[data-testid=dev-session-signin-error]').textContent, /503/);
  down.unmount();
});

// ── V69: another administrator's Open browser was the first one's, signed in to GitHub as them ───────

/** What `window.open` was asked for from here on in this test. */
function opens(t) {
  const opened = [];
  const real = window.open;

  window.open = (url) => {
    opened.push(url);
  };
  t.after(() => {
    window.open = real;
  });

  return opened;
}

/** A gate that `open()` opens: dev-api has not answered until then. */
function gated() {
  const gate = {};

  gate.shut = new Promise((resolve) => {
    gate.open = resolve;
  });

  return gate;
}

/** Tools' Browser card as another administrator sees it, and as its contexts were read: setup's row is Ready, which is the shared one's. */
async function toolsCard(world, contexts) {
  const names = [...read('pages/Tools.vue').matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g));
  const page = await draw('pages/Tools.vue', {
    ...Object.fromEntries(names.map((name) => [name, () => ({})])),
    ...Object.fromEntries(names.filter((name) => /^(Ui|Page$|Section$|Stack$|Row$)/.test(name)).map((name) => [name, stub(name, { slots: name === 'Section' ? ['badges', 'actions'] : [] })])),
    ...session,
    ...messages,
    ...meRecord,
    CONNECTIONS:        words.CONNECTIONS,
    inject:             () => ({}),
    installState:       { admin: true, steps: [] },
    meNow:              { known: true, record: { owner: 'local---u-mona', userId: 'u-mona', agentPod: 'dev-u-mona/agent', adopted: world.adopted } },
    sharedBrowserRow:   () => ({ id: 'browser', status: 'ready', runningSince: NOW - 24 * 60 * 60_000 }),
    startPersonBrowser: await starter(world),
  }, {}, (Tools) => ({
    ...Tools, mounted: undefined, computed: { ...Tools.computed, tools: () => [{ kind: 'browser', label: 'Browser', what: '' }] },
  }));

  Object.assign(page.vm, { waited: true, browserContexts: contexts, browserContextsAt: Date.now() });
  await flush();
  const at = (id) => page.host.querySelector(`[data-testid=${ id }], [testid=${ id }]`);

  return {
    ...page,
    at,
    said:  () => at('tools-browser-said')?.textContent.trim() || '',
    press: () => {
      page.vm.browserPick('open');

      return flush(20);
    },
  };
}

test('Tools opens the browser dev-api names for this person, and nobody else\'s: not before the answer, nor when there is none', async(t) => {
  const opened = opens(t);
  const gate = gated();
  const own = await toolsCard(person(t, { state: 'running', gate: gate.shut }), { reachable: true });

  assert.equal(own.at('tools-browser-action').getAttribute('busy'), 'false');
  own.press();
  await flush();
  assert.deepEqual(opened, [], 'dev-api has not said yet');
  assert.equal(own.at('tools-browser-action').getAttribute('busy'), 'true');
  gate.open();
  await flush(20);
  assert.deepEqual(opened.splice(0), [DESKTOP], 'another administrator\'s own');
  assert.equal(own.said(), '');
  t.mock.timers.reset();

  const first = await toolsCard(person(t, { state: 'running', adopted: true }), { reachable: true });

  await first.press();
  assert.deepEqual(opened.splice(0), [SHARED], 'the first administrator\'s is the shared one');
  t.mock.timers.reset();

  const away = await toolsCard(person(t, { away: () => true }), { reachable: true });

  await away.press();
  await flush();
  assert.match(away.said(), /503/);
  assert.deepEqual(opened, []);
});

test('Open browser on Tools starts one that rests, says so, and is pressed again once it is up; one that does not start says why', async(t) => {
  const opened = opens(t);
  const world = person(t);
  const page = await toolsCard(world, { reachable: false, none: true });

  page.press();
  await world.until(() => world.count('POST /me/browser/start') === 1, 'the start');
  // Read while its pod starts: a browser that does not answer, by the shared one's row.
  Object.assign(page.vm, { browserContexts: { reachable: false }, browserContextsAt: Date.now() });
  await flush();
  assert.equal(page.said(), 'Your agents\' browser is starting. This takes about a minute.');
  assert.equal(page.at('tools-browser-state').textContent.trim(), 'Starting');
  assert.equal(page.at('tools-browser-action'), null);
  assert.equal(page.at('tools-browser-down'), null, 'and not that it does not answer');
  await world.until(() => /ready/.test(page.said()), 'the browser');
  await flush();
  assert.equal(page.said(), 'Your agents\' browser is ready. Press Open browser.');
  assert.deepEqual(opened, [], 'a tab this long after the press is blocked');
  await page.press();
  await flush();
  assert.deepEqual(opened.splice(0), [DESKTOP]);
  assert.equal(page.said(), '');
  t.mock.timers.reset();

  const none = person(t, { podMs: Infinity, pod: () => 'failed' });
  const failed = await toolsCard(none, { reachable: false });

  failed.press();
  await none.until(() => /did not start/.test(failed.said()), 'the reason');
  await flush();
  assert.deepEqual(opened, []);
  assert.equal(failed.at('tools-browser-down'), null, 'said once');
  assert.ok(failed.at('tools-browser-action'), 'and pressed again to try again');
});

test('the GitHub prompt offers to open the browser once dev-api says where this person\'s own is, and never another', async(t) => {
  const opened = opens(t);
  const offers = (page) => page.vm.caret.map((one) => one.id);
  const gate = gated();
  const world = person(t, { state: 'running', gate: gate.shut });
  const own = await prompt('components/GithubSignin.vue', world, { status: {} });

  assert.deepEqual(offers(own), [], 'dev-api has not said yet');
  gate.open();
  await world.until(() => offers(own).length, 'the answer');
  own.vm.openBrowser();
  assert.deepEqual(opened.splice(0), [DESKTOP], 'another administrator\'s own');
  own.unmount();
  t.mock.timers.reset();

  const first = await prompt('components/GithubSignin.vue', person(t, { adopted: true }), { status: {} });

  await flush(20);
  assert.deepEqual(offers(first), ['open']);
  first.vm.openBrowser();
  assert.deepEqual(opened, [SHARED]);
  first.unmount();
  t.mock.timers.reset();

  for (const what of [{ podMs: Infinity, pod: () => 'failed' }, { away: () => true }]) {
    const down = person(t, what);
    const page = await prompt('components/GithubSignin.vue', down, { status: {} });

    await down.until(() => page.vm.error, 'the reason');
    assert.deepEqual(offers(page), [], 'nothing to open, and the line says why');
    page.unmount();
    t.mock.timers.reset();
  }
});

test('the sign-in a hook asks for frames this person\'s own browser, and none before dev-api says where it is or when it did not start', async(t) => {
  const seen = (page) => ({
    frame: page.host.querySelector('[data-testid=dev-session-signin-frame]')?.getAttribute('src') || '',
    waits: !!page.host.querySelector('[data-testid=dev-session-signin-loading]'),
    tab:   page.host.querySelector('[data-testid=dev-session-signin-open-tab]').getAttribute('disabled') === 'false',
  });
  const gate = gated();
  const world = person(t, { state: 'running', gate: gate.shut });
  const own = await prompt('components/SessionSigninModal.vue', world, { ask: { label: 'Example' } });

  assert.deepEqual(seen(own), { frame: '', waits: true, tab: false });
  gate.open();
  await world.until(() => !own.vm.starting, 'the answer');
  await flush();
  assert.deepEqual(seen(own), { frame: DESKTOP, waits: false, tab: true }, 'another administrator\'s own');
  own.unmount();
  t.mock.timers.reset();

  const first = await prompt('components/SessionSigninModal.vue', person(t, { adopted: true }), { ask: { label: 'Example' } });

  await flush(20);
  assert.equal(seen(first).frame, SHARED);
  first.unmount();
  t.mock.timers.reset();

  for (const what of [{ podMs: Infinity, pod: () => 'failed' }, { away: () => true }]) {
    const down = person(t, what);
    const page = await prompt('components/SessionSigninModal.vue', down, { ask: { label: 'Example' } });

    await down.until(() => page.vm.error, 'the reason');
    await flush();
    assert.deepEqual(seen(page), { frame: '', waits: false, tab: false });
    page.unmount();
    t.mock.timers.reset();
  }
});
