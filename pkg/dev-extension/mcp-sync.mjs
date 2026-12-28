/**
 * Every CLI's MCP config kept in step with mcp-tools.mjs, and its tools started. In /seed (gen-seed's SHARED), as the
 * pane user:
 *
 * - `node /seed/mcp-sync.mjs sync <home> [quick]`: agents-api, at its start, every minute, and (quick, with the last
 *   answer from the person's store) before a structured chat starts. So a key saved in Settings reaches the next chat
 *   with no pod restart. It prints each CLI's servers by name, never a value.
 * - `node /seed/mcp-sync.mjs run <name>`: `/seed/<name>-mcp.sh`, which a CLI starts. The key is read from the person's
 *   store as the server starts and handed to it in its environment, never in argv, a file or stdout, so revoking it in
 *   Settings is enough to stop it working.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SINKS, TOOLS, acpShape, wantedOf,
} from './mcp-tools.mjs';

/** Beside the home (/workspace/.mcp-tools.json), 0600: an adopted server's env may carry a secret it needs to start. */
export const stateFile = (home) => path.join(path.dirname(home), '.mcp-tools.json');

/** A file's JSON: undefined when there is none, null when it cannot be read as an object. */
function readJson(file) {
  try {
    const got = JSON.parse(fs.readFileSync(file, 'utf8'));

    return got && typeof got === 'object' ? got : null;
  } catch (e) {
    return e.code === 'ENOENT' ? undefined : null;
  }
}

const readState = (home) => ({
  adopted: {}, off: [], wrote: {}, gates: {}, ...readJson(stateFile(home)),
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const mark = (entry) => crypto.createHash('sha256').update(JSON.stringify(entry)).digest('hex').slice(0, 16);

/**
 * One pass over every CLI's config. `gates` is which Workbench tools have their key (the store's answer; a quick pass
 * takes the last one's). Answers each CLI's servers now, by name.
 *
 * A hand change wins, everywhere. A server in a config that this did not put there (`claude mcp add`, an edit) is
 * adopted and goes to every CLI, and one edited by hand takes the edit with it. One this put there that is gone was
 * removed by hand, and goes from every CLI; a Workbench tool removed so stays off until a hand puts it back. A config
 * that is missing or cannot be read says nothing, and is not written. One a person parked (`disabled`) is theirs.
 */
export function sync(home, { gates, tools = TOOLS, sinks = SINKS } = {}) {
  const state = readState(home);
  const off = new Set(state.off);
  const configs = {};

  state.gates = gates || state.gates;
  for (const [cli, sink] of Object.entries(sinks)) {
    const file = sink.file(home);
    const cfg = readJson(file);

    if (cfg === null || (cfg === undefined && !sink.create)) {
      continue;
    }
    const servers = cfg?.mcpServers || {};
    const wrote = state.wrote[cli] || {};

    configs[cli] = { file, cfg: cfg || {}, servers };
    for (const name of cfg ? Object.keys(wrote) : []) {
      if (!servers[name]) {
        tools[name] ? off.add(name) : delete state.adopted[name];
      }
    }
    for (const [name, entry] of Object.entries(servers)) {
      if (!entry || typeof entry !== 'object' || entry.disabled || !(entry.command || entry.url || entry.serverUrl)) {
        continue;
      }
      if (tools[name]) {
        name in wrote || off.delete(name);
      } else if (mark(entry) !== wrote[name]) {
        state.adopted[name] = sink.from(entry);
      }
    }
  }
  state.off = [...off];
  const wanted = wantedOf(state, tools);
  const now = {};

  for (const [cli, { file, cfg, servers }] of Object.entries(configs)) {
    const sink = sinks[cli];
    const next = { ...servers };
    const wrote = {};

    for (const name of new Set([...Object.keys(tools), ...Object.keys(state.wrote[cli] || {}), ...Object.keys(wanted)])) {
      if (next[name]?.disabled) {
        continue;
      }
      if (!wanted[name]) {
        delete next[name];
        continue;
      }
      // One that already says what is wanted stays as it is written: a person's own keys and order are theirs.
      same(next[name] && sink.from(next[name]), wanted[name]) || (next[name] = sink.to(wanted[name]));
      wrote[name] = mark(next[name]);
    }
    state.wrote[cli] = wrote;
    now[cli] = Object.keys(next);
    if (!same(next, servers)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // Renamed into place: a CLI starting meanwhile reads the old one or the new. 0600, an adopted env being in it.
      const to = fs.existsSync(file) ? fs.realpathSync(file) : file;
      const tmp = `${ to }.${ process.pid }.tmp`;

      fs.writeFileSync(tmp, `${ JSON.stringify({ ...cfg, mcpServers: next }, null, 2) }\n`, { mode: 0o600 });
      fs.renameSync(tmp, to);
    }
  }
  fs.writeFileSync(stateFile(home), JSON.stringify(state), { mode: 0o600 });
  fs.chmodSync(stateFile(home), 0o600);

  return now;
}

/** A CLI's tools as ACP's session/new and session/load take them, for a sink with `acp`; [] for every other. */
export function acpServers(cli, home, { tools = TOOLS, sinks = SINKS } = {}) {
  return sinks[cli]?.acp ? acpShape(wantedOf(readState(home), tools)) : [];
}

/** Workbench tool `name`, started with its key in its environment and nowhere else, on the CLI's own stdio. */
async function run(name) {
  const tool = TOOLS[name];

  if (!tool) {
    throw new Error(`Workbench has no tool called ${ name }.`);
  }
  const { personStoreValue } = await import('./person-store.mjs');
  const key = personStoreValue(tool.secret);

  if (!key) {
    throw new Error(`No ${ tool.label } key is set; add one in Workbench's Settings.`);
  }
  for (const dir of tool.dirs || []) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {}
  }
  const child = spawn(tool.command, tool.args, { stdio: 'inherit', env: { ...process.env, ...tool.env, [tool.secret]: key } });

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('error', (e) => {
    process.stderr.write(`${ tool.command }: ${ e.message }\n`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

/** `sync` as agents-api runs it: the person's store read for each tool's gate, unless quick. */
async function syncCommand(home, quick) {
  let gates;

  if (!quick) {
    const { personStoreData, personStoreValue } = await import('./person-store.mjs');
    const store = personStoreData({ unread: null });

    // Not read (dev-api restarts with each release) is not without a key: the last answer stands, as in a quick pass.
    gates = store && Object.fromEntries(Object.entries(TOOLS).map(([name, { secret }]) => [name, Boolean(personStoreValue(secret, store))]));
  }
  const now = sync(home, { gates });

  process.stdout.write(`${ Object.entries(now).map(([cli, names]) => `${ cli }: ${ names.join(', ') || 'none' }`).join('; ') }\n`);
}

const invoked = (() => {
  try {
    return fs.realpathSync(process.argv[1] || '') === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invoked) {
  // The store is read as the pod, by its account's name (multi-user phase 3, I8), as `<name>-mcp.sh` reads it: a pane
  // has no apiserver address, and a kubeconfig of the person's would read it as them.
  process.env.KUBECONFIG = '/seed/pod-kubeconfig';
  const [verb, arg, quick] = process.argv.slice(2);
  const how = { run: () => run(arg), sync: () => syncCommand(arg || process.env.HOME, quick === 'quick') }[verb];

  (how ? how() : Promise.reject(new Error('usage: mcp-sync.mjs run <name> | sync <home> [quick]'))).catch((e) => {
    process.stderr.write(`${ e.message }\n`);
    process.exit(1);
  });
}
