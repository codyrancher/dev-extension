// The session guard (session-guard.mjs, session-guard.ts): a Rancher session that ended logs out on the shell's own
// path, asked by one request through the shell's store; only Rancher refusing the tab's session makes it ask, never a
// credential refused behind Rancher; nothing before sign-in or on Rancher's /auth pages; one check at a time, none
// too soon after the last, and none again once one found the session ended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sessionGuard, sessionGuardActive, sessionGuardRefused,
  SESSION_GUARD_CHECK_URL, SESSION_GUARD_EVERY_MS, SESSION_GUARD_GAP_MS, SESSION_GUARD_REFUSED_GAP_MS,
} from '../session-guard.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const REPO = path.join(PKG, '..', '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const code = (rel) => read(rel).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');

/** A guard on a clock this test moves, whose check answers what `answers` says, one call at a time. */
function rig({ active = true, answers = [] } = {}) {
  let at = 1_000_000;
  const state = { active, calls: 0, release: [] };
  const guard = sessionGuard({
    now:    () => at,
    active: () => state.active,
    check:  () => {
      state.calls++;
      const answer = answers.shift() ?? 'ok';

      if (answer === 'hold') {
        return new Promise((resolve) => state.release.push(resolve));
      }
      if (answer === 'throw') {
        return Promise.reject(new Error('offline'));
      }

      return Promise.resolve(answer);
    },
  });

  return {
    guard, state, tick: (ms) => {
      at += ms;
    },
  };
}

test('a 401 is the session only when Rancher itself refused it: X-Api-Cattle-Auth false, and no service version', () => {
  // Rancher's own refusals, measured with a deleted token: /v3 and /v1 answer {"type":"error","status":"401"}, the
  // cluster proxy in front of dev-api and the aggregator a Status 401, all with X-Api-Cattle-Auth: false.
  assert.equal(sessionGuardRefused({ status: 401, cattleAuth: 'false' }), true);
  assert.equal(sessionGuardRefused({ status: '401', cattleAuth: ' False ' }), true, 'header and status as the wire has them');
  // A 401 that came from behind Rancher's proxy while the session is alive: GitHub, a registry, dev-api's own caller check.
  assert.equal(sessionGuardRefused({ status: 401, cattleAuth: 'true' }), false, 'a downstream credential');
  // agents-api's 401 through dev-api carries its version: dev-api's token, never the person's (pod-state.ts).
  assert.equal(sessionGuardRefused({ status: 401, cattleAuth: 'false', version: 3 }), false, 'a versioned 401');
  // Cross-origin (api.github.com) has no such header.
  assert.equal(sessionGuardRefused({ status: 401, cattleAuth: null }), false, 'no header');
  assert.equal(sessionGuardRefused({ status: 401 }), false);
  assert.equal(sessionGuardRefused({ status: 403, cattleAuth: 'false' }), false, 'a 403 is not a session that ended');
  assert.equal(sessionGuardRefused({ status: 200, cattleAuth: 'false' }), false);
  assert.equal(sessionGuardRefused(), false);
});

test('the guard is inert unless somebody is signed in, and on Rancher\'s /auth pages', () => {
  assert.equal(sessionGuardActive({ loggedIn: false, path: '/dev/c/_/my-work' }), false, 'the login page loads the bundle too');
  assert.equal(sessionGuardActive({ loggedIn: true, path: '/dev/c/_/my-work' }), true);
  assert.equal(sessionGuardActive({ loggedIn: true, path: '/c/local/explorer' }), true);
  for (const p of ['/auth/login', '/auth/logout', '/auth/verify', '/auth']) {
    assert.equal(sessionGuardActive({ loggedIn: true, path: p }), false, p);
  }
  // Rancher's Users & Authentication pages are signed-in pages under a cluster, not /auth.
  assert.equal(sessionGuardActive({ loggedIn: true, path: '/c/_/auth/config' }), true);
  assert.equal(sessionGuardActive({ loggedIn: true, path: '/authors' }), true);
  assert.equal(sessionGuardActive(), false);
});

test('an inactive page asks nothing, whatever brings it', async() => {
  const { guard, state } = rig({ active: false });

  for (const why of ['refused', 'visible', 'focus', 'every']) {
    assert.equal(await guard.ask(why), 'inactive', why);
  }
  assert.equal(state.calls, 0);
});

test('one check at a time: what arrives while one is out is the same check', async() => {
  const { guard, state } = rig({ answers: ['hold'] });
  const first = guard.ask('visible');

  assert.equal(await guard.ask('focus'), 'checking', 'visibility and focus arrive together on a tab switch');
  assert.equal(await guard.ask('refused'), 'checking');
  assert.equal(state.calls, 1);
  state.release.shift()('ok');
  assert.equal(await first, 'ok');
  assert.equal(guard.checks, 1);
});

test('a tab coming back asks at most once a gap; a refusal asks again sooner, but not right after an answer', async() => {
  const { guard, state, tick } = rig();

  assert.equal(await guard.ask('visible'), 'ok');
  tick(SESSION_GUARD_GAP_MS - 1);
  assert.equal(await guard.ask('focus'), 'recent');
  tick(1);
  assert.equal(await guard.ask('focus'), 'ok');
  assert.equal(state.calls, 2);

  // A request refused just after a check found the session alive was sent before that answer.
  tick(SESSION_GUARD_REFUSED_GAP_MS - 1);
  assert.equal(await guard.ask('refused'), 'recent');
  tick(1);
  assert.equal(await guard.ask('refused'), 'ok', 'past the short gap, well inside the long one');
  assert.equal(state.calls, 3);
  // The beat is slower than the gap, so every beat in view asks.
  assert.ok(SESSION_GUARD_EVERY_MS > SESSION_GUARD_GAP_MS);
  tick(SESSION_GUARD_EVERY_MS);
  assert.equal(await guard.ask('every'), 'ok');
});

test('once a check finds the session ended, nothing asks again: the shell logs out once', async() => {
  const { guard, state, tick } = rig({ answers: ['ended'] });

  assert.equal(await guard.ask('refused'), 'ended');
  assert.equal(guard.ended, true);
  for (const why of ['refused', 'visible', 'focus', 'every']) {
    tick(SESSION_GUARD_EVERY_MS);
    assert.equal(await guard.ask(why), 'ended', why);
  }
  assert.equal(state.calls, 1);
});

test('a check that answers neither (offline, a 5xx) is not an ending, and the next reason asks again', async() => {
  const { guard, state, tick } = rig({ answers: ['throw', 'unknown', 'ok'] });

  assert.equal(await guard.ask('visible'), 'unknown', 'a rejection is caught');
  assert.equal(guard.ended, false);
  assert.equal(await guard.ask('refused'), 'unknown', 'a refusal is not held back by a check that heard nothing');
  tick(SESSION_GUARD_GAP_MS);
  assert.equal(await guard.ask('focus'), 'ok');
  assert.equal(state.calls, 3);
});

test('the check is one request through the shell\'s rancher store that the shell itself logs out on', () => {
  const ts = code('session-guard.ts');

  assert.equal(SESSION_GUARD_CHECK_URL, '/v3/users?me=true');
  assert.match(ts, /store\.dispatch\('rancher\/request', \{ url: SESSION_GUARD_CHECK_URL \}\)/);
  assert.doesNotMatch(ts, /redirectUnauthorized/, 'a 401 to the check must reach the shell\'s onError');
  assert.doesNotMatch(ts, /auth\/logout|uiLogout|location\.(href|assign|replace)|router\.(push|replace)/, 'the shell logs out, not the guard');
  // Started once from the product, armed by the shell's own sign-in state, stopped when the shell unloads it.
  assert.match(ts, /getters\['auth\/loggedIn'\]/);
  assert.match(ts, /store\.watch\(/);
  assert.match(ts, /document\.addEventListener\('visibilitychange', onVisibility\)/);
  assert.match(ts, /document\.removeEventListener\('visibilitychange', onVisibility\)/);
  assert.match(ts, /window\.addEventListener\('focus', onFocus\)/);
  assert.match(ts, /window\.removeEventListener\('focus', onFocus\)/);
  assert.match(ts, /clearInterval\(every\)/);
  const main = code('main.ts');

  assert.match(main, /^ {2}startSessionGuard\(\);$/m);
  assert.match(main, /^ {2}plugin\.addUninstallHook\(stopSessionGuard\);$/m);
});

test('the refusals that are the session are hooked where Workbench\'s requests are made, and only those', () => {
  const api = code('api.ts');
  const devFetch = api.slice(api.indexOf('export async function devFetch('), api.indexOf('export function workspaceNamespace('));

  assert.match(devFetch, /noteRancherAnswer\(\{ status: resp\.status, cattleAuth: resp\.headers\.get\('x-api-cattle-auth'\) \}\);/, 'every devFetch answer, release-install\'s and release-updates\' included');
  const pod = code('pod-state.ts');

  assert.match(pod, /cattleAuth: resp\.headers\.get\('x-api-cattle-auth'\)/);
  assert.match(pod, /if \(status === 401\) \{\n\s+noteRancherAnswer\(\{ status, cattleAuth, version \}\);\n\s+throw down\(version/, 'after its own second ask, with the version that says agents-api');
  // Downstream credentials are never the session: GitHub's own check and the action runner's credential words.
  for (const rel of ['github-token-check.ts', 'home/run-action.ts', 'github-token.mjs', 'connections.mjs']) {
    assert.doesNotMatch(read(rel), /session-guard/, rel);
  }
});

test('nothing wraps window.fetch for the guard: other extensions share it', () => {
  const pageFiles = (dir) => fs.readdirSync(path.join(PKG, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = dir ? `${ dir }/${ e.name }` : e.name;

    if (e.isDirectory()) {
      return ['node_modules', 'tests', 'dev-api', 'ext-api', 'ui-aggregator-api', 'seed', 'agent-seed'].includes(e.name) || e.name.startsWith('.') ? [] : pageFiles(rel);
    }

    return /\.(ts|mjs|js|vue)$/.test(e.name) && !/generated/.test(e.name) ? [rel] : [];
  });
  const wraps = pageFiles('').filter((rel) => /\b(window|globalThis|self)\.fetch\s*=[^=]/.test(code(rel)));

  // page-calls.ts's counter is the one wrapper from before the guard, and it only counts. tour-guard.ts (the
  // Workbench's guided tours) is the other: it lets every request through except while a tour plays, when it holds the
  // page's writes to the tour's rule (tour-writes.mjs), and it never reads an answer, so it is no session guard either.
  assert.deepEqual([...wraps].sort(), ['page-calls.ts', 'tour-guard.ts']);
  for (const rel of ['page-calls.ts', 'tour-guard.ts']) {
    assert.doesNotMatch(read(rel), /session|noteRancherAnswer|401/i, rel);
  }
  for (const rel of ['session-guard.ts', 'session-guard.mjs']) {
    assert.doesNotMatch(code(rel), /\bfetch\b/, `${ rel } makes no request of its own but the store's`);
  }
});

test('the shell\'s path is what the guard relies on: a 401 through its store logs out, onto login saying timed out', (t) => {
  const shell = path.join(REPO, 'node_modules', '@rancher', 'shell');

  if (!fs.existsSync(path.join(shell, 'plugins', 'steve', 'actions.js'))) {
    t.skip('no node_modules here');

    return;
  }
  const actions = fs.readFileSync(path.join(shell, 'plugins', 'steve', 'actions.js'), 'utf8');
  const store = fs.readFileSync(path.join(shell, 'store', 'index.js'), 'utf8');
  const auth = fs.readFileSync(path.join(shell, 'store', 'auth.js'), 'utf8');

  assert.match(actions, /if \( opt\.redirectUnauthorized !== false && res\.status === 401 \) \{\s+dispatch\('auth\/logout', opt\.logoutOnError, \{ root: true \}\);/);
  assert.match(auth, /if \(!options\?\.force && !getters\['loggedIn'\]\) \{\s+return;/, 'a second logout is a no-op');
  assert.match(store, /let QUERY = \(LOGGED_OUT in route\.query\) \|\| options\.sessionIdle \? LOGGED_OUT : TIMED_OUT;/);
  assert.match(store, /document\.location\.href = `\$\{ base \}auth\/login\?\$\{ QUERY \}`;/);
});
