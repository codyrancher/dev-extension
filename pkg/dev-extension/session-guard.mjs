/**
 * When Workbench asks Rancher whether the person's session has ended (session-guard.ts runs it in the page).
 *
 * Rancher's shell logs out on a 401 only for requests made through its own store, and Workbench makes most of
 * its requests with fetch, so a session that ended left a Workbench page carrying on with refusals it read as
 * something else. The guard never logs out on a refusal it heard: a refusal, or the tab coming back into view, is
 * only a reason to ask once through the shell's store, and a 401 to that one request logs out on the shell's own
 * path. Plain functions and no browser, so node tests can reach them.
 */

/** How often a visible tab asks while nothing else made it ask, so a tab left open finds out within this. */
export const SESSION_GUARD_EVERY_MS = 4 * 60_000;

/**
 * A tab coming back into view, or into focus, this soon after the last check makes no second one: the two events
 * arrive together on a tab switch, and someone switching windows every few seconds would otherwise ask each time.
 */
export const SESSION_GUARD_GAP_MS = 30_000;

/** A refused request this soon after a check found the session alive was sent before that answer: not asked again. */
export const SESSION_GUARD_REFUSED_GAP_MS = 5_000;

/**
 * The one request the check makes, through the shell's `rancher` store. It answers 401 for a session that has
 * ended (Rancher v2.15.1, measured with a deleted token), where a /v1 resource such as a setting answers 403 for
 * the anonymous user and would never log out.
 */
export const SESSION_GUARD_CHECK_URL = '/v3/users?me=true';

/**
 * Whether an answer is Rancher refusing this tab's session, rather than something behind Rancher refusing a
 * credential of its own.
 *
 * Rancher stamps every answer with `X-Api-Cattle-Auth`: `false` when it could not authenticate the request, `true`
 * when it did, so a 401 that dev-api, agents-api, GitHub or a registry gave behind Rancher's proxy carries `true`.
 * An answer with a service version (agents-api's, through dev-api) is that service's own token and never the
 * person's. A cross-origin answer has no such header and is never the session.
 *
 * @param {{ status?: number, cattleAuth?: string | null, version?: number }} answer
 * @returns {boolean}
 */
export function sessionGuardRefused({ status = 0, cattleAuth = null, version = 0 } = {}) {
  return Number(status) === 401 && !Number(version) && String(cattleAuth ?? '').trim().toLowerCase() === 'false';
}

/**
 * Whether the guard may ask at all: only while the shell says somebody is signed in, and never on Rancher's own
 * `/auth/...` pages (login, logout, verify), where a page has no session to lose. `path` is the router's path,
 * without Rancher's `/dashboard` base.
 *
 * @param {{ loggedIn?: boolean, path?: string }} where
 * @returns {boolean}
 */
export function sessionGuardActive({ loggedIn = false, path = '' } = {}) {
  return !!loggedIn && !/^\/auth(\/|$)/.test(String(path || ''));
}

/**
 * The guard's memory: one check at a time, none too soon after the last, and nothing ever again once a check found
 * the session ended, because the shell is then logging out and a second 401 would only ask it twice.
 *
 * `check()` resolves `ok` (the session is alive), `ended` (the request was refused with 401, and the shell's store is
 * logging out) or anything else for an answer that says neither (offline, a 5xx). `active()` is sessionGuardActive's
 * answer for the page as it is now.
 *
 * `ask(why)` resolves what happened: `check`'s answer, or why there was no check (`ended`, `inactive`, `checking`,
 * `recent`). `why` is `refused` for a request Rancher refused, else what brought the tab back (`visible`, `focus`,
 * `every`).
 *
 * @param {{ now: () => number, active: () => boolean, check: () => Promise<string> }} deps
 */
export function sessionGuard({ now, active, check }) {
  let running = null;
  let lastAt = -Infinity;
  let aliveAt = -Infinity;
  let ended = false;
  let checks = 0;

  function decide(why) {
    if (ended) {
      return 'ended';
    }
    if (!active()) {
      return 'inactive';
    }
    if (running) {
      return 'checking';
    }
    if (why === 'refused' ? now() - aliveAt < SESSION_GUARD_REFUSED_GAP_MS : now() - lastAt < SESSION_GUARD_GAP_MS) {
      return 'recent';
    }

    return 'check';
  }

  function ask(why) {
    const decided = decide(why);

    if (decided !== 'check') {
      return Promise.resolve(decided);
    }
    lastAt = now();
    checks++;
    running = Promise.resolve()
      .then(() => check())
      .catch(() => 'unknown')
      .then((answer) => {
        if (answer === 'ended') {
          ended = true;
        } else if (answer === 'ok') {
          aliveAt = now();
        }
        running = null;

        return answer;
      });

    return running;
  }

  return {
    ask,
    decide,
    get ended() {
      return ended;
    },
    get checks() {
      return checks;
    },
  };
}
