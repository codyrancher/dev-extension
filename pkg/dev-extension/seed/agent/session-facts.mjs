// `sessions.sh states-all`, `states <project>`, `state <id>` and `list [<project>]`, answered inside agents-api: the same
// lines, for one tmux process and a stat of each file. The script starts about ten processes for each conversation ever
// held, 4,749 for 446, and on a full machine it was killed before it was through and begun again (2026-12-27). It says
// what each number means, and why; it stays for a dev-api that runs it by exec, so a rule changed here is changed there
// (tests/session-facts.test.mjs runs both over one folder).
import fs from 'node:fs';

const TAIL_BYTES = 65_536;
const HEAD_BYTES = 800;
/** agent-activity.mjs's: a subagent that wrote this lately works, and one quiet for less than the second may be in its turn. */
const WORKING_S = 90;
const OPEN_TURN_S = 600;
/** Files asked about at once: the file system calls share four threads with every other read here. */
const AT_ONCE = 8;
const TURN_OVER = ['turn_duration', 'stop_hook_summary', 'away_summary'].map((kind) => `"type":"system","subtype":"${ kind }"`);
/** Per session, whether its screen shows agy's work in the background, then its name: what the script captures each pane for. */
const PANES_FORMAT = '#{C/r:([1-9][0-9]* (task|agent|subagent)\\(s\\)|\\[[0-9][0-9]:[0-9][0-9]:[0-9][0-9]\\].*running)} #{session_name}';
const AGY_ROOT = /^(.*\/\.gemini\/antigravity-cli\/brain\/.*)\/\.system_generated\/logs\//;
const ANY_CONVERSATION = /^(?:agent-(?:.*-)?|agent_.*-|[phm]-.*-)[0-9]+$/;
const KINDS = { '': 'p', 'private:': 'h', 'machine:': 'm' };

/** `fn` of each, AT_ONCE at a time, in the order given. */
async function each(list, fn) {
  const out = [];
  let next = 0;

  await Promise.all(Array.from({ length: AT_ONCE }, async() => {
    while (next < list.length) {
      const i = next++;

      out[i] = await fn(list[i]);
    }
  }));

  return out;
}

/** The ids a project's `list` and `states` are of: its base, then an ordinal, or a location and an ordinal. Null for a name the script refuses. */
function idsOf(project) {
  const [, kind = '', name] = /^(private:|machine:)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)$/.exec(project) || [];

  return !project || name ? new RegExp(`^${ project ? `${ KINDS[kind] }-${ name }` : 'agent' }(?:_[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)?-[0-9]+$`) : null;
}

/**
 * @param {{ root: string, tmux: (format: string) => Promise<string>, who: (id: string) => Promise<{ title: string, cli: string }> }} deps
 *   `root` holds `sessions/`; `tmux` is `tmux list-sessions -F <format>` as the pane's user, '' with no server.
 * @returns {(verb: string, arg?: string) => Promise<string | null>} what the script prints; null for what only it answers
 */
export function sessionFacts({ root, tmux, who }) {
  const sessions = `${ root }/sessions`;
  /** What was read of each file, by path, until its size or its times move. */
  const held = new Map();
  let pass = 0;
  let walking = Promise.resolve();

  /** A plain file's stat, or null. Read as root, so a link is not followed, and only here: a mount elsewhere can hang. */
  async function statOf(file) {
    const st = file.startsWith(`${ root }/`) && !file.includes('/../') ? await fs.promises.lstat(file).catch(() => null) : null;

    return st?.isFile() ? { size: st.size, at: Math.floor(st.mtimeMs / 1000), key: [st.ino, st.size, st.mtimeMs, st.ctimeMs].join() } : null;
  }

  /** `read(text)` of the last `bytes` of a file, one character a byte, kept until the file moves. */
  async function kept(file, st, bytes, read) {
    let had = held.get(file);

    if (had?.key !== st.key) {
      const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
      const handle = await fs.promises.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK).catch(() => null);
      const room = Buffer.alloc(Math.min(st.size, bytes));
      const got = await handle?.read(room, 0, room.length, st.size - room.length).catch(() => null);

      await handle?.close().catch(() => {});
      had = { key: got ? st.key : '', value: read(room.toString('latin1', 0, got?.bytesRead || 0)) };
      held.set(file, had);
    }
    had.pass = pass;

    return had.value;
  }

  const stateOf = (text) => ({
    head:       text.slice(0, HEAD_BYTES).replace(/[\n\t\0]/g, ''),
    // Its bytes back as they were, for a path that is not ASCII.
    transcript: Buffer.from(text.split('\n').map((line) => /^.*"transcript":"([^"]*)"/s.exec(line)?.[1]).find((path) => path !== undefined) || '', 'latin1').toString(),
  });

  /** What the last line with a time says of the turn: over, for the main transcript; `closed`, for a subagent's. */
  const turnOf = (text) => {
    const last = text.split('\n').findLast((line) => line.includes('"timestamp":"')) || '';

    return { over: TURN_OVER.some((end) => last.includes(end)), closed: !last || (last.includes('"type":"assistant"') && last.includes('"stop_reason":"end_turn"')) };
  };

  const namesIn = (dir) => fs.promises.readdir(dir).catch(() => []);

  /** One conversation's line, as the script's loop makes it. */
  async function lineOf(id, { now, files, panes, wide }) {
    const file = `${ sessions }/${ id }.state.json`;
    const st = await statOf(file);

    if (!st) {
      return '';
    }
    const { head, transcript } = await kept(file, st, 1024 * 1024, stateOf);
    const alive = panes.has(id) ? 'yes' : files.has(`${ id }.resting`) ? 'rest' : 'no';
    const main = transcript ? await statOf(transcript) : null;
    let own = 0;
    let sub = 0;
    let live = 0;
    let open = 0;
    let newest = 0;

    if (main) {
      own = (await kept(transcript, main, TAIL_BYTES, turnOf)).over ? 0 : main.at;
      newest = own;
      const beside = `${ transcript.replace(/\.jsonl$/, '') }/subagents`;

      for (const name of (await namesIn(beside)).filter((one) => /^[^.].*\.jsonl$/.test(one))) {
        const one = await statOf(`${ beside }/${ name }`);

        if (!one) {
          continue;
        }
        newest = Math.max(newest, one.at);
        sub = Math.max(sub, one.at);
        if (now - one.at <= WORKING_S) {
          live++;
        } else if (now - one.at <= OPEN_TURN_S && !(await kept(`${ beside }/${ name }`, one, TAIL_BYTES, turnOf)).closed) {
          live++;
          open = Math.max(open, one.at);
        }
      }
      const agy = AGY_ROOT.exec(transcript)?.[1];

      if (agy) {
        for (const name of (await namesIn(`${ agy }/.system_generated/subagents`)).filter((one) => /^[^.].*\.json$/.test(one))) {
          const one = await statOf(`${ agy.slice(0, agy.lastIndexOf('/')) }/${ name.slice(0, -5) }/.system_generated/logs/transcript.jsonl`);

          sub = Math.max(sub, one?.at || 0);
          live += one && now - one.at <= WORKING_S ? 1 : 0;
        }
        sub = panes.get(id) ? now : sub;
      }
    }
    const ago = (at) => (at > 0 ? now - at : -1);
    const helpers = ago(sub) < 0 ? [] : wide ? [ago(sub), live, ago(open), ago(own)] : [ago(sub)];

    return `${ [id, alive, ago(newest), head, ...helpers].join('\t') }\n`;
  }

  async function states(listed, wide) {
    const now = Math.floor(Date.now() / 1000);
    const [entries, screens] = await Promise.all([fs.promises.readdir(sessions, { withFileTypes: true }), tmux(PANES_FORMAT)]);
    const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort());
    const panes = new Map([...screens.matchAll(/^(\d*) mc-(.+)$/gm)].map(([, busy, id]) => [id, Number(busy) > 0]));
    const idsWith = (end) => [...files].filter((name) => name.endsWith(end)).map((name) => name.slice(0, -end.length)).filter((id) => listed.test(id));
    const lines = await each(idsWith('.state.json'), (id) => lineOf(id, {
      now, files, panes, wide,
    }));
    const rests = wide ? idsWith('.resting').filter((id) => !files.has(`${ id }.state.json`) && !panes.has(id)).map((id) => `${ id }\trest\t-1\t\n`) : [];

    return Buffer.from([...lines, ...rests, wide ? '@@end\n' : ''].join(''), 'latin1').toString();
  }

  /** Every conversation's lines. A second one waits for the first, and what no line needed is forgotten. */
  async function everyState() {
    pass++;
    const text = await states(ANY_CONVERSATION, true);

    for (const [file, { pass: read }] of held) {
      read < pass && held.delete(file);
    }

    return text;
  }

  async function list(listed) {
    const dirs = (await fs.promises.readdir(sessions, { withFileTypes: true })).filter((entry) => entry.isDirectory() && listed.test(entry.name));
    const ids = dirs.map((entry) => `${ entry.name }/`).sort().map((name) => name.slice(0, -1));

    return (await each(ids, async(id) => {
      const { title, cli } = await who(id);

      return `${ id }\t${ title }\t${ cli }\n`;
    })).join('');
  }

  return async(verb, arg = '') => {
    if (verb === 'states-all') {
      return (walking = walking.then(everyState, everyState));
    }
    if (verb === 'state') {
      return /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(arg) ? states(new RegExp(`^${ arg }$`), true) : null;
    }
    const listed = ['list', 'states'].includes(verb) ? idsOf(arg) : null;

    return listed && (verb === 'list' ? list(listed) : states(listed, false));
  };
}
