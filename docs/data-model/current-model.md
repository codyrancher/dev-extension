# dev-extension: the current data model

Source snapshot: `/tmp/claude-1000/dx-model/pkg/dev-extension` (read-only). All `file:line` cites are relative to
that directory; `server.mjs` means `dev-api/server.mjs` (14,390 lines). Built from the four slice extracts
(`extract-backend.md`, `extract-browser.md`, `extract-pods.md`, `extract-pages.md`, same folder). Where they disagreed
the source was re-read; the results are in section 7.

---

## 1. Overview

The product has three halves, and each one holds part of the state.

- **The browser** is a Rancher UI extension (Vue 3). It renders from a few reactive stores and also does a lot of
  work itself:
  - It reads Kubernetes directly through Rancher (Steve `/v1`, Norman `/v3`, raw `/k8s/clusters/<c>/api`).
  - It reads the agent pod through a pods/proxy state service, and execs into the agent pod and workspace pods.
  - It calls api.github.com with the person's token.
  - It still acts as a reconciler. It renders Installations, ensures RBAC, ConfigMaps and cert controllers, claims
    automation runs and stops idle dev servers.
- **dev-api** is one Node process in `dev-system`. The browser reaches it through the apiserver service proxy, and
  pods reach it in-cluster. It holds most derived state in memory:
  - the GitHub store
  - workspace statuses
  - setup records
  - automations
  - the hub's watch loops

  It persists that state to the shared hostPath `/dev-workspaces` and to ConfigMaps in `dev-system`. It also execs
  into the agent and workspace pods.
- **The agent pod** (`dev-agents`) runs every Claude conversation in tmux. Each conversation's truth is a set of files
  under `/workspace/sessions` plus its transcript. Hooks post a "doorbell" to dev-api. A browser-started state
  service (port 8111) serves the same files to pages.

Workspace pods (`dev-<ws>` namespaces, `lte-*` names) only hold checkouts. Tool pods (`dev-<ws>-<kind>`) are leased
per workspace.

Most entities have:
- one durable record (a k8s object, a ConfigMap document or a file on `/dev-workspaces`);
- one in-memory copy in dev-api;
- a push topic on dev-api's hub;
- and then one or more parallel browser reads that bypass that copy.

Four facts are derived twice, once in dev-api and once in the browser, with code shared through root `*.mjs` modules:
- workspace stage
- agent activity
- PR detail
- the workspace list

### 1.1 Component and storage map

| Component | Runs where | Owns (durable) | Holds (volatile) | Talks to |
|---|---|---|---|---|
| Browser extension | Rancher dashboard tab | sessionStorage `dev-extension.workspace-status`, `.idle-since`, `dev-housekeeping-asked`, `dev-extension.dev-server-kept.<ws>`; localStorage `dev-extension.nav`, `.last-workspace`, `.open-discussions`, `.pr-review.<n>`, `mc-chat.pending`, `mc-chat.look`, `agents.view.<s>`, `extension-studio.agent.drawer`, `strata.store` (extract-browser 1c) | `workspaceStatusStore` (workspace-status.ts:334-336), `githubStore` (github-store.ts:71), `workspaceSetups` (workspace-service.ts:100), Focus card modules (focus-cards.ts:89), Strata stores (strata/stores.ts:353,469,552), per-chat `useConversation` (chat-conversation.ts:495), ~20 module caches (extract-browser 1b) | Rancher Steve/Norman, apiserver service proxy to dev-api, pods/proxy to state-api, pods/exec, api.github.com |
| dev-api | Deployment `dev-api`, ns `dev-system`, 1 replica, RollingUpdate overlap (server.mjs:6498-6508) | files under `/dev-workspaces/.github-store`, `.automations`, `.workspace-setup`, `.workspace-once.json`, `.workspace-deleting.json`, `.artifacts`, `.strata` (extract-backend 2.2); ConfigMaps `dev-workspaces`, `dev-workspace-stages`, `dev-conversations`, `dev-skills`, `dev-ai-skills`, `dev-focus`, `dev-card-*`, `dev-rancher-master`, `dev-vpn-state` (extract-backend 2.4) | `ghStore`, `ghHeldWrites`, `auto`, `wsStatus`, `wsSetup`, conversation memo, hub `watches`, token caches (extract-backend 2.1) | apiserver (own SA), pods/exec, GitHub, Jira, Confluence, registries, github-browser CDP, VPN pod |
| Agent pod | ns `dev-agents`, `app=agent`, privileged, Recreate (agent.ts:183-305) | `/workspace/sessions/<id>/`, `<id>.state.json`, `.events.jsonl`, `.id`, `.by`, `.resting`, `.context.md`, `/workspace/.queue/<id>`, `.panes/<id>`, `.images/<id>`, transcripts under `/workspace/.home/.claude/projects` (extract-pods 1.2); writes CM `dev-workspaces-downstream` (seed/agent/registrar-state.sh:84-88) | tmux sessions `mc-<id>`, state-api cache (FRESH 2.5 s, seed/agent/state-api.mjs:72) | dev-api (hook doorbell), apiserver (kubectl), Anthropic, downstream clusters |
| Workspace pod | ns `dev-<ws>`, container `workspace` (lte.ts:299-312) | `/workspaces/<ws>/dashboard` checkout, `.install-done`, `.env`, `bin/dev-shell`, `.dev-seed`, `artifacts/`, `share/` (extract-pods 4) | dev server process (legacy) | nothing; it is execed into |
| Tool pods | ns `dev-<ws>-<kind>` (server.mjs:5612-5660) | the namespace is the lease record | the tool | none |
| Shared disk | node hostPath `/var/lib/rancher/dev-workspaces`. It is `/dev-workspaces` in dev-api and `/workspaces` in the agent and workspace pods (extract-pods 0) | trees, artifacts, dev-api's files | - | - |
| Agent hostPath | `/var/lib/rancher/extension-studio/agent`. It is `/workspace` in the agent pod and mounted read-only at `/agent-workspace` in dev-api (server.mjs:1815). It is node-local, and server.mjs:6294-6302 notes that it is empty on multi-node clusters | sessions, transcripts | - | - |

---

## 2. Entities

Freshness legend: "push" means dev-api `hubPublish` on change (only the six topic families listed in section 3.2).
"pump N s" means the hub re-runs the GET every N s and sends a frame only if `newsOf` differs (dev-api/news.mjs:28-60).
"poll" means a browser timer.

### 2.1 Workspace and its records

| Entity | Source of truth | Copies and caches (where, how refreshed) | Writers | Readers |
|---|---|---|---|---|
| **Installation** (the workspace) | `appsplus.io/v1alpha1/appinstances` on `local`. Labels `dev.rancher.io/workspace`, `/role`, `/owner`, `/cluster`; `spec.values.repo` (server.mjs:100-103, 12395-12415) | Rancher Vuex store (Steve socket) in the browser (apps.ts:112). Its projection is the registrar row (next). dev-api lists it about 30 times a minute and never caches it: reconcileWorkspaces every 15 s, status tick every 15 s, `ghStoreWanted` every 15 s, reconcileTeardown every 60 s, the `/workspaces` pump, workspaceRequest, housekeeping (extract-backend 7.4) | dev-api `wsMakeInstallation`. The owner label comes from the caller, or else from the most recent Installation's owner (server.mjs:12395-12415). Role is set by `PUT /workspaces/{n}/role` (server.mjs:13202). Browser `reconcileUnrendered` / `releaseTerminating` (apps.ts:336,501). dev-api `finishDeletes` clears the finalizer (server.mjs:9125-9140) | dev-api everywhere; browser Apps Plus models, `workspaceRepo`, `installationRepos` (api.ts:805-838) |
| **Namespace, Deployment, pod, RBAC, `dev-terminal` CM** | k8s objects in `dev-<ws>` | none cached; `workspacePod` is listed before every exec (api.ts:1523-1547) | dev-api setup steps `bundle` / `namespace` / `pod` (server.mjs:12751-12770). The browser also writes `ensureWorkspaceScripts` / RBAC on every sidebar refresh (api.ts:1058-1088, 1876) | dev-api (registrar, status, prepare), browser |
| **Registrar row** (the workspace list) | Derived: CM `dev-system/dev-workspaces` key `workspaces.json` = `{at, workspaces[{name, cluster, state, port, scheme, role, repo, preview...}]}` | Rewritten unconditionally every 15 s with a fresh `at` (server.mjs:9122, 14338-14341). Hub `/registrar` pump 5 s. Browser re-reads the CM through Steve on every frame (api.ts:852); if `at` is more than 90 s old it rebuilds live from `/v3/clusters` plus three lists per cluster (api.ts:841-905). Kept in localStorage `dev-extension.nav` (DevSidebar.vue:116-153) and in the MyWork module cache (MyWork.vue:159) | dev-api `reconcileRegistrar`; inputs include agent-pod CM `dev-workspaces-downstream` (registrar-state.sh, every 15 s) | DevSidebar, Workspaces, WorkspaceDetail (`refresh` on each frame), MyWork, Focus, reviews.ts, skills.ts, housekeeping |
| **Setup record** | file `/dev-workspaces/.workspace-setup/<ws>.json`: `{name, repo, app, title, role, rancherUrl, context, created, conversations[{id,title,reused,delivery,prompt,cli,startedAt,takenAt}], step, state, note, error, needs, attempts, retryAt, done, rev}` (dev-api/workspace-setup.mjs:262-330) | `wsSetup.records`, re-read when the file's mtime changes (server.mjs:12037-12054, 12112). Pushed to `/workspaces/setup` and `/workspaces/<ws>/setup` (server.mjs:12109). Browser `workspaceSetups.byName` (workspace-service.ts:100, 127-160) | dev-api `workspaceRequest` and `wsSetupRun` (server.mjs:13035, 12838-12870) | DevSidebar (`needs: rancher-token`), WorkspaceRail strip |
| **Once key** | file `.workspace-once.json`: `key -> {name, conversation, title, at}`, 30 days (server.mjs:12970-12993) | none | `workspaceRequest` (server.mjs:13131-13133) | `workspaceRequest` (server.mjs:13037-13059) |
| **Deleting record** | file `.workspace-deleting.json`: `name -> {at, step, tree, error, retryAt, doneAt}` (server.mjs:13245-13300) | none | `DELETE /workspaces/{n}`, `wsTeardown` | registrar (hides the row), `wsDeleteTick` every 15 s |
| **Tree / branch / coded** | git files in `/workspaces/<ws>/dashboard/.git` | dev-api reads them from disk without exec (dev-api/branch-state.mjs; server.mjs:7379, 11485). The browser also execs `git` in the pod: the rail every 60 s (workspace-rail.ts:361), Review every 15 s (WorkspaceReview.vue:82), Share every 8 s (workspace-tools.ts:192). The page pushes `noteBranch` / `noteCoded` into workspace-status (workspace-rail.ts:736-742) | workspace pod, agent | status tick, `/workspaces/coded` (browser, 30 s gate, workspace-status.ts:716-740) |
| **Status** (label, tone, stage, pr, links, agent, readAt...) | Derived by the dev-api status tick, every 15 s plus a 300 ms kick after a store change (server.mjs:11460-11549) | `wsStatus.statuses`. File `.automations/statuses.json` written on change; `status-inputs.json` rewritten every tick (server.mjs:11545-11548). Pushed on `/workspaces/status` (pump 3 s). Browser `workspaceStatusStore.byName` via `takeServer`, which drops `agent` (workspace-status.ts:537-561), mirrored to sessionStorage | dev-api. The browser derives it itself for Jira bug workspaces (workspace-status.ts:637-662, 830-834), and for every workspace when `server === false` or `serverRefresh` fails (workspace-status.ts:599-610) | sidebar rows, rail, MyWork priority, Focus deck |
| **Stage record** | CM `dev-workspace-stages` key `stages.json`: `name -> {stage, stageLabel, manual, hard, pr, repo, round, at}` | `wsStatus.stored` (updated by the CM watch, server.mjs:10789). `auto.state.stages` slim copy in `.automations/state.json` (server.mjs:10765-10792). Browser `stages.ts` cache, 60 s (stages.ts:63-135) | Two writers, both using `reconcileRecord` (stage-derive.mjs). dev-api `writeDerivedStages` does GET+PUT with a 409 retry (server.mjs:11411-11450). The browser does a read-merge-PUT, used for manual stages (stages.ts:149-250; WorkspaceRail.vue:1571,1582) and for fallback derivations | status tick, `watchStageStore` and automations (server.mjs:10812), MyWork tracker `storedStages` |

### 2.2 Conversations and agent state

| Entity | Source of truth | Copies and caches | Writers | Readers |
|---|---|---|---|---|
| **Conversation** (id `p-<ws>-<n>` or `agent-<n>`, conversation-id.mjs:77-86, 202-250; ids are reused after `end`, sessions.sh:396-428) | agent pod dir `/workspace/sessions/<id>/`, title `.title`, CLI in `.panes/<id>` line 6, tmux `mc-<id>` (extract-pods 1.2) | dev-api CM `dev-conversations` item; the browser's `listConversations` / `projectSessions` answers; setup record `conversations[]` | `sessions.sh new` / `rename` / `end`, called by the browser over exec (agent.ts:949-1027, 1244), by dev-api `wsConversation` (server.mjs:12281-12384) and by automation runs (server.mjs:10360-10368) | rail, drawer, Focus, dev-api status / automations |
| **Hook state / event log** | `sessions/<id>.state.json` = `{event, at, sessionId, transcript, cwd, pid, prompt?, notification?, message?, reason?}`; `sessions/<id>.events.jsonl` (seed/chat-hook.mjs:50-135) | read by `sessions.sh states(-all)` with `head -c 800` (sessions.sh:383) | the claude hooks SessionStart, UserPromptSubmit, Stop, Notification, SessionEnd (chat-hook.mjs:9-15) | state-api, dev-api exec, chat poll `@@HOOK` (chat-read.mjs:139), dev-api mount reads (server.mjs:6821, 6870) |
| **Transcript** | `/workspace/.home/.claude/projects/<dir>/<uuid>.jsonl` plus subagents; the uuid is in `sessions/<id>.id`. Never deleted (sessions.sh:452-459) | the chat page keeps its offset (chat-conversation.ts); dev-api tails 128 KiB once per settle for `said` / `question` (server.mjs:6914-6990) | claude CLI | chat poll every 1.5 s (`/chat`, chat-read.mjs:30-151), `states` mtime, `reportScript` |
| **First message** | `/workspace/.queue/<id>`, consumed by claude-session.sh at first start (seed/claude-session.sh:27-40) | setup record `conversations[].prompt` until delivered (workspace-setup.mjs:303-330) | browser `queueSessionPrompt` (agent.ts:1053-1077), dev-api `agentFile` (server.mjs:12188-12201), automation runs (server.mjs:10362-10368) | claude-session.sh, dev-api `firstMessageState` every 3 s for up to 120 s (server.mjs:12268, 12788-12828), state-api `/queued` |
| **Staged context / origin** | `sessions/<id>.context.md`, `sessions/<id>.by` | none | browser (agent.ts:885-892, 1090-1115), dev-api (server.mjs:12204, 10366) | chat-hook UserPromptSubmit; drawer filter (agent.ts:928-932) |
| **Conversation snapshot** | CM `dev-system/dev-conversations` `conversations.json` = `{v, epoch, at, pod, startedAt, items: id -> {id, kind, workspace, event, notification, message, reason, at, transcript, alive, resting, wroteAgo, state, was, stops, asks, bornAt, changedAt, hookAt, said, question}}`, at most 400 items (server.mjs:6290, 6503-6530, 6643-6800) | 2 s in-process memo, whose `wroteAgo` flips between fresh and stale (server.mjs:6510-6529). Hub `/conversations` pump 5 s, never pushed. Focus page state | dev-api `listingTick`: every 30 s, plus a doorbell on every Stop / Notification / SessionEnd (chat-hook.mjs:167-176), plus Focus `POST /conversations/refresh` (Focus.vue:1131). It writes only on change (server.mjs:6745-6746) | Focus deck and awaiting logic (Focus.vue:1054-1092; focus.ts:449-469), `agentsByWorkspace`, then the status tick (server.mjs:11275), `settleAutoRuns` (server.mjs:10490), the 409 check in `wsConversation` (server.mjs:12332), browser fallbacks (conversations.ts:282-309) |
| **Agent state word** (`none` / `working` / `input` / `idle` / `finished`, plus server `gone`) | derived, four implementations: A `conversationState` (server.mjs:6408-6496); B `activityBucket` (chat-state.mjs:1354-1440, via `activityState`, agent.ts:540); C `deriveState` (chat-state.mjs:760+, open chat only); D run mapping (server.mjs:10443-10512) | Browser `workspaceStatusStore.agents` (busiest per workspace; workspace-status.ts:336, 478-516) refreshed through `refreshAgents` with a 15 s gate that `readStatusNow` resets. dev-api `/workspaces/status[].agent` holds the same fact and is discarded by the browser | A: dev-api; B: browser | sidebar dot (B), rail live tabs (B), drawer (B), Focus (A and B on one page), stage derivation (A), automations (A/D) |
| **state-api cache** | in the agent pod process, port 8111, started by a browser over exec (pod-state.ts:217-227; seed/agent/boot.sh has no step for it) | `FRESH_MS` 2.5 s, SSE tick 2 s, 5 s `wroteAgo` buckets (state-api.mjs:68-91, 945-1018); browser `pod-state.ts known` map (pod-state.ts:165) | state-api running `sessions.sh` | browser only; dev-api never uses it (extract-backend 5.3) |

### 2.3 GitHub

| Entity | Source of truth | Copies and caches | Writers | Readers |
|---|---|---|---|---|
| **PR / issue** | GitHub | 1. dev-api `ghStore.items`, key `owner/name#n`: `{rev, hash, detail, parts{meta, files, comments, discussion, reviews, commits, checkRuns, statuses: {etag, value}}, clock{updatedAt, head, checks}, roles{workspaces[], watch{assigned, requested, reviewed, authored}, viewedUntil}}` (server.mjs:4639-4656; github-store.mjs:85-106). Persisted to `.github-store/items/<key>.json`. Refreshed by feed (60 s, ETag), clock (20 s GraphQL), revalidation (10 min), confirm reads 3/10/30 s after a write. Pushed on `/github/items`, `/github/items/o/r/n` and `/my-work/pr/n` (server.mjs:4982-4996). 2. The events poll snapshot in `.automations/state.json` `github.items` (3 min, GraphQL). 3. Browser `githubStore.items` (github-store.ts:71, 117). 4. Browser `prDetail` cache, 25 s (reviews.ts:114). 5. Browser MyWork / Focus `myWork()` GraphQL results (github.ts:755; MyWork.vue:159). 6. Uncached re-reads: `/ci`, dependabot review-context, commits-diff (server.mjs:1500, 5543, 8096), browser `prBodyNow`, `linkedPullRequest`, `branchPullRequest` (github.ts:921-1040, 1286) | GitHub users. `POST /github/write` (server.mjs:5185-5300). Browser `setIssueStatus` GraphQL mutation outside `/github/write` (github.ts:699-735) | rail, PR tab, Focus artifacts, status tick, MyWork / Focus queues, automations |
| **PR detail view** `/my-work/pr/n` | composed per request from the store item plus `localComments`, `replyDrafts`, `run`, `viewer` (server.mjs:5387-5401) | browser `prDetail` 25 s TTL; hub pump 30 s and pushed, but no page watches it | - | WorkspacePr, rail evidence, focus-artifacts, focus-review, workspace-status fallback |
| **Review comments** (agent findings) | file `.artifacts/pr-<n>/review/comments.json`, keyed by PR **number only**, no repo (server.mjs:1633-1660). Symlinked to `<ws>/artifacts/review/` | inside `prDetail.localComments`. `/comments` pump 2.5 s and `/comments/revision` pump 2.5 s (a stat), never pushed. Status tick `refreshLocalInputs` (server.mjs:11348) | agents and pages through `/my-work/pr/{n}/comments*` (server.mjs:7921-8016) | WorkspacePr (revision, then GET), rail (revision, then full evidence), Focus review |
| **Reply drafts / review run** | `.artifacts/pr-<n>/review/replies.json`, `run.json` `{pr, project, state, note, startedAt, updatedAt}` | inside `prDetail`; `/review-run` pump 5 s | agent skill, `workspaceRequest` (`state: starting`, server.mjs:13120-13129) | WorkspacePr, status tick |
| **CI checks / logs** | GitHub | none. `/my-work/pr/{n}/ci*` re-reads `pulls/n`, check-runs and status every call (server.mjs:1500-1580), although the store holds `checkRuns` / `statuses` | - | WorkspacePr, Focus per red card, rail |
| **Dependabot data / reviews** | GitHub alerts and PR search, uncached (server.mjs:5479-5540); file `.artifacts/.dependabot/reviews.json` | MyWork module cache | MyWork (PUT after reading a pane over exec) | MyWork, Focus |
| **Personal work queue** (review-requested, mine, assigned, unassigned) | GitHub search | Browser only. MyWork polls every 30 s per visible section; Focus reads once per `load()` (github.ts:755-840). The dev-api events poll runs the same four searches every 3 min (automation-events.mjs:24-30, 84-117) and does not share them | - | MyWork, Focus, `priorityQueue` (priority.ts:809) |

### 2.4 Jira

| Entity | Source of truth | Copies and caches | Writers | Readers |
|---|---|---|---|---|
| **Jira ticket** | jira.suse.com | none in dev-api: raw proxy `/jira/rest/*` (server.mjs:13997) and `/my-work/jira/{KEY}/detail` / `options` (server.mjs:8150, 8195; `options` makes five Jira calls). Browser bug-workspace status, every 5 min per tab, in sessionStorage only (workspace-status.ts:637-662) | Jira users; dev-api `/apply` / `/attach` (server.mjs:8400, 8480) | MyWork Jira tab (myself plus 6 filters every 30 s, jira.ts:184-230), JiraTriage, bug-workspace rail |
| **Triage proposal** | file `.artifacts/jira-<KEY>/recommendation.json`, `run-<action>.json` (server.mjs:776, 8224-8520) | none (JiraTriage.vue:318: "rather than watched") | agents, JiraTriage | JiraTriage |
| **Jira change log** | `.artifacts/.jira/changes.json`, at most 2000 entries (server.mjs:1006) | `/my-work/jira/changes` pump 30 s, unwatched | `recordJiraChange` | - |

### 2.5 Automations

| Entity | Source of truth | Copies and caches | Writers | Readers |
|---|---|---|---|---|
| **Definition** | CM `dev-agent-<name>` key `agent.json`, label `kind=agent` (agent-defs.ts:211-258) | dev-api `auto.defs`, 10 s cache (server.mjs:10148-10165); AutomationsTab Steve list every 15 s (AutomationsTab.vue:131) | browser AgentEdit / AutomationsTab (Steve GET + PUT/POST) | dev-api evaluator, Automations pages |
| **Event** | `.automations/events.jsonl`, at most 2000, with `matches[]` (server.mjs:10122-10150) | `auto.events`; `/automations/events` pump 3 s | lease holder: GitHub poll every 3 min (server.mjs:10671), stage watch (server.mjs:10812), resource watches (server.mjs:11588), cron, API | EventsTab, SourcesTab, AgentEdit |
| **Run / attempt** | `.automations/runs/<name>.json` (at most 100 records `{id, automation, kind, trigger, state, pr, workspace, conversation, claimedBy, needsDashboard, note, ...}`) plus the dir `.automations/runs/<id>/{event.json, script, env, run.sh, prompt, output.log, exit}` (server.mjs:10200-10360) | `/automations/runs/<id>` pump 2 s; legacy CM `dev-agent-runs-<name>` fallback (server.mjs:7718) | `newAutoRun` / `updateAutoRun`, `settleAutoRuns` (reads exit files), `startWaitingReviews` (server.mjs:13827) | RunLog, AutomationsTab |
| **Dashboard claim** | runs with `needsDashboard` (server.mjs:10385) | - | nothing in the snapshot sets `needsDashboard: true` (only `false` at server.mjs:13831) | browser `tickAgents` asks `/automations/claims` every 20 s or more (agent-defs.ts:331-345). In practice always empty |
| **Once key** | `.workspace-once.json` (above), e.g. `review-again:<repo>#<n>@<head>` (server.mjs:13552-13563) | - | `workspaceRequest` | `workspaceRequest` |
| **Automation state** | `.automations/state.json` = `{github{items, baselined, sets, polledAt, login}, stages, mutes[], team[], cron, status}` (server.mjs:9969-9981) | `auto.state` | poll, takeStages, cron, `/automations/mutes`, `/automations/team` | evaluator, Settings (team), EventsTab (mutes) |
| **Lease** | `.automations/lease.json` `{holder, at}`, 45 s, rewritten every 5 s (server.mjs:10084-10119) | `auto.holder` | `automationTick` | gates: store, status, setups, deletes, automations, Strata backup |
| **Team** | `state.json.team` | env `TEAM` in each script run (server.mjs:10336) | Settings `PUT /automations/team` | scripts' `on_team` (automation-scripts.mjs:38-44) |

### 2.6 Person-scoped records

| Entity | Source of truth | Copies and caches | Writers | Readers |
|---|---|---|---|---|
| **Owner identity** | Rancher user. Browser: `/v3/users?me=true` (api.ts:2249). dev-api: caller IP, then pod, then `dev-<ws>` ns, then the Installation `owner` label (server.mjs:393-430, 60 s memo). Browser calls are "nobody" | `secretOwner`, page lifetime (api.ts:2192) | - | names `dev-secrets-<owner>` and `dev-prefs-<owner>` |
| **Prefs** | CM `dev-prefs-<owner>` `prefs.json`: `{defaultRancher, trackedIssues[], cli, focus{pinned, snoozed, done, awaiting{taskKey -> {conversation, epoch, bornAt, stops, asks, at}}}, seen{}, seenSince}` (prefs.ts:12-156) | none. Every read is a GET; a save is GET + GET + PUT with no conflict retry (prefs.ts:129-136) | Settings (cli), MyWork (tracker), Focus (deck state), ranchers (default), workspace-status `markSeen` (5 s batch) | same pages; never dev-api |
| **Secrets / tokens** | Secret `dev-secrets-<owner>` (GH_TOKEN, JIRA_TOKEN, CONFLUENCE_TOKEN, VPN_*, PRIME_REGISTRY_*, LETSENCRYPT_EMAIL, FIGMA_API_KEY, `rancher.X`) (secrets.ts:55-125) | browser `secretStore` 30 s (api.ts:2284). dev-api lists **all** stores with data on each miss (server.mjs:438-481); GH token cache 60 s per caller, Jira and Confluence 60 s global, VPN 30 s (server.mjs:337, 516, 570, 13702). Copied into every workspace `.env` / git credentials by prepare (server.mjs:12600-12740) | Settings `saveSecrets` (api.ts:2340) | browser (`githubToken`, ACME), dev-api (default owner `DEV_SECRET_OWNER`, else the only store, else 409) |
| **Rancher token for a workspace** | minted by the browser through `/v3/tokens` (workspace-service.ts:204) | dev-api `wsSetup.tokens`, 10 min, memory only (server.mjs:7805); workspace `.env RANCHER_TOKEN`; `wsRancherToken` scans every workspace's `.env` for a working one (server.mjs:12608-12620) | browser on `needs: rancher-token` (DevSidebar.vue:516-520) | prepare step |
| **Claude login** | Secret `dev-system/claude-credentials` (seed/claude-credentials.mjs:39-41); a second Secret `dev-agents/agent-credential` (credential.ts:40) | `/workspace/.home/.claude/.credentials.json` | sync daemon | every claude |
| **Focus config** | CM `dev-focus` (`weights.json, tasks.json, repos.json, without.json`, plus `cards.json` legacy). **Global, not per person** (server.mjs:2220-2320) | `/focus` pump 10 s, unwatched; read once per Focus `load()` | Focus `PUT /focus` | Focus, agents |
| **Focus cards** | bundled `cards.generated.ts` (20 modules), overlaid by CMs `dev-card-<id>` `card.js` (focus-cards.ts:1-70) | `loadedCards`, from a raw k8s list+watch, the only browser k8s watch (focus-cards.ts:268-391) | agents via dev-api `/focus/cards/{id}` (server.mjs:7581-7584) | Focus |
| **Focus deck state** | prefs `focus.*` (above) | in the Focus page | Focus `remember()` | Focus `focusDeck` (focus.ts:514) |
| **Strata notes / labels / line labels / images** | SQLite `/dev-workspaces/.strata/strata.db` (or `strata-test.db`), no user column (dev-api/strata-store.mjs:7-12) | browser Pinia-style stores, loaded once per visit, no push (strata/stores.ts:555-563) | Strata pages through a serial write chain (strata/stores.ts:20-35) | Strata pages; daily backup to GitHub `<login>/strata` (server.mjs:7202-7340) |
| **Skills / prompts** | GitHub `codyrancher/ai-skills-priv@main` tarball (HEAD check every 60 s or more), snapshot CM `dev-ai-skills`; overrides and `prompt__*` in CM `dev-skills` (server.mjs:1840-2160, 3924-4066) | `aiSkills` memory; seed version `fnv(baked)+sha+rv` | Skills page, Focus prompt editor | seed for workspaces (`/agent-seed`), rail `readPrompts`, `templatePrompt` (server.mjs:12943) |

### 2.7 Infrastructure-facing entities

| Entity | Source of truth | Copies and caches | Writers | Readers |
|---|---|---|---|---|
| **Ranchers / clusters / apps** | derived on every call from AppInstances (`rancher-ha` / `rancher-single`), `/v3/clusters`, Fleet bundles, CAPI machines, three reads per active downstream, and CM `dev-rancher-ec2` (ranchers.ts:74-300) | none (DevSidebar `cache` + localStorage for the cold draw) | browser create/delete; `seed/agent/rancher-ec2.mjs` | sidebar each refresh, Focus, Tools, WorkspaceShare, WorkspaceTools, RancherPicker, previews |
| **Clusters / nodes stats** | `/v3/clusters` plus per cluster `/v1/nodes`, `/v1/pods` and node `stats/summary` (api.ts:165-200) | none | - | sidebar |
| **Apps (templates)** | `appsplus.io` Apps | Rancher store; dev-api `/templates` | - | sidebar, MyWork, workspace-status `workspaceRepo` |
| **rancher-master** | CM `dev-rancher-master` `state`, plus `https://<host>/.rancher-master.json`, plus the downstream CM `control` (server.mjs:5755-5800; rancher-master.ts:184-200) | `masterCommits` memo forever | browser `PUT /rancher-master`; browser writes downstream `control` | Tools, agents |
| **Tool lease** | namespace `dev-<ws>-<kind>`: labels `tool` / `tool-of`, annotations `lease-expires` / `lease-minutes`, ownerReference to the Installation (server.mjs:5612-5619) | none. `/tools/<ws>` pump 10 s costs about 16-18 k8s GETs plus DNS plus 2 HTTP probes (server.mjs:5838-5880) | dev-api `POST/DELETE /tools/{ws}/{kind}[/renew]`; `reapTools` every 60 s (server.mjs:6165-6200) | WorkspaceTools (watch), Tools page (on mount) |
| **Share / preview** | AppInstance `dashboard-preview` / `rancher-share` on the target cluster, plus its pods, services and cert Secret; build status `<ws>/.share/<name>.status` (previews.ts:1-474) | none; WorkspaceShare polls every 8 s (2× `previewState` plus 2 execs, WorkspaceShare.vue:21, 155-170); WorkspacePreview polls every 8 s with no visibility guard (WorkspacePreview.vue:31) | WorkspaceShare (exec `buildShare`, then AppInstance); remote pulls `dev-api /share/<ws>/<kind>.tar.gz` with a 30-day token (server.mjs:13896) | WorkspaceShare, Focus |
| **Certs / ACME** | `dev-certs` controller per cluster (certs.ts:1-220) | `done` per page | sidebar `ensureCertControllers` | previews |
| **Artifacts / media** | files `<ws>/artifacts/` | kept to `/workspaces/.artifacts/<ws>` three ways: agent `keep-artifacts.sh` every 15 min (boot.sh:138-148), housekeeping `cp -al` (housekeeping.mjs:480-500), `removeTree` (server.mjs:13478-13482). dev-api `artifactGroupCache` 5 s (server.mjs:9340); GitHub `uploadCache` (forever) / `assetCache` (10 min) (server.mjs:4198, 4404) | agents | rail evidence, Focus cards, JiraTriage, PR comment attachments (uploaded via github-browser CDP) |
| **VPN** | CM `dev-vpn-state` `vpn.json`, plus the VPN pod's `/status` (server.mjs:13625-13760) | `/vpn` pump 5 s | dev-api `/vpn/*` | DevShell, Tools |
| **Housekeeping state** | `lastHousekeeping` in memory (server.mjs:7741) | browser sessionStorage `dev-housekeeping-asked` | dev-api `sweepOnce` every ~10 min | browser fallback (every 30 min or more) |

---

## 3. Services

### 3.1 Every call, by caller

**Browser to Rancher / apiserver (T1/T7, Steve / Norman / raw k8s), driven mostly by `DevSidebar.refresh()`.**
`refresh()` runs on every `/registrar` frame (about every 15 s, see section 7.5) and on a 60 s timer
(DevSidebar.vue:498, 521, 550-615).

| Call | Function | Cadence |
|---|---|---|
| CM `dev-workspaces` (registrar) | `registrarWorkspaces` api.ts:852 | each refresh; also MyWork every 30 s, Focus each load, WorkspaceDetail / Workspaces each frame |
| `/v3/clusters` plus per cluster nodes, pods and node stats | `listClusters` api.ts:165 | each refresh |
| AppInstances, `/v3/clusters`, bundles, machines, and per ready Rancher nodes / deployments / globalrolebindings, CM `dev-rancher-ec2` | `listRanchers` ranchers.ts:98-215 | each refresh, Focus, Tools, Share (twice) |
| `<ws-ns>/dev-terminal` CM (and ns) **per workspace**, plus `/v3/clusters` | `refreshWorkspaceScripts`, then `ensureWorkspaceScripts` (api.ts:1058, 1876), sequential | each refresh, N GETs |
| dev-api objects on downstream clusters | `refreshWorkspaceApis` api.ts:1903 | each refresh (downstream only) |
| CM `dev-prefs-<owner>` | `readPrefs` prefs.ts:98 | each refresh, plus each page that needs it (uncached) |
| Secret `dev-secrets-<owner>` | `secretStore` api.ts:2284 | 30 s TTL, before direct GitHub calls |
| pods in `dev-agents` (twice per state read) | `agentPod` agent.ts:424, `agentPodStartedAt` agent.ts:552 | every agent-state read, every chat poll |
| pods in `dev-<ws>` | `workspacePod` api.ts:1545 | before every workspace exec |
| CM `dev-workspace-stages` | stages.ts:76 | 60 s cache; writes for manual stages and fallbacks |
| CMs `dev-agent-*` | agent-defs.ts:211 | AutomationsTab every 15 s |
| raw k8s list+watch CMs `kind=focus-card` | focus-cards.ts:278-391 | Focus, continuous |
| preview AppInstance, pods, svcs, ACME, cert Secret | `previewState` previews.ts:379 | 8 s per share kind while shown |
| `/v3/tokens` | workspace-service.ts:204, previews.ts:154 | on `needs: rancher-token`, on share |
| dev-api deploy: CMs, Deployment, RBAC, agent | `installDevResources` api.ts:1818, `ensureAgent` index.ts:46 | every login (product.ts:61) |

**Browser to dev-api (T2, service proxy; the base string is copied in 9 places, see section 7.2).**

| Call | Caller | Cadence |
|---|---|---|
| hub socket `/events` (WS, else SSE `/events/stream`) | events.ts:280-386 | 1 long-lived; heartbeat every 12.5 s; per-topic poll fallback at the caller's `every` |
| `GET /workspaces/status` once, then a watch | workspace-status.ts:566-576 | push (pump 3 s) |
| `POST /workspaces/{n}/status/refresh` | `serverRefresh` workspace-status.ts:583 | rail open / actions, MyWork priority and Focus for each unread workspace |
| `GET /workspaces/coded?names=` | workspace-status.ts:726 | 30 s gate |
| `GET /my-work/pr/{n}` | `prDetail` reviews.ts:114 | 25 s TTL; forgotten on every item push |
| `/my-work/pr/{n}/comments[...]`, `/review-run`, `/file`, `/commits-diff`, `/ci*`, `/upload`, `/reply-drafts` | reviews.ts:160-331 | on demand, plus revision pushes |
| `GET /github/items/o/r/n` | `readGithubItem` github-store.ts:143 | on demand; watched via push |
| `POST /github/write`, `POST /github/refresh` | github-store.ts:152-193 | every GitHub change |
| `POST /workspaces` and lifecycle routes | workspace-service.ts:111-224; tools.ts:249 | actions |
| `GET /conversations`, `POST /conversations/refresh` | conversations.ts:269, 364 | Focus load / hand-off; fallback |
| `GET /automations/claims` | agent-defs.ts:308 | every 20 s or more from sidebar refresh |
| `GET /agent-seed/version` | skills.ts via `watchSkills` | 60 s gate |
| `GET /focus`, `/skills`, `/prompts`, `/tools`, `/vpn/*`, `/rancher-master`, `/rancher/versions`, `/jira/rest/*`, `/my-work/jira/*`, `/my-work/dependabot*`, `/strata/*`, `/workspace/<ws>/media*`, `/housekeeping` | per page (extract-browser 2a) | on demand; MyWork Jira / dependabot every 30 s while visible |

**Browser to agent pod.**

| Call | Transport | Cadence |
|---|---|---|
| state-api `/states`, `/states?project=`, `/sessions`, `/project-sessions`, `/report`, `/origins`, `/queued` | pods/proxy GET, or SSE feed `/stream?watch=` (pod-state.ts:376-680) | the feed ticks every 2 s in the pod; GETs on demand. The rail, drawer and sidebar read through it |
| `/chat?id=&off=...` | pods/proxy GET, uncached (state-api.mjs:714-743) | **1.5 s per mounted chat** (chat-conversation.ts:159, 2322) |
| `state-api.sh start|restart` | exec | first read per pod per page; on a 404 or version change |
| `sessions.sh new/rename/end`, queue / context / `.by` writes, `shell.sh start`, pane typing, send-keys, fork, image chunks (one exec per 4 KiB) | exec (two helpers, api.ts:3139-3296, pod.ts:99-233) | actions |
| interactive tmux client | exec WebSocket with tty (PodTerminal.vue:606-622) | one per open terminal |

**Browser to workspace pods (exec):**
- `git log/diff` for the rail, every 60 s;
- Review diff, every 15 s;
- branches for Share, every 8 s;
- `devServerState`, 10 s memo;
- Focus artifact reads;
- `conversationPane`, which runs tmux in the **wrong pod** (workspace-tools.ts:161-171).

**Browser to api.github.com (T6, the person's PAT):**

| Call | Function | Cadence |
|---|---|---|
| `myWork` GraphQL, 4 sections | github.ts:755 | MyWork every 30 s, visible section only (MyWork.vue:244, no visibility guard); Focus per load |
| `linkedPullRequest`, `branchPullRequest`, `issuesByNumber` | github.ts:921-1040, 1343 | PR tab mount; tracker; fallbacks |
| `setIssueStatus` (mutation) | github.ts:699-735 | start-fix actions |
| collaborators, `/search/users`, releases, `pulls/n` no-cache, `/user` | github.ts:1052-1300 | on demand |

**dev-api to apiserver** (own service account; extract-backend 2.6, 3):
- `reconcileWorkspaces`: lists Installations, bundles, deployments, pods and namespaces, plus the downstream CM, and writes the registrar CM. Every 15 s.
- `reconcileTeardown`: 6 lists. Every 60 s.
- `reapTools`: namespace list. Every 60 s.
- status tick: Installations list plus the conversations CM. Every 15 s.
- `ghStoreWanted`: Installations list. Every 15 s.
- automation definitions: CM list, 10 s cache.
- stage CM: a watch (900 s, re-list), with a 60 s fallback read.
- hub pumps:
  - `/registrar`: a CM GET every 5 s.
  - `/vpn`: a CM GET, a secret LIST (30 s memo), an HTTP call to the VPN pod, and a Deployment GET. Every 5 s.
  - `/tools/<ws>`: about 18 GETs. Every 10 s.
- secret store LISTs on each token-cache miss.

**dev-api to the agent pod (exec only, 33 call sites):**

| Call | Cadence |
|---|---|
| `agentPod()` list (`dev-agents`, then `extension-studio`) | before every exec, uncached (server.mjs:6539) |
| `sessions.sh states-all` | every 30 s, plus every Stop / Notification / SessionEnd doorbell from any conversation (chat-hook.mjs:167-176) |
| `sessions.sh ids` (to find the pod), `list`, `new`, `tmux has-session`, queue writes, pane typing | per `POST /workspaces` with a message |
| `firstMessageState` | every 3 s for up to 120 s per new conversation |
| `shell.sh ... start` | setup `conversation` step |
| automation `run.sh` or drawer conversation | per run |
| `rest-idle` | every 5 min |
| `ids`, `end`, `reap-clients`, `sweep-images` | housekeeping, about every 10 min |
| `plan-usage.mjs` | at most every 5 min |
| `rm -rf` tree | per delete |

**dev-api to workspace pods (exec):** prepare scripts, each with a 180 s timeout (server.mjs:12534-12740), per setup or
`POST /prepare`. "Update everywhere" runs `POST /prepare` for each workspace in turn (skills.ts:67-85).

**dev-api to GitHub** (default token, or the caller's for some routes; seven wrappers, server.mjs:1220-1301, 10576):
- store clock GraphQL: every 20 s (every 2 min when fewer than 500 points remain), 80 items per query;
- repo event feeds: every 60 s per repo, ETag;
- revalidation: every part of every held item every 10 min, ETag;
- drain reads: 8 REST parts plus pending review comments per changed PR, 3 concurrent;
- events poll: every 3 min, 4 searches plus the workspace items query plus `nodes`;
- status tick linked / branch PR GraphQL: per fix workspace every 15 min (60 min when the poll watches it), at most
  8 reads per tick;
- ai-skills HEAD: every 60 s or more;
- `githubViewer`: every 10 min;
- uncached route reads: `/ci*`, dependabot, `/file`, `/commits-diff`, `/threads`;
- github-browser CDP: uploads and private assets;
- writes: `/github/write` allowlist (github-store.mjs:607-628), skill commits, Strata backup.

**dev-api to others:**
- Jira: on demand, no cache.
- Confluence: on demand.
- Registries: 10 min cache.
- rancher-master host: on every read.
- VPN pod: on every read.
- Anthropic usage: through the agent pod.

**Agent pod to others:**
- dev-api doorbell;
- automation scripts calling `POST $DEV_API/workspaces?wait=480` (automation-scripts.mjs:21-32);
- `registrar-state.sh` running kubectl to the local apiserver and downstream clusters every 15 s
  (registrar-state.sh:34-88);
- `keep-artifacts.sh` every 15 min;
- `dedupe-trees` and `git-store` daily;
- claude to Anthropic.

### 3.2 Hub topics actually in use

Topics that are pushed: `/github/items*`, `/my-work/pr/{n}`, `/workspaces/status`, `/workspaces/setup*`, and
`/workspaces` / `/registrar` only on delete (server.mjs:4730, 4945, 4988, 11545, 12109, 13297). Everything else is
pumped at its `WATCHABLE` floor (server.mjs:9466-9499).

Topics watched by pages:
- `/registrar` (3 pages)
- `/system/stats`
- `/system/usage`
- `/workspaces/setup`, `/workspaces/<n>/setup`
- `/workspaces/status`
- `/github/items/o/r/n`
- `/my-work/pr/n/comments/revision`
- `/my-work/pr/n/review-run`
- `/conversations` (Focus)
- `/tools/<ws>`
- `/vpn`
- `/automations/events`, `/automations/status`, `/automations/runs/<id>`

Allowlisted but never watched: `/focus`, `/workspaces`, `/my-work/pr/n`, `/my-work/pr/n/comments`,
`/my-work/jira/changes`, `/github/items`, `/github/status`.

### 3.3 Steady-state calls per minute (estimate)

**Assumptions:**
- One visible tab on a workspace page: the sidebar plus one WorkspaceRail mounted. The PR tab, chat, MyWork and Focus
  are closed.
- 30 workspaces, all on `local`: 15 `lte-pr-*`, 10 `lte-issue-*`, 5 `sure-*` or other.
- The hub socket and the state-api feed are both live.
- `/v3/clusters` shows 3 clusters (local plus 2 Rancher instances), 1 node each, both Ranchers ready.
- The GitHub store holds about 40 items in 4 repos, with 1-2 of them changing per minute.
- About 200 conversations in the agent pod, about 5 active, producing about 10 hook doorbells a minute.
- dev-api has 1 replica and holds the lease.
- The Rancher Vuex store serves `findAll` from its own watch (counted as 0).

**Browser to apiserver (including dev-api through the proxy): about 320 requests a minute, roughly 5 a second.**

| Source | Per run | Runs / min | Req / min |
|---|---|---|---|
| Sidebar `refresh()`, run on each `/registrar` frame (about 4 / min, because `at` changes every 15 s) plus the 60 s timer | registrar CM 1 + `listClusters` 10 + prefs 1 + `listRanchers` about 9 + `refreshWorkspaceScripts` 31 (1 + **30 CM GETs**) + about 1 for ensures | 5 | **about 265** |
| Gated work riding on the sidebar: `/workspaces/coded` (30 s), `/automations/claims` (20 s), `/agent-seed/version` (60 s) | 1 each | 2 + 3 + 1 | about 6 |
| Rail `refreshStatus(false)`: 15 s timer plus `/workspaces/status` pushes (about 2 / min). `readStatusNow` resets the agent gate, so each run costs 2 `dev-agents` pod lists, then `loadConversations` costs 1 more agent pod list and 1 `dev-<ws>` pod list | 4 | 6 | about 24 |
| Rail `refreshLive` every 15 s (`projectSessions` and `states`: 3 pod lists; the data comes from the feed) | 3 | 4 | about 12 |
| Rail evidence (60 s plus GitHub / comment pushes): workspace pod list + git exec + agent pod list + media + `prDetail` + `issueBody` | about 6 | about 2 | about 12 |
| Bug-workspace Jira status (5 bugs, each read every 5 min) through dev-api | 1 | 1 | about 1 |

Long-lived connections in addition: one hub SSE / WS, one state-api SSE, and Rancher's Steve socket.

**In the agent pod:** about 96 `sessions.sh` runs a minute for this one page. The feed re-reads 4 watched names
(`states`, `states:<ws>`, `sessions:<ws>`, `report:<wd>`) about every 2.5 s, and each `list` greps whole transcripts.
On top of that come dev-api's execs and the 1.5 s `/chat` per open chat.

**dev-api to apiserver: about 105 a minute, plus about 12-22 execs.**
- reconcileWorkspaces: about 28
- reconcileTeardown: about 6
- reapTools: 1
- listing ticks (2 timed plus about 10 doorbells, each a pod list, an exec and sometimes a CM write): about 35
- status tick: about 8
- `ghStoreWanted`: 4
- automation definitions and the stage fallback: about 7
- `/registrar` pump: 12
- secrets and `callerOf`: about 4

**dev-api to GitHub: about 60 a minute, most of them conditional 304s.**
- revalidation: about 36 (40 items × about 9 parts every 10 min)
- drain reads on change: about 10-15
- feeds: 4
- clock: 3
- events poll: about 3
- relinks: about 1
- ai-skills HEAD: 1

**Scaling:**
- The sidebar term grows linearly with the workspace count (one `dev-terminal` GET per workspace per refresh) and
  with the number of tabs. Each tab runs its own sweep; dev-api pumps are shared.
- Opening MyWork adds:
  - 2 direct GraphQL calls a minute;
  - 2 registrar reads and app lists a minute;
  - on the Jira tab, 14 Jira calls a minute;
  - on the dependabot tab, about 4 uncached GitHub REST calls a minute;
  - on the priority tab, a `status/refresh` POST per unread workspace.
- Each open chat adds 40 `/chat` reads and 40 pod lists a minute.
- An open Share tab adds about 60 HTTP reads and 15 execs a minute.

---

## 4. Flows, end to end

### (a) Dashboard load and the steady state

1. Login: `product.ts:61` calls `installDevResources` (api.ts:1818). It (re)writes the dev-api CM, Deployment, RBAC
   and github-browser, and `ensureAgent` (index.ts:46) writes the agent pod's objects.
2. DevSidebar mounts. It draws first from localStorage `dev-extension.nav` and hydrates `workspaceStatusStore` from
   sessionStorage (workspace-status.ts:340-356). `events.ts` opens WS `/events` through the service proxy, falling back
   to SSE (events.ts:280-386). It subscribes `/registrar`, `/system/stats`, `/system/usage` and `/workspaces/setup`
   (DevSidebar.vue:498-520).
3. `refresh()` (DevSidebar.vue:550-615) runs these together:
   - `listAllWorkspaces` (registrar CM)
   - `listClusters`
   - `listApps`
   - `readPrefs`
   - `listRanchers`

   It then runs `workspaceStatuses`:
   - `serverStatuses`: `GET /workspaces/status` once, then `watch('/workspaces/status')`.
   - `refreshAgents`: two pod lists, then a `/states` read. The first read in the page execs `state-api.sh start`
     and opens the feed (pod-state.ts:217-336, 528-680).
   - `refreshCoded`.
   - `readStale`: Jira bugs only.

   After that come the side effects:
   - `ensureCertControllers`
   - `ensureRancherHosts`
   - `reconcileUnrendered`
   - `releaseTerminating`
   - `runHousekeepingFallback`
   - `refreshWorkspaceScripts`: N GETs.
   - `refreshWorkspaceApis`
   - `tickAgents`
   - `autoStopIdle`
   - `watchSkills`
4. Steady state:
   - dev-api `reconcileWorkspaces` rewrites the registrar CM every 15 s with a fresh `at`. The hub pump (5 s) sees a
     change and pushes a frame. Each subscribed page ignores the payload and runs `refresh()` again: the full sweep,
     about 53 requests.
   - dev-api's status tick pushes `/workspaces/status` when any status changes, including `agent` and `readAt`
     changes. `takeServer` stores it (dropping `agent`) and persists it to sessionStorage.
   - The dot comes from the browser's own agent reads, gated at 15 s.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser sidebar
  participant R as Rancher Steve and apiserver
  participant D as dev-api
  participant S as state-api in agent pod
  B->>R: installDevResources and ensureAgent writes
  B->>B: draw from localStorage nav and sessionStorage statuses
  B->>D: open hub socket via service proxy
  B->>D: watch registrar, system stats, usage, workspaces setup
  B->>R: refresh - registrar CM, clusters, nodes, pods, prefs, ranchers
  B->>D: GET workspaces status then watch it
  B->>R: list dev-agents pods twice
  B->>R: exec state-api.sh start on first read
  B->>S: GET states and open stream watch states
  B->>R: 30 dev-terminal ConfigMap GETs
  loop every 15 s
    D->>R: list installations, bundles, deployments, pods, namespaces
    D->>R: write registrar CM with a fresh at
    D-->>B: registrar frame because at changed
    B->>R: full refresh sweep, about 53 requests
  end
  loop status tick every 15 s
    D->>D: derive statuses from store, disk, conversation CM
    D-->>B: push workspaces status on change
    B->>B: takeServer into workspaceStatusStore, agent dropped
  end
  S-->>B: states frames every few seconds when changed
```

### (b) Workspace creation with a first message, through to the conversation answering

1. A page calls `requestWorkspace` (workspace-service.ts:111). For a review it is
   `{name: pr-<n>, repo, context:{pr}, message:{template:'review', pr, open:'leave'}}`. This becomes
   `POST /workspaces`, which runs `workspaceRequest` (server.mjs:13035):
   1. Validate (`setupRequest`) and check `.workspace-once.json`.
   2. List Installations and tree dirs, then resolve the name.
   3. Take the per-name lock.
   4. GET or create the AppInstance with `wsMakeInstallation` (server.mjs:12395). Owner and role labels are set here.
   5. Create or continue the setup record: `wsSetupSave` writes `.workspace-setup/<n>.json` and pushes it
      (server.mjs:12109). `wsSetupKick` starts the run.
   6. Build the prompt with `templatePrompt` from CM `dev-skills` `prompt__review` (server.mjs:12943).
   7. `wsConversation` (server.mjs:12281) execs into the agent pod: `sessions.sh ids` (only to find the pod), `list`,
      `tmux has-session`, then `sessions.sh new`. `agentFile` writes `/workspace/.queue/<id>`.
   8. For a review, `run.json` is written with `state: starting` (server.mjs:13120-13129).
   9. It answers `{name, conversation{id, delivery: queued}, setup}`.
2. `wsSetupRun` (server.mjs:12835) walks `bundle → namespace → pod → prepare → conversation → delivered`
   (workspace-setup.mjs:23-26), with a 15 s to 10 min backoff and 8 attempts:
   - **bundle** renders the Fleet Bundle (`wsRenderBundle`).
   - **namespace** creates the ns, SA and RBAC, and copies 7 seed files into `dev-terminal` (server.mjs:12474-12506).
   - **pod** polls every 5 s for up to 20 min; readiness is `.install-done` (lte.ts:307-312).
   - **prepare** execs base, seed, tools, Rancher token, env and checkout scripts in the workspace pod
     (server.mjs:12534-12740). When no Rancher token works it fails with `needs: rancher-token`. Any open sidebar sees
     that in the `/workspaces/setup` push and mints `/v3/tokens`, then sends `POST /workspaces/<n>/rancher-token`
     (DevSidebar.vue:516-520; workspace-service.ts:204).
   - **conversation** runs `wsStartPane`, an exec of `shell.sh <id> /workspaces/<ws>/dashboard ... start`. That
     starts tmux `mc-<id>` and `claude-session.sh`, which reads and deletes `.queue/<id>` and starts claude with the
     message (claude-session.sh:27-40).
   - **delivered** runs `firstMessageState` every 3 s, up to 120 s. After that it types the message in
     (`typeIntoPane`) and removes the queue file (server.mjs:12788-12828).
3. Claude works:
   - The `UserPromptSubmit` hook writes `state.json`.
   - The transcript grows.
   - The `Stop` hook writes `state.json` and posts the doorbell.
4. Where it shows up:
   - **Rail strip:** sees `startedAt` in the `/workspaces/<n>/setup` push and runs `loadConversations`
     (WorkspaceRail.vue:1010-1018).
   - **Chat pane:** polls `/chat` every 1.5 s.
   - **Dot:** comes from the browser agent reads.
   - **Stage:** comes from the dev-api status tick, after the listing tick folds the conversation.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser page
  participant D as dev-api
  participant K as apiserver
  participant F as shared disk
  participant A as agent pod
  participant W as workspace pod
  B->>D: POST workspaces with name, repo, message template review
  D->>F: read once keys
  D->>K: list installations, GET instance
  D->>K: create AppInstance with owner and role labels
  D->>F: write setup record
  D-->>B: push workspaces setup
  D->>K: read dev-skills prompt template
  D->>A: exec sessions.sh ids, list, tmux has-session
  D->>A: exec sessions.sh new, write queue file
  D->>F: write review run.json state starting
  D-->>B: answer name, conversation id, delivery queued
  Note over D: wsSetupRun steps, lease holder only
  D->>K: bundle step - render Fleet Bundle
  D->>K: namespace step - ns, SA, RBAC, dev-terminal CM
  D->>K: pod step - poll pods every 5 s
  D->>W: prepare step - exec seed, tools, token, env, checkout
  opt no working Rancher token
    D-->>B: setup push with needs rancher-token
    B->>K: POST v3 tokens
    B->>D: POST workspaces n rancher-token
  end
  D->>A: conversation step - exec shell.sh start
  A->>A: claude-session reads queue file, claude starts
  loop every 3 s up to 120 s
    D->>A: exec firstMessageState
  end
  A->>A: hooks write state.json, transcript grows
  A->>D: Stop hook doorbell POST conversations refresh
  D-->>B: setup push conversation started
  B->>A: chat poll every 1.5 s via state-api
```

### (c) An agent finishing a turn: sidebar dot and rail stage

1. In the agent pod, claude's `Stop` hook runs `chat-hook.mjs`:
   - It writes `sessions/<id>.state.json` (event Stop) atomically.
   - It appends to `events.jsonl`.
   - It sends `POST /conversations/refresh` with a 1 s timeout (chat-hook.mjs:50-176).
2. **Dot (pipeline B, browser):**
   1. The state-api feed re-runs `sessions.sh states-all` every 2 s, with a 2.5 s cache, and pushes a `states` frame
      if the 5 s-bucketed text changed (state-api.mjs:945-1018).
   2. `pod-state.ts` keeps the frame. The dot only moves when `refreshAgents` next runs. That is gated at 15 s and
      triggered by the sidebar refresh (about 15 s) or the rail's `refreshStatus` (15 s, plus pushes).
   3. `sessionStates` lists the agent pod twice, then runs `activityBucket` (copy B), then takes the worst per
      workspace (workspace-status.ts:445-516). The result goes to `workspaceStatusStore.agents`, `knownStatus`, and
      the DevSidebar row (DevSidebar.vue:315-320).
   4. Latency is about 2-17 s with a rail open, and up to about 60 s without.
3. **Rail live tabs:** `refreshLive` runs every 15 s (`/states?project=` plus `/project-sessions`;
   WorkspaceRail.vue:3138).
4. **Stage (pipeline A, dev-api):**
   1. The doorbell runs `listingTick` immediately (single-flight). It execs `sessions.sh states-all`, then
      `conversationState` (copy A), then `foldOne` (`stops++`). It merge-patches CM `dev-conversations` on change.
      There is no `hubPublish` (server.mjs:6594-6800).
   2. The next status tick (at most 15 s later) runs `agentsByWorkspace` on the CM doc (server.mjs:11275).
   3. `deriveWorkspaceStatus` follows: `reviewWork` / `fixWork` use `agent`, then `reconcileRecord`.
   4. If the stage moved, `writeDerivedStages` writes the stage CM.
   5. Statuses changed, so it writes `statuses.json` and calls `hubPublish('/workspaces/status')`
      (server.mjs:11510-11548).
   6. The browser's `takeServer` updates `byName` (the stage). The rail also runs `refreshStatus(false)` on the push,
      which re-reads agents and conversations (WorkspaceRail.vue:1008).
   7. The stage CM watch then feeds automations (flow f).
5. **Focus:** `/conversations` is pumped every 5 s. It is never pushed, so Focus sees the new `stops` about 5 s after
   the CM write, and `awaitingAgent` releases the card (focus.ts:449-469).

```mermaid
sequenceDiagram
  autonumber
  participant C as claude in tmux
  participant H as chat-hook
  participant S as state-api
  participant D as dev-api
  participant K as apiserver
  participant B as Browser
  C->>H: Stop hook
  H->>H: write state.json and append events.jsonl
  H->>D: POST conversations refresh, 1 s timeout
  par pipeline B for the dot
    S->>S: feed tick 2 s runs sessions.sh states-all
    S-->>B: states frame when bucketed text changed
    Note over B: dot waits for refreshAgents, gate 15 s
    B->>K: list dev-agents pods twice
    B->>B: activityBucket copy B, worst per workspace
    B->>B: workspaceStatusStore agents, sidebar dot
  and pipeline A for the stage
    D->>K: list agent pod
    D->>C: exec sessions.sh states-all
    D->>D: conversationState copy A, foldOne stops
    D->>K: merge-patch dev-conversations CM, no publish
    Note over D: status tick within 15 s
    D->>D: agentsByWorkspace, deriveWorkspaceStatus
    D->>K: PUT dev-workspace-stages if stage moved
    D-->>B: push workspaces status
    B->>B: takeServer, rail stepper, rail refreshStatus
  end
  D-->>B: Focus gets conversations on next 5 s pump
```

### (d) A GitHub write (comment or review) and every place it shows

1. The PR tab or Focus submits. Agent findings that the person approved are posted as a review: `submitReview` calls
   `POST /github/write` with `{method: POST, path: /repos/o/r/pulls/n/reviews, body, item}` (github-store.ts:152-193;
   reviews.ts). Evidence goes up first through `POST /my-work/pr/n/upload` and the github-browser CDP
   (server.mjs:4514).
2. dev-api checks the allowlist (github-store.mjs:607-628) and calls `ghRestWrite` with the default
   (`DEV_SECRET_OWNER`) token, not the clicking person's token (server.mjs:5185-5262).
3. `writeEffect` and `ghWriteApply` overlay held ops on the item for up to 2 min until reads reflect them. Then:
   - `ghStoreTakePull`, then `rev++`, then `ghStoreChanged` (server.mjs:4982-4996).
   - It saves `.github-store/items/<key>.json`.
   - It pushes `/github/items`, `/github/items/o/r/n` and `/my-work/pr/n`.
   - It runs `workspaceMoved` and `kickStatusTick` (300 ms).
   - It schedules confirm reads at 3, 10 and 30 s.
4. The page PUTs `submitted_at` on each local comment (`/my-work/pr/n/comments/<id>`, which writes `comments.json`).
   The `/comments/revision` stat moves, and the hub's 2.5 s pump pushes it.
5. Where it shows:
   - **WorkspacePr:** the `watchGithubItem` push leads to `forgetPrDetail` and `GET /my-work/pr/n`
     (WorkspacePr.vue:248-252). The revision push leads to `GET /comments`.
   - **WorkspaceRail:** the item push leads to `forgetPrDetail` and a full `refreshEvidence` (branch exec, report,
     media, prDetail, issue) (WorkspaceRail.vue:2850-2873). The revision push does the same again.
   - **Stage:** the status tick reads `prDetail` from the store plus `refreshLocalInputs`, then `reviewWork` (submitted
     comments). The stage moves, the stage CM is written, and `/workspaces/status` is pushed. Sidebar row label and
     rail stepper update.
   - **Automations:** the stage CM watch produces a stage event (flow f). The next events poll (at most 3 min) sees
     the review in its own GraphQL snapshot and records `pr.*` events.
   - **MyWork:** shows it on its next 30 s direct GraphQL poll, and only for the visible section.
   - **Focus:** shows it only on the next `load()`.
   - **Other people's dashboards:** through the same store.

```mermaid
sequenceDiagram
  autonumber
  participant B as PR tab
  participant D as dev-api
  participant G as GitHub
  participant F as shared disk
  participant R as WorkspaceRail
  participant M as MyWork and Focus
  B->>D: POST my-work pr n upload evidence via CDP
  B->>D: POST github write, pulls n reviews
  D->>G: REST write with default token
  D->>D: ghWriteApply holds ops, rev plus one
  D->>F: save github-store item file
  D-->>B: push github items o r n
  D-->>R: push github items o r n
  D->>D: kickStatusTick 300 ms
  B->>D: PUT comments id submitted_at
  D->>F: write comments.json
  B->>D: GET my-work pr n, prDetail forgotten
  R->>D: GET my-work pr n, media, report
  R->>R: exec git log in workspace pod
  D->>D: status tick, reviewWork sees submitted
  D->>F: write statuses.json
  D-->>R: push workspaces status, stage moves
  loop confirm reads at 3, 10, 30 s
    D->>G: conditional GETs of PR parts
  end
  M->>G: MyWork direct GraphQL on next 30 s poll
  Note over M: Focus only on next load
```

### (e) A GitHub event, an automation run and a workspace request

1. The lease holder's `automationTick` runs every 5 s. Every 3 min, `pollGithubEvents` runs GraphQL searches for
   `assigned`, `requested`, `reviewed` and `authored`, plus the workspace items query, plus `nodes` details in batches
   of 25 (automation-events.mjs:24-30, 84-107; server.mjs:10671-10760). It diffs the result against
   `state.json.github.items` and produces events such as `pr.review_requested`. It also marks the store item
   `events-poll` and calls `workspaceMoved`.
2. `recordAutoEvents` appends to `events.jsonl` and evaluates each definition: the `dev-agent-*` CMs (10 s cache), with
   conditions run in a vm sandbox, for example `REVIEW_PR_CONDITION` (automation-scripts.mjs:86).
3. On a match, `newAutoRun` (runs/<name>.json) runs, then `startAutoRun` (server.mjs:10302-10378):
   - It writes `event.json`, `script`, `env` (with `TEAM` and `DEV_API`) and `run.sh` into the run dir.
   - It execs `setsid run.sh` in the agent pod as uid 1000.
4. The script (for example `REVIEW_PR_SCRIPT`, automation-scripts.mjs:50-84) calls
   `curl POST $DEV_API/workspaces?wait=480`. That is flow (b), with a `once` key for review-again.
   - dev-api's `callerOf` resolves the agent pod IP, which is not in a `dev-<ws>` namespace, so the owner is empty and
     the new Installation inherits the most recent Installation's owner (server.mjs:12404).
5. The script prints the note and writes `exit`. `settleAutoRuns` reads the exit file and sets the run state
   (server.mjs:10443-10512).
6. RunLog watches `/automations/runs/<id>` (2 s pump) and EventsTab watches `/automations/events` (3 s pump).
7. A legacy path also exists. Review runs (`kind: review`, `state: requested`) are started by `startWaitingReviews`
   (server.mjs:13827). Browser tabs still poll `/automations/claims` for `needsDashboard` runs, which nothing creates.

```mermaid
sequenceDiagram
  autonumber
  participant T as automationTick
  participant G as GitHub GraphQL
  participant F as shared disk
  participant K as apiserver
  participant A as agent pod
  participant D as dev-api workspace service
  participant B as Automations page
  T->>G: every 3 min - 4 searches, workspace items, nodes
  T->>F: diff with state.json github items
  T->>F: append events.jsonl
  T->>K: list dev-agent CMs, 10 s cache
  T->>T: evaluate conditions in vm
  T->>F: new run record and run dir
  T->>K: list agent pod
  T->>A: exec setsid run.sh as uid 1000
  A->>D: curl POST workspaces wait 480
  D->>D: workspaceRequest - flow b, once key
  D-->>A: answer with note after setup settles
  A->>F: write output.log and exit
  T->>F: settleAutoRuns reads exit, run done
  T-->>B: runs and events pumps 2 s and 3 s
```

### (f) A stage change

1. Inputs to the stage:
   - the GitHub store item (via `prDetail` and `stageInputs`);
   - local review files (`comments.json` `submitted_at`, `run.json`);
   - agent state (the conversation CM);
   - `coded` (git reflog on disk);
   - for fixes, the linked PR (GraphQL every 15 min);
   - the stored record, including `manual` and `hard` (server.mjs:11460-11549).
2. **Automatic.** The status tick runs `deriveWorkspaceStatus`, then `reconcileRecord`, applying the trust rules (a
   hard fact wins, a soft guess never undoes, a manual choice holds until a hard fact; stage-derive.mjs). Then:
   1. `writeDerivedStages` GETs and PUTs CM `dev-workspace-stages`. It retries 409s 3 times and skips a record whose
      `at` changed under it.
   2. `wsStatus.stored` is updated.
   3. If any status changed, it writes `statuses.json` and pushes `/workspaces/status`.
   4. The browser `takeServer` updates the sidebar row, rail stepper, MyWork and Focus (through `workspaceStatuses`).
3. **Manual.** The rail `chooseStage` calls `setManualStage` (stages.ts:223). The browser does a read-merge-PUT of the
   same CM. Then `refreshStatus(true)` sends `POST /workspaces/<n>/status/refresh`, which runs `workspaceMoved` and the
   status tick, which pushes. dev-api's CM watch also sees the write (WorkspaceRail.vue:1565-1588).
4. **Fallback.** If `serverRefresh` fails, or dev-api predates `/workspaces/status`, the browser derives
   (`reviewWork` / `fixWork` with its own GitHub reads) and writes the CM itself (workspace-status.ts:599-690). Jira bug
   workspaces never get a stored stage: they live only in the tab (workspace-status.ts:637-662;
   server.mjs:11362-11365).
5. **Automations.** `watchStageStore` holds a k8s watch on the CM in every process (server.mjs:10812). It sets
   `auto.stageFeed.pending` and kicks `automationTick`. Then `takeStages` runs `stageEvents` (diff against
   `state.json.stages`), then `recordAutoEvents`, which may start a run, for example a feedback script that sends
   `POST /workspaces/<ws>/address-feedback`. That leads back to flow (b) and (e).

```mermaid
sequenceDiagram
  autonumber
  participant D as dev-api status tick
  participant K as stages ConfigMap
  participant W as stage watch and automations
  participant B as Browser stores
  participant R as Rail stage picker
  D->>D: derive from store item, local files, agent, coded
  D->>D: reconcileRecord trust rules
  D->>K: GET and PUT stages.json, retry on 409
  D-->>B: push workspaces status
  B->>B: takeServer updates rows, rail, MyWork, Focus
  K-->>W: watch event in every process
  W->>W: takeStages, stageEvents diff, recordAutoEvents
  W->>W: maybe start a run, see flow e
  R->>K: browser read-merge-PUT manual stage
  R->>D: POST workspaces n status refresh
  D-->>B: push workspaces status
```

---

## 5. Diagrams

### (i) System and storage map

```mermaid
flowchart LR
  subgraph BR["Browser tab"]
    VS["Vue stores: statuses, agents, github items, setups, strata, cards"]
    BC["module caches: prDetail 25s, secrets 30s, stages 60s"]
    WEB["sessionStorage and localStorage"]
    EVC["events.ts hub client"]
    PSC["pod-state.ts feed client"]
  end
  subgraph RA["local apiserver via Rancher"]
    CMS["ConfigMaps: registrar, stages, conversations, prefs, focus, cards, agent defs, skills"]
    SEC["Secrets: dev-secrets per person, claude credentials"]
    CRD["AppInstances, Apps, Fleet Bundles"]
    K8S["Namespaces, Deployments, Pods, tool namespaces"]
  end
  subgraph DA["dev-api pod"]
    MEM["memory: ghStore, wsStatus, wsSetup, auto, hub watches"]
    LOOP["loops: registrar 15s, status 15s, store 5s, automations 5s, listing 30s"]
  end
  DISK[("dev-workspaces disk: setups, github-store, automations, artifacts, strata db, trees")]
  subgraph AP["agent pod"]
    TMUX["claude in tmux"]
    SESS["sessions dir: state.json, events, queue, panes, transcripts"]
    SAPI["state-api port 8111"]
    RST["registrar-state.sh"]
  end
  WSP["workspace pods: checkout, dev-shell"]
  TOOL["tool pods: dev-server, storybook, rancher, firefox"]
  subgraph EXT["external"]
    GH["GitHub REST and GraphQL"]
    JI["Jira and Confluence"]
    AN["Anthropic"]
    CDP["github-browser CDP"]
  end

  VS -->|"Steve GETs per sidebar refresh about 15s, 30 dev-terminal CMs"| CMS
  VS -->|"pod lists per agent read"| K8S
  VS -->|"browser render and finalizer release"| CRD
  VS -->|"prefs, stages, agent defs PUT"| CMS
  VS -->|"GH_TOKEN read 30s"| SEC
  VS -->|"GraphQL myWork 30s, setIssueStatus"| GH
  VS -->|"POST workspaces, github write, comments"| MEM
  MEM -->|"push: status, setup, github items"| EVC
  MEM -->|"pump: registrar 5s, conversations 5s, tools 10s"| EVC
  EVC --> VS
  PSC -->|"pods proxy SSE tick 2s, chat 1.5s"| SAPI
  SAPI --> PSC
  PSC --> VS
  VS -->|"pods exec: send keys, queue, fork"| TMUX
  VS -->|"pods exec: git log, diff, branches"| WSP
  LOOP -->|"feed 60s ETag, clock 20s, revalidate 10m, poll 3m"| GH
  LOOP -->|"on demand, no cache"| JI
  LOOP -->|"writes registrar 15s, stages, conversations"| CMS
  LOOP -->|"lists installations about 30 per min"| CRD
  LOOP -->|"exec states-all 30s plus doorbell"| SESS
  LOOP -->|"exec sessions new, queue, shell start"| TMUX
  LOOP -->|"exec prepare scripts"| WSP
  LOOP -->|"render, lease, reap 60s"| TOOL
  LOOP -->|"reads and writes files"| DISK
  LOOP -->|"secret LIST per token miss"| SEC
  MEM -->|"evidence upload"| CDP
  CMS -->|"stage CM watch"| LOOP
  TMUX -->|"hooks write"| SESS
  TMUX -->|"doorbell POST conversations refresh"| MEM
  TMUX -->|"automation curl POST workspaces"| MEM
  SAPI -->|"spawns sessions.sh"| SESS
  TMUX -->|"claude API"| AN
  RST -->|"downstream state CM every 15s"| CMS
  WSP -->|"checkout and artifacts"| DISK
  TMUX -->|"edits trees"| DISK
```

### (ii) Entity relationships

```mermaid
erDiagram
  PERSON ||--|| SECRET_STORE : owns
  PERSON ||--|| PREFS : owns
  PERSON ||--o{ WORKSPACE : "owner label"
  WORKSPACE ||--|| NAMESPACE : "dev-ws"
  WORKSPACE ||--o| SETUP_RECORD : "carried by"
  WORKSPACE ||--o| REGISTRAR_ROW : "projected as"
  WORKSPACE ||--o| STATUS : "derived as"
  WORKSPACE ||--o| STAGE_RECORD : "stored stage"
  WORKSPACE ||--o{ CONVERSATION : hosts
  WORKSPACE ||--o{ TOOL_LEASE : leases
  WORKSPACE ||--o{ SHARE : publishes
  WORKSPACE ||--o{ ARTIFACT : records
  WORKSPACE }o--o| GITHUB_ITEM : "is about"
  WORKSPACE }o--o| JIRA_TICKET : "is about"
  SETUP_RECORD ||--o{ CONVERSATION : starts
  CONVERSATION ||--|| HOOK_STATE : reports
  CONVERSATION ||--o| TRANSCRIPT : writes
  CONVERSATION ||--o| QUEUE_FILE : "first message"
  CONVERSATION ||--o| SNAPSHOT_ITEM : "watched as"
  GITHUB_ITEM ||--o{ REVIEW_COMMENT : "pending findings"
  GITHUB_ITEM ||--o{ REPLY_DRAFT : drafts
  GITHUB_ITEM ||--o| REVIEW_RUN : "review progress"
  JIRA_TICKET ||--o| JIRA_PROPOSAL : triage
  AUTOMATION_DEF ||--o{ AUTOMATION_RUN : runs
  AUTOMATION_EVENT }o--o{ AUTOMATION_RUN : triggers
  AUTOMATION_RUN }o--o| WORKSPACE : requests
  AUTOMATION_RUN }o--o| CONVERSATION : starts
  ONCE_KEY }o--|| CONVERSATION : "sent to"
  PREFS ||--o{ FOCUS_DECK_ENTRY : "pins, snoozes, awaiting"
  FOCUS_CARD ||--o{ FOCUS_DECK_ENTRY : renders
  RANCHER ||--o{ SHARE : hosts

  WORKSPACE {
    string name PK
    string repo
    string role
    string owner
    string cluster
  }
  SETUP_RECORD {
    string name PK
    string step
    string state
    string needs
    int rev
  }
  STATUS {
    string name PK
    string stage
    string label
    int pr
    string agent
  }
  STAGE_RECORD {
    string name PK
    string stage
    bool manual
    bool hard
    int round
    string at
  }
  CONVERSATION {
    string id PK
    string workspace FK
    string title
    string cli
  }
  HOOK_STATE {
    string id PK
    string event
    string at
    string transcript
  }
  SNAPSHOT_ITEM {
    string id PK
    string state
    int stops
    int asks
    string bornAt
  }
  GITHUB_ITEM {
    string key PK
    string kind
    int rev
    string hash
  }
  REVIEW_COMMENT {
    string id PK
    int pr FK
    string status
    string submitted_at
  }
  REVIEW_RUN {
    int pr PK
    string project
    string state
  }
  AUTOMATION_DEF {
    string name PK
    bool enabled
    string action
  }
  AUTOMATION_EVENT {
    string id PK
    string source
    string name
    string subject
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
  PREFS {
    string owner PK
    string defaultRancher
    string cli
  }
```

### (iii) Sequence diagrams

These appear with each flow in section 4: (a) dashboard load, (b) workspace creation, (c) agent turn, (d) GitHub
write, (e) automation, (f) stage change.

### (iv) Agent-state pipelines (supplementary)

```mermaid
flowchart LR
  HK["chat-hook writes state.json"] --> SS["sessions.sh states-all"]
  TR["transcript mtime"] --> SS
  SS -->|"spawned every 2.5s while watched"| SA["state-api feed"]
  SS -->|"exec 30s plus doorbell"| LT["dev-api listingTick"]
  SA -->|"pods proxy SSE"| PB["browser activityBucket copy B"]
  PB --> DOT["sidebar dot, rail tabs, drawer"]
  LT --> CA["conversationState copy A"]
  CA -->|"merge-patch on change"| CM["dev-conversations CM"]
  CM -->|"pump 5s, no push"| FO["Focus deck"]
  CM --> ST["status tick, stage derivation"]
  CM --> AR["settleAutoRuns copy D"]
  ST -->|"push, agent field dropped by browser"| ROW["sidebar row stage"]
  CH["chat poll 1.5s"] --> CC["deriveState copy C"]
```

---

## 6. Pressure points

These are the structural facts a refinement has to address. Each is cited in the sections above.

1. **The same fact derived twice:**

   | Fact | Copies |
   |---|---|
   | Stage | dev-api and the browser both write `dev-workspace-stages` |
   | Agent state | 4 implementations (A/B/C/D); dot and stage use different ones |
   | Workspace list | 4 or more lists of the same thing |
   | Personal GitHub queue | browser direct and dev-api poll |
   | PR | store, events-poll snapshot, uncached route reads, browser direct |

2. **Pushes that trigger re-reads instead of carrying data:**
   - Every `/registrar` frame becomes a full sidebar sweep.
   - Every `/github/items` push becomes `GET /my-work/pr/n`.
   - `/comments/revision` becomes a GET of the list.
   - `/workspaces/status` becomes the rail re-reading agents and conversations.
3. **Facts dev-api has but does not push:**
   - conversations
   - comments
   - review-run
   - tools
   - focus config
   - Strata
   - the Jira queue
4. **Unconditional rewrites that defeat change detection:** the registrar `at` every 15 s; `status-inputs.json`
   every 15 s; `lease.json` every 5 s.
5. **Uncached hot reads:**
   - `dev-agents` pod list: twice per browser read, and before every dev-api exec.
   - `dev-<ws>` pod list before every exec.
   - prefs.
   - `listRanchers` / `listClusters`.
   - per-workspace `dev-terminal` GETs.
   - secret store LIST.
6. **Identity is inconsistent:**
   - Browser GitHub reads use the person's token, while writes and every dev-api read use the default owner's token.
   - Jira and Confluence caches are global.
   - Focus config, Strata and the team are cluster-global.
   - Review files are keyed by PR number without the repo.
7. **Reconciliation runs from the browser:**
   - `reconcileUnrendered`
   - `releaseTerminating`
   - `ensureWorkspaceScripts` / RBAC
   - `refreshWorkspaceApis`
   - `autoStopIdle` (per tab)
   - `tickAgents` (dead in practice)
   - state-api bootstrap

---

## 7. Conflicts between the extracts, resolved against source

1. **Hub heartbeat.** One extract gave 12.5 s and another 25 s. Both are right: `PING_MS = 25_000`, and a `{"beat":1}`
   frame is sent every `PING_MS / 2` = 12.5 s (server.mjs:9505, 9719, 9849).
2. **dev-api base URL copies.** Grep finds 9 sites: github-store.ts:22, events.ts:56, previews.ts:179, reviews.ts:47,
   workspace-service.ts:21, conversations.ts:148, ranchers.ts:536, api.ts:1484, api.ts:3120 (plus `PROXIED_API`
   api.ts:432). api.ts:3120 uses the current cluster's `BASE`, not `local`.
3. **"Refresh 5 s" for conversations.** The listing is every 30 s plus doorbells (server.mjs:14351-14359). The 5 s
   figure is only the hub pump (server.mjs:9476). The comment at server.mjs:14353-14356 still describes a 5 s disk
   refresh that was removed (server.mjs:6294-6305).
4. **Browser stage writes.**
   - With a current dev-api, the review and fix paths call `serverRefresh` first, and only derive and
     `reconcileStage` in the browser if that POST fails (workspace-status.ts:599-610). The writes at lines 801 and 917
     run only when `!server`.
   - Manual stages are always written by the browser (stages.ts:223-250).
   - Jira bug stages are never stored. dev-api returns `null` for them (server.mjs:11362-11365); the browser computes
     them with no `reconcileStage` (workspace-status.ts:637-662).
5. **Sidebar cadence.** The sidebar refreshes about every 15 s, not every 60 s. `NOT_NEWS` is only
   `ageMs`, `watchedAt` and `checkedAt` (dev-api/news.mjs:28), and the registrar is written with a fresh `at` every
   15 s (server.mjs:9122). Each frame triggers `refresh()` (DevSidebar.vue:498), and the 60 s timer adds one more
   (DevSidebar.vue:71, 521).
6. **Automation claims.** dev-api starts review runs itself (`startWaitingReviews`, server.mjs:13827). No code sets
   `needsDashboard: true`, so `/automations/claims` (server.mjs:10385) always answers empty. The browser `tickAgents`
   still asks every 20 s or more (agent-defs.ts:331-345).
7. **Agent field in statuses.** dev-api includes `agent` in each status, and its changes do trigger pushes
   (server.mjs:11500-11546). The browser's `fromServer` omits it (workspace-status.ts:537-553), and the dot comes only
   from the browser pipeline.
8. **Workspace owner.** For calls the browser or the agent pod makes, `callerOf` resolves to no owner, and
   `wsMakeInstallation` copies the owner of the most recent Installation (server.mjs:12404). It is not "none".
