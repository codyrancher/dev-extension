// The conversation listing's pure half: agents-api's list (seed/agent/state-api.mjs, `/conversations`
// and its stream) held in dev-api, and each record as a row of the `dev-conversations` document.
// server.mjs (listingTick, absorb) does the reading, the folding into the document and the timing.
//
// agents-api is the one place a conversation's state is computed, so a record's `state` is taken
// as it comes. What dev-api adds is history: the counters, the `gone` a conversation leaves, what
// it last said. A state file whose conversation has ended is an orphan in agents-api's answer and
// never becomes a row: the document's ended conversations are the ones that went.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name here is in the server's
// scope: they all start with `agentsListing`/`AGENTS_LISTING`.
import {
  parseConversationId, isConversationId, conversationProject, conversationLabel,
} from '../conversation-id.mjs';
import { hookAsks } from '../agent-activity.mjs';

/**
 * The whole list is read at least this often, stream or no stream.
 *
 * The stream carries only conversations whose rev moved, and rev moves with the state, the title
 * and the birth: a fact that changes alone - a pane closed for being idle, which is still idle -
 * reaches the document on these reads, and so does anything a dropped stream missed. With the
 * stream down this and the doorbell are all there is.
 */
export const AGENTS_LISTING_FLOOR_MS = 60_000;
/** How long after a stream ends the next is opened: doubling from this to the cap while each fails. */
export const AGENTS_LISTING_RETRY_MS = 2_000;
export const AGENTS_LISTING_RETRY_MAX_MS = 5 * 60_000;

/** The states agents-api computes. Its `''` is doubt about a conversation it has never been sure of. */
const AGENTS_LISTING_STATES = new Set(['working', 'input', 'idle', 'finished', 'none']);

/** Nothing heard yet: `rev` 0 is what a frame or a read is compared against. */
export function agentsListingEmpty() {
  return {
    rev: 0, at: '', podStartedAt: '', conversations: new Map(), orphans: 0,
  };
}

/**
 * One agents-api record as the document's row: the fields the exec listing produced, so the
 * document and everything that reads it keep their shape. `null` for an id that is not a
 * conversation's, since an id here becomes a file name under the agent pod's sessions.
 */
export function agentsListingRow(record) {
  const id = String(record?.id || '');
  const parsed = parseConversationId(id);

  if (!parsed) {
    return null;
  }
  const workspace = parsed.project || '';
  // A machine workspace's chat (`m-<name>`, designs/machines/spec.md 5.1) runs on its machine, not in a pod workspace.
  const machineWorkspace = parsed.machineWorkspace || '';
  const wroteAgo = Number(record.wroteAgo);
  const cost = typeof record.cost === 'number' ? record.cost : NaN;

  return {
    id,
    // A private workspace's (multi-user phase 3) has no workspace and is not the drawer's; nor has a machine workspace's.
    kind:         workspace ? 'workspace' : parsed.privateWorkspace ? 'private' : machineWorkspace ? 'machine' : 'drawer',
    workspace,
    // Which machine workspace, for the Assistant's asking row and the Workspaces page's groups (spec C11).
    ...(machineWorkspace ? { machineWorkspace } : {}),
    // Workbench's own agent working there, rather than the machine's CLI (seed/agent/machine-agent.mjs).
    ...(machineWorkspace && record.machineAgent === 'workbench' ? { machineAgent: 'workbench' } : {}),
    // Which conversation under this id: the generation `sessions.sh new` stamped, or the directory's
    // birth for one made before there were stamps. See agentsListingReborn.
    born:         String(record.born || ''),
    event:        String(record.event || ''),
    notification: String(record.notification || ''),
    message:      String(record.message || '').slice(0, 500),
    reason:       String(record.reason || '').slice(0, 80),
    at:           String(record.at || ''),
    transcript:   String(record.transcript || ''),
    alive:        !!record.alive,
    resting:      !!record.resting,
    wroteAgo:     Number.isFinite(wroteAgo) ? wroteAgo : -1,
    // US dollars its session has cost so far, or null when agents-api cannot say (an agents-api
    // older than the field, an agy pane, a conversation never opened).
    cost:         Number.isFinite(cost) && cost >= 0 ? cost : null,
    // Which CLI its pane runs, off the pane's own record: what a chat is drawn as, whoever opened it.
    cli:          record.cli === 'agy' || record.cli === 'claude' ? record.cli : '',
    // Subagents writing now (agent-conversations.mjs), 0 from an agents-api older than the count.
    subagents:    Math.max(0, Math.floor(Number(record.subagents) || 0)),
    // Whether only its subagents are working, its main agent stopped (agent-conversations.mjs activityBackground);
    // false from an agents-api older than the field.
    background:   record.background === true && record.state === 'working',
    // What its pane was started with (agent-conversations.mjs, launchOfFile), for the chat's model pill.
    ...(agentsListingLaunch(record.launch) ? { launch: agentsListingLaunch(record.launch) } : {}),
    // Structured runtime ('acp' or 'stream-json'), absent for legacy tmux conversations.
    ...(record.adapter === 'acp' || record.adapter === 'stream-json' ? { adapter: record.adapter } : {}),
    // Whose pod it is in (agentsListingMerge); a row of the adopted pod keeps the owner it was stamped with.
    ...(record.owner ? { owner: String(record.owner) } : {}),
    // What a structured chat's open request asks (agent-conversations.mjs adapterAsk): My Work's row says it.
    ...(agentsListingAsk(record.ask) ? { ask: agentsListingAsk(record.ask) } : {}),
    // The name its tab shows, for the Assistant's asking row to call it by (askingMessages).
    ...(agentsListingTabTitle(record) ? { tabTitle: agentsListingTabTitle(record) } : {}),
  };
}

/**
 * The title a conversation's tab shows, when it has one of its own: typed, or given by its CLI. agents-api otherwise
 * titles it with what its id says (titleOf: `8` for `m-proj-a-8`), which is no name, so that is none here.
 */
function agentsListingTabTitle(record) {
  const title = String(record?.title || '').trim().slice(0, 200);

  return title && title !== conversationLabel(String(record?.id || '')) ? title : '';
}

/**
 * A record's open request as agents-api read it, each field a string cut as it cut it; null for none, or one that is not.
 * Its `options` are a question's or a plan's choice labels, up to the four the Assistant's row names (askingMessages).
 */
function agentsListingAsk(ask) {
  if (!ask || typeof ask !== 'object' || typeof ask.text !== 'string') {
    return null;
  }
  const tool = String(ask.tool || '');
  const options = Array.isArray(ask.options) ? ask.options.filter((o) => typeof o === 'string' && o).slice(0, 4).map((o) => o.slice(0, 80)) : [];

  return /^[\w.:-]{0,64}$/.test(tool) ? {
    tool, text: ask.text.slice(0, 300), ...(options.length ? { options } : {}), ...(ask.subagent === true ? { subagent: true } : {}),
  } : null;
}

/** A record's launch, each field checked as agents-api checked it; null for none, or for one that is not. */
function agentsListingLaunch(launch) {
  if (!launch || typeof launch !== 'object') {
    return null;
  }
  const value = /^[A-Za-z0-9._:[\]-]{0,80}$/;
  const out = {
    cli: String(launch.cli || ''), model: String(launch.model || ''), effort: String(launch.effort || ''), mode: String(launch.mode || ''),
  };

  return ['', 'claude', 'agy'].includes(out.cli) && [out.model, out.effort, out.mode].every((one) => value.test(one)) ? out : null;
}

/**
 * The firing that moved the hook's stamp, where the fold will not count it: `{ stops, asks }`, each 0 or 1.
 *
 * The fold (server.mjs, `foldOne`) counts a stop on the edge into `idle` or `finished` and an ask
 * on the edge into `input`. A turn shorter than agents-api's tick (two seconds) has no edge: the
 * listing before it said `idle` and the one after it says `idle`, and only the hook's stamp moved.
 * Its Stop was lost, and `stops` is the one thing a client compares to learn that the agent it
 * handed work to has finished. A one-word reply is such a turn. The row says which firing moved the stamp (`event`, `notification`), so it is counted here, and
 * only where there was no edge, so never twice. A Stop that lands while the state is still
 * `working` (a subagent writing) is left to the edge it is about to make.
 *
 * @param {object|null} before The document's row as it was.
 * @param {{ at: string, event: string, notification: string }} row The listing's row now.
 * @param {string} state The state now.
 */
export function agentsListingUnseen(before, row, state) {
  const none = { stops: 0, asks: 0 };

  if (!before || before.state === 'gone' || !before.hookAt || !row?.at || before.hookAt === row.at) {
    return none;
  }
  const ended = (s) => s === 'idle' || s === 'finished';
  const asked = hookAsks(row);

  return {
    stops: (row.event === 'Stop' || row.event === 'StopFailure') && ended(before.state) && ended(state) ? 1 : 0,
    asks:  asked && before.state === 'input' && state === 'input' ? 1 : 0,
  };
}

/**
 * Whether a record is a new conversation under an id the document already holds one for: the id
 * was ended and handed out again, so it starts afresh - its counters at nothing, adopted rather
 * than announced, as a conversation seen for the first time is.
 *
 * Only when the record's `born` is a generation `sessions.sh new` stamped (`stamped`), and the
 * document's row has a `born` to differ from. A conversation made before the stamps has its
 * directory's birth there, which a file system without birth times can only guess and a restarted
 * agents-api may guess differently; and a row written before rows carried `born` has nothing to
 * compare. Neither is reset: it keeps working as it did.
 *
 * @param {object|null} before The document's row as it was.
 * @param {object} record agents-api's record now.
 */
export function agentsListingReborn(before, record) {
  return !!before && before.state !== 'gone' && record?.stamped === true && typeof before.born === 'string' && !!before.born && before.born !== String(record.born || '');
}

/** A record's state, or '' for doubt and for anything this dev-api does not know, which changes nothing. */
export function agentsListingState(record) {
  const state = String(record?.state || '');

  return AGENTS_LISTING_STATES.has(state) ? state : '';
}

/**
 * The list after one answer or stream frame, and whether any conversation in it moved.
 *
 * A whole list (a read's answer, or a stream's first frame, `full`) replaces what is held; a
 * stream's later frame carries the conversations whose rev moved (`changed`) and the ids that went
 * (`gone`). The list's own `rev` only goes up, so a frame no newer than what is held - one a read
 * already brought in, since the stream and the read are the same fold - changes nothing. An answer
 * that is not `ok` is doubt: what is held stands.
 *
 * @returns {{ held: object, moved: boolean }}
 */
export function agentsListingApply(held, frame) {
  const before = held || agentsListingEmpty();

  if (!frame || frame.ok === false) {
    return { held: before, moved: false };
  }
  const rev = Number(frame.rev) || 0;

  if (rev && before.rev && rev <= before.rev) {
    return { held: before, moved: false };
  }

  const full = !!frame.full || !Array.isArray(frame.changed);

  // A whole list that is not one would end every conversation held, and so would what moved
  // applied to no list at all: the stream sends its whole list before anything that moved.
  if (full ? !Array.isArray(frame.conversations) : !before.rev) {
    return { held: before, moved: false };
  }
  const conversations = full ? new Map() : new Map(before.conversations);
  let moved = false;

  for (const record of (full ? frame.conversations : frame.changed) || []) {
    if (!record?.id) {
      continue;
    }
    const had = before.conversations.get(record.id);

    // A conversation's own rev only goes up, so one a doorbell read brought in (agentsListingOne)
    // is not taken back by a list agents-api made before it, arriving after.
    if (had && Number(record.rev) < Number(had.rev)) {
      conversations.set(record.id, had);
      continue;
    }
    moved = moved || !had || had.rev !== record.rev || had.state !== record.state;
    conversations.set(record.id, record);
  }
  for (const id of full ? [...before.conversations.keys()].filter((id) => !conversations.has(id)) : frame.gone || []) {
    moved = moved || before.conversations.has(id);
    conversations.delete(id);
  }

  return {
    held: {
      rev:          rev || before.rev,
      at:           String(frame.at || before.at || ''),
      podStartedAt: String(frame.podStartedAt || before.podStartedAt || ''),
      conversations,
      orphans:      Array.isArray(frame.orphans) ? frame.orphans.length : before.orphans,
    },
    moved,
  };
}

/**
 * The list after a doorbell read of one conversation (agents-api's `/conversations/one`), and
 * whether it moved.
 *
 * The record is taken when it is newer than the one held, by its own rev, and the list's rev is
 * left alone: the stream may yet bring a frame from before this read with other conversations'
 * changes in it, and a list rev moved past that frame's would have it ignored. Nothing is taken
 * before there is a list to take it into, and a conversation the read did not find is left for a
 * listing to say it went.
 *
 * @returns {{ held: object, moved: boolean }}
 */
export function agentsListingOne(held, answer) {
  const before = held || agentsListingEmpty();
  const record = answer?.conversation;

  if (!answer || answer.ok === false || !before.rev || !record || !isConversationId(String(record.id || ''))) {
    return { held: before, moved: false };
  }
  const had = before.conversations.get(record.id);

  if (had && !(Number(record.rev) > Number(had.rev))) {
    return { held: before, moved: false };
  }
  const conversations = new Map(before.conversations);

  conversations.set(record.id, record);

  return { held: { ...before, conversations }, moved: !had || had.state !== record.state || had.rev !== record.rev };
}

/**
 * Whether the listing's clock reads the whole list now: when nothing has read it for the floor.
 *
 * The stream does not count, being only what moved; a read made for another reason - a doorbell, a
 * reconnect - does, so the clock does not read again straight after one.
 */
export function agentsListingDue(readAt, now, floorMs = AGENTS_LISTING_FLOOR_MS) {
  return !readAt || now - readAt >= floorMs;
}

/**
 * How long to wait before opening the stream again, after one that lasted `lastedMs`.
 *
 * A stream that stayed up past the floor was a working one that ended - a service replaced, this
 * process's connection dropped - so the next is opened soon. One that ended sooner is failing, and
 * each wait doubles, so a service that is down costs a connection every few minutes, not a loop.
 */
export function agentsListingRetry(previousMs, lastedMs) {
  if (lastedMs >= AGENTS_LISTING_FLOOR_MS || !previousMs) {
    return AGENTS_LISTING_RETRY_MS;
  }

  return Math.min(previousMs * 2, AGENTS_LISTING_RETRY_MAX_MS);
}

/**
 * A conversation's key in the `dev-conversations` document (multi-user phase 3, P3.4): its id in the adopted pod,
 * whose rows were keyed so before there were other pods, and `<id>@<owner>` in a person's own, so the `agent-1` of
 * two pods are two rows.
 */
export function agentsListingKey(id, owner = '', adopted = false) {
  return adopted || !owner ? String(id || '') : `${ id }@${ owner }`;
}

/**
 * Every pod's held list as one, for the fold: each record with the document's `key` (agentsListingKey) and, in a
 * person's own pod, `owner` set to its person. The adopted pod keeps the owner each row was stamped with: phase 2 ran
 * everybody's conversations there. A stopped pod is not asked, so its records are what was last heard, each resting:
 * a conversation in it lists as one closed for being idle, not as ended and not as still working.
 *
 * @param {{ owner: string, held: object, running?: boolean, adopted?: boolean }[]} pods
 */
export function agentsListingMerge(pods) {
  return (pods || []).flatMap(({
    owner = '', held, running = true, adopted = false,
  }) => [...(held?.conversations?.values() || [])].map((record) => ({
    ...record,
    key: agentsListingKey(record.id, owner, adopted),
    ...(adopted || !owner ? {} : { owner }),
    // As agents-api lists a pane closed for being idle (activityBucket): `idle`, resumed by the next start or message.
    ...(running ? {} : {
      alive: false, resting: true, state: record.state === 'none' ? 'none' : 'idle', subagents: 0, background: false,
    }),
  })));
}

/**
 * What runs in one pod now (rev 1, P3.4): every conversation it holds with a believable state, its title, its
 * workspace and when its hook last fired, for GET /me/agent's `busy` (person-pod.mjs, personPodBusy, which keeps
 * `working` and `input`, an agent asking its person something).
 */
export function agentsListingTurns(held) {
  return [...(held?.conversations?.values() || [])].filter((record) => isConversationId(String(record?.id || '')) && agentsListingState(record)).map((record) => ({
    id: record.id, state: agentsListingState(record), title: String(record.title || '').slice(0, 200), workspace: conversationProject(record.id), at: String(record.at || ''),
  }));
}

/** Every workspace conversation one pod's list holds, whatever state it is in: `[{ id, workspace, title, cli }]`. */
export function agentsListingInWorkspaces(held) {
  return [...held.conversations].filter(([id]) => isConversationId(id)).map(([id, { title, cli }]) => ({
    id, workspace: conversationProject(id), title: String(title || '').slice(0, 200), cli: String(cli || ''),
  })).filter(({ workspace }) => workspace);
}
