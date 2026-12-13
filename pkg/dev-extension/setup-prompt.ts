// What requireSetup (setup-status.ts) and the inbox open for GitHub: since onboarding P3 the one ask
// (connect.ts), so a token is asked for the same way wherever it is needed. The coding agent's sign-in is
// no longer asked here: it is asked by the conversation that needs it, when its agent starts (decision D1),
// and the agent itself defaults to Claude Code, changed in Settings.
import { ask, askHosted } from './connect';

export type SetupPromptStep = 'github' | 'agent';

export function setupPromptHosted(): boolean {
  return askHosted();
}

/** Open the ask for one step, and answer whether it was saved (false for Not now). */
export function openSetupPrompt(step: SetupPromptStep, _why = ''): Promise<boolean> {
  if (step === 'agent') {
    // The agent needs no ask before it starts: Claude Code is the default, and its sign-in is asked in the
    // conversation that starts it.
    return Promise.resolve(true);
  }

  return ask('github');
}
