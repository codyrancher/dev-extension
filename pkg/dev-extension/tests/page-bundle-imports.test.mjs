// What the page bundles, followed from its entry as webpack follows it: every module has to be there, and none may be
// one of Node's. The services' code is Node's and the page shares some of it, so an import added to a shared file, or a
// component that reads a service's file for one function, can bring one in. The suite runs in Node, where it resolves,
// and only the release's own build failed on it (0.3.1070's note editor, through dev-api/strata-store.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules, createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ts = createRequire(import.meta.url)('typescript');
const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENDINGS = ['', '.ts', '.mjs', '.js', '.vue', '/index.ts', '/index.mjs', '/index.js'];
const isNode = (name) => name.startsWith('node:') || builtinModules.includes(name);

/** The module `from` names in the package, null for a package's own, '' for one that is not there. */
function resolved(file, from) {
  if (!/^\.\.?(\/|$)/.test(from)) {
    return null;
  }
  const at = path.resolve(path.dirname(file), from.replace(/[?].*$/, ''));

  return ENDINGS.map((end) => at + end).find((f) => fs.existsSync(f) && fs.statSync(f).isFile()) || '';
}

/** What a module imports when it is built: its imports, re-exports, `import()`s and `require`s, none that are only types. */
function importsOf(file, source) {
  const code = file.endsWith('.vue') ? [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n') : source;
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

  visit(ts.createSourceFile(`${ file }.ts`, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS));

  return found;
}

/** Every module reached from `entry`, each with who asked for it, and what is wrong on the way. */
function walk(entry, read = (f) => fs.readFileSync(f, 'utf8')) {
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

test('the page bundles none of Node\'s modules, and every module it names is there', () => {
  const { files, wrong } = walk(path.join(PKG, 'index.ts'));

  assert.deepEqual(wrong, []);
  // It went the whole way: pages, components, and the files the page shares with the services.
  assert.ok(files.length > 600, `${ files.length } modules`);
  for (const file of ['components/strata/NoteEditor.vue', 'dev-api/strata-markdown.mjs', 'chat-conversation.ts', 'pages/Strata.vue']) {
    assert.ok(files.includes(file) || !fs.existsSync(path.join(PKG, file)), `${ file } is reached`);
  }
});

test('the walk finds one of Node\'s behind a component, and says the way to it', () => {
  const entry = path.join(PKG, 'index.ts');
  const editor = path.join(PKG, 'components', 'strata', 'NoteEditor.vue');
  const read = (f) => (f === entry ? "const a = `import x from 'node:fs'`; // import 'node:os'\nimport type { T } from 'node:http';\nexport const e = () => require('./components/strata/NoteEditor.vue');"
    : f === editor ? "<script>\nimport { strataOpen } from '../../dev-api/strata-store.mjs';\n</script>" : fs.readFileSync(f, 'utf8'));

  assert.deepEqual(walk(entry, read).wrong, ['index.ts > components/strata/NoteEditor.vue > dev-api/strata-store.mjs > node:crypto']);
});
