// The shared browser's github.com session, in the words Tools' Browser card says it (the fresh-install test, W5).
// Tools said "Signed in to GitHub as you" whatever the session was, while Settings → GitHub browser session said
// "Signed out": both now read dev-api's GET /github/signin (`{ signedIn, login }`, pushed on the same path when it
// changes), and Settings' row and this line are drawn from that one answer. Pure, for node tests.

/** The path both pages read and watch. */
export const BROWSER_SESSION_PATH = '/github/signin';

/**
 * Tools' line for the session: `{ state, text }`, state `unread` (nothing said yet), `signed-in` or `signed-out`.
 * `session` is GET /github/signin's answer, or null before it came.
 */
export function browserSessionLine(session) {
  if (!session || typeof session !== 'object') {
    return { state: 'unread', text: '' };
  }
  if (session.signedIn) {
    const who = String(session.login || '').replace(/^@/, '');

    return {
      state: 'signed-in',
      text:  `Signed in to GitHub${ who ? ` as @${ who }` : '' }: evidence attached to a review, a screenshot or a recording, is uploaded through its session. Open it here only for a sign-in that needs a security key.`,
    };
  }

  return {
    state: 'signed-out',
    text:  'Signed out of GitHub: evidence attached to a review, a screenshot or a recording, cannot be uploaded through it until it is signed in again.',
  };
}

/**
 * `?browser-preview=signed-out` on Tools draws the card for a session that is signed out (a new Rancher's), for
 * captures; it changes only what that tab draws. Answers the session to draw: the one read, or the preview's.
 */
export function browserSessionPreview(search, session) {
  return new URLSearchParams(String(search || '')).get('browser-preview') === 'signed-out' ? { signedIn: false, login: '' } : session;
}
