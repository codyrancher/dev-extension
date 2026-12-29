// What gen-dev-api.mjs and gen-ext-api.mjs share: a server's source with its local imports inlined,
// then shipped without its comments. Both services run from a ConfigMap as one file with no
// node_modules and no second file to import, so a `./thing.mjs` of their own is inlined here
// instead of being shipped beside it. That is what lets a piece of a server be a module `node
// --test` can get at, rather than code with no way to test it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { parse } from 'acorn';
import { minify } from 'terser';
import { gzipSync } from 'fflate';

/**
 * `import { a, b } from './x.mjs';` - a sibling module - or from `../x.mjs` or `../hooks/x.mjs`, a plain module
 * the extension's own pages share. Its top-level names land in the server's scope, which is why every
 * inlined module's names must be unique and why `import { a as b }` cannot be used.
 */
const LOCAL_IMPORT = /^import\s*\{[^}]*\}\s*from\s*'(\.\.?\/(?:[\w-]+\/)*[\w-]+\.mjs)';$/gm;

/** Any import of a file left after that: the pod has no such file, so a form that cannot be inlined fails here instead. */
const LEFT_IMPORT = /^(?:import\b|\})[^\n]*['"]\.\.?\/[^\n]*$/m;

/**
 * A module's text with its own local imports inlined in front of it, each module once however
 * many import it. A shared module (stage-derive.mjs) imports the pure helpers it is built from,
 * and those may already be inlined for the server itself: a second copy would be a second
 * declaration of every name in it, which is a syntax error.
 */
export function inlineModules(file) {
  const inlined = new Set();
  const root = path.dirname(file);

  function inline(at) {
    const dir = path.dirname(at);

    return fs.readFileSync(at, 'utf8').replace(LOCAL_IMPORT, (line, rel) => {
      const target = path.resolve(dir, rel);

      if (inlined.has(target)) {
        return `// (${ rel } is inlined above)`;
      }
      inlined.add(target);
      const body = inline(target)
        // Only at the start of a line: `export` anywhere else is part of a string or a comment.
        .replace(/^export /gm, '')
        .trim();

      return [`// ── inlined from ${ path.relative(root, target) } ──`, body, `// ── end of ${ path.relative(root, target) } ──`].join('\n');
    });
  }

  const source = inline(file);
  const left = LEFT_IMPORT.exec(source);

  if (left) {
    throw new Error(`${ path.basename(file) }: "${ left[0].trim() }" cannot be inlined. Import by name, unrenamed: import { a } from './a.mjs';`);
  }

  return source;
}

/*
 * What the cluster runs: the inlined server with its comments taken out, and nothing else changed -
 * no compression, no renaming, the code laid out again but the same code.
 *
 * The page writes this into a ConfigMap through Rancher's proxy, and the proxy refuses a request
 * body over 1 MiB ("http: request body too large", a 500). dev-api's commented source passed that
 * in 0.3.766 - 1,062,123 bytes as the PUT's JSON - and the page, which swallowed the failure, rolled
 * dev-api onto the source it already had, on every load. The comments are most of a file and are
 * for whoever reads it here, where they stay; a size test per service holds the shipped size under
 * a budget so the next one is a failing test rather than a cluster that stops updating. dev-api, the
 * one still growing toward the limit, now also travels gzipped behind a loader (gzipBase64 below), and
 * `lean`: see leanSource.
 */
export async function shippedSource(file, { lean = false } = {}) {
  const { code } = await minify(inlineModules(file), {
    module:   true,
    compress: false,
    mangle:   false,
    format:   {
      comments: false, beautify: true, indent_level: 2, quote_style: 3, max_line_len: false,
    },
  });

  return lean ? leanSource(code) : code;
}

const nodesIn = (node) => Object.values(node).flat().filter((n) => typeof n?.type === 'string');
const nodesOf = (node, wanted) => (wanted(node) ? [node] : nodesIn(node).flatMap((n) => nodesOf(n, wanted)));

/** What a value may be made of for making it to do nothing else. A call, a getter or a spread may do anything. */
const QUIET = /^(?:Literal|Identifier|Template(?:Literal|Element)|Property|(?:Array|Object|Unary|Binary|Logical)Expression)$/;
const isQuiet = (node) => /Function/.test(node.type) || (QUIET.test(node.type) && nodesIn(node).every(isQuiet)) ||
  (node.type === 'NewExpression' && /^(?:Map|Set|WeakMap)$/.test(node.callee.name) && node.arguments.every(isQuiet));

/** Every name a piece of code may refer to: each one in it but a property's own. One too many is safe. */
function namesIn(node, names = new Set()) {
  const key = node.computed ? null : node.property || node.key;

  if (node.type === 'Identifier') {
    names.add(node.name);
  }
  nodesIn(node).filter((n) => n !== key).forEach((n) => namesIn(n, names));

  return names;
}

/** The function a call turns into text, `f.toString()` or `String(f)`: '' when it is none. */
const textedIn = ({ type, callee, arguments: args }) => (type !== 'CallExpression' ? '' :
  (callee.property?.name === 'toString' && callee.object.name) || (callee.name === 'String' && args[0]?.name) || '');

/**
 * A packed server without two things nothing reads: its indentation, a statement still to a line for a stack trace to
 * name, and the functions and constants at its top that nothing it runs refers to. A module the pages share is
 * inlined whole, and with it what only the pages use.
 *
 * The indentation stays inside a template literal, which is a value, and in a function that is sent somewhere as its
 * own text: the VPN controller's is hashed into its pod's template, and another text would restart that pod.
 */
export function leanSource(code) {
  const { body } = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  const spare = new Map();
  const reached = [];

  for (const node of body) {
    const [one, more] = node.declarations || [node];

    if (node.type === 'FunctionDeclaration' || (node.type === 'VariableDeclaration' && !more && one.id.type === 'Identifier' && (!one.init || isQuiet(one.init)))) {
      spare.set(one.id.name, node);
    } else {
      reached.push(node);
    }
  }
  // It grows while it is walked: what is reached reaches more.
  for (const node of reached) {
    for (const name of namesIn(node)) {
      if (spare.has(name)) {
        reached.push(spare.get(name));
        spare.delete(name);
      }
    }
  }
  const texted = new Set(reached.flatMap((node) => nodesOf(node, textedIn)).map(textedIn));

  return `${ reached.sort((a, b) => a.start - b.start).map((node) => {
    const kept = texted.has((node.id || node.declarations?.[0].id)?.name) ? [node] : nodesOf(node, (n) => n.type === 'TemplateLiteral').sort((a, b) => a.start - b.start);
    let at = node.start;
    const bare = (end) => code.slice(at, end).replace(/\n +/g, '\n');

    return kept.map((n) => {
      const text = bare(n.start) + code.slice(n.start, n.end);

      at = n.end;

      return text;
    }).join('') + bare(node.end);
  }).join('\n') }\n`;
}

/*
 * gzip at level 9, then base64: how dev-api's server travels since it went behind a loader
 * (dev-api/loader.mjs), because the page carries it as a string and a ConfigMap carries text.
 *
 * The same source always makes the same bytes. The committed file is checked against a fresh run
 * (`--check`), and the page compares a ConfigMap key by key, so a payload that changed on its own would
 * be a stale-file failure in the tests and a rewrite on the cluster. That is why this is fflate and
 * not node:zlib: fflate is plain JavaScript pinned by yarn.lock, where node's zlib is Chromium's fork,
 * which promises valid output and not the same output from one node release or machine to the next.
 * `mtime: 0` matters as much: fflate writes the clock into the header otherwise.
 */
export function gzipBase64(text) {
  return Buffer.from(gzipSync(Buffer.from(text, 'utf8'), { level: 9, mtime: 0 })).toString('base64');
}

const KEEP_LIVE_BUILDS = 5;

export function readJsonOr(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${ file }.${ process.pid }.tmp`;

  fs.writeFileSync(tmp, `${ JSON.stringify(value, null, 2) }\n`);
  fs.renameSync(tmp, file);
}

/**
 * Write an unpacked live backend build into `<dir>/builds/<n>/server.mjs`, check it with `node --check`,
 * and move `<dir>/current.json` only when it parses. On any error, `current.json` stays on the last good
 * build and `status.json` records `state: 'failed'` so `loader.mjs` can escape to stable.
 */
export function writeLiveServer({
  dir, label, source, error = null, file = '',
}) {
  fs.mkdirSync(dir, { recursive: true });
  const prevStatus = readJsonOr(path.join(dir, 'status.json'), {});
  const prevCurrent = readJsonOr(path.join(dir, 'current.json'), {});
  const prevBuild = Math.max(Number(prevStatus?.build) || 0, Number(prevCurrent?.build) || 0);
  const serving = Number(prevCurrent?.build) || 0;
  const n = prevBuild + 1;
  const at = new Date().toISOString();

  if (error || !source) {
    const msg = String(error?.message || error || 'empty server source').slice(0, 2000);
    const status = {
      state: 'failed', label, build: n, current: serving, serving, errors: [{ message: msg, file }], at,
    };

    writeJsonAtomic(path.join(dir, 'status.json'), status);

    return status;
  }
  const sha256 = crypto.createHash('sha256').update(source).digest('hex');

  if (prevCurrent?.sha256 === sha256 && serving > 0 && fs.existsSync(path.join(dir, 'builds', String(serving), 'server.mjs'))) {
    const same = {
      state: 'ok', label, build: serving, current: serving, serving, sha256, bytes: Buffer.byteLength(source), errors: [], at,
    };

    writeJsonAtomic(path.join(dir, 'status.json'), same);

    return same;
  }
  const buildDir = path.join(dir, 'builds', String(n));
  const entry = path.join(buildDir, 'server.mjs');

  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildDir, { recursive: true });
  fs.writeFileSync(entry, source, { mode: 0o600 });
  const check = spawnSync(process.execPath, ['--check', entry], { encoding: 'utf8', timeout: 30_000 });

  if (check.status !== 0) {
    fs.rmSync(buildDir, { recursive: true, force: true });
    const msg = String(check.stderr || check.error || 'node --check failed').trim().slice(0, 2000);
    const status = {
      state: 'failed', label, build: n, current: serving, serving, errors: [{ message: msg, file }], at,
    };

    writeJsonAtomic(path.join(dir, 'status.json'), status);

    return status;
  }
  const meta = {
    build: n, label, sha256, bytes: Buffer.byteLength(source), at,
  };

  writeJsonAtomic(path.join(buildDir, 'build.json'), meta);
  writeJsonAtomic(path.join(dir, 'current.json'), meta);
  const status = {
    state: 'ok', label, build: n, current: n, serving: n, sha256, bytes: meta.bytes, errors: [], at,
  };

  writeJsonAtomic(path.join(dir, 'status.json'), status);
  try {
    const nums = fs.readdirSync(path.join(dir, 'builds')).filter((x) => /^\d+$/.test(x)).map(Number).sort((a, b) => b - a);

    for (const old of nums.slice(KEEP_LIVE_BUILDS)) {
      if (old !== n) {
        fs.rmSync(path.join(dir, 'builds', String(old)), { recursive: true, force: true });
      }
    }
  } catch {}

  return status;
}

/**
 * Write `out` as a module exporting `name` = the shipped source, or with `--check` write nothing and
 * fail when the committed file is not what this would write.
 *
 * With `loader`, the server is shipped as dev-api is, `lean`: `loader.name` = the loader's shipped text, which
 * is what the ConfigMap's `server.mjs` becomes, and `name` = the server through gzipBase64, which the
 * loader reads from beside it.
 *
 * With `--live-out <dir>`, also writes the unpacked server into `<dir>/builds/<n>/server.mjs` for live
 * reload and records build failures in `<dir>/status.json` without moving `<dir>/current.json`.
 */
export async function generateServer({
  src, out, name, label, from, loader,
}) {
  const liveIdx = process.argv.indexOf('--live-out');
  const liveDir = liveIdx >= 0 ? process.argv[liveIdx + 1] : '';
  let source;

  try {
    source = await shippedSource(src, { lean: !!loader });
  } catch (e) {
    if (liveDir) {
      writeLiveServer({
        dir: liveDir, label, source: '', error: e, file: from?.source || '',
      });
    }
    throw e;
  }
  const exported = loader ? { [loader.name]: await shippedSource(loader.src), [name]: gzipBase64(source) } : { [name]: source };
  const sources = loader ? `${ from.source } and ${ from.loader }` : from.source;
  const generated = `// Generated by ${ from.script } from ${ sources }. Do not edit.
/* eslint-disable */
${ Object.entries(exported).map(([key, value]) => `export const ${ key } = ${ JSON.stringify(value) };`).join('\n') }
`;

  if (process.argv.includes('--check')) {
    process.exit(fs.readFileSync(out, 'utf8') === generated ? 0 : 1);
  }
  fs.writeFileSync(out, generated);
  if (liveDir) {
    writeLiveServer({
      dir: liveDir, label, source, file: from?.source || '',
    });
  }
  const shipped = loader ? `, shipped as a ${ exported[loader.name].length }-byte loader and a ${ exported[name].length }-byte payload` : '';

  console.log(`${ label }: ${ source.length } bytes (${ fs.statSync(src).size } on disk)${ shipped } -> ${ path.relative(process.cwd(), out) }`);
}
