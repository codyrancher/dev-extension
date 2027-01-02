/**
 * A small HTTP service in the agent pod, so the browser and dev-api can ask it things instead of
 * shelling in. It is agents-api in agents/docs/data-model/refactor-plan.md: dev-api reaches it over the
 * pod network through the `dev-agents/agents-api` Service the install step makes (agent.ts) and
 * keeps it running (dev-api/agents-api.mjs), and passes the browser's reads through to it.
 *
 * ── Why this exists ─────────────────────────────────────────────────────────────────────────
 *
 * Nothing in the Kubernetes API can say what is happening inside this pod - which panes exist,
 * what each agent is doing - so the browser found out the only way it could: `pods/exec`, one
 * WebSocket per command, a process forked in this container for each one. A page with two
 * live chats opened about eighty of those a minute, for ever, and every one of them paid for a
 * socket handshake and a fork to learn something that had not changed.
 *
 * This serves the same answers over HTTP. The browser reached it through the apiserver's
 * `pods/<name>:<port>/proxy` subresource until step A3, and reaches it through dev-api now
 * (`GET /agents-api/<route>`, a read-only pass-through of the routes the page reads), which holds
 * the token below and keeps this running. Since step A4 it also makes, names, ends and queues for
 * conversations when dev-api asks (`POST /conversations/<verb>`), which dev-api did by exec before;
 * since step A5a it types into their panes, presses their keys, starts them and writes their images,
 * which the page and dev-api did by exec (see "A conversation's pane"); since step A5b it holds
 * their terminals, which were the page's exec WebSockets (see "A conversation's terminal"); and since
 * step A5c it pushes an open chat as it changes, which the page polled `/chat` for every 1.5 seconds
 * (see "A conversation's chat, pushed").
 *
 * ── The one design decision worth arguing with ──────────────────────────────────────────────
 *
 * This does NOT reimplement what the seed scripts do, with one exception. It runs them, cached and
 * shared: a dozen tabs asking at once cost ONE run of the script, not a dozen, and what the script
 * prints is written in one place.
 *
 * The exception is what `/seed/sessions.sh` lists (session-facts.mjs). It starts some ten processes
 * for each conversation there ever was, every few seconds, and a full machine never got to its end.
 * A test holds the two to the same bytes.
 *
 * ── What it must never do ───────────────────────────────────────────────────────────────────
 *
 * Break a pane. This process shares a pod with every conversation a person is holding, so it is
 * written to fail small: it never exits on a bad request, it bounds every script it starts and
 * every byte it keeps, it serves a stale answer rather than an error when a run fails, and when
 * it cannot be sure it is healthy it exits so the supervisor can replace it. A pod with no
 * service here is not broken - the browser falls back to exec, which is what it does today.
 *
 * Node builtins only. This runs from a ConfigMap mount with no node_modules, like dev-api.
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/**
 * Bumped only when an answer's shape changes. A new route gets a new path and no bump.
 *
 * A bump tells the browser to distrust this service, and every read on the pod falls back to exec
 * until the kubelet has synced the new seed. An added route does not earn that: an older service
 * can only 404 an unknown path, and dev-api replaces it on that 404 (agentsApiDecision in
 * dev-api/agents-api.mjs). That replacement is also how a fix in this file reaches a running service.
 *
 * The version rides in every response, because an older server answering a newer browser with a
 * changed shape is the one failure that looks fine from the outside.
 */
const VERSION = 3;

/**
 * What this service does beyond VERSION. `adapter-at-birth`: a passed runtime goes only to a never-run conversation.
 * `warm`: the chat socket's command. Headers say it comma-separated; a page cannot read a socket's, so its first frame
 * and every `adapter_state` carry FEATURES (`withFeatures`).
 */
const FEATURES = ['adapter-at-birth', 'warm'];
// `machines`: the `/machines/*` routes (machine-ssh.mjs). In the header only: it is this service's, not a chat socket's,
// and dev-api asks for a machine's state only of a process that says it (dev-api/machines.mjs, statesOf).
const STATE_FEATURES = [...FEATURES, 'machines', 'machine-panes'].join(',');
const withFeatures = (value, first) => (first || value?.kind === 'adapter_state' ? { ...value, features: FEATURES } : value);

const PORT = Number(process.env.STATE_API_PORT || 8111);
const SEED = process.env.STATE_API_SEED || '/seed';

/*
 * The seed this process loaded, and the one mounted now.
 *
 * The seed is a ConfigMap mount: every update is a new timestamped directory the kubelet swaps in
 * behind `<seed>/..data`, deleting the one before. Node resolves this file to its real path, so a
 * `import('./x.mjs')` named that timestamped directory, and once one update had landed after this
 * process started, every module it had not loaded yet failed for the rest of its life - and the
 * failure was remembered. On 2026-11-15 agents-api started 55 s after a release wrote the seed,
 * before the kubelet had swapped it in; the swap then deleted the directory it was running from, and
 * typing into any pane failed with "pane-send.mjs is not in its seed" while the file was right there.
 *
 * So modules are imported from the folder mounted now, a failure is tried again after a while, and
 * every answer says which seed this process loaded and whether the mount has moved on since
 * (`X-State-Seed`): dev-api's supervisor replaces a process whose seed is stale.
 */
const SEED_DATA = `${ SEED }/..data`;

function seedNow() {
  try {
    return fs.readlinkSync(SEED_DATA);
  } catch {
    return '';
  }
}
const SEED_LOADED = seedNow();
/** A sum of the files this process started from, which dev-api compares with the seed's ConfigMap (server.mjs releaseVerifySeedSum); '' when they could not be read. */
const SEED_SUM = (() => {
  const dir = `${ SEED }/${ SEED_LOADED }`;
  const hash = crypto.createHash('sha256');

  try {
    for (const name of SEED_LOADED ? fs.readdirSync(dir).sort() : []) {
      hash.update(`${ name }\0`).update(fs.readFileSync(`${ dir }/${ name }`)).update('\0');
    }

    return SEED_LOADED ? hash.digest('hex').slice(0, 16) : '';
  } catch {
    return '';
  }
})();

/** `X-State-Seed`: the seed directory this process loaded, or `stale <loaded> <mounted>` once the mount has moved on. */
function seedHeader() {
  const mounted = seedNow();

  return SEED_LOADED && mounted && mounted !== SEED_LOADED ? `stale ${ SEED_LOADED } ${ mounted }` : (SEED_LOADED || 'unknown');
}

const SEED_IMPORT_RETRY_MS = 30_000;
const seedImports = new Map();

/**
 * A seed module, or null. From the mounted folder by its own name: node keeps every link it has followed for the life of
 * the process, so once anything was loaded, `<seed>/<name>` led to the folder an update has deleted (V49). A failure is
 * said, with `what` is missing for it, and tried again after SEED_IMPORT_RETRY_MS rather than for ever never.
 */
function seedImport(name, what = '') {
  const held = seedImports.get(name);

  if (held && (held.ok || Date.now() - held.at < SEED_IMPORT_RETRY_MS)) {
    return held.promise;
  }
  const entry = { at: Date.now(), ok: false, promise: null };

  entry.promise = import(pathToFileURL(`${ SEED }/${ seedNow() }/${ name }`).href).then((lib) => {
    entry.ok = true;

    return lib;
  }, (e) => {
    say(`${ name } could not be loaded${ what ? `, so ${ what }` : '' }: ${ e?.message || e }; trying again in ${ SEED_IMPORT_RETRY_MS / 1000 }s`);

    return null;
  });
  seedImports.set(name, entry);

  return entry.promise;
}
/*
 * The token is minted in the pod, not shipped in the seed.
 *
 * A token in the ConfigMap would travel in the extension bundle, which makes it a secret every
 * holder of the bundle knows - and it would change the seed's fingerprint, so `ensureAgent`
 * would rewrite the ConfigMap on every page load. The supervisor generates one into the run
 * directory instead, and the browser is told it by the same exec that starts the service. It
 * lives and dies with the pod, which is the right lifetime for it.
 */
const TOKEN_FILE = process.env.STATE_API_TOKEN_FILE || '/tmp/.state-api/token';

/** How long an answer is served before it is read again. */
const FRESH_MS = 2_500;
/** How long a stale answer may still be served when the reader behind it is failing. */
const STALE_FLOOR_MS = 120_000;
/**
 * A cached read that has not finished by here is killed. Long, because nobody waits on it (WAIT_MS) and there is one at a
 * time: killed at 20 s on a full machine, a run of 41 s was begun again for ever and never answered (2026-12-27).
 */
const RUN_TIMEOUT_MS = 60_000;
/** A single script's output is bounded: this pod has conversations in it worth more than a read. */
const MAX_OUTPUT = 4 * 1024 * 1024;
/** A request that cannot be answered by here gives up rather than holding a connection open. */
const REQUEST_TIMEOUT_MS = 25_000;
/** No answer at all for this long means something is wrong with this process, not with a script. */
const WATCHDOG_MS = 5 * 60_000;
/**
 * The longest a route waits before answering with what it has.
 *
 * Under the browser's READ_TIMEOUT_MS on purpose. A read that runs out that clock opens the circuit
 * and sends every read on the pod to exec for a minute, where an answer of "nothing yet" costs
 * one exec for that one read.
 */
const WAIT_MS = Number(process.env.STATE_API_WAIT_MS) || 8_000;
/** How long a terminal stopped for its chat has to end, with its agent, before the chat says that it did not. */
const TERMINAL_STOP_MS = Number(process.env.STATE_API_TERMINAL_STOP_MS) || 10_000;
/**
 * How old an answer can be before a request waits for a newer one.
 *
 * Under the browser's MAX_AGE_MS, which refuses older answers and execs instead. See `settled`.
 */
const AGED_MS = Number(process.env.STATE_API_AGED_MS) || 55_000;
/** `claude --help` changes when claude is upgraded, and takes seconds to ask. */
const HELP_FRESH_MS = 10 * 60_000;
/** Where the agent pod sees the workspaces' trees. A downstream's is an sshfs mount, which can hang. */
const WORKSPACES = process.env.STATE_API_WORKSPACES || '/workspaces';
/** How this process tells a mount from a directory without touching either. */
const MOUNT_TABLE = process.env.STATE_API_MOUNT_TABLE || '/proc/self/mountinfo';
/** A ready stamp is a few hundred bytes, so anything past this is not one. */
const READY_MAX_BYTES = 2048;
/** Longer than a local read ever takes and well under the browser's READ_TIMEOUT_MS. */
const READY_WAIT_MS = 3_000;
/** Reads a stuck disk may hold at once, of the four threads the file system calls share. */
const READY_READS_MAX = 2;
/**
 * What provisioning writes and a pane cannot do without, so what a stamp is no use without.
 *
 * Each is put back by the steps a page skips on a match. The gh and jq links are not here: they are
 * links, and ensureTools only mends the `.home/.local/bin` one when `bin/` is wrong too, so asking
 * after it could only make a workspace provision on every load without repairing anything.
 *
 * An entry that is a list is met by any one of it. Git's credentials are the one such: a workspace
 * made before step B3 of the data-model refactor has `.git-credentials`, and one made since has the
 * helper that asks external-services-api instead (`bin/git-credential-dev`) and never the file. So an
 * existing workspace is judged exactly as before, and a new one is not taken for unprovisioned.
 */
const READY_NEEDS = ['.env', 'bin/dev-shell', ['.git-credentials', 'bin/git-credential-dev'], '.kube/config'];

const startedAt = Date.now();

/* ── Saying so ──────────────────────────────────────────────────────────────────────────────
 *
 * To stderr, which the supervisor appends to a capped file. Never to a growing buffer in here:
 * a log nobody reads is still memory in a pod somebody is working in.
 */
function say(message) {
  try {
    process.stderr.write(`[state-api] ${ new Date().toISOString() } ${ message }\n`);
  } catch { /* a closed stderr is not a reason to stop serving */ }
}

/*
 * A write stderr refuses (its pipe's reader gone, or a full disk under the log file) fails as an
 * 'error' event, which the try above never sees. Unheard, it would reach the uncaught handler
 * below, whose say() fails the same way, and the two would feed each other at a whole core
 * (2026-12-19: test agents-api orphaned by a killed run spun at 97% for 27 hours). Node puts
 * stderr back after every error, so each later say() costs one failed write and no more.
 */
process.stderr.on('error', () => {});

/* ── Who may ask ─────────────────────────────────────────────────────────────────────────────
 *
 * A pod IP is reachable from anywhere in the cluster, and what this serves - titles, what each
 * agent is doing - belongs to the person whose pod it is. Reaching this *through the apiserver*
 * needs `pods/proxy`, the same gate as the exec it replaces; reaching the pod IP directly needs
 * only to be in the cluster, and that is what the token is for.
 *
 * Compared in constant time, and a missing token file means nothing is served rather than
 * everything: a service that fails open is worse than one that fails.
 */
let token = '';

function readToken() {
  try {
    token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    token = '';
  }

  return token;
}

function allowed(req) {
  const want = token || readToken();

  if (!want) {
    return false;
  }

  const got = String(req.headers['x-state-token'] || '');
  const a = Buffer.from(got);
  const b = Buffer.from(want);

  // timingSafeEqual throws on a length mismatch, which is itself the answer.
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ── Running a seed script, once, however many are asking ────────────────────────────────────
 *
 * The whole point of this service. `reading` holds the promise of a run already in flight, so
 * ten tabs that all want the states at the same moment wait on one child process rather than
 * forking ten.
 */
const cache = new Map();

function entry(key) {
  let held = cache.get(key);

  if (!held) {
    // `from` is when the run that produced `text` began, `readingFrom` when the one going did.
    held = {
      key, text: '', at: 0, from: 0, failedSince: 0, error: '', reading: null, readingFrom: 0,
    };
    cache.set(key, held);
  }

  return held;
}

/**
 * One script, bounded in time and in bytes.
 *
 * Resolves rather than rejects for a non-zero exit, the way the browser's own exec helper does:
 * an exit code is a fact about the script, not a failure of this service. Rejects only when the
 * child could not be run or had to be killed. `input`, when there is one, is the script's stdin:
 * a message to queue is too long for an argument and is no business of a command line.
 */
/**
 * A command as an error names it: whole when it is short, and by its program and length when it is
 * a script carried inline. asPane's commands are a base64 script, and an error that quoted one was
 * a screenful of base64 in front of the few words that said what went wrong.
 */
function commandName(argv) {
  const text = argv.join(' ');

  return text.length <= 160 ? text : `${ argv[0] } (a ${ text.length }-character script)`;
}

/** An error whose `reason` says what went wrong without the command: what a reader that knows which command it ran shows. */
function runFailure(argv, reason) {
  return Object.assign(new Error(`${ commandName(argv) } ${ reason }`), { reason });
}

function runScript(argv, timeoutMs = RUN_TIMEOUT_MS, input = undefined) {
  return new Promise((resolve, reject) => {
    let child;

    try {
      child = spawn(argv[0], argv.slice(1), { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    } catch (e) {
      reject(new Error(`could not start ${ commandName(argv) }: ${ e?.message || e }`));

      return;
    }
    if (input !== undefined) {
      // A script that exits before reading all of it closes the pipe; its exit code says why.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }

    let out = '';
    let err = '';
    let capped = false;
    let done = false;

    const finish = (fn, value) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      fn(value);
    };

    /*
     * Killed, not abandoned. A child left running after its caller gave up is a fork this
     * service is still paying for, and under a wedged tmux they would pile up one per tick.
     * SIGKILL after a grace period, because the thing most likely to hang here is a shell
     * waiting on a tmux server that is not answering, and that ignores a polite signal.
     */
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch { /* already gone */ }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch { /* already gone */ }
      }, 2_000).unref?.();
      finish(reject, runFailure(argv, `did not finish in ${ Math.round(timeoutMs / 1000) } s`));
    }, timeoutMs);

    const take = (chunk, into) => {
      if (into === 'out') {
        if (out.length + chunk.length > MAX_OUTPUT) {
          capped = true;
          out = out.slice(0, MAX_OUTPUT);
          try {
            child.kill('SIGKILL');
          } catch { /* already gone */ }

          return;
        }
        out += chunk;
      } else if (err.length < 64 * 1024) {
        err += chunk;
      }
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => take(c, 'out'));
    child.stderr.on('data', (c) => take(c, 'err'));
    child.on('error', (e) => finish(reject, new Error(`${ argv[0] }: ${ e?.message || e }`)));
    child.on('close', (code) => {
      if (capped) {
        finish(reject, runFailure(argv, `wrote more than ${ MAX_OUTPUT / 1024 / 1024 } MiB`));

        return;
      }
      finish(resolve, { out, err, code: code ?? -1 });
    });
  });
}

/**
 * The cached text of one script, read again only when it is old.
 *
 * A failed read does not clear what is there. The browser asking "what is each agent doing"
 * would rather have an answer from eight seconds ago than an error, and the age travels with it
 * so a caller that cares can tell. Only after `STALE_FLOOR_MS` of unbroken failure does this
 * give up and report the error, because by then the answer is not worth having.
 */
async function cached(key, argv, freshMs = FRESH_MS) {
  const held = entry(key);
  const now = Date.now();

  // `at`, not `text`: a script that succeeded with nothing to say has answered.
  if (held.at && now - held.at < freshMs) {
    return held;
  }

  /*
   * An answer in hand is returned now; the refresh happens behind it.
   *
   * Waiting for the read was costing the caller the whole of `RUN_TIMEOUT_MS` whenever the
   * script was wedged - and the script being wedged is precisely when a tmux server is not
   * answering, which is precisely when every tab is asking. Twenty seconds of held connections
   * to learn something that was already on the shelf, twenty seconds late.
   *
   * So: a caller waits only when there is nothing at all to give it. Otherwise it gets the last
   * good answer with its age attached - the browser can see for itself how old it is - and the
   * read it triggered lands for whoever asks next.
   */
  const refresh = () => {
    if (!held.reading) {
      held.readingFrom = Date.now();
      held.reading = read();
    }

    return held.reading;
  };

  if (held.at) {
    refresh().catch(() => {});

    return held;
  }
  if (held.reading) {
    await held.reading.catch(() => {});

    return held;
  }
  async function read() {
    try {
      const { out, err, code } = await listedHere(argv) || await runScript(argv);

      /*
       * A non-zero exit is a failure, not an answer.
       *
       * `runScript` resolves on a non-zero exit deliberately - an exit code is a fact about the
       * script - but that made this overwrite good cached text with the empty stdout of a
       * script that had just failed. A caller then saw `ok:false` with nothing in it, having
       * been one tick away from a perfectly good answer that was thrown out to store the
       * failure. Zero exit with no output is different and is kept: a pod with no conversations
       * really does have nothing to say.
       */
      if (code !== 0) {
        throw new Error(`exit ${ code }${ err ? `: ${ err.trim().split('\n')[0].slice(0, 200) }` : '' }`);
      }
      held.text = out;
      held.at = Date.now();
      held.from = held.readingFrom;
      held.error = '';
      held.failedSince = 0;
    } catch (e) {
      const message = String(e?.message || e);

      held.failedSince = held.failedSince || Date.now();
      // Said once per spell rather than once per tick: a tmux that has been wedged for ten
      // minutes should not be ten minutes of identical lines in the log.
      if (message !== held.error) {
        held.error = message;
        say(`${ key }: ${ message }`);
      }
    } finally {
      held.reading = null;
    }
  }

  await refresh().catch(() => {});

  return held;
}

let sessionLists = null;

/** What `sessions.sh` lists, read by this process (session-facts.mjs); null for the script to say: another verb, or a seed without the module. */
async function listedHere([, script, ...args]) {
  if (script !== `${ SEED }/sessions.sh`) {
    return null;
  }
  const [lib, reads] = await Promise.all([seedImport('session-facts.mjs', 'sessions.sh lists the conversations'), conversationReads()]);

  sessionLists = sessionLists || (lib && reads && lib.sessionFacts({
    root: AGENT_ROOT,
    async tmux(format) {
      const { out, err, code } = await runScript(asPaneUser(['tmux', 'list-sessions', '-F', format]));

      // No server, or no tmux yet, is an answer: nothing runs. Any other failure is not, or every chat would read as ended.
      if (code !== 0 && code !== 127 && !/no server running|\((?:No such file or directory|Connection refused)\)/.test(err)) {
        throw new Error(`tmux list-sessions: ${ err.trim().split('\n')[0] || `exit ${ code }` }`);
      }

      return code === 0 ? out : '';
    },
    async who(id) {
      const [manual, prompted, pane, transcript, launch, adapter] = await Promise.all([
        `${ SESSIONS_DIR }/${ id }/.title`, `${ SESSIONS_DIR }/${ id }/.prompt-title`, `${ PANES_DIR }/${ id }`, `${ SESSIONS_DIR }/${ id }.id`, `${ SESSIONS_DIR }/${ id }.launch`, `${ SESSIONS_DIR }/${ id }.adapter`,
      ].map(readSmall));
      const ai = reads.cleanTitle(manual) ? '' : await aiTitleOf(reads, `${ PROJECTS_DIR }/${ `${ AGENT_ROOT }/conversations`.replace(/\//g, '-') }/${ transcript.trim() }.jsonl`, Date.now() + WAIT_MS);
      const launchCli = String(launch || '').split('\n')[0].replace(/[^a-z]/g, '').slice(0, 16);
      const adapterName = String(adapter || '').split('\n')[0].replace(/[^a-z-]/g, '');
      const cli = reads.cliOf(pane) || (launchCli === 'claude' || launchCli === 'agy' ? launchCli : '') || (adapterName === 'acp' ? 'agy' : adapterName === 'stream-json' ? 'claude' : '');

      return { title: reads.titleOf(id, manual, ai || prompted), cli };
    },
  }));
  const out = await sessionLists?.(...args);

  return typeof out === 'string' ? { out, err: '', code: 0 } : null;
}

/** Wait for a promise, but not past `ms`. A slow script keeps running for whoever asks next. */
function within(promise, ms) {
  let timer;

  return Promise.race([
    Promise.resolve(promise).catch(() => {}),
    new Promise((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * A cached answer for somebody asking once, rather than a stream that will hear about it later.
 *
 * `cached` hands back what it holds and refreshes behind it, which is right for a page asking
 * every few seconds. It was wrong for a key nobody had asked about for a minute: the answer came
 * back over a minute old, the browser refused it for its age, and so every first read of a page
 * load was an exec. Measured with this file running: a read after 62s idle answered `age:62004`,
 * and a read half a second later answered `age:502`.
 *
 * So a request finding an old answer waits for the refresh it just started. A script already known
 * to be failing is not waited for, and neither is anything past `waitMs`: that is the wedged case
 * `cached` was written for, and the old answer goes out with its age so the browser can use exec.
 *
 * The stream does not use this. It says nothing about age and its ticks must not stack up.
 */
async function settled(key, argv, { oldMs = AGED_MS, freshMs = FRESH_MS, waitMs = WAIT_MS } = {}) {
  const held = entry(key);
  const deadline = Date.now() + waitMs;

  await within(cached(key, argv, freshMs), waitMs);

  if (held.at && Date.now() - held.at > oldMs && !held.failedSince && held.reading) {
    await within(held.reading, Math.max(0, deadline - Date.now()));
  }

  return held;
}

/**
 * An answer from a run that began at or after `after`, for a caller that knows the files have just
 * changed: dev-api's doorbell, which the hook rings right after writing its state file.
 *
 * A run already going when the change landed may have read the files before it, so that one is
 * waited out and another started; one that began after `after` is shared, however many ask. Past
 * `waitMs` the newest answer there is goes out, with its `at` saying how old it is.
 */
async function since(key, argv, after, waitMs = WAIT_MS) {
  const held = entry(key);
  const deadline = Date.now() + waitMs;
  const left = () => Math.max(0, deadline - Date.now());

  if (held.reading && held.readingFrom < after) {
    await within(held.reading, left());
  }
  if (held.from < after && left() > 0) {
    // Counting nothing as fresh, `cached` starts a run unless one is going - which by now began after `after`.
    await within(cached(key, argv, 0), left());
    await within(held.reading, left());
  }

  return held;
}

/** What a cached answer looks like on the wire, age and all. */
function body(held, extra = {}) {
  const now = Date.now();
  const age = held.at ? now - held.at : -1;
  const broken = held.failedSince && now - held.failedSince > STALE_FLOOR_MS;

  return {
    version: VERSION,
    // `at`, not `text`: an empty answer is an answer, and refusing it sent it to exec on every ask.
    ok:      held.at > 0 && !broken,
    text:    broken ? '' : held.text,
    age,
    stale:   !!held.error,
    error:   broken ? held.error : '',
    ...extra,
  };
}

/* ── The routes ─────────────────────────────────────────────────────────────────────────────
 *
 * Reads, and since step A4 the writes that make and end a conversation too.
 *
 * This file used to answer only reads, on the grounds that a write through exec had an exit code
 * and an audit trail and that a bug here could then cost nobody a conversation. The owner's
 * partition (agents/docs/data-model/refactor-plan.md) settled it the other way: agents-api owns
 * everything in the agent pod, writes included, and everything else reaches the pod through it
 * over HTTP. What made exec safe is kept rather than given up. A write runs the same seed script
 * the exec ran, as the same user, so it does exactly what it did; its exit code and the first line
 * of what it said on stderr come back as the HTTP status and the error, so a failure is as
 * legible as it was; and a write that could hurt a conversation - two at once for one id - is
 * made impossible here rather than left to luck (`oneWriter`). The writes are POSTs on paths of
 * their own (`WRITES`, below the reads): a service older than them answers a POST with 405 and
 * dev-api replaces it, as it does one that 404s a read it lacks.
 */
/**
 * A project name safe to hand a shell script.
 *
 * The one place a caller's input reaches an argv here, so it is the one place that has to say
 * what it accepts. The ids this serves are `p-<workspace>-<n>` and `agent-<n>`, so letters,
 * digits, dash and underscore is the whole alphabet - and anything else is refused rather than
 * quoted, because refusing is checkable and quoting is a thing to get wrong once.
 */
const SAFE_NAME = /^[A-Za-z0-9_-]{1,120}$/;
// A machine workspace's conversations, as sessions.sh lists them (`list machine:<name>`): the one other form taken.
const MACHINE_LIST = /^machine:[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/;

/**
 * A chat's read, run here instead of by a WebSocket from the browser.
 *
 * This is the one that mattered: a live conversation polls every 1.5 seconds, so two of them
 * opened about eighty exec sockets a minute, each one a process forked in this container to
 * learn something that usually had not changed.
 *
 * Not cached and not coalesced, unlike everything else here. The other reads answer the same
 * question for every tab; this one is "what is in MY conversation since MY offset", so two
 * callers almost never want the same bytes and holding an answer would only serve a stale one.
 * What is saved is the socket and the fork-per-tick, which is what was costing.
 *
 * Every argument is checked before it reaches a shell. They are all scalars by design - an id,
 * two offsets, a nonce, a directory name, a CLI name - so checking them is a matter of saying
 * what each may contain, which is a thing that can be read and verified. Nothing a caller sends
 * becomes a command.
 *
 * Since step A5c an open chat is pushed instead (`/conversations/chat`, "A conversation's chat,
 * pushed" below), and this is the read a page falls back on when it cannot have the push: a
 * dev-api or a service from before it, mid-rollout, or a pod already following its most chats.
 */
/** A workspace checkout: `/workspaces/<name>/dashboard` and nothing with a way out of it. */
const WORKDIR = /^\/workspaces\/[A-Za-z0-9_.-]{1,120}\/[A-Za-z0-9_.-]{1,60}$/;

const PANE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const NONCE = /^[a-z0-9]{4,64}$/;
const PROJ_KEY = /^[A-Za-z0-9_.-]{1,200}$/;
const HOME_DIR = /^\/[A-Za-z0-9_./-]{1,200}$/;
const CLIS = ['claude', 'agy'];
/** A transcript. Only .jsonl, since this is a path a caller names and the answer is its contents. */
const TRANSCRIPT = /^\/[A-Za-z0-9_./-]{1,400}\.jsonl$/;

/** An answer of "nothing": the browser takes it as a reason to use exec. */
function refused(error) {
  return {
    version: VERSION, ok: false, text: '', age: -1, stale: false, error,
  };
}

/** A pane's home from a request, or '' when it is not one. */
function homeOf(url) {
  const home = url.searchParams.get('home') || '';

  // `..` separately from the pattern: a path of only safe characters can still walk upwards.
  return HOME_DIR.test(home) && !home.includes('..') ? home : '';
}

/**
 * How to run a script as the pane's own user, with the pane's home.
 *
 * Everything a pane touches belongs to uid 1000, and claude refuses to run as root, so a read done
 * as root here would be a read of files written by somebody else. The script goes in base64 so
 * nothing in it is ever quoted for a shell twice, and from a file named so that two requests in
 * one millisecond cannot share it. The script's exit code is kept.
 */
function asPane(home, script) {
  const wrapped = `export HOME=${ home }; export PATH=$HOME/.local/bin:$PATH; ${ script }`;
  const b64 = Buffer.from(wrapped, 'utf8').toString('base64');
  const path = `/tmp/.chat-api-${ process.pid }-${ crypto.randomBytes(6).toString('hex') }.sh`;

  return ['/bin/sh', '-c', `echo ${ b64 } | base64 -d > ${ path } && chmod 755 ${ path } && if [ "$(id -u)" = 0 ]; then su node -s /bin/bash -c "/bin/bash ${ path }" 2>&1; else /bin/bash ${ path } 2>&1; fi; rc=$?; rm -f ${ path }; exit $rc`];
}

/** One run with no caching, for a read that has to see what just changed. Never throws. */
async function runOnce(argv, timeoutMs = WAIT_MS) {
  try {
    const { out, code } = await runScript(argv, timeoutMs);

    if (code !== 0) {
      return refused(`exit ${ code }`);
    }

    return {
      version: VERSION, ok: true, text: out, age: 0, stale: false, error: '',
    };
  } catch (e) {
    return refused(String(e?.message || e));
  }
}

/*
 * `chat-read.mjs` is loaded when it is first wanted, not at the top of this file.
 *
 * It is the same module the browser imports - gen-seed.mjs copies it in beside this one, so
 * there is one definition of the read and not two that drift. But a top-level import makes the
 * whole service hostage to it: a seed without that file, for any reason, and this process
 * cannot start at all, so `list` and `states` go down with a route that has nothing to do with
 * them. Measured, not guessed: the service crash-looped and every read fell back to exec.
 *
 * Loaded once and remembered, including the failure, so a seed that cannot serve chat says so
 * immediately on every later request rather than retrying an import that will not work.
 */
async function chatReader() {
  return (await seedImport('chat-read.mjs', '/chat is not served'))?.chatReadScript || null;
}

/*
 * The subagents beside a claude conversation, as rows (subagents.mjs), sent with each chat read in a
 * block of their own before the pane's: the page draws its chip, live strip and panel from them.
 * One follower for the process, which keeps each file's offset, so a read reads what was appended
 * since the last and not 24 transcripts again. A seed without the module sends reads as they were.
 */
let subagentFollower = null;
const SUBAGENT_TOTALS = `${ os.tmpdir() }/agents-api-subagent-totals.json`;
const subagentIo = {
  stat: async(path) => fs.promises.stat(path).then((st) => ({ size: st.size, mtimeMs: st.mtimeMs }), () => null),
  read: async(path, from, length) => {
    const fh = await fs.promises.open(path, 'r');

    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, from);

      return buf.subarray(0, bytesRead).toString('utf8');
    } finally {
      await fh.close();
    }
  },
  list: (dir) => fs.promises.readdir(dir),
  // What a backfill of a subagent's history counted, kept across this process being replaced, so a
  // transcript's history is read once (subagents.mjs, subagentReader).
  load: async() => JSON.parse(await fs.promises.readFile(SUBAGENT_TOTALS, 'utf8')),
  save: async(kept) => {
    await fs.promises.writeFile(`${ SUBAGENT_TOTALS }.tmp`, JSON.stringify(kept));
    await fs.promises.rename(`${ SUBAGENT_TOTALS }.tmp`, SUBAGENT_TOTALS);
  },
};

async function withSubagents(text, nonce, cli) {
  if (typeof text !== 'string') {
    return text;
  }
  const lib = await seedImport('subagents.mjs', 'subagent rows are not sent');
  const file = new RegExp(`@@FILE-${ nonce }(.*)`).exec(text)?.[1]?.trim() || '';
  const pane = text.indexOf(`@@PANE-${ nonce }\n`);

  if (!lib?.subagentReader || !file || pane < 0) {
    return text;
  }
  if (!subagentFollower) {
    // agy's per-step estimate, the same one its conversation's cost is made of.
    const costs = await seedImport('agent-conversations.mjs', 'agy subagents are not priced');

    subagentFollower = lib.subagentReader(subagentIo, { agyCost: costs?.agyStepCostUsd || (() => 0) });
  }
  try {
    const rows = await subagentFollower.rows(file, { cli: cli === 'agy' ? 'agy' : 'claude' });
    const block = JSON.stringify({ rows: rows.map(lib.wireRow), turnAt: subagentFollower.turnAt(file) });

    return `${ text.slice(0, pane) }@@SUBAGENTS-${ nonce }\n${ block }\n@@ENDSUBAGENTS-${ nonce }\n${ text.slice(pane) }`;
  } catch {
    return text;
  }
}

/** The same lazy, remembered import for the two reads that moved off exec. See chatReader. */
function agentReads() {
  return seedImport('agent-reads.mjs', '/queued and /report are not served');
}

function chatArgs(url) {
  const id = url.searchParams.get('id') || '';
  const sub = url.searchParams.get('sub') || '';
  const nonce = url.searchParams.get('n') || '';
  const projKey = url.searchParams.get('proj') || '';
  const home = url.searchParams.get('home') || '';
  const cli = url.searchParams.get('cli') || 'claude';
  const off = Number(url.searchParams.get('off') || 0);
  const soff = Number(url.searchParams.get('soff') || 0);

  if (!PANE_ID.test(id)) {
    return { bad: 'id' };
  }
  if (sub && !PANE_ID.test(sub)) {
    return { bad: 'sub' };
  }
  if (!NONCE.test(nonce)) {
    return { bad: 'n' };
  }
  if (!PROJ_KEY.test(projKey)) {
    return { bad: 'proj' };
  }
  // `..` separately from the pattern: a path of only safe characters can still walk upwards.
  if (!HOME_DIR.test(home) || home.includes('..')) {
    return { bad: 'home' };
  }
  if (!CLIS.includes(cli)) {
    return { bad: 'cli' };
  }
  if (!Number.isInteger(off) || off < 0 || !Number.isInteger(soff) || soff < 0) {
    return { bad: 'off' };
  }

  return {
    id, off, sub, soff, nonce, projKey, cli, home,
  };
}

/* ── Every conversation and what it is doing ─────────────────────────────────────────────────
 *
 * `/conversations` is the one place each conversation's state is computed: the facts the same
 * `sessions.sh states-all` run reports (shared with `/states`, one cached run however many ask),
 * put through agent-activity.mjs, the rules nothing else runs: dev-api folds these states into its
 * document and the browser draws from that. Before this there were two pipelines over those facts
 * and three or four copies of the rules, which drifted.
 *
 * Who each conversation is - its directory, its birth, its title and its CLI - is read here rather
 * than by a script, because a script would fork several times per conversation per read and these
 * are a stat and two small files each. Read as root, so nothing is followed: a pane can write into
 * its own session directory, and a link there must not become a way to read a file it cannot.
 */

/** The agent pod's own volume: the conversations' directories, their pane records and the panes' home. */
const AGENT_ROOT = process.env.STATE_API_AGENT_ROOT || '/workspace';
const SESSIONS_DIR = `${ AGENT_ROOT }/sessions`;
const PANES_DIR = `${ AGENT_ROOT }/.panes`;
const QUEUE_DIR = `${ AGENT_ROOT }/.queue`;
/** Where claude keeps every transcript, and the only place a title is read out of one. */
const PROJECTS_DIR = `${ AGENT_ROOT }/.home/.claude/projects`;
const AGY_BRAIN_DIR = `${ AGENT_ROOT }/.home/.gemini/antigravity-cli/brain`;
/** Where this container's first process says when the container started. */
const PROC = process.env.STATE_API_PROC || '/proc';
/**
 * How much of a transcript is searched for its title the first time it is seen: back from the end
 * this far, then the head, where a conversation that was named once is named. After that, only what
 * it grew by. The same stretches give its last `cost-state` line, which the search back goes on for
 * until it has both: the CLI writes that line only when it flushes the session.
 */
const TITLE_SCAN_MAX = 4 * 1024 * 1024;
const TITLE_HEAD = 1024 * 1024;
const TITLE_CHUNK = 256 * 1024;
/** Longer than any title line, so one cut by a chunk's edge is whole in the next. */
const TITLE_OVERLAP = 8 * 1024;
/** Transcripts searched at once, behind the listing: two of the four threads the file system calls share. */
const TITLE_SCANS = 2;
/** How long a listing waits for titles; a search still going lands in the next one. */
const TITLE_WAIT_MS = 1_500;
/** Conversations read at once, so a listing does not hold every thread the file system calls share. */
const IDENTITY_READS = 8;
const SMALL_FILE_MAX = 4096;

/** The same lazy, remembered import as chatReader: a seed without it costs this route and no other. */
function conversationReads() {
  return seedImport('agent-conversations.mjs', '/conversations is not served');
}

/**
 * When this container started, in ms, or 0 when it cannot be told.
 *
 * What the rules need to tell "this pane is gone" from "there is no tmux server yet", and the
 * same moment dev-api reads off the container's status: PID 1's start, in clock ticks after boot.
 * Read once, since this process cannot outlive its container.
 */
let containerStarted;
function containerStartedMs() {
  if (containerStarted === undefined) {
    try {
      const stat = fs.readFileSync(`${ PROC }/1/stat`, 'utf8');
      // After the command name, which may hold spaces and parentheses: field 3 onwards.
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
      const btime = Number(/^btime (\d+)$/m.exec(fs.readFileSync(`${ PROC }/stat`, 'utf8'))?.[1]);

      containerStarted = Number.isFinite(ticks) && btime > 0 ? Math.round((btime + (ticks / 100)) * 1000) : 0;
    } catch {
      containerStarted = 0;
    }
  }

  return containerStarted;
}

/** What readSmall read, by path, until the file moves: a listing asks for a few hundred of them every few seconds. */
const smallHeld = new Map();

/** A small plain file's text, or '' for anything else: a link, a second name for a file, a FIFO, too big. */
async function readSmall(file) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let handle;

  try {
    const now = await fs.promises.lstat(file);
    const key = [now.ino, now.size, now.mtimeMs, now.ctimeMs].join();

    if (smallHeld.get(file)?.key === key) {
      return smallHeld.get(file).text;
    }
    handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = await handle.stat();

    if (!stat.isFile() || stat.nlink !== 1 || stat.size > SMALL_FILE_MAX) {
      return '';
    }
    const text = await handle.readFile('utf8');

    if (smallHeld.size > 5000) {
      smallHeld.clear();
    }
    smallHeld.set(file, { key, text });

    return text;
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * When a conversation's directory was made, which is what tells a reused id from the one before it.
 *
 * The birth time where the file system keeps one. Where it does not, the earliest time this process
 * saw on that directory, kept for as long as it is the same directory (inode): its ctime moves when
 * a title is written into it, so read afresh it would make a rename look like a new conversation.
 */
const bornSeen = new Map();

function bornOf(id, stat) {
  if (stat.birthtimeMs > 0) {
    return new Date(Math.round(stat.birthtimeMs)).toISOString();
  }

  const seen = bornSeen.get(id);

  if (seen?.ino === stat.ino) {
    return seen.born;
  }
  const born = new Date(Math.round(Math.min(stat.ctimeMs, stat.mtimeMs))).toISOString();

  bornSeen.set(id, { ino: stat.ino, born });

  return born;
}

async function readRange(handle, start, end) {
  const room = Buffer.alloc(Math.max(0, end - start));
  const { bytesRead } = await handle.read(room, 0, room.length, start);

  return room.toString('utf8', 0, bytesRead);
}

/**
 * The title claude last gave the conversation on this transcript, read once and then only as it grows.
 *
 * sessions.sh greps the whole transcript on every `list`, which is megabytes per conversation per
 * read. This searches backwards from the end the first time (the last title wins, so the first one
 * found is it), and afterwards reads only what was appended. The searches run behind the listing,
 * a couple at a time: the first listing after a start would otherwise read every transcript in
 * the pod before answering. A transcript is named by the hook's state file, which its pane writes,
 * so it has to resolve to a plain file inside claude's projects.
 */
const titleScans = new Map();
const titleQueue = { running: 0, waiting: [] };
let projectsReal = '';

function titleSlot() {
  if (titleQueue.running < TITLE_SCANS) {
    titleQueue.running++;

    return Promise.resolve();
  }

  return new Promise((resolve) => titleQueue.waiting.push(resolve));
}

function titleSlotDone() {
  const next = titleQueue.waiting.shift();

  if (next) {
    next();
  } else {
    titleQueue.running--;
  }
}

async function scanTitle(lib, file, held) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let handle;

  await titleSlot();
  try {
    projectsReal = projectsReal || await fs.promises.realpath(PROJECTS_DIR);
    if (!(await fs.promises.realpath(file)).startsWith(`${ projectsReal }/`)) {
      return;
    }
    handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = await handle.stat();

    if (!stat.isFile()) {
      return;
    }
    if (held.ino !== stat.ino || stat.size < held.size) {
      Object.assign(held, {
        ino: stat.ino, size: 0, title: '', cost: null,
      });
    }
    if (stat.size === held.size) {
      return;
    }

    let title = '';
    let cost = null;

    if (held.size) {
      const grew = await readRange(handle, Math.max(0, held.size - TITLE_OVERLAP, stat.size - TITLE_SCAN_MAX), stat.size);

      title = lib.aiTitleIn(grew);
      cost = lib.costIn(grew);
    } else {
      // Back from the end, so the first of each found is the last one written.
      for (let end = stat.size; end > 0 && (!title || cost === null) && stat.size - end < TITLE_SCAN_MAX; end -= TITLE_CHUNK) {
        const chunk = await readRange(handle, Math.max(0, end - TITLE_CHUNK), Math.min(stat.size, end + TITLE_OVERLAP));

        title = title || lib.aiTitleIn(chunk);
        cost = cost ?? lib.costIn(chunk);
      }
      if (!title && stat.size > TITLE_SCAN_MAX) {
        title = lib.aiTitleIn(await readRange(handle, 0, TITLE_HEAD));
      }
    }
    Object.assign(held, { size: stat.size, title: title || held.title, cost: cost ?? held.cost });
  } catch { /* gone, or not readable: the title it had stands */ } finally {
    await handle?.close().catch(() => {});
    titleSlotDone();
  }
}

/** The title as far as it is known by `deadline`; a search still going carries on for the next listing. */
async function aiTitleOf(lib, file, deadline) {
  if (!TRANSCRIPT.test(file) || file.includes('..') || !file.startsWith(`${ PROJECTS_DIR }/`)) {
    return '';
  }

  let held = titleScans.get(file);

  if (!held) {
    held = {
      ino: 0, size: 0, title: '', cost: null, scanning: null,
    };
    titleScans.set(file, held);
  }
  if (!held.scanning) {
    held.scanning = scanTitle(lib, file, held).finally(() => {
      held.scanning = null;
    });
  }
  await within(held.scanning, Math.max(0, deadline - Date.now()));

  return held.title;
}

const agyCostScans = new Map();
const AGY_COST_CHUNK = 256 * 1024;

async function scanAgyCost(lib, file, held) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let handle;

  try {
    handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = await handle.stat();

    if (!stat.isFile()) {
      return;
    }
    if (held.ino && (held.ino !== stat.ino || stat.size < held.offset)) {
      // File was truncated or rewritten (e.g. compaction): preserve accumulated cost as a base.
      held.base = (held.base || 0) + (held.sum || 0);
      held.offset = 0;
      held.tail = '';
      held.sum = 0;
    }
    held.ino = stat.ino;
    if (stat.size <= held.offset) {
      return;
    }

    let pos = held.offset;

    while (pos < stat.size) {
      const end = Math.min(stat.size, pos + AGY_COST_CHUNK);
      const text = held.tail + await readRange(handle, pos, end);
      const cut = text.lastIndexOf('\n');

      if (cut >= 0) {
        const complete = text.slice(0, cut + 1);
        const added = lib.costIn(complete);

        if (Number.isFinite(added) && added > 0) {
          held.sum += added;
        }
        held.tail = text.slice(cut + 1);
      } else {
        held.tail = text;
      }
      pos = end;
    }
    held.offset = pos;
    const total = (held.base || 0) + (held.sum || 0);

    held.cost = total > 0 ? Math.round(total * 10000) / 10000 : held.cost;
  } catch { /* gone or unreadable: keep last known cost */ } finally {
    await handle?.close().catch(() => {});
  }
}

async function agyCostOf(lib, file, deadline) {
  if (!TRANSCRIPT.test(file) || file.includes('..') || !file.startsWith(`${ AGY_BRAIN_DIR }/`)) {
    return null;
  }

  let held = agyCostScans.get(file);

  if (!held) {
    held = {
      ino: 0, offset: 0, tail: '', sum: 0, base: 0, cost: null, scanning: null,
    };
    agyCostScans.set(file, held);
  }
  if (!held.scanning) {
    held.scanning = scanAgyCost(lib, file, held).finally(() => {
      held.scanning = null;
    });
  }
  await within(held.scanning, Math.max(0, deadline - Date.now()));

  return held.cost;
}

/**
 * Who one conversation is, or null when it has no directory.
 *
 * `born` is the generation `sessions.sh new` stamped into `.born` (`stamped`), and the directory's
 * birth for a conversation made before there was a stamp: those keep the `born` they always had.
 * `cost` is what its session has cost in US dollars, or null (agent-conversations.mjs, conversationCost).
 */
async function readIdentity(lib, id, transcript, deadline) {
  const stat = await fs.promises.lstat(`${ SESSIONS_DIR }/${ id }`).catch(() => null);

  if (!stat?.isDirectory()) {
    return null;
  }
  const [manual, pane, paneStat, ai, born, live, agyIdRaw, launchText, launchStat, prompted] = await Promise.all([
    readSmall(`${ SESSIONS_DIR }/${ id }/.title`),
    readSmall(`${ PANES_DIR }/${ id }`),
    fs.promises.lstat(`${ PANES_DIR }/${ id }`).catch(() => null),
    transcript ? aiTitleOf(lib, transcript, deadline) : '',
    readSmall(`${ SESSIONS_DIR }/${ id }/.born`),
    // What the status line last said the session had cost (seed/chat-hook.mjs, `status`).
    transcript ? readSmall(`${ SESSIONS_DIR }/${ id }.cost.json`) : '',
    readSmall(`${ SESSIONS_DIR }/${ id }.id`),
    // What its pane is started with (sessions.sh `launch`), and when that was written.
    readSmall(`${ SESSIONS_DIR }/${ id }.launch`),
    fs.promises.lstat(`${ SESSIONS_DIR }/${ id }.launch`).catch(() => null),
    // A structured chat's first message (provider-adapter.mjs, _titled): after a rename and the CLI's own title.
    readSmall(`${ SESSIONS_DIR }/${ id }/.prompt-title`),
  ]);
  const generation = lib.bornStamp(born);
  // Written after `new` stamped the generation, so one from before it is the previous holder's of a reused id.
  const launch = launchText && lib.launchOfFile && !(generation && launchStat && launchStat.mtimeMs < Date.parse(generation) - 1000)
    ? lib.launchOfFile(launchText) : null;
  const paneCli = pane && !(generation && paneStat && paneStat.mtimeMs < Date.parse(generation) - 1000) ? lib.cliOf(pane) : '';
  const adapterFlag = readAdapterFlag(id, SESSIONS_DIR);
  const cli = paneCli || launch?.cli || (adapterFlag === 'acp' ? 'agy' : adapterFlag === 'stream-json' ? 'claude' : '');
  const agyId = String(agyIdRaw || '').trim();
  const agyTranscript = (transcript && transcript.startsWith(`${ AGY_BRAIN_DIR }/`))
    ? transcript
    : (cli === 'agy' && /^[A-Za-z0-9_-]{8,128}$/.test(agyId) ? `${ AGY_BRAIN_DIR }/${ agyId }/.system_generated/logs/transcript.jsonl` : '');
  const agyRecorded = agyTranscript ? await agyCostOf(lib, agyTranscript, deadline) : null;
  // A structured chat's adapter says what it asks: a question agy was ended with has no answer in its transcript, ever.
  const asking = cli === 'agy' && agyTranscript && !isStructuredMode(adapterFlag) ? await agyAskingOf(agyTranscript) : false;
  // agy names a conversation in an annotation of its own (`title:"..."`), not in its transcript, so
  // every agy conversation was listed by its id (AGY-F09).
  const agyTitle = !ai && cli === 'agy' && /^[A-Za-z0-9_-]{8,128}$/.test(agyId)
    ? agyAnnotationTitle(await readSmall(`${ AGENT_ROOT }/.home/.gemini/antigravity-cli/annotations/${ agyId }.pbtxt`))
    : '';
  // The transcript's own last record of it, which the title search keeps as it reads (or the full
  // incremental Antigravity transcript sum when the transcript lives in AGY_BRAIN_DIR).
  const recorded = (transcript ? titleScans.get(transcript)?.cost ?? null : null) ?? agyRecorded;

  return {
    id,
    born:    generation || bornOf(id, stat),
    stamped: !!generation,
    title:   lib.titleOf(id, manual, ai || agyTitle || prompted),
    cli,
    cost:    lib.conversationCost(lib.liveCostOf(live, transcript), recorded),
    ...(asking ? { asking } : {}),
    ...(launch ? { launch } : {}),
    ...(isStructuredMode(adapterFlag) ? { adapter: adapterFlag } : {}),
    // On a machine, whose agent: Workbench's own (machine-agent.mjs), or none said for the machine's own CLI.
    ...(agentPlace(id) ? { machineAgent: 'workbench' } : {}),
  };
}

/** Per agy transcript, whether its last call is a question still unanswered, by its size and mtime. */
const agyAskingHeld = new Map();
const AGY_ASK_TAIL = 128 * 1024;

/**
 * Whether an agy conversation is waiting on an answer to its question (agy-listing.mjs,
 * agyPendingQuestion), from the last steps of its transcript: agy writes the call and nothing more
 * until it is answered. Read again only when the file has changed, so a listing of forty costs a stat each.
 */
async function agyAskingOf(file) {
  if (!TRANSCRIPT.test(file) || file.includes('..') || !file.startsWith(`${ AGY_BRAIN_DIR }/`)) {
    return false;
  }
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let handle;

  try {
    handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = await handle.stat();
    const held = agyAskingHeld.get(file);

    if (held && held.size === stat.size && held.mtimeMs === stat.mtimeMs) {
      return held.asking;
    }
    const lib = await seedImport('agy-listing.mjs', 'an agy question is not listed');
    const from = Math.max(0, stat.size - AGY_ASK_TAIL);
    const lines = (await readRange(handle, from, stat.size)).split('\n').slice(from ? 1 : 0);
    const steps = lines.flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
    const asking = !!lib?.agyPendingQuestion(steps);

    agyAskingHeld.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, asking });

    return asking;
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** The title in agy's `annotations/<id>.pbtxt` (`title:"Rancher Dashboard PR 19986 Review"`), or ''. */
function agyAnnotationTitle(text) {
  const quoted = /(?:^|\n)\s*title:\s*"((?:[^"\\]|\\.)*)"/.exec(String(text || ''))?.[1] || '';

  try {
    return JSON.parse(`"${ quoted }"`);
  } catch {
    return quoted;
  }
}

/** Who every conversation is. Throws when the sessions directory cannot be read: no list is not an empty one. */
async function readIdentities(lib, facts) {
  const ids = lib.conversationIds((await fs.promises.readdir(SESSIONS_DIR, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name));
  const dirs = [];
  const deadline = Date.now() + TITLE_WAIT_MS;

  for (let i = 0; i < ids.length; i += IDENTITY_READS) {
    const read = await Promise.all(ids.slice(i, i + IDENTITY_READS).map((id) => readIdentity(lib, id, facts.get(id)?.transcript || '', deadline)));

    dirs.push(...read.filter(Boolean));
  }

  // What is remembered goes with what is listed, so neither grows with conversations long ended.
  const transcripts = new Set([...facts.values()].map((f) => f.transcript));

  for (const file of titleScans.keys()) {
    if (!transcripts.has(file)) {
      titleScans.delete(file);
    }
  }
  // agy's answers are keyed on transcripts the listing may have found from a pane's id rather than its
  // state file, so they are bounded instead of matched to the facts.
  if (agyAskingHeld.size > 400) {
    agyAskingHeld.clear();
  }
  const listed = new Set(dirs.map((d) => d.id));

  for (const id of bornSeen.keys()) {
    if (!listed.has(id)) {
      bornSeen.delete(id);
    }
  }

  return dirs;
}

/*
 * What each claude conversation that has stopped still runs in the background, as `backgroundLive` on its facts
 * (subagents.mjs backgroundLive), which the fold reads as working (agent-conversations.mjs foldConversation;
 * assistant-cards-brief spec v1, 3). Read off the end of its main transcript, as much as rest-idle.mjs reads, and
 * read again only once that file moves: one waiting on its background work writes nothing until the work reports.
 */
const BACKGROUND_TAIL_BYTES = 1024 * 1024;
const BACKGROUND_LEDGERS_MAX = 200;
const BACKGROUND_STOPPED = new Set(['Stop', 'StopFailure', 'Notification']);
const backgroundLedgers = new Map();

async function withBackground(facts) {
  const lib = await seedImport('subagents.mjs', 'background work does not count as working');

  if (!lib?.backgroundLive) {
    return;
  }
  for (const fact of facts.values()) {
    if (!fact.alive || fact.resting || !BACKGROUND_STOPPED.has(fact.event) || !/\.jsonl$/.test(fact.transcript || '')) {
      continue;
    }
    const ledger = await backgroundLedger(lib, fact.transcript);

    if (ledger) {
      // What was started before this pod went with it.
      fact.backgroundLive = lib.backgroundLive(ledger, Date.now(), containerStartedMs());
    }
  }
}

/** A main transcript's launches and their notifications (subagents.mjs ledgerLine), from its last megabyte; null when it cannot be read. */
async function backgroundLedger(lib, file) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let handle;

  try {
    // Only a transcript under the projects, as scanTitle reads: the path is the state file's, written by a hook.
    projectsReal = projectsReal || await fs.promises.realpath(PROJECTS_DIR);
    if (!(await fs.promises.realpath(file)).startsWith(`${ projectsReal }/`)) {
      return null;
    }
    handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = await handle.stat();

    if (!stat.isFile()) {
      return null;
    }
    const held = backgroundLedgers.get(file);

    if (held && held.ino === stat.ino && held.size === stat.size && held.mtimeMs === stat.mtimeMs) {
      return held.ledger;
    }
    const take = Math.min(stat.size, BACKGROUND_TAIL_BYTES);
    const buf = Buffer.alloc(take);
    const { bytesRead } = await handle.read(buf, 0, take, stat.size - take);
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
    const ledger = lib.newLedger();

    // A read that starts inside the file starts inside a line.
    for (const line of take < stat.size ? lines.slice(1) : lines) {
      lib.ledgerLine(ledger, line);
    }
    backgroundLedgers.delete(file);
    backgroundLedgers.set(file, {
      ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ledger,
    });
    if (backgroundLedgers.size > BACKGROUND_LEDGERS_MAX) {
      backgroundLedgers.delete(backgroundLedgers.keys().next().value);
    }

    return ledger;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * What has been folded so far: each conversation's last believable state and its rev (`held`), the
 * listing's own rev, and the facts the answer was made from. Folded once per run of the script,
 * however many readers and streams ask.
 *
 * `factsFrom` is when the run behind the last listing folded began, and `newer` is the conversations
 * a doorbell read (`conversationOne`) has folded since from a run that began later: by id, that
 * run's start, the hook stamp it read and the record it made. A listing whose run began before one
 * of those leaves that conversation as the doorbell read left it (foldConversations' `keep`).
 */
const conversationFold = {
  held: new Map(), rev: 0, factsAt: 0, factsFrom: 0, list: null, error: '', folding: null, newer: new Map(),
};

/**
 * Overlay a live structured adapter's state onto the tmux-based `facts` entry for `id`.
 * Conversations running on `acp` or `stream-json` have no tmux pane, so without this
 * `/conversations` would report `alive: false` and show the resting "Open conversation" screen.
 * A closed one's row is the listing's, as a pane's is (I1).
 */
function adapterFactOverlay(id, baseFact) {
  const adapter = adapterManager?.sessions?.get(id);
  const fact = (patch) => ({
    ...(baseFact || {}),
    alive:      true,
    resting:    false,
    message:    baseFact?.message || '',
    reason:     baseFact?.reason || '',
    transcript: baseFact?.transcript || '',
    ...patch,
  });

  if (!adapter || adapter.closed || adapter.paused) {
    if (!adapterManager?.restoring?.has(id)) {
      return baseFact || null;
    }

    // Coming back: as it will be then, up with no turn running. What the last CLI's hooks said is over with it.
    return fact({
      wroteAgo: baseFact?.wroteAgo ?? -1, mainAgo: Infinity, event: 'SessionStart', notification: '', at: baseFact?.at || new Date().toISOString(), stamp: Date.now(),
    });
  }
  const st = typeof adapter.getState === 'function' ? adapter.getState() : (adapter.state || null);
  const phase = st?.phase || 'idle';
  const asks = phase === 'question' || phase === 'permission';
  /*
   * When its turn last began, asked or ended, as a hook stamps a pane's. Never the time of this reading: one that moves
   * at every reading is a turn that has just ended again, to dev-api's count of stops and to Next up's reports.
   */
  const at = adapter.turnedAt || st?.turns?.at(-1)?.createdAt || adapter.updatedAt || Date.now();
  // A chat only opened again has ended no turn, whatever turns its transcript has; one that failed says so, as a pane's hook does.
  const [event, notification] = {
    working:    ['UserPromptSubmit', ''],
    question:   ['Notification', 'elicitation_dialog'],
    permission: ['PermissionRequest', 'permission_prompt'],
  }[phase] || [adapter.turnedAt ? (st?.error ? 'StopFailure' : 'Stop') : 'SessionStart', ''];

  return fact({
    wroteAgo: phase === 'working' || asks ? 0 : baseFact?.wroteAgo ?? -1,
    // The adapter knows whether a turn runs: a transcript written since says nothing against it (activityBucket).
    mainAgo:  Infinity,
    event,
    notification,
    at:       new Date(at).toISOString(),
    // What the adapter says is of this conversation, whatever its transcript's age: never an earlier holder of the id.
    stamp:    adapter.updatedAt || Date.now(),
    // What it asks, for the listing's `ask` (agent-conversations.mjs adapterAsk): its transcript has a question only once
    // it is answered.
    ...(asks ? { activeRequests: Array.isArray(st?.activeRequests) ? st.activeRequests : [] } : {}),
  });
}

function overlayAdapterFacts(facts) {
  const sessionIds = adapterManager?.sessions ? Array.from(adapterManager.sessions.keys()) : [];
  const restoringIds = adapterManager?.restoring ? Array.from(adapterManager.restoring) : [];

  if (sessionIds.length === 0 && restoringIds.length === 0) {
    return;
  }
  const ids = new Set([...sessionIds, ...restoringIds]);

  for (const id of ids) {
    const merged = adapterFactOverlay(id, facts.get(id) || null);

    if (merged) {
      facts.set(id, merged);
    }
  }
}

async function foldListing(lib, text, at, from) {
  try {
    const { complete, facts } = lib.parseStates(text);

    if (!complete) {
      throw new Error('The listing did not run to the end.');
    }
    // A structured chat's adapter first, so what it still runs in the background is read off the state it overlays.
    overlayAdapterFacts(facts);
    await withBackground(facts);

    const dirs = await readIdentities(lib, facts);
    const keep = new Map();

    /*
     * Decided after the identities are read, not before: a doorbell read can land while they are.
     *
     * By when each run began, which is the order the files were read in near enough, and by the
     * hook's own stamp where the two runs disagree about it: a listing that began first but reached
     * this conversation's file after the hook wrote it again has the newer facts, whatever its start.
     */
    for (const [id, newer] of conversationFold.newer) {
      const listed = facts.get(id)?.stamp;

      if (newer.from > from && !(listed > (Number.isFinite(newer.stamp) ? newer.stamp : -Infinity))) {
        keep.set(id, newer.record);
      } else {
        conversationFold.newer.delete(id);
      }
    }
    const { conversations, orphans, changed } = lib.foldConversations(conversationFold.held, {
      dirs, facts, podStartedMs: containerStartedMs(), at, now: Date.now(), keep,
    });

    if (changed || !conversationFold.rev) {
      conversationFold.rev = lib.nextRev(conversationFold.rev, Date.now());
    }
    conversationFold.list = { conversations, orphans };
    conversationFold.error = '';
    conversationFold.factsFrom = Math.max(conversationFold.factsFrom, from || 0);
    // A doorbell read's own cache goes with the conversation it was for.
    for (const key of cache.keys()) {
      if (key.startsWith('state:') && !cache.get(key).reading && !conversationFold.held.has(key.slice(6))) {
        cache.delete(key);
      }
    }
  } catch (e) {
    const message = String(e?.message || e);

    if (message !== conversationFold.error) {
      say(`conversations: ${ message }`);
    }
    conversationFold.error = message;
  } finally {
    // Failed or not, these facts have been tried: the next run of the script is the next try.
    conversationFold.factsAt = at;
  }
}

/**
 * Every conversation, folded from the newest facts there are.
 *
 * `wait` is a request's patience (see `settled`); a stream's tick takes what is cached and lets
 * the refresh land for the next one; `after` asks for facts read after that moment (see `since`).
 * An answer that is not `ok` still carries the last list, for a reader that wants to show
 * something, and must not be taken for the truth: dev-api never records a guess.
 */
async function conversationsNow(wait, workspace = '', after = 0) {
  const lib = await conversationReads();
  const argv = ['/bin/sh', `${ SEED }/sessions.sh`, 'states-all'];
  let facts = null;

  if (lib && after) {
    facts = await since('states-all', argv, after);
  } else if (lib) {
    facts = wait ? await settled('states-all', argv) : await cached('states-all', argv).catch(() => entry('states-all'));
  }
  const listing = facts ? body(facts) : refused('This pod cannot serve conversation reads.');

  for (let tries = 0; lib && listing.ok && tries < 2 && facts.at !== conversationFold.factsAt; tries++) {
    if (!conversationFold.folding) {
      conversationFold.folding = foldListing(lib, facts.text, facts.at, facts.from).finally(() => {
        conversationFold.folding = null;
      });
    }
    await conversationFold.folding;
  }

  const list = conversationFold.list && lib ? lib.inWorkspace(conversationFold.list, workspace) : { conversations: [], orphans: [] };
  const error = listing.ok ? conversationFold.error : (listing.error || 'There is no listing yet.');

  return {
    version:      VERSION,
    ok:           listing.ok && !conversationFold.error && !!conversationFold.list,
    at:           facts?.at ? new Date(facts.at).toISOString() : '',
    age:          listing.age,
    stale:        listing.stale,
    error,
    rev:          conversationFold.rev,
    podStartedAt: containerStartedMs() ? new Date(containerStartedMs()).toISOString() : '',
    service:      { pid: process.pid, startedAt: new Date(startedAt).toISOString() },
    ...list,
  };
}

/**
 * A chat read with the hook's state file left out when it is the previous conversation's: written
 * before the generation of the conversation that holds the id now, the rule the listing keeps
 * (factsOfGeneration). Without this a reused id's chat opened `finished`, under the last holder's
 * hook, as its listing did. What is left is what a conversation with no state file reads, and a
 * conversation with no stamp, or a pane that is not a conversation's, reads as it always did.
 */
async function chatOfGeneration(id, nonce, text) {
  const lib = await conversationReads();
  const born = lib?.bornStamp ? lib.bornStamp(await readSmall(`${ SESSIONS_DIR }/${ id }/.born`)) : '';
  const open = `@@HOOK-${ nonce }\n`;
  const start = born ? text.indexOf(open) : -1;
  const end = start < 0 ? -1 : text.indexOf(`\n@@ENDHOOK-${ nonce }`, start);

  if (end < 0) {
    return text;
  }
  let at = NaN;

  try {
    at = Date.parse(JSON.parse(text.slice(start + open.length, end).trim() || '{}')?.at);
  } catch { /* half a file, or none: not this conversation's either way */ }

  return at >= Date.parse(born) ? text : `${ text.slice(0, start + open.length) }${ text.slice(end) }`;
}

/** How long a doorbell read waits for a title search: a title that is late lands with the next listing. */
const ONE_TITLE_WAIT_MS = 200;

/**
 * One conversation, from a read of its own facts that began after the request: agents-api's half of
 * the hook's doorbell.
 *
 * The hook rings dev-api as soon as it has written the state file, naming its conversation, and
 * dev-api asks for this. `sessions.sh state <id>` is that one conversation's line of `states-all`,
 * a few milliseconds where the whole run takes about two seconds - and the whole run also had to
 * wait out the one already going, which was most of the 2.7 s and 4.9 s measured from the hook to
 * dev-api's document.
 *
 * Folded into the one fold, so its rev is the listing's and the stream carries it too, and so a
 * listing from a run that began before this one cannot take the conversation back a step (see
 * `newer` and foldListing). It never removes a conversation: one whose directory has gone answers
 * `conversation: null`, and the next listing says it went, as it always has.
 */
async function conversationOne(id, arrived) {
  const lib = await conversationReads();
  const answer = (extra) => ({
    version:      VERSION,
    ok:           false,
    at:           '',
    error:        '',
    rev:          conversationFold.rev,
    podStartedAt: containerStartedMs() ? new Date(containerStartedMs()).toISOString() : '',
    service:      { pid: process.pid, startedAt: new Date(startedAt).toISOString() },
    conversation: null,
    ...extra,
  });

  if (!lib) {
    return answer({ error: 'This pod cannot serve conversation reads.' });
  }
  // A conversation is folded into a list, so there has to be one: the first read of a new service.
  if (!conversationFold.list) {
    await conversationsNow(true);
    if (!conversationFold.list) {
      return answer({ error: conversationFold.error || 'There is no listing yet.' });
    }
  }

  const held = await since(`state:${ id }`, ['/bin/sh', `${ SEED }/sessions.sh`, 'state', id], arrived);
  const read = body(held);

  if (!read.ok || held.error || held.from < arrived) {
    return answer({ error: read.error || held.error || 'The conversation could not be read in time.' });
  }
  const { complete, facts } = lib.parseStates(held.text);

  if (!complete) {
    return answer({ error: 'The read did not run to the end.' });
  }
  const overlaid = adapterFactOverlay(id, facts.get(id) || null);

  if (overlaid) {
    facts.set(id, overlaid);
  }
  await withBackground(facts);
  const fact = facts.get(id) || null;
  const dir = await readIdentity(lib, id, fact?.transcript || '', Date.now() + ONE_TITLE_WAIT_MS);
  const listed = () => conversationFold.list.conversations.find((c) => c.id === id) || null;
  const at = new Date(held.at).toISOString();

  if (!dir) {
    return answer({ ok: true, at });
  }
  // Something newer has been folded for it already: a listing from a later run, or another of these.
  if (held.from <= conversationFold.factsFrom || held.from <= (conversationFold.newer.get(id)?.from || 0)) {
    return answer({ ok: true, at, conversation: listed() });
  }

  const { record, moved } = lib.foldConversation(conversationFold.held, dir, fact, {
    podStartedMs: containerStartedMs(), at: held.at, now: Date.now(),
  });

  conversationFold.newer.set(id, { from: held.from, stamp: fact ? fact.stamp : NaN, record });
  if (moved) {
    conversationFold.rev = lib.nextRev(conversationFold.rev, Date.now());
  }
  conversationFold.list = {
    conversations: [...conversationFold.list.conversations.filter((c) => c.id !== id), record].sort(lib.byConversationId),
    orphans:       conversationFold.list.orphans.filter((o) => o !== id),
  };

  return answer({ ok: true, at, rev: conversationFold.rev, conversation: record });
}

/**
 * The text of one workspace's ready stamp, or '' when there is not a plain file to read.
 *
 * The one read in this file of something inside a tree, and it runs no tool to do it: this pod is
 * cluster-admin and the tree is whatever last ran in that workspace. So a link anywhere on the way
 * is refused, the size is checked twice and capped in the read, and a second name for the file is
 * refused too, since a hard link is how a tree would point this at a file that is not its own.
 * O_NONBLOCK so a FIFO swapped in after the lstat cannot hold the open.
 *
 * Only for a tree on this pod's own disk. On an sshfs mount none of that holds: O_NONBLOCK stops at
 * this kernel, so the far side's sftp-server blocks opening a FIFO, the attributes checked here are
 * up to 20s old, and every other request on that mount then waits behind it in a state no signal
 * reaches, mount-downstream.sh's `ls` included. So a mounted tree is not touched at all. The table
 * is the kernel's and answers without going near the tree.
 *
 * Asynchronous and bounded by the caller anyway, because this process is what every other read on
 * the pod depends on.
 */
async function treeIsMounted(tree) {
  const table = await fs.promises.readFile(MOUNT_TABLE, 'utf8');

  return table.split('\n').some((line) => {
    const mountPoint = line.split(' ')[4];

    return mountPoint === tree || !!mountPoint?.startsWith(`${ tree }/`);
  });
}

/** The lstat of a path in a tree, if every step to it is a real directory and it is a plain file. */
async function plainFileIn(tree, relative) {
  const parts = relative.split('/');
  let at = tree;

  for (const [index, part] of parts.entries()) {
    at = `${ at }/${ part }`;

    const stat = await fs.promises.lstat(at).catch(() => null);

    if (index === parts.length - 1) {
      return stat?.isFile() ? stat : null;
    }
    if (!stat?.isDirectory()) {
      return null;
    }
  }

  return null;
}

const NO_STAMP = { text: '', autoShared: false };

async function readStampFile(workspace) {
  const tree = `${ WORKSPACES }/${ workspace }`;
  const file = `${ tree }/.dev-ready`;
  const plain = (stat) => stat.isFile() && stat.size <= READY_MAX_BYTES && stat.nlink === 1;

  if (await treeIsMounted(tree)) {
    return NO_STAMP;
  }
  if (!(await fs.promises.lstat(tree)).isDirectory() || !plain(await fs.promises.lstat(file))) {
    return NO_STAMP;
  }

  // Lstat only: whether it is there is the question, and the contents are none of this file's business.
  for (const need of READY_NEEDS) {
    let met = false;

    for (const one of [need].flat()) {
      if (await plainFileIn(tree, one)) {
        met = true;
        break;
      }
    }
    if (!met) {
      return NO_STAMP;
    }
  }
  if (!((await plainFileIn(tree, 'bin/dev-shell')).mode & 0o111)) {
    return NO_STAMP;
  }

  const autoShared = !!(await plainFileIn(tree, '.share/auto'));

  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);

  try {
    if (!plain(await handle.stat())) {
      return NO_STAMP;
    }

    const room = Buffer.alloc(READY_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(room, 0, room.length, 0);

    return bytesRead > READY_MAX_BYTES ? NO_STAMP : { text: room.toString('utf8', 0, bytesRead), autoShared };
  } finally {
    await handle.close();
  }
}

const readyReads = new Map();

/** One read per workspace however many ask, and no stamp for anything that goes wrong or takes too long. */
async function readyStamp(workspace) {
  let read = readyReads.get(workspace);

  if (!read) {
    if (readyReads.size >= READY_READS_MAX) {
      return NO_STAMP;
    }
    read = readStampFile(workspace).catch(() => NO_STAMP).finally(() => readyReads.delete(workspace));
    readyReads.set(workspace, read);
  }

  let stamp = NO_STAMP;

  await within(read.then((got) => {
    stamp = got;
  }), READY_WAIT_MS);

  return stamp;
}

const ROUTES = [
  // Every machine's state as this process knows it now (machine-ssh.mjs), read by dev-api's machine list.
  ['/machines/states', async() => ({ version: VERSION, ok: true, ...((await machinesOf())?.states() || { states: {} }) })],
  ['/healthz', async() => ({
    version: VERSION,
    ok:      true,
    pid:     process.pid,
    uptime:  Date.now() - startedAt,
    host:    os.hostname(),
    reads:   [...cache.keys()],
  })],
  // Which seed this process loaded and which is mounted now. A new path, so a process from before
  // it answers 404 and dev-api's supervisor replaces it: how the one stranded on 2026-11-15 was.
  ['/seed', async() => ({
    version: VERSION, ok: true, loaded: SEED_LOADED, mounted: seedNow(), stale: seedHeader().startsWith('stale '), sum: SEED_SUM,
  })],
  ['/sessions', async() => body(await settled('list', ['/bin/sh', `${ SEED }/sessions.sh`, 'list']))],
  // Whether a pane could run Claude Code now, and how far the pod's install of it has got (agent-tools.mjs): what the
  // sign-in shows while it waits for a first boot's install (lap 6's T1).
  ['/tools', async() => {
    const lib = await seedModule('agent-tools.mjs');

    if (!lib) {
      return { version: VERSION, ok: false, error: 'This pod cannot say how its tools are: agent-tools.mjs is not in its seed.' };
    }

    return { version: VERSION, ok: true, error: '', ...lib.readAgentTools({ home: PANE_HOME, path: process.env.PATH || '' }) };
  }],
  ['/chat', async(url) => {
    const chatReadScript = await chatReader();

    if (!chatReadScript) {
      return {
        version: VERSION, ok: false, text: '', age: -1, stale: false, error: 'This pod cannot serve chat reads.',
      };
    }

    const at = chatArgs(url);

    if (at.bad) {
      return {
        version: VERSION, ok: false, text: '', age: -1, stale: false, error: `Bad ${ at.bad }.`,
      };
    }

    // As the pane's own user - the same wrapper the browser's exec used.
    try {
      const { out } = await runScript(asPane(at.home, chatReadScript(at)), 25_000);

      return {
        version: VERSION, ok: true, text: await withSubagents(await chatOfGeneration(at.id, at.nonce, out), at.nonce, at.cli), age: 0, stale: false, error: '',
      };
    } catch (e) {
      // The browser falls back to its own exec on this, which is the path it used before.
      return {
        version: VERSION, ok: false, text: '', age: -1, stale: false, error: String(e?.message || e),
      };
    }
  }],
  ['/states', async(url) => {
    /*
     * `states <project>` is a different verb from `states-all`, not a filter over it.
     *
     * sessions.sh says why in its own comments: `states` is scoped to a base and answers for
     * that project's conversations, `states-all` is not scoped and answers for the pod. Asking
     * the narrow one for a pod-wide answer is how a caller came to report that nothing was
     * running anywhere, so the two are kept apart here too - and cached apart, since a tab
     * watching one workspace and a panel watching the pod want different answers.
     */
    const project = url.searchParams.get('project') || '';

    if (!project) {
      return body(await settled('states-all', ['/bin/sh', `${ SEED }/sessions.sh`, 'states-all']));
    }
    if (!SAFE_NAME.test(project)) {
      return { version: VERSION, ok: false, text: '', age: -1, stale: false, error: 'That is not a project name.' };
    }

    return body(await settled(`states:${ project }`, ['/bin/sh', `${ SEED }/sessions.sh`, 'states', project]));
  }],
  /*
   * Every conversation with who it is and what it is doing: `{ version, ok, at, rev, conversations:
   * [{ id, workspace, title, cli, born, state, rev, ...the facts the state came from }], orphans }`.
   * A new path rather than a new shape for `/states`, whose text three parsers read.
   */
  ['/conversations', async(url) => {
    const workspace = url.searchParams.get('workspace') || '';

    if (workspace && !SAFE_NAME.test(workspace)) {
      return { ...refused('That is not a workspace name.'), conversations: [], orphans: [] };
    }

    return conversationsNow(true, workspace);
  }],
  /*
   * The same answer, from a run of the script that began after this request arrived: for a caller
   * that knows something has just changed and cannot use a list read a moment before it. A path of
   * its own rather than a parameter, so a service older than it answers 404 and is replaced rather
   * than answering from its cache as though it had looked.
   */
  ['/conversations/now', async(url) => {
    const arrived = Date.now();
    const workspace = url.searchParams.get('workspace') || '';

    if (workspace && !SAFE_NAME.test(workspace)) {
      return { ...refused('That is not a workspace name.'), conversations: [], orphans: [] };
    }

    return conversationsNow(true, workspace, arrived);
  }],
  /*
   * One workspace's conversations: `sessions.sh list <project>`.
   *
   * Its own path rather than `/sessions?project=`, and that is deliberate. A service that
   * predates a path answers 404, which says what it is; a service that predates a *parameter*
   * answers 200 with the unscoped list, which is a wrong answer wearing a right one's clothes -
   * every conversation in the pod handed back as though it belonged to one workspace. The
   * version check is what stands between `/states?project=` and that, and nothing should need
   * to stand between anything again: a new path cannot be misread by an older service, so
   * adding one costs no VERSION bump and no minute of exec on every other route.
   *
   * This is the last frequent read still going by exec - eight components call it, several on
   * timers - and it is the same verb the drawer's unscoped `/sessions` runs, cached apart
   * because a page watching one workspace and the panel watching the pod want different answers.
   */
  ['/queued', async() => {
    const script = (await agentReads())?.queuedScript;

    if (!script) {
      return { version: VERSION, ok: false, text: '', age: -1, stale: false, error: 'This pod cannot serve queue reads.' };
    }

    return body(await settled('queued', ['/bin/sh', '-c', script()]));
  }],
  ['/report', async(url) => {
    const reads = await agentReads();
    const workdir = url.searchParams.get('workdir') || '';

    if (!reads) {
      return { version: VERSION, ok: false, text: '', age: -1, stale: false, error: 'This pod cannot serve report reads.' };
    }
    // An absolute path under the workspaces root and nothing else: it is interpolated into a
    // shell word, and the only caller ever passes a workspace's own checkout.
    if (!WORKDIR.test(workdir)) {
      return { version: VERSION, ok: false, text: '', age: -1, stale: false, error: 'That is not a workspace directory.' };
    }

    return body(await settled(`report:${ workdir }`, ['/bin/sh', '-c', reads.reportScript(workdir)]));
  }],
  ['/project-sessions', async(url) => {
    const project = url.searchParams.get('project') || '';

    if (!SAFE_NAME.test(project) && !MACHINE_LIST.test(project)) {
      return { version: VERSION, ok: false, text: '', age: -1, stale: false, error: 'That is not a project name.' };
    }

    return body(await settled(`list:${ project }`, ['/bin/sh', `${ SEED }/sessions.sh`, 'list', project]));
  }],
  /*
   * What a chat reads as it opens, and the page of transcript it reads when it goes further back.
   * None is cached except `claude --help`, because a person may be looking at each of them right
   * after changing what it reports.
   */
  ['/options', async(url) => {
    const reads = await agentReads();
    const home = homeOf(url);

    if (!reads) {
      return refused('This pod cannot serve option reads.');
    }
    if (!home) {
      return refused('That is not a home directory.');
    }

    const deadline = Date.now() + WAIT_MS;
    // Kept apart from the rest and kept a long time. Past the wait the browser uses exec this once
    // and the run carries on, so the next chat to open finds the answer here.
    const help = await settled(`help:${ home }`, asPane(home, reads.optionsHelpRead()), {
      oldMs: Infinity, freshMs: HELP_FRESH_MS, waitMs: Math.round(WAIT_MS * 0.6),
    });

    if (!help.at) {
      return refused('claude has not answered yet.');
    }

    const state = await runOnce(asPane(home, reads.optionsStateScript()), Math.max(1_000, deadline - Date.now()));

    return state.ok ? { ...state, text: `@@HELP\n${ help.text }${ state.text }` } : state;
  }],
  /*
   * What a CLI offers to start with, for Settings' defaults and the new-conversation dialog
   * (launch-options.mjs): `?cli=claude` its `--help`, whose --model line names the aliases, and
   * `?cli=agy` `agy models`, which asks Google. Either is kept as long as claude's help is: a CLI's
   * list moves with its version, not with the minute.
   */
  ['/cli/models', async(url) => {
    const cli = url.searchParams.get('cli') || '';

    if (!['claude', 'agy'].includes(cli)) {
      return refused('cli is claude or agy.');
    }
    const script = cli === 'agy' ? 'out=$(agy models 2>&1) && [ -n "$out" ] || exit 3; printf \'%s\\n\' "$out"' : 'out=$(claude --help 2>/dev/null); [ -n "$out" ] || exit 3; printf \'%s\\n\' "$out"';
    const read = await settled(`models:${ cli }`, asPane(PANE_HOME, script), {
      oldMs: Infinity, freshMs: HELP_FRESH_MS, waitMs: Math.round(WAIT_MS * 0.8),
    });

    return read.at ? { ...read, ok: true } : refused(`${ cli } has not answered yet.`);
  }],
  ['/thinking', async(url) => {
    const reads = await agentReads();
    const home = homeOf(url);

    if (!reads || !home) {
      return refused(reads ? 'That is not a home directory.' : 'This pod cannot serve this read.');
    }

    return runOnce(asPane(home, reads.thinkingScript()));
  }],
  ['/commands', async(url) => {
    const reads = await agentReads();
    const home = homeOf(url);

    if (!reads || !home) {
      return refused(reads ? 'That is not a home directory.' : 'This pod cannot serve this read.');
    }

    return runOnce(asPane(home, reads.commandsScript()));
  }],
  ['/earlier', async(url) => {
    const reads = await agentReads();
    const home = homeOf(url);
    const file = url.searchParams.get('file') || '';
    const nonce = url.searchParams.get('n') || '';
    const start = Number(url.searchParams.get('start') ?? NaN);

    if (!reads || !home) {
      return refused(reads ? 'That is not a home directory.' : 'This pod cannot serve this read.');
    }
    if (!TRANSCRIPT.test(file) || file.includes('..')) {
      return refused('That is not a transcript.');
    }
    if (!NONCE.test(nonce)) {
      return refused('Bad n.');
    }
    if (!Number.isSafeInteger(start) || start < 0) {
      return refused('Bad start.');
    }

    return runOnce(asPane(home, reads.earlierScript({ file, start, nonce })));
  }],
  /*
   * What a workspace's last provisioning recorded, for a page deciding whether to do it again.
   *
   * No stamp, an unreadable one, a wrong one, a tree on a mount and a tree missing what the stamp
   * vouches for all answer with empty text, and the page provisions the way it always has. What goes
   * back is what `readyFields` validated, this pod's clock so the page can tell the stamp's age
   * without trusting its own, and whether the default share has been made, which saves the one exec
   * that would otherwise repeat on every load. See agent-reads.mjs for what a forged stamp costs and
   * what the fields' shapes do and do not keep out.
   */
  ['/ready', async(url) => {
    const workspace = url.searchParams.get('workspace') || '';
    const reads = await agentReads();

    if (!reads?.readyFields) {
      return refused('This pod cannot serve this read.');
    }
    if (!SAFE_NAME.test(workspace)) {
      return refused('That is not a workspace name.');
    }

    const { text, autoShared } = await readyStamp(workspace);
    const fields = reads.readyFields(text, workspace);

    return {
      version: VERSION, ok: true, text: fields ? JSON.stringify({ ...fields, autoShared, now: Date.now() }) : '', age: 0, stale: false, error: '',
    };
  }],
  // Who started each conversation. As root, as the exec was. Uncached because a conversation is
  // marked just before it is listed, and one with no marker is drawn as the panel's.
  ['/origins', async() => {
    const reads = await agentReads();

    return reads ? runOnce(['/bin/sh', '-c', reads.originsScript()]) : refused('This pod cannot serve this read.');
  }],
  /*
   * One conversation, from a read that began after this request: the hook's doorbell, through
   * dev-api (conversationOne). A path of its own rather than a parameter on `/conversations/now`,
   * because a service older than a parameter answers it with 200 and the whole list - which a
   * caller would fold in as the one conversation - where one older than a path answers 404.
   */
  ['/conversations/one', async(url) => {
    const id = url.searchParams.get('id') || '';

    if (!CONVERSATION.test(id)) {
      return { ...refused('That is not a conversation id.'), conversation: null };
    }

    return conversationOne(id, Date.now());
  }],
  /*
   * Whether a conversation's pane is running (`alive`), with the agent in it rather than a shell
   * (`agent`), and whether a message is still waiting for it to start (`queued`). Uncached: the
   * caller is deciding whether to type, queue or start, and has usually just changed one of them.
   */
  ['/conversations/pane', async(url) => {
    const id = url.searchParams.get('id') || '';

    if (!CONVERSATION.test(id)) {
      return refused('That is not a conversation id.');
    }
    const activeAdapter = adapterManager?.sessions?.get(id);
    const restoringAdapter = Boolean(adapterManager?.restoring?.has(id));

    if ((activeAdapter && !activeAdapter.closed && !activeAdapter.paused) || restoringAdapter) {
      // Attached still, and its CLI went by itself: whatever is said to it next starts one, which dev-api weighs.
      const ended = !agentUp(adapterManager, id);

      // A running chat can still hold a first message its start could not hand over (L5).
      return {
        version: VERSION,
        ok:      true,
        error:   '',
        id,
        alive:   true,
        agent:   !ended,
        ended,
        queued:  queueHolds(id),
      };
    }
    const run = await runOnce(['/bin/sh', `${ SEED }/sessions.sh`, 'pane', id]);
    const lines = run.text.split('\n').map((line) => line.trim());

    if (!run.ok || !lines.includes('@@END')) {
      return refused(run.error || 'The pane could not be asked about.');
    }

    return {
      version: VERSION,
      ok:      true,
      error:   '',
      id,
      alive:   lines.includes('alive'),
      agent:   lines.some((line) => /^child (claude|agy)\b/.test(line)),
      queued:  lines.includes('queued'),
    };
  }],
  /*
   * What a conversation's pane shows: its last `lines` lines (4 to 400), as printable text, and
   * whether there is a pane at all (`running`). The page reads a verdict off it (reviews.ts); it
   * exec'd `tmux capture-pane` itself until step A4b.
   * Uncached: it is read when somebody wants what is there now.
   */
  ['/conversations/screen', async(url) => {
    const id = url.searchParams.get('id') || '';
    const lines = Math.min(400, Math.max(4, Math.trunc(Number(url.searchParams.get('lines'))) || 60));

    if (!CONVERSATION.test(id)) {
      return refused('That is not a conversation id.');
    }
    const run = await runOnce(['/bin/sh', `${ SEED }/sessions.sh`, 'screen', id, String(lines)]);
    const end = /(?:^|\n)@@(END|NOPANE)\n*$/.exec(run.text);

    if (!run.ok || !end) {
      return refused(run.error || 'The pane could not be read.');
    }

    return {
      version: VERSION, ok: true, error: '', id, running: end[1] === 'END', text: run.text.slice(0, end.index).replace(/\n+$/, ''),
    };
  }],
  /*
   * Every workspace conversation the pod holds in any form - a running session, the record that
   * would bring one back after a restart, or the directory: `sessions.sh ids`, for dev-api's
   * housekeeping, which ends the ones whose workspace has gone. Uncached, and nothing without the
   * script's `@@END`: an answer cut off must not read as "none".
   */
  ['/conversations/held', async() => {
    const run = await runOnce(['/bin/sh', `${ SEED }/sessions.sh`, 'ids']);
    const lines = run.text.split('\n').map((line) => line.trim());

    if (!run.ok || !lines.includes('@@END')) {
      return { ...refused(run.error || 'The list did not run to the end.'), ids: [] };
    }

    return {
      version: VERSION, ok: true, error: '', ids: lines.filter((line) => CONVERSATION.test(line)),
    };
  }],
  /*
   * What the chat reads in a pane's place: the pane as it is, the MCP servers, the checkout's files,
   * a command's description, or whether a pane just started can take a message (step A5a; see
   * PANE_READS). Its own bound, the longest of those reads.
   */
  ['/conversations/read', (url) => paneRead(url), { timeoutMs: 60_000 }],
  /*
   * `/project-sessions` from a run that began after this request: one workspace's conversations as
   * `sessions.sh list` names them, including one made a moment ago by the request before this one,
   * which the cached answer may not have yet. dev-api routes a message by these titles. Shares the
   * cache, so a page's next read of `/project-sessions` has the fresh list too; and answers nothing
   * rather than an older list when the fresh run did not finish.
   */
  ['/project-sessions/now', async(url) => {
    const arrived = Date.now();
    const project = url.searchParams.get('project') || '';

    if (!PROJECT.test(project) && !MACHINE_LIST.test(project)) {
      return refused('That is not a project name.');
    }
    const held = await since(`list:${ project }`, ['/bin/sh', `${ SEED }/sessions.sh`, 'list', project], arrived);

    return held.from >= arrived && !held.error ? body(held) : refused(held.error || 'The list could not be read in time.');
  }],
];

/* ── The writes ──────────────────────────────────────────────────────────────────────────────
 *
 * Making, naming, ending and queueing for a conversation, as `POST /conversations/<verb>` with a
 * JSON body. Each runs the sessions.sh verb dev-api ran by exec, as root, which the script turns
 * into the pane's user as it always did - so a write does here exactly what it did there.
 *
 * Its exit code is the status: 0 is 200, 2 (what it was asked is not a thing it can do: a bad id,
 * a bad name) is 400, 1 (the pod says no: there is no such conversation, the queue stayed locked)
 * is 409, and anything else, or a run that did not finish, is 500. The first line it wrote to
 * stderr is the error. Never 404, which is kept for a path this service does not serve: dev-api
 * replaces a service that answers one (agentsApiDecision in dev-api/agents-api.mjs).
 */

/** A conversation's id, as conversation-id.mjs and dev-api spell it; the only id a write takes. */
// `h-` is a private workspace's (multi-user phase 3, conversation-id.mjs), and `m-` a machine workspace's (designs/machines).
const CONVERSATION = /^(agent(?:_[a-z0-9-]+)?-\d+|[phm]-[a-z0-9-]+(?:_[a-z0-9-]+)?-\d+)$/;
// A machine workspace's runs on its machine (machine-transport.mjs), never in this pod: no pane and no terminal here.
const onMachine = (id) => id.startsWith('m-');
/** A machine chat's place (A3) as /conversations/new kept it, and null for one in the pod. */
const placeOf = (id, dir) => (onMachine(id) ? JSON.parse(fs.readFileSync(`${ dir }/${ id }.machine`, 'utf8')) : null);
const machinePlace = (id, dir) => {
  const place = placeOf(id, dir);

  return place?.agent === 'workbench' ? null : place;
};
/** Where a chat of Workbench's own agent on a machine works (machine-agent.mjs): its claude is this pod's, as any other chat's is. */
const agentPlace = (id, dir = SESSIONS_DIR) => {
  try {
    const place = placeOf(id, dir);

    return place?.agent === 'workbench' ? place : null;
  } catch {
    return null;
  }
};
/** Their chats' folders here (machine-agent.mjs): root's, where this is root, since a pane's user can write in /tmp. */
const MACHINE_AGENTS = process.env.STATE_API_MACHINE_AGENTS || (process.getuid?.() === 0 ? '/run/machine-agents' : `/tmp/machine-agents-${ process.getuid?.() }`);
/** Its history here: the home its CLI's transcript is read from, which the transport fills from the machine. */
const machineCache = (id) => `${ AGENT_ROOT }/.machine-cache/${ id }`;
/** A workspace's name and where a conversation was started from, as sessions.sh checks them. */
const PROJECT = /^[a-z0-9]([a-z0-9-]{0,118}[a-z0-9])?$/;
const LOCATION = /^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$/;
const ADAPTER_MODE = /^(tmux|acp|stream-json)$/;
/** Failures answered by name (`code`), for the page to word: agy-acp-adapter.mjs's RESUME_FAILED. */
// `not-sent`: claude exited before taking the message, on its start and on one more (the stream-json adapter's).
// `in-terminal`: the chat's terminal runs, and its agent there (wake). `terminal-not-stopped`: it was to stop for the
// chat, and it is not sure that it did (stopTerminal). `signed-out`: agy is not signed in (agy-acp-adapter.mjs).
const FAILURE_CODES = new Set(['resume-failed', 'not-sent', 'start-failed', 'in-terminal', 'terminal-not-stopped', 'signed-out']);

function failureCode(e) {
  return FAILURE_CODES.has(e?.code) ? { code: e.code } : {};
}
/** A title as somebody typed it; sessions.sh keeps the first 200 characters. */
const TITLE_MAX = 1000;
/** A message or a context: a prompt is up to 64 KiB of characters (dev-api's PROMPT_MAX), in UTF-8. */
const TEXT_MAX = 1024 * 1024;
const BODY_MAX = TEXT_MAX + 64 * 1024;
/** Under REQUEST_TIMEOUT_MS, so the caller hears the script's failure rather than a dropped connection. */
const WRITE_TIMEOUT_MS = 20_000;

/**
 * One writer per conversation: a lifecycle write for an id waits for the one before it.
 *
 * Two at once for one conversation could interleave - an end that ran between a queue's check
 * that the conversation is there and its append left a message waiting for a conversation that
 * no longer existed, and a rename racing an end wrote a title into a directory being removed. In
 * order, each sees what the one before it did. `new` needs no turn: it has no id until mkdir has
 * given it one, and mkdir is what settles two of those at once, as it always has.
 */
const writers = new Map();

function oneWriter(id, fn) {
  const before = writers.get(id) || Promise.resolve();
  const mine = before.catch(() => {}).then(fn);
  const tail = mine.catch(() => {});

  writers.set(id, tail);
  tail.then(() => {
    if (writers.get(id) === tail) {
      writers.delete(id);
    }
  });

  return mine;
}

/**
 * One run as a write: `{ status, out }`, or `{ status, error }` for one that failed, its exit code
 * mapped as the section above says. `label` names it in an error that has nothing better to say.
 */
async function runMapped(argv, { label, timeoutMs = WRITE_TIMEOUT_MS, input } = {}) {
  let run;

  try {
    run = await runScript(argv, timeoutMs, input);
  } catch (e) {
    const why = String(e?.message || e);

    // The message names the argv, which for a script of its own is the whole script.
    return { status: 500, error: /did not finish/.test(why) ? `${ label } did not finish in ${ timeoutMs / 1000 }s.` : why.slice(-300) };
  }
  if (run.code === 0) {
    return { status: 200, out: run.out };
  }

  // 75, a pane's tools still being installed (terminal-tools.sh, given a time limit): a 503 to wait out, not a failure,
  // and its line is the last one, after whatever the script said on the way.
  if (run.code === 75) {
    return { status: 503, error: run.err.trim().split('\n').pop().slice(0, 300) || `${ label }: the pane's tools are still being installed` };
  }

  return {
    status: run.code === 2 ? 400 : run.code === 1 ? 409 : 500,
    error:  run.err.trim().split('\n')[0].slice(0, 300) || `${ label } exited ${ run.code }`,
  };
}

/** One sessions.sh verb as a write. */
function runWrite(args, input = undefined) {
  return runMapped(['/bin/sh', `${ SEED }/sessions.sh`, ...args], { label: `sessions.sh ${ args[0] }`, input });
}

/** What a write was asked, checked: the field's text, or a 400 to answer with. */
function field(input, name, { pattern = null, max = TITLE_MAX, required = true } = {}) {
  const value = input?.[name] ?? '';

  if (typeof value !== 'string') {
    return { bad: `${ name } is not a string.` };
  }
  if (required && !value) {
    return { bad: `There is no ${ name }.` };
  }
  if (value.length > max) {
    return { bad: `${ name } is longer than ${ max } characters.` };
  }
  if (value && pattern && !pattern.test(value)) {
    return { bad: `Bad ${ name }.` };
  }

  return { value };
}

/** The checked fields of a write, or the first refusal among them as a 400. */
function fields(input, specs) {
  const out = {};

  for (const [name, spec] of Object.entries(specs)) {
    const got = field(input, name, spec);

    if (got.bad) {
      return { refusal: { status: 400, error: got.bad } };
    }
    out[name] = got.value;
  }

  return { out };
}

/** A write about one conversation: its id checked, the verb run in its turn, its answer said. */
function aboutOne(specs, verb, answer = () => ({})) {
  return async(input) => {
    const { out, refusal } = fields(input, { id: { pattern: CONVERSATION, max: 160 }, ...specs });

    if (refusal) {
      return refusal;
    }
    const done = await oneWriter(out.id, () => verb(out, input));

    return done.status === 200 ? { status: 200, id: out.id, ...answer(out, done) } : { ...done, id: out.id };
  };
}

/** How long a fork's copy may run; dev-api waits longer for the answer (CONVERSATION_FORK_MS). */
const FORK_TIMEOUT_MS = 120_000;
/** What the fork script ends with when there is nothing to copy: the conversation's state, not a fault. */
const FORK_REFUSED = {
  NOID:         'That conversation has not said anything yet, so there is no history to fork. Ask it something first.',
  NOTRANSCRIPT: 'Its transcript is not in the agent pod any more, so there is nothing to copy.',
};
const FORK_FAILED = { NOCOPY: 'The transcript could not be copied in the agent pod.' };
/** How long `shell.sh start` may run: the bound dev-api gave the exec it replaces, less the answer's way back. */
const PANE_START_MS = 50_000;
/**
 * The most one image may be, in bytes. The page sends it through Rancher's proxy to dev-api, and
 * that proxy refuses a body over 1 MiB with a 500 (refactor-plan.md, "Found while verifying A3"),
 * so this is what fits under it; the page makes a screenshot smaller than this before sending it.
 */
const IMAGE_MAX = 1_000_000;
/** Maximum total size of a chunked attachment uploaded via `POST /conversations/image?offset=&final=`. */
const ATTACHMENT_MAX = 5_000_000;

/** What a page names a message by. */
const MESSAGE_ID = { pattern: /^[\w.-]{1,120}$/, max: 120 };

const WRITES = [
  /*
   * A new conversation: `{ workspace, location, title, adapter }`, each optional. The id is allocated here,
   * by sessions.sh's mkdir, and comes back with the title written. A conversation that was made and
   * could not be named is still made: it answers 200 with its id and the reason in `error`, since a
   * caller told "failed" would ask again and make a second.
   * `adapter` is written as `<id>.adapter` at once, and answered ('' for none).
   */
  ['/conversations/new', async(input) => {
    const { out, refusal } = fields(input, {
      workspace: { pattern: PROJECT, max: 120, required: false },
      // A private workspace's (multi-user phase 3): its id is `h-<name>-<n>`, asked of sessions.sh as `private:<name>`.
      private:   { pattern: PROJECT, max: 40, required: false },
      location:  { pattern: LOCATION, max: 48, required: false },
      title:     { required: false },
      adapter:   { pattern: ADAPTER_MODE, max: 16, required: false },
    });

    if (refusal) {
      return refusal;
    }
    // A machine workspace's: `m-<workspace>-<n>`, and where it runs, `{ id, workspace, folder }`, kept as `<id>.machine`;
    // with `agent: 'workbench'` and the machine's `name`, it is Workbench's own agent working there (machine-agent.mjs).
    const machine = input.machine ?? null;
    const { id: mid, workspace: mws, folder, name, agent } = machine || {};
    const ours = agent === 'workbench';
    const place = [mid, mws, folder].every((v) => typeof v === 'string') && /^[a-z0-9]{10}$/.test(mid) && PROJECT.test(mws) && /^[^\x00-\x1f\x7f]{1,4096}$/.test(folder)
      ? { id: mid, workspace: mws, folder, ...ours && { name, agent } }
      : null;

    if (machine && (!place || (ours && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(String(name ?? ''))))) {
      return { status: 400, error: 'machine is { id, workspace, folder }: a machine of this pod\'s, a workspace name and a path on it, and its name with an agent of Workbench\'s.' };
    }
    if (ours && out.adapter === 'acp') {
      return { status: 400, error: 'Workbench\'s agent on a machine is Claude.' };
    }
    if ([out.workspace, out.private, place].filter(Boolean).length > 1) {
      return { status: 400, error: 'A conversation is one workspace\'s: a workspace, a private workspace or a machine workspace.' };
    }
    const made = await runWrite(['new', place ? `machine:${ place.workspace }` : out.private ? `private:${ out.private }` : out.workspace, out.location]);

    if (made.status !== 200) {
      return made;
    }
    const id = made.out.trim().split('\n').pop() || '';

    if (!CONVERSATION.test(id)) {
      return { status: 500, error: `sessions.sh new answered "${ id.slice(0, 80) }", which is not a conversation.` };
    }
    const errors = [];
    let adapter = '';

    if (place) {
      writeOwned(`${ SESSIONS_DIR }/${ id }.machine`, JSON.stringify(place));
    }
    try {
      // A machine's is never the terminal's: with tmux asked, its start decides by its CLI (paneStart).
      if (out.adapter && !(place && out.adapter === 'tmux')) {
        writeAdapterFlag(id, out.adapter, SESSIONS_DIR);
        adapter = out.adapter;
      } else {
        // A reused id must not inherit its last holder's runtime: `sessions.sh new` leaves this file.
        fs.rmSync(`${ SESSIONS_DIR }/${ id }.adapter`, { force: true });
      }
    } catch (e) {
      errors.push(`It was made, and its runtime was not recorded: ${ e?.message || e }`);
    }
    let title = '';

    if (out.title) {
      const named = await oneWriter(id, () => runWrite(['rename', id, out.title]));

      if (named.status === 200) {
        title = out.title;
      } else {
        errors.push(`It was made but not named: ${ named.error }`);
      }
    }

    return {
      status: 200, id, title, adapter, ...ours && { machineAgent: agent }, ...(errors.length ? { error: errors.join(' ') } : {}),
    };
  }],
  ['/conversations/rename', aboutOne({ title: { required: false } }, ({ id, title }) => runWrite(['rename', id, title]), ({ title }) => ({ title }))],
  /*
   * Ended: its pane, its directory, its queue and its screenshots, as `sessions.sh end` does. The
   * doorbell's record of it goes too, so the next listing says it went rather than keeping it.
   */
  ['/conversations/end', aboutOne({}, async({ id }) => {
    const done = await runWrite(['end', id]);

    if (adapterManager?.has(id)) {
      await adapterManager.close(id).catch((e) => say(`end ${ id }: adapter close failed: ${ e?.message || e }`));
    }
    removeFromStructuredActiveRegistry(id, SESSIONS_DIR);

    if (done.status === 200) {
      conversationFold.newer.delete(id);
      cache.delete(`state:${ id }`);
      // After the close, so nothing writes it back; a reused id must not inherit it. A machine chat's records here go
      // too: where it ran, the byte it had (left when the machine could not be reached) and its history's copy.
      try {
        for (const f of [`sessions/${ id }.adapter`, `sessions/${ id }.cut`, `sessions/${ id }.machine`, `sessions/${ id }.machine-offset`, `.machine-cache/${ id }`]) {
          fs.rmSync(`${ AGENT_ROOT }/${ f }`, { recursive: true, force: true });
        }
      } catch (e) {
        say(`end ${ id }: its records stay: ${ e?.message || e }`);
      }
    }

    return done;
  })],
  /*
   * Rested: its agent stops and the conversation stays, as an idle one is rested (`sessions.sh rest`). The
   * listing then says `resting`, and the next start or message resumes it. A tab's "Stop the agent" and "Close".
   */
  ['/conversations/rest', aboutOne({}, async({ id }) => {
    const done = await runWrite(['rest', id]);

    if (adapterManager?.has(id)) {
      await restStructured(id, 'rest');
    }
    removeFromStructuredActiveRegistry(id, SESSIONS_DIR);

    if (done.status === 200) {
      cache.delete(`state:${ id }`);
    }

    return done;
  })],
  // Context for its next prompt, which the hook hands claude quietly (chat-hook.mjs).
  ['/conversations/context', aboutOne({ text: { max: TEXT_MAX } }, ({ id, text }) => runWrite(['stage', id], text))],
  // A message for its pane to open with, after any already waiting; `queued` is all that is waiting now. One with a
  // `messageId` is taken once, however often it is sent, and `said` answers whether it was.
  ['/conversations/queue', aboutOne(
    { text: { max: TEXT_MAX }, messageId: { ...MESSAGE_ID, required: false } },
    ({ id, text, messageId }) => runWrite(['queue', id, ...(messageId ? [messageId] : [])], text),
    (asked, done) => ({ queued: done.out }),
  )],
  ['/conversations/said', aboutOne(
    { messageId: MESSAGE_ID },
    ({ id, messageId }) => runWrite(['said', id, messageId]),
    (asked, done) => ({ said: done.out.trim() === 'yes' }),
  )],
  /*
   * What is waiting, gone: it was typed in instead, and must not be said again when the pane
   * restarts. `text` is what was typed, and only that goes; `left` says something queued after it
   * is still waiting. With no `text`, everything waiting goes.
   */
  ['/conversations/unqueue', aboutOne(
    { text: { max: TEXT_MAX, required: false } },
    ({ id, text }) => runWrite(['unqueue', id], text),
    (asked, done) => ({ left: done.out.trim() === 'left' }),
  )],
  /*
   * What its CLI starts with: `{ id, cli, model, effort, mode }`, each '' for the CLI's own default,
   * beside it for shell.sh to pass as flags on every start (launch-options.mjs). dev-api writes it the
   * moment it makes one, so it is there whoever starts the pane, and whenever.
   */
  ['/conversations/launch', aboutOne({
    cli:    { pattern: /^(claude|agy)?$/, max: 8, required: false },
    model:  { pattern: /^([A-Za-z0-9][\w.:[\]-]{0,79})?$/, max: 80, required: false },
    effort: { pattern: /^(low|medium|high|xhigh|max)?$/, max: 8, required: false },
    mode:   { pattern: /^([A-Za-z-]{1,24})?$/, max: 24, required: false },
  }, ({ id, cli, model, effort, mode }) => runWrite(['launch', id], `${ [cli, model, effort, mode].map((v) => v || '').join('\n') }\n`))],
  // Who started it, `panel` or `api`, beside it: see markSessionOrigin in agent.ts.
  ['/conversations/origin', aboutOne({ by: { pattern: /^(panel|api)$/, max: 8 } }, ({ id, by }) => runWrite(['mark', id, by]))],
  /*
   * A fork's history: `{ id, source, cli }`. `id` is the fork, already made by `new` in the same
   * workspace (or the drawer) as `source`, and not started yet - see pane-fork.mjs for why that
   * order is the whole of it. The copy is pane-fork.mjs's script, the one the page ran by exec until
   * step A4b, run here as root as the exec was; it claims the copy for the fork's pane before any
   * pane exists. Its own bound, past the one every other write has: a transcript can be tens of
   * megabytes, and the copy streams it a line at a time.
   */
  ['/conversations/fork', async(input) => {
    const { out, refusal } = fields(input, {
      id:     { pattern: CONVERSATION, max: 160 },
      source: { pattern: CONVERSATION, max: 160 },
      cli:    { pattern: /^(claude|agy)$/, max: 8, required: false },
    });

    if (refusal) {
      return refusal;
    }
    const lib = await paneForks();

    if (!lib) {
      return { status: 500, error: 'This pod cannot fork a conversation: pane-fork.mjs is not in its seed.' };
    }
    const project = lib.conversationProject(out.source);
    const own = privateWorkdir(lib, out.source);

    if (out.id === out.source || lib.conversationProject(out.id) !== project || privateWorkdir(lib, out.id) !== own) {
      return { status: 400, error: 'A fork is another conversation in the same place as the one it forks.' };
    }
    // The directory claude keeps a conversation's transcripts in is named for the pane's working
    // directory as the pane sees it, which is these paths whatever this process is pointed at.
    const workdir = project ? `/workspaces/${ project }/dashboard` : own || '/workspace/conversations';
    const agy = (out.cli || conversationFold.list?.conversations.find((c) => c.id === out.source)?.cli) === 'agy';
    const script = lib.forkScript({
      sessions:   SESSIONS_DIR,
      source:     out.source,
      target:     out.id,
      uuid:       crypto.randomUUID(),
      projectDir: agy ? '' : `${ PROJECTS_DIR }/${ workdir.replace(/\//g, '-') }`,
      brain:      agy ? `${ AGENT_ROOT }/.home/.gemini/antigravity-cli/brain` : '',
    }).join('\n');

    return oneWriter(out.id, async() => {
      let run;

      try {
        run = await runScript(['/bin/sh', '-c', script], FORK_TIMEOUT_MS);
      } catch (e) {
        // The message names the argv, which is the whole script: what matters is its end.
        const why = String(e?.message || e);

        return { status: 500, error: /did not finish/.test(why) ? `The copy did not finish in ${ FORK_TIMEOUT_MS / 1000 }s.` : why.slice(-200) };
      }
      const said = run.out.trim().split('\n').pop() || '';

      if (said === 'FORKED') {
        // The connection the original started on goes with its transcript, before anything starts the fork's pane.
        if (!lib.paneForkConnection(fs, SESSIONS_DIR, out.source, out.id)) {
          return { status: 500, error: 'The transcript was copied, but which connection it started on could not be kept.', id: out.id };
        }

        return { status: 200, id: out.id, source: out.source };
      }

      return {
        status: FORK_REFUSED[said] ? 409 : 500,
        error:  FORK_REFUSED[said] || FORK_FAILED[said] || `The fork did not finish: ${ (run.err || run.out).trim().slice(-200) || `exit ${ run.code }` }`,
        id:     out.id,
      };
    });
  }, { timeoutMs: FORK_TIMEOUT_MS + 5_000 }],
  /*
   * A conversation's pane (step A5a): a message typed into it, keys pressed in it, started
   * detached, an image written where it can be attached, and the thinking setting it starts its
   * next turn with. See "A conversation's pane" below.
   */
  ['/conversations/type', paneType],
  ['/conversations/keys', paneKeys],
  ['/conversations/start', paneStart, { timeoutMs: PANE_START_MS + 5_000 }],
  ['/conversations/image', paneImage, { raw: IMAGE_MAX }],
  ['/conversations/thinking', paneThinking],
  /*
   * The person's machines (designs/machines, step A1): machine-ssh.mjs's, each refused with 400, 409 or 422 and never
   * 401, 404 or 405, which dev-api would read as a token to mint or a process to replace (agentsApiDecision).
   */
  ['/machines/key', machineWrite('key')],
  ['/machines/password', machineWrite('password')],
  ['/machines/scan', machineWrite('scan'), { timeoutMs: 30_000 }],
  ['/machines/pin', machineWrite('pin')],
  ['/machines/check', machineWrite('check'), { timeoutMs: 40_000 }],
  ['/machines/use-key', machineWrite('useKey'), { timeoutMs: 50_000 }],
  ['/machines/folder', machineWrite('folder'), { timeoutMs: 40_000 }],
  ['/machines/remove', machineWrite('remove'), { timeoutMs: 50_000 }],
  ['/machines/terminal-end', machineWrite('terminalEnd'), { timeoutMs: 40_000 }],
  ['/machines/terminal-panes', machineWrite('terminalPanes'), { timeoutMs: 5_000 }],
];

/* ── The person's machines ──────────────────────────────────────────────────────────────────── */

/** machine-ssh.mjs's service for this pod's `<agent root>/.machines`, made once, when first wanted; null when the seed lacks it. */
let machinesServed = null;
/** How often a machine that has no record any more is looked for (machine-ssh.mjs, tidy). */
const MACHINES_TIDY_MS = Number(process.env.STATE_API_MACHINES_TIDY_MS) || 10 * 60_000;

function machinesOf() {
  machinesServed ||= seedModule('machine-ssh.mjs').then((lib) => {
    if (!lib) {
      machinesServed = null;

      return null;
    }

    return lib.machinesService({ root: `${ AGENT_ROOT }/.machines`, seed: SEED, log: say, records: lib.machinesOnRecord });
  });

  return machinesServed;
}

/** A `/machines/*` write: the service's answer, its status kept to the ones dev-api reads as a refusal. */
function machineWrite(verb) {
  return async(input) => {
    const service = await machinesOf();

    if (!service) {
      return { status: 422, error: 'This agent pod\'s seed has no machine-ssh.mjs.' };
    }
    const { status = 200, ...answer } = await service[verb](input);

    return { ...answer, status: [401, 404, 405].includes(status) ? 422 : status };
  };
}

/** pane-fork.mjs and the id grammar it is used with, loaded when first wanted. See chatReader. */
async function paneForks() {
  const [fork, ids] = await Promise.all([seedImport('pane-fork.mjs', '/conversations/fork is not served'), seedImport('conversation-id.mjs')]);

  return fork && ids ? { forkScript: fork.forkScript, paneForkConnection: fork.paneForkConnection, conversationProject: ids.conversationProject, conversationPrivate: ids.conversationPrivate } : null;
}

/**
 * A private workspace's conversation's directory as its pane sees it, `/workspace/<name>/work`, or '' for any other id
 * (multi-user phase 3, plan 2.9). Its tree is in this pod's home and has no pod of its own, so its pane has no tunnel.
 */
function privateWorkdir(ids, id) {
  const name = ids?.conversationPrivate?.(id) || '';

  return name ? `/workspace/${ name }/work` : '';
}

/**
 * Private workspace `name`'s tree, `<name>/work` in this pod's home, made as the panes' user before a pane starts in it
 * (N=41). dev-api reads the adopted pod's home read-only, so the pod makes it; and this process runs as root, where
 * shell.sh's `mkdir -p` would leave `<name>` root's, which the pane cannot write beside its tree. A folder that a root
 * mkdir already made is handed back. Nothing for '' (any other conversation).
 */
function privateTreeMade(name) {
  if (!name) {
    return;
  }
  for (const dir of [`${ AGENT_ROOT }/${ name }`, `${ AGENT_ROOT }/${ name }/work`]) {
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (e) {
      if (e?.code !== 'EEXIST') {
        throw e;
      }
    }
    if (process.getuid?.() === 0) {
      fs.chownSync(dir, PANE_UID, PANE_UID);
    }
  }
}

/* ── A conversation's pane ──────────────────────────────────────────────────────────────────
 *
 * Typing into it, pressing its keys, starting it detached, writing an image where it can be
 * attached, and the reads the chat makes in its place (step A5a, agents/docs/data-model/refactor-plan.md).
 * The page did each of these by exec until then - one WebSocket and one forked process per key
 * press, and an image went in as a hundred `printf` chunks - and dev-api typed into a pane and
 * started one the same way. Each is the same command here, run as the pane's user as the exec ran
 * it, and the page and dev-api ask for it over HTTP.
 *
 * Typing is the one a person waits on, so it is one script run and nothing before it: whether the
 * agent is in the pane at all is asked inside the send script (pane-send.mjs), where dev-api used
 * to ask `/conversations/pane` first and then exec.
 *
 * Nothing a caller sends reaches a shell as text. An id is checked against CONVERSATION and the
 * places are derived from it; keys, a message and an image travel as argv or stdin; a command's
 * file is checked to be one before it is read.
 */

/** The pane's user: every pane runs as it, its tmux server is its, and so are the files a pane writes. */
const PANE_UID = 1000;
/** The panes' home as this process reaches it, which in the pod is the `/workspace/.home` each pane is given. */
const PANE_HOME = `${ AGENT_ROOT }/.home`;
/** Where a pasted image goes, one directory per conversation (pod.ts, imagePathFor), and that place as the pane names it. */
const IMAGES_DIR = `${ AGENT_ROOT }/.images`;
const PANE_IMAGES = '/workspace/.images';
/** An image's file name: the page's timestamp and an extension, nothing that could leave the directory. */
const IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,100}\.[a-z0-9]{1,10}$/;
/** Keys in one press: the chat sends a name or two (Escape, a digit and Enter); a list is not a message. */
const KEYS_MAX = 16;
const KEY_MAX = 256;
/** A ready wait's longest, in seconds: under the time a proxy in front of the page holds a request. */
const READY_WAIT_MAX_S = 30;
/** Everyone's settings.json is one file: two changes to it at once are one writer's, whichever conversation asked. */
const SETTINGS_WRITER = 'settings.json';

/**
 * An argv run as the pane's user with the pane's home and the pane's PATH, without a shell in
 * between: setpriv, the way sessions.sh and shell.sh drop to that user, when this process is root,
 * which in the pod it is. `su` is what the page's exec used, and costs a login it does not need.
 */
function asPaneUser(argv) {
  const env = ['env', `HOME=${ PANE_HOME }`, `PATH=${ PANE_HOME }/.local/bin:${ process.env.PATH || '/usr/local/bin:/usr/bin:/bin' }`];

  return process.getuid?.() === 0 ? ['setpriv', `--reuid=${ PANE_UID }`, `--regid=${ PANE_UID }`, '--init-groups', ...env, ...argv] : [...env, ...argv];
}

/** A module the seed carries beside this one, loaded when first wanted and remembered, failure included: see chatReader. */
function seedModule(name) {
  return seedImport(name, 'what needs it does not work');
}

/** A conversation's working directory as this process reaches it: its workspace's checkout, or the drawer's shared one. */
async function paneWorkdir(id) {
  const at = agentPlace(id);

  if (at) {
    return (await seedModule('machine-agent.mjs'))?.mountedPath(at.name, at.folder) || '';
  }
  const ids = await seedModule('conversation-id.mjs');
  const project = ids?.conversationProject(id) ?? null;
  const own = ids?.conversationPrivate?.(id) || '';

  return project === null ? '' : project ? `${ WORKSPACES }/${ project }/dashboard` : `${ AGENT_ROOT }/${ own ? `${ own }/work` : 'conversations' }`;
}

/**
 * `POST /conversations/type` `{ id, text }`: the message pasted into the pane and entered, by
 * pane-send.mjs's script, and the word it ended with as `said` - SENT, or NOAGENT, NOPANE,
 * NOBUFFER, STUCK or NOTTYPED, which say why it is not with the agent. Each is a 200: the script
 * ran and that is its answer. The text goes in on stdin, so a long one is never an argument, and
 * the tmux buffer is the conversation's own, so two conversations typed into at once cannot paste
 * each other's message.
 *
 * A structured one whose agent does not run is started for the message, unless the caller sent `rests: 'say'`: that one
 * is answered RESTS and nothing was started or kept, since dev-api weighs the start first (designs/capacity, G2). With
 * `rests: 'go'` it has: what was kept for the conversation meanwhile goes first, and this message not without it.
 */
async function paneType(input) {
  return aboutOne({ text: { max: TEXT_MAX }, rests: { pattern: /^(say|go)$/, max: 3, required: false } }, async({ id, text, rests }) => {
    if (!text.trim()) {
      return { status: 400, error: 'There is nothing to type.' };
    }
    let active = adapterManager?.get(id);

    const rested = keptOn.delete(id) || rests === 'go' || atRestNow(id);

    if (rests === 'say' && active && isStructuredMode(active.adapter) && !agentUp(adapterManager, id)) {
      return { status: 200, said: 'RESTS' };
    }
    if (!active) {
      const flag = readAdapterFlag(id, SESSIONS_DIR);

      if (isStructuredMode(flag) && !await terminalRuns(id)) {
        const mgr = await getAdapterManager();

        if (mgr && mgr.hasFactory(flag)) {
          if (rests === 'say' && !agentUp(mgr, id)) {
            return { status: 200, said: 'RESTS' };
          }
          try {
            active = await mgr.attach(id, { adapter: flag, prepare: () => buildStructuredAttachOpts(id, { adapter: flag }) });
          } catch (e) {
            return { status: 500, error: String(e?.message || e), ...failureCode(e) };
          }
        }
      }
    }

    if (active && isStructuredMode(active.adapter)) {
      // SENT once the CLI has the turn or queued it, not on a timer (L3).
      try {
        const kept = rested ? await firstKept(adapterManager, id) : null;

        if (rests === 'go' && kept?.first === 'failed') {
          throw new Error(`What was kept for it before did not go: ${ kept.firstError }`);
        }
        const handed = await adapterManager.submitTurn(id, text);

        return { status: 200, said: 'SENT', ...(handed?.queued ? { queued: true } : {}) };
      } catch (e) {
        say(`type ${ id }: the CLI did not take the message: ${ e?.message || e }`);

        return { status: 500, error: String(e?.message || e), ...failureCode(e) };
      }
    }
    const lib = await seedModule('pane-send.mjs');

    if (!lib) {
      return { status: 500, error: 'This pod cannot type into a pane: pane-send.mjs is not in its seed.' };
    }
    const file = `/tmp/.say-${ crypto.randomBytes(6).toString('hex') }`;
    // Enough of the first line to be this message and not other text on the screen; see pane-send.mjs.
    const probe = typeof lib.probeForSend === 'function' ? lib.probeForSend(text) : (text.split('\n').find((l) => l.trim()) || text).trim().slice(0, 48);
    const script = [
      `cat > ${ file } || { rm -f ${ file }; echo NOBUFFER; exit 0; }`,
      `printf '%s' ${ Buffer.from(probe, 'utf8').toString('base64') } | base64 -d > ${ file }.frag`,
      ...lib.paneSendScript({
        pane: `=mc-${ id }:`, file, frag: `${ file }.frag`, events: `${ SESSIONS_DIR }/${ id }.events.jsonl`, buffer: `say-${ id }`, agent: true,
      }),
    ].join('\n');
    const done = await runMapped(asPaneUser(['/bin/sh', '-c', script]), { label: 'The send', input: text });
    const said = done.status === 200 ? done.out.trim().split('\n').pop() || '' : '';

    if (done.status === 200 && !lib.PANE_SEND_RESULTS.includes(said)) {
      return { status: 500, error: `The send ended with "${ said.slice(0, 80) }", which is not one of its answers.` };
    }

    return done.status === 200 ? { status: 200, said } : done;
  }, (asked, done) => ({ said: done.said, ...(done.queued ? { queued: true } : {}) }))(input);
}

/**
 * `POST /conversations/keys` `{ id, keys, literal }`: `tmux send-keys` into the pane, each key a
 * name tmux knows (Escape, Enter, Left) or a literal string, as the chat's own wrapper sent them;
 * with `literal` each is typed as text (`-l`), so an answer that happens to be a key's name is
 * typed rather than pressed. 409 is no such pane.
 */
async function paneKeys(input) {
  const keys = Array.isArray(input?.keys) ? input.keys : [];

  if (!keys.length || keys.length > KEYS_MAX || keys.some((k) => typeof k !== 'string' || !k || k.length > KEY_MAX)) {
    return { status: 400, error: `keys is a list of 1 to ${ KEYS_MAX } key names or strings, each up to ${ KEY_MAX } characters.` };
  }

  const literal = input?.literal === true ? ['-l'] : [];

  return aboutOne({}, ({ id }) => runMapped(asPaneUser(['tmux', 'send-keys', ...literal, '-t', `=mc-${ id }:`, '--', ...keys]), { label: 'tmux send-keys' }), () => ({ sent: keys.length }))(input);
}

function queueHolds(id) {
  try {
    return fs.statSync(`${ QUEUE_DIR }/${ id }`).size > 0;
  } catch {
    return false;
  }
}

/** `.queue/<id>` as `{ text }` or `{ error }`, under sessions.sh's lock: an unlocked read can split an append. */
async function queueRead(id) {
  if (!fs.existsSync(`${ QUEUE_DIR }/${ id }`)) {
    return { text: '' };
  }
  const script = [
    'exec 9<"$1"',
    'if command -v flock >/dev/null 2>&1 && ! flock -w 10 9; then echo "the queue stayed locked for ten seconds" >&2; exit 1; fi',
    'cat "$1/$2" 2>/dev/null',
    'echo @@END',
  ].join('\n');
  const done = await runMapped(['/bin/sh', '-c', script, 'queue-read', QUEUE_DIR, id], { label: 'The queue read' });

  if (done.status !== 200) {
    return { error: done.error };
  }

  return done.out.endsWith('@@END\n') ? { text: done.out.slice(0, -'@@END\n'.length) } : { error: 'The queue read did not run to its end.' };
}

/** Chats woken from their rest by less than a message, which still have to be given what was kept for them. */
const keptOn = new Set();

/** Each hand-over of a queue under way, by conversation: a start and a message that wakes the agent may both see to it. */
const firsts = new Map();

/**
 * What the CLI has been given of a queue and is not out of it yet, noted beside it at once. Taking it out is a script's
 * run, seconds on a full machine, and an agents-api that ended meanwhile would give the same message again.
 */
const handedFile = (id) => `${ QUEUE_DIR }/.${ id }.handed`;
const handedMark = (text) => `${ text.length } ${ crypto.createHash('sha256').update(text).digest('hex') }`;

/** The queue without what the CLI already had when the last agents-api ended, which is taken out now. */
async function queueUnhanded(id) {
  const queued = await queueRead(id);
  let mark = '';

  try {
    mark = fs.readFileSync(handedFile(id), 'utf8').trim();
  } catch { /* Nothing is noted, as nearly always. */ }
  if (queued.error || !mark) {
    return queued;
  }
  const had = queued.text.slice(0, Number(mark.split(' ')[0]) || 0);

  if (had && handedMark(had) === mark) {
    const taken = await runWrite(['unqueue', id], had);

    if (taken.status !== 200) {
      return { error: `what it was given before could not be taken out: ${ taken.error }` };
    }
  }
  fs.rmSync(handedFile(id), { force: true });

  return queueRead(id);
}

function startFirstMessage(mgr, id) {
  if (!firsts.has(id)) {
    firsts.set(id, handFirstMessage(mgr, id).finally(() => firsts.delete(id)));
  }

  return firsts.get(id);
}

/** What was kept for a conversation at rest, given to the agent that was woken before anything else, as it came first. */
async function firstKept(mgr, id) {
  return queueHolds(id) ? startFirstMessage(mgr, id) : { first: 'none' };
}

/**
 * A structured start's queued first message, unqueued (only the bytes read) once the CLI has it; a failed hand-over
 * leaves it queued (L4). `first`: `sent`, `none` or `failed` with `firstError`.
 */
async function handFirstMessage(mgr, id) {
  const queued = await queueUnhanded(id);

  if (queued.error) {
    say(`start ${ id }: the queued first message was not read: ${ queued.error }`);

    return { first: 'failed', firstError: queued.error };
  }
  if (!queued.text.trim()) {
    return { first: 'none' };
  }
  try {
    await mgr.submitTurn(id, queued.text.trim());
  } catch (e) {
    const why = String(e?.message || e);

    say(`start ${ id }: the queued first message was not handed to the CLI, and stays queued: ${ why }`);

    return { first: 'failed', firstError: why };
  }
  try {
    writeOwned(handedFile(id), handedMark(queued.text));
  } catch (e) {
    say(`start ${ id }: that its message was given could not be noted: ${ e?.message || e }`);
  }
  const taken = await runWrite(['unqueue', id], queued.text);

  if (taken.status === 200) {
    fs.rmSync(handedFile(id), { force: true });
  } else {
    say(`start ${ id }: the first message was handed to the CLI and is still queued: ${ taken.error }`);
  }

  return { first: 'sent' };
}

/**
 * The runtime a start runs: the flag if there is one; else `asked` if it never ran (no `.id`, no `.panes/<id>`);
 * else tmux. `write`: write the flag. `ignored`: why `asked` was not followed.
 */
function startAdapterOf(id, asked, sessions = SESSIONS_DIR) {
  if (fs.existsSync(`${ sessions }/${ id }.adapter`)) {
    const flagged = readAdapterFlag(id, sessions);

    return { adapter: flagged, write: false, ignored: asked && asked !== flagged ? `it runs ${ flagged }` : '' };
  }
  if (!asked) {
    return { adapter: 'tmux', write: false, ignored: '' };
  }
  if (fs.existsSync(`${ sessions }/${ id }.id`) || fs.existsSync(`${ chatDir(sessions) }/.panes/${ id }`)) {
    return { adapter: 'tmux', write: false, ignored: asked === 'tmux' ? '' : 'it has run in the terminal' };
  }

  return { adapter: asked, write: true, ignored: '' };
}

/**
 * `POST /conversations/start` `{ id, cli, adapter }`: the conversation started, detached.
 *
 * In the terminal, by `shell.sh <id> <workdir> <home> start <tunnel> <cli>` as dev-api ran it by exec: a
 * workspace's conversation in its checkout with its commands tunneled into the workspace's pod (the dev-shell
 * wrapper), the drawer's in the directory they share with no tunnel. `cli` is the program for one that has never
 * run; none leaves it to the pane's own record. Idempotent, as shell.sh is: a running pane is left.
 *
 * Or structured, per startAdapterOf. Answers `adapter` (what runs), `fallback` (why not structured) and `first`.
 */
async function paneStart(input) {
  return aboutOne({
    cli:     { pattern: /^(claude|agy)$/, max: 8, required: false },
    adapter: { pattern: ADAPTER_MODE, max: 16, required: false },
  }, async({ id, cli, adapter }) => {
    const ids = await seedModule('conversation-id.mjs');

    if (!ids) {
      return { status: 500, error: 'This pod cannot start a pane: conversation-id.mjs is not in its seed.' };
    }
    const project = ids.conversationProject(id);
    const own = ids.conversationPrivate?.(id) || '';

    try {
      privateTreeMade(own);
    } catch (e) {
      return { status: 500, error: `The tree of private workspace ${ own } could not be made: ${ e?.message || e }` };
    }
    let decided = startAdapterOf(id, adapter);
    let fallback = '';

    // A machine's runs structured, on its machine, by its CLI (spec C12).
    if (onMachine(id) && !isStructuredMode(decided.adapter)) {
      decided = { adapter: (cli || (await readValidLaunch(id, SESSIONS_DIR))?.cli) === 'agy' ? 'acp' : 'stream-json', write: true, ignored: '' };
    }

    if (decided.ignored) {
      say(`start ${ id }: asked for ${ adapter }, which is ignored: ${ decided.ignored }`);
    }
    if (isStructuredMode(decided.adapter) && await terminalRuns(id)) {
      // shell.sh leaves a running pane as it is.
      decided = { adapter: 'tmux', write: false, ignored: '' };
    }
    if (isStructuredMode(decided.adapter)) {
      const mgr = await getAdapterManager();

      if (mgr && mgr.hasFactory(decided.adapter)) {
        if (decided.write) {
          writeAdapterFlag(id, decided.adapter, SESSIONS_DIR);
        }
        // Clear any stale tmux pane record left by a previous holder of a reused conversation id.
        await fs.promises.unlink(`${ PANES_DIR }/${ id }`).catch(() => {});

        try {
          // A start on one already running in this mode prepares nothing: there is nothing to start.
          await mgr.attach(id, {
            adapter: decided.adapter,
            prepare: () => buildStructuredAttachOpts(id, {
              adapter: decided.adapter,
              cli:     decided.adapter === 'acp' ? 'agy' : 'claude',
              project,
            }),
          });
        } catch (e) {
          const why = String(e?.message || e);
          const first = queueHolds(id) ? { first: 'failed', firstError: why } : { first: 'none' };

          say(`start ${ id }: ${ decided.adapter } did not start${ e?.code ? ` (${ e.code })` : '' }: ${ why }`);

          return {
            status: 500, error: why, adapter: decided.adapter, ...first, ...failureCode(e),
          };
        }
        const first = await startFirstMessage(mgr, id);

        cache.delete('states-all');
        conversationFold.factsAt = 0;

        return { status: 200, adapter: decided.adapter, ...first };
      }
      // Never this pod's terminal in its place: that would run a machine's conversation here.
      if (onMachine(id)) {
        return { status: 409, error: `This agent pod cannot run ${ decided.adapter } conversations, so none on a machine either.` };
      }
      // The flag says what runs (L16).
      fallback = mgr ? `this pod cannot run ${ decided.adapter } conversations` : 'this pod has no structured chat adapters';
      say(`start ${ id }: ${ fallback }, so it starts in the terminal`);
      writeAdapterFlag(id, 'tmux', SESSIONS_DIR);
    } else if (decided.write) {
      writeAdapterFlag(id, decided.adapter, SESSIONS_DIR);
    }
    // The pane's own places, which is what shell.sh is given and records, whatever this process is pointed at.
    const where = project
      ? [`/workspaces/${ project }/dashboard`, '/workspace/.home', 'start', `/workspaces/${ project }/bin/dev-shell`]
      : [privateWorkdir(ids, id) || '/workspace/conversations', '/workspace/.home', 'start', ...(cli ? [''] : [])];
    const done = await runMapped(['/bin/sh', `${ SEED }/shell.sh`, id, ...where, ...(cli ? [cli] : [])], { label: 'shell.sh start', timeoutMs: PANE_START_MS });

    return done.status === 200 ? {
      ...done, adapter: 'tmux', first: 'none', ...(fallback ? { fallback } : {}),
    } : done;
  }, (asked, done) => ({
    started:  true,
    adapter:  done.adapter,
    first:    done.first,
    ...(done.firstError ? { firstError: done.firstError } : {}),
    ...(done.fallback ? { fallback: done.fallback } : {}),
  }))(input);
}

/**
 * `POST /conversations/image?id=&name=[&offset=&final=]` with the file's bytes as the body, up to
 * IMAGE_MAX per request (and up to ATTACHMENT_MAX across chunks): written as `.images/<id>/<name>`
 * by the pane's user, where `sessions.sh end` and `sweep-images` find it, and `path` is that file
 * as the pane names it, for the message. A conversation that is not there has nowhere to put one (409).
 */
async function paneImage(input) {
  return aboutOne({ name: { pattern: IMAGE_NAME, max: 120 } }, async({ id, name }, asked) => {
    const bytes = asked.bytes;

    if (!bytes?.length) {
      return { status: 400, error: 'There is no image: send its bytes as the body.' };
    }
    if (!fs.existsSync(`${ SESSIONS_DIR }/${ id }`)) {
      return { status: 409, error: `there is no conversation called ${ id }` };
    }
    const dir = `${ IMAGES_DIR }/${ id }`;
    const hasOffset = asked.offset !== undefined && asked.offset !== '';

    if (!hasOffset) {
      // Written beside itself and moved into place, so a half-written file is never what a message names.
      const done = await runMapped(asPaneUser(['/bin/sh', '-c', 'mkdir -p "$1" && cat > "$1/.$2.part" && mv -f "$1/.$2.part" "$1/$2" && wc -c < "$1/$2"', 'image', dir, name]), {
        label: 'The image write', input: bytes,
      });

      if (done.status === 200 && Number(done.out.trim()) !== bytes.length) {
        return { status: 500, error: `The image landed as ${ done.out.trim() || 'nothing' } bytes of ${ bytes.length }.` };
      }

      return done.status === 200 ? { ...done, writtenBytes: bytes.length } : done;
    }

    if (!/^\d+$/.test(String(asked.offset))) {
      return { status: 400, error: 'offset must be a non-negative integer.' };
    }
    const offset = Number(asked.offset);
    const rawFinal = asked.final === undefined || asked.final === '' ? '0' : String(asked.final);

    if (rawFinal !== '0' && rawFinal !== '1') {
      return { status: 400, error: 'final must be 0 or 1.' };
    }
    const isFinal = rawFinal === '1';

    if (offset > ATTACHMENT_MAX || offset + bytes.length > ATTACHMENT_MAX) {
      return { status: 413, error: `The attachment exceeds ${ ATTACHMENT_MAX } bytes.` };
    }
    const expectedTotal = offset + bytes.length;
    const script = offset === 0
      ? (isFinal
        ? 'mkdir -p "$1" && cat > "$1/.$2.part" && mv -f "$1/.$2.part" "$1/$2" && wc -c < "$1/$2"'
        : 'mkdir -p "$1" && cat > "$1/.$2.part" && wc -c < "$1/.$2.part"')
      : (isFinal
        ? 'p="$1/.$2.part"; [ -f "$p" ] || { echo "OFFSET_MISMATCH:missing" >&2; exit 22; }; cur=$(wc -c < "$p" | tr -d " "); [ "$cur" = "$3" ] || { echo "OFFSET_MISMATCH:$cur" >&2; exit 22; }; cat >> "$p" && mv -f "$p" "$1/$2" && wc -c < "$1/$2"'
        : 'p="$1/.$2.part"; [ -f "$p" ] || { echo "OFFSET_MISMATCH:missing" >&2; exit 22; }; cur=$(wc -c < "$p" | tr -d " "); [ "$cur" = "$3" ] || { echo "OFFSET_MISMATCH:$cur" >&2; exit 22; }; cat >> "$p" && wc -c < "$p"');
    const done = await runMapped(asPaneUser(['/bin/sh', '-c', script, 'image', dir, name, String(offset)]), {
      label: 'The attachment chunk write', input: bytes,
    });

    if (done.status !== 200) {
      const m = /OFFSET_MISMATCH:([^\s]+)/.exec(String(done.error || ''));

      if (m) {
        return { status: 409, error: `Chunk offset mismatch: expected ${ offset }, part is ${ m[1] }.` };
      }

      return done;
    }
    if (Number(done.out.trim()) !== expectedTotal) {
      return { status: 500, error: `The attachment landed as ${ done.out.trim() || 'nothing' } bytes of ${ expectedTotal }.` };
    }

    return { ...done, writtenBytes: expectedTotal, finalized: isFinal };
  }, ({ id, name }, done) => ({
    path:  `${ PANE_IMAGES }/${ id }/${ name }`,
    bytes: Number(done?.writtenBytes ?? input.bytes.length),
    ...(done?.finalized === false ? { finalized: false } : {}),
  }))(input);
}

/** What changes the thinking setting, as the chat's exec ran it, now with a file that is not there yet taken as empty. */
const THINKING_WRITE = [
  "const fs = require('fs');",
  "const dir = process.env.HOME + '/.claude';",
  "const f = dir + '/settings.json';",
  'let s = {};',
  "try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') { console.error(f + ' could not be read: ' + e.message); process.exit(1); } }",
  "s.alwaysThinkingEnabled = process.argv[1] === 'true';",
  "try { fs.mkdirSync(dir, { recursive: true }); const to = fs.existsSync(f) ? fs.realpathSync(f) : f; fs.writeFileSync(to + '.tmp', JSON.stringify(s, null, 2) + '\\n', { mode: 0o600 }); fs.renameSync(to + '.tmp', to); } catch (e) { console.error(f + ' could not be written: ' + e.message); process.exit(1); }",
].join(' ');

/**
 * `POST /conversations/thinking` `{ id, on }`: whether claude thinks before answering, in the
 * panes' own settings.json, the key /config's "Thinking mode" flips. It is every pane's setting, so
 * the id says only who asked; claude reads it at the start of each turn.
 */
async function paneThinking(input) {
  if (typeof input?.on !== 'boolean') {
    return { status: 400, error: 'on is true or false.' };
  }
  const { out, refusal } = fields(input, { id: { pattern: CONVERSATION, max: 160 } });

  if (refusal) {
    return refusal;
  }
  const done = await oneWriter(SETTINGS_WRITER, () => runMapped(asPaneUser([process.execPath, '-e', THINKING_WRITE, String(input.on)]), { label: 'The settings write' }));

  return done.status === 200 ? { status: 200, id: out.id, on: input.on } : { ...done, id: out.id };
}

/** A command's or skill's file the chat may read the top of: under a `.claude` the commands read finds, and nothing above it. */
function commandFile(asked) {
  const file = String(asked || '');
  // The commands read runs beside the home, so a project's own `.claude` comes back relative to it.
  const named = file.startsWith('/') ? file : `/workspace/${ file }`;

  if (file.length > 400 || !/\.md$/.test(file) || file.split('/').includes('..') || !/^[A-Za-z0-9_.@+ /-]+$/.test(file)) {
    return '';
  }
  if (!/^\/workspace\/(\.home\/)?\.claude\/(commands|skills)\//.test(named)) {
    return '';
  }

  // As this process reaches the same file, which in the pod is the same path.
  return `${ AGENT_ROOT }${ named.slice('/workspace'.length) }`;
}

/**
 * What each of `GET /conversations/read`'s reads runs, as the pane's user, and how long it may take.
 *
 *   screen   the pane as it is, its last 60 lines (the chat reads a panel a command opened off it);
 *            /conversations/screen takes out what is not ASCII, and the panel's edges are box drawing
 *   mcp      `claude mcp list`, which health-checks every server, in the conversation's directory,
 *            where its local-scope servers are kept; the page's exec asked from `/` and missed those
 *   files    the checkout's files: what git tracks and has not been told to ignore, 4000 at most
 *   command  the first 40 lines of a command's or skill's file, `?path=` as the commands read named it
 *   ready    whether a pane just started can take a message: its footer drawn, `?wait=` seconds at most
 *   models   `agy models`: Antigravity's models, one `<id>\t<name>` a line, for the chat's picker (agy-model.mjs)
 *   queued   what waits for it to start, whole, for a browser it was not typed in (chat-line.ts): read, not run
 */
const PANE_READS = {
  queued: (id) => queueRead(id),
  screen: async(id) => ({ ms: 10_000, argv: ['/bin/sh', '-c', 'tmux capture-pane -p -t "=mc-$1:" 2>/dev/null | tail -n 60', 'screen', id] }),
  mcp:    async(id) => ({ ms: 50_000, argv: ['/bin/sh', '-c', 'cd "$1" 2>/dev/null || cd /; claude mcp list 2>&1', 'mcp', await paneWorkdir(id)] }),
  models: async() => ({ ms: 40_000, argv: ['/bin/sh', '-c', 'PATH="$HOME/.local/bin:$PATH" agy models 2>&1'] }),
  files:  async(id) => ({
    ms:   30_000,
    argv: ['/bin/sh', '-c', 'cd "$1" && (git ls-files --cached --others --exclude-standard 2>/dev/null || find . -type f -not -path \'*/node_modules/*\' -not -path \'*/.git/*\' | sed \'s|^./||\') | head -n 4000', 'files', await paneWorkdir(id)],
  }),
  command: async(id, url) => {
    const file = commandFile(url.searchParams.get('path'));

    return file ? { ms: 10_000, argv: ['sed', '-n', '1,40p', '--', file] } : { error: 'That is not a command or skill file.' };
  },
  ready: async(id, url) => {
    const lib = await seedModule('pane-send.mjs');
    const wait = Math.min(READY_WAIT_MAX_S, Math.max(1, Math.trunc(Number(url.searchParams.get('wait'))) || READY_WAIT_MAX_S));

    return lib ? { ms: wait * 1000 + 5_000, argv: ['/bin/sh', '-c', lib.paneReadyScript({ pane: `=mc-${ id }:`, tries: wait * 2 }).join('\n')] } : { error: 'This pod cannot wait for a pane: pane-send.mjs is not in its seed.' };
  },
};

/** `GET /conversations/read?id=&what=`: one of PANE_READS, `{ id, what, text }`, and `ready` for a ready wait. Uncached. */
async function paneRead(url) {
  const id = url.searchParams.get('id') || '';
  const what = url.searchParams.get('what') || '';

  if (!CONVERSATION.test(id)) {
    return refused('That is not a conversation id.');
  }
  if (!Object.hasOwn(PANE_READS, what)) {
    return refused(`what is one of ${ Object.keys(PANE_READS).join(', ') }.`);
  }
  const at = what === 'files' && agentPlace(id);

  if (at) {
    const [service, lib] = [await machinesOf(), await seedModule('machine-agent.mjs')];
    const text = service && lib ? await lib.machineFiles(service, at) : null;

    return text === null ? refused(`${ at.name }'s files cannot be listed now.`) : { status: 200, ok: true, id, what, text };
  }
  const asked = await PANE_READS[what](id, url);

  if (asked.error || asked.argv?.includes('')) {
    return refused(asked.error || 'This pod cannot tell where that conversation runs.');
  }
  if (!asked.argv) {
    return { status: 200, ok: true, id, what, text: asked.text };
  }
  const run = await runOnce(asPaneUser(asked.argv), asked.ms);

  return run.ok ? {
    ...run, id, what, ...(what === 'ready' ? { ready: run.text.trim().split('\n').pop() === 'READY' } : {}),
  } : run;
}

/** A request's body as bytes, up to `max`; past that, a 413 once the rest has been drained. */
function readBytes(req, max = BODY_MAX) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= max) {
        chunks.push(chunk);
      }
    });
    req.on('end', () => (size > max ? reject(Object.assign(new Error(`The body is over ${ max } bytes.`), { status: 413 })) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

/* ── One socket ─────────────────────────────────────────────────────────────────────────────
 *
 * Every read above, on a connection the browser opens once.
 *
 * The request-per-read shape this started as was already an enormous improvement on a WebSocket
 * and a forked process per read, and it hid what was still wrong: a page with a chat and a rail
 * open asks the same four questions for ever, and almost every answer is the one it already
 * had. The polling belongs in the pod, which can run the script once however many tabs are
 * watching, notice that the answer has not moved, and say nothing.
 *
 * Server-sent events over a plain long-lived response, which the apiserver's proxy streams
 * without buffering - the same thing dev-api's hub has done through it all along. Not a
 * WebSocket: there is nothing to send upstream, and `pods/proxy` upgrading is one more thing
 * that would have to be true.
 *
 * Read with `fetch` and a ReadableStream rather than EventSource, because EventSource cannot
 * set a header and the token would have had to go in the query string, where the apiserver's
 * audit log keeps it.
 */

/** How often each watcher's sources are re-read. The cache coalesces, so tabs do not multiply runs. */
const STREAM_TICK_MS = 2_000;
/** A line on the wire this often even when nothing changes, so a dead socket is visible as one. */
const STREAM_BEAT_MS = 25_000;
/** Enough for a page watching the pod, a workspace and a drawer, with room to spare. */
const MAX_WATCH = 24;

/**
 * What a watch name means, as the argv that answers it.
 *
 * The cache keys are deliberately the same strings the one-shot routes use, so a watcher and a
 * caller asking the same question share one run of the script rather than racing to do it
 * twice.
 */
async function sourceFor(name) {
  const [kind, rest] = [name.slice(0, name.indexOf(':') + 1 || name.length), name.slice(name.indexOf(':') + 1)];
  const arg = kind.endsWith(':') ? rest : '';

  if (name === 'sessions') {
    return { key: 'list', argv: ['/bin/sh', `${ SEED }/sessions.sh`, 'list'] };
  }
  if (name === 'states') {
    return { key: 'states-all', argv: ['/bin/sh', `${ SEED }/sessions.sh`, 'states-all'] };
  }
  if (name === 'queued') {
    const r = await agentReads();

    return r ? { key: 'queued', argv: ['/bin/sh', '-c', r.queuedScript()] } : null;
  }
  if (kind === 'states:' && SAFE_NAME.test(arg)) {
    return { key: `states:${ arg }`, argv: ['/bin/sh', `${ SEED }/sessions.sh`, 'states', arg] };
  }
  if (kind === 'sessions:' && SAFE_NAME.test(arg)) {
    return { key: `list:${ arg }`, argv: ['/bin/sh', `${ SEED }/sessions.sh`, 'list', arg] };
  }
  if (kind === 'report:' && WORKDIR.test(arg)) {
    const r = await agentReads();

    return r ? { key: `report:${ arg }`, argv: ['/bin/sh', '-c', r.reportScript(arg)] } : null;
  }

  return null;
}

/**
 * What counts as news, which for one of these is not the text itself.
 *
 * `states` carries, per conversation, the seconds since its transcript last moved. That number
 * changes every second on every conversation that has ever run, so comparing the raw text would
 * push the whole listing once a tick to say nothing - which is the exact failure the hub in
 * dev-api had, fixed there the same way (see SETTLED_CLOCKS in dev-api/news.mjs).
 *
 * Rounded down to five seconds, and anything past two minutes is just "a while ago". Five
 * rather than something coarser because the browser decides which dot to draw from this number
 * and its own thresholds are not mine to guess: being finer than the reader can only cost an
 * occasional push that changes nothing on screen, while being coarser would hold a dot back.
 */
function newsOfRead(name, text) {
  if (name !== 'states' && !name.startsWith('states:')) {
    return text;
  }

  return text.split('\n').map((line) => {
    const cols = line.split('\t');

    if (cols.length < 3) {
      return line;
    }
    const wrote = Number(cols[2]);

    cols[2] = !Number.isFinite(wrote) || wrote < 0 ? cols[2] : String(wrote > 120 ? 121 : wrote - (wrote % 5));

    return cols.join('\t');
  }).join('\n');
}

/**
 * An event stream: `look` now and every STREAM_TICK_MS until the reader goes, and a beat when it has written nothing for
 * a while. `look` is given `write(frame)`, which answers nothing and does nothing once the reader has gone, and `open()`.
 */
async function eventStream(req, res, hello, look) {
  res.writeHead(200, {
    'content-type':      'text/event-stream',
    'cache-control':     'no-store',
    connection:          'keep-alive',
    // The apiserver's proxy does not buffer, but anything else in the path might.
    'x-accel-buffering': 'no',
    'x-state-api':       String(VERSION),
    'x-state-seed':      seedHeader(),
    'x-state-features':  STATE_FEATURES,
  });
  res.write(`: open\n\n${ hello }`);

  let closed = false;
  let beat = Date.now();
  const write = (frame) => {
    if (!closed) {
      res.write(`data: ${ JSON.stringify(frame) }\n\n`);
      answered = beat = Date.now();
    }
  };
  const tick = async() => {
    await look(write, () => !closed);
    if (!closed && Date.now() - beat > STREAM_BEAT_MS) {
      beat = Date.now();
      res.write(': beat\n\n');
    }
  };
  const timer = setInterval(() => {
    tick().catch((e) => say(`stream tick: ${ e?.message || e }`));
  }, STREAM_TICK_MS);
  const stop = () => {
    closed = true;
    clearInterval(timer);
  };

  req.on('close', stop);
  req.on('error', stop);
  res.on('close', stop);
  res.on('error', stop);

  await tick().catch(() => {});
}

function stream(req, res, url) {
  const names = [...new Set((url.searchParams.get('watch') || '').split(',').map((n) => n.trim()).filter(Boolean))].slice(0, MAX_WATCH);
  const sent = new Map();

  return eventStream(req, res, `data: ${ JSON.stringify({ version: VERSION, watching: names }) }\n\n`, async(write, open) => {
    for (const name of names) {
      if (!open()) {
        return;
      }
      const source = await sourceFor(name).catch(() => null);

      if (!source) {
        // Said once, so a browser asking for something this pod does not know can stop asking.
        if (!sent.has(name)) {
          sent.set(name, null);
          write({ name, unknown: true });
        }
        continue;
      }

      const held = await cached(source.key, source.argv).catch(() => null);

      if (!held) {
        continue;
      }
      const answer = body(held);
      const news = `${ answer.ok ? 1 : 0 }|${ answer.error }|${ newsOfRead(name, answer.text) }`;

      if (sent.get(name) === news) {
        continue;
      }
      sent.set(name, news);
      // `age` goes out as it is: the browser wants to know how old this is, and it is not what
      // the comparison above was made on.
      write({ name, ...answer });
    }
  });
}

/**
 * `/conversations` as it changes: the whole list once (`full: true`), then only the conversations
 * whose rev moved (`changed`) and the ids that went (`gone`), each frame with the listing's `rev`.
 *
 * Its own path rather than a watch name on `/stream`, whose frames carry a script's text: these
 * carry folded records, and what counts as news is a rev, not the text. The tick reads what is
 * cached, so a stream costs no more runs of the script than `/states` already does.
 */
function conversationStream(req, res, url) {
  const workspace = url.searchParams.get('workspace') || '';
  const sent = new Map();
  let primed = false;
  let failing = null;

  return eventStream(req, res, '', async(write, open) => {
    const answer = await conversationsNow(false, workspace);

    if (!open()) {
      return;
    }
    if (!answer.ok) {
      // Said once per spell, and nothing it held is taken back: not ok is doubt, not news.
      if (answer.error !== failing) {
        failing = answer.error;
        write({
          version: VERSION, ok: false, error: answer.error, rev: answer.rev, age: answer.age,
        });
      }
    } else {
      failing = null;

      const now = new Set(answer.conversations.map((c) => c.id));
      const changed = answer.conversations.filter((c) => sent.get(c.id) !== c.rev);
      const gone = [...sent.keys()].filter((id) => !now.has(id));

      if (!primed || changed.length || gone.length) {
        write(primed ? {
          version: VERSION, ok: true, at: answer.at, rev: answer.rev, changed, gone, orphans: answer.orphans,
        } : { ...answer, full: true });
        primed = true;
        gone.forEach((id) => sent.delete(id));
        changed.forEach((c) => sent.set(c.id, c.rev));
      }
    }
  });
}

/* ── The watchdog ───────────────────────────────────────────────────────────────────────────
 *
 * The failure this cannot catch from inside is itself: a process that is up, holding the port,
 * and no longer answering. The browser would keep choosing it over the exec path that works.
 *
 * So: if something has been asked and NOT answered for WATCHDOG_MS, exit. The supervisor starts
 * a fresh one within seconds, and a service that replaces itself is strictly better than one
 * that sits there holding a port it cannot serve.
 *
 * "Asked and not answered", not "asked at all". The first version counted requests and never
 * forgot them, so once a pod had served anything, five minutes with nobody looking read exactly
 * like five minutes wedged - and the service exited. Then the supervisor started another, which
 * exited five minutes after ITS last reader. Every pod that had ever been read restarted its
 * service all night, which is the thing this comment claimed to prevent. Caught because the
 * `/served` counters kept coming back empty on a pod that had plainly served.
 *
 * Comparing the two clocks is what tells idle from wedged: everything asked has been answered
 * (idle, say nothing), or something was asked after the last answer and the gap is too wide
 * (wedged, go). Any reply counts as answering, a 401 and a 404 included - what is being watched
 * for is a process that has stopped replying at all, and a caller holding a stale token is not
 * that, and would not be helped by a restart that keeps the token.
 *
 * How long is counted in looks of its own, not read off the clock: the clock also ran through an idle
 * night before the first ask, and through a full machine keeping this process from running, and an
 * exit for either ends every structured chat for nothing.
 */
const WATCHDOG_LOOK_MS = 30_000;
/** When a request last arrived, and when one was last replied to. The pair is the liveness test. */
let lastAsked = 0;

/*
 * How many of each route has been served, for one question nothing could answer from outside.
 *
 * The whole point of this service is that reads stop being execs, and until now the only way to
 * check whether that had actually happened was to count WebSockets in somebody's browser and
 * squint at truncated URLs. These are counts and nothing else - no ids, no paths, no content -
 * and they are served without a token, because a number that says "this pod has answered 4,000
 * chat reads" tells an unauthorised caller nothing it could not infer from the service existing,
 * and withholding it costs the one diagnosis anybody actually wants.
 */
const served = Object.create(null);
let answered = Date.now();

function watchdog() {
  let looks = 0;
  let last = answered;
  const timer = setInterval(() => {
    // Nothing outstanding, or something answered since the last look: idle or slow, not wedged.
    looks = lastAsked > answered && last === answered ? looks + 1 : 0;
    last = answered;
    if (looks * WATCHDOG_LOOK_MS >= WATCHDOG_MS) {
      say(`asked ${ Math.round((Date.now() - lastAsked) / 1000) }s ago and answered nothing for ${ Math.round((Date.now() - answered) / 1000) }s; exiting for the supervisor`);
      process.exit(3);
    }
  }, WATCHDOG_LOOK_MS);

  timer.unref?.();
}

/* ── A conversation's terminal ──────────────────────────────────────────────────────────────
 *
 * Step A5b (agents/docs/data-model/refactor-plan.md): the page's terminal on a conversation, which until
 * then was the apiserver's exec subresource, opened from the browser into this pod. dev-api passes
 * the page's WebSocket through to `GET /conversations/terminal?id=&mode=&cols=&rows=` here with its
 * token, and this attaches the conversation's pane as that exec did - `shell.sh <id> <workdir> <home>
 * <mode> [<tunnel>]`, run as root as the exec ran it, which drops to the pane's user itself - under a
 * PTY of its own (pty-relay.py), and relays it.
 *
 * The socket speaks what the exec subresource spoke (terminal-socket.mjs), so the page's terminal
 * changed only in where it connects: `base64.channel.k8s.io` or `v4.channel.k8s.io`, channel 0 what
 * is typed, 1 what is printed, 3 a Status saying how it ended, 4 a resize as `{"Width","Height"}`.
 * The places are derived from the id, as a pane start's are: nothing a caller sends becomes a command.
 *
 * What it adds is the end. The kubelet left an exec's process running after its socket closed, so a
 * page that went without detaching left a tmux client here until `sessions.sh reap-clients` found it.
 * A terminal here is hung up on when its socket closes: the relay closes the PTY, the client gets
 * SIGHUP and goes, and the pane carries on in tmux as it always did.
 *
 * Bounded, because each one is a process in a pod somebody is working in - about 10 MB of python
 * beside the tmux client - and past TERMINAL_MAX a new one is refused with a 429 that says so. And
 * refused outright (501), rather than half working, in a pod with no python3 to make a PTY with.
 */
const TERMINAL_MAX = Number(process.env.STATE_API_TERMINAL_MAX) || 40;
/** A ping this often, so no proxy on the way calls a quiet terminal idle. The browser answers it itself. */
const TERMINAL_PING_MS = 30_000;
/** What is held from the socket before a frame is whole. A paste is far under it; anything past it is not a terminal's. */
const TERMINAL_FRAME_MAX = 4 * 1024 * 1024;
/** How long a relay told to go has before it is killed: its own grace for the pane is two seconds. */
const TERMINAL_KILL_MS = 5_000;
const PTY_RELAY = `${ SEED }/pty-relay.py`;
/** Every terminal open now, for the bound, `/served` and a restart that has to close them. */
const terminals = new Set();
let ptyChecked = { at: 0, why: '' };

/**
 * Why this pod cannot give a terminal a PTY, or '' when it can: the relay in the seed and a python3
 * on the PATH. Remembered, and a failure asked about again after a minute, so a pod that gets one
 * starts serving without a restart.
 */
function ptyMissing() {
  if (ptyChecked.at && (!ptyChecked.why || Date.now() - ptyChecked.at < 60_000)) {
    return ptyChecked.why;
  }
  const onPath = (name) => (process.env.PATH || '/usr/local/bin:/usr/bin:/bin').split(':').some((dir) => {
    try {
      fs.accessSync(`${ dir }/${ name }`, fs.constants.X_OK);

      return true;
    } catch {
      return false;
    }
  });
  const why = !fs.existsSync(PTY_RELAY) ? `${ PTY_RELAY } is not in its seed` : !onPath('python3') ? 'there is no python3 on its PATH' : '';

  if (why && why !== ptyChecked.why) {
    say(`terminals are refused: ${ why }`);
  }
  ptyChecked = { at: Date.now(), why };

  return why;
}

/** An upgrade refused as every answer here is: its status, a JSON error and this version, and the connection closed. */
function refuseUpgrade(socket, status, error) {
  const text = JSON.stringify({ version: VERSION, ok: false, error });

  answered = Date.now();
  try {
    socket.end([
      `HTTP/1.1 ${ status } ${ http.STATUS_CODES[status] || 'Refused' }`,
      'content-type: application/json',
      'cache-control: no-store',
      `x-state-api: ${ VERSION }`,
      `x-state-features: ${ STATE_FEATURES }`,
      `content-length: ${ Buffer.byteLength(text) }`,
      'connection: close',
      '',
      text,
    ].join('\r\n'));
  } catch {
    socket.destroy();
  }
}

/**
 * `GET /conversations/terminal` asked as an upgrade: checked, counted and answered with the 101, or
 * refused with a status dev-api turns into a close code the page can show (terminal-socket.mjs,
 * terminalRefusal). Any other path asked as an upgrade is the 404 every unknown path gets, with this
 * version on it: that is how dev-api tells a service started before this route from one that is down.
 */
async function terminalUpgrade(req, socket, head) {
  const url = new URL(req.url || '/', 'http://pod');
  const path = url.pathname.replace(/\/+$/, '');
  // A terminal on one of the person's machines (designs/machines, step A2): the same socket, a tab's tmux session
  // there in place of a pane here, and counted against the same TERMINAL_MAX.
  const machine = path === '/machines/terminal';

  if ((!machine && path !== '/conversations/terminal') || req.method !== 'GET') {
    return refuseUpgrade(socket, 404, 'No such path.');
  }
  if (!allowed(req)) {
    return refuseUpgrade(socket, 401, 'No.');
  }
  served[`WS ${ path }`] = (served[`WS ${ path }`] || 0) + 1;
  const key = String(req.headers['sec-websocket-key'] || '');

  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    return refuseUpgrade(socket, 400, 'This is a WebSocket: ask for it with an Upgrade.');
  }
  const id = url.searchParams.get(machine ? 'session' : 'id') || '';

  if (!machine && !CONVERSATION.test(id)) {
    return refuseUpgrade(socket, 400, 'Bad id.');
  }
  if (!machine && onMachine(id)) {
    return refuseUpgrade(socket, 409, 'A machine workspace\'s conversation runs on its machine, so it has no terminal here.');
  }
  const [frames, shared, ids] = await Promise.all(['ws-frame.mjs', 'terminal-socket.mjs', 'conversation-id.mjs'].map(seedModule));
  const service = machine && await machinesOf();

  if (!frames || !shared || !ids) {
    return refuseUpgrade(socket, 501, 'This pod cannot serve a terminal: ws-frame.mjs, terminal-socket.mjs or conversation-id.mjs is not in its seed.');
  }
  if (machine && !service) {
    return refuseUpgrade(socket, 501, 'This agent pod\'s seed has no machine-ssh.mjs.');
  }
  const ask = shared.terminalAsk(url.searchParams);

  if (ask.bad) {
    return refuseUpgrade(socket, 400, ask.bad);
  }
  if (terminals.size >= TERMINAL_MAX) {
    return refuseUpgrade(socket, 429, `There are already ${ terminals.size } terminals open in the agent pod, the most it holds: close one and reconnect.`);
  }
  const missing = ptyMissing();

  if (missing) {
    return refuseUpgrade(socket, 501, `This agent pod cannot give a terminal a PTY: ${ missing }.`);
  }
  if (socket.destroyed) {
    return;
  }
  try {
    privateTreeMade(ids.conversationPrivate?.(id) || '');
  } catch (e) {
    return refuseUpgrade(socket, 500, `The tree of this private workspace could not be made: ${ e?.message || e }`);
  }
  if (adapterManager) {
    try {
      await adapterManager.handoffToTmux(id);
    } catch (e) {
      say(`terminal ${ id }: adapter handoff failed: ${ e?.message || e }`);
    }
    if (socket.destroyed) {
      return;
    }
  }
  // A place on the machine's connection, or why there is none: 503 while it connects (the page asks again), 409 for
  // a refusal and its fix. Answered at once, inside dev-api's wait for the upgrade; held until the socket closes.
  const to = machine ? service.terminal(Object.fromEntries(url.searchParams)) : null;

  if (to && to.status !== 200) {
    return refuseUpgrade(socket, to.status, to.error);
  }
  to && socket.once('close', to.release);
  const protocol = shared.terminalProtocols(req.headers['sec-websocket-protocol'])[0] || '';

  socket.write(frames.handshakeResponse(key, (input) => crypto.createHash('sha1').update(input).digest('base64'), {
    'Sec-WebSocket-Protocol': protocol, 'X-State-Api': String(VERSION), 'X-State-Seed': seedHeader(), 'X-State-Features': STATE_FEATURES,
  }));
  answered = Date.now();
  openTerminal(socket, head, {
    id, project: ids.conversationProject(id), own: privateWorkdir(ids, id), ...ask, binary: protocol === shared.TERMINAL_V4, frames, shared, machine: to,
  });
}

/**
 * What the page sends on a socket: each whole message to `heard`, a ping answered, and the socket `shut` for a close, for
 * more than `max` held unread, or for a peer that ends its side with no close frame, which has gone all the same: the
 * server's sockets are half-open (http.Server), so nothing else would let go of what is behind this one.
 */
function readSocket(socket, head, {
  frames, max, larger, shut, heard,
}) {
  let held = Buffer.alloc(0);
  const joining = { opcode: 0, parts: [] };

  socket.on('data', (chunk) => {
    held = held.length ? Buffer.concat([held, chunk]) : chunk;
    let decoded;

    try {
      if (held.length > max) {
        throw new Error(larger);
      }
      decoded = frames.decodeFrames(held);
    } catch (e) {
      return shut(1009, String(e?.message || e));
    }
    held = decoded.rest;
    const { messages, control } = frames.joinFrames(decoded.frames, joining);

    for (const frame of control) {
      if (frame.opcode === frames.OP_PING) {
        try {
          socket.write(frames.encodeFrame(frames.OP_PONG, frame.payload));
        } catch { /* gone */ }
      } else if (frame.opcode === frames.OP_CLOSE) {
        // Answered with the code it came with, as a close is.
        const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1000;

        return shut(code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code) ? code : 1000);
      }
    }
    messages.forEach(heard);
  });
  socket.on('error', () => {});
  socket.on('end', () => shut(1001, 'the other end went'));
  if (head?.length) {
    socket.unshift(head);
  }
}

/** A resize as the exec subresource sends it, `{"Width":120,"Height":40}`, as the relay takes it; '' for anything else. */
function resizeLine(data) {
  let size;

  try {
    size = JSON.parse(data.toString('utf8'));
  } catch {
    return '';
  }
  const ok = (n) => Number.isInteger(n) && n >= 1 && n <= 1000;

  return ok(size?.Width) && ok(size?.Height) ? `${ size.Width } ${ size.Height }\n` : '';
}

/**
 * One terminal: the pane attached under the relay, and the socket relayed both ways as it arrives.
 * Nothing is held back: a keystroke is written to the relay in the frame it came in, and what the
 * relay prints goes out in the chunk it was read in, so typing costs one hop more than the exec did.
 */
function openTerminal(socket, head, {
  id, project, own = '', mode, cols, rows, binary, frames, shared, machine = null,
}) {
  // The pane's own places, as a pane start gives them (paneStart): what shell.sh is given and records.
  const places = project
    ? [`/workspaces/${ project }/dashboard`, '/workspace/.home', mode, `/workspaces/${ project }/bin/dev-shell`]
    : [own || '/workspace/conversations', '/workspace/.home', mode];
  // The exec ran with the container's environment; this process's own settings are none of the pane's business.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('STATE_API_')));
  const term = {
    id, socket, alive: true, at: Date.now(), restart: null,
  };
  let child;

  socket.setNoDelay(true);
  terminals.add(term);
  try {
    /*
     * A process group of its own (`detached`), so the relay goes when this process lets it go and not
     * before. `state-api.sh stop` signals the supervisor's whole group; a relay in it would hang its pane
     * up and exit before this had told the page the service is restarting, and the page would read
     * that as the shell having ended. Out of the group it is let go by closeTerminals, or by its stdin
     * closing if this process dies without getting there.
     */
    // A machine's is ssh, as a client of the machine's master (machine-ssh.mjs, terminal), with nothing of this
    // process's environment but its PATH and HOME.
    child = spawn('python3', ['-I', '-S', PTY_RELAY, String(cols), String(rows), '--', ...(machine ? ['ssh', ...machine.argv] : ['/bin/sh', `${ SEED }/shell.sh`, id, ...places])], {
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'], env: { ...(machine?.env || env), TERM: 'xterm-256color' }, detached: true,
    });
  } catch (e) {
    child = null;
    say(`terminal ${ id }: the relay could not start: ${ e?.message || e }`);
  }

  const send = (frame) => {
    if (!term.alive) {
      return true;
    }
    try {
      return socket.write(frame);
    } catch {
      return true;
    }
  };

  /*
   * The relay told to go: its stdin closed, which hangs the pane up (pty-relay.py), and killed if it
   * has not gone in TERMINAL_KILL_MS. The pane itself is tmux's and carries on.
   */
  let going = false;
  const letGo = () => {
    if (going || !child || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    going = true;
    for (const pipe of [child.stdin, child.stdio[3]]) {
      try {
        pipe.end();
      } catch { /* already closed */ }
    }
    const kill = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch { /* already gone */ }
    }, TERMINAL_KILL_MS);

    kill.unref?.();
    child.once('exit', () => clearTimeout(kill));
  };

  // Said once: the Status (how it ended, or why it is being let go), then the close, then the relay let go.
  const shut = (code, reason = '', status = null) => {
    if (!term.alive) {
      return;
    }
    if (status) {
      send(frames.channelFrame(binary, 3, JSON.stringify(status)));
    }
    try {
      socket.end(frames.closeFrame(code, shared.terminalReason(reason)));
    } catch { /* gone */ }
    term.alive = false;
    terminals.delete(term);
    clearInterval(ping);
    letGo();
    setTimeout(() => socket.destroy(), 2_000).unref?.();
  };

  // What a restart of this service says to the page: going, and to ask again in a second.
  term.restart = () => shut(shared.TERMINAL_CLOSE_RESTART, 'agents-api is restarting', shared.terminalStatus({
    message: 'The agent pod\'s terminal service is restarting; trying again.', reason: 'ServiceUnavailable', code: 503, retryAfterSeconds: 1,
  }));
  const ping = setInterval(() => send(frames.encodeFrame(frames.OP_PING)), TERMINAL_PING_MS);

  ping.unref?.();

  if (!child) {
    shut(1011, 'The terminal could not start.', shared.terminalStatus({ message: 'The terminal could not start in the agent pod.' }));

    return;
  }

  // What the relay prints, a frame per read; held at the relay while the socket is behind.
  let behind = false;

  child.stdout.on('data', (chunk) => {
    if (!send(frames.channelFrame(binary, 1, chunk)) && !behind) {
      behind = true;
      child.stdout.pause();
      socket.once('drain', () => {
        behind = false;
        child.stdout.resume();
      });
    }
  });
  // The relay's own complaints (it could not run the command, say), kept for the Status.
  let complained = '';

  child.stderr.on('data', (chunk) => {
    complained = `${ complained }${ chunk }`.slice(-400);
  });
  child.on('error', (e) => {
    say(`terminal ${ id }: ${ e?.message || e }`);
    shut(1011, 'The terminal could not start.', shared.terminalStatus({ message: `The terminal could not start in the agent pod: ${ e?.message || e }` }));
  });
  for (const pipe of [child.stdin, child.stdio[3]]) {
    pipe.on('error', () => {});
  }
  // `close`, not `exit`: by then everything it printed has been sent.
  child.on('close', (code, signal) => {
    const exit = code ?? (signal ? 128 + (os.constants.signals[signal] || 0) : 1);
    const why = complained.trim().split('\n').pop() || '';

    // ssh's 255 is the connection gone: tmux kept the session, so the page asks again and reattaches (T3); with no
    // tmux the shell went with it, and that is said, with nothing to ask again for (T8).
    if (machine && exit === 255) {
      return shut(machine.tmux ? shared.TERMINAL_CLOSE_RESTART : shared.TERMINAL_CLOSE_ENDED, 'the connection to the machine dropped', shared.terminalStatus(machine.tmux
        ? { message: 'The connection to the machine dropped; trying again.', reason: 'ServiceUnavailable', code: 503, retryAfterSeconds: 2 }
        : { message: 'The connection to the machine dropped, and with no tmux there the shell ended with it.', exitCode: exit }));
    }
    shut(shared.TERMINAL_CLOSE_ENDED, exit ? `exit ${ exit }` : '', exit === 0
      ? shared.terminalStatus({ ok: true })
      : shared.terminalStatus({ message: `command terminated with non-zero exit code: ${ exit }${ why ? ` (${ why })` : '' }`, exitCode: exit }));
  });

  // What the page sends: typing on channel 0, a resize on channel 4.
  let full = false;

  socket.on('close', () => {
    term.alive = false;
    terminals.delete(term);
    clearInterval(ping);
    letGo();
  });
  readSocket(socket, head, {
    frames,
    max:    TERMINAL_FRAME_MAX,
    larger: 'a frame larger than a terminal takes',
    shut,
    heard(message) {
      const got = frames.channelMessage(message.opcode, message.payload);

      if (got?.channel === 0 && got.data.length && !child.stdin.write(got.data) && !full) {
        // The pane is not taking it as fast as it comes: stop reading the socket until it has.
        full = true;
        socket.pause();
        child.stdin.once('drain', () => {
          full = false;
          socket.resume();
        });
      } else if (got?.channel === 4) {
        const line = resizeLine(got.data);

        if (line) {
          child.stdio[3].write(line);
        }
      }
    },
  });
}

/** Every open terminal told the service is going, so the page reopens it on the next one rather than calling it ended. */
function closeTerminals() {
  for (const term of [...terminals]) {
    term.restart?.();
  }
}

/* ── A conversation's chat, pushed ─────────────────────────────────────────────────────────
 *
 * Step A5c (agents/docs/data-model/refactor-plan.md). An open chat was a poll: every 1.5 seconds the page
 * asked `/chat` from the offset it held, through dev-api, and this ran the chat's read for each ask -
 * about forty a minute per open chat, with nothing new in nearly all of them. Now the page opens a
 * WebSocket that dev-api passes through to `GET /conversations/chat?id=&off=&soff=&sub=&proj=&home=&cli=`
 * here, and this runs the same read (chat-read.mjs, as the pane's user, its hook section checked by
 * chatOfGeneration as `/chat`'s is) when something it reads has changed, and sends it. What goes over
 * the socket is chat-socket.mjs's to say.
 *
 * What says something changed:
 *   - the transcript, the hook's state file and the id file that names the transcript, watched
 *     (fs.watch): a line claude writes is read and on its way within CHAT_SETTLE_MS, where the poll
 *     took up to its 1.5 seconds and then a round trip;
 *   - a claude conversation's subagents' directory, watched the same way but read at most once a
 *     tick: their last lines are a list, not the conversation;
 *   - the same files' sizes and times every CHAT_TICK_MS, for a watch that missed or could not be made;
 *   - the pane every CHAT_TICK_MS, by a script of its own (chatPaneScript), for what no file says: a
 *     question drawn, a permission asked, the busy line moving;
 *   - and the whole read at least every CHAT_FULL_MS, for whatever none of those saw.
 * The whole read runs only then, or when the page asks, and is sent only when it says something the
 * last one did not. The paths watched are the read's own (its `@@FILE`) and the sessions directory
 * the read takes the hook's file from; one guessed wrong costs a trigger, which the ticks make up.
 *
 * The offsets are followed here: each read is from where the last one sent ended, and says where it
 * was asked from, so the page adds only a read that joins what it holds (readSpan, chat-frames.mjs)
 * and asks to be read from its own offset when one does not. A different transcript - the id file
 * moved to a new session, after a `/clear` or a resume - or a shorter one is read again from 0
 * before anything is sent, as the page would.
 *
 * Bounded, because each is a watch and a look on a tick in a pod somebody is working in: past
 * CHAT_MAX a new one is refused with a 429, and that page reads by asking until there is room. Reads
 * of one chat are at least CHAT_GAP_MS apart, or twice the last read's own time when that is
 * longer, so a transcript written to without a pause costs a few reads a second and no more.
 */
const CHAT_MAX = Number(process.env.STATE_API_CHAT_MAX) || 32;
/** How often the pane and the watched files' sizes are looked at: the poll this replaces read this often. */
const CHAT_TICK_MS = Number(process.env.STATE_API_CHAT_TICK_MS) || 1_500;
/** The whole read at least this often, whatever the rest says. */
const CHAT_FULL_MS = Number(process.env.STATE_API_CHAT_FULL_MS) || 15_000;
/** claude writes a turn's lines within milliseconds of each other, and they are read as one. */
const CHAT_SETTLE_MS = 30;
const CHAT_GAP_MS = 250;
/** What the page sends: an ask or a structured adapter turn command; bounded by TEXT_MAX + framing headroom. */
const CHAT_ASK_MAX = TEXT_MAX + 64 * 1024;
const CHAT_READ_MS = 25_000;
const CHAT_PANE_MS = 10_000;
/** Every chat followed now, for the bound, `/served` and a restart that has to close them. */
const chats = new Set();

/* ── Structured ProviderAdapter integration (Phase 2) ────────────────────────────────────── */

const ADAPTER_MODES = ['tmux', 'acp', 'stream-json'];
let adapterManager = null;
let adapterManagerLoading = null;

/** A file of the panes', which others read as this writes it: whole or not at all, and theirs. */
function writeOwned(file, text) {
  const tmp = `${ file }.${ process.pid }.${ crypto.randomBytes(4).toString('hex') }.tmp`;

  fs.mkdirSync(chatDir(file), { recursive: true });
  fs.writeFileSync(tmp, text);
  if (process.getuid?.() === 0) {
    try {
      fs.chownSync(tmp, PANE_UID, PANE_UID);
    } catch { /* best-effort */ }
  }
  fs.renameSync(tmp, file);
}

function isStructuredMode(mode) {
  return mode === 'acp' || mode === 'stream-json';
}

function readSessionId(id, dir = SESSIONS_DIR) {
  try {
    return fs.readFileSync(`${ dir }/${ id }.id`, 'utf8').trim();
  } catch {
    return '';
  }
}

function readAdapterFlag(id, dir = SESSIONS_DIR) {
  try {
    const raw = fs.readFileSync(`${ dir }/${ id }.adapter`, 'utf8').trim().toLowerCase();

    return ADAPTER_MODES.includes(raw) ? raw : 'tmux';
  } catch {
    return 'tmux';
  }
}

function writeAdapterFlag(id, mode, dir = SESSIONS_DIR) {
  writeOwned(`${ dir }/${ id }.adapter`, `${ mode }\n`);
  if (mode === 'tmux') {
    removeFromStructuredActiveRegistry(id, dir);
  }
}

function readStructuredActiveFile(dir = SESSIONS_DIR) {
  try {
    const raw = fs.readFileSync(`${ dir }/.structured-active.json`, 'utf8');
    const parsed = JSON.parse(raw);

    if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object') {
      return { version: 1, sessions: { ...parsed.sessions } };
    }
  } catch { /* missing or malformed */ }

  return { version: 1, sessions: {} };
}

function writeStructuredActiveFile(registry, dir = SESSIONS_DIR) {
  try {
    writeOwned(`${ dir }/.structured-active.json`, `${ JSON.stringify({ version: 1, sessions: registry.sessions || {} }, null, 2) }\n`);
  } catch { /* best-effort */ }
}

function removeFromStructuredActiveRegistry(id, dir = SESSIONS_DIR) {
  if (!id || !dir) {
    return;
  }
  const reg = readStructuredActiveFile(dir);

  if (Object.prototype.hasOwnProperty.call(reg.sessions, id)) {
    delete reg.sessions[id];
    writeStructuredActiveFile(reg, dir);
  }
}

function parseLaunchFallback(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim());
  const [cli = '', model = '', effort = '', mode = ''] = lines;

  if (!cli && !model && !effort && !mode) {
    return null;
  }

  return { cli, model, effort, mode };
}

async function readValidLaunch(id, sessionsDir = SESSIONS_DIR) {
  const launchPath = `${ sessionsDir }/${ id }.launch`;
  const [launchText, launchStat, bornText, lib] = await Promise.all([
    readSmall(launchPath),
    fs.promises.lstat(launchPath).catch(() => null),
    readSmall(`${ sessionsDir }/${ id }/.born`),
    seedModule('agent-conversations.mjs'),
  ]);

  if (!launchText) {
    return null;
  }
  const generation = typeof lib?.bornStamp === 'function' ? lib.bornStamp(bornText) : String(bornText || '').trim();

  if (generation && launchStat && Number.isFinite(Date.parse(generation)) && launchStat.mtimeMs < Date.parse(generation) - 1000) {
    return null;
  }

  return typeof lib?.launchOfFile === 'function' ? lib.launchOfFile(launchText) : parseLaunchFallback(launchText);
}

function ensureAgyTrust(cwd, home) {
  if (!cwd || !home || !fs.existsSync(home)) {
    return;
  }
  const agyDir = `${ home }/.gemini/antigravity-cli`;

  // Made before what is written in them, and the panes' user's: agy keeps its own files there, and in a folder of root's
  // it cannot (V106). One an earlier release made as root is handed back.
  for (const dir of [`${ home }/.gemini`, agyDir]) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      process.getuid?.() === 0 && fs.lchownSync(dir, PANE_UID, PANE_UID);
    } catch { /* best-effort */ }
  }
  const settingsFile = `${ agyDir }/settings.json`;
  const onboardingFile = `${ agyDir }/onboarding.json`;
  const writeJson = (file, body) => {
    try {
      writeOwned(file, `${ JSON.stringify(body, null, 2) }\n`);
    } catch { /* best-effort */ }
  };

  try {
    let settings = {};
    let readable = true;

    try {
      settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {};
    } catch (e) {
      readable = e?.code === 'ENOENT';
    }
    if (readable) {
      const trusted = Array.isArray(settings.trustedWorkspaces) ? settings.trustedWorkspaces : [];

      if (!trusted.includes(cwd)) {
        settings.trustedWorkspaces = [...trusted, cwd];
        writeJson(settingsFile, settings);
      }
    }
  } catch { /* best-effort */ }

  try {
    if (!fs.existsSync(onboardingFile)) {
      writeJson(onboardingFile, { hasSeenOnboarding: true });
    }
  } catch { /* best-effort */ }
}

let mcpPass = null;
let mcpSaid = '';
const MCP_EVERY_MS = Number(process.env.STATE_API_MCP_MS) || 60_000;

/** An earlier release's browser tunnels ended (tunnel-browser.sh): their loop outlives an update, which never restarts this pod. */
async function endBrowserTunnels() {
  const script = `${ SEED }/tunnel-browser.sh`;
  const got = fs.existsSync(script) ? await runOnce(['/bin/sh', script, AGENT_ROOT], 10_000) : { ok: true, text: '' };
  const line = got.ok ? got.text.trim().split('\n').join(', ') : `not looked for: ${ got.error }`;

  line && say(`browser tunnels: ${ line }`);
}

/**
 * Every CLI's MCP config in step with Workbench's tools (mcp-sync.mjs), as the pane user so the files stay theirs:
 * with the person's store read, or, `quick` before a chat starts, with its last answer and any hand change since. One
 * at a time (a call while one runs gets that one), and said only when the answer changes: it is names, never values.
 */
function syncMcpTools(quick) {
  mcpPass ||= (async() => {
    if (fs.existsSync(`${ SEED }/mcp-sync.mjs`)) {
      const got = await runOnce(asPaneUser(['node', `${ SEED }/mcp-sync.mjs`, 'sync', PANE_HOME, ...(quick ? ['quick'] : [])]), 30_000);
      const line = got.ok ? got.text.trim() : `not kept in step: ${ got.error }`;

      line === mcpSaid || say(`mcp tools: ${ (mcpSaid = line) }`);
    }
  })().finally(() => {
    mcpPass = null;
  });

  return mcpPass;
}

/** How long this process's first chats wait for kubectl: less than a start may take (PANE_START_MS). */
const TOOL_WAIT_MS = Number(process.env.STATE_API_TOOL_WAIT_MS) || 30_000;
let toolWait = null;

/**
 * Settles when kubectl can be run, or once TOOL_WAIT_MS has gone. terminal-tools.sh lays it out seconds after this
 * process answers; a pane waits for that in shell.sh, and without it a chat's start can read neither the person's
 * credential nor how claude connects (V102). One wait for them all, so a pod that never gets it holds up no later start.
 */
function kubectlThere() {
  const there = () => (process.env.PATH || '').split(':').some((dir) => {
    try {
      // Not merely there: it cannot be run until its download is whole.
      fs.accessSync(`${ dir }/kubectl`, fs.constants.X_OK);

      return true;
    } catch {
      return false;
    }
  });

  toolWait ||= (async() => {
    for (const until = Date.now() + TOOL_WAIT_MS; !there() && Date.now() < until;) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  })();

  return toolWait;
}

async function prepareStructuredEnv({
  cli, cwd, home, prefix,
}) {
  // runOnce's second argument is the timeout itself: as `{ timeoutMs }` it was 1 ms, and each of these was killed.
  const preflightTimeout = 5_000;

  // The pod's own folder, which only a pane's start made (shell.sh): on a fresh install a chat can come first, and one
  // started in no folder fails as `spawn ENOENT`. A workspace's is its tree, and is not made up.
  if (!prefix && cwd && !fs.existsSync(cwd)) {
    fs.mkdirSync(cwd, { recursive: true });
    process.getuid?.() === 0 && fs.chownSync(cwd, PANE_UID, PANE_UID);
  }

  await kubectlThere();
  // What shell.sh does before every pane (A5): the person's credential, then the guide rendered with it.
  for (const [script, ...args] of [['rancher-credential.sh', home], ['session-guide.sh', cwd, home, prefix]]) {
    if (home && fs.existsSync(`${ SEED }/${ script }`)) {
      await runOnce(['/bin/sh', `${ SEED }/${ script }`, ...args], preflightTimeout);
    }
  }
  // Not held up past the others' bound by a pass reading the store: the next chat has what that one finds.
  await Promise.race([syncMcpTools(true), new Promise((resolve) => setTimeout(resolve, preflightTimeout))]);
  if (cli === 'agy') {
    ensureAgyTrust(cwd, home);
  } else if (cli === 'claude') {
    if (fs.existsSync(`${ SEED }/claude-credentials.mjs`)) {
      await runOnce(asPaneUser(['node', `${ SEED }/claude-credentials.mjs`, 'pull']), preflightTimeout);
    }
    if (fs.existsSync(`${ SEED }/claude-defaults.mjs`)) {
      await runOnce(asPaneUser(['env', `TRUST_DIRS=${ cwd }`, 'node', `${ SEED }/claude-defaults.mjs`]), preflightTimeout);
    }
  }
}

/**
 * Unified builder for structured ProviderAdapter attach options, shared across
 * `paneStart`, `openAdapterChat`, `paneType`, `handoff_to_adapter`, and startup auto-reattach.
 *
 * Guarantees exact parity with `seed/shell.sh`, `seed/claude-session.sh`, and `seed/agy-session.sh`:
 *  - `.launch` model / effort / mode (respecting `.born` generation mtime)
 *  - default `--dangerously-skip-permissions` (or `--allow-dangerously-skip-permissions --permission-mode <mode>`)
 *  - `CLAUDE_CODE_SHELL_PREFIX=/workspaces/<project>/bin/dev-shell` for workspace conversations
 *  - strips `KUBERNETES_SERVICE_HOST` and `KUBERNETES_SERVICE_PORT` (security invariant I8)
 *  - sets `AGY_CLI_HIDE_ACCOUNT_INFO=1`, `CLAUDE_AFK_TIMEOUT_MS=86400000`, `MC_SESSION=<id>`
 */
async function buildStructuredAttachOpts(id, opts = {}) {
  const sessionsDir = opts.sessionsDir || SESSIONS_DIR;
  // A machine workspace's runs on its machine (A3): where, as /conversations/new kept it; its home here is the history
  // cache, and its cwd the folder there, which is where its transcript is named from.
  const place = machinePlace(id, sessionsDir);
  const home = place ? machineCache(id) : opts.home || PANE_HOME;
  const ids = await seedModule('conversation-id.mjs');
  const project = opts.project !== undefined
    ? opts.project
    : (ids?.conversationProject ? (ids.conversationProject(id) || '') : '');
  const cwd = place?.folder || opts.cwd || (await paneWorkdir(id)) || process.cwd();
  const launch = await readValidLaunch(id, sessionsDir);
  const effectiveAdapter = opts.adapter || readAdapterFlag(id, sessionsDir);
  const effectiveCli = opts.cli || launch?.cli || (effectiveAdapter === 'acp' ? 'agy' : 'claude');
  const useLaunch = Boolean(launch && (!launch.cli || launch.cli === effectiveCli));
  const model = useLaunch ? (launch.model || '') : '';
  const effort = useLaunch ? (launch.effort || '') : '';
  const launchMode = useLaunch ? (launch.mode || '') : '';

  let dangerouslySkipPermissions = true;
  let allowDangerouslySkipPermissions = false;
  let permissionMode = '';
  let mode = '';

  if (effectiveCli === 'claude') {
    if (launchMode && launchMode !== 'bypassPermissions') {
      dangerouslySkipPermissions = false;
      allowDangerouslySkipPermissions = true;
      permissionMode = launchMode;
      mode = launchMode;
    } else {
      dangerouslySkipPermissions = true;
      allowDangerouslySkipPermissions = false;
    }
  } else {
    dangerouslySkipPermissions = true;
    mode = launchMode;
  }

  const env = {
    ...process.env,
    HOME:           home,
    PATH:           `${ home }/.local/bin:${ process.env.PATH || '/usr/local/bin:/usr/bin:/bin' }`,
    MC_SESSION:     id,
    MC_SESSION_CLI: effectiveCli,
  };

  delete env.KUBERNETES_SERVICE_HOST;
  delete env.KUBERNETES_SERVICE_PORT;

  if (project) {
    env.CLAUDE_CODE_SHELL_PREFIX = `/workspaces/${ project }/bin/dev-shell`;
  } else {
    delete env.CLAUDE_CODE_SHELL_PREFIX;
  }
  if (effectiveCli === 'claude') {
    env.CLAUDE_AFK_TIMEOUT_MS = '86400000';
  } else if (effectiveCli === 'agy') {
    env.AGY_CLI_HIDE_ACCOUNT_INFO = '1';
  }

  const sessionId = readSessionId(id, sessionsDir);
  const machine = place && await machineOpts(id, place, { cli: effectiveCli, home, sessionId, sessionsDir });
  const agent = agentPlace(id, sessionsDir);
  // The guide is not written for one on a machine: its folder is there, and `words` is what it is told (session-guide.sh).
  machine || await prepareStructuredEnv({
    cli: effectiveCli, cwd, home, prefix: agent ? 'a machine' : env.CLAUDE_CODE_SHELL_PREFIX || '',
  });
  const working = agent && await agentOpts(id, agent);

  if (working?.mounted) {
    // Read over the connection at every start, on a checkout of any size.
    env.CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS = '1';
  }

  return {
    adapter:     effectiveAdapter,
    cli:         effectiveCli,
    sessionId,
    // Never a new, empty session over `<id>.id` (L15).
    ...(sessionId ? { createIfMissing: false } : {}),
    cwd,
    workdir:     cwd,
    home,
    sessionsDir,
    proj:        opts.proj || project || '',
    model,
    effort,
    mode,
    permissionMode,
    dangerouslySkipPermissions,
    allowDangerouslySkipPermissions,
    env,
    asPaneUser,
    // For a CLI that takes its tools on ACP's session/new rather than from a file (mcp-tools.mjs, SINKS' `acp`).
    mcpServers:  (await seedModule('mcp-sync.mjs'))?.acpServers(effectiveCli, home) || [],
    ...machine,
    ...working && {
      cwd: working.cwd, workdir: working.cwd, spawn: working.spawn, extraArgs: ['--append-system-prompt', working.words],
    },
  };
}

/** Workbench's own agent on a machine, ready to start: its connection, its shell and its files (machine-agent.mjs). */
async function agentOpts(id, place) {
  const [service, lib] = [await machinesOf(), await seedModule('machine-agent.mjs')];

  if (!service || !lib) {
    throw new Error('This agent pod cannot work on machines: machine-ssh.mjs or machine-agent.mjs is not in its seed.');
  }

  return lib.machineAgent({
    service, conv: id, place, base: MACHINE_AGENTS, seed: SEED, root: `${ AGENT_ROOT }/.machines`, uid: PANE_UID, log: say,
  });
}

let machineChats = null;
/** An image's type by its extension, as the page names it (chat-conversation.ts, attachImage). */
const IMAGE_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
};

/**
 * The pictures a machine chat's message names here (`/workspace/.images/<id>/<name>`, paneImage), as the CLI's blocks:
 * the machine has no such path (C8). The bytes go in the blocks only, never in the turn the page is sent. One that is
 * gone, over IMAGE_MAX or not a picture stops the message, in words.
 */
function machineImages(id, text) {
  const names = new Set([...String(text).matchAll(/\/workspace\/\.images\/([\w-]+)\/([\w-]+\.[a-z0-9]{1,10})/g)].filter((m) => m[1] === id).map((m) => m[2]));

  return [...names].map((name) => {
    const mimeType = IMAGE_TYPES[name.split('.').pop()];
    const size = fs.statSync(`${ IMAGES_DIR }/${ id }/${ name }`, { throwIfNoEntry: false })?.size;

    if (!mimeType || !(size <= IMAGE_MAX)) {
      throw new Error(!mimeType ? `${ name } is not a picture, and a chat on a machine takes only pictures.` : size ? `${ name } is ${ Math.ceil(size / 1000) } KB, over the 1 MB a picture can be.` : `${ name } is no longer here: attach it again.`);
    }

    return { data: fs.readFileSync(`${ IMAGES_DIR }/${ id }/${ name }`).toString('base64'), mimeType };
  });
}

/** A machine chat's machine, as machine-transport.mjs reaches it. */
async function machineAt(id, place) {
  const service = await machinesOf();

  machineChats = await seedModule('machine-transport.mjs');
  if (!service || !machineChats) {
    throw new Error('This agent pod cannot reach machines: machine-ssh.mjs or machine-transport.mjs is not in its seed.');
  }

  return { service, machine: place.id, conv: id, spawn };
}

/** Its CLI's transcript copied from the machine into `home` (spec 4): what its history, rested or not, is read from. */
function machineCopy(at, place, cli, sessionId, home) {
  const logs = `.gemini/antigravity-cli/brain/${ sessionId }/.system_generated/logs`;

  return sessionId && machineChats.machineHistory(at, home, cli === 'agy'
    ? [`${ logs }/transcript_full.jsonl`, `${ logs }/transcript.jsonl`]
    : [`.claude/projects/${ place.folder.replace(/[^A-Za-z0-9]/g, '-') }/${ sessionId }.jsonl`]);
}

/**
 * A machine chat's attach options (A3, spec D5 and C3): its CLI started or attached to on the machine through
 * machine-transport.mjs, as a process made per start; no pod user, no shell prefix, no pod connection; its history
 * copied into `home` first, and agy's lock asked of the machine.
 */
async function machineOpts(id, place, { cli, home, sessionId, sessionsDir }) {
  const at = await machineAt(id, place);
  const offsetFile = `${ sessionsDir }/${ id }.machine-offset`;
  let kept;

  try {
    // What the chat had drawn when an agents-api let go of it, as of the byte beside it (machine-transport.mjs; C9).
    kept = JSON.parse(fs.readFileSync(offsetFile, 'utf8').split('\n')[1]);
  } catch {}

  fs.mkdirSync(home, { recursive: true });
  await machineCopy(at, place, cli, sessionId, home);
  const models = (await seedModule('claude-defaults.mjs'))?.CLAUDE_MODELS;

  return {
    machine:    true,
    // Nothing of the pod's tools reaches a machine (mcp-tools.mjs EXCLUDED, spec M10).
    mcpServers: [],
    kept,
    asPaneUser: null,
    isLockHeld: (lock) => machineChats.machineLockHeld(at, lock.slice(home.length + 1)),
    signedIn:   (yes) => at.service.signedIn(place.id, cli, yes),
    images:     (text) => machineImages(id, text),
    spawn:      (bin, args) => machineChats.machineChat(at, {
      folder:     place.folder,
      // What the pod's env gives the CLI, and nothing else of this pod's.
      argv:       machineChats.machineArgv(cli, args, models),
      offsetFile,
    }),
  };
}

const RESTORE_MS = 10 * 60_000;

/**
 * Auto-reattach previously active structured sessions recorded in `.structured-active.json`
 * on `state-api.mjs` startup. Marks eligible ids in `adapterManager.restoring` immediately
 * so `/conversations` reports `alive: true, resting: false` during the brief reattach window.
 *
 * One whose connection cannot be read is tried again for RESTORE_MS, still marked: agents-api is up seconds after its
 * pod, before kubectl is laid out there or the cluster answers it (V34).
 */
async function restoreStructuredSessions() {
  const reg = readStructuredActiveFile(SESSIONS_DIR);
  const entries = Object.values(reg.sessions || {});

  if (entries.length === 0) {
    return;
  }

  const eligible = [];
  let dirty = false;

  for (const entry of entries) {
    const id = entry?.id;

    if (!id || !isStructuredMode(entry.adapter)) {
      if (id) {
        delete reg.sessions[id];
        dirty = true;
      }
      continue;
    }
    const convExists = fs.existsSync(`${ SESSIONS_DIR }/${ id }`);
    const isResting = fs.existsSync(`${ SESSIONS_DIR }/${ id }.resting`);
    const wsMissing = Boolean(entry.cwd && entry.cwd.startsWith('/workspaces/') && !fs.existsSync(entry.cwd));

    if (!convExists || isResting || wsMissing) {
      delete reg.sessions[id];
      dirty = true;
      continue;
    }
    eligible.push(entry);
  }

  if (dirty) {
    writeStructuredActiveFile(reg, SESSIONS_DIR);
  }
  if (eligible.length === 0) {
    return;
  }

  const mgr = await getAdapterManager();

  if (!mgr) {
    return;
  }

  for (const entry of eligible) {
    if (mgr.hasFactory(entry.adapter)) {
      mgr.markRestoring(entry.id);
    }
  }

  const CONCURRENCY = 3;
  const until = Date.now() + RESTORE_MS;

  for (let left = eligible, wait = 2_000; left.length; wait = Math.min(wait * 2, 30_000)) {
    const again = [];
    let cursor = 0;
    const worker = async() => {
      while (cursor < left.length) {
        const entry = left[cursor++];

        // Not marked: its kind is not served here, or it was ended, or opened by its page, before its turn came.
        if (!mgr.isRestoring(entry.id)) {
          continue;
        }
        try {
          await mgr.attach(entry.id, {
            adapter: entry.adapter,
            prepare: () => buildStructuredAttachOpts(entry.id, {
              adapter: entry.adapter,
              cli:     entry.cli,
              home:    entry.home || PANE_HOME,
              cwd:     entry.cwd || undefined,
            }),
          });
          say(`restored structured session ${ entry.id } (${ entry.adapter })`);
        } catch (e) {
          // Not one ended or rested meanwhile, which has left the registry.
          const retry = e?.code === 'not-connected' && Date.now() < until && Boolean(mgr.readActiveRegistry().sessions[entry.id]);

          retry ? mgr.markRestoring(entry.id) : mgr.clearRestoring(entry.id);
          retry && again.push(entry);
          (left === eligible || !retry) && say(`restore structured ${ entry.id } failed${ retry ? ', and is tried again' : '' }: ${ e?.message || e }`);
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, left.length) }, () => worker()));
    cache.delete('states-all');
    conversationFold.factsAt = 0;
    left = again;
    left.length && await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

async function getAdapterManager() {
  if (adapterManager) {
    return adapterManager;
  }
  if (!adapterManagerLoading) {
    adapterManagerLoading = (async() => {
      const [core, agy, claude, tmux, connected] = await Promise.all([
        seedImport('provider-adapter.mjs', 'structured chat adapters are not available'),
        seedImport('agy-acp-adapter.mjs', 'AgyAcpAdapter is not available'),
        seedImport('claude-stream-adapter.mjs', 'ClaudeStreamAdapter is not available'),
        seedImport('tmux-legacy-adapter.mjs', 'TmuxLegacyAdapter is not available'),
        seedImport('claude-stream-connection.mjs', 'Claude Code conversations start in the terminal, which keeps their connection'),
      ]);

      if (!core?.ProviderAdapterManager) {
        return null;
      }
      const mgr = new core.ProviderAdapterManager({ sessionsDir: SESSIONS_DIR });

      // A first message names its tab (_titled): the lists the tabs are named by are read again, not answered up to
      // 55 s old (settled), which kept the ordinal over a page's reload.
      mgr.titled = () => {
        for (const key of cache.keys()) {
          key.startsWith('list:') && cache.delete(key);
        }
      };

      if (agy?.AgyAcpAdapter) {
        mgr.register('acp', (opts) => new agy.AgyAcpAdapter(opts));
      }
      /*
       * Claude Code's structured chat keeps the connection its conversation started on, as the pane loop does
       * (claude-session.sh): the same record and the same helper, asked at every start, and a stop with its reason
       * rather than the login. Never the bare adapter, which would start every conversation on whatever this process
       * holds: without the connection, Claude Code conversations stay in the terminal (paneStart falls back to it).
       */
      if (claude?.ClaudeStreamAdapter && connected?.claudeStreamConnected) {
        const ConnectedClaude = connected.claudeStreamConnected(claude.ClaudeStreamAdapter, {
          sessionsDir: SESSIONS_DIR,
          helper:      `${ SEED }/claude-platform-env.mjs`,
          asPaneUser,
        });

        mgr.register('stream-json', (opts) => new ConnectedClaude(opts));
      }
      if (tmux?.TmuxLegacyAdapter) {
        mgr.register('tmux', (opts) => new tmux.TmuxLegacyAdapter(opts));
      }
      adapterManager = mgr;

      return mgr;
    })().finally(() => {
      adapterManagerLoading = null;
    });
  }

  return adapterManagerLoading;
}

/** When a command last came for a conversation, on any socket: the idle pass's clock, which an open socket does not move. */
const commandAt = new Map();
/** One start per conversation, whoever asks (CC-4): a send during a warm waits on the warm's start, for one CLI. */
const wakes = new Map();
const running = (a) => (a && !a.closed && !a.paused && !a._exited ? a : null);

/** Whether a structured conversation's agent runs, or is being started or brought back: a message to it starts nothing. */
const agentUp = (mgr, id) => !!running(mgr.get(id)) || !!mgr.starting(id) || mgr.isRestoring(id) || wakes.has(id);
const atRestNow = (id, sessions = SESSIONS_DIR) => fs.existsSync(`${ sessions }/${ id }.resting`);

/** Panes stopped for a chat, by the pid that leads each one's session, until the agent in them has ended too. */
const panesLeft = new Map();

/** Whether the agent of a pane that was stopped still runs: it keeps the pane's session after tmux has let that go. */
function agentLeft(id) {
  const panes = panesLeft.get(id);
  const left = !!panes && fs.readdirSync(PROC).filter((pid) => /^\d+$/.test(pid)).some((pid) => {
    let stat = '';

    try {
      stat = fs.readFileSync(`${ PROC }/${ pid }/stat`, 'utf8');
    } catch { /* it ended meanwhile */ }
    const [, name, state, session] = /\((.*)\) (\S) \S+ \S+ (\S+)/s.exec(stat) || [];

    return panes.includes(session) && !/[ZX]/.test(state) && (pid === session || /^(claude|agy)$/.test(name));
  });

  left || panesLeft.delete(id);

  return left;
}

/** Whether tmux has a conversation's session. 1 is its no, 127 that there is no tmux; no answer may be a yes, and counts as one. */
const hasPane = async(id) => ![1, 127].includes((await runScript(asPaneUser(['tmux', 'has-session', '-t', `=mc-${ id }`]), WAIT_MS).catch(() => ({}))).code);

const terminalOpen = (id) => [...terminals].some((term) => term.id === id);

/**
 * Whether a conversation's terminal runs, open on a page or left there: its agent is on the conversation then, and a
 * structured one beside it would write into the same one.
 */
const terminalRuns = async(id) => terminalOpen(id) || await hasPane(id) || agentLeft(id);

/**
 * A conversation's terminal stopped for its chat: its pane gone, the agent that ran in it ended, and agy's lock let go,
 * unless the chat's own agent is what holds it (`chatHas`). Throws when any of that is not so, or cannot be told, and the
 * chat then starts nothing.
 */
async function stopTerminal(id, home, sessions, chatHas) {
  const until = Date.now() + TERMINAL_STOP_MS;
  const names = [id, readSessionId(id, sessions)].filter(Boolean);
  const held = (await seedModule('agy-acp-adapter.mjs'))?.isPresenceLockHeld || fs.existsSync;
  let stopped = '';
  let why = '';

  try {
    for (;;) {
      if (await hasPane(id)) {
        const pane = (await runScript(asPaneUser(['tmux', 'display-message', '-p', '-t', `=mc-${ id }:`, '#{pane_pid}']), WAIT_MS)).out.trim();

        if (!/^\d+$/.test(pane)) {
          throw new Error('its process is not known');
        }
        if (pane !== stopped) {
          stopped = pane;
          panesLeft.set(id, [...(panesLeft.get(id) || []), pane]);
          why = (await runWrite(['rest', id])).error || '';
        }
      } else if (!terminalOpen(id) && !agentLeft(id) && (chatHas || !names.some((name) => held(`${ home }/.gemini/antigravity-cli/presence/${ name }.lock`)))) {
        return;
      }
      if (Date.now() > until) {
        throw new Error(why || 'it runs still');
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } catch (e) {
    say(`terminal ${ id }: not stopped for its chat: ${ e?.message || e }`);
    throw Object.assign(new Error('The terminal did not stop, so nothing was started here. Try again in a moment.'), { code: 'terminal-not-stopped' });
  }
}

/**
 * handoff_to_adapter: the terminal stopped, then the chat's agent started. The one start there is (`wakes`), so a second
 * tab's press and a message wait on it. `flag`, the chat's from now on, is written once the terminal has stopped.
 */
async function bringToChat(mgr, id, { home, sessions, flag, opts }) {
  await wakes.get(id)?.catch(() => {});
  if (!wakes.has(id)) {
    wakes.set(id, (async() => mgr.handoffToAdapter(id, {
      ...(await opts()),
      stopTmux: async() => {
        await stopTerminal(id, home, sessions, mgr.starting(id) || running(mgr.get(id)));
        flag && writeAdapterFlag(id, flag, sessions);
      },
    }))().finally(() => wakes.delete(id)));
  }

  return wakes.get(id);
}

function wake(mgr, id, opts) {
  if (!wakes.has(id)) {
    wakes.set(id, (async() => {
      const now = mgr.starting(id) || running(mgr.get(id));

      // Refused, not stopped: it may be in the middle of a turn. Going back to Chat stops it (handoff_to_adapter).
      if (!now && await terminalRuns(id)) {
        throw Object.assign(new Error('Not sent. This chat\'s agent is running in the terminal.'), { code: 'in-terminal' });
      }

      return now || mgr.attach(id, opts);
    })().finally(() => wakes.delete(id)));
  }

  return wakes.get(id);
}

/** A structured agent closed and its conversation kept, as a rest (CC-1): marked `.resting` before it is closed, as rest-idle.mjs marks a pane. */
async function restStructured(id, reason) {
  const mode = adapterManager.get(id)?.adapter || adapterManager.getMode(id);
  const asked = commandAt.get(id);

  // A rested machine chat is drawn from its cache (openAdapterChat's restHistory): brought up to its last turn first,
  // while its machine is still to hand, so the read needs nothing of the machine. A copy that fails keeps the last.
  onMachine(id) && await (async() => {
    const place = machinePlace(id, SESSIONS_DIR);

    place && await machineCopy(await machineAt(id, place), place, mode === 'acp' ? 'agy' : 'claude', readSessionId(id), machineCache(id));
  })().catch(() => {});
  // The copy takes a while: a chat spoken to meanwhile, or gone on by itself, is not idle any more.
  if (reason === 'idle' && (commandAt.get(id) !== asked || adapterManager.get(id)?.turnRunning())) {
    return;
  }
  try {
    writeOwned(`${ SESSIONS_DIR }/${ id }.resting`, `${ new Date().toISOString() }\n`);
  } catch (e) {
    say(`rest ${ id }: not marked resting: ${ e?.message || e }`);
  }
  commandAt.delete(id);
  await adapterManager.close(id, { reason }).catch((e) => say(`rest ${ id }: adapter close failed: ${ e?.message || e }`));
  say(`RESTED ${ id } ${ mode } ${ reason }`);
  cache.delete(`state:${ id }`);
  cache.delete('states-all');
  conversationFold.factsAt = 0;
}

let idlePassing = false;

/** A3: every structured agent structured-idle.mjs lets go is rested, as rest-idle.mjs rests an idle pane. */
async function restIdleStructured(lib) {
  if (idlePassing || !adapterManager?.sessions.size) {
    return;
  }
  idlePassing = true;
  try {
    const now = Date.now();
    const all = lib.processesNow();

    for (const [id, adapter] of [...adapterManager.sessions]) {
      if (isStructuredMode(adapter.adapter) && !wakes.has(id) && !adapterManager.starting(id) &&
        !lib.decideStructured(lib.readStructured(adapter, { queued: queueHolds(id), commandAt: commandAt.get(id), all }), now)) {
        await restStructured(id, 'idle');
      }
    }
  } finally {
    idlePassing = false;
  }
}

/**
 * A chat's socket, whichever kind of chat: counted while it is open, told of a restart, and its close said once.
 * `gone` lets go of what the chat holds; `drained` runs once the page has caught up after a `send` that left it
 * `behind`; `heard` gets each of the page's messages, checked (chatSocketMessage).
 */
function chatSocket(socket, head, {
  id, frames, shared, gone, drained, heard,
}) {
  const chat = {
    id, alive: true, behind: false, sentAt: Date.now(), restart: () => shut(shared.CHAT_SOCKET_CLOSE_RESTART, 'agents-api is restarting'),
  };
  let told = false;
  const over = () => {
    chat.alive = false;
    chats.delete(chat);
    gone();
  };
  const shut = (code = 1000, reason = '') => {
    if (!chat.alive) {
      return;
    }
    over();
    try {
      socket.end(frames.closeFrame(code, shared.chatSocketReason(reason)));
    } catch { /* gone */ }
    setTimeout(() => socket.destroy(), 2_000).unref?.();
  };
  const send = (value) => {
    if (!chat.alive) {
      return;
    }
    const first = !told;

    told = true;
    chat.sentAt = answered = Date.now();
    try {
      if (!socket.write(frames.encodeFrame(frames.OP_TEXT, JSON.stringify(withFeatures(value, first)))) && !chat.behind) {
        chat.behind = true;
        socket.once('drain', () => {
          chat.behind = false;
          chat.alive && drained();
        });
      }
    } catch { /* gone: 'close' says so */ }
  };

  socket.setNoDelay(true);
  chats.add(chat);
  socket.on('close', over);
  readSocket(socket, head, {
    frames,
    max:    CHAT_ASK_MAX,
    larger: 'a message larger than a chat takes',
    shut,
    heard(message) {
      const got = message.opcode === frames.OP_TEXT ? shared.chatSocketMessage(message.payload.toString('utf8')) : null;

      got && heard(got);
    },
  });

  return { chat, send };
}

/**
 * One chat backed by a structured ProviderAdapter (`acp` or `stream-json`): attaches to
 * ProviderAdapterManager, pushes the initial canonical `adapter_state` snapshot and live
 * `adapter_event` / `adapter_state` updates, and dispatches client commands.
 */
function openAdapterChat(socket, head, {
  id, ask, adapterMode, sessions, frames, shared,
}) {
  const { proj, home } = ask;
  let activeMode = adapterMode;
  // The page's last ask: every state and ack after it says so, or the page's wait for it runs out (B-1, 10 s).
  let askedTo = 0;
  let unsub = null;
  let mgr = null;
  // The turns this page has (provider-adapter.mjs unsentTurns), and the newest state kept from it while it is behind.
  const sent = { turns: [], moved: false, joins: false };
  let owed = null;
  const { chat, send: write } = chatSocket(socket, head, {
    id,
    frames,
    shared,
    gone() {
      clearInterval(heartbeat);
      unsub?.();
      unsub = null;
    },
    drained() {
      const last = owed;

      owed = null;
      last && send(mgr.get(id) ? shared.chatSocketAdapterState(id, mgr.getSnapshot(id)) : last);
    },
    heard(got) {
      if (got.cmd === 'joins_turns') {
        sent.joins = true;
      } else if (got.cmd) {
        commandAt.set(id, Date.now());
        handleCommand(got);
      } else if (got.ask) {
        // Not while it starts: its state then is the one it was made with, not one its CLI has said (ST-9).
        const snap = mgr && !mgr.starting(id) && !wakes.has(id) ? mgr.getSnapshot(id) : null;

        askedTo = Math.max(askedTo, got.ask);
        // All of it: an ask is how a page that is not sure of what it has starts over.
        sent.turns = [];
        send(snap ? shared.chatSocketAdapterState(id, snap) : { kind: 'same', asked: got.ask });
      }
    },
  });
  const heartbeat = setInterval(() => {
    if (chat.alive && Date.now() - chat.sentAt >= shared.CHAT_SOCKET_BEAT_MS) {
      send({ kind: 'beat' });
    }
  }, Math.min(shared.CHAT_SOCKET_BEAT_MS, 10_000));
  const send = (value) => {
    const answers = askedTo && ['adapter_state', 'adapter_ack'].includes(value?.kind);

    write(mgr ? mgr.unsentTurns(answers ? { ...value, asked: askedTo } : value, sent) : value);
  };

  const attachOpts = async(mode) => buildStructuredAttachOpts(id, {
    adapter:     mode,
    // The runtime says which CLI it is, whatever the page's `cli` says.
    cli:         mode === 'acp' ? 'agy' : 'claude',
    home,
    sessionsDir: sessions,
    proj,
  });
  const startOpts = () => ({ adapter: activeMode, prepare: () => attachOpts(activeMode) });
  const live = () => wake(mgr, id, startOpts());
  const waking = () => send(shared.chatSocketAdapterState(id, {
    id, adapter: activeMode, phase: 'gone', resting: false, waking: true,
  }));
  // A wake in flight, or one this asks of an agent that went, said waking to each socket before it waits on it, so none
  // says gone meanwhile, as agy's open of its session can take a minute (10046). A new agent's start is not a wake, and
  // one at rest the page says waking itself; a start that fails says gone after it (startSession).
  const woken = () => {
    const was = mgr.get(id);

    (wakes.has(id) || was?.started && (!running(was) || mgr.starting(id))) && waking();
  };
  // Null unless the chat is at rest. No agent is started for one whose terminal runs either: opened, it shows what was
  // said, and its state has `terminal`, by which the page offers the way back to Chat.
  const atRest = async() => (await terminalRuns(id) ? { terminal: true } : fs.existsSync(`${ sessions }/${ id }.resting`) && {}) || null;
  // CC-3: a resting chat, as its transcript has it, with no agent started for it. A machine chat's is the cache its
  // agent read it from, named from its folder there, so the machine is not asked. Its end at once, then all of it.
  const restHistory = async() => {
    const lib = await seedModule('adapter-history.mjs');
    const place = machinePlace(id, sessions);
    const session = readSessionId(id, sessions);
    const at = { home: place ? machineCache(id) : home, cwd: place ? place.folder : await paneWorkdir(id), maxTurns: 200, cut: `${ sessions }/${ id }.cut` };
    const file = activeMode === 'stream-json' ? lib?.claudeTranscriptPath(session, at) : '';

    return {
      tail:  lib?.hydrateAdapterHistory(activeMode, session, at) || [],
      whole: async() => (file ? lib.claudeHistory(file, { ...at, upTo: lib.beyondTail(file) }) : []),
    };
  };
  const restState = (turns, rest) => shared.chatSocketAdapterState(id, {
    id, adapter: activeMode, phase: 'gone', resting: true, ...rest, ...(queueHolds(id) ? { kept: true } : {}), closedReason: 'rest', turns,
  });
  // After a start that was refused or failed, before its ack, so the chat's last state is not the waking one: at rest
  // still, or gone.
  const notStarted = async(e) => {
    const rest = await atRest();

    send(rest ? restState((await restHistory()).tail, rest) : shared.chatSocketAdapterState(id, {
      id, adapter: activeMode, phase: 'gone', error: String(e?.message || e),
    }));
    throw e;
  };
  const rested = async(rest) => {
    const { tail, whole } = await restHistory();

    send(restState(tail, rest));
    // Not waited for: a message sent meanwhile wakes the chat, whose agent reads its own.
    whole().then(async(turns) => {
      const still = turns.length > tail.length && await atRest();

      if (still && chat.alive && !mgr.get(id) && !mgr.starting(id) && !wakes.has(id)) {
        send(restState(turns, still));
      }
    });
  };

  const ready = (async() => {
    mgr = await getAdapterManager();
    if (!chat.alive) {
      return;
    }
    if (!mgr || !mgr.hasFactory(activeMode)) {
      send({ kind: 'error', error: `Adapter "${ activeMode }" is not available in this pod.`, asked: 0 });

      return;
    }
    // A state for a page still taking the last one waits, and the newest goes when it has: each can be megabytes.
    unsub = mgr.subscribe(id, (msg) => {
      if (chat.behind && msg.kind === 'adapter_state') {
        owed = msg;
      } else {
        send(msg);
      }
    });
    const rest = !mgr.get(id) && !mgr.starting(id) && !wakes.has(id) && await atRest();

    if (rest) {
      return rested(rest);
    }
    woken();
    // Prepared only if this starts it: a chat opened on a running agent is handed it as it is (Surprise 8). One in a
    // wake is the wake's, which is not attaching yet while it prepares.
    const adapter = await (wakes.get(id) || mgr.attach(id, startOpts()));

    if (!chat.alive) {
      return;
    }
    send(shared.chatSocketAdapterState(id, adapter.snapshot()));
  })().catch((e) => {
    say(`adapter chat ${ id }: ${ e?.stack || e }`);
    send({
      kind: 'error', error: String(e?.message || e), asked: 0, ...failureCode(e),
    });
  });

  const handleCommand = async(got) => {
    const ack = (ok, extra = {}) => send(shared.chatSocketAdapterAck(got.cmd, ok, {
      ...(got.cmdId ? { cmdId: got.cmdId } : {}),
      ...extra,
    }));
    // A start in flight as it came (this socket's open, or another's wake): one that fails fails this too, and is not
    // made again for it, which would be a minute more of agy's open (10046).
    const pending = wakes.get(id) || mgr?.starting(id);

    try {
      await ready;
      if (!chat.alive) {
        return;
      }
      if (!mgr) {
        return ack(false, { error: 'ProviderAdapterManager is not available in this pod.' });
      }
      // CC-4: the agent started with no turn, and the queue left to the start that owns it. One at rest that has something
      // kept is not warmed: whoever has only begun to write would have it delivered, maybe while writing against it.
      if (got.cmd === 'warm') {
        if (running(mgr.get(id)) || mgr.starting(id) || wakes.has(id)) {
          return ack(true, { already: true });
        }
        if (atRestNow(id, sessions) && queueHolds(id)) {
          return ack(true, { kept: true });
        }
        waking();
        send(shared.chatSocketAdapterState(id, (await live().catch(notStarted)).snapshot()));

        return ack(true);
      }
      if (got.cmd === 'interrupt' && !mgr.get(id)) {
        return ack(true, { idle: true });
      }
      // A rest or idle close leaves the socket open: a command that needs the agent brings it back first (CC-3).
      if (!['interrupt', 'handoff_to_tmux', 'handoff_to_adapter', 'set_adapter'].includes(got.cmd)) {
        await pending;
        // A message goes after what was kept for the chat before it. Another command that wakes it, a model picked, leaves
        // that where it is, for the next message.
        if (atRestNow(id, sessions) && queueHolds(id)) {
          keptOn.add(id);
        }
        const slept = got.cmd === 'send_turn' && keptOn.delete(id);

        woken();
        // A tab opened before the terminal was learns of it here, and has the way back to offer.
        await live().catch((e) => {
          if (e?.code === 'in-terminal') {
            return notStarted(e);
          }
          throw e;
        });
        slept && await firstKept(mgr, id);
        // Its page took this socket for lost meanwhile (no ack in its SEND_TURN_ACK_MS) and sends it again on the next.
        if (!chat.alive) {
          return;
        }
      }
      if (got.cmd === 'send_turn') {
        // Acked once the CLI has the turn or queued it (L3).
        const handed = await mgr.submitTurn(id, got.text, got.attachments, got.messageId);

        return ack(true, handed);
      }
      if (got.cmd === 'interrupt') {
        const res = await mgr.interrupt(id);

        return ack(true, res && typeof res === 'object' ? res : {});
      }
      if (got.cmd === 'respond_request') {
        const res = await mgr.respondToRequest(id, got.requestId, got.decision);

        return ack(true, { requestId: got.requestId, ...(res && typeof res === 'object' ? res : {}) });
      }
      if (got.cmd === 'respond_input') {
        const res = await mgr.respondToUserInput(id, got.requestId, got.answers);

        return ack(true, { requestId: got.requestId, ...(res && typeof res === 'object' ? res : {}) });
      }
      if (got.cmd === 'set_model') {
        const cur = mgr.get(id);

        if (!cur) {
          return ack(false, { error: `No active adapter session for conversation "${ id }"` });
        }
        const res = await cur.setModel(got.model, got.effort);

        return ack(true, res && typeof res === 'object' ? res : {});
      }
      if (got.cmd === 'set_mode') {
        const cur = mgr.get(id);

        if (!cur) {
          return ack(false, { error: `No active adapter session for conversation "${ id }"` });
        }
        const res = await cur.setMode(got.mode);

        return ack(true, res && typeof res === 'object' ? res : {});
      }
      if (got.cmd === 'handoff_to_tmux') {
        const res = await mgr.handoffToTmux(id);

        return ack(true, res && typeof res === 'object' ? res : {});
      }
      if (got.cmd === 'handoff_to_adapter') {
        const targetMode = got.adapter || activeMode;
        const resumed = await bringToChat(mgr, id, {
          home, sessions, flag: got.adapter, opts: () => attachOpts(targetMode),
        });

        activeMode = targetMode;
        if (chat.alive) {
          send(shared.chatSocketAdapterState(id, resumed.snapshot()));
          ack(true, { adapter: targetMode });
        }

        return;
      }
      if (got.cmd === 'set_adapter') {
        writeAdapterFlag(id, got.adapter, sessions);
        if (got.adapter === 'tmux') {
          await mgr.handoffToTmux(id);
        } else {
          activeMode = got.adapter;
        }

        return ack(true, { adapter: got.adapter });
      }
    } catch (e) {
      ack(false, { error: String(e?.message || e), ...failureCode(e) });
    }
  };
}

/** A path's directory and its name: this file has no `path` module and needs no more of one than this. */
function chatDir(file) {
  return file.slice(0, file.lastIndexOf('/')) || '/';
}

function chatBase(file) {
  return file.slice(file.lastIndexOf('/') + 1);
}

/** A read less what it adds: its new bytes, the line that says where it began, and its nonce. Equal for two reads that say the same. */
function chatNews(wire, text, nonce) {
  const m = wire.markers(nonce);
  // The block, its markers and the line its closing marker ends: a read with the block and one without
  // are then the same text around it.
  const cut = (from, open, close) => {
    const start = from.indexOf(`${ open }\n`);
    const end = start < 0 ? -1 : from.indexOf(`\n${ close }`, start);
    const after = end + close.length + 1;

    return end < 0 ? from : `${ from.slice(0, start) }${ from.slice(from[after] === '\n' ? after + 1 : after) }`;
  };

  return cut(cut(text, m.data, m.endData), m.sdata, m.endSData).replace(new RegExp(`${ m.from } \\d+\\n?`), '').split(nonce).join('');
}

/** What the pane part of a read says: whether there is a pane, whether the CLI runs in it, and its lines. */
function chatPaneOf(read) {
  return JSON.stringify([read.attached, read.alive, read.pane]);
}

/**
 * `GET /conversations/chat` asked as an upgrade: checked, counted and answered with the 101, or refused
 * with a status dev-api turns into a close code the page reads (chat-socket.mjs, chatSocketRefusal).
 */
async function chatUpgrade(req, socket, head, url) {
  if (!allowed(req)) {
    return refuseUpgrade(socket, 401, 'No.');
  }
  served['WS /conversations/chat'] = (served['WS /conversations/chat'] || 0) + 1;
  const key = String(req.headers['sec-websocket-key'] || '');

  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    return refuseUpgrade(socket, 400, 'This is a WebSocket: ask for it with an Upgrade.');
  }
  const id = url.searchParams.get('id') || '';

  if (!CONVERSATION.test(id)) {
    return refuseUpgrade(socket, 400, 'Bad id.');
  }
  const [frames, shared, lib, wire] = await Promise.all(['ws-frame.mjs', 'chat-socket.mjs', 'chat-read.mjs', 'chat-frames.mjs'].map(seedModule));

  if (!frames || !shared || !lib?.chatPaneScript || !wire?.readFrames) {
    return refuseUpgrade(socket, 501, 'This pod cannot push a chat: ws-frame.mjs, chat-socket.mjs, chat-read.mjs or chat-frames.mjs is missing from its seed or older than this service.');
  }
  const ask = shared.chatSocketAsk(url.searchParams);

  if (ask.bad) {
    return refuseUpgrade(socket, 400, ask.bad);
  }
  if (chats.size >= CHAT_MAX) {
    return refuseUpgrade(socket, 429, `There are already ${ chats.size } chats followed in the agent pod, the most it holds: this one is read by asking until one closes.`);
  }
  if (socket.destroyed) {
    return;
  }
  socket.write(frames.handshakeResponse(key, (input) => crypto.createHash('sha1').update(input).digest('base64'), {
    'X-State-Api': String(VERSION), 'X-State-Seed': seedHeader(), 'X-State-Features': STATE_FEATURES,
  }));
  answered = Date.now();
  openChat(socket, head, {
    id, ask, frames, shared, lib, wire,
  });
}

/**
 * One chat: read at once, then again whenever something it reads has changed or the page asks, each
 * read sent when it says something new. See "A conversation's chat, pushed" for what is watched.
 */
function openChat(socket, head, {
  id, ask, frames, shared, lib, wire,
}) {
  const { proj, home, cli } = ask;
  // Where the read takes the hook's state file and the id file from: `$(dirname "$HOME")/sessions`.
  const sessions = `${ chatDir(home) }/sessions`;
  // The start's rule: the page's `adapter` cannot make a conversation that has run into another runtime.
  const requestedAdapter = startAdapterOf(id, ask.adapter || '', sessions).adapter;

  if (isStructuredMode(requestedAdapter)) {
    return openAdapterChat(socket, head, {
      id, ask, adapterMode: requestedAdapter, sessions, frames, shared,
    });
  }
  // Where the next read starts, which subagent it follows, and the transcript the last read found (null: not known).
  const at = {
    off: ask.off, soff: ask.soff, sub: ask.sub, file: null,
  };
  const asks = [];
  const watchers = new Map();
  // The last read sent, less its new bytes, and its pane: what an unchanged read and pane look like.
  let news = null;
  let pane = null;
  // The watched files' sizes and times when the last read began, so a change during it is read again.
  let stamp = '';
  let fullAt = 0;
  let readAt = 0;
  let readMs = 0;
  let failing = '';
  let reading = false;
  let looking = false;
  let dirty = false;
  let timer = null;
  let dueAt = 0;
  const { chat, send } = chatSocket(socket, head, {
    id,
    frames,
    shared,
    gone() {
      clearInterval(ticker);
      clearTimeout(timer);
      for (const { watcher } of watchers.values()) {
        try {
          watcher.close();
        } catch { /* already closed */ }
      }
      watchers.clear();
    },
    // Held while the page is behind: the next read waits for the drain rather than piling up here.
    drained: () => dirty && want(0, asks.length > 0),
    heard,
  });
  const ticker = setInterval(() => {
    look().catch(() => {});
  }, CHAT_TICK_MS);

  /** A read wanted within `soon`, or at once for an ask; later reads are spaced as the comment above says. */
  function want(soon = CHAT_SETTLE_MS, urgent = false) {
    dirty = true;
    if (!chat.alive || reading || chat.behind) {
      return;
    }
    const due = urgent ? Date.now() : Math.max(Date.now() + soon, readAt + Math.max(CHAT_GAP_MS, 2 * readMs));

    if (timer && dueAt <= due) {
      return;
    }
    clearTimeout(timer);
    dueAt = due;
    timer = setTimeout(run, Math.max(0, due - Date.now()));
  }

  async function run() {
    timer = null;
    if (!chat.alive || reading || chat.behind) {
      return;
    }
    dirty = false;
    reading = true;
    const answering = asks.splice(0);
    const began = Date.now();

    try {
      await readOnce(answering.length ? Math.max(...answering) : 0);
    } catch (e) {
      say(`chat ${ id }: ${ e?.stack || e }`);
    } finally {
      reading = false;
      readAt = Date.now();
      readMs = readAt - began;
      if (dirty && chat.alive) {
        want(0, asks.length > 0);
      }
    }
  }

  /** The subagent's transcript, where the read finds it, for the sizes the tick compares. */
  const subFile = () => {
    if (!at.sub) {
      return '';
    }
    if (cli === 'agy') {
      const full = `${ home }/.gemini/antigravity-cli/brain/${ at.sub }/.system_generated/logs/transcript_full.jsonl`;

      return fs.existsSync(full) ? full : `${ home }/.gemini/antigravity-cli/brain/${ at.sub }/.system_generated/logs/transcript.jsonl`;
    }

    return at.file ? `${ at.file.slice(0, -'.jsonl'.length) }/subagents/agent-${ at.sub }.jsonl` : '';
  };
  const stampNow = async() => (await Promise.all([at.file, `${ sessions }/${ id }.state.json`, `${ sessions }/${ id }.id`, subFile()].map((file) => (file
    ? fs.promises.stat(file).then((s) => `${ s.size }:${ s.mtimeMs }`, () => '-')
    : '')))).join('|');

  const failed = (error, asked) => {
    // Said once a spell, and to an ask: the page shows it over what it last had, and the tick reads again.
    if (error !== failing || asked) {
      send({ kind: 'error', error, asked });
    }
    failing = error;
  };

  async function readOnce(asked) {
    for (let again = 0; again < 2; again++) {
      const nonce = crypto.randomBytes(8).toString('hex');
      const from = { off: at.off, soff: at.soff, sub: at.sub };
      let text;

      stamp = await stampNow();
      fullAt = Date.now();
      try {
        const { out } = await runScript(asPane(home, lib.chatReadScript({
          id, off: from.off, sub: from.sub, soff: from.soff, nonce, projKey: proj, cli,
        })), CHAT_READ_MS);

        text = await withSubagents(await chatOfGeneration(id, nonce, out), nonce, cli);
      } catch (e) {
        // The read is the one command this runs, so its reason alone says it: "the read did not finish in 25 s".
        return failed(e?.reason ? `the read ${ e.reason }` : String(e?.message || e), asked);
      }
      if (!chat.alive) {
        return;
      }
      if (!wire.isFramed(text, nonce)) {
        return failed('The chat\'s read did not run to the end.', asked);
      }
      const read = wire.readFrames(text, nonce);
      const moved = (at.file !== null && read.file !== at.file) || (!!read.file && read.size < from.off);
      const subMoved = !!from.sub && read.ssize > 0 && read.ssize < from.soff;

      if ((moved || subMoved) && !again) {
        at.file = read.file;
        at.off = moved ? 0 : at.off;
        at.soff = subMoved ? 0 : at.soff;
        continue;
      }
      const now = chatNews(wire, text, nonce);

      failing = '';
      pane = chatPaneOf(read);
      if (read.data !== null || read.sdata !== null || now !== news) {
        send({
          kind: 'read', n: nonce, text, off: from.off, soff: from.soff, sub: from.sub, asked,
        });
      } else if (asked) {
        send({ kind: 'same', asked });
      }
      news = now;
      at.file = read.file;
      // From the end of what was sent - unless the page moved this while it was being read (a resync).
      if (read.data !== null && at.off === from.off) {
        at.off = read.size;
      }
      if (from.sub && at.sub === from.sub && at.soff === from.soff && read.sdata !== null) {
        at.soff = read.ssize;
      }
      // A read that stopped at the cap (CHAT_READ_CAP in chat-read.mjs) left the rest of what was
      // written behind it, and nothing will change on disk to say so: read again as soon as the
      // spacing allows, until the view has caught up. A first read's tail is not behind - it began
      // CAP before the end on purpose - which is what its `from` being other than the offset says.
      const cap = lib.CHAT_READ_CAP || 1048576;

      if ((read.data !== null && read.from === from.off && read.size - from.off >= cap) || (from.sub && read.sdata !== null && read.ssize - from.soff >= cap)) {
        dirty = true;
      }
      watchFor();

      return;
    }
  }

  /** Watch what the last read found: the hook's and id files, the transcript (or where one will appear), its subagents. */
  function watchFor() {
    const wanted = new Map([[sessions, { match: (name) => name === `${ id }.state.json` || name === `${ id }.id`, soon: CHAT_SETTLE_MS }]]);

    if (at.file) {
      const base = chatBase(at.file);

      wanted.set(chatDir(at.file), { match: (name) => name === base, soon: CHAT_SETTLE_MS });
      if (cli === 'claude') {
        wanted.set(`${ at.file.slice(0, -'.jsonl'.length) }/subagents`, { match: () => true, soon: CHAT_TICK_MS });
      }
    } else if (cli === 'claude') {
      wanted.set(`${ home }/.claude/projects/${ proj }`, { match: (name) => name.endsWith('.jsonl'), soon: CHAT_SETTLE_MS });
    }
    for (const [dir, held] of [...watchers]) {
      if (!wanted.has(dir)) {
        try {
          held.watcher.close();
        } catch { /* already closed */ }
        watchers.delete(dir);
      }
    }
    for (const [dir, how] of wanted) {
      const held = watchers.get(dir);

      if (held) {
        Object.assign(held, how);
        continue;
      }
      try {
        const watcher = fs.watch(dir, { persistent: false }, (event, name) => {
          const now = watchers.get(dir);

          if (now && (!name || now.match(String(name)))) {
            want(now.soon);
          }
        });

        watcher.on('error', () => {
          try {
            watcher.close();
          } catch { /* already closed */ }
          watchers.delete(dir);
        });
        watchers.set(dir, { watcher, ...how });
      } catch { /* not there yet, or no watches left: the tick's sizes and the whole read cover it */ }
    }
  }

  /** The tick: a beat when nothing has been sent for a while, then the sizes, then the pane. */
  async function look() {
    if (!chat.alive || reading || timer || looking) {
      return;
    }
    if (Date.now() - chat.sentAt >= shared.CHAT_SOCKET_BEAT_MS) {
      send({ kind: 'beat' });
    }
    if (failing || Date.now() - fullAt >= CHAT_FULL_MS) {
      return want(0);
    }
    looking = true;
    try {
      if (await stampNow() !== stamp) {
        return want(0);
      }
      const nonce = crypto.randomBytes(8).toString('hex');
      const { out } = await runScript(asPane(home, lib.chatPaneScript({ id, nonce, cli })), CHAT_PANE_MS);

      if (chat.alive && wire.isFramed(out, nonce) && chatPaneOf(wire.readFrames(out, nonce)) !== pane) {
        want(0);
      }
    } catch { /* a look that failed is not news: the whole read comes round within CHAT_FULL_MS */ } finally {
      looking = false;
    }
  }

  /** What the page sends: asks, and the few commands a pane's chat takes. */
  function heard(got) {
    if (got.cmd) {
      const ack = (ok, extra = {}) => send(shared.chatSocketAdapterAck(got.cmd, ok, {
        ...(got.cmdId ? { cmdId: got.cmdId } : {}),
        ...extra,
      }));

      if (got.cmd === 'set_adapter') {
        try {
          writeAdapterFlag(id, got.adapter, sessions);
          ack(true, { adapter: got.adapter });
        } catch (e) {
          ack(false, { error: String(e?.message || e) });
        }
      } else if (got.cmd === 'handoff_to_tmux') {
        if (adapterManager) {
          adapterManager.handoffToTmux(id).then((res) => ack(true, res), (e) => ack(false, { error: String(e?.message || e) }));
        } else {
          ack(true, { handedOff: false, previousMode: 'tmux' });
        }
      } else if (got.cmd === 'handoff_to_adapter') {
        (async() => {
          const targetMode = got.adapter || readAdapterFlag(id, sessions);

          if (!isStructuredMode(targetMode)) {
            return ack(false, { error: 'No structured adapter mode selected for handoff.' });
          }
          const mgr = await getAdapterManager();

          if (!mgr || !mgr.hasFactory(targetMode)) {
            return ack(false, { error: `Adapter "${ targetMode }" is not available in this pod.` });
          }
          const resumed = await bringToChat(mgr, id, {
            home, sessions, flag: got.adapter, opts: () => buildStructuredAttachOpts(id, {
              adapter: targetMode, cli, home, sessionsDir: sessions, proj,
            }),
          });

          if (chat.alive) {
            send(shared.chatSocketAdapterState(id, resumed.snapshot()));
            ack(true, { adapter: targetMode });
          }
        })().catch((e) => ack(false, { error: String(e?.message || e), ...failureCode(e) }));
      } else {
        ack(false, { error: 'Conversation is using legacy tmux transport.' });
      }

      return;
    }
    if (got.resync) {
      Object.assign(at, got.resync, { file: null });
      news = null;
    } else if (got.sub !== null && got.sub !== at.sub) {
      at.sub = got.sub;
      at.soff = 0;
      news = null;
    }
    asks.push(got.ask);
    want(0, true);
  }

  // The first read at once: the page has nothing from this socket until it lands.
  want(0, true);
}

/** Every chat told the service is going, so the page opens it again on the next one. */
function closeChats() {
  for (const chat of [...chats]) {
    chat.restart?.();
  }
}

/* ── Serving ────────────────────────────────────────────────────────────────────────────────── */

const server = http.createServer(async(req, res) => {
  lastAsked = Date.now();

  const send = (code, value) => {
    const text = JSON.stringify(value);

    // Whatever the status: this process is replying, which is the only thing the watchdog is
    // watching for.
    answered = Date.now();
    try {
      res.writeHead(code, {
        'content-type':     'application/json',
        'cache-control':    'no-store',
        'x-state-api':      String(VERSION),
        'x-state-seed':     seedHeader(),
        'x-state-features': STATE_FEATURES,
      });
      res.end(text);
    } catch { /* the browser went away mid-answer */ }
  };

  // A request that cannot be answered gives the connection back rather than holding it. The
  // apiserver proxy in front of this has its own timeout, and a reply it has stopped waiting
  // for is a socket neither end is using. The stream opts out below: holding the connection is
  // the whole of what it does.
  res.setTimeout?.(REQUEST_TIMEOUT_MS, () => {
    try {
      res.destroy();
    } catch { /* already gone */ }
  });

  try {
    const url = new URL(req.url || '/', 'http://pod');
    const path = url.pathname.replace(/\/+$/, '') || '/healthz';

    // Before the token, and the only route that is: see `served`.
    if (path === '/served' && req.method === 'GET') {
      send(200, {
        version: VERSION,
        ok:      true,
        uptime:  Date.now() - startedAt,
        served:  { ...served },
        // A count, like the rest: how many terminals are open in the pod and the most it holds.
        terminals: { open: terminals.size, max: TERMINAL_MAX },
        // And how many chats are being pushed (step A5c), against theirs.
        chats:     { open: chats.size, max: CHAT_MAX },
      });

      return;
    }
    if (!allowed(req)) {
      // Nothing about why. A caller without the token learns that it needs one, and no more.
      send(401, { version: VERSION, error: 'No.' });

      return;
    }

    /*
     * A write. Anything else that is not a GET is a path this service does not serve, and says so
     * with the 404 every unknown path gets: the 405 a service before the writes answered for every
     * POST is how dev-api knows one of those, so this one never sends it.
     */
    if (req.method === 'POST') {
      const write = WRITES.find(([at]) => at === path);

      if (!write) {
        send(404, { version: VERSION, error: 'No such path.' });

        return;
      }
      served[`POST ${ path }`] = (served[`POST ${ path }`] || 0) + 1;
      // A write that is allowed longer than the request timeout above (a fork's copy) moves it out.
      if (write[2]?.timeoutMs) {
        res.setTimeout?.(write[2].timeoutMs);
      }
      let input;

      try {
        // An image is its bytes, with what it is in the query: base64 in JSON would be a third larger.
        input = write[2]?.raw
          ? { ...Object.fromEntries(url.searchParams), bytes: await readBytes(req, write[2].raw) }
          : JSON.parse((await readBytes(req)).toString('utf8') || '{}');
      } catch (e) {
        send(e?.status || 400, { version: VERSION, ok: false, error: e?.status ? e.message : 'The body is not JSON.' });

        return;
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        send(400, { version: VERSION, ok: false, error: 'The body is not a JSON object.' });

        return;
      }
      const { status = 200, ...answer } = await write[1](input);

      send(status, {
        version: VERSION, ok: status >= 200 && status < 300, error: '', ...answer,
      });

      return;
    }
    if (req.method !== 'GET') {
      send(404, { version: VERSION, error: 'No such path.' });

      return;
    }

    /*
     * The stream, before the routes, because it is not one: it answers once and goes on
     * answering, so it owns its connection and the request timeout above must not reach it.
     */
    if (path === '/stream') {
      served[path] = (served[path] || 0) + 1;
      res.setTimeout?.(0);
      await stream(req, res, url);

      return;
    }
    if (path === '/conversations/stream') {
      if (!SAFE_NAME.test(url.searchParams.get('workspace') || 'all')) {
        send(200, { ...refused('That is not a workspace name.'), conversations: [], orphans: [] });

        return;
      }
      served[path] = (served[path] || 0) + 1;
      res.setTimeout?.(0);
      await conversationStream(req, res, url);

      return;
    }

    const route = ROUTES.find(([at]) => at === path);

    if (!route) {
      send(404, { version: VERSION, error: 'No such path.' });

      return;
    }
    served[path] = (served[path] || 0) + 1;
    // A read that may wait longer than the request timeout above (a pane coming up) moves it out.
    if (route[2]?.timeoutMs) {
      res.setTimeout?.(route[2].timeoutMs);
    }
    send(200, await route[1](url));
  } catch (e) {
    /*
     * A bug in a route is a 500, not a dead pod.
     *
     * This is the line that matters most in the file. Everything in here shares a pod with
     * somebody's conversations, and an unhandled throw in a request handler would take the
     * whole process down and, worse, do it silently from the browser's point of view.
     */
    say(`unhandled: ${ e?.stack || e }`);
    send(500, { version: VERSION, error: String(e?.message || e) });
  }
});

/*
 * One of these, and the loser says nothing.
 *
 * Two tabs noticing a dead service at the same moment both start one. The second binds nothing
 * and leaves quietly: the first is already serving, which is what both of them wanted. Any
 * other listen error is worth a word before going, because that one is not expected.
 */
/*
 * A conversation's terminal and its chat, the two routes served as an upgrade (see "A conversation's
 * terminal" and "A conversation's chat, pushed"); any other path asked that way is terminalUpgrade's
 * 404. Counted as asked when it arrives and answered when the 101 or the refusal is written, so an
 * open socket is never a request the watchdog is waiting on.
 */
server.on('upgrade', (req, socket, head) => {
  lastAsked = Date.now();
  socket.on('error', () => {});
  // Thrown on, it would leave the socket open with nobody behind it.
  if (!URL.canParse(req.url || '/', 'http://pod')) {
    return refuseUpgrade(socket, 400, 'The path cannot be read.');
  }
  const url = new URL(req.url || '/', 'http://pod');
  const chat = url.pathname.replace(/\/+$/, '') === '/conversations/chat' && req.method === 'GET';

  (chat ? chatUpgrade(req, socket, head, url) : terminalUpgrade(req, socket, head)).catch((e) => {
    say(`${ chat ? 'chat' : 'terminal' }: ${ e?.stack || e }`);
    refuseUpgrade(socket, 500, String(e?.message || e));
  });
});

server.on('error', (e) => {
  if (e?.code === 'EADDRINUSE') {
    process.exit(0);
  }
  say(`listen: ${ e?.message || e }`);
  process.exit(1);
});

/*
 * A throw with nothing to catch it must not end the pod's service.
 *
 * Logged and survived rather than fatal. The watchdog above is what catches a process that has
 * been damaged enough to stop answering; these two handlers are for the ordinary case of a bug
 * on a path nobody is waiting on, where exiting would be the larger harm.
 */
process.on('uncaughtException', (e) => say(`uncaught: ${ e?.stack || e }`));
process.on('unhandledRejection', (e) => say(`unhandled rejection: ${ e?.stack || e }`));

// SIGTERM is state-api.sh's `stop`, which its CLIs are sent too, and which kills what is left of them all once this has
// gone. What a chat has to keep is on disk before closeAll first waits, so this waits for none of them: the next
// agents-api brings them back. SIGINT likewise, for anyone running this by hand.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    say(`${ signal }: closing`);
    // Before the adapters close: a machine's CLI goes on there, for the next agents-api to attach to (C9).
    machineChats?.machinesDetachChats();
    adapterManager?.closeAll?.({ preserveRegistry: true }).catch(() => {});
    closeTerminals();
    closeChats();
    server.close();
    setTimeout(() => process.exit(0), 100);
  });
}

readToken();
// Re-read on a timer: the extension can rotate the token by rewriting the ConfigMap, and the
// kubelet updates the mount in place without this process knowing.
setInterval(readToken, 30_000).unref?.();
watchdog();

server.listen(PORT, '0.0.0.0', () => {
  say(`version ${ VERSION } listening on ${ PORT }${ token ? '' : ' (no token yet; serving nothing until one appears)' }`);
  restoreStructuredSessions().catch((e) => say(`restore structured: ${ e?.message || e }`));
  machinesOf().then((service) => service?.restore()).catch((e) => say(`restore machines: ${ e?.message || e }`));
  setInterval(() => {
    machinesOf().then((service) => service?.tidy()).catch((e) => say(`tidy machines: ${ e?.message || e }`));
  }, MACHINES_TIDY_MS).unref?.();
  endBrowserTunnels();
  // The pod's boot used to start this (mcp-refresh.mjs); here it changes with every release, not with the pod.
  syncMcpTools();
  setInterval(syncMcpTools, MCP_EVERY_MS).unref?.();
  seedModule('structured-idle.mjs').then((lib) => lib && setInterval(() => {
    restIdleStructured(lib).catch((e) => say(`idle pass: ${ e?.message || e }`));
  }, lib.PASS_MS).unref?.());
});
