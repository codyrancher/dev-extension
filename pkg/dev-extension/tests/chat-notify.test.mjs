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
  // What the "mine" buttons found is not an error: a short word beside them.
  assert.match(pane, /this\.sayMine\('No earlier message of yours in what was read\./);
  assert.match(pane, /v-if="mineNote"\n\s*size="xs"\n\s*tone="muted"\n\s*role="status"/);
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
  assert.match(source('components/ChatPane.vue'), /<CredentialWait\n\s*v-for="w in \(credentialWaitsByKey\[m\.key\] \|\| \[\]\)"/);
  assert.match(source('components/chat/ChatTurn.vue'), /<CredentialWait v-for="w in waits"/);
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
  assert.match(pane, /:mono="m\.role === 'note'"\n\s*transcript\n\s*\/>/, 'a message\'s body');
  assert.match(pane, /v-else-if="m\.role === 'user'"\n\s*:html="m\.html"\n\s*:size="richSize"\n\s*transcript\n\s*\/>/, 'yours');
  assert.doesNotMatch(pane, /max-width="var\(--dev-prose-max\)"/);
});
