// A browser context per workspace in the shared Chromium (2026-11-19): every leased workspace drove the
// default context, so agents were in each other's tabs, shared every login, and left tabs nobody owned and
// nothing closed. dev-api now hands each workspace its own context with the person's GitHub session copied
// in, closes an idle one with its tabs, and shows them on the Tools page (browser-contexts.mjs, server.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  githubCookieParams, githubSessionValue, browserContextsView, browserContextsSweepPlan, BROWSER_CONTEXT_IDLE_MS, BROWSER_STRAY_TAB_MS,
  BROWSER_CONTEXT_NAME, BROWSER_TARGET_ID, browserHomeNeeded, BROWSER_HOME_URL,
} from '../dev-api/browser-contexts.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const JAR = [
  {
    name: 'user_session', value: 'S1', domain: 'github.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', expires: 1900000000, session: false,
  },
  {
    name: 'logged_in', value: 'yes', domain: '.github.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', expires: 1900000000, session: false,
  },
  {
    name: '_device_id', value: 'D1', domain: 'github.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', expires: 1900000000, session: false,
  },
  {
    name: '_gh_sess', value: 'G1', domain: 'github.com', path: '/', secure: true, httpOnly: true, session: true, expires: -1,
  },
  {
    name: 'R_SESS', value: 'rancher', domain: 'rancher.example.com', path: '/', secure: true, httpOnly: true, session: true, expires: -1,
  },
];

test('GitHub\'s cookies, and only those: all of them for a context, only the device\'s for a sign-in from scratch', () => {
  const all = githubCookieParams(JAR);

  assert.deepEqual(all.map((c) => c.name), ['user_session', 'logged_in', '_device_id', '_gh_sess'], 'no other site\'s cookie travels');
  assert.equal(all.find((c) => c.name === '_gh_sess').expires, undefined, 'a session cookie stays one');
  assert.equal(all.find((c) => c.name === 'user_session').expires, 1900000000);
  assert.deepEqual(githubCookieParams(JAR, { session: false }).map((c) => c.name), ['_device_id']);
  assert.equal(githubSessionValue(JAR), 'S1');
  assert.equal(githubSessionValue([]), '');
});

test('the Tools page\'s view: each workspace\'s tabs, the unfiled contexts, and the default context\'s tabs', () => {
  const now = Date.parse('2026-11-19T12:00:00Z');
  const view = browserContextsView({
    records: {
      'lte-pr-1':    { id: 'A', created: '2026-11-19T10:00:00Z', used: '2026-11-19T11:30:00Z' },
      'lte-issue-2': { id: 'GONE', created: '2026-11-19T09:00:00Z', used: '2026-11-19T09:00:00Z' },
    },
    contextIds: ['A', 'B'],
    targets:    [
      {
        targetId: 'T1', type: 'page', browserContextId: 'A', title: 'Rancher', url: 'https://r/',
      },
      {
        targetId: 'T2', type: 'page', browserContextId: 'B', title: 'x', url: 'about:blank',
      },
      {
        targetId: 'T3', type: 'page', browserContextId: 'DEFAULT', title: 'GitHub', url: 'https://github.com/',
      },
      {
        targetId: 'W1', type: 'service_worker', browserContextId: 'DEFAULT', title: '', url: '',
      },
    ],
    now,
  });

  assert.deepEqual(view.contexts.map((c) => [c.workspace, c.live, c.tabs.map((t) => t.id)]), [['lte-pr-1', true, ['T1']], ['lte-issue-2', false, []]]);
  assert.equal(view.contexts[0].closes, new Date(Date.parse('2026-11-19T11:30:00Z') + BROWSER_CONTEXT_IDLE_MS).toISOString());
  assert.deepEqual(view.others, [{ id: 'B', tabs: [{ id: 'T2', title: 'x', url: 'about:blank' }] }]);
  assert.deepEqual(view.shared.map((t) => t.id), ['T3'], 'pages only');
});

test('a sweep: an idle context closed with its tabs, a lost one forgotten, old strays closed but never the oldest tab or a sign-in', () => {
  const now = Date.parse('2026-11-19T12:00:00Z');
  const records = {
    idle:  { id: 'A', used: new Date(now - BROWSER_CONTEXT_IDLE_MS - 1).toISOString() },
    busy:  { id: 'B', used: new Date(now - 60_000).toISOString() },
    gone:  { id: 'C', used: new Date(now).toISOString() },
  };
  const page = (targetId, url) => ({
    targetId, type: 'page', browserContextId: 'DEFAULT', url,
  });
  const old = now - BROWSER_STRAY_TAB_MS - 1;
  const plan = browserContextsSweepPlan({
    records,
    contextIds: ['A', 'B'],
    targets:    [page('HOME', 'https://github.com/'), page('LOGIN', 'https://github.com/login'), page('OLD2', 'https://github.com/pulls'), page('NEW', 'https://x/')],
    firstSeen:  {
      HOME: old - 60_000, LOGIN: old, OLD2: old,
    },
    now,
  });

  assert.deepEqual(plan.dispose, ['idle']);
  assert.deepEqual(plan.forget, ['gone']);
  // The oldest is the browser's home tab, kept (2026-11-20): keeping the newest kept a screenshot's tab that
  // closed itself after the sweep closed the home tab, and Chromium quit with its last window.
  assert.deepEqual(plan.closeTabs, ['OLD2'], 'the home tab kept, and a sign-in in progress left alone');
  assert.equal(plan.firstSeen.NEW, now, 'first seen now, carried to the next sweep');

  const alone = browserContextsSweepPlan({ targets: [page('ONLY', 'https://x/')], firstSeen: { ONLY: old }, now });

  assert.deepEqual(alone.closeTabs, [], 'the browser\'s last tab is its window');
});

test('the browser always keeps a window: a home tab first when nothing else would be left in the default context', () => {
  const page = (targetId, ctx = 'DEFAULT') => ({ targetId, type: 'page', browserContextId: ctx });

  assert.equal(browserHomeNeeded({ contextIds: ['A'], targets: [page('T1', 'A')] }), true, 'only a workspace\'s window, which the sweep may close');
  assert.equal(browserHomeNeeded({ contextIds: ['A'], targets: [page('H'), page('T1', 'A')] }), false);
  assert.equal(browserHomeNeeded({ contextIds: [], targets: [page('H')], closing: ['H'] }), true, 'closing the last one');
  assert.equal(BROWSER_HOME_URL, 'https://github.com/');

  const server = read('dev-api/server.mjs');

  assert.match(server, /await browserKeepWindow\(session\);\n\s+await session\.send\('Target\.disposeBrowserContext'/, 'before a context is closed from Tools');
  assert.match(server, /await browserKeepWindow\(session, \[targetId\]\);\n\s+await session\.send\('Target\.closeTarget'/, 'before a tab is');
  assert.match(server, /browserTabsFirstSeen = plan\.firstSeen;\n[^\n]*\n[^\n]*\n\s+await browserKeepWindow\(session, plan\.closeTabs\);/, 'every sweep');
});

test('a Chromium that is gone is started again by the sweep, as the desktop starts it; one that is there is left alone', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /if ps -eo args \| grep -q "\[c\]hromium\.\*--remote-debugging-port"; then echo running; exit 0; fi/);
  assert.match(server, /s6-setuidgid abc env -i HOME=\/config[^']*setsid sh -c "nohup bash \/config\/\.config\/labwc\/autostart/);
  assert.match(server, /if \(e\.status === 503\) \{\n\s+console\.log\(`\[dev-api\] the shared browser is not answering; starting its Chromium again: \$\{ await browserRelaunch\(\)/);
});

test('names and ids are checked before they reach the browser', () => {
  assert.ok(BROWSER_CONTEXT_NAME.test('lte-pr-19892'));
  assert.ok(!BROWSER_CONTEXT_NAME.test('../x'));
  assert.ok(BROWSER_TARGET_ID.test('0A1B2C3D4E5F60718293A4B5C6D7E8F9'));
  assert.ok(!BROWSER_TARGET_ID.test('abc;rm'));
});

test('dev-api: a workspace asks for its own context only, one ask at a time, its GitHub session kept current; idle ones swept', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /\['POST', \/\^\\\/browser\\\/contexts\\\/\(\[a-z0-9-\]\+\)\(\?:\\\/\(\[a-z0-9-\]\+\)\)\?\$\/, async\(m, url, body, req\) => browserContextFor\(req, m\[1\], m\[2\] \|\| ''\), 'p:ws1'\],/);
  assert.match(server, /if \(caller\.workspace && caller\.workspace !== workspace\) \{\n\s+throw Object\.assign\(new Error\(`A workspace uses its own browser context/);
  assert.match(server, /const ask = before\.catch\(\(\) => \{\}\)\.then\(\(\) => browserContextEnsure\(key, agent \? workspace : '', person\)\);/);
  assert.match(server, /if \(githubSessionValue\(cookies\) === want\) \{\n\s+return false;/, 'the session is copied only when it is not already the same one');
  assert.match(server, /setInterval\(\(\) => browserContextsSweep\(\)\.catch/);
  assert.match(server, /async function browserContextsSweep\(\) \{\n\s+if \(!auto\.holder\) \{/);
  assert.ok(uiAggDevApiAllowed('DELETE', '/browser/contexts/lte-pr-1'));
  assert.ok(uiAggDevApiAllowed('DELETE', '/browser/tabs/0A1B2C3D4E5F60718293A4B5C6D7E8F9'));
  // Making one is forwarded since multi-user P1's verification (at enforce the aggregator is the only road); dev-api's
  // class `p:ws1` still decides whose workspace it is, and a workspace asks for its own alone (above).
  assert.ok(uiAggDevApiAllowed('POST', '/browser/contexts/lte-pr-1'));
});

test('the Tools page lists no contexts or tabs (the person, 2026-12-05), and still reads them to know whether the browser answers', () => {
  const tools = read('pages/Tools.vue');

  assert.match(tools, /this\.stopBrowserContexts = watchApi\(BROWSER_CONTEXTS_PATH, \(value\) => \{/);
  assert.doesNotMatch(tools, /tools-browser-contexts|contextRows|browserContextClose|browserTabClose|No workspace is using the browser/);
  assert.match(tools, /browserDown\(\) \{\n\s+return this\.contextsReading === 'down';/, 'its answer is the card\'s "not answering"');
  assert.doesNotMatch(read('tools.ts'), /in each other\\'s tabs/);
});

test('an agent\'s ask is checked with GitHub itself, since a workspace\'s page loads no longer refresh the default context\'s cookies', () => {
  const server = read('dev-api/server.mjs');
  const request = server.slice(server.indexOf('async function githubSigninRequest('), server.indexOf('\n}\n', server.indexOf('async function githubSigninRequest(')));

  assert.match(request, /const user = await githubSessionVerify\(person\)\.catch\(\(\) => null\);/);
  assert.match(request, /if \(user \|\| \(user === null && \(await githubBrowserSession\(person\)\)\.signedIn\)\) \{\n\s+await browserContextsGithubSync\(person\)\.catch/, 'signed in after all: the contexts get the session that stands');
  assert.match(server, /const loggedIn = mine\.find\(\(c\) => c\.name === 'logged_in'\);\n\s+const signedIn = loggedIn \? loggedIn\.value === 'yes' : named\.has\('user_session'\);/, 'GitHub\'s logged_in first');
});

test('an agent\'s own context in its workspace\'s: filed as workspace/agent, started with the workspace\'s cookies (2026-11-20)', async() => {
  const { BROWSER_AGENT_NAME, browserCookieParams } = await import('../dev-api/browser-contexts.mjs');
  const view = browserContextsView({
    records:    { 'lte-pr-1': { id: 'A', used: '2026-11-20T10:00:00Z' }, 'lte-pr-1/side-effects': { id: 'B', used: '2026-11-20T11:00:00Z' } },
    contextIds: ['A', 'B'],
  });

  assert.deepEqual(view.contexts.map((c) => [c.key, c.workspace, c.agent]), [['lte-pr-1/side-effects', 'lte-pr-1', 'side-effects'], ['lte-pr-1', 'lte-pr-1', '']]);
  assert.ok(BROWSER_AGENT_NAME.test('demo-issue'));
  assert.ok(!BROWSER_AGENT_NAME.test('../x'));
  assert.deepEqual(browserCookieParams([{ name: 'R_SESS', value: 't', domain: 'r.example', path: '/', secure: true, session: true }]).map((c) => c.name), ['R_SESS'], 'every cookie, not only GitHub\'s');

  const server = read('dev-api/server.mjs');

  assert.match(server, /const base = startFrom \? records\[startFrom\] : null;[\s\S]{0,300}Storage\.getCookies', \{ browserContextId: base\.id \}/);
  assert.match(server, /\['DELETE', \/\^\\\/browser\\\/contexts\\\/\(\[a-z0-9-\]\+\)\(\?:\\\/\(\[a-z0-9-\]\+\)\)\?\$\//);
});
