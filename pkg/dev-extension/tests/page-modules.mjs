// The page's modules, followed from an entry as webpack follows them: what a test about the whole page walks.
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules, createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const ts = createRequire(import.meta.url)('typescript');
export const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENDINGS = ['', '.ts', '.mjs', '.js', '.vue', '/index.ts', '/index.mjs', '/index.js'];
const isNode = (name) => name.startsWith('node:') || builtinModules.includes(name);

/** The module `from` names in the package, null for a package's own, '' for one that is not there. */
export function resolved(file, from) {
  if (!/^\.\.?(\/|$)/.test(from)) {
    return null;
  }
  const at = path.resolve(path.dirname(file), from.replace(/[?].*$/, ''));

  return ENDINGS.map((end) => at + end).find((f) => fs.existsSync(f) && fs.statSync(f).isFile()) || '';
}

/** A module's code as a tree; a component's is its script. */
export function parsed(file, source = fs.readFileSync(file, 'utf8')) {
  const code = file.endsWith('.vue') ? [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n') : source;

  return ts.createSourceFile(`${ file }.ts`, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
}

/** What a module imports when it is built: its imports, re-exports, `import()`s and `require`s, none that are only types. */
function importsOf(file, source) {
  const found = [];
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const names = node.importClause?.namedBindings?.elements || node.exportClause?.elements;
      const onlyTypes = node.isTypeOnly || node.importClause?.isTypeOnly || (!node.importClause?.name && names?.length && names.every((n) => n.isTypeOnly));

      if (!onlyTypes) {
        found.push(node.moduleSpecifier.text);
      }
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.text === 'require')
      && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };

  visit(parsed(file, source));

  return found;
}

/** Every module reached from `entry`, each with who asked for it, and what is wrong on the way. */
export function walk(entry, read = (f) => fs.readFileSync(f, 'utf8')) {
  const by = new Map([[entry, '']]);
  const wrong = [];
  const chain = (f) => (f ? [...chain(by.get(f)), path.relative(PKG, f)] : []);

  for (const file of by.keys()) {
    if (!/\.(ts|mjs|js|vue)$/.test(file)) {
      continue;
    }
    for (const from of importsOf(file, read(file))) {
      const to = resolved(file, from);

      if (isNode(from) || to === '') {
        wrong.push(`${ chain(file).join(' > ') } > ${ from }${ to === '' ? ' (not there)' : '' }`);
      } else if (to && !by.has(to)) {
        by.set(to, file);
      }
    }
  }

  return { files: [...by.keys()].map((f) => path.relative(PKG, f)), wrong };
}
