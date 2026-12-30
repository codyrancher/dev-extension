// The node_modules every workspace shares by hard links, and the gate a workspace pod rolls through (multi-user
// phase 1, P1.9a; designs/multi-user/phase1-plan.md and phase1-plan-rev1.md, Edit 8). Nothing here is visible yet.
//
// A workspace pod links its node_modules out of a template of the same lockfile, and makes the template from its
// own install when there is none (lte.ts, LTE_SCRIPT): every tree's pod mounts the whole workspaces disk to reach
// `.shared/template`. P1.9b mounts each pod's own tree only, so the pod can no longer reach the template, and asks
// dev-api, which mounts both, to do the linking. In the same move the templates and caches become per person (S7):
// hard links are the same file, so two people's trees linked to one template are one person's write away from each
// other. The ones that were always there are the agent pod's person's (the standing person's in phase 1; since P2.7
// the person whose record names the agent pod, the legacy record before person-adopt), adopted where they are (M3);
// anybody else's are under `.shared/people/<owner>`.
//
// A link (`cp -al`) cannot cross filesystems; dev-api sees the tree and the template on one mount, so it does not
// fail with EXDEV, and falls back to a copy (`cp -a`) if it fails for any reason. It runs as the trees' user (1000),
// so what it makes in a tree is the tree's, and a tree that is a link somewhere else is refused rather than followed.
//
// The roll gate: a workspace whose re-rendered Deployment changes its pod template (P1.9b's mounts, P1.12b's image
// and uid) restarts its pod, and the pod is where a conversation's commands run. So it waits until the workspace is
// idle, at most TREE_LINKS_IDLE_MAX_MS, and never past two things that would break it: a tree whose dev-shell still
// runs setpriv unconditionally (which fails once the pod is not root) waits for its seed layout to be run again, and
// a pod waits for its new image to be on its node. A release changes every workspace's template at once, so no more than
// TREE_LINKS_ROLLS of them restart at a time, and none while the machine is short of room (V108).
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
/** How many pods restart at a time, and how long one that does not come up is still counted. */
export const TREE_LINKS_ROLLS = 2;
export const TREE_LINKS_ROLL_MS = 10 * 60_000;

/**
 * Where an owner's caches and templates are: `.shared` itself for the agent pod's person (`standing`, from the record
 * that names the pod) and for a workspace nobody owns (M3), `.shared/people/<owner>` for anybody else, and '' for an
 * owner that cannot name a directory.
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
 * (the owner name of the person whose record names the agent pod, '' for none).
 */
export function treeLinksFor({
  fs, path, root, run, owner, standing, uid = TREE_LINKS_UID,
}) {
  const counts = {
    linked: 0, copied: 0, templates: 0, refused: 0, failed: 0,
  };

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

  async function copy(from, to, link = true) {
    const linked = link ? await run(['cp', '-al', from, to], { uid }) : { code: 1, stderr: '' };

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

    if (treeLinksThere(fs, to)) {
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

    if (!tree.at && !treeLinksThere(fs, path.join(root, workspace, 'dashboard', 'node_modules'))) {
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
      // A tree holding files linked from outside it (somebody else's template or tree, before tree-relink) is copied:
      // a template linked from it would hand those files on to every tree its owner makes next. Any outside link
      // counts, an owner's own too, since telling whose they are means scanning every tree; a copy costs only space.
      await copy(tree.at, path.join(dir, 'node_modules'), !treeLinksOutside(await treeLinksScan(fs, path, tree.at)).length);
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

/** Whether a Deployment has a pod to restart. */
const treeLinksRuns = (deployment) => !!deployment && deployment.spec?.replicas !== 0;

/** Whether a Deployment's pod is up from a template newer than `generation`, and the one before it is gone. */
function treeLinksRolled({ metadata, spec, status = {} }, generation) {
  const want = spec?.replicas ?? 1;

  return metadata.generation > generation && status.observedGeneration === metadata.generation &&
    status.availableReplicas >= want && status.replicas === status.updatedReplicas;
}

/**
 * The roll gate, for the pod of a workspace (`<ws>`) and for that of a collaborator's commands there (`<ws>/<its
 * Deployment>`). Handed in: `idle(workspace)` (`{ idle, why }`: no conversation working on it, no dev-shell command in
 * its pod), `devShell(workspace)` (the tree's bin/dev-shell, null when it has none), `relayout(workspace)` (the tree's
 * seed laid out again), `imageReady(workspace, image)` (whether the image is on its pod's node, pulling it there when
 * not), `deployment(workspace)` (its Deployment as it is, null when this cluster has none), `level(workspace)` (the
 * guard's word for its node, `ok` when there is room) and `now()`.
 *
 * `check(workspace, podTemplate)` answers `{ roll: true }` or `{ roll: false, waiting, why }`, `waiting` being `room`,
 * `idle`, `dev-shell` or `image`. /system/health lists them. No page shows a workspace as waiting: the roll waits for
 * it to be idle, so there is nothing for its person to do (reviews/phase1-design.md, 3.5).
 */
export function treeLinksGateFor({
  idle, devShell, relayout, imageReady, deployment = async() => null, level = () => 'ok', now = () => Date.now(),
}) {
  const held = new Map();
  const laidOut = new Set();
  /** The pods let go and not seen up again: by workspace, `{ at, generation }`, the generation its Deployment had then. */
  const rolling = new Map();

  /** Since when it waits. The wait for room is counted alone: it is no part of the day after which a busy one restarts. */
  function sinceOf(workspace, room = false) {
    const was = held.get(workspace);

    return was && (was.waiting === 'room') === room ? was.since : now();
  }

  function wait(workspace, waiting, why) {
    held.set(workspace, {
      since: sinceOf(workspace, waiting === 'room'), waiting, why, at: now(),
    });

    return { roll: false, waiting, why };
  }

  /** Forgets each pod that is up again, paused, gone or past its time, and `workspace`'s own, which is asked about anew. */
  async function settle(workspace) {
    for (const [name, { at, generation }] of rolling) {
      const done = await deployment(name).then((is) => !treeLinksRuns(is) || treeLinksRolled(is, generation), () => false);

      if (done || name === workspace || now() - at >= TREE_LINKS_ROLL_MS) {
        rolling.delete(name);
      }
    }
  }

  /** Why no pod may restart now, '' when one may. */
  function short(workspace) {
    const said = level(workspace);

    if (said !== 'ok') {
      return `the machine is ${ said }`;
    }

    return rolling.size < TREE_LINKS_ROLLS ? '' : `${ [...rolling.keys()].join(' and ') } restart first`;
  }

  async function check(workspace, podTemplate) {
    const since = sinceOf(workspace);
    let own;

    try {
      own = await deployment(workspace);
    } catch (e) {
      return wait(workspace, 'room', `could not tell: ${ e?.message || e }`);
    }
    // One that is paused, or on another cluster, starts nothing here: it takes no room.
    const restarts = treeLinksRuns(own);

    if (restarts) {
      await settle(workspace);
      if (short(workspace)) {
        return wait(workspace, 'room', short(workspace));
      }
    }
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
    // Asked again: another may have been let go while this one was looked at.
    if (restarts && short(workspace)) {
      return wait(workspace, 'room', short(workspace));
    }
    held.delete(workspace);
    laidOut.delete(workspace);
    if (restarts) {
      rolling.set(workspace, { at: now(), generation: own.metadata.generation });
    }

    return { roll: true };
  }

  /** The workspaces waiting to restart, by name: since when, for what, and why. */
  function report() {
    return Object.fromEntries([...held].map(([workspace, h]) => [workspace, { since: new Date(h.since).toISOString(), waiting: h.waiting, why: h.why }]));
  }

  return { check, report };
}

/**
 * Every regular file under `dir` with more than one link, no link followed: `dev:ino -> [nlink, seen]`. Asynchronous, so
 * a scan of a hundred thousand files does not hold up dev-api's requests.
 */
async function treeLinksScan(fs, path, dir) {
  const inodes = new Map();
  const walk = async(at) => {
    const list = await fs.promises.readdir(at, { withFileTypes: true });
    const files = [];

    for (const entry of list) {
      if (entry.isDirectory()) {
        await walk(path.join(at, entry.name));
      } else if (entry.isFile()) {
        files.push(path.join(at, entry.name));
      }
    }
    for (const st of await Promise.all(files.map((file) => fs.promises.lstat(file, { bigint: true })))) {
      if (st.nlink > 1n) {
        const key = `${ st.dev }:${ st.ino }`;
        const held = inodes.get(key);

        inodes.set(key, held ? [held[0], held[1] + 1] : [Number(st.nlink), 1]);
      }
    }
  };

  await walk(dir);

  return inodes;
}

/** The inodes of a scan linked from anywhere outside what it scanned. */
function treeLinksOutside(scan) {
  return [...scan].filter(([, [nlink, seen]]) => seen < nlink).map(([key]) => key);
}

/** Whether anything is at a path, a dangling link included. */
function treeLinksThere(fs, at) {
  try {
    fs.lstatSync(at);

    return true;
  } catch {
    return false;
  }
}
