// HOOKS.md guide text and stock page catalog for Live Hooks Phase 2 (LH2.0; phase2-plan.md §2.1, W-6, W-7).
//
// Inlined into dev-api/server.mjs by scripts/gen-dev-api.mjs.
// Every top-level identifier starts with `hooksGuide` or `HOOKS_GUIDE_`.

/** Hook API surface version documented by HOOKS.md. */
export const HOOKS_GUIDE_VERSION = '1.0';

/** Stock Workbench routes available to `GET /hooks/stock/:path` and `hooks stock <path>` (W-7). */
export const HOOKS_GUIDE_STOCK_ROUTES = {
  'my-work':               { id: 'my-work', title: 'My Work', description: 'Personal queue, PRs, issues, workspaces, and widgets.' },
  workspaces:              { id: 'workspaces', title: 'Workspaces', description: 'Workspace list, status, and launch controls.' },
  'workspaces/:workspace': { id: 'workspace', title: 'Workspace', description: 'Single workspace view with conversations, tools, and logs.' },
  tools:                   { id: 'tools', title: 'Tools', description: 'Running tools across workspaces.' },
  automations:             { id: 'automations', title: 'Automations', description: 'Automation rules and recent runs.' },
  strata:                  { id: 'strata', title: 'Notes', description: 'Strata notes list and editor.' },
  releases:                { id: 'releases', title: 'Releases', description: 'Release verification and promotion.' },
  settings:                { id: 'settings', title: 'Settings', description: 'Workbench settings and connections.' },
  home:                    { id: 'home', title: 'Home', description: 'Workbench landing redirect.' },
};

/** Generate the canonical HOOKS.md guide laid into `<home>/hooks/HOOKS.md` and served on `GET /hooks/guide`. */
export function hooksGuideMarkdown() {
  return [
    '# Workbench Live Hooks Guide (API v1.0)',
    '',
    'Hooks let administrators customize their own Workbench navigation bar, menu, and pages.',
    'Each hook is stored in your private namespace (`dev-u-<uid>`) and updates live in your browser within seconds.',
    'Only you see your hooks.',
    '',
    '## Hook kinds',
    '',
    '- `nav`: JavaScript module exporting a default function `({ bar, menu }) => ({ bar, menu })`.',
    '  Kept menu entries (`hooks`, `live`, `back-to-rancher`) cannot be removed or renamed.',
    '- `page`: Vue Single File Component (`<template>`, `<script>`, optional `<style>`) with a required `title` and route `path`.',
    '  Protected paths (`hooks`, `hooks/*`, `setup`) cannot be replaced.',
    '- `module`: Shared JavaScript module imported by your other hooks via `./<id>`.',
    '- `tool`: YAML definition for a restricted container tool (`u-<name>`) leased per workspace.',
    '',
    '## Tool hooks (`kind: tool`)',
    '',
    'Tool hooks let granted users define a container tool run in their own Rancher project under Pod Security `restricted`.',
    'Allowed fields: `kind`, `apiVersion`, `name` (max 20 chars, becomes `u-<name>`), `label`, `what`, `image`, `command`, `args`, `env`, `port`, `scheme` (`http`|`https`), `mounts` (`scratch` up to 10Gi, `workspace`), `resources` (`cpu`, `memory`), `lease` (minutes), `ready` (path starting with `/`).',
    '',
    '- Images must match a cluster-allowed registry/repository prefix.',
    '- Resources and lease duration must stay within cluster ceilings.',
    '- `env` takes literal values only: **env is not for secrets** (members of a shared workspace can inspect the pod spec).',
    '- Privileged containers, `hostPath`, `serviceAccount`, `secret`, `envFrom`, and host namespaces are refused (`422`).',
    '- Start from Tools or inside your workspace with `tools start u-<name>`.',
    '',
    '## Rules & limits',
    '',
    '- `id`: lowercase letters, digits, and hyphens (`^[a-z0-9][a-z0-9-]{0,62}$`).',
    '- `apiVersion`: `1` (required).',
    '- Size limits: 256 KiB per hook, 900 KiB total per user.',
    '- Plain JavaScript and CSS only: `<script setup>`, TypeScript (`lang="ts"`), and CSS preprocessors are not supported.',
    '- Allowed imports: `vue`, `@workbench/hooks`, `@workbench/hooks/unstable/<path>`, and `./<module>`.',
    '- Emergency escape: open any Workbench URL with `?dev-hooks=off` to disable hooks in that tab.',
    '',
    '## `@workbench/hooks` v1.0 surface',
    '',
    'Exports available from `@workbench/hooks`:',
    '`version`, `vue`, `router`, `route`, `t`, `me`, `rancher`, `devApi`, `watch`, `read`,',
    '`prefs`, `settings`, `storage`, `ui`, `widgets`, `workspaces`, `tools`, `agent`,',
    '`connect`, `narrow`, `routes`, `unstable`.',
    '',
    '## `hooks` CLI',
    '',
    'Run from your private hooks workspace (`hooks`) or any terminal in your agent pod:',
    '',
    '- `hooks list` — list your hooks and current status',
    '- `hooks get <id>` — print a hook source and metadata',
    '- `hooks put <id> --kind <nav|page|module|tool> [--title <title>] [--path <path>] <file>` — validate and save a hook',
    '- `hooks enable <id>` / `hooks on <id>` — enable a hook',
    '- `hooks disable <id>` / `hooks off <id>` — disable a hook',
    '- `hooks versions <id>` — list saved versions (last 10 + last working)',
    '- `hooks restore <id> <version>` / `hooks revert <id> <version>` — restore an earlier version',
    '- `hooks status` — show runtime status for all hooks',
    '- `hooks stock <path>` — inspect a stock Workbench route',
    '- `hooks delete <id>` — delete a hook',
    '- `hooks guide` — print this guide',
    '',
  ].join('\n');
}

/** Look up stock route guidance for `GET /hooks/stock/:path` (`W-7`). */
export function hooksGuideStock(rawPath) {
  const normalized = String(rawPath ?? '').trim().replace(/^\/+|\/+$/g, '');

  if (!normalized) {
    return {
      ok:     true,
      routes: Object.entries(HOOKS_GUIDE_STOCK_ROUTES).map(([routePath, info]) => ({ path: routePath, ...info })),
    };
  }
  const hit = HOOKS_GUIDE_STOCK_ROUTES[normalized];

  if (!hit) {
    return { ok: false, path: normalized, error: `Unknown stock route "${ normalized }".` };
  }

  return {
    ok:       true,
    path:     normalized,
    ...hit,
    template: `<template>\n  <div class="hook-page">\n    <h1>${ hit.title }</h1>\n  </div>\n</template>\n\n<script>\nimport { ui, widgets, devApi } from '@workbench/hooks';\n\nexport default {\n  name: 'Custom${ hit.id.replace(/(^|-)([a-z])/g, (_, __, c) => c.toUpperCase()) }',\n};\n</script>\n`,
  };
}
