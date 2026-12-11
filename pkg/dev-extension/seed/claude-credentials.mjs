// One person's claude login, kept in step between their pod and a Kubernetes Secret of theirs.
//
//   node /seed/claude-credentials.mjs pull    before claude starts
//   node /seed/claude-credentials.mjs push    after it has run
//   node /seed/claude-credentials.mjs sync    the daemon that keeps both in step
//   node /seed/claude-credentials.mjs place credential    where the agent credential is (rancher-credential.sh)
//
// The reason both halves exist is the same reason the harness mirrors its credential file
// between the global session and the project containers: OAuth tokens refresh, and whoever
// refreshed last has the only working one. Pull without push means every pod that did not do
// the refresh is stranded on a token that has expired; push without pull means a pod that has
// never been logged in stays that way.
//
// `sync` is what makes it happen without anyone thinking about it. claude reads its token once,
// at startup, and rotates it as it runs - and the refresh token is single use, so the moment one
// pod's claude refreshes, every other pod still holding the old one is a login waiting to fail.
// The daemon runs one per pod: it pushes this pod's token up whenever it is the newer one (a
// refresh here, or a fresh `/login` in one of its panes), and when a newer login arrives from
// somewhere else it pulls that down and restarts the conversations here onto it, so they resume
// on the live token instead of dying on the dead one. Log in once, anywhere, and every open
// conversation reconnects itself.
//
// Newest wins, on `expiresAt`, which is the only ordering these two copies have in common: file
// mtimes are per pod and a pod that merely read the file would otherwise look newer than the
// pod that refreshed it. A restart is gated on the refresh token actually differing, so a pod
// adopting a token does not then turn round and think itself behind.
//
// Only the `claudeAiOauth` block moves. Everything else in the local file belongs to the pod
// it is in, and the Secret is not a backup of it.
//
// Which Secret is dev-api's to say (multi-user phase 3, plan 2.6): GET /me/agent's `places.login`.
// Newest wins both ways, so its moving (the `agent-login` migration, and its Undo) loses neither copy.
//
// It never fails loudly. A pod with no kubectl, no rights, or no Secret yet is a pod that is
// not sharing a login, which is a thing to say on the way past rather than a reason to stop a
// terminal from opening.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MODE = process.argv[2] || 'pull';
/** Phase 2's one shared login, where a pod not told otherwise still looks. */
const OLD_PLACE = { namespace: 'dev-system', name: 'claude-credentials' };
const KEY = 'credentials.json';
const HOME = process.env.HOME || os.homedir();
const LOCAL = path.join(HOME, '.claude', '.credentials.json');
/** GET /me/agent's last answer, `{ at, pod, places }`, for when dev-api does not answer; rancher-credential.sh reads it too. */
const PLACES = path.join(path.dirname(HOME), '.agent-places');
const PLACE_MS = 60_000;
const API = process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080';
/** The pod's own account by name (plan 2.4): a pane has no KUBERNETES_SERVICE_HOST to find it by. */
const POD_KUBECONFIG = '/seed/pod-kubeconfig';

// Where the pane's loop and this daemon meet. shell.sh gives each pane an `MC_RESTART_FLAG`
// under here (named for its tmux session); touching it tells that pane's loop to reconnect the
// moment claude next stops, without waiting for a keypress. `$(dirname HOME)` is the volume both
// the home and the sessions directory sit on, so the flag outlives neither more nor less than
// they do.
const RESTART_DIR = path.join(path.dirname(HOME), '.restart');

// One daemon per pod. shell.sh fires `sync` on every pane attach; the lock is what makes the
// second and every one after it a no-op rather than a second daemon pushing against the first.
// `<pid> <version>`: phase 2's daemon wrote the pid alone, and is replaced (takeLock).
const LOCK = path.join(path.dirname(HOME), '.login-sync.lock');
const LOCK_VERSION = 3;

// How often the daemon looks. Fifteen seconds is far below a token's lifetime and far above the
// cost of two reads, so a login is adopted within a breath of arriving and nothing is busy.
const INTERVAL_MS = (Number(process.env.MC_LOGIN_SYNC_INTERVAL) || 15) * 1000;

function say(message) {
  console.log(`[credentials] ${ message }`); // eslint-disable-line no-console
}

/**
 * kubectl as this pod, never as whoever is watching it.
 *
 * A pane has a kubeconfig holding the Rancher credential of the person who opened the panel,
 * and the old place is in `dev-system`, where that person may have no rights at all. The pod's
 * ServiceAccount is named by /seed/pod-kubeconfig, or by the in-cluster config before that file.
 */
function kubectl(args) {
  return execFileSync('kubectl', args, {
    encoding: 'utf8',
    stdio:    ['ignore', 'pipe', 'pipe'],
    env:      { ...process.env, KUBECONFIG: fs.existsSync(POD_KUBECONFIG) ? POD_KUBECONFIG : '/dev/null' },
  });
}

/** A place as GET /me/agent words one, `{ namespace, name }`; null for anything else. */
export function placeOf(value) {
  const name = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

  return name.test(String(value?.namespace || '')) && name.test(String(value?.name || '')) ? { namespace: value.namespace, name: value.name } : null;
}

/**
 * With no answer ever (plan 2.3): a person's own pod's namespace; any other pod, phase 2's place. A credential's was
 * always the pod's own namespace's, as rancher-credential.sh read it before it asked.
 */
export function placeFallback(namespace, kind = 'login') {
  if (kind === 'credential') {
    return { namespace: String(namespace || '') || 'dev-agents', name: 'agent-credential' };
  }

  return /^dev-u-[a-z0-9-]+$/.test(String(namespace || '')) ? { namespace, name: 'claude-login' } : { ...OLD_PLACE };
}

/** GET /me/agent as this pod, or null. */
function askAgent() {
  try {
    return JSON.parse(execFileSync('curl', ['-s', '-f', '-m', '3', `${ API }/me/agent`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return null;
  }
}

/**
 * Where `kind` (`login` or `credential`) is: the cache under a minute old, else dev-api's answer, cached; else the cache
 * however old; else placeFallback.
 */
export function agentPlace(kind, {
  ask = askAgent, file = PLACES, namespace = quiet('cat', ['/var/run/secrets/kubernetes.io/serviceaccount/namespace']).trim(), now = Date.now(),
} = {}) {
  let cached = null;

  try {
    cached = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  if (!placeOf(cached?.places?.[kind]) || !(now - (Date.parse(cached.at) || 0) < PLACE_MS)) {
    const answer = ask();

    if (placeOf(answer?.places?.[kind])) {
      cached = { at: new Date(now).toISOString(), pod: String(answer.pod || ''), places: answer.places };
      try {
        fs.writeFileSync(`${ file }.${ process.pid }`, JSON.stringify(cached));
        fs.renameSync(`${ file }.${ process.pid }`, file);
      } catch {}
    }
  }

  return placeOf(cached?.places?.[kind]) || placeFallback(namespace, kind);
}

/** Where the login is (agentPlace). */
export function loginPlace(options) {
  return agentPlace('login', options);
}

/** A command whose absence or failure is not worth stopping for; the output, or '' either way. */
function quiet(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
}

function readLocal() {
  try {
    return JSON.parse(fs.readFileSync(LOCAL, 'utf8'));
  } catch {
    return {};
  }
}

function readRemote(place) {
  try {
    const encoded = kubectl(['-n', place.namespace, 'get', 'secret', place.name, '-o', `jsonpath={.data.${ KEY.replace('.', '\\.') }}`]).trim();

    return encoded ? JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) : {};
  } catch {
    return null;
  }
}

/** When the access token in a copy runs out, or 0 for a copy that has none. */
function expiresAt(blob) {
  return Number(blob?.claudeAiOauth?.expiresAt) || 0;
}

/** The refresh token, which changes on every login and every rotation; '' when there is none. */
function refreshToken(blob) {
  return String(blob?.claudeAiOauth?.refreshToken || '');
}

/**
 * Replace the file in one step.
 *
 * A terminal starting while this writes would otherwise be able to read half a token, and the
 * mode is set on the temporary file rather than after the rename so the file is never briefly
 * readable by anything else on the node.
 */
function writeLocal(blob) {
  fs.mkdirSync(path.dirname(LOCAL), { recursive: true });

  const tmp = path.join(path.dirname(LOCAL), `.credentials.${ process.pid }`);

  fs.writeFileSync(tmp, `${ JSON.stringify(blob, null, 2) }\n`, { mode: 0o600 });
  fs.renameSync(tmp, LOCAL);
}

/** Send this pod's token up, when it is the newer one. Returns whether it did. */
function pushUp(local, remote, place) {
  if (expiresAt(local) <= expiresAt(remote)) {
    return false;
  }

  const merged = { ...remote, claudeAiOauth: local.claudeAiOauth };
  const encoded = Buffer.from(JSON.stringify(merged)).toString('base64');

  try {
    kubectl([
      '-n', place.namespace, 'patch', 'secret', place.name, '--type=merge',
      '-p', JSON.stringify({ data: { [KEY]: encoded } }),
    ]);

    return true;
  } catch {
    return false;
  }
}

/** Whether a pid is a live process this user can signal. */
function alive(pid) {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

/**
 * Stop the claude running in a pane, having first told its loop to reconnect at once.
 *
 * The pane's shell is `claude-session.sh`, and while claude is running it is that shell's only
 * foreground child. Signalling the child ends the `claude ... ` line the loop is blocked on; the
 * loop then sees the flag this leaves and goes straight back to claude - which, because the loop
 * pulls before every start, comes up on the token just written. A pane with no claude child (one
 * sitting at the loop's prompt, or a plain shell) is left alone: it has nothing to reconnect and
 * will pull the new token itself the next time it starts claude.
 */
function reconnectPane(session) {
  const id = session.startsWith('mc-') ? session.slice(3) : session;
  const panePid = quiet('tmux', ['list-panes', '-t', session, '-F', '#{pane_pid}']).split('\n')[0]?.trim();

  if (!panePid) {
    return;
  }

  // The claude process, if this pane has one. It is a child of the pane shell, but which child
  // is not something `comm` can be trusted for: node reports its `comm` as `MainThread`, not
  // `node`, so the reliable mark is the CLI's own name somewhere in the command line (the
  // `claude` wrapper, or the node process running `.../claude-code/cli.js`). If nothing matches
  // but the pane does have children, claude is stopping it the blunt way - every direct child -
  // which is safe here: the only other child the loop ever has is its short-lived transcript
  // watcher, and a pane sitting idle at the loop's prompt has no children at all, so it is left
  // alone to pick the token up itself on its next start.
  const children = quiet('pgrep', ['-P', panePid]).split('\n').map((s) => s.trim()).filter(Boolean);

  if (!children.length) {
    return;
  }

  const named = children.filter((pid) => /claude/i.test(quiet('cat', [`/proc/${ pid }/cmdline`]).replace(/\0/g, ' ')));
  const targets = named.length ? named : children;

  try {
    fs.mkdirSync(RESTART_DIR, { recursive: true });
    fs.writeFileSync(path.join(RESTART_DIR, id), '');
  } catch {
    // No flag means the loop falls back to its keypress prompt - a worse reconnection, not a
    // broken one, so it is not worth refusing the restart over.
  }

  targets.forEach((pid) => {
    try {
      process.kill(Number(pid), 'SIGTERM');
    } catch {
      // Gone already, which is the state we wanted it in.
    }
  });
}

/** Every conversation open in this pod, reconnected onto the token just pulled. */
function reconnectAll() {
  const sessions = quiet('tmux', ['ls', '-F', '#{session_name}'])
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('mc-'));

  sessions.forEach(reconnectPane);
}

/**
 * One turn of the daemon: share up, or adopt and reconnect down.
 *
 * The two are exclusive and ordered by which copy is newer. A restart is taken only when the
 * refresh token has actually changed, not merely when `expiresAt` has - a pod that has just
 * adopted a token would otherwise reconnect its panes a second time on the next turn.
 */
export function syncOnce(place = loginPlace()) {
  const local = readLocal();
  const remote = readRemote(place);

  if (remote === null) {
    return;
  }

  if (expiresAt(local) > expiresAt(remote)) {
    if (pushUp(local, remote, place)) {
      say(`shared this pod's newer login with ${ place.namespace }/${ place.name }`);
    }

    return;
  }

  if (expiresAt(remote) > expiresAt(local) && refreshToken(remote) && refreshToken(remote) !== refreshToken(local)) {
    writeLocal({ ...local, claudeAiOauth: remote.claudeAiOauth });
    // The token is on disk, which is all a pane needs the next time it starts claude. What
    // is deliberately not done here is restarting the panes that are running.
    //
    // It used to. A conversation in the middle of something is not a thing to interrupt on
    // a timer, and this turn comes round every fifteen seconds: while a login was being
    // refreshed - a normal hour of a working day - every pane in the pod was killed and
    // started again, repeatedly, whatever it was doing. Whoever is using them decides when
    // that is worth it: Settings has a button for the shared browser, and it runs `reconnect` below.
    say('a newer login arrived; panes keep the token they started with until they are restarted');
  }
}

/** Whether a pid is phase 2's daemon, by its own command line: `node .../claude-credentials.mjs sync`. */
function syncDaemon(pid, cmdlineOf) {
  const args = String(cmdlineOf(pid) || '').split('\0');
  const at = args.findIndex((arg) => path.basename(arg) === 'claude-credentials.mjs');

  return at >= 0 && args[at + 1] === 'sync';
}

/**
 * Take the pod's single daemon slot, or bow out because another already holds it. A live holder without a version
 * is phase 2's daemon when its command line says so, which would push to the old place until the pod restarts: it is
 * stopped and replaced. Any other process with that pid holds a stale lock's number, and is left alone.
 */
export async function takeLock({
  file = LOCK, pid = process.pid, isAlive = alive, cmdlineOf = (p) => quiet('cat', [`/proc/${ p }/cmdline`]), kill = process.kill, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const mine = `${ pid } ${ LOCK_VERSION }`;

  try {
    fs.writeFileSync(file, mine, { flag: 'wx' });

    return true;
  } catch {}
  let holder = [];

  try {
    holder = fs.readFileSync(file, 'utf8').trim().split(/\s+/).map(Number);
  } catch {}
  const [held = 0, version = 0] = holder;

  if (held && held !== pid && isAlive(held)) {
    if (version) {
      return false;
    }
    if (syncDaemon(held, cmdlineOf)) {
      // A zombie nobody has reaped still answers a signal, with no command line.
      const gone = () => !isAlive(held) || !syncDaemon(held, cmdlineOf);

      try {
        kill(held, 'SIGTERM');
      } catch {}
      for (let i = 0; i < 50 && !gone(); i++) {
        await sleep(100);
      }
      if (!gone()) {
        return false;
      }
      say('stopped the login sync from before this update, which kept the old place');
    }
  }

  // A dead holder's lock, or one whose pid another process has now, is stale; take it over.
  try {
    fs.writeFileSync(file, mine);

    return true;
  } catch {
    return false;
  }
}

function releaseLock() {
  try {
    if (Number(fs.readFileSync(LOCK, 'utf8').trim().split(/\s+/)[0]) === process.pid) {
      fs.unlinkSync(LOCK);
    }
  } catch {
    // Someone else's now, or already gone: not ours to remove.
  }
}

// ── Dispatch ────────────────────────────────────────────────────────────────────────────────

// Run, not imported (by tests): by real path, as /seed is a ConfigMap of symlinks.
const invoked = (() => {
  try {
    return fs.realpathSync(process.argv[1] || '') === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

/**
 * `reconnect [id]` - what the button asks for: this pod's conversations, or one of them, put
 * back onto the token on disk. The same mechanism the daemon used to run by itself, now only
 * when somebody says so. The conversation is kept: the pane is not killed, claude inside it is,
 * and the loop that owns the pane starts it again on the same conversation.
 */
if (invoked && MODE === 'reconnect') {
  const only = process.argv[3];

  if (only) {
    reconnectPane(only.startsWith('mc-') ? only : `mc-${ only }`);
    say(`reconnected ${ only }`);
  } else {
    reconnectAll();
    say('reconnected every conversation in this pod');
  }

  process.exit(0);
}

if (invoked && MODE === 'sync') {
  if (!await takeLock()) {
    process.exit(0);
  }

  process.on('exit', releaseLock);
  ['SIGTERM', 'SIGINT', 'SIGHUP'].forEach((sig) => process.on(sig, () => process.exit(0)));

  syncOnce();
  setInterval(() => syncOnce(), INTERVAL_MS);
} else if (invoked && MODE === 'place') {
  // For rancher-credential.sh (plan 2.7): `<namespace> <name>`, by the same answer and cache as the login's.
  const place = agentPlace(process.argv[3] === 'credential' ? 'credential' : 'login');

  process.stdout.write(`${ place.namespace } ${ place.name }\n`);
} else if (invoked) {
  const place = loginPlace();
  const local = readLocal();
  const remote = readRemote(place);

  if (remote === null) {
    say(`the login's Secret ${ place.namespace }/${ place.name } is not readable from this pod, so this terminal keeps its own login`);
    process.exit(0);
  }

  if (MODE === 'push') {
    if (pushUp(local, remote, place)) {
      say(`pushed a newer token to ${ place.namespace }/${ place.name }`);
    }

    process.exit(0);
  }

  // pull
  if (expiresAt(remote) <= expiresAt(local)) {
    process.exit(0);
  }

  writeLocal({ ...local, claudeAiOauth: remote.claudeAiOauth });
  say(`pulled the login from ${ place.namespace }/${ place.name }`);
}
