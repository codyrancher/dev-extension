// HOOKS.md guide text and stock page catalog for Live Hooks Phase 2 (LH2.0; phase2-plan.md §2.1, W-6, W-7).
//
// Inlined into dev-api/server.mjs by scripts/gen-dev-api.mjs.
// Every top-level identifier starts with `hooksGuide` or `HOOKS_GUIDE_`.
import { HOOKS_VALIDATE_TOOL_DEFAULT_IMAGES } from './hooks-validate.mjs';

/** Hook API surface version documented by HOOKS.md. */
export const HOOKS_GUIDE_VERSION = '1.1';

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
    '# Workbench Live Hooks Guide (API v1.1)',
    '',
    'Hooks let administrators customize their own Workbench navigation bar, menu, and pages.',
    'Each hook is stored in your private namespace (`dev-u-<uid>`) and updates live in your browser within seconds.',
    'Only you see your hooks.',
    '',
    '## Hook kinds',
    '',
    '- `nav`: A YAML list (`kind: nav`, with `bar:` and `menu:`), or a JavaScript module exporting `bar(entries, ctx)`,',
    '  `menu(entries, ctx)` or both, each returning the entries to show in the order to show them.',
    '  Kept menu entries (`live`, `back-to-rancher`) cannot be removed or renamed.',
    '- `page`: Vue Single File Component (`<template>`, `<script>`, optional `<style>`) with a required `title` and route `path`.',
    '  Protected paths (`hooks`, `hooks/*`, `setup`) cannot be replaced.',
    '- `module`: Shared JavaScript module imported by your other hooks via `./<id>`.',
    '- `tool`: YAML definition for a restricted container tool (`u-<name>`) leased per workspace.',
    '- `chat`: Vue Single File Component rendered inline in conversations when the agent emits a fenced ```` ```workbench:<sigil> ```` JSON block.',
    '  Requires `title` and a unique `sigil` (`^[a-z][a-z0-9-]{0,31}$`).',
    '',
    '## Agent instructions & skills (all hook kinds)',
    '',
    'Any hook (`chat`, `page`, `nav`, `tool`, `module`) may include optional agent-facing metadata:',
    '- `description` (<= 200 chars): one-line summary shown to agents and in skill frontmatter.',
    '- `context` (<= 4 KiB UTF-8): always-on prompt snippet injected into agent rules.',
    '- `skill` (<= 16 KiB UTF-8): detailed procedural instructions installed automatically as a `SKILL.md` skill.',
    '- `injectContext` (`auto` | `manual`, default `auto`): `auto` shares context and skills with agents; `manual` keeps them opt-in.',
    '',
    'Enabled `auto` hooks are mirrored into `<home>/hooks/HOOKS-CONTEXT.md` (with `<home>/hooks/CONVERSATION-HOOKS.md` as a compatibility alias),',
    '`.claude/rules/workbench-hooks.md`, and `.agents/rules/workbench-hooks.md` (16 KiB combined budget, served on `GET /me/hooks/context`).',
    'Hooks with a non-empty `skill` are also installed as `.claude/skills/hook-<id>/SKILL.md` and `.agents/skills/hook-<id>/SKILL.md`.',
    '',
    '## Conversation hooks (`kind: chat`)',
    '',
    'Conversation hooks let an agent emit a fenced ```` ```workbench:<sigil> ```` JSON block in any assistant turn, and Workbench mounts your Vue SFC inline.',
    'Props passed to your component: `args` (frozen JSON payload), `raw`, `streaming`, `turn` (`{ key, at, latest }`), `conversation`, and `api`.',
    'The `conversation` handle exposes `id`, `workspace`, `cli`, `busy`, `send(text, { attachments, draftOnly })` (requires a direct user gesture), `uploadAttachment(blob, filename)` (images or `.txt`/`.json`/`.svg`/`.md`/`.csv`/`.yaml` up to 5 MiB), `readFileUrl(path)`, and `openModal({ title, component, props, size })`.',
    '',
    '## Tool hooks (`kind: tool`)',
    '',
    'Tool hooks let granted users define a container tool run in their own Rancher project under Pod Security `restricted`.',
    'Allowed fields: `kind`, `apiVersion`, `name` (max 20 chars, becomes `u-<name>`), `label`, `what`, `scope` (`workspace`|`personal`), `image`, `command`, `args`, `env`, `files`, `port`, `scheme` (`http`|`https`), `mounts` (`scratch` up to 10Gi, `workspace`, `data`), `dataSize`, `fsGroup`, `resources` (`cpu`, `memory`), `lease` (minutes), `ready` (path starting with `/`).',
    '',
    'A personal tool (`scope: personal`) can keep a disk with `mounts: [data]`: a folder in your home on the node, mounted at `/data`. It belongs to group `fsGroup` (default 1000), which the container\'s user is given too, so the tool can write there whatever user its image runs as. It keeps a sign-in or a profile across Update and pod restarts. Stop and deleting the hook clear it, and a Start begins with it empty. `dataSize` (default 1Gi, at most 5Gi) is a request, not a limit: a folder on the node has no size of its own, so keep what the tool writes small. It is set when the disk is made, and changing it later does not change it.',
    '',
    'A long script goes in `files`: a file\'s name and its text, in quotes or indented under `|`. Every file is at `/files/<name>` in the container, read-only, and Update brings a changed one. Linux starts no program with more than 128 KiB in one value of `env`, `command` or `args`, so a definition that has one is refused when it is saved.',
    '',
    '```yaml',
    'command: [node, /files/main.mjs]',
    'files:',
    '  main.mjs: |',
    '    import http from \'node:http\';',
    '    http.createServer((req, res) => res.end(\'Hello\')).listen(8080);',
    '```',
    '',
    `- Images must match a cluster-allowed registry/repository prefix; unless an administrator changed them, ${ HOOKS_VALIDATE_TOOL_DEFAULT_IMAGES.map((image) => `\`${ image }\``).join(', ') }.`,
    '- The container runs as a non-root user, so the image must run as one: its `USER` a number other than 0. One that runs as root is saved, and never starts.',
    '- Resources and lease duration must stay within cluster ceilings.',
    '- `env` and `files` take literal values only: **env is not for secrets**, and neither is `files` (members of a shared workspace can inspect the pod spec).',
    '- Privileged containers, `hostPath`, `serviceAccount`, `secret`, `envFrom`, and host namespaces are refused (`422`).',
    '- Start from Tools or inside your workspace with `tools start u-<name>`.',
    '',
    '## Rules & limits',
    '',
    '- `id`: lowercase letters, digits, and hyphens (`^[a-z0-9][a-z0-9-]{0,62}$`).',
    '- `apiVersion`: `1` (required).',
    '- Size limits: 256 KiB per hook, 900 KiB total per user.',
    '- Plain JavaScript and CSS only: `<script setup>`, TypeScript (`lang="ts"`), and CSS preprocessors are not supported.',
    '- A script that does not compile is refused when it is saved, with its line.',
    '- **A hook runs with your whole Rancher session**: it can do whatever you can. Read a hook somebody else wrote before you save it.',
    '- Allowed imports: `vue`, `@workbench/hooks`, `@workbench/hooks/unstable/<path>`, and `./<module>`.',
    '- Emergency escape: open any Workbench URL with `?dev-hooks=off` to disable hooks in that tab.',
    '',
    '## `@workbench/hooks` v1.1 surface',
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
    '- `hooks put <id> --kind <nav|page|module|tool|chat> [--title <title>] [--path <path>] [--sigil <sigil>] [--description <text>] [--context <text>|--context-file <file>] [--skill <text>|--skill-file <file>] [--inject-context <auto|manual>] <file>` — validate and save a hook',
    '- `hooks context [id|sigil]` — print active hook agent prompt context (all or one hook)',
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
