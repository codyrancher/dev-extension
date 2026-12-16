// Rancher's "Log in again to continue." page with a session Rancher still answers for (login-landing.mjs,
// login-landing.ts). A GitHub sign-in leaves that page in history right under the first page after it, and the page
// says "Log in again" from its `?timed-out` alone, so a Back onto it read as a logout: on 2026-12-16 a phone signed in
// five times in four hours and no session had ended. The page now asks Rancher once and goes back into the tab when
// Rancher answers for the session, and only then: not on any other login page, not on a refused or unanswered
// session, and not twice within LOGIN_STALE_GAP_MS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LOGIN_STALE_GAP_MS, LOGIN_STALE_KEY, installStaleLoginReturn, loginSessionLive, loginStaleReturn, loginTimedOutOnly,
} from '../login-landing.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const LOGIN = '/dashboard/auth/login';
const LIVE = { status: 200, cattleAuth: 'true' };
const BACK = '/dev/c/_/workspaces/lte-issue-1';
const NOW = Date.parse('2026-12-16T21:28:00Z');
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('only Rancher\'s timed-out login page, and nothing else on it', () => {
  assert.equal(loginTimedOutOnly(LOGIN, '?timed-out'), true);
  assert.equal(loginTimedOutOnly(`${ LOGIN }/`, '?timed-out'), true);
  assert.equal(loginTimedOutOnly('/auth/login', 'timed-out'), true, 'a router path, without the base');
  assert.equal(loginTimedOutOnly(LOGIN, '?logged-out'), false, 'the person logged out');
  assert.equal(loginTimedOutOnly(LOGIN, '?logged-out&is-session-idle'), false);
  assert.equal(loginTimedOutOnly(LOGIN, '?timed-out&is-sso'), false, 'anything more is Rancher saying something else');
  assert.equal(loginTimedOutOnly(LOGIN, '?timed-out&is-slo'), false);
  assert.equal(loginTimedOutOnly(LOGIN, '?err=Unauthorized'), false);
  assert.equal(loginTimedOutOnly(LOGIN, ''), false, 'the plain login page');
  assert.equal(loginTimedOutOnly('/dashboard/auth/verify', '?timed-out'), false);
  assert.equal(loginTimedOutOnly('/dashboard/auth/logout', '?timed-out'), false);
  assert.equal(loginTimedOutOnly('/dashboard/dev/c/_/home', '?timed-out'), false);
  assert.equal(loginTimedOutOnly('/dashboard/auth/login-other', '?timed-out'), false);
});

test('a session is live only when Rancher itself answers 200 with X-Api-Cattle-Auth true', () => {
  assert.equal(loginSessionLive(LIVE), true);
  assert.equal(loginSessionLive({ status: 200, cattleAuth: 'True ' }), true);
  assert.equal(loginSessionLive({ status: 200, cattleAuth: 'false' }), false);
  assert.equal(loginSessionLive({ status: 200, cattleAuth: '' }), false, 'no header is no answer');
  assert.equal(loginSessionLive({ status: 401, cattleAuth: 'false' }), false);
  assert.equal(loginSessionLive({ status: 401, cattleAuth: 'true' }), false);
  assert.equal(loginSessionLive({ status: 500, cattleAuth: 'true' }), false);
  assert.equal(loginSessionLive({ status: 0, cattleAuth: '' }), false, 'no answer at all');
  assert.equal(loginSessionLive(null), false);
});

test('where a stale login page goes: the tab\'s page, else Rancher\'s dispatcher, and nowhere on a dead session', () => {
  const at = { pathname: LOGIN, search: '?timed-out', now: NOW };

  assert.deepEqual(loginStaleReturn({ ...at, answer: LIVE, back: BACK }), { path: BACK });
  assert.deepEqual(loginStaleReturn({ ...at, answer: LIVE, back: '' }), { index: true }, 'no page kept');
  assert.deepEqual(loginStaleReturn({ ...at, answer: LIVE, back: '/dev/c/_/home' }), { index: true }, 'the landing is no page');
  assert.deepEqual(loginStaleReturn({ ...at, answer: LIVE, back: '/c/local/explorer' }), { index: true }, 'not a Workbench page');
  assert.equal(loginStaleReturn({ ...at, answer: { status: 401, cattleAuth: 'false' }, back: BACK }), null, 'a dead session stays');
  assert.equal(loginStaleReturn({ ...at, answer: { status: 200, cattleAuth: 'false' }, back: BACK }), null);
  assert.equal(loginStaleReturn({ ...at, answer: null, back: BACK }), null, 'no answer stays');
  assert.equal(loginStaleReturn({ ...at, search: '?logged-out', answer: LIVE, back: BACK }), null, 'a logout stays');
  assert.equal(loginStaleReturn({ ...at, pathname: '/dashboard/dev/c/_/home', answer: LIVE, back: BACK }), null, 'the tab left the login page');
});

test('a second return within the gap stays on the login page, and one after it goes', () => {
  const at = {
    pathname: LOGIN, search: '?timed-out', answer: LIVE, back: BACK,
  };

  assert.equal(LOGIN_STALE_GAP_MS, 30_000);
  assert.equal(loginStaleReturn({ ...at, last: NOW - 1, now: NOW }), null);
  assert.equal(loginStaleReturn({ ...at, last: NOW - LOGIN_STALE_GAP_MS + 1, now: NOW }), null);
  assert.deepEqual(loginStaleReturn({ ...at, last: NOW - LOGIN_STALE_GAP_MS, now: NOW }), { path: BACK });
  assert.deepEqual(loginStaleReturn({ ...at, last: 0, now: NOW }), { path: BACK }, 'never before');
});

/** The shell's router as far as these hooks use it, and the page around them. */
function rig({ answers = [LIVE], location = { pathname: LOGIN, search: '?timed-out' }, back = BACK } = {}) {
  const after = [];
  const shown = [];
  const went = [];
  const asked = [];
  const off = [];
  let last = 0;
  const router = {
    afterEach(fn) {
      after.push(fn);

      return () => off.push('afterEach');
    },
    resolve(where) {
      const known = where === '/' || /^\/dev\/c\/[^/]+\//.test(where);

      return { matched: known ? [{}] : [], href: `/dashboard${ where }` };
    },
  };
  const env = {
    location: () => ({ ...location }),
    answer:   () => {
      const next = answers.length > 1 ? answers.shift() : answers[0];

      asked.push(next);

      return typeof next === 'function' ? next() : Promise.resolve(next);
    },
    back:   () => back,
    last:   () => last,
    note:   (ms) => {
      last = ms;
    },
    now:    () => NOW,
    go:     (href) => went.push(href),
    onShow: (fn) => {
      shown.push(fn);

      return () => off.push('pageshow');
    },
  };

  return {
    router, env, after, shown, went, asked, off, location,
    set back(value) {
      back = value;
    },
  };
}

test('on the timed-out page with a live session the tab goes back to its page, once, replacing the login page', async() => {
  const r = rig();
  const offs = installStaleLoginReturn(r.router, r.env);

  await settle();
  assert.deepEqual(r.went, [`/dashboard${ BACK }`]);
  assert.equal(r.asked.length, 1, 'asked once, as the hooks went on');
  assert.equal(offs.length, 2);
  offs.forEach((fn) => fn());
  assert.deepEqual(r.off.sort(), ['afterEach', 'pageshow'], 'both hooks come off');
});

test('a dead or unanswered session stays on the login page', async() => {
  for (const answer of [{ status: 401, cattleAuth: 'false' }, { status: 200, cattleAuth: 'false' }, () => Promise.reject(new Error('offline'))]) {
    const r = rig({ answers: [answer] });

    installStaleLoginReturn(r.router, r.env);
    await settle();
    assert.deepEqual(r.went, [], `stays: ${ typeof answer === 'function' ? 'no answer' : JSON.stringify(answer) }`);
  }
});

test('nothing is asked anywhere but the timed-out login page', async() => {
  for (const location of [{ pathname: '/dashboard/dev/c/_/home', search: '' }, { pathname: LOGIN, search: '?logged-out' }, { pathname: LOGIN, search: '' }]) {
    const r = rig({ location });

    installStaleLoginReturn(r.router, r.env);
    await settle();
    assert.deepEqual(r.asked, [], `not asked on ${ location.pathname }${ location.search }`);
    assert.deepEqual(r.went, []);
  }
});

test('a press of Log in before Rancher answers wins', async() => {
  let answer;
  const r = rig({ answers: [() => new Promise((resolve) => {
    answer = resolve;
  })] });

  installStaleLoginReturn(r.router, r.env);
  await settle();
  r.location.pathname = '/dashboard/auth/verify';
  r.location.search = '?code=x';
  answer(LIVE);
  await settle();
  assert.deepEqual(r.went, []);
});

test('it asks on each navigation to the login page and on a page restored from the back/forward cache, one question at a time', async() => {
  const r = rig({ answers: [{ status: 401, cattleAuth: 'false' }] });

  installStaleLoginReturn(r.router, r.env);
  await settle();
  assert.equal(r.asked.length, 1);

  r.after.forEach((fn) => fn({ name: 'dev-c-cluster-home' }, {}, undefined));
  await settle();
  assert.equal(r.asked.length, 1, 'another page is not asked about');
  r.after.forEach((fn) => fn({ name: 'auth-login' }, {}, new Error('aborted')));
  await settle();
  assert.equal(r.asked.length, 1, 'a navigation that failed is not asked about');
  r.after.forEach((fn) => fn({ name: 'auth-login' }, {}, undefined));
  await settle();
  assert.equal(r.asked.length, 2, 'the router went to the login page');
  r.shown.forEach((fn) => fn());
  await settle();
  assert.equal(r.asked.length, 3, 'the page came back from the cache');

  let answer;
  const slow = rig({ answers: [() => new Promise((resolve) => {
    answer = resolve;
  })] });

  installStaleLoginReturn(slow.router, slow.env);
  slow.after.forEach((fn) => fn({ name: 'auth-login' }, {}, undefined));
  slow.shown.forEach((fn) => fn());
  await settle();
  assert.equal(slow.asked.length, 1, 'one question while one is out');
  answer(LIVE);
  await settle();
  assert.deepEqual(slow.went, [`/dashboard${ BACK }`], 'and one return');
});

test('a second stale page within the gap stays, so a session refused on the next load never loops', async() => {
  const r = rig();

  installStaleLoginReturn(r.router, r.env);
  await settle();
  assert.equal(r.went.length, 1);
  r.after.forEach((fn) => fn({ name: 'auth-login' }, {}, undefined));
  await settle();
  assert.equal(r.went.length, 1, 'the return was noted, and the next one within the gap stays');
});

test('no Workbench page kept, or one the router does not know: Rancher\'s dispatcher', async() => {
  for (const back of ['', '/dev/c/_/home', '/c/local/explorer']) {
    const r = rig({ back });

    installStaleLoginReturn(r.router, r.env);
    await settle();
    assert.deepEqual(r.went, ['/dashboard/'], `back: ${ back || 'none' }`);
  }
  const r = rig({ back: '/dev/c/_/workspaces/x' });

  r.router.resolve = (where) => ({ matched: where === '/' ? [{}] : [], href: `/dashboard${ where }` });
  installStaleLoginReturn(r.router, r.env);
  await settle();
  assert.deepEqual(r.went, [], 'a kept page the router cannot resolve goes nowhere');
});

test('the page asks Rancher plainly, keeps the gap in the tab, replaces the login page, and listens for the cache', () => {
  const ts = source('login-landing.ts');

  assert.match(ts, /unhook\.push\(\.\.\.installStaleLoginReturn\(router, \{/, 'started with the login landing, and stopped with it');
  assert.match(ts, /await fetch\('\/v3\/users\?me=true', \{ credentials: 'same-origin', cache: 'no-store'/, 'Rancher\'s own answer, not the store\'s, which logs out on a 401');
  assert.match(ts, /status: res\.status, cattleAuth: String\(res\.headers\.get\('x-api-cattle-auth'\) \|\| ''\)/);
  assert.match(ts, /go:\s+\(href: string\) => window\.location\.replace\(href\)/, 'replaced, so Back never comes to the login page again');
  assert.match(ts, /if \(event\.persisted\) \{\n\s+fn\(\);/);
  assert.match(ts, /window\.addEventListener\('pageshow', listener\);/);
  assert.match(ts, /tabStore\(\)\?\.getItem\(LOGIN_STALE_KEY\)/);
  assert.match(ts, /tabStore\(\)\?\.setItem\(LOGIN_STALE_KEY, String\(at\)\)/);
  assert.equal(LOGIN_STALE_KEY, 'dev.login.stale');
});
