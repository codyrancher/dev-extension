// Personal settings: every user (including Default Admin and standard users) owns their personal
// settings (Connections, Rancher, Agent CLI, Team, Skills), with no duplicated global CLI defaults
// under "For everyone on this Rancher".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

import { PERSON_ROUTES, personRoute } from '../admin-hold.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const href = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);

function slice(src, start) {
  const at = src.indexOf(start);

  assert.ok(at >= 0, `expected ${ start }`);
  const open = src.indexOf('{', at);
  let depth = 0;

  for (let i = open; i < src.length; i++) {
    depth += src[i] === '{' ? 1 : src[i] === '}' ? -1 : 0;
    if (!depth) {
      return src.slice(at, i + 1);
    }
  }
  throw new Error(`unclosed block for ${ start }`);
}

async function runLaunchDefaults(admin, serverResponses = {}) {
  const src = read('launch-defaults.ts');
  const calls = [];
  const code = [
    `import { launchDefaultsOf } from ${ href('launch-options.mjs') };`,
    'type Json = any;',
    `const installState = { admin: ${ JSON.stringify(admin) } };`,
    `const responses: Record<string, Json> = ${ JSON.stringify(serverResponses) };`,
    'const calls: Array<{ path: string; method: string; body?: string }> = [];',
    'const viaMe = async (p: string, send: (path: string) => Promise<Json>) => send(`/me${ p }`);',
    'const devApi = async (p: string, opts?: { method?: string; body?: string }) => {',
    '  const method = opts?.method || "GET";',
    '  calls.push({ path: p, method, ...(opts?.body ? { body: opts.body } : {}) });',
    '  const key = `${ method } ${ p }`;',
    '  if (key in responses) return responses[key];',
    '  if (opts?.body) return JSON.parse(opts.body);',
    '  return {};',
    '};',
    'const readPrefs = async () => ({ cli: "agy" });',
    'let held: Promise<Json> | null = null;',
    'let choices: Promise<Json> | null = null;',
    'const NO_CHOICES = () => ({ claude: { models: [], efforts: [], modes: [] }, agy: { models: [], efforts: [], modes: [] } });',
    slice(src, 'export function readAgentDefaults('),
    slice(src, 'export async function saveAgentDefaults('),
    slice(src, 'export function readAgentChoices('),
    'export { calls };',
  ].join('\n');

  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = await import(`data:text/javascript;base64,${ Buffer.from(js).toString('base64') }`);

  return { mod, calls: mod.calls };
}

test('Settings.vue keeps personal Agent CLI and removes global Defaults for everyone CLI duplication', () => {
  const src = read('pages/Settings.vue');

  // Personal sections are present above the "For everyone on this Rancher" divider.
  const dividerAt = src.indexOf('label="For everyone on this Rancher"');

  assert.ok(dividerAt > 0, 'For everyone on this Rancher divider exists');
  const personal = src.slice(0, dividerAt);
  const everyone = src.slice(dividerAt);

  assert.match(personal, /<ConnectionsSection\s*\/>/);
  assert.match(personal, /id="rancher"/);
  assert.match(personal, /id="cli"[\s\S]*?title="Agent CLI"/);
  assert.match(personal, /id="team"[\s\S]*?title="Team"/);
  assert.match(personal, /id="skills"/);

  // No global "Defaults for everyone" or "New conversations start with" duplication.
  assert.doesNotMatch(src, /title="Defaults for everyone"/);
  assert.doesNotMatch(src, /title="New conversations start with"/);
  assert.doesNotMatch(src, /id="cluster-defaults"/);

  // Instance admin organizations remains admin-only under "For everyone on this Rancher".
  assert.match(everyone, /<Section[\s\S]*?v-if="isAdmin"[\s\S]*?id="instance-admins"[\s\S]*?title="Instance admin organizations"/);
  assert.match(src, /<Divider[\s\S]*?v-if="isAdmin"[\s\S]*?label="For everyone on this Rancher"/);
});

test('launch-defaults.ts reads and writes personal /me/agent-defaults via viaMe for both admins and standard users', async() => {
  const src = read('launch-defaults.ts');

  assert.doesNotMatch(src, /installState\.admin/, 'must not gate personal defaults or choices on admin');
  assert.match(src, /viaMe\('\/agent-defaults', \(path\) => devApi\(path\)\)/);
  assert.match(src, /viaMe\('\/agent-defaults', \(path\) => devApi\(path, \{ method: 'PUT'/);

  for (const admin of [true, false]) {
    const { mod, calls } = await runLaunchDefaults(admin, {
      'GET /me/agent-defaults': { cli: 'claude', claude: { model: 'sonnet', effort: 'high', mode: '' } },
      'GET /agent-defaults/choices': { claude: { models: [{ value: 'sonnet', label: 'Sonnet' }], efforts: [], modes: [] }, agy: { models: [], efforts: [], modes: [] } },
    });

    const defaults = await mod.readAgentDefaults();
    const choices = await mod.readAgentChoices();
    const saved = await mod.saveAgentDefaults({ claude: { model: 'opus' } });

    assert.equal(defaults.cli, 'claude');
    assert.equal(defaults.claude.model, 'sonnet');
    assert.equal(choices.claude.models[0].value, 'sonnet');
    assert.equal(saved.claude.model, 'opus');
    assert.deepEqual(
      calls.map((c) => `${ c.method } ${ c.path }`),
      ['GET /me/agent-defaults', 'GET /agent-defaults/choices', 'PUT /me/agent-defaults'],
      `admin=${ admin }`,
    );
  }
});

test('admin-hold PERSON_ROUTES and dev-api allow personal /me/agent-defaults read and write', () => {
  assert.ok(PERSON_ROUTES.includes('GET /me/agent-defaults'), 'GET /me/agent-defaults in PERSON_ROUTES');
  assert.ok(PERSON_ROUTES.includes('PUT /me/agent-defaults'), 'PUT /me/agent-defaults in PERSON_ROUTES');
  assert.ok(personRoute('GET', '/me/agent-defaults'));
  assert.ok(personRoute('PUT', '/me/agent-defaults'));
  assert.ok(personRoute('GET', '/agent-defaults/choices'));

  const server = read('dev-api/server.mjs');

  assert.match(server, /\['GET', \/\^\\\/me\\\/agent-defaults\$\/, async\(\) => defaultsOf\('agent-defaults'\), 'p'\],/);
  assert.match(server, /\['PUT', \/\^\\\/me\\\/agent-defaults\$\/, async\(m, url, body, req\) => agentDefaultsSave\(body \|\| \{\}, await defaultsWhere\(req\)\), 'p'\],/);
});
