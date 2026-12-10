// Multi-user P1.6's two migrations: no credential at rest in a workspace's tree (spec S6), for the trees made before it.
//
// - `rancher-tokens`: every tree's `.env` held its owner's Rancher token as RANCHER_TOKEN, and its `.kube/config` the
//   same as `token:`. Each person's newest token that still answers is kept in their private namespace
//   (person-namespace.mjs), and each tree is rewritten to hold none: .env loses its RANCHER_TOKEN line for a note
//   (workspace-provision.mjs, RANCHER_ENV_NOTE) and .kube/config runs the Rancher helper (rancherKubeconfig). Then
//   it is checked in its own pod, under the setup's proof. The other tokens are listed, never revoked: the person
//   removes them when they choose (M5).
// - `github-tokens`: the six workspaces made before step B3 still hold a GitHub token in `.env`, gh's `hosts.yml` and
//   `.git-credentials`. Each is labelled for the credential helper, prepared so the helper is laid out, checked through
//   the helper alone, and only then are the old copies emptied.
//
// Both follow M1 to M7: `plan` reads and writes nothing, and its report names each object by uid and each file by path,
// what it will become, and no secret (a token appears as its name, `token-abcde`, which is no secret, or as a hash);
// `apply` acts on one planned item and checks first that what it finds is what the plan saw; an item already done
// answers `already`; `restore` puts one item back. The runner (migrate-p1.mjs, P1.2) stores the report, pins it by its
// hash and calls these one item at a time, in the report's order.
//
// A tree is moved only once a command there can carry the proof (plan rev1, P1.6a): its `bin/dev-shell` mints tickets
// (it asks dev-api's `/proofs`), and its pod's /seed/dev-proof passes `--self-test`. Before that, a tree with no token
// would leave its person's commands with none; it is listed as waiting for the dev-shell change and left alone.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `migrateP1Tokens` or
// `MIGRATE_P1_TOKENS_`. Everything outside is handed in (`deps`, below), so the tests run it against a temporary disk.
import { personIdOf, personIdNamespace, PERSON_ID_TOKEN_SHAPE } from '../person-id.mjs';
import { personNamespaceTokenRead, personNamespaceTokenWrite } from './person-namespace.mjs';
import {
  rancherKubeconfig, workspaceTree, RANCHER_HELPER_NAME, RANCHER_ENV_NOTE,
} from '../workspace-provision.mjs';
import {
  credentialScript, CREDENTIAL_HELPER_LABEL, CREDENTIAL_HELPER_VALUE, CREDENTIAL_HELPER_NAME,
} from '../workspace-credential.mjs';
import { renderFingerprint } from './render-bundles.mjs';
import { renderAppTemplates } from '../render-core.mjs';

/**
 * @typedef {object} MigrateP1TokensDeps
 * @property {string} root dev-api's mount of the workspaces disk (WORKSPACES_ROOT)
 * @property {object} fs node:fs
 * @property {object} path node:path
 * @property {(path: string, init?: object) => Promise<object>} k8s the apiserver, throwing with `status`
 * @property {() => Promise<{items: object[]}>} instances the AppInstances
 * @property {() => Promise<{items: object[]}>} apps the Apps, for the render check
 * @property {() => Promise<{items: object[]}>} users Rancher's users, for an owner that is not a local principal
 * @property {(text: string) => string} hash sha256, hex
 * @property {(asked: {token: string, rancher: string, workspace: string}) => Promise<boolean>} works whether a Rancher
 *   token answers on that Rancher (`/v3/users?me=true`)
 * @property {(workspace: string, script: string, opts: {asNode: boolean, proof?: boolean}) => Promise<string>} inPod a
 *   script in the workspace's pod, its output; throws when no pod runs. `proof`: run under /seed/dev-proof with a setup
 *   ticket, as wsPrepare runs its token steps, so the helpers answer
 * @property {(workspace: string) => Promise<void>} prepare the workspace's preparation, forced (wsPrepare)
 * @property {{namespace: string, name: string}} reader external-services-api's ServiceAccount
 * @property {string} service external-services-api's address, for the helper
 * @property {() => string} [now]
 */

/** The workspaces made before step B3 that still hold a GitHub token (inventory-workloads.md, section 5). */
export const MIGRATE_P1_TOKENS_LEGACY = ['issue-18062', 'lte-e2e-experiment', 'lte-issue-19512', 'lte-issue-7468', 'lte-pr-19601', 'lte-pr-19726'];

const MIGRATE_P1_TOKENS_OWNER = 'dev.rancher.io/owner';
/** What a tree's dev-shell says when it mints tickets: the route it asks dev-api for one on. */
const MIGRATE_P1_TOKENS_MINTS = '/proofs';
/** Why a tree is left alone until its dev-shell and pod can carry a proof. */
const MIGRATE_P1_TOKENS_WAITS = 'waits for the dev-shell change: its bin/dev-shell mints no ticket yet, so its commands could carry no proof';
const MIGRATE_P1_TOKENS_GH_LINE = /^(?:export )?(?:GH_TOKEN|GITHUB_TOKEN)=.+$/m;

/** A file in a tree, never through a link (a tree is whatever last ran in it), or null. */
function migrateP1TokensRead(deps, workspace, file) {
  try {
    const at = deps.path.join(deps.root, workspace, file);

    return {
      text: deps.fs.readFileSync(at, { encoding: 'utf8', flag: deps.fs.constants.O_RDONLY | deps.fs.constants.O_NOFOLLOW }),
      at:   deps.fs.lstatSync(at).mtimeMs,
    };
  } catch {
    return null;
  }
}

/** What a tree holds of its Rancher token: in `.env`, in `.kube/config`, and whether each already asks the helper. */
function migrateP1TokensFound(deps, workspace) {
  const env = migrateP1TokensRead(deps, workspace, '.env');
  const kube = migrateP1TokensRead(deps, workspace, '.kube/config');
  const envToken = /^RANCHER_TOKEN=(\S+)$/m.exec(env?.text || '')?.[1] || '';
  const kubeToken = /^\s+token:\s*(\S+)\s*$/m.exec(kube?.text || '')?.[1] || '';

  return {
    env:     PERSON_ID_TOKEN_SHAPE.test(envToken) ? envToken : '',
    envAt:   env?.at || 0,
    rancher: /^RANCHER_URL=(\S+)$/m.exec(env?.text || '')?.[1] || '',
    kube:    PERSON_ID_TOKEN_SHAPE.test(kubeToken) ? kubeToken : '',
    server:  /^\s+server:\s*(\S+)\s*$/m.exec(kube?.text || '')?.[1] || '',
    asks:    new RegExp(`^\\s+command:\\s*\\S*${ RANCHER_HELPER_NAME }\\s*$`, 'm').test(kube?.text || ''),
  };
}

/** Whether a tree's dev-shell mints a ticket for its commands (read off the disk; the pod's half is checked at apply). */
function migrateP1TokensMints(deps, workspace) {
  return (migrateP1TokensRead(deps, workspace, 'bin/dev-shell')?.text || '').includes(MIGRATE_P1_TOKENS_MINTS);
}

/** Both halves of the precondition at apply: the tree's dev-shell, and /seed/dev-proof in its pod. '' when both hold. */
async function migrateP1TokensReady(deps, workspace) {
  if (!migrateP1TokensMints(deps, workspace)) {
    return MIGRATE_P1_TOKENS_WAITS;
  }
  let said;

  try {
    said = String(await deps.inPod(workspace, '[ -x /seed/dev-proof ] && /seed/dev-proof --self-test 2>&1', { asNode: true }));
  } catch (e) {
    return `its pod could not run the change (${ String(e?.message || e).slice(0, 160) }): start the workspace and apply again`;
  }

  return said.includes('DEV-PROOF-OK') ? '' : `waits for /seed/dev-proof in its pod (${ said.trim().slice(-120) || 'it is not there' })`;
}

/** The workspaces' trees on the disk: directories, not links, not the disk's own dot-folders. */
function migrateP1TokensTrees(deps) {
  try {
    return deps.fs.readdirSync(deps.root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort();
  } catch {
    return [];
  }
}

/** A token's name (`token-abcde`), which Rancher lists it by and the person revokes it by. Never its key. */
function migrateP1TokensName(token) {
  return String(token || '').split(':')[0];
}

function migrateP1TokensResult(item, state, why = '', more = {}) {
  return {
    id: item.id, state, ...(why ? { why } : {}), ...more,
  };
}

/**
 * A script, as the pane's user, that replaces .env's Rancher line - RANCHER_TOKEN, or the note that stands in its
 * place (RANCHER_ENV_NOTE) - with `line` (appended when there is none), keeping every other line, and writes
 * .kube/config whole. Each file goes to a new name and is moved over the old one, so a link planted at either is
 * replaced rather than written through.
 */
function migrateP1TokensRewrite(line, kubeconfig, marker) {
  return [
    'set -e',
    'umask 077',
    'E=$WS/.env',
    'if [ -f "$E" ] && [ ! -L "$E" ]; then',
    '  T=$(mktemp $WS/.env.XXXXXX)',
    `  awk -v L='${ line }' '/^RANCHER_TOKEN=/ || index($0, "${ RANCHER_ENV_NOTE.slice(0, 24) }") == 1 { if (!d) print L; d = 1; next } { print } END { if (!d) print L }' "$E" > "$T"`,
    '  chmod 600 "$T" && mv -f "$T" "$E"',
    'fi',
    'mkdir -p $WS/.kube',
    'T=$(mktemp $WS/.kube/.config.XXXXXX)',
    'cat > "$T" <<\'DEV_KUBECONFIG_EOF\'',
    `${ kubeconfig }DEV_KUBECONFIG_EOF`,
    'chmod 600 "$T" && mv -f "$T" $WS/.kube/config',
    `echo ${ marker }`,
  ].join('\n');
}

/**
 * The check, as the pane's user under the setup's proof, whose .env the wrapper has just sourced: .env holds no
 * token, the Rancher helper gives the person's and it answers, and kubectl, where the pod has it, authenticates
 * through .kube/config.
 */
export function migrateP1TokensVerifyScript() {
  return [
    'OK=1',
    'grep -q \'^RANCHER_TOKEN=\' $WS/.env && OK=',
    `T=$($WS/bin/${ RANCHER_HELPER_NAME } token 2>/dev/null)`,
    '[ -n "$T" ] || OK=',
    // The header from stdin, so the token is in no process's arguments.
    '[ -n "$OK" ] && [ "$(printf \'Authorization: Bearer %s\\n\' "$T" | curl -sk --max-time 10 -H @- -o /dev/null -w \'%{http_code}\' "$RANCHER_URL/v3/users?me=true")" = 200 ] || OK=',
    'if [ -n "$OK" ] && command -v kubectl >/dev/null 2>&1; then',
    '  KUBECONFIG=$WS/.kube/config kubectl auth whoami >/dev/null 2>&1 || KUBECONFIG=$WS/.kube/config kubectl get --raw /version >/dev/null 2>&1 || OK=',
    'fi',
    '[ -n "$OK" ] && echo VERIFY-OK || echo VERIFY-FAILED',
  ].join('\n');
}

// -- rancher-tokens ------------------------------------------------------------------------------

async function migrateP1TokensRancherPlan(deps) {
  const instances = new Map(((await deps.instances())?.items || []).map((i) => [i.metadata?.name, i]));
  let users = null;
  const owners = new Map();
  const trees = [];
  const left = [];
  const tokens = new Map();

  for (const workspace of migrateP1TokensTrees(deps)) {
    const found = migrateP1TokensFound(deps, workspace);

    if (!found.env && !found.kube) {
      continue;
    }
    const instance = instances.get(workspace);
    const owner = String(instance?.metadata?.labels?.[MIGRATE_P1_TOKENS_OWNER] || '');
    let userId = personIdOf(owner);

    if (!userId && owner) {
      users ||= await deps.users().catch(() => ({ items: [] }));
      userId = personIdOf(owner, users);
    }
    for (const token of new Set([found.env, found.kube].filter(Boolean))) {
      const name = migrateP1TokensName(token);
      const seen = tokens.get(name) || { name, owner, trees: [] };

      seen.trees.push(workspace);
      tokens.set(name, seen);
    }
    const why = !instance ? 'it has no Installation, so no pod runs there to rewrite and check it' : !owner ? 'its Installation names no owner, so there is no person to keep the token for' : !userId ? `its owner ${ owner } names no Rancher user` : '';

    if (why) {
      left.push({ workspace, why });
      continue;
    }
    const files = { env: deps.path.join(deps.root, workspace, '.env'), kube: deps.path.join(deps.root, workspace, '.kube', 'config') };
    const token = found.env || found.kube;
    const rancher = found.rancher || found.server.replace(/\/k8s\/clusters\/local\/?$/, '');
    const group = owners.get(owner) || {
      id: `secret:${ owner }`, kind: 'secret', owner, userId, namespace: personIdNamespace(userId), candidates: [],
    };

    group.candidates.push({
      workspace, name: migrateP1TokensName(token), hash: deps.hash(token), rancher, at: found.envAt,
    });
    owners.set(owner, group);
    // Its token is still a candidate for its person's Secret, which needs no proof; the tree itself waits.
    if (!migrateP1TokensMints(deps, workspace)) {
      left.push({ workspace, why: MIGRATE_P1_TOKENS_WAITS });
      continue;
    }
    trees.push({
      id:     `tree:${ workspace }`,
      kind:   'tree',
      workspace,
      uid:    instance.metadata?.uid || '',
      owner,
      userId,
      files,
      hashes: { env: found.env ? deps.hash(found.env) : '', kube: found.kube ? deps.hash(found.kube) : '' },
      server: found.server || (rancher ? `${ rancher }/k8s/clusters/local` : ''),
      will:   `${ files.env } loses its RANCHER_TOKEN line for a note, and ${ files.kube } runs ${ RANCHER_HELPER_NAME } instead of holding a token; then the helper and kubectl are checked in the pod under the setup's proof, and on failure ${ owner }'s kept token is written back.`,
    });
  }
  const secrets = [...owners.values()].map((group) => ({
    ...group,
    // Newest first: the token a person's most recent setup wrote is the likeliest still to answer.
    candidates: group.candidates.sort((a, b) => b.at - a.at || a.workspace.localeCompare(b.workspace)),
    will:       `The newest of these tokens that answers on its Rancher is kept in ${ group.namespace }/workspace-token, and compared by hash once written.`,
  }));

  return {
    items:  [...secrets, ...trees],
    counts: {
      trees: trees.length + left.length, owners: secrets.length, rewritten: trees.length, left: left.length, tokens: tokens.size,
    },
    notes: {
      left,
      // Every token found, by name: all but the one each person keeps are to be revoked by the person, later (M5).
      tokens: [...tokens.values()],
    },
  };
}

async function migrateP1TokensSecretApply(item, deps) {
  const held = await personNamespaceTokenRead({ k8s: deps.k8s, userId: item.userId });

  if (held && item.candidates.some((c) => c.hash === deps.hash(held.token))) {
    return migrateP1TokensResult(item, 'already', '', { kept: migrateP1TokensName(held.token) });
  }
  for (const candidate of item.candidates) {
    const found = migrateP1TokensFound(deps, candidate.workspace);
    const token = found.env || found.kube;

    // Only the token the plan saw in that tree (M2): one that has changed since is somebody's newer setup.
    if (!token || deps.hash(token) !== candidate.hash) {
      continue;
    }
    if (!await deps.works({ token, rancher: candidate.rancher, workspace: candidate.workspace }).catch(() => false)) {
      continue;
    }
    await personNamespaceTokenWrite({
      k8s: deps.k8s, userId: item.userId, owner: item.owner, token, rancher: candidate.rancher, reader: deps.reader, ...(deps.now ? { now: deps.now } : {}),
    });
    const back = await personNamespaceTokenRead({ k8s: deps.k8s, userId: item.userId });

    if (!back || deps.hash(back.token) !== candidate.hash) {
      return migrateP1TokensResult(item, 'failed', `the token read back from ${ item.namespace } is not the one written`);
    }

    return migrateP1TokensResult(item, 'applied', '', { kept: candidate.name, from: candidate.workspace });
  }

  return migrateP1TokensResult(item, 'failed', 'none of the planned tokens answers on its Rancher, or each has changed since the plan');
}

async function migrateP1TokensTreeRestore(item, deps) {
  const held = await personNamespaceTokenRead({ k8s: deps.k8s, userId: item.userId }).catch(() => null);

  if (!held) {
    return migrateP1TokensResult(item, 'failed', `${ item.owner }'s Secret holds no token to write back`);
  }
  const script = migrateP1TokensRewrite(`RANCHER_TOKEN=${ held.token }`, rancherKubeconfig({ server: item.server, token: held.token }), 'RESTORE-OK');
  const out = String(await deps.inPod(item.workspace, script, { asNode: true }).catch((e) => String(e?.message || e)));

  return out.includes('RESTORE-OK')
    ? migrateP1TokensResult(item, 'restored', `${ item.owner }'s kept token is written back into .env and .kube/config`)
    : migrateP1TokensResult(item, 'failed', `writing the token back failed: ${ out.trim().slice(-200) }`);
}

async function migrateP1TokensTreeApply(item, deps) {
  const found = migrateP1TokensFound(deps, item.workspace);

  if (!found.env && !found.kube && found.asks) {
    return migrateP1TokensResult(item, 'already');
  }
  if ((found.env && deps.hash(found.env) !== item.hashes.env) || (found.kube && deps.hash(found.kube) !== item.hashes.kube)) {
    return migrateP1TokensResult(item, 'skipped', 'its token has changed since the plan; plan again');
  }
  if (!item.server) {
    return migrateP1TokensResult(item, 'skipped', 'it records no Rancher address to write into .kube/config');
  }
  if (!await personNamespaceTokenRead({ k8s: deps.k8s, userId: item.userId })) {
    return migrateP1TokensResult(item, 'failed', `${ item.owner }'s Secret holds no token yet: its secret item goes first`);
  }
  const waits = await migrateP1TokensReady(deps, item.workspace);

  if (waits) {
    return migrateP1TokensResult(item, 'skipped', waits);
  }
  const tree = workspaceTree(item.workspace);
  const script = [
    credentialScript({ service: deps.service, github: false }),
    migrateP1TokensRewrite(RANCHER_ENV_NOTE, rancherKubeconfig({ server: item.server, exec: `${ tree }/bin/${ RANCHER_HELPER_NAME }` }), 'REWRITE-OK'),
  ].join('\n');
  let out;

  try {
    out = String(await deps.inPod(item.workspace, script, { asNode: true }));
  } catch (e) {
    return migrateP1TokensResult(item, 'skipped', `its pod could not run the change (${ String(e?.message || e).slice(0, 160) }): start the workspace and apply again`);
  }
  const checked = out.includes('REWRITE-OK') ? String(await deps.inPod(item.workspace, migrateP1TokensVerifyScript(), { asNode: true, proof: true }).catch((e) => String(e?.message || e))) : out;

  if (checked.includes('VERIFY-OK')) {
    return migrateP1TokensResult(item, 'applied');
  }
  const back = await migrateP1TokensTreeRestore(item, deps);

  return migrateP1TokensResult(item, 'failed', `${ out.includes('REWRITE-OK') ? 'kubectl did not authenticate through the helper' : `the rewrite failed: ${ out.trim().slice(-160) }` }; ${ back.state === 'restored' ? 'the token was written back' : back.why }`);
}

/** `rancher-tokens`: one Rancher token per person, kept in their private namespace; no tree holds one. */
export const MIGRATE_P1_TOKENS_RANCHER = {
  name:  'rancher-tokens',
  label: 'Each workspace signs in to Rancher with a token of its own',
  count: (report) => ({ workspaces: (report?.items || []).length }),
  title: 'Rancher tokens out of the workspaces\' trees',
  plan:  migrateP1TokensRancherPlan,
  apply: (item, deps) => (item.kind === 'secret' ? migrateP1TokensSecretApply(item, deps) : migrateP1TokensTreeApply(item, deps)),
  // A kept token is a copy: the trees' items put the tokens back, and the Secret stays for the release that reads it.
  restore: (item, deps) => (item.kind === 'secret' ? Promise.resolve(migrateP1TokensResult(item, 'nothing', 'the Secret is a copy and is kept')) : migrateP1TokensTreeRestore(item, deps)),
};

// -- github-tokens -------------------------------------------------------------------------------

/** What a legacy tree still holds of GitHub's token: lines, files and the checkout's `store` helper. No values. */
function migrateP1TokensGithubFound(deps, workspace) {
  const env = migrateP1TokensRead(deps, workspace, '.env')?.text || '';
  const hosts = migrateP1TokensRead(deps, workspace, '.home/.config/gh/hosts.yml')?.text || '';
  const stored = migrateP1TokensRead(deps, workspace, '.git-credentials')?.text || '';
  const git = migrateP1TokensRead(deps, workspace, 'dashboard/.git/config')?.text || '';

  return {
    envLines:       (env.match(new RegExp(MIGRATE_P1_TOKENS_GH_LINE.source, 'gm')) || []).length,
    hostsToken:     /oauth_token:\s*\S/.test(hosts),
    gitCredentials: stored.trim().length > 0,
    storeHelper:    /^\s*helper\s*=\s*store\b/m.test(git),
    helper:         deps.fs.existsSync(deps.path.join(deps.root, workspace, 'bin', CREDENTIAL_HELPER_NAME)),
  };
}

function migrateP1TokensGithubClean(found) {
  return found.helper && !found.envLines && !found.hostsToken && !found.gitCredentials && !found.storeHelper;
}

async function migrateP1TokensGithubPlan(deps) {
  const instances = new Map(((await deps.instances())?.items || []).map((i) => [i.metadata?.name, i]));
  const apps = new Map(((await deps.apps().catch(() => null))?.items || []).map((a) => [a.metadata?.name, a]));
  const items = [];
  const left = [];

  for (const workspace of MIGRATE_P1_TOKENS_LEGACY) {
    const instance = instances.get(workspace);

    if (!instance || !migrateP1TokensMints(deps, workspace)) {
      left.push({ workspace, why: instance ? MIGRATE_P1_TOKENS_WAITS : 'it has no Installation' });
      continue;
    }
    const labels = instance.metadata?.labels || {};
    const app = apps.get(instance.spec?.app);
    const relabelled = { ...instance, metadata: { ...instance.metadata, labels: { ...labels, [CREDENTIAL_HELPER_LABEL]: CREDENTIAL_HELPER_VALUE } } };
    // The label must not change what is rendered, or the Bundle is rewritten and the pod restarts mid-conversation.
    const renderSame = app ? renderFingerprint(app, instance) === renderFingerprint(app, relabelled) && JSON.stringify(renderAppTemplates(app, instance)) === JSON.stringify(renderAppTemplates(app, relabelled)) : null;
    const tree = deps.path.join(deps.root, workspace);

    items.push({
      id:       `github:${ workspace }`,
      kind:     'github',
      workspace,
      uid:      instance.metadata?.uid || '',
      owner:    String(labels[MIGRATE_P1_TOKENS_OWNER] || ''),
      labelled: labels[CREDENTIAL_HELPER_LABEL] === CREDENTIAL_HELPER_VALUE,
      renderSame,
      files:    {
        env: `${ tree }/.env`, hosts: `${ tree }/.home/.config/gh/hosts.yml`, gitCredentials: `${ tree }/.git-credentials`, gitConfig: `${ tree }/dashboard/.git/config`,
      },
      found: migrateP1TokensGithubFound(deps, workspace),
      will:  `AppInstance ${ workspace } is labelled ${ CREDENTIAL_HELPER_LABEL }=${ CREDENTIAL_HELPER_VALUE } and prepared, so the helper is laid out; once git and gh work through the helper alone, the GitHub lines of .env, oauth_token in hosts.yml, .git-credentials and the checkout's store helper are emptied.`,
    });
  }

  return {
    items,
    counts: {
      workspaces: items.length, left: left.length, holding: items.filter((i) => !migrateP1TokensGithubClean(i.found)).length, renderChanges: items.filter((i) => i.renderSame !== true).length,
    },
    notes: { left },
  };
}

/** The check, as the pane's user: the helper gives git a token, git reaches origin through the helper alone, and gh works with no hosts.yml. */
export function migrateP1TokensGithubVerifyScript() {
  const helper = `$WS/bin/${ CREDENTIAL_HELPER_NAME }`;

  return [
    `printf 'protocol=https\\nhost=github.com\\n\\n' | ${ helper } get 2>/dev/null | grep -q '^password=.' && echo FILL-OK`,
    `cd $WS/dashboard 2>/dev/null && GIT_TERMINAL_PROMPT=0 git -c credential.helper= -c credential.helper=${ helper } ls-remote --exit-code origin HEAD >/dev/null 2>&1 && echo GIT-OK`,
    'D=$(mktemp -d); GH_CONFIG_DIR=$D env -u GH_TOKEN -u GITHUB_TOKEN gh auth status >/dev/null 2>&1 && echo GH-OK; rm -rf "$D"',
    'true',
  ].join('\n');
}

/** The old copies emptied, as the pane's user: nothing deleted, each file kept and only its token taken out. */
export function migrateP1TokensGithubEmptyScript() {
  return [
    'set -e',
    'umask 077',
    'E=$WS/.env',
    'if [ -f "$E" ] && [ ! -L "$E" ]; then T=$(mktemp $WS/.env.XXXXXX); grep -vE \'^(export )?(GH_TOKEN|GITHUB_TOKEN)=\' "$E" > "$T" || true; chmod 600 "$T"; mv -f "$T" "$E"; fi',
    'Y=$WS/.home/.config/gh/hosts.yml',
    'if [ -f "$Y" ] && [ ! -L "$Y" ]; then T=$(mktemp "$Y.XXXXXX"); grep -v \'oauth_token\' "$Y" > "$T" || true; chmod 600 "$T"; mv -f "$T" "$Y"; fi',
    'C=$WS/.git-credentials',
    'if [ -f "$C" ] && [ ! -L "$C" ]; then : > "$C"; fi',
    // After a fill git asks every helper to `store` what it got: the checkout's own store helper would write it back.
    'if [ -d $WS/dashboard/.git ]; then git -C $WS/dashboard config --unset-all credential.helper \'^store\' 2>/dev/null || true; fi',
    'echo EMPTY-OK',
  ].join('\n');
}

async function migrateP1TokensLabel(deps, workspace, value) {
  await deps.k8s(`/apis/appsplus.io/v1alpha1/appinstances/${ encodeURIComponent(workspace) }`, { method: 'PATCH', body: JSON.stringify({ metadata: { labels: { [CREDENTIAL_HELPER_LABEL]: value } } }) });
}

async function migrateP1TokensGithubRestore(item, deps) {
  try {
    // The helper and the wrapper out, so the next preparation sees a tree from before B3 (credentialHelperWanted).
    const undone = String(await deps.inPod(item.workspace, [
      `rm -f $WS/bin/${ CREDENTIAL_HELPER_NAME } $WS/.home/.local/bin/${ CREDENTIAL_HELPER_NAME }`,
      '[ -L $WS/bin/gh ] || rm -f $WS/bin/gh',
      'git config --global --unset-all credential.https://github.com.helper >/dev/null 2>&1 || true',
      'echo UNDONE-OK',
    ].join('\n'), { asNode: true }));

    if (!undone.includes('UNDONE-OK')) {
      throw new Error(`taking the helper out failed: ${ undone.trim().slice(-160) }`);
    }
    await migrateP1TokensLabel(deps, item.workspace, null);
    await deps.prepare(item.workspace);
  } catch (e) {
    return migrateP1TokensResult(item, 'failed', `putting it back failed: ${ String(e?.message || e).slice(0, 200) }`);
  }

  return migrateP1TokensResult(item, 'restored', 'the label is off and the preparation wrote the token back as before B3');
}

async function migrateP1TokensGithubApply(item, deps) {
  if (item.renderSame !== true) {
    return migrateP1TokensResult(item, 'skipped', item.renderSame === false ? 'the label would change what is rendered, which restarts the pod' : 'its App could not be read, so the render was not checked');
  }
  const instance = await deps.k8s(`/apis/appsplus.io/v1alpha1/appinstances/${ encodeURIComponent(item.workspace) }`).catch(() => null);

  if (!instance || (item.uid && instance.metadata?.uid !== item.uid)) {
    return migrateP1TokensResult(item, 'skipped', 'its Installation is not the one the plan saw');
  }
  const labelled = instance.metadata?.labels?.[CREDENTIAL_HELPER_LABEL] === CREDENTIAL_HELPER_VALUE;

  if (labelled && migrateP1TokensGithubClean(migrateP1TokensGithubFound(deps, item.workspace))) {
    return migrateP1TokensResult(item, 'already');
  }
  const waits = await migrateP1TokensReady(deps, item.workspace);

  if (waits) {
    return migrateP1TokensResult(item, 'skipped', waits);
  }
  try {
    if (!labelled) {
      await migrateP1TokensLabel(deps, item.workspace, CREDENTIAL_HELPER_VALUE);
    }
    await deps.prepare(item.workspace);
  } catch (e) {
    const back = await migrateP1TokensGithubRestore(item, deps);

    return migrateP1TokensResult(item, 'failed', `preparing it with the helper failed (${ String(e?.message || e).slice(0, 160) }); ${ back.state === 'restored' ? 'it was put back' : back.why }`);
  }
  const checked = String(await deps.inPod(item.workspace, migrateP1TokensGithubVerifyScript(), { asNode: true, proof: true }).catch((e) => String(e?.message || e)));
  const missing = ['FILL-OK', 'GIT-OK', 'GH-OK'].filter((marker) => !checked.includes(marker));

  if (missing.length) {
    const back = await migrateP1TokensGithubRestore(item, deps);

    return migrateP1TokensResult(item, 'failed', `${ missing.join(', ').replace(/-OK/g, '') } did not work through the helper; ${ back.state === 'restored' ? 'it was put back' : back.why }`);
  }
  const emptied = String(await deps.inPod(item.workspace, migrateP1TokensGithubEmptyScript(), { asNode: true }).catch((e) => String(e?.message || e)));

  return emptied.includes('EMPTY-OK')
    ? migrateP1TokensResult(item, 'applied')
    : migrateP1TokensResult(item, 'failed', `the helper works, but emptying the old copies failed: ${ emptied.trim().slice(-200) }`);
}

/** `github-tokens`: the six workspaces from before step B3 moved to the credential helper. */
export const MIGRATE_P1_TOKENS_GITHUB = {
  name:    'github-tokens',
  label:   'The oldest workspaces stop keeping a GitHub token in their files',
  count:   (report) => ({ workspaces: (report?.items || []).length }),
  title:   'GitHub tokens out of the six oldest workspaces',
  plan:    migrateP1TokensGithubPlan,
  apply:   migrateP1TokensGithubApply,
  restore: migrateP1TokensGithubRestore,
};

/** Both, in the order they are applied, for the registry (migrate-p1.mjs). */
export const MIGRATE_P1_TOKENS = [MIGRATE_P1_TOKENS_RANCHER, MIGRATE_P1_TOKENS_GITHUB];
