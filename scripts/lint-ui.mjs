#!/usr/bin/env node
// Standalone CLI linter for the Dev Extension UI component library architecture.
// Usage:
//   node scripts/lint-ui.mjs                           # lint all ui/ files + all non-allowlisted .vue files
//   node scripts/lint-ui.mjs pkg/dev-extension/pages/Workspaces.vue
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..', 'pkg', 'dev-extension');
const { checkAppVueFile, checkUiLibraryFile } = require(path.join(PKG, 'eslint', 'ui-library-rules.cjs'));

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
    ...walk(path.join(PKG, 'components')).filter((f) => f.endsWith('.vue')),
  ];

let total = 0;

for (const abs of targets) {
  const rel = path.relative(PKG, abs).replace(/\\/g, '/');
  const src = fs.readFileSync(abs, 'utf8');
  let issues = [];

  if (rel.startsWith('ui/')) {
    issues = checkUiLibraryFile(rel, src);
  } else if (rel.endsWith('.vue') && (explicit.length || !allowlist.has(rel))) {
    issues = checkAppVueFile(rel, src);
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
