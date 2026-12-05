// The Static site sheet (the person, 2026-12-05: "Since I've been just using static shares now I don't think we need
// these specific ones. When we don't have any maybe we should just provide an example prompt for creating a rancher or
// storybook share."): no fixed dashboard and Storybook cards with their Build and share buttons, one list of every
// share the workspace has, and two prompts when it has none, each sent to the workspace's conversation on a press and
// copyable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STATIC_SHARE_COPY, SHARE_PROMPTS, sharePromptSent, staticSites,
} from '../static-shares.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const tools = source('components/WorkspaceTools.vue');
const sheet = tools.slice(tools.indexOf('v-if="opened.shares"'), tools.indexOf('v-else-if="opened.self"'));
const script = tools.slice(0, tools.indexOf('</script>'));

const ABSENT = { exists: false, state: 'absent' };

test('nothing shared: no rows, and the sheet offers the prompts only once the shares have been read', () => {
  assert.deepEqual(staticSites(), []);
  assert.deepEqual(staticSites({ shares: { dashboard: ABSENT, storybook: ABSENT }, agentMade: [] }), [], 'a kind with no Installation is not a row');
  assert.deepEqual(staticSites({ shares: { dashboard: null, storybook: null } }), []);

  // The list, else the empty state with the prompts, else a line while the first read is out.
  assert.match(sheet, /<Stack\n\s*v-if="sites\.length"/);
  assert.match(sheet, /<Stack\n\s*v-else-if="sharesRead"\n\s*gap="3"\n\s*data-testid="static-site-empty"/);
  assert.match(sheet, /v-else\n[^]*Reading…/);
  assert.match(sheet, /Nothing is shared yet/);
  // Read once, whatever it found: a failed read of either kind leaves it empty rather than unread.
  const read = script.slice(script.indexOf('async readShares() {'), script.indexOf('openEntry(entry) {'));

  assert.match(read, /this\.sharesRead = true;\n\s*\},/);
});

test('the fixed cards are gone: no Build and share, no Rancher picker, no "not shared"', () => {
  assert.doesNotMatch(tools, /Build and share|not shared|picking|chose\(|Point at another Rancher/);
  assert.doesNotMatch(tools, /shareWorkspace|preferredShareHost|retargetPreview|rebuildPreview/);
  assert.doesNotMatch(source('previews.ts'), /preferredShareHost/, 'nothing else asked for it');
  // What still builds the older kind is kept: the ?open=share view, the preview's own page, and the share route.
  assert.match(source('components/WorkspaceShare.vue'), /shareWorkspace\(/);
  assert.match(source('components/WorkspacePreview.vue'), /rebuildPreview\(/);
});

test('one list: an agent\'s share is a row with its link and no Release', () => {
  const [row, ...rest] = staticSites({
    agentMade: [{
      name: 'share-lte-pr-1-storybook', suffix: 'storybook', host: 'h.example', url: 'https://h.example', hostedOn: 'c-1',
    }],
  });

  assert.equal(rest.length, 0);
  assert.equal(row.title, 'storybook');
  assert.equal(row.href, 'https://h.example');
  assert.deepEqual(row.facts, [{ k: 'Address', v: 'https://h.example' }]);
  assert.equal(row.kind, '', 'managed where it was made');
  assert.equal(row.agent, true);
  assert.equal(row.statusText, 'made by the agent');
  assert.equal(staticSites({ agentMade: [{ name: 'share-x-a', suffix: '', url: '' }] })[0].title, 'share-x-a', 'no suffix: its name');
});

test('one list: a share the sheet built before lists like any other, with its status, link and Release', () => {
  const ranchers = [{ url: 'https://r.example', name: 'demo' }];
  const sites = staticSites({
    shares: {
      dashboard: {
        exists: true, state: 'serving', host: 'preview-w.dev-extension.1-2-3-4.sslip.io', url: '', rancherUrl: 'https://r.example',
      },
      storybook: {
        exists: true, state: 'failed', host: '', url: 'https://here/proxy/', rancherUrl: '', detail: 'Failed to prepare (Error)',
      },
    },
    agentMade: [{ name: 'share-w-rc', suffix: 'rc', url: 'https://rc.example' }],
    ranchers,
  });

  assert.deepEqual(sites.map((s) => s.key), ['site:dashboard', 'site:storybook', 'agent:share-w-rc']);
  const [dashboard, storybook] = sites;

  assert.equal(dashboard.title, 'Rancher dashboard');
  assert.equal(dashboard.href, 'https://preview-w.dev-extension.1-2-3-4.sslip.io');
  assert.equal(dashboard.tone, 'done');
  assert.equal(dashboard.statusText, 'serving');
  assert.equal(dashboard.kind, 'dashboard', 'Release takes it down');
  assert.deepEqual(dashboard.facts, [
    { k: 'Address', v: 'https://preview-w.dev-extension.1-2-3-4.sslip.io' }, { k: 'Talks to', v: 'demo' },
  ]);
  assert.equal(storybook.tone, 'error');
  assert.deepEqual(storybook.facts, [
    { k: 'Address', v: 'https://here/proxy/' }, { k: 'Talks to', v: 'nothing yet' }, { k: 'Why', v: 'Failed to prepare (Error)' },
  ]);

  // Drawn in one loop: the link with a copy control, Open, and Release only where there is a kind to release.
  assert.match(sheet, /<Section\n\s*v-for="site in sites"/);
  assert.match(sheet, /<UiCopyButton\n\s*:text="row\.v"\n\s*label="Copy link"/);
  assert.match(sheet, /<UiButton\n\s*v-if="site\.kind"[^]*@click="unshare\(site\.kind\)"/);
  assert.doesNotMatch(sheet, /v-for="a in agentMade"|v-for="site in shareRows"/);
});

test('the prompts: one per share skill, worded "Use the X skill", never a leading slash', () => {
  assert.deepEqual(SHARE_PROMPTS.map((p) => p.skill), ['my-rancher-share', 'my-storybook-share']);
  assert.deepEqual(SHARE_PROMPTS.map((p) => p.text), [
    'Use the my-rancher-share skill to share this branch\'s dashboard in front of a Rancher',
    'Use the my-storybook-share skill to share this branch\'s Storybook',
  ]);
  for (const prompt of SHARE_PROMPTS) {
    assert.ok(prompt.text.startsWith(`Use the ${ prompt.skill } skill `), prompt.text);
    assert.doesNotMatch(prompt.text, /^\s*\//, 'no leading slash');
    assert.doesNotMatch(prompt.text, /\/my-/, 'no slash command anywhere');
    assert.ok(prompt.title && !prompt.title.startsWith('/'));
  }
});

test('a press on a prompt hands the rail its { title, text } and closes the sheet; nothing sends without one', () => {
  assert.deepEqual(sharePromptSent(SHARE_PROMPTS[0]), { title: 'Share the dashboard', text: SHARE_PROMPTS[0].text });
  assert.deepEqual(Object.keys(sharePromptSent(SHARE_PROMPTS[1])), ['title', 'text']);

  // The sheet: each prompt is one whole-box button whose press is sendPrompt, with a copy control beside it.
  assert.match(sheet, /<Row\n\s*v-for="prompt in SHARE_PROMPTS"/);
  assert.match(sheet, /<Card\n\s*as="button"\n\s*type="button"\n\s*interactive[^]*data-testid="static-site-prompt"\n\s*@click="sendPrompt\(prompt\)"/);
  assert.match(sheet, /<UiCopyButton\n\s*:text="prompt\.text"\n\s*label="Copy prompt"/);
  assert.equal((tools.match(/sendPrompt\(/g) || []).length, 2, 'defined once and called from the press alone');
  assert.equal((tools.match(/\$emit\('prompt'/g) || []).length, 1);
  const send = script.slice(script.indexOf('    sendPrompt(prompt) {'), script.indexOf('    async unshare(kind) {'));

  assert.match(send, /this\.\$emit\('prompt', sharePromptSent\(prompt\)\);\n\s*this\.closeEntry\(\);/);
  assert.match(script, /emits: \['notice', 'error', 'prompt'\]/);

  // Up through the links to the rail, which sends it the way it sends the pull request view's prompts.
  const links = source('components/WorkspaceLinks.vue');

  assert.match(links, /emits: \['open', 'approval', 'notice', 'error', 'prompt'\]/);
  assert.match(links, /<WorkspaceTools[^>]*@prompt="\$emit\('prompt', \$event\)"/);
  const rail = source('components/WorkspaceRail.vue');

  assert.equal((rail.match(/<WorkspaceLinks\b[^>]*@prompt="onPrPrompt"/g) || []).length, 2, 'on a desktop and on a phone');
  assert.match(rail, /onPrPrompt\(sent\) \{\n\s*return this\.sendPrompt\('prompt', sent\);/);
  const sendPrompt = rail.slice(rail.indexOf('    async sendPrompt(key, sent) {'), rail.indexOf('    startsAgent(action) {'));

  // The coding agent first; then into the conversation on show or the work's, and a new one when there is none.
  assert.match(sendPrompt, /requireSetup\(\['agent'\]/);
  assert.match(sendPrompt, /await this\.say\('', sent\.text, true, '', sent\.title\);/);
  const say = source('stage-actions.ts');

  assert.match(say, /message: newest \? \{ conversation: newest\.id, prompt: text \} : \{\n\s*title, prompt: text, from, find: 'none',/);
});

test('the intro says what the sheet is and what it is for, and nothing of storage or handling', () => {
  for (const line of [STATIC_SHARE_COPY.what, STATIC_SHARE_COPY.why]) {
    assert.equal((line.match(/[.!?](\s|$)/g) || []).length, 1, `one sentence: ${ line }`);
    assert.doesNotMatch(line, /\b(stor(e|ed|age)|kept|keeps|token|secret|saved|handled|Installation|App)\b/i, line);
  }
  assert.match(script, /what:\s+STATIC_SHARE_COPY\.what,\n\s*why:\s+STATIC_SHARE_COPY\.why,/);
  assert.match(sheet, /\{\{ opened\.what \}\}[^]*\{\{ opened\.why \}\}/);
  assert.doesNotMatch(tools, /its dashboard and its Storybook, and any an agent made/);
});
