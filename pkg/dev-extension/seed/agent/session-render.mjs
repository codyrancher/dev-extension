// The agent session's CLAUDE.md, rendered from /seed/session-claude.md when a pane starts (shell.sh), with
// the values of whoever opened the panel: their git identity, their GitHub login, whether they want AI
// attribution left out of commits, and the cluster's own repository. Nothing in the template names a
// person; a value that cannot be read leaves out what needs it rather than leave a blank or a guess.
//
//   node /seed/session-render.mjs /seed/session-claude.md        the rendered guide on stdout
//
// The template syntax is the one CLAUDE.dev.md already uses: `{{name}}` is a value, and
// `{{#if name}}...{{else}}...{{/if}}` keeps the first part when the value is set, the second (or
// nothing) when it is not. An `if` may hold another.
//
// Where the values come from, each read with the opener's own Rancher token (~/.rancher/env), so it is
// nothing they could not read themselves:
//   - gitName, gitEmail, attribution: GIT_NAME, GIT_EMAIL and AGENT_ATTRIBUTION in the pod's person's secret
//     store (storePath); AGENT_ATTRIBUTION=none means no AI attribution lines;
//   - githubLogin: their GitHub principal on this Rancher;
//   - extensionRepo: the cluster's settings, dev-system/dev-settings.
// And two from the pod itself (multi-user phase 3, P3.9): adoptedPod, whether this is the pod adopted from before
// rather than a person's own pod in `dev-u-<id>`, and liveBuild, whether Workbench's live checkout is mounted here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IF_BLOCK = /\{\{#if ([A-Za-z]\w*)\}\}((?:(?!\{\{#if )[\s\S])*?)(?:\{\{else\}\}((?:(?!\{\{#if )[\s\S])*?))?\{\{\/if\}\}/;

/** The template with every `if` decided, innermost first, and every value put in ('' for one that is unset). */
export function renderSessionTemplate(text, values = {}) {
  let out = String(text);

  for (let guard = 0; guard < 1000 && IF_BLOCK.test(out); guard++) {
    out = out.replace(IF_BLOCK, (all, name, yes, no = '') => (values[name] ? yes : no));
  }

  return out
    .replace(/\{\{([A-Za-z]\w*)\}\}/g, (all, name) => String(values[name] ?? ''))
    .replace(/\n{3,}/g, '\n\n');
}

/** The values a template is rendered with, from what was read; booleans are derived here so the template stays plain. */
export function sessionTemplateValues({
  gitName = '', gitEmail = '', githubLogin = '', extensionRepo = '', attribution = '', adoptedPod = false, liveBuild = false, conversationHooks = '',
} = {}) {
  const clean = (v, re) => (re.test(String(v || '').trim()) ? String(v).trim() : '');
  const values = {
    gitName:       clean(gitName, /^[^\n<>`{}]{1,100}$/),
    gitEmail:      clean(gitEmail, /^[^\s<>`{}@]+@[^\s<>`{}@]+$/),
    githubLogin:   clean(githubLogin, /^[A-Za-z0-9-]{1,39}$/),
    extensionRepo: clean(extensionRepo, /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/),
  };
  const convHooks = typeof conversationHooks === 'string' ? conversationHooks.trim() : '';

  return {
    ...values,
    gitIdentity:       !!(values.gitName && values.gitEmail),
    noAiAttribution:   String(attribution || '').trim().toLowerCase() === 'none',
    adoptedPod:        adoptedPod === true,
    liveBuild:         liveBuild === true,
    conversationHooks: convHooks,
  };
}

/** Where a pod reads its own namespace, and where Workbench's live checkout is when this pod mounts it. */
export const SESSION_POD_NAMESPACE = '/var/run/secrets/kubernetes.io/serviceaccount/namespace';
export const SESSION_LIVE_BUILD = '/workspaces/lte-live/dashboard';

/**
 * What the pod says of itself. A person's own pod is in their namespace, `dev-u-<id>`; the adopted pod is in
 * `dev-agents`, and a pod whose namespace cannot be read is taken to be that one, as every pod was before phase 3.
 */
export function sessionPodFacts({ namespaceFile = SESSION_POD_NAMESPACE, liveDir = SESSION_LIVE_BUILD } = {}) {
  let namespace = '';

  try {
    namespace = fs.readFileSync(namespaceFile, 'utf8').trim();
  } catch { /* not in a pod */ }

  return { namespace, adoptedPod: !/^dev-u-/.test(namespace), liveBuild: fs.existsSync(liveDir) };
}

/** `KEY=value` lines, as ~/.rancher/env writes them. */
function readEnvFile(file) {
  const out = {};

  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^(?:export\s+)?([A-Z_]+)=(.*)$/);

      if (m) {
        out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    }
  } catch { /* no credential yet: every value is unset */ }

  return out;
}

/** The secret store's name for a principal, as the page and the aggregator make it (ui-aggregator-api/owner-name.mjs). */
async function storeOwner(principal) {
  const { uiAggOwnerName } = await import('./owner-name.mjs').catch(() => ({}));

  return uiAggOwnerName ? uiAggOwnerName(principal) : '';
}

/**
 * The path of the pod's person's secret store, as Rancher serves it, or '' for none (multi-user phase 3, P3.9). A
 * person's own pod is in their namespace, and their store is `secrets` beside it. The adopted pod asks dev-api whose it
 * is (person-store.mjs, which the Figma server's key is read through too). Before Finish dev-api answers for nobody,
 * and the store is the one named after the principal, as phase 1 read it.
 */
export async function storePath({ namespace = '', principal = '', me = async() => null } = {}) {
  if (/^dev-u-[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(namespace)) {
    return `/k8s/clusters/local/api/v1/namespaces/${ namespace }/secrets/secrets`;
  }
  const record = await me().catch(() => null);

  if (record?.userId) {
    const { personStorePlace } = await import('./person-store.mjs').catch(() => ({}));
    const place = personStorePlace ? personStorePlace(record) : null;

    return place ? `/k8s/clusters/local/api/v1/namespaces/${ place.namespace }/secrets/${ place.name }` : '';
  }
  const owner = principal ? await storeOwner(principal) : '';

  return owner ? `/k8s/clusters/local/api/v1/namespaces/dev-system/secrets/dev-secrets-${ owner }` : '';
}

/** Read the person's active hooks markdown from `<home>/hooks/HOOKS-CONTEXT.md` (fallback `CONVERSATION-HOOKS.md`). */
export function readConversationHooksFile({ home = process.env.HOME || '', hooksFile = '' } = {}) {
  const candidates = [];

  if (hooksFile) {
    candidates.push(hooksFile);
  }
  if (home) {
    candidates.push(path.join(home, 'hooks', 'HOOKS-CONTEXT.md'));
    candidates.push(path.join(home, 'hooks', 'CONVERSATION-HOOKS.md'));
    const parent = path.dirname(home);

    if (parent && parent !== home) {
      candidates.push(path.join(parent, 'hooks', 'HOOKS-CONTEXT.md'));
      candidates.push(path.join(parent, 'hooks', 'CONVERSATION-HOOKS.md'));
    }
  }
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, 'utf8').trim();

      if (text) {
        return text;
      }
    } catch { /* missing or unreadable */ }
  }

  return '';
}

/** Everything the template can use, read as the person; anything unreadable is simply unset. */
export async function readSessionValues({
  home = process.env.HOME || '', fetchImpl = fetch, timeoutMs = 4000, pod = sessionPodFacts(),
  api = process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080',
  hooksFile = '',
} = {}) {
  const { RANCHER_URL: base = '', RANCHER_TOKEN: token = '' } = readEnvFile(path.join(home, '.rancher', 'env'));
  const conversationHooks = readConversationHooksFile({ home, hooksFile });
  const facts = { adoptedPod: pod.adoptedPod, liveBuild: pod.liveBuild, conversationHooks };

  if (!base || !token) {
    return sessionTemplateValues(facts);
  }
  const get = async(p) => {
    const r = await fetchImpl(`${ base }${ p }`, { headers: { Authorization: `Bearer ${ token }` }, signal: AbortSignal.timeout(timeoutMs) });

    return r.ok ? r.json() : null;
  };
  const [me, principals, settings] = await Promise.all([
    get('/v3/users?me=true').catch(() => null),
    get('/v3/principals').catch(() => null),
    get('/k8s/clusters/local/api/v1/namespaces/dev-system/configmaps/dev-settings').catch(() => null),
  ]);
  const principal = me?.data?.[0]?.principalIds?.[0] || me?.data?.[0]?.id || '';
  const place = await storePath({
    namespace: pod.namespace,
    principal,
    me:        async() => {
      const r = await fetchImpl(`${ api }/me`, { signal: AbortSignal.timeout(timeoutMs) });

      return r.ok ? r.json() : null;
    },
  });
  const store = place ? await get(place).catch(() => null) : null;
  const secret = (key) => {
    try {
      return Buffer.from(String(store?.data?.[key] || ''), 'base64').toString('utf8');
    } catch {
      return '';
    }
  };
  const github = (principals?.data || []).find((p) => p?.me && p?.provider === 'github' && p?.principalType === 'user');

  return sessionTemplateValues({
    ...facts,
    gitName:       secret('GIT_NAME'),
    gitEmail:      secret('GIT_EMAIL'),
    attribution:   secret('AGENT_ATTRIBUTION'),
    githubLogin:   github?.loginName || '',
    extensionRepo: settings?.data?.extensionRepo || '',
  });
}

async function main(argv) {
  const template = fs.readFileSync(argv[0], 'utf8');
  const values = await readSessionValues().catch(() => sessionTemplateValues(sessionPodFacts()));

  process.stdout.write(renderSessionTemplate(template, values));
}

// By real path, as hooks-cli.mjs: compared as written, /seed's symlink never matched and this printed nothing.
if (fs.existsSync(process.argv[1] || '') && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`${ e?.message || e }\n`);
    process.exitCode = 1;
  });
}
