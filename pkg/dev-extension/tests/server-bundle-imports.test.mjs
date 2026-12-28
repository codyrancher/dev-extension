// scripts/server-bundle.mjs: every file a server imports is in what the pod is given, since it is given one file. An
// import that was left in parsed, passed the generator, and would have stopped the pod as it started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inlineModules } from '../../../scripts/server-bundle.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-bundle-'));

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function tree(files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }

  return path.join(dir, 'api', 'server.mjs');
}

test('a module beside the server, above it, or in a folder is inlined, once however many import it', () => {
  const server = tree({
    'api/server.mjs':     'import { one } from \'./one.mjs\';\nimport { two } from \'../hooks/deep/two.mjs\';\nimport {\n  three,\n} from \'../three.mjs\';\n\none(two(three));\n',
    'api/one.mjs':        'import { three } from \'../three.mjs\';\n\nexport const one = (x) => x + three;\n',
    'hooks/deep/two.mjs': 'export const two = (x) => x;\n',
    'three.mjs':          'export const three = 3;\n',
  });
  const text = inlineModules(server);

  assert.doesNotMatch(text, /^import/m);
  for (const name of ['one', 'two', 'three']) {
    assert.equal(text.split(`const ${ name } =`).length, 2, name);
  }
});

test('an import that cannot be inlined stops the generator, naming the line', () => {
  for (const line of ['import two from \'../hooks/two.mjs\';', 'import \'./two.mjs\';', 'import {\n  two,\n} from "./two.mjs";', 'import * as two from \'./two.mjs\';']) {
    assert.throws(() => inlineModules(tree({ 'api/server.mjs': `${ line }\n` })), /server\.mjs: ".*two\.mjs.*" cannot be inlined/, line);
  }
  assert.doesNotThrow(() => inlineModules(tree({ 'api/server.mjs': 'import fs from \'node:fs\';\nconst text = "import x from \'./x.mjs\'";\n' })));
});

test('every server that ships as one file has all of its modules in it', () => {
  for (const name of ['dev-api', 'ext-api', 'ui-aggregator-api']) {
    assert.doesNotMatch(inlineModules(path.join(PKG, name, 'server.mjs')), /^import\b[^\n]*['"]\.\.?\//m, name);
  }
});
