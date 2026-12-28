// The Hooks page (pages/HooksPage.vue) mounted over whatever hooks a test gives it, its reads and writes replaced by the
// test's own. Not a test file: hooks-page-render, and the pins on what the page shows, read it.
import {
  Vue, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';
import { detectStockCollision } from '../hooks/page-lookup.mjs';
import { hookPromptHelp } from '../hooks/prompt-help.mjs';
import * as toolYaml from '../hooks/tool-yaml.mjs';
import * as uiState from '../hooks/ui-state.mjs';

const SLOTS = ['title', 'badges', 'meta', 'actions', 'detail', 'quote', 'fix'];
const UI = [
  'Box', 'Page', 'Row', 'Section', 'Stack', 'UiBadge', 'UiButton', 'UiDialog', 'UiInput', 'UiLink', 'UiList', 'UiListRow', 'UiQuote',
  'UiSkeleton', 'UiStatusLine', 'UiText',
];

/** The split button, its options drawn as buttons under its face. */
const UiSplitButton = {
  inheritAttrs: false,
  props:        ['options', 'testid', 'label', 'pulse'],
  emits:        ['pick'],
  render() {
    return Vue.h('div', { 'data-stub': 'UiSplitButton', 'data-testid': this.testid, 'data-pulse': String(!!this.pulse), ...this.$attrs }, [
      this.$slots.default?.(),
      ...this.options.map((o) => Vue.h('button', { 'data-option': o.id, onClick: () => this.$emit('pick', o.id) }, o.label)),
    ]);
  },
};

/** Mount the page over `state` (loader.ts's hooksState) with `deps` in place of what it imports. */
export async function mountHooksPage({ state = {}, props = {}, admin = true, deps = {}, settings = {}, source } = {}) {
  const hooksState = Vue.reactive({
    ready: true, loading: false, loadError: '', tabState: 'on', tabSource: 'default', clusterEnabled: true, adminOffBy: '',
    cannotRun: '', hooks: [], statuses: {}, versionBump: 0, lastOwner: 'person', ...state,
  });
  const none = async() => undefined;
  const component = compile('pages/HooksPage.vue', {
    isAdminUser: () => admin,
    currentUserId: async() => 'u-one', getMyHooksContext: async() => null, OUR_VERSION: '0.0.0-rig',
    readMyHooksRepo: async() => null, saveMyHooksRepo: none, pushMyHooksRepo: none, pullMyHooksRepo: none,
    DEV_PRODUCT: 'dev', BLANK_CLUSTER: '_', MY_WORK_ROUTE: 'my-work', TOOLS_ROUTE: 'tools',
    STOCK_ROUTES: { reports: { path: 'reports' } },
    hooksState, refreshMyHooks: none, toggleHooksInTab: none, turnHooksOnForEveryone: none, toggleSingleHook: none, deleteSingleHook: none,
    detectStockCollision, hookPromptHelp, ...toolYaml, ...uiState,
    promptAgentWith: none, settingsSource: { settings }, allTools: async() => [],
    HookPromptHelp: stub('HookPromptHelp'), HookVersionsModal: stub('HookVersionsModal'),
    ...Object.fromEntries(UI.map((name) => [name, stub(name, { slots: SLOTS })])), UiSplitButton,
    ...deps,
  }, source || read('pages/HooksPage.vue'));
  const pushed = [];

  component.beforeCreate = function() {
    this.$store = { state: { managementReady: true }, getters: {} };
    this.$router = { push: (to) => pushed.push(to) };
  };
  const page = mount(() => Vue.h(component, props));

  await flush(8);

  return {
    ...page, hooksState, pushed, find: (testid) => page.host.querySelector(`[data-testid="${ testid }"]`), html: () => page.host.innerHTML,
  };
}
