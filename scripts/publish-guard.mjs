#!/usr/bin/env node
// The guard a publish to an https chart site must pass (P2's R1): personal-data-guard.mjs's two rule sets over the
// tree, over every file of the built package, and over every file of each archive about to be published. A chart
// site served over https is one people outside this cluster install from, so nothing built before P1, and nothing
// that names one person, may reach it.
//
//   node scripts/publish-guard.mjs --tree <checkout> --dist <dist-pkg/dev-extension-<v>> --archive <x.tgz> [...]
//                                  [--allow-value <owner/name>] [--allow-image ghcr.io/<owner>/dev-workspace]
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
//   - `--allow-image`, the workspace image's package, `ghcr.io/<owner>/dev-workspace` (promote-release.mjs gives the
//     public repository's owner's, by dev-api/release-runner.mjs's releaseRunnerImageRepo): the release Job writes
//     the image the image Job published into the bundle by digest (WORKSPACE_IMAGE_RELEASED), under the login that
//     owns the package. Blanked in the built package only, and only as that package by digest
//     (`<it>@sha256:<64 hex>`, not inside a longer name or address), so another owner's, a tag, or the login
//     anywhere else is still a hit;
//   - publish-guard-allowlist.json: a file (its version written `<v>`), a rule, the exact number of hits allowed and a
//     reason of 20 or more characters. Third-party code bundled from node_modules is what it is for. An entry that
//     allows nothing fails, as the tree's allowlist does, and there may be at most eight;
//   - `--allow-site`, the public site's own address (B1, 2026-12-01), given once for the catalog and once for the plugin
//     site: a chart Rancher installs from GitHub names the repository it lives in, which is under its owner's login.
//     Exactly those addresses, as whole URLs (each base and, for raw.githubusercontent.com, the repository's github.com
//     page), are blanked in the chart archives and the site's index, never in the tree or the built package, so the
//     login anywhere else is still a hit.
//
//   node scripts/publish-guard.mjs --site <catalog> --base <https site> --plugin-site <bundles> --plugin-base <https site>
//                                  [--legacy-plugin-base <https site>] [--allow-site <url> ...] [--allow-value <o/n>]
//
// `--site` is the pass over what a public site will serve, whole (B1), which is two trees since 2026-12-03, so that a
// clone of the catalog stays small (Rancher v2.16 clones a Git repository with go-git under a two-minute limit):
//   - the catalog (`--site`, served from `--base`): its index.yaml and every chart archive under assets/, held to the
//     personal-data rules and to the public URL rules (publishUrlHits): nothing that is not https, no private, loopback
//     or link-local address, no cluster-internal name (`*.svc`, `*.cluster.local`, `*.local`, `*.internal`), no instance
//     address (sslip.io, nip.io), the icon under `--base` and every plugin endpoint under `--plugin-base`. It holds
//     index.yaml, icon.svg and the chart archives and nothing else, no plugin bundle above all, and stays under
//     PUBLISH_CATALOG_BUDGET bytes, so that a clone of it is quick however many versions it keeps;
//   - the plugin bundles (`--plugin-site`, served from `--plugin-base`), which Rancher fetches file by file and never
//     clones: `extensions/<chart>/<v>/` and `<v>.tgz` of exactly the versions the catalog lists, each chart's endpoints
//     naming its own, and each files.txt listing its plugin's files. Their contents are the built package's, which the
//     `--dist` pass holds to the personal-data rules when the version is laid out. The one other file is an empty
//     `.nojekyll` at the root, which a plugin base on GitHub Pages (`*.github.io`) must have: without it Pages runs
//     Jekyll over the bundles, which drops `_`-prefixed files.
//   - `--legacy-plugin-base`, a second address the same plugin tree is served from, which charts promoted before it
//     name (lap 5's R1: the `plugin` branch's raw files, before Pages served that branch). A chart may name either
//     base, as long as both its endpoints are its own version's under one of them and its bundle is in the plugin
//     tree, so a Rancher that installed one of those versions keeps loading it until it ages out of the newest 20;
//     the newest version the catalog lists must be on `--plugin-base`, so a new chart never names the old address.
// A site that still lists a version laid out for the in-cluster repository, or for one tree, fails it, which is the point.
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

/**
 * The workspace image's package, as `--allow-image` names it: dev-api/release-runner.mjs's RELEASE_RUNNER_IMAGE_PACKAGE
 * under an owner's lower-case login (releaseRunnerImageRepo), and nothing else.
 */
export const PUBLISH_IMAGE_PACKAGE = 'dev-workspace';
export const PUBLISH_ALLOW_IMAGE = new RegExp(`^ghcr\\.io\\/[a-z0-9][a-z0-9-]{0,38}\\/${ PUBLISH_IMAGE_PACKAGE }$`);

/** `text` with each `<image>@sha256:<64 hex>` blanked (same length, so lines stay put); unchanged without an image. */
export function publishGuardUnimage(text, image = '') {
  if (!PUBLISH_ALLOW_IMAGE.test(image)) {
    return text;
  }
  const esc = image.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

  return text.replace(new RegExp(`(?<![A-Za-z0-9._/@:-])${ esc }@sha256:[0-9a-f]{64}(?![A-Za-z0-9])`, 'g'), (m) => '#'.repeat(m.length));
}

/** The shape `--allow-site` takes: an https address with no query, fragment or credentials. */
export const PUBLISH_ALLOW_SITE = /^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._-]+)*$/;

/** The whole URLs `--allow-site <base>` excuses: the base, and for raw.githubusercontent.com the repository's page. */
export function publishGuardSiteUrls(base = '') {
  if (!PUBLISH_ALLOW_SITE.test(base)) {
    return [];
  }
  const raw = /^https:\/\/raw\.githubusercontent\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)(\/|$)/.exec(base);

  return raw ? [base, `https://github.com/${ raw[1] }/${ raw[2] }`] : [base];
}

/** `text` with each whole URL of `base` (one address, or a list) blanked (same length, so lines stay put); unchanged without one. */
export function publishGuardUnsite(text, base = '') {
  const esc = (v) => v.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

  return [].concat(base || []).flatMap(publishGuardSiteUrls).reduce((t, url) => t.replace(new RegExp(`${ esc(url) }(?![A-Za-z0-9._-])`, 'g'), (m) => '#'.repeat(m.length)), text);
}

/** The public URL rules (B1), each a hit's `rule` and how it is printed. */
export const PUBLISH_URL_RULES = {
  'not-https':        'a URL that is not https',
  'private-address':  'a private, loopback or link-local address',
  'internal-host':    'a cluster-internal host name',
  'instance-address': 'an address of one instance (sslip.io, nip.io)',
  'outside-site':     'a plugin endpoint or icon outside the public site',
  'outside-plugin':   'a plugin endpoint outside the plugin site',
};

/** The most a catalog tree may weigh, in bytes: a few hundred KB at twenty versions, so a clone of it never takes long. */
export const PUBLISH_CATALOG_BUDGET = 2 * 1024 * 1024;

/** The files a catalog tree serves: its index, its icon and the chart archives. */
const PUBLISH_CATALOG_FILE = /^(index\.yaml|icon\.svg|assets\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.tgz)$/;

/** The one file a plugin tree holds beside the bundles: empty, so that GitHub Pages serves the files without Jekyll. */
const PUBLISH_NOJEKYLL = '.nojekyll';

/** A plugin base GitHub Pages serves, which needs the plugin tree's PUBLISH_NOJEKYLL. */
const PUBLISH_PAGES_BASE = /^https:\/\/[A-Za-z0-9-]+\.github\.io(\/|$)/i;

/** Whether an IPv4 address is one nobody outside a network can reach: private, loopback, link-local, CGNAT or 0/8. */
export function publishPrivateV4(ip) {
  const o = String(ip).split('.').map(Number);

  if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }

  return o[0] === 10 || o[0] === 127 || o[0] === 0 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168) ||
    (o[0] === 169 && o[1] === 254) || (o[0] === 100 && o[1] >= 64 && o[1] <= 127);
}

const PUBLISH_INTERNAL_HOST = /(^|\.)(svc|cluster\.local|local|internal|localhost|lan|home\.arpa)$/i;
const PUBLISH_INSTANCE_HOST = /(^|\.)(sslip\.io|nip\.io|xip\.io|traefik\.me)$/i;
const PUBLISH_PRIVATE_V6 = /^\[(::1?|f[cd][0-9a-f]{0,2}:.*|fe[89ab][0-9a-f]?:.*|::ffff:.*)\]$/i;

/** Why a host fails the public URL rules, as a rule id, or ''. */
function publishHostRule(host) {
  const h = String(host).toLowerCase().replace(/\.$/, '');

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    return publishPrivateV4(h) ? 'private-address' : '';
  }
  if (PUBLISH_PRIVATE_V6.test(h) || h === 'localhost') {
    return 'private-address';
  }
  if (PUBLISH_INSTANCE_HOST.test(h)) {
    return 'instance-address';
  }

  return PUBLISH_INTERNAL_HOST.test(h) ? 'internal-host' : '';
}

/**
 * The public URL rules' hits in one text, as `{ line, rule }`, one per line and rule: every URL is https and names a
 * host anybody can reach, an address written without a scheme is not private either, and with `base` every chart line
 * that tells Rancher where to fetch from (`endpoint`, `compressedEndpoint`, `icon`) is under it, or with `pluginBase`
 * too, the icon under `base` and the two endpoints under `pluginBase` (or `legacyPluginBase`, the same tree's older
 * address). A relative URL (the index's `assets/...`) is under the address Rancher read the index from, so it passes.
 */
export function publishUrlHits(text, { base = '', pluginBase = '', legacyPluginBase = '' } = {}) {
  const hits = [];
  const seen = new Set();
  const push = (line, rule) => {
    if (!seen.has(`${ line }\0${ rule }`)) {
      seen.add(`${ line }\0${ rule }`);
      hits.push({ line, rule });
    }
  };

  String(text).split('\n').forEach((l, i) => {
    const line = i + 1;
    const withoutUrls = l.replace(/\b([a-z][a-z0-9+.-]*):\/\/(\[[0-9a-f:.]+\]|[^\s/"'<>?#:@)\]]+)(:\d+)?[^\s"'<>)\]]*/gi, (_m, scheme, host) => {
      if (scheme.toLowerCase() !== 'https') {
        push(line, 'not-https');
      }
      const rule = publishHostRule(host);

      if (rule) {
        push(line, rule);
      }

      return ' ';
    });

    for (const [ip] of withoutUrls.matchAll(/(?<![\d.])\d{1,3}(\.\d{1,3}){3}(?![\d.])/g)) {
      if (publishPrivateV4(ip)) {
        push(line, 'private-address');
      }
    }
    if (/(^|[^A-Za-z0-9.-])[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.(svc|cluster\.local)(?![A-Za-z0-9-])/i.test(withoutUrls)) {
      push(line, 'internal-host');
    }
    if (/[A-Za-z0-9-]\.(sslip|nip|xip)\.io(?![A-Za-z0-9-])/i.test(withoutUrls)) {
      push(line, 'instance-address');
    }
    const where = /^\s*-?\s*(endpoint|compressedEndpoint|icon):\s*["']?([^"'\s]*)/.exec(l);
    const plugin = pluginBase && where && where[1] !== 'icon';
    const under = (plugin ? [pluginBase, legacyPluginBase] : [base]).filter(Boolean).map((b) => `${ b.replace(/\/+$/, '') }/`);

    // A Helm template line (`{{ .Values.plugin.endpoint }}`) only repeats values.yaml, which is checked itself.
    if (under.length && where && !where[2].startsWith('{{') && !under.some((b) => where[2].startsWith(b))) {
      push(line, plugin ? 'outside-plugin' : 'outside-site');
    }
  });

  return hits;
}

/** The hits in every file under `dir`, as `{ file, line, rule, set, decoded }`, with the built output's one mask. */
export async function publishGuardScanDir(dir, {
  pkg = PKG, vendor = publishGuardVendorHashes(), allowValue = '', allowSite = '', allowImage = '',
} = {}) {
  const { guard, mask } = await guardOf(pkg);
  const compiled = guard.compileIdentifiers(guard.loadDigests(path.join(pkg, 'tests', 'personal-data-digests.json')));
  const hits = [];

  for (const file of publishGuardFiles(dir)) {
    const buf = fs.readFileSync(path.join(dir, file));

    if (guard.isBinary(buf) || vendor.has(sha256(buf))) {
      continue;
    }
    for (const h of guard.scanText(publishGuardUnimage(publishGuardUnsite(publishGuardUnline(buf.toString('utf8'), allowValue), allowSite), allowImage), { compiled, mask })) {
      hits.push({ file, ...h });
    }
  }

  return hits;
}

/** A tree's files as it is served: every regular file but a checkout's own `.git`. */
function publishServedFiles(dir) {
  return fs.existsSync(dir) ? publishGuardFiles(dir).filter((f) => !/^\.git(\/|$)/.test(f)) : [];
}

/** Two x.y.z versions in ascending order. */
function publishVersionOrder(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);

  return (pa[0] - pb[0]) || (pa[1] - pb[1]) || (pa[2] - pb[2]);
}

/** The chart a Chart.yaml and values.yaml describe: its name, version and the two plugin endpoints. */
function publishChartOf(chartYaml = '', valuesYaml = '') {
  const field = (text, key) => (new RegExp(`^\\s*${ key }:\\s*["']?([^"'\\s]+)`, 'm').exec(text) || [])[1] || '';

  return {
    name: field(chartYaml, 'name'), version: field(chartYaml, 'version'), endpoint: field(valuesYaml, 'endpoint'), compressed: field(valuesYaml, 'compressedEndpoint'),
  };
}

/**
 * The pass over a public site as it will be served (B1): the catalog's index.yaml and the files of every chart archive
 * under assets/, against the personal-data rules (no allowlist: a chart is this repository's own few lines) and the
 * public URL rules; what the catalog holds and weighs; and with `pluginSite`, the plugin bundles against the charts
 * that name them. `{ lines }`, each `site: <file>:<line>: <rule>` or `plugin: <file>: <why>`, never the matched text.
 */
export async function publishGuardSite(site, {
  base = '', pluginBase = '', legacyPluginBase = '', pluginSite = '', budget = PUBLISH_CATALOG_BUDGET, pkg = PKG, allowValue = '', allowSite = '',
} = {}) {
  const { guard, mask } = await guardOf(pkg);
  const compiled = guard.compileIdentifiers(guard.loadDigests(path.join(pkg, 'tests', 'personal-data-digests.json')));
  const lines = [];
  const scan = (name, text) => {
    for (const h of guard.scanText(publishGuardUnsite(publishGuardUnline(text, allowValue), allowSite), { compiled, mask })) {
      lines.push(`site: ${ guard.formatHit({ ...h, file: name }) }`);
    }
    for (const h of publishUrlHits(text, { base, pluginBase, legacyPluginBase })) {
      lines.push(`site: ${ name }:${ h.line }: ${ PUBLISH_URL_RULES[h.rule] }`);
    }
  };
  const index = path.join(site, 'index.yaml');

  if (!fs.existsSync(index)) {
    return { lines: ['site: index.yaml: missing'] };
  }
  scan('index.yaml', fs.readFileSync(index, 'utf8'));
  // What a clone of the catalog fetches: Rancher v2.16 gives a Git repository two minutes for it, whole.
  let bytes = 0;
  const bundles = new Set();

  for (const file of publishServedFiles(site)) {
    bytes += fs.statSync(path.join(site, file)).size;
    if (/^extensions\//.test(file)) {
      bundles.add(file.split('/').slice(0, 3).join('/').replace(/\.tgz$/, ''));
    } else if (!PUBLISH_CATALOG_FILE.test(file)) {
      lines.push(`site: ${ file }: a file the catalog does not serve`);
    }
  }
  bundles.forEach((b) => lines.push(`site: ${ b }: a plugin bundle in the catalog, which Rancher clones`));
  if (bytes > budget) {
    lines.push(`site: ${ bytes } bytes, over the catalog's budget of ${ budget }`);
  }
  const assets = path.join(site, 'assets');
  const charts = [];

  for (const archive of fs.existsSync(assets) ? publishGuardFiles(assets).filter((f) => f.endsWith('.tgz')) : []) {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-guard-site-'));

    try {
      execFileSync('tar', ['-xzf', path.join(assets, archive), '-C', scratch], { stdio: ['ignore', 'ignore', 'pipe'] });
      const files = publishGuardFiles(scratch);
      const top = (name) => files.find((f) => f.split('/').length === 2 && f.endsWith(`/${ name }`));

      for (const file of files) {
        const buf = fs.readFileSync(path.join(scratch, file));

        if (!guard.isBinary(buf)) {
          scan(`assets/${ archive }:${ file }`, buf.toString('utf8'));
        }
      }
      const read = (f) => (f ? fs.readFileSync(path.join(scratch, f), 'utf8') : '');

      charts.push({ archive, ...publishChartOf(read(top('Chart.yaml')), read(top('values.yaml'))) });
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
  if (pluginBase) {
    // Each chart loads its own version's bundle from the plugin site, the directory and its archive, both under one
    // of the addresses the plugin tree is served from; the newest version under the current one.
    const bases = [pluginBase, legacyPluginBase].filter(Boolean).map((b) => b.replace(/\/+$/, ''));
    const newest = charts.map((c) => c.version).sort(publishVersionOrder).pop();

    for (const c of charts) {
      const own = bases.find((b) => c.endpoint === `${ b }/extensions/${ c.name }/${ c.version }` && c.compressed === `${ b }/extensions/${ c.name }/${ c.version }.tgz`);

      if (!own) {
        lines.push(`site: assets/${ c.archive }: its plugin endpoints are not ${ c.name } ${ c.version }'s on the plugin site`);
      } else if (own !== bases[0] && c.version === newest) {
        lines.push(`site: assets/${ c.archive }: the newest version names the plugin site's older address, not ${ bases[0] }`);
      }
    }
  }
  if (pluginSite) {
    // The bundles of exactly the versions the catalog lists, so every endpoint answers and nothing unlisted is served.
    const listed = new Set(charts.map((c) => `${ c.name }/${ c.version }`));
    const found = new Map();

    const files = publishServedFiles(pluginSite);

    if (PUBLISH_PAGES_BASE.test(pluginBase) && !files.includes(PUBLISH_NOJEKYLL)) {
      lines.push(`plugin: ${ PUBLISH_NOJEKYLL }: missing, so GitHub Pages would run Jekyll over the bundles`);
    }
    for (const file of files) {
      if (file === PUBLISH_NOJEKYLL) {
        if (fs.statSync(path.join(pluginSite, file)).size) {
          lines.push(`plugin: ${ file }: not empty`);
        }
        continue;
      }
      const m = /^extensions\/([A-Za-z0-9._-]+\/\d+\.\d+\.\d+)(?:(\.tgz)|\/(files\.txt)|\/(plugin\/.+))$/.exec(file);

      if (!m) {
        lines.push(`plugin: ${ file }: a file outside the plugin bundles`);
        continue;
      }
      const at = found.get(m[1]) || { tgz: false, list: false, plugin: [] };

      if (m[2]) {
        at.tgz = true;
      } else if (m[3]) {
        at.list = true;
      } else {
        at.plugin.push(m[4]);
      }
      found.set(m[1], at);
    }
    for (const key of listed) {
      const at = found.get(key);

      if (!at?.tgz || !at.list || !at.plugin.length) {
        lines.push(`plugin: extensions/${ key }: the catalog lists it, and its bundle is ${ at ? 'incomplete' : 'not here' }`);
      } else if (fs.readFileSync(path.join(pluginSite, 'extensions', key, 'files.txt'), 'utf8').split('\n').filter(Boolean).sort().join('\n') !== at.plugin.sort().join('\n')) {
        lines.push(`plugin: extensions/${ key }/files.txt: does not list the plugin's files`);
      }
    }
    [...found.keys()].filter((key) => !listed.has(key)).forEach((key) => lines.push(`plugin: extensions/${ key }: no chart in the catalog names it`));
  }

  return { lines };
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
  allowSite = '', allowImage = '', site = '', base = '', pluginSite = '', pluginBase = '', legacyPluginBase = '', budget = PUBLISH_CATALOG_BUDGET,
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
    // The released workspace image is in the bundle, and only there: the one exception the built package has.
    (await publishGuardScanDir(dist, { pkg, vendor, allowImage })).forEach((h) => built.push({ ...h, where: 'dist' }));
  }
  for (const archive of archives) {
    (await publishGuardScanArchive(archive, {
      pkg, vendor, allowValue, allowSite
    })).forEach((h) => built.push({ ...h, where: `archive ${ path.basename(archive) }`, file: `${ path.basename(archive).replace(/\d+\.\d+\.\d+/g, '<v>') }:${ h.file }` }));
  }
  if (dist || archives.length) {
    const { remaining, problems } = publishApplyAllowlist(built, allowlist);

    remaining.forEach((h) => say(h.where, h));
    problems.forEach((p) => lines.push(`built: ${ p }`));
  }
  if (site) {
    lines.push(...(await publishGuardSite(site, {
      base, pluginBase, legacyPluginBase, pluginSite, budget, pkg, allowValue, allowSite
    })).lines);
  }

  return { lines, ok: lines.length === 0 };
}

async function main(argv) {
  const opts = { archives: [], allowSite: [] };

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
    } else if (flag === '--allow-image' && PUBLISH_ALLOW_IMAGE.test(String(value || ''))) {
      opts.allowImage = value;
    } else if (flag === '--allow-site' && PUBLISH_ALLOW_SITE.test(String(value || ''))) {
      opts.allowSite.push(value);
    } else if (flag === '--site' && value) {
      opts.site = value;
    } else if (flag === '--base' && /^https:\/\//.test(String(value || ''))) {
      opts.base = value;
    } else if (flag === '--plugin-site' && value) {
      opts.pluginSite = value;
    } else if (flag === '--plugin-base' && /^https:\/\//.test(String(value || ''))) {
      opts.pluginBase = value;
    } else if (flag === '--legacy-plugin-base' && /^https:\/\//.test(String(value || ''))) {
      opts.legacyPluginBase = value;
    } else {
      console.error(`publish-guard: unknown argument ${ flag }`);

      return 2;
    }
    i++;
  }
  if (!opts.tree && !opts.dist && !opts.archives.length && !opts.site) {
    console.error('usage: publish-guard.mjs --tree <checkout> --dist <dir> --archive <tgz> [...] | --site <dir> --base <https site> --plugin-site <dir> --plugin-base <https site> [--legacy-plugin-base <https site>]');

    return 2;
  }
  if ((opts.site && (!opts.base || !opts.pluginSite || !opts.pluginBase)) || (opts.legacyPluginBase && !opts.site)) {
    console.error('publish-guard: --site needs --base, the https address the catalog is served from, and --plugin-site and --plugin-base, the bundles\' tree and address; --legacy-plugin-base goes with them');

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
