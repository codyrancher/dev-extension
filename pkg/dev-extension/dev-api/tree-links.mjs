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

/**
 * The roll gate. Handed in: `idle(workspace)` (`{ idle, why }`: no conversation working on it, no dev-shell command in
 * its pod), `devShell(workspace)` (the tree's bin/dev-shell, null when it has none), `relayout(workspace)` (the tree's
 * seed laid out again), `imageReady(workspace, image)` (whether the image is on its pod's node, pulling it there when
 * not) and `now()`.
 *
 * `check(workspace, podTemplate)` answers `{ roll: true }` or `{ roll: false, waiting, why }`, `waiting` being
 * `idle`, `dev-shell` or `image`. /system/health lists them. No page shows a workspace as waiting: the roll waits for
 * it to be idle, so there is nothing for its person to do (reviews/phase1-design.md, 3.5).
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

// -- The relink (S7): a person's node_modules that holds somebody else's files, made their own ------------------------
//
// Before P1.9a every tree linked its node_modules out of `.shared/template`, dedupe-trees.mjs linked identical files
// across every tree, and a template of an owner's own could be linked from a tree that held both: so one person's tree
// shares inodes with another's, and with the template their next trees are linked from. A write through either is a
// write to both. P1.9a's per-owner templates apply only to links made from now on; this migration makes the existing
// trees and per-owner templates each their owner's own.
//
// Whose a node_modules is comes from where it is, never from whose record names the agent pod (in phase 1 that depended
// on whose store came first): a tree is its Installation owner's, and `.shared/people/<owner>/template/*` is that owner's.
// `.shared/template/*` and an unowned tree are nobody's by place, so each is taken as the one person's whose
// node_modules share inodes with it, and as nobody's when there are more. A tree or template is listed when it holds an
// inode that a node_modules whose is anybody else's holds as well. Links among one person's own (dedupe makes those on
// purpose) do not count, and neither do links into the kept copies below, which no pod mounts.
//
// Apply copies node_modules (`cp -a`, new inodes; links inside it stay links to each other), checks the copy, and
// swaps it in. The old directory is kept, moved whole, under `.shared/relink/<id>/`, named by the plan's fingerprint
// and the time of the apply so that no apply takes a name another has had, and the apply's result records it; restore
// swaps it back. The report names a tree or template, its counts and hashes, never an owner (TREE_LINKS_RELINK; the
// runner's contract is migrate-p1.mjs's).

/** Where an old node_modules is kept for restore, under the workspaces root. */
const TREE_LINKS_RELINK_KEPT = ['.shared', 'relink'];
/** A kept copy as an item or a result records it: under `.shared/relink`, by a tree's or a template's id. */
const TREE_LINKS_RELINK_KEPT_AT = /^\.shared\/relink\/(?:[a-z0-9][a-z0-9-]*|\.template-[0-9a-f]{16}-[0-9a-f]{12})\/[0-9a-f]{16}(?:-[0-9]+)*$/;
/** A workspace's name as a tree's directory. */
const TREE_LINKS_WORKSPACE = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** One survey per apply run: the runner hands every item of a run the same deps, and scanning every tree per item is slow. */
const TREE_LINKS_RELINK_SURVEYS = new WeakMap();

/**
 * Every file under `dir`, no link followed: how many entries, and of the regular files with more than one link,
 * `dev:ino -> [nlink, seen]`. Asynchronous, so a scan of a hundred thousand files does not hold up dev-api's requests.
 */
async function treeLinksScan(fs, path, dir) {
  const inodes = new Map();
  let entries = 0;
  const walk = async(at) => {
    const list = await fs.promises.readdir(at, { withFileTypes: true });
    const files = [];

    entries += list.length;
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

  return { entries, inodes };
}

/** The inodes of a scan linked from anywhere outside what it scanned. */
function treeLinksOutside(scan) {
  return [...scan.inodes].filter(([, [nlink, seen]]) => seen < nlink).map(([key]) => key);
}

/** A directory under the root that is its own and never reached through a link, or ''. */
function treeLinksOwnDir(fs, path, root, ...parts) {
  try {
    const at = path.join(fs.realpathSync(root), ...parts);

    return fs.realpathSync(at) === at && fs.lstatSync(at).isDirectory() ? at : '';
  } catch {
    return '';
  }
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

/** The names in a directory that match, sorted; none when it is not there. */
async function treeLinksNames(fs, dir, pattern) {
  try {
    return (await fs.promises.readdir(dir)).filter((name) => pattern.test(name)).sort();
  } catch {
    return [];
  }
}

/**
 * Every node_modules a person's links can reach, and whose it is by place ('' for nobody's): `{ id, kind, owner, at,
 * workspace | template }`. The id names it in the report and under `.shared/relink`, an owner only by hash.
 */
async function treeLinksPlaces(deps) {
  const { fs, path } = deps;
  const top = fs.realpathSync(deps.root);
  const people = path.join(top, '.shared', 'people');
  const places = [];

  for (const workspace of await treeLinksNames(fs, top, TREE_LINKS_WORKSPACE)) {
    const at = treeLinksOwnDir(fs, path, top, workspace, 'dashboard', 'node_modules');

    if (at) {
      places.push({
        id: workspace, kind: 'tree', workspace, owner: String(await deps.owner(workspace) || ''), at,
      });
    }
  }
  for (const owner of await treeLinksNames(fs, people, TREE_LINKS_OWNER)) {
    for (const template of await treeLinksNames(fs, path.join(people, owner, 'template'), TREE_LINKS_HASH)) {
      const at = treeLinksOwnDir(fs, path, top, '.shared', 'people', owner, 'template', template, 'node_modules');

      if (at) {
        places.push({
          id: `.template-${ deps.hash(owner).slice(0, 16) }-${ template }`, kind: 'template', template, owner, at,
        });
      }
    }
  }
  for (const template of await treeLinksNames(fs, path.join(top, '.shared', 'template'), TREE_LINKS_HASH)) {
    const at = treeLinksOwnDir(fs, path, top, '.shared', 'template', template, 'node_modules');

    if (at) {
      places.push({
        id: `.template-${ template }`, kind: 'standing', template, owner: '', at,
      });
    }
  }

  return places;
}

/**
 * For each inode the places that hold it, and whose each place is: its owner's, or the one person's it shares with.
 * Whose stays as the survey first found it: a tree copied earlier in an apply run leaves a person's template as the
 * only one sharing the standing template, and judging that template again would keep it linked there for the next
 * tree to share.
 */
function treeLinksHolders(survey) {
  const holders = new Map();

  for (const place of survey.places) {
    for (const key of place.scan.inodes.keys()) {
      (holders.get(key) || holders.set(key, []).get(key)).push(place);
    }
  }
  for (const place of survey.places) {
    const people = new Set();

    if (!place.owner && place.whose === undefined) {
      for (const key of place.scan.inodes.keys()) {
        holders.get(key).forEach((other) => other.owner && people.add(other.owner));
      }
    }
    place.whose = place.owner || (place.whose ?? (people.size === 1 ? [...people][0] : ''));
  }
  survey.holders = holders;

  return survey;
}

/** Every place, scanned. */
async function treeLinksSurvey(deps) {
  const places = await treeLinksPlaces(deps);

  for (const place of places) {
    place.scan = await treeLinksScan(deps.fs, deps.path, place.at);
  }

  return treeLinksHolders({ places });
}

/** The inodes a place holds that a place whose is somebody else's holds as well, sorted. */
function treeLinksForeign(place, survey) {
  return [...place.scan.inodes.keys()].filter((key) => survey.holders.get(key).some((other) => other.whose !== place.whose)).sort();
}

async function treeLinksRelinkPlan(deps) {
  const survey = await treeLinksSurvey(deps);
  const items = [];

  // Nobody's places are not listed: copying one would leave the people linked to it sharing with each other.
  for (const place of survey.places.filter((p) => p.owner)) {
    const foreign = treeLinksForeign(place, survey);

    if (foreign.length) {
      const name = place.kind === 'tree' ? `${ place.workspace }'s node_modules` : `template ${ place.template } of owner ${ deps.hash(place.owner).slice(0, 16) }`;

      items.push({
        id:          place.id,
        kind:        place.kind,
        ...(place.kind === 'tree' ? { workspace: place.workspace } : { template: place.template }),
        owner:       deps.hash(place.owner).slice(0, 16),
        entries:     place.scan.entries,
        shared:      foreign.length,
        fingerprint: deps.hash(foreign.join('\n')).slice(0, 16),
        what:        `${ foreign.length } files of ${ name } are linked into another person's node_modules: they are copied, so it holds its own; the old directory is kept for restore.`,
      });
    }
  }

  return {
    items,
    counts: {
      trees: items.filter((i) => i.kind === 'tree').length, templates: items.filter((i) => i.kind === 'template').length, shared: items.reduce((n, item) => n + item.shared, 0),
    },
    notes: {
      owners: 'Each owner is the first 16 hex of its sha256.',
      whose:  'A tree is its Installation owner\'s and .shared/people/<owner>/template/* is that owner\'s. .shared/template/* and an unowned tree are the one person\'s whose node_modules share inodes with them, and nobody\'s when there are more: they are not listed. Links among one person\'s own node_modules are not counted.',
    },
  };
}

function treeLinksRelinkResult(item, state, why = '', more = {}) {
  return {
    id: item.id, state, ...(why ? { why } : {}), ...more,
  };
}

async function treeLinksRelinkApply(item, deps) {
  const { fs, path, run } = deps;
  const uid = deps.uid ?? TREE_LINKS_UID;

  try {
    if (!TREE_LINKS_RELINK_SURVEYS.has(deps)) {
      TREE_LINKS_RELINK_SURVEYS.set(deps, treeLinksSurvey(deps));
    }
    const survey = await TREE_LINKS_RELINK_SURVEYS.get(deps);
    const top = fs.realpathSync(deps.root);
    const place = survey.places.find((p) => p.id === item.id && p.kind === (item.kind || 'tree'));

    if (!place || !treeLinksOwnDir(fs, path, top, path.relative(top, place.at))) {
      return treeLinksRelinkResult(item, 'skipped', 'its node_modules is not there as its own directory');
    }
    if (place.kind === 'tree') {
      place.owner = String(await deps.owner(place.workspace) || '');
    }
    if (deps.hash(place.owner).slice(0, 16) !== item.owner) {
      return treeLinksRelinkResult(item, 'skipped', 'its owner changed since the plan');
    }
    // This one as it is now; the others as the run found them, and as it left the ones it already copied.
    place.scan = await treeLinksScan(fs, path, place.at);
    treeLinksHolders(survey);
    if (!treeLinksForeign(place, survey).length) {
      return treeLinksRelinkResult(item, 'already');
    }
    if (place.kind === 'tree' && deps.idle) {
      const quiet = await Promise.resolve(deps.idle(place.workspace)).catch((e) => ({ idle: false, why: `could not tell: ${ e?.message || e }` }));

      if (!quiet?.idle) {
        return treeLinksRelinkResult(item, 'skipped', `it is not idle: ${ quiet?.why || 'something is working in it' }`);
      }
    }
    const modules = place.at;
    const copy = path.join(path.dirname(modules), '.node_modules.relink');

    await run(['rm', '-rf', copy], { uid });
    const copied = await run(['cp', '-a', modules, copy], { uid });

    if (copied.code !== 0) {
      await run(['rm', '-rf', copy], { uid });

      return treeLinksRelinkResult(item, 'failed', `the copy failed: ${ String(copied.stderr || '').trim().slice(-200) }`);
    }
    const made = await treeLinksScan(fs, path, copy);
    const outside = treeLinksOutside(made).length;

    if (made.entries !== place.scan.entries || outside) {
      await run(['rm', '-rf', copy], { uid });

      return treeLinksRelinkResult(item, 'failed', `the copy holds ${ made.entries } entries of ${ place.scan.entries } and ${ outside } still linked from outside; nothing was swapped`);
    }
    // Named by the time as well as the fingerprint: a later plan can have the same fingerprint (a tree linked back to
    // the inodes a kept copy holds), and a name a restore has emptied is still one an applied result recorded.
    const name = `${ item.fingerprint }-${ new Date(deps.now?.() ?? Date.now()).toISOString().replace(/[^0-9]/g, '') }`;
    let kept = path.join(...TREE_LINKS_RELINK_KEPT, item.id, name);

    for (let n = 2; treeLinksThere(fs, path.join(top, kept)); n += 1) {
      kept = path.join(...TREE_LINKS_RELINK_KEPT, item.id, `${ name }-${ n }`);
    }
    await run(['mkdir', '-p', path.dirname(path.join(top, kept))], { uid });
    if ((await run(['mv', modules, path.join(top, kept)], { uid })).code !== 0) {
      await run(['rm', '-rf', copy], { uid });

      return treeLinksRelinkResult(item, 'failed', 'the old node_modules could not be moved aside; nothing was swapped');
    }
    if ((await run(['mv', copy, modules], { uid })).code !== 0) {
      await run(['mv', path.join(top, kept), modules], { uid });

      return treeLinksRelinkResult(item, 'failed', 'the copy could not be moved in; the old node_modules is back');
    }
    place.scan = await treeLinksScan(fs, path, modules);
    treeLinksHolders(survey);
    const left = treeLinksForeign(place, survey).length;

    return left ? treeLinksRelinkResult(item, 'failed', `${ left } files are still linked into another person's`, { kept }) : treeLinksRelinkResult(item, 'applied', '', { kept });
  } catch (e) {
    return treeLinksRelinkResult(item, 'failed', String(e?.message || e).slice(0, 200));
  }
}

/** Where an item's node_modules belongs, whether or not it is there: a tree's, or the template of the owner it hashes. */
async function treeLinksRelinkTarget(item, deps) {
  const { fs, path } = deps;
  const top = fs.realpathSync(deps.root);

  if ((item.kind || 'tree') === 'tree') {
    return TREE_LINKS_WORKSPACE.test(String(item.workspace || '')) && treeLinksOwnDir(fs, path, top, item.workspace, 'dashboard') ? path.join(top, item.workspace, 'dashboard', 'node_modules') : '';
  }
  const people = path.join(top, '.shared', 'people');
  const owner = (await treeLinksNames(fs, people, TREE_LINKS_OWNER)).find((name) => deps.hash(name).slice(0, 16) === item.owner);
  const dir = owner && TREE_LINKS_HASH.test(String(item.template || '')) && treeLinksOwnDir(fs, path, top, '.shared', 'people', owner, 'template', item.template);

  return dir ? path.join(dir, 'node_modules') : '';
}

async function treeLinksRelinkRestore(item, deps, applied) {
  const { fs, path, run } = deps;
  const uid = deps.uid ?? TREE_LINKS_UID;

  try {
    // A report from before the apply named its kept copy carries it in the item.
    const at = String(applied?.kept || item.kept || '');
    const top = fs.realpathSync(deps.root);
    const kept = TREE_LINKS_RELINK_KEPT_AT.test(at) && treeLinksOwnDir(fs, path, top, at);

    if (!kept) {
      return treeLinksRelinkResult(item, 'nothing', 'its old node_modules was not kept');
    }
    const target = await treeLinksRelinkTarget(item, deps);

    if (!target) {
      return treeLinksRelinkResult(item, 'failed', 'where its node_modules belongs is gone');
    }
    const modules = treeLinksOwnDir(fs, path, top, path.relative(top, target));

    // A link in its place is never moved onto: the kept copy would land wherever it points.
    if (!modules && treeLinksThere(fs, target)) {
      return treeLinksRelinkResult(item, 'failed', 'its node_modules is not its own directory');
    }
    const aside = modules && path.join(path.dirname(modules), '.node_modules.restored');

    if (modules && (await run(['mv', modules, aside], { uid })).code !== 0) {
      return treeLinksRelinkResult(item, 'failed', 'its node_modules could not be moved aside');
    }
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

/** `tree-relink` (S7): no tree's or template's node_modules is linked into another person's. */
export const TREE_LINKS_RELINK = {
  name:    'tree-relink',
  label:   'Each workspace gets its own copy of the packages it shared',
  count:   (report) => ({ trees: (report?.items || []).length }),
  title:   'Trees and templates stop sharing node_modules files with other people\'s',
  plan:    treeLinksRelinkPlan,
  apply:   treeLinksRelinkApply,
  restore: treeLinksRelinkRestore,
};
