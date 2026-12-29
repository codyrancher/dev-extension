// Workbench's own agent working on one of the person's machines: claude runs in this pod, with the person's sign-in,
// skills, agents and tools, and its commands and its files are the machine's. Nothing is installed or signed in to
// there, which is what sets it apart from a chat with the machine's own claude (machine-transport.mjs).
//
// - Commands: claude's shell is machine-shell.mjs, which asks a socket served here, one per chat, and agents-api runs
//   the command as a client of the connection it already holds (machine-ssh.mjs). The key, the password and the ssh
//   control sockets stay root's: the chat has a socket that runs commands on its one machine, and nothing else.
// - Files: the machine's, over the same connection (sshfs), at `/machines/<name>`, so `/home/dev/site` there is
//   `/machines/home-server/home/dev/site` here. The mount and the socket are in a mount namespace of the chat's own
//   (`unshare -m`), so no other conversation in this pod comes upon either. That is no wall: the pod's chats are one
//   user, who can look into another's namespace through /proc. A pod that may not mount (a person's own, not
//   privileged) has the commands alone, and the chat is told so.
//
// A drop: a command running then is lost, and the agent is told so; the machine ends it once it notices, since its stdin
// is the connection. The next one, and a read of a file, wait until the machine is back (a file two minutes, then an
// error).
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import { spawn as nodeSpawn } from 'node:child_process';
import { CLI_PATH, LOGIN_PATH, MACHINES_CLIENT, machinesQuote } from './machine-ssh.mjs';
import { WINDOWS_RUN, windowsCommand, windowsRun } from './machine-windows.mjs';

// /seed holds it flat beside this file, the repository two directories up.
const { machinePathKept, windowsPath } = await import('./machine-paths.mjs').catch(() => import('../../machine-paths.mjs'));

/** Where the machines' files are, in each chat's own mount namespace. */
export const MACHINES_MOUNT = '/machines';
const INSIDE = `${ MACHINES_MOUNT }/.workbench`;
const PATH_OF = `${ LOGIN_PATH }${ CLI_PATH }printf '@wb-path@%s\\n' "$PATH"
`;
// A command ($3 bytes of stdin) with the PATH a terminal there has ($1), in the folder ($2). The rest of stdin is held
// open for as long as the agent wants the command: its end, a stop's or a drop's, ends all the command started. The mark
// ($4) ends each stream, so a server left running in the background, which holds them open, does not hold the agent.
const RUN = `PATH=$1; export PATH
cd "$2" || exit 1
c=$(head -c "$3"); b=$(command -v bash || command -v sh); s=$(command -v setsid)
t() { for i in $(ps -Ao pid=,ppid= | awk -v p="$2" '$2 == p { print $1 }'); do t "$1" "$i"; done; kill -s "$1" "$2"; }
k() { if [ -n "$s" ]; then kill -s "$1" -- "-$p"; else t "$1" "$p"; fi; }
exec 3<&0
$s "$b" -c "$c" "$b" </dev/null 3<&- & p=$!
{ cat <&3 >/dev/null; k TERM; sleep 2; k KILL; } 2>/dev/null & w=$!
exec 3<&-
wait $p; r=$?
kill $w 2>/dev/null
printf '%sx%s\\n' "$4" "$r" >&2; printf '%s' "$4"
exit $r
`;
// A hook or an MCP server of the machine's own files, with stdin as it comes.
const RAW = `PATH=$1; export PATH
cd "$2" || exit 1
exec sh -c "$3"
`;
// ssh for sshfs, which runs it again after a drop: over the connection that counts it (`at`), or whichever is up,
// waiting two minutes, or until the chat ends.
const SFTP = (folder, id) => `#!/bin/sh
d=\${0%/*} n=0
[ -e "$d/at" ] || sleep 1
while [ $n -lt 120 ] && [ -e "$d/sock" ]; do
  for s in $(cat "$d/at" 2>/dev/null) ${ folder }/m[0-9]*; do
    [ -S "$s" ] && ssh -F ${ folder }/config -S "$s" -O check wb-${ id } 2>/dev/null && exec ssh -F ${ folder }/config ${ MACHINES_CLIENT.join(' ') } -S "$s" "$@"
  done
  sleep 1; n=$((n + 1))
done
exit 255
`;
// Workbench's own hooks and MCP servers run here, by their exact shape; everything else is machine-shell.mjs's to place.
const SHELL = (seed) => `#!/bin/sh
case "$1" in
  *[!A-Za-z0-9\\ ._/=-]*) ;;
  "node ${ seed }/"*.mjs|"node ${ seed }/"*.mjs\\ *|"/bin/sh ${ seed }/"*-mcp.sh) exec /bin/sh -c "$1" ;;
esac
exec node ${ seed }/machine-shell.mjs "\${0%/*}/sock" "$@"
`;
// The chat's own mounts, then what it was going to run, in their place. $1 its folder here, $2 the mount, $3 what is
// mounted, $4 its working directory, $5 whose the files are. The folder a mount is on is root's, so with the mount gone nothing can be written
// in its place. What unmounts it once the chat ends is not the chat's child, which claude would count as work running.
const ENTER = `d=$1 m=$2 r=$3 w=$4 u=$5; shift 5
mkdir -p ${ MACHINES_MOUNT } && mount -t tmpfs -o mode=755 tmpfs ${ MACHINES_MOUNT } && mkdir -p ${ INSIDE } "$m" && mount --bind "$d" ${ INSIDE } || exit 1
sshfs "$r" "$m" -o "ssh_command=/bin/sh $d/sftp" -o allow_other,uid=$u,gid=$u,reconnect,transform_symlinks,dir_cache=no,entry_timeout=0,attr_timeout=0,negative_timeout=0 </dev/null >/dev/null 2>"$d/mount" || { cat "$d/mount" >&2; echo "The machine's files could not be mounted." >&2; exit 1; }
( setsid sh -c 'while kill -0 "$1"; do sleep 3; done; umount -l "$2"' sh $$ "$m" </dev/null >/dev/null 2>&1 & )
cd "$w" || { echo "The folder $w could not be opened." >&2; exit 1; }
exec "$@"
`;

/** `command` as bash runs it, saying where it ended when it went well, as claude's own shell does. */
const bashScript = (command, mark) => `eval ${ machinesQuote(command) } </dev/null && printf '%sd%s\\n' ${ mark } "$(pwd -P)" >&2`;

/**
 * A command's output given on as it comes, `onData(bytes)`, with each `mark` in it taken out: `onMark(words)`, the words
 * being the rest of its line where the stream has any (`lined`). What may be the start of a mark waits for more.
 */
export function untilMark(mark, lined, onData, onMark) {
  const wanted = Buffer.from(mark);
  let held = Buffer.alloc(0);
  const give = (upTo) => {
    upTo && onData(held.subarray(0, upTo));
    held = held.subarray(upTo);
  };

  return {
    push(chunk) {
      held = Buffer.concat([held, chunk]);
      for (let at; (at = held.indexOf(wanted)) >= 0;) {
        give(at);
        const end = lined ? held.indexOf(10) : wanted.length;

        if (end < 0) {
          return;
        }
        const words = held.subarray(wanted.length, end).toString().trim();

        held = held.subarray(lined ? end + 1 : end);
        onMark(words);
      }
      let keep = Math.min(wanted.length - 1, held.length);

      while (keep && !wanted.subarray(0, keep).equals(held.subarray(held.length - keep))) {
        keep--;
      }
      give(held.length - keep);
    },
    /** The stream ended: what was held for a mark that never came. */
    end: () => give(held.length),
  };
}

/** Whether this process may give a chat its own mounts: root, with FUSE and the tools for it. */
export function canMount({ uid = process.getuid?.(), exists = fs.existsSync } = {}) {
  return uid === 0 && ['/dev/fuse', '/usr/bin/unshare', '/usr/bin/sshfs'].every((file) => exists(file));
}

/** A folder of the machine as the chat has it, and back: '' for one the chat's mount does not have. */
export function mountedPath(name, folder) {
  return `${ MACHINES_MOUNT }/${ name }${ folder === '/' ? '' : folder }`;
}

/** What the agent is told of where it is, after claude's own instructions. */
export function machineAgentWords({ name, folder, system = {}, user = '', mounted }) {
  const windows = system.os === 'windows';
  const root = mountedPath(name, '/');
  const own = windows ? windowsPath(folder) : folder;
  const shell = !windows ? 'Bash commands run there, over SSH.'
    : system.bash ? 'Bash commands run there, over SSH, in Git Bash: C:\\ is /c.'
      : `There is no bash on it: your Bash tool runs Windows PowerShell there, over SSH, so write PowerShell, not bash.`;
  const drive = folder.slice(0, 2);
  const example = windows ? `${ windowsPath(drive) } is ${ root }${ drive }` : `its / is ${ root }`;

  return [
    `You are working on ${ name }, one of the person's machines (${ system.name || (windows ? 'Windows' : 'reached over SSH') }${ user ? `, as ${ user }` : '' }), in ${ own }. ${ shell }`,
    mounted
      ? `Its files are mounted here: ${ example }, so your working directory, ${ mountedPath(name, folder) }, is ${ own } there. Read, Edit and Write need the path under ${ root }; commands take either, and print ${ name }'s own. Any other path you Read is a file of Workbench's pod, not of ${ name }.`
      : `Its files are not mounted here, so Read, Edit and Write reach only Workbench's pod: read and change ${ name }'s files with commands.`,
    `Your skills, their scripts and this pod's own tools are here, not on ${ name }. To run a command here instead, start it with in-pod, such as: in-pod ls ~/.claude/skills`,
    `If the connection drops, the command running then is lost: check what it did before you run it again. The next one waits until ${ name } answers.`,
  ].join('\n');
}

/** The folder's files, for the chat's @ list, as state-api.mjs reads a workspace's; null when they cannot be read now. */
export async function machineFiles(service, { id, folder }, spawn = nodeSpawn) {
  const held = service.system(id).os === 'windows' ? {} : await service.acquire(id);

  if (held.status !== 200) {
    return null;
  }
  const { argv, env } = service.client(id, held.socket, `cd "$1" && (git ls-files --cached --others --exclude-standard 2>/dev/null || find . -type f -not -path '*/node_modules/*' -not -path '*/.git/*' | sed 's|^./||') | head -n 4000`, [folder]);
  const child = spawn('ssh', argv, { env, stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
  let out = '';

  child.stdout.on('data', (d) => (out += d));

  return new Promise((resolve) => {
    child.once('error', () => resolve(null));
    child.once('close', (code) => {
      held.release();
      resolve(code === 0 ? out : null);
    });
  });
}

let cleaned = '';

/**
 * Chat `conv` of Workbench's agent on `place` (`{ id, name, folder }`), ready to start: its connection is up, and
 * `{ cwd, prefix, words, spawn }` is what its claude is started with. Throws, in words, when the machine cannot be
 * reached. `base` is where its chats' folders here are kept, `root` the machines' (machine-ssh.mjs), and `seed` where
 * machine-shell.mjs is.
 */
export async function machineAgent({
  service, conv, place, base, seed, root, uid = 1000, mount = canMount(), spawn = nodeSpawn, retryMs = 1_000, log = () => {},
}) {
  const { id, name, folder } = place;
  const first = await service.acquire(id);

  if (first.status !== 200) {
    throw new Error(`${ name } is not connected, so an agent cannot start on it: ${ first.state === 'unreachable' ? 'it is not answering' : 'its card in the footer says what to do' }.`);
  }
  // A machine whose sshd serves no files has the commands alone.
  const mounted = mount && await service.servesFiles(id, first.socket).catch(() => false);

  first.release();
  const system = service.system(id);
  const windows = system.os === 'windows';
  const drive = windows ? folder.slice(0, 2) : '';
  const top = mountedPath(name, '/');
  const open = new Set();
  // Where its last command ended, for a chat with no files here: its claude is in a folder of the pod's.
  let where = folder;
  let paths;

  /** `command` on the machine over a connection with room, waited for: the child, or null once `gone()`. */
  async function start(command, gone) {
    for (;;) {
      const got = await service.acquire(id).catch(() => ({}));

      if (gone()) {
        got.release?.();

        return null;
      }
      if (got.status === 200) {
        const { argv, env } = service.command(id, got.socket, command);
        const child = spawn('ssh', argv, { env, stdio: ['pipe', 'pipe', 'pipe'] });

        child.on('error', () => {});
        child.stdin.on('error', () => {});
        child.once('close', got.release);

        return child;
      }
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }

  /** The PATH a terminal there has, read once: it starts the person's shell, which can take seconds. */
  async function pathOf(gone) {
    paths ||= (async() => {
      const child = await start(service.script(PATH_OF, []), gone);
      let out = '';

      child?.stdin.end();
      child?.stdout.on('data', (d) => (out += d));
      child && await new Promise((resolve) => child.once('close', resolve));

      return /^@wb-path@(.+)$/m.exec(out)?.[1] || '';
    })();
    const path = await paths;

    path || (paths = null);

    return path || '/usr/local/bin:/usr/bin:/bin';
  }

  /** A path in this chat as the machine has it, kept (machine-paths.mjs); '' for one that is not the machine's. */
  const there = (path) => (path === top ? '/' : path.startsWith(`${ top }/`) ? path.slice(top.length) : '');
  /** The mount's paths in a command as the machine's own, as the shell that runs it there writes them. */
  const unmounted = (text) => text.split(top).map((part, i) => {
    if (!i) {
      return part;
    }
    if (/^[\w.-]/.test(part)) {
      return top + part;
    }
    const letter = windows && !system.bash && /^\/([A-Za-z])(?![\w.-])/.exec(part)?.[1];

    return letter ? `${ letter.toUpperCase() }:${ part[2] === '/' ? '' : '/' }${ part.slice(2) }` : part[0] === '/' ? part : `/${ part }`;
  }).join('');

  /** One command of the agent's: `asked` is machine-shell.mjs's line, `rest` what came after it. */
  async function serve(sock, asked, rest) {
    const frame = (kind, body) => {
      const head = Buffer.alloc(5);

      head.write(kind);
      head.writeUInt32BE(body.length, 1);
      sock.destroyed || sock.write(Buffer.concat([head, body]));
    };
    const words = (text) => frame('e', Buffer.from(`${ text }\n`));
    const raw = typeof asked.command !== 'string';
    const gone = () => sock.destroyed;
    let child = null;
    let ended = false;
    const end = (code, cwd = '') => {
      if (!ended) {
        ended = true;
        child?.stdin.end();
        // Its output is all here: a server it left running there holds the stream, not the agent.
        child?.kill();
        frame('x', Buffer.from(JSON.stringify({ code, cwd })));
        sock.end();
      }
    };

    // The agent stopped it, or went: the end of its stdin is what ends it there, and the client goes after that.
    sock.on('close', () => {
      if (!ended && child) {
        const it = child;

        ended = true;
        it.stdin.end();
        setTimeout(() => it.kill(), 4_000).unref();
      }
    });
    if (raw && windows) {
      words(`${ name } is a Windows machine, where Workbench runs only the agent's own commands.`);

      return end(127);
    }
    if (!raw) {
      // Nothing more is sent for a command, so the end of the socket is the agent's.
      sock.on('end', () => sock.destroy());
      sock.resume();
    }
    const from = there(String(asked.cwd || '')) || where;
    const mark = `@wb-${ crypto.randomBytes(8).toString('hex') }@`;
    const command = raw ? unmounted(String(asked.text)) : unmounted(asked.command);
    const script = Buffer.from(bashScript(command, mark));
    const path = windows ? '' : await pathOf(gone);

    child = await start(windows ? windowsCommand(WINDOWS_RUN)
      : raw ? service.script(RAW, [path, from, command]) : service.script(RUN, [path, from, script.length, mark]), gone);
    if (!child) {
      return;
    }
    if (raw) {
      child.stdout.on('data', (d) => frame('o', d));
      child.stderr.on('data', (d) => frame('e', d));
      child.once('close', (code) => end(code ?? 255));
      child.stdin.write(rest);
      sock.on('data', (d) => child.stdin.write(d));
      // A short stdin has ended before the machine answered, and says so once: a hook reading it would wait for ever.
      sock.readableEnded ? child.stdin.end() : sock.on('end', () => child.stdin.end());

      return sock.resume();
    }
    let code = null;
    let cwd = '';
    let streams = 0;
    // Both streams marked: everything the command said is here, and its code.
    const over = () => {
      if (++streams === 2) {
        const kept = machinePathKept(cwd);
        const its = !windows || /^\/[a-z](\/|$)/.test(kept);

        kept && its && (where = kept);
        end(code, kept && its && mounted && kept.startsWith(drive) ? mountedPath(name, kept) : '');
      }
    };
    const out = untilMark(mark, false, (d) => frame('o', d), over);
    const err = untilMark(mark, true, (d) => frame('e', d), (said) => {
      if (said[0] === 'd') {
        cwd = said.slice(1);
      } else {
        code = Number(said.slice(1));
        over();
      }
    });

    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.once('close', (status) => {
      if (!ended) {
        out.end();
        err.end();
        status === 255 && words(`The connection to ${ name } dropped while this ran. Check what it did before you run it again; the next command waits until ${ name } is back.`);
        end(code ?? status ?? 255);
      }
    });
    child.stdin.write(windows ? windowsRun({
      command, script: script.toString(), folder: from, end: mark, bash: system.bash,
    }) : script);
  }

  /** The chat's folder here, with its shell and the socket its commands come on; `close()` ends both. */
  function opened() {
    const dir = `${ base }/${ crypto.randomBytes(6).toString('hex') }`;
    const socks = new Set();
    let held;
    const server = net.createServer({ allowHalfOpen: true }, (sock) => {
      let head = Buffer.alloc(0);
      const read = (d) => {
        head = Buffer.concat([head, d]);
        const nl = head.indexOf(10);

        if (nl < 0) {
          return;
        }
        sock.off('data', read);
        sock.pause();
        try {
          serve(sock, JSON.parse(head.subarray(0, nl)), head.subarray(nl + 1)).catch((e) => {
            log(`${ conv }: a command on ${ name } failed: ${ e?.message || e }`);
            sock.destroy();
          });
        } catch {
          sock.destroy();
        }
      };

      socks.add(sock);
      sock.on('close', () => socks.delete(sock));
      sock.on('error', () => {});
      sock.on('data', read);
    });
    const it = {
      dir,
      close() {
        if (open.delete(it)) {
          held?.release();
          server.close();
          socks.forEach((sock) => sock.destroy());
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },
    };

    // What an agents-api before this one left: its chats went with it.
    cleaned === base || fs.rmSync(base, { recursive: true, force: true });
    cleaned = base;
    // Open to a chat that has its folder's name, and listed to none.
    fs.mkdirSync(base, { recursive: true });
    fs.chmodSync(base, 0o711);
    fs.mkdirSync(dir, { mode: 0o755 });
    fs.writeFileSync(`${ dir }/sh`, SHELL(seed), { mode: 0o755 });
    server.on('error', (e) => log(`${ conv }: its commands on ${ name } are not served: ${ e.message }`));
    server.listen(`${ dir }/sock`, () => fs.chmodSync(`${ dir }/sock`, 0o666));
    open.add(it);
    if (mounted) {
      fs.writeFileSync(`${ dir }/sftp`, SFTP(`${ root }/${ id }`, id));
      // The mount is a session of its own on the connection, for as long as the chat is up, and counted as one.
      service.acquire(id).then((got) => {
        if (got.status !== 200) {
          return;
        }
        if (!open.has(it)) {
          return got.release();
        }
        held = got;
        fs.writeFileSync(`${ dir }/at`, got.socket);
      }).catch(() => {});
    }

    return it;
  }

  return {
    mounted,
    cwd:   mounted ? mountedPath(name, folder) : '/',
    words: machineAgentWords({ name, folder, system, user: service.user(id), mounted }),
    /** claude's own spawn, given its argv and options: with this chat's shell, and in its mounts. */
    spawn(command, args, options) {
      const chat = opened();
      const env = { ...options.env, CLAUDE_CODE_SHELL_PREFIX: `${ mounted ? INSIDE : chat.dir }/sh` };
      let child;

      // Never `cwd: the mount` here: this process would open a folder that may be waiting for the machine.
      if (mounted) {
        child = spawn('unshare', ['-m', '--propagation', 'slave', '/bin/sh', '-c', ENTER, 'sh', chat.dir, `${ top }${ drive }`,
          `wb-${ id }:/${ windows ? `${ drive[1].toUpperCase() }:/` : '' }`, mountedPath(name, folder), String(uid), command, ...args], { ...options, env, cwd: '/' });
      } else {
        child = spawn(command, args, { ...options, env, cwd: '/' });
      }
      child.once('exit', chat.close);
      child.once('error', chat.close);
      // Even a kill waits for a file asked of a machine that is not answering, until the mount gives up: now, with this.
      const kill = child.kill.bind(child);

      child.kill = (signal) => {
        signal === 'SIGKILL' && chat.close();

        return kill(signal);
      };

      return child;
    },
  };
}
