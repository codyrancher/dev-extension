// dev-api as the page ships it, read back out of dev-api.generated.ts: the loader its ConfigMap carries
// as `server.mjs`, and the server itself, unpacked from the payload beside it the way the loader
// unpacks it. A test that looks inside the server reads it from here, so none of them can search the
// compressed text, find nothing, and pass.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { minify_sync as print } from 'terser';

const here = path.dirname(fileURLToPath(import.meta.url));
const generated = fs.readFileSync(path.join(here, '..', 'dev-api.generated.ts'), 'utf8');

function exported(name) {
  const head = `export const ${ name } = `;
  const line = generated.split('\n').find((l) => l.startsWith(head));

  if (!line) {
    throw new Error(`dev-api.generated.ts exports no ${ name }: run node scripts/gen-dev-api.mjs`);
  }

  return JSON.parse(line.slice(head.length).replace(/;\s*$/, ''));
}

/** What the ConfigMap's `server.mjs` holds: the loader, dev-api/loader.mjs without its comments. */
export const DEV_API_LOADER = exported('DEV_API_LOADER');

/** What its `server.mjs.gz.b64` holds: the server, gzipped and base64'd. */
export const DEV_API_PAYLOAD = exported('DEV_API_PAYLOAD');

/** The shipped server, as the loader unpacks it. */
export function devApiSource() {
  return zlib.gunzipSync(Buffer.from(DEV_API_PAYLOAD, 'base64')).toString('utf8');
}

let laidOut;

/**
 * The shipped server with its indentation, which it travels without (leanSource in scripts/server-bundle.mjs): the same
 * code, printed as the packer prints it before that. A test that cuts a function out, or asks for several lines, reads this.
 */
export function devApiLaidOut() {
  laidOut ||= print(devApiSource(), {
    module: true, compress: false, mangle: false, format: { beautify: true, indent_level: 2, quote_style: 3, max_line_len: false },
  }).code;

  return laidOut;
}

/**
 * dev-api's source as the page's PUT carries it in JSON: the loader and the payload, plus whatever
 * other keys a test wants counted (the seed, the version).
 */
export function devApiAsSent(extra = {}) {
  return JSON.stringify({ 'server.mjs': DEV_API_LOADER, 'server.mjs.gz.b64': DEV_API_PAYLOAD, ...extra }).length;
}
