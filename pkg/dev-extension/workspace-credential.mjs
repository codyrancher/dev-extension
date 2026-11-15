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
// A module of its own, beside workspace-provision.mjs rather than in it, because the page bundles
// that one (workspace-tools.ts imports it) and the helper is a Node program whose `import('node:fs')`
// webpack cannot resolve. dev-api is the only thing that provisions a workspace and the only importer
// of this; scripts/gen-dev-api.mjs inlines it, so its top-level names start with `credential` or
// `CREDENTIAL_`, or say what they are (ghWrapperSource).
import { BIN, SHARED_TOOLS, GH_VERSION } from './workspace-provision.mjs';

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
 *
 * Resolves to the exit code. Nothing it is given is written anywhere, and nothing outlives the
 * process: git's `store` and `erase` are read and ignored, and every connection is closed when its
 * answer is in (`agent: false`), so a kept-alive socket does not hold git up for seconds.
 */
export async function credentialHelperMain(service, apiserver, saDir) {
  const fs = await import('node:fs');
  const http = await import('node:http');
  const https = await import('node:https');
  const action = process.argv[2] || '';
  const say = (line) => process.stderr.write(`git-credential-dev: ${ line }\n`);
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
  // git's protocol: an action a helper does not know is ignored.
  if (!['get', 'token', 'whoami'].includes(action)) {
    return 0;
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
  try {
    const answer = await call(`${ base }/api/v1/namespaces/${ encodeURIComponent(namespace) }/serviceaccounts/${ encodeURIComponent(account) }/token`, {
      method:  'POST',
      headers: { authorization: `Bearer ${ own }`, 'content-type': 'application/json' },
      payload: JSON.stringify({ apiVersion: 'authentication.k8s.io/v1', kind: 'TokenRequest', spec: { audiences: ['external-services-api'], expirationSeconds: 600 } }),
      ca,
    });

    try {
      minted = answer.status < 300 ? String(JSON.parse(answer.text)?.status?.token || '') : '';
    } catch { /* said below */ }
    if (!minted) {
      say(`the apiserver would not mint a token for ${ namespace }/${ account } (${ answer.status }).`);

      return 1;
    }
  } catch (e) {
    say(`the apiserver could not be asked for a token: ${ e.message }`);

    return 1;
  }

  const [method, path] = { get: ['POST', '/credentials/git'], token: ['GET', '/credentials/gh'], whoami: ['GET', '/credentials/whoami'] }[action];

  for (let tries = 1; ; tries++) {
    let answer;

    try {
      answer = await call(`${ service }${ path }`, { method, headers: { authorization: `Bearer ${ minted }`, ...(body ? { 'content-type': 'text/plain' } : {}) }, payload: body });
    } catch (e) {
      answer = {
        status: 0, version: 0, text: '', error: e.message,
      };
    }
    if (answer.status === 200) {
      process.stdout.write(answer.text);

      return 0;
    }
    // A rollout's window - the service restarting, or not yet allowed to read the Installation -
    // is seconds long, so it is waited out twice before it is reported.
    if ([0, 502, 503].includes(answer.status) && tries < 3) {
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
 * service and `sa` at fakes.
 */
export function credentialHelperSource({ service, apiserver = '', sa = CREDENTIAL_SA_DIR }) {
  return [
    '#!/usr/bin/env node',
    '// git-credential-dev: this workspace\'s GitHub credentials, asked of external-services-api each',
    '// time git or gh needs them. Written by workspace provisioning (the dev extension\'s',
    '// workspace-credential.mjs, credentialHelperMain), which writes it again on every run, so an edit',
    '// here does not last. Nothing it is given is written anywhere.',
    '//',
    '//   git-credential-dev get|store|erase   git\'s credential-helper protocol (git runs it)',
    '//   git-credential-dev token             the token and a newline, as `gh auth token` prints it',
    '//   git-credential-dev whoami            who the service takes this workspace for; no token',
    `(${ String(credentialHelperMain) })(${ JSON.stringify(service) }, ${ JSON.stringify(apiserver) }, ${ JSON.stringify(sa) })`,
    '  .then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(`git-credential-dev: ${ e?.message || e }\\n`); process.exitCode = 1; });',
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
 */
export function credentialScript({ service, gh = `${ SHARED_TOOLS }/gh-${ GH_VERSION }`, apiserver = '', sa = CREDENTIAL_SA_DIR }) {
  const helper = `${ BIN }/${ CREDENTIAL_HELPER_NAME }`;

  return [
    'set -e',
    'umask 022',
    `mkdir -p ${ BIN } $WS/.home/.local/bin`,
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
