// Whose token the My Work queue runs with, learned without a read of its own: the `login` of the queue's
// first frame from the page's watch of it (events.ts shares one watch per path, and dev-api sends the held
// frame on subscribe), so a page that already watches the queue, My Work or Focus, fetches its ~150 KB once
// and not twice. The watch is let go after that frame; with none within `wait`, the queue is read once.
//
// Pure, with its roads handed in, for node tests; setup-status.ts gives it github.ts's watchMyWorkQueue and
// readMyWorkQueue.

/**
 * Answers the login. `watch(cb)` subscribes and answers its stop; `read()` answers a queue; each queue is
 * `{ work: { login } | null }`. A frame with no work (no token yet, never read) is not an answer.
 */
export function queueLoginOnce({
  // Called plainly, never as an object's property: Chrome refuses a host function called off another object.
  watch, read, wait = 5_000, later = (fn, ms) => setTimeout(fn, ms), cancel = (id) => clearTimeout(id),
}) {
  return new Promise((resolve) => {
    let done = false;
    let stop = null;
    const finish = (login) => {
      if (done) {
        return;
      }
      done = true;
      cancel(timer);
      stop?.();
      stop = null;
      resolve(login);
    };
    const timer = later(() => {
      stop?.();
      stop = null;
      Promise.resolve().then(read).then((queue) => finish(queue?.work ? String(queue.work.login || '') : ''), () => finish(''));
    }, wait);

    stop = watch((queue) => {
      if (queue?.work) {
        finish(String(queue.work.login || ''));
      }
    });
    if (done) {
      stop?.();
    }
  });
}
