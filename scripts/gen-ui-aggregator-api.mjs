// Pack pkg/dev-extension/ui-aggregator-api/server.mjs into ui-aggregator-api.generated.ts: the
// aggregated API's process, which the page writes into its own source ConfigMap (api.ts,
// ensureUiAggregatorApi). Packed the way dev-api and external-services-api are
// (scripts/server-bundle.mjs): its modules inlined, its comments stripped, and a size test
// (tests/ui-aggregator-api-size.test.mjs) holding what the page PUTs under its budget.
// `node scripts/gen-ui-aggregator-api.mjs`; the output is committed.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateServer } from './server-bundle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

await generateServer({
  src:   path.join(here, '..', 'pkg', 'dev-extension', 'ui-aggregator-api', 'server.mjs'),
  out:   path.join(here, '..', 'pkg', 'dev-extension', 'ui-aggregator-api.generated.ts'),
  name:  'UI_AGG_SERVER',
  label: 'ui-aggregator-api',
  from:  { script: 'scripts/gen-ui-aggregator-api.mjs', source: 'pkg/dev-extension/ui-aggregator-api/server.mjs' },
});
