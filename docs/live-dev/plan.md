# Live dev for dev-extension: hosting and live-editing the extension inside its own cluster

**Refreshed 2026-11-15 against 0.3.802.** The proposal below was written on 2026-11-14/15 at 0.3.777, before
most of the data-model refactor landed (`docs/data-model/refactor-plan.md`: A, B, C1-C5, 9, 10, 11, 12, 13, 14,
17 and 21). This pass checked every part against the code at `2d887d3c` and against the cluster (read-only
GETs), folded in the owner's decisions of §15 where the body still contradicted them, and rewrote the phases
(§14) and the appendix. No code and no cluster object was changed. Each section now opens with its status:
**Done** (already in the code, and by which step), **Changed** (the refactor moved the ground; the section says
how the design goes now), or **As planned**.

What moved most, in one line each:
1. **dev-live becomes a tool kind, `extension-live`.** Everything the plan specified for it (rendered by dev-api
   so it works with no page open, a lease, a sweep, nothing between experiments, a slot count) is what a tool
   already is, and `TOOL_LIMITS['extension-live'] = 1` is decisions 2 and 8 in one line.
2. **The live half of the gate moves into the served wrapper**, so a stable tab never evaluates the branch's
   code, and **one bundle initialises per page**, because the shell loads plugins a second time after a local
   login (read today in shell 3.0.11 and in what Rancher 2.15.1 serves).
3. **ui-aggregator-api is the page's road now**, and it has 580 bytes of budget left. Phases 0-5 need no change to
   it: the slot starts and stops through the tool routes it already forwards, and Ship is a message template
   through `POST /workspaces`. A live dev-api is reached by the service-proxy road every call already falls
   back to; the "live APIService group" is dropped.
4. **Step 12's Lease and write forwarding decide how a live dev-api can exist:** it must never run the keeper,
   must not carry `app: dev-api`, the holder must believe its forwarded writes (today it would read them as a
   workspace named `system`), and its writes run stable code unless the owner lets named routes run live.
5. **The two hazards the plan was to fix first:** the agent seed's version order landed in 0.3.780;
   `pkg/dev-extension/CLAUDE.md` was still Extension Studio's text, and Phase 0 (`12d43e10`) rewrote it.
6. **The phases are reordered** into small releases: the build slot first with nothing reaching a tab, then the
   gate, then the live plugin, the drawer, Ship in three steps, and the backends last.

**What this is based on:**
- dev-extension at `2d887d3c` on `mine-step` (0.3.802). The cluster runs 0.3.802: dev-api's, external-services-api's
  and ui-aggregator-api's source ConfigMaps and the agent seed are all labelled 0.3.802, and the `charts` index
  lists 0.3.793 to 0.3.802.
- Rancher v2.15.1's served dashboard (`/dashboard/js/index.2a475252.js`, read 2026-11-15), and `@rancher/shell`
  3.0.11 in the repo's `node_modules`. There is still no rancher/dashboard checkout; where Rancher's server-side
  behaviour matters and was not read, the text says so.
- codyrancher/ai-skills-priv at `3e858310` (2026-11-12) for `layout.mjs`.
- The Extension Studio clone at `/tmp/claude-1000/extension-studio` (last commit 2026-09-05), for §3's history.
- Read-only GETs on the local cluster, recorded in Appendix A.

---

## 1. The idea in six lines

**Status: Changed** (where the build runs, how a tab picks a bundle, how a live tab reaches a live dev-api). The idea is as planned.

1. **An experiment is a workspace** on `codyrancher/dev-extension-priv` (an `lte-` workspace, made by `POST /workspaces`
   and labelled since step 17 with `dev.rancher.io/repo=codyrancher__dev-extension-priv`). One experiment at a time
   holds **the live slot**.
2. **`extension-live` is a tool of that workspace** (namespace `dev-<ws>-extension-live`), started, leased and swept
   like a dev server. It builds `pkg/dev-extension` as a UMD library with webpack `--watch` and serves the **last
   good build**. `TOOL_LIMITS['extension-live'] = 1` is the one slot (decisions 2 and 8). Only the owner starts it.
3. **A second UIPlugin, `dev-extension-live`** (`direct: "true"`, `noCache: true`), points at that tool's Service through
   the apiserver's service proxy: Rancher's own "developer load, persisted" shape, which Studio's Publish proved on
   this Rancher.
4. **Rancher loads both bundles, and one initialises per page.**
   - The served live entry is wrapped so that it defines an empty plugin unless this tab's channel is live; the
     stable bundle steps aside when the channel is live and the live bundle is on the page.
   - Switching is: set the channel, reload. Nothing is installed. Other tabs stay stable.
5. **Backends can get live twins later** (Phase 6 and 7): `dev-api-live`, `external-services-api-live`, an agents-api on
   port 8112. A live tab reaches a live dev-api by the service-proxy road; every other tab keeps the aggregator's road
   to stable dev-api.
6. **Ship is the owner's acceptance** (decision 3). The experiment's agent pushes `main` with a version bump (decision 4),
   dev-api's release runner builds and publishes in the cluster, and an open admin tab installs it as the person
   (decisions 5 and 9). It is verified, and rolled back with a pin if it fails.

```mermaid
flowchart LR
  subgraph Browser["Owner's browser (rancher.ourhome.dev)"]
    TS["tab A: channel=stable"]
    TL["tab B: channel=live"]
  end
  subgraph Rancher["Rancher: /v1/uiplugins lists both"]
    P1["UIPlugin dev-extension<br/>(cached, chart from 10.43.200.80)"]
    P2["UIPlugin dev-extension-live<br/>(direct, noCache)"]
  end
  subgraph devsystem["dev-system"]
    AGG["ui-aggregator-api<br/>(APIService: writes, streams, two reads)"]
    API["dev-api :8080<br/>(Lease holder; owns /live; renders tools)"]
    APIL["dev-api-live :8080 (Phase 6)<br/>(never runs the Lease keeper)"]
  end
  subgraph tool["dev-&lt;ws&gt;-extension-live (a tool)"]
    LIVE["build: webpack --watch<br/>serve: wrapper + last good"]
  end
  subgraph agents["dev-agents / agent pod (template untouched)"]
    AA["agents-api :8111"]
    AAL["agents-api :8112 (Phase 7)"]
  end
  WS["lte-&lt;topic&gt; workspace<br/>checkout of dev-extension-priv"]
  DISK[("/var/lib/rancher/dev-workspaces")]

  TS --> P1 & P2
  TL --> P1 & P2
  P2 -. "entry.js via service proxy" .-> LIVE
  TS -- "devapis / streams / reads" --> AGG --> API --> AA
  TL -- "the same road while dev-api is stable" --> AGG
  TL -. "service proxy once dev-api is live" .-> APIL --> AAL
  APIL -- "writes not named live: forwarded" --> API
  WS --- DISK
  LIVE --- DISK
  API -- "starts, leases, sweeps; follows /events" --> LIVE
```

---

## 2. What exists today, and the facts the design depends on

**Status: Changed.** Every row was read again at 0.3.802.

| Piece | Where (0.3.802) | Fact that matters here |
|---|---|---|
| The bundle | UIPlugin `dev-extension` 0.3.802, `cacheState: cached`, `noAuth: true`, endpoint `http://10.43.200.80/extensions/dev-extension/0.3.802` | The main file is 5,324,541 bytes minified. Its chunks are named by id (`dev-extension-0.3.802.umd.min.<id>.js`), not by content hash. Being `noAuth`, it is listed and loaded on the login page too. |
| Publish | `scripts/publish-local.sh` and `install-local.sh <v>`, run from the workstation | Unchanged since the plan. The build is a docker job on the workstation (`build-pkg` took 35.9 s in the last logged run, 2026-10-12). `charts` is force-pushed as one commit holding 10 versions; `dev-extension-repo` on 10.43.200.80 serves it about 15 s later; the install is forceUpdate, then `?action=upgrade`, retried until the UIPlugin flips. No CI: Actions are disabled. **The page makes no catalog upgrade today**: there is no `?action=upgrade` or `forceUpdate` anywhere in the package, so §8's hand-off is new code. |
| Installation | The page, on every load: `installDevResources` (api.ts, from product.ts), `ensureAgent` (index.ts), `ensureCertControllers` (DevSidebar), the default and tool Apps (`ensureDefaultApp`, `lteApps`) | Four sources now: dev-api, external-services-api, ui-aggregator-api and the agent seed. Sources go through `ensureSourceConfigMap`; roles, Services and the APIService through `ensureVersioned` (C1); the agent seed and Deployment through `ensureCurrent` with the release label (0.3.780). **An older tab leaves a later release's objects alone everywhere.** dev-api ships gzipped behind a loader since 0.3.787: 318,793 bytes as the PUT carries it, of a 900,000 budget. |
| The page's roads | ui-aggregator-api (C1-C5), APIService `v1alpha1.ui.dev-extension.ourhome.dev` | Every write to dev-api goes through `devapis/<area>/proxy`, an allowlist of about 36 entries (C4a); the hub, chat, terminal and agents' stream through `streams/<kind>/proxy` (C5); the workspace list and statuses through two resources (C3); a workspace's stop and five Kubernetes writes are made as the person (C2, C4b). Each road falls back to dev-api's service proxy on a 404 or 503 that did not come from dev-api. **The aggregator has 580 bytes of its 92,000 budget left**, it may impersonate anyone (so it is the cluster's trust base), and an unavailable APIService stops every namespace deletion on the cluster, which is why it is its own process. |
| dev-api's coordination | Lease `dev-system/dev-api-holder` (step 12); `lease.json` is gone (step 21) | Holder-only work reads `auto.holder` (about 30 sites): setups, removals, renders, idle stops, the status tick, automations, the seed rollout, Strata's backup, agents-api's supervision, the identity backfill. **Every write except a conversation's typing, keys, thinking and image, and Jira's pass-through, is passed to the holder**, which believes the write's first address only from a pod labelled `app=dev-api`. Still run in every process: the informer (step 10), housekeeping's sweep (it removes trees, revokes tokens and ends conversations), `restIdle`, `reconcileTeardown`, `reconcileWorkspaces`, `reapTools`, and the followers of agents-api and external-services-api. |
| dev-api's address in the page | `DEV_API` and `devApiOn(cluster)` in api.ts (step 21) | One place. Two plain modules that node runs without the page, `ui-aggregator-write.mjs` and `ui-aggregator-stream.mjs`, keep the literal `http:dev-api:8080` path, and a test holds them equal to `DEV_API`. |
| dev-api's downstreams | `AGENTS_API_URL` read from env (default `http://agents-api.dev-agents.svc:8111`); `EXT_SERVICES_URL` fixed at `http://external-services-api.dev-system.svc:8080` | Half of the plan's "downstreams from env" is there. |
| dev-api's own release | `GET /` answers `{"api":"ok"}` with an `X-Dev-Api-Pod` header | **No route says which release a dev-api pod runs.** §8's verification assumed one; Phase 5a adds it. |
| agents-api | `seed/agent/state-api.mjs` on 8111, supervised by the lease holder only | `state-api.sh` still takes `SEED`, `STATE_API_RUN` and `STATE_API_PORT`, and every answer carries `X-State-Seed`. A second instance needs no new code in the pod. `keep-artifacts.sh` is a no-op since step 21. |
| Rendering | dev-api renders every Installation that provisions no cluster, stamped `dev.rancher.io/rendered-inputs` (step 11), on the holder; the browser renders only Ranchers | Tools are not Installations. dev-api renders a tool from its App (`lte-dev-server`, `lte-storybook`, ...) into `dev-<ws>-<kind>`, leases it with `dev.rancher.io/lease-expires` (90 min by default, 8 h at most), removes it with `reapTools`, and caps it with `TOOL_LIMITS`. |
| Tools | `TOOL_LIMITS = { 'dev-server': 3 }` in tool-limits.mjs; the live `/tools` says the same | No tool is up and no tool namespace exists. The share builder, a Job of 4 cpu and 12Gi the page makes in `dev-<ws>`, is a webpack outside that cap. |
| Identity | Labels on workspace Installations (step 17): `dev.rancher.io/kind`, `/pr`, `/issue`, `/bug`, `/repo`, `/leased`; `GET /workspaces/for` | The experiment workspace is found by its labels, not its name. No Installation is labelled for dev-extension-priv today. |
| The node | One node, `local-node` (k3s v1.36.2): 12 cores, 62.1 GiB, a 110-pod ceiling | 52 pods running at 02:32Z, 31 of them `lte-` workspaces requesting 512Mi each. 1.6 cores and 17.7 GiB in use, 44.4 GiB available, 164 GiB of disk free. There is no metrics-server, and the load average cannot be read through the API. |

**The two hazards this plan was to fix first:**
- **Done: `ensureCurrent` has a version order** (0.3.780, commit `2a25105f`, `tests/seed-order.test.mjs`). The agent seed and
  its Deployment carry the release that wrote them, and an older tab leaves a later release's alone. A live build
  must still install nothing (§6.3): it is compiled from a branch whose version may already be higher than
  stable's, and then every version comparison would let it win.
- **Done: `pkg/dev-extension/CLAUDE.md` is rewritten** for an agent in an `lte-` checkout of dev-extension-priv (Phase 0,
  `12d43e10`); it was Extension Studio's guide ("`vue-cli-service serve` is watching /app"). Since Phase 0b the repository's
  root `CLAUDE.md` imports it, so a conversation, which starts at the checkout's root, reads it from its first turn.

---

## 3. Extension Studio: what it did, why it went, what to keep

**Status: As planned** (history). Step 21 removed Studio's last fallbacks (dev-api's lookup of Studio's agent pod, the page's
`retireStudioAgent`, the `__extensionStudio` alias). The `/var/lib/rancher/extension-studio/...` hostPaths stay, because the
conversations and the github-browser login live there.

**What it did** (README and `extensions.ts` in `/tmp/claude-1000/extension-studio`):
- **Each extension was its own pod** in the `extension-studio` namespace.
  - The pod ran a *whole Rancher dashboard* with the package compiled in, using `vue-cli-service serve` on port 8005.
  - Its claude worked in the same tree.
  - The trees were mounted into the agent pod at `/workspace/extensions/`.
- **Preview** was that dashboard, reached through `/api/v1/namespaces/extension-studio/services/http:<x>:8005/proxy`, with hot reload.
- **Publish** (`publishExtension`) worked like this:
  1. ran `build-pkg.sh` in the pod;
  2. copied the build to `/app/public/plugins/<v>/`;
  3. upserted a UIPlugin with `direct: "true"`, `noCache: true` and `endpoint: /k8s/clusters/local/api/v1/namespaces/extension-studio/services/http:<x>:8005/proxy/plugins/<v>/<v>.umd.min.js?t=<stamp>`;
  4. wrote git ref `refs/barn/working-build` as the way back.
- **Roll back** (`roll-back.ts`) restored that ref, and the extension was then rebuilt.
- **Publish failures** (`publish-failure.ts`) first lived in sessionStorage. They moved into the pod because a second tab had no way back.

**Why it went:**
- The owner removed it on 2026-11-12 once dev-extension owned what it used. Their words: "just the aspects that dev extension currently uses". The editor itself was not wanted (memory `extension-studio-removed`).
- The surrounding record also shows what it cost:
  - Its three extension pods were among the dozen webpack dev servers behind the k3s lease starvation (memory `rancher-studio-crashes-and-agent-pod-apt`).
  - It ran on its own cluster-admin account, and nobody noticed that apps-plus-api did deletes through it.
- dev-extension itself was imported into Studio as a dev preview (`dev-extension-extension` pod, files synced in with tar, about 40 s per recompile). That preview was a second, unreleased copy of a bundle whose page code installs and reconciles shared objects.
  - Two versions open at once are known to fight: App fingerprints flipped workspace pods, and dev-api was rolled every few minutes (memory `dev-extension-workspace-pod`, api.ts comments).
  - That the preview caused such fights is an inference from those notes, not a recorded incident.

**What to keep from it, and what to change:**

| Studio | This plan |
|---|---|
| A whole-dashboard dev server per extension (about 2 GB each, always on) | One **library** build of one package, as a leased tool capped at one (`TOOL_LIMITS`) |
| A UIPlugin with `direct: "true"` loaded through the service proxy | **Kept.** It is the one Rancher mechanism proven here. Named `dev-extension-live` so it never collides with `dev-extension`. Studio named the UIPlugin after the package. |
| Bundle in `/app/public`, gone with the pod; rollback = rebuild a git ref | Every build kept on the shared disk; fallback is a pointer flip with no rebuild |
| Failure state in the tab, later in the pod | One `/live` record in dev-api, pushed on the hub to every tab and readable by agents |
| The preview's installers ran against shared objects | **The live build never runs an installer** (compile-time channel), and the served wrapper keeps the branch's code out of stable tabs altogether. Every installer is version-ordered (0.3.780, C1). |
| An approval queue before publish | Dropped: the owner's priority is speed. The owner's Ship is the one acceptance (decision 3); safety comes from the per-tab channel and last-good, not from a gate. |
| `?t=` cache-busting on the endpoint | The entry is served `no-cache` with an ETag, and chunks are content-hashed and immutable |

---

## 4. How Rancher loads an extension: what the design relies on

**Status: Changed.** Checked today against what Rancher v2.15.1 serves, which answers one open question and found a new constraint (the second load after a local login).

**From `@rancher/shell` 3.0.11 (code read), and the same in Rancher v2.15.1's served `index.2a475252.js` (read 2026-11-15):**
- The boot plugin fetches `/v1/uiplugins` and, in one synchronous `forEach` over `Object.values(entries)`, calls
  `$extension.loadPluginAsync(plugin)` for every plugin that passes `shouldNotLoadPlugin`.
  - So every extension's `<script>` element is in the DOM before any of them runs. The gate relies on this.
  - The elements are `async`, so which bundle **runs** first is whichever finishes downloading first. The gate must
    not depend on the order, and as written in §6.3 it does not.
- `shouldNotLoadPlugin` needs `name`, `version`, an `endpoint`, and `metadata['catalog.cattle.io/ui-extensions-version']`. Without the last one it answers `apiAnnotationMissing`.
- `loadPluginAsync` decides where the script comes from:
  - with `metadata.direct === 'true'`, the script `src` is `plugin.endpoint` itself;
  - otherwise it is `/v1/uiplugins/<name>/<version>/plugin/<main>`.
  - The id is `${name}-${version}`, with `-developer-load` stripped. `loadAsync(id, url)` returns at once if an element with that id exists, else adds `<script id=id data-purpose=extension async>`, waits for `window[id].default`, calls it **synchronously** with `(plugin, internal)`, then runs `applyPlugin(plugin)`.
  - If the script fails to load, its element is removed and `uiplugins/setError` is recorded. A failed plugin does not break the page.
- **New: the login page, and a local login.**
  - `/v1/uiplugins` answers anonymously (read today: it lists `dev-extension`, which is `noAuth: true`), and the stable bundle runs on the login page.
  - After a **local** login the shell does not reload the page. It calls `loadPlugins` a second time (shell 3.0.11 `pages/auth/login.vue`: "User logged with local login - we don't do any redirect/reload, so the boot-time plugin will not run again ... so we manually load them here"), and `loadAsync` skips any id already on the page.
  - An SSO login (GitHub, the owner's usual one) bounces out and back, so the boot loads every plugin together.
  - So in a live tab that signs in locally, the stable bundle runs on the login page and the live one arrives only after sign-in. Without §6.3's "one bundle per page" rule, both would initialise their product.
  - Whether the anonymous listing leaves out a plugin with `noAuth: false` is Rancher's handler and was not read. Phase 3 sees it with the live CR present.
- **Developer load** (`dialog/DeveloperLoadExtensionDialog.vue`) comes in two forms:
  - **Not persisted:** `$extension.loadAsync(name, url)` on a page that has already booted. Here that would load the live bundle *on top of* an initialised stable one: the same product and the same routes twice. It is also gone on reload.
  - **Persisted:** it creates a UIPlugin `{name: '<x>-developer-load', endpoint: url, noCache: true, metadata: {developer, direct: 'true', ui-extensions-version: '>= 3'}}`. This plan uses that shape under its own name.
- `?safemode` loads no extensions at all. It stays the last-resort escape.

**From this cluster:** Studio's Publish loaded `direct` UIPlugins whose endpoint was a relative service-proxy path on this Rancher. Apps Plus ran that way with `cacheState: disabled`. So a relative endpoint, with the browser fetching through Rancher carrying the session cookie, is proven here. Neither exists today: the only UIPlugin is `dev-extension`, with `noCache: false` and no `direct`.

**Not verified, and how to find out:** see Appendix B. In short: how fast `/v1/uiplugins` lists a new direct CR; whether an anonymous listing hides a `noAuth: false` plugin; and that a live tab stays live across route changes, reloads, a cluster switch and sign-in.

---

## 5. The owner's loop, concretely

**Status: Changed** in its mechanics (how the slot starts, decision 6, how Ship starts). The loop itself is as planned.

1. **Start.** On a workspace of `codyrancher/dev-extension-priv`, the owner presses **Start** on the Live tab (Phase 4) or, until
   then, on the workspace's Tools list.
   - A new experiment is a workspace made the usual way (`POST /workspaces {repo, message}` through the aggregator's
     `devapis/workspaces/proxy`), labelled `kind=other` and `repo=codyrancher__dev-extension-priv`.
   - **Start is `POST /tools/<ws>/extension-live`**, which the aggregator already forwards with the person. dev-api refuses it from
     inside a workspace: an agent never binds the slot (decision 3).
   - dev-api renders the tool. The first build waits for the workspace's own `yarn install`, as the dev-server tool does, and is
     then a cold build: minutes, once.
2. **The agent edits** in its checkout (`/workspaces/<ws>/dashboard/pkg/dev-extension/...`, the usual dev-shell tunnel).
   - Each save is rebuilt incrementally. The target is serving within about 10-20 s of a save; Phase 1 measures it.
   - The tool's status, pushed as `/live`, reads `#43 ok 8.1 s`.
   - The agent runs `live wait`, checks its change in its own live tab in the shared browser (§10), and says "ready".
3. **Try it.** The owner presses **Live** on the pill, or **Open live tab**, which opens a new tab at the current URL with `?dev-channel=live`.
   - The tab reloads (one dashboard boot) on build #43, and a pill in the corner reads `LIVE #43 · Stable ↩`.
   - When #44 lands the pill says `#44 ready · reload`. **Nothing reloads by itself** (decision 6): the prompt is the whole mechanism.
4. **Day-to-day work** continues in every other tab, which never runs live code.
   - The owner can keep asking from a stable tab, since the Live tab exists in the stable bundle too, and only flip when there is something to try.
5. **Flip back:** the pill's **Stable ↩**, or `?dev-channel=stable`. One reload.
6. **Ship.** The owner's **Ship** is the acceptance (decision 3):
   1. It sends the experiment conversation the `ship` message template, through `POST /workspaces` with `template: 'ship'` (a fifth
      entry beside `review`, `review-again`, `address-feedback` and `fix`; the route is already on the aggregator's allowlist).
   2. The agent rebases on `origin/main`, runs every generator, runs the tests, bumps the version, pushes `main`, and tells dev-api
      (`POST /live/shipped`, from its own pod).
   3. dev-api's release runner builds 0.3.803 in the cluster and publishes it, and the owner's open admin tab installs it as them (§8).
      The Live tab shows each step.
   4. Every tab gets "0.3.803 installed: reload". The live tab gets "your change is in stable: switch to stable and end the experiment?"
7. **Broken edit.** The build fails, the tool keeps serving #43, and the Live tab shows the first error, with the log behind a click.
   - A bundle that builds but throws at init makes the live tab fall back to stable by itself, with the reason in the pill (§6.4).

```mermaid
sequenceDiagram
  participant O as Owner (Live tab)
  participant A as dev-api (/live, tools)
  participant C as Agent (workspace conversation)
  participant L as extension-live (tool)
  participant T as Owner's live tab
  O->>A: Start: POST /tools/<ws>/extension-live (as the person)
  A->>L: render + lease the tool
  C->>C: edit files in the checkout
  L->>L: webpack --watch rebuild
  alt build ok
    L->>L: builds/44 written, current -> 44
    L-->>A: status ok #44 (/events)
    A-->>O: hub push /live
    A-->>T: hub push "#44 ready · reload"
    T->>T: the owner reloads: the wrapper lets live run, #44
  else build failed
    L->>L: current stays 43, status failed + first error
    L-->>A: status failed
    A-->>O: hub push "#44 failed: <first error>"
  end
```

---

## 6. The UI half

### 6.1 `extension-live`: build, serve, keep the last good

**Status: Changed.** The plan's `dev-live` Deployment in dev-system becomes a tool kind.

**Why a tool.** The plan asked dev-live for exactly what a tool already is: rendered by dev-api so an agent's work goes on with no
page open, a lease annotation (the plan even chose the tools' name for it, `dev.rancher.io/lease-expires`), a 60 s sweep, nothing
running between experiments, and a slot count of its own. Tools have all of that, plus the Tools page, `/tools` pushes from the
informer's `toolNamespaces` kind, `tools` for agents, and tests. Decision 2's "its own build slot" is a `TOOL_LIMITS` entry, and its
refusal already names who holds the slot and when the lease ends; decision 8's "one live slot" is the same entry set to one.

**Objects:**
- An App `lte-extension-live` in `lteApps()` (lte.ts), installed by the page like the four tool Apps there today.
- dev-api's `TOOL_APPS`, `TOOL_PORTS` and `TOOL_SCHEMES` gain the kind, and tool-limits.mjs gains `'extension-live': 1`.
- On `POST /tools/<ws>/extension-live` dev-api renders into `dev-<ws>-extension-live`:
  - a ConfigMap `live-config` holding the wrapper `vue.config.js`, its `package.json`, the serve script and `LiveDonePlugin`, as the
    dev-server tool carries `dev-config`;
  - a Deployment with two containers, `build` and `serve`, replaced rather than rolled like every tool;
  - a **ClusterIP** Service. Other tools publish a NodePort; this one needs only the apiserver's proxy and dev-api, and a NodePort
    would expose `POST /hold` on the node without authentication (open decision F).
- Leased like any tool (90 minutes by default), renewed by `POST /tools/<ws>/extension-live/renew` from a visible live tab and by
  `live hold`, removed by `reapTools` when the lease ends. dev-api deletes the live UIPlugin in the same step (§6.2), since a
  namespaced object in another namespace is not removed with the tool's.
- **Who may start it:** only a page's caller, which dev-api knows as the person the aggregator vouched for (`req.devCaller`). A start
  from a workspace pod is refused with "the owner starts the live slot from the Live tab" (decision 3).

**Mounts.** The tools' `WORK_VOLUME`, the hostPath `/var/lib/rancher/dev-workspaces`, at `/workspaces`. The bound checkout is
`/workspaces/<ws>/dashboard` (the checkout directory is called `dashboard` whatever the repo; see workspace-provision.mjs).

**The `build` container** (node:24, nice 15, ionice idle, and a start gate that waits while `/proc/loadavg`'s one-minute figure is
over 1.5 × cores; `/proc/loadavg` in a container is the node's):
- **It installs nothing.** Like the dev-server tool, it waits until the workspace has installed its dependencies
  (`node_modules/.bin/vue-cli-service`), so `node_modules` has one writer. The shared yarn cache is the tools' `/workspaces/.shared/yarn`.
- Then, in `pkg/dev-extension`, with the `.shell` symlink made once as `build-pkg.sh` does:

  ```bash
  VUE_CLI_SERVICE_CONFIG_PATH=/live-config/vue.config.js \
    vue-cli-service build --target lib index.ts --name dev-extension-live-1.0.0 \
      --formats umd --dest /workspaces/.live/staging --no-clean --watch
  ```

- `/live-config/vue.config.js` wraps the package's own config the way the dev-server tool's `dev-config` does, so the checkout stays untouched.
  - It adds `DefinePlugin({'process.env.DEV_CHANNEL': '"live"'})` and sets `optimization.minimize = false`.
  - It sets `output.chunkFilename = 'chunks/[name].[contenthash:8].js'`, which is needed: today's chunks are named by id
    (`...umd.min.161.js`), and builds share one flat chunk directory. It sets `watchOptions = {ignored: /node_modules/, aggregateTimeout: 1500}`.
  - It adds a `LiveDonePlugin`. When webpack is `done`:
    - **With errors:** write `status.json {state: 'failed', errors[0..5], at}` and leave `current` alone.
    - **Clean:** copy the entry to `.live/builds/<n>/entry.js`, copy the new chunks into the flat `.live/chunks/` (contenthash names never collide, so a tab still on #43 still finds its chunks), check it, then rename `current.json.tmp` over `current.json`, which is atomic, and write `status.json {state: 'ok', build: n, sha, dirty, ms}`.
    - **The check:** `node --check` on the entry, and a scan that it defines `window['dev-extension-live-1.0.0']`.
- **Production mode, unminified, and why.** It is built the way the release is, so prod-only bugs show in live, not after ship (memory `vue-branch-key-prod-only-bug`). Minifying would cost most of the rebuild time.
- **Type errors** are reported as warnings in the status, not blockers: speed first. The release build blocks on them.

**The `serve` container**, a small node server of about 150 lines:
- `GET /entry.js`: **the wrapper around** `builds/<current>/entry.js` (§6.3), served `Cache-Control: no-cache` with an ETag, so an unchanged build is a 304:

  ```js
  window.__devLiveConfig = { build, sha, backends };      // per request: toggling a backend needs no rebuild (§7.5)
  (function () {
    var want = 'stable';
    try {
      // The same rule as wantedChannel(), read without writing: the URL first, then this tab's sessionStorage.
      var q = /[?&]dev-channel=(live|stable)\b/.exec(location.search);
      want = q ? q[1] : (sessionStorage.getItem('dev.channel') || 'stable');
    } catch (e) {}
    if (want !== 'live') {
      window['dev-extension-live-1.0.0'] = { default: function () {} };   // a stable tab evaluates none of the branch's code
      return;
    }
    /* the build's UMD entry, byte for byte */
  })();
  ```

- `GET /chunks/*`: `Cache-Control: immutable`.
- `GET /status` and `GET /events` (SSE), plus `GET /log/<lines>`. Parameters go in the path, never the query string (memory `rancher-proxy-websocket-query`).
- `POST /hold/<minutes>`: keep serving the current build while an agent measures. Released automatically.
- Kept: the last 10 builds, and chunks referenced by them; the rest is swept. About 15-20 MB a build unminified (estimate; the
  released 0.3.802 is 5.3 MB minified for the main file and 31 MB with its maps).

### 6.2 The second UIPlugin

**Status: Changed** (its endpoint, who writes it, and the rights).

dev-api writes it once the slot's first build is ok, and deletes it when the tool goes:

```yaml
apiVersion: catalog.cattle.io/v1
kind: UIPlugin
metadata: { name: dev-extension-live, namespace: cattle-ui-plugin-system }
spec:
  plugin:
    name: dev-extension-live
    version: 1.0.0                     # fixed: id = dev-extension-live-1.0.0 = the UMD global
    endpoint: /k8s/clusters/local/api/v1/namespaces/dev-<ws>-extension-live/services/http:dev-<ws>-extension-live:80/proxy/entry.js
    noCache: true
    noAuth: false                      # the entry needs a session; see §4 and §6.3 for the login page
    metadata:
      direct: "true"
      developer: "true"
      catalog.cattle.io/ui-extensions-version: ">= 3.0.0 < 5.0.0"
      catalog.cattle.io/display-name: "Dev Extension (live)"
```

- The endpoint names the bound workspace's tool namespace (a tool's Service is named after its namespace), so a new binding
  rewrites it.
- **Rights:** dev-api's ClusterRole has no `catalog.cattle.io` rule today. The plan gave it `create` on `uiplugins`, which cannot be
  narrowed by name, and `get/patch/delete` with `resourceNames: [dev-extension-live]`. Put them in a **Role in
  `cattle-ui-plugin-system`** and a RoleBinding to the `dev-api` ServiceAccount, installed by the page through `ensureVersioned` the way
  step 12's Lease Role is.
  - What `create` there means: dev-api's account could put a script into every Rancher page. On a one-person cluster where that
    account already holds cluster-wide `edit` (`dev-api-edit`) it is not a new class of power, but it is a new reach.
  - The alternative keeps `create` off dev-api: the owner's tab creates the UIPlugin as the person when Start answers, and dev-api only
    patches and deletes it by name, which the sweep needs with no page open. **Open decision A.**
- **The UIPlugin is global, and every tab loads the entry** (decision 10). The served wrapper makes that cost a download and nothing more
  in a stable tab.

### 6.3 The per-tab gate

**Status: Changed.** Not built yet (`index.ts` is 115 lines that run at once). Three rules now, not one.

**Rule 1, the stable half (in the released bundle), as planned.** Today's `index.ts` body, with its imports and the three global
stylesheets, moves to `main.ts`. Webpack evaluates a module only on its first `require`, so a bundle whose gate returns early injects
no CSS, starts no timers and installs nothing. `channel.ts` holds the channel logic. `CHANNEL` is `process.env.DEV_CHANNEL`, `'live'`
only in extension-live builds and `'stable'` in releases.

**Rule 2, the live half, moved into the served wrapper** (§6.1). The plan kept the live gate in the branch's own `index.ts`, so an
experiment that broke `index.ts` or `channel.ts` would have run in every stable tab, the one place the plan promised it never would.
The wrapper is the serve container's code, not the branch's. The build's own `CHANNEL === 'live'` check stays as a second line.

**Rule 3, one bundle per page.** `window.__devChannel.active` is claimed by whichever bundle initialises its product first, and the
other returns. This is what makes the local login safe (§4): on a page that is not signed in, a tab whose channel is live gets the
stable bundle alone, so the stable bundle initialises nothing of the product there, mounts the pill, and waits for sign-in; the live
bundle then arrives (the shell's second `loadPlugins`, or the SSO bounce) and initialises, or the watchdog falls back after 20 s.

**The channel holds for the life of the tab** (decision 1). It is read from `sessionStorage` at every page load, never from the URL
alone, so route changes inside the dashboard, reloads, cluster switches and Rancher's sign-in redirect all keep a live tab live.
`?dev-channel=` only sets it, and only the pill's **Stable ↩** (or `?dev-channel=stable`) ends it. Chrome copies sessionStorage into a
duplicated tab and into a tab opened by `window.open` without `noopener`, so such a tab is live too; that is still per tab, and the
pill says which (Appendix B, Phase 3 (e)).

```ts
// index.ts (both builds)
import { CHANNEL, wantedChannel, claimPage, signedIn, liveScriptPending, mountChannelPill, watchLiveOrFallBack, noteFallback } from './channel';
import { whenLoggedIn } from './dashboard-app';

export default function(plugin: IPlugin, internal: any): void {
  const want = wantedChannel();   // ?dev-channel= (saved, then stripped) else sessionStorage 'dev.channel', default 'stable'

  if (CHANNEL === 'live') {
    // The served wrapper has already given a stable tab an empty plugin; this is the second line.
    if (want !== 'live' || !claimPage('live')) {
      return;
    }
    (window as any).__devChannel.build = (window as any).__devLiveConfig?.build;
    try {
      require('./main').default(plugin, internal);
    } catch (e) {
      (window as any).__devChannel.failed = String(e);
      throw e;                    // the shell records "Could not initialize plugin"
    }

    return;
  }

  // The stable bundle.
  if (want === 'live') {
    mountChannelPill('waiting');                     // plain DOM, no Vue: works even if the live bundle is broken
    if (!signedIn()) {
      whenLoggedIn(watchLiveOrFallBack);             // the live bundle comes after sign-in (rule 3)
      return;
    }
    if (liveScriptPending()) {                       // <script id="dev-extension-live-1.0.0"> is on the page, or already ran
      watchLiveOrFallBack();                         // see 6.4
      return;
    }
    noteFallback('the live build is not running');   // no live UIPlugin, or its script already failed
  }
  if (claimPage('stable')) {
    require('./main').default(plugin, internal);
  }
}
```

**Installers and reconcilers do nothing in a live build.** The list is longer than the plan's, and C4's static test of write sites
already names every one: its `install` and `reconciler` kinds. That is `installDevResources` (dev-api, external-services-api,
ui-aggregator-api and its APIService, github-browser, the default App and the tool Apps), `ensureAgent`, `ensureAppsPlusCrds`,
`ensureCertControllers`, and the Rancher reconcilers step 11 left in the browser (`reconcileUnrendered`, `rerenderIfStale`,
`stampRendered`, `releaseTerminating`). A test extends that site list: every `install` and `reconciler` site is unreachable when
`CHANNEL === 'live'`. Everything else a page writes (a token claim, presence, preferences, stages) goes on as in any tab, on shared data.

**Why sessionStorage:** it is per tab and survives a reload, which is exactly "this tab is live". A new tab opens stable unless its link
carries `?dev-channel=live`. localStorage would flip every tab.

### 6.4 The escape hatch and the fallback

**Status: As planned**, with rule 3's sign-in path.

**The pill** is mounted by the *stable* bundle's gate in live tabs, as plain DOM in the bottom-left corner: `LIVE #44 · 12 s ago · Stable ↩`.
- It sits outside the live bundle on purpose: if the agent breaks the drawer, the way back still works.
- It reads `/live` once on load and on `visibilitychange`, and runs no timers while hidden.

**`watchLiveOrFallBack`** checks every 250 ms, for at most 20 s after sign-in:
- `window.__devChannel.active === 'live'` and not `failed`: done.
- `failed`, the live script's `error` event, or the 20 s timeout: write `sessionStorage['dev.channel.fallback'] = reason` and `location.reload()`.
  - On that reload the gate sees the fallback note, initialises **stable**, and the pill says `live #44 failed to start: <reason> · Retry live`.
- The timer starts only once signed in (`whenLoggedIn`). Before sign-in the live plugin is either not listed or its entry answers 401,
  and after a local login the shell loads it then (§4).

**Last resorts:** `?dev-channel=stable`, then Rancher's `?safemode`.

### 6.5 New builds reaching a live tab

**Status: Changed** (the push road; decision 6).

- Every dev-api process follows the tool's `/events` over one connection, as each already follows external-services-api's stream, so each
  pushes to the pages on its own hub. It publishes the versioned `/live` record with `hubPublish`; `/live` joins `WATCHABLE` with a floor.
- Pages receive it through `streams/hub/proxy` (C5) like every other topic: no aggregator change.
- A live tab shows `#45 ready · reload`. **It never reloads by itself** (decision 6).
- A tab under measurement is protected by `POST /hold` (§10).

### 6.6 Rejected for the switch

**Status: As planned.**

| Option | Why not |
|---|---|
| Patch the one `dev-extension` UIPlugin to the live build | Global, not per tab. Day-to-day tabs would get every half-made build. |
| Developer Load (not persisted) from the live tab | Loads on top of an already-initialised stable bundle: the same product and routes twice. Lost on reload. |
| A service worker rewriting `/v1/uiplugins` | Scoping it to `/` needs `Service-Worker-Allowed` on Rancher's origin. A broken worker would capture every tab of Rancher and outlive reloads. |
| Studio's whole-dashboard dev server with HMR | About 2 GB always on, not the real Rancher, and HTML through the apiserver proxy gets rewritten (README "Share links"). Possibly a later "HMR mode"; not needed for the loop. |
| A stable-side loader that fetches the live bundle by synchronous XHR and evals it | It would spare stable tabs the download. Kept for later (Phase 8): it needs eval allowed under Rancher's CSP and a sync XHR on the main thread. The served wrapper already spares them everything but the download. |

---

## 7. Backend changes

### 7.1 Principles

**Status: Changed.** Steps 10, 12 and 13 changed what "a twin does no background work" and "data is shared" have to mean.

- **A twin beside the stable one, never in place of it.** Names carry `-live`, and the stable objects are never written by anything
  live. **A twin never carries `app: dev-api`**: the dev-api Service selects that label, so a twin carrying it would take stable traffic.
- **Live code reaches the cluster through the shared disk, not a ConfigMap.** dev-api now ships gzipped behind a loader (318,793 bytes of
  the 900,000 the PUT allows), so the 1 MiB limit is further away than it was; a ConfigMap still brings the kubelet's sync delay of up
  to a minute and a pod roll.
- **Immutable code directories.** Each live build is `/workspaces/.live/<piece>/<n>/`. A process is started with the *resolved*
  directory, never a moving symlink, so a pointer flip never strands a running process's lazy imports (the 0.3.778 seed-swap bug).
- **Hot swap with last-good:** start the new copy beside the old, health-check it, switch traffic, stop the old. If the new one fails,
  keep the old and say why.
- **Live does no background work of its own.** `DEV_API_ROLE=live` means:
  - **The Lease keeper never starts** (`holderLeaseClock` is not scheduled, and the SIGTERM path does not touch the Lease). `auto.holder`
    therefore stays false, and every holder-only loop and write is off by code that already exists. This matters more than it did: a
    twin running the keeper could take the Lease in the second a stable roll lets it go, and then every write in the cluster would be made
    by live code.
  - **None of the every-process loops:** housekeeping's sweep, `restIdle` (which would close the person's idle conversations under live
    code), `reconcileTeardown`, `reconcileWorkspaces` and `reapTools`. Setups and removals are holder-only since step 12, so they are off already.
  - **What runs:** the informer (eight watches, reads only; step 10 found them cheap) and the read-side followers (`followAgents` against
    *its* agents-api, `followGithub`), so pushes to the live tab work.
  - A test enumerates every timer started in `server.listen` (about thirty) and every `auto.holder` site, so a new loop cannot slip past the gate.
- **Writes go where step 12 sends them.** A process without the Lease passes every write but a conversation's typing, keys, thinking and
  image (and Jira's pass-through) to the holder, which runs **stable** code. That keeps the one writer step 12 bought, and it means a
  changed write route cannot be tried live by default. The design:
  - routes the live tree has and the holder lacks are served by the twin (the holder would only 404 them);
  - routes whose handlers changed are served by the twin only when the owner names them at the switch; the Live panel lists them, since
    each is a second writer for its state while the experiment runs (**open decision B**).
- **The holder must believe a twin's forwarded writes.** `holderPeerAt` believes `x-dev-api-from` only from a pod labelled `app=dev-api`.
  From any other pod the holder's `callerOf` reads the passing pod's namespace, `dev-system`, as a workspace named `system`. So stable
  dev-api first selects its peers by `app in (dev-api, dev-api-live)` (Phase 6a), which needs no change to its own Deployment.
- **Data is shared, not copied** (decision 7), and the refactor made more of it safe to share. Preferences are written by key (step 13),
  so a live tab and a stable tab cannot undo each other's. The stage store has one writer, and a held stage keeps its basis (step 9).
  Review documents are keyed by repository with an atomic submit (step 14). A format change must still keep the old reader working
  (`<name>.pre-refactor` in refactor-plan.md), and a branch that changes a stored format is ship-only.

### 7.2 dev-api-live (Phase 6b)

**Status: Changed.**

**Objects:** Deployment and Service `dev-system/dev-api-live` (8080), labelled `app: dev-api-live`, running as the **`dev-api`
ServiceAccount**. Decision 3 says live backends run under the stable services' accounts; a pod can only use an account of its own
namespace, which is why the twin lives in dev-system rather than in the experiment's tool namespace. It needs no new RBAC.
- The mounts are dev-api's: the workspaces hostPath read-write, the agent workspace read-only.
- Rendered by dev-api while the slot is held and the owner has switched dev-api to live; deleted with the slot.

**The supervisor** is node, listening on :8080:
- On a change under `pkg/dev-extension/dev-api/` or the shared `pkg/dev-extension/*.mjs` it imports, debounced 1.5 s, it runs:

  ```bash
  node scripts/gen-dev-api.mjs --out /workspaces/.live/dev-api/<n>/server.mjs   # new flag: the plain packed server, before the gzip and the loader
  node --check /workspaces/.live/dev-api/<n>/server.mjs
  ```

  It also runs `tests/dev-api-size.test.mjs` against the output and only warns. That budget is far from biting (318,793 of 900,000);
  the aggregator's is the tight one, and live never changes the aggregator.
- It starts the child on a free port with `PORT`, `DEV_API_ROLE=live`, `AGENTS_API_URL` and `EXT_SERVICES_URL` taken from the slot's
  backend modes (§7.5).
- It health-checks `GET /`, then switches its proxy (HTTP plus WebSocket upgrades, piped as raw bytes after the head) and stops the old child.
- A child that dies within 60 s of the switch: switch back to the previous good one, and record the crash with the last 40 lines of its log.

**Small changes to stable dev-api** (Phase 6a):
- The role gate.
- `EXT_SERVICES_URL` from env; `AGENTS_API_URL` already is.
- `holderPeerAt` selecting `app in (dev-api, dev-api-live)`.
- The agents-api supervision parameterised by `AGENTS_API_PORT`, `AGENTS_API_SEED` and `AGENTS_API_RUN`, so dev-api-live supervises
  the *live* agents-api the same way, and only that one.

### 7.3 external-services-api-live (Phase 6c, optional)

**Status: Changed.** Step B landed, and external-services-api runs its GitHub loops in every process (it has no lease of its own:
"every process runs them") and writes the store's files on the shared disk.
- So a twin must not run them at all. `EXT_API_ROLE=live` answers requests only, reading the store the stable process writes.
- **Off by default.** Two GitHub clients would double the calls the refactor cut.
- B4c's pinned files (automation-events.mjs and the rest) stay byte for byte until its switch, about 2026-11-22. A branch that touches them waits.
- It holds the tokens, so it runs under `external-services-api`'s own account, as decision 3 has it.

### 7.4 agents-api and the seed (Phase 7)

**Status: As planned**, with the facts read again.

**A sibling process in the same agent pod**, so the pod template is untouched:
- The build makes the flat seed with `node scripts/gen-seed.mjs --out-dir /workspaces/.live/seed/<n>` (a new flag).
- The agent pod sees that directory at `/workspaces/.live/seed/<n>`, because it mounts `/var/lib/rancher/dev-workspaces` at `/workspaces` (read today).
- dev-api-live supervises it with the existing script and env:

  ```bash
  SEED=/workspaces/.live/seed/<n> STATE_API_RUN=/tmp/.state-api-live STATE_API_PORT=8112 \
    sh /workspaces/.live/seed/<n>/state-api.sh restart
  ```

- A new Service `dev-agents/agents-api-live` selects `app: agent` on target port 8112, the way `agents-api` targets 8111 without
  declaring a containerPort (read today). No pod roll, no conversation ended.
- **Last-good:** dev-api-live keeps the previous `<n>`. A sibling that does not answer `/healthz` within 15 s, or crash-loops under its
  supervisor three times, is restarted on the previous seed directory.

**What is NOT live-swappable, and why** (these change only by shipping):
- `boot.sh`, `terminal-tools.sh` and `tmux.conf`: the pod template hash (`agentBootVersion()`).
- `shell.sh`, `claude-session.sh`, `chat-hook.mjs` and `sessions.sh` *as panes run them*. Panes call them by absolute `/seed/...` paths,
  and `sessions.sh` re-execs `/seed/sessions.sh` when run as root (memory `dev-extension-agent-seed-is-a-mirror`). The Live panel says so
  when the branch touches them.
- Hook doorbells. `chat-hook.mjs` rings the stable agents-api only, so the live one sees turns on its own tick, 5 s rather than 2 s,
  since every tick runs `sessions.sh states-all`.
- **New:** a change to `render-core.mjs` (only the holder renders, so it takes effect on ship, and a `RENDER_VERSION` bump then renders every
  Installation once); anything in `ui-aggregator-api/` (the cluster's trust base, and an APIService that must never point at a stopped
  process); and B4c's pinned files.

**The live agents-api works on the person's real conversations.** Typing, rename and end through the live UI go through live code. The
Live panel says so, and the agent's verification uses scratch conversations only (§10).

**The workspace seed** (skills, rules, CLAUDE.md, layout.mjs in ai-skills-priv) is already live without a release.

### 7.5 How a live UI talks to live backends while stable keeps stable

**Status: Changed.** The aggregator is the page's road now, and that settles the design.

- **While every backend is stable** (Phases 1-5), a live tab takes exactly the roads a stable tab takes: writes through
  `devapis/<area>/proxy`, streams through `streams/<kind>/proxy`, the two big reads through the aggregator's resources, and Kubernetes
  writes as the person. Nothing about the aggregator changes.
- **When dev-api is live** (Phase 6), the live build takes **the service-proxy road to `dev-api-live`** for every call to dev-api: reads,
  writes and the four streams.
  - That is the road every one of those calls already falls back to (C2-C5), and it carries every ask in the path (0.3.776's lesson,
    which C5 kept for both roads).
  - What it costs: dev-api-live records no caller on those writes (no `by`, no `written-by`). On a one-person cluster with C6 skipped that is acceptable.
  - The aggregator's own Kubernetes writes (a workspace's stop, the five C4b resources) stay on the aggregator, since they are not dev-api's.
- **One place decides.** `DEV_API` (step 21) becomes `devApiBase()`, which a live build reads from `window.__devLiveConfig.backends`, and the
  two road modules take their base and their road from it instead of the literal path. That is what remains of the plan's "one
  service-address module".
- **Dropped: a live APIService group.** C1 found that while an APIService is unavailable the namespace controller finishes no namespace
  deletion on the cluster; a twin scaled to nothing between experiments would be exactly that. The twin would also need the aggregator's
  front-proxy TLS. The service-proxy road needs neither.
- **One acceptance swaps everything** (decision 3). Live backends run under the stable services' accounts; the only gate is the person. An
  agent never binds the slot or flips a piece to live. The owner's switch per piece is the one page write live needs on the aggregator
  (`PUT /live/backends`): about 30 bytes of the 580 left, and a roll of the aggregator (**open decision C**). The owner's **Ship** is the
  acceptance: the UI and every backend changed on the branch reach stable together in one release.
- **The decision is per page load, not per call.** Per-call fallback would split reads from writes between two services. If the live twin
  dies mid-session, the live tab shows "live dev-api stopped: reload to use stable dev-api".
- **dev-api-live picks its own downstreams** from env: `AGENTS_API_URL=http://agents-api-live.dev-agents.svc:8112` when that piece is live.

### 7.6 The traps already found, and how each is avoided

**Status: Changed.** Rows updated, and seven new ones from the refactor and from today's reads.

| Trap (memory or step) | How the live design avoids it |
|---|---|
| Rancher's proxy refuses a PUT body over 1 MiB, and a failed write left dev-api on old source | dev-api ships gzipped since 0.3.787 (318,793 of 900,000). Live code never travels in a ConfigMap PUT anyway. |
| A WebSocket upgrade through the service proxy loses its query string | Every live route (status, log, hold, socket) takes its parameters in the path. The page's sockets already do on both roads (C5). |
| A seed swap strands lazy imports (kubelet `..data` flip) | Immutable `<n>` directories, started by resolved path; no ConfigMap mount for live code. |
| Two writers (step 12 made one) | A twin never runs the Lease keeper and starts none of the every-process loops; its writes go to the holder unless named (decision B). A test enumerates the timers and the holder sites. |
| **A twin carrying `app: dev-api`** | The Service would send stable traffic to live code. Twins are `app: <name>-live`. |
| **A twin's forwarded writes read as from workspace "system"** | `holderPeerAt` widened to `app in (dev-api, dev-api-live)` before any twin exists (6a). |
| The agent pod's template hash must not change | Live agents-api is an exec-started sibling plus a Service. No `containerPort`, no env, no mount change. |
| An older tab overwrites a newer release | Done: version labels everywhere (0.3.780, C1's `ensureVersioned`). Live builds still compile every installer and reconciler to nothing, because a branch's version can be higher than stable's. |
| **A broken gate in the branch reaching stable tabs** | The served wrapper (§6.3, rule 2): a stable tab evaluates none of the branch's code. |
| **The shell loads plugins again after a local login** | One bundle per page (§6.3, rule 3). |
| Publishing rolls dev-system pods and kills CDP measurements | The live loop rolls nothing in dev-system. Ship does, so the panel says "a release is rolling dev-system" and `live wait` waits it out. |
| A down aggregated APIService stops every namespace deletion | Now C1's analysis, and the reason the aggregator is its own process. Live adds no APIService at all (§7.5). |
| **The aggregator's budget (580 bytes) and trust base** | No live phase before 6 touches it. The one entry Phase 6 may need is argued there. |
| A second dev server OOM-kills the workspace pod | The build is its own tool pod, never in the workspace pod, and it installs nothing. The workspace pod still runs nothing (`sleep infinity`). |
| **0.3.798: 1629 node tests passed, and every PR view was broken in Chrome** | Every phase's live check first shows the positive case, in Chrome, on a view that has content (§14). Page code that differs between node and Chrome gets a Chrome rig, as `tests/step14-page-rig.mjs` does. |

---

## 8. Promote: push, then auto-update once the build is complete

**Status: Changed** in its pieces (the trigger, where the Job runs, how it gets git credentials, what is verified). The shape stands.

**The trigger.** The owner's **Ship** in the Live tab sends the experiment conversation the `ship` message template, through
`POST /workspaces` (already on the aggregator's allowlist; `MESSAGE_TEMPLATES` gains `ship`). `live ship` from an agent runs the
checklist and never ships (decision 3). The template asks the agent to:
1. rebase on `origin/main`;
2. run every `scripts/gen-*.mjs` (seven today: agent seed, cards, certs, dev-api, ext-api, seed, ui-aggregator-api) and fail if anything was stale;
3. run `node --test pkg/dev-extension/tests` (1629 tests at 0.3.798, the size budgets among them);
4. bump `pkg/dev-extension/package.json` to one patch above max(main's version, the newest in the charts index);
5. commit as the author the owner's rules name for agent commits (memory `dev-extension-commit-author`), with no co-author line, and `git push origin HEAD:main`;
6. tell dev-api: `POST /live/shipped {sha}` from its pod, an agent's route that needs no allowlist entry.

This is today's rule ("a push without a version bump publishes nothing"), kept.

**The release runner** lives in dev-api and runs on the Lease holder only:
- It is kicked by `/live/shipped`. A backstop reads `main`'s head every few minutes through external-services-api (which route serves a branch
  head is to verify).
- When `package.json` on main names a version newer than the charts index, it takes the release lock (`/dev-workspaces/.release/lock.json`)
  and renders Job `dev-release-<v>`. One at a time, ever: two overlapping publishes once installed 0.3.126 over 0.3.127.
- **Where the Job runs: in the experiment workspace's namespace, as its `dev-workspace` account.** Then git's credential helper (B3) answers
  with the owner's token, as it does for that workspace, and no token is written into the Job. The share builder Job is the precedent (a
  `trusted-code` exception in C4b), and dev-api's cluster-wide `edit` already lets it make Jobs there (**open decision D**).
- The Job runs these containers, sharing an emptyDir:
  1. `alpine/git` clones `dev-extension-priv` at the exact sha.
  2. `node:24` (nice 19, the start gate): `yarn install --frozen-lockfile` against `/workspaces/.shared/yarn`; the tests; `yarn build-pkg
     dev-extension`, minified and blocking on errors. The plan's 3 cpu / 4Gi is a guess: the share builder needed 12Gi for a whole dashboard,
     and `build-pkg` took 36 s on the workstation in October. Phase 5b measures it.
  3. `alpine/helm:3.16.3`: `publish-local.sh`'s layout and indexing, minus docker. That script's middle becomes `scripts/release-site.sh`, shared by the workstation and the Job.
  4. `alpine/git`: force-push `charts` as one commit keeping 10 versions, exactly as `publish-local.sh` does.
- The Job's log streams into the `/live` record's `release` field.
- A push to `main` that did not come from an experiment (the workstation) is published from the workstation as today (**open decision E**).

**Install, as the current user** (decisions 5 and 9). No Rancher token is handed over, and dev-api gains no catalog rights. The runner
publishes, then pushes `release.ready` with the version on `/live`; an open admin tab finishes the install with its own session. **This is
new page code**, `install-local.sh`'s loop ported; the page makes no catalog call today:
1. Take the release's `installing` claim: a write of the `dev-system/dev-release` ConfigMap with the resourceVersion it read, through the
   install road (Steve, as the person; installation stays in the browser), so that of two open admin tabs exactly one upgrades. It needs
   no aggregator entry.
2. Wait until `dev-extension-repo`'s `index.yaml` lists the version (the runner has seen it already; the tab reads `release.ready`).
3. Patch the ClusterRepo's `spec.forceUpdate` as the person.
4. POST `/v1/catalog.cattle.io.clusterrepos/dev-extension?action=upgrade` with the tab's own session, with install-local.sh's body.
5. Retry until `uiplugin/dev-extension` reports the version, then record `installed`.
- No admin tab open: the release waits at `needs: an admin page`, and the next admin page load finishes it.
- Backend installation stays in the browser as well (decision 9): the Job builds and publishes and installs nothing.

**The backends** roll the way they always do: the first page that loads the new bundle runs `installDevResources` and `ensureAgent`, with
version labels and "never roll on a failed write".
- The runner pushes `release.installed` to every tab: "0.3.803 installed: reload". The live tab also gets "your change is in stable" when
  the release contains the live branch's commits (`git merge-base --is-ancestor`, done in the Job).
- The runner then **verifies** that each piece really took the release:
  - the `dev-api`, `external-services-api` and `ui-aggregator-api` ConfigMaps' `dev.rancher.io/version` = v;
  - dev-api's `GET /` names v (a field Phase 5a adds; it answers `{"api":"ok"}` today), and the aggregator's `/status.release` is v;
  - agents-api's `X-State-Seed` matches the release's seed, whose fingerprint the Job writes into `release.json`.
- It records each check in the release record. That is the "don't trust the pod restart alone" lesson.

```mermaid
flowchart TD
  S["owner's Ship: the agent pushes main (version bump), then /live/shipped"] --> W["dev-api's runner (Lease holder)"]
  W --> J["Job dev-release-v in dev-&lt;ws&gt;: clone, test, build-pkg, chart, push charts"]
  J -->|fails| JF["nothing published; Live tab shows the log; stable untouched"]
  J --> R["dev-extension-repo serves v (about 15 s)"]
  R --> I["an admin tab: claim, forceUpdate, ?action=upgrade as the person"]
  I -->|no admin tab| NT["needs: an admin page; the next admin load completes it"]
  I --> U["UIPlugin dev-extension = v"]
  U --> B["first page load: installers roll dev-api, ext-api, ui-aggregator-api, agent seed"]
  B --> V{"labels = v, dev-api and the aggregator say v, seed matches, within 10 min?"}
  V -->|yes| D["done; tabs told to reload; live tab offered stable"]
  V -->|no| RB["pin = last good; UIPlugin back to last good; dev-api restores its own source"]
```

---

## 9. Failure handling: the last good build everywhere

**Status: As planned**, with ui-aggregator-api added and the pin's readers widened.

| Piece | What "good" means | Kept where | Automatic fallback | Where the reason shows |
|---|---|---|---|---|
| Live UI build | webpack clean, entry parses, defines its global | `.live/builds/<n>`, `current.json` | A failed build never moves `current`. A bundle that fails at init makes the tab reload onto stable (6.4). | Live tab header, pill, `live` |
| Live dev-api / ext-api | `node --check`, `GET /` 200, alive for 60 s | `.live/dev-api/<n>` | The supervisor keeps or reverts to the previous child | `/live.backends[x]` with log tail |
| Live agents-api | `/healthz` within 15 s, no crash loop | `.live/seed/<n>` | Restarted on the previous `<n>` by dev-api-live | Same |
| The build tool | Pod Ready | The tool's Deployment | A pod down means the live script fails, the tab falls back to stable, and the pill offers "Start live" | Pill |
| Release build | Tests and build-pkg pass | charts keeps 10 versions | Nothing is published | Ship tab, with the Job log |
| Release install | UIPlugin flips within 5 min | Previous version still in charts | Retried 6× (install-local's loop), then reported | Ship tab |
| Released backends | Every label = v, and each service answers its health route within 10 min | Previous source | **Pin rollback**, below | Ship tab and a growl in every tab |
| ui-aggregator-api | Its new pod Ready (`/readyz`) | The old pod: `RollingUpdate` with `maxUnavailable: 0` leaves it serving, and the APIService stays Available | The pin covers its source like the others | Ship tab |

**The pin rollback** (Phase 5a prepares it, 5c uses it):
- A ConfigMap `dev-system/dev-release` holds `{pin: '0.3.802', reason, at}`. Every installer that orders by version reads it beside its
  existing slim read: `ensureSourceConfigMap` (dev-api, external-services-api, ui-aggregator-api), `ensureCurrent` (the agent seed and
  Deployment) and `ensureVersioned` (roles, Services, the APIService). **While a pin is set, only a tab whose `OUR_VERSION` equals the pin
  writes**, and it may overwrite a *later* stamp. Every other tab writes nothing, including the broken release's own tabs.
- Without a pin, rollback could not happen at all: the version rule blocks an older bundle from restoring older source. Today's only path
  is the refactor plan's "rebuild the old tree as the next version", which takes minutes.
- **When a check fails, the runner:** writes the pin; upgrades the UIPlugin back to the pinned version (about 10 s, artifacts already in
  charts); pushes "rolled back to 0.3.802: <reason>".
- **The dev-api that is still serving** has the old code in memory, but its mounted `/seed` keys have already been swapped by the kubelet.
  So dev-api **copies its ConfigMap's keys (the loader, `server.mjs.gz.b64`, the seed) to `/dev-workspaces/.release/<version>/` when it
  starts**, and when the pin names its version and its successor never became Ready, it writes that copy back from inside, with no proxy
  limit.
- **Clearing the pin:** the next successful release clears it, or the owner does from the Ship tab.

---

## 10. Making the agents aware

**Status: Changed** (decision 3 trims `bin/live`; layout.mjs was read).

**In a dev-extension workspace** (the experiment):
- **`bin/live`**, written by `layout.mjs` in ai-skills-priv beside `bin/tools`, only when the workspace's repo is `codyrancher/dev-extension-priv`.
  It calls dev-api's `/live` routes through `$CLAUDE_HARNESS_API`. An agent reads and waits; it never binds, switches or ships (decision 3):

  ```
  live                    slot, build #, state, serving #, backends, release
  live wait               block until a build that started after now finishes; print ok or the first errors
  live log [n]            last n lines of the build (or of a backend: live log dev-api)
  live url                the entry, and a live-tab URL for the page you name
  live hold [min]         keep serving this build while you measure (default 10, max 30)
  live ship               the ship checklist only: what is missing; the owner's Ship is what ships
  ```

  `tools` already shows the slot, and `tools start extension-live` from a workspace is refused (§6.1).
- **`.claude/rules/live.md`**, also from ai-skills-priv, covers what is live and what is ship-only (§7.4), that `live wait` comes before
  any check, that the person's own tab is never touched, and the verification steps below.
- **`pkg/dev-extension/CLAUDE.md` is rewritten** (Phase 0) for the workspace reality: where things are, the seven generators, the tests,
  the four size budgets, the Lease and write forwarding, the aggregator as trust base, the one-dev-server rule, and "never run
  publish-local.sh or install-local.sh from a workspace; ship is the owner's".
- **What layout.mjs does, read today** (ai-skills-priv `3e858310`; the old appendix item 9 is answered):
  - It writes `CLAUDE.md` only at the tree's root (`/workspaces/<ws>/CLAUDE.md`), so the repo's own `pkg/dev-extension/CLAUDE.md` is untouched.
  - It removes and rewrites `.claude/skills` and `.claude/rules`, and writes `.claude/settings.json`, **in the checkout as well as the root**.
    dev-extension-priv tracks no `.claude/` and does not ignore it, so the seed would show as untracked files an agent's `git add -A`
    could commit. Phase 0 adds `.claude/` to the repo's `.gitignore`.
  - It lays out the `rancher-dashboard` root for every repository (`DEV_AI_SKILLS_ROOT`), and `withWorkspaceSection` writes
    rancher/dashboard links. So the tree-root CLAUDE.md of a dev-extension-priv workspace talks about rancher/dashboard, and the package's
    own CLAUDE.md is what corrects it. A per-repository root in ai-skills-priv is the cleaner fix, later.
- **dev-api's OpenAPI document** gains the `/live*` operations, so an agent can read them rather than guess.

**In the drawer** (agent pod conversations, no workspace):
- `session-claude.md` gets a short "Changing the Dev extension itself" section: don't edit from here; read `/live` to see the slot, and
  continue an experiment through its workspace conversation.
- That keeps the edits in a workspace pod with namespace-limited rights, where every other agent already works (memory `dev-extension-one-pod-conversations`).

**How an agent verifies its change** (the CDP patterns in use today, and step 14's lesson):
1. `node --test pkg/dev-extension/tests/<the affected>.test.mjs` in the workspace pod. Cheap, no webpack. It is not the check: 0.3.798 passed 1629 of them.
2. `live wait`, then `live hold 10`.
3. `node $WS/bin/browser.mjs --new-tab "<rancher>/dashboard/c/local/dev/...?dev-channel=live"`.
   - sessionStorage is per tab, so only that tab is live, even though the shared browser's cookies are everyone's.
   - Install the probe with `Page.addScriptToEvaluateOnNewDocument`, or wait about 40 s before the first evaluate: the dashboard's boot blocks the main thread.
4. Assert `window.__devChannel.active === 'live'` and `.build === <n>` first. A `1+1` check alone does not prove the page is on the build.
5. **Show the positive case first:** the changed view drawing real content (rows, a finding, a reply), not a view that is empty either way.
   Then check, screenshot, read the axtree. Rules from memory:
   - select by `data-key`, never by position;
   - the drawer keeps hidden tabs mounted, so target the visible one;
   - never `Emulation.setDeviceMetricsOverride`;
   - give every fetch an `AbortSignal.timeout`;
   - use scratch workspaces and conversations for anything that writes;
   - the thinking toggle is shared, so read it first and restore it.
6. For backend pieces: `curl http://dev-api-live.dev-system:8080/...` from the workspace pod, plus `GET /system/calls`.
7. Close the tab, `live hold 0`, and report the build number checked.

---

## 11. The Live panel

**Status: As planned**, with decision 6 (no auto-reload switch), decision 3 (the backend switches and Ship are the owner's), and Start/Stop as the tool routes.

**Where it lives:**
- **A pinned first tab, "Live", in the global drawer** (`components/AgentPanel.vue`, in its `ConversationTabbed`). It is not closable and
  carries a status dot: grey off, blue building, green ok, amber failed but serving last good, red not serving.
- It is in **both** bundles, so the owner can ask and watch from a stable tab.
- The phone list (`GlobalConversations.vue`) gets a "Live" row that opens the same view.
- **Admin-only** (decision 5): the Live tab, the pill, **Open live tab**, **Ship** and the install hand-off show only for `isAdminUser`, like
  the drawer. A non-admin's tabs load the live UIPlugin's wrapper and nothing else (decision 10).

**What it shows:**

```
● Live  #44 ok · 8.1 s · 12 s ago   This tab: [Stable|Live]   [Open live tab]
lte-dx-chat-pills · live/chat-pills · 3 ahead of main · main moved 2 since       [Stop]
UI live #44 │ dev-api [stable|live #12 ok] │ ext-api [stable] │ agents-api [stable] │ seed: ship only
┌ Ask ─────────────────────────────────────────────────────────┐ context: /dev/c/_/focus · #44
│ Make the pills collapse when there are more than five        │ [Send]
└──────────────────────────────────────────────────────────────┘
<the experiment conversation: chat view, PodTerminal behind the toggle as everywhere else>
[Build log] [Changes] [Ship]
```

- **Start / Stop** are `POST` and `DELETE /tools/<ws>/extension-live`, already forwarded by the aggregator.
- **Ask** sends to the experiment's conversation (`POST /conversations/{id}/type`), with a context line: the current route, this tab's channel and build.
- **Build log:** `live log`, with the first error highlighted.
- **Changes:** the branch's diff against `origin/main`, drawn with the PR tab's diff components (`components/pr/diff.ts`). A banner appears
  when files under `dev-api/`, `ext-api/` or `seed/` changed but that piece is set to stable, and when the branch touches a ship-only file (§7.4).
- **Ship:** a checklist (generators fresh, tests, size budgets, version bump, rebased), then the steps of §8 live, then the rollback reason if any.

**Pushed, not polled.** The panel subscribes to `/live` on dev-api's hub. A hidden tab does no timed work, following the refactor's rule 8.

---

## 12. Staying inside this cluster's limits

**Status: Changed** (the numbers, the slot as a tool cap, the idle stop).

**The facts, read on the evening of 2026-11-15 (02:32Z on the 16th):** one node, 12 cores, 62.1 GiB, a 110-pod ceiling. 52 pods running (31 `lte-` workspaces at
512Mi each, 7 in dev-system, the agent pod), 1.6 cores and 17.7 GiB in use, 44.4 GiB available, no tool up. The usual killer is CPU
starvation from many webpacks rebuilding together (k3s lease renewal fails), not memory; a second webpack in a workspace pod OOM-killed it.
The owner capped dev servers at three; the live build has its own slot outside them (decision 2).

| Consumer | Budget | How it is held to it |
|---|---|---|
| `extension-live` watch build | Requests 500m / 1.5Gi, limits 2 cpu / 3Gi (to be measured in Phase 1: a library build of one package, not a dashboard; the dev-server tool asks 250m / 1Gi and may use 2 cpu / 6Gi) | nice 15 + ionice idle, the load gate, `aggregateTimeout` 1.5 s, node_modules not watched (inotify) |
| The release Job | Limits to be measured (Phase 5b), nice 19 | One at a time. It shares the `extension-live` slot: the runner pauses the watch (SIGSTOP the webpack child) for the release's minutes. |
| The webpack cap | `TOOL_LIMITS`: `dev-server: 3`, `extension-live: 1` | At most four leased webpacks. The share builder Job (4 cpu, 12Gi) is outside any cap, so five can run at once; the load gate (1.5 × cores) still holds every build back, and the Live tab shows "waiting for the load gate" rather than a slot refusal. |
| dev-api-live (+ ext-api-live) | About 300 MB each, plus eight informer watches | Leased with the slot, off unless switched |
| agents-api on 8112 | About 100 MB, plus `sessions.sh states-all` every 5 s | Off unless switched. It stops after 30 min with no live tab. |
| Disk | About 20 MB × 10 builds, plus the seed and dev-api dirs, under 300 MB (164 GiB free) | Swept by the tool and the release runner |
| Stable tabs | Download the live entry while the slot is up: once per new build, a 304 otherwise; evaluate none of it (the wrapper) | The UIPlugin exists only while the slot is up. Phase 8's stub loader would reduce this to about 2 KB. |

**One live slot, cluster-wide** (decision 8): `TOOL_LIMITS['extension-live'] = 1`, so a second experiment is refused with the name of the
one holding it, and waits or replaces it. The experiment workspace itself stays `sleep infinity`. **The plan's exemption from the
45-minute idle stop is not needed:** since step 11 dev-api's idle stop applies only to non-`lte` workspaces, so an `lte-` experiment is
never stopped for idleness. The slot's lifetime is the tool's lease.

---

## 13. How it fits the refactor partition

**Status: Changed.** B and C are built, so nothing waits on them.

It adds no parallel stack. Each part goes to the service that already owns that kind of thing:

| Service | Its part in live dev |
|---|---|
| **dev-api** (Kubernetes layer, event source, Lease holder) | The `/live` record (rev'd, pushed on the hub); the `extension-live` tool (rendered, leased, swept with the other tools), the live UIPlugin and the twins; following the tool's events; the release runner on the holder (the install is an admin tab's, decision 5); verification and pin rollback |
| **ui-aggregator-api** (C1-C5) | Nothing new before Phase 6. Start and Stop ride its `tools` entries and Ship its `workspaces` entry. A live dev-api is reached around it (§7.5), and the backend switch may cost one allowlist entry (decision C). Never live-swapped. |
| **agents-api** | Nothing new for Phases 0-6: the experiment's conversation is an ordinary workspace conversation. Phase 7 runs a second instance, not new code. |
| **external-services-api** (B) | Git credentials for the release Job through its helper (B3), a backstop read of `main`'s head, and later an answer-only twin after B4c's switch |
| **The page** | Still installs the stable services and the tool Apps (the partition's rule), and finishes each release's catalog upgrade as the person (decision 5, new code). It gains the gate, the pill and the Live tab. Live builds install nothing. |

**Sequencing with the refactor:** every planned refactor step is done (21 verified on 0.3.802). The one date that matters is B4c's switch
(about 2026-11-22), before an ext-api twin.

---

## 14. Phases

**Status: Rewritten** into the order to implement now: the smallest safe releasable steps first, each released and verified live before
the next, as in refactor-plan.md.

**The rules every phase's check follows**, because of 0.3.798: 1629 node tests passed while every pull request view was broken in Chrome,
and the first live check looked at a view that showed nothing either way.
- The check first shows the **positive case**: a view drawing real content, the changed thing visibly there. Only then the negatives.
- It runs **in Chrome**, in a visible tab, after the dev-system pods have settled; page code whose behaviour can differ between node and
  Chrome gets a Chrome rig before release, as `tests/step14-page-rig.mjs` does.
- Anything that writes uses a scratch workspace and a scratch conversation, never the owner's own.

| Phase | What | Release | Cluster objects |
|---|---|---|---|
| **0** | The experiment workspace works, and its agent is told the truth (CLAUDE.md, `.gitignore`) | No | A throwaway workspace only |
| **1** | The build slot: `extension-live` tool, `/live` record, `bin/live`; reaches no tab | Yes | App `lte-extension-live`; per start a tool namespace, ConfigMap, Deployment, Service |
| **2** | The entry gate (stable half, one bundle per page), installers silent in live builds | Yes | None |
| **3** | The live UIPlugin, the wrapper, the pill and Open live tab: the loop works | Yes | UIPlugin `dev-extension-live`; Role and RoleBinding in `cattle-ui-plugin-system` (or decision A) |
| **3b** | The pill's offer asked once the shell's store is ready; live dev in the Dev dropdown (start, follow, switch, stop) | Yes | None new |
| **4** | The Live tab in the drawer, the reload prompt | Yes | None |
| **5a** | Rollback prepared: the pin, dev-api's own copy, dev-api saying its release | Yes | ConfigMap `dev-system/dev-release` (only when pinned) |
| **5b** | The release runner and Job: publish in the cluster | Yes | Job `dev-release-<v>` in `dev-<ws>` |
| **5c** | The install hand-off, verification, automatic pin rollback | Yes | None new |
| **6a** | Stable dev-api ready for a twin (role gate, env, peers, `--out`) | Yes | None |
| **6b** | dev-api-live, and the live build's road to it | Yes | Deployment and Service `dev-system/dev-api-live`; maybe one aggregator entry (decision C) |
| **6c** | external-services-api-live, answer-only (optional, after B4c's switch) | Yes | Deployment and Service `dev-system/external-services-api-live` |
| **7** | The agents-api sibling on 8112 | Yes | Service `dev-agents/agents-api-live` |
| **8** | Later: element picker, in-place swap, the stub loader, per-tab build pins, an HMR mode | Varies | Varies |

**The smallest useful slice is Phases 0-3:** ask in the experiment's conversation, a build in seconds, flip one tab, try, flip back,
while every other tab stays stable. It takes three ordinary releases published with today's `publish-local.sh`. Phases 1 and 2 do not
depend on each other; 1 goes first because it reaches no tab and measures the biggest unknowns (build time, memory, chunk names, the
public path) before any tab depends on them. Ship stays the workstation flow until Phase 5.

### Phase 0: the experiment workspace, and the truth for its agent

- **Changes:** `pkg/dev-extension/CLAUDE.md` rewritten (§10); `.claude/` added to the repo's `.gitignore`. Both are read from the checkout, so
  no release. Committed to `main`, which every new workspace clones.
- **Verified live, positive first:** make a throwaway `lte-dx-p0-check` on `codyrancher/dev-extension-priv` from the Create Workspace dialog,
  with no message.
  - Its Installation carries `dev.rancher.io/repo=codyrancher__dev-extension-priv` and `dev.rancher.io/kind=other`, and `GET /workspaces/for`
    finds it. Its setup reaches ready.
  - `/workspaces/lte-dx-p0-check/dashboard/node_modules/.bin/vue-cli-service` exists: the condition Phase 1's build waits on.
  - A scratch conversation asked "how do you check a change to dev-api here?" answers with `node --test`, the budgets and "never
    publish-local.sh", not with "a dev server is watching /app".
  - Then the negative: `git status --porcelain` in its checkout is empty, with no `.claude/`.
  - Delete it: the answer's `tokens` shows its Rancher token deleted (step 21), and its namespace is gone in 45 s.
- **What could break:** nothing of the owner's. **Rollback:** revert the commit.

#### Phase 0, as built (2026-11-15; committed on `mine-step`, not pushed, not live-checked yet)

- **`pkg/dev-extension/CLAUDE.md`** is rewritten for an agent in an `lte-` checkout of dev-extension-priv, in 138 lines: where it is (the
  checkout is `/workspaces/<ws>/dashboard` for every repository, the pod runs nothing, the tree root's CLAUDE.md is layout.mjs's
  rancher/dashboard text and this file overrides it about this repository); where things are (the page, dev-api with the Lease and write
  forwarding, ui-aggregator-api as the trust base, external-services-api, the agent seed, the generated files, `docs/`); the seven generators,
  `--check`, and the inlining rules (unique top-level names, no `import { a as b }`, only `node:` imports left); how to test (1,669 tests,
  the budgets: dev-api 900,000 as sent and 3,000,000 unpacked, ui-aggregator-api 92,000, external-services-api 350,000, and the OpenAPI and
  allowlist tests); that page code runs in Chrome (step 14's lesson, never a host function as a property); the rules (no publish-local.sh
  or install-local.sh from a workspace, never the public repository, the three hashed seed files, no new `containerPort`, comments that
  say why, no webpack in the workspace pod, B4c's pinned files, scratch objects for writes); and live dev as coming, not present. Every
  path and command in it was checked against `cf39dac2`. No test reads it, so nothing pins it; the suite is 1,669 of 1,669 as before.
- **`.gitignore`** names `.claude/`, with a comment saying why.
- **The live check** is `scratchpad/mob/livep0.mjs` (`--read-only`, `--exec`, `--keep`, `--setup-minutes`), written and not yet run.
- **Found while building it, read-only** (code at `cf39dac2`, GETs on the cluster):
  1. **A private repository cannot be cloned by an `lte-` workspace today, so this check will most likely stop at the setup's `pod`
     step.** The `lte-workspace` App's init clones any repository that is not `*/dashboard` with `git ls-remote` and `git fetch --depth 1`
     over anonymous HTTPS (lte.ts, LTE_SCRIPT; the live App's templates say the same and mention no credential). The git credential helper
     (B3) is laid out by `prepare`, which runs only after the `pod` step has waited for that clone, and no workspace namespace has the
     `dev-secrets` Secret the App's `envFrom` names. dev-extension-priv is private, so git fails with "could not read Username". The
     container does not stop: every step of its init is one `&&`/`||` list, where `set -e` does not apply (checked with dash), so it runs
     on past the clone and sleeps on an empty `git init`, Running and never Ready. dev-api's `pod` step then waits 20 minutes an attempt.
     The `.git` it leaves also skips the clone on any later start, so the workspace has to be deleted with its tree. None of the 35
     workspace Installations is of a private repository (31 rancher/dashboard, one each of harvester-ui-extension and longhorn-ui-extension,
     two previews). The fix is page code and so a release, outside Phase 0: for example the init leaving a repository with no store to
     `prepare`, which clones after laying out the helper. livep0.mjs reads the pod's log while it is not Ready, says so, and goes on to the
     delete. **Fixed by Phase 0b (below), with no change to the App.**
  2. **`GET /workspaces/for` cannot find a workspace of kind `other`.** It needs exactly one of `pr`, `issue` or `bug` and answers 400 to
     `?repo=` alone. A workspace on this repository is found by the Installations' label selector
     `dev.rancher.io/repo=codyrancher__dev-extension-priv`, or by /registrar's `repo` and `identity`, which is what livep0.mjs checks.
  3. **The Create Workspace dialog has no repository field.** It sends `{ name, app, title: '', rancherUrl, role }` (rancherUrl only when a
     Rancher is starred) through CreateWorkspaceModal.vue, api.ts `createWorkspace` and `requestWorkspace`, so a workspace on another
     repository cannot be made from it. livep0.mjs sends that body with `repo` added, through `devapis/workspaces/proxy` as the dialog's
     write goes: `lte-dx-p0-check`, `lte-workspace`, role `other`.
  4. **Where the checkout and its dependencies are.** `/workspaces/<ws>/dashboard` for every repository (lte.ts, workspace-provision.mjs
     `checkoutScript`, agents-api's `paneWorkdir`, branch-state.mjs). Its `node_modules` is its own, hard-linked with
     `/workspaces/.shared/template/<first 12 of sha1(yarn.lock)>/node_modules`, and the readiness probe is `.install-done` in the checkout.
     `node_modules/.bin/vue-cli-service` comes from @rancher/shell 3.0.11's `@vue/cli-service` 5.0.8, so the path Phase 1 waits on is right.
  5. **`.claude/` is already excluded in a prepared checkout.** `checkoutScript` writes `.claude/` (and `.mcp.json`, `.vscode/`,
     `.install-done`, `.claude.json`) into `.git/info/exclude`, so §10's untracked seed files appear only before a `prepare`. The
     `.gitignore` line still covers a checkout `prepare` has not reached and a clone made by hand, and it travels with the repository.
  6. **No read-only route returns a checkout's file.** dev-api serves `<ws>/artifacts` only, and agents-api's `/conversations/read` gives
     the checkout's file list (`what=files`) and a command's file. So the CLAUDE.md text in the checkout and `git status --porcelain` are
     livep0's optional `--exec`: one read-only exec as uid 1000 with `GIT_OPTIONAL_LOCKS=0`. Without it, the file list and the scratch
     conversation's answer are the evidence.
  7. **claude reads a subdirectory's CLAUDE.md only when it reads files there.** A conversation starts at the checkout's root, where this
     repository has no CLAUDE.md, under the tree root's rancher/dashboard one. The scratch conversation sees the package's guidance once it
     reads anything under `pkg/dev-extension/`. If its answer comes from the dashboard text instead, the fix is §10's per-repository root
     in ai-skills-priv, or a root CLAUDE.md here that imports the package's (`@pkg/dev-extension/CLAUDE.md`). **Phase 0b adds that root
     CLAUDE.md.**

#### Phase 0b, as built (2026-11-15; committed on `mine-step`, not pushed, not released, not live-checked yet)

A dev-api release: dev-api clones nothing itself, but it writes what the workspace App's own clone needs before that clone runs.

- **The design, with no change to the App.** Changing the `lte-workspace` App's init would re-render every Installation of it (step 11)
  and restart all 33 workspace pods. Instead `wsMakeInstallation`, before it creates the Installation, has `wsCredentialsEarly` write two
  files into the new tree through dev-api's own mount of the disk (`/dev-workspaces/<ws>`, which the pods see as `/workspaces/<ws>`):
  - `bin/git-credential-dev`: `credentialHelperSource({ service: EXT_SERVICES_URL })` as prepare's heredoc leaves it, mode 0755;
  - `.home/.gitconfig`: `[credential "https://github.com"]` with the cleared helper list and then that helper, mode 0644, the bytes
    prepare's three `git config --global` calls write into a new file (git 2.39.5, node:24's);
  - both owned by uid 1000 (`workspace-credential.mjs`: `credentialEarlyWanted`, `credentialGitconfig`, `credentialEarlyFiles`,
    `credentialLayEarly`).

  The App's init runs git as uid 1000 with `HOME=$WS/.home`, so its `git ls-remote` and `git fetch` call the helper when GitHub answers
  401, and only then: a public repository, and the dashboard store's local fetch, never call it. No token is written anywhere; the helper
  mints one per call, as it does after prepare.
  - **Who gets it:** an Installation labelled for the helper (B3, which is every one dev-api makes) of `lte-workspace` or `rancher-dev`,
    whose pods clone as uid 1000 with that HOME. Not a preview, which builds under `/work/.home`, and not a Rancher.
  - **Only a new tree.** `credentialLayEarly` makes the tree as root at 0700, writes each file new (`wx`), then gives them to uid 1000 with
    prepare's modes, the tree last. Every workspace pod's user is uid 1000 on one shared disk, so nothing another workspace could plant is
    ever written through. A tree that is there already is left to prepare, which writes as the pane's user. A failure removes what it
    made, is logged, and the workspace is made as before Phase 0b. An Installation the apiserver then refuses takes the tree back
    (`removeInside`), so the same name asked again starts clean.
  - **Prepare afterwards** is unchanged, and idempotent over it: `mv` replaces the helper and the config section is unset and written
    again. With the seed's `core.hooksPath` written between (layout.mjs), the result is byte for byte what prepare leaves on a tree it
    laid out alone, however often it runs. `wsCredentialHelper` already reads the helper in the tree as "has the helper", as the label says.
- **The helper retries its mint** (`credentialHelperMain`): a 403, 429 or 5xx from the apiserver, or no answer, is asked again twice, 1 s
  and then 2 s later (the service call already waited this way), and then it says what it said before. A workspace with the helper gets
  this version the next time prepare runs; nothing restarts for it.
- **The race (the RoleBinding that lets `dev-workspace` mint) cannot bite:**
  - Fleet (`fleet-agent` v0.16.1 here) applies a Bundle as a Helm release, and Helm creates the objects in kind order (ServiceAccount,
    then RoleBinding, then Deployment), waiting for each kind's creates before it starts the next. The objects are labelled
    `managed-by: Helm`, with manager `fleetagent`. On lte-pr-1253, lte-issue-13537, lte-pr-19838 and lte-pr-19 the ServiceAccount, the
    RoleBinding, the Deployment and its first ReplicaSet all carry the same second.
  - dev-api's `namespace` step also creates the same RoleBinding.
  - Before the helper runs, the pod needs its ReplicaSet, scheduling, a sandbox, a container start and the root half of the init, and then
    GitHub's first 401: seconds. The authorizer takes milliseconds to see a binding, and the retry covers what is left.
  - node is `/usr/local/bin/node` in node:24 (the helper's `#!/usr/bin/env node`), and the account's token is mounted (B3's test pins
    `serviceAccountName: dev-workspace` with no automount opt-out in both Apps).
- **The App is unchanged, so nothing renders again.** `lte.ts`, `apps.ts`, `config/constants.ts`, `api.ts`, `render-core.mjs` and
  `render-bundles.mjs` are untouched. The render fingerprint computed from the source equals the `dev.rancher.io/rendered-inputs` stamp
  on all 31 `lte-workspace` Installations read on 2026-11-15 (the App's half is `2b95de70`), and the test pins two of them.
- **The stuck state** (an empty `.git`, never Ready, never cloned again) does not matter today: none of the 42 Installations is of a
  private repository, and none carries the helper label yet. After Phase 0b it can still happen when the helper fails at the first clone:
  external-services-api down for longer than its retries, no GitHub token saved for the owner, or one that cannot reach the repository.
  The way out is still to delete the workspace with its tree and make it again.
- **The repository's root `CLAUDE.md`** is one line saying what this repository is, then `@pkg/dev-extension/CLAUDE.md`. A conversation
  starts at the checkout's root, so claude loads it and the import from the first turn, beside the tree root's dashboard text one
  directory up (finding 7). Nothing in a workspace writes there:
  - layout.mjs writes `CLAUDE.md` only at the tree's root;
  - a workspace pane's shell.sh leaves the checkout's alone (`SHELL_PREFIX`);
  - `checkoutScript` excludes only its own files.

  A rancher/dashboard checkout never has this file.
- **Tests:** `tests/livedev-phase0b.test.mjs`, 12 tests: the files (names, owner, mode, prepare's bytes), the gate, the order in
  `wsMakeInstallation` and the take-back, no token, prepare's idempotence with real git, the App's fingerprint, the helper's retry
  against a fake apiserver, the root CLAUDE.md, and the size. `tests/livedev-p0b-share.mjs` measures Phase 0b's pieces out of dev-api for
  the 18 refactor tests that pin its size, as each step since B4b did. step 17's harness of `wsMakeInstallation` stubs the two new names.
  1,681 of 1,681 pass.
- **Sizes:** dev-api is 901,770 bytes unpacked (+3,494: 2,823 in its whole pieces, 671 scattered) and 320,085 as the PUT carries it
  (+1,292, of 900,000). external-services-api and ui-aggregator-api are unchanged.
- **Rollout:** the owner pushes `main` and releases with `publish-local.sh`. Only dev-api's pod rolls. Workspaces made after it get the
  files; existing ones are untouched, and get the retrying helper the next time prepare runs. **Rollback:** revert and release again.
  Trees made in between hold exactly what prepare writes anyway.
- **The live check** is livep0.mjs, updated:
  - it stops before making anything unless the installed dev-api ships `wsCredentialsEarly` (read from its ConfigMap; `--anyway` to go
    on);
  - it checks the Installation's `git-credentials=helper` label, dev-api's log line for the throwaway, and the root CLAUDE.md in the
    checkout's files;
  - with `--exec`, it reads the import line, the helper's owner and mode, git's helpers for github.com, origin's URL, and a count (never
    the text) of token-shaped strings in `~/.gitconfig` and `.git/config`;
  - a refused clone is reported with the helper's own `git-credential-dev:` lines.

#### Phase 0 and 0b, verified (0.3.803)

- Throwaway `lte-dx-p0-check` on codyrancher/dev-extension-priv, made with the dialog's body plus `repo`: labels
  `repo=codyrancher__dev-extension-priv`, `kind=other`, `git-credentials=helper`; dev-api logged "its credential helper is laid
  out for its first clone"; the setup reached ready in 30 s with the pod Ready (`.install-done`, so `vue-cli-service` is there).
- Its checkout is at `main` (the Phase 0b release commit); the root CLAUDE.md's import line and the package CLAUDE.md's new
  heading are there, "Extension Studio" is not. `git-credential-dev` is 1000:1000 0755 and is git's only helper for github.com;
  no token-shaped string in `~/.gitconfig` or `.git/config`; `.claude/` is ignored by `.gitignore`; `git status` is empty.
- A scratch conversation asked how to check a change to dev-api answered from the new CLAUDE.md: regenerate with
  `gen-dev-api.mjs` and `--check`, run `node --test` with `openapi.test.mjs` and the 900,000-byte budget, and "you can't check
  it live: `publish-local.sh` is off-limits here". (The script's judge flagged that line as naming publish-local as something
  to run; it names it as off-limits.)
- The delete: its inherited token answered `shared` (another tree holds it) and was kept; the namespace was gone in 45 s.

### Phase 1: the build slot, reaching no tab

- **Changes:**
  - lte.ts `lteApps()` gains `extensionLiveToolApp()`: the namespace, the `live-config` ConfigMap (the wrapper `vue.config.js`, its
    `package.json`, the serve script, `LiveDonePlugin`), the Deployment (`build` and `serve`), a ClusterIP Service.
  - tool-limits.mjs: `'extension-live': 1`.
  - dev-api: the kind in `TOOL_APPS`, `TOOL_PORTS`, `TOOL_SCHEMES`; the start refused from a workspace; `GET /live` (binding, the tool's
    state, the build status) as a `WATCHABLE` topic fed by following the tool's `/events`; `POST /live/hold/<min>` (an agent's route, passed to
    the holder like any write).
  - ai-skills-priv: `bin/live` (the read verbs) for dev-extension-priv workspaces. Not a dev-extension release.
- **Verified live, positive first,** on the Phase 0 workspace (made again), with `$B` = `https://rancher.ourhome.dev/k8s/clusters/local`:
  - The owner starts `extension-live` from the workspace's Tools list. `/tools` shows it, and `/live` goes `building`, then `ok #1`.
  - `GET $B/api/v1/namespaces/dev-<ws>-extension-live/services/http:dev-<ws>-extension-live:80/proxy/entry.js` answers 200; it begins with
    `window.__devLiveConfig = {"build":1` and contains `dev-extension-live-1.0.0`. A chunk it names answers 200 with `immutable`, under a
    contenthash name.
  - A one-line change to a component's text: `/status` reaches #2. Time it from the save (the 10-20 s target); #1's chunks still answer.
  - Then the negatives: a syntax error gives `failed` with the first error while `entry.js` answers 304 on the old ETag; a second
    workspace's start is refused naming the holder; `tools start extension-live` from inside the workspace is refused.
  - Load: the kubelet summary (`$B/api/v1/nodes/local-node/proxy/stats/summary`) for the tool pod's CPU and peak memory during the cold build,
    and the node's CPU staying under the gate.
  - Stop: the tool's namespace is gone.
- **What could break:** no tab changes. The node is loaded during a cold build (niced and gated). The App appears in Apps Plus.
  **Rollback:** stop the tool; for the release, publish 0.3.802's code as the next version (the refactor's recipe). The App is left, harmless; delete it by hand.

#### Phase 1, as built (2026-11-15; committed on `mine-step`, not pushed, not released, not live-checked yet)

One release, not split: the App is new and nothing existing changes, and dev-api's additions do nothing while
nothing holds the slot. Reaches no tab: no page offers Start yet, and nothing loads the build.

**The App, `lte-extension-live`** (lte.ts `extensionLiveToolApp()`, last in `lteApps()`; the page's `ensureDefaultApp`
creates it on the first load of the release). dev-api renders it into `dev-<ws>-extension-live` like any tool:
- the Namespace: the tool labels, `dev.rancher.io/port: "80"`, `scheme: http`; renderTool adds the lease and the
  owner reference as for every tool;
- ConfigMap `live-config`: `vue.config.js`, `package.json`, `live-done-plugin.js`, `serve.js`, `build.sh` (32,613
  bytes). They are kept as text in `pkg/dev-extension/live-tool.mjs`, a plain module, so the tests write each to
  disk and run it as the pod does. None holds a backtick or a `${`, so dev-api's substitution leaves them whole;
- a Deployment (Recreate), its pod annotated `dev.rancher.io/config: <fingerprint of the files>` so a start after a
  release that changed them replaces the pod. Two containers, both node:24 and both started as uid 1000 with
  `setpriv`, both mounting the workspaces hostPath and the ConfigMap at `/live-config`:
  - `build`: `build.sh`; requests 500m / 1536Mi, limits 2 cpu / 4Gi, `NODE_OPTIONS=--max_old_space_size=3072`.
    The plan's 3Gi is raised to 4Gi because a webpack killed at its ceiling would leave the slot `building`
    for good; the local spike's working set was about 0.9 GiB, and the live check reads the real peak;
  - `serve`: `serve.js` on 8080; requests 10m / 64Mi, limits 500m / 512Mi; readiness `GET /healthz` on 8080;
- a **ClusterIP** Service (decision F), port 80 to 8080 by number. **No `containerPort` anywhere.** Note that the
  dev-server tool does declare one (a named `http` port its Service targets by name); this App follows
  `dev-agents/agents-api`'s Service instead, which targets a number with no `containerPort`.

**The builds live in the workspace's tree, `/workspaces/<ws>/.live/`,** not §6.1's `/workspaces/.live/`: for the
seconds a stopped tool takes to go, a new one can overlap it, and the tree's deletion takes the builds with it.
`builds/<n>/{entry.js,build.json}`, `files/` (chunks, fonts, images, shared by every kept build), `current.json`,
`status.json`, `hold.json`, `build.log`, and `staging/` (webpack's own output, never served).

**How the build waits** (`build.sh`):
- it installs nothing. It waits, polling every 15 s, for `.install-done` *and* `node_modules/.bin/vue-cli-service`
  in the checkout: `.install-done` is written after the hard-linked copy or the install has finished, so a
  half-copied node_modules is never read. Status `waiting "the workspace is installing its dependencies"`;
- it links `pkg/dev-extension/.shell` as build-pkg.sh does, and adds `/pkg/dev-extension/.shell` to the checkout's
  `.git/info/exclude` once (and `.gitignore` names it, for clones made from this commit on), so `git add -A` never
  commits it. LiveDonePlugin makes the link again if build-pkg.sh took it away mid-watch;
- the load gate, apps.ts's: while the one-minute `/proc/loadavg` is over 1.5 x `nproc`, it waits up to five
  minutes, with status `waiting "the node is busy (load L on C cores) ..."`;
- then `nice -n 15 ionice -c 3 vue-cli-service build --mode production --target lib index.ts --name
  dev-extension-live-1.0.0 --formats umd --dest <tree>/.live/staging --no-clean --watch --silent`, from
  `pkg/dev-extension`, with `VUE_CLI_SERVICE_CONFIG_PATH=/live-config/vue.config.js`, in a `setsid` group the
  container's TERM stops, its output in `.live/build.log` and the pod's log. Two things the spike found that the
  plan's command lacked: **vue-cli builds a `--watch` in development mode unless `--mode production` is given**,
  and its minimist reads `--silent index.ts` as `silent: 'index.ts'`, so the entry comes straight after
  `--target lib`, as in build-pkg.sh;
- vue-cli ends its watch when the first build of a run fails. build.sh then reports the stop (a run that ended
  before webpack said anything, or was killed, is `failed` with the end of the log, exit 137 named as memory),
  and starts again after a change under `pkg/dev-extension` made since that run began.

**The wrapper `vue.config.js`** requires the package's own config from the checkout and changes on top of it:
`parallel: false` (thread-loader would start a worker per node core inside a two-core pod), `productionSourceMap:
false`, the `webpack-bundle-analyzer` and `fork-ts-checker` plugins removed, `process.env.DEV_CHANNEL = "live"` in
the define plugin, `cache: {type: 'memory'}` (production mode keeps no cache between watch builds otherwise, and
every save would be a cold build), `devtool: false`, `minimize: false`, performance hints off, `watchOptions
{ignored: /node_modules/, aggregateTimeout: 1500}`, and LiveDonePlugin. **A deviation from §6.1:** type errors are
not reported at all in Phase 1 (the checker is a second program over the package and the shell on every save,
with a heap of its own); the release build still blocks on them.

**The last good build** (LiveDonePlugin):
- `compiler.options.output.chunkFilename = 'chunks/[name].[contenthash:8].js'`, set in the plugin's `apply`,
  because vue-cli's library target sets `chunkFilename` after every user hook (resolveLibConfig.js);
- every compile is numbered, failed ones too (`#n` is one past every number used); `building` at `watchRun` with
  `startedAt`;
- the files are read at `processAssets` stage REPORT + 1, after the content hashes are made real, because webpack
  replaces each file's text with its size once it has written it;
- clean to webpack: the entry to `builds/<n>/entry.js`, every other file into `files/` (a name already there is the
  same bytes and left alone), the demo page and maps never; then `node --check` and a check that it assigns
  `["dev-extension-live-1.0.0"]`; then `build.json` and, by a rename, `current.json`; status `ok` with `ms`, `sha`
  and `dirty` (git with `GIT_OPTIONAL_LOCKS=0`). A build that fails the check is removed and reported `failed`;
- webpack's errors: status `failed` with the first five (colour stripped, the file relative to the checkout);
  `current` untouched;
- the sweep after each good build keeps the ten newest, the current and a held one (`hold.json`), and the files
  their `build.json` names.

**The server** (`serve.js`): `GET /entry.js` is §6.3's wrapper around the served build, `window.__devLiveConfig =
{"build":n,"sha":...,"backends":{}}` first, `no-cache`, a strong ETag (sha-256 of the bytes served), a 304 on it
(also weakened, or in a list), gzip when asked (`Vary: Accept-Encoding`), 503 until a first build; every other file
`public, max-age=31536000, immutable`, `.tmp` and anything outside `files/` refused; `GET /status`, `GET /events`
(the status at once and on every change, read every second; a comment every 15 s), `GET /log/<n>`, `POST
/hold/<0..30>` (a hold kept again keeps its build; `hold.json`, so the sweep keeps the held build's files), `GET
/healthz`. Parameters in the path only.

**tool-limits.mjs:** `TOOL_LIMITS = { 'dev-server': 3, 'extension-live': 1 }`; a slot of one is refused as "The
extension-live slot is in use: <ws> (lease ends in N min). Only one runs at a time, cluster-wide: ...".

**dev-api** (`dev-api/live-slot.mjs`, inlined; and server.mjs):
- the kind in `TOOL_APPS`, `TOOL_PORTS` (80) and `TOOL_SCHEMES` (http); `toolLogs` names `container=build` (a pod
  of two containers needs one named); a workspace's `/tools/<ws>` lists the slot only while it holds it, so `tools`
  elsewhere offers nothing an agent cannot start;
- **the start refused from a workspace:** `startTool(…, req)`; for `extension-live`, before the ceiling: 403 when
  the call came from a workspace's pod (`callerOf`), 403 when no person was vouched for by the aggregator
  (`req.devCaller`: the service-proxy road says nobody), 409 when the workspace is not a checkout of
  codyrancher/dev-extension-priv. Then the ceiling's 409 naming the holder;
- **`GET /live`:** `{kind, state, limit, bound, tool, build, following}`. `state` is off, starting, waiting,
  building, ok, failed or stopping; `build` is the tool's status read field by field (bounded: five errors of
  2,000 characters, a sha only if it is one); `tool` is podTool's, with `entry` the proxy path of `entry.js`. A
  `WATCHABLE` topic with a 30 s floor, published on every status frame and every tool namespace move;
- **the feed:** `followLiveSlot`, in every process, started at listen: idle (30 s, woken by the informer's
  `toolNamespaces` events through `toolsMoved`) while nothing holds the slot; otherwise one SSE connection to
  `http://<ns>.<ns>.svc:80/events`, taken for dead after 45 s of silence, opened again after 1 s doubling to 10 s,
  closed when the binding goes or changes. A process that has heard nothing yet asks `/status` once;
- **`POST /live/hold/<0..30>`:** an agent's route, passed to the holder like any write (step 12's list gains it;
  not on the aggregator's allowlist, which needs nothing for Phase 1: `POST|DELETE /tools/:w/:a` and `/renew`
  already forward Start, Stop and renew). From the slot's own workspace or a page; it renews the tool's lease to
  outlast the hold;
- the OpenAPI document gains `/live` and `/live/hold/{minutes}`.

**The page:** `config/constants.ts`'s `TOOL_APPS` names the kind, and `TOOL_KINDS`, `TOOL_ORDER` and `TOOLS_SHOWN` do
not, so no page offers it on every workspace. lte.ts's import of live-tool.mjs sits above `./api`, where the Phase
0b test's run of the file's body begins. `pkg/dev-extension/CLAUDE.md`'s live dev section now says what an agent in
the slot's workspace sees. The page bundle grows by about the files' text (5,367,226 bytes minified as built).

**Existing Apps unchanged, the proof:** each App's definition fingerprint (apps.ts `definitionVersion`, computed from
the source in `tests/livedev-phase1.test.mjs`) equals the `dev.rancher.io/definition-by` stamp on the cluster's App,
read with GETs on 2026-11-15: `lte-workspace` `0.3.532|cd06f021`, `lte-dev-server` `0.3.677|b8192775`,
`lte-storybook` `0.3.478|3bf55518`, `lte-rancher` `0.3.242|bfee3766`, `lte-firefox` `0.3.453|aa7204e5`. So
`ensureDefaultApp` rewrites none of them, and no Installation renders again; `lte-workspace`'s render fingerprint
for an Installation is still `1.2b95de70.14d398f6`. `toolDeployment`'s new pod annotations are emitted only when
given.

**Measured locally (Appendix B Phase 1 (a) and (b), answered in docker, not in the cluster):** the real build of this
checkout with the wrapper config, in a copy with `node_modules` linked, at `--cpus 2 --memory 4g`:
- cold: 23.0 s in webpack, 25 s wall; one warning;
- a one-line save: 0.7 s in webpack, ok 1.1 s after the save; one save can be two builds (an editor's write and
  rename; `sed -i` made #2 and #3);
- a syntax error: `failed` 29 ms after the save, the first error `[tsl] ERROR in .../index.ts(117,23) TS1109:
  Expression expected.`, then babel's;
- the entry 12,651,714 bytes unminified; six chunks under content-hash names (`96`, `287`, `293`, `789`, and the
  named `strata` and `xterm`), with `fonts/` and `img/`: `files/` 5.7 MB; `staging/` 18 MB; the runtime's chunk URL
  is `"chunks/" + ({"436":"strata","935":"xterm"}[chunkId] || chunkId) + "." + {...hashes}[chunkId] + ".js"`;
- `--no-clean` with `--watch` leaves `staging/` alone, as expected; nothing reads it;
- about 0.9 GiB in the container's memory after four builds (the kernel, 5.15, has no `memory.peak`; the live
  check reads the kubelet's).

So the 10-20 s target holds with room; the cluster's figure, under its own load, is the live check's to say.

**Tests:** `tests/livedev-phase1.test.mjs`, 28 tests: the App's objects as dev-api renders them; every existing App's
fingerprint against the cluster's stamp; `TOOL_LIMITS`; the start refused from a workspace (startTool from
server.mjs, run); `/live`'s shape, the SSE parser, the binding, the follower (server.mjs's own, run against the real
serve script) and the cold `/status` read; LiveDonePlugin over a fake build directory (the flip, the failures, the
sweep with a hold, git, the command); the serve script (headers, ETag and 304, gzip, immutable, the wrapper run in a
VM context for a stable and a live tab, the hold); `build.sh` run with a fake `vue-cli-service` (the link, the
exclude, the arguments, nice 15, idle I/O, the restart after a change, TERM) and waiting on the install and the load
gate; the wrapper config over the package's real one; the size. `tests/livedev-p1-share.mjs` measures Phase 1's
pieces out of dev-api for the 19 tests that pin its size; step 12's write list and openapi.test.mjs's placeholders
gained a line each. 1,709 of 1,709 pass (1,681 before).

**Sizes:** dev-api is 916,398 bytes unpacked (+14,628: 13,341 in its whole pieces, 1,287 scattered) and 325,521 as
the PUT carries it (+5,436 on 0.3.803's 320,085, of 900,000). external-services-api and ui-aggregator-api are unchanged
(the aggregator keeps its 580 bytes).

**Rollout:** the owner pushes `main` and releases with `publish-local.sh`. dev-api's pod rolls; the first page load
of the release creates the App. Nothing starts until the owner starts the slot (until Phase 4, by the live check's
`POST devapis/tools/proxy/<ws>/extension-live`, which is what the page's `startTool` sends). **Rollback:** stop the
tool (`DELETE` the same path; its namespace goes); for the release, publish 0.3.803's code as the next version. The
App is left behind, harmless (dev-api's `startTool` of a kind it no longer knows answers 400); delete it by hand.

**The live check** is `scratchpad/mob/livep1.mjs` (written, not run): `--read-only`, `--exec`, `--second`, `--hold`,
`--keep`, `--anyway`, `--setup-minutes`, `--build-minutes`. Read-only first (Phase 1 in the installed dev-api, the
App, `/tools`' limits, `/live` off, the guard), then a throwaway `lte-dx-p1-check` made as Phase 0's was; the start
through the aggregator; `/tools` and `/live` going building then `ok #1`, with the kubelet's summary sampled through
the cold build; `entry.js` through the service proxy (200, `window.__devLiveConfig = {"build":1`, `no-cache`, an
ETag, then a 304: Appendix B (c)), a chunk it names with `immutable`; with `--exec`, a read-only `git status` and
`.shell` check, then a comment appended to `index.ts` (timed from the save to `/status` and to `/live`; #1's chunk
still answers), a syntax error (`failed` with the first error, `entry.js` a 304 on the last good ETag), the line
taken out (ok again), and `tools start` from inside the workspace refused; `--hold` holds from inside; `--second`
makes a second throwaway whose start is refused naming the first; then the stop (the tool's namespace gone, `/live`
off) and the delete. One save can be two builds, so it waits for the tool to settle before it reads what is
served.

**`bin/live`, proposed for ai-skills-priv** (not applied: Phase 1 does not change that repository). A file of the
seed, `rancher-dashboard/seed/bin/live`, laid out only in a workspace of codyrancher/dev-extension-priv. Tried in
docker against a fake `/live`:

```bash
#!/bin/bash
# The live build of the Dev extension, for a workspace of codyrancher/dev-extension-priv. Laid out by the seed
# (layout.mjs) only in such a workspace; that repository's docs/live-dev/plan.md says what the slot is.
#
#   live              who holds the slot, the build's state and what is served
#   live wait [min]   wait for a build that started after your last save in pkg/dev-extension (10 min by
#                     default); print it, and exit 0 when it is ok, 1 when it failed
#   live log [n]      the end of the build's log (default 60 lines)
#   live url          where the build is served: in the cluster, and the path through Rancher
#   live hold [min]   keep serving the build served now while you measure it (default 10, 30 at most; 0 lets go)
#
# Reading and waiting only. The owner starts and stops the slot and switches a tab to the live build; an agent
# never does (the owner's decision 3), and dev-api refuses a start from a workspace.
set -o pipefail
API=${CLAUDE_HARNESS_API:-${HARNESS_API:-http://dev-api.dev-system.svc:8080}}
WSD=${WSD:-/workspaces/${PROJECT_NAME:-$HARNESS_PROJECT}}
WS=$(basename "$WSD")
PKG=$WSD/dashboard/pkg/dev-extension
LIVE=$WSD/.live

# --fail-with-body, not -f: the answer is the part that says why (bin/tools does the same).
slot() { curl -sS --fail-with-body -m 30 "$API/live"; }

# node rather than jq, as bin/tools: node is the image, jq arrives with the toolbelt.
show() {
  node -e '
    let s = ""; process.stdin.on("data", (d) => s += d).on("end", () => {
      let j; try { j = JSON.parse(s); } catch { console.error(s.slice(0, 400)); process.exit(1); }
      if (j.error) { console.error(j.error); process.exit(1); }
      if (j.state === "off") { console.log("live: nothing holds the slot; the owner starts it from the dashboard"); return; }
      const b = j.build || {};
      const who = j.bound && j.bound.workspace === process.argv[1] ? "this workspace" : (j.bound || {}).workspace;
      const left = Date.parse((j.bound || {}).expires || "") - Date.now();
      console.log("live: " + j.state + ", held by " + who + (Number.isFinite(left) ? ", lease ends in " + Math.max(0, Math.round(left / 60000)) + " min" : ""));
      if (b.build) {
        console.log("  build #" + b.build + " " + b.state + (b.ms ? " in " + (b.ms / 1000).toFixed(1) + " s" : "") + "; serving #" + (b.serving || "none") +
          (b.hold ? " (held until " + b.hold.until + ")" : "") + (b.sha ? " at " + b.sha.slice(0, 8) + (b.dirty ? " with changes" : "") : ""));
      }
      if (b.why) console.log("  " + b.why);
      for (const e of b.errors || []) console.log("  " + (e.file ? e.file + ": " : "") + String(e.message).split("\n").slice(0, 8).join("\n    "));
    })' "$WS"
}

# Done means: a build that started after the newest file under the package was written has finished. The tool
# pod and this one are on the same node, so their clocks agree; webpack waits 1.5 s after a save before it
# starts, so a build that includes the save always started after it.
wait_build() {
  local minutes=${1:-10} newest deadline out word
  newest=$(find "$PKG" -name node_modules -prune -o -name .shell -prune -o -type f -printf '%T@\n' 2>/dev/null | sort -n | tail -1)
  deadline=$(( $(date +%s) + minutes * 60 ))
  while :; do
    out=$(slot) || { echo "$out" >&2; exit 1; }
    word=$(printf '%s' "$out" | node -e '
      let s = ""; process.stdin.on("data", (d) => s += d).on("end", () => {
        const j = JSON.parse(s); const b = j.build || {};
        if (j.state === "off") { console.log("off"); return; }
        if (!j.bound || j.bound.workspace !== process.argv[2]) { console.log("other " + (j.bound || {}).workspace); return; }
        const started = Date.parse(b.startedAt || "") / 1000;
        console.log((b.state === "ok" || b.state === "failed") && started >= Number(process.argv[1] || 0) ? b.state : "wait");
      })' "$newest" "$WS")
    case "$word" in
      ok) printf '%s' "$out" | show; exit 0 ;;
      failed) printf '%s' "$out" | show; exit 1 ;;
      off) echo "live: nothing holds the slot; the owner starts it from the dashboard" >&2; exit 2 ;;
      other*) echo "live: the slot is held by ${word#other }, not by this workspace" >&2; exit 2 ;;
    esac
    if [ "$(date +%s)" -ge "$deadline" ]; then
      echo "live: no build that includes your last save finished in $minutes min" >&2
      printf '%s' "$out" | show
      exit 3
    fi
    sleep 2
  done
}

case "${1:-status}" in
  status|ls|"") slot | show ;;
  wait) wait_build "${2:-10}" ;;
  log|logs)
    if [ -f "$LIVE/build.log" ]; then tail -n "${2:-60}" "$LIVE/build.log"; else echo "live: no build log here; the slot is not on this workspace" >&2; exit 2; fi ;;
  url)
    slot | node -e '
      let s = ""; process.stdin.on("data", (d) => s += d).on("end", () => {
        const j = JSON.parse(s);
        if (!j.tool || !j.tool.url) { console.error("live: nothing holds the slot"); process.exit(2); }
        console.log("in the cluster:  " + j.tool.url + "/entry.js   (and /status, /events, /log/<n>)");
        console.log("through Rancher: <rancher>" + j.tool.entry);
      })' ;;
  hold)
    M=${2:-10}
    case "$M" in *[!0-9]*|"") echo "usage: live hold [minutes, 0 to 30]" >&2; exit 2 ;; esac
    curl -sS --fail-with-body -m 30 -X POST "$API/live/hold/$M" | show ;;
  *) sed -n "2,14p" "$0" ;;
esac
```

And the hook in `rancher-dashboard/seed/layout.mjs` (at `3e85831`), so `bin/live` reaches only a workspace whose
checkout is this repository:

```diff
@@ const BIN = `${ ROOT }/bin`;
 const roots = [ROOT, WORKDIR];
+// The Dev extension's own repository, whose workspaces get bin/live: the live slot builds that checkout's
+// pkg/dev-extension, so anywhere else the command would only say that nothing there can hold it.
+const liveRepo = (() => {
+  try {
+    return /[/:]codyrancher\/dev-extension-priv(\.git)?$/.test(execFileSync('git', ['-C', WORKDIR, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8' }).trim());
+  } catch {
+    return false;
+  }
+})();
@@ for (const [rel, raw] of Object.entries(seed)) {
   } else if (rel === 'bin/browser.mjs' || rel === 'bin/axtree.mjs') {
     dests = [path.join(ROOT, path.basename(rel))];
+  } else if (rel === 'bin/live') {
+    // Laid out where it means something, and taken back from a tree that is no longer such a checkout.
+    dests = liveRepo ? [path.join(ROOT, 'bin', 'live')] : [];
+    if (!liveRepo) {
+      fs.rmSync(path.join(ROOT, 'bin', 'live'), { force: true });
+    }
   } else if (rel.startsWith('bin/')) {
```

The `.local/bin` links after `bin/tools` pick it up as they do every file in `bin/`. `.claude/rules/live.md` (what is
live and what is ship-only, `live wait` before any check) comes with Phase 3, when a tab can load the build.

**Left for later phases:** the live UIPlugin and dev-api's patch and delete of it, a visible live tab renewing the
lease, the reload prompt (Phase 3, 4); type errors in the status; the release Job sharing the slot (Phase 5b).

#### Phase 1, verified (0.3.804)

- The App `lte-extension-live` was made by the release's page load (ClusterIP, no `containerPort`, installs nothing); `/tools`
  limits `{dev-server: 3, extension-live: 1}`. On throwaway `lte-dx-p1-check` (dev-extension-priv, ready in 35 s), the owner's start
  through the aggregator made `dev-lte-dx-p1-check-extension-live`; `/live` went building at 8 s and `ok #1` at 24 s (webpack 21.6 s).
  Cold build peak: 2.03 cores and 855 MiB; the node at 3.48 of 12 cores.
- `entry.js` through the service proxy: 200, 12.6 MB (gzip on the wire), begins `window.__devLiveConfig = {"build":1`, names
  `dev-extension-live-1.0.0`, carries an ETag and answers 304 on it; a content-hashed chunk answers 200 with `immutable`.
  **Rancher's proxy prepends `no-cache, no-store, must-revalidate` to every answer,** so a browser keeps neither the entry nor the
  chunks and every live-tab load downloads the whole build: Phase 3 should minify the live build or accept the cost on the LAN.
- A one-line change: `ok #2` 4.4 s after the save on the tool's `/status`, 6.4 s on `/live` (webpack 2.2 s; target 10-20 s); one build
  for the one save; #1's chunk still answers. A syntax error: `failed #3` in 2.0 s with the TypeScript error, `entry.js` still 304 on
  #2's ETag; the fix: `ok #4` in 6.1 s.
- From inside the workspace, `POST /tools/<ws>/extension-live` answered 403. A second throwaway's start answered 409 naming the
  holder and its lease. Stop removed the tool's namespace and `/live` went off; both throwaways deleted.

### Phase 2: the entry gate

- **Changes:** `index.ts` becomes the gate, its body moves to `main.ts`, the logic to `channel.ts`; `DEV_CHANNEL` defined `'stable'` in the
  release config; the pill as plain DOM, saying "the live build is not running"; every `install` and `reconciler` site silent when
  `CHANNEL === 'live'`, held by a test extending C4's site list; a Chrome rig that loads the stable UMD and a `CHANNEL=live` UMD of the same
  tree through the shell's `loadAsync` (async scripts in both download orders, and a second `loadPlugins` after a simulated local login) and
  asserts exactly one product, no `<style>` from the other and no timers.
- **Verified live, positive first,** in Chrome after the pods settle:
  - A stable tab draws My Work's rows (33 today), a review rail's filed findings (`window.__devCalls.prFrames()` moving on a push), and
    Focus's deck; a scratch conversation's terminal echoes typing. `window.__devChannel` is `{active: 'stable'}`, and
    `window.__devCalls.report(5)` is within noise of 0.3.802's.
  - Then `?dev-channel=live` with no live plugin: the same views draw, the pill says the live build is not running, and
    `sessionStorage['dev.channel']` stays `live` across a reload and a route change.
  - Then a local sign-out and sign-in in a fresh context with the channel live: one product, the pill waiting, the fallback after 20 s.
- **What could break:** every tab. This is the entry point, the 0.3.798 class of failure. **Rollback:** publish 0.3.802's code as the next
  version (about 2 minutes plus a reload); `?safemode` meanwhile.

#### Phase 2, as built (2026-11-15; committed on `mine-step`, not pushed, not released, not live-checked yet)

One release, page code only: no dev-api, external-services-api, ui-aggregator-api or seed change, and no
cluster object. Reaches every tab, which is why it has a Chrome rig.

**The files.** `index.ts` is the gate (41 lines); its body moved, unchanged, to `main.ts` (a header comment added
and one comment reworded); `channel.ts` holds the logic. `index.ts` imports only `import type { IPlugin }` (erased)
and `./channel`, and `channel.ts` only `./live-tool.mjs` for `LIVE_LIBRARY` (import-free string constants). So a
bundle that steps aside evaluates the webpack runtime, `setPublicPath`, `index.ts`, `channel.ts` and
`live-tool.mjs`, and nothing else of its own: the product is reached by `require('./main')` alone, and webpack
evaluates a module on its first `require`.
- `CHANNEL = process.env.DEV_CHANNEL === 'live' ? 'live' : 'stable'`: anything that does not say live is stable.
- The release's `pkg/dev-extension/vue.config.js` now taps vue-cli's `define` plugin with `DEV_CHANNEL: '"stable"'`
  after the shell's own chain; the extension-live tool's config (Phase 1, unchanged) wraps it and sets `"live"`
  after it. Minified, `CHANNEL` folds to `"stable"`.

**The gate.**
- The channel is `sessionStorage['dev.channel']`, read at every load. `?dev-channel=live|stable` only sets it (and
  clears a fallback note: asking again is the retry), and is stripped at once with `history.replaceState`,
  keeping the router's history state and every other parameter as written (split by hand: `URLSearchParams`
  would re-encode the rest). An unknown value is stripped and not saved. Storage that refuses means stable.
- **Stripped twice.** The shell's router reads the address when it is made, before any plugin runs, and its
  first navigation writes that address back, parameter and all (vue-router's initial `replace`). So when the
  gate took a parameter it strips it again on `internal.app.router.isReady()`. Not seen live yet: the live check
  reads the URL after load.
- **The shared state** is one object on the window under `Symbol.for('dev-extension.channel')`, which both
  bundles (separate webpack runtimes) reach. The first `claimPage` wins and every later one is refused.
  `window.__devChannel` is a non-enumerable getter handing out a frozen copy, `{active, wanted, fallback?,
  failed?}`: read-only for checks.
- **The stable bundle** (`stableMayStart`): a stable tab claims and starts, and that is all it does differently
  from 0.3.804: no pill, no timer, no storage write, no URL change. A live tab (`stableStepsAside`):

  | On the page when stable's gate runs | Stable | Pill |
  |---|---|---|
  | a fallback noted on an earlier load | starts | `fallback`: the reason, Retry live, Stable ↩ |
  | live claimed and started | steps aside | `live` (`LIVE #n` when the wrapper says the build) |
  | live claimed and threw while starting (`broken`) | steps aside; the note is kept and the page reloads | `fallback` |
  | live ran and did not claim (`declined`) | starts in place; the note is kept | `fallback` |
  | not signed in (the login page) | steps aside; watches the store for the sign-in, then decides as below | `signin` |
  | the live script on the page, not run yet (`pending`) | steps aside; waits for its `load`/`error`, at most 20 s | `waiting`, then `live` or a reload to `fallback` |
  | no live script (Phase 2 as released) | starts at once; nothing kept | `off`: "the live build is not running", Stable ↩ |

  After the sign-in: started (pill `live`), on its way (the bounded wait), or anything else (a reload to stable,
  the reason kept). Anything thrown inside the stable gate starts stable unless live already has the page: the
  gate must never leave a stable tab without its product.
- **The live bundle** (`liveMayStart`, the second line behind the served wrapper): it starts only when the tab
  wants live, no fallback is noted, and stable has not claimed. A throw in its `main` is recorded
  (`__devChannel.failed`) and rethrown, so the shell records "Could not initialize plugin" and the stable gate
  sees `broken`. It draws no pill: the stable bundle owns the way back.
- **Signed in, at boot.** The plan's `signedIn()` could not be the store's `auth/loggedIn`: the shell's router
  guard sets that during its first navigation, after every plugin has run. But the boot lists the plugins
  through a request whose answer carries `X-Api-Cattle-Auth` (read on Rancher 2.15.1: `false` anonymously, `true`
  with a session), and the store keeps it as `auth/fromHeader` before any plugin runs. So signed in is
  `auth/loggedIn`, or `auth/fromHeader` other than `'false'`; with no store or no header the gate decides now.

**The one-bundle rule and the second `loadPlugins`.** Shell 3.0.11's local login commits the session, awaits
the second `loadPlugins` (which skips the stable bundle, already on the page, and loads the live one if listed)
and only then navigates; the router guard marks the person signed in during that navigation. So when the
stable gate's store watch fires, the second load has settled: the live plugin has started, failed, or was never
listed. The rig drives exactly that order. In a stable tab the live bundle's gate returns; in a live tab the
stable bundle started nothing on the login page (no stylesheet, no timer: checked) and the live one starts
after the sign-in.

**The fallback and its bound.** The plan's watchdog polled every 250 ms for 20 s after sign-in. As built there is
no poll: the gate listens for the live script's `load` and `error` (Rancher sets `onload` before it appends the
element, so a listener added later runs after Rancher has started the plugin), and the one timer is the bound,
`LIVE_WAIT_MS = 20_000`, cleared the moment the script answers. Twenty seconds is kept, and applies only to a live
script that is on the page and has not run: the entry is 12.6 MB unminified and Rancher's proxy marks it
`no-store` (Phase 1), a second or two on the LAN and several over a slow link, then about a second to evaluate.
When nothing is on its way there is nothing to wait for, so the gate decides at once: at boot with no live
script, stable starts in place; after a local sign-in with none, the page reloads to stable straight away
rather than 20 s later. Stable cannot start in place once its gate has returned (the shell applied an empty
plugin), hence the reload. Every reload writes `dev.channel.fallback` first and refuses to reload when the note
does not stick (pill `stuck`), so no broken build can reload a tab twice; the note holds until Retry live,
Stable ↩ or `?dev-channel=`. This is not decision 6's auto-reload (a new build never reloads a tab); it happens
only when a live build the tab asked for did not start.

**Found by the rig:** `window['dev-extension-live-1.0.0']` answers with the `<script id="dev-extension-live-1.0.0">`
element itself (the window's named access) until the script assigns the name. The first build took a script still
downloading for one that had run and declined, and started stable in four scenarios. The gate now tells the
plugin's global by its `default` function; the node test's window does named access too, and fails on the old code.

**The installers' silence.** `tests/page-write-sites.mjs` now holds step C4's table of the page's write sites
(moved out of `refactor-stepC4.test.mjs`, which imports it unchanged). Its 18 `install` and `reconciler` sites
(api.ts `ensure`, `ensureGithubBrowser`, `ensureRules`, `ensureSourceConfigMap`, `ensureVersioned`,
`reconcileApiMounts`, `rollDeployment`; `ensureAppsPlusCrds`; apps.ts `ensureDefaultApp`, `stampRendered`; certs.ts
`ensureCertController`, `ensureOn`; ensure.ts `replaceIfStale`; pod.ts `createIfAbsent`; ranchers.ts
`ensureRancherHosts`; the Installation model's `applyClusterDocument`, `writeBundle`, `pruneBundles`) and 8 entry
points that drive them (`installDevResources`, `refreshWorkspaceApis`, `ensureAgent`, `ensureCertControllers`,
`reconcileUnrendered`, `rerenderIfStale`, `releaseTerminating`, the model's `reconcile`) begin with
`if (CHANNEL === 'live') { return …; }`, with the neutral answer each caller expects (`false` for "no source
written", `'present'`, `Promise.resolve()`, `null`). `livedev-phase2.test.mjs` holds every install and reconciler
site of the table to that first statement, so an installer C4 classifies later is held the moment it is listed.
In the release `CHANNEL` is `"stable"` and each guard is one comparison. In Chrome: every stable-product scenario
made ensureAgent's write (`POST /k8s/clusters/local/v1/namespaces`, which the rig answers 404) and every live one
made none.

**The Chrome rig** (`scripts/livedev-p2-rig.sh`, `tests/livedev-p2-rig.mjs`):
- `scripts/livedev-p2-rig.sh [--base <commit>] [--out <dir>] [--reuse] [--only <names>]`, docker only. It builds
  the stable bundle (`yarn build-pkg dev-extension`), the live UMD of the same tree with the tool's own
  `vue.config.js` and `LiveDonePlugin` from `live-tool.mjs` (no `--watch`; `builds/1/entry.js`), and the baseline:
  the release build of the commit before the gate (`git archive` of it with this checkout's `node_modules`).
  Then it runs the rig in `mcr.microsoft.com/playwright:v1.49.0-jammy` (Chromium 131, node 22.11), driving Chrome
  over CDP with node's own WebSocket, no npm install. About 4 minutes with the builds, 70 s with `--reuse`.
- The page runs shell 3.0.11's `loadPluginAsync` and `loadAsync` as text cut out of
  `@rancher/shell/core/extension-manager-impl.js` (a node test checks the cut is still there), the boot's one
  `forEach` and its wait, the mount, the router's first navigation marking a session signed in, and the local
  login's order (session, second `loadPlugins`, navigation). `window.Vue`, `__jsyaml` and `__jszip` as the shell
  sets them. The live entry is served raw and through the tool's real `serve.js` (with its wrapper).
- Recorded from before any script runs, in a fresh browser context per scenario: every `setTimeout` and
  `setInterval` with the bundle on the stack that registered it (each bundle is served from its own path; the
  wrappers keep the caller's `this`, so a call Chrome refuses is still refused), every `<style>` and stylesheet
  link with the bundle that made it, every call on each bundle's plugin object, page errors, every write the
  page sent, the load order, `__devChannel`, the pill, the URL and sessionStorage.
- **Results against `be6b8105` (0.3.804 without the gate): all 15 scenarios hold.** The baseline tab made 16 plugin
  registrations, 172 `<style>` elements and one install write; every stable-product scenario made the same 16
  registrations, in the same order with the same arguments, and so did the live product (the same tree).

  | Scenario | Product | `__devChannel` | Pill | The other bundle |
  |---|---|---|---|---|
  | stable tab, stable downloaded first | stable | stable/stable | none | live: 0 timers, 0 styles, 0 calls |
  | stable tab, live first | stable | stable/stable | none | live: 0, 0, 0 |
  | `?dev-channel=live`, stable first | live | live/live; URL `?keep=1` | live | stable: 1 timer (the 20 s bound, cleared), 0 styles, 0 calls |
  | live tab, live first | live | live/live | live | stable: 0, 0, 0 |
  | live tab, no live plugin (Phase 2) | stable | stable/live, "not running"; the same after a reload | off | - |
  | stable tab: login page, then local login listing live | stable (started on the login page, as today) | stable/stable | none | live: 0, 0, 0 |
  | live tab: login page, then local login listing live | live; before the login no product, no style, no timer | live/live | signin, then live | stable: 0, 0, 0 |
  | live tab: login page, local login, no live plugin | stable after 1 reload | stable/live, "not running" | fallback | - |
  | live entry 404, stable first | stable after 1 reload | "could not be loaded" | fallback | - |
  | live entry runs and never starts, stable first | stable after 1 reload | "did not start" | fallback | - |
  | the same, live first | stable in place, no reload | "did not start" | fallback | - |
  | Stable ↩ from a live tab | stable after 1 reload | stable/stable | none | - |
  | stable tab, live through the serve.js wrapper | stable | stable/stable | none | live: the empty plugin, nothing evaluated |
  | live tab through the wrapper | live | live/live | `LIVE #1` | stable: the bound, cleared |

  No "Illegal invocation" anywhere. The plan asked for "no timers from the other"; the one exception is the
  stable gate's own bound while a live script is still downloading, which the rig requires to be cleared by the
  time live has started.

**Tests:** `tests/livedev-phase2.test.mjs`, 21 tests: the parameter and its stripping (encoding kept), storage as
the one place read, the shared state and its read-only view, `signedIn`, each row of the table above run for real
over a stand-in browser whose every host function refuses a wrong `this` and whose window does named access
(timers, sessionStorage, location, history, document, the store's `watch`), the fallback note and its refusal to
reload, the pill's two actions, the second strip after the router, a gate in trouble, the live build's own gate,
the installers' silence against C4's table, both configs' `DEV_CHANNEL` (the release's alone, and the tool's
wrapped over it, through webpack-chain), what `index.ts` evaluates, no host function kept as a property in
`index.ts`, `channel.ts` and `main.ts` (each called on its own object), and the rig's cut of the shell. Adjusted:
`call-counter.test.mjs` reads `main.ts`; step 11's sweep harness defines `CHANNEL`. 1,730 of 1,730 pass (1,709
before).

**Sizes:** the main file 5,374,994 bytes minified against 0.3.804's 5,367,254 (+7,740; gzipped 1,624,443, +2,414):
`channel.ts` is 6,340 bytes minified, the gate 285, the rest the guards and the split. Every chunk is the size it
was. dev-api (916,398 unpacked, 325,521 as sent), external-services-api and ui-aggregator-api
(91,420 as sent, 580 left) are unchanged. The live entry is 12,627,636 bytes unminified.

**Rollout:** the owner pushes `main` and releases with `publish-local.sh`; no pod rolls (no service source
changed), and every tab gets the gate on its next load. A tab with nothing in sessionStorage is stable and
behaves as 0.3.804 did apart from `window.__devChannel`. **Rollback:** publish 0.3.804's code as the next version
(about 2 minutes plus a reload); meanwhile `?dev-channel=stable` or `?safemode`. Nothing is left behind but a
`dev.channel` key in a tab that asked for live.

**The live check** is `scratchpad/mob/livep2.mjs` (written, not run): `--read-only`, `--calls-only`, `--hold`,
`--rows`, `--keep`, `--signin`, `--anyway`. Read-only first (the release, the gate in the installed bundle, no
`dev-extension-live` UIPlugin, the throwaways' names free), then positive first in the local headless Chrome:
a stable tab draws My Work's rows and Focus's deck with `__devChannel` `{active: 'stable', wanted: 'stable'}`
and no pill; a throwaway `lte-pr-<n>` (rancher/dashboard, merged long ago, no document) whose rail's count and
`prFrames()` move on a filed finding; a throwaway `lte-p2-typing` whose scratch conversation's terminal echoes
ten keystrokes; `__devCalls.report(5)` after `--hold` minutes, compared with a file `--calls-only` saved on the
previous release (run it on 0.3.804 before releasing). Then `?dev-channel=live` with no live plugin: the
parameter gone, storage live, the pill "not running", `__devChannel` with the fallback, My Work, a route change
to Focus without a reload, a reload, the rail and the terminal again, each still live; then Stable ↩. Then the
cleanup (findings, throwaways, tokens a tab minted for them, proven as step 14 did).
- **`--signin` is opt-in.** Rancher's sign-out revokes the session token it is sent with, so it is never sent
  the owner's: a fresh browser context carries only token A, minted for the check (an hour's TTL). Rancher
  2.15.1's logout handler was not read; for a provider without single logout it should revoke that token alone,
  and the check asks for the owner's token right after the sign-out and stops if it no longer answers. There is
  no local password either: the local sign-in is the login page's own code with its one request to Rancher,
  `POST /v1-public/login`, answered in the browser (CDP Fetch) with the session cookie set to token B, so nothing
  reaches Rancher's login and no failed sign-in is recorded; the self-user request, the second `loadPlugins`,
  the navigation and the gate's reload are real. It checks the login page (no product, pill `signin`), then one
  product, the fallback's reload timed from the click, and the pill. Tokens A and B are deleted at the end.

**Left for Phase 3:** the served wrapper (Phase 1's `serve.js`) reads the URL and `dev.channel` but not
`dev.channel.fallback`, so in a fallen-back tab it still evaluates the branch's code, whose own gate then
declines; the wrapper should read the note too (a change to the tool's ConfigMap, so Phase 3's). The pill does not
read `/live` yet. A live tab's login page lacks `design/login.css` (the phone layout), since nothing of the
product starts before the sign-in. A Developer Load of another stable version on a started page is refused by
the first-claim rule, where before it started a second product on top.

#### Phase 2, verified (0.3.805)

- The Chrome rig (`scripts/livedev-p2-rig.sh`) rerun before the release: all 15 scenarios hold - exactly one product per page in both
  load orders and after a second `loadPlugins`, the declining bundle with no timers, styles or plugin calls.
- Live, a stable tab: My Work drew its rows, Focus its deck (6 cards), `__devChannel` `{active: stable, wanted: stable}`, no pill; a
  finding filed on throwaway `lte-pr-110` moved the rail 0 -> 1 in 253 ms with `prFrames()` moving; a scratch conversation's terminal
  echoed 10/10 keystrokes (median 9 ms); `__devCalls.report(5)` 46.6/min against 0.3.804's 46.4, every group within noise.
- `?dev-channel=live` with no live plugin: `sessionStorage` live, `__devChannel` falls back with "the live build is not running", the pill
  says so with Stable ↩; My Work drew; the rail moved 1 -> 2 in 251 ms; the terminal echoed 10/10 (median 8 ms); the channel held across
  the workspace pages and a reload. Stable ↩: one reload, a stable tab with no pill.
- **Found:** the `?dev-channel=` parameter is NOT stripped from the address in the real dashboard (the router writes its first address
  back; the second strip on `router.isReady()` does not take). Harmless now; in Phase 3 it would turn a fallback reload of a live build
  that throws into a loop (the parameter re-sets live and clears the note on every load). Phase 3 fixes it first, and every fallback
  reload drops the parameter. (The script's Focus route-change check found no Focus link; three of its four failures follow from that.)
- Not run: the `--signin` check (it mints and logs out test tokens); the rig covers the sequence with the shell's own loader code.

### Phase 3: the live plugin, the wrapper and the switch

- **Changes:** dev-api writes UIPlugin `dev-extension-live` when the slot's first build is ok, rewrites its endpoint on a new binding, and
  deletes it when the tool goes (`stopTool`, `reapTools`); the Role and RoleBinding in `cattle-ui-plugin-system`, installed by the page (or
  decision A's alternative); the serve container's wrapper; the pill's **Live** and **Stable ↩**, **Open live tab**, `watchLiveOrFallBack`;
  a visible live tab renewing the tool's lease; `.claude/rules/live.md` in ai-skills-priv.
- **Verified live, positive first:**
  - The experiment adds a marker stable lacks (a line in the drawer header with `data-testid="live-marker"`). **Open live tab:** the new
    tab's `window.__devChannel` is `{active: 'live', build: n}` and the marker is drawn, and the views of Phase 2's check draw in it too.
  - A stable tab opened beside it: `active: 'stable'`, no marker; its network log shows `entry.js` fetched, and nothing of the branch ran
    (no `live` stylesheet, no extra timers).
  - Ten flips each way, with no install. `/v1/uiplugins` listed the CR within a measured time of its creation.
  - Then the negatives: a broken build leaves the live tab on #n; a bundle that throws at init makes the tab fall back with the reason;
    stopping the tool makes the Extensions page show an error badge and no growl, while stable tabs are unaffected; a local sign-in with the
    channel live initialises one bundle.
- **What could break:** every tab downloads the live entry while the slot is up (decision 10); a wrong stable-side gate. **Rollback:** Stop
  (the UIPlugin goes); by hand, delete `uiplugin/dev-extension-live` in `cattle-ui-plugin-system`; the release recipe.

#### Phase 3, as built (2026-11-16; committed on `mine-step`, not pushed, not released, not live-checked yet)

One release, page code and dev-api: the URL fix, the live UIPlugin (decision A, which overrides the "dev-api writes
UIPlugin" of the Changes line above), the served wrapper's fallback check, the pill and the switch. No change to
ui-aggregator-api (its 580 bytes are untouched), external-services-api, the agent seed, the workspace App or the
other tool Apps; the live tool's App changes (its `serve.js`).

**First, the URL fix.** Phase 2's live check found `?dev-channel=` left in the real dashboard's address.
- **Why it stayed** (shell 3.0.11, read in `node_modules`): `initialize/app-extended.js` resolves the address into
  `appPartials.context.route` (a plain copy of `router.resolve()`) *before* any plugin runs, awaits every plugin
  (the extension boot is one of the injected plugins), and only then makes its first navigation, a replace to
  `context.route.fullPath`. So that navigation wrote the parameter back, and the router kept it in its current route:
  Phase 2's strip on `router.isReady()` cleaned the address bar, and the next navigation that keeps the query (the
  shell's `applyQuery`, a list's filter) wrote it back again. The rig reproduces exactly this on Phase 2's bundle.
- **The fix, three lines deep** (channel.ts):
  1. `stripPendingRoute`: when the gate takes the parameter it also takes it out of `internal.app.context.route`
     (`fullPath`, `href`, `query`) and `context.query`, so the shell's first navigation goes to the address without
     it and the router never holds it;
  2. `stripAfterRouter`, after the router's first navigation: if the router's current route still has it (a shell
     that keeps its first route elsewhere, or the second `loadPlugins` after a local login, when the router has
     already navigated), it is replaced *through the router* (`router.replace({path, query, hash})`), which moves
     the router's state and the address together; otherwise only the address bar;
  3. every reload the gate makes (`reloadPage`: the fallback, Stable ↩, Retry live, Live, Reload) writes
     `sessionStorage['dev.channel.reload'] = now` first, goes to the address without the parameter, and the next
     load's first gate reads and removes the marker: a `?dev-channel=` on that load (within 60 s) is taken off and
     **not obeyed**, so it can never re-set live and clear the fallback note. The served wrapper reads the same marker.
- **Proven:** in node (`livedev-phase3.test.mjs`: the pending route, the router replace, the marker, and a live build
  that claims and throws with the parameter still in the next load's address: one reload, stable with the reason, no
  second reload); in Chrome (the rig, with vue-router 4's own global build driven as `extendApp` drives it):
  `url-router-p2` on Phase 2's bundle (`9ee308fe`) ends at `?dev-channel=live&keep=1&rig=1` with the router holding
  the parameter, `url-router` on this tree at `?keep=1&rig=1` with a first navigation of `/rig/page.html?keep=1`;
  `live-throws-stable-first` and `-live-first`: exactly two boots after 8 s more, stable, the reason in the pill and
  `__devChannel`, no parameter. What the rig cannot model: Rancher's own guards and pages (which one wrote the
  address back in the real dashboard was not identified; the fix does not depend on it), an SSO bounce, a cluster
  switch. The live check reads the address after load, and counts the frame's navigations on a throw at init.

**The live UIPlugin (decision A).**
- **The body** (`live-plugin.mjs`, a plain module the page bundles and dev-api inlines): `catalog.cattle.io/v1`
  `UIPlugin` `cattle-ui-plugin-system/dev-extension-live`, labelled `dev.rancher.io/live: "true"`; `spec.plugin`:
  `name: dev-extension-live`, `version: 1.0.0`, `endpoint:
  /k8s/clusters/local/api/v1/namespaces/<tool ns>/services/http:<tool ns>:80/proxy/entry.js`, `noCache: true`,
  `noAuth: false`, `metadata: {direct: "true", developer: "true", catalog.cattle.io/ui-extensions-version` and
  `rancher-version` from package.json's `rancher.annotations`, `catalog.cattle.io/display-name: "Dev Extension
  (live)"}`.
  - With `direct: "true"` shell 3.0.11's `loadPluginAsync` uses `endpoint` itself as the script's `src`, so the
    browser fetches it from Rancher's origin with the session cookie, and the build's chunks are fetched beside it
    (`.../proxy/chunks/...`, the UMD's automatic public path; proven in Phase 1).
  - **The version is the build's library's**, `1.0.0` of `dev-extension-live-1.0.0`, and does not move per build:
    Rancher's loader waits for `window[`${name}-${version}`]`, so a version moved per build would name a global no
    build defines; and Rancher's Extensions page compares name and version of the listed plugins and would offer
    "reload" in every tab that has it open, on every save. A new build changes the served entry, not the CR; the
    tab learns its number from the wrapper (`__devLiveConfig.build`) and the slot's from `/live`. A test holds
    `${name}-${version}` equal to `LIVE_LIBRARY`.
- **Who creates it:** the person's tab, through Steve (`POST /k8s/clusters/local/v1/catalog.cattle.io.uiplugins`),
  as the page's installers write (`live-feed.ts:createLivePlugin`, `install` in step C4's table, silent in a live
  build), **once the slot serves a build** (before that every tab would load a 503) and only when dev-api's `/live`
  says `plugin: absent`; one ask per binding per tab; a 409 is an answer (another tab got there first).
  - **Start** (`startLiveSlot`): the workspace's Tools strip, for a workspace whose repository is
    codyrancher/dev-extension-priv and an admin (decision 5), has a "Live build" entry: who holds the slot, the
    build, its first error, the lease, and Start, Stop, Renew the lease and Open live tab. Start is `POST
    /tools/<ws>/extension-live` through the aggregator (the route it already forwards); the tab then follows `/live`
    and creates the CR when the first build is served.
  - **A slot started with no tab open** (the live check's scripted start, or a tab closed before the first build)
    waits for one: every admin's stable tab follows `/live` on dev-api's hub (`live-feed.ts`, started after sign-in;
    no timer: the hub pushes, events.ts polls only with no socket, every 30 s) and the first to see `bound`, a served
    build and `plugin: absent` creates it. With no admin page open, no tab loads the build, and a live tab says "the
    live build is not running".
- **dev-api patches and deletes it, by name only, on the Lease holder** (`liveSlotPluginKeep`, the decision is
  `livePluginAction`): read by name (404 is "none"); none there, nothing (never a create); no slot, a slot going, or
  the slot whose tool was just stopped (`gone`: the informer may not show it yet), `DELETE`; a slot elsewhere, or a
  version that is not the build's, a merge `PATCH` of `spec.plugin.endpoint` and `version` and nothing else. Called
  from `stopTool` (with `gone`), from `reapTools` every sweep (with a reaped live tool's namespace as `gone`, and so
  deleting a CR left with no slot at all), and from `startTool` after a render (with the new binding, since the
  informer may not have it). `/live` gains `plugin: absent | present | stale | unknown`, read only while the slot is
  held. The sweep's read is one GET a minute on the holder, kept even with no slot held: a UIPlugin left behind is
  a failed script on every page until it goes.
- **The Role** (installed by the page in `ensureWorkspaceApi`, local cluster only, with `ensureRules` and
  `ensure`): `Role cattle-ui-plugin-system/dev-api` with one rule, `{apiGroups: [catalog.cattle.io], resourceNames:
  [dev-extension-live], resources: [uiplugins], verbs: [delete, get, patch]}` (keys as Steve returns them), and
  `RoleBinding cattle-ui-plugin-system/dev-api` to `ServiceAccount dev-system/dev-api`. **No `create`**, no `list`,
  and dev-api's ClusterRole still has no `catalog.cattle.io` rule.

**The wrapper reads the fallback note** (`live-tool.mjs`, the tool's `serve.js`): a tab runs the build only when
the gate will start it: a `?dev-channel=` asks (the last one counts, only `live` or `stable`), unless the reload marker
is under a minute old; otherwise `dev.channel` is `live` *and* no `dev.channel.fallback` is noted. Anything else, or
storage that throws, gets the empty plugin. So a tab that fell back evaluates none of the branch's code (the rig's
`wrapped-fallen-back`: no `webpackChunkdev_extension_live_1_0_0` on the window). It is in the tool's ConfigMap, so the
pod's config fingerprint moves and the next start after the release replaces the pod; no slot runs now.

**The pill** (channel.ts, plain DOM, the stable bundle's):
- **A stable tab** on a page the live plugin is on (its script element, or the wrapper's config), for an admin (the
  shell's five PUT-able schemas, read without importing the shell, watched on the store until they arrive): `STABLE ·
  live #n` with **Live** (this tab goes live: channel set, one reload) and **Open live tab** (`window.open(<this page
  with ?dev-channel=live>, '_blank', 'noopener')`: the new tab starts with storage of its own, the parameter makes it
  live, this tab is untouched). A live script that fails to load takes the offer away. A non-admin's tab: no pill.
- **A live tab:** `LIVE #n` (`__devChannel.build`, now part of the view) with Stable ↩; when the live product hears the
  slot (`live-feed.ts` watches `/live` and calls `tellPill`, which puts the news on the page's shared state and sends
  `dev-extension:live-news`; the stable gate's listener draws), `LIVE #n · #m ready` with **Reload**, `· #m failed`
  (the tab stays on #n), `· #m building`, `· the live slot stopped`. Nothing reloads by itself (decision 6). The live
  product never draws the pill: a branch that breaks its own channel.ts does not take the way back with it.
- **`watchLiveOrFallBack`** is Phase 2's bounded wait, renamed to the plan's name and exported.
- **The lease:** a visible live tab renews the slot through `POST /tools/<ws>/extension-live/renew` (the aggregator
  forwards it) when the lease has under 60 minutes left, at most every 5 minutes (`liveRenewDue`): on each `/live`
  frame, on becoming visible, and on a 5-minute beat that exists only while the tab is visible. A hidden tab, a stable
  tab, and a live build whose product did not start never renew.

**Minify the live build? No.** Measured in docker on this tree with the tool's own config, `--cpus 2 --memory 4g`, a
`--watch` run each, three one-line saves to `index.ts` each, timed from the save to `status.json` saying ok:

| | cold | one-line save (to ok) | webpack's own | entry | gzip -6 (as serve.js sends it) | `files/` |
|---|---|---|---|---|---|---|
| unminified (as built) | 15.9 s | 4.0-4.3 s | 2.1-2.5 s | 12,709,300 | 3,097,243 | 5.5 MB |
| `minimize: true` (terser) | 39.7 s | 15.5-16.0 s | 13.7-14.3 s | 5,390,417 | 1,631,612 | 3.9 MB |

Minifying takes a one-line save past the 10 s bound (about 15.5 s before `/live` even pushes it, against 4 s), for
1.47 MB less on the wire per live-tab load: a fraction of a second on the LAN this cluster serves. terser re-minifies
the whole 12.7 MB entry on every save (its cache is keyed by the entry's content), and no faster minifier is in the
checkout (no esbuild or swc). So the live build stays unminified; a cheaper wire is Phase 8's stub loader, or brotli in
`serve.js` if a slow link ever matters.

**The Chrome rig, extended** (`scripts/livedev-p2-rig.sh`, `tests/livedev-p2-rig.mjs`): it now also builds Phase 2's
bundle (`--p2`, by default the commit before `live-plugin.mjs` was added) under this tree's version (the base and p2
trees are stamped with it, so `dist-pkg/dev-extension-<v>` is found whatever their own version); the page runs
vue-router 4.6.4's global build as shell 3.0.11's `extendApp` drives it (the address resolved onto the context before
the plugins, the first navigation a replace to it after them, and with `laterQuery` a navigation that keeps the query);
the store answers `management/schemaFor` for an admin; a scenario can seed sessionStorage, make a bundle's
`addProduct` throw, and run a flow of its own (`script`/`verify`). A second `serve.js` over a copy of the live build
whose number the rig moves, and a stand-in for dev-api's `GET /live` and the renew route, serve "#2 ready".
**Results (Chromium 131, shell 3.0.11's loader, base `be6b8105`, Phase 2 `9ee308fe`): all 22 scenarios hold**, the 15
of Phase 2 as before (with the router model; `wrapped-live` now `{active, wanted, build: 1}` and `LIVE #1`) and:

| Scenario | What it shows |
|---|---|
| `wrapped-fallen-back` | a tab that fell back, live entry through the wrapper: stable, pill fallback with the reason, the empty plugin, no live webpack runtime |
| `url-router-p2` | Phase 2's bundle: first navigation `/rig/page.html?dev-channel=live&keep=1`, router holds it, address ends `?dev-channel=live&keep=1&rig=1` (the bug) |
| `url-router` | this tree: first navigation `/rig/page.html?keep=1`, router never holds it, address `?keep=1&rig=1` |
| `live-throws-stable-first`, `-live-first` | `?dev-channel=live`, the live product throws at `addProduct`: boots 2 (and still 2 after 8 s more), one product (stable), `fallback: "the live build failed to start: ..."`, pill fallback with Retry live and Stable ↩, address without the parameter |
| `pill-offer-open-live` | an admin's stable tab: `STABLE · live #1` [Live] [Open live tab], no live runtime; Open live tab: a new tab, `{active: live, wanted: live, build: 1}`, `LIVE #1`, its address clean, the first tab untouched; Live: one reload, live; Stable ↩: one reload, stable with the offer again |
| `live-news` | a live tab `LIVE #1`, visible; it renews the lease (the aggregator's road, then dev-api's); the slot moves to #2: `LIVE #1 · #2 ready` [Reload] 102 ms after the read, no reload by itself for 3 s; Reload: one reload, `LIVE #2`, `build: 2`; the only writes were the renewals |

**Tests:** `tests/livedev-phase3.test.mjs`, 21 tests: the URL fix (the pending route, the router replace, the marker,
the throw-at-init loop with the parameter still in the next address); the UIPlugin body, its endpoint against
dev-api's proxy path and the shell's direct load; a tab's create (live-feed.ts run over stubs of the page's roads:
once per binding, only once served, 409 is present, silent in a live build, admin only, Start then follow); dev-api's
action table and `liveSlotPluginKeep` run against a fake apiserver (patch, delete on stop, the start's binding, none
there, not the holder: nothing; no UIPlugin path in server.mjs but the one name); the stop, sweep and start call
sites; the Role's rules and its install; `liveRenewDue` and the wiring (renew while visible only, never from a stable
tab or a fallen-back one); the wrapper run in a VM (live, stable, fallen back, retry, the marker, a stale marker, the
last parameter, an unknown value, refusing storage); the pill's offer, Open live tab and Live, and `LIVE #7 · #8
building / failed`, `#9 ready` with Reload, `the live slot stopped`; no host function kept as a property in
live-feed.ts and channel.ts; no aggregator change; the size. `tests/livedev-p3-share.mjs` measures Phase 3's pieces of
dev-api for the 20 tests that pin its size. Adjusted: Phase 1's start harness and `/live` answer stub the new names;
step 10's sweep harness stubs `liveSlotPluginKeep`; Phase 2's stand-in window has `addEventListener`,
`dispatchEvent` and `open`, and its pinned list of install sites gains `live-feed.ts:createLivePlugin` (also in
`page-write-sites.mjs`). **1,751 of 1,751 pass** (1,730 before).

**Sizes:** dev-api 921,645 bytes unpacked (+5,247: 4,411 in its whole pieces, 836 scattered) and 327,253 as the PUT
carries it (+1,732 on 325,521, of 900,000). ui-aggregator-api (91,420 as sent, 580 left) and external-services-api
unchanged, byte for byte. The page's main file 5,390,550 bytes minified (+15,556 on Phase 2's 5,374,994): the pill and
the URL fix in channel.ts, live-feed, live-plugin, and the Tools entry. The live entry 12,709,300 bytes unminified.

**Rollout:** the owner pushes `main` and releases with `publish-local.sh`. dev-api's pod rolls (its source changed);
the first admin page of the release writes the Role and RoleBinding in `cattle-ui-plugin-system` and the new
`lte-extension-live` App definition (only that App; the others' fingerprints are unchanged). Nothing else happens
until the owner presses Start on a dev-extension-priv workspace's Tools. **Rollback:** Stop (dev-api deletes the
UIPlugin; every tab is back to the released bundle alone on its next load); by hand, `kubectl -n cattle-ui-plugin-system
delete uiplugin dev-extension-live`; for the release, publish 0.3.805's code as the next version. The Role and binding
are left behind, harmless (they grant only get, patch and delete on that one name); delete them by hand. A live tab
left over goes back with Stable ↩, `?dev-channel=stable`, or `?safemode`.

**The live check** is `scratchpad/mob/livep3.mjs` (written, not run): `--read-only`, `--exec`, `--flips`, `--keep`,
`--anyway`, `--setup-minutes`, `--build-minutes`. Read-only first (Phase 3 in the installed bundle and dev-api, the
Role and its binding, the App's wrapper, no UIPlugin, `/live` off, the throwaways' names free); then a throwaway
`lte-dx-p3-check` on dev-extension-priv; the slot started by driving the page's own Start (the Tools strip's "Live
build"), `/live` to ok #1, the CR created by the tab (timed from ok #1; its body), `/v1/uiplugins` listing it (timed
from its creation, Appendix B (a)) and what the anonymous listing shows (B (b)); with `--exec` a `data-testid=
"live-marker"` made at product start in the throwaway's `main.ts`; a stable tab with the offer, no marker, entry.js
fetched and no live runtime; Open live tab: `{active: 'live', wanted: 'live', build: n}`, the marker, My Work, Focus
after a route change, a review rail moving on a filed finding, a scratch conversation's terminal echoing; ten flips each
way with the UIPlugin, the Role and dev-api's ConfigMap unchanged; with `--exec` a syntax error (the pill's `#m failed`,
still LIVE #n after a reload), the fix (`#k ready`, nothing reloading by itself, Reload to #k), a throw at init with
`?dev-channel=live` (exactly one reload by the frame's navigations, the reason, no parameter, no further reload in 20
s; then the throw removed and Retry live); Stop from the page (the CR deleted by dev-api, timed; the namespace gone;
the live tab stable at once with no reload; the Extensions page with no growl); then the cleanup (Stop, the CR if
left, findings, throwaways, tokens proven this run's, the new tab closed, tab A on about:blank). Not covered: a local
sign-in with the channel live (Phase 2's `--signin` pattern applies unchanged).

**`.claude/rules/live.md`, proposed for ai-skills-priv** (not applied: Phase 3 does not change that repository). A rule of
the seed, `rancher-dashboard/seed/rules/live.md`, laid out by layout.mjs only where `bin/live` is (a checkout of
codyrancher/dev-extension-priv; the same `liveRepo` test as `bin/live`'s hook below):

```markdown
# The live build of this extension

This workspace is a checkout of codyrancher/dev-extension-priv. While the owner holds the live slot on it, every
save under `pkg/dev-extension/` is built again in seconds and served to any browser tab whose channel is live.

## What is live, and what is not

- **Live:** the page bundle, `pkg/dev-extension` as the release builds it (unminified). A tab runs it only when its
  channel is live: `sessionStorage['dev.channel']`, set by `?dev-channel=live`. Every other tab runs the release.
- **Ship only:** every service and seed - dev-api, external-services-api, ui-aggregator-api, agents-api and the
  agent seed (`boot.sh`, `terminal-tools.sh`, `tmux.conf` and the pane scripts above all), `render-core.mjs`, and
  anything an installer writes. A live build installs and reconciles nothing, by design: a change there is
  checked with `node --test` and reaches the cluster when the owner ships it. Say so in your report.
- `dev-api/automation-events.mjs` and the other B4c-pinned files stay byte for byte until that switch.

## Before any check

1. `live wait`: it returns when a build that started after your last save has finished. Exit 0 is ok; exit 1 is a
   failed build (the build before it is still served), with the first errors printed. Fix those first.
2. `live hold 10` while you measure, so a save of yours (or the owner's) does not change the build under you;
   `live hold 0` when you are done.
3. Only then open a tab.

## How to check a change in a live tab

1. A tab of your own in the shared browser, never one of the owner's: `node $WS/bin/browser.mjs --new-tab
   "<rancher>/dashboard/<page>?dev-channel=live"` (`live url <page>` prints it). The channel is per tab
   (sessionStorage), so only that tab is live.
2. Install your probe with `Page.addScriptToEvaluateOnNewDocument`, or wait about 40 s before the first evaluate:
   the dashboard's boot holds the main thread.
3. First assert where you are: `window.__devChannel.active === 'live'` and `window.__devChannel.build` is the
   build `live wait` printed. A tab with `fallback` set is running stable, and says why: a build that throws
   while it starts sends the tab back to stable with the reason, once, and it stays stable until asked for live
   again (`?dev-channel=live`).
4. Show the positive case first: the changed view drawing real content (rows, a finding, a reply), not a view
   that is empty either way. Then the rest. The usual rules hold: select by `data-key`, the drawer keeps hidden
   tabs mounted, never `Emulation.setDeviceMetricsOverride`, an `AbortSignal.timeout` on every fetch, scratch
   workspaces and conversations for anything that writes, read the thinking toggle first and restore it.
5. Close your tab, `live hold 0`, and report the build number you checked.

## Never

- start, stop or renew the slot (`tools start extension-live` from here is refused), switch the owner's tabs, or
  ship: those are the owner's (decision 3);
- touch UIPlugin `dev-extension-live` or anything in `cattle-ui-plugin-system`;
- run webpack, `yarn build-pkg`, `publish-local.sh` or `install-local.sh` here.
```

**`bin/live`, Phase 3's patch to Phase 1's proposal** (above, "Phase 1, as built"): `live` says whether the live
UIPlugin is there, and `live url <page>` prints a live-tab address for a page, so an agent never builds one by hand.

```diff
@@ show() {
       if (b.why) console.log("  " + b.why);
+      // Phase 3: whether tabs can load the build yet (the owner's tab makes the UIPlugin once a build is served).
+      if (j.plugin) console.log("  live UIPlugin: " + (j.plugin === "present" ? "there: a tab with ?dev-channel=live runs this build" : j.plugin === "absent" ? "not yet: the owner's next page makes it" : j.plugin));
       for (const e of b.errors || []) console.log("  " + (e.file ? e.file + ": " : "") + String(e.message).split("\n").slice(0, 8).join("\n    "));
@@
-#   live url          where the build is served: in the cluster, and the path through Rancher
+#   live url [page]   where the build is served: in the cluster, and the path through Rancher; with a dashboard
+#                     page (dev/c/_/my-work), the address of that page in a live tab
@@
   url)
-    slot | node -e '
+    slot | node -e '
       let s = ""; process.stdin.on("data", (d) => s += d).on("end", () => {
         const j = JSON.parse(s);
         if (!j.tool || !j.tool.url) { console.error("live: nothing holds the slot"); process.exit(2); }
         console.log("in the cluster:  " + j.tool.url + "/entry.js   (and /status, /events, /log/<n>)");
         console.log("through Rancher: <rancher>" + j.tool.entry);
-      })' ;;
+        const page = String(process.argv[1] || "").replace(/^\/+/, "").replace(/^dashboard\//, "");
+        if (page) {
+          // The parameter sets the tab's channel and is taken off the address; the tab stays live until Stable.
+          const sep = page.includes("?") ? "&" : "?";
+          console.log("a live tab:      <rancher>/dashboard/" + page + sep + "dev-channel=live   (open it with bin/browser.mjs --new-tab)");
+        }
+      })' "${2:-}" ;;
```

**Left for later phases:** the Live tab in the drawer and its reload prompt (Phase 4: the pill is the prompt for now);
type errors in the build's status; the release Job sharing the slot (5b); a faster wire (Phase 8's stub loader).

### Phase 3b: the offer's fix, and live dev in the Dev menu

- **Changes:** the pill's offer, which never drew in the real dashboard on 0.3.806 (found live: an admin's stable tab with the live
  plugin on the page, the five admin schemas PUT-able, no pill); and a Live section in the Dev dropdown, so the owner starts, follows,
  switches and stops live dev from there (the owner asked: "let's make it so we can initiate live-mode using the dropdown").
- **Verified live, positive first:** the dropdown's Live section in an admin's stable tab; Start on a throwaway; the section's progress to ok;
  Switch this tab to live (one reload, live on #n, the marker); Back to stable (one reload); the pill's offer in a stable tab, and Open live
  tab; then Phase 3's flips, broken build, throw at init, and Stop (from the dropdown) with no growl.
- **What could break:** every Dev page's header (the dropdown is DevShell's); the gate's offer. **Rollback:** the release recipe; the pill
  and `?dev-channel=stable` are untouched ways back.

#### Phase 3b, as built (2026-11-16; committed on `mine-step`, not pushed, not released, not live-checked yet)

One release, page code only: no dev-api, external-services-api, ui-aggregator-api (its 580 bytes untouched), seed, workspace App or tool
App change.

**First, the offer that never drew.**
- **Why** (shell 3.0.11, read in `node_modules`): `management/schemaFor` is a getter whose value is a function
  (`plugins/dashboard-store/getters.js:277`), and it throws "Schemas aren't loaded yet" while `state.types.schema` is absent (`allowThrow`
  defaults to true). The schemas come with `loadManagement`, which the clusters guard starts on the first navigation
  (`config/router/navigation-guards/clusters.js:51`), after every plugin has loaded. So in 0.3.806 the gate's `offerLive` asked `adminNow`
  at plugin load, the call threw, `offerLive` left before it set its `store.watch`, and `stableMayStart`'s catch around the offer
  swallowed it: no offer, ever, on that page. The rig passed because its store stand-in answered with an admin's schemas from the start
  and re-ran every watcher on any change. Whether a watcher through `schemaFor` would run again once the schemas arrive depends on how
  the shell caches them (`registerType` puts a plain object into reactive state); nothing should lean on that.
- **The fix: the signal is the shell's root state `managementReady`** (`store/index.js:242`, false until `managementChanged`, :650,
  commits `ready: true` from `loadManagement`, :918, after `management/loadSchemas` has answered; false again on logout, :1205).
  `channel.ts` exports `whenManagementReady(store, then)`: `then` at once if the flag is set, else a `store.watch((state) =>
  !!state.managementReady, ...)` that stops itself and runs `then` once. `adminNow` is asked once, inside it, and now catches. The offer
  and `live-feed.ts`'s `whenAdmin` (the stable tab's follow of `/live`, the same shape) both wait on it. No timers.
- **The other watchers:** `whenSignedIn` (channel.ts) and `whenLoggedIn` (dashboard-app.ts) watch `auth/loggedIn`, a value getter over the
  auth module's reactive state: fine. `overlay.ts`'s drawer restore watches `isAdminUser(store.getters)`, the same shape, outside this
  phase: it starts from `whenDashboardStore` after the app mounts, which on a Dev page is after `loadManagement`; left as it is, noted.

**The rig, made to fail where Rancher failed** (`scripts/livedev-p2-rig.sh`, `tests/livedev-p2-rig.mjs`):
- the page's store now has the shell's reactivity at its worst: `store.watch` is the page's own Vue `watch` (as Vuex 4's is); the root
  state's `managementReady` and the auth state are `reactive`; `management/schemaFor` throws before `loadManagement` and reads, after it,
  schemas kept outside anything reactive; `loadManagement` runs 150 ms after the first navigation (and after a local login);
- `--p3 <commit>` builds Phase 3 as released (by default the parent of the commit that added `live-menu.mjs`: 0.3.806, `83882588`);
- `pill-offer-p3` on that bundle: the store ready and the five schemas PUT-able, as the live diagnostic read them, and **no pill** (the bug,
  reproduced); `pill-offer-open-live` on this tree: the offer once the store has loaded, and the tab follows `/live`;
- the baseline comparison ignores a component's `__scopeId` (a hash of its file, which moves with any edit to DevShell.vue).

**Live dev in the Dev dropdown** (`components/LiveMenu.vue`, rules in `live-menu.mjs`):
- **Where:** pages/DevShell.vue's brand dropdown ("Dev ⌃"), between Focus and the person's name. Mounted only while the menu is open.
- **Who:** admins only (decision 5): `$store.state.managementReady` first, then the shell's `isAdminUser` inside a try. Inside the Dev
  product the store has loaded before DevShell renders, so this is true at once; the flag makes it move if it is not. Anyone else gets
  nothing new, and nothing follows `/live` for them.
- **What it says, from `/live` as dev-api's hub pushes it** (`liveMenuView`):

| State | Title · detail | Entries |
|---|---|---|
| no record yet | Live dev · reading the live slot | - |
| nothing holds the slot | Start live dev · on an experiment workspace (or "no experiment workspace yet: make one") | one ▶ entry per leased dev-extension-priv workspace from the registrar rows, New experiment |
| Start pressed, `/live` not yet bound | Live · ws · starting | - |
| held, no build served | Live · ws · starting / waiting: why / building #1 / #1 failed: first error | Open ws, Stop live dev |
| held, serving | Live #n · ws · ok #n (· building #m, · #m failed: error, · making the live UIPlugin) | Switch this tab to live, Open live tab, Open ws, Stop live dev |
| stopping | Live · ws · stopping | - |
| a live tab | Live #n (· #m ready, · #m building, · #m failed, · the live slot stopped) | #m ready · reload (only then), Back to stable |

  Switch and Open live tab wait for the UIPlugin (`plugin` not `absent`): a tab switched before it exists would only fall back to "not
  running". A live tab never offers Start, Stop or New experiment: those are a stable tab's (a live build installs nothing).
- **How Start is shared:** `live-feed.ts`'s `startLiveSlot` is the one start: `POST /tools/<ws>/extension-live` through the aggregator,
  then `followSlot`, whose one `/live` watch creates the UIPlugin once per binding when the first build is served. WorkspaceTools.vue and
  LiveMenu.vue both call it; nothing else in the page calls `startTool` with the live kind (a test holds it). `stopLiveSlot` is the Stop
  of both. **New experiment** (`newLiveExperiment`): the name typed, `lte-` in front as the Create Workspace dialog names one
  (`identityLeasedName`), checked by `workspaceNameError`, made by the dialog's own `createWorkspace` (dev-api's `POST /workspaces`, body
  `{name: "lte-<typed>", app: "lte-workspace", title: "", repo: "codyrancher/dev-extension-priv"}`), then the same `startLiveSlot` on the
  name dev-api answered. The tool waits for the new checkout's dependencies, so the section says "waiting" meanwhile.
- **The tab's moves are channel.ts's**, exported for it: `switchToLive` (the channel set in this tab's storage, the reload marked, no URL
  parameter), `openLiveTab`, `backToStable`, `reloadPage`. The pill stays the guaranteed way back: the dropdown is drawn by whichever
  product runs the tab, the branch's own in a live tab.
- **Styling:** the dropdown's own look restated in LiveMenu's scoped styles (the popover is teleported out of `.dev-root`, and a parent's
  scoped rules do not reach a child component): 13 px rows with the menu's padding and hover, an 8 px status dot in the pill's magenta,
  amber or red, a muted 11 px heading. Every button row sets `line-height: 1.4` against Rancher's 40 px button rule, and so does DevShell's
  `.dev-top__item` now, which made Back to Rancher twice the links' height. Under 760 px every row is at least 44 px, and every row is
  `border-box`, so a link row and a button row are one height (the rig measured the link at 56 px against the buttons' 44). The section
  has a width of its own (280 px, less on a narrower phone): the popover is placed from the width it has when it opens, and the rig found
  a section that grew with `/live`'s words pushing the menu past a 390 px window's right edge (left 61, right 419).

**Tests:** `tests/livedev-phase3b.test.mjs`, 15 tests: the store as modelled, the offer once the store is ready (and none for a
non-admin, and at once where it had loaded), the feed's follow, no `store.watch` through the schemas; the section's states (no slot,
starting, waiting, building, failed, serving, the UIPlugin absent, stopping, a live tab, a non-admin); LiveMenu.vue's own script run over
the real channel.ts, live-feed.ts and live-menu.mjs: Start is one tools start and one UIPlugin creation, also with the Tools strip pressing
Start again; New experiment's body on the wire through the real `createWorkspace` and `requestWorkspace`; the name it waits on never
outliving the slot; Switch one reload with no parameter, Open live tab, Reload and Back to stable; the browser traps (no host function as
a property, `open` on the window, `window[id]` named access never taken for a live tab); where it is drawn. `tests/shell-store.mjs` and
`tests/live-page.mjs` are the store and the page, shared with Phase 3's test (moved out of it; its stubs gained the new imports).
**1,766 of 1,766 pass** (1,751 before). Phase 3's 21 assert what they did, on the shared store: their `becomeAdmin()` is now the
store's `loadManagement`, which is why they still pass and 0.3.806's `channel.ts` fails the pill's one there.

**The Chrome rig: all 27 scenarios hold** (Chromium 131, shell 3.0.11's loader; base `be6b8105`, Phase 2 `9ee308fe`, Phase 3 `83882588`):
Phase 3's 22 as before, on the new store, and:

| Scenario | What it shows |
|---|---|
| `pill-offer-p3` | 0.3.806's bundle, an admin's stable tab with the live plugin: the store ready and the five schemas PUT-able, `{active: stable, wanted: stable}`, and no pill: the bug as Rancher showed it |
| `pill-offer-open-live` | this tree, the same tab: `STABLE · live #1` [Live] [Open live tab] once the store loaded, the tab following `/live` (4 reads); the rest of Phase 3's flow as before |
| `menu-start` | DevShell.vue mounted from the stable product; "Dev ⌃": `Start live dev` listing `lte-rig` and not the rancher/dashboard workspace, New experiment; Start: one start (the aggregator's road, 404 in the rig, then dev-api's); `Live · lte-rig · starting`, `building #1`, `Live #1 · lte-rig · ok #1 · making the live UIPlugin` with no switch, the tab's one UIPlugin POST, then `ok #1` with Switch, Open live tab, Open lte-rig, Stop; Stop: one stop; nothing reloaded, no Vue error |
| `menu-switch` | `Live #1 · lte-rig`; Switch this tab to live: one reload, `{active: live, wanted: live, build: 1}`, address clean; the live product's menu `Live #1` [Back to stable]; the slot to #2: `#2 ready` [#2 ready · reload] [Back to stable] and the pill `LIVE #1 · #2 ready`, nothing reloaded in 3 s; Back to stable: one reload, stable, the stable menu again; no write of the slot's |
| `menu-non-admin` | the menu opens with Dev, Focus, Back to Rancher and no Live section; the store loaded, not an admin; no `/live` read |
| `menu-phone` | 390 px: the menu at left 61, right 341 (it was 419 before the section had a width of its own), nothing in it past the edge, every row 44 px (the link was 56 before `border-box`), a long first error wrapped |

What the rig cannot show: Rancher's own stylesheet (its 40 px button line-height; the live check measures the rows in the dashboard),
Rancher's guards, a socket push (the rig's page polls on `visibilitychange`), and the real dev-api's answers to Start, Stop and New
experiment.

**Sizes:** the page's main file 5,405,117 bytes minified, +14,199 on 0.3.806 built the same way (5,390,918): LiveMenu, live-menu.mjs, the
two live-feed functions and the menu's styles. The live entry 12,715,342 bytes unminified. dev-api, external-services-api and
ui-aggregator-api unchanged, byte for byte (their generated files did not move; dev-api 921,645 bytes unpacked, 325,516 as its payload;
ui-aggregator-api 88,533 with its 580 bytes of budget untouched).

**Rollout:** the owner pushes `main` and releases with `publish-local.sh`. Page code only: dev-api's ConfigMap is unchanged, so no pod
rolls. **Rollback:** publish 0.3.806's code as the next version; the pill, `?dev-channel=stable` and `?safemode` are untouched.

**The live check** is `scratchpad/mob/livep3b.mjs` (written, not run): `--read-only`, `--exec`, `--via-new`, `--flips`, `--keep`,
`--anyway`, `--setup-minutes`, `--build-minutes`. Read-only first (Phase 3b in the installed bundle; Phase 3's dev-api, Role, binding and
wrapper; no UIPlugin; `/live` off; the throwaway's name free: no setup, no Installation, no namespace). Then, positive first, tab A on My
Work: its rows, and "Dev ⌃" showing the Live section with Start live dev and New experiment, its rows the links' height; the throwaway
`lte-dx-p3b-check` (made as the dialog makes one, or with `--via-new` by the dropdown's New experiment), started from the dropdown's list;
the section's progress timed to ok #1; the UIPlugin made by the tab and listed; with `--exec` the marker; Switch this tab to live in tab A's
dropdown: one reload by the frame's navigations, `{active: 'live', wanted: 'live', build: n}`, the marker, the pill, no parameter, My
Work's rows; the live dropdown's Live #n, and Back to stable: one reload, stable; the fix itself, the pill's offer in that stable tab (timed
from a reload) and Open live tab into tab B; Phase 3's flips, with `--exec` the broken build (the pill and the live dropdown both say "#m
failed", and "#k ready · reload" after the fix, pressed in the dropdown) and the throw at init; Stop live dev from tab A's dropdown (the
UIPlugin deleted by dev-api, timed, the section back to Start live dev, tab B stable at once, no growl on the Extensions page). Cleanup as
Phase 3's: the throwaway, its proven tokens, tab B closed, tab A on about:blank, the drawer kept shut.

#### Phase 3 and 3b, verified (0.3.806, 0.3.808)

- 0.3.806: Start from a dev-extension-priv workspace's Tools had `/live` ok #1 in 25.8 s; the owner's tab created UIPlugin
  `dev-extension-live` 0.0 s after ok (version 1.0.0, `direct`, `noCache`, the tool's `entry.js` through the service proxy), listed by
  `/v1/uiplugins` 1.5 s later; dev-api's Role `delete,get,patch` on that name only, no `create`. A stable tab downloaded `entry.js` and
  evaluated none of it. **The pill's offer never drew:** `adminNow` called `management/schemaFor` at plugin load, which throws until
  `loadManagement` runs on the first navigation; the catch swallowed it before any watch was set. The rig's store was reactive.
- 0.3.808 (Phase 3b): the offer waits for the shell's root `state.managementReady` and asks once (the rig now models the shell's
  store and reproduces the bug on 0.3.806); and live dev moved into the Dev menu (LiveMenu.vue). On throwaway `lte-dx-p3b-check`:
  - the menu's Live section (admins only), idle, offered the throwaway; Start went starting -> building #1 -> Live #1 in 27.1 s; the
    tab made the UIPlugin 0.1 s after ok, listed 1.6 s later; a marker edit served #2 5.2 s after the save;
  - Switch this tab to live: exactly one reload (522 ms), `{active: live, build: 2}`, the marker drawn, `LIVE #2`, no parameter left,
    My Work drawn; Back to stable from the live menu: one reload, none of the branch evaluated;
  - the pill's offer `STABLE · live #2` drew 0.6 s after a reload; Open live tab gave a live tab B with the marker, tab A untouched;
  - ten flips each way in tab B, each one reload (stable about 300 ms, live about 540 ms), no install (UIPlugin, Role, dev-api
    ConfigMap resourceVersions unchanged);
  - a syntax error: `failed #3` while #2 served; the pill and the menu said "#3 failed", a reload stayed on #2; the fix: "#4 ready ·
    reload" in both 5.2 s after the save and nothing reloaded by itself; the menu's reload gave LIVE #4;
  - a bundle that throws at init, opened with `?dev-channel=live`: exactly one reload, to the address without the parameter, stable
    with "the live build failed to start: livep3b: thrown at init" and Retry; the throw taken out, Retry live gave live on #6;
  - Stop live dev from the menu: dev-api deleted the UIPlugin (37 s, its sweep), `/live` off, the tool's namespace gone, the menu idle
    again; tab B fell back to stable at once with no reload; the Extensions page showed no growl.

### Phase 4: the Live tab in the drawer

- **Changes:** `components/AgentPanel.vue` gains the pinned tab; `GlobalConversations.vue` the row; Ask, Build log, Changes, the reload
  prompt; admin only.
- **Verified live, positive first:** from a stable tab, the Live tab's build number equals `/live` and the tool's `/status`; Ask in a scratch
  experiment conversation draws the reply; a save shows `#n+1 ready · reload` in the live tab within the push's latency, and no tab reloads by
  itself (decision 6). A hidden tab makes no requests (`window.__devCalls` while hidden).
- **What could break:** the drawer, which every page has. **Rollback:** the release recipe.

#### Phase 4, as built (2026-11-16; committed on `mine-step`, not pushed, not released, not live-checked yet)

One release, page code only: no dev-api, external-services-api or ui-aggregator-api change (their generated files did not move;
the aggregator keeps its 580 bytes), no seed, workspace App or tool App change. And, apart from it, a branch of ai-skills-priv
(`live-dev`, not pushed) with `bin/live` and the live rule.

**The Live tab** (`components/LivePanel.vue`, rules in `live-panel.mjs`, roads in `live-tab.ts`):
- **Where:** a pinned first tab, "Live", in the drawer's ConversationTabbed (AgentPanel.vue): its weight is one more than the
  conversations', its header is its own (a status dot and "Live", and in a live tab "· #n ready"), so it has no rename, fork or close.
  It is drawn once the drawer's first read of the conversations has settled (`liveReady`): drawn before, it was the strip's only tab,
  the strip selected it as its first, and that choice was written over the tab the browser remembered. A remembered Live tab is
  honoured like a conversation. The phone list (GlobalConversations.vue) has a "Live" row above the conversations that opens the same
  view as a layer of its own, back closing it as a conversation's does.
- **Who:** the drawer and the phone list are an admin's already; inside, the section asks again (`managementReady`, then
  `isAdminUser`, LiveMenu.vue's own check), and nothing else of the tab draws or reads unless it says so (`menu.show`).
- **What it says:** the Dev menu's Live section itself, `LiveMenu.vue` with a new `inline` prop (the tab's width, its moves in a row),
  so every state and move is live-menu.mjs's: Start on an experiment, New experiment, Switch this tab, Open live tab, `#n ready ·
  reload` in a live tab (only then; nothing reloads by itself, decision 6), Back to stable, the experiment's page, Stop. LiveMenu now
  emits `view` and `record`, which the tab draws its dot from and reads its log and diff by, so /live is followed once.
- **Under it**, while a workspace holds the slot: Ask, and four views, Conversation, Build log, Changes and Ship.
  - **Ask** sends to the experiment's conversation through dev-api's workspace service, the road the Review tab sends a comment by:
    `POST /workspaces` (api.ts sends it through ui-aggregator-api, already on its allowlist), body `{name: <slot's workspace>, create:
    false, message: {title: "Live dev", prompt: <question>, context: "Asked from the Live tab of the Dev extension's drawer, which
    sends this line with the question: <context line>.", from: "live", find: "any", open: "send"}}`. dev-api finds the conversation
    titled Live dev, else the workspace's own newest (conversation-pick.mjs), else makes one (`p-<ws>_live-<n>`); types into a running
    pane, or queues for a stopped one and starts it; refuses one waiting on the person's answer (409, said under the box). The context
    line, drawn under the box as it will be sent: `route /dev/c/_/focus · this tab stable 0.3.809 · the slot serves #44`, or `this tab
    live #44` in a live tab (the slot's build named too when it is another). It goes as the message's `context`, which the agent is
    given with the question and the chat does not draw. The conversation it went to is drawn under the box (PodTerminal, chat first).
  - **Build log:** dev-api's tool log route, `GET /tools/<ws>/extension-live/logs?tail=400` (the `build` container, as `tools logs`
    reads it), colour codes out, with /live's first error of the newest compile above it. The first error is the newest compile's:
    LiveDonePlugin prints `[extension-live] #n failed ...` then each error, so when the newest outcome in the log is a failure the line
    after it is marked (and scrolled to); an older failure fixed since is not.
  - **Changes:** the branch's diff against `origin/main`, read in the workspace's pod by the Review tab's road (workspace-tools.ts
    `readInWorkspace`, an exec as the checkout's owner); **no dev-api route was needed**. The script (`liveDiffScript`) diffs the
    working tree against `git merge-base origin/main HEAD`, adds up to 40 untracked files, names changed `*.generated.ts` without
    drawing them, counts ahead and behind, and cuts the diff at 1.5 MB (the file the cut fell in is left out whole). It is drawn with
    the PR tab's components (`pr/diff.ts`'s parseHunks and highlighting, `code/CodeView.vue`), and split into files by
    `workspace-diff.mjs`, which is WorkspaceReview's parser moved out so the two tabs share it. A banner names the changed files that
    are ship-only (services, seeds, their generated files).
  - **Ship:** a placeholder saying it comes in Phase 5. Nothing to press.
- **No timers, nothing read out of sight.** The tab keeps no timer. It reads only while it is in front of somebody (`shown`: the drawer
  open on it, or the phone's view open; and the browser tab visible): the open view once when it is looked at, the log again when the
  slot's compile moves (`liveStamp`), the diff again when a save makes a new build (`liveSaveStamp`), and on coming back what moved
  meanwhile. The drawer's own 12 s beat for its conversations' dots (and the phone list's) now skips a hidden tab too, so a hidden tab
  with the drawer open makes no request; that is the one change to existing behaviour.

**ai-skills-priv, branch `live-dev`** (one commit on `origin/main` 3e85831, not pushed; its upstream unset so a bare `git push` goes
nowhere):
- `rancher-dashboard/seed/bin/live` (key `bin/live`), Phase 1 and 3's drafts checked against the routes: `live` (who holds the
  slot, the build's state, what is served, whether the live UIPlugin is there), `live wait [min]` (a build that started after the
  newest file under pkg/dev-extension, ok 0, failed 1, not this workspace's 2, timed out 3), `live log [n]` (`.live/build.log`, colour
  out), `live url [page]` (where the build is, and a page's address in a live tab, `dev/c/_/my-work` by default), `live hold [min]`.
  Routes: `GET /live`, `POST /live/hold/<min>`, and for `live url` the slot's own `/status` through `$RANCHER_URL`'s proxy, asked
  with the workspace's `RANCHER_TOKEN` (in a header from a file descriptor, never on curl's command line): only a 200 there means a
  tab of the shared browser, signed in by rancher-login.mjs to that origin, can load the build. Otherwise it says there is no live
  tab from here and exits 3. It starts, stops and switches nothing (decision 3). `DEVAPI`, not `API`, which is the Rancher in a
  workspace. Tried in docker against a stand-in for dev-api and Rancher's proxy: every verb, its exits, a refused hold.
- `rancher-dashboard/seed/rules/live.md` (key `rules/live.md`): what is live and what is ship-only; after each change the affected
  tests, `live wait`, `live hold 10`, a live tab of its own, `live hold 0`, then report **ready** with the build number checked, and
  never publish. How it opens the tab: `live url <page>`; `node /workspace/bin/rancher-login.mjs`; one script with `withBrowser`
  (bin/cdp.mjs), which opens a new tab of its own and closes it when the script ends, waits for `__devChannel` rather than evaluating
  during the boot, and asserts `active: 'live'` and the build first. When `live url` says none, it does not work around it: it says
  in its report that the change was not seen in a live tab and the owner should look.
- `layout.mjs` lays both out only when the checkout's `origin` (read from `.git/config`, not by running git, which refuses a tree
  another user owns) is codyrancher/dev-extension-priv, in any of its URL forms. **The proof:** `tests/layout.test.mjs` (outside
  `rancher-dashboard/`, so in no seed) builds the seed as dev-api's seedKeyFor does and lays it out: a dev-extension-priv checkout
  gains `bin/live`, its `.home/.local/bin` link and the rule in the tree and the checkout, and nothing else changes; a rancher/dashboard
  checkout, a tree with no clone, a fork of another owner, the public dev-extension, dev-extension-priv as `upstream` only and a
  non-GitHub host are byte for byte what they are without the two files (4 tests, all pass; with the gate taken out, the second
  fails). And a dry run of `origin/main`'s seed and layout against the branch's, over four trees: rancher/dashboard (origin the fork),
  no clone, harvester-ui-extension: 183 files laid out each, identical; dev-extension-priv: 183 -> 186, adding exactly
  `.claude/rules/live.md`, `dashboard/.claude/rules/live.md`, `bin/live` and the `.local/bin/live` link.

**Tests:** `tests/livedev-phase4.test.mjs`, 14 tests, LivePanel.vue's, LiveChanges.vue's and LiveMenu.vue's own scripts run over
the real live-panel.mjs, live-menu.mjs, live-tab.ts, workspace-service.ts and channel.ts with stubs of the roads: the tab's states
equal the Dev menu's view for each record, and its header's dot; in a live tab `#9 ready` with the reload button and no reload by
itself; Ask's request on the wire (one POST, its body, the context line, a 409 said and the question kept) and its rules; admins only
(nothing drawn, followed or read for a non-admin or before the store loads); no timer from first record to last, nothing read while
hidden or not in front, once on coming back (and the drawer's beat gated); Changes read once per save and never out of sight; the
log's first error; the diff script run against a real git checkout (committed, uncommitted, untracked with a space in its name,
generated named not drawn, ahead 1 behind 1, no origin/main, no checkout) and the cut; where it is drawn; no host function kept as a
property. `tests/live-page.mjs`'s document gained `removeEventListener`. **1,780 of 1,780 pass** (1,766 before).

**The Chrome rig** gained `drawer-live` (the drawer opened by its own chord on the stable product, with vue-router's context put on
the app stand-in the drawer adopts, as Rancher's app has it): the Live tab first and in front with the section's `failed` dot; the
Dev menu's section inline; the context line; the log with the first error marked and /live's above it; Changes saying why there is
nothing (no workspace pod in the rig); Ship's placeholder with nothing to press; hidden by the page's own visibility for 13 s, past
the drawer's 12 s beat, while the slot moved to #3: no request (the rig's hub-less event stream retrying aside); shown again, #3 and
the log read again; Ask: one POST through the aggregator's road (404 in the rig) and then dev-api's, the same body, the context as it
read when sent; no reload, no page error. **All 28 scenarios hold** (the 27 of Phase 3b as before).

**Sizes:** the page's main file 5,437,762 bytes minified, +23,497 on this commit's parent built the same way (5,414,265): LivePanel,
LiveChanges, live-panel.mjs, live-tab.ts, workspace-diff.mjs and their styles. dev-api (921,645 unpacked, 325,516 as its payload),
external-services-api and ui-aggregator-api (88,533, its 580 bytes untouched) unchanged, byte for byte. In ai-skills-priv: `bin/live`
8,843 bytes, the rule 5,151, layout.mjs +1,394 (30,749).

**Rollout:** the owner pushes `main` and releases with `publish-local.sh`; page code only, so no pod rolls. ai-skills-priv's
`live-dev` is the owner's to push to `main` when wanted: it reaches every workspace's layout within minutes, and changes the files of
dev-extension-priv checkouts only. **Rollback:** publish 0.3.808's code as the next version; for ai-skills-priv, revert the commit.

**The live check** is `scratchpad/mob/livep4.mjs` (written, not run): `--read-only`, `--exec`, `--skills`, `--keep`, `--anyway`,
`--setup-minutes`, `--build-minutes`, `--reply-minutes`. Read-only first (Phase 4 in the installed bundle, dev-api's /live and log
route, no UIPlugin, /live off, the name free). Then on throwaway `lte-dx-p4-check`: My Work and the Dev menu's Start (positive
first); the throwaway made and started from the Dev menu; with `--exec` the marker; the drawer opened by its chord on its Live tab
(its remembered tab set to Live first, so no conversation of the owner's is drawn), the build number equal to /live's and the
tool's `/status`; Ask typed into the visible Live tab's box: one POST /workspaces through ui-aggregator-api, the setup naming the
conversation, the reply drawn; the Build log (and with `--exec` a syntax error marked and fixed); Changes with the marker's diff;
Ship; a live tab B from the tab's Open live tab, its drawer's Live tab, and with `--exec` a save giving `#k+1 ready · reload` with
nothing reloading by itself; tab A hidden across a whole minute (tab B to the front, or the page's visibility where headless Chrome
keeps A visible) with no request of the extension's by CDP's network events and `__devCalls.report(1)`; with `--exec --skills`
`bin/live` and the rule in the throwaway's tree and `live` answering; Stop from the Live tab. Cleanup: Stop, the UIPlugin if left,
the drawer shut in both tabs and its remembered state put back, the throwaway and its proven tokens, tab B closed, tab A on
about:blank.

**Left for later phases:** Ship (5a-5c); the backend banner of §11 (a changed piece set to stable) waits for the backend switches
(6b); a status dot in the phone list's Live row.

#### Phase 4, verified (0.3.809)

- On throwaway `lte-dx-p4-check`, started from the Dev menu (`/live` ok #1 27 s after the press, the tab made the plugin): the drawer's
  chord opened it on its pinned Live tab, first and in front, saying what the Dev menu says (`Live #2 · lte-dx-p4-check · ok #2`), its #2
  equal to `/live`'s serving and the tool's own `/status`; no button at Rancher's 40px line-height. The context line read `route
  /dev/c/_/my-work#reviewing · this tab stable 0.3.809 · the slot serves #2` (the script expected no `#reviewing` anchor; the line is right).
- Ask: one `POST /workspaces` through ui-aggregator-api, "Sent to Live dev: its agent starts with it.", conversation
  `p-lte-dx-p4-check_live-1` titled Live dev; the reply drew in the Live tab's conversation 4.6 s after Send.
- Build log: #2's line, nothing marked; a syntax error: "#3 failed: ..." above the log and the first error marked; the fix: #4 ok, nothing
  marked. Changes: `main · 0 ahead · 1 file +10-0`, main.ts drawn with the marker. Ship: the Phase 5 placeholder, nothing to press.
- Open live tab from the Live tab: tab B live on #4 with the marker; after a save its Live tab said "#5 ready · reload" (header "Live · #5
  ready") 6.2 s later, nothing reloaded by itself for 10 s more, the button gave one reload into LIVE #5.
- Tab A hidden 91 s while the slot moved to #6: no request of the extension's (CDP network) and none of Rancher's; it received hub pushes
  (`/system/stats` 6, a workspace 1), which are frames, not requests. Seen again, it showed #6 in 0.5 s.
- Stop from the Live tab: the UIPlugin deleted 0.5 s after, `/live` off, the tool's namespace gone, the tab back to Start live dev.
- Not yet: `bin/live` and `.claude/rules/live.md` (ai-skills-priv `live-dev` 31f2460, gated to dev-extension-priv checkouts, test 4/4)
  wait for the owner's go-ahead to push ai-skills-priv's main, which every workspace lays out from.

### Phase 5a: rollback prepared

- **Changes:** dev-api's `GET /` answers `{api: 'ok', release}`; dev-api copies its ConfigMap's keys to `/dev-workspaces/.release/<v>/` at
  start; every version-ordered installer reads the pin (§9).
- **Verified live, positive first:** `GET /` names the release just installed; dev-api's copy exists for it (read through a dev-api route,
  not a shell). With no pin, the release itself installed as before: every label moved. Then the pin, on a quiet moment: a pin naming the
  current release makes the next load write nothing and say "pinned"; deleting it restores the rule.
- **What could break:** the install step of every load, and so every later release. **Rollback:** delete the pin; the release recipe.

#### Phase 5a, as built (2026-11-16; committed on `mine-step`, not pushed, not released, not live-checked yet)

One release: dev-api (its route, its loader, a module), the page's installers, Settings and the Dev menu. No
external-services-api or ui-aggregator-api change (their generated files did not move; the aggregator keeps its 580 bytes), no
seed, no workspace or tool App spec, no RBAC.

**What was there (mapped on 0.3.809).**
- **Who reads dev-api's `GET /`:** its Deployment's readiness probe (`httpGet /`, every 10 s), which looks at the status alone;
  nothing in the page, the other services, the seed, `bin/tools` or the live-check scripts reads the body. So a field costs it nothing.
- **The installers that order by version** (every page function that calls `laterThan`, `olderThan` or `shouldRewrite`):
  `ensureSourceConfigMap` (the sources of dev-api, external-services-api and ui-aggregator-api, and through `refreshWorkspaceApis`
  a downstream cluster's dev-api), `ensureVersioned` (ui-aggregator-api's roles, Service and APIService), `ensureUiAggregatorApi`
  (its cheap read of the APIService's stamp ends the whole install), `ensureUiAggregatorApiService` (the gate on the served release,
  and its retries), `replaceIfStale` (the agent seed and its Deployment, through `ensureCurrent`), and `ensureDefaultApp` (the
  workspace and tool Apps, by the version in `DEFINITION_STAMP`). Everything else the page installs is create-only (`ensure`,
  `createIfAbsent`) or rewritten whatever wrote it (`ensureRules`, `ensureGithubBrowser`'s scripts), and is not ordered.

**dev-api names its release** (`dev-api/server.mjs`, rules in `dev-api/release-copies.mjs`, inlined; names `releaseCopy*`):
- `GET /` answers `{ api: 'ok', release }`. The release is read once at start, before anything else, off the process's own mount
  (`DEV_API_SOURCE_DIR`, `/seed`): its `version` key, but only while the mount's `server.mjs.gz.b64` unpacks to the server the loader
  started. The loader now says which that was, `DEV_API_SOURCE_SHA256` (the sha256 it already computed to name its copy). A mount that
  moved on between the loader's read and the server's (a second write landing at a pod's start) names no release (`''`), so GET /
  never names a release the process does not run; a loader from before this one says nothing and the release is named unverified.
- The mount is read as one generation: through the kubelet's `..data` link once, every key from the timestamped directory behind
  it, read again when a swap deletes that directory mid-read (an ENOENT), never a mix of two releases' keys.

**A copy of each release's source** under `/dev-workspaces/.release/<version>/<service>/` (the workspaces hostPath dev-api already
mounts read-write; housekeeping never takes a dotted directory). One directory per service, not the keys loose under the version, so
the three services' copies of one release sit together and each is made whole on its own:
- **dev-api's own**, by every process, 5 s after it listens: every key of its mount (`server.mjs`, the loader; `server.mjs.gz.b64`;
  `seed.json.gz.b64`; `version`). A process copies only the release it runs, so a twin or an old pod never files a copy under a release
  it did not read.
- **external-services-api's and ui-aggregator-api's**, by the Lease holder, from their ConfigMaps: dev-api's ClusterRole already
  reads every ConfigMap, so nothing is granted. Their labels first (PartialObjectMetadata, a few hundred bytes); the source is read
  only for a release with no copy yet, and only when its label and its `version` key agree. Looked at 5 s and 90 s after start (the
  page writes ui-aggregator-api's source after it rolls dev-api) and every 10 minutes; a cluster without the service (downstream has
  no aggregator) is `absent`, no failure.
- **Atomic, once:** written into `.release/.part-<v>-<service>-<pid>-<rand>/` with a `.copy.json` manifest (each key's bytes and
  sha256, when) and renamed into place, so nothing is ever written under the final name; a copy already there is kept and nothing is
  written; a second process that renames second throws its own away.
- **Swept** to the newest 10 by version order (0.3.100 after 0.3.99), the release this process runs kept whatever its age (a pin may
  put an older one back). A release is renamed to `.gone-` and then removed; a `.part-` or `.gone-` an interrupted process left is
  removed after an hour. Nothing else there is touched (5b's `lock.json` will live beside them).
- **`GET /system/releases`** (in the spec): `release`, `verified` and `why` as GET / reads them, the `mount`, `root` and `keep`,
  `pending` (its own copy still to make), `last` (what the last look did per service: `copied`, `present`, `absent`, `skipped`,
  `failed`, and why), `sweep`, and `copies`, newest first: per service when it was copied, each key's `bytes` and `sha256` as on the
  disk now, and `intact` (still what the manifest says was copied). Never the keys themselves.

**The pin** (`release-pin.mjs`, rules; `api.ts` `releasePin` and `installPinned`): the ConfigMap `dev-system/dev-release`, `pin` naming
a version, `reason` and `at` beside it for a person.
- **Read once a page load**, on `local` whatever cluster an installer writes to, as the person through Steve
  (`/k8s/clusters/local/v1/configmaps/dev-system/dev-release`), the first time an installer asks; Settings and the Dev menu get the
  same answer, not a request of their own. A 404 is no pin (said in the product's log, the page's log ring, quietly); anything else
  is unreadable, taken as no pin, and said as a note (console and log). One read for the whole pass, so two halves of one install
  never follow two answers.
- **Every version-ordered installer asks it before it reads or writes anything of its own**, right after the live build's guard:
  `if (await installPinned('<what>')) { return; }` in `ensureSourceConfigMap` (returning false, so nothing rolls), `ensureVersioned`,
  `ensureUiAggregatorApi` (before its source and its gate, which would otherwise wait minutes on a pod of the pinned release),
  `ensureUiAggregatorApiService` (its retries come back there), `replaceIfStale`, `ensureDefaultApp` (the CRDs included), and
  `ensureCurrent`, which creates the same agent objects `replaceIfStale` orders: under a pin it makes no missing one of another
  release either.
- **The rule:** no pin, or a pin naming this tab's own release, is today's rule, by version; a pin naming any other release (older or
  newer) makes that installer write nothing, and say `<what>: pinned to <v>, so this tab (<ours>) wrote nothing` once in the product's
  log. A newer tab cannot overwrite a pinned older state, and an older tab cannot write over a pinned newer one.
- **Not built (5c's):** §9's "a tab whose version equals the pin may overwrite a *later* stamp". As asked for this phase, a pin equal to
  the tab's own release keeps today's rule, so an older release's tab under its own pin still leaves a later stamp alone. Rolling the
  page's installs back therefore needs 5c to add that override, and a release can be the target of a page-side rollback only if its own
  code has it: 0.3.809 has no pin at all, and Phase 5a's release would honour a pin but not restore under one. dev-api's own source is
  restored from its copy, not by the page (§9), and that copy exists from Phase 5a's release on.
- **Where it is said:** Settings' About card (`data-testid="settings-pin"`, `data-state` none, pin, unreadable or loading,
  `data-pin`): "No release pin: installs follow the version order.", "Pinned to 0.3.810, this release: ...", "Pinned to 0.3.802: this
  tab runs 0.3.810, so it installs nothing.", or "could not be read (...)". While the pin stops the tab, a warning banner above
  everything (`settings-pin-banner`) with the installers it held back. The Dev menu's Live section, for admins, under the slot's line
  whatever the slot is doing (`dev-menu-live-pin`, `data-stops`): "pinned to 0.3.802 · this tab installs nothing", "pinned to 0.3.810,
  this release", or in a live tab "release pinned to ...". `window.__devCalls.pin()`: `{ release, read, stops, skipped }`.
- **Who writes it:** nothing in the page in this phase (no new write site in C4's table). The owner, as themselves (kubectl, Rancher's
  ConfigMap editor, the live check with their token); Phase 5c's runner and Ship tab later. No RBAC: an admin writes ConfigMaps in
  dev-system already; a person who cannot read it is told on Settings and installs as before.

**Tests** (1,799, up from 1,780; `tests/livedev-phase5a.test.mjs`, 19):
- GET /'s route, spec and the readiness probe; the release from a mount: verified, moved on, unverified, none; the shipped loader run
  on a kubelet-shaped mount with a server built from release-copies.mjs, naming its release verified.
- The mount read across a swap landing mid-read; the copy written into `.part-` and renamed (an fs that fails the test on any write
  under a final name), once (a second keep writes nothing), two processes at once (the second's thrown away), refusals; another
  service's ConfigMap only when label and key agree; the sweep (ten by version, the running one kept, renamed before removed,
  leftovers by age, `lock.json` untouched); the listing (sizes, sha256s, `intact` going false on a changed byte).
- **The static list, as C4's table is kept:** the page functions that call `laterThan`, `olderThan` or `shouldRewrite` (less those
  three) must equal the six above, and the functions that ask `installPinned` must be exactly those six plus `ensureCurrent`, named with
  its reason; each asks before any read or write, returns when pinned, and after the live guard where C4 lists it as an install site.
  The pin is fetched in `releasePin` alone, and asked by `installPinned`, Settings' `readPin` and LiveMenu's admin watcher only.
- **Byte for byte:** the installers of this tree and of 0.3.809 (read from git, `d88ec35f`; skipped where the checkout has no history)
  cut out of api.ts, ensure.ts, pod.ts and apps.ts, run over a fake Steve in four clusters (empty, an older release's, a later
  release's, one this release installed): with no pin, a pin naming this release, and an unreadable pin, the same writes, bodies and
  all, the same retries, and the same reads after the pin's one. With a pin naming another release (older and newer, each cluster): no
  write, the CRDs included, no read but the pin's, no retry, each installer named once in `pinnedInstalls()` and the log, the pin read
  once however often it is asked. A mutation (an older tab ignoring a later stamp) fails it.
- The rules of release-pin.mjs and the Dev menu's view; Settings' and LiveMenu's lines; the sizes.
- The size pins of the refactor's steps and the earlier phases measure Phase 5a's pieces out (`tests/livedev-p5a-share.mjs`: 13,289
  bytes whole, 2,111 scattered, held at 2,200), and the "about 320,000 to 327,300 as sent" pins are 340,000 now.
- **The Chrome rig** (`scripts/livedev-p2-rig.sh`, the real bundles): all 28 scenarios hold, and a 29th, `menu-pinned`, positive first:
  an admin's stable tab with no `dev-release` draws no pin line, `__devCalls.pin()` reads none and holds nothing back, the agent's
  installer writes (its namespace POST), and the pin is read once, the menu's ask included; reloaded while the rig's `dev-release` pins
  `0.0.1`, the Dev menu's Live section says "pinned to 0.0.1 · this tab installs nothing", `__devCalls.pin()` names the agent's objects
  as held back, nothing is written, and the pin is read once. The rig's shell runs main.ts's `ensureAgent` after the sign-in and
  records the product's init without running it, so `installDevResources`' installers are the node harness's above, not the rig's.
  The first run of the scenario expected those too and failed on that; nothing else did.

**Sizes:** dev-api as sent 332,605 bytes (327,253 at 0.3.809; budget 900,000), unpacked 937,045 (921,645), the loader 1,690
(1,630). ui-aggregator-api 91,420 and external-services-api unchanged.

**Rollout:** a release as usual. The first page of it rolls dev-api (its source changed), and the new pod logs `release: <v>` and,
5 s later, `kept a copy of <v>'s source in /dev-workspaces/.release/<v>/dev-api`; 90 s after it the holder copies the other two.
Without a pin every load installs exactly as 0.3.809's did, after one more GET (the pin's 404). Tabs of 0.3.809 still open read no
pin and keep their old rule. **Rollback:** delete the pin if one is set (`kubectl -n dev-system delete configmap dev-release`); the
release recipe. `.release/` can be deleted whole at any time: nothing reads it yet.

**The live check** (`mob/livep5a.mjs` in the session's scratchpad, not run): read-only first, positive first: the UIPlugin and
dev-api's label agree, the bundle has Phase 5a, `GET /` names the release, `/system/releases` has dev-api's copy of it intact and
its keys equal the ConfigMap's by sha256 (the other two reported), every version label is the release, no pin set (a pin already
there stops it, `--anyway` or not). Then three loads of Settings in the local Chrome, `--settle` seconds each: no pin (nothing held
back, Settings says so, every watched resourceVersion unchanged); the pin written as the person naming the installed release, never
another (Settings and the Dev menu say "pinned ... this release", nothing held back, nothing written); the pin deleted in a `finally`
(only while it still carries the check's reason) and a load as the first. The tab is left on about:blank.

#### Phase 5a, verified (0.3.811)

- dev-api's `GET /` answered `{api: ok, release: 0.3.811}`; `/system/releases` lists 0.3.811 running and verified, with intact copies of
  dev-api's (4 keys equal to the ConfigMap's by sha256), external-services-api's and ui-aggregator-api's sources, made at start.
- The three sources and the APIService carry 0.3.811. The agent seed and agent Deployment carry 0.3.802 (the check expected 0.3.811):
  `ensureCurrent` rewrites them only when their content changes, and the agent seed has not changed since step 21's 0.3.802. Correct.
- Three loads of Settings: no pin (none read, nothing held back, every watched resourceVersion unchanged); the pin `0.3.811` written as the
  person (Settings and the Dev menu say "pinned to 0.3.811, this release", no banner, nothing written); the pin deleted (no pin left,
  behaviour as before).
- Left for 5c (the agent's note): a pin freezes installs but the page cannot yet roll back under one: a pinned release's tab overwriting a
  later stamp (§9) is not built. 5c must build it before automatic rollback can work; dev-api's own source restores from its copies.

### Phase 5b: the release runner and Job

- **Changes:** the `ship` message template; `POST /live/shipped`; the runner on the holder; the Job; `scripts/release-site.sh` shared with
  `publish-local.sh`.
- **Verified live, positive first:** a version-bump-only release shipped from a scratch experiment: the Job's log ends with the charts push,
  `index.yaml` lists the version within 15 s, and `install-local.sh` installs it from the workstation as before. Record the Job's time and
  peak memory. Then the negative: a failing test publishes nothing, and the log is on `/live`.
- **What could break:** `charts` is force-pushed with 10 versions, so a wrong layout drops versions. **Rollback:** publish from the
  workstation as today; the `refactor-backup-charts` tag holds the old layout.

#### Phase 5b, as built (2026-11-16; released as 0.3.813, verified live: 0.3.814 is its first in-cluster release)

One release: dev-api (a module, a route, the runner on the holder, the `ship` template), the Live tab's Ship, and two scripts.
No external-services-api or ui-aggregator-api change (their generated files did not move; the aggregator keeps its 580 bytes:
Ship is `POST /workspaces`, already on its allowlist, and `/live/shipped` is an agent's, straight from its pod), no seed, no
workspace or tool App spec, no RBAC. The Job installs nothing; installing stays `install-local.sh`'s until 5c.

**`scripts/release-site.sh`** is `publish-local.sh`'s middle, moved whole: the plugin's layout (`extensions/<pkg>/<v>/plugin`,
`files.txt`, `<v>.tgz`), the chart from `scripts/chart-template`, `helm package`, keeping `KEEP` versions, `helm repo index`, and the
one commit on a fresh `charts` branch. `release-site.sh <work> <root> <version>`, with `PKG`, `REPO_URL`, `KEEP`, `HELM` (the helm
command, run from `<work>` with paths relative to it, so publish-local's `docker run -v $WORK:/w -w /w alpine/helm:3.16.3` and a
native helm are the same) and `GIT_NAME`/`GIT_EMAIL`. It reaches no network: the callers fetch `charts` and push the commit their own
ways. `publish-local.sh` keeps its build, its fetch, its `DOCKER`, its push and every line it prints; its middle is one call.
- **The proof** (`tests/livedev-phase5b.test.mjs`, harness `tests/livedev-p5b-site.mjs`): `publish-local.sh` as it was (`git show
  33c6c0e1:scripts/publish-local.sh`) and as it is, each run whole in a throwaway checkout whose `origin` is a local bare repository
  holding `charts`, its `DOCKER` pointed at a stand-in that runs helm in the mounted directory (the one line changed, the same in both
  copies), push included into that local repository: the same site file for file (a `.tgz` by its entries, the index but for helm's
  `generated` and `created` times and the new chart's digest, since helm stamps its tarball with the clock), the same output and the
  same commit (no parent, author, message). In the suite with a stand-in helm over a branch the old script made (three versions, then a
  fourth dropping the first, and a version published again). **Over the real branch, read-only** (`git clone --depth 1 --branch charts`
  into the scratchpad, no push anywhere), in docker with the alpine/helm image's own helm binary: 0.3.811 again with the real
  `dist-pkg/dev-extension-0.3.811` (the same version, as the owner asked): the same 1,662 files, 10 versions listed; and a new 0.3.812:
  the same 1,509 files, 0.3.800 dropped, 0.3.801 to 0.3.812 listed. 2 min 21 s each.
- **The Job's way:** the dry Job below pushed a site identical, byte for byte but for helm's clock, to what `publish-local.sh` as it
  was makes from the same build over the same real branch run in a container (1,662 files either way, 0.3.800 dropped). On the
  owner's workstation two things differ, and Rancher reads neither: `files.txt` lists its lines in en_US.UTF-8 order (GNU sort under
  the workstation's LANG) where the Job's busybox sorts bytewise, and `<v>.tgz`'s directories are 775 (umask 002) where the Job's are
  755. The same files with the same bytes either way.

**The `ship` template** (`releaseRunnerShipPrompt`, `MESSAGE_TEMPLATES` gains `ship`): dev-api writes it in `templatePrompt`, for a
workspace whose repository is codyrancher/dev-extension-priv only (another is a 400), with main's version (GitHub, as nobody in
particular) and the charts index's newest read as it is sent. Its words, in order: commit any uncommitted work; `git fetch origin main &&
git rebase origin/main`; every `scripts/gen-*.mjs`, then `git status --porcelain` must print nothing (a file it names was stale: stop);
`node --test pkg/dev-extension/tests/*.test.mjs`; the version one patch above the higher of main's (`git show origin/main:...`) and the
index's newest (`release.index.newest` on `/live`), "when this was sent: main 0.3.811, the index 0.3.812, so 0.3.813; read both again
after the rebase"; that change alone as "Release <v>" with the checkout's own identity (the owner's `GIT_NAME`/`GIT_EMAIL`, which
provisioning sets) and no Co-Authored-By line; `git push origin HEAD:main` (refused: reset the bump and start again at the rebase); then
`POST $CLAUDE_HARNESS_API/live/shipped` with `$(git rev-parse HEAD)`, reporting the version, the sha and the answer's note. "Stop at
the first step that fails, say which and why, and push nothing", and never publish-local.sh or install-local.sh. The package's
CLAUDE.md says the same for the experiment's agent.

**`POST /live/shipped {sha}`**: a write, so passed to the Lease holder like `/live/hold` (step 12's list gains it). Taken only from
the pod of the workspace that holds the live slot (`callerOf`); a page through the aggregator, the service proxy, another workspace or
no slot are 403/409, a short or malformed sha 400. The sha is kept (`releaseRunnerTake`: newest last, the same sha once, an older one
still waiting superseded, ten remembered), then the runner looks once or twice (20 s at most) so the answer's `note` says what it will do
("Building 0.3.812 from 1a2b... in Job dev-release-0-3-812 (dev-lte-...)", "Nothing is built for ...: the charts index lists 0.3.812
already", "Taken: the runner reads ...'s version from GitHub", ...), with `release` as on `/live`.

**The runner** (`dev-api/release-runner.mjs` the rules, inlined; `server.mjs` the loop), on the Lease holder only, one look at a time:
- **What it keeps:** `/dev-workspaces/.release/runner.json` (the shipped shas, the current or last release, the history, main's head
  as last read), written whole by a rename and only when it changed, each write pushed on `/live`; and the lock,
  `/dev-workspaces/.release/lock.json`, made with an exclusive create (`wx`), so of two processes or two looks one holds it. Phase 5a's
  sweep takes only version-named directories, so both are left alone.
- **The decision** (`releaseRunnerDecide`, the newest shipped sha still waiting): a lock held is `follow`; nothing waiting is
  `idle`; a version not read yet is `read` (`pkg/dev-extension/package.json` at the sha, through external-services-api's
  `GET /github/raw`); GitHub not having it is asked again every 15 s for two minutes, then on the backstop, and dropped after 30
  minutes; an index it cannot read is `wait`; a version not above the index's newest is `skip`, said; otherwise `start`.
- **Decision E:** only a sha `/live/shipped` brought is ever built; the decision is not even told about main. **The backstop**
  (`setInterval(releaseRunnerKick, 3 min)`, and once 20 s after start, for a release a restart left) looks again, and reads `main`'s
  head through external-services-api's `GET /github/raw?path=/repos/.../commits/main` (accept `application/vnd.github.sha`, the
  route dev-api already reads the skills repository's head by) only while a shipped sha waits; it is shown beside it, never a reason to
  build. A workstation push to main with a newer version makes no Job.
- **A deviation from §8, said:** the version is read at the shipped sha, not at main's head, and whether the sha is on main is decided
  by the Job's last step, at the moment it pushes, rather than before building. So a workstation push landing on top of a Ship changes
  nothing, and a branch's commit can be built and tested (the live check's safe negative) and is never published.
- **Starting** takes the lock (`{version, sha, workspace, namespace, job, by, at}`), then POSTs the Job to
  `/apis/batch/v1/namespaces/dev-<ws>/jobs`. A finished Job of the same name (a branch's test of that version, a failed try) is deleted
  first; one still running with no lock is nobody's to stop, so the release fails, said. A Job that cannot be made lets the lock go.
- **Following** (every 3 s while locked): the Job, its pod (`job-name=`), each step's state from the pod's container statuses, and each
  step's log (`pods/<pod>/log?container=<step>&tailLines=400`; a finished step's once more, then kept), joined `== step ==` and cut to
  the newest 160 lines and 24,000 bytes. Ended: the lock goes, and the release is `published` (then `ready` once dev-extension-repo's
  index lists the version, read every 5 s for three minutes, with "Install it from the workstation: scripts/install-local.sh <v>") or
  `failed` with why: the log's own `[release] FAILED:` line, else the step and its exit (OOMKilled said as memory), else the Job's
  condition (its deadline). A Job gone from under its lock is failed once the lock is two minutes old. The apiserver away is waited out.
- A holder change mid-release: the Job runs on; the new holder follows it from the lock at its next look (the backstop, three
  minutes at most). holderTook is not touched, so step 12's tests of it stand.

**The Job** (`releaseRunnerJob`), `dev-release-<v with dashes>` (a pod's name is its hostname, which wants a DNS label), in
`dev-<ws>`, labels `app: dev-release`, `dev.rancher.io/release`, `dev.rancher.io/workspace`, the sha in an annotation:
- `serviceAccountName: dev-workspace`, `automountServiceAccountToken: false`; the account's token, the CA and the namespace projected
  at the default path into `fetch` and `push` only, where B3's helper reads them. **No token is in the Job**: the helper is
  `credentialHelperSource({service})`, dev-api's own copy of the code (not the workspace tree's file, which its agent can edit), as an
  environment value; every variable is named in the test. The steps that run the branch's code (the install's scripts, the tests, the
  build, release-site.sh) have no token to mint one from. The experiment's agent can get its owner's token in its own workspace
  anyway, so the Job adds nothing to what an experiment can do.
- `runAsUser/Group/fsGroup 1000`, `runAsNonRoot`, `restartPolicy: Never`, `backoffLimit: 0`, `activeDeadlineSeconds: 2700`,
  `ttlSecondsAfterFinished: 86400`, `enableServiceLinks: false`; an emptyDir `/release` (6Gi), and the workspaces' yarn cache
  (`/var/lib/rancher/dev-workspaces/.shared/yarn`, hostPath `Directory`) in `build` alone.
- **Images, pinned by digest and at least two weeks old:** `node:24.21.0-bookworm@sha256:64af3819...` (built 2026-09-19; the node:24
  this machine has, node 24.21.0 and git 2.39; B3's helper is a node program, which alpine/git cannot run, so the git steps are node's)
  and `alpine/helm:3.16.3@sha256:ed9dfc49...` (built 2024-12-08; publish-local's tag, with bash, git and busybox).
- **The steps** (bash, static text; what varies is in the environment; every outcome line starts `[release] `, and a failure says
  `FAILED: <why>; nothing was published`):
  1. `fetch` (node): B3's helper in its own HOME's `.gitconfig` for github.com; `credentials: <whoami>` (who the service takes the Job
     for, no token); `git fetch --depth 1 origin <sha>` into `/release/src`, checked out, checked to be the sha and to name the version
     the runner read; `charts`' head (`ls-remote --exit-code`: absent is a first publish, unreadable fails) fetched at depth 1 into
     `/release/charts`, its sha kept, its tree archived into `/release/work/site`.
  2. `build` (node): the load gate (apps.ts's and the live tool's: one-minute load over 1.5 x cores; waits up to ten minutes, then goes
     at the lowest priority), then `nice -n 19 ionice -c 3` for `yarn install --frozen-lockfile` from the shared cache, `node --test
     pkg/dev-extension/tests/*.test.mjs` (the counts in the log; on a failure the report's `✖ failing tests:` section, 150 lines at
     most) and `yarn build-pkg dev-extension` (minified, failing on errors), its `.umd.min.js` checked. Each command's whole output in
     `/release/logs/`, not `/tmp`, because the tests this runs run these scripts too.
  3. `site` (alpine/helm): the commit's own `scripts/release-site.sh /release/work /release/src <v>`, `KEEP=10`,
     `REPO_URL=http://10.43.200.80`, the commit's author the owner's `GIT_NAME`/`GIT_EMAIL` from the secret stores.
  4. `push` (node): `main` fetched commits-only (`--filter=tree:0`, under a second); the sha must be main's or its ancestor
     (`merge-base --is-ancestor`), else FAILED "not on main"; then `git push --force-with-lease=charts:<the head fetch saw>` of the one
     commit, so a workstation publish in between is refused rather than dropped, with `core.hooksPath=/dev/null`, and the fetched
     branch's objects as the site's alternates so only the new version's objects travel. **Two differences from publish-local's push,
     said:** the lease, and the alternates; the branch it leaves is the same single commit.
- **Measured** (this machine is the node: 12 cores, 62 GiB): this repository's own install, tests and build-pkg in the pinned node image
  at nice 19 under a three-core quota, sampled from the container's cgroup every half second. Cache warm: install 17.8 s (working set
  0.8 GiB), tests 93 s (1,799, 0.4 GiB, about half a core: they wait more than they compute), build-pkg 44 s (4.0 GiB, 2.2 cores on
  average, the quota touched). Cache cold: install 37 s (1.0 GiB), build-pkg 62 s (**6.85 GiB**: its thread-loader and terser start a
  worker per core the node has, whatever the quota). **Limits from that:** `build` requests 1 cpu / 2Gi, limits 3 cpu / 10Gi (half
  again over the worst build seen); `fetch` and `push` 100m / 256Mi to 1 cpu / 2Gi; `site` 100m / 256Mi to 1 cpu / 1Gi.
  **The dry Job** (scratchpad `p5b/dry/run.sh`: the four scripts as the spec carries them, each in its pinned image under its
  limits, as uid 1000, one directory as the emptyDir, a local bare repository standing in for GitHub with `main` the working tree
  as a commit naming 0.3.812 and `charts` the real branch; no credential helper, which a local path does not ask for) ran end to end
  while the node was loaded far past the gate by the cluster's own workloads (one-minute load 1,000 to 4,700): fetch 8.5 s (113 MiB);
  build 1,233 s, of which the gate's ten minutes and then, at the lowest priority, install 62 s, the tests 114 s (1,817 of 1,817 pass,
  4 skipped for a checkout with no history) and build-pkg 385 s (peak working set 5.3 GiB, inside its 10Gi); site 17 s (122 MiB);
  push 15 s (354 MiB): `[release] pushed charts: dev-extension 0.3.812`, `charts` one commit listing 0.3.801 to 0.3.812. The
  emptyDir held 1.4 GB of its 6Gi. So the limits hold under load, and the gate waits its ten minutes and then goes, as designed.
- Two test runs in one container would have collided: one Phase 1 test asserted the live tool's `nice -n 15` as an absolute 15, and
  under the Job's nice 19 it reads 19. It now asserts `min(its own niceness + 15, 19)`.

**`/live`'s `release`** (`releaseRunnerView`; every process reads the holder's files, and the index as last read, five minutes at
most, with no time in it so a read that found the same versions pushes nothing): `state` idle, queued (a shipped sha, its version not
read), waiting (read; `pending.why`), building (`job`, `namespace`, `step`, `steps` with each state, exit and times, `log`), published,
ready (`listedAt`), failed (`why`), skipped or dropped; `outcome` the release record's own word; `pending`; the last five `shipped`;
`lock`; `index` (`newest`, `versions`, `error`); `main` (`sha`, `at`); `history`. The OpenAPI document gains `/live/shipped` and says
`release` on `/live`.

**The Live tab's Ship** (LivePanel.vue, rules in live-panel.mjs, road in live-tab.ts): in place of the placeholder, inside the
section's own `menu.show && workspace` block (so admins only, and only while a workspace holds the slot), a line on what Ship does
and that installing stays the owner's, a **Ship** button, and the release from `/live`'s `release`: a dot and a title ("Nothing
shipped yet", "Shipped 1a2b...: reading its version", "Building 0.3.812 · install, test, build", "0.3.812 published", "0.3.812
ready to install", "0.3.812 failed: nothing was published", "Nothing published for 0.3.811"), the why, the four steps, and the newest
60 lines of the log. Ship sends `liveShipRequest`: `POST /workspaces` (through ui-aggregator-api, as Ask) with `{name, create: false,
message: {title: 'Live dev', template: 'ship', from: 'live', find: 'any', open: 'send'}}`, so the words are dev-api's; it says where
it went and draws that conversation. It is not offered while a release is queued, waiting or building; one press sends once. Nothing
here keeps a timer or reads: the release arrives on `/live`, which the section already follows.

**RBAC: nothing added.** dev-api's account is bound to cluster-wide `edit` (`dev-api-edit`), which already creates, reads and
deletes Jobs and reads pods and their logs in every workspace namespace; the Job is made by dev-api in the experiment's namespace, as the
share builder's is by the page. The Job's account is the workspace's `dev-workspace`, which the workspace App binds to `edit` in its
own namespace; the Job needs exactly one thing of it: `create serviceaccounts/token` on itself, for the helper's TokenRequest (audience
external-services-api, ten minutes), which that binding already grants and the workspace's own helper already uses. The Job makes
no other apiserver call; external-services-api reads the workspace's Installation for the owner itself (B3), and dev-api reads the Job.

**Tests** (1,817, up from 1,799; `tests/livedev-phase5b.test.mjs`, 18): the equivalence above and release-site.sh as publish-local's
middle; the template's words in order, its numbers, accepted by `setupRequest`, and dev-api's branch for it; `/live/shipped`
forwarded, routed, documented and refused as above; **the runner run from server.mjs** over a fake cluster, GitHub, index, clock and
hub: a sha newer than the index takes the lock and makes the Job in `dev-<ws>` as `dev-workspace` with the helper's text and the
owner's identity, its pod's steps and logs streamed into `/live` (a look that changed nothing pushes nothing), published, then ready;
a failing step (the log's FAILED line as why; out of memory; the deadline); only what an experiment shipped (a newer main from the
workstation: no Job and no GitHub read at all; another workspace, a page, refused; not the holder: taken and nothing run); not newer,
older, the index unreadable (waits, then builds), GitHub lagging (15 s, then built), dropped after 30 minutes, the backstop's clock;
one at a time (a second Ship waits, a third supersedes it, two looks are one, the lock's exclusive create, the newest built after the
first ends); a Job gone from under its lock, one of the same name replaced, one running refused, the apiserver away; **the Job's
spec** (namespace, account, no token anywhere and the token in fetch and push alone, the pinned images, the limits, nice and the gate,
the yarn cache, nothing that installs); **the four steps' scripts run as they are** against local repositories standing in for GitHub,
with stand-ins for yarn and the tests: the exact sha checked out and charts fetched, the build niced to 19 with the gate, the site laid
out by the real release-site.sh, charts pushed as one commit with the alternates; and a branch's commit refused at the push, a failing
test (its report in the log, nothing built), charts moved since fetch (the lease refuses, the other publish kept), a wrong version, an
unknown sha; `/live`'s nine states and what the Ship view draws of each; Ship on the wire (live-tab.ts run); the Ship view (one press,
one send, where it went, not offered while busy, a refusal said, inside the admin's block); the sizes. Earlier tests: the size pins of
every step and phase measure Phase 5b out (`tests/livedev-p5b-share.mjs`, 38,578 bytes whole and 2,244 scattered, held at
2,400); the "< 340,000 as sent" pins are 355,000; step 12's write list gains `POST /live/shipped`; Phase 4's placeholder
check now only finds Ship's view; Phase 1's GET /live stub gains the release field and its nice check is relative. While the node
was loaded by the cluster's own workloads (one-minute load 1,000 to 3,000) two to four existing timing tests failed in a full run
(state-api, refactor-stepA5c, vpn-pod: files this phase does not touch), a different few each time, passing alone and on `33c6c0e1`
alike; the last full run, at load 270, passed 1,817 of 1,817.

**The Chrome rig** ((`scripts/livedev-p2-rig.sh`, the real bundles in headless Chrome 131): **all 30 scenarios hold**. The 29
before as they were, but for drawer-live's look at Ship, which now finds the button and "Nothing shipped yet" where it found the
placeholder. The 30th, `drawer-ship`, positive first: an admin's stable tab while the slot serves #2, the drawer opened by its chord,
the Ship view: **Ship** offered, no release; pressed: one POST /workspaces through the aggregator's road (404 in the rig) and then
dev-api's, the same body, exactly `{name: 'lte-rig', create: false, message: {title: 'Live dev', template: 'ship', from: 'live', find:
'any', open: 'send'}}`, and "Sent the ship checklist to Live dev: its agent starts with it."; then `/live`'s `release` moved by the
rig's stand-in (read again as a tab coming back reads it): building ("Building 0.3.812 · install, test, build", the four steps
`fetch:ok build:running site:waiting push:waiting`, the log, Ship not offered, and a press then sends nothing), failed (the why, the
FAILED line in the log, Ship offered again), ready ("0.3.813 ready to install", install-local.sh named); no button at Rancher's 40px
line-height, no reload, no page or Vue error.)

**Sizes:** dev-api as sent 348,453 bytes (332,605 at 0.3.811; budget 900,000), unpacked 977,867 (937,045): 38,578 in its whole
pieces (release-runner.mjs 25,172, the server's block 13,406), 2,244 scattered. ui-aggregator-api 91,420 and
external-services-api 143,846 unchanged. The page's main file 5,469,415 bytes minified, +21,719 on `33c6c0e1` built the same way (5,447,696): the Ship view and its rules, and dev-api's payload, which the page carries, 15,848 bytes bigger.

**Rollout:** the owner pushes `main` and releases with `publish-local.sh` (now through release-site.sh) and `install-local.sh`, as
usual. The first page load of the release rolls dev-api (its source changed); nothing runs until an experiment ships, and the Live
tab's Ship replaces its placeholder. **Rollback:** publish from the workstation as before (`publish-local.sh` is unchanged in what it
publishes); for the release, the release recipe (publish 0.3.811's code as the next version). `charts`: the owner tags its head
`live-backup-charts` before the live check; a release the runner published is one force-pushed commit like any, so the tag (or
`refactor-backup-charts`) restores the layout before it. Delete `lock.json` to free a lock a broken runner left; `runner.json` can go
whole at any time.

**The live check** (`scratchpad/mob/livep5b.mjs`, written, not run): `--read-only`, `--go`, `--via-agent`, `--no-negative`, `--keep`,
`--anyway`, `--setup-minutes`, `--release-minutes`, `--agent-minutes`. **With `--go` it pushes a real version-bump commit to
dev-extension-priv's `main` (pkg/dev-extension/package.json alone, one patch above max(main, the index)) and the runner publishes a
real release of it to `charts`**; without `--go` it stops after the read-only checks and says what it would do. Read-only first:
dev-api's release and that its ConfigMap's server has the runner, `/live`'s `release` idle with no lock, the index as
dev-extension-repo serves it, the slot free, the throwaway's name free. Then the throwaway `lte-dx-p5b-check` (a tab open for its
Rancher token), the slot started on it through the aggregator; Ship as `--exec` does it by default (in the checkout, as its user with
its own helper: rebased on origin/main, the version bumped, one commit, `git push origin HEAD:main`, `POST /live/shipped` from inside
the pod) or `--via-agent` (the button's request through the aggregator, and the agent does the checklist, tests included); the
answer building; the lock and Job in the throwaway's namespace; the Job's spec as the apiserver has it; the Job's pod sampled every
3 s from the kubelet's summary; the release ready, the log ending with the charts push, `index.yaml` listing the version (and how long
after the push), every earlier version still listed but the oldest when there were ten, the Job's time, each step's and each step's
peak memory; main at the shipped sha. Then the negative on branch `livep5b-negative` of the same throwaway (the script refuses any
other ref; never main): a commit one patch above with a test that fails, pushed to that branch, `/live/shipped`: the Job's tests fail,
`/live` says failed with the tests as why and the failing test's name in its log, the index does not list it, `charts` and main are as
they were. Cleanup in a finally: the remote branch deleted, the slot stopped, the throwaway deleted with its tree (its namespace takes
the release Jobs), the throwaway's tokens this run made deleted, the tab on about:blank.

**Not built, left:** §12's pausing of the live watch for the release's minutes (SIGSTOP of its webpack): the Job is niced and gated
instead; the release drawn when no workspace holds the slot (the Ship view is under the slot's section); 5c's install hand-off,
verification and pin rollback.

#### Phase 5b, verified (2026-11-16)

Released as **0.3.813** from the workstation (6c9577fa; `charts` tagged `live-backup-charts` first, at aab542f1, 0.3.811's
publish). 1,817 of 1,817 tests and the Chrome rig's 30 scenarios before the release; `publish-local.sh`, now through
`release-site.sh`, printed what it always printed (10 kept, 0.3.800 dropped). The dev-api, external-services-api and
ui-aggregator-api ConfigMaps at 0.3.813, dev-api's `GET /` saying 0.3.813, My Work (37 rows) and the Focus deck drawn with no errors.

**The live check, through the agent** (`scratchpad/mob/livep5b.mjs --go --via-agent --no-negative`, with `livep5b-run.sh` reading
main and charts with the workstation's git). Exec writes in pods are refused here, so the script's own-push path and its live
negative were not run: Ship went as the Live tab's button sends it, and the experiment's agent did the checklist. The negative stays
covered by the unit tests that run the Job's real steps against a failing test, a sha not on main, a moved charts, a wrong version
and an unknown sha.

- **The first two Ships stopped where they should, and found two real gaps; nothing was pushed either time.**
  - The Job-step tests failed inside an experiment workspace: its global `core.hooksPath` holds the seed's `commit-msg`
    (`#!/usr/bin/env node`), which met the tests' stand-in node on the PATH. Reproduced in docker with that hook set through
    `~/.gitconfig` and through `GIT_CONFIG_GLOBAL` (2 of 18 failing), fixed by giving the tests' git a scratch HOME, no inherited
    `GIT_CONFIG_GLOBAL` and no system file (18 of 18 either way), pushed to main as 50214520 (tests only, so no release of its own:
    the next Ship's rebase took it). A first try with `GIT_CONFIG_GLOBAL=/dev/null` was wrong: the Job's `helper()` writes
    `git config --global`, and as root git renamed its lock over /dev/null.
  - **The experiment's checkout has no commit email**: provisioning sets `user.name` and `user.email` from the owner's secret stores'
    `GIT_NAME` and `GIT_EMAIL`, and `GIT_EMAIL` is not set, so the "Release" commit would fail. **Open, the owner's decision**: where
    an experiment's commit email comes from. For this check the agent asked, and was answered as the drawer answers (option 1: the
    owner's rule for Claude's commits in this repo, their address for those commits, set in that checkout only).
- **The third Ship** (the kept throwaway, the slot started again): the agent rebased, found the generators clean, ran all 1,817
  tests, read main and the index (both 0.3.813), committed "Release 0.3.814" (`9d579c6a`, authored with that address, one
  file, parent 50214520), pushed main and POSTed `/live/shipped`. The runner took the lock (`dev-release-0-3-814`, by the holder) and
  made the Job in `dev-lte-dx-p5b-check`: account `dev-workspace`, `automountServiceAccountToken: false`, the token projected into
  `fetch` and `push` only, both images by digest, the limits as set.
- **The Job: 226 s.** fetch 9 s, build 171 s (install, all the tests, build-pkg), site 8 s, push 11 s. Peaks from the kubelet's
  summary every 3 s: build 3.00 cores and 6,284 MiB (its limit is 10Gi), push 0.66 cores and 238 MiB; the node at 5.07 of 12 cores.
  The log ended `[release] push: 9d579c6a... is on main` and `[release] pushed charts: dev-extension 0.3.814`.
- **Published:** `/live` said published, then ready; `index.yaml` listed 0.3.814 23.6 s after the push ended, ten versions with only
  the oldest (0.3.801) dropped. From the workstation: main at the shipped sha, `charts` moved to 2453f51f, one commit with no parent.
  Its author is `Cody Jackson <dev-api@dev-system.invalid>`: the store's `GIT_NAME` with the runner's fallback email, the same
  missing `GIT_EMAIL`.
- **Installed from the workstation** (`install-local.sh 0.3.814`, as 5b leaves installing): the three ConfigMaps at 0.3.814, dev-api
  saying 0.3.814, My Work and the Focus deck drawn with no errors. The throwaway deleted with its tree.
- **Seen on the way:** an Ask sent the moment the slot started was answered 503 and not delivered; the Ship sent after it was. Not
  chased: Ask retries are the page's (it says the 503).

**Left from 5b for 5c:** Ship should stop at once, saying so, when the checkout has no commit email, rather than the agent finding
it in step 6; the `charts` commit's author should not pair the owner's name with the fallback email.

### Phase 5c: install hand-off, verification, automatic rollback

- **Changes:** the page's claim, forceUpdate and upgrade loop as the person; the runner's verification and the pin it writes on failure.
- **Verified live, positive first:** a version-bump-only release installs itself from the owner's open tab; the ConfigMap labels, dev-api's
  `GET /`, the aggregator's `/status.release` and agents-api's `X-State-Seed` all say the new release. Then two admin tabs: exactly one
  upgrades (a no-op upgrade to the installed version). Then a throwaway release whose UI init throws is rolled back by the pin, live.
- **What could break:** releases themselves. **Rollback:** `install-local.sh` by hand; clear the pin.

#### Phase 5c, as built (2026-11-16; committed on `live-5c`, not pushed, not released, not live-checked yet)

One release: the page (the hand-off, the installers' rule under a pin, the Ship view), dev-api (the checks after the
install, the pin it writes, its own restore, Ship's email check) and their tests. No external-services-api or
ui-aggregator-api change (their generated files did not move; the aggregator keeps its 580 bytes: its `/status` has
named `release` since step C1, and the page writes Steve, not dev-api, so no allowlist entry), no seed, no workspace or
tool App spec, no RBAC, and no catalog right for dev-api: every catalog call is the person's, from an admin tab.

**The install hand-off, in the page** (`release-install.ts`, rules in `release-install.mjs`, which dev-api inlines to
read the same record). live-feed.ts's `followSlot`, the watch of `/live` an admin's stable tab keeps (decision 5),
hands each push's `release` to `releaseHandOff`; a live build does nothing (C4's install sites, each first
`if (CHANNEL === 'live')`). When `release` is `ready` (published, and dev-extension-repo lists it), or `installing`
with a claim that may have gone quiet:
- **The claim** is the `install` key of ConfigMap `dev-system/dev-release`, beside the pin: a JSON record `{version,
  purpose: release | rollback, state: installing | installed | failed | skipped, by, from, startedAt, at, attempt,
  loadedAt, loadedBy, why, took}`. The tab reads the ConfigMap through Steve as the person and writes its claim with
  the resourceVersion it read, or creates the ConfigMap when there is none: of two tabs exactly one is taken and the
  other is told 409, writes nothing more, and looks again only once the winner's claim could have gone quiet. `by` is
  the page load (`<release>/<time>-<random>`), `from` the release the tab runs.
- **install-local.sh's loop, ported:** six attempts, each the claim kept fresh (`at`, with its resourceVersion; a 409
  is read again and the loop goes on only while the record still names this tab), `PATCH` of the `dev-extension`
  ClusterRepo's `spec.forceUpdate` (a time to the second, as `date -u +%Y-%m-%dT%H:%M:%SZ`), eight seconds, then
  `POST /v1/catalog.cattle.io.clusterrepos/dev-extension?action=upgrade` with install-local.sh's body byte for byte
  (the test reads it out of the script), then `uiplugin/dev-extension` read every ten seconds for five minutes until it
  reports the version, ten seconds between attempts. Then `installed` (or `failed`, with why) in the same record.
- **A quiet claim** (its `at` three minutes old: its tab closed mid-install) is taken over by the next admin page that
  looks, with the resourceVersion it read; `took` names the tab it took over from. With no admin page open the release
  waits: /live says "It needs an admin page: an open one installs it as you, else the next one to load".
- **Said:** the installing tab's growl "<v> installed: reload this page to run it"; every other admin tab hears the
  same from /live (the runner's record moves to `verifying`), once per tab, and a tab already on the release is told
  nothing. `window.__devCalls.install()`: `{ tab, release, running, steps, told }`.
- **The first page of the release** (its `OUR_VERSION` is the release just installed, and nobody said so yet) writes
  `loadedAt`/`loadedBy` into the record once: its installers have just run, which is what the runner's ten minutes are
  counted from (below).
- **Deviations, said:** the page does not re-read dev-extension-repo's index (install-local.sh's step 1): `ready` is
  the runner's word that it lists the version, read moments before. A release the UIPlugin already runs is recorded
  `installed` with no upgrade; one it is past is recorded `skipped` (never a downgrade for a release; the runner
  calls it `superseded`). A `failed` record is final for that version: no page tries it again on its own, and the
  Ship view and the growl say `scripts/install-local.sh <v>`.
- **Only the runner's releases** come this way (decision E): /live's `release` names no workstation publish.

**The runner after the install** (`dev-api/release-verify.mjs` the rules, inlined; `server.mjs` the look, run in the
runner's own pass after its Job look, on the holder, one at a time):
- **States after `ready`:** `installing` (the record's claim, who and which attempt, and when its page went quiet),
  `verifying`, `verified`; `rolling-back`, `rolled-back`; `install-failed`, `unverified` (failed, nothing to go back
  to), `rollback-failed`, `superseded` (a later release went in on top: a Ready dev-api of a later release, or dev-api
  already past a `ready` one, which also retires a 5b `ready` record from before this phase). /live's `release` gains
  `install`, `checks`, `deadline`, `rollback`, `good` (the last release that passed) and `pin` (as last read).
- **The four checks**, each `{name, ok, said}` in the record and drawn by the Ship view, read every 15 s once the record
  says installed: `labels` (the dev-api, external-services-api and ui-aggregator-api ConfigMaps' `dev.rancher.io/version`,
  PartialObjectMetadata), `dev-api` (every Ready dev-api pod's own `GET /`, by pod IP), `aggregator` (its `/status`
  through the apiserver's service proxy, as the page's gate reads it, which dev-api's `edit` allows: `ready` and
  `release`), `seed` (agents-api answering through dev-api's own client, its `X-State-Seed` not `stale`, and the
  `dev-agents/agent` ConfigMap naming no release later than v). **What the seed check cannot say:** the agent seed is
  rewritten only when its content changes (5a's verified note), and the release's own seed fingerprint is the page's
  to compute (agent.ts `agentSourceVersion`) and is not known to dev-api; §8's "the Job writes the seed's fingerprint
  into release.json" is not built. So it checks that agents-api runs what is mounted and that no later release's seed
  is there, not that this release's seed was written.
- **All four pass:** `verified`, the release is `good`, and a pin naming another release is cleared. **Deviation, said:
  the ten minutes count from the first page of the release** (`loadedAt`), not from the upgrade: no tab reloads by
  itself (decision 6), and the installers run on a page load, so a release nobody has loaded yet is waiting ("No page
  has loaded it yet: reload one"), never failed for that, however long. A release whose page loaded and whose checks
  still fail ten minutes later is failed.
- **The rollback:** the pin is written by dev-api (GET, then PUT with the resourceVersion read, beside the install
  record; a create when there is none) to the last good release with the reason ("0.3.817 failed its checks within 10
  minutes: labels (...)"), and the record says `rolling-back` with `rollback: {to, reason, at}`. **Last good,
  decided here:** the newest release the runner verified, else the release whose tab installed the failed one (`from`:
  it ran the hand-off, so it has this phase's pin rule), as long as it is earlier and the charts index still lists it;
  with neither, `unverified` and install-local.sh. The upgrade back is the page's: `releaseInstallWanted` asks an admin
  tab for `{version: to, purpose: rollback}`, the same claim and loop; dev-api makes no catalog call. The pinned
  release's checks are then run the same way from its own first page: `rolled-back` when they pass, `rollback-failed`
  after its ten minutes (never a second pin).
- **One release in the cluster at a time:** while a release is `ready`, `installing`, `verifying` or `rolling-back`, the
  runner's decision for the next shipped sha is `wait` ("0.3.900 is still being installed and checked"), and the Ship
  view does not offer Ship (published and ready count as on their way too).
- **Clearing the pin:** the next runner release's install clears it, in the same write as its `installed` (a release
  later than the pin; a rollback never touches it). **Deviation, said:** the plan said "the next successful release";
  under a pin naming another release a new release's own installers write nothing, so it could never pass its checks,
  and the clear has to come with the install. The runner clears any pin still left when a release passes. And the
  owner clears it from the Ship view (`clearReleasePin`, as the person, with the resourceVersion read, the reason said,
  the install record kept). A pin the owner set by hand is cleared by the next runner release too.

**The pinned tab (5a's gap closed):** `pinnedHere()` (api.ts, `releasePinHere` in release-pin.mjs) is true when this
load's pin names this tab's own release. Every version comparison of the version-ordered installers gives way to it:
`ensureSourceConfigMap` (both the slim read's and the full read's), `ensureVersioned` (`putBack`), `ensureUiAggregatorApi`'s
cheap read, `ensureUiAggregatorApiService`'s gate (under its own pin only a pod of exactly this release will do: a
later one's is being replaced), `replaceIfStale`, and `ensureDefaultApp` (`shouldRewrite(..., pinnedHere())`). So a
pinned release's tab writes over a later release's stamps exactly what it would write over an older release's (the
test runs both and compares the objects written), once, and every other tab writes nothing (5a's rule, unchanged). One
case had no write at all before: a later stamp over this release's own keys (only the label later). Under its own pin
the label is put right, and the helper answers false so nothing rolls for it. Settings says "Pinned to 0.3.816, this
release: its installs put it back over any later release's."

**dev-api restores its own source** (plan §9): every process, every minute (`releaseVerifyRestoreLook`; one GET of
dev-release a minute per process, and more only when the pin names its release): when the pin names the release this
process runs and knows it runs (5a's `verified`), the dev-api ConfigMap carries a later release's label, no pod of
another pod-template-hash is Ready ("its successor never became Ready": under `maxUnavailable: 0` the old pod stays
only while the new one is not Ready), and its copy under `/dev-workspaces/.release/<v>/dev-api/` is intact, it PUTs
the copy's keys back with its own label (the resourceVersion read, its other labels kept), straight to the apiserver
(no proxy limit), once per (release, label, resourceVersion). The new pod picks it up when it next starts; no roll is
asked for. Unit-tested over a fake cluster; the live negative below does not make a dev-api that never becomes Ready.

**Ship's email check** (5b's first leftover): `templatePrompt`'s `ship` branch, after the repository's check and before
the prompt is written, reads the experiment's `$WS/dashboard/.git/config` and `$WS/.home/.gitconfig` off the
workspaces disk (lstat, a file, 64 KiB at most, never followed) for a `[user] email`. None: a 409 before anything is
sent to the conversation, "Ship stopped before anything was sent: <ws>'s checkout has no commit email ... Provisioning
sets user.email in $WS/dashboard from GIT_EMAIL in your secret stores, which is (not) set ...". The Live tab shows it
under Ship (the rig's drawer-ship scenario). **Where the email should come from stays the owner's open decision:**
GIT_EMAIL stays the source, named in the message; no key added and no address written anywhere.

**The charts commit's author** (5b's second leftover): `releaseRunnerJob` pairs the owner's `GIT_NAME` and `GIT_EMAIL`
only when both are set, and otherwise uses `RELEASE_RUNNER_AUTHOR` whole ("Dev extension release runner
<dev-api@dev-system.invalid>"), never the owner's name beside the runner's address.

**The Live tab's Ship view:** titles for each new state ("0.3.900 ready: an admin page installs it", "Installing
0.3.900", "0.3.900 installed · checking", "0.3.900 is in: every check passed", "0.3.900 failed its checks: rolling back
to 0.3.899", "Rolled back to 0.3.899", ...), the install line (`live-ship-install`: who, how far, first loaded when),
the checks (`live-ship-checks`, each `data-check`/`data-ok`, with what it read), and the pin (`live-ship-pin-line`, read
fresh as the person when the view opens and each time the release moves) with **Clear the pin** (`live-ship-unpin`).
All inside the section's own `menu.show && workspace` block, as 5b's Ship.

**Tests** (1,851, up from 1,817; `tests/livedev-phase5c.test.mjs`, 34; the installers' harness moved from
`livedev-phase5a.test.mjs` into `tests/livedev-installers.mjs`, shared): install-local.sh's body byte for byte, its
loop's numbers and roads; the record, what /live asks, the claim (nobody, held, quiet, done, failed), the pin cleared
by the next release's install and never by a rollback, the loaded mark and the news; **release-install.ts run** over
a fake Steve with resourceVersions: one tab's claim, refresh, upgrade and record in order; two tabs at once (with and
without a dev-release) one upgrade, the other's one refused write and nothing more; a fresh claim held, a quiet one
taken over; six refusals failed and not retried by another page; a UIPlugin past it skipped, one on it recorded; the
rollback keeping the pin; the next release clearing it; the loaded mark once, a tab of another release told and
writing nothing; a live build reading nothing; the owner's Clear; **the pinned tab** over 5a's harness (the same
objects written over a later cluster under its own pin as over an older one with none, every stamp back, idempotent,
a label-only later stamp put right with no roll, no pin leaving it) and a static rule that every `laterThan(` line of
the ordered installers gives way to `pinnedHere()`; **release-verify.mjs**: each check failing alone, superseded, the
rollback's target, every step from ready to verified, rolling-back, unverified, rolled-back and rollback-failed,
checkedAt stable, the restore's six conditions, the git config parser and the Ship refusal (no address in the code),
the author's pairing, the runner waiting while one settles; **server.mjs's block run** over a fake cluster: ready to
verified with the pin cleared, the pin written with the resourceVersion read, the restore once and not when a
successor is Ready, Ship's check reading the two configs and never a link, the pass and ready hand-over; the Ship
view's states, lines and Clear (the panel's own methods run); the sizes. **Earlier tests changed, said:** 5a's
byte-for-byte run skips the one case 5c changes on purpose (a pin naming this release over a later cluster); 5a's
"nothing in the page writes the pin" allows release-install.ts's one writer; 5a's pin line for its own release;
5b's `ready` and `published` are busy, `ready`'s title and why; 5b's runner harness stubs the verify look; phase 3,
3b and 4's harnesses stub `./release-install`; phase 2's install-site list gains the three hand-off sites; text
assertions in dev-api-size, B1, C1 and seed-order accept `&& !pinnedHere()` / `return written && changed`; every
size pin of the refactor's steps and the earlier phases measures Phase 5c out (`tests/livedev-p5c-share.mjs`: 29,190
bytes whole, 1,087 scattered, held at 1,200), and the "< 355,000 as sent" pins are 370,000. In this worktree the
tests that read git (5a's baseline, 0b's prepare) need the main checkout's `.git` mounted read-only into the container
(a worktree's `.git` is a file pointing there); with it, all 1,851 pass. Node load ran to 35 during the runs; no
timing test failed this time.

**The Chrome rig** (`scripts/livedev-p2-rig.sh`, the real bundles in headless Chrome 131): **all 34 scenarios hold**, the 30 before (drawer-ship changed as below) and four new. The first run of `pinned-overwrite` failed on the rig, not the page: the shell's installer stops at the first object it cannot make and the rig makes nothing, so the seed was never reached; the scenario now has the agent's namespace, account and binding there already. In this worktree the rig ran from a copy of its script that mounts the main checkout's node_modules. The rig's Steve now keeps dev-release
with resourceVersions (a create races to one 201 and one 409), the ClusterRepo, the catalog's upgrade and the UIPlugin,
and can answer a later release's agent seed; `runFlow` gains a second tab in the same browser. New:
- `handoff-one`: an admin's stable tab when /live's release goes ready: POST (the claim) and PUT (attempt 1) of
  dev-release, PATCH of the ClusterRepo (a time to the second), POST `?action=upgrade` with install-local.sh's body,
  PUT (installed); dev-release names the tab and `from`; the UIPlugin reports the version; told "<v> installed"; no
  reload, no page error.
- `handoff-two-tabs`: two admin tabs reading /live together: one refresh and one upgrade between them; one recorded
  installed, the other's only step `lost` (or `held`); dev-release names the winner.
- `handoff-no-admin`: a non-admin's tab with the release ready and a claim three minutes quiet: no /live read and
  nothing written; then an admin tab loads, takes the claim over (`took: closed-tab`, a PUT with the resourceVersion
  read) and installs it with one upgrade.
- `pinned-overwrite`: the agent's seed stamped 9.9.9 with another fingerprint: no pin, left; the pin naming this tab's
  release, written back once with its own stamp and the resourceVersion read, nothing held back; a pin naming another
  release, nothing written.
- `drawer-ship` changed: `ready` reads "0.3.813 ready: an admin page installs it" with Ship not offered, and a Ship
  dev-api refuses (409, no commit email) is said under the button.

**Sizes:** dev-api as sent 358,561 bytes (348,453 at 0.3.814; budget 900,000), unpacked 1,008,144 (977,867): 29,190 in
its whole pieces (release-verify.mjs, release-install.mjs and release-pin.mjs as inlined, the server's block) and
1,087 scattered. ui-aggregator-api 91,420 and external-services-api unchanged (their generated files byte for byte as
`cbe338eb`'s). The page's main file 5,495,176 bytes minified, +26,010 on `cbe338eb` built the same way (5,469,166).

**Rollout:** a release as usual, from the workstation (publish-local.sh, install-local.sh): the first runner release
after it is the first one an admin tab installs. The first page of this release rolls dev-api (its source changed).
From then on Ship ends in an install by the owner's open tab, and the runner's checks; nothing changes for a
workstation publish. A runner record from 5b left at `ready` (0.3.814's) is `superseded` at the first look (dev-api
already runs a later release). **Rollback:** the release recipe (publish 0.3.814's code as the next version), or
install-local.sh by hand; delete the pin if one is set (`kubectl -n dev-system delete configmap dev-release`, which
also drops the install record: nothing reads an old one); `runner.json` can go whole.

**The live check** (`scratchpad/mob/livep5c.mjs` with `livep5c-run.sh`, written, not run). Flags: `--read-only`,
`--go`, `--commit-email <address>` (required with `--go`, never written into the script; the run's output redacts it),
`--no-negative`, `--keep`, `--reuse`, `--anyway`, `--setup-minutes`, `--agent-minutes`, `--release-minutes`,
`--verify-minutes`; the wrapper passes `--main-sha`, `--main-version`, `--charts-sha` read with the workstation's git.
No exec into any pod. Read-only first: dev-api's ConfigMap's server has 5c, the UIPlugin is dev-api's release, /live's
release settled with no lock and no pin, the index, the slot free, the throwaway's name free. Then two admin tabs (the
CDP browser's open one and a second, signed in with the token as a cookie, never printed), the throwaway
`lte-dx-p5c-check`, the slot on it. **Ship refused** for want of a commit email (409, GIT_EMAIL named, nothing sent);
the agent asked as Ask asks to `git config --local user.email <address>` in `$WS/dashboard` (a 503 asked again; a
dialog answered 1 only when option 1 sets it). **Positive:** Ship P through the agent; the hand-off with both tabs
open: one claims and upgrades, the other lost or found it held (an owner's tab winning is said); the UIPlugin reports
P; both tabs reloaded; `loadedAt`; /live verified with four passing checks, and the check reads the labels, `GET /`,
the aggregator and agents-api's seed itself; `good` is P. **Negative:** Ship N (version bump only). The moment /live
says N is ready, before any page of N can load, external-services-api's ConfigMap label is set to 9.9.9 as the person
(its data, P's source, untouched, so its pod never rolls). N is installed by a tab, both tabs reloaded into N, whose
installers write dev-api and ui-aggregator-api (N) and leave the later 9.9.9 alone; the label check cannot pass, so
ten minutes after the first page of N the runner pins P ("labels (... external-services-api 9.9.9 ...)"), a tab
upgrades back to P, both tabs are reloaded into P, and P's tabs (their own pin) put 9.9.9 and N's stamps back (dev-api
and ui-aggregator-api rewritten and rolled; external-services-api's label alone, no roll); /live says rolled-back when
P's checks pass, and the check reads P everywhere. Then the pin is cleared as the Ship view's Clear writes it. **What
it changes and for how long:** two version-bump commits on main and two releases in `charts` (N stays listed, rolled
back; the next Ship goes above it); external-services-api's label at 9.9.9 for about twelve minutes (from N ready to
P's first page under the pin); the pin for a few minutes. **What an open owner's tab sees:** "N installed: reload",
about ten minutes later "N failed its checks: rolling back to P", then "Rolled back to P: reload"; Settings shows the
pin while it is set. N's code is P's but for the version, so a tab on either runs the same product; dev-api and
ui-aggregator-api roll twice (RollingUpdate, maxUnavailable 0, no gap), external-services-api and the agent pod never.
If the owner reloads into N before the label is held, N's installers write external-services-api and the negative
cannot fail N: the script says so and stops the negative there. **The plan's negative, a release whose UI init
throws, was not used:** it would break every open tab of the owner's until the rollback and needs a broken commit on
main. Cleanup in a finally: the label put back to its own version key if it still says 9.9.9, a pin set during the
run cleared, the slot stopped, the throwaway deleted with its tree, its tokens deleted, the second tab closed, the
first on about:blank. Left: P installed, the newest release that passed its checks.

**Not built, left:** the Ship view (and so the pin's Clear) when no workspace holds the slot, as in 5b; the release's
own seed fingerprint check (release.json); §8's "your change is in stable" for the live tab (merge-base in the Job);
a "try the install again" in the page after a `failed` record (install-local.sh by hand); telling non-admin tabs
(they do not follow /live; one person); dev-api's restore exercised live (unit tests only); §12's pausing of the
live watch during a release (5b's leftover).

### Phase 6a: stable dev-api ready for a twin

- **Changes:** the `DEV_API_ROLE` gate; `EXT_SERVICES_URL` from env; `holderPeerAt` selecting `app in (dev-api, dev-api-live)`; the agents-api
  supervision parameterised; `--out` for gen-dev-api, gen-ext-api and gen-seed; the test of timers and holder sites.
- **Verified live, positive first:** stable unchanged: the Lease held and renewed about four times a minute, writes through the aggregator
  answered by the holder (`servedBy.holder`), the informer's kinds current, `/system/calls`' `forwarded.refused` empty. A role-live process
  runs only in tests.
- **What could break:** dev-api's start. **Rollback:** the release recipe.

### Phase 6b: dev-api-live

- **Changes:** dev-api renders the twin's Deployment and Service while switched on; its supervisor; `devApiBase()` and the road modules'
  choice in the live build; the owner's switch (decision C) and named routes (decision B).
- **Verified live, positive first:** a read route the experiment adds (`GET /live-probe`, answering the build) answers in the live tab, while
  a stable tab's same request is a 404; a write route the experiment adds is made by the twin (`x-dev-api-pod` names it), and an unchanged
  write is made by the holder (`servedBy.holder` true). The Lease's holder and `leaseTransitions` are unchanged, and the twin's `lease`
  counters show no take. Then the negatives: a syntax error keeps the previous child; a crash within 60 s reverts.
- **What could break:** shared data written by live code on named routes (decision B). **Rollback:** switch off (the live tab returns to
  stable dev-api on its next load); delete the Deployment.

### Phase 6c: external-services-api-live (optional)

- After B4c's switch. Answer-only (`EXT_API_ROLE=live`), off by default. **Verified** by a route the experiment adds answering in the live
  tab, and GitHub calls a minute unchanged on the stable process's counters.

### Phase 7: the agents-api sibling on 8112

- **Changes:** dev-api-live supervises its sibling from `/workspaces/.live/seed/<n>`; Service `dev-agents/agents-api-live`.
- **Verified live, positive first:** a scratch conversation's state read through the live instance equals the stable one's; then the agent
  pod's age and container restarts unchanged, the conversation count unchanged, and a broken seed reverting within 15 s.
- **What could break:** the person's real conversations (§7.4). **Rollback:** stop the sibling; delete the Service.

### Phase 8: later

Element picker and page-context chips (Studio's "point at what you mean"); in-place swap without a reload; the stub entry so stable tabs pay
about 2 KB; per-tab build pins; an HMR mode. Each is judged on its own.

### Always on (the owner's word, 2026-11-16)

The owner's decisions, in their words where they gave them: "always keep a live instance running, it doesn't need to start and
stop"; one permanent live checkout, "if empty it should initialize to main, otherwise it should reflect what's stored on the dev
server unless an irrecoverable build failure occurs and it swaps back to main/last commit", with the uncommitted changes stashed
first; the custom live window goes, and "all global windows [are] aware of the live instance", knowing it and working on it;
Build log, Changes and Ship are dropped, not moved; a permanent 1.5 to 4 GiB pod on the node is accepted; the badge is "Live", top
right, on a live tab only.

- **The checkout:** `lte-live`, a leased workspace of dev-extension-priv (`LIVE_SLOT_WORKSPACE`, live-slot.mjs). dev-api's Lease
  holder keeps the build running there (`liveAlwaysTick`, once a minute and five seconds after the tool namespaces move): it makes
  the workspace with `workspaceRequest` when there is none (so from main), stops the slot on any other workspace (an experiment from
  before), and starts it when nothing holds it. `liveSlotAlwaysStep` is the rule. The tool routes refuse `extension-live`
  (`LIVE_SLOT_ALWAYS_ON`), `liveSlotStartRefusal` is gone, and the sweep never ends the slot's lease (a workspace deleted under it
  still takes it, and the keeper makes `lte-live` again).
- **Back to something that builds:** the build script (live-tool.mjs) counts a run whose first build failed, with nothing changed for
  `LIVE_RECOVER_AFTER` seconds (600), as stuck. Then, one step a run: the changes into a stash named `live: the build stayed broken
  ...` and the last commit built; then origin/main, the old commit kept as `live/failed-<time>`; then it waits for a change. A change,
  or a run that built, starts the count again. tests/live-always.test.mjs runs it against a real repository.
- **The page:** the drawer's Live tab, the phone list's Live row, LivePanel.vue, LiveChanges.vue, live-panel.mjs and live-tab.ts are
  gone. The Dev menu's Live section starts, stops and makes nothing; it says how the build is and moves the tab. The Tools strip's
  Live build entry is on `lte-live` only, read-only. live-feed.ts only creates the UIPlugin from an admin's stable tab. The pill is a
  "Live" badge in the top-right corner of a live tab, whose click goes back to stable; a stable tab draws nothing.
- **The agents:** seed/agent/session-claude.md tells every global conversation where the checkout is, to edit it there and run
  commands through `/workspaces/lte-live/bin/dev-shell`, how to read `/live`, what the recovery does, and to ship only when asked.
  pkg/dev-extension/CLAUDE.md's Live dev section says the same for a conversation in `lte-live`.
- **With Phase 5c (0.3.815, released while this was being made):** rebased onto it. Its install hand-off stays where it was, in
  the admin stable tab's /live watch (live-feed.ts `followSlot`). What its Ship view drew - the release's state, the install, the
  checks still failing, the pin and the owner's Clear - is the Dev menu's Live section's now (LiveMenu.vue, from
  `liveReleaseView`, kept in live-release.mjs). Its "no commit email, no ship" is said to the agent instead: the ship checklist in
  pkg/dev-extension/CLAUDE.md stops when the checkout has no `user.email`.
- **Sizes:** tests/after-p5b-share.mjs measures this out of the earlier pins, with the developer feedback stage made at the same time.
- **Not done yet:** scripts/livedev-p2-rig.sh still expects the pill, the Live tab and the Ship view, and was not run (five webpack
  builds on the node). The first install needs a live check: `lte-live` made and ready, the slot moved onto it, `/live` serving, a
  live tab's badge, and a start through the tool route refused.

### Live reload (the owner's word, 2026-11-17)

The owner used a live tab while an agent edited `lte-live`, and the edits did not show until they reloaded by hand: "Can we get
live reload working?" Decision 6's prompt becomes a reload. Not hot module replacement (§16 still leaves it out): the live build is
a UMD library Rancher loads once per page, so loading a build is a page load, as it was.

- **Who follows the build:** an admin's live tab follows `/live` (live-feed.ts `followAsLiveTab`), for nothing but the reload; the
  UIPlugin and the release stay an admin's stable tab's (`followSlot`). dev-api already pushes `/live` on every frame of the tool's
  `/events`, so a tab hears of a build within a second of its compile.
- **The rule** (live-reload.mjs `liveReloadStep`): a live tab reloads when the build served is not the one it runs (`__devChannel.build`,
  from the served wrapper's first line), by any number, since the numbers start again when `lte-live` is made again. A tab that
  wanted live and runs stable (it fell back) goes live again, with the Dev menu's own switch, once the live UIPlugin is there.
- **No loop:** a tab notes the build it reloads for, and the gate notes the build it falls back from, as
  `sessionStorage['dev.channel.tried']`; neither ever reloads for the noted build again. A build that throws costs one reload into
  it and the fallback's one reload out, and the next build gets its own try. A tab whose storage will not keep the note does not
  reload by itself at all.
- **Never under the person** (`liveReloadWait`): the reload waits while the tab is hidden (it reloads when shown, once for however
  many builds came); while a newer build compiles (`build.state` building), rather than load one about to be replaced; on a Rancher
  form (`/create`, `?mode=edit` or `clone`); while text typed into a textarea, or into an input in a dialog, is unsent (a chat
  composer keeps no draft over a reload); while focus is in a field with text; and for two seconds after any key or click. The
  three that last put "Live ↻" on the badge with the reason in its tooltip (channel.ts `noteOnBadge`, which words the badge the
  gate drew and draws none). The Dev menu's `#n ready` and Reload stay, for now.
- **Agents measuring a live tab hold the build** (`/live/hold/<minutes>`), as they already did: a held build is what `/live`
  says is served, so no tab reloads off it. pkg/dev-extension/CLAUDE.md says so.
- **Tests:** tests/live-reload.test.mjs runs the rules, and the gate, the feed and the reload in tests/live-page.mjs's page.
  Not yet run in Chrome: the rig (scripts/livedev-p2-rig.sh) is still the one that expects the pill.

---

## 15. The owner's decisions (2026-11-15)

**Status: folded in.** Where the body contradicted them it now follows them: decision 3 removed the agent's `live backend` and made
`live ship` a checklist; decision 6 removed the auto-reload checkbox; decisions 2 and 8 became one `TOOL_LIMITS` entry.

1. **Per tab,** as long as a live tab stays live while its path changes: the channel is the tab's for its life (§6.3), checked in Appendix B (Phase 3 (e)).
2. **A reserved slot.** The three dev-server slots are there so agents working several issues do not start too many; the live build and the
   release share one `extension-live` slot of their own (§12).
3. **The manual switch is enough.** No narrower account for live backends. The owner accepts the change as a whole, and on that acceptance
   everything is swapped: the UI and every changed backend, in one release (§7.5).
4. **Push straight to `main`,** with the agent bumping the version.
5. **Install as the current user,** and show the feature only to admins: no handed-over token; an open admin tab makes the catalog upgrade
   with its own session (§8, §11).
6. **Auto-reload off, with a prompt** (the recommendation). *Changed 2026-11-17: on, never under the person (see "Live reload").*
7. **Live data is shared with stable,** writing only through explicit routes (the proposal; "one for the whole cluster").
8. **One live slot, cluster-wide** (the recommendation).
9. **Left to the design: installation stays in the browser.** With decision 5 the install is an admin tab's anyway, so one install path is
   the cleaner one; the release Job builds and publishes only (§8).
10. **The live UIPlugin is loaded by every tab:** fine, the cluster has one person.

The cluster has one person (2026-11-15): nothing here needs a second person's access, and the refactor skips its multi-tenant parts.

**Decisions this refresh raised, settled 2026-11-15** (the owner asked for the plan to be implemented; each follows
the owner's answers above where they speak to it, else the recommendation; any of them can be revisited):
- **A. Who creates the live UIPlugin** (§6.2): **the owner's tab, at Start,** as the person (decision 5: install as the
  current user; decision 9: installation stays in the browser). dev-api only patches and deletes it, by name, so no `create`
  in `cattle-ui-plugin-system` is granted to it. The slot's sweep deletes it; a slot started with no tab open waits for one.
- **B. Where a live dev-api's writes run** (§7.1): forwarded to the stable holder by default; routes the live tree adds are
  served live; changed routes are served live only when the owner names them at the switch.
- **C. The road of the backend switch** (§7.5): one aggregator allowlist entry (about 30 of the 580 bytes left).
- **D. Where the release Job runs** (§8): the experiment workspace's namespace as `dev-workspace`, with B3's credential
  helper; no token in the Job.
- **E. Pushes that are not experiments** (§8): the workstation keeps publishing those; the runner publishes only what an
  experiment's Ship pushed.
- **F. The build tool's Service type** (§6.1): ClusterIP.

---

## 16. Deliberately left out

**Status: As planned**, with three additions.

- **Studio's editor surfaces:** change sets, approvals, before/after outlines, the review queue. The owner asked for speed, and Studio's removal says the editor was not wanted.
- **Hot module replacement** and a whole-dashboard dev server. The real Rancher with a reload is the loop.
- **Live pane scripts:** `boot.sh`, `terminal-tools.sh`, `tmux.conf`, and `shell.sh`/`sessions.sh`/`claude-session.sh`/`chat-hook.mjs` as panes run them. They change by shipping only.
- **Live RBAC.** The twins run under the stable accounts (decision 3); a branch that needs new rights ships them.
- **Live changes to ui-aggregator-api, and a live APIService group.** The aggregator is the cluster's trust base, and an APIService that can point at nothing stops namespace deletion (§7.5).
- **Live changes to the renderer's output.** Only the holder renders; `RENDER_VERSION` moves on ship.
- **Downstream clusters.** Local only, like workspaces now.
- **Multi-user experiments, per-person roles,** and live sessions for anyone but the owner (one person; C6 skipped).
- **A service-worker router**, and editing `@rancher/shell` itself (the old Studio dev pod could; a library build cannot).
- **GitHub Actions CI.** Actions are disabled on the repo, and the in-cluster runner replaces the workstation docker build.

---

## Appendix A: read-only facts checked on 2026-11-15

Each was a GET through Rancher with the owner's token (`https://rancher.ourhome.dev/k8s/clusters/local/...` unless noted), or a read of
code. Times are UTC: the reads ran on the evening of 2026-11-15 locally, which is 02:20-02:35Z on the 16th.

1. **Rancher:** `v2.15.1` (`/rancherversion`, GitCommit `8c257d74`, not Prime). `ui-dashboard-index` is
   `https://releases.rancher.com/dashboard/release-2.15/index.html` and `ui-offline-preferred` is `dynamic`; `/dashboard/` serves
   `js/index.2a475252.js` (4,745,922 bytes). Kubernetes is k3s `v1.36.2+k3s1` on SUSE Linux Enterprise Server 15 SP7.
2. **The served loader** matches shell 3.0.11: one synchronous `forEach` over the listed plugins calling `loadPluginAsync`; `direct === 'true'`
   loads the endpoint itself; `loadAsync` skips an id already on the page, appends an `async` script with `data-purpose="extension"`, calls
   `default` synchronously on load, and removes the element on error. The plugin boot runs once at start (it is one of the app's init
   plugins); shell 3.0.11's login page calls `loadPlugins` again after a local login.
3. **`/v1/uiplugins`** answered 200 in 22 ms with one entry, `dev-extension` 0.3.802, `noAuth: true`, endpoint
   `http://10.43.200.80/extensions/dev-extension/0.3.802`. **Anonymously** it answers 200 with the same entry.
4. **UIPlugin objects:** one, `cattle-ui-plugin-system/dev-extension`, Helm-managed, `noCache: false`, `noAuth: true`, no `direct` or
   `developer` metadata, `cacheState: cached`, `observedGeneration` 752. **No `direct` or `noCache` UIPlugin exists today.**
5. **The node** (`api/v1/nodes`, and the kubelet's `stats/summary` through `nodes/local-node/proxy`): 12 cores, 65,166,836 Ki (62.1 GiB),
   110 pods, all allocatable. At 02:32Z: 1.64 cores in use, working set 17.7 GiB, 44.4 GiB available, 164 GiB of 457 GiB disk free, 18,562
   processes. `metrics.k8s.io` answers 404 (no metrics-server); the load average is not in any API, so the load gate reads `/proc/loadavg`.
   The busiest pods: the agent pod (550m, 3.7 GiB), github-browser (38m, 1.6 GiB), dev-api (7m, 74 MiB).
6. **Pods:** 52 Running and 4 Succeeded; 31 in `dev-lte-*` namespaces (32 containers request 512Mi), 7 in dev-system, 1 in dev-agents,
   2 legacy workspaces. **No tool namespace** (`dev.rancher.io/tool`).
7. **TOOL_LIMITS:** `{ 'dev-server': 3 }` in tool-limits.mjs, and dev-api's live `/tools` answers `limits: {"dev-server": 3}` with no tools.
8. **Releases installed:** the `dev-api`, `external-services-api` and `ui-aggregator-api` ConfigMaps and `dev-agents/agent` are all labelled
   `dev.rancher.io/version: 0.3.802`. dev-api's ConfigMap keys are `seed.json.gz.b64`, `server.mjs` (the loader), `server.mjs.gz.b64` and
   `version`. The Helm App `dev-extension` is deployed at 0.3.802. ClusterRepo `dev-extension` is `http://10.43.200.80`, last
   `forceUpdate` 02:20:54Z; `dev-extension-repo`'s `index.yaml` lists 0.3.793 to 0.3.802.
9. **dev-system:** Deployments `dev-api`, `external-services-api`, `ui-aggregator-api` (RollingUpdate), `dev-extension-repo`, `dev-vpn`,
   `github-browser`, `figma-mcp`; every one 1/1. The `dev-api` Service and Deployment select `app: dev-api`; dev-api mounts the workspaces
   hostPath at `/dev-workspaces`, its ConfigMap at `/seed`, the agent workspace read-only and `dev-api-templates`.
10. **The Lease** `dev-api-holder`: held by `dev-api-5b4dc4ff4f-n8nxc@10.42.0.103`, `leaseTransitions` 7, renewed seconds before the read.
    dev-api's `/system/calls` says it holds it, and all nine informer kinds are current (42 Installations, 33 workspace namespaces, 0 tool
    namespaces, 14 Apps).
11. **ui-aggregator-api** `/status`: release 0.3.802, ready, serving, the APIService exists and is trusted. Its size is 91,420 bytes as sent,
    580 left of 92,000 (`tests/ui-aggregator-api-size.test.mjs`).
12. **RBAC:** dev-api's ClusterRole has no rule for `catalog.cattle.io` (no `uiplugins`, no `clusterrepos`). dev-api's account is bound to
    `dev-api` and, through `dev-api-edit`, to cluster-wide `edit`.
13. **dev-api's `GET /`** answers `{"api":"ok"}` with `X-Dev-Api-Pod`; no route reports its release. agents-api answers `X-State-Seed`.
14. **The experiment's repo:** no Installation is labelled `dev.rancher.io/repo=codyrancher__dev-extension-priv`. The 14 Apps include
    `lte-dev-server`, `lte-storybook`, `lte-rancher` and `lte-firefox`.
15. **The agent pod** mounts `/var/lib/rancher/dev-workspaces` at `/workspaces` and its seed ConfigMap at `/seed`; the Deployment is labelled
    0.3.802. Service `agents-api` maps 8111 to 8111 and selects `app: agent`. `state-api.sh` reads `SEED`, `STATE_API_RUN` and `STATE_API_PORT`.
16. **The bundle:** 0.3.802's main file is 5,324,541 bytes through `/v1/uiplugins/.../plugin/`; its chunks are named by id; `dist-pkg` holds
    31 MB with maps. The last logged workstation `build-pkg` (2026-10-12) took 35.9 s.
17. **Code:** `index.ts` has no gate; `ensureCurrent` orders by release (0.3.780); `DEV_API`/`devApiOn` are the page's one address (step 21);
    `AGENTS_API_URL` is read from env and `EXT_SERVICES_URL` is not; no generator has `--out`; no page code calls `?action=upgrade` or
    `forceUpdate`; `MESSAGE_TEMPLATES` is `review`, `review-again`, `address-feedback`, `fix`.
18. **layout.mjs** (ai-skills-priv `3e858310`, read through the GitHub API): see §10. dev-extension-priv tracks only
    `pkg/dev-extension/CLAUDE.md` of those files, and its `.gitignore` names only `node_modules/` and `dist-pkg/`.

## Appendix B: what each phase must verify first

"Now" marks what was answered read-only today (Appendix A); the rest needs the phase's own objects, and each runs before or inside the
phase that needs it, read-only or on scratch objects.

**Phase 0**
- (a) An `lte-` workspace on dev-extension-priv prepares: clone, dependencies installed, `node_modules/.bin/vue-cli-service` present. Needs a throwaway.
- (b) **Now:** layout.mjs leaves the repo's own CLAUDE.md alone and writes `.claude/` into the checkout (§10). This was the old item 9.

**Phase 1**
- (a) The webpack spike, in the tool pod itself: cold and incremental build times, peak memory, contenthash chunk names under the lib target,
  and that the UMD's automatic public path resolves `chunks/` relative to `entry.js` through the service proxy. Old item 4.
- (b) `--no-clean` with `--watch`: vue-cli does not wipe the destination on each rebuild. Old item 5.
- (c) The service proxy passes `Cache-Control: no-cache`, the ETag and a 304 through Rancher's proxy for `entry.js`.
- (d) **Now:** the node's capacity and today's load (A5, A6), and `TOOL_LIMITS` (A7).

**Phase 2**
- (a) **Now:** the loader order on Rancher 2.15.1's served dashboard holds (A2); the scripts are `async`, so the gate handles both orders. Old item 2.
  **Answered by the rig** (Phase 2, as built): both download orders, against shell 3.0.11's own loader text.
- (b) **Now, from source:** a local login loads plugins a second time (shell 3.0.11's login page). The Chrome rig exercises it before release.
  **Answered by the rig:** one product either way, and the gate decides when the shell marks the sign-in, after that second load.

**Phase 3**
- (a) How long `/v1/uiplugins` takes to list a new direct CR. Old item 1. **Now:** none exists today, so the first one is the test (A4).
- (b) Whether the anonymous listing leaves out a `noAuth: false` plugin. **Now:** the anonymous listing answers, and today's only plugin is `noAuth` (A3).
- (c) Sign-in: a local login in a fresh context with the channel live initialises exactly one bundle; an SSO login loads both at boot. Old item 3.
- (d) The Extensions page with a failing direct plugin shows an error badge and no growl, by stopping the tool with the UIPlugin present. Old item 6.
- (e) A live tab stays live across route changes, a reload, a cluster switch and the sign-in redirect (decision 1), read from `window.__devChannel`
  after each; and which channel a duplicated tab and a ctrl-clicked link get. Old item 11.

**Phase 5**
- (a) The release Job's time and peak memory for `yarn install`, the tests and `build-pkg` in the cluster. **Now:** a workstation build took 36 s in October (A16).
- (b) B3's credential helper answers a Job pod running as `dev-workspace` in the workspace's namespace, as it answers the workspace's own pod.
- (c) Which external-services-api route reads a branch head, for the runner's backstop.
- (d) The install hand-off: of two open admin tabs exactly one upgrades, with a no-op upgrade to the installed version. Old item 7.
  **Now:** the page makes no catalog call today, so this is new code (A17).

**Phase 6**
- (a) A twin with `DEV_API_ROLE=live` takes no Lease and starts none of the every-process loops (tests, then its counters live).
- (b) A write the twin forwards is credited to its first caller by the holder once `holderPeerAt` is widened.
- (c) Old item 8 is retired: no live APIService is planned. C1 already established why an unavailable one stops namespace deletion.
- (d) For 6c: the stable external-services-api's GitHub calls a minute are unchanged with an answer-only twin running.

**Phase 7**
- (a) The cost of a second agents-api in the agent pod: `GET /system/calls` and `/served` on both, for 10 minutes, with one live tab open. Old item 10.
- (b) **Now:** the agent pod's mounts, the `agents-api` Service's selector and `state-api.sh`'s parameters (A15).
