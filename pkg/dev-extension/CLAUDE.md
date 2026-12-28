# dev-extension, from an lte- workspace

This is written for an agent in a leased workspace (`lte-<name>`) whose checkout is this
repository (the cluster's `extensionRepo` setting). On the owner's workstation the owner's own instructions decide what
to run; the rules below still say what a workspace must never do.

## What is around you

- **The tree** is `/workspaces/$PROJECT_NAME`. **The checkout is `/workspaces/$PROJECT_NAME/dashboard`**
  whatever the repository: the name is the App's (`lte.ts`), kept for every repository. Its
  `node_modules` is in the checkout too, sharing hard links with
  `/workspaces/.shared/template/<yarn.lock hash>/node_modules`, and `.install-done` there says the
  install finished.
- **The workspace pod runs nothing**: its PID 1 only reaps what commands leave behind
  (`workspace-reaper.mjs`). You run in the agent pod, and each command is sent into the workspace
  pod by the tree's `bin/dev-shell`. Its ServiceAccount can edit its own namespace and little else.
- **The tree's own `CLAUDE.md`** (one directory up) is laid out by ai-skills-priv's layout.mjs for
  rancher/dashboard. Where it and this file disagree about this repository, this file is right.
- **Only a live tab runs your edit.** An edit changes this checkout, and the live build below when this
  checkout is `lte-live`'s, the one it always builds; a tab loads that build only when its channel is live
  (`?dev-channel=live`). Every other tab, and every service, runs the release the owner last shipped;
  dev-api answers at `$CLAUDE_HARNESS_API`, with its routes in `$CLAUDE_HARNESS_API/openapi.json`.

## Where things are (from the checkout)

After this list, a path is under `pkg/dev-extension/` unless it starts with `agents/`, `e2e/` or
`scripts/`.

- `pkg/dev-extension/`: **the page**, Vue 3 and TypeScript: `index.ts` (the entry gate, which decides
  whether this bundle starts; `channel.ts` is its logic), `main.ts` (the product it starts), `product.ts` (the nav), `routing/index.ts`, `pages/`, `components/`, `models/`, `design/` (read its
  README before laying anything out). The plain `*.mjs` beside them are modules node tests can load,
  and some are shared with the services below.
- `pkg/dev-extension/dev-api/`: **dev-api**, the in-cluster API in `dev-system`: the Kubernetes layer
  (one informer), the workspace service (`POST /workspaces`), conversations through agents-api, and the
  hub that pushes to pages. One process holds the Lease `dev-system/dev-api-holder` and does the
  holder-only work (`auto.holder`); any other process passes its writes to the holder
  (`write-forward.mjs`). `tests/openapi.test.mjs` holds its route table and its spec equal.
- `pkg/dev-extension/ui-aggregator-api/`: **ui-aggregator-api**, the aggregated API the page writes
  through: `devapis/<area>/proxy` forwards an allowlist of the page's writes to dev-api as the person
  (`dev-api-writes.mjs`), and `streams/<kind>/proxy` passes the sockets through. It may impersonate
  anyone, and while its APIService is down no namespace on the cluster finishes deleting.
- `pkg/dev-extension/ext-api/`: **external-services-api**, GitHub, Jira and Confluence. It holds the
  tokens, and answers the workspaces' git credential helper.
- `pkg/dev-extension/seed/`: **the agent seed**, the agent pod's flat `/seed`. `seed/agent/` holds the
  pod's own files: `boot.sh`, `sessions.sh`, and `state-api.mjs`, which is agents-api on 8111.
  `pkg/dev-extension/agent-seed/CLAUDE.dev.md` is what a workspace's CLAUDE.md says about this
  environment.
- `pkg/dev-extension/*.generated.ts`: **generated**, packed copies of the above that the page ships and
  writes into ConfigMaps. Never edit one by hand; run its generator.
- `agents/docs/`: the reference an agent working here reads beside this guide.
  `data-model/refactor-plan.md` is how the services came to be as they are, each step's checks and sizes;
  `data-model/proposed-model.md` is the design those steps carry out, and where the code's finding ids
  (`DD-n`, `CA-n`, `CO-n`) are explained; `live-dev/plan.md` is live dev (below), phase by phase.
- `scripts/`: the generators, and the owner's `publish-local.sh` and `install-local.sh`.

## After a change: the generators

Run from the checkout's root. Each writes the same bytes for the same source, so when unsure run all
of them.

| Changed | Run | Writes |
|---|---|---|
| `dev-api/`, or a `pkg/dev-extension/*.mjs` it imports | `node scripts/gen-dev-api.mjs` | `dev-api.generated.ts` |
| `ext-api/`, or a module it imports | `node scripts/gen-ext-api.mjs` | `ext-api.generated.ts` |
| `ui-aggregator-api/` | `node scripts/gen-ui-aggregator-api.mjs` | `ui-aggregator-api.generated.ts` |
| `seed/`, or a module in gen-seed.mjs's `SHARED` | `node scripts/gen-seed.mjs` | `seed.generated.ts` |
| `agent-seed/` | `node scripts/gen-agent-seed.mjs` | `agent-seed.generated.ts` |
| `certs/control.mjs` | `node scripts/gen-certs.mjs` | `certs.generated.ts` |
| `announcements/` | `node scripts/gen-announcements.mjs` | `announcements.generated.ts` |
| `release-notes.txt`, or the agent's boot (`seed/agent/boot.sh`, `seed/terminal-tools.sh`, `seed/tmux.conf`, `agent-mcp.ts`'s `withMcpBoot`) | `node scripts/gen-release-notes.mjs` | `release-notes.generated.ts`, `scripts/release-notes.generated.tsv` |

Each takes `--check`, which writes nothing and fails when the committed file is stale. `tests/generators-current.test.mjs` runs
it for every `scripts/gen-*.mjs`, so a new one needs it too.

The three services are packed by `scripts/server-bundle.mjs`, which pastes each local module into the
server's one scope. So:
- a local import is `import { a, b } from './x.mjs';` (or `'../x.mjs'`): single quotes, a semicolon,
  no default import, and **no `import { a as b }`**, because the pasted module never defines `b`;
- **every top-level name must be unique across the bundle.** A module prefixes its own, as
  `token-revoke.mjs` does with `tokenRevoke` and `TOKEN_REVOKE_`;
- only `node:` imports may be left, and dev-api never uses `import.meta`, `__dirname` or `__filename`,
  because it runs from a copy its loader writes.

## How to test

`node --test pkg/dev-extension/tests/*.test.mjs` (`yarn test` is the same): 1,851 tests at live dev's Phase 5c,
about a minute and a half. Run the affected file first: `node --test pkg/dev-extension/tests/<name>.test.mjs`.
`node scripts/release-suite.mjs [file…]` runs them as the release Job does (its environment, from the root, six
files at a time): a test that passes here and fails a release fails there.

The size budgets, as the page's PUT carries each source through Rancher's proxy, which refuses a body
over 1 MiB and leaves the service on its old source:
- **dev-api: 900,000 bytes as sent** (its loader, its gzipped server and the agent seed; about 358,600
  today), and 3,000,000 for the unpacked server (`dev-api-size.test.mjs`);
- **ui-aggregator-api: 96,000** since multi-user's phase 1 (91,968 before it; `ui-aggregator-api-size.test.mjs`
  argues the raise). A phase 1 step records what it adds in `tests/mu-p1-sizes/<its step>.mjs`, never in a pin;
- external-services-api: 350,000 (about 149,000 today; `ext-api-size.test.mjs`).

Two tests catch most surprises: `openapi.test.mjs` (a dev-api route is in the spec, and the reverse)
and `refactor-stepC4.test.mjs` (every write the page makes to dev-api is on the aggregator's allowlist,
so a new page write costs aggregator bytes).

## Page code runs in Chrome

The node tests do not run the page. 0.3.798 passed 1,629 of them while every pull request view was
broken in Chrome: `pr-frames.mjs` kept `{ set: setTimeout, clear: clearTimeout }` and called them as
methods, which Chrome refuses ("Illegal invocation") and node allows (refactor-plan.md, "14, found in
0.3.798's live check" and "14, verified").
- **Never call a browser host function as an object property**: `setTimeout`, `fetch`,
  `requestAnimationFrame` and the rest are called plainly, or kept bound.
- Page code that may behave differently in node and in Chrome gets a rig that runs it Chrome's way, as
  `tests/step14-page-rig.mjs` does. A change to `index.ts`, `channel.ts` or how the product starts runs
  `scripts/livedev-p2-rig.sh`: the real bundles in headless Chrome through the shell's own plugin loader
  (docker only; it found a bug the node tests could not: `window[id]` answers with the element of that id).
- **Watch the shell's store on a reactive value**, never through a function-valued getter. Anything through
  `management/schemaFor` (`isAdminUser(getters)`) throws until `loadManagement` has run, which is after every
  plugin has started, and whether a watcher of it runs again is the shell's schema cache's business; 0.3.806's
  pill offered nothing for that reason. Wait on `state.managementReady` (`whenManagementReady` in `channel.ts`),
  then ask once. `tests/shell-store.mjs` and the rig model the store at its worst: schemas not reactive.
- A page change is checked in Chrome, first showing the changed view with real content in it: in a live
  tab of your own once the slot serves your build (below), else after the owner ships it, so say what you
  could not check. Services and the seed are never live: they change by shipping.

## A page writes only on a person's visit (`visit-gate.mjs`)

Opening a workspace page used to POST `prepare` (which starts its pod), `presence` and `status/refresh`,
and PATCH the person's preferences (the seen mark), so every capture of a workspace started pods and wrote
presence as the person; and every page load in a fresh context minted the agent credential (a token and a
rewritten Secret, `ensureAgentCredential`). Those writes, the start of a stopped workspace and the unforced
credential mint now wait for `pageVisit()`: a tab in view that has had a real pointer or key press (or arrived by one, through
`navigator.userActivation`), and that nothing marked as automation. Until then the page draws from reads.
Nothing stops a workspace on its own any more. What needs no page is the start watchdog: dev-api's lease holder
reads each local start every 5 s and restarts one stalled past its step's limit, once (`wsStartTick`; the steps
and limits are `workspace-start.mjs`'s).
- **Mark every automated tab.** A tab driven over CDP reports focus and no `navigator.webdriver`, and its
  synthesized clicks count as presses, so only the marker tells it apart. Any one of: `window.__devAutomation
  = true` before the page's scripts (`Page.addScriptToEvaluateOnNewDocument`), `sessionStorage['dev.automation']
  = '1'`, or `?dev-automation=1` on the address (kept for the tab). With it, nothing the tab does opens the
  gate. `e2e/lib/cdp-driver.mjs` sets it for every e2e and visual-parity tab; a spec that needs a visit
  deletes it. A headless or WebDriver browser counts as marked.
- `window.__devVisit` says `{ open, reason, automation, pressed }` in a live tab.
- A new write a page makes by itself on load goes behind `pageVisit().onVisit(...)` too;
  `tests/visit-gate.test.mjs` holds the four above and the mint to it. A write a person presses for needs
  nothing (a forced mint, the panel opened by hand, is the person's).
- Rancher's own `PUT /v1/userpreferences` on every load is stock (the cluster explorer does it too) and not
  Dev's to gate.

## UI changes: component library & visual verification

All UI in `pkg/dev-extension/` is composed from the component library in `pkg/dev-extension/ui/` (see
`pkg/dev-extension/ui/README.md`).

- **Use `ui/` primitives outside `ui/`.** Pages and feature components have no `<style>` blocks, no inline
  `style` / `:style` or `class` / `:class`, and no raw HTML elements (`<div>`, `<span>`, `<button>`, `<a>`,
  `<input>`, etc.). If a layout or visual need is missing, extend the general-purpose primitive in `ui/`
  rather than working around it. Enforce with `node scripts/lint-ui.mjs` and
  `node --test pkg/dev-extension/tests/ui-architecture.test.mjs`.
- **Own responsive behavior inside `ui/` primitives.** New mobile/responsive rules (`@media (max-width: 760px)`)
  belong in the `ui/` primitive that renders the layout (`AppShell`, `SplitLayout`, `Grid`, `DockPanel`,
  `UiModal`, `UiStepper`, etc.) — do not add component-specific overrides to `design/mobile.css`, which is
  reserved for Rancher shell overrides (`.sortable-table`, `.tabs`, `.growl-container`) and global touch-target
  backstops.
- **Visual verification gate (required before claiming a UI change is done).** Unit tests, lint, and a green
  webpack build are not enough to declare a UI change finished:
  1. Wait for `/live` (`state: "ok"`), then run `node e2e/visual-parity.mjs --route <affected-routes>` to
     capture **both desktop (`1440×900`) and mobile (`390×844`)** screenshots on `?dev-channel=stable` vs
     `?dev-channel=live` and enforce DOM invariants (no horizontal overflow, media fits container, mobile touch
     targets ≥ 40px, modals fit viewport, zero page errors).
  2. Open and inspect the captured screenshots side-by-side (stable vs live, desktop and mobile).
  3. Explicitly check every **interactive / secondary state** your change touches: open dropdowns/popovers,
     modals and stacked modals (modal-over-modal), embedded images/videos, and disabled/empty/error states.

## No one's data in the code: settings, and the guard

Nothing in this repository names, points at or depends on one person or one organization's accounts. What
used to be written in as such is a setting, discovered, or the person's own:

- **The cluster's settings** are one ConfigMap, `dev-system/dev-settings`, read by the page (as the person;
  `settings-source.ts`), dev-api and external-services-api (`devSettingsReader`, every 30 s), all through
  `dev-settings.mjs`. A service's `DEV_*` env var wins over its key (every key but `claudeConnection`). Every key may be unset, and unset is
  safe and quiet: the feature is off, or says in one line which key is missing.

  | Key | What it is | Unset |
  |---|---|---|
  | `extensionRepo` (`DEV_EXTENSION_REPO`) | owner/name of this extension's repository | live dev, Ship and the release runner are off, the Live menu is hidden, and `isDevRepo` is false for everything |
  | `skillsRepo` (`DEV_AI_SKILLS_REPO`) | owner/name of the agents' skills repository | the skills routes answer 409 "No skills repository is set" |
  | `jiraBase` (`DEV_JIRA_BASE`) | https address of the Jira server | SUSE's Jira (`DEV_SETTINGS_FIXED` in dev-settings.mjs): the server is fixed, not configured (the person, 2026-11-30); set the key only to point elsewhere |
  | `confluenceBase` (`DEV_CONFLUENCE_BASE`) | https address of the Confluence server | SUSE's Confluence (`DEV_SETTINGS_FIXED`): fixed, as Jira's |
  | `jiraQueue` (`DEV_JIRA_QUEUE`) | JSON `{"filters":{"new":<id>,"review":…,"waiting":…,"todo":…,"all":…},"dashboard":<page id>,"teamField":"customfield_<n>","team":"<value>"}` | My Work's Jira widget says no queues are set; triage leaves the team field alone |
  | `releasePlanning` (`DEV_RELEASE_PLANNING`) | JSON `{"page":"<Confluence page id>","dashboard":"owner/name","rancher":"owner/name","dynamicContent":"owner/name"}`: the release planning page and the three repositories the Releases page checks | there is no Releases page, and `GET /releases` says which key is missing |
  | `jiraTriageOwner` (`DEV_JIRA_TRIAGE_OWNER`, `_LABEL`) | the Jira login (and label) a new bug is assigned to, as `login label…` or JSON `{"login","label"}` | the triage step asks who |
  | `instanceAdminOrgs` (`DEV_INSTANCE_ADMIN_ORGS`) | GitHub organization ids, comma-separated, whose members administer every new Rancher instance | only the creator and `dev-instance-admins` |
  | `labPage` (`DEV_LAB_PAGE`) | the id of the Confluence page whose table lists the shared lab instances | `GET /lab` says no lab page is set and reads nothing |
  | `claudeConnection` (no env override: the agent pod reads the ConfigMap itself) | JSON `{"via":"aws"\|"login","workspace":"wrkspc_…","region":"us-east-1"}`: how new conversations connect (claude-connection.mjs); the API key is the Secret `dev-system/claude-platform`, never here | the shared Claude login |

- **Discovered, never asked**: the fork owner and GitHub login (the token's), this Rancher's address
  (`server-url`, filled into an App's empty `rancherUrl`/`startUrl` when it is written), a new instance's
  admin (the creator's own GitHub principal) and its GitHub app (the managing Rancher's `/v3/authconfigs/github`).
- **The person's own**, in their secret store: `GIT_NAME`, `GIT_EMAIL`, `AGENT_ATTRIBUTION` (`none`: the agent
  session's guide forbids AI attribution lines; unset: it says nothing about attribution), and the VPN profile
  (`VPN_REMOTE` as `host:port/proto`, `VPN_PROBE` as `host:port`, beside the credentials). The agent session's
  CLAUDE.md is rendered from `seed/agent/session-claude.md` with these when a pane starts (`session-render.mjs`).
- **A Rancher tool's admin password** is made for each tool as it starts and kept in its Secret
  `rancher-admin` (`tool-password.mjs`); `GET /tools/<workspace>/rancher` answers it as `login`.
- **The guard**, `tests/no-personal-data.test.mjs` (`tests/personal-data-guard.mjs`), reads every tracked file,
  and the packed payloads of the generated ones, for the identifiers in `tests/personal-data-digests.json`
  (salted digests, never the text) and for credential, email, public address, AWS id and organization shapes.
  Add an identifier without writing it down:
  `printf %s "<value>" | node pkg/dev-extension/tests/personal-data-guard.mjs --digest --label "<label>" --edge part`.
  An exception is an entry of `tests/personal-data-allowlist.json` with a reason of 20 or more characters; one
  that excuses nothing fails, and there may be at most ten. Check a commit message with
  `git log -1 --format=%B | node pkg/dev-extension/tests/personal-data-guard.mjs --stdin`.

### The API group

`UI_AGG_GROUP` in `ui-aggregator-api/names.mjs` is the one place the aggregator's API group is spelled; the
page and the aggregator import it or are generated from it. There are two: the first group, under its first
owner's domain, which four allowlist entries (two rules each in names.mjs and its generated copy) excuse, and the
neutral `ui.dev-extension.internal`. A page chooses once, before it reads or installs anything (`install-names.ts`):
the first group only while a cluster has it registered and not the neutral one, so a new installation registers the
neutral one from the start and a cluster set up before keeps the first. The aggregator takes its group from its
Deployment's `UI_AGG_GROUP` env (written only for the neutral group, `ui-aggregator-group.mjs`), and dev-api from
`DEV_UI_AGG_GROUP_VERSION` while it answers, else from discovery (`dev-api/agg-here.mjs`: a dev-api Deployment made
before the variable never gets it, as `ensure` is create-only). The node folder is chosen the same way (`node-folders.mjs`): where the agent pod already
keeps its conversations, else `/var/lib/rancher/dev-extension` for a new installation. Moving a cluster from the
first group to the neutral one is a migration of its own, in two releases, because an APIService nothing serves blocks every namespace
deletion on the cluster: first a release whose aggregator answers both groups (so a rollback to it is safe once
the new APIService exists), then one whose installer creates the new APIService, waits for it to be Available,
moves the page's clients to it, and only then deletes the old one, version-ordered and pin-aware like every
installer here.

## Rules

- **Never run `scripts/publish-local.sh` or `scripts/install-local.sh` from a workspace.** They publish
  and install into the cluster everyone uses; shipping is the owner's.
- **Never push to the public repository** (this repository's name without `-priv`, the `public` remote) except as
  Ship says: `main` with a release, and `charts` and `plugin` only from `scripts/promote-release.mjs`, never a copy of
  this repository's `charts`, and never a tag (Rancher v2.16's clone fetches every tag). Push only when the person asks.
- **Don't change `seed/agent/boot.sh`, `seed/terminal-tools.sh` or `seed/tmux.conf`.** They are hashed
  into the agent pod's template (`agentBootVersion` in `agent.ts`), so a change rolls the pod and ends
  every conversation in it, this one included. Tests pin their hashes.
- **No new `containerPort`.** A Service reaches a port without one, and adding one to a pod's
  template rolls that pod.
- **Comments are full sentences that say why.** What the code does is the code's job.
- No dev server or webpack in the workspace pod (`yarn dev`, `yarn build`, `vue-cli-service serve`): it
  is meant to run nothing, webpack there has OOM-killed workspace pods before, and many at once starve
  the node. The live build is a tool with a pod of its own (below).
- `dev-api/automation-events.mjs` and the automation poll stay byte for byte until step B4c's switch
  (about 2026-11-22): `tests/refactor-stepB4c.test.mjs` pins them.
- Anything you try that writes uses a scratch workspace or conversation, never the owner's.
- **A live build installs and reconciles nothing.** Every `install` and `reconciler` site in
  `tests/page-write-sites.mjs` (step C4's table) begins with `if (CHANNEL === 'live') { return; }`, with
  `CHANNEL` from `channel.ts`: a branch's version can be higher than the release's, so the version order
  would let it win. A new installer gets the same first line; `tests/livedev-phase2.test.mjs` holds it.

## Install, upgrade, first-run & live-dev standards

Every change to this extension must be evaluated against three user journeys before shipping:

1. **Fresh installs & upgrades (`install-state.ts`, `api.ts`, `release-install.ts`)**:
   - Every cluster reconciler must be version-ordered (`VERSION_LABEL` + `installPinned`), conflict-safe, and report failures into `installState` via `noteInstall` — never swallow errors silently.
   - Never let the UI open blocking modals (such as `QuickSetupModal`) or trigger writes before `installState.devApiReachable` is confirmed; show live bootstrap/upgrade progress and disable or gate actions that would fail mid-rollout.
   - Dev is for a single-user Rancher whose one user is a Rancher administrator (the person, 2026-11-30). There are no non-admin states: no card for someone dev-api refuses or for a Rancher where Dev is not set up. A non-admin page only shows the "not answering" card when dev-api gives no answer or a 5xx, and it never polls faster than every 30 s there.
2. **Seamless first start & first use (`QuickSetupModal.vue`, `SecretPromptModal.vue`, `Strata.vue`)**:
   - Keep Quick Start strictly minimal (only what is required to start code fixes and PR reviews). Every ask and setup sheet says two things and no more: one plain line on *what* it is, then one or two sentences on *what it will be used for* from now on (`what` and `why` in `connections.mjs`). Do not say where a value is stored, who can read it or how it is handled; the setup consent card's list of what setup creates is the exception, since it is consent to privileged installs.
   - Optional integrations (Jira, Figma, Confluence, VPN, Notes backup) must prompt on demand at first use with direct token-creation links and required scopes — never dump users in Settings.
   - New features must default safely on fresh installs (automations disabled by default, personal/cost automations omitted, Notes local until opted in).
3. **Live dev safety (`live-feed.ts`, `live-menu.mjs`, `channel.ts`)**:
   - Live dev status, waiting/stall reasons, fallback causes, and backend live states must always be visible in the UI — never leave a user staring at a silent hang or mystery reload.
   - Test both standard mode (`e2e/run.mjs --channel live`) and first-run onboarding (`e2e/specs/09-first-run.mjs`) before shipping.
- **An installer that orders by version reads the release pin** (`dev-system/dev-release`, live dev's
  Phase 5a): right after that guard, `if (await installPinned('<what>')) { return; }` (api.ts), so a pin
  naming another release makes it write nothing. `tests/livedev-phase5a.test.mjs` holds the list: every
  page function that calls `laterThan`, `olderThan` or `shouldRewrite` must be one of the functions that
  ask the pin. And since Phase 5c every version comparison in them gives way to a pin naming this tab's
  own release (`&& !pinnedHere()`): that pin is a rollback to this release, which puts it back over a
  later release's stamp. `tests/livedev-phase5c.test.mjs` holds each comparison to it.

## Live dev (Phases 1 to 5c and "Always on" of `agents/docs/live-dev/plan.md`)

The `extension-live` tool builds one checkout's `pkg/dev-extension`, **`/workspaces/lte-live/dashboard`** (workspace
`lte-live`, a checkout of dev-extension-priv), with webpack `--watch` in a pod of its own (`dev-lte-live-extension-live`),
and serves the last good build. It is always on: dev-api's Lease holder keeps it running there, makes `lte-live`
from main when it is not there, and refuses `POST` and `DELETE /tools/<workspace>/extension-live`. Nobody starts,
stops, moves or leases it, and every save in that checkout is built in seconds.
- `curl -s $CLAUDE_HARNESS_API/live` says where its build is: `state` (waiting, building, ok, failed),
  `build.build` (the last attempt), `build.serving`, `build.startedAt` and the first `errors`. A failed build
  leaves the one before it served.
- The build writes into the tree's `.live/` (its log is `.live/build.log`), and links
  `pkg/dev-extension/.shell`, which git ignores. Leave both alone.
- `curl -s -X POST $CLAUDE_HARNESS_API/live/hold/10` keeps the build served now for ten minutes while you
  measure it; `/live/hold/0` lets go.
- **When it stays broken.** A run whose first build fails, with nothing changed in the checkout for ten minutes,
  goes back a step: its uncommitted changes go into a stash named `live: the build stayed broken ...`
  (`git stash list`; `git stash pop` brings them back) and its last commit is built; if that does not build
  either, the checkout goes to origin/main, and the commit it was on is kept as the branch `live/failed-<time>`.

Who works on it: `lte-live`'s own conversations, and any of the drawer's global conversations, which are told where
the checkout is (`seed/agent/session-claude.md`). From a global conversation, edit the checkout where it is and run
commands in `lte-live`'s pod: `cd /workspaces/lte-live/dashboard && /workspaces/lte-live/bin/dev-shell '<command>'`.

While the build serves, UIPlugin `dev-extension-live` (made by the owner's tab, moved and deleted by dev-api) makes
every tab load it; the served wrapper runs it only in a live tab. A tab's channel is `sessionStorage['dev.channel']`;
`?dev-channel=live` or `stable` sets it and is taken off the URL. `window.__devChannel` says
`{active, wanted, build, fallback, failed}`: which build started its product, the live build's number, and why a live
tab is showing stable. To check your change: wait for the build that has it (`live wait`, or `/live` above), hold it,
open a tab of your own at `<page>?dev-channel=live` in the shared browser (never one of the owner's), and assert
`active: 'live'` and `build` first. A build that throws while it starts sends the tab back to stable with the reason
in `__devChannel.fallback`; it stays stable until it is asked for live again. A live tab shows a "Live" badge in the
top-right corner (drawn by the stable bundle; a click goes back to stable), and a stable tab shows nothing.

**Live reload** (`live-reload.ts`, rules in `live-reload.mjs`): an admin's live tab follows `/live` and reloads itself
onto each build served, and a tab that fell back to stable goes live again on a build it has not tried. Each build is
tried once per tab (`sessionStorage['dev.channel.tried']`), so a build that throws costs one reload. It never reloads
under the person: it waits while the tab is hidden, while a newer build compiles, on a Rancher create/edit/clone
form, while text typed into a textarea (or an input in a dialog) is unsent, while focus is in a field with text, and
for two seconds after a key or click; the badge reads "Live ↻" while a wait lasts. So **hold the build while you
measure** in your own live tab, or it reloads under you when the next save lands. The Dev dropdown's Live section
(`LiveMenu.vue`, admins only) says `#n ready` while a reload waits (its Reload goes now), switches a tab to live,
opens a live tab and goes back to stable. It starts and stops nothing.

**Announcements** are how a release tells people something (the notifications work, 2026-11-27): short files in
`pkg/dev-extension/announcements/`, shipped with the release that makes them true, and shown only as "For your
information" items in the bell's inbox. Never a banner, never a modal. When a release changes something people will
notice, the agent shipping it adds one, in the same commit:
- **One file**, `announcements/<yyyy-mm-dd>-<slug>.md`, with front matter `id` (a lowercase word with dashes that never
  changes: dismissals are kept against it), `title` (one sentence), `since` (the version this release ships, which is
  the one the Ship checklist bumps to), and optionally `until` (a date after which it shows nowhere), `audience`
  (`everyone` or `admins`, ignored while Dev has one person) and `action` (`Label -> <route name>`).
- **A body** of one to three short paragraphs: what changed and what it means for the person, in plain words.
- **At most one per release.** The release's own "Dev <v> is installed / What changed" item is automatic and shows that
  announcement's text under "What changed". Run `node scripts/gen-announcements.mjs`; it refuses a second file with the
  same `since`, a bad name or missing fields, and `--check` fails on a stale generated file.

**Every release says something** (onboarding P5): a line at the top of `release-notes.txt`, `<version> <yyyy-mm-dd>
<summary>`, one or two plain sentences of what a person will notice ("Fixes under the hood; nothing looks different."
when nothing does), the same text as the release commit's subject after `dev-extension <version>: `. The generator
lints it (no `!`, no "successfully", no file, commit or internal word, at most 200 characters) and the tests fail
for a version without one, so a release without a summary is never published. The bundle carries the newest 30
("What changed" works offline and covers skipped releases), and `scripts/release-site.sh` writes the version's line
into the chart as `dev.rancher.io/summary` and `dev.rancher.io/agent-boot`, so Rancher's own index tells Dev what a
newer version changes and whether it restarts the agent, before anyone installs it.

**Updates on somebody else's Rancher** (onboarding P5): a Rancher that installed Dev from a chart site has no release
runner. Settings → Dev version (`components/version/`, words in `release-updates.mjs`, reads and presses in
`release-updates.ts`) reads the chart repository's index through Rancher, offers a newer version to administrators
(the inbox's one `dev-version` item), installs it on a press with release-install.ts's claim and loop, and dev-api's
holder runs the same four checks and the same rollback as the runner (`release-track.mjs`, kept in dev-release beside
the record). Nothing installs itself there, and nothing here changes the owner's cluster, where the runner and its
hand-off go on as they were. `?update=<id>` draws any of its states and failures for a capture.

**Promotion to the public site** (onboarding P5, D2; B1 and B2 of the 2026-12-01 fresh install; the split of 2026-12-03):
a Rancher anywhere else installs Workbench from the public repository (the `public` remote, the README's Quick start),
which publishes two branches, each one commit replaced by every promotion:
- **`charts`, the catalog**: `index.yaml`, `icon.svg` and the chart archives (`assets/dev-extension/dev-extension-<v>.tgz`),
  nothing else, a few KB a version. Rancher reads it as a Helm index at `https://raw.githubusercontent.com/<owner>/<name>/charts`
  (the README's route: index.yaml over https, the index's chart URLs relative to it, no clone) or clones it as a Git
  repository on branch `charts` (the other route). Each chart carries a README (Rancher's DETAIL, from
  `scripts/chart-readme.md`), names the default skills repository, and its icon is `.../charts/icon.svg`.
- **`plugin`, the bundles**: `extensions/dev-extension/<v>/` (files.txt and plugin/) and `<v>.tgz`, about 14 MB a version,
  for exactly the versions the catalog lists, and an empty `.nojekyll`. Rancher never clones it: GitHub Pages serves it
  (set once in the repository's settings: from the `plugin` branch, root, legacy build), and each chart's `endpoint` and
  `compressedEndpoint` are `https://<owner, lowercased>.github.io/<name>/extensions/dev-extension/<v>` (and `.tgz`), fetched
  file by file. **Why Pages** (lap 5's R1, 2026-12-05): until Rancher has cached a UIPlugin it proxies the plugin's files
  from the endpoint, and raw.githubusercontent.com serves `.js` as `text/plain` with `x-content-type-options: nosniff`,
  which Chromium refuses to run, so a Reload pressed a few seconds after the install loaded no Workbench; Pages serves
  it as `application/javascript`. The `.nojekyll` has Pages serve the files as they are: Jekyll drops `_`-prefixed files
  and slows every deploy. The catalog stays on raw.githubusercontent.com, which Rancher reads server side. Charts promoted
  before Pages name the branch's raw files (`https://raw.githubusercontent.com/<owner>/<name>/plugin/...`), which serve
  the same tree, so they stay listed with their bundles and age out with the newest 20; a Rancher that installed one
  fetches its files from there whenever its plugin cache is rebuilt.
- **No tags.** Rancher v2.16 clones a Git repository with go-git under a two-minute limit for the whole clone, and go-git
  fetches every tag the repository advertises, with its history, whatever the branch and depth: with the 367 old
  `dev-extension-0.3.*` tags the clone was 2.8 GB and the repository stayed "Downloading" (2026-12-03). Never push a tag
  to the public repository; the private one keeps its own.

**Never copy this repository's `charts` to it**: those charts point at this cluster's in-cluster address, so the extension
never loads elsewhere, and the site guard refuses them. Once `/live` says a release is `verified`, run
`scripts/promote-release.mjs` with `--github <owner/name>` (`--branch` and `--plugin-branch`, default `charts` and
`plugin`; `--plugin-raw` for the endpoints on the `plugin` branch's raw files instead of Pages; or `--url` and
`--plugin-url` for two https sites that are not GitHub), `--site` and `--plugin-site` (a clone of each branch, or a
directory that does not exist yet), `--skills-repo <owner/name>` (written into the chart; `--no-skills-repo` to publish
without one, which it otherwise refuses) and, when the catalog holds a layout the guard refuses (the first promotion of
the split, whose `charts` still holds the bundles), `--fresh` (both trees from nothing).
It refuses a version that is not verified here, and a GitHub repository that advertises any tag (`git ls-remote --tags`,
anonymously). It reads the verified plugin from the in-cluster repository and lays it out with `release-site.sh` (with
`PLUGIN_URL`, the bundles go to a tree of their own): the publish guard over the tree, the build and the new chart, then
`publish-guard.mjs --site` over both trees as they will be served, which refuses any URL that is not https, a private,
loopback or link-local address, a `*.svc`, `*.cluster.local`, `*.local` or `*.internal` name, an sslip.io or nip.io host,
an icon outside the catalog, a plugin endpoint that is not its own version's on the plugin site (Pages, or for a chart
from before it the raw `plugin` branch, `--legacy-plugin-base`; the newest version on Pages), personal data or a
credential; any file in the catalog but the index, the icon and the chart archives (a bundle above all), a catalog over
2 MB, and a plugin tree that does not hold exactly the listed versions' bundles and an empty `.nojekyll` (which a
`*.github.io` plugin base must have). The sites' own addresses are excused only as whole URLs in the chart and index.
A release whose image Job published the workspace image names it in the bundle, `ghcr.io/<owner>/dev-workspace` by
digest (0.3.1014 was the first): the guard excuses exactly that package by digest, in the bundle only, `<owner>` being
the `--github` repository's (lower case), so another owner's image or the login anywhere else is still refused.
The newest 20 versions are kept on both, each tree one commit on its branch, left in `--site` and `--plugin-site` with
the commit it replaces fetched in (`refs/published`), so the push sends only the new version; helm is `$HELM`, `helm`,
or v3.16.3 fetched and checked against its sha256. It never touches this repository's `charts`, dev-release or the
installed release. A bundle hit the built allowlist excuses by an exact count
(`scripts/publish-guard-allowlist.json`: the SUSE hosts, three in 0.3.876) is recounted when a release changes it. It is
not dev-api's: dev-api has no room left under its size.

Once, before the first promotion of the split: delete every tag from the public repository (the `dev-extension-0.3.*`
tags have GitHub Releases from the old chart workflow, which lose their tag with it):

```bash
cd /workspaces/lte-live/dashboard && /workspaces/lte-live/bin/dev-shell '
set -e
U=$(git remote get-url public); PUB=${U#https://github.com/}; PUB=${PUB%.git}; GH=https://github.com/$PUB.git
git ls-remote --tags --refs "$GH" | cut -f2 > /tmp/public-tags
wc -l < /tmp/public-tags
xargs -n 50 git push --delete "$GH" < /tmp/public-tags
test -z "$(git ls-remote --tags "$GH")" && echo "no tags left"
'
```

Then each promotion, from `lte-live`'s pod (its git credentials), with the version /live says is verified. The clones are
anonymous; the first time, `plugin` does not exist yet, so the block lays out both trees `--fresh` and its lease says
`plugin` must not exist. Pages takes a minute or more to deploy a `plugin` push, so between the two pushes
`scripts/wait-plugin-served.mjs` asks Pages for the version's `files.txt` and `.umd.min.js` every ten seconds until both
answer 200 with the script served as JavaScript, and gives up after ten minutes:

```bash
cd /workspaces/lte-live/dashboard && /workspaces/lte-live/bin/dev-shell '
set -e
V=<version>
set -o pipefail
U=$(git remote get-url public); PUB=${U#https://github.com/}; PUB=${PUB%.git}; GH=https://github.com/$PUB.git
RAW=https://raw.githubusercontent.com/$PUB
PAGES=https://$(printf %s "${PUB%/*}" | tr "[:upper:]" "[:lower:]").github.io/${PUB#*/}
W=$(mktemp -d); SITE=$W/charts; PSITE=$W/plugin
git clone -q --branch charts --single-branch --depth 1 "$GH" "$SITE"
OLD=$(git -C "$SITE" rev-parse HEAD)
POLD=$(git ls-remote --heads "$GH" plugin | cut -f1)
if [ -n "$POLD" ]; then git clone -q --branch plugin --single-branch --depth 1 "$GH" "$PSITE"; FRESH=; else FRESH=--fresh; fi
node scripts/promote-release.mjs --version "$V" --site "$SITE" --plugin-site "$PSITE" --github "$PUB" --skills-repo "${PUB%/*}/ai-skills" $FRESH
grep -q "\"state\": \"promoted\"" "$W/promotion.json"
node scripts/publish-guard.mjs --site "$SITE" --base "$RAW/charts" --plugin-site "$PSITE" --plugin-base "$PAGES" --legacy-plugin-base "$RAW/plugin" --allow-site "$RAW/charts" --allow-site "$PAGES" --allow-site "$RAW/plugin" --allow-value "${PUB%/*}/ai-skills"
grep -E "^ +(icon|version):|^ +- " "$SITE/index.yaml"
tar -xzOf "$SITE/assets/dev-extension/dev-extension-$V.tgz" dev-extension/values.yaml | grep -E "ndpoint|default-skills"
du -sb --exclude=.git "$SITE" "$PSITE"
git -C "$PSITE" push --force-with-lease=plugin:"$POLD" "$GH" plugin:plugin
node scripts/wait-plugin-served.mjs --base "$PAGES" --version "$V"
git -C "$SITE" push --force-with-lease=charts:"$OLD" "$GH" charts:charts
'
```

The block stops at its first failure: `set -e`, `pipefail` for the commands piped into `grep`, and nothing pushed unless
`promotion.json` says `promoted`. Run it as it is: piped through `tail` or `head`, a refused promotion once went on to
both pushes (0.3.1014's, which pushed nothing new only because the trees had not changed). The bundles go first, and
the catalog only once Pages serves them, so the catalog never lists a version whose bundle is not served. If the wait gives up, `charts` is not pushed and nothing lists the new bundle: say so, check the repository's
"pages build and deployment" run, and run the block again once Pages serves. A script served with any type but
JavaScript stops the wait at once, since waiting does not change it. Each push replaces a branch of one commit, so it is
always a force-push; the lease is the sha the clone saw (empty: the branch must not exist yet), so a branch that moved
since is refused rather than overwritten. If the `charts` push is refused, run the block again: the next promotion drops
a bundle no chart lists. After the push, `curl -sf "$RAW/charts/index.yaml"` lists the version within a few minutes
(GitHub's cache), and a Rancher that added the repository lists it once it reads it again.

**Ship** is the owner's, and only when the person asks for it: there is no Ship button. Follow the release checklist
in order, and stop at the first step that fails: the shipper's secret store has `GIT_NAME`, `GIT_EMAIL` and
`AGENT_ATTRIBUTION`, and `VPN_REMOTE` when it has `VPN_USERNAME` (a release reads them instead of values it used to
carry; dev-api's Ship check refuses without them, `releaseVerifyOwnerRefusal`), and the cluster has
`dev-system/dev-settings`; rebase on origin/main, every generator with nothing stale, the
tests, the version one patch above main's and the charts index's newest, one commit, `git push origin HEAD:main` and
`git push public HEAD:main` (the public repository's `main` is the same commit; its `charts` and `plugin` only ever come
from a promotion, below, and it carries no tags), then `POST $CLAUDE_HARNESS_API/live/shipped {"sha": ...}` from `lte-live`'s pod. dev-api's release runner then builds
that commit in Job `dev-release-<version>` in `lte-live`'s namespace, as its account: the tests, `build-pkg`,
`scripts/release-site.sh`, and a push of `charts`, but only if the commit is on main. `/live`'s `release` follows
it. Last, and by hand: once `/live` says the release is `verified`, promote it into the public repository's `charts`
with the commands in "Promotion to the public site" above (promote, check, force-push `plugin`, wait until Pages serves
it, then force-push `charts`, each with its lease; the first time, delete the public repository's tags before); a
release that is not promoted stays on this cluster only, and nothing promotes by itself. Never push this repository's `charts`, or a tag, to the public repository. Commit only with a commit email in the checkout (`git config user.email`, which provisioning sets from GIT_EMAIL in
the owner's secret stores): with none, stop and tell the person rather than commit as nobody. Never run
publish-local.sh or install-local.sh.

Since Phase 5c the rest is the owner's open admin page, not yours and not dev-api's: it installs the published release
as the person (`release-install.ts`, install-local.sh's loop in the page, its claim in `dev-system/dev-release` so
that one tab of several does it), and the runner checks that every piece took it (the three source labels, dev-api's
GET /, the aggregator's `/status.release`, agents-api's seed). Checks still failing ten minutes after the first page
of the release loaded (25 when only the seed's is left and agents-api's restart was held for running replies) pin the
last good release, an admin page upgrades back to it, and that release's pages put it
back. `/live`'s `release` says each step, and the Dev dropdown's Live section draws it, with the pin and its Clear. A
release you shipped that is rolled back is still in `charts`; the next Ship goes above it.
