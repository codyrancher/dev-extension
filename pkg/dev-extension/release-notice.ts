// Which release Rancher has installed, and which one dev-api's release runner is handing over, for
// every tab's status chip (install-onboarding F31, AC 29): a tab of an older release says "<v> is
// installed. Reload", whoever is looking at it, not only an admin's tab that did the install.
//
// Rancher's `/v1/uiplugins` is the index the shell itself loads extensions from: open to every
// signed-in person, and small, so it is read every half minute while the tab is visible (AC 29: every
// tab says so within 30 s of the UIPlugin moving). dev-api's /live, larger, every two minutes.
import { reactive } from 'vue';
import { devFetch, DEV_API } from './api';
import { installState } from './install-state';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export const releaseNotice = reactive<{ installed: string | null; release: { state: string; version: string } | null }>({
  installed: null,
  release:   null,
});

const EVERY_MS = 30_000;
const LIVE_EVERY = 4;
let started = false;
let ticks = 0;

async function look(): Promise<void> {
  if (typeof document !== 'undefined' && document.hidden) {
    return;
  }
  // dev-api's /live answers an administrator only (decision 17): anyone else's tab reads Rancher's index alone.
  const withLive = installState.admin === true && ticks++ % LIVE_EVERY === 0;
  const [plugins, live] = await Promise.all([
    devFetch('/v1/uiplugins', { timeoutMs: 10_000 }).catch(() => null),
    withLive ? devFetch(`${ DEV_API }/live`, { timeoutMs: 10_000 }).catch(() => null) : Promise.resolve(undefined),
  ]);
  const installed = plugins?.entries?.['dev-extension']?.version;

  if (typeof installed === 'string') {
    releaseNotice.installed = installed;
  }
  if (live !== undefined) {
    const release: Json = live?.release;

    releaseNotice.release = release && typeof release === 'object' ? { state: String(release.state || ''), version: String(release.version || '') } : null;
  }
}

/** Start looking, once per page. */
export function watchReleaseNotice(): void {
  if (started) {
    return;
  }
  started = true;
  look().catch(() => {});
  setInterval(() => {
    look().catch(() => {});
  }, EVERY_MS);
}
