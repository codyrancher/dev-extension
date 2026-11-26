/**
 * What an Antigravity (`agy`) conversation's listing says about it: what it last said, and the question
 * it is waiting on (2026-11-26).
 *
 * dev-api reads both off the transcript when a conversation stops (server.mjs, detailOf), for the
 * cards that show a conversation's last word and its question. Its reader knew claude's lines only, so
 * every agy conversation was listed with nothing said and nothing asked, under a question it had been
 * waiting on for days. A module of its own, small and importless, because dev-api pastes what it
 * imports whole into its one scope (scripts/server-bundle.mjs): it needs these two and not the rest of
 * agy-state.mjs, which imports this.
 */

/**
 * The ask_question agy is waiting on, or null.
 *
 * agy does not write the waiting step of an open question to its transcript - only the
 * PLANNER_RESPONSE that called `ask_question`, with the answer coming as the GENERIC step after it
 * once given. So "the last call made is ask_question and no result has come" is the question.
 *
 * @param {object[]} entries the transcript's steps, parsed
 * @returns {null | { cli: 'agy', tool: 'ask_question', id: string, at: string,
 *   questions: { question: string, options: { label: string }[], multiSelect: boolean }[] }}
 */
export function agyPendingQuestion(entries) {
  const steps = (entries || []).filter((e) => e && typeof e === 'object' && (e.type || e.source));
  // The results written since the last step that called anything: a step that calls several tools
  // is answered by one GENERIC step per call, in order, so the question's call is answered once
  // there are more results than calls before it.
  let results = 0;

  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];

    // Reminders and events come between a call and its turn's end; they answer nothing.
    if (step.type === 'SYSTEM_MESSAGE' || step.type === 'CHECKPOINT') {
      continue;
    }
    if (!calls.length && (step.type === 'GENERIC' || (step.source === 'MODEL' && /^Created At: /.test(String(step.content || ''))))) {
      results++;
      continue;
    }
    if (!calls.length) {
      // A reply, a prompt or an error after the last call: nothing is waiting.
      return null;
    }
    const at = calls.findIndex((c) => c?.name === 'ask_question');

    if (at < 0 || results > at) {
      return null;
    }
    const args = calls[at]?.args || {};
    const questions = (Array.isArray(args.questions) ? args.questions : []).map((q) => ({
      question:    String(q?.question || ''),
      options:     (Array.isArray(q?.options) ? q.options : []).map((o) => ({ label: String(typeof o === 'string' ? o : o?.label || '') })),
      multiSelect: !!(q?.is_multi_select ?? q?.isMultiSelect),
    }));

    return {
      cli: 'agy', tool: 'ask_question', id: `${ step.step_index }-${ at }`, at: step.created_at || '', questions,
    };
  }

  return null;
}

/**
 * A stopped conversation's detail, in the shape dev-api's detailOf answers for claude's: the agent's
 * last reply (a PLANNER_RESPONSE's text; a tool's output is not something it said), and the question
 * it is waiting on with its first options.
 *
 * @param {object[]} entries the transcript's steps, parsed
 * @param {number} max the longest `said`
 */
export function agyListingDetail(entries, max = 500) {
  const steps = entries || [];
  let said = '';

  for (let i = steps.length - 1; i >= 0 && !said; i--) {
    const text = steps[i]?.type === 'PLANNER_RESPONSE' && typeof steps[i].content === 'string' ? steps[i].content.trim() : '';

    said = text.slice(0, max);
  }
  const asked = agyPendingQuestion(steps);
  const first = asked?.questions?.[0];

  return {
    said,
    question: asked ? {
      tool:    'ask_question',
      header:  String(first?.question || 'A question').slice(0, 120),
      options: (first?.options || []).slice(0, 4).map((o) => String(o.label).slice(0, 80)),
    } : null,
  };
}
