// Automations in the skills repository (the `skillsRepo` setting): layout, parsing, diffing and
// atomic commits through GitHub's Git Data API.
//
// Each automation lives in its own folder under `<root>/automations/<name>/`:
//   automation.json  - metadata (name, description, action, timeoutSec, enabled, tz, triggers)
//   script.sh        - raw script body (when action is 'script' or script is non-empty)
//   prompt.md        - raw prompt body (when action is 'agent' or prompt is non-empty)
//
// Pure apart from what is handed in (`gh`, `hash`, the mirror's `writes`), with only local imports so
// gen-dev-api.mjs inlines this into server.mjs.
import { automationWriteNameOk } from './automation-writes.mjs';

const AUTOMATION_REPO_OMIT = new Set(['script', 'prompt', 'createdAt', 'updatedAt']);
const AUTOMATION_REPO_KEY_ORDER = ['name', 'description', 'action', 'timeoutSec', 'enabled', 'tz', 'triggers'];
const AUTOMATION_REPO_FILES = new Set(['automation.json', 'script.sh', 'prompt.md']);

/** Serialize one automation definition into its repo folder files (relative to `<root>/automations/<name>/`). */
export function automationRepoSerialize(def, nameOverride) {
  const name = String(nameOverride || def?.name || '');
  const action = def?.action === 'script' ? 'script' : 'agent';
  const meta = {};
  const source = {
    ...(def || {}),
    name,
    description: typeof def?.description === 'string' ? def.description : '',
    action,
    enabled:     def?.enabled !== false,
    triggers:    Array.isArray(def?.triggers) ? def.triggers : [{ type: 'manual' }],
  };

  for (const key of AUTOMATION_REPO_KEY_ORDER) {
    if (source[key] !== undefined) {
      meta[key] = source[key];
    }
  }
  for (const key of Object.keys(source).sort()) {
    if (!AUTOMATION_REPO_OMIT.has(key) && !(key in meta) && source[key] !== undefined) {
      meta[key] = source[key];
    }
  }

  const files = { 'automation.json': `${ JSON.stringify(meta, null, 2) }\n` };
  const script = typeof def?.script === 'string' ? def.script : '';
  const prompt = typeof def?.prompt === 'string' ? def.prompt : '';

  if (action === 'script' || script.length > 0) {
    files['script.sh'] = script;
  }
  if (action === 'agent' || prompt.length > 0) {
    files['prompt.md'] = prompt;
  }

  return files;
}

/** Whether two automation definitions produce the exact same repo files (ignoring timestamps). */
export function automationRepoEqual(a, b) {
  if (!a || !b) {
    return false;
  }
  const fa = automationRepoSerialize(a, a.name);
  const fb = automationRepoSerialize(b, b.name);
  const ka = Object.keys(fa);
  const kb = Object.keys(fb);

  if (ka.length !== kb.length) {
    return false;
  }

  return ka.every((k) => fb[k] === fa[k]);
}

/**
 * Parse every automation under `<root>/automations/<name>/` from an untarred repository map.
 * `hasDir` is true when the repository contains at least one file under `<root>/automations/`,
 * so a repo that has not adopted automations yet never wipes existing cluster ConfigMaps.
 */
export function automationRepoParse(tarFiles, root = 'rancher-dashboard') {
  const prefix = `${ root }/automations/`;
  const byName = new Map();
  let hasDir = false;

  for (const [repoPath, content] of Object.entries(tarFiles || {})) {
    if (!repoPath.startsWith(prefix)) {
      continue;
    }
    hasDir = true;
    const rel = repoPath.slice(prefix.length);
    const slash = rel.indexOf('/');

    if (slash < 1) {
      continue;
    }
    const name = rel.slice(0, slash);
    const file = rel.slice(slash + 1);

    if (!automationWriteNameOk(name) || !AUTOMATION_REPO_FILES.has(file)) {
      continue;
    }
    if (!byName.has(name)) {
      byName.set(name, {});
    }
    byName.get(name)[file] = content;
  }

  const defs = {};

  for (const [name, entry] of byName.entries()) {
    if (!('automation.json' in entry)) {
      continue;
    }
    let meta = null;

    try {
      meta = JSON.parse(entry['automation.json']);
    } catch {
      continue;
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
      continue;
    }
    defs[name] = {
      ...meta,
      name,
      description: typeof meta.description === 'string' ? meta.description : '',
      action:      meta.action === 'script' ? 'script' : 'agent',
      prompt:      'prompt.md' in entry ? entry['prompt.md'] : (typeof meta.prompt === 'string' ? meta.prompt : ''),
      script:      'script.sh' in entry ? entry['script.sh'] : (typeof meta.script === 'string' ? meta.script : ''),
      enabled:     meta.enabled !== false,
      triggers:    Array.isArray(meta.triggers) ? meta.triggers : [{ type: 'manual' }],
    };
  }

  return { hasDir, defs };
}

const AUTOMATION_REPO_FRESH_SKIP = new Set(['workspace-costs']);

/** Plan what cluster ConfigMaps need to be created/updated or removed to match the repo. */
export function automationRepoPlanSync(repoDefs, clusterDefs, { freshInstall = false } = {}) {
  const upsert = [];
  const remove = [];
  const clusterByName = new Map((clusterDefs || []).map((d) => [d.name, d]));

  for (const [name, rawDef] of Object.entries(repoDefs || {})) {
    if (freshInstall && AUTOMATION_REPO_FRESH_SKIP.has(name)) {
      continue;
    }
    const def = freshInstall ? { ...rawDef, enabled: false } : rawDef;
    const existing = clusterByName.get(name);

    if (!existing || !automationRepoEqual(existing, def)) {
      upsert.push({ name, def });
    }
  }
  for (const name of clusterByName.keys()) {
    if (!(name in (repoDefs || {}))) {
      remove.push(name);
    }
  }

  return { upsert, remove };
}

/**
 * Commit one automation save or deletion to `<repo>@<branch>` under `<root>/automations/<name>/`
 * as a single atomic commit via GitHub's Git Data API. Retries once on a fast-forward conflict.
 */
export async function automationRepoCommit({
  gh, hash, repo, branch, root = 'rancher-dashboard', name, def, remove = false, message = '',
}) {
  const folder = `${ root }/automations/${ name }/`;
  const desired = {};

  if (!remove) {
    for (const [file, content] of Object.entries(automationRepoSerialize(def, name))) {
      desired[`${ folder }${ file }`] = Buffer.from(content, 'utf8');
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const ref = await gh('GET', `/repos/${ repo }/git/ref/heads/${ encodeURIComponent(branch) }`);
    const head = ref.object.sha;
    const commit = await gh('GET', `/repos/${ repo }/git/commits/${ head }`);
    const baseTree = commit.tree.sha;
    const tree = await gh('GET', `/repos/${ repo }/git/trees/${ baseTree }?recursive=1`);
    const existing = new Map(
      (tree.tree || [])
        .filter((e) => e.type === 'blob' && e.path.startsWith(folder))
        .map((e) => [e.path, e.sha])
    );

    const entries = [];

    for (const [filePath, bytes] of Object.entries(desired)) {
      if (existing.get(filePath) === hash(bytes)) {
        continue;
      }
      const blob = await gh('POST', `/repos/${ repo }/git/blobs`, {
        content:  bytes.toString('base64'),
        encoding: 'base64',
      });

      entries.push({
        path: filePath, mode: '100644', type: 'blob', sha: blob.sha,
      });
    }
    for (const filePath of existing.keys()) {
      if (!(filePath in desired)) {
        entries.push({
          path: filePath, mode: '100644', type: 'blob', sha: null,
        });
      }
    }

    if (!entries.length) {
      return {
        committed: false, sha: head, url: `https://github.com/${ repo }/tree/${ branch }/${ folder.slice(0, -1) }`,
      };
    }

    const verb = remove ? 'removed' : (existing.size ? 'updated' : 'created');
    const newTree = await gh('POST', `/repos/${ repo }/git/trees`, { base_tree: baseTree, tree: entries });
    const newCommit = await gh('POST', `/repos/${ repo }/git/commits`, {
      message: message || `Automation ${ name }: ${ verb } from Workbench`,
      tree:    newTree.sha,
      parents: [head],
    });

    try {
      await gh('PATCH', `/repos/${ repo }/git/refs/heads/${ encodeURIComponent(branch) }`, { sha: newCommit.sha });

      return {
        committed: true,
        sha:       newCommit.sha,
        url:       `https://github.com/${ repo }/commit/${ newCommit.sha }`,
      };
    } catch (e) {
      if (attempt === 0 && /422/.test(String(e?.message || ''))) {
        continue;
      }
      throw e;
    }
  }
}

/**
 * Mirror the repository's definitions into one person's (multi-user P2.9): `repoDefs` against `held`, that person's
 * definitions as dev-api reads them now, each change written through `writes` (automationWritesFor's) with their
 * `scope`. Only the adopted person's are mirrored (coordinator decision 4), so the caller hands in theirs. Once
 * automation-defs has moved them, a definition the repository lacks is removed from their private namespace alone,
 * and dev-system's copies stay as the migration left them (M5). Answers the plan it carried out.
 */
export async function automationRepoMirror({
  repoDefs, held, writes, scope,
}) {
  const plan = automationRepoPlanSync(repoDefs, held, { freshInstall: held.length === 0 });

  for (const { name, def } of plan.upsert) {
    await writes.save(name, def, null, { localOnly: true, who: 'ai-skills', scope });
  }
  for (const name of plan.remove) {
    await writes.remove(name, { localOnly: true, scope });
  }

  return plan;
}
