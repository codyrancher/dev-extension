// dev-api's copies of each release's source (agents/docs/live-dev/plan.md §9, "Phase 5a, as built").
//
// A rollback puts an older release's source back. The page cannot do it for dev-api once a newer release is in: the
// version order stops an older tab writing, the pin only stops a newer one, and the kubelet has already swapped the
// newer keys into the old pod's mount, so the source the old release ran is in no ConfigMap and no mount anywhere.
// So each process copies its own release's keys off its mount when it starts, and the holder copies the other two
// services' sources from their ConfigMaps, under `/dev-workspaces/.release/<version>/<service>/`. Phase 5c writes a
// copy back; this phase only keeps them, and serves a listing at GET /system/releases.
//
// The rules:
//   - a copy is of one generation of a mount: the keys are read through the kubelet's `..data` link once, so a swap
//     in the middle fails the read rather than mixing two releases' keys;
//   - this process names its release only while the mount still holds the server the loader started (the sha256 the
//     loader says), so GET / never names a release the process does not run;
//   - a copy is written aside and renamed into place: under its final name it is always whole, and a second
//     process's copy of the same release finds it there and writes nothing;
//   - the newest RELEASE_COPY_KEEP releases are kept, by version, and the one this process runs whatever its age;
//     the rest are renamed aside and then removed, so a reader never meets half a copy.
//
// No imports: inlined into server.mjs by scripts/gen-dev-api.mjs, where a second `import fs` would not parse, so fs,
// path, crypto and zlib come in as `io`; that is also what lets the tests run each rule against a real directory.
// Every top-level name starts with `releaseCopy`/`RELEASE_COPY_`.

/** Where under the workspaces mount the copies are kept. Beside `.live` and `.shared`: housekeeping skips a dot. */
export const RELEASE_COPY_DIR = '.release';

/** How many releases' copies are kept: the charts repository keeps ten versions, so a release older than that cannot be installed again anyway. */
export const RELEASE_COPY_KEEP = 10;

/** The services whose source is kept, by the name of their ConfigMap in dev-system, which is also their directory's. */
export const RELEASE_COPY_SERVICES = ['dev-api', 'external-services-api', 'ui-aggregator-api'];

/** A release as the page stamps one: three numbers. Anything else under the directory is not a copy. */
export const RELEASE_COPY_VERSION = /^\d+\.\d+\.\d+$/;

/** What was copied, beside the keys: a dot in front, so it can never be a ConfigMap key of the same name. */
export const RELEASE_COPY_MANIFEST = '.copy.json';

/** How old a half-written copy or a half-removed one must be before a sweep takes it: no copy takes a minute. */
export const RELEASE_COPY_LEFTOVER_MS = 60 * 60_000;

/** How often the holder looks for a release of the other two services that has no copy yet. */
export const RELEASE_COPY_EVERY_MS = 10 * 60_000;

/** The label the page stamps on every source ConfigMap with the release that wrote it (api.ts VERSION_LABEL). */
export const RELEASE_COPY_LABEL = 'dev.rancher.io/version';

/** A ConfigMap key this keeps: what Kubernetes allows, less a leading dot (the mount's own `..data` and the manifest). */
function releaseCopyKey(name) {
  return /^[A-Za-z0-9_-][-._A-Za-z0-9]*$/.test(String(name || ''));
}

/** Two releases in order: below zero when `a` is the earlier. */
export function releaseCopyCompare(a, b) {
  const left = String(a || '').split('.').map((n) => Number(n) || 0);
  const right = String(b || '').split('.').map((n) => Number(n) || 0);

  for (let i = 0; i < 3; i++) {
    if ((left[i] || 0) !== (right[i] || 0)) {
      return (left[i] || 0) - (right[i] || 0);
    }
  }

  return 0;
}

function releaseCopySha(crypto, bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/**
 * Every key of a ConfigMap mount, as one generation: `{ name: Buffer }`. The kubelet keeps the keys in a timestamped
 * directory behind `..data` and deletes it when it swaps in the next, so the keys are read from that directory, and a
 * swap during the read is an ENOENT that is read again, not a set of two releases' keys. A directory that is not a
 * kubelet mount (a test's) is read as it is.
 */
export function releaseCopyMount(io, dir) {
  const { fs, path } = io;
  let last = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    let real = dir;

    try {
      real = fs.realpathSync(path.join(dir, '..data'));
    } catch {
      real = dir;
    }
    try {
      const files = {};

      for (const name of fs.readdirSync(real).sort()) {
        const full = path.join(real, name);

        if (releaseCopyKey(name) && fs.statSync(full).isFile()) {
          files[name] = fs.readFileSync(full);
        }
      }

      return files;
    } catch (e) {
      last = e;
      if (e?.code !== 'ENOENT') {
        break;
      }
    }
  }
  throw last;
}

/**
 * The release this process runs, from its mount's keys: `{ release, verified, why }`. `ranSha` is the sha256 of the
 * server the loader imported (DEV_API_SOURCE_SHA256). The release is named only while the mount's payload is that
 * server: a mount that has moved on since the start holds the next release's keys, and naming that would make GET /
 * say a release this process does not run. A loader that says nothing (one from before Phase 5a, paired with a newer
 * payload by a swap between node's read and its own) leaves the release named but not verified.
 */
export function releaseCopyRunning(io, files, ranSha) {
  const { crypto, zlib } = io;
  const version = String(files?.version || '').trim();

  if (!RELEASE_COPY_VERSION.test(version)) {
    return { release: '', verified: false, why: `the mount names no release (its version key is ${ JSON.stringify(version.slice(0, 40)) })` };
  }
  if (!ranSha) {
    return { release: version, verified: false, why: 'the loader that started this process did not say which server it ran' };
  }
  let sha = '';

  try {
    sha = releaseCopySha(crypto, zlib.gunzipSync(Buffer.from(String(files['server.mjs.gz.b64'] || ''), 'base64')));
  } catch (e) {
    return { release: '', verified: false, why: `the mount's server.mjs.gz.b64 does not unpack: ${ e?.message || e }` };
  }
  if (sha !== ranSha) {
    return { release: '', verified: false, why: `the mount moved on after this process started: it holds ${ version }'s server, not the one running` };
  }

  return { release: version, verified: true, why: '' };
}

/**
 * Another service's source ConfigMap as keys to copy: `{ version, files, why }`, files null when it cannot be one
 * release's. Its label and its `version` key must agree, as the page writes them in one PUT; anything else is a
 * ConfigMap this did not expect, and is left uncopied rather than filed under a release it may not be.
 */
export function releaseCopyOfConfigMap(configMap, service) {
  const label = String(configMap?.metadata?.labels?.[RELEASE_COPY_LABEL] || '');
  const data = configMap?.data && typeof configMap.data === 'object' ? configMap.data : {};
  const version = String(data.version || '').trim();

  if (!RELEASE_COPY_VERSION.test(label)) {
    return { version: '', files: null, why: `${ service } carries no release label` };
  }
  if (version !== label) {
    return { version: '', files: null, why: `${ service }'s label says ${ label } and its version key ${ version || 'nothing' }` };
  }
  const files = {};

  for (const [name, text] of Object.entries(data)) {
    if (releaseCopyKey(name)) {
      files[name] = Buffer.from(String(text), 'utf8');
    }
  }

  return { version, files, why: '' };
}

/** Whether a release's copy of a service is there. */
export function releaseCopyHas(io, root, version, service) {
  return io.fs.existsSync(io.path.join(root, String(version), String(service)));
}

/**
 * Keep one copy of a service's source for a release, once: `{ kept: 'copied' | 'present', dir }`. Written into a
 * `.part-` directory beside the copies, with a manifest of each key's size and sha256, and renamed into place, so
 * nothing is ever written under the final name; one that is there already, or that another process renames into
 * place first, stands and this one is thrown away.
 */
export function releaseCopyKeep(io, {
  root, version, service, files, at = new Date().toISOString(), tag = '',
}) {
  const { fs, path, crypto } = io;
  const names = Object.keys(files || {}).sort();

  if (!RELEASE_COPY_VERSION.test(String(version))) {
    throw new Error(`${ JSON.stringify(version) } is not a release`);
  }
  if (!RELEASE_COPY_SERVICES.includes(service)) {
    throw new Error(`${ service } is not a service whose source is kept`);
  }
  if (!names.length || names.some((name) => !releaseCopyKey(name))) {
    throw new Error(`${ service } ${ version }: nothing to copy, or a key that cannot be a file (${ names.join(', ') })`);
  }
  const target = path.join(root, version, service);

  if (fs.existsSync(target)) {
    return { kept: 'present', dir: target };
  }
  fs.mkdirSync(path.join(root, version), { recursive: true });
  const part = path.join(root, `.part-${ version }-${ service }-${ tag || `${ process.pid }-${ crypto.randomBytes(4).toString('hex') }` }`);

  fs.mkdirSync(part);
  try {
    const manifest = {
      version, service, at, files: {},
    };

    for (const name of names) {
      const bytes = Buffer.isBuffer(files[name]) ? files[name] : Buffer.from(String(files[name]), 'utf8');

      fs.writeFileSync(path.join(part, name), bytes);
      manifest.files[name] = { bytes: bytes.length, sha256: releaseCopySha(crypto, bytes) };
    }
    fs.writeFileSync(path.join(part, RELEASE_COPY_MANIFEST), `${ JSON.stringify(manifest, null, 1) }\n`);
    fs.renameSync(part, target);

    return { kept: 'copied', dir: target };
  } catch (e) {
    fs.rmSync(part, { recursive: true, force: true });
    if (fs.existsSync(target) && ['ENOTEMPTY', 'EEXIST'].includes(e?.code)) {
      return { kept: 'present', dir: target };
    }
    throw e;
  }
}

/**
 * Keep the newest `keep` releases by version, and any named in `protect` (the release this process runs, which may be
 * an older one a pin put back): `{ kept, removed, leftovers }`. A release is renamed to `.gone-` first and then
 * removed, so a listing never shows half of one; a `.part-` or `.gone-` an interrupted process left behind is removed
 * once it is RELEASE_COPY_LEFTOVER_MS old. Nothing else in the directory is touched (Phase 5b's lock lives here).
 */
export function releaseCopySweep(io, {
  root, keep = RELEASE_COPY_KEEP, protect = [], now = Date.now(), tag = '',
}) {
  const { fs, path, crypto } = io;
  let names = [];

  try {
    names = fs.readdirSync(root);
  } catch (e) {
    if (e?.code === 'ENOENT') {
      return { kept: [], removed: [], leftovers: [] };
    }
    throw e;
  }
  const versions = names.filter((name) => RELEASE_COPY_VERSION.test(name)).sort((a, b) => releaseCopyCompare(b, a));
  const kept = versions.filter((version, i) => i < keep || protect.includes(version));
  const removed = [];

  for (const version of versions.filter((v) => !kept.includes(v))) {
    const gone = path.join(root, `.gone-${ version }-${ tag || `${ process.pid }-${ crypto.randomBytes(4).toString('hex') }` }`);

    try {
      fs.renameSync(path.join(root, version), gone);
    } catch (e) {
      // Another process swept it first.
      if (e?.code === 'ENOENT') {
        continue;
      }
      throw e;
    }
    fs.rmSync(gone, { recursive: true, force: true });
    removed.push(version);
  }
  const leftovers = [];

  for (const name of names.filter((n) => /^\.(part|gone)-/.test(n))) {
    const full = path.join(root, name);
    let age = 0;

    try {
      age = now - fs.statSync(full).mtimeMs;
    } catch {
      continue;
    }
    if (age >= RELEASE_COPY_LEFTOVER_MS) {
      fs.rmSync(full, { recursive: true, force: true });
      leftovers.push(name);
    }
  }

  return { kept, removed, leftovers };
}

/**
 * The copies as GET /system/releases lists them, newest release first: for each service, when it was copied, each
 * key's size and sha256 as it is on the disk now, and whether that is still what was copied (`intact`, against the
 * manifest), so a check can see a copy is whole without a shell.
 */
export function releaseCopyList(io, root) {
  const { fs, path, crypto } = io;
  let names = [];

  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }

  return names.filter((name) => RELEASE_COPY_VERSION.test(name)).sort((a, b) => releaseCopyCompare(b, a)).map((version) => {
    const services = {};

    for (const service of RELEASE_COPY_SERVICES) {
      const dir = path.join(root, version, service);

      if (!fs.existsSync(dir)) {
        continue;
      }
      let manifest = null;

      try {
        manifest = JSON.parse(fs.readFileSync(path.join(dir, RELEASE_COPY_MANIFEST), 'utf8'));
      } catch {
        manifest = null;
      }
      const files = fs.readdirSync(dir).filter(releaseCopyKey).sort().map((name) => {
        const bytes = fs.readFileSync(path.join(dir, name));

        return { name, bytes: bytes.length, sha256: releaseCopySha(crypto, bytes) };
      });
      const listed = manifest?.files && typeof manifest.files === 'object' ? manifest.files : null;
      const intact = !!listed && Object.keys(listed).length === files.length
        && files.every((f) => listed[f.name]?.bytes === f.bytes && listed[f.name]?.sha256 === f.sha256);

      services[service] = {
        at: String(manifest?.at || ''), intact, bytes: files.reduce((sum, f) => sum + f.bytes, 0), files,
      };
    }

    return { version, services };
  });
}
