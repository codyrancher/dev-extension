/**
 * The discussions a person has open, by the finding or thread they are under.
 *
 * A discussion is a conversation with an agent about one comment, and the conversation has always lived
 * in the agent pod; which ones were OPEN lived in this browser's localStorage, so one started on the
 * phone was nowhere on the desk. They are the person's preferences now (prefs.ts, `discussions`): kept
 * by dev-api, pushed to every tab on every device, and changed one key at a time so two devices never
 * undo each other. The key is `<repo>#<pr>:<comment>`, because comment ids are unique only within one
 * pull request and pull request numbers only within one repository.
 */
import { readPrefs, patchPrefs, onPrefs } from './prefs';
import type { DevPrefs } from './prefs';

export interface OpenDiscussion {
  session: string;
  at: string;
}

/** Where this browser kept them before, read once to move them over. */
const LEGACY_KEY = 'dev-extension.open-discussions';

function keyOf(repo: string, pr: number, comment: string | number): string {
  return `${ repo }#${ pr }:${ comment }`;
}

/** The ones under one pull request, by comment id, from the whole map. */
export function discussionsOf(all: DevPrefs['discussions'], repo: string, pr: number): Record<string, OpenDiscussion> {
  const prefix = `${ repo }#${ pr }:`;

  return Object.fromEntries(Object.entries(all || {})
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, d]) => [key.slice(prefix.length), d]));
}

/**
 * This browser's old list for one pull request, moved into the preferences and taken out of the browser.
 * It was keyed by the number alone, so it is taken to be this repository's - the only one a page that
 * kept it could have meant.
 */
async function moveLegacy(repo: string, pr: number): Promise<void> {
  let map: Record<string, OpenDiscussion> = {};

  try {
    map = JSON.parse(window.localStorage.getItem(LEGACY_KEY) || '{}') || {};
  } catch {
    return;
  }
  const prefix = `${ pr }:`;
  const mine = Object.keys(map).filter((key) => key.startsWith(prefix));

  if (!mine.length) {
    return;
  }
  await patchPrefs(mine.map((key) => ({
    op: 'set' as const, path: `discussions.${ keyOf(repo, pr, key.slice(prefix.length)) }`, value: { session: map[key]?.session || '', at: map[key]?.at || new Date().toISOString() },
  })));
  mine.forEach((key) => delete map[key]);
  try {
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify(map));
  } catch { /* moved; the copy left behind is read again and is harmless */ }
}

/** The discussions open under one pull request, by comment id, on any device. */
export async function openDiscussions(repo: string, pr: number): Promise<Record<string, OpenDiscussion>> {
  await moveLegacy(repo, pr).catch(() => {});

  return discussionsOf((await readPrefs()).discussions, repo, pr);
}

/** Every change to them, this tab's or another device's, as the whole map. */
export function onDiscussions(listener: (all: DevPrefs['discussions']) => void): () => void {
  return onPrefs((prefs) => listener(prefs.discussions || {}));
}

/**
 * Remember that a discussion is open, and which conversation it is. Answers whether it was kept: a save
 * that fails is taken back out of the preferences, and the caller keeps the discussion open in its own
 * tab rather than reading that as the discussion having been shut somewhere else.
 */
export function rememberDiscussion(repo: string, pr: number, comment: string | number, session: string): Promise<boolean> {
  if (!pr) {
    return Promise.resolve(false);
  }

  return patchPrefs([{ op: 'set', path: `discussions.${ keyOf(repo, pr, comment) }`, value: { session, at: new Date().toISOString() } }]).then(() => true, () => false);
}

/** Forget it: closed, or its comment is gone. */
export function forgetDiscussion(repo: string, pr: number, comment: string | number): void {
  if (!pr) {
    return;
  }
  patchPrefs([{ op: 'delete', path: `discussions.${ keyOf(repo, pr, comment) }` }]).catch(() => {});
}
