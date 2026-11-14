/**
 * Which pod is running something, remembered for a minute.
 *
 * The agent pod's name was looked up - a LIST of its namespace - before every read of it: each state
 * read, each chat poll (every 1.5 s per open chat), twice for a status read that also wanted the
 * pod's start time; and a workspace's pod was listed before every exec into it. A pod's name changes
 * only when the pod is replaced, and a replaced pod shows itself the first time something sent to
 * the old name fails. So a name found is kept for POD_MEMO_MS and forgotten at once when an exec or
 * a pods/proxy read of that pod fails (pod.ts, api.ts, pod-state.ts call `forgetPod`). No pod found
 * is never kept: a pod still on its way is asked for again on the next call, as it always was.
 *
 * Pure apart from the clock it is given, so tests/refactor-step4.test.mjs runs it as it is.
 */

export const POD_MEMO_MS = 60_000;

/**
 * @param opts.freshMs How long a name found is trusted.
 * @param opts.now     The clock, for the tests.
 * @returns `lookup(key, namespace, find)`, where `find` answers `{ name, startedAt }` or null and
 *   callers asking at once share one find; and `forget(namespace, name?)`.
 */
export function podMemo({ freshMs = POD_MEMO_MS, now = () => Date.now() } = {}) {
  const held = new Map();
  const asking = new Map();
  // Bumped by every forget, so a find that was already on its way when a failure said the pod had
  // gone does not put the old name back.
  let generation = 0;

  function lookup(key, namespace, find) {
    const kept = held.get(key);

    if (kept && now() - kept.at < freshMs) {
      return Promise.resolve(kept.pod);
    }
    if (asking.has(key)) {
      return asking.get(key);
    }
    const from = generation;
    const answer = Promise.resolve()
      .then(find)
      .then((pod) => {
        if (pod?.name && from === generation) {
          held.set(key, { namespace, pod, at: now() });
        } else if (!pod?.name) {
          held.delete(key);
        }

        return pod?.name ? pod : null;
      })
      .finally(() => {
        if (asking.get(key) === answer) {
          asking.delete(key);
        }
      });

    asking.set(key, answer);

    return answer;
  }

  /** Forget the pods kept for a namespace: all of them, or only the one of that name. */
  function forget(namespace, name = '') {
    generation++;
    for (const [key, kept] of held) {
      if (kept.namespace === namespace && (!name || kept.pod.name === name)) {
        held.delete(key);
      }
    }
  }

  return { lookup, forget };
}

/** The one memo every pod lookup on the page shares, so a failure seen anywhere forgets it for all. */
export const runningPods = podMemo();

export function forgetPod(namespace, name = '') {
  runningPods.forget(namespace, name);
}
