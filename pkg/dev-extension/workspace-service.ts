/**
 * The page's side of dev-api's workspace service: the one way anything here makes a workspace,
 * starts work in one, prepares, starts, stops or deletes one.
 *
 * It used to be done from the page - an Installation saved through Rancher's store, the Bundle
 * rendered by the Apps Plus model, the pod prepared by execs, the first message queued and the pane
 * started once the pod was up - and every part of that stopped when the tab did. A workspace made
 * from a page that was then closed, reloaded or navigated away from came up with its conversation
 * registered and nothing ever said to it. Now a page asks, dev-api answers once the workspace and
 * the conversation exist, and the rest - the setup - is carried through by dev-api and pushed back
 * here as it moves. See dev-api/workspace-setup.mjs.
 */
import { reactive } from 'vue';
import { clusterBase, devFetch } from './api';
import { watch } from './events';
import type { ConversationOrigin } from './agent';
import { versionedStore } from './versioned-store.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const DEV_API = `${ clusterBase('local') }/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy`;

/** The first message a request starts a conversation with. See setupRequest in workspace-setup.mjs. */
export interface FirstMessage {
  /** What is said. '' registers a conversation and says nothing to it. */
  prompt?: string;
  /** The conversation's name, and how an existing one is found. */
  title?: string;
  /** An existing conversation to say it to, by id. */
  conversation?: string;
  /** Where it was started; it goes into a new conversation's id. */
  from?: ConversationOrigin;
  /** Context the agent is given with the first thing said, and the chat does not show. */
  context?: string;
  /** '' for claude, 'agy' for Antigravity. */
  cli?: string;
  /** 'title' (default): that title, else new. 'any': that, else the newest. 'none': always new. */
  find?: 'title' | 'any' | 'none';
  /** When the found one is running: 'send' (default) types it in, 'leave' leaves it, 'new' starts one beside it. */
  open?: 'send' | 'leave' | 'new';
}

export interface WorkspaceRequest {
  name: string;
  repo?: string;
  title?: string;
  app?: string;
  rancherUrl?: string;
  role?: string;
  context?: { issue?: number | null; pr?: number | null };
  /** false: refuse rather than make a workspace that is not there. */
  create?: boolean;
  message?: FirstMessage | null;
}

export interface SetupConversation {
  id: string;
  title: string;
  reused: boolean;
  /** 'queued' (waiting for the pane), 'typed' (typed into a running one), 'left' or 'none'. */
  delivery: 'queued' | 'typed' | 'left' | 'none';
  cli: string;
  startedAt: string | null;
  takenAt: string | null;
}

/** A setup: what dev-api is doing to make a workspace ready and its conversations started. */
export interface WorkspaceSetup {
  name: string;
  repo: string;
  title: string;
  created: boolean;
  conversations: SetupConversation[];
  step: string;
  steps: string[];
  state: 'working' | 'waiting' | 'failed' | 'done';
  note: string;
  error: string;
  /** What would unblock a waiting setup: 'rancher-token', which any open dashboard gives it. */
  needs: string;
  attempts: number;
  retryAt: string | null;
  done: Record<string, string>;
  requestedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  rev: number;
  /** When it was requested: a setup made again for the same workspace starts its revs over. */
  gen: string;
}

export interface WorkspaceAnswer {
  name: string;
  created: boolean;
  app: string;
  repo: string;
  conversation: { id: string; title: string; reused: boolean; delivery: SetupConversation['delivery'] } | null;
  setup: WorkspaceSetup;
}

/** Every setup dev-api holds, by workspace, while something on the page watches them. */
export const workspaceSetups = reactive({ byName: {} as Record<string, WorkspaceSetup> });

/**
 * How a setup gets into `workspaceSetups`: in rev order within its gen (versioned-store.mjs), so the
 * list's push, one setup's push and the answer to a request can land in any order and the newest
 * stands.
 */
const setups = versionedStore((setup: WorkspaceSetup) => setup.name, { values: workspaceSetups.byName });

function call(path: string, init?: RequestInit & { timeoutMs?: number }): Promise<Json> {
  return devFetch(`${ DEV_API }${ path }`, init);
}

/**
 * Make a workspace, or start work in one: the workspace made if it is not there, and the
 * conversation registered with its first message queued (or typed into it, if it is running).
 * Answers in a second or two; the setup carries on in dev-api, and `watchSetup` hears it move.
 */
export async function requestWorkspace(request: WorkspaceRequest): Promise<WorkspaceAnswer> {
  const answer: WorkspaceAnswer = await call('/workspaces', { method: 'POST', body: JSON.stringify(request), timeoutMs: 120_000 });

  if (answer?.setup) {
    setups.take(answer.setup);
  }

  return answer;
}

/** A workspace's setup, as dev-api holds it now; null when there is none. */
export async function readSetup(name: string): Promise<WorkspaceSetup | null> {
  return (await call(`/workspaces/${ encodeURIComponent(name) }/setup`))?.setup || null;
}

/**
 * Watch one workspace's setup: `onChange` hears it each time it moves, and null when there is none.
 * What it hears is what the store holds, so a frame older than one the list brought is not heard.
 */
export function watchSetup(name: string, onChange: (setup: WorkspaceSetup | null) => void): () => void {
  let seen: string | null = null;

  return watch(`/workspaces/${ name }/setup`, (value: Json) => {
    if (value?.setup) {
      setups.take(value.setup);
    } else {
      setups.forget(name);
    }
    const setup = workspaceSetups.byName[name] || null;
    const version = setup ? `${ setup.gen }/${ setup.rev }` : '';

    if (version !== seen) {
      seen = version;
      onChange(setup);
    }
  }, { every: 15_000 });
}

/** Watch every setup. */
export function watchSetups(onChange?: (setups: WorkspaceSetup[]) => void): () => void {
  return watch('/workspaces/setup', (value: Json) => {
    const list: WorkspaceSetup[] = Array.isArray(value?.setups) ? value.setups : [];

    // All of them: one the list no longer has is gone.
    setups.takeAll(list, { full: true });
    onChange?.(list);
  }, { every: 15_000 });
}

/** Whether a setup is still on its way to having its conversations started. */
export function setupActive(setup: WorkspaceSetup | null | undefined): boolean {
  return !!setup && setup.state !== 'done' && setup.state !== 'failed';
}

/** Try a stopped or waiting setup again, now, from the step it is on. */
export async function retrySetup(name: string): Promise<WorkspaceSetup | null> {
  const setup = (await call(`/workspaces/${ encodeURIComponent(name) }/setup/retry`, { method: 'POST', body: '{}' }))?.setup || null;

  if (setup) {
    setups.take(setup);
  }

  return setup;
}

/** Prepare a workspace for a page opening it; dev-api skips it when it already is. */
export async function prepareWorkspaceNow(name: string, force = false): Promise<void> {
  await call(`/workspaces/${ encodeURIComponent(name) }/prepare${ force ? '?force=1' : '' }`, { method: 'POST', body: '{}', timeoutMs: 600_000 });
}

/** Start or stop a workspace's pod. */
export async function setWorkspaceRunningVia(name: string, running: boolean): Promise<void> {
  await call(`/workspaces/${ encodeURIComponent(name) }/running`, { method: 'POST', body: JSON.stringify({ running }) });
}

/** Which nav group a workspace is in. */
export async function setWorkspaceRoleVia(name: string, role: string): Promise<void> {
  await call(`/workspaces/${ encodeURIComponent(name) }/role`, { method: 'PUT', body: JSON.stringify({ role }) });
}

/** Remove a workspace: everything it holds, and with `tree` its tree on the node (artifacts kept). */
export async function deleteWorkspaceVia(name: string, tree = true): Promise<Json> {
  return call(`/workspaces/${ encodeURIComponent(name) }${ tree ? '?tree=1' : '' }`, { method: 'DELETE', timeoutMs: 300_000 });
}

const handedAt = new Map<string, number>();

/**
 * A Rancher token for a setup waiting on one, minted with this page's session and handed to
 * dev-api - the one thing a setup cannot do for itself. Once per workspace every few minutes, so a
 * token that does not take is not minted again on every push.
 */
export async function handRancherToken(name: string): Promise<boolean> {
  if (Date.now() - (handedAt.get(name) || 0) < 5 * 60_000) {
    return false;
  }
  handedAt.set(name, Date.now());
  const minted = await devFetch('/v3/tokens', {
    method: 'POST',
    body:   JSON.stringify({ type: 'token', description: `dev workspace ${ name }`, ttl: 0 }),
  }).catch(() => null);

  if (!minted?.token) {
    return false;
  }
  // With the Rancher it was minted on, which is where it answers: dev-api tries it there as well as on
  // the workspace's own.
  const rancher = typeof window === 'undefined' ? '' : window.location.origin;

  await call(`/workspaces/${ encodeURIComponent(name) }/rancher-token`, { method: 'POST', body: JSON.stringify({ token: minted.token, rancher }) });

  return true;
}
