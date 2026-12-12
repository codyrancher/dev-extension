// The shared browser's github.com session, in the words Tools' Browser card says it (the fresh-install test, W5).
// Tools said "Signed in to GitHub as you" whatever the session was, while Settings → GitHub browser session said
// "Signed out": both now read dev-api's GET /github/signin (`{ signedIn, login }`, pushed on the same path when it
// changes), and Settings' row and this line are drawn from that one answer. Pure, for node tests.

/** The path both pages read and watch. */
export const BROWSER_SESSION_PATH = '/github/signin';

/**
 * What agents do with the shared browser. Tools' card, setup's row, the setup consent card and Settings' sign-in row all
 * say it, so it is written once (the person, 2026-12-05: descriptions say how agents use a tool).
 */
export const SHARED_BROWSER_USE = 'record repros and upload evidence to GitHub';

/**
 * Tools' words for the session: `{ state, label, title, text }`. `state` is `unread` (nothing said yet), `signed-in` or
 * `signed-out`; `label` is the card's status, short enough to share a phone's row with the card's button, and `title`
 * its hover text, the account; `text` is said only when the person has something to do.
 * `session` is GET /github/signin's answer, or null before it came.
 */
export function browserSessionLine(session) {
  if (!session || typeof session !== 'object') {
    return { state: 'unread', label: '', title: '', text: '' };
  }
  if (session.signedIn) {
    const who = String(session.login || '').replace(/^@/, '');

    return { state: 'signed-in', label: 'Signed in', title: who ? `Signed in to GitHub as @${ who }` : '', text: '' };
  }

  return { state: 'signed-out', label: 'Signed out of GitHub', title: '', text: 'Sign in so your agents can upload evidence to GitHub.' };
}

/**
 * `?browser-preview=signed-out` on Tools draws the card for a session that is signed out (a new Rancher's), for
 * captures; it changes only what that tab draws. Answers the session to draw: the one read, or the preview's.
 */
export function browserSessionPreview(search, session) {
  return new URLSearchParams(String(search || '')).get('browser-preview') === 'signed-out' ? { signedIn: false, login: '' } : session;
}
