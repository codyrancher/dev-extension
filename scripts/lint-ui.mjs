#!/usr/bin/env node
// Standalone CLI linter for the Dev Extension UI component library architecture.
// Usage:
//   node scripts/lint-ui.mjs                           # lint all ui/ files + all non-allowlisted .vue files
//   node scripts/lint-ui.mjs pkg/dev-extension/pages/WorkspacesPage.vue
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..', 'pkg', 'dev-extension');
const { checkAppVueFile, checkUiLibraryFile, checkLibraryImports } = require(path.join(PKG, 'eslint', 'ui-library-rules.cjs'));
// Every secret goes in UiSecretInput (onboarding P3): its own module, so a test can run the rule without the linter.
const { secretInputIssues } = await import(path.join(PKG, 'eslint', 'secret-input-rule.mjs'));
// Nothing is handed a prop or an event it does not have, which Vue drops without a word: a module of its own, as above.
const { partAttrIssues } = await import(path.join(PKG, 'eslint', 'part-attrs-rule.mjs'));
// ── workspace design ── the catalog's own sources are the library, and may import what they wrap.
const catalog = JSON.parse(fs.readFileSync(path.join(PKG, 'ui', 'catalog.json'), 'utf8'));
const librarySources = new Set(Object.values({ ...catalog.layout, ...catalog.base }).map((entry) => entry.source));

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) {
    return out;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.name.endsWith('.vue') || entry.name.endsWith('.ts') || entry.name.endsWith('.mjs')) {
      out.push(full);
    }
  }

  return out;
}

const allowlist = new Set(JSON.parse(fs.readFileSync(path.join(PKG, 'ui', 'legacy-allowlist.json'), 'utf8')).files || []);
const explicit = process.argv.slice(2).map((p) => path.resolve(p));
const targets = explicit.length
  ? explicit
  : [
    ...walk(path.join(PKG, 'ui')),
    ...walk(path.join(PKG, 'pages')).filter((f) => f.endsWith('.vue')),
    ...walk(path.join(PKG, 'components')).filter((f) => f.endsWith('.vue') || f.endsWith('.ts')),
    // ── workspace design ── the resource views are feature files too, for the import rule.
    ...['edit', 'list', 'detail', 'promptRemove'].flatMap((dir) => walk(path.join(PKG, dir)).filter((f) => f.endsWith('.vue'))),
  ];

/**
 * No info or success banners (the notification rules: no info banners, and an action's result shows on its own
 * button): a UiBanner in a page or a feature component may only warn or report an error. Every file, allowlisted or
 * not. A banner with no color is UiBanner's default, info; a bound color counts when any literal it can take is
 * info or success.
 */
export function bannerColorIssues(src) {
  const issues = [];
  const open = /<UiBanner\b/g;
  let m;

  while ((m = open.exec(src))) {
    // The tag's attributes up to its closing `>`, skipping any `>` inside a quoted value (`length > 1`, `() => x`).
    let at = m.index + m[0].length;
    let quote = '';

    for (; at < src.length; at++) {
      const ch = src[at];

      if (quote) {
        quote = ch === quote ? '' : quote;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
    }
    const attrs = src.slice(m.index + m[0].length, at);
    const line = src.slice(0, m.index).split('\n').length;
    const fixed = /(?:^|\s)color="([^"]*)"/.exec(attrs);
    const bound = /(?:^|\s):color="([^"]*)"/.exec(attrs);
    let bad = '';

    if (fixed) {
      bad = ['info', 'success'].includes(fixed[1].trim()) ? fixed[1].trim() : '';
    } else if (bound) {
      bad = (/'(info|success)'/.exec(bound[1]) || [])[1] || '';
    } else {
      bad = 'info (no color, the default)';
    }
    if (bad) {
      issues.push({
        line, col: 1, rule: 'dev/no-info-banner', message: `UiBanner colored ${ bad }: an info or success banner is not allowed; say it on the button, in place, or in the inbox`,
      });
    }
  }

  return issues;
}

let total = 0;

for (const abs of targets) {
  const rel = path.relative(PKG, abs).replace(/\\/g, '/');
  const src = fs.readFileSync(abs, 'utf8');
  let issues = [];

  if (rel.startsWith('ui/')) {
    issues = checkUiLibraryFile(rel, src);
  } else if (rel.endsWith('.vue') && /^(components|pages)\//.test(rel) && (explicit.length || !allowlist.has(rel))) {
    issues = checkAppVueFile(rel, src);
  }
  // Every feature file, allowlisted or not: no way round the library by import (workspace design).
  if (!rel.startsWith('ui/')) {
    issues = [...issues, ...checkLibraryImports(rel, src, librarySources)];
  }
  if (/^(components|pages)\//.test(rel) && rel.endsWith('.vue')) {
    issues = [...issues, ...bannerColorIssues(src), ...secretInputIssues(src)];
  }
  // Every .vue file, the library's own and allowlisted ones too.
  if (rel.endsWith('.vue')) {
    issues = [...issues, ...partAttrIssues(abs, src)];
  }

  for (const v of issues) {
    total++;
    console.error(`${ rel }:${ v.line }:${ v.col }  error  ${ v.message }  (${ v.rule })`);
  }
}

if (total > 0) {
  console.error(`\nui-lint: ${ total } violation${ total === 1 ? '' : 's' } found.`);
  process.exit(1);
}
console.log(`ui-lint: 0 violations across ${ targets.length } files checked.`);
