// The Review tab's deepening: fetching more of a shallow clone's default branch until its history meets the branch's.
//
// Shared by the page's review (branch-review.mjs, whose change reading uses the same search for a base) and dev-api,
// which runs the deepening itself as a step under a setup proof (POST /workspaces/<name>/review/deepen): the fetch of a
// private repository needs the person's GitHub token, which under proof enforce only a proven command is answered, and
// the page never holds a proof (r1-release-proof.md section 3). dev-api inlines this module, so its names are unique
// there and it imports nothing. Pure, so node tests run its scripts against real repositories (tests/branch-review.test.mjs).

/** What every line the review's scripts answer starts with. */
export const REVIEW_MARK = '@@RV:';

/**
 * Where a branch is looked for, in order: the remotes' own idea of their default branch, then the
 * usual names for it. A repository whose default is `main` has no `master`, and a pull request
 * into a release branch has neither as its base - see `REVIEW_FIND_BASE`.
 */
export const BASE_CANDIDATES = [
  '$(git symbolic-ref -q --short refs/remotes/upstream/HEAD)',
  '$(git symbolic-ref -q --short refs/remotes/origin/HEAD)',
  'upstream/main', 'upstream/master', 'origin/main', 'origin/master',
];

/**
 * Finds where the branch left the branch it came from: `$best` (the merge base), `$best_ref` (the
 * branch) and `$tried` (what was looked at), or `$best` empty when nothing connects; `$first` is
 * the first default candidate the checkout has, which is what `deepenScript` deepens.
 *
 * Of every candidate with a merge base, the one with the fewest commits between it and HEAD wins,
 * the first in the list on a tie: that is the branch this one was cut from. The twelve most recent
 * release branches are candidates too, after the defaults, so a pull request into one is diffed
 * against it (about 160ms for all twelve on rancher/dashboard).
 *
 * It only reads. A shallow clone whose default branch never meets the branch's history - the
 * workspaces of pull requests fetch the upstream branch one commit deep - is answered `SHALLOW`
 * (and `NOBASE`, if no release branch meets it either), and the view decides whether to fetch
 * more of it (`deepenScript`).
 */
export const REVIEW_FIND_BASE = String.raw`best=''; best_n=''; best_ref=''; tried=''
try_ref() {
  git rev-parse -q --verify "$1^{commit}" >/dev/null 2>&1 || return 0
  case " $tried " in *" $1 "*) return 0;; esac
  tried="$tried $1"
  mb=$(git merge-base "$1" HEAD 2>/dev/null) || return 0
  [ -n "$mb" ] || return 0
  n=$(git rev-list --count "$mb..HEAD" 2>/dev/null || echo 999999)
  if [ -z "$best" ] || [ "$n" -lt "$best_n" ]; then best="$mb"; best_n="$n"; best_ref="$1"; fi
}
cands="CANDIDATES"
first=''
for r in $cands; do
  [ -z "$first" ] && git rev-parse -q --verify "$r^{commit}" >/dev/null 2>&1 && first="$r"
  try_ref "$r"
done`.replace('CANDIDATES', BASE_CANDIDATES.join(' '));

/** Where the outcome of the last deepening is kept, so one that found nothing is not tried again on every read. */
export const REVIEW_DEEPEN_STAMP = 'stamp="$(git rev-parse --git-dir)/dev-review-deepen"';

/**
 * The script that fetches more of a shallow clone's default branch until its history meets the
 * branch's, and says `found`, `failed` or `none` (nothing to deepen).
 *
 * `--refmap=` (empty) is what keeps it from being a change to the checkout: the fetch goes to
 * FETCH_HEAD only, and no remote-tracking branch moves. Without it git also updated
 * `upstream/master` to the remote's newest commit, under the agent working in that checkout. The
 * history it adds is below the clone's shallow boundary, which is the only other thing it changes.
 * Two tries, 200 and then 2000 commits deeper; the outcome is kept in the git directory, so the
 * view does not try again on its own after it has failed (it offers to).
 */
export function deepenScript({ dir }) {
  return [
    `cd '${ String(dir ?? '').replace(/'/g, '\'\\\'\'') }' 2>/dev/null || { echo "${ REVIEW_MARK }NOREPO"; exit 0; }`,
    REVIEW_FIND_BASE,
    REVIEW_DEEPEN_STAMP,
    `[ -n "$best" ] && { echo found > "$stamp" 2>/dev/null; echo "${ REVIEW_MARK }DEEPEN found"; exit 0; }`,
    `[ -n "$first" ] || { echo "${ REVIEW_MARK }DEEPEN none"; exit 0; }`,
    "wait_for=''; command -v timeout >/dev/null 2>&1 && wait_for='timeout 90'",
    'for depth in 200 2000; do',
    '  $wait_for git fetch -q --refmap= --deepen=$depth "$(echo "$first" | cut -d/ -f1)" "$(echo "$first" | cut -d/ -f2-)" >/dev/null 2>&1',
    "  tried=''; try_ref \"$first\"",
    '  [ -n "$best" ] && break',
    'done',
    `if [ -n "$best" ]; then echo found > "$stamp" 2>/dev/null; echo "${ REVIEW_MARK }DEEPEN found"; else echo failed > "$stamp" 2>/dev/null; echo "${ REVIEW_MARK }DEEPEN failed"; fi`,
  ].join('\n');
}

/** `found`, `failed` or `none` out of `deepenScript`'s answer; '' when it did not run. */
export function parseDeepen(out) {
  return new RegExp(`^${ REVIEW_MARK }DEEPEN (\\w+)`, 'm').exec(String(out || ''))?.[1] || '';
}
