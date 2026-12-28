// The chord that opens the agent, from anywhere in Rancher.
//
// This bundle is a UIPlugin, so index.ts runs on every page load of the whole dashboard - the
// Studio's screens, Rancher's own, a cluster's Workloads list. That is already a global hook,
// and it is the only one needed: a keydown listener on the document, and a panel appended to
// the body. There is no slot to claim and nothing to register with, which is the point - the
// header's single NavHeaderRight slot is the mechanism this product deliberately gave up, since
// the last extension to claim it silently wins.
//
// ---------------------------------------------------------------------------
// Who this is offered to (multi-user phase 3, design review 5.1): anyone whose GET /me answers a record, which is
// everyone with an agent of their own, in its own pod and its own namespace, acting with their own access. Anyone else
// gets nothing: no disabled button, no refusal, no hint that a chord is there. A control that only ever says no is noise.
//
// Until phase 3 this was administrators only, because every pane ran as one cluster-admin account in `dev-agents`, and
// exec there was a one-keystroke escalation for anyone else. A person's own pod runs as their own account.
// ---------------------------------------------------------------------------
import { createApp } from 'vue';
import AgentPanel from './components/AgentPanel.vue';
import { readDrawerState } from './drawer';
import { startAgentSession } from './agent';
import { writeDraft } from './page-memory.mjs';
import { localOwnerFrom } from './local-scope.mjs';
import { dashboardApp, dashboardStore, whenDashboardStore } from './dashboard-app';
import { listenFirstStepsAsk } from './first-steps-ask';
import { removalState } from './install-remove';
import { watchPageParts } from './page-parts';
import { readMe, meNow } from './api';
import { requireSetup } from './setup-status';

/** Whether GET /me answers a record. api.ts keeps the answer; a copy here missed the record setup made in the same tab. */
async function hasRecord(): Promise<boolean> {
  return !!(await readMe().catch(() => null))?.owner;
}

/**
 * Put the drawer back the way this browser left it.
 *
 * Only when it was open: a person who closed it gets nothing built and no request made, which is every page load for
 * everybody who does not use this. It waits for the dashboard's app, then for GET /me, not for the schemas.
 */
let stopWaitingForApp: (() => void) | null = null;

function restoreDrawer(): void {
  if (!readDrawerState().open) {
    return;
  }

  stopWaitingForApp = whenDashboardStore(() => {
    stopWaitingForApp = null;
    hasRecord().then((ok) => {
      // The panel reads the stored state itself when it mounts, so building it is the whole of reopening it.
      if (ok) {
        panelInstance();
      }
    });
  });
}

/**
 * `event.code`, not `event.key`.
 *
 * Shift and a backtick produce `~` on a US layout and something else again elsewhere, so the
 * character the browser reports is not the key the chord is named after. `Backquote` is the
 * physical key, which is what "ctrl+shift+`" means to the person pressing it.
 */
const CHORD_CODE = 'Backquote';

/** Where the panel is mounted. Identified so a second bundle load finds it instead of stacking. */
const HOST_ID = 'extension-studio-agent-overlay';

let panel: any = null;
let listening = false;

/**
 * Whether this keystroke is somebody typing rather than asking for the panel.
 *
 * The panel itself is exempt, and that exemption is the whole reason this is not a one-line
 * check. xterm's input is a textarea, so once the panel is open every keystroke in it looks like
 * typing - and the chord that opens the panel is also the chord that closes it. Without this,
 * the panel could be opened and never closed from the keyboard.
 */
function isTyping(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement | null;

  if (!target || document.getElementById(HOST_ID)?.contains(target)) {
    return false;
  }

  return /^(input|textarea|select)$/i.test(target.tagName) || target.isContentEditable;
}

/** The panel, made the first time it is wanted, so someone GET /me answers no record never builds one. */
function panelInstance(): any {
  if (panel) {
    return panel;
  }

  const host = document.createElement('div');

  host.id = HOST_ID;
  /*
   * `dev-root` is how this product's CSS says "ours", and the panel needs it as much as the
   * pages do - more, since the drawer is most of what anybody touches on a phone.
   *
   * It is easy to miss from here: the pages wear the class in a template, this mounts on a bare
   * div appended to `document.body`, and design/mobile.css scopes every one of its rules under
   * `.dev-root` so as not to restyle the rest of Rancher. The drawer sat outside all of them -
   * so the phone pass landed on the pages and not on the chat, which is the one surface it was
   * written for. `dev-overlay` alongside it marks the rules that are the panel's own.
   */
  host.className = 'dev-root dev-overlay';
  document.body.appendChild(host);

  // Its own Vue app rather than a component slotted into the dashboard's, because there is no
  // slot to put it in.
  const app = createApp(AgentPanel);

  adoptDashboardContext(app);
  panel = app.mount(host);

  return panel;
}

/**
 * Give this app the dashboard's own component context.
 *
 * The panel renders `@shell/components/Tabbed`, and a shell component expects to be inside the
 * dashboard's app rather than beside it: `t()` is a global property the i18n plugin installs at
 * boot, `v-clean-tooltip` is a directive installed at the same time, and Vuex reaches a
 * component through a provide rather than through a prop. An app made with `createApp` has none
 * of that, and the failures are at render time, in a drawer, on somebody else's page.
 *
 * Rebuilding it - installing the shell's plugins, components and directives into this app -
 * would be a second copy of the dashboard's boot sequence running in front of a page that has
 * already finished it, and it would need keeping in step with that sequence for ever. Copying
 * the context that is already there cannot drift. The cost is `_context`, which is Vue's
 * internal name for it.
 *
 * The global properties are copied as descriptors rather than as values, because `$route` is
 * defined as a getter: assigning it would freeze whichever page the drawer was first opened on
 * into every shell component inside it, for the life of the tab.
 */
function adoptDashboardContext(app: any): void {
  const host = dashboardApp();

  if (!host) {
    return;
  }

  Object.assign(app._context.components, host._context.components);
  Object.assign(app._context.directives, host._context.directives);
  Object.assign(app._context.provides, host._context.provides);
  Object.defineProperties(
    app.config.globalProperties,
    Object.getOwnPropertyDescriptors(host.config.globalProperties),
  );
}

function onKeyDown(event: KeyboardEvent): void {
  if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || event.code !== CHORD_CODE) {
    return;
  }

  // Opening mints the person's Rancher token again, which a removal has deleted or is about to: during one and after it, no.
  if (isTyping(event) || (meNow.known && !meNow.record) || removalState.active) {
    return;
  }

  event.preventDefault();
  hasRecord().then((ok) => {
    if (ok) {
      panelInstance().toggle();
    }
  });
}

/**
 * Open the panel, and put one conversation on top of it.
 *
 * The chord toggles; this does not. It is for a page that has just put something into a
 * conversation and wants the person to see it happen, and a toggle there would close the panel
 * for anyone who already had it open.
 *
 * The id is a request rather than an instruction: the panel lists the conversations it owns
 * (see panelSessions), and one it has not caught up with yet is selected on its next refresh.
 */
export async function openAgentPanel(session = ''): Promise<void> {
  const instance = panelInstance();
  // On a phone the conversation opens in its dialog over the drawer, and a drawer opened for it alone goes with it.
  const wasOpen = !!instance.open;

  instance.setOpen?.(true);
  await instance.refresh?.().catch?.(() => {});

  if (session) {
    instance.openAsked?.(session, { wasOpen });
  }
}

/**
 * The panel open on its Assistant tab (spec step 1): where the person asks what to work on - the Workbench's
 * Suggested work. `intent` picks what they want ('develop', 'review', 'attention'); '' keeps their last.
 */
export async function openAssistant(intent = ''): Promise<void> {
  panelInstance().showAssistant?.(intent);
}

/** Open the panel, or close it when it is open: Dev's header's Ask Dev, as the chord does. */
export function toggleAgentPanel(): void {
  panelInstance().toggle?.();
}

/**
 * A new conversation in the panel with `prompt` waiting in its box, unsent: the cursor is in the
 * box (the panel's `show`), so Enter sends it and anything else edits it first. The prompt is the
 * conversation's draft (page-memory.mjs) before its chat is drawn, which is where the chat reads
 * its box from. `from` names it, as startAgentSession's does. `typing` when the prompt is words for
 * the person to finish: the box then takes the cursor on a touch screen too, its caret at the end.
 * Answers the conversation's id.
 */
export async function startAgentConversationWith(prompt: string, from = '', { typing = false }: { typing?: boolean } = {}): Promise<string> {
  const instance = panelInstance();
  const wasOpen = !!instance.open;

  if (!instance.open) {
    instance.setOpen?.(true, { restored: false });
  }
  const id = await startAgentSession('panel', from);

  writeDraft(id, prompt);
  instance.setOpen?.(true);
  await instance.refresh?.().catch?.(() => {});
  instance.openAsked?.(id, { wasOpen, focus: true, typing });

  return id;
}

/**
 * Gate on the coding agent being set up, then open a new conversation in the panel with `prompt`
 * waiting in its box (`typing` as startAgentConversationWith's). Returns null when the person cancels setup.
 */
export async function promptAgentWith(prompt: string, from: string, why: string, { typing = false }: { typing?: boolean } = {}): Promise<string | null> {
  if (!await requireSetup(['agent'], why)) {
    return null;
  }

  return startAgentConversationWith(prompt, from, { typing });
}

/**
 * Listen for the chord, and hand back the way to stop.
 *
 * Guarded against a second call: a bundle evaluated twice would otherwise leave two listeners on
 * the document, and the chord would open the panel and immediately close it again.
 */
export function registerAgentOverlay(): () => void {
  if (listening) {
    return () => {};
  }

  listening = true;
  // Before any part of the page is read: this runs on every page Workbench loads on.
  watchPageParts();
  // Before anything reads what this browser kept: whose it is, which two people sharing a browser must not share.
  localOwnerFrom(() => dashboardStore()?.getters?.['auth/principalId'] || '');
  window.addEventListener('keydown', onKeyDown);
  restoreDrawer();
  // First steps' third row is done by the first message sent here, on whatever page (onboarding P4).
  const stopAsk = listenFirstStepsAsk();

  return () => {
    stopAsk();
    stopWaitingForApp?.();
    stopWaitingForApp = null;

    window.removeEventListener('keydown', onKeyDown);
    listening = false;
    panel = null;
    document.getElementById(HOST_ID)?.remove();
  };
}

/**
 * Rebuild the overlay when the dev server replaces this module.
 *
 * The panel is its own Vue app, mounted once into `document.body` the first time somebody opens
 * it. Vue's own hot reload replaces a component's definition wherever it is rendered, but this
 * module is plain TypeScript: nothing accepts an update for it, so the listener registered at
 * load and the app mounted from it both survive a recompile holding the previous code. The
 * symptom is a change that is definitely compiled and definitely not on screen, and the usual
 * conclusion is that the dev server is broken when it is doing exactly what it was asked.
 *
 * So: tear the overlay down before the replacement arrives, and register the new one after.
 * Only in development - `import.meta.webpackHot` is undefined in a built bundle, which is why
 * this is guarded rather than compiled out.
 */
const hot = (import.meta as any)?.webpackHot;

if (hot) {
  hot.accept();

  hot.dispose(() => {
    stopWaitingForApp?.();
    stopWaitingForApp = null;

    window.removeEventListener('keydown', onKeyDown);
    listening = false;
    panel = null;
    document.getElementById(HOST_ID)?.remove();

    // Whatever this panel had reserved of Rancher's layout goes back with it. The replacement
    // sets it again from its own state; leaving it would strand a gap the new panel does not
    // know it owns.
    document.getElementById('mc-agent-reservation')?.remove();
  });
}
