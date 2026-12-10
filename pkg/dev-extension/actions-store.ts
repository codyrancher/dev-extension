/**
 * The person's action buttons, as every page reads them (action-registry.mjs): one document in dev-api, read once and
 * again after a minute, and written whole by Edit actions' Save. Reactive, so every button on the page follows a
 * save at once. The edits kept before it (dev-skills' `prompt__<key>`, GET /prompts) are read as edits of their
 * actions, and a save takes them over.
 */
import { devApi } from './reviews';
import { viaMe } from './api';
import { readPrompts, resetPromptTemplate } from './skills';
import { normalizeActionsDoc, withLegacyPrompts, legacyKeysIn } from './action-registry.mjs';
import { actionsState, actionsDoc } from './actions-doc';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export { actionsState, actionsDoc };

/** How long a read stands before a button that mounts reads it again. */
const ACTIONS_FRESH_MS = 60_000;

/** Read the document, unless a read is under way or one is fresh; `force` reads it now. */
export function loadActions(force = false): Promise<void> {
  if (actionsState.loading) {
    return actionsState.loading;
  }
  if (!force && actionsState.loaded && Date.now() - actionsState.at < ACTIONS_FRESH_MS) {
    return Promise.resolve();
  }
  actionsState.loading = (async() => {
    try {
      const [answer, prompts] = await Promise.all([
        devApi('/actions').catch(() => null),
        readPrompts().catch(() => ({})),
      ]);

      // A read that failed keeps what was there: the buttons go on with what they had, or the defaults.
      if (answer) {
        actionsState.legacy = prompts || {};
        actionsState.doc = withLegacyPrompts(answer.actions || {}, actionsState.legacy);
        actionsState.loaded = true;
        actionsState.at = Date.now();
      }
    } finally {
      actionsState.loading = null;
    }
  })();

  return actionsState.loading;
}

/**
 * Keep `doc` as the person's action buttons, for every page from now on. The old edits it took over are let go once
 * it is kept, so a reset here is not undone by one of them.
 */
export async function saveActions(doc: Json): Promise<void> {
  const next = normalizeActionsDoc(doc);

  // The person's own since multi-user phase 2 (P2.13).
  await viaMe('/actions', (path) => devApi(path, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actions: next }),
  }));
  const old = legacyKeysIn(actionsState.legacy);

  await Promise.all(old.map((key) => resetPromptTemplate(key).catch(() => {})));
  actionsState.legacy = {};
  actionsState.doc = next;
  actionsState.loaded = true;
  actionsState.at = Date.now();
}
