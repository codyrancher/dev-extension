/**
 * Preparing a workspace's pod: the scripts, shared.
 *
 * A workspace is made ready for an agent by five steps run in its pod - directories and system
 * packages, the seed (skills, rules, the tunnel), gh and jq, the environment file with its tokens,
 * and the checkout's remotes and identity. workspace-tools.ts runs them from the dashboard, through
 * the person's Rancher session; dev-api runs them itself when a review starts with no dashboard
 * open. They are the same scripts, so they are here, once: each function returns the text of one
 * step, and the caller runs it with `rootCommand` or `nodeCommand` in whatever way it execs.
 *
 * Nothing here puts a token anywhere but the workspace's own .env, gh's hosts.yml and git's
 * credential store - 0600 and owned by the pane's user - and since step B3 of the data-model
 * refactor not even there for a workspace made since: its git and gh ask external-services-api for
 * the token when they need it, through a credential helper and a gh wrapper laid out in its `bin/`
 * (workspace-credential.mjs, which dev-api alone imports). A workspace made before B3 is provisioned
 * exactly as it was until a later step contracts it. Pure: tests/checkout-repo.test.mjs and
 * tests/refactor-stepB3.test.mjs.
 *
 * Multi-user P1.6 does the same for the Rancher token (`rancherHelper`): .env evaluates the Rancher
 * helper's answer instead of holding the token, and .kube/config runs it as kubectl's credential, so
 * nothing in a tree is a token (spec S6). The person's one token is kept in their private namespace
 * and handed out by external-services-api (workspace-credential.mjs, ext-api/credential-service.mjs).
 */

export const GH_VERSION = '2.76.1';
export const JQ_VERSION = '1.7.1';

// Paths inside the workspace, as the pod's shell sees them: `$WS` is set by the wrappers below.
export const BIN = '$WS/bin';
/** One copy of a downloaded tool for the whole node; each workspace's bin links to it. */
export const SHARED_TOOLS = '/workspaces/.shared/tools';
export const ENV_FILE = '$WS/.env';
/**
 * The Rancher credential helper in a workspace's `bin/` (multi-user P1.6): workspace-credential.mjs's
 * program under a name of its own, laid out in every tree, so its presence says nothing about how the
 * tree gets GitHub's token (credentialHelperWanted reads `bin/git-credential-dev` for that).
 */
export const RANCHER_HELPER_NAME = 'rancher-credential-dev';
export const RANCHER_HELPER = `${ BIN }/${ RANCHER_HELPER_NAME }`;
export const SEED_MARKER = '$WS/.dev-seed';
export const READY_STAMP = '$WS/.dev-ready';

/** A workspace's tree, on every pod that has the shared disk. */
export const workspaceTree = (name) => `/workspaces/${ name }`;

/** What `.dev-seed` holds once this seed is laid out for this workspace. */
export function seedMark(version, ctx, workspace) {
  return `${ version }:${ ctx?.issue || '' }:${ ctx?.pr || '' }:${ workspace }`;
}

/** A script as root, with `WS` set to the workspace's tree (`/workspaces/<name>`, as the caller has it). */
export function rootScript(tree, script) {
  return `WS=${ tree }\n${ script }`;
}

/** A script as the pane's user, with its home, its tools and the workspace's .env. */
export function nodeScript(tree, script) {
  return [
    `WS=${ tree }`,
    `export HOME=$WS/.home; export PATH=${ BIN }:$WS/.home/.local/bin:$PATH`,
    `set -a; [ -f ${ ENV_FILE } ] && . ${ ENV_FILE }; set +a`,
    script,
  ].join('\n');
}

/**
 * The exec argv for a wrapped script, as root: it travels base64 and is run from a file, so nothing
 * in it is ever quoted for a shell - a token, a JSON document, an apostrophe all arrive intact.
 */
export function rootCommand(encoded, file) {
  return ['/bin/sh', '-c', `echo ${ encoded } | base64 -d > ${ file } && /bin/bash ${ file } 2>&1; rc=$?; rm -f ${ file }; exit $rc`];
}

/** The same, as the pane's user. */
export function nodeCommand(encoded, file) {
  return ['/bin/sh', '-c', `echo ${ encoded } | base64 -d > ${ file } && chmod 755 ${ file } && if [ "$(id -u)" = 0 ]; then su node -s /bin/bash -c "/bin/bash ${ file }" 2>&1; else /bin/bash ${ file } 2>&1; fi; rc=$?; rm -f ${ file }; exit $rc`];
}

/** Directories, ownership, and the system packages a recording needs, as root. Prints BASE-OK. */
export function baseScript() {
  return [
    'set -e',
    // From here until the last step succeeds, nothing vouches for this workspace: a run that fails
    // partway must not leave an older stamp saying everything is in place.
    `rm -f ${ READY_STAMP } 2>/dev/null || true`,
    `mkdir -p ${ BIN } $WS/.kube $WS/.home/.local/bin $WS/.home/.config/gh`,
    // Collaborators' commands write in these too, as the group: the boot opened the tree to it before they were there (V104).
    '(umask 002; mkdir -p $WS/.claude $WS/artifacts/a11y $WS/.queue)',
    // In the background: a review should not wait a minute for ffmpeg it may never use. setsid so
    // it outlives the exec, and a marker older than any real run is not stopping anything.
    'if [ "$(id -u)" = 0 ] && { ! command -v ffmpeg >/dev/null 2>&1 || ! command -v lsof >/dev/null 2>&1; }; then',
    '  find /tmp/.dev-apt -mmin +15 -delete 2>/dev/null || true',
    `  if [ ! -f /tmp/.dev-apt ]; then touch /tmp/.dev-apt; setsid sh -c 'apt-get -o DPkg::Lock::Timeout=300 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y -qq ffmpeg jq lsof iproute2 >/dev/null 2>&1; rm -f /tmp/.dev-apt' >$WS/.apt.log 2>&1 </dev/null & fi`,
    'fi',
    // tmux and kubectl, which the pod's own boot installs only when its /seed was there first (V21). The kubelet can
    // take minutes to bring a ConfigMap made after the pod. The installer runs once, whoever else asks for it.
    'if [ "$(id -u)" = 0 ] && { ! command -v tmux >/dev/null 2>&1 || ! command -v kubectl >/dev/null 2>&1; }; then',
    `  setsid env TOOLS_NO_CLAUDE=1 HOME_DIR=$WS/.home sh -c 'for i in $(seq 60); do [ ! -f /seed/terminal-tools.sh ] || exec /bin/sh /seed/terminal-tools.sh; sleep 5; done' >>$WS/.terminal-tools.log 2>&1 </dev/null &`,
    'fi',
    'HOME=$WS/.home git config --global --add safe.directory $WS/dashboard 2>/dev/null || true',
    `if [ "$(id -u)" = 0 ]; then chown -R node:node ${ BIN } $WS/.claude $WS/artifacts $WS/.kube $WS/.queue $WS/.home/.local $WS/.home/.config 2>/dev/null || true; fi`,
    'echo BASE-OK',
  ].join('\n');
}

/** Whether the seed this version would lay out is already there: its marker, and the tunnel it writes. */
export function seedCheckScript() {
  return `cat ${ SEED_MARKER } 2>/dev/null || true; [ -x $WS/bin/dev-shell ] && echo TUNNEL-OK`;
}

/** Whether a check found the seed in place: TUNNEL-OK and the marker naming this version. */
export function seedCurrent(checked, version) {
  return checked.includes('TUNNEL-OK') && checked.split('\n')[0].trim() === version;
}

/**
 * The seed laid out: fetched from dev-api as one document, and its own `layout.mjs` run over it,
 * which renders the `.hbs` files with the workspace's name and its issue or pull request. Prints
 * SEED-OK.
 */
export function seedScript({
  workspace, issue = '', pr = '', cluster = 'local', version, devApi,
}) {
  return [
    'set -e',
    'S=/tmp/dev-seed.$$.json; L=/tmp/dev-layout.$$.mjs',
    `curl -fsS ${ devApi }/agent-seed -o $S`,
    `node -e "const s=require(process.argv[1]);require('fs').writeFileSync(process.argv[2],s['layout.mjs'])" $S $L`,
    `DEV_PROJECT=${ workspace } DEV_ISSUE=${ issue || '' } DEV_PR=${ pr || '' } DEV_CLUSTER=${ cluster } DEV_SEED_FILE=$S DEV_ROOT=$WS DEV_WORKDIR=$WS/dashboard DEV_HOME=$WS/.home node $L`,
    `echo '${ version }' > ${ SEED_MARKER }`,
    'rm -f $S $L',
    'echo SEED-OK',
  ].join('\n');
}

const TOOLS = [
  { tool: 'gh', version: GH_VERSION },
  { tool: 'jq', version: JQ_VERSION },
];

/**
 * Which of gh and jq are linked at the wanted version: the names it prints. With the credential
 * helper (step B3) `bin/gh` is the wrapper rather than a link, so gh is there when the node's copy
 * of the wanted version is; the wrapper itself is laid out on every run (workspace-credential.mjs).
 */
export function toolsCheckScript({ helper = false } = {}) {
  return TOOLS.map(({ tool, version }) => {
    if (!helper) {
      return `[ "$(readlink ${ BIN }/${ tool } 2>/dev/null)" = "${ SHARED_TOOLS }/${ tool }-${ version }" ] && printf '%s ' ${ tool }`;
    }
    if (tool === 'gh') {
      return `([ -x /usr/bin/gh ] || [ -x /usr/local/bin/gh ]) && printf '%s ' gh || ([ -x ${ SHARED_TOOLS }/${ tool }-${ version } ] && printf '%s ' ${ tool })`;
    }

    return `([ -x /usr/bin/${ tool } ] || [ -x /usr/local/bin/${ tool } ]) && printf '%s ' ${ tool } || ([ "$(readlink ${ BIN }/${ tool } 2>/dev/null)" = "${ SHARED_TOOLS }/${ tool }-${ version }" ] && printf '%s ' ${ tool })`;
  }).concat('true').join('\n');
}

/** The tools a check did not find. */
export function toolsMissing(checked) {
  return TOOLS.filter(({ tool }) => !checked.includes(tool));
}

/**
 * The missing tools, downloaded once for the node and linked. The download lands on a temporary
 * name and `mv -n` puts it in place, so two workspaces seeding at once do not trample each other.
 * With the credential helper (step B3) gh is downloaded and not linked: `bin/gh` is the wrapper that
 * runs it, and a link written there would replace the wrapper with a gh that has no token. Prints
 * TOOLS-OK.
 */
export function toolsScript(missing, { helper = false } = {}) {
  const dir = helper ? '$TOOLS_DIR' : SHARED_TOOLS;
  const steps = helper
    ? ['set -e', `TOOLS_DIR=${ SHARED_TOOLS }`, 'if ! mkdir -p "$TOOLS_DIR" 2>/dev/null || [ ! -w "$TOOLS_DIR" ]; then TOOLS_DIR=$WS/.home/.local/bin; mkdir -p "$TOOLS_DIR"; fi']
    : ['set -e', `mkdir -p ${ SHARED_TOOLS }`];

  for (const { tool, version } of missing) {
    const shared = `${ dir }/${ tool }-${ version }`;
    const temp = `${ shared }.$$`;
    const fetch = tool === 'jq'
      ? `curl -fsSL -o ${ temp } https://github.com/jqlang/jq/releases/download/jq-${ version }/jq-linux-amd64`
      : `curl -fsSL https://github.com/cli/cli/releases/download/v${ version }/gh_${ version }_linux_amd64.tar.gz | tar -xz -C /tmp && mv /tmp/gh_${ version }_linux_amd64/bin/gh ${ temp } && rm -rf /tmp/gh_${ version }_linux_amd64`;

    steps.push(`if [ ! -x ${ shared } ]; then ${ fetch } && chmod +x ${ temp } && mv -n ${ temp } ${ shared }; rm -f ${ temp }; fi`);
    if (!(helper && tool === 'gh')) {
      steps.push(
        `ln -sf ${ shared } ${ BIN }/${ tool }`,
        `ln -sf ${ shared } $WS/.home/.local/bin/${ tool }`,
      );
    }
  }
  steps.push('echo TOOLS-OK');

  return steps.join('\n');
}

/**
 * The Rancher helper's token, in a script: empty when it has none to give, which is always outside a command
 * the proof broker runs (/seed/dev-proof; dev-api runs its setup steps under one).
 */
const RANCHER_HELPER_ASK = `$(${ RANCHER_HELPER } token 2>/dev/null)`;
/** A Rancher's `/v3/users?me=true` status for the token in $T, with the token on curl's stdin rather than in its arguments. */
const RANCHER_ASK_ME = (host) => `$(printf 'Authorization: Bearer %s\\n' "$T" | curl -sk --max-time 10 -H @- -o /dev/null -w "%{http_code}" "${ host }/v3/users?me=true")`;

/**
 * The Rancher token already in the workspace's .env, printed if it still answers on any host it
 * might be for - its target, the one .env records, or `browser` - and nothing otherwise. With
 * `helper` (multi-user P1.6), a tree whose .env holds no token asks the Rancher helper for it.
 */
export function rancherTokenScript(browser = '', { helper = false } = {}) {
  return [
    `T=$(grep '^RANCHER_TOKEN=' ${ ENV_FILE } 2>/dev/null | cut -d= -f2-)`,
    ...(helper ? [`[ -n "$T" ] || T=${ RANCHER_HELPER_ASK }`] : []),
    'U="${API:-$RANCHER_URL}"',
    `BR='${ browser }'`,
    `PREV=$(grep '^RANCHER_URL=' ${ ENV_FILE } 2>/dev/null | cut -d= -f2-)`,
    '[ -n "$T" ] || exit 0',
    'for C in "$U" "$PREV" "$BR"; do',
    '  [ -n "$C" ] || continue',
    // `--max-time`: three candidates times an untimed connect to a Rancher that has gone is past
    // the exec's budget, and the failure it produces has no reason in it.
    helper
      ? `  if [ "${ RANCHER_ASK_ME('$C') }" = 200 ]; then echo "$T"; exit 0; fi`
      : '  if [ "$(curl -sk --max-time 10 -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $T" "$C/v3/users?me=true")" = 200 ]; then echo "$T"; exit 0; fi',
    'done',
  ].join('\n');
}

/**
 * The first of some tokens that answers on any of the Ranchers it could be for, printed, or nothing.
 * For dev-api, which has no Rancher session to mint one with: a new workspace is given one of the
 * person's own that already works, from another of their workspaces, or one a dashboard minted and
 * handed over. Tried against the pod's own `$API` - the Rancher its App points it at, which is what
 * the environment files a token under first - and then each of `hosts`. Prints the token and the
 * Rancher it answered on, on one line. With `helper` (multi-user P1.6) the Rancher helper's token is
 * tried first.
 */
export function firstWorkingTokenScript(tokens, hosts, { helper = false } = {}) {
  const candidates = [...new Set((Array.isArray(hosts) ? hosts : [hosts]).filter((h) => /^https?:\/\/[^'\s]+$/.test(h || '')).map((h) => h.replace(/\/+$/, '')))];

  return [
    ...(helper ? [`HT=${ RANCHER_HELPER_ASK }`] : []),
    `for H in "$API" ${ candidates.map((h) => `'${ h }'`).join(' ') }; do`,
    '  [ -n "$H" ] || continue',
    ...(helper ? [`  T="$HT"; [ -n "$T" ] && [ "${ RANCHER_ASK_ME('$H') }" = 200 ] && { echo "$T $H"; exit 0; }`] : []),
    ...tokens.filter((t) => /^[A-Za-z0-9_-]+:[A-Za-z0-9]+$/.test(t)).map((t) => `  T='${ t }'; [ "$(curl -sk --max-time 10 -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $T" "$H/v3/users?me=true")" = 200 ] && { echo "$T $H"; exit 0; }`),
    'done',
    'true',
  ].join('\n');
}

/**
 * What .env says in place of `RANCHER_TOKEN=` (multi-user P1.6a): where the token is. Not the token, nor a line that
 * fetches it: .env is sourced with `set -a` before every command, so anything it set would be in the environment of
 * every process the command starts (spec 2.7.12). A heredoc writes it, so it has no `$` and no backquote.
 */
export const RANCHER_ENV_NOTE = '# No Rancher token here: kubectl asks bin/rancher-credential-dev for it, and in a command dev-shell runs, rancher-credential-dev token prints it.';

/**
 * A workspace's kubeconfig for the Rancher at `server` (its `/k8s/clusters/local`): with `exec` (multi-user
 * P1.6), kubectl runs the Rancher helper at that path for its credential and the file holds no token; with
 * `token`, the token written in, as before. One for both, so a migration's restore writes what a setup wrote.
 */
export function rancherKubeconfig({ server, token = '', exec = '' }) {
  const user = exec
    ? ['    exec:', '      apiVersion: client.authentication.k8s.io/v1', `      command: ${ exec }`, '      args:', '      - rancher-exec', '      interactiveMode: Never']
    : [`    token: ${ token }`];

  return [
    'apiVersion: v1', 'kind: Config', 'clusters:', '- name: local', '  cluster:', `    server: ${ server }`, '    insecure-skip-tls-verify: true',
    'users:', '- name: local', '  user:', ...user,
    'contexts:', '- name: local', '  context:', '    cluster: local', '    user: local', 'current-context: local', '',
  ].join('\n');
}

/**
 * The workspace's .env, ~/.bashrc, gh's hosts.yml, git's credential store and a kubeconfig.
 *
 * The host written is the one the token answers on: the workspace's own target first, then the
 * .env host already there, then `browser` - so a token minted on one Rancher is never filed under
 * another's address. Prints ENV-OK.
 *
 * `helper` (step B3): the workspace's git and gh ask external-services-api for GitHub's token
 * (workspace-credential.mjs), so none is written - no GH_TOKEN or GITHUB_TOKEN in .env, no
 * hosts.yml, no .git-credentials - and one already in .env is not carried over. Without it the
 * script is what it was before B3, to the byte, which is what a workspace made before B3 keeps
 * getting until the step that contracts it.
 *
 * `rancherHelper` (multi-user P1.6a): no Rancher token is written either. .env says where it is
 * (RANCHER_ENV_NOTE) and .kube/config runs the Rancher helper (rancherKubeconfig), whether or not
 * `rancher` was found; the token is still used to find the Rancher it answers on, sent to curl on its
 * stdin. Given none, the script asks the helper for it, so pass `rancher: ''` and run the script under
 * the setup's proof (workspace-credential.mjs, credentialProofScript); the helper must be laid out first
 * (credentialScript). Without `rancherHelper` the Rancher half is what it was, to the byte.
 */
export function environmentScript({
  workspace, rancher = '', github = '', login = '', browser = '', browserCdp, githubCdp, devApi, helper = false, rancherHelper = false,
}) {
  const safeRancher = /^[A-Za-z0-9_-]+:[A-Za-z0-9]+$/.test(String(rancher || '')) ? String(rancher) : '';
  const envMode = rancherHelper && helper ? '640' : '600';
  // The heredoc below is unquoted, so `$VAR` in it is expanded and a backquote would run a command:
  // the note is plain words for that reason (a backquoted `gh auth token` would write the token in).
  // The helper and the wrapper themselves are workspace-credential.mjs's.
  const githubLines = helper
    ? ['# No GitHub token here: git and gh ask external-services-api for it when they need it (bin/git-credential-dev, bin/gh). For the token itself run: gh auth token']
    : [`GH_TOKEN=${ github || '$GH_KEEP' }`, `GITHUB_TOKEN=${ github || '$GH_KEEP' }`];
  // dev-api refuses a workspace's command its browser, and whatever is a person's, at the plain address: the addresses
  // below that are dev-api's are its proof's (seed/dev-proof) while there is one. On a line of its own, since the file
  // is also read as text.
  const proven = Object.entries({
    HARNESS_API: devApi, CLAUDE_HARNESS_API: devApi, CLAUDE_BROWSER_CDP: browserCdp, GITHUB_BROWSER_CDP: githubCdp,
  }).filter(([, url]) => `${ url }/`.startsWith(`${ devApi }/`)).map(([name, url]) => `${ name }=\\$DEV_PROOF_API${ url.slice(devApi.length) }; `);

  return [
    'set -e',
    'U="${API:-$RANCHER_URL}"',
    `BR='${ browser }'`,
    // With the Rancher helper and no token given, the helper's, so the token is in no argv (run it under the proof).
    rancherHelper && !safeRancher ? `T=${ RANCHER_HELPER_ASK }` : `T='${ safeRancher }'`,
    `PREV=$(grep '^RANCHER_URL=' ${ ENV_FILE } 2>/dev/null | cut -d= -f2-)`,
    'PICK=""',
    'for C in "$U" "$PREV" "$BR"; do',
    '  [ -n "$C" ] || continue',
    rancherHelper
      ? `  if [ -n "$T" ] && [ "${ RANCHER_ASK_ME('$C') }" = 200 ]; then PICK="$C"; break; fi`
      : '  if [ -n "$T" ] && [ "$(curl -sk --max-time 10 -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $T" "$C/v3/users?me=true")" = 200 ]; then PICK="$C"; break; fi',
    'done',
    'if [ -n "$PICK" ]; then U="$PICK"; fi',
    'H=$(echo "$U" | sed -e "s|^https\\?://||" -e "s|/.*$||")',
    // A GitHub token read as empty (a transient secret-read failure) keeps the working one.
    ...(helper ? [] : [`GH_KEEP="$(grep -m1 '^GH_TOKEN=' ${ ENV_FILE } 2>/dev/null | cut -d= -f2-)"`]),
    'umask 077',
    `cat > ${ ENV_FILE } <<EOF`,
    'API=$U',
    'RANCHER_URL=$U',
    'RANCHER_HOST_NAME=$H',
    rancherHelper ? RANCHER_ENV_NOTE : `RANCHER_TOKEN=${ safeRancher }`,
    `HARNESS_API=${ devApi }`,
    `CLAUDE_HARNESS_API=${ devApi }`,
    `HARNESS_PROJECT=${ workspace }`,
    `PROJECT_NAME=${ workspace }`,
    // The browser an agent here drives: its own for an all-in-one workspace, the person's shared one, through
    // dev-api, for a leased one. `.env` is sourced after the container's env, so this has to be right.
    `CLAUDE_BROWSER_CDP=${ browserCdp }`,
    // The shared github-browser, which holds the one GitHub login, for media uploads.
    `GITHUB_BROWSER_CDP=${ githubCdp }`,
    `if [ -n "\\\${DEV_PROOF_API:-}" ]; then ${ proven.join('') }fi`,
    ...githubLines,
    'KUBECONFIG=$WS/.kube/config',
    'YARN_CACHE_FOLDER=/workspaces/.shared/yarn',
    'npm_config_cache=/workspaces/.shared/npm',
    'CYPRESS_CACHE_FOLDER=/workspaces/.shared/cypress',
    'PLAYWRIGHT_BROWSERS_PATH=/workspaces/.shared/playwright',
    'EOF',
    `chown node:node ${ ENV_FILE } && chmod ${ envMode } ${ ENV_FILE }`,
    `touch $WS/.home/.bashrc`,
    `grep -q 'source $WS/.env' $WS/.home/.bashrc || printf '%s\\n' '# dev extension (the harness put the same in init.sh)' 'set -a; source $WS/.env; set +a' 'export PATH=$WS/bin:$PATH' >> $WS/.home/.bashrc`,
    `chown node:node $WS/.home/.bashrc`,
    // Only with the token's own login: a token whose login could not be read is never written under anybody else's.
    github && login && !helper ? `cat > $WS/.home/.config/gh/hosts.yml <<EOF
github.com:
    oauth_token: ${ github }
    user: ${ login }
    git_protocol: https
EOF
chown -R node:node $WS/.home/.config/gh && chmod 600 $WS/.home/.config/gh/hosts.yml
echo "https://${ login }:${ github }@github.com" > $WS/.git-credentials && chown node:node $WS/.git-credentials && chmod 600 $WS/.git-credentials` : 'true',
    rancherHelper ? `cat > $WS/.kube/config <<EOF
${ rancherKubeconfig({ server: '$U/k8s/clusters/local', exec: RANCHER_HELPER }) }EOF
chown -R node:node $WS/.kube && chmod ${ envMode } $WS/.kube/config` : safeRancher ? `cat > $WS/.kube/config <<EOF
apiVersion: v1
kind: Config
clusters:
- name: local
  cluster:
    server: $U/k8s/clusters/local
    insecure-skip-tls-verify: true
users:
- name: local
  user:
    token: ${ safeRancher }
contexts:
- name: local
  context:
    cluster: local
    user: local
current-context: local
EOF
chown -R node:node $WS/.kube && chmod 600 $WS/.kube/config` : 'true',
    'echo ENV-OK',
  ].join('\n');
}

/** The one repository whose checkout gets a fork as origin; every other one keeps the repository itself. */
const FORKED_REPO = 'rancher/dashboard';
const REPO_SLUG = /^[\w.-]+\/[\w.-]+$/;

/** `owner/name` of a remote URL on GitHub - https, with or without credentials, or ssh - and '' for anything else. */
export function githubRepo(url) {
  const m = /^(?:https?:\/\/(?:[^@/\s]+@)?|ssh:\/\/git@|git@)github\.com[:/]+([\w.-]+\/[\w.-]+?)(?:\.git)?\/*$/i.exec(String(url || '').trim());

  return m ? m[1] : '';
}

/**
 * Which repository a checkout is of, from its two remotes: origin, unless upstream is the same
 * name under another owner - the layout checkoutScript makes for rancher/dashboard, with the fork
 * as origin. An `upstream` of another name is not the repository: the checkout script added
 * rancher/dashboard as upstream to every checkout until it learned otherwise, so a
 * rancher/security-ui-exts tree can still carry one. '' when there is no origin on GitHub to read.
 */
export function checkoutRepo(origin, upstream) {
  const name = (slug) => String(slug || '').split('/')[1]?.toLowerCase() || '';

  if (upstream && origin && name(upstream) === name(origin)) {
    return upstream;
  }

  return origin || '';
}

/** checkoutRepo, read off a checkout's `.git/config` text: what dev-api has for a tree whose Installation is gone. */
export function repoFromGitConfig(text) {
  const urls = {};
  let remote = '';

  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    const section = /^\[\s*([\w.-]+)(?:\s+"([^"]*)")?\s*\]/.exec(line);

    if (section) {
      remote = section[1].toLowerCase() === 'remote' ? section[2] || '' : '';
      continue;
    }
    const url = remote ? /^url\s*=\s*(\S+)/i.exec(line) : null;

    if (url && !(remote in urls)) {
      urls[remote] = githubRepo(url[1]);
    }
  }

  return checkoutRepo(urls.origin || '', urls.upstream || '');
}

/**
 * The checkout the way the harness's init.sh left it - the fork as origin and rancher/dashboard
 * as upstream, for a rancher/dashboard workspace - the identity, the credential helper, the
 * harness's files kept out of the tree, and the PR checked out when the workspace is for one.
 * Prints CHECKOUT-OK, NO-CHECKOUT while there is no clone yet, and CHECKOUT-PENDING while a
 * clone or a PR fetch has not landed.
 *
 * `upstream` is the repository the workspace is for, whichever that is, because the PR is fetched
 * from it. It used to be rancher/dashboard for every workspace, so a review of
 * rancher/longhorn-ui-extension#18 fetched rancher/dashboard's pull/18 - "More no dapper", from
 * 2019 - and one of rancher/security-ui-exts#857 fetched nothing (rancher/dashboard#857 is an
 * issue) and sat on main for good, CHECKOUT-PENDING on every load. `repo` is the Installation's
 * when the caller has it; without it, the repository is read off the clone's own remotes, which
 * the pod made from the same value (checkoutRepo). An `upstream` naming another repository is
 * pointed at this one, which is what mends a checkout the old script set up.
 */
/** Where a workspace made for a branch keeps it, and the repository it is in (dev-api wsMakeInstallation). */
export const BRANCH_ANNOTATION = 'dev.rancher.io/branch';
export const BRANCH_REPO_ANNOTATION = 'dev.rancher.io/branch-repo';

export function checkoutScript({
  name = '', email = '', fork = '', github = '', pr = 0, repo = '', annotations = null, branch = annotations?.[BRANCH_ANNOTATION] || '', branchRepo = annotations?.[BRANCH_REPO_ANNOTATION] || '',
}) {
  const asked = REPO_SLUG.test(String(repo || '').trim()) ? String(repo).trim() : '';
  // A workspace made for a branch (the person's own pull request, 2026-12-01; its Installation's annotations, as
  // dev-api made it): that branch, tracking the remote that holds it - branchRepo's, the fork as origin else
  // upstream - so a push updates the pull request. Names as setupRequest let them through, and quoted.
  const onBranch = !pr && /^[A-Za-z0-9._/-]{1,200}$/.test(String(branch)) ? String(branch) : '';
  const branchFrom = REPO_SLUG.test(String(branchRepo || '').trim()) ? String(branchRepo).trim().toLowerCase() : '';

  return [
    `cd $WS/dashboard 2>/dev/null || { echo NO-CHECKOUT; exit 0; }`,
    name ? `git config user.name ${ JSON.stringify(name) }` : 'true',
    email ? `git config user.email ${ JSON.stringify(email) }` : 'true',
    github ? 'git config credential.helper "store --file=$WS/.git-credentials"' : 'true',
    // githubRepo and checkoutRepo, in the shell. The URL as configured, not as `get-url` rewrites it.
    `slug() { git config --get "remote.$1.url" 2>/dev/null | sed -n -E -e 's#^(https?://([^@/]+@)?|ssh://git@|git@)github\\.com[:/]+##p' | sed -E -e 's#/+$##' -e 's#\\.git$##' | grep -E '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' || true; }`,
    `lower() { printf '%s' "$1" | tr 'A-Z' 'a-z'; }`,
    `REPO='${ asked }'`,
    'if [ -z "$REPO" ]; then O=$(slug origin); U=$(slug upstream); if [ -n "$U" ] && [ -n "$O" ] && [ "$(lower "${U#*/}")" = "$(lower "${O#*/}")" ]; then REPO=$U; else REPO=$O; fi; fi',
    // Nothing on GitHub to read yet - the App has run git init and not added origin - is left as
    // it is: no repository is guessed at, and the PR fetch below waits for the next run.
    'if [ -n "$REPO" ]; then',
    // The fork is the GitHub login's, so with no login there is no fork, and origin stays the repository itself.
    fork ? `  if [ "$(lower "$REPO")" = ${ FORKED_REPO } ] && [ "$(lower "$(slug origin)")" = ${ FORKED_REPO } ]; then git remote rename origin upstream; git remote add origin https://github.com/${ fork }/dashboard.git; fi` : '  true',
    '  if [ "$(lower "$(slug upstream)")" != "$(lower "$REPO")" ]; then git remote set-url upstream "https://github.com/$REPO.git" 2>/dev/null || git remote add upstream "https://github.com/$REPO.git"; fi',
    'fi',
    'mkdir -p .git/info',
    "for P in '.mcp.json' '.claude/' '.vscode/' '.install-done' '.claude.json' 'vue.config.orig.js'; do grep -qxF \"$P\" .git/info/exclude 2>/dev/null || echo \"$P\" >> .git/info/exclude; done",
    // An earlier version marked the checkout's vue.config.js skip-worktree; undone.
    'git update-index --no-skip-worktree vue.config.js 2>/dev/null || true',
    'git checkout -- vue.config.js 2>/dev/null || true',
    // The first checkout, when the pod's own clone (TREE_GITHUB_CHECKOUT) has not made one: a private repository's,
    // which that loop cannot fetch, since external-services-api answers git only to a command with a proof, and
    // dev-api runs this under setup's (R1). A tree with a HEAD is left as it is.
    'if [ -n "$REPO" ] && ! git rev-parse -q --verify HEAD >/dev/null 2>&1; then D=$(git ls-remote --symref upstream HEAD 2>/dev/null | sed -n "s@^ref: refs/heads/\\(.*\\)[[:space:]]HEAD@\\1@p"); [ -z "$D" ] || { git fetch -q --depth 1 upstream "$D" && git checkout -q -f -B "$D" FETCH_HEAD; } || true; fi',
    // The PR's head, once, and only onto a clean default branch: a workspace somebody has
    // already worked in is theirs.
    pr ? `if [ ! -f $WS/.pr-checkout ] && [ -z "$(git status --porcelain --untracked-files=no)" ] && git rev-parse --abbrev-ref HEAD | grep -qE '^(master|main)$'; then git fetch --depth 200 upstream pull/${ pr }/head:pr-${ pr } && git checkout pr-${ pr } && echo ${ pr } > $WS/.pr-checkout; fi` : 'true',
    // The branch's own, once, and only onto a clean default branch, as the PR's is. Only when there is one: a
    // workspace with none is provisioned byte for byte as before.
    ...(onBranch ? [`B='${ onBranch }'; if [ ! -f $WS/.branch-checkout ] && [ -z "$(git status --porcelain --untracked-files=no)" ] && git rev-parse --abbrev-ref HEAD | grep -qE '^(master|main)$'; then R=origin; [ -n '${ branchFrom }' ] && [ "$(lower "$(slug origin)")" != '${ branchFrom }' ] && [ "$(lower "$(slug upstream)")" = '${ branchFrom }' ] && R=upstream; git fetch --depth 200 "$R" "+refs/heads/$B:refs/remotes/$R/$B" && git checkout -B "$B" --track "$R/$B" && echo "$B" > $WS/.branch-checkout; fi`] : []),
    '[ -d $WS/node_modules/playwright-core ] || (cd $WS && npm install --no-save --silent playwright-core >/dev/null 2>&1 || echo "playwright-core install failed")',
    'git rev-parse -q --verify HEAD >/dev/null 2>&1 || echo CHECKOUT-PENDING',
    pr ? `[ -f $WS/.pr-checkout ] || ! git rev-parse --abbrev-ref HEAD 2>/dev/null | grep -qE '^(master|main)$' || echo CHECKOUT-PENDING` : 'true',
    ...(onBranch ? [`[ -f $WS/.branch-checkout ] || ! git rev-parse --abbrev-ref HEAD 2>/dev/null | grep -qE '^(master|main)$' || echo CHECKOUT-PENDING`] : []),
    'echo CHECKOUT-OK',
  ].join('\n');
}
