// A review's findings are a file an agent may also edit by hand. One that no longer parses reads as no findings, and the
// next change in the panel used to replace it: every finding gone. It is kept beside the new file now.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { reviewDocsFor } from '../dev-api/review-docs.mjs';

const REPO = 'fake-org/fake-repo';

test('findings that do not parse are kept aside when the document is written; a good file leaves nothing behind', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-unreadable-'));

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const docs = reviewDocsFor({
    fs, path, root: () => root, workspacesRoot: root, workspaceRepo: () => '', defaultRepo: REPO, now: () => 1234,
  });

  docs.write(REPO, 7, 'comments.json', [{ id: 1 }]);
  docs.write(REPO, 7, 'comments.json', [{ id: 1 }, { id: 2 }]);
  const dir = path.join(root, fs.readdirSync(root).find((name) => name.endsWith('pr-7')), 'review');

  assert.deepEqual(fs.readdirSync(dir), ['comments.json']);
  const broken = '[{"id":1},{"id":2},]';

  fs.writeFileSync(path.join(dir, 'comments.json'), broken);
  docs.write(REPO, 7, 'comments.json', [{ id: 3 }]);
  assert.deepEqual(docs.read(REPO, 7, 'comments.json'), [{ id: 3 }]);
  assert.equal(fs.readFileSync(path.join(dir, 'comments.json.unreadable-1234'), 'utf8'), broken);
});
