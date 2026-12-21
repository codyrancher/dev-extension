// machines-api.ts's own functions for the machines-b tests. The file is TypeScript, which node does not import, so a
// function is taken from it by its body (what runs), with the names it reaches given to it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { conversationMachine } from '../conversation-id.mjs';

const API = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'machines-api.ts'), 'utf8');

/** machines-api.ts's `name`, taking `params`, over `deps`: its body run as plain JavaScript. */
export function machinesApiFn(name, params, deps = {}) {
  const start = API.indexOf(`export function ${ name }(`);
  const open = API.indexOf(' {\n', start);
  const end = API.indexOf('\n}\n', open);

  assert.ok(start >= 0 && open > start && end > open, `machines-api.ts has ${ name }`);

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(deps), ...params, API.slice(open + 3, end))
    .bind(null, ...Object.values(deps));
}

export const machineWorkspacePath = machinesApiFn('machineWorkspacePath', ['name']);
export const machineConversationRoute = machinesApiFn('machineConversationRoute', ['id'], { conversationMachine, machineWorkspacePath });
