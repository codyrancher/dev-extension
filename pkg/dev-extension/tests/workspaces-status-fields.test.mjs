// What dev-api says of a workspace has to reach the page whole. fromServer (workspace-status.ts) names every field it
// takes, so one dev-api started sending and the page never named was dropped in silence: `pushedSince`, which the rail's
// Submitted stage and "See the new commits" are drawn from, and `committed`, which First steps finishes a fix on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, head);

  return text.slice(start, text.indexOf('\n}', start) + 2);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-fields-'));
const file = path.join(dir, 'from-server.ts');

fs.writeFileSync(file, ['type Json = any; type WorkspaceStatus = any; type AgentState = string;', fnOf(read('workspace-status.ts'), 'function fromServer('), 'export { fromServer };'].join('\n'));
const { fromServer } = await import(pathToFileURL(file).href);

fs.rmSync(dir, { recursive: true, force: true });

test('a push since your review, and commits made in a fix, reach the page', () => {
  assert.equal(fromServer({ pushedSince: true }).pushedSince, true);
  assert.equal(fromServer({}).pushedSince, false);
  assert.equal(fromServer({ committed: true }).committed, true);
  assert.equal(fromServer({ committed: false }).committed, false);
});

test('a dev-api that does not say whether there are commits is not read as saying there are none', () => {
  assert.equal(fromServer({}).committed, undefined);
});

test('every field dev-api puts in a review\'s or a fix\'s status is one the page takes', () => {
  const derive = fnOf(read('dev-api/server.mjs'), 'function deriveWorkspaceStatus(');
  const status = derive.slice(derive.lastIndexOf('status: {'), derive.indexOf('write: write'));
  const sent = [...status.matchAll(/^ {6}([a-zA-Z]+)(?::|,$)/gm)].map((m) => m[1]);
  const taken = Object.keys(fromServer({}));

  assert.ok(sent.includes('pushedSince') && sent.includes('committed'), 'the slice is the status');
  assert.deepEqual(sent.filter((key) => !taken.includes(key)), []);
});
