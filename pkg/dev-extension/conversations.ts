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
  workspaceNamespace, workspacePod, WORKSPACE_CONTAINER, podExecOnce, clusterBase, devFetch
} from './api';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
import {
  workspaceWorkdir, workspaceShellWrapper, AGENT_HOME, AGENT_WORKSPACE
} from './config/constants';
import type { SessionMode, ConversationOrigin, AgentActivity } from './agent';
// One answer to every "which workspace is this id's" and "is this an id at all", shared with
// agent.ts, the pod's sessions.sh and the in-cluster API. See conversation-id.mjs.
import { conversationProject, conversationLabel, isConversationId } from './conversation-id.mjs';
import { paneSendScript, paneReadyScript } from './pane-send.mjs';
// The two timer-driven reads, as scripts the pod's state service runs from the same module.
import { reportScript } from './agent-reads.mjs';
import { podStateText, PodStateUnavailable } from './pod-state';
import { forkScript, forkTitle, FORK_UUID_RE } from './pane-fork.mjs';
import { watch as watchPath, pushed } from './events';

/** Where the agents extension's API is. The agents extension made the agent pod, so this is its cluster. */
const STUDIO_CLUSTER = 'local';

/**
 * The base every exec into the agent pod must use. `podExecOnce` defaults to the module-global BASE,
 * which follows the last-opened workspace's cluster - so on a downstream workspace (BASE = that
 * cluster) an agent-pod exec would go to a cluster the pod is not in, and every conversation call
 * (list, states, start a pane, reconnect) would 404 there. The agent pod is always on STUDIO_CLUSTER,
 * so pin these to it and never to BASE. This is the same BASE-leak that bit the secret store; see api.ts.
 */
const AGENT_BASE = clusterBase(STUDIO_CLUSTER);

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

export async function listConversations(workspace: string): Promise<ProjectConversation[]> {
  const api = await requireAgents();
  const sessions = await api.agent.projectSessions(workspace);
  const pod = sessions.length ? (await workspacePod(workspace).catch(() => null)) || '' : '';

  // `cli` carried through so the chat can name the right assistant: the pane's own record is
  // the only thing that knows, and a conversation made in another tab is every conversation
  // after a reload.
  return sessions.map((session) => ({
    id: session.id, title: session.title, cli: session.cli || '', attach: attachment(workspace, session.id, pod, session.cli === 'agy' ? 'agy' : 'claude'),
  }));
}

/** The in-cluster API, addressed from here rather than through reviews.ts, which imports this file. */
const DEV_API = `${ clusterBase(STUDIO_CLUSTER) }/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy`;

export interface ConversationNow {
  id: string;
  kind: string;
  workspace: string;
  state: 'working' | 'input' | 'idle' | 'finished' | 'none' | 'gone';
  was: string;
  note: string;
  stops: number;
  asks: number;
  bornAt: string;
  changedAt: string;
  alive: boolean;
  wroteAgo: number;
  /**
   * Seconds since the newest of its subagents wrote, when the watcher can say. Optional
   * because it cannot yet: `sessions.sh states-all` reports one number for the conversation
   * and its subagents together, and that script is the Agents repo's. Absent reads as -1,
   * which is "cannot tell them apart" and behaves as this always did.
   */
  subAgo?: number;
  event: string;
  message: string;
  said: string;
  question: { tool: string; header: string; options: string[] } | null;
}

export interface ConversationSnapshot {
  epoch: string;
  /** The loop has stopped; everything here is history. Not the same as a failed exec. */
  stale: boolean;
  /** The last listing failed. The states are old rather than wrong - say so, do not act on it. */
  ok: boolean;
  detail: string;
  podSettled: boolean;
  conversations: Record<string, ConversationNow>;
}

/**
 * A snapshot out of dev-api's own answer: the guard and the shape, in one place.
 *
 * This exists because `/conversations` is now watched on the page's socket, and a watched path
 * delivers dev-api's answer *verbatim* - the route's `conversations` is an array, sorted by when
 * each last changed, while a `ConversationSnapshot` keys them by id because every consumer looks
 * one up by id. Normalising inside `conversationSnapshot` alone was fine while a fetch was the
 * only way in; it is not fine now, and a subscriber that assigned the frame straight through got
 * an array under the Record's type and silently missed on every lookup. So both ways in - the
 * fetch below and a push - come through here, and the guard travels with the shape rather than
 * being the thing a second caller forgets.
 *
 * `null` for an answer that is not saying anything. See the fetch below for why empty is not the
 * same as nothing there.
 */
export function snapshotFromAnswer(answer: Json): ConversationSnapshot | null {
  /*
   * Nothing to say is not the same as nothing there.
   *
   * The guard used to be `!answer?.conversations`, and an empty array is truthy - so for the half
   * minute after dev-api restarted, before its first listing had run, this answered "a snapshot
   * with no conversations" and the deck drew every agent as gone. So a snapshot is only used when
   * it is actually saying something: empty, stale, or a listing that failed leave Focus with what
   * it held. What each conversation is DOING, for every other surface, is `heardConversations`
   * below, which keeps the document whatever it says and lets the page say how old it is.
   */
  if (!answer?.conversations?.length || answer.stale || answer.ok === false) {
    return null;
  }

  return {
    epoch:         String(answer.epoch || ''),
    stale:         false,
    ok:            answer.ok !== false,
    detail:        String(answer.detail || ''),
    podSettled:    answer.podSettled !== false,
    conversations: Object.fromEntries((answer.conversations as Json[]).map((c) => [String(c.id), c as ConversationNow])),
  };
}

/**
 * A read of the agent pod: agents-api through dev-api where it can, the exec where it cannot.
 *
 * The same shape `sessionScript` keeps in agent.ts, for the reader here that runs on a timer.
 * `PodStateUnavailable` is the only thing `podStateText` throws and it means exactly "ask the old
 * way" - a dev-api or a service that is not answering, a route one of them does not have yet, a
 * service inside its cooldown. Anything else belongs to the caller. Step A4 takes the exec away.
 *
 * The script is a thunk because building it is not free and the HTTP path never needs it.
 */
async function readAgent(pod: string, path: string, script: () => string): Promise<string> {
  try {
    return await podStateText(path);
  } catch (e) {
    if (!(e instanceof PodStateUnavailable)) {
      throw e;
    }
  }

  const api = await requireAgents();

  return podExecOnce(api.agent.namespace, pod, api.agent.container, ['/bin/sh', '-c', script()], AGENT_BASE);
}

export async function conversationSnapshot(): Promise<ConversationSnapshot | null> {
  const answer = await devFetch(`${ DEV_API }/conversations`).catch(() => null);

  return snapshotFromAnswer(answer);
}

/** Look now, for a caller that has just changed something. One call, best effort. */
export function refreshConversations(): Promise<void> {
  return devFetch(`${ DEV_API }/conversations/refresh`, { method: 'POST' }).then(() => undefined).catch(() => undefined);
}

// ── What each conversation is doing ───────────────────────────────────────────────────────────
//
// dev-api's to say, and nobody else's. agents-api works each conversation's state out with the one
// copy of the rules (agent-activity.mjs), dev-api folds it into its `/conversations` document and
// pushes that on the page's socket, and every surface here draws from that one document: the
// sidebar's dot (workspace-status.ts), the rail's tabs, the drawer's, Focus. The page used to read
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
 * The `/conversations` answer this tab last heard, when it was last known current, and whether the
 * last read of it went unanswered.
 */
export const conversationsHeard: { answer: Json; at: number; failed: boolean } = { answer: null, at: 0, failed: false };
const conversationListeners = new Set<(answer: Json) => void>();
let conversationsWatched = false;
let conversationsReading: Promise<Json> | null = null;

/** A document heard, pushed or read, handed to whoever listens. */
function takeConversations(answer: Json): void {
  if (!Array.isArray(answer?.conversations) || answer === conversationsHeard.answer) {
    return;
  }
  Object.assign(conversationsHeard, { answer, at: Date.now(), failed: false });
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
  conversationsReading ||= devFetch(`${ DEV_API }/conversations`).then((answer) => {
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
  const [sessions, states] = await Promise.all([api.agent.projectSessions(workspace), conversationStatesById(workspace)]);

  if (!states) {
    throw new Error('dev-api has not said what this workspace\'s conversations are doing.');
  }

  return Object.fromEntries(sessions.map((session) => [session.id, states.get(session.id) || 'none']));
}

export interface AgentReport {
  at: string;
  text: string;
  /** The conversation it came from, so the page can open it. */
  conversation: string;
}

/**
 * The last thing the agent said in a workspace, out of the newest transcript of its
 * conversations: the report a skill ends with, or wherever it has got to. Read in the agent
 * pod with node, which is there, rather than pulling a transcript that can be many megabytes
 * through an exec. Meta lines and subagents' side chains are skipped.
 */
export async function latestAgentReport(workspace: string): Promise<AgentReport | null> {
  const api = await requireAgents();
  // Neither the pod lookup nor the exec is caught here any more. Both used to come back as
  // `null`, which the callers cannot tell from "the agent has not said anything yet" - so a
  // minute of the API being away read as the report not existing, and the section vanished
  // under whoever was reading it. The one caller that wants absence still catches its own.
  const pod = await api.agent.pod();

  if (!pod) {
    throw new Error('The agent pod is not there to read the report from.');
  }
  const workdir = workspaceWorkdir(workspace);
  const out = await readAgent(pod, `/report?workdir=${ encodeURIComponent(workdir) }`, () => reportScript(workdir));

  // The script always says something - `null` when there is no transcript, `@@FILE` when there
  // is. Nothing at all means the exec itself did not land.
  if (!out.trim()) {
    throw new Error('The agent pod did not answer the report read.');
  }
  const file = /@@FILE (\S+)/.exec(out)?.[1] || '';
  const json = out.slice(out.lastIndexOf('\n') + 1).trim();

  try {
    const parsed = JSON.parse(json || 'null');

    return parsed ? { ...parsed, conversation: file.split('/').pop()?.replace(/\.jsonl$/, '') || '' } : null;
  } catch {
    return null;
  }
}

/** A string as base64, the way every script here hands text to the pod: bytes first, so UTF-8 survives. */
function base64Of(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

/**
 * Type something into a conversation that is already running.
 *
 * `queuePrompt` writes the file the pane's loop reads *when claude starts*, which is right for
 * a conversation that has not begun and does nothing at all for one that has: the prompt sat
 * in the queue and the person watched an idle pane. This is the other half - the text pasted
 * into the pane's tmux and entered, which is what a person at the terminal does.
 *
 * Through a buffer rather than `send-keys` with the text on the command line: a prompt holds
 * quotes, newlines and dollars, and a buffer is the one path that carries them untouched.
 *
 * Then checked, which is the part that was missing. The script ended `echo SENT` on a line of
 * its own, so SENT was printed whether or not tmux had found the pane, whether or not the
 * paste landed and whether or not the Enter submitted anything - tmux says all three on
 * stderr, and the exec only reads stdout. Two live panes were found holding a prompt in the
 * composer that had never been entered, under a page that had said the agent was working on
 * it. So each tmux call now reports its own failure, and the Enter is pressed until the pane
 * shows the prompt gone from its composer: one press is not reliably taken, because a TUI that
 * has just been handed a bracketed paste is still reading it.
 */
export async function sendToPane(id: string, text: string, woken = false): Promise<void> {
  const api = await requireAgents();
  const pod = await api.agent.pod();

  if (!pod) {
    throw new Error('The agent pod is not running, so there is nothing to type into.');
  }
  if (!isConversationId(id)) {
    throw new Error(`"${ id }" is not a conversation id.`);
  }
  if (!text.trim()) {
    throw new Error('There is nothing to send.');
  }
  const file = `/tmp/.say-${ Date.now().toString(36) }`;
  const frag = `${ file }.frag`;
  const events = `${ AGENT_WORKSPACE }/sessions/${ id }.events.jsonl`;
  /*
   * What to look for in the composer afterwards: enough of the first line to be this prompt and
   * not some other text on the screen, and short enough that the composer's own wrapping cannot
   * break it across two lines.
   */
  const probe = (text.split('\n').find((l) => l.trim()) || text).trim().slice(0, 48);
  const script = [
    `export PATH=${ AGENT_HOME }/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH`,
    `echo ${ base64Of(text) } | base64 -d > ${ file }`,
    `echo ${ base64Of(probe) } | base64 -d > ${ frag }`,
    `chmod 666 ${ file } ${ frag } 2>/dev/null || true`,
    // As the pane's user: the tmux server is theirs, and root's is a different one.
    `as_user() { if [ "$(id -u)" = 0 ]; then setpriv --reuid=1000 --regid=1000 --init-groups env HOME=${ AGENT_HOME } "$@"; else env HOME=${ AGENT_HOME } "$@"; fi; }`,
    // The send itself, which the chat's composer runs too: see pane-send.mjs, which carries the
    // reasoning and the thing this used to get wrong.
    ...paneSendScript({
      pane: `mc-${ id }`, file, frag, events, as: 'as_user ',
    }),
  ].join('\n');
  const out = await podExecOnce(api.agent.namespace, pod, api.agent.container, ['/bin/sh', '-c', script], AGENT_BASE);
  const said = out.trim().split('\n').pop() || '';

  if (said === 'SENT') {
    return;
  }
  // Idle ones are closed after half an hour (seed/agent/rest-idle.mjs), so no pane is ordinary now:
  // start it, wait until it can take the message, and send once more.
  const workspace = conversationProject(id);

  if (said === 'NOPANE' && !woken && workspace) {
    await startPaneDetached(workspace, id);
    await podExecOnce(api.agent.namespace, pod, api.agent.container, ['/bin/sh', '-c', [
      `as_user() { if [ "$(id -u)" = 0 ]; then setpriv --reuid=1000 --regid=1000 --init-groups env HOME=${ AGENT_HOME } "$@"; else "$@"; fi; }`,
      ...paneReadyScript({ pane: `mc-${ id }`, as: 'as_user ' }),
    ].join('\n')], AGENT_BASE);

    return sendToPane(id, text, true);
  }
  throw new Error(SEND_FAILURE[said] || `The message could not be typed into ${ id }: ${ out.trim().slice(-200) || 'the pane did not answer' }`);
}

/** What each thing the send script can end with means, said the way the rail shows it. */
const SEND_FAILURE: Record<string, string> = {
  NOBUFFER: 'The agent pod would not take the message: tmux refused the buffer it is pasted from.',
  NOPANE:   'That conversation has no pane running to type into - reopen it and it will start again.',
  STUCK:    'The message reached the conversation but it would not take it: the text is sitting in its prompt box unsent. Open the conversation and press Enter.',
  NOTTYPED: 'The conversation never took the message: its prompt box is exactly as it was. It may have been compacting - try again, or open it and ask there.',
};

/** Where one conversation's transcript is, in the agent pod: from the id its pane recorded, or its state file. */
export async function transcriptPathOf(workspace: string, id: string): Promise<string> {
  const api = await requireAgents();
  const pod = await api.agent.pod().catch(() => null);

  // Checked, not trusted: the id goes into a shell command below.
  if (!pod || !isConversationId(id)) {
    return '';
  }
  const dir = `${ AGENT_HOME }/.claude/projects/${ workspaceWorkdir(workspace).replace(/\//g, '-') }`;
  const script = [
    `s=$(cat ${ AGENT_WORKSPACE }/sessions/${ id }.id 2>/dev/null | tr -d '\\n')`,
    `[ -n "$s" ] || s=$(node -e 'try{process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).sessionId||""))}catch(e){}' ${ AGENT_WORKSPACE }/sessions/${ id }.state.json 2>/dev/null)`,
    `[ -n "$s" ] && [ -f "${ dir }/$s.jsonl" ] && echo "${ dir }/$s.jsonl"`,
  ].join('\n');

  return (await podExecOnce(api.agent.namespace, pod, api.agent.container, ['/bin/sh', '-c', script], AGENT_BASE).catch(() => '')).trim();
}

/**
 * Start a conversation, optionally with a name and the prompt it opens with.
 *
 * Registered with the agents extension, which is what hands out the id; the prompt is queued in
 * the workspace's pod, where the pane will run. A workspace whose pod is not up yet takes the
 * registration and rejects the prompt: callers that can wait (reviews.ts) queue it themselves
 * once the pod is there.
 *
 * `from` is where it was started - a path and a line, or a label - and the pod puts it in the
 * id, so the conversation says what it is about before anybody opens it. A caller with nowhere
 * in particular passes nothing and gets the short id it would have got before.
 */
export async function startConversation(workspace: string, title = '', prompt = '', cli = '', from: ConversationOrigin = ''): Promise<ProjectConversation> {
  const api = await requireAgents();
  const before = new Set((await api.agent.projectSessions(workspace).catch(() => [])).map((s) => s.id));
  let id: string;

  try {
    // The fourth argument is where this was started from, and it ends up in the id. An older
    // agents bundle on the page ignores it and answers with the short form, which is the same
    // id it would have given before - so a page that is half upgraded still works, it just
    // makes conversations that cannot say where they came from.
    id = await api.agent.startInProject(workspace, title, '', from);
  } catch (e) {
    // The registry's exec answers through a websocket the apiserver proxy sometimes closes
    // before the final status frame, and the agents extension reports that as a failure even
    // when the mkdir and the rename behind it went through. So before giving up, look: if
    // exactly one conversation appeared, that is the one that was asked for.
    const after = (await api.agent.projectSessions(workspace).catch(() => [])).filter((s) => !before.has(s.id));

    if (after.length !== 1) {
      throw e;
    }
    id = after[0].id;
    if (title && after[0].title !== title) {
      await api.agent.rename(id, title).catch(() => {});
    }
  }

  // `agy` as the mode is shell.sh's shorthand for "the assistant, held with that CLI"; the
  // pane then records it, so reopening this conversation later gets the same one without
  // anything here having to remember. See seed/shell.sh.
  const mode: SessionMode = cli === 'agy' ? 'agy' : 'claude';
  const conversation = { id, title: title || conversationLabel(id), attach: attachment(workspace, id, (await workspacePod(workspace).catch(() => null)) || '', mode) };

  if (prompt) {
    await api.agent.queue(id, prompt);
  }

  return conversation;
}

export async function renameConversation(workspace: string, id: string, title: string): Promise<void> {
  await (await requireAgents()).agent.rename(id, title);
}

/**
 * End it: the registry entry and the tmux session with claude in it, both in the agent pod.
 *
 * One call now that the pane lives there - the agents extension's `end` kills the session and
 * removes the conversation's directory together.
 */
export async function endConversation(workspace: string, id: string): Promise<void> {
  await (await requireAgents()).agent.end(id);
}

/** What each thing the fork script can end with means, said the way a tab shows it. */
const FORK_FAILURE: Record<string, string> = {
  NOID:         'That conversation has not said anything yet, so there is no history to fork. Ask it something first.',
  NOTRANSCRIPT: 'Its transcript is not in the agent pod any more, so there is nothing to copy.',
  NOCOPY:       'The transcript could not be copied in the agent pod.',
};

/**
 * Fork a conversation: a second one that opens with the first's history behind it.
 *
 * What it is for is steering. A conversation that has got somewhere useful and is about to be
 * taken in a direction that may not work is one worth keeping; the fork is the copy to spend,
 * and the original stays exactly as it was. Nothing is sent into either of them - the fork comes
 * up at a prompt, with the turns above it, waiting.
 *
 * Three steps, in this order. The pod allocates the new id (`startConversation`, which is a
 * mkdir and therefore collision-free between two browser tabs). The transcript is copied under a
 * new uuid and claimed for the new pane - see pane-fork.mjs, which is also where the order is
 * explained. Only then is the pane started, because a pane started first would open a
 * conversation of its own and record that instead.
 *
 * A fork that cannot copy the history is not a fork, so the empty conversation the first step
 * made is ended rather than left behind as a tab nobody asked for.
 */
export async function forkConversation(workspace: string, source: ProjectConversation, title = ''): Promise<ProjectConversation> {
  const api = await requireAgents();
  const pod = await api.agent.pod();

  if (!pod) {
    throw new Error('The agent pod is not running, so there is nothing to fork.');
  }

  // Checked, not trusted: the id goes into a shell command below.
  if (!isConversationId(source.id)) {
    throw new Error(`"${ source.id }" is not a conversation id.`);
  }

  // Which CLI holds it, from the pod's own record of the pane - the only thing that knows, and
  // what `listConversations` carries through. A fork held with the wrong program resumes
  // nothing: the two keep their histories in different places entirely.
  const agy = source.cli === 'agy';
  const uuid = globalThis.crypto?.randomUUID?.() || '';

  if (!FORK_UUID_RE.test(uuid)) {
    throw new Error('This browser would not make an id for the forked conversation.');
  }

  const forked = await startConversation(workspace, title || forkTitle(source.title), '', agy ? 'agy' : '', { label: 'fork' });
  // The same transcript directory the chat view reads and transcriptPathOf answers with: claude
  // keeps one file per conversation under a directory named for the working directory, agy a
  // directory per conversation under its brain.
  const script = forkScript({
    sessions:   `${ AGENT_WORKSPACE }/sessions`,
    source:     source.id,
    target:     forked.id,
    uuid,
    projectDir: agy ? '' : `${ AGENT_HOME }/.claude/projects/${ workspaceWorkdir(workspace).replace(/\//g, '-') }`,
    brain:      agy ? `${ AGENT_HOME }/.gemini/antigravity-cli/brain` : '',
  }).join('\n');

  const out = await podExecOnce(api.agent.namespace, pod, api.agent.container, ['/bin/sh', '-c', script], AGENT_BASE)
    .catch((e: Error) => `EXEC ${ e?.message || e }`);
  const said = out.trim().split('\n').pop() || '';

  if (said !== 'FORKED') {
    await endConversation(workspace, forked.id).catch(() => {});
    throw new Error(FORK_FAILURE[said] || `${ source.id } could not be forked: ${ out.trim().slice(-200) || 'the agent pod did not answer' }`);
  }

  await startPaneDetached(workspace, forked.id, agy ? 'agy' : '');

  return forked;
}

/**
 * Queue a prompt for a conversation to open with, or say something into one that is running.
 *
 * The agents extension's, because the pane is in its pod: it writes the file the pane reads on
 * its first start and types into the tmux session when one is already running.
 */
export async function queuePrompt(attach: Attachment, prompt: string): Promise<void> {
  await (await requireAgents()).agent.queue(attach.id, prompt);
}

/**
 * Start a conversation's pane with nobody attached: shell.sh in `start` mode makes the tmux
 * session detached, and claude in it reads whatever was queued. Run from the agent pod the
 * way a terminal would, so an agent's run begins the moment it is asked for rather than the
 * next time somebody opens the tab.
 */
export async function startPaneDetached(workspace: string, id: string, cli = ''): Promise<void> {
  const api = await requireAgents();
  const pod = await api.agent.pod();

  if (!pod) {
    throw new Error('The agent pod is not running, so there is nothing to start the pane from.');
  }
  // The seventh argument is which CLI holds it. shell.sh reads the pane's own record when
  // nothing says, and a conversation that has never run has no record - so a detached start is
  // the one place the CLI has to be passed, or a fork of an Antigravity conversation comes back
  // as claude. '' leaves shell.sh's own answer, which is every caller that had one already.
  const argv = ['/bin/sh', '/seed/shell.sh', id, workspaceWorkdir(workspace), AGENT_HOME, 'start', workspaceShellWrapper(workspace), ...(cli ? [cli] : [])];

  await podExecOnce(api.agent.namespace, pod, api.agent.container, argv, AGENT_BASE);
}

// ── The agents extension's browser API ──────────────────────────────────────────────────────
//
// The agents extension puts its terminal, and the agent pod behind it, on `window.__agents`
// (Extension Studio 0.5.92 to 0.5.93 put the same on `window.__extensionStudio`). Every pane
// this extension shows is that component: the conversation list, the review agent docked over
// a pull request, a discussion under one comment. Borrowed rather than copied, so there is one
// terminal in this dashboard and one place it is fixed.

export const AGENTS_GLOBAL = '__agents';
export const STUDIO_GLOBAL = '__extensionStudio';
export const AGENTS_READY_EVENT = 'agents:ready';
export const STUDIO_READY_EVENT = 'extension-studio:ready';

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
  const api = (w[AGENTS_GLOBAL] || w[STUDIO_GLOBAL]) as StudioBrowserApi | undefined;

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
      window.removeEventListener(STUDIO_READY_EVENT, onReady);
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
    window.addEventListener(STUDIO_READY_EVENT, onReady);
    timer = setInterval(() => {
      const api = studioApi();

      if (api) {
        done(api);
      }
    }, 500);
    deadline = setTimeout(() => done(studioApi()), timeoutMs);
  });
}
