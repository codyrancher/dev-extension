// What each workspace needs from the person, and what its agent is doing: the sidebar's
// second line, and the card under the pointer.
//
// Two sources, kept apart because they change differently. The agents' states are dev-api's
// `/conversations` document, pushed on the page's socket as it changes (see The agents, below).
// The work's state is dev-api's too, for a review, a fix and a Jira bug alike (`/workspaces/status`,
// read through ui-aggregator-api's `workspacestatuses` since step C3 and pushed on dev-api's socket):
// since step 9 this tab works no stage out and writes no stage store, it asks dev-api to hold a stage
// by hand (A stage held by hand, below) and shows what dev-api says.
import { reactive } from 'vue';
import { DEFAULT_REPO, devApi } from './reviews';
import { JIRA_BASE } from './jira';
import {
  onConversations, heardConversations, conversationsCurrent, conversationsHeard,
} from './conversations';
import { setWorkspaceRunning, installationRepos, readWorkspaceStatusDoc } from './api';
import { isLte, LTE_PREFIX, DEFAULT_APP } from './config/constants';
import { listApps } from './apps';
import { versionedStore } from './versioned-store.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

import { noteRepo, notedRepo, resolveRepo } from './workspace-repos.mjs';
import { readPrefs, savePrefs } from './prefs';
import { watch as watchPath } from './events';
import {
  activityTimes as activityTimesOf, isBot as isBotOf, STAGE_LABELS as SHARED_STAGE_LABELS, workspaceNumbers, attentionRank as attentionRankOf,
  workspaceAgents,
} from './stage-derive.mjs';

export type AgentState = 'working' | 'input' | 'idle' | 'finished' | 'none';
/**
 * `asking` is an agent stopped on a question; `attention` is everything else that wants a
 * person. Two tones rather than one because they are two different asks: a question blocks
 * the work until it is answered, and "nothing is running" has been true since yesterday.
 */
export type Tone = 'green' | 'asking' | 'attention' | 'waiting' | 'working' | 'muted';
/** Where the work is, on the rail: a fix's stages, or a review's. */
export type FixStage = 'assess' | 'code' | 'draft' | 'review' | 'feedback' | 'merged';
export type ReviewStage = 'agent' | 'findings' | 'submitted' | 'response' | 'approved';
/**
 * Where the process has a bug: the positions `jiraStageOf` answers, which are its stages.
 *
 * They were collapsed to one, on the grounds that a bug's position is Jira's fact rather than
 * a stage of work here - and that is true of a review's `submitted` as well, which is GitHub's.
 * What matters is that there is one part to play (see `roleForStep`) and the work moves through
 * these as it is carried out, which is what a stepper is for and what the nav now groups by.
 *
 * Waiting for Reporter is the one that is not a step forward: it is where either of the first
 * two goes when the report is not enough, and a bug comes back from it to either. It sits in
 * the line because that is where it sits in the document, and because leaving it out would
 * mean a parked bug had no position at all.
 *
 * The moves are not a property of the position. Every one the document allows from here is on
 * the Actions row at every stage - see TRIAGE_MOVES and the rail's `bugMoves`.
 */
export type BugStage = 'bug-new' | 'bug-triage' | 'bug-waiting' | 'bug-prioritized' | 'bug-done';
export type Stage = FixStage | ReviewStage | BugStage;

/**
 * What each stage is called. One list, so the rail's stepper, the page's headline and the
 * sidebar's second line all name the stage the same way: a workspace that reads "In review"
 * on its rail reads "In review" in the list beside it.
 */
export const STAGE_LABELS: Record<Stage, string> = SHARED_STAGE_LABELS;

/** What to call the stage a workspace is at: the rail's own word for it. */
export function stageName(status: Pick<WorkspaceStatus, 'stageLabel' | 'stage'>): string {
  // A status read by an older version of this and kept in session storage has the stage but
  // not its name, so the name is worked out again rather than left off for a read's worth.
  return status.stageLabel || (status.stage ? STAGE_LABELS[status.stage] : '');
}

/**
 * The longer form: the stage, then what that stage is waiting on where there is more to say
 * than the stage's own name. The list has room for the stage alone; the card under the
 * pointer has room for this.
 */
export function statusLine(status: Pick<WorkspaceStatus, 'label' | 'stageLabel' | 'stage'>): string {
  const stage = stageName(status);
  const note = status.label || '';

  if (!stage || !note) {
    return stage || note;
  }

  return note.toLowerCase() === stage.toLowerCase() ? stage : `${ stage } · ${ note }`;
}

export interface WorkspaceStatus {
  /** What the agent in the workspace's conversations is doing, the busiest of them. */
  agent: AgentState;
  /** What the work needs, in a few words, and how loudly to say it. */
  label: string;
  tone: Tone;
  /** The PR's or issue's title, for the card. */
  title: string;
  links: { label: string; url: string }[];
  /** Which kind of work this is, its stage, and the PR it is about (0 until there is one). */
  kind: 'fix' | 'review' | 'jira' | 'other';
  stage: Stage | '';
  /** The stage's name, as the rail's stepper writes it. */
  stageLabel: string;
  /**
   * Whether a review of yours has already gone to GitHub. A pass after that is a second (or
   * fifth) round, and the page says so rather than pretending this is the first look.
   */
  reviewed: boolean;
  /**
   * Which time round this is. 1 is the first look; 2 is a pass over what the agent found after
   * the developer answered your first review, and so on. The rail says so on the step, because
   * the same step twice with nothing to tell them apart reads as no progress at all.
   */
  round: number;
  pr: number;
  /** The Jira key this workspace is for, where it is for one: `SURE-12345`, else ''. */
  bug: string;
  /** When GitHub was last read for it; 0 when it never has been. */
  readAt: number;
  /**
   * The pull request's last activity by somebody other than you (a comment, a reply, a review, a
   * commit), and when you last spoke on it (a review or a comment of yours). Both ms; 0 unknown.
   * See unread() - they are what "new" in the sidebar is, whatever stage the heuristics settle on.
   */
  othersAt?: number;
  spokeAt?: number;
  /** dev-api's version of it (versioned-store.mjs); absent on one this tab worked out itself. */
  rev?: number;
  gen?: string;
  /** Why dev-api's last read for it failed; '' when it did not. The stage is as of `readAt`. */
  error?: string;
  /** The person is holding this stage by hand (dev-api's record says so): see setManualStage. */
  manual?: boolean;
}

/**
 * When somebody else last did something on a pull request, and when you last spoke on it.
 *
 * Separate from the stage, and on purpose. The stage is a reading of the conversation - who is
 * waiting on whom - and it is right most of the time and wrong in ways that are hard to see: a
 * question in a thread with no commit, a second reviewer weighing in, an answer to your answer.
 * Each of those is "something happened that you have not seen", which needs no reading at all.
 * Bots do not count; an unsent draft of yours is not you speaking.
 */
export function activityTimes(d: Json): { othersAt: number; spokeAt: number } {
  return activityTimesOf(d);
}

/*
 * When each workspace was last opened, kept in the person's preferences (see prefs.ts `seen`).
 *
 * `since` is when that started being kept: activity before it is not "new", or the first page
 * load after this shipped would have marked every workspace with an old unanswered comment.
 */
const seen: Record<string, number> = {};
let seenSince = 0;
let seenRead: Promise<void> | null = null;
let seenSave: ReturnType<typeof setTimeout> | null = null;

/** Read the record once per page; a failed read leaves it empty, which marks nothing. */
export function loadSeen(): Promise<void> {
  if (!seenRead) {
    seenRead = readPrefs().then((prefs) => {
      Object.assign(seen, prefs.seen || {});
      seenSince = prefs.seenSince || 0;
      if (!seenSince) {
        seenSince = Date.now();
        savePrefs({ seenSince }).catch(() => {});
      }
    }).catch(() => {
      seenSince = Date.now();
    });
  }

  return seenRead;
}

/** The workspace is being looked at: everything on it up to now has been seen. */
export function markSeen(name: string): void {
  seen[name] = Date.now();
  if (seenSave) {
    clearTimeout(seenSave);
  }
  // Batched: a page that marks on every refresh writes the preference once, not every poll.
  seenSave = setTimeout(() => {
    seenSave = null;
    loadSeen().then(() => savePrefs({ seen: { ...seen } })).catch(() => {});
  }, 5000);
}

/**
 * Whether a workspace has something on it you have not seen: activity by somebody else after
 * you last spoke on the pull request, after you last opened the workspace, and after this
 * started being kept. Nothing until the record has been read.
 */
export function unread(name: string, status: Pick<WorkspaceStatus, 'othersAt' | 'spokeAt'> | null | undefined): boolean {
  const others = status?.othersAt || 0;

  return !!seenSince && others > Math.max(status?.spokeAt || 0, seen[name] || 0, seenSince);
}

const AGENT_LABEL: Record<AgentState, string> = {
  working:  'agent working',
  input:    'agent needs an answer',
  idle:     'agent idle',
  finished: 'agent finished',
  none:     '',
};

/**
 * The tone to colour a workspace with, wherever it is drawn.
 *
 * The stage's own tone says what the work is waiting on, which is the right thing to say while
 * nothing is happening. An agent actually working is the louder fact: a row reading "Developer
 * responded" in attention amber beside a spinner asks for a person who is not needed yet.
 *
 * Worked out where it is drawn rather than baked into the work, because the agent state has its
 * own poll - knownStatus refreshes `agent` on a status that was read minutes ago - so a tone
 * decided at read time would go stale the moment an agent started or stopped.
 */
export function displayTone(status: Pick<WorkspaceStatus, 'tone' | 'agent'>): Tone {
  return status.agent === 'working' ? 'working' : status.tone;
}

/**
 * The colour a workspace is drawn with in a list: whether it is waiting on YOU.
 *
 * The list used to say two things at once - the stage in its own tone, and a CI chip beside it -
 * and neither answered the only question a list of eight workspaces is read to answer: which of
 * these is stuck on me. So the colour answers that, and nothing else; the stage's words say
 * where the work is, and what its checks are doing is on the PR, where it can be acted on.
 *
 * Three readings, in this order:
 *
 *   - an agent asked something and stopped: yours to answer, whatever the stage says.
 *   - an agent is working: in flight, and a row that asks for a person who is not needed yet is
 *     how a list of amber dots stops meaning anything.
 *   - nothing is running: the stage's own tone, EXCEPT that a stage nothing is moving is not
 *     quiet. `muted` is what a stage with no agent and no GitHub fact behind it comes out as -
 *     "not started", "no PR yet", "nothing left to go through" - and every one of those is a
 *     workspace that has stopped and wants a person. Waiting on a reviewer or on the developer
 *     stays its own waiting colour, because that is somebody else's turn, and merged stays
 *     green.
 */
export function attentionTone(status: Pick<WorkspaceStatus, 'tone' | 'agent'>): Tone {
  if (status.agent === 'input') {
    return 'asking';
  }
  if (status.agent === 'working') {
    return 'working';
  }

  return status.tone === 'muted' ? 'attention' : status.tone;
}

/**
 * Why the dot is the colour it is, in a sentence - the tooltip on it.
 *
 * Beside attentionTone rather than wherever a dot is drawn, because a colour and the words for
 * it have to be decided together or they drift: the tooltip used to be the workspace pod's
 * lifecycle state ("Running"), which the colour stopped being about, and a row reading
 * "Developer responded" with no agent in it under a tooltip saying Running is two answers to
 * one question.
 */
export function attentionReason(status: Pick<WorkspaceStatus, 'tone' | 'agent'>): string {
  if (status.agent === 'input') {
    return 'An agent asked something and stopped until it hears back';
  }
  if (status.agent === 'working') {
    return 'An agent is working';
  }
  switch (attentionTone(status)) {
  case 'asking':
    return 'An agent asked something and stopped until it hears back';
  case 'attention':
    return 'Nothing is running - this is waiting on you';
  case 'waiting':
    return 'Waiting on somebody else';
  case 'green':
    return 'Nothing is waiting on you';
  default:
    return 'Nothing is running';
  }
}

/**
 * Where a workspace goes in its nav section, 1 (an agent is asking) to 5 (approved or done). Beside
 * attentionTone because the order and the dot answer one question - what wants me - and the rules
 * are stage-derive.mjs's, where they are tested.
 */
export function attentionRank(status: Pick<WorkspaceStatus, 'tone' | 'agent' | 'stage'> | null | undefined): number {
  return attentionRankOf(status);
}

export function agentLabel(state: AgentState): string {
  return AGENT_LABEL[state];
}

/**
 * What to call a workspace in front of a person: the piece of work, not the pod.
 *
 * One rule, in one place, because it is read in two: the sidebar row and the workspace page's
 * own heading. They disagreed - the row said "Migrate project from Webpack to Vite", the page
 * said "lte-issue-7468" - so the list and the thing the list opened looked like two different
 * workspaces.
 *
 * The title is the name of the work: it comes from the workspace where that carries one, else
 * from the GitHub status read for it (`resolved`), because a downstream workspace has no title
 * of its own. The `issue-`/`pr-` name is the last resort, and keeps that prefix there, since a
 * bare number with nothing beside it is a mystery. `lte-` is never shown: it says how a workspace
 * is run, which is nothing a person choosing between pieces of work needs, and six rows starting
 * with the same four characters only shorten what fits.
 *
 * Untrimmed. Where it has to fit a row, the caller trims it - see DevSidebar's `rowLabel`.
 */
export function workspaceTitle(workspace: { name: string; title?: string }, resolved = ''): string {
  return workspace.title || resolved || (isLte(workspace.name) ? workspace.name.slice(LTE_PREFIX.length) : workspace.name);
}

// The agent's state is shown by the status disc's colour (see displayTone), not by a glyph of its
// own: the disc beside every row and conversation tab already says it, so a second mark said the
// same thing twice. The words (agentLabel) remain for the card and tooltips.

const STORE_KEY = 'dev-extension.workspace-status';
/**
 * Every workspace's status and every agent's state: the one copy this tab holds, reactive, read
 * directly by whatever draws them - the sidebar's rows and the workspace's own page alike.
 *
 * It was a Map the page redrew from after its own reads, and the sidebar copied on its own clock,
 * a minute apart - so a stage the page had moved on to still said the old one in the nav. Now
 * there is nothing to copy: dev-api's pushes, a page's read after an action and the agents' poll
 * all write here, and everything reading it redraws when it does. `knownStatus` is the reader.
 */
export const workspaceStatusStore = reactive({
  byName: Object.fromEntries(hydrate()) as Record<string, WorkspaceStatus>,
  agents: {} as Record<string, AgentState>,
});

/** What was last read, kept across a reload so a page opens on it rather than on nothing. */
function hydrate(): [string, WorkspaceStatus][] {
  try {
    return Object.entries(JSON.parse(sessionStorage.getItem(STORE_KEY) || '{}'));
  } catch {
    return [];
  }
}

function persist(): void {
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(workspaceStatusStore.byName));
  } catch { /* a browser without storage opens on nothing, as before */ }
}

function empty(): WorkspaceStatus {
  return {
    agent: 'none', label: '', tone: 'muted', title: '', links: [], readAt: 0, kind: 'other', stage: '', stageLabel: '', reviewed: false, round: 1, pr: 0, bug: '',
  };
}

/**
 * What a workspace's name says it is for.
 *
 * `bug` is the SURE project alone and not "any Jira key", on purpose: a workspace name is
 * `<prefix>-<thing>-<number>` and `pr-19711` has exactly the shape of a Jira key. SURE is the
 * only project this product touches (see jira.ts), so matching its name and nothing else is
 * the difference between finding the bug workspaces and claiming every pull request is one.
 */
function numbers(name: string): { pr: number; issue: number; bug: string } {
  return workspaceNumbers(name);
}

/**
 * The role each workspace's Installation asks for (LABEL_ROLE), told by whoever read it: the
 * sidebar's list, the workspace's own page. `developer` makes a workspace a fix whatever it is
 * called; with no issue in its name, its PR is the one from its checkout's branch, which dev-api's
 * status names.
 */
const roles: Record<string, string> = {};

export function noteRole(name: string, role: string): void {
  roles[name] = role || '';
}

// Who tells it, and why an empty value is ignored: see workspace-repos.mjs.
export { noteRepo };

/** The repository a workspace is for, as far as this tab has been told, falling back to this product's own. */
export function repoOf(name: string): string {
  return notedRepo(name) || DEFAULT_REPO;
}

/**
 * The repository a workspace is for, asking its Installation when this tab has not been told.
 * Every read that goes to GitHub, or stores a stage, goes through this rather than repoOf.
 */
async function repoFor(name: string): Promise<string> {
  return (await resolveRepo(name, installationRepos)) || DEFAULT_REPO;
}

/**
 * The repository a workspace is for, from the workspace itself: its Installation's `repo` value,
 * else its App's, else the default App's.
 *
 * The Installation comes first because an App's `repo` is only the default a new workspace is
 * made with. `lte-pr-222`, a rancher/virtual-clusters-ui PR, was made from lte-workspace, whose
 * default is rancher/dashboard; reading the App alone pointed its PR, Review and Share tabs at
 * rancher/dashboard#222.
 */
export async function workspaceRepo(store: Parameters<typeof listApps>[0], workspace: { app?: string; repo?: string }): Promise<string> {
  if (workspace.repo) {
    return workspace.repo;
  }
  const apps = await listApps(store).catch(() => []);
  const own = apps.find((app) => app.id === workspace.app && app.repo);
  const fallback = apps.find((app) => app.id === DEFAULT_APP && app.repo) || apps.find((app) => !!app.repo);

  return (own || fallback)?.repo || DEFAULT_REPO;
}

/** Whether a workspace is its owner's own work: named for an issue, or labelled a developer's. */
function isFix(name: string): boolean {
  const { pr, issue } = numbers(name);

  return !pr && (issue > 0 || roles[name] === 'developer');
}

// ── The agents ──────────────────────────────────────────────────────────────────────────────

// What each workspace's agent is doing is dev-api's to say: the busiest of its conversations in the
// `/conversations` document, ranked by `workspaceAgents` (stage-derive.mjs) - the same function the
// status tick puts each status's `agent` together with, over the same document. This tab is pushed
// the document as it changes and ranks what it is handed; it works no state out of anything. It
// needs no crossing with the pod's own list either: since step A2 the document is folded from
// agents-api's list of conversation directories, so one that has ended is `gone`, which ranks as
// nothing, rather than a state left behind that went on naming its workspace.
//
// It used to. A fifteen-second poll read the agent pod's raw signals and ran the rules over them
// here, and the conversation strip and the sidebar each had a copy of their own - which is how
// the same conversation came to be `idle` in one and `working` in the other. When dev-api cannot
// say, this keeps what it last heard and the rail says since when (statusNote).

/** As of when dev-api's listing last ran, and why the agents this tab holds may be behind. */
export const agentsDoc = reactive({
  at:     '',
  /** dev-api's own word: its listing failed or has stopped. */
  error:  '',
  /** This tab's last ask of dev-api for the document went unanswered. */
  failed: false,
});

/** Whether a document has been taken at all: until one has, a status's own `agent` stands. */
let agentsTaken = false;
let agentsFollowed = false;

/** The document, as each workspace's busiest state, into the store the rows draw from. */
function takeAgents(answer: Json): void {
  workspaceStatusStore.agents = workspaceAgents(answer?.conversations || []) as Record<string, AgentState>;
  agentsTaken = true;
  Object.assign(agentsDoc, {
    at:     String(answer?.watchedAt || ''),
    error:  answer?.stale ? 'the conversation listing has stopped' : answer?.ok === false ? String(answer?.detail || 'the last conversation listing failed') : '',
    failed: false,
  });
}

/**
 * This tab's agents: followed on the page's socket from the first call, and read now when what is
 * held is not known to be current (conversations.ts, heardConversations) - which is also how a tab
 * that found dev-api not answering asks again.
 */
async function heardAgents(): Promise<void> {
  if (!agentsFollowed) {
    agentsFollowed = true;
    onConversations(takeAgents);
  }
  await heardConversations();
  agentsDoc.failed = conversationsHeard.failed;
}

/** Whether the agents held can be acted on: current here, and dev-api's listing neither failing nor stopped. */
function agentsCurrent(): boolean {
  return agentsTaken && conversationsCurrent() && !agentsDoc.error;
}

// ── The statuses dev-api derives ──────────────────────────────────────────────────────────
//
// Every review, fix and bug workspace's stage, what it needs, its title and links, as dev-api works
// them out (see stage-derive.mjs): from GitHub only when its events poll says a pull request moved, and
// from a bug's Jira ticket once every five minutes, so a tab - however many are open - asks neither for
// them. Watched, so a stage that moves is here within a few seconds of dev-api seeing it. A dev-api
// that does not answer leaves what is held standing, and the rail says since when (statusNote); this
// tab never works a stage out in its place. It did, for a dev-api from before the route and for every
// bug, until step 9: that was a second derivation with its own inputs and its own writes of the stage
// store, and the reason two tabs could show two bug stages.

/** Whether dev-api's document has been taken, and is followed. */
let server = false;
let serverAsked: Promise<void> | null = null;
/** The document's `stages`: the stored stage of each workspace that has gone, for storedStages. */
let goneStages: Record<string, { stage: Stage; round: number }> = {};

/** The status document as last taken: when its statuses changed and were derived, by whom, and why they are behind. */
export const statusDoc = reactive({
  at:        '',
  checkedAt: '',
  holder:    '',
  error:     '',
  /** This tab's last ask of dev-api went unanswered. */
  failed:    false,
});

/**
 * What of dev-api's status this tab shows. Its `agent` too, which stands until this tab has the
 * `/conversations` document the status tick ranked it from, and is drawn from that after (agentOf):
 * a push of the document reaches the page before the tick that follows it. And `manual` since step 9,
 * from the record dev-api reconciled the stage against: the page kept its own copy of the store for
 * it, a minute old, so the rail could say "Stage set by hand." beside a stage nobody set.
 */
function fromServer(s: Json): Partial<WorkspaceStatus> {
  return {
    agent:      (s.agent || 'none') as AgentState,
    label:      s.label || '',
    tone:       s.tone || 'muted',
    title:      s.title || '',
    links:      Array.isArray(s.links) ? s.links : [],
    kind:       s.kind || 'other',
    stage:      s.stage || '',
    stageLabel: s.stageLabel || '',
    reviewed:   !!s.reviewed,
    round:      s.round || 1,
    pr:         s.pr || 0,
    othersAt:   s.othersAt || 0,
    spokeAt:    s.spokeAt || 0,
    readAt:     Number(s.readAt) || 0,
    rev:        Number(s.rev) || 0,
    gen:        String(s.gen ?? ''),
    error:      String(s.error || ''),
    manual:     !!s.manual,
    bug:        String(s.bug || ''),
  };
}

/**
 * dev-api's statuses go into the store the rows draw from in rev order within each workspace's gen
 * (versioned-store.mjs): a push, a fallback poll and a refresh's answer can land in any order and
 * the newest stands. Laid over what is held, so this tab's own fields stay; another gen - the
 * workspace deleted and made again - starts from empty.
 */
const serverTaken = versionedStore((s: Json) => s.name, {
  values: workspaceStatusStore.byName,
  merge:  (held: WorkspaceStatus | undefined, s: Json) => ({ ...(held || empty()), ...fromServer(s) }),
});

function takeServer(answer: Json): void {
  if (!answer?.statuses) {
    return;
  }
  Object.assign(statusDoc, {
    at: String(answer.at || ''), checkedAt: String(answer.checkedAt || ''), holder: String(answer.holder || ''), error: String(answer.error || ''), failed: false,
  });
  // Absent from a dev-api replica that is not deriving, which holds no copy of the store: what was
  // last heard stands rather than every gone workspace's stage disappearing for a read.
  if (answer.stages && typeof answer.stages === 'object') {
    goneStages = answer.stages;
  }
  // The whole document, so a workspace it no longer has loses its status here too. `other` is what
  // the name alone says (provisionalStatus).
  const list = Object.entries(answer.statuses as Record<string, Json>)
    .filter(([, s]) => s && s.kind !== 'other')
    .map(([name, s]) => ({ ...s, name }));

  if (serverTaken.takeAll(list, { full: true })) {
    persist();
  }
}

/**
 * Read dev-api's statuses, and from then on hear them as they change. Read through ui-aggregator-api
 * since step C3 (readWorkspaceStatusDoc, with dev-api's route as its fallback), and heard on dev-api's
 * socket as before; a read that fails either way leaves what is held, says so and is asked again.
 */
function serverStatuses(): Promise<void> {
  if (!serverAsked) {
    serverAsked = (async() => {
      const answer = await readWorkspaceStatusDoc().catch(() => null);

      if (!answer?.statuses) {
        statusDoc.failed = true;
        serverAsked = null;

        return;
      }
      server = true;
      takeServer(answer);
      watchPath('/workspaces/status', takeServer, { every: 15000 });
    })();
  }

  return serverAsked;
}

/** Whether dev-api works this workspace's status out: a review's, a fix's or a Jira bug's. */
function serverDerives(name: string): boolean {
  const { pr, bug } = numbers(name);

  return pr > 0 || !!bug || isFix(name);
}

/**
 * One workspace's pull request read again by dev-api now: after an action, a page wants the result.
 * The answer is taken like a push; none leaves what is held, and says so.
 */
async function serverRefresh(name: string): Promise<void> {
  const answer = await devApi(`/workspaces/${ name }/status/refresh`, { method: 'POST', body: '{}' }).catch(() => null);

  statusDoc.failed = !answer;
  if (answer?.status && answer.status.kind !== 'other' && serverTaken.take({ ...answer.status, name })) {
    persist();
  }
}

/**
 * What the rail says under the stage when it cannot vouch for it: why, and as of when - dev-api's
 * reason for the whole document, else this workspace's own failed read. Empty when it is current.
 */
export function statusNote(status: Pick<WorkspaceStatus, 'kind' | 'error' | 'readAt'> | null | undefined): { error: string; asOf: string } {
  const derived = status?.kind === 'review' || status?.kind === 'fix' || status?.kind === 'jira';

  if (derived && (statusDoc.failed || statusDoc.error)) {
    return { error: statusDoc.error || 'dev-api is not answering', asOf: statusDoc.checkedAt || statusDoc.at };
  }
  if (status?.error) {
    return { error: status.error, asOf: status.readAt ? new Date(status.readAt).toISOString() : '' };
  }
  // The agent's state, whatever the stage: the dot is dev-api's now, and keeps its last colour when
  // dev-api cannot say, so this is where a person is told that colour may be old.
  if (agentsDoc.failed || agentsDoc.error) {
    return { error: `agent state: ${ agentsDoc.error || 'dev-api is not answering' }`, asOf: agentsDoc.at };
  }

  return { error: '', asOf: '' };
}

// ── A stage held by hand ───────────────────────────────────────────────────────────────────
//
// dev-api derives every stage and since step 9 is the stage store's one writer. The page asks it to
// hold a stage, or to let one go, with `PUT /workspaces/<name>/stage`: dev-api keeps the choice beside
// the derivation it was made against (`basis`), so its tick holds the stage until something the person
// had not seen happens, runs that tick and answers the status, which is taken here like a push. Whether
// a stage is held is the status's `manual`, which every view reads the same.
//
// Until step 9 the page wrote the store itself, through a minute-old copy of it laid under its own
// pending changes: a record dev-api had deleted came back from it, a write that lost a race stayed in
// one tab, and the hold was undone by the next tick (CO-1, CO-4).

/** The one write of a workspace's stage: `stage` to hold it, null to let it go. Answers the status dev-api derived after. */
async function writeStage(name: string, stage: Stage | null): Promise<WorkspaceStatus | null> {
  const answer = await devApi(`/workspaces/${ name }/stage`, { method: 'PUT', body: JSON.stringify({ stage }) });

  if (answer?.status && answer.status.kind !== 'other' && serverTaken.take({ ...answer.status, name })) {
    persist();
  }

  return knownStatus(name);
}

/** The person holds the stage: it stands until a hard fact other than the one they chose against overtakes it. */
export function setManualStage(name: string, stage: Stage): Promise<WorkspaceStatus | null> {
  return writeStage(name, stage);
}

/** Hand the stage back to the rules: what they say now stands at once. */
export function clearManualStage(name: string): Promise<WorkspaceStatus | null> {
  return writeStage(name, null);
}

/** Whether the person is holding a workspace's stage by hand, as dev-api's status says. */
export function isManual(name: string): boolean {
  return !!workspaceStatusStore.byName[name]?.manual;
}

/**
 * Every stage dev-api has stored, as `{ stage, round }` by workspace: the statuses' for the workspaces
 * there are, and the status document's `stages` for those that have gone, by which My Work's tracker
 * still places an issue whose workspace was deleted. Read from the document this tab follows anyway
 * (step 9), where it used to read the stage store through Steve.
 */
export async function storedStages(): Promise<Record<string, { stage: Stage; round: number }>> {
  await serverStatuses();
  const out = { ...goneStages };

  for (const [name, status] of Object.entries(workspaceStatusStore.byName)) {
    if (status?.stage) {
      out[name] = { stage: status.stage, round: status.round || 1 };
    }
  }

  return out;
}

// ── The work ────────────────────────────────────────────────────────────────────────────────

/** What the name alone says - the kind, the links - so a page can draw its rail before any read answers. */
export function provisionalStatus(name: string): WorkspaceStatus {
  const { pr, issue, bug } = numbers(name);
  const links: WorkspaceStatus['links'] = [];
  // Whatever has been noted for it, which before the first listing is this product's own. These
  // links are replaced by the real read a moment later; the point is that they are not wrong in
  // the meantime for a workspace that is somebody else's repository. Asked for now, so the next
  // draw has it even if this one did not.
  const repo = repoOf(name);

  void repoFor(name);

  if (issue) {
    links.push({ label: `Issue #${ issue }`, url: `https://github.com/${ repo }/issues/${ issue }` });
  }
  if (pr) {
    links.push({ label: `PR #${ pr }`, url: `https://github.com/${ repo }/pull/${ pr }` });
  }
  if (bug) {
    links.push({ label: bug, url: `${ JIRA_BASE }/browse/${ bug }` });
  }

  return {
    ...empty(), kind: pr ? 'review' : bug ? 'jira' : isFix(name) ? 'fix' : 'other', links, pr, bug,
  };
}

/**
 * The agent state last heard for a workspace: from dev-api's `/conversations` document once this tab
 * has one, and the status's own `agent` until then. For a ranking that outlives the read it was built on.
 */
export function agentOf(name: string): AgentState {
  return agentsTaken ? workspaceStatusStore.agents[name] || 'none' : workspaceStatusStore.byName[name]?.agent || 'none';
}

/** What was last read for a workspace, if anything - the page draws this first and reads behind it. */
export function knownStatus(name: string): WorkspaceStatus | null {
  const known = workspaceStatusStore.byName[name];

  return known ? { ...known, agent: agentOf(name) } : null;
}

/**
 * One workspace's status, read now rather than on the sidebar's schedule: the page that shows the
 * stage wants it fresh on open, and after an action that changes it. dev-api reads the pull request
 * (or the bug's ticket) again and answers, and the answer goes into the store as a push would; with
 * `github` false, what dev-api last pushed stands - the page's regular tick. The agents arrive by push
 * and are read here only when what is held is not current. Without an answer, what is held stands.
 */
export async function readStatusNow(name: string, github = true): Promise<WorkspaceStatus> {
  await serverStatuses();
  await Promise.all([github && serverDerives(name) ? serverRefresh(name) : Promise.resolve(), heardAgents()]);

  return knownStatus(name) || { ...provisionalStatus(name), agent: agentOf(name) };
}

/** GitHub's own bots, which are not reviewers. */
export const isBot = (login: string): boolean => isBotOf(login);

/**
 * The statuses of these workspaces, as last known: the work's as dev-api last pushed it, and the
 * agents' states as dev-api last pushed them (read once when this tab holds none, or none it can
 * vouch for). Returns at once with what there is.
 */
export async function workspaceStatuses(workspaces: { name: string; cluster?: string; preview?: boolean; role?: string; repo?: string }[]): Promise<Record<string, WorkspaceStatus>> {
  // Every workspace, not only local ones. The status is GitHub's or Jira's (read by dev-api, the
  // same from any cluster) plus the agent state (read from the one agent pod, which tracks a
  // conversation by workspace name whatever cluster it runs on) - neither is cluster-scoped, so a
  // downstream-hosted workspace gets its status line and dot like any other. Previews have none.
  const names = workspaces.filter((w) => !w.preview).map((w) => w.name);

  workspaces.forEach((w) => {
    noteRole(w.name, w.role || '');
    noteRepo(w.name, w.repo || '');
  });
  /*
   * Awaited, where the statuses' read is not, because the agents it fills are read back
   * synchronously below - and whoever reads them ranks on what is there at that moment.
   *
   * Fire-and-forget made every caller's answer depend on a race. The sidebar polls this call for
   * as long as standard mode is on screen, so `agents` is warm by the time anything else asks;
   * a page loaded cold asks first and is told every agent is `none`. Focus ranks its deck from
   * exactly this - so the same queue came out two different ways, one deck for a click out of
   * standard mode and another for a reload, decided by which call got there first.
   *
   * It costs one GET, and only on a cold tab or one whose socket is down: after that the document
   * is pushed, and one in-flight read is shared by every caller.
   */
  await heardAgents();
  void serverStatuses();
  // A tab that found dev-api not answering asks again on this sweep, which is how its "as of" goes.
  if (server && statusDoc.failed) {
    void readWorkspaceStatusDoc().then(takeServer).catch(() => {});
  }

  return Object.fromEntries(names.map((name) => [name, { ...(workspaceStatusStore.byName[name] || empty()), agent: agentOf(name) }]));
}

// ── Spin down what is idle ────────────────────────────────────────────────────────────────
//
// A running dev server is two to three gigabytes the cluster does not get back until its pod
// goes, and most of the time most workspaces are between conversations. This spins the idle ones
// down; opening one starts it again (WorkspaceDetail). It runs in the browser, off the sidebar's
// poll, on the agent states it already read - so an agent that is working or waiting on an answer
// is never touched, and neither is a workspace on an open page. That is what makes it safe to do
// without asking: the only thing it stops is a dev server nobody is using and no agent is in.

/**
 * How long a workspace's agent must have been idle, with nobody looking, before it is stopped.
 * Long enough that stepping away for a coffee leaves it as you left it; short enough that a
 * night of idle workspaces is not a cluster's memory held for nothing.
 */
const IDLE_STOP_MS = 45 * 60_000;

const IDLE_KEY = 'dev-extension.idle-since';
/** When each running workspace was first seen idle; cleared the instant it is busy again. */
const idleSince = new Map<string, number>(hydrateIdle());
/** The workspace a page is open on: never stopped from under the person reading it. */
let viewing = '';
/** A stop already in flight, so a slow scale is not asked for twice. */
const stopping = new Set<string>();

function hydrateIdle(): [string, number][] {
  try {
    return Object.entries(JSON.parse(sessionStorage.getItem(IDLE_KEY) || '{}'));
  } catch {
    return [];
  }
}

function persistIdle(): void {
  try {
    sessionStorage.setItem(IDLE_KEY, JSON.stringify(Object.fromEntries(idleSince)));
  } catch { /* a browser without storage forgets between polls, which only defers a stop */ }
}

/**
 * Mark the workspace a page is open on, so the background never stops it; `''` on the way out.
 * Called by WorkspaceDetail, because the one being watched is exactly the one a spin-down would
 * be felt on.
 */
export function setViewing(name: string): void {
  viewing = name || '';
  if (viewing) {
    idleSince.delete(viewing);
    persistIdle();
  }
}

type IdleWorkspace = { name: string; cluster?: string; preview?: boolean; state?: string; replicas?: number };

/**
 * Scale down workspaces whose agent has been idle for IDLE_STOP_MS and which nobody is looking
 * at. Only local ones, which are the ones the agent states cover; `working` and `input` are
 * never touched, so an autonomous agent - one running with no browser open - is safe. Errors are
 * swallowed: a stop that does not take is asked for again next poll.
 */
export async function autoStopIdle(workspaces: IdleWorkspace[]): Promise<void> {
  // Only a workspace from before leasing runs anything to stop (see below): with none, there is
  // nothing to look at, and nothing is read or written.
  if (!workspaces.some((w) => !isLte(w.name))) {
    return;
  }
  const now = Date.now();

  // Blind is not idle. If the agent states this tab holds are not current - dev-api is not
  // answering, or its own listing has failed or stopped - reading every workspace as `none` and
  // stopping the lot would take working agents with it. So on stale state, stop nothing and wait.
  if (!agentsCurrent()) {
    return;
  }

  for (const w of workspaces) {
    const local = (w.cluster || 'local') === 'local';
    const running = w.state === 'running' || (w.replicas || 0) > 0;

    // Not a candidate: forget any idle it had started to accrue, so a workspace that goes busy,
    // stops, or is opened does not carry a stale clock into its next idle spell.
    //
    // A leased workspace is never a candidate, and that is not an exemption - it is that there
    // is nothing here to spin down. Its pod holds the tree and runs nothing (single digits of
    // megabytes), and the thing this was written to reclaim - a dev server compiling for
    // nobody, two to three gigabytes of it - is a tool with a lease of its own now, which
    // dev-api ends whether or not anybody has a dashboard open. Stopping the pod would save
    // nothing, leave the tools running, and take away the one thing a conversation needs: the
    // pod its commands are forwarded into. It is also how a pressed button ended in a
    // conversation with a prompt queued and no pane.
    if (w.preview || !local || !running || isLte(w.name) || w.name === viewing || stopping.has(w.name)) {
      idleSince.delete(w.name);
      continue;
    }

    const state = agentOf(w.name);

    // Busy or waiting on an answer. `none` on a running workspace is a dev server whose agent
    // pane is gone - left up with no conversation - which is exactly what should spin down.
    if (state === 'working' || state === 'input') {
      idleSince.delete(w.name);
      continue;
    }

    if (!idleSince.has(w.name)) {
      idleSince.set(w.name, now);
    }
    if (now - (idleSince.get(w.name) as number) < IDLE_STOP_MS) {
      continue;
    }

    stopping.add(w.name);
    idleSince.delete(w.name);
    setWorkspaceRunning(w.name, false, w.cluster || 'local')
      .catch(() => { /* asked for again next poll */ })
      .finally(() => stopping.delete(w.name));
  }
  persistIdle();
}
