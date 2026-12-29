/**
 * Workbench's agent on a machine (machine-agent.mjs). "ssh" is sh run here with the command it was given, so what runs
 * is what the machine would run; claude is a shell that runs its commands as claude does, through
 * CLAUDE_CODE_SHELL_PREFIX and the real machine-shell.mjs, over the chat's own socket. The mounts need root and FUSE, so
 * of those only what is asked for is held here.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  canMount, machineAgent, machineAgentWords, machineFiles, mountedPath, untilMark,
} from '../seed/agent/machine-agent.mjs';
import { machinesQuote } from '../seed/agent/machine-ssh.mjs';

const SEED = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../seed/agent');
const it = (name, fn) => test(name, { timeout: 40_000 }, fn);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);

    // A zombie waits for whoever reaps in this pod: it runs nothing.
    return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${ pid }/status`, 'utf8'));
  } catch {
    return false;
  }
};

async function until(check, what, ms = 12_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) {
    if (await check()) {
      return;
    }
  }
  assert.fail(`timed out waiting for ${ what }`);
}

/** A machine, the service in front of it, and a chat of Workbench's agent on it: `run(command)` is one Bash call. */
async function chatOn(t, { system = { os: 'linux', name: 'Debian' }, ssh = null, state = {}, place = {}, ...options } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-agent-'));
  const folder = path.join(root, 'site');
  const held = { now: 0, most: 0, sshs: [], spawned: [] };

  fs.mkdirSync(path.join(folder, 'sub'), { recursive: true });
  const service = {
    system:      () => system,
    user:        () => 'dev',
    servesFiles: async() => true,
    script:      (script, args) => `exec /bin/sh -c ${ [script, 'sh', ...args].map(machinesQuote).join(' ') }`,
    command:     (id, socket, command) => ({ argv: ['-S', socket, `wb-${ id }`, command], env: { ...process.env, HOME: root } }),
    client:      (id, socket, script, args) => service.command(id, socket, service.script(script, args)),
    acquire:     async() => {
      if (state.down?.()) {
        return { status: 503, state: state.is || 'unreachable' };
      }
      held.most = Math.max(held.most, ++held.now);

      return { status: 200, socket: path.join(root, 'm1'), release: () => held.now-- };
    },
  };
  const spawn = (command, args, opts) => {
    if (command !== 'ssh') {
      held.spawned.push([command, args, opts]);

      return nodeSpawn(...(command === 'unshare' ? ['sleep', ['30'], { stdio: opts.stdio }] : [command, args, opts]));
    }
    const child = (ssh && ssh(args.at(-1), opts)) || nodeSpawn('sh', ['-c', args.at(-1)], opts);

    held.sshs.push([args.at(-1), child]);

    return child;
  };
  const agent = await machineAgent({
    service, conv: 'm-lab-1', place: { id: 'abcde12345', name: 'home', folder, ...place }, base: path.join(root, 'chats'), seed: SEED, root, mount: false, spawn, retryMs: 20, ...options,
  });
  const chats = [];

  t.after(() => {
    chats.forEach((c) => c.kill('SIGKILL'));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const claude = (script, args = []) => {
    const child = agent.spawn('sh', ['-c', script, 'sh', ...args], { env: { ...process.env, HOME: root }, stdio: ['pipe', 'pipe', 'pipe'] });

    chats.push(child);
    child.said = { out: '', err: '' };
    child.stdout?.on('data', (d) => (child.said.out += d));
    child.stderr?.on('data', (d) => (child.said.err += d));
    child.over = new Promise((resolve) => child.once('close', (code) => resolve({ code, ...child.said })));

    return child;
  };
  const text = (command) => `source /x/s.sh 2>/dev/null || true && eval ${ machinesQuote(command) } < /dev/null && pwd -P >| ${ path.join(root, 'cwd') }`;
  const start = (command) => claude('"$CLAUDE_CODE_SHELL_PREFIX" "$1"', [text(command)]);

  return {
    agent, claude, service, spawn, root, folder: fs.realpathSync(folder), held, start, run: (command) => start(command).over,
  };
}

it('a command runs in the folder there, with its output, its errors and its exit code each as they are', async(t) => {
  const m = await chatOn(t);

  assert.deepEqual(await m.run('pwd; echo "it\'s é"; echo no >&2; exit 3'), { code: 3, out: `${ m.folder }\nit's é\n`, err: 'no\n' });
  assert.deepEqual(await m.run('printf x'), { code: 0, out: 'x', err: '' }, 'no newline of ours');
  const big = await m.run('head -c 300000 /dev/zero | tr "\\0" a');

  assert.equal(big.out.length, 300_000);
  assert.equal(m.agent.mounted, false);
  assert.equal(m.agent.cwd, '/');
  await until(() => m.held.now === 0, 'every connection it held to be given back');
});

it('the next command starts where the last one ended', async(t) => {
  const m = await chatOn(t);

  await m.run('cd sub');
  assert.equal((await m.run('pwd')).out, `${ m.folder }/sub\n`);
  await m.run('cd .. && false');
  assert.equal((await m.run('pwd')).out, `${ m.folder }/sub\n`, 'one that failed moves nothing, as in claude\'s own shell');
});

it('a program left running in the background does not hold the command', async(t) => {
  const m = await chatOn(t);
  const at = Date.now();
  const { out, code } = await m.run('sleep 25 & echo $!');

  assert.equal(code, 0);
  assert.ok(Date.now() - at < 10_000, `${ Date.now() - at } ms`);
  assert.ok(alive(Number(out)), 'and it is left running');
  assert.equal(m.held.sshs.at(-1)[1].killed, true, 'the client it still holds is let go, and its place on the connection with it');
  process.kill(Number(out));
});

it('a command the agent stops ends on the machine, with what it started, one that ignores a polite stop too', async(t) => {
  const m = await chatOn(t);
  const child = m.start('trap "" TERM; sleep 60 & echo $! $$; wait; sleep 60');

  await until(() => /\d+ \d+\n/.test(child.said.out), 'its pids');
  const pids = child.said.out.trim().split(' ').map(Number);

  assert.deepEqual(pids.map(alive), [true, true]);
  // As claude stops one: the shell's whole process group. Here the shell is this child's only child.
  child.kill('SIGKILL');
  await until(() => !pids.some(alive), 'both to end');
});

it('in-pod runs here, with nothing asked of the machine', async(t) => {
  const m = await chatOn(t);
  const asked = m.held.sshs.length;
  const got = await m.run('in-pod echo "$HOME" here; exit 4');

  assert.deepEqual([got.code, got.out], [4, `${ m.root } here\n`]);
  assert.equal(m.held.sshs.length, asked);
});

it('a hook of the machine\'s own files runs there with its stdin; Workbench\'s own runs here', async(t) => {
  const m = await chatOn(t);
  const child = m.claude('printf "%s" "{\\"a\\":1}" | "$CLAUDE_CODE_SHELL_PREFIX" "cat; pwd"');

  assert.equal((await child.over).out, `{"a":1}${ m.folder }\n`);
  assert.ok(m.held.sshs.some(([command]) => command.includes('cat; pwd')));
  const asked = m.held.sshs.length;
  const ours = await m.claude(`"$CLAUDE_CODE_SHELL_PREFIX" "node ${ SEED }/no-such-hook.mjs"`).over;

  assert.match(ours.err, /no-such-hook/);
  assert.equal(m.held.sshs.length, asked, 'the machine never hears of it');
  await m.claude(`"$CLAUDE_CODE_SHELL_PREFIX" "node ${ SEED }/no-such-hook.mjs; id"`).over;
  assert.equal(m.held.sshs.length, asked + 1, 'one with more after it is not Workbench\'s');
});

it('a hook whose stdin ended before the machine answered is told of its end', async(t) => {
  const state = {};
  const m = await chatOn(t, { state });
  let asked = 0;

  state.down = () => ++asked && asked < 20;
  // Nothing to read, so its end is all that comes, while the machine is still away.
  const child = m.claude('"$CLAUDE_CODE_SHELL_PREFIX" "cat; echo over" </dev/null');

  assert.deepEqual(await child.over, { code: 0, out: 'over\n', err: '' });
  assert.ok(asked >= 20, 'the machine was away for a while');
});

it('a drop is said, and the next command waits until the machine is back', async(t) => {
  const state = {};
  let drop = false;
  const m = await chatOn(t, { state, ssh: (command, opts) => (drop ? nodeSpawn('sh', ['-c', 'echo part; exit 255'], opts) : null) });

  await m.run('true');
  drop = true;
  const cut = await m.run('echo part; sleep 9');

  assert.deepEqual([cut.code, cut.out], [255, 'part\n']);
  assert.match(cut.err, /^The connection to home dropped while this ran\. Check what it did before you run it again; the next command waits until home is back\.\n$/);
  drop = false;
  let down = true;

  state.down = () => down;
  const next = m.start('echo back');

  await sleep(300);
  assert.equal(next.said.out + next.said.err, '', 'nothing yet, and no error');
  down = false;
  assert.deepEqual(await next.over, { code: 0, out: 'back\n', err: '' });
});

it('a machine that is not connected starts no agent, in words', async(t) => {
  for (const [is, words] of [['unreachable', /^home is not connected, so an agent cannot start on it: it is not answering\.$/], ['key-refused', /its card in the footer says what to do\.$/]]) {
    await assert.rejects(chatOn(t, { state: { is, down: () => true } }), (e) => words.test(e.message), is);
  }
});

it('a chat\'s folder is its own: another\'s name cannot be listed, and it goes with the chat', async(t) => {
  const m = await chatOn(t);
  const base = path.join(m.root, 'chats');
  const [a, b] = [m.claude('exec sleep 30'), m.claude('exec sleep 30')];

  assert.equal(fs.statSync(base).mode & 0o777, 0o711);
  assert.equal(fs.readdirSync(base).length, 2);
  a.kill('SIGKILL');
  assert.equal(fs.readdirSync(base).length, 1, 'gone at once, so a file it waits for is let go');
  b.kill();
  await b.over;
  await until(() => !fs.readdirSync(base).length, 'the other\'s to go');
});

it('with its files here, claude starts in its own mounts, in the folder as mounted, and holds one connection', async(t) => {
  const m = await chatOn(t, { mount: true, place: { folder: '/home/dev/site' }, uid: 1000 });

  assert.deepEqual([m.agent.mounted, m.agent.cwd], [true, '/machines/home/home/dev/site']);
  const child = m.agent.spawn('claude', ['-p'], { env: { A: '1' }, cwd: '/elsewhere', stdio: 'ignore' });
  const [command, args, options] = m.held.spawned.at(-1);
  const [d, top, remote, cwd, uid, ...rest] = args.slice(7);

  assert.equal(command, 'unshare');
  assert.deepEqual([args.slice(0, 5), args[6]], [['-m', '--propagation', 'slave', '/bin/sh', '-c'], 'sh']);
  assert.deepEqual([top, remote, cwd, uid, rest], ['/machines/home', 'wb-abcde12345:/', '/machines/home/home/dev/site', '1000', ['claude', '-p']]);
  assert.deepEqual([options.cwd, options.env.CLAUDE_CODE_SHELL_PREFIX, options.env.A], ['/', '/machines/.workbench/sh', '1']);
  await until(() => fs.existsSync(`${ d }/at`), 'the connection its files are on');
  assert.equal(m.held.now, 1);
  child.kill('SIGKILL');
  assert.equal(m.held.now, 0);
});

test('files are mounted only by root with FUSE and the tools for it', () => {
  assert.equal(canMount({ uid: 0, exists: () => true }), true);
  assert.equal(canMount({ uid: 1000, exists: () => true }), false);
  assert.equal(canMount({ uid: 0, exists: (f) => f !== '/dev/fuse' }), false);
  assert.deepEqual([mountedPath('home', '/'), mountedPath('home', '/srv')], ['/machines/home', '/machines/home/srv']);
});

/** A Windows machine's end of a command: what it was asked, and `answers(asked)` back. */
function windowsPc(answers) {
  const seen = [];
  const ssh = (command, opts) => {
    const child = nodeSpawn('cat', [], opts);
    const say = child.stdout;
    let line = '';

    seen.push({ command });
    child.stdin.on('error', () => {});
    const write = child.stdin.write.bind(child.stdin);

    child.stdin.write = (d) => {
      line += d;
      const asked = JSON.parse(Buffer.from(line, 'base64').toString());
      const { out = '', err = '', code = 0 } = answers(asked);

      Object.assign(seen.at(-1), asked);
      child.stderr.emit('data', Buffer.from(err));
      child.stderr.emit('data', Buffer.from(`${ asked.end }x${ code }\n`));
      say.emit('data', Buffer.from(out + asked.end));

      return write('');
    };

    return child;
  };

  return { ssh, seen };
}

it('on Windows a command goes to PowerShell in the folder, its paths as Windows has them, and its folder comes back', async(t) => {
  const pc = windowsPc((asked) => ({ out: 'hi\r\n', err: `${ asked.end }dC:\\Users\\dev\\other\r\n` }));
  const m = await chatOn(t, { system: { os: 'windows', name: 'Windows 11 Pro' }, ssh: pc.ssh, place: { folder: '/c/Users/dev/site' } });

  assert.deepEqual(await m.run('Get-Content /machines/home/c/Users/dev/site/a.txt; ls /machines/homely/x'), { code: 0, out: 'hi\r\n', err: '' });
  assert.match(pc.seen[0].command, /^powershell\.exe /);
  assert.deepEqual([pc.seen[0].exe, pc.seen[0].cwd], ['powershell.exe', 'C:\\Users\\dev\\site']);
  assert.equal(pc.seen[0].text, `${ pc.seen[0].end }\nGet-Content C:/Users/dev/site/a.txt; ls /machines/homely/x`);
  await m.run('ls');
  assert.equal(pc.seen[1].cwd, 'C:\\Users\\dev\\other');
  const hook = await m.claude('"$CLAUDE_CODE_SHELL_PREFIX" "make check"').over;

  assert.deepEqual([hook.code, pc.seen.length], [127, 2]);
  assert.match(hook.err, /home is a Windows machine/);
});

it('on Windows with Git Bash a command is bash\'s, and a folder off any drive moves nothing', async(t) => {
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const pc = windowsPc((asked) => ({ err: `${ asked.end }d/tmp\n`, code: 2 }));
  const m = await chatOn(t, { system: { os: 'windows', name: '', bash }, ssh: pc.ssh, place: { folder: '/c/Users/dev/site' } });

  assert.equal((await m.run('ls /machines/home/c/x')).code, 2);
  assert.equal(pc.seen[0].exe, bash);
  assert.match(pc.seen[0].text, /^eval 'ls \/c\/x' <\/dev\/null && printf/);
  await m.run('ls');
  assert.equal(pc.seen[1].cwd, 'C:\\Users\\dev\\site');
});

test('the agent is told which machine it is on, what runs its commands and where its files are', () => {
  const say = (o) => machineAgentWords({ name: 'home', folder: '/home/dev/site', user: 'dev', mounted: true, ...o });
  const linux = say({ system: { os: 'linux', name: 'Debian 13' } });

  assert.match(linux, /You are working on home, one of the person's machines \(Debian 13, as dev\), in \/home\/dev\/site\. Bash commands run there/);
  assert.match(linux, /its \/ is \/machines\/home, so your working directory, \/machines\/home\/home\/dev\/site,/);
  assert.match(say({ mounted: false }), /not mounted here, so Read, Edit and Write reach only Workbench's pod/);
  const pc = { folder: '/c/Users/dev', system: { os: 'windows', name: '' } };

  assert.match(say(pc), /\(Windows, as dev\), in C:\\Users\\dev\. There is no bash on it: your Bash tool runs Windows PowerShell there/);
  assert.match(say(pc), /C:\\ is \/machines\/home\/c, so/);
  assert.match(say({ ...pc, system: { ...pc.system, bash: 'x' } }), /in Git Bash: C:\\ is \/c\./);
});

it('the @ list is the folder\'s files, and nothing on Windows or while it is not connected', async(t) => {
  const m = await chatOn(t);
  const place = { id: 'abcde12345', folder: m.folder };

  fs.mkdirSync(path.join(m.folder, 'node_modules'));
  fs.writeFileSync(path.join(m.folder, 'node_modules/x'), '');
  fs.writeFileSync(path.join(m.folder, 'sub/a.txt'), '');
  assert.equal(await machineFiles(m.service, place, m.spawn), 'sub/a.txt\n');
  assert.equal(await machineFiles(m.service, { ...place, folder: '/no/such' }, m.spawn), null);
  assert.equal(await machineFiles({ ...m.service, acquire: async() => ({ status: 503 }) }, place, m.spawn), null);
  assert.equal(await machineFiles({ ...m.service, system: () => ({ os: 'windows' }) }, place, m.spawn), null);
  assert.equal(m.held.now, 0);
});

test('a mark is taken out however the output is cut up, and what only looks like one is given on', () => {
  const text = 'a@wb@wb-1@d/home\nb@wb-1';

  for (let n = 1; n <= text.length; n++) {
    let out = '';
    const said = [];
    const it = untilMark('@wb-1@', true, (d) => (out += d), (w) => said.push(w));

    for (let i = 0; i < text.length; i += n) {
      it.push(Buffer.from(text.slice(i, i + n)));
    }
    it.end();
    assert.deepEqual([out, said], ['a@wbb@wb-1', ['d/home']], `in ${ n }s`);
  }
});
