# Browser data layer: what the dev-extension page holds, fetches and derives

Source snapshot: `/tmp/claude-1000/dx-model/pkg/dev-extension` (read-only). All paths below are relative to it.
Scope: the browser half (root `*.ts`/`*.mjs`, `components/`, `pages/`, `strata/`). dev-api internals are cited only where the browser duplicates or bypasses them.

---

## 0. The seven transports the browser uses

| # | Transport | Entry point | Address | Auth / notes |
|---|-----------|-------------|---------|--------------|
| T1 | Same-origin fetch to Rancher (Steve `/v1`, `/k8s/clusters/<c>/v1`, Norman `/v3`, raw k8s `/k8s/clusters/<c>/api/v1`, `/apis/...`) | `devFetch` api.ts:434 | `clusterBase(c)` = `/k8s/clusters/<c>` api.ts:55; module-global `BASE` follows `setCluster()` api.ts:52-63 | Rancher session cookie; `X-Api-Csrf` on writes (api.ts:398). One retry after 300 ms on 502/503/504, reads to dev-api only (api.ts:418-500) |
| T2 | Same fetch, to dev-api through the apiserver service proxy | `devFetch` / `devApi` (reviews.ts:53-58) | `/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy` (base string copied 6 times: reviews.ts:47, events.ts:56, github-store.ts:22, conversations.ts:148, workspace-service.ts:21, ranchers.ts:536, plus inline at api.ts:1488 and `workspaceMediaBase` api.ts:3107-3121, which uses the current cluster's `BASE`, not `local`) | Same session |
| T3 | dev-api event hub (WebSocket `/events`, falling back to SSE `/events/stream?sub=…`) | `watch(path)` events.ts:470ff | same proxy base (events.ts:280-290) | Topic = a dev-api GET path; frame = that GET's body. While the socket is down, every topic polls its path on `every` ms (events.ts:118-137), and only while the tab is visible |
| T4 | Agent pod state service (`seed/agent/state-api.mjs`, port 8111) | `podStateText` pod-state.ts:257 | `/k8s/clusters/local/api/v1/namespaces/dev-agents/pods/http:<pod>:8111/proxy<path>` pod-state.ts:205 | Token minted by an exec of `/seed/state-api.sh start` pod-state.ts:217. Has its own push feed `/stream?watch=` (pod-state.ts:528-680) for `sessions`, `states[:p]`, `sessions:<p>`, `queued`, `report:<workdir>` (feedName pod-state.ts:493). Falls back to exec on `PodStateUnavailable` |
| T5 | `pods/exec` WebSocket | api.ts `podExecOnce`/`podExecDetail` (api.ts:3139-3296), pod.ts `podExecResult`/`podExecOnce` (pod.ts:99-233) | workspace pods (`dev-*`/`lte-*` ns), agent pod (`dev-agents`) | Two separate exec helpers with different argument orders (api.ts: `(ns,pod,container,cmd,base)`; pod.ts: `(pod,cmd,timeout,container,ns)`) |
| T6 | api.github.com directly from the browser | `graphql()` github.ts:935, `rest()` github.ts:1052 | `https://api.github.com/graphql`, `https://api.github.com/<path>` | Bearer token = `GH_TOKEN` from Secret `dev-system/dev-secrets-<owner>` (api.ts:2165 -> secretValue -> secretStore). **Only GETs**: a non-GET `rest()` is redirected to dev-api `/github/write` (github.ts:1054-1057) |
| T7 | Rancher's own Vuex store (Steve store with its own websocket) | `store.dispatch('management/findAll' / 'find' / 'create')` | Apps Plus `App`, `AppInstance`, `fleet.cattle.io.bundle`, `management.cattle.io.setting` | Used by apps.ts, ranchers.ts, previews.ts, rancher-master.ts, sockets.ts |
| T8 | Raw k8s list-then-watch stream | focus-cards.ts:278-391 | `/k8s/clusters/local/api/v1/namespaces/dev-system/configmaps?labelSelector=dev.rancher.io/kind=focus-card&watch=1` | The only direct k8s watch in the browser |

---

## 1. Reactive stores and module-level caches

### 1a. Reactive (Vue) stores that components render from

| Store | Defined | Holds | Written by | Read by | Freshness |
|---|---|---|---|---|---|
| `workspaceStatusStore.byName` | workspace-status.ts:334 | `WorkspaceStatus` per workspace (label, tone, title, links, kind, stage, stageLabel, reviewed, round, pr, bug, othersAt, spokeAt, readAt) | `takeServer` (dev-api `/workspaces/status` push) :555; `readStatusNow` :788; `readStale` :830 (only Jira-bug workspaces when dev-api derives); `workspaceStatuses` :874 | DevSidebar row `knownStatus` DevSidebar.vue:319; WorkspaceRail `status` WorkspaceRail.vue:422; MyWork/Focus through the return value of `workspaceStatuses()` | Push via T3 (dev-api pumps every 3 s; browser fallback 15 s). Hydrated from and persisted to **sessionStorage `dev-extension.workspace-status`** :324,340-356 |
| `workspaceStatusStore.agents` | workspace-status.ts:336 | busiest `AgentState` per workspace | `refreshAgents` :478 (gate `AGENTS_EVERY_MS` 15 s :323; `readStatusNow` resets the gate to 0 :789) | `knownStatus`, `agentOf`, `autoStopIdle` | Pulled. Source: `window.__agents.projectConversations()` -> agent.ts `sessionStates` -> T4 `/states` (+2 pod lists), fallback `conversationStates()` -> dev-api `/conversations` -> fallback exec script |
| `githubStore.items` | github-store.ts:71 | `GithubItem` per `repo#n` (rev, checkedAt, detail = dev-api's whole item) | `watchGithubItem` :117 | WorkspaceRail.vue:619 (PR body only) | Push via T3 `/github/items/<repo>/<n>` (dev-api pump 60 s; fallback 60 s) |
| `githubStore.lines` | github-store.ts:71 | list lines from `/github/items` | `watchGithubLines` :90 | nobody: **`watchGithubLines` has no caller** | n/a (dead) |
| `workspaceSetups.byName` | workspace-service.ts:100 | `WorkspaceSetup` (step, state, needs, conversations[], rev) | `requestWorkspace` :112; `watchSetup` :130; `watchSetups` :148 | WorkspaceRail.vue:3020 | Push `/workspaces/setup` (DevSidebar) and `/workspaces/<n>/setup` (rail), 15 s fallback |
| `loadedCards`, `cardsWatch`, `cardsSettled` | focus-cards.ts:89 | evaluated Focus card modules (bundled defaults overlaid by ConfigMaps `dev-card-*`) | `followCards` (T8) | Focus.vue:46 | k8s watch, reconnect backoff 1 s to 30 s |
| strata `useNotesStore`, `useLabelsStore`, `useLineLabelsStore` | strata/stores.ts:353,469,552 | notes, labels, line labels | strata/api.ts calls to dev-api `/strata/*` | Strata pages | Read on demand; writes serialized through a promise chain stores.ts:20-35 |
| per-instance `useConversation()` refs | chat-conversation.ts:495 | one chat's messages, offset, pending, dialog, model options | its own `poll()` | ChatPane.vue, FocusChatBar.vue, InlineChat | `setInterval(poll, 1500)` chat-conversation.ts:159,2322; skipped while `document.hidden` :1115 |

### 1b. Module-level caches (not reactive)

| Cache | Defined | Key -> value | TTL / rule | Notes |
|---|---|---|---|---|
| `source()` helper | source-cache.mjs:63 | promise per arg-key | `ttl` (default 30 s), failures dropped, `keep` filter, `.forget/.amend` | Used by only 3 readers: `prDetail` reviews.ts:114 (25 s, key `repo#num`), `secretStore` api.ts:2284 (30 s, kept only if non-empty), `nodeAddress` api.ts:1266 (Infinity) |
| `sharedRead()` helper | read-pacing.mjs:16 | promise per key | `freshMs` | A second copy of the same idea; used once: `readBranch` workspace-rail.ts:695 (10 s) |
| `secretOwner` | api.ts:2192 | owner slug from `/v3/users?me=true` | page lifetime | Names `dev-secrets-<owner>` and `dev-prefs-<owner>` |
| `workspacesByCluster` | api.ts:793 | cluster -> last live `DevWorkspace[]` | until next live list | Only used when the registrar ConfigMap is stale (>90 s) |
| `installFailures` | api.ts:1799 | install step -> reason | page | Settings shows it |
| `housekeepingAsked` + **sessionStorage `dev-housekeeping-asked`** | api.ts:1445-1481 | last browser housekeeping ask | `browserFallbackDue` (half hour) | |
| stages `cache` / `dirty` / `loadedAt` | stages.ts:63-200 | the whole `dev-workspace-stages` ConfigMap | reloaded after 60 s; writes go through a serialized read-merge-PUT | dev-api writes the same ConfigMap (server.mjs:11417-11435) |
| `seen`, `seenSince`, `roles`, `branches`, `coded`, `codedAt`, `server` | workspace-status.ts:153-156, 384-385, 701-709, 533 | per-workspace hints | `coded` 30 s gate | `seen` mirrors prefs `seen` (written 5 s after `markSeen`) |
| `idleSince` + **sessionStorage `dev-extension.idle-since`** | workspace-status.ts:946-964 | when each workspace went idle | auto-stop after 45 min | Every open tab runs its own idle stop |
| workspace-repos `repos`/`checked`/`absent` | workspace-repos.mjs | workspace -> repo | absent retried after 60 s | Lookup is `installationRepos()` = a full AppInstance list (api.ts:805-838) |
| `assetKinds` | reviews.ts:65 | GitHub asset URL -> MIME | forever | `/my-work/gh-asset?meta=1` |
| `collaboratorCache` | github.ts:1136 | repo collaborators | 10 min | `reviewerPool` github.ts:1117 reads the same URL uncached |
| `loginSoon` | github.ts:1292 | GitHub `/user` login | forever | dev-api also knows the viewer (`prDetail` returns `viewer`, server.mjs:5397) |
| `devServerAsked` | workspace-tools.ts:99 | workspace -> dev server state (exec) | 10 s | |
| `handedAt` | workspace-service.ts:197 | workspace -> last Rancher token hand-off | 5 min | |
| certs `done` | certs.ts:283 | clusters already given a cert controller | page | |
| pod-state `known` | pod-state.ts:165 | agent pod -> token, cooldown, missing routes, feed `pushed` Map | cooldown 60 s; answers older than 60 s refused | |
| events `watches` | events.ts:61 | path -> listeners, last value, fallback timer | | First subscriber's `every`/`read` win; later ones' options are ignored (events.ts:476-488) |
| focus-artifacts `seen` | focus-artifacts.ts:1462 | card key -> `CardArtifacts` | LRU of 12 | |
| DevSidebar `cache` + **localStorage `dev-extension.nav`** | DevSidebar.vue:116-153 | workspaces, clusters, apps, ranchers, defaultRancher, scroll | rewritten on every refresh | |
| MyWork `cache` | MyWork.vue:159 | work, apps, workspaces, alerts, botPrs, botReviews, queue, statuses, sections | module lifetime | |
| `skillsSeen`/`skillsAskedAt` | DevSidebar.vue:162-185 | seed version | 60 s gate | |
| agent-defs `TAB`, `lastTick` | agent-defs.ts:295-299 | random tab id for claiming automation runs | 20 s gate | |

### 1c. Browser storage keys

| Key | Storage | Owner file:line | Content |
|---|---|---|---|
| `dev-extension.workspace-status` | sessionStorage | workspace-status.ts:324 | entire `workspaceStatusStore.byName` |
| `dev-extension.idle-since` | sessionStorage | workspace-status.ts:946 | idle timestamps for auto-stop |
| `dev-housekeeping-asked` | sessionStorage | api.ts:1445 | last fallback housekeeping time |
| `dev-extension.dev-server-kept.<ws>` | sessionStorage | WorkspaceTools.vue:285, WorkspaceRail.vue:1361 | "person started the dev server, do not auto-stop" |
| `dev-extension.nav` | localStorage | DevSidebar.vue:116 | sidebar snapshot for a cold draw |
| `dev-extension.last-workspace` | localStorage | recent.ts:17 | last opened workspace |
| `dev-extension.open-discussions` | localStorage | recent.ts:33 | `pr:comment` -> conversation session |
| `dev-extension.pr-review.<n>` | localStorage | WorkspacePr.vue:1408 | PR tab UI state |
| `mc-chat.pending` | localStorage | chat-conversation.ts:226 | unsent/unconfirmed chat messages per pane |
| `mc-chat.look` | localStorage | look.ts:6 | chat appearance |
| `agents.view.<session>` | localStorage | PodTerminal.vue:31 | chat vs terminal view |
| `extension-studio.agent.drawer` | localStorage | drawer.ts:18 | drawer open/size |
| `apps-plus.builder` | localStorage | builder/state.ts:67 | builder selection |
| `strata.store` | localStorage | strata/api.ts:75 | `test` switches strata to the test store |

### 1d. Durable state the browser writes directly (bypassing dev-api)

| Object | Path | Browser writer | Also written/read by dev-api? |
|---|---|---|---|
| ConfigMap `dev-system/dev-workspace-stages` (`stages.json`) | Steve T1 | stages.ts:149-200 (read-merge-PUT) via `reconcileStage`, `setManualStage`, `clearManualStage` | **Yes, writes it too** (server.mjs:11417-11435); watches it for automation events (server.mjs:10798-10864) |
| ConfigMap `dev-system/dev-prefs-<owner>` (`prefs.json`: defaultRancher, trackedIssues, cli, focus{pinned,snoozed,done,awaiting}, seen, seenSince) | Steve T1 | prefs.ts:98-160. No cache: every `readPrefs` is a GET; every `savePrefs` is GET + `readPrefs` GET + PUT (prefs.ts:129-136) | Not read by dev-api for these fields (Focus *config* is the separate dev-api `/focus`) |
| Secret `dev-system/dev-secrets-<owner>` | Steve T1 | api.ts:2340 `saveSecrets`; read api.ts:2300 | dev-api reads the same Secret for its GitHub calls (server.mjs:451-484) |
| ConfigMaps `dev-system/dev-agent-<name>` (automation definitions) | Steve T1 | agent-defs.ts:211-258 | dev-api runs them (`/automations/*`) |
| ConfigMaps `dev-system/dev-card-<id>` (Focus cards) | T8 watch; dev-api has `/focus/cards` CRUD too (server.mjs:7581-7584) | focus-cards.ts | yes |
| ConfigMap `dev-system/dev-api` (`server.mjs`, seed, version) + Deployment, RBAC, `github-browser`, agent Deployment/ConfigMap | Steve T1 | `installDevResources` api.ts:1818 on every login (product.ts:61), `ensureAgent` (index.ts:46), `ensureWorkspaceApi` per downstream cluster on every sidebar refresh (api.ts:1903) | The browser deploys dev-api |
| ConfigMap `<ws-ns>/dev-terminal` + workspace RBAC | Steve T1 | `ensureWorkspaceScripts` api.ts:1058, from every sidebar refresh (api.ts:1876) | |
| `AppInstance`s (render, release, host) | T7 | `reconcileUnrendered` apps.ts:336, `releaseTerminating` apps.ts:501, `ensureRancherHosts` ranchers.ts:353, from every sidebar refresh | dev-api also finishes terminating instances (server.mjs ~9125-9140, "the only thing that finishes them now") |
| Jobs `batch.jobs` (share builds) | Steve T1 | workspace-tools.ts:338-360 | |
| `/v3/tokens` | Norman | workspace-service.ts:199-215 (`handRancherToken`), previews.ts:154, credential.ts:78-117 | handed to dev-api `/workspaces/<n>/rancher-token` |

---

## 2. Every fetch, grouped by target

### 2a. dev-api routes the browser calls (T2), and how

Pushed topics (T3) first. The dev-api pump interval is `WATCHABLE` (server.mjs:9466); the browser `every` is only the fallback poll.

| Topic (GET path) | Subscriber file:line | dev-api pump | Browser fallback | What the listener does with the value |
|---|---|---|---|---|
| `/registrar` | DevSidebar.vue:498; Workspaces.vue:110; WorkspaceDetail.vue:176 | 5 s | 5 s | **Ignores it** and calls its own `refresh()`, which re-reads the same ConfigMap through Steve (`registrarWorkspaces` api.ts:852). dev-api rewrites the doc's `at` every 15 s (server.mjs:9122, reconcile loop server.mjs:14338-14341) and `at` is not in `NOT_NEWS` (dev-api/news.mjs), so this fires roughly every 15 s even when nothing changed |
| `/system/stats` | DevSidebar.vue:502 | 10 s | 10 s | stored as `stats` |
| `/system/usage` | DevSidebar.vue:507 | 60 s | 60 s | stored as `usage` |
| `/workspaces/setup` | DevSidebar.vue:516 via workspace-service.ts:148 | 15 s | 15 s | `workspaceSetups`; for `needs=rancher-token` mints `/v3/tokens` and POSTs it |
| `/workspaces/<n>/setup` | WorkspaceRail.vue:1011 via workspace-service.ts:130 | 15 s | 15 s | `workspaceSetups`; reloads conversations when one starts |
| `/workspaces/status` | workspace-status.ts:573 (`takeServer`); WorkspaceRail.vue:1008 | 3 s | 15 s | store write; the rail additionally runs `refreshStatus(false)` -> agents re-read + conversations re-list |
| `/github/items/<repo>/<n>` | WorkspaceRail.vue:2870-2873 (PR and issue); WorkspacePr.vue:248 | 60 s (+ pushes on change) | 60 s | Stores the item, then **throws away `prDetail` and re-fetches `/my-work/pr/<n>`** (WorkspaceRail.vue:2856-2864 -> refreshEvidence; WorkspacePr.vue:248-252 -> load) |
| `/github/items` | github-store.ts:91 | 60 s | 60 s | no caller |
| `/my-work/pr/<n>/comments/revision` | WorkspaceRail.vue:2883 (every 2.5 s, read=`commentsRevision`); WorkspacePr.vue:202 (3 s / 20 s adaptive) | 2.5 s | first registrant's | Rail: `forgetPrDetail` + full `refreshEvidence`. PR tab: `listComments` (`/my-work/pr/<n>/comments`) |
| `/my-work/pr/<n>/review-run` | WorkspacePr.vue:244 | 5 s | 5 s | `showRun` |
| `/conversations` | Focus.vue:1064 | 5 s | 10 s | `agents.value = snapshotFromAnswer()` |
| `/tools/<ws>` | WorkspaceTools.vue:256 | 10 s | 20 s | tools; also triggers `readShares()` |
| `/vpn` | DevShell.vue:130; Tools.vue:175 | 5 s | 5 s | `vpn` |
| `/automations/events` | SourcesTab.vue:86; EventsTab.vue:135 | 3 s | 5 s | |
| `/automations/status` | AutomationsTab.vue:132 (+ a 15 s `setInterval` re-reading agent-def ConfigMaps, :131) | 3 s | 5 s | |
| `/automations/runs/<id>` | RunLog.vue:36 | 2 s | 2 s | |

Pulled dev-api routes (plain GET/POST), by caller:

| Route | Caller file:line | When |
|---|---|---|
| `GET /workspaces/status` | workspace-status.ts:568 | once per page (decides `server` true/false) |
| `POST /workspaces/<n>/status/refresh` | workspace-status.ts:583 (`serverRefresh`, from `readWork`) | `readStatusNow(github=true)`: rail load/actions, MyWork Priority for never-read statuses (MyWork.vue:585), Focus |
| `GET /workspaces/coded?names=` | workspace-status.ts:726 | from `workspaceStatuses`, gate 30 s (i.e. every sidebar refresh) |
| `GET /my-work/pr/<n>?repo=` (= github-store item + localComments + replyDrafts + run + viewer, server.mjs:5387-5398) | `prDetail` reviews.ts:114 (25 s TTL) from workspace-rail.ts:748, WorkspacePr.vue:121, focus-artifacts.ts:1531,1614, focus-review.ts:286, Focus.vue:1830,2129, workspace-status.ts:622,673 (fallback only) | on evidence reads, PR tab load, card build |
| `GET /my-work/pr/<n>/comments`, `POST/PUT/DELETE …/comments[/<id>]` | reviews.ts:160-266 | PR tab poll + edits |
| `GET /my-work/pr/<n>/review-run`, `POST` | reviews.ts:269-275 | |
| `GET /my-work/pr/<n>/file`, `/commits-diff`, `/ci`, `/ci/<id>`, `/ci/<id>/log`, `POST /upload`, `/reply-drafts/*` | reviews.ts:278-331, 553-557, 626, 1352 | on demand |
| `GET /my-work/gh-asset?meta=1&url=` | reviews.ts:72 | per attachment, cached forever |
| `GET /my-work/dependabot`, `/my-work/dependabot/reviews`, `PUT/DELETE …/reviews/<n>` | reviews.ts:1314-1339 | MyWork tabs, Focus load |
| `GET /github/items/<repo>/<n>` | `readGithubItem` github-store.ts:143 -> `issueBody` github.ts:1384 | workspace-rail.ts:752, IssueSheet.vue:38, focus-artifacts.ts:1825,1870, workspace-status.ts:683 (fallback) |
| `POST /github/write`, `POST /github/refresh` | github-store.ts:152-193 | every GitHub change (reviews, replies, merges, reviewers, re-runs, mark ready, PR body edits) |
| `GET /github/session` | reviews.ts:151 | |
| `GET /conversations`, `POST /conversations/refresh` | conversations.ts:269,364 | Focus load/hand-off; workspace-status fallback |
| `POST /workspaces` (`requestWorkspace`) | workspace-service.ts:110 from reviews.ts:820,847, stage-actions.ts:340, WorkspaceReview.vue:295,314, ChangeSet.vue:533,578, FocusCard.vue:867, api.ts:1040 (`createWorkspace`), WorkspaceRail.vue:3103; **also** tools.ts:249 (`createWorkspaceTool`, used by ioc.ts:55) | create/start/send a first message |
| `POST /workspaces/<n>/prepare`, `/running`, `PUT /role`, `DELETE /workspaces/<n>`, `POST /setup/retry`, `POST /rancher-token` | workspace-service.ts:179-224 | actions; `setWorkspaceRunning`/`deleteWorkspace`/`setWorkspaceRole` in api.ts:1118-1160,1503 forward here |
| `GET /tools`, `/tools/<ws>`, `POST/DELETE /tools/<ws>/<kind>[/renew]` | tools.ts:121-145 | Tools page, rail |
| `GET /focus`, `PUT /focus` | focus.ts:292,306 | Focus load / config edits |
| `GET /skills`, `/skills/<n>`, `PUT`, `POST /reset`, `GET /agent-seed/version`, `GET/PUT/DELETE /prompts[/<k>]` | skills.ts:35-102 | Skills page; `seedVersion` every sidebar refresh (60 s gate); rail `readPrompts` on mount |
| `GET /jira<rest-path>` (proxy), `/my-work/jira/<key>/detail|recommendation|options|run/<a>|apply|attach|changes` | jira.ts:112-438; reviews.ts:974 | MyWork Jira tab, rail evidence for bug workspaces, JiraTriage |
| `GET/POST /automations/*`, `/automations/claims`, `POST …/claim`, `…/report` | agent-defs.ts:259-319, automations.ts:88-119 | Automations pages; **every sidebar refresh (20 s gate) a tab tries to claim a queued review run and runs it itself** (agent-defs.ts:300-345) |
| `GET /housekeeping` | api.ts:1488 | at most every 30 min per tab |
| `GET /rancher/versions`, `/rancher/image` | ranchers.ts:551,564 | new-Rancher dialog |
| `GET/PUT/DELETE /rancher-master` | rancher-master.ts:74-132 | Tools |
| `POST /vpn/login|dismiss|logout` | vpn.ts:30-38 | |
| `/strata/*` | strata/api.ts:91-153 | Strata pages |
| `/workspace/<ws>/media[?groups=|?dir=]`, `/media/file?path=` | workspace-rail.ts:418,455; focus-artifacts.ts:742; JiraTriage.vue:472 | evidence, cards, triage |

### 2b. Rancher/k8s reads the browser makes itself (T1/T7)

| Read | Function file:line | Called from | Cadence |
|---|---|---|---|
| ConfigMap `dev-system/dev-workspaces` (registrar) | `registrarWorkspaces` api.ts:852 | `listAllWorkspaces` api.ts:881 <- DevSidebar.refresh, Workspaces.refresh, WorkspaceDetail.refresh (api.ts:369), MyWork (580,671,889), Focus (555,1156), reviews.ts:794, skills.ts:68, `workspaceFor` api.ts:1021 | on every `/registrar` frame (~15 s) and DevSidebar's 60 s sweep; MyWork every 30 s |
| Fallback when registrar is >90 s old: `/v3/clusters`, `/v1/<AppInstance>`, and per cluster `/v1/namespaces`, `/v1/apps.deployments`, `/v1/pods` (all filtered by workspace label) | `listAllWorkspacesLive` api.ts:891, `listWorkspaces` :737, `liveInstanceClusters` :805 | same | |
| One workspace: namespace, deployments, pods, AppInstance (4 reads) | `getWorkspace` api.ts:971 | WorkspaceDetail.refresh (WorkspaceDetail.vue:288) | every `/registrar` frame |
| Pods in a workspace namespace | `findPod`/`workspacePod` api.ts:1525-1547 (uncached) | before every workspace exec (`workspaceTarget` workspace-tools.ts:35), `conversationHandle`/`listConversations` conversations.ts:97-113, WorkspaceDetail.vue | per call |
| Pods in `dev-agents` | `agentPod` agent.ts:424 **and** `agentPodStartedAt` agent.ts:552 (identical GET, both uncached, run in parallel by `sessionStates`) | every agent-state read, every chat poll (`locatePod` chat-conversation.ts) | per call |
| `/v3/clusters` + per cluster `/v1/nodes`, `/v1/pods` (every pod in the cluster), `nodes/<n>/proxy/stats/summary` | `listClusters` api.ts:165 | DevSidebar.refresh | per refresh |
| AppInstances, `/v3/clusters`, fleet bundles, CAPI machines, and per ready Rancher cluster `/v1/nodes`, cattle-system deployments, globalrolebindings | `listRanchers` ranchers.ts:98-215 | DevSidebar.refresh, Focus load, Tools | per refresh |
| Apps Plus `App` + `AppInstance` (store) | `listApps` apps.ts:112 | DevSidebar, MyWork.refreshSection, `workspaceRepo` workspace-status.ts:416 | per refresh |
| `AppInstance` (force) + `App` + fleet bundles | `reconcileUnrendered` apps.ts:336; `releaseTerminating` apps.ts:501 | DevSidebar.refresh | per refresh |
| `<ws-ns>/dev-terminal` ConfigMap (and namespace) per workspace, plus `/v3/clusters` | `refreshWorkspaceScripts` api.ts:1876 -> `ensureWorkspaceScripts` :1058 | DevSidebar.refresh | per refresh, N reads |
| `/v3/clusters` + dev-api objects on each downstream cluster | `refreshWorkspaceApis` api.ts:1903 | DevSidebar.refresh | per refresh |
| `dev-workspace-stages` ConfigMap | stages.ts:76 | `reconcileStage` (fallback derivation, manual stage), `storedStages` (MyWork tracker) | 60 s cache |
| `dev-prefs-<owner>` ConfigMap | prefs.ts:98 | DevSidebar.refresh, Settings, MyWork tracker, Focus, rail mount, AgentPanel, GlobalConversations, PodTerminal, ranchers `defaultRancher` | uncached, per call |
| `dev-secrets-<owner>` Secret | api.ts:2300 | `githubToken()` before every direct GitHub call; Settings | 30 s |
| `/v3/users?me=true` | `currentOwner` api.ts:2249 | once | page |
| `dev-agent-*` ConfigMaps | agent-defs.ts:211 | AutomationsTab every 15 s | |
| AppInstance `preview-<ws>`/`storybook-<ws>` + pods + services + ACME config + cert Secret | `previewState` previews.ts:379 | WorkspacePreview every 8 s (setInterval, no visibility guard, WorkspacePreview.vue:31); WorkspaceShare every 8 s while shown, twice (per kind) plus `shareStatus` Jobs plus a branch exec (WorkspaceShare.vue:156-166) | |
| AppInstances by `share-of` label | focus-artifacts.ts:895 | per card | |

### 2c. Agent pod reads (T4, falling back to T5)

| Read | Function | Caller | Cadence |
|---|---|---|---|
| `/states` (all) | agent.ts `sessionStates('', strict)` via `projectConversations` :819 | `refreshAgents` (workspace-status.ts:478) | 15 s gate, but `readStatusNow` resets it |
| `/states?project=<ws>` + `/project-sessions?project=<ws>` | `workspaceAgentStates` conversations.ts:352 | `WorkspaceRail.refreshLive` | `setInterval` 15 s (WorkspaceRail.vue:1000) |
| `/project-sessions?project=<ws>` (+ workspace pod list) | `listConversations` conversations.ts:105 | `WorkspaceRail.loadConversations` after every `refreshStatus` (15 s interval + every `/workspaces/status` frame), `sayInWorkspace` stage-actions.ts:336, focus-artifacts.ts:1066, reviews.ts | |
| `/sessions` + `/states` | `agentSessions` agent.ts:749 | AgentPanel.vue:491, GlobalConversations.vue:91 | 12 s |
| `/report?workdir=` | `latestAgentReport` conversations.ts:454 | rail evidence | 60 s while shown + on pushes |
| `/chat?id=&off=&sub=&…` | `readChat` chat-conversation.ts:919 | each mounted conversation | 1.5 s |
| commands / options / thinking scripts | chat-conversation.ts `runRead` :955 | on conversation open | once |
| exec: send keys, queue prompt, fork, rename, end, start pane | conversations.ts:517-770, agent.ts:885-1257 | actions | |

### 2d. Workspace pod execs (T5) - all go through `workspacePod` (uncached pod list) first

| Exec | Function | Caller | Cadence |
|---|---|---|---|
| `git log/diff --shortstat/--name-only base..HEAD` | `readBranchNow` workspace-rail.ts:361 (10 s shared) | rail evidence | every 60 s while shown (WorkspaceRail.vue:1023) + every comments/github push |
| `git diff base [head]` + untracked files | `readChanges` WorkspaceReview.vue:82 | Review tab | every 15 s while shown (:387) |
| `git for-each-ref refs/heads` | `workspaceBranches` workspace-tools.ts:192 | Share tab | every 8 s while shown |
| `pgrep vue-cli-service`, `.dev-server.off` | `devServerState` workspace-tools.ts:109 (10 s) | rail, WorkspaceTools, WorkspaceDetail | |
| `tmux capture-pane` | `conversationPane` workspace-tools.ts:161 | focus-artifacts | per card |
| several git/file reads | focus-artifacts.ts:1148,1190 | per Focus card | |

### 2e. GitHub directly from the browser (T6)

| Call | Function | Caller | Cadence |
|---|---|---|---|
| GraphQL search: reviewing/reviewed, mine, issues (+ board status query), unassigned | `myWork` github.ts:755 | MyWork tab refresh (MyWork.vue:588,670) | **every 30 s** (`setInterval` MyWork.vue:244, no visibility guard), one section per tick |
| same, scoped by Focus config repos | `myWork(cfg.repos, cfg.without)` | Focus.vue:1187 | every `load()` (page open and after most actions) |
| GraphQL issue timeline -> linked PR by branch | `linkedPullRequest` github.ts:1027 | WorkspacePr.vue:82 (every PR tab mount), workspace-status.ts:672 (fallback) | |
| GraphQL branch -> PR | `branchPullRequest` github.ts:921 | workspace-status.ts:672 (fallback) | |
| GraphQL issues by number | `issuesByNumber` github.ts:1343 | MyWork tracker | per refresh |
| GraphQL project status read + mutation | `setIssueStatus` github.ts:699 | Focus.vue:1630, reviews.ts:930, WorkspaceRail.vue:3292 | on start-fix actions (**a write that does not go through `/github/write`**) |
| REST `/repos/<r>/collaborators` | `reviewerPool` github.ts:1117 (uncached), `collaboratorIdentities` :1142 (10 min) | components/pr/Reviewers.vue:247, GithubLoginInput.vue:75 | |
| REST `/search/users` | github.ts:1157 | GithubLoginInput | |
| REST `/repos/rancher/rancher/releases` | `rancherReleases` github.ts:1206 | `rancherVersions` <- ranchers.ts:549 (community registry; dev-api serves the same list at `/rancher/versions`, server.mjs:623) | |
| REST `/repos/<r>/pulls/<n>` `no-cache` | `prBodyNow` github.ts:1286 | PrSheet.vue:88, WorkspaceRail.vue:1214 (before toggling a task box) | |
| REST `/user` | `githubLogin` github.ts:1300 | IssueSheet.vue:34, PrSheet.vue:55 | once |
| `pullRequest()` GraphQL | github.ts:992 | **no caller** (dead) | |

---

## 3. Who reads what (component -> data)

| Component / page | Reads (store or call) | Timers / pushes |
|---|---|---|
| **DevSidebar.vue** (every dev page) | `listAllWorkspaces`, `listClusters`, `listApps`, `readPrefs`, `listRanchers`, `knownStatus` (workspaceStatusStore), `/system/stats`, `/system/usage`, `/workspaces/setup`; and from `refresh()` it also runs `workspaceStatuses`, `ensureCertControllers`, `ensureRancherHosts`, `reconcileUnrendered`, `releaseTerminating`, `runHousekeepingFallback`, `refreshWorkspaceScripts`, `refreshWorkspaceApis`, `tickAgents`, `autoStopIdle`, `watchSkills` (DevSidebar.vue:550-595) | `/registrar` push (~15 s) and a 60 s `setInterval` (:521) both call `refresh()` |
| **Workspaces.vue** | `listAllWorkspaces` | `/registrar` push |
| **WorkspaceDetail.vue** | `getWorkspace`, `workspaceInstance`, `listAllWorkspaces`, `workspacePod`, `devServerState`, `setViewing`, `noteRole` | `/registrar` push |
| **WorkspaceRail.vue** | `workspaceStatusStore` (via `knownStatus`), `readStatusNow`, `workspaceSetups`, `githubStore.items`, `listConversations`, `workspaceAgentStates`, `gatherEvidence` (report, branch exec, media, `prDetail`, `issueBody`, Jira detail+proposal, CI failures, asset kinds), `readPrefs`, `readPrompts`, `devServerState`, stages (manual) | `setInterval` 15 s x2 (:997,:1000); `/workspaces/status`; `/workspaces/<n>/setup`; `/github/items/<repo>/<pr|issue>`; `/my-work/pr/<n>/comments/revision`; evidence every 60 s while shown |
| **WorkspacePr.vue** | `workspaceRepo` (AppInstance/Apps), `linkedPullRequest` (GitHub direct), `prDetail`, `listComments`, `ciFailures`, review run | `/my-work/pr/<n>/review-run`, `/comments/revision`, `/github/items/<repo>/<n>` |
| **WorkspaceReview.vue** | git diff exec, `listConversations`, `requestWorkspace` | 15 s while shown |
| **WorkspaceShare.vue / WorkspacePreview.vue** | `previewState` (x2), `shareStatus`, `workspaceBranches` | 8 s while shown / 8 s always |
| **WorkspaceTools.vue** | `/tools/<ws>`, `devServerState`, shares | `/tools/<ws>` push |
| **MyWork.vue** | `myWork` (GitHub direct), `listAllWorkspaces`, `listApps`, `workspaceStatuses`, `readStatusNow`, `dependabotData`, `dependabotReviews`, `jiraQueue`, `storedStages`, `readPrefs`/`savePrefs` (tracked issues), `issuesByNumber`; computes `priorityQueue` (priority.ts:809) and `issueStage` (issue-stage.mjs) | 30 s `setInterval` |
| **Focus.vue** | `readFocusConfig` (/focus), `readFocusState` (prefs), `currentOwner`, `listAllWorkspaces`, `conversationSnapshot`, `listRanchers`, `myWork` (direct), `dependabotData`, `dependabotReviews`, `workspaceStatuses`, focus-artifacts (prDetail, issueBody, media, execs, conversations, shares), focus-review (prDetail); computes `priorityQueue` + `focusDeck` | `/conversations` push; card ConfigMap k8s watch |
| **DevShell.vue** | `/vpn`, sockets probe | `/vpn` push |
| **Settings.vue** | `setSecretKeys`, `readPrefs`, `listCloudCredentials`, `readTeam`, `migrateGithubToken`, `installProblems` | on mount |
| **Tools.vue** | `allTools` (via ioc), `readRancherMaster`, `listRanchers`, `/vpn` | `/vpn` push |
| **Automations (AutomationsTab/EventsTab/SourcesTab/RunLog)** | `listAgents` (ConfigMaps), `/automations/status`, `/automations/events`, `/automations/runs/<id>` | pushes + 15 s interval |
| **AgentPanel.vue / GlobalConversations.vue** | `agentSessions` (state-api `/sessions` + `/states`) | 12 s |
| **ChatPane.vue / FocusChatBar.vue** | `useConversation` | 1.5 s per conversation |

---

## 4. End-to-end flows (as they run today)

### F1. Workspace list
dev-api `reconcileWorkspaces` every 15 s (server.mjs:14338) lists Installations, namespaces, deployments, pods and the tree disk, writes ConfigMap `dev-workspaces/workspaces.json` with a fresh `at` (server.mjs:9122). The hub pumps `/registrar` every 5 s; because `at` changed, it pushes a frame. **DevSidebar, Workspaces and WorkspaceDetail each drop the frame and re-read the same ConfigMap through Steve** (`listAllWorkspaces` -> `registrarWorkspaces`), and if it is older than 90 s rebuild the list themselves from `/v3/clusters`, AppInstances and three label-filtered lists per cluster. DevSidebar then runs about a dozen reconcile/ensure jobs on that list (section 3). Net: every open tab pays a full sidebar sweep about every 15 s whether or not anything changed.

### F2. Workspace status / stage
dev-api derives review and fix stages (`stage-derive.mjs`, STATUS_TICK 15 s, GitHub re-link every 15 min) and serves `/workspaces/status` (pumped 3 s). The browser takes it into `workspaceStatusStore` (`takeServer`) and persists it to sessionStorage. Three browser-side derivations remain:
- **Jira bug workspaces** are derived only in the browser (`readStale` filters to bug names when `server` is true, workspace-status.ts:832-834; `readWork` :642-662 with `jiraStageOf`), per tab, every 5 min, and nothing persists them except this tab's sessionStorage.
- **Fallback for an old dev-api** (`server === false`): `readWork` re-implements the whole path in the browser: `prDetail`, `linkedPullRequest`/`branchPullRequest` (GitHub direct), `issueBody`, `reviewWork`/`fixWork`, then `reconcileStage` writes `dev-workspace-stages` from the browser.
- **Agent state** is never taken from dev-api's status: the browser re-reads it from the agent pod (`refreshAgents`) and overlays it (`knownStatus`).

The rail additionally calls `readStatusNow(name, false)` every 15 s and on every `/workspaces/status` frame, which resets the agents gate (`agentsAt = 0`) and so re-reads agent pod state (state-api `/states` + two `dev-agents` pod lists) and re-lists the workspace's conversations each time.

### F3. A pull request on screen
dev-api's GitHub store holds the item (feeds 60 s with ETag, clock 20 s, revalidate) and pushes `/github/items/<repo>/<n>` on change. The rail and PR tab subscribe, but on a push they `forgetPrDetail` and **re-fetch `/my-work/pr/<n>`**, which is the same store item plus `localComments`, `replyDrafts`, `run`, `viewer`. In parallel, `/my-work/pr/<n>/comments/revision` (2.5 s pump) triggers either a full rail evidence re-read (branch exec, agent report, media list, PR, issue, Jira) or `listComments`, even though `prDetail` already carries `localComments`. The PR tab finds its PR number with a direct GitHub GraphQL timeline query (`linkedPullRequest`) instead of the `pr` that `/workspaces/status` already carries for fix workspaces.

### F4. My Work / Focus queue
Both pages build the same queue in the browser: `myWork()` GraphQL straight to api.github.com with the person's token (MyWork every 30 s for the visible section; Focus on every `load()`), plus dependabot data and reviews from dev-api, plus `workspaceStatuses`, then `priorityQueue()` (priority.ts). dev-api meanwhile polls GitHub for the same person (automation events feed; github-store `watch` roles assigned/requested/reviewed/authored, github-store.ts:36-37) and never shares that with these pages. Focus card artifacts call `prDetail(subject.pr)` and `issueBody(DEFAULT_REPO, …)` without the card's repo (focus-artifacts.ts:1614,1825,1870; Focus.vue:2129), although the queue may be scoped to other repos.

### F5. Conversations and agent state
Agent activity reaches the browser four ways: (1) dev-api `/conversations` (dev-api's watcher writes ConfigMap `dev-conversations`, memo 2 s, pumped 5 s) - used by Focus; (2) agent-pod state-api over `pods/proxy` with its own push feed - used by the sidebar statuses, rail, AgentPanel, GlobalConversations, through `window.__agents` (public-api.ts:141 installs the extension's own agent.ts functions on `window` and conversations.ts reads them back); (3) exec of `/seed/sessions.sh` when (2) is unavailable; (4) conversations.ts's own exec script `conversationStatesByExec` (conversations.ts:367) when both dev-api and the window API fail. `activityState` (agent.ts:540) is the browser derivation; dev-api has a port of it (comment workspace-status.ts:452-463). Each open chat polls `/chat` every 1.5 s and does a `dev-agents` pod list before each poll.

### F6. Creating / starting / deleting a workspace
All lifecycle writes now go to dev-api (`requestWorkspace` -> `POST /workspaces`; `setWorkspaceRunning`/`deleteWorkspace`/`setWorkspaceRole` in api.ts are thin forwards to workspace-service.ts). Progress arrives by `/workspaces/<n>/setup` push. Two leftovers: `ioc.ts` creates through `tools.ts` `createWorkspaceTool` (a second client for `POST /workspaces`), and the browser still mints Rancher tokens for dev-api when a setup reports `needs: rancher-token` (DevSidebar.vue:516-520). Rendering an Installation whose Bundle is missing is browser-only work (`reconcileUnrendered`, apps.ts:328-335 says dev-api cannot run the model).

### F7. Preferences and per-person state
`dev-prefs-<owner>` ConfigMap through Steve, uncached; a save is two GETs and a PUT with no resourceVersion conflict handling beyond what the PUT body carries. Writers: workspace-status `markSeen` (batched 5 s), Focus (pins, snoozes, done, awaiting), MyWork (tracked issues), Settings (cli), ranchers (default Rancher). Several tabs writing different fields race on the same document.

---

## 5. Duplications and oddities noticed

1. **`/registrar` push carries the list and is thrown away**; every listener re-reads the same ConfigMap through Steve (DevSidebar.vue:498, Workspaces.vue:110, WorkspaceDetail.vue:176 -> api.ts:852). Because `at` changes every 15 s and is not in `NOT_NEWS`, the push fires every 15 s, so each tab runs the full sidebar sweep (about 15-25 requests plus one ConfigMap GET per workspace) every 15 s.
2. **The sidebar is a reconciler.** Every refresh: `reconcileUnrendered`, `releaseTerminating` (dev-api also releases terminating Installations), `ensureRancherHosts`, `refreshWorkspaceScripts` (N ConfigMap GETs), `refreshWorkspaceApis`, `tickAgents` (claims and runs automation reviews from a browser tab), `autoStopIdle` (each tab keeps its own idle clock in sessionStorage), `runHousekeepingFallback`. With several tabs open these run in parallel.
3. **The same PR arrives on two paths**: the `/github/items/<repo>/<n>` push (whole item) and `/my-work/pr/<n>` (same item plus local extras, 25 s browser TTL). Each push triggers a re-fetch of the other; the comments-revision push triggers a third.
4. **Two stage authorities for one ConfigMap**: dev-api and the browser (stages.ts:149-200) both read-merge-write `dev-workspace-stages`. Jira bug-workspace stages are derived only in the browser, per tab.
5. **Agent state read four ways** (dev-api `/conversations`, state-api over pods/proxy with its own SSE feed, sessions.sh exec, conversations.ts's own exec script) with two derivations (`activityState` in agent.ts and dev-api's port). Sidebar/rail read path 2, Focus reads path 1, so they can disagree.
6. **`dev-agents` pod list is fetched twice per state read** (`agentPod` agent.ts:424 and `agentPodStartedAt` :552, both uncached and in parallel) and once per chat poll (1.5 s). `workspacePod` (api.ts:1545) is likewise uncached and precedes every workspace exec.
7. **Browser talks to GitHub directly** for My Work, Focus, the tracker, linked-PR resolution, board status (including a GraphQL *mutation*, `setIssueStatus`, outside `/github/write`), collaborators, releases, `/user`, PR body. dev-api already polls GitHub for the same person and repos. The token is read out of a Secret into the page for this.
8. **Three separate git reads of one checkout** on one workspace page (rail branch 60 s, Review diff 15 s, Share branches 8 s), each preceded by a pod list, while dev-api already reads branch state from disk without exec (`/workspaces/coded`, dev-api/branch-state.mjs).
9. **Two cache helpers** with the same rules: `source()` (source-cache.mjs) and `sharedRead()` (read-pacing.mjs); plus ad-hoc caches (`devServerAsked`, `collaboratorCache`, `assetKinds`, `loginSoon`, stages, workspace-repos). Several hot reads have none (`readPrefs`, `agentPod`, `workspacePod`, `listRanchers`, `listClusters`).
10. **Two exec helpers** (api.ts vs pod.ts) with different argument orders, and **the dev-api base URL string is defined 6+ times**.
11. **Focus cards have two read paths**: the browser watches the ConfigMaps directly (focus-cards.ts:316) while dev-api serves `/focus/cards` CRUD.
12. **Automation definitions** are read and written by the browser directly as ConfigMaps (agent-defs.ts:211-258) while runs, events and status go through dev-api.
13. `events.watch()` keeps the first subscriber's `every`/`read`; the PR tab's adaptive 3 s/20 s comment cadence is ignored when the rail subscribed first (both are mounted, since opened tabs stay mounted).
14. Dead code: `watchGithubLines`/`githubStore.lines` (github-store.ts:90-110), `pullRequest()` (github.ts:992).
15. `workspaceMediaBase` (api.ts:3107-3121) uses the current cluster's `BASE` for dev-api, while every other dev-api call pins `local`.
16. Focus cards read PRs and issues with `DEFAULT_REPO` (focus-artifacts.ts:1614,1825,1870; Focus.vue:2129) although the queue can span other repos.
17. Unguarded timers: MyWork 30 s and WorkspacePreview 8 s `setInterval`s do not check visibility (MyWork.vue:244, WorkspacePreview.vue:31). Most other loops do.
18. Prefs writes (`savePrefs`) are GET + GET + PUT of the whole document from several modules, with no per-field merge, so concurrent tabs can drop each other's `seen`, `focus` or `trackedIssues` changes.
