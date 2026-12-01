/**
 * The person's action buttons as this page holds them (action-registry.mjs's document): the reactive copy every button
 * reads, and the modules that send a shipped prompt read for its edit. Loaded and saved by actions-store.ts; apart from
 * it so that a module actions-store.ts imports (reviews.ts) can read it without an import cycle.
 */
import { reactive } from 'vue';
import { normalizeActionsDoc } from './action-registry.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export const actionsState = reactive({
  /** The document as kept, with the old edits read in. */
  doc:     normalizeActionsDoc(null) as Json,
  /** The old edits as GET /prompts answered them, which a save takes over. */
  legacy:  {} as Record<string, string>,
  loaded:  false,
  at:      0,
  loading: null as Promise<void> | null,
});

/** The document now, for a button's computed: reading it is what makes the button follow a save. */
export function actionsDoc(): Json {
  return actionsState.doc;
}
