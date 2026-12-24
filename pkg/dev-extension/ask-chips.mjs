// Pure helpers for ConversationAskChips: finding conversations waiting for an answer and deciding where a click goes.
import { conversationLabel } from './conversation-id.mjs';

/** The most of a question a chip carries; the whole of it is in the conversation. */
const CHIP_QUESTION_MAX = 80;

/** What a plan asks, in the words dev-api's `question` gives it (server.mjs detailOf's header). */
const PLAN_ASKS = 'A plan to approve';

/** How long a newly-entered `input` conversation must persist before a self-fed ask chip appears. */
export const ASK_CHIP_SETTLE_MS = 1_500;

/** Future timestamps beyond this drift are treated as settled so a skewed browser clock never hides a real ask. */
const ASK_CHIP_SKEW_MS = 2_000;

function parseAskTime(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : NaN;
  }
  if (typeof value === 'string' && value.trim()) {
    return Date.parse(value);
  }

  return NaN;
}

function askTimestamp(c) {
  for (const field of [c?.hookAt, c?.at, c?.changedAt]) {
    const ms = parseAskTime(field);

    if (Number.isFinite(ms)) {
      return ms;
    }
  }

  return NaN;
}

function askRemainingSettleMs(c, now, settleMs) {
  if (!(settleMs > 0)) {
    return 0;
  }
  const stamp = askTimestamp(c);

  if (!Number.isFinite(stamp)) {
    return 0;
  }
  const age = now - stamp;

  if (age < -ASK_CHIP_SKEW_MS || age >= settleMs) {
    return 0;
  }

  return settleMs - age;
}

/**
 * What a waiting conversation asks, in its own words, or '': a structured chat's open request (`ask`,
 * agent-conversations.mjs adapterAsk) when it has one, which is what it waits on now, where `question` was read when it
 * began waiting and may be the request before it (a plan approved, then claude's Write asks); a permission asks
 * nothing. Else its question's text (dev-api's `question`), else the question's header. Next up's card title
 * (next-up.mjs agentTitle) and the ask chip both name a conversation with no title of its own by it.
 */
export function conversationQuestion(c) {
  const ask = c?.ask;

  if (ask?.tool) {
    return ask.tool === 'AskUserQuestion' ? String(ask.text || '').replace(/\s+/g, ' ').trim() : ask.tool === 'ExitPlanMode' ? PLAN_ASKS : '';
  }
  const q = c?.question || {};

  return String(q.questions?.[0]?.question || q.question || q.text || q.header || '').replace(/\s+/g, ' ').trim();
}

/**
 * A permission's name, as the chat's card gives it to a screen reader (ChatQuestion.vue cardName): "Claude asks to run
 * Bash", or "Claude asks for permission" when the tool is not known.
 */
export function asksToRun(tool, who = 'Claude') {
  return tool ? `${ who } asks to run ${ tool }` : `${ who } asks for permission`;
}

/**
 * A structured chat's open request named as a permission (asksToRun), or '' for a question, which is not one even
 * with no words: "A subagent asks to run Bash" when one of claude's subagents asks. A plan never comes to this: what it
 * asks names it first (conversationQuestion). Next up's card title (next-up.mjs agentTitle) names a subagent's ask by
 * it too, before claude's last words.
 */
export function conversationPermission(c) {
  const tool = String(c?.ask?.tool || '');

  if (!tool || tool === 'AskUserQuestion') {
    return '';
  }

  return asksToRun(tool, c.ask.subagent === true ? 'A subagent' : c.cli === 'agy' ? 'Antigravity' : 'Claude');
}

/**
 * Extract conversations currently waiting on the person (`state === 'input'`) from a `/conversations` payload or array.
 * Optionally filter to one workspace name.
 */
export function asksFromConversations(source, { workspace = '', now = Date.now(), settleMs = 0 } = {}) {
  const list = Array.isArray(source) ? source : (Array.isArray(source?.conversations) ? source.conversations : []);
  const wantWs = String(workspace || '').trim();
  const out = [];

  for (const c of list) {
    if (!c || !c.id || c.state !== 'input' || c.alive === false || c.endedByShare) {
      continue;
    }
    const ws = String(c.workspace || '').trim();

    if (wantWs && ws !== wantWs) {
      continue;
    }
    if (askRemainingSettleMs(c, now, settleMs) > 0) {
      continue;
    }
    // Its own title where its source has one (dev-api's document has none), else what it asks, else the permission it
    // waits on, else its number.
    const own = String(c.title || '').trim();
    const asked = conversationQuestion(c);
    const permission = conversationPermission(c);
    const title = (own && own !== conversationLabel(c.id) ? own : '') ||
      (asked.length > CHIP_QUESTION_MAX ? `${ asked.slice(0, CHIP_QUESTION_MAX - 1).trimEnd() }…` : asked) ||
      permission || conversationLabel(c.id);

    out.push({
      id:        String(c.id),
      title,
      // A permission's name says it asks already ("Claude asks to run Bash"): no "needs an answer" after it.
      sentence:  title === permission,
      workspace: ws,
      kind:      String(c.kind || (ws ? 'workspace' : 'drawer')),
      comment:   '',
    });
  }

  return out;
}

/**
 * Shortest remaining settle delay (in ms) across eligible `input` conversations, or 0 when none are settling.
 */
export function nextAskSettleMs(source, { workspace = '', now = Date.now(), settleMs = ASK_CHIP_SETTLE_MS } = {}) {
  if (!(settleMs > 0)) {
    return 0;
  }
  const list = Array.isArray(source) ? source : (Array.isArray(source?.conversations) ? source.conversations : []);
  const wantWs = String(workspace || '').trim();
  let shortest = 0;

  for (const c of list) {
    if (!c || !c.id || c.state !== 'input' || c.alive === false || c.endedByShare) {
      continue;
    }
    const ws = String(c.workspace || '').trim();

    if (wantWs && ws !== wantWs) {
      continue;
    }
    const rem = askRemainingSettleMs(c, now, settleMs);

    if (rem > 0 && (!shortest || rem < shortest)) {
      shortest = rem;
    }
  }

  return shortest;
}

/**
 * Where clicking an ask chip navigates when the host does not handle `@pick` itself:
 * a workspace conversation opens that workspace straight onto the conversation;
 * a drawer/global conversation opens the agent panel on that session.
 */
export function askDestination(ask) {
  const id = String(ask?.id || '').trim();

  if (!id) {
    return null;
  }
  const workspace = String(ask?.workspace || '').trim();

  if (workspace) {
    return { kind: 'workspace', workspace, view: { open: 'conversation', focus: id } };
  }

  return { kind: 'drawer', id };
}
