// Every env value a tool's Deployment carries reaches the apiserver as a string.
//
// dev-api renders a tool's JSON templates with substitute(), which gives a string that is only `${x}` the value's own
// type, so a Service port stays a number. An env value written as `${port}` became the number 3000 and the apiserver
// refused the Deployment with a 400: the Firefox tool (CUSTOM_PORT and BIDI_LISTEN) had not started since that rule
// came in. Its env values now start with `$(DEV_EMPTY)`, a variable the kubelet expands to nothing, so dev-api leaves
// them strings and the container still reads the bare port.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  appsFromSource, renderTool, podOf, containersOf, devApiSubstitute, expandEnv,
} from './multiuser-p1-templates.mjs';

const APPS = appsFromSource();
const TOOLS = ['devServerToolApp', 'storybookToolApp', 'rancherToolApp', 'firefoxToolApp', 'e2eToolApp', 'extensionLiveToolApp'];

test('the rule that broke it: a value that is only a placeholder takes the value\'s type', () => {
  const substitute = devApiSubstitute();

  assert.equal(substitute('${port}', { port: 3000 }), 3000);
  assert.equal(substitute('$(DEV_EMPTY)${port}', { port: 3000 }), '$(DEV_EMPTY)3000');
});

test('every env value of every tool container is a string once dev-api has rendered it', () => {
  for (const name of TOOLS) {
    for (const c of containersOf(podOf(renderTool(APPS[name](), 'lte-mu-a-ws1')))) {
      for (const e of c.env || []) {
        assert.ok(typeof e.name === 'string', `${ name }: ${ c.name }: a name`);
        if (!('valueFrom' in e)) {
          assert.equal(typeof e.value, 'string', `${ name }: ${ c.name }: ${ e.name } is ${ JSON.stringify(e.value) }`);
        }
      }
    }
  }
});

test('Firefox reads its ports as it did: CUSTOM_PORT 3000, and the BiDi proxy listens on 9223', () => {
  const pod = podOf(renderTool(APPS.firefoxToolApp(), 'lte-mu-a-ws1', 'firefox'));
  const firefox = pod.containers.find((c) => c.env?.some((e) => e.name === 'CUSTOM_PORT'));
  const proxy = pod.containers.find((c) => c.env?.some((e) => e.name === 'BIDI_LISTEN'));

  assert.ok(firefox && proxy, 'both containers');
  assert.equal(expandEnv(firefox.env).CUSTOM_PORT, '3000');
  assert.equal(expandEnv(proxy.env).BIDI_LISTEN, '9223');
  // DEV_EMPTY comes first in each, since the kubelet expands only a variable defined before the reference.
  assert.equal(firefox.env[0].name, 'DEV_EMPTY');
  assert.equal(proxy.env[0].name, 'DEV_EMPTY');
  // The proxy's own reading of it, unchanged: Number("9223").
  const script = JSON.stringify(pod) + JSON.stringify(renderTool(APPS.firefoxToolApp(), 'lte-mu-a-ws1', 'firefox'));

  assert.match(script, /Number\(process\.env\.BIDI_LISTEN \|\| 9223\)/);
  assert.equal(Number(expandEnv(proxy.env).BIDI_LISTEN || 9223), 9223);
});

test('a port given at start reaches the container the same way', () => {
  const app = APPS.firefoxToolApp();
  const values = { ...app.spec.values, port: 3100, bidiPort: 9333 };
  const pod = podOf(renderTool({ ...app, spec: { ...app.spec, values } }, 'lte-mu-a-ws1', 'firefox'));
  const env = Object.assign({}, ...pod.containers.map((c) => expandEnv(c.env || [])));

  assert.equal(env.CUSTOM_PORT, '3100');
  assert.equal(env.BIDI_LISTEN, '9333');
});
