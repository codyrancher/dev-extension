/**
 * Whether the person has a fork of `repo`, read by name under their login, for the first-fix confirmation
 * (connect.ts authorNeed). A docs repository's name is a common one (`docs`, `website`), so the person's repository of
 * that name is often their own site, and GitHub then names the fork `<name>-1`, or `<name>-2` when that is taken too.
 * So for a docs repository Start doc knows, each of those names is read in turn until one is a fork of it
 * (docs-work.mjs docsWorkForkFound) or one does not exist; without that, an unrelated `website` asked for the fork on
 * every visit. Any other repository keeps the one read by its name.
 *
 * `read(path)` answers GitHub's repository or throws its refusal (`status` 404 for none). Answers the fork's name, ''
 * when there is none, or null when it could not be read. Page-only: dev-api does not bundle it.
 */
import { docsWorkCodeRepoOf, docsWorkForkFound } from './docs-work.mjs';

/** How many names past the repository's own it tries: GitHub numbers a taken name from 1. */
export const DOCS_FORK_TRIES = 5;

export async function docsForkByName(read, login, repo) {
  const name = String(repo || '').split('/')[1] || '';

  if (!login || !name) {
    return null;
  }
  const names = docsWorkCodeRepoOf(repo) ? [name, ...Array.from({ length: DOCS_FORK_TRIES }, (_, i) => `${ name }-${ i + 1 }`)] : [name];

  for (const candidate of names) {
    let found;

    try {
      found = await read(`/repos/${ login }/${ candidate }`);
    } catch (e) {
      return Number(e?.status) === 404 ? '' : null;
    }
    if (docsWorkForkFound(found, repo)) {
      return candidate;
    }
  }

  return '';
}
