// A person's own browser is up before a sign-in is typed into it (V38, 2026-12-28). A member with no browser yet, or one
// at rest, pressed Next in the connect sheet and read that github.com did not accept their password: github.com was never
// asked, and nothing started the browser. The connect sheet and the two prompts now share browser-start.ts, run here
// over a made-up dev-api, the clock turned by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';

import * as words from '../connections.mjs';
import { INSTALL_BROWSER_ANSWER_MS } from '../install-messages.mjs';
import { meRecordAdopted } from '../me-record.mjs';
import { compile, mount, stub, flush, read, Vue } from './sfc-mount-rig.mjs';

const NOW = Date.parse('2027-01-10T12:00:00Z');
const DESKTOP = '/api/v1/namespaces/dev-u-mona/services/http:browser:3000/proxy/';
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
      return { adopted, desktopUrl: DESKTOP, state: browserState(), since: world.startedAt ? new Date(world.startedAt).toISOString() : '' };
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

/** browser-start.ts over `world`; `me` is GET /me's record. */
async function starter(world, me = { owner: 'local---u-mona', userId: 'u-mona', adopted: false }) {
  const js = ts.transpileModule(read('browser-start.ts'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import\s*(\{[^}]*\})\s*from\s*'([^']+)';$/gm, 'const $1 = globalThis.__browserStart["$2"];');

  assert.doesNotMatch(js, /^import\b/m);
  globalThis.__browserStart = {
    './api':                  { devFetch: world.devFetch, DEV_API: 'DEV', meNow: { record: me, known: true } },
    './github-signin':        { GITHUB_SIGNIN_PATH: '/github/signin' },
    './install-messages.mjs': { INSTALL_BROWSER_ANSWER_MS },
    './me-record.mjs':        { meRecordAdopted },
  };
  loads++;

  return (await import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// load ${ loads }\n`).toString('base64') }`)).startPersonBrowser;
}

const importsOf = (file) => [...read(file).split('</script>')[0].matchAll(/import \{([^}]*)\} from/g)].flatMap((m) => m[1].split(',').map((n) => n.trim()).filter(Boolean));
const drawn = (names) => Object.fromEntries(names.filter((name) => /^(Ui|Stack$|Row$|Grid$|Box$)/.test(name)).map((name) => [name, stub(name, { slots: name === 'UiModal' ? ['footer'] : [] })]));

/** A component of `file` drawn over `deps`. */
async function draw(file, deps, props) {
  const held = {};
  const component = compile(file, deps);
  const page = mount(() => Vue.h(component, { ...props, ref: (vm) => {
    held.vm = vm || held.vm;
  } }));

  await flush();

  return { ...page, vm: held.vm };
}

/** The connect sheet open on the GitHub browser session, a username and password typed. */
async function sheet(world, me) {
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
    startPersonBrowser: await starter(world, me),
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
  const admin = person(t, { state: 'running', away: () => true });
  const theirs = await sheet(admin, { owner: 'local---u-mona', userId: 'u-mona', agentPod: 'dev-agents/agent', adopted: true });

  await theirs.press();
  assert.equal(admin.calls.join(', '), 'login');
  assert.equal(theirs.line(), NO_ANSWER, 'and with dev-api away an administrator reads no word on the password either');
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
    globalBrowserUrl:   () => '/shared-browser/',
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
  assert.equal(page.vm.browserDesktopUrl, DESKTOP, 'its own desktop, not the shared one, from the first look');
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
