# dev-extension data model: deduplication critique

Lens: every entity or derived value with more than one store, more than one writer, or more than one place
that computes it; routes or modules that do the same job; caches that mirror caches. Every claim below was
re-checked against the snapshot at `/tmp/claude-1000/dx-model/pkg/dev-extension` (cites are relative to it;
`server.mjs` = `dev-api/server.mjs`). Call counts use the assumptions in `current-model.md` §3.3 (one tab,
sidebar plus one WorkspaceRail, 30 workspaces, about 5 active conversations, about 10 hook doorbells a minute).

## 0. Corrections to `current-model.md` found while verifying

1. **The agent-state algorithm has three copies, not two, and they have already drifted.** `conversationState`
   (server.mjs:6408-6496) and `activityBucket` (chat-state.mjs:1354-1440) are copied line for line. The comment at
   server.mjs:6447-6448 says "these two are one algorithm with two homes and they have to agree". The third copy is
   a shell re-implementation of `sessions.sh states` inside `conversationStatesByExec` (conversations.ts:367-439).
   It already disagrees with the real verb:
   - the browser copy prints a separate `subAgo` column (conversations.ts:398-404);
   - `sessions.sh states` folds subagent mtimes into `wrote` (seed/agent/sessions.sh:371-376);
   - so dev-api always sees `subAgo = -1` (server.mjs:6449-6450).

   "Copy D" (server.mjs:10443-10512) is not a fourth algorithm. It only maps copy A's `item.state` onto run states.
2. **The model counts Vuex `findAll` as free, and it is not.** `reconcileUnrendered` and `releaseTerminating` call
   `findAll` with `opt: { force: true }`, which makes a real request (apps.ts:344, 505). So the sidebar sweep makes
   at least 2 more forced AppInstance LISTs than the model counts.
3. **`/workspaces/coded` is called for nothing.** `refreshCoded` runs on every sweep, gated at 30 s
   (workspace-status.ts:717-740, 897). Its result `coded[]` is read only on the `!server` paths
   (workspace-status.ts:801, 902, 917), and those never run against a current dev-api.
4. **The "Update everywhere" skill rollout runs from every open tab.** `watchSkills` (DevSidebar.vue:167-185)
   keeps a per-tab `skillsSeen`. When the seed version moves, each tab calls `refreshSkillsEverywhere`
   (skills.ts:67-85), which sends one `POST /prepare` per running workspace.
5. **`conversationPane` reads tmux in the wrong pod.** workspace-tools.ts:161-171 runs `tmux has-session` in the
   workspace pod, but conversations run in the agent pod (agent.ts:1150-1165 does the same read there). Its two
   callers therefore always get `running: false` (reviews.ts:1323, focus-artifacts.ts:1074).
6. **Focus asks for the wrong repo's CI failures.** `ciOf` already holds the store's CI counts (`detail.meta.ci`,
   focus-artifacts.ts:563). It then calls `ciFailures(pr)` with no repo (focus-artifacts.ts:578), and the browser
   wrapper defaults to `rancher/dashboard` (reviews.ts:314-315). On a PR in any other repository, the card shows
   another PR's red checks.
7. **The browser stage writer can bring back records that dev-api deleted, and can lose a manual stage.**
   - `flush` writes `{...cache, ...parse(cm), ...pending}` (stages.ts:173). Any key still in this tab's 60 s cache
     comes back after dev-api has removed it (dev-api deletes stray names at server.mjs:11524-11529).
   - A PUT that loses the race with dev-api's 15 s writer is only marked dirty (stages.ts:190-193).
     `setManualStage` still resolves, because `save` swallows the error (stages.ts:149-155). The next dev-api tick
     then reconciles without the manual hold and the stage reverts.

---

## Ranked findings

| # | Finding | Calls saved (per tab unless noted) | Lines deleted (est.) | Effort |
|---|---|---|---|---|
| 1 | Registrar: a heartbeat defeats change detection, and every push is followed by a re-read | about 210 req/min; dev-api 16/min | about 40 | S |
| 2 | Agent state: three algorithms and two pipelines for one fact | about 36 req/min browser; about 90 script runs/min in the agent pod; about 10 execs/min dev-api | about 300 | M |
| 3 | Stage: two writers, two derivations, a watch that reads back its own writes | 3-4 req/min; Jira per bug per tab becomes per bug | about 430 | M |
| 4 | Browser reconcilers repeating dev-api work, and dead claim paths | about 35 req/min (31 after #1); N×M prepares on each skills change | about 450 | S-M |
| 5 | dev-api lists Installations about 18 times a minute and reads its own ConfigMaps back | about 40 apiserver req/min (cluster-wide) | about 60 | M |
| 6 | GitHub: three ingest paths for the same PRs, plus two uncached side reads | 2+ GraphQL/min per MyWork tab; 3 REST per `/ci`; 1 GraphQL per PR tab mount | about 350 | S (a), L (b) |
| 7 | PR detail delivered twice per change; two topics per fact; review files keyed by number only | 1 multi-KB GET per change per open page | about 80 | S-M |
| 8 | Conversation lifecycle written by both browser exec and dev-api | 1-3 execs per action | about 200 | M |
| 9 | Per-tab sweeps of cluster-wide facts that should be read once | 10-20 req/min | about 40 | S-M |
| 10 | Artifacts kept by three implementations | - | about 50 | S |
| 11 | Hygiene: copied constants, helpers and fallbacks | - | about 120 | S |

---

### 1. Registrar: a heartbeat defeats change detection, and every push is followed by a re-read

**Evidence**
- `reconcileRegistrar` writes `{at: new Date().toISOString(), workspaces}` on every tick, whether or not anything
  changed (server.mjs:9122). It runs every 15 s (server.mjs:14340-14341).
- `NOT_NEWS` holds only `ageMs`, `watchedAt` and `checkedAt` (dev-api/news.mjs:28), so `at` changing alone counts
  as news. The `/registrar` pump, at 5 s (server.mjs:9467), therefore pushes about every 15 s.
- The sidebar ignores the frame's contents and runs the full `refresh()` (DevSidebar.vue:498, 550-615).
  `refresh()` then reads the same document again through Steve (`registrarWorkspaces`, api.ts:852-878).
- dev-api's own pump also reads the ConfigMap back from the apiserver every 5 s (`readDoc`, server.mjs:7739),
  even though the document was built in memory a moment earlier.
- The same document is read through Steve again by MyWork (MyWork.vue:580, 671, 889), Focus (Focus.vue:555,
  1156), Workspaces (Workspaces.vue:36, 134), WorkspaceDetail (WorkspaceDetail.vue:369), reviews.ts:794,
  api.ts:1021 and skills.ts:68.

**Duplicated:** one document has four copies: dev-api memory, the ConfigMap, the hub frame and the Steve re-read.

**Keep as the one source:** dev-api's in-memory registrar, served on `/registrar` and published only when
`workspaces` changes.

**Delete:**
- the unconditional rewrite;
- the CM read-back in the pump;
- the browser's Steve re-read, replaced by the frame payload through `listAllWorkspaces`, backed by
  `events.ts readPath('/registrar')`.

Keep the ConfigMap as the persisted copy, written on change only. Its liveness heartbeat (`at`) moves to a
separate key, or an annotation, that the 90 s staleness check (api.ts:847, 869) reads.

**Impact**
- Sidebar `refresh()` drops from about 5 to about 1.2 runs a minute. At about 53 requests per run (model §3.3)
  that saves **about 210 req/min per tab**.
- dev-api saves 4 CM PATCHes and 12 CM GETs a minute.
- MyWork, Focus and the other pages each save one Steve GET per load.
- About 40 lines change.

**What breaks / risk**
- The browser's live fallback (`listAllWorkspacesLive`) keys off staleness, so the heartbeat must stay readable.
- During a RollingUpdate overlap, two replicas publish. That is harmless, because the content is identical.

**Effort:** S.

### 2. Agent state: three algorithms and two pipelines for one fact

**Evidence**
- *Algorithms:* the three copies listed in §0.1. A fourth, `deriveState` (chat-state.mjs:760), reads transcript
  content for an open chat. It takes different input and is fine to keep, but it can disagree with the dot.
- *Pipelines:* `sessions.sh states-all` runs in the agent pod by two independent clients:
  - the state-api feed: every 2 s while watched, with a 2.5 s cache (state-api.mjs:72, 945, 962-963);
  - dev-api `listingTick`: by exec, every 30 s plus each Stop, Notification or SessionEnd doorbell
    (server.mjs:6594-6640, 14358-14359; seed/chat-hook.mjs:167-176).
- The doorbell carries no payload. dev-api therefore re-lists every conversation (about 200) to learn about one.
- dev-api works out `agent` for every workspace and includes it in `/workspaces/status` (server.mjs:11391-11394).
  The browser's `fromServer` drops it (workspace-status.ts:537-553) and recomputes it through `refreshAgents`
  (workspace-status.ts:478-523). That path costs two `dev-agents` pod LISTs per read, `agentPod` and
  `agentPodStartedAt` (agent.ts:424-433, 552-562, 591-594).
- `listingTick` writes the `dev-conversations` CM but neither publishes `/conversations` nor kicks the status tick
  (server.mjs:6522-6529; no `kickStatusTick` call outside server.mjs:4995, 13225, 13296). So the stage sees an
  agent event only up to 15 s later, and Focus up to 5 s later (pump).
- The workspace rank table is copied as well: `RANK` (workspace-status.ts:445-447) and `AGENT_RANK`
  (stage-derive.mjs:30-32).

**Keep as the one source:** dev-api's conversation snapshot.
- dev-api imports `activityBucket` from chat-state.mjs. That module's only import is `agent-clis.mjs`
  (chat-state.mjs:29), and dev-api already imports root `.mjs` files (server.mjs:33-60).
- The doorbell posts the row it just wrote, `{id, event, at, notification, transcript}`. dev-api folds that one
  row into memory without an exec, publishes `/conversations`, and calls `kickStatusTick`.
- `UserPromptSubmit` is added to `NOTIFY` (chat-hook.mjs:167), so "working" also arrives by push.
- The 30 s `states-all` sweep stays, for transcript or subagent activity that fires no hook and for liveness.
- `sessions.sh states-all` gains a `title` and `cli` column, so the snapshot can also feed the rail's tab strip.

**Delete:**
- `conversationState` (about 90 lines);
- `conversationStatesByExec` (about 73);
- the bucket path of `sessionStates` (about 60);
- `agentConversations` and `refreshAgents` (about 70);
- the `RANK` copy;
- the browser takes `agent` from `/workspaces/status` and per-conversation state from `/conversations`;
- the state-api feed's `states`, `states:<ws>` and `sessions:<ws>` watches. Keep the state-api for `/chat`,
  `/report` and `/origins`.

**Impact**
- Rail: about 24 + 12 req/min of pod LISTs and state reads go away.
- Agent pod: about 96 `sessions.sh` runs a minute for one page (model §3.3) become 2 a minute from dev-api.
- dev-api: about 10 execs a minute (doorbells) become 0. About 35 apiserver req/min in the listing path drop to
  about 6.
- **The dot and the stage can no longer disagree**, because they come from one computation. Dot latency becomes
  about 1 s on any hook, instead of 2-17 s (or up to about 60 s with no rail open).

**What breaks / risk**
- On multi-node clusters this works only because the input reaches dev-api by exec or push, never by the
  node-local mount (server.mjs:6294-6302). The design keeps that.
- Doorbell rows are untrusted input from the agent pod. Validate them with `CONVERSATION_ID` and cap the field
  sizes.
- A tab on an old bundle that still reads the state-api keeps working while both paths exist.

**Effort:** M.

### 3. Stage: two writers, two derivations, a watch that reads back its own writes

**Evidence**
- *Writers:* dev-api `writeDerivedStages` uses GET+PUT with a resourceVersion and retries 409s
  (server.mjs:11411-11450). The browser `flush` does its own GET+PUT (stages.ts:157-195). Manual stages always come
  from the browser (stages.ts:223-250; WorkspaceRail.vue:1571, 1582).
- *Derivations:* the browser re-derives review and fix stages whenever `serverRefresh` returns null
  (workspace-status.ts:599-697). It uses its own agent state (copy B) and its own `prDetail` (reviews.ts:114).
  It also has a `server === false` path for a dev-api "from before the route", but dev-api's code ships inside
  this bundle and is rewritten at every login (`installDevResources`: product.ts:61, api.ts:2655). Those paths
  only run in the race while a rollout is in progress, which is exactly when they would write a different answer.
- *Jira bugs:* only the browser derives these. Each tab calls `/my-work/jira/{KEY}/detail` per bug every 5 min
  (workspace-status.ts:637-662, 830-866), while dev-api returns `null` (server.mjs:11362-11365). The mapping
  `jiraStageOf` is already shared (jira-steps.mjs:91).
- *Read-back:* dev-api runs a k8s watch on its own stage CM (`watchStageStore`, server.mjs:10812-10840). It also
  keeps a slim copy in `.automations/state.json` (`slimStages`, server.mjs:10765-10792). Both exist only to diff
  for `stage.changed` events (automation-events.mjs:588-624). The comment at automation-events.mjs:7-8 still says
  "every dashboard writes the stage into (stages.ts)".
- Plus the two bugs in §0.7, the deleted records coming back and the manual stage that reverts, and the unused
  `refreshCoded` in §0.3.

**Keep as the one source:** dev-api, as the only writer of `dev-workspace-stages`. Add
`PUT /workspaces/{n}/stage {stage | null}`, which runs `reconcileRecord` with `manual: true` through
`writeDerivedStages` and kicks the tick. Then:
- `writeDerivedStages` emits `stage.changed` events directly, from the diff it already has between `stored` and
  `merged`;
- the status tick derives Jira bug stages through `jiraStageOf`, with one detail read per bug per 5 min in total;
- `MyWork` `storedStages` reads `stage` and `manual` from `/workspaces/status`, which already carries them
  (server.mjs:11391-11393).

**Delete:**
- stages.ts `reconcileStage`, `flush`, `ensureLoaded` and the cache (about 150 lines; 30 or so remain);
- the browser fallback derivation and `readStale` (about 200);
- `refreshCoded` and `/workspaces/coded` (about 40);
- `watchStageStore`, `takeStages`, `slimStages` and the `stages` key of `state.json` (about 80).

**Impact**
- Browser: about 3-4 req/min per tab (coded 2, stage CM 1, Jira bug reads).
- Two real bugs removed (§0.7).
- One long-lived watch and its re-lists removed from dev-api.
- About 430 lines.

**What breaks / risk**
- A manual stage needs dev-api to be reachable. It already is for every status.
- Automations that relied on seeing browser-written stage changes now see them from the route, so emit the event
  there too.
- An old tab still writing the CM directly during the changeover is overwritten by the next tick. Accept that,
  or keep the watch for one release.

**Effort:** M.

### 4. Browser reconcilers repeating dev-api work, and dead claim paths

**Evidence and proposal, one item each**

**(a) Workspace terminal scripts and RBAC have two writers.**
- dev-api's `wsFinishNamespace` writes the ServiceAccount, two RoleBindings and the `dev-terminal` ConfigMap from
  the agent seed (server.mjs:12474-12510).
- The browser's `refreshWorkspaceScripts` → `ensureWorkspaceScripts` → `ensureWorkspaceRbac` and
  `ensureWorkspaceTerminal` writes the same objects (api.ts:1058-1088, 1205-1245, 1876-1897, 2104). Its file list
  (api.ts:1738-1741) is identical to dev-api's `WS_TERMINAL_FILES` (server.mjs:11997).
- The browser's version costs `/v3/clusters` plus **one CM GET per workspace on every sweep**, about 31 requests.
- *Keep* dev-api. `reconcileRegistrar` already lists the labelled namespaces every 15 s (server.mjs:9012-9015). Add
  one cluster-wide `configmaps?fieldSelector=metadata.name=dev-terminal` LIST and rerun `wsFinishNamespace` for a
  namespace that lacks it.
- *Delete* about 150 browser lines.
- *Saves* about 155 req/min today, or 31 a minute after #1.

**(b) Installations are rendered and released by two parties.**
- dev-api renders workspace Bundles (`wsRenderBundle`, server.mjs:12440, using render-core.mjs). The browser's
  `reconcileUnrendered` and `rerenderIfStale` render them again through the Apps Plus model (apps.ts:336-376,
  427). Whichever renders last wins, and the browser's re-render can replace the Bundle that dev-api produced.
- dev-api's `finishDeletes` releases finalizers (server.mjs:9135-9180). The browser's `releaseTerminating` does the
  same (apps.ts:501-520). The browser comment "there is no controller for that" (apps.ts:482-484) is out of date;
  see server.mjs:9126-9133.
- *Keep* dev-api for workspaces. Keep the browser path only for Installations dev-api skips, that is those with
  `provisionCluster.enabled` (server.mjs:9161) and Ranchers.
- *Saves* 2-5 forced LISTs per sweep (§0.2).

**(c) The review-claim path is dead code.**
- `actionOf` returns only `'script'` or `'agent'` (dev-api/automation-rules.mjs:37-39). So `newAutoRun` never
  creates `kind: 'review'` runs (server.mjs:10255).
- Everything that handles them is therefore dead:
  - `claimableReviews`, `claimAutoRun`, `reportAutoRun` and their routes (server.mjs:10381-10430, 7711-7713);
  - `startWaitingReviews` (server.mjs:13827-13855);
  - the `REVIEW_CLAIM_*` branches of `settleAutoRuns` (server.mjs:10471-10483);
  - the browser's `tickAgents` and `claimReviews` (agent-defs.ts:296-347).
- *Delete* about 170 lines.
- *Saves* 3 req/min per tab.

**(d) The skill rollout runs once per tab** (§0.4).
- With N tabs open, each one runs `POST /prepare` for each of M workspaces, one after another. Each prepare is up
  to six execs with a 180 s timeout (server.mjs:12637-12740).
- *Keep* dev-api. The lease holder compares `seedVersion()` (server.mjs:2126) with the last version it rolled out,
  and prepares each running workspace once.
- *Delete* `watchSkills` and the per-tab loop (about 50 lines).

**(e) `/workspaces/coded`** (§0.3). Delete it; it is covered by #3.

**Risk:** (a) removes the repair path for a namespace that a re-render recreates while dev-api is down. That is
acceptable, because nothing else about the workspace works without dev-api either.

**Effort:** S for (c), (d) and (e); M for (a) and (b).

### 5. dev-api lists Installations about 18 times a minute and reads its own ConfigMaps back

**Evidence**
- The same AppInstance LIST is made by:
  - `reconcileWorkspaces`, every 15 s (server.mjs:9189);
  - the status tick through `workspacesForStatus`, every 15 s (server.mjs:11251);
  - `ghStoreWanted`, which calls the same function every 15 s (server.mjs:4633, 4738-4739);
  - `reconcileTeardown`, every 60 s (server.mjs:8676);
  - `reapTools`, every 60 s (server.mjs:6166);
  - `workspaceRequest` (server.mjs:13045);
  - housekeeping (server.mjs:14295);
  - **and the agent pod's `registrar-state.sh`, every 15 s** (seed/agent/registrar-state.sh:34-35).

  That comes to about 18 LISTs a minute of one resource across two processes. Two of the three dev-api readers
  then also read the tree directories separately.
- `registrar-state.sh` rewrites `dev-workspaces-downstream` every 15 s with a fresh `lastSeen`, so it always counts
  as a change (registrar-state.sh:75-86). dev-api reads that CM back every 15 s (server.mjs:9030).
- The conversations document is re-read from the apiserver:
  - on every listing (`conversationDoc(true)`, server.mjs:6718);
  - on every 5 s pump that misses the 2 s memo (server.mjs:6510-6519);
  - on every status tick (`agentsByWorkspace`, server.mjs:11273-11289);
  - for the run settle (server.mjs:10490).

  The comment at server.mjs:6497-6506 explains this as idempotent double-writers during a rollout. With the lease
  already gating every other writer (`auto.holder`), the listing can be lease-gated too and keep its doc in memory.

**Keep as the one source:** one AppInstance list+watch in dev-api, using the same pattern as `watchStageStore`,
feeding an in-memory workspace index that all of these readers use. Also:
- `listingTick` is gated on the lease, and its document stays in memory; the CM is written only on change, for
  restart and handoff;
- `registrar-state.sh` receives the downstream names from dev-api, or dev-api reads downstream Deployments itself
  with the same secret, so the agent pod stops listing Installations.

**Impact**
- About 16 Installation LISTs a minute.
- About 25 CM GETs a minute (conversations reads plus the downstream CM).
- 4 CM applies a minute from the agent pod.
- About 40 apiserver requests a minute in total, more on busy clusters.
- About 60 lines removed and 60 added (the watch).

**Risk:**
- Watch reconnect and a 410 "too old" both need a re-list, already solved at server.mjs:10822-10830.
- Without a lease, a non-holder replica reads stale memory for a few seconds during handoff.

**Effort:** M.

### 6. GitHub: three ingest paths for the same PRs, plus two uncached side reads

**Evidence**
- **The store** (server.mjs:4631-5125; github-store.mjs) holds each PR as 8 REST parts with ETags, refreshed by a
  20 s GraphQL clock, 60 s feeds and a 10 min revalidation.
- **The events poll** (server.mjs:10671-10760) separately reads `GITHUB_NODES_QUERY` (comments, reviews, threads,
  commits; automation-events.mjs:56-77) for every item that moved. It keeps its own per-item snapshot in
  `.automations/state.json` `github.items`, and then marks the store item `events-poll` (server.mjs:10728).
  **The same change is therefore read twice**, once as GraphQL nodes and once as REST parts. The store also
  depends on the poll for `roles.watch` (server.mjs:4782-4791).
- **The browser** `myWork` (github.ts:755-840) runs the same four searches as `watchQueries`. The comment at
  automation-events.mjs:110-111 says they are meant to "agree on what asked means". MyWork runs them every 30 s per
  visible section (MyWork.vue:244), and Focus once per load (Focus.vue:1187).
- **The fix workspace's linked PR** is looked up by identical GraphQL in both halves: github.ts:890-913, 921-929,
  1027-1044 and server.mjs:11116-11132, 11294-11318. WorkspacePr.vue:82 looks it up again, although
  `/workspaces/status[name].pr` already holds the answer.
- **`/my-work/pr/{n}/ci`** re-reads `pulls/n`, check-runs and status on every call (server.mjs:1500-1531). The
  store already holds `checkRuns` and `statuses`, but trimmed, without `id` or `output` (github-store.mjs:226-235).
  Plus the wrong-repo bug in §0.6.

**Keep as the one source:** the store.

**(a) S:**
- Add `id`, `output.title`, `output.summary` and `output.annotations_count` to `PART_FROM.checkRuns`, and build
  `ciFailures` from the store item. The annotations and log routes stay live.
- Delete the browser's `linkedPullRequest` and `branchPullRequest`; the PR tab takes `pr` from the status.
- Pass `repo` in `ciOf`.

**(b) L:**
- Widen `isWanted` (github-store.mjs:128-130) to items in a watch set.
- Serve `/my-work/queue` (lines filtered by `watch`) from the store, pushed on change, and point MyWork and Focus
  at it.
- Generate automation events by diffing old and new `detail` in `ghStoreChanged` (server.mjs:4982), rather than
  from the poll's nodes snapshot.
- Shrink the poll to the light search, which decides watch-set membership.
- Delete `GITHUB_NODES_QUERY`, `githubRound`'s item snapshot and the browser `myWork` GraphQL.

**Impact**
- (a) saves 3 REST calls per `/ci` (one per red Focus card plus 2 prefetched neighbours), and 1 GraphQL per PR tab
  mount and per fallback.
- (b) saves 2+ GraphQL a minute per MyWork tab and 1-2 per Focus load, ends the double read of every moved item,
  and removes about 300 lines. MyWork and Focus also become push-fresh instead of 30 s or per-load.

**What breaks / risk (b)**
- **Identity.** The browser searches `@me` with the person's PAT. dev-api uses the default owner's token
  (`DEV_SECRET_OWNER`; server.mjs:438-481), so a shared cluster would show everyone the default owner's queue.
  Watch sets must be kept per owner; the token cache is already per caller (server.mjs:337).
- `reviewThreads` comes from GraphQL. REST `pulls/n/comments` covers the same comments but not resolution state.
- The event "stamps" logic has to be re-pointed at REST parts.

**Effort:** S for (a); L for (b).

### 7. PR detail delivered twice per change; two topics per fact; review files keyed by number only

**Evidence**
- `ghStoreChanged` publishes to `/github/items/o/r/n` and to `/my-work/pr/n` (server.mjs:4988-4990). The second
  topic has no watcher, and it is matched on the number alone, so a change to `harvester/x#1202` would also reach a
  watcher of `rancher/dashboard#1202`.
- Watchers of the item topic drop the pushed detail and GET `/my-work/pr/n` instead:
  - WorkspacePr (WorkspacePr.vue:248-252);
  - the rail's `refreshEvidence`, which also re-execs the branch read (WorkspaceRail.vue:2853-2873).
- The browser keeps a third copy beside `githubStore.items`: the `prDetail` 25 s TTL cache (reviews.ts:114-120).
- Each local-review fact has two topics, pumped at 2.5 s each: `/comments` and `/comments/revision`
  (server.mjs:9479-9480).
- The review files are keyed by PR number with no repo (`reviewPaths`, server.mjs:1651-1660). `workspaceForPr`
  stages the file into the first directory matching `pr-<n>$` (server.mjs:1636-1643). Meanwhile the GitHub store
  keys by `owner/name#n` (github-store.mjs). The status tick merges `localComments(i.pr)` into whichever repo's PR
  it is deriving (server.mjs:11345-11350).

**Keep as the one source:**
- `/github/items/o/r/n` for the GitHub part;
- one `/my-work/pr/{repo}/{n}/review` topic for local comments, drafts and the run, published by the routes that
  write them, with an `fs.watch` on the directory for direct edits by agents.

Pages compose the two. The review store moves to `.artifacts/<owner>__<name>-pr-<n>/review/` and still reads the
old path as a fallback.

**Delete:**
- the `/my-work/pr/n` publish and topic;
- `prDetail`'s cache and the forget-and-reload pattern;
- `/comments/revision` (about 80 lines).

**Impact**
- One composed-detail GET per change per open PR page and per rail, which can be MBs on big PRs.
- Two 2.5 s pumps become one push.
- Cross-repo number collisions are fixed.

**Risk:** the key change needs a migration, or a dual read for existing `.artifacts/pr-<n>`.

**Effort:** S-M.

### 8. Conversation lifecycle written by both browser exec and dev-api

**Evidence**
- dev-api registers conversations and queues their first message (`wsConversation`, `agentFile`;
  server.mjs:12188-12384). The browser does the same jobs again by exec:
  - `startInProject`, `queueSessionPrompt`, `stageSessionContext` and the `.by` writes (agent.ts:885-1115);
  - fork, through browser `startConversation` (conversations.ts:613-745);
  - `startPaneDetached` (conversations.ts:757-780), called by the rail even after dev-api has registered the
    conversation (WorkspaceRail.vue:3103-3108);
  - end and rename (conversations.ts:653-690).
- dev-api's setup also starts panes (`wsStartPane`, server.mjs:12788-12828).
- There are two pane readers, and one of them reads the wrong pod (§0.5).
- There are two `podExecOnce` implementations (api.ts:3181 and pod.ts:199).

**Keep as the one source:** dev-api routes:
- `POST /conversations` (new, fork, start pane);
- `POST /conversations/{id}/send`;
- `PUT .../title`;
- `DELETE`.

They reuse `paneSendScript` (pane-send.mjs) and the doorbell from #2. The browser keeps exec only for interactive
TTY terminals and image upload chunks.

**Delete:** browser write helpers (about 200 lines); `workspace-tools.ts conversationPane`, replaced by the
agent-pod version or by `/chat`.

**Impact**
- 1-3 execs per action move to one in-cluster call.
- The agent pod's sessions directory gets one writer, so id allocation races between browser and dev-api go away.
- Pane-state reads come from the right pod.

**Risk:** latency on actions such as typing into a pane, which now go browser → proxy → dev-api → exec instead of
browser → exec. Measure it.

**Effort:** M.

### 9. Per-tab sweeps of cluster-wide facts that should be read once

**Evidence**

Each tab's `refresh()` makes:
- 2-4 `/v3/clusters` reads (api.ts:159, 166, 1888, 1916; ranchers.ts:111);
- per cluster, nodes, **all pods** and node stats (api.ts:166-200);
- `listRanchers`: bundles, CAPI machines and per-instance reads (ranchers.ts:98-215);
- `readPrefs`, with no cache (prefs.ts:98). `savePrefs` reads twice before it writes (prefs.ts:129-133).

Elsewhere:
- AutomationsTab lists `dev-agent-*` through Steve every 15 s (AutomationsTab.vue:131), while dev-api holds
  `auto.defs`.
- The MyWork Jira tab runs 7 Jira calls every 30 s per tab (jira.ts:200-232).
- dev-api already serves the local node's numbers on `/system/stats` (server.mjs:7410-7437), which partly overlaps
  `listClusters` for `local`.

**Proposal**
- S: a one-sweep memo for `/v3/clusters` and prefs (invalidated by `savePrefs`).
- M: a dev-api `/system/clusters` hub topic pumped at 30 s and shared by all tabs, `/automations/defs` served from
  `auto.defs`, and a `/my-work/jira/queue` topic.

**Impact:** 10-20 req/min per tab; the total grows linearly with the number of tabs.

**Risk:** cluster-wide pod LISTs from dev-api need RBAC on downstream clusters, so keep browser reads for
downstream.

**Effort:** S-M.

### 10. Artifacts kept by three implementations

**Evidence:** the same `cp -al src → .artifacts/<ws>` plus `.set.json` is done three times, each writing a
different `.set.json` shape:
- agent `keep-artifacts.sh` writes `{workspace, keptBy}` (seed/agent/keep-artifacts.sh; boot.sh:141-145);
- housekeeping `captureArtifacts` writes its own tag (dev-api/housekeeping.mjs:475-510);
- `removeTree` writes `{workspace, issue, pr, capturedAt}` (server.mjs:13467-13485).

**Keep as the one source:** housekeeping.mjs's function, in dev-api, which already runs `sweepOnce` about every
10 min. `removeTree` calls it, and the agent's 15 min loop is dropped.

**Impact:** about 50 lines, and one `.set.json` schema.

**Risk:** the agent loop also covers the case where dev-api is down. Housekeeping's fallback already covers that
(api.ts:1484).

**Effort:** S.

### 11. Hygiene: copied constants, helpers and fallbacks

- The dev-api base URL is copied 9 times, and `conversations.ts:148` builds it from `clusterBase(STUDIO_CLUSTER)`
  (github-store.ts:22, reviews.ts:47, events.ts:56, workspace-service.ts:21, ranchers.ts:536, previews.ts:179,
  api.ts:1484, 3120). Export one `DEV_API` from api.ts. api.ts:3120 uses the current cluster's `BASE`; decide
  whether that is intended.
- `RANK` and `AGENT_RANK` are copied (see #2). `LINKED_PR_QUERY` and `BRANCH_PR_QUERY` are copied (see #6).
- There are two `podExecOnce` implementations (see #8).
- Extension Studio fallbacks remain although Studio is gone (server.mjs:9130):
  - `agentPod` lists `extension-studio` whenever `dev-agents` has no running pod (server.mjs:6540-6560);
  - `w.__extensionStudio` and `STUDIO_*` events in the browser (conversations.ts:781-890, api.ts:1285).
- The comment at server.mjs:14351-14356 still describes a 5 s refresh that was removed (server.mjs:6294-6305).

**Impact:** about 120 lines; one 404 LIST per `agentPod()` call while the agent pod is restarting.

**Effort:** S.

---

## Ownership after the changes (one writer per fact)

| Fact | Single owner / store | Browser gets it from |
|---|---|---|
| Workspace list | dev-api index (AppInstance watch); CM written on change | hub `/registrar` frame |
| Conversation state, title and counters | dev-api snapshot (doorbell rows plus 30 s sweep), `activityBucket` | hub `/conversations`; `agent` on `/workspaces/status` |
| Stage (auto and manual) | dev-api `writeDerivedStages`; `PUT /workspaces/{n}/stage` | `/workspaces/status` |
| Jira bug stage | dev-api status tick (`jiraStageOf`) | `/workspaces/status` |
| PR/issue, CI, personal queue | dev-api GitHub store (watch sets per owner) | `/github/items*`, `/my-work/queue` |
| Local review docs | `.artifacts/<repo>-pr-<n>/review/*`, published on write | `/my-work/pr/{repo}/{n}/review` |
| Namespace objects, renders, finalizers | dev-api (except `provisionCluster` Ranchers) | - |
| Agent-pod writes (new, send, title, end, fork, pane) | dev-api conversation routes | - |
| Artifact capture | housekeeping.mjs | - |
