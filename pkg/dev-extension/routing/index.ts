import { PluginRouteRecordRaw } from '@shell/core/types';
import {
  BLANK_CLUSTER,
  DEV_PRODUCT, WORKSPACES_PAGE, MY_WORK_PAGE, SETTINGS_PAGE, AGENTS_PAGE,
  DEV_SHELL_ROUTE, WORKSPACES_ROUTE, WORKSPACE_ROUTE,
  MY_WORK_ROUTE, TOOLS_ROUTE, TOOLS_PAGE, SETTINGS_ROUTE, AGENTS_ROUTE, AGENT_EDIT_PAGE, AGENT_EDIT_ROUTE,
  SKILLS_PAGE, SKILLS_ROUTE, STRATA_PAGE, STRATA_ROUTE, STRATA_NOTE_PAGE, STRATA_NOTE_ROUTE,
  STRATA_LABEL_PAGE, STRATA_LABEL_ROUTE, RELEASES_PAGE, RELEASES_ROUTE
} from '../config/constants';
import Skills from '../pages/Skills.vue';
import AgentEdit from '../pages/AgentEdit.vue';
import DevShell from '../pages/DevShell.vue';
import WorkspacesPage from '../pages/WorkspacesPage.vue';
import WorkspaceDetail from '../pages/WorkspaceDetail.vue';
import MyWork from '../pages/MyWork.vue';
import Tools from '../pages/Tools.vue';
import Settings from '../pages/Settings.vue';
import Agents from '../pages/Agents.vue';
// ── My Work: the landing route ──
import { HOME_PAGE, HOME_ROUTE } from '../config/constants';
import Home from '../pages/Home.vue';
// ── end My Work landing route ──
// ── onboarding: the setup page ──
import {
  SETUP_PAGE, SETUP_ROUTE, HOOKS_PAGE, HOOKS_ROUTE, HOOK_EDIT_ROUTE, HOOK_CATCHALL_ROUTE,
} from '../config/constants';
import Setup from '../pages/Setup.vue';
// ── end onboarding ──
import HooksPage from '../pages/HooksPage.vue';
import HookPageHost from '../components/HookPageHost.vue';

const devMeta = { product: DEV_PRODUCT, cluster: BLANK_CLUSTER };

/** Phase 2/3 /hooks manager page route, placed in children before the :hookPath(.*)* catch-all. */
const hooksPageRoute = {
  name: HOOKS_ROUTE, path: HOOKS_PAGE, component: HooksPage, meta: devMeta,
};

/** Phase 3 lazy /hooks/:id editor chunk (`R-1`: zero-hook users never download UiCodeEditor or preview). */
const HookEditPage = () => import(/* webpackChunkName: "hooks-editor" */ '../pages/HookEditPage.vue');
const hookEditRoute = {
  name: HOOK_EDIT_ROUTE, path: `${ HOOKS_PAGE }/:id`, component: HookEditPage, meta: devMeta,
};

/*
 * Strata's pages load on first visit, as one chunk: the editor is Tiptap, ProseMirror and a code
 * highlighter, several hundred kilobytes that no other page uses.
 */
const Strata = () => import(/* webpackChunkName: "strata" */ '../pages/Strata.vue');
const StrataNote = () => import(/* webpackChunkName: "strata" */ '../pages/StrataNote.vue');
const StrataLabel = () => import(/* webpackChunkName: "strata" */ '../pages/StrataLabel.vue');

/** The Releases page loads on first visit: only a cluster whose settings name the planning page shows it. */
const Releases = () => import(/* webpackChunkName: "releases" */ '../pages/Releases.vue');

/**
 * The Dev product's pages, inside a page template of this product's own.
 *
 * `parent: 'blank'` is the shell's barest template, a `<main>` around a router-view, and it is
 * chosen for what it does not bring. The usual parent, `default`, renders Rancher's product
 * nav, which is the thing pages/DevShell.vue replaces; `plain` has no nav but wraps the page in
 * an IndentedPanel that is 90% wide and centred, and the two panes this product is mostly used
 * through are a terminal and an iframe that want the window. So DevShell supplies the header,
 * the sidebar and the terminal drawer itself, out of the shell's own components.
 *
 * What that costs, since it is a trade rather than a detail: Rancher's side nav is gone (that
 * is the point), and Header runs in `simple` mode, which drops the product title block at the
 * top left. The product switcher, the notifications, the user menu and this extension's own Dev
 * button are all in the part of the header that stays.
 *
 * Every page below is a child, so they share one sidebar rather than each drawing their own,
 * and their names are unchanged, so every link written against them still resolves.
 *
 * The create page is a sibling of the list rather than a child of it. Nested under
 * `workspaces/`, `create` would also match the detail route's `:workspace` param, and which of
 * the two won would come down to registration order.
 */
const devRoutes: PluginRouteRecordRaw[] = [
  {
    parent: 'blank',
    route:  {
      name:      DEV_SHELL_ROUTE,
      path:      `/${ DEV_PRODUCT }/c/:cluster`,
      component: DevShell,
      meta:      devMeta,
      children:  [
        {
          // Every workspace, as a page of its own while the workspaces are out of the navigation (WorkspacesPage.vue).
          name: WORKSPACES_ROUTE, path: WORKSPACES_PAGE, component: WorkspacesPage, meta: devMeta
        },
        {
          name:      WORKSPACE_ROUTE,
          path:      `${ WORKSPACES_PAGE }/:workspace`,
          component: WorkspaceDetail,
          meta:      devMeta
        },
        // There is no terminal page. The terminal is the drawer along the bottom, opened
        // from the sidebar's terminal icon, and it stays there while you work on whatever
        // else is on screen. A page whose content was a sentence about another part of the
        // screen is the thing that was wrong with having one.
        {
          name: MY_WORK_ROUTE, path: MY_WORK_PAGE, component: MyWork, meta: devMeta
        },
        {
          name: TOOLS_ROUTE, path: TOOLS_PAGE, component: Tools, meta: devMeta
        },
        {
          name: SETTINGS_ROUTE, path: SETTINGS_PAGE, component: Settings, meta: devMeta
        },
        // Automations, which was Agents: the old address still opens it.
        {
          name: AGENTS_ROUTE, path: AGENTS_PAGE, alias: 'agents', component: Agents, meta: devMeta
        },
        {
          name: SKILLS_ROUTE, path: SKILLS_PAGE, component: Skills, meta: devMeta
        },
        {
          name: AGENT_EDIT_ROUTE, path: `${ AGENT_EDIT_PAGE }/:name?`, alias: 'agents/edit/:name?', component: AgentEdit, meta: devMeta
        },
        // Strata: the notes list, one note, one label.
        {
          name: STRATA_ROUTE, path: STRATA_PAGE, component: Strata, meta: devMeta
        },
        {
          name: STRATA_NOTE_ROUTE, path: `${ STRATA_NOTE_PAGE }/:id`, component: StrataNote, meta: devMeta
        },
        {
          name: STRATA_LABEL_ROUTE, path: `${ STRATA_LABEL_PAGE }/:id`, component: StrataLabel, meta: devMeta
        },
        {
          name: RELEASES_ROUTE, path: RELEASES_PAGE, component: Releases, meta: devMeta
        },
        // ── My Work: the landing route ──
        // Where pressing Dev arrives: it sends an admin with setup to finish to the setup page, and
        // everyone else to My Work or their last workspace, as they chose (pages/Home.vue).
        {
          name: HOME_ROUTE, path: HOME_PAGE, component: Home, meta: devMeta
        },
        // ── end My Work landing route ──
        // ── onboarding: the setup page ──
        // Setting Dev up on this Rancher, who can use it, and each person's connections (install-onboarding 3.3).
        {
          name: SETUP_ROUTE, path: SETUP_PAGE, component: Setup, meta: devMeta
        },
        // ── end onboarding ──
        // ── live hooks: /hooks & /hooks/:id routes before catch-all child route (catch-all registered last) ──
        hooksPageRoute,
        hookEditRoute,
        {
          name: HOOK_CATCHALL_ROUTE, path: ':hookPath(.*)*', component: HookPageHost, meta: devMeta
        },
      ],
    }
  }
];

export default devRoutes;
