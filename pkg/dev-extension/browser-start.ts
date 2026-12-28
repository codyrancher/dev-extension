// The person's own agents' browser, up before anyone is asked to sign in to it. A person's browser is made at their
// first use of it and rests when nothing uses it (dev-api's /me/browser), so a sign-in made without this met no browser
// and could only fail. The two prompts and the connect sheet all start it here.
import { devFetch, DEV_API, meNow } from './api';
import { GITHUB_SIGNIN_PATH } from './github-signin';
import { INSTALL_BROWSER_ANSWER_MS } from './install-messages.mjs';
import { meRecordAdopted } from './me-record.mjs';

/** How often a browser on its way is asked after. */
const POLL_MS = 3000;
/** How long a start may fail, wait for room or go unread before it is given up: a pod often fails once and comes up. */
const FAILING_MS = 60_000;

const BROWSER_NOT_STARTED = 'Your agents\' browser did not start. Try again in a few minutes.';
const BROWSER_NO_ROOM = 'Your agents\' browser is waiting for room on this Rancher. Try again in a few minutes.';

interface PersonBrowser {
  adopted?: boolean;
  state?: 'stopped' | 'starting' | 'running' | 'failed' | 'no-room';
  since?: string;
  desktopUrl?: string;
}

/** What a start came to: `why` is '' once a sign-in can be made, else what to tell the person. */
export interface BrowserStart {
  why: string;
  desktopUrl: string;
}

const isUp = (browser: PersonBrowser) => !!browser?.adopted || browser?.state === 'running';
const pause = () => new Promise((resolve) => setTimeout(resolve, POLL_MS));

/**
 * Starts the person's browser where it is not up, and waits until it answers. `onWait` hears that there is something to
 * wait for, with the address of the browser's desktop, and `gone` says whoever asked has left, which ends the wait.
 * Throws when dev-api could not be asked.
 */
export async function startPersonBrowser({ onWait = () => {}, gone = () => false }: { onWait?: (desktopUrl: string) => void; gone?: () => boolean } = {}): Promise<BrowserStart> {
  let desktopUrl = '';

  // The first administrator's is the shared one, which setup keeps up.
  if (meRecordAdopted(meNow.record, meNow.known) === true) {
    return { why: '', desktopUrl };
  }
  const waiting = () => gone() || onWait(desktopUrl);
  const heard = (answer: PersonBrowser) => {
    desktopUrl = answer?.desktopUrl || desktopUrl;

    return answer;
  };
  let browser = heard(await devFetch(`${ DEV_API }/me/browser`));
  let answersBy = (Date.parse(browser?.since || '') || 0) + INSTALL_BROWSER_ANSWER_MS;

  if (!isUp(browser)) {
    waiting();
    browser = heard(await devFetch(`${ DEV_API }/me/browser/start`, { method: 'POST', body: '{}' }));
    let fineAt = Date.now();

    while (!gone() && !isUp(browser)) {
      if (Date.now() - fineAt >= FAILING_MS) {
        return { why: browser?.state === 'no-room' ? BROWSER_NO_ROOM : BROWSER_NOT_STARTED, desktopUrl };
      }
      waiting();
      await pause();
      const next: PersonBrowser | null = await devFetch(`${ DEV_API }/me/browser`).catch(() => null);

      if (next?.state === 'starting') {
        fineAt = Date.now();
      }
      browser = heard(next || browser);
    }
    answersBy = Date.now() + INSTALL_BROWSER_ANSWER_MS;
  }
  // Its pod runs up to a minute before Chromium answers. Past its time, the sign-in says what it met.
  while (!gone() && !browser.adopted && Date.now() < answersBy) {
    const session = await devFetch(`${ DEV_API }${ GITHUB_SIGNIN_PATH }`).catch(() => null);

    if (session && session.reachable !== false) {
      break;
    }
    waiting();
    await pause();
  }

  return { why: '', desktopUrl };
}
