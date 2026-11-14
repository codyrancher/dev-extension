# Feature pages and their data — extraction (slice: pages + external services)

Source snapshot: `/tmp/claude-1000/dx-model/pkg/dev-extension` (read-only). All paths below are relative to it.
`server.mjs` means `dev-api/server.mjs`.

Scope: `pages/MyWork.vue`, `pages/Focus.vue` (+ `components/focus/*`, `focus*.ts`, `cards.generated.ts`),
`pages/Strata*.vue` (+ `strata/*`, `dev-api/strata-*.mjs`), `pages/Tools.vue`, `pages/Settings.vue`,
`pages/Skills.vue`, `pages/Agents.vue` / `pages/AgentEdit.vue` / `components/automations/*`,
`components/JiraTriage.vue`, `components/WorkspacePr.vue` + `components/pr/*`,
`components/WorkspaceShare.vue` + `previews.ts`, and the sidebar's Ranchers (`ranchers.ts`, `rancher-master.ts`).

---

## 0. Plumbing every page shares

### 0.1 How the browser reaches things

| Path | What | Cite |
|---|---|---|
| `devFetch(url)` | Every browser HTTP call (Rancher Steve `/v1`, Norman `/v3`, k8s proxy, dev-api) goes through it; retries 502/503/504 once after 300ms | `api.ts:418-434` |
| dev-api base | `/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy` — apiserver service proxy, on the dashboard's session | `api.ts:432`, `events.ts:56` |
| Same base re-declared | 7 more copies of that string | `conversations.ts:148`, `github-store.ts:22`, `previews.ts:179`, `reviews.ts:47`, `workspace-service.ts:21`, `ranchers.ts:536`, `api.ts:1484`, `api.ts:3120` |
| `devApi(path)` (`reviews.ts:53-58`) | thin wrapper used by `focus.ts`, `tools.ts`, `skills.ts`, `jira.ts`, `automations.ts`, `agent-defs.ts`, `vpn.ts`, `rancher-master.ts` | |
| Rancher store | `store.dispatch('management/findAll' / 'find' / 'create' / 'request')` for Apps Plus models, Fleet bundles, settings | `ranchers.ts:103,112,748`, `Focus.vue:1415` |
| api.github.com directly | From the browser with the person's PAT (CORS allowed) — GraphQL + REST GETs | `github.ts:4-13,64,935-983,1052-1086` |

### 0.2 The hub (one socket per page)

* Browser: `watch(path, onValue, {every, read})` / `nudge(path, {force})` — `events.ts:461,514`. Transport: WebSocket `${DEV_API}/events`, falling back to SSE `${DEV_API}/events/stream?…` (`events.ts:280-289,340,386`). When the socket is down each watch polls `readPath(path)` at `every` (`events.ts:65,128,139`). Hidden tabs poll nothing (`events.ts:82`). Watchdog: 70s silence = dead (`events.ts:59-60,300-312`).
* dev-api: a topic *is* a GET path; read once per process regardless of subscriber count, pushed only when the serialized answer changes (`server.mjs:9439-9465`). Allowlist + floor cadence `WATCHABLE` (`server.mjs:9466-9499`); `WATCH_FLOOR_MS=2s`, `PING_MS=25s` (`server.mjs:9502,9505`). Explicit pushes via `hubPublish(pred)` (e.g. `server.mjs:12109,13297`).
* Watchable topics and floors (`server.mjs:9466-9499`): `/registrar` 5s, `/system/stats` 10s, `/system/usage` 60s, `/workspaces` 5s, `/conversations` 5s, `/tools/<ws>` 10s, `/focus` 10s, `/my-work/pr/N` 30s, `/my-work/pr/N/comments` 2.5s, `/my-work/pr/N/comments/revision` 2.5s, `/my-work/pr/N/review-run` 5s, `/my-work/jira/changes` 30s, `/automations/events` 3s, `/automations/status` 3s, `/vpn` 5s, `/workspaces/status` 3s, `/automations/runs/<id>` 2s, `/github/items` 60s, `/github/items/o/r/N` 60s, `/github/status` 10s, `/workspaces/setup` 15s, `/workspaces/<ws>/setup` 15s.
* **Actually subscribed by the browser** (grep of every `watch(` in files importing `events.ts`): `/registrar` (DevSidebar:498, Workspaces:110, WorkspaceDetail:176), `/system/stats` (DevSidebar:502), `/system/usage` (DevSidebar:507), `/workspaces/setup` + `/workspaces/<ws>/setup` (workspace-service.ts:130,148), `/conversations` (Focus.vue:1064), `/workspaces/status` (workspace-status.ts:573, WorkspaceRail.vue:1008), `/tools/<ws>` (WorkspaceTools.vue:256), `/vpn` (DevShell.vue:130, Tools.vue:175), `/my-work/pr/N/comments/revision` (WorkspacePr.vue:202, WorkspaceRail.vue:2883), `/my-work/pr/N/review-run` (WorkspacePr.vue:244), `/github/items/o/r/N` (via `watchGithubItem`: WorkspacePr.vue:248, WorkspaceRail.vue:2870,2873), `/automations/events` (EventsTab.vue:135, SourcesTab.vue:86), `/automations/status` (AutomationsTab.vue:132), `/automations/runs/<id>` (RunLog.vue:36).
* **Allowlisted but never watched by any page**: `/focus`, `/workspaces`, `/my-work/pr/N`, `/my-work/pr/N/comments`, `/my-work/jira/changes`, `/github/items` (`watchGithubLines` is defined at `github-store.ts:90` and has no caller), `/github/status`.

### 0.3 Small browser caches (`source()` from `source-cache.mjs`)

| Cache | Key | TTL | Cite |
|---|---|---|---|
| per-user secret store (whole Secret) | — | 30s, never caches `{}` | `api.ts:2284-2290` |
| `prDetail` (`GET /my-work/pr/N?repo=`) | `repo#num` | 25s, `forget`/`amend` | `reviews.ts:114-120` |
| `currentOwner()` (`/v3/users?me=true`) | — | page lifetime | `api.ts:2249-2260` |
| `nodeAddress` | — | source | `api.ts:1266` |
| stage store copy (`dev-workspace-stages` ConfigMap) | — | 60s | `stages.ts:68-70,113-135` |
| My Work module cache (work, apps, workspaces, alerts, botPrs, botReviews, queue, statuses, sections) | — | page/session (module-level) | `pages/MyWork.vue:159-163` |
| workspace statuses | — | `sessionStorage['dev-extension.workspace-status']` | `workspace-status.ts:324,342,352-354` |

### 0.4 Per-person records (Rancher user = `currentOwner()` principal, sanitised)

| Record | Store | Fields | Writer | Readers | Cite |
|---|---|---|---|---|---|
| Secret store | Secret `dev-system/dev-secrets-<owner>` (labels `dev.rancher.io/kind=secrets`, `owner`) | flat keys: `GH_TOKEN`, `JIRA_TOKEN`, `CONFLUENCE_TOKEN`, `RANCHER_PASSWORD`, `FIGMA_API_KEY`, `VPN_USERNAME/PASSWORD/CA/TLS_AUTH`, `PRIME_REGISTRY_USER/PASSWORD`, `LETSENCRYPT_EMAIL`, plus template-scoped `rancher.X` | Settings (`saveSecrets`, GET+PUT/POST via Steve) | browser (`secretValue` → GitHub token, ACME email), dev-api (`secretFromStores`) | `secrets.ts:55-125`, `api.ts:2189-2391`, `server.mjs:436-475` |
| Prefs | ConfigMap `dev-system/dev-prefs-<owner>` key `prefs.json` (label `kind=prefs`) | `defaultRancher`, `trackedIssues[]`, `cli`, `focus{pinned[],snoozed{},done{},awaiting{}}`, `seen{}`, `seenSince` | `savePrefs` (GET existing + `readPrefs` GET + PUT, no 409 retry) from Settings (cli), My Work tracker, Focus (pins/snoozes/done/awaiting), Ranchers (default), sidebar (seen) | same pages | `prefs.ts:12-156` |

---

## 1. Entity catalogue (what this slice shows/writes)

| Entity | Key fields | Authoritative store | Writer(s) | Reader(s) | Freshness | Cite |
|---|---|---|---|---|---|---|
| **My Work "work"** (PRs I review / mine / issues assigned / unassigned pool) | per PR: repo, number, title, author, draft, approved, reviewRequested, reviewedAt, pushedAt, checks{state,failing}, issue, runs; per issue: board status | **None server-side** — browser GraphQL to api.github.com, kept in My Work module cache | GitHub | My Work tabs, Priority tab, Focus deck | My Work: every 30s per open tab, current tab's section only; Focus: once per `load()` | `github.ts:755-840`, `MyWork.vue:109,185,484-506,664-700`, `Focus.vue:1187` |
| **GitHub store item** (issue/PR held by dev-api) | key `repo#n`, kind, rev, checkedAt, changedAt, workspaces[], watch{assigned,requested,reviewed,authored}, title, state, draft, approved, approvedBy, reviewers, labels, assignees, ci{pending,failing,total}, headSha, headRef, comments, lastCommitAt…; detail = 8 REST parts with ETags | dev-api memory `ghStore.items` + files `/dev-workspaces/.github-store/items/<key>.json` | dev-api loops (feed 60s w/ ETag, clock GraphQL 20s, revalidate 10min), `POST /github/write`, `POST /github/refresh` | `GET /github/items[/o/r/N]`, `/my-work/pr/N` (prDetail), `issueBody()`, WorkspacePr/WorkspaceRail watches | push on change; hub floor 60s | `dev-api/github-store.mjs:1-53`, `server.mjs:4630-4702,5106,5140,5262-5330,5387-5401`, `github-store.ts:1-194` |
| **PR detail** (`/my-work/pr/N`) | store item detail + `localComments` + `replyDrafts` + `run` + `viewer` | composed per request | — | WorkspacePr, Focus artifacts, focus-review, workspace-status | browser TTL 25s; reloaded on store push | `server.mjs:5387-5401`, `reviews.ts:114` |
| **Local review comments** (agent's findings) | id, body, status, path, line, startLine, side, attachments[], created_at, updated_at, submitted_at | file `/dev-workspaces/.artifacts/pr-N/review/comments.json`, symlinked into `<ws>/artifacts/review/` | agents (via API), WorkspacePr (add/update/delete), Focus (update/delete/submit) | WorkspacePr, Focus, focus-review | revision `stat` watched 2.5s floor; panel picks 3s active / 20s idle | `server.mjs:1633,1656-1730,7921-8016`, `WorkspacePr.vue:145-221` |
| **Reply drafts**, **review run** | run{state ∈ starting…cancelled, conversation, note} | `.artifacts/pr-N/review/{reply-drafts,run}.json` | dev-api review start, agents | WorkspacePr (`/review-run` watched 5s) | push | `server.mjs:5398,5403,8017-8075,8547-8600`, `WorkspacePr.vue:244` |
| **CI failures** | checks[], per-check annotations, log | **not stored** — dev-api reads GitHub REST every call | — | WorkspacePr (on load if red), Focus artifacts (every red card), reviews.ts CI triage, workspace-rail | per call | `server.mjs:1500-1545,8600-8602`, `focus-artifacts.ts:578,613` |
| **Dependabot data** | groups{slug,severity,packages,alerts,patchedVersion…}, prs[] | **not stored** — dev-api reads GitHub REST (alerts + PR search) every call | — | My Work dependabot/priority tabs, Focus | My Work 30s while tab open; Focus per load | `server.mjs:5442-5540,8603`, `reviews.ts:1338` |
| **Dependabot reviews** | per PR: workspace, conversation, state, verdict, reason | file `.artifacts/.dependabot/reviews.json` | My Work (PUT after reading the pane via exec) | My Work, Focus | on refresh | `server.mjs:1650,8605-8622`, `reviews.ts:1313-1335`, `MyWork.vue:1306-1310` |
| **Focus config** | `weights{rule:n}`, `tasks[]` (manual), `repos[]`, `without[]` (`cards.json` legacy, unused) | ConfigMap `dev-system/dev-focus` (label `kind=focus`) — **global, not per person** | Focus weights panel / task editor / repo scope (`PUT /focus`) | Focus (once per load), agents | per load (topic `/focus` exists, unwatched) | `focus.ts:240-311`, `server.mjs:2220-2320,7520-7521`, `Focus.vue:729,2399,2410,2443,2459` |
| **Focus state** (pins, snoozes, done, awaiting-agent) | see prefs | prefs ConfigMap (per person) | Focus `remember()` → `savePrefs` | Focus | per load / on write | `focus.ts:314-352`, `Focus.vue:1481` |
| **Focus card modules** | id, chip, label, kind, lede, rules[], summary, wants[], actions[], template/setup | bundled: `cards.generated.ts` (20 cards); overrides: ConfigMap per card `dev-system/dev-card-<id>` key `card.js` label `kind=focus-card` | dev-api `PUT/DELETE /focus/cards/:id` (agents), kubectl | Focus via raw k8s **list+watch stream** | live (k8s watch) | `focus-cards.ts:1-70,268-330`, `server.mjs:3805-3830,7581-7584`, `cards.generated.ts:7` |
| **Prompt templates** (rail/card button prompts) | `prompt__<key>` → template | ConfigMap `dev-system/dev-skills` (same map as skill overrides) | Focus (`savePromptTemplate`), rail | Focus, rail | per read | `skills.ts:91-103`, `server.mjs:3926-3960,7492-7509` |
| **Workspace list** | name, cluster, state, port, scheme, role, repo, preview… | ConfigMap `dev-system/dev-workspaces` key `workspaces.json` `{at, workspaces}` written by dev-api `reconcileWorkspaces` every 15s | dev-api | browser `listAllWorkspaces()` reads the ConfigMap **directly via Steve**; if older than 90s it re-lists every cluster live | My Work each refresh (30s), Focus per load, sidebar on every `/registrar` push | `api.ts:841-905`, `server.mjs:9122,14338-14341,7739` |
| **Workspace status / stage** | stage, stageLabel, tone, pr, issue, bug, agent, reviewed, round, links | dev-api derives every 15s (`workspaceStatusTick`) → `/workspaces/status`; stored stage in ConfigMap `dev-system/dev-workspace-stages` (`stages.json`), **written by both dev-api and browser** | dev-api `server.mjs:11413-11444`; browser `stages.ts:175-195` | My Work priority/tracker, Focus deck, sidebar, rail | server push (3s floor); browser `readStatusNow` forces `POST /workspaces/:ws/status/refresh` | `workspace-status.ts:555-622,788-830,874`, `server.mjs:9941,11100-11115,11460` |
| **Conversation snapshot** | conversations{id: state, stops, asks, bornAt, workspace}, epoch | dev-api memory (listing exec every 30s, refresh 5s) | agent pod | Focus (watch `/conversations` 10s floor), awaiting-agent logic | push | `conversations.ts:214-270,363`, `Focus.vue:1054-1095`, `server.mjs:6305,14351-14353` |
| **Strata note / label / note_label / line_label / image** | notes(id,title,content,content_text,created_at,updated_at,deleted,sort_order,pinned,pin_order), labels(id,name,color,parent_id,pinned,pin_order), line_labels(id,note_id,line_key,label_id,line_text,line_number), images | SQLite `/dev-workspaces/.strata/strata.db` (`strata-test.db` for `?store=test`) | Strata pages (serialised write chain) | Strata pages | load once per visit; no push | `dev-api/strata-store.mjs:1-60`, `server.mjs:7124-7160,8624-8649`, `strata/api.ts:73-160`, `strata/stores.ts:1-60,555-563` |
| **Strata backup state** | repo, checkedAt, backedUpAt, commit, result, error, dueAt | file `.strata/backup.json` | dev-api `strataBackupTick` (15min check, daily commit) or `POST /strata/backup` | StrataBackup.vue | on open | `server.mjs:7202-7340,14378-14379` |
| **Tool lease** | kind, workspace, running, ready, expires, minutes, namespace, port, url, proxy, removing, shared, build/head/paused/pin | k8s namespaces labelled `dev.rancher.io/tool`/`tool-of` + rendered objects; limits `tool-limits.mjs` | dev-api `POST/DELETE /tools/:ws/:kind`, reaper every 60s | Tools page (`GET /tools`), WorkspaceTools (watch `/tools/<ws>`) | Tools: on mount + after actions only | `tools.ts:13-160`, `server.mjs:7846-7886,14346-14348`, `tool-limits.mjs` |
| **rancher-master location** | host, url, cluster, rancher, rancherUrl, since | ConfigMap `dev-system/dev-rancher-master` key `state` | browser (after installing the App on a downstream) `PUT /rancher-master` | Tools, agents (`tools url rancher-master`) | per read; status fetched live from `https://<host>/.rancher-master.json` | `rancher-master.ts:1-205`, `server.mjs:5755-5800,7864-7881` |
| **rancher-master control** | paused, pin | ConfigMap `control` in `dev-rancher-master` ns **on the downstream cluster** | browser only (dev-api can't reach downstream) | sync container (reads every 15s) | — | `rancher-master.ts:184-200`, `Tools.vue:300-312` |
| **Rancher target** (sidebar Ranchers) | id, name, url, kind host/instance, phase, step, detail, since, clusterId, nodeIp | **derived each call** from AppInstances (`rancher-ha`/`rancher-single`), `/v3/clusters`, Fleet bundles, CAPI machines, per-active-instance downstream nodes/deployments/globalrolebindings, + ConfigMap `dev-rancher-ec2` | Apps Plus create/delete from browser; EC2 records by `seed/agent/rancher-ec2.mjs` (kubectl) | sidebar (every refresh), Focus dock, Tools, WorkspaceShare, WorkspaceTools, RancherPicker, previews | no cache | `ranchers.ts:74-300`, `DevSidebar.vue:557` |
| **Automation definition** | name, enabled, triggers[{manual,cron,api,resource,event}], action (agent prompt / script / review), tz | ConfigMap per automation `dev-system/dev-agent-<name>` key `agent.json` label `kind=agent` | AgentEdit / AutomationsTab (`saveAgent` via Steve GET+PUT/POST) | dev-api (raw list, 10s memo), Automations tabs (Steve list every 15s) | 10-15s | `agent-defs.ts:1-260`, `server.mjs:10148-10165`, `AutomationsTab.vue:131,147` |
| **Automation event log** | id, source, name, workspace, repo, payload, per-automation outcomes | `/dev-workspaces/.automations/events.jsonl` (2000 kept) + memory | dev-api lease holder (GitHub poll every 3 min; stage watch; resource watch) | EventsTab, SourcesTab (watch 5s), AgentEdit (`?full=1&limit=300`) | push 3s floor | `server.mjs:9933-9990,10115-10145,10671-10760`, `dev-api/automation-events.mjs:24,84-117` |
| **Automation runs / state** | runs per name (100 kept), run record + output; state.json {github, mutes, team, cron, status}; lease.json; statuses.json; status-inputs.json; resource-watch.json | `/dev-workspaces/.automations/…` | dev-api; browser claims reviews (`/automations/claims`) every ≥20s from sidebar | AutomationsTab, RunLog (watch run 2s), Settings (team) | push | `server.mjs:9933-9990,7681-7721`, `agent-defs.ts:294-348` |
| **Skills** | name, files, overridden, version | GitHub repo `codyrancher/ai-skills-priv@main` (tarball, checked ≤1/min) → snapshot ConfigMap `dev-ai-skills`; overrides ConfigMap `dev-skills` (`skill__<n>`, `file__<n>__<path>`) | Skills page (`PUT /skills/:n`, optional commit via GitHub contents API), reset | Skills page, workspace seed | per read | `server.mjs:1840-2000,2084-2160,3986-4060,7491,7585-7587`, `skills.ts:35-60` |
| **Jira queue** | categories (6 saved filters) × bugs (key, summary, status, ageDays, overdue…) | **not stored** — browser asks dev-api's raw proxy `/jira/rest/...` | — | My Work Jira tab | every 30s while tab open | `jira.ts:184-230`, `server.mjs:13997-14014`, `MyWork.vue:859-870` |
| **Jira triage recommendation** | action, reason, comment, githubIssue{title,body,existing,labels,attachments}, dismissed | file `.artifacts/jira-<KEY>/recommendation.json`; change log `.artifacts/.jira/changes.json` | agents (`POST …/recommendation`), JiraTriage (PUT prose, dismiss, apply) | JiraTriage, workspace-status | on bug change | `server.mjs:776-778,8150-8545`, `JiraTriage.vue:508,609` |
| **Share / preview** | name, exists, state absent/building/serving/failed, url, direct, ref, host, cert{state,expires,host}, certRefusal | AppInstance (`dashboard-preview` / `rancher-share` App) on target cluster + pods/services/ingress/cert Secret; build status files in workspace (`share/<kind>`) | WorkspaceShare (`shareWorkspace`, `rebuildPreview`, `retargetPreview`, `removePreview`); agents' share skill | WorkspaceShare (8s while shown), Focus share verb | 8s | `previews.ts:1-474`, `WorkspaceShare.vue:21-175` |
| **ACME config / certs** | email (`LETSENCRYPT_EMAIL`); cert Secret per ingress | per-user Secret; `dev-certs` controller (acme.sh + control.mjs) per cluster | sidebar `ensureCertControllers` once per cluster per page load | previews (`certState`) | — | `acme.ts:1-110`, `certs.ts:1-220`, `DevSidebar.vue` refresh |
| **Cloud credential propagate flag** | annotation `dev.rancher.io/propagate-to-instances` on `cattle-global-data` secrets | Rancher cloud-credential Secrets | Settings | `createRancherInstance` | per read | `api.ts:3318-3400`, `Settings.vue:226-264` |
| **Automations team** | GitHub logins | `.automations/state.json` `team` | Settings (`PUT /automations/team`) | automation event filters | per read | `server.mjs:7681-7698`, `Settings.vue:202-235` |

---

## 2. Per page

### 2.1 My Work (`pages/MyWork.vue`)

Tabs: `reviewing, mine, issues, tracker, jira, dependabot, priority` (`MyWork.vue:126`), tab in the URL hash.

| Shows | Comes from | Cadence | Cite |
|---|---|---|---|
| reviewing / mine / issues / unassigned | `myWork(undefined, undefined, [section])` → GraphQL to api.github.com with `GH_TOKEN` from the per-user Secret | `fetch()` + `setInterval(refresh, 30s)`, only the visible tab's section | `MyWork.vue:109,177-190,484-506,664-700`; `github.ts:755-800,935` |
| workspaces column / "has workspace" | `listAllWorkspaces()` → registrar ConfigMap (Steve) | with every section refresh | `MyWork.vue:670-672`; `api.ts:852-890` |
| apps (for start actions) | `listApps(store)` → Apps Plus `appsplus.io.app` | with every section refresh | `MyWork.vue:671` |
| tracker | issues section + followed issues (`issuesByNumber` GraphQL) + `storedStages()` (ConfigMap `dev-workspace-stages`) + `readPrefs().trackedIssues`; stage via `issueStage.mjs` | 30s when tab visible | `MyWork.vue:758-848` |
| jira | `jiraQueue()` = `GET /jira/rest/api/2/myself` + 6× `search?jql=filter=N` through dev-api raw proxy | 30s when tab visible | `MyWork.vue:859-870`; `jira.ts:184-230` |
| dependabot | `GET /my-work/dependabot?repo=` (dev-api → GitHub REST alerts + PR search, uncached) + `GET /my-work/dependabot/reviews` (file) + per review `listConversations` + pane exec (`refreshDependabotReview`) | 30s when tab visible | `MyWork.vue:882-905,1306-1310`; `reviews.ts:1313-1340` |
| priority | all sections not yet read + dependabot + `workspaceStatuses()` + `readStatusNow()` for each unread workspace (→ `POST /workspaces/:ws/status/refresh` each) → `priorityQueue({work, statuses, workspaces, alerts, botPrs, botReviews})` — **no weights, no manual tasks, no repo scope** | 30s when tab visible | `MyWork.vue:575-660` |

Writes: `savePrefs({trackedIssues})` (`MyWork.vue:803,816`); start actions (`startPrReview`, `startIssueFix`, `startAlertFix`, `startDependabotReview`, `startCiTriage`, `startJiraTriage`) → `POST /workspaces` via `workspace-service.ts`; `mergePr`/`approveAndMerge`/`rerunFailedJobs` → `POST /github/write`; dependabot review `PUT/DELETE /my-work/dependabot/reviews/:n`.

Header comment still says the data "comes from one GraphQL request … rather than from a pod" (`MyWork.vue:3-9`) — true for reads, but writes go through dev-api.

### 2.2 Focus (`pages/Focus.vue`, `focus*.ts`, `components/focus/*`, `cards.generated.ts`)

Load (`Focus.vue:1141-1260`), all once per `load()` (also re-run after most actions: `Focus.vue:734,1669,1674,1696,1940,2192,2245,2411`):

1. In parallel: `readFocusConfig()` (`GET /focus` → `dev-focus` ConfigMap), `readFocusState()` (prefs ConfigMap), `currentOwner()`, `listAllWorkspaces()` (registrar ConfigMap), `conversationSnapshot()` (`GET /conversations`) — `Focus.vue:1152-1160`.
2. `listRanchers(store)` fire-and-forget — `Focus.vue:1174`.
3. `myWork(cfg.repos, cfg.without)` — all 4 sections, scoped by the **global** focus repos — `Focus.vue:1187`.
4. `dependabotData(DEFAULT_REPO)` + `dependabotReviews()` — `Focus.vue:1201-1202`.
5. `workspaceStatuses(workspaces)` then `readStatusNow` for the unread — `Focus.vue:1205`.
6. Rank with `priorityQueue({… weights: cfg.weights, extra: cfg.tasks.map(manualItem)})` then `focusDeck(items, config, state, agents)` — `Focus.vue:1211-1240`, `focus.ts:514`.

Live after load:
* `/conversations` hub watch, 10s floor; visibility → `nudge(force)` — `Focus.vue:1054-1095`.
* Card modules: list + k8s watch stream on `/k8s/clusters/local/api/v1/namespaces/dev-system/configmaps?labelSelector=dev.rancher.io/kind=focus-card&watch=1` — `focus-cards.ts:268-330`, started `Focus.vue:1415`.
* **No GitHub refresh** — the deck's GitHub content is as of `load()`.

Per current card only (`readArtifacts`, `focus-artifacts.ts:1559-1900`): `prDetail` (`/my-work/pr/N`), `ciFailures` + `ciFailureDetail` (dev-api → GitHub every time), `issueBody` (GitHub store via `/github/items/o/r/N`), workspace media listing (`/workspace/<ws>/media?groups=`), share AppInstances (`/v1/appsplus.io.appinstances?labelSelector=dev.rancher.io/share-of=<ws>`), `listConversations`, `latestAgentReport` (exec), `conversationPane`/`readInWorkspace` (exec), `previewState` (4 Steve calls). Review notes: `reviewNotes` reads `listComments` **and** `prDetail` (`focus-review.ts:198,286`). Kept in an in-memory per-key map (`keepArtifacts`, `focus-artifacts.ts:1466-1484`).

Writes: `saveFocusConfig({repos,without}|{weights}|{tasks})` (`PUT /focus`, `Focus.vue:729,2399,2410,2443,2459`); `saveFocusState` → prefs (`Focus.vue:1481-1490`); prompts (`savePromptTemplate`/`resetPromptTemplate`, `Focus.vue:143-148`); GitHub writes `assignToMe`, `requestReviewers`, `describePr`, `markReadyForReview`, `submitReview`, `mergePr` (via `POST /github/write`), **`setIssueStatus` (direct GraphQL mutation from the browser, `github.ts:699-735`, `Focus.vue:1630`)**; agent actions `startPrReview`/`startIssueFix`/`sendToPane`/`queueForLater` (`Focus.vue:1937,2011,2028`, `focus-agent.ts:55,91`); `deleteWorkspace` (`Focus.vue:1694`); dock rows start/stop dev server and delete Ranchers (`Focus.vue:546-584`).

### 2.3 Strata (`pages/Strata.vue`, `StrataNote.vue`, `StrataLabel.vue`, `strata/*`, `components/strata/*`)

* Reads: `loadStrata(true)` on mount → `GET /strata/notes` + `GET /strata/labels` (`Strata.vue:34-35`, `strata/stores.ts:555-563`); per note `GET /strata/notes/:id`, `/line-labels`; per label `/labels/:id/line-labels`; search `GET /strata/search?q=&labels=` (`strata/api.ts:125-160`). Reads retry 1/2/4/8/15s while dev-api rolls (`strata/api.ts:103-123`).
* Writes: optimistic in reactive stores, sent **in order** through one promise chain (`strata/stores.ts:20-34`); note body autosaves 800ms after typing (`components/strata/NoteView.vue:38,121`). Images `POST /strata/notes/:id/images` (base64 body); served `GET /strata/images/:id[/thumbnail]` (`server.mjs:~14026`).
* Store selection: `localStorage['strata.store']==='test'` → `?store=test` (`strata/api.ts:73-90`; `server.mjs:7133-7140`).
* Backing: `node:sqlite` DB `/dev-workspaces/.strata/strata.db`; no user column (`dev-api/strata-store.mjs:7-12`). Backup to GitHub repo `<token login>/strata` or `STRATA_BACKUP_REPO`, daily by the automations-lease holder, retry hourly on failure, using the dev-api's GitHub token (`server.mjs:7202-7340`). Page shows `GET /strata/backup` and can `POST` it (`components/strata/StrataBackup.vue:37,47`).
* No push / no polling: another tab's edit is invisible until reload.

### 2.4 Tools (`pages/Tools.vue`, `tools.ts`, `rancher-master.ts`)

* `GET /tools` (dev-api lists namespaces labelled `dev.rancher.io/tool`, `podTool` each) on mount and after renew/stop only — **no polling** (`Tools.vue:173-176,236-248`; `server.mjs:7846-7862`).
* Tool definitions from the bundle: `toolDefinitions()` reads `lteApps()` (`lte.ts:917-929`); limits `tool-limits.mjs` (`TOOL_LIMITS={'dev-server':3}`) shared with dev-api.
* VPN: `watch('/vpn', every 5s)` (`Tools.vue:175`), logout `POST /vpn/logout`.
* rancher-master: `GET /rancher-master` (dev-api reads ConfigMap `dev-rancher-master`, fetches `https://<host>/.rancher-master.json`, looks up commit messages via GitHub REST, memoised forever per sha) (`server.mjs:5760-5800`); install/move = Apps Plus AppInstance on a downstream + `PUT /rancher-master` (`rancher-master.ts:96-180`); pause/pin = write ConfigMap `control` on the downstream cluster (`rancher-master.ts:184-200`); re-read 17s after a control change (`Tools.vue:300-312`).
* Ranchers for "put it in front of": `listRanchers()` filtered to ready instances with public IP (`Tools.vue:271-276`).
* Shared browser link: `globalBrowserUrl()` = service proxy to `github-browser:3000` in dev-system (`api.ts:3097`).

### 2.5 Settings (`pages/Settings.vue`)

* Reads (one `Promise.all`, `Settings.vue:224-240`): `setSecretKeys()` (per-user Secret, keys only), `readPrefs()` (cli), `listCloudCredentials()` (`cattle-global-data` cloud-credential Secrets + propagate annotation), `readTeam()` (`GET /automations/team`). No polling.
* Field list generated from `GLOBAL_SECRETS`/`SECRET_GROUPS` (`secrets.ts:32-125`); value shown only on eye-press via `secretValue` (`Settings.vue` header 10-19).
* Writes: `saveSecrets(changed only)` (`Settings.vue:387`, `api.ts:2340-2391`), `savePrefs({cli})` (`Settings.vue:163`), `setCloudCredentialPropagate` (`Settings.vue:264`), `setTeam` (`Settings.vue:206`), `migrateGithubToken` (legacy `github-token` Secret folded into `GH_TOKEN`, `api.ts:2393-2420`).
* Header says "The claude login is on this page too" (`Settings.vue:21-22`) — nothing on the page reads it; `ClaudeIdentity` (`api.ts:2170`) has no users.

### 2.6 Skills (`pages/Skills.vue`, `skills.ts`)

* `GET /skills` → `{skills, version}`; dev-api merges GitHub repo files (`codyrancher/ai-skills-priv@main` under `rancher-dashboard/`, commit checked ≤1/min, tarball on change, last copy in ConfigMap `dev-ai-skills`) with overrides in ConfigMap `dev-skills` (`server.mjs:1840-1870,1927-2000,2084-2160`).
* `GET /skills/:name`, `PUT /skills/:name` (override; `commit:true` writes the repo via GitHub contents API, `server.mjs:3986-4060`), `POST /skills/:name/reset`.
* "Update everywhere": sequential `POST /workspaces/:ws/prepare` per running local workspace (`skills.ts:67-85`, `workspace-service.ts:178`).
* No polling.

### 2.7 Automations (`pages/Agents.vue`, `pages/AgentEdit.vue`, `components/automations/*`)

| Component | Reads | Cadence | Writes | Cite |
|---|---|---|---|---|
| AutomationsTab | `listAgents()` (Steve `/v1/configmaps/dev-system?labelSelector=…` then client-filter), `/automations/status` watch, `listRuns(name)` on open | list every 15s + status push (5s floor) | `saveAgent` (enable toggle), `runAutomation` (`POST /automations/:n/run`), `deleteAgent` (deletes `dev-agent-<n>`, legacy `dev-agent-runs-<n>`, `dev-agent-watch-<n>`, and `DELETE /automations/:n/runs`) | `AutomationsTab.vue:125-150,263,276`, `agent-defs.ts:211-260` |
| EventsTab | `/automations/events` watch; on open `GET /automations/events/:id`, `listAgents()` | push (5s) | `runAutomation(…eventId)`, mutes `PUT /automations/mutes`, `POST /automations/events/poll` | `EventsTab.vue:135-160`, `automations.ts:88-120` |
| SourcesTab | same `/automations/events` watch (source status block) | push + 15s clock | — | `SourcesTab.vue:86-95` |
| RunLog | `/automations/runs/:id` watch | push (2s floor) | `POST …/stop` | `RunLog.vue:36` |
| AgentEdit | `getAgent(name)`, `listSkills()`/`readSkill()`, `recentEvents(300)` (`?full=1&limit=300`), resource filter test = Steve `/v1/<type>[/<ns>]` | on open / on press | `saveAgent(draft)` (Steve GET + PUT/POST of `dev-agent-<name>`) | `AgentEdit.vue:306,409,478` |

Runner side (dev-api, lease holder only): defs memo 10s (`server.mjs:10148-10165`), tick 5s (`server.mjs:9939,14369`), GitHub poll every 3 min with 4 searches `assigned`/`requested`/`reviewed`/`authored` + node detail every 5th poll (`automation-events.mjs:24-30,84-117`; `server.mjs:10671-10760`), stage store k8s watch (`server.mjs:10812-10830`), resource triggers (`RESOURCE_BURST_MS`, `server.mjs:11586`). The browser still has one job: the sidebar's `tickAgents` (≥20s) claims reviews that need a Rancher token minted in a session (`agent-defs.ts:294-348`, `DevSidebar.vue:612`).

### 2.8 JiraTriage (`components/JiraTriage.vue`, in WorkspaceRail)

* On bug change: `jiraProposal(bug)` (`GET /my-work/jira/:key/recommendation` → file) + `jiraOptions(bug)` (dev-api → Jira transitions/fields) (`JiraTriage.vue:508`, `jira.ts:345-420`).
* Attachments: workspace media listing (`/workspace/<ws>/media`), `putArtifact` (exec into workspace) (`JiraTriage.vue:23-25`).
* Writes: `jiraApply` (`POST …/apply` → Jira transition/comment/field updates + GitHub issue create + change log), `amendJiraRecommendation` (PUT), `dismissJiraRecommendation`, `attachToJira` (`jira.ts:370-440`, `JiraTriage.vue:609`).
* Not polled ("rather than watched", `JiraTriage.vue:318`).

### 2.9 WorkspacePr + `components/pr/*`

* Resolve: `resolveRepo` + `props.pr || linkedPullRequest(repo, issue)` (direct GraphQL) (`WorkspacePr.vue:81-82`).
* `load()`: `prDetail(n, repo)` (`/my-work/pr/N`, 25s browser TTL) + `ciFailures` if red (`WorkspacePr.vue:114-131`).
* Watches: `/my-work/pr/N/comments/revision` (3s while run active, 20s idle) → on change `GET /my-work/pr/N/comments`; `/my-work/pr/N/review-run` (5s); `watchGithubItem(repo,n)` → on non-first push `forgetPrDetail` + full `load()` again (`WorkspacePr.vue:145-260`). Visibility → `nudge(force)` both.
* Per-PR UI state in `localStorage['dev-extension.pr-review.<n>']` (open discussions, discussion sessions, panels) (`WorkspacePr.vue:1408-1430`).
* Reads on demand: `prFile` (`/my-work/pr/N/file` → GitHub contents), `commitsDiff`, `ciFailureDetail`, `listConversations`.
* Writes: comments CRUD (`/my-work/pr/N/comments[/id]`), `approvePr`/`submitReview`/`mergePr`/`replyToComment` (`/github/write`), `startPrReview`/`startCiTriage`/`cancelReview`.
* `pr/Reviewers.vue`: `reviewerPool` (REST collaborators, direct), `requestReviewers`/`removeReviewers` (`/github/write`) (`Reviewers.vue:247,274-276`).
* `pr/CommentAttachments.vue`, `ArtifactThumb/Viewer`: files via `artifactUrl(pr, path)` (dev-api) and GitHub assets via `/my-work/gh-asset?url=` (dev-api adds token) (`reviews.ts:61-72,288`).

### 2.10 WorkspaceShare + `previews.ts`

* `resolve()` (fetch): `workspaceRepo`, `talksToDefault` (prefs), `listRanchers`, `defaultRancher` (prefs again), `workspaceBranches` (exec in workspace pod) (`WorkspaceShare.vue:79-100`).
* `refresh()` every **8s while shown** (`everyWhileShown`, `WorkspaceShare.vue:21,71`): for each of 2 kinds `previewState` = Steve pods + services in the target namespace + `nodeAddress` + `acmeConfig()` (secret store) + `certState` (cert Secret) (`previews.ts:379-415`), then `shareStatus` (exec) and `workspaceBranches` (exec) (`WorkspaceShare.vue:158-170`). ≈8 HTTP reads + 2 execs per 8s per open share tab.
* Writes: `shareWorkspace` → `buildShare` (exec in workspace) + AppInstance (`dashboard-preview`/`rancher-share`) via Apps Plus model; for a remote host it mints a 30-day Rancher token (`/v3/tokens`) so the remote pulls the tarball from `dev-api /share/<ws>/<kind>.tar.gz` (`previews.ts:150-280`, `server.mjs:13896`); `rebuildPreview` deletes pods; `retargetPreview`, `removePreview`.
* Public names: `<preview-name>.dev-extension.<ip>.sslip.io`; certificate by the `dev-certs` controller (acme.sh, HTTP-01, Let's Encrypt) (`previews.ts:113-121`, `certs.ts:1-90`).

### 2.11 Sidebar Ranchers (`ranchers.ts`, `rancher-master.ts`, RancherPicker)

* `listRanchers(store)` (`ranchers.ts:98-150`), uncached: `ownRancherUrl` (`management.cattle.io.setting server-url`), `management/findAll appsplus.io.appinstance`, then (if any) `/v3/clusters`, `management/findAll fleet.cattle.io.bundle`, `/v1/cluster.x-k8s.io.machines`, and **per active instance** 3 downstream reads (`/v1/nodes`, `/v1/apps.deployments/cattle-system`, `/v1/management.cattle.io.globalrolebindings`), plus ConfigMap `dev-rancher-ec2` (`ranchers.ts:74-96,199-201`).
* Callers: DevSidebar `refresh()` (`DevSidebar.vue:557`) — triggered every 60s **and on every `/registrar` push** (`DevSidebar.vue:498,521`), Focus (`Focus.vue:577,1174`), Tools (`Tools.vue:273`), WorkspaceShare (`:87`), WorkspaceTools (`:322`), RancherPicker (`:70`), `previews.preferredShareHost` (`previews.ts:90`), `talksToDefault` (`ranchers.ts:727`).
* After each sidebar refresh: `ensureCertControllers(readyClusterIds)` and `ensureRancherHosts(store, ranchers)` (`DevSidebar.vue` refresh body).
* Default Rancher: `prefs.defaultRancher` (`ranchers.ts:691-697`).
* Create: `createRancherInstance` → Apps Plus `rancher-single` AppInstance with cloud credentials manifest, admins ConfigMap `dev-instance-admins`, k3s default version `/v3/settings/k3s-default-version`, GitHub auth client secret `cattle-global-data/githubconfig-clientsecret`; version list/image check via `dev-api /rancher/versions` and `/rancher/image` (`ranchers.ts:487-680,547-570`).
* EC2 Ranchers: `seed/agent/rancher-ec2.mjs` (run by hand/agent in the agent pod) calls the EC2 Query API with SigV4 using `amazonec2credentialConfig-*` from a `cattle-global-data` Secret; records into ConfigMap `dev-system/dev-rancher-ec2` and Secret `dev-rancher-ec2-<name>` (`seed/agent/rancher-ec2.mjs:1-70,554,822`).

---

## 3. External services catalogue

| Service | Caller | What / endpoints | Cadence | Credential | Cached where | Cite |
|---|---|---|---|---|---|---|
| **GitHub GraphQL — personal searches** | **browser** | `myWork` 4 searches (`user-review-requested`, `reviewed-by`, `author`, `assignee`, + unassigned pool); `issuesByNumber`, `linkedPullRequest`, `branchPullRequest`, `pullRequest`, `setIssueStatus` (mutation), project status | My Work 30s/tab/visible tab; Focus per load | `GH_TOKEN` from `dev-secrets-<owner>` (30s browser TTL) | My Work module cache; nothing shared | `github.ts:64,755-1040,1343-1370` |
| GitHub REST GET (browser) | browser | collaborators, user search, `pulls/N` (`prBodyNow`, `no-cache`), rancher releases | on demand | same | none | `github.ts:1052-1300` |
| **GitHub — dev-api store** | dev-api (lease holder) | per repo `GET /repos/{r}/events` (ETag, ≥60s, honours X-Poll-Interval); clock GraphQL over all held items every 20s (2min when short of points); 8 REST parts per PR with ETags, revalidate 10min | continuous | `githubToken('')` → `DEV_SECRET_OWNER` store, or the only store holding `GH_TOKEN` (409 if ambiguous); per-caller cache 60s | memory + `/dev-workspaces/.github-store/items/*.json` | `dev-api/github-store.mjs:13-53`, `server.mjs:436-500,4630,5106` |
| GitHub — automations poll | dev-api (lease holder) | GraphQL 4 searches (`assigned`, `requested`, `reviewed`, `authored`, 100/page) + nodes detail | every 3 min | same token | `.automations/state.json` (`github.items`) | `automation-events.mjs:24,84-117`, `server.mjs:10671-10760` |
| GitHub — status tick | dev-api | linked/branch PR GraphQL, via store | 15s tick, ≤8 reads/tick, 15min re-read | same | `.automations/statuses.json`, `status-inputs.json`, stage ConfigMap | `server.mjs:11100-11130,11460` |
| GitHub REST — uncached dev-api routes | dev-api on page request | `/my-work/pr/N/ci*` (pulls + check-runs + status + annotations + job logs), `/my-work/dependabot` (alerts + bot PR search), `/my-work/pr/N/file` (contents), `masterCommit` (memo forever), `githubViewer` (10min) | per page call | same | none (except noted) | `server.mjs:1205-1245,1500-1545,5479-5540,5760-5775,8075-8096` |
| GitHub writes | dev-api | `POST /github/write` (allowlisted methods/paths, `writeAllowed`), `rerun-failed-jobs`, skill commits, Strata backup commits | on action / daily | same (**not** the clicking user's token) | store updated in place, held write ops 2min | `github-store.mjs:593-660`, `server.mjs:5185-5300,3986,7202-7340` |
| GitHub tarball (ai-skills) | dev-api | `repos/codyrancher/ai-skills-priv/commits/main` + tarball | ≤1/min | same | ConfigMap `dev-ai-skills` | `server.mjs:1840-2000` |
| GitHub user-attachments (browser flow) | dev-api via **shared Chromium CDP** | upload/download evidence; `GET /github/session` health | on action | the shared browser's github.com login (cookie) | `uploadCache` by file+size+mtime | `server.mjs:4169-4240,4409-4540,14076` |
| **Jira Server** (jira.suse.com) | dev-api (raw proxy `/jira/rest/*` for the browser; typed `/my-work/jira/*`) | myself, search per saved filter (6), issue detail, transitions/options, comments, attachments | My Work Jira tab 30s; triage on demand; status per workspace | `JIRA_TOKEN` via `secretFromStores` (no caller → owner/default); cache 60s | none for answers | `server.mjs:514-560,8150-8545,13997-14014`, `jira.ts:184-230` |
| **Confluence Server** (confluence.suse.com) | dev-api, for agents | `/confluence/search`, `/confluence/pages/:id`, raw `/confluence/rest/*` | on agent demand | `CONFLUENCE_TOKEN` | token 60s | `server.mjs:563-610,7891-7893,14015`, `dev-api/confluence.mjs` |
| **Rancher API (local)** | browser (session cookie) | Steve `/v1` (secrets, configmaps, pods, services, appinstances, CAPI machines), Norman `/v3` (users?me, clusters, tokens, settings), store `management/*` | per page as above | Rancher session | Rancher store; `currentOwner` | throughout |
| Rancher API (downstream via local proxy) | browser | `/k8s/clusters/<id>/v1/...` nodes, deployments, globalrolebindings; `control` ConfigMap; pods/services/secrets for shares | listRanchers per refresh; share 8s | session | none | `ranchers.ts:199-201`, `previews.ts:379-415`, `rancher-master.ts:184-200` |
| k8s API (in-cluster) | dev-api | raw `/api/v1` with its SA token: ConfigMaps (`dev-focus`, `dev-skills`, `dev-ai-skills`, `dev-workspaces`, `dev-workspace-stages`, `dev-rancher-master`, `dev-vpn-state`, `dev-agent-*`, `dev-card-*`), Secrets list, namespaces, pods exec | continuous | SA token | some memos | `server.mjs:301-332,436-475` |
| **Apps Plus CRDs** (`appsplus.io.app`, `appsplus.io.appinstance`) | browser (models render Fleet Bundles in-browser, no controller) | workspaces, shares, tools, Ranchers, rancher-master | create/delete; sidebar `reconcileUnrendered` each refresh | session | Rancher store | `apps.ts:1-40,112,180,336` |
| **Fleet** (`fleet.cattle.io.bundle`, BundleDeployments) | browser (list in `listRanchers`), dev-api (teardown reconciler) | bundle state for Rancher install progress; orphan cleanup | listRanchers; dev-api 15s delete tick | session / SA | — | `ranchers.ts:112`, `server.mjs:8652-8670,13250` |
| **AWS EC2** | agent pod script (`rancher-ec2.mjs`, by hand/agent); Rancher CAPI (for `rancher-single`) | EC2 Query API SigV4 | on demand | `amazonec2credentialConfig-*` in `cattle-global-data` | ConfigMap `dev-rancher-ec2` | `seed/agent/rancher-ec2.mjs:33-70,554` |
| **Shared browser / CDP** (`github-browser` in dev-system, linuxserver/chromium) | dev-api (uploads, `/github/session`), agents/tools ("browser" tool), people (proxy :3000) | CDP :9222 (`/json/version`, ws) | on demand | the browser profile's logins (hostPath `/var/lib/rancher/extension-studio/browser-config`) | — | `api.ts:1660-1700,2984,3097`, `server.mjs:4183-4260,12698` |
| **VPN** (OpenVPN, ECM lab) | dev-api controls; browser shows login (DevShell + Tools) | `/vpn`, `/vpn/login` (OTP), lab probe 10.115.252.105:443 | watch 5s | `VPN_USERNAME/PASSWORD/CA/TLS_AUTH` from secret store | ConfigMap `dev-vpn-state` | `vpn.ts`, `server.mjs:13625-13660` |
| **sslip.io** | DNS only (names embed the IP) | `<name>.dev-extension.<ip>.sslip.io` | — | none | — | `previews.ts:113-121,297-300` |
| **Let's Encrypt (ACME)** | `dev-certs` controller (acme.sh) per cluster — **not cert-manager** | HTTP-01 per public Ingress host | when an Ingress appears | `LETSENCRYPT_EMAIL` copied into a Secret beside the controller | cert Secret per ingress | `certs.ts:1-90`, `acme.ts:1-110` |
| **Anthropic / Claude auth** | agent pod (`claude` CLI; `claude-credentials.mjs` sync daemon per pod); dev-api execs `plan-usage.mjs` | `https://api.anthropic.com/api/oauth/usage`; OAuth refresh by the CLI | usage ≤ every 5 min; creds sync continuous | one shared login in Secret `dev-system/claude-credentials` (newest `expiresAt` wins) | dev-api `planUsage` memory | `seed/claude-credentials.mjs:1-25`, `seed/agent/plan-usage.mjs:23`, `server.mjs:14205-14235` |
| Container registries | dev-api | `/rancher/versions`, `/rancher/image` (community / prime) | on demand | `PRIME_REGISTRY_*` | `RANCHER_VERSIONS_TTL_MS` 10min | `server.mjs:610,7889-7890`, `dev-api/rancher-images.mjs` |

---

## 4. End-to-end flows

**F1. A PR waiting for my review reaches My Work and Focus.** Browser reads `GH_TOKEN` from `dev-system/dev-secrets-<owner>` (Steve, 30s TTL) → POST api.github.com/graphql (`myWork`) → My Work table (30s poll) / Focus deck (once). In parallel and independently, dev-api's automation poller runs the same personal searches every 3 min with the *owner/default* token and records `pr.review_requested` events; dev-api's GitHub store holds the same PR only if a workspace is about it or a page asked; its `/github/items` list is never watched by a page. Three copies, three cadences, two tokens.

**F2. Starting a review from a card.** Focus `startPrReview` → `POST /workspaces` (dev-api makes the AppInstance/workspace, prepares, sends the first message) → card is put aside with `awaiting{conversation,stops,asks,epoch,bornAt}` in the prefs ConfigMap → `/conversations` push (dev-api listing exec every 30s, refresh 5s) moves `stops/asks` → `awaitingAgent` releases the card → user reloads/acts → `load()` re-runs all reads.

**F3. Agent files a finding.** Agent writes via dev-api → `.artifacts/pr-N/review/comments.json` (atomic rename, symlinked into the workspace) → hub sees the `stat` move on `/comments/revision` (2.5s floor) → WorkspacePr (and WorkspaceRail) re-`GET /comments` → user edits/submits → `PUT /comments/:id`, `submitReview` → `POST /github/write` → dev-api writes GitHub and updates the store item → `watchGithubItem` push → WorkspacePr forgets `prDetail` and re-GETs `/my-work/pr/N` (the whole detail again).

**F4. Focus card modules.** Agent `PUT /focus/cards/:id` → ConfigMap `dev-card-<id>` → browser's raw k8s watch stream gets MODIFIED → `evalModule` re-evaluates the card; on failure keeps the last good module (`focus-cards.ts:59-70`).

**F5. Strata edit.** Keystroke → reactive store → 800ms debounce → serial chain `PUT /strata/notes/:id` → SQLite on `/dev-workspaces/.strata/strata.db` → daily (15-min check) the lease holder commits changed files to `<login>/strata` on GitHub.

**F6. Automation.** Definition saved by AgentEdit (Steve PUT `dev-agent-<n>`) → dev-api re-lists within 10s → event arrives (GitHub poll 3 min / stage watch / resource watch / cron / API) → appended to `events.jsonl` → matched → run started in agent pod (or, for a review that needs a Rancher token, queued for a browser to claim via sidebar `tickAgents` ≥20s) → run record + output under `.automations/runs/` → RunLog watch (2s).

**F7. Jira triage.** My Work Jira tab: browser → dev-api `/jira/rest/...` → jira.suse.com (6 filter searches + myself, every 30s). Workspace `jira-<KEY>`: agent writes `recommendation.json`; JiraTriage reads it + options; Apply → dev-api transitions Jira, comments, may create a GitHub issue, appends `.jira/changes.json`.

**F8. Share a build.** WorkspaceShare → exec `buildShare` in the workspace → AppInstance `dashboard-preview` targeting the chosen Rancher's cluster (Fleet delivers) → remote pod pulls `dev-api /share/<ws>/<kind>.tar.gz` with a minted 30-day Rancher token → Ingress on `*.sslip.io` → `dev-certs` controller gets a Let's Encrypt cert → WorkspaceShare's 8s poll shows serving + cert.

**F9. A new Rancher.** Sidebar create → `rancher-single` AppInstance (browser renders Bundle) → Fleet → CAPI provisions EC2 → Rancher chart → `listRanchers` (re-derived on every sidebar refresh) walks bundle → machine → cluster → downstream deployment/admins to compute `phase/step` → `ensureRancherHosts` writes the host back → `ensureCertControllers` installs `dev-certs` there.

**F10. Secrets.** Settings saves only changed keys into `dev-secrets-<owner>`; browser consumers (`githubToken`, `acmeConfig`) read it through the 30s source; dev-api lists *all* `kind=secrets` Secrets and picks: caller's (workspace pod IP → namespace → Installation owner label) → `DEV_SECRET_OWNER` → the only one; the browser is never a resolvable caller (requests arrive from the apiserver proxy).

---

## 5. Duplications and oddities noticed

1. **Three GitHub read paths for the same personal work.** Browser `myWork` GraphQL (30s/tab, per-user token) vs dev-api automations poll (same 4 searches, 3 min, owner token) vs dev-api GitHub store (feed/clock/ETag, push). `/github/items` + `watchGithubLines` exist precisely to replace page polling and have no subscriber (`github-store.ts:90`).
2. **Identity split on GitHub.** Reads use the viewing person's token in the browser; writes (`/github/write`) and every dev-api read use `DEV_SECRET_OWNER`/the single store, because the browser is never a resolvable caller (`server.mjs:393-400,484-500,7570-7574`). Jira/Confluence ignore callers entirely (`server.mjs:518-530,570-575`). `setIssueStatus` is a browser-direct GraphQL *mutation*, the one write not going through dev-api (`github.ts:723`).
3. **CI and Dependabot are re-fetched uncached** (`ciFailures` re-reads `pulls/N`, check-runs, status that the store already holds via `pullPaths/checkPaths`; `fetchDependabot` hits alerts + search every call) — Focus calls `ciFailures` per red card, My Work every 30s on the dependabot/priority tab.
4. **`/my-work/pr/N` composed then re-fetched.** A `watchGithubItem` push already carries the item; WorkspacePr discards it and re-GETs the whole detail (`WorkspacePr.vue:248-252`). Comments are fetched twice in shape: inside `prDetail.localComments` and via `/comments` (watched by revision); `reviewNotes` asks for both (`focus-review.ts:198,286`). Allowlisted `/my-work/pr/N/comments` is never watched; pages watch a `stat` revision then GET the list (two hops where one push would do).
5. **Workspace list read three ways.** dev-api writes `dev-workspaces` ConfigMap every 15s with a fresh `at` (`server.mjs:9122,14338-14341`); pages read the ConfigMap directly via Steve (`api.ts:852`), the sidebar watches `/registrar` (same doc via dev-api), and `/workspaces` (also watchable) is unused by pages. Because `at` changes every write, the `/registrar` topic changes every 15s, so the sidebar's full `refresh()` (incl. uncached `listRanchers` with per-instance downstream calls, `listApps`, `listClusters`, prefs, cert/host ensures, script refresh) runs roughly every 15s, not 60s (`DevSidebar.vue:498,521,547-615`).
6. **Workspace status derived twice.** dev-api derives every 15s and serves `/workspaces/status`; browser keeps its own derivation "for a dev-api from before that" plus `readStatusNow`, which My Work priority and Focus call for every unread workspace → a burst of `POST /workspaces/:ws/status/refresh` per page load (`workspace-status.ts:592-608`, `MyWork.vue:598-606`). Stage ConfigMap has two writers (browser `stages.ts:175-195`, dev-api `server.mjs:11413-11444`).
7. **My Work Priority ≠ Focus deck**, despite "the two views cannot disagree" (`focus.ts:3-6`): My Work omits weights, manual tasks and repo scope (`MyWork.vue:635-642` vs `Focus.vue:1211-1235`), and `priority.ts` keeps `weights` in a module-level `let` overwritten by each call (`priority.ts:243,823`).
8. **Focus config mixes global and personal.** `dev-focus` (weights, manual tasks, repo include/exclude) is one cluster-wide ConfigMap; pins/snoozes are per person in prefs. Strata DB is also one store for everyone ("no telling two people apart", `strata-store.mjs:8-10`), as is the automations `team`.
9. **Two access paths to card ConfigMaps**: browser raw k8s list+watch (`focus-cards.ts:268-330`) and dev-api `/focus/cards` (agents). `focus-cards.ts:23-26` notes Steve `/v1/configmaps?labelSelector` ignores the selector, yet `agent-defs.ts:212` uses exactly that (namespaced) and filters client-side.
10. **ConfigMap-as-document writes differ by side**: browser does GET + full PUT with `resourceVersion` and no retry (prefs, secrets, stages, agent defs: `prefs.ts:129-155`, `agent-defs.ts:227-253`); `savePrefs` reads the map twice (GET + `readPrefs`); dev-api uses merge PATCH (`writeDoc`, `server.mjs:314-332`) or `writeConfigValue`. Prompt templates share the `dev-skills` ConfigMap with skill overrides.
11. **Hard-coded dev-api proxy URL in 8 modules** (§0.1). **No push for**: Focus GitHub content, Tools list, Strata, Settings, Skills, Jira queue — each is either one-shot or a page timer.
12. **WorkspaceShare's 8s loop is heavy**: 2× `previewState` (4 reads each incl. secret store + cert Secret) + 2 execs every 8s (`WorkspaceShare.vue:21,155-170`); `listRanchers` and `defaultRancher` prefs read twice in `resolve()`.
13. **Stale/dead claims in comments**: Settings "claude login is on this page" with nothing reading it (`Settings.vue:21-22`, `ClaudeIdentity` unused `api.ts:2170`); several dev-api comments still say `/dev-workspaces` is mounted read-only although `ensureWorkspaceApi` drops `readOnly` and dev-api writes `.github-store`, `.strata`, `.automations`, `.artifacts` there (`server.mjs:1813,8668,9203` vs `api.ts:2588-2620`); `deleteAgent` still deletes legacy `dev-agent-runs-*`/`dev-agent-watch-*` maps (`agent-defs.ts:257-258`); `focus.ts:8-20` says cards live in the `/focus` document while `focus.ts:242-247` says they never did.
14. **Duplicate in-browser state stores**: workspace statuses in `sessionStorage` (`workspace-status.ts:324`), sidebar cache in `localStorage` (`DevSidebar.vue:124`), My Work module cache, Focus `keepArtifacts` map, `prDetail` TTL cache — each with its own staleness rule.
