// What an answered question, permission or plan leaves in the history (spec QH3; ask-inline-design.md section 3).
//
// A question and a plan are read from their call in the transcript, so a reload draws them where they were. A
// permission leaves nothing there of its own, so what the person chose is remembered on the page, by the call it was
// about, for as long as the page is open: no new store. Pickers, trust, sign-in, the rate-limit menu, surveys and
// notices are the CLI's own screens, and leave nothing.

/** The calls whose card is a record once answered, in place of their tool row. */
export const ASKING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** claude's result for a call the person turned down, or that was stopped while it waited. */
const REJECTED = /^The user doesn't want to proceed with this tool use\b/;
/** A countdown that ran out on a permission: the CLI decided it (chat-dialog.mjs countdownFrom). */
const SAFETY = /^Permission for this command was denied by a built-in Claude Code safety check/;
const SAID = 'the user said:\n';
/** What the adapter sends claude for a structured No without words (claude-stream-adapter.mjs respondToRequest). */
export const NO_WORDS = 'Denied by user';

/** The words a rejection carries ("To tell you how to proceed, the user said:\n{words}"), or ''. */
export function saidIn(result) {
  const text = String(result || '');
  const at = text.indexOf(SAID);

  return at < 0 ? '' : text.slice(at + SAID.length).trim();
}

/**
 * Each question's answer from the call's result, '' for one left blank. claude writes them as `"{question}"="{answer}"`,
 * one pair after another, a multi-select's ticks joined by commas inside the quotes. Found by the questions it asked
 * rather than by quotes alone, so an answer with a quote in it is read whole.
 *
 * @param {string} result
 * @param {string[]} questions
 * @returns {string[]}
 */
export function answersIn(result, questions) {
  const text = String(result || '');
  const starts = questions.map((q) => {
    const at = q ? text.indexOf(`"${ q }"="`) : -1;

    return at < 0 ? null : { at, from: at + q.length + 4 };
  });
  const after = text.indexOf('. You can now continue');
  // A pair for a question not asked here ends the one before it too, where its own `, "` begins.
  const pairs = [...text.matchAll(/", "(?=(?:[^"\\]|\\.)*"=")/g)].map((m) => m.index + 1);
  const stops = [...starts.filter(Boolean).map((s) => s.at), ...pairs, ...(after >= 0 ? [after] : []), text.length];

  return starts.map((s) => {
    if (!s) {
      return '';
    }
    const part = text.slice(s.from, Math.min(...stops.filter((n) => n > s.from)));
    const close = part.lastIndexOf('"');

    return (close >= 0 ? part.slice(0, close) : part).trim();
  });
}

/** A chosen label as the record shows it: without the terminal's key hint, and only when it says more than yes. */
export function lastingLabel(label) {
  const words = String(label || '').replace(/\s*\((?:esc|shift\+tab|tab|enter)\)\s*$/i, '').trim();

  return /^(?:yes|allow|allow once|approve)\.?$/i.test(words) ? '' : words;
}

/** What a choice did, from its row: a No, or anything else, which is a yes. */
export function decisionOf(chosen) {
  const key = String(chosen?.key || '');
  const label = String(chosen?.label || '');

  return chosen?.action === 'deny' || /^(?:deny|reject|no)\b/i.test(key) || /^(?:no|deny|reject)\b/i.test(label) ? 'deny' : 'allow';
}

/** The key a plan's choice is remembered by when its call has no id yet: what it says, as hookQuestion matches it. */
export function planKey(plan) {
  const said = String(plan || '').replace(/\s+/g, ' ').trim().slice(0, 80);

  return said ? `plan:${ said }` : '';
}

/**
 * The record of a question or a plan call that has its result, or null (still waiting, or nothing to say).
 *
 * @param {{ name: string, input?: any, result?: string, resultIsError?: boolean, id?: string }} row
 * @param {string} agent who asked: "Claude"
 * @param {{ decision?: string, label?: string, words?: string }} [memo] what this page chose, when it did
 */
export function askRecord(row, agent, memo = null) {
  if (!row || !ASKING_TOOLS.has(row.name) || row.result === undefined) {
    return null;
  }
  const result = String(row.result || '');
  // A structured chat's No comes back as the call's error with the denial's own words (claude-stream-adapter.mjs
  // respondToRequest), never as the terminal's sentence.
  const turnedDown = REJECTED.test(result) || memo?.decision === 'deny' || (!!row.resultIsError && memo?.decision !== 'allow');

  if (row.name === 'ExitPlanMode') {
    // A structured No's result is the words themselves, unless they are the adapter's own or claude's error.
    const own = !REJECTED.test(result) && row.resultIsError && result.trim() !== NO_WORDS && !/^<tool_use_error>/.test(result) ? result.trim() : '';
    const said = turnedDown ? (memo?.words || saidIn(result) || own) : '';

    return {
      kind:  'plan',
      key:   `record-${ row.id || 'plan' }`,
      title: turnedDown ? 'Plan not approved' : 'Plan approved',
      tone:  turnedDown ? 'muted' : 'done',
      label: turnedDown ? '' : lastingLabel(memo?.label),
      lines: said ? [`You said: ${ said }`] : [],
      plan:  String(row.input?.plan || ''),
    };
  }
  const questions = (Array.isArray(row.input?.questions) ? row.input.questions : []).map((q) => String(q?.question || '').trim()).filter(Boolean);

  if (!questions.length) {
    return null;
  }
  if (turnedDown) {
    return {
      kind:  'question',
      key:   `record-${ row.id || questions[0] }`,
      pairs: [{ asked: `${ agent } asked: ${ questions[0] }`, said: saidIn(result) ? 'You replied in a message instead.' : `Not answered. ${ agent } stopped asking.`, quiet: true }],
    };
  }
  const answers = answersIn(result, questions);

  return {
    kind:  'question',
    key:   `record-${ row.id || questions[0] }`,
    pairs: questions.map((q, i) => ({ asked: `${ agent } asked: ${ q }`, said: answers[i] ? `You answered: ${ answers[i] }` : 'Not answered.', quiet: !answers[i] })),
  };
}

/**
 * What a permission's tool row says at its end, and under it, from what this page knew of it; null when the page
 * never saw it asked.
 *
 * @param {{ result?: string }} row
 * @param {{ asked?: boolean, decision?: string, label?: string, words?: string, stopped?: boolean } | null} memo
 * @param {string} agent
 * @returns {{ word: string, tone: string, check: boolean, label: string, lines: string[] } | null}
 */
export function permissionMark(row, memo, agent) {
  if (!memo) {
    return null;
  }
  const mark = (word, tone, lines = [], more = {}) => ({
    word, tone, check: false, label: '', lines, ...more,
  });

  if (memo.decision === 'allow') {
    return mark('Allowed', 'done', [], { check: true, label: lastingLabel(memo.label) });
  }
  if (memo.decision === 'deny') {
    const said = memo.words || saidIn(row?.result);

    return mark('Denied', 'muted', said ? [`You said: ${ said }`] : []);
  }
  if (row?.result === undefined) {
    return null;
  }
  if (SAFETY.test(String(row.result))) {
    return mark('', 'muted', [`Not answered in time. ${ agent } went on without it.`]);
  }
  if (memo.stopped) {
    return mark('', 'muted', [`Not answered. ${ agent } stopped asking.`]);
  }

  return mark('Answered somewhere else', 'muted');
}

/**
 * A subagent's permission, whose call is in its own transcript and not this one: drawn where it was answered.
 *
 * @param {{ decision?: string, label?: string, words?: string, agent?: string, description?: string, command?: string }} memo
 */
export function looseRecord(memo, key) {
  if (memo?.decision !== 'allow' && memo?.decision !== 'deny') {
    return null;
  }
  const allowed = memo.decision === 'allow';
  const what = String(memo.description || String(memo.command || '').split('\n')[0] || 'a tool call').trim();
  const short = what.length > 80 ? `${ what.slice(0, 79) }…` : what;
  const label = allowed ? lastingLabel(memo.label) : '';
  const said = allowed ? '' : String(memo.words || '').trim();

  return {
    kind:    'permission',
    key:     `record-${ key }`,
    title:   `${ allowed ? 'Allowed' : 'Denied' }: ${ short }`,
    tone:    allowed ? 'done' : 'muted',
    label,
    lines:   [...(memo.agent ? [`Asked by a subagent: ${ memo.agent }`] : []), ...(said ? [`You said: ${ said }`] : [])],
    command: String(memo.command || ''),
  };
}
