// The Workspaces page's header (the person, 2026-12-20): "Remove the members button, it should be a create workspace
// button and it should just have the same pattern of opening an agent with a prefilled prompt." The page is mounted
// with its own script and template; the prompt's words are make-prompts.mjs's, and the agent is opened the way the side
// menu's Workspaces heading opens it (promptAgentWith, from `new-workspace`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, flush, click, read,
} from './sfc-mount-rig.mjs';
import { page, mounted } from './workspaces-page-rig.mjs';
import { CREATE_WORKSPACE_PROMPT } from '../make-prompts.mjs';

test('the header offers Create workspace, as the page\'s primary action, and no Members', async(t) => {
  const { Page } = page();
  const shown = mounted(Page);

  t.after(() => shown.unmount());
  await flush();
  const button = shown.button();

  assert.ok(button, 'Create workspace is in the header');
  assert.equal(button.textContent.trim(), 'Create workspace');
  assert.equal(button.getAttribute('variant'), 'primary');
  assert.equal(shown.host.querySelector('[data-stub="Page"]').getAttribute('phone-actions'), 'foot', 'on a phone it sits at the foot, as the header\'s action did');
  assert.equal(shown.host.querySelector('[testid="dev-workspaces-members-btn"]'), null, 'no Members button');
  assert.doesNotMatch(shown.host.textContent, /Members/);
  assert.equal(shown.host.querySelector('[data-stub="MembersSheet"]'), null, 'no sheet until it is asked for');
});

test('pressing it opens a new agent conversation with "Create a workspace to fix " in its box: no issue, the space kept', async(t) => {
  const { Page, calls } = page();
  const shown = mounted(Page);

  t.after(() => shown.unmount());
  await flush();
  click(shown.button());
  await flush();
  assert.deepEqual(calls.prompts, [{
    prompt:  'Create a workspace to fix ',
    from:    'new-workspace',
    why:     'Prompting an agent starts your coding agent.',
    options: { typing: true },
  }], 'the side menu\'s path, with the words the person finishes, the box to take the cursor on a phone too');
  assert.equal(CREATE_WORKSPACE_PROMPT, 'Create a workspace to fix ', 'the space after "fix" is where the person types the issue');
});

test('the page reads nothing to make its prompt: no issue of My Work\'s, no repository', () => {
  const source = read('pages/WorkspacesPage.vue');

  assert.doesNotMatch(source, /refreshPromptFacts|headingPromptNow|drawer-prompts/);
  assert.match(source, /await promptAgentWith\(CREATE_WORKSPACE_PROMPT, 'new-workspace', 'Prompting an agent starts your coding agent\.', \{ typing: true \}\);/);
});

test('while the agent opens the button spins, and a second press starts nothing', async(t) => {
  let finish;
  const { Page, calls } = page({ start: () => new Promise((resolve) => (finish = resolve)) });
  const shown = mounted(Page);

  t.after(() => shown.unmount());
  await flush();
  assert.equal(shown.button().getAttribute('busy'), 'false');
  click(shown.button());
  await flush();
  assert.equal(shown.button().getAttribute('busy'), 'true');
  click(shown.button());
  await flush();
  assert.equal(calls.prompts.length, 1, 'one conversation for two presses');
  finish('conversation-1');
  await flush();
  assert.equal(shown.button().getAttribute('busy'), 'false');
  click(shown.button());
  await flush();
  assert.equal(calls.prompts.length, 2, 'pressable again once it has opened');
});

test('an agent that cannot be opened says why on the page, and the button comes back', async(t) => {
  const { Page } = page({ start: () => Promise.reject(new Error('The agent could not start.')) });
  const shown = mounted(Page);

  t.after(() => shown.unmount());
  await flush();
  click(shown.button());
  await flush(8);
  assert.equal(shown.host.querySelector('[data-stub="UiBanner"]')?.getAttribute('label'), 'The agent could not start.', 'the page\'s own error line');
  assert.equal(shown.button().getAttribute('busy'), 'false');
});

test('the inbox\'s Open Members (?open=members) still opens the members sheet here', async(t) => {
  const { Page } = page();
  const shown = mounted(Page, { open: 'members' });

  t.after(() => shown.unmount());
  await flush();
  assert.ok(shown.host.querySelector('[data-stub="MembersSheet"]'), 'the sheet is open');
  assert.ok(shown.button(), 'and the header still offers Create workspace');
});

test('pressed in the bell while the page is on show, Open Members opens the sheet, and again once that was closed', async(t) => {
  const { Page } = page();
  const shown = mounted(Page);
  const sheet = () => !!shown.host.querySelector('[data-stub="MembersSheet"]');

  t.after(() => shown.unmount());
  await flush();
  assert.equal(sheet(), false);
  for (const press of ['the first', 'the second']) {
    shown.route.query = { open: 'members' };
    await flush();
    assert.equal(sheet(), true, press);
    shown.view.closeMembers();
    await flush();
    assert.deepEqual([sheet(), shown.route.query], [false, {}], press);
  }
  // The address of the page the person goes to, whose own the link is.
  Object.assign(shown.route, { name: 'workspace', query: { open: 'members' } });
  await flush();
  assert.equal(sheet(), false);
});

test('the prompt reaches the box as it is, trailing space and all, and the box takes the cursor at its end', async() => {
  const { readDraft, writeDraft } = await import('../page-memory.mjs');
  const kept = new Map();
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };

  // startAgentConversationWith keeps it as the new conversation's draft (page-memory.mjs) ...
  writeDraft('agent-7', CREATE_WORKSPACE_PROMPT, { store, now: 1_000, owner: 'u-a' });
  assert.equal(readDraft('agent-7', { store, now: 2_000, owner: 'u-a' }), 'Create a workspace to fix ', 'the space after "fix" is kept');

  // ... handed on untouched by promptAgentWith and startAgentConversationWith ...
  const overlay = read('overlay.ts');
  const start = overlay.slice(overlay.indexOf('export async function startAgentConversationWith('), overlay.indexOf('export function registerAgentOverlay('));

  assert.match(start, /return startAgentConversationWith\(prompt, from, \{ typing \}\);/);
  assert.match(start, /\n {2}writeDraft\(id, prompt\);\n/);
  assert.match(start, /instance\.openAsked\?\.\(id, \{ wasOpen, focus: true, typing \}\);/, 'asked to take the cursor');
  // ... and the box shows the draft as it was kept (chat-focus.test.mjs runs takeFocus and onBoxFocus themselves).
  // In Chromium, at 1440x900 and at 390x844 with touch, a value set and a focus a second after a press leave the
  // caret at the end, after the space.
  const pane = read('components/ChatPane.vue');
  const takeFocus = pane.slice(pane.indexOf('    takeFocus() {'), pane.indexOf('    logEl() {'));

  assert.match(takeFocus, /const saved = readDraft\(this\.paneId\);\n\n {6}if \(saved && !this\.draft\) \{\n {8}this\.draft = saved;/);
  assert.match(takeFocus, /focusUnlessBusy\(this\.boxEl\(\)\)/);
  assert.match(read('chat-conversation.ts'), /const draft = ref\(readDraft\(paneId\.value\)\);/, 'a pane made after the draft starts with it');
});

test('the box (UiTextarea) given the prompt and focused has its caret at the end, after the space', async(t) => {
  const UiTextarea = compile('ui/base/UiTextarea.vue', {});
  const host = document.createElement('div');

  document.body.appendChild(host);
  const draft = Vue.ref('');
  const app = Vue.createApp({ render: () => Vue.h(UiTextarea, { modelValue: draft.value, rows: 1 }) });

  app.directive('clean-tooltip', {});
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });
  const box = host.querySelector('textarea');

  // The order ChatPane's takeFocus has: the kept draft into the box, then the cursor.
  box.focus();
  box.setSelectionRange(0, 0);
  draft.value = CREATE_WORKSPACE_PROMPT;
  await flush();
  box.blur();
  box.focus();
  assert.equal(box.value, 'Create a workspace to fix ');
  assert.deepEqual([box.selectionStart, box.selectionEnd], [box.value.length, box.value.length], 'the caret after the space');
  assert.equal(document.activeElement, box);
});
