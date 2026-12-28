// The e2e runner (lte.ts, e2eToolApp): somewhere to run Cypress, because the workspace pod has no display and none of
// the browsers' libraries. An agent that unpacked Xvfb into its scratchpad on 2026-11-18 found why it is a pod of its
// own: a background process started through `kubectl exec` dies with the exec, and the workspace's first process,
// `sleep`, never reaps, so every Cypress that exited stayed a zombie.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TOOL_LIMITS } from '../tool-limits.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const lte = read('lte.ts');
const app = lte.slice(lte.indexOf('function e2eToolApp(): Json {'), lte.indexOf('function storybookToolApp(): Json {'));

test('a pinned Cypress image, a display that is the container\'s own process, and a pod whose PID 1 reaps', () => {
  assert.match(lte, /const E2E_IMAGE = 'cypress\/browsers:node-24\.\d+\.\d+-chrome-[\d.]+-1-ff-[\d.]+-edge-[\d.]+-1';/, 'an exact tag, Node 24 like the workspaces');
  assert.match(app, /shareProcessNamespace: true,/, 'pause is PID 1, and pause reaps');
  assert.match(app, /'exec Xvfb :99 -screen 0 1920x1080x24 -nolisten tcp',/, 'the kubelet restarts the display if it dies');
  assert.match(app, /env: {7}\[\{ name: 'DISPLAY', value: ':99' \}\],/);
  assert.match(app, /exec setpriv --reuid=1000 --regid=1000 --clear-groups \/bin\/bash -c/, 'as the tree\'s owner, with no passwd entry needed');
  assert.match(app, /'node_modules\/\.bin\/cypress verify >\/dev\/null 2>&1 \|\| node_modules\/\.bin\/cypress install \|\|/, 'the shared binary, installed once');
  assert.match(app, /test -f \/tmp\/e2e-cypress-ok && test -S \/tmp\/\.X11-unix\/X99/, 'ready once Cypress verifies and the display is up');
  assert.match(app, /\{ name: 'dshm', emptyDir: \{ medium: 'Memory', sizeLimit: '2Gi' \} \}/);
  assert.doesNotMatch(app, /toolService\(|containerPort/, 'it serves nothing, so no Service and no port');
  assert.match(lte, /firefoxToolApp\(\), e2eToolApp\(\), extensionLiveToolApp\(\)\];/);
});

test('dev-api knows the kind, and answers how to exec into it rather than an address no Service answers', () => {
  const server = read('dev-api/server.mjs');

  assert.match(server, /firefox: 'lte-firefox', e2e: 'lte-e2e', \[LIVE_SLOT_KIND\]: 'lte-extension-live',/);
  assert.match(server, /const TOOL_EXEC_CONTAINERS = \{ e2e: 'e2e' \};/);
  assert.match(server, /if \(TOOL_EXEC_CONTAINERS\[kind\]\) \{\n\s+return \{ \.\.\.tool, url: '', exec: \{ namespace, deployment: namespace, container: TOOL_EXEC_CONTAINERS\[kind\] \} \};/);
});

test('the page lists it on the Tools page, not on the workspace strip, and two run at once at most', () => {
  assert.match(read('config/constants.ts'), /export const TOOL_KINDS = \[[^\]]*'e2e'[^\]]*\] as const;/);
  assert.match(read('config/constants.ts'), /e2e: {14}'lte-e2e',/);
  assert.match(read('tools.ts'), /export const TOOL_ORDER: ToolKind\[\] = \[[^\]]*'e2e'/);
  assert.match(read('tools.ts'), /export const TOOLS_SHOWN: ToolKind\[\] = \['storybook', 'rancher'\];/, 'an agent\'s tool, like the dev server');
  assert.equal(TOOL_LIMITS.e2e, 2);
  assert.match(read('agent-seed/CLAUDE.dev.md'), /`tools start e2e`, then\n`e2e-shell '<command>'`/);
});

test('every tool route takes a kind with a digit in it: e2e reached none of them in 0.3.828', () => {
  const server = read('dev-api/server.mjs');
  const routes = [...server.matchAll(/\['(GET|POST|DELETE)', (\/\^\\\/tools\\\/[^\n]*?\$\/), /g)];

  assert.equal(routes.length, 12, '7 workspace tool routes + 5 personal /tools/me routes');
  for (const [, method, literal] of routes) {
    const re = new RegExp(literal.slice(1, -1));
    const isMe = /\\\/tools\\\/me/.test(literal);
    const base = isMe ? '/tools/me' : '/tools/lte-x';
    const path = /renew/.test(literal)
      ? `${ base }/e2e/renew`
      : /stop/.test(literal)
        ? `${ base }/e2e/stop`
        : /logs/.test(literal)
          ? `${ base }/e2e/logs`
          : (literal === '/^\\/tools\\/me$/' || (/\(\[a-z0-9-\]\+\)\$/.test(literal) && !isMe && !/\\\/\(\[a-z0-9-\]\+\)\\\//.test(literal)) ? base : `${ base }/e2e`);

    assert.match(path, re, `${ method } ${ literal }`);
  }
});
