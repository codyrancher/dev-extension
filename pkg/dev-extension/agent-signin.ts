// The "Sign in to Claude Code" sheet's state and its flow, for the page (agent-signin.mjs has the rules and the
// flow itself). DevShell draws the sheet (components/AgentSignin.vue) while `signinAsk.open`.
//
//   askAgentSignin(attach?)    open the sheet; true once Claude Code is signed in (or already was), false for Not now
//   requireAgentSignin(...)    the gate in front of every action that starts an agent (setup-status.ts)
//   agentSignedInAt()          when this tab last signed it in, which outranks an older health read for a while
//
// The sheet starts the CLI's own sign-in in a conversation of its own, or, from a chat whose pane is already at
// Claude's sign-in prompt, takes that pane's page and hands the code back to it (`attach`). Nothing here starts
// a sign-in on a cluster dev-api reads as signed in, or on a claude whose own screen does not say "Not logged in".
import { reactive } from 'vue';
import {
  SIGNIN_TITLE, SIGNIN_STEPS, SIGNIN_PREVIEW_URL, signinNeeded, signinStart, signinSubmit,
} from './agent-signin.mjs';
import { devFetch, DEV_API } from './api';
import { askHosted } from './connect';
import { readKept, writeKept } from './page-memory.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** A chat's own pane at Claude's sign-in prompt: its page, and how its code is handed back (ChatQuestion.vue). */
export interface SigninAttach {
  url?: string;
  submit?: (code: string) => Promise<{ state: string; identity?: string }>;
}

/** What the sheet draws. `step` is one of SIGNIN_STEPS; `preview` is set only by `?signin-preview=`. */
export const signinAsk = reactive<{ open: boolean; seq: number; step: string; url: string; error: string; preview: string; busy: boolean }>({
  open: false, seq: 0, step: '', url: '', error: '', preview: '', busy: false,
});

/** The conversation a sign-in started by this tab runs in, kept so one a reload interrupted is ended next time. */
const LEFT_KEY = 'agent-signin.conversation';
/** When this tab (or this browser, within the trust window) last signed Claude Code in. */
const SIGNED_KEY = 'agent-signin.at';

let resolveAsk: ((ok: boolean) => void) | null = null;
let attached: SigninAttach | null = null;
let conversation = '';
/** Bumped by every start and close, so an answer from a sign-in that was given up on changes nothing. */
let run = 0;

export function agentSignedInAt(): number {
  return Number(readKept(SIGNED_KEY)) || 0;
}

/** The flow's reads and writes, through dev-api (conversations.ts), loaded when a sign-in starts. */
async function pageIo(): Promise<Json> {
  const c = await import('./conversations');

  return {
    health: () => devFetch(`${ DEV_API }/system/health`, { timeoutMs: 15_000 }),
    create: async() => {
      const made = await c.createConversation({
        title: SIGNIN_TITLE, cli: 'claude', by: 'api', start: true,
      });

      writeKept(LEFT_KEY, made.id);

      return made;
    },
    ready:  (id: string) => c.conversationReady(id),
    screen: async(id: string) => (await c.readConversationPlace(id, 'screen')).text,
    type:   (id: string, text: string) => c.typeIntoConversation(id, text),
    keys:   (id: string, keys: string[], literal = false) => c.pressConversationKeys(id, keys, literal ? { literal: true } : {}),
    end:    async(id: string) => {
      await c.endConversation('', id);
      if (readKept(LEFT_KEY) === id) {
        writeKept(LEFT_KEY, '');
      }
    },
  };
}

function settle(ok: boolean): void {
  const fn = resolveAsk;

  resolveAsk = null;
  fn?.(ok);
}

/** Signed in: said for a moment on the sheet, then it closes and the action that asked carries on. */
function signedIn(step: 'done' | 'already'): void {
  signinAsk.step = step;
  signinAsk.busy = false;
  if (step === 'done') {
    writeKept(SIGNED_KEY, String(Date.now()));
  }
  conversation = '';
  // The setup step, the inbox's item and Settings' row read the sign-in again at once.
  import('./setup-status').then((m) => m.refreshSetupStatus(true)).catch(() => undefined);
  const mine = run;

  setTimeout(() => {
    if (mine === run && signinAsk.open) {
      closeAgentSignin(true);
    }
  }, 1000);
}

/** Start the CLI's sign-in in a conversation of its own and bring its page to the sheet. */
async function begin(): Promise<void> {
  const mine = ++run;

  attached = null;
  signinAsk.step = 'starting';
  signinAsk.url = '';
  signinAsk.error = '';
  signinAsk.busy = true;
  try {
    const io = await pageIo();
    const left = readKept(LEFT_KEY);

    // One an earlier sign-in in this browser started and never finished (the tab was reloaded): this feature's own.
    if (left) {
      await io.end(left).catch(() => undefined);
      writeKept(LEFT_KEY, '');
    }
    const started = await signinStart(io);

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
    conversation = String(started.id || '');
    signinAsk.url = String(started.url || '');
    signinAsk.step = 'url';
    signinAsk.busy = false;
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
 * it starts a sign-in of its own. Resolves true once signed in, false for Not now; false at once when no page that
 * draws the sheet is mounted (the drawer over a Rancher page), since nobody could answer it.
 */
export function askAgentSignin(attach: SigninAttach | null = null): Promise<boolean> {
  if (!askHosted()) {
    return Promise.resolve(false);
  }
  if (signinAsk.open) {
    // One sheet: a second ask waits on the one that is up rather than starting another sign-in.
    return new Promise((resolve) => {
      const before = resolveAsk;

      resolveAsk = (ok: boolean) => {
        before?.(ok);
        resolve(ok);
      };
    });
  }

  return new Promise((resolve) => {
    resolveAsk = resolve;
    signinAsk.seq++;
    signinAsk.open = true;
    signinAsk.preview = '';
    if (attach?.submit && attach.url) {
      run++;
      attached = attach;
      signinAsk.step = 'url';
      signinAsk.url = attach.url;
      signinAsk.error = '';
      signinAsk.busy = false;
    } else {
      void begin();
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
    }
  } catch (e: Json) {
    if (mine === run) {
      signinAsk.step = 'failed';
      signinAsk.error = String(e?.message || e || '');
      signinAsk.busy = false;
    }
  }
}

/** Start over: the sign-in so far is given up and a new one started, with a new page and a new code. */
export async function restartAgentSignin(): Promise<void> {
  if (signinAsk.preview) {
    return;
  }
  const left = conversation;

  conversation = '';
  if (left) {
    await (await pageIo()).end(left).catch(() => undefined);
  }
  await begin();
}

/** Closed: signed in (true), or Not now, which ends the sign-in's conversation and stops the action that asked. */
export function closeAgentSignin(closed = false): void {
  // Closed by its × in the moment it says it is signed in is still signed in.
  const ok = closed || signinAsk.step === 'done' || signinAsk.step === 'already';

  run++;
  const left = ok ? '' : conversation;

  conversation = '';
  attached = null;
  signinAsk.open = false;
  signinAsk.busy = false;
  if (left && !signinAsk.preview) {
    pageIo().then((io) => io.end(left)).catch(() => undefined);
  }
  signinAsk.preview = '';
  settle(ok);
}

/**
 * The gate (setup-status.ts's requireSetup, for 'agent'): true when the action may start its agent - Claude Code is
 * not read signed out, or it was signed in just now - and otherwise the sheet's answer.
 */
export async function requireAgentSignin(health: Json, cli = 'claude'): Promise<boolean> {
  // A page that has not heard the health yet (pressed straight after it loaded) reads it once rather than guess.
  const read = health || (cli === 'claude' ? await devFetch(`${ DEV_API }/system/health`, { timeoutMs: 10_000 }).catch(() => null) : null);

  if (!signinNeeded(read, { cli, signedInAt: agentSignedInAt() })) {
    return true;
  }

  return askAgentSignin();
}

/*
 * `?signin-preview=<step>` draws the sheet in that step for a capture: nothing is read, started or sent, and its
 * buttons only close it. `?signin-preview=chat` instead draws a Claude chat's signed-out line (ChatPane.vue).
 */
export const SIGNIN_PREVIEW = typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('signin-preview') || '');

if (SIGNIN_STEPS.includes(SIGNIN_PREVIEW)) {
  signinAsk.open = true;
  signinAsk.seq++;
  signinAsk.preview = SIGNIN_PREVIEW;
  signinAsk.step = SIGNIN_PREVIEW;
  signinAsk.url = ['url', 'checking', 'refused'].includes(SIGNIN_PREVIEW) ? SIGNIN_PREVIEW_URL : '';
  signinAsk.error = SIGNIN_PREVIEW === 'failed' ? 'Claude Code did not show its sign-in page.' : '';
}
