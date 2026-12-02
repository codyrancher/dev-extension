// The guard that keeps one person's identifiers, and any credential, out of this repository.
//
// A second person installs this extension from this repository, so nothing in it may name, point
// at or depend on whoever wrote it: their logins, name, email, domains, Rancher ids, cloud account,
// instances, addresses or credentials. no-personal-data.test.mjs runs this over every tracked file.
//
// Two rule sets:
//
// 1. The identifiers themselves, as salted SHA-256 digests in personal-data-digests.json, never as
//    text, so the list of what must not be written is not itself a copy of it. Each entry carries
//    its length, a 16-bit hash of its first three characters (a prefilter that keeps the scan fast)
//    and how it may sit in a word: `part` matches anywhere, even inside a longer word (`x<login>y`),
//    `alnum` only as a whole word, `digit` only between non-digits. A digest of a short string can
//    be recovered by guessing: this keeps identifiers out of the text, it is not encryption.
// 2. Shapes that name nobody, in clear: credential formats, email addresses, public IPv4
//    addresses, AWS resource and account ids, and the hosts and names of one organization.
//
// Every tracked file is read as text; a file with a NUL byte is binary and skipped. No directory is
// exempt. A base64 run that decodes to text, or to gzip that does (the packed payloads of the
// `*.generated.ts` files), is scanned as well, so a stale bundle cannot hide a value.
//
// Usage:
//   node pkg/dev-extension/tests/personal-data-guard.mjs            scan the repository
//   node pkg/dev-extension/tests/personal-data-guard.mjs --stdin    scan stdin (a commit message)
//   printf %s "<value>" | node .../personal-data-guard.mjs --digest [--label <l>] [--edge <e>]
//                                                                    print a digests entry for it
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(HERE, '../../..');
export const DIGESTS_FILE = path.join(HERE, 'personal-data-digests.json');
export const ALLOWLIST_FILE = path.join(HERE, 'personal-data-allowlist.json');
// Ten since 2026-12-01: the README's install route names the public repositories under the owner's login (two entries).
export const ALLOWLIST_MAX = 10;
export const REASON_MIN = 20;

const EDGES = new Set(['part', 'alnum', 'digit']);

// ---------------------------------------------------------------------------------------------
// Rule set 1: digests.

/** Lowercases ASCII only, so every index in the result is the same index in the source. */
export function asciiLower(text) {
  const lower = text.toLowerCase();

  return lower.length === text.length ? lower : text.replace(/[A-Z]+/g, (s) => s.toLowerCase());
}

export function digestOf(value, salt) {
  return crypto.createHash('sha256').update(`${ salt }\n${ value }`).digest('hex');
}

/** The prefilter's key for the three characters at `i`: a 16-bit hash, never the characters. */
function keyAt(s, i) {
  const packed = ((s.charCodeAt(i) & 0xff) << 16) | ((s.charCodeAt(i + 1) & 0xff) << 8) | (s.charCodeAt(i + 2) & 0xff);

  return Math.imul(packed, 0x9e3779b1) >>> 16;
}

/** The digests-file entry for one identifier. */
export function entryFor(value, salt, { label = 'identifier', edge = 'part' } = {}) {
  const v = asciiLower(String(value).trim());

  if (v.length < 3) {
    throw new Error('an identifier is at least three characters');
  }
  if (!EDGES.has(edge)) {
    throw new Error(`edge is one of ${ [...EDGES].join(', ') }`);
  }

  return {
    label, len: v.length, pre: keyAt(v, 0), edge, digest: digestOf(v, salt)
  };
}

export function loadDigests(file = DIGESTS_FILE) {
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));

  return { salt: doc.salt, identifiers: doc.identifiers || [] };
}

/** Groups the identifiers by prefilter key, so a position costs one table read. */
export function compileIdentifiers({ salt, identifiers }) {
  const marks = new Uint8Array(65536);
  const byKey = new Map();

  for (const e of identifiers) {
    marks[e.pre] = 1;
    if (!byKey.has(e.pre)) {
      byKey.set(e.pre, []);
    }
    byKey.get(e.pre).push(e);
  }

  return { salt, marks, byKey };
}

const ALNUM = (c) => (c >= 48 && c <= 57) || (c >= 97 && c <= 122);
const DIGIT = (c) => c >= 48 && c <= 57;

function edgesHold(lower, i, len, edge) {
  if (edge === 'part') {
    return true;
  }
  const test = edge === 'digit' ? DIGIT : ALNUM;

  return !(i > 0 && test(lower.charCodeAt(i - 1))) && !(i + len < lower.length && test(lower.charCodeAt(i + len)));
}

// A run that looks like base64 or a digest: 40 or more of its characters, with upper case, lower
// case and digits in it. Inside one, a window of mixed case is noise (`…fcODyX…` is not a name),
// so there only a window written all lower, all upper or capitalized counts.
const BLOB = /[A-Za-z0-9+/]{40,}={0,2}/g;

function blobsOf(text) {
  const out = [];

  for (const m of text.matchAll(BLOB)) {
    if (/[A-Z]/.test(m[0]) && /[a-z]/.test(m[0]) && /[0-9]/.test(m[0])) {
      out.push([m.index, m.index + m[0].length, m[0]]);
    }
  }

  return out;
}

function caseOk(original) {
  return original === original.toLowerCase() || original === original.toUpperCase() ||
    original === original[0].toUpperCase() + original.slice(1).toLowerCase();
}

function scanIdentifiers(text, lower, compiled, blobs, push, decodable = []) {
  if (!compiled) {
    return;
  }
  const { salt, marks, byKey } = compiled;
  let b = 0;
  // A run that decodes (scanText scans what it decodes to): a name its encoded letters spell by chance is not one
  // (2026-12-01: dev-api's gzipped bundle spelled a first name in nearly every build, in a stretch a change later in
  // the source never moved).
  const inDecodable = (i) => decodable.some(([start, end]) => start <= i && i < end);

  for (let i = 0; i + 3 <= lower.length; i++) {
    if (!marks[keyAt(lower, i)]) {
      continue;
    }
    while (b < blobs.length && blobs[b][1] <= i) {
      b++;
    }
    const inBlob = b < blobs.length && blobs[b][0] <= i;

    for (const e of byKey.get(keyAt(lower, i)) || []) {
      if (i + e.len > lower.length || !edgesHold(lower, i, e.len, e.edge)) {
        continue;
      }
      if (inBlob && (!caseOk(text.slice(i, i + e.len)) || inDecodable(i))) {
        continue;
      }
      if (digestOf(lower.slice(i, i + e.len), salt) === e.digest) {
        push(i, e.label, 1);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Rule set 2: shapes.

/** A credential-shaped string written to be seen as a stand-in. */
export function visiblyDummy(s) {
  return /0123456789|abcdefgh|example|x{6,}|dummy|placeholder|redacted/i.test(s) || /(.)\1{7,}/.test(s);
}

const ALLOWED_EMAIL_DOMAINS = /(^|\.)(example\.com|example\.org|example\.net|users\.noreply\.github\.com)$|\.invalid$/i;

function ipv4Public(parts) {
  const [a, b, c] = parts;

  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

// Public resolvers a pod's DNS config may name, and the cloud metadata address.
const PERMITTED_IPS = new Set(['8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '169.254.169.254']);

const CANONICAL_OWNER = '099720109477';

export const SHAPES = [
  {
    id: 'github-token', label: 'credential shape: GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g
  },
  {
    id: 'aws-key', label: 'credential shape: AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g
  },
  {
    id: 'anthropic-key', label: 'credential shape: Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g
  },
  {
    id: 'slack-token', label: 'credential shape: Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g
  },
  {
    id: 'figma-token', label: 'credential shape: Figma token', re: /\bfigd_[A-Za-z0-9_-]{16,}/g
  },
  {
    id: 'atlassian-token', label: 'credential shape: Atlassian token', re: /\bATATT[A-Za-z0-9_=-]{16,}/g
  },
  {
    id: 'gitlab-token', label: 'credential shape: GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20}/g
  },
  {
    id: 'rancher-token', label: 'credential shape: Rancher token', re: /\btoken-[a-z0-9]{5}:[A-Za-z0-9]{40,}/g
  },
  {
    id: 'private-key', label: 'credential shape: PEM private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, dummyOk: false
  },
  {
    id: 'secret-hex', label: 'credential shape: 40-hex secret literal', re: /secret[A-Za-z0-9_]*["']?\s*[:=]\s*["'`][0-9a-fA-F]{40}["'`]/gi
  },
  {
    id: 'oauth-client-id', label: 'credential shape: GitHub OAuth client id', re: /\b(?:Ov23[A-Za-z0-9]{16}|Iv1\.[0-9a-f]{16})\b/g
  },
  {
    id:    'email',
    label: 'email address',
    re:    /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
    ok:    (m, text, at) => {
      const domain = m.slice(m.lastIndexOf('@') + 1);

      // The user part of a URL (`https://name:token@host/`) is not an address.
      return ALLOWED_EMAIL_DOMAINS.test(domain) || m.toLowerCase() === 'git@github.com' || /\/\/[^\s/@]*:$/.test(text.slice(Math.max(0, at - 200), at));
    },
  },
  {
    id:    'ipv4',
    label: 'public IPv4 address',
    // Not part of a longer dotted number (an OID), nor glued to a word (`v1.2.3.4`, an SVG path).
    re:    /(?<![0-9A-Za-z_-])(?<![0-9]\.)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![0-9])(?!\.[0-9])(\/\d{1,2})?/g,
    ok:    (m, text, at) => {
      const [addr, cidr] = m.split('/');
      const parts = addr.split('.').map(Number);

      if (parts.some((p) => p > 255)) {
        return true;
      }
      // An address ending in .0 with no prefix length is a version or a network's name.
      if (parts[3] === 0 && !cidr) {
        return true;
      }
      // A section number of a standard ("RFC 5280 section 4.1.2.5"), or an OID on a standard arc (X.500's 2.5,
      // the internet's 1.3.6, ISO member bodies' 1.2.840), which a certificate builder spells in full.
      if (/(section|§)\s*$/i.test(text.slice(Math.max(0, at - 12), at)) || /^(2\.5|1\.3\.6|1\.2\.840)\./.test(addr)) {
        return true;
      }

      return PERMITTED_IPS.has(addr) || !ipv4Public(parts);
    },
    dummyOk: false,
  },
  {
    id: 'aws-resource-id', label: 'AWS resource id', re: /\b(?:vpc|subnet|sg|ami|i)-[0-9a-f]{8,}\b/g, ok: (m) => m.includes('0123456789abcdef')
  },
  {
    id:      'aws-account-id',
    label:   'AWS account id',
    re:      /arn:aws[a-z-]*:[^:\s]*:[^:\s]*:\d{12}|\bowner(?:[ _-]?id)?["']?\s*[:=]?\s*["']?\d{12}\b/gi,
    ok:      (m) => m.endsWith(CANONICAL_OWNER),
    dummyOk: false,
  },
  {
    id: 'org-host', label: 'organization host', re: /\b(?:jira|confluence)\.suse\.com\b/gi, dummyOk: false
  },
  {
    id: 'org-vpn', label: 'organization VPN name', re: /InfraVPN|\bECM lab\b/gi, dummyOk: false
  },
  {
    id: 'org-network', label: 'organization network', re: /(?<![0-9.])10\.115\./g, dummyOk: false
  },
  {
    id: 'org-id', label: 'organization GitHub id', re: /(?<![0-9])9343010(?![0-9])/g, dummyOk: false
  },
  {
    id: 'org-jira-field', label: 'organization Jira field', re: /customfield_23900/g, dummyOk: false
  },
];

function scanShapes(text, push) {
  for (const shape of SHAPES) {
    shape.re.lastIndex = 0;
    for (const m of text.matchAll(shape.re)) {
      if (shape.ok && shape.ok(m[0], text, m.index)) {
        continue;
      }
      if (shape.dummyOk !== false && visiblyDummy(m[0])) {
        continue;
      }
      push(m.index, shape.id, 2);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Scanning.

function lineStarts(text) {
  const starts = [0];

  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    starts.push(i + 1);
  }

  return starts;
}

function lineAt(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;

    if (starts[mid] <= index) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return lo;
}

/** A base64 run's decoded text, through gzip when it is gzip; null when it is not text. */
export function decodePayload(run) {
  let buf;

  try {
    buf = Buffer.from(run, 'base64');
  } catch {
    return null;
  }
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      buf = zlib.gunzipSync(buf);
    } catch {
      return null;
    }
  }
  if (buf.length < 24) {
    return null;
  }
  let printable = 0;

  for (const c of buf) {
    if (c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127) || c >= 0x80) {
      printable++;
    }
  }

  return printable / buf.length >= 0.95 ? buf.toString('utf8') : null;
}

/**
 * Every hit in one text, as `{ line, rule, set, decoded, text }`: `rule` is an identifier's label
 * (set 1) or a shape's id (set 2), `text` is the whole line it is on, for the allowlist's digest,
 * and is never printed.
 */
export function scanText(input, { compiled, depth = 0, mask = [] } = {}) {
  // `mask`: exact strings that are blanked before scanning, at every depth, keeping lengths so lines stay where they
  // are. Only the publish guard passes one (scripts/publish-guard.mjs), for an exception that the tree's allowlist
  // already makes and that a built bundle repeats in places the allowlist cannot name.
  const text = mask.reduce((t, m) => (m ? t.split(m).join('#'.repeat(m.length)) : t), input);
  const lower = asciiLower(text);
  const blobs = blobsOf(text);
  const starts = lineStarts(text);
  const hits = [];
  const seen = new Set();
  const push = (index, rule, set) => {
    const line = lineAt(starts, index);
    const key = `${ line }\0${ rule }`;

    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    const end = text.indexOf('\n', starts[line]);

    hits.push({
      line: line + 1, rule, set, decoded: depth > 0, text: text.slice(starts[line], end === -1 ? text.length : end)
    });
  };

  // The runs that decode, each once: scanned for what they say below, and not for what their letters spell.
  const decodable = depth < 2 ? blobs.map(([start, end, run]) => [start, end, decodePayload(run)]).filter(([, , d]) => d !== null) : [];

  scanIdentifiers(text, lower, compiled, blobs, push, decodable);
  scanShapes(text, push);

  if (depth < 2) {
    for (const [start, , decoded] of decodable) {
      const line = lineAt(starts, start);
      const end = text.indexOf('\n', starts[line]);

      for (const h of scanText(decoded, { compiled, depth: depth + 1, mask })) {
        const key = `${ line }\0${ h.rule }\0decoded`;

        if (!seen.has(key)) {
          seen.add(key);
          hits.push({
            line: line + 1, rule: h.rule, set: h.set, decoded: true, text: text.slice(starts[line], end === -1 ? text.length : end)
          });
        }
      }
    }
  }

  return hits.sort((a, b) => a.line - b.line);
}

export function isBinary(buf) {
  return buf.includes(0);
}

export function trackedFiles(root = REPO_ROOT) {
  const out = execFileSync('git', ['-c', 'safe.directory=*', 'ls-files', '-z'], { cwd: root, maxBuffer: 64 * 1024 * 1024 });

  return out.toString('utf8').split('\0').filter(Boolean);
}

/**
 * The guard's own rule source: it has to spell the organization terms its clear-text rules look for (the
 * identifiers themselves are only digests). Not scanned, or the guard flags its own rules; it was untracked until it
 * was first committed, which is how the first release run (0.3.867) found it.
 */
export const GUARD_SELF = ['pkg/dev-extension/tests/personal-data-guard.mjs'];

/** Every hit in the repository's tracked files, each with its `file`. */
export function scanRepo({ root = REPO_ROOT, compiled = compileIdentifiers(loadDigests()), files = trackedFiles(root) } = {}) {
  const hits = [];

  for (const file of files.filter((f) => !GUARD_SELF.includes(f))) {
    let buf;

    try {
      buf = fs.readFileSync(path.join(root, file));
    } catch {
      continue; // Deleted in the working tree and not yet staged.
    }
    if (isBinary(buf)) {
      continue;
    }
    for (const h of scanText(buf.toString('utf8'), { compiled })) {
      hits.push({ file, ...h });
    }
  }

  return hits;
}

// ---------------------------------------------------------------------------------------------
// The allowlist.

export function lineDigest(text, salt) {
  return digestOf(text.trim(), salt);
}

/** Problems with the allowlist itself, before it is matched against anything. */
export function allowlistProblems(entries) {
  const problems = [];

  if (!Array.isArray(entries)) {
    return ['the allowlist is a JSON array'];
  }
  if (entries.length > ALLOWLIST_MAX) {
    problems.push(`the allowlist has ${ entries.length } entries; at most ${ ALLOWLIST_MAX } are allowed`);
  }
  entries.forEach((e, n) => {
    if (!e || typeof e.file !== 'string' || typeof e.rule !== 'string') {
      problems.push(`entry ${ n + 1 } needs a file and a rule`);
    }
    if (typeof e.reason !== 'string' || e.reason.trim().length < REASON_MIN) {
      problems.push(`entry ${ n + 1 } (${ e?.file }) needs a reason of at least ${ REASON_MIN } characters`);
    }
    if ((e.line === undefined) === (e.count === undefined)) {
      problems.push(`entry ${ n + 1 } (${ e?.file }) has exactly one of a line digest and a count`);
    }
  });

  return problems;
}

/**
 * Takes the allowed hits out. An entry names a file and a rule, and either the digest of the one
 * line it allows (`line`) or the exact number of hits of that rule in that file (`count`). An entry
 * that allows nothing is a problem, so an exception cannot outlive what it excused.
 */
export function applyAllowlist(hits, entries, salt) {
  const problems = allowlistProblems(entries);
  const used = new Array(entries.length).fill(false);
  const remaining = [];

  if (problems.length) {
    return { remaining: hits, problems };
  }
  const counts = new Map();

  for (const h of hits) {
    const key = `${ h.file }\0${ h.rule }`;

    counts.set(key, (counts.get(key) || 0) + 1);
  }
  for (const h of hits) {
    const n = entries.findIndex((e) => e.file === h.file && e.rule === h.rule && (
      e.line !== undefined ? e.line === lineDigest(h.text, salt) : e.count === counts.get(`${ h.file }\0${ h.rule }`)
    ));

    if (n === -1) {
      remaining.push(h);
    } else {
      used[n] = true;
    }
  }
  entries.forEach((e, n) => {
    if (!used[n]) {
      problems.push(`allowlist entry ${ n + 1 } (${ e.file }, ${ e.rule }) matches nothing: remove it`);
    }
  });

  return { remaining, problems };
}

export function loadAllowlist(file = ALLOWLIST_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** One hit as printed: never the matched text. */
export function formatHit(h) {
  const label = h.set === 2 ? (SHAPES.find((s) => s.id === h.rule)?.label || h.rule) : h.rule;

  return `${ h.file || '<stdin>' }:${ h.line }: ${ label }${ h.decoded ? ' (in a decoded payload)' : '' }`;
}

/** The whole check, as the test and the command line run it. */
export function check({ root = REPO_ROOT, digests = loadDigests(), allowlist = loadAllowlist(), files } = {}) {
  const compiled = compileIdentifiers(digests);
  const hits = scanRepo({ root, compiled, files: files || trackedFiles(root) });

  return applyAllowlist(hits, allowlist, digests.salt);
}

// ---------------------------------------------------------------------------------------------
// Command line.

function readStdin() {
  return fs.readFileSync(0, 'utf8');
}

function main(argv) {
  const flag = (name) => {
    const i = argv.indexOf(name);

    return i === -1 ? undefined : argv[i + 1];
  };

  if (argv.includes('--digest')) {
    const { salt } = loadDigests();

    process.stdout.write(`${ JSON.stringify(entryFor(readStdin(), salt, { label: flag('--label'), edge: flag('--edge') })) }\n`);

    return 0;
  }
  if (argv.includes('--line-digest')) {
    process.stdout.write(`${ lineDigest(readStdin(), loadDigests().salt) }\n`);

    return 0;
  }
  if (argv.includes('--stdin')) {
    const hits = scanText(readStdin(), { compiled: compileIdentifiers(loadDigests()) });

    hits.forEach((h) => console.log(formatHit(h)));

    return hits.length ? 1 : 0;
  }
  const { remaining, problems } = check();

  remaining.forEach((h) => console.log(formatHit(h)));
  problems.forEach((p) => console.log(`allowlist: ${ p }`));
  if (remaining.length) {
    console.log(`${ remaining.length } hits in ${ new Set(remaining.map((h) => h.file)).size } files`);
  }

  return remaining.length || problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
