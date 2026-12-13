// Data-driven navigation surface for Workbench's top bar (DevDestinations.vue) and Workbench menu (DevShell.vue).
//
// Phase 1 locks every stock id (spec.md §5.2, N-5) and provides the pass-through hook point
// (`registerNavHook`, `resolveNavBar`, `resolveWorkbenchMenu`, `resolveNavEntries`) that yields
// byte-identical stock output when no nav hook is registered.

export const STOCK_BAR_IDS = Object.freeze([
  'my-work',
  'workspaces',
  'conversations',
  'automations',
  'tools',
  'notes',
  'releases',
  'settings',
]);

export const STOCK_MENU_IDS = Object.freeze([
  'home',
  'whats-new',
  'tour',
  'interrupt-duty',
  'live',
  'hooks',
  'login',
  'back-to-rancher',
]);

export const KEPT_MENU_IDS = Object.freeze([
  'hooks',
  'live',
  'back-to-rancher',
]);

const DEFAULT_BAR_ROUTES = Object.freeze({
  'my-work':   'dev-c-cluster-my-work',
  workspaces:  'dev-c-cluster-workspaces',
  tools:       'dev-c-cluster-tools',
  automations: 'dev-c-cluster-automations',
  notes:       'dev-c-cluster-strata',
  releases:    'dev-c-cluster-releases',
  settings:    'dev-c-cluster-settings',
});

let registeredNavHook = null;

/**
 * Register (or clear with `null`) the active nav hook transform.
 * Accepts `null` or `{ bar?: (entries, ctx) => entries, menu?: (entries, ctx) => entries }`.
 * Returns an unregister function.
 */
export function registerNavHook(hook) {
  if (hook !== null && hook !== undefined && typeof hook !== 'object') {
    throw new TypeError('nav hook must be an object or null');
  }
  registeredNavHook = hook || null;

  return () => {
    if (registeredNavHook === hook) {
      registeredNavHook = null;
    }
  };
}

/** Return the currently registered nav hook, or `null`. */
export function getRegisteredNavHook() {
  return registeredNavHook;
}

/**
 * Build the ordered list of stock top-bar / phone-drawer entries with stable ids and evaluated stock visibility.
 * Visibility predicates match `DevDestinations.vue` at 0.3.923 verbatim.
 */
export function buildStockBarEntries(ctx = {}) {
  const narrow = Boolean(ctx.narrow);
  const record = Boolean(ctx.record);
  const workspaces = ctx.workspaces !== undefined ? Boolean(ctx.workspaces) : true;
  const settings = ctx.settings && typeof ctx.settings === 'object' ? ctx.settings : {};
  const routes = ctx.routes && typeof ctx.routes === 'object' ? { ...DEFAULT_BAR_ROUTES, ...ctx.routes } : DEFAULT_BAR_ROUTES;

  const raw = [
    {
      id:     'my-work',
      label:  'My Work',
      icon:   'icon-list-flat',
      route:  routes['my-work'],
      kind:   'route',
      testid: 'dev-nav-my-work',
    },
    {
      id:         'workspaces',
      label:      'Workspaces',
      icon:       'icon-folder',
      route:      routes.workspaces,
      workspaces: true,
      kind:       'route',
      testid:     'dev-nav-workspaces',
    },
    {
      id:     'conversations',
      label:  'Conversations',
      mark:   'ChatMark',
      action: 'conversations',
      phone:  true,
      record: true,
      kind:   'action',
      testid: 'dev-nav-conversations',
    },
    {
      id:     'automations',
      label:  'Automations',
      logo:   true,
      route:  routes.automations,
      kind:   'route',
      testid: 'dev-nav-automations',
    },
    {
      id:     'tools',
      label:  'Tools',
      mark:   'ToolMark',
      route:  routes.tools,
      kind:   'route',
      testid: 'dev-nav-tools',
    },
    {
      id:     'notes',
      label:  'Notes',
      mark:   'StrataMark',
      route:  routes.notes,
      kind:   'route',
      testid: 'dev-nav-notes',
    },
    {
      id:      'releases',
      label:   'Releases',
      icon:    'icon-history',
      route:   routes.releases,
      setting: 'releasePlanning',
      kind:    'route',
      testid:  'dev-nav-releases',
    },
    {
      id:     'settings',
      label:  'Settings',
      icon:   'icon-gear',
      route:  routes.settings,
      kind:   'route',
      testid: 'dev-nav-settings',
    },
  ];

  return raw.map((g) => ({
    ...g,
    visible: (!g.phone || narrow)
      && (!g.record || record)
      && (!g.workspaces || workspaces)
      && (!g.setting || Boolean(settings[g.setting])),
  }));
}

/**
 * Build the ordered list of stock Workbench menu entries with stable ids and evaluated stock visibility.
 * Shows `"Hooks"` for all Workbench users when `hooksShown` is true and keeps `"Live extension"` admin-only (E-3).
 */
export function buildStockMenuEntries(ctx = {}) {
  const admin = ctx.admin === true;
  const hooksShown = ctx.hooksShown === true;
  const whatsNewShown = Boolean(ctx.whatsNewShown);
  const labShown = Boolean(ctx.labShown);
  const loginName = typeof ctx.loginName === 'string' ? ctx.loginName : '';

  const liveEntry = {
    id:      'live',
    label:   'Live extension',
    kind:    'live',
    section: 'main',
    kept:    true,
    present: true,
    visible: admin,
  };
  const hooksEntry = {
    id:      'hooks',
    label:   'Hooks',
    kind:    'hooks',
    section: 'main',
    kept:    true,
    present: hooksShown,
    visible: hooksShown,
  };

  return [
    {
      id:      'home',
      label:   'Workbench',
      kind:    'home',
      section: 'main',
      kept:    false,
      present: true,
      visible: true,
    },
    {
      id:      'whats-new',
      label:   'What\'s new',
      icon:    'icon-star',
      kind:    'whats-new',
      section: 'main',
      kept:    false,
      present: true,
      visible: whatsNewShown,
    },
    {
      id:      'tour',
      label:   'Live tour',
      kind:    'tour',
      section: 'main',
      kept:    false,
      present: true,
      visible: admin,
    },
    {
      id:      'interrupt-duty',
      label:   'Interrupt duty',
      kind:    'interrupt-duty',
      section: 'main',
      kept:    false,
      present: true,
      visible: labShown,
    },
    // In Phase 2 (hooksShown), Hooks sits above Live extension (design.md §2.2); Phase 1 callers keep STOCK_MENU_IDS order.
    ...(hooksShown ? [hooksEntry, liveEntry] : [liveEntry, hooksEntry]),
    {
      id:      'login',
      label:   loginName,
      kind:    'login',
      section: 'footer',
      kept:    false,
      present: true,
      visible: Boolean(loginName),
    },
    {
      id:      'back-to-rancher',
      label:   'Back to Rancher',
      icon:    'icon-chevron-left',
      kind:    'back-to-rancher',
      section: 'footer',
      kept:    true,
      present: true,
      visible: true,
    },
  ];
}

/**
 * Filter stock entries by visibility and optionally run a nav hook transform.
 * Enforces stock visibility rules (hidden stock entries cannot be forced visible) and kept entries
 * (kept entries may move, but cannot be removed, hidden, or renamed).
 */
export function resolveNavEntries(stockEntries, transformFn = null, opts = {}) {
  const list = Array.isArray(stockEntries) ? stockEntries : [];
  const hiddenStockIds = new Set(list.filter((e) => e && e.visible === false).map((e) => e.id));
  const visible = list.filter((e) => e && e.visible !== false);

  if (typeof transformFn !== 'function') {
    return visible;
  }

  const keptSet = new Set(Array.isArray(opts.keptIds) ? opts.keptIds : []);
  const stockById = new Map(visible.map((e) => [e.id, e]));

  let transformed;

  try {
    transformed = transformFn(visible.map((e) => ({ ...e })), opts.ctx || {});
  } catch {
    return visible;
  }

  if (!Array.isArray(transformed)) {
    return visible;
  }

  const out = [];
  const seen = new Set();

  for (const item of transformed) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) {
      continue;
    }
    if (hiddenStockIds.has(item.id) || seen.has(item.id)) {
      continue;
    }
    const stock = stockById.get(item.id);
    const isKept = Boolean(stock && (stock.kept || keptSet.has(item.id)));

    if (isKept) {
      out.push({
        ...stock,
        ...item,
        id:      stock.id,
        label:   stock.label,
        kind:    stock.kind,
        kept:    true,
        visible: true,
      });
    } else if (stock) {
      out.push({ ...stock, ...item, visible: true });
    } else {
      out.push({ ...item, visible: true });
    }
    seen.add(item.id);
  }

  for (const stock of visible) {
    const isKept = Boolean(stock.kept || keptSet.has(stock.id));

    if (isKept && !seen.has(stock.id)) {
      out.push({ ...stock });
      seen.add(stock.id);
    }
  }

  return out;
}

/** Resolve the visible top-bar / phone-drawer entries through the registered nav hook (if any). */
export function resolveNavBar(ctx = {}, transformFn = registeredNavHook?.bar || null) {
  return resolveNavEntries(buildStockBarEntries(ctx), transformFn, { ctx });
}

/** Resolve the visible Workbench menu entries through the registered nav hook (if any). */
export function resolveWorkbenchMenu(ctx = {}, transformFn = registeredNavHook?.menu || null) {
  return resolveNavEntries(buildStockMenuEntries(ctx), transformFn, { keptIds: KEPT_MENU_IDS, ctx });
}
