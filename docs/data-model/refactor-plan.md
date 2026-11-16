# The data-model refactor: plan and progress

The plan for moving dev-extension from the current model (`current-model.md`) to the proposed one
(`proposed-model.md`), with the service partition the owner chose on 2026-11-14. Each step ships on its
own and is verified live before the next one starts. The analysis documents in this folder were written
against snapshot 0.3.749 (commit 73dd63d8); their `file:line` cites refer to that commit.

## Checkpoint: `refactor-backup`

Taken before step 0, at dev-extension **0.3.753**:

- **Code:** tag `refactor-backup` and branch `refactor-backup` on dev-extension-priv, at e0adde2d.
- **Published chart and plugin:** tag `refactor-backup-charts` on the `charts` branch (9cb7c78a), which keeps
  0.3.753 after the in-cluster repo prunes it (it keeps 10 versions).
- **Live state:** a read-only export of the `dev-system` and `dev-agents` ConfigMaps, the dev-system
  Deployments, the workspace Installations (AppInstances) and the UIPlugin record, on the workstation at
  `/tmp/claude-1000/refactor-backup/20261114T162133Z/`. Secrets were not exported; no step changes them.
- **Files on `/dev-workspaces`:** a step that changes a file format keeps the old file beside the new one
  (`<name>.pre-refactor`) until the step after it has shipped.

**Rolling back the code:** check out `refactor-backup`, set `pkg/dev-extension/package.json` to the next
unused version, then build, `scripts/publish-local.sh` and `scripts/install-local.sh <version>`. dev-api
rolls to the matching source on the next page load. **Rolling back state:** re-apply the exported
ConfigMaps (`kubectl replace -f`, after removing `resourceVersion` and `uid`).

## The partition (owner's decisions, 2026-11-14)

- **external-services-api** owns every outside source: GitHub, Jira, Confluence and the rest. It holds the
  tokens. dev-api and the agents use it. Agents get git and gh credentials from it through a credential
  helper rather than a long-lived token in the workspace environment.
- **agents-api** owns everything in the agent pod (it is state-api grown up): conversations, agent state,
  lifecycle, the chat, terminals. Everything else reaches the pod through it over HTTP, not exec.
- **ui-aggregator-api** is the only thing the extension talks to for extension-specific actions: the
  mapping and glue the UI needs, and every change to a Kubernetes resource. It is registered as a
  Kubernetes aggregated API (an APIService), so the apiserver authenticates the person and forwards who
  they are; the aggregator makes changes impersonating them. Streams (terminals, typing, the chat) are a
  WebSocket pass-through.
- **dev-api** is the layer over Rancher and Kubernetes (one informer) and the source of events for the
  other services. It consumes external-services-api rather than wrapping outside services itself.
- **Deployables:** three to start. agents-api in the agent pod; external-services-api on its own;
  ui-aggregator-api and dev-api in one process as two modules with a hard boundary (the aggregator calls
  dev-api's interface, never its stores), split when there is a reason.
- **Installation stays in the browser:** the extension page still deploys the services, since that is the
  install step. Ideally all of them become one chart the extension bundles.
- **One event path:** dev-api (Kubernetes changes), external-services-api (GitHub and Jira changes) and
  agents-api (hook doorbells) publish versioned records; the aggregator subscribes, composes and pushes
  to the page.

## Steps

Status: `todo`, `doing`, `done (version)`. A step is done when its verification has passed live.

| # | Step | Status | Version |
|---|---|---|---|
| 0 | Count calls: dev-api `GET /system/calls`, browser `window.__devCalls` | done | 0.3.754 |
| 1 | Correctness hotfixes | done | 0.3.755 |
| 2 | Quiet hidden tabs | done | 0.3.756 |
| 3 | Registrar written on change; frames carry the rows | done | 0.3.757 |
| 4 | Delete dead and per-tab paths; memo pod names; trim the sweep; dev-terminal repair moved from step 11 | done | 0.3.758 |
| 5 | `/vpn`, `/tools` and secrets pushed, with adaptive floors | done | 0.3.759 |
| 6 | Versioned status document and one `versionedStore` | done | 0.3.760 |
| A | agents-api: state-api grown up, over HTTP; absorbs 7, 8, 18 and 19 | done | 0.3.761-0.3.778 |
| B | external-services-api, and the agents' credential helper; absorbs 15, 16 and 20 | done in shadow (B1-B4b live; B4c's events in shadow until the switch, judged after a week of real traffic, about 2026-11-22) | 0.3.779-0.3.785 |
| C | ui-aggregator-api as an aggregated API that knows the caller | done (C1-C5; C6 skipped: one person per cluster) | 0.3.786-0.3.792 |
| 9 | Stage single writer, plus the Jira bug stage | done | 0.3.793 |
| 10 | One Kubernetes informer in dev-api; step 9's leftovers out | done | 0.3.794 |
| 11 | Retire the browser's reconcilers (installation stays) | done | 0.3.795 |
| 12 | A real Lease object; writes forwarded to the holder | done | 0.3.796 |
| 13 | Prefs `PATCH` (owner on writes skipped: one person per cluster) | done | 0.3.797 |
| 14 | Review doc keyed by repo, atomic submit, composed frames | done | 0.3.800 (0.3.798 broken, 0.3.799 its rollback) |
| 17 | Identity labels and backfill | done | 0.3.801 |
| 21 | One artifact keeper, hygiene; a workspace's Rancher token deleted with it | done | 0.3.802 |

Each step's change, value, risk and verification are in `proposed-model.md` §6 (steps A, B and C are
defined by the partition above; their verification is written into this file when they start).

**One person per cluster (owner, 2026-11-15).** The cluster has one user, so the refactor skips what only
makes it multi-tenant: C6 (narrowing dev-api's audience, per-person roles), the "owner on writes" half of
step 13, and the per-kind stream roles C5 left room for. The caller-identity machinery C1-C5 built stays as
it is. `proposed-model.md`'s open question 1 is answered: one person.

## Baseline (step 0, measured)

0.3.754, 2026-11-14, one headless tab held on a workspace page (lte-pr-19838) for 8 minutes, the last 7
whole minutes reported. The dev-api figures include every other client of dev-api at the time (the owner's
own tabs); the page figures are that one tab.

| | Measured / min | Estimate in `proposed-model.md` §3.3 |
|---|---|---|
| Page, total | 498 | ~320-348 |
| Page: Steve `GET configmaps` | 201 | (per-workspace `dev-terminal` checks, api.ts:1074, about 35 × the sweep rate) |
| Page: Steve `GET pods` | 95 | |
| Page: state-api through `pods/proxy` | 40 | |
| Page: Steve `GET nodes`, `apps.deployments`; Norman `clusters`; `nodes/proxy` | 25, 24, 20, 15 | |
| Page: dev-api requests; pushed frames | 7; 11 | |
| dev-api to the apiserver | 121 | ~105-153 |
| dev-api to GitHub (REST + GraphQL + 304) | 14 | ~60-65 |
| dev-api execs | 3 | ~12 (fewer agents were working than scenario S assumes) |
| dev-api hub reads (internal) | 153 | |

### Measured after each step

Same method as the baseline (one visible workspace tab, last 6-7 whole minutes).

| After step | Page / min | dev-api / min | Notes |
|---|---|---|---|
| 0 (baseline, 0.3.754) | 498 | 309 | |
| 2 (0.3.756), hidden tab | 11 | - | only incoming pushed frames; 0 requests while hidden; on show it caught up at once |
| 3 (0.3.757) | 196 | 274 | Steve configmaps 201 → 40, pods 95 → 74; a new workspace's row showed 4.5 s after create, gone at once on delete; "As of" shown when /registrar fails |
| 4 (0.3.758) | 74 | 280 | Steve pods 74 → 1.8, configmaps 40 → 3; left on the page: state-api via pods/proxy 40 (step A). Rollout adopted the seed once; a deleted dev-terminal was written back in 9 s |
| 5 (0.3.759) | 75 | 203 | dev-api: /vpn reads 12 → 1, VPN HTTP 12 → 1, secret LISTs 8 → 1, /tools reads 6 → 1, namespace GETs 24 → 4, rancher-master 6 → 1; a tool start reached a /tools subscriber 20 ms after the start answered |
| 6 (0.3.760) | - | - | statuses carry rev, gen (Installation uid) and error; a workspace deleted and made again under its name got a new gen and an empty row; with dev-api unreachable the rail says "dev-api is not answering" rather than deriving stages |
| A1 (0.3.761) | - | - | the agents-api Service exists and the agent pod did not roll; dev-api reaches it over HTTP (ok, version 3, startedBy dev-api: one restart because the old service lacked /conversations); 49 conversations, 0 state disagreements with dev-api's listing; the listing also holds 99 orphans (state files of ended conversations) that A2 drops |
| A2 (0.3.762, 0.3.763) | - | - | no `exec:agents sessions.sh states-all` (was the listing's exec); agents-api 1.3 HTTP calls/min plus its stream. A Stop reached the `/conversations` document 2.1 s later (hook 19:58:35.189, written 19:58:37.326; the doorbell's read waits for a fresh `states-all` run). A 5.8 s turn the listing never saw `working` still moved `stops` 1 → 2: 0.3.763's fix (below). Left in the agent pod: `sessions.sh list` 0.7/min, `su` 0.7, `mkdir`, `shell.sh`, `node -c`, `export` (A4's lifecycle writes) |
| A3 before (0.3.763) | 73.8 | 290 | page `k8s:get pods/proxy` 40: agents-api's `/served` counted 520 `/chat` in 14.3 min, so nearly all of it is an open chat's 1.5 s poll |
| A3 (0.3.764, 0.3.765) | 77 | 318 | page `k8s:get pods/proxy` 40 → 0 (page `k8s` is now 3, all `nodes/proxy`); the chat's poll is `dev-api:GET /agents-api/chat` 40 and dev-api `http:agents-api` 43.6. Two "Load earlier" presses: two 200s from `/agents-api/earlier`, the chat 12021 → 13433 characters. On a scratch turn the sidebar dot went `working` 2.8 s after the hook's UserPromptSubmit and back 5.0 s after its Stop; dev-api's push reached the page 0.06-0.12 s after its write, so the seconds are agents-api's read (below) |
| A4a (0.3.766, live in 0.3.767) | - | - | the first create met the old agents-api, which 404'd `/conversations/new`; dev-api restarted it once and the call went through the new route (the exec fallback was not needed). Two messages queued before the conversation started both reached claude, joined by the separator. The scoped doorbell: hook UserPromptSubmit → document 97 ms, Stop → document 99 ms (were 2.7 s and 4.9 s). The workspace deleted and made again under its name: the reused id started `none`, stops 0, a new `born` (was `finished`, inherited). Agent-pod execs left: `shell.sh` (pane start), `state-api.sh restart` once, two teardown reads |
| A4b (0.3.768-0.3.770) | - | - | from the page, on a scratch workspace: create, rename and end were one dev-api call each (`POST /conversations` 200 in 498 ms, `PATCH` 200 in 63 ms, `DELETE` 200 in 43 ms) and no exec for any of them; the renamed tab's label changed 252 ms after Enter and the ended tab left at once. The page's remaining exec sockets: the new conversation's terminal attaching (`shell.sh`, tty, A5) and the workspace pod's own tools on load (not the agent pod; no step yet) |

The estimates were off in both directions, so this table, not §3.3, is the baseline each later step is
measured against. Reproduce with `scratchpad/mob/calls.mjs <workspace> <minutes>` (headless Chrome on
127.0.0.1:9333) or by reading `window.__devCalls.report(n)` and `GET /system/calls?minutes=n`.

## Step A: agents-api

agents-api is the agent pod's state service (`seed/agent/state-api.mjs`, port 8111) grown up: the one
reader and writer of everything in the agent pod. Everything else reaches the pod through it over HTTP.
Today the browser starts it with an exec and reads it through the apiserver's pods proxy (about 40
calls a minute on a workspace page); dev-api never uses it and runs `sessions.sh` itself over exec; agent
state is computed by three or four copies of one algorithm.

Constraint: the agent pod's template is hashed from `boot.sh`, `terminal-tools.sh` and `tmux.conf`, and a
change to them rolls the pod, which ends every running conversation. No sub-step changes those files;
agents-api is started and supervised by dev-api (the lease holder) instead of by a browser.

| # | Sub-step | Verification |
|---|---|---|
| A1 | dev-api supervises agents-api (starts it with one exec when it does not answer, reads its token the same way) and reaches it over the pod network through a `dev-agents/agents-api` Service the install step creates. agents-api computes each conversation's state with the one shared algorithm (`chat-state.mjs`) and serves it with the conversation's identity (`id`, `workspace`, `title`, `cli`, `born`, `rev`) and a change stream. | `GET /system/calls` shows `http:agents-api…` and no new execs while it is up; killing the process (scratch pod not needed: `state-api.sh stop` is not used, just check supervision restarts it after a failed read in a unit test); agents-api's `/conversations` matches `sessions.sh states-all`. |
| A2 | dev-api's conversation listing and the doorbell read agents-api instead of exec; dev-api's own copy of the state rules goes. | `exec:agents sessions.sh states-all` → 0; a Stop on a scratch conversation reaches `/workspaces/status` within about 2 s. |
| A3 | The browser takes agent state from dev-api's pushes (the status `agent` field and `/conversations`), and an open chat reads through dev-api (a pass-through to agents-api). The browser's copies of the state rules and its pods-proxy feed go. | Page `k8s:get pods/proxy` 40 → about 0; the sidebar dot, the rail and Focus agree; a chat opens and pages. |
| A4 | Conversation lifecycle (new, rename, queue, end, archive) as agents-api routes called through dev-api; one writer allocates ids; the conversation's `born` stamp makes a reused id a new generation. | Create, rename and end a scratch conversation from the page: one dev-api call each, no browser exec; a reused id does not inherit the old one's state. |
| A5 | Terminals and typing: a WebSocket pass-through from the page through dev-api to agents-api. | Typing latency within about 50 ms of today's (measured); terminal resize and scrollback work. |

### Found while verifying A2

- **A turn shorter than agents-api's tick lost its stop (fixed in 0.3.763).** agents-api re-reads every two
  seconds and a `states-all` run takes most of that, so a short turn went `idle` → `idle` between two
  listings: the fold saw no edge and `stops`, the counter every client compares, never moved. The listing
  row names the hook firing that moved the stamp, so `agentsListingUnseen` counts it where there was no
  edge, and only there. The same hole was in the restart gap (`hookGap` counted strictly inside the gap and
  left the closing Stop to an edge that was not there).
- **dev-api hears a turn start only from the tick (A3).** The hook rings the doorbell on Stop,
  Notification and SessionEnd, not on UserPromptSubmit, so a 5.8 s turn was never `working` in the
  document. Nothing reads that yet (the browser still computes its own dots), and A3 makes the browser
  depend on it, so A3 adds the doorbell on UserPromptSubmit.
- **A reused conversation id inherits the old conversation's state (A4).** A workspace deleted and made
  again under its name gets the same conversation id, and its state file and event log were still there:
  the new conversation started out `finished`, with the old hook stamp. This is what A4's `born` stamp is for.
- **A second message queued before a conversation starts replaces the first (A4).** `queueFirstMessage`
  writes `.queue/<id>` whole, so a message sent while the setup's first message is still waiting (an
  automation, say) erases it; only the last one is typed. A4's queue route appends.

### Found while verifying A3

- **The doorbell must not wait for the read (fixed in 0.3.764, before release).** Ringing on
  UserPromptSubmit put the hook in front of every turn, and `/conversations/refresh` answers after
  agents-api's fresh read, so every prompt would have waited out the hook's one-second timeout. The hook
  rings `POST /conversations/ring`, which starts the read and answers at once.
- **Every page watching `/conversations` cost twelve ConfigMap GETs a minute (fixed in 0.3.765).** The hub
  re-reads a watched topic every five seconds and the document's memo was two seconds. dev-api is its
  writer, so the memo now lasts the listing floor: dev-api's `k8s:get configmaps` 23.5 → 8 a minute with
  the hub still reading the topic 12 times (from memory), below the 11 before A3.
- **A doorbell's read waits for a whole `states-all` run (A4).** agents-api answers `/conversations/now`
  with a run that began after the ring, and waits out one in flight first: 2.7 s from UserPromptSubmit and
  4.9 s from Stop to dev-api's write, measured. The hook knows its conversation, so the ring can name it
  and agents-api can read that one conversation's facts; A4 adds that route alongside the lifecycle ones.
- **The chat is still a poll, now through dev-api (A5).** 40 reads a minute per open chat moved from the
  apiserver's pods proxy to dev-api, which relays each one. A5's stream pass-through is where the chat
  becomes pushed.
- **The pass-through widens who can read a chat (C).** Through the pods proxy a reader needed `pods/proxy`
  on the agent pod; `/agents-api/*` serves whoever reaches dev-api's service proxy, the same audience as
  every other dev-api route. Step C's caller identity is where this narrows again.
- **The dev-api source outgrew Rancher's proxy (fixed in 0.3.767).** The page writes dev-api's source into
  a ConfigMap through Rancher's proxy, which refuses a request body over 1 MiB. A4a took the PUT to
  1,062,123 bytes; the write failed, `ensureWorkspaceApi` swallowed it and rolled dev-api onto the old
  source, on every page load, so 0.3.766's dev-api never ran. The shipped server is now the inlined source
  with its comments stripped (terser, no compression or renaming): 1,012,472 → 679,661 bytes. A failed
  write is logged and nothing is rolled, and `tests/dev-api-size.test.mjs` holds the shipped size under a
  900 KB budget. Gzipping the source behind a small loader is the next lever if it is needed.
  Done since: dev-api ships gzipped behind a 1,630-byte loader (`dev-api/loader.mjs`); the PUT carries
  about 284 KB instead of 801 KB.
- **Verified live (0.3.787):** the dev-api ConfigMap holds `server.mjs` 1,630 bytes (the loader),
  `server.mjs.gz.b64` 267,040, the seed 14,888 and `version`; the pod started through the loader (Ready, no
  restarts, "listening on :8080"); `/registrar`, `/workspaces/status`, `/conversations`, `/my-work/queue` and
  `/system/external-services-api` answer 200; My Work, Focus and a workspace page drew what they drew before.
  **Pulled after C1:** the ConfigMap's `server.mjs` is now `dev-api/loader.mjs` (1,630 bytes), and the
  server is `server.mjs.gz.b64` beside it: gzip -9 then base64, built by `gen-dev-api.mjs` with fflate and
  no header time, so the same source is the same bytes. The Deployment's command is unchanged, since it is
  never rewritten. At start the loader unpacks the payload once, through `/seed` (not the timestamped
  directory behind it), copies it to a private file named by its hash under the pod's temporary directory,
  and imports that; a missing or damaged payload exits 1 with a `dev-api: not starting:` line, so the
  rollout stalls on the old pod. A later swap of the mount cannot strand it: it has nothing left to read
  there, and a source write rolls the pod. The PUT's data (loader, payload, seed, version) went from
  801,266 to 283,707 bytes; the budget is now on that, with a 3 MB cap on the unpacked server
  (`tests/dev-api-size.test.mjs`, `tests/dev-api-loader.test.mjs`). A tab from before the loader leaves the
  new ConfigMap alone (its version is the later one); a newer tab finding the old format rewrites it in
  one PUT, the loader replacing the plain `server.mjs` and the payload added beside it. Like any source change, it reaches a cluster only under a new
  version number, since a ConfigMap stamped with the same version is never re-read.
- **A tab's list lagged one write behind (fixed in 0.3.769-0.3.770).** The page re-reads its workspace's
  conversations the moment a write answers, and agents-api served that list from a cache up to 2.5 s old,
  and the rail re-lists only when a conversation appears or goes. dev-api's create, rename, end and fork
  now read `/project-sessions/now` (which refreshes that cache) before they answer, a renamed tab
  takes its label from the rename that answered, and (0.3.772) a write that answered drops the
  stream's held lists, since a re-list landing just after the write was served the pushed copy from
  before it and put the old title back for ten seconds. Two runs on 0.3.772: label 251 and 252 ms after
  Enter.
- **A5a (0.3.773): typing, keys, pane starts, images and the chat's reads through agents-api.** From the
  page on a scratch workspace: a chat message was one `POST /conversations/{id}/type` (200 in 1349 ms;
  the reply showed 2.0 s after send), the thinking setting one `POST …/thinking` (45 ms), an image one
  `POST …/image` (38 ms), the MCP list one `GET …/read?what=mcp` (3.8 s, `claude mcp list` itself); no
  agent-pod exec for any of them. The first pane start met the old agents-api, which 404'd; one supervised
  restart and the call went through. Background pane starts (the setup's, automations') wait out a
  rollout's window for up to two minutes; the page's calls fail fast. The thinking setting is shared by
  every pane, so a check that flips it reads it first and puts it back (one check left it flipped; put
  back by hand, `on`). Left for A5b: the terminal's exec socket; for later: the file explorer and
  thumbnails (`statPodPath`, `readPodFileBase64`), automation script runs, housekeeping verbs.
- **A5b (0.3.774): a conversation's terminal through dev-api to a PTY in agents-api.** agents-api runs the
  same attach command under `seed/agent/pty-relay.py` (python3's `pty`, resize by TIOCSWINSZ) and speaks
  the exec's own channel framing; dev-api pipes the page's WebSocket to it as raw bytes. From the page on a
  scratch workspace: typing, keystroke frame to the first frame back, median 7.7 ms, p90 11.6 ms, max 12.5
  ms (before: 5.9, 8.5, 14.8); a narrower window sent `{"Width":111,"Height":40}` on channel 4; tmux's
  copy mode scrolled back. agents-api refused 11 terminal opens during the rollout window ("does not serve
  terminals yet ... trying again") until its supervised restart; the page retries for two minutes and never
  falls back to exec. Every dev-api rollout and agents-api restart now drops open terminals once, and they
  reconnect while visible. Follow-up: a terminal holds its socket even in chat view (as before); connect on
  show instead.
- **A5c (0.3.775-0.3.776): an open chat pushed.** agents-api follows the transcript, the hook's state and
  the pane and sends a read when one moves; dev-api pipes the page's WebSocket to it. Two idle minutes with
  a chat open: page `/agents-api/chat` 40 → 0 a minute, page total 73.8 → 30.5, dev-api to agents-api 44
  → 2. From `POST …/type`: the user's line on the socket 578 ms, claude's reply on it 2044 ms and on the
  page 2062 ms (the reply is claude's own time; the push adds milliseconds).
- **An upgrade's query never reaches dev-api (fixed in 0.3.776).** Through Rancher's proxy and the
  apiserver's service proxy a WebSocket upgrade arrives with no query string: every chat socket was refused
  ("Bad proj.") and fell back to polling, and every terminal opened as claude at 80x24 whatever it asked.
  Both sockets carry their ask as a base64url path segment now (`socket-ask.mjs`); proved through the real
  proxy ("Bad sub." for the path form where the query form says "Bad proj.").
- **agents-api stranded by a seed swap (fixed in 0.3.778).** agents-api started 55 s after 0.3.776 wrote
  the seed, before the kubelet had swapped it in; the swap deleted the timestamped directory Node had
  resolved it into, so every module not yet imported - `pane-send.mjs` among them - failed for the life of
  the process: typing into any pane failed with "pane-send.mjs is not in its seed". Seed modules now load
  through the mount and retry; every answer carries `X-State-Seed` and dev-api replaces a stale process;
  `GET /seed`, asked once at dev-api's start, replaced the stranded one (404 → restart, 27 s). Typing
  verified again after it.
- **The sidebar's "dev-api is not answering" on a refresh (fixed in 0.3.777).** One failed `/registrar`
  read put it up at once. The read is now shared by concurrent callers, asked again after 1 s and 3 s, and
  the warning waits for 20 s of silence, with why in its tooltip. Verified with dev-api blocked for one
  tab: no warning for 50 s, the warning with "Failed to fetch" at the next sweep, gone 40 s after unblocking.
- **Seen, not yet owned by a step:** a workspace page opens about seven exec sockets into the workspace's
  own pod (`workspace-tools.ts`), and the file explorer and chat thumbnails still exec into the agent pod.

### Defaults taken for the owner's open questions (2026-11-15)

The owner asked for the remaining steps to be finished; where a step depends on an open question in
`proposed-model.md` §7, the conservative default is taken and noted here:
1. One person per cluster (as the code describes itself): one watch set, one queue.
2. Legacy (non-`lte-`) workspaces remain (`issue-18062`, `issue-19351`), so `autoStopIdle` stays for them.
   Step 11 keeps them stopping: the rule moved to dev-api, told by a presence route (see "11, as built").
3. The `dev-workspaces` registrar ConfigMap is kept.
5. Writes are forwarded to the lease holder (step 12), rather than `Recreate` rollouts.
6. Number-keyed review routes keep working; the skills in ai-skills-priv are not edited (saving a skill
   re-prepares running workspaces).
- **The A4a exec fallback is removed (0.3.771).** It covered the window between a new dev-api and
  agents-api serving the new routes; the window closed on this cluster with one supervised restart. A
  route agents-api does not serve is now the 503 that says so, after one restart, and nothing is exec'd.
  dev-api's remaining agent-pod execs are listed in a test that fails on a new one: supervising agents-api,
  automation runs, typing and pane starts (A5), the tree removal, plan usage and three housekeeping verbs.
- **Typing, before A5 (0.3.770).** A conversation's terminal on a scratch workspace, 20 keystrokes into
  claude's prompt, timed from the keystroke's frame leaving the page to the first frame back on the same
  exec socket (CDP's frame timestamps, so the renderer does not count): median 5.9 ms, p90 8.5 ms, max
  14.8 ms. `scratchpad/mob/typing.mjs`.
- **What the browser still does to the agent pod.** Exec fallbacks for these reads when dev-api cannot
  answer, and the lifecycle writes (A4); typing and terminals (A5); the file explorer's listing and a
  reference in `ranchers.ts`, not yet assigned to a step. Installing the agent pod's objects stays in the
  browser by design.

## Step B: external-services-api

external-services-api owns every outside source and the tokens for them; dev-api and the agents use it.
It is installed by the page beside dev-api (api.ts `ensureExternalServicesApi`, objects in
`ext-api-install.mjs`): a ConfigMap of its bundled source (`scripts/gen-ext-api.mjs`, comments stripped,
`tests/ext-api-size.test.mjs` holds it under 350 KB as the PUT carries it) with the version label, a
ServiceAccount, a Role to LIST the secret stores in dev-system, a ClusterRole to create TokenReviews (and
since B3 one to get an Installation, `external-services-api-installations`), a Deployment and a ClusterIP
Service, `dev-system/external-services-api:8080`. The source ConfigMap goes
through the same helper as dev-api's (`ensureSourceConfigMap`): the slim version read, a later release
left alone, key by key, the label, no `last-applied`, and a roll only when the write landed.

| # | Sub-step | Verification |
|---|---|---|
| B1 | The service, its install, the token reader, the GitHub client and the GitHub store moved into it; dev-api calls it for every GitHub use and follows its change stream to push the same hub topics. | dev-api's `GET /system/calls` has no `github:*` key and external-services-api's (through dev-api's `GET /system/external-services-api`) has them; My Work, Focus and a workspace page show PR data as before; a GitHub change reaches a page through the hub (below). |
| B2 | Jira and Confluence move. | dev-api's `jira:rest` and `confluence:rest` → 0, and the service's `jira:rest GET` (and `confluence:rest GET` after a search) carry them; My Work's Jira tab, a bug workspace's stage and its triage panel read as before (below). |
| B3 | The agents' credential helper: git and gh get credentials from the service, asked as the workspace's own account (as built, not the agent pod's: below); dev-api stops reading GH_TOKEN for a new workspace's environment. | No GH_TOKEN in a new workspace's environment or files; `git ls-remote`, `git fetch`, `gh api user` and `gh pr list` work in it; an existing workspace unchanged (below). |
| B4 | Steps 15, 16 and 20: targeted reads, queues served from the store, the browser stops calling GitHub, store-backed events. B4a is step 15, B4b step 16, B4c step 20 in shadow (below); the switch to the store's events follows. | As written for those steps in `proposed-model.md` §6; B4a's and B4b's, without writing to GitHub, and B4c's shadow comparison, below. |

### B4c, released in shadow (0.3.785)

- The store holds the poll's watch set: 134 items, nothing waiting or failing, rate left 4534 REST.
  GitHub 30 calls a minute while the newly held items were read whole once (12.2 REST, 11.4 304, 6.4
  GraphQL a minute over those first minutes).
- `GET /automations/events/shadow`: baselined at 07:33 UTC over 134 items, no errors, no burst at the
  baseline (shadow 0, onlyShadow 0); no traffic on the watched repos in the first hour to compare.
- **The switch is not done.** Read `?hours=168` after a week of the owner's traffic and switch only
  when the criteria in "B4c, as built" hold (95 % matched per automation-relevant name, payload facts
  agree, latency within bounds), with the store first keeping review bodies and commit ids and reading
  long comment lists' last pages.

### B4b, verified (0.3.784)

- `GET /my-work/queue`: poll `ok`, `missing` 0, counts `assigned` 76, `requested` 4, `reviewed` 35, `authored`
  27; Reviewing 38, My PRs 27, Issues 53. dev-api makes no GitHub call; the page makes none either.
- My Work's Reviewing tab said 28 before and 38 after: the old page capped each search at 25, and the
  owner has 35 reviewed PRs. The first four rows are the same; the fifth differs because the fuller set
  fills the same search order. My Work now holds every tab's rows from the start (hidden until opened),
  so its link count went 7 → 41. Focus ranks from the fuller set and two of its four cards changed.

### B4a, verified (0.3.783)

- GitHub took the clock's new fields: `clock.fields` is `mergeability`, every 20 s over 53 items. After the
  release each held item was read whole once (`clock-first` 37, about 45 reads of each part); then nothing
  waiting or failing, and revalidation hourly for the 52 open items and none for the 1 closed.
- Idle GitHub calls, the last 3 minutes after that settled: `rest GET` 3.7, `graphql` 3.3, `304` 3 a
  minute (B1's idle was 6.3, 4.3 and 3).
- My Work, Focus and `lte-pr-19838` drew exactly what they drew before B1; no dev-api errors, no page
  exceptions.

### B3, verified (0.3.782)

- A new scratch workspace, as the pane's user in its own pod: the helper answered as the workspace and its
  owner (`login codyrancher`, `hasToken true`); `git ls-remote` of the private ai-skills-priv went through
  `git-credential-dev` and returned its ref; `gh api user` and `gh pr list` worked through the wrapper. Its
  `.env` and environment carry no GH_TOKEN, `.git-credentials` and gh's `hosts.yml` do not exist, git's
  only github.com helper is the dev one and no store helper is set. The two files a token-shaped grep
  found are skill-upsert.mjs's own prefix check (no token in either). The service counted 2 git, 3 gh
  and 1 whoami answers and no refusals.
- An existing workspace (`lte-pr-19838`) is byte-for-byte as it was: the same `.env` and
  `.git-credentials` hashes, its store helper, `bin/gh` the shared binary, the same pod and no restarts;
  the agent pod did not roll.
- Contract (existing workspaces onto the helper, and dev-api reading GH_TOKEN for nothing) is a later
  step; the rules in ai-skills-priv still say `.env` has GH_TOKEN, and both skills that read it fall
  back to `gh auth token`, which the wrapper answers.

### B2, verified (0.3.781)

- dev-api's `GET /system/calls`: no `jira:*`, `confluence:*` or `github:*` key; 18 calls a minute to the
  service. The service on version 2 (`since: github 1, jira 2, confluence 2`), `jira:rest GET` 12 a minute
  while My Work's Jira tab loaded.
- My Work's Jira tab drew what it drew on 0.3.780: New Bugs 0, To Review 1, Waiting for Reporter 2, To Do
  9, the same 28 Jira links, and now "Signed in to Jira as ..." too. A Confluence search for "fleet"
  answered 200 with the same 1828 results and first title. No dev-api errors, no page exceptions.
- Not checked: the Jira triage view (no `lte-sure-*` workspace exists). A gap: the Confluence search did
  not show as `confluence:rest` in the service's counters; its client is not counted.

### B1, verified (0.3.779)

- dev-api's `GET /system/calls`: no `github:*` key; `http:external-services-api.dev-system.svc` 10 a minute.
  The service's own (through `GET /system/external-services-api`): `github:rest GET` 6.3, `github:graphql`
  4.3, `github:304` 3, `k8s:create tokenreviews` 3 a minute. Reachable, its stream open, 53 wanted items.
- The store's 20 s clock runs in its new home over all 54 items (ticks at 04:03:07 and 04:03:47); rate
  left 4932 REST and 4806 GraphQL. The ~107 GitHub calls a minute counted in dev-api before were taken
  while the owner's PR pages were open; this was 4 a.m. with none, so the two are not a like-for-like
  saving. The store did not move in the 3 minutes watched (no activity on the watched repos then).
- My Work, Focus and `lte-pr-19838` drew exactly what they drew before B1 (PR and issue links, the text,
  the "1 failing" CI mark); no dev-api errors, no page exceptions.

### B1, as built

- **Who may call.** A caller sends a ServiceAccount token minted for the audience `external-services-api`
  (dev-api mints its own with the TokenRequest API, an hour long; its ClusterRole may create
  `serviceaccounts/token` for `dev-api` only). The service reviews it (TokenReview naming that audience) and
  lets in `system:serviceaccount:dev-system:dev-api` only (`EXT_API_CALLERS` replaces the list; B3 adds the
  agent pod's). Chosen over a shared secret: nothing new to store or rotate, a secret in dev-system would be
  readable by everything that can already read GH_TOKEN, the caller is named rather than "whoever has the
  secret", tokens expire, and neither service holds a credential that works against the other. Only `/`
  and `/openapi.json` answer without one; a refusal carries `x-caller-refused`, so dev-api can tell it from
  GitHub's own 401 or 403 passed on. No route answers with a token, and every JSON answer is checked for
  the text of any token the process holds before it is sent.
- **Whose token.** dev-api still places its caller (an agent's workspace owner by pod IP) and sends it as
  `x-dev-owner`, with its `DEV_SECRET_OWNER` as `x-dev-secret-owner`; the service picks the store by the same
  rule (`secret-stores.mjs`, now shared). The store's own reads use the standing owner dev-api last named.
- **Routes.** The store (`/github/items`, `/github/items/{o}/{r}/{n}`, `/github/status`, `/github/write`,
  `/github/refresh`), dev-api's word on what is wanted (`PUT /github/wanted`) and what the events poll saw
  move (`POST /github/mark`), CI and Dependabot whole (`/github/ci/...`, `/github/dependabot/...`), the
  viewer, and three narrow calls for what dev-api composes with its own disk: `POST /github/rest`,
  `POST /github/graphql`, `GET /github/raw`. `GET /system/calls` counts its calls (`github:*` are here now).
- **The change stream.** `GET /github/stream`, server-sent events: a `full` frame of every held line, then
  `item` (one item moved, or failed: `moved: false`), `list` (roles or the set changed, with `gone`) and
  `concerns` (a feed shows something asked of the person), each with the store's `rev` and the process's
  `gen`. Every dev-api process follows it (`followGithub`) and publishes exactly what `ghStoreChanged`
  published (`/github/items`, `/github/items/{o}/{r}/{n}`, `/my-work/pr/{n}` for a pull request's move),
  derives the item's workspaces' stages at once, and wakes the events poll on `concerns`. The hub's reads of
  the GitHub topics pass through to the service; the topics, their shapes and their floors are unchanged.
- **What stayed in dev-api.** The `/github/*` and `/my-work/...` routes pages and skills call (pass-throughs
  or composed), the status tick's linking, the events poll, the skills tarball, strata's backup, review
  threads, a file at a ref, `commits-diff`: all through the service. GH_TOKEN is read in one place,
  `workspaceGithubToken`, for a workspace's environment, until B3. The github-browser upload and
  `gh-asset` stay: neither uses the token or the API. dev-api ships at 688,823 bytes (712,479 as the PUT carries it), down from 731,082 (756,250); external-services-api at 102,083 (105,630).
- **Rollout.** The page installs the service before it writes dev-api's source, so the two start within
  seconds of each other. In the window: GitHub-backed routes answer 503 ("external-services-api is not
  answering (...), so GitHub cannot be reached from dev-api; trying again"), the hub sends that error once
  per topic and pages keep what they had; the status tick keeps each workspace's last inputs and marks
  nothing failing, retrying in 10 s; the events poll records `waiting` instead of an error and looks again
  in 10 s; a workspace's setup waits up to two minutes for the viewer; the stream reconnects after 2, 4,
  8... s (at most a minute). Past two minutes a failure is reported as any other. dev-api cannot mint its
  token until the page has updated its ClusterRole, which it does in the same pass; that is the same window.
- **An old dev-api next to a new page** (its source write failed, or the roll has not happened): it keeps
  its own store and client and works as before. The page has installed the service too, which loads the
  store's files from the same hostPath and keeps reading those items for up to 30 minutes (nobody tells it
  what is wanted), so GitHub is read twice for them until dev-api rolls; both write the same files, whole.
  An old page next to a new dev-api changes nothing: pages do not change in B1, and an older tab does not
  overwrite a newer source.
- **Rolling back** to a release before B1 leaves the service running beside a dev-api that has the store
  again: delete it (`kubectl -n dev-system delete deploy,svc,cm,sa,role,rolebinding external-services-api`
  and the ClusterRole and ClusterRoleBinding of the same name).

### B2, as built

- **What moved.** Jira's and Confluence's tokens, clients and Confluence's answer-making
  (`confluence.mjs`, moved from `dev-api/`) are external-services-api's: `ext-api/jira-service.mjs`
  and `ext-api/confluence-service.mjs`, factories like `github-service.mjs`, with what they share in
  `ext-api/atlassian.mjs` (the token reading and the path check). dev-api reads neither JIRA_TOKEN
  nor CONFLUENCE_TOKEN and calls neither host; it still names `jira:rest` and `confluence:rest` in
  its counters, so a call made from it after all would show as what it is.
- **Routes, and why these.** Jira is narrow: `POST /jira/rest` (`{method, path, body?}`, GET, PUT or
  POST under `/rest/`, answered `{status, body}` whatever Jira's status, as `/github/rest` is),
  `GET /jira/attachments/{id}` (the bytes, streamed, typed as Jira's record says) and
  `POST /jira/issues/{key}/attachments?name=` (the bytes as the body; the service makes the multipart
  and the no-check header). Everything dev-api does with Jira is woven through its own disk (the
  recommendation is read before a call and written after it, every write is logged, the evidence is a
  workspace's file), so moving it would have meant moving the disk or splitting every triage route in
  two; one REST call is what the triage code was always written against, and `jiraFetch` keeps that
  contract, so the routes' code and answers did not change. Confluence is whole: `GET
  /confluence/search`, `GET /confluence/pages/{pageId}` and `GET /confluence/rest?path=`, served as
  dev-api served them, since nothing of it touches dev-api's disk; dev-api's routes pass them on and
  its bundle lost the helpers. All six are in the service's OpenAPI document.
- **Whose token.** The same per-caller rule as GitHub's (`secret-stores.mjs`), held a minute per
  caller and standing owner. One change: before B2 dev-api read both tokens as nobody in particular;
  now an agent's call is made with its workspace owner's token when that person's store holds one,
  else the standing owner's, as GitHub's calls are. The `/jira/rest/...` and `/confluence/rest/...`
  passthroughs and `/jira-attachment/...` run as the caller too.
- **Tightened on the way.** A path that resolves outside `/rest/` on the product's own host (a `..`)
  is refused; an attachment's bytes are fetched with the token only from Jira's own origin (the record
  names where they are); DELETE and PATCH are not passed to Jira; a file name is one name; 256 MiB at
  most each way, which dev-api checks before it reads a file. The page's PUT and POST through
  `/jira/rest/...` now send their JSON (dev-api used to hand fetch the parsed object).
- **What stayed in dev-api.** The triage steps and their routes (`/my-work/jira/*`: `jiraTeamOf`,
  `jiraSla`, `jiraStateChecks`, recommendations, run records, the change log, the evidence read off a
  workspace), the `/jira/rest/...` passthrough, `/jira-attachment/...` and `/confluence/*`, all at
  their paths with their answers; `JIRA_BASE` for the links an answer carries. The one Jira hub topic,
  `/my-work/jira/changes`, is dev-api's own log and did not change. A read a route can do without
  (the options a field may take, the link types, the assignee search) still falls back when Jira
  refuses it, but not when the service is not answering (`jiraOr`), so the route is the 503 rather
  than an empty form; filing a recommendation keeps its fallback, so an agent's conclusion is not
  lost for want of the ticket's status.
- **Counters and version.** The service counts `jira:rest GET|PUT|POST` and `confluence:rest GET` by
  the hosts it was pointed at (`DEV_JIRA_BASE`, `DEV_CONFLUENCE_BASE`, which it reads now; neither is
  set on either Deployment). Its version (the `x-external-services-api` header, `EXT_HTTP_VERSION`)
  is 2; GitHub's frames keep `GH_SERVICE_VERSION` 1. dev-api asks each answer for the version that
  serves what it called (`EXT_SERVICES_SINCE`: GitHub 1, Jira and Confluence 2), so a B1 service
  still answers its GitHub calls. `GET /system/external-services-api` shows `version`, `wantVersion`
  and `since`.
- **Install.** No new rights: the stores are read with the one labelled LIST the Role already allows,
  which carries every key. No token in either Deployment's environment.
- **Pages.** `devFetch`'s errors carry the status. My Work's Jira queue treats a 5xx on `/myself` as
  the service not answering rather than "no token", and keeps the queue it had drawn under a warning
  (`my-work-jira-error`); the triage panel already kept its proposal under its error
  (`jira-triage-error`); a bug workspace's stage is left alone when the ticket cannot be read, as
  before.
- **Sizes.** dev-api ships at 686,475 bytes (709,985 as the PUT carries it), down from 689,695
  (713,368); external-services-api at 118,199 (122,306), up from 102,083 (105,610).
- **Rollout.** The page installs the service before it writes dev-api's source. In the window, or
  while the service still runs B1's code: every Jira and Confluence route answers 503 ("external-
  services-api is not answering (it speaks version 1, and Jira is served from version 2), so Jira
  cannot be reached from dev-api; trying again", or the reason it could not be reached), GitHub's
  routes keep working against a B1 service, and nothing is marked down for it. dev-api has no Jira or
  Confluence work of its own in the background (the queue, a ticket's detail and the triage panel
  are read when a page or a skill asks), so nothing waits; a page's read asks once more after a
  503 (`devFetch`) and then shows what it had with the reason. A skill's call in the window gets the
  503 and its reason.
- **An old dev-api next to the new service** (its source write failed, or the roll has not happened):
  it reads JIRA_TOKEN and CONFLUENCE_TOKEN and calls both itself, as before, and its GitHub calls work
  against the new service, which it accepts (it wants at least 1). The service reads Jira and
  Confluence only when asked, so nothing is read twice; dev-api's `jira:rest` stays until it rolls.
  **An old tab next to the new dev-api** calls the same routes; its Jira queue reads a 503 in the
  window as "no token" (the banner B2's page replaced), until it is reloaded.
- **Rolling back** to B1 rolls the service back too (the page writes its source with dev-api's), and
  B1's dev-api reads both tokens again; nothing is left to clean up.

### B3, as built

- **Where git and gh run.** Every Bash command of a workspace conversation runs in the workspace's own
  pod: claude runs in a pane of the agent pod with `CLAUDE_CODE_SHELL_PREFIX=<tree>/bin/dev-shell`, which
  `kubectl exec`s into `deploy/dev-<name>`, container `workspace`, as uid 1000, with HOME `<tree>/.home`,
  `<tree>/bin` first on the PATH and `.env` sourced. So `git fetch`, `git push` and `gh` run there, as the
  pod's ServiceAccount `dev-workspace` in `dev-<name>` (both workspace Apps' `rbac.yaml`, bound to `edit` in
  the namespace); so does dev-api's prepare, the pull request's fetch included. The agent pod runs as
  `dev-agents/agent`, bound to cluster-admin; claude's own git there (status, log) needs no credential.
- **Identity: the workspace's own account, not the agent pod's.** The helper reads its pod's projected
  token, mints from it (TokenRequest) a token for the audience `external-services-api`, ten minutes long,
  and sends that. The service reviews it as in B1 and lets in `system:serviceaccount:dev-<name>:dev-workspace`
  beside dev-api's account (`callerAuthWorkspace`; never `dev-system` or `dev-agents`), as workspace
  `<name>`, on the credential routes and nothing else. It reads the Installation `<name>` (it must exist,
  not be deleting, and name `dev-<name>` as its namespace) for `dev.rancher.io/owner`, and answers with that
  person's GH_TOKEN by the stores' rule (their store, else the standing owner dev-api last named). No pod
  template changes: the token is automounted, and `edit` has included `create serviceaccounts/token` since
  Kubernetes 1.24. The agent pod's account was not used: git and gh do not run there; every conversation
  shares it, so the workspace would be a name the caller says; and it is cluster-admin, which can read the
  stores itself, so allowlisting it would guard nothing.
- **What a compromised pane can do, against before.** Before, a workspace's token sat in three files in its
  tree (`.env`, `.git-credentials`, `.home/.config/gh/hosts.yml`) and in the environment of every command
  run there (yarn's scripts, tests, a dependency's postinstall); and the trees are on the node's shared
  hostPath, which every workspace pod mounts whole and whose commands all run as uid 1000, so code in any
  workspace could read every workspace's token, and each copy outlived a change in Settings until the next
  prepare. A workspace made since B3 holds it nowhere. Code running in workspace X can get X's owner's
  token only by asking from inside X's pod while it runs (X's account token is in X's pod, not on the shared
  disk), and never another owner's; each answer is counted (`/system/credentials`: workspace, owner,
  when); a token removed in Settings stops being handed out within about 90 s (the 30 s LIST hold and the
  60 s token cache). What it does not change: code in X can still obtain X's owner's token and send it away,
  as it could read it before; the agent pod can still read every store; and an existing workspace's files
  keep their token until the contract step.
- **Routes** (the service's version is 3; `EXT_SERVICES_SINCE.credentials` 3). `POST /credentials/git` is
  git's credential protocol: the request's lines in (text/plain), and for `protocol=https`
  `host=github.com` the answer's lines out, `username` (the token's login, else `x-access-token`) and
  `password`; any other host is an empty 200, git's "not mine". `GET /credentials/gh` is the token and a
  newline, as `gh auth token` prints it. `GET /credentials/whoami` is `{workspace, owner, login, hasToken}`
  and no token. `GET /system/credentials` (dev-api's) is the counts, the last answer and the last refusal;
  dev-api shows it as `credentials` in `GET /system/external-services-api`. A workspace's account gets a 403
  (`x-caller-refused`) anywhere else, and every other caller, dev-api included, gets one on the three. The
  two that carry the token are plain text written outside `send`'s guard; the token comes from the GitHub
  service's per-owner cache, so every other answer is still refused if it holds it. Nothing logs them.
- **The helper.** `bin/git-credential-dev` (Node: `get|store|erase` for git, `token` for gh, `whoami`),
  `bin/gh` (sh: the token in GH_TOKEN for that one gh process, unless the caller set one or GH_HOST names
  another GitHub; it execs the node's shared gh-2.76.1, else `/usr/bin/gh`, never `gh` on the PATH), and in
  `<tree>/.home/.gitconfig` `credential.https://github.com.helper` set to `''` (clearing any earlier helper,
  so no `store` keeps what it answers) and then the helper. Laid out by `credentialScript` as the pane's
  user, each file to a mktemp name and moved over the old one, so the old `bin/gh` link to the shared
  binary is replaced, never written through. No cache beyond its own process: `store` and `erase` are
  ignored, and each git network operation or gh command mints one token and costs the service one
  TokenReview (the placement and the GitHub token are held a minute there). A 502, 503 or no connection is
  asked again after 1 s and 2 s, a rollout's window. The source is `workspace-credential.mjs`, which only
  dev-api imports: the page bundles `workspace-provision.mjs`, and webpack cannot take the helper's
  `import('node:fs')`.
- **New and existing workspaces.** dev-api labels every Installation it makes
  `dev.rancher.io/git-credentials=helper`, and `wsPrepare` gives a workspace the helper when the label is
  there or the helper already is in its tree; with the Installation unreadable and neither the helper nor a
  `.env` in the tree it does not guess (a 503, which the setup asks again). A new workspace: no GH_TOKEN or
  GITHUB_TOKEN in `.env` (a note says where it is instead), no `hosts.yml`, no `.git-credentials`, no store
  helper in the checkout; gh downloaded but not linked over the wrapper; the fork its checkout pushes to is
  the owner's login (`githubViewer({ owner })`), the person the helper answers as. An existing workspace:
  the same scripts as before, byte for byte (tests/refactor-stepB3.test.mjs hashes them against bbe376e7),
  with `workspaceGithubToken` still read for it, marked `TRANSITIONAL (step B3)` (the A4 tests now look for
  `TRANSITIONAL (step A`). agents-api's `READY_NEEDS` takes `bin/git-credential-dev` for `.git-credentials`;
  its VERSION is unchanged.
- **Install.** A ClusterRole `external-services-api-installations` (`get` on `appinstances.appsplus.io`)
  and its ClusterRoleBinding to the service's account, labelled `app: external-services-api`, written by
  `ensureExternalServicesApi` after B1's RBAC and before the Deployment. A role of its own because
  `ensureRules` writes a role's rules whole: a tab on B2 would take a rule added to B1's role out again on
  every load, and it does not know this one. The allowlist is code, in the source ConfigMap the page writes
  and rolls only when the write landed; the Deployment did not change. Nothing changed on the agent pod or
  the workspace pods: no template, no `containerPort`, no `boot.sh`, `terminal-tools.sh` or `tmux.conf`.
- **Sizes.** dev-api ships at 698,055 bytes (721,872 as the PUT carries it), up from 686,475 (709,985);
  external-services-api at 127,945 (132,377), up from 118,199 (122,324).
- **Rollout.** The page writes the service first (its source, the roll, the RBAC), then dev-api. In the
  window a helper that reaches a B2 service says "it speaks version 2, and credentials are answered from
  version 3", and a B3 pod whose RBAC has not landed answers 503, which the helper asks again. Workspaces a
  dev-api made before it rolled have no label and stay as they are; a dev-api whose source write failed
  keeps making them that way. An older tab rewrites neither source (a later release is left alone) nor the
  agent seed, and does not know the new ClusterRole. The agent seed changed (state-api.mjs), so dev-api
  replaces the agents-api process once; the agent pod does not roll.
- **Rolling back** to B2: B2's dev-api ignores the label and, at a B3 workspace's next prepare, writes the
  token back into it (`.env`, `hosts.yml`, `.git-credentials`, the store helper in the checkout) and links
  gh over the wrapper; git still asks the helper first (its `.gitconfig` entry stays), which fails with a
  404 it says, and then the store helper. Delete the ClusterRole and ClusterRoleBinding
  `external-services-api-installations`.
- **Not covered.** A workspace on a downstream cluster (dev-api makes local ones only; its account is not
  the local apiserver's to review). The skills repository's rules still say `.env` has GH_TOKEN; the two
  skills that read it fall back to `gh auth token`, which the wrapper answers, but a skill that sends
  `$GH_TOKEN` with curl needs `$(gh auth token)` instead (codyrancher/ai-skills-priv, not this repository).
- **To verify (read-only).** On a throwaway workspace made after the release, in its conversation (each
  Bash command runs in its pod through dev-shell): `git-credential-dev whoami`; `git ls-remote origin
  HEAD`, `git fetch origin` and `git ls-remote` of a private repository its owner can read; `gh api user
  --jq .login` and `gh pr list --repo rancher/dashboard --limit 3`; then that no token is held: `grep -cE
  '^(GH_TOKEN|GITHUB_TOKEN)=' "$WS/.env"`, `env | grep -cE '^(GH_TOKEN|GITHUB_TOKEN)='` and `tr '\0' '\n' <
  /proc/1/environ | grep -cE '^(GH_TOKEN|GITHUB_TOKEN)='` all 0, `ls "$WS/.git-credentials"
  "$WS/.home/.config/gh/hosts.yml"` both missing, and `GET /system/external-services-api`'s `credentials`
  counting the answers. On an existing workspace: no `dev.rancher.io/git-credentials` label, `bin/gh` still
  the link to the shared gh, no `bin/git-credential-dev`, `.env`'s GH_TOKEN line and `.git-credentials`
  still there, and its pod and the agent pod not restarted.

### B4a, as built (step 15: GitHub targeted reads)

- **Where.** All of it is external-services-api's GitHub store: the pure half in `ext-api/github-store.mjs`
  (the maps, the clock, `metaParts`, `ciFromParts`), the reading in `ext-api/github-service.mjs`. dev-api's
  bundle did not change (one comment in its source, which the bundle strips). The page lost its two GitHub
  lookups of a fix's pull request (below).
- **Parts.** A pull request is read as seven parts: `meta` (`pulls/n`), `files`, `comments` (inline),
  `discussion` (the conversation tab), `reviews`, `commits`, and `checks` (the head's check runs and its
  combined status, read together). An issue is one GraphQL read whatever moved. Every mark on an item
  carries the parts it names; the marks are put together until a read takes them; a read of an item with no
  meta held, a page's read of an item nothing holds, a page's refresh and a mark whose reason is not known
  read all seven.
- **The event-to-part map** (`EVENT_PARTS`, `PULL_ACTION_PARTS`, `eventParts`):

  | Feed event | Parts read |
  |---|---|
  | `IssueCommentEvent` | discussion |
  | `PullRequestReviewEvent` | reviews, comments |
  | `PullRequestReviewCommentEvent` | comments, reviews |
  | `PullRequestReviewThreadEvent` | comments |
  | `IssuesEvent` (on a pull request's number) | meta |
  | `PushEvent` to a held pull request's own branch | meta, files, commits, checks |
  | `PullRequestEvent` `synchronize` | meta, files, commits, checks |
  | `PullRequestEvent` `closed`, `reopened`, `edited`, `(un)assigned`, `(un)labeled`, `review_requested`, `review_request_removed`, `ready_for_review`, `converted_to_draft`, `(de)milestoned`, `(un)locked`, `auto_merge_enabled/disabled` | meta |
  | `PullRequestEvent` `opened`, or any action not listed | all |
  | Any other type that names an issue or pull request | all |

  Every event naming an item since the last one seen counts: their parts are put together
  (`feedMoves(...).numbers.get(n).parts`).
- **The clock** asks each pull request also for `mergeable`, `mergeStateStatus` and `reviewDecision`
  (scalars, no extra rate-limit points), sent with the `merge-info-preview` media type because
  `mergeStateStatus` was introduced behind that preview (gh sends the same). A GitHub that refuses the
  fields fails the whole query, so the service asks again without them and keeps doing so for the life of
  the process (`/github/status` `clock.fields: "plain"`, `plainBecause`); mergeability is then seen only by
  the hourly revalidation. What a moved clock reads (`clockParts`): a new head, meta + files + commits +
  checks; the rollup, checks; the state, `updatedAt` or a mergeability that settled, meta; the decision,
  reviews + meta. Mergeability moving to UNKNOWN is GitHub recomputing after its base moved and reads
  nothing; the answer that follows does. An item's first clock (`why: clock-first`) reads it whole, because
  nothing says what it showed before, and schedules no recheck.
- **What a meta read says** (`metaParts`, when the meta part came back changed): GitHub's counters are kept
  beside it (`comments`, `review_comments`, `commits`, not in the detail, so the pushed shape is unchanged).
  A new head reads files, commits and checks (a push to a fork, which no feed of ours carries); a new base,
  files and commits; a moved size, files; a moved counter, its part (so a comment is read from the clock's
  `updatedAt` within 20 s even when the feed is late); a changed list of requested reviewers, reviews; an
  `updatedAt` that moved with nothing else in meta (a review with no inline comments), reviews.
- **Rechecks** repeat only the parts of the read that found nothing (`recheckParts`), once, 15 s later.
- **Revalidation** is per item: an open pull request or issue is read whole an hour after its last whole
  read (`fullAt`, kept on disk); a closed or merged one never (the clock and the feed still watch it).
- **Other marks.** dev-api's events poll (`POST /github/mark`, `why: events-poll`) reads meta and what meta
  says, since what its light read compares (`updatedAt`, head, checks) is what the store's own clock reads
  every 20 s. A write is confirmed (3, 10, 30 s) by reading only the parts its own edits touched, with meta
  (`writeParts`; a re-run reads checks; a branch removed reads all). The viewer's pending review comments are
  read with the reviews or the inline comments, and kept by a read of neither.
- **`/ci` from the store.** The check-runs part keeps `id` and `output` (`title`, `summary` cut at 600,
  `annotations_count`), the status part `id` and `description`; parts carry a `shape` (`PART_SHAPE`: meta,
  checkRuns and statuses are 2) and one held in an older shape is read without its ETag the next time it is
  read. `GET /github/ci/{o}/{r}/{n}` answers `{pr, sha, checks}` from the parts, in exactly the shape the
  three live reads gave (a test runs the old code against the same fixtures): no GitHub call for a held pull
  request whose checks have finished; while some still run, the two check resources are read again first, at
  most every 15 s (a run that fails after another already has moves no rollup, so the clock cannot see it); a
  pull request nothing holds is read whole and held 30 minutes, like a page's read; checks held in B1's shape
  are read once; an issue's number is a 404. The read is the store's, as the standing owner, where it was the
  caller's: the same person on this cluster. One check's detail and log are read live, as before.
- **Kept on disk.** Each item's file also keeps the clock its detail is known to show (the one its last read
  began under) and `fullAt`, and a load restores the pending review comments and an issue's read (B1 saved
  them and did not load them, which was harmless while every read was whole). A restart reads only what moved
  while nothing was reading.
- **`/github/status`** gains `readsBy` (reads by reason: `clock`, `clock-first`, `feed`, `recheck`,
  `revalidate`, `events-poll`, `confirm`, `write`, `refresh`, `asked`, `ci`, `new`), `partReads` (by part,
  `issue` for an issue read), `parts` on each `recent` change and `waiting` item, `clock.fields` and
  `plainBecause`, and `revalidate` `{every, open, closed, marked}`. Additive: no answer changed shape, so the
  service stays version 3, its GitHub frames 1, and `EXT_SERVICES_SINCE` is as it was.
- **The browser.** `linkedPullRequest` and `branchPullRequest` (github.ts, two GraphQL queries with the
  person's token) are deleted, with `noteBranch`, which only fed the second. The rail passes the status's
  `pr` to the PR tab (`(status && status.pr) || pr`), the tab opens its pull request when the status names
  one later, and workspace-status.ts's own derivation (only for a dev-api that does not derive statuses)
  takes the pull request the status last named. The status already carried it: dev-api's tick sets a fix's
  `pr` from `linkedPullRequestOf`/`branchPullRequestOf` (every tick while there is none, every 15 minutes
  after), with `title` and the PR link.
- **Sizes.** dev-api unchanged at 698,055 bytes (721,890 as the PUT carries it, measured as the size test does);
  external-services-api 138,278 (143,041), up from 127,945 (132,377).
- **What the counter should show.** Idle, the service's GitHub calls are now the clock (3 GraphQL a
  minute), the feeds (about one 304 a minute a repository), dev-api's events poll (GraphQL) and
  revalidation, which falls from every held item every 10 minutes (about 9 REST calls a pull request, 1
  GraphQL an issue) to the open ones once an hour; a hint costs the parts it names (1-4 calls, often 304s)
  where it cost 9 and 9 again for its recheck; a red Focus card's `/ci` costs nothing where it cost 3. The
  calls dev-api makes through the narrow routes for an open PR page (review threads, files at a ref) are not
  this step's and still count.
- **Rollout.** Only the service's source changes, so only external-services-api rolls (and the page bundle
  ships); no RBAC, Deployment, route or version change; the agent seed is untouched, so agents-api is not
  restarted and the agent pod does not roll. Every item's file predates B4a, so on its first clock each held
  item is read whole once (about 9 REST calls a pull request, its meta and check parts without ETags because
  their shape changed; 1 GraphQL an issue), three at a time; that is what every B1-B3 restart cost, and from
  then on a restart costs only what moved. An older tab keeps its own linked-PR lookups until it is
  reloaded.
- **Rolling back** to B3: B3's service ignores the new fields in the files and parts (`clock`, `fullAt`,
  `shape`, `counts`, the runs' `id` and `output`) and reads `/ci` live again; nothing to clean up.
- **Not covered.** The new clock fields and the preview media type are unverified against GitHub until the
  release; the fallback keeps the clock working if they are refused. A comment edit moves no counter and may
  not move `updatedAt`; it is read when the feed reports it or at the hourly revalidation.
- **To verify, passively (no activity on the owner's repositories).** Read-only, after the `dev-system` pods
  have settled and the first-clock reads are done (`/github/status` `waiting` empty, `readsBy['clock-first']`
  about the number of held items):
  - **The counter:** dev-api's `GET /system/external-services-api?minutes=10`, `calls`: `github:rest GET`,
    `github:graphql`, `github:304` a minute, against B1's 6.3, 4.3 and 3 at idle; take a second reading with a
    workspace's PR page open.
  - **The reads:** dev-api's `GET /github/status`: `clock.fields` is `mergeability` (else `plainBecause` says
    why); `partReads` grows mostly in `meta`, `checks` and `discussion`, `files` and `commits` only with
    pushes; `readsBy.revalidate` grows by about the open items an hour, `revalidate.closed` are never read.
  - **A real change landing:** pick a held open pull request in a busy shared repository (rancher/dashboard)
    that other people comment on, review and push to. Note its `rev` and `changedAt`
    (`GET /github/items/{owner}/{name}/{n}`) and watch `/github/status` `recent`. Someone else's comment shows
    as `{why: feed, parts: [discussion]}` or `{why: clock, parts: [meta, discussion]}` (whichever saw it
    first); a review as `[comments, reviews]` (feed) or `[meta, reviews]` (clock); a push from a fork as
    `{why: clock, parts: [meta, files, commits, checks]}`; CI finishing as `{why: clock, parts: [checks]}`; a
    merge to the base branch as `{why: clock, parts: [meta]}` on the open pull requests whose mergeability it
    changed. The item's `changedAt` less the comment's or review's time on GitHub is the latency (about 20 s
    by the clock, up to about 60 s plus GitHub's event delay by the feed).
  - **`/ci`:** with a red Focus card showing, `github:rest GET` does not move when the card or its
    neighbours draw.
  - **The page:** opening a fix workspace's PR tab adds no `github:graphql` to `window.__devCalls.report(5)`,
    and the tab shows the pull request the rail's status names.

### B4b, as built (step 16: queues from dev-api; the browser stops calling GitHub)

- **Where.** dev-api: `dev-api/my-work-queue.mjs` (pure: the display fields, the grouping, the poll's
  standing, the read allowlist; and `myWorkReads`, a factory over `graphqlPartial` and `ghRest` holding
  the side reads, the pickers and the tracked issues) and a "My Work's queues" section of `server.mjs`
  (the routes' bodies, the publish, the Jira queue's hold). `jira-queue.mjs` (package root) is the Jira
  queue's one definition, which dev-api and the page both build it with. external-services-api: the
  `set-issue-status` write (`ext-api/github-service.mjs`, `ghIssueStatusMove`). The page: `github.ts`
  reads everything from dev-api, `my-work-standing.mjs` says how a queue stands, `priority.ts` has
  `rankInputs`.
- **The GitHub queue, `GET /my-work/queue`.** The events poll's answer. Its four searches (`assigned`,
  `requested`, `reviewed`, `authored`: `watchQueries`, unchanged, the same `user-review-requested`,
  `-author` and `archived:false` My Work used) decide who is in which section, in each search's own
  order (`lightGithubRead` now keeps `order`, saved as `auto.state.github.members`). Its whole read of an
  item (`GITHUB_NODES_QUERY`) gained what a row draws: the decision, the closing issue, the size,
  `bodyText`, `latestReviews`, the head commit's checks one by one (aliased `myWorkHead: commits(last: 1)`),
  a team asked for review by name, and for an issue its milestone and the `ASSIGNED_EVENT`s.
  `myWorkShow` folds those into the item's snapshot as `show` after each round; an item held without
  them (every item held before B4b) is read whole once (`itemsToRead`'s `reread: myWorkShowStale`),
  which is not counted as moved, so it marks nothing and moves no stage. `myWorkQueue` assembles:
  `{shape: 1, login, checkedAt, poll: {state, reason}, counts, reviewing, mine, issues, unassigned,
  unassignedError, projectStatusError, missing}`. `reviewing` is `requested` then `reviewed`, each item
  once (the request wins, `reviewRequested` says which), none of the person's own; `mine` is
  `authored`; `issues` the issues of `assigned`, each with its board status; rows in exactly the shape
  `GithubPr` and `GithubIssue` had (checks deduplicated to each check's latest attempt, failing runs
  by workflow run). `poll.state` is `ok`, `late` (no answer for ten minutes), `failing`, `waiting`
  (external-services-api in a rollout's window) or `never` (no sets yet), with no clock in the reason,
  so time alone is not news; `missing` counts rows drawn without their fields or not held at all.
- **The side reads, five minutes.** The unassigned pool (`repo:rancher/dashboard ... no:assignee
  sort:created-desc`, a hundred) and the assigned issues' board statuses (`assignee:@me`, read:project
  scope, a missing scope said by name) are the page's own queries, read by dev-api as nobody in
  particular (the poll's identity) and held five minutes (a failure one), read first when never read,
  else served held and read again behind; one that brings something new pushes the queue.
- **The push.** The topic `/my-work/queue` (floor a minute): published after every poll
  (`myWorkQueuePublish` in its `finally`), when a side read moves, and after a board status is set; the
  hub sends only what moved. The poll itself is woken, as before, by the store's `concerns` frames, and
  now also within 5 s of any page write through `/github/write` (`myWorkWritten`; not while waiting out
  a rate limit), so a merged pull request leaves My Work in seconds. `POST /my-work/queue/refresh` (My
  Work's Refresh) polls now on the lease holder and reads the side reads again.
- **The Jira queue, `GET /my-work/jira/queue`.** `myself` and one search per filter through
  `jiraFetch`, held a minute and shared (`?fresh=1` for Refresh), in the shape `jiraQueue()` returned; a
  4xx from `myself` is `configured: false`, anything else is thrown (the 503 that says so). Watchable
  (floor a minute): My Work's Jira tab watches it while open. B2 had left this to the page.
- **One ranking.** `rankInputs()` (priority.ts) builds `priorityQueue`'s input for both My Work's
  Priority tab and Focus: the queue scoped to Focus's `repos`/`without` (filtered, since dev-api's queue
  is every repository and up to 500 a search), statuses with the agent as it is now (`agentOf`), the
  advisories and bumps, Focus's weights and manual tasks. `weightOf(rule, weights)` is pure: the
  module-level `weights` each call used to overwrite is gone, and `released` and `manualItem` take
  Focus's weights. So the Priority tab is the deck's order before the deck's own filters.
- **The browser's GitHub calls, removed** (all through dev-api now): the queue's five searches and the
  board-status query (`myWork`, `issueStatuses`), `setIssueStatus`'s query and mutation (now
  `/github/write` `{action: 'set-issue-status', item, wanted}`), `reviewerPool` and
  `collaboratorIdentities` (`GET /github/collaborators`), `searchGithubUsers` (`GET /github/users`),
  `rancherReleases` (`GET /github/releases`), `githubLogin` (`GET /github/viewer`), `issuesByNumber`
  (`GET /github/issues`), `prBodyNow` and reviews.ts's reads for a review's anchors and a merge's
  checks (`GET /github/read`, live, allowlisted: a pull request, its files, a commit's check runs and
  status), and the unused `pullRequest`. `api.ts`'s `githubToken()` is gone. **Kept:** Settings shows
  and saves `GH_TOKEN` (`secretValue`, generic), and `migrateGithubToken`, which only Settings calls,
  reads it once to fold the old Secret in. There is no Settings token check today, so the page makes no
  call to api.github.com at all; `tests/refactor-stepB4b.test.mjs` lists every remaining direct call or
  token read in the page's sources and allows only those.
- **New dev-api routes** (all in its OpenAPI document): `GET /my-work/queue`, `POST
  /my-work/queue/refresh`, `GET /my-work/jira/queue`, `GET /github/viewer`, `GET /github/read?path=`,
  `GET /github/collaborators?repo=` (10 min), `GET /github/users?q=&limit=` (10 min), `GET
  /github/releases?repo=&limit=` (10 min), `GET /github/issues?repo=&numbers=` (1 min). No existing
  route, answer or topic changed; `/github/write` gained the action.
- **Version.** external-services-api 4 (`EXT_HTTP_VERSION`), for `set-issue-status` only:
  `EXT_SERVICES_SINCE.issueStatus` 4, so a B4a service answers a board status with the 503 "it speaks
  version 3, and an issue's board status is served from version 4" and everything else as before. Its
  GitHub frames stay 1. agents-api's VERSION and the agent pod's hashed files are unchanged.
- **Sizes.** dev-api 729,818 bytes (754,659 as the PUT carries it), up from 698,055 (721,890): B4b's
  pieces are 30,471 (`tests/b4b-share.mjs`, which the B1 and B2 size tests now measure out, as B2's
  measures B3's helper out). external-services-api 142,248 (147,137), up from 138,278 (143,041).
- **What changes for the person.** The GitHub tables update when dev-api's poll moves them (every 3
  minutes, sooner on a feed's concern or a page's write) rather than on the page's 30 s timer while it
  was open; a check that fails while the rollup was already red is seen at the next whole read (the
  poll's every fifth, 15 minutes) rather than in 30 s. A pull request section with more than 25 items
  shows all of them (the page asked for 25). The Priority tab ranks with Focus's weights, tasks and repositories.
- **Rollout.** The page writes external-services-api first, then dev-api. **A new page meeting an old
  dev-api** (404 on the new routes): My Work shows "The in-cluster API (dev-api) is older than this page
  and does not serve the queue yet ..." over the tables it drew on an earlier visit, or where they
  would be, never empty tables; the Priority tab's empty text says GitHub's half could not be read;
  Focus's empty deck says "The queue is not available" with the reason (and its header says so over
  a non-empty deck). The Jira tab assembles its queue itself through the `/jira/rest/...` passthrough,
  as before. In the same window the pickers offer no suggestions (a typed login still works), the
  create form offers only the floating Rancher tags, followed issues drop out of the tracker, a review
  cannot be submitted and a checklist box cannot be ticked (their live reads 404), and a board status
  is not set (the fix still starts and says why). **A new dev-api before the new service** answers a
  board status with the version 503; everything else works against a B4a service. **An old page against
  the new dev-api** keeps calling GitHub itself, as it did; every route and topic it uses is unchanged
  (the Jira passthrough included). On its first poll the new dev-api reads every held item whole once
  (about one GraphQL call per 25 items) and the queue says `never` until then, a few seconds after
  start (or until the old process's lease runs out, up to 45 s).
- **Rolling back** to B4a: B4a's dev-api ignores `members` and `show` in `state.json` (its next poll
  drops `members`; `show` rides along unread), and B4a's page calls GitHub itself again. A B4b service
  next to a B4a dev-api serves it as before. Nothing to clean up.
- **To verify (read-only), after the `dev-system` pods have settled.** Before the release, note today's My
  Work: each section's count and its PR and issue links (Reviewing, My PRs, Issues, and the Priority
  tab's top rows). After it, from the page:
  - **The same set.** My Work's Reviewing, My PRs and Issues tables list the same PR and issue links as
    before (in a different order where a table sorts by its own columns); a pull request section that
    had exactly 25 before may now have more, which is GitHub's own count. `GET /my-work/queue`'s `counts` should
    equal the four searches GitHub answers directly (`assignee:<login> is:open archived:false`,
    `user-review-requested:<login> -author:<login> is:open is:pr archived:false`, `reviewed-by:<login>
    -author:<login> is:open is:pr archived:false`, `author:<login> is:open is:pr archived:false`), and
    `reviewing` + `mine` + `issues` the links those searches return (issues: the `assigned` ones that are
    issues; `reviewing` less the person's own); `missing` 0 and `poll.state` `ok`.
  - **No GitHub from the page.** With My Work and then Focus open for a few minutes,
    `window.__devCalls.report(5)` shows no `github:` key at all (before B4b: `github:graphql` from
    every My Work and Focus load and its 30 s timer, and `github:rest GET` from the pickers).
  - **The counters.** dev-api's `GET /system/calls` still has no `github:*` key; `GET
    /system/external-services-api?minutes=10` shows the poll's `github:graphql` (a light read every 3
    minutes, plus whole reads of what moved) and about two more every five minutes while My Work or
    Focus is open (the pool and the board statuses).
  - **The push.** On Focus, the deck's GitHub cards change without a reload within about three minutes of
    a change on GitHub (a review requested of the person, their pull request merged); My Work's tables
    the same. A board status set by Start fix shows in the Issues table at once.
  - **Jira.** My Work's Jira tab draws the same categories, counts and links as before, and dev-api's
    `GET /system/external-services-api` counts its `jira:rest GET` about six a minute while the tab is
    open and none after leaving it.

### B4c, as built (step 20 in shadow: the store's changes as events, beside the poll)

- **What it is.** Step 20 makes the automations' GitHub events from the store's own changes (its old
  detail against its new) instead of the events poll's second read of every moved item as GraphQL
  nodes. B4c builds that generator and runs it in shadow: made by the lease holder from
  external-services-api's change stream, written to its own log, never put to an automation, and
  compared with what the poll recorded. The poll, `GITHUB_NODES_QUERY`, `state.json`'s
  `github.items`, the queue's projection and everything that records or fires are as they were; the
  switch (deleting the GraphQL diff, moving the queue) is a later step, taken after the shadow has
  matched the owner's real traffic.
- **Where.** dev-api: `dev-api/automation-shadow.mjs` (pure: `SHADOW_RULES`, `shadowSnapshot`,
  `shadowItemEvents`, `shadowCompare`) and a section of `server.mjs`, "The events shadow (step B4c)"
  (the log, the state, the frame follower, the reads, the tick, the route). external-services-api:
  `isWanted` (`ext-api/github-store.mjs`), the watch half of `ghStoreWanted`, `ghStorePeek`, and one
  guard in the feed tick (`ext-api/github-service.mjs`). `followGithub` hands each frame to
  `shadowFrame` after `githubFrame`, which is unchanged.
- **The store holds the watch set.** `isWanted` is true for an item with a role in `watch` (the
  poll's roles, which dev-api already sent in `PUT /github/wanted`), so the store creates, reads and
  keeps every item the poll watches, not only workspaces' and pages' (53 held at B4b; the poll
  watched 139). dev-api now also sends each watch entry's `kind`, so the store does not spend a clock
  query finding it out. Without a role the item is let go as before.
- **The generator** is the poll's `itemEvents`, rule for rule, re-pointed at the store's detail: the
  same names, subjects, keys' logic, new-item rules (`review-requested`, else `assigned`, else
  `opened`; history is not news), cap and payload facts. What each rule reads:

  | Event | From the store's detail |
  |---|---|
  | `*.assigned`, `*.unassigned` | `meta.assignees` |
  | `pr.review-requested` | `meta.reviewers` (`requested_reviewers`: people, not teams, as `user-review-requested`) |
  | `pr.opened` | `meta.author`, on an item new to the shadow |
  | `*.closed`, `*.reopened`, `pr.merged` | `meta.state`, `meta.merged`, `meta.mergedAt`; an issue's `stateReason` |
  | `pr.ready-for-review`, `pr.converted-to-draft` | `meta.draft` |
  | `*.title-edited`, `*.body-edited` | `meta.title`, `meta.body` (by hash) |
  | `*.labeled`, `*.unlabeled` | `meta.labels` |
  | `pr.commented`, `issue.commented` | `discussion` (an issue's `comments`, its last 30, as the poll's window) |
  | `pr.review-commented` | `reviewComments`, not pending |
  | `*.comment-edited` | either list, by a body that changed (the store keeps no edit stamp) |
  | `pr.reviewed` | `reviews` (author, state, submittedAt): APPROVED, CHANGES_REQUESTED, DISMISSED |
  | `pr.pushed` | `meta.headSha`, `commits` (sha, message, login, date) |
  | `pr.checks-passed`, `pr.checks-failed` | `meta.ci` as a rollup: failing wins, then pending, else success |

  Comment urls are GitHub's anchors (`#issuecomment-<id>`, `#discussion_r<id>`); comment ids are
  REST ids where the poll's are GraphQL node ids, and every shadow event's key is prefixed `shadow|`,
  so no shadow id is ever a poll id. The person's own latest review's commit (for `myReview`,
  `newCommits`, `commitsSince`, which review-new-commits reads) is not in the store's reviews, so it
  is the head when the review was first seen if the head did not move in the same read, else the
  newest commit made no later than the review.
- **What stays on the poll, and why.** A **COMMENTED `pr.reviewed`**: the poll makes one only when the
  review has a body (a reply in a thread is a COMMENTED review with none, and is its comment's
  `pr.review-commented`), and the store keeps no review body. `SHADOW_RULES['pr.reviewed']` is `part`;
  the comparison counts these as `expected` only-poll. APPROVED, CHANGES_REQUESTED (address-feedback's)
  and DISMISSED come from the store. Every other name is `store`. Not a gap after all: the DD-6 risk
  about `reviewThreads` resolution, since no event reads it (`GITHUB_NODES_QUERY` asks no
  `isResolved`).
- **What the store cannot see, by item or by field** (`SHADOW_RULES[name].note`, served with the
  comparison): a pull request's lists are its first REST page, oldest first, so on one with more than
  100 conversation or review comments a new one is not in the store (`shadow.capped` names those
  items; an entry that slides into a full page is not announced); an edit moves no counter, so
  `*.comment-edited` is seen when the item's comments are next read (its clock or feed, else the
  hourly revalidation) where the poll's whole read every 15 minutes saw it; the checks rollup is
  approximated from the latest run per check (a cancelled or action-required run is neither pending
  nor failing to the store, where GitHub's rollup may call it a failure); payload only: no actor on
  `pr.merged` (no `merged_by`), no `editedAt` on `*.body-edited` (its `at` is the item's `updatedAt`),
  no review id, url or body on `pr.reviewed`.
- **Coverage.** The shadow covers what the poll covers: items with a watch role or a workspace (an
  item held only because a page looked is not read). A pull request the store did not hold before the
  poll found it (a first review request on one nobody has a workspace for) is announced when the store
  first reads it, so after the poll: about the wanted tick (15 s) plus the read. One the store already
  held (a re-request, a push, a review on a watched one) is seen by its 20 s clock or 60 s feed, so
  usually before the poll's 3 minutes.
- **The baseline.** The first time the shadow runs (no `shadow-state.json`) everything held or watched
  then is read quietly, as the poll's first round is, so the release that starts it is not a burst. A
  later restart, a reconnect or a new lease holder reads only the items whose rev moved across the
  gap, and forgets the ones the store let go (whose return is news again).
- **Its files**, on the workspaces disk beside the poll's: `.automations/events-shadow.jsonl`, the
  newest `AUTO_EVENTS_KEEP` (2000), appended and cut back as `events.jsonl` is, each event with
  `seenAt` (when the shadow made it) and `via` (the store's reason: clock, feed, revalidate, write...);
  `.automations/shadow-state.json`: the baseline, a snapshot per covered item (rev, gen, hashes of
  bodies, review keys, commits, checks, roles), and `pollSeen`, when the holder saw each of the poll's
  GitHub events land (its next 5 s look; 0 for one recorded before it was looking, whose `at` stands
  in). Never evaluated: the section names nothing that evaluates, records into `events.jsonl` or starts
  a run, and a test runs it against fakes that fail if it does.
- **The comparison, `GET /automations/events/shadow`** (in dev-api's OpenAPI document). Pairs the
  poll's GitHub events with the shadow's by name and subject, within `?tolerance=` seconds (900) of
  when each side saw its change (the same `at` wins, so two comments on one item pair with their own),
  over `?hours=` (24, at most 336) or `?since=`, never before the shadow's baseline. `report`:
  `totals` (`poll`, `shadow`, `matched`, `onlyPoll`, `expected`, `onlyShadow`), `latency` in seconds
  (count, min, median, p90, max, `shadowFirst`; the shadow's time less the poll's, so negative is the
  shadow first), `byName` (the same per name, with its rule), `facts` (on each pair, agree or differ on
  `roles.assignee|requested|reviewer|author`, `draft`, `state`, `newCommits`, `myReview.state`,
  `review.state`: what the owner's automations' conditions read), the newest 30 of each side unmatched
  (only-poll with why it was `expected`), and `unruled` (a name the poll made that no rule covers).
  `shadow`: `recorder`, `baselined`, `since`, `login`, `items`, `capped`, `unread` (baseline items not
  yet read), `kept`, `newest`, and the process's `queued`, `peeks`, `notHeld`, `errors`, `lastError`,
  `waiting`. `rules`: SHADOW_RULES. `?events=n`: the newest n shadow events whole.
- **Peek.** `GET /github/items/{o}/{r}/{n}?peek=1` answers what is held without reading GitHub or
  holding the item longer (a page's read holds it 30 minutes), less the files' patches and the review
  comments' hunks; 404 when nothing is held. external-services-api is version 5 for it
  (`EXT_HTTP_VERSION`, `EXT_SERVICES_SINCE.githubPeek` 5): a B4b service would take the parameter for a
  page's read and read GitHub. Its GitHub frames stay 1.
- **The poll's wake-ups stay as they were.** A feed's `concerns` frame (which pulls the poll forward)
  is sent only from a repository that has a workspace's or a page's item, the feeds read before B4c;
  one read for the watch set alone wakes nothing. The switch removes this guard.
- **Pinned unchanged** (`tests/refactor-stepB4c.test.mjs`, against 037c7ef8): the poll's output on the
  fixtures (every GitHub name, through `githubRound`), `automation-events.mjs`, `automation-rules.mjs`,
  `GITHUB_NODES_QUERY`, `pollGithubEvents`, `lightGithubRead`, `recordAutoEvents`, `autoAppend`,
  `githubFrame` and the automations tick.
- **Tests.** The same change for every one of the 30 GitHub names, rendered as the poll's nodes and as
  the store's detail (built by the store's own `PART_FROM` and `assemblePull`, `tests/b4c-fixtures.mjs`),
  gives the same names and subjects, and the same actors, times, comment urls and payload facts but for
  the gaps above. A replay of the 432 GitHub events the cluster recorded from 2026-11-10 to 2026-11-14
  (`tests/b4c-corpus.mjs`: name, subject, and whether the actor was the person, nothing else), each
  synthesized from its name and run through both. Also: the baseline, a COMMENTED review, a full page,
  `newCommits` after a push, the comparison, the section against fakes, the service's hold, peek and
  wake-ups, the version, the route and the spec.
- **Sizes.** dev-api 760,471 bytes (786,336 as the PUT carries it), up from 729,818 (754,659): B4c's
  pieces are 30,323 (`tests/b4c-share.mjs`, which the B1, B2 and B4b size tests now measure out) and 330
  scattered. external-services-api 143,846 (148,799), up from 142,248 (147,137). agents-api's VERSION,
  `boot.sh`, `terminal-tools.sh` and `tmux.conf` unchanged.
- **What it costs.** Once, at the release: every newly held watch item read whole (about 86 items: a
  pull request about 9 REST calls, an issue one GraphQL), three at a time. From then on: the clock asks
  for 139 items in two queries every 20 s where it asked one (about 3 more GraphQL a minute), a feed a
  minute for each repository that only the watch set brings (mostly 304s), the open items' hourly
  revalidation (conditional reads, mostly 304s, which do not count against the rate limit), and what
  moves. In dev-api, one call to the service per moved item (`http:external-services-api...` in `GET
  /system/calls`), and at the release one per held item. The poll still reads the same GitHub as before:
  during the shadow a moved item is read twice, as it was before B4c.
- **Rollout.** The page writes the service first, then dev-api. **The new service before the new
  dev-api** (or beside a dev-api whose write failed): the old dev-api sends the watch without kinds, so
  the store finds each kind with a clock query, and holds and reads the watch set all the same; nothing
  is made in shadow. **The new dev-api before the new service:** every peek is the 503 "it speaks version
  4, and the GitHub store's held items for the events shadow is served from version 5"; `shadow.waiting`
  says so, the shadow asks again every 30 s and reads what it queued once the service is new (the
  service's restart reopens the stream, whose `full` frame starts the baseline). The first baseline
  needs the poll's own (`state.json`'s `baselined`) and a `full` frame; until then the shadow keeps
  nothing. An older tab changes nothing: no page code changed.
- **Rolling back** to B4b: B4b's service holds only workspaces' and pages' items again (it ignores the
  kinds, and lets the watch-only items go once the half hour it keeps what it loads from disk is up),
  and B4b's dev-api neither peeks nor writes the shadow's files. Delete `.automations/events-shadow.jsonl` and `.automations/shadow-state.json`
  from the workspaces disk if wanted; nothing reads them.
- **To verify (read-only), and when.** After the `dev-system` pods have settled:
  - **After an hour:** `GET /automations/events/shadow?hours=1`: `shadow.baselined` true, `unread` 0 (every
    watched item read once), `waiting` '', `errors` 0, `recorder` the lease holder, and `totals.onlyShadow`
    near 0 (no burst from the baseline). `GET /github/status`: `items` about the poll's watched count
    (139 at B4b) plus the workspaces', `waiting` empty. `GET /system/external-services-api?minutes=10`:
    `github:graphql` up by about 3 a minute on B4a's idle 3.3, `github:rest GET` back near B4a's 3.7 once the
    first reads are done.
  - **After a day:** the first `byName` numbers; read every `onlyPoll` that is not `expected` and every
    `onlyShadow` (each names its item and url), and the `capped` items.
  - **After a working week (7 days), to decide the switch:** `?hours=168`. The corpus's rate was about 4
    GitHub events an hour, so a week is about 650: about 50 `pr.review-requested`, 70 `pr.pushed`, 90
    `pr.reviewed`, 12 `issue.assigned`. Safe to switch when, for each name an automation listens to
    (`pr.review-requested`, `pr.pushed`, `pr.reviewed`, `pr.ready-for-review`, `issue.assigned`),
    `matched` is at least 95% of `poll` less `expected` and every remaining only-poll and only-shadow is
    explained by a note in `rules`; `facts` agree on at least 95% of pairs for `roles.requested`,
    `roles.author`, `roles.reviewer`, `draft`, `newCommits`, `myReview.state` and `review.state`; and
    `latency` is at most about +60 s for `pr.review-requested` and `issue.assigned` (the new-membership
    path) and negative for the rest. The switch also needs, before it deletes the poll's diff: the
    store's reviews to keep `body` and `commit_id` (the COMMENTED review and an exact `newCommits`),
    the last page of a long list, the concerns guard removed, and the poll's own events' ids, which the
    store's will not repeat, not to be recorded twice at the boundary.

## Step C: ui-aggregator-api

### C5, verified (0.3.792)

- All four of the page's streams opened through `streams/<kind>/proxy`, `__devCalls.streams()` recording
  `path: 'ui-aggregator-api'` for each: the hub and the terminal and chat sockets 101, the agents' event
  stream 200 with `X-State-Api: 3`. The aggregator logs one line per open with the person and the route,
  never the ask, answered in 2-13 ms. The asks survived in the path (the terminal opened at 159x47; the
  chat's `proj`, `home` and `cli` read back).
- Typing echo in a throwaway conversation's terminal, through the aggregator: 20/20 echoes, median 7.3 ms,
  p90 10.1 ms, max 12.9 ms (A5b, through dev-api alone: 7.7 and 11.6). The new hop costs nothing measurable.
- The pushed chat through the aggregator: the user's line on the page 3 ms after send, claude's reply at
  2.3 s; two idle minutes with the chat open made no `/agents-api/chat` polls.
- Refusals: a plain GET of a socket's path 426, an unknown kind 404, another namespace 404, a POST 405.
- SubjectAccessReviews for `get streams/proxy` named hub, chat, terminal and agents: a user with only the
  authenticated groups refused all four, `user-r4mdd` allowed all four. `edit` carries the rule, `view` does
  not. dev-api's gate refused nothing and failed nothing.
- Still open: the workspace pod's own exec sockets (`pods/exec?container=work`, about four on a
  conversation page) are not a stream of this step and stay on the apiserver's road.

### C4b, verified (0.3.791)

- Discovery lists the five new resources, each with only its verb. The owner's secrets and credentials were
  only ever dry-run, and only after a throwaway Installation proved `dryRun=All` is passed through (a dry-run
  delete answered 200 and left it standing).
- Secret store: a dry-run patch of the owner's store answered 200 and its 11 key names were unchanged
  after; a store named for another principal answered 403 ("not one of user-r4mdd's principals"). Cloud
  credential `cc-48v8m`'s propagate flag, dry-run with the value it has: 200. A rancher credential with a
  malformed body: 422, nothing left behind.
- The throwaway Installation's real delete through `installations/<name>`: 200, its namespace gone in 45 s.
- SubjectAccessReviews: for each of the five verbs a user with only the authenticated groups is refused and
  `user-r4mdd` allowed. The aggregator counted six impersonated writes, all 200.

### C4a, verified (0.3.790)

- Through `devapis/<area>/proxy` with the owner's token: a conversation-listing refresh 200; a GET 405 and a
  route off the allowlist 404 (refused before dev-api). A throwaway workspace's create, prepare and delete all
  answered 200; its setup recorded `by: "user-r4mdd"`; its namespace was gone 45 s after the delete.
- The owner's own page writes already went this way: dev-api logged `user-r4mdd via ui-aggregator-api:` for
  prefs saves and a prepare and status refresh of `lte-pr-19838`; the aggregator counted 14 forwarded writes
  (12 answered 200, the two refusals above).
- Not exercised: a write past the apiserver's 60 s request timeout (the prepare was already done, 80 ms). The
  apiserver counts a `proxy` subresource as long-running, the same rule that let the services proxy carry
  10-minute prepares before; a first-time prepare through the aggregator is the place to see it.

### C3, verified (0.3.789)

- The sidebar drew the same 33 rows before and after (no "As of"); every read the page made of the list
  and the statuses was served by ui-aggregator-api with 200 (`window.__devCalls.reads()`).
- dev-api believed the aggregator's caller 15 times and refused none; 5 TokenReviews, none failed (about
  0.7 a minute). `GET /apis/ui.dev-extension.ourhome.dev/v1alpha1/workspaces` answers a `WorkspaceList` of 35.

### C2, verified (0.3.788)

- Discovery: `whoami[get,list]`, `workspaces[]` (a kind, no verbs), `workspaces/scale[get,patch,update]`; the
  APIService Available, `/apis` discovery 200.
- On a throwaway workspace, through Rancher with the owner's token (the request the page makes): reading
  `workspaces/<ws>/scale` answered the Scale (replicas 1); a merge patch to replicas 0 answered 200 and the
  Deployment went to 0. The aggregator logged `as user-r4mdd: PATCH .../deployments/dev-lte-c2-check/scale
  (patch replicas 0) answered 200 in 14 ms` and counted 1 impersonated write and 1 read, nothing refused.
- Proof the write was the caller's: a SubjectAccessReview says the aggregator's own account may patch
  neither `deployments/scale` nor `workspaces/scale`, so the 200 was authorized as the impersonated user.
  SubjectAccessReviews also say `user-r4mdd` may patch both and a user with only the authenticated groups
  may patch neither.
- Not a witness: the scale write left no `managedFields` entry for any manager on these Fleet-applied
  Deployments (k3s 1.36 lists only `fleetagent` and `k3s`), so who made a write is read from the
  aggregator's log, not from the object.

### C1, verified (0.3.786)

- The aggregator's own Deployment Ready (1/1), serving release 0.3.786; the APIService
  `v1alpha1.ui.dev-extension.ourhome.dev` Available (Passed), a caBundle, no `insecureSkipTLSVerify`.
- `whoami` through Rancher with the owner's token: `user-r4mdd`, groups `system:authenticated` and
  `system:cattle:authenticated`, extras `principalid` (`github_user://55104481`, `local://user-r4mdd`),
  `requesthost`, `requesttokenid` and `username` (`codyrancher`, `admin`); `frontProxy: system:auth-proxy`.
  Discovery lists `whoami`. Settings says "The cluster knows you as user-r4mdd (...)".
- A forged `X-Remote-User` through the apiserver's service proxy: 401. The TLS Secret is `kubernetes.io/tls`
  with its four keys.
- A throwaway workspace's namespace deleted completely 45 s after the delete, with the APIService
  registered (an unavailable APIService would stall every namespace deletion, the reason C1 is its own
  process).


ui-aggregator-api becomes the only thing the extension talks to for extension-specific actions: the
mapping and glue the UI needs, and every change to a Kubernetes resource. It is a Kubernetes aggregated
API (an APIService), so the apiserver authenticates the person (through Rancher, which impersonates the
logged-in Rancher user to the local apiserver) and forwards who they are. Installation stays in the page.

**It is its own process, not a module in dev-api's (decided 2026-11-15, before anything installed it).**
The partition said "in one process, split when there is a reason"; C1's build found two. While the
APIService is unavailable, discovery of its group fails, and while any group's discovery fails **the
namespace controller finishes no namespace deletion on the cluster**: so the aggregator's availability
must not follow dev-api's crashes and releases. And dev-api stood at 815 KB of its 900 KB budget with the
module in it. So ui-aggregator-api has its own Deployment, ServiceAccount, source ConfigMap, bundle and
size budget; dev-api is exactly as B4c left it. It is kept small and boring on purpose: every change rolls
it, and a process that does not come up is the stall above.

| # | Sub-step | Verification |
|---|---|---|
| C1 | The aggregated API as its own process, serving discovery and `whoami`: front-proxy authentication, its own TLS, readiness, installed by the page; Settings shows the answer. No call moves. | The APIService is Available; `whoami` through Rancher's proxy names the Rancher user; the Settings line says so; a request without the front proxy's certificate is refused (below). |
| C2 | Writes as the caller: an impersonating Kubernetes client in the process, and the first page write moved behind it. | The written object's `managedFields` (and the apiserver's audit, if on) name the Rancher user; a person without the right gets the apiserver's 403 through the page. |
| C3 | dev-api's interface over HTTP from the aggregator, and the page's dev-api reads behind the aggregator. | Page `dev-api:*` calls through the service proxy → 0 for the moved routes; the same answers through `/apis/<group>/<version>/...`. |
| C4a | The page's writes to dev-api: every one through the aggregator with the caller (a `devapis/proxy` subresource with an allowlist), recorded by dev-api where the write is recorded; the stage store and preferences move from Steve to dev-api routes. | No page write through dev-api's service proxy but the fallback; the caller in the stage record, the preferences, the setup and the review; a static test of every write site. |
| C4b | The page's remaining Kubernetes writes outside installation and step 11's reconcilers, impersonated through the aggregator, each an allowlisted resource and verb (as built below: five moved, automations to dev-api, the rest named exceptions). | No page write through Steve but the install step's, the named exceptions and the fallbacks; each moved write's 403 shown; the budget argued. |
| C5 | Streams: the hub's pushes, the chat and the terminals as WebSocket pass-throughs through the aggregator. | Typing latency within about 50 ms of A5b's (median 7.7 ms); a chat and the sidebar update as before; reconnects after a roll of either. |
| C6 | Narrow the audience: dev-api's page routes refuse callers that are not in-cluster services; per-person RBAC for the group's resources. | A direct read of a chat through dev-api's service proxy is refused (the A3 note); a Rancher user without the role gets 403. |

### C1, as built

- **Where.** `pkg/dev-extension/ui-aggregator-api/`: `server.mjs` (the process: an apiserver client with
  its own account, the service, a clock, a graceful stop; nothing else), `names.mjs` (the group, names,
  ports and paths; the page imports it too), `x509.mjs` (certificates, below), `front-proxy.mjs` (who is
  calling), `documents.mjs` (discovery and `whoami`, pure), `serving-cert.mjs` (the TLS decisions,
  pure), `aggregator.mjs` (the service: listener, readiness, ticks, state). Packed by
  `scripts/gen-ui-aggregator-api.mjs` through the shared packer into `ui-aggregator-api.generated.ts`
  (`UI_AGG_SERVER`); `tests/ui-aggregator-api-size.test.mjs` holds it under 60 KB as the PUT carries it,
  checks it has no comments and runs as a module, and that the committed bundle is current. The page:
  `ui-aggregator-install.mjs` (the objects and what the page owns of each), `api.ts`'s
  `ensureUiAggregatorApi`, `ui-aggregator.ts` (the client) and an About card in `pages/Settings.vue`.
  dev-api, its bundle and `scripts/server-bundle.mjs` are unchanged from B4c.
- **The seam for C3.** The service is `uiAggregator({ kube, log, version })`; dev-api's interface will be
  one more argument, an HTTP client built in `server.mjs` (dev-api's Service, with a token the pod mints
  for it), never a reach into dev-api's state. `documents.mjs`'s `uiAggAnswer` is where new resources
  route. Not built in C1.
- **The group: `ui.dev-extension.ourhome.dev`, version `v1alpha1`, APIService
  `v1alpha1.ui.dev-extension.ourhome.dev`.** A subdomain of the domain this cluster's Rancher is served
  from, so of one the owner controls; the product's name under it, and `ui.` for this service, so a later
  CRD group for the product (`dev-extension.ourhome.dev`) does not share a group-version with an
  APIService (the apiserver allows one or the other). Not under `cattle.io` or `rancher.io`, which are
  Rancher's to add groups to (it already has `ui.cattle.io` and `ext.cattle.io` here). Checked
  read-only on 2026-11-15: none of the 45 groups in `/apis` and none of the 52 APIServices is it or
  under `ourhome.dev`. `v1alpha1` because every shape here will move through C2-C6.
- **Authentication: the front proxy, and only it** (`front-proxy.mjs`, after Kubernetes' own
  request-header authenticator). The listener asks every client for a certificate and gives Node's TLS
  layer the front proxy's CA as the only CA a client certificate may chain to (`requestheader-client-
  ca-file` from `kube-system/extension-apiserver-authentication`). A request is a caller when its
  certificate chained, its common name is in `requestheader-allowed-names` (here `system:auth-proxy`,
  k3s's), and the username header named someone; the groups are every group-header line (Node's
  `headersDistinct`, so a comma in a group stays in it), the extra every header under the prefix (key
  lower-cased and percent-decoded). The header names come from the ConfigMap. No certificate, another
  CA's, a name not allowed, or no username is a 401 Status saying which ("...; call it through the
  apiserver instead"); nothing falls through to a bearer token or to anonymous. The apiserver's services
  and pods proxies present no client certificate (`CreateProxyTransport`: `InsecureSkipVerify` and no
  certificate, read in Kubernetes' source), so a request sent through them with forged `X-Remote-*`
  headers is refused too. The ConfigMap is read every ten minutes and again (at most once a minute) when
  a certificate is refused as untrusted, so a rotated front-proxy CA is picked up on the first refusal.
  No authorization of its own in C1: the apiserver has authorized the request before it forwards it.
  Two paths answer without the front proxy, and carry nothing secret: `/readyz` and `/status` (below).
- **Discovery and whoami** (`documents.mjs`). `/apis/<group>/<version>` is an APIResourceList with one
  resource, `whoami` (kind `WhoAmI`, cluster-scoped, verbs `get` and `list`), which `kubectl
  api-resources` lists; `/apis/<group>` is the APIGroup. The aggregator first asks `/apis` for the
  aggregated document (apidiscovery.k8s.io/v2); that is answered 406, which it treats as "not served"
  and falls back to the per-version list, converting it itself (kube-aggregator `handler_discovery.go`:
  anything but 304, 503 or a v2 200 falls back), so there is one document to get right. Its
  availability check is a GET of `/apis/<group>/<version>` as `system:kube-aggregator` in
  `system:masters` with the front proxy's certificate, every 30 s, and anything but a 2xx marks the
  APIService unavailable (`remote_available_controller.go`), so discovery answers any caller the front
  proxy vouches for. `GET /apis/<group>/<version>/whoami` (which the apiserver authorizes as `list
  whoami.<group>`) answers `{kind: WhoAmI, metadata.name: <username>, status: {userInfo: {username,
  uid?, groups, extra}, frontProxy}}`, shaped like SelfSubjectReview, or a `meta.k8s.io` Table when
  kubectl asks for one; anything else is a 404, a write or a watch a 405.
- **TLS** (`serving-cert.mjs`, `x509.mjs`), with the process's own account. It makes an ECDSA P-256 CA
  (ten years) and a serving certificate (one year, for `ui-aggregator-api.dev-system.svc`,
  `.svc.cluster.local`, `ui-aggregator-api.dev-system` and `ui-aggregator-api`; the aggregator dials
  `<service>.<namespace>.svc`) and keeps them in the Secret `dev-system/ui-aggregator-api-tls` (type
  `kubernetes.io/tls`: `tls.crt`, `tls.key`, `ca.crt`, `ca.key`, and `ca-previous.crt` while a replaced
  CA is still valid). Node has no call that writes a certificate and the service ships as one file, so
  `x509.mjs` writes the DER itself (basicConstraints, keyUsage, extKeyUsage, subjectAltName, key
  identifiers; UTCTime to 2049); a Go client was checked against it (kubectl, client-go's TLS as the
  aggregator uses: the chain and the service name verify, another name is refused, its client
  certificate authenticates). Made in the cluster, not the page: the keys never leave it, are in no
  bundle and no ConfigMap, and renewal needs no tab. The serving certificate is renewed from the same CA
  60 days before it ends, which changes nothing the apiserver holds; the CA is replaced a year before it
  ends, or when it is missing or unusable, and the old one stays in the bundle while valid. The
  APIService's caBundle is the CA (and the previous one): the page sets it at creation from what the
  serving pod reports, and the process keeps it to the Secret afterwards (it may `get` and `patch` that
  one APIService), patching before it serves a certificate from a new CA. Two pods in a roll: the Secret
  is created, or written with its resourceVersion, so one wins and the other reads the winner's (a test
  races two). A Secret deleted under a live APIService is made again with the APIService's old CA kept
  as the previous one. When the caBundle cannot be set, a pod already serving a trusted certificate keeps
  it; one with nothing trusted is not Ready. `insecureSkipTLSVerify` is never set.
- **Readiness and stopping.** `GET /readyz` (no client certificate) is 200 `{ready: true}` only while the
  process serves TLS, with a certificate the APIService trusts when there is one, and is not stopping;
  else 503 with why. The readiness probe reads it over HTTPS on the serving port (`scheme: HTTPS`,
  `port: https`, every 5 s), so the Service routes only to a pod that can answer the aggregator. A
  process whose rights have not landed yet retries every 15 s (`UI_AGG_RETRY_MS`) until it serves, then
  looks every ten minutes. On SIGTERM it stops being Ready at once, keeps answering for five seconds
  while its endpoint leaves the Service, and exits (checked against the shipped bundle). No liveness
  probe: restarting a pod that is only slow is an outage, and the stall with it. No
  PodDisruptionBudget: with one replica a PDB can only allow the eviction (no budget at all) or forbid
  every node drain; this cluster is a single node, and the rolling update below is what keeps a pod
  serving through a release. If C-later runs two replicas, add one with `minAvailable: 1`.
- **Install** (`ensureUiAggregatorApi`, from `ensureWorkspaceApi` on `local` only, after dev-api's
  objects, since it may wait seconds for its pod and dev-api's update should not). In order:
  1. its source ConfigMap `dev-system/ui-aggregator-api` (`server.mjs`, `version`) through
     `ensureSourceConfigMap`: the slim version read, a later release left alone, key by key, the label,
     and a roll (`rollDeployment`) only when the write landed;
  2. the cheap read: an APIService stamped with this release or a later one ends it (two small GETs a
     load in the steady state);
  3. the ServiceAccount `ui-aggregator-api`; a Role in dev-system (`create` secrets; `get`, `update` the
     TLS Secret by name) and its RoleBinding; a RoleBinding in kube-system,
     `ui-aggregator-api-auth-reader`, to `extension-apiserver-authentication-reader`; a ClusterRole
     `ui-aggregator-api` (`get`, `patch` on its own APIService by name) and its binding; a ClusterRole
     `ui-aggregator-api-whoami` (`get`, `list` on `whoami`) bound to `system:authenticated`, since the
     apiserver authorizes the request before it forwards it and a whoami is the caller's own identity
     (as SelfSubjectReview is everyone's);
  4. the Deployment (one replica, node:24, `node /seed/server.mjs` from the ConfigMap, port `https`
     8443, `RollingUpdate` with `maxUnavailable: 0` and `maxSurge: 1`, the readiness probe above) and the
     Service (`https` 443 to its pods' `https`);
  5. the APIService (`groupPriorityMinimum` and `versionPriority` 100, as Rancher's and metrics-server's),
     **gated**: the page reads the process's `/status` through the apiserver's service proxy
     (`/api/v1/namespaces/dev-system/services/https:ui-aggregator-api:443/proxy/status`), which needs no
     front proxy, presents no client certificate, and reaches only a Ready endpoint ("no endpoints
     available" otherwise). The APIService is written only when that answer says `ready`, names a
     `caBundle`, and runs this release or a later one (`release`, the ConfigMap's `version`), with that
     caBundle. Otherwise the reason goes to Settings' install problems ("waiting for ui-aggregator-api to
     serve ...") and it is tried again 20, 40, 80 and 160 s later, and on the next load. So the
     APIService never points at nothing, and is not restamped for a release whose source write failed.

  No `system:auth-delegator` (nothing makes a TokenReview or SubjectAccessReview) and no `impersonate`
  (C2). Every object carries `app: ui-aggregator-api` and the version label. The roles, the Service and
  the APIService are written through `ensureVersioned`: created when missing, left alone when a later
  release stamped them, else brought to what this release owns of them (`UI_AGG_OWNED`: the rules; the
  Service's type, selector and ports; the APIService's spec but its caBundle, which the process keeps
  unless it is empty), so an older tab never writes over a newer release's objects. The ServiceAccount,
  bindings and Deployment are create-only, as everywhere else.
- **The page.** `ui-aggregator.ts` `whoami()` reads `/k8s/clusters/local/apis/<group>/<version>/whoami`
  (Rancher's proxy to the apiserver, not dev-api's service proxy, which carries no identity). Settings'
  last card, About, shows the release and "The cluster knows you as <username> (<groups>)."
  (`data-testid="settings-whoami"`, `data-state` `loading|ok|error`, `data-username`), read once after the
  page draws; a failure is said on the line ("ui-aggregator-api could not say who you are: ..."). No
  other call moved.
- **`/status`** (no client certificate; the page's gate and the live checks): `release`, `ready` and
  `why`, `serving`, `caBundle` (the CA certificate, base64; never a key), when the CA, the previous CA
  and the certificate end and their fingerprints, `apiService.exists` and `trusted`, the front proxy's
  allowed names, `answered` and `refused` by why, `lastRefusal`, `renewed`, `lastError`. Anything in the
  cluster's pod network can read it; it holds nothing secret. dev-api has no route for it.
- **Sizes.** ui-aggregator-api 28,100 bytes (29,079 as the PUT carries it, budget 60,000). dev-api
  unchanged at 760,471 (786,336). external-services-api unchanged at 143,846 (148,799). The page bundle
  carries the new source, as it carries the other two. agents-api's VERSION, `boot.sh`,
  `terminal-tools.sh` and `tmux.conf` unchanged.
- **What the aggregator should see from Rancher.** For the page, Rancher's `/k8s/clusters/local` proxy
  calls the local apiserver with its own account and `Impersonate-*` headers for the logged-in user, so
  the front proxy names the Rancher user. Read-only evidence: Rancher binds the owner's rights in the
  local cluster to `User user-r4mdd` (`cattle-globalrolebinding-*`, `crb-*`), which only matters if
  requests arrive as that user, and the `cattle-impersonation-*` roles it keeps for its system accounts
  allow exactly the groups `system:authenticated` and `system:cattle:authenticated` and the extras
  `principalid`, `username`, `requesttokenid` and `requesthost`. Expected: username `user-r4mdd`, groups
  `system:authenticated` and `system:cattle:authenticated` (plus the auth provider's group principals,
  `github_org://...`, for a session that logged in with GitHub), extra `principalid`
  (`local://user-r4mdd` or `github_user://55104481`) and `username` (`admin`), perhaps `requesttokenid`
  and `requesthost`. Unsure until it is read live: whether Rancher sends the provider's group principals
  as groups for this path and which extras it sends (it impersonates the local cluster with its own
  cluster-admin account, so no role limits them); and the exact groups for a token rather than a session.
- **Rollout.** The first install: the page writes the source ConfigMap, the account and rights, the
  Deployment and the Service; the pod starts (node:24 is already on the node), makes its Secret and
  becomes Ready in seconds; the gate reads its `/status` (usually on the 20 s retry) and creates the
  APIService with a caBundle that already matches, so it is Available from its first check. Until then
  the group is simply absent: discovery, Rancher and `kubectl` are unaffected, and the Settings line says
  "the server could not find the requested resource". A later release writes the new source and rolls
  the Deployment: the new pod takes traffic only once Ready, the old one serves until then, and a new
  pod that never becomes Ready (a bad release) leaves the old one serving and the roll stuck (the
  Deployment's `Progressing` goes False after 600 s), not the APIService down. A dev-api release, crash
  or rollback no longer touches it.
- **While the APIService is unavailable** (no Ready pod: a crash loop, a deleted Deployment).
  Discovery of the group fails (in the aggregated document it is marked stale): `kubectl api-resources`
  prints the rest and ends with `error: unable to retrieve the complete list of server APIs:
  ui.dev-extension.ourhome.dev/v1alpha1: ...` and exits 1; other kubectl commands print an `E...
  memcache.go ... couldn't get resource list for ui.dev-extension.ourhome.dev/v1alpha1` line and work.
  The kube-apiserver logs the failing availability check. Rancher's Steve refreshes its schemas from
  discovery and logs the failed group (in Steve's source, as remembered: `Failed to read API for groups
  map[ui.dev-extension.ourhome.dev/v1alpha1:...]`) and carries on without it; Helm (Fleet's bundles,
  Rancher's app installs) warns about "an orphaned API service" and carries on. The serious one: **the
  namespace controller finishes no namespace deletion on the cluster** while any group's discovery fails
  (it deletes the contents and requeues with `NamespaceDeletionDiscoveryFailure`), so a workspace's
  `dev-<name>` namespace (and Rancher's or Fleet's) stays Terminating until the APIService is Available
  again or deleted. The garbage collector logs and carries on. The page: only the Settings line reads
  it, and it says the 503's message. dev-api: nothing depends on it.
- **Removing it, in this order** (each step leaves nothing that can break the next):
  1. `kubectl delete apiservice v1alpha1.ui.dev-extension.ourhome.dev` - first, so discovery stops
     including the group at once and nothing can stall on it while the rest goes;
  2. `kubectl -n dev-system delete deployment ui-aggregator-api` - the process stops; nothing routes to
     it any more;
  3. `kubectl -n dev-system delete service ui-aggregator-api`;
  4. `kubectl -n dev-system delete configmap ui-aggregator-api` and `kubectl -n dev-system delete secret
     ui-aggregator-api-tls` - after the process, so nothing writes the Secret back;
  5. `kubectl -n dev-system delete role,rolebinding ui-aggregator-api`, `kubectl -n kube-system delete
     rolebinding ui-aggregator-api-auth-reader`, `kubectl delete clusterrole,clusterrolebinding
     ui-aggregator-api ui-aggregator-api-whoami`, and last `kubectl -n dev-system delete serviceaccount
     ui-aggregator-api`.

  A page on C1 or later puts it all back on its next load, so remove it after rolling the page back.
  **Rolling back** to B4c needs nothing: B4c's page and dev-api do not know these objects, and the
  aggregator keeps running and Available on its own; remove it as above when wanted. Never delete the
  Deployment (or its RBAC) and leave the APIService.
- **Not covered.** A downstream cluster (the page talks to `local`). The Table's rows for kubectl were
  checked against the shape, not against a real `kubectl get whoami` through the apiserver.
  `requestheader-uid-headers` is read when the apiserver publishes it (k3s 1.36 does not). The process
  authorizes nothing itself; C6 adds per-person RBAC for the resources C3 brings. The Deployment is
  create-only like the other services', so a later release that changes its spec (a second replica, a
  probe) needs the narrow reconcile dev-api's mounts got.
- **Tests** (`tests/refactor-stepC1.test.mjs`, 22; `tests/ui-aggregator-api-size.test.mjs`, 3). Over real
  TLS with certificates made in the test: the allowed name with the person's headers, the availability
  check's identity, the aggregated document's 406, no certificate, the same name from another CA, a name
  not allowed, no username, a rotated front-proxy CA picked up after one refusal (and not re-read more
  than once a minute), the serving certificate verified as `<service>.<namespace>.svc` and refused under
  another name. Readiness and `/status` without a client certificate, the retry clock, and draining.
  The documents; whoami and its Table. The TLS material: two processes racing, renewal under the same
  CA, a CA replaced with the old one trusted and the APIService told first, a deleted Secret, a drifted
  caBundle put back, a caBundle it may not set (and not Ready). The install bodies, what the page owns of
  each, and the order and gate in api.ts; the page's client and the Settings line; that dev-api and
  external-services-api carry none of it and what the process imports; the three sizes; agents-api and
  external-services-api's versions and the agent pod's hashed files. Outside the suite, once: the shipped
  bundle against a fake apiserver (it made its Secret, `/readyz` and `/status` answered without a
  certificate, kubectl's Go TLS got `whoami` with the front proxy's certificate and a 401 without, and
  SIGTERM turned `/readyz` 503 at once and exited after five seconds).
- **To verify (read-only), after a page has loaded and the APIService exists** (the first load creates
  it within about 20-160 s, else the second load does):
  - **The process:** `GET /k8s/clusters/local/apis/apps/v1/namespaces/dev-system/deployments/ui-aggregator-api`:
    `readyReplicas` 1, `updatedReplicas` 1. Its state, through the service proxy:
    `GET /k8s/clusters/local/api/v1/namespaces/dev-system/services/https:ui-aggregator-api:443/proxy/status`:
    `release` the installed version, `ready` true, `serving` true, `apiService.exists` and `trusted`
    true, `lastError` empty; `/proxy/readyz` is `{"ready":true,"why":""}`.
  - **The APIService:** `GET /k8s/clusters/local/apis/apiregistration.k8s.io/v1/apiservices/v1alpha1.ui.dev-extension.ourhome.dev`:
    `status.conditions[type=Available]` `True`, reason `Passed`; `spec.service`
    `dev-system/ui-aggregator-api:443`, no `insecureSkipTLSVerify`, label `dev.rancher.io/version` the
    release; `spec.caBundle` equal to `/status`'s `caBundle`.
  - **whoami through Rancher, with the token:** `curl -s -H "Authorization: Bearer $(cat rtok)"
    https://rancher.ourhome.dev/k8s/clusters/local/apis/ui.dev-extension.ourhome.dev/v1alpha1/whoami`
    (what `kubectl get --raw /apis/ui.dev-extension.ourhome.dev/v1alpha1/whoami` sends with a Rancher
    kubeconfig for `local`): a `WhoAmI` naming `user-r4mdd` with the groups and extras above and
    `frontProxy: system:auth-proxy`. Read the groups and extras, and say what they were in this file.
    `.../apis/ui.dev-extension.ourhome.dev/v1alpha1` is the APIResourceList, and `kubectl
    api-resources --api-group=ui.dev-extension.ourhome.dev` lists `whoami ... false WhoAmI`.
  - **The page:** Settings, the About card: `[data-testid="settings-whoami"]` with `data-state="ok"`,
    `data-username="user-r4mdd"`, and the groups in its text.
  - **A direct request is refused:** through the apiserver's services proxy, which presents no client
    certificate, with a forged header: `curl -s -H "Authorization: Bearer ..." -H 'X-Remote-User:
    forged' https://rancher.ourhome.dev/k8s/clusters/local/api/v1/namespaces/dev-system/services/https:ui-aggregator-api:443/proxy/apis/ui.dev-extension.ourhome.dev/v1alpha1/whoami`
    answers 401 with "no client certificate: this API answers only the apiserver's front proxy; call it
    through the apiserver instead", and `/status`'s `refused["no-certificate"]` goes up by one.
  - **Nothing else moved:** dev-api's `GET /system/calls` is as before (it makes no call for this); no
    Rancher log line about the group after the APIService went Available; the Secret exists (`kubectl
    -n dev-system get secret ui-aggregator-api-tls` shows type `kubernetes.io/tls`, 4 keys; do not print
    it with `-o`).

### C2, as built

- **The write moved: a workspace's stop, not its start.** The proposal said start and stop, as one
  Deployment scale. Reading the code, they are no longer the same kind of write. A stop is dev-api's
  `POST /workspaces/{name}/running` with `running: false`: one `PATCH` of the Deployment's replicas to 0
  (plus two in-process nudges, below). A start first runs `wsFinishNamespace`, which writes the product's
  own objects into the namespace with dev-api's account (the pod's ServiceAccount, a RoleBinding to
  `edit`, one in dev-system to the claude credentials, the terminal scripts' ConfigMap), and only then
  scales to 1. Moving the start would either drop those writes or make the aggregator call dev-api,
  which C2 must not (its readiness must never depend on dev-api, and C3 has not built that seam); they
  are C4's "extension's own writes, through dev-api's interface with the caller attached". So the stop
  is the cleanest first write: the whole action is one Kubernetes write, so making it as the caller is
  making the whole action as the caller. Every stop the page makes goes through it: the list's Stop,
  the stop half of the detail page's Restart, and the idle spin-down (`autoStopIdle`). Starts stay on
  dev-api.
- **Where.** In the process: `ui-aggregator-api/impersonate.mjs` (the client that acts as the caller, and
  the only code that builds an `Impersonate-*` header), `ui-aggregator-api/workspace-scale.mjs` (the
  resource), `front-proxy.mjs` (now vouches for and freezes the identities it makes), `documents.mjs`
  (discovery), `aggregator.mjs` (the route, the log and the counts), `names.mjs` (the new names),
  `server.mjs` (hands over the apiserver's URL and the token reader). The page:
  `ui-aggregator-install.mjs` and `api.ts` (the RBAC), `ui-aggregator.ts` (`scaleWorkspace`,
  `stopWorkspace`), `ui-aggregator-write.mjs` (the fallback, a plain module the tests run), `api.ts`
  `setWorkspaceRunning`, and `page-calls.ts` (`window.__devCalls.writes()`). dev-api, its bundle and
  external-services-api are unchanged.
- **The resource: `workspaces/{name}/scale`**, namespaced, at
  `/apis/ui.dev-extension.ourhome.dev/v1alpha1/namespaces/dev-{name}/workspaces/{name}/scale`.
  - Shaped like every Kubernetes scale subresource, so the apiserver's own request parsing makes it
    `verb` `patch` (or `get`, `update`), resource `workspaces`, subresource `scale`, namespace `dev-{name}`,
    name `{name}`, and authorizes the person for exactly that before it forwards anything (a refusal there
    never reaches the process). In the workspace's own namespace, so a namespace-scoped role can grant it,
    as one grants `deployments/scale`.
  - Discovery lists `workspaces/scale` exactly as the apiserver lists `deployments/scale` (group
    `autoscaling`, version `v1`, kind `Scale`, verbs `get`, `patch`, `update`), and the parent `workspaces`
    with its kind (`Workspace`) and **no verbs**. The parent must be listed: in the aggregated discovery
    document the apiserver builds from this list, a subresource without its parent gets a parent with no
    kind, and client-go reports such a group version as failed (`aggregated_discovery.go`, as remembered),
    which is the failure that stalls namespace deletion. No verbs keeps the namespace controller, the
    garbage collector and quota (which ask only for resources they can list, watch or delete) away from
    it. `kubectl api-resources` may leave `workspaces` out for the same reason (it skips verbless
    resources, as remembered); that is cosmetic.
  - `get` reads the Deployment's scale as the caller and answers it renamed for the workspace; `patch`
    takes a merge or strategic-merge patch (the same thing for a Scale; client-go's scale client sends
    merge), `update` a Scale (its `metadata.name` must match); both become one merge patch of the
    Deployment's scale. Narrow: `spec.replicas` 0 or 1 (422 otherwise; a workspace is one pod on a tree
    only one pod may write); the body sent on is built from `spec.replicas` and `metadata.resourceVersion`
    (a condition, as an update's is) and nothing else; of the query only `dryRun=All` is passed on (so a
    dry run stays dry; any other `dryRun` is a 400); the namespace must be `dev-{name}` (404 otherwise);
    JSON patch and apply are 415; a body over 64 KiB is a 413; anything else is a 405. Whatever the
    request's body, query or headers say about a user, a field manager or impersonation is ignored by
    construction: nothing reads them.
  - The underlying call: `PATCH /apis/apps/v1/namespaces/dev-{name}/deployments/dev-{name}/scale
    ?fieldManager=ui-aggregator-api:<username>` (merge patch `{"spec":{"replicas":0}}`), as the caller,
    so the apiserver authorizes the person a second time, for `patch deployments/scale` in `apps`. Its
    answer is passed through: a Scale (renamed), or the apiserver's Status with its code, so a person
    without the right reads the apiserver's own 403 naming them.
- **The impersonating client and its guard** (`impersonate.mjs`).
  - Headers: `Impersonate-User` (the username), `Impersonate-Group` one line per group, `Impersonate-Uid`
    when the front proxy sent one (k3s 1.36 publishes no uid header, so none today), and
    `Impersonate-Extra-<key>` one line per value. All of them from the identity front-proxy.mjs made for
    this request, and nothing else. node:https rather than fetch: fetch joins two lines of a header with
    ", ", which would make two groups one group with a comma in its name (a test sends one).
  - The guard, in layers. (1) The route is entered only when the front proxy's certificate chained and
    named a user (`identity.user`); otherwise its path is a 401 like every other. (2) The client acts only
    on an identity front-proxy.mjs vouched for: a `WeakSet` of the objects `uiAggIdentity` returned, so a
    copy, a literal or anything built from a body is refused whatever its shape; the vouched object is
    frozen all the way down, so nothing can change who it names. (3) Refused before anything is sent,
    with a 403 that says why: a service account (the account cannot impersonate one, and the page's
    callers are people), a member of `system:masters` (a group no authorizer checks, so a request made as
    one is not authorized at all; such a caller can make the change directly), and an identity carrying
    an extra outside the four Rancher sends (acting on part of an identity is acting as someone else).
    (4) The process's own client (`kube` in server.mjs) replaces whatever headers it is handed, so it can
    never carry an `Impersonate-*`; the tests check that the shipped bundle builds those headers only in
    `uiAggImpersonation` and calls the client only from the scale's route.
  - The apiserver refusing the impersonation itself ("cannot impersonate", the process's own rights
    missing, as in the seconds of a rollout before its ClusterRole lands) is answered 503, not 403: it
    is the service that cannot serve, and the page falls back on a 503.
  - **Logged and counted.** Every call made as someone is logged with who, what and the answer (`as
    user-r4mdd: PATCH /apis/apps/v1/namespaces/dev-x/deployments/dev-x/scale (patch replicas 0)
    answered 200 in 41 ms`), and every refusal (`refused to act as ...: service-account`). `/status` has
    `impersonated`: `writes`, `reads`, `byStatus`, `refused` by why, and `lastWrite` (`what`, `status`,
    `at`). Who is only in the log: `/status` is readable from the pod network.
- **RBAC.**
  - The process's ClusterRole `ui-aggregator-api` gains `impersonate` on `users` and `groups` (core) and on
    `uids`, `userextras/principalid`, `userextras/requesthost`, `userextras/requesttokenid` and
    `userextras/username` (`authentication.k8s.io`). No `resourceNames` (the callers are whoever Rancher
    authenticates) and no `serviceaccounts`. The extra keys are one list (`UI_AGG_FORWARDED_EXTRAS`) that
    both the rule and the code's refusal read.
  - **What this power means.** Kubernetes cannot narrow impersonation to "whoever is calling now". With
    these rules, the `dev-system/ui-aggregator-api` ServiceAccount can make any request as any user with
    any groups, `system:masters` included, so anything that can act as that account (its token, which is
    in its pod; anyone who can exec into that pod, or create pods in dev-system that mount it; anyone who
    can change its source ConfigMap or Deployment, which is how the page installs it) can do anything on
    the cluster. The aggregator's code, and whoever can change it, are therefore part of the cluster's
    trust base, as the apiserver's own front-proxy CA key already is (the apiserver itself accepts that
    CA's client certificates as any user). The code above is the only narrowing; keep it small, and treat
    a change to `impersonate.mjs`, `front-proxy.mjs` or the route as a change to the cluster's
    authorization.
  - The new ClusterRole `ui-aggregator-api-workspace-scale` (`get`, `patch`, `update` on `workspaces/scale`)
    is bound to no one: it carries `rbac.authorization.k8s.io/aggregate-to-admin` and `aggregate-to-edit`,
    so Kubernetes' `admin` and `edit` (which already grant `patch deployments/scale`) gain it, and the two
    authorizations agree about who may stop a workspace. Kept current with `ensureVersioned` like the
    other roles (its rules; the labels are written when it is created).
  - **Who can.** The owner (`user-r4mdd`, a Rancher admin) holds `cluster-admin` on this cluster
    (`globaladmin-user-r4mdd`, read on 2026-11-15), so both checks pass. A non-admin Rancher user needs, in
    `dev-{name}`: `patch` on `workspaces/scale` in `ui.dev-extension.ourhome.dev` (the first check) and
    `patch` on `deployments/scale` in `apps` (the second), and access to the local cluster through
    Rancher to reach the page at all. One RoleBinding in `dev-{name}` to `edit` (or `admin`) gives both.
    Rancher's project roles do not: `project-member` and `project-owner` here are plain rules, not
    aggregated from `edit`, and the workspace namespaces are in no Rancher project (read on 2026-11-15).
    C6 is where per-person roles are installed.
- **The page.** `setWorkspaceRunning(name, false)` calls `stopWorkspace`, which `PATCH`es the scale
  through Rancher's proxy (`/k8s/clusters/local/apis/...`, merge patch `{"spec":{"replicas":0}}`), so the
  request carries the person. dev-api's `/running` is the fallback only when the aggregator answers 404
  (the group is not served, or an older pod in a roll does not know the resource) or 503 (the APIService
  is not available, or the process may not impersonate yet). A 403 is the person's answer and is shown
  (the list's and the detail page's error line say the apiserver's message), never routed around through
  dev-api's account. Which path each stop took: `window.__devCalls.writes()` lists the latest twenty
  (`{action: 'stop', name, path: 'ui-aggregator-api' | 'dev-api', status, why, at}`), and the call report
  counts `write:stop via ui-aggregator-api` (or `via dev-api`) beside `k8s:patch workspaces/scale`.
  What a stop through dev-api also did, and this one does not: `workspaceMoved` (marks the workspace's
  pull request to be read again, unrelated to a stop) and `kickStatusTick` (statuses derived after 300 ms
  instead of on the next 15 s tick). The registrar was never nudged by a stop, so the list catches up on
  its 15 s tick as before; the detail page reads its Deployment itself and shows Stopped at once.
- **managedFields and who made the write.** The field manager is `ui-aggregator-api:<username>`, so the
  Deployment's `metadata.managedFields` gets an entry `{manager: "ui-aggregator-api:user-r4mdd",
  operation: "Update", subresource: "scale", fieldsV1: {"f:spec": {"f:replicas": {}}}}` (the
  `subresource` field as Kubernetes records it since 1.22, expected rather than read). The manager string
  is the process's claim. The apiserver's own record of who made the write is its audit log (`user` the
  aggregator's ServiceAccount, `impersonatedUser` the person), if k3s is writing one (not known: it is a
  node flag, not readable through the API), and its 403s, which name the person because it authorized
  the write as them.
- **Sizes.** ui-aggregator-api 42,057 bytes (43,478 as the PUT carries it; budget 60,000; C1 was 28,100),
  the growth being the client, the resource and the route. dev-api unchanged (760,471; it ships gzipped
  behind its loader). external-services-api unchanged (143,846). `boot.sh`, `terminal-tools.sh`,
  `tmux.conf` unchanged; no API version changed.
- **Rollout** (the first page load of C2's release, as admin):
  1. The page writes the new source and rolls the aggregator; the C1 pod serves until the new one is
     Ready. Meanwhile a stop meets the C1 pod, which answers the scale's path 404: the page falls back to
     dev-api.
  2. The APIService is stamped with an older release, so the page writes the roles: the ClusterRole
     gains `impersonate` (the new pod may already be Ready: a stop in those seconds is refused by the
     apiserver as "cannot impersonate", answered 503, and falls back), and the scale role is created and
     aggregated into `admin` and `edit` by the controller within a second. Then the gate restamps the
     APIService.
  3. A tab still on an older release stops through dev-api, as before, and leaves the later-stamped roles
     alone.
  Discovery after it: the APIService stays Available (its check reads the same per-version list, now
  three resources); confirm `kubectl api-resources` still exits 0 (below), since a discovery failure is
  the namespace stall.
- **Rolling back.** As the checkpoint says: check out the commit before C2 (`7a6d739f`, release 0.3.787),
  set the next unused version, build, publish, install. That release's page rewrites the aggregator's source (a later version than C2's) and
  its ClusterRole's rules (dropping `impersonate`), and its stops go to dev-api. It does not know
  `ui-aggregator-api-workspace-scale`: remove it by hand (`kubectl delete clusterrole
  ui-aggregator-api-workspace-scale`; harmless if left, it grants a resource nothing serves). To take
  only the power away at once, without a release: `kubectl edit clusterrole ui-aggregator-api` and delete
  the two `impersonate` rules; stops then answer 503 and fall back to dev-api. Removing the whole
  aggregator: as C1's list, with `ui-aggregator-api-workspace-scale` added to step 5's ClusterRoles.
- **Not covered.** Starts (above). A downstream cluster (the page talks to `local`, as every workspace's
  Deployment is there). A caller that is a service account, or in `system:masters`, or carries other extras
  (refused, by design). Rancher project roles granting the resource (none do yet). The discovery claims
  marked "as remembered" were not read in this pass; the live check below confirms the outcome.
- **Tests** (`tests/refactor-stepC2.test.mjs`, 15). The headers from a vouched identity, exactly (user,
  a line per group, uid, a line per extra value); copies, literals, refusals and mutation; service
  accounts, `system:masters` and stray extras. Over real TLS end to end, with a fake apiserver over TLS
  recording what arrives: a PATCH with a forged body, query and `Impersonate-*` headers becomes exactly
  `{"spec":{"replicas":0}}` with `fieldManager=ui-aggregator-api:user-r4mdd` as the person, a line per
  group (one with a comma); logged and counted, and `/status` names no one. No call without the front
  proxy's certificate, with a forged one, with no user, or as a refused identity, from the route or the
  client. The apiserver's 403 passed through, "cannot impersonate" as 503, unreachable as 502. Discovery;
  the path; get, update, patch, dry run, every refusal before a call; a 413; a read counted as a read.
  The RBAC bodies and install order. That the bundle builds `Impersonate-` only in one function and calls
  the client only from the route. The page's fallback (404 and 503 fall back; 401, 403, 409, 422, 5xx and
  network errors do not) and its wiring. The size budget. C1's tests changed where C2 legitimately
  changed them (the resource list, the ClusterRole's rules, the builtin count), and workspace-service's
  "only through dev-api" test now says a stop is the aggregator's.
- **To verify (read-only where possible), on a throwaway workspace `<ws>`** (namespace `dev-<ws>`), after
  a page on C2's release has loaded and the pods settled. `$B` is
  `https://rancher.ourhome.dev/k8s/clusters/local` and `-H "Authorization: Bearer $(cat rtok)"` is on each
  curl (never print it).
  - **The process and discovery:** `$B/api/v1/namespaces/dev-system/services/https:ui-aggregator-api:443/proxy/status`:
    `release` C2's, `ready` true, `impersonated` all zero. `$B/apis/ui.dev-extension.ourhome.dev/v1alpha1`:
    the three resources. The APIService `Available` `True`. `kubectl api-resources` exits 0 with no
    `couldn't get resource list` line for the group (the namespace-stall guard), and the aggregated
    document (`$B/apis` with `Accept: application/json;g=apidiscovery.k8s.io;v=v2;as=APIGroupDiscoveryList`)
    shows the group not stale, `workspaces` with `responseKind` `Workspace` and a `scale` subresource.
  - **The RBAC:** `$B/apis/rbac.authorization.k8s.io/v1/clusterroles/ui-aggregator-api` has the two
    `impersonate` rules; `.../clusterroles/ui-aggregator-api-workspace-scale` exists with the two
    aggregation labels; `.../clusterroles/edit` and `.../admin` now list `workspaces/scale` in the group.
  - **A read as the person, before the write:** `$B/apis/ui.dev-extension.ourhome.dev/v1alpha1/namespaces/dev-<ws>/workspaces/<ws>/scale`
    answers a `Scale` named `<ws>`, `spec.replicas` 1, and `/status` `impersonated.reads` goes to 1. This
    exercises the whole chain (Rancher, the apiserver's first check, the front proxy, the impersonated
    call and the second check) without changing anything.
  - **The action from the page:** on Workspaces, Stop on `<ws>` (or its detail page's Restart). In the
    tab's console, `window.__devCalls.writes()` ends with `{action: 'stop', name: '<ws>', path:
    'ui-aggregator-api', status: 200, why: ''}`, and `window.__devCalls.report(5).perMinute` has
    `write:stop via ui-aggregator-api` and `k8s:patch workspaces/scale` and no `write:stop via dev-api` or
    `dev-api:POST /workspaces/{name}/running`: the fallback was not used.
  - **Who made the write:** `$B/apis/apps/v1/namespaces/dev-<ws>/deployments/dev-<ws>`, its
    `metadata.managedFields`: an entry with `manager` `ui-aggregator-api:user-r4mdd`, `subresource`
    `scale`, `f:spec.f:replicas`, its `time` the stop's. The process's log
    (`$B/api/v1/namespaces/dev-system/pods/<ui-aggregator-api pod>/log?tailLines=50`) has `as user-r4mdd:
    PATCH /apis/apps/v1/namespaces/dev-<ws>/deployments/dev-<ws>/scale (patch replicas 0) answered 200`.
    The apiserver's audit log, if k3s writes one on the node, has the PATCH with `impersonatedUser`
    `user-r4mdd`.
  - **The counters:** `/status` `impersonated.writes` 1, `byStatus` `{"200": 2}` (the read and the stop),
    `lastWrite.what` the PATCH above with `(patch replicas 0)`, `status` 200, `refused` `{}`.
  - **A person without the right gets a 403** (this needs a second user, which the owner cannot make; so
    two checks instead). First, the apiserver's authorizer for both checks, with SubjectAccessReviews
    (a POST that stores nothing): `POST $B/apis/authorization.k8s.io/v1/subjectaccessreviews` with
    `{"apiVersion":"authorization.k8s.io/v1","kind":"SubjectAccessReview","spec":{"user":"c2-nobody","groups":["system:authenticated","system:cattle:authenticated"],"resourceAttributes":{"group":"ui.dev-extension.ourhome.dev","resource":"workspaces","subresource":"scale","verb":"patch","namespace":"dev-<ws>","name":"<ws>"}}}`
    answers `status.allowed` false, and with `"group":"apps","resource":"deployments","subresource":"scale","name":"dev-<ws>"`
    false too; both true for `"user":"user-r4mdd"` with the same groups. Second, the first check end to
    end, only with a GET: `curl ... -H "Impersonate-User: c2-nobody" -H "Impersonate-Group:
    system:authenticated" $B/apis/ui.dev-extension.ourhome.dev/v1alpha1/namespaces/dev-<ws>/workspaces/<ws>/scale`.
    If Rancher passes the impersonation on, the answer is the apiserver's 403 (`User "c2-nobody" cannot
    get resource "workspaces/scale" ...`); if Rancher drops the header it is a 200 as the owner, which
    changes nothing. Never try that with a PATCH: a dropped header would stop the workspace as the owner.
    The second check's 403 passed through the process is covered by the tests.

### C3, as built

- **What moved: the two most-read documents, as reads.** The workspace list (dev-api's `GET /registrar`)
  and every workspace's status (`GET /workspaces/status`), each still answered by dev-api's code, now
  read by the page through the aggregator: `listAllWorkspaces`'s read (`readRegistrar`, its retries and
  shared flight unchanged), workspace-status.ts's two reads, and the poll floor of the hub's
  `/registrar` and `/workspaces/status` watches (what a page without its socket reads). The pushed
  frames stay on dev-api's `/events` socket (streams are C5); a status refresh, a `POST`, stays on
  dev-api (writes are C4).
- **Where.** In the process: `ui-aggregator-api/dev-api.mjs` (dev-api's interface over HTTP: the token,
  the caller, the timeout), `ui-aggregator-api/workspace-reads.mjs` (the resources), `documents.mjs`
  (discovery), `aggregator.mjs` (the route and its counts), `names.mjs`, and `server.mjs` (builds the
  client, which calls nothing until a read route does). In dev-api: `dev-api/caller-identity.mjs` (the
  gate) and `server.mjs` (the gate before every route, `req.devCaller`, the inbound counts on
  `/system/calls`). In the page: `ui-aggregator-read.mjs` (the paths, the translation back to dev-api's
  documents and the fallback, a plain module the tests run), `api.ts` (`readRegistrarDoc`,
  `readWorkspaceStatusDoc`, the read inside `readRegistrar`, the RBAC), `events.ts` (the poll floor),
  `workspace-status.ts`, `page-calls.ts` (`window.__devCalls.reads()`), `ui-aggregator-install.mjs`.
- **Between the aggregator and dev-api: a ServiceAccount token for dev-api's audience, reviewed by dev-api.**
  - Every call carries `Authorization: Bearer <token>`, minted by the aggregator for its own account
    with the audience `dev-api` (TokenRequest, an hour long, minted again ten minutes before its end,
    after dev-api refuses it with a 401, and one mint at a time), and `x-dev-caller`: base64url JSON of
    `{ username, uid?, groups, extra }`, the user of the identity front-proxy.mjs vouched for on that
    request and nothing else (the client refuses any other object, as impersonate.mjs does). A forged
    `x-dev-caller`, `Authorization` or body sent to the aggregator never reaches dev-api: the header is
    built from the vouched identity.
  - dev-api's gate: no `x-dev-caller`, nothing is claimed and nothing checked, and the request is
    served as every request was (the agents, the fallback route, a tab on an older release). With it,
    the token must be one the apiserver vouches for in a TokenReview naming `dev-api`, of
    `system:serviceaccount:dev-system:ui-aggregator-api` and no other account; then the person is
    believed and put on the request (`req.devCaller`, `via: 'ui-aggregator-api'`), which a handler
    reaches through `callerRequest`'s store. Nothing acts on it yet (C4 and step 13's "owner on
    writes"). A claim without a token, with a token the apiserver does not vouch for, for another
    audience, or of another account is refused (401, 401, 401, 403), and one that is not a person is a
    400: never served as someone. The apiserver not answering the review is a 503, not remembered. A
    passed review is held a minute and a refusal ten seconds, keyed by the token's hash; no token and no
    person is in any report.
  - **Why this and not mutual TLS.** It is what dev-api already does towards external-services-api
    (`ext-api/caller-auth.mjs`), and it changes nothing about dev-api's listener: dev-api serves plain
    HTTP on 8080 to the apiserver's service proxy, which presents no client certificate, so mutual TLS
    would need a second listener, a CA dev-api trusts and certificates to rotate. A minted token names
    the account rather than whoever holds a key, ends within the hour, and is refused by the apiserver
    itself (its audience is `dev-api`), so dev-api never holds a credential that works against the
    cluster. The cost: about one TokenReview a minute from dev-api while pages read, one mint every
    fifty minutes from the aggregator.
  - Through the service proxy a page cannot prove anything: the apiserver drops the page's
    `Authorization` after authenticating it. So a person who reaches dev-api's service proxy can send
    `x-dev-caller` and is refused; a request that claims nobody is still served to anyone who reaches
    the port (C6 narrows that).
- **The resources.** Both namespaced, in the workspace's own `dev-<name>` (as C2's `workspaces/scale`), so
  a role in a workspace's namespace can grant reading it; the page lists across namespaces.
  - `GET /apis/ui.dev-extension.ourhome.dev/v1alpha1/workspaces`: a `WorkspaceList`, `metadata` the
    registrar's `rev`, `changedAt` and `checkedAt`, `items` one `Workspace` per row with `metadata.name`,
    `metadata.namespace` (the row's `namespace`, else `dev-<name>`; every live row's is `dev-<name>`,
    read on 2026-11-15), `metadata.creationTimestamp` from the row's `createdAt` when it has one, and
    the registrar row whole as `status` (it is all observed; nothing here can be written).
  - `GET .../workspacestatuses`: a `WorkspaceStatusList`, `metadata` the document's `at`, `checkedAt`,
    `holder` and `error`, `items` one `WorkspaceStatus` per status with dev-api's status (its `rev`,
    `gen` and `error`) whole as `status`.
  - `GET .../namespaces/dev-<name>/workspaces` (and `workspacestatuses`) is that namespace's one;
    `.../namespaces/dev-<name>/workspaces/<name>` is the object, or the apiserver's NotFound shape. No
    `resourceVersion`: dev-api's `rev` starts again when it restarts (the live registrar said `rev` 1
    after a restart), and a resourceVersion that can go backwards would mislead a client that keeps one.
  - Refused before dev-api is asked: a write (405), a watch (405), a non-empty `labelSelector` or
    `fieldSelector` (400, rather than an answer that ignored it), a name without a namespace (404).
    `limit` and `continue` are ignored, which the API allows (the whole list, no `continue`).
  - dev-api not answering (refused, unresolved, over the 5 s timeout, a non-2xx, not the document): a
    503 Status saying why ("... is read from dev-api, which could not be read: fetch failed
    (ECONNREFUSED)"), which the page takes as "fall back".
- **Discovery, and who lists these.** `workspaces` (until now verbless) and `workspacestatuses` say `get`
  and `list`, which is what they answer, and nothing else; the list is static, so it answers whatever
  dev-api is doing. The controllers that sweep "everything" pick their resources by verbs: the
  namespace controller deletes what says `delete`, the garbage collector watches what says `delete`,
  `list` and `watch`, quota what says `create`, `list`, `watch` and `delete` (client-go's
  `FilterSupportedVerbs`, as remembered from each controller), and Steve's cache and Rancher's counts
  watch only what can be watched; none takes these. So a dev-api that is down fails a person's list
  with a 503 and never a controller's, and namespace deletion, which stalls only on a group whose
  discovery fails, is not affected at all. Read on 2026-11-15: nothing else on this cluster lists every
  resource (no Velero, kube-state-metrics, Gatekeeper, Kyverno or rancher-backup). Cosmetic: Rancher's
  "More Resources" may now show Workspace and WorkspaceStatus; a list there works, and a watch it opens
  would be refused 405 (not checked).
- **Readiness.** Unchanged and never dev-api's: `/readyz`, the clock (`tick`), the TLS sync and
  discovery call nothing of dev-api, and building the client calls nothing. Tested with dev-api refused,
  silent and refusing the token: the reads 503, `/readyz` 200, discovery and whoami 200.
- **The page.** `readRegistrarDoc` and `readWorkspaceStatusDoc` (api.ts) read
  `/k8s/clusters/local/apis/ui.dev-extension.ourhome.dev/v1alpha1/workspaces` (and `workspacestatuses`)
  through Rancher's proxy, so the request carries the person, and translate the List back into
  dev-api's own document, key for key, so everything that took a frame or a read takes it unchanged and
  a poll compares equal to a pushed frame (`newsOf`). dev-api's service-proxy route is the fallback on a
  404 (an old cluster; a C2 pod in a roll, which does not know the resources) or a 503 (the APIService
  not available; dev-api not answering the aggregator; the aggregator's token or dev-api's review not
  allowed yet in a rollout), and on nothing else: a 403 is the person's answer and is shown, and a
  network error is not an absent aggregator. Which path served: `window.__devCalls.reads()` (the latest
  twenty, `{resource, path: 'ui-aggregator-api' | 'dev-api', status, why, at}`), counted as
  `read:workspaces via ui-aggregator-api` beside the request's own `k8s:list workspaces` (and
  `read:workspacestatuses ...`, `k8s:list workspacestatuses`); the fallback is `dev-api:GET /registrar`
  and `dev-api:GET /workspaces/{name}`. No memory of an absent aggregator: a read in a roll, or on a
  cluster without it, costs two requests.
- **"As of" and stale, as 0.3.777 left them.** Only the read inside `readRegistrar`'s loop changed; the
  three tries (0, 1, 3 s), the shared flight, the 30 s reuse, the 20 s quiet window before the sidebar
  says "As of", the ConfigMap fallback and the tooltip's reason (`registrarWhy`) are as they were. The
  reason is whatever the last path tried threw: with dev-api down, the fallback's own message, as
  before; with the person lacking the right, the apiserver's 403. The statuses: `statusDoc.failed` when
  both paths fail, and the rail's "as of" from dev-api's `checkedAt`, as before.
- **RBAC.**
  - The process's Role gains `create` on `serviceaccounts/token` for `ui-aggregator-api` alone (its token
    for dev-api). dev-api's ClusterRole gains `create` on `tokenreviews` (it had none: read on
    2026-11-15).
  - The new ClusterRole `ui-aggregator-api-workspace-readers` (`get`, `list` on `workspaces` and
    `workspacestatuses`) is bound to no one and labelled `aggregate-to-view`, `-edit` and `-admin`, as
    Kubernetes' own read-only resources are, so whoever may read a workspace's namespace may read its
    row and status, and a cluster-wide `view` may list all of them. Kept current with `ensureVersioned`.
    dev-api's own account gains it through its cluster-wide `edit` (harmless).
  - **Who can.** The owner holds `cluster-admin`, so every check passes. A non-admin needs `list` on
    `workspaces` and `workspacestatuses` in the group **cluster-wide**, since the page lists across
    namespaces: a ClusterRoleBinding to `view` (or to `ui-aggregator-api-workspace-readers`). A
    RoleBinding to `view`, `edit` or `admin` in `dev-<name>` gives that workspace's `get` and namespaced
    `list`, which the page does not use. Before C3 the page needed `get` on `services/proxy` for dev-api
    in dev-system (`edit` or `admin` there) and gave everything. Read on 2026-11-15: no person holds a
    cluster-wide `view`, `edit` or `admin` here (only `dev-api-edit`, to dev-api's account), and Rancher's
    project roles are not aggregated from them (C2). C6 installs per-person roles.
- **dev-api's `/system/calls`** keeps its outbound figures as they were and adds `inbound` (every request
  it answered, by sender: `ui-aggregator-api:GET /registrar` for one the gate believed, `direct:` for
  every other, `refused:` for a claim it turned down) and `callers` (the gate: whose claims are
  believed, `believed`, `refused`, `reviews`, `failed`, the last refusal). The aggregator's `/status`
  has `devApi`: `calls`, `ok`, `failed`, `minted`, `tokenHeld`, `lastError`, `lastOkAt`, and `reads` by
  status.
- **Sizes.** ui-aggregator-api 51,471 bytes (53,216 as the PUT carries it; budget 60,000; C2 was 42,057
  and 43,478): the client, the two resources and the route. dev-api 766,016 (C2 760,471): 5,067 the gate
  and its wiring, measured out of the earlier pins by `tests/c3-share.mjs` as B4b and B4c measured
  theirs, and 478 inside code that was there (`/system/calls` and its spec entry); 270,849 as the PUT
  carries it (budget 900,000). external-services-api unchanged (143,846; 148,799). `boot.sh`,
  `terminal-tools.sh`, `tmux.conf` unchanged; no API version changed.
- **Rollout** (the first page load of C3's release, as admin). The page writes dev-api's source and rolls
  it, then dev-api's ClusterRole; then the aggregator's source (rolled), its Role, the reader role and
  the APIService's stamp. Each window falls back, and the APIService stays Available throughout (its
  discovery is static):
  1. the C2 aggregator pod still serving: the new resources are 404, so reads go to dev-api's route;
  2. a C3 aggregator pod before its Role's token rule lands: the mint is refused, the read is 503, the
     page falls back;
  3. a C3 dev-api before its `tokenreviews` rule lands: its gate answers 503, the aggregator 503, the
     page falls back;
  4. a C2 dev-api still serving a C3 aggregator: it ignores the header and the token and answers (no
     caller recorded);
  5. a tab on an older release reads dev-api's route as before, counted `direct:`.
- **Rolling back** to C2: check out `d61b08c8` (0.3.788), set the next unused version, build, publish,
  install. That page rewrites the aggregator's source and its Role's rules (dropping the token rule) and
  dev-api's ClusterRole (dropping `tokenreviews`), and reads dev-api's route; it does not know
  `ui-aggregator-api-workspace-readers`: remove it by hand (`kubectl delete clusterrole
  ui-aggregator-api-workspace-readers`; harmless if left, it grants resources a C2 pod answers 404).
  Removing the whole aggregator: as C1's list, with this ClusterRole added to step 5's.
- **Not covered.** The frames (C5) and the refresh `POST` (C4); every other read of dev-api's service
  proxy; a downstream cluster's own aggregator; a watch, which these do not serve; Rancher's UI listing
  them (above). A token the apiserver revokes stays believed for up to the minute a review is held. The
  caller is recorded, not used. The controllers' verb filters are as remembered, not re-read in this pass.
- **Tests** (`tests/refactor-stepC3.test.mjs`, 19). dev-api's gate: the aggregator's token believed, and
  a claim with no token, a forged one, another audience's, another account's, or not a person refused;
  a claim of nobody served; reviews held a minute, refusals ten seconds, an unanswered review not held.
  The client: the TokenRequest's body, one mint for concurrent reads, kept until ten minutes before its
  end, minted again after a 401, a mint refused, only a vouched identity sent. Over real TLS end to end
  with a dev-api running the real gate: the person dev-api believed is the front proxy's, not a forged
  header's; without the front proxy's certificate, with a forged one or no user, dev-api is never asked;
  the same claim straight to dev-api is refused; an older dev-api still answers. dev-api refused, silent
  (a 200 ms timeout) or unable to review: those routes 503, `/readyz` 200, discovery and whoami 200, the
  clock asks nothing. The shapes against fixtures taken from the live documents' fields, and back into
  dev-api's documents key for key (`newsOf` equal). Paths, namespaced gets, and every refusal before
  dev-api. Discovery's verbs against the three controllers' filters, over the wire with a dev-api that
  fails the test if asked. The page's fallback (404 and 503 fall back; 401, 403, 400, 5xx and network
  errors do not; both failing throws the fallback's error) and its wiring, the "as of" code unchanged,
  `reads()`. The RBAC, dev-api's wiring and counts, the process's one call to dev-api, the sizes. Changed
  where C3 legitimately changed them: C1's (the Role's first two rules, the entry's imports, dev-api
  naming the aggregator's account, the dev-api pin), C2's (the parent's verbs, `__devCalls`, the pin),
  step 6's (the statuses' read), call-counter's (`/system/calls`), and the B1, B2, B4b and B4c pins,
  which now measure C3's share out.
- **To verify (read-only where possible),** after a page on C3's release has loaded and the dev-system
  pods have settled. `$B` is `https://rancher.ourhome.dev/k8s/clusters/local` and `-H "Authorization:
  Bearer $(cat rtok)"` is on each curl (never print it).
  - **The process and discovery:** `$B/api/v1/namespaces/dev-system/services/https:ui-aggregator-api:443/proxy/status`:
    `release` C3's, `ready` true, `devApi.lastError` empty. `$B/apis/ui.dev-extension.ourhome.dev/v1alpha1`:
    four resources, `workspaces` and `workspacestatuses` with `["get","list"]`; the APIService
    `Available` `True`; `kubectl api-resources --api-group=ui.dev-extension.ourhome.dev` lists both and
    exits 0 (the namespace-stall guard).
  - **The RBAC:** `.../clusterroles/view`, `edit` and `admin` list `workspaces` and `workspacestatuses`
    with `get`, `list`; `.../clusterroles/dev-api` has `tokenreviews` `create`;
    `.../namespaces/dev-system/roles/ui-aggregator-api` has the `serviceaccounts/token` rule.
  - **The same answers both ways:** `$B/apis/ui.dev-extension.ourhome.dev/v1alpha1/workspaces` against
    `$B/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/registrar`: `items[].status` equal
    to `workspaces` and `metadata.rev`/`changedAt` equal (read within one 15 s tick, or `checkedAt` may
    move between them); `workspacestatuses`' `items` against `/workspaces/status`'s `statuses` the same
    way. `.../namespaces/dev-<ws>/workspaces/<ws>` is that one row.
  - **The sidebar's rows equal before and after:** on the release before (0.3.788), in the visible tab's
    console, `copy(JSON.stringify([...document.querySelectorAll('.dev-sidebar__app .dev-list__row')].map((r) => [r.querySelector('.dev-list__name')?.textContent.trim(), r.querySelector('.dev-list__detail-text')?.textContent.trim() || ''])))`
    and keep it; after C3's load and the 15 s tick, the same expression: equal but for statuses that
    moved meanwhile (compare names first; a row's second line is a status that can move).
  - **The page's path:** `window.__devCalls.reads()` ends with `{resource: 'workspaces', path:
    'ui-aggregator-api', status: 200, why: ''}` and a `workspacestatuses` one the same;
    `window.__devCalls.report(5).perMinute` has `read:workspaces via ui-aggregator-api`, `k8s:list
    workspaces` and `k8s:list workspacestatuses`, and no `read:... via dev-api` and no `dev-api:GET
    /registrar` (the routes moved: page `dev-api:*` for them goes to 0).
  - **dev-api names the aggregator as the caller:** `$B/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/system/calls?minutes=5`:
    `inbound.perMinute` has `ui-aggregator-api:GET /registrar` and `ui-aggregator-api:GET
    /workspaces/{name}`; `direct:GET /registrar` only from tabs on older releases; `callers.believed`
    above 0 and `callers.refused` 0; outbound `k8s:create tokenreviews` about 1 a minute. The aggregator's
    `/status` `devApi`: `ok` rising, `failed` 0, `minted` 1, `tokenHeld` true.
  - **dev-api blocked for the tab** (DevTools, Network request blocking, pattern `*http:dev-api:8080*`,
    which blocks its service proxy and its socket, not the aggregator): the sidebar stays current, its
    rows read through the aggregator on the poll floor (`reads()` keeps saying `ui-aggregator-api`), no
    "As of"; what still needs dev-api's route says so (the agents' dots: "agent state: dev-api is not
    answering"). Blocking the aggregator instead (`*ui.dev-extension.ourhome.dev*`) is a network error,
    which is not an absent aggregator, so there is no fallback: the rows stand for 20 s and then
    "As of HH:MM: dev-api is not answering" with the tooltip "The last read of dev-api failed: Failed to
    fetch". The fallback itself is exercised with a 503 rather than a block (Chrome's `Fetch.enable`
    over CDP, fulfilling `*ui.dev-extension.ourhome.dev*` with 503): `reads()` says `path: 'dev-api'`,
    `why` `ui-aggregator-api answered 503: ...`, and the rows are the same. dev-api really down is not
    tried on the live cluster; the tests cover it (both paths fail, the sidebar says "As of" after 20 s
    with the fallback's reason, as before).

### C4a, as built

- **The split.** C4 as written is two different kinds of change, and they do not need each other. The
  page's writes to dev-api lose the person on the way (the service proxy carries no one), so moving
  them is what makes dev-api know who wrote; that is C4a, built here. The page's Kubernetes writes
  through Steve are already made as the person (Rancher impersonates the logged-in user to the
  apiserver), so moving them behind the aggregator buys one road and a narrower surface, not
  identity; they are 23 functions with 32 write sites in 11 files, each needing its own allowlisted
  resource and verb, and the aggregator's budget could not take them with C4a. That is C4b, planned
  below, and the static test names each of its sites.
- **What moved.** Every write the page makes to dev-api (72 routes, written from 94 functions in 18 modules: the
  conversations, the workspaces, reviews and My Work, GitHub writes, Jira, automations, tools, the VPN,
  rancher-master, Focus, skills and prompts, Strata) now goes through ui-aggregator-api, which forwards
  it to dev-api with the person. Two writes the page made to ConfigMaps through Steve became dev-api
  writes, because the owner's instruction was for dev-api to record the caller on them and both are the
  extension's own records: the stage store (`PUT /workspaces/stages`) and a person's preferences
  (`PUT /prefs/<owner>`). Neither takes on step 9's or 13's semantics: they merge exactly as the page
  did (by workspace; by top-level field), with a 409 retry as dev-api's own stage writer has always
  had.
- **The design: one `proxy` subresource with an allowlist, not resource-shaped writes.**
  `POST|PUT|PATCH|DELETE /apis/ui.dev-extension.ourhome.dev/v1alpha1/namespaces/dev-system/devapis/<area>/proxy/<rest>`
  is dev-api's `<method> /<area>/<rest>` with the query as it came; `<area>` is the route's first
  segment (`workspaces`, `conversations`, `my-work`, `strata`, ...). Chosen over a `devactions`
  create or per-resource subresources for four reasons:
  1. **The verb is authorized, per area.** The apiserver parses the path as resource `devapis`, name
     `<area>`, subresource `proxy`, and maps the HTTP method to `create`, `update`, `patch` or
     `delete`, so it authorizes the person for exactly that before it forwards anything. A role can
     grant one area's writes by `resourceNames`, or creates and not deletes. A generic `create
     devactions` would authorize every write, deletes included, as one `create`.
  2. **Long writes are not cut off.** The apiserver treats a `proxy` subresource as long-running
     (`BasicLongRunningRequestCheck`: the verbs `watch` and `proxy`, the subresources `attach`, `exec`,
     `proxy`, `log` and `portforward`, as remembered from kube-apiserver's config), so its 60 s request
     timeout does not apply, as it does not to dev-api's service proxy today. A workspace's prepare
     (the page allows 600 s), its delete (300 s), a create (120 s), a GitHub write (120 s) and a Strata
     backup (300 s) all exceed it; a `create` of a resource would be cut at 60 s.
  3. **One set of checks.** The body goes to dev-api as the page sent it, so dev-api's own validation
     stays the only validation, with no second schema in the aggregator to drift from it; the binary
     body of a conversation's image passes untouched.
  4. **Small.** The allowlist is data (35 entries, about 1.8 KB as shipped); the forwarding is one client
     function and one route. Per-resource subresources for 72 routes would not fit the budget and
     would double every route's shape.
- **Where.** In the process: `ui-aggregator-api/dev-api-writes.mjs` (the allowlist, the path, the
  checks before dev-api is asked), `dev-api.mjs` (`write`: the forwarding, below), `documents.mjs`
  (discovery), `aggregator.mjs` (the route, its log and counts), `names.mjs`. In dev-api:
  `dev-api/caller-writes.mjs` (the stamping and the two routes), `server.mjs` (the gate's refusal
  marked, the believed-write log line, the routes and their spec entries, `by` on the setup, the
  review run and a submitted comment, `writeDerivedStages` answering what it wrote),
  `dev-api/workspace-setup.mjs` (`setupSummary` serves `by`). In the page: `ui-aggregator-write.mjs`
  (`uiAggDevApiUrl`, `uiAggDevApiWriteOr`, `uiAggDevApiAbsent`), `api.ts` (`devFetch` forwards; its
  errors carry `answeredBy`; the RBAC), `stages.ts` and `prefs.ts` (dev-api first, Steve on a 404 or a
  503), `page-calls.ts` (`writes()`), `ui-aggregator-install.mjs`.
- **The allowlist** (`UI_AGG_DEV_API_WRITES`): every write the page makes to dev-api and nothing else,
  each entry `METHOD[|METHOD] /path` with dev-api's own patterns for names, numbers and ids. Not on it:
  any GET (405: reads move one area at a time, as C3's did), the agents' routes (`/conversations/ring`,
  `/agents/<name>/trigger`), dev-api's system routes, routes the page does not write
  (`DELETE /conversations/<id>/queue`, `/jira/rest/...` writes, `/vpn/request`, `/focus/cards/<id>`),
  and paths that only look like one. A route not on it is a 404 ("... is not a write ui-aggregator-api
  forwards to dev-api"), which the page takes as "not here" and sends by the service proxy: so a route
  a newer page writes that an older aggregator pod does not know still works in a roll, and nothing off
  the list is reachable through here. Another namespace is a 404 too; the only `devapis` live in
  dev-system, beside dev-api. The test holds the list to the page (every page write is on it, every
  entry is one the page writes) and to dev-api (every entry is a route dev-api serves, for that method).
- **What the aggregator sends dev-api, and what it answers.** Each write goes to dev-api's Service as
  C3's reads do: its own token minted for the audience `dev-api`, and `x-dev-caller` built from the
  identity the front proxy vouched for on this request, never from anything the request carries (a
  forged `x-dev-caller`, `Authorization`, `Impersonate-*` or a `by` in the body changes nothing about
  who). The method, the path and query, the content type and the body (streamed, up to 16 MiB) go as
  they came. A write sent twice may be made twice, so the answer says whether it reached dev-api:
  - **never reached** - no token could be minted, no connection within 5 s (refused, unresolved, or a
    pod gone), or dev-api's gate would not take the caller (its refusal now carries `callerRefused:
    true`, so no handler ran; a 401 also drops the held token): a 503 Status, which the page may send
    again by the service proxy;
  - **reached and answered** - dev-api's own answer, a success passed through as it is and a failure
    with `answeredBy: "dev-api"` added to dev-api's body, so the page shows dev-api's 404 or 503 rather
    than sending the write again by the other road;
  - **reached and not answered** - the answer broke off (502) or did not come within 11 minutes (504),
    saying "the change may or may not have been made"; the page shows it and does not send it again;
  - over 16 MiB - a 413, the connection to dev-api cut before the body ends, so dev-api runs nothing.
  node:http rather than fetch, because fetch stops waiting for an answer after five minutes. Every
  forwarded write is logged with who (`for user-r4mdd: POST /workspaces/lte-x/running answered 200 in
  41 ms`) and counted in `/status`'s `forwarded` (`writes`, `byStatus`, `lastWrite`), without who.
- **dev-api records the caller** (`caller-writes.mjs`), from `req.devCaller` (C3's gate) and nothing
  else, where each write is recorded; a write that came another way (the service proxy, an agent, an
  older tab) records no one, and a `by` the request itself carries is dropped:
  - **the stage store** - each record the page writes (`PUT /workspaces/stages`, `{ records }`) gets
    `by`; dev-api's own derivations replace the record without one, so `by` names who set the stage
    that stands, or no one when dev-api derived it;
  - **preferences** - `PUT /prefs/<owner>` merges the fields sent into `dev-prefs-<owner>` (made with
    its `kind` and `owner` labels when missing) and keeps the writer in the annotation
    `dev.rancher.io/written-by` (removed when the writer is not known);
  - **review submissions** - a comment's `submitted_by` beside its `submitted_at` (the PUT the page
    makes for each comment after GitHub took the review), and the review run's `by`
    (`POST /my-work/pr/<n>/review-run`); the GitHub write itself is GitHub's record;
  - **workspace creates** - the setup record's `by` (who asked for it last), served with the setup
    (`GET /workspaces/<n>/setup` and its push);
  - **every write** - one log line, `[dev-api] user-r4mdd via ui-aggregator-api: PUT /workspaces/stages`,
    and C3's inbound count on `/system/calls` (`ui-aggregator-api:PUT /workspaces/stages`).
  This is step 13's "owner on writes" as a record; nothing decides by it yet (13, C6).
- **The page.** `devFetch` (api.ts) is where every write to dev-api leaves the page, from a dozen
  modules, so the forwarding is there rather than at each call site: a write (POST, PUT, PATCH, DELETE)
  to `/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/<route>` goes
  to `/k8s/clusters/local/apis/<group>/<version>/namespaces/dev-system/devapis/<area>/proxy/<rest>` with
  the same method, query, headers (the CSRF header included) and body, through Rancher's proxy, so it
  carries the person. dev-api's service proxy is the fallback only on a 404 or a 503 **that did not
  come from dev-api** (the group not served: an old cluster or a C3 pod in a roll; the APIService
  unavailable; dev-api unreachable or its gate refusing); dev-api's own 404 or 503, a 403 (the person
  may not), and every other failure are shown, never routed around. Reads, Steve, Norman, the
  aggregator's own scale and another cluster's dev-api are not touched. The stage store and
  preferences go to dev-api's new routes first, and are written through Steve as before only when
  those answer 404 (an older dev-api) or 503 (none to reach); the same merge made by the page after
  dev-api could not is the same change, and any other failure keeps the stage batch for the next try.
  `window.__devCalls.writes()` (fifty kept, was twenty) has every one: `{action: 'POST
  /workspaces/{name}/running', name: '/workspaces/lte-x/running', path: 'ui-aggregator-api' |
  'dev-api' | 'steve', status, why, at}`, and the report counts `write:<action> via <path>` beside the
  request's own `k8s:create devapis/proxy` (or `dev-api:POST ...` for the fallback).
- **Impersonated writes: none in C4a.** Nothing here acts as the person against the apiserver; the
  impersonating client (C2) is unchanged and still called only from the scale route. C4b is where the
  page's Kubernetes writes become impersonated ones.

**The page's writes** (every write site the static test finds, `tests/refactor-stepC4.test.mjs`
`SITES`; "service proxy" is dev-api's at `.../services/http:dev-api:8080/proxy`, "aggregator" is
`.../apis/ui.dev-extension.ourhome.dev/v1alpha1/namespaces/dev-system/devapis/<area>/proxy`):

| Site | Call | Target | Moves to |
|---|---|---|---|
| conversations.ts `refreshConversations`, `createConversation`, `startConversationPane`, `typeIntoConversation`, `pressConversationKeys`, `setConversationThinking`, `writeConversationImage`, `forkConversation`; agent.ts `forkAgentSession`, `queueSessionPrompt`, `stageSessionContext`, `renameAgentSession`, `endAgentSession` | `POST /conversations/refresh`, `POST /conversations`, `POST /conversations/{id}/start\|type\|keys\|thinking\|image\|fork\|queue\|context`, `PATCH`/`DELETE /conversations/{id}` | dev-api, service proxy | aggregator `devapis/conversations/proxy` (C4a) |
| workspace-service.ts `requestWorkspace`, tools.ts `createWorkspaceTool` | `POST /workspaces` | dev-api | aggregator (C4a); the setup records `by` |
| workspace-service.ts `retrySetup`, `prepareWorkspaceNow`, `setWorkspaceRunningVia` (a start, and a stop's fallback since C2), `setWorkspaceRoleVia`, `deleteWorkspaceVia`; tools.ts `removeWorkspaceTool`; workspace-status.ts `serverRefresh` | `POST /workspaces/{n}/setup/retry\|prepare\|running\|status/refresh`, `PUT /workspaces/{n}/role`, `DELETE /workspaces/{n}` | dev-api | aggregator `devapis/workspaces/proxy` (C4a) |
| workspace-service.ts `handRancherToken` | `POST /v3/tokens`, then `POST /workspaces/{n}/rancher-token` | Norman, then dev-api | the mint stays (Rancher's token API, with the person's session: the partition's one exception); the hand-over to the aggregator (C4a) |
| stages.ts `flush` (setManualStage, clearManualStage, reconcileStage) | was `PUT /v1/configmaps/dev-system/dev-workspace-stages` (or `POST /v1/configmaps`) | Steve | dev-api's new `PUT /workspaces/stages` through the aggregator, records `by` (C4a); Steve only on its 404 or 503 |
| prefs.ts `savePrefs` (Settings, Focus, the sidebar's seen marks, the starred Rancher) | was `PUT /v1/configmaps/dev-system/dev-prefs-<owner>` (or `POST`) | Steve | dev-api's new `PUT /prefs/<owner>` through the aggregator, annotates the writer (C4a); Steve only on its 404 or 503 |
| reviews.ts `addComment`, `updateComment`, `deleteComment`, `submitReview` (stamps `submitted_at`), `setReviewRun`, `updateReplyDraft`, `discardReplyDraft`, `attachToPr`, `uploadedEmbed`, `startJiraTriage`, `startDependabotReview`, `refreshDependabotReview`, `closeDependabotReview` | `POST /my-work/pr/{n}/comments\|review-run\|upload`, `PUT`/`DELETE /my-work/pr/{n}/comments\|reply-drafts/{id}`, `POST /my-work/jira/{key}/run/{action}`, `PUT`/`DELETE /my-work/dependabot/reviews/{n}` | dev-api | aggregator `devapis/my-work/proxy` (C4a); a submitted comment records `submitted_by`, the run `by` |
| reviews.ts `approvePr`, `approveWithNothing`, `reviewWithBody`, `submitReview`, `replyToComment`, `commentOnPr`, `editReviewComment`, `deleteReviewComment`, `mergePr`, `approveAndMerge`; github.ts `assignToMe`, `requestReviewers`, `removeReviewers`, `describePr`, `rerunFailed`; github-store.ts `writeGithub`, `markReady`, `setBoardStatus` | `POST /github/write` (a GitHub REST write, `mark-ready`, `set-issue-status`) | dev-api, which has external-services-api make it | aggregator `devapis/github/proxy` (C4a) |
| github-store.ts `refreshGithub`; github.ts `refreshMyWorkQueue` | `POST /github/refresh`, `POST /my-work/queue/refresh` | dev-api | aggregator (C4a) |
| jira.ts `jiraApply`, `attachToJira`, `amendJiraRecommendation`, `dismissJiraRecommendation` | `POST /my-work/jira/{key}/apply\|attach\|recommendation/dismiss`, `PUT /my-work/jira/{key}/recommendation` | dev-api | aggregator (C4a) |
| automations.ts `pollNow`, `setMutes`, `setTeam`, `stopRun`; agent-defs.ts `runAutomation`, `deleteAgent` (its runs) | `POST /automations/events/poll`, `PUT /automations/mutes\|team`, `POST /automations/runs/{id}/stop`, `POST /automations/{name}/run`, `DELETE /automations/{name}/runs` | dev-api | aggregator `devapis/automations/proxy` (C4a) |
| tools.ts `startTool`, `renewTool`, `stopTool` | `POST /tools/{ws}/{kind}`, `POST .../renew`, `DELETE /tools/{ws}/{kind}` | dev-api | aggregator (C4a) |
| vpn.ts `vpnLogin`, `vpnLogout`, `vpnDismiss` | `POST /vpn/login\|logout\|dismiss` | dev-api | aggregator (C4a) |
| rancher-master.ts `installRancherMaster` (its record), `removeRancherMaster` | `PUT`/`DELETE /rancher-master` | dev-api | aggregator (C4a) |
| focus.ts `saveFocusConfig`; skills.ts `saveSkill`, `resetSkill`, `savePromptTemplate`, `resetPromptTemplate` | `PUT /focus`, `PUT /skills/{n}`, `POST /skills/{n}/reset`, `PUT`/`DELETE /prompts/{key}` | dev-api | aggregator (C4a) |
| strata/api.ts `createNote`, `updateNote`, `deleteNote`, `restoreNote`, `createLabel`, `updateLabel`, `deleteLabel`, `addNoteLabel`, `removeNoteLabel`, `addLineLabel`, `removeLineLabel`, `uploadImage`, `deleteImage`, `backupNow` | `POST`/`PUT`/`DELETE /strata/notes\|labels\|line-labels\|images/...`, `POST /strata/backup` | dev-api | aggregator `devapis/strata/proxy` (C4a) |
| ui-aggregator.ts `scaleWorkspace` (a stop) | `PATCH .../namespaces/dev-<n>/workspaces/<n>/scale` | the aggregator, impersonated | already moved (C2) |
| credential.ts `mintToken`, `revokeOthers`; previews.ts `mintShareToken` | `POST /v3/token(s)`, `DELETE /v3/tokens/{id}` | Norman | stay: Rancher's token API, minted with the person's session |
| api.ts `ensure`, `ensureRules`, `ensureVersioned`, `ensureSourceConfigMap`, `rollDeployment`, `reconcileApiMounts`, `ensureGithubBrowser`; apps-plus.ts `ensureAppsPlusCrds`; apps.ts `ensureDefaultApp`; certs.ts `ensureCertController`, `ensureOn`; pod.ts `createIfAbsent`; ensure.ts `replaceIfStale`; agent.ts `retireStudioAgent`, `carryCredentialOver` | Steve and raw-Kubernetes creates, updates, patches and deletes of the services' and agent pod's objects, RBAC, CRDs, the APIService, the default Apps, a cluster's certificate controller | Steve, Kubernetes | stay: the install step (the owner's decision) |
| apps.ts `stampRendered` (reconcileUnrendered); ranchers.ts `ensureRancherHosts`; models/appsplus.io.appinstance.js `writeBundle`, `pruneBundles`, `applyClusterDocument` | AppInstance annotation and values saves; Fleet Bundle creates, updates and deletes; cluster documents | Steve | stay for now: the browser's reconcilers, which step 11 retires |
| everything in "C4b, planned" below | Secrets, ConfigMaps, AppInstances, Apps, Jobs, pods | Steve, Kubernetes | C4b (see "C4b, as built" for where each went) |

Not in the table: the page's exec sockets (`create pods/exec`, a terminal's and the workspace tools'),
which are streams and C5's.

- **RBAC.** One new ClusterRole, `ui-aggregator-api-devapis-writers`: `create`, `update`, `patch` and
  `delete` on `devapis/proxy` in the group, bound to no one, labelled `aggregate-to-edit` and
  `aggregate-to-admin` (not `view`). `edit` and `admin` already grant every verb on `services/proxy`,
  and `devapis` lives in dev-system, so whoever could write through dev-api's service proxy (a
  RoleBinding to `edit` or `admin` in dev-system, or a cluster-wide one) may write through this, and
  nobody new; the owner holds `cluster-admin`. Kept current with `ensureVersioned`, installed after
  the readers role and before the Deployment. **No new right for the process and no widened
  impersonation**: it forwards with the token it has minted for dev-api since C3, and its
  ClusterRole's `impersonate` rules are as C2 left them. dev-api's own rights are unchanged (it already
  writes ConfigMaps in dev-system).
- **Sizes.** ui-aggregator-api 61,359 bytes, 63,363 as the PUT carries it (C3: 51,471 and 53,216);
  **its budget is raised from 60,000 to 70,000**, said in `tests/ui-aggregator-api-size.test.mjs`: C4a
  adds the resource every page write to dev-api goes through (the allowlist, which is data, about 3.5
  KB with its checks; the forwarding with its rules for what may be sent again, about 4.2 KB; the
  route, 1 KB), and the 6.6 KB left is less than any earlier sub-step added, so C4b argues its own.
  dev-api 771,885 bytes (C3: 766,016): 5,448 in C4a's whole pieces (the module, the two routes, their
  spec entries, the handlers, the log line), measured out of the earlier pins by `tests/c4-share.mjs`
  as C3 measured its own, and 421 inside code that was there; 273,021 as the PUT carries it (budget
  900,000). external-services-api unchanged (143,846; 148,799). `boot.sh`, `terminal-tools.sh`,
  `tmux.conf` unchanged; no API version changed (the new resources are in `v1alpha1`).
- **Rollout** (the first page load of C4a's release, as admin). The page writes dev-api's source and
  rolls it, then the aggregator's source (rolled), its roles (the writers role created, aggregated into
  `edit` and `admin` within a second) and the APIService's stamp. Each window falls back or is the
  status quo, and the APIService stays Available (discovery is static):
  1. a C3 aggregator pod still serving: `devapis` is a 404 there, so every write goes by the service
     proxy, as before; the stage store and preferences reach a C4a dev-api's routes that way (no
     caller, no `by`), or, with a C3 dev-api, answer 404 and are written through Steve;
  2. a C4a aggregator with a C3 dev-api (dev-api rolls first, so only if its roll is the slower):
     C3's gate believes the caller and runs the route; the two new routes answer 404 and the page
     writes those through Steve; a C3 gate's refusal lacks `callerRefused` and would be shown rather
     than sent again (it refuses only when the apiserver cannot review a token, which C3's check saw
     none of);
  3. a person who is not the owner, in the second before the controller aggregates the writers role
     into `edit`: the apiserver's 403, shown; the owner's `cluster-admin` is unaffected;
  4. a tab on an older release writes by the service proxy and through Steve as before, counted
     `direct:` on `/system/calls`.
- **Rolling back** to C3: check out `f3b6ab57` (0.3.789's code and the plan's C3 notes), set the next
  unused version, build, publish, install. That page rewrites the aggregator's source (no `devapis`)
  and dev-api's (no new routes, no stamping), and writes as C3 did. It does not know
  `ui-aggregator-api-devapis-writers`: remove it by hand (`kubectl delete clusterrole
  ui-aggregator-api-devapis-writers`; harmless if left, it grants a resource a C3 pod answers 404).
  What C4a recorded stays and is harmless: a `by` in stage records (the page passes records through),
  `submitted_by` on comments, `by` in run.json and setup records, the `written-by` annotation on
  preferences. Removing the whole aggregator: as C1's list, with this ClusterRole added to step 5's.
- **Not covered.** C4b's Kubernetes writes (below); the exec sockets (C5); a downstream cluster's
  dev-api (there is one, on `local`; `uiAggDevApiUrl` forwards only `local`'s); per-person checks in
  dev-api (C6, step 13: anyone allowed `create devapis/proxy` on an area may write any of its routes,
  as anyone allowed `services/proxy` may today, and `PUT /prefs/<owner>` writes the owner the page
  names). The long-running treatment of a `proxy` subresource is as remembered, not re-read in this
  pass: the live check below times a prepare through the aggregator. Rancher's proxy refused a request
  body over 1 MiB on Steve's path (0.3.766's source ConfigMap); whether it does on the `/apis` path
  was not read, and the aggregator's 16 MiB is a bound on what one request can make dev-api hold, far
  above anything the page sends.
- **Tests** (`tests/refactor-stepC4.test.mjs`, 16). Discovery (the parent and its proxy, nothing a
  sweeping controller asks for, over the wire with a dev-api that fails if asked, a GET 405, readiness
  green). The allowlist both ways against the page's 72 routes and against dev-api's route table, and
  twenty-one writes it refuses. The path, the namespace, the verb, an unlisted route and no client, all
  answered before dev-api. End to end over real TLS with a dev-api running the real gate: the front
  proxy's person reaches dev-api, not a forged `x-dev-caller`, `Authorization`, `Impersonate-User` or
  body `by`; the body, query and content type as sent (a conversation image's bytes, a delete's
  `?tree=1`); one token minted; logged with who, counted without. No certificate, a forged one or no
  user: 401 and dev-api never asked; an identity the front proxy did not vouch for: nothing minted or
  sent. What comes back: dev-api's 404, 503, 409 and a non-JSON 500 marked as its own; dev-api down a
  503 "nothing was sent"; its gate refusing a 503 and the token dropped; no token a 503; silent a 504
  "may or may not"; too long a 413. dev-api's recording: the stamp, the stage records, the preferences
  (made, merged, annotated, the annotation removed for an unknown writer, three tries on a 409), end to
  end through the aggregator and by the service proxy, `setupSummary`'s `by`, and the wiring in
  server.mjs (the refusal's mark, the log line, the routes, the spec, the setup, the run, the comment).
  The page: the URL mapping for every route; `uiAggDevApiWriteOr`'s fallback (404 and 503 fall back; a
  marked 404 or 503, 401, 403, 409, 502, 504 and network errors do not); `devFetch` run for real for
  every one of the 72 routes (through the aggregator, then by the service proxy on an unmarked 503),
  dev-api's marked 404 and a 403 not routed around, and reads, Steve, Norman, the scale and another
  cluster untouched; stages.ts run for real (dev-api records `by`; 404 and 503 write through Steve
  and say so; a 409 keeps the batch for the next change); the wiring and `writes()`. **The static
  test of every write site**: 169 sites in 139 functions across 32 files, each `install`,
  `aggregator`, `dev-api` (checked to reach dev-api through devFetch, and nothing else when that is all
  it does), or named: `norman`, `fallback`, `reconciler` (step 11) or `c4b`; a new site, or one gone,
  fails it, and the `c4b` list is the plan's below. The RBAC and the sizes. Changed where C4a
  legitimately changed them: C1's (the builtins the process takes, the budget), C2's (subresources may
  now be created and deleted; the budget), C3's (the resource list, the gate's refusal, the caller
  header's uses, the budget), step 4's preferences rig (now also through dev-api's route, and once
  without it), B2's `devFetch` error, and the B1, B2, B4b, B4c, C1, C2 and C3 pins, which now measure
  C4a's share out.
- **To verify (read-only where possible),** after a page on C4a's release has loaded and the dev-system
  pods have settled. `$B` is `https://rancher.ourhome.dev/k8s/clusters/local` and `-H "Authorization:
  Bearer $(cat rtok)"` is on each curl (never print it). `<ws>` is a throwaway workspace.
  - **The process and discovery:** `$B/api/v1/namespaces/dev-system/services/https:ui-aggregator-api:443/proxy/status`:
    `release` C4a's, `ready` true, `forwarded` present. `$B/apis/ui.dev-extension.ourhome.dev/v1alpha1`:
    six resources, `devapis` with `[]` and `devapis/proxy` with `create, delete, patch, update`; the
    APIService `Available`; `kubectl api-resources --api-group=ui.dev-extension.ourhome.dev` exits 0
    (the namespace-stall guard).
  - **The RBAC:** `$B/apis/rbac.authorization.k8s.io/v1/clusterroles/ui-aggregator-api-devapis-writers`
    with the two labels; `.../clusterroles/edit` and `admin` list `devapis/proxy` with the four verbs,
    `view` does not. SubjectAccessReviews (a POST that stores nothing) for `{"group":"ui.dev-extension.ourhome.dev","resource":"devapis","subresource":"proxy","verb":"create","namespace":"dev-system","name":"workspaces"}`:
    `user-r4mdd` with the authenticated groups allowed, `c4-nobody` with them not.
  - **One write without the page, harmless:** `curl -s -X POST -H 'Content-Type: application/json' -d '{}' $B/apis/ui.dev-extension.ourhome.dev/v1alpha1/namespaces/dev-system/devapis/conversations/proxy/refresh`
    answers the conversation listing (dev-api's `POST /conversations/refresh` re-reads it and changes
    nothing else). Then: the aggregator's log (`$B/api/v1/namespaces/dev-system/pods/<its pod>/log?tailLines=20`)
    has `for user-r4mdd: POST /conversations/refresh answered 200 in ... ms`; dev-api's log has
    `[dev-api] user-r4mdd via ui-aggregator-api: POST /conversations/refresh`;
    `$B/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/system/calls?minutes=5` has
    `inbound` `ui-aggregator-api:POST /conversations/refresh` and `callers.refused` 0; `/status`'s
    `forwarded.lastWrite.what` is `POST /conversations/refresh`. Refusals that change nothing: a GET
    of the same path is a 405; `.../devapis/system/proxy/calls` (a POST) a 404 "is not a write
    ui-aggregator-api forwards to dev-api"; `.../namespaces/default/devapis/conversations/proxy/refresh` a 404.
  - **From the page, on `<ws>`** (in the visible tab's console, `window.__devCalls.writes()` after each):
    1. **its stage** - pick a stage on `<ws>`'s rail: an entry `{action: 'PUT /workspaces/stages',
       name: '/workspaces/stages', path: 'ui-aggregator-api', status: 200}`; the record that stands is
       in `$B/api/v1/namespaces/dev-system/configmaps/dev-workspace-stages`, `data["stages.json"]`, `<ws>`'s
       with `"manual":true` and `"by":"user-r4mdd"`. Releasing the hold is the same write;
    2. **a preference** - Settings, choose the CLI it already has (no change in effect): an entry
       `PUT /prefs/<owner>` via `ui-aggregator-api`; the ConfigMap
       (`$B/api/v1/namespaces/dev-system/configmaps?labelSelector=dev.rancher.io%2Fkind%3Dprefs`)
       has the annotation `dev.rancher.io/written-by: user-r4mdd`;
    3. **create, start, prepare and delete** - make `<ws>` from the page: `POST /workspaces` via
       `ui-aggregator-api`, and `$B/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/workspaces/<ws>/setup`
       has `setup.by` `user-r4mdd`; Stop and Start it (the stop is C2's scale, the start `POST
       /workspaces/{name}/running` via `ui-aggregator-api`); its Prepare again (`POST
       /workspaces/{name}/prepare`), which runs past the apiserver's 60 s, answers 200 rather than a
       504 (the long-running check); Delete it (`DELETE /workspaces/{name}` via `ui-aggregator-api`)
       and its namespace goes completely.
    Each of these has its `[dev-api] user-r4mdd via ui-aggregator-api: ...` line in dev-api's log, and
    none a `dev-api:POST|PUT|DELETE ...` in `window.__devCalls.report(5).perMinute` (the fallback was
    not used); `k8s:create devapis/proxy`, `k8s:update devapis/proxy` and `k8s:delete devapis/proxy`
    are.
  - **A review's caller, when one is submitted anyway:** `$B/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/my-work/pr/<n>/comments`
    has `submitted_by` beside `submitted_at`, and `.../my-work/pr/<n>/review-run` a `by`. (Not a
    write to make for the check: it posts to GitHub.)
  - **The fallback**, with a 503 rather than a block (Chrome's `Fetch.enable` over CDP fulfilling
    `*devapis*` with 503 and a text body, as kube-aggregator answers for an unavailable APIService):
    a stage pick's entry says `path: 'dev-api'`, `why` `ui-aggregator-api answered 503: ...`, and the
    record that stands has no `by` (the service proxy carries no one). A block (a network error) is not
    an absent aggregator: the write fails and says so.

### C4b, as built

- **What C4b buys, and what it costs.** These writes were already made as the person: Rancher
  impersonates the logged-in user for Steve. So moving them buys one road for the page's writes and a
  narrower surface, not identity. What it costs is trust: the aggregator's account can impersonate anyone
  (C2), so every write it learns is code in the cluster's trust base. Each write was therefore moved
  only where it fits one narrow resource (one resource, one verb, one kind of object, a body built here
  from a few named fields, the namespace and the name checked, no general proxy, no new impersonation
  right), routed to dev-api where it is the extension's own record, and otherwise left with its reason.
- **The decisions** (every write "C4b, planned" listed):

| Site | Was | Decision | Now |
|---|---|---|---|
| api.ts `saveSecrets` (Settings) | Steve `PUT`/`POST` `dev-system/dev-secrets-<owner>` (read, merge, write the whole Secret) | **moved** | `PATCH secretstores/<owner>` in dev-system, merge patch `{data: {<key>: <base64> \| null}}`; the aggregator merge-patches `dev-secrets-<owner>`'s data and labels, creating it with the set keys on a 404; **only when `<owner>` is one of the caller's own principals** (the forwarded `principalid` extras, named by the page's rule, now shared as `ui-aggregator-api/owner-name.mjs`) |
| api.ts `migrateGithubToken` | Steve `DELETE dev-system/github-token` (BASE) | **retired** | the one-off migration is gone with its read; the legacy Secret was folded in long ago (read on 2026-11-15: 404) |
| api.ts `setCloudCredentialPropagate` (Settings) | Steve `PUT` of the whole cloud credential Secret, data included, to change one annotation | **moved** | `PATCH cloudcredentials/<id>/propagate` in cattle-global-data, `{spec: {propagate}}`; the aggregator merge-patches the one annotation (`'true'` or null) on `cc-<...>` and nothing else |
| credential.ts `writeSecret`, `replaceSecret` (every agent panel open) | Steve `GET`, then `POST` or `PUT` `dev-agents/agent-credential` | **moved** | `PUT agentcredentials/agent-credential` in dev-agents, `{spec: {token, user, tokenId}}`; the aggregator writes the whole Secret from the three values (unconditional replace, the later tab winning as before; made on a 404, replaced again on a 409) |
| ranchers.ts `storeAgentBearer` | Steve `POST dev-agents/rancher-<name>` (best effort) | **moved** | `POST ranchercredentials` in dev-agents, `{metadata: {name}, spec: {token}}`; the aggregator creates `rancher-<name>` from the name and the token; an existing one is the apiserver's 409, as before |
| apps.ts `deleteWorkspaceInstance`, `deleteInstance`, `ensureCleanupFinalizer` (a share's removal, rancher-master's); ranchers.ts `deleteRancherInstance` | the finalizer as a JSON patch, then `DELETE` the AppInstance (or the store model's `remove()`) | **moved** | `DELETE installations/<name>` (cluster-scoped, as an AppInstance is), through `removeInstallation`; the aggregator reads it, refuses one that does not carry the product's mark for itself, adds `appsplus.io/cleanup` with a JSON patch that tests the resourceVersion, then deletes; the page's wait for the teardown is unchanged |
| agent-defs.ts `saveAgent`, `deleteAgent` (Automations) | Steve `PUT`/`POST`/`DELETE` `dev-agent-<name>` (and `-runs-`, `-watch-`) | **dev-api** | `PUT`/`DELETE /automations/<name>` through `devapis/automations/proxy`: dev-api writes the definition as the page did, names the writer in `dev.rancher.io/written-by`, removes what was kept beside it and the runs, and forgets its 10 s cache of definitions; Steve only on dev-api's 404 (an older dev-api) or 503 |
| apps.ts `createWorkspaceInstance` (a share); ranchers.ts `createRancherInstance`; rancher-master.ts `installRancherMaster` (its AppInstance); previews.ts `retargetPreview`; components/BuilderPanel.vue `createApp`, `save`; models `appsplus.io.app.js` and `appsplus.io.appinstance.js` `save` | the Apps Plus store models' `save()` | **exception: `apps-plus`** | stay |
| rancher-master.ts `controlRancherMaster`; previews.ts `rebuildPreview` | a ConfigMap `control`, and the share's pods deleted, on the cluster the tool runs on | **exception: `downstream`** | stay |
| workspace-tools.ts `startBuilder` | the builder Job deleted and created in `dev-<ws>` | **exception: `trusted-code`** | stays |

- **The exceptions, and why** (the static test's `EXCEPTIONS` holds each reason beside its kind):
  - **`apps-plus`**: an Apps Plus store model's `save()` is an install and its render together: the
    model's `reconcile()` writes the Fleet Bundle in the browser (and for a Rancher instance the
    provisioning Cluster), because Apps Plus has no controller. Moving the AppInstance create alone would
    split one install in two and leave the render where it is; and the object is an App's arbitrary
    manifests or an Installation's arbitrary `values` (for a Rancher instance its admin password, its
    agent token, the GitHub client secret and the chosen cloud credentials), so there is no narrow body
    to build: it would be a general proxy for Apps Plus. This is "it is really installation" and "a
    reconciler step 11 retires": it moves when step 11 takes rendering out of the browser. The share's
    retarget is the same save (a `values.rancherUrl` change re-rendered), and so are the Builder's and
    Rancher's own edit forms for the product's CRDs, which are Rancher resource forms as for any resource.
  - **`downstream`**: `controlRancherMaster` writes the `control` ConfigMap on the sidebar Rancher's
    cluster that rancher-master runs on, and `rebuildPreview` deletes a share's pods on the cluster the
    share is hosted on, which is a sidebar Rancher's whenever one is up (`preferredShareHost`). The local
    aggregator cannot reach a downstream cluster; moving the local case alone would make two roads for one
    action.
  - **`trusted-code`**: the builder is a Job with a hostPath mount of the node's
    `/var/lib/rancher/dev-workspaces`, run as uid 1000, and its spec is tuned with the build (12Gi, the
    8 GB heap, the shared caches). As an aggregator resource its pod template would live in the process
    whose code is the cluster's trust base, every tuning of the build would roll that process (whose
    failure to come up stalls namespace deletion), and its `base` and `ref` arguments would reach a build
    script; all for a write Rancher already makes as the person. A dev-api route instead would need
    `create jobs` for dev-api's own account in every workspace namespace, which is a wider right than the
    person's write it replaces.
  - Unchanged from C4a: `norman` (Rancher's token API with the person's session), `reconciler` (step 11's),
    `install` (the owner's decision) and `fallback` (below).
- **Where.** In the process: `ui-aggregator-api/kube-writes.mjs` (the five resources, their shared checks
  and the one function every call goes through), `owner-name.mjs` (the owner rule, moved out of api.ts so
  the page and the process share it), `documents.mjs` (discovery), `aggregator.mjs` (the route; `/status`
  keeps a store's owner out of `lastWrite`), `names.mjs`, and `dev-api-writes.mjs` (the two automation
  routes on the allowlist). In dev-api: `dev-api/automation-writes.mjs` and `server.mjs` (the routes, their
  spec entry, the wiring, `dropAutoRuns` shared with `DELETE /automations/<name>/runs`). In the page:
  `ui-aggregator-write.mjs` (`uiAggKubePath`, `uiAggKubeAbsent`, `uiAggKubeWriteOr`), `api.ts`
  (`saveSecrets`, `setCloudCredentialPropagate`, the RBAC, `sanitiseOwner` from the shared rule; the
  migration removed), `credential.ts`, `ranchers.ts`, `apps.ts` (`removeInstallation`), `agent-defs.ts`
  (`team` reserved, as dev-api's `PUT /automations/team` is the team), `pages/Settings.vue` (no
  migration), `page-calls.ts`, `ui-aggregator-install.mjs`.
- **The resources and their guards.** Paths are `/apis/ui.dev-extension.ourhome.dev/v1alpha1/...`:

| Resource | Where | Verb (HTTP) | Body read | Name checked | Call(s) made as the caller |
|---|---|---|---|---|---|
| `secretstores/<owner>` | dev-system | patch (`PATCH`, merge patch) | `data`: keys `[-._a-zA-Z0-9]`, values base64 or null | one of the caller's `principalid` extras, named by `uiAggOwnerName`, else 403 | merge patch `dev-secrets-<owner>` (`{metadata: {labels}, data}`); on 404 `POST` it with the set keys; on that 409 the merge again |
| `cloudcredentials/<id>/propagate` (parent `cloudcredentials`, no verbs) | cattle-global-data | patch (`PATCH`, merge patch) | `spec.propagate`, a boolean | `cc-[a-z0-9]+` | merge patch of the one annotation on `cattle-global-data/<id>` |
| `agentcredentials/agent-credential` | dev-agents | update (`PUT`, JSON) | `spec.token` (printable, at most 512), `spec.user`, `spec.tokenId` (names) | `agent-credential` only | `PUT dev-agents/agent-credential` whole; on 404 `POST`; on that 409 the `PUT` again |
| `ranchercredentials` | dev-agents | create (`POST` to the collection, JSON) | `metadata.name` (a Rancher's name), `spec.token` (16-128 letters and digits) | the name's shape | `POST dev-agents/rancher-<name>` with `token: dev-agent:<token>` |
| `installations/<name>` | cluster-scoped | delete (`DELETE`) | none | an RFC 1123 label; the object must carry `dev.rancher.io/workspace: <name>`, `dev.rancher.io/app: <name>` or `dev.rancher.io/kind: rancher`, else 403 | `GET` the AppInstance; JSON patch `[test resourceVersion, add finalizers + appsplus.io/cleanup]` when it is missing and the object is not going; `DELETE` |

  Shared by all five (`uiAggKubeWrite`): the route is entered only with an identity the front proxy
  vouched for on this request (as C2's scale's); the namespace is the resource's own (400 otherwise); one
  method each, and a create on the collection, everything else on one object (405); of the query only
  `dryRun=All`, passed to every write call (400 for any other dry run); the content type (merge patch for
  a `PATCH`, JSON for a `PUT` or `POST`, else 415); a JSON object, at most 1 MiB (400, 413). Every call is
  made through impersonate.mjs's client (`asCaller`, unchanged), from the one function `as` inside
  `uiAggKubeWrite`, with `fieldManager=ui-aggregator-api:<username>` on a `PATCH`, `PUT` or `POST`; the
  five functions are handed `as` and never the client. **A refusal made here is never a 404 or a 503**,
  since the page takes those two as "the aggregator is not there" and would route around it. **A failure
  the apiserver answered is marked `answeredBy: "apiserver"`** (the field C4a added for dev-api's
  answers), so its 404 (the credential or the Installation is gone) is shown rather than read as an
  absent aggregator; the process's own refusals, its 503 (it may not impersonate yet) and its 502s are
  not marked. A success answers `{kind, apiVersion, metadata: {name, namespace}}` (and `dryRun: true`),
  never the object: the Secrets behind four of these hold credentials. Calls are logged with who and what
  (`as user-r4mdd: PATCH /api/v1/namespaces/dev-system/secrets/dev-secrets-local---user-r4mdd (2 keys)
  answered 200 in 12 ms`), never a value, and counted in `/status`'s `impersonated`, whose `lastWrite`
  shows a store as `dev-secrets-<owner>`, since `/status` names no one.
- **The page.** Each moved write goes through `uiAggKubeWriteOr`: the aggregator through Rancher's proxy
  (`/k8s/clusters/local/apis/...`, so the request carries the person), and the old Steve write as
  `viaSteve` only on a 404 or a 503 **that the apiserver did not answer for the object** (the group not
  served, an older aggregator pod in a roll, the APIService unavailable, the process not yet allowed to
  impersonate). A 403 is the person's and is shown; so is the apiserver's marked 404, a 409, a 422 and a
  network error. `window.__devCalls.writes()` notes each: `{action: 'patch secretstores', name:
  'local---user-r4mdd', path: 'ui-aggregator-api' | 'steve', status, why, at}` (`patch
  cloudcredentials/propagate`, `update agentcredentials`, `create ranchercredentials`, `delete
  installations`), and the report counts `write:<action> via <path>`. The automation definitions use the
  C4a road (devFetch to dev-api, through `devapis`), with Steve on dev-api's 404 or 503, noted `PUT
  /automations/{name}` or `DELETE /automations/{name}` via `steve`. A write through Steve leaves the
  `written-by` annotation as it was, as C4a's preferences do.
- **Behaviour that changed, on purpose.** A secret store is written only for the person whose principal
  names it: a page that could not read `/v3/users?me=true` used to write `dev-secrets-anonymous`, and now
  gets a 403. Settings no longer reads the legacy `github-token` Secret. The cloud credential's data no
  longer travels to the browser and back to change its flag. An automation's definition takes effect on
  dev-api's next event rather than within its 10 s cache.
- **RBAC.** One new ClusterRole, `ui-aggregator-api-kube-writers`, bound to no one, labelled
  `aggregate-to-edit` and `aggregate-to-admin` (not `view`): `patch` on `secretstores` and
  `cloudcredentials/propagate`, `update` on `agentcredentials`, `create` on `ranchercredentials`, `delete`
  on `installations`, each exactly the verb it serves. `edit` and `admin` grant the same verbs on the
  Secrets behind the first four, so whoever may change those Secrets in their namespace may ask the
  aggregator to, and passes the second check as themselves. `installations` is cluster-scoped, so only a
  cluster-wide `edit` or `admin` (or `cluster-admin`) grants it, and the second check is Apps Plus's
  `delete appinstances`, which `edit` and `admin` do not carry: today only cluster admins pass both.
  Rancher's per-credential roles (the `cc-...` Roles it makes for a cloud credential's creator) are not
  aggregated from `edit`, so a non-admin credential owner needs the propagate right granted (C6). The
  owner holds `cluster-admin`. Kept current with `ensureVersioned`, installed after C4a's writers role
  and before the Deployment. **No new right for the process and no widened impersonation**: its
  ClusterRole and Role are as C3 left them, and every call goes through C2's client.
- **Discovery** now has twelve resources. None of C4b's says `list` or `watch` (which the garbage
  collector and quota need), and the one that says `delete`, `installations`, is cluster-scoped, which the
  namespace controller does not look at (it deletes namespaced resources); `ranchercredentials` says
  `create` and nothing else. So, as before, nothing that sweeps "everything" asks the aggregator, and
  discovery stays static: it never depends on dev-api.
- **Sizes.** ui-aggregator-api 75,737 bytes, **78,205 as the PUT carries it** (C4a: 61,359 and 63,363);
  **the budget is raised from 70,000 to 80,000**, said in `tests/ui-aggregator-api-size.test.mjs`: the
  five resources 6.2 KB (0.65 KB for the annotation to 1.9 KB for the secret store with its owner check
  and create), the shared checks with the one call function, the table and the path 5.3 KB, the route
  0.9 KB, the owner rule 0.7 KB, discovery, names and the `/status` redaction 1.8 KB. 1.8 KB is left, less
  than any C4b resource but the smallest, so C5 argues its own. dev-api 776,615 bytes (C4a: 771,885):
  4,962 in C4b's whole pieces (`tests/c4b-share.mjs`), and the rest 232 bytes smaller (the runs' route
  now calls the shared drop); 274,229 as the PUT carries it (budget 900,000). external-services-api
  unchanged (143,846). `boot.sh`, `terminal-tools.sh`, `tmux.conf` unchanged; no API version changed (the
  new resources are in `v1alpha1`).
- **Rollout** (the first page load of C4b's release, as admin). The page writes dev-api's source and rolls
  it, then the aggregator's source (rolled), the roles (the kube-writers role created and aggregated into
  `edit` and `admin` within a second) and the APIService's stamp. Each window falls back or is the status
  quo, and the APIService stays Available (discovery is static):
  1. a C4a aggregator pod still serving: the five paths are its 404 (unmarked), so each write goes
     through Steve as before and is noted `via steve`; the automation routes are off its allowlist, a
     404, so devFetch sends them by dev-api's service proxy, where a C4b dev-api writes them (no caller,
     no `written-by`) and a C4a dev-api's 404 sends them through Steve;
  2. a C4b aggregator before the role lands: the owner's `cluster-admin` passes; a person who is not the
     owner gets the apiserver's 403 for the first check, shown, for about a second;
  3. a C4b dev-api behind a C4a page (an older tab): the old tab writes as before; the new routes are
     simply unused;
  4. the same page in a C4b roll whose new aggregator pod is not Ready yet: the old pod answers, (1).
- **Rolling back** to C4a: check out `45ae2b5d` (the plan with C4a verified, release 0.3.790's code), set
  the next unused version, build, publish, install. That page rewrites the aggregator's source (no C4b
  resources, so they are 404 to any C4b tab, which then writes through Steve) and dev-api's (no
  automation routes), and writes as C4a did; it brings the token migration back, which finds nothing.
  It does not know `ui-aggregator-api-kube-writers`: remove it by hand (`kubectl delete clusterrole
  ui-aggregator-api-kube-writers`; harmless if left, it grants resources a C4a pod answers 404). What C4b
  recorded stays and is harmless: the `written-by` annotation on automation ConfigMaps, and the field
  manager `ui-aggregator-api:<user>` in the written Secrets' managedFields. Removing the whole aggregator:
  as C1's list, with this ClusterRole added to step 5's.
- **Not covered.** A downstream cluster (the three exceptions above). The session's (rather than the
  token's) principal extras were read in C1 as the same Rancher user's principals; the dry run below
  checks the owner rule against a browser session too. Rancher's per-credential roles for non-admins
  (C6). The aggregated discovery document and `kubectl api-resources` with twelve resources were checked
  against the rules in documents.mjs, not against a live apiserver: the live check below does.
- **Tests** (`tests/refactor-stepC4b.test.mjs`, 20). Discovery: the five, their one verb each, nothing a
  sweeping controller asks for. The path: each resource where its object lives, and nothing else. The
  guard over real TLS with a fake apiserver: a write with forged `Impersonate-*` and `Authorization`
  headers, a body naming another store, namespace, type and labels, and a query with its own field
  manager reaches the apiserver as exactly the merge patch built here, as the front proxy's person, with
  the pod's token, logged with who and no value, `/status` naming no one; no certificate, another CA's
  or no user is a 401 and nothing sent; another person's store a 403 and nothing sent; a service account
  or `system:masters` refused by the client; a body over 1 MiB a 413. An identity not vouched for (a
  copy, a spread, a literal) refused by the real client for each resource, nothing sent. Every write's
  shared checks (namespace, method, collection or object, dry run, content type, object), none a 404 or a
  503 and none sending anything. Each resource's narrowing: the store's owner (both principals pass;
  four near-misses do not), its keys and values, the merge body, the create on 404 and the merge on its
  409; the credential's name, its boolean and the one annotation; the agent credential's name and fields,
  the whole body, replace, create, replace again; the Rancher credential's name, token and body, its 409
  marked; the Installation's labels (three marks pass, four near-misses do not), the finalizer added with
  the resourceVersion test, skipped when there or when going, a lost race not deleting, the 404 marked, a
  dry run dry on every write. What comes back marked and not. The page: the paths, the road (404 and 503
  unmarked fall back to Steve and say so; marked ones, 401, 403, 400, 409, 422, 502 and a network error
  do not), each module's wiring and its note; the automations through dev-api with the Steve fallback,
  `team` reserved, the allowlist. dev-api: a definition saved as the page did with `createdAt` kept and the
  writer named or removed, three 409s, bad names and bodies; removed with what was kept beside it and the
  runs, a missing ConfigMap fine, a failure keeping the runs; the routes after `mutes` and `team`, the
  spec, the shared drop, the module inlined. The owner rule's vectors. The RBAC body (granted equals
  served) and the process's rights unchanged. The one call function, the size budgets. **The static test
  of every write site** (`tests/refactor-stepC4.test.mjs`) now has no `c4b` entry: every site is
  `install`, `aggregator` (checked to build an aggregator path, and nothing through Steve when that is all
  it does), `dev-api`, or a named exception (`norman`, `fallback`, `reconciler`, `apps-plus`,
  `downstream`, `trusted-code`, each with its reason in `EXCEPTIONS`), and a fallback that is a function
  of its own is checked to be called only as the road through Steve. Changed where C4b legitimately
  changed them: C1's (the modules that name the group, the budget), C2's (the client now also called from
  `uiAggKubeWrite`; a top-level resource may be created or, cluster-scoped, deleted; the budget), C3's
  (the resource list, what says delete, the budget), C4a's (the sites, 74 page routes to dev-api, the
  budget, the dev-api pin), B4b's (no migration: no token read outside Settings), and the B1, B2, B4b,
  B4c, C1, C2, C3 and C4a dev-api pins, which now measure C4b's share out. 1486 tests (C4a left 1466).
- **To verify, after a page on C4b's release has loaded and the dev-system pods have settled.** `$B` is
  `https://rancher.ourhome.dev/k8s/clusters/local`, `$G` is `$B/apis/ui.dev-extension.ourhome.dev/v1alpha1`,
  and `-H "Authorization: Bearer $(cat rtok)"` is on each curl (never print it). No step writes the
  owner's secrets or credentials: those are checked with `?dryRun=All`, which the aggregator passes to
  every call it makes, so the apiserver authorizes, admits and validates the write as the person and
  stores nothing.
  - **The process and discovery:** `$B/api/v1/namespaces/dev-system/services/https:ui-aggregator-api:443/proxy/status`:
    `release` C4b's, `ready` true. `$G`: twelve resources, the five with the verbs above and
    `cloudcredentials` with `[]`. The APIService `Available`; `kubectl api-resources
    --api-group=ui.dev-extension.ourhome.dev` exits 0 and lists them; the aggregated document (`$B/apis`
    with `Accept: application/json;g=apidiscovery.k8s.io;v=v2;as=APIGroupDiscoveryList`) has the group not
    stale (the namespace-stall guard).
  - **The RBAC:** `$B/apis/rbac.authorization.k8s.io/v1/clusterroles/ui-aggregator-api-kube-writers`
    with the two labels; `.../clusterroles/edit` and `admin` list the five with their verbs, `view` none.
    SubjectAccessReviews (a POST that stores nothing) for each, e.g. `{"group":"ui.dev-extension.ourhome.dev","resource":"secretstores","verb":"patch","namespace":"dev-system","name":"local---user-r4mdd"}`
    and `{"group":"ui.dev-extension.ourhome.dev","resource":"installations","verb":"delete","name":"x"}`:
    `user-r4mdd` with the authenticated groups allowed, `c4b-nobody` with them not. `$B/apis/rbac.authorization.k8s.io/v1/clusterroles/ui-aggregator-api`
    is as C2 left it (the two `impersonate` rules, nothing new).
  - **The secret store, dry run only:** `curl -s -X PATCH -H 'Content-Type: application/merge-patch+json' -d '{"data":{"C4B_DRY_RUN":"eA=="}}' "$G/namespaces/dev-system/secretstores/local---user-r4mdd?dryRun=All"`
    answers `{"kind":"SecretStore",...,"metadata":{"name":"local---user-r4mdd","namespace":"dev-system"},"dryRun":true}`
    and no value; the store's keys afterwards (`... /api/v1/namespaces/dev-system/secrets/dev-secrets-local---user-r4mdd | jq '.data | keys'`,
    keys only) have no `C4B_DRY_RUN`; the aggregator's log has `as user-r4mdd: PATCH /api/v1/namespaces/dev-system/secrets/dev-secrets-local---user-r4mdd (1 keys (dry run)) answered 200`.
    The same to `.../secretstores/github-user---55104481?dryRun=All` (the other principal) answers 200;
    to `.../secretstores/someone-else?dryRun=All` a 403 "a secret store is written only by its own
    person", and the log has no call for it. The browser session's principals: the same dry run from
    the visible tab's console (`fetch` with `method: 'PATCH'`, the merge-patch content type and the
    `X-Api-Csrf` header from the `CSRF` cookie) answers 200, so the page's own saves will pass the owner
    check. Settings' secret fields are not saved for the check.
  - **The cloud credential:** pick one `cc-...` from `$B/api/v1/namespaces/cattle-global-data/secrets`
    (names and the `dev.rancher.io/propagate-to-instances` annotation only); a dry run `PATCH
    $G/namespaces/cattle-global-data/cloudcredentials/<id>/propagate?dryRun=All` with
    `{"spec":{"propagate":<its current value>}}` answers 200; then the same without `dryRun`, a no-op
    re-save of the value it has (both credentials here, `cc-48v8m` and `cc-5snk6`, were `true` on
    2026-11-15): 200, the annotation as it was, and the Secret's `resourceVersion` expected unchanged
    (the apiserver does not persist an update that changes nothing; expected, not read). A `cc-` that is
    not there: 404 with `answeredBy: "apiserver"`.
  - **The agent credentials, dry run only:** `PUT $G/namespaces/dev-agents/agentcredentials/agent-credential?dryRun=All`
    with `{"spec":{"token":"dry-run:not-a-token","user":"user-r4mdd","tokenId":"token-dry"}}` answers
    200 and the Secret's `resourceVersion` is unchanged; `POST $G/namespaces/dev-agents/ranchercredentials?dryRun=All`
    with `{"metadata":{"name":"c4b-dry"},"spec":{"token":"<54 hex digits>"}}` answers 201 and
    `dev-agents/rancher-c4b-dry` does not exist. The real write happens the next time an agent panel opens
    in the normal way: `window.__devCalls.writes()` then has `{action: 'update agentcredentials', name:
    'agent-credential', path: 'ui-aggregator-api', status: 200}`.
  - **An Installation:** a dry run `DELETE $G/installations/rancher-master?dryRun=All` (or any share's
    name) answers 200 with `dryRun: true`, and the AppInstance is untouched (no `deletionTimestamp`, the
    same `resourceVersion`); `DELETE $G/installations/<an AppInstance without the product's labels>?dryRun=All`
    is a 403 "removes only the Installations this product makes"; `DELETE $G/installations/c4b-none` a
    404 with `answeredBy: "apiserver"`. For a real one, on a throwaway workspace `<ws>`: Share it on
    "This Rancher", then Remove the share: `writes()` has `{action: 'delete installations', name:
    'preview-<ws>', path: 'ui-aggregator-api', status: 200}`, the log has the finalizer patch (when it was
    missing) and the delete as `user-r4mdd`, and `dev-preview-<ws>` is gone as before.
  - **An automation, throwaway:** on Automations, make `c4b-check` (manual, disabled), save it, then
    delete it. `writes()` has `PUT /automations/{name}` and `DELETE /automations/{name}` via
    `ui-aggregator-api`; between the two, `$B/api/v1/namespaces/dev-system/configmaps/dev-agent-c4b-check`
    has the annotation `dev.rancher.io/written-by: user-r4mdd`, and dev-api's log has `[dev-api]
    user-r4mdd via ui-aggregator-api: PUT /automations/c4b-check`; after, the ConfigMap is gone.
  - **The fallback**, with a 503 rather than a block (Chrome's `Fetch.enable` over CDP fulfilling
    `*ui.dev-extension.ourhome.dev*installations*` with 503 and a text body, as kube-aggregator answers
    for an unavailable APIService): the throwaway share's Remove notes `path: 'steve'`, `why`
    `ui-aggregator-api answered 503: ...`, and is made through Steve as before C4b.
  - **A person without the right gets a 403**: the SubjectAccessReviews above for the first check, and
    for the second (`patch secrets` in dev-system, `delete appinstances.appsplus.io`) `c4b-nobody` not
    allowed; the 403 passed through is the tests'. Never try an impersonated write to check it.

### C5, as built

- **What moved: all four of the page's streams, in one step.** The hub (dev-api's `/events` socket, every
  page), an open chat's push (`/conversations/{id}/chat/<ask>`), a conversation's terminal
  (`/conversations/{id}/terminal/<ask>`) and the agent pod's pushed reads (`/agents-api/stream?watch=...`,
  pod-state.ts's event stream) now open through ui-aggregator-api, which carries the person to the same
  dev-api routes; dev-api's service proxy is the fallback only for an open that learned the aggregator is
  absent. Not split, though the plan allowed it: the process's side is one pass-through for every kind
  (the terminal costs one allowlist entry there), and each page site is a small change with its own
  fallback, so splitting would have bought a second roll of the aggregator for nothing. The order of value
  and risk, which is the order the live check should go in: the hub (every page, and the poll floor
  carries the page if it fails), the chat (it reads by asking meanwhile), the agents' stream (a cache
  layer: a read it lacks falls through to a request), the terminal last (the one a person types into, and
  the one with a latency budget). Not moved: the hub's event-stream transport (`/events/stream?sub=`),
  which a page uses only when no socket opened on either road (a chain that carries no WebSocket, such as
  a shared preview on an untrusted certificate), and so stays on dev-api's road where it is reached.
- **Where.** In the process: `ui-aggregator-api/streams.mjs` (the kinds and their routes, the path, the
  refusals, the upgrade's pipe, the event stream), `dev-api.mjs` (`open`: the token and the caller on an
  upgrade or a GET), `aggregator.mjs` (`identify`, shared by requests and upgrades; the `upgrade`
  listener; the plain-GET route; `/status`'s `streams`), `documents.mjs` (discovery), `names.mjs`. In
  dev-api: `server.mjs` (`upgradeCaller`, the gate before every upgrade; `callerOf`, below). In the page:
  `ui-aggregator-stream.mjs` (the roads, the question after a refused open), `events.ts` (the hub),
  `conversations.ts` (the chat's and the terminal's URLs take a road), `chat-conversation.ts` (the chat),
  `components/PodTerminal.vue` (the terminal), `pod-state.ts` (the agents' stream), `page-calls.ts`
  (`window.__devCalls.streams()`), `ui-aggregator-install.mjs` and `api.ts` (the RBAC).
- **The shape: `GET /apis/ui.dev-extension.ourhome.dev/v1alpha1/namespaces/dev-system/streams/<kind>/proxy<dev-api's route>`.**
  The kinds, each with exactly one dev-api route (anything else is a 404 before dev-api is asked):

  | Kind | dev-api route after `proxy` | Transport |
  |---|---|---|
  | `hub` | `/events` | WebSocket |
  | `chat` | `/conversations/<id>/chat/<ask>` | WebSocket |
  | `terminal` | `/conversations/<id>/terminal/<ask>` | WebSocket |
  | `agents` | `/agents-api/stream` with its `?watch=` query | event stream (a plain GET) |

  Chosen over connect subresources on existing resources, and over C4a's `devapis/<area>/proxy` with
  GETs allowed, for three reasons:
  1. **Authorized by kind.** The apiserver parses it as resource `streams`, name `<kind>`, subresource
     `proxy`, verb `get` (an upgrade is a GET; requestinfo.go maps GET to `get`), in dev-system, and
     authorizes the person for exactly that before forwarding. So a role can grant `hub` and `chat` by
     `resourceNames` and not `terminal` (typing into an agent), which `services/proxy` never could, and
     which `devapis/conversations/proxy` could not (chat and terminal share an area).
  2. **Long-running.** kube-apiserver's `LongRunningFunc` is `BasicLongRunningRequestCheck(verbs watch,
     proxy; subresources attach, exec, proxy, log, portforward)` (pkg/controlplane/apiserver/config.go,
     1.36, read), so a `proxy` subresource gets no 60 s request timeout
     (`WithTimeoutForNonLongRunningRequests` skips it), no max-in-flight seat and no API Priority and
     Fairness seat (priority-and-fairness.go: "Skip tracking long running non-watch requests"), and is not
     waited for at shutdown. Connect subresources named `chat` or `terminal` would be none of those, and
     would be cut at 60 s; they would also need parents (`conversations`) this group does not have.
  3. **The route is dev-api's, unchanged.** The page swaps the base of the URL and nothing else (the ask
     stays in the path on both roads), and the process checks the route against one pattern per kind
     rather than mapping it: the kind's name is in the path twice (`streams/terminal/proxy/conversations/
     p-x-1/terminal/<ask>`), which is the price of authorizing by kind.
- **What was relied on about kube-aggregator's upgrade handling** (read in Kubernetes v1.36.0's source,
  2026-11-15): `handler_proxy.go` `ServeHTTP` builds the backend location from the request's path and
  `req.URL.Query().Encode()` (so through the aggregator even an upgrade's query would survive; it is the
  service proxy's `ProxyREST.Connect` whose location has no query, the 0.3.776 lesson, and the ask stays
  in the path because the page uses one form on both roads), answers 503 "service unavailable" while
  the APIService is not Available, and for an upgrade (`httpstream.IsUpgradeRequest`: any `Connection`
  header containing `Upgrade`, so WebSocket and SPDY alike) sets the front proxy's headers on the request
  ahead of time (`transport.SetAuthProxyHeaders`: `X-Remote-User`, a line per `X-Remote-Group` and per
  `X-Remote-Extra-<key>` value), because the upgrade path dials directly and "does NOT use the
  proxyRoundTripper". apimachinery's `upgradeaware.go` `tryUpgrade` then dials with the round tripper's
  TLS config (`proxy.DialURL` takes `TLSClientConfig` from the transport: the front proxy's client
  certificate, the APIService's caBundle, server name `<service>.<namespace>.svc`), writes the request,
  reads the backend's response head, and: on 101 writes the raw bytes it read (head and anything after)
  to the hijacked client connection and copies both ways with `io.Copy` and no deadline until either side
  ends (no rate limit: `MaxBytesPerSec` 0); on a status of 400 or more echoes the backend's response to
  the client (10 s deadline; so a refusal needs a `Content-Length`, which streams.mjs and dev-api's gate
  send); on any other status, or a failed dial, answers through the aggregator's responder, which is
  always 503. The pod-only websocket rule (`AuthorizePodWebsocketUpgradeCreatePermission`, `create` as
  well as `get`) lives in the pod subresources' REST storage (pkg/registry/core/pod/rest/subresources.go)
  and does not apply to an aggregated group, so a terminal is authorized as `get` alone, which is why its
  role is not aggregated into `view`. Not read: Rancher's own proxy for `/k8s/clusters/local/apis/...`;
  it carries upgrades on that prefix for the service proxy's sockets today, and the live check confirms it
  for the group's path.
- **Idle timeouts.** None of the aggregator's or the apiserver's apply to an upgraded connection: the
  apiserver's server has `ReadHeaderTimeout` 32 s and `IdleTimeout` 90 s (secure_serving.go) and no read
  or write timeout, and neither applies once the connection is hijacked; `tryUpgrade` copies with no
  deadline. Node's `requestTimeout` and `headersTimeout` stop at the upgrade, `server.timeout` is 0, and
  the process sets none of its own. What does apply is what applied to the service proxy's sockets
  before: Rancher's proxy and its ingress, which the hub's pings and the chat's 25 s beats already keep
  busy; a terminal that is silent for long is as it was. An event stream through the aggregator is a
  long-running GET with the same treatment, and Go's reverse proxy flushes `text/event-stream` at once.
- **The process's side** (`streams.mjs`). A WebSocket arrives as the listener's `upgrade` event on the same
  TLS connection, so `identify` (the front proxy's certificate and headers, as for every request) runs
  first: no certificate, another CA's or no user is a 401 on the socket. Then the path must be a stream's
  (404), the namespace dev-system (404), the kind's one route (404), the method GET (405), and the upgrade
  `websocket` (400; an event stream with an upgrade 400). A plain GET of a socket's path is a 426
  ("UpgradeRequired") without asking dev-api: the page's question after a refused open (below). Only then
  is dev-api asked, by `devApi.open` with the upgrade's own headers (`Sec-WebSocket-Key`, `-Version`,
  `-Protocol`, `Connection: Upgrade`, `Upgrade: websocket`) and nothing else of the request, plus this
  process's token for the audience `dev-api` and `x-dev-caller` built from the vouched identity (C3's
  client; a forged `x-dev-caller` the page sends never reaches dev-api). On dev-api's 101 its answer goes
  back as it came (status line and raw headers, so its `Sec-WebSocket-Accept` for the page's key and its
  chosen protocol), then any bytes dev-api sent after it, then the two connections are piped (`pipe` both
  ways, `setNoDelay(true)` on both), and either side closing ends the other (a 2 s grace, then destroy).
  Nothing is decoded or re-encoded: there is no WebSocket code in the process at all. What else can come
  back, said on the socket with a `Content-Length` and closed:
  - **never reached a handler** - dev-api's gate refused the caller (`callerRefused`; a 401 also drops
    the held token), no token could be minted, or no connection within 5 s: a 503 that says so;
  - **dev-api's own answer** - a 404 from a dev-api without the route, say: passed on, marked
    `answeredBy: "dev-api"`;
  - **answered and not upgraded** (a 2xx to an upgrade): 502.

  An event stream (`agents`) is the same request without the upgrade, with its query as it came; dev-api's
  2xx goes on with its status, `content-type`, `cache-control: no-store`, `x-accel-buffering: no` and
  `x-state-api` (the version pod-state.ts checks), then its body as it arrives; the page going (the
  response's close) ends dev-api's. Every stream asked for is logged with who and its route without the
  ask (`for user-r4mdd: terminal stream /conversations/p-x-1/terminal answered 101 in 9 ms`) and counted
  in `/status`'s `streams`: `opened`, `open` (now), `byKind`, `byStatus` (101 for a pipe), `last`; who only
  in the log.
- **dev-api's side.** dev-api's routes were already pass-throughs (A5b, A5c) and are unchanged; what is new
  is that every upgrade meets the gate every request has met since C3: `upgradeCaller` runs
  `callerIdentity.check` before any route, believes the aggregator's person beside its reviewed token and
  puts it on the request (`req.devCaller`), serves a socket that claims nobody as before (the fallback
  road, an older tab, a direct caller), and answers a claim it cannot prove with the gate's status and
  `{error, callerRefused: true}`, so the aggregator answers 503 and nothing was opened. Counted on
  `/system/calls` `inbound` without the ask: `ui-aggregator-api:GET /events`, `ui-aggregator-api:GET
  /conversations/{name}/chat`, `.../terminal` (and `direct:` and `refused:` the same way); a TokenReview at
  most once a minute per token, as for requests. **Fixed on the way: `callerOf` took the aggregator for a
  workspace.** It finds a caller's workspace from the connection's address, and the aggregator's pod is in
  `dev-system`, which its `^dev-(.+)$` read as a workspace called `system`; so since C4a dev-api's
  `POST /workspaces/{n}/rancher-token` ("only from a dashboard") refused every hand-over that came through
  the aggregator with a 403, and the hub's owner was looked up by address on every socket. Now a request
  the gate believed (`req.devCaller`) is a page's, nobody's workspace, before any lookup.
- **The page** (`ui-aggregator-stream.mjs`). Both roads end in the same dev-api route:
  `/k8s/clusters/local/apis/ui.dev-extension.ourhome.dev/v1alpha1/namespaces/dev-system/streams/<kind>/proxy<route>`
  and `/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy<route>`. Every
  open starts on the aggregator's. **A WebSocket cannot say why its handshake was refused** (the browser
  shows a close, 1006, and nothing else), so after a socket through the aggregator closes without ever
  opening, the page asks once, with a plain GET of the same path on its own origin: the aggregator answers
  426, while an absent one is answered by the apiserver as the upgrade was (404 for a group not served or
  an older aggregator pod that does not know `streams`; kube-aggregator's 503 while the APIService is not
  Available). Only a 404 or a 503 that nobody marked (`answeredBy`) is absent, and only then does that
  open go by dev-api's service proxy, at once; anything else (426, a 403 that is the person's, a network
  error) keeps the stream on the aggregator's road and its own close handling runs. **Never mid-stream:**
  a stream that opened and dropped (a dev-api roll, an aggregator roll) is opened again on the
  aggregator's road, and a fallback lasts one open, so nothing is remembered: an absent aggregator costs a
  refused handshake and one GET per open, a present one nothing.
  - **The hub** (events.ts): absent, the socket by dev-api's road now; the person refused (403), the poll
    floor and a later try on the same road, never the event stream (that would route around them);
    anything else, the rule from before C5 ("a socket that never opened is a transport this chain does not
    carry"), so the event stream on dev-api's road, as a page on an untrusted origin has always had.
  - **The chat** (chat-conversation.ts): absent, the push by dev-api's road now; else its own backoff on
    the aggregator's road, reading by asking meanwhile as before.
  - **The terminal** (PodTerminal.vue): absent, the same terminal by dev-api's road now
    (`afterAggregatorRefused`); else `afterTerminalClose`, its two minutes of asking again, on the
    aggregator's road. Nothing is done if a person's reconnect opened another socket meanwhile.
  - **The agents' stream** (pod-state.ts): a fetch, so its status is read directly and no second request
    is needed: an unmarked 404 or 503 fetches dev-api's road instead; anything else is the stream's
    answer (a marked 404 is shown as a failed stream and retried on the aggregator's road).
  - **Which road served:** `window.__devCalls.streams()` (fifty kept): `{stream: 'hub'|'chat'|'terminal'|
    'agents', path: 'ui-aggregator-api'|'dev-api', status, why, at}`, noted when a socket opens (status
    101, `why` the reason for the fallback when it was taken), when the question after a refused open is
    answered (its status: 426, 403, or the 404/503 that sent it to dev-api), and for each event stream (its
    HTTP status). Counted as `stream:<kind> via <path>`, beside `socket:ui-aggregator-api hub` (and `chat`,
    `terminal`) for the sockets and `k8s:get streams/proxy` for the event stream and the questions.
- **Readiness.** Unchanged and never dev-api's: `/readyz`, the clock, the TLS sync and discovery call
  nothing of dev-api, and the stream routes call it only when a stream opens. With dev-api gone: `/readyz`
  200, discovery and whoami 200, a stream 503 (tested). A dev-api roll drops every piped stream (dev-api's
  side closes, the pipe ends the page's), and the page reopens each on the aggregator's road as it did
  through the service proxy; an aggregator roll drops them too (the old pod exits five seconds after it
  stops being Ready), and they reopen through the new pod.
- **Discovery** now has fourteen resources: `streams` (kind `Stream`, no verbs) and `streams/proxy` (kind
  `StreamProxyOptions`, `get`). `get` on a subresource is nothing the namespace controller, the garbage
  collector or quota pick (they choose by `delete`, `list`, `watch`), so discovery stays static and never
  depends on dev-api.
- **RBAC.** One new ClusterRole, `ui-aggregator-api-streams`: `get` on `streams/proxy`, bound to no one,
  labelled `aggregate-to-edit` and `aggregate-to-admin`, not `view`. `edit` and `admin` already grant `get`
  on `services/proxy`, the road these streams took before, and `streams` live in dev-system beside dev-api,
  so whoever could open them through dev-api's service proxy (a RoleBinding to `edit` or `admin` in
  dev-system, or a cluster-wide one) may open them through this, and nobody new; the owner holds
  `cluster-admin`. Not `view`: a terminal types into an agent's pane and the apiserver can only ever check
  a socket's `get`. C6 can split it by `resourceNames` (`hub`, `chat`, `agents` for readers; `terminal`
  apart). Kept current with `ensureVersioned`, installed after C4b's role and before the Deployment. **No
  new right for the process**: it opens dev-api's streams with the token it has minted for dev-api since
  C3, and impersonates no one for them.
- **Sizes.** ui-aggregator-api 88,413 bytes, **91,290 as the PUT carries it** (C4b: 75,737 and 78,205);
  **the budget is raised from 80,000 to 92,000**, said in `tests/ui-aggregator-api-size.test.mjs`: the
  stream module 6.1 KB (the kinds, the path and the refusals 1.9 KB, the upgrade's pipe 2.4 KB, the event
  stream 1.4 KB), the client's `open` 3.8 KB, the upgrade listener with the shared front-proxy check and
  the counts 1.6 KB, the plain-GET route 0.5 KB, discovery, names, `/status` and JSON's escaping 1.1 KB.
  There is no WebSocket code in it (nothing is decoded); what costs is refusing before dev-api is asked
  and saying which refusal it was, since the page falls back on two and must not on the rest. 0.7 KB is
  left. dev-api 777,439 bytes (C4b: 776,615): 818 in C5's whole pieces (`tests/c5-share.mjs`: the gate on
  upgrades, its call, the `callerOf` line) and 6 inside code that was there (the dispatcher's `async `);
  274,453 as the PUT carries it (budget 900,000). external-services-api unchanged (143,846). `boot.sh`,
  `terminal-tools.sh`, `tmux.conf` unchanged; no API version changed (the new resources are in
  `v1alpha1`).
- **Rollout** (the first page load of C5's release, as admin). The page writes dev-api's source and rolls
  it, then the aggregator's source (rolled), the streams role (created, aggregated into `edit` and `admin`
  within a second) and the APIService's stamp. Each window falls back or is the status quo, and the
  APIService stays Available (discovery is static):
  1. a C4b aggregator pod still serving: it does not know `streams` (an upgrade there is answered 404, or
     its socket is dropped and kube-aggregator answers 503; its plain GET is the 404 "is not served"), so
     each socket's question finds it absent and the socket opens by dev-api's road, noted `path:
     'dev-api'`; the agents' stream reads the 404 directly and does the same;
  2. a C5 aggregator with a C4b dev-api (dev-api rolls first, so only if its roll is the slower): a C4b
     dev-api does not gate upgrades, so it serves the stream and records no caller;
  3. a person who is not the owner, in the second before the controller aggregates the role into `edit`:
     the question answers 403, which is theirs: the hub stays on its poll floor and tries again, a chat
     reads by asking, a terminal says it cannot connect and asks again for two minutes; the owner's
     `cluster-admin` is unaffected;
  4. a tab on an older release opens every stream by the service proxy as before, counted `direct:` on
     `/system/calls`;
  5. every open stream drops once in each roll (dev-api's or the aggregator's) and reopens on the
     aggregator's road.
- **Rolling back** to C4b: check out `d767ec44` (the plan with C4b verified, release 0.3.791's code), set
  the next unused version, build, publish, install. That page rewrites the aggregator's source (no
  `streams`) and dev-api's (no gate on upgrades), and opens every stream by the service proxy. It does not
  know `ui-aggregator-api-streams`: remove it by hand (`kubectl delete clusterrole
  ui-aggregator-api-streams`; harmless if left, it grants a resource a C4b pod answers 404). Nothing C5
  recorded outlives it. Removing the whole aggregator: as C1's list, with this ClusterRole added to step
  5's.
- **Not covered.** The hub's event-stream transport (above). A downstream cluster (the page's streams are
  all on `local`). Rancher's proxy carrying an upgrade on the `/apis/<group>` path, and its idle limits,
  are expected from the service proxy's sockets, not read; the live check confirms them. Latency is the
  live check's: the new hop is the apiserver to the aggregator over TLS on the pod network and one more
  pipe, expected to add a millisecond or two to A5b's 7.7 ms median, well inside the partition's 50 ms. A
  `get` is all the apiserver can check for a terminal (above). The process's own idle sockets have no TCP
  keepalive, as dev-api's relay has none.
- **Tests** (`tests/refactor-stepC5.test.mjs`, 19). Discovery (the two, last; nothing a sweeping controller
  asks for; over the wire with a dev-api that fails if asked). The path: each kind its one route, the ask
  in the path and no query on a socket's, every page URL accepted by the process's checks, and fourteen
  refusals before dev-api. **End to end over real TLS with Node's own WebSocket client**, through a fake
  apiserver that forwards an upgrade as kube-aggregator 1.36 does (a direct TLS dial with the front proxy's
  certificate, the person's headers set ahead, then the bytes piped) to the real aggregator and on to a
  dev-api running the shipped `upgradeCaller` over the real gate: a terminal's text, every byte value as
  binary, and a 70,000-byte frame come back exactly; the protocol negotiated by dev-api reaches the page;
  dev-api sees its route with the ask, the token for its audience and the front proxy's person, not the
  page's forged `x-dev-caller` or `Authorization`; the page's close reaches dev-api and dev-api's close
  frame (code and reason) reaches the page; dev-api going away ends the page's socket (1006); a chat and
  the hub the same way; logged with who and no ask, `/status` naming no one, `open` back to 0. No
  certificate, another CA's or no user: 401 and dev-api never asked. dev-api's gate refusing: 503, not
  marked, the token dropped. dev-api's own 404 marked; not upgraded 502; unreachable 503; a plain GET 426
  and a POST 405 without dev-api. The agents' event stream through the same apiserver: its query arrives,
  its first bytes before it ends, `x-state-api` passed on, and dev-api let go when the page aborts.
  Readiness with dev-api gone. dev-api: the gate on upgrades (believed, nobody, refused and marked; counted
  without the ask; one review held), the dispatcher's order, and `callerOf` for a vouched person. The page:
  the roads; the question's verdicts (unmarked 404 and 503 absent; 426, 403, marked ones and network errors
  not); **the hub run for real** (events.ts over stubs): opened on the aggregator's road and noted, a drop
  reopened there with no question; absent, dev-api's road at once and the next open the aggregator's
  again; present, the event stream; 403, neither; **the chat's push run for real** (its code over a fake
  socket) the same; the terminal's `afterAggregatorRefused`; pod-state's stream on both roads and a marked
  404 kept; `window.__devCalls.streams()` and the socket counts; the URL shapes the live scripts pick
  sockets by. The RBAC body and install order, the process's rights unchanged, the one call site of
  `open` per transport, the sizes. Changed where C5 legitimately changed them: A3's and pod-state's rigs
  (pod-state imports the road module and notes), A5b's (the terminal URL's road, `connect` and its close),
  A5c's (the rig's front now also plays the aggregator's road; the page's push opens there; the service
  proxy's tests name that road), C3's (the resource list, `__devCalls`, the caller header's uses), C4b's
  (its slice of discovery), the budget in C1-C4b, and the B1, B2, B4b, B4c, C1, C2, C3, C4a and C4b dev-api
  pins, which now measure C5's share out. 1505 tests (C4b left 1486).
- **To verify (read-only where possible),** after a page on C5's release has loaded and the dev-system
  pods have settled. `$B` is `https://rancher.ourhome.dev/k8s/clusters/local`, `$G` is
  `$B/apis/ui.dev-extension.ourhome.dev/v1alpha1`, and `-H "Authorization: Bearer $(cat rtok)"` is on each
  curl (never print it).
  - **The process and discovery:** `$B/api/v1/namespaces/dev-system/services/https:ui-aggregator-api:443/proxy/status`:
    `release` C5's, `ready` true, `streams` present. `$G`: fourteen resources, `streams` with `[]` and
    `streams/proxy` with `["get"]`; the APIService `Available`; `kubectl api-resources
    --api-group=ui.dev-extension.ourhome.dev` exits 0 (the namespace-stall guard).
  - **The RBAC:** `$B/apis/rbac.authorization.k8s.io/v1/clusterroles/ui-aggregator-api-streams` with the two
    labels; `.../clusterroles/edit` and `admin` list `streams/proxy` with `get`, `view` does not.
    SubjectAccessReviews for `{"group":"ui.dev-extension.ourhome.dev","resource":"streams","subresource":"proxy","verb":"get","namespace":"dev-system","name":"terminal"}`:
    `user-r4mdd` with the authenticated groups allowed, `c5-nobody` not.
  - **Without the page, harmless:** `curl -s $G/namespaces/dev-system/streams/hub/proxy/events` (a plain
    GET) answers 426 `UpgradeRequired` and dev-api is not asked; `curl -s -N
    "$G/namespaces/dev-system/streams/agents/proxy/agents-api/stream?watch=sessions"` streams `: open` and
    `data:` lines (Ctrl-C to stop); the aggregator's log has `for user-r4mdd: agents stream
    /agents-api/stream answered 200 in ... ms`.
  - **The page, on a throwaway workspace `<ws>`:** in the visible tab's console,
    `window.__devCalls.streams()` has `{stream: 'hub', path: 'ui-aggregator-api', status: 101, why: ''}`
    and the same for `agents` with 200; open a conversation's chat: `chat` 101; switch it to the terminal:
    `terminal` 101. None says `path: 'dev-api'`. `window.__devCalls.report(5).perMinute` has
    `socket:ui-aggregator-api hub`, `... chat`, `... terminal`, `stream:<kind> via ui-aggregator-api`,
    and no `socket:dev-api events|chat|terminal` (the fallback was not used). The socket URLs:
    `wss://rancher.ourhome.dev/k8s/clusters/local/apis/ui.dev-extension.ourhome.dev/v1alpha1/namespaces/dev-system/streams/terminal/proxy/conversations/<id>/terminal/<ask>`,
    `.../streams/chat/proxy/conversations/<id>/chat/<ask>`, `.../streams/hub/proxy/events`; the event
    stream `.../streams/agents/proxy/agents-api/stream?watch=...`. `scratchpad/mob/typing.mjs` picks the
    terminal by `terminal` in its URL and `stepA5c.mjs` the chat by `/chat\b` and decodes the ask from the
    URL's end, so both pick these unchanged.
  - **Typing latency** (`typing.mjs`): keystroke frame to first frame back within about 50 ms of A5b's
    median 7.7 ms (p90 11.6 ms); a narrower window still sends channel 4. **The chat push**
    (`stepA5c.mjs`): the user's line and claude's reply on the socket as before (578 ms and 2044 ms from
    `POST .../type` in A5c), no `/agents-api/chat` reads while it is open.
  - **The counters:** the aggregator's `/status` `streams`: `byKind` with `hub`, `agents`, `chat`,
    `terminal`, `byStatus` `{"101": n, "200": m}` and, after the 426 check above, `"426": 1`; `open` the
    sockets and event streams held now; `devApi.failed` not rising. Its log: one `for user-r4mdd: <kind>
    stream <route> answered 101` per open. dev-api's
    `$B/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/system/calls?minutes=5`: `inbound`
    has `ui-aggregator-api:GET /events`, `ui-aggregator-api:GET /conversations/{name}/chat`,
    `ui-aggregator-api:GET /conversations/{name}/terminal` and `ui-aggregator-api:GET /agents-api/stream`,
    no `direct:GET /events` from this tab, `callers.refused` 0, and `/system/agents-api`'s terminals and
    chats opened as before.
  - **Reconnects after a roll:** delete the aggregator's pod (or wait for the next release): the hub, an
    open chat and a visible terminal reopen, and `streams()` notes each again on `ui-aggregator-api`.
    The same after a dev-api roll.
  - **The fallback** (optional live; the tests run it for every stream). CDP's `Fetch` domain does not
    intercept a WebSocket handshake, so it takes two: refuse the socket (`Network.setBlockedURLs` with
    `wss://*streams/chat/proxy*`; expected to block a WebSocket as DevTools' request blocking does, not
    tried) and answer the page's question as an unavailable APIService would (`Fetch.enable` on
    `https://*streams/chat/proxy*`, fulfilled 503 with a text body). Then opening a chat notes `{stream:
    'chat', path: 'dev-api', status: 503, why: 'ui-aggregator-api answered 503'}` and then `dev-api` 101,
    and the chat pushes as before. With only the socket blocked the question answers 426 (the aggregator
    is there): no fallback, the chat reads by asking and tries the aggregator's road again.

### C4b, planned

(Built: see "C4b, as built" above. What changed from this plan: the secret store is `secretstores`, one
`patch`, and checks its owner; the agent credentials are `agentcredentials` (`update`) and
`ranchercredentials` (`create`); `installations` only deletes; the token migration is retired; the
AppInstance and App saves, the share's rebuild and retarget, rancher-master's control and the builder Job
are named exceptions.)

The page's Kubernetes writes outside installation and step 11's reconcilers. Each is already made as
the person (Steve, through Rancher's impersonation of the logged-in user), so C4b is about one road and
narrowness, not identity. The pattern is C2's: a resource of the group per kind of change, in the
namespace the object is in, with explicit verbs; the aggregator acts as the caller through
impersonate.mjs on exactly one object kind, built from a few fields of the body (never passed
through), so the apiserver authorizes the person twice (the group's resource, then the object). No
general impersonating proxy, and no new impersonation right (C2's rules cover these). Each move keeps
today's write as the fallback on a 404 or a 503, as C2's did.

| Site | Call | Target | Proposed |
|---|---|---|---|
| api.ts `saveSecrets` (Settings) | `PUT` / `POST /v1/secrets` `dev-system/dev-secrets-<owner>` | Steve | `personsecrets/<owner>` in dev-system: `update` (keys merged, as now) and `create`, impersonated on that Secret by name |
| api.ts `migrateGithubToken` | `DELETE /v1/secrets/dev-system/github-token` | Steve | retire it: a one-time migration from before the store; or a `delete` on the same resource by name |
| api.ts `setCloudCredentialPropagate` (Settings) | `PUT` a cloud credential Secret in `cattle-global-data`, one annotation | Steve | `cloudcredentials/<id>/propagate` with `patch`, impersonated as a merge patch of that one annotation |
| agent-defs.ts `saveAgent`, `deleteAgent` (Automations) | `PUT`/`POST`/`DELETE /v1/configmaps` `dev-agent-<name>`, `dev-agent-runs-<name>`, `dev-agent-watch-<name>` | Steve | better as dev-api's (the definitions are the extension's own records, and dev-api already serves their runs): `PUT`/`DELETE /automations/<name>` through `devapis/automations/proxy`, as C4a did for the stage store |
| apps.ts `createWorkspaceInstance`, `deleteWorkspaceInstance`, `deleteInstance`, `ensureCleanupFinalizer` (previews; the Rancher instances below) | AppInstance create, finalizer `PATCH`, `DELETE` (`/apis/appsplus.io/v1alpha1/appinstances`) | Steve, Kubernetes | `installations` in the group: `create`, `delete` (the finalizer added by the aggregator as part of the delete), impersonated on `appsplus.io` AppInstances carrying the product's labels |
| ranchers.ts `createRancherInstance`, `deleteRancherInstance`, `storeAgentBearer` | AppInstance create and delete; a Secret `rancher-<name>` in the agent namespace | Steve | the same `installations`; the bearer Secret as `rancheragentcredentials/<name>` (`create`) |
| rancher-master.ts `installRancherMaster` (its AppInstance), `controlRancherMaster` | AppInstance create; `PUT`/`POST` a ConfigMap `control` on a **downstream** cluster | Steve, Kubernetes on another cluster | the AppInstance as above; `control` stays (the aggregator serves `local` only) unless a downstream aggregator is wanted |
| previews.ts `rebuildPreview`, `retargetPreview` | `DELETE` the share pods; AppInstance values save | Steve | `previews/<ws>/rollout` (`create`: delete the pods by label, impersonated) and `installations` (`patch` of `values.rancherUrl` only) |
| workspace-tools.ts `startBuilder` | `DELETE` and `POST /v1/batch.jobs` in `dev-<ws>` | Steve | `workspaces/<ws>/builds` (`create`), impersonated on the one Job by name, or a dev-api route |
| credential.ts `writeSecret`, `replaceSecret` | `POST`/`PUT` the agent pod's credential Secret (the person's minted Rancher token) | Steve | `agentcredentials` (`create`, `update`) by name; the token mint itself stays (Norman) |
| components/BuilderPanel.vue `createApp`, `save`; models/appsplus.io.app.js `save`; models/appsplus.io.appinstance.js `save` | Apps Plus App and AppInstance creates and updates through the store's models (Rancher's own edit forms for the product's CRDs) | Steve | decide in C4b: Rancher's resource forms, already as the person, may stay as Rancher's UI does for any resource; the Builder's App save could move with `installations` |

C4b's verification: no page write through Steve but the install step's and step 11's reconcilers
(the static test's `c4b` list empty), each moved write's 403 shown for a person without the right,
and the aggregator's budget argued again.

### C2 onwards, proposed

- **C2, writes as the caller.** (Built: see "C2, as built" above. What changed from this proposal:
  only the stop moved, since a start is more than a scale.) The process gets an impersonating client: its apiserver client with
  `Impersonate-User`, `-Group`, `-Uid` and `-Extra-*` set from the front proxy's identity, used for
  nothing but a request this caller made. Its ClusterRole grows `impersonate` on `users`, `groups`,
  `uids` and `userextras/*` (Kubernetes cannot narrow impersonation to "whoever is calling", so the
  code is the narrowing, and every impersonated write is logged with its caller and counted). First
  write moved: one the page makes often and can verify cheaply, a workspace's start and stop
  (`setWorkspaceRunning`, a Deployment scale), as `POST /apis/<group>/<version>/namespaces/{ns}/workspaces/{name}/scale`
  or the like. Check: the Deployment's `managedFields` name the person; a user without `patch
  deployments/scale` there gets the apiserver's 403.
- **C3, dev-api's interface over HTTP, and the page's reads.** (Built: see "C3, as built" above. What
  changed from this proposal: `workspaces` became readable rather than a new resource for the list, and
  dev-api believes the caller's header only when it is sent, so every other caller is served as before
  until C6.) The seam above: an HTTP client for
  dev-api built in `server.mjs` (dev-api's Service, a token the pod mints for dev-api's audience, which
  dev-api reviews as external-services-api reviews dev-api's), with the caller's identity in a header
  dev-api trusts only from that account. The page's reads through dev-api's service proxy move to
  resource-shaped GETs under the group, one area at a time (the registrar and statuses first, as the
  most read), each still answered by dev-api's code. A dev-api that is down makes those resources 503,
  not the APIService: the process's readiness must never depend on dev-api.
- **C4, the page's writes.** (Split: C4a built, see "C4a, as built"; C4b planned, see "C4b, planned".)
  The extension's own (conversation lifecycle, prefs, reviews, automations)
  through dev-api's interface with the caller attached (step 13's "owner on writes" falls out of it),
  and the remaining Kubernetes writes the page makes through Steve outside the install step
  (Installations, Settings' Secrets, scaling, deletes) through the impersonating client. Step 11
  (retire the browser's reconcilers) follows.
- **C5, streams.** (Built: see "C5, as built" above. What changed from this proposal: all four of the
  page's streams moved in one step, the agents' event stream with them; the shape is
  `streams/<kind>/proxy<dev-api's route>`.) The hub's pushes, the chat and the terminals become WebSocket upgrades to the
  aggregator through Rancher's proxy and the apiserver (both pass upgrades; their asks stay in a
  base64url path segment, since an upgrade loses its query on that path), piped to dev-api's existing
  pass-throughs (A5b, A5c). Checks: A5b's typing latency, a chat's reply time, reconnecting after a roll
  of either process, and that the apiserver keeps an idle upgraded connection open.
- **C6, the audience.** With the page on the aggregator, dev-api's page routes on 8080 refuse callers
  other than in-cluster services (a token, as external-services-api's callers send), closing A3's
  "the pass-through widens who can read a chat"; each resource is checked against a per-person role
  rather than `system:authenticated`, and the install binds it to the person who owns the cluster.
- **Size.** The process should stay small; its budget is 60 KB as the PUT carries it. A step that needs
  more says why in its notes, and raises the budget in the size test with it.

## Step 9: the stage store's one writer, and the Jira bug stage

### 9, verified (0.3.793)

- Read-only: every review, fix and Jira status carries `manual`; the List's `metadata.stages` has the 133 gone
  workspaces' stored stages; the store had 166 records, none held. The old `PUT /workspaces/stages` through
  the aggregator answers 404 without reaching dev-api. No automation listens to `stage.changed`.
- On throwaway `lte-pr-19185` (a review of rancher/dashboard#19185, merged long ago): derived "Merged";
  "Submitted" held through `PUT .../stage` (200, 67 ms), the record carrying `manual`, `basis` (the Merged
  derivation) and `by: user-r4mdd`; after 40 s and a tick it still held (CO-1 fixed).
- Exactly one `stage.changed` for the choice, `manual: true`, from the writer and not again from the watch.
- Two headless tabs on My Work showed the same "Submitted" as dev-api; the rail said "Stage set by hand." with
  "Back to automatic".
- Letting go (`{stage: null}`) answered the derived "Merged" at once; no other record moved meanwhile. The
  throwaway's delete answered 200 and its namespace was gone in 45 s.
- Not exercised: a bug stage, since no SURE workspace exists (the derivation is covered by tests).
- Next release removes `PUT /workspaces/stages` and the stage ConfigMap watch, kept for one release.

### 9, as built

- **What C4a had already done.** The page's stage writes already went to dev-api, through
  ui-aggregator-api's `devapis/workspaces/proxy`: `PUT /workspaces/stages` `{ records }`, merged by
  workspace onto the store with `writeDerivedStages`'s version check and its three tries on a 409, each
  record stamped with `by`. So on the main road a record dev-api had deleted no longer came back (only the
  page's own pending records were sent). What C4a left, by design ("neither takes on step 9's
  semantics"): the page still reconciled and wrote stages itself (`stages.ts`, its 60 s copy of the store,
  `reconcileStage`, the Steve fallback with the old `{...cache, ...store, ...pending}` merge), still derived
  stages for a dev-api from before the status route and for every Jira bug (`readWork`, `readStale`), read
  `manual` from its own copy, and a manual choice was still released by the next tick (CO-1). No live
  record has ever stood as manual: 0 of the 166 records in `dev-workspace-stages` on 2026-11-15.
- **The one write of a manual stage.** `PUT /workspaces/{name}/stage` `{"stage": "<stage>"}` holds it,
  `{"stage": null}` lets it go (`dev-api/stage-writes.mjs`, `stageWriteRouteFor`). Only a review's or a
  fix's stage, and only one of its kind's (400 otherwise); a bug's is its Jira ticket's (409, "it moves
  when the ticket does"); a workspace with no status is a 404. The record is merged into the store as that
  workspace's alone, by the same writer as the tick's (`stageWriterFor`: GET, merge, PUT with the version
  read, again on a 409, three times), so it never replaces the document and two tabs at once both land.
  It records `by` (C4a's stamp) and the `stage.changed` event, then runs the status tick without reading
  GitHub again (`statusTickNow`; a refresh still marks the workspace fresh first) and answers `{ record,
  status, refreshed }`. The page takes that status like a push. On a replica that is not deriving the
  write is made and answered with the status it has; the deriving one hears it through the watch.
- **`basis`: why a hold now holds (CO-1).** A held record stores the hard derivation it was chosen against,
  `{ stage, stageLabel, round, pr }`, taken from the inputs the status was derived from (what the person
  was looking at), or null when that derivation was a soft guess. `reconcileRecord` keeps the hold against
  any soft guess and against a hard derivation equal to `basis`, and releases it on any other hard one: the
  pull request merges or is approved (another `stageLabel`), another pull request, another round, the
  developer answers. Letting go stores the derivation as it is now (`recordOf`), so "Back to automatic"
  shows what the rules say at once rather than after the next fact.
- **The tick's writes keep a choice made under them.** `writeDerivedStages` passes the store the tick read
  as `seen`; a record whose `at` moved since - a hold chosen while the tick was reading GitHub, or a record
  that appeared - is left for the next tick, which reconciles against it. (It used to guard only a record
  that existed in both.) A merge that changes nothing is no write.
- **`stage.changed` from the writer.** `writeDerivedStages` hands every write to `stageWritten`, which on the
  process that records events diffs the store as written against the stages the automations last took
  (`stageEvents`, as the watch does, so the ids are the same), records the events and moves that baseline.
  A manual choice's event carries `payload.manual: true`; an automation on `stage.changed` is evaluated for
  it like any other (no automation listens to it today: the four definitions are all GitHub-triggered).
  The stage ConfigMap's watch stays one release, for writes that are not that process's (a page on an
  older release writing through Steve, a second replica's PUT in a roll); `takeStages` lays its read over
  the held copy a workspace at a time (`stageWriteNewer`), so a read the watch queued before this process's
  own write is neither diffed backwards nor put back.
- **The bug stage (CO-12).** The status tick reads each SURE bug's ticket every five minutes, or at once on a
  refresh (`readWorkspaceTicket`: `summary,status,resolution,created`, through external-services-api,
  waited out like GitHub's reads when that is not answering), and derives its status with `jiraStageOf`
  (`deriveBugStatus`): `kind: 'jira'`, `bug`, the position as `stage`, the ticket's own status as
  `stageLabel`, "past its deadline" when the triage document's deadline has gone. It is stored like any
  stage (no reconciliation: Jira's fact, nobody holds it), so automations hear a bug move. dev-api inlines
  `jira-steps.mjs` for it, and its own copy of `TRIAGE_ACTIONS` went (the same table, which two copies
  under one name would not even load). The rail offers no stage picker on a bug.
- **The page derives nothing and writes only the route.** `stages.ts` is deleted. `workspace-status.ts`
  lost `readWork`, `readStale`, `coded`/`noteCoded` and every `server === false` path; `readStatusNow`
  asks dev-api to refresh a review, a fix or a bug and returns what is held. `setManualStage` and
  `clearManualStage` are one `writeStage` (`devApi` PUT, through the aggregator by `devFetch`); `isManual`
  and the rail's `manual` read the pushed status's `manual` (`fromServer` now carries `manual` and `bug`).
  The rail's click no longer reads GitHub again after a choice. My Work's `storedStages` reads the status
  document: the statuses' stage and round, and its new `stages`.
- **`stages` in `/workspaces/status`.** The stored `{ stage, round }` of each workspace with no status (one
  deleted, by which My Work's tracker still places an issue), from the deriving process's copy of the
  store; another process leaves it out and a page keeps what it had. ui-aggregator-api passes it as the
  `workspacestatuses` List's `metadata.stages`, and `uiAggStatusesOf` gives it back.
- **ui-aggregator-api's allowlist.** `PUT /workspaces/:w/(role|stage)` in place of `PUT /workspaces/stages`.
  A page on an older release still sends the latter: the aggregator's unmarked 404 sends it by dev-api's
  service proxy, where the route stays one release (no `by`, no `basis`).
- **The record, before and after.** Before: `{ stage, stageLabel?, manual, hard, round, reviewed, pr, repo,
  at }`, plus `by` on a page's write since C4a. After: the same for every derived record; a held one adds
  `basis` (`{ stage, stageLabel, round, pr }` or null) and `by`; a bug's is `{ stage: 'bug-…', stageLabel:
  <Jira status>, manual: false, hard: true, round: 1, reviewed: false, pr: 0, repo, at }`. **Migration:**
  none is written. A held record without `basis` - none live, and any an older tab writes during the roll -
  is released by any hard derivation, which is the rule it was written under; bug records appear as the tick
  first reads each ticket.
- **Where.** `dev-api/stage-writes.mjs` (new: the merge, the writer, the stale-read guard, the route's
  checks, record and handler); `stage-derive.mjs` (`basisOf`, `sameBasis`, the hold rule, the stage orders
  exported); `dev-api/server.mjs` (`workspaceWork`, `deriveBugStatus`, `readWorkspaceTicket`,
  `BUG_READ_EVERY_MS`, `stageWrite`, `writeDerivedStages`, `stageWritten`, `takeStages`'s guard,
  `statusTickNow`, `stageChoiceInputs`, `stageChoose`, the route, its spec, `storedStagesDoc`, the
  document's spec); `jira-steps.mjs` (its comment); `ui-aggregator-api/dev-api-writes.mjs`,
  `ui-aggregator-api/workspace-reads.mjs`, `ui-aggregator-read.mjs`; the page: `workspace-status.ts`,
  `components/WorkspaceRail.vue`, `pages/MyWork.vue`, `workspace-rail.ts`, `issue-stage.mjs` (comments).
  Not changed: `dev-api/automation-events.mjs`, whose header still says the pages write the store,
  because B4c pins that file byte for byte until its switch (about 2026-11-22); seed/agent/boot.sh,
  seed/terminal-tools.sh, seed/tmux.conf; no `containerPort`; no API version.
- **Sizes.** dev-api 791,996 bytes shipped (C5: 777,439): 16,187 in step 9's whole pieces (`jira-steps.mjs`
  inlined 5,250, `stage-writes.mjs` about 5,050, the rest server.mjs's), and -1,630 inside code that was
  there (the old writer's body and the triage table out); 279,841 as the PUT carries it (C5: 274,453; budget
  900,000). ui-aggregator-api 88,460 bytes, **91,340 as the PUT carries it** (C5: 91,290; budget 92,000).
  external-services-api unchanged (143,846). The page: `stages.ts` (290 lines) gone, `workspace-status.ts`
  about 250 lines shorter; in all, outside tests and generated files, 662 lines in and 678 out.
- **Rollout** (the first page load of step 9's release, as admin; dev-api rolls first, then the aggregator):
  1. a new page before dev-api has rolled: holding a stage answers the old dev-api's 404 (by either road),
     shown on the rail for the seconds of the roll; a bug workspace has no stage until the new dev-api's
     first tick reads its ticket; My Work's tracker lacks `stages` until the document carries it;
  2. a tab on 0.3.792: its stage write goes to dev-api's kept `PUT /workspaces/stages` by the service proxy
     (the new aggregator does not forward it) and its event comes from the watch; with no `basis`, its
     hold is released by the next hard derivation as before (CO-1 stays fixed only for new pages); its own
     bug readings sit beside dev-api's pushed ones;
  3. two dev-api pods in the roll: a PUT the other pod serves is written and answered with that pod's last
     status; the deriving pod's watch records the event and its next tick pushes the status.
- **Rolling back** to C5: check out `995db871` (0.3.792's code and the plan with C done), set the next
  unused version, build, publish, install. That dev-api ignores `basis` (a held record is released by its
  next hard derivation), derives no bug (their records stay in the store, unread), and that page writes the
  store and reads bug tickets as before; `stages` leaves the document, which that page never read.
- **Left for the release after:** delete `PUT /workspaces/stages` and the stage ConfigMap's watch
  (`watchStageStore`; `takeStages` stays only if a writer other than the deriving process remains, which step
  12's forwarding removes). Not covered: the hold's live behaviour under a real new fact (the tests run it
  for merged, approved, another pull request and another round).
- **Tests** (`tests/refactor-step9.test.mjs`, 15). `basis` kept over three ticks and released by four kinds
  of new fact, a hold from before `basis` released as before; the route over a ConfigMap with versions:
  merged, never replacing, one GET and one PUT, released to the derivation, a store made when missing; the
  refusals (kind, bug, other, unknown, body) writing nothing; two tabs at once (both land, one 409 and a
  re-read), the same workspace twice, three refusals said; a tick that read before a hold leaves it, a
  deleted record stays deleted, a merge that changes nothing is no write; **server.mjs's own
  `writeDerivedStages`, `stageWritten` and `takeStages` run for real**: a manual choice's event (`manual:
  true`) and an automation on `stage.changed` evaluated to run for it, the watch's same read and a stale
  read making nothing, the ids the watch's own; a derived change's and a bug's events, another replica's
  write reaching the recorder through the watch; the wiring; **`deriveBugStatus` and `readWorkspaceTicket`
  run for real** (positions, the ticket's word, overdue, no write when unchanged, a held bug released); the
  tick's bug read; one bug stage for every view (the page reads no ticket, the rail no picker); **the static
  test that the page has no stage writer but the route** (no store, no reconciliation, one write site); the
  page's `writeStage` and `storedStages` run for real over stubs; `stages` through the aggregator and
  `storedStagesDoc`; the sizes. `tests/stage-derive.test.mjs`: a hard derivation equal to `basis` keeps the
  hold, a different one releases it. Changed where step 9 legitimately changed them: step 4's (`coded`),
  step 6's (the document's `stages`, `fromServer`'s `manual` and `bug`, no derivation in the tab), B4a's
  (a fix's pull request is the status's), `workspace-repo` (the repository rules are dev-api's now), C4a's
  (the allowlist sample, end to end through the new route, the stage-store rig gone, the write-site
  table), and the B1, B2, B4b, B4c, C1, C2, C3, C4a, C4b and C5 dev-api pins, which now measure step 9's
  share out (`tests/step9-share.mjs`). 1519 tests (C5 left 1505).
- **To verify,** after a page on step 9's release has loaded and the dev-system pods have settled:
  `scratchpad/mob/step9.mjs` (headless Chrome on 127.0.0.1:9333; `docker run --rm --network host -v
  <mob>:/m -v /tmp/claude-1000/rtok:/rtok:ro node:24 node /m/step9.mjs`). Read-only first: the ConfigMaps'
  version labels; `/workspaces/status` with `stages`, `manual` on every derived status, any bug statuses;
  the store's held, `basis` and bug records; the List's `metadata.stages`; the old route refused 404 by the
  aggregator; the automation definitions, stopping before any write if one listens to `stage.changed`
  (unless `--fire`). Then on a throwaway it makes with no message (`lte-pr-19185`, a review of a pull
  request merged long ago, whose derived stage is a hard Approved/Merged; `--fix` uses `lte-issue-19174`,
  a fix whose pull request dev-api finds, which also shows in My Work's tracker meanwhile): hold Submitted
  (Feedback) through the aggregator - the answer's status held, the record's `basis` and `by` - **still held
  after two ticks**; one `stage.changed` with `manual: true` and its `matches`; **two tabs on My Work** whose
  sidebar rows say what `/workspaces/status` says for every bug (and the throwaway), and the throwaway's
  rail "Stage set by hand."; let go - back to the derived stage at once; no other record moved but by the
  tick; deleted, its namespace gone. It leaves the throwaway's record in the store, as every deleted
  workspace's stays, and its events in the log.

## Step 10: one Kubernetes informer in dev-api

### 10, verified (0.3.794)

- All eight kinds current, one LIST each and no relists or 410s; over the check, three or four reconnects
  as watches reached their own timeouts, no drops and no errors. dev-api's ClusterRole carries `watch` on
  the five resources; `/automations/defs` and `/registrar/downstream` answer; `PUT /workspaces/stages` is gone.
- One tab held on a workspace page for 5 whole minutes: dev-api's Kubernetes calls **12.2/min** (before:
  49.7 with no page, 75.7 with pages open). The Installation LIST **0/min**; configmap, namespace and
  deployment LISTs 0. Two routes a little over their predictions: pod LISTs 1.8 (bar 1.5: the agent pod's
  lookups) and configmap GETs 4.2 (bar 3).
- Event-driven registrar: a throwaway's row appeared in `/registrar` and in the held tab's sidebar 0.6 s
  after its create answered, and left `/registrar` 0.1 s after its delete answered.
- `dev-terminal` repair: the throwaway's deleted ConfigMap was written back in 1.5 s (bar 15 s), with a
  DELETED and an ADDED on the informer.
- The agent pod runs exactly one registrar loop, the new copy, which retired boot.sh's. It makes no calls at
  all because the pod has no `downstream-exec` credential, as the old loop did not either, so the agent-pod
  saving in the plan does not apply on this cluster today.

### 10, as built

- **What was there.** Six clocks in dev-api listed the same objects (measured read-only on 0.3.793, a
  quiet 30 minutes, 16:08-16:38Z, no page open): the Installations 14.7 times a minute (the registrar's
  15 s reconcile, the status tick and `githubWanted` at 15 s each, the teardown twice a minute, the tool
  sweep), the workspace-labelled namespaces 5.8, pods 4.2, Deployments 3.9, the Bundles 4.8, every
  `dev-terminal` ConfigMap and the automation definitions 8.0 between them, the downstream state
  ConfigMap about 4 GETs; 49.7 apiserver calls a minute in all. With pages open and a workspace made and
  removed (15:59-16:06Z) it was 75.7, adding a namespace GET per tool kind per `/tools` read (6.4). In
  the agent pod `registrar-state.sh` listed every Installation and `kubectl apply`d the downstream
  ConfigMap every 15 s, with a fresh `lastSeen` that made each pass a write. Already done before this
  step: the browser's `dev-terminal` ensures went in step 4 (api.ts has none; `tests/refactor-step4`
  says so), and dev-api repaired a missing one by a LIST on every 15 s reconcile. There was no
  `/automations/defs`; AutomationsTab listed the definitions through Steve every 15 s. The watches dev-api
  already ran: the stage store's (step 9's leftover) and the automations' resource triggers, which are
  the person's own definitions and stay theirs.
- **The informer** (`dev-api/informer.mjs`, inlined; every name `informer*`/`INFORMER_*`). Per kind: a
  LIST, kept by namespace/name with `managedFields` dropped, and the List's resourceVersion (never an
  item's: the reason `watchStageStore` once sat at a minute); then a WATCH from it with
  `allowWatchBookmarks`, `timeoutSeconds` picked at random in 300-600 (client-go's spread, so the kinds
  do not reconnect together). A watch the apiserver ends is watched again at once from the last version
  seen (an event's or a bookmark's), with no LIST; a connection that drops is resumed the same way after
  a second. A 410, as the open's status or as an ERROR event ("too old resource version"), drops the
  version and LISTs again, and what moved across the gap is handed on as ADDED/MODIFIED/DELETED events
  of its own (`informerDiff`), so a reader that acts on events misses nothing. Errors wait 1 s doubling to
  30 s, back to nothing after a watch that brought something or lasted 5 s; a watch refused three times
  running drops its version for a fresh LIST; a watch still open 30 s past its own timeout is given up
  as a dead connection and resumed (a node or proxy that vanished without a FIN). A 404 on the LIST is
  "no such type here" (a downstream cluster's Apps Plus), said once and not asked again, as
  `installations()` always did. A kind's copy is *current* when it has been listed and its watch is open,
  or was within the last 60 s; `list`/`get` answer null/undefined otherwise, and **every reader then
  LISTs as before**, which is also what happens for the seconds after a start and while RBAC is behind
  (see the rollout). Counters per kind (`lists`, `relists`, `gone` = 410s, `watches`, `reconnects`,
  `drops`, `errors`, `events`, `bookmarks`, `current`, `open`, `items`) are on `GET /system/calls` as
  `informer`, beside the call rates. `informerSoon` is the debounce the events use: asks within its wait
  are one run, an ask during a run is one more after it.
- **Every process watches; not lease-gated.** Each dev-api process serves its pages from its own memory
  (`/registrar`, `/tools`, `/workspaces`), and the registrar, teardown and tool sweep already ran in
  every process; gating the watch would have had a non-holder LIST again or serve stale. Two processes
  exist only for the seconds of a roll, and eight watches each is cheap. Only the conversation listing
  moved to the lease (below).
- **What is watched** (`watchKubernetes`, at listen): `instances` (the AppInstances), `wsNamespaces`,
  `wsDeployments`, `wsPods` (`labelSelector=dev.rancher.io/workspace`, as the LISTs had it),
  `toolNamespaces` (`dev.rancher.io/tool`), `terminals` (`fieldSelector=metadata.name=dev-terminal`,
  cluster-wide), `agentDefs` (dev-system ConfigMaps `dev.rancher.io/kind=agent`), and `downstream`
  (the `dev-workspaces-downstream` ConfigMap), which the registrar reads and which, read by GET every
  15 s, had to become an event source once the registrar was one.
- **Who reads the copies** (`kubeList(kind)`, else the old LIST): `installations()` itself, so the
  registrar's reconcile, the status tick and `githubWanted` (`workspacesForStatus`), the teardown, the
  tool sweep, `POST /workspaces`' name check, housekeeping and `GET /workspaces`; `reconcileRegistrar`'s
  Deployments, pods and namespaces; the teardown's namespaces (and its preview pass now uses the
  Installations it already has, not a second LIST); `reapTools` and `GET /tools`; `repairTerminals`;
  `automationDefs` (parsed again only when the copy's version moved); `downstreamState`. `podTool`
  answers a tool namespace from the copy, so a workspace's `/tools` read costs nothing for the tools it
  is not running, and asks the apiserver (`fresh`) only when a start or a renew has just written it.
  `reconcileWorkspaces` lists the Bundles only when an Installation is waiting on them (deleting, with
  the cleanup finalizer, not provisioning a cluster): it was four LISTs a minute for a delete a day.
- **What events set off.** An Installation added, removed or changed in what its status reads (role,
  repository, uid, deletion; not Apps Plus's status writes) calls `workspaceMoved` and kicks the status
  tick; any change to an Installation, a workspace namespace, Deployment, pod or the downstream state
  rebuilds the registrar 0.5 s later (`registrarSoon`), which writes and publishes `/registrar` when the
  list changed (`keepRegistrar`, step 3). The registrar is event-driven: its 15 s clock stays for the
  disk (a tree comes and goes with no event) and reads only the copies. A `dev-terminal` DELETED runs the
  repair 3 s later (`terminalsSoon`: long enough for its namespace's own deletion to show, so a removed
  workspace is not repaired), and an ADDED clears that namespace's repair mark, so the 10-minute gap now
  holds back only a namespace whose repair did not produce one. A tool namespace moving publishes its
  workspace's `/tools`; a definition saved or removed publishes `/automations/defs`.
- **Left alone, and why.** On-demand reads that decide a write: `toolHolders` (the slot count on a
  start, where a copy a few milliseconds behind could let a fourth tool in), `startTool`'s Installation
  GET, `workspaceDelete`'s and `wsTeardown`'s polls, `wsPodReady`'s and `wsFinishNamespace`'s waits (a
  setup's), `toolLogs`. The agent pod's own lookups (`agentPod`, `dev-agents` pods `app=agent`): not a
  workspace kind, and a LIST per container start and per housekeeping exec. The teardown's Bundle,
  BundleDeployment and RoleBinding LISTs, once a minute each. The automations' resource-trigger
  watches (the person's definitions, with their own list+watch). In the agent pod, `mount-downstream.sh`
  and `tunnel-browser.sh` still list every Installation every 20 s (3 a minute each): the same change as
  `registrar-state.sh`'s would take them off the apiserver, but they are not in step 10 and run until
  the agent pod restarts.
- **`/automations/defs`.** `GET /automations/defs` `{ defs }` is `automationDefs()` (what dev-api runs),
  a WATCHABLE topic with a 60 s floor, pushed by the informer. AutomationsTab reads Steve once on load
  and after its own save or delete (as before), and watches the topic instead of its 15 s
  `everyWhileShown` list (`DEFS_PATH`, `defsOf` in agent-defs.ts). `defs` joins the reserved names in
  agent-defs.ts and automation-writes.mjs, so no automation can be called that. No aggregator change:
  the topic rides the hub socket the aggregator already passes through, and the read is dev-api's own.
- **The agent pod.** `GET /registrar/downstream` answers `{ workspaces: [{ name, cluster }] }` from the
  copy: every Installation with a workspace label on a cluster other than `local`, previews and
  storybooks left out (the script's own rule), or a 503 while the copy cannot be vouched for.
  `registrar-state.sh` asks it (`curl -m 10` to `dev-api.dev-system.svc:8080`) and LISTs the
  Installations itself only when that fails (an older dev-api, a 503); with nothing downstream it skips
  the rest of the pass, with no node pass and no apply. It applies the ConfigMap only when a workspace's
  state, detail, replicas or ready changed, or every 10 minutes, since nothing reads `lastSeen`. Two
  workspaces are downstream today (`c-m-j28g6bbz`), so the loop runs, without its LIST and its apply:
  about 12 local apiserver calls a minute fewer (the LIST 4, the apply's GET and PATCH 8); its
  downstream Deployment GETs through Rancher, 4 a minute a workspace, are unchanged. **Getting the new
  loop into a running pod without rolling it** (boot.sh, terminal-tools.sh and tmux.conf are untouched,
  so the pod does not roll): the script now keeps a pidfile, takes over from any other copy of itself on
  start (`pgrep -f '^(/bin/)?sh /seed/registrar-state\.sh'`, which is how boot.sh and the adopter start
  it), and re-execs itself when its mounted file changes. The copy running today predates all of that,
  so `state-api.sh`'s start, which dev-api's supervisor runs whenever the seed moves (agents-api reports
  a stale seed and is restarted), starts the loop when no live pidfile names one, in the background and
  never failing the start. That is the one change to state-api.sh.
- **The listing is the lease holder's.** `listingWork` returns at once on a process that does not hold
  the automations lease; the holder reads the `dev-conversations` document once (`listingDocHeld`) and
  then folds into and serves from memory, writing the ConfigMap only on change as before. Taking the
  lease runs a listing at once; losing it forgets the held document, so a process that gets it back reads
  again. Another process still follows agents-api's stream into `agentsHeld` and answers
  `/conversations` from the ConfigMap (its 60 s memo). This takes the per-listing GET (every stream
  frame that moved, every doorbell, the minute's floor) and the status tick's minute read off the holder.
- **Step 9's leftovers.** `PUT /workspaces/stages`, its OpenAPI entry, `callerWriteStages` and the
  `stages` route in caller-writes.mjs are gone; `callerWritesFor` serves prefs alone. `watchStageStore`
  is gone and not started. `stage.changed` comes from `writeDerivedStages` and `stageWritten` as in step
  9, with the same ids. `auto.stageFeed` stays, unfed (`live: false`), because B4c pins `automationTick`
  byte for byte until its switch (about 2026-11-22): with nothing feeding it the tick's existing branch
  reads the store once a minute when nothing has read or written it (`stageWritten` moves the same
  clock), which is now the backstop for the one write this process does not make, another replica's
  `PUT /workspaces/<name>/stage` during a roll, until step 12's forwarding. Sources tab: the text says
  the API is the store's one writer; the badge reads "read every minute" from `live: false`.
- **RBAC** (api.ts, dev-api's ClusterRole): `watch` added to `appinstances`, `namespaces`, `configmaps`,
  `pods` (its rule also names `pods/log`, where the verb means nothing) and `apps/deployments`. Live
  today the role has no `watch` at all. The core kinds were already watchable through the `dev-api-edit`
  binding to `edit` (which aggregates `view`), but that binding exists so dev-api can grant `edit` to a
  workspace, so the role now says what dev-api does; `appinstances` was watchable through nothing.
  Nothing else changed; no Role or other install module names dev-api.
- **Sizes.** dev-api 805,710 bytes shipped (step 9: 791,996): step 10's whole pieces 16,345 (the
  informer, the wiring, the two routes and their specs), -320 inside code that was there
  (`STEP10_SCATTERED` held at -100), and -2,311 of C4a's pieces taken out (its share is 3,319 now);
  **284,241 as the PUT carries it** (step 9: 279,841; budget 900,000). ui-aggregator-api unchanged:
  88,460 bytes, **91,340 as the PUT carries it** (budget 92,000). external-services-api unchanged.
- **Predicted calls** (dev-api, a minute; "quiet" and "busy" are today's two windows above):

  | Route | quiet | busy | after |
  |---|---|---|---|
  | `k8s:list appinstances` | 14.7 | 16.3 | ~0 (a LIST only at a start or a 410) |
  | `k8s:list configmaps` | 8.0 | 8.6 | 0 (Focus card lists on demand) |
  | `k8s:list namespaces` | 5.8 | 6.4 | 0 (a tool start's slot count on demand) |
  | `k8s:list pods` | 4.2 | 8.6 | ~0.2 quiet; the busy window's 4.6 of setup pod waits stay |
  | `k8s:list deployments` | 3.9 | 4.3 | 0 |
  | `k8s:list bundles` | 4.8 | 5.3 | 1 (the teardown), more only while a delete is in flight |
  | `k8s:get configmaps` | 6.1 | 9.4 | ~1-2: the downstream GET 4 and the conversation reads gone; the stage store's minute read, at most 1, back |
  | `k8s:get namespaces` | 0 | 6.4 | ~0 from `/tools`; setups' and deletes' polls stay |
  | `k8s:list bundledeployments`, `rolebindings` | 1, 1 | 1, 1 | 1, 1 |
  | `k8s:watch *` | 0.2 | - | ~1.1 (eight watches, each reconnected every 5-10 min; the stage watch's 0.2 gone) |
  | **k8s, all** | **49.7** | **75.7** | **~5 quiet: about -45** |

  The agent pod: about -12 local apiserver calls a minute (above), once the new loop runs in it. The
  Installation LIST: about 0 a minute in dev-api (bar: at most about 1).
- **One release, not split.** The informer is one module and each kind is a line in `watchKubernetes`;
  every reader falls back to its old LIST when a copy cannot be vouched for, so a kind that will not
  watch costs what it cost before rather than breaking a reader. That made a 10a/10b split buy no
  safety the fallback does not already give.
- **Rollout** (the first page load of step 10's release, as admin). The page writes dev-api's ConfigMap
  and rolls it, then ensures its ClusterRole, so the new dev-api may start a few seconds before its role
  has `watch` on `appinstances`. Its Installation watch is then refused (403) and backs off; its LIST
  works, so the copy is current for a minute and then not, and the readers LIST as before until the
  role lands and a retry (at most 30 s apart) opens the watch. The role has no version guard, but a tab
  still on 0.3.793 rewrites it only on a downstream cluster (`refreshWorkspaceApis`, from its sidebar),
  where the Installations type is absent and the core kinds are watchable through `edit`; on `local` the
  role is written by a page load, and a load is the new release. The agent seed is rewritten in the same
  load; agents-api reports its seed stale and dev-api's supervisor restarts it, which starts the new
  `registrar-state.sh`, which retires the old loop. A tab on 0.3.793 keeps its 15 s Steve list on the
  Automations page (it never had the topic); a new tab against the old dev-api for the seconds of the
  roll gets no `/automations/defs` frames and keeps its first Steve read. A page or a client still
  sending `PUT /workspaces/stages` gets a 404 from dev-api (the aggregator already refused it).
- **Rolling back** to step 9: check out `2a57a41e` (0.3.793's code with the plan), set the next unused
  version, build, publish, install. That dev-api lists on its clocks again and watches the stage store;
  its ensureRules writes the ClusterRole back without the `watch` verbs; the agent seed goes back, and
  the step 10 `registrar-state.sh` (which re-execs itself when its mounted file changes) becomes the old
  script on the next seed swap, listing again; the old state-api.sh has no adopter, which nothing then
  needs. No data moved: no ConfigMap or file changed shape, and `/automations/defs` and
  `/registrar/downstream` simply 404.
- **Tests** (`tests/refactor-step10.test.mjs`, 23), against a fake apiserver serving a LIST and then a
  WATCH as chunked JSON lines: the pieces (key, backoff, lines, diff, what a 410 says); a kind listed
  once then watched, every event moving the copy, the selector, the List's version, bookmarks allowed,
  `managedFields` dropped; a dropped watch resumed from its last version with the gap's event replayed,
  a watch the apiserver ends watched again, a bookmark moving the version; a hung watch given up past
  its timeout and resumed; a 410 on the open and as an ERROR event, each relisted with the gap told as
  events; LIST failures waiting 40/80/160 ms, three refused watches dropping to a fresh LIST; a 404 said
  once and never asked again, a copy stale after the watch is down; `informerSoon`. **server.mjs's own
  readers and wiring run against the same fake through a real informer**: the eight kinds and their
  selectors; every loop (`reconcileWorkspaces` twice, `reapTools`, `reconcileTeardown`,
  `workspacesForStatus`, `automationDefs` plain and forced, `installations`, `registrarDownstream`)
  making no LIST of a watched kind, only the teardown's three; the Bundle LIST appearing for a delete in
  flight; the fallback LIST when the copy cannot be vouched for, and the static check that every
  periodic reader goes to the copy first; an Installation added, given a role and removed calling
  `workspaceMoved`, kicking the tick and writing and publishing `/registrar`, a status write not moving
  it, all with no LIST; a deleted `dev-terminal` written back, one in a terminating namespace not, the
  mark cleared on ADDED; `/tools` and `/automations/defs` published; `podTool` from the copy and
  `fresh`; the listing's lease gate and `conversationDoc` held and re-read; the routes, the topic, the
  reserved name and the page's watch; `registrar-state.sh` and the adopter; step 9's leftovers gone; the
  RBAC rules (watch on exactly the five); the sizes. Changed where step 10 legitimately changed them:
  step 2's (AutomationsTab has no timer now), step 4's repairer (its `kubeList`), step 9's wiring (no
  stage watch), A2's and A4a's listing rigs (the holder lists), A3's (the document held), C3's
  `/system/calls` line, C4a's (no stage route; its share and its bound), C4b's reserved names, and the
  B1, B2, B4b, B4c, C1, C2, C3, C4a, C4b, C5 and step 9 dev-api pins, which now measure step 10's share
  out (`tests/step10-share.mjs`). 1542 tests (step 9 left 1519).
- **To verify,** after a page on step 10's release has loaded and the dev-system pods have settled:
  `scratchpad/mob/step10.mjs` (`docker run --rm --network host -v <mob>:/m -v
  /tmp/claude-1000/rtok:/rtok:ro node:24 node /m/step10.mjs [--hold 6] [--page <workspace>] [--keep]`).
  Read-only first: the version labels, every kind current on `/system/calls`' `informer`, the routes in
  `/openapi.json`, `/automations/defs`, `/registrar/downstream`, the live ClusterRole's watch verbs. Then
  one tab held on a running workspace's page for six minutes and `/system/calls`' rates against the
  table above, with the Installation LIST rate and `direct:GET /registrar/downstream` (about 4 a minute
  once the agent pod runs the new loop). Then the throwaway `lte-step10-check` (no message; it stops if
  the name has a setup record or an Installation): seconds to its row in `/registrar` and in the held
  tab's sidebar; its own `dev-terminal` deleted and seconds until it is back (bar 15 s); its delete, its
  row and namespace gone; the informer's counters again. It never kills dev-api's pod or cuts its
  connections: recovery is the unit tests'.

## Step 11: the browser's reconcilers retired (installation stays)

### 11, verified (0.3.795)

- The roll: dev-api's first pass stamped all 40 Installations it renders and wrote no Bundle. Every
  `apps-plus-*` Bundle's generation was unchanged against a snapshot taken before the install, and no
  workspace pod was replaced by it. The Ranchers (`color`, `otter`) carry no dev-api stamp.
  (`issue-18062` was started at the same minute, by this check's own headless tab reopening that workspace's
  page, which prepares it; the tab is now left on `about:blank` after every roll.)
- The token mint, with three headless tabs on My Work: tab 1 won the claim, tabs 2 and 3 were told "another
  dashboard is minting it"; exactly one `POST /v3/tokens` and one hand-over; Rancher's list gained exactly one
  token, `dev workspace lte-step11-check`, which the check then deleted (220 before and after). The setup
  went to "ready". Nothing inherited the throwaway's unreachable URL in the window (closed right after the
  mint).
- A render-input change on the throwaway (its own `spec.values.rancherUrl`): dev-api rendered it once,
  7.1 s after the change (5 s settle), Bundle generation 1 -> 2, and nothing more in 90 s. No tab wrote a
  Bundle or an AppInstance at any time.
- The throwaway's delete answered 200 and its namespace was gone in 45 s.
- Found: Rancher holds 210 tokens described "dev workspace ...". A workspace's minted token is never deleted
  with the workspace and has no expiry, before and after this step. Step 21 now deletes it with the
  workspace; the existing ones are the owner's to clear.
- Idle stop: dev-api stopped `issue-18062` at 18:37:32 ("its agent has been idle for 45 minutes and no page
  is showing it"), about 43 minutes after the last tab left its page; the Deployment's `replicas` was written
  by dev-api alone.

### 11, as built

- **What earlier steps had already done.** Step 4 took the page's `dev-terminal` and RBAC ensures (DD-4a),
  the dead review-claim path (DD-4c), the per-tab skill rollout (DD-4d) and `/workspaces/coded` (DD-4e).
  Step 10 put the Installations, the workspace namespaces, Deployments, pods and `dev-terminal` on dev-api's
  informer, so `finishDeletes` runs on events and lists the Bundles only for a delete in flight. C4a sent the
  token hand-over (`POST /workspaces/{n}/rancher-token`) through the aggregator, and C5 fixed `callerOf` for
  aggregator callers. C4b moved the page's Installation deletes to the aggregator (`installations/<name>`, which
  puts the cleanup finalizer on), and named `apps.ts:stampRendered` a `reconciler` site and the Apps Plus model
  saves `apps-plus` sites.
- **What was left (mapped on 0.3.794).**
  - **Rendering.** `reconcileUnrendered` and `rerenderIfStale` (apps.ts) ran on every visible sidebar's sweep
    over every workspace-labelled or Rancher Installation. They rendered one with no Bundle, and re-rendered
    one whose `dev.rancher.io/rendered-from` differed from its App's `definition-by`. dev-api's `wsRenderBundle`
    rendered a workspace once, at setup and only when its Bundle was missing, and never stamped. So the first
    tab to sweep re-rendered every workspace dev-api had made: live, all 33 lte Installations carry the
    browser's stamp `0.3.532|cd06f021`, and their Bundles stayed at generation 1 only because both renderers
    produce the same output. The App model's `redeployInstances` re-rendered every Installation of an App on
    any App save, including ensureDefaultApp's on a release that changed a definition.
  - **Releasing.** `releaseTerminating` (the sidebar's sweep) and the Apps list page's 30 s sweep released
    every terminating Installation beside dev-api's `finishDeletes`. `deleteWorkspaceInstance` (a preview's
    delete) also had a release loop of its own.
  - **Tokens.** `handRancherToken` ran per tab, each tab minting a non-expiring token per wait, with a 5-minute
    dedupe inside the tab.
  - **Idle stop.** `autoStopIdle` ran per tab, with its own clocks in sessionStorage and its own `viewing`.
  - **What dev-api did of these:** the setup's one render, `finishDeletes` for every Installation that does not
    provision a cluster, and the hand-over route. Nothing for idle workspaces.
- **The split, checked today.**
  - **The live Installations (read 2026-11-15):** 43 in all.
    - Two provision a cluster: `color` and `otter` (rancher-single, `kind=rancher`). Every Rancher provisions one.
    - 41 do not: 33 lte workspaces, 2 legacy rancher-dev workspaces, 2 previews, 4 shares and rancher-master. The
      last seven target the downstream `otter`, whose Bundles are in `fleet-default`.
  - **A read-only comparison:** each of those 41 Bundles against render-core's output, under the model's targets
    rule. All 41 are equal (resources, targets and default namespace).
  - **So the plan's split stands, with one widening.** dev-api renders every Installation that does not
    provision a cluster, previews, shares and rancher-master included, not only lte workspaces. The App model's
    save had re-rendered those in the browser, and nothing else would have once that stopped.
  - **The rule is one predicate:** `rendersInBrowser` (render-core.mjs, shared) is
    `spec.provisionCluster.enabled`. It is already the rule `finishDeletes` releases by.
- **The fingerprint: two annotations, and why.**
  - **`dev.rancher.io/rendered-from` keeps its meaning and its format:** the App's `definition-by`, exactly. A
    render by dev-api writes it too.
  - **The reason it cannot carry more:** every tab from before step 11 compares it with the App's stamp, and
    renders again (through the model's save) and rewrites it whenever it is not that value exactly. A longer
    value would have the old tab and dev-api rewriting each other on every sweep for as long as an old tab
    stayed open.
  - **`dev.rancher.io/rendered-inputs` is the new fingerprint** (render-bundles.mjs, `renderFingerprint`):
    `<RENDER_VERSION>.<fnv(App name and spec)>.<fnv(Installation name and spec)>`, over canonical JSON (keys
    sorted).
  - **What it covers:** the renderer's version, the App's templates and default values, and the Installation's
    App, namespace, targets and values.
  - **What it leaves out:** labels, annotations (the stamps live there), status and versions, and Fleet's map of
    clusters to workspaces, which is the environment, not an input.
  - **`RENDER_VERSION`** is raised when render-core's output changes for the same inputs, which renders every
    Installation once.
- **dev-api's renderer** (server.mjs, `wsRenderBundle(name, { why, force, fleetOf })`).
  - **One at a time per Installation** (`wsLocked('render:<name>')`), each turn reading the Installation fresh.
    So the setup's render and the check's never write one Bundle twice.
  - **Guards:**
    - an Installation that is gone, or deleting, is a final failure for a setup and `gone` for the check;
    - one that provisions a cluster is `browser`;
    - no App, or a declared value nobody gives (`renderMissingValues`, which render.ts's `missingValues` now
      asks too), is a final failure, held until the Installation or its App changes.
  - **Unless `force`, a current stamp ends the turn.** The setup forces, so a retry still checks the Bundle is
    there.
  - **Fleet's clusters are read** (dev-api's ClusterRole gains `get` and `list` on `fleet.cattle.io` clusters).
    When they cannot be read, only `local` is known, and a downstream target fails rather than guessing the
    workspace and pruning the one that works.
  - **The model's Bundles:** one per workspace, the wanted ones written first and then the rest pruned, as
    `syncBundle` does. Only a Bundle labelled for the Installation, or owned by it, is pruned.
  - **A Bundle is written only when it differs** (`renderSame`: name and content of each resource, the target
    clusters, the default namespace; Fleet's own defaults kept on a `PUT`). A create's 409 is read and compared,
    not overwritten.
  - **Then the stamps:** one merge patch of the two annotations, when either moved.
  - **Counted** on `/system/calls` as `renders` (`counts` by result since the start: `wrote`, `stamped`, `held`,
    `failed`; the latest twenty; what is waiting to settle) and as `render:<why> <result>` per minute.
- **The check** (`renderCheck`, debounced by `rendersSoon`, 1 s).
  - **Where it runs:** on the lease holder, from the informer's copies, so finding nothing to do costs no call.
    The Apps are a new informer kind; dev-api's ClusterRole gains `watch` on `apps`, and the Apps are LISTed
    while their copy cannot be vouched for.
  - **What asks for it:** every Installation event (`instanceChanged`, SYNCED included), every App event, and the
    lease being taken. Nothing polls.
  - **What it renders:** an Installation whose fingerprint is not the one it carries, once the change has
    settled for 5 s (`renderDue`). A page saving through the Apps Plus model, or the share skill writing its own
    Bundle, finishes within that, and the render finds nothing left to write.
  - **After a failure:** tried again 60 s later. One held back for a missing value is not tried again until it
    changes.
- **The claim** (`POST /workspaces/{n}/rancher-token/claim`, `{"by": "<tab>"}`, workspace-setup.mjs
  `setupTokenClaim`).
  - **Only a setup waiting on a token is claimable.**
  - **The first claimant holds the claim for 60 s,** recorded as `claimedBy` and `claimedAt` on the setup record
    on the shared disk (the rev is not moved: no page needs it).
  - **The holder asking again** is told it holds the claim, and nothing moves or extends.
  - **Anyone else** gets `{claimed: false, retryInMs}`: always a 200, since losing is an answer.
  - **A holder that goes away** loses the claim when it lapses.
  - **The claim belongs to the wait.** The token arriving, a retry, the step finishing or a failure of another
    kind lets it go (`setupClaimLet` in `setupResumed`, `setupAdvance` and `setupFailed`), so a later wait starts
    unclaimed. The runner's own retry while waiting keeps it.
  - **Refused from inside a workspace,** as the hand-over is. The hand-over itself is unchanged and needs no
    claim, so an older tab's still lands.
  - **The page** (`handRancherToken`): each tab names itself once and claims before minting. It mints only when
    it holds the claim, and asks again only after the winner's claim would have lapsed (`retryInMs`). After its
    hand-over it leaves that workspace alone for 5 minutes, as before.
  - **An older dev-api:** its 404 for the route is taken as leave to mint as before.
- **autoStopIdle: moved to dev-api, with a presence route** (open question 2's default: legacy workspaces
  remain, and `issue-18062` is running today).
  - **Why not simply retire it:** with one person per cluster, retiring it is not simpler. It would leave a
    legacy dev server holding 2-3 GB indefinitely.
  - **Why move it:** it was a per-tab reconciler with per-tab clocks, the very thing CO-11 names.
  - **dev-api's `idleStopTick`:** once a minute, on the lease holder, with idle-stop.mjs's `idleStops` and the
    page's rules.
    - Only a local, running, non-preview, non-lte workspace is stopped.
    - Never one whose agent is `working` or `input`.
    - It is stopped after 45 minutes idle, through `workspaceRunning`: dev-api's own account, as it ends a
      tool's lease.
    - With only leased workspaces nothing is read.
    - Blind is not idle: a listing not yet run, stopped or failing stops nothing.
  - **The one fact only a page has, that it is showing the workspace:** WorkspaceDetail says
    `POST /workspaces/{n}/presence` on mount and every 5 minutes while shown (`everyWhileShown`), for a non-lte
    workspace only. dev-api believes it for 12 minutes, in memory.
  - **Why the presence route, and not the hub's subscriptions:** a page's topics are not a contract. The
    workspace page subscribes to `/registrar`, not to anything of its own.
- **What the browser still reconciles, and why.**
  - **The Ranchers** (Installations that provision a cluster): `reconcileUnrendered`, `rerenderIfStale` and
    `stampRendered`, and `releaseTerminating` on the sidebar and on the Apps list page. Only the Apps Plus
    model writes a provisioning cluster (`syncCluster`: the cluster document, the cloud credential resolved
    through Norman). Its teardown waits for that cluster (`hasRemainingResources`). dev-api has none of that.
    The sweep now returns before reading the Apps and the Bundles when there is no Rancher.
  - **A person's own Apps Plus save:** a create, an edit, a retarget, Redeploy, or an App's save for its
    provisioning Installations. That is C4b's `apps-plus`: an install and its render together. For an
    Installation dev-api renders, dev-api then finds the Bundle already right and only stamps.
  - **The token mint itself** (Norman, the person's session), and installation, by the owner's decision.
- **The page.**
  - `apps.ts`: the two sweeps narrowed to `rendersInBrowser`; the preview delete's release loop gone (it waits
    for dev-api's release); `RENDERED_FROM` and `DEFINITION_STAMP` from render-core.
  - `models/appsplus.io.app.js`: `redeployInstances` narrowed.
  - `list/appsplus.io.app.vue`: its release narrowed.
  - `workspace-service.ts`: the claim, and `sayShowing`.
  - `workspace-status.ts`: `autoStopIdle`, `setViewing`, the idle clocks, their sessionStorage and
    `agentsCurrent` deleted.
  - `components/DevSidebar.vue`: no idle stop.
  - `pages/WorkspaceDetail.vue`: presence in place of `setViewing`.
  - `render.ts`: the shared missing-values rule.
  - Outside tests and generated files, the page lost 227 lines and gained 160, most of them comments saying who
    renders. In code lines (no comments or blanks): 89 out, 55 in. The plan's "about 170" assumed the sweeps
    would go entirely; they stay for the Ranchers.
- **The aggregator.** One allowlist entry grows two alternatives:
  `POST /workspaces/:w/(setup/retry|prepare|running|rancher-token(/claim)?|presence|status/refresh)`.
  - **Size:** 18 bytes of source, 88,478 bytes in all, **91,358 as the PUT carries it** (step 10: 91,340). The
    budget of 92,000 is unchanged; 642 bytes are left.
- **RBAC** (api.ts, dev-api's ClusterRole): `watch` on `appsplus.io` `apps`, and a new rule `get` and `list`
  on `fleet.cattle.io` `clusters`. Live today the role has neither, and `edit`, `view` and `admin` grant no
  Fleet clusters.
- **dev-api sizes.**
  - **Shipped:** 821,071 (step 10: 805,710). Step 11's whole pieces are 16,191 (`tests/step11-share.mjs`:
    render-core's rule, render-bundles.mjs, idle-stop.mjs, the claim, the renderer and its check, the idle clock,
    the two routes and their specs). Inside code that was there it is -830: the old `wsRenderBundle` out (about
    1,550), and the wiring, the claim's let-gos and the spec words in.
  - **As the PUT carries it: 289,921** (step 10: 284,241; budget 900,000).
  - **external-services-api is unchanged.** `seed/agent/boot.sh`, `seed/terminal-tools.sh` and
    `seed/tmux.conf` are unchanged. No `containerPort`, and no API version changed.
- **Rollout** (the first page load of step 11's release, as admin). The page writes dev-api and rolls it, then
  the aggregator, then the ClusterRole. Each window falls back to what was there before:
  1. **A new dev-api before its role has landed** (seconds):
     - the App watch is refused and backs off, and the check LISTs the Apps instead;
     - Fleet's clusters cannot be read, so the seven Installations on `otter` are noted `failed` and tried again
       a minute later, with nothing written;
     - every local one renders.
  2. **The first check after the lease is taken: the migration.** Every one of the 41 Installations lacks
    `rendered-inputs`, so each gets one pass. Each is expected to be `stamped` (by the comparison above): 41
    annotation patches, no Bundle written, no pod restarted.
  3. **A tab still on 0.3.794:**
     - its sweep compares `rendered-from` with the App's stamp, which dev-api writes exactly, so it renders
       nothing;
     - its own Apps Plus saves render as before, and dev-api then stamps;
     - it still releases terminating Installations beside dev-api, as before;
     - it mints without a claim, so a wait during the roll can still cost one token per old tab;
     - it still stops idle legacy workspaces itself, which is idempotent with dev-api's stop. It sends no
       presence, so dev-api may stop the legacy workspace it shows, as another tab could before.
  4. **A new page against the old dev-api** (the seconds of the roll):
     - the claim's 404 makes the tab mint as before;
     - the presence's failure is ignored;
     - the page re-renders no workspace, and the new dev-api renders whatever moved once it is up.
  5. **An old aggregator pod:** the two new routes are not on its allowlist, so its unmarked 404 sends them by
     dev-api's service proxy.
- **Rolling back** to step 10: check out `cc4cb82f` (0.3.794's code and the plan), set the next unused
  version, build, publish, install.
  - **Rendering and releasing:** that dev-api renders only at setup, and that page renders and releases in every
    tab again. `rendered-from` equals the App's stamp everywhere, so nothing is re-rendered for it.
  - **Leftovers, all harmless:** `rendered-inputs` stays on the Installations, unread; setup records may keep
    `claimedBy` and `claimedAt`, unread; the ClusterRole is written back without the two rules by that page's
    `ensureRules`.
  - **Idle stop** returns to the tabs.
- **Not covered.**
  - **A workspace's Rancher token is not revoked when the workspace is deleted.** Nothing in dev-api or the page
    does it, before or after this step, and the token lives on with `ttl: 0`. The live check deletes the one it
    makes.
  - **Two dev-api processes in a roll can each hand out a claim,** since the claim is checked in one process and
    only read back from the shared disk by the other. Step 12's forwarding closes that.
  - **A cluster moving between Fleet workspaces** is not a render input (it is not in the fingerprint), so it is
    rendered again only with the next change.
- **Tests** (`tests/refactor-step11.test.mjs`, 22).
  - **The fingerprint:** what moves it (each App and Installation input, a value no template uses) and what does
    not (stamps, labels, status, versions, key order); who renders.
  - **The Bundles wanted:** by workspace, the model's fallback, an unreadable Fleet as a refusal, the
    candidates, the comparison ignoring Fleet's defaults, ownership, the body, the settle, the missing-values
    rule.
  - **server.mjs's own renderer and check, run for real** over an in-memory cluster with the informer's events:
    - a setup renders and stamps, and the check after it finds nothing;
    - a change to one Installation's input is rendered exactly once after it settles, a burst of events is one
      render, the other workspace is not even read, and labels or annotations render nothing;
    - an unreferenced value is a stamp and no Bundle write;
    - an App change renders each of its Installations once, and no other App's or Rancher's;
    - a Bundle another writer already wrote is a stamp, and a create's 409 is compared, not overwritten;
    - the setup and the check racing write one Bundle once;
    - a retarget creates the new Bundle and prunes the old; an unreadable Fleet writes nothing and retries;
    - a missing value is held until it changes;
    - only the lease holder renders.
  - **The wiring and the RBAC.**
  - **The claim:**
    - of three claimants exactly one wins; the winner's repeat changes nothing; a lapse after 60 s hands the
      claim to the next claimant;
    - the claim belongs to the wait;
    - the route, run for real: of five concurrent tabs one is told to mint, the claim is saved once, and a
      claim from inside a workspace or without a name is refused;
    - three tabs, each its own module of the real `handRancherToken`, against one dev-api: exactly one
      `/v3/tokens` and one hand-over, and nothing more on later pushes;
    - a winner that hangs mid-mint holds the wait for a minute, then another tab mints;
    - an older dev-api leaves each tab minting.
  - **The page's two sweeps, run for real:** only the Ranchers rendered and released, and with no Rancher only
    the Installations read. A static scan finds every `.reconcile()` and `.releaseWhenEmpty()` in the page
    either narrowed or a person's own save; the preview delete has no release.
  - **The idle stop:** the rules; dev-api's clock run for real (holder only, blind is not idle, nothing read
    with only leased workspaces, a presence holds); the presence route; the page's wiring.
  - **The allowlist, and the sizes.**
  - **Changed where step 11 legitimately changed them:**
    - step 4's (auto-stop and the review `/claim` checks);
    - A3's (`agentsCurrent` went with auto-stop; the blind-is-not-idle check is now dev-api's);
    - C2's (the idle stop is no longer a page stop);
    - C3's (`/system/calls` has `renders`);
    - C4a's (two page writes, `sayShowing`'s site, the `reconciler` and `apps-plus` reasons);
    - step 10's (the Apps kind in the rig, the watched list, the RBAC, nine `kube.add`, the aggregator pin);
    - the B1, B2, B4b, B4c, C1, C2, C3, C4a, C4b, C5, step 9 and step 10 dev-api pins, which now measure step 11's
      share out (`tests/step11-share.mjs`).
  - **1564 tests** (step 10 left 1542).
- **To verify,** after a page on step 11's release has loaded and the dev-system pods have settled:
  `scratchpad/mob/step11.mjs`, run as `docker run --rm --network host -v <mob>:/m -v
  /tmp/claude-1000/rtok:/rtok:ro node:24 node /m/step11.mjs [--keep]`.
  1. **Read-only:**
     - the version labels;
     - `renders` on `/system/calls` (the migration expected all `stamped`) and the informer's `apps`;
     - the two routes in `/openapi.json`;
     - the ClusterRole's two rules;
     - which Installations carry `rendered-inputs`, with no Rancher among them.
  2. **Three headless tabs on My Work,** the drawer shut. Each counts, from before the page loads, the tokens
     it mints (names only), its claims' answers, its hand-overs and any write it makes to a Bundle or an
     AppInstance.
  3. **The throwaway `lte-step11-check`,** made with no message and with `rancherUrl`
     `https://step11-no-rancher.invalid`, so that no existing token answers and its setup waits. The script
     stops before any write if the name has a setup record or an Installation. It shows:
     - exactly one tab winning the claim;
     - exactly one `/v3/tokens`, against Rancher's token list read before and after (names and owners only);
     - one hand-over, and the setup done.
  4. **Its own render input changed:** its `rancherUrl` put back to the newest workspace's. It shows:
     - one `changed wrote` in `renders` for it, and its Bundle's generation one higher;
     - no write to a Bundle or an AppInstance from any tab;
     - nothing more over 90 s.
     It never changes an App.
  5. **Its delete.** Then the one token it can prove the throwaway minted (named by the winning tab, described
     `dev workspace lte-step11-check`, this user's, made after the script started, not in the earlier list) is
     deleted. Nothing else is.
  - **The window:** until step 4, a workspace made without a Rancher URL of its own would take the
    throwaway's, since a new workspace copies the newest one's. The script watches the Installations through
    the window and names any made in it.

## Step 12: a real Lease; writes made where it is

### 12, verified (0.3.796)

- The upgrade from 0.3.795: the new pod created Lease `dev-system/dev-api-holder` (`<pod>@<IP>`, 45 s) and
  renews it every 15 s (about 4 `k8s:update leases` a minute and no other lease call). Role and RoleBinding
  `dev-system/dev-api` as designed; the ClusterRole names no lease.
- The hand-over, on throwaway `lte-pr-19185`: its stage written once a second through the aggregator for
  4 minutes, dev-api rolled (a rollout restart) 30 s in. 240 writes, 240 written, none refused or lost:
  33 by the old pod, 207 by the new; the Lease changed holder once (`leaseTransitions` 0 -> 1), the old
  pod releasing on SIGTERM and the new one taking it for the next write.
- 241 `stage.changed` events: one per write plus the hold's first move and the let-go; no id twice; one
  chain, each `from` the previous `to`.
- Not exercised live: no write landed on a non-holder during the overlap, so forwarding (and its 503) did
  not run; the two-process tests cover it.

### 12, as built

- **What was there (mapped on 0.3.795).**
  - **The lease** was `lease.json` on the workspaces disk (`/dev-workspaces/.automations/lease.json`,
    `{ holder: <pod name>, at }`). `autoLease`, called at the start of every `automationTick` (every 5 s), read it,
    wrote this process's name when it was absent, its own or older than 45 s by its `at`, and read it back: the
    name in the file held it. On SIGTERM `releaseAutoLease` removed it when it was this process's, and the
    process exited at once. It carried no address. Two processes writing in the same tick could each read their
    own name back (CO-13), and a tick held up by a slow GitHub poll held the renewal up with it.
  - **Holder-only work** (each reads `auto.holder` first): the automations' recording and runs
    (`automationTick`: the GitHub poll, schedules, resource watches, settling runs), the status tick
    (`workspaceStatusTick`, `statusTickNow`, `storedStagesDoc`), stage events (`stageWritten`), who-wants-what to
    the GitHub store (`githubWanted`), the conversation listing (`listingWork`, its held document) and agents-api's
    supervision, the events shadow, setups (`wsSetupTick`, `wsSetupKick`), removals (`wsDeleteTick`), renders
    (`renderCheck`), idle stops (`idleStopTick`), the seed rollout (`kickSeedRollout`), Strata's backup, and the
    holder's half of `POST /automations/events/poll` and `POST /my-work/queue/refresh`.
  - **Writes whose state was one process's** (served wherever they landed): `/github/write` (`myWorkWritten` puts
    the change in that process's memory and pushes it from there), `POST /workspaces` and `DELETE /workspaces/<n>`
    (`wsLocked`, `wsTeardowns`: per-process locks over setup and removal records), the stage route (a non-holder
    wrote the store and recorded no event; the holder heard of it from its minute read), prefs (read-merge-write),
    review comments and drafts (files read, merged, written), conversations (the listing a write rings is the
    holder's; on another process the ring did nothing), the token claim (checked in memory, then saved),
    presence (`wsIdle`, the holder's memory), `/vpn/*` (`vpnDocHeld`), `/automations/mutes|team` (`auto.state`,
    which the holder writes from memory), runs and the poll, setups' retries and hand-overs, prepares (`wsLocked`),
    Strata's SQLite file (one writer avoids SQLITE_BUSY between two processes).
  - **The Deployment** (live, 2026-11-15): one replica, `RollingUpdate` with `maxSurge 1`, `maxUnavailable 0`;
    readiness `GET /` every 10 s (timeout 1 s, 3 failures); no liveness, no preStop; grace 30 s; progress deadline
    600 s; one node (`local-node`). A roll starts the new pod, routes to it once its first probe passes, then
    SIGTERMs the old one. So the two serve together for a second or so, plus the moment the old pod's endpoint takes
    to leave the Service, and the new process runs for seconds before that without the lease. Nothing in the
    strategy can remove the overlap without a gap: readiness gated on holding the lease would deadlock the roll
    (the old pod lets go only when it is stopped, which waits for the new one to be Ready), and `Recreate` is the
    20 s of 503s `rollWorkspaceApi` exists to avoid. So the overlap is made safe instead, and the Deployment is
    unchanged.
- **The Lease** (`dev-api/holder-lease.mjs`, inlined; every name `holderLease*`/`HOLDER_LEASE_*`).
  - `coordination.k8s.io/v1` Lease `dev-system/dev-api-holder`. `holderIdentity` is `<pod>@<pod IP>` (the IP from
    `os.networkInterfaces()`, eth0 first, since the Deployment has no downward-API env and `ensure` never updates
    it). `leaseDurationSeconds` 45, renewed every 15 s; a process without it looks every 5 s.
  - **Acquire and renew by `resourceVersion`.** A missing Lease is POSTed (a second POST is a 409); a free or
    expired one is PUT over the version read; the holder renews by PUT over the object it last wrote (one call, a
    409 if anyone wrote since). Of two processes acting on one read, exactly one write lands. A take of another's
    Lease raises `leaseTransitions` and sets `acquireTime`; a renewal moves `renewTime` alone.
  - **Expiry by the reader's own clock** (client-go's rule): a Lease is live while its `resourceVersion` changed
    less than 45 s ago as this process saw it. The holder's `renewTime` is never compared with another clock. A
    process that starts and finds a dead holder waits 45 s from its own first look.
  - **Losing it stops the holder's work at once.** A 409 on the renewal, another live name in it, a renewal or read
    that fails (each call bounded at 5 s), or `lease.json` naming a fresh older process: the keeper calls `onLose`
    before the look returns. `holderLost` sets `auto.holder` false, forgets the held conversation document and ends
    the resource watches; every holder-only loop reads `auto.holder` first. So a holder that cannot renew stops at
    most about 25 s after its last renewal, well inside the 45 s anyone else waits. A renewal that fails and the
    next look that finds its own name still there takes it again (`took`, `lost` and `took` on the counters).
  - **Taking it** (`holderTook`): the disk is read (`autoLoad`, `loadWorkspaceStatuses`), then `auto.holder`, a
    listing and a render check as before, and now a read of the stage store (`auto.stagesCaught`, `takeStages`)
    that this process's first stage write waits for (`writeDerivedStages`). A stage the last holder wrote in the
    instant it lost the lease and did not record is recorded then, so `stage.changed` stays one chain across the
    hand-over; the ids are the store's, so one already recorded is not again. The pinned `automationTick` would
    have read the store within 5 s anyway, but after the new holder's own first write, which diffs from the old
    baseline and loses both moves (the test shows it).
  - **A stop lets go.** SIGTERM: `holderLease.release()` stops the holder's work, takes `lease.json` back if it is
    this process's, waits out a look in flight, and PUTs the Lease with an empty holder (`leaseDurationSeconds` 1).
    The new pod takes it at its next look (5 s) or at once when a write needs it. The process then keeps answering
    for `WRITE_FORWARD_DRAIN_MS` (5 s), as ui-aggregator-api does, while its endpoint leaves the Service, and exits.
    It never takes the lease again while stopping.
  - **The clock** (`holderLeaseClock`) starts 2 s after listen and runs on its own `setTimeout`, so a slow GitHub
    poll in `automationTick` can no longer delay a renewal. `autoLease()` is now `return auto.holder` (the tick B4c
    pins asks it, unchanged).
  - **0.3.795 beside it (TRANSITIONAL, this release only).** While `lease.json` names another process and is
    younger than 45 s (0.3.795's own rule), a process here takes nothing and names that process as the holder; it
    finds its address by a GET of its pod. A process here that holds the Lease writes `lease.json` with its own name
    (and address) at every renewal and removes it on a stop, so a 0.3.795 process started beside it (a rollback)
    takes nothing either. One that holds the Lease and finds a fresh `lease.json` of another's steps back and lets
    the Lease go. The shadow's `recorder` (B4c pins `shadowAnswer`) keeps reading the file, which the mirror keeps
    right for this release.
- **Writes made where the lease is** (`dev-api/write-forward.mjs`, inlined; `writeForward*`/`WRITE_FORWARD_*`;
  `holderWrite` in server.mjs).
  - **Where:** in the handler, after the caller gate (a refused caller is never passed on) and before every route,
    the imperative ones too. Reads (GET, HEAD, OPTIONS) and upgrades never reach it.
  - **What is passed on:** every write but `WRITE_FORWARD_LOCAL`, so a new write route is the holder's unless it
    is named there. The test's static list holds all 88 write routes of the table, each decided (85 passed on,
    3 local), and the two served before it (a pane's image and `/jira/`, both local); it fails on a route added
    without a line.
  - **Left where they land, and why:** `POST /conversations/<id>/(type|keys|thinking|image)` (agents-api is their
    one writer and takes them one at a time per conversation; dev-api holds nothing of them, and a keystroke
    refused for a roll would be a keystroke lost), and any write under `/jira/` (external-services-api's
    pass-through of Jira's own API; nothing of it is kept here).
  - **Passed on:** everything else, among them `/github/write` and `/github/refresh`, `POST /workspaces` and its
    delete, prepare, running, role, setup retry, the token hand-over and its claim, presence, status refresh,
    address-feedback, the stage route, `PUT /prefs/<owner>`, review comments and reply drafts, review runs,
    `/my-work/queue/refresh`, Jira triage, dependabot reviews, every conversation write but the four above (create,
    rename, end, queue, unqueue, context, start, fork, refresh, ring), prompts, focus and its cards, skills,
    `/automations/*` (mutes, team, poll, runs, definitions), `/agents/<n>/trigger`, `/vpn/*`, tools, rancher-master,
    Strata.
  - **How:** over the pod network to the Lease's address on 8080 (`agent: false`, connect within 3 s, an answer
    within 11 minutes, the aggregator's own bound). The body is read first (up to 16 MiB, the aggregator's limit) so
    the write can go elsewhere if it was never sent. The caller's headers go as they came (the aggregator's
    `authorization` and `x-dev-caller`, which the holder's gate checks again, content type, range), less the
    connection's; the method, path and query as they came. The holder's answer comes back as it is, its status and
    headers, with `x-dev-api-via` naming the process that passed it on.
  - **The hop marker** `x-dev-api-hop` names the passing process. A process without the lease that is handed a
    write carrying it answers 503 (`x-dev-api-busy: not-holder`) and never passes it on again. The holder serves it.
  - **`x-dev-api-from`** carries the address the write first came from, because the holder tells an agent's
    workspace by its pod's address (`callerOf`). The holder believes it only when the connection is a dev-api
    pod's own (`holderPeerAt`: a pod LIST in dev-system with `app=dev-api` and that IP, held 10 s).
  - **Nobody to send it to:** the process looks at the Lease once more first. It may take the lease itself (the old
    holder let go for a stop) and then makes the write here, with the body it read (`req.devBody`, which `readBody`
    serves). Otherwise 503 with `Retry-After: 2`, `x-dev-api-busy: unreachable`, and `{ error, retryInMs: 2000,
    holder, notWritten: true }`. Nothing is written locally. A holder reached that broke off is a 502 that says the
    change may or may not have been made, and is not sent elsewhere.
  - **The hand-over in a roll,** as the tests run it: the new process B passes writes to A; A is stopped and lets go;
    a write B passes on comes back `not-holder`, B looks, takes the free Lease and makes it; a write still landing on
    A while it drains goes to B.
  - **Toward a 0.3.795 holder** (the upgrade's roll only): a page's write (the gate believed its caller) is passed
    on; one known only by its address (an agent's, or the page's service-proxy fallback) is a 503
    `older-holder`, since 0.3.795 cannot read `x-dev-api-from` and would read the passing pod as a workspace
    "system".
  - **Which process made a write:** every answer carries `x-dev-api-pod`; a write the holder makes answers with
    `servedBy: { pod, holder, forwardedBy }` in its JSON (the aggregator passes bodies, not headers). The spec's
    description says a write may be a 503 with `Retry-After` while the lease changes hands.
- **RBAC** (api.ts, `ensureWorkspaceApi`): a Role `dev-system/dev-api` with `get` and `update` on
  `coordination.k8s.io` `leases` named `dev-api-holder`, and `create` on `leases` (a create cannot be narrowed by
  name: the apiserver authorizes it before the object has one), and a RoleBinding `dev-system/dev-api` to the
  `dev-api` ServiceAccount. Written before the source ConfigMap and its roll, so the new pod finds them at its first
  look. The ClusterRole is unchanged. Live, `edit` (bound to dev-api by `dev-api-edit`, so it can grant `edit` to a
  workspace) already includes every verb on leases; the Role says what dev-api does, as step 10's watch rules do.
  No Role named `dev-api` existed in dev-system (there are `claude-credentials`, `external-services-api`,
  `ui-aggregator-api`).
- **Counters** on `GET /system/calls`:
  - `lease`: `holds`, `holder` (`pod`, `ip`, `legacy`), the Lease `object` (holderIdentity, renewTime,
    leaseTransitions, resourceVersion), `observedAt`, `readAt`, and since the start `took`, `lost`, `transitions`
    (both), `acquired`, `renewed`, `takeovers`, `renewFailures`, `conflicts`, `released`, `errors`, `olderHolder`,
    `lastError`, `lastLoss`;
  - `forwarded`: `forwarded` by route and the holder's status, `unreachable` (the 503s) by route, `refused` by route
    and why (`hop`, `older-holder`), `totals`, `last`;
  - the Lease calls themselves as `k8s:update leases` (about 4 a minute on the holder), `k8s:get leases` (a
    non-holder's looks, about 12 a minute, only during a roll) and `k8s:create leases` (once ever).
  - `/automations/events`' `recorder` is the keeper's holder.
- **Sizes.** dev-api 842,305 bytes shipped (step 11: 821,071): step 12's whole pieces 20,493
  (`tests/step12-share.mjs`: the keeper 9,302, the forwarding 5,922, server.mjs's instance, take, loss, clock, peer
  check and `holderWrite` 5,269), +741 inside code that was there (the file lease's two functions out; the hook,
  the stamp, the held body, the take's stage read, the counters and the spec words in). **298,205 as the PUT
  carries it** (step 11: 289,921; budget 900,000). ui-aggregator-api unchanged (**91,358 as sent**, 642 left);
  external-services-api unchanged. seed/agent/boot.sh, seed/terminal-tools.sh and seed/tmux.conf unchanged; no
  `containerPort`; no API version changed.
- **Rollout** (the first page load of step 12's release, as admin). The page writes the Role and RoleBinding, then
  dev-api's source, rolls it, and the rest as before.
  1. **The new pod beside 0.3.795.** It takes nothing while the old process renews `lease.json`. A page's write that
     lands on it is passed to the old pod (found by its pod name); an agent's is a 503 `older-holder` for those
     seconds. The old pod, stopped, removes the file and exits at once (its own code); the new one takes the Lease at
     its next look (at most 5 s) or at the next write, and a write sent to the gone pod in between is refused 503 and
     not made. It then reads the disk, the stage store and the listing as a new holder always did.
  2. **The Lease is created** by that first take (no Lease exists in dev-system today), named `dev-api-holder`.
  3. **A tab on 0.3.795** keeps writing through the aggregator as before; its writes are the holder's like any other.
  4. **Every later roll** (step 12 to 12+): the new pod passes writes to the holder; the holder lets go on SIGTERM and
     drains 5 s; the hand-over is a second or two, with at most a few 503s carrying `Retry-After`.
- **Rolling back** to step 11: check out `ed177f66` (0.3.795's code and the plan), set the next unused version,
  build, publish, install. The step 12 pod lets go of the Lease and removes `lease.json` on its stop; the 0.3.795 pod
  takes the file at its next tick. While both run, the old pod reads the step 12 holder's mirrored `lease.json` and
  takes nothing, and makes the writes that land on it locally, as before step 12. Leftovers, harmless: the Lease
  (free, unread), the Role and RoleBinding (that page does not remove them), and no data changed shape.
- **Left for the release after:** stop reading and writing `lease.json` (holder-lease.mjs's `legacy`, server.mjs's
  three `autoPath('lease.json')` in the keeper's wiring), and the shadow's `recorder` to the keeper once B4c's pin
  lifts (about 2026-11-22). `auto.stageFeed`'s minute read stays a backstop until B4c's switch frees
  `automationTick`.
- **Not covered.**
  - A setup or removal already running on a process when it loses the lease runs to its end there (as before); the
    new holder's tick skips a name only when it is running in that same process.
  - A process blocked for 45 s (the event loop, not the network) could resume holder work it had started before the
    new holder takes over; Leases have no fencing token to stop that, here or in client-go.
- **Tests** (`tests/refactor-step12.test.mjs`, 23).
  - **The keeper against a fake apiserver** (Leases with resourceVersions, a 409 for a stale PUT or a second POST,
    404s, an injected clock): the identity, the pod's address, MicroTime; acquire (GET 404, POST), renew (one PUT),
    loss on a conflict and the next look naming the new holder; two processes on one read, for a create and a take,
    one landing; expiry 45 s after the taker last saw the Lease move, not 44, and a dead holder found at start waited
    out from the first look whatever its renewTime; a stop letting go and the next process taking it a second
    later, the stopping one reading only, a stop during a renewal in flight; a failed renewal stopping the holder and
    the next look taking its own Lease back; 0.3.795's `lease.json` held, aged out or removed, the mirror, a rollback
    stepping this process back.
  - **server.mjs's own pieces, run for real:** `holderTook`, `holderLost`, `autoLease` and `idleStopTick` on a real
    keeper (the disk before the work; loss stopping the loop and forgetting the document at once); the stage chain
    across a hand-over (`holderTook`, `takeStages`, `writeDerivedStages`, `stageWritten`, `readStagesMap` over the
    real stage writer: the missed write recorded first, and both moves lost without the take's read); `callerOf`
    and `holderPeerAt` (the first address believed from a dev-api pod only).
  - **Two in-process dev-api-like servers** on 127.0.0.1 and 127.0.0.2, each with its own keeper, the real caller gate
    and server.mjs's `holderWrite`, `readBody`, `send` and claim route over one shared disk: a write through the
    non-holder made by the holder with the method, path, query, body, headers and caller as sent (and `servedBy`,
    `x-dev-api-pod`, `x-dev-api-via`); reads and pane writes local; a refused caller never passed on; the hop marker
    (503, never passed on twice; the holder serves one passed once); an unreachable holder (503 with `Retry-After`,
    `retryInMs`, nothing written, counted); a 0.3.795 holder (a page's write passed on, an agent's refused); the
    hand-over in a roll; the token claim granted exactly once of eight tabs over both processes, the non-holder
    reading no setup, and still the winner's after the hand-over.
  - **Static:** the list of all 88 write routes of the table and which are passed on; the handler's order (the pod
    header, the gate, the hook before every route), the stamp, the held body; every holder-only loop asking first;
    the keeper's wiring, its clock and the SIGTERM; the RBAC; the sizes.
  - **Changed where step 12 legitimately changed them:** step 10's (`holderLost` forgets the document, `holderTook`
    lists), step 11's (`holderTook` renders; `/system/calls`' line), C3's (`/system/calls`' line), and the B1, B2,
    B4b, B4c, C1, C2, C3, C4a, C4b, C5, step 9, step 10 and step 11 dev-api pins, which now measure step 12's share
    out. **1587 tests** (step 11 left 1564).
- **To verify,** after a page on step 12's release has loaded and the dev-system pods have settled:
  `scratchpad/mob/step12.mjs`, run as `docker run --rm --network host -v <mob>:/m -v /tmp/claude-1000/rtok:/rtok:ro
  node:24 node /m/step12.mjs [--read-only] [--minutes 4] [--pr 19185] [--keep]`.
  1. **Read-only** (`--read-only` stops here): the version labels; the dev-api pods; the Lease (holder, renewTime
     moving within 16 s, transitions); the Role, the RoleBinding, and no lease rule on the ClusterRole; `lease` and
     `forwarded` on `/system/calls` and the lease calls a minute; the spec's 503 note.
  2. **Before any write:** stops if an automation listens to `stage.changed`, if the throwaway's events would push the
     owner's out of the automations log (about 60 a minute; 654 of 2000 kept today), or if `lte-pr-<n>` has a setup
     record or an Installation.
  3. **The throwaway** `lte-pr-19185` (a review of a pull request merged long ago), made with no message; its stage held
     once a second, alternating `findings` and `submitted`, through the aggregator, for the minutes asked. **The owner
     rolls dev-api once inside that window** (`rollout restart` or the next release). Per write: the status, the pod
     that made it and whether it held the lease, whether it came passed on, a refusal's retry hint. The Lease is read
     every 2 s.
  4. **Then:** every write made by the holder or refused 503 with nothing written (none by a process without the
     lease, no other status); the throwaway's `stage.changed` events one per write, one chain, no id twice; the Lease's
     holder changed once (two holders in order, `leaseTransitions` one higher); the new pod's counters. Let go, deleted,
     its namespace gone.

## Step 13: preferences written by key (owner on writes skipped)

### 13, verified (0.3.797)

- On a probe document (`dev-prefs-local---user-step13-probe`, a name no principal maps to; deleted after):
  two PATCHes on different keys at once both stored; two pins added at once both kept; ten at once all
  stored, each in one try; a delete moved only its key; the answer equalled the stored document; a write
  from outside landing between dev-api's read and write made the PATCH retry (tries 2) and both changes
  stood; a bad op answered 400. C4a's PUT through the aggregator now answers 404 and is not forwarded.
- Two headless tabs on 0.3.797, hub on the aggregator: tab A's rail marked a throwaway seen with exactly one
  `PATCH /prefs/<owner>` (calls per save 1.00, no ConfigMap PUT or POST); tab B had the key 0.1 s later,
  from the push, without a reload; after the key's delete (one op) tab B lost it, again without a reload.
- The owner's document: 81 keys before and after, no value changed; the only key that moved during the
  check was the throwaway's `seen.lte-step13-check`, written by tab A and deleted by the check.

### 13, as built

- **What was there (mapped on 0.3.796).**
  - **The store:** one ConfigMap per person, `dev-system/dev-prefs-<owner>` (`<owner>` is the Rancher principal through
    `uiAggOwnerName`, `local---user-r4mdd` here), one key `prefs.json`, labelled `dev.rancher.io/kind=prefs` and
    `/owner`, annotated `dev.rancher.io/written-by` since C4a. Live (2026-11-15): one document, six fields
    (`defaultRancher`, `trackedIssues`, `cli`, `focus` with `pinned`, `snoozed`, `done` and `awaiting`, `seen` with 68
    workspaces, `seenSince`), 2.5 KB.
  - **dev-api:** C4a's `PUT /prefs/<owner>` (`caller-writes.mjs`): the fields sent laid over what is stored
    (`{ ...stored, ...changes }`), three tries on a 409, the writer annotated; passed to the holder since step 12.
    No GET route and no hub topic.
  - **The page** (`prefs.ts`): `readPrefs` read the ConfigMap through Steve and kept it five minutes per tab;
    `savePrefs(changes)` was one `PUT /prefs/<owner>` through devFetch (so the aggregator), and on dev-api's 404 or
    503 a GET and a PUT (or POST) of the ConfigMap through Steve: three calls.
  - **A second tab** learned of a change only when its five-minute copy had expired and something read the
    preferences again. `seen` was read once per page (`loadSeen`) and never again, so an unread dot cleared in one
    tab stayed in the others until a reload (CO-8).
- **The page's sites, and what one save sent** (C4a had already made every save one call; what step 13 changes is what
  the call carries, and so what two tabs can undo):

| Site | Before (0.3.796) | After |
|---|---|---|
| workspace-status.ts `markSeen` (WorkspaceRail's `refreshEvidence`, while the workspace is shown; batched 5 s) | 1 call: `PUT /prefs/<owner>` `{ seen: <the whole map, from this tab's copy read at load> }` | 1 call: `PATCH` with `set seen.<ws>` for each workspace marked in the batch; a batch that fails is kept for the next |
| workspace-status.ts `loadSeen` (once, while `seenSince` is not kept) | 1: `PUT { seenSince }` | 1: `PATCH set seenSince` |
| Focus.vue `remember`, through focus.ts (pin, put back, snooze, done, hand to an agent, "Bring it back") | 1: `PUT { focus: <this tab's whole Focus state, swept> }` | 1: `PATCH` with the action's own operation (`add`/`remove focus.pinned`, `set focus.snoozed.<key>`, `set focus.done.<key>`, `set focus.awaiting.<key>`, `delete focus.snoozed.<key>`) and the sweep's deletes of expired keys |
| Settings.vue `setCli` | 1: `PUT { cli }` | 1: `PATCH set cli` |
| MyWork.vue follow, unfollow | 1: `PUT { trackedIssues: <this page's whole list> }` | 1: `PATCH add` / `remove trackedIssues` |
| ranchers.ts `setDefaultRancher` | 1: `PUT { defaultRancher }` | 1: `PATCH set defaultRancher` |
| any of them on dev-api's 404 or 503 | 3: the PUT, then a GET and a PUT or POST of the ConfigMap through Steve | 1 (2 when devFetch takes the service proxy for an absent aggregator): no road through Steve; a 404 from a dev-api before step 13 is shown and the change taken back |

  The readers (`readPrefs`: AgentPanel, GlobalConversations, DevSidebar, PodTerminal, WorkspaceRail, Settings, MyWork,
  ranchers.ts, focus.ts, workspace-status.ts) keep their API.
- **The operations** (`prefs-patch.mjs`, one module for dev-api and the page; `prefsPatch*`/`PREFS_PATCH_*`):
  `PATCH /prefs/<owner>` with `{ ops: [{ op, path, value? }] }`, `op` one of `set`, `delete`, `add`, `remove`.
  - A path is a field from a fixed table (`defaultRancher`, `cli`, `seenSince`, `trackedIssues`, `focus.pinned`) or a
    map's `<field>.<key>` (`seen`, `focus.snoozed`, `focus.done`, `focus.awaiting`). The key is whatever follows the
    map's name, because Focus's keys hold colons, slashes and dots (`ws:lte-x`, `github:owner/repo.js#12`); a path
    not in the table is a 400, so a typo cannot grow a field nobody reads. `add` and `remove` are a list's (a set of
    strings: an add of a member keeps it where it is, so the rail's order of pins does not shuffle).
  - Why this and not JSON Patch: the same idea with less. JSON Patch addresses list members by index, which is the
    per-tab snapshot that loses updates; here every operation is idempotent (applied twice, or a tab's pending one
    applied over an answer that already has it, it changes nothing), and two on different keys commute.
- **dev-api** (`dev-api/prefs-writes.mjs`, `prefsWrite*`/`PREFS_WRITE_*`; the routes in server.mjs):
  - `PATCH /prefs/<owner>`: the operations checked before anything is read (400); then the ConfigMap read, the
    operations applied to what it holds, and the whole document written with the `resourceVersion` it was read at,
    in C4a's ConfigMap body (`callerWritePrefs`: labels on a create, the writer annotated or the annotation removed).
    Answers `{ prefs, tries }`: the whole merged document and how many reads it took (the step 12 stamp adds
    `servedBy`). An operation set that moves nothing is neither written nor published.
  - **409s.** In one process the writes to a document take turns (a promise chain per name), so the holder, which
    makes every write since step 12, never races itself. Against a writer elsewhere (a tab on 0.3.796 putting a
    whole field through C4a's PUT, the other pod in a roll, a hand edit) a 409 means somebody wrote since the read:
    the read, the merge and the write are made again over theirs, three times in all (`PREFS_WRITE_TRIES`), then a
    409 that says so.
  - **The push.** After a write, `hubPublish` of `/prefs/<owner>`; `GET /prefs/<owner>` (`{ prefs }`, `{}` for
    none) is the watched path, with a floor of five minutes (`WATCHABLE`), only for a change that came another way
    (C4a's PUT does not publish). Watches are shared per person, so one read per publish however many tabs.
  - C4a's `PUT /prefs/<owner>` is unchanged, for one release, for tabs on 0.3.796. The spec has `patch` and `get`
    beside its `put`.
- **The page** (`prefs.ts`):
  - `patchPrefs(ops)` replaces `savePrefs`: one `PATCH` through devFetch (so the aggregator, with dev-api's service
    proxy only for an absent one). The read-merge-PUT through Steve is deleted.
  - The tab's own operations on their way are laid over its copy wherever it is read, so the deck and the sidebar
    move on the click, a push that predates the change does not take it away, and a failed write hands every
    listener the stored document back (the rejection says why).
  - `readPrefs` follows `/prefs/<owner>` on the page's socket from its first call; every frame replaces the kept
    copy and tells `onPrefs` listeners. With the socket up the copy is current and never read again; without it the
    same document is polled through Steve on the five minutes the copy was kept before.
  - `seen` in workspace-status.ts is Vue-reactive and follows the push (never earlier than this tab's own mark), so
    a workspace opened in tab A clears its NEW in tab B without a reload; Focus.vue takes the pushed Focus state when
    it differs from its own.
  - `window.__devCalls.prefs(path?)`: pushes heard, when, the tab's changes in flight, and whether its copy has
    `path`: never a value. For the live check.
- **The aggregator:** `PUT /prefs/:o` became `PATCH /prefs/:o` in `UI_AGG_DEV_API_WRITES` (as step 9 did for the stage
  store: a 0.3.796 tab's PUT is a 404 there and goes by the service proxy to C4a's route). 91,360 bytes as the PUT
  carries it (+2 of the 642 left; the budget stays 92,000).
- **Step 12:** a new write is the holder's unless named local; `PATCH /prefs/<owner>` is not, and the static list of
  every write route has its line (`['PATCH /prefs/user-1', true]`). The GET is served where it lands.
- **Owner on writes: not built** (one person per cluster). Any caller allowed `patch devapis/proxy` on `prefs` may
  write any `/prefs/<name>`, as C4a's PUT allowed; the live check's probe relies on it.
- **Sizes.** dev-api 850,495 bytes shipped (step 12: 842,305): step 13's whole pieces 8,191 (`tests/step13-share.mjs`:
  prefs-patch.mjs and prefs-writes.mjs, the instance, the two routes, the floor, the spec's `patch` and `get`, which
  includes the close of C4a's spec entry that `tests/c4-share.mjs` now stops short of), nothing scattered. **301,029
  as the PUT carries it** (budget 900,000). ui-aggregator-api 91,360 (above). external-services-api unchanged.
  seed/agent/boot.sh, seed/terminal-tools.sh and seed/tmux.conf unchanged; no `containerPort`; no API version changed.
- **Rollout** (the first page load of step 13's release, as admin: dev-api's source and its roll first, then the
  aggregator's).
  1. **A step 13 tab while the aggregator is 0.3.796's:** `PATCH /prefs` is not on its list, a 404 nobody marked, so
     devFetch sends it by dev-api's service proxy: written, without `written-by` for that write.
  2. **A step 13 tab while dev-api is 0.3.796's** (only if its roll is slower than the page's first save): dev-api's
     404, shown; the optimistic change is taken back, a seen batch kept for the next. The hub answers "not watchable"
     for `/prefs/<owner>` and the page polls the document through Steve every five minutes instead.
  3. **A tab on 0.3.796** with step 13's aggregator: its PUT is a 404 there and goes by the service proxy to C4a's
     route, written as before (whole fields, no publish, no `written-by`). Its lost updates stay until it reloads;
     step 13 tabs see its writes at the five-minute floor or in their own next answer.
  4. Nothing is migrated: the document's shape is the same.
- **Rolling back** to step 12: check out `607fe47b`, set the next unused version, build, publish, install. dev-api loses
  the PATCH and GET routes and the floor, the aggregator gets `PUT /prefs/:o` back. A step 13 tab still open: its PATCH
  is a 404 at the aggregator, then at dev-api, shown; a reload fixes it. No data changed shape.
- **Left for the release after:** C4a's `PUT /prefs/<owner>` (the route, `callerWritesFor`'s `prefs`, the spec's
  `put`) with c4-share's piece for it and its C4 tests.
- **Not covered.** A frame read just before this tab's write can land after its answer and show the older document for
  one frame (the publish for the write follows it). Focus's sweep deletes are worked out from the tab's view; a key
  another tab added that is already expired is swept with them. The hub's `/prefs/<name>` and the GET answer any name
  to anyone who may read the hub or dev-api's service proxy, as Steve's ConfigMap read did.
- **Tests** (`tests/refactor-step13.test.mjs`, 17): each operation and its idempotence; what is refused; dev-api's writer
  against an apiserver in memory with resourceVersions: the merged answer, a delete of one key leaving the rest, C4a's
  labels and annotation, no write for a no-op; two PATCHes at once on different keys from one process (turns, no
  409) and from two processes (one 409, retried, both stand); two pin adds at once from one and from two processes;
  an outside whole-field PUT between a read and a write; three conflicts a 409, other failures passed on, a bad body a
  400 before any read, none published; server.mjs's own instance, routes and floor over its hub on a fake clock with
  two tabs (one read for both, the PATCH's key pushed to both at once, nothing between but the floor, a no-op and
  another person's write telling nobody); the static wiring and spec; the allowlist and step 12's forwarding;
  prefs.ts run for real (one PATCH per save and no read, the change shown at once and taken back on a failure, a push
  moving the copy and the listeners with no read, the probe); workspace-status.ts's seen block over Vue's reactivity
  (a push clears the NEW computed, one PATCH per batch, a failed batch kept); focus.ts's operations and the sweep, and
  Focus.vue's six actions and its listener; every page site's one `patchPrefs` per save and `savePrefs` gone; the sizes.
  Changed where step 13 legitimately changed them: step 4's preferences rig (patchPrefs; its no-route case gone with
  the Steve road), C4a's (the page's route list, the allowlist's refusals, the fake dev-api's PATCH and the end to end
  through the aggregator, the wiring, the site table's `prefs.ts:patchPrefs`), step 12's (its write-route list and the
  aggregator's two bytes), c4-share.mjs's spec piece, and the B1, B2, B4b, B4c, C1, C2, C3, C4a, C4b, C5, step 9, 10,
  11 and 12 dev-api pins, which now measure step 13's share out. **1603 tests** (step 12 left 1587).
- **To verify,** after a page on step 13's release has loaded and the dev-system pods have settled:
  `scratchpad/mob/step13.mjs`, run as `docker run --rm --network host -v <mob>:/m -v /tmp/claude-1000/rtok:/rtok:ro
  node:24 node /m/step13.mjs [--read-only] [--no-tabs] [--keep]`. The checks never write the owner's preferences but
  for one throwaway key:
  1. **Read-only:** the version labels; `/openapi.json` has `patch` and `get` on `/prefs/{owner}`; the owner's
     document by key count and names only; `GET /prefs/<owner>` answers the same document (by hash); `/system/calls`'
     prefs lines.
  2. **(a) the probe** `dev-prefs-local---user-step13-probe`, proved free first (no ConfigMap, no principal naming it,
     not the owner's): made by a PATCH through the aggregator; C4a's PUT there a 404; two PATCHes at once on different
     keys, two pin adds at once, ten at once, all stored; a delete moving one key only; the answer equal to the stored
     document; a PATCH raced against a ConfigMap PUT until one reads twice, both changes standing; a bad operation a
     400 from dev-api. Deleted at the end, whatever happened.
  3. **(b) two tabs** on My Work, the drawer shut: a throwaway `lte-step13-check` made with no message; tab A opens
     it, and its own rail marks `seen.lte-step13-check` (one PATCH, `window.__devCalls.writes()` and every request
     touching the preferences counted from before the page loads: one call per save, no PUT or POST); tab B has the
     key within seconds by `window.__devCalls.prefs`, its pushes counted, `performance.timeOrigin` unchanged (no
     reload). Tab A leaves; the key is deleted (one PATCH, one delete) and tab B loses it the same way. The owner's
     key names and value hashes before and after: nothing moved but that key, gone at the end. The throwaway deleted,
     and its Rancher token if a tab minted one for its setup.

## Step 14: the review document keyed by repository, an atomic submit, composed frames

Built as one release: 14a (the keyed store, the keyed routes and the number-only aliases), 14b (the atomic
submit) and 14c (composed frames) each lean on the one before - the submit writes the keyed document, and the
pages compose the keyed topic - and none of them changes a file's format, so splitting them would only have
added a release in which pages read a topic nothing published.

### 14, found in 0.3.798's live check: no finding drawn on any page

- **What:** `pr-frames.mjs` kept its timers as `{ set: setTimeout, clear: clearTimeout }` and called them as
  methods. Chrome throws "Illegal invocation" for that (the timer's `this` must be the window); node does not. So
  on every page `hold` threw right after subscribing - both frames arrived and were held, with no listener - and
  `read` (every `prDetail`) was rejected: every review and fix workspace's rail showed no findings and "The pull
  request could not be read", the PR tab its error, Focus's cards no pull request. dev-api was right throughout.
- **Why the tests missed it:** every page test ran in node, whose timers do not check `this`; pr-frames' own
  tests passed fake timers, and the rest stubbed pr-frames out.
- **Fixed:** the timers are called as plain functions (`PR_FRAMES_TIMERS`). `tests/step14-page-rig.mjs` runs the
  page's chain for real with Chrome's kind of timers - events.ts' socket and watch, github-store.ts, pr-frames.mjs,
  reviews.ts' wiring as written, workspace-rail.ts' column - fed the hub's `{ t, r, d }` frames; the step 14 test
  runs it in a child process (it fails with "Illegal invocation" on 0.3.798's code) and holds the page's code to no
  timer kept as a value.

### 14, verified (0.3.800)

- **0.3.798 broke every pull request view on the page** (each review and fix rail, the PR tab, Focus's PR
  cards): pr-frames.mjs kept `setTimeout`/`clearTimeout` as methods of an object, which Chrome refuses
  ("Illegal invocation"), so `hold()` threw after subscribing and every `prDetail` rejected. The frames
  arrived (captured over CDP: the item with its detail, the review with its findings), nothing drew them.
  The node tests could not see it (node's timers ignore `this`; pr-frames' tests passed fake timers), and
  the first live check looked at a view that shows no findings. About 70 minutes live; 0.3.799 was
  0.3.797's code (branch `rollback-0.3.799`), checked to draw a filed finding from its push in under 10 s;
  0.3.800 is the fix plus a regression rig that runs the page's chain with Chrome-style timers.
- 0.3.800, on throwaways `lte-pr-40` (rancher/dashboard) and `lte-s14-pr-40` (harvester/harvester-ui-extension):
  each document kept only its own finding; the rail's "Your pass" count went 0 -> 1 253 ms after the
  finding was filed, its words drawn when opened, the edit drawn in 2 ms, the removal in 1 ms, no reload;
  `__devCalls.prFrames()` moved with each push. No GET of the composite or of anything under `/my-work/pr`
  after load. The number-only read resolved to rancher/dashboard's and was logged.
- The owner's documents: all 79 asked for answer 200; the number-only read finds as many findings as the
  keyed one for all 22 old default-repository documents. Nothing old was moved.
- Not exercised live: an item push (GitHub was not written to make one) and submit (never called live;
  the fake-GitHub tests cover the crash-and-retry cases).

### 14, as built

- **What was there (mapped on 0.3.797).**
  - **The document:** `.artifacts/pr-<n>/review/` on the workspaces disk, `comments.json` (findings),
    `replies.json` (drafted replies), `run.json` (the run). `reviewPaths` named it by the number alone and staged
    each file as a symlink into the first workspace tree named `(^|-)pr-<n>$` (`workspaceForPr`), whatever its
    repository. Live (2026-11-15): six Installations named for a pull request, four in rancher/dashboard, one in
    harvester/harvester-ui-extension, one in rancher/longhorn-ui-extension, so old documents of other
    repositories exist and cross-repository numbers are real.
  - **Routes** (all `/my-work/pr/{n}/...`): the composite GET, `comments` GET/POST, `comments/{id}` PUT/DELETE,
    `comments/revision` (a stat), `threads`, `reply-draft` POST, `reply-drafts` GET, `reply-drafts/{id}`
    PUT/DELETE, `file`, `commits-diff`, `review-run` GET/POST, `review` and `review-again` (start a review),
    `ci`, `ci/{id}`, `ci/{id}/log`, `upload`, and the imperative `artifact`. The GitHub ones took `?repo=` or the
    calling workspace's (`repoOf`); the document ones took nothing, so every repository's #n shared one.
  - **Topics:** `/my-work/pr/{n}` (30 s floor, no watcher, published by every item frame and every full frame),
    `/comments` and `/comments/revision` (2.5 s), `/review-run` (5 s). No route that wrote a document published.
  - **Callers by number:** the skills (codyrancher/ai-skills-priv: `/my-work/pr/$PR`, `/comments`,
    `/comments/$ID`, `/reply-draft`, `/threads`, `/ci`, `/ci/<id>`), our own prompts (review-prompt.mjs, the CI
    triage prompt, the rail's context hints), and the page.
  - **The page:** reviews.ts' `prDetail`, a 25 s `source()` cache of the composite, with `forgetPrDetail` and four
    `amend*`. The rail watched `/comments/revision` and, on a change or an item push, forgot the copy and ran
    `refreshEvidence` (the report, the branch exec, the recordings, the composite GET); WorkspacePr the same, with
    `/review-run` on its own watch; Focus's cards read `prDetail`.
  - **The submit:** the page read the comments, the files (anchors), uploaded the evidence (`/upload`), POSTed the
    review through `/github/write`, then PUT `submitted_at` on each finding, one request each. A closed tab or a
    dev-api restart in that loop left the review on GitHub and the rest unsubmitted, and Submit again posted
    those twice; each PUT moved the stat, so the rail re-read its whole column once per finding.
  - **The status tick** read `localComments(i.pr)` by number, so a fix in repo A whose pull request is #222 took
    its stage from repo B #222's findings.
- **Storage** (`dev-api/review-docs.mjs`, inlined; `reviewDoc*`/`REVIEW_DOC_*`).
  - A new document is `.artifacts/<owner>__<name>-pr-<n>/review/` (lower-cased: GitHub's names are case-blind
    and an owner never holds `_`), with `submit.json` beside the three files.
  - **The fallback:** `home(repo, n)` is the keyed directory when it exists; else the old `pr-<n>/review/` when it
    belongs to `repo`; else the keyed directory, made by the first write. Whose an old document is: its run's
    `repo` (every run written since step 14 carries it), else a claim recorded earlier, else its run's `project`
    (the workspace it ran in) when that workspace is still there - recorded then as a claim in
    `.artifacts/.review-legacy/pr-<n>.json`, beside the document and not in it, so the answer outlives the
    workspace - else the one repository of the workspaces named for the number, else rancher/dashboard (what
    every page assumed of it before). A claim is only ever written from the run's own word; the workspace guess
    is not remembered, since a workspace may be newer than the document.
  - **Nothing old is moved, renamed, copied or deleted.** There is no migration pass.
  - **Writes to an old document stay where it was found** (chosen over the new place): writing it to the keyed
    place would leave two copies of one review that diverge, the workspace's staged symlink points at the old
    file, and a rollback to 0.3.797 reads only the old place and would lose every change made since. An old
    document simply stops being used for new reviews; another repository's review of the same number gets its own
    keyed document and never sees it.
  - **Staging** goes to the workspace named for the number that works in the document's repository
    (`workspaceOf`), no longer the first one by name.
  - **Turns:** every write of a document (comments, drafts, the run, the submit) is a read, change and write
    inside `reviewDocs.turn(repo, n)`, a promise chain per document; with step 12 every write is the holder's, so
    one process's turns are every writer's but an agent editing the staged file by hand. Before, two PUTs at once
    could lose one.
- **Routes and aliases.**
  - Every route under `/my-work/pr/{n}` is also served at `/my-work/pr/{owner}/{name}/{n}` (`prKeyedUrl`, in the
    handler after step 12's forwarding hook and before every route, the imperative `artifact` too): the path is
    rewritten to the number-only route's and the repository taken from it, whatever `?repo=` said. The owner may
    not be all digits, so `/my-work/pr/5/ci/7` is never read as keyed; `.`/`..` segments are refused.
  - Two new routes: `GET .../review` (the document whole: `{ repo, number, home, comments, replyDrafts, run, submit,
    rev }`, `rev` the newest change to its files in microseconds) and `POST .../review/submit`. Their regexes take
    the keyed form directly, because the hub reads a page's topic as it was asked for.
  - **The number-only form is the alias** (`prRepoOf`, every `/my-work/pr` route; `repoOf` is left for
    address-feedback and Dependabot's two): its `?repo=`, then the calling workspace's repository (a pod in
    dev-agents is no workspace), then the only repository with a keyed document, an old document or a workspace for
    that number, then rancher/dashboard when it is one of several or there is none; several others and no default
    is a 409 naming the keyed path. Each use is counted on `GET /system/calls` (`reviewAliases`: route, rule,
    caller, count, first and last) and logged once every ten minutes per route, rule and caller.
  - **Who still calls by number:** the skills in ai-skills-priv (not changed here; resolved by their workspace,
    which is right for them), our prompts and hints (review-prompt.mjs, the CI triage prompt, workspace-rail's and
    WorkspaceRail's context clause, AgentEdit's placeholder: words an agent then uses from its workspace), and a tab
    on 0.3.797 during the roll. The page itself calls by number only for `artifact`, which resolves no repository.
    So the aliases cannot go after one release as planned unless the skills move first; the log says who is left.
- **The hub.** `/my-work/pr/{owner}/{name}/{n}/review` is watchable on a 15 s floor; every write publishes it
  (`writeReview` → `reviewPublish`, which also kicks the status tick) and so does the submit, once, whatever came of
  it; `fs.watch` on the document's directory (`reviewDocWatch`, made by the topic's read, at most 200, swept each
  minute once no page watches) publishes an agent's edit of the staged file. The number-only `/comments`,
  `/comments/revision` and `/review-run` stay watchable for one release, for tabs on 0.3.797, and are published too.
  `/my-work/pr/{n}` is no topic and nothing publishes it (`githubTopics` and the full frame).
- **The submit** (`dev-api/review-submit.mjs`, inlined; `reviewSubmit*`/`REVIEW_SUBMIT_*`).
  `POST /my-work/pr/{owner}/{name}/{n}/review/submit` `{ event, note, key? }` → `{ url, posted, moved, reviewId, key,
  already, review }`, in the document's turn:
  1. A pending submission in `submit.json` is settled first: without `postedAt` it never reached GitHub and is
     dropped; with it, the pull request's reviews are read (`GET .../reviews?per_page=100&page=`, up to 30 pages,
     through external-services-api as the caller) for one whose body carries `<!-- dev-review: <key> -->`, and if
     none does yet, again once `postedAt` + 20 s has passed (GitHub's lists trail its writes). Found: its findings
     are stamped with that review and nothing is posted (`already: true`). Not found: dropped, and the submit goes on.
  2. The unsubmitted findings, all approved (else a 409, as the page said), make the key: a sha256 of the
     repository, the number and each finding's id and filing time, so the same submission always has the same key.
  3. `submit.json` records it pending (key, ids, event) before any GitHub call; anchors are settled against the
     files (`review-anchors.mjs`, now inlined in dev-api too; a lost one is a 422 with `lostMessage`); the evidence
     is inlined (a text file's tail, 4,000 characters, folded) or uploaded (`uploadToGithub`, as the page's
     `/upload` did), and a failure there is the submit's.
  4. `postedAt` is recorded, and the review POSTed through `ghWrite` (`/github/write`), so the store puts it on the
     item at once, with the key at the end of its body (an HTML comment: GitHub keeps it and does not show it; the
     page's renderMd strips it too).
  5. Every finding sent is stamped in one write of `comments.json` (`submitted_at` GitHub's, `review_id`,
     `review_key`, `submitted_by` as C4a's PUT did) and `submit.json` records the review as `last`.
  A refusal (4xx), or anything that failed before the POST, clears the pending record; any other failure of the POST
  keeps it and answers 502 "may or may not have taken the review; submitting again looks for it first". With `key`
  naming the last submission and nothing left, the answer is that submission again (`already`). The page's
  `submitReview` is one POST, and takes the answer's document at once.
- **Composed frames** (`pr-frames.mjs`, page-only, its dependencies passed in).
  - `prCompose(item, review, viewer)` is the composite's shape exactly (`{ ...item.detail, localComments,
    replyDrafts, run, viewer }`), so stage-derive.mjs, the rail's column, the PR tab and Focus's cards read it
    unchanged.
  - `prFramesFor` holds pull requests: both topics followed (`watchGithubItem` and the review topic) while anything
    uses one and a minute after (at most 12 lingering, two topics each, under dev-api's 64 a page). `hold(repo, n,
    listener)` hears the composite on every push of either half (`why`: item, review, viewer, amend, held); `read()`
    answers from the pushes once both have come; the first read waits up to 4 s for the subscription's own frames
    while the socket is up (events.ts' new `socketUp`), and otherwise reads the item and the document - never the
    composite - and shares a read in flight. A review frame is taken only when its `rev` is newer, so a frame read
    before the page's own write cannot put the old findings back. `amend` shows a write's answer before its push;
    `take` takes the submit's document.
  - **reviews.ts:** `prDetail` is `prFrames.read`; `holdPr` exported; the four `amend*` work on the held frames;
    `forgetPrDetail`, `commentsRevision`, the `source()` cache, and the page's evidence and anchor code
    (`bodyWithEvidence`, `uploadedEmbed`) are gone. Every review route names the repository (`prPath`), so
    `listComments`, `addComment`, `updateComment`, `deleteComment`, `reviewRun`, `setReviewRun`, `updateReplyDraft`,
    `discardReplyDraft`, `cancelReview` take it, and their callers pass it (Focus's `cardRepo()`, the PR tab's,
    the rail's; Focus's merge and approve now pass it too).
  - **The rail:** `holdPrFrames` replaces the comment marker's watch and the pull request's item watch; a push is
    drawn by `prPushed` → `recomposeEvidence` (workspace-rail.ts), which composes the column from the last read's
    sources with the pushed composite - no read of the pull request, the branch, the report or the recordings; an
    attachment's kind only for a link not seen before, and `/ci` only when the head or the failing count moved. A
    push during a read is composed when it lands. The refreshes that followed an amend are gone (the amend draws).
    A submit is one write and one push: one recompose and `settle`'s one read, where it was a read per finding.
  - **The PR tab** (WorkspacePr): one `holdPr` in place of the comments stat, the run's watch and the item watch;
    `load()` reads the held composite.
  - **Focus** reads `prDetail` as before; `readPrSummary`'s `fresh` flag went (nothing to forget).
  - **The probe** (added after 0.3.798's live check): `window.__devCalls.prFrames()` lists each pull request the
    tab holds as frames - how many hold it, both halves' revisions, its findings (all and open), drafted replies,
    whether a run is recorded, and when and why its composed state last changed - counts only, never a finding's
    words (`prFrames.report()`, wired through page-calls.ts' `setPrFramesProbe`).
  - **Where the findings are drawn:** the rail's column is the current stage's, and only the `findings` stage
    ("Your pass"; "Agent review" too while the agent files) has a findings section - a column button titled
    `Findings (<n> to go through)` that opens the findings over the page, one a page. A merged pull request's
    column (Approved) shows none, which is why 0.3.798's check, reading the default view's text, saw nothing. The
    stage buttons carry `data-step` (`findings`) and the column's buttons `data-section` (`findings`) since the
    probe's commit, for checks.
- **The aggregator:** a part `:p` (`<owner>/<name>/<n>`, or `<n>` for an older tab) in the two review entries, and
  `review/submit` in the first: 91,420 bytes as the PUT carries it (+60; 580 left of 92,000). Starting a review and an
  agent's `reply-draft` stay unforwarded.
- **Step 12:** the submit is the holder's like every other write (its line in the static list); the keyed paths are
  forwarded as they came and rewritten where they are served.
- **The agent seed:** CLAUDE.dev.md's paragraph on pending review comments names the keyed place, the old one's
  fallback, `submit.json`, and the keyed routes. Text only.
- **Sizes.** dev-api 879,423 bytes shipped (step 13: 850,495): step 14's whole pieces 28,990 (`tests/step14-share.mjs`:
  review-docs.mjs 8,174, review-anchors.mjs 3,658, review-submit.mjs 9,559, server.mjs's `workspaceRepoOf` and
  instance 527, the publish, keyed URL, alias, report and watch 3,639, the answer and the submit's instance 1,258, the
  routes, spec and floor 2,175), −62 scattered (what went outweighs what was added). **311,885 as the PUT carries it**
  (step 13: 301,029; budget 900,000). ui-aggregator-api above. external-services-api unchanged. seed/agent/boot.sh,
  seed/terminal-tools.sh and seed/tmux.conf unchanged; no `containerPort`; no API version changed.
- **Rollout** (the first page load of step 14's release, as admin: dev-api's source and its roll, then the aggregator).
  1. **No file moves.** Old documents are read where they are from the first request; the first read of an old
     document whose run names a workspace that is still there records its claim.
  2. **A step 14 tab while dev-api is 0.3.797's** (its roll slower than the page): keyed paths are a 404 there and,
     through a 0.3.797 aggregator, not forwarded; the review topic is "not watchable" and polled, a 404 too. The rail
     says the pull request could not be read and asks again in seconds; nothing is written. It passes with the roll.
  3. **A tab on 0.3.797** with step 14's dev-api: its GET of the composite, its number-only writes (the aggregator's
     `:p` takes them) and its three number-only topics work, resolved by the alias (a page is no workspace, so the
     only repository with the number, else the default) and logged; its submit is the old per-finding PUTs, which
     still stamp. It reloads onto the new page.
  4. **Skills** keep calling by number, resolved by their workspace, logged.
- **Rolling back** to step 13: check out `e9e2fa7a`, set the next unused version, build, publish, install. Old
  documents are where they were, with what was written to them since. Keyed documents written since step 14 are
  invisible to 0.3.797 (it reads `pr-<n>` only): a review started after step 14 shows no findings until step 14 is
  back, and is not lost. Leftovers, harmless: `.review-legacy/` claims, `submit.json` files, `repo` in runs.
- **Left for the release after:** the number-only `/comments`, `/comments/revision` and `/review-run` topics and
  `reviewPublish`'s publishes of them, and the `/comments/revision` route (TRANSITIONAL, step 14), once no tab on
  0.3.797 is left. The number-only aliases themselves stay until the skills in ai-skills-priv call the keyed routes
  (`reviewAliases` on `/system/calls` says when nobody else does); our own prompts can move with them.
- **Not covered.**
  - A submit in flight on a process that loses the lease while another process takes a retry of it: the retry
    finds the pending record without `postedAt` (or within the settle) and could post beside the first. Writes are
    the holder's (step 12), so this is the overlap of a roll only.
  - A review on GitHub carrying the key that someone edited the marker out of: not found, so a retry posts again.
  - An old document of a non-default repository whose run never named its workspace and whose workspace is gone:
    read as rancher/dashboard's, as every page read it before.
  - The fs.watch of a directory on a filesystem without inotify: the 15 s floor.
  - An item push in the rail recomposes with the column's last-read report, branch and recordings; those still
    refresh on their minute's beat and on the actions that change them.
- **Tests** (`tests/refactor-step14.test.mjs`, 28). Two repositories with one number keep two documents; an old
  document read for its owner and written where it was found, a snapshot of every old file (inode and content)
  unchanged; whose an old document is, by every rule; staging by repository and never over a real file; the keyed
  rewrite and what is never keyed; the alias rule; `prRepoOf` run for real (keyed silent, workspace, page, only,
  409, the agent pod, the log once, the report); the routes' wiring and turns; the topic, its floor, its publishes
  and `githubTopics` without the composite; the submit against a fake GitHub (a crash after the post and a retry
  posts once and stamps; a list that trails the write waited out; killed before the post, refused, then posted
  once; an answer lost and never taken, posted once after the settle; two presses at once; pending, lost anchor,
  gone evidence, bad event; text, video and marker bodies) and its wiring and spec; composed frames (the shape, a
  read of two halves and never the composite, pushes by half, a stale frame refused, amend and take, linger and its
  cap, a first read waiting for the frames, a non-PR's 404, the probe's counts and the attributes a check finds the
  findings view by); the page's chain as Chrome runs it (above); the rail making no read on an item push, and its
  wiring; the page's call sites; the allowlist and forwarding; the sizes. Changed where step 14 legitimately changed
  them: B1 (the composite is no topic), B4a, B4b and C3/step 11 (`prRepoOf`, the `/system/calls` line), B4c
  (`githubFrame`'s pin), C4a (keyed page writes and the submit, `writeReview(repo, ...)`, `uploadedEmbed` gone),
  step 12 (the submit's line), steps 10-13 (the aggregator's 62 bytes), and every dev-api pin, which now measures step
  14's share out. **1631 tests** (step 13 left 1603).
- **To verify,** after a page on step 14's release has loaded and the dev-system pods have settled:
  `scratchpad/mob/step14.mjs`, run as `docker run --rm --network host -v <mob>:/m -v /tmp/claude-1000/rtok:/rtok:ro
  node:24 node /m/step14.mjs [--read-only] [--keep] [--pr <n>]`. It never submits a review, posts a comment or
  writes to GitHub, and never writes the owner's review documents.
  1. **Read-only:** the version labels; the spec's keyed document and submit (whose description names the
     idempotency key; the submit is never called); `reviewAliases`; every held or workspace-named pull request's
     keyed document by status and where kept, and for the default repository's old ones the number-only read
     finding as many findings (counts only).
  2. **Writes, only to throwaways:** a number merged long ago in rancher/dashboard and one other public repository
     (`GET /github/read`), whose documents are `none` in both and that no workspace is named for; two throwaways for
     it (`lte-pr-<n>`, `lte-s14-pr-<n>`, no message); one tab on the first, drawer shut; one finding filed in each
     repository's new document through the aggregator, each document holding only its own and dev-api's composite
     counting one each; the number-only read resolving by its rule and logged; on the tab, the "Your pass" step
     pressed (`button.stage-steps__btn`, `data-step="findings"`, else by its label), the findings section's count
     (`.workspace-rail__came-back-item`, `data-section="findings"`, `Findings (<n> to go through)`) moving with each
     push and `window.__devCalls.prFrames()` with it, the section opened to draw the finding's words, its edit, and
     nothing once removed - no reload, no GET of the composite at any point; the findings removed (the documents
     stay, empty), the throwaways deleted, and a token proven a throwaway's deleted.

## Step 17: identity labels on the workspace Installations, and their one backfill

### 17, verified (0.3.801)

- The backfill, against a snapshot taken right before the install: done 13 s after the roll, 33 of 33
  workspace Installations labelled, 2 previews and the 9 others (Ranchers, previews, shares, rancher-master)
  untouched, no failure. All 42 Installations: spec hash, generation and render stamps unchanged, the same
  uid, no label removed or changed, only identity labels added, with the values their names and specs imply.
  All 42 `apps-plus-*` Bundles: generation and spec unchanged. All 32 pods the same, no container restart.
- `/registrar`: 35 rows, every one with an identity equal to its Installation's labels, none read off a name.
  `GET /workspaces/for` finds each of the 32 labelled reviews and fixes by repository and number.
- The sidebar (My Work tab): 33 workspaces under Developer and Reviewer, each in the group its row says.
- Throwaways for #150: rancher/dashboard's `lte-pr-150` labelled `review`, `150`, `rancher__dashboard`;
  harvester/harvester-ui-extension's `create: false` request answered 409 and made nothing; its real request
  made `lte-pr-150-harvester-ui-extension` with its own labels, found by `/workspaces/for` and again (created
  false) when asked twice; A unchanged throughout; both under Reviewer. Deleted, namespaces gone in 45 s.
- Smoke: Focus drew its deck and My Work its 33 rows, no exceptions or console errors on either.
- The release after: drop the TRANSITIONAL name fallback for unlabelled Installations, after bumping
  `IDENTITY_BACKFILL_VERSION` so the backfill runs once more.

### 17, as built

- **What was there (mapped on 0.3.800).**
  - **Readers by name**, each with its own rule. dev-api: the status tick (`workspaceNumbers` in
    `workspacesForStatus`'s consumers, `githubWanted`, `workspacesAbout`, `workspaceItems`, `readWorkspaceGithub`,
    `workspaceWork`, `deriveWorkspaceStatus`, `isFixWorkspace(name, role)`); `nameContext` (the template's number in
    `workspaceRequest`, a new setup's context, `wsPrepareOnce`'s seed mark, `wsPrepare`'s skills); `numbersIn` (removeTree's
    and housekeeping's artifact tags); `workspace.startsWith('lte-')` (the prepare's browser, the idle tick's
    shortcut, `idle-stop.mjs`'s candidate); review-docs.mjs `workspacesFor` (`(^|-)pr-<n>$`, which staged a document
    and guessed an old one's repository); `workspaceForJira` (`(^|-)<key>$` over the disk). The page:
    workspace-roles.mjs `roleOf` (the nav group), DevSidebar's search, WorkspaceDetail's `prNumber`/`issueNumber` and
    its presence (`isLte(name)`), WorkspaceRail's `leased`, workspace-rail.ts' issue, workspace-status.ts' `numbers`
    and `isFix`, Focus's and FocusCard's `numbersIn(...).issue`, api.ts' artifact tags (`numbersIn`). Name guesses:
    `lteName` (no 40-character cap) in api.ts `workspaceFor` (no caller left), reviews.ts `workspaceThere`,
    issue-table.js `workspaceNameFor`/`issueWorkspaceName`/`appForWorkspace`, MyWork's `nameFor`, the Create
    Workspace dialog's `finalName`; priority.ts' `issue-<n>`/`lte-issue-<n>` probe; issue-stage.mjs' two spellings.
  - **The agent seed** reads no workspace identity from names (keep-artifacts.sh only keeps a set under its
    workspace's name; sessions.sh's pane names carry the workspace name as a key). Nothing there changed.
  - **`workspaceRequest`** resolved the name (`lte-` prefix unless the plain name existed or the result passed
    40), then used whatever Installation had that name: a request for repo B #222 while repo A's `lte-pr-222`
    existed went to A's workspace, with `repo = instance.spec.values.repo || asked.repo` - A's - so the review
    prompt, the run record and the review document were all A's.
  - **Live** (read-only, 2026-11-15): 42 AppInstances: 33 workspaces (24 `lte-issue-*`, 6 `lte-pr-*` of three
    repositories, `lte-e2e-experiment` with role `developer`, two legacy `issue-*` of `rancher-dev`), 2 previews,
    2 Ranchers (already `dev.rancher.io/kind=rancher`), `rancher-master`, 4 shares. None carries a workspace kind.
- **The labels** (`workspace-identity.mjs`, shared: the page bundles it, dev-api inlines it; every name
  `identity*`/`IDENTITY_*`): `dev.rancher.io/kind` (`review`, `fix`, `bug`, `other`: the key a Rancher's
  Installation already carries as `rancher`, so one key says what any Installation is, and a workspace is never a
  Rancher), `dev.rancher.io/pr`, `/issue` and `/bug` (only the kind's own number: a review of a pull request that
  closes an issue is a review, the issue is the setup's context), `dev.rancher.io/repo`, `dev.rancher.io/leased`
  (`true`/`false`, from `spec.app`).
  - **The repository's encoding:** a label value is at most 63 of `[A-Za-z0-9._-]` and cannot hold `/`. The value is
    `owner__name` lower-cased, the key step 14 files review documents under: GitHub's names are case-blind and an
    owner holds neither `_` nor `.`, so it reads back at the first `__`. A key that is not a valid value (over 63, or
    ending in `.`, `-` or `_`) is cut to 54 characters plus an 8-hex FNV of the whole key: still one value per
    repository. **No annotation:** the label selects, it never names. The repository's spelling stays where it always
    was, `spec.values.repo`, which the checkout is cloned from, so there is no second copy of the name to disagree
    with the first, and the backfill writes labels alone.
  - **Made with them:** `wsMakeInstallation` stamps them from the request's `context` (`{ pr, issue, bug }`;
    `setupRequest` now takes `bug`, a Jira key) and, without one, from the name it asked for (not a name of its own
    setupPlace gave it, whose repository part could read as another number). The page's starts pass a context:
    reviews, fixes, CI triage and Dependabot reviews did already; Jira triage now passes `{ bug: key }`, and My
    Work's Start workspace `{ pr }` or `{ issue }`.
- **Readers use the row; the name only for what has no labels.**
  - **dev-api:** `workspacesForStatus` puts `identity: identityOf(inst)` on each workspace, and the tick, `githubWanted`,
    `workspaceWork`, `readWorkspaceGithub` and `deriveWorkspaceStatus` read `identityOf(w)`; the tick keeps
    `i.identity` with the inputs (which a non-deriving process reads from the disk), and `workspacesAbout`,
    `workspaceItems` and the stage route read it there. `isFixWorkspace(identity, role)` (stage-derive.mjs) is one rule
    for the stage and, through workspace-status.ts, the page. The registrar row carries `identity` (`kind`, the kind's
    number, `leased`, and `labelled: false` only when read off a name; a preview's is `other`). The prepare's context
    and browser, the idle tick's shortcut and `idleStops`' candidate read it; review-docs.mjs is handed
    `workspacesForPr` (by labels); `workspaceForJira` is `workspacesWith({ bug })`; housekeeping's and removeTree's
    numbers are `workspaceIdentity(name)`. `workspaceNumbers`, `nameContext`, `numbersIn` (with
    artifact-subjects.mjs, which was nothing else) and `LTE_PREFIX` are gone from dev-api.
  - **The page:** `roleOf` (role label, then `IDENTITY_ROLES[identity.kind]`), the sidebar's search, WorkspaceDetail
    (`identity` from the workspace it read: `getWorkspace` and `workspaceFromInstance` put it on from the
    Installation; presence starts once the workspace is read and not leased), WorkspaceRail (`leased`; the issue it
    watches is the page's), `gatherEvidence(..., issue)`, workspace-status.ts (`workspaceIdentity(name)` from the held
    registrar list, api.ts), Focus and FocusCard, api.ts' artifact tags, priority.ts (`fromIssues` asks whether a
    listed workspace is the issue's fix in its repository; Focus and My Work pass their rows), issue-table.js and My
    Work (a row's workspace is the newest listed workspace whose identity is that work in the row's repository;
    Start workspace sends the base name and the context, and says the name dev-api answered), reviews.ts
    (`workspaceThere` by the name, the shared leased name, or the identity; `ensureWorkspace` answers the name),
    the Create Workspace dialog (`identityLeasedName`, the rule `resolveName` names by, capped at 40, so it never
    sends a name dev-api refuses; it opens the name dev-api answered). `lteName` is gone from config/constants.ts;
    `isLte` stays for one thing, showing a name without its prefix (`workspaceTitle`).
  - **The fallback, in one function** (`identityFromName`, the `(?:-|$)` rule most readers used, SURE alone for bugs,
    a bug before a pull request as the status tick took it): **TRANSITIONAL** for an Installation with no labels yet
    (and a row from a dev-api before step 17), until the release after; and, not transitional, for what has no
    Installation to carry labels - a tree whose Installation is gone (the registrar's row, the status tick's tree
    entry) and a gone workspace's stored stage (issue-stage.mjs, the store's keys), whose name is the only record
    left. It also reads a name a person types into the Create Workspace dialog, which is what dev-api labels a
    workspace made from it with.
  - **Left by name, pinned:** automation-events.mjs `workspaceForItem` (which workspace a GitHub event is about, for
    the automations' log) and the shadow's use of it: B4c pins the file and `recordAutoEvents` byte for byte until
    its switch (about 2026-11-22). It reads `(^|-)pr-<n>$` with no repository; it moves to `workspacesWith` then.
- **`workspaceRequest` picks a distinct name; a 409 where it cannot** (`setupPlace`, workspace-setup.mjs). The name's
  workspace when the request names no repository, the workspace's is the one asked for or not known (a tree whose
  checkout does not say), or it is a bug's (a Jira key is one anywhere). Otherwise, for a review or a fix: a workspace
  whose labels say it is this work, else a name of its own, `<resolved>-<repository name>` (then with the owner, then
  a 6-hex hash, always within 40 and nobody else's), labelled with the asked repository, and found again by its
  labels next time. A 409 that names both repositories for a request that may not make one (`create: false`), and
  for a workspace that is no pull request's or issue's, whose name is all that says which is meant. **Why not always
  a 409:** the automations ask for reviews by number, so a 409 would leave every review of repo B's #222 unstarted for
  as long as A's `lte-pr-222` stands, with nothing a person could press to get one; the labels this step adds are what
  make a second workspace for the same number findable, which is the point of the step. Before the name is resolved
  nothing changed: work with a workspace by its name keeps it.
- **`GET /workspaces/for?repo=&pr=`** (or `&issue=`, or `&bug=`): `{ repo, pr, issue, bug, workspaces: [{ name, repo,
  createdAt, kind, pr?, issue?, bug?, leased, labelled? }] }`, newest first, from the informer's copy and the trees:
  a pull request's and an issue's number in `repo` (rancher/dashboard when absent), a bug's key anywhere unless `repo`
  is given; a preview is no piece of work. Exactly one of the three, else a 400. A read on any process; not forwarded
  (only writes are) and not through the aggregator (no allowlist change). In the spec.
- **The backfill** (`identityBackfill`, server.mjs; the plan per Installation is `identityBackfillLabels`).
  - **Who and when:** the lease holder, on its own clock: first 15 s after listen, then a minute apart until it has
    run, then never again in that process. A process that is not the holder, or has no current informer copy, does
    nothing and looks again a minute later.
  - **What:** for each Installation with a workspace label that is not a preview and not being removed, one JSON merge
    patch (`k8s()` sends a PATCH as `application/merge-patch+json`) whose body is `{ metadata: { labels } }` and nothing
    else, carrying only the identity keys it lacks; one it has, a person's or this step's, is never changed. The
    Ranchers, `rancher-master` and the shares carry no workspace label and are not touched; nor are previews.
  - **Recorded and logged:** `.automations/identity-labels.json` on the shared disk, `{ version: 1, ranAt, by, counts:
    { workspaces, labelled, already, failed, removing, previews }, labelled, failed, done }`, written after every
    run; `done` only when no patch failed, and a run that finds `done` for its version returns at once, so a later
    holder or a restart does not run it again. One log line with the counts. `GET /system/calls` has the record as
    `identity`. Idempotent by construction: a run without the record finds every key already there and patches
    nothing.
  - **Why it changes no `spec`, Bundle or pod:** the patch body has no `spec`, so the apiserver's merge leaves it,
    and `metadata.generation` (which moves on a spec change) with it. Step 11's fingerprint
    (`renderFingerprint`, render-bundles.mjs) is the renderer's version, the App's name and spec, and the
    Installation's name and spec - no label - so every patched Installation's `rendered-inputs` stamp is still its
    fingerprint and `renderCheck` skips it (`instance.metadata?.annotations?.[RENDERED_INPUTS] === fp`); render-core
    reads an Installation's spec and name only, so even a render for another reason renders the same Bundle. With no
    Bundle written, Fleet changes nothing and no pod restarts. What the status tick watches an Installation for
    (`instanceIdentity`: role, repository, uid, deletion) has no identity label, so no status moves either. The
    registrar's rows change once (`labelled: false` goes) and are written and published as any change is.
- **RBAC:** none added. dev-api's ClusterRole already has `patch` on `appinstances` (live and in api.ts: `get`,
  `list`, `watch`, `create`, `delete`, `patch`), for the finalizer, the render stamps and the role; the backfill's
  merge patch is the same verb. Every write dev-api makes to an Installation is a create, a delete or a merge patch
  (no `update`). api.ts' comment says so.
- **Sizes.** dev-api 896,314 bytes shipped (step 14: 879,423): step 17's whole pieces 15,633
  (`tests/step17-share.mjs`: workspace-identity.mjs, `setupDistinctName` and `setupPlace`, the identity lookups and
  the route's answer, the backfill, the route, its spec), 1,258 inside code that was there (`STEP17_SCATTERED` held
  at 1,400). **318,021 as the PUT carries it** (step 14: 311,885; budget 900,000). ui-aggregator-api unchanged
  (**91,420 as sent**, 580 left of 92,000); external-services-api unchanged; the agent seed unchanged.
  seed/agent/boot.sh, seed/terminal-tools.sh and seed/tmux.conf unchanged; no `containerPort`; no API version changed.
- **Rollout** (the first page load of step 17's release, as admin): only dev-api's source changes, so only dev-api
  rolls (the aggregator, the ClusterRole and the seeds compare equal and are not written).
  1. **The new pod** passes writes to the old holder until it has the Lease (step 12), then serves rows with
     `identity` read off the names (`labelled: false`), the same reading as before, so no page's grouping or stage moves;
     the registrar is written once.
  2. **About 15 s to a minute after it holds the Lease, the backfill:** 33 merge patches today, the 2 previews left
     alone; each an informer event that renders nothing (fingerprint unchanged) and moves no status; the rows then
     drop `labelled: false` (a few registrar writes over the burst). `identity` on `/system/calls` says `done`.
  3. **A tab on 0.3.800** ignores the rows' `identity` and reads names as before. Its writes reach the new dev-api:
     a request for another repository's number now gets a workspace of its own, while that tab's My Work still names
     the old guess in its notice until it reloads.
  4. **A new tab against the old dev-api** (the seconds of the roll): rows with no `identity` are read by their names
     (the fallback), as every page read them before.
- **Rolling back** to step 14: check out `0df207db` (0.3.800's code and the plan), set the next unused version, build,
  publish, install. The labels stay on the Installations, unread (0.3.800 reads `dev.rancher.io/kind` only as
  `rancher`, which no workspace is), as do `.automations/identity-labels.json` and any workspace made under a name of
  its own (`lte-pr-<n>-<repository>`), which 0.3.800 reads by its name as review #n of its `spec.values.repo`, which is
  right. A request for another repository's number goes to the first repository's workspace again.
- **Left for the release after:** the TRANSITIONAL name reading for Installations (`identityOf`'s fallback for an
  Installation or a row with no identity), once `/system/calls` says the backfill is done and no tab on 0.3.800 is
  left. Raise `IDENTITY_BACKFILL_VERSION` in that release so the holder runs the backfill once more first: an
  Installation made by an older dev-api during a roll or a rollback after the backfill recorded `done` has no labels
  and would otherwise read as `other`. `workspaceForItem` after B4c's switch. The name reading for a tree with no
  Installation and for a gone workspace's stored stage stays: a name is all either has.
- **Not covered.**
  - An Installation a person saves through the Apps Plus page in a way that rewrites its labels whole would lose the
    identity labels, and be read by its name until the backfill's next version (the model's save keeps the labels it
    read, so an ordinary edit keeps them).
  - A bug workspace of a Jira project other than SURE made before step 17 is labelled `other` (a name says only SURE);
    none exists today, and every one made since carries its key in its context.
  - review-docs.mjs now counts `lte-pr-123-v2` as a review workspace of #123 when guessing an old document's
    repository and when staging, where the `$`-anchored rule did not.
  - issue-table.js imports `CREATE_ROUTE` from config/constants.ts, which has never exported it (webpack binds
    `undefined`): the create-form branch of `issueWorkspaceLocation` is a broken route, found while running it in
    node. My Work never takes that branch (it shows Start workspace instead); left as it was.
- **Tests** (`tests/refactor-step17.test.mjs`, 19, and `tests/step17-page-rig.mjs`):
  - the six labels and their values (the repository's encoding at and past 63, case, the cut's hash), made from the
    context or the asked name, read back; a Rancher's `kind` is no workspace's;
  - **the table:** the seven old name rules (the `(?:-|$)` one, the open-ended one, the `$`-anchored one, the nav
    group's, the stage kind's, `isLte`) copied as they were, over 19 names, against the labels: the labels equal the
    `(?:-|$)` reading for every name, and the six places the old rules disagreed are listed (`pr-12x` and `issue-5x`
    read by the open-ended rule; `lte-pr-123-v2` missed by the `$`-anchored one; `sure-5-pr-6`'s nav group; a bug with
    the developer role a fix to the old stage rule);
  - **a 41-character leased name:** `lte-` + 37 characters made without the prefix by `resolveName` and the dialog
    alike, labelled leased, `identityOf` leased (by its App when unlabelled), never an idle-stop candidate where the
    old reading stops it after 45 minutes; the rail, the page's presence, the prepare's browser and the idle tick read
    it;
  - **repo B #222 while repo A's `lte-pr-222` exists:** `setupPlace` (a name of its own, found again by its labels,
    case-blind, A's own request A's, the 409s, a bug anywhere, an unknown tree, work found under another name),
    `setupDistinctName`, and `workspaceRequest` with `wsMakeInstallation` run for real over an in-memory cluster: the
    `create: false` 409 writes nothing, B is made as `lte-pr-222-harvester-ui-extension` with B's labels and B's review
    run, A's Installation is byte for byte as it was, B asked again is found, A's own request is A's;
  - **the backfill, run for real** over the live cluster's shapes: exactly the workspace Installations that lacked a
    label patched, each body `{ metadata: { labels } }` of identity keys it lacked; every spec, annotation, existing
    label and render fingerprint unchanged; Ranchers, `rancher-master`, shares, previews and one being removed
    untouched; the counts, the record and the log line; not again in the process or the next one; idempotent without
    its record; a failed patch retried alone; nothing for a non-holder or without a current copy;
  - why no render, status or Bundle moves (the fingerprint's inputs, the check's skip, render-core, `instanceIdentity`,
    the patch's body and content type), the clock and `/system/calls`;
  - **`GET /workspaces/for`** run for real: by labels, newest first, the repository's own, the default, a bug's key
    anywhere, a leased fix with a long name found, a preview not, the TRANSITIONAL Installation and a tree by name,
    the 400s; the route's place and spec; no aggregator entry;
  - dev-api's readers and the page's (each call site, and a scan of every page file for the old rules and guesses);
  - **the page as Chrome runs it** (`tests/step17-page-rig.mjs`, a child process with Chrome's timers, a window and a
    document): workspace-roles.mjs, issue-table.js, priority.ts and issue-stage.mjs fed /registrar's rows - the groups,
    the workspace column, the queue's started issues, a gone stage. Building it showed that config/constants.ts reads
    `window.location.pathname` as it loads, so a rig's window has to give one;
  - RBAC (the rule's verbs exactly as they were, no `update` on Installations); what did not move; the sizes.
  - **Changed where step 17 legitimately changed them:** artifact-subjects.test.mjs (deleted with the module; its
    cases are in the table), housekeeping (the tag's numbers from identity, the inlined module), stage-derive (the
    rule takes an identity), workspace-service (`resolveName`'s signature, the setup's context, the prepare's stubs),
    my-work-start (the buttons hand over rows), step 4 and step 11 (leased from identity, the page's presence, the
    `/system/calls` line), step 9 (the stage route's identity), step 10 (the registrar and status rigs' identity), B1,
    B3 and B4c (the rigs' `identityOf`), C3 and C4 (the `/system/calls` line, the setup's context), and every dev-api
    pin, which now measures step 17's share out. **1649 tests** (step 14 left 1631; one went with its module).
- **To verify,** around the install: `scratchpad/mob/step17.mjs`, run as `docker run --rm --network host -v <mob>:/m -v
  /tmp/claude-1000/rtok:/rtok:ro node:24 node /m/step17.mjs --snapshot` right before the install (read-only; writes
  `/m/step17-snapshot.json`: every Installation's uid, generation, labels, spec hash and render stamps, every
  `apps-plus-*` Bundle's generation and spec hash, every workspace pod's and the agent pod's uid and creation time),
  then, once a page on the release has loaded, the pods have settled and `/system/calls`' `identity` says done, with
  `--compare [--read-only] [--keep] [--pr <n>]`.
  1. **Read-only:** the release, the route in the spec, the backfill's record; per Installation the spec hash,
     generation and render stamps unchanged, no label removed or changed, only identity labels added and only on
     workspaces, with the values the names and specs say; every Bundle's generation unchanged; no pod replaced; every
     row's identity equal to its labels; `/workspaces/for` finding each labelled review and fix. **Expected:** labels
     added, spec hashes unchanged, Bundle generations unchanged, no pod replaced.
  2. **The positive case, then throwaways** (created through the aggregator with no message; names guarded by a setup
     record or an Installation, and the number by `/workspaces/for`): one tab on My Work, drawer shut, whose sidebar
     must show its groups with every listed workspace in the group its row says before anything is made; A
     (`lte-pr-<n>`, rancher/dashboard) with its labels and found by the route; the other repository's `pr-<n>` with
     `create: false` refused 409 with nothing made; B under its own name with its repository's labels, found, found
     again when asked again; both listed under Reviewer. Both deleted, their namespaces gone, and a token deleted only
     when proven theirs (step 11's method); the tab left on `about:blank`.

## Step 21: one artifact keeper, hygiene, a workspace's Rancher token deleted with it

### 21, verified (0.3.802)

- Read-only: the agent seed's `keep-artifacts.sh` is the no-op and the agent pod did not roll; the identity
  backfill's second run found all 33 labelled (0 patched); no `/registrar` row is read off a name; C4a's
  `PUT /prefs` and the number-only `comments/revision` answer 404; the Lease has no `olderHolder` and the
  shadow's recorder names the Lease's holder.
- Throwaway `lte-step21-check`, its setup forced to wait for a token: the tab minted `token-6jhj6` (in
  Rancher's list before the delete). The delete answered `tokens: [{token-6jhj6, deleted}]`; Rancher's list
  went 223 -> 222, the count before less exactly that token, every other token untouched. The tree's removal
  found it `gone` and kept the artifacts once: one `.set.json` in the one shape (workspace, issue, pr, a
  single `capturedAt`, no `keptBy`), and nothing kept it again in the next minute. Namespace gone in 45 s.
- Smoke: Focus drew its deck and My Work its 33 rows, no exceptions or console errors.

### 21, as built

- **What was there (mapped on 0.3.801).**
  - **Four artifact keepers, three tag shapes.** `removeTree` (server.mjs) kept a deleted workspace's
    artifacts with a shell script of its own in the agent pod (`cp -al`, then `sed` appending `"capturedAt"`
    to a tag that existed, so a set kept twice carried the key twice, or a fresh `{workspace, issue, pr,
    capturedAt}`), then `rm -rf` there. housekeeping.mjs's `captureArtifacts` did the same for the sweep,
    with its own tag writer. boot.sh ran `keep-artifacts.sh` every 15 minutes over every live tree, writing
    `{workspace, keptBy: "live"}` where a set had no tag. api.ts still had `captureWorkspaceArtifacts` and
    `removeWorkspaceTree`, with no caller since deletes moved to dev-api. Nothing reads a tag's content.
  - **Tokens.** A setup's minted token (`POST /v3/tokens`, `dev workspace <name>`, `ttl: 0`) lands in the
    tree's `.env` as `RANCHER_TOKEN`, with `RANCHER_URL` the Rancher it answered on. A new workspace is given
    the newest working token of another tree before anybody mints (`wsRancherToken`), so one token is often
    in several `.env` files. Nothing ever deleted one.
  - **Live, read-only (2026-11-15):** 31 of the 33 lte workspaces and both previews have `rancherUrl`
    `https://rancher.ourhome.dev` (a Let's Encrypt certificate); one legacy `rancher-dev` workspace has
    none (its App's default). Rancher is v2.15.1; the `token` schema's `resourceMethods` are PUT, DELETE and GET.
- **One artifact keeper** (housekeeping.mjs's `captureArtifacts`, exported with `removeInside`).
  - `removeTree(name, by)` deletes the token its `.env` holds (below), keeps the artifacts with
    `captureArtifacts(housekeepingDeps, name)`, and removes the tree with `removeInside` (`rm -rf
    --one-file-system`) from dev-api's own mount of the hostPath, as the sweep always has; no exec. A capture
    that fails is logged and the tree goes anyway, because a person asked for this delete (the sweep, which
    nobody asked, keeps the tree instead, as before). `housekeepingDeps` is one object the sweep and
    removeTree share. `captureArtifacts` answers `'kept'`, `'none'` (nothing to keep) or false.
  - **The one shape** (`capturedTag`): `{ workspace, issue, pr, ...what an existing tag said, capturedAt }`.
    What a tag says is kept and wins over the name's numbers; `keptBy` (the retired loop's) is dropped; an
    earlier `capturedAt` is replaced, so there is always exactly one; a tag that does not parse is written
    fresh. A live tree's `.set.json` from the sweep (`taggedAt`) is unchanged.
  - **`keeps` on GET /housekeeping:** this process's last 50 removals, `{ at, name, by: delete|tree|again,
    artifacts: kept|none|failed, tokens: [{ token, result }], tree: gone|left }` (token names only), so a
    check can see that a deleted workspace's artifacts were kept once. In the spec.
- **The agent pod's 15-minute loop, retired without touching boot.sh.** The loop is in boot.sh, which is
  not changed (B4c's test pins its hash; a change rolls the agent pod and ends every conversation, agent.ts
  `agentBootVersion`). It runs `/bin/sh /seed/keep-artifacts.sh` afresh every turn, and /seed is a ConfigMap
  volume that updates in place, so `keep-artifacts.sh` is now a commented `exit 0`: the copying stops at the
  loop's next turn after the kubelet syncs the seed, with no restart. The agent Deployment's annotation moves
  (`agentSourceVersion`) but not its pod template, so the pod does not roll (as in step 10). The file and
  the loop go together the next time the boot has to change. api.ts' dead capture went.
- **A workspace's Rancher token, deleted with it** (`dev-api/token-revoke.mjs`, inlined;
  `tokenRevoke*`/`TOKEN_REVOKE_*`).
  - **By the token itself.** What this relies on: rancher/rancher v2.15.1 (the live version)
    `pkg/auth/tokens/api.go` wires the token schema's DELETE to `removeToken` (manager.go), which reads the
    token by id for the caller (`getTokenByID`: 401 if the bearer does not authenticate, 404 unless it is the
    same user's) and refuses "Cannot delete token for current session. Use logout instead" only when the
    bearer is that token **and is not derived**; `POST /v3/tokens` makes derived tokens (`createDerivedToken`
    sets `IsDerived: true`). So a minted token may delete itself, and dev-api needs no Rancher credential and
    no RBAC on `tokens.management.cattle.io` (which could not be narrowed to one person's). The live schema
    read confirms DELETE on a token.
  - **Only the token the workspace holds:** its tree's `.env` (`RANCHER_TOKEN`, `RANCHER_URL`; read with
    `O_NOFOLLOW`, since a tree is whatever last ran in it), and a token a dashboard handed over for its setup
    that the setup has not used yet. Rancher's list is never read; no description is searched for.
  - **And only when it is that workspace's to lose:** no other tree on the node and no other setup's handed
    token holds the same token (else `shared`, not even asked); and `GET /v3/tokens/<id>`, with the token,
    describes it `dev workspace <this name>`, or `dev workspace <another>` when that workspace has no
    Installation (the informer's copy says null) and no tree, so the last holder of an inherited token deletes
    it (else `kept`: a person's own token in a `.env` is never touched). Then `DELETE /v3/tokens/<id>` with
    the token. A 401 is `gone` (deleted or expired already); a refusal, a timeout (10 s a call) or an
    unreachable Rancher is `failed`; nothing throws. One flight per token however many ask, and a process
    remembers the last 200 it deleted, so the tree's removal after a DELETE asks Rancher nothing.
  - **Where:** `DELETE /workspaces/<n>` (`workspaceDelete`: read before the handed token is forgotten,
    revoked beside the rest, awaited at the end; the answer carries `tokens: [{ token, result }]`); the tree's
    removal (`removeTree`, from `wsTeardown` and the "came back" pass); the sweep (`sweepHousekeeping`'s new
    `revokeToken` hook, before the capture, reported in `last.tokens`). Each result is logged once by the
    token's name, never its key. The 210 leftover `dev workspace ...` tokens are not touched (the owner's call).
- **Hygiene.**
  - **One `DEV_API`:** api.ts exports `devApiOn(cluster)` and `DEV_API = devApiOn('local')` (after
    `DEV_SYSTEM_NAMESPACE`, which it reads as the module loads). reviews, github-store, workspace-service,
    events, conversations (its `STUDIO_CLUSTER` went), ranchers, github, prefs, pod-state and previews import
    it; api.ts' own registrar, status and housekeeping reads use it. `workspaceMediaBase` keeps the current
    cluster on purpose (a workspace's files are served by its own cluster's dev-api), now as `devApiOn`. The
    two pure road modules node runs without the page (`ui-aggregator-stream.mjs`, `ui-aggregator-write.mjs`)
    keep their path, and a test holds them equal to `DEV_API`.
  - **Extension Studio's fallbacks:** dev-api's `agentPod` asked `extension-studio` for the pod on every
    lookup (a 404 since 2026-11-12): gone. agent.ts' `retireStudioAgent`/`carryCredentialOver` (a GET of
    Studio's Deployment on every `ensureAgent`) and pod.ts' `STUDIO_NS`/`STUDIO_AGENT_OBJECT`: gone. The
    `__extensionStudio` window alias and `extension-studio:ready` event (public-api.ts installs, conversations.ts
    reads, api.ts' `inAgentPod`): gone. rancher-credential.sh's `extension-studio` Secret branch: gone. Stale
    comments in server.mjs, credential.ts, public-api.ts, pod.ts, StudioTerminal.vue (and its "Waiting for
    Extension Studio" text). **Kept, and why:** the `/var/lib/rancher/extension-studio/...` hostPaths (the
    conversations and the github-browser login live there), the agent pod's `EXTENSION_STUDIO_API` env (a pod
    spec change rolls it), the overlay host id and drawer storage key (names a browser has stored under), and
    the agent terminal token's description (a name in Rancher's list).
- **The leftovers.**
  - **Step 12: removed.** B4c's byte-for-byte pins are automation-events.mjs, automation-rules.mjs,
    `GITHUB_NODES_QUERY`, `pollGithubEvents`, `lightGithubRead`, `recordAutoEvents`, `autoAppend`,
    `githubFrame` and `automationTick`; `shadowAnswer` is not one (b4c-share measures its size, the rig runs
    it), so the mirror could go: holder-lease.mjs' `legacy` (read, mirror, unmirror, `olderHolder`, the
    `legacy` flag on a holder), server.mjs' three `autoPath('lease.json')` in the keeper's wiring, the
    `older-holder` refusal in `holderWrite`, and the spec's words. The shadow's `recorder` is
    `holderLease.holderPod()`, as `/automations/events`' already was. `resolve` stays (a holder with no
    address in its identity).
  - **Step 13: removed.** C4a's `PUT /prefs/<owner>` route, `callerWritesFor`, its instance, its spec `put`
    (the PATCH's description now names the `written-by` annotation), c4-share's two pieces, and the C4 tests
    of it (the end to end's service-proxy write is now a PATCH). `callerWritePrefs` stays: the PATCH builds
    its ConfigMap with it.
  - **Step 14: removed.** The number-only `/comments`, `/comments/revision` and `/review-run` topics (their
    floors in `WATCHABLE` and `reviewPublish`'s publishes), the `/comments/revision` route, its spec entry and
    review-docs' `stat`. **Kept:** every number-only route alias (`/my-work/pr/<n>`, `/comments`, `/threads`,
    `/reply-draft`, `/ci`, `/review-run`, ...), which the skills in ai-skills-priv call.
  - **Step 17: removed, after the bump.** `IDENTITY_BACKFILL_VERSION` is 2, so the holder runs the backfill
    once more (version 1's `done` record is not this version's), patching only what lacks a label, and
    records version 2. `identityOf` reads an Installation by its labels alone: one without them is `other`,
    leased as its App says (`labelled: false`). The name stays the reading for what has no Installation (a
    tree, a gone workspace's stored stage, a row before the list has come) and the backfill's own source.
    Comments that said TRANSITIONAL say what stays. automation-events.mjs' `workspaceForItem` is B4c's and
    untouched.
- **Not changed:** seed/agent/boot.sh, seed/terminal-tools.sh, seed/tmux.conf; automation-events.mjs,
  `automationTick`, `auto.stageFeed`; ui-aggregator-api (byte for byte); external-services-api; RBAC; no
  `containerPort`; no API version.
- **Sizes.** dev-api 898,276 bytes shipped (step 17: 896,314): step 21's whole pieces 5,879
  (`tests/step21-share.mjs`: token-revoke.mjs inlined, and server.mjs's `wsTokensHeld` to `wsKept`), -105
  scattered net (removeTree's shell capture, the Studio lookup, the number-only floors and the revision
  route's spec out; the DELETE's wiring, removeTree's new body, `housekeepingDeps`, `keeps`, the spec words
  in), and -3,812 that left earlier steps' shares with their leftovers (C4a -1,824, step 12 -1,551, step 14
  -433, step 17 -80, B4c -33, step 13's spec +109). **318,793 as the PUT carries it** (step 17: 318,021;
  budget 900,000). ui-aggregator-api unchanged: **91,420 as sent**, 580 left of 92,000. external-services-api
  unchanged (143,846). The page, outside tests and generated files: 98 lines in, 255 out.
- **Rollout** (the first page load of step 21's release, as admin). dev-api's source is written and rolled;
  the agent seed ConfigMap is rewritten (keep-artifacts.sh, rancher-credential.sh) and the agent Deployment's
  annotation moves without rolling its pod; the aggregator and the ClusterRole compare equal.
  1. **The new pod beside the 0.3.801 holder:** writes pass to the holder (step 12). The old pod still
     mirrors `lease.json`; the new one never reads it, and the old one reads only its own name there. The
     old pod removes its mirror on its stop.
  2. **The backfill's version 2** runs on the new holder 15 s to a minute after it takes the lease. Until
     then an Installation with no labels would read `other`; none is expected (every Installation since
     0.3.801 is made with them, and version 1 labelled the rest).
  3. **A tab on 0.3.801** uses none of what went (it writes prefs by PATCH, watches the keyed review topic,
     and its own bundle's `__agents`); its DELETE's answer carries `tokens`, unread.
  4. **The agent pod's loop** stops at its next turn once the kubelet has synced the seed (about a minute,
     then up to 15).
  5. **Tokens:** from the first delete on, a deleted workspace's own token goes with it. Existing workspaces
     keep theirs until they are deleted or swept. The 210 leftovers stay.
- **Rolling back** to step 17: check out `d45dce24` (0.3.801's code and the plan with step 17 verified), set
  the next unused version, build, publish, install. removeTree's shell capture and the agent loop come back
  (the seed is rewritten and the loop reads it at its next turn); a capture then appends to a one-shape tag
  as before. Tokens deleted meanwhile stay deleted, which is what they were for. 0.3.801 finds version 2's
  backfill record not its own and runs version 1 once more, patching nothing. Its lease.json mirror resumes;
  a step 21 pod beside it ignores the file, and 0.3.801 reads the Lease. Do not roll back past step 12 in
  one step: 0.3.795 knew only the file.
- **Not covered.**
  - **A Rancher whose certificate node does not trust.** A token whose `RANCHER_URL` is `https://<node IP>`
    (an App's default `https://$(NODE_IP)`, which the workspace's `curl -k` accepts) cannot be deleted from
    dev-api: `failed` (fetch failed), logged, the token stays. 31 of 33 workspaces today answer on
    `https://rancher.ourhome.dev`; the one legacy `rancher-dev` workspace with no `rancherUrl` may be this case.
  - **A token copied into a tree this dev-api cannot see** (a downstream workspace's, an sshfs mount in the
    agent pod) does not count as a holder; nothing copies local tokens there today.
  - **A setup copying the token** from the tree being deleted, in the seconds between its `wsRancherToken` and
    its `.env` write, gets a token deleted under it; its next prepare finds another.
  - **The last holder of an inherited token** whose minting workspace still exists (with another token in its
    `.env` now) keeps it (`kept`), and so does the minter when it goes, since it no longer holds it.
  - **A handed token held only in memory** is not deleted if dev-api restarts before the workspace is deleted.
  - `keeps` is one process's memory; a restart starts it empty.
- **Tests** (`tests/refactor-step21.test.mjs`, 20).
  - **The keeper:** the one shape from every tag a tree can carry (none, the sweep's, the retired loop's, a
    kept one, one with two `capturedAt`, garbage); removeTree's wiring (no exec, no shell, no tag of its own),
    the shared deps, no other writer of a kept tag; **server.mjs's own `workspaceDelete`, `wsTeardown`,
    `removeTree`, `runForHousekeeping`, `housekeepingDeps` and the revoker run for real** over a disk in a
    temporary directory (real `cp` and `rm`) and a fake Rancher that answers as v2.15.1's token handlers do:
    the delete and the teardown keep the artifacts once in the one shape and take the tree; the sweep run
    for real takes the token before the capture and keeps once.
  - **The token:** only the workspace's own (one GET of it and one DELETE, its own path; every other token
    untouched; no list), on the DELETE and in the sweep, the teardown asking nothing more; shared, inherited
    from a gone workspace, minted for a living one, a person's own; a handed token not used yet; a refusal, an
    unreachable Rancher and no recorded Rancher each `failed`, logged, the delete going on; a `.env` that is a
    link not read; one flight for two asks, nothing asked twice, a token that no longer authenticates `gone`,
    a non-derived token's self-delete refused as Rancher does; never a key in a log; the pieces; the wiring.
  - **The agent loop:** keep-artifacts.sh run for real does nothing; boot.sh still runs it, and boot.sh,
    terminal-tools.sh and tmux.conf hash as they did; the shipped seed carries the no-op.
  - **Each leftover, statically:** step 12 (no lease.json, mirror, `olderHolder` or `older-holder`; the shadow's
    recorder), step 13 (no PUT, `callerWritesFor` or spec `put`; c4-share), step 14 (no number-only floor,
    publish, revision route, spec or `stat`; every number-only route the skills call still served), step 17
    (an unlabelled Installation `other`, a name read for a tree, the backfill's source).
  - **The backfill run for real:** version 1's record found, the unlabelled one patched, version 2 recorded,
    not run again.
  - **Hygiene:** no `extension-studio` in code but the kept names, no Studio alias or lookup; the window's
    agents API run with a window whose methods mind their `this` (Chrome's `Illegal invocation`): Studio's
    name not read, one listener, let go; one `DEV_API` evaluated from api.ts' own lines, the two road modules
    equal to it, no other definition, every page module importing it.
  - **The sizes.**
  - **Changed where step 21 legitimately changed them:** housekeeping (the one shape), workspace-service (the
    delete's new stubs, removeTree's `'again'`), pod-state, A1, A3, A5b, A5c, C5, step 4, step 13 and the step 14
    rig (`DEV_API` in their api stubs and URL rigs), C3 (the registrar's and status's fallback by `DEV_API`),
    C4 (the PUT's tests, its site table's two Studio sites, `DEV_API_PREFS`, its share's floor), A4a and A4b
    (the exec sites removeTree and api.ts' capture no longer have), B4c (the shadow rig's `holderLease`), step 10
    (`callerWritesFor`), step 12 (no mirror or `older-holder`; the write-route list without the PUT), step 14
    (the number-only topics), step 17 (an unlabelled Installation `other`, removeTree's numbers via
    `housekeepingDeps`), c4-share.mjs (what C4a left), and every dev-api pin, which now measures step 21's share
    out (`tests/step21-share.mjs`). **1669 tests** (step 17 left 1649).
- **To verify,** after a page on step 21's release has loaded, the dev-system pods have settled and
  `/system/calls`' `identity` says version 2 is done: `scratchpad/mob/step21.mjs`, run as `docker run --rm
  --network host -v <mob>:/m -v /tmp/claude-1000/rtok:/rtok:ro node:24 node /m/step21.mjs [--read-only] [--keep]`.
  1. **Read-only:** the version labels (dev-api, the aggregator, the agent seed) and the seed's no-op; the
     agent pod's start time (it must not have rolled); the backfill's version 2 record, every workspace
     Installation labelled, `/registrar` reading names only for trees; /openapi.json without the PUT or the
     revision route and with the DELETE's token words; `GET .../comments/revision` 404, `PUT /prefs/<probe>`
     404 (sent with an array, which C4a's route refused before reading, so it writes nothing on any dev-api);
     no `olderHolder` on the Lease; the shadow's `recorder` the Lease's holder; `keeps` on /housekeeping
     (it stops here if that is missing).
  2. **The throwaway `lte-step21-check`** (no message; stops before any write if the name has a setup record
     or an Installation), with `rancherUrl` `https://step21-no-rancher.invalid` so its setup waits and the one
     tab on My Work (drawer shut) mints; the window closed five seconds after the mint by putting its own
     `rancherUrl` back to the newest workspace's, any Installation made in the window named. **Positive cases
     first:** its token in Rancher's list (the tab's mint, described `dev workspace lte-step21-check`, this
     user's, after the start), and no kept set of it while it lives.
  3. **Its delete:** the answer's `tokens` says `deleted` for that token; Rancher's list read just before
     the delete, less exactly that token (one that expired meanwhile named); the namespace gone; exactly one
     `tree` removal in `keeps` with `artifacts: kept`; the kept set `.artifacts/lte-step21-check` appeared, its
     `.set.json` in the one shape with one `capturedAt` after the delete; nothing keeps it again in the next
     minute. The tab is left on `about:blank`.
  - **What it writes:** the throwaway, its own Installation's `rancherUrl` (closing the window), and its
    delete. The token is the tab's mint and dev-api's delete; the script deletes that one proven token itself
    only if dev-api did not and no other workspace holds it, and says so.

## Verification rules

- Measure with the step 0 counters after the `dev-system` pods have settled following a publish.
- Drive the UI through the visible tab only, read-only where possible.
- Use a scratch workspace and a scratch conversation for anything that writes, never the person's own.
