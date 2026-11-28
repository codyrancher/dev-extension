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
//   - gitName, gitEmail, attribution: GIT_NAME, GIT_EMAIL and AGENT_ATTRIBUTION in their secret store,
//     dev-system/dev-secrets-<principal>; AGENT_ATTRIBUTION=none means no AI attribution lines;
//   - githubLogin: their GitHub principal on this Rancher;
//   - extensionRepo: the cluster's settings, dev-system/dev-settings.
import fs from 'node:fs';
import path from 'node:path';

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
  gitName = '', gitEmail = '', githubLogin = '', extensionRepo = '', attribution = '',
} = {}) {
  const clean = (v, re) => (re.test(String(v || '').trim()) ? String(v).trim() : '');
  const values = {
    gitName:       clean(gitName, /^[^\n<>`{}]{1,100}$/),
    gitEmail:      clean(gitEmail, /^[^\s<>`{}@]+@[^\s<>`{}@]+$/),
    githubLogin:   clean(githubLogin, /^[A-Za-z0-9-]{1,39}$/),
    extensionRepo: clean(extensionRepo, /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/),
  };

  return {
    ...values,
    gitIdentity:     !!(values.gitName && values.gitEmail),
    noAiAttribution: String(attribution || '').trim().toLowerCase() === 'none',
  };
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

/** Everything the template can use, read as the person; anything unreadable is simply unset. */
export async function readSessionValues({ home = process.env.HOME || '', fetchImpl = fetch, timeoutMs = 4000 } = {}) {
  const { RANCHER_URL: base = '', RANCHER_TOKEN: token = '' } = readEnvFile(path.join(home, '.rancher', 'env'));

  if (!base || !token) {
    return sessionTemplateValues();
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
  const owner = principal ? await storeOwner(principal) : '';
  const store = owner ? await get(`/k8s/clusters/local/api/v1/namespaces/dev-system/secrets/dev-secrets-${ owner }`).catch(() => null) : null;
  const secret = (key) => {
    try {
      return Buffer.from(String(store?.data?.[key] || ''), 'base64').toString('utf8');
    } catch {
      return '';
    }
  };
  const github = (principals?.data || []).find((p) => p?.me && p?.provider === 'github' && p?.principalType === 'user');

  return sessionTemplateValues({
    gitName:       secret('GIT_NAME'),
    gitEmail:      secret('GIT_EMAIL'),
    attribution:   secret('AGENT_ATTRIBUTION'),
    githubLogin:   github?.loginName || '',
    extensionRepo: settings?.data?.extensionRepo || '',
  });
}

async function main(argv) {
  const template = fs.readFileSync(argv[0], 'utf8');
  const values = await readSessionValues().catch(() => sessionTemplateValues());

  process.stdout.write(renderSessionTemplate(template, values));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`${ e?.message || e }\n`);
    process.exitCode = 1;
  });
}
