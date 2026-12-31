// A workspace's conversations: all of them in the agent pod, each one working in its workspace.
//
// The harness ran a project's conversations inside the project's container, and so did this
// until it had several: every pod then held its own claude, its own login and its own copy of
// the skills, and the login is the one of those that expires. One went stale on its own
// schedule and the conversations in that workspace died at their next turn, while the pod next
// to it was fine.
//
// So there is one pod now. claude runs in the agent pod - one login, one place its transcripts
// live - with the workspace's checkout as its working directory, reached through the mount that
// pod has of every workspace's tree. What it *runs* still happens in the workspace's own pod,
// where the dev server, the browser sidecar and the toolchain are: each pane carries a
// CLAUDE_CODE_SHELL_PREFIX, the wrapper the seed writes at <workspace>/bin/dev-shell, and every
// command claude runs goes through it into that pod. The tree is at `/workspaces/<name>` on
// both sides, so a path means the same thing wherever it is read.
//
// What the agents extension keeps is the registry - which conversations a workspace has, their
// titles, the ids (`p-<workspace>-<n>`, or `p-<workspace>_<where>-<n>` for one started from a
// place worth naming - see conversation-id.mjs) - the queue, and the terminal component every
// pane is drawn with. Nothing here holds a credential or opens a socket of its own.

import {
  workspaceNamespace, workspacePod, WORKSPACE_CONTAINER, DEV_API, devFetch, meNow
} from './api';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
import {
  workspaceWorkdir, workspaceShellWrapper, AGENT_HOME
} from './config/constants';
import { conversationsByPerson } from './conversation-person.mjs';
import type { SessionMode, ConversationOrigin, AgentActivity } from './agent';
// One answer to every "which workspace is this id's" and "is this an id at all", shared with
// agent.ts, the pod's sessions.sh and the in-cluster API. See conversation-id.mjs.
import {
  conversationProject, conversationLabel, conversationMachine, isConversationId, locationSlug,
} from './conversation-id.mjs';
import {
  agentNow, agentNotAnswering, readAgent, whenAgentUp,
} from './agent-now';
import { meRecordAdopted } from './me-record.mjs';
import { forgetPushedLists, podStateBack } from './pod-state';
import { forkTitle } from './pane-fork.mjs';
import { socketAskSegment } from './socket-ask.mjs';
import { uiAggStreamUrl } from './ui-aggregator-stream.mjs';
import { watch as watchPath, pushed } from './events';
import { LAUNCH_CLIS, launchOptionsOf } from './launch-options.mjs';
import { updateWords } from './chat-state.mjs';
import { holdForkStart } from './start-holds.mjs';
import { noteChatStart } from './chat-line';
import type { RoomLine } from './room';

/** How to open a terminal on one conversation, and what it is: the workspace and the id. */
export interface Attachment {
  namespace: string;
  pod: string;
  container: string;
  command: string[];
  workspace: string;
  id: string;
}

export interface ProjectConversation {
  id: string;
  title: string;
  attach: Attachment;
  /** Which CLI holds it, as the pod reports it (AgentSession.cli); '' for one that never ran. */
  cli?: string;
}

/**
 * The argv a pane runs, in the agent pod: that pod's own shell.sh, pointed at this workspace.
 *
 * The workspace's checkout is the working directory, so claude reads that workspace's CLAUDE.md
 * and its skills and keeps a conversation history of its own. The home is the agent pod's, which
 * is the point: one login for every conversation in this dashboard. The last argument is the
 * tunnel - the wrapper claude runs every command through, which puts it in the workspace's pod.
 */
export function paneCommand(workspace: string, id: string, mode: SessionMode = 'claude'): string[] {
  return [
    '/bin/sh', '/seed/shell.sh', id, workspaceWorkdir(workspace), AGENT_HOME, mode, workspaceShellWrapper(workspace),
  ];
}

function attachment(workspace: string, id: string, pod: string, mode: SessionMode = 'claude'): Attachment {
  // The namespace and pod are the workspace's, and they are what the pane is *about* rather
  // than where it runs: the terminal always opens on the agent pod (StudioTerminal.vue) and
  // runs the argv below. Pages read these to say which pod a conversation's commands land in.
  return {
    namespace: workspaceNamespace(workspace), pod, container: WORKSPACE_CONTAINER, command: paneCommand(workspace, id, mode), workspace, id,
  };
}

/**
 * A conversation dev-api registered (workspace-service.ts), as a page holds one: what a pane needs to
 * show it. The pod is the workspace's, which a pane only names; '' while it is not up.
 */
export async function conversationHandle(workspace: string, id: string, title = '', cli = ''): Promise<ProjectConversation> {
  const pod = (await workspacePod(workspace).catch(() => null)) || '';

  return {
    id, title: title || conversationLabel(id), attach: attachment(workspace, id, pod, cli === 'agy' ? 'agy' : 'claude'), cli,
  };
}

/**
 * A workspace's conversations. `wake` is for somebody who opened its page or pressed something there: their agent is
 * started first when it rests, and one a failure keeps down is tried again for a press only (`again`). Without it, as a
 * page's own beat reads them, an agent that rests is left to rest and is not asked.
 */
export async function listConversations(workspace: string, { wake = false, again = false }: { wake?: boolean; again?: boolean } = {}): Promise<ProjectConversation[]> {
  const api = await requireAgents();
  const read = () => api.agent.projectSessions(workspace);

  // Asked about again: it may have gone to rest since this tab last heard of it, hours ago.
  if (wake && agentNow.known && !agentOriginal()) {
    await readAgent(true);
  }
  const sessions = wake ? await agentUp(read, { again }) : await agentLeft(read);
  const pod = sessions.length ? (await workspacePod(workspace).catch(() => null)) || '' : '';

  // `cli` carried through so the chat can name the right assistant: the pane's own record is
  // the only thing that knows, and a conversation made in another tab is every conversation
  // after a reload.
  return sessions.map((session) => ({
    id: session.id, title: session.title, cli: session.cli || '', attach: attachment(workspace, session.id, pod, session.cli === 'agy' ? 'agy' : 'claude'),
  }));
}

/**
 * A machine workspace's chats as the agent pod lists them (`sessions.sh list machine:<name>`), by id: the title each tab
 * shows and the CLI that holds it. Which chats there are is the conversations document's (each row's
 * `machineWorkspace`); this only names them. null when it could not be read, which a page takes as "no names yet" and
 * never as "no chats".
 *
 * A fetch of its own rather than podStateText: that read puts the route on the pod's feed, and a feed name agents-api
 * does not know is not worth risking every other name on the same feed for.
 */
export async function machineConversationNames(name: string): Promise<Map<string, { title: string; cli: string }> | null> {
  const answer = await devFetch(`${ DEV_API }/agents-api/project-sessions?project=${ encodeURIComponent(`machine:${ name }`) }`, { timeoutMs: 10_000 }).catch(() => null);

  if (!answer?.ok || typeof answer.text !== 'string') {
    return null;
  }
  const names = new Map<string, { title: string; cli: string }>();

  for (const line of answer.text.split('\n')) {
    const [id = '', title = '', cli = ''] = line.replace(/\r$/, '').split('\t');

    if (conversationMachine(id) === name) {
      names.set(id, { title: title.trim(), cli: cli === 'agy' || cli === 'claude' ? cli : '' });
    }
  }

  return names;
}

/** A conversation's CLI and what it was started with: launch-options.mjs's four, each '' for the CLI's default. */
export interface ConversationLaunch {
  cli: string;
  model: string;
  effort: string;
  mode: string;
  /** How it runs: `acp` or `stream-json` (structured), `tmux`, or '' when nothing has said. */
  adapter?: string;
}

/** The ways a conversation can run, as agents-api writes them (`<id>.adapter`). */
const ADAPTERS = ['tmux', 'acp', 'stream-json'];
const adapterOf = (value: unknown): string => (ADAPTERS.includes(String(value || '')) ? String(value) : '');

/** Look now, for a caller that has just changed something. One call, best effort. */
export function refreshConversations(): Promise<void> {
  return devFetch(`${ DEV_API }/conversations/refresh`, { method: 'POST' }).then(() => undefined).catch(() => undefined);
}

// ── The person's agent, up for what is asked of it ────────────────────────────────────────────
//
// Everybody but the person with the original agent has a pod of their own, which rests after two hours and has not run
// before their first conversation. dev-api refuses what is asked of a stopped one, so it is started first, here, where
// every page's press comes through, rather than by each page that remembers to.

/** Whether the person's agent is the original one, which never rests. GET /me says it before their agent has been read. */
export function agentOriginal(): boolean {
  return agentNow.agent ? agentNow.agent.adopted : meRecordAdopted(meNow.record, meNow.known) === true;
}

/** dev-api's words for a write whose answer never came. */
const MAYBE_DONE = /it may have done it/;

/**
 * Make what needs the person's agent, once it is up: one that rests or has never run is started, and waited for
 * (whenAgentUp). `again: false` is for what nobody pressed for. The error of an agent that did not come up says
 * `agentDown`, for a page that draws the agent's own state.
 *
 * Only a refusal is made again. A restart held for running replies (CC-5) is the agent's own answer, which whileHeld
 * waits out around this, and what may have been done already is never done twice.
 */
export async function agentUp<T>(make: () => Promise<T>, { again = true }: { again?: boolean } = {}): Promise<T> {
  // The original agent's person waits for no read of it: nothing is asked here that their page has not asked already.
  if (!agentNow.known && agentOriginal()) {
    return make();
  }
  let answered: { e: Json } | null = null;
  let made: T | null = null;

  try {
    made = await whenAgentUp(() => {
      if (!agentOriginal()) {
        podStateBack();
      }

      return make().catch((e) => {
        if (e?.notYet !== 'held' && !MAYBE_DONE.test(e?.message || '')) {
          throw e;
        }
        answered = { e };

        return null;
      });
    }, { again });
  } catch (e: Json) {
    throw e?.status || !agentNow.agent || agentNow.agent.state === 'running' ? e : Object.assign(e, { agentDown: true });
  }
  if (answered) {
    throw (answered as { e: Json }).e;
  }

  return made as T;
}

/**
 * A read nobody pressed for, of an agent that is up. One that is not is neither started, or it would never rest while a
 * page is open, nor asked, which dev-api refuses: GET /me/agent is read again instead, as it may have come up since.
 */
async function agentLeft<T>(read: () => Promise<T>): Promise<T> {
  if (agentOriginal()) {
    return read();
  }
  const agent = await readAgent(['stopped', 'failed'].includes(agentNow.agent?.state || ''));

  if (agent && agent.state !== 'running') {
    throw new Error('Your agent isn\'t running.');
  }

  return read().catch((e) => {
    // Gone to rest under an open page: known from here on.
    void readAgent(true);
    throw e;
  });
}

/** The person's agent up, for a press whose own request does not wait for it. */
export function agentReady(): Promise<void> {
  return agentUp(async() => undefined);
}

// ── Changing a conversation ───────────────────────────────────────────────────────────────────
//
// dev-api's, since step A4b of the data-model refactor: making one, renaming it, ending it, queueing
// a message for it, giving it context, starting its pane, forking it and reading what its pane shows
// are each one call to dev-api, which makes them through agents-api - the same way its own workspace
// service does. The page did each of them by exec in the agent pod until then, and the browser's
// queue write replaced the queue file whole, which could erase a message dev-api had appended.

/** How long a change may take before the page stops waiting: a pane start, or a workspace prepared first. */
const CONVERSATION_CALL_MS = 120_000;
/** A pane's own write - typing, keys, an image - which a person is waiting on: agents-api's bound and dev-api's, with room. */
const PANE_CALL_MS = 45_000;
/** A read in a pane's place, the longest of which (`claude mcp list`, a ready wait) dev-api waits 65 s for. */
const PANE_READ_CALL_MS = 70_000;

/**
 * One of dev-api's conversation routes: its answer, or a thrown error saying why not. A change is a person's press, so
 * their agent is started for it when it rests (agentUp), unless `wake` is false; a read never starts it.
 */
export async function conversationApi(path: string, { wake = true, ...init }: RequestInit & { timeoutMs?: number; wake?: boolean } = {}): Promise<Json> {
  return wake && (init.method || 'GET') !== 'GET' ? agentUp(() => conversationCall(path, init)) : conversationCall(path, init);
}

/**
 * The call itself.
 *
 * Its own 404 ("No such path.", with no route behind it) is a dev-api from before these routes, for
 * the minute a release takes to replace it; that is said as such, rather than as the conversation
 * not being there.
 */
async function conversationCall(path: string, init: RequestInit & { timeoutMs?: number }): Promise<Json> {
  try {
    const answer = await devFetch(`${ DEV_API }${ path }`, { timeoutMs: CONVERSATION_CALL_MS, ...init });

    // A change answered: the lists the feed holds are from before it. See forgetPushedLists.
    if ((init.method || 'GET') !== 'GET') {
      forgetPushedLists();
    }

    return answer;
  } catch (e) {
    const said = (e as Error)?.message || String(e);
    const why = e as { status?: number; notYet?: string; busy?: number | null; until?: string; retryAfter?: number };

    // A restart held for running replies (CC-5): said in the designer's words (UP-1) wherever this is shown, never as
    // the body's own error, with when it goes kept for a caller that says it otherwise (UP-2 to UP-4).
    if (why?.notYet === 'held') {
      const held = { busy: why.busy ?? null, until: why.until || '' };

      throw Object.assign(new Error(updateWords('error', held)), {
        status: why.status, notYet: 'held', ...held, retryAfter: why.retryAfter || 0,
      });
    }

    throw Object.assign(new Error(said === 'No such path.' ? 'dev-api cannot do this yet: it is still being replaced with this release\'s. Try again in a minute.' : said), why?.status ? { status: why.status } : {});
  }
}

/** When a held start goes: how many replies it waits on (null when not known) and the latest it goes (CC-5). */
export type HeldStart = { busy: number | null; until: string };

/**
 * A start that met the hold on restarts (CC-5), tried again until it goes on: `onHeld` hears when it will, for the line
 * beside the busy control (UP-4), and null once it has started or failed. A minute past `until` it is failed as any is.
 */
export async function whileHeld<T>(run: () => Promise<T>, onHeld: (held: HeldStart | null) => void): Promise<T> {
  for (;;) {
    try {
      const done = await run();

      onHeld(null);

      return done;
    } catch (e: any) {
      const late = Date.parse(e?.until || '') + 60_000;

      if (e?.notYet !== 'held' || !(late > Date.now())) {
        onHeld(null);
        throw e;
      }
      onHeld({ busy: e.busy ?? null, until: e.until });
      await new Promise((resolve) => setTimeout(resolve, Math.min((Number(e.retryAfter) || 5) * 1000, late - Date.now())));
    }
  }
}

/** A conversation's own path on dev-api, its id checked first: it is part of a URL. */
export function conversationPath(id: string, rest = ''): string {
  if (!isConversationId(id)) {
    throw new Error(`"${ id }" is not a conversation id.`);
  }

  return `/conversations/${ encodeURIComponent(id) }${ rest }`;
}

/**
 * The WebSocket a conversation's terminal opens (step A5b): dev-api's `/conversations/{id}/terminal`,
 * through the same service proxy as every other dev-api call, which dev-api passes through to
 * agents-api in the agent pod. Until then it was the apiserver's exec subresource into that pod,
 * running shell.sh's argv. The socket speaks what that one spoke, so only this changed.
 *
 * `mode` is how the pane is attached (shell.sh's fourth argument: claude, agy or shell); the places
 * are agents-api's to derive from the id, so no argv travels. `size` is the grid as the terminal has
 * measured it, so tmux draws the pane at the right size from its first frame; left out until there
 * is one, and the resize sent on connect puts it right.
 *
 * Both go in the path (socketPath), not the query: the query of an upgrade does not reach dev-api
 * through the service proxy, and while they went in it every terminal opened as claude at 80x24.
 *
 * Since step C5 it opens through ui-aggregator-api (`streams/terminal/proxy`, the same route after
 * it), which carries the person to dev-api; `road: 'dev-api'` is the service proxy, which PodTerminal
 * takes only for an open that learned the aggregator is absent (ui-aggregator-stream.mjs).
 */
export function conversationTerminalUrl(id: string, mode = 'claude', size: { cols?: number; rows?: number } = {}, road: 'ui-aggregator-api' | 'dev-api' = 'ui-aggregator-api'): string {
  const query = new URLSearchParams({ mode });
  const cols = Math.floor(Number(size.cols) || 0);
  const rows = Math.floor(Number(size.rows) || 0);

  if (cols > 0 && rows > 0) {
    query.set('cols', String(cols));
    query.set('rows', String(rows));
  }

  return socketPath(id, '/terminal', query.toString(), road);
}

/**
 * A socket of a conversation's on dev-api, with what it is asked for as the path's last segment
 * (socket-ask.mjs) rather than as its query, which an upgrade loses on the way through Rancher's proxy
 * and the apiserver's service proxy. A socket added here asks the same way. Since step C5 on `road`:
 * ui-aggregator-api's `streams/<kind>/proxy`, named for the route's last word (`terminal`, `chat`), or
 * dev-api's service proxy; the route after the base is the same on both.
 */
function socketPath(id: string, route: string, query: string, road: 'ui-aggregator-api' | 'dev-api'): string {
  const ask = socketAskSegment(query);

  return uiAggStreamUrl(route.slice(1), `${ conversationPath(id, route) }${ ask ? `/${ ask }` : '' }`, road, window.location.origin.replace(/^http/, 'ws'));
}

/**
 * The WebSocket an open chat's push comes on (step A5c): dev-api's `/conversations/{id}/chat`, which
 * dev-api passes through to agents-api, the way a terminal's is. `query` is the checked ask as it
 * travels (chat-socket.mjs, chatSocketQuery): where the page has read each transcript to, and what
 * the read needs to find it. It goes in the path, as a terminal's does (socketPath), on `road` as a
 * terminal's (step C5).
 */
export function conversationChatUrl(id: string, query: string, road: 'ui-aggregator-api' | 'dev-api' = 'ui-aggregator-api'): string {
  return socketPath(id, '/chat', query, road);
}

/** What `createConversation` is asked for: see POST /conversations in dev-api's OpenAPI document. */
export interface ConversationAsk {
  /** The workspace it is in; none for the drawer's. */
  workspace?: string;
  /**
   * A machine workspace's chat (designs/machines/spec.md 5.1), by the workspace's name: it works on the machine, in the
   * workspace's folder. Never with `workspace`, which dev-api refuses.
   */
  machineWorkspace?: string;
  /** With it: Workbench's own agent working there, or the machine's CLI. '' is Workbench's for claude. */
  machineAgent?: 'workbench' | 'machine' | '';
  title?: string;
  /** Where it was started, which the id carries. */
  from?: ConversationOrigin;
  /** Given to the agent with the first thing said, and not drawn by the chat. */
  context?: string;
  /** Queued for its pane to open with. */
  prompt?: string;
  /** 'claude' or 'agy', for its pane; '' leaves it to the pane. */
  cli?: string;
  /** What its CLI starts with (launch-options.mjs); each not given is Settings' default for the CLI. */
  model?: string;
  effort?: string;
  mode?: string;
  /** Who started a drawer conversation: the panel's are the ones it lists. */
  by?: 'panel' | 'api';
  /** Start its pane now, detached. */
  start?: boolean;
  /** With `start`: start a stopped workspace, and prepare it if its pod is up. */
  prepare?: boolean;
  /**
   * Only `tmux`, for the sign-in conversation, whose pane has to be a terminal; anything else is the owner's
   * Settings, which dev-api decides (it refuses any other value).
   */
  adapter?: 'tmux';
}

/**
 * What each conversation this tab made was started with, as dev-api answered when it made it (its
 * defaults applied): the chat's model pill draws it from the first frame, before the CLI has said
 * anything and before dev-api's document carries the launch.
 */
const launchesMade = new Map<string, ConversationLaunch & { at: number }>();

/** When a conversation was made, in ms: as this tab made it, or as its record says if later; 0 when neither says. */
export function conversationBorn(id: string, record?: Json): number {
  return Math.max(launchesMade.get(id)?.at || 0, Date.parse(record?.born || '') || 0);
}

/**
 * What a conversation was started with, from the document's record or from this tab's own making of it; null when neither says.
 *
 * The adapter is the record's when it names one, else the one dev-api answered when this tab made it: the chat has to
 * know it is structured on its first frame, before the listing has the row (a terminal it never offers, flashed).
 */
export function conversationLaunch(id: string, record?: Json): ConversationLaunch | null {
  const listed = record?.launch;
  const made = launchesMade.get(id);
  // An id ended and handed out again is another conversation: born well after this tab made the one it knew.
  const ours = made && !(Date.parse(record?.born || '') > made.at + 120_000) ? made : null;
  const adapter = adapterOf(record?.adapter) || ours?.adapter || '';

  if (listed && typeof listed === 'object') {
    const cli = LAUNCH_CLIS.includes(listed.cli) ? listed.cli : '';

    return { cli, ...launchOptionsOf(cli || 'claude', listed), adapter };
  }
  if (!ours) {
    return null;
  }

  return {
    cli: ours.cli, model: ours.model, effort: ours.effort, mode: ours.mode, adapter,
  };
}

/**
 * A new conversation, made by dev-api in one call: `{ id, title, cli, started, adapter }`. One in a workspace waits its
 * turn when this Rancher has no room: it is there, `started` is false and `line` is its place (chat-line.ts).
 */
export async function createConversation(ask: ConversationAsk): Promise<{ id: string; title: string; cli: string; started: boolean; queued?: string; adapter?: string; line?: RoomLine }> {
  const made = await conversationApi('/conversations', {
    method:    'POST',
    // Slugged here rather than sent as an object: the same string either way, and one shape on the wire.
    body:      JSON.stringify({ ...ask, from: locationSlug(ask.from || ''), ...(ask.start && ask.workspace ? { room: 'wait' } : {}) }),
    // Preparing a workspace can be a checkout and an install, which the prepare route waits ten minutes for.
    timeoutMs: ask.prepare ? 600_000 : CONVERSATION_CALL_MS,
  });

  if (!isConversationId(String(made?.id || ''))) {
    console.error('dev-api was asked for a conversation and answered', made); // eslint-disable-line no-console
    throw new Error('The conversation did not start. Try again.');
  }
  if (LAUNCH_CLIS.includes(made.cli)) {
    launchesMade.set(made.id, {
      cli: made.cli, ...launchOptionsOf(made.cli, made), adapter: adapterOf(made.adapter), at: Date.now(),
    });
  }
  noteChatStart(made.id, made);

  return made;
}

/**
 * What each conversation's start ran here, as dev-api answered (`adapter`: what agents-api started, chats P1 B3). A
 * conversation made before P1 and never run has no flag and no adapter in its row until the listing hears its first
 * start: its first send is started by the setting, and the chat takes the road of what runs, never a pane's for a
 * structured one. '' when no start here said.
 */
const startedAs = new Map<string, string>();

export function startedAdapter(id: string): string {
  return startedAs.get(id) || '';
}

/**
 * Start a conversation's pane detached, so its agent runs - and reads what was queued for it - with
 * nobody attached. dev-api starts it in the workspace's checkout with its commands tunnelled into the
 * workspace's pod, or for the drawer's in the directory they share. `cli` is which program holds one
 * that has never run; '' leaves it to the pane's own record.
 */
export async function startConversationPane(id: string, { cli = '' }: { cli?: string } = {}): Promise<string> {
  return adapterOf((await startInLine(id, { cli }))?.adapter);
}

/**
 * The same, for one that may wait in line for room (chat-line.ts). With `text` and its `messageId`, that is what it opens
 * with, after anything already kept for it and once however often it is asked: `line` is the place it waits in, `taken`
 * says a conversation that started has it, and neither that the message is still to be sent.
 */
export async function startInLine(id: string, ask: { cli?: string; text?: string; messageId?: string; room?: 'wait' }): Promise<{ adapter?: string; line?: RoomLine; taken?: boolean }> {
  const answer = await conversationApi(conversationPath(id, '/start'), { method: 'POST', body: JSON.stringify(ask) });
  const ran = adapterOf(answer?.adapter);

  if (ran) {
    startedAs.set(id, ran);
  }
  noteChatStart(id, answer);

  return answer || {};
}


// ── What each conversation is doing ───────────────────────────────────────────────────────────
//
// dev-api's to say, and nobody else's. agents-api works each conversation's state out with the one
// copy of the rules (agent-activity.mjs), dev-api folds it into its `/conversations` document and
// pushes that on the page's socket, and every surface here draws from that one document: the
// sidebar's dot (workspace-status.ts), the rail's tabs, the drawer's, Next up. The page used to read
// the pod's raw signals and run the rules itself, in three places, and the copies were how a dot
// and a tab came to say different things about one conversation.
//
// When dev-api cannot say, the page keeps what it last heard and says how old it is (statusNote)
// rather than working a state out of something else.

/** The fallback poll's cadence while the page's socket is down. A push needs none. */
const CONVERSATIONS_POLL_MS = 15_000;
/** How long a document read rather than pushed stands before a caller that needs it current reads again. */
const CONVERSATIONS_FRESH_MS = 30_000;
/** The states that are an agent. `none` (nobody has opened it) and `gone` (it ended) are no agent. */
const AGENT_STATES = new Set(['working', 'input', 'idle', 'finished']);

/**
 * The `/conversations` answer this tab last heard, by person (conversation-person.mjs), when it was last known current,
 * and whether the last read of it went unanswered. `sent` is that answer as dev-api sent it.
 */
export const conversationsHeard: { answer: Json; at: number; failed: boolean; sent?: Json } = { answer: null, at: 0, failed: false };
const conversationListeners = new Set<(answer: Json) => void>();
let conversationsWatched = false;
let conversationsReading: Promise<Json> | null = null;

/** A document heard, pushed or read, handed to whoever listens. */
function takeConversations(sent: Json): void {
  if (!Array.isArray(sent?.conversations) || sent === conversationsHeard.sent) {
    return;
  }
  const answer = conversationsByPerson(sent);

  Object.assign(conversationsHeard, { answer, sent, at: Date.now(), failed: false });
  for (const listener of [...conversationListeners]) {
    try {
      listener(answer);
    } catch { /* one listener's bug is not every listener's */ }
  }
}

/**
 * One read of the document, shared by whoever wants one meanwhile: the socket's fallback poll and a
 * caller that cannot wait for a push. A read that is answered says the document is current; one
 * that is not says this tab cannot vouch for it.
 */
function readConversations(): Promise<Json> {
  // Bounded at ten seconds: every read meanwhile shares this one, so one that never answered held back every read after
  // it, and the Workbench's cards waited on it for good (assistant-cards review round 1, 18).
  conversationsReading ||= devFetch(`${ DEV_API }/conversations`, { timeoutMs: 10_000 }).then((answer) => {
    conversationsHeard.at = Date.now();
    conversationsHeard.failed = false;

    return answer;
  }, (e) => {
    conversationsHeard.failed = true;
    throw e;
  }).finally(() => {
    conversationsReading = null;
  });

  return conversationsReading;
}

/**
 * Whether what this tab holds is current: dev-api is pushing it, or it was read lately, and the
 * last read was answered. Not whether dev-api's own listing is - the document says that itself
 * (`ok`, `stale`, `detail`).
 */
export function conversationsCurrent(): boolean {
  return !!conversationsHeard.answer && !conversationsHeard.failed &&
    (pushed('/conversations') || Date.now() - conversationsHeard.at < CONVERSATIONS_FRESH_MS);
}

/**
 * dev-api's `/conversations` as this tab holds it, watched on the page's socket from the first call
 * for as long as the tab is open, and read now when what is held is not known to be current.
 *
 * `null` when dev-api has never answered this tab. Otherwise what was last heard, however old -
 * `conversationsCurrent` says whether it is - because what a page shows when dev-api is not
 * answering is what it last knew and since when, not nothing and not a guess.
 */
export async function heardConversations(): Promise<Json | null> {
  if (!conversationsWatched) {
    conversationsWatched = true;
    watchPath('/conversations', takeConversations, { every: CONVERSATIONS_POLL_MS, read: readConversations });
  }
  if (!conversationsCurrent()) {
    takeConversations(await readConversations().catch(() => null));
  }

  return conversationsHeard.answer;
}

/** Every document from now on, and the one held now if there is one. Returns the unlisten. */
export function onConversations(listener: (answer: Json) => void): () => void {
  conversationListeners.add(listener);
  if (conversationsHeard.answer) {
    listener(conversationsHeard.answer);
  }
  void heardConversations();

  return () => {
    conversationListeners.delete(listener);
  };
}

/**
 * What each conversation in a document is doing, by id: one workspace's, or every one - the
 * drawer's too - when none is named. Only the ones that are an agent; a missing id is none.
 */
export function agentStatesIn(answer: Json, workspace = ''): Map<string, AgentActivity> {
  const out = new Map<string, AgentActivity>();

  for (const c of (answer?.conversations || []) as Json[]) {
    if ((!workspace || c?.workspace === workspace) && AGENT_STATES.has(c?.state)) {
      out.set(String(c.id), c.state as AgentActivity);
    }
  }

  return out;
}

/**
 * Which CLI a conversation row in `/conversations` belongs to (`'claude'`, `'agy'`, or `''`).
 * Checks `cli`, `launch.cli`, then `adapter` (`acp` -> `'agy'`, `stream-json` -> `'claude'`).
 */
export function conversationCliOf(row: any): string {
  const direct = String(row?.cli || row?.launch?.cli || '').trim().toLowerCase();

  if (direct) {
    return direct;
  }
  const adapter = String(row?.adapter || '').trim().toLowerCase();

  if (adapter === 'acp') {
    return 'agy';
  }
  if (adapter === 'stream-json') {
    return 'claude';
  }

  return '';
}

/** What CLI each conversation in a `/conversations` document uses, by id. */
export function conversationClisIn(answer: Json, workspace = ''): Map<string, string> {
  const out = new Map<string, string>();

  for (const c of (answer?.conversations || []) as Json[]) {
    if (!workspace || c?.workspace === workspace) {
      const cli = conversationCliOf(c);

      if (cli && c?.id) {
        out.set(String(c.id), cli);
      }
    }
  }

  return out;
}

/**
 * What each conversation is doing, by id, as dev-api's document says (`agentStatesIn`). `null`
 * when dev-api has never answered this tab: not known, which a caller says - or keeps what it had -
 * rather than drawing every agent as stopped.
 */
export async function conversationStatesById(workspace = ''): Promise<Map<string, AgentActivity> | null> {
  const answer = await heardConversations();

  return answer ? agentStatesIn(answer, workspace) : null;
}

/**
 * One workspace's conversations and what each is doing, by id.
 *
 * Two questions, crossed: which conversations the workspace HAS - the pod's own session
 * directories (`projectSessions`) - and what each is DOING, from dev-api's document. A
 * conversation the pod lists and the document has no agent for is `none`; one the document has
 * and the pod does not list is not this workspace's any more, and is left out. It throws when
 * dev-api has never answered, so the rail keeps the tabs it had.
 */
export async function workspaceAgentStates(workspace: string): Promise<Record<string, AgentActivity>> {
  const api = await requireAgents();
  const [sessions, states] = await Promise.all([agentLeft(() => api.agent.projectSessions(workspace)), conversationStatesById(workspace)]);

  if (!states) {
    throw new Error('dev-api has not said what this workspace\'s conversations are doing.');
  }

  return Object.fromEntries(sessions.map((session) => [session.id, states.get(session.id) || 'none']));
}

/**
 * Type something into a conversation that is already running.
 *
 * `queuePrompt` writes the file the pane's loop reads *when claude starts*, which is right for
 * a conversation that has not begun and does nothing at all for one that has: the prompt sat
 * in the queue and the person watched an idle pane. This is the other half - the text pasted
 * into the pane's tmux and entered, which is what a person at the terminal does.
 *
 * And checked, because one Enter is not reliably taken: two live panes were found holding a
 * prompt in the composer that had never been entered, under a page that had said the agent was
 * working on it. The paste and the check are pane-send.mjs's, which agents-api runs since step
 * A5a; this is one call to dev-api (typeIntoConversation), where it was an exec of the script.
 */
export async function sendToPane(id: string, text: string, woken = false): Promise<void> {
  if (!text.trim()) {
    throw new Error('There is nothing to send.');
  }
  const said = await typeIntoConversation(id, text);

  if (said === 'SENT') {
    return;
  }
  // Idle ones are closed after half an hour (seed/agent/rest-idle.mjs), so no pane is ordinary now:
  // start it, wait until it can take the message, and send once more. Not a structured conversation's, which has no
  // pane to wait a minute for: agents-api brings its agent back for `/type` itself (C6).
  const workspace = conversationProject(id);

  if (said === 'NOPANE' && !woken && workspace && !(typeof structuredRow === 'function' && structuredRow(id))) {
    await startConversationPane(id);
    await conversationReady(id);

    return sendToPane(id, text, true);
  }
  throw new Error(SEND_FAILURE[said] || `The message could not be sent to ${ id }: ${ said || 'the agent did not answer' }`);
}

/** Whether the person's listing says this conversation runs on a structured adapter rather than a tmux pane. */
function structuredRow(id: string): boolean {
  const row = (conversationsHeard.answer?.conversations || []).find((c: any) => c?.id === id);

  return adapterOf(row?.adapter) === 'acp' || adapterOf(row?.adapter) === 'stream-json';
}

/** What each thing the send script can end with means, said the way the rail shows it: in plain words (C8). */
const SEND_FAILURE: Record<string, string> = {
  NOAGENT:  'The agent isn\'t running in that conversation, so the message wasn\'t sent. Open the conversation to see why it stopped.',
  NOBUFFER: 'The message couldn\'t be handed to the agent. Try again.',
  NOPANE:   'That conversation isn\'t running. Open it again and it starts where it left off.',
  STUCK:    'The message reached the agent but wasn\'t sent: it is still in the agent\'s message box. Open the conversation and press Enter.',
  NOTTYPED: 'The agent didn\'t take the message. It may have been tidying up the conversation; try again, or open it and ask there.',
};

// ── A conversation's pane, through dev-api ────────────────────────────────────────────────────
//
// What the page did to an agent-pod pane by exec until step A5a - typing, keys, an image, the
// chat's reads in its place and the thinking setting - as one dev-api call each, which agents-api
// runs as the pane's user. A pane in another pod has no agents-api, and the chat still execs there.

/**
 * Type `text` into a conversation's running pane and enter it (dev-api's POST
 * /conversations/{id}/type): the word pane-send.mjs's script ended with, SENT or why not. One
 * request: nothing is read before it, here or in dev-api.
 */
export async function typeIntoConversation(id: string, text: string): Promise<string> {
  const typed = await conversationApi(conversationPath(id, '/type'), { method: 'POST', body: JSON.stringify({ text }), timeoutMs: PANE_CALL_MS });

  return String(typed?.said || '');
}

/**
 * Keys pressed in a conversation's pane: names tmux knows (Escape, Enter, Left) or literal strings.
 * `literal` types each string as it is (`tmux send-keys -l`), so a word that names a key is typed.
 */
export async function pressConversationKeys(id: string, keys: string[], how: { literal?: boolean } = {}): Promise<void> {
  await conversationApi(conversationPath(id, '/keys'), { method: 'POST', body: JSON.stringify(how.literal ? { keys, literal: true } : { keys }), timeoutMs: PANE_CALL_MS });
}

/** The reads dev-api makes in a pane's place: see GET /conversations/{id}/read in its OpenAPI document. */
export type ConversationPlaceRead = 'screen' | 'mcp' | 'files' | 'command' | 'ready' | 'models' | 'queued';

/** One of them: its text, and for `ready` whether the pane can take a message. */
export async function readConversationPlace(id: string, what: ConversationPlaceRead, extra: Record<string, string> = {}): Promise<{ text: string; ready: boolean }> {
  const read = await conversationApi(conversationPath(id, `/read?${ new URLSearchParams({ what, ...extra }) }`), { timeoutMs: PANE_READ_CALL_MS });

  return { text: String(read?.text || ''), ready: !!read?.ready };
}

/**
 * Wait for a pane that was just started to be able to take a message: claude's footer drawn. A
 * minute at most, as the exec waited, in asks short enough that no proxy in front of dev-api gives
 * up on one. Running out is not an error: the send that follows says what really happened.
 */
export async function conversationReady(id: string): Promise<boolean> {
  for (const until = Date.now() + 60_000; Date.now() < until;) {
    const wait = Math.max(1, Math.min(30, Math.round((until - Date.now()) / 1000)));

    if ((await readConversationPlace(id, 'ready', { wait: String(wait) })).ready) {
      return true;
    }
  }

  return false;
}

/** Whether claude thinks before answering: every pane's settings.json, which each reads at its next turn. */
export async function setConversationThinking(id: string, on: boolean): Promise<void> {
  await conversationApi(conversationPath(id, '/thinking'), { method: 'POST', body: JSON.stringify({ on }), timeoutMs: PANE_CALL_MS });
}

export const CONVERSATION_ATTACHMENT_MAX = 5_000_000;
export const CONVERSATION_ATTACHMENT_CHUNK_MAX = 700_000;

/**
 * An image written where a conversation's pane can attach it, as `<name>` in the conversation's own
 * image directory: the path to put in the message, as the pane names it. Its bytes are the body, up
 * to IMAGE_MAX (pod.ts); see POST /conversations/{id}/image. Optional `chunk` carries `offset` and
 * `final` for multi-chunk attachments up to CONVERSATION_ATTACHMENT_MAX.
 */
export async function writeConversationImage(
  id: string,
  name: string,
  bytes: Uint8Array,
  chunk?: { offset: number; final: boolean },
): Promise<string> {
  const params = chunk
    ? new URLSearchParams({ name, offset: String(chunk.offset), final: chunk.final ? '1' : '0' })
    : new URLSearchParams({ name });
  const written = await conversationApi(conversationPath(id, `/image?${ params }`), {
    method: 'POST', body: bytes, headers: { 'Content-Type': 'application/octet-stream' }, timeoutMs: PANE_CALL_MS,
  });

  if (chunk && !chunk.final) {
    return '';
  }
  if (!String(written?.path || '').startsWith('/')) {
    throw new Error('dev-api did not say where the image was written.');
  }

  return written.path;
}

/**
 * Write a conversation attachment (image or text/JSON/SVG up to 5 MiB) into the conversation's
 * image directory. Uses single-shot `POST /conversations/{id}/image` up to 700 KiB and chunks
 * larger files with `offset`/`final` query params so no request crosses Rancher's 1 MiB proxy limit.
 */
export async function writeConversationAttachment(id: string, name: string, bytes: Uint8Array): Promise<string> {
  if (!bytes?.length) {
    throw new Error('Attachment is empty.');
  }
  if (bytes.length > CONVERSATION_ATTACHMENT_MAX) {
    throw new Error(`Attachment exceeds ${ CONVERSATION_ATTACHMENT_MAX } bytes.`);
  }
  if (bytes.length <= CONVERSATION_ATTACHMENT_CHUNK_MAX) {
    return writeConversationImage(id, name, bytes);
  }

  let finalPath = '';

  for (let offset = 0; offset < bytes.length; offset += CONVERSATION_ATTACHMENT_CHUNK_MAX) {
    const end = Math.min(bytes.length, offset + CONVERSATION_ATTACHMENT_CHUNK_MAX);
    const slice = bytes.subarray(offset, end);
    const final = end >= bytes.length;
    const path = await writeConversationImage(id, name, slice, { offset, final });

    if (final) {
      finalPath = path;
    }
  }

  return finalPath;
}

export async function renameConversation(workspace: string, id: string, title: string): Promise<void> {
  await (await requireAgents()).agent.rename(id, title);
}

/**
 * Stop its agent and keep the conversation (dev-api's POST /conversations/{id}/rest): its history, its name and its id
 * stay, the listing says it is resting, and the next start or message resumes it. A tab's "Stop the agent" and "Close".
 */
export async function restConversation(id: string): Promise<void> {
  try {
    await conversationApi(conversationPath(id, '/rest'), {
      method: 'POST', body: '{}', timeoutMs: CONVERSATION_CALL_MS, wake: false,
    });
  } catch (e) {
    // An agent that rests runs no conversation, so this one has stopped already and nothing is started to stop it.
    if (agentOriginal() || !agentNotAnswering(e) || (await readAgent(true))?.state !== 'stopped') {
      throw e;
    }
  }
}

/**
 * End it: the registry entry and the tmux session with claude in it, both in the agent pod.
 *
 * One call to dev-api (endAgentSession in agent.ts), which has agents-api kill the session and
 * remove the conversation's directory together.
 */
export async function endConversation(workspace: string, id: string): Promise<void> {
  launchesMade.delete(id);
  await (await requireAgents()).agent.end(id);
}

/**
 * Fork a conversation: a second one that opens with the first's history behind it.
 *
 * What it is for is steering. A conversation that has got somewhere useful and is about to be
 * taken in a direction that may not work is one worth keeping; the fork is the copy to spend,
 * and the original stays exactly as it was. Nothing is sent into either of them - the fork comes
 * up at a prompt, with the turns above it, waiting.
 *
 * One call to dev-api since step A4b, which does the three steps in their order (see pane-fork.mjs):
 * agents-api allocates the new id, copies the transcript under a new uuid and claims it for the new
 * pane, and only then is the pane started. A fork that cannot copy the history is not a fork, and
 * dev-api ends what it made for it. Which CLI holds the original is `listConversations`' `cli`, the
 * pane's own record: a fork held with the other program would resume nothing. A fork whose pane start met the hold
 * on restarts (`started: false`) is kept for its chat to say when it starts (start-holds.mjs, UP-4).
 */
export async function forkConversation(workspace: string, source: ProjectConversation, title = ''): Promise<ProjectConversation> {
  const forked = await conversationApi(conversationPath(source.id, '/fork'), {
    method:    'POST',
    body:      JSON.stringify({ title: title || forkTitle(source.title), cli: source.cli === 'agy' ? 'agy' : '' }),
    // A transcript can be tens of megabytes, and dev-api waits for its copy.
    timeoutMs: 180_000,
  });

  holdForkStart(forked);

  return conversationHandle(workspace, String(forked.id), forked.title || title || forkTitle(source.title), forked.cli || '');
}

/**
 * Queue a prompt for a conversation to open with: read by its pane when it starts, after anything
 * already waiting (queueSessionPrompt in agent.ts, through dev-api). A pane that is running already
 * does not read its queue; `sendToPane` types into one.
 */
export async function queuePrompt(attach: Attachment, prompt: string): Promise<void> {
  await (await requireAgents()).agent.queue(attach.id, prompt);
}

/**
 * Start a conversation's pane with nobody attached, so an agent's run begins the moment it is asked
 * for rather than the next time somebody opens the tab. dev-api's since step A4b (see
 * startConversationPane); `workspace` is what the id already says, kept for the callers that pass it.
 */
export async function startPaneDetached(workspace: string, id: string, cli = ''): Promise<void> {
  await startConversationPane(id, { cli });
}

// ── The agents extension's browser API ──────────────────────────────────────────────────────
//
// The agents extension puts its terminal, and the agent pod behind it, on `window.__agents`.
// Every pane this extension shows is that component: the conversation list, the review agent docked over
// a pull request, a discussion under one comment. Borrowed rather than copied, so there is one
// terminal in this dashboard and one place it is fixed.

export const AGENTS_GLOBAL = '__agents';
export const AGENTS_READY_EVENT = 'agents:ready';

/**
 * What to say when the conversation API is not on `window`.
 *
 * It used to name an extension to go and install. There is nothing to install now - the agents
 * half is part of this bundle (see index.ts) - so the only way to be here is that this page
 * rendered before its own entry point finished, or that something in it threw. A reload is the
 * honest advice, and the console has the rest.
 */
export const STUDIO_API_SINCE = 'this extension\'s own agent API, which did not load; reload the page';

export interface StudioBrowserApi {
  version: string;
  terminal: { component: unknown };
  agent: {
    namespace: string;
    container: string;
    pod(): Promise<string | null>;
    command(id: string, mode?: 'claude' | 'agy' | 'shell'): string[];
    /** The drawer's own conversations (`agent-<n>`). */
    sessions(): Promise<{ id: string; title: string; cli?: string }[]>;
    /** `cli` is which CLI holds it, from the pane's own record. Optional: an older bundle on
     * the page answers without it, and '' and undefined both read as claude. */
    projectSessions(project: string): Promise<{ id: string; title: string; cli?: string }[]>;
    /**
     * What each conversation is doing, by id, as dev-api's document says. A conversation that has
     * never run has no entry, so a missing id means no agent. Nothing here calls it any more: this
     * page reads the document itself (`conversationStatesById`).
     *
     * Optional, like `cli` above and for the same reason: a page can be holding a bundle older
     * than this one, and every caller has a path that does not need it.
     */
    states?(project?: string): Promise<Record<string, AgentActivity>>;
    /** Every workspace conversation in the pod with what each is doing; see agent.ts. */
    projectConversations?(): Promise<{ id: string; project: string; state: AgentActivity }[]>;
    /** A new drawer conversation; its id. `from` is where it was started, for the id to carry. */
    start(from?: ConversationOrigin): Promise<string>;
    /** `from` is where it was started, which the id carries; see conversation-id.mjs. */
    startInProject(project: string, title?: string, prompt?: string, from?: ConversationOrigin): Promise<string>;
    queue(id: string, prompt: string): Promise<void>;
    rename(id: string, title: string): Promise<void>;
    end(id: string): Promise<void>;
    pane(id: string, lines?: number): Promise<{ text: string; running: boolean }>;
  };
}

/** The agents extension's browser API, if its bundle has loaded. */
export function studioApi(): StudioBrowserApi | null {
  const w = window as unknown as Record<string, unknown>;
  const api = w[AGENTS_GLOBAL] as StudioBrowserApi | undefined;

  return api?.terminal?.component ? api : null;
}

/** The API, or an error that says what to install. */
async function requireAgents(): Promise<StudioBrowserApi> {
  const api = await waitForStudio();

  if (!api) {
    throw new Error(`Nothing here can hold a conversation: ${ STUDIO_API_SINCE }.`);
  }

  return api;
}

/**
 * The API, waiting for it if the agents extension's bundle is still loading.
 *
 * Extensions load in no particular order, so a page of this one can render before the agents
 * extension has installed its API. It fires an event when it does; failing that, a short poll,
 * because one that is installed but slow is the common case and one that is absent is rare.
 */
export function waitForStudio(timeoutMs = 15000): Promise<StudioBrowserApi | null> {
  const now = studioApi();

  if (now) {
    return Promise.resolve(now);
  }

  return new Promise((resolve) => {
    let timer: ReturnType<typeof setInterval> | null = null;
    let deadline: ReturnType<typeof setTimeout> | null = null;
    const done = (api: StudioBrowserApi | null) => {
      window.removeEventListener(AGENTS_READY_EVENT, onReady);
      if (timer) {
        clearInterval(timer);
      }
      if (deadline) {
        clearTimeout(deadline);
      }
      resolve(api);
    };
    const onReady = () => done(studioApi());

    window.addEventListener(AGENTS_READY_EVENT, onReady);
    timer = setInterval(() => {
      const api = studioApi();

      if (api) {
        done(api);
      }
    }, 500);
    deadline = setTimeout(() => done(studioApi()), timeoutMs);
  });
}
