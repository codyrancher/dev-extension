// A pull request's review document, keyed by its repository (step 14 of the data-model refactor;
// DD-7, CO-5): where it is kept on the disk, how an old one is still found, which repository a
// number-only route means, and one writer at a time for each document.
//
// The document is a directory of small JSON files - comments.json (the findings), replies.json (the
// drafted replies), run.json (how far the review has got) and, since step 14, submit.json (a submit
// in flight and the last one made) - under the artifact store, which nothing deletes but a person.
// Until step 14 it was `.artifacts/pr-<n>/review/`, named by the number alone, so rancher/dashboard
// #222 and rancher/virtual-clusters-ui #222 shared one: the status tick counted one repository's
// findings toward the other's stage, and an agent filed comments into the other's file.
//
// Now a new document is `.artifacts/<owner>__<name>-pr-<n>/review/`. An old one is not moved,
// renamed, copied or deleted: it is read where it is, for the one repository it belongs to, and
// written where it was found. Writing it to the new place instead would leave two copies of one
// review, and a rollback to a release before step 14 would read the old copy and lose every change
// made since; the workspace's staged symlink points at the old file too. So "where it was found"
// holds until the review is done, and the old place simply stops being used for new work.
//
// Which repository an old document belongs to is not in its name, so it is worked out, in this order:
//   1. its run.json says (`repo`, which every run written since step 14 carries);
//   2. a claim written here earlier, from the evidence in 3 (`.review-legacy/pr-<n>.json`);
//   3. its run.json names the workspace the review ran in (`project`), and that workspace is still
//      there to say which repository it works in - recorded as a claim, so the answer outlives the
//      workspace;
//   4. a workspace on the node named for that number (`pr-<n>`, `lte-pr-<n>`), when all of them work
//      in one repository - the workspace the document used to be staged into;
//   5. otherwise rancher/dashboard (the default), which is what every page assumed of it before.
// A claim is only ever written from 3, the document's own word on where it ran; 4 is a guess about a
// workspace that may be newer than the document, so it is not remembered.
//
// Plain JavaScript with its dependencies passed in, so tests run it against a temporary directory.
// Inlined into dev-api's bundle at top level: every name here is `reviewDoc*` or `REVIEW_DOC_*`.

import { identityFromName } from '../workspace-identity.mjs';

/** The files a review document is made of. */
export const REVIEW_DOC_FILES = ['comments.json', 'replies.json', 'run.json', 'submit.json'];

/**
 * A keyed path: `/my-work/pr/{owner}/{name}/{n}` and anything under it. The owner is not all digits,
 * so a number-only path with two more segments (`/my-work/pr/5/ci/7`) is never read as one.
 */
const REVIEW_DOC_KEYED = /^\/my-work\/pr\/(?!\d+\/)([\w.-]+)\/([\w.-]+)\/(\d+)(\/[^?]*)?$/;

/** A repository's two names, neither of them `.` or `..`, which would walk out of a directory or a URL. */
export function reviewDocRepoOk(repo) {
  const m = /^([\w.-]+)\/([\w.-]+)$/.exec(String(repo || ''));

  return !!m && ![m[1], m[2]].some((part) => /^\.\.?$/.test(part));
}

/**
 * A keyed path as the number-only route that serves it and the repository it names, or null for any
 * other path. dev-api serves `/my-work/pr/{owner}/{name}/{n}/<rest>` by its `/my-work/pr/{n}/<rest>`
 * route with the repository taken from the path, so every route under `/my-work/pr/{n}` has its keyed
 * form at once, and the number-only form is the alias.
 */
export function reviewDocKeyed(pathname) {
  const m = REVIEW_DOC_KEYED.exec(String(pathname || ''));

  if (!m || !reviewDocRepoOk(`${ m[1] }/${ m[2] }`)) {
    return null;
  }

  return { repo: `${ m[1] }/${ m[2] }`, number: Number(m[3]), path: `/my-work/pr/${ m[3] }${ m[4] || '' }` };
}

/** `owner/name` as one directory name: GitHub's names are case-blind, and an owner never holds `_`. */
export function reviewDocSlug(repo) {
  return String(repo).toLowerCase().replace('/', '__');
}

/** The hub topic a review document is pushed on: its own GET path. */
export function reviewDocTopic(repo, num) {
  return `/my-work/pr/${ repo }/${ Number(num) }/review`;
}

/** Two names of one repository, as GitHub compares them. */
function reviewDocSameRepo(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}

/**
 * The review documents on one disk.
 *
 * @param {object} deps
 * @param {object} deps.fs node:fs.
 * @param {object} deps.path node:path.
 * @param {() => string} deps.root The acting person's parts of the artifact store (`/dev-workspaces/.artifacts` for the
 *   adopted person; multi-user P2.10), asked each time.
 * @param {(workspace: string) => string} [deps.rootOf] The parts of the person who owns a workspace, '' when that is
 *   not known: a document staged into a workspace is its owner's, whoever reads it.
 * @param {() => string} deps.workspacesRoot Where the workspaces' trees are (`/dev-workspaces`).
 * @param {(name: string) => string} deps.workspaceRepo The repository a workspace on the node works in; '' when it is not there.
 * @param {string} deps.defaultRepo rancher/dashboard.
 * @param {() => number} [deps.now]
 */
export function reviewDocsFor({
  fs, path, root, rootOf = () => '', actorRoot = null, workspacesRoot, workspaceRepo, defaultRepo, workspacesForPr = null, now = () => Date.now(),
}) {
  /** repo#n -> the end of the chain of writes to that document, so they take turns. */
  const turns = new Map();

  function isDir(at) {
    try {
      return fs.statSync(at).isDirectory();
    } catch {
      return false;
    }
  }

  function readJson(file) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * One file written whole: to a temporary name and renamed over the target, so a reader never sees
   * half of it and a symlink to it never points at a file mid-write; owned by the node user, who reads
   * and writes it through the workspace's staged name (best effort: a filesystem may refuse). A file that is there and
   * does not parse, which is what an agent editing it by hand can leave, reads as empty: it is kept beside the new one.
   */
  function writeJson(file, value) {
    const temp = `${ file }.${ process.pid }.tmp`;

    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (readJson(file) === null && fs.existsSync(file) && fs.statSync(file).size) {
      const aside = `${ file }.unreadable-${ now() }`;

      fs.copyFileSync(file, aside);
      console.error(`[dev-api] ${ file } is not JSON: kept as ${ aside } before it is written.`);
    }
    fs.writeFileSync(temp, JSON.stringify(value));
    try {
      fs.chownSync(temp, 1000, 1000);
    } catch { /* not every filesystem allows it; the content still landed */ }
    fs.renameSync(temp, file);
  }

  /**
   * Whether the acting person has their own review root separate from the workspace owner's (F18.3):
   * collaborator B's findings and draft replies live under B's own home and never touch A's pending review.
   */
  function actorOverride(repo, num) {
    if (typeof actorRoot !== 'function') {
      return '';
    }
    const actor = String(actorRoot() || '').trim();

    if (!actor) {
      return '';
    }
    const workspace = workspaceOf(repo, num);
    const ownerRoot = workspace ? String(rootOf(workspace) || '').trim() : '';

    return ownerRoot && actor !== ownerRoot ? actor : '';
  }

  /**
   * Whose parts a document is in: a non-owner collaborator's own review root (F18.3), else the owner's of
   * the workspace it is staged into, else the acting person's.
   */
  function rootFor(repo, num) {
    const other = actorOverride(repo, num);

    if (other) {
      return other;
    }
    const workspace = workspaceOf(repo, num);

    return (workspace && rootOf(workspace)) || root();
  }

  function keyedDir(repo, num) {
    return path.join(rootFor(repo, num), `${ reviewDocSlug(repo) }-pr-${ Number(num) }`, 'review');
  }

  function legacyDir(num) {
    return path.join(root(), `pr-${ Number(num) }`, 'review');
  }

  function claimFile(num) {
    return path.join(root(), '.review-legacy', `pr-${ Number(num) }.json`);
  }

  /**
   * The workspaces that are reviews of this pull request number, whichever repository's: dev-api's own
   * answer from their labels (`workspacesForPr`, step 17), else the trees on the node by what their names
   * say (workspace-identity.mjs, the one name rule), for a caller that has no labels to read.
   */
  function workspacesFor(num) {
    if (workspacesForPr) {
      return workspacesForPr(Number(num));
    }
    try {
      return fs.readdirSync(workspacesRoot()).filter((name) => !name.startsWith('.') && identityFromName(name).pr === Number(num));
    } catch {
      return [];
    }
  }

  /**
   * The repository an old `pr-<n>` document belongs to (see the head of this file), with why; '' and
   * 'none' when there is no old document.
   */
  function legacyOwner(num) {
    const dir = legacyDir(num);

    if (!isDir(dir)) {
      return { repo: '', why: 'none' };
    }
    const run = readJson(path.join(dir, 'run.json'));

    if (reviewDocRepoOk(run?.repo)) {
      return { repo: run.repo, why: 'run' };
    }
    const claim = readJson(claimFile(num));

    if (reviewDocRepoOk(claim?.repo)) {
      return { repo: claim.repo, why: 'claim' };
    }
    const project = typeof run?.project === 'string' ? run.project : '';
    const ran = project && /^[a-z0-9][a-z0-9-]*$/.test(project) ? workspaceRepo(project) : '';

    if (ran) {
      // Remembered, beside the old document and not in it, so the answer stands once the workspace is gone.
      try {
        writeJson(claimFile(num), { repo: ran, from: project, at: new Date(now()).toISOString() });
      } catch { /* the answer is still right now; it is asked again next time */ }

      return { repo: ran, why: 'project' };
    }
    const repos = [...new Set(workspacesFor(num).map((name) => workspaceRepo(name)).filter(Boolean).map((r) => r.toLowerCase()))];

    if (repos.length === 1) {
      return { repo: repos[0], why: 'workspace' };
    }

    return { repo: defaultRepo, why: 'default' };
  }

  /**
   * Where `repo`'s document for `num` is: the keyed directory when it exists; else the old one when it
   * belongs to `repo`; else the keyed directory, which the first write makes. `legacy` says which.
   */
  function home(repo, num) {
    const keyed = keyedDir(repo, num);

    if (isDir(keyed)) {
      return { dir: keyed, legacy: false, found: true };
    }
    // Non-owner collaborator's review document is strictly isolated from the workspace owner's legacy `.artifacts/pr-<n>` (F18.3).
    if (actorOverride(repo, num)) {
      return { dir: keyed, legacy: false, found: false };
    }
    const old = legacyDir(num);

    if (isDir(old) && reviewDocSameRepo(legacyOwner(num).repo, repo)) {
      return { dir: old, legacy: true, found: true };
    }

    return { dir: keyed, legacy: false, found: false };
  }

  function read(repo, num, file) {
    return readJson(path.join(home(repo, num).dir, file));
  }

  /**
   * The workspace this document is staged into: one named for the number that works in `repo`. Before
   * step 14 it was the first one named for the number, whatever its repository.
   */
  function workspaceOf(repo, num) {
    return workspacesFor(num).find((name) => reviewDocSameRepo(workspaceRepo(name) || defaultRepo, repo)) || '';
  }

  /**
   * Write one file of the document where `home` says, and stage it in the workspace as a symlink to
   * that file. The staged name is only ever created or re-pointed when it is our symlink: anything else
   * there (a real file from an older build) is left exactly as it is.
   */
  function write(repo, num, file, value) {
    const at = path.join(home(repo, num).dir, file);
    const workspace = actorOverride(repo, num) ? '' : workspaceOf(repo, num);

    writeJson(at, value);
    if (workspace) {
      const staged = path.join(workspacesRoot(), workspace, 'artifacts', 'review', file);

      try {
        fs.mkdirSync(path.dirname(staged), { recursive: true });
        const already = fs.existsSync(staged) || isLink(staged) ? fs.lstatSync(staged) : null;

        if (!already) {
          fs.symlinkSync(at, staged);
        } else if (already.isSymbolicLink() && fs.readlinkSync(staged) !== at) {
          fs.unlinkSync(staged);
          fs.symlinkSync(at, staged);
        }
      } catch { /* a workspace that cannot be written into is not a reason to lose the write */ }
    }

    return at;
  }

  function isLink(at) {
    try {
      return fs.lstatSync(at).isSymbolicLink();
    } catch {
      return false;
    }
  }

  /**
   * The whole document as its topic carries it. `rev` is the newest change to any of its files, in
   * microseconds, so two writes a millisecond apart are still two revisions; 0 for a document nobody
   * has written. `decorate` dresses each finding for a reader (its attachments found or not).
   */
  function doc(repo, num, decorate = (c) => c) {
    const where = home(repo, num);
    let rev = 0;

    for (const file of REVIEW_DOC_FILES) {
      try {
        rev = Math.max(rev, Math.round(fs.statSync(path.join(where.dir, file)).mtimeMs * 1000));
      } catch { /* not written yet */ }
    }
    const submit = readJson(path.join(where.dir, 'submit.json'));

    return {
      repo,
      number:      Number(num),
      home:        where.found ? (where.legacy ? 'legacy' : 'keyed') : 'none',
      comments:    (readJson(path.join(where.dir, 'comments.json')) || []).map(decorate),
      replyDrafts: readJson(path.join(where.dir, 'replies.json')) || [],
      run:         readJson(path.join(where.dir, 'run.json')),
      submit:      { pending: submit?.pending || null, last: submit?.last || null },
      rev,
    };
  }

  /**
   * Every repository with a review document for `num`: the keyed ones on the disk, the one an old
   * document belongs to, and the repositories of the workspaces named for it. What a number-only
   * route chooses between when nothing else says which.
   */
  function reposWith(num) {
    const found = new Set();
    const tail = `-pr-${ Number(num) }`;

    try {
      for (const name of fs.readdirSync(root())) {
        const slug = name.endsWith(tail) ? name.slice(0, -tail.length) : '';
        const repo = slug.includes('__') ? slug.replace('__', '/') : '';

        if (reviewDocRepoOk(repo) && isDir(path.join(root(), name, 'review'))) {
          found.add(repo.toLowerCase());
        }
      }
    } catch { /* no store yet */ }
    const old = legacyOwner(num);

    if (old.repo) {
      found.add(old.repo.toLowerCase());
    }
    for (const name of workspacesFor(num)) {
      found.add((workspaceRepo(name) || defaultRepo).toLowerCase());
    }

    return [...found].sort();
  }

  /**
   * Run `fn` when every write to this document asked for before it has finished, so a read, change
   * and write of comments.json is never interleaved with another in this process. A failure is the
   * caller's and does not stop the next turn. dev-api makes every write on the lease holder (step 12),
   * so one process's turns are every writer's but an agent editing the staged file by hand.
   */
  function turn(repo, num, fn) {
    const key = `${ rootFor(repo, num) }:${ String(repo).toLowerCase() }#${ Number(num) }`;
    const before = turns.get(key) || Promise.resolve();
    const mine = before.catch(() => {}).then(fn);
    const end = mine.catch(() => {});

    turns.set(key, end);
    end.then(() => {
      if (turns.get(key) === end) {
        turns.delete(key);
      }
    });

    return mine;
  }

  return {
    home, read, write, doc, reposWith, turn, legacyOwner, workspaceOf, keyedDir, legacyDir,
  };
}

/**
 * Which repository a number-only route means, when the path does not say: `asked` (its `?repo=`),
 * then the calling workspace's, then the only repository with a document or a workspace for that
 * number, then rancher/dashboard when it is one of several or there is none. Several others and no
 * default is no answer: `{ repo: '', candidates }`, which the route turns into a 409 naming the
 * keyed paths. `why` says which rule answered, for the log that finds the callers still using these.
 */
export function reviewDocAlias({
  asked, caller, candidates, defaultRepo,
}) {
  if (reviewDocRepoOk(asked)) {
    return { repo: asked, why: 'query' };
  }
  if (caller?.workspace) {
    return { repo: reviewDocRepoOk(caller.repo) ? caller.repo : defaultRepo, why: 'workspace' };
  }
  if (candidates.length === 1) {
    return { repo: candidates[0], why: 'only' };
  }
  if (!candidates.length || candidates.some((r) => reviewDocSameRepo(r, defaultRepo))) {
    return { repo: defaultRepo, why: 'default' };
  }

  return { repo: '', why: 'ambiguous', candidates };
}
