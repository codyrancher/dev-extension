/**
 * What `@workbench/hooks` is in a running tab: api-adapter.ts's frozen surface over this page's own reads, writes, router
 * and panels. A member left out here still answers as if it worked (a `router.push` that goes nowhere, a `storage.set`
 * gone on the next load), which a hook's author cannot tell from a mistake of their own, so each is wired or says why not.
 */
import * as VueRuntime from 'vue';
import {
  currentOwner, devFetch, listWorkspaces, readMe,
} from '../api';
import { BLANK_CLUSTER, DEV_PRODUCT, WORKSPACE_ROUTE } from '../config/constants';
import { dashboardApp } from '../dashboard-app';
import { isNarrow } from '../design/narrow';
import { readPath, watch } from '../events';
import { devApi } from '../http';
import { openAgentPanel, promptAgentWith } from '../overlay';
import { onPrefs, patchPrefs, readPrefs } from '../prefs';
import type { PrefsOp } from '../prefs';
import { pageVisit } from '../visit-gate.mjs';
import { settingsSource } from '../settings-source';
import { requireSetup } from '../setup-status';
import type { SetupNeed } from '../setup-status';
import {
  allTools, workspaceTools, startTool, renewTool, stopTool,
} from '../tools';
import type { AnyToolKind } from '../tools';
import { askWorkspace } from '../workspace-service';
import { createHookApi } from './api-adapter';
import type { HookApiDeps } from './api-adapter';
import type { HookStorage, WorkbenchHookApi } from './surface';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** The dashboard's own `$router`, `$store` and `$route`: a hook runs in its app, and this has no component to ask. */
const host = (): Json => dashboardApp()?.config?.globalProperties || {};

/** What a hook keeps between loads, in its own file in the person's home (dev-api, `/me/hooks/:id/storage`). */
function hookStorage(id: string): HookStorage {
  const ask = (body: Record<string, unknown>): Promise<Json> => devApi(`/me/hooks/${ encodeURIComponent(id) }/storage`, { method: 'POST', body: JSON.stringify(body) });
  const write = async(body: Record<string, unknown>): Promise<void> => {
    await pageVisit().whenVisited();
    await ask(body);
  };

  return {
    get:    async(key) => (await ask({ op: 'get', key }))?.value ?? undefined,
    set:    (key, value) => write({ op: 'set', key, value }),
    delete: (key) => write({ op: 'delete', key }),
    keys:   async() => (await ask({ op: 'keys' }))?.keys || [],
  };
}

/** The surface one hook is handed. `ui` is Workbench's components, which load with the first hook. */
export function hostHookApi(id: string, ui: Record<string, unknown>, admin = false): WorkbenchHookApi {
  return createHookApi({
    vue:      VueRuntime,
    router:   {
      push:    (to) => host().$router?.push(to),
      replace: (to) => host().$router?.replace(to),
      resolve: (to) => host().$router?.resolve(to) || { href: '#' },
    },
    getRoute: () => host().$route,
    me:       async() => {
      const [owner, record] = await Promise.all([currentOwner(), readMe().catch(() => null)]);

      return {
        owner, principal: record?.userId ? `local://${ record.userId }` : '', name: record?.name || owner, admin,
      };
    },
    rancherStore: host().$store ?? null,
    rancherFetch: (path, init) => devFetch(path, init as Parameters<typeof devFetch>[1]),
    devApi:       (path, init) => devApi(path, init),
    watch:        (path, cb, opts) => watch(path, cb, opts as Parameters<typeof watch>[2]),
    read:         (path) => readPath(path),
    prefs:        {
      get:      async() => await readPrefs() as unknown as Record<string, unknown>,
      patch:    async(ops) => await patchPrefs(ops as PrefsOp[]) as unknown as Record<string, unknown>,
      onChange: (cb) => onPrefs((prefs) => cb(prefs as unknown as Record<string, unknown>)),
    },
    storage:    hookStorage(id),
    workspaces: {
      list:   () => listWorkspaces(),
      open:   (name) => host().$router?.push({ name: WORKSPACE_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, workspace: name } }),
      // Nobody pressed it: in line, the answer has `line`, and no sheet opens over the page.
      create: (request) => askWorkspace({ ...request, room: '' } as unknown as Parameters<typeof askWorkspace>[0], undefined, { press: false }),
    },
    tools: {
      list:          (workspace) => (workspace ? workspaceTools(workspace) : allTools()),
      start:         (workspace, kind, minutes, values) => startTool(workspace, kind as AnyToolKind, minutes, values, ''),
      renew:         (workspace, kind, minutes) => renewTool(workspace, kind as AnyToolKind, minutes),
      stop:          (workspace, kind) => stopTool(workspace, kind as AnyToolKind),
      startPersonal: (kind, values) => startTool('me', kind as AnyToolKind, undefined, values, ''),
      stopPersonal:  (kind) => stopTool('me', kind as AnyToolKind),
    },
    agent: {
      ask:  (prompt) => promptAgentWith(prompt, `hooks-${ id }`, 'Prompting an agent starts your coding agent.'),
      open: (session) => openAgentPanel(session),
    },
    connect:  (service, opts) => requireSetup([service as SetupNeed], String(opts?.why || 'One of your hooks uses it.')),
    isNarrow,
    settings: settingsSource.settings as Record<string, unknown>,
    ui,
    visitGate: pageVisit(),
  } as HookApiDeps);
}
