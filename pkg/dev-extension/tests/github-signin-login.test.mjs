// The GitHub sign-in made from the prompt (2026-11-19): the username and password, then the one-time code,
// typed by dev-api into GitHub's own form in a context of its own (github-login.mjs), with every failure
// shown in the prompt. Driven here against a fake browser that plays GitHub's pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { githubLoginDriver, githubLoginClassify } from '../dev-api/github-login.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/**
 * A browser playing GitHub: `account` is what the person has - a password, a code, and which second
 * factor GitHub asks for first (`app`, `mobile`, `webauthn`) and which others it has.
 */
function fakeBrowser(account) {
  const jar = {
    default:  [{ name: '_device_id', value: 'D', domain: 'github.com', path: '/' }, { name: 'logged_in', value: 'no', domain: '.github.com', path: '/' }],
    contexts: {},
  };
  const typed = [];
  let n = 0;

  const signedIn = (state) => {
    state.user = 'person';
    state.path = '/';
    jar.contexts[state.ctx].push({ name: 'user_session', value: 'NEW', domain: 'github.com', path: '/' }, { name: 'logged_in', value: 'yes', domain: '.github.com', path: '/' });
  };
  const twoFactor = (state, kind) => {
    state.loginForm = false;
    state.flash = '';
    state.path = kind === 'device' ? '/sessions/verified-device' : `/sessions/two-factor${ kind === 'default' ? '' : `/${ kind }` }`;
    state.otp = ['app', 'sms', 'device'].includes(kind) ? (kind === 'app' ? '#app_totp' : kind === 'sms' ? '#sms_totp' : '#otp') : '';
    state.number = kind === 'mobile' ? '42' : '';
  };

  function page(ctx) {
    const state = {
      ctx, path: '/blank', user: '', flash: '', otp: '', number: '', loginForm: false, marked: false, focused: '', fields: {},
    };

    return {
      state,
      close() {},
      async send(method, params = {}) {
        if (method === 'Page.navigate') {
          const p = new URL(params.url).pathname;

          state.marked = false;
          if (p === '/login') {
            Object.assign(state, { path: '/login', loginForm: true, flash: '' });
          } else if (p.startsWith('/sessions/two-factor/')) {
            const kind = p.split('/').pop();

            twoFactor(state, (account.has || []).includes(kind) ? kind : account.first);
          }

          return {};
        }
        if (method === 'Input.insertText') {
          typed.push(params.text);
          state.fields[state.focused] = params.text;

          return {};
        }
        if (method === 'Runtime.evaluate') {
          const e = params.expression;
          const arg = e.endsWith('()') ? undefined : JSON.parse(e.slice(e.lastIndexOf(')(') + 2, -1));

          if (e.includes('__devGithubLogin = true')) {
            state.marked = true;

            return { result: {} };
          }
          if (e.includes('el.focus()')) {
            state.focused = arg;

            return { result: { value: true } };
          }
          if (e.includes('requestSubmit')) {
            state.marked = false;
            if (state.path === '/login') {
              if (state.fields['#password'] === account.password) {
                account.first === 'none' ? signedIn(state) : twoFactor(state, account.first);
              } else {
                Object.assign(state, { path: '/session', flash: 'Incorrect username or password.' });
              }
            } else if (state.fields[state.otp] === account.code) {
              signedIn(state);
            } else {
              state.flash = 'Two-factor authentication failed.';
            }

            return { result: { value: true } };
          }
          if (e.includes('user-login')) {
            return {
              result: {
                value: {
                  url: `https://github.com${ state.path }`, path: state.path, ready: 'complete', title: '', user: state.user, loginForm: state.loginForm, flash: state.flash, otp: state.otp, number: state.number, captcha: false, marked: state.marked,
                },
              },
            };
          }
        }

        return {};
      },
    };
  }

  const pages = [];
  const browser = {
    close() {},
    async send(method, params = {}) {
      if (method === 'Target.createBrowserContext') {
        const id = `C${ ++n }`;

        jar.contexts[id] = [];

        return { browserContextId: id };
      }
      if (method === 'Target.disposeBrowserContext') {
        delete jar.contexts[params.browserContextId];

        return {};
      }
      if (method === 'Storage.getCookies') {
        return { cookies: params.browserContextId ? jar.contexts[params.browserContextId] || [] : jar.default };
      }
      if (method === 'Storage.setCookies') {
        const list = params.browserContextId ? jar.contexts[params.browserContextId] : jar.default;

        for (const c of params.cookies) {
          const at = list.findIndex((x) => x.name === c.name && x.domain === c.domain);

          at >= 0 ? list.splice(at, 1, c) : list.push(c);
        }

        return {};
      }
      if (method === 'Target.createTarget') {
        pages.push(page(params.browserContextId));

        return { targetId: `T${ pages.length }` };
      }

      return {};
    },
  };

  return {
    jar, typed, pages, connect: (ws) => (ws.includes('/devtools/page/') ? pages[pages.length - 1] : browser),
  };
}

async function drive(account, run) {
  const fake = fakeBrowser(account);
  const signedIn = [];
  const realFetch = globalThis.fetch;

  globalThis.fetch = async() => ({ ok: true, json: async() => ({ webSocketDebuggerUrl: 'ws://browser/devtools/browser/x' }) });
  try {
    const driver = githubLoginDriver({
      base: async() => 'http://10.0.0.1:9222', connect: fake.connect, onSignedIn: async(s) => signedIn.push(s), sleep: async() => {}, stepMs: 150,
    });

    await run(driver, fake, signedIn);
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('a wrong password is GitHub\'s own words, and the attempt is thrown away', () => drive({ password: 'right', first: 'app', code: '111111' }, async(driver, fake, signedIn) => {
  const answer = await driver.start({ login: 'person', password: 'wrong' });

  assert.deepEqual(answer, { state: 'error', error: 'Incorrect username or password.' });
  assert.equal(driver.current(), null);
  assert.deepEqual(Object.keys(fake.jar.contexts), [], 'its context disposed');
  assert.equal(signedIn.length, 0);
  assert.ok(!JSON.stringify(answer).includes('wrong'), 'the password is never answered back');
}));

test('password, then the authenticator\'s code: a wrong code is said and can be tried again, the right one signs the browser in', () => drive({ password: 'right', first: 'app', code: '111111' }, async(driver, fake, signedIn) => {
  const step = await driver.start({ login: 'person', password: 'right' });

  assert.equal(step.state, 'otp');
  assert.equal(step.kind, 'app');
  assert.ok(step.id);
  assert.deepEqual(fake.jar.contexts[Object.keys(fake.jar.contexts)[0]].map((c) => c.name), ['_device_id'], 'only the device cookie went in: a browser GitHub knows');

  const wrong = await driver.otp({ id: step.id, code: '000000' });

  assert.deepEqual([wrong.state, wrong.error], ['otp', 'Two-factor authentication failed.']);
  assert.ok(driver.current(), 'kept for another try');

  const done = await driver.otp({ id: step.id, code: '111 111' });

  assert.deepEqual(done, { state: 'done', user: 'person' });
  assert.equal(fake.jar.default.find((c) => c.name === 'user_session')?.value, 'NEW', 'the session is in the default context');
  assert.equal(fake.jar.default.find((c) => c.name === 'logged_in')?.value, 'yes');
  assert.equal(signedIn.length, 1);
  assert.deepEqual(Object.keys(fake.jar.contexts), [], 'and the attempt\'s context is gone');
  assert.deepEqual(fake.typed, ['person', 'right', '000000', '111111']);
}));

test('GitHub Mobile or a security key first: the authenticator\'s page is asked for when the account has one', () => drive({
  password: 'right', first: 'webauthn', has: ['app'], code: '222222',
}, async(driver) => {
  const step = await driver.start({ login: 'person', password: 'right' });

  assert.deepEqual([step.state, step.kind], ['otp', 'app']);
  assert.equal((await driver.otp({ id: step.id, code: '222222' })).state, 'done');
}));

test('GitHub Mobile alone: the number to match, and asking again waits on the approval without leaving its page', () => drive({
  password: 'right', first: 'mobile', has: [],
}, async(driver, fake) => {
  const step = await driver.start({ login: 'person', password: 'right' });

  assert.deepEqual([step.state, step.number], ['mobile', '42']);
  const again = await driver.otp({ id: step.id });

  assert.equal(again.state, 'mobile');
  assert.equal(fake.pages[0].state.path, '/sessions/two-factor/mobile');
}));

test('only a security key: said plainly, with the way round', () => drive({ password: 'right', first: 'webauthn', has: [] }, async(driver) => {
  const step = await driver.start({ login: 'person', password: 'right' });

  assert.equal(step.state, 'error');
  assert.match(step.error, /security key or passkey, which cannot be given from here\. Open the GitHub browser/);
}));

test('a code for an attempt that is over, and an empty form, are said rather than tried', () => drive({ password: 'right', first: 'app' }, async(driver) => {
  assert.match((await driver.otp({ id: 'old', code: '1' })).error, /That sign-in is over/);
  assert.match((await driver.start({ login: 'person' })).error, /Both a username/);
  assert.deepEqual(await driver.cancel(), { state: 'cancelled' });
}));

test('what each page means', () => {
  assert.deepEqual(githubLoginClassify({ path: '/sessions/verified-device', otp: '#otp' }), { state: 'otp', kind: 'device', error: '' });
  assert.deepEqual(githubLoginClassify({ path: '/sessions/two-factor/sms', otp: '#sms_totp' }), { state: 'otp', kind: 'sms', error: '' });
  assert.equal(githubLoginClassify({ path: '/login', captcha: true }).state, 'error');
  assert.equal(githubLoginClassify({ path: '/session', loginForm: true }).error, 'GitHub showed the sign-in form again without saying why.');
  assert.equal(githubLoginClassify(null).state, 'error');
});

test('the routes, the page\'s calls through the aggregator, and the prompt that drops the password once sent', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /\['POST', \/\^\\\/github\\\/signin\\\/login\$\/, async\(m, url, body, req\) => githubLoginFor\(await personHere\(req\)\)\.start\(body \|\| \{\}\), 'p:me'\],/);
  assert.match(server, /\['POST', \/\^\\\/github\\\/signin\\\/otp\$\/, async\(m, url, body, req\) => githubLoginFor\(await personHere\(req\)\)\.otp\(body \|\| \{\}\), 'p:me'\],/);
  assert.match(server, /onSignedIn: async\(\) => \{\n\s+await browserContextsGithubSync\(person\)[\s\S]*?await githubSigninWrite\(\[\], person\)/, 'signed in: every workspace\'s context, and the prompt closed everywhere');
  for (const route of ['login', 'otp', 'cancel', 'dismiss']) {
    assert.ok(uiAggDevApiAllowed('POST', `/github/signin/${ route }`), route);
  }

  const prompt = read('components/GithubSignin.vue');

  assert.match(prompt, /const password = this\.password;\n\n\s+\/\/ Sent once and gone from the form whatever happens next\.\n\s+this\.password = '';/);
  assert.match(prompt, /<UiSecretInput\n\s+v-model="password"/, 'the password is the one masked field (onboarding P3, S-1)');
  assert.match(prompt, /data-testid="github-signin-error"/);
  assert.match(prompt, /this\.poll = setTimeout\(\(\) => this\.run\(\(\) => githubSigninOtp\(this\.attempt\?\.id\)\), MOBILE_POLL_MS\);/);
});

// Onboarding P3 (S-1, S-7) replaced the password-manager naming: the password and the two-factor code are the
// masked UiSecretInput, marked data-secret, with autofill and the managers off, so nothing offers or shows them.
test('the password and the two-factor code are masked secret fields; the username stays a plain field', () => {
  const prompt = read('components/GithubSignin.vue');

  assert.match(prompt, /name="github-username"\n\s+type="text"\n\s+autocomplete="username"/);
  assert.match(prompt, /<UiSecretInput\n\s+v-model="password"\n\s+connection="browser"/);
  assert.match(prompt, /<UiSecretInput\n\s+v-model="code"\n\s+connection="browser"/);
  assert.doesNotMatch(prompt, /autocomplete="current-password"|autocomplete="one-time-code"|type="password"/);
  assert.doesNotMatch(prompt, /v-model:value="password"/, 'not LabeledInput');
});
