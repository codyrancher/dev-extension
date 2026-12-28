// The App editor's Customizable list (fields.ts): a field turned into a parameter and back leaves the manifest as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyToggle, parameterAt, readAt, searchFields, suggestedFields } from '../fields.ts';

/** `path` turned into a parameter in `manifest`, checked, and turned back. */
function there(manifest, path, name) {
  const before = structuredClone(manifest);
  const on = applyToggle(manifest, path, {}, {});

  assert.deepEqual(on.values, { [name]: String(readAt(before, path)) });
  assert.equal(readAt(manifest, path), `\${${ name }}`);
  assert.equal(parameterAt(manifest, path), name, 'it reads as a parameter, so it can be turned off again');
  const off = applyToggle(manifest, path, on.values, on.labels);

  assert.deepEqual([manifest, off], [before, { values: {}, labels: {} }]);
}

test('a key with dots or a slash in it is a field like any other', () => {
  there({ data: { 'index.html': 'hello', index: 'x' } }, 'data.index.html', 'html');
  there({ metadata: { labels: { 'example.com/tier': 'web' } } }, 'metadata.labels.example.com/tier', 'tier');
});

test('text that looks like a number goes back as text, and a number as a number', () => {
  const pod = () => ({ spec: { replicas: 2, containers: [{ env: [{ name: 'PORT', value: '8080' }], args: ['true'] }] } });

  there(pod(), 'spec.containers.0.env.0.value', 'value');
  there(pod(), 'spec.containers.0.args.0', 'args');
  there(pod(), 'spec.replicas', 'replicas');
  there({ data: { port: '80' } }, 'data.port', 'port');
});

test('a value of several lines is not offered: written where a placeholder stands, it is not YAML any more', () => {
  const manifest = { data: { one: 'a', many: 'a\nb' } };

  assert.deepEqual(suggestedFields(manifest).map((f) => f.path), ['data.one']);
  assert.deepEqual(searchFields(manifest, 'a').map((f) => f.path), ['data.one']);
});
