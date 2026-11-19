/**
 * Signing the shared browser in to GitHub from the dashboard's prompt (2026-11-19).
 *
 * The prompt used to send the person to the shared browser's desktop to sign in by hand. Now it asks for
 * the username and password, and then the one-time code, and dev-api does the signing in: GitHub's own
 * login form, typed into a tab of the shared browser. The attempt is made in a context of its own, a
 * clean jar with only the browser's device cookie copied in (so GitHub does not take it for a new
 * device), so a wrong password or an abandoned code never touches the session everybody is using; only a
 * sign-in GitHub accepted is copied into the default context, and from there into every workspace's.
 *
 * The password is typed into the page and forgotten: it is never written down, logged or answered back.
 * One sign-in at a time, kept ten minutes for its code; every failure comes back as `{ state: 'error',
 * error }` for the prompt to show, and every step that waits gives up after thirty seconds.
 *
 * Over raw CDP, as the upload is: `connect(wsUrl)` is dev-api's cdpSession, `base()` the browser's
 * address by IP. A module of its own so it can be run against a real browser before it ships.
 */
import { githubCookieParams } from './browser-contexts.mjs';

/** How long a started sign-in waits for its code before it is thrown away. */
export const GITHUB_LOGIN_TTL_MS = 10 * 60_000;

/** The longest one step (the page loading, a submit landing) is waited for. */
export const GITHUB_LOGIN_STEP_MS = 30_000;

/**
 * What the sign-in page is showing, read in the page. `marked` is whether this is still the document an
 * action was taken on (the mark goes with it when GitHub answers with a new page).
 */
export const GITHUB_LOGIN_SNAPSHOT = () => {
  const visible = (el) => !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const flash = [...document.querySelectorAll('.flash-error, .js-flash-alert, #js-flash-container [role="alert"], .flash-full.flash-error')]
    .filter(visible)
    .map((el) => el.textContent.replace(/\s+/g, ' ').trim())
    .find(Boolean) || '';
  const otp = [...document.querySelectorAll('#app_totp, #sms_totp, #otp, input[autocomplete="one-time-code"], input[name="app_otp"], input[name="sms_otp"], input[name="otp"]')].find(visible);
  const number = [...document.querySelectorAll('h1, h2, h3, .h1, .h2, .f0, .f00-light, [class*="number"], [data-target*="umber"]')]
    .map((el) => el.textContent.trim())
    .find((text) => /^\d{2,3}$/.test(text)) || '';

  return {
    url:       location.href,
    path:      location.pathname,
    ready:     document.readyState,
    title:     document.title,
    user:      document.querySelector('meta[name="user-login"]')?.content || '',
    loginForm: !!document.querySelector('#login_field'),
    flash,
    otp:       otp ? (otp.id ? `#${ otp.id }` : `input[name="${ otp.name }"]`) : '',
    number,
    captcha:   !!document.querySelector('iframe[src*="octocaptcha"], #captcha-container-nux, [data-captcha-target]'),
    marked:    !!window.__devGithubLogin,
  };
};

/**
 * What a snapshot of the sign-in means: `done` (with who), `otp` (a code to type: `app`, `sms`, or
 * `device` for the code GitHub emails a browser it does not know), `mobile` (approve on GitHub Mobile,
 * with the number to match), `webauthn` (a security key or passkey, which nothing here can give), or
 * `error` with GitHub's own words where it said any.
 */
export function githubLoginClassify(s) {
  if (!s) {
    return { state: 'error', error: 'The sign-in page could not be read.' };
  }
  if (s.user) {
    return { state: 'done', user: s.user };
  }
  if (s.captcha) {
    return { state: 'error', error: 'GitHub wants a captcha solved for this sign-in, which only a person can do: open the GitHub browser and sign in there.' };
  }
  const p = String(s.path || '');

  if (/^\/sessions\/verified-device/.test(p)) {
    return { state: 'otp', kind: 'device', error: s.flash || '' };
  }
  if (/^\/sessions\/two-factor\/mobile/.test(p)) {
    return { state: 'mobile', number: s.number || '', error: s.flash || '' };
  }
  if (/^\/sessions\/two-factor/.test(p) && s.otp) {
    return { state: 'otp', kind: /\/sms/.test(p) ? 'sms' : 'app', error: s.flash || '' };
  }
  if (/^\/sessions\/two-factor/.test(p)) {
    return { state: 'webauthn', error: s.flash || '' };
  }
  if (s.flash) {
    return { state: 'error', error: s.flash };
  }
  if (s.loginForm) {
    return { state: 'error', error: 'GitHub showed the sign-in form again without saying why.' };
  }

  return { state: 'error', error: `GitHub ended the sign-in on ${ s.url || 'a page' }${ s.title ? ` ("${ s.title }")` : '' }, which this does not know.` };
}

/** The two-factor pages to try, in order, when the account's first choice is one a person cannot type here. */
const GITHUB_LOGIN_LADDER = {
  webauthn: ['app', 'sms', 'mobile'],
  mobile:   ['app'],
};

/**
 * The sign-in, driven: `start({ login, password })`, then `otp({ id, code })` until it is done (an empty
 * code asks again how a GitHub Mobile approval is going), or `cancel()`. `onSignedIn({ cookies, user })`
 * is called once the session is in the default context.
 */
export function githubLoginDriver({
  base, connect, onSignedIn = async() => {}, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  stepMs = GITHUB_LOGIN_STEP_MS, ttlMs = GITHUB_LOGIN_TTL_MS,
}) {
  let current = null;

  async function evaluate(page, fn, arg) {
    const result = await page.send('Runtime.evaluate', {
      expression:    `(${ fn.toString() })(${ arg === undefined ? '' : JSON.stringify(arg) })`,
      awaitPromise:  true,
      returnByValue: true,
    });

    if (result?.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'The sign-in page threw.');
    }

    return result?.result?.value;
  }

  const snapshot = (page) => evaluate(page, GITHUB_LOGIN_SNAPSHOT).catch(() => null);
  const mark = (page) => evaluate(page, () => {
    window.__devGithubLogin = true;
  });

  /** Until `done(snapshot)`, or the step's time is up (null). */
  async function waitFor(page, done) {
    const until = Date.now() + stepMs;

    while (Date.now() < until) {
      const s = await snapshot(page);

      if (s && s.ready === 'complete' && done(s)) {
        return s;
      }
      await sleep(400);
    }

    return null;
  }

  /** After an action: GitHub's answer, a new page, or a new error on this one. */
  async function settle(page, before) {
    const s = await waitFor(page, (now) => !now.marked || (now.flash && now.flash !== before?.flash));

    return s || { ...(await snapshot(page)), timedOut: true };
  }

  async function type(page, selector, text) {
    const found = await evaluate(page, (sel) => {
      const el = document.querySelector(sel);

      if (!el) {
        return false;
      }
      el.focus();
      el.select?.();

      return true;
    }, selector);

    if (!found) {
      throw new Error(`GitHub's sign-in page has no ${ selector } where this expected one; open the GitHub browser and sign in there.`);
    }
    await page.send('Input.insertText', { text });
  }

  async function submit(page, selector) {
    const sent = await evaluate(page, (sel) => {
      const form = document.querySelector(sel)?.closest('form');

      if (!form) {
        return false;
      }
      const button = form.querySelector('[type="submit"]');

      button ? button.click() : form.requestSubmit();

      return true;
    }, selector);

    if (!sent) {
      throw new Error('GitHub\'s sign-in form could not be sent.');
    }
  }

  async function open() {
    const origin = await base();
    const info = await fetch(`${ origin }/json/version`, { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);

    if (!info?.webSocketDebuggerUrl) {
      throw new Error('The shared browser is not answering, so nothing could sign it in.');
    }
    const browser = connect(info.webSocketDebuggerUrl);
    const { browserContextId } = await browser.send('Target.createBrowserContext', {});
    const login = {
      id: globalThis.crypto.randomUUID(), browser, contextId: browserContextId, at: new Date().toISOString(), kind: '',
    };

    current = login;
    login.timer = setTimeout(() => end(login).catch(() => {}), ttlMs);
    login.timer.unref?.();

    // The browser's device cookie, not its session: a sign-in from a browser GitHub knows.
    const { cookies } = await browser.send('Storage.getCookies', {});
    const device = githubCookieParams(cookies, { session: false });

    if (device.length) {
      await browser.send('Storage.setCookies', { cookies: device, browserContextId });
    }
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });

    login.page = connect(`${ origin.replace(/^http/, 'ws') }/devtools/page/${ targetId }`);
    await login.page.send('Page.enable');
    await login.page.send('Runtime.enable');
    await login.page.send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
    });

    return login;
  }

  /** The attempt thrown away: its tab and its context, and nothing else. */
  async function end(login = current) {
    if (!login) {
      return;
    }
    if (current === login) {
      current = null;
    }
    clearTimeout(login.timer);
    login.page?.close?.();
    await login.browser.send('Target.disposeBrowserContext', { browserContextId: login.contextId }).catch(() => {});
    login.browser.close?.();
  }

  /** GitHub accepted it: its session into the default context, then the attempt's context gone. */
  async function finish(login, user) {
    const { cookies } = await login.browser.send('Storage.getCookies', { browserContextId: login.contextId });
    const github = githubCookieParams(cookies, { session: true });

    if (!github.some((c) => c.name === 'user_session')) {
      throw new Error('GitHub said it signed in, but left no session to keep.');
    }
    await login.browser.send('Storage.setCookies', { cookies: github });
    await end(login);
    await onSignedIn({ cookies: github, user });

    return { state: 'done', user };
  }

  /**
   * Where it stands after the password or a code: done, a code wanted (the attempt kept), or over. Only
   * right after the password does it go looking for a two-factor page a code can be typed into (`ladder`):
   * asked again while GitHub Mobile waits, it must not navigate away from the approval.
   */
  async function outcome(login, s, { keepOnCode = false, ladder = false } = {}) {
    let verdict = githubLoginClassify(s);
    let seen = s;

    for (const step of (ladder && GITHUB_LOGIN_LADDER[verdict.state]) || []) {
      await mark(login.page).catch(() => {});
      await login.page.send('Page.navigate', { url: `https://github.com/sessions/two-factor/${ step }` });
      seen = await settle(login.page, seen);
      const next = githubLoginClassify(seen);

      if (next.state === 'otp' || next.state === 'done' || next.state === 'mobile') {
        verdict = next;
        break;
      }
    }

    if (verdict.state === 'done') {
      return finish(login, verdict.user);
    }
    if (verdict.state === 'otp' || verdict.state === 'mobile') {
      login.kind = verdict.state === 'mobile' ? 'mobile' : verdict.kind;

      return {
        state: verdict.state, kind: login.kind, number: verdict.number || '', id: login.id, error: verdict.error || '',
      };
    }
    if (keepOnCode && seen?.otp) {
      return {
        state: 'otp', kind: login.kind, id: login.id, error: verdict.error || 'GitHub did not take that code.',
      };
    }
    await end(login);

    return {
      state: 'error',
      error: verdict.state === 'webauthn' ? 'GitHub asks this account for a security key or passkey, which cannot be given from here. Open the GitHub browser and sign in there.' : verdict.error,
    };
  }

  const failed = async(login, e) => {
    await end(login).catch(() => {});

    return { state: 'error', error: String(e?.message || e).slice(0, 300) };
  };

  return {
    /** The attempt being made, without anything secret: what the prompt shows when it opens again. */
    current() {
      return current ? { id: current.id, kind: current.kind, at: current.at } : null;
    },

    async start({ login: who, password } = {}) {
      const name = String(who || '').trim();
      const secret = String(password || '');

      if (!name || !secret) {
        return { state: 'error', error: 'Both a username (or email) and a password are needed.' };
      }
      await end();
      let login = null;

      try {
        login = await open();
        await login.page.send('Page.navigate', { url: 'https://github.com/login' });
        const form = await waitFor(login.page, (s) => s.loginForm || !!s.user);

        if (!form) {
          throw new Error('GitHub\'s sign-in page did not load in thirty seconds.');
        }
        await type(login.page, '#login_field', name);
        await type(login.page, '#password', secret);
        await mark(login.page);
        await submit(login.page, '#password');

        return await outcome(login, await settle(login.page, form), { ladder: true });
      } catch (e) {
        return failed(login, e);
      }
    },

    async otp({ id, code } = {}) {
      const login = current;

      if (!login || login.id !== id) {
        return { state: 'error', error: 'That sign-in is over (a code is waited for ten minutes); start again.' };
      }
      try {
        const before = await snapshot(login.page);
        const digits = String(code || '').replace(/\s+/g, '');

        // GitHub Mobile, or a code not given: how it stands now, without typing anything.
        if (!digits || !before?.otp) {
          return await outcome(login, before, { keepOnCode: true });
        }
        await mark(login.page);
        await type(login.page, before.otp, digits);
        // The authenticator's field sends itself at six digits; anything else is sent by its button.
        await sleep(1500);
        if ((await snapshot(login.page))?.marked) {
          await submit(login.page, before.otp);
        }

        return await outcome(login, await settle(login.page, before), { keepOnCode: true });
      } catch (e) {
        return failed(login, e);
      }
    },

    async cancel() {
      await end();

      return { state: 'cancelled' };
    },
  };
}
