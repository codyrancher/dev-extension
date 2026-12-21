/**
 * Scripts the Automations page offers as templates, kept here so the template and any definition
 * made from it say the same thing.
 */

/**
 * What a script prints from dev-api's answer: its `note` (one sentence on what happened), else the
 * answer as it came. The run's row shows a script's last line, so this is that line.
 */
const SAY_NOTE = `node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{try{const r=JSON.parse(s);console.log(r.note||r.error||s.trim())}catch{console.log(s.trim())}})'`;

/**
 * One request to dev-api's workspace API (POST /workspaces), and one line on how it went.
 *
 * The workspace is made if it is not there and the conversation's first message queued, in one
 * call; dev-api carries the rest - the pod, its preparation, the conversation started, the message
 * seen taken - whether or not anything is still waiting. The script waits for that to settle
 * (`?wait=`) so the run's row says how it ended rather than that it began. A conversation waiting on
 * my answer is not typed into (409); that is said, and is not a failed run.
 */
export const WORKSPACE_REQUEST = `workspace() {
  OUT=$(curl -sS --max-time 1700 -w '\\n%{http_code}' -X POST -H 'Content-Type: application/json' -d "$1" "$DEV_API/workspaces?wait=480") || { printf '%s\\n' "$OUT" >&2; exit 1; }
  CODE=$(printf '%s' "$OUT" | tail -n 1)
  OUT=$(printf '%s' "$OUT" | sed '$d')
  case "$CODE" in
    2??) printf '%s' "$OUT" | ${ SAY_NOTE } ;;
    409) if printf '%s' "$OUT" | grep -q 'waiting on your answer'; then printf '%s' "$OUT" | ${ SAY_NOTE }; else printf '%s\\n' "$OUT" >&2; exit 1; fi ;;
    *) printf '%s\\n' "$OUT" >&2; exit 1 ;;
  esac
}`;

/**
 * Whether a GitHub login is on the person's team: $TEAM, which dev-api gives every script run from
 * the list on the Automations page (PUT /automations/team). The agent is started only for work a
 * teammate asked for; for anyone else the workspace is made and the rest is left to the person.
 * No team set is everyone, which is what these did before there was one.
 */
const ON_TEAM = `on_team() {
  [ -z "\${TEAM:-}" ] && return 0
  case " $(printf '%s' "$TEAM" | tr 'A-Z' 'a-z') " in *" $(printf '%s' "$1" | tr 'A-Z' 'a-z') "*) return 0 ;; esac
  return 1
}`;

/**
 * "Review the pull request", for one I am asked to review: My Work's Review button, as one request
 * to POST /workspaces - the pr-<number> workspace made if it is not there, on the Rancher the latest
 * workspace uses, and a "Review #<n>" conversation in it whose first message is the review (dev-api
 * writes it: `template: 'review'`). A review conversation that is open is left alone.
 */
export const REVIEW_PR_SCRIPT = `#!/bin/sh
# Review a pull request I am asked to review: what My Work's Review button does. One request to
# dev-api's workspace API makes the workspace if it is not there and gives a "Review #N"
# conversation in it the review as its first message; dev-api starts it once the workspace is ready.
# A review already open is left alone. Started only when the author is on my team ($TEAM);
# otherwise the workspace is made, with a conversation in it that nothing is said to.
set -eu
field() { node -p "String(process.argv[1].split('.').reduce((o, k) => o?.[k], require(process.env.EVENT_FILE).payload) ?? '')" "$1"; }
${ ON_TEAM }
${ WORKSPACE_REQUEST }
REPO=$(field repo)
PR=$(field number)
WHO=$(field author)
if [ -z "$PR" ] || [ -z "$REPO" ]; then
  echo "No pull request to review: this runs on a pull request's event. To try it by hand, open one on Events and use 'Run an automation on this'." >&2
  exit 2
fi
if on_team "$WHO"; then
  START=1
  echo "Reviewing $REPO#$PR, @$WHO's."
else
  START=0
  echo "Making the workspace for $REPO#$PR and starting no review: @$WHO is not on my team."
fi
workspace "$(START=$START node -p '
  const p = require(process.env.EVENT_FILE).payload;
  const n = Number(p.number);
  JSON.stringify({
    name: "pr-" + n, repo: p.repo, title: p.title || "", context: { pr: n },
    message: process.env.START === "1"
      ? { title: "Review #" + n, template: "review", pr: n, from: "pr-" + n + "-review", open: "leave" }
      : { title: "Conversation", prompt: "", find: "any" },
  })')"
`;

/** Asked to review it by name, not my own, not a draft, and not reviewed by me before. */
export const REVIEW_PR_CONDITION = '!p.draft\n!p.roles.author\np.roles.requested\n!p.roles.reviewer';

/**
 * A definition saved when "Review the pull request" was an action of its own, as the script that
 * does the same - so one written before still runs, and opens in the editor as what it is now.
 */
export function withoutReviewAction(def) {
  if (def?.action !== 'review') {
    return def;
  }

  return {
    ...def, action: 'script', script: REVIEW_PR_SCRIPT, timeoutSec: Math.max(Number(def.timeoutSec) || 0, 1800),
  };
}

/**
 * "Review the new commits", for a pull request reviewed before and asked for again: the workspace's
 * button, as one request to POST /workspaces. The prompt goes where the button sends it - the
 * workspace's own work on this pull request (conversation-pick.mjs: the newest Review, Fix or
 * Feedback, or one named for #N), typed into it if it is open and resumed with it if it has
 * stopped - once per head commit (`once`). Only when the workspace has no conversation at all is a
 * "Review #N" started with it.
 *
 * It used to step round an open review (`open: 'new'`) and start "Review #N: new commits" beside
 * it, so the second pass ran in a conversation of its own while the review it continues sat there
 * with nothing said to it - and the person pressed the button in each workspace to get it where
 * they wanted it. And it skipped authors not on $TEAM, as the first review does; but this one only
 * runs on a pull request I have already reviewed, which is my choice made, whoever wrote it.
 *
 * The event is on stdin and in $EVENT_FILE; node rather than jq to read it, because node is
 * certain to be there.
 */
export const REVIEW_NEW_COMMITS_SCRIPT = `#!/bin/sh
# Review the new commits on a pull request I reviewed before and am asked to review again: what the
# workspace's "Review the new commits" button does, as one request to dev-api's workspace API. The
# prompt goes into the workspace's own review of it - typed in if it is open, resumed with it if it
# has stopped - once per head commit. A "Review #N" is started with it only when there is none.
set -eu
field() { node -p "String(process.argv[1].split('.').reduce((o, k) => o?.[k], require(process.env.EVENT_FILE).payload) ?? '')" "$1"; }
${ WORKSPACE_REQUEST }
REPO=$(field repo)
PR=$(field number)
HEAD=$(field head)
if [ -z "$PR" ] || [ -z "$REPO" ]; then
  echo "No pull request to review: this runs on a review request or a push. To try it by hand, open one of those on Events and use 'Run an automation on this'." >&2
  exit 2
fi
echo "Reviewing the new commits on $REPO#$PR up to \${HEAD:-its head}: $(field commitsSince) since my last review."
workspace "$(node -p '
  const p = require(process.env.EVENT_FILE).payload;
  const n = Number(p.number);
  JSON.stringify({
    name: "pr-" + n, repo: p.repo, title: p.title || "Review #" + n, context: { pr: n },
    message: Object.assign(
      { newTitle: "Review #" + n, template: "review-again", pr: n, from: "pr-" + n + "-again", find: "any", open: "send" },
      p.head ? { once: "review-again:" + p.repo + "#" + n + "@" + p.head } : {}),
  })')"
`;

/**
 * The conditions that go with it: not my own, not a draft, commits since my review, and my review
 * wanted again - asked for by name, or any review of mine but an approval that stands. Commits after
 * changes I asked for, or after comments, are the developer's answer and nobody asks again for them
 * (rancher/dashboard#20151); a dismissed approval no longer counts; an approval alone stays quiet.
 */
export const REVIEW_NEW_COMMITS_CONDITION = "!p.draft\n!p.roles.author\np.roles.requested || (p.myReview && p.myReview.state !== 'APPROVED')\np.newCommits";

/**
 * "Address the feedback", for a review asking for changes on a pull request of mine: the developer
 * workspace's button, as one request to POST /workspaces for the event's workspace (the one whose
 * stage holds the PR). The prompt - my edit of it, if there is one - goes into the workspace's own
 * work on the PR, typed in or resumed with it, or a new "Feedback on #N"; never into one waiting on
 * my answer.
 */
export const ADDRESS_FEEDBACK_SCRIPT = `#!/bin/sh
# Address the review feedback on a pull request of mine: the developer workspace's "Address the
# feedback" button, as one request to dev-api's workspace API. The prompt goes into the workspace's
# own conversation about the PR - typed in if it is running, resumed with it if it stopped - or a new
# "Feedback on #N", and never into one waiting on my answer. Only for a reviewer on my team ($TEAM);
# anyone else's review is left for me.
set -eu
field() { node -p "String(process.argv[1].split('.').reduce((o, k) => o?.[k], require(process.env.EVENT_FILE).payload) ?? '')" "$1"; }
${ ON_TEAM }
${ WORKSPACE_REQUEST }
REPO=$(field repo)
PR=$(field number)
WHO=$(field review.author)
WS=\${EVENT_WORKSPACE:-}
if [ -z "$PR" ] || [ -z "$REPO" ] || [ -z "$WS" ]; then
  echo "No developer workspace to address feedback in: this runs on a review of a pull request that has one. To try it by hand, open one on Events and use 'Run an automation on this'." >&2
  exit 2
fi
if ! on_team "$WHO"; then
  echo "@$WHO is not on my team, so their review of $REPO#$PR is left for me in $WS; nothing was sent to the agent."
  exit 0
fi
echo "Addressing @$WHO's review of $REPO#$PR in $WS."
workspace "$(WS=$WS node -p '
  const p = require(process.env.EVENT_FILE).payload;
  const n = Number(p.number);
  JSON.stringify({
    name: process.env.WS, repo: p.repo, create: false,
    message: { template: "address-feedback", pr: n, find: "any", newTitle: "Feedback on #" + n, from: "pr-" + n + "-feedback" },
  })')"
`;

/** My pull request, a review asking for changes, and a workspace that holds the work. */
export const ADDRESS_FEEDBACK_CONDITION = "p.roles.author\np.review.state === 'changes_requested'\nworkspace";

/**
 * "Fix the issue", for an issue I am assigned: My Work's "Start fix", as one request to POST
 * /workspaces - the issue-<number> workspace made if it is not there, and a "Fix #<n>" conversation
 * in it whose first message is the fix (dev-api writes it: `template: 'fix'`). A fix that is open is
 * left alone.
 *
 * No team rule: $TEAM is about whose pull request is reviewed or whose review is answered, and an
 * issue is mine to fix because it was assigned to me, whoever wrote it up.
 */
export const FIX_ASSIGNED_SCRIPT = `#!/bin/sh
# Fix an issue I am assigned: what My Work's "Start fix" does. One request to dev-api's workspace
# API makes the issue's workspace if it is not there and gives a "Fix #N" conversation in it the fix
# as its first message; dev-api starts it once the workspace is ready. A fix already open is left
# alone. Whoever wrote the issue, the fix starts: being assigned it is what makes it mine, so my
# team ($TEAM), which is about whose pull request it is, does not come into it.
set -eu
field() { node -p "String(process.argv[1].split('.').reduce((o, k) => o?.[k], require(process.env.EVENT_FILE).payload) ?? '')" "$1"; }
${ WORKSPACE_REQUEST }
REPO=$(field repo)
ISSUE=$(field number)
KIND=$(field kind)
if [ "$KIND" = "pr" ]; then
  echo "$REPO#$ISSUE is a pull request, not an issue, so no fix was started: this runs on an issue I am assigned." >&2
  exit 2
fi
if [ "$KIND" != "issue" ] || [ -z "$ISSUE" ] || [ -z "$REPO" ]; then
  echo "No issue to fix: this runs on an issue I am assigned. To try it by hand, open one on Events and use 'Run an automation on this'." >&2
  exit 2
fi
echo "Fixing $REPO#$ISSUE, assigned to me."
workspace "$(node -p '
  const p = require(process.env.EVENT_FILE).payload;
  const n = Number(p.number);
  JSON.stringify({
    name: "issue-" + n, repo: p.repo, title: p.title || "", context: { issue: n },
    message: { title: "Fix #" + n, template: "fix", issue: n, from: "issue-" + n + "-fix", open: "leave" },
  })')"
`;

/**
 * An issue, open, assigned to me, and no workspace for it yet. One that has a workspace is work I
 * started myself - a fix from My Work, then the assignment to say so - and a fix there that has
 * stopped would be resumed with the fix from the start, over whatever it had done.
 */
export const FIX_ASSIGNED_CONDITION = "p.kind === 'issue'\np.state === 'open'\np.roles.assignee\n!workspace";
