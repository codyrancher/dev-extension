// The tools a leased workspace attaches, from the dashboard's side.
//
// Everything here is one call to dev-api, which is where tools are rendered, leased and swept
// (see dev-api/server.mjs). It is deliberately the same API an agent uses from inside a
// workspace with `tools start dev-server`, so the button on the page and the command in the
// conversation do the same thing to the same objects - there is no second path that can drift.

import { devApi, devApiUrl } from './http';
import { DEFAULT_LEASE_MINUTES, TOOL_KINDS, ToolKind } from './config/constants';
import { SHARED_BROWSER_USE } from './browser-session.mjs';
import { ROOM_NONE, roomInLine } from './room-words.mjs';
import { installState } from './install-state';
import type { RoomLine } from './room';
import type { WorkspaceRequest } from './workspace-service';

export type { ToolKind };

/**
 * A kind the tool routes take: every kind a workspace is offered, `extension-live`, and user-defined `u-*` tool hooks.
 */
export type AnyToolKind = ToolKind | 'extension-live' | `u-${ string }`;

export function isUserToolKind(kind: unknown): kind is `u-${ string }` {
  return typeof kind === 'string' && kind.startsWith('u-');
}

export interface Tool {
  kind: AnyToolKind;
  workspace: string;
  /** Whether it exists at all: a namespace, or a browser context. */
  running: boolean;
  /** Whether it is answering yet. Pod tools only. */
  ready?: boolean;
  /** It waits in line and starts by itself (room.ts), while it says `running` and not `ready`: read this one first. */
  line?: RoomLine | null;
  /** It is started, and no node has room for it. */
  noRoom?: boolean;
  /** Why it can't start as it is, one sentence for a person; `detail` has the cluster's words. */
  problem?: string;
  /** When the lease runs out (ISO), and what it was granted for. */
  expires?: string;
  minutes?: number;
  /** Where it is, for a pod tool: its namespace and how it is reached. */
  namespace?: string;
  port?: number;
  scheme?: string;
  /**
   * Where it is driven, when that is somewhere other than where it is read: Firefox's
   * WebDriver BiDi socket. Absent for every other tool, which is driven where it is read.
   */
  bidi?: string;
  /** In-cluster address - what an agent or the shared browser opens. */
  url?: string;
  /** This Rancher's proxy path - what a person opens. */
  proxy?: string;
  /** Being removed, or why it is not answering yet. */
  removing?: boolean;
  detail?: string;
  /** The browser tool: the one Chromium every workspace shares, rather than a pod of its own. */
  shared?: boolean;
  /** rancher-master: the commit it serves, master's head, and whether a person is holding it. */
  build?: string;
  head?: string;
  paused?: boolean;
  pin?: string;
  error?: string;
  /** Live Hooks Phase 5 user-defined tool metadata (`LH5.1` / `LH5.3`). */
  userTool?: boolean;
  hookId?: string;
  label?: string;
  what?: string;
  image?: string;
  ownerName?: string;
  memberOpenOnly?: boolean;
  adminCanStop?: boolean;
  enabled?: boolean;
  adminDisabled?: boolean;
}

/**
 * What each tool is for, in one line on how agents use it (the person, 2026-12-05): the Tools page and a workspace's
 * tools sheet both say `what`, so it is written here only - and whether two pieces of work can hold one at the same time.
 *
 * `multitenant` is the fact a lease has to act on, and the reason it is here rather than only on
 * the Apps: most of these are an App whose instance is per workspace (`dev-<workspace>-<kind>`),
 * and the shared ones are not leased at all. The browser is one Chromium that every workspace
 * drives, so two agents using it at once are in each other's way. That is the case the flag
 * exists for; without it, "all tools are per workspace" is true of the ones that happen to be
 * Apps and false of the product.
 */
export const TOOLS: Record<ToolKind, { label: string; icon: string; what: string; multitenant: boolean }> = {
  'dev-server': {
    label:       'Dev server',
    icon:        'icon-play',
    what:        'Agents run the branch\'s dashboard here to reproduce and verify a fix.',
    multitenant: true,
  },
  storybook: {
    label:       'Storybook',
    icon:        'icon-document',
    what:        'Agents serve the branch\'s component stories here to check a UI change.',
    multitenant: true,
  },
  rancher: {
    label:       'Rancher',
    icon:        'icon-cluster',
    what:        'Agents start a clean Rancher of their own here, for e2e tests or a fix that needs one.',
    multitenant: true,
  },
  firefox: {
    label:       'Firefox',
    icon:        'icon-compass',
    what:        'Agents reproduce a bug here that only happens outside Chromium.',
    multitenant: true,
  },
  e2e: {
    label:       'E2E runner',
    icon:        'icon-checkmark',
    what:        'Agents run the branch\'s Cypress e2e tests here.',
    multitenant: true,
  },
  'rancher-master': {
    label:       'Rancher (master)',
    icon:        'icon-github',
    what:        'An always-current dashboard master in front of a shared Rancher: agents compare a change against it instead of spending time and resources building master.',
    multitenant: false,
  },
  browser: {
    label:       'Browser',
    icon:        'icon-globe',
    what:        `Agents drive it to ${ SHARED_BROWSER_USE }.`,
    multitenant: false,
  },
};

/** Tools two pieces of work cannot simply both have. Nothing else needs to know the reason. */
export const SHARED_TOOLS: ToolKind[] = (Object.keys(TOOLS) as ToolKind[]).filter((kind) => !TOOLS[kind].multitenant);

/** The order they are offered in: the one almost every piece of work wants, first. */
export const TOOL_ORDER: ToolKind[] = ['dev-server', 'browser', 'firefox', 'storybook', 'rancher', 'e2e', 'rancher-master'];

/**
 * The tools a PERSON is offered, which is not all of them.
 *
 * A dev server, the shared browser and Firefox are what an AGENT attaches to do its work: it
 * leases one, drives it, and releases it, and the row said "not running · Attach" at somebody
 * who was never going to press it. They are still tools, still leased, still released, and
 * `tools start dev-server` in a workspace works exactly as it did - this is only what the
 * panel draws.
 *
 * Storybook and Rancher stay because they are things you look at.
 */
export const TOOLS_SHOWN: ToolKind[] = ['storybook', 'rancher'];

export async function workspaceTools(workspace: string): Promise<Tool[]> {
  const answer = await devApi(`/tools/${ encodeURIComponent(workspace) }`).catch(() => null);

  return answer?.tools || TOOL_KINDS.map((kind) => ({ kind, workspace, running: false } as Tool));
}

/** Every tool running anywhere, for the overview. */
export async function allTools(): Promise<Tool[]> {
  return (await devApi('/tools').catch(() => null))?.tools || [];
}

/**
 * Start a tool, or put it in line while this Rancher is busy: then the answer has `line`, which the page a person pressed
 * on gives to room.ts's startAnswered. `room` is empty for what no person pressed (a hook), which asks as it always did.
 */
export async function startTool(workspace: string, kind: AnyToolKind, minutes = DEFAULT_LEASE_MINUTES, values: Record<string, unknown> = {}, room: 'wait' | '' = 'wait'): Promise<Tool> {
  return devApi(`/tools/${ encodeURIComponent(workspace) }/${ kind }`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ minutes, values, ...(room ? { room } : {}) }),
  });
}

export async function renewTool(workspace: string, kind: AnyToolKind, minutes = DEFAULT_LEASE_MINUTES): Promise<Tool> {
  return devApi(`/tools/${ encodeURIComponent(workspace) }/${ kind }/renew`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ minutes }),
  });
}

export async function stopTool(workspace: string, kind: AnyToolKind): Promise<void> {
  await devApi(`/tools/${ encodeURIComponent(workspace) }/${ kind }`, { method: 'DELETE' });
}

/** Admin-only stop of a person's running user tool with a required reason (`T-9`). */
export async function adminStopUserTool(workspace: string, kind: AnyToolKind, reason: string): Promise<Record<string, unknown>> {
  return devApi(`/tools/${ encodeURIComponent(workspace) }/${ encodeURIComponent(kind) }/stop`, {
    method:  'POST',
    headers: { 'content-type': 'application/json' },
    body:    JSON.stringify({ reason }),
  });
}

/** Logs URL for a running tool pod, opened in a new tab. */
export function toolLogsHref(workspace: string, kind: AnyToolKind): string {
  return `${ window.location.origin }${ devApiUrl(`/tools/${ encodeURIComponent(workspace) }/${ encodeURIComponent(kind) }/logs`) }`;
}

/**
 * Why this person has no Open on a tool, '' when they do: a Rancher's pod is privileged, so its namespace is in nobody's
 * project and its page answers administrators only (V74).
 */
export function toolShut(tool: Pick<Tool, 'kind'>): string {
  return tool.kind === 'rancher' && installState.admin === false ? 'Only an administrator can open it for now.' : '';
}

/** Where a person opens it: this Rancher, then the proxy path dev-api worked out. '' for one they cannot open. */
export function toolHref(tool: Tool): string {
  return tool.proxy && !toolShut(tool) ? `${ window.location.origin }${ tool.proxy }` : '';
}

/** How much of the lease is left, in the fewest words that are still true. */
export function leaseLeft(tool: Tool): string {
  const left = Date.parse(tool.expires || '') - Date.now();

  if (!Number.isFinite(left)) {
    return '';
  }
  if (left <= 0) {
    return 'lease over';
  }
  const minutes = Math.round(left / 60_000);

  return minutes < 60 ? `${ minutes }m left` : `${ Math.round(minutes / 60) }h left`;
}

/**
 * What a tool that is not up yet is waiting for, to a person. Never `detail`, which has the cluster's words: a `problem`
 * is the sentence for them, except while it waits in line, when it is of its old place.
 */
export function toolComing(tool: Tool): string {
  return tool.noRoom ? ROOM_NONE : (!tool.line && tool.problem) || 'Starting…';
}

/** What a tool's row says it is doing, in a few words. */
export function toolState(tool: Tool): string {
  if (tool.error) {
    return tool.error;
  }
  if (tool.line) {
    return roomInLine(tool.line);
  }
  if (!tool.running) {
    return 'Not running';
  }
  if (tool.removing) {
    return 'Being released';
  }
  if (tool.shared) {
    return tool.detail || 'Shared, always available';
  }

  return tool.ready ? (leaseLeft(tool) || 'Running') : toolComing(tool);
}

/*
 * The workspace itself, as a thing that can be taken and given back.
 *
 * Items 3 and 4 of the backlog, and the reading taken: a workspace is not a fifth `ToolKind` -
 * it is what tools attach *to*, and making it one would mean `tools start workspace` inside a
 * workspace, which is a sentence with no meaning. What they ask for is that a workspace be as
 * disposable as a tool and reachable the same way, so it is described and driven here beside
 * them rather than folded into them.
 *
 * `POST /workspaces` existed already; `DELETE /workspaces/<name>` is new, and without it a
 * workspace an agent made for one job stayed until a person deleted it from a page. Both halves
 * are in dev-api's own OpenAPI, for the reason that spec exists: an agent given a URL and a
 * sentence invents the rest.
 *
 * Existing workspaces are untouched by any of this - item 3.1. Nothing above changes how one is
 * made from the page, what it contains, or when it is swept.
 */
export interface WorkspaceAsTool {
  label: string;
  what: string;
  /** Every workspace is its own; two pieces of work never share one. */
  multitenant: true;
}

export const WORKSPACE_TOOL: WorkspaceAsTool = {
  label:       'Workspace',
  what:        'Agents work in one per issue or pull request, and the tools above attach to it.',
  multitenant: true,
};

/** Make a workspace. The leased App unless something says otherwise. Asked as every page asks (askWorkspace). */
export async function createWorkspaceTool(name: string, app?: string, cluster = 'local'): Promise<{ name: string; namespace: string }> {
  const { askWorkspace } = await import('./workspace-service');
  // dev-api's answer, which names the namespace too; `cluster` is one more field of the request than pages send.
  const answer: unknown = await askWorkspace({ name, app, cluster } as WorkspaceRequest);

  return answer as { name: string; namespace: string };
}

/** Give it back. Releases the tools; the tree and its artifacts stay until a person deletes the workspace from the page. */
export async function removeWorkspaceTool(name: string): Promise<void> {
  await devApi(`/workspaces/${ encodeURIComponent(name) }`, { method: 'DELETE' });
}
