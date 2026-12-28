// A template keeps the quotes round a placeholder where Kubernetes takes text alone. Without them an environment value
// of 8080 reached the cluster as a number, and an App that had saved well could not be installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

import { TEXT } from '../fields.ts';
import { substituteValues } from '../render-core.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const jsyaml = createRequire(import.meta.url)('js-yaml');
const source = fs.readFileSync(path.join(PKG, 'import-resource.ts'), 'utf8');
const at = source.indexOf('export function dumpTemplate(');
const dumpTemplate = new Function('jsyaml', 'TEXT', `${ stripTypeScriptTypes(source.slice(at, source.indexOf('\n}\n', at) + 2)).replace('export ', '') }; return dumpTemplate;`)(jsyaml, TEXT);

/** What the cluster is sent for `manifest`, every placeholder in it given `value`. */
const sent = (manifest, value) => jsyaml.load(substituteValues(dumpTemplate(manifest), { v: value }));

test('text stays text and a number becomes one, whatever the parameter is given', () => {
  const pod = {
    metadata: { labels: { 'example.com/tier': '${v}' }, annotations: { note: '${v}' } },
    spec:     { replicas: '${v}', template: { spec: { containers: [{ image: 'web:${v}', args: ['--port', '${v}'], env: [{ name: 'PORT', value: '${v}' }], ports: [{ containerPort: '${v}' }] }] } } },
  };

  assert.deepEqual(sent(pod, '8080'), {
    metadata: { labels: { 'example.com/tier': '8080' }, annotations: { note: '8080' } },
    spec:     { replicas: 8080, template: { spec: { containers: [{ image: 'web:8080', args: ['--port', '8080'], env: [{ name: 'PORT', value: '8080' }], ports: [{ containerPort: 8080 }] }] } } },
  });
  assert.deepEqual(sent({ data: { 'index.html': '${v}', on: '${v}' } }, 'true'), { data: { 'index.html': 'true', on: 'true' } });
});

test('a file inside a ConfigMap is not touched, and a placeholder reads as one again when the App is opened', () => {
  const manifest = { data: { 'app.yaml': "port: '${v}'\nlist:\n- '${v}'\n" }, spec: { replicas: '${v}', list: ['${v}'] } };
  const text = dumpTemplate(manifest);

  assert.match(text, /replicas: \$\{v\}\n/);
  assert.match(text, /- \$\{v\}\n/);
  assert.deepEqual(jsyaml.load(text), manifest);
});
