// One TypeScript module of the page, run over stand-ins for what it imports.
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** `exported` of `file`; an import with no stand-in in `deps` throws where it is used, and `load` answers a dynamic one. */
export function moduleOf(file, deps, exported) {
  const names = new Set();
  const source = stripTypeScriptTypes(fs.readFileSync(path.join(PKG, file), 'utf8')).replace(/^import\s*(?:([\s\S]*?)\s*from\s*)?'[^']+';$/gm, (all, what) => {
    for (const name of (what || '').replace(/[{}]/g, '').split(',')) {
      names.add(name.trim().split(/\s+as\s+/).pop());
    }

    return '';
  }).replace(/^export /gm, '').replace(/await import\('([^']+)'\)/g, 'await load(\'$1\')');

  names.delete('');
  const given = { load: async() => ({}), ...deps };
  const all = [...new Set([...names, ...Object.keys(given)])];

  return new Function(...all, `${ source }\nreturn { ${ exported.join(', ') } };`)(...all.map((n) => given[n]));
}
