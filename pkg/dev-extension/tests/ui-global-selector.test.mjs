// A scoped style's `:global(x) y` is not "y inside x": Vue keeps `x` and drops the rest, so the rule lands on x
// itself, everywhere, for as long as the extension is loaded. `:global(body.theme-dark) .ui-hero::after
// { opacity: 0.4 }` shipped as `body.theme-dark { opacity: .4 }` and dimmed all of Rancher in dark mode (2026-12-03).
// A theme's difference is a token on body (design/tokens.css), never a :global selector.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function vueFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      vueFiles(full, out);
    } else if (entry.name.endsWith('.vue')) {
      out.push(full);
    }
  }

  return out;
}

test('no scoped style puts more selector after :global(...), which Vue would drop', () => {
  const found = [];

  for (const file of vueFiles(PKG)) {
    const styles = fs.readFileSync(file, 'utf8').match(/<style[^>]*\bscoped\b[^>]*>[\s\S]*?<\/style>/g) || [];

    for (const css of styles) {
      for (const m of css.matchAll(/:global\([^)]*\)[ \t]*[^\s,{]/g)) {
        found.push(`${ path.relative(PKG, file) }: ${ m[0] }`);
      }
    }
  }
  assert.deepEqual(found, [], 'a theme or a host class goes through a token on body instead');
});
