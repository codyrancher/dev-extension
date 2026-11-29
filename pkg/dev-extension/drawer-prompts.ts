// The prompts the agent panel and the side menu's hints offer (onboarding P4, R16 and R18), built at run time from
// what the person has: their top assigned open issue and My Work's widgets when My Work has read them, else the
// default repository. My Work's data is loaded only when a prompt is wanted, so the panel and the menu, which are on
// every page, carry none of it.
import { drawerPrompts, makePrompt } from './make-prompts.mjs';
import { customizePrompts } from './first-run-copy.mjs';
import { layoutOf, defaultLayout } from './home-layout.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** What the prompts were last built from; nothing of the person's until it has been read. */
let known: { issue: Json; defaultRepo: string; customize: string } = { issue: null, defaultRepo: '', customize: '' };

/** Read what the prompts name, again: the queue and the layout as My Work holds them. Never throws. */
export async function refreshPromptFacts(): Promise<void> {
  try {
    const [data, source, actions]: Json[] = await Promise.all([
      import('./home/home-data'), import('./home/layout-source'), import('./row-actions.mjs'),
    ]);
    const issue = actions.firstWork(data.home.queue.work).find((o: Json) => o.kind === 'issue')?.row || null;
    const layout = layoutOf(source.layoutSource?.doc || defaultLayout(), { setupReady: true });

    known = {
      issue:       issue ? { repo: issue.repo, number: issue.number } : null,
      defaultRepo: data.homeRepo(),
      customize:   customizePrompts(layout.widgets)[0] || '',
    };
  } catch {
    // The prompts fall back to the default repository's words.
  }
}

/** The panel's three prompts, before its first message. */
export async function panelPrompts(): Promise<string[]> {
  await refreshPromptFacts();

  return drawerPrompts(known);
}

/** A side-menu heading's prompt (`workspace` or `rancher`), from what was last read. */
export function headingPromptNow(kind: string, rancherVersion = ''): Json {
  return makePrompt(kind, { rancherVersion, issue: known.issue, defaultRepo: known.defaultRepo });
}
