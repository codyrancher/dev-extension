// Pack pkg/dev-extension/dev-api/server.mjs into dev-api.generated.ts, so the in-cluster API is
// written as a file - with a syntax check and no escaping - and shipped as the strings the
// ConfigMap needs. `node scripts/gen-dev-api.mjs`; the output is committed.
//
// How a server is packed - its local imports inlined, its comments stripped - is
// scripts/server-bundle.mjs, which gen-ext-api.mjs packs external-services-api with too.
//
// dev-api ships as two strings, because its plain source was heading for the 1 MiB Rancher's proxy
// lets the page write: DEV_API_LOADER, dev-api/loader.mjs, which becomes the ConfigMap's `server.mjs`
// that the Deployment runs, and DEV_API_PAYLOAD, the server gzipped and base64'd, which becomes
// `server.mjs.gz.b64` beside it (workspace-api.ts names the keys).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateServer } from './server-bundle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

await generateServer({
  src:    path.join(here, '..', 'pkg', 'dev-extension', 'dev-api', 'server.mjs'),
  out:    path.join(here, '..', 'pkg', 'dev-extension', 'dev-api.generated.ts'),
  name:   'DEV_API_PAYLOAD',
  label:  'dev-api',
  loader: { name: 'DEV_API_LOADER', src: path.join(here, '..', 'pkg', 'dev-extension', 'dev-api', 'loader.mjs') },
  from:   { script: 'scripts/gen-dev-api.mjs', source: 'pkg/dev-extension/dev-api/server.mjs', loader: 'pkg/dev-extension/dev-api/loader.mjs' },
});
