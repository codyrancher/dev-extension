import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makePrompt, drawerPrompts } from '../make-prompts.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const read = source;

test('each heading suggests a prompt naming what it makes', () => {
  assert.deepEqual(makePrompt('workspace', { issue: { repo: 'octocat/reading-list', number: 1 } }), { what: 'workspace', prompt: 'Create a workspace to fix octocat/reading-list#1' });
  assert.deepEqual(makePrompt('workspace', { defaultRepo: 'octocat/reading-list' }), { what: 'workspace', prompt: 'Create a workspace in octocat/reading-list' });
  assert.doesNotMatch(read('make-prompts.mjs'), /rancher\/dashboard|#12345/, 'no literal repository or number (onboarding P4, R16)');
  assert.deepEqual(drawerPrompts({ customize: 'On My Work, hide Dependabot', defaultRepo: 'octocat/reading-list' }), ['What should I work on first?', 'On My Work, hide Dependabot', 'Create a workspace in octocat/reading-list']);
  assert.deepEqual(makePrompt('rancher', { rancherVersion: 'v2.15.1' }), { what: 'Rancher', prompt: 'Create a Rancher called demo on v2.15.1' });
  assert.match(makePrompt('rancher').prompt, /on the latest release$/, 'no version known still reads as a prompt');
  assert.equal(makePrompt('cluster'), null);
});

test('the nav\'s Workspaces and Ranchers headings have no +, and open the prompt card on hover and focus', () => {
  const sidebar = source('components/DevSidebar.vue');

  for (const [label, kind] of [['Workspaces', 'workspace'], ['Ranchers', 'rancher']]) {
    const at = sidebar.indexOf(`label="${ label }"`);
    const head = sidebar.slice(at, sidebar.indexOf('/>', at));

    assert.doesNotMatch(head, /create-label|@create/, `${ label } has no create control`);
    assert.match(head, new RegExp(`@mouseenter="showMakePrompt\\('${ kind }', \\$event\\)"`));
    assert.match(head, new RegExp(`@focus="showMakePrompt\\('${ kind }', \\$event\\)"`));
    assert.match(head, /tabindex="0"/);
    assert.match(head, /@blur="hideCard"/);
    assert.match(head, /\bhint\n/);
    assert.match(head, new RegExp(`:open="card\\?\\.item\\?\\.id === 'make:${ kind }'"`));
  }
  assert.doesNotMatch(sidebar, /askingRancher|makeRancher|newRancher|openCreateWorkspace/, 'the forms they opened are gone from the nav');
  assert.match(sidebar, /To create a new \{\{ card\.item\.make\.what \}\} you can try\n\s*<UiLink\n\s*href="#"\n\s*data-testid="dev-make-prompt-agent"\n\s*@click\.prevent="promptAgent\(card\.item\)"\n\s*>\n\s*prompting an agent\n\s*<\/UiLink>\n\s*with:/);
  assert.match(sidebar, /<UiCopyText\n\s*:text="card\.item\.make\.prompt"\n\s*mono\n\s*label="Copy the prompt"/, 'the prompt is text that copies when pressed, not a box in the card');
  assert.doesNotMatch(sidebar, /Ctrl\+Shift\+`/, 'no shortcut footnote');
  assert.match(sidebar, /await startAgentConversationWith\(item\.make\.prompt, `new-\$\{ item\.kind \}`\)/);
  assert.match(sidebar, /<Box\n\s*v-if="mode === 'nav'"\n\s*:shrink="false"\n\s*data-testid="dev-ranchers"/, 'a long workspace list does not squeeze the Ranchers rows');
});

test('"prompting an agent" makes a panel conversation with the prompt as its draft, then shows it', () => {
  const overlay = source('overlay.ts');
  const fn = overlay.slice(overlay.indexOf('export async function startAgentConversationWith('), overlay.indexOf('export function registerAgentOverlay('));
  // `openAsked` shows it with the cursor in its box (the panel's `show`); on a phone, in the conversation dialog.
  const order = ["startAgentSession('panel', from)", 'writeDraft(id, prompt)', 'instance.setOpen?.(true)', 'instance.refresh?.()', 'instance.openAsked?.(id, { wasOpen, focus: true })'].map((s) => fn.indexOf(s));

  assert.ok(order.every((at) => at > 0), 'every step is there');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'the draft is written before the chat is drawn, and shown after the panel has heard of it');
});

test('every hover card points at its row, carries its actions in its title row, and keeps its meters aligned', () => {
  const card = source('components/HoverCard.vue');
  const sidebar = source('components/DevSidebar.vue');
  const list = source('components/DevList.vue');
  const button = source('ui/base/UiIconButton.vue');

  assert.match(card, /:anchor="card\.anchor"\n\s*pointer\n/);
  assert.match(card, /min-width="240px"/);
  assert.doesNotMatch(card, /<Divider/, 'no rule inside a card');
  assert.match(card, /justify="between"\n\s*>\n\s*<UiText\n\s*v-if="card\.title"[\s\S]*?<slot name="actions" \/>/, 'the actions end the title row');
  assert.ok(card.indexOf('<slot name="actions" />') < card.indexOf('v-for="link in card.links"'), 'not a footer');
  for (const what of ['memory', 'disk']) {
    assert.match(sidebar, new RegExp(`:value-text="amount\\(card\\.item\\.room\\.${ what }Free, card\\.item\\.room\\.${ what }Total\\)"\\n\\s*value-width="96px"`));
  }
  // The same size, the glyphs on the edge; muted, but for delete, which is the error color.
  const actions = sidebar.slice(sidebar.indexOf('v-if="!card.item.make"'), sidebar.indexOf('</HoverCard>'));

  assert.deepEqual(actions.match(/tone="[a-z]+"/g), ['tone="error"']);
  assert.doesNotMatch(actions, /<UiLink/);
  assert.equal((actions.match(/size="sm"\n\s*bleed/g) || []).length, 2, 'copy and delete; the address is the link');
  assert.doesNotMatch(actions, /aria-label="Open it"/);
  assert.match(sidebar, /<UiLink\n\s*:href="card\.item\.url"\n\s*external\n\s*data-testid="dev-rancher-url"\n\s*>\n\s*\{\{ card\.item\.url \}\}/);
  assert.match(sidebar, /const lines = \[rancher\.url \? '' : rancher\.detail, rancher\.room\?\.summary\]\.filter\(Boolean\);/, 'the address is not also a line');
  assert.match(sidebar, /card: {3}\{ title: title \|\| workspace\.name, lines/, 'a workspace card is titled by what it is about, not its name');
  assert.match(actions, /aria-label="Delete this Rancher, with its cluster and node"\n\s*tone="error"/);
  assert.match(list, /icon="icon-delete"\n\s*:aria-label="`Delete \$\{ card\.item\.label \}`"\n\s*tone="error"\n\s*size="sm"\n\s*bleed/);
  assert.match(button, /&--bleed:last-child  \{ margin-right: calc\(-1 \* var\(--ui-icon-btn-inset\)\); \}/);
  assert.doesNotMatch(sidebar, /verify-auth|GitHub app callbacks/, 'the Rancher card says nothing about sign-in');
});

test('UiCopyText copies its text on press, set off as a quote rather than boxed; a hint row keeps the default cursor', () => {
  const copy = source('ui/base/UiCopyText.vue');
  const item = source('ui/base/UiNavItem.vue');

  // The clipboard, through the copy every control shares (ui/copy.mjs): a refusal selects the text instead.
  assert.match(copy, /await copyOrSelect\(this\.text, \{ select: this\.\$refs\.text \}\) !== 'copied'/);
  assert.match(source('ui/copy.mjs'), /await clipboard\.writeText\(text\);/);
  // The bar is a control's edge since 2026-11-27 (WCAG 1.4.11): `--dev-control-border`, 3:1 on its ground.
  assert.match(copy, /border:\s+none;\n(\s+\/\/[^\n]*\n)?\s+border-left:\s+2px solid var\(--dev-control-border\);\n\s+border-radius:\s+0;\n\s+background:\s+transparent;/, 'a quote bar, not a box');
  assert.match(copy, /role="status"\n\s*>\{\{ copied \? 'Copied' : '' \}\}/);
  assert.match(source('ui/base/index.ts'), /UiCopyText/);
  assert.match(source('ui/catalog.json'), /"UiCopyText": \{/);
  assert.match(item, /&--hint \{\n\s+&:hover \{/);
  assert.doesNotMatch(item, /cursor: help/);
});

test('the agent is told how to make what the headings suggest asking for', () => {
  const guide = source('seed/agent/session-claude.md');

  assert.match(guide, /## Making a workspace or a Rancher/);
  assert.match(guide, /POST \$API\/workspaces/);
  assert.match(guide, /\/seed\/rancher-ec2\.mjs create <name>/);
});

test('a fix\'s Code stage offers only its own action, not Verify the fix or Demonstrate it', () => {
  const rail = source('workspace-rail.ts');
  const fix = rail.slice(rail.indexOf("if (kind === 'fix') {", rail.indexOf('export function skillsFor(')));
  const code = fix.slice(fix.indexOf("case 'code':"), fix.indexOf("case 'draft':"));

  assert.match(code, /return \[\];/);
  assert.doesNotMatch(rail, /'Verify the fix'|'Demonstrate it'/);
});

test('no Tools row: the static site share is a review link, after the change it serves', () => {
  // ── workspace design (2026-11-27) ── the review links are WorkspaceLinks, drawn in the actions row on a
  // desktop and last on a phone; the share is one of them, after what came back and before GitHub's links.
  const rail = source('components/WorkspaceRail.vue');
  const links = source('components/WorkspaceLinks.vue');
  const tools = links.lastIndexOf('<WorkspaceTools');

  assert.equal((rail.match(/<WorkspaceTools\b/g) || []).length, 0, 'not on the rail itself');
  // Phase 6: WorkspaceLinks mounts WorkspaceTools in mutually exclusive `v-if="nothing"` and `v-if="!nothing"` branches so ?open=tools works even when nothing else is shown.
  assert.equal((links.match(/<WorkspaceTools\b/g) || []).length, 2, 'mounted in mutually exclusive nothing / !nothing branches of links');
  assert.equal((rail.match(/<WorkspaceLinks\b/g) || []).length, 2, 'the links in one place or the other, by width');
  assert.match(rail, /<WorkspaceLinks\n\s*v-if="narrow"/);
  assert.ok(tools > 0 && tools < links.indexOf('v-for="link in linked"'), 'before the issue and PR links');
  assert.ok(links.indexOf('v-for="link in links"') < tools, 'after Pull request and The change');
  assert.match(links, /\(!!this\.workspace\.preview \|\| this\.isViewer\) && !this\.sections\.length/);

  const own = source('components/WorkspaceTools.vue');

  assert.match(own, /data-testid="dev-for-review-share"\n\s*@click="openEntry\(sharesEntry\)"/);
  assert.match(own, /Static site\n\s*<\/UiLinkAction>/);
});

test('the workspace page has no info banner: an action\'s result is on its button, and only an error takes the banner\'s place', () => {
  const rail = source('components/WorkspaceRail.vue');

  assert.doesNotMatch(rail, /<(?:Ui)?Banner\n\s*v-if="notice"/);
  // ── workspace design (2026-11-27) ── the library's UiBanner, not Rancher's Banner imported round it.
  assert.match(rail, /<UiBanner\n\s*v-if="error"\n\s*:color="errorTone"\n\s*:label="error"/);
  assert.match(rail, /<UiText\n\s*sr-only\n\s*role="status"\n\s*>\n\s*\{\{ notice \}\}/, 'still said to a screen reader');
  assert.match(rail, /await this\[action\.run\]\(action\.arg\);\n\s*this\.finished\(action\.run\);/);
  assert.match(rail, /await this\.say\(title, text, !button\.fresh, title, button\.label\);\n\s*this\.finished\(button\.skill\);/);
  // The stage's one split button says it on its face (the person, 2026-11-27: the actions are one split button).
  assert.match(rail, /v-else-if="railDone"\n\s*name="icon-checkmark"/);
  assert.match(rail, /\{\{ railDone \? doneLabel\(\) : \(face \? face\.label : 'Edit actions…'\) \}\}/);
  assert.match(source('ui/base/UiText.vue'), /&--sr-only \{[\s\S]*?clip:\s+rect\(0 0 0 0\);/);
});

test('a workspace conversation on a phone is the conversation dialog over the page and its header', () => {
  const rail = source('components/WorkspaceRail.vue');
  const box = source('ui/layout/Box.vue');

  // The dialog every conversation opens in (ConversationModal: UiModal `fill`, × and the Terminal/Chat switch in its header), taken to the body.
  assert.match(rail, /<ConversationModal\n\s*v-if="narrow && phoneChat"\n\s*:title="phoneChatName"\n\s*:about="workspace\.name"\n\s*@close="closePhoneChat"/);
  assert.match(rail, /<Box\n\s*fill\n\s*:data-conversation="phoneChat"\n\s*>/, 'a link lands in it (landOnConversation)');
  assert.match(box, /&--sheet \{\n\s*position:\s+fixed;\n\s*inset:\s+0;\n\s*z-index:\s+200;/, 'above the shell header (100), under the drawer and modals');
});
