# dev-extension: the proposed data model

> Kept as the design behind the code's step numbers and finding ids. The analysis it was built on (a
> description of the model at 0.3.749 and three critiques of it) is no longer kept: what of it matters is
> restated here, under the ids below. The Focus page it mentions was removed from main; the `focus`
> branch keeps it.

Source snapshot: `/tmp/claude-1000/dx-model/pkg/dev-extension` (read-only). All `file:line` cites are relative to
that directory; `server.mjs` means `dev-api/server.mjs`. This document builds on a description of the model at
that snapshot (the "current model") and three critiques of it. They are cited as:
- **DD-n**: the deduplication critique's finding n.
- **CA-n**: the service-calls critique's finding n.
- **CO-n**: the consistency critique's finding n.

Goals: deduplicate, make fewer service calls, and improve consistency, without losing a feature. Every number
below uses the current model's assumptions (its §3.3), made precise as "scenario S" in CA §0:
- one visible tab on a workspace page (sidebar, WorkspaceDetail, WorkspaceRail, inline WorkspaceTools);
- 30 local workspaces;
- 3 clusters;
- 40 GitHub items;
- about 5 working agents;
- dev-api with 1 replica, holding the lease.

---

## 0. Reconciling the three critiques

### 0.1 What all three agree on (adopted as is)

- The registrar's heartbeat must stop counting as news, and pages must use the frame instead of re-reading it
  (DD-1, CA-1, CO-6).
- Agent state becomes one fact, computed in dev-api, pushed, and taken by the browser (DD-2, CA-4b, CO-3).
- The stage has one writer, dev-api, with a new `PUT /workspaces/{n}/stage` route; the browser's stage writer and
  fallback derivations go (DD-3, CO-1, CO-4).
- Jira bug stages are derived in dev-api (DD-3, CO-12).
- The browser's reconcilers move to dev-api (DD-4, CA-3, CO-11):
  - terminal scripts and RBAC;
  - renders and finalizer release;
  - the skill rollout.
- Dead paths are deleted: automation claims and `/workspaces/coded` (DD-4c/e, CA-12).

### 0.2 Where they differ, and the decision

| # | Topic | DD | CA | CO | Decision | Why |
|---|---|---|---|---|---|---|
| 1 | What a doorbell does | Post the row and fold it without an exec | Exec `states-all` on the doorbell; debounce, then a trailing rerun | Add `UserPromptSubmit`; single-flight coalesces | **CA's.** The doorbell carries `{id, born, event}` only as a hint. dev-api re-reads with one coalesced exec | `activityBucket` needs `alive`, `wroteAgo`, `subAgo` and `resting` (chat-state.mjs:1354-1440), and a hook knows none of them. Folding the row alone would bring back the subagent flicker that chat-state.mjs:1395-1407 describes. dev-api's exec count stays roughly flat (about 13 a minute); the saving is the browser's |
| 2 | Registrar fallback | Keep the heartbeat so the live fallback still works | Rename `at` to `checkedAt`; write the CM on change or every 60 s | `{rev, changedAt, checkedAt}`, show "as of", drop the live derivation | **CO's.** Frames carry the rows and `checkedAt`. `listAllWorkspacesLive` is deleted | The live derivation does not know `.workspace-deleting.json`, so it brings deleted rows back (CO-6; server.mjs:13275-13277). A dead dev-api already shows up as a dead hub stream |
| 3 | The registrar ConfigMap | Keep it as the persisted copy | Write it on change | Write it on change | Write on change for one release, then retire it (open question 3) | Its only readers are the browser (api.ts:852) and dev-api itself (server.mjs:7739, 14296). No seed script reads it |
| 4 | The state-api's future | Keep `/chat`, `/report`, `/origins`; drop the `states` watches | Interim: answer `states:<ws>` from the cached `states-all` | The feed is needed only by an open chat | It serves the open chat (long-poll) and on-demand reads. Every feed watch goes in step 8. Do CA-4c only if step 8 slips | One pipeline for agent state |
| 5 | Stage events for automations | Delete `watchStageStore` and `slimStages`; the writer emits them | - | - | **DD's.** Keep the watch for one release | With one writer, the watch only reads back its own writes (server.mjs:10812) |
| 6 | Personal queue | Store-backed, per-owner watch sets, events from store diffs (L) | Serve it from the events-poll snapshot (M) | - | **Both, in order.** CA's is step 16 and DD's is step 20 | CA's can ship now. DD's removes the second copy of PR data, and the snapshot must not become a permanent source |
| 7 | Prefs | A one-sweep memo | A cache invalidated by `savePrefs` | A dev-api `PATCH /prefs` with key-level operations, pushed | **CO's** | A cache does not fix lost updates between tabs (CO-8). A push removes the per-sweep GET anyway |
| 8 | Conversation writes | All of them through dev-api, typing included | Memo pod names; keep browser exec | - | Lifecycle writes move now (step 18). Typing moves once its latency is measured. TTY and image chunks stay in the browser | Id allocation racing between two writers is the real defect. Typing is latency-sensitive |
| 9 | Review-file topic | One `/review` topic (comments, drafts and run) | - | A `/comments` topic plus an atomic submit route | One review-doc topic **plus** CO's atomic submit | Three small files in one directory that change together on submit: one frame, one `rev` |
| 10 | Lease | Gate `listingTick` on the lease | - | A k8s Lease or `O_EXCL`, and forward writes | A `coordination.k8s.io` Lease, with writes forwarded to the holder | The hostPath is node-local (server.mjs:6294-6302), so a file lease is only safe on one node. Renewing costs about 4 writes a minute |
| 11 | Cluster room | A dev-api `/system/clusters` topic | One shared `/v3/clusters`, stats first, `local` from `/system/stats` | - | **CA's** | dev-api has no RBAC on downstream clusters (DD-9 risk) |
| 12 | `autoStopIdle` | - | A no-op for `lte-*`; keep it for legacy or delete it | Move it to dev-api with presence, or retire it | Retire it if no legacy workspaces remain; otherwise CO's presence route (open question 2) | No feature is lost either way |
| 13 | Baseline numbers | model: about 320 a minute from the browser, 105 from dev-api | about 348 and 153 | - | **CA's** | CA adds WorkspaceDetail, the forced LISTs and the always-mounted `/vpn` and `/tools` pumps, each re-read in source (CA §1) |
| 14 | How many agent-state algorithms | 3: A, B, and a shell copy; D is a mapping | 2 | 2 | **DD's** | conversations.ts:367-439 has already drifted on `subAgo` (DD §0.1) |

### 0.3 Additions not in any critique

Each one follows from the principles below and is marked *(new)* where it appears.
- **state-api is started by the agent pod.** `seed/agent/boot.sh` has no step for it today; a browser exec starts it
  (pod-state.ts:217-227). That makes it a browser reconciler (the current model's §6.7).
- **The first message counts as delivered when the `UserPromptSubmit` doorbell for that `id@born` arrives.** Today it
  is an exec every 3 s for up to 120 s (server.mjs:12788-12828). A slow check for `nopane` remains, and so does
  the 120 s type-in fallback.
- **`/workspaces/status` carries `branch`, `coded` and a new `head`.** The tick already reads them from disk
  (`branchState`, server.mjs:11487). The rail then runs `git log` only when `head` moves.
- **Step 0 instruments calls**, so that every later step proves its saving.

### 0.4 Corrections to the current model this proposal relies on

- `conversationPane` reads tmux in the workspace pod, which is the wrong one (DD §0.5).
- Focus's `ciOf` drops the repo (DD §0.6).
- `findAll` with `force: true` makes a real request (DD §0.2).
- `refreshCoded` is dead while dev-api serves statuses (CA §1.8).
- Hidden tabs do full work (CA §1.5).
- `sessions.sh end` leaves `<id>.*` files behind (CO, corrections).
- `/vpn` makes four secret-store LISTs, not one (CA §1.3).
- `workspace-setup.mjs` and `github-store.mjs` live in `dev-api/` (CO, corrections).

---

## 1. Principles

1. **One writer per record.** Each durable record has exactly one process that writes it:
   - the dev-api lease holder, for cluster and derived state;
   - `sessions.sh`, for conversation files;
   - the claude hooks, for hook files;
   - the person, for what they edit (Settings secrets, automation definitions, Rancher objects).

   Browsers change shared state only through a dev-api route. The one browser-only write left is minting a Rancher
   token, which is claimed first so that only one tab mints it.
2. **dev-api is the only client of GitHub and Jira**, and keeps the only cache of each. Pages never call
   api.github.com.
3. **Derive each fact once, in dev-api.** Stage, agent state, workspace identity and the personal queue are each
   computed by one function from the shared `*.mjs` modules, in one process. The browser renders them and does not
   recompute them.
4. **Watch and listen; do not re-list.** dev-api learns about:
   - k8s objects from one informer;
   - agents from hook doorbells, plus a 30 s sweep for what hooks cannot see;
   - GitHub from the clock and the feeds.

   No timer re-reads a thing that announces its own changes.
5. **Publish the value on write.** The function that persists a record publishes it, with its data, in the same
   call. Pumps stay only as slow floors. A page applies a frame and never answers it with a re-read.
6. **Version and identify every record.**
   - Each record has a `rev`, monotonic and owned by its writer.
   - Each record has a `gen`: the Installation `uid`, or the conversation's `born` stamp.
   - Identity is explicit. A PR is `owner/name#n`, and a workspace's kind, PR, issue and repo are labels, never parsed
     from its name.
   - A store applies only newer revs of the same gen.
   - A write route answers with the new record (read your writes).
7. **Say stale; do not fall back.** Every topic carries `checkedAt` and `error`. A page shows "as of hh:mm" instead
   of switching to a second derivation. sessionStorage and localStorage are cold-start hints, replaced by the first
   frame.
8. **Unseen means idle.** A hidden tab keeps the last frame per topic and does no timed work. Side effects that run
   once per tab today belong to the lease holder, or are claimed once.

---

## 2. Proposed entities

Freshness legend:
- **push**: published by the writer on change.
- **floor N s**: the hub's fallback pump.
- **watch**: a k8s watch held by dev-api's informer.

### 2.1 Workspace and its records

| Entity | The one source of truth (its writer) | Copies that remain, and why | Freshness |
|---|---|---|---|
| **Installation** (the workspace) | AppInstance on `local`. Written by dev-api: create (server.mjs:12395-12415), role (server.mjs:13202), finalizer (server.mjs:9125-9140). It gains the labels `dev.rancher.io/kind`, `/pr`, `/issue`, `/bug`, `/repo` and `/leased`, and an `owner` sent by the browser (CO-10, CO-15). The browser renders only Rancher instances and `provisionCluster` ones (server.mjs:9161) | The informer cache in dev-api, which replaces about 19 LISTs a minute (DD-5, CA-5). The Rancher Vuex store (apps.ts:112), for the Apps Plus pages | watch; re-list on expiry or 410, as server.mjs:10822-10830 already does |
| **Namespace, Deployment, pod, RBAC, `dev-terminal` CM** | k8s. Written by dev-api setup (server.mjs:12474-12510); the informer repairs a missing `dev-terminal` (DD-4a) | The informer cache. A browser memo of pod names, 60 s, for exec (CA-4a) | watch |
| **Registrar row list** | dev-api memory, built from: the informer, `.workspace-deleting.json`, setup records (provisional rows) and the downstream CM. Document: `{rev, changedAt, checkedAt, workspaces[]}`. Rows carry the identity labels | The CM `dev-workspaces`, written on content change only and kept for one release (old tabs read it, api.ts:852). localStorage `dev-extension.nav`, as a cold-start hint (DevSidebar.vue:116-153) | push on change; `checkedAt` is not news (news.mjs:28); floor 60 s |
| **Setup record** | `.workspace-setup/<ws>.json` (dev-api/workspace-setup.mjs:262-330), written by dev-api. It gains `needs.claimedBy` and `claimedAt` for the token mint (CO-11) | `wsSetup.records`. Browser `workspaceSetups`, applied when `rev` is greater (CO, rule 4) | push (server.mjs:12109) |
| **Once key, deleting record** | files, dev-api only. Unchanged | none | - |
| **Tree, branch, coded, head** | git files on the shared disk, read by dev-api `branchState` (dev-api/branch-state.mjs:54) during the tick (server.mjs:11487) | Carried on the status *(new)*. The rail runs `git log` by exec only when `head` changes. Review's diff stays an on-demand, visibility-gated exec | status tick |
| **Status** | The dev-api status tick (server.mjs:11460-11549), the only derivation. It covers Jira bugs (CO-12) and includes `agent` (DD-2). Document: `{at, holder, statuses{name: {rev, gen, stage, manual, agent, branch, head, coded, pr, readAt, error, …}}}` (CO-7) | `statuses.json`, to warm a restart. Browser `workspaceStatusStore`, applied when `rev` is greater and `gen` matches; names missing from a full document are deleted. sessionStorage, as a hint | push on change; tick every 15 s, plus a 300 ms kick on every input event |
| **Stage record** | CM `dev-workspace-stages`. Its only writer is dev-api: `writeDerivedStages` (server.mjs:11411-11450) and `PUT /workspaces/{n}/stage`. A manual record carries `basis`, the hard derivation at the moment of the choice (CO-1) | `wsStatus.stored`. Nothing in the browser: the stages.ts cache and `state.json.stages` are deleted | written on change; the writer emits `stage.changed` |

### 2.2 Conversations and agent state

| Entity | The one source of truth (its writer) | Copies that remain, and why | Freshness |
|---|---|---|---|
| **Conversation** (`p-<ws>-<n>`, `agent-<n>`) | The agent pod's `/workspace/sessions/<id>/`, written by `sessions.sh`. Only dev-api routes call it (DD-8). `new` writes `born`. `end` moves every `<id>.*` file to `.ended/<id>@<epoch>/` (CO-2) | The snapshot item (below), keyed `id@born`. The setup record's `conversations[]` | doorbell |
| **Hook state and event log** | `sessions/<id>.state.json`, now carrying `born`, written by chat-hook (seed/chat-hook.mjs:50-135) | Read by `sessions.sh states-all`, which gains `subAgo`, `title` and `cli` columns (DD §0.1, DD-2) | hook |
| **Transcript** | claude CLI. Unchanged | The open chat's offset, read by long-poll | long-poll |
| **First message** | `.queue/<id>`, written by dev-api only | The setup record's `prompt`, until delivered | *(new)* delivered on the `UserPromptSubmit` doorbell for `id@born`; a `nopane` check every 15 s; type-in at 120 s |
| **Staged context, origin** | `.context.md` and `.by`, written by a dev-api route | none | - |
| **Conversation snapshot**, including the agent state word | dev-api memory, folded by `listingTick` with `activityBucket` imported from chat-state.mjs, so there is one algorithm. Only the lease holder runs it (DD-5) | The CM `dev-conversations`, written on change and debounced to about 10 s, for restarts and handoff. The browser conversations store, from `/conversations`. A per-workspace `agent` on `/workspaces/status` | Doorbells on `UserPromptSubmit`, Stop, Notification and SessionEnd trigger one coalesced exec with a trailing rerun (CA-6). Plus the 30 s sweep. push |
| **Open-chat detail** (`deriveState`, chat-state.mjs:760) | The open chat only. It reads transcript content, which is a different input, so it stays | - | long-poll |
| **state-api** | The agent pod, started by `boot.sh` *(new)*. It serves only the `/chat` long-poll (`wait=8000`, CA-10) and on-demand `/report`, `/origins` and `/queued` | The browser's `pod-state.ts` keeps only the request half | long-poll |

### 2.3 GitHub

| Entity | The one source of truth (its writer) | Copies that remain, and why | Freshness |
|---|---|---|---|
| **PR / issue** | The dev-api store `ghStore.items`, keyed `owner/name#n` (dev-api/github-store.mjs:85-106), the only GitHub client. `isWanted` (github-store.mjs:128-130) widens to watch-set items in step 20 (DD-6b) | `.github-store/items/*.json`, for restarts. Browser `githubStore.items` | Clock every 20 s; it gains `mergeable`, `mergeStateStatus` and `reviewDecision` (CA-9). Feeds every 60 s with ETags; an event's type picks which parts are read. Open PRs are revalidated hourly, closed ones never. Confirm reads follow writes. push |
| **CI checks** | The store's `checkRuns` and `statuses` parts, gaining `id`, `output.title`, `output.summary` and `annotations_count` (DD-6a) | none. `/ci` is served from the store; the annotation and log routes stay live | as the item |
| **Review doc** (comments, reply drafts, run) | `.artifacts/<owner>__<name>-pr-<n>/review/`, with `pr-<n>` read as a fallback (DD-7, CO-5). Written by dev-api routes; agents use the routes, and an `fs.watch` catches direct edits. The document has a `rev`. Submit is one route (CO-9) | The browser review store, from `/my-work/pr/{owner}/{name}/{n}/review` | push on write |
| **PR detail view** | Composed in the page from the item frame plus the review frame. The `GET /my-work/pr/…` composite stays, uncached, for agents and cold reads | none: the `prDetail` 25 s cache is deleted | push |
| **Personal queue** | Membership comes from the dev-api events poll's searches, kept per owner as `roles.watch` (server.mjs:4780-4796). Content comes from store items (step 20); until then, from the poll snapshot (step 16) | The `/my-work/queue` topic, a projection | Poll every 3 min, woken early by feed concerns (server.mjs:5097), plus store pushes |
| **Linked / branch PR of a fix** | The status tick (server.mjs:11294-11318) | The status's `pr`. The browser copies are deleted (github.ts:890-1044) | 15 or 60 min, unchanged |
| **Dependabot data** | Unchanged (uncached route reads) | - | on demand |

### 2.4 Jira

| Entity | The one source of truth (its writer) | Copies that remain, and why | Freshness |
|---|---|---|---|
| **Jira ticket** | Jira, with dev-api as the only client | `/my-work/jira/queue`: `myself` plus the six filters, cached 60 s and shared (CA-11). A bug workspace's status is read in the tick, once per bug per 5 min in total (CO-12) | push; floor 60 s |
| **Triage proposal, change log** | Files. Unchanged | `/my-work/jira/changes` leaves `WATCHABLE`; the route stays | - |

### 2.5 Automations

| Entity | The one source of truth (its writer) | Copies that remain, and why | Freshness |
|---|---|---|---|
| **Definition** | CM `dev-agent-<name>`, written by the person in AgentEdit | dev-api's informer cache, which replaces the 10 s cache. A new `/automations/defs` topic replaces AutomationsTab's 15 s Steve list (AutomationsTab.vue:131) | watch |
| **Event** | `events.jsonl`, written by the lease holder. Sources: store diffs (step 20; the poll until then), the stage writer, resource watches, cron | `auto.events` | floor 3 s (memory) |
| **Run / attempt** | `runs/<name>.json` plus a run directory. The `kind: review` claim branches are gone (DD-4c) | - | floor 2 s (memory) |
| **Automation state** | `state.json`, without `stages` (step 9) and without `github.items` (step 20) | `auto.state` | - |
| **Lease** | A `coordination.k8s.io` Lease in `dev-system`; its holder identity names the pod and its IP (CO-13) | `auto.holder` | renew every 15 s, valid 45 s |
| **Team** | `state.json.team`. Unchanged | `TEAM` in each run's env | - |

### 2.6 Person-scoped records

| Entity | The one source of truth (its writer) | Copies that remain, and why | Freshness |
|---|---|---|---|
| **Owner identity** | The Rancher principal. The browser sends `owner` with every write. dev-api tries a caller it can place first, then the explicit owner, then today's fallback (CO-15) | `secretOwner`, for the page's lifetime | - |
| **Prefs** | CM `dev-prefs-<owner>`. The only writer is dev-api's `PATCH /prefs`, with key-level operations and a 409 retry (CO-8) | The browser prefs store, from `/prefs` | push on write |
| **Secrets** | `dev-secrets-<owner>`, written by Settings. Unchanged | dev-api makes one store LIST, cached 30 s and shared by every key and caller (CA-7). The browser reads `GH_TOKEN` only on Settings, because no direct GitHub calls remain | 30 s |
| **Rancher token for a workspace** | Minted by the browser, the one exception. A tab claims the setup's `needs` first (CO-11) | `wsSetup.tokens`, and `.env` | on claim |
| **Focus config** | CM `dev-focus`, written by dev-api `PUT /focus` | `/focus`, pushed on PUT | push |
| **Focus cards** | The bundle plus `dev-card-*` CMs. Unchanged; the browser's own k8s watch stays | `loadedCards` | watch |
| **Focus deck state** | Prefs `focus.*`, through `PATCH /prefs`. Awaiting entries are keyed `id@born` (CO-2) | - | push |
| **Strata; skills and prompts** | Unchanged. The seed rollout moves to the lease holder (DD-4d) | - | - |

### 2.7 Infrastructure-facing entities

| Entity | The one source of truth (its writer) | Copies that remain, and why | Freshness |
|---|---|---|---|
| **Ranchers, clusters, apps** | Derived in the browser in one 60 s sweep. The sweep shares one `/v3/clusters` read and caches instances that are already ready for 5 min (CA-3) | localStorage, for the cold draw | 60 s while visible |
| **Cluster room** | `local`: dev-api's `/system/stats` (already pushed). Downstream: the browser sweep, which reads `/v1/pods` only when stats fail (CA-3) | - | 10 s / 60 s |
| **Tool lease** | The namespace. Unchanged | The informer cache. `/tools/<ws>` is published on start, stop, renew and reap. Its floor is 10 s only while a tool is starting, 60 s otherwise; `rancherMaster()` is memoized for 30 s (CA-8) | push |
| **VPN** | CM `dev-vpn-state`, held in memory and published on every route that writes it. The floor is 5 s only while starting, needing a login or connecting; 60 s otherwise. Whether the Deployment exists comes from the informer (CA-7) | - | push |
| **Share / preview** | Unchanged, apart from the visibility gate (CA-2) | - | 8 s while visible |
| **Artifacts** | Files with one keeper, `captureArtifacts` in dev-api/housekeeping.mjs, called by `removeTree` and `sweepOnce`. The agent's `keep-artifacts.sh` loop goes (DD-10) | One `.set.json` shape | about 10 min |
| **Housekeeping** | dev-api. Unchanged | The browser fallback, unchanged | - |

---

## 3. Proposed services and calls

### 3.1 Hub topics after the change

| Topic | Payload | Published by (on write) | Floor | Watched by |
|---|---|---|---|---|
| `/registrar` | `{rev, changedAt, checkedAt, workspaces[]}`, rows with labels | informer events, delete, a setup's create | 60 s | sidebar, WorkspaceDetail, Workspaces, MyWork, Focus |
| `/workspaces/status` | `{at, holder, statuses}`, each with `rev`, `gen`, `agent`, `manual`, `head`, `error` | the status tick, on change | 15 s | sidebar, rail, MyWork, Focus |
| `/workspaces/setup`, `/workspaces/<n>/setup` | setup records | `wsSetupSave` (already) | 15 s | sidebar, rail |
| `/conversations` (optionally `?workspace=`) | items `{id, born, workspace, state, stops, asks, title, cli, changedAt}` | `listingTick`, on change | 60 s | rail tabs, drawer, Focus |
| `/github/items`, `/github/items/o/r/n` | the item, with `rev` and detail | `ghStoreChanged` (already) | 60 s | rail, PR tab, Focus |
| `/my-work/pr/o/r/n/review` | `{rev, comments, replies, run}` | the review routes and an `fs.watch` | 30 s | PR tab, rail, Focus review |
| `/my-work/queue` | lines grouped by role, for the owner | the poll, or a store change | 60 s | MyWork, Focus |
| `/my-work/jira/queue` | `myself` plus the filter results | its 60 s refresh while watched | 60 s | MyWork Jira tab |
| `/prefs` | the owner's prefs | `PATCH /prefs` | 60 s | every page that reads prefs |
| `/focus` | Focus config | `PUT /focus` | 60 s | Focus |
| `/tools/<ws>` | leases and readiness | start, stop, renew, reap | 10 s while starting, else 60 s | WorkspaceTools |
| `/vpn` | phase, asks | the VPN routes | 5 s while changing, else 60 s | DevShell |
| `/automations/events`, `/status`, `/runs/<id>`, `/defs` | from memory | existing pumps; defs from the informer | 2-3 s | Automations pages |
| `/system/stats`, `/system/usage` | unchanged | - | 10 s / 60 s | sidebar |

These leave `WATCHABLE` (server.mjs:9466-9499). Their GET routes stay for agents:
- `/workspaces`, which is unwatched and covered by `/registrar`;
- `/my-work/pr/{n}`, which is matched on the number alone and is a cross-repo leak (DD-7);
- `/my-work/pr/{n}/comments`, `/comments/revision` and `/review-run`, which `…/review` replaces;
- `/my-work/jira/changes` and `/github/status`, both unwatched.

### 3.2 Routes

- **Added:**
  - `PUT /workspaces/{n}/stage` (`{stage}` or `null`)
  - `PATCH /prefs`
  - `POST /my-work/pr/{o}/{r}/{n}/review/submit`
  - `POST /conversations` (new, fork, start pane)
  - `POST /conversations/{id}/send`
  - `PUT /conversations/{id}/title`
  - `DELETE /conversations/{id}`
  - `POST /workspaces/{n}/rancher-token/claim`
  - `GET /my-work/queue`
  - `GET /my-work/jira/queue`
  - `GET /automations/defs`
  - `GET /workspaces/for?repo=&pr=`
  - `GET /system/calls` (step 0)
- **Changed:**
  - The doorbell `POST /conversations/refresh` takes `{id, born, event}`.
  - `POST /workspaces` takes `owner` and answers 409 on a repo mismatch (CO-5).
  - Write routes answer with the new record and its `rev`.
  - `/github/write` takes the GraphQL `setIssueStatus` mutation into its allowlist (github.ts:699-735).
  - Non-holders forward writes to the holder (CO-13).
- **Removed:**
  - `/automations/claims`, plus the claim and report routes (server.mjs:7711-7713);
  - `/workspaces/coded`.

  The number-only review routes stay as aliases for one release, because skills call them (open question 6).

### 3.3 Steady-state calls per minute (scenario S)

"Current" is shown as model §3.3 / CA §0 where the two differ; CA's figure is the re-checked one (§0.2 row 13).

| Caller to callee | Current | Proposed | What removes it (step) |
|---|---|---|---|
| **Browser to apiserver and dev-api, one visible workspace page** | **~320 / ~348** | **~13** | 2, 3, 4, 8, 10 |
| Sidebar sweep | ~265 / ~270 (5 runs × 54) | ~8 (one 60 s sweep: `/v3/clusters`, downstream stats, cached Ranchers, ensures) | 3, 4, 10 |
| Gated reads that ride the sweep (claims, coded, seed version) | ~6 | 0 | 4 |
| WorkspaceDetail on each frame | not counted / ~24 | ~1 | 3 |
| Rail `refreshStatus` and `refreshLive` pod LISTs | ~36 | 0 | 8 |
| Rail evidence | ~12 | ~3 (report, media; `git log` only on `head`) | 8, 14 |
| Pod-name lookups for actions | inside the rows above | ~1 | 4 |
| Bug-workspace Jira status | ~1 | 0 | 9 |
| **Each additional hidden tab** | **~350** | **~0** | 2 |
| **dev-api to apiserver** | **~105 / ~153** | **~17** | 3, 5, 7, 10, 12 |
| Installation, namespace, deployment and pod LISTs | ~45 | ~1 (informer re-lists) | 10 |
| Registrar CM write plus pump read-back | 16 | ~0.2 | 3 |
| Conversation path (pod lists, CM reads and writes) | ~24-35 | ≤6 CM patches (debounced) | 7, 10 |
| `/vpn` pump (CM, 4 secret LISTs, Deployment) | ~32 | ~0 while off | 5 |
| `/tools/<ws>` pump | ~30 | ~2 | 5, 10 |
| Automation definitions, stage fallback | ~7 | 0 | 9, 10 |
| Secrets, `callerOf` | ~4 | ~2 | 5 |
| Lease renewals | 0 (a file every 5 s) | 4 | 12 |
| **dev-api to the agent pod (exec)** | ~12 | ~13 (doorbells now include `UserPromptSubmit`, coalesced) | 7 |
| **dev-api in-cluster HTTP** (VPN Service, master host) | ~24 | ~2 | 5 |
| **`sessions.sh` runs in the agent pod** | ~108 (~96 state-api feed + ~12 dev-api) | ~14 | 7, 8 |
| **dev-api to GitHub** | **~60 / ~65** | **~19** | 15 |
| Revalidation | ~32-36 | ~3 (open PRs hourly) | 15 |
| Drains and rechecks | ~10-24 | ~6 (only the parts that moved) | 15 |
| Feeds, clock, events poll, ai-skills HEAD, relinks | ~10 | ~10 | - |
| **Browser to api.github.com** (MyWork closed) | 0 | 0 | - |

Totals for scenario S:
- **Requests through the apiserver** (browser, dev-api and exec): about **513 → 43** a minute.
- **GitHub:** about **65 → 19**.
- **Scripts in the agent pod:** about **108 → 14**.

Per opened view, on top of S:

| View | Current | Proposed | Step |
|---|---|---|---|
| MyWork visible | 2-4 GraphQL, 2 secret GETs, 14 Jira on its tab, 2 registrar reads | 0 GraphQL, 0 secret, ~1 Jira (shared), 0 registrar | 3, 16 |
| Focus open | 12 CM GETs a minute in dev-api, plus registrar, prefs, GraphQL and conversations on each load | ~0 timed; a load is the current frames | 7, 13, 16 |
| Each open chat | 80 (40 pod LISTs + 40 `/chat`) | ~8 idle, ~20 busy | 4, 19 |
| Open Share tab | ~60 HTTP + 15 execs | the same while visible, 0 when hidden | 2 |
| Each further tab | linear in tabs | ~0 when hidden; dev-api pushes are shared | 2 |

### 3.4 What remains on a timer

| Owner | Timer |
|---|---|
| Browser | the 60 s sidebar sweep (cluster room and Ranchers); the rail's 60 s evidence beat; an open chat's long-poll; Share's 8 s while visible |
| dev-api | the 15 s status tick; the 30 s conversation sweep; the GitHub clock (20 s), feeds (60 s), events poll (3 min) and hourly revalidation; the Lease renewal (15 s); the slow hub floors |
| Agent pod | `rest-idle`, daily `dedupe-trees` and `git-store`; `registrar-state.sh` only while a workspace is downstream |

---

## 4. What gets deleted or merged

Line counts are estimates: the critiques' where they gave one, mine otherwise.

| # | What | Kind | Where | Lines | Replaced by | Step |
|---|---|---|---|---|---|---|
| 1 | Registrar Steve re-reads and `listAllWorkspacesLive` | browser reads | api.ts:841-905, plus callers in MyWork, Focus, Workspaces, WorkspaceDetail, reviews.ts, skills.ts | -80 | the `/registrar` frame | 3 |
| 2 | Browser agent-state copies: `refreshAgents`, `agentConversations`, `workspaceAgentStates`, `statesFromSnapshot`, `conversationStatesByExec`, the bucket path of `sessionStates`, `RANK` | module | workspace-status.ts:445-531; conversations.ts:282-439; agent.ts:540-600 | -210 | status `agent`, `/conversations` | 8 |
| 3 | dev-api copy A, `conversationState` | module | server.mjs:6408-6496 | -90 | imported `activityBucket` | 8 |
| 4 | The rail's 15 s `refreshStatus(false)` and `refreshLive` | timers | WorkspaceRail.vue:997-1000, 3138 | -40 | pushes | 8 |
| 5 | state-api feed watches and the browser feed client | module | pod-state.ts:493-700; seed/agent/state-api.mjs:952-1018 | -250 | `/conversations`, on-demand `/report` | 8 |
| 6 | The browser's stage write half and cache | store | stages.ts:63-250 | -150 | `PUT /workspaces/{n}/stage` | 9 |
| 7 | The browser's stage fallback derivation and `readStale` | module | workspace-status.ts:599-697, 801-923 | -200 | the status tick | 9 |
| 8 | `refreshCoded` and `/workspaces/coded` | timer and route | workspace-status.ts:707-740; server.mjs:7380 | -40 | the status's `coded` | 4 |
| 9 | `watchStageStore`, `takeStages`, `slimStages` | dev-api watch | server.mjs:10765-10840 | -80 | events emitted by the writer | 9 |
| 10 | Browser terminal scripts and RBAC ensures | reconciler | api.ts:1058-1088, 1205-1245, 1738-1741, 1876-1901 | -150 | informer repair | 10 |
| 11 | Workspace render and release in the browser | reconciler | apps.ts:336-520 (kept for Ranchers) | -100 | dev-api `rendered-from` | 11 |
| 12 | Review claims: `tickAgents`, `claimReviews`, `claimableReviews`, `claimAutoRun`, `reportAutoRun`, `startWaitingReviews`, `REVIEW_CLAIM_*` | dead code | agent-defs.ts:296-347; server.mjs:10381-10430, 10471-10483, 13827-13855 | -170 | - | 4 |
| 13 | `watchSkills` and the per-tab rollout | timer | DevSidebar.vue:167-186; skills.ts:67-85 | -50 / +30 | the lease holder rolls the seed out once | 4 |
| 14 | `autoStopIdle` and `idle-since` | reconciler | workspace-status.ts:968-1040 | -70 | retired, or a presence route | 11 |
| 15 | The `prDetail` cache and forget-and-reload | store | reviews.ts:114-120; WorkspacePr.vue:248-252; WorkspaceRail.vue:2850-2873 | -40 | composed frames | 14 |
| 16 | `/my-work/pr/n` publish plus the comments, revision and review-run topics | topics | server.mjs:4988-4990, 9479-9482 | -40 | one review topic | 14 |
| 17 | The per-comment submit loop | module | reviews.ts:450-466 | -30 / +80 | atomic submit route | 14 |
| 18 | Browser `myWork` GraphQL, `queryFor`, merging, `issueStatuses` | module | github.ts:347-360, 755-840 | -100 | `/my-work/queue` | 16 |
| 19 | Browser `linkedPullRequest`, `branchPullRequest` and the query copies | module | github.ts:890-1044 | -80 | the status's `pr` | 15 |
| 20 | `GITHUB_NODES_QUERY`, the `githubRound` snapshot, `state.json.github.items` | dev-api module | automation-events.mjs:56-77, 113-253; server.mjs:10671-10760 | -300 | store diffs | 20 |
| 21 | Browser conversation write helpers, `conversationPane`, the second `podExecOnce` | module | agent.ts:885-1115; conversations.ts:613-780; workspace-tools.ts:161-171; pod.ts:199 | -200 / +150 | dev-api conversation routes | 18 |
| 22 | Six Installation LIST sites | dev-api | server.mjs:9189, 11251, 4739, 8676, 8781, 6166 | -30 / +120 | the informer | 10 |
| 23 | `firstMessageState` 3 s polling | timer | server.mjs:12788-12828 | -20 / +15 | the doorbell | 7 |
| 24 | Fixed `/vpn` and `/tools` pumps, per-key secret LISTs | dev-api | server.mjs:438-481, 5625-5880, 13685-13752 | -40 / +60 | push and adaptive floors | 5 |
| 25 | Three artifact keepers | pod script | seed/agent/keep-artifacts.sh; boot.sh:138-148; server.mjs:13467-13485 | -60 | housekeeping.mjs | 21 |
| 26 | MyWork's 7-call Jira poll; per-tab bug Jira reads | timers | jira.ts:184-230; workspace-status.ts:637-662, 830-866 | -80 / +70 | Jira topic, status tick | 9, 16 |
| 27 | AutomationsTab's 15 s Steve list | timer | AutomationsTab.vue:131 | -10 / +15 | `/automations/defs` | 10 |
| 28 | The `lease.json` file lease | dev-api | server.mjs:10084-10119 | -35 / +40 | k8s Lease | 12 |
| 29 | `savePrefs` GET, GET, PUT | module | prefs.ts:129-136 | -20 / +50 | `PATCH /prefs` | 13 |
| 30 | `takeServer`, `watchSetups`/`watchSetup`, `watchGithubLines`/`watchGithubItem` | stores | workspace-status.ts:537-561; workspace-service.ts:127-160; github-store.ts:117-143 | -100 / +40 | one `versionedStore` | 6 |
| 31 | Name-parsed identity (7 regex copies), `lteName` probes | module | stage-derive.mjs:40-42; workspace-setup.mjs:253-254; DevSidebar.vue:907; server.mjs:1636-1640; reviews.ts:796; issue-stage.mjs:101 | -60 / +60 | labels | 17 |
| 32 | Hygiene: 9 dev-api base URLs, Studio fallbacks, stale comments | various | DD-11 | -120 | one `DEV_API` export | 21 |

**Totals:** about 3,000 lines deleted and about 900 added, much of it moved, so a net of about -2,100.

**Merged into one:**
- the agent-state algorithm (`activityBucket`);
- the browser's versioned stores (`versionedStore`);
- the review files (one review doc);
- artifact capture;
- Installation readers (the informer);
- the dev-api base URL;
- `podExecOnce`;
- the rank tables (`AGENT_RANK`);
- the linked-PR query (dev-api);
- MyWork and Focus ranking (`rankInputs()`, CO-14);
- PR, issue and kind identity (labels).

**Deliberately unchanged:**
- setup records and GitHub held writes, which CO checked and found consistent;
- Strata;
- the Focus card watch;
- tool leases as namespaces;
- Share;
- dependabot reads;
- dev-api deploys from login, which refuse to downgrade (api.ts:2680-2700).

---

## 5. Diagrams

### (i) Proposed system and storage map

Drawn to compare with the current model's §5(i). The browser no longer reaches past dev-api for agent state, GitHub,
stages, prefs or reconciliation. Its remaining direct arrows are the cluster sweep, the token mint, the open chat
and terminals.

```mermaid
flowchart LR
  subgraph BR["Browser tab, visible only"]
    VS["versioned stores: registrar, statuses with agent, setups, conversations, github items, review docs, queue, prefs"]
    WEB["sessionStorage and localStorage: cold-start hints"]
    EVC["events.ts hub client, holds frames while hidden"]
    CHAT["open chat long-poll"]
  end
  subgraph RA["local apiserver via Rancher"]
    CMS["ConfigMaps: stages, conversations, prefs, focus, cards, agent defs, skills"]
    SEC["Secrets: dev-secrets per person, claude credentials"]
    CRD["AppInstances, Apps, Fleet Bundles"]
    K8S["Namespaces, Deployments, Pods, tool namespaces"]
    LEASE["Lease dev-api"]
  end
  subgraph DA["dev-api, the lease holder writes"]
    INF["informer: AppInstances, namespaces, deployments, pods, terminal and agent-def CMs"]
    MEM["memory: registrar, statuses, conversations, gh store, review docs, queue, prefs, vpn, tools"]
    LOOP["loops: status 15s, conversation sweep 30s, GH clock 20s, feeds 60s, poll 3m"]
    HUB["hub: publish on write, slow floors"]
  end
  DISK[("dev-workspaces disk: setups, github-store, review docs by repo, automations, artifacts, strata db, trees")]
  subgraph AP["agent pod"]
    TMUX["claude in tmux"]
    SESS["sessions dir: state.json with born, events, queue, panes, transcripts"]
    SAPI["state-api started by boot.sh: chat and on-demand reads"]
  end
  WSP["workspace pods: checkout"]
  TOOL["tool pods"]
  subgraph EXT["external"]
    GH["GitHub"]
    JI["Jira and Confluence"]
    AN["Anthropic"]
  end

  CRD -->|"watch events"| INF
  K8S -->|"watch events"| INF
  CMS -->|"watch events"| INF
  INF --> MEM
  MEM --> HUB
  HUB -->|"push the value on write"| EVC
  EVC --> VS
  VS -->|"writes via routes: workspaces, stage, prefs, github write, review submit, conversations"| MEM
  VS -->|"60s sweep: one v3 clusters, downstream stats, cached ranchers"| CRD
  VS -->|"mint v3 token after a claim"| SEC
  CHAT -->|"pods proxy long-poll"| SAPI
  VS -->|"TTY terminal and image chunks"| TMUX
  LOOP -->|"clock, feeds with ETag, parts that moved, hourly revalidate"| GH
  LOOP -->|"queue 60s cache, bug status"| JI
  LOOP -->|"exec states-all on doorbell, coalesced, and every 30s"| SESS
  LOOP -->|"exec sessions new, end, send, shell start"| TMUX
  LOOP -->|"exec prepare"| WSP
  LOOP -->|"render, lease, reap"| TOOL
  LOOP -->|"write on change: stages, conversations, prefs"| CMS
  LOOP -->|"renew 15s"| LEASE
  LOOP -->|"one shared LIST per 30s"| SEC
  LOOP -->|"files"| DISK
  TMUX -->|"hooks write"| SESS
  TMUX -->|"doorbell with id and born, includes UserPromptSubmit"| MEM
  TMUX -->|"automation curl POST workspaces"| MEM
  SAPI -->|"reads"| SESS
  TMUX -->|"claude API"| AN
  WSP -->|"checkout and artifacts"| DISK
```

### (ii) Proposed entity relationships

Compared with the current diagram:
- `REGISTRAR_ROW` is folded into `WORKSPACE`, whose identity is now labels.
- `STATUS` gains `rev`, `gen`, `agent` and `error`.
- `STAGE_RECORD` gains `basis`.
- `CONVERSATION` and `SNAPSHOT_ITEM` are keyed by `born`.
- The three review files become one `REVIEW_DOC`, keyed by repo.
- `WATCH_SET` and `QUEUE` appear as per-owner projections of the store.

```mermaid
erDiagram
  PERSON ||--|| SECRET_STORE : owns
  PERSON ||--|| PREFS : owns
  PERSON ||--o{ WORKSPACE : "owner label sent by browser"
  PERSON ||--o| WATCH_SET : "queue membership"
  WORKSPACE ||--|| NAMESPACE : "dev-ws"
  WORKSPACE ||--o| SETUP_RECORD : "carried by"
  WORKSPACE ||--|| STATUS : "derived once by dev-api"
  STATUS ||--o| STAGE_RECORD : "written on change"
  WORKSPACE ||--o{ CONVERSATION : hosts
  WORKSPACE ||--o{ TOOL_LEASE : leases
  WORKSPACE ||--o{ SHARE : publishes
  WORKSPACE ||--o{ ARTIFACT : records
  WORKSPACE }o--o| GITHUB_ITEM : "pr or issue label"
  WORKSPACE }o--o| JIRA_TICKET : "bug label"
  SETUP_RECORD ||--o{ CONVERSATION : starts
  CONVERSATION ||--|| HOOK_STATE : reports
  CONVERSATION ||--o| TRANSCRIPT : writes
  CONVERSATION ||--o| QUEUE_FILE : "first message"
  CONVERSATION ||--|| SNAPSHOT_ITEM : "id and born"
  GITHUB_ITEM ||--o| REVIEW_DOC : "same owner, name, number"
  WATCH_SET ||--o{ GITHUB_ITEM : "roles watch"
  WATCH_SET ||--|| QUEUE : "projected as"
  JIRA_TICKET ||--o| JIRA_PROPOSAL : triage
  AUTOMATION_DEF ||--o{ AUTOMATION_RUN : runs
  AUTOMATION_EVENT }o--o{ AUTOMATION_RUN : triggers
  AUTOMATION_RUN }o--o| WORKSPACE : requests
  AUTOMATION_RUN }o--o| CONVERSATION : starts
  PREFS ||--o{ FOCUS_DECK_ENTRY : "pins, snoozes, awaiting"
  FOCUS_DECK_ENTRY }o--o| SNAPSHOT_ITEM : "awaits id and born"
  FOCUS_CARD ||--o{ FOCUS_DECK_ENTRY : renders
  RANCHER ||--o{ SHARE : hosts

  WORKSPACE {
    string name PK
    string uid "gen"
    string kind "review, fix, bug, other"
    string repo
    int pr
    string issue
    string owner
    string role
    bool leased
    string cluster
  }
  SETUP_RECORD {
    string name PK
    int rev
    string step
    string state
    string needs
    string claimedBy
  }
  STATUS {
    string name PK
    string gen
    int rev
    string stage
    bool manual
    string agent
    string head
    string readAt
    string error
  }
  STAGE_RECORD {
    string name PK
    string stage
    bool manual
    string basis "hard derivation when chosen"
    bool hard
    int round
    string at
  }
  CONVERSATION {
    string id PK
    string born "gen"
    string workspace FK
    string title
    string cli
  }
  HOOK_STATE {
    string id PK
    string born
    string event
    string at
  }
  SNAPSHOT_ITEM {
    string id PK
    string born
    string state "activityBucket"
    int stops
    int asks
    string changedAt
  }
  GITHUB_ITEM {
    string key PK "owner, name, number"
    string kind
    int rev
    string hash
  }
  REVIEW_DOC {
    string key PK "owner, name, number"
    int rev
    string comments
    string replies
    string run
  }
  WATCH_SET {
    string owner PK
    string login
    string polledAt
  }
  PREFS {
    string owner PK
    string resourceVersion
    string seen
    string focus
  }
  AUTOMATION_RUN {
    string id PK
    string automation FK
    string state
    string workspace
    string conversation
  }
  TOOL_LEASE {
    string namespace PK
    string kind
    string expires
  }
```

### (iii) Proposed flows

These are the same flows as the current model's §4: (a) dashboard load, (b) creation with a first message, (c) an
agent's turn, (d) a GitHub write, (e) an automation, and (f) a stage change.

#### (a) Dashboard load and the steady state

What changes:
- The sweep runs once a minute instead of on every frame.
- Frames carry the data.
- The browser reads no agent state from the agent pod.
- A hidden tab does nothing.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser sidebar
  participant R as Rancher apiserver
  participant D as dev-api holder
  participant I as dev-api informer
  B->>R: installDevResources, refuses to downgrade
  B->>B: draw nav and statuses from storage hints
  B->>D: open hub stream
  B->>D: watch registrar, status, setup, conversations, prefs, system stats
  D-->>B: current frames with rev and checkedAt
  B->>B: versioned stores replace the hints
  B->>R: sweep - one v3 clusters, downstream stats, cached ranchers
  loop every 60 s while visible
    B->>R: the same sweep, about 8 requests
  end
  I-->>D: watch event - an installation or pod changed
  D->>D: rebuild registrar rows, rev plus one
  D-->>B: registrar frame with the rows
  loop status tick every 15 s, kicked by any input event
    D->>D: derive status and agent from memory
    D-->>B: push changed statuses only
  end
  Note over B: a hidden tab keeps the last frame per topic and applies it on show
```

#### (b) Workspace creation with a first message, through to the conversation answering

What changes:
- Identity comes from labels, and a repo mismatch is a 409.
- The informer replaces the pod poll.
- One tab claims the token.
- The `UserPromptSubmit` doorbell replaces the 3 s first-message poll.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser page
  participant D as dev-api holder
  participant K as apiserver
  participant F as shared disk
  participant A as agent pod
  participant W as workspace pod
  B->>D: POST workspaces with repo, pr, owner, message template
  D->>F: check once key
  D->>D: resolve by labels in the informer cache, 409 if the repo differs
  D->>K: create AppInstance with kind, pr, repo, owner labels
  D->>F: write setup record rev 1
  D-->>B: push setup and a provisional registrar row
  D->>A: exec sessions.sh new, writes born and the queue file
  D->>F: write review doc, run state starting
  D-->>B: answer name, conversation id and born, setup rev
  Note over D: wsSetupRun steps, holder only
  D->>K: bundle, namespace, dev-terminal CM
  K-->>D: informer sees the pod ready
  D->>W: exec prepare scripts
  opt no working Rancher token
    D-->>B: setup push needs rancher-token
    B->>D: POST claim, one tab wins
    B->>K: POST v3 tokens
    B->>D: POST rancher-token
  end
  D->>A: exec shell.sh start
  A->>A: claude-session reads the queue, claude starts
  A->>D: UserPromptSubmit doorbell with id and born
  D->>D: mark delivered, no 3 s polling
  D->>A: exec states-all, coalesced
  D-->>B: push conversations and status, agent working
  B->>A: chat long-poll via state-api, only if the chat is open
```

#### (c) An agent finishing a turn: the dot and the stage come from one computation

```mermaid
sequenceDiagram
  autonumber
  participant C as claude in tmux
  participant H as chat-hook
  participant D as dev-api holder
  participant K as apiserver
  participant T as automations
  participant B as Browser
  C->>H: Stop hook
  H->>H: write state.json with born, append events
  H->>D: POST conversations refresh with id, 1 s timeout
  D->>D: debounce 300 ms, rerun if a listing is in flight
  D->>C: exec sessions.sh states-all
  D->>D: activityBucket, the one algorithm, then foldOne
  D-->>B: push conversations, item rev plus one
  D->>D: kickStatusTick, agents by workspace from memory
  D->>K: PUT stages CM only if the stage moved
  D->>T: stage changed event from the writer
  D-->>B: push workspaces status with agent and stage
  B->>B: dot, rail tabs, row and Focus read the same frames
  D->>K: merge-patch conversations CM, debounced
```

#### (d) A GitHub write (a review) and every place it shows

What changes:
- One atomic submit replaces the review POST plus N PUTs.
- Pages apply the pushed item and review doc by `rev` instead of forgetting and re-reading.
- MyWork and Focus update from the queue push.

```mermaid
sequenceDiagram
  autonumber
  participant B as PR tab
  participant D as dev-api holder
  participant G as GitHub
  participant F as shared disk
  participant R as Rail, MyWork, Focus
  B->>D: POST review submit for owner, name, number
  Note over D: a non-holder replica forwards the write to the holder
  D->>G: upload evidence, then one REST review write
  D->>F: stamp every comment submitted in one write, keyed by review id
  D->>D: ghWriteApply holds ops, item rev plus one
  D-->>B: answer item rev and review doc rev
  D-->>R: push github item frame with detail
  D-->>R: push review doc frame
  B->>B: apply each frame if its rev is newer, no re-read
  D->>D: kickStatusTick, reviewWork sees submitted
  D-->>R: push workspaces status, the stage moves
  D-->>R: push my-work queue if membership changed
  loop confirm reads at 3, 10, 30 s, review parts only
    D->>G: conditional GETs
  end
```

#### (e) A GitHub event, an automation run and a workspace request (after step 20)

Until step 20, the first four messages are today's 3-minute poll and its node snapshot (the current model's §4e).

```mermaid
sequenceDiagram
  autonumber
  participant G as GitHub
  participant S as dev-api GH store
  participant T as automation evaluator
  participant F as shared disk
  participant A as agent pod
  participant D as dev-api workspace service
  participant B as Automations page
  G-->>S: clock or feed shows the item moved
  S->>G: read only the parts that moved
  S->>S: diff old and new detail, roles watch from the poll
  S->>T: events such as review requested
  T->>F: append events.jsonl
  T->>T: evaluate defs from the informer cache
  T->>F: new run record and run dir
  T->>A: exec setsid run.sh
  A->>D: curl POST workspaces wait 480
  D->>D: flow b with a once key
  A->>F: write output and exit
  T->>F: settleAutoRuns, run done
  T-->>B: push runs and events
```

#### (f) A stage change

What changes:
- One writer.
- A manual hold is released only by a hard fact that differs from its `basis`.
- Automations hear about it from the writer.

```mermaid
sequenceDiagram
  autonumber
  participant R as Rail stage picker
  participant D as dev-api holder
  participant K as stages ConfigMap
  participant T as automations
  participant B as Browser stores
  R->>D: PUT workspaces n stage with the chosen stage
  D->>D: reconcileRecord, manual with basis
  D->>K: GET and PUT stages, retry on 409
  D->>T: stage changed event from the writer
  D-->>R: answer the status and its rev
  D-->>B: push workspaces status
  Note over D: later, only a hard fact that differs from basis releases the hold
  D->>D: status tick derives, reconcileRecord
  D->>K: PUT only if the record moved
  D-->>B: push workspaces status
```

---

## 6. Migration plan

Each step ships on its own, behind the previous one. The order puts measurement first, then cheap high-value
fixes, then single writers, then the larger consolidations.

**Verification rules for every step:**
- Measure with the step 0 counters, after the `dev-system` pods have settled following a publish.
- Drive the UI through the visible tab only.
- Use a scratch workspace and a scratch conversation, never the person's own.

| # | Step | Saves (scenario S) | Effort | Risk | Depends on |
|---|---|---|---|---|---|
| 0 | Count calls | - | S | none | - |
| 1 | Correctness hotfixes | - | S | low | - |
| 2 | Quiet hidden tabs | ~350/min per hidden tab | S | low | - |
| 3 | Registrar on change, frames carry rows | ~240/min | S | low | - |
| 4 | Delete dead and per-tab paths; memo pod names; trim the sweep | ~60/min browser | S | low | 3 |
| 5 | `/vpn`, `/tools` and secrets: push and adaptive floors | ~60/min dev-api to apiserver, ~22/min HTTP | S | low | - |
| 6 | Versioned status document and `versionedStore` | - | S | low | - |
| 7 | Conversation `born`, archive on `end`, doorbell push | 12 CM GETs/min with Focus | S | low | 6 |
| 8 | One agent state | ~36/min browser, ~95 scripts/min | M | medium | 7 |
| 9 | Stage single writer, plus Jira bug stage | ~3/min per tab | M | low | 6 |
| 10 | Informer | ~45/min dev-api, ~12/min agent pod | M | medium | - |
| 11 | Retire browser reconcilers | ~4/min per tab | S-M | low | 10 |
| 12 | Lease object, writes forwarded to the holder | - (+4/min) | S | low | - |
| 13 | Prefs `PATCH` and owner on writes | ~1-3 per save | S-M | low | - |
| 14 | Review doc by repo, atomic submit, composed frames | 1 large GET per change per page | M | medium | - |
| 15 | GitHub targeted reads, `/ci` from store, `pr` from status | ~46/min GitHub | M | medium | - |
| 16 | Queues from dev-api; the browser stops calling GitHub | 2-4 GraphQL + 14 Jira/min per MyWork | M | medium | - |
| 17 | Identity labels and backfill | - | M | low-medium | 10 |
| 18 | Conversation lifecycle routes in dev-api | 1-3 execs per action | M | medium | 7 |
| 19 | Chat long-poll | ~60/min per open chat | M | medium | 4 |
| 20 | Store-backed queue and events | double reads of every moved PR | L | medium | 15, 16 |
| 21 | One artifact keeper, hygiene | - | S | low | - |

Notes on the table:
- Savings overlap where two steps touch the same calls. Step 4's pod-name memo and step 8 both cut the rail's pod
  LISTs. Each figure is measured against the state the step starts from.
- Step 12 makes the new write routes of steps 9, 13, 14 and 18 safe while two dev-api pods overlap during a
  publish. Without it, they behave like today's write routes, which have the same window, so it is recommended
  before them but not required.

### Step 0. Count calls

- **Change:** dev-api counts calls per minute and serves them on `GET /system/calls`:
  - apiserver calls by verb and resource;
  - execs by target and script;
  - GitHub calls by kind (REST, GraphQL, conditional 304);
  - hub publishes against pump frames.

  The browser counts in its fetch helpers and exposes `window.__devCalls`.
- **Value:** a baseline to check §3.3 against, and proof for every later step.
- **Risk:** none. **Effort:** S.
- **Verify:** baseline numbers within about 20 % of the current column of §3.3, over 5 minutes in scenario S.

### Step 1. Correctness hotfixes (no model change)

- **Change:**
  - `ciOf` passes the repo (DD §0.6).
  - `conversationPane` reads the agent pod (DD §0.5).
  - The doorbell's `once` gets a pending flag and a trailing rerun (CA-6.1).
  - `writeConversations` calls `kickStatusTick` (CA-6.2).
- **Value:** fixes wrong-repo red checks, `running: false` pane reads, and missed Stop edges.
- **Risk:** low. **Effort:** S.
- **Verify:**
  - A Focus red card on a non-`rancher/dashboard` PR shows its own checks.
  - Ring the doorbell during a listing (a unit test with a slow fake exec): the edge is folded within about 1 s.

### Step 2. Quiet hidden tabs (CA-2)

- **Change:**
  - In events.ts, hold the latest frame per watch while hidden, and deliver it on `visibilitychange`.
  - Convert the ungated intervals to `everyWhileShown`: DevSidebar.vue:521, WorkspaceRail.vue:997-1000,
    MyWork.vue:244, WorkspacePreview.vue:31 and AutomationsTab.vue:131.
- **Value:** about -350 calls a minute per hidden tab, and N tabs no longer race each other's side effects.
- **Risk:** low. **Effort:** S.
- **Verify:** two tabs, one hidden for 5 min, add about 0 to the counters. On show, the tab catches up within one
  frame.

### Step 3. Registrar on change; frames carry rows (DD-1, CA-1, CO-6)

- **Change:**
  - The document becomes `{rev, changedAt, checkedAt, workspaces}`, and `checkedAt` is not news (news.mjs:28).
  - The CM is written only when `workspaces` changes.
  - `/registrar` is served from memory, with a 60 s floor.
  - DevSidebar, WorkspaceDetail, Workspaces, MyWork, Focus, reviews.ts and skills.ts consume the frame.
  - WorkspaceDetail re-reads its namespace only when its own row changed.
  - `listAllWorkspacesLive` becomes an "as of" banner.
- **Value:** about -240 calls a minute per visible tab, and -16 a minute in dev-api.
- **Risk:** low. Old tabs keep working, because the CM is still written on change.
- **Effort:** S.
- **Verify:**
  - A unit test that `newsOf` ignores `checkedAt`.
  - Sidebar sweeps fall to about 1 a minute.
  - Creating and deleting a workspace shows and hides its nav row within about 2 s.
  - With dev-api scaled to 0, the nav shows "as of".

### Step 4. Delete dead and per-tab paths; memo pod names; trim the sweep

- **Change:**
  - Delete the claims path (DD-4c) and `/workspaces/coded` (CA §1.8).
  - The lease holder runs the seed rollout once per seed version (DD-4d).
  - Pod names are memoized for 60 s, invalidated on exec failure (CA-4a).
  - The sweep shares one `/v3/clusters` read, reads `/v1/pods` only when stats fail, drops `force: true`, and caches
    ready Ranchers for 5 min (CA-3).
  - `autoStopIdle` skips its work when no legacy workspace exists.
- **Value:** about -60 calls a minute in the browser, about -40 a minute per open chat, about 300 lines, and N tabs ×
  M workspaces of prepares per skill save.
- **Risk:** low. **Effort:** S.
- **Verify:**
  - Save a skill with 3 tabs open: each running workspace gets exactly one prepare (dev-api log).
  - A sweep makes at most about 10 requests.
  - A chat poll makes no pod LIST.

### Step 5. `/vpn`, `/tools` and secrets: push and adaptive floors (CA-7, CA-8; CA-13 linger)

- **Change:**
  - `vpn.json` is held in memory and published by its routes.
  - `/tools/<ws>` is published by start, stop, renew and reap.
  - Both floors are adaptive.
  - One secret-store LIST, cached 30 s, serves every key.
  - `rancherMaster()` is memoized for 30 s.
  - Hub loops linger 30 s after the last subscriber leaves.
- **Value:** about -60 apiserver calls and -22 HTTP calls a minute in dev-api.
- **Risk:** low. **Effort:** S.
- **Verify:**
  - With the VPN off and no tools, `/system/calls` shows about 0 VPN or tool calls.
  - Start a tool: the page shows it within about 1 s.
  - VPN login still prompts.

### Step 6. Versioned status document and one `versionedStore` (CO-7, CO rule 4)

- **Change:**
  - `GET /workspaces/status` answers `{at, holder, statuses}`, each status with `rev`, `gen` (the Installation
    `uid`) and `error`.
  - A roughly 40-line `versionedStore(topic, keyOf)` applies a value when its `rev` is greater and its `gen` matches,
    and deletes names missing from a full document. It replaces `takeServer`, `watchSetups` and `watchGithubItem`.
  - The browser keeps `agent`, `manual` and `error`; the rail renders `error` and "as of".
- **Value:** no stage carried across incarnations, no out-of-order frames, and dev-api errors become visible.
- **Risk:** low. **Effort:** S.
- **Verify:**
  - Unit tests for `versionedStore`: an older rev is dropped, a gen change resets the entry, a missing name is
    deleted.
  - Delete and re-create a workspace: the new row starts empty.

### Step 7. Conversation identity and the doorbell push (CO-2, CA-6, CO-3 in part)

- **Change:**
  - `sessions.sh new` writes `born`, and the hook copies it into `state.json`.
  - `end` archives every `<id>.*` file to `.ended/`, and housekeeping archives orphan state files.
  - The doorbell sends `{id, born, event}` and also fires on `UserPromptSubmit`.
  - A changed `writeConversations` publishes `/conversations`.
  - The lease holder serves the snapshot from memory, writes the CM debounced, and raises the floor to 60 s.
  - First-message delivery waits on the doorbell *(new)*.
- **Value:**
  - A reused id no longer inherits its predecessor's state.
  - Focus's reuse guard works (agent-await.mjs:76).
  - About -12 CM GETs a minute with Focus open.
  - Up to 40 fewer execs per new conversation (one every 3 s for up to 120 s); typically a handful.
- **Risk:** low. Readers of an ended conversation's `events.jsonl` must look in `.ended/`.
- **Effort:** S.
- **Verify:**
  - A shell test: `new`, `end`, then `new` again on the same ordinal gives a fresh state, a new `born`, and no
    context injection.
  - Stop to `/conversations` frame takes about 1 s.
  - The setup's `delivered` step completes within about 1 s of claude starting.

### Step 8. One agent state (DD-2, CA-4b, CO-3)

- **Change:**
  - dev-api imports `activityBucket`, and `conversationState` is deleted.
  - `sessions.sh states-all` gains `subAgo`, `title` and `cli`.
  - `/workspaces/status` carries `agent`, and the browser takes it.
  - Rail tabs, the drawer and Focus read `/conversations`.
  - Delete `refreshAgents`, the browser bucket path, the rail's 15 s timers and the feed watches.
  - `boot.sh` starts state-api *(new)*, and the browser stops execing `state-api.sh start`.
- **Value:**
  - The dot, row, stage and Focus can no longer disagree.
  - Dot latency drops from about 2-60 s to about 1-2 s.
  - About -36 calls a minute in the browser and about -95 script runs a minute in the agent pod.
  - About 600 lines.
- **Risk:** medium. The dot now depends on dev-api, so staleness shows as "as of" (rule 7). Activity that is only
  in subagents is seen at the 30 s sweep, as it is in today's dev-api path.
- **Effort:** M.
- **Verify:**
  - chat-state tests run against dev-api's use.
  - Start a turn in a scratch conversation: the dot shows working within about 2 s, and idle within about 2 s of
    Stop.
  - A subagent-heavy turn does not flicker.
  - `sessions.sh` runs in the pod fall to about 14 a minute.

### Step 9. Stage single writer, plus the Jira bug stage (CO-1, CO-4, CO-12, DD-3)

- **Change:**
  - Add `PUT /workspaces/{n}/stage`. A manual record stores `basis`, and `reconcileRecord` releases a hold only when
    a hard derivation differs from `basis`.
  - Delete stages.ts's write half and cache, and the browser fallback derivation.
  - The status tick derives bug stages with `jiraStageOf`.
  - `writeDerivedStages` emits `stage.changed`; the stage CM watch stays for one release.
  - MyWork reads stored stages from `/workspaces/status`.
- **Value:**
  - Fixes the stage picker on PR workspaces (CO-1).
  - No resurrected records and no lost 409 writes (DD §0.7).
  - One bug stage for every view.
  - About 450 lines.
- **Risk:** low. **Effort:** M.
- **Verify:**
  - Update tests/stage-derive.test.mjs:71-76: a hard derivation equal to `basis` keeps the hold, and a different one
    releases it.
  - Pick a stage on a fix workspace with a PR: it holds after 2 ticks.
  - Two tabs show the same bug stage.
  - An automation on `stage.changed` still fires for a manual choice.

### Step 10. Informer (DD-5, CA-5, DD-4a, CA-3.1)

- **Change:**
  - One list+watch module in dev-api, covering:
    - AppInstances;
    - workspace-labelled namespaces, deployments and pods;
    - tool namespaces;
    - `dev-terminal` CMs;
    - `kind=agent` CMs.
  - Every 15 s and 60 s loop reads its cache. Watch events call `workspaceMoved` and publish `/registrar`.
  - A missing `dev-terminal` is repaired, and the browser's ensures are deleted.
  - `/automations/defs` is added.
  - `registrar-state.sh` skips its loop when no workspace is downstream.
  - `listingTick` is lease-gated.
- **Value:**
  - About -45 calls a minute in dev-api and about -12 a minute in the agent pod.
  - The registrar becomes event-driven.
  - About 150 browser lines.
- **Risk:** medium: watch expiry and 410 handling. It reuses the pattern at server.mjs:10822-10830.
- **Effort:** M.
- **Verify:**
  - Kill the watch connection, and force a 410 with a stale `resourceVersion`: the cache recovers.
  - Deleting a namespace's `dev-terminal` gets it back within 15 s.
  - The Installation LIST count is at most about 1 a minute.

### Step 11. Retire browser reconcilers (CO-11, DD-4b)

- **Change:**
  - `wsRenderBundle` stamps `dev.rancher.io/rendered-from`, and dev-api re-renders on a fingerprint change.
  - The browser renders and releases only Rancher and `provisionCluster` instances.
  - The token mint is claimed through `POST …/rancher-token/claim`.
  - `autoStopIdle` is retired or moves to a presence route (open question 2).
- **Value:** no double renders or pod restarts mid-prepare, one token per wait, and about 170 lines.
- **Risk:** low. **Effort:** S-M.
- **Verify:**
  - Bump an App: dev-api re-renders once and no tab does.
  - A setup that needs a token, with 3 tabs open, mints exactly one `/v3/tokens`.

### Step 12. Lease object and write forwarding (CO-13)

- **Change:**
  - Replace `lease.json` with a `coordination.k8s.io` Lease (renewed every 15 s, valid 45 s) whose holder identity
    carries the pod IP.
  - Non-holders forward write routes to the holder: `/github/write`, `POST /workspaces`, stage, prefs, review and
    conversations.
- **Value:** no split-brain writes during a publish, and the single-writer rule holds while two pods overlap.
- **Risk:** low. **Effort:** S.
- **Verify:** publish dev-api while a script posts a comment every second: every write is confirmed by the holder,
  and `ghStore` shows one item rev sequence.

### Step 13. Prefs `PATCH` and owner on writes (CO-8, CO-15)

- **Change:**
  - `PATCH /prefs` takes key-level operations (`seen.<ws>`, `focus.pinned`, `focus.awaiting.<key>`), runs
    read-merge-PUT with a 409 retry, answers the merged prefs, and publishes `/prefs`.
  - The browser sends `owner` on writes.
- **Value:** no lost pins, snoozes, awaiting entries or seen marks; consistent unread dots across tabs; one call per
  save instead of three.
- **Risk:** low. **Effort:** S-M.
- **Verify:** two tabs pin different cards at the same moment, and both pins survive. Marking a workspace seen in
  tab A clears its dot in tab B.

### Step 14. Review doc by repo, atomic submit, composed frames (DD-7, CO-5, CO-9)

- **Change:**
  - Store under `.artifacts/<owner>__<name>-pr-<n>/review/`, reading `pr-<n>` as a fallback.
  - Routes and the topic take `/{owner}/{name}/{n}`. Number-only aliases resolve through the workspace's repo for one
    release.
  - `…/review/submit` posts and stamps atomically, with the review id as its idempotency key.
  - Pages compose the item and review frames, and the `prDetail` cache and the `/my-work/pr/n` publish are deleted.
- **Value:**
  - Fixes cross-repo collisions.
  - No double-posted findings.
  - One push instead of a multi-KB GET per change per page.
  - The rail stops running N evidence refreshes per submit.
- **Risk:** medium: the file migration, and skills that call number-only routes.
- **Effort:** M.
- **Verify:**
  - Two scratch workspaces for the same PR number in two repos keep separate findings.
  - Kill the submit midway: a retry does not double-post.
  - The rail makes no `GET /my-work/pr` on an item push.

### Step 15. GitHub targeted reads (CA-9, DD-6a)

- **Change:**
  - The clock adds `mergeable`, `mergeStateStatus` and `reviewDecision`.
  - Feed event types map to the parts that are read (a full read for an unknown type).
  - Rechecks repeat only those parts.
  - Open PRs are revalidated hourly, closed ones never.
  - `checkRuns` keeps `id` and `output`, and `/ci` is served from the store.
  - The PR tab takes `pr` from the status, and the browser's linked and branch PR lookups are deleted.
- **Value:** about -46 GitHub calls a minute, and about -3 REST calls per `/ci`.
- **Risk:** medium. A missed mapping leaves a part stale until the hourly revalidation, which the full read for
  unknown event types limits.
- **Effort:** M.
- **Verify:**
  - Unit tests of the event-to-part map.
  - On a scratch PR, a comment, a review and a push each update the matching part within about 60 s.
  - The GitHub counter shows about 19 a minute.

### Step 16. Queues from dev-api; the browser stops calling GitHub (CA-11, CO-14)

- **Change:**
  - `/my-work/queue` is served from the events-poll snapshot, grouped by role, with the display fields added.
  - `/my-work/jira/queue` is served with a 60 s cache.
  - MyWork and Focus use one `rankInputs()`.
  - `setIssueStatus` goes through `/github/write`, and pickers (collaborators, users, releases) go through cached
    dev-api reads.
  - `unassigned` and board statuses stay as they are, on a 5 min cache.
- **Value:**
  - Browser and dev-api agree on what "asked to review" means.
  - MyWork and Focus become push-fresh.
  - One ranking.
  - The browser needs `GH_TOKEN` only on Settings.
- **Risk:** medium. Identity: the queue is the default owner's (open question 1).
- **Effort:** M.
- **Verify:**
  - The MyWork queue matches a direct GraphQL query of the same four searches.
  - Request a review on a scratch PR: it appears in MyWork within one poll (at most 3 min, or within seconds when the
    feed wakes it).
  - The browser makes 0 calls to api.github.com.

### Step 17. Identity labels and backfill (CO-10, CO-5 in part)

- **Change:**
  - `wsMakeInstallation` stamps `kind`, `pr`, `issue`, `bug`, `repo` and `leased`.
  - The registrar backfills existing Installations once.
  - Readers use the row, and name regexes and `lteName` probes are deleted.
  - Add `GET /workspaces/for?repo=&pr=`.
  - `workspaceRequest` answers 409 on a repo mismatch.
- **Value:** no misclassified long names, no reviews sent to the wrong repo's workspace, and one rule for the nav
  group and the stage kind.
- **Risk:** low-medium: the backfill. **Effort:** M.
- **Verify:**
  - A table test over the 7 old regexes against the labels.
  - A 41-character leased name is still leased.
  - A request for repo B #222 while repo A's `pr-222` exists gets a 409, or a distinct name.

### Step 18. Conversation lifecycle routes in dev-api (DD-8)

- **Change:**
  - Add `POST /conversations` (new, fork, start pane), `PUT …/title` and `DELETE`, writing `.queue`, `.context.md`
    and `.by` server-side.
  - Then `POST …/send`, once its latency is measured within about 100 ms of the browser exec path.
  - TTY terminals and image chunks stay as browser exec.
- **Value:** one writer for the sessions directory, so no id races, and about 200 browser lines.
- **Risk:** medium: action latency. **Effort:** M.
- **Verify:**
  - 20 parallel "new conversation" calls from two tabs give 20 distinct ids.
  - Send latency p50 and p95 against the old path.

### Step 19. Chat long-poll (CA-10)

- **Change:** `/chat` takes `wait=8000`. state-api holds the request until the transcript size, the hook mtime or the
  pane hash moves (it checks every 500 ms), and the browser re-polls immediately.
- **Value:** about -60 calls a minute per open chat.
- **Risk:** medium: proxy timeouts (`READ_TIMEOUT_MS` is 10 s, pod-state.ts:73). **Effort:** M.
- **Verify:** an idle open chat makes about 8 requests a minute; a busy one shows each step within about 1 s; there
  are no 504s over 30 min.

### Step 20. Store-backed queue and events (DD-6b)

- **Change:**
  - `isWanted` includes watch-set items.
  - `/my-work/queue` becomes a projection of store items with `roles.watch`, kept per owner.
  - `ghStoreChanged` diffs the old and new detail into `pr.*` events, and `GITHUB_NODES_QUERY` and the
    `state.json.github.items` snapshot are deleted.
  - The poll keeps only its light searches, for membership.
- **Value:** each moved PR is read once instead of twice, and about 300 lines.
- **Risk:** medium: the event stamps move from GraphQL nodes to REST parts, and `reviewThreads` resolution state has
  no REST equivalent (DD-6). **Effort:** L.
- **Verify:**
  - Replay a recorded week of `events.jsonl`: the store-diff generator produces the same event names and subjects.
  - Automations that fire on `pr.review_requested` still fire.

### Step 21. One artifact keeper, and hygiene (DD-10, DD-11)

- **Change:**
  - `removeTree` and `sweepOnce` call `captureArtifacts`, and the agent's 15 min loop goes.
  - Export one `DEV_API`.
  - Delete the Extension Studio fallbacks and stale comments.
- **Value:** one `.set.json` shape and about 180 lines.
- **Risk:** low. **Effort:** S.
- **Verify:** artifacts of a deleted scratch workspace are kept once, with the one shape. A grep finds no
  `extension-studio` pod lookups.

---

## 7. Open questions for the owner

1. **One person or many per cluster?** Today dev-api reads GitHub with the default owner's token
   (server.mjs:438-481), and these are global:
   - the Jira and Confluence caches;
   - Focus config;
   - Strata;
   - the team.

   If clusters are single-person, which is how the code describes itself (server.mjs:458-466), per-owner watch sets
   and per-owner queues can stay one set. If not, steps 16 and 20 need per-owner tokens, and Focus config and Strata
   need an owner key.
2. **Do any legacy (non-`lte-`) workspaces remain?** If none do, delete `autoStopIdle` and the legacy dev-server
   paths. If some do, step 11 adds a `POST /presence` route.
3. **Retire the `dev-workspaces` registrar ConfigMap after one release?** Nothing in the snapshot but the browser
   and dev-api reads it. Is anything outside the snapshot (dashboards, scripts, people with kubectl) relying on it?
4. **How should dev-api read the agent pod: exec, or HTTP to state-api over the pod network?** HTTP would remove the
   apiserver exec hop for the 30 s sweep and the doorbell re-reads (about 13 a minute). The state-api token (seed/agent/state-api.mjs:69) would then have to
   be shared through a Secret.
5. **Rollouts: forward writes to the holder (step 12), or switch dev-api to `Recreate`?** `Recreate` is simpler,
   but the hub goes dark for about 10-20 s on every publish.
6. **Review routes keyed by number:** the skills in ai-skills-priv call `/my-work/pr/{n}/…`. Is one release of
   aliasing enough, or should the skills be updated in the same change as step 14?
7. **Pane typing through dev-api:** what extra latency is acceptable before `send` moves (step 18)?
8. **The full `/v1/pods` read per cluster in the sidebar:** it is only a fallback for the room display. Can it go
   entirely, leaving the room blank when stats fail?
