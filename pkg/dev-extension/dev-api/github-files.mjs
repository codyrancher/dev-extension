// Keeping a set of files in a private GitHub repository: the notes' daily backup (strata-backup.mjs) and the hooks
// repository (hooks-repo.mjs) are written by this one, through GitHub's Git Data API, so dev-api needs no git and no
// clone. A repository somebody can read without being let in is never written to.
//
// `gh(method, path, body)` answers `{ status, body }` and `hash(bytes)` a git blob's SHA; both are handed in. Inlined
// into server.mjs by scripts/gen-dev-api.mjs: every top-level name starts with `githubFiles`.

/** The error for a GitHub answer that is not what was asked for: what was being done, and GitHub's own words. */
export function githubFilesFailure(what, answer) {
  const detail = answer?.body?.message || (typeof answer?.body === 'string' ? answer.body : '');

  return Object.assign(new Error(`GitHub: ${ what } answered ${ answer?.status }${ detail ? `: ${ detail }` : '' }`), { status: 502 });
}

/**
 * What has to change in the repository: files whose blob differs from the one there, and files these `owns` that are
 * no longer wanted. `keepReadme` when the README there is somebody else's.
 */
export function githubFilesPlan(files, existing, hash, { owns, keepReadme = false }) {
  const wanted = new Set(files.map((f) => f.path));
  const upload = files
    .filter((file) => !(file.path === 'README.md' && keepReadme))
    .map((file) => ({ ...file, sha: hash(file.bytes) }))
    .filter((file) => existing.get(file.path) !== file.sha);
  const remove = [...existing.keys()].filter((p) => owns(p) && p !== 'README.md' && !wanted.has(p)).sort();

  return { upload, remove };
}

/**
 * Write `files` to `repo` in one commit, making the repository - private, with `description` - when it is not there and
 * is `login`'s own to make. `owns(path)` says which paths are these files' to delete, `mark` is what a README of ours
 * carries, and `refusePublic` ends the refusal of a public repository. Commits only when a file changed.
 */
export async function githubFilesPush({
  files, owns, mark, gh, hash, repo, login, description, refusePublic, message, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const [owner, name] = repo.split('/');
  const at = `/repos/${ owner }/${ name }`;
  const ask = async(what, method, path, body) => {
    const answer = await gh(method, path, body);

    if (answer.status >= 300) {
      throw githubFilesFailure(what, answer);
    }

    return answer.body;
  };
  const there = await gh('GET', at);
  const created = there.status === 404;

  if (created && owner.toLowerCase() !== String(login || '').toLowerCase()) {
    throw Object.assign(new Error(`${ repo } does not exist, and only a repository of ${ login || 'the token\'s own' } can be made here.`), { status: 404 });
  }
  if (!created && there.status >= 300) {
    throw githubFilesFailure('reading the repository', there);
  }
  const info = created ? await ask('making the repository', 'POST', '/user/repos', {
    name, private: true, auto_init: true, description,
  }) : there.body;

  if (!info?.private) {
    throw Object.assign(new Error(`${ repo } is public. ${ refusePublic }`), { status: 409 });
  }
  const branch = info.default_branch || 'main';
  let ref = null;

  // A repository made a moment ago can take a few seconds to have its first commit.
  for (let k = 0; k < 6; k++) {
    ref = await gh('GET', `${ at }/git/ref/heads/${ encodeURIComponent(branch) }`);
    if (ref.status < 300 || !created) {
      break;
    }
    await wait(2000);
  }
  if (ref.status >= 300) {
    throw githubFilesFailure(`reading ${ branch }`, ref);
  }
  const head = ref.body.object.sha;
  const baseTree = (await ask('reading the last commit', 'GET', `${ at }/git/commits/${ head }`)).tree.sha;
  const tree = await ask('reading the tree', 'GET', `${ at }/git/trees/${ baseTree }?recursive=1`);
  // A truncated listing only means more is uploaded than needed: GitHub keeps one copy of a blob.
  const existing = new Map((tree.tree || []).filter((e) => e.type === 'blob').map((e) => [e.path, e.sha]));
  let keepReadme = false;

  if (existing.has('README.md')) {
    const readme = await gh('GET', `${ at }/git/blobs/${ existing.get('README.md') }`);
    const text = readme.status < 300 ? Buffer.from(readme.body.content || '', 'base64').toString('utf8') : '';

    // Ours (it carries the mark), or GitHub's placeholder in a repository made just now, is rewritten; a README
    // somebody else wrote is left alone.
    keepReadme = !created && !text.includes(mark);
  }
  const { upload, remove } = githubFilesPlan(files, existing, hash, { owns, keepReadme });

  if (!upload.length && !remove.length) {
    return {
      changed: false, commit: head, repo, branch, created, uploaded: [], removed: [],
    };
  }
  const entries = [];

  for (const file of upload) {
    const blob = await ask(`uploading ${ file.path }`, 'POST', `${ at }/git/blobs`, { content: file.bytes.toString('base64'), encoding: 'base64' });

    entries.push({
      path: file.path, mode: '100644', type: 'blob', sha: blob.sha,
    });
  }
  for (const path of remove) {
    entries.push({
      path, mode: '100644', type: 'blob', sha: null,
    });
  }
  const newTree = await ask('writing the tree', 'POST', `${ at }/git/trees`, { base_tree: baseTree, tree: entries });
  const commit = await ask('writing the commit', 'POST', `${ at }/git/commits`, { message, tree: newTree.sha, parents: [head] });

  await ask(`moving ${ branch }`, 'PATCH', `${ at }/git/refs/heads/${ encodeURIComponent(branch) }`, { sha: commit.sha });

  return {
    changed: true, commit: commit.sha, repo, branch, created, uploaded: upload.map((f) => f.path), removed: remove,
  };
}
