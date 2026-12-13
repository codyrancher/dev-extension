// Phase 4 (C4.0): api.ts domain split — guards line budget, re-exports, disjoint export names,
// and zero top-level circular-init reads of ./api across the 4 extracted domain modules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const MODULES = ['api-hooks', 'api-members', 'api-workspaces', 'api-bootstrap'];

function exportedNames(src) {
  const names = new Set();

  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|var|class|interface|type)\s+(\w+)/gm)) {
    names.add(m[1]);
  }
  for (const m of src.matchAll(/^export\s*\{([^}]+)\}/gm)) {
    for (const part of m[1].split(',')) {
      const cleaned = part.trim().split(/\s+as\s+/).pop()?.trim();

      if (cleaned) {
        names.add(cleaned);
      }
    }
  }

  return names;
}

function importsFromApi(src) {
  const names = [];

  for (const m of src.matchAll(/^import\s+\{([^}]+)\}\s+from\s+['"]\.\/api['"];/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();

      if (name) {
        names.push(name);
      }
    }
  }

  return names;
}

/** Strip function/method bodies (depth > 0) and comments to inspect only module top-level code. */
function topLevelStatements(src) {
  const noComments = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/^import\b[\s\S]*?from\s+['"][^'"]+['"];/gm, '');
  let depth = 0;
  let out = '';

  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i];

    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      out += ch;
    }
  }

  return out.replace(/^(?:export\s+)?(?:async\s+)?function\b[^\n]*/gm, '');
}

test('api.ts stays <= 1,800 lines and re-exports all 4 domain modules', () => {
  const api = read('api.ts');
  const lineCount = api.split('\n').length;

  assert.ok(lineCount <= 1800, `api.ts is ${ lineCount } lines (expected <= 1800)`);
  for (const mod of MODULES) {
    assert.ok(fs.existsSync(path.join(PKG, `${ mod }.ts`)), `${ mod }.ts exists`);
    assert.match(api, new RegExp(`^export \\* from '\\./${ mod }';$`, 'm'), `api.ts re-exports ${ mod }`);
  }
});

test('api.ts and its 4 domain modules have disjoint export names and expected domain symbols', () => {
  const seen = new Map();
  const byFile = {};

  for (const file of ['api.ts', ...MODULES.map((m) => `${ m }.ts`)]) {
    const names = exportedNames(read(file));

    byFile[file] = names;
    for (const name of names) {
      assert.ok(!seen.has(name), `duplicate export ${ name } in ${ file } and ${ seen.get(name) }`);
      seen.set(name, file);
    }
  }

  // Spot-check key domain exports live in their intended module.
  for (const fn of ['listMyHooks', 'putMyHook', 'getMyHooksContext', 'adminSetPersonHookEnabled']) {
    assert.ok(byFile['api-hooks.ts'].has(fn), `api-hooks.ts exports ${ fn }`);
  }
  for (const fn of ['checkAccess', 'listPeople', 'listMembers', 'createMemberBinding', 'patchMemberBinding']) {
    assert.ok(byFile['api-members.ts'].has(fn), `api-members.ts exports ${ fn }`);
  }
  for (const fn of ['workspaceNamespace', 'listWorkspaces', 'registrarState', 'listAllWorkspaces', 'createWorkspace', 'runHousekeepingFallback', 'workspacePod']) {
    assert.ok(byFile['api-workspaces.ts'].has(fn), `api-workspaces.ts exports ${ fn }`);
  }
  for (const fn of ['installDevResources', 'probeDevApiHealth', 'ensureDevRbac', 'releasePin', 'installPinned', 'pinnedHere', 'ensureWorkspaceApi', 'ensureUiAggregatorApi', 'ensureGithubBrowser']) {
    assert.ok(byFile['api-bootstrap.ts'].has(fn), `api-bootstrap.ts exports ${ fn }`);
  }
});

test('no domain module evaluates an ./api value import at module top level (no circular-init undefined exports)', () => {
  for (const mod of MODULES) {
    const src = read(`${ mod }.ts`);
    const imported = importsFromApi(src);
    const top = topLevelStatements(src);

    for (const sym of imported) {
      const re = new RegExp(`\\b${ sym }\\b`);

      assert.doesNotMatch(top, re, `${ mod }.ts must not read ${ sym } from ./api at module top level`);
    }
  }
});
