// A structured chat's questions (claude's AskUserQuestion, agy's form), stepped on the page as the terminal's dialog
// steps claude's (chat-dialog.mjs questionDialog): one question at a time, a multi-select ticked here and moved on with
// Next, the review after the last of several, and the answers sent once, at the end, keyed by each question's text
// (provider-adapter.mjs answersByQuestion keeps them as they are). The adapter's request carries every question
// (`questions`) and stays open through the steps; what has been answered so far is this page's until it is sent.

/**
 * Where the person is in one request's questions: the question, the answers so far, the ticks on the multi-select
 * being answered, and every multi-select's ticks by its question's text, which its answer (the labels joined) cannot
 * be split back into: a label may have a comma in it.
 *
 * @typedef {{ id: string, at: number, answers: Record<string, string>, ticks: string[], ticked: Record<string, string[]>, review: boolean }} Steps
 * @returns {Steps}
 */
export function freshSteps(id = '') {
  return {
    id, at: 0, answers: {}, ticks: [], ticked: {}, review: false,
  };
}

/** The questions a structured chat's request asks, whole; [] for any other card. */
export function stepQuestions(dialog) {
  const questions = Array.isArray(dialog?.questions) ? dialog.questions : [];

  return dialog?.type === 'question' && questions.length && questions.every((q) => q?.question && Array.isArray(q.options)) ? questions : [];
}

const textOf = (q) => String(q?.question || '');
const labelOf = (o) => String(o?.label || '');
const stepAt = (steps, of) => Math.min(Math.max(0, steps.at), of - 1);

/** The steps on question `at`, with what it was answered with before ticked again: going back or forward keeps it. */
function arrive(steps, questions, at) {
  return {
    ...steps, at, review: false, ticks: [...(steps.ticked?.[textOf(questions[at])] || [])],
  };
}

/**
 * The card for where the person is: the question they are on, or the review after the last of several.
 *
 * @param {object} base the request's card (dialogFromAdapterRequests), with its `questions`
 * @param {Steps} steps
 */
export function stepDialog(base, steps) {
  const questions = stepQuestions(base);

  if (!questions.length) {
    return base;
  }
  const of = questions.length;

  if (steps.review) {
    const answers = questions.map((q) => ({ question: textOf(q), answer: steps.answers[textOf(q)] || '' }));

    return {
      ...base,
      kind:       'review',
      header:     'Review your answers',
      prompt:     '',
      options:    [{ key: 'submit', label: 'Submit answers', selected: false }, { key: 'back', label: 'Back', selected: false }],
      step:       { at: of, of },
      answers,
      unanswered: answers.some((a) => !a.answer),
      next:       undefined,
      otherKey:   undefined,
      reply:      undefined,
      stepped:    true,
    };
  }
  const at = stepAt(steps, of);
  const q = questions[at];
  const multi = !!q.multiSelect;
  // A single pick gone back to shows what it was answered with: its row, else Other's words.
  const given = multi ? '' : String(steps.answers[textOf(q)] || '');
  const picked = q.options.some((o) => labelOf(o) === given);
  // Each row by its label, as the adapter names the first question's (claude-stream-adapter.mjs): what goes back.
  const options = q.options.map((o) => ({
    key:      labelOf(o),
    label:    labelOf(o),
    selected: multi ? steps.ticks.includes(labelOf(o)) : !!given && labelOf(o) === given,
    ...(o?.description ? { description: String(o.description) } : {}),
    ...(o?.preview ? { preview: String(o.preview).slice(0, 4000) } : {}),
  }));

  // An answer of one's own, as the terminal's single-select offers one; a message typed below is that answer too. A form's
  // choice may have no field for one (`closed`).
  const own = !multi && !q.closed;

  if (own) {
    options.push({
      key: 'other', label: 'Other', selected: false, input: true, action: 'other', ...(given && !picked ? { text: given } : {}),
    });
  }

  return {
    ...base,
    kind:     'options',
    header:   String(q.header || ''),
    prompt:   textOf(q),
    note:     q.note,
    options,
    press:    multi ? 'toggle' : base.press,
    step:     of > 1 ? { at: at + 1, of } : undefined,
    next:     multi ? (of === 1 ? 'Submit' : 'Next') : undefined,
    back:     at > 0 || undefined,
    otherKey: own ? 'other' : undefined,
    reply:    own ? 'other' : undefined,
    answers:  undefined,
    stepped:  true,
  };
}

/**
 * What a choice on a stepped card does: the step after it, and the answers to send once there is nothing left to ask.
 *
 * @param {object} base the request's card
 * @param {Steps} steps where the person is
 * @param {{ key: string, label?: string, action?: string, text?: string }} chosen a row, Other with its words, the
 *   review's `submit` or `back`, `{ action: 'next' }`, a multi-select's Next or Submit, or `{ action: 'back' }`, a
 *   question's Back to the one before it
 * @returns {{ steps: Steps, send: Record<string, string> | null, error: string }}
 */
export function stepChoose(base, steps, chosen) {
  const questions = stepQuestions(base);
  const of = questions.length;
  const stay = (error = '') => ({ steps, send: null, error });

  if (!of) {
    return stay();
  }
  if (steps.review) {
    if (chosen.key === 'back' && !chosen.action) {
      return { steps: arrive(steps, questions, of - 1), send: null, error: '' };
    }
    if (chosen.key !== 'submit' || chosen.action) {
      return stay();
    }

    return Object.keys(steps.answers).length ? { steps, send: steps.answers, error: '' } : stay('Answer a question first.');
  }
  const at = stepAt(steps, of);
  const q = questions[at];
  // A multi-select's ticks in the question's order, kept with its answer: they are what it shows when it comes back.
  const ticked = q.multiSelect ? q.options.map(labelOf).filter((label) => steps.ticks.includes(label)) : [];
  const answered = (words) => {
    const answers = { ...steps.answers };

    // Left blank, it is left out: claude takes the answers it is given.
    if (words) {
      answers[textOf(q)] = words;
    } else {
      delete answers[textOf(q)];
    }

    return { ...steps, answers, ticked: q.multiSelect ? { ...steps.ticked, [textOf(q)]: ticked } : steps.ticked || {} };
  };
  const moveOn = (words) => {
    const next = answered(words);

    if (at < of - 1) {
      return { steps: arrive(next, questions, at + 1), send: null, error: '' };
    }

    // The last of several goes to the review, as the terminal's does; a question on its own is answered.
    return of > 1 ? { steps: { ...next, review: true, ticks: [] }, send: null, error: '' } : { steps: next, send: next.answers, error: '' };
  };

  if (chosen.action === 'back') {
    // What is ticked here is its answer, as Next would make it; a single pick has nothing until it is chosen.
    return at > 0 ? { steps: arrive(q.multiSelect ? answered(ticked.join(', ')) : steps, questions, at - 1), send: null, error: '' } : stay();
  }

  // A row is one of this question's labels; a key that is none of them (a card gone by) chooses nothing.
  const row = chosen.action ? undefined : q.options.find((o) => labelOf(o) === String(chosen.key));

  if (q.multiSelect) {
    if (chosen.action === 'next') {
      // One answer, the ticked labels in the question's order, joined as claude's own dialog joins them.
      const words = ticked.join(', ');

      return !words && of === 1 ? stay('Tick an answer first.') : moveOn(words);
    }
    if (!row) {
      return stay();
    }
    const ticks = steps.ticks.includes(chosen.key) ? steps.ticks.filter((k) => k !== chosen.key) : [...steps.ticks, chosen.key];

    return { steps: { ...steps, ticks }, send: null, error: '' };
  }
  if (chosen.action === 'other') {
    const words = String(chosen.text || '').trim();

    return words ? moveOn(words) : stay('Type the answer first.');
  }

  return row ? moveOn(labelOf(row)) : stay();
}
