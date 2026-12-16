// A pull request as a page holds it since step 14 of the data-model refactor (DD-7): two pushed frames,
// composed.
//
// Until step 14 a page read GET /my-work/pr/{n}, dev-api's composite of the GitHub store's item and the
// review document on the disk, kept it 25 seconds (reviews.ts' `prDetail` cache), and on every change -
// a push of the item, a comment an agent filed - forgot it and read the whole composite again: the diff,
// the commits and every thread, megabytes on a big pull request, once per change per open page. The
// rail re-read its whole column each time too, once per finding a submit stamped.
//
// Now the two halves arrive on the page's socket, each pushed when it moves:
//   - the item, `/github/items/{owner}/{name}/{n}` (github-store.ts), the GitHub half;
//   - the review document, `/my-work/pr/{owner}/{name}/{n}/review` (dev-api/review-docs.mjs): the
//     findings, the drafted replies, the run, the submission;
// and `prCompose` lays them together in the shape the composite always had, so every reader of it
// (stage-derive.mjs, the rail's column, the PR tab, Next up) is unchanged. A holder keeps both
// subscriptions while anything uses the pull request and a minute after, so a page that reads it again
// is answered from what was pushed, which is current by construction, rather than from a timed copy.
//
// Plain JavaScript with the socket and the reads passed in, so tests drive it with a fake socket and
// count every read it makes.

/** How long a pull request nobody uses is still followed, so the next read is free. */
export const PR_FRAMES_LINGER_MS = 60_000;

/**
 * How many pull requests nobody uses are followed at once. Each is two of the page's topics, and dev-api
 * takes 64 a page: a page that reads twenty pull requests in a minute must not crowd out the rest.
 */
export const PR_FRAMES_LINGER_MAX = 12;

/**
 * How long a first read waits for the two frames a new subscription brings, while the socket is up,
 * before it reads what has not come. Reading at once beside the subscription would fetch each half
 * twice, once by the read and once in the frame; on a big pull request that is megabytes.
 */
export const PR_FRAMES_FIRST_WAIT_MS = 4_000;

/** The review document's cadence when there is no socket and the page polls it instead. */
export const PR_FRAMES_REVIEW_EVERY_MS = 15_000;

/**
 * The page's timers, each called as a plain function. Not `{ set: setTimeout, clear: clearTimeout }`:
 * called as a method, `timers.clear(id)`, Chrome's own throws "Illegal invocation" (its `this` must be the
 * window), where node's does not mind. That shipped in 0.3.798: `hold` threw after it had subscribed, so
 * every page held both frames and drew neither, and every read of a pull request was rejected.
 */
const PR_FRAMES_TIMERS = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) };

/** The review document's topic: its own GET path. dev-api/review-docs.mjs's reviewDocTopic, on the page. */
export function prFramesReviewPath(repo, num) {
  return `/my-work/pr/${ repo }/${ Number(num) }/review`;
}

/**
 * The composite as GET /my-work/pr/{n} answers it: the item's detail with the review's findings,
 * drafted replies and run beside it, and whose token GitHub is read with. Null for an item that is not
 * a pull request, or not read yet. `uploading` is the page's own: which file a submission in flight is
 * uploading (`{ n, of, name }`, review-submit.mjs), so the post button can say so.
 */
export function prCompose(item, review, viewer) {
  if (!item || item.kind !== 'pr' || !item.detail) {
    return null;
  }

  return {
    ...item.detail,
    localComments: Array.isArray(review?.comments) ? review.comments : [],
    replyDrafts:   Array.isArray(review?.replyDrafts) ? review.replyDrafts : [],
    run:           review?.run ?? null,
    uploading:     review?.submit?.pending?.uploading || null,
    viewer:        viewer || '',
  };
}

/**
 * The pull requests a page holds.
 *
 * @param {object} deps
 * @param {(repo: string, num: number, onChange: (item: object, first: boolean) => void) => () => void} deps.watchItem github-store.ts' watchGithubItem.
 * @param {(path: string, onValue: (value: object) => void, opts: object) => () => void} deps.watchPath events.ts' watch.
 * @param {(repo: string, num: number) => Promise<object>} deps.readItem The item read now (GET /github/items/...).
 * @param {(path: string) => Promise<object>} deps.readPath One of dev-api's paths read now.
 * @param {() => Promise<string>} deps.viewer Whose token dev-api reads GitHub with (GET /github/viewer, once).
 * @param {() => boolean} [deps.live] Whether the page's socket is up (events.ts' socketUp), so frames will come.
 * @param {() => number} [deps.now] The clock, for when a pull request's composed state last changed (`report`).
 * @param {number} [deps.lingerMs]
 * @param {{ set: Function, clear: Function }} [deps.timers]
 */
export function prFramesFor({
  watchItem, watchPath, readItem, readPath, viewer, live = () => false, lingerMs = PR_FRAMES_LINGER_MS, lingerMax = PR_FRAMES_LINGER_MAX,
  firstWaitMs = PR_FRAMES_FIRST_WAIT_MS, timers = PR_FRAMES_TIMERS, now = () => Date.now(),
}) {
  /** repo#n -> what is held of it: both frames, who listens, how it is followed. */
  const held = new Map();
  let login = null;
  let loginSoon = null;

  function keyOf(repo, num) {
    return `${ String(repo).toLowerCase() }#${ Number(num) }`;
  }

  function loginNow() {
    loginSoon = loginSoon || Promise.resolve().then(() => viewer()).then((who) => {
      login = String(who || '');
    }).catch(() => {
      login = '';
      loginSoon = null;
    });

    return loginSoon;
  }

  function compose(entry) {
    return prCompose(entry.item, entry.review, login);
  }

  /** A half moved (or was read, amended, taken): what `report` says of when and why. */
  function mark(entry, why) {
    entry.changes++;
    entry.why = why;
    entry.changedAt = now();
  }

  /** Whether both halves are here, and whose they are read as. */
  function whole(entry) {
    return entry.item !== undefined && entry.review !== undefined && login !== null;
  }

  /** Tell the listeners, once both halves are here and the viewer is known; and a first read waiting on them. */
  function tell(entry, why) {
    if (whole(entry)) {
      for (const wake of entry.waiting.splice(0)) {
        wake();
      }
    }
    if (!whole(entry)) {
      return;
    }
    const detail = compose(entry);

    if (!detail) {
      return;
    }
    for (const listener of [...entry.listeners]) {
      listener(detail, why);
    }
  }

  /**
   * A review document from a push or a read, taken only when it is newer than what is held (its `rev`
   * is the newest change to its files): a frame read before this page's own write can land after the
   * write's answer, or after the change the page drew at once (`amend`), and must not put the old
   * findings back.
   */
  function takeReview(entry, doc) {
    if (!doc || typeof doc !== 'object' || (entry.review && !(Number(doc.rev) > Number(entry.review.rev)))) {
      return false;
    }
    entry.review = doc;

    return true;
  }

  function follow(repo, num) {
    const key = keyOf(repo, num);
    let entry = held.get(key);

    if (!entry) {
      entry = {
        key, repo, num: Number(num), item: undefined, review: undefined, users: 0, listeners: new Set(), stops: [], linger: null, reading: null, waiting: [], changes: 0, why: '', changedAt: 0,
      };
      held.set(key, entry);
      const it = entry;

      it.stops.push(watchItem(repo, it.num, (item) => {
        it.item = item;
        mark(it, 'item');
        tell(it, 'item');
      }));
      it.stops.push(watchPath(prFramesReviewPath(repo, it.num), (doc) => {
        if (takeReview(it, doc)) {
          mark(it, 'review');
          tell(it, 'review');
        }
      }, { every: PR_FRAMES_REVIEW_EVERY_MS }));
      loginNow().then(() => tell(it, 'viewer'));
    }

    return entry;
  }

  function drop(entry) {
    if (entry.users || held.get(entry.key) !== entry) {
      return;
    }
    held.delete(entry.key);
    for (const stop of entry.stops) {
      stop();
    }
  }

  /**
   * Follow a pull request: `listener(detail, why)` hears the composite each time either half moves
   * (`why` is 'item', 'review', 'viewer' or 'amend'), from the first moment both are here. The answer
   * lets go; a minute later, if nothing else holds it, the subscriptions end.
   */
  function hold(repo, num, listener) {
    const entry = follow(repo, num);
    let released = false;

    entry.users++;
    timers.clear(entry.linger);
    entry.linger = null;
    if (listener) {
      entry.listeners.add(listener);
      // What is held already, now, as a second watcher of a path is handed the last frame.
      Promise.resolve().then(() => {
        if (!released && entry.listeners.has(listener) && entry.item !== undefined && entry.review !== undefined && login !== null) {
          const detail = compose(entry);

          if (detail) {
            listener(detail, 'held');
          }
        }
      });
    }

    return () => {
      if (released) {
        return;
      }
      released = true;
      entry.listeners.delete(listener);
      entry.users--;
      if (!entry.users) {
        timers.clear(entry.linger);
        entry.linger = timers.set(() => drop(entry), lingerMs);
        // The oldest of too many lingering is let go now rather than in a minute.
        const lingering = [...held.values()].filter((e) => !e.users && e.linger);

        for (const old of lingering.slice(0, Math.max(0, lingering.length - lingerMax))) {
          timers.clear(old.linger);
          drop(old);
        }
      }
    };
  }

  /**
   * The composite now. From the frames when both have come; otherwise read once - the item and the
   * review document, in parallel, never the composite - and followed from then on, so the next read is
   * answered from the pushes. Throws when the item is not a pull request, as the composite's 404 did.
   */
  async function read(repo, num) {
    const entry = follow(repo, num);
    const release = hold(repo, num);

    try {
      if (!whole(entry) && !entry.reading && live()) {
        // The subscription just made brings both halves as frames: wait for those, a little.
        entry.reading = new Promise((resolve) => {
          const timer = timers.set(resolve, firstWaitMs);

          entry.waiting.push(() => {
            timers.clear(timer);
            resolve();
          });
        }).finally(() => {
          entry.reading = null;
        });
      }
      if (entry.reading) {
        await entry.reading;
      }
      if (!whole(entry)) {
        entry.reading = entry.reading || Promise.all([
          entry.item === undefined ? readItem(repo, entry.num).then((item) => {
            if (entry.item === undefined) {
              entry.item = item;
              mark(entry, 'read');
            }
          }) : null,
          entry.review === undefined ? readPath(prFramesReviewPath(repo, entry.num)).then((doc) => {
            if (entry.review === undefined && takeReview(entry, doc)) {
              mark(entry, 'read');
            }
          }) : null,
          loginNow(),
        ]).finally(() => {
          entry.reading = null;
        });
        await entry.reading;
      }
      const detail = compose(entry);

      if (!detail) {
        throw Object.assign(new Error(`${ repo }#${ num } is not a pull request.`), { status: 404 });
      }

      return detail;
    } finally {
      release();
    }
  }

  /** The composite as held, or null: what a caller with nothing to wait for draws from. */
  function peek(repo, num) {
    const entry = held.get(keyOf(repo, num));

    return entry && login !== null ? compose(entry) : null;
  }

  /**
   * A change this page has just made, shown in what it holds before its push arrives: `change` takes
   * the held item's detail (or the review document) and answers the new one, or undefined to leave it.
   * The next frame replaces it with dev-api's own. Answers whether anything was held to change.
   */
  function amend(repo, num, part, change) {
    const entry = held.get(keyOf(repo, num));

    if (!entry) {
      return false;
    }
    if (part === 'item') {
      const next = entry.item?.detail ? change(entry.item.detail) : undefined;

      if (next === undefined) {
        return false;
      }
      entry.item = { ...entry.item, detail: next };
    } else {
      const next = entry.review ? change(entry.review) : undefined;

      if (next === undefined) {
        return false;
      }
      entry.review = next;
    }
    mark(entry, 'amend');
    tell(entry, 'amend');

    return true;
  }

  /** A review document a write answered with (the submit's), taken as a frame would be. */
  function take(repo, num, doc) {
    const entry = held.get(keyOf(repo, num));

    if (entry && takeReview(entry, doc)) {
      mark(entry, 'take');
      tell(entry, 'review');
    }
  }

  /**
   * What `window.__devCalls.prFrames()` answers: for each pull request this page holds, how many hold
   * it, both halves' revisions, how many findings its composed state has (all, and not submitted), its
   * drafted replies, whether a run is recorded, and when and why it last changed. Counts only, never a
   * finding's words: what a live check reads to see a push reach the page without opening anything.
   */
  function report() {
    return [...held.values()].map((e) => {
      const comments = Array.isArray(e.review?.comments) ? e.review.comments : [];

      return {
        pr:        e.key,
        holders:   e.users,
        listeners: e.listeners.size,
        item:      e.item ? { kind: e.item.kind || '', gen: e.item.gen || '', rev: Number(e.item.rev) || 0 } : null,
        review:    e.review ? {
          rev: Number(e.review.rev) || 0, home: e.review.home || '', findings: comments.length, open: comments.filter((c) => !c.submitted_at).length, drafts: (e.review.replyDrafts || []).length, run: !!e.review.run,
        } : null,
        changes:   e.changes,
        why:       e.why,
        changedAt: e.changedAt ? new Date(e.changedAt).toISOString() : '',
      };
    });
  }

  return {
    hold, read, peek, amend, take, report, held: () => held.size,
  };
}
