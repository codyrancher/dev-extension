/**
 * What a workspace holds that GitHub does not, asked before My Work deletes it (the person, 2026-12-24: suggest deleting
 * the merged ones): a merged pull request says its own branch is safe, not that nothing else was left in the checkout.
 * The script counts, on every local branch, the commits made as the workspace's own git user that neither a remote nor
 * the pull request has, and the changes never committed. Pure, for tests/workspace-holds.test.mjs; workspace-tools.ts
 * runs it.
 */
import { deleteQuestion } from './workspace-inventory.mjs';
import { plural } from './format.mjs';

/** The script, run in the checkout as its owner. It writes nothing there and ends in `@@DONE` when it read everything. */
export function holdsScript({ repo = '', pr = 0 } = {}) {
  // Both go into a shell line, so only what a repository and a number can be.
  const about = /^[\w.-]+\/[\w.-]+$/.test(repo) && Number.isInteger(Number(pr)) && Number(pr) > 0 ? { repo, pr: Number(pr) } : null;

  return [
    'cd $WS/dashboard 2>/dev/null && git rev-parse --git-dir >/dev/null 2>&1 || exit 0',
    'export GIT_TERMINAL_PROMPT=0 GIT_OPTIONAL_LOCKS=0',
    'T=$(mktemp -d) || exit 0',
    'trap \'rm -rf "$T"\' EXIT',
    'git status --porcelain > $T/status 2>/dev/null || exit 0',
    'echo "@@CHANGED $(wc -l < $T/status)"',
    'echo "@@STASHED $(git stash list 2>/dev/null | wc -l)"',
    // What GitHub has now, not only what this checkout last fetched: a pushed branch, and the pull request's own head,
    // which stays after its branch is deleted.
    'timeout 8 git ls-remote origin "refs/heads/*" > $T/origin 2>/dev/null &',
    ...(about ? [`timeout 8 git ls-remote https://github.com/${ about.repo }.git refs/pull/${ about.pr }/head > $T/pr 2>/dev/null &`] : []),
    'wait',
    // By object rather than `--not --remotes`, which stops at the first remote branch whose commit is missing here.
    '{ git for-each-ref --format="%(objectname)" refs/remotes 2>/dev/null; cat $T/origin $T/pr 2>/dev/null | cut -f1; } | sort -u | git cat-file --batch-check="%(objectname) %(objecttype)" 2>/dev/null | awk \'$2 == "commit" { print "^" $1 }\' > $T/known',
    // Only commits made here: somebody else's branch, fetched to look at, is theirs and on GitHub.
    'ME=$(git config user.email)',
    'git for-each-ref --format="%(refname)" refs/heads > $T/heads 2>/dev/null || exit 0',
    'while read -r REF; do',
    '  N=$({ echo "$REF"; cat $T/known; } | git rev-list --count --fixed-strings ${ME:+--committer="<$ME>"} --stdin 2>/dev/null) || exit 0',
    '  [ "$N" -gt 0 ] && echo "@@AHEAD $N ${REF#refs/heads/}"',
    'done < $T/heads',
    'echo "@@DONE"',
  ].join('\n');
}

/** The script's answer: `{ known, changed, stashed, ahead: [{ branch, commits }] }`, `known` false when it did not finish. */
export function holdsOf(out) {
  const text = String(out || '');
  const count = (name) => Number(new RegExp(`^@@${ name } +(\\d+)$`, 'm').exec(text)?.[1] || 0);

  return {
    known:   /^@@DONE$/m.test(text),
    changed: count('CHANGED'),
    stashed: count('STASHED'),
    ahead:   [...text.matchAll(/^@@AHEAD (\d+) (\S+)$/gm)].map((m) => ({ branch: m[2], commits: Number(m[1]) })),
  };
}

const listed = (parts) => (parts.length < 2 ? parts.join('') : `${ parts.slice(0, -1).join(', ') } and ${ parts[parts.length - 1] }`);

/** What is only in the workspace, in words: "2 commits on fix-tabs and 1 uncommitted file", or ''. */
export function onlyHere(holds) {
  return listed([
    ...(holds?.ahead || []).map((a) => `${ plural(a.commits, 'commit', 'commits') } on ${ a.branch }`),
    ...(holds?.changed ? [plural(holds.changed, 'uncommitted file', 'uncommitted files')] : []),
    ...(holds?.stashed ? [plural(holds.stashed, 'stash', 'stashes')] : []),
  ]);
}

/** A question before a workspace is deleted, with what would be lost said first. */
export function questionWithHolds(question, holds) {
  const lost = onlyHere(holds);

  if (lost) {
    return { ...question, message: `Deleting it loses work that is not on GitHub: ${ lost }. ${ question.message }`, confirmLabel: 'Delete anyway' };
  }

  return { ...question, message: `${ holds?.known ? 'All its work is on GitHub.' : 'It could not be checked for work that is not on GitHub, which would be lost.' } ${ question.message }` };
}

/** The delete's question (workspace-inventory.mjs deleteQuestion), with what would be lost said first. */
export function deleteQuestionWith(title, holds) {
  return questionWithHolds(deleteQuestion(title), holds);
}

/** How long a delete's button waits to hear what the workspace holds. */
export const HOLDS_BUTTON_MS = 5_000;

/**
 * `question` opened at once (components/ask.ts `check`), while `read` finds out what the workspace holds. Its button waits
 * for that, but never longer than HOLDS_BUTTON_MS: then it says that it could not be checked, until the answer does come.
 */
export function questionCheckingHolds(question, read) {
  return {
    ...question,
    message: `Checking for work that is not on GitHub… ${ question.message }`,
    check:   (say) => {
      const told = (holds) => say(questionWithHolds(question, holds));
      const late = setTimeout(() => told(null), HOLDS_BUTTON_MS);

      Promise.resolve().then(read).catch(() => null).then((holds) => {
        clearTimeout(late);
        told(holds);
      });
    },
  };
}
