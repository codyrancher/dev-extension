/**
 * The vue.config.js a workspace's dashboard dev server runs with.
 *
 * This is the same problem this extension's own pod already solved, one level out. A
 * rancher/dashboard dev server reached through the Kubernetes apiserver's service proxy is not
 * being reached the way its defaults assume: the Host header is the proxy's, the TLS the
 * browser sees is Rancher's, every request arrives with the proxy prefix already stripped, and
 * every URL handed back to the browser has to carry it again.
 *
 * The evidence that this is needed rather than theoretical: without it the proxy answers
 * `Invalid Host header`, which is webpack's dev server refusing the request, and the Browser
 * tab frames that instead of the dashboard.
 *
 * It is kept here as text rather than as a file because it has to end up inside a container
 * this code only ever talks to through the API. It is written into a ConfigMap in the
 * workspace's namespace and handed to vue-cli-service from there (VUE_CLI_SERVICE_CONFIG_PATH),
 * wrapping the repo's own config rather than replacing it: a workspace is still an ordinary clone of
 * rancher/dashboard that someone can work in, and its config is still the repo's.
 *
 * The annotated original is `pkg/barn/dev-extension/pod/vue.config.js`, and the two have
 * deliberately diverged: that one serves the dev server this extension itself runs in, which is
 * only ever reached through the proxy, so it still requires a prefix. This one serves a workspace,
 * which can be reached either way. See the note on the prefix below.
 */
export const WORKSPACE_VUE_CONFIG = `// Written by the Dev extension. See pkg/dev-extension/workspace-config.ts.
//
// This dev server is reached one of two ways, and everything below is the consequence of which.
//
//   - behind the apiserver's service proxy, at DEV_PROXY_PATH, on Rancher's own origin. The Host
//     header is the proxy's, the TLS the browser sees is Rancher's, the prefix is stripped on the
//     way in and has to be put back on every URL handed out.
//   - at an origin of its own, on a node port, with no prefix at all.
//
// A dev server built for one does not work at the other: the router base is baked in. Which one
// this is comes from DEV_PROXY_PATH being set or empty, and changing it restarts the pod.
//
// The second mode exists because of what the first one does to a dashboard. rancher/dashboard
// builds its API URLs absolute from the page origin, so behind the prefix its /v1 and /v3 calls
// never reach this dev server at all: they go to the Rancher this page was served from, using
// that session, against that cluster. Measured, on a workspace with a Rancher of its own: two
// requests arrived here and a hundred and thirty-six went to the host. An origin of its own is
// the only thing that fixes it, because there is no browser-side API base to set.
const proxyPath = (process.env.DEV_PROXY_PATH || '').replace(/\\/$/, '');

// The prefix on every in-app link, which has to be the path the page was loaded at. Set before
// the shell's config runs, because the shell reads it out of the environment as it does.
process.env.ROUTER_BASE = proxyPath ? proxyPath + '/' : '/';

// The repo's own config, untouched in the checkout, rather than a reimplementation of it.
// rancher/dashboard is a monorepo whose shell is ./shell rather than a node_modules package,
// and which arguments its root config passes to that shell is the repo's business and changes
// with the repo. Wrapping it means this file only has to know about the proxy. This file is
// handed to vue-cli-service as VUE_CLI_SERVICE_CONFIG_PATH (see apps.ts, WORKSPACE_SCRIPT), so
// it lives outside the checkout and the checkout's own vue.config.js is never rewritten: the
// tree stays clean, a branch switch never trips over it, and nothing an agent commits carries it.
const loaded = require(require('path').join(process.cwd(), 'vue.config.js'));

// vue-cli accepts a config that is a function and calls it; an extension repo built from the
// extension template commonly exports one (rancher/security-ui-exts does). Overrides set on the
// function itself would be lost, so resolve it to the object first.
const base = typeof loaded === 'function' ? loaded() : loaded;

// The proxy rewrites absolute URLs in HTML as they pass through, which is what lets a naive UI
// work behind it at all, so an asset URL that already carried the prefix would carry it twice.
// index.html therefore asks for '/js/...' and lets the proxy add the prefix, while webpack's
// runtime works its own base out from the script URL it was loaded from.
base.publicPath = 'auto';

const previousChainWebpack = base.chainWebpack;

base.chainWebpack = (webpackConfig) => {
  if (typeof previousChainWebpack === 'function') {
    previousChainWebpack(webpackConfig);
  }

  webpackConfig.plugin('html-index').tap((args) => {
    args[0].publicPath = '/';

    return args;
  });
};

base.devServer = {
  ...base.devServer,

  // Plain http only behind the proxy, where Rancher terminates TLS and will not talk to the
  // shell's self-signed dev certificate on the way through.
  //
  // At its own origin the browser talks to this server directly, and http there is not a smaller
  // problem than a certificate warning, it is a broken login: the shipped proxy sets
  // x-forwarded-proto: https on every request it makes, so Rancher issues its session cookie with
  // Secure, and a browser on http throws that cookie away. What that looks like is a login that
  // returns 200 and a page that bounces straight back to the login form, which is what it did.
  // So https here, with the shell's own certificate, and a warning to click through once.
  ...(proxyPath ? { server: { type: 'http' } } : {}),

  // Requests arrive with whatever Host the proxy chain last set, never this server's own.
  // Without this the proxy answers 'Invalid Host header'.
  allowedHosts: 'all',

  // The proxy cannot rewrite URLs in a compressed body: the response comes back as a stream
  // error and the browser shows a blank page.
  compress: false,

  // The prefix is stripped before a request lands here, so everything is served from the root.
  devMiddleware: { publicPath: '/' },
  static:        { publicPath: '/' },

  // A deep link into the dashboard has to load the app rather than 404. disableDotRule matters
  // in Rancher, where a route routinely carries a resource name with dots in it.
  historyApiFallback: {
    index:             '/index.html',
    disableDotRule:    true,
    htmlAcceptHeaders: ['text/html', 'application/xhtml+xml']
  },

  hot:             true,
  webSocketServer: { type: 'ws', options: { path: '/ws' } },
  client:          {
    // Hot reload rides the same proxy when there is one, and the page's own origin when there is
    // not. Either way this has to be written out, because the shell's config has an address of its
    // own in it and that address is not where this server is.
    //
    // Behind the proxy only the path is ours; the rest are webpack-dev-server's "infer it from
    // window.location" sentinels. 'auto' is one the *server* substitutes as it serves the client.
    //
    // Served at its own origin the sentinels are still needed, and leaving them out was a real
    // bug rather than a tidy default. The shell's own config sets a fixed
    // wss://localhost:8005/ws, which is right on a laptop running the dev server and wrong
    // everywhere else: the browser then opened a hot-reload socket to whatever was on port 8005
    // of the machine the browser is on, and displayed that server's compile errors over this
    // dashboard. Seen here as a webpack overlay full of a completely different project's module
    // resolution failures, sitting on top of the workspace's login form and swallowing clicks.
    //
    // 0.0.0.0 and 0 are webpack-dev-server's own "take it from window.location" sentinels. The
    // protocol is written out rather than left as 'auto', because 'auto' is substituted by the
    // server as it serves the client and is handed to the WebSocket constructor unchanged when
    // the page was loaded directly. This server is https at its own origin, so wss.
    webSocketURL: proxyPath ? {
      protocol: 'auto',
      hostname: '0.0.0.0',
      port:     0,
      pathname: proxyPath + '/ws'
    } : {
      protocol: 'wss',
      hostname: '0.0.0.0',
      port:     0,
      pathname: '/ws'
    },
    // The compile-error overlay would cover the whole framed dashboard for whoever is looking
    // when an edit fails to compile.
    overlay: false
  }
};

module.exports = base;
`;

/**
 * The vite.config.mjs a workspace's dev server runs with when its checkout is on Vite.
 *
 * rancher/dashboard's master moved from vue-cli to Vite (rancher/dashboard#19667); its release
 * branches are still webpack. This is WORKSPACE_VUE_CONFIG's counterpart for the Vite side: the same
 * two ways of being reached, the checkout's own config wrapped rather than replaced, handed to Vite
 * by path (`--config`, WORKSPACE_DEV_SERVER) from the same read-only ConfigMap.
 *
 * Much of what the webpack wrapper sets, the shell's Vite config already does at its own origin: TLS
 * with the shell's certificate, every Host allowed, no compression, a fallback to index.html that
 * does not care about dots in a route, and a hot-reload client that takes its host and port from the
 * page. What is left is the port the pod serves on and, behind a proxy path, the base.
 */
export const WORKSPACE_VITE_CONFIG = `// Written by the Dev extension. See pkg/dev-extension/workspace-config.ts.
//
// Reached either at an origin of its own, with no prefix, or behind the apiserver's service proxy at
// DEV_PROXY_PATH, as vue.config.js beside this file explains.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const proxyPath = (process.env.DEV_PROXY_PATH || '').replace(/\\/$/, '');

// Read by the shell's config as it runs, as it is by vue.config.js.
process.env.ROUTER_BASE = proxyPath ? proxyPath + '/' : '/';

// The checkout's own config, in the order Vite itself looks for one. Imported rather than handed to
// Vite, because Vite takes one config file and this is it.
const root = process.cwd();
const own = ['vite.config.js', 'vite.config.mjs', 'vite.config.ts', 'vite.config.cjs', 'vite.config.mts', 'vite.config.cts']
  .find((name) => fs.existsSync(path.join(root, name)));

if (!own) {
  throw new Error(\`There is no vite.config in \${ root }, and this config only wraps the checkout's own.\`);
}

export default async(env) => {
  const loaded = (await import(pathToFileURL(path.join(root, own)).href)).default;
  const config = await (typeof loaded === 'function' ? loaded(env) : loaded);
  const server = config.server || {};
  const base = proxyPath ? proxyPath + '/' : config.base;

  return {
    ...config,
    base,
    server: {
      ...server,
      // Requests arrive with whatever Host the proxy chain last set. The shell's config allows them
      // all already; a checkout whose config does not would answer every one with a 403.
      allowedHosts: true,
      // Behind the proxy: plain http, which is all Rancher will speak to on the way through, and none
      // of the shell's API proxying. Every request that reaches this server behind the prefix is for
      // the app itself - the dashboard calls its API on the origin the page came from, which is the
      // Rancher in front - and the prefix starts /k8s/, which the shell proxies to the API.
      ...(proxyPath ? { https: false, proxy: {} } : {}),
      // The error overlay would cover the whole framed dashboard for whoever is looking when an edit
      // fails to compile, as vue.config.js says.
      hmr: server.hmr === false ? false : { ...(typeof server.hmr === 'object' ? server.hmr : {}), overlay: false },
    },
    plugins: [
      ...(proxyPath ? [proxyPathPlugin(base, proxyPath)] : []),
      ...(config.plugins || []),
    ],
  };
};

// Behind the proxy every URL handed out has to carry the prefix, which is what base does; Vite's
// module imports are absolute, so the browser could not find them under the prefix otherwise. The
// prefix is stripped before a request lands here, so it is put back for Vite's base to take off
// again, on the hot-reload socket's upgrade too.
//
// And the apiserver rewrites absolute URLs in HTML onto a path of its own, which is not the path
// Rancher serves it at. So the index's module scripts become inline imports, which it does not read;
// what is left in an attribute loses the prefix and is the proxy's to add, as vue.config.js has it.
function proxyPathPlugin(base, proxyPath) {
  const put = (req) => {
    if (req.url && !req.url.startsWith(base)) {
      req.url = proxyPath + req.url;
    }
  };

  return {
    name:    'dev-workspace:proxy-path',
    enforce: 'pre',
    configureServer(server) {
      server.httpServer?.prependListener('upgrade', put);
      server.middlewares.use((req, res, next) => {
        put(req);
        next();
      });
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html
          .replace(/<script\\b([^>]*?)\\ssrc="([^"]+)"([^>]*)><\\/script>/g, (whole, before, src, after) => (/\\btype="module"/.test(before + after) ? \`<script type="module">import \${ JSON.stringify(src) };</script>\` : whole))
          .replace(/(\\s(?:src|href)=")([^"]+)"/g, (whole, lead, url) => (url.startsWith(base) ? \`\${ lead }\${ url.slice(proxyPath.length) }"\` : whole));
      },
    },
  };
}
`;

/**
 * The script a workspace's dev server is started with, beside the two configs in the same ConfigMap:
 * the supervisor (apps.ts, WORKSPACE_SERVE) and the dev-server tool (lte.ts, devServerToolApp) both
 * run it, so which server a checkout gets is decided in one place.
 *
 * It is decided as the server starts rather than once for a pod, and again while it runs, because a
 * branch switch moves a checkout from one to the other: master is Vite, the release branches are
 * webpack, and a server of the other kind goes on serving a tree that no longer has its config.
 * Vite needs both its config and its binary; a checkout with only the config is a Vite branch whose
 * dependencies are not installed yet, and is left to webpack's waiting exactly as before.
 */
export const WORKSPACE_DEV_SERVER = `#!/bin/bash
# Written by the Dev extension. See pkg/dev-extension/workspace-config.ts.
#
#   dev-server.sh PORT          the checkout's dev server on PORT, webpack or Vite, with the config beside this
#   dev-server.sh --kind        which of the two the checkout in this directory runs: webpack or vite
#   dev-server.sh --installed   whether that one is installed yet
CONFIG=$(cd "$(dirname "$0")" && pwd)
kind() {
  local f
  if [ -x node_modules/.bin/vite ]; then
    for f in vite.config.js vite.config.mjs vite.config.ts vite.config.cjs vite.config.mts vite.config.cts; do
      [ -f "$f" ] && { echo vite; return; }
    done
  fi
  echo webpack
}
case "$1" in
  --kind) kind; exit 0 ;;
  --installed) [ "$(kind)" = vite ] || [ -x node_modules/.bin/vue-cli-service ]; exit ;;
esac
PORT=$1
KIND=$(kind)
echo "[dev-server] $KIND on port $PORT"
if [ "$KIND" = vite ]; then
  # The checkout's own \`yarn dev\`, bash -c 'source ./scripts/version && NODE_ENV=dev ./node_modules/.bin/vite', run
  # here rather than through yarn: yarn adds --port after the bash -c, where bash takes it for $0 and Vite never sees
  # it. The native loader, because Vite's own writes a copy of its config beside it, and this directory is read-only.
  ( [ ! -f scripts/version ] || source ./scripts/version
    NODE_ENV=dev exec ./node_modules/.bin/vite --config "$CONFIG/vite.config.mjs" --configLoader native --port "$PORT" ) &
else
  env VUE_CLI_SERVICE_CONFIG_PATH="$CONFIG/vue.config.js" yarn dev --port "$PORT" &
fi
SERVER=$!
# The server and whatever it started, children first. By the tree rather than by process group: the
# supervisor stops a server by its group, and that has to stay the group it started.
stop() { local p; for p in $(pgrep -P "$1" 2>/dev/null); do stop "$p"; done; kill -TERM "$1" 2>/dev/null; }
trap 'stop "$SERVER"; wait "$SERVER" 2>/dev/null; exit 143' TERM INT
# A second at a time, so a server that exits is seen to at once, as it was when it was the process.
# \`sleep & wait\`, so a TERM is handled as it arrives.
while kill -0 "$SERVER" 2>/dev/null; do
  sleep 1 & wait $!
  NOW=$(kind)
  if [ "$NOW" != "$KIND" ]; then
    # Exiting is the restart: the supervisor starts a server again, the tool's container is restarted.
    echo "[dev-server] the checkout runs $NOW now, not $KIND; restarting the dev server"
    stop "$SERVER"
    wait "$SERVER" 2>/dev/null
    exit 0
  fi
done
wait "$SERVER"
`;

/**
 * A running dev server of either kind, as \`pgrep -f\` reads command lines (extended regular
 * expressions): a node process serving through vue-cli-service, or Vite's binary with no command or
 * \`serve\`/\`dev\`, which leaves out \`vite build\` and \`vite preview\` - a share build in the same pod is
 * not a second dev server. Only node processes, so a shell or a grep that mentions one does not count.
 */
export const DEV_SERVER_PROCESS = String.raw`^[^ ]*node (.*vue-cli-service serve|[^ ]*node_modules/(\.bin/vite|vite/bin/vite\.js)( +(serve|dev)( |$)| +-|$))`;
