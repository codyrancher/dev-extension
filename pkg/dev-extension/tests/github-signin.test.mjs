// The shared browser's GitHub sign-in, asked for (2026-11-19): an agent that finds the browser signed out - an
// evidence upload that met GitHub's visitor page, or `tools github` - asks, and every Dev page shows the person a
// prompt to sign in, as the VPN's login is shown. Until then an upload failed into a transcript nobody was reading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import {
  createGithubSigninWaiter, isGithubSignedOutError, retryAfterGithubSignin
} from '../github-signin-wait.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

test('dev-api keeps who asked, one ask per asker, and forgets them once the browser is signed in', () => {
  assert.match(server, /await githubSigninWrite\(\[\.\.\.asks\.filter\(\(a\) => a\.who !== who\), \{ who, reason: String\(reason \|\| ''\)\.slice\(0, 200\), at: new Date\(\)\.toISOString\(\) \}\], person\);/);
  assert.match(server, /if \(session\.signedIn && asks\.length\) \{\n\s+await githubSigninWrite\(\[\], person\)\.catch\(\(\) => \{\}\);/);
  assert.match(server, /hubPublish\(\(p\) => p === '\/github\/signin'\);/);
  assert.match(server, /\[\/\^\\\/github\\\/signin\$\/, \(status\) => \(status\?\.asks\?\.length \? 10_000 : 60_000\)\],/, 'read often while somebody waits');
});

test('the routes: the state, an agent\'s ask that can wait, and the page\'s not now', () => {
  assert.match(server, /\['GET', \/\^\\\/github\\\/signin\$\/, async\(m, url, body, req\) => githubSigninStatus\(await personHere\(req\)\), 'p:me'\],/);
  assert.match(server, /\['POST', \/\^\\\/github\\\/signin\\\/request\$\/, async\(m, url, body, req\) => githubSigninRequest\(req, body \|\| \{\}, url\.searchParams\.get\('wait'\)\), 'p:me'\],/);
  assert.match(server, /\['POST', \/\^\\\/github\\\/signin\\\/dismiss\$\/, async\(m, url, body, req\) => \{/);
  assert.ok(uiAggDevApiAllowed('POST', '/github/signin/dismiss'), 'the page\'s not now is a write the aggregator forwards');
  assert.ok(!uiAggDevApiAllowed('POST', '/github/signin/request'), 'asking is an agent\'s, not the page\'s');
});

test('an upload that finds the browser signed out asks, in both places it can find out', () => {
  const uploadSrc = read('dev-api/browser-upload.mjs');

  assert.equal((uploadSrc.match(/await githubSigninAsk\(githubSigninWho\(file\), `uploading \$\{ name \}`, person\)\.catch\(\(\) => \{\}\);/g) || []).length, 2);
  // The page knows it by these words, and tries again once the person has signed in.
  assert.ok(isGithubSignedOutError(new Error(/new Error\(`([^`]* signed out of GitHub[^`]*)`/.exec(uploadSrc)[1])));
  assert.match(server, /function githubSigninWho\(file\) \{\n\s+return \(\/\\\/workspaces\\\/\(\[a-z0-9\]\[a-z0-9-\]\*\)\\\/\/\.exec/);
});

test('every Dev page shows the prompt for a new ask, the VPN\'s first, and it opens the shared browser', () => {
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /this\.stopGithubSignin = watchApi\(GITHUB_SIGNIN_PATH, \(value\) => \{/);
  // Since the notifications work: once per ask, in one visible tab (DevShell's claim), or when the inbox's item asks for it.
  assert.match(shell, /return at && this\.visible && this\.answered\.ready && !this\.answered\.map\[`ask:github-signin:\$\{ at \}`\] \? at : '';/);
  assert.match(shell, /return this\.signinOpen \|\| this\.inbox\.forced === 'github-signin';/);
  assert.match(shell, /<GithubSignin\n\s+v-if="githubPrompt && !vpnPrompt"/);
  const prompt = read('components/GithubSignin.vue');

  assert.match(prompt, /window\.open\(this\.browserDesktopUrl \|\| globalBrowserUrl\(\), '_blank', 'noopener'\);/);
  assert.match(prompt, /await githubSigninDismiss\(\)\.catch\(\(\) => \{\}\);/);
  assert.match(prompt, /notifyGithubSigninDone\(\);/);
  assert.match(prompt, /notifyGithubSigninCancelled\(\);/);
});

test('actions that hit a signed-out GitHub browser automatically retry once after sign-in, and reject if cancelled', async() => {
  const signedOut = new Error('The shared GitHub browser is signed out of GitHub, so demo.mp4 could not be uploaded and nothing was submitted.');

  assert.equal(isGithubSignedOutError(signedOut), true);
  assert.equal(isGithubSignedOutError(new Error('Something else failed')), false);

  // Sign-in completes -> retries once and returns the retried result.
  const w1 = createGithubSigninWaiter();
  let calls = 0;
  const p1 = retryAfterGithubSignin(async() => {
    calls++;
    if (calls === 1) {
      throw signedOut;
    }

    return { url: 'https://github.com/rancher/dashboard/pull/1#pullrequestreview-1', posted: 2 };
  }, w1);

  await new Promise((r) => setTimeout(r, 0));
  assert.equal(w1.pendingCount(), 1);
  w1.done();
  assert.deepEqual(await p1, { url: 'https://github.com/rancher/dashboard/pull/1#pullrequestreview-1', posted: 2 });
  assert.equal(calls, 2);

  // User clicks "Not now" -> does not retry, re-throws the original signed-out error.
  const w2 = createGithubSigninWaiter();
  let calls2 = 0;
  const p2 = retryAfterGithubSignin(async() => {
    calls2++;
    throw signedOut;
  }, w2);

  await new Promise((r) => setTimeout(r, 0));
  w2.cancel();
  await assert.rejects(p2, /The shared GitHub browser is signed out of GitHub/);
  assert.equal(calls2, 1);

  // Unrelated errors propagate immediately without waiting for sign-in.
  const w3 = createGithubSigninWaiter();

  await assert.rejects(retryAfterGithubSignin(async() => { throw new Error('network down'); }, w3), /network down/);
  assert.equal(w3.pendingCount(), 0);
});
