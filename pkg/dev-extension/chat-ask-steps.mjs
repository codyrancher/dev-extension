// A structured claude chat's AskUserQuestion, stepped on the page as the terminal's dialog steps it (chat-dialog.mjs
// questionDialog): one question at a time, a multi-select ticked here and moved on with Next, the review after the last
// of several, and the answers sent once, at the end, keyed by each question's text (claude-stream-adapter.mjs
// claudeAnswers keeps them as they are). The adapter's request carries every question (`questions`) and stays open
// through the steps; what has been answered so far is this page's until it is sent.

/**
 * Where the person is in one request's questions: the question, the answers so far, a multi-select's ticks.
 *
 * @typedef {{ id: string, at: number, answers: Record<string, string>, ticks: string[], review: boolean }} Steps
 * @returns {Steps}
 */
export function freshSteps(id = '') {
  return {
    id, at: 0, answers: {}, ticks: [], review: false,
  };
}

/** The questions a structured claude request asks, whole; [] for any other card. */
export function stepQuestions(dialog) {
  const questions = Array.isArray(dialog?.questions) ? dialog.questions : [];

  return dialog?.type === 'question' && dialog.cli === 'claude' && questions.length && questions.every((q) => q?.question && Array.isArray(q.options)) ? questions : [];
}

const textOf = (q) => String(q?.question || '');
const labelOf = (o) => String(o?.label || '');
const stepAt = (steps, of) => Math.min(Math.max(0, steps.at), of - 1);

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
  // Each row by its label, as the adapter names the first question's (claude-stream-adapter.mjs): what goes back.
  const options = q.options.map((o) => ({
    key:      labelOf(o),
    label:    labelOf(o),
    selected: multi && steps.ticks.includes(labelOf(o)),
    ...(o?.description ? { description: String(o.description) } : {}),
    ...(o?.preview ? { preview: String(o.preview).slice(0, 4000) } : {}),
  }));

  // An answer of one's own, as the terminal's single-select offers one; a message typed below is that answer too.
  if (!multi) {
    options.push({
      key: 'other', label: 'Other', selected: false, input: true, action: 'other',
    });
  }

  return {
    ...base,
    kind:     'options',
    header:   String(q.header || ''),
    prompt:   textOf(q),
    options,
    press:    multi ? 'toggle' : base.press,
    step:     of > 1 ? { at: at + 1, of } : undefined,
    next:     multi ? (of === 1 ? 'Submit' : 'Next') : undefined,
    otherKey: multi ? undefined : 'other',
    reply:    multi ? undefined : 'other',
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
 *   review's `submit` or `back`, or `{ action: 'next' }`, a multi-select's Next or Submit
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
      return { steps: { ...steps, review: false, at: of - 1, ticks: [] }, send: null, error: '' };
    }
    if (chosen.key !== 'submit' || chosen.action) {
      return stay();
    }

    return Object.keys(steps.answers).length ? { steps, send: steps.answers, error: '' } : stay('Answer a question first.');
  }
  const at = stepAt(steps, of);
  const q = questions[at];
  const moveOn = (words) => {
    const answers = { ...steps.answers };

    // Left blank, it is left out: claude takes the answers it is given.
    if (words) {
      answers[textOf(q)] = words;
    } else {
      delete answers[textOf(q)];
    }
    if (at < of - 1) {
      return { steps: { ...steps, answers, at: at + 1, ticks: [] }, send: null, error: '' };
    }

    // The last of several goes to the review, as the terminal's does; a question on its own is answered.
    return of > 1 ? { steps: { ...steps, answers, review: true, ticks: [] }, send: null, error: '' } : { steps: { ...steps, answers }, send: answers, error: '' };
  };

  // A row is one of this question's labels; a key that is none of them (a card gone by) chooses nothing.
  const row = chosen.action ? undefined : q.options.find((o) => labelOf(o) === String(chosen.key));

  if (q.multiSelect) {
    if (chosen.action === 'next') {
      // One answer, the ticked labels in the question's order, joined as claude's own dialog joins them.
      const words = q.options.map(labelOf).filter((label) => steps.ticks.includes(label)).join(', ');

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
