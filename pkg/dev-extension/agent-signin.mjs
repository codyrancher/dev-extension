// Claude Code's sign-in, asked for in place (the fresh-install test of 2026-12-01, B4 and C8).
//
// Before this, nothing asked. Start fix went ahead with Claude Code signed out and the conversation
// stopped on "Not logged in · Please run /login"; the bell's and Settings' "Sign in" only opened the
// drawer; and the chat's /login typed into a pane that was not ready for it. Now every "Sign in" opens
// one sheet (components/AgentSignin.vue), and every action that starts an agent asks first (setup-status.ts's
// requireSetup, through agent-signin.ts) and carries on once it is signed in.
//
// The sign-in is Claude Code's own, as /login does it, in a conversation of its own in the agent pod: started,
// told /login, its first method chosen (a Claude account), its sign-in page read off its screen for the sheet to
// link, and the code the person pastes typed back into it. The shared-login daemon (seed/claude-credentials.mjs)
// shares what it saves with every pod, as it does for a /login typed by hand.
//
// What it must never do is start a login where Claude Code is signed in: on a cluster that shares one login from
// the claude-credentials Secret, a second login would replace everybody's. So it starts only when dev-api's health
// says the CLI is signed out, and it types /login only into a claude whose own screen says "Not logged in"; any
// other screen ends its conversation and answers "already signed in".
//
// Plain JavaScript with the flow's reads and writes handed in (`io`), so tests/agent-signin.test.mjs can drive
// it through every screen without a pod; agent-signin.ts hands it the real ones.
import { CONNECTIONS } from './connections.mjs';
import { loginFrom } from './chat-state.mjs';

/** The name of the conversation the sign-in runs in. It is never listed in the drawer (`by: 'api'`). */
export const SIGNIN_TITLE = 'Claude Code sign-in';

/**
 * How long a claude that has drawn its prompt gets to say "Not logged in" before it is taken to be signed in. It says
 * so in the footer it draws with its prompt; the rest is room for a slow first frame.
 */
export const SIGNIN_SAY_MS = 12_000;
/** How long /login gets to show its sign-in page, from its method select. */
export const SIGNIN_PAGE_MS = 45_000;
/** How long a pasted code gets to be taken or refused. */
export const SIGNIN_CODE_MS = 45_000;
/** How often the sign-in's screen is read while it is waited on. */
export const SIGNIN_LOOK_MS = 1_000;
/** How long a sign-in made in this tab stands against a health read older than it (the plan-usage read is every 5 minutes). */
export const SIGNIN_TRUST_MS = 6 * 60_000;

/** The sheet's words: one line on what it is and one on what it is for (connections.mjs's, shared with Settings). */
export const SIGNIN_COPY = {
  title:    'Sign in to Claude Code',
  what:     CONNECTIONS.agent.what,
  why:      CONNECTIONS.agent.why,
  open:     'Open the sign-in page',
  approve:  'Approve, and copy the code it shows. A Claude subscription or a Console account works.',
  field:    'Paste the code',
  starting: 'Starting Claude Code\'s sign-in…',
  checking: 'Checking the code with Claude…',
  done:     'Signed in to Claude Code.',
  already:  'Claude Code is already signed in.',
  refused:  'That code was not accepted. Codes work once: start over for a new sign-in page.',
  failed:   'The sign-in could not start.',
};

/** What the chat says when the conversation's Claude Code is signed out (C8), and its button. */
export const SIGNIN_CHAT = { line: 'Claude Code isn\'t signed in', action: 'Sign in' };

/** The steps the sheet draws, in the order a sign-in meets them; `?signin-preview=<step>` draws any of them. */
export const SIGNIN_STEPS = ['starting', 'url', 'checking', 'done', 'already', 'refused', 'failed'];

/** A sign-in page for the previews, which open nothing and start nothing. */
export const SIGNIN_PREVIEW_URL = 'https://claude.ai/oauth/authorize?code=true&client_id=preview&state=preview';

/**
 * Whether an action that starts the agent must ask for the sign-in first: Claude Code (the only CLI this sheet signs
 * in), read signed out by dev-api, and not signed in from this tab since that read could have seen it. An unread or
 * unknown health is not a reason to ask: the gate never stops an action on a guess.
 *
 * @param {object|null} health dev-api's GET /system/health
 * @param {{ cli?: string, signedInAt?: number, now?: number }} [o]
 */
export function signinNeeded(health, { cli = 'claude', signedInAt = 0, now = Date.now() } = {}) {
  if ((cli || 'claude') !== 'claude') {
    return false;
  }
  if (signedInAt && now - signedInAt < SIGNIN_TRUST_MS) {
    return false;
  }

  return health?.cli?.claude?.state === 'signed-out';
}

/**
 * The health as this tab should read it: signed in, for a while after a sign-in made here, whatever an older read
 * still says (the setup step, the inbox's item and Settings' row clear at once rather than five minutes later).
 */
export function signinHealth(health, { signedInAt = 0, now = Date.now() } = {}) {
  if (!health || health?.cli?.claude?.state !== 'signed-out' || !signedInAt || now - signedInAt >= SIGNIN_TRUST_MS) {
    return health;
  }

  return { ...health, cli: { ...health.cli, claude: { ...health.cli.claude, state: 'signed-in', detail: '' } }, attention: Math.max(0, (Number(health.attention) || 0) - 1) };
}

/** The bottom of a screen, where claude's footer is: the last few lines with anything on them. */
function bottomOf(screen, lines = 8) {
  return String(screen || '').replace(/\r/g, '').split('\n').filter((l) => l.trim()).slice(-lines).join('\n');
}

/**
 * Where a sign-in's claude is, from its screen:
 *   `done`        "Login successful" (and its "Press Enter to continue")
 *   `refused`     the code was not taken, or the sign-in failed
 *   `url`         the sign-in page is up, with `url`, waiting for the code
 *   `method`      /login's method select
 *   `signed-out`  its prompt, with "Not logged in" in the footer
 *   `prompt`      its prompt, saying nothing about a login: signed in, or not drawn yet
 *   ''            nothing to go on yet
 *
 * @param {string} screen the pane's text
 * @returns {{ step: string, url?: string }}
 */
export function signinScreen(screen) {
  const text = String(screen || '').replace(/\r/g, '');
  const bottom = bottomOf(text, 14);

  if (/Login successful/i.test(bottom)) {
    return { step: 'done' };
  }
  if (/OAuth error|That code wasn.t accepted|Invalid code|Authentication failed|Login failed/i.test(bottom)) {
    return { step: 'refused' };
  }
  const login = loginFrom(text);

  if (login?.url) {
    return { step: 'url', url: login.url };
  }
  if (/Select login method:/i.test(bottom)) {
    return { step: 'method' };
  }
  if (/Not logged in/i.test(bottomOf(text))) {
    return { step: 'signed-out' };
  }
  if (/bypass permissions|shift\+tab to cycle|\? for shortcuts/.test(bottom)) {
    return { step: 'prompt' };
  }

  return { step: '' };
}

/**
 * Whether a chat's Claude Code is signed out (C8): its footer says "Not logged in", or the last thing the
 * conversation said is the CLI's own "Not logged in · Please run /login". Claude's only: agy says its own words.
 *
 * @param {{ cli?: string, screen?: string, messages?: object[] }} o
 */
export function chatSignedOut({ cli = 'claude', screen = '', messages = [] } = {}) {
  if (cli === 'agy') {
    return false;
  }
  if (/Not logged in/i.test(bottomOf(screen))) {
    return true;
  }
  const last = [...(messages || [])].reverse().find((m) => m && (m.role === 'assistant' || m.role === 'note' || m.role === 'user'));

  return !!last && last.role === 'note' && last.tone === 'error' && /Not logged in|Please run \/login/i.test(String(last.text || ''));
}

/** A pause the flow can be told to take; real time unless the io says otherwise. */
const pause = (io, ms) => (io.sleep ? io.sleep(ms) : new Promise((resolve) => setTimeout(resolve, ms)));
const clock = (io) => (io.now ? io.now() : Date.now());

/** Look at the screen until `want` answers something, or the time runs out (null). */
async function lookFor(io, id, ms, want) {
  for (const until = clock(io) + ms; clock(io) < until;) {
    const screen = await io.screen(id).catch(() => '');
    const seen = want(signinScreen(screen), screen);

    if (seen) {
      return seen;
    }
    await pause(io, SIGNIN_LOOK_MS);
  }

  return null;
}

/**
 * Start a sign-in, up to the sign-in page: `{ step: 'url', id, url }`, or `{ step: 'already' }` when Claude Code
 * turned out to be signed in (its conversation already ended). Throws with a sentence when it cannot start.
 *
 * `io`: `health()` (GET /system/health), `create()` (a new conversation, started: `{ id }`), `ready(id)` (its prompt
 * is drawn), `screen(id)` (its text), `type(id, text)` (typed and entered: the pane-send word), `keys(id, keys)`,
 * `end(id)`, and `sleep`/`now` for tests.
 */
export async function signinStart(io) {
  // The guard, before anything is made: a CLI dev-api has seen signed in is never asked to sign in again.
  const health = await io.health().catch(() => null);

  if (health?.cli?.claude?.state === 'signed-in') {
    return { step: 'already' };
  }
  const made = await io.create();
  const id = String(made?.id || '');

  if (!id) {
    throw new Error('The agent pod did not make a conversation for the sign-in.');
  }
  try {
    await io.ready(id).catch(() => false);
    // What the CLI itself says. Only a claude that says it is not logged in is told /login.
    const first = await lookFor(io, id, SIGNIN_SAY_MS, (s) => (['signed-out', 'method', 'url', 'done'].includes(s.step) ? s : null));

    if (!first || first.step === 'done') {
      await io.end(id).catch(() => {});

      return { step: 'already' };
    }
    if (first.step === 'url') {
      return { step: 'url', id, url: first.url };
    }
    if (first.step === 'signed-out') {
      const said = await io.type(id, '/login');

      // DIALOG is /login's own select coming up as it was entered; STUCK is a composer still redrawing.
      if (!['SENT', 'DIALOG', 'STUCK'].includes(said)) {
        throw new Error(`Claude Code did not take /login (${ said || 'no answer' }).`);
      }
    }
    let chose = false;
    const page = await lookFor(io, id, SIGNIN_PAGE_MS, (s) => {
      if (s.step === 'url' || s.step === 'refused') {
        return s;
      }
      if (s.step === 'method' && !chose) {
        chose = true;
        // A Claude account, the first row: what /login offers first. The digit chooses and moves on.
        io.keys(id, ['1']).catch(() => {});
      }

      return null;
    });

    if (!page || page.step !== 'url') {
      throw new Error('Claude Code did not show its sign-in page.');
    }

    return { step: 'url', id, url: page.url };
  } catch (e) {
    await io.end(id).catch(() => {});
    throw e;
  }
}

/**
 * Hand the pasted code to the sign-in's claude and wait for its answer: `{ step: 'done' }` (its conversation ended),
 * or `{ step: 'refused' }`. The code goes into the pane only, never into a message or a log.
 */
export async function signinSubmit(io, id, code) {
  const text = String(code || '').trim();

  if (!text) {
    return { step: 'refused' };
  }
  const said = await io.type(id, text).catch(() => 'NOPANE');

  if (said === 'NOPANE') {
    return { step: 'failed', error: 'The sign-in stopped before the code arrived. Start over.' };
  }
  if (said === 'DIALOG') {
    // The paste prompt read as a dialog: typed as keys instead, as a person would.
    await io.keys(id, [text], true).catch(() => {});
    await io.keys(id, ['Enter']).catch(() => {});
  }
  const answer = await lookFor(io, id, SIGNIN_CODE_MS, (s) => (['done', 'refused'].includes(s.step) ? s : null));

  if (answer?.step !== 'done') {
    return { step: 'refused' };
  }
  // "Press Enter to continue", then the conversation goes: the login is saved before the CLI says so.
  await io.keys(id, ['Enter']).catch(() => {});
  await pause(io, 1500);
  await io.end(id).catch(() => {});

  return { step: 'done' };
}
