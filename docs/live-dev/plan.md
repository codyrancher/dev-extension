# Live dev for dev-extension: hosting and live-editing the extension inside its own cluster

Proposal, 2026-11-14. Research and planning only: nothing was changed in any repo or on the cluster.

**What this is based on:**
- dev-extension at `742d559f`. The repo is at 0.3.777, and the cluster has 0.3.778 installed. Step B1 (external-services-api) is uncommitted in the working tree.
- Rancher's extension loader, read from `@rancher/shell` 3.0.11 in the repo's `node_modules`. There is no rancher/dashboard checkout under `/home/sxenog/projects`, so Rancher's server-side behaviour comes from knowledge plus evidence on this cluster. Each place that depends on it says so.
- The Extension Studio clone at `/tmp/claude-1000/extension-studio`, last commit 2026-09-05.
- Read-only GETs on the local cluster.

---

## 1. The idea in six lines

1. **An experiment is a workspace** on `codyrancher/dev-extension-priv` (an `lte-` workspace, made by `POST /workspaces`). One experiment at a time is bound to **the live slot**.
2. **`dev-live`**, one leased pod in `dev-system`, watches that checkout. It builds `pkg/dev-extension` as a UMD library with webpack `--watch` and serves the **last good build**.
3. **A second UIPlugin, `dev-extension-live`** (`direct: "true"`, `noCache: true`), points at `dev-live` through the apiserver service proxy. This is Rancher's own "developer load, persisted" shape, and Extension Studio's Publish already proved it on this Rancher.
4. **Rancher loads both bundles; each entry point is a gate.** A bundle initialises only if this tab's channel (in `sessionStorage`) is its own.
   - Switching is: set the channel, reload. Nothing is installed.
   - Other tabs stay stable.
5. **Each backend gets a live twin beside the stable one:** `dev-api-live`, `external-services-api-live`, and a second agents-api process on port 8112.
   - Each runs code from the shared disk and is hot-swapped, keeping the last good copy.
   - The live UI picks its backends per page load. The stable UI never sees them.
6. **Ship = the agent pushes `main` with a version bump.**
   - dev-api's release runner builds in the cluster and publishes the `charts` branch; an open admin tab installs it through Rancher's catalog as the person (decision 5).
   - It watches the rollout, and if the rollout fails it rolls back with a pin.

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
    API["dev-api :8080<br/>(lease holder; owns /live)"]
    APIL["dev-api-live :8080<br/>(role=live, never holds the lease)"]
    LIVE["dev-live :80<br/>watch build + last-good server"]
    REL["dev-release-&lt;v&gt; Job<br/>(build, test, chart)"]
  end
  subgraph agents["dev-agents / agent pod (template untouched)"]
    AA["agents-api :8111 (stable /seed)"]
    AAL["agents-api :8112<br/>(SEED=/workspaces/.live/seed/&lt;n&gt;)"]
  end
  WS["lte-dx-&lt;topic&gt; workspace<br/>checkout of dev-extension-priv<br/>(agent edits via dev-shell)"]
  DISK[("/var/lib/rancher/dev-workspaces<br/>.live/{builds,chunks,seed,dev-api}")]

  TS --> P1 & P2
  TL --> P1 & P2
  P2 -. "script src via service proxy" .-> LIVE
  TS -- "services/http:dev-api" --> API --> AA
  TL -- "services/http:dev-api-live" --> APIL --> AAL
  WS --- DISK
  LIVE --- DISK
  APIL --- DISK
  AAL --- DISK
  API -- "renders, leases, sweeps" --> LIVE & APIL
  API -- "on push to main" --> REL
```

---

## 2. What exists today, and the facts the design depends on

| Piece | Where | Fact that matters here |
|---|---|---|
| The bundle | UIPlugin `dev-extension` 0.3.778, `cacheState: cached`, endpoint `http://10.43.200.80/extensions/dev-extension/0.3.778` | Main file is 5.5 MB minified (`dist-pkg/dev-extension-0.3.777`). Rancher serves it from its cache at `/v1/uiplugins/dev-extension/<v>/plugin/...`. |
| Publish | `scripts/publish-local.sh` and `install-local.sh <v>`, run from the workstation | The build is a docker job on the workstation. `charts` is force-pushed as one commit holding 10 versions. `dev-extension-repo` (git-sync + nginx on the fixed ClusterIP 10.43.200.80) serves it about 15 s later. Install is forceUpdate, then `?action=upgrade`, retried until the UIPlugin flips. About 2 minutes in all. There is no CI: Actions are disabled. |
| Installation | The page, on every load: `installDevResources` (product.ts) and `ensureAgent` (index.ts) | dev-api's and ext-api's source go through `ensureSourceConfigMap` (api.ts):<br>• a version label, and an older tab never overwrites a later release;<br>• rolled only when the write landed;<br>• one PUT through Rancher's proxy, which refuses bodies over 1 MiB. |
| The agent seed and pod | `ensureAgent` → `ensureCurrent` (ensure.ts), ConfigMap `dev-agents/agent` | **`replaceIfStale` compares only a fingerprint, so nothing stops an older tab overwriting a newer seed.** The pod template carries `agentBootVersion()` (boot.sh, terminal-tools.sh, tmux.conf). Changing those rolls the pod and ends every conversation. |
| agents-api | `seed/agent/state-api.mjs` on port 8111, supervised by dev-api through one exec | `state-api.sh` already takes `SEED`, `STATE_API_RUN` and `STATE_API_PORT`, and state-api.mjs takes `STATE_API_SEED`/`STATE_API_PORT`. A second instance needs no new code in the pod. |
| dev-api's background work | `autoLease()` in server.mjs (the file `/dev-workspaces/.automations/lease.json`), and the timers started in `server.listen` | **Two kinds of background work:**<br>• **lease-gated** (17 `auto.holder` checks): automations, the stage store, the skill rollout, strata backup, GitHub "wanted";<br>• **run in every process**, idempotent so two pods can overlap during a roll: housekeeping `sweepOnce`, `restIdle` (closes idle conversations), `reconcileTeardown`, `reconcileWorkspaces` (finishes deletes), `reapTools`, `wsSetupTick` and `wsDeleteTick`.<br>A second dev-api running *different code* would join both. |
| dev-api's address in the browser | `http:dev-api:8080` hard-coded in about 10 places | github-store.ts, workspace-service.ts, events.ts, reviews.ts, api.ts (three), pod-state.ts, conversations.ts, ranchers.ts, previews.ts. |
| Tools | Rendered by dev-api (JSON templates), leased 90 min, swept every 60 s | `TOOL_LIMITS = { 'dev-server': 3 }` (tool-limits.mjs); the owner set three as the ceiling on 2026-11-12. `bin/tools` is written by `layout.mjs` in ai-skills-priv. |
| The node | One node: 12 cores, 62 GiB, a 110-pod ceiling | 50 pods were running at the time of reading. About 33 `lte-` workspace pods request 512Mi each and run `sleep infinity`. No tool pods were up. |

**Two existing hazards this plan has to fix first:**
- **`ensureCurrent` has no version ordering.** An older tab rewrites the agent seed, and a live build would do the same.
- **`pkg/dev-extension/CLAUDE.md` is still Extension Studio's guide.** It says "`vue-cli-service serve` is watching /app" and points at the barn repo.

---

## 3. Extension Studio: what it did, why it went, what to keep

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
| A whole-dashboard dev server per extension (about 2 GB each, always on) | One **library** build of one package, one at a time, leased, counted in the webpack cap |
| A UIPlugin with `direct: "true"` loaded through the service proxy | **Kept.** It is the one Rancher mechanism proven here. Named `dev-extension-live` so it never collides with `dev-extension`. Studio named the UIPlugin after the package. |
| Bundle in `/app/public`, gone with the pod; rollback = rebuild a git ref | Every build kept on the shared disk; fallback is a pointer flip with no rebuild |
| Failure state in the tab, later in the pod | One `/live` record in dev-api, pushed to every tab and readable by agents |
| The preview's installers ran against shared objects | **The live build never runs a stable installer** (compile-time channel). Every installer is version-ordered. |
| An approval queue before publish | Dropped: the owner's priority is speed. Safety comes from the per-tab channel and last-good, not from a gate. |
| `?t=` cache-busting on the endpoint | The entry is served `no-cache` with an ETag, and chunks are content-hashed and immutable |

---

## 4. How Rancher loads an extension: what the design relies on

**From `@rancher/shell` 3.0.11 (code read):**
- `plugins/plugin.js` fetches `/v1/uiplugins` and, in one synchronous `forEach` over `entries`, calls `$extension.loadPluginAsync(plugin)` for every plugin that passes `shouldNotLoadPlugin`.
  - So every extension's `<script>` element is in the DOM before any of them runs. The gate relies on this.
- `shouldNotLoadPlugin` needs `name`, `version`, an `endpoint`, and `metadata['catalog.cattle.io/ui-extensions-version']`. Without the last one it answers `apiAnnotationMissing`.
- `loadPluginAsync` (core/extension-manager-impl.js) decides where the script comes from:
  - with `metadata.direct === 'true'`, the script `src` is `plugin.endpoint` itself;
  - otherwise it is `/v1/uiplugins/<name>/<version>/plugin/<main>`.
  - The id is `${name}-${version}`, with `-developer-load` stripped. `loadAsync(id, url)` adds `<script id=id>`, waits for `window[id].default`, calls it **synchronously** with `(plugin, internal)`, then runs `applyPlugin(plugin)`.
  - If the script fails to load, its element is removed and `uiplugins/setError` is recorded. A failed plugin does not break the page.
- **Developer load** (`dialog/DeveloperLoadExtensionDialog.vue`) comes in two forms:
  - **Not persisted:** `$extension.loadAsync(name, url)` on a page that has already booted. Here that would load the live bundle *on top of* an initialised stable one: the same product and the same routes twice. It is also gone on reload.
  - **Persisted:** it creates a UIPlugin `{name: '<x>-developer-load', endpoint: url, noCache: true, metadata: {developer, direct: 'true', ui-extensions-version: '>= 3'}}`. This plan uses that shape under its own name.
- `?safemode` loads no extensions at all. It stays the last-resort escape.

**From this cluster:** Studio's Publish loaded `direct` UIPlugins whose endpoint was a relative service-proxy path on this Rancher. Apps Plus ran that way with `cacheState: disabled`. So a relative endpoint, with the browser fetching through Rancher carrying the session cookie, is proven here.

**Not verified, and how to find out:** see the appendix. In short:
- how fast `/v1/uiplugins` lists a new direct CR;
- whether Rancher 2.15.1's served dashboard matches shell 3.0.11's loader order;
- how a direct plugin that answers 401 on the login page recovers after sign-in.

---

## 5. The owner's loop, concretely

1. **Start.** In the drawer (Ctrl+Shift+`) the **Live** tab says "No experiment". The owner types "Make the chat's tool pills collapsible" and presses **Start**.
   - dev-api makes (or reuses) workspace `lte-dx-chat-pills` on `codyrancher/dev-extension-priv` with that message (`POST /workspaces {repo, message}`), and binds it to the slot (`POST /live/bind`).
   - dev-api starts `dev-live`. The first build takes the yarn install (shared cache) plus a cold build: minutes, once.
2. **The agent edits** in its checkout (`/workspaces/lte-dx-chat-pills/dashboard/pkg/dev-extension/...`, the usual dev-shell tunnel).
   - Each save is rebuilt incrementally. The target is serving within about 10–20 s of a save; measure it in the spike.
   - The Live tab's header shows `#43 ok 8.1 s`.
   - The agent runs `live wait`, checks its change in its own live tab in the shared browser (§10), and says "ready".
3. **Try it.** The owner presses **Live** on the tab's toggle, or **Open live tab**, which opens a new tab at the current URL with `?dev-channel=live`.
   - The tab reloads (one dashboard boot) on build #43.
   - A pill in the corner reads `LIVE #43 · Stable ↩`.
   - When #44 lands the pill says `#44 ready · reload`. Auto-reload is a per-tab checkbox, off by default.
4. **Day-to-day work** continues in every other tab, which never runs live code.
   - The owner can keep asking from a stable tab, since the Live tab exists in the stable bundle too, and only flip when there is something to try.
5. **Flip back:** the pill's **Stable ↩**, or `?dev-channel=stable`. One reload.
6. **Ship.** **Ship** in the Live tab:
   1. The agent rebases on `origin/main`, regenerates (`gen-dev-api`, `gen-seed`, `gen-ext-api`), runs the tests, bumps the version, and pushes `main`.
   2. dev-api's release runner builds 0.3.779 in the cluster and publishes it, and the owner's open tab installs it as them (§8). The Live tab shows each step.
   3. Every tab gets "0.3.779 installed: reload". The live tab gets "your change is in stable: switch to stable and end the experiment?"
7. **Broken edit.** The build fails, `dev-live` keeps serving #43, and the Live tab shows the first error, with the log behind a click.
   - A bundle that builds but throws at init makes the live tab fall back to stable by itself, with the reason in the pill (§6.4).

```mermaid
sequenceDiagram
  participant O as Owner (Live tab)
  participant A as dev-api (/live)
  participant C as Agent (workspace conversation)
  participant L as dev-live
  participant T as Owner's live tab
  O->>A: Start "make pills collapsible"
  A->>C: POST /workspaces {repo: dev-extension-priv, message}
  A->>L: render + lease dev-live (bound to the checkout)
  C->>C: edit files in the checkout
  L->>L: webpack --watch rebuild
  alt build ok
    L->>L: builds/44 written, current → 44
    L-->>A: status ok #44 (SSE)
    A-->>O: push /live rev++
    A-->>T: push "#44 ready"
    T->>T: reload: Rancher loads both, gate picks live, #44
  else build failed
    L->>L: current stays 43, status failed + first error
    L-->>A: status failed
    A-->>O: push "#44 failed: <first error>"
  end
```

---

## 6. The UI half

### 6.1 `dev-live`: build, serve, keep the last good

**Objects.** dev-api renders them the way it renders tools, because an agent's `live start` must work with no page open:
- Deployment and Service `dev-system/dev-live` (port 80), `Recreate`, 1 replica;
- a lease annotation on the Deployment (`dev.rancher.io/lease-expires`), renewed while a live tab is visible or the agent is working, and swept by the existing 60 s sweeper;
- scaled to 0 on expiry, with the UIPlugin deleted, so stable tabs pay nothing between experiments.

**Mounts.** The shared disk `/var/lib/rancher/dev-workspaces` at `/dev-workspaces`. The bound checkout is `/dev-workspaces/<ws>/dashboard` (the checkout directory is called `dashboard` whatever the repo; see workspace-provision.mjs).

**The `build` container** (node:24, nice 15, ionice idle, plus the start gate that waits while load is over 1.5 × cores, copied from serve.sh):
- `yarn install --frozen-lockfile --prefer-offline`, only when the hash of `yarn.lock` moved. Cache in `/dev-workspaces/.shared/yarn-cache`; a yarn cache is safe to share, unlike hard-linked `node_modules`.
- Then, in `pkg/dev-extension`, with the `.shell` symlink made once as `build-pkg.sh` does:

  ```bash
  VUE_CLI_SERVICE_CONFIG_PATH=/live-config/vue.config.js \
    vue-cli-service build --target lib index.ts --name dev-extension-live-1.0.0 \
      --formats umd --dest /dev-workspaces/.live/staging --no-clean --watch
  ```

- `/live-config/vue.config.js` wraps the package's own config the way serve.sh already passes a config. It needs a `package.json` beside it, and the checkout stays untouched.
  - It adds `DefinePlugin({'process.env.DEV_CHANNEL': '"live"'})` and sets `optimization.minimize = false`.
  - It sets `output.chunkFilename = 'chunks/[name].[contenthash:8].js'` and `watchOptions = {ignored: /node_modules/, aggregateTimeout: 1500}`.
  - It adds a `LiveDonePlugin`. When webpack is `done`:
    - **With errors:** write `status.json {state: 'failed', errors[0..5], at}` and leave `current` alone.
    - **Clean:** copy the entry to `.live/builds/<n>/entry.js`, copy the new chunks into the flat `.live/chunks/` (contenthash names never collide, so a tab still on #43 still finds its chunks), check it, then rename `current.json.tmp` over `current.json`, which is atomic, and write `status.json {state: 'ok', build: n, sha, dirty, ms}`.
    - **The check:** `node --check` on the entry, and a scan that it defines `window['dev-extension-live-1.0.0']`.
- **Production mode, unminified, and why.** It is built the way the release is, so prod-only bugs show in live, not after ship (memory `vue-branch-key-prod-only-bug`). Minifying would cost most of the rebuild time.
- **Type errors** are reported as warnings in the status, not blockers: speed first. The release build blocks on them.

**The `serve` container**, a tiny node server of about 150 lines:
- `GET /entry.js`: `builds/<current>/entry.js`. A first line is prepended: `window.__devLiveConfig = {build, sha, backends}` (§7.5), so toggling a backend needs no rebuild. Served `Cache-Control: no-cache` with an ETag, so an unchanged build is a 304.
- `GET /chunks/*`: `Cache-Control: immutable`.
- `GET /status` and `GET /events` (SSE), plus `GET /log/<lines>`. Parameters go in the path, never the query string (memory `rancher-proxy-websocket-query`).
- `POST /hold/<minutes>`: keep serving the current build while an agent measures. Released automatically.
- Kept: the last 10 builds, and chunks referenced by them; the rest is swept. About 15–20 MB a build unminified (estimate).

### 6.2 The second UIPlugin

dev-api creates it while the slot is up, and deletes it when the slot sleeps or stops:

```yaml
apiVersion: catalog.cattle.io/v1
kind: UIPlugin
metadata: { name: dev-extension-live, namespace: cattle-ui-plugin-system }
spec:
  plugin:
    name: dev-extension-live
    version: 1.0.0                     # fixed: id = dev-extension-live-1.0.0 = the UMD global
    endpoint: /k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-live:80/proxy/entry.js
    noCache: true
    noAuth: false
    metadata:
      direct: "true"
      developer: "true"
      catalog.cattle.io/ui-extensions-version: ">= 3.0.0 < 5.0.0"
      catalog.cattle.io/display-name: "Dev Extension (live)"
```

- **Rights:** dev-api's ClusterRole gains `create` on `uiplugins.catalog.cattle.io`, and `get/patch/delete` with `resourceNames: [dev-extension-live]`. The page installer adds them (`ensureRules`).
- **The UIPlugin is global, every user's tabs load the entry.** The entry is the gate and does nothing in a stable tab. On this single-person cluster that is acceptable; see the open questions.

### 6.3 The per-tab gate (`index.ts`, both builds)

- Today's `index.ts` body, with all its imports and the three global stylesheets, moves to `main.ts`.
- Webpack evaluates a module only on its first `require`, so a bundle whose gate returns early injects no CSS, starts no timers and installs nothing.
- `channel.ts` holds the channel logic. `CHANNEL` is `process.env.DEV_CHANNEL`, which is `'live'` only in dev-live builds and `'stable'` in releases.
- **The channel holds for the life of the tab** (decision 1). It is read from `sessionStorage` at every page load, never from the URL alone, so route changes inside the dashboard, reloads, cluster switches and Rancher's sign-in redirect all keep a live tab live. `?dev-channel=` only sets it, and only the pill's **Stable ↩** (or `?dev-channel=stable`) ends it. A tab opened from a live tab starts stable, except through **Open live tab**.

```ts
// index.ts
import { CHANNEL, wantedChannel, liveScriptPending, mountChannelPill, watchLiveOrFallBack, noteFallback } from './channel';

export default function(plugin: IPlugin, internal: any): void {
  const want = wantedChannel();   // ?dev-channel= (saved, then stripped) else sessionStorage 'dev.channel', default 'stable'

  if (CHANNEL === 'live') {
    if (want !== 'live') {
      return;                     // a stable tab: nothing else in this bundle is evaluated
    }
    (window as any).__devChannel = { active: 'live', build: (window as any).__devLiveConfig?.build };
    try {
      require('./main').default(plugin, internal);
    } catch (e) {
      (window as any).__devChannel.failed = String(e);
      throw e;                    // the shell records "Could not initialize plugin"
    }

    return;
  }

  // The stable bundle.
  if (want === 'live' && liveScriptPending()) {   // <script id="dev-extension-live-1.0.0"> is in the DOM, or already ran
    mountChannelPill('waiting');                   // plain DOM, no Vue: works even if the live bundle is broken
    watchLiveOrFallBack();                         // see 6.4
    return;
  }
  if (want === 'live') {
    noteFallback('the live build is not running');  // no live UIPlugin, or its script already failed
  }
  require('./main').default(plugin, internal);
}
```

**Why sessionStorage:**
- It is per tab and survives a reload, which is exactly "this tab is live".
- A new tab opens stable unless its link carries `?dev-channel=live`.
- localStorage would flip every tab.

### 6.4 The escape hatch and the fallback

**The pill** is mounted by the *stable* bundle's gate in live tabs, as plain DOM in the bottom-left corner: `LIVE #44 · 12 s ago · Stable ↩`.
- It sits outside the live bundle on purpose: if the agent breaks the drawer, the way back still works.
- It reads `/live` once on load and on `visibilitychange`, and runs no timers while hidden.

**`watchLiveOrFallBack`** checks every 250 ms, for at most 20 s after sign-in:
- `window.__devChannel.active === 'live'` and not `failed`: done.
- `failed`, the live script's `error` event, or the 20 s timeout: write `sessionStorage['dev.channel.fallback'] = reason` and `location.reload()`.
  - On that reload the gate sees the fallback note, initialises **stable**, and the pill says `live #44 failed to start: <reason> · Retry live`.
- The timer starts only once signed in (`whenLoggedIn`). Before sign-in, the live entry answers 401 through the proxy, and the shell loads extensions again after authentication (its own comment in `loadAsync`).

**Last resorts:** `?dev-channel=stable`, then Rancher's `?safemode`.

### 6.5 New builds reaching a live tab

- dev-api follows `dev-live`'s `/events` over one connection, and republishes it as the versioned `/live` record on its existing push channel (`events.ts`).
- A live tab that is subscribed shows `#45 ready · reload`, or reloads when auto-reload is on and the tab is hidden or idle.
- A tab under measurement is protected by `POST /hold` (§10).

### 6.6 Rejected for the switch

| Option | Why not |
|---|---|
| Patch the one `dev-extension` UIPlugin to the live build | Global, not per tab. Day-to-day tabs would get every half-made build. |
| Developer Load (not persisted) from the live tab | Loads on top of an already-initialised stable bundle: the same product and routes twice. Lost on reload. |
| A service worker rewriting `/v1/uiplugins` | Scoping it to `/` needs `Service-Worker-Allowed` on Rancher's origin. A broken worker would capture every tab of Rancher and outlive reloads. |
| Studio's whole-dashboard dev server with HMR | About 2 GB always on, not the real Rancher, and HTML through the apiserver proxy gets rewritten (README "Share links"). Possibly a later "HMR mode"; not needed for the loop. |
| A stable-side loader that fetches the live bundle by synchronous XHR and evals it | It would spare stable tabs the download. Kept for later (Phase 5): it needs eval allowed under Rancher's CSP and a sync XHR on the main thread. |

---

## 7. Backend changes

### 7.1 Principles

- **A twin beside the stable one, never in place of it.** Names carry `-live`, and the stable objects are never written by anything live.
- **Live code reaches the cluster through the shared disk, not a ConfigMap PUT through Rancher's proxy.** No 1 MiB limit, no kubelet ConfigMap sync (up to a minute), no pod roll.
- **Immutable code directories.** Each live build is `/dev-workspaces/.live/<piece>/<n>/`. A process is started with the *resolved* directory, never a moving symlink. A pointer flip therefore never strands a running process's lazy imports (the 0.3.778 seed-swap bug).
- **Hot swap with last-good:** start the new copy beside the old, health-check it, switch traffic, stop the old. If the new one fails, keep the old and say why.
- **Live does no background work of its own.** `DEV_API_ROLE=live` has two effects:
  - `autoLease()` returns false without touching `lease.json`, so every `auto.holder` job is off.
  - `server.listen` starts **none** of the every-process loops: no housekeeping, no `restIdle` (which would close the person's idle conversations under live code), no `reconcileTeardown` or `reconcileWorkspaces`, no `reapTools`, no `wsSetupTick` or `wsDeleteTick`, and no supervision of the *stable* agents-api.
  - Only the read-side followers run (`followAgents` against *its* agents-api, `followGithub`), so pushes to the live tab work.
  - A test enumerates the timers in `server.listen` and the `auto.holder` sites, so a new loop cannot slip past the gate.
- **Data is shared, not copied.** Live dev-api reads and writes the same ConfigMaps and `/dev-workspaces` files, so the experiment works on real data.
  - Its writes happen only on explicit request routes.
  - A format change must keep the old reader working; that is already the rule (`<name>.pre-refactor` in refactor-plan.md).
  - See open question 7.

### 7.2 dev-api-live (Phase 3)

**Objects:** Deployment and Service `dev-system/dev-api-live` (8080), and ServiceAccount `dev-api-live` bound to the existing `dev-api` ClusterRole.
- If the experiment needs new rights, the live slot's "apply RBAC" button writes a separate ClusterRole `dev-api-live-extra` from the live tree, as the person.
- The mounts are dev-api's: the workspaces hostPath read-write, and the agent workspace read-only.
- Rendered by dev-api with the slot's lease.

**The supervisor** is node, listening on :8080:
- On a change under `pkg/dev-extension/dev-api/` or the shared `pkg/dev-extension/*.mjs`, debounced 1.5 s, it runs:

  ```bash
  node scripts/gen-dev-api.mjs --out /dev-workspaces/.live/dev-api/<n>/server.mjs   # new flag; same inlining + terser as the release
  node --check /dev-workspaces/.live/dev-api/<n>/server.mjs
  ```

  It also runs `tests/dev-api-size.test.mjs` against the output, and only warns: this is what would fail at ship (the 900 KB budget).
- It starts the child on a free port with `PORT`, `DEV_API_ROLE=live`, `AGENTS_API_URL` and `EXT_API_URL` taken from the slot's backend modes (§7.5).
- It health-checks `GET /`, then switches its proxy (HTTP plus WebSocket upgrades, piped as raw bytes after the head) and stops the old child.
- A child that dies within 60 s of the switch: switch back to the previous good one, and record the crash with the last 40 lines of its log.

**Small changes to dev-api** (Phase 0d):
- The role gate.
- `AGENTS_API_URL` and `EXT_API_URL` from env, defaulting to today's.
- The agents-api supervision parameterised by `AGENTS_API_PORT`, `AGENTS_API_SEED` and `AGENTS_API_RUN`, so dev-api-live supervises the *live* agents-api the same way.

### 7.3 external-services-api-live (Phase 3)

- The same shape as 7.2 (`gen-ext-api.mjs --out`). It holds GitHub and Jira tokens, so it reads the same secret store under its own ServiceAccount with the same Role.
- **Off by default.** Two GitHub clients double the GitHub calls the refactor just cut (65 → 19 a minute), and both would poll.
- When live is on, the live copy must not run the store's pollers unless asked: `EXT_API_ROLE=live` makes it answer requests only.

### 7.4 agents-api and the seed (Phase 4)

**A sibling process in the same agent pod**, so the pod template is untouched:
- dev-live builds the flat seed with `node scripts/gen-seed.mjs --out-dir /dev-workspaces/.live/seed/<n>` (a new flag).
- The agent pod sees that directory at `/workspaces/.live/seed/<n>`, because it already mounts the dev-workspaces parent.
- dev-api-live supervises it with the existing script and env:

  ```bash
  SEED=/workspaces/.live/seed/<n> STATE_API_RUN=/tmp/.state-api-live STATE_API_PORT=8112 \
    sh /workspaces/.live/seed/<n>/state-api.sh restart
  ```

- A new Service `dev-agents/agents-api-live` selects `app: agent` on target port 8112, the way `agents-api` targets 8111 without declaring a containerPort. No pod roll, no conversation ended.
- **Last-good:** dev-api-live keeps the previous `<n>`. A sibling that does not answer `/healthz` within 15 s, or crash-loops under its supervisor three times, is restarted on the previous seed directory.

**What is NOT live-swappable, and why** (these change only by shipping):
- `boot.sh`, `terminal-tools.sh` and `tmux.conf`: the pod template hash.
- `shell.sh`, `claude-session.sh`, `chat-hook.mjs` and `sessions.sh` *as panes run them*. Panes call them by absolute `/seed/...` paths, and `sessions.sh` re-execs `/seed/sessions.sh` when run as root.
  - The live agents-api *does* run its own copy of `sessions.sh` for reads (`${SEED}/sessions.sh`), but as root the re-exec lands on the stable one (memory `dev-extension-agent-seed-is-a-mirror`).
  - The plan therefore treats sessions.sh as stable-only, and the Live panel says so when the branch touches it.
- Hook doorbells. `chat-hook.mjs` rings the stable agents-api only, so the live one sees turns on its own tick. Its tick is 5 s rather than 2 s, since every tick runs `sessions.sh states-all` and two instances double that load.

**The live agents-api works on the person's real conversations.** Typing, rename and end through the live UI go through live code. The Live panel says so, and the agent's verification uses scratch conversations only (§10).

**The workspace seed** (skills, rules, CLAUDE.md, layout.mjs in ai-skills-priv) is already live without a release: a commit to ai-skills-priv reaches workspaces within minutes, and the Skills page can override. Nothing new is needed.

### 7.5 How a live UI talks to live backends while stable keeps stable

- **Phase 0b:** one module (`channel.ts`) owns every service address: `devApiBase()`, used by the about 10 call sites that now hard-code `http:dev-api:8080`.
  - A stable build always answers `dev-api`.
  - A live build answers from `window.__devLiveConfig.backends`, which `dev-live` writes into the entry per request from the slot's modes and each twin's health. For example `{"dev-api": "dev-api-live"}` when dev-api-live is serving, and `dev-api` otherwise.
- **One acceptance swaps everything** (decision 3). Live backends run under the stable services' accounts; the only gate is the person. An agent never binds the slot or flips a piece to live, and the owner's **Ship** is the acceptance: the UI and every backend changed on the branch reach stable together in one release, never piece by piece.
- **The decision is per page load, not per call.** Per-call fallback would split reads from writes between two services.
  - If the live twin dies mid-session, the live tab shows a banner: "live dev-api stopped: reload to use stable dev-api".
- **dev-api-live picks its own downstreams** from env: `AGENTS_API_URL=http://agents-api-live.dev-agents.svc:8112` when that piece is live.
- **Once step C lands (ui-aggregator-api as an APIService), live gets its own group** (for example `v1.live.dev.rancher.io` → `dev-api-live`), so identity forwarding is the same. But see the trap in 7.6: it must be registered only while the live twin is up.

### 7.6 The traps already found, and how each is avoided

| Trap (memory) | How the live design avoids it |
|---|---|
| Rancher's proxy refuses a PUT body over 1 MiB, and a failed write left dev-api on old source | Live code never travels in a ConfigMap PUT. The live supervisor runs the size test and warns before ship. |
| A WebSocket upgrade through Rancher's proxy loses its query string | Every live route (status, log, hold, socket) takes its parameters in the path. dev-api-live's supervisor pipes upgrades byte for byte. |
| A seed swap strands lazy imports (kubelet `..data` flip) | Immutable `<n>` directories, started by resolved path; no ConfigMap mount for live code. |
| Two writers: `lease.json`, the stage store, agents-api supervision, rollouts, plus the loops every process runs | `DEV_API_ROLE=live` never claims the lease, starts none of the every-process loops, and never supervises the stable agents-api. A test enumerates both kinds. |
| The agent pod's template hash must not change | Live agents-api is an exec-started sibling plus a Service. No `containerPort`, no env, no mount change. |
| An older tab overwrites a newer release; two versions fight over App fingerprints and ConfigMaps | Live builds compile every installer to a no-op (`CHANNEL === 'live'`). Phase 0c adds the version order `ensureSourceConfigMap` has to `ensureCurrent` too. |
| Publishing rolls dev-system pods and kills CDP measurements | The live loop rolls nothing in dev-system. Ship does, so the panel says "a release is rolling dev-system" and `live wait` waits it out. |
| A down aggregated APIService breaks discovery, so namespace deletion hangs (upstream Kubernetes behaviour, not seen here yet) | No live APIService while the twin can be scaled to 0. Under step C, register the live group only while `dev-api-live` is Ready, and delete it before the twin stops. |
| A second dev server OOM-kills the workspace pod | dev-live is its own pod and never in the workspace pod. The workspace pod still runs nothing (`sleep infinity`). |

---

## 8. Promote: push, then auto-update once the build is complete

**The trigger.** **Ship** in the Live tab, or `live ship`, sends the experiment conversation a message template `ship`, in the same mechanism as `review` / `address-feedback`. The template asks the agent to:
1. rebase on `origin/main`;
2. run the generators (`gen-dev-api.mjs`, `gen-seed.mjs`, `gen-ext-api.mjs`, `gen-agent-seed.mjs`, `gen-cards.mjs`) and fail if anything was stale;
3. run `node --test pkg/dev-extension/tests`;
4. bump `pkg/dev-extension/package.json` to one patch above max(main's version, the newest in the charts index);
5. commit (author `claude@cjackson.dev`, no co-author line, per the owner's rules) and `git push origin HEAD:main`.

This is today's rule ("a push without a version bump publishes nothing"), kept.

**The release runner** lives in dev-api and runs on the lease holder only:
- It watches `main`'s head through external-services-api: one conditional GET every 30 s, rung at once by `live ship`.
- When `package.json` on main names a version newer than the charts index, it takes the release lock (`/dev-workspaces/.release/lock.json`) and renders Job `dev-system/dev-release-<v>`.
  - One at a time, ever. Two overlapping publishes once installed 0.3.126 over 0.3.127.
- The Job runs these containers, sharing an emptyDir:
  1. `alpine/git` clones `dev-extension-priv` at the exact sha. The token comes from the secret store the way `dev-extension-repo`'s sync reads it, or from ext-api's credential helper once step B has it.
  2. `node:24` (nice 19, the start gate, limits about 3 cpu / 4Gi):
     - `yarn install --frozen-lockfile` against the shared yarn cache;
     - `node --test pkg/dev-extension/tests`, which includes the size budgets;
     - `yarn build-pkg dev-extension`, which is minified and blocks on errors.
  3. `alpine/helm:3.16.3`: `publish-local.sh`'s layout and indexing, minus docker. That script's middle becomes `scripts/release-site.sh`, shared by the workstation and the Job.
  4. `alpine/git`: force-push `charts` as one commit keeping 10 versions, exactly as `publish-local.sh` does.
- The Job's log streams into the `/live` record's `release` field.

**Install, as the current user** (decisions 5 and 9). No Rancher token is handed over, and dev-api gains no catalog rights. The runner publishes, then pushes `release.ready` with the version on `/live`; an open admin tab finishes the install with its own session, `install-local.sh`'s loop ported into the page:
1. Take the release's `installing` claim, a rev'd write on `/live`, so that of two open admin tabs exactly one upgrades.
2. Wait until `http://dev-extension-repo.dev-system/index.yaml` lists the version (the runner has already seen it; the tab reads `release.ready`).
3. Patch the ClusterRepo's `spec.forceUpdate` as the person, the way the page's install step writes today.
4. POST `/v1/catalog.cattle.io.clusterrepos/dev-extension?action=upgrade` with the tab's own session.
5. Retry until `uiplugin/dev-extension` reports the version, then record `installed` on `/live`.
- No admin tab open: the release waits at `needs: an admin page`, and the next admin page load finishes it. "Auto-update once the build is complete" therefore holds whenever the owner has a tab open, which is the case while shipping.
- Backend installation stays in the browser as well (decision 9): the release Job builds and publishes and installs nothing, so there is one install path, the one every release already takes.

**The backends** roll the way they always do: the first page that loads the new bundle runs `installDevResources` and `ensureAgent`, with version labels and "never roll on a failed write".
- The runner pushes `release.installed` to every tab: "0.3.779 installed: reload". The live tab also gets "your change is in stable" when the release contains the live branch's commits (`git merge-base --is-ancestor`, done in the Job).
- The runner then **verifies** that each piece really took the release:
  - `dev-api` ConfigMap label `dev.rancher.io/version` = v;
  - `external-services-api`'s label = v;
  - agents-api's `X-State-Seed` = the release's seed fingerprint, which the Job writes into `release.json`;
  - `GET /` on dev-api answers with the new version.
- It records each check in the release record. That is the "don't trust the pod restart alone" lesson.

```mermaid
flowchart TD
  S["live ship: agent pushes main (version bump)"] --> W["dev-api release runner sees main move"]
  W --> J["Job dev-release-v: clone, test, build-pkg, chart, push charts"]
  J -->|fails| JF["nothing published; Live tab shows the log; stable untouched"]
  J --> R["dev-extension-repo serves v (about 15 s)"]
  R --> I["an admin tab: forceUpdate + ?action=upgrade as the person"]
  I -->|no admin tab| NT["needs: an admin page; the next admin load completes it"]
  I --> U["UIPlugin dev-extension = v"]
  U --> B["first page load: installers roll dev-api / ext-api / agent seed"]
  B --> V{"labels = v and services answer within 10 min?"}
  V -->|yes| D["done; tabs told to reload; live tab offered stable"]
  V -->|no| RB["pin = last good; UIPlugin back to last good; dev-api restores its own source"]
```

---

## 9. Failure handling: the last good build everywhere

| Piece | What "good" means | Kept where | Automatic fallback | Where the reason shows |
|---|---|---|---|---|
| Live UI build | webpack clean, entry parses, defines its global | `.live/builds/<n>`, `current.json` | A failed build never moves `current`. A bundle that fails at init makes the tab reload onto stable (6.4). | Live tab header, pill, `live status` |
| Live dev-api / ext-api | `node --check`, `GET /` 200, alive for 60 s | `.live/dev-api/<n>` | The supervisor keeps or reverts to the previous child | `/live.backends[x]` with log tail |
| Live agents-api | `/healthz` within 15 s, no crash loop | `.live/seed/<n>` | Restarted on the previous `<n>` by dev-api-live | Same |
| dev-live itself | Pod Ready | Deployment | A pod down means the live script fails, the tab falls back to stable, and the pill offers "Start live" | Pill |
| Release build | Tests and build-pkg pass | charts keeps 10 versions | Nothing is published | Ship tab, with the Job log |
| Release install | UIPlugin flips within 5 min | Previous version still in charts | Retried 6× (install-local's loop), then reported | Ship tab |
| Released backends | Every label = v, and each service answers its health route within 10 min | Previous source | **Pin rollback**, below | Ship tab and a growl in every tab |

**The pin rollback** (Phase 2, prepared in Phase 0c):
- A ConfigMap `dev-system/dev-release` holds `{pin: '0.3.778', reason, at}`. `ensureSourceConfigMap` and `ensureCurrent` read it alongside their existing slim GET. **While a pin is set, only a tab whose `OUR_VERSION` equals the pin writes**, and it may overwrite a *later* stamp. Every other tab writes nothing; that includes the broken release's own tabs, which would otherwise write it back. With no pin, version ordering is unchanged.
- Without a pin, rollback could not happen at all: the version rule blocks an older bundle from restoring older source. Today's only path is the refactor plan's "rebuild the old tree as the next version", which takes minutes.
- **When a check fails, the runner:**
  1. writes the pin;
  2. upgrades the UIPlugin back to the pinned version (`?action=upgrade`, about 10 s, artifacts already in charts);
  3. pushes "rolled back to 0.3.778: <reason>".
- **The dev-api that is still serving** has the old code in memory, because a stalled RollingUpdate with `maxUnavailable: 0` leaves it up. But its mounted `/seed/server.mjs` has already been swapped to the broken source by the kubelet. So dev-api **copies its own source to `/dev-workspaces/.release/<version>/` when it starts**. When the pin names its version and its successor never became Ready, it writes that copy back to the ConfigMap from inside, with no proxy limit. That removes the latent outage of a ConfigMap holding broken code, which the next restart of the surviving pod would otherwise load.
- **Clearing the pin:** the next successful release clears it, or the owner does from the Ship tab.

---

## 10. Making the agents aware

**In a dev-extension workspace** (the experiment):
- **`bin/live`**, written by `layout.mjs` in ai-skills-priv beside `bin/tools`, only when the workspace's repo is `codyrancher/dev-extension-priv`. It calls dev-api's `/live` routes through `$CLAUDE_HARNESS_API`.

  ```
  live                    slot, build #, state, serving #, backends, release
  live wait               block until a build that started after now finishes; print ok or the first errors
  live log [n]            last n lines of the build (or of a backend: live log dev-api)
  live url                the entry, and a live-tab URL for the page you name
  live hold [min]         keep serving this build while you measure (default 10, max 30)
  live backend <piece> live|stable    dev-api, ext-api, agents-api
  live ship               the ship checklist; refuses with what is missing
  live stop               release the slot
  ```

- **`.claude/rules/live.md`**, also from ai-skills-priv, covers:
  - what is live and what is ship-only (pane scripts, boot.sh, RBAC);
  - that `live wait` comes before any check;
  - that the person's own tab is never touched;
  - the verification steps below.
- **`pkg/dev-extension/CLAUDE.md` is rewritten** (Phase 0e) for the workspace reality: where things are, the generators, the tests, the size budgets, the one-dev-server rule, and "never run publish-local.sh or install-local.sh from a workspace; ship is `live ship`".
  - It replaces the Studio-era text that tells an agent a dev server is watching `/app`.
  - **Verify first** that `layout.mjs` does not overwrite a repo's own `CLAUDE.md` or `.claude/`. If it does, ai-skills-priv needs a per-repo root, since today `AI_SKILLS_ROOT` is rancher-dashboard only.
- **dev-api's OpenAPI document** gains the `/live*` operations, so an agent can read them rather than guess.

**In the drawer** (agent pod conversations, no workspace):
- `session-claude.md` gets a short "Changing the Dev extension itself" section: don't edit from here; use `/live` (curl) to see the slot, and start or continue the experiment through `POST /workspaces` or the Live tab.
- That keeps the edits in a workspace pod with namespace-limited rights, where every other agent already works (memory `dev-extension-one-pod-conversations`).

**How an agent verifies its change** (the CDP patterns in use today):
1. `node --test pkg/dev-extension/tests/<the affected>.test.mjs` in the workspace pod. Cheap, no webpack.
2. `live wait`, then `live hold 10`.
3. `node $WS/bin/browser.mjs --new-tab "<rancher>/dashboard/c/local/dev/...?dev-channel=live"`.
   - sessionStorage is per tab, so only that tab is live, even though the shared browser's cookies are everyone's.
   - Install the probe with `Page.addScriptToEvaluateOnNewDocument`, or wait about 40 s before the first evaluate: the dashboard's boot blocks the main thread.
4. Assert `window.__devChannel.build === <n>` first. A `1+1` check alone does not prove the page is on the build.
5. Check, screenshot, read the axtree. Rules from memory:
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

**Where it lives:**
- **A pinned first tab, "Live", in the global drawer** (`components/AgentPanel.vue`, in its `ConversationTabbed`). It is not closable and carries a status dot: grey off, blue building, green ok, amber failed but serving last good, red not serving.
- It is in **both** bundles, so the owner can ask and watch from a stable tab.
- The phone list (`GlobalConversations.vue`) gets a "Live" row that opens the same view.
- **Admin-only** (decision 5): the Live tab, the pill, **Open live tab**, **Ship** and the install hand-off show only for `isAdminUser`, like the drawer. A non-admin's tabs load the live UIPlugin's gate and nothing else (decision 10).

**What it shows:**

```
● Live  #44 ok · 8.1 s · 12 s ago   This tab: [Stable|Live]   [Open live tab]   [Auto-reload ☐]
lte-dx-chat-pills · live/chat-pills · 3 ahead of main · main moved 2 since       [Stop]
UI live #44 │ dev-api [stable|live #12 ok] │ ext-api [stable] │ agents-api [stable] │ seed: ship only
┌ Ask ─────────────────────────────────────────────────────────┐ context: /dev/c/_/focus · #44
│ Make the pills collapse when there are more than five        │ [Send]
└──────────────────────────────────────────────────────────────┘
<the experiment conversation: chat view, PodTerminal behind the toggle as everywhere else>
[Build log] [Changes] [Ship]
```

- **Ask** sends to the experiment's conversation, in `POST /conversations/{id}/type`, with a context line: the current route, this tab's channel and build.
- **Build log:** `live log`, with the first error highlighted.
- **Changes:** the branch's diff against `origin/main`, drawn with the PR tab's diff components (`components/pr/diff.ts`, as WorkspaceReview does). A banner appears when files under `dev-api/`, `ext-api/` or `seed/` changed but that piece is set to stable.
- **Ship:** a checklist (generators fresh, tests, size budgets, version bump, rebased), then the steps of §8 live, then the rollback reason if any.

**Pushed, not polled.** The panel subscribes to `/live` on dev-api's push channel. A hidden tab does no timed work, following the refactor's rule 8.

---

## 12. Staying inside this cluster's limits

**The facts:** one node with 12 cores and 62 GiB. The usual killer is CPU starvation from many webpacks rebuilding together (k3s lease renewal fails), not memory. A second webpack in a workspace pod OOM-killed it. The owner capped dev servers at three, so that agents working several issues at once cannot start too many; the live build has its own slot outside them (decision 2).

| Consumer | Budget | How it is held to it |
|---|---|---|
| `dev-live` watch build | Requests 500m / 1.5Gi, limits 2 cpu / 3Gi (to be measured: a library build of one package, not a dashboard) | nice 15 + ionice idle, the load gate, `aggregateTimeout` 1.5 s, node_modules not watched (inotify) |
| The release Job | Limits 3 cpu / 4Gi, nice 19 | One at a time. **It shares the reserved "extension build" slot with dev-live:** the runner pauses dev-live's watcher (SIGSTOP the webpack child) for the release's minutes. |
| The webpack cap | `TOOL_LIMITS` keeps `dev-server: 3` for the agents and gains `extension-build: 1`, reserved for dev-live and the release (decision 2): at most four webpacks on the node | The load gate (1.5 × cores) still holds every build back; the Live tab shows "waiting for the load gate" rather than a slot refusal. |
| dev-api-live (+ ext-api-live) | About 300 MB each | Leased with the slot, off unless toggled |
| agents-api on 8112 | About 100 MB, plus `sessions.sh states-all` every 5 s | Off unless toggled. It stops after 30 min with no live tab. |
| Disk | About 20 MB × 10 builds, plus the seed and dev-api dirs, under 300 MB | Swept by dev-live and the release runner |
| Stable tabs | Download the live entry while the slot is up: once per new build, a 304 otherwise | The UIPlugin exists only while the slot is up. Phase 5's stub loader would reduce this to about 2 KB. |

**One live slot, cluster-wide**, so there is never more than one dev-extension watch build. A second experiment waits, or replaces the binding. The experiment workspace itself stays `sleep infinity` (7 MB), and the 45-minute workspace idle stop does not apply while it holds the slot.

---

## 13. How it fits the refactor partition

It adds no parallel stack. Each part goes to the service that already owns that kind of thing:

| Service | Its part in live dev |
|---|---|
| **dev-api** (Kubernetes layer, event source, lease holder) | The `/live` record (rev'd, pushed); binding; rendering and leasing `dev-live`, the twins and the live UIPlugin (as with tools); following `dev-live`'s events; the release runner (the install is an admin tab's, decision 5); verification and pin rollback |
| **ui-aggregator-api** (step C) | The UI's path to `/live/*`. Choosing a backend per tab is the aggregator's job: a live module, registered as its own API group only while it is up (7.6). Until C lands, this is the service-proxy name in `channel.ts`. |
| **agents-api** | Nothing new for Phases 1–3: the experiment's conversation is an ordinary workspace conversation. Phase 4 runs a second instance, not new code. |
| **external-services-api** (step B) | `main`'s head for the runner, the charts push credential through its credential helper, and later its own live twin |
| **The page** | Still installs the stable services (the partition's rule), and finishes each release's catalog upgrade as the person (decision 5). It gains the gate, the pill and the Live tab. Live builds install nothing. |

**Sequencing with the refactor:**
- Phases 0–2 depend on nothing in B or C.
- Phase 3 is easier after B, because ext-api exists to twin.
- The live aggregator group waits for C.
- The `channel.ts` service-name module (0b) is also step C's first move: one place that knows where the UI's backend is.

---

## 14. Phases

Each phase ships on its own and is verified live before the next, as in refactor-plan.md.

| Phase | What | Value | Risk | Verified by |
|---|---|---|---|---|
| **0a** | Entry gate (`index.ts` → `channel.ts` + `main.ts`) | Prerequisite; otherwise none | Low: the stable path is the same code behind one `require` | A stable tab behaves identically (`__devCalls` report unchanged). In a page with no live plugin and the channel set to live, stable initialises and notes the fallback. A UMD loaded with the channel stable and `CHANNEL=live` adds no `<style>`, no timers, no requests. |
| **0b** | One service-address module, plus dev-api downstreams from env | Prerequisite, and step C's first move | Low | Existing tests for dev-api base URLs (stepA3, A5b, A5c) pass against the module |
| **0c** | Installers: no-op in live builds; version order in `ensureCurrent`; read the `dev-release` pin | **Fixes a live hazard today** (an old tab rewriting the agent seed) | Low to medium: it touches the install path | An older bundle, opened against a newer `agent` ConfigMap, writes nothing. A pinned version may write over a later one. |
| **0d** | `DEV_API_ROLE=live` (no lease, none of the `server.listen` loops), the parameterised agents-api supervision, and `--out` flags for gen-dev-api, gen-seed and gen-ext-api | Prerequisite | Low | A test lists every `auto.holder` site and every timer started in `server.listen`, and asserts the role gate |
| **0e** | Rewrite `pkg/dev-extension/CLAUDE.md` | Agents stop following Studio-era instructions | None | Read-through |
| **1a: first slice** | `/live` record and routes in dev-api; `dev-live` (watch build, last-good server); the `dev-extension-live` UIPlugin; the pill with the toggle; `bin/live` and the rule; the experiment as an `lte-` workspace on dev-extension-priv. Live UI uses stable backends. | **The fast experiment loop** for UI changes: ask in the workspace conversation, a build in seconds, flip this tab, try it, flip back | Low: stable tabs never initialise live code, and the worst case is a fallback reload | A save is serving in under 20 s (measure). A broken edit leaves #n serving and shows the error. A bundle that throws at init makes the tab fall back with the reason. Ten flips each way with no install. A stable tab opened throughout has `window.__devChannel` undefined and no live styles. Load stays under the gate. |
| **1b** | The Live tab in the drawer (ask, status, log, changes); the phone row; reload prompts; `live hold` | Asking from any page, without opening the workspace | Low | The CDP checks above, from the drawer |
| **2** | Ship: the `ship` template, the release runner and Job, the install hand-off to an admin tab, verification, pin rollback, dev-api restoring its own source | **Push, then auto-update**, with no workstation and no docker | Medium: a release touches everything. Mitigated by one-at-a-time, tests, size budgets, verification and the pin. | A version-bump-only release end to end. A release whose UI init throws, rolled back by the pin. Backend rollback by unit tests plus a dry run: never break the live dev-api on purpose. |
| **3** | dev-api-live and ext-api-live, hot swap, per-load backend choice | Backend route changes tried live | Medium: shared data, writes | A new route added live and used by the live tab while a stable tab 404s it. A syntax error keeps the previous child. A crash within 60 s reverts. `lease.json` is never touched by live. |
| **4** | The agents-api sibling on 8112 from the live seed | agents-api changes tried live | Medium to high: the person's real conversations | Pod age unchanged, conversation count unchanged; a scratch conversation's state read through the live instance; a broken seed reverts in 15 s |
| **5** | Later: element picker and page-context chips (Studio's "point at what you mean"); in-place swap without reload; the stub entry so stable tabs pay about 2 KB; per-tab build pins; the live aggregator group after step C | Convenience | Varies | Per item |

**The smallest first slice** is 0a, 0c (just the live no-op), the `/live` part of 0d, and 1a.
- It delivers ask (in the experiment's conversation), build in seconds, flip one tab, try, flip back, while every other tab stays stable.
- It needs one ordinary release of the stable bundle, for the gate, the routes and the RBAC, published with today's `publish-local.sh`.
- Ship stays the workstation flow until Phase 2.

---

## 15. The owner's decisions (2026-11-15)

1. **Per tab,** as long as a live tab stays live while its path changes: the channel is the tab's for its life (§6.3), checked in the appendix (11).
2. **A reserved slot.** The three dev-server slots are there so agents working several issues do not start too many; `dev-live` and the release share one `extension-build` slot of their own (§12).
3. **The manual switch is enough.** No narrower account for live backends. The owner accepts the change as a whole, and on that acceptance everything is swapped: the UI and every changed backend, in one release (§7.5).
4. **Push straight to `main`,** with the agent bumping the version.
5. **Install as the current user,** and show the feature only to admins: no handed-over token; an open admin tab makes the catalog upgrade with its own session (§8, §11).
6. **Auto-reload off, with a prompt** (the recommendation).
7. **Live data is shared with stable,** writing only through explicit routes (the proposal; "one for the whole cluster").
8. **One live slot, cluster-wide** (the recommendation).
9. **Left to the design: installation stays in the browser.** With decision 5 the install is an admin tab's anyway, so one install path is the cleaner one; the release Job builds and publishes only (§8).
10. **The live UIPlugin is loaded by every tab:** fine, the cluster has one person.

The cluster has one person (2026-11-15): nothing here needs a second person's access, and the refactor skips its multi-tenant parts.

---

## 16. Deliberately left out

- **Studio's editor surfaces:** change sets, approvals, before/after outlines, the review queue. The owner asked for speed, and Studio's removal says the editor was not wanted.
- **Hot module replacement** and a whole-dashboard dev server. The real Rancher with a reload is the loop.
- **Live pane scripts:** `boot.sh`, `terminal-tools.sh`, `tmux.conf`, and `shell.sh`/`sessions.sh`/`claude-session.sh`/`chat-hook.mjs` as panes run them. They change by shipping only.
- **Live RBAC** beyond a separate `-extra` role applied by the person. Live ClusterRole changes to the stable `dev-api` happen at ship.
- **Downstream clusters.** Local only, like workspaces now.
- **Multi-user experiments**, and live sessions for anyone but the owner.
- **A service-worker router**, and editing `@rancher/shell` itself (the old Studio dev pod could; a library build cannot).
- **GitHub Actions CI.** Actions are disabled on the repo, and the in-cluster runner replaces the workstation docker build.

---

## Appendix: what to verify, and how

Every check below is read-only or uses scratch objects, and runs before or inside the phase that needs it.

1. **A direct UIPlugin's listing delay.**
   - In 1a, create the CR and time `curl $RANCHER/v1/uiplugins | jq '.entries | keys'` until it appears.
   - Evidence it works at all: Studio's Publish and Apps Plus on this Rancher.
2. **The loader order on Rancher 2.15.1's served dashboard,** not only shell 3.0.11.
   - Read the version from `/dashboard/` (the shell build in its JS).
   - In a live tab, log `document.querySelectorAll('script[data-purpose=extension]')` from an `addScriptToEvaluateOnNewDocument` hook at the moment each plugin's default runs.
   - If the order differs, the gate falls back to "wait for the live script's load/error event, then reload", which is slower but correct.
3. **Sign-in.** Load the login page in a fresh CDP context with a live channel and confirm the live entry's 401 is retried after sign-in without a reload (shell comment in `loadAsync`). If it is not, the watchdog's reload covers it.
4. **The webpack spike, in a throwaway pod or on the workstation:**
   - Run `vue-cli-service build --target lib --watch` with the wrapper config.
   - Measure cold and incremental build times and peak RSS.
   - Confirm `contenthash` chunk names under the lib target, and that the UMD auto public path resolves `chunks/` relative to `entry.js` through the service proxy.
5. **`--no-clean` with `--watch`.** Confirm vue-cli does not wipe the dest on each rebuild, since LiveDonePlugin copies out of staging.
6. **The Extensions page with a failing direct plugin.** Confirm it shows an error badge and no growl, by scaling `dev-live` to 0 with the UIPlugin present, in 1a.
7. **The install hand-off.** The page already makes the catalog upgrade with its own session in today's install step. Confirm that the `installing` claim lets exactly one of two open admin tabs upgrade, with a no-op upgrade to the installed version.
8. **A down aggregated APIService blocks namespace deletion.** This is upstream Kubernetes behaviour. Confirm it on a throwaway k3s, not this cluster, before step C's live group.
9. **Whether `layout.mjs` overwrites a repo's own `CLAUDE.md` / `.claude/`.** Read layout.mjs, and lay out a scratch dev-extension-priv workspace.
10. **The cost of a second agents-api** in the agent pod: `GET /system/calls` and `/served` on both, for 10 minutes, with one live tab open.
11. **A live tab stays live** across route changes inside the dashboard, a reload, a cluster switch and the sign-in redirect (decision 1), in 1a, by reading `window.__devChannel` after each.
