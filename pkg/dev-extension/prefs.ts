// What one person has chosen about this product: which Apps Plus apps they want offered.
//
// Every App in the cluster is a template here, and a cluster has Apps that are not for making
// workspaces from - a Rancher HA install, a static site. Rather than guess which, the person
// says, in Settings, and the sidebar and the Create page offer only those. Kept per person in
// a ConfigMap of their own in dev-system, beside their secrets, for the same reason the secrets
// are per person: a colleague's clutter is not yours to tidy. Since multi-user phase 2 in their
// own namespace once Finish moved it (api.ts personDocPlace), and under their name from before
// phase 2 while only that one exists.

import {
  devFetch, personDocPlace, DEV_API, clusterBase,
} from './api';
import { watch as watchPath, pushed } from './events';
import { setPrefsProbe } from './page-calls';
import { prefsPatchApply, prefsPatchGet } from './prefs-patch.mjs';
import { prefsFromStored } from './prefs-of.mjs';

/**
 * Next up's Snooze and Done, by a card's key: one person's, so every tab and device agrees.
 *
 * Kept under the preferences' `focus` key, where they were first stored; a field this does not
 * name (an older release's) is kept as stored and not read.
 */
export interface NextUpMarks {
  /** Card key to the ISO time it comes back. */
  snoozed: Record<string, string>;
  /** Card key to when it was dealt with, so it does not come straight back. */
  done: Record<string, string>;
  /** Snooze with a reason (snooze-reasons.mjs): the person's reasons by id. */
  snoozeReasons?: Record<string, { name: string; at: string }>;
  /** Card key to its reason, when, and what it was then: asleep until it changes from that. */
  snoozedFor?: Record<string, { reason: string; at: string; was: Record<string, unknown> }>;
  /** The Assistant's feed by source: `each`, `day` or `quiet` (assistant-feed.mjs FEED_MODES); a source not here has its default. */
  feedModes?: Record<string, string>;
}

export interface DevPrefs {
  /** The Rancher new workspaces point at, by URL; '' is the one this dashboard is on. See ranchers.ts. */
  defaultRancher: string;
  /**
   * Issues followed on the Issue tracker that GitHub does not hand over on its own, as
   * `owner/repo#number`.
   *
   * A preference rather than a label on the issue: following something is a fact about the
   * person watching it, not about the issue, and assigning yourself to say so would tell
   * everybody else you had picked it up.
   */
  trackedIssues: string[];
  /**
   * Which CLI holds a conversation: '' or 'claude' for Claude Code, 'agy' for Antigravity.
   *
   * A preference rather than a per-conversation choice, for now, because it is a decision about
   * how you want to work rather than about one piece of work - and because a conversation
   * already running cannot change its mind: the pane is the CLI. A conversation opened while
   * this says `agy` stays an Antigravity conversation for its whole life, including after a pod
   * restart, which is what the sixth line of the pane record is for (seed/shell.sh).
   */
  cli: string;
  focus: NextUpMarks;
  /**
   * When each workspace was last opened, by name (ms), and when that started being recorded.
   *
   * What "new" in the sidebar is measured against: something somebody else did on the pull
   * request after you last spoke on it AND after you last opened the workspace. The person's,
   * not the browser's, so reading it on the phone clears it on the desk.
   */
  seen?: Record<string, number>;
  seenSince?: number;
  /**
   * The discussions open under findings and threads, by `<repo>#<pr>:<comment>`, with the conversation
   * each is. The person's, not the browser's, so one opened on the phone is open on the desk too
   * (open-discussions.ts). Beside them, a conversation's read mark (`conv:<id>`, conversation-reads.ts) and what a
   * discussion is about as it was when it started (`anchor:<id>`, discussion-anchor.ts).
   */
  discussions?: Record<string, { session: string; at: string; seenAt?: string; anchor?: Record<string, unknown> }>;
  /** Quick Start's old completion mark. Read by nothing that gates setup now: setup-status.ts derives it. */
  setupDone?: string | number;
  /** The GitHub login the person prefers to be shown as, when their token's own cannot be read. */
  githubUser?: string;
  /** The Notes backup choice, 'enabled' or 'disabled' (Strata.vue): asked once, then kept. */
  notesBackup?: string;
  /** Optional integrations the person put off with "Later" (setup-status.ts): the one setup state that cannot be derived. */
  setupLater?: string[];
  /** The inbox's read and dismissed marks, by item id (inbox.ts), so they follow the person across browsers. */
  inbox?: Record<string, { fp: string; read?: number; dismissed?: number }>;
  /** Next up's interrupt duty (home/interrupt-duty.ts): Jira bugs are in Next up only while 'on'. Never set is off. */
  interruptDuty?: 'on' | 'off';
  /** A workspace's conversations closed from their tab, by conversation id: when. Rested, kept, and reopenable (WorkspaceRail.vue). */
  closedConversations?: Record<string, string>;
  /** New conversation runtime: 'structured' (default: ACP / stream-json) or 'tmux' (legacy PTY). */
  chatAdapter?: 'structured' | 'tmux';
}


/** One change to the preferences, by key. prefs-patch.mjs has the paths and what each operation does. */
export interface PrefsOp {
  op: 'set' | 'delete' | 'add' | 'remove';
  path: string;
  value?: unknown;
}

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// Always the local cluster: prefs are the person's, not a workspace's, and dev-system is there.
const BASE = clusterBase('local');

/** dev-api's preferences route by its service proxy; devFetch sends a write to it through ui-aggregator-api. */
const DEV_API_PREFS = `${ DEV_API }/prefs/`;

/** Where the person's preferences are (api.ts personDocPlace): `owner` names them on dev-api's route and topic. */
type Place = { owner: string; namespace: string; name: string };

/** The kept copy's key for a place. */
const keyOf = (place: Place) => `${ place.namespace }/${ place.name }`;

/**
 * How long this tab trusts the preferences it last read or wrote while nothing is pushing them.
 *
 * With the page's socket up the copy is current until the next push says otherwise, and is never read
 * again; without it, what another tab or device saved is seen within this long, as before step 13. It
 * is also the floor of the hub's watch of them and of this tab's polling when there is no socket.
 */
const PREFS_KEEP_MS = 5 * 60_000;

/** The stored document as last read, written or pushed, by `<namespace>/<name>`; a read in flight is shared. */
const kept = new Map<string, { prefs: Json; at: number }>();
const reading = new Map<string, Promise<Json>>();

/**
 * This tab's changes sent and not answered yet, oldest first. Laid over the kept copy wherever it is
 * read, so the tab shows its own change at once and a push that predates it does not take it away;
 * each operation is idempotent, so laying it over an answer that already has it changes nothing.
 */
const sending: PrefsOp[][] = [];

/** Who is told when the preferences move: a push from another tab, or this tab's own change. */
const listeners = new Set<(prefs: DevPrefs) => void>();

/** The document whose push this tab follows ('' until it knows the person), and how many pushes it heard. */
let followed = '';
let heard = 0;
let heardAt = '';

/**
 * The stored document, read now through Steve and kept. Rejects when nothing was read - a failure, or a
 * person with no preferences saved yet, which this cannot tell from one - so that is never kept.
 */
function readStored(place: Place): Promise<Json> {
  const key = keyOf(place);

  if (!reading.has(key)) {
    reading.set(key, devFetch(`${ BASE }/v1/configmaps/${ place.namespace }/${ place.name }`).then((found) => {
      const text = found?.data?.['prefs.json'];

      if (typeof text !== 'string') {
        throw new Error(`${ place.name } has no preferences`);
      }
      const prefs = storedPrefs(text);

      kept.set(key, { prefs, at: Date.now() });

      return prefs;
    }).finally(() => reading.delete(key)));
  }

  return reading.get(key) as Promise<Json>;
}

/** A stored text as an object; one that does not parse is no preferences. */
function storedPrefs(text: string): Json {
  try {
    const value = JSON.parse(text || '{}');

    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** What this tab shows: `base` with its own changes still on their way laid over it. */
function view(base: Json): DevPrefs {
  return prefsOf(prefsPatchApply(base, sending.flat()));
}

/** Tell everyone listening what the preferences are now - only once there is a copy, so nobody is handed a blank. */
function tell(key: string): void {
  const held = kept.get(key);

  if (!held) {
    return;
  }
  for (const listener of [...listeners]) {
    try {
      listener(view(held.prefs));
    } catch {
      // A listener's own failure is its business; the others are still told.
    }
  }
}

/**
 * Follow the person's preferences on the page's socket, once per page: dev-api pushes the whole
 * document after every PATCH, and the kept copy and every listener move with it. With no socket the
 * same document is read through Steve on the keep's cadence, as readPrefs did.
 */
function follow(place: Place): void {
  if (followed) {
    return;
  }
  const key = keyOf(place);

  followed = key;
  watchPath(`/prefs/${ place.owner }`, (value) => {
    if (!value?.prefs || typeof value.prefs !== 'object' || Array.isArray(value.prefs)) {
      return;
    }
    kept.set(key, { prefs: value.prefs, at: Date.now() });
    heard++;
    heardAt = new Date().toISOString();
    tell(key);
  }, { every: PREFS_KEEP_MS, read: () => readStored(place).then((prefs) => ({ prefs })) });
}

/** Hear every change to the preferences, this tab's or another's, for as long as the returned stop is not called. */
export function onPrefs(listener: (prefs: DevPrefs) => void): () => void {
  listeners.add(listener);
  personDocPlace('prefs').then(follow).catch(() => {});

  return () => {
    listeners.delete(listener);
  };
}

export async function readPrefs(): Promise<DevPrefs> {
  // Before Finish moved them (multi-user R2) there are none to read: no preferences for this call, as a failed read is.
  const place = await personDocPlace('prefs').catch(() => null);

  if (!place) {
    return view({});
  }
  follow(place);
  const held = kept.get(keyOf(place));

  if (held && (pushed(`/prefs/${ place.owner }`) || Date.now() - held.at < PREFS_KEEP_MS)) {
    return view(held.prefs);
  }

  // A read that failed is no preferences for this call, and is not kept: the next call asks again.
  return view(await readStored(place).catch(() => ({})));
}

/**
 * The preferences in a stored document: every field checked, and every key this build does not know
 * kept as stored (prefs-of.mjs); a fresh object each time, so nobody edits the kept copy.
 */
function prefsOf(stored: Json): DevPrefs {
  return prefsFromStored(stored) as DevPrefs;
}

/**
 * Change the preferences by key: one PATCH /prefs/<owner> (step 13), which devFetch sends through
 * ui-aggregator-api. dev-api applies the operations to what is stored at that moment, so nothing else in
 * the document - another tab's seen mark, another device's pin - is touched, answers the whole merged
 * document, and pushes it to every other tab. This tab shows the change from the moment it is asked for,
 * and takes it back if the write fails, which the caller is told by the rejection.
 *
 * There is no road through Steve any more: a whole field merged from a tab's copy is the lost update this
 * replaced. A dev-api from before step 13 answers 404, which is shown; the page's roll replaces it first.
 */
export async function patchPrefs(ops: PrefsOp[]): Promise<DevPrefs> {
  // The owner the preferences are read under, so dev-api writes where this page reads (P2.11, P2.13).
  const place = await personDocPlace('prefs');
  const key = keyOf(place);

  follow(place);
  sending.push(ops);
  tell(key);
  try {
    const written = await devFetch(`${ DEV_API_PREFS }${ place.owner }`, { method: 'PATCH', body: JSON.stringify({ ops }) });

    if (written?.prefs && typeof written.prefs === 'object') {
      kept.set(key, { prefs: written.prefs, at: Date.now() });
    }
  } finally {
    sending.splice(sending.indexOf(ops), 1);
    tell(key);
  }

  return view(kept.get(key)?.prefs || {});
}

/*
 * What a live check reads without being shown anybody's preferences: whether this tab has a key, how
 * many pushes it has heard, and how many of its own changes are on their way (`window.__devCalls.prefs`).
 */
setPrefsProbe((path?: string) => ({
  heard,
  heardAt,
  sending: sending.length,
  kept:    kept.has(followed),
  ...(path ? { has: prefsPatchGet(view(kept.get(followed)?.prefs || {}), path) !== undefined } : {}),
}));
