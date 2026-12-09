// The node_modules every workspace shares by hard links, and the gate a workspace pod rolls through (multi-user
// phase 1, P1.9a; designs/multi-user/phase1-plan.md and phase1-plan-rev1.md, Edit 8). Nothing here is visible yet.
//
// A workspace pod links its node_modules out of a template of the same lockfile, and makes the template from its
// own install when there is none (lte.ts, LTE_SCRIPT): every tree's pod mounts the whole workspaces disk to reach
// `.shared/template`. P1.9b mounts each pod's own tree only, so the pod can no longer reach the template, and asks
// dev-api, which mounts both, to do the linking. In the same move the templates and caches become per person (S7):
// hard links are the same file, so two people's trees linked to one template are one person's write away from each
// other. The ones that were always there are the standing person's, adopted where they are (M3); anybody else's
// are under `.shared/people/<owner>`.
//
// A link (`cp -al`) cannot cross filesystems; dev-api sees the tree and the template on one mount, so it does not
// fail with EXDEV, and falls back to a copy (`cp -a`) if it fails for any reason. It runs as the trees' user (1000),
// so what it makes in a tree is the tree's, and a tree that is a link somewhere else is refused rather than followed.
//
// The roll gate: a workspace whose re-rendered Deployment changes its pod template (P1.9b's mounts, P1.12b's image
// and uid) restarts its pod, and the pod is where a conversation's commands run. So it waits until the workspace is
// idle, at most TREE_LINKS_IDLE_MAX_MS, and never past two things that would break it: a tree whose dev-shell still
// runs setpriv unconditionally (which fails once the pod is not root) waits for its seed layout to be run again, and
// a pod waits for its new image to be on its node.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `treeLinks` or `TREE_LINKS_`.
// The disk, the commands and the cluster are handed in.

/** The directories every tree shares, under the workspaces root's `.shared`. */
export const TREE_LINKS_CACHES = ['yarn', 'npm', 'template', 'cypress', 'playwright'];
/** The trees' user, and the one the shared directories belong to. */
export const TREE_LINKS_UID = 1000;
/** A lockfile's name as the pod computes it: the first twelve hex of its sha1. */
export const TREE_LINKS_HASH = /^[0-9a-f]{12}$/;
/** An owner label as it may name a directory: a label value, never `.` or `..`. */
const TREE_LINKS_OWNER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
/** How long a pod waits for its workspace to be idle before it rolls anyway. */
export const TREE_LINKS_IDLE_MAX_MS = 24 * 60 * 60_000;

/**
 * Where an owner's caches and templates are: `.shared` itself for the standing person and for a workspace nobody
 * owns (M3), `.shared/people/<owner>` for anybody else, and '' for an owner that cannot name a directory.
 */
export function treeLinksRoot(path, root, owner, standing) {
  const name = String(owner || '');

  if (!name || name === String(standing || '')) {
    return path.join(root, '.shared');
  }

  return TREE_LINKS_OWNER.test(name) ? path.join(root, '.shared', 'people', name) : '';
}

/** Makes `.shared` and its caches, owned by the trees' user (rev1, Edit 8: this leaves the pods' root boot step). */
export function treeLinksShared({
  fs, path, root, uid = TREE_LINKS_UID,
}) {
  const shared = path.join(root, '.shared');
  const made = [];
  const failed = [];

  for (const dir of [shared, ...TREE_LINKS_CACHES.map((c) => path.join(shared, c))]) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const st = fs.lstatSync(dir);

      if (!st.isDirectory()) {
        throw new Error('not a directory');
      }
      if (st.uid !== uid || st.gid !== uid) {
        fs.chownSync(dir, uid, uid);
        made.push(dir);
      }
    } catch (e) {
      failed.push({ dir, why: String(e?.code || e?.message || e) });
    }
  }

  return { made, failed };
}

/** Whether a dev-shell only runs setpriv when it is root: every line that names it is the guarded one. */
export function treeLinksDevShellReady(text) {
  if (text === null || text === undefined) {
    return true;
  }

  return !String(text).split('\n').some((line) => /\bsetpriv\b/.test(line) && !line.includes('"$(id -u)" = 0'));
}

/**
 * The links. Handed in: `fs`, `path`, `root` (dev-api's mount of the workspaces disk), `run(argv, { uid })` (a
 * command's `{ code, stderr }`), `owner(workspace)` (its Installation's owner label, '' for none) and `standing()`
 * (the standing person's owner name).
 */
export function treeLinksFor({
  fs, path, root, run, owner, standing, uid = TREE_LINKS_UID,
}) {
  const counts = {
    linked: 0, copied: 0, templates: 0, refused: 0, failed: 0,
  };

  /** Whether anything is at a path, a dangling link included. */
  function there(at) {
    try {
      fs.lstatSync(at);

      return true;
    } catch {
      return false;
    }
  }

  /** A directory of the tree's own, never through a link: its real path, or why not. */
  function own(workspace, ...parts) {
    const real = (at) => {
      try {
        return fs.realpathSync(at);
      } catch {
        return '';
      }
    };
    const at = path.join(real(root), workspace, ...parts);

    return /^[a-z0-9][a-z0-9-]*$/.test(workspace) && real(at) === at && fs.lstatSync(at).isDirectory() ? { at } : { why: `${ parts.join('/') || 'the tree' } is not the tree's own directory` };
  }

  async function copy(from, to) {
    const linked = await run(['cp', '-al', from, to], { uid });

    if (linked.code === 0) {
      return 'linked';
    }
    await run(['rm', '-rf', to], { uid });
    const copied = await run(['cp', '-a', from, to], { uid });

    if (copied.code === 0) {
      return 'copied';
    }
    await run(['rm', '-rf', to], { uid });
    throw new Error(`neither a link nor a copy worked: ${ String(copied.stderr || linked.stderr || '').trim().slice(-200) }`);
  }

  /** The owner's template directory, '' when the owner cannot have one. */
  async function templates(workspace) {
    const home = treeLinksRoot(path, root, await owner(workspace), await standing());

    return home && path.join(home, 'template');
  }

  /** node_modules for a tree from its owner's template of `hash`: `{ state: linked|copied|none|exists|refused }`. */
  async function install(workspace, hash) {
    if (!TREE_LINKS_HASH.test(String(hash || ''))) {
      counts.refused += 1;

      return { state: 'refused', why: 'hash is the first twelve hex of yarn.lock\'s sha1' };
    }
    const tree = own(workspace, 'dashboard');

    if (!tree.at) {
      counts.refused += 1;

      return { state: 'refused', why: tree.why };
    }
    const kept = await templates(workspace);

    if (!kept) {
      counts.refused += 1;

      return { state: 'refused', why: 'its owner cannot name a directory' };
    }
    const from = path.join(kept, hash, 'node_modules');
    const to = path.join(tree.at, 'node_modules');

    if (there(to)) {
      return { state: 'exists' };
    }
    if (!fs.existsSync(from)) {
      return { state: 'none' };
    }
    try {
      const state = await copy(from, to);

      counts[state] += 1;

      return { state };
    } catch (e) {
      counts.failed += 1;

      return { state: 'failed', why: e.message };
    }
  }

  /** The owner's template of `hash` from a tree's own install, when there is none: `{ state: made|exists|none|refused }`. */
  async function template(workspace, hash) {
    if (!TREE_LINKS_HASH.test(String(hash || ''))) {
      counts.refused += 1;

      return { state: 'refused', why: 'hash is the first twelve hex of yarn.lock\'s sha1' };
    }
    const tree = own(workspace, 'dashboard', 'node_modules');

    if (!tree.at && !there(path.join(root, workspace, 'dashboard', 'node_modules'))) {
      return { state: 'none' };
    }
    if (!tree.at) {
      counts.refused += 1;

      return { state: 'refused', why: tree.why };
    }
    const kept = await templates(workspace);

    if (!kept) {
      counts.refused += 1;

      return { state: 'refused', why: 'its owner cannot name a directory' };
    }
    const dir = path.join(kept, hash);

    if (fs.existsSync(dir)) {
      return { state: 'exists' };
    }
    await run(['mkdir', '-p', dir], { uid });
    try {
      await copy(tree.at, path.join(dir, 'node_modules'));
      counts.templates += 1;

      return { state: 'made' };
    } catch (e) {
      await run(['rm', '-rf', dir], { uid });
      counts.failed += 1;

      return { state: 'failed', why: e.message };
    }
  }

  return { install, template, report: () => ({ ...counts }) };
}

/**
 * The roll gate. Handed in: `idle(workspace)` (`{ idle, why }`: no conversation working on it, no dev-shell command in
 * its pod), `devShell(workspace)` (the tree's bin/dev-shell, null when it has none), `relayout(workspace)` (the tree's
 * seed laid out again), `imageReady(workspace, image)` (whether the image is on its pod's node, pulling it there when
 * not) and `now()`.
 *
 * `check(workspace, podTemplate)` answers `{ roll: true }` or `{ roll: false, waiting, why }`, `waiting` being
 * `idle`, `dev-shell` or `image`; the page shows the workspace as waiting to restart, and /system/health lists them.
 */
export function treeLinksGateFor({
  idle, devShell, relayout, imageReady, now = () => Date.now(),
}) {
  const held = new Map();
  const laidOut = new Set();

  function wait(workspace, waiting, why) {
    const since = held.get(workspace)?.since ?? now();

    held.set(workspace, {
      since, waiting, why, at: now(),
    });

    return { roll: false, waiting, why };
  }

  async function check(workspace, podTemplate) {
    const since = held.get(workspace)?.since ?? now();
    const quiet = await Promise.resolve(idle(workspace)).catch((e) => ({ idle: false, why: `could not tell: ${ e?.message || e }` }));

    if (!quiet?.idle && now() - since < TREE_LINKS_IDLE_MAX_MS) {
      return wait(workspace, 'idle', quiet?.why || 'a conversation or a command is working in it');
    }
    if (!treeLinksDevShellReady(await Promise.resolve(devShell(workspace)).catch(() => ''))) {
      if (!laidOut.has(workspace)) {
        laidOut.add(workspace);
        await Promise.resolve(relayout(workspace)).catch(() => {});
      }

      return wait(workspace, 'dev-shell', 'waiting for dev-shell\'s update: its tree still runs setpriv as if it were root');
    }
    const image = (podTemplate?.spec?.containers || []).find((c) => c?.name === 'workspace')?.image || podTemplate?.spec?.containers?.[0]?.image || '';

    if (image && !(await Promise.resolve(imageReady(workspace, image)).catch(() => false))) {
      return wait(workspace, 'image', `waiting for ${ image } to be on its node`);
    }
    held.delete(workspace);
    laidOut.delete(workspace);

    return { roll: true };
  }

  /** The workspaces waiting to restart, by name: since when, for what, and why. */
  function report() {
    return Object.fromEntries([...held].map(([workspace, h]) => [workspace, { since: new Date(h.since).toISOString(), waiting: h.waiting, why: h.why }]));
  }

  return { check, report };
}

// -- The relink (S7): a tree's node_modules linked into somebody else's, made its own ------------------------------
//
// Before P1.9a every tree linked its node_modules out of `.shared/template`, and dedupe-trees.mjs linked identical
// files across every tree, so a tree of one person shares inodes with the standing person's template and trees: a
// write through either is a write to both. P1.9a's per-owner templates apply only to links made from now on; this
// migration makes an existing tree's node_modules its own. A tree of the standing person's, or of nobody's, links into
// what is its own (M3) and is left alone.
//
// Found by the link count alone: a file whose inode the tree holds fewer times than it has links is linked from
// outside the tree. Apply copies node_modules (`cp -a`, new inodes; links inside it stay links to each other), checks
// the copy, and swaps it in. The old directory is kept, moved whole, under `.shared/relink/<workspace>/`, where it
// still shares its inodes with the template and so costs no space, and restore swaps it back. The report names a tree,
// its counts and hashes, never an owner (TREE_LINKS_RELINK; the runner's contract is migrate-p1.mjs's).

/** Where an old node_modules is kept for restore, under the workspaces root. */
const TREE_LINKS_RELINK_KEPT = ['.shared', 'relink'];
/** A workspace's name as a tree's directory. */
const TREE_LINKS_WORKSPACE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Every file under `dir` (no link followed): how many entries, and of the regular files with more than one link, `ino -> [nlink, seen]`. */
function treeLinksScan(fs, path, dir) {
  const inodes = new Map();
  let entries = 0;
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);

      entries += 1;
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const st = fs.lstatSync(full, { bigint: true });

        if (st.nlink > 1n) {
          const key = `${ st.dev }:${ st.ino }`;
          const held = inodes.get(key);

          inodes.set(key, held ? [held[0], held[1] + 1] : [Number(st.nlink), 1]);
        }
      }
    }
  };

  walk(dir);
  const outside = [...inodes].filter(([, [nlink, seen]]) => seen < nlink).map(([key]) => key).sort();

  return { entries, outside };
}

/** A tree's node_modules, its own directory and never through a link, or ''. */
function treeLinksModules(fs, path, root, workspace) {
  if (!TREE_LINKS_WORKSPACE.test(String(workspace || ''))) {
    return '';
  }
  try {
    const top = fs.realpathSync(root);
    const at = path.join(top, workspace, 'dashboard', 'node_modules');

    return fs.realpathSync(at) === at && fs.lstatSync(at).isDirectory() ? at : '';
  } catch {
    return '';
  }
}

/** A plan's item for a tree, or null when it has nothing linked from outside or is the standing person's. */
async function treeLinksRelinkItem(workspace, standing, deps) {
  const owner = String(await deps.owner(workspace) || '');

  if (!owner || owner === standing) {
    return null;
  }
  const modules = treeLinksModules(deps.fs, deps.path, deps.root, workspace);

  if (!modules) {
    return null;
  }
  const { entries, outside } = treeLinksScan(deps.fs, deps.path, modules);

  if (!outside.length) {
    return null;
  }
  const fingerprint = deps.hash(outside.join('\n')).slice(0, 16);

  return {
    id:     workspace,
    workspace,
    owner:  deps.hash(owner).slice(0, 16),
    entries,
    shared: outside.length,
    fingerprint,
    kept:   deps.path.join(...TREE_LINKS_RELINK_KEPT, workspace, fingerprint),
    what:   `${ outside.length } files of ${ workspace }'s node_modules are linked from outside its tree: they are copied, so the tree holds its own; the old directory is kept for restore.`,
  };
}

async function treeLinksRelinkPlan(deps) {
  const top = deps.fs.realpathSync(deps.root);
  const standing = String(await deps.standing() || '');
  const items = [];

  // Without it every owned tree would look like somebody else's, the standing person's included.
  if (!standing) {
    throw new Error('the standing person is not known, so whose trees link into their own cannot be told');
  }
  for (const workspace of deps.fs.readdirSync(top).filter((name) => TREE_LINKS_WORKSPACE.test(name)).sort()) {
    const item = await treeLinksRelinkItem(workspace, standing, deps);

    if (item) {
      items.push(item);
    }
  }

  return {
    items,
    counts: { trees: items.length, shared: items.reduce((n, item) => n + item.shared, 0) },
    notes:  { owners: 'Each owner is the first 16 hex of its sha256. The standing person\'s trees and unowned ones link into their own and are not listed.' },
  };
}

function treeLinksRelinkResult(item, state, why = '') {
  return { id: item.id, state, ...(why ? { why } : {}) };
}

async function treeLinksRelinkApply(item, deps) {
  const { fs, path, run } = deps;
  const uid = deps.uid ?? TREE_LINKS_UID;

  try {
    const modules = treeLinksModules(fs, path, deps.root, item.workspace);

    if (!modules) {
      return treeLinksRelinkResult(item, 'skipped', 'its node_modules is not the tree\'s own directory');
    }
    const owner = String(await deps.owner(item.workspace) || '');

    if (deps.hash(owner).slice(0, 16) !== item.owner) {
      return treeLinksRelinkResult(item, 'skipped', 'its owner changed since the plan');
    }
    const now = treeLinksScan(fs, path, modules);

    if (!now.outside.length) {
      return treeLinksRelinkResult(item, 'already');
    }
    if (deps.idle) {
      const quiet = await Promise.resolve(deps.idle(item.workspace)).catch((e) => ({ idle: false, why: `could not tell: ${ e?.message || e }` }));

      if (!quiet?.idle) {
        return treeLinksRelinkResult(item, 'skipped', `it is not idle: ${ quiet?.why || 'something is working in it' }`);
      }
    }
    const kept = path.join(fs.realpathSync(deps.root), item.kept);

    if (fs.existsSync(kept)) {
      return treeLinksRelinkResult(item, 'skipped', 'a node_modules kept from this plan is already there');
    }
    const copy = path.join(path.dirname(modules), '.node_modules.relink');

    await run(['rm', '-rf', copy], { uid });
    const copied = await run(['cp', '-a', modules, copy], { uid });

    if (copied.code !== 0) {
      await run(['rm', '-rf', copy], { uid });

      return treeLinksRelinkResult(item, 'failed', `the copy failed: ${ String(copied.stderr || '').trim().slice(-200) }`);
    }
    const made = treeLinksScan(fs, path, copy);

    if (made.entries !== now.entries || made.outside.length) {
      await run(['rm', '-rf', copy], { uid });

      return treeLinksRelinkResult(item, 'failed', `the copy holds ${ made.entries } entries of ${ now.entries } and ${ made.outside.length } still linked from outside; nothing was swapped`);
    }
    await run(['mkdir', '-p', path.dirname(kept)], { uid });
    if ((await run(['mv', modules, kept], { uid })).code !== 0) {
      await run(['rm', '-rf', copy], { uid });

      return treeLinksRelinkResult(item, 'failed', 'the old node_modules could not be moved aside; nothing was swapped');
    }
    if ((await run(['mv', copy, modules], { uid })).code !== 0) {
      await run(['mv', kept, modules], { uid });

      return treeLinksRelinkResult(item, 'failed', 'the copy could not be moved in; the old node_modules is back');
    }
    const after = treeLinksScan(fs, path, modules);

    return after.outside.length ? treeLinksRelinkResult(item, 'failed', `${ after.outside.length } files are still linked from outside`) : treeLinksRelinkResult(item, 'applied');
  } catch (e) {
    return treeLinksRelinkResult(item, 'failed', String(e?.message || e).slice(0, 200));
  }
}

async function treeLinksRelinkRestore(item, deps) {
  const { fs, path, run } = deps;
  const uid = deps.uid ?? TREE_LINKS_UID;

  try {
    const kept = path.join(fs.realpathSync(deps.root), item.kept);

    if (!fs.existsSync(kept)) {
      return treeLinksRelinkResult(item, 'nothing', 'its old node_modules was not kept');
    }
    const modules = treeLinksModules(fs, path, deps.root, item.workspace);
    const aside = modules && path.join(path.dirname(modules), '.node_modules.restored');

    if (modules && (await run(['mv', modules, aside], { uid })).code !== 0) {
      return treeLinksRelinkResult(item, 'failed', 'its node_modules could not be moved aside');
    }
    const target = modules || path.join(fs.realpathSync(deps.root), item.workspace, 'dashboard', 'node_modules');

    if ((await run(['mv', kept, target], { uid })).code !== 0) {
      if (aside) {
        await run(['mv', aside, modules], { uid });
      }

      return treeLinksRelinkResult(item, 'failed', 'the kept node_modules could not be moved back');
    }
    if (aside) {
      await run(['rm', '-rf', aside], { uid });
    }

    return treeLinksRelinkResult(item, 'restored');
  } catch (e) {
    return treeLinksRelinkResult(item, 'failed', String(e?.message || e).slice(0, 200));
  }
}

/** `tree-relink` (S7): no tree's node_modules is linked into another person's. */
export const TREE_LINKS_RELINK = {
  name:    'tree-relink',
  title:   'Trees stop sharing node_modules files with other people\'s',
  plan:    treeLinksRelinkPlan,
  apply:   treeLinksRelinkApply,
  restore: treeLinksRelinkRestore,
};
