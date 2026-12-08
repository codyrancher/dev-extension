// dev-api's entry point: what its ConfigMap carries as `server.mjs`, and what the Deployment's
// `node /seed/server.mjs` starts. The server itself sits beside it in the same mount as
// `server.mjs.gz.b64`, gzipped and then base64'd, because the page writes that ConfigMap with one
// PUT through Rancher's proxy, the proxy refuses a body over 1 MiB, and the plain source was heading
// for that (agents/docs/data-model/refactor-plan.md, "The dev-api source outgrew Rancher's proxy").
//
// The command cannot point anywhere else: the page creates the Deployment once and never rewrites
// it, so every cluster runs `/seed/server.mjs` for ever, and the name has to stay the entry point.
//
// scripts/gen-dev-api.mjs ships this without its comments, next to the payload, in
// dev-api.generated.ts. It knows nothing about what dev-api does, so it is the same text from one
// release to the next. That is what makes it safe to pair with whichever payload the mount holds.
// The kubelet swaps every key of a ConfigMap at once, but node reads this file and this file reads
// the payload a moment apart, and a swap can land in between.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// The mount as the command named it, not this file's resolved location. The kubelet keeps a
// ConfigMap's files in a timestamped directory behind a `..data` link and deletes that directory when
// it swaps in a newer one, so a path into it goes stale; that is how 0.3.778's agents-api lost the
// modules it had not loaded yet. node keeps `process.argv[1]` as given, where `import.meta.url` is
// the resolved one.
const MOUNT = path.dirname(process.argv[1]);
const PAYLOAD = path.join(MOUNT, 'server.mjs.gz.b64');

// A pod that cannot run its server exits instead of idling. Its readiness probe then never passes,
// the rollout stalls with the old pod still serving, and the reason is the new pod's last log line.
function refuse(why) {
  console.error(`dev-api: not starting: ${ why }`);
  process.exit(1);
}

let source;

// Read once, at start, and never again: the page rolls dev-api after every write of its source, so
// a running pod never needs a payload newer than the one it started with.
try {
  source = zlib.gunzipSync(Buffer.from(fs.readFileSync(PAYLOAD, 'utf8'), 'base64'));
} catch (e) {
  // A missing key, a cut-off payload and a changed byte all land here: gzip checks the length and a
  // CRC of what it unpacks.
  refuse(`${ PAYLOAD } is missing or is not gzip in base64: ${ e.message }`);
}
if (!source.length) {
  refuse(`${ PAYLOAD } unpacks to nothing`);
}

// The server runs from a copy outside the mount, so no swap of the mount can pull a file out from
// under it. The copy is named by its content: a restart finds its own copy again, and two releases'
// servers never share a file. The directory is this user's alone, because what is in it gets run.
let file;
const sha = crypto.createHash('sha256').update(source).digest('hex');

try {
  const cache = path.join(os.tmpdir(), `dev-api-${ process.getuid() }`);

  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  const owner = fs.lstatSync(cache);

  if (!owner.isDirectory() || owner.uid !== process.getuid() || (owner.mode & 0o077)) {
    refuse(`${ cache } is not a directory only this user can use`);
  }
  file = path.join(cache, `server-${ sha.slice(0, 16) }.mjs`);
  let current = false;

  try {
    current = fs.readFileSync(file).equals(source);
  } catch {
    // No copy yet, which is every new container's first start: a container's /tmp starts empty.
  }
  if (!current) {
    // Written aside and renamed into place, so a copy under the final name is always whole.
    const part = `${ file }.${ process.pid }`;

    fs.writeFileSync(part, source, { mode: 0o600 });
    fs.renameSync(part, file);
  }
} catch (e) {
  refuse(`the server could not be copied out of ${ PAYLOAD }: ${ e.message }`);
}

// For code in the server that wants a file beside it in the mount: its own `import.meta.url` names
// the copy, not the mount. Since live dev's Phase 5a the server keeps a copy of its own release's keys
// (dev-api/release-copies.mjs), read through this.
process.env.DEV_API_SOURCE_DIR = MOUNT;
// And which server that is, the sha256 of what this imports: the mount can move on after the read
// above, and the server copies and names a release only while the mount's payload is still this one.
process.env.DEV_API_SOURCE_SHA256 = sha;

// A live backend only where the Deployment names one. It used to default to lte-live's tree, which any workspace
// pod can write, and this process runs what it finds there as root with the cluster's rights (multi-user phase 1,
// P1.1); nothing had ever written one.
const lr = process.env.DEV_API_LIVE_DIR || '';

if (!lr || process.env.DEV_API_WORKER) {
  try {
    await import(pathToFileURL(process.env.DEV_API_ENTRY || file).href);
  } catch (e) {
    refuse(`the server in ${ PAYLOAD } did not load: ${ e?.stack || e }`);
  }
} else {
  const j = (p) => { try { return JSON.parse(fs.readFileSync(`${ lr }/${ p }`, 'utf8')); } catch { return null; } };
  const bad = new Set();
  let err = '', ch = null, key = '', stop = false;
  const pick = () => {
    const m = j('mode.json'), st = j('dev-api/status.json'), cur = j('dev-api/current.json'), b = Number(cur?.build) || 0, f = `${ lr }/dev-api/builds/${ b }/server.mjs`;

    return (m?.channel !== 'stable' && st?.state !== 'failed' && b > 0 && !bad.has(b) && fs.existsSync(f)) ? { c: 'live', b, e: f, k: `${ b }:${ cur.sha256 }` } : { c: 'stable', b: 0, e: file, k: 's' };
  };
  const run = (t) => {
    key = t.k;
    const t0 = Date.now(), p = spawn(process.execPath, [process.argv[1]], { env: { ...process.env, DEV_API_WORKER: '1', DEV_API_ENTRY: t.e, DEV_API_LIVE_CHANNEL: t.c, DEV_API_LIVE_BUILD: `${ t.b }` }, stdio: ['ignore', 'inherit', 'pipe'] });

    ch = p;
    p.stderr.on('data', (d) => { process.stderr.write(d); err = `${ d }`.trim().slice(-200); });
    try { fs.writeFileSync(`${ lr }/dev-api/runtime.json`, JSON.stringify({ active: t.c, build: t.b, failedBuilds: [...bad], error: err })); } catch {}
    p.on('exit', (code) => {
      if (ch === p) {
        ch = null;
        if (stop) { process.exit(code ?? 0); }
        if (t.c === 'live' && (code || Date.now() - t0 < 5000)) { bad.add(t.b); }
        run(pick());
      }
    });
  };
  const tick = () => {
    const n = pick();

    if (stop || (n.k === key && ch)) { return; }
    if (!ch) { return run(n); }
    const old = ch;

    ch = null;
    old.once('exit', () => !stop && run(pick()));
    old.kill();
  };

  process.on('SIGTERM', () => { stop = true; ch ? ch.kill() : process.exit(0); });
  tick();
  setInterval(tick, Number(process.env.DEV_API_POLL_MS) || 1000).unref();
}
