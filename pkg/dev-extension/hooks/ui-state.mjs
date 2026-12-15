// Pure view-model helpers for Live Hooks Phase 2 UI (reviews/phase2-plan-design.md).
//
// Keeps all verbatim copy, H0-H9 Workbench menu states, bar UiBarPill precedence,
// and page failure StatusBar states in one node-testable module with zero Vue/DOM deps.

import { toolStarterYaml } from './tool-yaml.mjs';
import { getChatHookTemplate } from './chat-templates.mjs';

export const CHAT_HOOK_SIGIL_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const CHAT_HOOK_CONTEXT_MAX_BYTES = 4096;
export const CHAT_HOOK_CONTEXT_BUDGET_BYTES = 16 * 1024;
export const HOOK_SKILL_MAX_BYTES = 16 * 1024;

/** Measure exact UTF-8 byte length of a string in both browser and Node runtimes. */
export function utf8ByteLength(text) {
  const s = String(text ?? '');

  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(s).length;
  }
  if (typeof Buffer === 'function') {
    return Buffer.byteLength(s, 'utf8');
  }

  return unescape(encodeURIComponent(s)).length;
}

/** Format a byte count in KiB with one decimal place (e.g. `1.2`, `0`). */
export function formatContextKiB(bytes) {
  const n = Math.max(0, Number(bytes) || 0);

  if (n === 0) {
    return '0';
  }
  const kib = n / 1024;

  return kib.toFixed(1).replace(/\.0$/, '');
}

/** Human-readable kind label for `/hooks`, `HookEditPage`, and `PersonSheet`. */
export function hookKindLabel(kind) {
  switch (String(kind || '')) {
    case 'chat':
      return 'Chat block';
    case 'nav':
      return 'Bar and menu';
    case 'module':
      return 'Shared code';
    case 'tool':
      return 'Tool';
    case 'page':
      return 'Page';
    case 'widget':
      return 'Widget';
    default:
      return String(kind || '');
  }
}

/** Format a `chat` hook sigil chip (`workbench:<sigil>`). */
export function chatHookSigilChip(sigil) {
  const clean = String(sigil || '').trim();

  return clean ? `workbench:${ clean }` : '';
}

/** Format a `chat` hook's `injectContext` setting for `/hooks` row metadata (`design.md` §2.1). */
export function chatHookInjectLabel(injectContext) {
  return injectContext === 'manual' ? 'Manual only' : 'Shared with agents';
}

/** Short `Agents` fact label for `HookEditPage` (`design.md` §3.1). */
export function chatHookAgentsFact(injectContext) {
  return injectContext === 'manual' ? 'Manual' : 'Shared';
}

/** Group a user's hooks into UI sections (`nav`, `pages`, `widgets`, `chat`, `tools`, `modules`). */
export function groupHooksBySection(hooks) {
  const list = Array.isArray(hooks) ? hooks : [];
  const grouped = {
    nav:     null,
    pages:   [],
    widgets: [],
    chat:    [],
    tools:   [],
    modules: [],
  };

  for (const h of list) {
    if (!h || typeof h !== 'object') {
      continue;
    }
    if (h.kind === 'nav') {
      grouped.nav = h;
    } else if (h.kind === 'widget') {
      grouped.widgets.push(h);
    } else if (h.kind === 'chat') {
      grouped.chat.push(h);
    } else if (h.kind === 'tool') {
      grouped.tools.push(h);
    } else if (h.kind === 'module') {
      grouped.modules.push(h);
    } else if (h.kind === 'page') {
      grouped.pages.push(h);
    }
  }

  return grouped;
}

/** Return concise agent-sharing metadata tags for any hook kind (`HooksPage.vue`). */
export function hookAgentMetaParts(hook) {
  if (!hook || typeof hook !== 'object') {
    return [];
  }
  const hasContext = Boolean(String(hook.context || '').trim());
  const hasSkill = Boolean(String(hook.skill || '').trim());

  if (hook.kind !== 'chat' && !hasContext && !hasSkill) {
    return [];
  }
  const parts = [chatHookInjectLabel(hook.injectContext)];

  if (hasSkill) {
    parts.push('Skill');
  }

  return parts;
}

/**
 * Compute per-hook (4 KiB), optional skill (16 KiB), and combined (16 KiB) agent-instruction
 * budget readouts for `HookEditPage.vue` / `HookAgentInstructions.vue`.
 */
export function chatContextBudgetStatus({
  context = '',
  skill = '',
  totalBytes = 0,
  budgetBytes = CHAT_HOOK_CONTEXT_BUDGET_BYTES,
  maxHookBytes = CHAT_HOOK_CONTEXT_MAX_BYTES,
  maxSkillBytes = HOOK_SKILL_MAX_BYTES,
} = {}) {
  const hookBytes = utf8ByteLength(context);
  const skillBytes = utf8ByteLength(skill);
  const total = Math.max(0, Number(totalBytes) || 0);
  const budget = Math.max(1, Number(budgetBytes) || CHAT_HOOK_CONTEXT_BUDGET_BYTES);
  const maxHook = Math.max(1, Number(maxHookBytes) || CHAT_HOOK_CONTEXT_MAX_BYTES);
  const maxSkill = Math.max(1, Number(maxSkillBytes) || HOOK_SKILL_MAX_BYTES);
  const overHookLimit = hookBytes > maxHook;
  const overSkillLimit = skillBytes > maxSkill;
  const overTotalBudget = total > budget;
  const maxHookKiB = formatContextKiB(maxHook);
  const maxSkillKiB = formatContextKiB(maxSkill);
  const budgetKiB = formatContextKiB(budget);
  const hookKiB = formatContextKiB(hookBytes);
  const skillKiB = formatContextKiB(skillBytes);
  const totalKiB = formatContextKiB(total);

  return {
    hookBytes,
    maxHookBytes:     maxHook,
    overHookLimit,
    skillBytes,
    maxSkillBytes:    maxSkill,
    overSkillLimit,
    totalBytes:       total,
    budgetBytes:      budget,
    overTotalBudget,
    summaryText:      `${ hookKiB } KiB / ${ maxHookKiB } KiB · All hooks: ${ totalKiB } / ${ budgetKiB } KiB`,
    hookErrorText:    overHookLimit
      ? `Over the ${ maxHookKiB } KiB limit for one hook. Trim these instructions to save.`
      : '',
    totalWarnText:    overTotalBudget
      ? `All active hooks together use ${ totalKiB } KiB of the ${ budgetKiB } KiB limit. Agents will see a short list until you trim them.`
      : '',
    skillSummaryText: `${ skillKiB } KiB / ${ maxSkillKiB } KiB`,
    skillErrorText:   overSkillLimit
      ? `Over the ${ maxSkillKiB } KiB limit for one skill. Trim these instructions to save.`
      : '',
  };
}

/**
 * Budget warning notice for `/hooks` (`HooksPage.vue`, `plan.md` §3, `design.md` §2.1)
 * driven by `GET /me/hooks/context`.
 */
export function chatContextBudgetNotice(ctx) {
  if (!ctx || typeof ctx !== 'object') {
    return { warn: false, text: '' };
  }
  const budget = Number(ctx.budget) || CHAT_HOOK_CONTEXT_BUDGET_BYTES;
  const over = Boolean(ctx.truncated) || (Number(ctx.bytes) > budget);

  if (!over) {
    return { warn: false, text: '' };
  }

  return {
    warn: true,
    text: 'Your active hooks use more than 16 KiB of agent instructions. Agents only see a short list until you trim them or turn off automatic sharing on some hooks.',
  };
}

/** Return the full starter metadata bundle for a `kind: 'chat'` template. */
export function chatHookStarter(templateId = 'basic-card') {
  const tpl = getChatHookTemplate(templateId);

  return {
    id:          tpl.id,
    source:      tpl.source,
    sigil:       tpl.defaultSigil,
    title:       tpl.defaultTitle,
    description: tpl.defaultDescription,
    context:     tpl.defaultContext,
    skill:       tpl.defaultSkill || '',
    sampleArgs:  tpl.sampleArgs,
  };
}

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
export function hooksMenuView(state = {}, currentPage = null, opts = {}) {
  const hooks = Array.isArray(state.hooks) ? state.hooks : [];
  const enabledCount = hooks.filter((h) => h && h.enabled !== false && !h.adminDisabled).length;
  const failing = failingHooksOf(state);
  const isAdmin = opts.admin !== undefined ? Boolean(opts.admin) : state.isAdmin !== false;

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
      statusLine:       {
        state: 'idle',
        text:  isAdmin ? 'Hooks are off on this Rancher.' : 'An administrator turned hooks off on this Rancher.',
      },
      showTurnOnForAll: isAdmin,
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
  if (currentPage?.hook && !currentPage.hook.adminDisabled && currentPage.showingOriginal) {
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
  if (currentPage?.hook && !currentPage.hook.adminDisabled) {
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
  if (currentPage?.hook && !currentPage.hook.adminDisabled && currentPage.showingOriginal) {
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
  if (currentPage?.hook && !currentPage.hook.adminDisabled) {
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
 * Compute the page failure StatusBar view model (`reviews/phase3-plan-design.md` §3, `design.md` §7.1).
 * Primary face is **Edit** (`/hooks/<id>`) with **Edit with your agent** in the caret; keeps
 * **Fix with your agent** as the primary face for `U-5` upgrade-broken hooks.
 * Returns `null` when the current page hook has no failure or dismissed runtime error.
 */
export function hookFailureBarView(hook, status, adminOff = null) {
  if (!hook) {
    return null;
  }
  const title = hookDisplayTitle(hook);
  const replaces = Boolean(hook.replaces);

  // Off by an administrator (S-12, design.md §7.1): idle bar with quoted reason and single Edit button.
  if (hook.adminDisabled || adminOff?.by) {
    const adminBy = String((hook.adminDisabled ? hook.adminDisabledBy : adminOff?.by) || 'An administrator');
    const quote = String((hook.adminDisabled ? hook.adminDisabledReason : adminOff?.reason) || '');

    return {
      state:     'idle',
      faceId:    'edit',
      faceLabel: 'Edit',
      message:   replaces
        ? `${ adminBy } turned your ${ title } page off, so the original is showing. Only an administrator can turn it back on.`
        : `${ adminBy } turned your ${ title } page off. Only an administrator can turn it back on.`,
      quote,
      options:   [{ id: 'edit', label: 'Edit' }],
    };
  }

  if (!status) {
    return null;
  }

  if (status.state === 'runtime-error') {
    if (status.dismissed) {
      return null;
    }

    return {
      state:     'warn',
      faceId:    'edit',
      faceLabel: 'Edit',
      message:   `Your ${ title } page hit an error.`,
      quote:     String(status.runtimeError || status.error || ''),
      options:   [
        { id: 'edit', label: 'Edit' },
        { id: 'edit-agent', label: 'Edit with your agent' },
        { id: 'dismiss', label: 'Dismiss' },
      ],
    };
  }

  if (status.state !== 'failed') {
    return null;
  }

  // Upgrade-broken unstable module (U-5): primary face stays "Fix with your agent".
  if (status.reason === 'unstable-removed') {
    const ver = status.workbenchVersion ? ` ${ status.workbenchVersion }` : '';

    return {
      state:     'error',
      faceId:    'edit-agent',
      faceLabel: 'Fix with your agent',
      message:   replaces
        ? `Your ${ title } page stopped working with Workbench${ ver }. It used a module that release removed, so the original is showing.`
        : `Your ${ title } page stopped working with Workbench${ ver }. It used a module that release removed, so there is nothing to show here.`,
      quote:     String(status.error || ''),
      options:   [
        { id: 'edit-agent', label: 'Fix with your agent' },
        { id: 'edit', label: 'Edit' },
        { id: 'disable', label: 'Turn it off' },
      ],
    };
  }

  // Needs a newer hook API (U-4)
  if (status.apiVersionMismatch) {
    const req = Number(status.requiredApiVersion || 2);

    return {
      state:     'error',
      faceId:    'edit',
      faceLabel: 'Edit',
      message:   replaces
        ? `Your ${ title } page needs hook API ${ req }, and this Workbench has 1, so the original is showing.`
        : `Your ${ title } page needs hook API ${ req }, and this Workbench has 1, so there is nothing to show here.`,
      quote:     '',
      options:   [
        { id: 'edit', label: 'Edit' },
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
      { id: 'edit', label: 'Edit' },
      { id: 'edit-agent', label: 'Edit with your agent' },
      { id: 'restore', label: `Make version ${ m } current`, version: m },
    ];

    if (replaces) {
      options.push({ id: 'show-original', label: 'Show the original page' });
    }
    options.push({ id: 'disable', label: 'Turn it off' });

    return {
      state:     'error',
      faceId:    'edit',
      faceLabel: 'Edit',
      message:   `Your ${ title } page failed at version ${ n }, so version ${ m } is showing.`,
      quote:     String(status.error || ''),
      options,
    };
  }

  // No version works
  return {
    state:     'error',
    faceId:    'edit',
    faceLabel: 'Edit',
    message:   replaces
      ? `Your ${ title } page failed, so the original is showing.`
      : `Your ${ title } page failed, so there is nothing to show here.`,
    quote:     String(status.error || ''),
    options:   [
      { id: 'edit', label: 'Edit' },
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

/** Format `savedBy` metadata (`editor | agent | cli | restore`) for `HookVersionsModal` (`design.md` §3.5). */
export function formatHookSavedBy(savedBy) {
  return savedBy === 'agent' ? 'Your agent' : 'You';
}

/**
 * Kind-specific delete confirmation copy (`reviews/phase3-plan-design.md` §1, `design.md` §3.6).
 * Returns `{ title, message, confirmLabel }` for `UiDialog` (`danger`, zero Cancel button per N4).
 */
export function hookDeleteCopy(hook, { dependents = [], inBar = false, runningWorkspaces = [] } = {}) {
  if (!hook) {
    return { title: 'Delete hook?', message: 'Deletes it and its versions.', confirmLabel: 'Delete' };
  }
  const title = hookDisplayTitle(hook);

  if (hook.kind === 'widget') {
    return {
      title:        `Delete your ${ title } widget?`,
      message:      `Deletes ${ title } and its versions. Any My Work layout entry referencing it will show as missing until removed.`,
      confirmLabel: 'Delete',
    };
  }
  if (hook.kind === 'chat') {
    const sigil = String(hook.sigil || hook.id || '').trim();
    const fence = sigil ? `workbench:${ sigil }` : 'this block';

    return {
      title:        `Delete ${ title }?`,
      message:      `Deletes ${ title } and its versions. Older messages that used ${ fence } will show as plain code blocks.`,
      confirmLabel: 'Delete',
    };
  }
  if (hook.kind === 'tool') {
    const running = Array.isArray(runningWorkspaces) ? runningWorkspaces.filter(Boolean) : [];
    let suffix = '';

    if (hook.scope === 'personal') {
      if (running.length > 0) {
        suffix = ' The running personal instance stops now.';
      }
    } else if (running.length === 1) {
      suffix = ` The one running for ${ running[0] } stops now.`;
    } else if (running.length > 1) {
      suffix = ` The ${ running.length } running for ${ running.join(', ') } stop now.`;
    }

    return {
      title:        `Delete your ${ title } tool?`,
      message:      `Deletes it and its versions.${ suffix }`,
      confirmLabel: 'Delete',
    };
  }
  if (hook.kind === 'nav') {
    return {
      title:        'Delete your bar and menu changes?',
      message:      'The bar and the menu go back to how Workbench ships them, in all your tabs.',
      confirmLabel: 'Delete',
    };
  }
  if (hook.kind === 'module') {
    const deps = Array.isArray(dependents) ? dependents.filter(Boolean) : [];

    if (deps.length === 1) {
      return {
        title:        `Delete ${ hook.id }?`,
        message:      `${ deps[0] } uses it, and fails until you change it.`,
        confirmLabel: 'Delete anyway',
      };
    }
    if (deps.length > 1) {
      return {
        title:        `Delete ${ hook.id }?`,
        message:      `${ deps.join(', ') } use it, and fail until you change them.`,
        confirmLabel: 'Delete anyway',
      };
    }

    return {
      title:        `Delete ${ hook.id }?`,
      message:      'Deletes it and its versions.',
      confirmLabel: 'Delete',
    };
  }
  if (hook.replaces) {
    return {
      title:        `Delete your ${ title } page?`,
      message:      `Deletes it and its versions. Workbench's original ${ title } shows in all your tabs from now on.`,
      confirmLabel: 'Delete',
    };
  }
  const pathText = hook.path ? `/${ hook.path }` : '/';

  return {
    title:        `Delete your ${ title } page?`,
    message:      inBar
      ? `Deletes it, its versions and its entry in your bar. ${ pathText } shows nothing from now on.`
      : `Deletes it and its versions. ${ pathText } shows nothing from now on.`,
    confirmLabel: 'Delete',
  };
}

/**
 * Compute a simple line-by-line unified diff text between `currentSource` and `selectedSource`
 * for `HookVersionsModal` (`design.md` §3.5).
 */
export function hookVersionDiffText(currentSource, selectedSource) {
  const cur = String(currentSource ?? '').split('\n');
  const sel = String(selectedSource ?? '').split('\n');

  if (cur.join('\n') === sel.join('\n')) {
    return 'No differences from the current version.';
  }
  const out = [];
  const max = Math.max(cur.length, sel.length);

  for (let i = 0; i < max; i++) {
    const a = cur[i];
    const b = sel[i];

    if (a === b) {
      out.push(`  ${ a }`);
    } else {
      if (a !== undefined) {
        out.push(`- ${ a }`);
      }
      if (b !== undefined) {
        out.push(`+ ${ b }`);
      }
    }
  }

  return out.join('\n');
}

/**
 * Generate a `W-10` starter template for a new hook.
 * - Page replacing a stock page defaults to `"parts"` (imports only `vue` and `@workbench/hooks`, NOT unstable).
 * - Page copying a stock page (`"stock-copy"`) includes `@workbench/hooks/unstable/<path>` (marked Unstable).
 * - New page imports only `vue` and `@workbench/hooks`.
 * - Shared code (`module`) exports a helper function.
 */
export function hookStarterTemplate(arg1 = {}, templateIdArg = '') {
  if (typeof arg1 === 'string') {
    if (arg1 === 'chat') {
      return chatHookStarter(templateIdArg || 'basic-card');
    }
    arg1 = { kind: arg1 };
  }
  const {
    kind = 'page',
    id = 'custom-page',
    title = 'Custom Page',
    path = 'custom-page',
    replaces = false,
    startFrom = 'parts',
    stockSource = '',
    templateId = '',
  } = arg1 || {};

  if (kind === 'chat') {
    return getChatHookTemplate(templateId || startFrom || 'basic-card').source;
  }
  if (kind === 'tool') {
    return toolStarterYaml({ name: id, label: title });
  }
  if (kind === 'nav') {
    return [
      'kind: nav',
      'apiVersion: 1',
      'bar:',
      '  - id: my-work',
      '  - id: workspaces',
      '  - id: tools',
      '  - id: automations',
      '  - id: notes',
      '  - id: settings',
      'menu:',
      '  - id: home',
      '  - id: hooks',
      '  - id: live',
      '  - id: back-to-rancher',
      '',
    ].join('\n');
  }
  if (kind === 'widget') {
    return [
      '<template>',
      '  <Stack gap="2">',
      `    <UiText weight="semibold">${ title }</UiText>`,
      '    <UiText size="sm" tone="muted">Custom My Work widget.</UiText>',
      '  </Stack>',
      '</template>',
      '',
      '<script>',
      'export default {',
      `  name: '${ id }',`,
      '  props: { api: Object, config: Object, widgetId: String },',
      '  emits: [\'count\'],',
      '  mounted() {',
      '    this.$emit(\'count\', 0);',
      '  },',
      '};',
      '</script>',
      '',
    ].join('\n');
  }
  if (kind === 'module') {
    return [
      `// Shared code imported by your other hooks as ./${ id }.`,
      'export function formatLabel(text) {',
      '  return String(text || \'\').trim();',
      '}',
      '',
    ].join('\n');
  }
  if (replaces && startFrom === 'stock-copy') {
    if (stockSource && stockSource.trim()) {
      return stockSource;
    }
    const cleanPath = String(path || id).replace(/^\/+|\/+$/g, '');

    return [
      '<template>',
      '  <section>',
      `    <h1>${ title }</h1>`,
      '    <component :is="StockPage" />',
      '  </section>',
      '</template>',
      '',
      '<script>',
      `import StockPage from '@workbench/hooks/unstable/pages/${ cleanPath }';`,
      '',
      'export default {',
      `  name: '${ id }',`,
      '  components: { StockPage },',
      '};',
      '</script>',
      '',
    ].join('\n');
  }

  return [
    '<template>',
    '  <section>',
    `    <h1>${ title }</h1>`,
    '    <p>Built from Workbench\'s parts.</p>',
    '  </section>',
    '</template>',
    '',
    '<script>',
    'import api from \'@workbench/hooks\';',
    '',
    'export default {',
    `  name: '${ id }',`,
    '  data() {',
    '    return { apiVersion: api.version };',
    '  },',
    '};',
    '</script>',
    '',
  ].join('\n');
}

/**
 * Synthesize `U-5` upgrade-broken `"Needs you"` Inbox notices (`reviews/phase3-plan-design.md` §3, `design.md` §7.6).
 * - 1–2 hooks: one item per hook naming the hook and version, face "Fix with your agent", caret "Open the hook" / "Dismiss".
 * - >= 3 hooks: one grouped item `"<n> of your hooks stopped working with Workbench <ver>. The originals are showing."`,
 *   face "Open Hooks", caret "Dismiss".
 * - Dismissed `(hookId, version)` keys are filtered out; recovery / disable / delete clears them naturally.
 */
export function hookUpgradeInboxItems(state = {}, currentVersion = '', dismissedKeys = new Set()) {
  const hooks = Array.isArray(state?.hooks) ? state.hooks : [];
  const statuses = state?.statuses && typeof state.statuses === 'object' ? state.statuses : {};
  const dismissed = dismissedKeys instanceof Set ? dismissedKeys : new Set(Array.isArray(dismissedKeys) ? dismissedKeys : []);
  const broken = [];

  for (const hook of hooks) {
    if (!hook || hook.enabled === false) {
      continue;
    }
    const st = statuses[hook.id];

    if (!st || st.state !== 'failed' || st.reason !== 'unstable-removed') {
      continue;
    }
    const ver = String(st.workbenchVersion || currentVersion || '').trim();
    const dismissKey = `${ hook.id }@${ ver }`;

    if (dismissed.has(dismissKey)) {
      continue;
    }
    broken.push({ hook, status: st, version: ver, dismissKey });
  }

  if (broken.length === 0) {
    return [];
  }

  if (broken.length >= 3) {
    const ver = broken[0].version || String(currentVersion || '');
    const groupKey = `hooks-upgrade-group@${ ver }`;

    if (dismissed.has(groupKey)) {
      return [];
    }

    return [{
      id:           `hooks-upgrade-${ ver || 'current' }`,
      group:        'needs',
      hookUpgrade:  true,
      grouped:      true,
      dismissKey:   groupKey,
      dismissKeys:  broken.map((b) => b.dismissKey),
      title:        `${ broken.length } of your hooks stopped working with Workbench ${ ver }. The originals are showing.`,
      dismissible:  true,
      action:       { id: 'open-hooks', label: 'Open Hooks' },
      menu:         [{ id: 'dismiss', label: 'Dismiss' }],
    }];
  }

  return broken.map(({ hook, version, dismissKey }) => {
    const ver = version || String(currentVersion || '');
    let title;

    if (hook.kind === 'nav') {
      title = `Your bar and menu stopped working with Workbench ${ ver }. It used a module that release removed, so the original is showing.`;
    } else if (hook.kind === 'module') {
      title = `Your shared code ${ hook.id } stopped working with Workbench ${ ver }. It used a module that release removed, so the original is showing.`;
    } else if (hook.kind === 'chat') {
      title = `Your ${ hookDisplayTitle(hook) } chat block stopped working with Workbench ${ ver }. It used a module that release removed, so older messages show as plain code blocks.`;
    } else if (hook.kind === 'widget') {
      title = `Your ${ hookDisplayTitle(hook) } widget stopped working with Workbench ${ ver }. It used a module that release removed, so it is paused on My Work.`;
    } else {
      title = `Your ${ hookDisplayTitle(hook) } page stopped working with Workbench ${ ver }. It used a module that release removed, so the original is showing.`;
    }

    return {
      id:          `hook-upgrade-${ hook.id }`,
      group:       'needs',
      hookUpgrade: true,
      grouped:     false,
      hookId:      hook.id,
      dismissKey,
      title,
      dismissible: true,
      action:      { id: 'fix-agent', label: 'Fix with your agent' },
      menu:        [
        { id: 'open-hook', label: 'Open the hook' },
        { id: 'dismiss', label: 'Dismiss', divider: true },
      ],
    };
  });
}

/**
 * Synthesize `"For your information"` Inbox notices for administrator actions on the person's hooks or tools (`design.md` §7.6, `S-12`, `T-9`).
 * Covers `disable-one`, `disable-all`, `enable-one`, `enable-all`, and `stop-tool`.
 */
export function hookAdminInboxItems(notices = [], dismissedIds = new Set()) {
  const list = Array.isArray(notices) ? notices : [];
  const dismissed = dismissedIds instanceof Set
    ? dismissedIds
    : new Set(Array.isArray(dismissedIds) ? dismissedIds : []);
  const out = [];

  for (const n of list) {
    if (!n || typeof n !== 'object' || !n.id || dismissed.has(String(n.id))) {
      continue;
    }
    const by = String(n.by || 'An administrator');
    const reason = String(n.reason || '').trim();
    const hookTitle = String(n.hookTitle || n.hookId || 'hook');
    let title = '';
    let action = null;

    if (n.action === 'disable-one') {
      title = `${ by } turned off your hook ${ hookTitle }: “${ reason }” Only an administrator can turn it back on.`;
      action = n.hookId ? { id: 'open-hook', label: 'Open the hook' } : { id: 'open-hooks', label: 'Open Hooks' };
    } else if (n.action === 'disable-all') {
      title = `${ by } turned your hooks off: “${ reason }” Only an administrator can turn them back on.`;
      action = { id: 'open-hooks', label: 'Open Hooks' };
    } else if (n.action === 'enable-one') {
      title = `${ by } turned your hook ${ hookTitle } back on: “${ reason }”.`;
      action = n.hookId ? { id: 'open-hook', label: 'Open the hook' } : { id: 'open-hooks', label: 'Open Hooks' };
    } else if (n.action === 'enable-all') {
      title = `${ by } turned your hooks back on: “${ reason }”.`;
      action = { id: 'open-hooks', label: 'Open Hooks' };
    } else if (n.action === 'stop-tool') {
      const toolLabel = String(n.toolLabel || n.hookTitle || n.toolKind || 'tool');
      const ws = String(n.workspace || '');

      title = ws
        ? `${ by } stopped your ${ toolLabel } in ${ ws }: “${ reason }”`
        : `${ by } stopped your ${ toolLabel }: “${ reason }”`;
      action = { id: 'open-tools', label: 'Open Tools' };
    } else {
      continue;
    }

    out.push({
      id:              `hook-admin-${ n.id }`,
      noticeId:        String(n.id),
      group:           'fyi',
      hookAdminNotice: true,
      hookId:          String(n.hookId || ''),
      toolKind:        String(n.toolKind || ''),
      workspace:       String(n.workspace || ''),
      at:              String(n.at || ''),
      title,
      unread:          true,
      dismissible:     true,
      action,
    });
  }

  return out;
}
