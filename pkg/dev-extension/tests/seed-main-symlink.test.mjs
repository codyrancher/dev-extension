// Every seed script that runs only as the main module still runs when it is started through a symlink.
//
// /seed is a ConfigMap volume: `/seed/<name>` links to `..data/<name>`, and `..data` to a timestamped directory. node
// resolves those links for import.meta.url and leaves process.argv[1] as typed, so a script that compared the two as
// written did nothing there and exited 0: `hooks put` saved nothing, and session-render.mjs printed nothing, so every
// guide was session-guide.sh's fallback, both sides of each {{#if}} at once. This lays the seed out as the kubelet
// does and runs each script through its link, with a scratch HOME and a PATH of node and the fakes it is given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The seed's files by name, flat as /seed is: everything under seed/, and what gen-seed.mjs copies in beside it. */
function seedFiles() {
  const shared = /^const SHARED = (\[.*\]);$/m.exec(fs.readFileSync(path.join(PKG, '../../scripts/gen-seed.mjs'), 'utf8'))[1];
  const own = fs.readdirSync(path.join(PKG, 'seed'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());

  return Object.fromEntries([
    ...own.map((e) => path.join(e.parentPath || e.path, e.name)),
    ...JSON.parse(shared.replaceAll('\'', '"')).map((f) => path.join(PKG, f)),
  ].map((f) => [path.basename(f), fs.readFileSync(f, 'utf8')]));
}

/** A command that prints `out`, with the shell's own printf: the PATH has nothing else on it. */
const fake = (out = '') => `#!/bin/sh\nprintf '%s' '${ out }'\n`;

/** How each is run: nothing outside the scratch directory is read or written, and what it prints shows its main code ran. */
const RUNS = {
  'claude-credentials.mjs': {
    // `place` answers from the fresh cache beside the home, so dev-api is not asked.
    args:   () => ['place', 'credential'],
    before: (dir) => fs.writeFileSync(path.join(dir, '.agent-places'), JSON.stringify({
      at: new Date().toISOString(), pod: 'pod-a', places: { credential: { namespace: 'ns-a', name: 'cred-a' } },
    })),
    want: { status: 0, stdout: /^ns-a cred-a\n$/ },
  },
  'hooks-cli.mjs': { args: () => ['no-such-command'], want: { status: 2, stderr: /Unknown command "no-such-command"/ } },
  'id-repair.mjs': { args: (dir) => [dir], want: { status: 0, stdout: /"repairs":0/ } },
  'machine-shell.mjs': {
    // No socket there: it says the machine was let go of, as it does when agents-api closes it.
    args: (dir) => [path.join(dir, 'none.sock'), 'true'],
    want: { status: 255, stderr: /let go of this chat's machine/ },
  },
  'mcp-sync.mjs':    { args: () => ['no-such-verb'], want: { status: 1, stderr: /usage: mcp-sync\.mjs/ } },
  'person-store.mjs': {
    args:  () => ['A_KEY'],
    fakes: {
      curl:    fake(JSON.stringify({ userId: 'person-a', moved: ['secrets'] })),
      kubectl: fake(JSON.stringify({ data: { A_KEY: Buffer.from('a value').toString('base64') } })),
    },
    want: { status: 0, stdout: /^a value$/ },
  },
  // No login in the scratch home and no agy on the PATH: both say so, and nobody is asked anything.
  'plan-usage.mjs':  { args: () => [], want: { status: 0, stdout: /not signed in.*not installed/s } },
  'rancher-ec2.mjs': { args: () => ['list'], want: { status: 1, stderr: /RANCHER_EC2_CREDENTIAL must name/ } },
  // --dry-run closes nothing, and the fake tmux has no sessions, so no real pane is looked at.
  'rest-idle.mjs':   { args: () => ['--dry-run'], fakes: { tmux: fake(), ps: fake() }, want: { status: 0, stdout: /^@@END\n$/ } },
  'session-render.mjs': {
    // Not signed in, so gitIdentity is false; the fallback would keep "AB".
    args:   (dir) => [path.join(dir, 'template.md')],
    before: (dir) => fs.writeFileSync(path.join(dir, 'template.md'), 'guide {{#if gitIdentity}}A{{else}}B{{/if}}\n'),
    want:   { status: 0, stdout: /^guide B\n$/ },
  },
};

/** A scratch directory with the seed laid out as a ConfigMap volume, and `run(name, importer)` to start one there. */
function volume(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-main-'));
  const seed = path.join(root, 'seed');
  const stamp = '..2026_01_01_00_00_00.000000001';

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(seed, stamp), { recursive: true });
  fs.symlinkSync(stamp, path.join(seed, '..data'));
  for (const [name, contents] of Object.entries(seedFiles())) {
    fs.writeFileSync(path.join(seed, stamp, name), contents, { mode: 0o755 });
    fs.symlinkSync(path.join('..data', name), path.join(seed, name));
  }

  return (name, importer = false) => {
    const { args, fakes = {}, before } = RUNS[name];
    const dir = fs.mkdtempSync(path.join(root, 'run-'));
    const [home, bin] = ['home', 'bin'].map((d) => path.join(dir, d));
    let script = path.join(seed, name);

    fs.mkdirSync(home);
    fs.mkdirSync(bin);
    fs.symlinkSync(process.execPath, path.join(bin, 'node'));
    Object.entries(fakes).forEach(([tool, text]) => fs.writeFileSync(path.join(bin, tool), text, { mode: 0o755 }));
    before?.(dir);
    if (importer) {
      fs.writeFileSync(path.join(dir, 'importer.mjs'), `await import(${ JSON.stringify(script) });\n`);
      script = path.join(dir, 'importer.mjs');
    }

    return spawnSync(process.execPath, [script, ...args(dir)], {
      cwd: dir, encoding: 'utf8', timeout: 30_000, env: { HOME: home, PATH: bin },
    });
  };
}

test('every seed script with a main-module check is in the table, so none is left untried', () => {
  const checked = Object.entries(seedFiles())
    .filter(([name, text]) => /\.m?js$/.test(name) && text.split('\n').some((l) => l.includes('process.argv[1]') && l.includes('import.meta.url')))
    .map(([name]) => name);

  assert.deepEqual(checked.sort(), Object.keys(RUNS).sort());
});

test('each runs its main code through the volume\'s links, and none of it when another module imports it', async(t) => {
  const run = volume(t);

  for (const [name, { want }] of Object.entries(RUNS)) {
    await t.test(name, () => {
      const r = run(name);

      assert.equal(r.status, want.status, r.stderr);
      want.stdout && assert.match(r.stdout, want.stdout);
      want.stderr && assert.match(r.stderr, want.stderr);
      const imported = run(name, true);

      assert.deepEqual([imported.status, imported.stdout, imported.stderr], [0, '', '']);
    });
  }
});

test('session-guide.sh keeps the guide that is there when the renderer fails, and writes the bare text only where there is none', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-fallback-'));
  const guide = path.join(dir, 'conversations/CLAUDE.md');
  const start = (render) => {
    fs.writeFileSync(path.join(dir, 'session-render.mjs'), render);
    const r = spawnSync('/bin/sh', [path.join(dir, 'session-guide.sh'), path.dirname(guide), path.join(dir, '.home'), ''], { encoding: 'utf8' });

    assert.equal(r.status, 0, r.stderr);

    return [fs.readFileSync(guide, 'utf8'), fs.readdirSync(path.dirname(guide)).length];
  };

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(guide));
  fs.writeFileSync(path.join(dir, 'session-claude.md'), 'guide {{#if a}}yes{{else}}no{{/if}}\n');
  fs.copyFileSync(path.join(PKG, 'seed/agent/session-guide.sh'), path.join(dir, 'session-guide.sh'));

  assert.deepEqual(start('process.exit(1);'), ['guide yesno\n', 1]);
  assert.deepEqual(start('process.stdout.write("rendered\\n");'), ['rendered\n', 1]);
  assert.deepEqual(start('process.exit(1);'), ['rendered\n', 1], 'one that fails keeps it');
  assert.deepEqual(start(''), ['rendered\n', 1], 'and so does one that prints nothing');
});

test('hooks: --json takes no value, wherever it is written', async() => {
  const { hooksCliParseArgs } = await import('../seed/hooks-cli.mjs');

  assert.deepEqual(hooksCliParseArgs(['get', '--json', 'my-hook']), { cmd: 'get', positionals: ['my-hook'], flags: { json: true } });
  assert.deepEqual(hooksCliParseArgs(['put', 'a', '--kind', 'nav', 'f.mjs']).flags, { kind: 'nav' });
});
