// A read the page makes when what it is about has changed, and not otherwise.
//
// The pull request arrives as a push (reviews.ts holdPr); beside it the view reads what the push does not carry, each
// piece keyed by the part of the push it follows. Made one at a time per piece, so an older answer never lands after a
// newer one, and a run of pushes (one per check that finishes) is one read after the one on its way rather than one
// each. A read that failed leaves its key unread, so the next push asks again: marked read on asking, one minute of
// dev-api restarting left the view without its checks for as long as it was open.
//
// Import-free, for node tests.

/**
 * `read()` answers a promise; `take(answer)` puts it on the page, `failed()` says it could not be read. The answer is a
 * function of the key: call it with the current one on every push. An empty key has nothing to read, and the next one is
 * read whatever was read before it.
 *
 * @template T
 * @param {() => Promise<T>} read
 * @param {(answer: T) => void} take
 * @param {() => void} [failed]
 * @returns {(key: string) => void}
 */
export function keyedRead(read, take, failed = () => {}) {
  let held = '';
  let want = '';
  let reading = false;

  const next = async() => {
    if (!want) {
      held = '';
    }
    if (reading || want === held) {
      return;
    }
    const key = want;

    reading = true;
    try {
      const answer = await read();

      held = key;
      take(answer);
    } catch {
      failed();
    }
    reading = false;
    if (want !== key) {
      next();
    }
  };

  return (key) => {
    want = key;
    next();
  };
}
