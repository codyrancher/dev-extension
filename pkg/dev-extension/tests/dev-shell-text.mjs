// The text of a workspace's `bin/dev-shell` and `bin/e2e-shell`, for the tests that run them. The skills' repository
// writes it (`rancher-dashboard/seed/layout.mjs`, which is not in this one), so this is a copy of its lines from the
// ticket on: where they change there, change them here too.

/** `bin/dev-shell` of the workspace `projectName`. */
export function devShellText(projectName) {
  return [
    '#!/bin/sh',
    `NS="dev-${ projectName }"`,
    `WS="/workspaces/${ projectName }"`,
    'DIR="${DEV_DIR:-$WS/dashboard}"',
    'KARGS="${KARGS:-}"',
    `P=$(curl -fsS -m 5 -X POST -H 'content-type: application/json' -d "{\\"origin\\":\\"dev-shell\\",\\"conversation\\":\\"\${MC_SESSION:-}\\"}" "\${CLAUDE_HARNESS_API:-http://dev-api.dev-system.svc:8080}/workspaces/${ projectName }/proofs" 2>/dev/null || true)`,
    'T=$(printf \'%s\' "$P" | sed -n \'s/.*"ticket":"\\([A-Za-z0-9._-]*\\)".*/\\1/p\')',
    'EP=$(printf \'%s\' "$P" | sed -n \'s/.*"execPod":"\\([a-z0-9][a-z0-9-]*\\)".*/\\1/p\')',
    '[ -n "$EP" ] && DEV_EXEC_POD="$EP"',
    'GN=$(printf \'%s\' "$P" | sed -n \'s/.*"gitName":"\\([^"\\\\]*\\)".*/\\1/p\')',
    'GE=$(printf \'%s\' "$P" | sed -n \'s/.*"gitEmail":"\\([^"\\\\]*\\)".*/\\1/p\')',
    '[ -n "$GN" ] && GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-$GN}" && GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-$GN}"',
    '[ -n "$GE" ] && GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-$GE}" && GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-$GE}"',
    'exec kubectl $KARGS exec -i -n "$NS" "deploy/${DEV_EXEC_POD:-$NS}" -c workspace -- \\',
    '  /bin/sh -c \'if [ "$(id -u)" = 0 ]; then exec setpriv --reuid=1000 --regid=1000 --init-groups "$@"; fi; exec "$@"\' sh \\',
    '  /usr/bin/env HOME="$WS/.home" WSD="$WS" DIR="$DIR" DEV_TICKET="$T" DEV_GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-}" DEV_GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-}" DEV_GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-}" DEV_GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-}" \\',
    '  /bin/sh -c \'if [ -n "$DEV_TICKET" ] && [ -x /seed/dev-proof ] && command -v python3 >/dev/null 2>&1; then exec /seed/dev-proof run -- "$@"; fi; unset DEV_TICKET; exec "$@"\' sh \\',
    '  /bin/bash -lc \'umask 002; cd "$DIR" 2>/dev/null || cd "$WSD/dashboard" || exit 1; PATH="$WSD/bin:$WSD/.home/.local/bin:$PATH"; set -a; [ -f "$WSD/.env" ] && . "$WSD/.env"; set +a; if [ -n "$DEV_PROOF" ]; then unset RANCHER_TOKEN GH_TOKEN GITHUB_TOKEN; fi; if [ -n "$DEV_PROOF_API" ]; then export CLAUDE_HARNESS_API="$DEV_PROOF_API" HARNESS_API="$DEV_PROOF_API"; fi; [ -n "$DEV_GIT_AUTHOR_NAME" ] && export GIT_AUTHOR_NAME="$DEV_GIT_AUTHOR_NAME"; [ -n "$DEV_GIT_AUTHOR_EMAIL" ] && export GIT_AUTHOR_EMAIL="$DEV_GIT_AUTHOR_EMAIL"; [ -n "$DEV_GIT_COMMITTER_NAME" ] && export GIT_COMMITTER_NAME="$DEV_GIT_COMMITTER_NAME"; [ -n "$DEV_GIT_COMMITTER_EMAIL" ] && export GIT_COMMITTER_EMAIL="$DEV_GIT_COMMITTER_EMAIL"; unset DEV_GIT_AUTHOR_NAME DEV_GIT_AUTHOR_EMAIL DEV_GIT_COMMITTER_NAME DEV_GIT_COMMITTER_EMAIL; if [ "$#" -gt 1 ]; then exec "$@"; fi; case "$1" in *RANCHER_TOKEN*) [ -n "$DEV_PROOF" ] && DEV_T=$("$WSD/bin/rancher-credential-dev" token 2>/dev/null) && [ -n "$DEV_T" ] && RANCHER_TOKEN=$DEV_T; unset DEV_T; export -n RANCHER_TOKEN 2>/dev/null ;; esac; eval "$1"\' bash "$@"',
    '',
  ].join('\n');
}

/** `bin/e2e-shell` of the workspace `projectName`. */
export function e2eShellText(projectName) {
  return [
    '#!/bin/sh',
    `NS="dev-${ projectName }"`,
    `WS="/workspaces/${ projectName }"`,
    'DIR="${DEV_DIR:-$WS/dashboard}"',
    'KARGS="${KARGS:-}"',
    `P=$(curl -fsS -m 5 -X POST -H 'content-type: application/json' -d "{\\"origin\\":\\"dev-shell\\",\\"conversation\\":\\"\${MC_SESSION:-}\\"}" "\${CLAUDE_HARNESS_API:-http://dev-api.dev-system.svc:8080}/workspaces/${ projectName }/proofs" 2>/dev/null || true)`,
    'T=$(printf \'%s\' "$P" | sed -n \'s/.*"ticket":"\\([A-Za-z0-9._-]*\\)".*/\\1/p\')',
    'GN=$(printf \'%s\' "$P" | sed -n \'s/.*"gitName":"\\([^"\\\\]*\\)".*/\\1/p\')',
    'GE=$(printf \'%s\' "$P" | sed -n \'s/.*"gitEmail":"\\([^"\\\\]*\\)".*/\\1/p\')',
    '[ -n "$GN" ] && GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-$GN}" && GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-$GN}"',
    '[ -n "$GE" ] && GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-$GE}" && GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-$GE}"',
    'exec kubectl $KARGS exec -i -n "$NS" "deploy/$NS" -c e2e -- \\',
    '  /bin/sh -c \'if [ "$(id -u)" = 0 ]; then exec setpriv --reuid=1000 --regid=1000 --clear-groups "$@"; fi; exec "$@"\' sh \\',
    '  /usr/bin/env HOME="$WS/.home" WSD="$WS" DIR="$DIR" DISPLAY=:99 DEV_TICKET="$T" DEV_GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-}" DEV_GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-}" DEV_GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-}" DEV_GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-}" \\',
    '  /bin/sh -c \'if [ -n "$DEV_TICKET" ] && [ -x /seed/dev-proof ] && command -v python3 >/dev/null 2>&1; then exec /seed/dev-proof run -- "$@"; fi; unset DEV_TICKET; exec "$@"\' sh \\',
    '  /bin/bash -lc \'umask 002; cd "$DIR" 2>/dev/null || cd "$WSD/dashboard" || exit 1; PATH="$WSD/bin:$WSD/.home/.local/bin:$PATH"; set -a; [ -f "$WSD/.env" ] && . "$WSD/.env"; set +a; if [ -n "$DEV_PROOF" ]; then unset RANCHER_TOKEN GH_TOKEN GITHUB_TOKEN; fi; if [ -n "$DEV_PROOF_API" ]; then export CLAUDE_HARNESS_API="$DEV_PROOF_API" HARNESS_API="$DEV_PROOF_API"; fi; [ -n "$DEV_GIT_AUTHOR_NAME" ] && export GIT_AUTHOR_NAME="$DEV_GIT_AUTHOR_NAME"; [ -n "$DEV_GIT_AUTHOR_EMAIL" ] && export GIT_AUTHOR_EMAIL="$DEV_GIT_AUTHOR_EMAIL"; [ -n "$DEV_GIT_COMMITTER_NAME" ] && export GIT_COMMITTER_NAME="$DEV_GIT_COMMITTER_NAME"; [ -n "$DEV_GIT_COMMITTER_EMAIL" ] && export GIT_COMMITTER_EMAIL="$DEV_GIT_COMMITTER_EMAIL"; unset DEV_GIT_AUTHOR_NAME DEV_GIT_AUTHOR_EMAIL DEV_GIT_COMMITTER_NAME DEV_GIT_COMMITTER_EMAIL; export CYPRESS_CACHE_FOLDER="${CYPRESS_CACHE_FOLDER:-/workspaces/.shared/cypress}"; if [ "$#" -gt 1 ]; then exec "$@"; else eval "$1"; fi\' bash "$@"',
    '',
  ].join('\n');
}
