// Multi-user phase 3, P3.1 (designs/multi-user/phase3-plan.md 2.4, I8): no pane reaches the pod's own account by
// falling back to the apiserver's address. shell.sh starts panes without it and names the pod's account where a
// command means the pod (seed/pod-kubeconfig); R1 keeps it, counted, for a workspace pane whose tree's bin/dev-shell
// does not name that file yet. The bin/dev-shell lines are ai-skills-priv's (handoffs/ai-skills-priv-p3.md, A0): a
// fixture copy of them is run here, as multiuser-p1-dev-shell does for phase 1's.
//
// What is pinned here, each with the mutation that fails it:
//   - a drawer pane has no address, even from a tmux server that still has one (drop `-u` from PANE_ENV);
//   - a workspace pane whose bin/dev-shell lacks the marker keeps it and is listed in .panes-address (strip always);
//   - no seed file says KUBECONFIG=/dev/null or sets the address (put one back);
//   - what agentBootVersion hashes is phase 2 R2's, byte for byte, so the adopted pod does not roll (touch tmux.conf);
//   - the A0 lines reach the same `kubectl exec` with and without /seed/pod-kubeconfig;
//   - a private workspace's pane (P3.10) gets the guide beside its tree, never in it (write it in the tree).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const SHELL = read('seed/shell.sh');
const MARKER = '/seed/pod-kubeconfig';
// Made up, in the shape the kubelet sets them.
const ADDRESS = { KUBERNETES_SERVICE_HOST: '10.43.0.1', KUBERNETES_SERVICE_PORT: '443' };
const hasAddress = (env) => /^KUBERNETES_SERVICE_(HOST|PORT)=/m.test(env);

/**
 * shell.sh as it ships, over a fixture: its /seed and /workspaces are the fixture's (the marker it looks for is not),
 * and tmux is a stub. The stub records the environment it was started with (what a server it starts would hand every
 * pane), its `set-environment` calls, and runs the pane's own command line as a server would: `server: 'old'` is one
 * started before R1, which still has the address; `'new'` is one this call starts, which has none.
 */
function paneRig(t, { guide = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p3-pane-address-'));
  const seed = path.join(dir, 'seed');
  const stubs = path.join(dir, 'stubs');
  const log = path.join(dir, 'log');
  const agent = path.join(dir, 'agent');
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o755 });
  };

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(log);
  write(path.join(seed, 'terminal-tools.sh'), '#!/bin/sh\nexit 0\n');
  write(path.join(seed, 'claude-credentials.mjs'), '');
  // The guide and its renderer, standing for the pod's: which copy was written where, and when, is what is asked.
  if (guide) {
    write(path.join(seed, 'session-claude.md'), '# guide\n');
    write(path.join(seed, 'session-render.mjs'), 'process.stdout.write(`guide ${ process.env.STUB_GUIDE || 1 }\\n`);\n');
  }
  write(path.join(seed, 'shell.sh'), SHELL.replace(/\/seed\/(?!pod-kubeconfig)/g, `${ seed }/`).replaceAll('/workspaces/', `${ dir }/workspaces/`).replaceAll('__PATH_SEPARATOR__', '__'));
  write(path.join(stubs, 'tmux'), [
    '#!/bin/sh',
    'case "$*" in',
    `  *set-environment*) echo "$*" >> ${ log }/setenv; exit 0 ;;`,
    '  *has-session*) exit 1 ;;',
    '  *new-session*)',
    `    env > ${ log }/server`,
    '    for pane; do :; done',
    '    old=""',
    `    [ "$STUB_SERVER" = old ] && old="KUBERNETES_SERVICE_HOST=${ ADDRESS.KUBERNETES_SERVICE_HOST } KUBERNETES_SERVICE_PORT=${ ADDRESS.KUBERNETES_SERVICE_PORT }"`,
    `    printf 'env > %s/pane-%s\\n' ${ log } "$STUB_PANE" | env $old /bin/sh -c "$pane"`,
    '    exit 0 ;;',
    'esac',
    'exit 0',
    '',
  ].join('\n'));
  write(path.join(stubs, 'setpriv'), '#!/bin/sh\nwhile [ "$#" -gt 0 ] && [ "${1#--}" != "$1" ]; do shift; done\nexec "$@"\n');
  write(path.join(stubs, 'setsid'), '#!/bin/sh\nexec "$@"\n');

  /** A workspace tree whose bin/dev-shell names the pod's account (`marker`) or not, as A0 makes the difference. */
  const tree = (name, marker) => {
    const shell = path.join(dir, 'workspaces', name, 'bin', 'dev-shell');

    write(shell, `#!/bin/sh\n${ marker ? `KUBECONFIG=${ MARKER }` : 'KUBECONFIG=/dev/null' }\nexport KUBECONFIG\n`);

    return shell;
  };
  const run = (session, {
    prefix = '', server = 'new', workdir = 'conversations', stamp = '1',
  } = {}) => {
    const said = spawnSync('/bin/sh', [path.join(seed, 'shell.sh'), session, path.join(agent, workdir), path.join(agent, '.home'), 'shell', prefix], {
      encoding: 'utf8',
      env:      {
        PATH: `${ stubs }:${ process.env.PATH }`, CLAUDE_HARNESS_API: 'http://127.0.0.1:9', STUB_SERVER: server, STUB_PANE: session, STUB_GUIDE: stamp, ...ADDRESS,
      },
    });
    const text = (name) => (fs.existsSync(path.join(log, name)) ? fs.readFileSync(path.join(log, name), 'utf8') : null);

    assert.equal(said.status, 0, said.stderr);

    return { pane: text(`pane-${ session }`), server: text('server'), setenv: text('setenv') };
  };
  const listed = () => {
    const file = path.join(agent, '.panes-address');

    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  };

  return {
    run, tree, listed, log, agent,
  };
}

test('a drawer pane has no apiserver address, even from a tmux server that still has one, and nothing tmux starts later does', (t) => {
  const rig = paneRig(t);
  const old = rig.run('agent-1', { server: 'old' });

  assert.ok(old.pane, 'the pane ran');
  assert.match(old.pane, /^MC_SESSION=agent-1$/m);
  assert.ok(!hasAddress(old.pane), 'no KUBERNETES_SERVICE_HOST or _PORT in the pane');
  // Mutation: drop `-u` from PANE_ENV - the first assertion above fails, since this server still has the address.
  // A server this starts has none to hand out, and one already running loses it for the windows opened after.
  assert.ok(!hasAddress(old.server), 'tmux was started without it');
  assert.deepEqual(old.setenv.trim().split('\n').map((l) => l.trim()), ['set-environment -g -u KUBERNETES_SERVICE_HOST', 'set-environment -g -u KUBERNETES_SERVICE_PORT']);
  // A drawer pane lists nothing.
  assert.equal(rig.listed(), null);
});

test('R1\'s exception: a workspace pane whose bin/dev-shell does not name the pod\'s account keeps the address and is listed', (t) => {
  const rig = paneRig(t);
  const before = rig.tree('lte-alpha', false);
  const after = rig.tree('lte-beta', true);

  // From a server with no address, so the pane has it only from its own command line.
  const kept = rig.run('p-lte-alpha-1', { prefix: before });

  assert.match(kept.pane, new RegExp(`^KUBERNETES_SERVICE_HOST=${ ADDRESS.KUBERNETES_SERVICE_HOST.replaceAll('.', '\\.') }$`, 'm'));
  assert.match(kept.pane, /^KUBERNETES_SERVICE_PORT=443$/m);
  assert.match(kept.pane, new RegExp(`^CLAUDE_CODE_SHELL_PREFIX=${ before }$`, 'm'));
  assert.equal(rig.listed(), 'p-lte-alpha-1 lte-alpha\n');
  // Mutation: strip always - the first assertion fails.
  // A tree that has A0's dev-shell strips like the drawer, from an old server too, and lists nothing.
  const stripped = rig.run('p-lte-beta-1', { prefix: after, server: 'old' });

  assert.ok(!hasAddress(stripped.pane));
  assert.equal(rig.listed(), 'p-lte-alpha-1 lte-alpha\n');
  // Once lte-alpha is laid out again, its pane's next start drops its line: the count goes to 0 as R2 waits for.
  rig.tree('lte-alpha', true);
  assert.ok(!hasAddress(rig.run('p-lte-alpha-1', { prefix: before, server: 'old' }).pane));
  assert.equal(rig.listed(), '');
});

/** Every file of the seed as the pod gets it: seed/, and the extension's own additions in agent-mcp.ts. */
function seedTexts() {
  const out = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(full);
      } else {
        out[path.relative(PKG, full)] = fs.readFileSync(full, 'utf8');
      }
    }
  };

  walk(path.join(PKG, 'seed'));
  const mcp = read('agent-mcp.ts');

  for (const name of ['FIGMA_MCP_WRAPPER', 'MCP_REFRESH']) {
    const from = mcp.indexOf(`export const ${ name } = \``);

    assert.ok(from >= 0, name);
    out[`agent-mcp.ts ${ name }`] = mcp.slice(from, mcp.indexOf('\n`;\n', from));
  }

  return out;
}

test('no seed file falls back to the address: KUBECONFIG=/dev/null is gone, and what means the pod names its account', () => {
  const texts = seedTexts();

  for (const [name, text] of Object.entries(texts)) {
    assert.doesNotMatch(text, /KUBECONFIG=\/dev\/null/, name);
    assert.doesNotMatch(text, /KUBERNETES_SERVICE_(HOST|PORT):=/, `${ name } sets the address`);
  }
  // Mutation: registrar-state.sh's `KUBECONFIG=/dev/null kubectl` back - the first assertion fails.
  for (const name of ['seed/agent/rancher-credential.sh', 'seed/agent/registrar-state.sh', 'agent-mcp.ts FIGMA_MCP_WRAPPER']) {
    assert.ok(texts[name].includes(`KUBECONFIG=${ MARKER }`), name);
  }
  assert.match(texts['seed/claude-credentials.mjs'], /const POD_KUBECONFIG = '\/seed\/pod-kubeconfig';/);
  // The file itself: the mounted token by path and no secret, at the apiserver's service name.
  const config = texts['seed/pod-kubeconfig'];

  assert.match(config, /^ {6}server: https:\/\/kubernetes\.default\.svc$/m);
  assert.match(config, /^ {6}certificate-authority: \/var\/run\/secrets\/kubernetes\.io\/serviceaccount\/ca\.crt$/m);
  assert.match(config, /^ {6}tokenFile: \/var\/run\/secrets\/kubernetes\.io\/serviceaccount\/token$/m);
  assert.doesNotMatch(config, /^\s+(token|client-key-data|client-certificate-data):/m);
  // And it is in the seed the pod is given (gen-seed's /seed is flat).
  assert.ok(read('seed.generated.ts').includes(`  "pod-kubeconfig": ${ JSON.stringify(config) },`), 'seed.generated.ts has the file as it is');
});

/**
 * What agentBootVersion hashes (agent.ts): boot.sh with withMcpBoot's splice, and tmux.conf. Its hash at phase 2's R2
 * (9e48c0c7cf), worked out from that commit's sources the same way. The adopted Deployment's pod template is pinned
 * beside it in multiuser-p3-person-pod.test.mjs.
 */
const BOOT_AT_R2 = '6e50178d6e061df24a9b20604d3b705045cd064217f5b5846d8707d1eb206eff';

test('the adopted pod does not roll: what agentBootVersion hashes is byte-identical to phase 2 R2\'s', () => {
  const mcp = read('agent-mcp.ts');
  const from = mcp.indexOf('export function withMcpBoot(boot: string): string {');

  assert.ok(from >= 0);
  // eslint-disable-next-line no-new-func
  const withMcpBoot = new Function(`${ mcp.slice(from, mcp.indexOf('\n}\n', from) + 2).replace('export function withMcpBoot(boot: string): string {', 'function withMcpBoot(boot) {') }\nreturn withMcpBoot;`)();
  const boot = withMcpBoot(read('seed/agent/boot.sh'));
  const text = JSON.stringify([['boot.sh', boot], ['tmux.conf', read('seed/tmux.conf')]]);

  assert.ok(boot.includes('node /seed/mcp-refresh.mjs'), 'the splice took');
  assert.equal(crypto.createHash('sha256').update(text).digest('hex'), BOOT_AT_R2);
  // Mutation: touch tmux.conf - fails. The generated copies are the same bytes, so the pod is given what is pinned.
  const generated = read('seed.generated.ts');

  for (const [name, file] of [['boot.sh', 'seed/agent/boot.sh'], ['tmux.conf', 'seed/tmux.conf']]) {
    assert.ok(generated.includes(`  ${ JSON.stringify(name) }: ${ JSON.stringify(read(file)) },`), name);
  }
  assert.match(read('agent.ts'), /const boot = \['boot\.sh', 'tmux\.conf'\]\.filter\(\(key\) => key in files\);/);
});

/* eslint-disable no-template-curly-in-string */
/**
 * A0's lines (handoffs/ai-skills-priv-p3.md), verbatim: in layout.mjs's `wrapper` (bin/dev-shell) and `e2eShell`
 * (bin/e2e-shell), each in place of the non-downstream branch's `KUBECONFIG=/dev/null` and `export KUBECONFIG`.
 * Where the handoff's text changes, change it here too.
 */
const A0_DEV_SHELL = [
  '# As the pod, not as the person. That home also holds the kubeconfig the person\'s Rancher',
  '# token was written into, and when that expires - which is the thing this whole arrangement',
  '# exists to stop mattering - every command in every conversation would start failing with',
  '# "you must be logged in to the server". So kubectl is the pod\'s own service account, which is',
  '# what is entitled to exec into a workspace anyway: by its name where the pod has',
  '# /seed/pod-kubeconfig (multi-user phase 3), since its panes have no apiserver address to fall',
  '# back on; else an empty KUBECONFIG, which sends kubectl to that account by the address.',
  'if [ -f /seed/pod-kubeconfig ]; then KUBECONFIG=/seed/pod-kubeconfig; else KUBECONFIG=/dev/null; fi',
  'export KUBECONFIG',
  'KARGS=',
];
const A0_E2E_SHELL = [
  '# The pod\'s own account, as dev-shell names it.',
  'if [ -f /seed/pod-kubeconfig ]; then KUBECONFIG=/seed/pod-kubeconfig; else KUBECONFIG=/dev/null; fi',
  'export KUBECONFIG',
  'KARGS=',
];
/* eslint-enable no-template-curly-in-string */

test('A0\'s lines reach the same kubectl exec with and without /seed/pod-kubeconfig, and carry the marker shell.sh reads', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p3-a0-'));
  const config = path.join(dir, 'pod-kubeconfig');
  const stubs = path.join(dir, 'stubs');
  const log = path.join(dir, 'log');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(stubs);
  fs.mkdirSync(log);
  // kubectl writes its argv up to `--` and the KUBECONFIG it was given, then runs what follows `--` here.
  fs.writeFileSync(path.join(stubs, 'kubectl'), `#!/bin/sh\nprintf '%s\\n' "$KUBECONFIG" > ${ log }/config\n: > ${ log }/argv\nwhile [ "$#" -gt 0 ] && [ "$1" != -- ]; do printf '%s\\n' "$1" >> ${ log }/argv; shift; done\nshift\nexec "$@"\n`, { mode: 0o755 });
  const script = (name, lines, container) => {
    const file = path.join(dir, name);

    fs.writeFileSync(file, [
      '#!/bin/sh',
      `NS=dev-lte-alpha${ container === 'e2e' ? '-e2e' : '' }`,
      ...lines.map((line) => line.replaceAll(MARKER, config)),
      `exec kubectl $KARGS exec -i -n "$NS" "deploy/$NS" -c ${ container } -- /bin/sh -c 'eval "$1"' sh "$@"`,
      '',
    ].join('\n'), { mode: 0o755 });

    return file;
  };
  const reach = (file) => {
    const said = spawnSync(file, ['echo ran'], { encoding: 'utf8', env: { PATH: `${ stubs }:${ process.env.PATH }` } });

    assert.equal(said.status, 0, said.stderr);
    assert.equal(said.stdout, 'ran\n');

    return { argv: fs.readFileSync(path.join(log, 'argv'), 'utf8'), config: fs.readFileSync(path.join(log, 'config'), 'utf8').trim() };
  };

  for (const [name, lines, container] of [['dev-shell', A0_DEV_SHELL, 'workspace'], ['e2e-shell', A0_E2E_SHELL, 'e2e']]) {
    const file = script(name, lines, container);

    fs.rmSync(config, { force: true });
    const without = reach(file);

    fs.writeFileSync(config, 'apiVersion: v1\n');
    const named = reach(file);

    assert.equal(without.config, '/dev/null', `${ name }: a pod from before it goes on as today`);
    assert.equal(named.config, config, `${ name }: the pod's account by name`);
    assert.equal(named.argv, without.argv, `${ name }: the same exec`);
    assert.equal(named.argv, `exec\n-i\n-n\ndev-lte-alpha${ container === 'e2e' ? '-e2e' : '' }\ndeploy/dev-lte-alpha${ container === 'e2e' ? '-e2e' : '' }\n-c\n${ container }\n`);
  }
  // What shell.sh looks for in a tree's bin/dev-shell is in A0's lines, so a tree laid out with them strips.
  assert.ok(SHELL.includes(`grep -q ${ MARKER } "$SHELL_PREFIX"`));
  assert.ok(A0_DEV_SHELL.join('\n').includes(MARKER));
});

test('a private workspace\'s pane gets the drawer\'s guide beside its tree, refreshed, and never in the tree', (t) => {
  const rig = paneRig(t, { guide: true });
  const at = (rel) => path.join(rig.agent, rel);
  const text = (rel) => (fs.existsSync(at(rel)) ? fs.readFileSync(at(rel), 'utf8') : null);

  // The hooks workspace's tree, `<root>/hooks/work`: the guide is the workspace folder's, which claude reads from the tree.
  rig.run('h-hooks-1', { workdir: 'hooks/work' });
  assert.equal(text('hooks/CLAUDE.md'), 'guide 1\n');
  assert.equal(text('hooks/work/CLAUDE.md'), null, 'nothing in the person\'s tree');
  // Refreshed on each start, as the shared directory's is, and a CLAUDE.md of the person's own in the tree is theirs.
  fs.writeFileSync(at('hooks/work/CLAUDE.md'), 'mine\n');
  rig.run('h-hooks-1', { workdir: 'hooks/work', stamp: '2' });
  assert.equal(text('hooks/CLAUDE.md'), 'guide 2\n');
  assert.equal(text('hooks/work/CLAUDE.md'), 'mine\n');

  // Unchanged elsewhere: the shared directory is refreshed; a directory of its own is written once.
  rig.run('agent-1', { stamp: '3' });
  assert.equal(text('conversations/CLAUDE.md'), 'guide 3\n');
  rig.run('agent-1', { workdir: 'sessions/agent-1', stamp: '4' });
  rig.run('agent-1', { workdir: 'sessions/agent-1', stamp: '5' });
  assert.equal(text('sessions/agent-1/CLAUDE.md'), 'guide 4\n');
  // Only `<root>/<name>/work` with a workspace's name: deeper, or another name's shape, is a directory of its own.
  rig.run('agent-2', { workdir: 'a/b/work', stamp: '6' });
  assert.equal(text('a/b/work/CLAUDE.md'), 'guide 6\n');
  assert.equal(text('a/b/CLAUDE.md'), null);
  rig.run('agent-3', { workdir: 'Odd_Name/work', stamp: '7' });
  assert.equal(text('Odd_Name/work/CLAUDE.md'), 'guide 7\n');
  // Mutation: GUIDE_DIR always $WORKDIR - the first assertion fails and the tree gets the guide.
  // Mutation: no `[ "$GUIDE_DIR" != "$WORKDIR" ]` - the second start leaves guide 1.
  // Mutation: no full-path check - the shared directory's guide lands in its parent, and conversations/ has none.
  // Mutation: no name check - a/b/work's guide lands in a/b.
});


/**
 * The pod's agents-api (state-api.mjs) over `root` as its /workspace, answering /healthz. Its tmux is a stub listing
 * `live()`'s sessions, and a pod with no tmux server when that is empty.
 */
function agentsApi(t, root, live) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p3-pane-api-'));
  const token = 'e'.repeat(64);
  const port = 24000 + (process.pid % 2000);
  const list = path.join(dir, 'sessions');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const file of ['seed/agent/state-api.mjs', 'agent-reads.mjs', 'chat-read.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(dir, path.basename(file)));
  }
  fs.mkdirSync(path.join(dir, 'stubs'));
  fs.writeFileSync(path.join(dir, 'stubs', 'tmux'), `#!/bin/sh\n[ "$1" = list-sessions ] && [ -s '${ list }' ] && exec cat '${ list }'\necho 'no server running' >&2\nexit 1\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'token'), token, { mode: 0o600 });
  const service = spawn(process.execPath, [path.join(dir, 'state-api.mjs')], {
    env: {
      ...process.env, PATH: `${ path.join(dir, 'stubs') }:${ process.env.PATH }`, STATE_API_PORT: String(port), STATE_API_SEED: dir, STATE_API_TOKEN_FILE: path.join(dir, 'token'), STATE_API_AGENT_ROOT: root,
    },
    stdio: 'ignore',
  });

  t.after(() => service.kill('SIGKILL'));

  return async() => {
    fs.writeFileSync(list, live().map((name) => `${ name }\n`).join(''));
    for (let i = 0; i < 100; i++) {
      try {
        return (await (await fetch(`http://127.0.0.1:${ port }/healthz`, { headers: { 'x-state-token': token } })).json()).panesAddress;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    throw new Error('agents-api did not answer');
  };
}

test('a shell pane on the old road is reported while its tmux session lives, and a pane that names the pod\'s account never is', async(t) => {
  const rig = paneRig(t);
  const before = rig.tree('lte-alpha', false);
  const after = rig.tree('lte-beta', true);
  let live = [];
  const reported = agentsApi(t, rig.agent, () => live);

  // Both are shell-mode panes, as the test site's checks open them (N=41): shell.sh lists the first and records neither
  // in .panes/, which is why that record could not be what is counted.
  assert.match(rig.run('p-lte-alpha-1', { prefix: before }).pane, /^KUBERNETES_SERVICE_HOST=/m);
  assert.ok(!hasAddress(rig.run('p-lte-beta-1', { prefix: after }).pane));
  assert.equal(rig.listed(), 'p-lte-alpha-1 lte-alpha\n');
  assert.ok(!fs.existsSync(path.join(rig.agent, '.panes', 'p-lte-alpha-1')), 'a shell pane has no .panes/ record');

  live = ['mc-p-lte-alpha-1', 'mc-p-lte-beta-1'];
  assert.deepEqual(await reported(), [{ pane: 'p-lte-alpha-1', workspace: 'lte-alpha' }], 'the live one on the old road, and not the one with A0\'s dev-shell');
  // Mutation: count on the old `.panes/<pane>` record - this is [], the miss N=41 found.
  live = ['mc-p-lte-beta-1'];
  assert.deepEqual(await reported(), [], 'its session ended');
  // Mutation: drop the live-session check - p-lte-alpha-1 is still reported here.
  live = [];
  assert.deepEqual(await reported(), [], 'no tmux server');
});
