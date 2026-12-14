// The cluster's settings (dev-settings.mjs) as the page holds them: read from dev-api's GET /settings
// (non-secret keys only, F40.1) once the person is signed in and every few minutes after, and written
// by administrators through PATCH /settings (F40.2, F35.3, F41.2). A 404 (none made yet) and a 403
// are both every key unset, which is the safe and quiet default each feature that needs a key already
// has. `settingsSource.version` moves on every read that changed something, so a view that derives
// from the settings (isDevRepo, the live slot's repository) reads it to be recomputed.
import { reactive } from 'vue';
import { devFetch, DEV_API } from './api';
import { whenLoggedIn } from './dashboard-app';
import { devSettingsFrom, devSettingsUse } from './dev-settings.mjs';
import { whenSetupReleased } from './setup-hold.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** How often an open page reads them again: settings change rarely, and a reload reads them at once. */
export const SETTINGS_READ_MS = 5 * 60_000;

export const SETTINGS_PATH = `${ DEV_API }/settings`;

export const settingsSource = reactive({
  /** Whether they have been read at least once this visit. */
  read:     false,
  /** Bumped when a read changed them. */
  version:  0,
  settings: devSettingsFrom() as Json,
});

/**
 * Normalize either raw ConfigMap string data (`{ data: { ... } }`) or dev-api's parsed
 * `devSettingsFrom(cm.data)` response through `devSettingsFrom` so every key is validated uniformly.
 */
function settingsFromApi(res: Json): Json {
  if (!res || typeof res !== 'object') {
    return devSettingsFrom({}, {});
  }
  const raw = res.data && typeof res.data === 'object' && !Array.isArray(res.data) ? res.data : res;
  const data: Record<string, string> = {};

  for (const [key, value] of Object.entries(raw)) {
    if (value == null) {
      continue;
    }
    if (Array.isArray(value)) {
      data[key] = key === 'hooksToolsUsers' || key === 'hooksToolsImages'
        ? JSON.stringify(value)
        : value.join(',');
    } else if (typeof value === 'object') {
      data[key] = JSON.stringify(value);
    } else {
      data[key] = String(value);
    }
  }

  return devSettingsFrom(data, {});
}

/** One read; a failure other than "none" or "not yours" keeps what was read last. */
export async function readDevSettings(): Promise<void> {
  let raw: Json = {};

  try {
    raw = (await devFetch(SETTINGS_PATH)) || {};
  } catch (e) {
    const status = Number((e as { status?: number })?.status) || 0;

    if (status !== 404 && status !== 403) {
      return;
    }
  }
  const next = settingsFromApi(raw);

  if (JSON.stringify(next) !== JSON.stringify(settingsSource.settings)) {
    devSettingsUse(next);
    settingsSource.settings = next;
    settingsSource.version++;
  }
  settingsSource.read = true;
}

/** Patch cluster settings through dev-api (`PATCH /settings`, admin-only) and refresh the local cache. */
export async function patchDevSettings(changes: Record<string, unknown>): Promise<void> {
  await devFetch(SETTINGS_PATH, {
    method: 'PATCH',
    body:   JSON.stringify(changes),
  });
  await readDevSettings();
}

let started = false;

/** Read them once signed in and Cluster Setup is ready, and again every SETTINGS_READ_MS. */
export function startDevSettings(): void {
  if (started) {
    return;
  }
  started = true;
  whenLoggedIn(() => {
    whenSetupReleased(() => {
      readDevSettings();
      setInterval(() => readDevSettings(), SETTINGS_READ_MS);
    });
  });
}
