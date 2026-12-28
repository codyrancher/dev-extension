// Every conversation in the agent pod and what each is doing: the pure half of agents-api's
// `/conversations` (seed/agent/state-api.mjs does the reading; this decides).
//
// A conversation IS a directory under /workspace/sessions (sessions.sh says why in its header),
// so that is what is listed. Its state comes from the facts `sessions.sh states-all` reports -
// whether the pane is there, how long since the transcript moved, the hook's last event - put
// through the one copy of the rules, agent-activity.mjs, which nothing else runs: dev-api and the
// browser take each state from here. A state file whose directory has gone is not a conversation: `end` removes the
// directory and leaves the hook's file behind, so those come back as `orphans`. And a state file
// written before the conversation's generation (`.born`, which `sessions.sh new` stamps) is the
// previous holder of a reused id's, so it is not this conversation's state either.
//
// Copied flat into /seed by gen-seed.mjs with the two modules it imports, which import nothing.
import { activityBucket, AGY_AUTH_SETTLE_MS } from './agent-activity.mjs';
import { conversationProject, conversationPrivate, conversationLabel, isConversationId } from './conversation-id.mjs';

/** What a title may hold, as sessions.sh's title_of cuts it. */
const TITLE_MAX = 200;
const MESSAGE_MAX = 500;
const REASON_MAX = 80;
/** What an open request's words may run to on its row (adapterAsk); the whole of it is in the chat's card. */
const ASK_TEXT_MAX = 300;
const clipTo = (value, max) => {
  const text = String(value || '').trim();

  return text.length > max ? `${ text.slice(0, max - 1).trimEnd() }…` : text;
};

/**
 * What a structured chat's open request asks, `{ tool, text }`, or null with none open: what My Work's row says
 * of a conversation waiting on its person (next-up.mjs PREP_LINE). Read from the adapter's request as the chat's card
 * reads it (chat-conversation.ts dialogFromAdapterRequests): a question's own text, a permission's command or
 * description from its call's input (`toolCall.rawInput`), and "Plan ready" for ExitPlanMode. A structured chat's
 * question reaches its transcript only with its answer, and claude's last words before it are not what it asks.
 * `subagent: true` when a subagent asks (the adapter's `agentId`): a background one asks after claude's turn ended,
 * so claude's last words are about something else (verifier's run, 2026-12-20). `options`, a question's or a plan's
 * choices as the card names them (the first question's own, not its Other), for a row that answers in place; a
 * permission has none.
 *
 * @param {object[]} activeRequests the adapter's `activeRequests`, the first of which its card shows
 * @returns {{ tool: string, text: string, options?: string[], subagent?: true } | null}
 */
export function adapterAsk(activeRequests) {
  const req = (Array.isArray(activeRequests) ? activeRequests : []).find((r) => r && typeof r === 'object');

  if (!req) {
    return null;
  }
  const permission = ['permission', 'approval'].includes(req.kind) || ['permission', 'approval'].includes(req.type);
  const tool = String(req.toolCall?.title || '');
  const input = req.toolCall?.rawInput && typeof req.toolCall.rawInput === 'object' ? req.toolCall.rawInput : {};
  const by = req.agentId ? { subagent: true } : {};

  if (permission && tool === 'ExitPlanMode') {
    // Its Allow and Deny, as the card names them (chat-conversation.ts dialogFromAdapterRequests).
    return {
      tool, text: 'Plan ready', options: ['Approve', 'No, keep planning'], ...by,
    };
  }
  if (permission) {
    const said = [input.command, input.description, req.prompt, req.message, tool].find((one) => typeof one === 'string' && one.trim());

    return { tool, text: clipTo(said, ASK_TEXT_MAX), ...by };
  }
  const first = Array.isArray(req.questions) ? req.questions.find(Boolean) : null;
  const options = [].concat(first?.options || req.options || []).filter((o) => !o?.input).map((o) => String(o?.label ?? o?.name ?? '')).filter(Boolean);

  return {
    tool: tool || 'AskUserQuestion', text: clipTo(first?.question || req.prompt || req.question || req.message || '', ASK_TEXT_MAX), ...options.length && { options }, ...by,
  };
}

/**
 * The members of a state file's head that are whole, when the head is cut short.
 *
 * The listing carries only a state file's first 800 bytes, and a UserPromptSubmit's prompt runs to
 * 2000 characters: every prompt over about 500 (a skill's instructions, a pasted comment, the
 * `<task-notification>` claude delivers when a background subagent finishes) left JSON that did not
 * parse. The hook was then read as nothing at all - no event, no `at`, no transcript - and a turn
 * that went quiet for ninety seconds, a test run or a long thought, read `idle` until it wrote
 * again, its title and its cost going with the transcript (2026-12-01: 209 such spells in two
 * months of turns, replayed). The hook writes the short fields first and the free text last, so
 * the members before the cut are the ones the rules read. Each candidate is parsed, so a cut inside
 * a string, or inside a nested object, never passes for a member.
 */
function hookOfHead(head) {
  const text = String(head || '');

  try {
    return JSON.parse(text || '{}');
  } catch { /* cut short: the members before the cut */ }
  for (let cut = text.lastIndexOf(',"'), tries = 0; cut > 0 && tries < 64; cut = text.lastIndexOf(',"', cut - 1), tries++) {
    try {
      const hook = JSON.parse(`${ text.slice(0, cut) }}`);

      if (hook && typeof hook === 'object' && !Array.isArray(hook)) {
        return hook;
      }
    } catch { /* inside a value: further back */ }
  }

  return {};
}

/**
 * The `states-all` listing, as facts by id.
 *
 * One line per conversation with a state file: id, alive (yes/no/rest), seconds since the
 * transcript or a subagent's last moved (-1 for none), and the state file's first 800 bytes; then,
 * where there are subagents, seconds since one last moved, how many are working, and seconds since
 * one still in the middle of its turn last moved (-1 for none).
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

    const [id, alive, wrote, head, sub, live, open, main] = line.split('\t');

    if (!id || !isConversationId(id)) {
      continue;
    }
    const hook = hookOfHead(head);

    facts.set(id, {
      alive:        alive === 'yes',
      resting:      alive === 'rest',
      wroteAgo:     Number.isFinite(Number(wrote)) ? Number(wrote) : -1,
      ...(sub !== undefined && Number.isFinite(Number(sub)) ? { subAgo: Number(sub) } : {}),
      // How many subagents are writing now (sessions.sh's 6th column): the tab's count.
      ...(live !== undefined && Number.isFinite(Number(live)) ? { subLive: Number(live) } : {}),
      // A subagent in the middle of its turn, however quiet (sessions.sh's 7th column; agent-activity.mjs).
      ...(open !== undefined && open !== '' && Number.isFinite(Number(open)) && Number(open) >= 0 ? { subOpenAgo: Number(open) } : {}),
      // The main transcript alone (the 8th), where `wroteAgo` counts its subagents in.
      ...(main !== undefined && main !== '' && Number.isFinite(Number(main)) ? { mainAgo: Number(main) } : {}),
      // agy's Stop with background work still running, which agy takes up by itself when it ends.
      ...(hook.fullyIdle === false ? { fullyIdle: false } : {}),
      event:        String(hook.event || ''),
      notification: String(hook.notification || ''),
      ...(hook.agyWaiting ? { agyWaiting: String(hook.agyWaiting) } : {}),
      message:      String(hook.message || '').slice(0, MESSAGE_MAX),
      reason:       String(hook.reason || '').slice(0, REASON_MAX),
      at:           String(hook.at || ''),
      transcript:   String(hook.transcript || ''),
      stamp:        hookStamp(hook, head),
    });
  }

  return { complete, facts };
}

/**
 * When the hook wrote a state file, in ms, or NaN when it cannot be told.
 *
 * Its own `at`, which it writes second, right after the event: whole in any head hookOfHead can
 * read, and otherwise read out of the bytes, for a head cut before its second member ends.
 */
function hookStamp(hook, head) {
  const at = typeof hook.at === 'string' ? hook.at : (/"at":"([0-9T:.Z-]{10,40})"/.exec(String(head || ''))?.[1] || '');

  return Date.parse(at);
}

/** A generation stamp as `sessions.sh new` writes it into `.born`, or '' for anything else. */
export function bornStamp(text) {
  const stamp = String(text || '').trim();
  const ms = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$/.test(stamp) ? Date.parse(stamp) : NaN;

  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

/**
 * A conversation's facts if they are this conversation's; for a reused id, only what the listing
 * read of the pane itself, when the state file is the previous holder's: written before the
 * generation `new` stamped.
 *
 * Whether the pane runs comes from tmux at the time of the listing, not from the file, so it is
 * this generation's whoever wrote the file. Dropping it with the rest is how an Antigravity
 * conversation in a reused id read "not running" beside its own running pane (2026-11-20): agy
 * writes no hook, so the only file there was the claude's before it.
 *
 * Only for a stamped conversation. One made before the stamp existed has nothing to compare with -
 * its `born` is its directory's, which a file system without birth times can only guess - and it
 * keeps its facts exactly as it did, rather than being reset by a guess.
 */
export function factsOfGeneration(dir, fact) {
  if (!fact || !dir?.stamped) {
    return fact || null;
  }
  if (fact.stamp >= Date.parse(dir.born)) {
    return fact;
  }

  return fact.alive || fact.resting ? {
    alive: fact.alive, resting: fact.resting, wroteAgo: -1, event: '', notification: '', message: '', reason: '', at: '', transcript: '', stamp: NaN,
  } : null;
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

/**
 * Estimated per-million-token USD rates for agy's models, used only when agy has not said what a
 * session cost: its `title` command's payload carries `cost.total_usd` (chat-hook.mjs `title`), which
 * is agy's own figure at list prices and includes subagents. Google publishes no list price for the
 * `gemini-4-*` models this CLI runs, so they take the default rather than an invented one.
 */
const AGY_MODEL_RATES = [
  [/claude.*opus/i, { input: 5, cacheRead: 0.5, output: 25 }],
  [/claude.*sonnet/i, { input: 3, cacheRead: 0.3, output: 15 }],
  [/claude.*haiku/i, { input: 0.8, cacheRead: 0.08, output: 4 }],
  [/gemini.*flash/i, { input: 0.3, cacheRead: 0.03, output: 2.5 }],
  [/gpt-oss/i, { input: 0.5, cacheRead: 0.05, output: 2 }],
];
const AGY_DEFAULT_RATE = { input: 1.25, cacheRead: 0.125, output: 10 };

/**
 * Estimated USD for one Antigravity transcript step that called a model: a `PLANNER_RESPONSE`, or
 * a `CHECKPOINT`, which is the model summarizing the conversation when it compacts and carries the
 * same token counts.
 */
export function agyStepCostUsd(entry) {
  if (entry?.type !== 'PLANNER_RESPONSE' && entry?.type !== 'CHECKPOINT') {
    return 0;
  }
  const input = Math.max(0, Number(entry.input_tokens) || 0);
  const cacheRead = Math.max(0, Number(entry.cache_read_tokens) || 0);
  const output = Math.max(0, Number(entry.output_tokens) || 0);

  if (!input && !cacheRead && !output) {
    return 0;
  }
  const model = String(entry.model || '');
  const rate = AGY_MODEL_RATES.find(([re]) => re.test(model))?.[1] || AGY_DEFAULT_RATE;

  return (input * rate.input + cacheRead * rate.cacheRead + output * rate.output) / 1_000_000;
}

/**
 * What the session had cost by the last `cost-state` line in a stretch of its transcript, in US
 * dollars, or estimated from Antigravity `PLANNER_RESPONSE` token counts when there is no
 * `cost-state` line, or null when the stretch has neither.
 *
 * The CLI writes that line when it flushes the session (an exit, a resume), so it is the cost as of
 * then. Parsed as JSON for the reason aiTitleIn is: a line cut off at an edge is skipped.
 */
export function costIn(text) {
  let found = null;
  let agyTotal = 0;
  let agySteps = 0;

  for (const line of String(text || '').split('\n')) {
    if (line.includes('"type":"cost-state"')) {
      try {
        const entry = JSON.parse(line);
        const usd = Number(entry?.totalCostUSD);

        if (entry?.type === 'cost-state' && Number.isFinite(usd) && usd >= 0) {
          found = usd;
        }
      } catch { /* cut off at the edge of what was read */ }
      continue;
    }
    if ((line.includes('"type":"PLANNER_RESPONSE"') || line.includes('"type":"CHECKPOINT"')) && (line.includes('"input_tokens"') || line.includes('"output_tokens"'))) {
      try {
        const stepUsd = agyStepCostUsd(JSON.parse(line));

        if (stepUsd > 0) {
          agyTotal += stepUsd;
          agySteps++;
        }
      } catch { /* cut off at the edge of what was read */ }
    }
  }

  return found !== null ? found : (agySteps > 0 ? Math.round(agyTotal * 10000) / 10000 : null);
}

/**
 * What the status line or agy hook last said the session had cost (`<id>.cost.json`,
 * seed/chat-hook.mjs), or null.
 *
 * Only for the transcript the conversation is on now: an id handed out again, or a pane that moved
 * to another transcript, leaves a figure that belongs to a different session.
 */
export function liveCostOf(text, transcript) {
  let held = null;

  try {
    held = JSON.parse(String(text || '') || 'null');
  } catch {
    return null;
  }
  const usd = Number(held?.usd);
  const raw = String(transcript || '');
  // agy's hooks name `transcript_full.jsonl`, its status line `transcript.jsonl`: the same session.
  const session = /\/brain\/([^/]+)\/\.system_generated\/logs\/transcript(?:_full)?\.jsonl$/.exec(raw)?.[1]
    || /([^/]+)\.jsonl$/.exec(raw)?.[1]
    || '';

  return Number.isFinite(usd) && usd >= 0 && session && held.sessionId === session ? usd : null;
}

/**
 * A conversation's cost: the status line's running total, or what its transcript last recorded.
 *
 * The larger, since a session's cost only grows and the two are the same session's: the transcript's
 * is behind for a conversation still running, and the status line's is missing for one that has not
 * replied since the status line was set up.
 */
export function conversationCost(live, recorded) {
  const known = [live, recorded].filter((usd) => Number.isFinite(usd) && usd >= 0);

  return known.length ? Math.max(...known) : null;
}

/**
 * What a conversation's pane is started with, from `<id>.launch` (sessions.sh `launch`: four lines, the
 * CLI, its model, effort and mode, each '' for the CLI's own default), or null for a file that says
 * nothing or is not one. Checked to the characters sessions.sh writes, since it goes into a document
 * every page reads.
 */
export function launchOfFile(text) {
  const [cli = '', model = '', effort = '', mode = ''] = String(text || '').split('\n').map((one) => one.trim());
  const value = /^[A-Za-z0-9._:[\]-]{0,80}$/;

  if (!['', 'claude', 'agy'].includes(cli) || ![model, effort, mode].every((one) => value.test(one)) || !(cli || model || effort || mode)) {
    return null;
  }

  return {
    cli, model, effort, mode,
  };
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
 * Whether a conversation reads `working` for what its main agent started alone - its subagents, or agy's background
 * tasks - while the main agent itself has stopped (the person, 2026-12-01: "when the agent is not running but
 * sub-agents are", drawn running in a darker blue). The main agent's own signals are read as the rules read them
 * (agent-activity.mjs activityBucket), without the subagents': its transcript (`mainAgo`) for `wroteAgo`, and nothing
 * open or writing beside it. False where the caller cannot tell the main transcript apart (no `mainAgo`): then
 * nothing says which one is working. Here rather than in agent-activity.mjs, which dev-api carries whole: only
 * agents-api asks it.
 *
 * @param {object} a The signals activityBucket reads.
 * @param {number} podStartedMs
 * @param {number} now
 * @returns {boolean}
 */
export function activityBackground(a, podStartedMs = 0, now = Date.now()) {
  if (a?.mainAgo === undefined || a?.mainAgo === null || activityBucket(a, podStartedMs, now) !== 'working') {
    return false;
  }

  return activityBucket({
    ...a, wroteAgo: Number(a.mainAgo), subAgo: -1, subOpenAgo: -1, fullyIdle: true,
  }, podStartedMs, now) !== 'working';
}

/**
 * Fold one conversation's facts into what is held, and answer it with its state and rev.
 *
 * `held` maps id to `{ born, state, title, cost, rev }` and is updated in place: it is what lets a
 * state of `''` (the rules' "nothing believable", a pane absent while the pod settles) keep the last
 * believable one rather than flicker, and what moves `rev` exactly when a conversation's state,
 * title, cost or birth changes. A different `born` under the same id is a new conversation that reused
 * the id, and inherits nothing - nor do facts from before its generation (factsOfGeneration).
 *
 * @param {Map<string, object>} held
 * @param {{ id: string, born: string, stamped?: boolean, title: string, cli: string, cost?: number|null, asking?: boolean, launch?: object|null, machineAgent?: string }} dir
 * @param {object|null} found The facts the listing has for it, if any.
 * @param {{ podStartedMs?: number, at: number, now: number }} when `at` is when the facts were
 *   read, which is the moment their ages are counted from.
 * @returns {{ record: object, moved: boolean }}
 */
export function foldConversation(held, dir, found, { podStartedMs = 0, at, now }) {
  const fact = factsOfGeneration(dir, found);
  const before = held.get(dir.id);
  const same = before && before.born === dir.born;
  // No state file of its own: never opened, which the rules answer `none` for.
  const signals = fact || {
    alive: false, resting: false, wroteAgo: -1, event: '', notification: '', at: '',
  };
  /*
   * An agy conversation waiting on its person: a question open in its transcript (readIdentity's
   * `asking`, agy-listing.mjs), or what its title command last said it waits on (`AgyWaiting`). agy has
   * no Notification hook to say so, and an agy started before the title command never says it at all.
   */
  const agyAuthStamp = Number.isFinite(fact?.stamp) ? fact.stamp : Date.parse(fact?.at || '');
  const agyAuthSettling = fact?.event === 'AgyWaiting' && fact?.agyWaiting === 'auth' && (!Number.isFinite(agyAuthStamp) || (at - agyAuthStamp) < AGY_AUTH_SETTLE_MS);
  const agyWaiting = dir.cli === 'agy' && !!fact?.alive && !fact?.resting && (!!dir.asking || (fact?.event === 'AgyWaiting' && !agyAuthSettling));
  const bucket = agyWaiting ? 'input' : activityBucket(signals, podStartedMs, at);
  /*
   * claude stopped with work it started in the background still going (`backgroundLive`, which agents-api reads off
   * the main transcript with subagents.mjs backgroundLive): a background shell, a Monitor, a subagent quiet for longer
   * than the rules' windows. It waits on that work and takes it up when it reports, so it is working, for its
   * background alone (assistant-cards-brief spec v1, 3).
   */
  const waitsOnBackground = bucket === 'idle' && !!fact?.alive && !fact?.resting && Number(fact?.backgroundLive) > 0;
  const state = (waitsOnBackground ? 'working' : bucket) || (same ? before.state : '');
  // Working for its subagents alone, the main agent stopped (activityBackground, above); a doubtful
  // listing keeps what was held, as `state` does.
  const background = state === 'working' && (waitsOnBackground || (bucket ? activityBackground(signals, podStartedMs, at) : !!(same && before.background)));
  const cost = Number.isFinite(dir.cost) ? dir.cost : null;
  const subagents = fact?.alive ? Math.max(0, Number(fact?.subLive) || 0) : 0;
  const alive = !!fact?.alive;
  const resting = !!fact?.resting;
  // What it was started with: written just after its directory, so a listing between the two has none yet.
  const launch = dir.launch ? JSON.stringify(dir.launch) : '';
  // A structured chat's open request (state-api.mjs adapterFactOverlay): a second one while it waits moves it too.
  const ask = adapterAsk(fact?.activeRequests);
  const asked = ask ? JSON.stringify(ask) : '';
  const moved = !same || before.state !== state || before.title !== dir.title || (before.cost ?? null) !== cost || (before.subagents || 0) !== subagents || (before.launch || '') !== launch || !!before.background !== background || (before.ask || '') !== asked || (!!bucket && (!!before.alive !== alive || !!before.resting !== resting));
  const rev = moved ? nextRev(before?.rev, now) : before.rev;

  held.set(dir.id, {
    born: dir.born, state, title: dir.title, cost, rev, subagents, launch, background, ask: asked,
    alive: bucket ? alive : !!before?.alive, resting: bucket ? resting : !!before?.resting,
  });

  const workspace = conversationProject(dir.id);

  return {
    moved,
    record: {
      id:           dir.id,
      // A private workspace's (multi-user phase 3) has no workspace and is not the drawer's.
      kind:         workspace ? 'workspace' : conversationPrivate(dir.id) ? 'private' : 'drawer',
      workspace,
      title:        dir.title,
      cli:          dir.cli,
      // US dollars this conversation's session has cost (conversationCost), or null when unknown.
      cost,
      born:         dir.born,
      // Whether `born` is the generation `new` stamped, which a reader may compare to tell a reused
      // id from the conversation before it, or the directory's birth, which it may not.
      stamped:      !!dir.stamped,
      state,
      rev,
      alive,
      resting,
      wroteAgo:     fact ? fact.wroteAgo : -1,
      // Subagents writing now, for the tab: "⧉3" beside its state.
      subagents,
      // Working for its subagents alone, its main agent stopped (activityBackground): Next up's darker blue.
      background,
      event:        fact?.event || '',
      notification: fact?.notification || '',
      message:      fact?.message || '',
      reason:       fact?.reason || '',
      at:           fact?.at || '',
      transcript:   fact?.transcript || '',
      // What its pane was started with (launchOfFile): the chat's model pill draws it until the CLI says.
      ...(dir.launch ? { launch: dir.launch } : {}),
      // Workbench's own agent working on a machine (machine-agent.mjs), not the machine's CLI.
      ...(dir.machineAgent ? { machineAgent: dir.machineAgent } : {}),
      ...(dir.adapter ? { adapter: dir.adapter } : {}),
      ...(ask ? { ask } : {}),
    },
  };
}

/** By code unit, not localeCompare: a collation puts `_` before `-`, and the pod's ICU is not the browser's. */
export function byConversationId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Fold one listing into what is held, and answer every conversation with its state and rev.
 *
 * `keep` is the conversations a read of their own has told more recently than this listing's facts
 * (agents-api's doorbell read, seed/agent/state-api.mjs): each one's held state and rev stand and
 * its record is the one given, since folding older facts over newer would take a conversation back
 * a step - and a step back and forward again is a second stop to anybody counting them.
 *
 * @param {Map<string, object>} held
 * @param {{ dirs: { id: string, born: string, stamped?: boolean, title: string, cli: string }[],
 *   facts: Map<string, object>, podStartedMs: number, at: number, now: number,
 *   keep?: Map<string, object> }} listing
 * @returns {{ conversations: object[], orphans: string[], changed: boolean }}
 */
export function foldConversations(held, {
  dirs, facts, podStartedMs = 0, at, now, keep = new Map(),
}) {
  const conversations = [];
  const present = new Set();
  let changed = false;

  for (const dir of [...dirs].sort(byConversationId)) {
    present.add(dir.id);
    if (keep.has(dir.id)) {
      continue;
    }
    const { record, moved } = foldConversation(held, dir, facts.get(dir.id) || null, { podStartedMs, at, now });

    changed = changed || moved;
    conversations.push(record);
  }
  // What a newer read has, listed or not. The directories are read after the facts, so either may
  // be the newer: a conversation that has just ended stays one more listing, the safe way round.
  for (const record of keep.values()) {
    present.add(record.id);
    conversations.push(record);
  }
  conversations.sort(byConversationId);

  for (const id of [...held.keys()]) {
    if (!present.has(id)) {
      held.delete(id);
      changed = true;
    }
  }

  const orphans = [...facts.keys()].filter((id) => !present.has(id)).sort();

  return { conversations, orphans, changed };
}
