/**
 * Where you were last, so that coming back lands there.
 *
 * Two things, and they are the same idea one level apart: which workspace you had open, and
 * which of its tabs. Pressing Dev in Rancher's rail takes you back to the workspace you were in
 * rather than to a list you then have to click through, and switching from one workspace to
 * another keeps the tab you were on, because somebody moving between two workspaces is usually
 * looking at the same thing in both.
 *
 * localStorage rather than the shell's preferences store, which is a Kubernetes resource per
 * user: this is where a browser tab was a moment ago, it is worth nothing to anybody else, and
 * writing it through the apiserver on every navigation would be a request per click for it.
 *
 * Every read is guarded. A browser with storage disabled is one where this does nothing and the
 * product opens on its list, which is exactly what it did before any of this existed.
 */
import { scopedKey } from './local-scope.mjs';

const WORKSPACE_KEY = 'dev-extension.last-workspace';
// The discussions a person has open were kept here too, by browser; they are the person's now, in
// their preferences, so a phone and a desk agree (open-discussions.ts).

function read(key: string): string {
  try {
    return window.localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch { /* a browser that will not store this is one that opens on the list */ }
}

/** The workspace last opened, which may since have been deleted. Callers check. */
export function lastWorkspace(owner?: string): string {
  return read(scopedKey(WORKSPACE_KEY, owner));
}

export function rememberWorkspace(name: string, owner?: string): void {
  write(scopedKey(WORKSPACE_KEY, owner), name);
}
