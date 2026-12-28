// One name, one member: an object that defines a key twice keeps the last and says nothing. My Work's "Couldn't read
// GitHub · Try again" ran a card's snooze retry that way, and so did nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { babelParse, parse } from '@vue/compiler-sfc';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The scripts of the package: components, and the plain modules TypeScript does not check. */
const files = fs.readdirSync(PKG, { recursive: true })
  .filter((file) => /\.(vue|mjs)$/.test(file) && !/(^|\/)(node_modules|tests|dist)\//.test(file) && !/\.generated\./.test(file));

/** Every key given twice in one object literal of `code`, with its line. */
function twice(code) {
  const out = [];
  const walk = (node) => {
    if (!node || typeof node.type !== 'string') {
      return;
    }
    if (node.type === 'ObjectExpression') {
      const seen = new Set();

      for (const p of node.properties.filter((one) => one.key && !one.computed && !['get', 'set'].includes(one.kind))) {
        const name = String(p.key.name ?? p.key.value);

        if (seen.has(name)) {
          out.push(`${ name } (line ${ p.loc.start.line } of the script)`);
        }
        seen.add(name);
      }
    }
    for (const value of Object.values(node)) {
      (Array.isArray(value) ? value : [value]).forEach((one) => one && typeof one === 'object' && walk(one));
    }
  };

  walk(babelParse(code, { sourceType: 'module', plugins: ['typescript'], errorRecovery: true }).program);

  return out;
}

test('no object in a component or a module gives one key twice', { timeout: 60_000 }, () => {
  assert.ok(files.length > 100, 'the package\'s scripts were found');
  const found = files.flatMap((file) => {
    const text = fs.readFileSync(path.join(PKG, file), 'utf8');
    const { script, scriptSetup } = file.endsWith('.vue') ? parse(text, { filename: file }).descriptor : { script: { content: text } };

    return [script, scriptSetup].filter(Boolean).flatMap((block) => twice(block.content).map((what) => `${ file }: ${ what }`));
  });

  assert.deepEqual(found, []);
});
