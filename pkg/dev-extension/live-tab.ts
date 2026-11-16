/**
 * The roads the drawer's Live tab takes (docs/live-dev/plan.md §11, "Phase 4"): each is one the page already takes
 * for the same thing somewhere else, so the tab adds no route to dev-api and no write to ui-aggregator-api's allowlist.
 * live-panel.mjs has the rules; components/LivePanel.vue calls these and never the roads themselves.
 *
 * - **Ask** is dev-api's workspace service (POST /workspaces with a message), as the Review tab sends a comment to a
 *   workspace's conversation: it finds the experiment's conversation, types into it or starts it with the question,
 *   or makes one, in one request through ui-aggregator-api.
 * - **The build log** is dev-api's tool log route, as `tools logs` reads it.
 * - **The changes** are read in the workspace's own pod, as the Review tab reads them (workspace-tools.ts).
 * - **Ship** (Phase 5b) is Ask's road with dev-api's `ship` template in place of a question: the release checklist,
 *   which ends with the agent's own POST /live/shipped; the release's progress comes back on /live.
 *
 * Page code that Chrome runs: every browser function is called on its own object or bare, never kept as a property of
 * something else.
 */
import { DEV_API, devFetch, OUR_VERSION } from './api';
import { requestWorkspace } from './workspace-service';
import type { WorkspaceAnswer, WorkspaceRequest } from './workspace-service';
import { readInWorkspace } from './workspace-tools';
import { listConversations, paneCommand } from './conversations';
import type { ProjectConversation } from './conversations';
import { LIVE_TOOL_KIND } from './live-tool.mjs';
import {
  liveAskRequest, liveShipRequest, liveDiffScript, liveDiffOf, LIVE_LOG_LINES,
} from './live-panel.mjs';
import { parseWorkspaceDiff } from './workspace-diff.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** The release this bundle was built as: what a stable tab's context line names. */
export const LIVE_RELEASE = OUR_VERSION;

/**
 * Ask: the question said to the experiment's conversation in the slot's workspace, with the context line. Answers
 * dev-api's word on it, whose `conversation` is the one it went to.
 */
export async function askLive(workspace: string, question: string, context: string): Promise<WorkspaceAnswer> {
  const request = liveAskRequest({ workspace, question, context });

  if (!request) {
    throw new Error('Write a question first.');
  }

  // The rules are plain JavaScript, whose literals TypeScript reads as strings; the shape is WorkspaceRequest's.
  return requestWorkspace(request as WorkspaceRequest);
}

/**
 * Ship: the `ship` template said to the experiment's conversation in the slot's workspace (dev-api writes its words).
 * Answers dev-api's word on it, whose `conversation` is the one it went to.
 */
export async function shipLive(workspace: string): Promise<WorkspaceAnswer> {
  const request = liveShipRequest({ workspace });

  if (!request) {
    throw new Error('Nothing holds the live slot, so there is nothing to ship.');
  }

  // As Ask's: the rules are plain JavaScript, and the shape is WorkspaceRequest's.
  return requestWorkspace(request as WorkspaceRequest);
}

/** The newest lines of the live build's log: its pod's `build` container, through dev-api's tool log route. */
export async function readLiveLog(workspace: string): Promise<string> {
  const answer = await devFetch(`${ DEV_API }/tools/${ encodeURIComponent(workspace) }/${ LIVE_TOOL_KIND }/logs?tail=${ LIVE_LOG_LINES }`, { timeoutMs: 30_000 });

  return String(answer?.log || answer?.error || '');
}

/** The branch's changes against origin/main, read in the workspace's pod and split into files. */
export async function readLiveChanges(workspace: string): Promise<Json> {
  const read = liveDiffOf(await readInWorkspace(workspace, liveDiffScript()));

  return { ...read, files: read.missing ? [] : parseWorkspaceDiff(read.diff) };
}

/** The workspace's conversations, oldest first, each with what its pane runs. */
export function liveConversations(workspace: string): Promise<ProjectConversation[]> {
  return listConversations(workspace);
}

/** What a pane of one of the workspace's conversations runs, for PodTerminal. */
export function liveConversationCommand(workspace: string, id: string, cli = ''): string[] {
  return paneCommand(workspace, id, cli === 'agy' ? 'agy' : 'claude');
}
