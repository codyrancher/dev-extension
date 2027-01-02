// Multi-user phase 3, N=44: every dev-api route the page's own modules name, with where each is named. B's census
// (tests/mu-p3-user-routes.mjs) was made with this scan and read by hand; multiuser-p3-user-routes.test.mjs runs it
// again so that a call added later meets the same rule. A static scan: every string and template literal is read, a
// `${ CONST }` the page defines as a plain string is put in, any other hole is tried with sample segments, and what
// comes out is matched against server.mjs's two route tables.
import fs from 'node:fs';
import path from 'node:path';

import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';

/** server.mjs's `routes` table and the handler's own `handlerRoutes`, as `{ method, source, re, cls }`. */
export function pageRoutesTables(rawServer) {
  const server = rawServer.replace(/convRoute\((?:'([^']*)')?\)/g, (_, suffix = '') => `/^\\/conversations\\/${ CONV_ID_PATTERN }${ suffix.replace(/\//g, '\\/') }$/`);
  const at = server.indexOf('\nconst routes = [\n');
  const lines = server.slice(at, server.indexOf('\n];\n', at)).split('\n').slice(2);
  const routes = [];

  for (const line of lines) {
    const start = /^ {2}\['(GET|POST|PUT|PATCH|DELETE)', \/(\^.*?\$)\/, /.exec(line);

    if (start) {
      routes.push({
        method: start[1], source: start[2], re: new RegExp(start[2]), lines: [line],
      });
    } else if (routes.length) {
      routes[routes.length - 1].lines.push(line);
    }
  }
  for (const r of routes) {
    const body = r.lines.filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l));

    r.cls = /, '([^']*)'\],?$/.exec(body[body.length - 1])?.[1];
    delete r.lines;
  }
  const hat = server.indexOf('\nconst handlerRoutes = [\n');
  const handler = [...server.slice(hat, server.indexOf('\n];\n', hat)).matchAll(/^ {2}\{ method: '(GET|POST)', pattern: \/(\^.*?\$)\/, cls: '([^']*)' \},$/gm)]
    .map(([, method, source, cls]) => ({
      method, source, re: new RegExp(source), cls,
    }));

  return [...handler, ...routes];
}

/** Each hole's sample segments: a name, a number, a conversation id, an agent's action, a Jira key, a repository, an event id. */
const SAMPLES = ['x1', '42', 'agent-1', 'start', 'AB-12', 'o/r', 'gh-0123456789ab'];

/**
 * The route a call's path reaches, as the guard finds it (null: none, so the guard's default `p`). `shape` has `{x}`
 * (or any `{name}`) for a hole; a pull request named by its repository is first made number-only, as prKeyedUrl does.
 */
export function pageRoutesFind(tables, method, shape) {
  const keyed = String(shape).replace(/^\/my-work\/pr\/\{[^}]*\}\/\{[^}]*\}\/\{[^}]*\}(?=\/|$)/, '/my-work/pr/{x}');
  const holes = (keyed.match(/\{[^}]*\}/g) || []).length;
  const combos = holes ? SAMPLES.flatMap((a) => (holes > 1 ? SAMPLES.flatMap((b) => (holes > 2 ? SAMPLES.map((c) => [a, b, c]) : [[a, b]])) : [[a]])) : [[]];

  for (const combo of combos) {
    let i = 0;
    const filled = keyed.replace(/\{[^}]*\}/g, () => combo[i++] ?? 'x1');
    // First match first, handler's own routes before the table, as the guard finds it (route-guard.mjs routeGuardFind).
    const found = tables.find((r) => r.method === method && r.re.test(filled));

    if (found) {
      return found;
    }
  }

  return null;
}

/** The page's own modules: everything the extension ships but its services, seeds, scripts and tests. */
export function pageRoutesFiles(pkg) {
  const skip = /(^|\/)(node_modules|\.shell|tests|dist|dist-pkg|e2e|dev-api|ext-api|ui-aggregator-api|seed|agent-seed|scripts|certs|\.mu-[a-z0-9-]+)(\/|$)|\.generated\.ts$/;

  return fs.readdirSync(pkg, { recursive: true }).map(String).filter((f) => !skip.test(f) && /\.(ts|mjs|js|vue)$/.test(f)).sort();
}

/** Every string and template literal of `text`, with its offsets: a small tokenizer that skips comments and regexes. */
export function pageRoutesLiterals(text) {
  const out = [];
  let i = 0;
  let prev = '';

  const readTemplate = (start) => {
    let j = start + 1;
    let raw = '';

    while (j < text.length && text[j] !== '`') {
      if (text[j] === '\\') {
        raw += text[j] + text[j + 1];
        j += 2;
        continue;
      }
      if (text[j] === '$' && text[j + 1] === '{') {
        let depth = 1;
        let k = j + 2;
        let expr = '';

        while (k < text.length && depth) {
          const c = text[k];

          if (c === '`') {
            const [inner, e] = readTemplate(k);

            expr += `\`${ inner }\``;
            k = e + 1;
            continue;
          }
          if (c === '\'' || c === '"') {
            let e = k + 1;

            while (e < text.length && text[e] !== c) {
              e += text[e] === '\\' ? 2 : 1;
            }
            expr += text.slice(k, e + 1);
            k = e + 1;
            continue;
          }
          if (c === '/' && /(?:^|[(,=:[!&|?{};+])\s*$/.test(expr)) {
            // A regex in the hole: a quote or a backtick in it opens nothing.
            let e = k + 1;

            for (let inClass = false; e < text.length && text[e] !== '\n' && (inClass || text[e] !== '/'); e += text[e] === '\\' ? 2 : 1) {
              inClass = text[e] === '[' || (inClass && text[e] !== ']');
            }
            expr += text.slice(k, e + 1);
            k = e + 1;
            continue;
          }
          if (c === '{') {
            depth++;
          } else if (c === '}') {
            depth--;
            if (!depth) {
              break;
            }
          }
          expr += c;
          k++;
        }
        raw += `\${${ expr }}`;
        j = k + 1;
        continue;
      }
      raw += text[j];
      j++;
    }

    return [raw, j];
  };

  while (i < text.length) {
    const c = text[i];

    if (c === '/' && text[i + 1] === '/') {
      i = text.indexOf('\n', i);
      if (i < 0) {
        break;
      }
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 2;
      continue;
    }
    if (c === '/' && /[(,=:[!&|?{};+]|^$|return/.test(prev)) {
      let j = i + 1;
      let inClass = false;

      while (j < text.length && text[j] !== '\n') {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text[j] === '[') {
          inClass = true;
        } else if (text[j] === ']') {
          inClass = false;
        } else if (text[j] === '/' && !inClass) {
          break;
        }
        j++;
      }
      i = j + 1;
      prev = '/';
      continue;
    }
    if (c === '\'' || c === '"') {
      let j = i + 1;

      while (j < text.length && text[j] !== c && text[j] !== '\n') {
        j += text[j] === '\\' ? 2 : 1;
      }
      out.push({ at: i, end: j, raw: text.slice(i + 1, j) });
      i = j + 1;
      prev = 'x';
      continue;
    }
    if (c === '`') {
      const [raw, j] = readTemplate(i);

      out.push({ at: i, end: j, raw });
      i = j + 1;
      prev = 'x';
      continue;
    }
    if (!/\s/.test(c)) {
      prev = /[A-Za-z0-9_$]/.test(c) ? (text.slice(Math.max(0, i - 5), i + 1).endsWith('return') ? 'return' : 'x') : c;
    }
    i++;
  }

  return out;
}

/** The function (or method, or const) a line of `text` is in, as `{ line, fn }`, read upward from `at`. */
export function pageRoutesWhere(text, at) {
  const before = text.slice(0, at).split('\n');

  for (let k = before.length - 1; k >= 0; k--) {
    const l = before[k];
    const m = /^(?:export )?(?:default )?(?:async )?function\*? ?([A-Za-z0-9_$]+)\s*\(/.exec(l) ||
      /^(?:export )?const ([A-Za-z0-9_$]+)\s*(?::[^=]*)?=\s*(?:sharedRead\()?(?:async\s*)?(?:\([^)]*\)|[a-z]+)\s*(?::[^=]*)?=>/.exec(l) ||
      /^ {2,4}(?:async )?([A-Za-z0-9_$]+)\s*\([^)]*\)\s*(?::[^{]*)?\{\s*$/.exec(l) ||
      /^ {2,4}([A-Za-z0-9_$]+): (?:async )?(?:function|\()/.exec(l) ||
      /^(?:export )?const ([A-Za-z0-9_$]+)\s*(?::[^=]*)?=/.exec(l);

    if (m && !['if', 'for', 'while', 'switch', 'catch', 'return'].includes(m[1])) {
      return { line: before.length, fn: m[1] };
    }
  }

  return { line: before.length, fn: '(top)' };
}

const HOLE = '\u0000';

/**
 * The routes the page names: `{ method, source, cls, guessed, shape, sites: ['file:line:fn'] }`, one per route. A call
 * whose `method:` is not in the same statement is tried as each method in turn, GET first (`guessed`).
 */
export function pageRoutes(pkg) {
  const tables = pageRoutesTables(fs.readFileSync(path.join(pkg, 'dev-api', 'server.mjs'), 'utf8'));
  const find = (method, p) => tables.find((r) => r.method === method && r.re.test(p));
  const files = pageRoutesFiles(pkg);
  const texts = Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(pkg, f), 'utf8')]));
  const consts = {};

  for (const text of Object.values(texts)) {
    for (const m of text.matchAll(/^(?:export )?const ([A-Z][A-Z0-9_]*) = '([^'\n]*)';/gm)) {
      consts[m[1]] ??= m[2];
    }
  }
  Object.assign(consts, { DEV_API: '', PASS: '/agents-api', DEV_API_PREFS: '/prefs/' });
  const normalize = (raw) => raw.replace(/\$\{\s*([^}]*?)\s*\}/g, (all, expr) => {
    if (/^devApiOn\(/.test(expr)) {
      return '';
    }

    return /^[A-Z][A-Z0-9_]*$/.test(expr) && expr in consts ? consts[expr] : HOLE;
  });
  const found = new Map();

  for (const [f, text] of Object.entries(texts)) {
    for (const lit of pageRoutesLiterals(text)) {
      const n = normalize(lit.raw).split('?')[0].split('#')[0];

      if (!n.startsWith('/') || n.startsWith('//') || n.startsWith(HOLE) || (n === '/' && !/DEV_API/.test(lit.raw))) {
        continue;
      }
      if (/^\/(v1|v3|k8s|api|apis|dashboard|dev\/|c\/|assets|img|_nuxt|meta)\b/.test(n)) {
        continue;
      }
      const statement = text.slice(lit.end, lit.end + 300).split(/;\n|\n\s*\n/)[0];
      const asked = /method:\s*'(GET|POST|PUT|PATCH|DELETE)'/.exec(statement);
      const methods = asked ? [asked[1]] : ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
      let hit = null;

      for (const method of methods) {
        for (const s of ['x1', '42', 'o/r', 'x1/x2', 'gh-0123456789ab']) {
          const filled = n.split(HOLE).join(s);
          const r = find(method, filled.replace(/\/$/, '') || '/') || find(method, filled);

          if (r) {
            hit = { method, r };
            break;
          }
        }
        if (hit) {
          break;
        }
      }
      if (!hit) {
        continue;
      }
      const w = pageRoutesWhere(text, lit.at);
      const key = `${ hit.method } ${ hit.r.source }`;

      if (!found.has(key)) {
        found.set(key, {
          method: hit.method, source: hit.r.source, cls: hit.r.cls, guessed: !asked, shape: n.split(HOLE).join('{x}'), sites: [],
        });
      }
      found.get(key).sites.push(`${ f }:${ w.line }:${ w.fn }`);
    }
  }

  return [...found.values()].sort((a, b) => a.shape.localeCompare(b.shape) || a.method.localeCompare(b.method));
}
