/**
 * The pull requests merged from this page, so My Work's lists let go of them at once: the queue is read again only when
 * GitHub says something changed, and until then its row would still offer the merge. A merged pull request never opens
 * again, so a note is never taken back.
 */
const merged = new Set();
const listeners = new Set();
const keyOf = (repo, number) => `${ repo }#${ Number(number) }`.toLowerCase();

/** Note that a pull request is merged: by a press here, or as GitHub answered one. */
export function noteMerged(repo, number) {
  if (repo && Number(number) > 0 && !merged.has(keyOf(repo, number))) {
    merged.add(keyOf(repo, number));
    listeners.forEach((heard) => heard());
  }
}

/** Hear that one was noted; the answer stops it. */
export function onMerged(heard) {
  listeners.add(heard);

  return () => listeners.delete(heard);
}

/** Rows of pull requests, those merged since they were read marked so. `repo` is theirs where a row names none. */
export function markMerged(rows = [], repo = '') {
  return rows.map((row) => (!row.merged && merged.has(keyOf(row.repo || repo, row.number)) ? { ...row, merged: true } : row));
}

/** The queue's sections with its merged pull requests marked: the issues they close still know them. */
export function queueWithMerged(work) {
  return work && merged.size ? { ...work, ...Object.fromEntries(['reviewing', 'mine', 'assignedPrs'].filter((name) => work[name]).map((name) => [name, markMerged(work[name])])) } : work;
}
