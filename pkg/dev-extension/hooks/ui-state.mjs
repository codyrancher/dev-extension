// Pure view-model helpers for Live Hooks Phase 2 UI (reviews/phase2-plan-design.md).
//
// Keeps all verbatim copy, H0-H9 Workbench menu states, bar UiBarPill precedence,
// and page failure StatusBar states in one node-testable module with zero Vue/DOM deps.

/** Human-readable display title for a hook (`design.md` §2.2, §4.2). */
export function hookDisplayTitle(hook) {
  if (!hook) {
    return '';
  }
  if (hook.kind === 'nav') {
    return 'Bar and menu';
  }

  return String(hook.title || hook.id || '');
}

/** Failing row copy in the Workbench menu H4 state (`reviews/phase2-plan-design.md` §2). */
export function failingHookRowLabel(hook, status) {
  const title = hookDisplayTitle(hook);

  if (!status) {
    return '';
  }
  if (status.state === 'runtime-error') {
    return `${ title }: an error after it opened`;
  }
  if (hook.kind === 'nav') {
    return 'Bar and menu: the original is showing';
  }
  if (Number(status.showingVersion) > 0) {
    return `${ title }: version ${ status.showingVersion } is showing`;
  }
  if (hook.replaces) {
    return `${ title }: the original is showing`;
  }

  return `${ title }: nothing is showing`;
}

/** Collect all currently failing hooks (failed compile/mount or runtime error) in stable order. */
export function failingHooksOf(state) {
  const hooks = Array.isArray(state?.hooks) ? state.hooks : [];
  const statuses = state?.statuses && typeof state.statuses === 'object' ? state.statuses : {};
  const out = [];

  for (const hook of hooks) {
    if (!hook || hook.enabled === false) {
      continue;
    }
    const st = statuses[hook.id];

    if (st && (st.state === 'failed' || (st.state === 'runtime-error' && !st.dismissed))) {
      out.push({
        id:      hook.id,
        hook,
        status:  st,
        label:   failingHookRowLabel(hook, st),
        pulse:   !st.seenFailure,
      });
    }
  }

  return out;
}

/**
 * Compute the Workbench menu "Hooks" section state (H0-H9) per `reviews/phase2-plan-design.md` §2.
 *
 * `currentPage` is `{ hook, showingOriginal, replaces }` when the current route matches a page hook, else null.
 */
export function hooksMenuView(state = {}, currentPage = null) {
  const hooks = Array.isArray(state.hooks) ? state.hooks : [];
  const enabledCount = hooks.filter((h) => h && h.enabled !== false).length;
  const failing = failingHooksOf(state);

  // H9: Hooks cannot run here (CSP blocked or no compiler).
  if (state.cannotRun === 'csp' || state.cannotRun === 'no-compiler') {
    return {
      code:       'H9',
      showSwitch: false,
      statusLine: {
        state: 'idle',
        text:  state.cannotRun === 'csp'
          ? 'Hooks cannot run on this Rancher: its security policy blocks them.'
          : 'Hooks cannot run on this Rancher: it cannot build pages in the browser.',
      },
      failing: [],
      trail:   null,
    };
  }

  // H7: Off for everyone by an administrator (S-11).
  if (state.clusterEnabled === false) {
    return {
      code:             'H7',
      showSwitch:       false,
      statusLine:       { state: 'idle', text: 'Hooks are off on this Rancher.' },
      showTurnOnForAll: true,
      failing:          [],
      trail:            null,
    };
  }

  // H8: All hooks turned off by an administrator (S-12, Phase 4 data).
  if (state.adminOffBy) {
    return {
      code:       'H8',
      showSwitch: false,
      statusLine: {
        state: 'idle',
        text:  `${ state.adminOffBy } turned your hooks off.`,
        quote: String(state.adminOffReason || ''),
        fix:   'Only an administrator can turn them back on. You can still edit and save them.',
      },
      failing: [],
      trail:   null,
    };
  }

  // H0: No hooks yet.
  if (hooks.length === 0) {
    return {
      code:       'H0',
      showSwitch: false,
      note:       'Change your own pages, bar and menu.',
      failing:    [],
      trail:      null,
    };
  }

  // H6: Off because the last load hung (F-6).
  if (state.tabState === 'off' && state.tabSource === 'hung') {
    return {
      code:       'H6',
      showSwitch: true,
      switchOn:   false,
      statusLine: {
        state: 'warn',
        text:  'The last load stopped while your hooks were starting, so they are off in this tab.',
        fix:   'Turn them on to try again, or open Hooks to find the one that hangs.',
      },
      failing: [],
      trail:   null,
    };
  }

  // H5: Off in this tab (switch or ?dev-hooks=off).
  if (state.tabState === 'off') {
    const fromUrl = state.tabSource === 'query';

    return {
      code:       'H5',
      showSwitch: true,
      switchOn:   false,
      note:       fromUrl
        ? 'Off in this tab, from its address. Your other tabs still run your hooks.'
        : 'Off in this tab only. Your other tabs still run your hooks.',
      failing: [],
      trail:   enabledCount > 0 ? { kind: 'text', text: `${ enabledCount } on` } : null,
    };
  }

  // H4: One or more hooks failing.
  if (failing.length > 0) {
    return {
      code:       'H4',
      showSwitch: true,
      switchOn:   true,
      failing:    failing.slice(0, 3),
      totalFailing: failing.length,
      trail:      { kind: 'badge', tone: 'error', text: `${ failing.length } failing` },
    };
  }

  // H3: Showing the original in this tab (P-9).
  if (currentPage?.hook && currentPage.showingOriginal) {
    return {
      code:         'H3',
      showSwitch:   true,
      switchOn:     true,
      showYourPage: true,
      pageHook:     currentPage.hook,
      failing:      [],
      trail:        { kind: 'text', text: `${ enabledCount } on` },
    };
  }

  // H2: On a page a hook draws.
  if (currentPage?.hook) {
    return {
      code:             'H2',
      showSwitch:       true,
      switchOn:         true,
      showEditThisPage: true,
      showOriginalPage: Boolean(currentPage.replaces),
      pageHook:         currentPage.hook,
      failing:          [],
      trail:            { kind: 'text', text: `${ enabledCount } on` },
    };
  }

  // H1: Hooks on, nothing wrong.
  return {
    code:       'H1',
    showSwitch: true,
    switchOn:   true,
    failing:    [],
    trail:      { kind: 'text', text: `${ enabledCount } on` },
  };
}

/**
 * Compute the bar UiBarPill props following the 9-row precedence table in `reviews/phase2-plan-design.md` §3.1.
 * Returns `null` when no pill should be shown (0 hooks or normal non-custom page).
 */
export function hooksBarPillView(state = {}, currentPage = null) {
  const hooks = Array.isArray(state.hooks) ? state.hooks : [];

  if (hooks.length === 0) {
    return null;
  }

  const failing = failingHooksOf(state);

  // 1. Failing (>= 1 hook)
  if (failing.length > 0 && state.tabState !== 'off' && state.clusterEnabled !== false && !state.cannotRun && !state.adminOffBy) {
    const n = failing.length;

    return {
      icon:       'icon-code',
      label:      n === 1 ? '1 hook failing' : `${ n } hooks failing`,
      shortLabel: `${ n } failing`,
      tone:       'error',
      pulse:      failing.some((f) => f.pulse),
      hint:       'Opens the Workbench menu at your hooks.',
    };
  }

  // 2. Last load hung (F-6)
  if (state.tabState === 'off' && state.tabSource === 'hung') {
    return {
      icon:       'icon-code',
      label:      'Hooks off',
      shortLabel: 'Hooks off',
      tone:       'attention',
      pulse:      !state.seenHung,
      hint:       'Your hooks are off in this tab because the last load stopped while they were starting. Opens the Workbench menu to turn them back on.',
    };
  }

  // 3. Off in this tab (switch / ?dev-hooks=off)
  if (state.tabState === 'off') {
    return {
      icon:       'icon-code',
      label:      'Hooks off',
      shortLabel: 'Hooks off',
      tone:       '',
      pulse:      false,
      hint:       'Your hooks are off in this tab. Opens the Workbench menu to turn them on.',
    };
  }

  // 4. Off for everyone (S-11)
  if (state.clusterEnabled === false) {
    return {
      icon:       'icon-code',
      label:      'Hooks off',
      shortLabel: 'Hooks off',
      tone:       'idle',
      pulse:      false,
      hint:       'An administrator turned hooks off on this Rancher. Opens the Workbench menu.',
    };
  }

  // 5. All off by admin (S-12, Phase 4)
  if (state.adminOffBy) {
    return {
      icon:       'icon-code',
      label:      'Hooks off',
      shortLabel: 'Hooks off',
      tone:       'idle',
      pulse:      false,
      hint:       `${ state.adminOffBy } turned your hooks off. Opens the Workbench menu.`,
    };
  }

  // 6. Cannot run (F-7)
  if (state.cannotRun === 'csp' || state.cannotRun === 'no-compiler') {
    return {
      icon:       'icon-code',
      label:      'Hooks off',
      shortLabel: 'Hooks off',
      tone:       'idle',
      pulse:      false,
      hint:       'Hooks cannot run on this Rancher. Opens the Workbench menu.',
    };
  }

  // 7. Showing original of replaced page (P-9)
  if (currentPage?.hook && currentPage.showingOriginal) {
    return {
      icon:       'icon-code',
      label:      'Original page',
      shortLabel: 'Original',
      tone:       '',
      pulse:      false,
      hint:       'Showing Workbench\'s original page in this tab. Opens the Workbench menu to show yours.',
    };
  }

  // 8. On a custom page, working
  if (currentPage?.hook) {
    return {
      icon:       'icon-code',
      label:      'Custom page',
      shortLabel: 'Custom',
      tone:       '',
      pulse:      false,
      hint:       currentPage.replaces
        ? 'This page is your hook. Opens the Workbench menu to edit it or show the original.'
        : 'This page is your hook. Opens the Workbench menu to edit it.',
    };
  }

  // 9. Anything else
  return null;
}

/**
 * Compute the page failure StatusBar view model (`reviews/phase2-plan-design.md` §3.2).
 * Returns `null` when the current page hook has no failure or dismissed runtime error.
 */
export function hookFailureBarView(hook, status) {
  if (!hook || !status) {
    return null;
  }
  const title = hookDisplayTitle(hook);
  const replaces = Boolean(hook.replaces);

  if (status.state === 'runtime-error') {
    if (status.dismissed) {
      return null;
    }

    return {
      state:   'warn',
      message: `Your ${ title } page hit an error.`,
      quote:   String(status.runtimeError || status.error || ''),
      options: [
        { id: 'edit-agent', label: 'Edit with your agent' },
        { id: 'dismiss', label: 'Dismiss' },
      ],
    };
  }

  if (status.state !== 'failed') {
    return null;
  }

  // Needs a newer hook API (U-4)
  if (status.apiVersionMismatch) {
    const req = Number(status.requiredApiVersion || 2);

    return {
      state:   'error',
      message: replaces
        ? `Your ${ title } page needs hook API ${ req }, and this Workbench has 1, so the original is showing.`
        : `Your ${ title } page needs hook API ${ req }, and this Workbench has 1, so there is nothing to show here.`,
      quote:   '',
      options: [
        { id: 'edit-agent', label: 'Edit with your agent' },
        { id: 'disable', label: 'Turn it off' },
      ],
    };
  }

  // Newest failed, older version showing
  if (Number(status.showingVersion) > 0) {
    const n = Number(status.version || hook.version || 1);
    const m = Number(status.showingVersion);
    const options = [
      { id: 'edit-agent', label: 'Edit with your agent' },
      { id: 'restore', label: `Make version ${ m } current`, version: m },
    ];

    if (replaces) {
      options.push({ id: 'show-original', label: 'Show the original page' });
    }
    options.push({ id: 'disable', label: 'Turn it off' });

    return {
      state:   'error',
      message: `Your ${ title } page failed at version ${ n }, so version ${ m } is showing.`,
      quote:   String(status.error || ''),
      options,
    };
  }

  // No version works
  return {
    state:   'error',
    message: replaces
      ? `Your ${ title } page failed, so the original is showing.`
      : `Your ${ title } page failed, so there is nothing to show here.`,
    quote:   String(status.error || ''),
    options: [
      { id: 'edit-agent', label: 'Edit with your agent' },
      { id: 'disable', label: 'Turn it off' },
    ],
  };
}

/** Update UiToast copy after a live redraw (`reviews/phase2-plan-design.md` §3.3). */
export function hookUpdateToastMessage(hook) {
  if (!hook) {
    return '';
  }
  const version = Number(hook.version || 1);

  if (hook.kind === 'nav') {
    return `Your bar and menu were updated to version ${ version }.`;
  }

  return `${ hookDisplayTitle(hook) } was updated to version ${ version }.`;
}
