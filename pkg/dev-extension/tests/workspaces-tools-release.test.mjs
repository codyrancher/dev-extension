// The workspace page stops a dev server its stage has no use for, by itself. That is a write to a running thing, so it
// waits for a person to be on the page, and only the owner's visit may do it: a collaborator, a viewer or an administrator
// opening the page would otherwise stop the server the owner is using.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const tools = read('components/WorkspaceTools.vue');
const rail = read('components/WorkspaceRail.vue');
const storage = { getItem: () => null, setItem() {} };

/** One member of an Options API component, as a function to call on a stand-in `this`. */
function member(text, head, deps = {}) {
  const at = text.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, head);
  const body = text.slice(at + 5, text.indexOf('\n    },\n', at) + 6);

  return new Function(...Object.keys(deps), `return ({ ${ body } })["${ /(\w+)\(/.exec(head)[1] }"];`)(...Object.values(deps));
}

test('a leased dev server is released by a person on the page, not by a page that only drew', async() => {
  const stopped = [];
  let here = false;
  const release = member(tools, 'async releaseForStage()', {
    sessionStorage: storage, stopTool: async(...args) => stopped.push(args), pageVisit: () => ({ visited: () => here }),
  });
  const strip = {
    tools: [{ kind: 'dev-server', running: true }], workspace: 'w', released: false, idleStage: true, replace() {},
  };

  await release.call(strip);
  assert.deepEqual(stopped, [], 'nobody is here yet');
  here = true;
  await release.call(strip);
  await release.call(strip);
  assert.deepEqual(stopped, [['w', 'dev-server']], 'once per visit');
});

test('the strip looks again when the person arrives, and lets go of that when it closes', () => {
  assert.match(tools, /this\.stopVisitWait = pageVisit\(\)\.onVisit\(\(\) => this\.releaseForStage\(\)\);/);
  assert.match(tools, /beforeUnmount\(\) \{\n\s+this\.stopVisitWait\?\.\(\);/);
  assert.match(tools, /watch: \{\n\s+idleStage\(\) \{\n\s+this\.releaseForStage\(\);/);
});

test('a stage is idle only for the workspace\'s owner', () => {
  const idle = member(rail, 'idleStage()');
  const at = (stage, isOwner = true, kind = 'fix') => idle.call({ isOwner, status: { kind, stage } });

  assert.deepEqual(['coding', 'draft', 'review', 'feedback', 'approved', 'merged'].filter((s) => at(s)), ['review', 'approved', 'merged']);
  assert.equal(at('review', false), false, 'somebody else on the page');
  assert.equal(at('review', true, 'review'), false, 'a reviewer may want the app in front of them');
});

test('the workspace\'s own dev server is stopped by the same rule', async() => {
  const stopped = [];
  const stop = member(rail, 'async stopForStage()', {
    sessionStorage: storage, stopDevServer: async(name) => stopped.push(name), pageVisit: () => ({ visited: () => true }),
  });
  const page = (idleStage) => ({
    workspace: { name: 'w' }, autoStopped: false, devServer: { running: true }, idleStage,
  });

  await stop.call(page(false));
  assert.deepEqual(stopped, []);
  await stop.call(page(true));
  assert.deepEqual(stopped, ['w']);
});
