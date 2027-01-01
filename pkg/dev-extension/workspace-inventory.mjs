// The Workspaces page's rows: every workspace the person has, with what each needs, whether it holds memory on the
// node, when it last moved and what it has cost (the person, 2026-12-05: "Workspaces could also be cleaned up since
// it's a separate page. Different information is relevant since it's not in nav anymore.").
//
// What a workspace's stage is, and how loudly it asks for the person, stays where it is decided: dev-api's status
// (workspace-status.ts) and stage-derive.mjs's `attentionRank`. This module only says how the page lays those out,
// plus the two things the nav never needed: whether the workspace is running, resting or stopped, and when it last
// moved. The search and which rows are workspaces at all are the nav's own rules, kept here so the nav and the page
// share one copy (DevSidebar imports them).
//
// Pure, so `node --test` loads it: tests/workspace-inventory.test.mjs.
import { identityOf, identityQuoted } from './workspace-identity.mjs';
import { attentionRank, ATTENTION_RANK, workspaceAgents } from './stage-derive.mjs';
import { machineFolderShown, machineStatus, machineWorkspaceState } from './machine-words.mjs';
import { conversationTheirs } from './conversation-person.mjs';
import { ROOM_PAUSE, ROOM_UNPAUSE } from './room-words.mjs';
import { workspacePausedWords } from './workspace-paused.mjs';

/** What a row says after its stage, the status line's own copy of the stage taken off the front so it is said once. */
export function wordsAfterStage(words, stage) {
  return stage && words.startsWith(stage) ? words.slice(stage.length).replace(/^ · /, '') : words;
}

/**
 * Whether a registrar row is a workspace rather than a preview or anything else Apps Plus installs: an App this
 * product calls a workspace app, one of the names it used to go by, or one whose App is hidden in Settings or gone
 * altogether (still a workspace, and still yours). `apps` maps an App's id to the App.
 */
export function isWorkspaceRow(workspace, apps, legacyApps = []) {
  const app = apps.get(workspace?.app);

  return legacyApps.includes(workspace?.app) || !app || !!app.workspace;
}

/**
 * Whether a workspace is one of the ones being looked for.
 *
 * What a person has to go on is what the row shows - the issue or PR title - and the number they came from GitHub
 * with. So: a plain substring against the title and the pod's name, which covers both and covers a number typed
 * inside a name like `lte-issue-19380`; and, for a bare number, the issue or PR that number names, which is not
 * always in the name - a workspace called `issue-19380` has a PR and you may well be looking for it by PR.
 *
 * Deliberately not fuzzy: a match that accepts letters in any order is a match you cannot predict.
 */
export function workspaceHits(workspace, status, query) {
  const q = String(query || '').trim().toLowerCase();

  if (!q) {
    return true;
  }
  const words = [workspace.name, workspace.title || '', status?.title || ''].join(' ').toLowerCase();

  if (words.includes(q)) {
    return true;
  }

  // `#1202` and `1202` are the same question.
  const digits = q.replace(/^#/, '');

  if (!/^\d+$/.test(digits)) {
    return false;
  }

  // What the workspace is for, as its row says (step 17), not what its name spells.
  const is = identityOf(workspace);

  return [
    is.issue,
    is.pr,
    status?.pr,
    status?.issue,
  ].filter(Boolean).map(String).some((n) => n.includes(digits));
}

/**
 * The page's groups, in the order they are drawn: what needs the person, then agents at work, then what waits for room
 * on this Rancher (the page puts a row with a `line` there), then others' turns.
 */
export const INVENTORY_GROUPS = [
  { id: 'needs', label: 'Needs you' },
  { id: 'working', label: 'Agent working' },
  { id: 'in-line', label: 'In line' },
  { id: 'theirs', label: 'Waiting on others' },
  { id: 'rest', label: 'Nothing waiting' },
];

/** The pinned group, shown at index 0 above attention/owner groups whenever >= 1 shown row is pinned. */
export const PINNED_GROUP = { id: 'pinned', label: 'Pinned' };

/**
 * Partition `rows` into pinned (sorted by `inventoryOrder`) and unpinned rows, matching by `row.key`
 * (or `row.name`). Deleted/missing keys in `pinnedKeys` are ignored cleanly.
 */
export function partitionPinned(rows, pinnedKeys) {
  const set = pinnedKeys instanceof Set ? pinnedKeys : new Set(Array.isArray(pinnedKeys) ? pinnedKeys : []);

  if (!set.size) {
    return { pinned: [], rest: rows };
  }
  const pinned = [];
  const rest = [];

  for (const row of rows) {
    if (set.has(row.key || row.name)) {
      pinned.push(row);
    } else {
      rest.push(row);
    }
  }

  return { pinned: pinned.sort(inventoryOrder), rest };
}

/**
 * Which group a workspace is drawn in. The nav's rank decides what needs the person (an agent asking, or a stage
 * that is theirs to move on) and what is someone else's turn; an agent at work comes between the two, because work
 * in flight is the next thing to look at once nothing is waiting on you. Done, and a workspace with no stages and
 * nothing running, is the rest.
 */
export function inventoryGroup(status, agent = status?.agent) {
  const rank = attentionRank(status ? { ...status, agent } : (agent ? { agent } : null));

  if (rank === ATTENTION_RANK.asking || rank === ATTENTION_RANK.mine) {
    return 'needs';
  }
  if (agent === 'working') {
    return 'working';
  }

  return rank === ATTENTION_RANK.theirs ? 'theirs' : 'rest';
}

/** A conversation whose agent is in memory now: its pane is alive and it has not been rested. */
function liveConversation(conversation) {
  return !!conversation && !!conversation.alive && !conversation.resting && conversation.state !== 'gone';
}

/**
 * Whether a workspace holds memory on the node, and which of its conversations do.
 *
 * - `in-line`: it waits for room on this Rancher, or for its turn to be set up (its `line`), and nothing of it runs.
 * - `stopped`: it is paused, its pod scaled down.
 * - `running`: an agent of it is alive in the agent pod, or the workspace is one from before leasing, whose pod runs
 *   its own dev server.
 * - `resting`: up, with every conversation rested: the transcript is kept, nothing is in memory, and the next message
 *   or open wakes it (seed/agent/rest-idle.mjs).
 * - `waiting`: a conversation of it that dev-api holds until the person's agent restarts to reach it (multi-user phase
 *   3, design review 3.3); `waiting` is that conversation's id, for Open to land on its tab.
 * - the pod's own word while it is not settled: `starting`, `creating`, `removing`, `error`.
 *
 * `live` has the person's own alone, which are what they can stop. `conversations` is everybody's in it
 * (conversationsOfAll); '' while it has not been heard, which is not a guess.
 */
export function runStateOf(workspace, conversations) {
  const state = workspace?.state || '';

  if (workspace?.line && state !== 'removing') {
    return { state: 'in-line', live: [] };
  }
  if (state === 'stopped' || state === 'removing' || state === 'error' || state === 'creating') {
    return { state, live: [] };
  }
  if (!Array.isArray(conversations)) {
    return { state: state === 'starting' ? 'starting' : '', live: [] };
  }
  const live = conversations.filter((c) => c?.workspace === workspace.name && liveConversation(c));
  const ids = live.filter((c) => !conversationTheirs(c)).map((c) => c.id);

  if (state === 'starting') {
    return { state, live: ids };
  }
  const waits = conversations.find((c) => c?.workspace === workspace.name && c.state === 'waiting');

  if (waits && !live.length) {
    return { state: 'waiting', live: ids, waiting: String(waits.id || '') };
  }
  if (live.length || !identityOf(workspace).leased) {
    return { state: 'running', live: ids };
  }

  return { state: 'resting', live: ids };
}

/** What each run state is called, and what it means for the node, for the row and its tooltip. */
export const RUN_STATES = {
  running:   { label: 'Running', tone: 'default', what: 'Its agent is running, holding memory on the node' },
  resting:   { label: 'Resting', tone: 'muted', what: 'Its agent is resting: the conversation is kept, and opening it or sending a message wakes it' },
  waiting:   { label: 'Waits for your agent', tone: 'waiting', what: 'Its conversation starts once your agent restarts, which happens by itself when nothing else is running. Open it to restart now.' },
  'in-line': { label: 'In line', tone: 'waiting', what: 'It starts by itself when there is room' },
  stopped:   { label: 'Paused', tone: 'muted', what: 'It is paused; opening it starts it again' },
  starting:  { label: 'Starting', tone: 'muted', what: 'Its pod is starting' },
  creating:  { label: 'Creating', tone: 'muted', what: 'It is being made' },
  removing:  { label: 'Deleting', tone: 'error', what: 'It is being deleted' },
  error:     { label: 'Error', tone: 'error', what: 'Its pod is failing; open it to see why' },
};

/**
 * What a run state means, for the tooltip. "Running" for a workspace from before leasing says what is running when no
 * agent is; `starts: false` is somebody whose opening it starts nothing, a viewer's or an administrator's look at another's.
 */
export function runStateWhat(run, workspace, { starts = true } = {}) {
  if (run.state === 'stopped' && workspace?.pausedBy) {
    return workspacePausedWords(workspace.pausedBy);
  }
  if (run.state === 'stopped' && !starts) {
    return 'It is paused';
  }
  if (run.state === 'running' && !run.live.length && !identityOf(workspace).leased) {
    return 'Its own dev server is running, holding memory on the node';
  }

  return RUN_STATES[run.state]?.what || '';
}

/**
 * When a workspace last moved, in ms: the latest of its agent's last change, the last thing somebody else did on its
 * pull request, the last thing you said there, and when it was made. 0 when nothing says.
 */
export function lastMovedAt(workspace, status, conversations) {
  const times = [Date.parse(workspace?.createdAt || '') || 0, Number(status?.othersAt) || 0, Number(status?.spokeAt) || 0];

  for (const c of Array.isArray(conversations) ? conversations : []) {
    if (c?.workspace === workspace?.name) {
      times.push(Date.parse(c.changedAt || c.at || '') || 0);
    }
  }

  return Math.max(0, ...times);
}

/**
 * The issue, pull request or ticket a workspace is about, as links: `owner/name#123` for a GitHub one, the key for a
 * Jira one, read off the status's own links (which name the right repository). What it is about comes first - the
 * PR a review judges, the issue a fix fixes - and a fix's PR follows it as `PR #456`.
 */
export function workRefs(links) {
  const refs = [];

  for (const link of Array.isArray(links) ? links : []) {
    const gh = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)/.exec(String(link?.url || ''));

    if (gh) {
      refs.push({ kind: gh[2] === 'pull' ? 'pr' : 'issue', label: `${ gh[1] }#${ gh[3] }`, url: link.url });
    } else if (link?.url && link?.label) {
      refs.push({ kind: 'ticket', label: String(link.label), url: link.url });
    }
  }
  const lead = refs.find((r) => r.kind === 'issue') || refs.find((r) => r.kind === 'ticket') || refs.find((r) => r.kind === 'pr');

  if (!lead) {
    return [];
  }
  const pr = lead.kind !== 'pr' ? refs.find((r) => r.kind === 'pr') : null;

  return pr ? [lead, { ...pr, label: `PR #${ pr.label.split('#')[1] }` }] : [lead];
}

/**
 * Inside a group: an agent asking before a stage that is yours, then what has something you have not seen, then what
 * moved most recently, then by name, so rows do not shuffle between two reads.
 */
export function inventoryOrder(a, b) {
  return a.rank - b.rank || Number(b.fresh) - Number(a.fresh) || b.movedAt - a.movedAt || a.name.localeCompare(b.name);
}

/**
 * The caret's rows for a workspace in this run state: the actions the old Workspaces table, the workspace page and a
 * conversation's tab already have, under the names they have there. Stopping the agent rests its conversations;
 * pausing the workspace stops its tools and its pod too.
 */
export function inventoryActions(run) {
  if (run.state === 'removing' || run.state === 'in-line') {
    return [];
  }
  const rows = [];

  if (run.live.length) {
    rows.push({ id: 'rest', label: 'Stop the agent', description: 'The conversation is kept and wakes when you open it' });
  }
  rows.push(run.state === 'stopped' ? ROOM_UNPAUSE : ROOM_PAUSE);
  rows.push({ id: 'delete-divider', divider: true });
  rows.push({ id: 'delete', label: 'Delete the workspace', danger: true, description: "The PR and the conversations' transcripts stay" });

  return rows;
}

/** The question a delete asks first; `title` is what the workspace is called in front of a person. */
export function deleteQuestion(title) {
  return {
    title:        `Delete the workspace ${ identityQuoted(title) }?`,
    message:      "The PR and the conversations' transcripts stay.",
    confirmLabel: 'Delete',
    danger:       true,
  };
}

/** The page's one line about the node: "3 running · 27 resting · 1 stopped", the states nobody is in left out. */
export function runSummary(states) {
  const counts = new Map();

  for (const state of states) {
    if (RUN_STATES[state]) {
      counts.set(state, (counts.get(state) || 0) + 1);
    }
  }

  return Object.keys(RUN_STATES).filter((state) => counts.get(state)).map((state) => `${ counts.get(state) } ${ RUN_STATES[state].label.toLowerCase() }`).join(' · ');
}

/**
 * The person's machine workspaces as the page's rows (designs/machines/screens-s1.md, section 7), from GET
 * /me/machines: each machine's workspaces, each naming its machine and its folder (`home · ~/home-server`). Mine only
 * (R1): another person's machine is none of the page's. A machine has no stages, so the Stage column is empty; its
 * State is the machine's, in its token, and its disc is the problem's while there is one. Its chats (dev-api's
 * `/conversations`, `conversations`: the rows of `kind` machine, by `machineWorkspace`) group it as a pod workspace's
 * agents do, so one asking puts it in Needs you (spec C11), and say when it last moved. `removing` holds the names whose
 * remove was asked for, drawn as going until the list drops them.
 */
export function machineWorkspaceRows(machines, { removing = {}, conversations = [] } = {}) {
  const chats = (Array.isArray(conversations) ? conversations : []).filter((c) => c?.kind === 'machine' && c.machineWorkspace);
  // The busiest chat of each, by the rule a pod workspace's agent is read by (workspaceAgents).
  const agents = workspaceAgents(chats.map((c) => ({ ...c, workspace: c.machineWorkspace })));

  return (machines || []).flatMap((machine) => (machine?.workspaces || []).map((workspace) => {
    const going = !!removing[workspace.name];
    const state = machineWorkspaceState(machine, { removing: going });
    const problem = machineStatus(machine).level === 'problem';
    const own = chats.filter((c) => c.machineWorkspace === workspace.name);
    const agent = going ? 'none' : agents[workspace.name] || 'none';
    const movedAt = Math.max(Date.parse(workspace.made || '') || 0, ...own.map((c) => Date.parse(c.changedAt || c.at || '') || 0));

    return {
      key:       `machine:${ workspace.name }`,
      kind:      'machine',
      name:      workspace.name,
      title:     workspace.name,
      machine,
      workspace: { name: workspace.name, title: '', folder: workspace.folder, machine: machine.id },
      status:    null,
      where:     `${ machine.name } · ${ machineFolderShown(workspace.folder, machine) }`,
      // The phone says the machine's state only when it is not connected; the desktop's State column always does.
      phoneState: machine.state === 'connected' ? null : state,
      stage:     '',
      next:      '',
      isMine:    true,
      tone:      going || problem ? 'error' : { input: 'asking', working: 'working' }[agent] || 'muted',
      dotTitle:  state.title,
      // The page words it (agentLabel), as a pod workspace's: only an agent at work or waiting on you.
      agent,
      // The chat that asks, which Open lands on (spec C11).
      asking:    going ? '' : own.find((c) => c.state === 'input')?.id || '',
      signal:    null,
      fresh:     false,
      refs:      [],
      cluster:   '',
      role:      '',
      group:     inventoryGroup(null, agent),
      rank:      attentionRank({ agent }),
      run:       { state: going ? 'removing' : 'machine', live: going ? [] : own.filter(liveConversation).map((c) => c.id) },
      runLabel:  state.word,
      runTone:   state.tone,
      runWhat:   state.title,
      movedAt,
      cost:      '',
      actions:   going ? [] : [{ id: 'remove-machine-workspace', label: 'Remove the workspace…', danger: true }],
    };
  }));
}
