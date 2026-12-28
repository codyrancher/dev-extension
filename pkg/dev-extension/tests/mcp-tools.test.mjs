// Tools for every CLI (designs/agy-mcp/design.md): one registry (mcp-tools.mjs), every CLI's config kept in step with
// it by agents-api (mcp-sync.mjs), and each tool started with its key read as it starts. Each test fails with the part
// it names undone. Scratch homes only: nothing here reads the person's store or writes under /workspace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CLI_CHOICES } from '../agent-clis.mjs';
import {
  EXCLUDED, SINKS, TOOLS, acpShape, toolEntry,
} from '../mcp-tools.mjs';
import { acpServers, stateFile, sync } from '../mcp-sync.mjs';
import { ACP_PROTOCOL_VERSION, AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const ME = {
  owner: 'local---u-aaaaa', userId: 'u-aaaaa', name: 'A', agentPod: 'dev-agents/agent', moved: ['secrets'],
};
const FIGMA = { command: '/bin/sh', args: ['/seed/figma-mcp.sh'] };
const PROBE = "  probe: {\n    label: 'Probe', secret: 'PROBE_KEY', command: 'probe-server', args: ['--stdio'], env: { PROBE_MODE: 'on' },\n  },\n";

function scratch(t, prefix = 'mcp-tools-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

/** A home beside its state file, with each CLI's config as given (a string as it is, else JSON; undefined: none). */
function homeWith(t, { claude, agy } = {}) {
  const home = path.join(scratch(t), '.home');

  for (const [file, body] of [['.claude.json', claude], ['.gemini/config/mcp_config.json', agy]]) {
    if (body !== undefined) {
      fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
      fs.writeFileSync(path.join(home, file), typeof body === 'string' ? body : JSON.stringify(body));
    }
  }
  fs.mkdirSync(home, { recursive: true });

  return home;
}

const raw = (home, cli) => {
  try {
    return fs.readFileSync(SINKS[cli].file(home), 'utf8');
  } catch {
    return undefined;
  }
};
const servers = (home, cli) => JSON.parse(raw(home, cli)).mcpServers;

/**
 * The seed's MCP files laid out flat as /seed has them, the registry with `probe` added to it, and a PATH whose curl
 * answers GET /me and whose kubectl answers the person's store (`store`), as person-store.mjs asks them.
 */
function seedWithProbe(t, store) {
  const dir = scratch(t, 'mcp-seed-');
  const bin = path.join(dir, 'bin');
  const registry = read('mcp-tools.mjs');

  assert.ok(registry.includes('export const TOOLS = {\n'));
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(dir, 'mcp-tools.mjs'), registry.replace('export const TOOLS = {\n', `export const TOOLS = {\n${ PROBE }`));
  for (const file of ['mcp-sync.mjs', 'agent-mcp.ts', 'seed/agent/person-store.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(dir, path.basename(file)));
  }
  const secret = {
    metadata: { namespace: `dev-u-${ ME.userId }`, name: 'secrets' },
    data:     Object.fromEntries(Object.entries(store).map(([k, v]) => [k, Buffer.from(v).toString('base64')])),
  };

  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\ncase "$*" in *"/me") printf '%s' '${ JSON.stringify(ME) }'; exit 0 ;; esac\nexit 7\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'kubectl'), `#!/bin/sh\necho "$KUBECONFIG" >> "${ dir }/kubeconfig.log"
[ "$1 $2 $4 $5" = "get secret dev-u-${ ME.userId } secrets" ] && printf '%s' '${ JSON.stringify(secret) }' && exit 0\nexit 1\n`, { mode: 0o755 });
  // The server a probe starts: what it was handed, and its stdin back on its stdout, as a stdio server speaks.
  fs.writeFileSync(path.join(bin, 'probe-server'), `#!/bin/sh
{ [ "$PROBE_KEY" = FAKE-probe-key ] && echo key-in-env; echo "mode=$PROBE_MODE argv=$*"; } >> "${ dir }/server.log"
trap 'echo term >> "${ dir }/server.log"; exit 0' TERM
read -r line && echo "got $line"
[ -n "$PROBE_WAIT" ] && { echo up >> "${ dir }/server.log"; while :; do sleep 0.1; done; }
exit 0
`, { mode: 0o755 });

  return {
    dir, env: { ...process.env, PATH: `${ bin }:${ process.env.PATH }` }, log: () => fs.readFileSync(path.join(dir, 'server.log'), 'utf8'),
  };
}

/** Every file under `dir`, with its text. */
function filesUnder(dir) {
  return fs.readdirSync(dir, { recursive: true }).map((rel) => path.join(dir, rel)).filter((file) => fs.statSync(file).isFile())
    .map((file) => [file, fs.readFileSync(file, 'utf8')]);
}

// ── 1. every CLI, and only them ────────────────────────────────────────────────────────────

test('1. every CLI has a way to take tools and every way is a CLI; machine chats are left out on purpose', () => {
  assert.deepEqual(Object.keys(SINKS).sort(), CLI_CHOICES.map(({ id }) => id).sort(), 'a CLI added to agent-clis.mjs needs a SINK');
  for (const [cli, sink] of Object.entries(SINKS)) {
    assert.equal(typeof sink.file, 'function', cli);
    assert.equal(typeof sink.create, 'boolean', cli);
    assert.deepEqual(sink.from(sink.to(FIGMA)), FIGMA, `${ cli } takes ours and gives it back`);
    assert.deepEqual(sink.from(sink.to({ url: 'https://example.invalid/mcp', headers: { A: 'b' } })), { url: 'https://example.invalid/mcp', headers: { A: 'b' } }, cli);
  }
  // Not missing but excluded: a machine is the person's own, and Workbench writes only under ~/.workbench there (M10).
  assert.deepEqual(Object.keys(EXCLUDED), ['machine']);
  assert.match(EXCLUDED.machine, /only under ~\/\.workbench on a machine \(designs\/machines M10\)/);
  // So the loop is given the pod's pane home and nothing else, and no part of it reaches for a machine.
  assert.match(read('seed/agent/state-api.mjs'), /asPaneUser\(\['node', `\$\{ SEED \}\/mcp-sync\.mjs`, 'sync', PANE_HOME, /);
  assert.doesNotMatch(read('mcp-sync.mjs') + read('mcp-tools.mjs').replace(EXCLUDED.machine, ''), /\.workbench|machine-transport/);
});

// ── 2 and 7. a new tool reaches every CLI, and starts with its key in its environment only ──────────

test('2. a tool added to the registry reaches every CLI with a script of its own, from the person\'s own store', async(t) => {
  const seed = seedWithProbe(t, { PROBE_KEY: 'FAKE-probe-key' });
  const home = homeWith(t, { claude: { numStartups: 4, mcpServers: {} } });
  const done = spawnSync(process.execPath, [path.join(seed.dir, 'mcp-sync.mjs'), 'sync', home], { encoding: 'utf8', env: { ...seed.env, KUBECONFIG: '/elsewhere/config' }, timeout: 10_000 });

  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.stdout, 'claude: probe; agy: probe\n', 'figma has no key in this store; names only');
  assert.equal(fs.readFileSync(path.join(seed.dir, 'kubeconfig.log'), 'utf8'), '/seed/pod-kubeconfig\n', 'read as the pod, by its account\'s name');
  const probe = { command: '/bin/sh', args: ['/seed/probe-mcp.sh'] };

  assert.deepEqual(servers(home, 'claude'), { probe });
  assert.equal(JSON.parse(raw(home, 'claude')).numStartups, 4, 'claude\'s own keys stay');
  assert.deepEqual(servers(home, 'agy'), { probe }, 'agy\'s file made, with no stopgap');
  // The page writes the tool's script into /seed beside figma's, the same script for each.
  const { mcpSeedFiles, TOOL_MCP_WRAPPER } = await import(pathToFileURL(path.join(seed.dir, 'agent-mcp.ts')).href);

  assert.equal(mcpSeedFiles()['probe-mcp.sh'], TOOL_MCP_WRAPPER);
  assert.equal(mcpSeedFiles()['figma-mcp.sh'], TOOL_MCP_WRAPPER);
  assert.match(TOOL_MCP_WRAPPER, /^exec node \/seed\/mcp-sync\.mjs run "\$\(basename "\$0" -mcp\.sh\)"$/m);
  for (const [file, text] of filesUnder(path.dirname(home))) {
    assert.doesNotMatch(text, /FAKE-probe/, `${ file } has no key`);
  }
});

test('2. a store that could not be read keeps every tool, and a CLI never reads a config half written', (t) => {
  const seed = seedWithProbe(t, { PROBE_KEY: 'FAKE-probe-key' });
  const home = homeWith(t, { claude: { mcpServers: {} } });
  const pass = () => spawnSync(process.execPath, [path.join(seed.dir, 'mcp-sync.mjs'), 'sync', home], { encoding: 'utf8', env: seed.env, timeout: 10_000 }).stdout;
  const inode = fs.statSync(SINKS.claude.file(home)).ino;

  assert.equal(pass(), 'claude: probe; agy: probe\n');
  assert.notEqual(fs.statSync(SINKS.claude.file(home)).ino, inode, 'another file in its place, not the same one emptied and filled');
  assert.deepEqual(fs.readdirSync(home).sort(), ['.claude.json', '.gemini']);
  // The store out of reach, then dev-api restarting, as it does with each release.
  for (const command of ['kubectl', 'curl']) {
    fs.writeFileSync(path.join(seed.dir, 'bin', command), '#!/bin/sh\nexit 7\n');
    assert.equal(pass(), 'claude: probe; agy: probe\n', command);
  }
});

test('7. the launcher hands the key to the server\'s environment only: not argv, a file or stdout; and stops it', async(t) => {
  const seed = seedWithProbe(t, { PROBE_KEY: 'FAKE-probe-key' });
  const { TOOL_MCP_WRAPPER } = await import(pathToFileURL(path.join(PKG, 'agent-mcp.ts')).href);
  const script = path.join(seed.dir, 'probe-mcp.sh');

  fs.writeFileSync(script, TOOL_MCP_WRAPPER.replace('/seed/mcp-sync.mjs', path.join(seed.dir, 'mcp-sync.mjs')));
  const ran = spawnSync('/bin/sh', [script], { encoding: 'utf8', env: seed.env, input: 'hello\n', timeout: 10_000 });

  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, 'got hello\n', 'the CLI\'s stdio is the server\'s');
  assert.equal(seed.log(), 'key-in-env\nmode=on argv=--stdio\n');
  for (const [file, text] of filesUnder(seed.dir)) {
    // The fakes are the test's: its store, and a server that checks what it is handed.
    assert.ok(!text.includes('FAKE-probe-key') || path.dirname(file) === path.join(seed.dir, 'bin'), `${ file } has no key`);
  }
  assert.doesNotMatch(ran.stdout + ran.stderr, /FAKE-probe/);

  // Without a key it says so, and starts nothing.
  const none = spawnSync('/bin/sh', [script], { encoding: 'utf8', env: seedWithProbe(t, {}).env, timeout: 10_000 });

  assert.equal(none.status, 1);
  assert.equal(none.stderr, 'No Probe key is set; add one in Workbench\'s Settings.\n');
  assert.equal(none.stdout, '');

  // A CLI stops its server by stopping what it started: the server is told, not left running.
  const held = spawn('/bin/sh', [script], { env: { ...seed.env, PROBE_WAIT: '1' }, stdio: ['pipe', 'ignore', 'ignore'] });

  held.stdin.write('hi\n');
  for (let i = 0; i < 100 && !seed.log().includes('up'); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  held.kill('SIGTERM');
  await new Promise((resolve) => held.on('exit', resolve));
  for (let i = 0; i < 40 && !seed.log().includes('term'); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.match(seed.log(), /up\nterm\n$/);
});

// ── 3. a CLI that takes tools on ACP ───────────────────────────────────────────────────────────

/** An ACP server that answers resume with an error, so a session is loaded, and records what each call carried. */
function acpServer() {
  const proc = new EventEmitter();
  const got = {};

  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.pid = 4242;
  proc.kill = () => proc.emit('exit', 0, null);
  let buf = '';

  proc.stdin.on('data', (chunk) => {
    buf += chunk;
    for (let at = buf.indexOf('\n'); at >= 0; at = buf.indexOf('\n')) {
      const { id, method, params } = JSON.parse(buf.slice(0, at));
      const answer = (body) => proc.stdout.write(`${ JSON.stringify({ jsonrpc: '2.0', id, ...body }) }\n`);

      buf = buf.slice(at + 1);
      got[method] = params;
      if (method === 'initialize') {
        answer({ result: { protocolVersion: ACP_PROTOCOL_VERSION, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } } } });
      } else if (method === 'session/resume') {
        answer({ error: { code: -32601, message: 'no resume' } });
      } else if (id !== undefined) {
        answer({ result: { sessionId: params.sessionId || 'fake-new' } });
      }
    }
  });

  return { proc, got };
}

test('3. a CLI that takes its tools on ACP gets them on session/new and session/load; one that reads a file does not', async(t) => {
  const home = homeWith(t, { claude: { mcpServers: { docs: { type: 'http', url: 'https://example.invalid/mcp', headers: { A: 'b' } } } } });

  sync(home, { gates: { figma: true } });
  const sinks = { ...SINKS, fakeacp: { ...SINKS.agy, file: (h) => `${ h }/.fakeacp.json`, acp: true } };
  const want = [
    {
      type: 'http', name: 'docs', url: 'https://example.invalid/mcp', headers: [{ name: 'A', value: 'b' }],
    },
    {
      name: 'figma', command: '/bin/sh', args: ['/seed/figma-mcp.sh'], env: [],
    },
  ];

  assert.deepEqual(acpServers('fakeacp', home, { sinks }), want);
  assert.deepEqual(acpServers('agy', home), [], 'agy\'s ACP reads its own file: given both, it would start each twice');
  assert.deepEqual(acpServers('claude', home), []);
  assert.deepEqual(acpShape({ x: { command: 'c', env: { K: 'v' } } }), [{
    name: 'x', command: 'c', args: [], env: [{ name: 'K', value: 'v' }],
  }]);
  // What agents-api builds a structured chat's start from carries them, and the adapter sends them on.
  assert.match(read('seed/agent/state-api.mjs'), /\n {4}mcpServers: {2}\(await seedModule\('mcp-sync\.mjs'\)\)\?\.acpServers\(effectiveCli, home\) \|\| \[\],\n {4}\.\.\.machine,\n {4}\.\.\.working && \{\n.*\n {4}\},\n {2}\};\n\}/);
  // Workbench's own agent on a machine is the pod's, with the pod's tools: what it is given says nothing of them.
  assert.doesNotMatch(/\.\.\.working && \{\n.*\n/.exec(read('seed/agent/state-api.mjs'))[0], /mcpServers/);
  // A machine chat's options come after, and give it none of the pod's tools (spec M10).
  assert.match(read('seed/agent/state-api.mjs'), /\n {4}machine: {4}true,\n(?: {4}\/\/.*\n)? {4}mcpServers: \[\],\n/);
  for (const sessionId of ['', 'held-1']) {
    const { proc, got } = acpServer();
    const adapter = new AgyAcpAdapter({
      id: `acp-${ sessionId || 'new' }`, sessionId, spawn: () => proc, isLockHeld: () => false,
    });

    await adapter.startSession({ sessionId, mcpServers: want });
    assert.deepEqual(got[sessionId ? 'session/load' : 'session/new'].mcpServers, want, sessionId || 'new');
    proc.emit('exit', 0, null);
  }
});

// ── 4, 5 and 8. what a pass changes, and what it leaves ──────────────────────────────────────────

test('4. with no key a tool leaves every CLI, and a person\'s own server and a parked one stay', (t) => {
  const parked = { command: 'theirs', disabled: true };
  const home = homeWith(t, {
    claude: { mcpServers: { figma: FIGMA, mine: { command: 'mine-server', args: ['-x'] } } },
    agy:    { mcpServers: { figma: { ...FIGMA, env: {}, disabled: false }, parked } },
  });

  assert.deepEqual(sync(home, { gates: { figma: true } }), { claude: ['figma', 'mine'], agy: ['figma', 'parked', 'mine'] });
  assert.deepEqual(sync(home, { gates: { figma: false } }), { claude: ['mine'], agy: ['parked', 'mine'] });
  assert.deepEqual(servers(home, 'claude'), { mine: { command: 'mine-server', args: ['-x'] } });
  assert.deepEqual(servers(home, 'agy'), { parked, mine: { command: 'mine-server', args: ['-x'] } }, 'parked as it was');
  // A key set again: back everywhere, as it was not removed by hand.
  assert.deepEqual(sync(home, { gates: { figma: true } }), { claude: ['mine', 'figma'], agy: ['parked', 'mine', 'figma'] });
  // A quick pass takes the last answer from the store.
  assert.deepEqual(sync(home), { claude: ['mine', 'figma'], agy: ['parked', 'mine', 'figma'] });
  // Parked by hand in one CLI, a tool is theirs there, kept as it is with the key gone.
  const agy = JSON.parse(raw(home, 'agy'));

  agy.mcpServers.figma.disabled = true;
  fs.writeFileSync(SINKS.agy.file(home), JSON.stringify(agy));
  assert.deepEqual(sync(home, { gates: { figma: false } }), { claude: ['mine'], agy: ['parked', 'mine', 'figma'] });
  assert.deepEqual(servers(home, 'agy').figma, { ...FIGMA, disabled: true });
});

test('5. a hand-added server is mirrored once, a hand removal anywhere removes it everywhere, and an unreadable file changes nothing', (t) => {
  const home = homeWith(t, {
    claude: { mcpServers: { cstdio: { type: 'stdio', command: 'npx', args: ['-y', 'pkg'], env: { TOKEN: 'FAKE-adopted' } }, chttp: { type: 'http', url: 'https://example.invalid/c', headers: { H: 'v' } } } },
    agy:    { mcpServers: { ahttp: { serverUrl: 'https://example.invalid/a', disabled: false }, astdio: { command: 'agytool', args: [], env: {}, disabled: false } } },
  });
  const said = sync(home, { gates: {} });

  assert.deepEqual(said, { claude: ['cstdio', 'chttp', 'ahttp', 'astdio'], agy: ['ahttp', 'astdio', 'cstdio', 'chttp'] });
  assert.doesNotMatch(JSON.stringify(said), /FAKE/, 'names only');
  assert.deepEqual(servers(home, 'claude').ahttp, { type: 'http', url: 'https://example.invalid/a' });
  assert.deepEqual(servers(home, 'claude').astdio, { command: 'agytool' });
  assert.deepEqual(servers(home, 'agy').cstdio, { command: 'npx', args: ['-y', 'pkg'], env: { TOKEN: 'FAKE-adopted' } });
  assert.deepEqual(servers(home, 'agy').chttp, { serverUrl: 'https://example.invalid/c', headers: { H: 'v' } });
  assert.equal(fs.statSync(stateFile(home)).mode & 0o777, 0o600, 'the state holds an adopted env');
  // Once: a second pass writes neither file.
  const before = [raw(home, 'claude'), raw(home, 'agy')];

  sync(home);
  assert.deepEqual([raw(home, 'claude'), raw(home, 'agy')], before);

  // Removed by hand from agy: gone from claude too, and it stays gone.
  const agy = JSON.parse(raw(home, 'agy'));

  delete agy.mcpServers.cstdio;
  fs.writeFileSync(SINKS.agy.file(home), JSON.stringify(agy));
  assert.deepEqual(sync(home), { claude: ['chttp', 'ahttp', 'astdio'], agy: ['ahttp', 'astdio', 'chttp'] });
  assert.deepEqual(sync(home), { claude: ['chttp', 'ahttp', 'astdio'], agy: ['ahttp', 'astdio', 'chttp'] });
  assert.doesNotMatch(fs.readFileSync(stateFile(home), 'utf8'), /FAKE-adopted/, 'and the state keeps no copy of it');

  // Edited by hand in claude: the edit goes to agy.
  const claude = JSON.parse(raw(home, 'claude'));

  claude.mcpServers.astdio = { command: 'agytool', args: ['--v2'] };
  fs.writeFileSync(SINKS.claude.file(home), JSON.stringify(claude));
  sync(home);
  assert.deepEqual(servers(home, 'agy').astdio, { command: 'agytool', args: ['--v2'] });

  // A config that cannot be read says nothing and is not written; one that is missing removes nothing.
  fs.writeFileSync(SINKS.claude.file(home), '{ half');
  const agyNow = raw(home, 'agy');

  assert.deepEqual(sync(home), { agy: ['ahttp', 'astdio', 'chttp'] });
  assert.equal(raw(home, 'claude'), '{ half');
  assert.equal(raw(home, 'agy'), agyNow);
  fs.rmSync(SINKS.claude.file(home));
  fs.rmSync(SINKS.agy.file(home));
  assert.deepEqual(sync(home).agy.sort(), ['ahttp', 'astdio', 'chttp'], 'agy\'s made again');
  assert.deepEqual(Object.keys(servers(home, 'agy')).sort(), ['ahttp', 'astdio', 'chttp']);
  assert.equal(raw(home, 'claude'), undefined, 'claude\'s left for claude to make');
});

test('5. an unreadable config of a CLI that may be made is not made again over it, and what is no server is left', (t) => {
  const home = homeWith(t, { claude: { mcpServers: { odd: { note: 'not a server' } } }, agy: '{ half' });

  assert.deepEqual(sync(home, { gates: { figma: true } }), { claude: ['odd', 'figma'] });
  assert.equal(raw(home, 'agy'), '{ half');
  assert.deepEqual(servers(home, 'claude').odd, { note: 'not a server' });
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile(home), 'utf8')).adopted, {}, 'not adopted');
  fs.writeFileSync(SINKS.agy.file(home), '7');
  sync(home);
  assert.equal(raw(home, 'agy'), '7', 'JSON, but not a config');
});

test('5. a built-in removed by hand stays off everywhere until a hand puts it back', (t) => {
  const home = homeWith(t, { claude: { mcpServers: {} }, agy: { mcpServers: {} } });

  sync(home, { gates: { figma: true } });
  fs.writeFileSync(SINKS.claude.file(home), JSON.stringify({ mcpServers: {} }));
  assert.deepEqual(sync(home, { gates: { figma: true } }), { claude: [], agy: [] }, 'off, with the key still set');
  assert.deepEqual(sync(home, { gates: { figma: true } }), { claude: [], agy: [] });
  fs.writeFileSync(SINKS.agy.file(home), JSON.stringify({ mcpServers: { figma: FIGMA } }));
  assert.deepEqual(sync(home, { gates: { figma: true } }), { claude: ['figma'], agy: ['figma'] }, 'put back: on everywhere');
});

test('8. the stopgap in agy\'s config is figma itself: kept as it is, not adopted beside it', (t) => {
  // As the pod has them: claude's from the old refresher, agy's written by hand with agy's own keys.
  const claude = '{"numStartups":9,"mcpServers":{"figma":{"command":"/bin/sh","args":["/seed/figma-mcp.sh"]}}}';
  const agy = '{"mcpServers":{"figma":{"command":"/bin/sh","args":["/seed/figma-mcp.sh"],"env":{},"disabled":false}}}';
  const home = homeWith(t, { claude, agy });

  // The old refresher, until the pod restarts, writes this same entry: the two loops agree, byte for byte.
  assert.deepEqual(toolEntry('figma'), FIGMA);
  assert.match(TOOLS.figma.args.join(' '), /^-y figma-developer-mcp@0\.13\.2 --stdio --image-dir=\/workspace\/\.figma-images$/);
  assert.deepEqual(sync(home, { gates: { figma: true } }), { claude: ['figma'], agy: ['figma'] });
  assert.equal(raw(home, 'claude'), claude, 'not rewritten');
  assert.equal(raw(home, 'agy'), agy, 'not rewritten, and no second figma');
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile(home), 'utf8')).adopted, {});
  // And it is Workbench's: the key removed, it goes from both.
  assert.deepEqual(sync(home, { gates: { figma: false } }), { claude: [], agy: [] });
});

// ── 6. no second list ───────────────────────────────────────────────────────────────────────────

test('6. no MCP server, config or script is named outside the registry, its sync and the ACP pass-through', () => {
  const root = path.join(PKG, '../..');
  const allowed = new Set(['pkg/dev-extension/mcp-tools.mjs', 'pkg/dev-extension/mcp-sync.mjs']);
  const named = /mcpServers|-mcp\.sh|mcp_config\.json|figma-developer-mcp/;
  const found = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);

      if (entry.isDirectory()) {
        /^(node_modules|\.git|dist|dist-pkg|tests|\.cache)$/.test(entry.name) || walk(full);
      } else if (/\.(mjs|js|ts|vue|sh|json)$/.test(entry.name) && !/generated\.ts$|^package(-lock)?\.json$/.test(entry.name) && !allowed.has(rel)) {
        const lines = fs.readFileSync(full, 'utf8').split('\n').filter((line) => named.test(line));

        lines.length && (found[rel] = lines.map((line) => line.trim()));
      }
    }
  };

  walk(root);
  assert.deepEqual(Object.keys(found).sort(), ['pkg/dev-extension/agent-mcp.ts', 'pkg/dev-extension/seed/agent/agy-acp-adapter.mjs', 'pkg/dev-extension/seed/agent/machine-agent.mjs', 'pkg/dev-extension/seed/agent/machine-shell.mjs', 'pkg/dev-extension/seed/agent/state-api.mjs']);
  // Which of them its shell runs in the pod, for an agent whose commands are a machine's: by the scripts' shape, and by
  // claude's own file.
  assert.deepEqual(found['pkg/dev-extension/seed/agent/machine-agent.mjs'].map((line) => /"\/bin\/sh \$\{ seed \}\/"\*-mcp\.sh\)/.test(line)), [true]);
  assert.deepEqual(found['pkg/dev-extension/seed/agent/machine-shell.mjs'].map((line) => /JSON\.parse\(read\('\.claude\.json'\)\)\.mcpServers/.test(line)), [true]);
  // The page names each tool's script from the registry; agents-api hands on what the sync answers; the adapter passes
  // on what it was handed.
  assert.ok(found['pkg/dev-extension/agent-mcp.ts'].every((line) => /`\$\{ name \}-mcp\.sh`|\/seed\/<name>-mcp\.sh|"\$0" -mcp\.sh|\/seed\/\*-mcp\.sh/.test(line)), found['pkg/dev-extension/agent-mcp.ts'].join('\n'));
  assert.deepEqual(found['pkg/dev-extension/seed/agent/state-api.mjs'], ["mcpServers:  (await seedModule('mcp-sync.mjs'))?.acpServers(effectiveCli, home) || [],", 'mcpServers: [],']);
  assert.ok(found['pkg/dev-extension/seed/agent/agy-acp-adapter.mjs'].every((line) => /^(const mcpServers = Array\.isArray\((this\.)?opts\.mcpServers\) \? (this\.)?opts\.mcpServers : \[\];|mcpServers,|.*\{ cwd(: this\.cwd)?, mcpServers \}\);?)$/.test(line)), found['pkg/dev-extension/seed/agent/agy-acp-adapter.mjs'].join('\n'));
});

// ── agents-api runs it, with no pod restart ────────────────────────────────────────────────────

/**
 * agents-api from the generated seed's copies, flat as the pod has them, its MCP pass every `everyMs`, with the
 * person's store standing in: a Figma key, which only the gate is taken from. Each read of it is slow and says when it
 * starts and ends, so a second pass started over a first would show.
 */
async function agentsApi(t, everyMs) {
  const dir = scratch(t, 'mcp-agents-');
  const seed = path.join(dir, 'seed');
  const agent = path.join(dir, 'agent');
  const home = path.join(agent, '.home');
  const reads = path.join(dir, 'reads.log');
  const generated = read('seed.generated.ts');
  const shipped = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();

  fs.mkdirSync(seed);
  fs.mkdirSync(home, { recursive: true });
  for (const file of ['state-api.mjs', 'mcp-sync.mjs', 'mcp-tools.mjs']) {
    fs.writeFileSync(path.join(seed, file), shipped[file]);
  }
  fs.writeFileSync(path.join(seed, 'person-store.mjs'), `import fs from 'node:fs';
export const personStoreData = () => {
  fs.appendFileSync(${ JSON.stringify(reads) }, 'start\\n');
  for (const until = Date.now() + 250; Date.now() < until;);
  fs.appendFileSync(${ JSON.stringify(reads) }, 'end\\n');
  return { FIGMA_API_KEY: '${ Buffer.from('FAKE-figma').toString('base64') }' };
};
export const personStoreValue = (key, data = personStoreData()) => (data[key] ? Buffer.from(data[key], 'base64').toString('utf8') : '');
`);
  fs.writeFileSync(path.join(home, '.claude.json'), '{"mcpServers":{}}');
  fs.writeFileSync(path.join(dir, 'token'), 'b'.repeat(64), { mode: 0o600 });
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();

      probe.close(() => resolve(free));
    });
  });
  const out = { home, said: '', ended: () => (fs.existsSync(reads) ? fs.readFileSync(reads, 'utf8').match(/end/g)?.length || 0 : 0), reads: () => fs.readFileSync(reads, 'utf8') };
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env, STATE_API_PORT: String(port), STATE_API_SEED: seed, STATE_API_TOKEN_FILE: path.join(dir, 'token'), STATE_API_AGENT_ROOT: agent, STATE_API_MCP_MS: String(everyMs),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(() => child.kill('SIGKILL'));
  child.stdout.on('data', (chunk) => (out.said += chunk));
  child.stderr.on('data', (chunk) => (out.said += chunk));

  return out;
}

const until = async(check, ms = 10_000) => {
  for (const end = Date.now() + ms; !check() && Date.now() < end;) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

test('agents-api keeps every CLI in step from its start, as the pane user, saying names and never a value', async(t) => {
  // An interval no test waits out: the pass there is is the one made at the start.
  const started = await agentsApi(t, 600_000);

  await until(() => started.said.includes('mcp tools:'));
  assert.match(started.said, /mcp tools: claude: figma; agy: figma\n/);
  assert.doesNotMatch(started.said, /FAKE-figma/);
  assert.deepEqual(servers(started.home, 'claude'), { figma: FIGMA });
  assert.deepEqual(servers(started.home, 'agy'), { figma: FIGMA });

  // Then on its interval (a minute in the pod), one pass at a time, and said again only when the answer changes.
  const ticking = await agentsApi(t, 100);

  await until(() => ticking.ended() >= 4);
  assert.ok(ticking.ended() >= 4, `${ ticking.ended() } passes`);
  assert.match(ticking.reads(), /^(start\nend\n)+(start\n)?$/, 'never two at once');
  assert.equal(ticking.said.match(/mcp tools:/g).length, 1, ticking.said);
  assert.match(read('seed/agent/state-api.mjs'), /const MCP_EVERY_MS = Number\(process\.env\.STATE_API_MCP_MS\) \|\| 60_000;/);
  // And quickly before each structured chat starts, bounded by the other preflights' wait.
  assert.match(read('seed/agent/state-api.mjs'), /\n {2}await Promise\.race\(\[syncMcpTools\(true\), new Promise\(\(resolve\) => setTimeout\(resolve, preflightTimeout\)\)\]\);\n {2}if \(cli === 'agy'\) \{/);
  // The old refresher is a stub, and the boot that starts it is untouched (agentBootVersion: the pod is not rolled).
  const { MCP_REFRESH } = await import(pathToFileURL(path.join(PKG, 'agent-mcp.ts')).href);

  assert.doesNotMatch(MCP_REFRESH, /import|setInterval|writeFile/);
});
