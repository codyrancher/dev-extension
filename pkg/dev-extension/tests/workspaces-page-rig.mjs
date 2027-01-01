// The Workspaces page mounted with its own script and template, over a list a test gives it.
import {
  Vue, compile, read, stub,
} from './sfc-mount-rig.mjs';
import { roomModule, workspacesRoom } from './room-rig.mjs';
import { CREATE_WORKSPACE_PROMPT } from '../make-prompts.mjs';
import { meRecordKeeps } from '../me-record.mjs';
import { workspaceCostIn } from '../conversation-cost.mjs';
import { conversationsOfAll } from '../conversation-person.mjs';
import { stopQuestion } from '../conversation-close.mjs';
import { ROLES, roleOf } from '../workspace-roles.mjs';
import { ago } from '../chat-state.mjs';
import { FIRST_RUN_EMPTY } from '../first-run-copy.mjs';
import * as inventory from '../workspace-inventory.mjs';
import { questionCheckingHolds } from '../workspace-holds.mjs';
import * as workspaceFilter from '../workspace-filter.mjs';
import { attentionRank } from '../stage-derive.mjs';
import { identityQuoted } from '../workspace-identity.mjs';

const UI = [
  'Box', 'Page', 'Row', 'Spacer', 'Stack', 'UiActionSheet', 'UiBanner', 'UiChip', 'UiDialog', 'UiDot', 'UiEmptyState', 'UiHeading',
  'UiIcon', 'UiInput', 'UiLink', 'UiLinkAction', 'UiSkeleton', 'UiTabBar', 'UiText',
];

/** A table as it draws: each row's cells, by its key. */
const UiRowTable = {
  props: ['columns', 'rows'],
  emits: ['press'],
  render() {
    return Vue.h('div', this.rows.map((row) => Vue.h('div', { 'data-row': row.key, 'data-still': String(!!row.still), onClick: (event) => event.target.dataset.row && this.$emit('press', row) }, this.columns.map((c, col) => Vue.h('div', { 'data-col': col }, this.$slots.cell({ row, col }))))));
  },
};
/** A split button as it draws: its face, then its caret's rows. */
const UiSplitButton = {
  props: ['options', 'menu', 'testid', 'label'],
  emits: ['pick'],
  render() {
    return Vue.h('div', { 'data-testid': this.testid, 'data-label': this.label }, [...this.options, ...(this.menu || []).filter((m) => m.label)].map((m) => Vue.h('button', { 'data-id': m.id, 'data-icon': m.icon || '', onClick: () => this.$emit('pick', m.id) }, m.label)));
  },
};

/**
 * The page over `list` (and `all`, as an administrator, `shared` with `me`), its agent path and its starts recorded; `room`
 * is room-rig.mjs's roomModule, `started` what a start answers, `holds` what a workspace is read to hold, and `over` what
 * the page is given instead of what is here.
 */
export function page({ start, list = [], all = null, shared = [], me = null, fresh = [], room = roomModule(), started = {}, narrow = false, holds = async() => ({ known: false }), over = {} } = {}) {
  const calls = { prompts: [], starts: [], deleted: [], holds: [] };
  const deps = {
    ...Object.fromEntries(UI.map((name) => [name, stub(name, { slots: name === 'Page' ? ['actions'] : [] })])),
    Page:               stub('Page', { slots: ['actions'] }),
    UiButton:           stub('UiButton', { tag: 'button' }),
    UiIconButton:       stub('UiIconButton', { tag: 'button' }),
    readPrefs:          async() => ({}),
    onPrefs:            () => () => {},
    patchPrefs:         async() => ({}),
    readKept:           () => '',
    writeKept:          () => {},
    ask:                { data: () => ({ asking: null }), methods: { askQuestion: async() => false, askText: async(question) => {
      calls.asked = question;

      return null;
    } } },
    MembersSheet:       stub('MembersSheet'),
    OpenFolderSheet:    stub('OpenFolderSheet'),
    WorkspacesFilterBar: stub('WorkspacesFilterBar'),
    TitleWords:         { props: ['text'], render() { return this.text; } },
    UiRowTable, UiSplitButton,
    CREATE_WORKSPACE_PROMPT,
    promptAgentWith:     (prompt, from, why, options) => {
      calls.prompts.push({ prompt, from, why, options });

      return start ? start() : Promise.resolve('conversation-1');
    },
    NarrowMixin:         { data: () => ({ narrow }) },
    subscribeNow:        () => () => {},
    everyWhileShown:     () => () => {},
    listAllWorkspaces:   async() => list,
    listWorkspacesAll:   async() => all || [],
    listSharedWorkspaces: async() => shared,
    takeRegistrar:       () => null,
    registrarState:      {},
    deleteWorkspace:     async(store, ...of) => {
      calls.deleted.push(of);
    },
    questionCheckingHolds,
    // Loaded on the press, which a test has no bundler for.
    workspaceTools:      {
      workspaceHolds: (...of) => {
        calls.holds.push(of);

        return holds(...of);
      },
    },
    ...workspacesRoom(room, async(...of) => {
      calls.starts.push(of);

      return started;
    }),
    meNow:               { record: me },
    readMe:              async() => null,
    installState:        { admin: !!all },
    meRecordKeeps,
    listApps:            async() => [],
    watch:               () => () => {},
    // Its machines (designs/machines): none here, so Create workspace is the plain button.
    nudge:                          () => {},
    machinesIn:                     () => [],
    machineWorkspacePath:           (name) => `/dev/c/_/machine-workspaces/${ name }`,
    machineConversationRoute:       () => null,
    removeMachineWorkspace:         async() => ({ removed: true }),
    showMachineNotice:              () => false,
    machineWorkspaceRemoveQuestion: () => ({}),
    onConversations:     (cb) => (cb({ conversations: [] }), () => {}),
    restConversation:    async() => {},
    workspaceStatuses:   async() => {},
    knownStatus:         () => null,
    statusLine:          () => '',
    stageName:           () => '',
    attentionTone:       () => '',
    attentionReason:     () => '',
    workspaceTitle:      (w) => w.title || w.name,
    identityQuoted,
    unread:              (name) => fresh.includes(name),
    loadSeen:            async() => {},
    agentLabel:          () => '',
    agentOf:             () => null,
    statusDoc:           { at: 1 },
    workspaceCostIn,
    conversationsOfAll,
    stopQuestion,
    ROLES,
    roleOf,
    ago,
    FIRST_RUN_EMPTY,
    ...inventory,
    ...workspaceFilter,
    attentionRank,
    LEGACY_WORKSPACE_APPS: [],
    DEV_PRODUCT:           'dev',
    BLANK_CLUSTER:         '_',
    WORKSPACE_ROUTE:       'workspace',
    WORKSPACES_ROUTE:      'workspaces',
    MY_WORK_ROUTE:         'my-work',
    ...over,
  };

  return { calls, Page: compile('pages/WorkspacesPage.vue', deps, read('pages/WorkspacesPage.vue').replace("await import('../workspace-tools')", 'workspaceTools')) };
}

/** Mounted with `query` as its route's, as the router gives it. */
export function mounted(Page, query = {}) {
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => Vue.h(Page, { ref: 'page' }) });

  const pushed = [];

  const route = Vue.reactive({ name: 'workspaces', query });

  app.config.globalProperties.$route = route;
  app.config.globalProperties.$router = { push: (to) => pushed.push(to), replace: async(to) => Object.assign(route, { query: to.query }) };
  app.config.globalProperties.$store = {};
  app.directive('clean-tooltip', {});
  const root = app.mount(host);

  return {
    host,
    pushed,
    route,
    view:   root.$refs.page,
    button: () => host.querySelector('[data-testid="dev-workspaces-create"]'),
    unmount() {
      app.unmount();
      host.remove();
    },
  };
}
