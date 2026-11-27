// The result of what a button started, shown on the button itself (the notification rule: an action's result is on
// its own button, and its error stays under it until the person tries again). A plain object a page keeps in its
// data and binds to UiButton's `busy` and `done`, with `error` drawn under the button.
//
// One per button: two buttons sharing one would say one's result on the other.

export interface ButtonResult {
  busy: boolean;
  done: boolean;
  error: string;
}

/** How long a button says it is done before it is back to its label. */
export const BUTTON_DONE_MS = 2000;

export function buttonResult(): ButtonResult {
  return { busy: false, done: false, error: '' };
}

/**
 * Run `work` with `result` showing its progress: busy while it runs, done for two seconds after, or the error, which
 * stays until the next press. Answers what `work` answered, or undefined when it threw.
 */
export async function withResult<T>(result: ButtonResult, work: () => Promise<T>, doneMs = BUTTON_DONE_MS): Promise<T | undefined> {
  result.busy = true;
  result.done = false;
  result.error = '';
  try {
    const answer = await work();

    result.busy = false;
    result.done = true;
    setTimeout(() => {
      result.done = false;
    }, doneMs);

    return answer;
  } catch (e: unknown) {
    result.busy = false;
    result.error = String((e as { message?: string })?.message || e);

    return undefined;
  }
}
