// What the page bundles, followed from its entry as webpack follows it: every module has to be there, and none may be
// one of Node's. The services' code is Node's and the page shares some of it, so an import added to a shared file, or a
// component that reads a service's file for one function, can bring one in. The suite runs in Node, where it resolves,
// and only the release's own build failed on it (0.3.1070's note editor, through dev-api/strata-store.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PKG, walk } from './page-modules.mjs';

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
