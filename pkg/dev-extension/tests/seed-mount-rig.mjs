// The seed as the pod has it: a ConfigMap mount, each file a link through `..data` to a timestamped folder, which an
// update replaces and deletes under whatever runs from it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let generation = 0;

/** The seed's files by name, flat as /seed is: everything under seed/, and what gen-seed.mjs copies in beside it. */
export function seedFiles() {
  const shared = /^const SHARED = (\[.*\]);$/m.exec(fs.readFileSync(path.join(PKG, '../../scripts/gen-seed.mjs'), 'utf8'))[1];
  const own = fs.readdirSync(path.join(PKG, 'seed'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());

  return Object.fromEntries([
    ...own.map((e) => path.join(e.parentPath || e.path, e.name)),
    ...JSON.parse(shared.replaceAll('\'', '"')).map((f) => path.join(PKG, f)),
  ].map((f) => [path.basename(f), fs.readFileSync(f, 'utf8')]));
}

/** `files` mounted at `seed`, in the order the kubelet does it: the new folder, `..data` moved to it, the old one deleted. Its folder's name. */
export function mountSeed(seed, files) {
  const data = path.join(seed, '..data');
  const stamp = `..2026_01_01_00_00_00.${ String(++generation).padStart(9, '0') }`;
  const before = fs.existsSync(data) ? fs.realpathSync(data) : '';

  fs.mkdirSync(path.join(seed, stamp), { recursive: true });
  Object.entries(files).forEach(([name, text]) => fs.writeFileSync(path.join(seed, stamp, name), text, { mode: 0o755 }));
  fs.symlinkSync(stamp, `${ data }.tmp`);
  fs.renameSync(`${ data }.tmp`, data);
  for (const name of new Set([...fs.readdirSync(seed).filter((n) => !n.startsWith('..')), ...Object.keys(files)])) {
    fs.rmSync(path.join(seed, name), { force: true });
    files[name] === undefined || fs.symlinkSync(path.join('..data', name), path.join(seed, name));
  }
  before && fs.rmSync(before, { recursive: true, force: true });

  return stamp;
}
