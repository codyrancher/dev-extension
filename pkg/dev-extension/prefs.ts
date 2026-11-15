// What one person has chosen about this product: which Apps Plus apps they want offered.
//
// Every App in the cluster is a template here, and a cluster has Apps that are not for making
// workspaces from - a Rancher HA install, a static site. Rather than guess which, the person
// says, in Settings, and the sidebar and the Create page offer only those. Kept per person in
// a ConfigMap of their own in dev-system, beside their secrets, for the same reason the secrets
// are per person: a colleague's clutter is not yours to tidy.

import { devFetch, currentOwner, DEV_SYSTEM_NAMESPACE, clusterBase } from './api';
import { notePageWrite } from './page-calls';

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
const KIND_LABEL = 'dev.rancher.io/kind';
const OWNER_LABEL = 'dev.rancher.io/owner';

// Always the local cluster: prefs are the person's, not a workspace's, and dev-system is there.
const BASE = clusterBase('local');

async function prefsName(): Promise<string> {
  return `dev-prefs-${ await currentOwner() }`;
}

/**
 * How long this tab trusts the preferences it last read or wrote.
 *
 * They were read again on every sweep of the sidebar, every page that wanted the CLI or the starred
 * Rancher, and inside every save. This tab's saves keep the copy current (savePrefs); what another
 * tab or device saved is seen within this long.
 */
const PREFS_KEEP_MS = 5 * 60_000;

/** The stored text as last read or written here, by ConfigMap name; a read in flight is shared. */
const kept = new Map<string, { text: string; at: number }>();
const reading = new Map<string, Promise<string>>();

/**
 * The stored text, read now and kept. A read that failed - or a person with no preferences saved
 * yet, which this cannot tell from one - is no preferences for this call and is not kept, so the
 * next call asks again rather than going on without them for minutes.
 */
async function readStored(name: string): Promise<string> {
  const found = await devFetch(`${ BASE }/v1/configmaps/${ DEV_SYSTEM_NAMESPACE }/${ name }`).catch(() => null);
  const text = found?.data?.['prefs.json'];

  if (typeof text === 'string') {
    kept.set(name, { text, at: Date.now() });
  }

  return text || '{}';
}

export async function readPrefs(): Promise<DevPrefs> {
  const name = await prefsName();
  const held = kept.get(name);

  if (held && Date.now() - held.at < PREFS_KEEP_MS) {
    return prefsOf(held.text);
  }
  if (!reading.has(name)) {
    reading.set(name, readStored(name).finally(() => reading.delete(name)));
  }

  return prefsOf(await (reading.get(name) as Promise<string>));
}

/** The preferences in a stored text, every field checked; a fresh object each time, so nobody edits the kept copy. */
function prefsOf(text: string): DevPrefs {
  try {
    const parsed = JSON.parse(text || '{}');

    return {
      ...EMPTY,
      defaultRancher: typeof parsed.defaultRancher === 'string' ? parsed.defaultRancher : '',
      trackedIssues:  Array.isArray(parsed.trackedIssues) ? parsed.trackedIssues.filter((key: unknown) => typeof key === 'string') : [],
      // Read back, every one of them. `savePrefs` writes what this returns plus the change, so a
      // field this leaves out is a field every other save wipes: the CLI chosen in Settings went
      // back to Claude Code whenever an issue was tracked or a Rancher starred, and the Focus
      // deck's set-aside cards came back the same way.
      cli:            typeof parsed.cli === 'string' ? parsed.cli : '',
      focus:          {
        pinned:  Array.isArray(parsed.focus?.pinned) ? parsed.focus.pinned.filter((key: unknown) => typeof key === 'string') : [],
        snoozed: strings(parsed.focus?.snoozed),
        done:    strings(parsed.focus?.done),
        ...(parsed.focus?.awaiting && typeof parsed.focus.awaiting === 'object' ? { awaiting: parsed.focus.awaiting } : {}),
      },
      ...(parsed.seen && typeof parsed.seen === 'object' ? { seen: Object.fromEntries(Object.entries(parsed.seen).filter(([, v]) => typeof v === 'number')) as Record<string, number> } : {}),
      ...(typeof parsed.seenSince === 'number' ? { seenSince: parsed.seenSince } : {}),
    };
  } catch {
    return { ...EMPTY };
  }
}

/**
 * Save some of the preferences; the rest keep what they were, so two pages never undo each other.
 *
 * Since C4a dev-api writes them (`PUT /prefs/<owner>`, which devFetch sends through
 * ui-aggregator-api): the same merge by top-level field, and the ConfigMap names who wrote it last.
 * The page writes them itself, as below, only while that route is not there - an older dev-api (404)
 * or none to reach (503); the same merge made here after dev-api could not is the same change.
 */
export async function savePrefs(changes: Partial<DevPrefs>): Promise<void> {
  const name = await prefsName();
  const route = `${ BASE }/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/services/http:dev-api:8080/proxy/prefs/${ await currentOwner() }`;

  try {
    const written = await devFetch(route, { method: 'PUT', body: JSON.stringify(changes) });

    kept.set(name, { text: JSON.stringify(written?.prefs || {}), at: Date.now() });

    return;
  } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (![404, 503].includes(Number(e?.status))) {
      throw e;
    }
    notePageWrite({
      action: 'prefs', name, path: 'steve', status: Number(e.status), why: `dev-api's PUT /prefs answered ${ e.status }: ${ e?.message || e }`, at: new Date().toISOString(),
    });
  }
  const url = `${ BASE }/v1/configmaps/${ DEV_SYSTEM_NAMESPACE }/${ name }`;
  const existing = await devFetch(url).catch(() => null);
  // Merged into what is stored now, never into the kept copy: another tab's save in the last few
  // minutes is in the ConfigMap and not in this tab's copy, and writing the copy back would undo it.
  const prefs: DevPrefs = { ...prefsOf(existing?.data?.['prefs.json'] || '{}'), ...changes };
  const data = { 'prefs.json': JSON.stringify(prefs) };
  const keep = () => kept.set(name, { text: data['prefs.json'], at: Date.now() });

  if (existing) {
    await devFetch(url, { method: 'PUT', body: JSON.stringify({ ...existing, data }) });
    keep();

    return;
  }

  await devFetch(`${ BASE }/v1/configmaps`, {
    method: 'POST',
    body:   JSON.stringify({
      apiVersion: 'v1',
      kind:       'ConfigMap',
      metadata:   {
        namespace: DEV_SYSTEM_NAMESPACE,
        name,
        labels:    { [KIND_LABEL]: 'prefs', [OWNER_LABEL]: await currentOwner() },
      },
      data,
    }),
  });
  keep();
}

