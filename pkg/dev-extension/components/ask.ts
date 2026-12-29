// Asking the person a yes/no question, in the page rather than in the browser's chrome.
//
// This exists to keep `window.confirm()` out of the extension. The browser's dialog cannot be
// styled, so it looks like nothing else in Rancher; it blocks the event loop while it is up, so
// every poll, terminal and socket stalls behind it; and in an embedded or sandboxed iframe the
// browser suppresses it entirely. That last one is the dangerous part rather than the ugly one:
// a suppressed `confirm()` returns false with nothing shown, so `if (!confirm(...)) return;`
// makes a destructive button silently do nothing, and the opposite shape would make a flow
// carry on as if the person had said yes. DevDialog is drawn by the page, so it is themed, it
// does not block, and it cannot be suppressed.
//
// DevDialog is event-driven (confirm/cancel). Rather than turning fifteen call sites into
// state machines - where the risk is firing the work at a different moment than before - this
// bridges the events back to the one shape the call sites already had:
//
//   if (!await this.askQuestion({ title: 'Delete this?', danger: true })) { return; }
//
// The work still runs only after the person has answered, and never before.
//
// A mixin and a composable of the same thing, because the components that ask are a mix of
// options-API (the rail, the pages) and `<script setup>` (WorkspacePr). Both expose `asking`,
// which the component renders as:
//
//   <DevDialog
//     v-if="asking"
//     v-bind="asking.question"
//     @confirm="asking.answer(true)"
//     @cancel="asking.answer(false)"
//   />
import { defineComponent, onBeforeUnmount, ref } from 'vue';

export interface AskQuestion {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /**
   * The name of the dialog's × (its label and tooltip), which is how a question is answered no: what no means here,
   * such as "Keep editing". DevDialog has no Cancel button of its own.
   */
  closeLabel?: string;
  /** A destructive confirmation: the confirm button is red. */
  danger?: boolean;
  /** Ask for a line of text as well as a yes. `askText` reads it back; `askQuestion` ignores it. */
  input?: boolean;
  /** Whether an empty box is an answer. Off by default; see DevDialog. */
  optional?: boolean;
  /** Label wrapping the input in UiField (G4). */
  inputLabel?: string;
  placeholder?: string;
  value?: string;
  /**
   * What a yes does, run with the dialog still up and its button spinning until it settles: a
   * delete that takes a few seconds is seen to be happening where it was asked for, rather than
   * the dialog vanishing on a click and the page saying nothing until it is done. The question
   * then resolves when the work has; if the work throws, the dialog closes and the question
   * rejects with what it threw.
   */
  work?: (text: string) => Promise<unknown>;
  /**
   * With `work`: what the dialog says when the work throws, staying up so the same press tries again. Without it the
   * dialog closes and the page says the failure somewhere else, which reads as a press that did nothing when that
   * place is far from the dialog (a machine's Remove, said only in the footer's corner).
   */
  failed?: (error: unknown) => string;
  /**
   * What is still being found out for the question, which opens at once with its button spinning: every `say` puts more
   * into it and lets the button go. Whoever asks sees to it that something is said, and soon.
   */
  check?: (say: (more: Partial<AskQuestion>) => void) => void;
  /** Set by this file from `failed`; DevDialog says it. */
  error?: string;
  /** Set by this file while `work` runs, or while `check` has said nothing yet; DevDialog draws it. */
  busy?: boolean;
}

/** A question on screen: what DevDialog is given, and the way back to whoever asked it. */
export interface Asking {
  question: AskQuestion;
  /**
   * `text` is what was typed, which DevDialog already emits with its confirm. Carried through
   * so a question can ask for a word as well as a yes - the callers that want only the yes are
   * unaffected, because the boolean is still what `askQuestion` resolves to.
   */
  answer: (ok: boolean, text?: string) => void;
}

function put(q: AskQuestion, show: (asking: Asking | null) => void): Promise<string | null> {
  // The work and the check are this file's to run, not props for the dialog.
  const {
    work, failed, check, ...asked
  } = q;
  let question: AskQuestion = check ? { ...asked, busy: true } : asked;

  return new Promise((resolve, reject) => {
    let answered = false;
    // Closed, or its page gone, while the work ran: a failure then has no dialog to be said in.
    let left = false;
    let error = '';

    const draw = () => show({ question: error ? { ...question, error } : question, answer });
    const answer = (ok: boolean, text = '') => {
      // Escape and the backdrop both reach here, and so does unmounting - and so does all of
      // that while the work runs: answering twice would resolve a promise that has already
      // moved on.
      if (answered) {
        left = left || !ok;

        return;
      }
      answered = true;
      if (ok && work) {
        error = '';
        show({ question: { ...question, busy: true }, answer });
        work(text).then(() => {
          show(null);
          resolve(text);
        }, (e) => {
          if (failed && !left) {
            answered = false;
            error = failed(e);
            draw();

            return;
          }
          show(null);
          reject(e);
        });

        return;
      }
      show(null);
      // `null` is "no", and a string - empty or not - is "yes". That distinction is the whole
      // reason this does not resolve the text alone: an empty box and a cancelled dialog are
      // different answers, and a caller that cannot tell them apart posts on a cancel.
      resolve(ok ? text : null);
    };

    draw();
    check?.((more) => {
      question = { ...question, ...more, busy: false };
      if (!answered) {
        draw();
      }
    });
  });
}

/** For `<script setup>` components. */
export function useAsk() {
  const asking = ref<Asking | null>(null);
  const show = (next: Asking | null) => {
    asking.value = next;
  };

  // Navigating away while the question is up answers it no, rather than leaving the caller
  // waiting on a promise nothing will ever settle.
  onBeforeUnmount(() => asking.value?.answer(false));

  return {
    asking,
    ask:     (q: AskQuestion) => put(q, show).then((text) => text !== null),
    askText: (q: AskQuestion) => put(q, show),
  };
}

/**
 * For options-API components.
 *
 * `askQuestion` rather than `ask` because WorkspaceRail already has an `ask` of its own
 * (asking a person for a review), and a component's own method silently wins over a mixin's:
 * the collision would not fail the build, it would just call the wrong thing.
 */
export default defineComponent({
  data() {
    return { asking: null as Asking | null };
  },

  beforeUnmount() {
    this.asking?.answer(false);
  },

  methods: {
    askQuestion(q: AskQuestion): Promise<boolean> {
      return this.askText(q).then((text) => text !== null);
    },

    /** The same question with a box in it: what was typed, or null if it was not confirmed. */
    askText(q: AskQuestion): Promise<string | null> {
      return put(q, (next) => {
        this.asking = next;
      });
    },
  },
});
