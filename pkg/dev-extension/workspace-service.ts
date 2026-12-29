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
import { adminReasonHeaders, devFetch, workspaceNamespace } from './api';
import { devApi } from './http';
import type { DevApiInit } from './http';
import { watch } from './events';
import { forgetPod } from './pod-memo.mjs';
import type { ConversationOrigin } from './agent';
import { versionedStore } from './versioned-store.mjs';
import { agentWake, readAgent } from './agent-now';
import { agentOriginal, agentReady, whileHeld } from './conversations';
import { readKept, writeKept } from './page-memory.mjs';
import type { HeldStart } from './conversations';
import { ROOM_PREVIEW, startAnswered } from './room';
import type { RoomAsk, RoomLine } from './room';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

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
  /** Instead of `prompt`, words dev-api writes itself (workspace-setup.mjs MESSAGE_TEMPLATES): live dev's Ship sends 'ship'. */
  template?: string;
}

export interface WorkspaceRequest {
  name: string;
  repo?: string;
  title?: string;
  app?: string;
  rancherUrl?: string;
  role?: string;
  /** What the work is for: the skills are laid out for it, and since step 17 the workspace is labelled with it. */
  context?: { issue?: number | null; pr?: number | null; bug?: string };
  /** A new workspace's branch, checked out tracking the repository that holds it (own-pr-workspace.mjs). */
  branch?: string;
  branchRepo?: string;
  /** false: refuse rather than make a workspace that is not there. */
  create?: boolean;
  message?: FirstMessage | null;
  /** What to do when there is no room for it (room.ts): askWorkspace says `wait`; '' leaves it to dev-api, as a hook's. */
  room?: RoomAsk | '';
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
  /** When it was let go on, for one that waited in line: its clock starts here. */
  begunAt?: string;
  updatedAt: string;
  finishedAt: string | null;
  rev: number;
  /** When it was requested: a setup made again for the same workspace starts its revs over. */
  gen: string;
  /** First messages agents-api could not take yet (W5), sent by the setup itself: what they are for, never what they say. */
  pending?: { title: string; id?: string; cli?: string; at: string }[];
  /** The held restart a step waits on (CC-5), only for a hold. */
  held?: HeldStart;
  /** It waits in line and nothing of it has begun (room.ts). */
  line?: RoomLine | null;
  /** Taken out of line before it was ever set up. */
  takenOut?: boolean;
}

export interface WorkspaceAnswer {
  name: string;
  created: boolean;
  app: string;
  repo: string;
  conversation: { id: string; title: string; cli?: string; reused: boolean; delivery: SetupConversation['delivery'] } | null;
  /** W5: agents-api could not take the first message yet, so the setup keeps it (`setup.pending`) and sends it itself. */
  deferred?: boolean;
  /** It waits in line, for room or for its turn, and starts by itself: made, with its first message kept, and not running. */
  line?: RoomLine;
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

function call(path: string, init?: DevApiInit): Promise<Json> {
  return devApi(path, init);
}

/**
 * The request itself: the workspace made if it is not there, and the conversation registered with its first message
 * queued (or typed into it, if it is running). Answers in a second or two; the setup carries on in dev-api, and
 * `watchSetup` hears it move. Pages call askWorkspace, which says what the answer came to.
 */
export async function requestWorkspace(request: WorkspaceRequest): Promise<WorkspaceAnswer> {
  const answer: WorkspaceAnswer = await call('/workspaces', { method: 'POST', body: JSON.stringify(request), timeoutMs: 120_000 });

  if (answer?.setup) {
    setups.take(answer.setup);
  }

  return answer;
}

/**
 * Make a workspace, or start work in one: what every page that does calls, so each meets dev-api's three answers one way.
 * - Made or found, with the conversation its message went to.
 * - Deferred (W5): agents-api could not take the message yet, so the workspace is made and the setup sends it by itself.
 *   There is no conversation to open yet: `conversation` is null, and the workspace's page says what waits (UP-3, UP-3n).
 * - A held restart from a dev-api from before W5 (a 503): asked again until it goes, `onHeld` saying when (UP-4).
 * - In line (`line`): there is no room for it now. The one sheet about that opens by itself, except for what nobody
 *   pressed here (`press: false`, a hook's).
 *
 * The person's agent, when it rests or has never run, is started for the message: first, for a workspace that is there
 * already; behind the answer for one being made, which does not wait for it and whose setup sends the message.
 */
export async function askWorkspace(request: WorkspaceRequest, onHeld: (held: HeldStart | null) => void = () => {}, { press = true }: { press?: boolean } = {}): Promise<WorkspaceAnswer & { deferred: boolean }> {
  const { room = 'wait', ...asked } = request;

  if (asked.create === false && asked.message) {
    await agentReady();
  }
  const answer = await whileHeld(() => requestWorkspace(room ? { ...asked, room } : asked), onHeld);

  startAnswered(answer, { press });
  if (answer?.deferred && !answer.line && !agentOriginal()) {
    readAgent(true).then(() => agentWake()).catch(() => undefined);
  }

  return { ...answer, conversation: answer?.conversation || null, deferred: !answer?.conversation && !!answer?.deferred };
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

/** One workspace's setup asked for now, for a page whose workspace no list has yet; null when it has none. */
export async function readSetup(name: string): Promise<WorkspaceSetup | null> {
  const answer = await call(`/workspaces/${ encodeURIComponent(name) }/setup`, { timeoutMs: 5000 }).catch(() => null);

  if (answer?.setup) {
    setups.take(answer.setup);
  }

  return workspaceSetups.byName[name] || null;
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
export async function retrySetup(name: string, room: RoomAsk = 'wait'): Promise<WorkspaceSetup | null> {
  const answer = await call(`/workspaces/${ encodeURIComponent(name) }/setup/retry`, { method: 'POST', body: JSON.stringify({ room }) });
  const setup = answer?.setup || null;

  // The workspace's own page is where this is pressed, and it says the place itself.
  startAnswered(answer, { press: false });

  if (setup) {
    setups.take(setup);
  }

  return setup;
}

/** Prepare a workspace for a page opening it; dev-api skips it when it already is. */
export async function prepareWorkspaceNow(name: string, force = false): Promise<void> {
  await call(`/workspaces/${ encodeURIComponent(name) }/prepare${ force ? '?force=1' : '' }`, { method: 'POST', body: '{}', timeoutMs: 600_000 });
}

/**
 * The Review tab's deepening: more of the checkout's default branch until it meets the branch's history
 * (review-deepen.mjs), run by dev-api under a setup proof, so a private repository's fetch is answered under GitHub
 * proof enforce. The page never holds a proof. Answers `found`, `failed` or `none`.
 */
export async function deepenReviewVia(name: string): Promise<string> {
  const answer = await call(`/workspaces/${ encodeURIComponent(name) }/review/deepen`, { method: 'POST', body: '{}', timeoutMs: 240_000 });

  return String(answer?.outcome || '');
}

/**
 * Start or stop a workspace's pod. `manual` marks a start as a person's Restart, which dev-api then never restarts on
 * its own (workspace-start.mjs startVerdict's record); a dev-api from before that ignores the field, as one from before
 * the line ignores `room`. A start may be answered with `line` (it waits) or, for one only opened, `held` (room.ts).
 * `front` puts it first in line, for a message to a conversation in it.
 * `pause` stops its agents and its tools too, and answers once that is done; with `me` and a `tool`, that one tool.
 */
export async function setWorkspaceRunningVia(name: string, running: boolean, { manual = false, reason = '', room = '', pause = false, tool = '', front = false }: { manual?: boolean; reason?: string; room?: RoomAsk | ''; pause?: boolean; tool?: string; front?: boolean } = {}): Promise<Json> {
  const payload: Record<string, Json> = { running, ...(running && room ? { room } : {}), ...(pause ? { pause } : {}), ...(tool ? { tool } : {}), ...(front ? { front } : {}) };

  if (manual) {
    payload.manual = true;
  }
  if (reason) {
    payload.reason = reason;
  }

  return call(`/workspaces/${ encodeURIComponent(name) }/running`, {
    method:  'POST',
    headers: reason ? adminReasonHeaders(reason) : undefined,
    body:    JSON.stringify(payload),
    ...(pause ? { timeoutMs: 120_000 } : {}),
  });
}

/**
 * Start a workspace, or only open a paused one (`room: 'open'`), and forget the pod this page knew: a new one is coming.
 * `reason` is an administrator's, for somebody else's.
 */
export async function startWorkspaceVia(name: string, room: RoomAsk, reason = ''): Promise<Json> {
  // Under `?room-preview=` the page is looked at, not used.
  if (ROOM_PREVIEW) {
    return {};
  }
  const answer = await setWorkspaceRunningVia(name, true, { room, reason });

  forgetPod(workspaceNamespace(name));

  return answer;
}

/** dev-api's reading of a start (GET /workspaces/<name>/start; workspace-start.mjs startVerdict, with its record). */
export interface WorkspaceStartAnswer {
  name: string;
  /** 'unknown' for a workspace dev-api does not start (a downstream one). */
  state: 'stopped' | 'running' | 'starting' | 'slow' | 'cannot' | 'unknown';
  step?: 'pod' | 'schedule' | 'images' | 'containers';
  since?: number | string;
  images?: { pulled: number; total: number; pulling: boolean } | null;
  cause?: 'no-room' | 'unplaced' | 'image' | 'crash' | 'stuck-twice';
  quote?: string;
  restarted?: { at: number | string; step: string } | null;
  runningSince?: number | string;
  startedAt?: number | string;
}

/** Until when this tab takes dev-api to have no start route: it answered "No such path." (a release from before it). */
let startRouteMissingUntil = 0;

/**
 * A workspace's start as dev-api reads it, or null when this dev-api has no such route, which is every dev-api until
 * the release that adds it ships: then the page reads the pod and its events itself (workspace-start-view.mjs
 * startRead). A missing route is asked about again after ten minutes, so a live tab finds it once it ships.
 */
export async function workspaceStart(name: string): Promise<WorkspaceStartAnswer | null> {
  if (Date.now() < startRouteMissingUntil) {
    return null;
  }
  try {
    return await call(`/workspaces/${ encodeURIComponent(name) }/start`, { timeoutMs: 5000 });
  } catch (e) {
    if ((e as Json)?.status === 404) {
      if (/no such path/i.test(String((e as Json)?.message || ''))) {
        startRouteMissingUntil = Date.now() + 10 * 60_000;
      }

      return null;
    }
    throw e;
  }
}

/** Which nav group a workspace is in. */
export async function setWorkspaceRoleVia(name: string, role: string): Promise<void> {
  await call(`/workspaces/${ encodeURIComponent(name) }/role`, { method: 'PUT', body: JSON.stringify({ role }) });
}

/** Remove a workspace: everything it holds, and with `tree` its tree on the node (artifacts kept). */
export async function deleteWorkspaceVia(name: string, tree = true, reason = ''): Promise<Json> {
  return call(`/workspaces/${ encodeURIComponent(name) }${ tree ? '?tree=1' : '' }`, {
    method:    'DELETE',
    timeoutMs: 300_000,
    headers:   reason ? adminReasonHeaders(reason) : undefined,
    ...(reason ? { body: JSON.stringify({ reason }) } : {}),
  });
}

/** This page's name for itself when it claims a token's mint, so dev-api can tell one tab from another. */
const TAB = `tab-${ Math.random().toString(36).slice(2, 10) }${ Date.now().toString(36) }`;

/** How long after it has handed a workspace a token this tab leaves that workspace's waits alone, as before step 11. */
const HANDED_KEEP_MS = 5 * 60_000;

/** How long this tab waits before asking again about a wait it could not claim and was told nothing of. */
const CLAIM_AGAIN_MS = 30_000;

/** name -> when this tab may next ask about that workspace's token. */
const tokenAskAt = new Map<string, number>();

/** A Rancher token minted with this page's session and handed to dev-api for workspace `name`; false when Rancher made none. */
async function mintRancherToken(name: string, claim: { owner?: unknown } | null): Promise<boolean> {
  // One token per person since multi-user P1.6, kept by dev-api for all their workspaces and never deleted
  // with one (dev-api/token-revoke.mjs): the claim names whose it is. A dev-api from before names nobody,
  // and then the token is the workspace's own, as it was.
  const owner = typeof claim?.owner === 'string' && /^[a-z0-9][a-z0-9.-]{0,250}$/.test(claim.owner) ? claim.owner : '';
  const minted = await devFetch('/v3/tokens', {
    method: 'POST',
    body:   JSON.stringify({ type: 'token', description: owner ? `dev workspaces ${ owner }` : `dev workspace ${ name }`, ttl: 0 }),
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

/**
 * A Rancher token for a setup waiting on one, minted with this page's session and handed to
 * dev-api - the one thing a setup cannot do for itself.
 *
 * Every open tab hears the wait at once, and each used to mint its own non-expiring token. Since
 * step 11 a tab claims the mint first (`POST /workspaces/<name>/rancher-token/claim`) and mints only
 * when it holds the claim, so a wait costs one token however many tabs are open; a tab that loses asks
 * again once the winner's claim would have lapsed, which is how a closed winner is replaced. A dev-api
 * from before the claim answers its route with a 404, and then this tab mints as every tab did.
 */
export async function handRancherToken(name: string): Promise<boolean> {
  if (Date.now() < (tokenAskAt.get(name) || 0)) {
    return false;
  }
  tokenAskAt.set(name, Date.now() + CLAIM_AGAIN_MS);
  const path = `/workspaces/${ encodeURIComponent(name) }/rancher-token`;
  const claim: Json | null = await call(`${ path }/claim`, { method: 'POST', body: JSON.stringify({ by: TAB }) })
    .catch((e: Json) => (e?.status === 404 ? { claimed: true } : null));

  if (!claim?.claimed) {
    // Lost to another tab, or nothing to claim: asked again once that claim would have lapsed.
    tokenAskAt.set(name, Date.now() + Math.max(Number(claim?.retryInMs) || 0, CLAIM_AGAIN_MS) + 1000);

    return false;
  }

  const handed = await mintRancherToken(name, claim);

  // Only once it is handed over: a mint that failed is tried again on the next push past CLAIM_AGAIN_MS.
  if (handed) {
    tokenAskAt.set(name, Date.now() + HANDED_KEEP_MS);
  }

  return handed;
}

/** How long before it ends the token a person's workspaces share is replaced: one visit in these two weeks is enough. */
const RENEW_LEFT_MS = 14 * 24 * 60 * 60_000;

/** How often this browser looks at that token, and when it last did, which also keeps its other tabs from minting too. */
const RENEW_LOOK_MS = 12 * 60 * 60_000;
const RENEW_LOOKED_KEY = 'workspace-token-looked';

/**
 * Replace the Rancher token the person's workspaces share before it ends. Rancher gives it 90 days at most, only the
 * person's own session can mint another, and every workspace loses its Rancher at once when it ends. The one it replaces
 * is left to end by itself: a conversation may be running on it.
 */
export async function renewRancherToken(now = Date.now()): Promise<boolean> {
  if (now - (Number(readKept(RENEW_LOOKED_KEY)) || 0) < RENEW_LOOK_MS) {
    return false;
  }
  writeKept(RENEW_LOOKED_KEY, String(now));
  const held = (await call('/me/token-ends').catch(() => null))?.workspaces;

  if (!held?.token || !held?.via) {
    return false;
  }
  // One Rancher no longer has is one that ended; a read that failed says nothing about it.
  const token: Json | null = await devFetch(`/v3/tokens/${ encodeURIComponent(held.token) }`).catch((e: Json) => (e?.status === 404 ? { expired: true } : null));

  if (!token || (!token.expired && !(Date.parse(token.expiresAt || '') - now < RENEW_LEFT_MS))) {
    return false;
  }

  return mintRancherToken(held.via, held);
}
