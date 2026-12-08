// GitHub credentials on demand for a workspace's git and gh (step B3 of the data-model refactor):
// the helper, the gh wrapper, the script that lays them out, and which workspaces get them.
//
// A workspace made since B3 holds no GitHub token: not in .env, not in `.git-credentials`, not in
// gh's hosts.yml. Its git has a credential helper and its gh a wrapper, both in its `bin/`, and both
// ask external-services-api for the token each time they need it (ext-api/credential-service.mjs).
//
// Where they run is the workspace's own pod: every command a conversation runs is tunnelled there
// by `bin/dev-shell`, as the pane's user. So the pod's own ServiceAccount (`dev-workspace` in
// `dev-<name>`, which every workspace App gives it) is what proves which workspace is asking: the
// helper mints a token for the service's audience from the one the pod already carries - the
// `edit` role the App binds to that account includes creating its tokens - and the service reviews
// it, reads the workspace's Installation for its owner, and answers with that person's token. No
// pod template changes for it, so no workspace pod rolls.
//
// Which workspaces get it is decided once, when the workspace is made: dev-api labels the
// Installation (CREDENTIAL_HELPER_LABEL). A workspace without the label is provisioned as it was
// before B3, token and all (workspace-provision.mjs), until a later step contracts it.
//
// Multi-user P1.6 gives the same program two more actions, for the person's Rancher token, and lays it
// out in every tree as `bin/rancher-credential-dev` (RANCHER_HELPER_NAME): .env evaluates
// `rancher-env` and .kube/config runs `rancher-exec` as kubectl's credential, so no tree holds the
// token. external-services-api refuses those requests until the proof a command must carry is
// designed (ext-api/credential-service.mjs, credRancherProofPending); until then the two actions
// answer nothing and a tree still on its old .env keeps working.
//
// A module of its own, beside workspace-provision.mjs rather than in it, because the page bundles
// that one (workspace-tools.ts imports it) and the helper is a Node program whose `import('node:fs')`
// webpack cannot resolve. dev-api is the only thing that provisions a workspace and the only importer
// of this; scripts/gen-dev-api.mjs inlines it, so its top-level names start with `credential` or
// `CREDENTIAL_`, or say what they are (ghWrapperSource).
import {
  BIN, SHARED_TOOLS, GH_VERSION, RANCHER_HELPER_NAME, workspaceTree,
} from './workspace-provision.mjs';

/** On a workspace's Installation, written when dev-api makes it: its git and gh get the token on demand. */
export const CREDENTIAL_HELPER_LABEL = 'dev.rancher.io/git-credentials';
export const CREDENTIAL_HELPER_VALUE = 'helper';
/** The helper's name in `bin/`: git runs `git-credential-<name>` for a helper configured as a bare name, and this is that shape. */
export const CREDENTIAL_HELPER_NAME = 'git-credential-dev';
/** Where the pod's own ServiceAccount token is, and the namespace and CA beside it. */
const CREDENTIAL_SA_DIR = '/var/run/secrets/kubernetes.io/serviceaccount';

/**
 * Whether a workspace is provisioned with the helper rather than a token.
 *
 * `labels` are its Installation's (null when it could not be read), `hasHelper` whether its tree has
 * `bin/git-credential-dev` already, `hasEnv` whether it has a `.env` at all. Once a workspace has the
 * helper it keeps it, whatever its labels say later. One whose Installation could not be read and
 * that has neither file has never been provisioned, so it may be one made since B3: rather than
 * guess, and write a token into a workspace that should never hold one, this throws, and the setup
 * asks again.
 */
export function credentialHelperWanted({ labels, hasHelper = false, hasEnv = false }) {
  if (hasHelper || labels?.[CREDENTIAL_HELPER_LABEL] === CREDENTIAL_HELPER_VALUE) {
    return true;
  }
  if (labels || hasEnv) {
    return false;
  }
  throw Object.assign(new Error('The workspace\'s Installation could not be read, so how it gets GitHub credentials is not known yet; trying again.'), { status: 503 });
}

/**
 * The helper itself. A function so that it is code here - read, linted, and run by the tests - and
 * text in a workspace: credentialHelperSource writes `(<this function>)(service, apiserver, sa)` into
 * `bin/git-credential-dev`. So it is self-contained, using nothing from this module, and it imports
 * with `import()`, which works whether node runs the file as CommonJS or as a module (an extensionless
 * file can be either, depending on the nearest package.json). dev-api is what writes it, running this
 * module untranspiled; a page's transpiled copy of it would not run on its own and is never written.
 *
 *   git-credential-dev get|store|erase   git's credential-helper protocol, on stdin and stdout
 *   git-credential-dev token             the token and a newline, as `gh auth token` prints it
 *   git-credential-dev whoami            who the service takes this workspace for, and no token
 *   rancher-credential-dev rancher-exec  the person's Rancher token as kubectl's ExecCredential
 *   rancher-credential-dev rancher-env   the same as `export RANCHER_TOKEN=...`, for .env
 *
 * Resolves to the exit code. Nothing GitHub's is written anywhere, and nothing of it outlives the
 * process: git's `store` and `erase` are read and ignored, and every connection is closed when its
 * answer is in (`agent: false`), so a kept-alive socket does not hold git up for seconds. The Rancher
 * token is held for ten minutes in /dev/shm, the pod's own memory, mode 0600 and this user's alone,
 * because .env asks for it on every command and kubectl on every call; never on the shared disk.
 */
export async function credentialHelperMain(service, apiserver, saDir, shm = '/dev/shm') {
  const fs = await import('node:fs');
  const http = await import('node:http');
  const https = await import('node:https');
  const action = process.argv[2] || '';
  const say = (line) => process.stderr.write(`${ action.startsWith('rancher-') ? 'rancher-credential-dev' : 'git-credential-dev' }: ${ line }\n`);
  const stdin = () => new Promise((resolve) => {
    const chunks = [];

    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(''));
  });

  // Nothing is kept, so there is nothing to keep or forget.
  if (action === 'store' || action === 'erase') {
    await stdin();

    return 0;
  }
  const rancher = action === 'rancher-exec' || action === 'rancher-env';

  // git's protocol: an action a helper does not know is ignored.
  if (!['get', 'token', 'whoami'].includes(action) && !rancher) {
    return 0;
  }
  // .env runs `rancher-env` before every command, so it asks once and does not wait out a service that
  // is down: the command goes on without RANCHER_TOKEN. Everything else asks three times.
  const patience = action === 'rancher-env' ? 1 : 3;
  const shape = /^[A-Za-z0-9_-]+:[A-Za-z0-9]+$/;
  const uid = process.getuid ? process.getuid() : 0;
  const cache = `${ shm }/.rancher-credential-${ uid }`;
  const give = (token, at) => {
    process.stdout.write(action === 'rancher-env'
      ? `export RANCHER_TOKEN=${ token }\n`
      : `${ JSON.stringify({ apiVersion: 'client.authentication.k8s.io/v1', kind: 'ExecCredential', status: { token, expirationTimestamp: new Date(at + 600_000).toISOString() } }) }\n`);

    return 0;
  };

  // The held token: only a plain file of this user's that nobody else can read, under ten minutes old.
  if (rancher) {
    try {
      const held = fs.lstatSync(cache);
      const age = Date.now() - held.mtimeMs;
      const token = held.isFile() && held.uid === uid && !(held.mode & 0o077) && age >= 0 && age < 600_000
        ? fs.readFileSync(cache, { encoding: 'utf8', flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW }).trim()
        : '';

      if (shape.test(token)) {
        return give(token, held.mtimeMs);
      }
    } catch { /* nothing held */ }
  }
  let body = '';

  if (action === 'get') {
    const fields = {};

    for (const line of (await stdin()).split('\n')) {
      const clean = line.replace(/\r$/, '');

      if (!clean) {
        break;
      }
      const at = clean.indexOf('=');

      if (at > 0 && !(clean.slice(0, at) in fields)) {
        fields[clean.slice(0, at)] = clean.slice(at + 1);
      }
    }
    // GitHub over https is the only thing the service answers. Anything else is left to git's next
    // helper, and no token is minted for it.
    if (fields.protocol !== 'https' || String(fields.host || '').toLowerCase() !== 'github.com') {
      return 0;
    }
    body = 'protocol=https\nhost=github.com\n';
  }

  function call(url, { method = 'GET', headers = {}, payload = '', ca } = {}) {
    return new Promise((resolve, reject) => {
      const target = new URL(url);
      const req = (target.protocol === 'https:' ? https : http).request(target, {
        method, agent: false, timeout: 20_000, ...(ca ? { ca } : {}), headers: { ...headers, ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}) },
      }, (res) => {
        const chunks = [];

        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, version: Number(res.headers['x-external-services-api']) || 0, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      });

      req.on('timeout', () => req.destroy(new Error('no answer within 20 s')));
      req.on('error', reject);
      req.end(payload || undefined);
    });
  }

  // Which workspace this is: the pod's own account, which the apiserver vouches for. Its name and
  // namespace are read off the token's claims, and the files beside it say the same for an older one.
  let own = '';

  try {
    own = fs.readFileSync(`${ saDir }/token`, 'utf8').trim();
  } catch { /* said below */ }
  if (!own) {
    say(`this pod has no ServiceAccount token at ${ saDir }/token, so it cannot say which workspace it is.`);

    return 1;
  }
  let namespace = '';
  let account = '';

  try {
    const claims = JSON.parse(Buffer.from(own.split('.')[1] || '', 'base64url').toString('utf8'))['kubernetes.io'] || {};

    namespace = String(claims.namespace || '');
    account = String(claims.serviceaccount?.name || '');
  } catch { /* the files below */ }
  if (!namespace) {
    try {
      namespace = fs.readFileSync(`${ saDir }/namespace`, 'utf8').trim();
    } catch { /* said below */ }
  }
  account = account || 'dev-workspace';
  let ca;

  try {
    ca = fs.readFileSync(`${ saDir }/ca.crt`);
  } catch {
    ca = undefined;
  }
  const host = process.env.KUBERNETES_SERVICE_HOST || 'kubernetes.default.svc';
  const base = apiserver || `https://${ host.includes(':') ? `[${ host }]` : host }:${ process.env.KUBERNETES_SERVICE_PORT || 443 }`;
  let minted = '';

  // A token for the service's audience alone, ten minutes long (the least the apiserver mints), used
  // for this one request: it is no use against the apiserver, and it is dropped with the process.
  //
  // A refusal or no answer is asked again twice, a second and then two apart, before it is said. A new
  // workspace's first clone runs this seconds after the Bundle that holds both the pod and the
  // RoleBinding letting its account mint was applied (dev-api lays the helper out before the pod
  // exists), and an authorizer that has not seen the binding yet answers 403 until it has; an apiserver
  // restarting answers nothing for as long.
  for (let tries = 1; ; tries++) {
    let answer;

    try {
      answer = await call(`${ base }/api/v1/namespaces/${ encodeURIComponent(namespace) }/serviceaccounts/${ encodeURIComponent(account) }/token`, {
        method:  'POST',
        headers: { authorization: `Bearer ${ own }`, 'content-type': 'application/json' },
        payload: JSON.stringify({ apiVersion: 'authentication.k8s.io/v1', kind: 'TokenRequest', spec: { audiences: ['external-services-api'], expirationSeconds: 600 } }),
        ca,
      });
    } catch (e) {
      answer = { status: 0, text: '', error: e.message };
    }
    try {
      minted = answer.status < 300 && answer.status > 0 ? String(JSON.parse(answer.text)?.status?.token || '') : '';
    } catch { /* said below */ }
    if (minted) {
      break;
    }
    if ([0, 403, 429, 500, 502, 503, 504].includes(answer.status) && tries < patience) {
      await new Promise((resolve) => setTimeout(resolve, tries * 1000));
      continue;
    }
    say(answer.status ? `the apiserver would not mint a token for ${ namespace }/${ account } (${ answer.status }).` : `the apiserver could not be asked for a token: ${ answer.error }`);

    return 1;
  }

  const [method, path] = rancher ? ['GET', '/credentials/rancher'] : { get: ['POST', '/credentials/git'], token: ['GET', '/credentials/gh'], whoami: ['GET', '/credentials/whoami'] }[action];

  for (let tries = 1; ; tries++) {
    let answer;

    try {
      answer = await call(`${ service }${ path }`, { method, headers: { authorization: `Bearer ${ minted }`, ...(body ? { 'content-type': 'text/plain' } : {}) }, payload: body });
    } catch (e) {
      answer = {
        status: 0, version: 0, text: '', error: e.message,
      };
    }
    if (answer.status === 200 && !rancher) {
      process.stdout.write(answer.text);

      return 0;
    }
    if (answer.status === 200) {
      const token = answer.text.trim();

      if (!shape.test(token)) {
        say('external-services-api answered something that is not a Rancher token.');

        return 1;
      }
      const temp = `${ cache }.${ process.pid }`;

      try {
        fs.writeFileSync(temp, token, { mode: 0o600, flag: 'wx' });
        fs.renameSync(temp, cache);
      } catch {
        // Not held: asked again next time.
        try {
          fs.rmSync(temp, { force: true });
        } catch { /* gone */ }
      }

      return give(token, Date.now());
    }
    // A rollout's window - the service restarting, or not yet allowed to read the Installation -
    // is seconds long, so it is waited out twice before it is reported.
    if ([0, 502, 503].includes(answer.status) && tries < patience) {
      await new Promise((resolve) => setTimeout(resolve, tries * 1000));
      continue;
    }
    let why = answer.error || '';

    try {
      why = why || String(JSON.parse(answer.text).error || '');
    } catch { /* not the service's JSON */ }
    if (answer.status === 404 && answer.version && answer.version < 3) {
      why = `it speaks version ${ answer.version }, and credentials are answered from version 3: the release that adds them has not reached it yet.`;
    }
    say(`external-services-api ${ answer.status ? `answered ${ answer.status }` : 'could not be reached' }: ${ why || 'it gave no reason.' }`);

    return 1;
  }
}

/**
 * `bin/git-credential-dev`, as text: credentialHelperMain with where to ask baked in. `apiserver` is
 * empty in a workspace, which means the pod's own (KUBERNETES_SERVICE_HOST); the tests point it, the
 * service and `sa` at fakes, and `shm`, where the Rancher token is held, at a directory of their own.
 * `rancher` writes the same program as the Rancher helper (multi-user P1.6), whose header says so.
 */
export function credentialHelperSource({
  service, apiserver = '', sa = CREDENTIAL_SA_DIR, rancher = false, shm = '/dev/shm',
}) {
  const head = rancher ? [
    `// ${ RANCHER_HELPER_NAME }: the Rancher token of this workspace's person, asked of external-services-api`,
    '// for kubectl (.kube/config runs it) and for RANCHER_TOKEN (.env evaluates it). Written by workspace',
    '// provisioning (the dev extension\'s workspace-credential.mjs, credentialHelperMain), which writes it',
    '// again on every run, so an edit here does not last. The token is held ten minutes in /dev/shm only.',
    '//',
    `//   ${ RANCHER_HELPER_NAME } rancher-exec   the token as kubectl's ExecCredential`,
    `//   ${ RANCHER_HELPER_NAME } rancher-env    the token as export RANCHER_TOKEN=...`,
  ] : [
    '// git-credential-dev: this workspace\'s GitHub credentials, asked of external-services-api each',
    '// time git or gh needs them. Written by workspace provisioning (the dev extension\'s',
    '// workspace-credential.mjs, credentialHelperMain), which writes it again on every run, so an edit',
    '// here does not last. Nothing it is given is written anywhere.',
    '//',
    '//   git-credential-dev get|store|erase   git\'s credential-helper protocol (git runs it)',
    '//   git-credential-dev token             the token and a newline, as `gh auth token` prints it',
    '//   git-credential-dev whoami            who the service takes this workspace for; no token',
  ];

  return [
    '#!/usr/bin/env node',
    ...head,
    `(${ String(credentialHelperMain) })(${ [service, apiserver, sa, ...(shm === '/dev/shm' ? [] : [shm])].map((arg) => JSON.stringify(arg)).join(', ') })`,
    `  .then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(\`${ rancher ? RANCHER_HELPER_NAME : 'git-credential-dev' }: \${ e?.message || e }\\n\`); process.exitCode = 1; });`,
    '',
  ].join('\n');
}

/**
 * `bin/gh`, as text: gh with the workspace's token in its environment for the one command it runs.
 * `gh` is the real binary - the node's shared copy of GH_VERSION - with the system's as fallbacks for
 * a pod whose shared copy is not there yet; never `gh` on the PATH, which is this wrapper.
 */
export function ghWrapperSource({ gh = `${ SHARED_TOOLS }/gh-${ GH_VERSION }` } = {}) {
  return [
    '#!/bin/sh',
    '# gh, given this workspace\'s GitHub token for the one command it runs. Written by workspace',
    '# provisioning (the dev extension\'s workspace-credential.mjs), which writes it again on every run.',
    '#',
    '# The token is asked of external-services-api through git-credential-dev beside this file, and put',
    '# in this gh\'s environment only: not in a file, and not in the shell that ran it. A token the caller',
    '# set already (GH_TOKEN, GITHUB_TOKEN) is left to gh, and so is a GitHub other than github.com.',
    'GH=',
    `for C in '${ gh }' /usr/bin/gh /usr/local/bin/gh; do`,
    '  if [ -x "$C" ]; then GH=$C; break; fi',
    'done',
    `[ -n "$GH" ] || { echo "gh: not installed in this workspace yet (provisioning puts it at ${ gh })" >&2; exit 127; }`,
    'if [ -z "$GH_TOKEN$GITHUB_TOKEN" ] && { [ -z "$GH_HOST" ] || [ "$GH_HOST" = github.com ]; }; then',
    '  GH_TOKEN=$("$(dirname "$(readlink -f "$0")")/git-credential-dev" token) || GH_TOKEN=',
    '  if [ -n "$GH_TOKEN" ]; then export GH_TOKEN; else unset GH_TOKEN; fi',
    'fi',
    'exec "$GH" "$@"',
    '',
  ].join('\n');
}

/**
 * The helper, the gh wrapper and git's configuration for github.com, laid out as the pane's user.
 * Run on every provisioning of a workspace that has the helper, after the tools. Prints CREDENTIAL-OK.
 *
 * As the pane's user rather than root: the files are in a tree that user owns, and root writing there
 * could be steered by a link that user planted. Each file goes to a new name of its own (mktemp) and
 * is moved over the old one, because `mv` replaces whatever is there - the link to the node's shared
 * gh that an older provisioning made, in particular - where writing through it would overwrite the
 * binary every workspace on the node runs.
 *
 * git's helpers for github.com are set to this one alone, in the workspace's own ~/.gitconfig (the
 * HOME every command here runs with), so any checkout under the workspace has it. The empty value
 * first clears any helper an earlier configuration named: after a fill git asks every helper to
 * `store` what it got, and a `store` helper would put the token on disk.
 *
 * The Rancher helper (multi-user P1.6) is laid out first and in every tree, the same way, before the
 * environment that evaluates it is written. `github: false` lays out that alone, for a tree that still
 * gets GitHub's token in its environment (credentialHelperWanted false): its git and gh are left as
 * they are.
 */
export function credentialScript({
  service, gh = `${ SHARED_TOOLS }/gh-${ GH_VERSION }`, apiserver = '', sa = CREDENTIAL_SA_DIR, github = true,
}) {
  const helper = `${ BIN }/${ CREDENTIAL_HELPER_NAME }`;
  const rancher = [
    `T=$(mktemp ${ BIN }/.${ RANCHER_HELPER_NAME }.XXXXXX)`,
    `cat > "$T" <<'DEV_RANCHER_HELPER_EOF'`,
    credentialHelperSource({
      service, apiserver, sa, rancher: true,
    }),
    'DEV_RANCHER_HELPER_EOF',
    `chmod 755 "$T" && mv -f "$T" ${ BIN }/${ RANCHER_HELPER_NAME }`,
  ];

  if (!github) {
    return ['set -e', 'umask 022', `mkdir -p ${ BIN }`, ...rancher, 'echo CREDENTIAL-OK'].join('\n');
  }

  return [
    'set -e',
    'umask 022',
    `mkdir -p ${ BIN } $WS/.home/.local/bin`,
    ...rancher,
    `T=$(mktemp ${ BIN }/.${ CREDENTIAL_HELPER_NAME }.XXXXXX)`,
    `cat > "$T" <<'DEV_CREDENTIAL_HELPER_EOF'`,
    credentialHelperSource({ service, apiserver, sa }),
    'DEV_CREDENTIAL_HELPER_EOF',
    `chmod 755 "$T" && mv -f "$T" ${ helper }`,
    `T=$(mktemp ${ BIN }/.gh.XXXXXX)`,
    `cat > "$T" <<'DEV_GH_WRAPPER_EOF'`,
    ghWrapperSource({ gh }),
    'DEV_GH_WRAPPER_EOF',
    `chmod 755 "$T" && mv -f "$T" ${ BIN }/gh`,
    `ln -sfn ${ BIN }/gh $WS/.home/.local/bin/gh`,
    `ln -sfn ${ helper } $WS/.home/.local/bin/${ CREDENTIAL_HELPER_NAME }`,
    'git config --global --unset-all credential.https://github.com.helper >/dev/null 2>&1 || true',
    'git config --global --add credential.https://github.com.helper \'\'',
    `git config --global --add credential.https://github.com.helper ${ helper }`,
    'echo CREDENTIAL-OK',
  ].join('\n');
}

// -- Before the pod: the helper for a new workspace's first clone (live dev, Phase 0b) -------------
//
// The workspace App's init clones any repository that is not rancher/dashboard itself, over https,
// before anything has prepared the pod; prepare lays the helper out only once the pod is Ready, and the
// pod is Ready only once the clone and the install are done. A public repository needs no credential,
// so nobody noticed: a private one (this extension's own repository) was refused, and the pod slept on an
// empty checkout that no later start clones again. Changing the App would re-render every workspace's
// Bundle and restart every workspace pod, so dev-api writes the two files the clone needs into the new
// tree itself, through its own mount of the workspaces disk, before the Installation exists: the helper,
// and the workspace's ~/.gitconfig naming it for github.com. The App's own `git ls-remote` and `git fetch`
// then ask for a token when GitHub asks for one, and only then; no token is written anywhere.

/** The pane's user in every workspace pod (`node` in node:24), who owns what is laid out for it. */
export const CREDENTIAL_TREE_UID = 1000;

/**
 * The workspace Apps whose pod clones as that user with its HOME at `<tree>/.home`, the tree being
 * `/workspaces/<name>`: the leased workspace and the all-in-one one before it (lte.ts, apps.ts). A
 * preview builds under another HOME, and a Rancher is not a checkout.
 */
export const CREDENTIAL_EARLY_APPS = ['lte-workspace', 'rancher-dev'];

/** Whether a workspace about to be made gets the helper before its pod: one of those Apps, labelled for the helper. */
export function credentialEarlyWanted({ app, labels }) {
  return CREDENTIAL_EARLY_APPS.includes(app) && labels?.[CREDENTIAL_HELPER_LABEL] === CREDENTIAL_HELPER_VALUE;
}

/** ~/.gitconfig as credentialScript's three `git config --global` calls leave a new one, byte for byte. */
export function credentialGitconfig(helper) {
  return `[credential "https://github.com"]\n\thelper = \n\thelper = ${ helper }\n`;
}

/**
 * The files, relative to the tree, with the mode and the text credentialScript leaves them with: the
 * helper as its heredoc writes it (the source and the line the heredoc ends with), and the config naming
 * the helper where the pod sees it (`tree`, `/workspaces/<name>`).
 */
export function credentialEarlyFiles({ tree, service }) {
  return [
    { path: `bin/${ CREDENTIAL_HELPER_NAME }`, mode: 0o755, text: `${ credentialHelperSource({ service }) }\n` },
    { path: '.home/.gitconfig', mode: 0o644, text: credentialGitconfig(`${ tree }/bin/${ CREDENTIAL_HELPER_NAME }`) },
  ];
}

/**
 * The files written into a tree that does not exist yet, under `root` (dev-api's mount of the disk the
 * pods see at /workspaces). Answers 'laid', or 'exists' and writes nothing when the tree is there
 * already: what is in it may be anyone's, and root writing into it could be steered by a link, so it is
 * left to prepare, which writes as the pane's user. Throws on any other failure, having removed what it
 * made.
 *
 * Everything is made by root inside a tree only root can enter until the last step, each file new
 * (`wx`), then given to the pane's user with prepare's modes, the tree last: no other workspace's user,
 * all of which share the disk, can put anything in the way while it is written.
 */
export async function credentialLayEarly({
  fs, path, root, workspace, service, tree = workspaceTree(workspace), uid = CREDENTIAL_TREE_UID, gid = CREDENTIAL_TREE_UID,
}) {
  const at = path.join(root, workspace);

  if (!workspace || workspace.startsWith('.') || path.dirname(at) !== path.normalize(root)) {
    throw new Error(`"${ workspace }" is not a workspace's tree`);
  }
  try {
    await fs.promises.mkdir(at, { mode: 0o700 });
  } catch (e) {
    if (e.code === 'EEXIST') {
      return 'exists';
    }
    throw e;
  }
  try {
    await fs.promises.chmod(at, 0o700);
    for (const dir of ['bin', '.home']) {
      await fs.promises.mkdir(path.join(at, dir), { mode: 0o700 });
    }
    for (const file of credentialEarlyFiles({ tree, service })) {
      const where = path.join(at, file.path);

      await fs.promises.writeFile(where, file.text, { flag: 'wx', mode: 0o600 });
      await fs.promises.chown(where, uid, gid);
      await fs.promises.chmod(where, file.mode);
    }
    for (const dir of ['bin', '.home', '']) {
      await fs.promises.chown(path.join(at, dir), uid, gid);
      await fs.promises.chmod(path.join(at, dir), 0o755);
    }
  } catch (e) {
    await fs.promises.rm(at, { recursive: true, force: true }).catch(() => {});
    throw e;
  }

  return 'laid';
}
