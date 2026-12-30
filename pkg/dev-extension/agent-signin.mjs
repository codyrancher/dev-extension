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
// link, and the code the person pastes typed back into it. The login daemon (seed/claude-credentials.mjs) keeps what
// it saves in the person's own place, as it does for a /login typed by hand.
//
// Since multi-user phase 3 each person's agent has its own login (D3), and the sign-in runs in the caller's own pod.
// It still never starts a login where Claude Code is signed in: it starts only when dev-api's health says the
// caller's CLI is signed out, and it types /login only into a claude whose own screen says "Not logged in"; any
// other screen ends its conversation and answers "already signed in".
//
// Plain JavaScript with the flow's reads and writes handed in (`io`), so tests/agent-signin.test.mjs can drive
// it through every screen without a pod; agent-signin.ts hands it the real ones.
import { CONNECTIONS, connectionAccountShown } from './connections.mjs';
import { loginFrom } from './chat-state.mjs';
import { claudeConnectionLine, claudeConnectionStateText } from './claude-connection.mjs';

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
/**
 * How long a sign-in the sheet was closed on is kept waiting for its code (2026-12-01b, N4): opening the sheet again, from
 * any Sign in in this browser, shows the same page rather than quietly starting another, so a code got from a page opened
 * earlier still works. Older than this, the next open ends it and says the page is a new one.
 */
export const SIGNIN_KEEP_MS = 60 * 60_000;
/** How old a sign-in page is before the sheet says it may have stopped working. */
export const SIGNIN_OLD_MS = 15 * 60_000;
/** How often an open sheet looks that its sign-in is still waiting for a code. */
export const SIGNIN_ALIVE_MS = 30_000;
/** How often the sign-in reads the agent pod's install while it waits for Claude Code to be there (lap 6, T1). */
export const SIGNIN_TOOLS_LOOK_MS = 3_000;
/**
 * How long the sign-in waits for that install before it says to try again later. A fresh pod's install over the 8 Mbit/s
 * link lap 6 ran on is a few minutes with the compressed download; the install carries on by itself past this.
 */
export const SIGNIN_INSTALL_MS = 45 * 60_000;

/** The sheet's words: one line on what it is and one on what it is for (connections.mjs's, shared with Settings). */
export const SIGNIN_COPY = {
  title:    'Sign in to Claude Code',
  what:     CONNECTIONS.agent.what,
  why:      CONNECTIONS.agent.why,
  open:     'Open the sign-in page',
  approve:  'Approve, and copy the code it shows. A Claude subscription or a Console account works.',
  field:    'Paste the code',
  starting: 'Starting Claude Code\'s sign-in…',
  installing: 'Getting Claude Code ready for your agent. The sign-in carries on by itself when it is.',
  installSlow: 'Claude Code is still being made ready for your agent. Try again in a few minutes; it carries on by itself.',
  checking: 'Checking the code with Claude…',
  done:     'Signed in to Claude Code.',
  already:  'You\'re already signed in to Claude Code.',
  again:    'Sign in again',
  refused:  'That code was not accepted. Codes work once: start over for a new sign-in page.',
  failed:   'The sign-in could not start.',
  newLink:  'Get a new link',
  expired:  'This sign-in page has closed. Get a new link to sign in.',
  replaced: 'This is a new sign-in page. The one opened before no longer works.',
};

/** The Agent CLI card's line while Claude Code is signed out (2026-12-01b, N8), and the drawer's (N5). */
export const SIGNIN_AGENT_CLI = {
  signedOut: 'None of your conversations, fixes or reviews can start until you sign in to Claude Code.',
  // Another CLI chosen: its conversations still start, Claude Code's do not.
  signedOutOther: 'Your Claude Code conversations can\'t start until you sign in to it.',
  // Claude Platform on AWS chosen: new conversations start, the ones that started on the login wait for it.
  awsLoginOut:    'The Claude login is signed out: conversations that started on it cannot resume until it is signed in.',
};
export const SIGNIN_DRAWER = { line: 'Sign in to Claude Code to talk to your agent.', action: 'Sign in' };

/** What the chat says when the conversation's Claude Code is signed out (C8), and its button. */
export const SIGNIN_CHAT = { line: 'You\'re not signed in to Claude Code', action: 'Sign in' };

/** The steps the sheet draws, in the order a sign-in meets them; `?signin-preview=<step>` draws any of them. */
export const SIGNIN_STEPS = ['starting', 'installing', 'url', 'checking', 'done', 'already', 'refused', 'failed', 'expired'];

/** An install part way through Claude Code's download, for `?signin-preview=installing`. */
export const SIGNIN_PREVIEW_TOOLS = {
  ready: false, installing: true, step: 'claude', bytes: 52_000_000, total: 150_951_829, compressed: true, attempt: 1, error: '',
};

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
  // A new conversation starts on Claude Platform on AWS while it is chosen and Connected, so the login is not asked
  // for. Resuming one that started on the login still needs it, which its own pane asks for.
  const connection = health?.cli?.claude?.connection;

  if (connection?.via === 'aws' && connection.state === 'connected') {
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

/**
 * When the sheet's sign-in page was made, in a sentence (N4): "Link made 3 minutes ago.", and once it is SIGNIN_OLD_MS
 * old, what to do if it has stopped working. '' before there is one.
 */
export function signinLinkAge(at, now = Date.now()) {
  if (!at) {
    return '';
  }
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  const hours = Math.round(minutes / 60);
  let ago = 'just now';

  if (minutes >= 90) {
    ago = `${ hours } hours ago`;
  } else if (minutes >= 1) {
    ago = `${ minutes } minute${ minutes === 1 ? '' : 's' } ago`;
  }

  return `Link made ${ ago }.${ now - at >= SIGNIN_OLD_MS ? ` If it has stopped working, choose ${ SIGNIN_COPY.newLink }.` : '' }`;
}

/** A kept sign-in as this browser stored it (`{ id, url, at }` as JSON), or null when there is none to read. */
export function signinKeptOf(raw) {
  try {
    const kept = JSON.parse(String(raw || ''));

    return kept && typeof kept.id === 'string' && kept.id && typeof kept.url === 'string' && Number(kept.at) > 0 ? { id: kept.id, url: kept.url, at: Number(kept.at) } : null;
  } catch {
    return null;
  }
}

/** Whether a kept sign-in is young enough to show again (SIGNIN_KEEP_MS). */
export function signinKeepable(kept, now = Date.now()) {
  return !!kept && now - kept.at < SIGNIN_KEEP_MS;
}

/**
 * The Agent CLI card's Claude Code row (N8), in ConnectionRow's shape: whether it is signed in, and Sign in when not.
 * `cli` is the one new conversations start with, which decides what a signed-out Claude Code stops.
 */
export function agentSigninRow(health, { cli = 'claude', signedInAt = 0, now = Date.now() } = {}) {
  const claude = signinHealth(health, { signedInAt, now })?.cli?.claude || {};
  const base = {
    id: 'agent-signin', name: 'Claude Code', state: claude.state || 'unknown', line: [], note: '', caret: [],
  };

  // Claude Platform on AWS chosen: the row is that connection and its check. The login stays beside it in the note,
  // since a conversation that started on it resumes on it.
  if (claude.connection?.via === 'aws') {
    const c = claude.connection;
    const fine = c.state === 'connected';

    return {
      ...base,
      state:      fine ? 'signed-in' : (c.state || 'unknown'),
      statusText: claudeConnectionStateText(c.state),
      tone:       fine ? 'done' : (c.state && c.state !== 'unknown' ? 'attention' : 'secondary'),
      line:       claudeConnectionLine(c).split(' · '),
      note:       claude.state === 'signed-out' ? SIGNIN_AGENT_CLI.awsLoginOut : '',
      face:       claude.state === 'signed-out' ? { id: 'signin', label: 'Sign in' } : { id: 'open', label: 'Open the agent' },
    };
  }

  if (claude.state === 'signed-in') {
    return {
      ...base,
      statusText: 'Signed in',
      tone:       'done',
      line:       [connectionAccountShown(claude.account), claude.plan].filter(Boolean),
      face:       { id: 'open', label: 'Open the agent' },
      caret:      [{ id: 'signin', label: SIGNIN_COPY.again }],
    };
  }
  if (claude.state === 'signed-out') {
    return {
      ...base, statusText: 'Not signed in', tone: 'attention', note: (cli || 'claude') === 'claude' ? SIGNIN_AGENT_CLI.signedOut : SIGNIN_AGENT_CLI.signedOutOther, face: { id: 'signin', label: 'Sign in' },
    };
  }

  return {
    ...base, statusText: 'Not checked yet', tone: 'secondary', face: { id: 'signin', label: 'Sign in' },
  };
}

/**
 * `?cli-preview=signed-out` reads Claude Code as signed out, for captures of what a signed-out Rancher shows (Settings'
 * Agent CLI card and Connections row, the drawer). A Sign in pressed there still reads dev-api's own health before it
 * starts anything (signinStart), so it starts nothing where Claude Code is signed in.
 */
export function signinPreviewHealth(health, search = '') {
  if (new URLSearchParams(String(search || '')).get('cli-preview') !== 'signed-out') {
    return health;
  }

  return { ...(health || {}), cli: { ...(health?.cli || {}), claude: { ...(health?.cli?.claude || {}), state: 'signed-out', detail: 'Claude is signed out.' } } };
}

/**
 * Whether a pane's start was refused because the agent pod is still installing its tools (dev-api's 503, from the start
 * terminal-tools.sh gives up waiting on: lap 6, T1). By its words, which are all the page's conversation calls keep.
 */
export function signinInstalling(e) {
  return /still being installed/i.test(String(e?.message || e || ''));
}

/** How far Claude Code's download has got, 0 to 1, or null when there is no download with a known size to say it by. */
export function signinInstallShare(tools) {
  const bytes = Number(tools?.bytes);
  const total = Number(tools?.total);

  if (!['claude', 'npm'].includes(tools?.step) || !(bytes > 0) || !(total > 0)) {
    return null;
  }

  return Math.min(1, bytes / total);
}

/** What the agent pod's install is doing, in a sentence for the sheet (agents-api's /tools as dev-api's /system/agent-tools). */
export function signinInstallLine(tools) {
  const mb = (n) => Math.round(Number(n) / 1_000_000);
  const share = signinInstallShare(tools);

  switch (tools?.step) {
  case 'claude':
    if (share !== null) {
      return `${ Number(tools.attempt) > 1 ? 'Downloading Claude Code again' : 'Downloading Claude Code' }: ${ mb(tools.bytes) } of ${ mb(tools.total) } MB.`;
    }

    return 'Starting Claude Code\'s download.';
  case 'npm':
    return 'Installing Claude Code from npm, since its download did not finish.';
  case 'apt':
  case 'start':
    return 'Installing what the agent pod needs before Claude Code.';
  case 'agy':
  case 'kubectl':
  case 'done':
    return 'Claude Code is installed. Finishing the agent pod\'s other tools.';
  default:
    return 'Starting the install.';
  }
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

/** Matches Claude Code signed-out / expired OAuth error text in chat messages or adapter errors. */
export const SIGNIN_EXPIRED_RE = /Not logged in|Please run \/login|OAuth access token has expired|Re-authenticate to continue/i;

/** Whether an error or message text says Claude Code is signed out or its OAuth token expired. */
export function isAuthExpiredText(text) {
  return SIGNIN_EXPIRED_RE.test(String(text || ''));
}

/**
 * Whether a chat's Claude Code is signed out (C8): its footer says "Not logged in", or the last thing the
 * conversation said is the CLI's own signed-out / expired OAuth error (newer than `signedInAt` when given).
 * Claude's only: agy says its own words.
 *
 * @param {{ cli?: string, screen?: string, messages?: object[], signedInAt?: number }} o
 */
export function chatSignedOut({
  cli = 'claude', screen = '', messages = [], signedInAt = 0,
} = {}) {
  if (cli !== 'claude') {
    return false;
  }
  if (/Not logged in/i.test(bottomOf(screen))) {
    return true;
  }
  const last = [...(messages || [])].reverse().find((m) => m && (m.role === 'assistant' || m.role === 'note' || m.role === 'user'));

  if (!last || !((last.role === 'note' && last.tone === 'error') || last.role === 'assistant') || !SIGNIN_EXPIRED_RE.test(String(last.text || ''))) {
    return false;
  }
  if (signedInAt > 0) {
    const msgAt = Date.parse(String(last.at || last.timestamp || last.ts || ''));

    // A 401 / signed-out message written before (or without a timestamp after) the person just signed in is stale.
    if (!Number.isFinite(msgAt) || msgAt <= signedInAt) {
      return false;
    }
  }

  return true;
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

/** Given up on: the sheet was closed or started over while the sign-in waited. */
function stopIfGone(io) {
  if (io.gone?.()) {
    throw new Error('The sign-in was closed.');
  }
}

/**
 * Wait while the agent pod installs Claude Code and the panes' tools, saying how far it has got (`io.installing`), until
 * nothing is installing or `until`. `after` a start refused as still installing, an install that has now failed is the
 * answer; before one, the start begins the install again, so there is nothing to wait for. A read that fails says
 * nothing, and the start is what finds out.
 */
async function toolsWait(io, until, { after = false } = {}) {
  for (;;) {
    stopIfGone(io);
    const tools = io.tools ? await io.tools().catch(() => null) : null;

    if (!tools?.installing) {
      if (after && tools && !tools.ready && tools.step === 'failed') {
        throw new Error(`Claude Code could not be installed in the agent pod${ tools.error ? `: ${ tools.error }` : '.' }`);
      }
      if (after && !tools) {
        // Nothing to read progress from: the start's own wait (30 s in shell.sh) paces the next try, with this beside it.
        await pause(io, SIGNIN_TOOLS_LOOK_MS);
      }

      return;
    }
    io.installing?.(tools);
    if (clock(io) >= until) {
      throw new Error(SIGNIN_COPY.installSlow);
    }
    await pause(io, SIGNIN_TOOLS_LOOK_MS);
  }
}

/**
 * Start the sign-in's pane, waiting out an install that is still running: on a fresh agent pod over a slow link that is
 * minutes, and a start used to fail at 50 s and, tried again, begin another download over the first (lap 6, T1).
 */
async function paneStarted(io, id, until) {
  if (!io.start) {
    // An io whose create() started the pane, as every caller's did before.
    return;
  }
  for (;;) {
    stopIfGone(io);
    try {
      await io.start(id);
      io.installed?.();

      return;
    } catch (e) {
      if (!signinInstalling(e)) {
        throw e;
      }
      io.installing?.(null);
      if (clock(io) >= until) {
        throw new Error(SIGNIN_COPY.installSlow);
      }
      await toolsWait(io, until, { after: true });
    }
  }
}

/**
 * Start a sign-in, up to the sign-in page: `{ step: 'url', id, url }`, or `{ step: 'already' }` when Claude Code
 * turned out to be signed in (its conversation already ended). Throws with a sentence when it cannot start.
 *
 * `io`: `health()` (GET /system/health), `create()` (a new conversation: `{ id }`), `start(id)` (its pane, which a 503
 * refuses while the agent pod installs Claude Code; without it, create() started it), `tools()` (GET
 * /system/agent-tools), `installing(tools|null)` and `installed()` (the sheet's progress), `gone()` (the sheet gave up),
 * `ready(id)` (its prompt is drawn), `screen(id)` (its text), `type(id, text)` (typed and entered: the pane-send word),
 * `keys(id, keys)`, `end(id)`, and `sleep`/`now` for tests.
 */
export async function signinStart(io, { force = false } = {}) {
  // The guard, before anything is made: a CLI dev-api has seen signed in is skipped unless the person asked to sign in again.
  if (!force) {
    const health = await io.health().catch(() => null);

    if (health?.cli?.claude?.state === 'signed-in') {
      return { step: 'already' };
    }
  }
  const until = clock(io) + SIGNIN_INSTALL_MS;

  // An install already running is waited out before anything is made, so closing the sheet meanwhile leaves nothing.
  await toolsWait(io, until);
  const made = await io.create();
  const id = String(made?.id || '');

  if (!id) {
    throw new Error('The agent pod did not make a conversation for the sign-in.');
  }
  try {
    await paneStarted(io, id, until);
    await io.ready(id).catch(() => false);
    // What the CLI itself says. Only a claude that says it is not logged in is told /login, unless the person forced a re-login at a prompt.
    const wanted = force ? ['signed-out', 'prompt', 'method', 'url', 'done'] : ['signed-out', 'method', 'url', 'done'];
    const first = await lookFor(io, id, SIGNIN_SAY_MS, (s) => (wanted.includes(s.step) ? s : null));

    if (!first || first.step === 'done') {
      await io.end(id).catch(() => {});

      return { step: 'already' };
    }
    if (first.step === 'url') {
      return { step: 'url', id, url: first.url };
    }
    if (first.step === 'signed-out' || (force && first.step === 'prompt')) {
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
 * Show a kept sign-in again (N4): `{ step: 'url', id, url, at }` when its claude still shows its sign-in page,
 * `{ step: 'already' }` when Claude Code is read signed in (the kept one is ended), or null when it cannot be shown
 * again (it is ended, and a new one is the caller's to start). Starts nothing.
 */
export async function signinResume(io, kept) {
  const health = await io.health().catch(() => null);

  if (health?.cli?.claude?.state === 'signed-in') {
    await io.end(kept.id).catch(() => {});

    return { step: 'already' };
  }
  const seen = signinScreen(await io.screen(kept.id).catch(() => ''));

  if (seen.step === 'url' && seen.url) {
    return {
      step: 'url', id: kept.id, url: seen.url, at: seen.url === kept.url ? kept.at : clock(io),
    };
  }
  await io.end(kept.id).catch(() => {});

  return null;
}

/**
 * Whether a sign-in the sheet shows is still waiting for its code: false when its conversation is gone (a 404) or its
 * claude shows something other than its sign-in page; true when the screen could not be read for another reason.
 */
export async function signinAlive(io, id) {
  let screen = '';

  try {
    screen = await io.screen(id);
  } catch (e) {
    return Number(e?.status) !== 404;
  }
  const step = signinScreen(screen).step;

  return step === 'url' || step === '';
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
