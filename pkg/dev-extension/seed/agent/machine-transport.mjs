// A machine workspace's chat (designs/machines step A3, spec section 4 "A chat on the machine"): its CLI runs on the
// machine under a detached `sh` holder whose stdio are files, so a dropped connection or an agents-api restart does not
// end it. This module is the adapters' process for it: stdin goes over as whole numbered lines, stdout is read back
// from the byte this pod last had, and an exit is said only when the holder's exit file says the CLI exited.
//
// On the machine, under ~/.workbench/<machine id>/<conversation id>/: `in` (every line delivered, which `tail -f`
// feeds through the FIFO `pipe` into the CLI), `out`, `err`, `pid`, `tpid` (that tail), `delivered` (how many lines
// `in` has) and `exit`. Only sh and POSIX tools run there, never node, python or perl.
import { spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { LOGIN_PATH, CLI_PATH, CD } from './machine-ssh.mjs';

const AT = 'D=$HOME/.workbench/$1/$2\n';
// Start the CLI ($4...) in the folder ($3), `@wb-held@0 new`, or attach to the one running, `@wb-held@<delivered>`.
// With no folder it only attaches, so a reconnect never starts a second CLI; a start over one that has exited starts
// afresh. A holder whose CLI has gone without an exit file (the machine restarted) is given one. Everything is said
// on stdout, cd's refusal included. The PATH is read before the look for one running, never between it and the start: a
// drop in between would let the next try start a second CLI.
const HOLD = `exec 2>&1
${ LOGIN_PATH }[ -z "$3" ] || ${ CLI_PATH }${ AT }if [ -f "$D/pid" ]; then
  p=$(cat "$D/pid")
  [ -f "$D/exit" ] || [ -z "$p" ] || kill -0 "$p" 2>/dev/null || echo 255 > "$D/exit"
  [ -f "$D/exit" ] && [ -n "$3" ] || { echo "@wb-held@$(cat "$D/delivered")"; exit 0; }
fi
[ -n "$3" ] || { echo @wb-gone@; exit 0; }
rm -rf "$D"; mkdir -p "$D" && : > "$D/in" && : > "$D/out" && : > "$D/err" && echo 0 > "$D/delivered" && mkfifo "$D/pipe" && : > "$D/pid" || exit 1
shift 2
${ CD } || { rm -rf "$D"; exit 2; }
shift
nohup sh -c 'D=$1; shift
tail -c +1 -f "$D/in" > "$D/pipe" & echo $! > "$D/tpid"
"$@" < "$D/pipe" >> "$D/out" 2>> "$D/err" & echo $! > "$D/pid"
wait $!; echo $? > "$D/x"; mv "$D/x" "$D/exit"; kill "$(cat "$D/tpid")" 2>/dev/null' sh "$D" "$@" < /dev/null > /dev/null 2>&1 &
echo '@wb-held@0 new'
`;
// Line $3 of $4 bytes, from stdin: kept whole or not at all, appended once (a resend of one delivered is a no-op),
// under a lock a writer from a dropped connection may still hold. A drop mid-append must not cut a line in two.
const WRITE = `${ AT }cd "$D" || exit 3
trap '' HUP PIPE
cat > "l$3"
s=$(wc -c < "l$3"); [ $s -eq "$4" ] || { rm -f "l$3"; exit 4; }
until mkdir lock 2>/dev/null; do p=$(cat lock/p 2>/dev/null); [ -n "$p" ] && ! kill -0 "$p" 2>/dev/null && rm -rf lock; sleep 1; done
echo $$ > lock/p
[ "$3" -eq $(($(cat delivered) + 1)) ] && cat "l$3" >> in && echo "$3" > d && mv d delivered
rm -rf lock "l$3"; cat delivered
`;
// `out` from byte $3 on, until the exit file is there (0); 3 when the holder is gone, 4 when tail ended first. A
// dropped connection gives a no-tty session no signal, so a reader there gives way to the next one, or to its holder's
// removal, instead of lasting until its next write fails.
const READ = `${ AT }cd "$D" || exit 3
echo $$ > reader
tail -c +$(($3 + 1)) -f out & t=$!
while [ ! -f exit ] && kill -0 $t 2>/dev/null && [ "$(cat reader 2>/dev/null)" = $$ ]; do sleep 1; done
kill $t 2>/dev/null; [ -f exit ] || exit 4
`;
// After the exit: `<code> <bytes>`, the last of `err` in those bytes, then `out` from byte $3.
const FINISH = `${ AT }cd "$D" || exit 3
tail -c 2000 err > e; echo "$(cat exit) $(wc -c < e)"; cat e; tail -c +$(($3 + 1)) out
`;
const SIGNAL = `${ AT }kill -$3 "$(cat "$D/$4")"`;
// env's own words for a program it did not find: the CLI, or the node a CLI that is a node script runs in.
const MISSING = /env: \W*([\w.-]+)\W*: No such file or directory/;
const END = `${ AT }rm -rf -- "$D"`;
// The history cache's file: the first of $3... under the home that is there, named, then its last 2 MB.
const CACHE = `${ AT }shift 2; for r; do [ -f "$HOME/$r" ] && { echo "$r"; exec tail -c 2097152 "$HOME/$r"; }; done; exit 1`;
// Whether a process on the machine holds $3 open (agy's presence lock); held if it is there and /proc cannot say.
const LOCK = `${ AT }l=$HOME/$3; [ -e "$l" ] || exit 1; [ -d /proc/self/fd ] || exit 0; ls -l /proc/[0-9]*/fd 2>/dev/null | grep -qF -- "-> $l"`;
// States a chat says it waits in: the person's to fix, or the service's to retry.
const WAIT = ['new', 'key-refused', 'password-refused', 'host-key-changed', 'unreachable'];
const chats = new Set();
// Each conversation's last chat's end: a start waits for it, so a holder ending is never taken for the next one's.
const ends = new Map();
let leaving = false;

/** Every machine chat let go of here, and left running on its machine: agents-api is stopping (C9). */
export function machinesDetachChats() {
  leaving = true;
  for (const chat of chats) {
    chat.detach();
  }
}

/** `script` on the machine over a master with room: `{ code, out }`, or null while there is no connection to have. */
async function sh({ service, machine, conv, spawn }, script, args, { input, onData, held } = {}) {
  // acquire opens nothing for a refused or lost machine, and a master still up serves a chat whatever the state says.
  const place = await service.acquire(machine);

  if (place.status !== 200) {
    return null;
  }
  const { argv, env } = service.client(machine, place.socket, script, [machine, conv, ...args]);

  return new Promise((resolve) => {
    const out = [];
    const child = spawn('ssh', argv, { env, stdio: ['pipe', 'pipe', 'ignore'] });

    held?.(child);
    child.stdout.on('data', onData || ((d) => out.push(d)));
    child.on('error', () => {});
    child.on('close', (code) => {
      place.release();
      // 255 is ssh's own: a master gone before the service saw it. No answer from the machine, so a wait, never an exit.
      resolve(code === 255 ? null : { code, out: Buffer.concat(out) });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/**
 * A machine CLI's command, with what the pod's env gives it. claude's aliases run the models claude-defaults.mjs names
 * (CLAUDE_MODELS) where the machine's env names none; its own settings.json wins over both, as claude puts its
 * settings' env over its process env (measured on 2.1.354), and Workbench writes nothing of the machine's settings.
 */
export function machineArgv(cli, args, models) {
  const set = Object.entries(cli === 'claude' && models || {}).map(([key, id]) => `${ key }="\${${ key }:-${ id }}"`).join(' ');

  return [...(set ? ['sh', '-c', `export ${ set }; exec "$@"`, 'sh'] : []), 'env', cli === 'agy' ? 'AGY_CLI_HIDE_ACCOUNT_INFO=1' : 'CLAUDE_AFK_TIMEOUT_MS=86400000', cli, ...args];
}

/** The cache home's copy of the first of `rels` the machine has: its last 2 MB, for the adapter's history (spec 4). */
export async function machineHistory(at, home, rels) {
  const got = await sh(at, CACHE, rels).catch(() => null);
  const nl = got?.code === 0 ? got.out.indexOf(10) : -1;

  if (nl > 0) {
    const file = `${ home }/${ got.out.subarray(0, nl) }`;

    fs.mkdirSync(file.replace(/\/[^/]*$/, ''), { recursive: true });
    fs.writeFileSync(file, got.out.subarray(nl + 1));
  }
}

/** Whether `rel`, under the machine's home, is held open there: agy's lock check, asked of the machine. */
export async function machineLockHeld(at, rel) {
  // Not while stopping: an agy left running there holds it, and is meant to.
  return !leaving && (await sh(at, LOCK, [rel]).catch(() => null))?.code === 0;
}

/**
 * The CLI `argv` of conversation `conv` in `folder` on `machine`, as a child process the adapters can hold: `stdin`,
 * `stdout`, `stderr`, `kill`, and `exit`/`close`. `at` is `{ service, machine, conv, spawn }`; `offsetFile` keeps the
 * byte of `out` this pod has had. Made per start: one started before is attached to, never started twice.
 */
export function machineChat(at, { folder, argv, offsetFile, retryMs = 2_000, timers = globalThis }) {
  const proc = new EventEmitter();
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const queue = [];
  const sleep = () => new Promise((resolve) => timers.setTimeout(resolve, retryMs));
  const [had, , left] = fs.existsSync(offsetFile) ? fs.readFileSync(offsetFile, 'utf8').split('\n') : [];
  let offset = parseInt(had) || 0;
  // The lines the last agents-api had not delivered, `[<how many the machine had>, ...lines]` (detach).
  let owed = null;
  let parts = [];
  let typed = '';
  let delivered = -1;
  let started = false;
  let sending = false;
  let ending = false;
  let doomed = '';
  let done = false;
  let reader = null;
  let waited = '';
  let ended;
  let liveOf;
  // Whether its CLI was running when this one attached, as against started now (`new`): what the adapter asks again.
  const live = new Promise((resolve) => (liveOf = resolve));
  const before = ends.get(at.conv);

  ends.set(at.conv, new Promise((resolve) => {
    ended = resolve;
  }));
  try {
    owed = JSON.parse(left);
  } catch {
    // None, or a file cut short: the offset and the CLI are there all the same.
  }

  // Whole lines only, each kept as had before the next is given out.
  const take = (chunk) => {
    // Nothing after a detach is counted as had: the next agents-api reads it from here.
    if (done) {
      return;
    }
    for (let i; (i = chunk.indexOf(10)) >= 0;) {
      const line = Buffer.concat([...parts, chunk.subarray(0, i + 1)]);

      parts = [];
      chunk = chunk.subarray(i + 1);
      offset += line.length;
      stdout.emit('data', line);
      fs.writeFileSync(offsetFile, String(offset));
    }
    chunk.length && parts.push(chunk);
  };
  const exit = (code, words = '') => {
    if (!done) {
      done = true;
      liveOf(false);
      chats.delete(proc);
      queue.length && proc.emit('held', []);
      words && stderr.emit('data', words);
      proc.emit('exit', code, null);
      proc.emit('close', code, null);
      ended();
    }
  };
  const leave = () => {
    proc.emit('left');
    exit(null);
  };
  const signal = (name, file) => sh(at, SIGNAL, [name, file]).catch(() => null);
  // The person's messages still here, oldest first, as their words (`held`): the chat draws them as waiting for the
  // machine, not as a turn the CLI has (C8).
  const held = () => proc.emit('held', queue.flatMap((line) => {
    try {
      const m = JSON.parse(line);
      const text = [].concat(m.type === 'user' && m.message?.content || m.method === 'session/prompt' && m.params?.prompt || []).find((b) => b?.type === 'text')?.text;

      return text ? [text] : [];
    } catch {
      return [];
    }
  }));
  // `n` lines on the machine now: those of them still queued here are gone from the queue.
  const shift = (n) => {
    delivered >= 0 && queue.splice(0, n - delivered).length && held();
    delivered = n;
  };
  const say = () => {
    const state = at.service.states().states[at.machine]?.state || '';

    waited !== state && WAIT.includes(state) && stderr.emit('data', `The machine is ${ state }; the chat waits for it.\n`);
    waited = state;
  };

  async function pump() {
    if (sending || delivered < 0) {
      return;
    }
    sending = true;
    while (queue.length && !done) {
      const got = await sh(at, WRITE, [delivered + 1, queue[0].length], { input: queue[0] });
      const n = got?.code === 0 ? Number(String(got.out)) : NaN;

      n >= 0 ? shift(n) : await sleep();
    }
    sending = false;
    // Its stdin closed once every line is in: the tail feeding it ends, and the CLI reads the end.
    ending && !done && signal('TERM', 'tpid');
  }

  async function finish(code) {
    let got = code === 3 ? null : await sh(at, FINISH, [offset]);

    while (!got && code !== 3 && !done) {
      await sleep();
      got = await sh(at, FINISH, [offset]);
    }
    if (got?.code !== 0) {
      return exit(null);
    }
    const nl = got.out.indexOf(10);
    const [status, size] = got.out.subarray(0, nl).toString().trim().split(/\s+/).map(Number);

    parts = [];
    take(got.out.subarray(nl + 1 + size));
    const words = got.out.subarray(nl + 1, nl + 1 + size).toString();
    const missing = MISSING.exec(words)?.[1];

    stderr.emit('data', missing ? `The machine's shell does not find ${ missing }${ argv.includes(missing) ? '' : `, which ${ argv.includes('agy') ? 'agy' : 'claude' } there needs to run` }. Install it there, then try again.` : words);
    await sh(at, END, []);
    fs.rmSync(offsetFile, { force: true });
    exit(status >= 0 ? status : null);
  }

  async function run() {
    await before;
    while (!done) {
      const hold = await sh(at, HOLD, started ? [''] : [folder, ...argv]);
      const [, n, fresh] = (hold && /@wb-held@(\d+)( new)?/.exec(String(hold.out))) || [];

      if (!hold) {
        say();
        await sleep();
        continue;
      }
      if (n === undefined) {
        return exit(hold.code || null, hold.out.toString().replace('@wb-gone@', 'The chat\'s holder on the machine is gone.'));
      }
      started = true;
      liveOf(!fresh);
      if (done) {
        return signal('TERM', 'pid');
      }
      fresh && (offset = 0);
      shift(Number(n));
      // Owed to the CLI that was running, before anything of this agents-api's; the last one's write can have got there since.
      if (owed && !fresh) {
        queue.unshift(...owed.slice(1 + Math.max(0, n - owed[0])).map((line) => Buffer.from(line)));
        held();
      }
      owed = null;
      doomed && signal(doomed, 'pid');
      pump();
      parts = [];
      const code = (await sh(at, READ, [offset], { onData: take, held: (child) => (reader = child) }))?.code;

      reader = null;
      if (code === 0 || code === 3) {
        return finish(code);
      }
      done || await sleep();
    }
  }

  Object.assign(proc, {
    stdout,
    stderr,
    live,
    stdin: {
      destroyed: false,
      on: () => {},
      write(chunk, enc, cb) {
        const lines = (typed + chunk).split('\n');

        typed = lines.pop();
        queue.push(...lines.map((line) => Buffer.from(`${ line }\n`)));
        lines.length && held();
        pump();
        (typeof enc === 'function' ? enc : cb)?.();

        return true;
      },
      end() {
        proc.stdin.destroyed = ending = true;
        pump();
      },
    },
    kill(name = 'SIGTERM') {
      const sig = String(name).replace(/^SIG/, '');

      // An end is asked again after a drop; an interrupt is not, being for the turn it was sent in.
      /^(TERM|KILL)$/.test(sig) && (doomed = sig);
      // One not reached yet may be running there, with all it was sent.
      started ? signal(sig, 'pid') : leave();

      return true;
    },
    /** Let go of here, the CLI left running on the machine for the next agents-api to attach to. */
    detach() {
      reader?.kill('SIGKILL');
      // With what the chat has drawn as of the byte it has had, and what the machine has not had: the next goes on from
      // all three (C9).
      proc.emit('keep', (state) => fs.writeFileSync(offsetFile, [offset, JSON.stringify(state), JSON.stringify(delivered < 0 ? owed : [delivered, ...queue.map(String)])].join('\n')));
      leave();
    },
  });
  chats.add(proc);
  run().catch((e) => exit(null, String(e?.message || e)));

  return proc;
}
