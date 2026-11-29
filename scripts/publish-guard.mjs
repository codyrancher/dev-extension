#!/usr/bin/env node
// The guard a publish to an https chart site must pass (P2's R1): personal-data-guard.mjs's two rule sets over the
// tree, over every file of the built package, and over every file of each archive about to be published. A chart
// site served over https is one people outside this cluster install from, so nothing built before P1, and nothing
// that names one person, may reach it.
//
//   node scripts/publish-guard.mjs --tree <checkout> --dist <dist-pkg/dev-extension-<v>> --archive <x.tgz> [...]
//                                  [--allow-value <owner/name>]
//
// Each hit is printed as `<where>: <file>:<line>: <rule>`, never the matched text, and any hit exits 1. `--tree`
// runs the repository check with its allowlist, exactly as tests/no-personal-data.test.mjs does. The built output
// and the archives are held to the same rules, with three exceptions, each as narrow as it can be:
//   - the API group constant, which the tree's allowlist excuses in ui-aggregator-api/names.mjs and which every
//     bundle repeats until its migration ships (pkg/dev-extension/CLAUDE.md, The API group): exactly that string is
//     blanked, so anything else in the same rule, the same domain included, still fails;
//   - a file byte for byte the same as one of Rancher's own shell assets (its logos and illustrations, whose SVG
//     path numbers look like addresses): Rancher publishes those, and they are not this repository's;
//   - `--allow-value`, the default skills repository release-site.sh put into the chart (onboarding P4, D1): blanked
//     only on the one chart line that carries it (`dev.rancher.io/default-skills-repo: <it>`), so the same name
//     anywhere else in the bundle, the chart or the tree is still a hit;
//   - publish-guard-allowlist.json: a file (its version written `<v>`), a rule, the exact number of hits allowed and a
//     reason of 20 or more characters. Third-party code bundled from node_modules is what it is for. An entry that
//     allows nothing fails, as the tree's allowlist does, and there may be at most eight.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(HERE, '..', 'pkg', 'dev-extension');
export const PUBLISH_ALLOWLIST_FILE = path.join(HERE, 'publish-guard-allowlist.json');
export const PUBLISH_ALLOWLIST_MAX = 8;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** The hashes of Rancher's own shell assets, from the checkout's node_modules: '' entries when it has none. */
export function publishGuardVendorHashes(root = path.join(HERE, '..')) {
  const assets = path.join(root, 'node_modules', '@rancher', 'shell', 'assets');

  if (!fs.existsSync(assets)) {
    return new Set();
  }

  return new Set(publishGuardFiles(assets).map((f) => sha256(fs.readFileSync(path.join(assets, f)))));
}

/** A built file's name with its version written `<v>`, as the allowlist names it. */
export function publishGuardFileKey(file) {
  return file.replace(/\d+\.\d+\.\d+/g, '<v>');
}

/** Problems with the built-output allowlist itself. */
export function publishAllowlistProblems(entries) {
  if (!Array.isArray(entries)) {
    return ['the publish allowlist is a JSON array'];
  }
  const problems = entries.length > PUBLISH_ALLOWLIST_MAX ? [`the publish allowlist has ${ entries.length } entries; at most ${ PUBLISH_ALLOWLIST_MAX } are allowed`] : [];

  entries.forEach((e, n) => {
    if (!e || typeof e.file !== 'string' || typeof e.rule !== 'string' || !Number.isInteger(e.count) || e.count < 1) {
      problems.push(`publish allowlist entry ${ n + 1 } needs a file, a rule and a count`);
    }
    if (typeof e?.reason !== 'string' || e.reason.trim().length < 20) {
      problems.push(`publish allowlist entry ${ n + 1 } (${ e?.file }) needs a reason of at least 20 characters`);
    }
  });

  return problems;
}

/**
 * The hits the allowlist does not excuse. An entry excuses its file's hits of its rule only when there are exactly
 * `count` of them: one more is a new hit and fails, one fewer means the entry is stale and fails too.
 */
export function publishApplyAllowlist(hits, entries) {
  const problems = publishAllowlistProblems(entries);

  if (problems.length) {
    return { remaining: hits, problems };
  }
  const counts = new Map();

  for (const h of hits) {
    const key = `${ publishGuardFileKey(h.file) }\0${ h.rule }`;

    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const used = new Set();
  const remaining = hits.filter((h) => {
    const key = `${ publishGuardFileKey(h.file) }\0${ h.rule }`;
    const n = entries.findIndex((e) => `${ e.file }\0${ e.rule }` === key && e.count === counts.get(key));

    if (n === -1) {
      return true;
    }
    used.add(n);

    return false;
  });

  entries.forEach((e, n) => {
    if (!used.has(n)) {
      problems.push(`publish allowlist entry ${ n + 1 } (${ e.file }, ${ e.rule }) matches nothing: remove it`);
    }
  });

  return { remaining, problems };
}

/** Every regular file under `dir`, relative to it, sorted. */
export function publishGuardFiles(dir) {
  const out = [];
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);

      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        out.push(path.relative(dir, full));
      }
    }
  };

  walk(dir);

  return out.sort();
}

/** The guard's modules, from the checkout the script is run against (a test passes a scratch copy). */
async function guardOf(pkg = PKG) {
  const guard = await import(pathToFileURL(path.join(pkg, 'tests', 'personal-data-guard.mjs')).href);
  const names = await import(pathToFileURL(path.join(pkg, 'ui-aggregator-api', 'names.mjs')).href);

  return { guard, mask: [names.UI_AGG_GROUP] };
}

/** The chart key whose value `--allow-value` excuses, and the shape that value must have. */
export const PUBLISH_SKILLS_KEY = 'dev.rancher.io/default-skills-repo';
export const PUBLISH_ALLOW_VALUE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/** `text` with `value` blanked on the default skills repository's chart line only, quoted or not; else unchanged. */
export function publishGuardUnline(text, value = '') {
  if (!value || !PUBLISH_ALLOW_VALUE.test(value)) {
    return text;
  }
  const esc = (v) => v.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

  return text.replace(new RegExp(`^(\\s*${ esc(PUBLISH_SKILLS_KEY) }:\\s*)(["']?)${ esc(value) }\\2[ \\t]*$`, 'gm'), '$1');
}

/** The hits in every file under `dir`, as `{ file, line, rule, set, decoded }`, with the built output's one mask. */
export async function publishGuardScanDir(dir, { pkg = PKG, vendor = publishGuardVendorHashes(), allowValue = '' } = {}) {
  const { guard, mask } = await guardOf(pkg);
  const compiled = guard.compileIdentifiers(guard.loadDigests(path.join(pkg, 'tests', 'personal-data-digests.json')));
  const hits = [];

  for (const file of publishGuardFiles(dir)) {
    const buf = fs.readFileSync(path.join(dir, file));

    if (guard.isBinary(buf) || vendor.has(sha256(buf))) {
      continue;
    }
    for (const h of guard.scanText(publishGuardUnline(buf.toString('utf8'), allowValue), { compiled, mask })) {
      hits.push({ file, ...h });
    }
  }

  return hits;
}

/** An archive unpacked into a scratch directory, scanned, and the directory removed. */
export async function publishGuardScanArchive(archive, opts = {}) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-guard-'));

  try {
    execFileSync('tar', ['-xzf', path.resolve(archive), '-C', scratch], { stdio: ['ignore', 'ignore', 'pipe'] });

    return await publishGuardScanDir(scratch, opts);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** The whole check: `{ lines, ok }`, each line naming where, file, line and rule. */
export async function publishGuard({
  tree = '', dist = '', archives = [], pkg = PKG, allowlist = JSON.parse(fs.readFileSync(PUBLISH_ALLOWLIST_FILE, 'utf8')), vendor = publishGuardVendorHashes(), treeAllowlist = null, allowValue = '',
} = {}) {
  const { guard } = await guardOf(pkg);
  const lines = [];
  const say = (where, h) => lines.push(`${ where }: ${ guard.formatHit(h) }`);

  if (tree) {
    // Tracked files and the ones not yet added (a working tree about to be released), never what git ignores.
    const untracked = execFileSync('git', ['-c', 'safe.directory=*', 'ls-files', '-z', '--others', '--exclude-standard'], { cwd: tree, maxBuffer: 64 * 1024 * 1024 })
      .toString('utf8').split('\0').filter(Boolean)
      // The guard's own rules, which match themselves; tracked, it is held to the tree's allowlist like any file.
      .filter((f) => f !== 'pkg/dev-extension/tests/personal-data-guard.mjs');
    const { remaining, problems } = guard.check({
      root:      tree,
      digests:   guard.loadDigests(path.join(pkg, 'tests', 'personal-data-digests.json')),
      allowlist: treeAllowlist || guard.loadAllowlist(path.join(pkg, 'tests', 'personal-data-allowlist.json')),
      files:     [...guard.trackedFiles(tree), ...untracked],
    });

    remaining.forEach((h) => say('tree', h));
    problems.forEach((p) => lines.push(`tree: allowlist: ${ p }`));
  }
  // The built output and the archives, through one allowlist: an archive's files are named as they sit in it, and
  // the plugin archive repeats dist's, so a hit is counted once per place it would be published.
  const built = [];

  if (dist) {
    (await publishGuardScanDir(dist, { pkg, vendor })).forEach((h) => built.push({ ...h, where: 'dist' }));
  }
  for (const archive of archives) {
    (await publishGuardScanArchive(archive, { pkg, vendor, allowValue })).forEach((h) => built.push({ ...h, where: `archive ${ path.basename(archive) }`, file: `${ path.basename(archive).replace(/\d+\.\d+\.\d+/g, '<v>') }:${ h.file }` }));
  }
  if (dist || archives.length) {
    const { remaining, problems } = publishApplyAllowlist(built, allowlist);

    remaining.forEach((h) => say(h.where, h));
    problems.forEach((p) => lines.push(`built: ${ p }`));
  }

  return { lines, ok: lines.length === 0 };
}

async function main(argv) {
  const opts = { archives: [] };

  for (let i = 0; i < argv.length; i++) {
    const [flag, value] = [argv[i], argv[i + 1]];

    if (flag === '--tree') {
      opts.tree = value;
    } else if (flag === '--dist') {
      opts.dist = value;
    } else if (flag === '--archive') {
      opts.archives.push(value);
    } else if (flag === '--allow-value' && PUBLISH_ALLOW_VALUE.test(String(value || ''))) {
      opts.allowValue = value;
    } else {
      console.error(`publish-guard: unknown argument ${ flag }`);

      return 2;
    }
    i++;
  }
  if (!opts.tree && !opts.dist && !opts.archives.length) {
    console.error('usage: publish-guard.mjs --tree <checkout> --dist <dir> --archive <tgz> [...]');

    return 2;
  }
  const { lines, ok } = await publishGuard(opts);

  lines.forEach((l) => console.log(l));
  console.log(ok ? 'publish guard: no hits' : `publish guard: ${ lines.length } hit(s); nothing may be published`);

  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
