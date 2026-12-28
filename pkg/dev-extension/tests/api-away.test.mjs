// devFetch, run for real, while ui-aggregator-api is away for a moment and dev-api refuses the service proxy's caller as
// unproven: that is Workbench restarting, not a tab from before an update, and a write is sent again once it is back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const api = fs.readFileSync(path.join(PKG, 'api.ts'), 'utf8');
const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
const seen = [];
let answer = null;

async function load() {
  const at = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
  const decl = (name) => new RegExp(`^(?:export )?const ${ name } = [^\\n]+;$`, 'm').exec(api)[0];
  const start = api.indexOf('export async function devFetch(');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-away-'));
  const file = path.join(dir, 'api.ts');

  globalThis.__apiAway = async(url, init) => {
    seen.push(`${ init.method || 'GET' } ${ url.startsWith(DEV_API) ? 'service proxy' : 'aggregator' }`);
    const [status, body] = answer(url);

    return { ok: status < 300, status, headers: new Headers(), json: async() => body };
  };
  fs.writeFileSync(file, [
    `import { uiAggDevApiUrl, uiAggDevApiWriteOr, uiAggDevApiReadOr, uiAggDevApiPlainUrl } from ${ at('ui-aggregator-write.mjs') };`,
    `import { UI_AGG_ANSWERED_BY, UI_AGG_ANSWERED_HEADER } from ${ at('ui-aggregator-api/names.mjs') };`,
    'type Json = any;',
    decl('COMING_BACK'), 'const RETRY_PAUSE_MS = [0];', decl('PROXIED_API'), decl('UNPROVEN_MESSAGE'),
    'const csrfHeader = () => ({});',
    'const notePageWrite = () => {}, notePageRead = () => {}, noteRancherAnswer = () => {};',
    'const holdForAdmin = async() => undefined, devApiReadsReady = async() => true;',
    'const fetch = globalThis.__apiAway;',
    api.slice(start, api.indexOf('\n}\n', start) + 3),
  ].join('\n'));
  try {
    return (await import(pathToFileURL(file).href)).devFetch;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const devFetch = await load();
const away = (url) => (url.startsWith(DEV_API) ? [401, { error: 'the caller is not proven', unproven: true }] : [503, {}]);

test('a write is sent again once the aggregator is back, and the person hears nothing', async() => {
  let asked = 0;

  answer = (url) => (!url.startsWith(DEV_API) && asked++ ? [200, { id: 'n1' }] : away(url));
  assert.deepEqual(await devFetch(`${ DEV_API }/strata/notes`, { method: 'POST', body: '{}' }), { id: 'n1' });
  assert.deepEqual(seen.splice(0), ['POST aggregator', 'POST service proxy', 'POST aggregator']);
});

test('a read says Workbench is restarting, never that this tab is old', async() => {
  answer = away;
  await assert.rejects(devFetch(`${ DEV_API }/registrar`), (e) => /restarting/.test(e.message) && !/predates/.test(e.message));
});
