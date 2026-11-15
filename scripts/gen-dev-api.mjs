// Pack pkg/dev-extension/dev-api/server.mjs into dev-api.generated.ts, so the in-cluster API is
// written as a file - with a syntax check and no escaping - and shipped as the string the
// ConfigMap needs. `node scripts/gen-dev-api.mjs`; the output is committed.
//
// How a server is packed - its local imports inlined, its comments stripped - is
// scripts/server-bundle.mjs, which gen-ext-api.mjs packs external-services-api with too.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateServer } from './server-bundle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

await generateServer({
  src:   path.join(here, '..', 'pkg', 'dev-extension', 'dev-api', 'server.mjs'),
  out:   path.join(here, '..', 'pkg', 'dev-extension', 'dev-api.generated.ts'),
  name:  'DEV_API_SERVER',
  label: 'dev-api',
  from:  { script: 'scripts/gen-dev-api.mjs', source: 'pkg/dev-extension/dev-api/server.mjs' },
});
