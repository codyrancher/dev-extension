// Every conversation in the agent pod and what each is doing: the pure half of agents-api's
// `/conversations` (seed/agent/state-api.mjs does the reading; this decides).
//
// A conversation IS a directory under /workspace/sessions (sessions.sh says why in its header),
// so that is what is listed. Its state comes from the facts `sessions.sh states-all` reports -
// whether the pane is there, how long since the transcript moved, the hook's last event - put
// through the one copy of the rules, agent-activity.mjs, which nothing else runs: dev-api and the
// browser take each state from here. A state file whose directory has gone is not a conversation: `end` removes the
// directory and leaves the hook's file behind, so those come back as `orphans`.
//
// Copied flat into /seed by gen-seed.mjs with the two modules it imports, which import nothing.
import { activityBucket } from './agent-activity.mjs';
import { conversationProject, conversationLabel, isConversationId } from './conversation-id.mjs';

/** What a title may hold, as sessions.sh's title_of cuts it. */
const TITLE_MAX = 200;
const MESSAGE_MAX = 500;
const REASON_MAX = 80;

/**
 * The `states-all` listing, as facts by id.
 *
 * One line per conversation with a state file: id, alive (yes/no/rest), seconds since the
 * transcript or a subagent's last moved (-1 for none), and the state file's first 800 bytes.
 * `complete` is whether the script said it ran to the end (`@@end`): a listing cut off half way
 * must not read as conversations having gone.
 *
 * @param {string} text
 * @returns {{ complete: boolean, facts: Map<string, object> }}
 */
export function parseStates(text) {
  const facts = new Map();
  let complete = false;

  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '');

    if (line === '@@end') {
      complete = true;
      continue;
    }

    const [id, alive, wrote, head] = line.split('\t');

    if (!id || !isConversationId(id)) {
      continue;
    }
    let hook = {};

    try {
      hook = JSON.parse(head || '{}');
    } catch { /* a state file caught between the hook's write and its rename; the next read has it whole */ }

    facts.set(id, {
      alive:        alive === 'yes',
      resting:      alive === 'rest',
      wroteAgo:     Number.isFinite(Number(wrote)) ? Number(wrote) : -1,
      event:        String(hook.event || ''),
      notification: String(hook.notification || ''),
      message:      String(hook.message || '').slice(0, MESSAGE_MAX),
      reason:       String(hook.reason || '').slice(0, REASON_MAX),
      at:           String(hook.at || ''),
      transcript:   String(hook.transcript || ''),
    });
  }

  return { complete, facts };
}

/** A title as a tab can show it: no control characters, and no longer than title_of allows. */
export function cleanTitle(text) {
  return String(text || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, TITLE_MAX); // eslint-disable-line no-control-regex
}

/**
 * The last title claude gave a conversation in a stretch of its transcript, or ''.
 *
 * `{"type":"ai-title","aiTitle":"...",...}` lines, the last one winning because claude renames a
 * conversation as it goes. Parsed as JSON rather than cut out with a pattern, so a title with a
 * quote in it is read whole; a line cut off at either end of the stretch fails to parse and is
 * skipped, which is why the reader overlaps its stretches.
 */
export function aiTitleIn(text) {
  let found = '';

  for (const line of String(text || '').split('\n')) {
    if (!line.includes('"type":"ai-title"')) {
      continue;
    }
    try {
      const entry = JSON.parse(line);

      if (entry?.type === 'ai-title' && typeof entry.aiTitle === 'string' && cleanTitle(entry.aiTitle)) {
        found = cleanTitle(entry.aiTitle);
      }
    } catch { /* cut off at the edge of what was read */ }
  }

  return found;
}

/** Which directory names under /workspace/sessions are conversations, by the shape of the id. */
export function conversationIds(names) {
  return names.filter((name) => isConversationId(name)).sort();
}

/** One workspace's part of a listing, or all of it for ''. */
export function inWorkspace({ conversations, orphans }, workspace) {
  if (!workspace) {
    return { conversations, orphans };
  }

  return {
    conversations: conversations.filter((c) => c.workspace === workspace),
    orphans:       orphans.filter((id) => conversationProject(id) === workspace),
  };
}

/** A name somebody typed, then the one claude gave it, then what the id itself says. */
export function titleOf(id, manual, ai) {
  return cleanTitle(manual) || cleanTitle(ai) || conversationLabel(id);
}

/** The CLI on line six of a pane record, as cli_of reads it: one lowercase word or nothing. */
export function cliOf(paneRecord) {
  return String(paneRecord || '').split('\n')[5]?.replace(/[^a-z]/g, '').slice(0, 16) || '';
}

/**
 * A rev that only goes up, and goes up past anything an earlier process handed out.
 *
 * The time of the change in milliseconds, or one past the last rev when the clock has not moved:
 * a service restarted with nothing in memory still answers revs above the ones its predecessor
 * gave, so a reader holding a rev never sees one go backwards.
 */
export function nextRev(previous, now) {
  return Math.max((Number(previous) || 0) + 1, Math.floor(now));
}

/**
 * Fold one listing into what is held, and answer every conversation with its state and rev.
 *
 * `held` maps id to `{ born, state, title, rev }` and is updated in place: it is what lets a state
 * of `''` (the rules' "nothing believable", a pane absent while the pod settles) keep the last
 * believable one rather than flicker, and what moves `rev` exactly when a conversation's state,
 * title or birth changes. A different `born` under the same id is a new conversation that reused
 * the id, and inherits nothing.
 *
 * @param {Map<string, object>} held
 * @param {{ dirs: { id: string, born: string, title: string, cli: string }[], facts: Map<string, object>,
 *   podStartedMs: number, at: number, now: number }} listing `at` is when the facts were read,
 *   which is the moment their ages are counted from.
 * @returns {{ conversations: object[], orphans: string[], changed: boolean }}
 */
export function foldConversations(held, {
  dirs, facts, podStartedMs = 0, at, now,
}) {
  const conversations = [];
  const present = new Set();
  let changed = false;

  // By code unit, not localeCompare: a collation puts `_` before `-`, and the pod's ICU is not the browser's.
  for (const dir of [...dirs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const fact = facts.get(dir.id) || null;
    const before = held.get(dir.id);
    const same = before && before.born === dir.born;
    // No state file: never opened, which the rules answer `none` for.
    const signals = fact || {
      alive: false, resting: false, wroteAgo: -1, event: '', notification: '', at: '',
    };
    const bucket = activityBucket(signals, podStartedMs, at);
    const state = bucket || (same ? before.state : '');
    const moved = !same || before.state !== state || before.title !== dir.title;
    const rev = moved ? nextRev(before?.rev, now) : before.rev;

    present.add(dir.id);
    changed = changed || moved;
    held.set(dir.id, {
      born: dir.born, state, title: dir.title, rev,
    });

    const workspace = conversationProject(dir.id);

    conversations.push({
      id:           dir.id,
      kind:         workspace ? 'workspace' : 'drawer',
      workspace,
      title:        dir.title,
      cli:          dir.cli,
      born:         dir.born,
      state,
      rev,
      alive:        !!fact?.alive,
      resting:      !!fact?.resting,
      wroteAgo:     fact ? fact.wroteAgo : -1,
      event:        fact?.event || '',
      notification: fact?.notification || '',
      message:      fact?.message || '',
      reason:       fact?.reason || '',
      at:           fact?.at || '',
      transcript:   fact?.transcript || '',
    });
  }

  for (const id of [...held.keys()]) {
    if (!present.has(id)) {
      held.delete(id);
      changed = true;
    }
  }

  const orphans = [...facts.keys()].filter((id) => !present.has(id)).sort();

  return { conversations, orphans, changed };
}
