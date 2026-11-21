// Resume a page action after the person signs the shared browser in to GitHub.
//
// When a dev-api call (such as Ask for changes / submitReview) fails because the shared GitHub
// browser is signed out, dev-api records an ask that opens GithubSignin over the page. Rather
// than failing the action and forcing the person to re-trigger it after signing in, `api()` waits
// for the sign-in outcome and retries the call once on success (or re-throws the original error
// when dismissed).
//
// Pure and import-free so node tests run the exact state machine the page uses.

const SIGNED_OUT_RE = /The shared GitHub browser is signed out of GitHub/i;

/** Whether an error from dev-api means the shared GitHub browser needs the person to sign in. */
export function isGithubSignedOutError(err) {
  return SIGNED_OUT_RE.test(String(err?.message || err || ''));
}

/**
 * Create a sign-in waiter: `wait()` returns a promise resolved to `true` once `done()` fires
 * (either from GithubSignin's form or from `/github/signin` reporting `signedIn: true`) or `false`
 * when `cancel()` fires (the person closed the prompt with "Not now" / Esc).
 */
export function createGithubSigninWaiter() {
  const waiters = new Set();

  function settle(signedIn) {
    if (!waiters.size) {
      return;
    }
    const list = [...waiters];

    waiters.clear();
    for (const resolve of list) {
      resolve(signedIn);
    }
  }

  return {
    wait() {
      return new Promise((resolve) => {
        waiters.add(resolve);
      });
    },
    done() {
      settle(true);
    },
    cancel() {
      settle(false);
    },
    pendingCount() {
      return waiters.size;
    },
  };
}

/**
 * Run `call()`; if it fails with a GitHub signed-out error, wait for the person to sign in via
 * `waiter` and retry `call()` once. Re-throws the original error if the person cancels.
 */
export async function retryAfterGithubSignin(call, waiter) {
  try {
    return await call();
  } catch (err) {
    if (isGithubSignedOutError(err)) {
      const signedIn = await waiter.wait();

      if (signedIn) {
        return call();
      }
    }
    throw err;
  }
}
