// Multi-user phase 3: the release's agent boot hash and the pod template's are taken over the same files.
//
// scripts/gen-release-notes.mjs writes a release's agent boot hash, and Dev warns before an Update whose hash differs
// that the agent pod will restart. What actually restarts it is agent.ts's agentBootVersion on the pod template. The
// two had drifted: since 2026-12-07 agentBootVersion leaves out terminal-tools.sh (shell.sh runs it again on every
// pane start), while the generator still counted it, so a change to terminal-tools.sh warned of a restart that never
// came. This holds the two to one set: the seed files whose change moves the generator's hash are exactly the ones
// agentBootVersion names, and both take withMcpBoot's splice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GENERATOR = path.join(PKG, '..', '..', 'scripts', 'gen-release-notes.mjs');

/** The generator's agentBoot, run over `pkg` instead of the tree: the script itself writes files when it is run. */
function generatorBoot() {
  const script = fs.readFileSync(GENERATOR, 'utf8');
  const start = script.indexOf('function agentBoot() {');
  const source = script.slice(start, script.indexOf('\n}\n', start) + 3);

  assert.ok(start >= 0, 'gen-release-notes.mjs has its agentBoot');

  return (pkg) => new Function('fs', 'path', 'crypto', 'PKG', `${ source }\nreturn agentBoot();`)(fs, path, crypto, pkg);
}

/** Every file of the seed, by the name the pod knows it as (scripts/gen-seed.mjs: /seed is flat). */
function seedFiles(dir = path.join(PKG, 'seed'), found = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      seedFiles(full, found);
    } else {
      found[entry.name] = path.relative(PKG, full);
    }
  }

  return found;
}

/** What agentBootVersion hashes, as agent.ts names it: keys of agentSourceFiles. */
function podTemplateKeys() {
  const agent = fs.readFileSync(path.join(PKG, 'agent.ts'), 'utf8');
  const list = /export function agentBootVersion\(\): string \{\n\s+const files = agentSourceFiles\(\);\n\s+const boot = (\[[^\]]*\])\.filter/.exec(agent);

  assert.ok(list, 'agentBootVersion names its files in one list');

  return JSON.parse(list[1].replace(/'/g, '"'));
}

test('the release\'s boot hash moves for exactly the seed files agentBootVersion hashes, and for nothing else', (t) => {
  const boot = generatorBoot();
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-hash-'));

  t.after(() => fs.rmSync(tree, { recursive: true, force: true }));
  fs.cpSync(path.join(PKG, 'seed'), path.join(tree, 'seed'), { recursive: true });
  fs.copyFileSync(path.join(PKG, 'agent-mcp.ts'), path.join(tree, 'agent-mcp.ts'));
  const before = boot(tree);
  const moved = [];

  assert.equal(before, boot(PKG), 'the copy hashes as the tree does');
  for (const [key, rel] of Object.entries(seedFiles())) {
    const file = path.join(tree, rel);
    const was = fs.readFileSync(file);

    fs.appendFileSync(file, '\n# changed\n');
    if (boot(tree) !== before) {
      moved.push(key);
    }
    fs.writeFileSync(file, was);
  }

  assert.deepEqual(moved.sort(), [...podTemplateKeys()].sort());
  assert.ok(!moved.includes('terminal-tools.sh'), 'shell.sh runs terminal-tools.sh on every pane start: it rolls no pod');
  // Mutation: put 'seed/terminal-tools.sh' back in the generator's list - `moved` has it and agentBootVersion does not.
  // Mutation: add 'shell.sh' to agentBootVersion's list - it is in the list and nothing moves the generator for it.
});

test('both take the MCP refresher\'s splice: agentSourceFiles puts withMcpBoot in boot.sh, and the generator hashes it', (t) => {
  const boot = generatorBoot();
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-hash-'));

  t.after(() => fs.rmSync(tree, { recursive: true, force: true }));
  fs.cpSync(path.join(PKG, 'seed'), path.join(tree, 'seed'), { recursive: true });
  const mcp = fs.readFileSync(path.join(PKG, 'agent-mcp.ts'), 'utf8');

  fs.writeFileSync(path.join(tree, 'agent-mcp.ts'), mcp);
  const before = boot(tree);

  fs.writeFileSync(path.join(tree, 'agent-mcp.ts'), mcp.replace('export function withMcpBoot(boot: string): string {', 'export function withMcpBoot(boot: string): string {\n  // changed'));
  assert.notEqual(boot(tree), before, 'a change to withMcpBoot moves the release\'s hash');
  assert.match(fs.readFileSync(path.join(PKG, 'agent.ts'), 'utf8'), /files\['boot\.sh'\] = withMcpBoot\(files\['boot\.sh'\] \|\| ''\);/);
});
