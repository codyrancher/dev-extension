// Machines in agents-api (designs/machines/spec.md revision 2, section 4; p1-plan.md step A1): the person's SSH
// machines as their agent pod reaches them. agents-api serves this as `/machines/*` (state-api.mjs), and dev-api's
// machines.mjs is its only caller.
//
// One master connection per machine (OpenSSH's ControlMaster), started here with no TTY, signs in once; every check,
// terminal and chat is a client of it and never signs in itself. Each machine has a folder of its own,
// `<agent root>/.machines/<id>/`, mode 0700 and owned by this process's user, so a pane (uid 1000, where agents-api is
// root) reads none of it: the private key, the password, the pinned known_hosts, the ssh config and the control
// sockets. The key and the password are also kept in the person's Secret `machine-credentials`, written through the
// pod's own ServiceAccount as the Claude login is (claude-credentials.mjs), and a missing disk copy is pulled back
// from it.
//
// A password never passes through an argument or the environment: the askpass helper (machine-askpass.sh) is given
// the password file's path, and `cat` prints it to ssh alone. No authentication of any kind goes to a host whose key
// has not been pinned (M3), and a refused sign-in is never tried again by itself (R5); only an unreachable machine is.
//
// Every byte of this file's code is in the agent ConfigMap, under a budget (tests/agent-configmap-size.test.mjs), so
// the code is kept short and the reasons are kept here, in comments, which the seed's copy does not carry.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import {
  WINDOWS_PROBE, windowsAppendKey, windowsCommand, windowsFolder, windowsTerminal,
} from './machine-windows.mjs';

const STATES = ['new', 'connecting', 'connected', 'key-refused', 'password-refused', 'host-key-changed', 'unreachable'];
/** How many long-lived sessions (terminals, chats) one master takes: sshd's MaxSessions is 10, and checks need room. */
export const MACHINES_TABS_PER_MASTER = 7;
const ID = /^[a-z0-9]{10}$/;
// Host and user as dev-api checks them (dev-api/machines.mjs): never a leading `-`, which ssh would read as an option,
// and nothing that could end a line of the ssh config written here.
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7})$/;
// Windows has names with a space, and a domain's as `corp\dev` or `dev@corp.example`.
const USER = /^[A-Za-z_](?:[A-Za-z0-9_. @\\-]{0,62}[A-Za-z0-9_.-])?$/;
const BASE64 = /^[A-Za-z0-9+/]{16,8192}={0,2}$/;
const FINGERPRINT = /SHA256:[A-Za-z0-9+/]{43}/;
// The host key types a pin may name, best first, each with the algorithms that let ssh ask for it and no other.
// OpenSSH since 8.8 signs with an RSA host key by SHA-2 only.
const KEY_TYPES = { 'ssh-ed25519': 0, 'ecdsa-sha2-nistp256': 0, 'ecdsa-sha2-nistp384': 0, 'ecdsa-sha2-nistp521': 0, 'ssh-rsa': 'rsa-sha2-512,rsa-sha2-256' };
const keyType = (type) => Object.hasOwn(KEY_TYPES, type);
const o = (text) => text.split(' ').flatMap((opt) => ['-o', opt]);
// What no connection uses: an agent, host-based or GSSAPI sign-in, forwarding.
const NEVER = o('IdentityAgent=none HostbasedAuthentication=no GSSAPIAuthentication=no ForwardAgent=no ForwardX11=no');
// A client of a master. If the master has gone, ssh would connect by itself, so a client has nothing to sign in with.
// Exported for the chats on a machine (P1b), which are clients too.
export const MACHINES_CLIENT = [...NEVER, ...o('ControlMaster=no BatchMode=yes PubkeyAuthentication=no PasswordAuthentication=no KbdInteractiveAuthentication=no')];
const KEY_SIGN_IN = 'BatchMode=yes IdentitiesOnly=yes PubkeyAuthentication=yes PasswordAuthentication=no KbdInteractiveAuthentication=no PreferredAuthentications=publickey';
// One try per method, so a wrong password costs one failed line in sshd's log, not three (M-P4).
const PASSWORD_SIGN_IN = 'BatchMode=no PubkeyAuthentication=no PasswordAuthentication=yes KbdInteractiveAuthentication=yes PreferredAuthentications=keyboard-interactive,password NumberOfPasswordPrompts=1 IdentityFile=none';
const NO_TOOLS = { tmux: null, claude: null, agy: null };

/** `text` as one single-quoted word for a POSIX shell. */
export function machinesQuote(text) {
  return `'${ String(text).split('\'').join('\'\\\'\'') }'`;
}

/** A state's detail as dev-api takes it: flat, keys letters only, strings up to 300. */
function detailOf(detail) {
  return Object.fromEntries(Object.entries(detail || {}).filter(([k, v]) => /^[A-Za-z]{1,32}$/.test(k) && /^(string|boolean|number)$/.test(typeof v))
    .map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 300) : v]));
}

/**
 * What a failed connection was, from what ssh said: `{ state, detail }`. A refusal goes by the machine's own sign-in,
 * since one that takes both methods refuses with both named (`Permission denied (publickey,password)`). `refused` is
 * the prompt the askpass helper would not answer, if any.
 */
export function machinesFailure(text, { signIn = 'key', refused = '' } = {}) {
  const all = String(text || '');
  const said = (all.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('@')).pop() || '').slice(0, 300);
  const denied = /Permission denied \(([^)]*)\)/.exec(all);

  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|no matching host key type/i.test(all)) {
    return { state: 'host-key-changed', detail: { offered: FINGERPRINT.exec(all)?.[0] || '', said } };
  }
  if (refused) {
    return { state: 'password-refused', detail: { prompt: refused.trim().slice(0, 300), said } };
  }
  if (denied || /No more authentication methods/.test(all)) {
    return { state: `${ signIn === 'password' ? 'password' : 'key' }-refused`, detail: { methods: denied?.[1] || '', said } };
  }
  const why = /resolve hostname|not known|name resolution/i.test(all) ? 'name' : /timed out|not responding/i.test(all) ? 'timeout' : 'refused';

  return { state: 'unreachable', detail: { why, said } };
}

// The PATH a login shell on the machine has, then `~/.local/bin`, where claude's own installer puts claude (M8).
export const LOGIN_PATH = `L=$("\${SHELL:-/bin/sh}" -lc 'echo "@wb-path@$PATH"' </dev/null 2>/dev/null | sed -n 's/^@wb-path@//p' | tail -n 1)
PATH="\${L:-$PATH}:$HOME/.local/bin"; export PATH
`;
// After LOGIN_PATH, the PATH a terminal there has, for a chat's CLI and what it runs: a claude that is a node script needs
// node, and nvm and its like put node on the PATH in ~/.bashrc or ~/.zshrc, which only an interactive shell reads (Debian's
// ends at once for any other), some of them once node is first run. Killed after 5 seconds, and with no answer the login
// PATH stands. Read from a file: what an rc leaves running would hold a pipe open.
export const CLI_PATH = `{ T=$(mktemp) && {
  "\${SHELL:-/bin/sh}" -ilc 'node -v >/dev/null 2>&1; echo "@wb-path@$PATH"' </dev/null >"$T" & s=$!
  (sleep 5; kill -9 $s) >/dev/null & w=$!
  wait $s; kill $w
  I=$(sed -n 's/^@wb-path@//p' "$T" | tail -n 1); rm -f "$T"
  PATH="\${I:+$I:}$PATH"
}; } 2>/dev/null
`;
// The tools a check looks for, read between marker lines, since a login shell may say anything first: tmux where a
// terminal looks for it, claude and agy where a chat does.
const PROBE = `${ LOGIN_PATH }tool() {
  p=$(command -v "$1") || { echo "$1"; return; }
  v=$("$p" "$2" </dev/null 2>/dev/null | head -n 1)
  echo "$1 \${v:-found}"
}
echo @wb-tools@
tool tmux -V
${ CLI_PATH }tool claude --version
tool agy --version
echo "os $(uname -s)"
echo "name $(sed -n 's/^PRETTY_NAME="*\\([^"]*\\)"*$/\\1/p' /etc/os-release 2>/dev/null || sw_vers -productName 2>/dev/null)"
echo @wb-end@
`;
// Into a folder on the machine: `~` is the home, and a relative one is from the home.
export const CD = `f=$1
case $f in "~") f=$HOME ;; "~/"*) f=$HOME/\${f#"~/"} ;; -*) f=./$f ;; esac
cd "$f"`;
// The folder as an absolute path, then with `$2` the folders in it, a name a line: -p ends a folder's name with a slash
// and -L has a link to one count as one.
const FOLDER = `${ CD } 2>/dev/null && echo "@wb-folder@$(pwd -P)" && [ -n "$2" ] && ls -1ALp 2>/dev/null | sed -n 's|/$||p' | head -n 1000
`;
// A terminal tab (step A2, T1): the folder, then tmux session `$2`, made or attached to (T2); its shells are login
// shells, as tmux starts them. Without tmux, a login shell, which nothing keeps once the connection goes (T8).
const TERMINAL = `${ LOGIN_PATH }${ CD } || exit 1
command -v tmux >/dev/null 2>&1 && exec tmux new -A -s "$2"
echo 'No tmux on this machine: this terminal ends when the connection drops.'
exec "\${SHELL:-/bin/sh}" -l
`;
// What a terminal on a machine in each refused state says to do, on the machine's card (spec 5.2).
const FIXES = {
  new: 'The machine is not set up yet: finish adding it on its card.',
  'key-refused': 'The machine refused Workbench\'s key: add its line to ~/.ssh/authorized_keys there, then Check again on its card.',
  'password-refused': 'The machine refused its password: enter it again on its card.',
  'host-key-changed': 'The machine\'s host key has changed: compare the fingerprints on its card before trusting the new key.',
};
// Each tab's panes and what runs in them, `<session> <command>` a line (T5's "something is running").
const PANES = `${ LOGIN_PATH }for s; do tmux list-panes -s -t "=$s" -F "$s #{pane_current_command}" 2>/dev/null; done; exit 0
`;
// Each session by its exact name: `=` stops tmux taking the name as a prefix of another (M9).
const KILL = `${ LOGIN_PATH }for s; do tmux kill-session -t "=$s" 2>/dev/null; done
`;

/** `{ tmux, claude, agy }` from the probe's output: each a version, or false for one not found. */
export function machinesTools(stdout) {
  // Windows ends its lines with both.
  const text = String(stdout || '').replace(/\r/g, '');
  const at = text.lastIndexOf('@wb-tools@\n');
  const tools = { tmux: false, claude: false, agy: false };

  for (const line of at < 0 || !text.includes('@wb-end@', at) ? [] : text.slice(at + 11, text.indexOf('@wb-end@', at)).split('\n')) {
    const [name, ...version] = line.trim().split(' ');

    if (Object.hasOwn(tools, name) && version.join(' ')) {
      tools[name] = version.join(' ').slice(0, 100);
    }
  }

  return tools;
}

/**
 * What the machine runs, from the same output: `{ os, name, bash?, pwsh? }`, `os` one of `linux`, `macos`, `windows` or
 * '' for none said. A Windows machine's bash (Git's) and PowerShell 7 are what its commands and terminals run in.
 */
export function machinesSystem(stdout) {
  const said = (key) => (new RegExp(`^${ key } (.+)$`, 'm').exec(String(stdout || '').replace(/\r/g, ''))?.[1] || '').trim().slice(0, 200);
  const os = said('os').toLowerCase();
  const windows = /^(windows|mingw|msys|cygwin)/.test(os);

  return {
    os: windows ? 'windows' : os === 'darwin' ? 'macos' : os === 'linux' ? 'linux' : '', name: said('name').slice(0, 80), ...said('bash') && { bash: said('bash') }, ...said('pwsh') && { pwsh: true },
  };
}

/**
 * Use a key instead (R4, M-P5): the key's one line appended to `~/.ssh/authorized_keys` once, however often it is
 * asked. A last line with no newline gets one first, or the new line would be joined to it.
 */
export function machinesAppendKey(line) {
  const q = machinesQuote(line);

  return `umask 077; mkdir -p ~/.ssh; f=~/.ssh/authorized_keys; touch $f; [ -s $f ] && [ -n "$(tail -c 1 $f)" ] && echo >> $f; grep -qxF ${ q } $f || printf '%s\\n' ${ q } >> $f`;
}

const fail = (status, error, extra = {}) => ({ status, error, ...extra });

function readOr(file, fallback = '') {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

/** A file of this process's own, written whole at `mode`, so it is never briefly readable by anyone else. */
function writeOwn(file, text, mode = 0o600) {
  fs.writeFileSync(`${ file }.part`, text, { mode });
  fs.chmodSync(`${ file }.part`, mode);
  fs.renameSync(`${ file }.part`, file);
}

/** `cmd` to its end as `{ code, stdout, stderr }`, with `input` on its stdin; code null when killed at `timeoutMs`. */
function runner(spawn, timers, env, clientMs) {
  return (cmd, args, { env: given = env(), input = '', timeoutMs = clientMs } = {}) => new Promise((resolve) => {
    const got = { code: -1, stdout: '', stderr: '' };
    const done = (code) => {
      timers.clearTimeout(timer);
      resolve({ ...got, code: got.code === -1 ? code : got.code });
    };
    let timer;

    try {
      const child = spawn(cmd, args, { env: given, stdio: ['pipe', 'pipe', 'pipe'] });

      timer = timers.setTimeout(() => {
        got.code = null;
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stdout.on('data', (d) => {
        got.stdout += d;
      });
      child.stderr.on('data', (d) => {
        got.stderr += d;
      });
      child.on('error', () => done(-1));
      child.on('close', done);
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    } catch {
      done(-1);
    }
  });
}

/**
 * The person's Secret `machine-credentials`, through the pod's own ServiceAccount (claude-credentials.mjs's kubectl):
 * `get(id)` is the machine's `{ key, password }`, `put(id, values)` and `drop(id, names)` change it. The values never
 * go in kubectl's arguments or environment: a new Secret is made from its stdin, and a change is a file of this
 * process's own, given by path. The namespace is the one dev-api names for the person's login (GET /me/agent's
 * places, which claude-credentials.mjs keeps in `<agent root>/.agent-places`), else the pod's own.
 */
export function machinesSecretStore({ run = runner(nodeSpawn, globalThis, () => ({}), 10_000), log = () => {}, agentRoot = '/workspace', fetchImpl = globalThis.fetch, api = process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080' }) {
  const valid = (ns) => (/^dev-u-[a-z0-9-]{1,57}$/.test(String(ns || '')) ? ns : '');
  const env = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: process.env.HOME || '/root', KUBECONFIG: fs.existsSync('/seed/pod-kubeconfig') ? '/seed/pod-kubeconfig' : '/dev/null' };
  let held;

  async function namespace() {
    let ns = '';

    try {
      ns = valid(JSON.parse(readOr(path.join(agentRoot, '.agent-places'), '{}')).places?.login?.namespace);
      ns ||= valid((await (await fetchImpl(`${ api }/me/agent`, { signal: AbortSignal.timeout(3_000) })).json()).places?.login?.namespace);
    } catch {}

    return ns || valid(readOr('/var/run/secrets/kubernetes.io/serviceaccount/namespace').trim());
  }

  async function kube(args, input) {
    held ||= namespace();
    const ns = await held;

    // Asked again next time when nobody could say: dev-api may only have been away.
    held = ns ? held : null;

    return ns ? run('kubectl', ['-n', ns, ...args], { env, input }) : { code: 1, stderr: 'no namespace of the person\'s is known' };
  }

  async function patch(id, data) {
    // A file, not /dev/stdin: kubectl opens the path it is given, and a child's piped stdin is a socket, which open()
    // refuses (ENXIO). mkdtemp's folder is 0700, and the file is 0600 and gone before this answers.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-secret-'));
    let got;

    try {
      writeOwn(path.join(dir, 'patch.json'), JSON.stringify({ data }));
      got = await kube(['patch', 'secret', 'machine-credentials', '--type=merge', `--patch-file=${ path.join(dir, 'patch.json') }`]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const absent = /NotFound/.test(got.stderr);
    const made = absent && Object.values(data).some((v) => v !== null)
      ? await kube(['create', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'Secret', metadata: { name: 'machine-credentials' }, data }))
      : got;

    if (made.code !== 0 && !(absent && made === got)) {
      log(`machines: the Secret could not keep ${ id }'s copy: ${ String(made.stderr).trim().split('\n')[0] }`);
    }

    return made.code === 0;
  }

  return {
    async get(id) {
      const got = await kube(['get', 'secret', 'machine-credentials', '-o', 'json']);
      let data = {};

      try {
        data = JSON.parse(got.stdout).data || {};
      } catch {}
      const value = (name) => Buffer.from(data[`${ id }.${ name }`] || '', 'base64').toString('utf8');

      return { key: value('key'), password: value('password') };
    },
    put: (id, values) => patch(id, Object.fromEntries(Object.entries(values).map(([k, v]) => [`${ id }.${ k }`, Buffer.from(v).toString('base64')]))),
    drop: (id, names = ['key', 'password']) => patch(id, Object.fromEntries(names.map((k) => [`${ id }.${ k }`, null]))),
  };
}

/**
 * The machines dev-api has on record for the person this pod is, `{ who, ids }`, or null whenever that is not certain:
 * a read that failed, a list that does not say it is every machine on record, or an answer for nobody or about somebody
 * else's pod.
 */
export async function machinesOnRecord({ fetchImpl = globalThis.fetch, api = process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080', namespace = readOr('/var/run/secrets/kubernetes.io/serviceaccount/namespace').trim() } = {}) {
  const read = async(route) => {
    const got = await fetchImpl(`${ api }${ route }`, { signal: AbortSignal.timeout(5_000) });

    return got.ok ? got.json() : null;
  };

  try {
    const [me, list] = await Promise.all([read('/me'), read('/me/machines?whole=true')]);
    const sure = me?.userId && namespace && String(me.agentPod).startsWith(`${ namespace }/`) && list?.whole === true && Array.isArray(list.machines) && list.machines.every((m) => ID.test(m?.id));

    return sure ? { who: me.userId, ids: new Set(list.machines.map((m) => m.id)) } : null;
  } catch {
    return null;
  }
}

/**
 * The machines of this pod. `root` is `<agent root>/.machines`; `seed` is where machine-askpass.sh is. Everything that
 * reaches outside is injectable: `spawn` (ssh, ssh-keyscan, ssh-keygen, kubectl), `store` (the Secret), `records`
 * (machinesOnRecord), the timers.
 */
export function machinesService({
  root, seed, log = () => {}, spawn = nodeSpawn, store = null, records = async() => null, now = Date.now,
  timers = globalThis, pollMs = 100, connectMs = 15_000, clientMs = 10_000, watchMs = 10_000, backoffMs = [2e3, 4e3, 8e3, 16e3, 3e4],
}) {
  // Each machine this process knows: its state, its masters and its retry; one change at a time to each, since two
  // checks at once would sign in twice.
  const machines = new Map();
  const turns = new Map();
  const file = (id, name = '') => path.join(root, id, name);
  const askpass = path.join(root, 'askpass');
  // Nothing of this process's own reaches ssh: no agent socket, no display, no locale.
  const env = (extra) => ({ PATH: process.env.PATH || '/usr/bin:/bin', HOME: process.env.HOME || '/root', ...extra });

  function serial(id, fn) {
    const mine = (turns.get(id) || Promise.resolve()).then(() => fn());

    turns.set(id, mine.catch(() => {}));

    return mine;
  }

  const run = runner(spawn, timers, env, clientMs);
  const secret = store || machinesSecretStore({ run, log, agentRoot: path.dirname(root) });
  const of = (id) => machines.get(id) || machines.set(id, { id, state: '', detail: {}, since: 0, masters: [], tries: 0 }).get(id);
  const pinned = (id) => readOr(file(id, 'known_hosts')).trim() !== '';
  const live = (m) => m.masters.filter((x) => !x.gone);
  // The sign-in a machine last refused, by the hash of what it signed in with, kept in refusal.json across restarts:
  // no master signs in with that again until the person gives another or presses Check (M-P4), since sshd counts each
  // try against the account, and a page asking again every few seconds would lock it.
  const refusalOf = (m) => {
    try {
      m.refusal ??= JSON.parse(readOr(file(m.id, 'refusal.json'), 'null'));
    } catch {}

    return m.refusal;
  };
  const signedWith = (id, password) => crypto.createHash('sha256').update(readOr(file(id, password ? 'password' : 'key'))).digest('hex');

  function setState(m, state, detail = {}) {
    detail = detailOf(detail);
    if (m.state !== state || JSON.stringify(m.detail) !== JSON.stringify(detail)) {
      m.since = m.state === state ? m.since : now();
      Object.assign(m, { state, detail });
      try {
        writeOwn(file(m.id, 'state.json'), JSON.stringify({ state, detail, since: new Date(m.since).toISOString() }));
      } catch {}
    }
  }

  /**
   * The machine's address and sign-in, as dev-api last sent them (it sends them with every call), and the ssh config
   * (`-F`) they make: the pinned known_hosts and type only, and nothing of anyone's ~/.ssh.
   */
  function whereOf(id, sent = {}) {
    let where = {};

    try {
      where = JSON.parse(readOr(file(id, 'where.json'), '{}'));
    } catch {}
    const was = JSON.stringify(where);

    where = { ...where, ...sent };
    delete where.id;
    JSON.stringify(where) === was || writeOwn(file(id, 'where.json'), JSON.stringify(where));
    if (where.host && where.user && where.signIn) {
      const type = readOr(file(id, 'known_hosts')).split(' ')[1] || 'ssh-ed25519';
      const config = `Host wb-${ id }
HostName ${ where.host }
Port ${ where.port || 22 }
User ${ where.user.includes(' ') ? `"${ where.user }"` : where.user }
HostKeyAlias wb-${ id }
UserKnownHostsFile ${ file(id, 'known_hosts') }
GlobalKnownHostsFile /dev/null
StrictHostKeyChecking yes
UpdateHostKeys no
CheckHostIP no
HostKeyAlgorithms ${ (keyType(type) && KEY_TYPES[type]) || type }
ConnectTimeout 8
ServerAliveInterval 10
ServerAliveCountMax 3
ControlPath none
ClearAllForwardings yes
EscapeChar none
LogLevel ERROR
`;

      // By its text, so a machine from an earlier release has this one's config too.
      config === readOr(file(id, 'config')) || writeOwn(file(id, 'config'), config);
    }

    return where;
  }

  // A silent drop is seen within 30 s: ServerAliveInterval 10 and ServerAliveCountMax 3 above (spec section 4, M11),
  // set because BatchMode on Debian would make it 300. ConnectTimeout 8 has an unreachable machine said within 15 s (M7).

  /** `{ id, host, port, user, signIn }` checked, those of them in `need`: `{ where }`, or `{ refusal }`. */
  function asked(input, need) {
    const where = { id: String(input?.id ?? '') };
    const port = Number(input?.port ?? 22);
    const bad = !ID.test(where.id) ? 'id is ten lower-case letters and digits.'
      : need.includes('host') && !HOST.test(String(input.host)) ? 'host is a host name or an IP address.'
        : need.includes('host') && !(Number.isInteger(port) && port > 0 && port < 65536) ? 'port is a number from 1 to 65535.'
          : need.includes('user') && !USER.test(String(input.user)) ? 'user is a user name on the machine.'
            : need.includes('signIn') && !['key', 'password'].includes(input.signIn) ? 'signIn is `key` or `password`.' : '';

    if (bad) {
      return { refusal: fail(400, bad) };
    }
    for (const k of need) {
      where[k] = k === 'port' ? port : input[k];
    }

    return { where };
  }

  /** The machine's key or password on the disk, else pulled back from the Secret; false when there is none. */
  async function have(id, name) {
    if (fs.existsSync(file(id, name))) {
      return true;
    }
    const value = (await secret.get(id))[name];

    if (!value) {
      return false;
    }
    fs.mkdirSync(file(id), { recursive: true, mode: 0o700 });
    writeOwn(file(id, name), value);
    if (name === 'key') {
      const pub = (await run('ssh-keygen', ['-y', '-f', file(id, 'key')])).stdout.split(' ');

      if (!pub[1]) {
        fs.rmSync(file(id, 'key'));

        return false;
      }
      writeOwn(file(id, 'key.pub'), `${ pub[0] } ${ pub[1].trim() } workbench-${ id }\n`, 0o644);
    }
    log(`machines: ${ id }'s ${ name } was pulled back from its Secret`);

    return true;
  }

  function adopt(m, socket, proc = null, exited = null) {
    const master = { socket, proc, exited, sessions: 0, gone: false };

    // One this process did not start (from before a restart) is watched by asking it now and then.
    if (!proc) {
      master.watch = timers.setInterval(async() => !(await alive(m.id, socket)) && dropped(m, master), watchMs);
      master.watch.unref?.();
    }
    m.masters.push(master);
    m.tries = 0;
    // A master signed in now ends a refusal; one adopted from before (no sign-in) leaves it as it was.
    if (proc || !refusalOf(m)) {
      m.refusal = null;
      fs.rmSync(file(m.id, 'refusal.json'), { force: true });
      setState(m, 'connected');
    }

    return master;
  }

  async function alive(id, socket) {
    return fs.existsSync(socket) && (await run('ssh', ['-F', file(id, 'config'), '-S', socket, '-O', 'check', `wb-${ id }`], { timeoutMs: 5_000 })).code === 0;
  }

  /** A master gone by itself: an unreachable machine is tried again; anything else waits for the person (R5). */
  function dropped(m, master, said = 'not responding') {
    if (master.gone) {
      return;
    }
    master.gone = true;
    timers.clearInterval(master.watch);
    m.masters = m.masters.filter((x) => x !== master);
    fs.rmSync(master.socket, { force: true });
    if (!master.closing && !live(m).length) {
      const { state, detail } = machinesFailure(said, { signIn: m.where?.signIn, refused: readOr(file(m.id, 'refused')) });

      setState(m, state, detail);
      log(`machines: ${ m.id }'s connection ended (${ state })`);
      retryLater(m);
    }
  }

  /** Tried again by itself only while it is unreachable, as it is when the time comes (R5). */
  function retryLater(m) {
    timers.clearTimeout(m.retry);
    m.retry = timers.setTimeout(() => serial(m.id, () => m.state === 'unreachable' && connect(m, true)).catch(() => {}), backoffMs[Math.min(m.tries++, backoffMs.length - 1)]);
    m.retry.unref?.();
  }

  /**
   * One more master for `m`, signed in once with no TTY; null, with the state set to what went wrong. `auto` is a try
   * Workbench made by itself (the backoff's, a restart's): an unreachable machine stays unreachable through it, so the
   * page and the card do not flip to Connecting every few seconds of an outage (screens-s1.md, review 10042 item d).
   */
  async function openMaster(m, auto) {
    const { id, where } = m;
    const password = where.signIn === 'password';
    let n = 0;

    while (m.masters.some((x) => x.socket === file(id, `m${ n }`))) {
      n++;
    }
    const socket = file(id, `m${ n }`);
    const missing = !pinned(id) ? 'new' : !(await have(id, password ? 'password' : 'key')) ? `${ password ? 'password' : 'key' }-refused` : '';

    // Nothing is sent to a host before its key is pinned (M3), and nothing without what it signs in with.
    if (missing) {
      setState(m, missing, missing === 'new' ? {} : { missing: true });

      return null;
    }
    if (await alive(id, socket)) {
      return adopt(m, socket);
    }
    const credential = signedWith(id, password);
    const refused = refusalOf(m);

    if (refused?.credential === credential && !m.once) {
      setState(m, refused.state, { ...refused.detail, ...live(m).length && { open: true } });

      return null;
    }
    // The askpass helper as this process's own 0700 copy: ssh executes it, and the seed's files are mode 0644.
    if (password && readOr(askpass) !== readOr(path.join(seed, 'machine-askpass.sh'))) {
      writeOwn(askpass, readOr(path.join(seed, 'machine-askpass.sh')), 0o700);
    }
    for (const name of [`m${ n }`, 'refused']) {
      fs.rmSync(file(id, name), { force: true });
    }
    live(m).length || (auto && m.state === 'unreachable') || setState(m, 'connecting');
    // Its stderr is a file of this process's, so a master that outlives a restart still says why it ended. At INFO, not
    // the config's ERROR: OpenSSH says a host key type the machine no longer offers ("no matching host key type") and a
    // ServerAlive timeout only at INFO, and at ERROR they end with nothing said, which reads as a refused connection.
    // INFO adds only the machine's own banner and sign-in notes otherwise; a client keeps ERROR, so no terminal shows them.
    const logFile = file(id, `m${ n }.log`);
    const fd = fs.openSync(logFile, 'w', 0o600);
    const sign = password
      ? [o(PASSWORD_SIGN_IN), env({ SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: 'force', MACHINE_PASSWORD_FILE: file(id, 'password'), MACHINE_REFUSED_FILE: file(id, 'refused') })]
      : [[...o(KEY_SIGN_IN), '-o', `IdentityFile=${ file(id, 'key') }`], env()];
    let ended = false;
    let master = null;
    let proc;

    try {
      proc = spawn('ssh', ['-F', file(id, 'config'), ...NEVER, ...sign[0], '-M', '-N', '-T', '-S', socket, ...o('ControlPersist=no LogLevel=INFO'), `wb-${ id }`], {
        env: sign[1], stdio: ['ignore', 'ignore', fd], detached: true,
      });
    } finally {
      fs.closeSync(fd);
    }
    proc.unref?.();
    const exited = new Promise((resolve) => {
      proc.on('error', () => {
        ended = true;
        resolve();
      });
      proc.on('exit', () => {
        ended = true;
        resolve();
        master && dropped(m, master, readOr(logFile));
      });
    });

    for (const end = now() + connectMs; !ended && !fs.existsSync(socket) && now() < end;) {
      await new Promise((resolve) => timers.setTimeout(resolve, pollMs));
    }
    if (!ended && fs.existsSync(socket)) {
      master = adopt(m, socket, proc, exited);

      return master;
    }
    ended || proc.kill('SIGTERM');
    const { state, detail } = ended ? machinesFailure(readOr(logFile), { signIn: where.signIn, refused: readOr(file(id, 'refused')) }) : { state: 'unreachable', detail: { why: 'timeout' } };

    // ssh names no key when the machine no longer offers the pinned type, so what it offers now is read, with no
    // sign-in, for the card to compare and Trust to pin. A scan that fails too leaves it unread, and Check again, which
    // comes back here, reads it then.
    state === 'host-key-changed' && !detail.offered && (detail.offered = (await offerOf(where.host, where.port || 22)).fingerprint);
    if (state.endsWith('-refused')) {
      m.refusal = { credential, state, detail };
      writeOwn(file(id, 'refusal.json'), JSON.stringify(m.refusal));
    }
    // The person's to fix is said even while other masters serve their tabs, which go on (`open`); a loss is not.
    (live(m).length && !FIXES[state]) || setState(m, state, {
      ...detail, ...state === 'host-key-changed' && { pinned: readOr(file(id, 'pinned')).trim() }, ...live(m).length && { open: true },
    });

    return null;
  }

  /** A live master for `m`, opening the first if there is none; an unreachable machine is then tried again later. */
  async function connect(m, auto) {
    const up = live(m)[0];

    if (up && await alive(m.id, up.socket)) {
      return up;
    }
    up && dropped(m, up);
    timers.clearTimeout(m.retry);
    const master = await openMaster(m, auto);

    master || retryLater(m);

    return master;
  }

  /**
   * `script` run by /bin/sh there, as the command sshd is given: the shell sshd runs a command with may be anything, so
   * the command only hands the script to /bin/sh. A Windows machine has none: its scripts are machine-windows.mjs's.
   */
  const shell = (script, args = []) => `exec /bin/sh -c ${ [script, 'sh', ...args].map(machinesQuote).join(' ') }`;
  /** ssh's arguments for `command` on the machine over the master at `socket`. */
  const clientArgs = (id, socket, tty, command) => ['-F', file(id, 'config'), ...MACHINES_CLIENT, '-S', socket, tty, `wb-${ id }`, command];

  /** A command run on the machine, over a master: `{ code, stdout, stderr }`, or null when none came up. */
  async function onMachine(m, command, options = {}) {
    const master = await connect(m);

    return master && run('ssh', clientArgs(m.id, master.socket, '-T', command), options);
  }

  /** What the last check read of the machine: its tools, and machinesSystem's answer. */
  const read = (id) => JSON.parse(readOr(file(id, 'tools.json'), '{}'));
  const onWindows = (id) => read(id).os === 'windows';

  const roomy = (m) => live(m).find((x) => x.sessions < MACHINES_TABS_PER_MASTER);
  // A tab's tmux session on machine `id` (dev-api's MACHINES_TAB).
  const tabOf = (id, session) => ID.test(String(id)) && new RegExp(`^wb-${ id }-[a-z0-9]{1,16}$`).test(String(session));

  /** A place on a live master with room, held until `release` (said once); null when none has room now. */
  function placeOn(m) {
    const master = roomy(m);
    let held = true;

    master && master.sessions++;

    return master && { socket: master.socket, release: () => held && (held = false, master.sessions--) };
  }

  /**
   * Every master of `m` ended, and waited for: one from before a restart is asked to exit through its socket, which
   * needs the config and the socket still there, so the folder is deleted only after this. A master left running with
   * its socket gone would hold a connection to the machine that nothing here can reach again.
   */
  async function stopMasters(m) {
    const masters = m.masters;

    m.masters = [];
    timers.clearTimeout(m.retry);
    await Promise.all(masters.map((master) => {
      Object.assign(master, { closing: true, gone: true });
      timers.clearInterval(master.watch);
      if (!master.proc) {
        return run('ssh', ['-F', file(m.id, 'config'), '-S', master.socket, '-O', 'exit', `wb-${ m.id }`], { timeoutMs: 5_000 });
      }
      master.proc.kill('SIGTERM');

      return Promise.race([master.exited, new Promise((resolve) => timers.setTimeout(resolve, 3_000))]);
    }));
  }

  /** The machine's folder gone, all of it: a master's socket going at the same moment can stop one rmSync early. */
  function removeFolder(id) {
    for (let i = 0; i < 3 && fs.existsSync(file(id)); i++) {
      fs.rmSync(file(id), { recursive: true, force: true });
    }
  }

  /** A machine gone from here: its connections, its folder, and its copies in the Secret. */
  async function forget(m) {
    await stopMasters(m);
    machines.delete(m.id);
    removeFolder(m.id);
    await secret.drop(m.id);
  }

  // The folders whose machine had no record at the last sure reading, each as `<user id> <machine id>`.
  let missed = new Set();

  let counted = '';

  /**
   * Read `missed` again. The folders come first: a machine added meanwhile then has its record by the time that is read.
   * The log says how many there are, at a start and whenever that moves, so each deletion is announced a look before it.
   */
  async function unrecorded() {
    const ids = readdir(root).filter((n) => ID.test(n));
    const got = ids.length ? await records() : null;

    missed = new Set(got ? ids.filter((id) => !got.ids.has(id)).map((id) => `${ got.who } ${ id }`) : []);
    const count = got ? [ids.length, ...missed].join() : `${ ids.length } unsure`;

    if (ids.length && count !== counted) {
      log(`machines: folders here: ${ ids.length }${ got ? `, with a record: ${ ids.length - missed.size }, without: ${ missed.size }${ missed.size ? ' (deleted if the next look says the same)' : '' }` : '; none is deleted, as which machines are on record could not be read for certain' }`);
    }
    counted = count;

    return missed;
  }

  /** How old a machine's folder is, by the oldest thing in it: each sign-in changes the folder itself. */
  function ageOf(id) {
    const made = Math.min(...['', ...readdir(file(id))].map((name) => fs.lstatSync(file(id, name), { throwIfNoEntry: false })?.mtimeMs ?? Infinity));
    const hours = Math.floor((now() - made) / 3_600_000);

    return hours < 48 ? `${ hours } h` : `${ Math.floor(hours / 24) } days`;
  }

  async function fingerprintOf(type, key) {
    return FINGERPRINT.exec((await run('ssh-keygen', ['-l', '-f', '-'], { input: `${ type } ${ key }\n` })).stdout)?.[0] || '';
  }

  /**
   * The host key `host` offers now, the best type first, as ssh-keyscan reads it with no sign-in: `{ type, key,
   * fingerprint, stderr, os }`, the fingerprint '' when it offered none, `os` `windows` when its server says it is
   * Windows' own (`# host:22 SSH-2.0-OpenSSH_for_Windows_9.5`, on whichever stream this ssh-keyscan says it). The scan
   * route and openMaster both read it this way, so the key a card compares is the one Trust pins (dev-api's pin scans
   * again and pins that type).
   */
  async function offerOf(host, port) {
    const at = now();
    const got = await run('ssh-keyscan', ['-T', '8', '-p', String(port), '-t', 'ed25519,ecdsa,rsa', host], { timeoutMs: 12_000 });
    const [, type, key] = got.stdout.split('\n').map((l) => l.trim().split(' ')).filter((f) => keyType(f[1]) && BASE64.test(f[2]))
      .sort((a, b) => Object.keys(KEY_TYPES).indexOf(a[1]) - Object.keys(KEY_TYPES).indexOf(b[1]))[0] || [];

    // ssh-keyscan says nothing of a refused port, nor of its own -T 8 running out: how long it took tells them apart, a
    // refusal coming in milliseconds (M7).
    return { type, key, fingerprint: (type && await fingerprintOf(type, key)) || '', stderr: got.stderr || (now() - at < 7_000 ? 'Connection refused' : 'timed out'), os: /^# .*OpenSSH_for_Windows/m.test(`${ got.stdout }\n${ got.stderr }`) ? 'windows' : '' };
  }

  /**
   * A route about one machine: its fields checked, then `verb(m, where)` in the machine's turn. `known` needs the
   * machine pinned here already, and a machine this process has no file of is 422 `{ unknown: true }`, never a 404.
   */
  function about(need, verb, { known = true } = {}) {
    return (input) => {
      const { where, refusal } = asked(input, need);

      if (refusal) {
        return refusal;
      }
      if (known && !pinned(where.id)) {
        return fail(422, 'That machine has no pinned host key here: scan and pin it first.', { unknown: true });
      }

      return serial(where.id, () => {
        const m = of(where.id);

        fs.mkdirSync(file(where.id), { recursive: true, mode: 0o700 });
        fs.chmodSync(root, 0o700);
        m.where = whereOf(where.id, Object.fromEntries(Object.entries(where).filter(([k]) => k !== 'id')));

        return verb(m, input);
      });
    };
  }

  /** What a route that needs a reachable machine answers when it is not: its state, as a 409. */
  const away = (m) => fail(409, `The machine is ${ m.state || 'not connected' }.`, { state: m.state, detail: m.detail });

  return {
    /** POST /machines/key `{ id, name }`: `{ publicKey }`, the same key's line however often it is asked (M1, M2). */
    key: about([], async(m) => {
      if (!(await have(m.id, 'key'))) {
        const made = file(m.id, 'key.new');

        fs.rmSync(made, { force: true });
        fs.rmSync(`${ made }.pub`, { force: true });
        if ((await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `workbench-${ m.id }`, '-f', made])).code !== 0) {
          return fail(422, 'ssh-keygen made no key.');
        }
        fs.renameSync(`${ made }.pub`, file(m.id, 'key.pub'));
        fs.renameSync(made, file(m.id, 'key'));
        await secret.put(m.id, { key: readOr(file(m.id, 'key')) });
      }

      return { status: 200, publicKey: readOr(file(m.id, 'key.pub')).trim() };
    }, { known: false }),

    /** POST /machines/password `{ id, password }`: the pod's 0600 copy and the Secret's, and said nowhere. */
    password: (input) => {
      const { password } = input || {};

      // One line: a line break would end the askpass helper's answer early.
      return typeof password !== 'string' || !password || password.length > 4096 || /[\r\n\0]/.test(password)
        ? fail(400, 'A password is one line of up to 4096 characters.')
        : about([], async(m) => {
          writeOwn(file(m.id, 'password'), password);
          await secret.put(m.id, { password });

          return { status: 200, kept: true };
        }, { known: false })(input);
    },

    /** POST /machines/scan `{ id, host, port }`: the host key the machine offers now, `{ type, key, fingerprint }`. */
    async scan(input) {
      const { where, refusal } = asked(input, ['host', 'port']);

      if (refusal) {
        return refusal;
      }
      const {
        type, key, fingerprint, stderr, os,
      } = await offerOf(where.host, where.port);

      if (!fingerprint) {
        const { detail } = machinesFailure(stderr);

        return fail(422, `${ where.host }:${ where.port } offered no host key.`, { unreachable: true, why: detail.why });
      }

      return {
        status: 200, type, key, fingerprint, ...os && { os },
      };
    },

    /** POST /machines/pin `{ id, host, port, type, key }`: the machine's own known_hosts, which every connection checks. */
    pin: (input) => (!keyType(input?.type) || !BASE64.test(String(input?.key)) ? fail(400, 'type and key are a host key as /machines/scan answers it.') : about(['host', 'port'], async(m) => {
      const fingerprint = await fingerprintOf(input.type, input.key);

      if (!fingerprint) {
        return fail(400, 'ssh-keygen could not read that host key.');
      }
      // A new pin is a new machine as far as signing in goes: what was connected was connected to the old key.
      await stopMasters(m);
      writeOwn(file(m.id, 'known_hosts'), `wb-${ m.id } ${ input.type } ${ input.key }\n`);
      writeOwn(file(m.id, 'pinned'), fingerprint);
      for (const name of ['state.json', 'refusal.json']) {
        fs.rmSync(file(m.id, name), { force: true });
      }
      machines.delete(m.id);
      whereOf(m.id);

      return { status: 200, pinned: true };
    }, { known: false })(input)),

    /** POST /machines/check `{ id, host, port, user, signIn }`: `{ state, detail, tools }` (M5-M8). Asked by the person. */
    check: about(['host', 'port', 'user', 'signIn'], async(m) => {
      m.tries = 0;
      // Pressing Check is the one sign-in a refused machine is allowed: a new master, not a live one's word for it.
      if (refusalOf(m)) {
        m.once = true;
        const fresh = await openMaster(m).finally(() => (m.once = false));

        if (!fresh) {
          return { status: 200, state: m.state, detail: m.detail, tools: NO_TOOLS };
        }
      }
      // Two shells of the person's and three tools: longer than any other script here.
      let probe = await onMachine(m, shell(PROBE), { timeoutMs: 2 * clientMs });
      const answered = () => probe?.stdout.includes('@wb-end@');

      // No /bin/sh to answer, or Git's own on Windows, which is not what its files and programs are.
      if (probe && (!answered() || machinesSystem(probe.stdout).os === 'windows')) {
        const said = await onMachine(m, windowsCommand(WINDOWS_PROBE), { timeoutMs: 2 * clientMs });

        probe = said?.stdout.includes('@wb-end@') || !answered() ? said || probe : probe;
      }
      if (answered()) {
        const tools = machinesTools(probe.stdout);
        const system = machinesSystem(probe.stdout);

        // Kept for the terminals, which say a drop ends a shell that no tmux holds (T8).
        writeOwn(file(m.id, 'tools.json'), JSON.stringify({ ...tools, ...system }));
        // The key was taken: a password tried before it, while the machine was being added, is not kept.
        if (m.where.signIn === 'key' && fs.existsSync(file(m.id, 'password'))) {
          fs.rmSync(file(m.id, 'password'));
          await secret.drop(m.id, ['password']);
        }

        return {
          status: 200, state: 'connected', detail: {}, tools, os: system.os,
        };
      }
      // Connected, and the tools not read: a login shell that never finished, or the master going under it.
      const up = probe && live(m)[0];

      if (up && await alive(m.id, up.socket)) {
        return { status: 200, state: 'connected', detail: { said: 'The tools could not be read.' }, tools: NO_TOOLS };
      }
      up && dropped(m, up, probe.stderr);

      return { status: 200, state: m.state, detail: m.detail, tools: NO_TOOLS };
    }),

    /**
     * POST /machines/use-key `{ id, host, port, user }`: the key's line appended over the master that signed in with
     * the password, then a fresh connection with the key alone. Asked of a password machine (dev-api's useKey), so that
     * is how it signs in until the key is taken; once it is, the password's copies go, and the master that signed in
     * with it goes on (R6).
     */
    useKey: (input) => about(['host', 'port', 'user'], async(m) => {
      m.where = whereOf(m.id, { signIn: m.where.signIn || 'password' });
      if (!(await have(m.id, 'key'))) {
        return fail(409, 'The machine has no key yet.');
      }
      const line = readOr(file(m.id, 'key.pub')).trim();
      const appended = await onMachine(m, onWindows(m.id) ? windowsCommand(windowsAppendKey(line)) : shell(machinesAppendKey(line)));

      if (!appended) {
        return away(m);
      }
      if (appended.code !== 0) {
        return fail(409, `The key could not be added to authorized_keys: exit ${ appended.code }.`);
      }
      const tried = await run('ssh', [
        '-F', file(m.id, 'config'), ...NEVER, ...o(`${ KEY_SIGN_IN } ControlMaster=no ControlPath=none`), '-o', `IdentityFile=${ file(m.id, 'key') }`, '-T', `wb-${ m.id }`, 'exit 0',
      ], { timeoutMs: 10_000 });

      if (tried.code !== 0) {
        return { status: 200, accepted: false, detail: detailOf(machinesFailure(tried.stderr).detail) };
      }
      fs.rmSync(file(m.id, 'password'), { force: true });
      await secret.drop(m.id, ['password']);
      m.where = whereOf(m.id, { signIn: 'key' });

      return { status: 200, accepted: true };
    })(input),

    /** POST /machines/folder `{ id, host, port, user, signIn, folder, list }`: `{ folder }` absolute and, with `list`, `folders` in it; or 422 `{ missing: true }`. */
    folder: (input) => (typeof input?.folder !== 'string' || !input.folder || input.folder.length > 4096 || /[\x00-\x1f\x7f]/.test(input.folder)
      ? fail(400, 'folder is a path on the machine.')
      : about(['host', 'port', 'user', 'signIn'], async(m) => {
        const got = await onMachine(m, onWindows(m.id) ? windowsCommand(windowsFolder(input.folder, !!input.list)) : shell(FOLDER, [input.folder, ...input.list ? ['1'] : []]));
        const [folder, ...folders] = (got?.stdout.split('@wb-folder@')[1] || '').trim().split(/\r?\n/);

        return !got ? away(m) : folder.startsWith('/') ? { status: 200, folder, ...input.list && { folders } } : fail(422, `No folder ${ input.folder } on the machine.`, { missing: true });
      })(input)),

    /**
     * POST /machines/remove `{ id, terminals, conversations }` (M9): the recorded tmux sessions ended by their exact
     * names and `~/.workbench/<id>` deleted, when the machine can be reached, then every copy here and in the Secret.
     * authorized_keys is the person's to edit.
     */
    remove: (input) => {
      const id = String(input?.id ?? '');
      const terminals = input?.terminals ?? [];

      return !ID.test(id) || !Array.isArray(terminals) || !terminals.every((t) => tabOf(id, t)) || !Array.isArray(input.conversations ?? [])
        ? fail(400, `terminals are this machine's tmux sessions, each wb-${ id }-<tab>.`)
        : about([], async(m) => {
          const got = pinned(m.id) && m.where.host ? await onMachine(m, onWindows(m.id) ? 'exit 0' : shell(`${ KILL }rm -rf -- "$HOME/.workbench/${ m.id }"`, terminals)) : null;

          await forget(m);

          return { status: 200, removed: true, reached: got?.code === 0 };
        }, { known: false })(input);
    },

    /** POST /machines/terminal-end `{ id, session }`: one tmux session ended by its exact name. */
    terminalEnd: (input) => (!tabOf(input?.id, input?.session)
      ? fail(400, 'session is one of this machine\'s tmux sessions, wb-<id>-<tab>.')
      : about([], async(m) => ({ status: 200, ended: (await onMachine(m, onWindows(m.id) ? 'exit 0' : shell(`${ KILL }exit 0`, [input.session])))?.code === 0 }))(input)),

    /**
     * POST /machines/terminal-panes `{ id, sessions }`: `{ panes: { <session>: [commands] } }`, read over a master
     * already up with room; with none, `{}`, since this is never a reason to connect or sign in. A session with no
     * pane there is left out.
     */
    async terminalPanes({ id, sessions } = {}) {
      if (!Array.isArray(sessions) || sessions.length > 40 || !sessions.every((s) => tabOf(id, s))) {
        return fail(400, 'sessions are up to 40 of this machine\'s tmux sessions, each wb-<id>-<tab>.');
      }
      const placed = machines.has(id) && !onWindows(id) && placeOn(of(id));
      const panes = {};

      if (placed) {
        const got = await run('ssh', clientArgs(id, placed.socket, '-T', shell(PANES, sessions)), { timeoutMs: 4_000 });

        placed.release();
        for (const line of got.stdout.split('\n')) {
          const at = line.indexOf(' ');

          sessions.includes(line.slice(0, at)) && (panes[line.slice(0, at)] ||= []).push(line.slice(at + 1));
        }
      }

      return { status: 200, panes };
    },

    /** GET /machines/states: each machine's state as this process knows it now, from memory, so a read connects nothing. */
    states: () => ({
      states: Object.fromEntries([...machines.values()].filter((m) => STATES.includes(m.state)).map((m) => [m.id, {
        state: m.state, detail: m.detail, since: new Date(m.since).toISOString(), ...m.out?.size && { signedOut: [...m.out] },
      }])),
    }),

    /**
     * A CLI's sign-in on the machine, as a chat's last result there said it (C3): `signedOut` in states() names each CLI
     * that is not, until a turn of it goes through. Kept in memory: the next chat says it again.
     */
    signedIn(id, cli, yes) {
      const m = machines.get(id);

      m && (m.out ||= new Set())[yes ? 'delete' : 'add'](cli);
    },

    /**
     * A session's place on a master, for the terminals and chats (steps A2 and P1b): a master holds
     * MACHINES_TABS_PER_MASTER, and the next opens another, which signs in once more (M-P2). `{ socket, release }`.
     */
    acquire: (id) => serial(id, async() => {
      const m = of(id);

      m.where ||= whereOf(id);
      // A refused machine is the person's, and a lost one its backoff's: neither opens a master for a place.
      const placed = placeOn(m) || (!FIXES[m.state] && m.state !== 'unreachable' && (live(m).length ? await openMaster(m) : await connect(m)) && placeOn(m));

      return placed ? { status: 200, ...placed } : away(m);
    }),

    /** ssh's `{ argv, env }` for `script` with `args` over the master at `socket`, held by acquire (a chat's, A3). */
    client: (id, socket, script, args) => ({ argv: clientArgs(id, socket, '-T', shell(script, args)), env: env() }),

    /** What Workbench's own agent on a machine needs (machine-agent.mjs): any command as it is, and what the machine is. */
    command: (id, socket, command) => ({ argv: clientArgs(id, socket, '-T', command), env: env() }),
    script:  shell,
    system(id) {
      const { os = '', name = '', bash = '' } = read(id);

      return { os, name, bash };
    },
    user:        (id) => whereOf(id).user || '',
    /** Whether its sshd serves files (sftp), which ends at once with nothing asked of it. */
    servesFiles: async(id, socket) => (await run('ssh', ['-F', file(id, 'config'), ...MACHINES_CLIENT, '-S', socket, '-T', '-s', `wb-${ id }`, 'sftp'])).code === 0,

    /**
     * The upgrade /machines/terminal `{ machine, session, folder }` (step A2): `{ argv, env, tmux, release }`, ssh as a
     * client of a master with room, under `-tt`. It answers at once, as an upgrade must: with no master up, one is
     * opened in the machine's turn and this is 503, which the page asks again after (terminal-socket.mjs), as it is
     * while the machine is unreachable; a refused machine is 409 with its fix. A terminal never signs in itself.
     */
    terminal({ machine: id, session, folder = '~' } = {}) {
      if (!tabOf(id, session) || !/^[^\x00-\x1f\x7f]{1,4096}$/.test(folder)) {
        return fail(400, 'machine, session and folder are a machine of this pod\'s, its wb-<machine>-<tab> session, and a path on it.');
      }
      if (!pinned(id)) {
        return fail(422, 'That machine has no pinned host key here: scan and pin it first.', { unknown: true });
      }
      const m = of(id);

      m.where ||= whereOf(id);
      const placed = placeOn(m);
      // One never checked has nowhere to connect to yet.
      const state = m.where.signIn ? m.state : 'new';

      if (!placed) {
        if (FIXES[state]) {
          return fail(409, FIXES[state], { state, detail: m.detail });
        }
        // Not if, by its turn, the machine was refused or lost: a refusal is the person's, and a loss its backoff's.
        serial(id, () => roomy(m) || FIXES[m.state] || m.state === 'unreachable' || (live(m).length ? openMaster(m) : connect(m))).catch(() => {});

        return fail(503, m.state === 'unreachable' ? `The machine cannot be reached (${ m.detail.why || 'refused' })` : 'Connecting to the machine', { state: m.state });
      }

      return {
        status: 200,
        ...placed,
        argv:   clientArgs(id, placed.socket, '-tt', onWindows(id) ? windowsTerminal(folder, read(id).pwsh) : shell(TERMINAL, [folder, session])),
        env:    env(),
        tmux:   read(id).tmux !== false,
      };
    },

    /**
     * After a restart: each machine's last state, its masters still running kept (their tabs are still on them), and
     * one that was connected or unreachable reached again. A refusal stays as it was, for the person (R5), and one with
     * no record is not signed in to: it is on its way out (tidy).
     */
    async restore() {
      const gone = unrecorded();

      for (const id of readdir(root).filter((n) => ID.test(n) && pinned(n))) {
        serial(id, async() => {
          const m = of(id);
          let last = {};

          try {
            last = JSON.parse(readOr(file(id, 'state.json'), '{}'));
          } catch {}
          m.where = whereOf(id);
          if (STATES.includes(last.state)) {
            Object.assign(m, { state: last.state, detail: detailOf(last.detail), since: Date.parse(last.since) || now() });
          }
          for (const name of readdir(file(id)).filter((n) => /^m\d+$/.test(n)).sort()) {
            await alive(id, file(id, name)) ? adopt(m, file(id, name)) : fs.rmSync(file(id, name), { force: true });
          }
          live(m).length || !/^(connected|connecting|unreachable)$/.test(m.state) || !m.where.host || [...await gone].some((said) => said.endsWith(` ${ id }`)) || await connect(m, true);
        }).catch((e) => log(`machines: ${ id }'s restore: ${ e?.message || e }`));
      }
    },

    /**
     * Now and then: a machine with a folder here and no record is forgotten, so its key and password do not outlive it.
     * A removal of Workbench that keeps the folders leaves such a folder (V72), and so does an add that was cut short.
     * It takes two sure readings in a row for the same person, minutes apart (state-api.mjs), since a machine being
     * added has its key before its record. Its line in authorized_keys is the person's to edit, and opens nothing now.
     */
    async tidy() {
      const before = missed;

      for (const said of await unrecorded()) {
        const id = said.split(' ')[1];

        if (before.has(said)) {
          const age = ageOf(id);

          await serial(id, () => forget(of(id)));
          log(`machines: ${ id } has no record any more, so its key and password here are deleted; its folder was ${ age } old`);
        }
      }
    },
  };
}

function readdir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}
