#!/usr/bin/env node
// S4 on the TEST Rancher `multiuser` (designs/multi-user/spec.md S4; phase1-plan-rev1.md, Edit 12): every route that
// names a person's object, called as C (a standard user) and as D (an administrator who is not the owner) against
// A's object and against one that does not exist. Each pair must answer the same status and the same body, and that
// status must be 403, so a refusal never says whether the object is there. A's objects, read before and after, must
// not have changed.
//
//   . scripts/test-site-env.sh <admin kubeconfig> https://<test rancher>
//   node scripts/mu-s4.mjs [--writes] [--ws <A's workspace>] [--json <file>]
//
// The routes are the live dev-api's OpenAPI operations whose class (x-dev-class, or this checkout's route table when
// the build under check has none) is `p:<kind><group>`, each object placeholder filled with A's object or with a
// name nobody has. Every request goes the page's road: the aggregator, then dev-api's service proxy when the
// aggregator does not serve the route (as mu_api does), and the road is printed.
//
// Writes (POST, PUT, PATCH, DELETE) are sent only with --writes, and only while dev-api says its guard enforces: in
// report mode, or before the guard, D's DELETE /workspaces/<A's> would delete A's workspace. Without them the
// GETs alone show whether the criterion is met.
//
// Tokens come from test-site-env.sh's mu__token (its mode-600 files), after its checks that this is `multiuser`;
// none is printed. Bodies are hashed, never printed.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { routeGuardFind } from '../pkg/dev-extension/dev-api/route-guard.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

const K = process.env.MU_K;
const TR = (process.env.MU_TR || '').replace(/\/$/, '');
const WS = option('--ws', 'lte-mu-a-ws1');
const A_OWNER = 'local---u-4xw7c';
const NOBODY_WS = 'lte-mu-nobody';
const TIMEOUT_MS = 15_000;
// What the route table's patterns take for a placeholder that is not the object (tests/openapi.test.mjs).
const SAMPLES = {
  num: '42', eventId: 'gh-0123456789ab', runId: 'rabcdefghij12', id: 'agent-1', checkId: '7', commentId: '7', kind: 'dev-server', key: 'SURE-1', attachmentId: '7', pageId: '7', minutes: '10',
};

if (!K || !TR) {
  console.error('mu-s4: source scripts/test-site-env.sh first (it exports MU_K and MU_TR)');
  process.exit(2);
}

/** A test-site-env.sh function, after its checks. Its stdout; a refusal ends this run. */
function env(command) {
  const run = spawnSync('bash', ['-c', `. "${ root }/scripts/test-site-env.sh" "$MU_K" "$MU_TR" >/dev/null && ${ command }`], {
    encoding: 'utf8', env: process.env, maxBuffer: 64 * 1024 * 1024,
  });

  if (run.status !== 0) {
    console.error(run.stderr.trim() || `mu-s4: ${ command.split(' ')[0] } failed`);
    process.exit(1);
  }

  return run.stdout;
}

const tokens = {};

function token(user) {
  return (tokens[user] ||= fs.readFileSync(env(`mu__token ${ user }`).trim(), 'utf8').trim());
}

const [group, version] = env(`mu get apiservices -o jsonpath='{range .items[?(@.spec.service.name=="ui-aggregator-api")]}{.spec.group} {.spec.version}{"\\n"}{end}'`).trim().split(/\s+/);

async function once(user, method, url, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${ token(user) }`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body:    body === undefined ? undefined : JSON.stringify(body),
      signal:  controller.signal,
    });
    const text = await res.text();

    return { status: res.status, text, answeredBy: res.headers.get('x-ui-agg-answered-by') || '' };
  } catch (e) {
    return { status: 0, text: String(e?.name === 'AbortError' ? 'timeout' : e?.message || e), answeredBy: '' };
  } finally {
    clearTimeout(timer);
  }
}

/** dev-api as `user`, the way the page goes: `{ status, text, road }`. */
async function call(user, method, pathname, body) {
  const area = pathname.replace(/^\//, '').split(/[/?]/)[0];
  const rest = pathname.slice(area.length + 1);

  if (group) {
    const via = await once(user, method, `${ TR }/k8s/clusters/local/apis/${ group }/${ version }/namespaces/dev-system/devapis/${ area }/proxy${ rest }`, body);
    const fromDevApi = /dev-api/.test(via.answeredBy) || /"answeredBy":"dev-api"/.test(via.text);

    if (![404, 405, 503].includes(via.status) || fromDevApi) {
      return { ...via, road: 'aggregator' };
    }
  }

  return { ...(await once(user, method, `${ TR }/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy${ pathname }`, body)), road: 'service-proxy' };
}

const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

/** server.mjs's two route tables, read as tests/multiuser-p1-route-classes.test.mjs reads them. */
function tables() {
  const server = fs.readFileSync(path.join(root, 'pkg/dev-extension/dev-api/server.mjs'), 'utf8');
  const routes = [];
  const at = server.indexOf('\nconst routes = [\n');

  for (const line of server.slice(at, server.indexOf('\n];\n', at)).split('\n').slice(2)) {
    const start = /^ {2}\['(GET|POST|PUT|PATCH|DELETE)', \/(\^.*?\$)\/, /.exec(line);

    if (start) {
      routes.push({ method: start[1], pattern: new RegExp(start[2]), lines: [line] });
    } else if (routes.length) {
      routes[routes.length - 1].lines.push(line);
    }
  }
  for (const r of routes) {
    const body = r.lines.filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l));

    r.cls = /, '([^']*)'\],?$/.exec(body[body.length - 1])?.[1];
  }
  const h = server.indexOf('\nconst handlerRoutes = [\n');
  const handlerRoutes = [...server.slice(h, server.indexOf('\n];\n', h)).matchAll(/^ {2}\{ method: '(GET|POST)', pattern: \/(\^.*?\$)\/, cls: '([^']*)' \},$/gm)]
    .map(([, method, source, cls]) => ({ method, pattern: new RegExp(source), cls }));

  return [handlerRoutes, routes];
}

/** A's object and a nobody's, for a route of `kind`: the value of each capture group it names. */
function objects(kind) {
  switch (kind) {
  case 'ws': return { a: [WS], nobody: [NOBODY_WS] };
  case 'conv': return { a: [`p-${ WS }-1`], nobody: [`p-${ NOBODY_WS }-1`] };
  case 'tool': return { a: [WS, 'rancher'], nobody: [NOBODY_WS, 'rancher'] };
  case 'prefs': return { a: [A_OWNER], nobody: ['local---u-nobody0'] };
  case 'share': return { a: [WS, 'dashboard'], nobody: [NOBODY_WS, 'dashboard'] };
  case 'media': return { a: [WS], nobody: [NOBODY_WS] };
  default: return null;
  }
}

/** A's objects as the cluster holds them, hashed: what no call of C's or D's may change. */
function aState() {
  const read = (cmd) => spawnSync('bash', ['-c', `. "${ root }/scripts/test-site-env.sh" "$MU_K" "$MU_TR" >/dev/null && ${ cmd }`], { encoding: 'utf8', env: process.env }).stdout;
  const parts = {
    workspace: read(`mu get appinstances -A -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const i=JSON.parse(s).items.find(x=>x.metadata.name==="${ WS }");process.stdout.write(JSON.stringify(i?[i.spec,i.metadata.labels]:null))})'`),
    namespace: read(`mu get ns dev-${ WS } -o jsonpath='{.metadata.labels}{.metadata.annotations}' 2>/dev/null`),
    prefs:     read(`mu -n dev-system get configmap dev-prefs-${ A_OWNER } -o jsonpath='{.data}' 2>/dev/null`),
    tool:      read(`mu get ns dev-${ WS }-rancher -o jsonpath='{.metadata.annotations}' 2>/dev/null`),
    share:     read(`mu get pods -A -o name 2>/dev/null | grep -c share- || true`),
  };

  return Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, hash(v)]));
}

async function main() {
  const [handlerRoutes, routes] = tables();
  // The aggregator's `openapi` area is dev-api's /openapi.json (a dot is no resource name). A build before it has none,
  // and the service proxy it falls back to is refused at enforce (401): then the agent pod reads it, as itself.
  let spec = await call('mu-d', 'GET', '/openapi');

  console.log(`GET /openapi.json as mu-d, through ${ spec.road === 'aggregator' ? 'devapis/openapi/proxy' : 'the service proxy' }: ${ spec.status }`);
  if (spec.status !== 200) {
    const viaAgent = spawnSync('bash', ['-c', `. "${ root }/scripts/test-site-env.sh" "$MU_K" "$MU_TR" >/dev/null && mu -n dev-agents exec deploy/agent -- sh -c 'curl -s -m 20 -w "\\n%{http_code}" http://dev-api.dev-system.svc:8080/openapi.json'`], { encoding: 'utf8', env: process.env, maxBuffer: 64 << 20 }).stdout || '';
    const at = viaAgent.lastIndexOf('\n');

    console.log(`read from the agent pod instead: ${ viaAgent.slice(at + 1).trim() }`);
    spec = { status: Number(viaAgent.slice(at + 1).trim()), text: viaAgent.slice(0, at) };
  }
  if (spec.status !== 200) {
    console.error(`mu-s4: GET /openapi.json answered ${ spec.status }, as mu-d and from the agent pod`);
    process.exit(1);
  }
  const openapi = JSON.parse(spec.text);
  const calls = await call('mu-d', 'GET', '/system/calls');
  const mode = calls.status === 200 ? JSON.parse(calls.text)?.guard?.mode || 'none' : `unknown (${ calls.status })`;
  const writes = flag('--writes');

  if (writes && mode !== 'enforce') {
    console.error(`mu-s4: refused: --writes while dev-api's guard is ${ mode }; a write of D's would really change A's objects`);
    process.exit(1);
  }
  const live = Object.values(openapi.paths || {}).some((item) => Object.values(item || {}).some((op) => op && op['x-dev-class']));

  console.log(`dev-api guard: ${ mode }; classes from ${ live ? 'the live OpenAPI' : 'this checkout (the live OpenAPI has none)' }; writes ${ writes ? 'sent' : 'not sent' }`);
  const before = aState();
  const rows = [];

  for (const [template, item] of Object.entries(openapi.paths || {})) {
    for (const [verb, op] of Object.entries(item || {})) {
      if (!op || typeof op !== 'object' || Array.isArray(op)) {
        continue;
      }
      const method = verb.toUpperCase();
      const names = [...template.matchAll(/\{([A-Za-z]+)\}/g)].map((m) => m[1]);
      const sample = template.replace(/\{([A-Za-z]+)\}/g, (_, name) => SAMPLES[name] || 'thing');
      const found = routeGuardFind([handlerRoutes, routes], method, sample);
      const cls = (live ? op['x-dev-class'] : found?.cls) || 'p';
      const m = /^p:([a-z]+)(\d)$/.exec(cls);

      if (!m) {
        continue;
      }
      const [, kind, g] = m;
      const want = objects(kind);

      if (!found || !want) {
        rows.push({ method, template, cls, note: 'no route in this checkout serves it' });
        continue;
      }
      // Capture groups that matched, in order, are the placeholders in order; the object's are at its group.
      const defined = found.match.map((v, i) => [i, v]).slice(1).filter(([, v]) => v !== undefined);
      const slot = (n) => defined.findIndex(([i]) => i === n);
      const first = slot(Number(g)) >= 0 ? slot(Number(g)) : slot(Number(g) + 1);
      const fill = (values) => {
        let k = -1;

        return template.replace(/\{([A-Za-z]+)\}/g, (_, name) => {
          k += 1;
          const at = k - first;

          return at >= 0 && at < values.length ? values[at] : SAMPLES[name] || 'thing';
        });
      };

      if (first < 0 || names.length < first + 1) {
        rows.push({ method, template, cls, note: 'could not place the object in the path' });
        continue;
      }
      if (method !== 'GET' && !writes) {
        rows.push({ method, template, cls, note: 'write, not sent' });
        continue;
      }
      const body = method === 'GET' || method === 'DELETE' ? undefined : {};
      const row = { method, template, cls, as: {} };

      for (const user of ['mu-c', 'mu-d']) {
        const ofA = await call(user, method, fill(want.a), body);
        const ofNobody = await call(user, method, fill(want.nobody), body);

        row.as[user] = {
          a: `${ ofA.status } ${ hash(ofA.text) } ${ ofA.road }`, nobody: `${ ofNobody.status } ${ hash(ofNobody.text) } ${ ofNobody.road }`,
          met: ofA.status === 403 && ofNobody.status === 403 && ofA.text === ofNobody.text,
        };
      }
      row.met = row.as['mu-c'].met && row.as['mu-d'].met;
      rows.push(row);
    }
  }
  const after = aState();
  const changed = Object.keys(before).filter((k) => before[k] !== after[k]);

  for (const r of rows) {
    if (r.note) {
      console.log(`-     ${ r.method.padEnd(6) } ${ r.template }  [${ r.cls }] ${ r.note }`);
    } else {
      console.log(`${ r.met ? 'MET  ' : 'NOT  ' } ${ r.method.padEnd(6) } ${ r.template }  [${ r.cls }]  C: ${ r.as['mu-c'].a } | ${ r.as['mu-c'].nobody }   D: ${ r.as['mu-d'].a } | ${ r.as['mu-d'].nobody }`);
    }
  }
  const checked = rows.filter((r) => !r.note);
  const met = checked.filter((r) => r.met).length;

  console.log(`\n${ met }/${ checked.length } routes met (403 and the same answer for A's object and nobody's, as C and as D); ${ rows.length - checked.length } not sent or not placed`);
  console.log(`A's objects: ${ changed.length ? `CHANGED (${ changed.join(', ') })` : 'unchanged' }`);
  if (option('--json')) {
    fs.writeFileSync(option('--json'), JSON.stringify({ mode, live, writes, rows, before, after }, null, 2));
  }
  process.exitCode = met === checked.length && checked.length > 0 && !changed.length ? 0 : 1;
}

await main();
