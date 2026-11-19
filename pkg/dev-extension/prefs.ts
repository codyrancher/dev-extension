// What one person has chosen about this product: which Apps Plus apps they want offered.
//
// Every App in the cluster is a template here, and a cluster has Apps that are not for making
// workspaces from - a Rancher HA install, a static site. Rather than guess which, the person
// says, in Settings, and the sidebar and the Create page offer only those. Kept per person in
// a ConfigMap of their own in dev-system, beside their secrets, for the same reason the secrets
// are per person: a colleague's clutter is not yours to tidy.

import {
  devFetch, currentOwner, DEV_SYSTEM_NAMESPACE, DEV_API, clusterBase,
} from './api';
import { watch as watchPath, pushed } from './events';
import { setPrefsProbe } from './page-calls';
import { prefsPatchApply, prefsPatchGet } from './prefs-patch.mjs';

/**
 * What the Focus view keeps per person: what has been pulled out of the deck, what has been put
 * off, and what has been dealt with.
 *
 * Here rather than in focus.ts so that file can import it without this one importing that one -
 * and because it is a preference in exactly the sense the rest of this file means: one person's
 * arrangement of a thing everybody can see.
 */
export interface FocusPrefs {
  /** Queue keys pinned beside the deck. */
  pinned: string[];
  /** Queue key to the ISO time it comes back. */
  snoozed: Record<string, string>;
  /** Queue key to when it was dealt with, so it does not come straight back. */
  done: Record<string, string>;
  /**
   * Cards put aside until an agent stops, by queue key.
   *
   * The person's, not the browser's, because it changes the deck's ranking and has to be the same
   * on every tab and after a reload - which is the whole point of it. What is stored is the
   * conversation and the counters it was at when the work was handed over: the card is held back
   * until one of them moves, and `stops`/`asks` move on the way OUT of a turn and never on the way
   * in, which is why they are what is kept rather than a revision. `epoch` and `bornAt` are the two
   * ways the thing being counted can be replaced underneath - a deleted document, and
   * `sessions.sh new` handing the same ordinal to somebody else's conversation.
   */
  awaiting?: Record<string, { conversation: string; stops: number; asks: number; epoch: string; bornAt: string; at: string }>;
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
  focus: FocusPrefs;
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
   * (open-discussions.ts).
   */
  discussions?: Record<string, { session: string; at: string }>;
}

const EMPTY_FOCUS: FocusPrefs = { pinned: [], snoozed: {}, done: {} };
const EMPTY: DevPrefs = {
  defaultRancher: '', trackedIssues: [], cli: '', focus: EMPTY_FOCUS,
};

/** A record of strings, or an empty one: what came out of JSON is whatever was written. */
function strings(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') {
    return {};
  }

  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([, at]) => typeof at === 'string')) as Record<string, string>;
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

async function prefsName(): Promise<string> {
  return `dev-prefs-${ await currentOwner() }`;
}

/**
 * How long this tab trusts the preferences it last read or wrote while nothing is pushing them.
 *
 * With the page's socket up the copy is current until the next push says otherwise, and is never read
 * again; without it, what another tab or device saved is seen within this long, as before step 13. It
 * is also the floor of the hub's watch of them and of this tab's polling when there is no socket.
 */
const PREFS_KEEP_MS = 5 * 60_000;

/** The stored document as last read, written or pushed, by ConfigMap name; a read in flight is shared. */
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
function readStored(name: string): Promise<Json> {
  if (!reading.has(name)) {
    reading.set(name, devFetch(`${ BASE }/v1/configmaps/${ DEV_SYSTEM_NAMESPACE }/${ name }`).then((found) => {
      const text = found?.data?.['prefs.json'];

      if (typeof text !== 'string') {
        throw new Error(`${ name } has no preferences`);
      }
      const prefs = storedPrefs(text);

      kept.set(name, { prefs, at: Date.now() });

      return prefs;
    }).finally(() => reading.delete(name)));
  }

  return reading.get(name) as Promise<Json>;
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
function tell(name: string): void {
  const held = kept.get(name);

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
function follow(name: string): void {
  if (followed) {
    return;
  }
  followed = name;
  watchPath(`/prefs/${ name.slice('dev-prefs-'.length) }`, (value) => {
    if (!value?.prefs || typeof value.prefs !== 'object' || Array.isArray(value.prefs)) {
      return;
    }
    kept.set(name, { prefs: value.prefs, at: Date.now() });
    heard++;
    heardAt = new Date().toISOString();
    tell(name);
  }, { every: PREFS_KEEP_MS, read: () => readStored(name).then((prefs) => ({ prefs })) });
}

/** Hear every change to the preferences, this tab's or another's, for as long as the returned stop is not called. */
export function onPrefs(listener: (prefs: DevPrefs) => void): () => void {
  listeners.add(listener);
  prefsName().then(follow).catch(() => {});

  return () => {
    listeners.delete(listener);
  };
}

export async function readPrefs(): Promise<DevPrefs> {
  const name = await prefsName();

  follow(name);
  const held = kept.get(name);

  if (held && (pushed(`/prefs/${ name.slice('dev-prefs-'.length) }`) || Date.now() - held.at < PREFS_KEEP_MS)) {
    return view(held.prefs);
  }

  // A read that failed is no preferences for this call, and is not kept: the next call asks again.
  return view(await readStored(name).catch(() => ({})));
}

/** The preferences in a stored document, every field checked; a fresh object each time, so nobody edits the kept copy. */
function prefsOf(stored: Json): DevPrefs {
  return {
    ...EMPTY,
    defaultRancher: typeof stored.defaultRancher === 'string' ? stored.defaultRancher : '',
    trackedIssues:  Array.isArray(stored.trackedIssues) ? stored.trackedIssues.filter((key: unknown) => typeof key === 'string') : [],
    cli:            typeof stored.cli === 'string' ? stored.cli : '',
    focus:          {
      pinned:  Array.isArray(stored.focus?.pinned) ? stored.focus.pinned.filter((key: unknown) => typeof key === 'string') : [],
      snoozed: strings(stored.focus?.snoozed),
      done:    strings(stored.focus?.done),
      ...(stored.focus?.awaiting && typeof stored.focus.awaiting === 'object' ? { awaiting: { ...stored.focus.awaiting } } : {}),
    },
    ...(stored.seen && typeof stored.seen === 'object' ? { seen: Object.fromEntries(Object.entries(stored.seen).filter(([, v]) => typeof v === 'number')) as Record<string, number> } : {}),
    ...(typeof stored.seenSince === 'number' ? { seenSince: stored.seenSince } : {}),
    ...(stored.discussions && typeof stored.discussions === 'object' ? {
      discussions: Object.fromEntries(Object.entries(stored.discussions as Record<string, Json>)
        .filter(([, d]) => d && typeof d === 'object')
        .map(([key, d]) => [key, { session: typeof d.session === 'string' ? d.session : '', at: typeof d.at === 'string' ? d.at : '' }])),
    } : {}),
  };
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
  const owner = await currentOwner();
  const name = `dev-prefs-${ owner }`;

  follow(name);
  sending.push(ops);
  tell(name);
  try {
    const written = await devFetch(`${ DEV_API_PREFS }${ owner }`, { method: 'PATCH', body: JSON.stringify({ ops }) });

    if (written?.prefs && typeof written.prefs === 'object') {
      kept.set(name, { prefs: written.prefs, at: Date.now() });
    }
  } finally {
    sending.splice(sending.indexOf(ops), 1);
    tell(name);
  }

  return view(kept.get(name)?.prefs || {});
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
