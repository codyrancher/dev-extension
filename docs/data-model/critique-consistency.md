# Critique: consistency

Lens: the places where two views of one fact can disagree, and what to do about it. That covers the nav against
the page, the browser against dev-api, optimistic writes against confirming reads, held writes, soft and hard stage
signals, stale sessionStorage, missing invalidation, writer races (the lease holder against the browser, two tabs
against each other), ID and naming drift, and how errors and staleness are signalled.

Everything below was re-read in the source snapshot `/tmp/claude-1000/dx-model/pkg/dev-extension`. Cites are
relative to that directory, and `server.mjs` means `dev-api/server.mjs`. Line counts and calls per minute are
estimates, using the assumptions in current-model.md §3.3: one visible tab, 30 workspaces, about 5 active agents.

Corrections to current-model.md that came out of this check:
- `workspace-setup.mjs` and `github-store.mjs` live in `dev-api/`, not at the package root.
- `sessions.sh end` does **not** remove `<id>.state.json`, `<id>.events.jsonl`, `<id>.by` or `<id>.context.md`.
  This turns the "gone" state in the conversation snapshot into dead code (see finding 2).
- The stage picker's "manual" flag shown in the rail comes from the browser's own stage cache (`isManual`,
  stages.ts:255). It does not come from dev-api's pushed status, because `fromServer` drops `manual`.

---

## The proposed consistency model: dev-api owns it, pods report it, browsers cache it

Six rules. Each one is applied to a named entity in the table that follows.

1. **One writer per entity.** Every durable record has exactly one process that writes it:
   - the dev-api lease holder for cluster and derived state;
   - `sessions.sh` in the agent pod for conversation files;
   - GitHub and Jira for their own data, with dev-api as their only cache.

   Browsers write durable shared state only through a dev-api route. The two exceptions are minting a Rancher token,
   which needs the user's session, and Rancher's own objects that the person edits.
2. **Versioned records.** Every record carries:
   - `rev`: a monotonic integer, bumped by its single writer on a content change.
   - `gen`: its incarnation. That is the Installation `uid` for a workspace and a `born` stamp for a conversation, so
     a reused name or id never inherits its predecessor.

   Every document also carries `checkedAt` (a heartbeat, already in `NOT_NEWS`, dev-api/news.mjs:28), kept
   separate from `changedAt` (content).
3. **Push on write, with the data.** The writer calls `hubPublish` in the same function that persists the record,
   and the frame carries the record. Pumps stay only as the fallback floor. Pages use the payload and do not
   re-read on a frame.
4. **Read your writes.** A write route answers with the record and its new `rev`. The browser store applies it at
   once, and drops any later frame or poll whose `rev` is lower (`applyIfNewer`). This is the mechanism that already
   exists for setup records (`rev`, workspace-service.ts:126-139) and for GitHub items (`rev`,
   github-store.ts:123-129). It gets generalised and made monotonic (`>` instead of `!==`).
5. **Staleness is said, never guessed around.** Every topic's document carries `checkedAt` and `error`. A page
   shows "as of hh:mm" once `checkedAt` is more than about 3× its cadence old. It never silently switches to a
   second derivation of the same fact, as `listAllWorkspacesLive` (api.ts:852-875) and the `!server` stage
   fallbacks (workspace-status.ts:599-690) do today.
6. **Browser storage is a cold-start hint only.** sessionStorage and localStorage copies are drawn first and are
   replaced wholesale by the first full frame. Names missing from a full document are deleted, and a copy whose
   `gen` differs is discarded.

### Where each rule applies

| Entity | Single writer (after the change) | rev / gen | Push topic (on write) | Read your writes |
|---|---|---|---|---|
| Workspace (Installation) | dev-api `workspaceRequest`, render, delete. Browser render, finalizer and auto-stop paths retire (F11) | k8s `resourceVersion`; gen = Installation `uid`; kind/pr/issue/repo/leased as labels (F10) | `/registrar` | `POST /workspaces` answer carries the registrar row, inserted as a provisional nav row |
| Registrar row list | dev-api `reconcileWorkspaces` | doc `rev` = content hash; `checkedAt` heartbeat | `/registrar`, payload used directly (F6) | as above |
| Setup record | dev-api (already) | `rev` (already); apply only if `>` | `/workspaces/setup*` (already) | already |
| Status and stage record, **including manual** | dev-api status tick, plus a new `PUT /workspaces/{n}/stage` (F1, F4) | per-workspace `rev`; doc `at`, `holder`, `error` | `/workspaces/status` | `PUT` answers the new status |
| Jira bug status | dev-api status tick (F12) | as status | `/workspaces/status` | - |
| Conversation files | `sessions.sh` (`new`/`end` remove or archive every `<id>.*` file) | gen = `born` stamp written by `new` | - | - |
| Conversation snapshot and agent state | dev-api `listingTick` (doorbell also on UserPromptSubmit) | item `changedAt` + `born`; doc `rev` | `/conversations` and `/workspaces/status` (F3) | `POST /conversations/refresh` answers the snapshot |
| GitHub item | dev-api store (already); writes forwarded to the lease holder (F13) | `rev` (already) | `/github/items*` (already) | `/github/write` answers `{rev}`, and the page waits for `rev >= n` instead of forget-then-GET |
| Review comments, replies, run | dev-api; agents via routes; submit as one route (F9) | file `rev`; key `owner/name#n` (F5) | `/my-work/pr/{repo}/{n}/comments`, pushed by `saveComments` | write answers carry list and `rev` |
| Prefs (`seen`, `focus`, `cli`, `trackedIssues`, `defaultRancher`) | dev-api `PATCH /prefs` with per-key merge (F8) | CM `resourceVersion` | `/prefs` | `PATCH` answer |
| Automation lease | dev-api: an atomic create-if-absent, or a k8s Lease object (F13) | holder + renewTime | `/automations/status` | non-holders proxy writes |

The browser side of this is one roughly 40-line `versionedStore(topic, keyOf)` helper that replaces `takeServer`,
`watchSetups`/`watchSetup`, `watchGithubLines`/`watchGithubItem` and the stage cache.

---

## Findings, ranked by value

### 1. A manual stage is undone by the first "hard" re-derivation, not by a new hard fact, so the stage picker does nothing on most PR workspaces

**Evidence**
- `reconcileRecord` releases a manual hold whenever the derivation is not soft:
  `if (stored.manual) return d.soft ? keep : accept(false, true)` (stage-derive.mjs:440-441). The test pins this
  as intended (tests/stage-derive.test.mjs:71-76).
- Almost every PR-backed derivation is hard:
  - `fixWork` never sets `soft` once a PR exists (stage-derive.mjs:220-248);
  - `reviewWork` is hard for merged, approved, pass running, pending findings, and submitted with a viewer
    (stage-derive.mjs:85-175).
- The rail's contract says the hold "is superseded only when a hard GitHub fact overtakes it (the PR merges, a
  real one opens, a review goes out)" (WorkspaceRail.vue:1561-1564). A fact that was already true when the person
  chose is treated as overtaking it.
- The sequence after a click:
  1. `chooseStage` (WorkspaceRail.vue:1565-1576) PUTs the CM from the browser (stages.ts:223-241).
  2. `refreshStatus(true)` makes dev-api tick.
  3. The tick reconciles the hard derivation against the manual record, writes `manual:false`
     (server.mjs:11384-11401, 11536-11538) and pushes the derived stage.
- The chosen stage therefore never shows. Meanwhile `this.manual = isManual(...)` (WorkspaceRail.vue:1441) reads
  the browser's 60 s cache (stages.ts:70, 255-257), because `fromServer` drops the server's `manual`
  (workspace-status.ts:537-553 vs server.mjs:11395). The rail says "Stage set by hand." (WorkspaceRail.vue:3860)
  beside a stage nobody set, for up to 60 s.

**Impact**
- Fixes a user-visible broken feature. Affected: every fix workspace with a PR, and review workspaces past "agent".
- Prevents the nav and the rail from disagreeing on `manual`.
- Code: +15 lines in stage-derive.mjs. About -110 lines of browser write path once combined with F4.

**Change**
- Record `basis` on a manual record: the hard derivation (stage plus round) at the moment of the choice.
- Release the hold only when a hard derivation differs from `basis` (or when PR `updatedAt` is later than
  `manual.at`).
- Set and clear the manual stage through dev-api `PUT /workspaces/{n}/stage` (single writer). It writes the CM,
  runs the tick and answers the status.
- Take `manual` from the pushed status, and delete `isManual`'s cache read.

**Risk:** low. The rules stay in stage-derive.mjs and their tests change with them. **Effort: S.**

### 2. Conversation ids are reused, but `end` leaves the per-id files behind, so the snapshot never says "gone" and a new conversation inherits its predecessor's state

**Evidence**
- `end` removes the directory, pane record, queue, `.resting`, images and `.id` (sessions.sh:431-467). It leaves
  `$SESSIONS/$ID.state.json`, `.events.jsonl`, `.by` and `.context.md`, all siblings of the directory
  (seed/chat-hook.mjs:29-30, 89-121).
- `states-all` is keyed on state files (sessions.sh:311-319), so an ended conversation is still listed with
  `alive=no`. `conversationState` turns that into `finished` (server.mjs:6422-6438).
- The "gone" branch of `absorb` (server.mjs:6748-6771), whose comment says "Its directory has gone, which `end`
  does deliberately", is therefore never reached for an ended conversation, and `bornAt` is never reset.
- Workspace delete ends every conversation (server.mjs:13417-13423), and `new` allocates the lowest ordinal whose
  directory is free (sessions.sh:170-178, 396-429). A re-created workspace's first conversation `p-<ws>-1`
  therefore starts on the old `state.json`:
  - its old event and transcript pointer;
  - its old `stops`/`asks`/`bornAt` counters in the snapshot.
- Focus's reuse guard (`held.bornAt !== seen.bornAt`, agent-await.mjs:76) depends on exactly that reset, so the
  guard is dead.
- A staged but never-consumed `context.md` would be injected into the new conversation's first prompt
  (chat-hook.mjs:88-99).
- Zombie `finished` items count toward the 400-item cap (server.mjs:6330, 6777-6783). Eviction is oldest-first and
  "releases anything held against it". They also feed `agentsByWorkspace` (server.mjs:11273-11290), while the
  browser's directory-based list omits them (conversations.ts:352-359). That is a dev-api against browser
  disagreement.

**Impact**
- Prevents wrong dots and states on fresh conversations, Focus cards released or held against the wrong
  conversation, and context cross-delivery.
- `states-all` stops stat-ing dead transcripts every tick (each orphan costs a `tmux has-session` plus a `stat`
  for each of about 4 `sessions.sh` runs a minute in dev-api and about 96 a minute in the state-api feed).
- Code: +4 lines in shell, plus a one-off orphan sweep.

**Change**
- `end` moves `$SESSIONS/$ID.*` to `$SESSIONS/.ended/$ID@<epoch>/`, which keeps the event log for debugging.
- `new` writes `$SESSIONS/$ID/.born` (an ISO time), and the hook copies it into `state.json`. The snapshot and
  Focus then key on `id@born`.
- Housekeeping archives any `*.state.json` that has no directory.

**Risk:** low. Readers of `events.jsonl` for ended ids must look in `.ended`. **Effort: S.**

### 3. The agent state has two writers and two pipelines: the status push carries one, the dot shows the other, and Focus reads both

**Evidence**
- dev-api derives `agent` from the snapshot (copy A, server.mjs:6408-6496) and builds the status's `label`/`tone`
  from it (`reviewWork(i.detail, agent)`, server.mjs:11384; for example the "working" tone in
  stage-derive.mjs:102-110).
- The browser drops that `agent` (`fromServer`, workspace-status.ts:537-553) and overlays its own from the
  state-api feed (copy B, `refreshAgents` 478-531, `knownStatus` 776-781).
- A row can therefore say "3 findings so far" in the "working" tone while its dot is idle, and the reverse.
- Focus uses A for `awaiting` (Focus.vue:1062-1083, 1113-1125) and B for ranking (`agentOf`, Focus.vue:1224), on
  the same page.
- A lags because the doorbell fires only on Stop, Notification and SessionEnd (chat-hook.mjs:167). Start of work is
  seen only on the 30 s listing (server.mjs:14351-14359), and the snapshot is never published
  (`writeConversations`, server.mjs:6522-6529; no `hubPublish`).
- B is gated at 15 s (workspace-status.ts:323, 478-481).
- A and B are "one algorithm with two homes" (server.mjs:6449-6456; chat-state.mjs:1354-1440). They already differ
  on pod start time: container `startedAt` (server.mjs:6581-6585) against pod `startTime` (agent.ts:552).

**Impact**
- Consistency: one agent fact per conversation and per workspace across the sidebar, rail, Focus, stage and
  automations.
- Calls: about -36 browser to apiserver requests a minute per workspace page (rail `refreshStatus` and
  `refreshLive` pod lists, §3.3), and about -96 `sessions.sh` runs a minute in the agent pod per page (the
  state-api feed is then needed only by an open chat).
- dev-api gains about +10 doorbell execs a minute (UserPromptSubmit). These coalesce, because `listingTick` is
  single-flight.
- Latency: the dot moves about 1-3 s after a hook instead of 2-60 s.
- Code: about -350 lines:
  - `refreshAgents`;
  - `agentConversations`, `workspaceAgentStates`, `conversationStatesByExec` and `statesFromSnapshot`
    (conversations.ts:282-420);
  - dev-api's `conversationState`, replaced by importing `activityBucket` from chat-state.mjs.

**Change**
- Add `UserPromptSubmit` to `NOTIFY`.
- In `writeConversations`, when `changed`, call `hubPublish('/conversations')` and `kickStatusTick()`.
- `fromServer` keeps `agent`, and the sidebar dot and rail tabs read it.
- The per-conversation state for rail tabs comes from the `/conversations` push.
- dev-api imports `activityBucket`.

**Risk:** medium. The dot then depends on dev-api being up, so show `checkedAt` staleness (rule 5) rather than
falling back to B. **Effort: M.**

### 4. The stage ConfigMap has two writers; the browser's merge resurrects deleted records and a lost write stays silently local

**Evidence**
- The browser flush builds `merged = { ...cache, ...parse(cm), ...pending }` (stages.ts:173). Any key in the tab's
  60 s cache that dev-api has since deleted is written back. dev-api deletes stage records "under the name of
  something that is not a workspace" (server.mjs:11522-11530).
- A PUT that loses a 409 race is put back in `dirty` and "retried by the next change" in this tab only
  (stages.ts:152, 193-196). `save` resolves without error, so `chooseStage` proceeds.
- `ensureLoaded` lays `dirty` over every server read (stages.ts:127). This tab then shows a stage no other tab and
  no dev-api has.
- dev-api's writer is careful (a `seen.at` guard and 3× 409 retry, server.mjs:11411-11451). The browser's is the
  weak one, and "two writers is safe because they are the same rules over the same inputs" (stage-derive.mjs:5-10)
  does not hold:
  - the inputs differ (the browser's `prDetail` 25 s cache and agent copy B);
  - the clocks differ (60 s against 15 s).
- The browser derive-and-write paths run only when `server === false` (workspace-status.ts:599-610, 801-806,
  917-923), which means a dev-api from before `/workspaces/status`. That is dead weight on current clusters.

**Impact**
- Prevents resurrected records, silent divergence after a 409, and per-tab stage drift.
- Code: about -260 lines:
  - stages.ts' write half (about 120);
  - the `!server` derivation in workspace-status.ts (about 140: `readWork` non-bug branches, the rewrites in
    `readStatusNow`/`workspaceStatuses`, and the `readStale` non-bug path).
- Calls: about -1 to 3 a minute per tab (60 s CM read plus GET+PUT per write).

**Change**
- dev-api is the only writer (`PUT /workspaces/{n}/stage` from F1).
- MyWork's `storedStages` (MyWork.vue:836) reads the stored records from a dev-api `GET /workspaces/stages`, or
  from the status doc, instead of the CM.
- Drop the pre-route fallback.

**Risk:** low. It requires dev-api ≥ the status route, which every cluster has. **Effort: S-M.**

### 5. Pull requests are identified by number without the repository in the review store, its routes, workspace names and workspace reuse

**Evidence**
- The review state lives at `/workspaces/.artifacts/pr-<n>/review/*` (server.mjs:1633, 1656-1665).
  `workspaceForPr` matches `(^|-)pr-<n>$` in any repo (server.mjs:1636-1643).
- The routes and topics are `/my-work/pr/{n}/comments*` and `/review-run` with no repo (server.mjs:7921,
  9481-9482; reviews.ts:136).
- The status tick reads `localComments(i.pr)` for every review and fix workspace by number alone
  (server.mjs:11348-11353). A fix in repo A whose PR is #222 therefore derives its stage from repo B #222's review
  findings.
- Workspaces are named `pr-<n>` / `issue-<n>`:
  - the automation script `name: "pr-" + n` (automation-scripts.mjs:77);
  - My Work (MyWork.vue:941-955);
  - `workspaceFor` (api.ts:1020-1023).
- `workspaceRequest` reuses an existing workspace of that name and takes the **existing** Installation's repo for
  the prompt, with no check against `asked.repo` (server.mjs:13044-13051, 13089-13096). A review request for
  `rancher/virtual-clusters-ui#222` lands in the `rancher/dashboard#222` workspace and reviews the wrong PR.
- Multi-repo is real: workspace-status.ts:405-410 (`lte-pr-222` is virtual-clusters-ui) and workspace-repos.mjs:4
  (`lte-pr-1202`). The tracker falls back to `stages['issue-N'] || stages['lte-issue-N']` with no repo
  (issue-stage.mjs:96-101).

**Impact**
- Prevents cross-repo collisions:
  - wrong findings counted toward a stage;
  - a review sent to the wrong PR;
  - comments posted to the wrong workspace's file.
- No call change.

**Change**
- Key every PR artifact by `owner/name#n`: subject `pr-<owner>-<name>-<n>`, with a read fallback to `pr-<n>` for
  rancher/dashboard.
- Routes and topics take `/{owner}/{name}/{n}`.
- Workspace names for non-default repos carry a repo slug, or (better) the Installation carries `dev.rancher.io/pr`
  and `/repo` labels (F10) and resolution is by label.
- `workspaceRequest` answers 409 when `asked.repo` ≠ the Installation's repo.

**Risk:** medium. It needs a migration of existing `pr-<n>` dirs and symlinks. **Effort: M-L.**

### 6. The registrar's heartbeat is its content, so the nav re-reads everything every 15 s, and the nav and the page read different sources

**Evidence**
- `reconcileWorkspaces` rewrites `workspaces.json` with a fresh `at` every tick (server.mjs:9122).
- `at` is not in `NOT_NEWS` (dev-api/news.mjs:28), so `/registrar` frames every 15 s.
- The sidebar ignores the payload and runs the whole `refresh()` (DevSidebar.vue:498, 550-615), which re-reads the
  same CM through Steve (api.ts:852).
- When `at` is more than 90 s old, the browser silently switches to a second derivation from live clusters
  (api.ts:860-875, 880-905). That derivation does not know `.workspace-deleting.json` (server.mjs:13275-13277), so a
  workspace being deleted can come back into the nav.
- WorkspaceDetail reads `getWorkspace` and the Installation itself (WorkspaceDetail.vue:265-330). For about 20 s
  (15 s tick + 5 s pump) a new workspace has a page but no nav row, and a deleted one keeps a row.
- The setup push that knows the workspace exists at once (server.mjs:12109) is used by the sidebar only for
  Rancher tokens (DevSidebar.vue:516-520).

**Impact**
- Prevents nav/page disagreement on create and delete, and flapping between the two derivations.
- Calls: about -210 requests a minute per open tab (§3.3 estimates about 265 a minute for the sweep, 53 per run; it
  falls to the 60 s timer plus real changes).
- Code: about -80 lines once the live derivation is reduced to "show stale".

**Change**
- The registrar doc becomes `{rev, changedAt, checkedAt, workspaces}`. dev-api writes the CM only on a content
  change, and touches `checkedAt` in a separate key or only in memory.
- `/registrar` frames carry the row list and the sidebar uses it.
- Show "list as of …" when `checkedAt` is more than 60 s old, instead of switching derivations.
- Merge `workspaceSetups` into the nav as provisional rows (read your writes).

**Risk:** low. **Effort: S-M.**

### 7. The status document has no version, freshness or error, and the browser keeps statuses from earlier incarnations

**Evidence**
- `GET /workspaces/status` answers `{statuses}` only, with no tick time, holder or doc rev (server.mjs:7702-7706).
- `fromServer` drops `error`, `manual` and `agent`, and invents freshness with `readAt: s.readAt || Date.now()`
  (workspace-status.ts:551). A status dev-api has never read from GitHub (`readAt: 0`, server.mjs:11398) looks
  fresh.
- dev-api's per-workspace `error` (server.mjs:11399, 11516-11519) never reaches a page.
- `takeServer` only adds names (workspace-status.ts:555-561) and persists to sessionStorage (349-356). A deleted
  then re-created name opens on the previous incarnation's stage.
- dev-api returns null for a review with no read yet (server.mjs:11378-11380), so the old stage stands until the
  first read.
- Hub frames carry `r` (server.mjs:9638), but `onFrame` ignores it (events.ts:201-231). Pushes, the fallback poll
  and `serverRefresh` answers are applied in arrival order.

**Impact**
- Prevents a stale stage shown as fresh, hidden GitHub or token failures, and a stage carried across
  incarnations.
- Code: +30 lines, and the per-entity `rev` replaces ad-hoc `seen` counters.

**Change**
- Answer `{at, holder, statuses: {name: {…, rev, gen, readAt, error}}}`.
- In the browser, apply a status only if `rev` is newer and `gen` matches. Delete names absent from a full
  document.
- Render `error` and "as of" in the rail and the row tooltip.
- Hydrate sessionStorage only as a hint.

**Risk:** low. **Effort: S.**

### 8. Prefs saves replace whole sub-documents from a per-tab snapshot, so two tabs or devices undo each other

**Evidence**
- `savePrefs` is a GET, then `readPrefs` (another GET), then a PUT of `{...prefs, ...changes}` (prefs.ts:129-136).
  The changed field is replaced wholesale.
- `seen` is loaded once per page (`loadSeen`, workspace-status.ts:156-170) and written whole from that copy
  (`savePrefs({ seen: {...seen} })`, 185). Tab A's mark of ws1 erases tab B's mark of ws2 made since A loaded.
- The Focus deck writes the whole `focus` object (pins, snoozes, done, awaiting) from page state (focus.ts:323-325;
  Focus.vue:1115-1127). A second Focus tab or device drops the other's pins, snoozes and awaiting entries.
- `seen` is never re-read, so "unread" dots differ between tabs until reload (workspace-status.ts:193-197).

**Impact**
- Prevents lost pins, snoozes, awaiting entries and seen marks.
- Makes unread dots consistent across tabs.
- Calls: 3 → 1 per save (markSeen once per rail open; Focus once per action).

**Change**
- dev-api `PATCH /prefs` with key-level operations (`seen.<ws> = t`, `focus.pinned += key`,
  `focus.awaiting.<key> = …`), applied as read-merge-PUT with 409 retry in one place.
- Answer the merged prefs and push `/prefs`, which tabs watch.

**Risk:** low. **Effort: S-M.**

### 9. Review submission is a two-writer, non-atomic sequence

**Evidence**
- `submitReview` POSTs the review, then PUTs `submitted_at` on each comment one at a time (reviews.ts:450-466).
  Each PUT is a separate `comments.json` rewrite (server.mjs:7973-8013).
- A failure or closed tab part-way through leaves the review on GitHub and the rest of the findings unsubmitted.
- `reviewWork` then reads "go through the new findings" (stage-derive.mjs:123-130), and pressing Submit again
  double-posts the remainder.
- Each PUT also moves the revision stat, so the rail can run several full `refreshEvidence` passes
  (WorkspaceRail.vue:2850-2873) for one submit.

**Impact**
- Prevents double-posted findings and a wrong stage after a partial failure.
- Calls: N+1 → 1, and up to N fewer evidence refreshes.

**Change**
- dev-api `POST /my-work/pr/{owner}/{name}/{n}/review` takes `{event, note}`. It anchors, posts, and stamps every
  comment in one write with the GitHub review id stored as an idempotency key.
- It publishes the comments topic and kicks the status tick, then answers the new list and `rev`.

**Risk:** low. Anchoring and evidence code moves server-side, and is already partly there (server.mjs:4514).
**Effort: S-M.**

### 10. Workspace identity is parsed out of names in many places with different rules

**Evidence**
- PR, issue and bug numbers are parsed by regex in at least 7 places with different anchors:
  - `(?:-|$)` in stage-derive.mjs:40-42, artifact-subjects.mjs:14-15, WorkspaceDetail.vue:86-90 and
    workspace-rail.ts:709;
  - no trailing anchor in workspace-setup.mjs:253-254 and DevSidebar.vue:907-908;
  - `$`-anchored in server.mjs:1636-1640.

  `lte-pr-123-v2` is therefore review #123 to the stage but has no review workspace to `workspaceForPr`.
- The leased kind is read from the name (`isLte`, config/constants.ts:207-209), used by:
  - `autoStopIdle` (workspace-status.ts:1014);
  - the rail (WorkspaceRail.vue:461);
  - the CDP base (server.mjs:12698).

  dev-api drops the `lte-` prefix when the result exceeds 40 characters (`resolveName`,
  dev-api/workspace-setup.mjs:241-248), while browser `lteName` has no cap (config/constants.ts:212-214; api.ts:1023;
  MyWork.vue:954). A leased workspace with a long name is therefore treated as legacy: it is eligible for
  `autoStopIdle` and gets the wrong CDP address. The browser also guesses a different name than dev-api creates.
- The nav group (`roleOf`: label first, workspace-roles.mjs:50-68) and the stage kind (`isFixWorkspace`: name
  first, stage-derive.mjs:47-51) disagree for relabelled workspaces, for example a `developer` label on
  `lte-pr-N`.

**Impact**
- Prevents misclassified workspaces and wrong-name guesses.
- Code: about -60 lines of regex and dual-name lookups (`lteName` probes in reviews.ts:796, issue-stage.mjs:101).

**Change**
- `wsMakeInstallation` stamps the labels `dev.rancher.io/kind` (review|fix|bug|other), `/pr`, `/issue`, `/bug`,
  `/repo` and `/leased` (from `spec.app`).
- The registrar row carries them, and every reader uses the row.
- Name guesses are replaced by asking `POST /workspaces` (which answers the resolved name) or a
  `GET /workspaces/for?repo=&pr=` lookup.

**Risk:** low-medium. Existing Installations need a one-off label backfill, which the registrar can do.
**Effort: M.**

### 11. Browser reconcilers race the lease holder, and every tab reconciles independently

**Evidence**
- **Render.** dev-api renders a workspace's Bundle with its own renderer (`wsRenderBundle`, server.mjs:12440-12465)
  and never stamps `dev.rancher.io/rendered-from`. Every open tab's `rerenderIfStale` sees an unstamped
  Installation and re-renders it with the Apps Plus model (apps.ts:386, 427-468). That is two renderers of one
  Bundle, and a pod restart mid-`prepare` if their output differs.
- **Deletes.** `releaseTerminating` (apps.ts:501-520) and `finishDeletes` (server.mjs:9136-9175) both drive the
  finalizer.
- **Auto-stop.** `autoStopIdle` runs per tab with a per-tab `viewing` (workspace-status.ts:968-1040). Tab B stops
  the legacy workspace tab A is looking at, and `idleSince` is per tab in sessionStorage.
- **Rancher token.** Every open sidebar mints a non-expiring `/v3/tokens` (`ttl: 0`) for each setup waiting on one.
  The dedupe is per tab (`handedAt`, workspace-service.ts:197-224).

**Impact**
- Prevents double renders, stops under a viewer and N tokens per wait.
- Calls: about -3 to 5 Steve `findAll` a minute per tab.
- Code: about -150 lines.

**Change**
- dev-api stamps `rendered-from` with the App fingerprint and re-renders on fingerprint change itself, and the
  browser stops rendering.
- Delete `releaseTerminating` for non-provisioning instances.
- Move idle-stop to dev-api with a page presence heartbeat (`POST /presence {viewing}`), or retire it, since leased
  workspaces are exempt anyway.
- The setup record gets `needs: {rancherToken, claimedBy, claimedAt}`, claimed by a `POST` before minting.

**Risk:** low. **Effort: S** each.

### 12. Jira bug workspaces' status exists only in each tab

**Evidence**
- dev-api returns null for bugs (server.mjs:11362-11365), so they are absent from `/workspaces/status`.
- Each tab reads Jira every 5 min (workspace-status.ts:637-662, 830-834) and keeps the result in its own
  sessionStorage.
- No stage record is written and no `stage.changed` event fires for automations. Two tabs can show different bug
  stages for up to 5 min.

**Impact**
- One bug stage for every view. Automations can see bug stages.
- Calls: Jira reads per tab → one shared.
- Code: about -40 browser lines.

**Change:** dev-api's status tick derives bug status with `jiraStageOf` (it already has the Jira token and the
`/my-work/jira/{KEY}/detail` code) and pushes it.

**Risk:** low. **Effort: S-M.**

### 13. A write to a non-holder replica during a rollout is applied where nobody confirms it, and the lease is not a compare-and-swap

**Evidence**
- dev-api uses RollingUpdate with `maxSurge 1` (api.ts:2548), so two pods serve traffic during each publish.
- `ghWriteApply` puts held ops in that process's memory (server.mjs:5170-5182, 5214+), but `ghStoreDrain`, which
  runs the confirm reads, is holder-only (server.mjs:4959-4962). A `/github/write` served by the non-holder is
  pushed only to that pod's subscribers and never confirmed. The holder learns of it from the feed or clock 20-60 s
  later.
- The lease is a file write followed by a read-back on a hostPath (server.mjs:10084-10111). Interleaved writers can
  each read their own name for one 5 s tick.

**Impact**
- Prevents brief split-brain on writes during every publish. Publishes happen several times a day, per the
  project's memory.

**Change**
- Non-holders forward write routes (`/github/write`, `/workspaces` POST, stage, prefs) to the holder. The holder's
  pod IP goes in `lease.json`.
- Use a `coordination.k8s.io` Lease or an `O_EXCL` create plus `renewTime`.

**Risk:** low. **Effort: S.**

### 14. My Work's Priority and Focus rank the same queue with different inputs

**Evidence**
- focus.ts:3-6 says "the two views cannot disagree".
- My Work calls `priorityQueue` with no `weights` and no `extra` (MyWork.vue:635-642). Focus passes `cfg.weights`
  and manual tasks (Focus.vue:1211-1235).
- `priority.ts` keeps `weights` in a module-level `let` that each call overwrites (priority.ts:243, 823).
- Focus also overlays agent copy B on statuses (Focus.vue:1224), and My Work does not.

**Impact**
- Prevents two orders for one queue in one session. About -10 lines.

**Change:** one `rankInputs()` used by both, no module state, and the agent taken from the status (F3).

**Risk:** low. **Effort: S.**

### 15. The workspace owner is guessed by dev-api, although the browser knows it

**Evidence**
- `callerOf` resolves a browser or agent-pod caller to nobody (server.mjs:393-432).
- `wsMakeInstallation` then stamps the newest leased Installation's owner (server.mjs:12387-12406).
- The browser has the person's principal (`currentOwner`, api.ts:2249-2260), and it names `dev-prefs-<owner>` and
  `dev-secrets-<owner>` with it. The owner label, the secret store dev-api picks and the prefs a page reads can
  therefore name different people on a shared cluster.

**Impact**
- Prevents misattributed workspaces and the wrong token being used on multi-user clusters.

**Change:** the browser sends `owner` in `POST /workspaces` (and the prefs and secrets routes). dev-api prefers a
placeable caller, then the explicit owner, then the current fallback.

**Risk:** low. Not an authentication boundary today either. **Effort: S.**

---

## Checked and found consistent (no change proposed)

- **Setup records.** They are versioned (`rev`, dev-api/workspace-setup.mjs:286, 360), pushed on write
  (server.mjs:12109), and seeded from the `POST /workspaces` answer (workspace-service.ts:111-118). Only the
  `!==`→`>` guard is missing.
- **GitHub held writes.** `withWrites` (dev-api/github-store.mjs:836-845) holds an op until a read reflects it or
  `updated_at` passes it. Combined with confirm reads at 3, 10 and 30 s, this is a correct read-your-writes overlay
  on the lease holder (see F13 for non-holders).
- **dev-api deploys from stale tabs.** `ensureWorkspaceApi` refuses to downgrade (`laterThan`, api.ts:2680-2700).
- **The conversation snapshot fold.** It is idempotent across two writers by construction (`foldOne`, keyed on the
  hook `at`, server.mjs:6678-6716). The F2 defect is in its inputs, not in the fold.
