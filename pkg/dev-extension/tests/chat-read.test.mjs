import { test } from 'node:test';
import assert from 'node:assert/strict';

import { chatReadScript } from '../chat-read.mjs';

const at = (over = {}) => chatReadScript({
  id: 'p-demo-1', off: 0, sub: '', soff: 0, nonce: 'n0nce123', projKey: '-workspaces-demo', cli: 'claude', ...over,
});

test('every value it is given reaches the script', () => {
  const s = at();

  assert.match(s, /ID="p-demo-1"/);
  assert.match(s, /N="n0nce123"/);
  assert.match(s, /OFF=0/);
  assert.ok(s.includes('-workspaces-demo'), 'the project directory');
});

test('the offsets are what make a read a delta rather than the whole file', () => {
  assert.match(at({ off: 4096 }), /OFF=4096/);
  assert.match(at({ soff: 77 }), /SOFF=77/);
});

test('a subagent is followed by id, and an empty one means the main conversation', () => {
  assert.match(at({ sub: 'agent-7' }), /SUB="agent-7"/);
  assert.match(at(), /SUB=""/);
});

test('the markers carry the nonce, which is the whole reason there is one', () => {
  // A transcript is a record of a conversation, and a conversation about this code quotes the
  // markers. Every marker has to carry the token, or a quoted one closes a block early.
  const s = at({ nonce: 'zz99' });
  const markers = s.match(/@@[A-Z]+-?\$?N?/g) || [];

  assert.ok(markers.length > 0, 'there are markers at all');
  assert.ok(s.includes('N="zz99"'), 'and the script is told the token');
  assert.ok(!/@@DATA\b(?!-)/.test(s.replace(/@@DATA-/g, '')), 'no bare marker without the nonce');
});

test('the two CLIs read different places, which is the only reason the branch exists', () => {
  const claude = at({ cli: 'claude' });
  const agy = at({ cli: 'agy' });

  assert.notEqual(claude, agy);
  assert.ok(claude.includes('-x claude'), 'liveness is the CLI\'s own process');
  assert.ok(agy.includes('-x agy'));
});

test('it is a string, not an array: both callers run it as one script', () => {
  assert.equal(typeof at(), 'string');
  assert.ok(at().includes('\n'), 'and it is many lines');
});

test('two reads with different nonces differ only by the nonce', () => {
  const a = at({ nonce: 'aaaa' });
  const b = at({ nonce: 'bbbb' });

  assert.equal(a.split('aaaa').join('X'), b.split('bbbb').join('X'));
});

test('no read carries more than the cap, and following the sizes it reports reads every byte once', async() => {
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { CHAT_READ_CAP } = await import('../chat-read.mjs');
  const { readFrames } = await import('../chat-frames.mjs');
  // The layout the script reads: the id file beside the home, the transcript under the project's directory.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-read-'));
  const home = path.join(root, 'home');
  const proj = path.join(home, '.claude', 'projects', '-workspaces-demo');

  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(path.join(root, 'sessions'));
  fs.writeFileSync(path.join(root, 'sessions', 'p-demo-1.id'), 'u1\n');
  // A short line, then three lines of most of a megabyte each - a turn's screenshots and the request blob
  // beside them - then another short one: well past the cap since the first read, and lines the cap cuts.
  const big = (c) => `{"type":"user","blob":"${ c.repeat(900_000) }"}\n`;
  const whole = `{"type":"user","n":1}\n${ big('a') }${ big('b') }${ big('c') }{"type":"user","n":2}\n`;
  const transcript = path.join(proj, 'u1.jsonl');
  const read = (off) => {
    const out = execFileSync('bash', ['-c', at({ off })], { env: { ...process.env, HOME: home }, maxBuffer: 16 * 1024 * 1024 }).toString();

    return readFrames(out, 'n0nce123');
  };

  try {
    fs.writeFileSync(transcript, '{"type":"user","n":0}\n');
    const first = read(0);
    let off = first.size;
    let got = '';

    fs.appendFileSync(transcript, whole);
    for (let reads = 0; off < 22 + whole.length; reads++) {
      assert.ok(reads < 10, 'it gets to the end');
      const r = read(off);

      assert.ok(r.data.length <= CHAT_READ_CAP, `a read of ${ r.data.length } bytes`);
      assert.equal(r.from, off);
      assert.equal(r.size, off + Buffer.byteLength(r.data), 'the size is where this read ended');
      got += r.data;
      off = r.size;
    }
    assert.equal(got, whole, 'joined, the reads are the transcript: no byte twice, none missed');
    assert.equal(read(off).data, null, 'caught up: nothing more');
    // The first read of a long transcript is still its tail, and a file shorter than the offset still says so.
    assert.equal(read(0).from, 22 + whole.length - CHAT_READ_CAP);
    fs.writeFileSync(transcript, '{"type":"user","n":0}\n');
    assert.equal(read(off).size, 22, 'a shorter file reports its own size, which the reader takes as a restart');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a transcript whose uuid lives in another project folder is found across projects, while traversal or glob uuids are rejected', async() => {
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { readFrames } = await import('../chat-frames.mjs');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-read-xproj-'));
  const home = path.join(root, 'home');
  const proj = path.join(home, '.claude', 'projects', '-workspace-conversations');
  const other = path.join(home, '.claude', 'projects', '-tmp');
  const sessions = path.join(root, 'sessions');
  const uuid = '48646f0e-ee93-4ee9-81c5-a08f0b3c2fab';
  const line = '{"type":"user","message":{"role":"user","content":"hello from cross-project"}}\n';

  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  fs.mkdirSync(sessions, { recursive: true });
  // Multiple unrelated transcripts in $PROJ so the single-file fallback does not trigger.
  fs.writeFileSync(path.join(proj, '11111111-0000-4000-8000-000000000001.jsonl'), '{"type":"user","n":1}\n');
  fs.writeFileSync(path.join(proj, '22222222-0000-4000-8000-000000000002.jsonl'), '{"type":"user","n":2}\n');
  fs.writeFileSync(path.join(other, `${ uuid }.jsonl`), line);

  const run = (idContent) => {
    fs.writeFileSync(path.join(sessions, 'p-demo-1.id'), `${ idContent }\n`);
    const script = at({ projKey: '-workspace-conversations' });
    const out = execFileSync('bash', ['-c', script], { env: { ...process.env, HOME: home } }).toString();

    return readFrames(out, 'n0nce123');
  };

  try {
    const found = run(uuid);

    assert.equal(found.file, path.join(other, `${ uuid }.jsonl`), 'resolves cross-project transcript');
    assert.equal(found.data, line, 'emits cross-project transcript turns');

    // Path traversal or glob characters in .id must never resolve a file.
    assert.equal(run(`../-tmp/${ uuid }`).file, '', 'rejects path traversal in uuid');
    assert.equal(run('*').file, '', 'rejects wildcard glob in uuid');

    // When $PROJ/$uuid.jsonl also exists, $PROJ takes precedence over other project folders.
    const localLine = '{"type":"user","message":{"role":"user","content":"local"}}\n';

    fs.writeFileSync(path.join(proj, `${ uuid }.jsonl`), localLine);
    const local = run(uuid);

    assert.equal(local.file, path.join(proj, `${ uuid }.jsonl`));
    assert.equal(local.data, localLine);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
