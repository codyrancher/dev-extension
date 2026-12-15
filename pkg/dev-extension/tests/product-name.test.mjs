/**
 * The product is called Workbench (the person, 2026-12-01: "We updated the name from `Dev` to `Workbench`; we should
 * make sure we update all of the copy a user reads with the new name"). This holds every word a person reads to it:
 * no copy names the product "Dev" again.
 *
 * What is read: every Vue template's text and attribute values (comments, test ids, classes and other internal
 * attributes left out), every string literal in a component's script and in the page's and the services' modules
 * (comments left out, since a comment is never shown), the announcements, the l10n values, the catalog's display
 * name and description (package.json and the chart template), and the READMEs. The internal names (the `dev`
 * product id, `dev-system`, `dev-extension`, `DEV_*`, routes, file names) are lowercase or joined to another word,
 * so the whole-word, capitalized `Dev` is the product's name wherever it is said.
 *
 * A legitimate use is an entry of ALLOWED below: the file, a piece of the source line it excuses, and why. An entry that
 * excuses nothing fails, so the list never outlives what it is for.
 *
 * `node --test pkg/dev-extension/tests/product-name.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.join(PKG, '..', '..');
const OLD_NAME = /\bDev\b/;

/** Uses of "Dev" that are not the product's name in copy. Paths are from the repository's root. */
const ALLOWED = [
  {
    file:   'pkg/dev-extension/tools.ts',
    text:   'Dev server',
    reason: 'The dev server tool: a server for development, not the product.',
  },
  {
    file:   'README.md',
    text:   '**Dev server:**',
    reason: 'The dev server tool in the Agent tools list: a server for development, not the product.',
  },
  {
    file:   'pkg/dev-extension/apps.ts',
    text:   'value: Dev browser',
    reason: 'The browser App template\'s window title: a change to the template re-renders every running browser tool, so it moves with a release that means to do that.',
  },
  {
    file:   'pkg/dev-extension/lte.ts',
    text:   'Dev extension',
    reason: 'The extension-live tool\'s own App and API description, which the owner\'s always-on live build is installed from; a change rewrites that App.',
  },
  {
    file:   'pkg/dev-extension/live-tool.mjs',
    text:   'Written by the Dev extension',
    reason: 'A code comment at the head of the files the live build tool writes (its vue.config.js and server), never shown.',
  },
  {
    file:   'pkg/dev-extension/workspace-config.ts',
    text:   'Written by the Dev extension',
    reason: 'A code comment at the head of the vue.config.js a workspace is given, never shown.',
  },
  {
    file:   'pkg/dev-extension/apps-rancher.ts',
    text:   /^#/,
    reason: 'YAML comments inside the Rancher App\'s template, never shown.',
  },
  {
    file:   'pkg/dev-extension/dev-api/release-runner.mjs',
    text:   'Dev extension release runner',
    reason: 'The git author of a release commit when the owner\'s identity is unset: an identity, pinned by livedev-phase5c.',
  },
  {
    file:   'pkg/dev-extension/dev-api/openapi.mjs',
    text:   'Dev extension API',
    reason: 'dev-api\'s OpenAPI title, named for the dev-extension package it is part of; an API document, not a page.',
  },
  {
    file:   'pkg/dev-extension/ext-api/ext-openapi.mjs',
    text:   'the Dev extension uses',
    reason: 'external-services-api\'s OpenAPI description, named for the dev-extension package; an API document, not a page.',
  },
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'tests', 'dist', 'dist-pkg', '.cache', '.shell'].includes(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }

  return out;
}

/** Line number of an index, from a list of line starts. */
function lineOf(starts, at) {
  let lo = 0;
  let hi = starts.length - 1;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;

    if (starts[mid] <= at) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return lo + 1;
}

function lineStarts(text) {
  const starts = [0];

  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      starts.push(i + 1);
    }
  }

  return starts;
}

const REGEX_BEFORE = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|in|of|delete|void|throw|new|yield|await))\s*$/;

/**
 * Every string literal in JavaScript or TypeScript from `start` to `end`, as `{ at, text }`: quoted strings whole, and
 * a template literal's text between its `${ }`s (whose code is read the same way). Comments and regular expressions
 * are stepped over, so neither is reported.
 */
export function stringLiterals(src, start = 0, end = src.length, out = []) {
  let i = start;

  while (i < end) {
    const c = src[i];
    const n = src[i + 1];

    if (c === '/' && n === '/') {
      while (i < end && src[i] !== '\n') {
        i++;
      }
    } else if (c === '/' && n === '*') {
      const close = src.indexOf('*/', i + 2);

      i = close < 0 ? end : close + 2;
    } else if (c === '\'' || c === '"') {
      const from = i + 1;

      i++;
      while (i < end && src[i] !== c && src[i] !== '\n') {
        i += src[i] === '\\' ? 2 : 1;
      }
      out.push({ at: from, text: src.slice(from, i) });
      i++;
    } else if (c === '`') {
      i++;
      let from = i;

      while (i < end && src[i] !== '`') {
        if (src[i] === '\\') {
          i += 2;
        } else if (src[i] === '$' && src[i + 1] === '{') {
          out.push({ at: from, text: src.slice(from, i) });
          const inner = i + 2;
          let depth = 1;

          i = inner;
          while (i < end && depth > 0) {
            if (src[i] === '{') {
              depth++;
            } else if (src[i] === '}') {
              depth--;
            } else if (src[i] === '`' || src[i] === '\'' || src[i] === '"') {
              // A string inside the expression: skip it here; the inner read below reports it.
              const q = src[i];

              i++;
              while (i < end && src[i] !== q && (q === '`' || src[i] !== '\n')) {
                i += src[i] === '\\' ? 2 : 1;
              }
            }
            i++;
          }
          stringLiterals(src, inner, i - 1, out);
          from = i;
        } else {
          i++;
        }
      }
      out.push({ at: from, text: src.slice(from, i) });
      i++;
    } else if (c === '/' && REGEX_BEFORE.test(src.slice(Math.max(start, i - 12), i))) {
      let inClass = false;

      i++;
      while (i < end && src[i] !== '\n') {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === '[') {
          inClass = true;
        } else if (src[i] === ']') {
          inClass = false;
        } else if (src[i] === '/' && !inClass) {
          break;
        }
        i++;
      }
      i++;
    } else {
      i++;
    }
  }

  return out;
}

/** Attributes that never reach a person: what code and tests find an element by, and how it is laid out. */
const INTERNAL_ATTRIBUTES = /^(?:data-testid|:?class|:?id|:?key|ref|:?name|:?to|:?href|:?src|:?icon|:?style|v-for|v-model|#.*)$/;

/** A Vue template's shown text, as `{ at, text }`: its text nodes and its attribute values, its comments left out. */
export function templateTexts(src) {
  const open = src.search(/<template[\s>]/);
  const close = src.lastIndexOf('</template>');

  if (open < 0 || close < open) {
    return [];
  }
  // Blank comments out rather than cutting them, so the indexes still point into the file.
  const body = src.slice(0, close).replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  const out = [];
  const tag = /<\/?[A-Za-z][\w.:-]*((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
  const attribute = /([^\s=>/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g;
  let last = open;
  let m;

  tag.lastIndex = open;
  while ((m = tag.exec(body))) {
    out.push({ at: last, text: body.slice(last, m.index) });
    last = m.index + m[0].length;
    const attrsAt = m.index + m[0].indexOf(m[1]);
    let a;

    attribute.lastIndex = 0;
    while ((a = attribute.exec(m[1]))) {
      if (a[2] !== undefined && !INTERNAL_ATTRIBUTES.test(a[1])) {
        out.push({ at: attrsAt + a.index, text: a[2] });
      }
    }
  }
  out.push({ at: last, text: body.slice(last) });

  return out;
}

/** The script blocks of a Vue file, as `[start, end]`. */
function scriptBlocks(src) {
  return [...src.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => {
    const start = m.index + m[0].indexOf('>') + 1;

    return [start, start + m[1].length];
  });
}

/** Every line where a file says "Dev" to a person, as `{ file, line, text }`, `text` being that source line. */
function hitsIn(file, pieces, src) {
  const starts = lineStarts(src);
  const out = new Map();

  for (const p of pieces) {
    for (const m of p.text.matchAll(new RegExp(OLD_NAME.source, 'g'))) {
      const line = lineOf(starts, p.at + m.index);

      out.set(line, { file, line, text: src.slice(starts[line - 1], starts[line] ?? src.length).trim() });
    }
  }

  return [...out.values()];
}

const rel = (f) => path.relative(REPO, f).split(path.sep).join('/');
const read = (f) => fs.readFileSync(f, 'utf8');

/** Whole-file copy: every line but a YAML comment. */
function lines(src, skipComments) {
  const out = [];
  let at = 0;

  for (const line of src.split('\n')) {
    if (!(skipComments && /^\s*#/.test(line))) {
      out.push({ at, text: line });
    }
    at += line.length + 1;
  }

  return out;
}

function everyHit() {
  const files = walk(PKG);
  const hits = [];

  for (const f of files) {
    const name = rel(f);

    if (f.endsWith('.vue')) {
      const src = read(f);
      const scripts = scriptBlocks(src).flatMap(([a, b]) => stringLiterals(src, a, b));

      hits.push(...hitsIn(name, [...templateTexts(src), ...scripts], src));
    } else if (/\.(?:ts|mjs|js)$/.test(f) && !/\.(?:generated|d)\.ts$/.test(f)) {
      const src = read(f);

      hits.push(...hitsIn(name, stringLiterals(src), src));
    } else if (/(?:^|\/)announcements\/[^/]+\.md$/.test(name) || /(?:^|\/)README\.md$/i.test(name)) {
      const src = read(f);

      hits.push(...hitsIn(name, lines(src, false), src));
    } else if (/(?:^|\/)l10n\/[^/]+\.ya?ml$/.test(name)) {
      const src = read(f);

      hits.push(...hitsIn(name, lines(src, true), src));
    }
  }

  // The catalog's card: the name and the sentence Rancher's Extensions page shows, from both places it is written.
  const pkgJson = path.join(PKG, 'package.json');
  const pkg = JSON.parse(read(pkgJson));

  for (const text of [pkg.rancher?.annotations?.['catalog.cattle.io/display-name'], pkg.description]) {
    if (OLD_NAME.test(text || '')) {
      hits.push({ file: rel(pkgJson), line: 0, text });
    }
  }
  for (const chart of ['Chart.yaml', 'values.yaml']) {
    const f = path.join(REPO, 'scripts', 'chart-template', chart);
    const src = read(f);

    hits.push(...hitsIn(rel(f), lines(src, true), src));
  }

  const root = path.join(REPO, 'README.md');

  hits.push(...hitsIn(rel(root), lines(read(root), false), read(root)));

  return hits;
}

test('the scanner reads what is shown and skips what is not', () => {
  const vue = [
    '<script>',
    '// Dev, in a comment.',
    'export default { computed: { a() { return `Remove Dev ${ x }`; }, b() { return /Dev/.test(y) ? \'one\' : \'two\'; } } };',
    '</script>',
    '<template>',
    '  <!-- Dev, in a comment -->',
    '  <Thing data-testid="Dev" title="Remove Dev" :label="`Open ${ name }`" />',
    '  <p>Dev is installed.</p>',
    '</template>',
  ].join('\n');
  const shown = [...templateTexts(vue), ...scriptBlocks(vue).flatMap(([a, b]) => stringLiterals(vue, a, b))]
    .filter((p) => OLD_NAME.test(p.text)).map((p) => p.text.trim());

  assert.deepEqual(shown.sort(), ['"Remove Dev"', 'Dev is installed.', 'Remove Dev'].sort());
});

test('no copy a person reads names the product "Dev"', () => {
  const hits = everyHit();
  const excused = new Set();
  const left = hits.filter((h) => {
    const entry = ALLOWED.findIndex((a) => a.file === h.file && (a.text instanceof RegExp ? a.text.test(h.text) : h.text.includes(a.text)));

    if (entry >= 0) {
      excused.add(entry);
    }

    return entry < 0;
  });

  assert.deepEqual(left.map((h) => `${ h.file }:${ h.line }: ${ h.text }`), [], 'the product is Workbench: say "Workbench", or reword so the sentence reads well without a name');

  const idle = ALLOWED.filter((_, i) => !excused.has(i)).map((a) => `${ a.file }: ${ a.text }`);

  assert.deepEqual(idle, [], 'an allowlist entry that excuses nothing is taken out');
  for (const a of ALLOWED) {
    assert.ok(a.reason.length >= 20, `${ a.file }: a reason of 20 or more characters`);
  }
});
