// Names the page learns after it has loaded: the aggregated API's group and Workbench's folders on the node, which
// install-names.ts chooses from what the cluster has. They are `export let`s, so whoever reads one when it is asked for has
// the cluster's; a constant made from one while its file loads keeps the first installations' for good. That gave
// `workbench-user` and five more roles the wrong group on every newer installation, and everyone who is not an
// administrator lost Workbench with the update (found on the test Rancher, 2026-12-28; never released).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL, uiAggUseGroup } from '../ui-aggregator-api/names.mjs';
import { uiAggregatorObjects, workbenchAccessObjects } from '../ui-aggregator-install.mjs';
import { PKG, parsed, resolved, ts, walk } from './page-modules.mjs';

for (const [chosen, other] of [[UI_AGG_GROUP_NEUTRAL, UI_AGG_GROUP_FIRST], [UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL]]) {
  test(`what is installed names the group the cluster has, ${ chosen }, and never the other`, () => {
    uiAggUseGroup(chosen);
    const objects = { ...uiAggregatorObjects({ namespace: 'dev-system' }), ...workbenchAccessObjects({ namespace: 'dev-system' }) };
    const rules = Object.values(objects).flatMap((o) => (typeof o === 'object' && Array.isArray(o?.rules) ? o.rules : []))
      .filter((rule) => rule.apiGroups?.some((group) => [chosen, other].includes(group)));

    assert.ok(rules.length >= 17, `${ rules.length } rules of the group`);
    assert.deepEqual(rules.filter((rule) => rule.apiGroups.includes(other)), []);
    assert.ok(objects.workbenchUserRole.rules.some((rule) => rule.resources.includes('devapis/proxy') && rule.apiGroups.includes(chosen)), 'someone who is not an administrator can call dev-api');
  });
}

const isFunction = (node) => ts.isFunctionLike(node) && !ts.isTypeNode(node);

/** The names a tree reads, a property's own and a type's left out; `whole` goes into its functions too. */
function read(tree, whole, found = []) {
  const visit = (node) => {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      return;
    }
    if (isFunction(node) && !whole) {
      return;
    }
    if (ts.isIdentifier(node)) {
      found.push(node.text);
    } else if (ts.isPropertyAccessExpression(node)) {
      visit(node.expression);
    } else if (ts.isPropertyAssignment(node)) {
      if (ts.isComputedPropertyName(node.name)) {
        visit(node.name);
      }
      visit(node.initializer);
    } else {
      ts.forEachChild(node, visit);
    }
  };

  ts.isSourceFile(tree) ? tree.statements.forEach(visit) : visit(tree);

  return found;
}

/** Every module as `{ late, functions, names }`: its `export let`s, its own functions, and whose each imported name is. */
function modules(files) {
  // A `<script setup>` runs when its component is shown, by when the cluster has been asked.
  const onLoad = (f) => /\.(ts|mjs|vue)$/.test(f) && !/generated/.test(f) && !(f.endsWith('.vue') && /<script[^>]*\ssetup\b/.test(fs.readFileSync(path.join(PKG, f), 'utf8')));

  return new Map(files.filter(onLoad).map((name) => {
    const file = path.join(PKG, name);
    const tree = parsed(file);
    const late = new Set();
    const functions = new Map();
    const names = new Map();

    for (const node of tree.statements) {
      if (ts.isVariableStatement(node)) {
        const exported = node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

        for (const { name: at, initializer } of node.declarationList.declarations) {
          if (exported && (node.declarationList.flags & ts.NodeFlags.Let) && ts.isIdentifier(at)) {
            late.add(at.text);
          } else if (initializer && isFunction(initializer) && ts.isIdentifier(at)) {
            functions.set(at.text, initializer);
          }
        }
      } else if (ts.isFunctionDeclaration(node) && node.name) {
        functions.set(node.name.text, node);
      } else if (ts.isImportDeclaration(node)) {
        const to = resolved(file, node.moduleSpecifier.text);

        for (const el of (to && node.importClause?.namedBindings?.elements) || []) {
          names.set(el.name.text, `${ path.relative(PKG, to) }#${ (el.propertyName || el.name).text }`);
        }
      }
    }

    return [name, { tree, late, functions, names }];
  }));
}

/** Where a module reads a late name while it loads, itself or through a function it calls then. */
function readTooSoon(all) {
  const late = new Set([...all].flatMap(([file, m]) => [...m.late].map((name) => `${ file }#${ name }`)));
  const keyOf = (file, m, name) => (m.names.get(name) || (m.functions.has(name) || m.late.has(name) ? `${ file }#${ name }` : ''));
  let before = -1;

  // A function that reads one is as late as what it reads, and so is one that calls it.
  while (before !== late.size) {
    before = late.size;
    for (const [file, m] of all) {
      for (const [name, body] of m.functions) {
        if (!late.has(`${ file }#${ name }`) && read(body, true).some((n) => late.has(keyOf(file, m, n)))) {
          late.add(`${ file }#${ name }`);
        }
      }
    }
  }
  const wrong = [];

  for (const [file, m] of all) {
    const called = new Set();
    const calls = (node) => {
      if (isFunction(node)) {
        return;
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        called.add(node.expression.text);
      }
      ts.forEachChild(node, calls);
    };

    m.tree.statements.forEach(calls);
    for (const name of new Set(read(m.tree, false))) {
      const key = keyOf(file, m, name);
      const isName = [...all].some(([f, other]) => other.late.has(key.slice(f.length + 1)) && key === `${ f }#${ key.slice(f.length + 1) }`);

      // Its own file gives a name its first value; a function handed on is not a call.
      if (late.has(key) && !m.late.has(name) && (isName || called.has(name))) {
        wrong.push(`${ file }: ${ name }`);
      }
    }
  }

  return { wrong, late };
}

/** What may: the ways a name is given and followed, and two values that are made again once it is known. */
const MAY = [
  // Run now and again at each choice.
  'install-state.ts: uiAggOnGroup', 'ui-aggregator-read.mjs: uiAggOnGroup', 'ui-aggregator-stream.mjs: uiAggOnGroup', 'ui-aggregator.ts: uiAggOnGroup',
  // The first value of all, or the one its Deployment gives the process.
  'ui-aggregator-api/names.mjs: uiAggUseGroup',
  // Setup's row for the API, which its uiAggOnGroup writes again.
  'install-state.ts: UI_AGG_APISERVICE',
  // Only hands on what the setup steps call when they are pressed.
  'setup-status.ts: withStarts',
];

test('nothing the page loads reads such a name, itself or through a function it calls, before the cluster has been asked', () => {
  const { wrong, late } = readTooSoon(modules(walk(path.join(PKG, 'index.ts')).files));

  assert.ok(late.has('ui-aggregator-api/names.mjs#UI_AGG_GROUP') && late.has('node-folders.mjs#NODE_AGENT'), 'the names are found');
  assert.ok(late.has('ui-aggregator-install.mjs#workbenchAccessObjects'), 'and what is made from them');
  assert.deepEqual(wrong.filter((w) => !MAY.includes(w)), []);
  assert.deepEqual(MAY.filter((m) => !wrong.includes(m)), [], 'each exception is still one');
});
