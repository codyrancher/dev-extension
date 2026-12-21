// Counting calls, so the data-model refactor can show what each step saves (agents/docs/data-model/
// refactor-plan.md, step 0). One module for both halves: dev-api serves it on GET /system/calls and
// the browser on `window.__devCalls`.
//
// A call is counted under a key - `k8s:list pods`, `github:graphql`, `exec:agents sessions.sh
// states-all` - in one-minute buckets. A report sums whole minutes only, so a reading taken half
// way through a minute is not half a minute short, and divides by the minutes it actually covers.
//
// Pure JavaScript and no imports, so `node --test` loads it directly.

const KEEP_MINUTES = 30;

/**
 * A counter. `now` is injectable for tests.
 *
 * @param {() => number} [now]
 */
export function callCounter(now = () => Date.now()) {
  const buckets = [];
  const started = Math.floor(now() / 60000);

  function count(key, n = 1) {
    const minute = Math.floor(now() / 60000);
    let bucket = buckets[buckets.length - 1];

    if (!bucket || bucket.minute !== minute) {
      bucket = { minute, counts: new Map() };
      buckets.push(bucket);
      while (buckets.length > KEEP_MINUTES) {
        buckets.shift();
      }
    }
    bucket.counts.set(key, (bucket.counts.get(key) || 0) + n);
  }

  /**
   * The last `minutes` whole minutes: each key's calls a minute, and the same summed by the part of
   * the key before its first colon (`k8s`, `github`, `exec`...). `covered` is how many minutes the
   * figures are over - fewer than asked when the counter has not been running that long.
   */
  function report(minutes = 5) {
    const current = Math.floor(now() / 60000);
    const from = Math.max(current - Math.max(1, Math.min(minutes, KEEP_MINUTES)), started + 1);
    const covered = Math.max(0, current - from);
    const totals = {};

    for (const bucket of buckets) {
      if (bucket.minute >= from && bucket.minute < current) {
        for (const [key, n] of bucket.counts) {
          totals[key] = (totals[key] || 0) + n;
        }
      }
    }
    const rate = (n) => (covered ? Math.round((n / covered) * 10) / 10 : 0);
    const perMinute = {};
    const groups = {};

    for (const [key, n] of Object.entries(totals).sort((a, b) => b[1] - a[1])) {
      perMinute[key] = rate(n);
      const group = key.split(':')[0];

      groups[group] = (groups[group] || 0) + n;
    }
    for (const group of Object.keys(groups)) {
      groups[group] = rate(groups[group]);
    }

    return {
      covered,
      from:  new Date(from * 60000).toISOString(),
      until: new Date(current * 60000).toISOString(),
      total: rate(Object.values(totals).reduce((a, b) => a + b, 0)),
      groups,
      perMinute,
    };
  }

  return { count, report };
}

/**
 * A path with its variable parts made general, so one route is one key: numbers become `{n}`, and
 * a name in a slot that holds a name (a workspace, a pod, a conversation, a configmap) becomes
 * `{name}`. Query strings are dropped except `watch`, which makes a different call.
 */
export function shapeOf(path) {
  const [bare, query = ''] = String(path || '').split('?');
  const watch = /(^|&)watch=(1|true)\b/.test(query);
  const shaped = bare
    .replace(/\/\d+(?=\/|$)/g, '/{n}')
    .replace(/\/(workspaces|pods|configmaps|secrets|namespaces|conversations|items|deployments|services|appinstances|runs|automations|agents|tools|events|issue|pr)\/(?!\{)[^/]+/g, '/$1/{name}');

  return watch ? `${ shaped }?watch` : shaped;
}

/**
 * A Kubernetes API path as a verb and a resource: `list pods`, `get configmaps`, `watch
 * configmaps`, `create pods/exec`. Undefined when the path is not one.
 */
export function k8sCall(method, path) {
  const [bare, query = ''] = String(path || '').split('?');
  const m = /^\/(?:api\/v1|apis\/[^/]+\/[^/]+)(\/.*)?$/.exec(bare);

  if (!m) {
    return undefined;
  }
  const parts = (m[1] || '').split('/').filter(Boolean);
  let rest = parts;

  if (rest[0] === 'namespaces' && rest.length >= 3) {
    rest = rest.slice(2);
  }
  const resource = rest[0] || 'namespaces';
  const named = rest.length >= 2;
  const sub = rest[2] ? `/${ rest[2] }` : '';
  const verb = String(method || 'GET').toUpperCase();

  if (verb === 'GET') {
    if (/(^|&)watch=(1|true)\b/.test(query)) {
      return `watch ${ resource }`;
    }

    return `${ named ? 'get' : 'list' } ${ resource }${ sub }`;
  }

  return `${ { POST: 'create', PUT: 'update', PATCH: 'patch', DELETE: 'delete' }[verb] || verb.toLowerCase() } ${ resource }${ sub }`;
}

/**
 * The key a browser request is counted under, from its URL as the page sends it.
 *
 * Through Rancher's proxy to dev-api (`.../services/http:dev-api:8080/proxy/x`) is `dev-api:`; to
 * the agent pod's state service (`.../pods/<pod>:8111/proxy/x`) is `state-api:`; the Kubernetes API
 * through Rancher is `k8s:`; Steve (`/v1`) and Norman (`/v3`) are `steve:` and `norman:`; GitHub
 * is `github:`; anything else is `other:` by host.
 */
export function browserCallKey(method, url, origin = '') {
  let u;

  try {
    u = new URL(url, origin || 'http://page');
  } catch {
    return 'other:unparsed';
  }
  const verb = String(method || 'GET').toUpperCase();

  if (u.hostname === 'api.github.com') {
    return u.pathname === '/graphql' ? 'github:graphql' : `github:rest ${ verb }`;
  }
  if (origin && u.origin !== new URL(origin).origin) {
    return `other:${ u.hostname }`;
  }
  const path = `${ u.pathname }${ u.search }`;
  const devApi = /\/services\/https?:dev-api:\d+\/proxy(\/.*)?$/.exec(u.pathname);

  if (devApi) {
    return `dev-api:${ verb } ${ shapeOf(`${ devApi[1] || '/' }${ u.search }`) }`;
  }
  const stateApi = /\/pods\/[^/:]+:8111\/proxy(\/.*)?$/.exec(u.pathname);

  if (stateApi) {
    return `state-api:${ verb } ${ shapeOf(stateApi[1] || '/') }`;
  }
  const cluster = /^\/k8s\/clusters\/[^/]+(\/.*)$/.exec(u.pathname);
  const k8s = k8sCall(verb, cluster ? `${ cluster[1] }${ u.search }` : path);

  if (k8s) {
    return `k8s:${ k8s }`;
  }
  const steve = /^(?:\/k8s\/clusters\/[^/]+)?\/v1\/([^/?]+)/.exec(u.pathname);

  if (steve) {
    return `steve:${ verb } ${ steve[1] }`;
  }
  const norman = /^\/v3\/([^/?]+)/.exec(u.pathname);

  if (norman) {
    return `norman:${ verb } ${ norman[1] }`;
  }

  return `other:${ verb } ${ shapeOf(u.pathname).split('/').slice(0, 3).join('/') }`;
}

/**
 * The key an exec is counted under: where (`agents`, a workspace, a tool) and what it runs - the
 * script and its first argument when the command is `sh -c '... sessions.sh states-all'`, else
 * the program.
 */
export function execCallKey(namespace, command) {
  const where = namespace === 'dev-agents' ? 'agents' : /^dev-.+-(dev-server|storybook|rancher|firefox|browser)$/.test(namespace || '') ? 'tool' : /^dev-/.test(namespace || '') ? 'workspace' : (namespace || 'unknown');
  const argv = Array.isArray(command) ? command.map(String) : [String(command || '')];
  const script = argv.length > 2 && /(^|\/)(ba)?sh$/.test(argv[0]) && argv[1] === '-c' ? argv[2] : argv.join(' ');
  // The extension ends at a word boundary: `p-ws-1.events.jsonl`, which the pane-send script names,
  // is not a `.js` file, and read as one it made `p-ws-1.events.js` the key of every send.
  const named = /([\w.-]+\.(?:sh|mjs|js|py))\b(?:\s+([\w-]+))?/.exec(script);
  // Past a leading `cd somewhere &&`, `exec`, VAR=value and redirections: what is run, not where.
  const words = script.trim()
    .replace(/^(\s*(cd\s+\S+|exec|[A-Z_][A-Z0-9_]*=\S*|\d*>\S+)\s*(&&|;|\|\|)?\s*)+/, '')
    .split(/\s+/)
    .map((w) => w.replace(/^.*\//, ''));
  const program = words[0] || '?';
  // One key per kind of call, not per run: a script written under a fresh name each time
  // (`.dev-mwgtw2wg0a7114.sh`) and a conversation id as the argument would each make a row a run.
  const file = named ? named[1].replace(/^\.dev-[a-z0-9]+\.sh$/, '.dev-*.sh') : '';
  const arg = named?.[2] && /^(agent(_[a-z0-9-]+)?-\d+|[phm]-[a-z0-9-]+(_[a-z0-9-]+)?-\d+)$/.test(named[2]) ? '<conversation>' : named?.[2];
  const what = named ? `${ file }${ arg ? ` ${ arg }` : '' }` : ['git', 'tmux', 'node', 'kubectl', 'tools', 'dev-server'].includes(program) && words[1] ? `${ program } ${ words[1] }` : program;

  return `exec:${ where } ${ what }`;
}
