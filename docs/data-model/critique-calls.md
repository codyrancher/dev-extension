# Critique through one lens: fewer service calls

Source: `/tmp/claude-1000/dx-model/pkg/dev-extension` (read-only). `server.mjs` means `dev-api/server.mjs`.
Every claim below was re-read in source; where `current-model.md` is wrong or incomplete it is listed in section 1.

## 0. The scenario, and the totals

**Scenario S** (the model's 3.3 scenario, made precise):
- One visible dashboard tab is open on a workspace page. That page mounts DevShell, DevSidebar, WorkspaceDetail,
  WorkspaceRail and the inline WorkspaceTools. The PR tab, chat, MyWork and Focus are closed.
- 30 local workspaces.
- 3 clusters of 1 node each: `local` plus 2 ready Rancher instances.
- 40 GitHub items in 4 repos, with 1-2 changing a minute.
- About 5 working agents, giving about 10 hook doorbells a minute.
- The VPN has never been started, and no tools are running.
- dev-api runs 1 replica and holds the lease.

| Caller to callee | Current calls/min | Proposed calls/min | Where the saving comes from (finding #) |
|---|---|---|---|
| Browser to Rancher/apiserver (each one a Rancher-authenticated proxy hop) | **~348** | **~12** | 1, 2, 3, 4 |
| dev-api to apiserver | **~153**, plus ~10 execs and ~24 in-cluster HTTP | **~12**, plus ~10 execs and ~2 HTTP | 5, 6, 7, 8 |
| Agent pod to apiserver (`registrar-state.sh`) | ~12 | 0 (no downstream workspaces) | 5 |
| `sessions.sh` runs inside the agent pod (state-api) | 60-96 | 12-24 | 4 |
| dev-api to GitHub | **~65** (mostly conditional) | **~18** | 9 |
| Each additional **hidden** dashboard tab | ~350 (the same as a visible one) | ~0 | 2 |
| Each open chat | 80 (40 pod LISTs plus 40 `/chat`) | ~8 | 4, 10 |
| MyWork visible | 2-4 GraphQL, 2 secret GETs, 14 Jira and 2 registrar reads | 0 GraphQL, ~1 Jira (shared) | 11 |
| Focus open | 12 CM GETs (the `/conversations` pump) | ~0 (pushed from memory) | 6 |

How the current figures are built. All cadences are from source:

**Browser**
- **Sidebar sweep: 5 runs × 54 calls = 270.**
  - A run is triggered by every `/registrar` frame (about 4 a minute, see #1) and by a 60 s timer
    (DevSidebar.vue:498, 521).
  - Each run costs 54 calls:
    - registrar CM: 1
    - `listClusters`: 10. That is 1 `/v3/clusters`, then nodes and pods for each of the 3 clusters, then 3
      `stats/summary` reads (api.ts:165-204).
    - prefs: 1 (prefs.ts:98-100)
    - `listRanchers`: 9. That is `/v3/clusters`, machines, 3 reads for each of the 2 ready instances, and the
      EC2 CM (ranchers.ts:98-229).
    - forced AppInstance LISTs: 2 (apps.ts:344, 505)
    - `refreshWorkspaceScripts`: 31. That is `/v3/clusters` plus 30 `dev-terminal` GETs (api.ts:1876-1901,
      1072-1074).
- **Gated reads that ride on the sweep: 6.**
  - `/automations/claims`, with a 20 s gate (agent-defs.ts:340)
  - `/workspaces/coded`, with a 30 s gate (workspace-status.ts:707-720)
  - `/agent-seed/version`, with a 60 s gate (DevSidebar.vue:167-170)
- **WorkspaceDetail: 4 frames × 6 calls = 24.**
  - Every `/registrar` frame (WorkspaceDetail.vue:176) runs `getWorkspace`, which is 4 GETs (api.ts:986-995).
  - It is followed by `listAllWorkspaces` (WorkspaceDetail.vue:369) and `workspacePod` (WorkspaceDetail.vue:373).
- **Rail `refreshStatus`: 6 runs × 4 pod LISTs = 24.**
  - It runs on a 15 s timer (WorkspaceRail.vue:997) and on every `/workspaces/status` push, about 2 a minute
    (WorkspaceRail.vue:1008).
  - `readStatusNow` resets the agent gate (workspace-status.ts:789). `refreshAgents` then costs 2 `dev-agents` pod
    LISTs (agent.ts:690 and 594/552).
  - `loadConversations` costs 1 `dev-agents` LIST and 1 `dev-<ws>` LIST (conversations.ts:107-108).
- **Rail `refreshLive`: 4 runs × 3 pod LISTs = 12** (WorkspaceRail.vue:1000, 3139; conversations.ts:352-357).
- **Rail evidence: about 12.** It runs every 60 s and on pushes (WorkspaceRail.vue:1023, 2866, 2902).

**dev-api to apiserver**
- `reconcileWorkspaces` every 15 s, 7 calls each, 28 a minute (server.mjs:9188-9196, 9009-9030, 9122, 14341).
- Status tick, 8 a minute (server.mjs:11251, 11276).
- `ghStoreWanted`, 4 a minute (server.mjs:4739, 4633).
- `reconcileTeardown`, 6 LISTs a minute (server.mjs:8676-8781).
- `reapTools`, 2 a minute (server.mjs:6166-6175).
- Conversation listings, about 24 a minute (server.mjs:6539-6560, 6718).
- Automation definitions, 6 a minute (10 s cache).
- `/registrar` pump, 12 a minute (server.mjs:9467, 7739).
- `/vpn` pump, 32 a minute (#7).
- `/tools/<ws>` pump, 30 a minute (#8).
- Token LISTs, 1 a minute.

**GitHub**
- Revalidation: 40 items × 8 parts every 10 min, about 32 a minute (github-store.mjs:41; server.mjs:5117-5121).
- Drains: 8 parts plus an 8-part recheck for each change (server.mjs:4825-4868, 4931), about 24 a minute.
- Feeds, 4 a minute.
- Clock, 3 a minute.
- Events poll, about 0.5 a minute.
- ai-skills HEAD, 1 a minute.

---

## 1. Corrections to current-model.md (verified against source)

1. **WorkspaceDetail's own refresh is missing from 3.3.**
   - The rail is mounted inside WorkspaceDetail (WorkspaceDetail.vue:19, 555).
   - Every `/registrar` frame runs `refresh()` (WorkspaceDetail.vue:176). Each run is `getWorkspace` (4 GETs,
     api.ts:986-995), then `listAllWorkspaces` (WorkspaceDetail.vue:369), then `workspacePod` (WorkspaceDetail.vue:373).
   - That is about 24 calls a minute. Workspaces.vue does the same thing on its own frames: it re-reads the very
     document the frame carried (Workspaces.vue:110, 132-135).
2. **Two pumps are always on, and 3.3 leaves both out.**
   - `/vpn` is watched by DevShell on every dev page (DevShell.vue:130; routing/index.ts:59).
   - `/tools/<ws>` is watched by the inline WorkspaceTools on every non-preview workspace page
     (WorkspaceRail.vue:4001; WorkspaceTools.vue:256).
3. **`/vpn` reads four secret-store LISTs every 30 s, not "a secret LIST".** `vpnSecrets` loops over the four
   `VPN_SECRETS` keys. Each key goes through `secretFromStores`, and that is a full LIST of every store
   (server.mjs:13704-13718, 438-439, 13633-13635).
4. **The sidebar sweep also does two forced AppInstance LISTs and reads `/v3/clusters` three times.**
   - The forced LISTs are `findAll … opt: { force: true }`, in `reconcileUnrendered` (apps.ts:344) and in
     `releaseTerminating` (apps.ts:505).
   - The three `/v3/clusters` reads are at api.ts:166, ranchers.ts:111 and api.ts:1888, and there is a fourth at
     api.ts:1916 when a downstream workspace exists.
   - The model's "about 1 for ensures" understates this.
5. **Hidden tabs are not quiet.**
   - Only the fallback poll checks visibility (events.ts:122).
   - A frame that arrives on the socket or stream is delivered to listeners unconditionally (events.ts:94-112,
     231).
   - So a hidden tab runs the full sidebar sweep on every registrar frame.
   - The 60 s sweep timer, the rail's two 15 s intervals, the MyWork 30 s timer and the WorkspacePreview 8 s timer
     have no visibility guard at all: DevSidebar.vue:521, WorkspaceRail.vue:997-1000, MyWork.vue:244 and
     WorkspacePreview.vue:31.
6. **AppInstances are listed by a sixth caller.** `registrar-state.sh` runs
   `kubectl get appinstances.appsplus.io -A` every 15 s, even when no workspace is downstream. It then
   `kubectl apply`s its CM.
7. **A doorbell can be absorbed by a listing that already started.**
   - `once()` returns the in-flight listing (server.mjs:7021-7029), and the doorbell route awaits it
     (server.mjs:7480-7484).
   - If a Stop hook rings while a listing is running, and that listing's exec read the state files before the
     hook wrote, the edge is only seen at the next 30 s tick.
   - `absorb` also never calls `kickStatusTick`. Its only kickers are server.mjs:4995, 13225 and 13296. So even
     an absorbed edge reaches the stage up to 15 s later.
8. **`refreshCoded` is dead while dev-api serves statuses.** `coded[...]` is read only on the `!server`
   paths (workspace-status.ts:678, 799, 915). Yet the request is still made every 30 s
   (workspace-status.ts:717-740, 901).
9. **`autoStopIdle` skips every `lte-*` workspace** (workspace-status.ts:1014). For leased workspaces it does
   nothing, but it still runs on every sweep.
10. **dev-api already holds the "personal queue" sets.**
    - The events poll snapshot `auto.state.github.items` keeps every item the person is in, with `kind`, `repo`,
      `number`, `title`, `url`, `state`, `draft`, `labels`, `assignees` and `roles` (automation-events.mjs:113-117,
      234-253).
    - It comes from the same four searches the browser's `myWork` runs: `user-review-requested`, `reviewed-by`,
      `author` and `assignee` (github.ts:347-360).
    - Store items copy those roles as `roles.watch` (server.mjs:4780-4796).
    - Only `unassigned`, which is repo-scoped, and the board statuses have no dev-api counterpart.

---

## 2. Findings, ranked by value

### 1. The registrar heartbeat turns every dashboard tab into a sweep every 15 s, and the frame's payload is thrown away

**Evidence**
- `reconcileWorkspaces` runs every 15 s (server.mjs:14341). It always PATCHes the registrar with a new
  `at: new Date().toISOString()` (server.mjs:9122), and `writeDoc` is an unconditional merge-patch
  (server.mjs:314-319).
- `/registrar` is pumped every 5 s (server.mjs:9467). `at` is not in `NOT_NEWS` (dev-api/news.mjs:28), so the
  frame counts as news every 15 s.
- The sidebar handler ignores the value it is given and re-reads the same CM through Steve
  (DevSidebar.vue:498; api.ts:852-873).
- WorkspaceDetail and Workspaces do the same (WorkspaceDetail.vue:176; Workspaces.vue:110, 134).
- `at` exists only so the browser can detect a dead reconciler, with a 90 s threshold (api.ts:843, 864).

**Impact**
- Sweeps drop from about 5 a minute to 1 a minute plus rare real changes. At today's 54 calls a sweep that saves
  about **216 calls a minute per tab**, and WorkspaceDetail drops from 24 to about 1. The total is about
  **-240 a minute per visible tab**.
- dev-api's registrar PATCHes go from 4 a minute to about 1. The 12 CM GETs a minute in the pump go to 0 if it
  is served from memory, because the process just wrote the value.
- About 10 lines change. Nothing is deleted.

**Change**
1. Exclude the heartbeat from news: rename it to `checkedAt`, which is already in `NOT_NEWS`, or compare
   `workspaces` only. Keep the 90 s staleness check on `checkedAt`.
2. Write the CM only when `workspaces` changed, or every 60 s as a heartbeat.
3. Serve `/registrar` from the last value written.
4. Have DevSidebar, WorkspaceDetail and Workspaces consume the frame (`watch('/registrar', (doc) => …)`)
   instead of calling `listAllWorkspaces()` again.
5. WorkspaceDetail should refresh its own namespace only when its own row changed.

**Risk:** Low. The staleness fallback still works because the heartbeat survives in the CM.

**Effort:** S.

### 2. Hidden tabs do the same work as visible ones

**Evidence**
- `deliver()` has no visibility check (events.ts:94-112, 231). Only the polling fallback has one
  (events.ts:122).
- Ungated timers:
  - DevSidebar.vue:521 (60 s)
  - WorkspaceRail.vue:997, 1000 (15 s each)
  - MyWork.vue:244 (30 s, GitHub GraphQL and Jira)
  - WorkspacePreview.vue:31 (8 s)
  - AutomationsTab.vue:131 (15 s)
- Each tab runs its own sweep. The hub watch is shared, but the reads it triggers are per tab.
- The helpers that solve this already exist and are used in only 3 places: `everyWhileShown` (read-pacing.mjs:54)
  and `document.hidden` in Focus.vue:1076 and WorkspacePr.vue:150.

**Impact**
- A second, hidden tab currently costs about 350 calls a minute (scenario S), or about 25 after #1/#3. This
  change brings it to about 0.
- It also stops N tabs from racing each other's side effects: `instance.reconcile()`, `ensureRancherHosts` saves,
  `releaseWhenEmpty` and `ensureWorkspaceTerminal` PUTs.

**Change**
1. In events.ts, while hidden, keep only the latest value per watch and deliver it once on `visibilitychange`.
   The hub already holds the last frame.
2. Convert the five ungated `setInterval`s to `everyWhileShown`.

**Risk:** Low. A tab that comes back catches up in one beat.

**Effort:** S (about 30 lines).

### 3. The sidebar sweep costs 54 calls, and two thirds of it is reconciliation dev-api already does

**Evidence**
- **30 per-workspace `dev-terminal` GETs.** These are existence checks (api.ts:1058-1088, 1876-1901). dev-api
  writes the same CM on every setup and every start (`wsFinishNamespace`, server.mjs:12474-12510, 13221).
- **3× `/v3/clusters`** (api.ts:166, ranchers.ts:111, api.ts:1888).
- **A full `/v1/pods` of every cluster on every sweep.** `listClusters` fetches it in parallel even though it is
  only the fallback when `stats/summary` fails (api.ts:180-205).
- **2 forced AppInstance LISTs** (apps.ts:344, 505). dev-api already renders bundles (`wsRenderBundle`) and
  finishes deletes for "every Installation" (`wsRenderBundle`, server.mjs:12440; `finishDeletes`, server.mjs:9124-9136), leaving only cluster-provisioning instances.
- **`listRanchers` repeats 3 GETs per ready instance on every sweep** (ranchers.ts:212-216), although an instance's
  `adminsInEffect` only matters until it is first ready.
- **prefs are read uncached on every sweep** (prefs.ts:98-100). `savePrefs` is the only writer and lives in the
  browser.

**Impact**
- Per sweep: 54 calls go down to about 8.
  - 1 shared `/v3/clusters` read.
  - Cluster room: 0, from dev-api, or a 5 min cache, so about 2 amortized.
  - prefs: 0, from a cache invalidated by `savePrefs`.
  - Ranchers: about 2 amortized, from a 5 min cache once ready.
  - Scripts: 0.
  - Forced LISTs: 0.
- After #1 that is **-46 a minute per tab**. Without #1 it is -230.
- Code deleted from the browser: about 145 lines (`ensureWorkspaceScripts`, `ensureWorkspaceTerminal`,
  `resolveTerminalSeed`, `refreshWorkspaceScripts`) plus the `releaseTerminating` driver. About 25 lines are
  added in dev-api.

**Change**
1. dev-api `reconcileWorkspaces` makes one cluster-wide `configmaps?fieldSelector=metadata.name=dev-terminal` LIST.
   It diffs that against the namespace list it already has and repairs only what is missing. The browser stops
   doing this.
2. Share one `/v3/clusters` read per sweep (`sharedRead`, read-pacing.mjs:16).
3. Fetch `/v1/pods` only when a cluster's stats read failed.
4. Drop `force: true`, and use the store's watched list.
5. Cache ranchers that are already ready, and prefs.
6. Longer term, dev-api serves `/clusters/room` for `local` on the `/system/stats` topic it already pushes
   (DevSidebar.vue:502).

**Risk:** Low to medium. Downstream re-renders still need dev-api on that cluster, which exists
(`refreshWorkspaceApis`).

**Effort:** M.

### 4. Pod names are looked up before every read, and agent state is computed twice, once in each half

**Evidence: name lookups**
- `agentPod()` LISTs `dev-agents` pods on every call (agent.ts:424-433).
- `sessionScript` calls it before every state read (agent.ts:690).
- `sessionStates` also calls `agentPodStartedAt`, which is a second identical LIST (agent.ts:552-561, 594).
- The chat calls it on every 1.5 s poll (chat-conversation.ts:159, 858-862, 915).
- `workspacePod` LISTs the workspace namespace before every exec (api.ts:1525-1547).

**Evidence: duplicated derivation**
- Copy B (browser) runs through `refreshAgents`, `projectConversations` and `sessionStates('', true)`
  (workspace-status.ts:478-516; agent.ts:819-836).
- `readStatusNow` resets its 15 s gate on every rail tick (workspace-status.ts:789).
- The rail adds `refreshLive`, which is 3 more LISTs (conversations.ts:352-357).
- Copy A (dev-api) already computes the same per-workspace word and puts it in every status as `agent`
  (server.mjs:11394, 11512-11514), and pushes it.
- `fromServer` drops it (workspace-status.ts:537-553).
- state-api re-runs `sessions.sh` every 2-2.5 s for each watched name: `states`, `states:<ws>`, `sessions:<ws>` and
  `report:<wd>` (seed/agent/state-api.mjs:72, 945, 959-987). `states:<ws>` is a subset of `states-all`, which is
  also being run.

**Impact**
- **(a) Memo the pod names.** Cache `{name, startedAt}` for 60 s and invalidate on `PodStateUnavailable` or an
  exec failure. Cache `workspacePod` the same way.
  - Removes about 36 of the rail's 48 pod LISTs a minute.
  - Removes 40 a minute per open chat.
  - About 40 lines. Effort **S**.
- **(b) Use dev-api's agent word.**
  - Publish `agents` (from `agentsByWorkspace()`) beside `statuses` on `/workspaces/status`, so `sure-*` and other
    non-review workspaces are covered too.
  - Have the browser take it.
  - Delete `refreshAgents`, `agentConversations` and `workspaceAgentStates`, and the rail's 15 s
    `refreshStatus(false)` and `refreshLive` timers.
  - The rail's strip reads `/conversations?workspace=` instead. That route is pushed after #6.
  - Result: the rail drops to 0 timed calls, state-api drops 2 watched names (about -24 to -48 `sessions.sh` runs a
    minute in the pod), and about 250 lines go from agent.ts, conversations.ts and workspace-status.ts.
  - Effort **M**.
- **(c) In state-api, answer `states:<ws>` by filtering the cached `states-all` text**, instead of a second
  script. That is about -24 runs a minute and about 10 lines. Effort **S**.

**Risk**
- (a): Low. A pod replacement is detected by the first failed read.
- (b): The dot's latency becomes the doorbell plus the listing. That is fine once #6 adds `UserPromptSubmit` to
  the doorbell and kicks the status tick. Subagent-only activity (transcript mtime) is seen at the 30 s listing,
  the same data the browser read through `states-all` anyway.

### 5. Six callers list the same workspace objects on timers. One informer would replace them.

**Evidence**

AppInstances are LISTed by:
- `reconcileWorkspaces`, every 15 s (server.mjs:9189)
- the status tick, every 15 s (server.mjs:11251)
- `ghStoreWanted`, every 15 s (server.mjs:4739)
- `reconcileTeardown`, every 60 s, twice (server.mjs:8676, 8781)
- `reapTools`, every 60 s (server.mjs:6166)
- `registrar-state.sh`, every 15 s, from the agent pod

That is about 19 a minute, plus 10 a minute per tab from finding 3. Workspace deployments, pods and namespaces are
LISTed every 15 s (server.mjs:9012-9016), plus namespaces again every 60 s (server.mjs:8729). `podTool` GETs each
tool namespace (server.mjs:5840-5855). dev-api already has a working list+watch loop it could reuse
(`watchStageStore`, server.mjs:10812-10872).

**Impact**
- About 45 LISTs a minute become about 1 (watch restarts every `timeoutSeconds`).
- `registrar-state.sh` should skip its loop when no AppInstance is downstream (`-l dev.rancher.io/cluster!=local`),
  which is -12 a minute in scenario S.
- It makes the registrar event-driven: publish on a watch event, not on a 15 s rewrite.
- About 120 lines added, about 30 removed.

**Change:** One informer module in dev-api for AppInstances, workspace-labelled namespaces, deployments and pods,
and tool namespaces. The 15 s loops read its cache, and change events call `workspaceMoved` and `hubPublish`.

**Risk:** Medium. Watch expiry and re-list handling must be right. The pattern already works for the stage CM.

**Effort:** M.

### 6. The doorbell can drop an edge, `/conversations` is never pushed, and the status tick is not kicked

**Evidence**
- `once()` hands a doorbell the in-flight promise (server.mjs:7021-7029, 7480-7484).
- `writeConversations` writes the CM but does not call `hubPublish` (server.mjs:6522-6529). The hub's `hubPublish`
  sites are only server.mjs:4730, 4945, 4988, 11545, 12109 and 13297.
- `/conversations` is pumped every 5 s (server.mjs:9476). `conversationDoc` re-GETs the CM through a 2 s memo
  (server.mjs:6511-6519), which is 12 CM GETs a minute while Focus is open.
- `absorb` does not call `kickStatusTick` (server.mjs:6717-6800 compared with 5374).
- The hook's `NOTIFY` set leaves out `UserPromptSubmit` (seed/chat-hook.mjs:167), so idle-to-working waits for the
  30 s listing.

**Impact**
- Fixes a real missed-edge bug: a Stop seen up to 30 s late.
- The stage and agent word go from about 1-15 s late to about 1 s.
- About -12 CM GETs a minute with Focus open.
- This is the prerequisite for 4(b).
- About 20 lines.

**Change**
1. In `once`, set a `pending` flag when called mid-run and re-run once at the end. This is the hub's own
   `watch.again` pattern (server.mjs:9585-9592). Debounce doorbells by about 300 ms.
2. On a changed write, call `hubPublish(p => p === '/conversations')` and `kickStatusTick()`.
3. Serve `conversationDoc` from memory in the lease holder.
4. Add `UserPromptSubmit` to `NOTIFY`. That is about +5 doorbells a minute, each one exec.
5. Raise the `/conversations` floor to 60 s.

**Risk:** Low.

**Effort:** S.

### 7. `/vpn` is pumped every 5 s whenever any dev page is open, for a VPN that is usually off

**Evidence**
- DevShell watches `/vpn` on every dev page (DevShell.vue:130; server.mjs:9488).
- Each pump runs `vpnStatus` (server.mjs:13731-13752):
  - `vpnDoc`, a CM GET (server.mjs:13720)
  - `vpnSecrets`, which is 4 full secret-store LISTs every 30 s (server.mjs:13704-13718, 438-439)
  - `vpnControl`, an HTTP call with a 3 s timeout to a Service that does not exist when the pod is off
    (server.mjs:13685-13691)
  - a Deployment GET when the HTTP call fails (server.mjs:13734)
- That is about 32 apiserver calls and 12 failing HTTP calls a minute, continuously.
- `vpn.json` is written only by dev-api: request, login and dismiss (server.mjs:7677, 13770).

**Impact:** About **-30 apiserver and -11 HTTP calls a minute**. About 25 lines.

**Change**
1. Hold `vpn.json` in memory and publish `/vpn` on `vpnRequest`, login, logout and dismiss.
2. Pump every 5 s only while the phase is `starting`, `needs-login` or `connecting`, or while asks are pending.
   Otherwise pump every 60 s.
3. Learn whether the Deployment exists from the informer (#5), or from the fact that `ensureVpnPod` created it.
4. Make `secretFromStores` share one LIST, cached for 30 s, across all keys and callers: GH, Jira, Confluence, VPN
   and git name/email. Today it LISTs once per key (server.mjs:438, 494, 523, 574, 12705-12706, 13713).

**Risk:** Low.

**Effort:** S.

### 8. `/tools/<ws>` re-reads about 7 objects every 10 s while a workspace page is open

**Evidence**
- `toolsOf` asks each of the 6 kinds (server.mjs:5625, 5981-5983):
  - `podTool` GETs the namespace, then the Deployment, Service and pods when it exists (server.mjs:5838-5855).
  - `browserTool` does a DNS lookup (server.mjs:4204-4213, 5737-5738).
  - `rancherMasterTool` does a CM GET and an HTTP fetch, with a 6 s timeout, to the master host
    (server.mjs:5790-5800).
- Pump: server.mjs:9478.
- Leases change only through dev-api routes (start, stop, renew) and `reapTools` (server.mjs:6165-6200).

**Impact**
- About 30 apiserver calls plus 12 DNS and HTTP calls a minute become about 2 when idle. Running tools add 3 GETs
  each per tick today, and 0 after this change.
- About 30 lines.

**Change**
1. One `namespaces?labelSelector=tool-of=<ws>` LIST, or the informer.
2. `rancherMaster()` memoized for 30 s across workspaces.
3. Publish `/tools/<ws>` from start, stop, renew and reap.
4. A 10 s floor only while a tool is `running && !ready`. Otherwise 60 s.

**Risk:** Low.

**Effort:** S.

### 9. GitHub: a blanket 10-minute revalidation, and drains that read all 8 parts whatever moved

**Evidence**
- Every 10 minutes every held item is marked (server.mjs:5117-5121). That includes merged and closed items.
- A PR read is 6 REST parts plus 2 check parts, plus pending reviews (server.mjs:4825-4868).
- A read that finds nothing after a clock or feed hint is redone 15 s later in full (server.mjs:4931).
- An issue read is one non-conditional GraphQL call (server.mjs:4895-4904).
- The clock query already reads `updatedAt`, `state`, `headRefOid` and the checks rollup
  (github-store.mjs:461-473). Mergeability, the one thing revalidation exists for (github-store.mjs:21-23), is
  missing from it.
- `feedMoves` knows each event's type (github-store.mjs:543-562), but only the number is used.

**Impact**
- Revalidation goes from about 32 a minute to about 3.
- Drains go from about 16 calls a change to about 4.
- Total GitHub traffic goes from about 65 to about 18 a minute.
- Fewer GraphQL points are spent on unchanged issues.
- About 40 lines.

**Change**
1. Add `mergeable mergeStateStatus reviewDecision` to the clock query.
2. Revalidate open PRs hourly and closed or merged items never. The clock still covers them.
3. Map what changed to the parts that need reading:

   | Change | Parts read |
   |---|---|
   | `IssueCommentEvent` | discussion |
   | `PullRequestReview*Event` | reviews, comments |
   | `PushEvent` or a head change | meta, commits, files, checks |
   | checks rollup changed | checkRuns, statuses |
   | `updatedAt` only | meta |

4. The recheck repeats only those parts.
5. Serve `/my-work/pr/{n}/ci` from the store's `checkRuns` and `statuses` parts instead of 3 fresh calls
   (server.mjs:1500-1510). That route is used by Focus red cards and by agents' ci-triage.

**Risk:** Medium. A missed mapping shows a stale part until hourly revalidation, so keep the full read for an
unknown event type.

**Effort:** M.

### 10. The chat is polled every 1.5 s for each open chat

**Evidence**
- `POLL_MS = 1500` and `setInterval(poll)` (chat-conversation.ts:159, 2322).
- Each poll is a pod LIST plus a `/chat` proxied GET (chat-conversation.ts:911-921; state-api.mjs:714).
- It is visibility-gated (chat-conversation.ts:1115), but runs at that rate for as long as the chat is shown,
  even when idle.

**Impact**
- 80 calls a minute go to 40 with #4(a).
- A long-poll brings that to about 8 when idle and about 20 when busy.

**Change**
1. Have `/chat` take `wait=8000` (under `READ_TIMEOUT_MS` 10 s, pod-state.ts:73).
2. state-api holds the request open until the transcript size, the hook file's mtime or the pane hash moves,
   checking in-process every 500 ms. It already has `WAIT_MS` (state-api.mjs:92).
3. The browser re-polls immediately after an answer.

**Risk:** Medium. Proxy timeouts need care, and the pane capture cost moves into the pod's loop.

**Effort:** M.

### 11. MyWork and Focus re-ask GitHub and Jira for what dev-api already has, with no visibility guard

**Evidence: GitHub**
- MyWork runs `myWork` GraphQL every 30 s for the visible section, with no visibility guard
  (MyWork.vue:168, 244, 670).
- `issueStatuses` adds a second GraphQL call when issues are shown (github.ts:770-777).
- `githubToken` costs a secret GET every 30 s (api.ts:2284).
- dev-api's events poll runs the same four searches every 3 min and keeps the result as
  `auto.state.github.items` (automation-events.mjs:24, 113-117, 234-253). It is woken early by feed `concerns`
  (server.mjs:5097).

**Evidence: Jira**
- The Jira tab sends `myself` plus 6 filter searches every 30 s (jira.ts:184-230), each through the Rancher proxy,
  dev-api and Jira, uncached (server.mjs:13997).

**Impact**
- -2 to -4 GraphQL and -2 secret GETs a minute per MyWork tab.
- Jira goes from 14 calls a minute per tab to about 1 shared (60 s cache), and 0 when hidden.
- Browser and dev-api agree on what "asked to review" means.
- About 100 lines move. About 60 browser lines (`queryFor` and the merging) are deleted.

**Change**
1. Serve `/my-work/queue` from the events poll snapshot, grouped by `roles`, as a watchable topic pushed when the
   poll records a change. Add the few display fields MyWork needs (author, `updatedAt`, checks rollup); the nodes
   query already reads them.
2. Keep `unassigned` and the board statuses in the browser, on a 5 min cache.
3. Serve `/my-work/jira/queue` with a 60 s cache.
4. Put MyWork's timer behind `everyWhileShown`.

**Risk:** Medium. The queue is the default token owner's (single-person harness, server.mjs:458-466), and it
becomes per person only when dev-api knows the caller.

**Effort:** M.

### 12. Dead or duplicated gated polls

**Evidence and change**
- **`/automations/claims`**
  - The browser asks every 20 s per tab (agent-defs.ts:308-345).
  - Nothing sets `needsDashboard: true` (server.mjs:10385, 13831).
  - Delete `tickAgents` and `claimReviews`, plus the claims, claim and report routes. That is about 110 lines.
- **`/workspaces/coded`**
  - Asked every 30 s, read only when `!server` (section 1, item 8).
  - Delete it. That is about 40 browser lines and the route if nothing else uses it.
- **`watchSkills`**
  - Every tab asks `/agent-seed/version` every 60 s (DevSidebar.vue:167-186).
  - When the version moves, every tab runs `refreshSkillsEverywhere`, a `POST /prepare` per running workspace
    (skills.ts:67-85).
  - dev-api's `wsPrepareOnce` lock and stamp keep this safe (server.mjs:13170-13180), but it still costs
    N tabs × 30 POSTs, each with a pod lookup.
  - With no tab open a saved skill never propagates.
  - Move the loop into the lease holder, which already computes `seedVersion` (server.mjs:2126).
- **`autoStopIdle`**
  - It is a no-op for `lte-*` workspaces (workspace-status.ts:1014).
  - Keep it only for legacy workspaces, or delete it with them.

**Impact:** About -6 calls a minute per tab, 30 × N POSTs per skill save, and about 200 lines deleted.

**Risk:** Low.

**Effort:** S.

### 13. Smaller: SSE resubscription re-pumps every topic

**Evidence**
- WebSocket upgrades do not survive the proxy chain (events.ts:16-23), so SSE is the transport in practice.
- Any change to the watch set closes and reopens the stream (events.ts:179-197). This includes navigation, a PR
  tab or a different `status.pr`.
- On close, a loop whose last subscriber left is deleted (server.mjs:9654-9658), and recreated with an immediate
  read on rejoin (server.mjs:9628-9635).

**Impact:** One burst of N topic reads per navigation, about 10-20 dev-api reads. Some of those are apiserver
calls, such as `/registrar`, `/vpn` and `/tools`.

**Change:** Keep a loop for about 30 s after its last subscriber leaves. Optionally send subscription changes as a
`POST /events/subscribe?client=<id>` beside a stream that stays open.

**Risk:** Low.

**Effort:** S.

---

## 3. Proposed call topology (after 1-12)

```mermaid
flowchart LR
  subgraph BR["Browser tab (visible only)"]
    UI["stores: statuses+agents, registrar, conversations, github items, queue"]
  end
  subgraph DA["dev-api (lease holder)"]
    INF["informer: AppInstances, ns, deploy, pods, tool ns"]
    MEM["memory: registrar, statuses+agents, conversations, vpn, tools, gh store"]
    GH["GitHub: clock 20s + feeds 60s ETag + targeted part reads; revalidate open PRs hourly"]
  end
  K8S[("apiserver")]
  AP["agent pod: hooks + state-api"]
  K8S -- "watch events" --> INF
  INF --> MEM
  AP -- "doorbell incl. UserPromptSubmit" --> DA
  DA -- "exec states-all on doorbell / 30s (trailing rerun)" --> AP
  MEM -- "push on change only (registrar, status+agents, conversations, vpn, tools, queue)" --> UI
  UI -- "actions; 60s sweep: one /v3/clusters + cached ranchers" --> K8S
  UI -- "chat long-poll wait=8s; names cached 60s" --> AP
  GH --> MEM
```

**What remains on a timer:**

| Owner | Timer |
|---|---|
| Browser | the 60 s sweep |
| Rail | the 60 s evidence beat |
| Open chat | its long-poll |
| dev-api | the 30 s listing |
| dev-api | the 20 s clock and 60 s feeds |
| dev-api | the 3 min events poll |
| dev-api | adaptive `/vpn` and `/tools` pumps, 60 s when quiet |

Everything else is a push of a value dev-api already holds.
