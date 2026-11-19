// The shared browser's contexts, from the Tools page: one per workspace that drives the browser, each with
// its tabs and when it closes by itself, and the default context's tabs nobody owns. See dev-api's
// browser-contexts.mjs for why there is a context per workspace.
import { devApi } from './reviews';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export const BROWSER_CONTEXTS_PATH = '/browser/contexts';

export interface BrowserTab {
  id: string;
  title: string;
  url: string;
}

export interface BrowserContext {
  workspace: string;
  id: string;
  created: string;
  used: string;
  /** Whether the browser still has it (a restart loses them; the next use makes it again). */
  live: boolean;
  /** When it closes by itself if nothing uses it. */
  closes: string;
  tabs: BrowserTab[];
}

export interface BrowserContexts {
  reachable: boolean;
  detail?: string;
  idleMs: number;
  contexts: BrowserContext[];
  /** Contexts nobody filed: a script's own, or a sign-in being made. */
  others: { id: string; tabs: BrowserTab[] }[];
  /** The default context's tabs: the GitHub session's home, and anything opened outside a workspace. */
  shared: BrowserTab[];
}

/** Close a workspace's context, and every tab in it. Its next browser script makes a new one. */
export function browserContextClose(workspace: string): Promise<Json> {
  return devApi(`/browser/contexts/${ encodeURIComponent(workspace) }`, { method: 'DELETE' });
}

export function browserTabClose(id: string): Promise<Json> {
  return devApi(`/browser/tabs/${ encodeURIComponent(id) }`, { method: 'DELETE' });
}
