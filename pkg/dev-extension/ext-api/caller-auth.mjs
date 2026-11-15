// Who may call external-services-api, and how it knows.
//
// It holds the GitHub token, and every route it serves acts with it, so a caller has to prove who it
// is. A caller sends a Kubernetes ServiceAccount token minted for this service's audience (the
// TokenRequest API, `serviceaccounts/<name>/token`), and this asks the apiserver whose it is with a
// TokenReview that names the same audience. A token the apiserver vouches for, for this audience, of
// an account on the allowlist, is let in; anything else is a 401 or a 403.
//
// Why not a shared secret, which would have been less code:
//   - Nothing new to keep. A shared secret would be one more credential in a Secret, written by the
//     page, rotated by nobody, and readable by anyone who can read Secrets in dev-system - which is
//     exactly the set of things that can also read GH_TOKEN, so it would guard nothing.
//   - It names the caller. A shared secret says "somebody who has the secret"; a TokenReview says
//     "dev-api's ServiceAccount", so the allowlist can grow by one name in step B3 (the agent pod's)
//     and a route can be kept to one caller.
//   - It expires. A minted token lasts an hour and is re-minted by its holder; a secret that leaks
//     lasts until somebody notices.
//   - Its own audience. A token minted for `external-services-api` is refused by the apiserver, and
//     dev-api's own apiserver token is refused here, so neither service holds a credential that works
//     against the other - this one never sees what dev-api can do to the cluster.
//
// Inlined into server.mjs by scripts/gen-ext-api.mjs, so its top-level names are the server's: they
// start with `callerAuth`/`CALLER_AUTH`. The TokenReview itself is handed in (`review`), which is the
// apiserver call in the server and a fake in the tests.

/** The audience every caller's token is minted for, and the one the review checks it against. */
export const CALLER_AUTH_AUDIENCE = 'external-services-api';

/**
 * The accounts that may call, as the apiserver names them. dev-api's now; step B3 adds the agent
 * pod's, for its credential helper. EXT_API_CALLERS (comma-separated) replaces the list.
 */
export const CALLER_AUTH_ALLOWED = ['system:serviceaccount:dev-system:dev-api'];

/** How long a review the apiserver passed is trusted: a token is re-minted well before it expires. */
const CALLER_AUTH_KEEP_MS = 60_000;
/** A refusal is remembered more briefly, so a caller whose rights just arrived is let in soon. */
const CALLER_AUTH_REFUSED_MS = 10_000;
/** Reviews held at once: one per token in use, and a caller holds one token at a time. */
const CALLER_AUTH_HELD_MAX = 256;

/** The token in an `Authorization: Bearer` header, or ''. */
export function callerAuthToken(header) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(header || ''));

  return m ? m[1] : '';
}

/**
 * The gate. `review(token)` answers the apiserver's TokenReview `status` for a token and this
 * audience; `hash(token)` keys what is held, so the tokens themselves are never kept or logged.
 *
 * `check(header)` answers `{ ok: true, user }` or `{ ok: false, status, reason }`; it never throws.
 */
export function callerAuth({
  review, hash, allowed = CALLER_AUTH_ALLOWED, audience = CALLER_AUTH_AUDIENCE, now = () => Date.now(),
}) {
  const held = new Map();
  const counts = {
    admitted: 0, refused: 0, reviews: 0, failed: 0,
  };
  let lastRefusal = null;

  function remember(key, answer, ms) {
    if (held.size >= CALLER_AUTH_HELD_MAX) {
      held.delete(held.keys().next().value);
    }
    held.set(key, { answer, until: now() + ms });

    return answer;
  }

  function refuse(status, reason, user = '') {
    counts.refused++;
    lastRefusal = {
      status, reason, user, at: new Date(now()).toISOString(),
    };

    return { ok: false, status, reason };
  }

  async function check(header) {
    const token = callerAuthToken(header);

    if (!token) {
      return refuse(401, 'Send a ServiceAccount token minted for this service\'s audience as `Authorization: Bearer`.');
    }
    const key = hash(token);
    const kept = held.get(key);

    if (kept && kept.until > now()) {
      if (kept.answer.ok) {
        counts.admitted++;

        return kept.answer;
      }

      return refuse(kept.answer.status, kept.answer.reason, kept.answer.user);
    }

    let status;

    try {
      counts.reviews++;
      status = await review(token, audience);
    } catch (e) {
      // The apiserver could not be asked. Nothing is remembered: the next request asks again.
      counts.failed++;

      return refuse(503, `The apiserver could not review the caller's token: ${ String(e?.message || e).slice(0, 200) }`);
    }

    const user = String(status?.user?.username || '');
    const audiences = Array.isArray(status?.audiences) ? status.audiences : [];
    const deny = (code, reason) => {
      remember(key, {
        ok: false, status: code, reason, user,
      }, CALLER_AUTH_REFUSED_MS);

      return refuse(code, reason, user);
    };

    if (!status?.authenticated) {
      return deny(401, 'The apiserver does not vouch for that token for this audience.');
    }
    // A review that names audiences and not this one was a token for something else.
    if (audiences.length && !audiences.includes(audience)) {
      return deny(401, `That token is for ${ audiences.join(', ') }, not ${ audience }.`);
    }
    if (!allowed.includes(user)) {
      return deny(403, `${ user || 'That account' } may not call this service.`);
    }
    counts.admitted++;

    return remember(key, { ok: true, user }, CALLER_AUTH_KEEP_MS);
  }

  /** What GET /system/auth says: who may call, and what was refused last. */
  function report() {
    return {
      audience, allowed, held: held.size, ...counts, lastRefusal,
    };
  }

  return { check, report };
}
