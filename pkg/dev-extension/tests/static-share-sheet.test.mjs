// The Static site sheet (the person, 2026-12-05: "Since I've been just using static shares now I don't think we need
// these specific ones. When we don't have any maybe we should just provide an example prompt for creating a rancher or
// storybook share."): no fixed dashboard and Storybook cards with their Build and share buttons, one list of every
// share the workspace has, and two prompts when it has none, each sent to the workspace's conversation on a press and
// copyable. Each row is its icon, its name and its link, with a status word only while it is not serving (the same
// day: "I don't think we need the open button or the copy button since we have a link. We could also omit what
// created it.").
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
  assert.match(sheet, /<UiList\n\s*v-if="sites\.length"/);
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

test('one list: an agent\'s share is its icon, its name and its link, and says nothing of who made it', () => {
  const [row, ...rest] = staticSites({
    agentMade: [{
      name: 'share-lte-hybrid-vtol-hv2', suffix: 'hv2', host: 'h.example', url: 'https://h.example', hostedOn: 'c-1',
    }],
  });

  assert.equal(rest.length, 0);
  assert.deepEqual(row, {
    key: 'agent:share-lte-hybrid-vtol-hv2', testid: 'static-site-agent', title: 'hv2', icon: 'icon-globe', href: 'https://h.example', status: '', statusText: '', statusTone: '', statusTitle: '',
  }, 'no status word, no Release, no maker');
  assert.equal(staticSites({ agentMade: [{ name: 'share-x-a', suffix: '', url: '' }] })[0].title, 'share-x-a', 'no suffix: its name');
  assert.equal(staticSites({ agentMade: [{ name: 'share-x-a', suffix: 'a', url: '' }] })[0].href, '', 'no public name yet: no link');
});

test('one list: a share the sheet built before lists like any other, with a status word only while it is not serving', () => {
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
  });

  assert.deepEqual(sites.map((s) => s.key), ['site:dashboard', 'site:storybook', 'agent:share-w-rc']);
  const [dashboard, storybook] = sites;

  assert.deepEqual(dashboard, {
    key: 'site:dashboard', testid: 'static-site-dashboard', title: 'Rancher dashboard', icon: 'icon-longhorn', href: 'https://preview-w.dev-extension.1-2-3-4.sslip.io', status: 'serving', statusText: '', statusTone: '', statusTitle: '',
  }, 'serving: the link says it all');
  assert.equal(storybook.href, 'https://here/proxy/');
  assert.equal(storybook.statusText, 'failed');
  assert.equal(storybook.statusTone, 'error');
  assert.equal(storybook.statusTitle, 'Failed to prepare (Error)', 'why, on hover');
  const building = staticSites({ shares: { dashboard: { exists: true, state: 'building', host: '', url: '', detail: 'Waiting for a pod' } } })[0];

  assert.deepEqual([building.statusText, building.statusTone, building.statusTitle], ['building', 'attention', '']);
  assert.equal(staticSites({ shares: { dashboard: { exists: true, state: '', host: '', url: '' } } })[0].statusText, 'building', 'no state yet: building');
  for (const site of sites) {
    assert.ok(!('facts' in site) && !('kind' in site) && !('agent' in site), 'no Talks to, no Release, no maker');
  }
});

test('the sheet draws a row as its icon, its name and its link, in one loop, and nothing more', () => {
  assert.match(sheet, /<UiList\n\s*v-if="sites\.length"\n\s*boxed/);
  assert.match(sheet, /<UiListRow\n\s*v-for="site in sites"\n\s*:key="site\.key"\n\s*:data-testid="site\.testid"/);
  assert.match(sheet, /<template #lead>\n\s*<UiIcon :name="site\.icon" \/>/);
  assert.match(sheet, /\{\{ site\.title \}\}/);
  // The link is how a share opens: in a new tab (UiLink's external, which adds rel="noopener noreferrer"), a thumb's
  // target on a phone.
  assert.match(sheet, /<UiLink\n\s*v-if="site\.href"\n\s*:href="site\.href"\n\s*external\n\s*touch\n[^>]*>\n\s*\{\{ site\.href \}\}/);
  assert.match(source('ui/base/UiLink.vue'), /:target="external \? '_blank' : undefined"\n\s*:rel="external \? 'noopener noreferrer' : undefined"/);
  // A status word only where there is one to say, beside the name.
  assert.match(sheet, /\{\{ site\.title \}\}\n\s*<\/UiText>\n\s*<UiBadge\n\s*v-if="site\.statusText"\n\s*:tone="site\.statusTone"\n\s*:title="site\.statusTitle"/);
  // Gone: Open, the link's copy control, the Address label, who made it, the skill line, Release and Talks to.
  const rows = sheet.slice(sheet.indexOf('<UiList'), sheet.indexOf('</UiList>'));

  assert.doesNotMatch(rows, /<UiButton|<UiCopyButton|<UiFacts|Open\b|Address|made by|agent|skill|managed where|Release|unshare|Talks to/i);
  assert.doesNotMatch(tools, /static-site-copy-link|shareBusy|unshare\(|removePreview|listRanchers/);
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
  const send = script.slice(script.indexOf('    sendPrompt(prompt) {'), script.indexOf('    leaseMinutes() {'));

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
