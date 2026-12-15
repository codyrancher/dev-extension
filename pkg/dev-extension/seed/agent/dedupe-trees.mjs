#!/usr/bin/env node
// Collapse identical files across the workspaces on this node into one inode each.
//
// Every workspace is a checkout of the same repository, so their node_modules are the same
// packages with a few differing versions. The install path already hardlinks a whole
// node_modules out of a template when the lockfile hash matches exactly (apps.ts, lte.ts) - and
// that is the trouble: a lockfile differing by one package shares nothing, and every PR branch
// has its own lockfile. Measured on this node: seven workspaces, three templates, 6.3 GiB of
// node_modules of which five workspaces held a full private copy.
//
// So this is the other half, and it keys on content rather than on a lockfile: files of equal
// size and equal SHA-1 become one inode. It is safe here for the reason the install path's
// comment already gives - nothing patches installed packages in place, and yarn replaces a file
// rather than editing it, so a workspace that installs later breaks its own link and leaves
// everybody else's copy alone.
//
// What it will not touch, because those ARE written in place - and a write through one path of a
// hardlink is a write to every path that holds it:
//   - a checkout's own working files: an editor and an agent's edit tool both write O_TRUNC
//   - anything under a `.cache`, `.vite`, `.turbo` or `.git` directory
//   - `node_modules/.bin` (symlinks, and rewritten by every install)
//   - anything that is not a regular file, or is already the same inode
//
// Run from boot.sh: once a few minutes after start, then daily. It is interruptible - a link is
// one rename-free `link()` call - and re-running it is a no-op.
//
// Only one person's trees share an inode (multi-user phase 1, S7). A hard link is the same file, so a link between
// A's tree and the administrator's is one write away from each other's dependencies, which is what P1.9a's per-owner
// templates and tree-relink take apart. So files are grouped by owner first: a workspace's owner comes from dev-api's
// GET /workspaces; `.shared/people/<owner>/template` is that owner's; `.shared/template` is the standing person's, so
// it joins the trees of DEDUPE_STANDING_OWNER when that is set, or of the one owner whose trees share inodes with it,
// and stays a group of its own when two owners' do. A tree whose owner is not known (dev-api did not answer, or did
// not list it) is a group by itself: it is never linked to anything outside it. And nothing is linked onto an inode
// another group holds, so a link left between two people is never spread to a third tree. DEDUPE_OWNERS_FILE, a JSON
// map of workspace to owner, stands in for dev-api (the tests use it).
//
// Before it grouped by owner it had linked every tree to every other, and tree-relink (P1.9a) takes apart only a
// checkout's node_modules, which the install path links from a template. A tree's `bin` and `.home` are linked by
// nothing but this, so a file there that shares its inode with another known owner's is this script's own old link,
// and it gives that file an inode of its own again (measured on the test site: A's `bin/git-credential-dev`, writable
// by uid 1000, was the admin's two trees' helper too). A tree of an unknown owner is left as it is.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Where the trees are. One filesystem, which is what makes a hardlink possible at all. */
const ROOTS = process.argv.slice(2).length ? process.argv.slice(2) : ['/workspaces'];

/** Below this a link saves nothing worth the inode churn: a block is 4 KiB. */
const MIN_BYTES = 4096;

/*
 * What is never collapsed, and why each one.
 *
 * `.git` - git rewrites an index and a packfile by writing a new one and renaming over the old,
 *   which is safe for a hardlink, but it also keeps a lock file and a reflog it appends to. A
 *   repository is not worth the argument: it is 71 MiB of the ~1 GiB this sweep is after, and
 *   sharing git objects properly is `alternates`, not inode tricks.
 * `.cache`, `.vite`, `.turbo` - build caches, written in place by design.
 * `.bin` - symlinks and shims an install rewrites.
 * `.home/.claude`, `.home/.gemini` - a CLI's state: transcripts, settings and a conversation's
 *   own files, appended to while it runs.
 */
const SKIP_DIRS = new Set([
  '.cache', '.vite', '.turbo', '.git', '.bin', '.yarn-integrity', '.claude', '.gemini', '.npm',
]);

/**
 * The trees worth walking: the ones nothing edits in place.
 *
 * It began as node_modules only, which is where the duplication was assumed to be. Measured
 * afterwards, node_modules was 3.9 GiB of it and the rest was everywhere else - 380 MiB of
 * `bin` across seven workspaces because each carries its own 54 MiB `gh`, and 1.3 GiB of homes
 * carrying their own copies of claude, jq and gh again.
 *
 * It is deliberately NOT the whole workspace. A hardlink is shared by every path that holds it,
 * so a write THROUGH one path is a write to all of them - and the one thing a workspace exists
 * for is somebody editing its checkout. An editor saving a file, or an agent's edit tool, opens
 * it O_TRUNC and writes in place: collapse two branches' identical `Card.vue` and an edit in one
 * workspace silently rewrites the other's checkout and leaves it dirty. So the checkout's own
 * working files are off limits, and what is left is the three kinds of tree nothing writes
 * through: installed packages, the tool binaries, and a home's cached toolchain.
 */
/**
 * tree-relink's kept copies (`.shared/relink/<id>/<copy>`): the old node_modules of a relinked tree, still on the
 * inodes it shared, kept for restore. Never walked: linked to the tree's new copy they would put it back on those
 * inodes, or tie the copy restore puts back to the tree it replaced.
 */
const KEPT = path.join('.shared', 'relink');

function trees(root, owners) {
  const found = [];
  const kept = path.join(root, KEPT);
  const add = (group, ...parts) => {
    const candidate = path.join(...parts);
    const last = parts[parts.length - 1];

    if (candidate === kept || candidate.startsWith(`${ kept }${ path.sep }`)) {
      return;
    }
    if (isDir(candidate)) {
      found.push({ dir: candidate, group, mine: last === 'bin' || last === '.home' });
    }
  };
  const standing = process.env.DEDUPE_STANDING_OWNER ? `owner:${ process.env.DEDUPE_STANDING_OWNER }` : 'standing';

  for (const entry of read(root)) {
    if (entry === '.shared') {
      for (const hash of read(path.join(root, entry, 'template'))) {
        add(standing, root, entry, 'template', hash, 'node_modules');
      }
      for (const owner of read(path.join(root, entry, 'people'))) {
        for (const hash of read(path.join(root, entry, 'people', owner, 'template'))) {
          add(`owner:${ owner }`, root, entry, 'people', owner, 'template', hash, 'node_modules');
        }
      }
      continue;
    }
    // `.artifacts` is somebody's evidence, already hardlinked into place by the capture.
    if (entry.startsWith('.')) {
      continue;
    }

    const workspace = path.join(root, entry);

    if (!isDir(workspace)) {
      continue;
    }
    const group = owners[entry] ? `owner:${ owners[entry] }` : `tree:${ workspace }`;

    // The leased tools and the home's own `.local/bin`: `gh`, `jq`, `claude`, `agy`.
    add(group, workspace, 'bin');
    add(group, workspace, '.home');
    add(group, workspace, 'node_modules');

    // Each checkout beside them contributes its node_modules and nothing else.
    for (const child of read(workspace)) {
      if (child === 'bin' || child === '.home' || child === 'artifacts' || child.startsWith('.')) {
        continue;
      }
      add(group, workspace, child, 'node_modules');
    }
  }

  return found;
}

function read(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Every regular file in a tree, with the facts a dedupe decides on. */
function* files(dir) {
  let entries = [];

  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        yield* files(full);
      }
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }

    try {
      const stat = fs.lstatSync(full);

      if (stat.isFile() && stat.size >= MIN_BYTES) {
        yield {
          path: full, size: stat.size, ino: stat.ino, dev: stat.dev, mode: stat.mode, uid: stat.uid, gid: stat.gid,
        };
      }
    } catch { /* a file that went away mid-walk is not this run's business */ }
  }
}

function sha1(file) {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return '';
  }
}

/**
 * Link `from` to `to`, via a temporary name.
 *
 * `link()` refuses an existing target, so the replacement is link-then-rename: at no point is
 * the path missing, and a crash leaves either the old file or the new link, never a gap. If
 * anything fails the original is untouched - which is the whole safety argument for doing this
 * to somebody's dependencies while they work.
 */
function relink(keep, drop) {
  const temp = `${ drop }.dedupe-${ process.pid }`;

  try {
    fs.linkSync(keep, temp);
    fs.renameSync(temp, drop);

    return true;
  } catch {
    try {
      fs.unlinkSync(temp);
    } catch { /* nothing to clean */ }

    return false;
  }
}

/** Each workspace's owner, `{ <workspace>: <owner> }`; `{}` when it cannot be told, so nothing crosses trees. */
async function owners() {
  try {
    if (process.env.DEDUPE_OWNERS_FILE) {
      return JSON.parse(fs.readFileSync(process.env.DEDUPE_OWNERS_FILE, 'utf8'));
    }
    const api = process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080';
    const answer = await fetch(`${ api }/workspaces`, { signal: AbortSignal.timeout(20_000) });
    const list = answer.ok ? (await answer.json()).workspaces || [] : [];

    return Object.fromEntries(list.filter((w) => w?.name && w?.owner).map((w) => [w.name, w.owner]));
  } catch {
    return {};
  }
}

/**
 * Give `file` an inode of its own, with its bytes, mode and owner, via a temporary name and a rename, so the path is
 * never missing. Its record's `ino` is the new one after. False, and the file untouched, when anything fails.
 */
function unshare(file) {
  const temp = `${ file.path }.unshare-${ process.pid }`;

  try {
    fs.copyFileSync(file.path, temp, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(temp, file.mode & 0o7777);
    try {
      fs.chownSync(temp, file.uid, file.gid);
    } catch { /* not root: the copy is the runner's, which is the trees' user */ }
    fs.renameSync(temp, file.path);
    file.ino = fs.lstatSync(file.path).ino;

    return true;
  } catch {
    try {
      fs.unlinkSync(temp);
    } catch { /* nothing to clean */ }

    return false;
  }
}

async function main() {
  const known = await owners();
  const walked = [];

  for (const root of ROOTS) {
    for (const tree of trees(root, known)) {
      for (const file of files(tree.dir)) {
        walked.push({ file, group: tree.group, mine: tree.mine });
      }
    }
  }
  const inode = (file) => `${ file.dev }:${ file.ino }`;
  const holdersOf = () => {
    const held = new Map();

    for (const { file, group } of walked) {
      (held.get(inode(file)) || held.set(inode(file), new Set()).get(inode(file))).add(group);
    }

    return held;
  };
  let holders = holdersOf();

  // The standing template is the standing person's: with nobody named, it is taken to be theirs when one owner alone
  // shares inodes with it (one person's cluster: every tree is linked from it), and stays a group of its own when two
  // do, so that neither is linked to the other through it.
  const withStanding = new Set();

  for (const groups of holders.values()) {
    if (groups.has('standing')) {
      groups.forEach((g) => g.startsWith('owner:') && withStanding.add(g));
    }
  }
  if (withStanding.size === 1) {
    const [owner] = withStanding;

    walked.forEach((w) => {
      if (w.group === 'standing') {
        w.group = owner;
      }
    });
    holders = holdersOf();
  }

  // The first owner to hold an inode keeps it; every other owner's `bin` and `.home` files on it get their own.
  let unshared = 0;
  const owned = (groups) => [...groups].filter((g) => g.startsWith('owner:'));

  for (const { file, group, mine } of walked) {
    const groups = owned(holders.get(inode(file)) || []);

    if (mine && groups.length > 1 && group.startsWith('owner:') && group !== groups[0] && unshare(file)) {
      unshared++;
    }
  }

  // A file is linked only onto an inode no other group holds. One that another group holds too (a template made by
  // linking a tree that still held somebody else's files, say) is never a keeper, so this never spreads it; a file of
  // the group on it is moved onto a keeper of the group's own when there is one, which takes it apart.
  const alone = (file, group) => {
    const groups = holders.get(inode(file));

    return !groups || (groups.size === 1 && groups.has(group));
  };
  const bySize = new Map();

  for (const w of walked) {
    const key = `${ w.group }\0${ w.file.dev }:${ w.file.size }`;

    (bySize.get(key) || bySize.set(key, []).get(key)).push(w);
  }

  let linked = 0;
  let saved = 0;

  for (const same of bySize.values()) {
    if (same.length < 2) {
      continue;
    }
    const byHash = new Map();

    for (const w of same) {
      const digest = sha1(w.file.path);

      if (digest) {
        (byHash.get(digest) || byHash.set(digest, []).get(digest)).push(w);
      }
    }
    for (const copies of byHash.values()) {
      const keeper = copies.find((w) => alone(w.file, w.group));

      if (!keeper || copies.length < 2) {
        continue;
      }
      for (const { file } of copies) {
        // Already one inode: nothing to do, and linking would be a no-op that costs a rename.
        if (file.ino === keeper.file.ino) {
          continue;
        }
        if (relink(keeper.file.path, file.path)) {
          linked++;
          saved += file.size;
        }
      }
    }
  }

  const mib = (saved / (1024 * 1024)).toFixed(0);

  console.log(`[dedupe] ${ walked.length } files considered (${ Object.keys(known).length } workspaces with a known owner), ${ unshared } unshared from another owner's, ${ linked } linked, ${ mib } MiB reclaimed`);
}

main();
