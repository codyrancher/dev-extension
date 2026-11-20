/**
 * A browser context per workspace in the one shared Chromium (2026-11-19).
 *
 * Every leased workspace drives the shared browser, and every script took its first context - the
 * default one - so they all shared one set of tabs and one cookie jar: two agents at once were in each
 * other's tabs, a sign-out anywhere signed everybody out, and nothing knew whose a tab was, so nothing
 * closed the ones agents left behind. Now dev-api hands each workspace a context of its own (like an
 * incognito window): its tabs report which context they are in, its Rancher logins are its own, and
 * disposing it closes every tab it has. The person's GitHub session, which lives in the default context,
 * is copied into each one, so an upload still goes up as them.
 *
 * The pure half: which context belongs to whom, what the Tools page is shown, and what a sweep closes.
 * The CDP calls are dev-api's (server.mjs, browserContext*).
 */

/** A workspace's context goes when nothing has asked for it for this long, and its tabs with it. */
export const BROWSER_CONTEXT_IDLE_MS = 2 * 60 * 60_000;

/** A tab in the default context nobody owns is closed after this long: agents' leftovers from before contexts. */
export const BROWSER_STRAY_TAB_MS = 3 * 60 * 60_000;

/** How often the context's `used` is written down: every script connects, and a minute is resolution enough. */
export const BROWSER_CONTEXT_TOUCH_MS = 60_000;

/** A workspace's name, as the context is filed under it. */
export const BROWSER_CONTEXT_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * An agent's own context inside its workspace's, by the label it drives the page under (browser-lease.sh's
 * `<who>`, as `BROWSER_AGENT`): filed as `<workspace>/<agent>` (2026-11-20). The passes of one review used to
 * share the workspace's context, its front tab with it, and took turns behind a lock for it.
 */
export const BROWSER_AGENT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A CDP target id. */
export const BROWSER_TARGET_ID = /^[A-F0-9]{16,64}$/;

/** GitHub's cookies that are the signed-in session itself, as opposed to the browser's (device, timezone). */
export const GITHUB_SESSION_COOKIES = ['user_session', '__Host-user_session_same_site', 'logged_in', 'dotcom_user', '_gh_sess'];

/** A page GitHub is signing somebody in on: never closed as a stray, a person may be in the middle of it. */
const BROWSER_SIGNIN_URL = /^https:\/\/github\.com\/(login|session|sessions\/)/;

/** Cookies as `Storage.setCookies` takes them, from what `Storage.getCookies` answered: every one, for an agent's context started from its workspace's. */
export function browserCookieParams(cookies) {
  return (cookies || []).map((c) => ({
    name:     c.name,
    value:    c.value,
    domain:   c.domain,
    path:     c.path || '/',
    secure:   !!c.secure,
    httpOnly: !!c.httpOnly,
    ...(c.sameSite ? { sameSite: c.sameSite } : {}),
    ...(c.session || !(c.expires > 0) ? {} : { expires: c.expires }),
  }));
}

/**
 * github.com's cookies as `Storage.setCookies` takes them, from what `Storage.getCookies` answered.
 * `session: false` leaves out the signed-in session (GITHUB_SESSION_COOKIES), keeping only what says
 * which browser this is, so a sign-in from a fresh context is not a new device to GitHub.
 */
export function githubCookieParams(cookies, { session = true } = {}) {
  return (cookies || [])
    .filter((c) => {
      const domain = String(c?.domain || '').replace(/^\./, '');

      return domain === 'github.com' || domain.endsWith('.github.com');
    })
    .filter((c) => session || !GITHUB_SESSION_COOKIES.includes(c.name))
    .map((c) => ({
      name:     c.name,
      value:    c.value,
      domain:   c.domain,
      path:     c.path || '/',
      secure:   !!c.secure,
      httpOnly: !!c.httpOnly,
      ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      ...(c.session || !(c.expires > 0) ? {} : { expires: c.expires }),
    }));
}

/** The value of GitHub's session cookie in a jar, or '' for none: whether two jars hold the same sign-in. */
export function githubSessionValue(cookies) {
  return (cookies || []).find((c) => c?.name === 'user_session' && String(c.domain || '').replace(/^\./, '') === 'github.com')?.value || '';
}

function browserTab(t) {
  return { id: t.targetId, title: String(t.title || '').slice(0, 200), url: String(t.url || '').slice(0, 500) };
}

/**
 * What GET /browser/contexts answers: each workspace's context with its tabs and when it goes, the
 * contexts nobody filed (a script's own, a sign-in being made), and the default context's tabs.
 * `contextIds` are the browser's own contexts (Target.getBrowserContexts, which leaves the default out);
 * a page whose context is not among them is in the default one.
 */
export function browserContextsView({
  records = {}, contextIds = [], targets = [], now = Date.now(), idleMs = BROWSER_CONTEXT_IDLE_MS,
} = {}) {
  const pages = (targets || []).filter((t) => t?.type === 'page');
  const own = new Set(contextIds || []);
  const filed = new Set(Object.values(records || {}).map((r) => r?.id));
  const contexts = Object.entries(records || {})
    .map(([key, r]) => ({
      key,
      workspace: key.split('/')[0],
      agent:     key.split('/')[1] || '',
      id:        r.id,
      created: r.created || '',
      used:    r.used || '',
      live:    own.has(r.id),
      closes:  r.used ? new Date((Date.parse(r.used) || now) + idleMs).toISOString() : '',
      tabs:    pages.filter((p) => p.browserContextId === r.id).map(browserTab),
    }))
    .sort((a, b) => (b.used || '').localeCompare(a.used || '') || a.key.localeCompare(b.key));
  const others = [...own].filter((id) => !filed.has(id)).map((id) => ({ id, tabs: pages.filter((p) => p.browserContextId === id).map(browserTab) }));
  const shared = pages.filter((p) => !own.has(p.browserContextId)).map(browserTab);

  return { contexts, others, shared };
}

/**
 * What a sweep does: the workspaces whose context has not been asked for in `idleMs` (disposed, every
 * tab with it), the records of contexts the browser no longer has (a restart: forgotten, made again on
 * the next ask), and the default context's tabs that have been open `strayMs` (closed, never a sign-in
 * in progress, and the OLDEST one always kept). `firstSeen` is when each default tab was first seen,
 * kept by the caller between sweeps; the answer carries it forward.
 *
 * The oldest, not the newest (2026-11-20): Chromium quits when its last window closes, and keeping the
 * newest kept a screenshot's tab that closed itself a moment later, after the sweep had closed the
 * browser's own github.com tab. No window was left; the shared browser was gone until restarted by hand.
 * The oldest is the browser's home tab. `browserHomeNeeded` is the other half: no default tab at all.
 */
export function browserContextsSweepPlan({
  records = {}, contextIds = [], targets = [], firstSeen = {}, now = Date.now(), idleMs = BROWSER_CONTEXT_IDLE_MS, strayMs = BROWSER_STRAY_TAB_MS,
} = {}) {
  const own = new Set(contextIds || []);
  const dispose = [];
  const forget = [];

  for (const [workspace, r] of Object.entries(records || {})) {
    if (!own.has(r?.id)) {
      forget.push(workspace);
    } else if (now - (Date.parse(r.used || r.created || '') || 0) >= idleMs) {
      dispose.push(workspace);
    }
  }

  const shared = (targets || []).filter((t) => t?.type === 'page' && !own.has(t.browserContextId));
  const seen = {};

  for (const t of shared) {
    seen[t.targetId] = firstSeen[t.targetId] || now;
  }
  const oldest = [...shared].sort((a, b) => seen[a.targetId] - seen[b.targetId])[0]?.targetId;
  const closeTabs = shared
    .filter((t) => t.targetId !== oldest && now - seen[t.targetId] >= strayMs && !BROWSER_SIGNIN_URL.test(String(t.url || '')))
    .map((t) => t.targetId);

  return {
    dispose, forget, closeTabs, firstSeen: seen,
  };
}

/** The page the browser opens with, and is given back when nothing else holds a window open. */
export const BROWSER_HOME_URL = 'https://github.com/';

/**
 * Whether the default context has no tab, or would have none once `closing` are closed: then a home tab
 * is opened before anything is closed or disposed, so the browser always keeps a window. Chromium quits
 * when its last window closes, and every workspace's context is a window of its own that a sweep closes.
 */
export function browserHomeNeeded({ contextIds = [], targets = [], closing = [] } = {}) {
  const own = new Set(contextIds || []);
  const gone = new Set(closing || []);

  return !(targets || []).some((t) => t?.type === 'page' && !own.has(t.browserContextId) && !gone.has(t.targetId));
}
