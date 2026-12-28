// The chat's own notices under the notifications design (/tmp/notify-spec/spec.md): a failure is said
// in place, where it happened, until it is closed or tried again - never a 5-second info banner - and
// a conversation refused for want of a credential says so in its transcript with a way to connect.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('5: the chat has no flash and no info banner; a failed click is an error line under its message that stays until closed or retried', () => {
  const pane = source('components/ChatPane.vue');

  assert.doesNotMatch(pane, /\bflash\(/);
  assert.doesNotMatch(pane, /<UiBanner\n\s*color="info"/);
  assert.match(pane, /:data-turn-key="m\.key"/);
  assert.match(pane, /v-if="pathError && pathError\.key === m\.key"\n\s*gap="2"\n\s*align="center"\n\s*role="alert"\n\s*data-testid="chat-inline-error"/);
  assert.match(pane, /@click="pathError = null"\n\s*>\n\s*Close/);
  // A retry clears it; nothing clears it on a timer.
  assert.match(pane, /\/\/ Clicked again: a retry, which clears what the last one said\.\n\s*this\.pathError = null;/);
  assert.doesNotMatch(pane, /pathError = null;\n\s*\}, \d+\)/);
  // What the "mine" buttons found is not an error: a short word under them, in the status bar's note (2026-12-03).
  assert.match(pane, /this\.sayMine\('No earlier message of yours in what was read\./);
  assert.match(pane, /role="status"\n\s*data-testid="chat-status-note"\n\s*>[\s\S]*?v-if="mineNote"\n\s*size="xs"\n\s*tone="muted"/);
});

test('20: a missing credential in what the agent said or a tool answered is a note with Connect', async() => {
  const { credentialWaits } = await import(pathToFileURL(path.join(root, 'chat-transcript.mjs')).href);

  assert.deepEqual(credentialWaits('{"error":"No Confluence token. Set one in Settings."}'), [{ service: 'confluence', label: 'a Confluence token', action: '' }]);
  assert.deepEqual(credentialWaits('400: No Jira token').map((w) => w.service), ['jira']);
  assert.deepEqual(credentialWaits('No Figma token is set').map((w) => w.service), ['figma']);
  assert.deepEqual(credentialWaits('The VPN is not connected, so the host does not resolve.').map((w) => [w.service, w.action]), [['vpn', 'vpn']]);
  assert.deepEqual(credentialWaits('no js-data-upload-policy-url-csrf token on the page - is the shared browser signed in to GitHub?').map((w) => [w.service, w.action]), [['github-signin', 'github-signin']]);
  assert.deepEqual(credentialWaits('All tokens are fine; GitHub answered 200.'), []);
  const wait = source('components/chat/CredentialWait.vue');

  assert.match(wait, /\? await runInboxAction\(\{ action: \{ id: props\.wait\.action \} \}\)\n\s*: await promptForSecret\(props\.wait\.service,/);
  assert.match(wait, /Waiting for \{\{ wait\.label \}\}/);
  assert.match(wait, /:busy="busy" :done="done" done-label="Connected" @click="connect">Connect</);
  assert.match(source('components/ChatPane.vue'), /<CredentialWait\n\s*v-for="w in \(typedBy \? \[\] : credentialWaitsByKey\[m\.key\] \|\| \[\]\)"/);
  assert.match(source('components/chat/ChatTurn.vue'), /<CredentialWait v-for="w in waits"/);
});

// 2026-12-03, twice in a row in a conversation watched on a phone: an agent's grep for `401` matched a line of
// home/run-action.ts and the chat said "GitHub is disconnected" over a valid token, then a `sed -n` of
// CREDENTIAL_WAITS itself drew every wait it lists. Words are a reason to look; Workbench's own reading decides.
test('20: a credential wait is drawn only when Workbench confirms the credential is missing, and code a tool printed is never one', async() => {
  const { credentialWaits, credentialWaitsOf } = await import(pathToFileURL(path.join(root, 'chat-transcript.mjs')).href);
  const { setupStatusOf, setupCredentialMissing } = await import(pathToFileURL(path.join(root, 'setup-status.mjs')).href);
  const install = {
    checked: true, admin: true, phase: 'ready', devApiReachable: true, steps: [],
  };
  const allKeys = ['GH_TOKEN', 'JIRA_TOKEN', 'CONFLUENCE_TOKEN', 'FIGMA_API_KEY', 'VPN_REMOTE', 'VPN_USERNAME', 'VPN_PASSWORD', 'VPN_CA', 'VPN_TLS_AUTH', 'PRIME_REGISTRY_USER', 'PRIME_REGISTRY_PASSWORD'];
  const reading = (keys, github) => ({
    status: setupStatusOf({
      install, keys, github, prefs: {}, read: true,
    }),
    keys,
    github,
  });
  const setUp = reading(allKeys, { state: 'ok', fatal: false, login: 'octocat' });
  // CredentialWait's rule: a wait is drawn, and its prompt opened, only for a confirmed `true`.
  const drawn = (waits, read) => waits.filter((w) => setupCredentialMissing(w.service, read) === true).map((w) => w.service);

  // The first: a grep's match line, from the Grep tool and from a shell grep alike, and the line on its own.
  const runAction = source('home/run-action.ts').split('\n');
  const n = runAction.findIndex((line) => /bad credentials/.test(line));
  const grepLine = `home/run-action.ts:${ n + 1 }:${ runAction[n] }`;

  assert.ok(n >= 0);
  assert.deepEqual(credentialWaits(grepLine), [], 'a grep line never counts');
  assert.deepEqual(credentialWaits(`home/run-action.ts-${ n + 1 }-${ runAction[n] }`), [], 'nor its context form');
  assert.deepEqual(credentialWaitsOf('Looking for where 401 is handled.', [{ name: 'Grep', input: { pattern: '401' }, result: runAction[n] }]), []);
  assert.deepEqual(credentialWaitsOf('', [{ name: 'Bash', input: { command: 'grep -rn 401 pkg/dev-extension/home | head' }, result: runAction[n] }]), []);
  assert.deepEqual(credentialWaitsOf('', [{ name: 'Read', input: { file_path: '/x/home/run-action.ts' }, result: runAction[n] }]), []);

  // The second: CREDENTIAL_WAITS's own source, printed with sed through the live checkout's dev-shell. Each wait matches
  // its own text, so the scanner alone would draw them all; neither the listing nor the reading lets one through.
  const transcript = source('chat-transcript.mjs');
  const listed = transcript.slice(transcript.indexOf('export const CREDENTIAL_WAITS = ['), transcript.indexOf('\n];\n', transcript.indexOf('export const CREDENTIAL_WAITS = [')));
  const everyWait = credentialWaits(listed);

  assert.deepEqual(everyWait.map((w) => w.service), ['github', 'confluence', 'jira', 'github-signin', 'aws', 'registry', 'rancher-oauth', 'cert-email'], 'what the chat drew on 2026-12-03');
  for (const command of [
    'sed -n 567,594p pkg/dev-extension/chat-transcript.mjs',
    'cd /workspaces/lte-live/dashboard && /workspaces/lte-live/bin/dev-shell \'sed -n 567,594p pkg/dev-extension/chat-transcript.mjs\'',
    'cd pkg/dev-extension && grep -n "re:" chat-transcript.mjs | cat -A | head -40',
    // The shape the agent used on 2026-12-03: a grep, a line number found with another, a test, then sed.
    'cd pkg/dev-extension && grep -n "credentialWaits\\|CREDENTIAL" chat-transcript.mjs | head -12; n=$(grep -n "export function credentialWaits" chat-transcript.mjs | cut -d: -f1); [ -n "$n" ] && sed -n "$((n-40)),$((n+40))p" chat-transcript.mjs',
    'sed -n 1,40p chat-transcript.mjs; echo ---; git show HEAD:pkg/dev-extension/chat-transcript.mjs | head -80',
  ]) {
    assert.deepEqual(credentialWaitsOf('', [{ name: 'Bash', input: { command }, result: listed }]), [], command);
  }
  assert.deepEqual(credentialWaitsOf('', [{ name: 'run_command', input: { CommandLine: '"sed -n 560,610p chat-transcript.mjs"' }, result: listed }]), [], 'agy\'s quoted CommandLine');
  assert.deepEqual(drawn(everyWait, setUp), [], 'with everything set up, nothing is drawn even where the words matched');

  // A real refusal still counts: gh's own words, a git push's, and a Workbench script's, from a command that ran.
  const ghRefused = credentialWaitsOf('', [{ name: 'Bash', input: { command: 'gh api user' }, result: 'gh: Bad credentials (HTTP 401)' }]);
  const pushRefused = credentialWaitsOf('', [{ name: 'Bash', input: { command: 'git push origin HEAD 2>&1 | tail -3' }, result: 'remote: Invalid username or token.\nfatal: Authentication failed for \'https://github.com/o/r.git/\'' }]);

  assert.deepEqual(ghRefused.map((w) => w.service), ['github']);
  assert.deepEqual(pushRefused.map((w) => w.service), ['github']);
  assert.deepEqual(credentialWaitsOf('', [{ name: 'Bash', input: { command: 'grep -rn todo src; curl -s "$API/confluence/search?q=x"' }, result: '{"error":"No Confluence token. Set one in Settings."}' }]).map((w) => w.service), ['confluence'], 'a listing step beside a real call does not hide the call');
  assert.deepEqual(credentialWaitsOf('', [{ name: 'Bash', input: { command: 'kubectl logs deploy/x | grep -i jira' }, result: '400: No Jira token' }]).map((w) => w.service), ['jira'], 'a pipe into grep is the command\'s answer');

  // Drawn only once the reading agrees: GitHub's step failed (the token refused), or no token at all.
  assert.deepEqual(drawn(ghRefused, reading(allKeys, { state: 'refused', fatal: true })), ['github']);
  assert.deepEqual(drawn(ghRefused, reading(['JIRA_TOKEN'], null)), ['github'], 'no GitHub token saved');
  assert.deepEqual(drawn(ghRefused, setUp), [], 'a token GitHub accepts');
  assert.equal(setupCredentialMissing('jira', reading(['GH_TOKEN'], { state: 'ok' })), true);
  assert.equal(setupCredentialMissing('registry', reading(['GH_TOKEN', 'PRIME_REGISTRY_USER'], { state: 'ok' })), true, 'half a registry login');

  assert.equal(setupCredentialMissing('github', reading([], null)), true, 'somebody new, with nothing saved');

  // null, not read, hides it: a store that could not be read, a token nobody could check, setup not probed yet, a
  // service setup does not know, and a shared browser that is not answering.
  assert.equal(setupCredentialMissing('github', reading(null, null)), null);
  assert.equal(setupCredentialMissing('github', reading(allKeys, { state: 'unreachable', fatal: false })), null);
  assert.equal(setupCredentialMissing('jira', {
    status: setupStatusOf({
      install: { ...install, checked: false }, keys: ['GH_TOKEN'], prefs: {}, read: true,
    }),
    keys: ['GH_TOKEN'],
  }), null);
  assert.equal(setupCredentialMissing('something-else', setUp), null);
  assert.equal(setupCredentialMissing('github-signin', { session: { signedIn: false, reachable: false } }), null);
  assert.equal(setupCredentialMissing('github-signin', { session: null }), null);
  assert.equal(setupCredentialMissing('github-signin', { session: { signedIn: false, reachable: true } }), true);
  assert.equal(setupCredentialMissing('github-signin', { session: { signedIn: true, reachable: true, login: 'octocat' } }), false);
  assert.deepEqual(drawn(ghRefused, reading(null, null)), [], 'null draws nothing');

  // The page: nothing drawn or opened before the reading says `true`, read as requireSetup reads, never prompting.
  const wait = source('components/chat/CredentialWait.vue');

  assert.match(wait, /missing\.value = \(await credentialMissing\(props\.wait\.service\)\) === true;/);
  assert.match(wait, /if \(missing\.value && !gone && props\.latest && !askedByItself\.has\(key\) && !askState\.open\) \{/);
  assert.match(wait, /<Row v-if="missing && wait\.service === 'github'"/);
  assert.match(wait, /<Row v-else-if="missing" /);
  const gate = source('setup-status.ts');
  const reader = gate.slice(gate.indexOf('async function credentialMissingNow('));

  assert.match(reader, /const status = await refreshSetupStatus\(true\);\n\n\s+return setupCredentialMissing\(service, \{ status, keys: sources\.keys, github: sources\.github \}\);/);
  assert.match(reader, /devFetch\(`\$\{ DEV_API \}\/github\/session`/);
  assert.doesNotMatch(reader, /\bask\(|promptForSecret|openSetupPrompt|requireAws|requireRancherOauth|requireCertEmail/, 'the reading never prompts');
  const connect = source('connect.ts');

  for (const [need, check] of [['Aws', 'awsMissing'], ['RancherOauth', 'rancherOauthMissing'], ['CertEmail', 'certEmailMissing']]) {
    const body = connect.slice(connect.indexOf(`export async function require${ need }(`), connect.indexOf(`export async function ${ check }(`));

    assert.match(body, new RegExp(`if \\(await ${ check }\\(\\) === false\\) \\{\\n\\s+return true;`), `require${ need } and the chat read the same thing`);
    assert.doesNotMatch(connect.slice(connect.indexOf(`export async function ${ check }(`)).split('\n}\n')[0], /\bask\(/);
  }
  assert.match(source('components/ChatPane.vue'), /const waits = this\.waitsRead\.get\(m\) \|\| credentialWaitsOf\(m\.text, m\.tools\);/);
  assert.match(source('components/chat/ChatTurn.vue'), /\? credentialWaitsOf\(props\.turn\.text, props\.turn\.toolRows\)/);
});

test('prose is capped at --dev-prose-max (720px) in UiRichText, for the chat and a description alike; code, tables and diffs are not', () => {
  assert.match(source('design/tokens.css'), /--dev-prose-max: 720px;/);
  const rich = source('ui/base/UiRichText.vue');

  assert.match(rich, /:deep\(p\), :deep\(li\), :deep\(blockquote\), :deep\(h1\), :deep\(h2\), :deep\(h3\), :deep\(h4\), :deep\(h5\), :deep\(h6\) \{ max-width: var\(--dev-prose-max\); \}/);
  assert.doesNotMatch(rich, /:deep\((?:pre|table)\)[^{]*\{[^}]*max-width: var\(--dev-prose-max\)/);
});

test('a conversation\'s text is the turn\'s width (workspace-roomier.md §1): the messages pass `transcript`, the folded summary has no cap', () => {
  const pane = source('components/ChatPane.vue');

  assert.match(pane, /<Box\n\s*v-if="m\.role === 'summary' && !openSummaries\[m\.key\]"\n\s*>\n\s*<UiText\n\s*as="p"/);
  // `copyable` and `data-copy-body` are the copy controls' (chat-copy.test.mjs): the width is `transcript`'s.
  assert.match(pane, /:mono="m\.role === 'note'"\n\s*:copyable="m\.role !== 'note'"\n\s*transcript\n\s*data-copy-body\n\s*\/>/, 'a message\'s body');
  assert.match(pane, /v-else-if="m\.role === 'user'(?: && !turnSegments\(m\))?"\n\s*:html="m\.html"\n\s*:size="richSize"\n\s*transcript\n\s*data-copy-body\n\s*\/>/, 'yours');
  assert.doesNotMatch(pane, /max-width="var\(--dev-prose-max\)"/);
});
