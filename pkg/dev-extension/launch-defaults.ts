// What a new conversation's CLI starts with, from the dashboard: Settings' defaults and what each CLI offers,
// read from dev-api and kept; written from Settings. See launch-options.mjs.
import { devApi } from './reviews';
import { viaMe } from './api';
import { readPrefs } from './prefs';
import { launchDefaultsOf } from './launch-options.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let held: Promise<Json> | null = null;
let choices: Promise<Json> | null = null;

/**
 * The defaults dev-api holds. The CLI was a person's preference before it was a default here, so a doc
 * with none takes the preference's; one that cannot be read is no defaults, asked again next time.
 */
export function readAgentDefaults(): Promise<Json> {
  held = held || devApi('/agent-defaults').then(launchDefaultsOf).catch(() => {
    held = null;

    return launchDefaultsOf(null);
  }).then(async(d: Json) => (d.cli ? d : { ...d, cli: (await readPrefs().catch(() => ({ cli: '' }))).cli || '' }));

  return held;
}

/** Change them: `{ cli?, claude?, agy? }`, merged by dev-api; what is kept is answered. */
export async function saveAgentDefaults(patch: Json): Promise<Json> {
  // The person's own since multi-user phase 2 (P2.13): `PUT /agent-defaults` stays dev-api's route for the cluster's.
  const saved = launchDefaultsOf(await viaMe('/agent-defaults', (path) => devApi(path, { method: 'PUT', body: JSON.stringify(patch) })));

  held = Promise.resolve(saved);

  return saved;
}

/** What each CLI offers, as the agent pod's CLIs list it; an empty list for one that did not answer. */
export function readAgentChoices(): Promise<Json> {
  choices = choices || devApi('/agent-defaults/choices').catch(() => {
    choices = null;

    return { claude: { models: [], efforts: [], modes: [] }, agy: { models: [], efforts: [], modes: [] } };
  });

  return choices;
}
