// The agent pod's seed is one ConfigMap, and the page writes it whole through Rancher's proxy, which refuses a body
// over 1 MiB (1,048,576 bytes); a ConfigMap's data is capped at 1 MiB anyway. Past that, an install cannot write the
// seed and the agent pod keeps running the old one. In December 2026 the installed ConfigMap was 1,013,972 bytes as
// JSON. This holds the body to a budget below the cliff, built the way the page builds it: agent.ts's
// agentConfigMapBody over agentSourceFiles(), with the MCP files agent-mcp.ts adds.
//
// The way out is structural (gzip the seed, or split it over two ConfigMaps). Both change the Deployment or boot.sh,
// which restarts the agent pod, so that is its own follow-up, recorded with chats P1. It is not a reason to raise this.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/** The proxy's 1 MiB, less room for the ConfigMap's growth before it bites. */
const BUDGET = 1_040_000;

/** `export function <name>` from a .ts file, as plain JavaScript. */
function fn(file, name) {
  const text = read(file);
  const start = text.indexOf(`export function ${ name }(`);

  assert.ok(start >= 0, `${ file } has ${ name }`);

  return stripTypeScriptTypes(text.slice(start, text.indexOf('\n}\n', start) + 2)).replace(/^export /, '');
}

/** `export const <name> = '<value>';` from a .ts file. */
function constant(file, name) {
  const found = new RegExp(`export const ${ name } = '([^']*)';`).exec(read(file));

  assert.ok(found, `${ file } has ${ name }`);

  return found[1];
}

/** The ConfigMap body the page PUTs: the page's own functions, run over the generated seed (or another one's). */
export async function agentConfigMapAsSent(generated = read('seed.generated.ts')) {
  const AGENT_FILES = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();
  const { MCP_GUIDANCE, mcpSeedFiles, withMcpBoot } = await import('../agent-mcp.ts');
  const source = [
    fn('agent.ts', 'agentSourceFiles'), fn('ensure.ts', 'contentVersion'), fn('agent.ts', 'agentSourceVersion'),
    fn('agent.ts', 'agentConfigMapBody'), 'return agentConfigMapBody();',
  ].join('\n');
  const body = new Function('AGENT_FILES', 'MCP_GUIDANCE', 'mcpSeedFiles', 'withMcpBoot', 'AGENT_NS', 'AGENT_OBJECT',
    'VERSION_LABEL', 'OUR_VERSION', 'VERSION_ANNOTATION', source)(
    AGENT_FILES, MCP_GUIDANCE, mcpSeedFiles, withMcpBoot, constant('pod.ts', 'AGENT_NS'), constant('pod.ts', 'AGENT_OBJECT'),
    constant('api-bootstrap.ts', 'VERSION_LABEL'), JSON.parse(read('package.json')).version, constant('ensure.ts', 'VERSION_ANNOTATION'));

  return { body, bytes: Buffer.byteLength(JSON.stringify(body)) };
}

test('the agent ConfigMap the page writes stays under the budget the proxy leaves', async() => {
  const { body, bytes } = await agentConfigMapAsSent();

  assert.ok(body.data['figma-mcp.sh'] && body.data['state-api.mjs'], 'the seed and the MCP files, as the page sends them');
  assert.match(body.data['boot.sh'], /mcp-refresh\.mjs/, 'boot.sh with the MCP splice');
  assert.ok(bytes < BUDGET, `${ bytes } bytes as JSON; the budget is ${ BUDGET }, and the proxy refuses 1048576`);
});
