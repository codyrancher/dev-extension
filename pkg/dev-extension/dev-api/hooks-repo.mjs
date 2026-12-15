// Per-person private GitHub repository sync for Workbench hooks.
//
// Repository layout:
//   README.md              - short description (rewritten only if it carries HOOKS_REPO_MARK or was just created)
//   hooks.json             - manifest listing every hook's metadata and file paths
//   hooks/<id>.<ext>       - hook source (.vue for page/chat/widget, .yaml for tool/YAML nav, .js for module/JS nav)
//   hooks/<id>.context.md  - optional agent context markdown
//   hooks/<id>.skill.md    - optional agent skill markdown
//
// Uses GitHub's Git Data API (same pattern as strata-backup.mjs) so dev-api needs no git binary or clone.
// Never pushes to a public repository. Pure apart from the injected `gh(method, path, body)` and `hash(bytes)` helpers.
// Inlined into server.mjs by scripts/gen-dev-api.mjs: every top-level name starts with `hooksRepo` or `HOOKS_REPO_`.

export const HOOKS_REPO_MARK = '<!-- workbench-hooks-repo -->';

const HOOKS_REPO_README = `# Workbench Hooks

${ HOOKS_REPO_MARK }
Private Workbench hooks synced from your Rancher cluster.

- \`hooks.json\` holds each hook's metadata (id, kind, title, path, sigil, enabled state, and file paths).
- \`hooks/\` holds each hook's source file, plus optional \`.context.md\` and \`.skill.md\` companion files.
- Runtime hook storage (\`api.storage\`) is intentionally excluded so secrets and cached state stay in your cluster.
`;

const HOOKS_REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Normalize `owner/name` or `https://github.com/owner/name[.git]` to `owner/name`, or `''` when empty. */
export function hooksRepoNormalize(raw) {
  let s = String(raw || '').trim();

  if (!s) {
    return '';
  }
  s = s.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (!HOOKS_REPO_SLUG_RE.test(s)) {
    throw Object.assign(new Error(`"${ raw }" is not a valid owner/repo repository name.`), { status: 400 });
  }

  return s;
}

/** Choose a readable file extension for a hook's source. */
export function hooksRepoExt(hook) {
  const kind = String(hook?.kind || '');

  if (kind === 'page' || kind === 'chat' || kind === 'widget') {
    return 'vue';
  }
  if (kind === 'tool') {
    return 'yaml';
  }
  if (kind === 'nav') {
    return /^\s*kind\s*:\s*nav\b/m.test(String(hook?.source || '')) ? 'yaml' : 'js';
  }

  return 'js';
}

function hooksRepoById(a, b) {
  const ai = String(a?.id || '');
  const bi = String(b?.id || '');

  return ai < bi ? -1 : ai > bi ? 1 : 0;
}

/** Build the deterministic file list for a hooks repository snapshot. */
export function hooksRepoFiles(hooks = [], { rancher = '' } = {}) {
  const sorted = [...(Array.isArray(hooks) ? hooks : [])].filter((h) => h && h.id).sort(hooksRepoById);
  const files = [];
  const manifestHooks = [];

  for (const h of sorted) {
    const ext = hooksRepoExt(h);
    const file = `hooks/${ h.id }.${ ext }`;
    const source = String(h.source ?? '');
    const context = String(h.context ?? '');
    const skill = String(h.skill ?? '');

    files.push({ path: file, bytes: Buffer.from(source, 'utf8') });
    let contextFile = '';
    let skillFile = '';

    if (context.trim()) {
      contextFile = `hooks/${ h.id }.context.md`;
      files.push({ path: contextFile, bytes: Buffer.from(context, 'utf8') });
    }
    if (skill.trim()) {
      skillFile = `hooks/${ h.id }.skill.md`;
      files.push({ path: skillFile, bytes: Buffer.from(skill, 'utf8') });
    }
    manifestHooks.push({
      id:            h.id,
      kind:          h.kind,
      title:         String(h.title || ''),
      path:          String(h.path || ''),
      sigil:         String(h.sigil || ''),
      apiVersion:    Number(h.apiVersion || 1),
      enabled:       h.enabled !== false,
      description:   String(h.description || ''),
      injectContext: String(h.injectContext || 'auto'),
      file,
      ...(contextFile ? { contextFile } : {}),
      ...(skillFile ? { skillFile } : {}),
    });
  }

  const manifest = {
    version: 1,
    ...(rancher ? { rancher } : {}),
    hooks:   manifestHooks,
  };

  files.push({ path: 'hooks.json', bytes: Buffer.from(`${ JSON.stringify(manifest, null, 2) }\n`, 'utf8') });
  files.push({ path: 'README.md', bytes: Buffer.from(HOOKS_REPO_README, 'utf8') });
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return { files, hookCount: manifestHooks.length, manifest };
}

function hooksRepoGhFailure(what, answer) {
  const detail = answer?.body?.message || (typeof answer?.body === 'string' ? answer.body : '');

  return Object.assign(new Error(`GitHub: ${ what } answered ${ answer?.status }${ detail ? `: ${ detail }` : '' }`), { status: 502 });
}

/**
 * Push all hooks to `repo`, creating it as a private repository if it does not exist yet
 * (when `owner === login`). Never pushes to a public repository.
 */
export async function hooksRepoPush({
  hooks, gh, hash, repo, login, rancher = '', message = '', wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const cleanRepo = hooksRepoNormalize(repo);

  if (!cleanRepo) {
    throw Object.assign(new Error('No hooks repository is configured.'), { status: 400 });
  }
  const [owner, name] = cleanRepo.split('/');
  let created = false;
  let info = await gh('GET', `/repos/${ owner }/${ name }`);

  if (info.status === 404) {
    if (owner.toLowerCase() !== String(login || '').toLowerCase()) {
      throw Object.assign(new Error(`${ cleanRepo } does not exist, and only a repository under ${ login || 'your account' } can be created here.`), { status: 404 });
    }
    info = await gh('POST', '/user/repos', {
      name,
      private:     true,
      auto_init:   true,
      description: 'Private Workbench hooks synced from Rancher.',
    });
    if (info.status >= 300) {
      throw hooksRepoGhFailure('creating the repository', info);
    }
    created = true;
  } else if (info.status >= 300) {
    throw hooksRepoGhFailure('reading the repository', info);
  }
  if (!info.body?.private) {
    throw Object.assign(new Error(`${ cleanRepo } is public. Hooks are only pushed to a private repository.`), { status: 409 });
  }

  const branch = info.body.default_branch || 'main';
  let ref = null;

  for (let k = 0; k < 6; k++) {
    ref = await gh('GET', `/repos/${ owner }/${ name }/git/ref/heads/${ encodeURIComponent(branch) }`);
    if (ref.status < 300 || !created) {
      break;
    }
    await wait(2000);
  }
  if (ref.status >= 300) {
    throw hooksRepoGhFailure(`reading ${ branch }`, ref);
  }
  const head = ref.body.object.sha;
  const commit = await gh('GET', `/repos/${ owner }/${ name }/git/commits/${ head }`);

  if (commit.status >= 300) {
    throw hooksRepoGhFailure('reading the last commit', commit);
  }
  const baseTree = commit.body.tree.sha;
  const tree = await gh('GET', `/repos/${ owner }/${ name }/git/trees/${ baseTree }?recursive=1`);

  if (tree.status >= 300) {
    throw hooksRepoGhFailure('reading the tree', tree);
  }

  const existing = new Map((tree.body.tree || []).filter((e) => e.type === 'blob').map((e) => [e.path, e.sha]));
  let keepReadme = false;

  if (existing.has('README.md')) {
    const readme = await gh('GET', `/repos/${ owner }/${ name }/git/blobs/${ existing.get('README.md') }`);
    const text = readme.status < 300 ? Buffer.from(readme.body.content || '', 'base64').toString('utf8') : '';

    keepReadme = !created && !text.includes(HOOKS_REPO_MARK);
  }

  const { files, hookCount } = hooksRepoFiles(hooks, { rancher });
  const wanted = new Map();
  const upload = [];

  for (const file of files) {
    if (file.path === 'README.md' && keepReadme) {
      continue;
    }
    wanted.set(file.path, true);
    const sha = hash(file.bytes);

    if (existing.get(file.path) !== sha) {
      upload.push(file);
    }
  }
  const remove = [];

  for (const p of existing.keys()) {
    if ((p === 'hooks.json' || p.startsWith('hooks/')) && !wanted.has(p)) {
      remove.push(p);
    }
  }
  remove.sort();

  if (!upload.length && !remove.length) {
    return {
      changed: false, commit: head, repo: cleanRepo, branch, created, hookCount, uploaded: [], removed: [],
    };
  }

  const entries = [];

  for (const file of upload) {
    const blob = await gh('POST', `/repos/${ owner }/${ name }/git/blobs`, {
      content:  file.bytes.toString('base64'),
      encoding: 'base64',
    });

    if (blob.status >= 300) {
      throw hooksRepoGhFailure(`uploading ${ file.path }`, blob);
    }
    entries.push({
      path: file.path, mode: '100644', type: 'blob', sha: blob.body.sha,
    });
  }
  for (const p of remove) {
    entries.push({
      path: p, mode: '100644', type: 'blob', sha: null,
    });
  }

  const newTree = await gh('POST', `/repos/${ owner }/${ name }/git/trees`, { base_tree: baseTree, tree: entries });

  if (newTree.status >= 300) {
    throw hooksRepoGhFailure('writing the tree', newTree);
  }
  const commitMsg = message || `Sync ${ hookCount } Workbench hook${ hookCount === 1 ? '' : 's' }`;
  const newCommit = await gh('POST', `/repos/${ owner }/${ name }/git/commits`, {
    message: commitMsg, tree: newTree.body.sha, parents: [head],
  });

  if (newCommit.status >= 300) {
    throw hooksRepoGhFailure('writing the commit', newCommit);
  }
  const moved = await gh('PATCH', `/repos/${ owner }/${ name }/git/refs/heads/${ encodeURIComponent(branch) }`, { sha: newCommit.body.sha });

  if (moved.status >= 300) {
    throw hooksRepoGhFailure(`moving ${ branch }`, moved);
  }

  return {
    changed:   true,
    commit:    newCommit.body.sha,
    repo:      cleanRepo,
    branch,
    created,
    hookCount,
    uploaded:  upload.map((f) => f.path),
    removed:   remove,
  };
}

async function hooksRepoReadFile(gh, owner, name, filePath, ref) {
  const res = await gh('GET', `/repos/${ owner }/${ name }/contents/${ filePath.split('/').map(encodeURIComponent).join('/') }?ref=${ encodeURIComponent(ref) }`);

  if (res.status === 404) {
    return null;
  }
  if (res.status >= 300) {
    throw hooksRepoGhFailure(`reading ${ filePath }`, res);
  }
  let content = res.body?.content || '';

  if (!content && res.body?.sha) {
    const blob = await gh('GET', `/repos/${ owner }/${ name }/git/blobs/${ res.body.sha }`);

    content = blob.status < 300 ? blob.body?.content || '' : '';
  }

  return Buffer.from(String(content), 'base64').toString('utf8');
}

/** Pull hooks from a GitHub repository containing `hooks.json` and `hooks/*`. */
export async function hooksRepoPull({ gh, repo }) {
  const cleanRepo = hooksRepoNormalize(repo);

  if (!cleanRepo) {
    throw Object.assign(new Error('No hooks repository is configured.'), { status: 400 });
  }
  const [owner, name] = cleanRepo.split('/');
  const info = await gh('GET', `/repos/${ owner }/${ name }`);

  if (info.status === 404) {
    throw Object.assign(new Error(`${ cleanRepo } was not found on GitHub.`), { status: 404 });
  }
  if (info.status >= 300) {
    throw hooksRepoGhFailure('reading the repository', info);
  }
  const branch = info.body.default_branch || 'main';
  const ref = await gh('GET', `/repos/${ owner }/${ name }/git/ref/heads/${ encodeURIComponent(branch) }`);

  if (ref.status >= 300) {
    throw hooksRepoGhFailure(`reading ${ branch }`, ref);
  }
  const commit = ref.body.object.sha;
  const manifestText = await hooksRepoReadFile(gh, owner, name, 'hooks.json', commit);

  if (!manifestText) {
    throw Object.assign(new Error(`${ cleanRepo } has no hooks.json manifest on ${ branch }.`), { status: 404 });
  }
  let manifest;

  try {
    manifest = JSON.parse(manifestText);
  } catch {
    throw Object.assign(new Error(`${ cleanRepo }/hooks.json is not valid JSON.`), { status: 400 });
  }
  const list = Array.isArray(manifest?.hooks) ? manifest.hooks : [];
  const hooks = [];

  for (const entry of list) {
    if (!entry?.id || !entry?.file) {
      continue;
    }
    const source = await hooksRepoReadFile(gh, owner, name, entry.file, commit);

    if (source === null) {
      continue;
    }
    const context = entry.contextFile ? (await hooksRepoReadFile(gh, owner, name, entry.contextFile, commit)) || '' : '';
    const skill = entry.skillFile ? (await hooksRepoReadFile(gh, owner, name, entry.skillFile, commit)) || '' : '';

    hooks.push({
      id:            String(entry.id),
      kind:          String(entry.kind || ''),
      title:         String(entry.title || ''),
      path:          String(entry.path || ''),
      sigil:         String(entry.sigil || ''),
      apiVersion:    Number(entry.apiVersion || 1),
      enabled:       entry.enabled !== false,
      description:   String(entry.description || ''),
      injectContext: String(entry.injectContext || 'auto'),
      source,
      context,
      skill,
    });
  }

  return {
    repo: cleanRepo, branch, commit, hooks,
  };
}
