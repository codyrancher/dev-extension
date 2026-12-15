/**
 * The installers once more on this page, the way a load runs them: the release pin read again, the services
 * (install-state.ts, rerunInstall), then the agent pod last (main.ts). For the tab that upgrades back to the release it
 * already runs (release-install.ts, sayLoaded), whose own installers ran before the pin was written.
 */
import { forgetReleasePin } from './api';
import { rerunInstall } from './install-state';
import { ensureAgent } from './agent';

export async function rerunInstallers(): Promise<void> {
  forgetReleasePin();
  await rerunInstall().catch(() => undefined);
  await ensureAgent().catch(() => undefined);
}
