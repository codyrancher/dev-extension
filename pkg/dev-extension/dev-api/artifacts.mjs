// The files agents leave for a person to look at: a workspace's `artifacts` (recordings, screenshots, logs, reports),
// the kept sets of workspaces that are gone, and the evidence a review's comment names. Listed and served by
// GET /workspace/{name}/media, uploaded with a review, and attached to a Jira bug.
//
// A tree is its workspace's to write, and dev-api can read far more than one: every other tree, every person's home,
// its own token. So nothing here is followed out of its tree. A link that leads anywhere else is no file, and a file is
// read only when what was opened is what was checked, since a tree can change between the two. A person's home is its
// agent pod's in the same way: artifactFs is the node:fs the rest of dev-api reads and writes one with.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `artifact` or `ARTIFACT_`.

import fsArtifacts from 'node:fs';
import pathArtifacts from 'node:path';

const ARTIFACT_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.webm': 'video/webm', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  '.log': 'text/plain', '.txt': 'text/plain', '.json': 'application/json', '.md': 'text/markdown',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.pdf': 'application/pdf', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.mkv': 'video/x-matroska',
};

// Source and prose an agent leaves beside its recordings: the script that drove the browser, a PR body, a patch. Plain
// text whatever they are: an `.html` from this tree opened in a tab is on the dashboard's own origin, and must be read
// there, not run.
for (const ext of ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.vue', '.css', '.scss', '.html', '.htm', '.xml',
  '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.env', '.sh', '.bash', '.zsh', '.py', '.go', '.rb', '.rs', '.java', '.sql',
  '.diff', '.patch', '.csv', '.tsv', '.out', '.err', '.map', '.lock', '.markdown', '.mdx', '.har', '.ndjson', '.jsonl']) {
  ARTIFACT_TYPES[ext] = 'text/plain';
}

/** What `?media=1` lists: what the review panel can show. */
const ARTIFACT_MEDIA = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.webm', '.mp4', '.mov']);
/** The most files the flat list answers with: the newest. */
const ARTIFACT_LIST_MAX = 300;
/** How many files one walk of a tree will stat before it says the rest is uncounted. */
export const ARTIFACT_WALK_MAX = 20_000;
const ARTIFACT_NAME = /^[a-z0-9][a-z0-9-]*$/;

export function artifactExt(name) {
  const dot = name.lastIndexOf('.');

  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

/** `image`, `video` or `file`: how a comment embeds it. */
export function artifactKind(name) {
  return /^(image|video)\//.exec(ARTIFACT_TYPES[artifactExt(name)] || '')?.[1] || 'file';
}

/** The headers a file is served with. An SVG can carry a script, so one opened in a tab runs in no origin. */
export function artifactHeaders(file) {
  const type = ARTIFACT_TYPES[artifactExt(file)] || 'application/octet-stream';

  return {
    'content-type':                /^text\/|json$/.test(type) ? `${ type }; charset=utf-8` : type,
    'access-control-allow-origin': '*',
    'cache-control':               'private, max-age=60',
    'x-content-type-options':      'nosniff',
    ...(type === 'image/svg+xml' ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" } : {}),
  };
}

/** `at` with every link in it followed, or '' when it is not there or leads out of `top`, a real path ('' for anywhere). */
export function artifactInside(top, at) {
  try {
    const real = fsArtifacts.realpathSync(at);

    return real === top || real.startsWith(`${ top }/`) ? real : '';
  } catch {
    return '';
  }
}

/**
 * A file artifactTreesFor answered, opened: its descriptor, the caller's to close. Throws when its path has come to lead
 * somewhere else since, by a directory of it swapped for a link.
 */
export function artifactOpen(file) {
  // Not blocking, since a pipe put in its place would hold this whole process until somebody wrote to it.
  const fd = fsArtifacts.openSync(file, fsArtifacts.constants.O_RDONLY | fsArtifacts.constants.O_NONBLOCK);

  if (fsArtifacts.readlinkSync(`/proc/self/fd/${ fd }`) !== file) {
    fsArtifacts.closeSync(fd);
    throw Object.assign(new Error(`${ pathArtifacts.basename(file) } is no longer the file it was.`), { status: 404 });
  }

  return fd;
}

/** The last `max` bytes of such a file, or all of it. */
export function artifactRead(file, max = Infinity) {
  const fd = artifactOpen(file);

  try {
    const { size } = fsArtifacts.fstatSync(fd);
    const bytes = Buffer.alloc(Math.min(size, max));

    return bytes.subarray(0, fsArtifacts.readSync(fd, bytes, 0, bytes.length, size - bytes.length));
  } finally {
    fsArtifacts.closeSync(fd);
  }
}

/** The calls of node:fs that follow a link in place of the file they are given, and those that act on the link itself. */
const ARTIFACT_FS_FOLLOWS = ['appendFileSync', 'chownSync', 'copyFileSync', 'existsSync', 'mkdirSync', 'openSync', 'readdirSync', 'readFileSync', 'statSync', 'writeFileSync'];
const ARTIFACT_FS_ITSELF = ['lstatSync', 'renameSync', 'rmSync', 'unlinkSync'];

/**
 * node:fs for a service that keeps files in every person's home, `<homes>/<person>/...`. A home is its own pod's to
 * write while this process is root with everybody's files, so a link in the way of a path there is refused with a 403,
 * whatever it leads to: nothing of dev-api's own is a link. A path anywhere else is node:fs's as it is.
 */
export function artifactFs(homes) {
  const inHome = (file) => typeof file === 'string' && file.startsWith(`${ homes }/`);
  /** `file` once nothing in it, but for its last part when `itself`, is a link. What is not there yet cannot be one. */
  const held = (file, itself = false) => {
    if (!inHome(file)) {
      return file;
    }
    const full = pathArtifacts.resolve(file);
    let at = itself ? pathArtifacts.dirname(full) : full;

    while (inHome(at) && !fsArtifacts.lstatSync(at, { throwIfNoEntry: false })) {
      at = pathArtifacts.dirname(at);
    }
    if (at !== homes && artifactInside(homes, at) !== at) {
      throw Object.assign(new Error(`${ pathArtifacts.basename(full) } is reached through a link, which is not followed here.`), { status: 403 });
    }

    return full;
  };
  const io = { ...fsArtifacts };

  for (const name of [...ARTIFACT_FS_FOLLOWS, ...ARTIFACT_FS_ITSELF]) {
    const itself = ARTIFACT_FS_ITSELF.includes(name);
    const paths = ['copyFileSync', 'renameSync'].includes(name) ? 2 : 1;

    io[name] = (...given) => fsArtifacts[name](...given.map((arg, i) => (i < paths ? held(arg, itself) : arg)));
  }
  io.existsSync = (file) => {
    try {
      return fsArtifacts.existsSync(held(file));
    } catch {
      return false;
    }
  };
  // What is read is what was checked, though the home changes in between: see artifactOpen.
  io.openSync = (file, flags = 'r', ...rest) => (inHome(file) && flags === 'r' ? artifactOpen(held(file)) : fsArtifacts.openSync(held(file), flags, ...rest));
  io.readFileSync = (file, options) => {
    if (!inHome(file)) {
      return fsArtifacts.readFileSync(file, options);
    }
    const encoding = typeof options === 'string' ? options : options?.encoding;
    const bytes = artifactRead(held(file));

    return encoding ? bytes.toString(encoding) : bytes;
  };
  io.promises = {
    ...fsArtifacts.promises,
    access: async(file, mode) => fsArtifacts.promises.access(held(file), mode),
    rm:     async(file, options) => fsArtifacts.promises.rm(held(file, true), options),
  };

  return io;
}

/**
 * The trees under `root`, the workspaces' directory. A tree is named by its workspace, or `set:<name>` for the artifacts
 * kept from one that is gone (housekeeping.mjs, captureArtifacts); on the wire that is a path segment,
 * `/workspace/set/<name>/media`, since a client escapes a colon and `url.pathname` does not decode it.
 */
export function artifactTreesFor({ root, now = () => Date.now() }) {
  /** `ws:per` -> { at, value }: every open workspace page asks for the groups once a minute; kept a few seconds. */
  const grouped = new Map();

  const treeAt = (name) => pathArtifacts.join(root, name);

  /** Whether `real`, somewhere in `top`, has a hidden part there, which is where a tree keeps its tokens. */
  const hidden = (top, real) => real.slice(top.length).split('/').some((part) => part.startsWith('.'));

  /** A tree's artifacts as `{ top, at }`, both real: the tree nothing may lead out of, and the directory. null for none. */
  function tree(name) {
    const kept = /^set:(.+)$/.exec(String(name || ''))?.[1];

    if (!ARTIFACT_NAME.test(kept || name)) {
      return null;
    }
    const top = artifactInside('', treeAt(kept ? `.artifacts/${ kept }` : name));
    const at = top && artifactInside(top, kept ? top : `${ top }/artifacts`);

    return at && !hidden(top, at) ? { top, at } : null;
  }

  /**
   * Every regular file under a tree's artifacts, or under its directory `rel`, as `{ path, name, type, size, mtimeMs }`
   * with `path` from the artifacts. `deep` false keeps to the directory's own files. No link is followed. Answers whether
   * it stopped short.
   */
  function walk({ at }, rel, deep, each) {
    let seen = 0;
    const into = (dir, under) => {
      let entries = [];

      try {
        entries = fsArtifacts.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (seen >= ARTIFACT_WALK_MAX) {
          return;
        }
        const abs = pathArtifacts.join(dir, entry.name);
        const file = under ? `${ under }/${ entry.name }` : entry.name;

        if (entry.isDirectory()) {
          if (deep) {
            into(abs, file);
          }
        } else if (entry.isFile()) {
          let stat;

          try {
            stat = fsArtifacts.lstatSync(abs);
          } catch {
            continue; // raced deletion
          }
          seen++;
          each({
            path: file, name: entry.name, type: ARTIFACT_TYPES[artifactExt(entry.name)] || 'application/octet-stream', size: stat.size, mtimeMs: stat.mtimeMs,
          });
        }
      }
    };

    into(rel ? `${ at }/${ rel }` : at, rel);

    return seen >= ARTIFACT_WALK_MAX;
  }

  const newest = (files) => files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));

  /** The newest files of a tree, or of those the review panel can show. */
  function list(name, mediaOnly = false) {
    const of = tree(name);
    const files = [];

    if (of) {
      walk(of, '', true, (file) => (!mediaOnly || ARTIFACT_MEDIA.has(artifactExt(file.name))) && files.push(file));
    }

    return newest(files).slice(0, ARTIFACT_LIST_MAX);
  }

  /**
   * A tree as the directory it is: one group per top-level directory, and one for the files loose beside them (`dir:
   * ''`). Each says how many files it holds, how large they are together and when the newest was written, and carries its
   * newest `per` files: enough to draw it, without a recording's six thousand frames costing a megabyte of JSON on every
   * poll. The rest of a group is read a page at a time (page).
   */
  function groups(name, per = 12) {
    const of = tree(name);

    if (!of) {
      return { groups: [], total: 0, truncated: false };
    }
    const key = `${ name }:${ per }`;
    const hit = grouped.get(key);

    if (hit && now() - hit.at < 5000) {
      return hit.value;
    }
    const byDir = new Map();
    const truncated = walk(of, '', true, (file) => {
      const slash = file.path.indexOf('/');
      const dir = slash === -1 ? '' : file.path.slice(0, slash);
      let group = byDir.get(dir);

      if (!group) {
        group = {
          dir, count: 0, size: 0, mtimeMs: 0, files: [],
        };
        byDir.set(dir, group);
      }
      group.count++;
      group.size += file.size;
      group.mtimeMs = Math.max(group.mtimeMs, file.mtimeMs);
      group.files.push(file);
      // Only the newest are kept, trimmed as the walk goes, so a directory of frames is never held whole.
      if (group.files.length > per * 8) {
        group.files = newest(group.files).slice(0, per);
      }
    });
    const all = [...byDir.values()].map((g) => ({ ...g, files: newest(g.files).slice(0, per) })).sort((a, b) => b.mtimeMs - a.mtimeMs);
    const value = { groups: all, total: all.reduce((n, g) => n + g.count, 0), truncated };

    grouped.set(key, { at: now(), value });
    if (grouped.size > 200) {
      grouped.delete(grouped.keys().next().value);
    }

    return value;
  }

  /** One group's files, newest first, a page at a time. `dir` is a top-level directory, or '' for the loose files. */
  function page(name, dir, offset = 0, limit = 48) {
    const of = tree(name);

    if (!of || dir.includes('/') || dir === '.' || dir === '..' || (dir && artifactInside(of.at, `${ of.at }/${ dir }`) !== `${ of.at }/${ dir }`)) {
      return { files: [], count: 0 };
    }
    const files = [];

    walk(of, dir, !!dir, (file) => files.push(file));

    return { files: newest(files).slice(offset, offset + limit), count: files.length };
  }

  /** `at` as the real path of a file inside `top`, or ''. */
  function fileIn(top, at) {
    const real = top && artifactInside(top, at);

    return real && fsArtifacts.statSync(real, { throwIfNoEntry: false })?.isFile() ? real : '';
  }

  /**
   * One artifact by its path in the listing, whatever its type: its real path, for artifactOpen, or ''. The path stays
   * in the artifacts, the only part of a tree its viewers are shown; a link there may lead to a file elsewhere in the
   * tree, which somebody who works in it chose to show, but never to a hidden one.
   */
  function file(name, rel) {
    const of = tree(name);
    const asked = of && pathArtifacts.resolve(of.at, String(rel || ''));
    const real = asked && asked.startsWith(`${ of.at }/`) ? fileIn(of.top, asked) : '';

    return real.startsWith(`${ of?.at }/`) || (real && !hidden(of.top, real)) ? real : '';
  }

  /**
   * The file a path an agent wrote names: `/workspaces/<name>/artifacts/x.webm`, the old `/workspace/artifacts/x.webm`, or
   * relative to either. `names` are the workspaces it may be in, the likeliest first, and `home` an agent pod's own
   * directory, looked in last. One that names its workspace is looked for there alone, since every review has an
   * `artifacts/review/before.png`; and none has a hidden part, where a tree keeps its tokens.
   */
  function evidence(given, { names, home = '' }) {
    const [, named = '', rel = ''] = /^\/?(?:workspaces\/([^/]+)\/|workspace\/)?\/*(.*)$/s.exec(String(given || '')) || [];

    if (!rel || rel.split('/').some((part) => part.startsWith('.') && part !== '.')) {
      return '';
    }
    const at = named ? names.filter((name) => name === named) : names;

    for (const dir of [...at.map(treeAt), ...(home && !named ? [home] : [])]) {
      const top = artifactInside('', dir);
      const found = fileIn(top, pathArtifacts.join(dir, rel));

      if (found && !hidden(top, found)) {
        return found;
      }
    }

    return '';
  }

  /** The directory `share/<name>` of a workspace's tree, where a build it serves is, or ''. */
  function share(workspace, name) {
    const top = artifactInside('', treeAt(workspace));

    return top && artifactInside(top, `${ top }/share/${ name }`);
  }

  /** The status buildShare (workspace-tools.ts) keeps beside such a build, as its words: none for no status of this tree's own. */
  function shareStatus(workspace, name) {
    const status = fileIn(artifactInside('', treeAt(workspace)), pathArtifacts.join(treeAt(workspace), '.share', `${ name }.status`));

    return status ? artifactRead(status, 4096).toString('utf8').trim().split(/\s+/) : [];
  }

  return {
    list, groups, page, file, evidence, share, shareStatus,
  };
}
