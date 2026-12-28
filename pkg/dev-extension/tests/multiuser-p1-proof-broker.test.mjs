// Multi-user P1.6a: /seed/dev-proof, the broker a workspace command runs under (phase1-plan-rev1.md, section 2a), run
// for real with python3 against a fake apiserver and a fake external-services-api. Skipped, saying why, where there
// is no python3.
//
// What is pinned here:
//   - the command's environment has no DEV_TICKET and no session, only DEV_PROOF, a socket's name;
//   - another process of the same user is refused the broker's environment, memory and descriptors;
//   - the socket answers the command's own processes, an orphaned grandchild among them, and refuses anybody else;
//   - the helpers are thin clients of it, and it asks external-services-api with the audience token and the session;
//   - a helper, and the gh wrapper, hold the token only in non-dumpable processes: while a call waits on its answer,
//     another process of the same user is refused the helper's environment and descriptors (the pipe the token
//     leaves on among them), and gh, execute-only as the workspace image installs it, keeps it unreadable after;
//   - dev-api, through the broker's loopback port (P1.6c): the command's requests reach it with the session as
//     x-dev-proof, a forged one replaced, bodies and slow answers streamed; anybody else's connection is refused;
//   - a ticket that is not taken still runs the command, with no DEV_PROOF and no DEV_PROOF_API;
//   - the command's exit status, and a signal's, are the broker's, and signals sent to it reach the command.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { credentialHelperSource, ghWrapperSource } from '../workspace-credential.mjs';
import { PROOF_HEADER } from '../workspace-proof.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BROKER = path.join(here, '..', 'seed', 'dev-proof');
const PYTHON = spawnSync('python3', ['--version'], { encoding: 'utf8' });
const SKIP = PYTHON.error || PYTHON.status !== 0 ? 'no python3 here: the broker is python3, and every workspace image has it' : false;

// Made-up values in each one's shape, none of them anybody's.
const GOOD = 't1.dGVzdC10aWNrZXQ.bm90LXNpZ25lZA';
const SESSION = 's1.dGVzdC1zZXNzaW9u.bm90LXNpZ25lZA';
const RANCHER = 'token-alice:aaaa1111';
const GITHUB = 'github-made-up-value-for-alice';
const AUDIENCE = 'audience-token-for-the-test';

function podToken(namespace) {
  const claims = Buffer.from(JSON.stringify({ 'kubernetes.io': { namespace, serviceaccount: { name: 'dev-workspace' } } })).toString('base64url');

  return `header.${ claims }.signature`;
}

async function listen(handler) {
  const srv = http.createServer(handler);

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${ srv.address().port }`, close: () => new Promise((resolve) => srv.close(resolve)) };
}

/**
 * A fake apiserver and external-services-api, a ServiceAccount directory, and the two helpers and the gh wrapper laid
 * out. `slow` holds each credential's answer that long, so a test can look at a helper while it waits; `pause` is
 * between the two pieces of dev-api's.
 */
async function rig(t, { slow = 0, pause = 300 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p16-broker-'));
  const sa = path.join(dir, 'sa');
  const bin = path.join(dir, 'bin');
  const minted = [];
  const asked = [];
  const devApiSeen = [];

  fs.mkdirSync(sa);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(sa, 'token'), podToken('dev-lte-alice'));
  const apiserver = await listen((req, res) => {
    req.resume();
    req.on('end', () => {
      minted.push(`${ req.method } ${ req.url } ${ req.headers.authorization === `Bearer ${ podToken('dev-lte-alice') }` ? 'pod-token' : 'other' }`);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: { token: AUDIENCE } }));
    });
  });
  const service = await listen((req, res) => {
    const chunks = [];

    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const proven = req.headers[PROOF_HEADER] === SESSION;

      asked.push({
        route: `${ req.method } ${ req.url }`, audience: req.headers.authorization === `Bearer ${ AUDIENCE }`, proven, body: req.url.endsWith('/redeem') ? '(a ticket)' : body,
      });
      const answer = (status, text) => setTimeout(() => {
        res.writeHead(status, { 'content-type': 'text/plain' });
        res.end(text);
      }, req.url.endsWith('/redeem') ? 0 : slow);

      if (req.url === '/credentials/proofs/redeem') {
        return body.trim() === GOOD ? answer(200, `${ SESSION }\n`) : answer(403, JSON.stringify({ error: 'refused for the test' }));
      }
      if (!proven) {
        return answer(403, JSON.stringify({ error: 'This command carries no proof; run it through dev-shell.' }));
      }
      if (req.url === '/credentials/rancher') {
        return answer(200, `${ RANCHER }\n`);
      }
      if (req.url === '/credentials/git') {
        return answer(200, 'protocol=https\nhost=github.com\nusername=alice\npassword=github-made-up-value\n');
      }
      if (req.url === '/credentials/gh') {
        return answer(200, `${ GITHUB }\n`);
      }

      return answer(404, '{"error":"No such path."}');
    });
  });

  // dev-api, faked: it writes down what each request carried, and answers in two pieces a moment apart.
  const devApi = await listen((req, res) => {
    const chunks = [];

    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      devApiSeen.push({
        method: req.method, url: req.url, proven: req.headers[PROOF_HEADER] === SESSION, proofs: req.rawHeaders.filter((h, i) => i % 2 === 0 && h.toLowerCase() === PROOF_HEADER).length, host: req.headers.host, body: Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('first ');
      setTimeout(() => res.end('second\n'), pause);
    });
  });

  t.after(async() => {
    await apiserver.close();
    await service.close();
    await devApi.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  // The helpers ask the broker alone: the service they would ask directly is somewhere that answers nothing.
  fs.writeFileSync(path.join(bin, 'rancher-credential-dev'), credentialHelperSource({ service: 'http://127.0.0.1:9', rancher: true, broker: BROKER }), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'git-credential-dev'), credentialHelperSource({ service: 'http://127.0.0.1:9', sa: path.join(dir, 'no-sa'), broker: BROKER }), { mode: 0o755 });
  // gh: execute-only, as the workspace image installs it (here a copy of sleep, mode 0111, so it is unreadable to its
  // owner too), and none of the system's.
  fs.copyFileSync(spawnSync('sh', ['-c', 'command -v sleep'], { encoding: 'utf8' }).stdout.trim(), path.join(dir, 'gh-real'));
  fs.chmodSync(path.join(dir, 'gh-real'), 0o111);
  fs.writeFileSync(path.join(bin, 'gh'), ghWrapperSource({ gh: path.join(dir, 'gh-real'), also: [], broker: BROKER }), { mode: 0o755 });
  // A clean environment: nothing of the pod the test runs in (no RANCHER_TOKEN, no DEV_PROOF of its own).
  const env = (ticket = GOOD) => ({
    PATH: `${ bin }:${ process.env.PATH }`, DEV_PROOF_SERVICE: service.url, DEV_PROOF_APISERVER: apiserver.url, DEV_PROOF_SA: sa, DEV_PROOF_DEV_API: devApi.url, ...(ticket ? { DEV_TICKET: ticket } : {}),
  });

  return {
    dir, bin, env, minted, asked, devApi, devApiSeen,
  };
}

/**
 * The broker running `argv`, awaited; `onLine` sees each line the command prints as it prints it. `under` is a python
 * program that runs the broker itself.
 */
function broker(env, argv, { onLine = () => {}, under = '' } = {}) {
  const child = spawn('python3', [...(under ? ['-c', under] : []), BROKER, 'run', '--', ...argv], { env });
  let stdout = '';
  let stderr = '';
  let pending = '';

  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    pending += chunk;
    let at;

    while ((at = pending.indexOf('\n')) >= 0) {
      onLine(pending.slice(0, at), child);
      pending = pending.slice(at + 1);
    }
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const done = new Promise((resolve) => child.on('close', (code, signal) => resolve({
    code, signal, stdout, stderr,
  })));

  return { child, done };
}

/** The broker's descendant whose command line holds every one of `words`, or 0. */
function descendant(root, words) {
  for (const name of fs.readdirSync('/proc').filter((entry) => /^\d+$/.test(entry))) {
    let argv;

    try {
      argv = fs.readFileSync(`/proc/${ name }/cmdline`, 'utf8').split('\0');
    } catch {
      continue;
    }
    if (!words.every((word) => argv.includes(word))) {
      continue;
    }
    for (let pid = Number(name), steps = 0; pid > 1 && steps < 64; steps++) {
      if (pid === root) {
        return Number(name);
      }
      try {
        const stat = fs.readFileSync(`/proc/${ pid }/stat`, 'utf8');

        pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      } catch {
        break;
      }
    }
  }

  return 0;
}

async function until(what, check, ms = 8_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 10))) {
    const found = check();

    if (found) {
      return found;
    }
  }
  throw new Error(`${ what }: not within ${ ms } ms`);
}

/**
 * What another process of the same user (a sibling: `cat` and `ls` started by this test) makes of `pid`'s environment
 * and descriptors: 'denied', or 'read' and whether the environment named GH_TOKEN. What it read is not kept.
 */
function sibling(pid) {
  const look = (tool, what) => spawnSync(tool, [`/proc/${ pid }/${ what }`], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  const environ = look('cat', 'environ');
  const fd = look('ls', 'fd');
  const said = (r) => (r.status !== 0 && /Permission denied/.test(r.stderr) ? 'denied' : `read${ r.status }`);

  return { environ: said(environ), fd: said(fd), ghToken: environ.stdout.includes('GH_TOKEN=') };
}

/** A command that says it is ready, ends 42 on a TERM, and 1 by itself after ten seconds without one. */
const TRAPS = 'trap "echo got-term; exit 42" TERM; echo ready; i=0; while [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done; exit 1';

const comm = (pid) => {
  try {
    return fs.readFileSync(`/proc/${ pid }/comm`, 'utf8').trim();
  } catch {
    return '';
  }
};

/** A request on an abstract socket, as a helper makes it: `<route>\n<body>`, then the answer's status. */
function askSocket(name, route) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const socket = net.connect({ path: `\0${ name.replace(/^@/, '') }` });

    socket.on('connect', () => socket.end(`${ route }\n`));
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').split('\n')[0]));
    socket.on('error', reject);
  });
}

test('the broker passes its self-test here', { skip: SKIP }, () => {
  const said = spawnSync('python3', [BROKER, '--self-test'], { encoding: 'utf8', env: { PATH: process.env.PATH } });

  assert.equal(said.stdout.trim(), 'DEV-PROOF-OK', said.stderr);
  assert.equal(said.status, 0);
});

test('the command\'s environment has no ticket and no session, only the socket\'s name; its helpers get the token through it', { skip: SKIP }, async(t) => {
  const at = await rig(t);
  const { done } = broker(at.env(), ['/bin/sh', '-c', 'env; echo "rancher=$(rancher-credential-dev token)"']);
  const ran = await done;

  assert.equal(ran.code, 0, ran.stderr);
  assert.doesNotMatch(ran.stdout, /^DEV_TICKET=/m, 'the ticket is taken out before the command starts');
  assert.ok(!ran.stdout.includes(GOOD.split('.')[1]), 'nor is it anywhere else in it');
  assert.ok(!ran.stdout.includes(SESSION.split('.')[1]), 'the session is never in an environment');
  assert.match(ran.stdout, /^DEV_PROOF=@dev-proof-\d+-[0-9a-f]{16}$/m);
  assert.ok(ran.stdout.includes(`rancher=${ RANCHER }\n`), 'the Rancher helper, through the broker');
  // The broker minted the audience token from the pod's own, redeemed the ticket, and sent the session with the ask.
  assert.deepEqual(at.minted, ['POST /api/v1/namespaces/dev-lte-alice/serviceaccounts/dev-workspace/token pod-token']);
  assert.deepEqual(at.asked, [
    {
      route: 'POST /credentials/proofs/redeem', audience: true, proven: false, body: '(a ticket)',
    },
    {
      route: 'GET /credentials/rancher', audience: true, proven: true, body: '',
    },
  ]);
  // git's helper, the same way: git's protocol in, git's answer out.
  const git = broker(at.env(), ['/bin/sh', '-c', 'printf "protocol=https\\nhost=github.com\\n\\n" | git-credential-dev get']);
  const said = await git.done;

  assert.equal(said.code, 0, said.stderr);
  assert.match(said.stdout, /^username=alice$/m);
  assert.deepEqual(at.asked.slice(-1), [{
    route: 'POST /credentials/git', audience: true, proven: true, body: 'protocol=https\nhost=github.com\n',
  }]);
});

test('another process of the same user is refused the broker\'s environment, memory and descriptors', { skip: SKIP }, async(t) => {
  const at = await rig(t);
  const checked = [];
  const { done } = broker(at.env(), ['/bin/sh', '-c', 'echo ready; sleep 2'], {
    onLine: (line, child) => {
      if (line !== 'ready') {
        return;
      }
      // A sibling: another process of this user, not descended from the broker.
      for (const [what, look] of [['environ', 'cat'], ['mem', 'cat'], ['fd', 'ls']]) {
        const peek = spawnSync(look, [`/proc/${ child.pid }/${ what }`], { encoding: 'utf8' });

        checked.push([what, peek.status !== 0 && /Permission denied/.test(peek.stderr)]);
      }
      try {
        fs.readFileSync(`/proc/${ child.pid }/environ`);
        checked.push(['environ from the test', false]);
      } catch (e) {
        checked.push(['environ from the test', e.code === 'EACCES']);
      }
      child.kill('SIGTERM');
    },
  });

  await done;
  assert.deepEqual(checked, [['environ', true], ['mem', true], ['fd', true], ['environ from the test', true]]);
});

test('the socket answers the command\'s own processes, an orphaned grandchild too, and refuses anybody else', { skip: SKIP }, async(t) => {
  const at = await rig(t);
  const out = path.join(at.dir, 'orphan.out');
  let outsider = '';
  // The grandchild is orphaned at once (its parent subshell exits), so it is reparented: to the broker, a subreaper.
  const { done } = broker(at.env(), ['/bin/sh', '-c', `echo "socket=$DEV_PROOF"; ( (sleep 0.4; rancher-credential-dev token > ${ out } 2>&1) & ); sleep 2.5`], {
    onLine: (line) => {
      if (line.startsWith('socket=')) {
        askSocket(line.slice('socket='.length), 'rancher').then((status) => {
          outsider = status;
        }, (e) => {
          outsider = `error ${ e.code }`;
        });
      }
    },
  });
  const ran = await done;

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(outsider, '403', 'this test is not the command\'s descendant');
  assert.equal(fs.readFileSync(out, 'utf8'), `${ RANCHER }\n`, 'the orphan is still the broker\'s, through the subreaper');
  assert.equal(at.asked.filter((a) => a.route === 'GET /credentials/rancher').length, 1, 'the outsider was refused before anything was asked');
});

test('a ticket that is not taken still runs the command, with no DEV_PROOF and no ticket', { skip: SKIP }, async(t) => {
  const at = await rig(t);

  for (const ticket of ['t1.cmVmdXNlZA.bm90LXNpZ25lZA', 'not a ticket at all']) {
    const ran = await broker(at.env(ticket), ['/bin/sh', '-c', 'echo "[${DEV_PROOF:-none}] [${DEV_TICKET:-none}]"; echo "${DEV_PROOF_API:-}"; rancher-credential-dev token; echo "helper=$?"']).done;

    assert.equal(ran.code, 0);
    assert.match(ran.stdout, /^\[none\] \[none\]$/m);
    assert.doesNotMatch(ran.stdout, /127\.0\.0\.1/, 'and no dev-api port of its own');
    assert.match(ran.stdout, /^helper=1$/m);
    assert.match(ran.stderr, /the command runs without credentials/);
    assert.match(ran.stderr, /rancher-credential-dev: this command carries no proof; run it through dev-shell/);
    assert.ok(!ran.stderr.includes(ticket.split('.')[1] || ticket), 'the ticket is not said back');
  }
  // No ticket at all: the same, and nothing is asked.
  const asked = at.asked.length;
  const bare = await broker(at.env(''), ['/bin/sh', '-c', 'echo "[${DEV_PROOF:-none}]"']).done;

  assert.equal(bare.stdout, '[none]\n');
  assert.equal(at.asked.length, asked);
});

test('the command\'s exit status and signals pass through', { skip: SKIP, timeout: 60_000 }, async(t) => {
  const at = await rig(t);

  assert.equal((await broker(at.env(''), ['/bin/sh', '-c', 'exit 7']).done).code, 7);
  assert.equal((await broker(at.env(''), ['/bin/sh', '-c', 'kill -KILL $$']).done).code, 128 + 9, 'killed by a signal: 128 and its number');
  assert.equal((await broker(at.env(''), ['/no/such/command']).done).code, 127);
  // A signal sent to the broker reaches the command, which decides how it ends.
  const ended = await broker(at.env(''), ['/bin/sh', '-c', TRAPS], { onLine: (line, child) => line === 'ready' && child.kill('SIGTERM') }).done;

  assert.equal(ended.code, 42);
  assert.match(ended.stdout, /got-term/);
  // And its own children are reaped as they end, without holding the exit up.
  const started = Date.now();

  assert.equal((await broker(at.env(''), ['/bin/sh', '-c', '(sleep 0.2 &); exit 3']).done).code, 3);
  assert.ok(Date.now() - started < 5_000);
});

// V44 (2026-12-28): on a busy machine the command could say it was ready before the broker had noted its pid, and a
// signal that came then reached nobody. Here the moment is held open where it was lost: before the fork, in the broker
// after it, and in the child before it is the command.
test('a signal that comes while the command is being started waits for it', { skip: SKIP, timeout: 60_000 }, async(t) => {
  const at = await rig(t);
  const slowFork = (where) => [
    'import os, runpy, sys, time',
    'fork = os.fork',
    'def hold():',
    '    print("held", flush=True)',
    '    time.sleep(1.5)',
    'def slow():',
    ...(where === 'before' ? ['    hold()'] : []),
    '    pid = fork()',
    ...(where === 'before' ? [] : [`    if ${ where === 'broker' ? 'pid' : 'not pid' }: hold()`]),
    '    return pid',
    'os.fork = slow',
    'sys.argv = sys.argv[1:]',
    'runpy.run_path(sys.argv[0], run_name="__main__")',
  ].join('\n');

  // Ended by the signal itself, or by the command's own trap where it was up already; 1 is a signal that got lost.
  for (const [where, on, codes] of [['before', 'held', [128 + 15, 42]], ['broker', 'ready', [42]], ['child', 'held', [128 + 15]]]) {
    const ended = await broker(at.env(''), ['/bin/sh', '-c', TRAPS], { under: slowFork(where), onLine: (line, child) => line === on && child.kill('SIGTERM') }).done;

    assert.ok(codes.includes(ended.code), `${ where }: ${ ended.code } ${ ended.stdout }${ ended.stderr }`);
  }
  // What the command starts with is what the broker was started with: nothing stays blocked in it.
  const { stdout } = await broker(at.env(''), ['/bin/sh', '-c', 'grep SigBlk /proc/self/status']).done;

  assert.match(stdout, /SigBlk:\s+0+$/m);
});

test('a helper holds the token in no process a sibling can read: its environment and descriptors are refused mid-call', { skip: SKIP }, async(t) => {
  const at = await rig(t, { slow: 1_500 });
  const out = path.join(at.dir, 'rancher.out');
  // The token leaves the helper on a pipe, as it does to kubectl.
  const { child, done } = broker(at.env(), ['/bin/sh', '-c', `rancher-credential-dev token | cat > ${ out }`]);
  // The helper's own process: sh read the file's second line and became the broker's python client.
  const helper = await until('the helper asking', () => {
    const pid = descendant(child.pid, [BROKER, 'helper', 'rancher', 'token']);

    return pid && at.asked.some((a) => a.route === 'GET /credentials/rancher') ? pid : 0;
  });

  assert.equal(comm(helper), 'python3');
  assert.deepEqual(sibling(helper), { environ: 'denied', fd: 'denied', ghToken: false }, 'mid-call, from outside the command');
  // The same look at a process that has not made itself non-dumpable, the `cat` the pipe goes to, reads it: so the
  // refusal above is the helper's doing.
  const reader = descendant(child.pid, ['cat']);

  assert.ok(reader > 0);
  assert.equal(sibling(reader).fd, 'read0');
  const ran = await done;

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(fs.readFileSync(out, 'utf8'), `${ RANCHER }\n`, 'and the answer still came');
});

test('the gh wrapper: the token is asked by a non-dumpable process that becomes gh, and an execute-only gh keeps it unreadable', { skip: SKIP }, async(t) => {
  const at = await rig(t, { slow: 1_000 });
  const { child, done } = broker(at.env(), ['/bin/sh', '-c', 'gh 1.5']);
  const wrapper = await until('the wrapper asking', () => {
    const pid = descendant(child.pid, [BROKER, 'gh']);

    return pid && at.asked.some((a) => a.route === 'GET /credentials/gh') ? pid : 0;
  });

  assert.equal(comm(wrapper), 'python3');
  assert.deepEqual(sibling(wrapper), { environ: 'denied', fd: 'denied', ghToken: false }, 'while it waits on the token');
  // The same process, now gh with the token in its environment.
  await until('gh started', () => comm(wrapper) === 'gh-real');
  assert.deepEqual(sibling(wrapper), { environ: 'denied', fd: 'denied', ghToken: false }, 'gh, execute-only');
  const ran = await done;

  assert.equal(ran.code, 0, ran.stderr);
  assert.ok(!ran.stdout.includes(GITHUB) && !ran.stderr.includes(GITHUB), 'nothing printed it');
  // gh readable by its user, as the node's shared copy is: its environment, token and all, is anybody's of that user.
  // Why the image installs gh 0711, and why the wrapper prefers an execute-only gh.
  fs.chmodSync(path.join(at.dir, 'gh-real'), 0o755);
  const open = broker(at.env(), ['/bin/sh', '-c', 'gh 1.5']);
  const readable = await until('gh started', () => {
    const pid = descendant(open.child.pid, ['1.5']);

    return pid && comm(pid) === 'gh-real' ? pid : 0;
  });

  assert.deepEqual(sibling(readable), { environ: 'read0', fd: 'read0', ghToken: true });
  await open.done;
});

test('the gh wrapper prefers an execute-only gh, and gives a command with no proof the token the old way', { skip: SKIP }, async(t) => {
  const at = await rig(t);
  const readable = path.join(at.dir, 'gh-readable');

  fs.writeFileSync(readable, '#!/bin/sh\necho readable\n', { mode: 0o755 });
  const wrapper = ghWrapperSource({ gh: readable, also: [path.join(at.dir, 'gh-real')], broker: BROKER });

  assert.match(wrapper, /if \[ -x "\$C" \] && \[ ! -r "\$C" \]; then GH=\$C; break; fi/);
  fs.writeFileSync(path.join(at.bin, 'gh'), wrapper, { mode: 0o755 });
  // gh-real is sleep: with the execute-only one chosen, `gh 0` is `sleep 0`, which prints nothing.
  const chosen = await broker(at.env(), ['/bin/sh', '-c', 'gh 0; echo "gh=$?"']).done;

  assert.equal(chosen.stdout, 'gh=0\n', chosen.stderr);
  // No proof: the wrapper asks git-credential-dev as before P1.6, whose node side asks on the pod's account (which this
  // rig's git helper has none of, so it says so, and gh runs without a token).
  const asked = at.asked.length;
  const bare = await broker(at.env(''), ['/bin/sh', '-c', 'gh 0; echo "gh=$?"']).done;

  assert.equal(bare.stdout, 'gh=0\n');
  assert.match(bare.stderr, /git-credential-dev: this pod has no ServiceAccount token/);
  const set = await broker(at.env(''), ['/bin/sh', '-c', 'GH_TOKEN=already gh 0; echo "gh=$?"']).done;

  assert.deepEqual([set.stdout, set.stderr], ['gh=0\n', ''], 'a token the caller set is left to gh');
  assert.equal(at.asked.length, asked, 'and the broker was asked for neither');
});

test('dev-api through the loopback port: the session is added, a forged one replaced, the body and a slow answer streamed', { skip: SKIP }, async(t) => {
  const at = await rig(t);
  const script = [
    'echo "api=$DEV_PROOF_API"',
    'curl -sS "$DEV_PROOF_API/prefs/alice?x=1"',
    `curl -sS -X PUT -H 'x-dev-proof: s1.forged.value' -H 'content-type: application/json' --data '{"a":1}' "$DEV_PROOF_API/prefs/alice"`,
  ].join('; ');
  const ran = await broker(at.env(), ['/bin/sh', '-c', script]).done;

  assert.equal(ran.code, 0, ran.stderr);
  const [api, first, second] = ran.stdout.trim().split('\n');

  assert.match(api, /^api=http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(first, 'first second', 'the answer streamed back whole, in its two pieces');
  assert.equal(second, 'first second');
  const { host } = new URL(at.devApi.url);

  assert.deepEqual(at.devApiSeen, [
    {
      method: 'GET', url: '/prefs/alice?x=1', proven: true, proofs: 1, host, body: '',
    },
    {
      method: 'PUT', url: '/prefs/alice', proven: true, proofs: 1, host, body: '{"a":1}',
    },
  ]);
  assert.ok(!ran.stdout.includes(SESSION.split('.')[1]) && !ran.stderr.includes(SESSION.split('.')[1]), 'the session is never the command\'s to see');
});

test('dev-api through the loopback port: a connection from outside the command is refused, and dev-api is not asked', { skip: SKIP }, async(t) => {
  const at = await rig(t);
  let outsider = null;
  const { done } = broker(at.env(), ['/bin/sh', '-c', 'echo "api=$DEV_PROOF_API"; sleep 1.5'], {
    onLine: (line) => {
      if (line.startsWith('api=')) {
        // This test is the same user, on the same loopback, and not the command's descendant.
        fetch(`${ line.slice(4) }/prefs/alice`).then(async(res) => {
          outsider = [res.status, (await res.json()).error];
        }, (e) => {
          outsider = [0, String(e)];
        });
      }
    },
  });
  const ran = await done;

  assert.equal(ran.code, 0, ran.stderr);
  assert.deepEqual(outsider, [403, 'This proof answers the command it was made for, and that command\'s own processes only.']);
  assert.deepEqual(at.devApiSeen, []);
});

test('a script in an execute-only python3, as a workspace\'s is, is refused with what to do about it, and that works', { skip: SKIP }, async(t) => {
  const at = await rig(t, { pause: 0 });
  let python = spawnSync('python3', ['-c', 'import os, sys; print(os.path.realpath(sys.executable))'], { encoding: 'utf8' }).stdout.trim();

  // Where this runs in a workspace, python3 is that already, and cannot be copied.
  if (spawnSync('test', ['-r', python]).status === 0) {
    fs.copyFileSync(python, path.join(at.dir, 'python3-only-run'));
    python = path.join(at.dir, 'python3-only-run');
    fs.chmodSync(python, 0o111);
  }
  const ask = `
import os, urllib.error, urllib.request
try:
    print(urllib.request.urlopen(os.environ['DEV_PROOF_API'] + '/prefs/alice').status)
except urllib.error.HTTPError as e:
    print(e.code, e.read().decode())
`;
  const ran = async(script) => {
    const { stdout, stderr, code } = await broker(at.env(), [python, '-c', script]).done;

    assert.equal(code, 0, stderr);

    return stdout.trim();
  };
  const refused = await ran(ask);

  assert.match(refused, /^403 .*as python3 does in a workspace\. Ask with curl or node, or start the script with /);
  assert.deepEqual(at.devApiSeen, [], 'nothing a broker cannot see goes on to dev-api');
  assert.equal(await ran(`${ JSON.parse(refused.slice(4)).error.split('start the script with ')[1] }\n${ ask }`), '200');
  assert.equal(at.devApiSeen.length, 1);
});

test('a stranger is refused while the command runs a program that cannot be read', { skip: SKIP }, async(t) => {
  const at = await rig(t);
  let outsider = 0;
  const ran = await broker(at.env(), ['/bin/sh', '-c', `"${ path.join(at.dir, 'gh-real') }" 1.5 & sleep 0.2; echo "$DEV_PROOF_API"; wait`], {
    onLine: (line) => fetch(`${ line }/prefs/alice`).then((res) => {
      outsider = res.status;
    }),
  }).done;

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(outsider, 403);
  assert.deepEqual(at.devApiSeen, []);
});

/**
 * Asks dev-api over and over while a thread of its own opens and closes descriptors the whole time, and counts the
 * answers. Node, not python3: a workspace's is execute-only, so no broker sees the descriptors of a command that is one.
 */
const BUSY = `
const { Worker } = require('node:worker_threads');
const http = require('node:http');
const churn = new Worker(\`const fs = require('node:fs');
for (;;) { Array.from({ length: 16 }, () => fs.openSync('/dev/null')).forEach((fd) => fs.closeSync(fd)); }\`, { eval: true });
const said = {};
const ask = () => new Promise((resolve, reject) => http.get(process.env.DEV_PROOF_API + '/prefs/alice', { agent: false }, (res) => {
  said[res.statusCode] = (said[res.statusCode] || 0) + 1;
  res.resume().on('end', resolve);
}).on('error', reject));
churn.on('online', async() => {
  for (let i = 0; i < 200; i++) {
    await ask();
  }
  console.log(JSON.stringify(said));
  process.exit(0);
});
`;

test('a command that opens and closes descriptors the whole time is answered every time', { skip: SKIP, timeout: 120_000 }, async(t) => {
  const at = await rig(t, { pause: 0 });
  const ran = await broker(at.env(), [process.execPath, '-e', BUSY]).done;

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.stdout.trim(), '{"200":200}', 'none refused for a descriptor that closed while the socket was looked for');
  assert.equal(at.devApiSeen.length, 200);
});

test('a process id that has gone to somebody else by the time the socket is found is refused', { skip: SKIP }, () => {
  const asked = spawnSync('python3', ['-c', `
import importlib.machinery, importlib.util, os, sys
sys.dont_write_bytecode = True
loader = importlib.machinery.SourceFileLoader('dev_proof', sys.argv[1])
proof = importlib.util.module_from_spec(importlib.util.spec_from_loader('dev_proof', loader))
loader.exec_module(proof)
os.listdir = lambda path: ['7'] if path == '/proc' else ['3', '4']
os.readlink = lambda path: 'socket:[42]' if path.endswith('/4') else 'pipe:[1]'
for later in (True, False):
    said = [later, True]
    proof.descends = lambda pid: said.pop()
    print(proof.holder(42))
`, BROKER], { encoding: 'utf8' });

  assert.equal(asked.stdout, '7\n0\n', asked.stderr);
});
