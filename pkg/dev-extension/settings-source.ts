// The cluster's settings (dev-settings.mjs) as the page holds them: the ConfigMap dev-system/dev-settings read
// through Steve as the person, once they are signed in and every few minutes after. A 404 (none made yet) and a
// 403 (not this person's to read) are both every key unset, which is the safe and quiet default each feature
// that needs a key already has. `settingsSource.version` moves on every read that changed something, so a view
// that derives from the settings (isDevRepo, the live slot's repository) reads it to be recomputed.
import { reactive } from 'vue';
import { devFetch, clusterBase } from './api';
import { whenLoggedIn } from './dashboard-app';
import {
  devSettingsFrom, devSettingsUse, DEV_SETTINGS_NAMESPACE, DEV_SETTINGS_MAP,
} from './dev-settings.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** How often an open page reads them again: settings change rarely, and a reload reads them at once. */
export const SETTINGS_READ_MS = 5 * 60_000;

const PATH = `${ clusterBase('local') }/v1/configmaps/${ DEV_SETTINGS_NAMESPACE }/${ DEV_SETTINGS_MAP }`;

export const settingsSource = reactive({
  /** Whether they have been read at least once this visit. */
  read:     false,
  /** Bumped when a read changed them. */
  version:  0,
  settings: devSettingsFrom() as Json,
});

/** One read; a failure other than "none" or "not yours" keeps what was read last. */
export async function readDevSettings(): Promise<void> {
  let data: Json = {};

  try {
    data = (await devFetch(PATH))?.data || {};
  } catch (e) {
    const status = Number((e as { status?: number })?.status) || 0;

    if (status !== 404 && status !== 403) {
      return;
    }
  }
  const next = devSettingsFrom(data, {});

  if (JSON.stringify(next) !== JSON.stringify(settingsSource.settings)) {
    devSettingsUse(next);
    settingsSource.settings = next;
    settingsSource.version++;
  }
  settingsSource.read = true;
}

let started = false;

/** Read them once signed in, and again every SETTINGS_READ_MS. */
export function startDevSettings(): void {
  if (started) {
    return;
  }
  started = true;
  whenLoggedIn(() => {
    readDevSettings();
    setInterval(() => readDevSettings(), SETTINGS_READ_MS);
  });
}
