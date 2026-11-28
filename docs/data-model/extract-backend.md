# dev-api: the backend's data model, as built

Source: `/tmp/claude-1000/dx-model/pkg/dev-extension/dev-api/` (snapshot). All `file:line` below are relative to that
directory unless prefixed with `../` (package root). `server.mjs` is 14,390 lines; it imports the dev-api modules
`github-store.mjs`, `housekeeping.mjs`, `automation-events.mjs`, `automation-rules.mjs`, `workspace-setup.mjs`,
`strata-*.mjs`, `confluence.mjs`, `rancher-images.mjs`, `branch-state.mjs`, `news.mjs`, `ranges.mjs`, `ws-frame.mjs`
and the shared root modules `../stage-derive.mjs`, `../conversation-id.mjs`, `../conversation-pick.mjs`,
`../workspace-provision.mjs`, `../render-core.mjs`, `../review-prompt.mjs`, `../pane-send.mjs`,
`../automation-scripts.mjs`, `../vpn-pod.mjs`, `../tool-limits.mjs`, `../artifact-subjects.mjs` (server.mjs:15-74).

## 0. Process model in one paragraph

One Node process, Deployment `dev-api` in `dev-system`, port 8080, replicas 1 with the default RollingUpdate surge
(so two processes overlap for seconds on every publish; server.mjs:6498-6508). It talks to the apiserver as its own
service account (`k8s()`, server.mjs:108; token from the SA file, :79). The browser reaches it only through the
apiserver's service proxy (`/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy`, ../events.ts:56);
agents reach it in-cluster at `http://dev-api.dev-system.svc:8080` (`DEV_API_FOR_PODS`, server.mjs:12005). Caller
identity is inferred from the TCP source IP -> pod -> `dev-<ws>` namespace -> Installation label
`dev.rancher.io/owner` (`callerOf`, server.mjs:393-430, 60 s memo); browser calls arrive from the apiserver and are
"nobody" (owner ''). A file lease (`/dev-workspaces/.automations/lease.json`, 45 s, rewritten every 5 s;
`autoLease` server.mjs:10084) elects which process runs the GitHub store, status derivation, setups, deletes,
automations and Strata backup; the other loops (registrar, teardown, tool reaper, conversation listing,
housekeeping, rest-idle, stage-store watch) run in every process.

---

## 1. Routes, grouped by domain

144 entries in the `routes` table (server.mjs:7359-8650) plus 10 special paths handled before the table in the
`http.createServer` handler (server.mjs:13854-14146) and one upgrade path (server.mjs:14157-14167). Every table GET is
also reachable as a watch topic via `runGet` (server.mjs:9530) if it matches `WATCHABLE` (section 4).

Legend: CM = ConfigMap in dev-system unless stated; WS = `/dev-workspaces` hostPath (`WORKSPACES_ROOT`,
server.mjs:1819); AG = agent pod's /workspace mounted read-only at `/agent-workspace` (`AGENT_ROOT`, :1815).

### 1.1 Health, system, identity

| Method | Path | Reads | Writes | Line |
|---|---|---|---|---|
| GET | `/` | nothing (`{api:'ok'}`; readiness probe) | - | 7373 |
| GET | `/system/stats` | `/proc/meminfo`, spawns `df -B1 /dev-workspaces` | - | 7410 |
| GET | `/system/usage` | memo `planUsage`; if >5 min old, exec `node /seed/plan-usage.mjs` in agent pod (reads Anthropic usage there) | `planUsage` | 7448, 14207-14241 |
| GET | `/whoami` | request headers; SelfSubjectReview with caller's bearer; lists secret stores; `callerOf` | - | 7535 |
| GET | `/openapi.json` | static `OPENAPI` object (server.mjs:2331-3796) | - | 7580 |
| GET | `/housekeeping` | `lastHousekeeping`, write-access check on WS | - | 7741 |

### 1.2 Conversations (agent pod)

| Method | Path | Reads | Writes | Line |
|---|---|---|---|---|
| GET | `/conversations?workspace=&state=` | CM `dev-conversations` key `conversations.json` (2 s memo) + in-memory `watch`/`agentSeen` freshness | - | 7461, 7068 |
| GET | `/conversations/{id}` | same doc, one item | - | 7462 |
| GET | `/conversations/{id}/events?limit=` | AG `sessions/<id>.events.jsonl` (file) | - | 7473, 6870 |
| POST | `/conversations/refresh` | runs `listingTick()` now (exec `sessions.sh states-all`) | CM `dev-conversations` | 7480 |

### 1.3 Skills, seed, prompts, Focus, cards

| Method | Path | Reads | Writes | Line |
|---|---|---|---|---|
| GET | `/templates` | `appsplus.io/v1alpha1/apps` list | - | 7485, 5590 |
| GET | `/agent-seed` | baked seed `/seed/seed.json.gz.b64`; ai-skills-priv tarball (cached, see 5.1); CM `dev-skills` overrides | - | 7489, 2111 |
| GET | `/agent-seed/version` | `seedVersion()` = fnv(baked) + repo sha + `dev-skills` resourceVersion | - | 7490, 2126 |
| GET | `/skills` | same three sources | - | 7491 |
| GET/PUT | `/skills/{name}` | seed + overrides | CM `dev-skills` key `skill__<n>`/`file__<n>__<path>`; optionally GitHub `PUT /repos/octo-org/skills/contents/...` (commit) then re-pulls tarball | 7585-7586, 4019, 3986 |
| POST | `/skills/{name}/reset` | - | removes override key in `dev-skills` | 7587 |
| GET | `/prompts` | CM `dev-skills` keys `prompt__*` | - | 7492, 3924 |
| PUT/DELETE | `/prompts/{key}` | - | CM `dev-skills` `prompt__<key>` | 7495, 7505, 3948 |
| GET/PUT | `/focus` | CM `dev-focus` keys `cards.json, weights.json, tasks.json, repos.json, without.json` (+resourceVersion) | same CM | 7520-7521, 2222, 2267 |
| GET | `/focus/cards` | CMs labelled `dev.rancher.io/kind=focus-card` (`dev-card-<id>`, key `card.js`) | - | 7581, 3824 |
| GET/PUT/DELETE | `/focus/cards/{id}` | CM `dev-card-<id>` | create/patch/delete that CM | 7582-7584 |

### 1.4 GitHub store and PR "my-work" (the harness API the skills call)

| Method | Path | Reads | Writes | Line |
|---|---|---|---|---|
| GET | `/github/items` | in-memory `ghStore.items` (wanted ones), one summary line each | marks list rev | 7901, 5317 |
| GET | `/github/items/{owner}/{name}/{n}` | `ghStoreDetail` (held; reads through when no holder or >30 s) | sets `viewedUntil` (+30 min) | 7902, 5140 |
| GET | `/github/status` | store loop state, rate limits | - | 7903, 5346 |
| POST | `/github/write` | GitHub write on the allowlist `GITHUB_WRITES` (github-store.mjs:607-628) or GraphQL mark-ready; then `ghWriteApply` | store item (held ops), file `.github-store/items/<key>.json`, push | 7906, 5262 |
| POST | `/github/refresh` `{items:[{repo,number}]}` (<=20) | re-reads each item now | store | 7907, 5295 |
| GET | `/github/session` | github-browser CDP `/json/version`, page probe | - | 7920, 4233 |
| GET | `/my-work/pr/{n}?repo=` | store detail (`prDetail`) + WS `.artifacts/pr-<n>/review/{comments,replies,run}.json` + `githubViewer()` | `viewedUntil` | 7895, 5387 |
| GET/POST | `/my-work/pr/{n}/comments` | WS `.artifacts/pr-<n>/review/comments.json` | same file + symlink `<ws>/artifacts/review/comments.json` | 7921, 7945, 1723 |
| GET | `/my-work/pr/{n}/comments/revision` | stat of comments.json (mtime,size) | - | 7934 |
| PUT/DELETE | `/my-work/pr/{n}/comments/{id}` | comments.json | comments.json | 7977, 8010 |
| GET | `/my-work/pr/{n}/threads` | GraphQL `reviewThreads(first:100)` live, no cache | - | 8017, 1774 |
| POST | `/my-work/pr/{n}/reply-draft` | threads (GraphQL) if only threadId given | WS `.../review/replies.json` | 8018 |
| GET/PUT/DELETE | `/my-work/pr/{n}/reply-drafts[/{id}]` | replies.json | replies.json | 8051-8067 |
| GET | `/my-work/pr/{n}/file?path=&ref=` | GitHub `contents` raw, no cache | - | 8075 |
| GET | `/my-work/pr/{n}/commits-diff?shas=` | GitHub `pulls/{n}/commits`, `pulls/{n}`, `compare` or per-commit `commits/{sha}`; no cache | - | 8096 |
| GET/POST | `/my-work/pr/{n}/review-run` | WS `.artifacts/pr-<n>/review/run.json` | run.json; `reviewProjects` map | 8547, 8554 |
| POST | `/my-work/pr/{n}/review?title=&start=` | `workspaceRequest(reviewRequest)` (single-flight per repo#n) | everything POST /workspaces writes | 8586, 13501-13545 |
| POST | `/my-work/pr/{n}/review-again?head=` | same, with `once` key `review-again:<repo>#<n>@<head>` | + WS `.workspace-once.json` | 8593 |
| POST | `/workspaces/{ws}/address-feedback?pr=` | same, `create:false`, template `address-feedback` | setup etc. | 8577 |
| GET | `/my-work/pr/{n}/ci` | GitHub `pulls/{n}` + `check-runs` + `status` (no ETag, not from store) | - | 8600, 1500 |
| GET | `/my-work/pr/{n}/ci/{check}` / `.../log` | `check-runs/{id}`, `annotations`, Actions job log tail (ranged GET) | - | 8601-8602, 1537, 1580, 1357 |
| POST | `/my-work/pr/{n}/upload` `{path}` | file from AG/WS artifacts | uploads via github-browser CDP (GitHub user-attachments); `uploadCache` | 7603, 4514 |
| GET (raw) | `/my-work/pr/{n}/artifact?path=` | file bytes from AG/WS, ranged | - | 13873 |
| GET (raw) | `/my-work/gh-asset?url=[&meta=1]` | GitHub attachment fetched direct, else through github-browser CDP; `assetCache` 10 min | - | 14076, 4417 |
| GET | `/my-work/dependabot` | GraphQL open dependabot PRs + REST `dependabot/alerts` | - | 8603, 5479 |
| GET | `/my-work/dependabot/pr/{n}/review-context` | REST pulls/{n}, files, check-runs, status | - | 8604, 5543 |
| GET/PUT/DELETE | `/my-work/dependabot/reviews[/{n}]` | WS `.artifacts/.dependabot/reviews.json` | same | 8605-8614 |

### 1.5 Jira and Confluence

| Method | Path | Reads | Writes | Line |
|---|---|---|---|---|
| GET/PUT/POST | `/jira/rest/...` (raw passthrough) | jira.example.com with JIRA_TOKEN | Jira | 13997 |
| GET (raw) | `/jira-attachment/{id}` | Jira attachment meta + bytes | - | 14049 |
| GET | `/my-work/jira/{KEY}/detail` | Jira issue (fields incl. comments, attachments) | - | 8150 |
| GET | `/my-work/jira/{KEY}/options` | Jira editmeta, transitions, assignable users, resolutions, link types (5 calls) | - | 8195 |
| POST/GET/PUT | `/my-work/jira/{KEY}/recommendation` | Jira status; WS `.artifacts/jira-<KEY>/recommendation.json` | recommendation.json | 8224, 8272, 8359 |
| POST | `.../recommendation/github`, `.../recommendation/dismiss` | recommendation.json | recommendation.json | 8325, 8380 |
| POST | `/my-work/jira/{KEY}/apply` | Jira transitions | Jira (transition, fields, comment, assignee); recommendation.json; WS `.artifacts/.jira/changes.json` | 8400 |
| POST | `/my-work/jira/{KEY}/attach` | artifact file | Jira attachment upload; changes.json | 8480, 1166 |
| GET/POST | `/my-work/jira/{KEY}/run/{action}` | WS `.artifacts/jira-<KEY>/run-<action>.json` | same | 8489, 8498 |
| GET/DELETE | `/my-work/jira/changes?days=` | WS `.artifacts/.jira/changes.json` (cap 2000) | same | 8530, 8539, 1006 |
| GET | `/confluence/search?q=&space=&cql=` | confluence.example.com search | - | 7891, 589 |
| GET | `/confluence/pages/{id}` | content with body.view | - | 7892 |
| GET (raw) | `/confluence/rest/...` | passthrough GET | - | 14015 |

### 1.6 Workspaces (the one service), setups, registrar, statuses

| Method | Path | Reads | Writes | Line |
|---|---|---|---|---|
| GET | `/workspaces` | AppInstances with `dev.rancher.io/workspace` label (live list) | - | 7746 |
| GET | `/workspaces/coded?names=` | WS `<ws>/dashboard/.git/HEAD` + reflog (branch-state.mjs) | - | 7379 |
| GET | `/registrar` | CM `dev-workspaces` key `workspaces.json` (projection written by `reconcileRegistrar`) | - | 7739 |
| POST | `/workspaces?wait=` | AppInstances, WS dirs, `.workspace-once.json`, agent pod (sessions.sh list/ids/has-session) | AppInstance (create, owner label), WS `.workspace-setup/<n>.json`, agent pod `.queue/<id>`, `.workspace-once.json`, maybe `run.json` | 7773, 13035 |
| GET | `/workspaces/setup`, `/workspaces/{n}/setup` | in-memory `wsSetup.records` (re-read from WS on mtime) | - | 7774, 7779 |
| POST | `/workspaces/{n}/setup/retry` | setup record | record; kicks run | 7785 |
| POST | `/workspaces/{n}/rancher-token` | refuses callers from a workspace pod | in-memory `wsSetup.tokens` (10 min) | 7805 |
| POST | `/workspaces/{n}/prepare?force=1` | instance, pod, seed version | runs prepare scripts in workspace pod (exec) | 7829, 13189 |
| POST | `/workspaces/{n}/running` | Deployment | Deployment replicas 0/1 | 7831, 13213 |
| PUT | `/workspaces/{n}/role` | - | AppInstance label `dev.rancher.io/role` | 7833, 13202 |
| DELETE | `/workspaces/{n}?tree=1` | instance, ns, WS dir, agent pod ids | ends conversations (exec), stops tools, deletes instance (adds `appsplus.io/cleanup` finalizer first), preview/storybook instances, creds RoleBinding, ns; `.workspace-deleting.json`; tree removal via agent pod exec | 7840, 13393 |
| GET | `/workspaces/status` | in-memory `wsStatus.statuses` (non-holder: WS `.automations/statuses.json` by mtime) | - | 7702 |
| POST | `/workspaces/{n}/status/refresh` | runs `workspaceStatusTick` until done (<=20 s) | statuses, stage CM | 7707, 11551 |
| GET | `/share/{ws}/{name}.tar.gz?base=` (raw) | WS `<ws>/share/<name>/`, `<ws>/.share/<name>.status`; spawns `tar -czf -` | - | 13896 |
| GET | `/workspace/[set/]{ws}/media[?groups|dir|media]` (raw) | WS `<ws>/artifacts` or `.artifacts/<ws>`; `artifactGroupCache` 5 s | - | 13962 |
| GET | `/workspace/[set/]{ws}/media/file?path=` (raw) | file bytes, ranged | - | 14105 |

### 1.7 Tools (leased pods), rancher-master, Rancher versions

| Method | Path | Reads | Writes | Line |
|---|---|---|---|---|
| GET | `/tools` | namespaces labelled `dev.rancher.io/tool`; per tool `podTool` (ns, deploy, svc, pods) | - | 7846 |
| GET | `/tools/{ws}` | 6 kinds x `toolState` (4 pod tools x 1-4 k8s GETs, browser = DNS lookup, rancher-master = CM + HTTP to its host + GitHub commit lookups) | - | 7863, 5981 |
| GET | `/tools/{ws}/{kind}` / `.../logs?tail=` | same / pod log | - | 7882, 7885 |
| POST | `/tools/{ws}/{kind}` | AppInstance, App (`lte-dev-server|lte-storybook|lte-rancher|lte-firefox`) | renders + applies Namespace/CM/Secret/Service/Deployment, lease annotations | 7883, 5991, 6065 |
| POST | `/tools/{ws}/{kind}/renew` | - | ns annotations `dev.rancher.io/lease-expires`, `lease-minutes` | 7884 |
| DELETE | `/tools/{ws}/{kind}` | - | deletes tool namespace | 7886 |
| GET/PUT/DELETE | `/rancher-master` | CM `dev-rancher-master` key `state`; `https://<host>/.rancher-master.json`; GitHub `rancher/dashboard/commits/<sha>` (memo forever) | CM | 7864-7877, 5790 |
| GET | `/rancher/versions?registry=` | charts.optimus.rancher.io index.yaml (x2) or registry.rancher.com tags; 10 min cache | - | 7889, 623 |
| GET | `/rancher/image?registry=&tag=` | registry v2 manifest HEAD | - | 7890, 646 |

### 1.8 Automations

| Method | Path | Reads | Writes | Line |
|---|---|---|---|---|
| GET | `/automations/events[?...]` | in-memory `auto.events` (from WS `.automations/events.jsonl`) | - | 7633 |
| GET | `/automations/events/{id}` | same | - | 7634 |
| POST | `/automations/events/poll` | runs `pollGithubEvents(true)` if holder | events, state.json | 7646 |
| PUT | `/automations/mutes` / GET,PUT `/automations/team` | `.automations/state.json` | same | 7657, 7681, 7686 |
| GET | `/automations/status` | `auto.state.status` | - | 7699 |
| GET | `/automations/{name}/runs` | WS `.automations/runs/<name>.json`, else legacy CM `dev-agent-runs-<name>` | - | 7714 |
| GET | `/agents/{name}/runs` | same file, no CM fallback | - | 7626 |
| POST | `/automations/{name}/run`; `/agents/{name}/trigger` | CMs `dev-agent-<name>` (labelled `dev.rancher.io/kind=agent`) | new run record; run dir; agent pod exec | 7720, 7621, 11043 |
| DELETE | `/automations/{name}/runs` | - | rm run dirs + runs file | 7721 |
| GET | `/automations/runs/{id}` | run record + run dir tail (`output.log` <=256 KiB) | - | 7708 |
| POST | `/automations/runs/{id}/stop` | - | agent pod exec (kill) | 7709 |
| GET | `/automations/claims`; POST `.../claim`, `.../report` | runs with `needsDashboard` | run records | 7711-7713 |

### 1.9 VPN, Strata, event channel

| Method | Path | Reads | Writes | Line |
|---|---|---|---|---|
| GET | `/vpn` | CM `dev-vpn-state` key `vpn.json`; secret store keys VPN_* (30 s memo); VPN pod `GET /status`; Deployment | - | 7670, 13731 |
| POST | `/vpn/request?wait=` | - | `asks[]` in `dev-vpn-state`; applies VPN pod objects | 7671, 13755 |
| POST | `/vpn/login`, `/vpn/logout`, `/vpn/dismiss` | secrets | VPN pod control; `dev-vpn-state` | 7672-7674 |
| * | `/strata/notes`, `/labels`, `/line-labels`, `/images`, `/search` (21 routes) `?store=test` | SQLite `WS/.strata/strata.db` (or `strata-test.db`) | same | 8624-8649 |
| GET (raw) | `/strata/images/{id}[/thumbnail]` | SQLite blob, `max-age=1y immutable` | - | 14025 |
| GET/POST | `/strata/backup` | `WS/.strata/backup.json` | runs backup to GitHub | 8643-8644 |
| GET | `/events/stream?sub=...` (SSE) | hub | - | 13865, 9676 |
| UPGRADE | `/events` (WebSocket) | hub | - | 14157, 9772 |

---

## 2. Stores

### 2.1 In-memory (per process; lost on restart unless noted)

| Name | Shape / key fields | Written by | Read by | Freshness | Line |
|---|---|---|---|---|---|
| `ghStore.items` | `Map<'owner/name#n', item>`; item = `{key, repo, number, kind:'pr'|'issue', rev, hash, detail, parts:{meta,files,comments,discussion,reviews,commits,checkRuns,statuses: {path,etag,value}}, pending, issueRead, readAt, changedAt, clock:{updatedAt,head,checks}, dirty, error, retryAt, recheckAt, inflight, roles:{workspaces[], watch{assigned,requested,reviewed,authored}, viewedUntil}}` | ghStoreRead/ghWriteApply/ghStoreWanted | `/github/*`, `/my-work/pr/{n}`, status tick | clock 20 s, feed 60 s, revalidate 10 min; persisted to disk | server.mjs:4639-4656; github-store.mjs:85-106 |
| `ghStore.feeds` | `Map<repo,{etag,newest,nextAt,at,error,moved}>` | ghStoreFeedTick | status | 60 s/repo | 4645, 5046 |
| `ghStore.restRate`, `.graphRate`, `.log` (30) | rate limit snapshots, recent changes | noteRestRate, clock tick | `/github/status` | per call | 1292, 4639 |
| `ghHeldWrites` | `Map<key,[{op,at}]>` writes overlaid on reads until reflected (2 min hold) | ghWriteApply | ghStoreTakePull/Issue | until reads show it | 5170; github-store.mjs:598 |
| `auto` | `{holder, events[] (<=2000), ids, state (mirror of state.json), defs{at,list} (10 s cache of dev-agent-* CMs), cronSlot, pollNext, polls, stageFeed{live,pending,error,since}, rate}` | automationTick, pollGithubEvents, watchStageStore | automations routes, store, status tick | 5 s tick | 9954-9983 |
| `wsStatus` | `{statuses: name->status, inputs: name->{repo,branch,coded,pr,linkAt,issueTitle,detail(stageInputs),detailAt,fresh,retryAt,error}, stored (stage CM), loadedAt, diskMark}` | workspaceStatusTick | `/workspaces/status`, ghStoreWanted, workspacesAbout | 15 s | 11134-11143 |
| `wsSetup` | `records`, `mtimes`, `running`, `again`, `tokens` (Rancher tokens, never on disk, 10 min), `locks`, `prepared` (pod:restarts:seed key), `tokenFailed` (1 h) | workspace service | setup routes | 5 s tick | 12037-12054 |
| conversation `memo` / `watch` / `agentSeen` | 2 s memo of CM doc; this process's listing health; agent pod first-seen | listingTick | `/conversations` | 30 s listing | 6379-6388 |
| `planUsage` | `{at,value{claude{week..},at,ok},reading}` | readPlanUsage | `/system/usage` | <=5 min | 14207-14241 |
| `tokenCache` (GH, per caller), `jiraTokenCache`, `confluenceTokenCache`, `vpnSecretsHeld` (per caller) | tokens from secret stores | token getters | all outbound | 60 s / 60 s / 60 s / 30 s | 337, 516, 570, 13702 |
| `callerByIp` | ip -> {owner,repo,workspace,rancherUrl} | callerOf | token selection, repoOf, watch owner | 60 s | 386 |
| `viewerLogin` | GitHub login of the default token | githubViewer | many | 10 min | 1202 |
| `aiSkills` | `{sha, files, checkedAt}` (ai-skills-priv tarball, filtered) | aiSkillsFiles | seed/skills routes, prepare | HEAD sha re-checked every 60 s; tarball only on sha change; backed by CM `dev-ai-skills` | 1924, 1965 |
| `reviewProjects` | pr -> workspace that ran its review | review-run routes | artifactFile lookup | as read | 4078 |
| `uploadCache`, `assetCache` | file -> uploaded href (forever) / asset URL -> bytes (10 min) | upload/asset routes | same | - | 4198, 4404 |
| `masterCommits`, `rancherVersionsCache` | sha -> {message,date} forever; registry -> versions 10 min | rancher-master / versions | - | - | 5762, 611 |
| `artifactGroupCache` | `ws:per` -> listing, 5 s | groupArtifacts | media route | 5 s | 9340 |
| `watches` | `owner\0path` -> `{every, subs, rev, text, news, error, reading, again, timer, req}` | join/leave | pump/hubPublish | per path cadence | 9511 |
| `resourceWatch` | per-type watch loops, burst counters | resourceTick | automation triggers | k8s watch | 11588 |
| flights: `reviewFlights`, `reviewAgainFlights`, `feedbackFlights`, `wsTeardowns`, `toolStartTurns` | in-flight dedupe | - | - | - | 13522, 13548, 13585, 13251, 5962 |
| `noInstallations`, `noAgentPod` | "never ask again on this cluster" | installations / agentPod | - | process life | 163, 6386 |

### 2.2 Files on the shared disk `/dev-workspaces` (node hostPath, also mounted in agent pod as `/workspaces`)

| Path | Contents | Writer(s) | Reader(s) | Line |
|---|---|---|---|---|
| `.github-store/items/<owner__name#n>.json` | one GitHub item: key, kind, rev, hash, detail, parts (with ETags), pending, issueRead, readAt, changedAt | `ghStoreSave` on every change | `ghStoreLoad` at boot | 4630, 4658-4700 |
| `.automations/lease.json` | `{holder, at}` | holder every 5 s | every process | 10084-10119 |
| `.automations/events.jsonl` | events log (<=2000; appended, compacted at 1000 appends) with `matches[]` verdicts | autoAppend | autoLoad / page | 10122-10150 |
| `.automations/state.json` | `{github:{items(snapshots),baselined,sets,polledAt,login}, stages (slim), mutes[], team[], cron{name:slot}, status{github,workspace}}` | pollGithubEvents (each 3 min), takeStages, cron, mutes/team routes | autoLoad | 9969-9981, 10771 |
| `.automations/statuses.json` | derived workspace statuses | status tick when changed | non-holder processes | 11145, 11545 |
| `.automations/status-inputs.json` | `wsStatus.inputs` (incl. PR stage inputs) | status tick **every 15 s, unconditionally** | holder takeover | 11146, 11548 |
| `.automations/resource-watch.json` | per watched type: id -> {rv,n,ns} baseline | resource watches | restart | 11600 |
| `.automations/runs/<automation>.json` | run records (<=100): `{id, automation, kind, trigger, state, pr, workspace, conversation, claimedBy, needsDashboard, note, startedAt, endedAt, ...}` | newAutoRun/updateAutoRun | runs routes, settleAutoRuns | 10200-10260 |
| `.automations/runs/<id>/` | `event.json`, `script`, `env`, `run.sh`, `prompt`, `output.log`, `exit` | startAutoRun (dev-api) + script in agent pod | settleAutoRuns, run route | 10302-10360, 10443 |
| `.workspace-setup/<name>.json` | setup record (section 3 of workspace-setup.mjs: `{name, repo, app, title, role, rancherUrl, context, created, conversations[{id,title,reused,delivery,prompt,cli,startedAt,takenAt}], step, state, note, error, needs, attempts, retryAt, done, requestedAt, updatedAt, finishedAt, rev}`) | wsSetupSave | wsSetupLoad (mtime) | 12006, 12112; workspace-setup.mjs:262-288 |
| `.workspace-once.json` | `once-key -> {name, conversation, title, at}` (30 d) | workspaceRequest | workspaceRequest | 12970-12993 |
| `.workspace-deleting.json` | `name -> {at, step, tree, error, retryAt, doneAt}` | workspaceDelete / wsTeardown | registrar (hides), wsDeleteTick | 13245-13300 |
| `.artifacts/pr-<n>/review/comments.json` | pending review findings `[{id, pr, path, line, start_line, side, body, status:'pending'|'approved', author, attachments, created_at, updated_at, submitted_at}]` | `/my-work/pr/{n}/comments*` (agents + page) | page, status tick (`refreshLocalInputs`), prDetail | 1656-1740 |
| `.artifacts/pr-<n>/review/replies.json` | reply drafts `[{id, pr, in_reply_to, body, author, created_at}]` | reply-draft routes | prDetail | 1765 |
| `.artifacts/pr-<n>/review/run.json` | `{pr, project, state(RUN_STATES), note, startedAt, updatedAt}` | review-run route (agent skill) + workspaceRequest (`state:'starting'`) | prDetail, status tick | 8554, 13127 |
| `<ws>/artifacts/review/*.json` | **symlinks** to the three files above | writeReview | the agent in the workspace | 1723-1742 |
| `.artifacts/jira-<KEY>/recommendation.json`, `run-<action>.json` | triage proposal; triage step state | Jira routes | Jira routes | 776, 8224-8520 |
| `.artifacts/.jira/changes.json` | every Jira write (<=2000) | recordJiraChange | `/my-work/jira/changes` | 1006 |
| `.artifacts/.dependabot/reviews.json` | dependabot triage map | dependabot routes | same | 1653 |
| `.artifacts/<ws>/` | kept artifacts of removed workspaces (`.set.json`) | removeTree (agent exec), housekeeping keep, agent `keep-artifacts.sh` | media routes (`set/`) | 13479, housekeeping.mjs:480-500 |
| `.strata/strata.db`, `strata-test.db`, `backup.json` | Strata SQLite; backup state | Strata routes / backup | same | 7124-7330 |
| `<ws>/dashboard/.git/{HEAD,logs/...}`, `.git/config` | branch / coded / repo of a tree | workspace pods | branch-state.mjs, `treeRepo` | 8944, branch-state.mjs |
| `<ws>/.env` | `RANCHER_TOKEN=...` (+ GitHub token etc. written by environmentScript) | wsPrepare in pod | `wsRancherToken` scans **every** workspace's .env for a working token | 12610-12618 |
| `<ws>/share/<name>/`, `<ws>/.share/<name>.status` | share builds | workspace pods | `/share/...tar.gz` | 13899-13940 |

### 2.3 Agent pod mount (`/agent-workspace` = agent pod `/workspace`, read-only, node-local)

| Path | Use | Line |
|---|---|---|
| `sessions/<id>.events.jsonl` | hook event log; `/conversations/{id}/events`, `hookGap` (first listing after boot) | 6870, 6821, 6288 |
| transcript paths from hook state (`/workspace/...` -> `/agent-workspace/...`) | last 128 KiB tail read once per settle to fill `said`/`question` | 6914 |
| `/workspace/...` evidence files | `artifactFile` for review uploads | 4128 |

Note the comment at server.mjs:6294-6302 says this mount is node-local and "on a multi-node cluster that mount is a
different, empty directory" - yet `detailOf`, `hookEvents` and `hookGap` still depend on it.

### 2.4 ConfigMaps

| ConfigMap (ns) | Keys | Writer(s) | Reader(s) in dev-api | Line |
|---|---|---|---|---|
| `dev-workspaces` (dev-system), label `kind=registrar` | `workspaces.json` = `{at, workspaces[]}` | dev-api `reconcileRegistrar`, **every 15 s, unconditionally (fresh `at`)** | `/registrar`, housekeeping | 8817, 9122 |
| `dev-workspaces-downstream` | `state.json` | agent pod `seed/agent/registrar-state.sh` (single writer) | reconcileRegistrar | 8818, 9030 |
| `dev-workspace-stages`, label `kind=workspace-stages` | `stages.json` = name -> `{stage, stageLabel, manual, hard, pr, repo, round, at, ...}` | dev-api `writeDerivedStages` (GET+PUT with 409 retry) **and** browser `stages.ts` `save` (reconcileStage / manual stage) | watchStageStore (k8s watch), status tick, takeStages | 9941, 11411; ../stages.ts:149-200; ../workspace-status.ts:626,679,801,917 |
| `dev-conversations`, label `kind=conversations` | `conversations.json` = `{v, epoch, at, pod, startedAt, items: id -> {id, kind, workspace, event, notification, message, reason, at, transcript, alive, resting, wroteAgo, state, was, stops, asks, bornAt, changedAt, hookAt, said, question}}` (<=400) | listingTick (only when counters/state change) | `/conversations`, agentsByWorkspace | 6290, 6510-6530, 6678-6800 |
| `dev-skills` | `skill__<n>`, `file__<n>__<path>`, `prompt__<key>` | skills/prompts routes | seed, skills, prompts, templatePrompt | 1841, 3924-4066 |
| `dev-ai-skills`, label `kind=ai-skills` | `snapshot.json.gz.b64` (last good ai-skills-priv tarball) | aiSkillsFiles on sha change | boot fallback | 1845, 1927-1955 |
| `dev-focus`, label `kind=focus` | `cards.json, weights.json, tasks.json, repos.json, without.json` | `/focus` PUT | `/focus` | 2220-2320 |
| `dev-card-<id>`, label `kind=focus-card` | `card.js` | card routes | card routes | 3808-3920 |
| `dev-agent-<name>`, label `kind=agent` | `agent.json` (automation definition) | browser `agent-defs.ts` | automationDefs (10 s cache) | 10157 |
| `dev-agent-runs-<name>` (legacy) | `runs.json` | nobody now | `/automations/{n}/runs` fallback | 7718 |
| `dev-rancher-master` | `state` = `{host,url,cluster,rancher,rancherUrl,since}` | `/rancher-master` PUT (browser installs pod) | rancherMaster | 5760, 7871 |
| `dev-vpn-state` | `vpn.json` = `{asks[{who,at,...}], dismissedAt, lastLogin}` | vpn routes | vpnStatus | 13629-13630 |
| `agent` (dev-agents) | seed files | extension | wsFinishNamespace copies 7 files into each workspace's `dev-terminal` CM | 12502 |
| `dev-terminal` (each `dev-<ws>` ns) | shell.sh, terminal-tools.sh, claude-session.sh, claude-credentials.mjs, claude-defaults.mjs, tmux.conf, session-claude.md | wsFinishNamespace | workspace pod | 11996-11997, 12506 |
| baked `/seed/seed.json.gz.b64` (mounted) | the extension's own seed | extension (api.ts) | bakedSeed | 1822 |

`writeDoc` labels every CM it creates `dev.rancher.io/kind: review` unless overridden (server.mjs:328) - a leftover
from the per-PR review CMs that moved to disk (comment at 1610-1628).

### 2.5 Secrets

| Secret | Keys | Use | Line |
|---|---|---|---|
| per-person stores `dev-secrets-<login>` labelled `dev.rancher.io/kind=secrets` (dev-system) | `GH_TOKEN`, `JIRA_TOKEN`, `CONFLUENCE_TOKEN`, `GIT_NAME`, `GIT_EMAIL`, `VPN_USERNAME`, `VPN_PASSWORD`, `VPN_CA`, `VPN_TLS_AUTH` | `secretFromStores` lists **all** store Secrets (with data) per lookup; picks caller's store, else `DEV_SECRET_OWNER`, else the only one, else 409 | 438-481, 13633 |
| `<VPN_NAME>-token` | VPN controller token | vpnToken | 13663 |

### 2.6 Kubernetes objects read/written/watched

| Object | Op | Where |
|---|---|---|
| `appsplus.io/v1alpha1/appinstances` (Installations) | list (many loops), get, create (wsMakeInstallation with owner/role/workspace labels, cleanup finalizer), patch labels/finalizers, delete | 165, 7746, 9188, 8675, 11248, 12395, 13202, 13393 |
| `appsplus.io/v1alpha1/apps` | list/get (templates, tool Apps, bundle render) | 5590, 6005, 12460 |
| `fleet.cattle.io` bundles, bundledeployments, clusters | list/get/create (wsRenderBundle), delete (finishDeletes, teardown) | 8672-8673, 9136, 12440 |
| namespaces `dev-<ws>`, `dev-<ws>-<tool>` | list by label, get, create (tools), patch (title annotation, lease annotations, label strip), delete | 8700-8760, 6165, 12474 |
| deployments, pods, services (workspace + tool) | list/get/patch replicas, logs | 9011-9014, 12534, 5838 |
| ServiceAccount `dev-workspace`, RoleBindings (ws ns + `creds-dev-workspace-dev-<ws>` in dev-system) | create/delete | 12486-12500, 13441 |
| pods in `dev-agents` (`app=agent`) / fallback `extension-studio` | list per call (no cache), **pods/exec** | 6539 |
| arbitrary types for automation triggers (discovery + list + watch) | list/watch | 11612-11880 |
| ConfigMap `dev-workspace-stages` | **watch** (900 s, re-list on expiry) | 10812 |
| VPN Deployment/Service etc. | applied from `vpnObjects` | 13672 |

---

## 3. Clocks, pollers, timers

All started in `server.listen` (server.mjs:14322-14388) unless noted. "Lease" = only runs in the lease holder.

| Loop | Cadence | Lease | What it does (outbound) | Line |
|---|---|---|---|---|
| housekeeping `sweepOnce` | first 3 min (+-20%), then ~10 min (+-20%), chained timeouts | no (skips if WS not writable / no installations) | lists installations, reads registrar CM, ns/instance gets, keeps artifacts (`cp -al`), removes old trees (`rm -rf`, <=3/sweep), keeps 3 node_modules templates, tags artifacts; agent pod exec `sessions.sh ids / end / reap-clients / sweep-images` | 14287-14320; housekeeping.mjs:32-54, 553 |
| `restIdle` | 5 min | no | agent exec `sessions.sh rest-idle` (60 s timeout) | 14272-14285, 14327 |
| `reconcileTeardown` | 10 s then 60 s | no | installations, bundles, bundledeployments, namespaces, rolebindings, instances list; deletes orphans | 8675, 14330-14334 |
| `reconcileWorkspaces` (registrar + finishDeletes) | 3 s then 15 s | no | installations, bundles, deployments, pods, namespaces lists; CM downstream read; **writes CM `dev-workspaces` every tick** | 9188, 14338-14341 |
| `reapTools` | 20 s then 60 s | no | namespaces by tool label; deletes expired leases | 6165, 14346-14349 |
| `listingTick` (conversations) | 5 s then 30 s (`LISTING_MS`) | no (two processes fold idempotently) | agentPod list + exec `sessions.sh states-all`; writes CM `dev-conversations` only on change | 6594, 14357-14359 |
| `watchStageStore` | continuous k8s watch (900 s timeout, backoff 1-30 s) | no | list+watch CM `dev-workspace-stages`; sets `auto.stageFeed.pending`, kicks automationTick | 10812, 14364 |
| `automationTick` | 8 s then 5 s | takes/renews lease (writes lease.json every tick) | takeStages (or 60 s fallback CM read), `pollGithubEvents` (3 min), cron (minute slot), resource watches, `startWaitingReviews`, `settleAutoRuns` (reads exit files) | 10902-10935, 14365, 14369 |
| `pollGithubEvents` | every 3 min (`GITHUB_POLL_MS`); full read every 5th poll; waits for reset if remaining <200; forced by feed `concerns` or POST poll | inside automationTick | GraphQL search x4 sets (+ up to 5 pages each) + workspace items query + `nodes(ids)` in batches of 25 | 10671; automation-events.mjs:24-30, 84-107 |
| `workspaceStatusTick` | 12 s then 15 s; also `kickStatusTick` 300 ms debounce after store changes | lease | installations list; conversation doc; per workspace branch-state files, comments.json, run.json; up to 8 GitHub reads/tick (`readWorkspaceGithub`: linked-PR GraphQL / branch-PR GraphQL every 15 min, PR detail from store); writes stage CM on change, statuses.json on change, status-inputs.json always | 11460-11549, 5374 |
| `ghStoreTick` | 10 s then 5 s | lease | wanted set every 15 s (installations list again); revalidate all every 10 min; rechecks after 15 s; **clock** GraphQL every 20 s (2 min when rate <500) in batches of 80; **feed** `GET /repos/{r}/events` per held repo every 60 s with ETag (respects X-Poll-Interval); drain reads, 3 concurrent | 5106-5135, 5000, 5046, 4959 |
| `wsSetupTick` | 3 s then 5 s | lease | resumes due setups (<=4 concurrent): bundle, namespace, pod (<=20 min), prepare (workspace pod execs), conversation (agent execs), delivered (polls agent every 3 s, up to 120 s, then types in) | 12894, 12751-12830 |
| `wsDeleteTick` | 15 s | lease | finishes teardowns in `.workspace-deleting.json`; re-removes trees that come back | 13355 |
| `strataBackupTick` | 5 min then 15 min; backs up once a day (1 h retry on failure) | lease | GitHub Git Data API to `<login>/strata` (or `STRATA_BACKUP_REPO`) | 7326, 14380-14381; strata-backup.mjs:23-24 |
| hub watches (`join`) | per topic `setInterval(every)` while >=1 subscriber; floor 2 s | no | runs the GET handler; pushes only if `newsOf` changed | 9616-9644 |
| hub heartbeat | `{"beat":1}` every 12.5 s per client | - | - | 9719, 9847 |
| `ghWriteApply` confirm reads | 3 s, 10 s, 30 s after each write | - | re-reads item | 5250; github-store.mjs:601 |
| SIGTERM | releases lease file | - | - | 14382-14388 |

Caches with TTL that act as clocks: GH token 60 s/caller, Jira 60 s, Confluence 60 s, VPN secrets 30 s, callerOf 60 s,
githubViewer 10 min, aiSkills sha check 60 s, rancher versions 10 min, asset cache 10 min, conversation doc memo 2 s,
artifact groups 5 s, automation defs 10 s, `autoFresh`/`freshWorkspaceStatuses` disk re-read <=2 s for non-holders.

---

## 4. The push channel (hub)

Transport: WebSocket at `/events` (server.mjs:14157, 9772; frames in ws-frame.mjs) or SSE at `/events/stream?sub=...`
(9676) because the nginx+service-proxy chain drops upgrades (comment 9655-9675). Browser side: ../events.ts tries
WS, then SSE, then per-path polling fallback (`watch(path, ...)` ../events.ts:461; silence watchdog 70 s, :59).

Mechanics: one loop per `owner\0path` (9511, 9626), shared by every subscriber of the same owner (browser = '').
Each tick runs the route (`runGet`, 9530), serialises it, and sends `{"t":path,"r":rev,"d":...}` only when
`newsOf(value)` differs - `newsOf` drops `ageMs`, `watchedAt`, `checkedAt` and clamps `wroteAgo`/`subAgo` above 90
(news.mjs:1-40). `hubPublish(test)` (9602) forces an immediate pump of matching paths. Max 64 topics per client (9508).

| Watchable path | Every | Pushed by `hubPublish`? | Cost per tick | Line |
|---|---|---|---|---|
| `/registrar` | 5 s | yes, only from `wsListMoved` (delete paths) | CM GET (the projection is rewritten every 15 s) | 9467 |
| `/system/stats` | 10 s | no | read /proc, spawn df | 9471 |
| `/system/usage` | 60 s | no | memo; agent exec <=every 5 min | 9474 |
| `/workspaces` | 5 s | yes, only from `wsListMoved` | AppInstances LIST | 9475 |
| `/conversations` | 5 s | **no** (listing tick writes CM but never publishes) | CM GET (2 s memo) | 9476 |
| `/tools/{ws}` | 10 s | no | ~6-18 k8s GETs + rancher-master CM + HTTP to its host + DNS | 9477 |
| `/focus` | 10 s | no | CM GET | 9478 |
| `/my-work/pr/{n}` | 30 s | yes (ghStoreChanged) | store + 3 file reads + viewer | 9479 |
| `/my-work/pr/{n}/comments` | 2.5 s | **no** (comment writes do not publish) | file read | 9480 |
| `/my-work/pr/{n}/comments/revision` | 2.5 s | no | stat | 9481 |
| `/my-work/pr/{n}/review-run` | 5 s | no | file read | 9482 |
| `/my-work/jira/changes` | 30 s | no | file read | 9483 |
| `/automations/events` | 3 s | no | memory (+disk mark) | 9485 |
| `/automations/status` | 3 s | no | memory | 9486 |
| `/vpn` | 5 s | no | CM GET + secret store LIST (30 s memo) + HTTP to VPN pod (+ Deployment GET when down) | 9488 |
| `/workspaces/status` | 3 s | yes (status tick on change) | memory / disk mark | 9489 |
| `/automations/runs/{id}` | 2 s | no | file reads | 9490 |
| `/github/items` | 60 s | yes | memory | 9493 |
| `/github/items/{o}/{n}/{num}` | 60 s | yes | memory (sets viewedUntil -> keeps item held while watched) | 9494 |
| `/github/status` | 10 s | no | memory | 9495 |
| `/workspaces/setup` | 15 s | yes (wsSetupSave/Forget) | memory + dir scan | 9497 |
| `/workspaces/{n}/setup` | 15 s | yes | memory + dir scan | 9498 |

So only 6 topic families are genuinely pushed (`/github/items*`, `/my-work/pr/{n}`, `/workspaces/status`,
`/workspaces/setup*`, and `/workspaces` + `/registrar` on delete only). Everything else is server-side polling at the
old browser cadence, deduplicated across tabs.

---

## 5. Outbound calls

### 5.1 GitHub (REST + GraphQL), by wrapper

| Wrapper | Token | ETag | Rate tracking | Callers | Line |
|---|---|---|---|---|---|
| `ghRest(method, path, body)` | caller's (`ownerOfCaller`) | no | no | ciFailures*, dependabot*, commits-diff, masterCommit, commitSkill, githubViewer `/user`, ghWriteApply follow-up GETs | 1220 |
| `ghConditional(path, held)` | default ('') | **yes** (`if-none-match`) | `ghStore.restRate` | store PR parts, repo event feeds, pending review comments | 1260 |
| `ghRestWrite` | caller's | no | restRate | `/github/write` | 5185 |
| `graphql(query, vars)` | caller's | - | no | prThreads, mark-ready, openDependabotPrs | 1301 |
| `graphqlPartial(query, vars)` | default | - | `auto.rate` (from headers) | store clock & issue reads & kindOf, events poll (light + nodes), linked/branch PR queries | 10576 |
| `ghAnswer` | default | no | no | Strata backup Git Data API | 7231 |
| raw `fetch` | default/caller | no | no | ai-skills-priv `commits/{ref}` (sha accept) every <=60 s + `tarball/{sha}` on change; `/my-work/pr/{n}/file` contents; Actions job logs (`jobLogTail`, ranged); GitHub asset fetch | 1965-2010, 8075, 1357, 4417 |
| github-browser CDP (`GITHUB_BROWSER_CDP`, default `github-browser.dev-system.svc:9222`) | the person's signed-in GitHub web session | - | - | `/github/session`, evidence upload (`/upload/policies/assets`), private asset fetch fallback | 4183-4560 |

GitHub calls on a clock (lease holder): store clock GraphQL every 20 s (one query per 80 held items); store feed
REST every 60 s per repo (ETag, usually 304); store revalidation of every part every 10 min (ETag); events poll
GraphQL every 3 min (4 search sets + workspace items + node details); status tick linked-PR GraphQL per fix
workspace every 15 min (60 min if the events poll watches it); ai-skills HEAD every 60 s while anything asks for the
seed; githubViewer every 10 min.

The **same pull request** can therefore be read by: the store (8 REST resources + pending review comments), the
events poll (GraphQL `ITEM_FIELDS` incl. last 30 comments, reviews, commits), the clock (GraphQL updatedAt/head/
checks), `/ci` (REST meta + checks, no ETag), dependabot review-context (REST meta + files + checks), commits-diff
(REST commits + meta), and threads (GraphQL reviewThreads).

### 5.2 Other external services

| Service | How | Cadence / cache | Line |
|---|---|---|---|
| Jira (`DEV_JIRA_BASE`, jira.example.com) | `jiraFetch` bearer PAT; `/rest/` only; passthrough proxy + triage routes + attachments | on demand, **no cache**, no store | 513-561, 13997, 14049 |
| Confluence (confluence.example.com) | `confluenceFetch` GET only | on demand | 567-600 |
| Rancher charts/registries (charts.optimus.rancher.io, registry.rancher.com, stgregistry.suse.com, registry-1.docker.io) | `textOf`, `registryTags`, `imageExists` | versions cached 10 min | 610-660; rancher-images.mjs |
| rancher-master pod (`https|http://<host>/.rancher-master.json`) | fetch, 6 s timeout each scheme | every `/tools/{ws}` and `/rancher-master` read (10 s when watched) | 5778 |
| VPN pod controller (`http://<VPN_NAME>.dev-system.svc:<VPN_CONTROL_PORT>`) + TCP probe to lab 10.20.252.105:443 | fetch / net.connect | every `/vpn` read (5 s when watched) | 13644-13700 |
| Anthropic plan usage | indirectly: exec `node /seed/plan-usage.mjs` in agent pod | <=5 min | 14216 |

### 5.3 Kubernetes and pods

- apiserver REST via `k8s()` (108), `k8sText` (276), `create` (290), `readDoc`/`writeDoc` (301-332), raw watch
  fetches (10827, 11842).
- **pods/exec** via `podExec` (220; WebSocket with bearer subprotocol, 120 s default) - 33 call sites. Agent pod
  verbs: `sessions.sh states-all` (30 s), `ids`, `end`, `list`, `new`, `rename`, `rest-idle`, `reap-clients`,
  `sweep-images`; `shell.sh <id> ... start`; `tmux has-session`; base64 writes into `/workspace/.queue/<id>` and
  context files; pane typing (`paneSendScript`); `plan-usage.mjs`; automation script runs; tree removal
  (`rm -rf /workspaces/<ws>` after `cp -al` to `.artifacts`). Workspace pod (`container: workspace`): prepare
  scripts (`baseScript`, `seedCheckScript`/`seedScript`, `toolsCheckScript`/`toolsScript`, `rancherTokenScript`,
  `firstWorkingTokenScript`, `environmentScript`, `checkoutScript`; 180 s each, 12534-12740).
- dev-api **never** uses the agent pod's HTTP state service (`seed/agent/state-api.mjs`, port 8111 via
  pods/proxy) that the browser uses (../pod-state.ts:1-40); every agent read here is an exec.
- `agentPod()` lists pods in `dev-agents` (and then `extension-studio`) on every call, uncached (6539).

---

## 6. End-to-end flows

### 6.1 A pull request changes on GitHub
1. Feed tick (60 s, ETag) sees an event naming #n or a push to its head branch -> `ghStoreMark(item,'feed')`
   (5046-5100); or clock tick (20 s) sees `updatedAt/head/checks` move -> `'clock'` (5000-5040); or the events poll
   (3 min) sees it move -> `'events-poll'` + `workspaceMoved` (10720-10735).
2. `ghStoreDrain` -> `readPullItem`: 6 REST parts + 2 check parts, each with ETag; pending review comments
   (4825-4880). `takeDetail` hashes the assembled detail; if changed `rev++` (github-store.mjs:109-126).
3. `ghStoreChanged` (4982): saves `.github-store/items/<key>.json`, `hubPublish` for `/github/items`,
   `/github/items/<o>/<n>/<num>`, `/my-work/pr/<num>`; marks each owning workspace `fresh`; `kickStatusTick`.
4. Status tick (300 ms later): `readWorkspaceGithub` -> `prDetail` (store, no GitHub read) -> `stageInputs`;
   `deriveWorkspaceStatus` via `../stage-derive.mjs` (`reviewWork`/`fixWork`/`toDerived`/`reconcileRecord`) ->
   writes `dev-workspace-stages` if stage moved; writes `statuses.json`; `hubPublish('/workspaces/status')`
   (11460-11549).
5. Stage CM watch fires -> `auto.stageFeed.pending` -> automationTick `takeStages` -> `stageEvents` diff ->
   `recordAutoEvents` -> each automation definition evaluated (`evaluateEvent`, vm-sandboxed conditions) -> runs
   started in agent pod; events appended to `events.jsonl` (10522-10570, 10779-10800).
6. Browser: pages watching those paths get frames; the browser's own `workspace-status.ts` may also call
   `reconcileStage` and write the same CM (../workspace-status.ts:626-917).

### 6.2 A page writes to GitHub
`POST /github/write` -> allowlist check -> `ghRestWrite` -> `writeEffect` computes ops + follow-up fetches ->
`ghWriteApply` overlays ops on the item (held up to 2 min until reads reflect them), `ghStoreChanged` pushes at
once, confirm reads at 3/10/30 s (5185-5260; github-store.mjs:598-860).

### 6.3 Making a workspace and starting a conversation (`POST /workspaces`, also review/review-again/feedback)
`workspaceRequest` (13035): `setupRequest` validates; `once` dedupe in `.workspace-once.json`; lists installations +
WS dirs to resolve a name; per-name lock; creates AppInstance (`wsMakeInstallation`, owner from `callerOf`); new or
continued setup record saved to `.workspace-setup/<name>.json` and pushed; template prompt from `dev-skills`
`prompt__*` (`templatePrompt` 12943); `wsConversation` (12281) - exec `sessions.sh ids` (only to find the pod),
`list`, `tmux has-session`, then either types into a live pane or `sessions.sh new` + writes `.queue/<id>`;
review template also writes `run.json` `state:'starting'` (13127). Then the lease holder's `wsSetupTick` drives steps
`bundle -> namespace -> pod -> prepare -> conversation -> delivered` (workspace-setup.mjs:23; server.mjs:12751-12830),
each step re-runnable with backoff `[15s,30s,1m,2m,5m,10m]` and 8 attempts. `prepare` may block on
`needs:'rancher-token'` until a dashboard POSTs one.

### 6.4 Conversation state
Agent hooks write `sessions/<id>.state.json` + `.events.jsonl` in the agent pod -> every 30 s dev-api execs
`sessions.sh states-all`, folds rows (`conversationState` 6408 -> `foldOne` 6678, counters `stops`/`asks`) and, on
change, merge-patches `dev-conversations` -> `/conversations` watchers see it on their next 5 s pump (no publish) ->
status tick folds the busiest state per workspace into statuses (`agentsByWorkspace` 11275).

### 6.5 Review comments (agent -> person -> GitHub)
Agent skill `POST /my-work/pr/{n}/comments` -> `.artifacts/pr-<n>/review/comments.json` (+ symlink in the
workspace) -> page polls `/comments` and `/comments/revision` (2.5 s each) and `/my-work/pr/{n}` (30 s) -> person
approves (PUT status) -> page submits a review via `POST /github/write` (`POST /pulls/{n}/reviews`) with evidence
uploaded via `POST /my-work/pr/{n}/upload` (github-browser CDP) -> page PUTs `submitted_at` -> status tick's
`refreshLocalInputs` sees submitted comments (11348) and the stage moves.

### 6.6 Deleting a workspace
`DELETE /workspaces/{n}?tree=1` (13393): mark `.workspace-deleting.json` + `wsListMoved` (registrar refresh + push),
forget setup, end conversations (exec), stop tools, add cleanup finalizer + delete AppInstance, delete
preview/storybook instances, creds RoleBinding, maybe ns; `wsTeardown` waits for pod/ns gone then `removeTree` via
agent exec. Independently `reconcileWorkspaces/finishDeletes` (15 s) deletes Bundles and clears the finalizer,
`reconcileTeardown` (60 s) removes orphaned BundleDeployments/namespaces/bindings/instances, `wsDeleteTick` (15 s)
resumes interrupted teardowns, and housekeeping (10 min) removes stale trees.

---

## 7. Duplications and oddities noticed

1. **Two writers of the stage store.** dev-api `writeDerivedStages` (11411) and the browser `stages.ts save`
   (../stages.ts:149-200, called from ../workspace-status.ts:626,679,801,917) both run `reconcileRecord` from
   `../stage-derive.mjs` and PUT `dev-workspace-stages`; the comment at server.mjs:11087-11106 says the dashboard
   "reads the answer" now, but the browser still derives and writes.
2. **Three GitHub observers of the same items.** Events poll (GraphQL, 3 min, own snapshot in `state.json`),
   store clock (GraphQL, 20 s) and store feed (REST events, 60 s) + 10 min revalidation all watch overlapping sets;
   `ghStoreWanted` reads the poll's roles (4780) and the poll marks store items (10728). Two GraphQL rate trackers
   (`auto.rate` 10593, `ghStore.graphRate` 5017).
3. **Seven-plus GitHub fetch wrappers** (`ghRest`, `ghConditional`, `ghRestWrite`, `graphql`, `graphqlPartial`,
   `ghAnswer`, raw fetches) with different token rules (caller vs default) and timeouts; `/ci`, dependabot
   review-context and commits-diff re-read PR meta/checks/files with no ETag although the store already holds them
   (1500, 5543, 8096).
4. **Four lists of "the workspaces"**: `/workspaces` (live AppInstances), `/registrar` (CM projection), 
   `workspacesForStatus` (instances + dirs, 11248), housekeeping's keep list (registrar + instances), plus
   `ghStore` roles and `wsStatus.inputs`. AppInstances are LISTed by reconcileWorkspaces (15 s), status tick (15 s),
   ghStoreWanted (15 s), reconcileTeardown (60 s), `/workspaces` watch (5 s), housekeeping, workspaceRequest -
   roughly 30 lists a minute with one tab open.
5. **Registrar rewritten every 15 s unconditionally** (fresh `at`, 9122) and read by its watchers every 5 s; it is
   only pushed on delete. `status-inputs.json` is rewritten every 15 s unconditionally (11548); `lease.json` every 5 s.
6. **Conversations are not pushed**: listing writes the CM every 30 s on change but never calls `hubPublish`, so
   watchers learn up to 5 s late via a CM GET every 5 s. dev-api uses exec for every agent-pod read while the browser
   has a pods/proxy state service; `wsConversation` execs `sessions.sh ids` just to find the pod (12282).
7. **Activity-state logic exists in 3-4 copies**: server.mjs `conversationState` (6408), ../agent.ts:540
   `activityState`, ../chat-state.mjs:1354 `activityBucket`, and ../workspace-status.ts:450 `agentStateOf` (which
   server.mjs:6395 claims was deleted). `CONVERSATION_ID` regex is re-spelled at 6376 with a comment saying the
   server "can import nothing from the bundle", while it does import `../conversation-id.mjs` (54), which exports
   `isConversationId`.
8. **Three teardown reconcilers + housekeeping** overlap (8675 every 60 s, 9136 every 15 s, 13355 every 15 s,
   housekeeping 10 min); the teardown comment says this pod mounts `/dev-workspaces` read-only (8665-8667) while
   housekeeping `rm -rf`s trees locally and many stores now write there. Artifact capture is implemented three times:
   `removeTree` shell (13478-13482), housekeeping `cp -alfu` (housekeeping.mjs:497-499), agent `keep-artifacts.sh`.
9. **Overlapping progress records for one review**: `run.json` (review-run), automation run record
   (`runs/<name>.json`), setup record (`.workspace-setup/<ws>.json`), the conversation doc, and the derived status.
   The first message is stored both in the setup record (`conversations[].prompt`) and the agent `.queue/<id>`.
10. **Comments watched three ways**: `/comments` and `/comments/revision` both at 2.5 s on the same file, plus
    `/my-work/pr/{n}` at 30 s embedding it; comment writes never `hubPublish`.
11. **Secrets read expensively and inconsistently**: `secretFromStores` LISTs every secret store with data on every
    miss; GitHub token cache is per caller, Jira/Confluence caches are global (wrong person possible), GIT_NAME/EMAIL
    uncached; the GitHub token is copied into every workspace's environment, and `wsRancherToken` scans every
    workspace's `.env` for someone's working Rancher token (12608-12620).
12. **Duplicated routes**: `/agents/{n}/runs` vs `/automations/{n}/runs` (only the latter has the legacy CM fallback),
    `/agents/{n}/trigger` vs `/automations/{n}/run`; dashboard "claims" (`/automations/claims`, claim, report) remain
    although `startWaitingReviews` (13827) now starts reviews server-side.
13. **`/tools/{ws}` watch is expensive**: 10 s cadence, up to ~18 apiserver GETs, a DNS lookup, a CM read and two
    HTTP probes to the rancher-master host per pump, per watched workspace.
14. **Jira has no store and no cache**; triage `options` makes five Jira calls per open; `/my-work/jira/changes` is
    the only Jira-adjacent watchable.
15. `writeDoc` labels new CMs `dev.rancher.io/kind: review` by default (328) - a leftover of the per-PR review CMs.
16. Agent-pod transcript/event reads depend on a node-local read-only mount the code itself says can be empty on
    multi-node clusters (6294-6302 vs 6870, 6914).
