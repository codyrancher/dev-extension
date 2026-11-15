// Pack pkg/dev-extension/ext-api/server.mjs into ext-api.generated.ts: external-services-api, which
// the page writes into a ConfigMap beside dev-api's (api.ts, ensureExternalServicesApi). Packed the
// way dev-api is (scripts/server-bundle.mjs): its own modules inlined, its comments stripped, and a
// size test (tests/ext-api-size.test.mjs) holding what the page PUTs under Rancher's 1 MiB.
// `node scripts/gen-ext-api.mjs`; the output is committed.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateServer } from './server-bundle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

await generateServer({
  src:   path.join(here, '..', 'pkg', 'dev-extension', 'ext-api', 'server.mjs'),
  out:   path.join(here, '..', 'pkg', 'dev-extension', 'ext-api.generated.ts'),
  name:  'EXT_API_SERVER',
  label: 'external-services-api',
  from:  { script: 'scripts/gen-ext-api.mjs', source: 'pkg/dev-extension/ext-api/server.mjs' },
});
