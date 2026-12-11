// Multi-user phase 3, P3.2's seed (designs/multi-user/phase3-plan.md, 2.1 and D2): a person's own pod boots with
// seed/agent/person-boot.sh, links the adopted pod's claude and agy from the node's shared tools folder, which
// seed/agent/share-tools.sh fills, and never installs either (seed/terminal-tools.sh with TOOLS_SHARED). The scripts
// run for real here, in a folder of their own, with every command they would reach outside it stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { personPodDeployment } from '../dev-api/person-pod.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const PERSON_BOOT = path.join(PKG, 'seed/agent/person-boot.sh');
const SHARE_TOOLS = path.join(PKG, 'seed/agent/share-tools.sh');
const TERMINAL_TOOLS = path.join(PKG, 'seed/terminal-tools.sh');

function scratch(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

function stub(dir, name, body) {
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${ body }\n`, { mode: 0o755 });
}

/** Runs person-boot.sh in `dir` and waits for its pane restore to say it is done, or for `ms` to pass. */
async function boot(dir, { env = {}, ms = 8000 } = {}) {
  const work = path.join(dir, 'workspace');
  const r = spawnSync('/bin/sh', [PERSON_BOOT], {
    encoding: 'utf8',
    timeout:  10_000,
    env:      {
      PATH:                `${ path.join(dir, 'bin') }:/usr/bin:/bin`,
      WORKSPACE:           work,
      TOOLS_SHARED:        path.join(dir, 'tools'),
      SEED:                path.join(dir, 'seed'),
      PERSON_BOOT_SLEEP:   '0.1',
      PERSON_BOOT_TRIES:   '20',
      PERSON_BOOT_STAGGER: '0',
      ...env,
    },
  });
  const log = path.join(work, '.panes.log');

  for (const until = Date.now() + ms; Date.now() < until;) {
    const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';

    if (/ done\n|not restoring/.test(text) && fs.existsSync(path.join(dir, 'tools-ran'))) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return { ...r, work, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}

/** A pod's folder: stubs for what the boot reaches (tmux, python3, the seed's scripts), a shared claude, a pane record. */
function podFolder(t, { shared = true } = {}) {
  const dir = scratch(t, 'person-boot-');
  const bin = path.join(dir, 'bin');
  const seed = path.join(dir, 'seed');

  for (const sub of ['bin', 'seed', 'tools', 'workspace/.panes']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  stub(bin, 'tmux', 'exit 0');
  // The PID-1 reaper: it would sleep for ever.
  stub(bin, 'python3', 'exit 0');
  stub(seed, 'terminal-tools.sh', `echo "HOME_DIR=$HOME_DIR TOOLS_SHARED=$TOOLS_SHARED" > '${ path.join(dir, 'tools-ran') }'`);
  stub(seed, 'shell.sh', `echo "$*" >> '${ path.join(dir, 'shell-ran') }'`);
  if (shared) {
    stub(path.join(dir, 'tools'), 'claude', 'echo claude');
  }
  fs.writeFileSync(path.join(dir, 'workspace/.panes/h-hooks-1'), 'h-hooks-1\n/workspace/hooks/work\n/workspace/.home\nstart\n\nclaude\n');

  return dir;
}

test('person-boot.sh links claude and agy from the shared folder, installs nothing itself, and restores the panes', async(t) => {
  const dir = podFolder(t);
  const r = await boot(dir);
  const bin = path.join(r.work, '.home/.local/bin');

  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readlinkSync(path.join(bin, 'claude')), path.join(dir, 'tools/claude'));
  assert.equal(fs.readlinkSync(path.join(bin, 'agy')), path.join(dir, 'tools/agy'), 'linked though not shared: a pane held with agy says it is missing');
  assert.ok(fs.statSync(path.join(r.work, 'sessions')).isDirectory());
  // terminal-tools.sh is told where the shared copy is, so it never downloads one into this home.
  assert.equal(fs.readFileSync(path.join(dir, 'tools-ran'), 'utf8').trim(), `HOME_DIR=${ r.work }/.home TOOLS_SHARED=${ dir }/tools`);
  assert.equal(fs.readFileSync(path.join(dir, 'shell-ran'), 'utf8'), 'h-hooks-1 /workspace/hooks/work /workspace/.home start  claude\n');
  assert.match(r.log, /restoring pane h-hooks-1 in \/workspace\/hooks\/work with claude/);
  // Mutation: drop TOOLS_SHARED from the terminal-tools.sh line - the tools-ran assertion fails.
  // Mutation: link into the tools folder from the home's parent - the readlink assertions fail.
});

test('a home that held a CLI of its own takes the shared one; with nothing shared, the panes wait and are not restored', async(t) => {
  const dir = podFolder(t, { shared: false });
  const bin = path.join(dir, 'workspace/.home/.local/bin');

  fs.mkdirSync(bin, { recursive: true });
  stub(bin, 'claude', 'echo private');
  const r = await boot(dir, { env: { PERSON_BOOT_TRIES: '3' } });

  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readlinkSync(path.join(bin, 'claude')), path.join(dir, 'tools/claude'));
  assert.match(r.log, /tools never arrived; not restoring panes/);
  assert.equal(fs.existsSync(path.join(dir, 'shell-ran')), false);
});

test('with no TOOLS_SHARED in its environment, person-boot.sh still tells terminal-tools.sh where the shared copy is', async(t) => {
  const dir = podFolder(t);
  // Node leaves an undefined value out of the child's environment.
  const r = await boot(dir, { env: { TOOLS_SHARED: undefined, PERSON_BOOT_TRIES: '1' } });

  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readlinkSync(path.join(r.work, '.home/.local/bin/claude')), '/opt/dev-tools/claude');
  assert.equal(fs.readFileSync(path.join(dir, 'tools-ran'), 'utf8').trim(), `HOME_DIR=${ r.work }/.home TOOLS_SHARED=/opt/dev-tools`);
  // Mutation: drop TOOLS_SHARED from the terminal-tools.sh line - its default is not exported, so this fails where the
  // first test, whose environment carries it, passes.
});

test('agent.ts splices the MCP refresher into person-boot.sh, before its one exec, with the names the splice uses', () => {
  const mcp = read('agent-mcp.ts');
  // withMcpBoot as the bundle runs it: its TypeScript types taken out.
  const source = mcp.slice(mcp.indexOf('export function withMcpBoot('), mcp.indexOf('\n}\n', mcp.indexOf('export function withMcpBoot(')) + 3)
    .replace('export function', 'function').replace(/\(boot: string\): string/, '(boot)');
  const withMcpBoot = new Function(`${ source }\nreturn withMcpBoot;`)();
  const script = read('seed/agent/person-boot.sh');
  const spliced = withMcpBoot(script);

  assert.notEqual(spliced, script);
  assert.equal(script.match(/\nexec /g).length, 1, 'the splice anchors on the first line that starts with exec');
  assert.ok(spliced.indexOf('node /seed/mcp-refresh.mjs') < spliced.indexOf('\nexec python3'));
  assert.equal(withMcpBoot(spliced), spliced, 'once');
  assert.match(script, /^AGENT_HOME="\$WORKSPACE\/\.home"$/m, 'the splice runs the refresher with $AGENT_HOME and logs under $WORKSPACE');
  assert.match(read('agent.ts'), /if \(files\['person-boot\.sh'\]\) \{\n\s+files\['person-boot\.sh'\] = withMcpBoot\(files\['person-boot\.sh'\]\);\n\s+\}/);
  // Mutation: drop the splice from agentSourceFiles - the last assertion fails.
});

test('the person\'s pod is told where the shared CLI is, and mounts it read-only there', () => {
  const pod = personPodDeployment({ userId: 'u-b', nodeRoot: '/node', treesRoot: '/trees' });
  const container = pod.spec.template.spec.containers[0];

  assert.deepEqual(container.env.find((e) => e.name === 'TOOLS_SHARED'), { name: 'TOOLS_SHARED', value: '/opt/dev-tools' });
  assert.deepEqual(container.volumeMounts.find((m) => m.name === 'tools'), { name: 'tools', mountPath: '/opt/dev-tools', readOnly: true });
  assert.deepEqual(container.command, ['/bin/sh', '/seed/person-boot.sh']);
});

/** A home with claude linked to a native-looking binary and agy to a script, as the adopted pod's may be. */
function adoptedHome(t) {
  const dir = scratch(t, 'share-tools-');
  const home = path.join(dir, 'home');
  const versions = path.join(home, '.local/share/claude/versions');

  fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
  fs.mkdirSync(versions, { recursive: true });
  fs.writeFileSync(path.join(versions, '2.0.1'), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from('one')]), { mode: 0o755 });
  fs.symlinkSync(path.join(versions, '2.0.1'), path.join(home, '.local/bin/claude'));
  fs.writeFileSync(path.join(home, '.local/bin/agy'), '#!/bin/sh\nexec node agy.js\n', { mode: 0o755 });

  return { dir, home, versions, tools: path.join(dir, 'tools') };
}

const share = (home, tools) => spawnSync('/bin/sh', [SHARE_TOOLS, home, tools], { encoding: 'utf8', timeout: 10_000 });

test('share-tools.sh copies the binary the home links to, once, again when it changes, and never a script', (t) => {
  const { home, versions, tools } = adoptedHome(t);
  const first = share(home, tools);

  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, `shared claude\nskipped agy: not a single binary (${ home }/.local/bin/agy)\n`);
  assert.deepEqual(fs.readFileSync(path.join(tools, 'claude')), fs.readFileSync(path.join(versions, '2.0.1')));
  assert.equal(fs.statSync(path.join(tools, 'claude')).mode & 0o777, 0o755);
  assert.equal(fs.lstatSync(path.join(tools, 'claude')).isSymbolicLink(), false, 'a copy: a link would point into the adopted pod\'s home');
  assert.equal(fs.existsSync(path.join(tools, 'agy')), false);

  assert.equal(share(home, tools).stdout.split('\n')[0], 'kept claude');

  fs.writeFileSync(path.join(versions, '2.0.2'), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from('two')]), { mode: 0o755 });
  fs.rmSync(path.join(home, '.local/bin/claude'));
  fs.symlinkSync(path.join(versions, '2.0.2'), path.join(home, '.local/bin/claude'));
  assert.equal(share(home, tools).stdout.split('\n')[0], 'shared claude');
  assert.equal(fs.readFileSync(path.join(tools, 'claude'), 'utf8').slice(4), 'two');
  assert.deepEqual(fs.readdirSync(tools).sort(), ['.claude.from', 'claude'], 'no copy left under another name');
  // Mutation: copy every time - the `kept claude` assertion fails. Mutation: drop the ELF check - agy is shared.
});

test('share-tools.sh says a CLI the home does not have is missing, and clears a copy cut off half way', (t) => {
  const { home, tools } = adoptedHome(t);

  fs.rmSync(path.join(home, '.local/bin/claude'));
  fs.mkdirSync(tools);
  fs.writeFileSync(path.join(tools, '.claude.tmp.123'), 'half');
  const r = share(home, tools);

  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split('\n')[0], 'missing claude');
  assert.deepEqual(fs.readdirSync(tools), []);
});

/** terminal-tools.sh as a person's pod runs it: tmux and kubectl there, no claude, and every installer a failure. */
function runTerminalTools(t, env) {
  const dir = scratch(t, 'tools-shared-');
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const marker = path.join(dir, 'ran');

  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  for (const name of ['tmux', 'kubectl']) {
    stub(bin, name, `echo "${ name } $*" >> '${ marker }'`);
  }
  for (const name of ['apt-get', 'curl', 'npm', 'setpriv', 'sudo']) {
    stub(bin, name, `echo "${ name } $*" >> '${ marker }'\nexit 97`);
  }
  stub(bin, 'node', `echo "node $*" >> '${ marker }'`);
  const r = spawnSync('/bin/sh', [TERMINAL_TOOLS], {
    encoding: 'utf8',
    timeout:  30_000,
    env:      {
      PATH: `${ bin }:/usr/bin:/bin`, HOME: home, HOME_DIR: home, TOOLS_LOCK: path.join(dir, 'lock'), TOOLS_STATE: path.join(dir, 'state'), TOOLS_LOG: path.join(dir, 'install.log'), ...env,
    },
  });

  return {
    ...r, ran: fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim() : '', left: fs.readdirSync(dir).filter((f) => !['bin', 'home', 'ran'].includes(f)),
  };
}

test('terminal-tools.sh with TOOLS_SHARED installs no claude or agy, and still answers claude\'s first-run questions', { skip: process.getuid?.() === 0 && 'as root it would drop to uid 1000 with setpriv' }, (t) => {
  const r = runTerminalTools(t, { TOOLS_SHARED: '/opt/dev-tools', TOOLS_AGY: '1' });

  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '[tools] ready');
  assert.equal(r.ran, 'node /seed/claude-defaults.mjs', 'no apt-get, curl or npm: only the first-run answers');
  assert.deepEqual(r.left, [], 'no lock, state or install log: the installer never started');
  // Mutation: drop the TOOLS_SHARED clause from have_tools - the installer starts and `left` has its lock and log.
});

test('the install itself skips claude and agy for a shared copy, as have_tools and want_agy do', () => {
  const tools = read('seed/terminal-tools.sh');
  const install = tools.slice(tools.indexOf('install_all() {'), tools.indexOf('\n}\n', tools.indexOf('install_all() {')));

  assert.ok(install.indexOf('elif [ -n "${TOOLS_SHARED:-}" ]; then') < install.indexOf('elif ! have_claude; then'));
  assert.match(tools, /want_agy\(\) \{\n\s+\[ "\$\{TOOLS_NO_CLAUDE:-0\}" != 1 \] && \[ -z "\$\{TOOLS_SHARED:-\}" \] &&/);
});

test('dev-api copies the shared CLI before a person\'s pod starts or restarts, in the adopted pod, and starts it anyway', () => {
  const server = read('dev-api/server.mjs');
  const apply = server.slice(server.indexOf('async function personPodApply('), server.indexOf('\n}\n', server.indexOf('async function personPodApply(')));
  const tools = server.slice(server.indexOf('const personPodTools = heldFor('), server.indexOf('\n});\n', server.indexOf('const personPodTools = heldFor(')));

  assert.match(apply, /if \(start \|\| restart\) \{\n.*\n\s+await personPodTools\.get\(\)\.catch\(/);
  assert.ok(apply.indexOf('personPodTools.get()') < apply.indexOf('personPodActions('));
  assert.match(tools, /const pod = await agentPod\(\);/);
  assert.match(tools, /\['\/bin\/sh', '\/seed\/share-tools\.sh'\]/);
  assert.match(tools, /throw new Error/, 'a copy that did not happen is not held, so the next start asks again');
});

test('both scripts travel in the agent seed under their flat names, and person-boot.sh is not part of the adopted pod\'s boot', () => {
  const seed = read('seed.generated.ts');

  assert.match(seed, /"person-boot\.sh": "#!\/bin\/sh\\n# Entrypoint for a person's own agent pod/);
  assert.match(seed, /"share-tools\.sh": "#!\/bin\/sh\\n# The adopted pod's claude and agy/);
  assert.match(read('agent.ts'), /const boot = \['boot\.sh', 'tmux\.conf'\]\.filter/);
});
