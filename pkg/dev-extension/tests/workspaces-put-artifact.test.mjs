// A file from the person's own machine onto a ticket (JiraTriage) goes into the workspace through exec, whose command is
// a URL and one argument: a screenshot sent whole in it was refused past about 70 KB. It goes in pieces, as the artifact
// editor's save does. The commands are run here as the pod runs them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../workspace-tools.ts'), 'utf8');
const from = source.indexOf('/** Base64 goes into the pod this many characters at a time');
const body = stripTypeScriptTypes(source.slice(from)).replace(/^export /gm, '');

function workspace({ drop = -1 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'put-artifact-'));
  const sent = [];
  const asNode = async(target, script) => {
    sent.push(script);
    if (sent.length === drop) {
      return '';
    }

    return String(spawnSync('/bin/bash', ['-c', script], { env: { ...process.env, WS: root } }).stdout);
  };

  fs.mkdirSync(path.join(root, 'artifacts'));

  return {
    root, sent, ...new Function('asNode', 'workspaceTarget', 'b64', `${ body }\nreturn { putArtifact, saveArtifact };`)(asNode, async() => ({}), (text) => Buffer.from(text).toString('base64')),
  };
}

test('a picture of any everyday size arrives whole, in commands short enough for an address', async() => {
  const ws = workspace();
  const picture = Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 7919) % 256));
  const rel = await ws.putArtifact('w', 'my screen shot.png', picture.toString('base64'));

  assert.match(rel, /^artifacts\/review\/[a-z0-9]+-my-screen-shot\.png$/);
  assert.deepEqual(fs.readFileSync(path.join(ws.root, rel)), picture);
  assert.ok(Math.max(...ws.sent.map((script) => script.length)) < 4000);
});

test('a piece that never arrived leaves nothing behind and says so; a file too big to send is refused before any of it goes', async() => {
  const ws = workspace({ drop: 3 });

  await assert.rejects(ws.putArtifact('w', 'a.png', Buffer.alloc(20_000, 1).toString('base64')), /a\.png could not be written into w: it did not arrive whole/);
  assert.deepEqual(fs.readdirSync(path.join(ws.root, 'artifacts/review')), []);
  const big = workspace();

  await assert.rejects(big.putArtifact('w', 'film.mp4', Buffer.alloc(6 * 1024 * 1024).toString('base64')), /film\.mp4 is over 5 MB/);
  assert.deepEqual(big.sent, []);
});

test('the artifact editor\'s save still writes the whole text over the file, and refuses one that changed', async() => {
  const ws = workspace();
  const text = `${ 'é line of notes\n'.repeat(900) }end`;

  fs.writeFileSync(path.join(ws.root, 'artifacts/notes.md'), 'before');
  await ws.saveArtifact('w', 'notes.md', text);
  assert.equal(fs.readFileSync(path.join(ws.root, 'artifacts/notes.md'), 'utf8'), text);
  await assert.rejects(ws.saveArtifact('w', 'notes.md', 'again', 'abc'), { code: 'changed' });
});
