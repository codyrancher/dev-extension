// The "Sign in to Claude Code" sheet's state, which is Antigravity's too (`cli`: 'claude' unless a caller says 'agy') and its flow, for the page (agent-signin.mjs has the rules and the
// flow itself). DevShell draws the sheet (components/AgentSignin.vue) while `signinAsk.open`.
//
//   askAgentSignin(attach?)    open the sheet; true once Claude Code is signed in (or already was), false for Not now
//   requireAgentSignin(...)    the gate in front of every action that starts an agent (setup-status.ts)
//   agentSignedInAt(cli?)      when this tab last signed it in, which outranks an older health read for a while
//
// The sheet starts the CLI's own sign-in in a conversation of its own, or, from a chat whose pane is already at
// Claude's sign-in prompt, takes that pane's page and hands the code back to it (`attach`). Nothing here starts
// a sign-in on a cluster dev-api reads as signed in, or on a claude whose own screen does not say "Not logged in".
//
// A sheet closed on its sign-in page keeps that sign-in waiting, for SIGNIN_KEEP_MS (2026-12-01b, N4): opened again from
// any Sign in in this browser it shows the same page and says how old it is, so a code from a page opened earlier still
// works, and its menu's Get a new link starts over. While it is open the sheet looks that the sign-in is still waiting.
import { reactive, ref } from 'vue';
import {
  SIGNIN_TITLE, SIGNIN_TITLE_AGY, SIGNIN_STEPS, SIGNIN_PREVIEW_URL, SIGNIN_PREVIEW_URL_AGY, SIGNIN_PREVIEW_TOOLS, SIGNIN_COPY, SIGNIN_ALIVE_MS, SIGNIN_OLD_MS,
  signinCli, signinNeeded, signinStart, signinSubmit, signinResume, signinAlive, signinKeptOf, signinKeepable,
} from './agent-signin.mjs';
import { agentNow } from './agent-now';
import { devFetch, DEV_API } from './api';
import { installState } from './install-state';
import { askHosted } from './connect';
import { readKept, writeKept } from './page-memory.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** The CLIs the sheet signs in. */
export type SigninCli = 'claude' | 'agy';

/** A chat's own pane at its CLI's sign-in prompt: its page, and how its code is handed back (ChatQuestion.vue). */
export interface SigninAttach {
  url?: string;
  submit?: (code: string) => Promise<{ state: string; identity?: string }>;
}

/**
 * What the sheet draws. `cli` is whose sign-in it is. `step` is one of SIGNIN_STEPS; `at` is when its page was made (0 for a chat's own); `note` is a
 * sentence about the page (a new one replacing a kept one); `tools` is the agent pod's install while the sheet waits for
 * it (`installing`: dev-api's /system/agent-tools, null until read); `preview` is set only by `?signin-preview=`.
 */
export const signinAsk = reactive<{ open: boolean; seq: number; cli: SigninCli; step: string; url: string; at: number; note: string; error: string; preview: string; busy: boolean; tools: Json }>({
  open: false, seq: 0, cli: 'claude', step: '', url: '', at: 0, note: '', error: '', preview: '', busy: false, tools: null,
});

/** What this browser keeps of Claude Code's sign-in, and of Antigravity's beside it: two sign-ins may wait at once. */
const KEYS: Record<SigninCli, { left: string; signed: string; kept: string }> = {
  claude: {
    // The conversation a sign-in started by this tab runs in, kept so one a reload interrupted is ended next time.
    left:   'agent-signin.conversation',
    // When this tab (or this browser, within the trust window) last signed it in.
    signed: 'agent-signin.at',
    // The sign-in the sheet was closed on, `{ id, url, at }`, kept waiting to be shown again.
    kept:   'agent-signin.link',
  },
  agy: { left: 'agent-signin.agy.conversation', signed: 'agent-signin.agy.at', kept: 'agent-signin.agy.link' },
};

let resolveAsk: ((ok: boolean) => void) | null = null;
let attached: SigninAttach | null = null;
let conversation = '';
/** Bumped by every start and close, so an answer from a sign-in that was given up on changes nothing. */
let run = 0;
let alive: ReturnType<typeof setInterval> | null = null;

const signedInAtRef = ref<Record<SigninCli, number>>({
  claude: Number(readKept(KEYS.claude.signed)) || 0,
  agy:    Number(readKept(KEYS.agy.signed)) || 0,
});

export function agentSignedInAt(cli: string = 'claude'): number {
  const of = signinCli(cli) as SigninCli;
  const kept = Number(readKept(KEYS[of].signed)) || 0;

  return Math.max(signedInAtRef.value[of], kept);
}

/**
 * The health a sign-in reads: /system/health on an administrator's page; on anyone else's their own agent's sign-ins,
 * GET /me/usage's `cli` (decision 17), which signinNeeded reads the same way. The cluster's health answers an
 * administrator only.
 */
async function signinHealthRead(timeoutMs: number): Promise<Json> {
  if (installState.admin === true) {
    return devFetch(`${ DEV_API }/system/health`, { timeoutMs });
  }
  const usage = await devFetch(`${ DEV_API }/me/usage`, { timeoutMs });

  return usage?.cli && typeof usage.cli === 'object' ? { cli: usage.cli } : null;
}

/** The flow's reads and writes for `cli`'s sign-in, through dev-api (conversations.ts), loaded when a sign-in starts. */
async function pageIo(cli: SigninCli = signinAsk.cli): Promise<Json> {
  const c = await import('./conversations');

  return {
    cli,
    agent:  () => c.agentReady(),
    health: () => signinHealthRead(15_000),
    // Made, then started on its own: a start the agent pod refuses while it installs Claude Code is tried again once the
    // install is done (signinStart), on the conversation already made. The drawer's, so the pane it starts has its tab
    // there while it lives (U1's dry run: a sign-in kept waiting, N4, was a live pane the drawer did not list).
    create: async() => {
      // A terminal whatever the person's Settings say: the sign-in is the CLI's own screen, typed into (P-20).
      const made = await c.createConversation({
        title: cli === 'agy' ? SIGNIN_TITLE_AGY : SIGNIN_TITLE, cli, by: 'panel', start: false, adapter: 'tmux',
      });

      writeKept(KEYS[cli].left, made.id);

      return made;
    },
    start:  (id: string) => c.startConversationPane(id, { cli }),
    tools:  () => devFetch(`${ DEV_API }/system/agent-tools`, { timeoutMs: 15_000 }),
    ready:  (id: string) => c.conversationReady(id),
    screen: async(id: string) => (await c.readConversationPlace(id, 'screen')).text,
    type:   (id: string, text: string) => c.typeIntoConversation(id, text),
    keys:   (id: string, keys: string[], literal = false) => c.pressConversationKeys(id, keys, literal ? { literal: true } : {}),
    end:    async(id: string) => {
      await c.endConversation('', id);
      if (readKept(KEYS[cli].left) === id) {
        writeKept(KEYS[cli].left, '');
      }
    },
  };
}

function settle(ok: boolean): void {
  const fn = resolveAsk;

  resolveAsk = null;
  fn?.(ok);
}

function stopAlive(): void {
  if (alive) {
    clearInterval(alive);
    alive = null;
  }
}

/** A sign-in page to show: kept for the next open, and looked at while it is shown. */
function showLink(id: string, url: string, at: number): void {
  conversation = id;
  signinAsk.url = url;
  signinAsk.at = at;
  signinAsk.step = 'url';
  signinAsk.busy = false;
  const { cli } = signinAsk;

  writeKept(KEYS[cli].kept, JSON.stringify({ id, url, at }));
  stopAlive();
  const mine = run;

  alive = setInterval(() => {
    if (mine !== run || !signinAsk.open || signinAsk.step !== 'url' || conversation !== id) {
      return;
    }
    pageIo(cli).then((io) => signinAlive(io, id)).then((ok) => {
      if (!ok && mine === run && signinAsk.step === 'url' && conversation === id) {
        // Its claude no longer waits for a code: nothing typed now could sign in, so the sheet says so.
        stopAlive();
        conversation = '';
        writeKept(KEYS[cli].kept, '');
        pageIo(cli).then((io) => io.end(id)).catch(() => undefined);
        signinAsk.step = 'expired';
      }
    }).catch(() => undefined);
  }, SIGNIN_ALIVE_MS);
}

/** Signed in: `done` closes after a moment so the action that asked carries on; `already` stays open so "Sign in again" is reachable. */
function signedIn(step: 'done' | 'already'): void {
  const { cli } = signinAsk;

  stopAlive();
  writeKept(KEYS[cli].kept, '');
  signinAsk.step = step;
  signinAsk.busy = false;
  if (step === 'done') {
    const at = Date.now();

    writeKept(KEYS[cli].signed, String(at));
    signedInAtRef.value = { ...signedInAtRef.value, [cli]: at };
  }
  conversation = '';
  // The setup step, the inbox's item and Settings' row read the sign-in again at once.
  import('./setup-status').then((m) => m.refreshSetupStatus(true)).catch(() => undefined);
  if (step !== 'done') {
    return;
  }
  const mine = run;

  setTimeout(() => {
    if (mine === run && signinAsk.open) {
      closeAgentSignin(true);
    }
  }, 1000);
}

/** How often a sheet whose agent did not start looks whether its Try again was pressed. */
const AGENT_LOOK_MS = 500;

/**
 * The person's agent up, before anything is asked of it: a new person's has never run, and one that rests refuses the
 * sign-in. The sheet says how it comes up in the agent's own words, and one that did not start has its Try again there
 * (AgentSignin.vue), so the sign-in waits for that and then carries on. False once the sheet it was for has closed.
 */
async function agentThere(io: Json, mine: number): Promise<boolean> {
  for (;;) {
    try {
      await io.agent();

      return mine === run;
    } catch (e: Json) {
      if (!e?.agentDown) {
        throw e;
      }
    }
    while (mine === run && agentNow.agent?.state === 'failed') {
      await new Promise((resolve) => setTimeout(resolve, AGENT_LOOK_MS));
    }
    if (mine !== run) {
      return false;
    }
  }
}

/**
 * Bring a sign-in page to the sheet: the kept one when it still waits (unless `fresh`, Get a new link), else the CLI's
 * sign-in started in a conversation of its own. `again`: the person's Sign in again, on a CLI said to be signed in.
 */
async function begin(fresh = false, force = false, again = false): Promise<void> {
  const mine = ++run;
  const keys = KEYS[signinAsk.cli];

  attached = null;
  stopAlive();
  signinAsk.step = 'starting';
  signinAsk.url = '';
  signinAsk.at = 0;
  signinAsk.note = '';
  signinAsk.error = '';
  signinAsk.busy = true;
  signinAsk.tools = null;
  try {
    const io = {
      ...(await pageIo()),
      // The agent pod still installing Claude Code: the sheet says how far it has got until the pane starts.
      installing: (tools: Json) => {
        if (mine === run) {
          signinAsk.step = 'installing';
          signinAsk.tools = tools || signinAsk.tools;
        }
      },
      installed: () => {
        if (mine === run && signinAsk.step === 'installing') {
          signinAsk.step = 'starting';
        }
      },
      gone: () => mine !== run,
    };

    if (!await agentThere(io, mine)) {
      return;
    }
    const kept = signinKeptOf(readKept(keys.kept));
    let replaced = false;

    writeKept(keys.kept, '');
    if (kept && !fresh && !force && signinKeepable(kept)) {
      const resumed = await signinResume(io, kept);

      if (mine !== run) {
        return;
      }
      if (resumed?.step === 'already') {
        signedIn('already');

        return;
      }
      if (resumed) {
        showLink(String(resumed.id), String(resumed.url), Number(resumed.at) || Date.now());

        return;
      }
      replaced = true;
    } else if (kept) {
      // Too old to show again, or a new link was asked for: it is ended, and the page that replaces it says so.
      replaced = !fresh && !force;
      await io.end(kept.id).catch(() => undefined);
    }
    const left = readKept(keys.left);

    // One an earlier sign-in in this browser started and never finished (the tab was reloaded): this feature's own.
    if (left) {
      await io.end(left).catch(() => undefined);
      writeKept(keys.left, '');
    }
    const started = await signinStart(io, { force, again });

    if (mine !== run) {
      if (started.id) {
        await io.end(started.id).catch(() => undefined);
      }

      return;
    }
    if (started.step === 'already') {
      signedIn('already');

      return;
    }
    showLink(String(started.id || ''), String(started.url || ''), Date.now());
    signinAsk.note = replaced ? SIGNIN_COPY.replaced : '';
  } catch (e: Json) {
    if (mine === run) {
      signinAsk.step = 'failed';
      signinAsk.error = String(e?.message || e || '');
      signinAsk.busy = false;
    }
  }
}

/**
 * Open the sheet. With `attach` (a chat's pane already at Claude's sign-in prompt) it signs that pane in; without,
 * it starts a sign-in of its own, `cli`'s. Resolves true once signed in, false for Not now; false at once when no page
 * that draws the sheet is mounted (the drawer over a Rancher page), since nobody could answer it.
 */
export function askAgentSignin(attach: SigninAttach | null = null, { force = false, cli = 'claude' }: { force?: boolean; cli?: string } = {}): Promise<boolean> {
  const of = signinCli(cli) as SigninCli;

  if (!askHosted()) {
    return Promise.resolve(false);
  }
  if (signinAsk.open) {
    const same = signinAsk.cli === of;

    // One sheet: a second ask waits on the one that is up rather than starting another sign-in. The other CLI's is not
    // its answer, so that one opens once this is closed.
    return new Promise((resolve) => {
      const before = resolveAsk;

      resolveAsk = (ok: boolean) => {
        before?.(ok);
        resolve(same ? ok : askAgentSignin(attach, { force, cli: of }));
      };
    });
  }

  return new Promise((resolve) => {
    resolveAsk = resolve;
    signinAsk.seq++;
    signinAsk.cli = of;
    signinAsk.open = true;
    signinAsk.preview = '';
    if (attach?.submit && attach.url) {
      run++;
      attached = attach;
      signinAsk.step = 'url';
      signinAsk.url = attach.url;
      signinAsk.at = 0;
      signinAsk.note = '';
      signinAsk.error = '';
      signinAsk.busy = false;
    } else {
      void begin(false, force);
    }
  });
}

/** The code the person pasted, handed to the waiting CLI. */
export async function sendAgentSigninCode(code: string): Promise<void> {
  if (signinAsk.preview || signinAsk.busy || signinAsk.step !== 'url') {
    return;
  }
  const mine = run;

  signinAsk.step = 'checking';
  signinAsk.busy = true;
  signinAsk.error = '';
  try {
    if (attached?.submit) {
      const answer = await attached.submit(code);

      if (mine !== run) {
        return;
      }
      if (answer?.state === 'ok') {
        signedIn('done');
      } else {
        signinAsk.step = 'refused';
        signinAsk.busy = false;
      }

      return;
    }
    const answer = await signinSubmit(await pageIo(), conversation, code);

    if (mine !== run) {
      return;
    }
    if (answer.step === 'done') {
      signedIn('done');
    } else {
      signinAsk.step = answer.step === 'failed' ? 'failed' : 'refused';
      signinAsk.error = answer.error || '';
      signinAsk.busy = false;
      if (answer.more) {
        // Antigravity asks something the sheet does not know: the conversation stays, for the person to answer it there.
        conversation = '';
        writeKept(KEYS[signinAsk.cli].left, '');
        writeKept(KEYS[signinAsk.cli].kept, '');
      }
    }
  } catch (e: Json) {
    if (mine === run) {
      signinAsk.step = 'failed';
      signinAsk.error = String(e?.message || e || '');
      signinAsk.busy = false;
    }
  }
}

/** Start over (Get a new link, or Sign in again, which is `force`): the sign-in so far is given up and a new one started. */
export async function restartAgentSignin({ force = false }: { force?: boolean } = {}): Promise<void> {
  if (signinAsk.preview) {
    return;
  }
  const left = conversation;

  conversation = '';
  stopAlive();
  writeKept(KEYS[signinAsk.cli].kept, '');
  if (left) {
    await (await pageIo()).end(left).catch(() => undefined);
  }
  await begin(true, force, force);
}

/**
 * Closed: signed in (true), or Not now, which stops the action that asked. A sign-in closed on its page is kept waiting
 * for its code (N4); any other is ended.
 */
export function closeAgentSignin(closed = false): void {
  // Closed by its × in the moment it says it is signed in is still signed in.
  const ok = closed || signinAsk.step === 'done' || signinAsk.step === 'already';

  // Closed on its sign-in page, it is kept waiting for a code (N4): opened again, the sheet shows the same page.
  const keep = !ok && !attached && signinAsk.step === 'url' && !!conversation;

  run++;
  stopAlive();
  const left = ok || keep ? '' : conversation;
  const { cli } = signinAsk;

  if (!keep && !signinAsk.preview) {
    writeKept(KEYS[cli].kept, '');
  }
  conversation = '';
  attached = null;
  signinAsk.open = false;
  signinAsk.busy = false;
  if (left && !signinAsk.preview) {
    pageIo(cli).then((io) => io.end(left)).catch(() => undefined);
  }
  signinAsk.preview = '';
  settle(ok);
}

/**
 * The gate (setup-status.ts's requireSetup, for 'agent'): true when the action may start its agent - its CLI is not
 * read signed out, or it was signed in just now - and otherwise the sheet's answer.
 */
export async function requireAgentSignin(health: Json, cli = 'claude'): Promise<boolean> {
  // A page that has not heard the health yet (pressed straight after it loaded) reads it once rather than guess.
  const read = health || await signinHealthRead(10_000).catch(() => null);

  if (!signinNeeded(read, { cli, signedInAt: agentSignedInAt(cli) })) {
    return true;
  }

  return askAgentSignin(null, { cli });
}

/*
 * `?signin-preview=<step>` draws the sheet in that step for a capture: nothing is read, started or sent, and its
 * buttons only close it. `?signin-preview=chat` instead draws a chat's signed-out line (ChatPane.vue). `&signin-cli=agy`
 * draws Antigravity's.
 */
export const SIGNIN_PREVIEW = typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('signin-preview') || '');

if (SIGNIN_STEPS.includes(SIGNIN_PREVIEW)) {
  signinAsk.cli = signinCli(new URLSearchParams(window.location.search).get('signin-cli')) as SigninCli;
  signinAsk.open = true;
  signinAsk.seq++;
  signinAsk.preview = SIGNIN_PREVIEW;
  signinAsk.step = SIGNIN_PREVIEW;
  signinAsk.url = ['url', 'checking', 'refused'].includes(SIGNIN_PREVIEW) ? (signinAsk.cli === 'agy' ? SIGNIN_PREVIEW_URL_AGY : SIGNIN_PREVIEW_URL) : '';
  // `?signin-preview=url&signin-age=old` draws a page made long enough ago for the sheet to say it may have stopped working.
  signinAsk.at = signinAsk.url ? Date.now() - (new URLSearchParams(window.location.search).get('signin-age') === 'old' ? SIGNIN_OLD_MS + 60_000 : 2 * 60_000) : 0;
  signinAsk.error = SIGNIN_PREVIEW === 'failed' ? `${ signinAsk.cli === 'agy' ? 'Antigravity' : 'Claude Code' } did not show its sign-in page.` : '';
  signinAsk.tools = SIGNIN_PREVIEW === 'installing' && signinAsk.cli !== 'agy' ? { ...SIGNIN_PREVIEW_TOOLS } : null;
}
