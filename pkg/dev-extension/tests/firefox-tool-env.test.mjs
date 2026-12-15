// The Firefox tool's env values reach the apiserver as strings (2026-12-09: no Firefox tool started on 0.3.891 or
// before). dev-api's substitute() gives a string that is only `${x}` the value's own type, so `${port}` became the
// number 3000 in an env value, and the apiserver refused the Deployment with a 400. The values now start with
// `$(DEV_EMPTY)`, which the kubelet expands to nothing, so the container still reads the bare port.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

function substitute() {
  const server = read('dev-api/server.mjs');
  const at = server.indexOf('function substitute(node, values) {');

  assert.ok(at >= 0, 'dev-api has substitute()');

  // eslint-disable-next-line no-new-func
  return new Function(`${ server.slice(at, server.indexOf('\n}\n', at) + 3) }\nreturn substitute;`)();
}

/** What the kubelet makes of a `$(NAME)` reference to a variable listed earlier in the same env. */
function expand(value, env) {
  return String(value).replace(/\$\(([A-Za-z_][A-Za-z0-9_]*)\)/g, (m, name) => (name in env ? env[name] : m));
}

test('the rule that broke it, and the way round it', () => {
  const sub = substitute();

  assert.equal(sub('${port}', { port: 3000 }), 3000, 'a value that is only a placeholder takes the value\'s type');
  assert.equal(sub('$(DEV_EMPTY)${port}', { port: 3000 }), '$(DEV_EMPTY)3000');
});

test('Firefox\'s ports are strings once rendered, and read as the bare ports in the container', () => {
  const lte = read('lte.ts');
  const sub = substitute();
  const at = lte.indexOf("name:      'firefox',");

  assert.ok(at > 0);
  const block = lte.slice(at, lte.indexOf("{ name: 'BIDI_TARGET', value: '9222' }", at));

  assert.match(block, /env:\s+\[\n\s+TOOL_ENV_EMPTY,/, 'DEV_EMPTY first in Firefox\'s env');
  assert.match(block, /toolEnvValue\('CUSTOM_PORT', 'port'\)/);
  assert.match(block, /env:\s+\[TOOL_ENV_EMPTY, toolEnvValue\('BIDI_LISTEN', 'bidiPort'\), $/m);
  assert.doesNotMatch(block, /value: '\$\{[A-Za-z0-9_]+\}'/, 'no env value that is only a placeholder');
  assert.match(lte, /return \{ name, value: `\$\(\$\{ TOOL_ENV_EMPTY\.name \}\)\\\$\{\$\{ value \}\}` \};/);

  const env = [{ name: 'DEV_EMPTY', value: '' }, { name: 'CUSTOM_PORT', value: '$(DEV_EMPTY)${port}' }, { name: 'BIDI_LISTEN', value: '$(DEV_EMPTY)${bidiPort}' }]
    .map((e) => ({ ...e, value: sub(e.value, { port: 3000, bidiPort: 9223 }) }));
  const seen = {};

  for (const e of env) {
    assert.equal(typeof e.value, 'string', e.name);
    seen[e.name] = expand(e.value, seen);
  }
  assert.deepEqual([seen.CUSTOM_PORT, seen.BIDI_LISTEN], ['3000', '9223']);
});
