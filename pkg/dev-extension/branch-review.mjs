// The review of a workspace's branch: what it reads out of the checkout, and what it tells an agent.
//
// The workspace page's "The change" opens WorkspaceReview.vue, which shows every change on the
// branch the agent works on, committed or not, straight out of the workspace's checkout. This is
// the part of it that is not drawing: the script that reads the change and how its answer is
// split, the script that reads one file for more context, the names given to the conversations
// that discuss a line or the whole change (and how they are read back, which is how a discussion
// is found again after a reload), and what such a conversation is told.
//
// Pure apart from workspace-diff.mjs, which is pure too, so node tests load it as it is
// (tests/branch-review.test.mjs).
import { parseWorkspaceDiff } from './workspace-diff.mjs';

/** A commit id as the pickers hand one over: nothing else ever reaches the shell. */
export const SHA_RE = /^[0-9a-f]{7,40}$/;

/** The id the pickers use for "the default", since a menu row needs a non-empty id. */
export const BRANCH_START = 'branch-start';
export const WORKING_TREE = 'working-tree';

/** How many untracked files are read into the diff, so a stray build output cannot flood it. */
export const UNTRACKED_MAX = 40;

const MARK = '@@RV:';

/** A string as one word for sh: single-quoted, with any single quote in it closed and escaped. */
export function shellQuote(value) {
  return `'${ String(value ?? '').replace(/'/g, '\'\\\'\'') }'`;
}

export function shortSha(sha) {
  return String(sha || '').slice(0, 7);
}

/**
 * Where a branch is looked for, in order: the remotes' own idea of their default branch, then the
 * usual names for it. A repository whose default is `main` has no `master`, and a pull request
 * into a release branch has neither as its base - see `FIND_BASE`.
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
const FIND_BASE = String.raw`best=''; best_n=''; best_ref=''; tried=''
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

const RELEASE_BASES = String.raw`for r in $(git for-each-ref --sort=-committerdate --count=12 --format='%(refname:short)' 'refs/remotes/upstream/release-*' 'refs/remotes/origin/release-*' 2>/dev/null); do try_ref "$r"; done`;

/** Where the outcome of the last deepening is kept, so one that found nothing is not tried again on every read. */
const DEEPEN_STAMP = 'stamp="$(git rev-parse --git-dir)/dev-review-deepen"';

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
    `cd ${ shellQuote(dir) } 2>/dev/null || { echo "${ MARK }NOREPO"; exit 0; }`,
    FIND_BASE,
    DEEPEN_STAMP,
    `[ -n "$best" ] && { echo found > "$stamp" 2>/dev/null; echo "${ MARK }DEEPEN found"; exit 0; }`,
    `[ -n "$first" ] || { echo "${ MARK }DEEPEN none"; exit 0; }`,
    "wait_for=''; command -v timeout >/dev/null 2>&1 && wait_for='timeout 90'",
    'for depth in 200 2000; do',
    '  $wait_for git fetch -q --refmap= --deepen=$depth "$(echo "$first" | cut -d/ -f1)" "$(echo "$first" | cut -d/ -f2-)" >/dev/null 2>&1',
    "  tried=''; try_ref \"$first\"",
    '  [ -n "$best" ] && break',
    'done',
    `if [ -n "$best" ]; then echo found > "$stamp" 2>/dev/null; echo "${ MARK }DEEPEN found"; else echo failed > "$stamp" 2>/dev/null; echo "${ MARK }DEEPEN failed"; fi`,
  ].join('\n');
}

/** `found`, `failed` or `none` out of `deepenScript`'s answer; '' when it did not run. */
export function parseDeepen(out) {
  return new RegExp(`^${ MARK }DEEPEN (\\w+)`, 'm').exec(String(out || ''))?.[1] || '';
}

/** Untracked files that are never part of a change: what an install leaves in a repository that does not ignore it. */
const NOT_A_CHANGE = "grep -v -E '(^|/)node_modules/'";

/**
 * The script that reads the change out of the checkout at `dir`.
 *
 * `base` empty is where the branch left the branch it came from (FIND_BASE). When nothing can
 * be found to have come from - a clone with no remote branch its history meets - it says so
 * (`NOBASE`) and the diff is only what is not committed, rather than an empty diff that looks like
 * a branch with no changes. `head` empty is the working tree: everything committed on the branch,
 * plus what is staged, unstaged and untracked. A chosen head is a plain commit-to-commit diff.
 * Only commit ids reach the shell; anything else is the default.
 */
export function changeScript({ dir, base = '', head = '' }) {
  const baseSel = SHA_RE.test(base) ? base : '';
  const headSel = SHA_RE.test(head) ? head : '';
  const git = 'git -c core.quotepath=off';
  const diff = headSel
    ? `${ git } diff --no-color --no-ext-diff "$base" ${ headSel } 2>/dev/null`
    : [
      `${ git } diff --no-color --no-ext-diff "$base" 2>/dev/null`,
      // Read line by line, so a path with a space in it is one file rather than two.
      `${ git } ls-files --others --exclude-standard 2>/dev/null | ${ NOT_A_CHANGE } | head -${ UNTRACKED_MAX } | while IFS= read -r f; do ${ git } diff --no-color --no-index /dev/null "$f" 2>/dev/null; done`,
    ].join('\n');

  return [
    `cd ${ shellQuote(dir) } 2>/dev/null || { echo "${ MARK }NOREPO"; exit 0; }`,
    FIND_BASE,
    // A shallow clone whose default branch does not meet the branch: there is history to fetch
    // that might, and how the last try went. Said even when a release branch meets it below,
    // because a release branch fetched deeper than the default is not the base for that.
    DEEPEN_STAMP,
    `[ -z "$best" ] && [ -n "$first" ] && [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = true ] && echo "${ MARK }SHALLOW $(cat "$stamp" 2>/dev/null)"`,
    RELEASE_BASES,
    'if [ -n "$best" ]; then default_base="$best"; else default_base=$(git rev-parse HEAD); fi',
    `[ -n "$best" ] && echo "${ MARK }BASEREF $best_ref" || echo "${ MARK }NOBASE $tried"`,
    `base=${ baseSel || '$default_base' }`,
    `echo "${ MARK }BRANCH $(git rev-parse --abbrev-ref HEAD 2>/dev/null)"`,
    `echo "${ MARK }HEAD $(git rev-parse HEAD 2>/dev/null)"`,
    `echo "${ MARK }DEFAULTBASE $default_base"`,
    `echo "${ MARK }BASE $base"`,
    `echo "${ MARK }UNTRACKED $(git ls-files --others --exclude-standard 2>/dev/null | ${ NOT_A_CHANGE } | wc -l)"`,
    `git -c core.quotepath=off ls-files --others --exclude-standard 2>/dev/null | ${ NOT_A_CHANGE } | head -${ UNTRACKED_MAX } | sed 's/^/${ MARK }NEW /'`,
    `echo "${ MARK }COMMITS"`,
    'git log --format="%H%x09%an%x09%aI%x09%s" "$default_base"..HEAD 2>/dev/null | head -100',
    `echo "${ MARK }DIFF"`,
    diff,
    `echo "${ MARK }END"`,
  ].join('\n');
}

/**
 * The answer to `changeScript`, split.
 *
 * The markers before the diff are found from the front and the one after it from the back, so
 * a diff that happens to contain a marker's text (this file's own diff does) is still read whole.
 * `baseRef` is the branch the change was found to come from; `noBase` lists what was looked for
 * when none was found.
 */
export function parseChange(out) {
  const text = String(out || '');

  if (text.includes(`${ MARK }NOREPO`) && !text.includes(`${ MARK }DIFF`)) {
    return { noRepo: true };
  }
  const head = text.slice(0, Math.max(0, text.indexOf(`${ MARK }DIFF\n`)));
  const field = (name) => new RegExp(`^${ MARK }${ name }(?: (.*))?$`, 'm').exec(head)?.[1]?.trim() || '';
  const has = (name) => new RegExp(`^${ MARK }${ name }(?: |$)`, 'm').test(head);
  const commitsAt = text.indexOf(`${ MARK }COMMITS\n`);
  const diffAt = text.indexOf(`${ MARK }DIFF\n`);
  const endAt = text.lastIndexOf(`${ MARK }END`);
  const commits = commitsAt < 0 || diffAt < 0 ? [] : text.slice(commitsAt + MARK.length + 8, diffAt)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [sha, author, at, ...subject] = line.split('\t');

      return {
        sha, author: author || '', at: at || '', subject: subject.join('\t'),
      };
    })
    .filter((commit) => SHA_RE.test(commit.sha));
  const diffText = diffAt < 0 ? '' : text.slice(diffAt + MARK.length + 5, endAt > diffAt ? endAt : undefined);
  // The files git does not know about yet: drawn as untracked rather than as committed additions.
  const fresh = new Set(head.split('\n').filter((line) => line.startsWith(`${ MARK }NEW `)).map((line) => line.slice(MARK.length + 4)));

  return {
    noRepo:      false,
    branch:      field('BRANCH'),
    headSha:     field('HEAD'),
    defaultBase: field('DEFAULTBASE'),
    base:        field('BASE'),
    baseRef:     field('BASEREF'),
    noBase:      has('NOBASE') ? field('NOBASE').split(/\s+/).filter(Boolean) : null,
    untracked:   Number(field('UNTRACKED')) || 0,
    // Shallow, with its default branch not reached: 'untried', else how the last deepening went.
    shallow:     has('SHALLOW') ? (field('SHALLOW') || 'untried') : '',
    commits,
    diffText,
    files:       parseWorkspaceDiff(diffText).map((file) => (fresh.has(file.path) ? { ...file, untracked: true } : file)),
  };
}

/**
 * The script that reads one file as it is at `head` (a commit), or in the working tree when
 * `head` is empty: the lines a diff hides between its hunks, and the whole-file view.
 */
export function fileScript({ dir, path, head = '' }) {
  const at = SHA_RE.test(head) ? head : '';
  const read = at ? `git show ${ at }:${ shellQuote(path) }` : `cat -- ${ shellQuote(path) }`;

  return [
    `cd ${ shellQuote(dir) } 2>/dev/null || { echo "${ MARK }NOREPO"; exit 0; }`,
    `echo "${ MARK }FILE"`,
    // `|| true`: a file that is not there is an answer (no end marker), not a failed exec.
    `${ read } 2>/dev/null && printf '\\n${ MARK }ENDFILE\\n' || true`,
  ].join('; ');
}

/** The file's text out of `fileScript`'s answer, or null when it could not be read. */
export function parseFile(out) {
  const text = String(out || '');
  const start = text.indexOf(`${ MARK }FILE\n`);
  const end = text.lastIndexOf(`\n${ MARK }ENDFILE`);

  if (start < 0 || end < start) {
    return null;
  }

  return text.slice(start + MARK.length + 5, end);
}

// ── What the pickers offer ──

function clip(text, max = 64) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();

  return flat.length > max ? `${ flat.slice(0, max - 1) }…` : flat;
}

/**
 * The rows of the two pickers: where the diff is taken from, and what it is compared with.
 *
 * Ids are commit ids, or BRANCH_START and WORKING_TREE for the defaults. "Last commit" as the
 * starting point is the one most often wanted after the default - just what is not committed yet
 * - so it is offered by name rather than left to be worked out from a list of subjects.
 */
export function rangeOptions({
  commits = [], defaultBase = '', headSha = '', baseRef = '',
} = {}) {
  const from = [{
    id: BRANCH_START, label: 'Branch start', note: [baseRef, shortSha(defaultBase)].filter(Boolean).join(' '), what: `Where this branch left ${ baseRef || 'the branch it came from' }: the whole change`,
  }];
  const to = [{
    id: WORKING_TREE, label: 'Working tree', note: 'with uncommitted', what: 'Everything on the branch, including what is not committed yet',
  }];

  if (commits.length && SHA_RE.test(headSha)) {
    from.push({
      id: headSha, label: 'Last commit', note: shortSha(headSha), what: 'Only what is not committed yet',
    });
    to.push({
      id: headSha, label: 'Last commit', note: shortSha(headSha), what: 'What is committed, without uncommitted changes',
    });
  }
  for (const commit of commits.slice(1)) {
    from.push({
      id: commit.sha, label: `After ${ clip(commit.subject) }`, note: shortSha(commit.sha), what: commit.subject,
    });
    to.push({
      id: commit.sha, label: clip(commit.subject), note: shortSha(commit.sha), what: commit.subject,
    });
  }

  return { from, to };
}

/** What a picker's button says for its choice. */
export function rangeLabel(options, id, fallback) {
  const hit = (options || []).find((option) => option.id === id);

  return hit ? hit.label : fallback;
}

// ── Discussions ──

/** The title of the conversation about the whole change. */
export const CHANGE_TITLE = 'Discuss the change';

/** A line range as a person reads it: `L12`, or `L12–18`, and `(removed)` for lines of the old file. */
export function linesLabel(at) {
  if (!at?.line) {
    return '';
  }
  const range = at.startLine && at.startLine !== at.line ? `L${ at.startLine }–${ at.line }` : `L${ at.line }`;

  return at.side === 'LEFT' ? `${ range } (removed)` : range;
}

/** The longest topic a whole-change discussion's title carries: its question's first words. */
export const TOPIC_MAX = 60;

/** A question's first words, as a title can carry them. */
export function topicOf(message) {
  const flat = String(message || '').replace(/\s+/g, ' ').trim();

  return flat.length > TOPIC_MAX ? `${ flat.slice(0, TOPIC_MAX - 1).trimEnd() }…` : flat;
}

/**
 * What a discussion is called, which is also how it is found again.
 *
 * The title is the one part of a conversation that survives a reload and a second tab, so it
 * carries the whole path, the lines and which side of the diff they are on:
 * `Discuss shell/components/nav/Group.vue:12-18`, or `... :12-18 (removed)` for lines of the old
 * file, whose numbers mean something else in the new one. A question about the whole change
 * carries its first words (`Discuss the change: why the new validator?`), so two of them are told
 * apart in a list. It begins with "Discuss" because that is what keeps a discussion off the
 * workspace's strip of conversations (conversation-pick.mjs, isDiscussion): it belongs beside the
 * code it is about.
 */
export function discussionTitle(at, topic = '') {
  if (!at?.path) {
    return topic ? `${ CHANGE_TITLE }: ${ topicOf(topic) }` : CHANGE_TITLE;
  }
  if (!at.line) {
    return `Discuss ${ at.path }`;
  }
  const range = at.startLine && at.startLine !== at.line ? `${ at.startLine }-${ at.line }` : `${ at.line }`;

  return `Discuss ${ at.path }:${ range }${ at.side === 'LEFT' ? ' (removed)' : '' }`;
}

/**
 * A discussion's title read back: `{ kind: 'change', topic }`, `{ kind: 'lines', path, line,
 * startLine, side }`, `{ kind: 'file', path }`, or null for a conversation that is not a
 * discussion of code - a finding's (`Discuss comment #12`), a Jira bug's (`Discuss SURE-1234`), or
 * any other.
 *
 * The pull request tab has named a discussion of lines by the file's name alone
 * (`Discuss Group.vue:12`); that reads back as a path with no directory, which discussionOnPath
 * matches only where it is not ambiguous.
 */
export function parseDiscussionTitle(title) {
  const text = String(title || '').trim();

  if (text === CHANGE_TITLE) {
    return { kind: 'change', topic: '' };
  }
  if (text.startsWith(`${ CHANGE_TITLE }: `)) {
    return { kind: 'change', topic: text.slice(CHANGE_TITLE.length + 2) };
  }
  const lines = /^Discuss (\S.*):(\d+)(?:-(\d+))?( \(removed\))?$/.exec(text);

  if (lines) {
    const first = Number(lines[2]);
    const last = lines[3] ? Number(lines[3]) : first;

    return {
      kind: 'lines', path: lines[1], line: last, startLine: last === first ? null : first, side: lines[4] ? 'LEFT' : 'RIGHT',
    };
  }
  const file = /^Discuss (\S+)$/.exec(text);

  if (file && /[./]/.test(file[1]) && !file[1].includes('#')) {
    return { kind: 'file', path: file[1] };
  }

  return null;
}

/**
 * Whether a discussion read back from its title is about `path`: by the whole path, or - for one
 * named by the file's name alone - by that name when no other file in `paths` has it, so two
 * `index.ts` in one change do not each count the other's discussions.
 */
export function discussionOnPath(at, path, paths = [path]) {
  if (!at?.path || !path) {
    return false;
  }
  if (at.path === path) {
    return true;
  }
  if (at.path.includes('/')) {
    return false;
  }
  const named = (paths || []).filter((p) => String(p).split('/').pop() === at.path);

  return named.length === 1 && named[0] === path;
}

/**
 * The picked rows of a diff as lines to ask about: the side, the numbers on it, and the code.
 *
 * A run of nothing but removed lines is about the old file, and is numbered on that side; any
 * other run is numbered on the new side, by the lines in it that the new file has. The code is
 * given as the diff gives it, with its signs, because whether a line was added or taken away is
 * usually the question.
 *
 * @param {string} path
 * @param {{ kind: string, old: number | null, new: number | null, text: string }[]} rows
 * @param {[number, number]} range Indices into `rows`, inclusive.
 */
export function pickedLines(path, rows, range) {
  const [from, to] = range;
  const picked = (rows || []).slice(Math.max(0, from), to + 1).filter((row) => row.kind !== 'hunk' && row.kind !== 'expand');
  const left = picked.length > 0 && picked.every((row) => row.kind === 'del');
  const numbers = picked
    .map((row) => (left ? row.old : (row.kind === 'del' ? null : row.new)))
    .filter((n) => typeof n === 'number');
  const first = numbers[0] ?? 0;
  const last = numbers[numbers.length - 1] ?? first;
  const sign = (row) => (row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' ');

  return {
    path,
    line:      last,
    startLine: first && first !== last ? first : null,
    side:      left ? 'LEFT' : 'RIGHT',
    code:      picked.map((row) => `${ sign(row) }${ row.text }`).join('\n'),
  };
}

/**
 * What a discussion of the branch is told before the person says anything.
 *
 * Given quietly (reviews.ts, quietContext): the chat opens on the person's own first message, and
 * this is what the agent knows by then - which checkout, which branch, which two points the diff
 * is between and how to read it, and, for lines, which lines and what they say. A discussion is
 * for questions, so it changes nothing unless asked; asked, it makes the change in the checkout
 * where the person will see it in this same diff.
 *
 * @param {{ repo?: string, branch?: string, dir: string, base?: string, head?: string, fromLabel?: string, toLabel?: string }} change
 * @param {{ path: string, line?: number, startLine?: number | null, side?: string, code?: string } | null} at
 */
export function branchContext(change, at = null) {
  const base = SHA_RE.test(change.base || '') ? change.base : '';
  const head = SHA_RE.test(change.head || '') ? change.head : '';
  const range = `${ change.fromLabel || 'the branch start' } (${ base ? shortSha(base) : 'the merge base' }) to ${ head ? `${ change.toLabel || 'commit' } (${ shortSha(head) })` : 'the working tree, including uncommitted and untracked files' }`;
  const readIt = head
    ? `git diff ${ base || '$(git merge-base upstream/master HEAD)' } ${ head }`
    : `git diff ${ base || '$(git merge-base upstream/master HEAD)' }, plus git status for untracked files`;
  const about = !at
    ? 'They have a question about the change as a whole.'
    : !at.line
      ? `They want to talk about ${ at.path }.`
      : `They want to talk about ${ at.path } ${ at.startLine ? `lines ${ at.startLine }-${ at.line }` : `line ${ at.line }` }${ at.side === 'LEFT' ? ' (removed lines, numbered in the old file)' : '' }.${ at.code ? ` The lines, as the diff shows them:\n\n${ String(at.code).slice(0, 4000) }\n` : '' }`;

  return [
    `The user is reviewing the change on branch ${ change.branch || '(the current branch)' }${ change.repo ? ` of ${ change.repo }` : '' } in the checkout at ${ change.dir }, which is this conversation's working directory.`,
    ` The diff they are reading is from ${ range }; read it yourself with: ${ readIt }.`,
    ` ${ about }`,
    ' The user\'s messages in this conversation are their side of it: answer what they say, and do not repeat this context back to them.',
    ' Keep it conversational and concise. Do not change any file unless they ask you to; if they do, make the change in this checkout and say what you changed.',
    ' Do not commit, push or open a pull request unless they ask.',
  ].join('');
}

// ── Moving through the diff ──

/**
 * Which of `tops` (ascending positions of hunks or files in the scroller) is the next one after
 * `at`, or the one before it, or -1 when there is none that way. `slack` is how close counts as
 * being there already, so a press does not land on the thing already at the top.
 */
export function stepTarget(tops, at, direction, slack = 4) {
  if (direction > 0) {
    return (tops || []).findIndex((top) => top > at + slack);
  }
  for (let i = (tops || []).length - 1; i >= 0; i--) {
    if (tops[i] < at - slack) {
      return i;
    }
  }

  return -1;
}

// ── What a reload brings back ──

/**
 * The review's view as it is kept across a reload (page-memory.mjs, per tab and per workspace),
 * read back from what was written, with anything that is not what it should be dropped: a
 * browser's storage is not this code's alone, and a value that does not parse is no view at all.
 *
 * `discussion` is a conversation id, `from` and `to` the range (BRANCH_START, WORKING_TREE or a
 * commit id), `file` and `offset` where the diff was scrolled to (a file's path and how far into
 * it), `pick` the picked lines (a path and two row keys).
 */
export function readReviewView(text) {
  let raw = null;

  try {
    raw = JSON.parse(String(text || ''));
  } catch {
    return {};
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const str = (v) => (typeof v === 'string' ? v : '');
  const point = (v, fallback) => (v === fallback || SHA_RE.test(str(v)) ? v : fallback);
  const pick = raw.pick && typeof raw.pick === 'object' && str(raw.pick.path) && str(raw.pick.from) && str(raw.pick.to)
    ? { path: raw.pick.path, from: raw.pick.from, to: raw.pick.to }
    : null;

  return {
    discussion: str(raw.discussion),
    from:       point(raw.from, BRANCH_START),
    to:         point(raw.to, WORKING_TREE),
    filter:     str(raw.filter),
    search:     str(raw.search),
    hit:        Number.isInteger(raw.hit) && raw.hit >= 0 ? raw.hit : 0,
    file:       str(raw.file),
    offset:     Number.isFinite(raw.offset) ? Math.max(0, raw.offset) : 0,
    pick,
  };
}
