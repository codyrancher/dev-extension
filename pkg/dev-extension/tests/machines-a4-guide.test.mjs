/**
 * The agent guide's part of machine workspaces (designs/machines/spec.md 5.4, p1-plan.md step A4, W1): the two
 * bullets, word for word, in the guide as a session renders it, after the workspace bullet; and the operation and
 * route they point the agent at in dev-api's OpenAPI document.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSessionTemplate, sessionTemplateValues } from '../seed/agent/session-render.mjs';
import { OPENAPI } from '../dev-api/openapi.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The spec's text, as it is there.
const BULLETS = `- **A workspace on one of the person's machines** is \`POST $API/me/machines/<id>/workspaces\` with
  \`{"name": "home-server", "folder": "~/home-server"}\`. \`GET $API/me/machines\` lists their machines: match the one
  they named by \`name\`, and ask when none or several match. Name the workspace for the folder, unless that name is
  taken (409): then add the machine's name. The folder must already exist on the machine. A 400 says it does not; say
  so, and do not make it. A 409 for the machine's state says it is not connected; name the state and point them at
  the machine's card in the footer's list. The answer's \`url\` is the workspace's page: link it. A folder on a Windows
  machine is as Windows writes it, \`C:\\Users\\dev\\site\`.
- **Adding, removing or signing in to a machine** is the person's own, in the footer's list beside the Ranchers
  ("Add a machine", and each machine's card). You cannot: those routes answer 403 to you. You cannot reach a machine
  over SSH either: its key and password are for Workbench's machine tabs only.
`;

test('the rendered guide has both machine bullets word for word, after the workspace bullet and before the Rancher one (W1)', () => {
  const source = fs.readFileSync(path.join(PKG, 'seed/agent/session-claude.md'), 'utf8');

  for (const adoptedPod of [false, true]) {
    const guide = renderSessionTemplate(source, sessionTemplateValues({ adoptedPod }));
    const section = guide.slice(guide.indexOf('## Making a workspace or a Rancher'), guide.indexOf('\n## ', guide.indexOf('## Making a workspace or a Rancher') + 3));
    const at = section.indexOf(BULLETS);

    assert.ok(at > 0, `both bullets, as the spec has them (adoptedPod ${ adoptedPod })`);
    assert.ok(section.lastIndexOf('`$API/openapi.json` has the whole shape.\n', at) === at - '`$API/openapi.json` has the whole shape.\n'.length, 'right after the workspace bullet');
    assert.ok(section.slice(at + BULLETS.length).startsWith('- **A Rancher** is '), 'and before the Rancher one');
  }
});

test('what the bullets point at is in dev-api\'s OpenAPI document: createMachineWorkspace on the workspaces route, and the machines list', () => {
  const made = OPENAPI.paths['/me/machines/{id}/workspaces']?.post;

  assert.equal(made?.operationId, 'createMachineWorkspace');
  for (const status of ['400', '409']) {
    assert.ok(made.responses[status], `its ${ status }, which the guide says what to do with`);
  }
  assert.ok(OPENAPI.paths['/me/machines']?.get, 'GET /me/machines');
});
