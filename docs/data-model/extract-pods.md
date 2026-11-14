# Extract: conversations, agents and pods

Slice: conversations, the agent pod and its state service, the dev-api code that talks to the agent pod, the workspace pod (as conversations see it) and leased tools.
All paths are relative to `/tmp/claude-1000/dx-model/pkg/dev-extension/` unless they start with `docs/` (that is `/tmp/claude-1000/dx-model/docs/`). `server.mjs` means `dev-api/server.mjs`.

**Read this first.** `docs/conversation-watcher.md` is a design document, not a description of the code. Several of its claims are now false:

- It says the browser "execs for conversation state no more" (docs/conversation-watcher.md:9). In fact the sidebar, rail and drawer read state from a separate HTTP service in the agent pod (`seed/agent/state-api.mjs`) and fall back to exec.
- It says `agentStateOf` will be deleted (docs/conversation-watcher.md:37). It still exists (workspace-status.ts:450), but it now delegates to `activityState`.
- It describes a 5-second disk tick. The code dropped it (server.mjs:6294-6305).
- It uses the old names `extension-studio`/`extension-studio-agent`. Those survive only as fallbacks (server.mjs:6282-6286, pod.ts:33-47).

---

## 0. Topology: pods, namespaces, mounts

| Thing | Where | Mounts / storage | Notes |
|---|---|---|---|
| **Agent pod** | ns `dev-agents`, Deployment/ConfigMap/label `app=agent`, container `agent`, image `node:24`, `strategy: Recreate`, privileged, SA `agent` bound to cluster-admin (pod.ts:33-47, agent.ts:183-265, agent.ts:274-305) | `/seed` = ConfigMap `agent` (the seed scripts). `/workspace` = hostPath `/var/lib/rancher/extension-studio/agent`. `/workspaces` = hostPath `/var/lib/rancher/dev-workspaces`. `/workspace/extensions`. Secret `downstream-exec` (agent.ts:53-96, 229-260) | Runs every claude/agy conversation in tmux as uid 1000 (`node`), using one login home `/workspace/.home`. Pod template annotation = hash of only `boot.sh`, `terminal-tools.sh` and `tmux.conf` (agent.ts:139-144, 201), so editing `sessions.sh` or `state-api.mjs` does not roll the pod. |
| **State service** (`state-api`) | a process inside the agent pod, port 8111 (state-api.mjs:58, pod-state.ts:37) | token in `/tmp/.state-api/token` (state-api.sh), cache in memory | Started **by a browser** over exec (`state-api.sh start`, pod-state.ts:217-227), not at boot (boot.sh has no such step). Reached through `/k8s/clusters/local/api/v1/namespaces/dev-agents/pods/http:<pod>:8111/proxy/<route>` with header `x-state-token` (pod-state.ts:205-208, 376-385). |
| **dev-api** | ns `dev-system`, Service `dev-api:8080` | `/agent-workspace` = the same agent hostPath, read-only. `/dev-workspaces` = the workspaces hostPath, read-write (api.ts:2474-2483, 2872-2898; server.mjs:1815-1819) | Execs into the agent pod and workspace pods with its own SA token over a WebSocket (server.mjs:220-267). The browser reaches it at `/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy` (conversations.ts:148, events.ts:56). |
| **Workspace pod** | ns `dev-<ws>` (api.ts:510-512; the ws name itself is `lte-…`), container `workspace`, label `dev.rancher.io/workspace=<ws>` (api.ts:1545-1547) | hostPath `/var/lib/rancher/dev-workspaces` at `/workspaces` (lte.ts:299, 404) | lte- pods clone, install and then `sleep infinity` (lte.ts:70-130). Readiness probe: `test -f /workspaces/<ws>/dashboard/.install-done` (lte.ts:307-312). claude does **not** run here. Commands get here through `CLAUDE_CODE_SHELL_PREFIX=/workspaces/<ws>/bin/dev-shell` (conversations.ts:9-15, config/constants.ts:172-174, shell.sh:289-292). |
| **Tool pods** | ns `dev-<ws>-<kind>` (server.mjs:5654-5656) | as each App template says | Leased; see §5. |

Shared-node assumption: the agent pod, dev-api and the workspace pods all see the same hostPaths. Neither Deployment pins a node (server.mjs:6294-6304 says so). On a multi-node cluster dev-api's `/agent-workspace` would be an empty directory.

---

## 1. The conversation entity

### 1.1 Identity

| Aspect | Value | Source |
|---|---|---|
| Drawer id | `agent-<n>` or `agent_<location>-<n>` | sessions.sh:58-79, conversation-id.mjs:80, 202-250 |
| Workspace id | `p-<ws>-<n>` or `p-<ws>_<location>-<n>`. `_` is the location boundary. Location slug ≤ 48 chars (`LOCATION_MAX`), may end `-l<line>` | conversation-id.mjs:77-86, 153, 202-250; sessions.sh:106-118 |
| Ordinal | lowest free across the whole base, claimed with `mkdir` (atomic). **Ids are reused** after `end`; cap 1000 | sessions.sh:396-428 |
| tmux session | `mc-<id>`, on the node user's tmux server | shell.sh:375-377 |
| Title | `sessions/<id>/.title` (manual rename). Fallback: the last `"type":"ai-title"` line in the transcript. Fallback: the location or ordinal | sessions.sh:198-260; browser copy `conversationLabel` conversation-id.mjs:297 |
| CLI | line 6 of `.panes/<id>` (`claude`/`agy`); `''` reads as claude | sessions.sh:223-227, shell.sh:265-276 |
| Origin ("who started") | `sessions/<id>.by` = `panel` or `api` (what started it, not who) | agent.ts:865-917, server.mjs:10366 |

**Id regex is spelled in 5+ places:**
- conversation-id.mjs:202 (parser)
- server.mjs:6376 `CONVERSATION_ID`; its comment says it cannot import the bundle, yet server.mjs:54 imports `conversation-id.mjs`
- 3 route regexes at server.mjs:7462, 7473
- sessions.sh `under_base` and `states-all` case (sessions.sh:141-160, 327-332)
- state-api `SAFE_NAME`/`PANE_ID` (state-api.mjs:431, 453)
- `isSessionId` in agent.ts:1040

### 1.2 Everything a conversation is made of (agent pod, `/workspace` = hostPath `/var/lib/rancher/extension-studio/agent`)

| Artifact | Path (in the agent pod) | Written by | Read by | Freshness / lifetime |
|---|---|---|---|---|
| **The conversation itself** (its existence) | dir `/workspace/sessions/<id>/` | `sessions.sh new` mkdir (sessions.sh:418) | `sessions.sh list` (sessions.sh:261-284), `ids` (469-481), `sweep-images` | Removed by `sessions.sh end` (sessions.sh:431-467, rm at 442) |
| Manual title | `/workspace/sessions/<id>/.title` | `sessions.sh rename` (sessions.sh:589-603). Callers: agent.ts:1019, 1244; server.mjs:12373, 10364 | `title_of` in `list` | read per `list` run |
| AI title | `"ai-title"` lines inside the transcript | claude CLI | `ai_title_of` greps the **whole** transcript (sessions.sh:198-212). Path is built from `WORKDIR=/workspace/conversations` (sessions.sh:30), so it only works for **drawer** conversations. Workspace conversations run in `/workspaces/<ws>/dashboard` and never get an AI title from `list` (server.mjs:6908-6911 notes this) | per `list` run |
| Transcript id (uuid) | `/workspace/sessions/<id>.id` | chat-hook on every `SessionStart` (chat-hook.mjs:107-115); claude-session.sh `remember_conversation` + a background watcher (claude-session.sh:87-145) → `MC_CONVERSATION` (shell.sh:308-311); agy-session.sh | chat-read.mjs:42, conversations.ts:593 (`transcriptPathOf`, no callers), pane-fork.mjs:96-98, sessions.sh `sweep-images` | removed by `end` (sessions.sh:460) |
| Transcript | `/workspace/.home/.claude/projects/<workdir with / → ->/<uuid>.jsonl` plus `<uuid>/subagents/agent-*.jsonl`. Drawer: `-workspace-conversations`; workspace: `-workspaces-<ws>-dashboard` | claude CLI | chat poll (chat-read.mjs:42-100), `states` mtime (sessions.sh:345-378), dev-api `detailOf` tail 128 KiB (server.mjs:6914-6990), `reportScript` (agent-reads.mjs), rest-idle.mjs | **Never deleted** by `end` (sessions.sh:452-459) |
| Hook state ("last event") | `/workspace/sessions/<id>.state.json` (atomic write + rename). Fields: `event, at, sessionId, transcript, cwd, pid` and optionally `prompt` (≤2000), `notification`, `message` (≤500), `reason`, `stopHookActive`, `context` (length only) | chat-hook.mjs:50-125. Registered for SessionStart, UserPromptSubmit, Stop, Notification, SessionEnd (chat-hook.mjs:9-15; claude-defaults.mjs) | `sessions.sh states/states-all` (`head -c 800`, sessions.sh:383); chat poll `@@HOOK` (chat-read.mjs:139); `transcriptPathOf` | rewritten on each hook firing |
| Hook log | `/workspace/sessions/<id>.events.jsonl` (append; trimmed to the last 500 lines once over 512 KiB) | chat-hook.mjs:120-135 | pane-send.mjs:41-52 (detects UserPromptSubmit after a paste); dev-api `hookGap` (server.mjs:6821) and `hookEvents` (server.mjs:6870) off the read-only mount | bounded |
| Staged context | `/workspace/sessions/<id>.context.md` → renamed `.context.sent.md` once consumed | browser `stageSessionContext` (agent.ts:1090-1115); dev-api `stageContext` (server.mjs:12204) | chat-hook on UserPromptSubmit returns it as `additionalContext` (chat-hook.mjs:86-102, 159-165) | consumed once |
| Origin marker | `/workspace/sessions/<id>.by` | browser `markSessionOrigin` (agent.ts:885-892); dev-api automation runs (server.mjs:10366) | `/origins` (state-api.mjs:917-923, agent-reads `originsScript`) → `panelSessions` filter (agent.ts:928-932) | not removed by `end` (leaks; harmless) |
| Resting marker | `/workspace/sessions/<id>.resting` | `rest-idle.mjs` (closes idle panes after 30 min, run by dev-api every 5 min: server.mjs:14272-14285) | `states` (→ `alive=rest`, sessions.sh:340-343); chat-hook suppresses SessionEnd (chat-hook.mjs:44-48) | cleared by shell.sh:348 and `end` (sessions.sh:446) |
| First-message queue | `/workspace/.queue/<id>` | browser `queueSessionPrompt` (agent.ts:1053-1077); dev-api `queueFirstMessage`→`agentFile` (server.mjs:12188-12201); dev-api automation `cp prompt` (server.mjs:10362-10368) | claude-session.sh reads and deletes it before the first claude start (claude-session.sh:27-40); `/queued` = queued but no pane (agent-reads `queuedScript`, state-api.mjs:781-788); dev-api `firstMessageState` (server.mjs:12268) | one-shot. Removed by `end` (sessions.sh:445) |
| Pane record | `/workspace/.panes/<id>` (6 lines: session, workdir, home, `start`, shell prefix, cli) | shell.sh:347-359 (every non-shell attach/start) | boot.sh pane restore (restarts every recorded pane after a pod restart), `cli_of`, `ids` | removed by `end` (sessions.sh:437) |
| Restart flag | `/workspace/.restart/<id>` | claude-credentials.mjs `sync` when a newer login arrives | claude-session.sh loop (claude-session.sh:197-202) | one-shot |
| Pasted images | `/workspace/.images/<id>/…` | browser `writeImageToPod` (pod.ts:245-270) **in 4 KiB base64 chunks, one exec per chunk** (pod.ts:236-263) | claude; `sweep-images` | `end`, `sweep-images` (housekeeping) |
| Login | `/workspace/.home/.claude/.credentials.json` ↔ Secret `dev-system/claude-credentials` | claude-credentials.mjs pull/push/sync (shell.sh:195-214; claude-session.sh:122) | every claude | a second Secret, `dev-agents/agent-credential`, also exists (credential.ts:40-130) |
| Live process | tmux `mc-<id>` → `claude-session.sh` loop → `claude --resume <uuid>` | shell.sh `start` (detached) or attach `-A` | `tmux has-session` (everywhere), `agentInPane` ps check (server.mjs:12224), chat `@@ALIVE` (chat-read.mjs:149) | dies with the pod; boot.sh restores from `.panes` |

### 1.3 Derived state words and every copy of the derivation

The state words are `none | working | input | idle | finished`. dev-api adds `gone`, and `''` means "no believable answer".

| Copy | Location | Inputs | Who uses it |
|---|---|---|---|
| A. `conversationState` | server.mjs:6408-6496 | the `states-all` row (alive/rest, wroteAgo, hook head); container `startedAt` (server.mjs:6581-6585) | dev-api watcher → ConfigMap |
| B. `activityBucket` | chat-state.mjs:1354-1440 (its comment says it was ported from A, at chat-state.mjs:1275-1289) | the same row plus `subAgo`; pod **`status.startTime`** (agent.ts:552-562), not the container's start | `activityState` (agent.ts:540) → `sessionStates` (agent.ts:569-635), used by the sidebar, rail and drawer; `agentStateOf` fallback (workspace-status.ts:450-476) |
| C. `deriveState` | chat-state.mjs:760+ | full transcript entries, hook, attached, alive, pane text | open chat header only |
| D. run mapping | server.mjs:10443-10512 (`settleAutoRuns`) | the ConfigMap item's state and stops | automation run state |
| E. `states` row semantics | sessions.sh:285-395 | n/a (produces the inputs). It folds subagent mtimes into `wroteAgo` and never emits a separate `subAgo` column. A's own comment admits `subAgo` is always -1 (server.mjs:6449-6455). The browser exec fallback script emits a separate `subAgo` (conversations.ts:378-407), so the three producers disagree on the column layout | — |

### 1.4 The dev-api snapshot (the "conversation watcher")

- **Store:** ConfigMap `dev-system/dev-conversations`, key `conversations.json`, label `dev.rancher.io/kind=conversations` (server.mjs:6290-6292). Written with `writeDoc`, an unconditional merge-PATCH (server.mjs:314-337). Written **only when** state, stops, asks or alive changed, or an entry was dropped (server.mjs:6745-6746, 6522-6529).
- **Doc shape:** `{v, epoch, at, pod, startedAt, items: {<id>: {...}}}` (server.mjs:6503-6505, 6789).
- **Item fields:** `id, kind (drawer|workspace), workspace, event, notification, message, reason, at, transcript` (from `rowOf`, server.mjs:6643-6662), plus `alive, resting, wroteAgo`, plus `state, was, stops, asks, bornAt, changedAt, hookAt`, plus `said` (≤500) and `question` ({tool, header, options}), which `detailOf` reads off the mount once when the item enters a settled state (server.mjs:6739-6744).
  - `note` is **never written**, but the browser reads `c.note` (conversations.ts:290; console line server.mjs:6796).
- **Cadence:**
  - `listingTick` every `LISTING_MS = 30 s`, first run at 5 s (server.mjs:6305, 14353-14359). It is one exec of `sessions.sh states-all` (server.mjs:6611) plus a pod list in `dev-agents`, then `extension-studio` (server.mjs:6539-6575).
  - It also runs on demand: `POST /conversations/refresh` (server.mjs:7480-7484), called by **the hook doorbell on every Stop, Notification and SessionEnd** (chat-hook.mjs:167-176) and by Focus after a hand-off (pages/Focus.vue:1131). One tick at a time per process (`once`, server.mjs:7021).
- **Guards:**
  - Requires the `@@end` sentinel (server.mjs:6614-6626).
  - `POD_SETTLE_MS = 120 s` and "hook older than container start → unknown" (server.mjs:6318, 6430-6447).
  - `GONE_TTL_MS = 6 h`, `ITEM_CAP = 400` (server.mjs:6327-6330).
  - Gap recovery from `events.jsonl` on the first tick of a process (server.mjs:6736-6737, 6821-6866).
- **Memo:** 2 s in-process memo `memo` (server.mjs:6388, 6510-6520). Each tick replaces the memo with the in-memory doc, which has fresh `wroteAgo`. After 2 s, a read re-fetches the ConfigMap, which holds the `wroteAgo` from the **last write**. So served values flip between fresh and stale.
- **Routes:**
  - `GET /conversations[?workspace=&state=]` (server.mjs:7461, 7068-7078)
  - `GET /conversations/{id}` (7462-7470)
  - `GET /conversations/{id}/events` (7473-7475)
  - `POST /conversations/refresh` (7480)
  - Freshness fields: `epoch, pod, podSettled, watchedAt, ageMs, stale (>150 s), ok, detail` (server.mjs:7053-7066).
- **Push:** `/conversations` is in `WATCHABLE` at 5 s (server.mjs:9476). The watcher never calls `hubPublish` for it, so it reaches pages only on the 5 s hub pump. That pump compares with `newsOf`, which ignores `ageMs`/`watchedAt` and buckets `wroteAgo` (dev-api/news.mjs:29, 46).
- **Consumers:**
  1. Focus page (pages/Focus.vue:1064-1092, 1159)
  2. `turnFromSnapshot` for the `conversation` artifact (focus-artifacts.ts:1537-1560, 1745-1751)
  3. `agentsByWorkspace` → `workspaceStatusTick` every 15 s → `/workspaces/status`. This feeds the stage derivation only: the browser's `fromServer` drops the `agent` field (server.mjs:11275-11291, 11467, 11515; workspace-status.ts:537-553)
  4. `settleAutoRuns` (server.mjs:10490)
  5. the 409 "waiting on your answer" check in `wsConversation` (server.mjs:12332)
  6. browser fallbacks `conversationStates()` and `agentConversations()` (conversations.ts:301-309; workspace-status.ts:505-513)

### 1.5 Per-person handover (Focus)

- Stored in `focus.awaiting[taskKey] = {conversation, epoch, bornAt, stops, asks, at}` inside ConfigMap `dev-system/dev-prefs-<user>`, key `prefs.json`, written by the browser through Steve (prefs.ts:37, 95-145; pages/Focus.vue:1108-1130).
- Compared against the snapshot counters by `awaitingAgent`/`agentNews` (focus.ts:449-469).

### 1.6 Workspace setup records (conversations dev-api starts)

- Stored as `/dev-workspaces/.workspace-setup/<ws>.json` (server.mjs:12006, 12112-12127). Steps are `bundle, namespace, pod, prepare, conversation, delivered` (dev-api/workspace-setup.mjs:26).
- Each conversation entry is `{id, title, reused, delivery (queued|typed|left|none), prompt (the full first message, kept until delivered), cli, startedAt, takenAt}` (dev-api/workspace-setup.mjs:303-330).
- Pushed via `hubPublish` to `/workspaces/setup` and `/workspaces/<ws>/setup` (server.mjs:12108-12110). The browser `watchSetup`/`watchSetups` consumes them (workspace-service.ts:127-160; WorkspaceRail.vue:1010).
- **Delivery loop:** `firstMessageState` every 3 s for up to `DELIVERY_WAIT_MS = 120 s` (one exec each). After that it types the message into the pane with `typeIntoPane` (server.mjs:12788-12828).

---

## 2. How agent state reaches the screen

There are two parallel pipelines. Both shell out to the same `sessions.sh states-all`/`states`, and each derives state with its own copy of the algorithm.

```mermaid
flowchart LR
  subgraph AgentPod[agent pod dev-agents]
    CL[claude in tmux mc-id] -->|hooks| HK[chat-hook.mjs]
    HK -->|rename| SJ[sessions/id.state.json]
    HK -->|append| EV[sessions/id.events.jsonl]
    CL --> TR[transcript .jsonl + subagents]
    SS[sessions.sh states/states-all/list]
    SJ --> SS
    TR -->|mtime| SS
    TM[tmux has-session] --> SS
    SA[state-api.mjs :8111 cache 2.5s, SSE tick 2s] -->|spawn| SS
  end
  HK -->|POST /conversations/refresh on Stop/Notification/SessionEnd| DA
  subgraph DevApi[dev-api dev-system]
    DA[listingTick 30s + doorbell] -->|podExec states-all| SS
    DA --> FOLD[conversationState copy A + foldOne counters]
    FOLD -->|merge-patch on change| CM[(ConfigMap dev-conversations)]
    CM --> GC[GET /conversations memo 2s]
    GC --> HUB[hub pump 5s]
    CM --> WST[workspaceStatusTick 15s -> /workspaces/status stage]
    CM --> AR[settleAutoRuns]
    EV -. mount read .-> DA
    TR -. mount read detailOf .-> DA
  end
  subgraph Browser
    PS[pod-state.ts SSE /stream + GET routes] --> AG[agent.ts sessionStates copy B activityBucket]
    AG --> SB[sidebar dot via workspaceStatusStore.agents]
    AG --> RL[rail live tabs 15s]
    AG --> DR[drawer tabs 12s]
    HUB --> FO[Focus deck: watch /conversations]
    CH[chat poll 1.5s /chat] --> DS[deriveState copy C]
  end
  SA -->|pods/proxy| PS
  SA -->|/chat uncached| CH
  PS -. fallback exec .-> SS
```

### 2.1 Sidebar dot (DevSidebar → `workspaceStatusStore.agents`)

1. `DevSidebar.refresh()` runs on a 60 s timer (components/DevSidebar.vue:71, 521) and whenever `/registrar` changes (hub at 5 s, components/DevSidebar.vue:498).
2. It calls `workspaceStatuses(workspaces)` (DevSidebar.vue:572), which awaits `refreshAgents()` (workspace-status.ts:898). That is throttled to `AGENTS_EVERY_MS = 15 s` (workspace-status.ts:323, 478-480).
3. `agentConversations()` (conversations.ts:329) calls `window.__agents.agent.projectConversations()` (public-api.ts:128), which calls `sessionStates('', strict)` (agent.ts:819-848, 569-635).
4. `sessionStates` makes three requests in parallel:
   - `agentPod()`: a Steve list of `/v1/pods/dev-agents` (agent.ts:424-434)
   - `agentPodStartedAt()`: another full list of the same pods (agent.ts:552-562)
   - `podStateText(pod, '/states')` (agent.ts:666-724). It is served from the SSE feed `states` once the feed is live (pod-state.ts:286-295, 493-515); otherwise it is a GET; on `PodStateUnavailable` it falls back to an exec of `sessions.sh states-all` (agent.ts:728).
5. `activityState` → `activityBucket` (copy B) turns each row into a word. The worst state per workspace (`RANK`: input > working > idle > finished) goes into `workspaceStatusStore.agents` (workspace-status.ts:445-516).
6. If the agents API is missing: `conversationStates()` → `GET dev-api /conversations` → `statesFromSnapshot`, which maps `notification: c.note` (always `''`) and `at: c.changedAt` (not the hook time). Failing that, an inline exec script (conversations.ts:282-309, 367-439). The result goes through `agentStateOf` (workspace-status.ts:505-513).
7. The row reads `knownStatus(name)`, which merges `byName` with `agents` (workspace-status.ts:776-780; DevSidebar.vue:315-320).
   - **Effective freshness:** whatever is older of the 60 s sidebar sweep and the 15 s throttle, unless Focus, MyWork or the rail also call `workspaceStatuses`/`readStatusNow`.
   - `workspaceStatusStore.byName` is persisted to `sessionStorage['dev-extension.workspace-status']` (workspace-status.ts:323-356).
8. `autoStopIdle` runs off the same store (DevSidebar.vue:616; workspace-status.ts:989-1042). It skips `lte-` workspaces. `sessionStorage['dev-extension.idle-since']`.

### 2.2 Workspace rail (live conversation tabs)

- `refreshLive()` runs every `STATUS_MS = 15 s` (components/WorkspaceRail.vue:91, 997-1000, 3138-3170).
- It calls `workspaceAgentStates(ws)` (conversations.ts:352-360), which runs two reads in parallel:
  - `projectSessions(ws)` → `/project-sessions?project=ws` (SSE `sessions:<ws>`)
  - `states(ws)` → `conversationActivity(ws)` → `/states?project=ws` (SSE `states:<ws>`)
- Each read starts with its own `agentPod()` Steve list, and the states read adds an `agentPodStartedAt()` list, so one rail tick is 3 pod-list GETs.
- `loadConversations()` → `listConversations(ws)` → `projectSessions` again, plus `workspacePod(ws)` (Steve `/v1/pods/dev-<ws>`) to fill in `attach`, which only names the workspace pod (conversations.ts:84-116).
- `watch('/workspaces/status')` triggers `refreshStatus` (WorkspaceRail.vue:1008). `watchSetup` adds conversations dev-api has just started (WorkspaceRail.vue:1010).

### 2.3 Drawer (AgentPanel / GlobalConversations)

- Both components poll every `STATES_POLL_MS = 12 s` while open (components/AgentPanel.vue:79, 491-523; components/GlobalConversations.vue:32, 91, 172). They are two components with the same logic.
- `agentSessions()` (agent.ts:749-771) runs `/sessions` (`list` over the whole pod, then filtered to drawer ids) and `sessionStates()` (states-all, plus 2 pod lists).
- `panelSessions()` adds `/origins`, which is uncached and runs a script on every call (agent.ts:895-932; state-api.mjs:917-923).
- Drawer order lives in `localStorage['extension-studio.agent.drawer']` (drawer.ts:18, 138-170).

### 2.4 Focus deck

- On load, `conversationSnapshot()` makes one dev-api GET (pages/Focus.vue:1159).
- `watchPath('/conversations', …, {every: 10 s})` uses the hub, which pumps every 5 s. A hidden tab ignores pushes; becoming visible forces a nudge (pages/Focus.vue:1054-1092).
- After a hand-off, `refreshConversations()` → `POST /conversations/refresh` (one exec), then a re-read (Focus.vue:1131-1133).
- Focus **also** calls `workspaceStatuses`, so it carries the copy-B agent states too (Focus.vue:78, 1205). One page holds two state sources.
- The `conversation` artifact comes from `turnFromSnapshot`. Its fallback is `agentTurnOf`: `listConversations` + up to 3 × `conversationPane` + `latestAgentReport` (focus-artifacts.ts:1062-1100, 1745-1751). `conversationPane` runs `tmux has-session` **in the workspace pod** (workspace-tools.ts:161-171), where no conversation tmux exists, so it always reads "no session".

### 2.5 Open chat

- `poll()` runs every `POLL_MS = 1.5 s` per mounted chat with `enabled` and a visible document (chat-conversation.ts:159, 1114-1146, 2311-2322).
- `readChat` → `podStateText(pod, '/chat?id,off,sub,soff,n,proj,home,cli')`. It is uncached and not coalesced; every call spawns `chatReadScript` as the pane user (state-api.mjs:714-743). The fallback is an exec of the same script (chat-conversation.ts:911-949).
- The frames carry: the transcript delta (first read capped at 1 MiB), a subagent side transcript, subagent tails, the `@@HOOK` state.json, `@@ALIVE` (`pgrep -P pane_pid claude`), and `@@PANE` (`tmux capture-pane | tail -40`) (chat-read.mjs:30-151).
- `deriveState` (copy C) turns that into the header.
- Pending sent messages live in `localStorage['mc-chat.pending']` (chat-conversation.ts:226-250).
- Options, thinking, commands and earlier pages come from `/options`, `/thinking`, `/commands` and `/earlier`. All are uncached except `claude --help`, which is cached for 10 min (state-api.mjs:819-895).

### 2.6 State-service freshness numbers

- Cache: `FRESH_MS 2.5 s`, `STALE_FLOOR_MS 120 s`, `AGED_MS 55 s`, `WAIT_MS 8 s` (state-api.mjs:68-91).
- SSE: `STREAM_TICK_MS 2 s`, `STREAM_BEAT 25 s`, `MAX_WATCH 24` names. The `wroteAgo` column is rounded to 5 s buckets for change detection (state-api.mjs:945-1018).
- Browser side: `MAX_AGE_MS 60 s`, `READ_TIMEOUT_MS 10 s`, `COOLDOWN_MS 60 s`, `WANT_VERSION 3`. A 404 makes it replace the service (`state-api.sh restart`) with backoff of 60 s up to 30 min. The feed reopens with backoff of 5 s up to 60 s, and is treated as dead after 90 s of silence (pod-state.ts:37-82, 257-336, 478-483).
- One feed per (page, pod), carrying the union of every name that page has read (pod-state.ts:528-542).

---

## 3. Every exec, websocket and pods-proxy call

### 3.1 Browser → agent pod (`dev-agents/agent`, container `agent`)

| Call | Transport | Function (file:line) | Trigger / cadence |
|---|---|---|---|
| `sessions.sh list` | state-api `/sessions` (SSE `sessions`), else exec | agent.ts:689-735, 749-771 | drawer every 12 s; `focus-agent.ts:72` |
| `sessions.sh list <ws>` | `/project-sessions?project=` (SSE `sessions:<ws>`), else exec | agent.ts:991-1001 | rail 15 s, `listConversations`, `startConversation` (before and after), `agentTurnOf` |
| `sessions.sh states-all` | `/states` (SSE `states`), else exec | agent.ts:569-635 | sidebar (15 s throttle), drawer 12 s |
| `sessions.sh states <ws>` | `/states?project=` (SSE `states:<ws>`), else exec | agent.ts:796-798 | rail 15 s |
| `sessions.sh new [ws] [loc]` | exec | agent.ts:949-958, 1010-1027 | + button, fork, `startConversation` |
| `sessions.sh rename` / `end` | exec | agent.ts:1244-1259 | user |
| write `.by` | exec | agent.ts:885-892 | each drawer new |
| read `.by` (`/origins`) | state-api uncached, else exec | agent.ts:895-917 | drawer refresh |
| write `.queue/<id>` | exec | agent.ts:1053-1077 | queue a prompt (reviews.ts:1235 via `queuePrompt`) |
| write `.context.md` | exec | agent.ts:1090-1115 | focus ChangeSet/ReviewPass |
| `tmux capture-pane` (`sessionPane`) | exec as `su node` | agent.ts:1146-1167 | exposed as `__agents.agent.pane`; no external caller found |
| fork (copy transcript, then `shell.sh start`) | 2 execs | agent.ts:1187-1236; conversations.ts:691-739 | user |
| `shell.sh <id> <wd> <home> start <prefix> [cli]` | exec | conversations.ts:757-766 | rail resume (WorkspaceRail.vue:3034, 3108), fork, `sendToPane` wake |
| type into pane (`paneSendScript`) | exec | conversations.ts:517-572 (`sendToPane`); chat-conversation.ts:999-1029 (`say`) | Focus answer (pages/Focus.vue:2313), chat send |
| `paneReadyScript` | exec | conversations.ts:564-567; chat-conversation.ts:1051-1066 | wake |
| `tmux send-keys` | exec | chat-conversation.ts:981-984 | chat dialog keys |
| transcript-path lookup | exec | conversations.ts:583-599 | **no callers** |
| `reportScript` (latest agent text of a workdir) | `/report?workdir=` (SSE `report:<wd>`), else exec | conversations.ts:454-483 | rail column (workspace-rail.ts:730), `agentTurnOf` |
| `queuedScript` | `/queued` (SSE `queued`) | agent-reads.mjs; state-api.mjs:781 | reader not traced in this slice |
| chat read | `/chat` (uncached), else exec | chat-conversation.ts:911-949 | **1.5 s per open chat** |
| options/thinking/commands/earlier | `/options` … else exec | chat-conversation.ts:956-980 | chat open, scroll-back |
| image paste | **N execs** (one per 4 KiB of base64) | pod.ts:245-270 | paste into terminal or chat |
| interactive pane | exec WS with tty: `shell.sh <id> <wd> <home> claude|agy|shell` → `tmux new-session -A` | PodTerminal.vue:606-622; pod.ts:57-75; agent.ts:463-470, 1132-1134; conversations.ts:78-82 | one long-lived socket per open terminal tab. Each is a tmux client; dev-api's `reap-clients` kills orphans (sessions.sh:546-588) |
| start/restart state-api | exec `state-api.sh start|restart` | pod-state.ts:217-227, 315 | first read per pod per page; on a 404 or version change |
| state-api reads | pods/proxy GET `http:<pod>:8111` | pod-state.ts:376-436 | as above |
| state-api stream | pods/proxy SSE `/stream?watch=a,b,…` | pod-state.ts:544-646 | one per page per pod |
| `inAgentPod(script)` | exec (pinned to local) | api.ts:1284-1296 | node tidying fallback |

There are **two browser exec clients with the same name and different argument orders**:
- pod.ts: `podExecResult(pod, command, timeout, container, namespace)` and `podExecOnce(pod, …)` (pod.ts:99-203)
- api.ts: `podExecOnce(namespace, pod, container, command, base, wait)` and `podExecDetail` (api.ts:3181-3230)

conversations.ts imports the api.ts version; agent.ts and chat-conversation.ts import the pod.ts version.

### 3.2 Browser → workspace pod (`dev-<ws>`, container `workspace`), exec, as `node`, through `nodeScript` (workspace-tools.ts:69-83)

| Read | Function | Callers / cadence |
|---|---|---|
| dev server state (`pgrep vue-cli-service`, `.dev-server.off`) | `devServerState` (workspace-tools.ts:109-133), 10 s memo | WorkspaceDetail.vue:388, WorkspaceTools.vue:307, WorkspaceRail.vue:1342. Legacy for lte- workspaces, whose dev server is a tool |
| start/stop dev server | workspace-tools.ts:135-146 | user |
| branch + local branches | `workspaceBranches` (workspace-tools.ts:192-220) | WorkspaceShare.vue:106, previews.ts:234 |
| branch diff/commits | workspace-rail.ts:365-380 (`readBranch`) | rail column load; feeds `noteBranch`/`noteCoded` into workspace-status (workspace-rail.ts:736-742) |
| commit show | workspace-rail.ts:1482 | user |
| review files | WorkspaceReview.vue:111 | user |
| focus artifacts reads | focus-artifacts.ts:1148, 1190 | deck |
| `conversationPane` (tmux in the **workspace** pod) | workspace-tools.ts:161-171 | reviews.ts:1323 (dependabot verdicts), focus-artifacts.ts:1074. **Wrong pod**: conversations' tmux is in the agent pod |
| `queueConversation` to `$WS/.queue` | api.ts:2431-2446 | **no callers**. A legacy queue location; baseScript still creates `$WS/.queue` (workspace-provision.mjs:70) |
| Steve pod lookup | `findPod`/`workspacePod` (api.ts:1523-1547) | every `workspaceTarget`, `conversationHandle`, `listConversations` |

### 3.3 dev-api → agent pod (`podExec`, which returns stdout only: server.mjs:220-267)

| Call | Function (file:line) | Cadence |
|---|---|---|
| `sessions.sh states-all` | `listingTick` (server.mjs:6594-6640) | 30 s, plus every hook doorbell (Stop/Notification/SessionEnd from any conversation), plus Focus refresh |
| pod lookup (k8s list `dev-agents` then `extension-studio`) | `agentPod` (server.mjs:6539-6575) | before **every** exec below |
| `sessions.sh ids` (just to get the pod), `list <ws>`, `new`, `rename` | `agentSessions`/`conversationsIn` (server.mjs:12156-12174), `wsConversation` (12281-12384) | per `POST /workspaces` with a message |
| `tmux has-session` | `paneAlive` (server.mjs:12181-12185) | up to 2× per `wsConversation` |
| write `.queue/<id>` or `sessions/<id>.context.md` | `agentFile` (server.mjs:12188-12206) | per message |
| `ps --ppid pane_pid` | `agentInPane` (server.mjs:12224-12232) | before each type |
| paste + Enter + verify | `typeIntoPane` (server.mjs:12235-12255) | `open:'send'`, delivery fallback, review/feedback actions |
| `shell.sh <id> /workspaces/<ws>/dashboard … start …/bin/dev-shell [cli]` | `wsStartPane` (server.mjs:12258-12265) | setup `conversation` step |
| queue/taken probe | `firstMessageState` (server.mjs:12268-12271) | every 3 s for up to 120 s per new conversation |
| `rm .queue/<id>` | delivery fallback (server.mjs:12822) | rare |
| automation agent: `new '' auto-<name>`; rename + cp prompt + `.by=api`; `shell.sh … /workspace/conversations … start` | `startAutoRun` (server.mjs:10302-10378) | per automation run |
| automation script start / `pkill` | server.mjs:10341-10349, 11079-11082 | per run / stop |
| `sessions.sh rest-idle` | server.mjs:14272-14285 | 5 min |
| `ids`, `end <id>`, `sweep-images`, `reap-clients` | housekeeping (server.mjs:14244-14262, 14287-14310) | housekeeping sweep (`firstSweepDelay`/`nextSweepDelay`) |
| `plan-usage.mjs` | `readPlanUsage` (server.mjs:14216-14242) | at most every 5 min when `/system/usage` is read |
| fs reads of the mount | `hookGap`/`hookEvents`/`detailOf`/`artifactFile` (server.mjs:6821-6990, 4128-4160) | first tick; on demand; on a settle transition |

dev-api **never uses the state service**. It runs its own exec of the same script.

### 3.4 dev-api → workspace pod (`inWorkspacePod` → `podExec(dev-<ws>, pod, 'workspace', …)`, server.mjs:12585-12591, `WS_EXEC_MS = 180 s`)

- Setup steps: HEAD check (12561), Rancher token (12600, 12624), env/seed/tools checks and writes (12640-12740).
- `wsPodReady` polls the pod list every 5 s for up to 20 min and scales a stopped Deployment back to 1 (server.mjs:12534-12583).

### 3.5 Agent pod → dev-api

- `chat-hook.mjs` `POST /conversations/refresh`, with a 1 s timeout, on Stop, Notification and SessionEnd (chat-hook.mjs:167-176).
- Automation scripts get `DEV_API=http://dev-api.dev-system.svc:8080` (server.mjs:10337). Skills use `$CLAUDE_HARNESS_API`.

---

## 4. The workspace pod as conversations see it

Tree at `/workspaces/<ws>`: the hostPath `/var/lib/rancher/dev-workspaces/<ws>`, mounted at `/workspaces` in the agent and workspace pods and at `/dev-workspaces` in dev-api.

| Path | Writer | Reader | Notes |
|---|---|---|---|
| `dashboard/` (checkout) | workspace pod startup: alternates to `/workspaces/.store/git/dashboard.git`, else a shallow fetch (lte.ts:86-123) | claude cwd (agent pod); browser `readBranch`/`workspaceBranches` exec; dev-api `branchState` reads git files directly for `/workspaces/coded` and the status tick (server.mjs:7379-7380, 11485; dev-api/branch-state.mjs) | **Branch is read 3 ways**: browser exec, dev-api file read, and `noteBranch` pushed from the page into workspace-status |
| `dashboard/.install-done` | workspace pod (lte.ts:124-125) | readinessProbe (lte.ts:307-312); `wsPodReady({ready:true})` | |
| `bin/dev-shell` | seed layout from `GET /agent-seed` (`layout.mjs`, workspace-provision.mjs:103-107) | pane's `CLAUDE_CODE_SHELL_PREFIX` | the tunnel into the workspace pod |
| `.dev-seed` | seedScript (workspace-provision.mjs:107) | dev-api `seedCheckScript` (server.mjs:12655) | seed version marker |
| `.dev-ready` (ready stamp) | **nobody now**; baseScript only deletes it (workspace-provision.mjs:25, 69) | state-api `/ready` (state-api.mjs:640-702, 897-915); `readyFields`/`readyStampCurrent` (agent-reads.mjs:196-280) are used only by tests | **dead path**: the browser consumer `ensureWorkspaceOnOpen` is gone |
| `.env`, `.git-credentials`, `.kube/config`, `.home/` | dev-api prepare steps (server.mjs:12600-12740) | dev-shell, claude tool commands | |
| `.share/auto`, `.dev-server.off` | shares; dev-server script | state-api `/ready` (`autoShared`); `devServerState` | |
| `artifacts/` | agents (recordings, screenshots) | dev-api `/workspace/<ws>/media[?groups|dir]` and `/media/file` (server.mjs:9204-9235, 13955-14110); browser `readArtifacts` (workspace-rail.ts:413-445) | `keep-artifacts.sh` in the agent pod hard-links into `/workspaces/.artifacts/<ws>` every 15 min (boot.sh; seed/agent/keep-artifacts.sh). Kept sets are served as `/workspace/set/<ws>/media` |
| `.queue/` | baseScript creates it (workspace-provision.mjs:70); api.ts `queueConversation` (dead) | nobody | legacy |
| `/dev-workspaces/.workspace-setup/<ws>.json` | dev-api | dev-api, then hub | §1.6 |

---

## 5. Leases and tools (lte- workspaces)

- **Kinds:**
  - Pod tools: `dev-server` (App `lte-dev-server`, 8005 https), `storybook` (`lte-storybook`, 6006), `rancher` (`lte-rancher`, 443), `firefox` (`lte-firefox`, 3000, plus BiDi 9223).
  - Non-pod tools: `browser` (the shared Chromium, never leased) and `rancher-master` (shared, a ConfigMap doc plus a fetch of `<host>/.rancher-master.json`) (server.mjs:5622-5660, 5730-5835).
- **Store:** the tool namespace **is** the lease record.
  - ns `dev-<ws>-<kind>`, labels `dev.rancher.io/tool=<kind>` and `dev.rancher.io/tool-of=<ws>`, annotations `dev.rancher.io/lease-expires` (ISO) and `dev.rancher.io/lease-minutes` (server.mjs:5612-5619).
  - `ownerReference` → the workspace AppInstance, so deleting the workspace garbage-collects the tool.
  - Rendered by dev-api from the Apps Plus App's JSON templates with `${…}` substitution (server.mjs:5658-5720, 6064-6115).
- **Lease:** default 90 min, clamped to 5 min – 8 h (server.mjs:5616-5619, 5722-5726). Per-kind slot limits come from `tool-limits.mjs`, serialised per kind (server.mjs:6049-6058).
- **Routes:**
  - `GET /tools` (7846)
  - `GET /tools/<ws>` (7863)
  - `GET|POST|DELETE /tools/<ws>/<kind>` (7882-7886)
  - `POST /tools/<ws>/<kind>/renew` (7884)
  - `GET /tools/<ws>/<kind>/logs` (7885)
- **Sweep:** `reapTools` every 60 s (first at 20 s). It deletes a namespace whose lease expired or whose workspace is gone (server.mjs:6165-6200, 14346-14349).
- **Read cost:** `podTool` makes 4 k8s GETs per kind: namespace, then deployment, service and pods in parallel (server.mjs:5838-5880). So `toolsOf` is about 16 GETs, plus a doc read and a `.rancher-master.json` fetch, per read.
- **Browser:** `tools.ts` (devApi `/tools…`, tools.ts:122-145). `WorkspaceTools.vue` watches `/tools/<ws>` through the hub (20 s fallback; `WATCHABLE` floor 10 s) (components/WorkspaceTools.vue:256-260; server.mjs:9477).
- **Interaction with idle stop:** `autoStopIdle` never touches lte- workspaces, because their pods run nothing (workspace-status.ts:1006-1017).

---

## 6. Agent-pod internal loops (from `boot.sh`)

- Tool install (`terminal-tools.sh`).
- Pane restore from `.panes/*`, after tools are ready, 2 s apart.
- `mount-downstream.sh` (sshfs downstream trees).
- `tunnel-browser.sh`.
- `registrar-state.sh` (writes ConfigMap `dev-system/dev-workspaces-downstream`).
- `dedupe-trees.mjs` (daily), `git-store.sh` (daily), `keep-artifacts.sh` (every 15 min).
- PID 1 is a python sleeper (seed/agent/boot.sh).
- The state-api supervisor runs only once a browser starts it (seed/agent/state-api.sh).

---

## 7. Duplications and oddities noticed

1. **Two independent state pipelines** for the same facts.
   - One: browser → pods/proxy → state-api → `sessions.sh states(-all)` → copy-B derivation.
   - Two: dev-api exec (30 s + hook doorbell) → copy-A derivation → ConfigMap.
   - The sidebar, rail and drawer use the first; Focus, server stages and automations use the second. Focus uses both on one page. The dot (B) and the stage derivation (A) can disagree.
2. **The derivation exists 3–4 times:** A server.mjs:6408, B chat-state.mjs:1354, C chat-state.mjs:760, plus run mapping server.mjs:10443. A and B disagree on:
   - pod start time: container `startedAt` vs pod `startTime` (server.mjs:6581 vs agent.ts:552)
   - `subAgo`: A always gets -1; B gets it only on the browser exec fallback (conversations.ts:378-407)
   - chat-state.mjs:1286-1288 says the server cannot share code because it "packs one file", but server.mjs now imports `../stage-derive.mjs` and `../conversation-id.mjs` (server.mjs:42-54).
3. **`states` output has three producers with different columns:** `sessions.sh` (4 columns, subagents folded in), the browser inline exec script (5 columns, separate `subAgo`), and state-api, which passes the `sessions.sh` text through.
4. **Snapshot→state mapping bugs:**
   - `statesFromSnapshot` reads `c.note` (never written; the doc carries `notification`) and uses `changedAt` as the hook `at` (conversations.ts:282-299).
   - `snapshotFromAnswer` drops the whole snapshot when `ok:false`, contrary to the doc's "do not release on !ok" (conversations.ts:230).
5. **Stale `wroteAgo` from the 2 s memo:** after 2 s the snapshot re-reads the ConfigMap, whose `wroteAgo` dates from the last *write*, not the last tick (server.mjs:6510-6529, 6745-6746).
6. **No `hubPublish` on watcher change.** `/conversations` reaches pages only on the 5 s pump, even right after a doorbell tick that changed state (server.mjs:6717-6800 vs 9602).
7. **Three paste-into-pane implementations** around one `paneSendScript`: dev-api `typeIntoPane` (server.mjs:12235), browser `sendToPane` (conversations.ts:517), chat `say` (chat-conversation.ts:999). Each has its own failure-message table: `PANE_SEND_FAILURE` server.mjs:12209, `SEND_FAILURE` conversations.ts:575, `SAY_FAILURE` chat-conversation.ts:167.
8. **Three queue writers** for `.queue/<id>`: agent.ts:1053, server.mjs:12199/12188, server.mjs:10362. A fourth, dead, writer targets the *workspace* pod's `$WS/.queue` (api.ts:2431).
9. **Two context writers** (agent.ts:1090, server.mjs:12204) and **two fork implementations** (agent.ts:1187, conversations.ts:691) sharing `pane-fork.mjs`. **Two drawer components** (AgentPanel.vue, GlobalConversations.vue) with the same 12 s poll.
10. **Three exec clients:** dev-api `podExec`, pod.ts `podExecResult/podExecOnce`, api.ts `podExecOnce/podExecDetail`. Both browser helpers are named `podExecOnce`, with argument orders `(pod, cmd, …)` and `(namespace, pod, container, cmd, …)`.
11. **Pod lookups repeated per call:**
    - Browser `agentPod()` and `agentPodStartedAt()` each list `/v1/pods/dev-agents`, uncached, on every state read: 3 lists per rail tick (agent.ts:424, 552).
    - dev-api `agentPod()` lists pods before every exec, and `agentSessions('ids')` runs a whole `sessions.sh ids` exec just to obtain the pod (server.mjs:12262, 12282, 12794).
12. **The `window.__agents` indirection inside one bundle.** conversations.ts and api.ts reach agent.ts through `window.__agents`/`__extensionStudio` with `waitForStudio` polling, and constants are duplicated between public-api.ts and conversations.ts (conversations.ts:775-890; public-api.ts:1-145).
13. **Wrong-pod reads:** `conversationPane` looks for `mc-<id>` tmux in the workspace pod (workspace-tools.ts:161), but conversations live in the agent pod. Its callers (reviews.ts:1323, focus-artifacts.ts:1074) therefore always see "not running".
14. **Dead code / dead data:**
    - `.dev-ready` is never written, yet it has a reader route, a validator and a TTL (state-api.mjs:897, agent-reads.mjs:196-280).
    - `transcriptPathOf` (conversations.ts:583), `queueConversation` (api.ts:2431) and `sessionPane`/`agent.pane` have no callers.
    - The listing comment still describes a 5 s refresh (server.mjs:14353-14356).
    - The doc says `agentStateOf` was deleted.
15. **Workspace conversations never get AI titles from `sessions.sh list`:** `ai_title_of` hard-codes the drawer's `-workspace-conversations` project dir (sessions.sh:30, 198-212). Meanwhile `chat-state deriveState` reads `ai-title` from the transcript directly (chat-state.mjs:800), so the chat header and the tab title can differ.
16. **`sessions.sh list` greps whole multi-MB transcripts per id.** It runs on every `/sessions` and `/project-sessions` cache refresh (2.5 s while a feed watches) and on every dev-api `conversationsIn`.
17. **The state service is browser-bootstrapped:** with no page open there is no state-api. `ensureAgent`'s ConfigMap update does not roll the pod, so a new `state-api.mjs` reaches it only by a browser-triggered `restart` after a 404 or version mismatch (pod-state.ts:300-335).
18. **Image paste is about one exec per 4 KiB** of base64 (pod.ts:236-263).
19. **Origin `.by` is not removed by `end`.** Ids are reused, so a reused id can inherit a stale `.by` and be hidden from the drawer as `api` (sessions.sh:431-467; agent.ts:928-932).
20. **The agent pod is looked up in two namespaces** (`dev-agents` then `extension-studio`) on every dev-api lookup (server.mjs:6539-6575), and the browser runs a retirement path (agent.ts:377-415). Leftover migration surface.
21. **Credentials live in two Secrets:** `dev-system/claude-credentials` (the shared login sync, claude-credentials.mjs:39-41) and `dev-agents/agent-credential` (credential.ts:40).
22. **`workspaceStatusStore.agents` (browser) and `/workspaces/status[].agent` (dev-api) are the same per-workspace "busiest agent" fact** computed twice. The browser explicitly discards the server's copy (workspace-status.ts:536-553).
