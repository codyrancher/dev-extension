// The one focused setup prompt a page can have open: GitHub or the coding agent, for requireSetup
// (setup-status.ts) and for the status chip's fixes. DevShell draws it (SetupPromptModal), as it draws
// SecretPromptModal for an integration's keys; the promise answers whether the person finished it.
import { reactive } from 'vue';

export type SetupPromptStep = 'github' | 'agent';

export const setupPromptState = reactive<{
  open: boolean;
  seq: number;
  step: SetupPromptStep | '';
  why: string;
  resolve: ((done: boolean) => void) | null;
}>({
  open: false, seq: 0, step: '', why: '', resolve: null,
});

/** Whether a page that can draw the prompt is mounted: with none, there is nobody to ask. */
let hosts = 0;

export function registerSetupPromptHost(): () => void {
  hosts++;

  return () => {
    hosts = Math.max(0, hosts - 1);
  };
}

export function setupPromptHosted(): boolean {
  return hosts > 0;
}

/** Open the prompt for one step, and answer whether the person finished it (false for Cancel). */
export function openSetupPrompt(step: SetupPromptStep, why = ''): Promise<boolean> {
  if (setupPromptState.resolve) {
    setupPromptState.resolve(false);
  }

  return new Promise((resolve) => {
    setupPromptState.step = step;
    setupPromptState.why = why;
    setupPromptState.seq++;
    setupPromptState.resolve = resolve;
    setupPromptState.open = true;
  });
}

export function closeSetupPrompt(done = false): void {
  const fn = setupPromptState.resolve;

  setupPromptState.open = false;
  setupPromptState.resolve = null;
  fn?.(done);
}
