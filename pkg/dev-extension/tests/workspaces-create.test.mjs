// The Workspaces page's header (the person, 2026-12-20): "Remove the members button, it should be a create workspace
// button and it should just have the same pattern of opening an agent with a prefilled prompt." The page is mounted
// with its own script and template; the prompt's words are make-prompts.mjs's, and the agent is opened the way the side
// menu's Workspaces heading opens it (promptAgentWith, from `new-workspace`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, stub, flush, click,
} from './sfc-mount-rig.mjs';
import { makePrompt } from '../make-prompts.mjs';
import { meRecordKeeps } from '../me-record.mjs';
import { workspaceCostIn } from '../conversation-cost.mjs';
import { stopQuestion } from '../conversation-close.mjs';
import { ROLES, roleOf } from '../workspace-roles.mjs';
import { ago } from '../chat-state.mjs';
import { FIRST_RUN_EMPTY } from '../first-run-copy.mjs';
import * as inventory from '../workspace-inventory.mjs';
import { attentionRank } from '../stage-derive.mjs';

const UI = [
  'Box', 'Page', 'Row', 'Stack', 'UiActionSheet', 'UiBanner', 'UiChip', 'UiDialog', 'UiDot', 'UiEmptyState', 'UiHeading',
  'UiInput', 'UiLink', 'UiRowTable', 'UiSkeleton', 'UiSplitButton', 'UiTabBar', 'UiText',
];

/** The page with nothing listed, its agent path recorded: `facts` is what refreshPromptFacts reads in. */
function page({ facts = { issue: null, defaultRepo: '' }, start } = {}) {
  const calls = { refreshed: 0, prompts: [] };
  let known = { issue: null, defaultRepo: '' };
  const deps = {
    ...Object.fromEntries(UI.map((name) => [name, stub(name, { slots: name === 'Page' ? ['actions'] : [] })])),
    Page:               stub('Page', { slots: ['actions'] }),
    UiButton:           stub('UiButton', { tag: 'button' }),
    ask:                { data: () => ({ asking: null }), methods: { askQuestion: async() => false } },
    MembersSheet:       stub('MembersSheet'),
    // drawer-prompts.ts: the prompt is made from what was last read, so it has to be read first.
    refreshPromptFacts: async() => {
      calls.refreshed += 1;
      known = facts;
    },
    headingPromptNow:    (kind) => makePrompt(kind, known),
    promptAgentWith:     (prompt, from, why) => {
      calls.prompts.push({ prompt, from, why });

      return start ? start() : Promise.resolve('conversation-1');
    },
    NarrowMixin:         { data: () => ({ narrow: false }) },
    subscribeNow:        () => () => {},
    listAllWorkspaces:   async() => [],
    listWorkspacesAll:   async() => [],
    listSharedWorkspaces: async() => [],
    markWorkspaceSeen:   async() => {},
    takeRegistrar:       () => null,
    registrarState:      {},
    deleteWorkspace:     async() => {},
    setWorkspaceRunning: async() => {},
    meNow:               { record: null },
    readMe:              async() => null,
    installState:        { admin: false },
    meRecordKeeps,
    listApps:            async() => [],
    watch:               () => () => {},
    // Its machines (designs/machines): none here, so Create workspace is the plain button.
    makePrompt,
    nudge:                          () => {},
    machinesIn:                     () => [],
    machineWorkspacePath:           (name) => `/dev/c/_/machine-workspaces/${ name }`,
    machineConversationRoute:       () => null,
    removeMachineWorkspace:         async() => ({ removed: true }),
    machineWorkspaceRemoveQuestion: () => ({}),
    onConversations:     () => () => {},
    restConversation:    async() => {},
    workspaceStatuses:   async() => {},
    knownStatus:         () => null,
    statusLine:          () => '',
    stageName:           () => '',
    attentionTone:       () => '',
    attentionReason:     () => '',
    workspaceTitle:      (w) => w.name,
    unread:              () => false,
    loadSeen:            async() => {},
    agentLabel:          () => '',
    agentOf:             () => null,
    statusDoc:           { at: 1 },
    workspaceCostIn,
    stopQuestion,
    ROLES,
    roleOf,
    ago,
    FIRST_RUN_EMPTY,
    ...inventory,
    attentionRank,
    LEGACY_WORKSPACE_APPS: [],
    DEV_PRODUCT:           'dev',
    BLANK_CLUSTER:         '_',
    WORKSPACE_ROUTE:       'workspace',
    MY_WORK_ROUTE:         'my-work',
  };

  return { calls, Page: compile('pages/WorkspacesPage.vue', deps) };
}

/** Mounted with `query` as its route's, as the router gives it. */
function mounted(Page, query = {}) {
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => Vue.h(Page) });

  app.config.globalProperties.$route = { query };
  app.config.globalProperties.$store = {};
  app.directive('clean-tooltip', {});
  app.mount(host);

  return {
    host,
    button: () => host.querySelector('[data-testid="dev-workspaces-create"]'),
    unmount() {
      app.unmount();
      host.remove();
    },
  };
}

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

test('pressing it opens a new agent conversation with the workspace prompt in its box, read after the person\'s issue', async(t) => {
  const { Page, calls } = page({ facts: { issue: { repo: 'example/app', number: 42 }, defaultRepo: 'example/app' } });
  const shown = mounted(Page);

  t.after(() => shown.unmount());
  await flush();
  click(shown.button());
  await flush();
  assert.equal(calls.refreshed, 1, 'what the prompt names is read first');
  assert.deepEqual(calls.prompts, [{
    prompt: 'Create a workspace to fix example/app#42',
    from:   'new-workspace',
    why:    'Prompting an agent starts your coding agent.',
  }], 'the side menu\'s path, with the prompt it would offer');
});

test('with no issue known, the prompt names the default repository', async(t) => {
  const { Page, calls } = page({ facts: { issue: null, defaultRepo: 'example/app' } });
  const shown = mounted(Page);

  t.after(() => shown.unmount());
  await flush();
  click(shown.button());
  await flush();
  assert.equal(calls.prompts[0].prompt, makePrompt('workspace', { defaultRepo: 'example/app' }).prompt);
  assert.equal(calls.prompts[0].prompt, 'Create a workspace in example/app');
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
