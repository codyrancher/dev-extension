// external-services-api's credential routes: what a workspace's git and gh are given (step B3).
//
// Before B3 a workspace's GitHub token was written into it - its `.env`, `.git-credentials` and gh's
// `hosts.yml` - by dev-api, from the per-person stores. A workspace made since B3 holds none of
// that: its git has a credential helper, and its gh a wrapper (`bin/git-credential-dev` and
// `bin/gh`, laid out by workspace-provision.mjs), which ask this service each time they need the
// token. This is the answering half.
//
// Who is asking is the workspace's own ServiceAccount (`dev-workspace` in `dev-<name>`), reviewed
// by caller-auth.mjs like any caller; the helper mints that token from the one its pod already
// carries, for this service's audience. Whose token it gets is read off the workspace's Installation
// - its `dev.rancher.io/owner`, written when the workspace was made - and read from that person's store
// alone (multi-user phase 2, S18): a workspace with no owner gets nobody's token. So
// a workspace is answered with its owner's token and no one else's, and nothing in the request can
// say otherwise: the namespace is the apiserver's word, the owner the Installation's.
//
// Multi-user phase 3 (P3.8, plan 2.8) answers the command's actor rather than the owner: the proof names the person who
// started the command, and the routes read that person's store once `mayRun` says they may run commands in the
// workspace now (its owner, in phase 3; phase 6 adds its members). A request with no proof, which `report` still
// answers, is the owner's as before.
//
// Multi-user P1.6 adds the Rancher token the same way (`/credentials/rancher`): a person's one workspace
// token, kept in their private namespace (`dev-u-<id>/workspace-token`, ../person-id.mjs), never in a
// tree. It is given only to a command that carries a proof that its person started it (spec 2.1 and
// S21), because anybody with a shell in the pod has the workspace's account. The proof is a session
// (../workspace-proof.mjs): dev-shell, the page or dev-api's setup step gets a ticket from dev-api,
// the pod's /seed/dev-proof trades it here (`/credentials/proofs/redeem`) for a session, and sends
// the session with every credential request it makes for its command. git, gh and whoami ask for the
// same proof (P1.6b): `report` answers without one and counts it, `enforce` refuses.
//
// These are the only routes that answer with a token, so they are kept apart from the rest:
// ext-http.mjs serves them to a workspace's account and to nothing else, writes them as plain text
// outside the guard every JSON answer goes through, and never logs them. What is counted here says
// which workspace asked, as whom and when - never what it was given.
//
// A factory, like the services beside it, so the tests run it against a fake Installation and fake
// stores. Inlined into server.mjs, so its top-level names start with `cred`/`CRED_`.
import { failure } from './github-service.mjs';
import { PERSON_ID_TOKEN_SHAPE } from '../person-id.mjs';
import {
  proofRedeem, proofReplayGuard, proofSessionCheck, proofVerify, PROOF_HEADER, PROOF_TICKET,
} from '../workspace-proof.mjs';

/** Project RoleTemplate names for collaborator vs viewer access (multi-user phase 6, F19.1). */
export const CRED_COLLABORATOR_ROLE = 'workbench-collaborator';
export const CRED_VIEWER_ROLE = 'workbench-viewer';
const CRED_ALLOWED_ROLES = new Set(['collaborator', CRED_COLLABORATOR_ROLE]);
const CRED_VIEWER_ROLES = new Set(['viewer', CRED_VIEWER_ROLE]);

/**
 * Whether a non-owner actor's resolved project role permits running commands and reading credentials (Phase 6, F19.1).
 * Only an active `workbench-collaborator` (or an admin with a non-empty reason) is allowed; `workbench-viewer`,
 * legacy stock roles, and removed members are always refused.
 */
export function credRoleAllowed(resolved) {
  const role = typeof resolved === 'string' ? resolved.trim() : String(resolved?.role || '').trim();
  const reason = typeof resolved === 'object' && resolved ? String(resolved.reason || '').trim() : '';

  if (CRED_ALLOWED_ROLES.has(role)) {
    return { allowed: true, role: 'collaborator' };
  }
  if (role === 'admin' && reason) {
    return { allowed: true, role: 'admin' };
  }
  if (CRED_VIEWER_ROLES.has(role)) {
    return { allowed: false, viewer: true };
  }

  return { allowed: false, viewer: false };
}

/** The paths, which ext-http.mjs routes a workspace's account to and nothing else. */
export const CRED_GIT_PATH = '/credentials/git';
export const CRED_GH_PATH = '/credentials/gh';
export const CRED_WHOAMI_PATH = '/credentials/whoami';
export const CRED_RANCHER_PATH = '/credentials/rancher';
/** Where /seed/dev-proof trades its command's ticket for a session (multi-user P1.6a). */
export const CRED_REDEEM_PATH = '/credentials/proofs/redeem';
/** A ticket is a few hundred bytes; anything longer is not one. */
export const CRED_TICKET_MAX = 4096;
/** What a reuse leaves at dev-api, which revokes nothing: said with it on /system/credentials. */
export const CRED_REUSE_DEV_API = 'dev-api still takes the session the first use was given; rotate the proof key (POST /system/proof-key/rotate) to end it there';
/** The routes a release Job's proof holds on (R1): its git, and whoami, which it logs. Never gh or rancher. */
export const CRED_RELEASE_ROUTES = ['git', 'whoami'];

/** Whether git, gh and whoami ask for the proof (P1.6b): `report` answers and counts, `enforce` refuses. */
export const CRED_GITHUB_PROOF_MODES = ['report', 'enforce'];

/**
 * The mode external-services-api runs in, from its environment (ext-api-install.mjs): an administrator's explicit
 * setting (`DEV_CRED_GITHUB_PROOF_SET`, from the pod template's annotation, which no page load rewrites) when it
 * is a mode, else the release's (`DEV_CRED_GITHUB_PROOF`), else `report`.
 */
export function credGithubProofMode(env = {}) {
  return [env.DEV_CRED_GITHUB_PROOF_SET, env.DEV_CRED_GITHUB_PROOF].find((mode) => CRED_GITHUB_PROOF_MODES.includes(mode)) || 'report';
}
/** The only host this service has a credential for. Anything else git asks about gets an empty answer. */
export const CRED_HOST = 'github.com';
/** What GitHub takes as the user name with a token when the token's own login is not known. */
export const CRED_ANY_USER = 'x-access-token';
/** git's request is a few short lines; anything longer is not one. */
export const CRED_INPUT_MAX = 64 * 1024;
/** How long a workspace's owner, read off its Installation, is believed when nothing rests on it changing. */
const CRED_PLACED_MS = 60_000;
/** And when a proof must name the owner now: a workspace handed to somebody else stops answering the old proofs. */
const CRED_OWNER_CHECK_MS = 5_000;
/** Workspaces whose proofless asks are counted apart, for /system/credentials. */
const CRED_NO_PROOF_MAX = 200;
/** Placements held at once: one per workspace, and there are tens. */
const CRED_PLACED_MAX = 512;
/** The label the owner is written under (LABEL_OWNER in config/constants.ts). */
const CRED_OWNER_LABEL = 'dev.rancher.io/owner';
/** An owner as a store's suffix: a DNS label, a little longer. The same shape ext-http.mjs believes from dev-api. */
const CRED_OWNER_RE = /^[a-z0-9]([a-z0-9.-]{0,250}[a-z0-9])?$/;

/**
 * git's credential request, `key=value` a line, to the blank line that ends it. Only the first value
 * of a key is kept; the array keys (`capability[]`, `wwwauth[]`) say nothing this service uses.
 */
export function credParse(text) {
  const fields = {};

  for (const line of String(text || '').split('\n')) {
    const clean = line.replace(/\r$/, '');

    if (!clean) {
      break;
    }
    const at = clean.indexOf('=');

    if (at > 0 && !(clean.slice(0, at) in fields)) {
      fields[clean.slice(0, at)] = clean.slice(at + 1);
    }
  }

  return fields;
}

/** Whether a request is for GitHub over https, the one thing this service answers. */
export function credIsGithub(fields) {
  return fields.protocol === 'https' && String(fields.host || '').toLowerCase() === CRED_HOST;
}

/**
 * @param {object} deps
 * @param {(workspace: string) => Promise<object|null>} deps.installation the workspace's Installation, null when there is none
 * @param {(owner: string) => Promise<string>} deps.token the GitHub token a call made for `owner` is made with ('' when none)
 * @param {(owner: string) => Promise<string>} deps.viewer that token's login, '' when GitHub would not say
 * @param {(owner: string) => Promise<string>} [deps.rancherToken] the Rancher token kept for `owner` ('' when none)
 * @param {() => ({current: Buffer, previous: Buffer|null}|null)} [deps.proofKeys] the proof key as mounted
 *   (workspace-proof.mjs, proofKeyParse); with none, no proof holds and no Rancher token is given
 * @param {object} [deps.crypto] node:crypto, for the proofs
 * @param {() => string} [deps.githubProof] CRED_GITHUB_PROOF_MODES: whether git, gh and whoami refuse a request with no proof
 * @param {(where: { workspace: string, owner: string }, person: string) => boolean|Promise<boolean>} [deps.mayRun] whether
 *   `person` may run commands in the workspace now. A workspace with no owner takes a proof naming nobody (S18).
 * @param {(where: { workspace: string, owner: string }, person: string) => string|{role:string,reason?:string}|null|Promise<any>} [deps.memberRole]
 *   live project membership role for a non-owner actor (Phase 6, F19.1): only `workbench-collaborator` (or admin with
 *   reason) is permitted; `workbench-viewer`, stock roles, and removed members are refused with 403.
 * @param {() => number} [deps.now]
 */
export function credentialService({
  installation, token, viewer, rancherToken = async() => '', proofKeys = () => null, crypto = null, githubProof = () => 'report',
  mayRun = null, memberRole = null, now = () => Date.now(),
}) {
  const placed = new Map();
  const guard = proofReplayGuard({ now });
  const counts = {
    git: 0, gh: 0, whoami: 0, rancher: 0, elsewhere: 0, refused: 0, redeemed: 0, proofReused: 0, noProof: 0, proofRefused: 0,
  };
  const noProofBy = new Map();
  let lastAnswer = null;
  let lastRefusal = null;
  let lastReuse = null;

  function refuse(e, workspace, route) {
    counts.refused++;
    lastRefusal = {
      workspace, route, status: e?.status || 500, reason: String(e?.message || e).slice(0, 300), at: new Date(now()).toISOString(),
    };

    return e;
  }

  /**
   * Which workspace this is, and whose: its Installation, read and checked. A workspace whose
   * Installation is gone, going, or names another namespace is refused; one the apiserver would not
   * let this service read is a 503, which the helper asks again after. Held a minute when it worked;
   * a refusal is not held, so a workspace whose Installation has just been made is answered at once.
   */
  async function place(workspace, { within = CRED_PLACED_MS } = {}) {
    const held = placed.get(workspace);

    if (held && now() - held.at < within) {
      return held.where;
    }
    let found;

    try {
      found = await installation(workspace);
    } catch (e) {
      throw failure(503, `The Installation of ${ workspace } could not be read (${ String(e?.message || e).slice(0, 160) }), so whose workspace it is is not known yet; ask again.`);
    }
    if (!found) {
      throw failure(403, `There is no workspace called ${ workspace }: its Installation is not there, so its account is given nothing.`);
    }
    if (found.metadata?.deletionTimestamp) {
      throw failure(403, `${ workspace } is being deleted, so its account is given nothing.`);
    }
    const namespace = String(found.spec?.namespace || '');

    if (namespace && namespace !== `dev-${ workspace }`) {
      throw failure(403, `The Installation called ${ workspace } is for the namespace ${ namespace }, not dev-${ workspace }.`);
    }
    const label = String(found.metadata?.labels?.[CRED_OWNER_LABEL] || '').trim();
    const where = { workspace, owner: CRED_OWNER_RE.test(label) ? label : '' };

    if (placed.size >= CRED_PLACED_MAX) {
      placed.delete(placed.keys().next().value);
    }
    placed.set(workspace, { at: now(), where });

    return where;
  }

  /** `actor`'s token, or a refusal that says why there is none. Never returned with anything around it but git's own lines. */
  async function tokenFor(actor) {
    if (!actor) {
      throw failure(404, 'This workspace has no owner, so it is given nobody\'s GitHub token.');
    }
    const value = String(await token(actor) || '');

    if (!value) {
      throw failure(404, `No GitHub token is saved for ${ actor }: they save one in Workbench's Settings. One saved before Workbench's update is read once they have opened Workbench.`);
    }
    // A token is one line of printable characters; one that is not would break git's format, and
    // could add a line of its own to it.
    if (!/^[\x21-\x7e]+$/.test(value)) {
      throw failure(500, 'The saved GitHub token is not one line of printable characters, so it is not passed on.');
    }

    return value;
  }

  /** The login to give git as the user name: the token's own, as `.git-credentials` had it, else what GitHub takes from anybody. */
  async function login(actor) {
    const name = String(await Promise.resolve().then(() => viewer(actor)).catch(() => '') || '');

    return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(name) ? name : CRED_ANY_USER;
  }

  /**
   * Enforce who may run commands and read credentials in `where` now (P3.8 + Phase 6 F19.1).
   * Non-owners must be an active `workbench-collaborator` (or admin with reason), never a viewer or removed member.
   */
  async function assertMayRun(where, person, what) {
    if (person === where.owner) {
      if (!mayRun || await mayRun(where, person)) {
        return;
      }
      throw failure(403, `That ${ what } names somebody who may not run commands in this workspace now.`);
    }
    if (!person) {
      throw failure(403, `That ${ what } names somebody who may not run commands in this workspace now.`);
    }
    if (memberRole) {
      const check = credRoleAllowed(await memberRole(where, person));

      if (check.allowed) {
        return;
      }
      if (check.viewer) {
        throw failure(403, 'A workspace viewer may not run commands or read credentials in this workspace.');
      }
      throw failure(403, `That ${ what } names somebody who may not run commands in this workspace now.`);
    }
    if (mayRun && await mayRun(where, person)) {
      return;
    }
    throw failure(403, `That ${ what } names somebody who may not run commands in this workspace now.`);
  }

  /**
   * Whose request it is: the person the proof names, once they may run commands in the workspace now (P3.8, F19.1),
   * or the owner for a request whose proof is absent in `report` mode. A release Job's proof holds on git and whoami
   * alone, from a pod of that Job (`pod`, the caller's token's; R1).
   */
  async function actorOf(where, headers, route, required, pod = '') {
    const claims = await proven(where, headers, route, required, pod);

    return { actor: claims ? String(claims.p || '') : where.owner, claims };
  }

  /** The proof's claims, checked against who may run commands in the workspace now; null when it does not hold. */
  async function proven(where, headers, route, required, pod = '') {
    if (!headers?.[PROOF_HEADER]) {
      counts.noProof++;
      const key = `${ where.workspace } ${ route }`;

      if (noProofBy.has(key) || noProofBy.size < CRED_NO_PROOF_MAX) {
        noProofBy.set(key, (noProofBy.get(key) || 0) + 1);
      }
    }
    let claims;

    try {
      claims = proofSessionCheck({
        crypto, keys: proofKeys(), headers, workspace: where.workspace, owner: where.owner, may: () => true, guard, now: now(), release: CRED_RELEASE_ROUTES.includes(route) ? { pod } : null,
      });
    } catch (e) {
      if (!e?.noProof) {
        counts.proofRefused++;
      }
      if (required) {
        throw e;
      }

      return null;
    }
    const actor = String(claims.p || '');

    try {
      await assertMayRun(where, actor, 'proof');
    } catch (e) {
      counts.proofRefused++;
      if (required || actor !== where.owner) {
        throw e;
      }

      return null;
    }

    return claims;
  }

  /** Whether git, gh and whoami refuse a request with no proof: in `enforce`, for every workspace (local and downstream). */
  function githubRequired() {
    return githubProof() === 'enforce';
  }

  /** Where a proof is asked, the owner is read again if it was read more than a few seconds ago. */
  function placeFor(workspace, headers, required) {
    return place(workspace, required || headers?.[PROOF_HEADER] ? { within: CRED_OWNER_CHECK_MS } : {});
  }

  function answered(route, where, actor) {
    counts[route]++;
    // The actor only where it is not the owner, which in phase 3 it never is.
    lastAnswer = {
      workspace: where.workspace, owner: where.owner, ...(actor !== where.owner ? { actor } : {}), route, at: new Date(now()).toISOString(),
    };
  }

  /**
   * POST /credentials/git: git's request in, git's answer out. A host other than github.com is
   * answered with nothing, which is git's "not mine": it tries its next helper, or asks.
   */
  async function git(workspace, input, { headers = {}, pod = '' } = {}) {
    const fields = credParse(input);

    try {
      if (!credIsGithub(fields)) {
        counts.elsewhere++;

        return '';
      }
      const where = await placeFor(workspace, headers, githubProof() === 'enforce');

      const { actor } = await actorOf(where, headers, 'git', githubRequired(), pod);
      const password = await tokenFor(actor);
      const username = await login(actor);

      answered('git', where, actor);

      return `protocol=https\nhost=${ CRED_HOST }\nusername=${ username }\npassword=${ password }\n`;
    } catch (e) {
      throw refuse(e, workspace, 'git');
    }
  }

  /** GET /credentials/gh: the token and a newline, as `gh auth token` prints it, for gh's GH_TOKEN. */
  async function gh(workspace, { headers = {} } = {}) {
    try {
      const where = await placeFor(workspace, headers, githubProof() === 'enforce');

      const { actor } = await actorOf(where, headers, 'gh', githubRequired());
      const value = await tokenFor(actor);

      answered('gh', where, actor);

      return `${ value }\n`;
    } catch (e) {
      throw refuse(e, workspace, 'gh');
    }
  }

  /**
   * GET /credentials/rancher: the Rancher token kept for the proof's person and a newline, for the
   * helper's kubectl credential and `rancher-credential-dev token`. Only theirs: a workspace with
   * no owner gets none, and nothing else is borrowed. The proof is required, and checked before anything
   * is read.
   */
  async function rancher(workspace, { headers = {} } = {}) {
    try {
      const where = await placeFor(workspace, headers, true);
      const { actor } = await actorOf(where, headers, 'rancher', true);

      if (!actor) {
        throw failure(404, `${ workspace } has no owner recorded, so it is given nobody's Rancher token.`);
      }
      const value = String(await rancherToken(actor) || '').trim();

      if (!value) {
        throw failure(404, `No Rancher token is kept for ${ actor } yet: one is kept when they next open a workspace from their own page.`);
      }
      if (!PERSON_ID_TOKEN_SHAPE.test(value)) {
        throw failure(500, 'The kept Rancher token is not one Rancher minted, so it is not passed on.');
      }
      answered('rancher', where, actor);

      return `${ value }\n`;
    } catch (e) {
      throw refuse(e, workspace, 'rancher');
    }
  }

  /** GET /credentials/whoami: who this service takes the caller for, and whose GitHub login it would be given. No token. */
  async function whoami(workspace, { headers = {}, pod = '' } = {}) {
    try {
      const where = await placeFor(workspace, headers, githubProof() === 'enforce');
      const { actor, claims } = await actorOf(where, headers, 'whoami', githubRequired(), pod);
      // Nobody's request (a workspace with no owner, and no proof): no store is read for it.
      const value = actor ? String(await token(actor) || '') : '';

      answered('whoami', where, actor);

      return {
        workspace: where.workspace, owner: where.owner, ...(actor !== where.owner ? { actor } : {}), login: value ? await login(actor) : '', hasToken: !!value, ...(claims ? { proof: claims.o } : {}),
      };
    } catch (e) {
      throw refuse(e, workspace, 'whoami');
    }
  }

  /**
   * POST /credentials/proofs/redeem: a ticket from dev-api in, its session out and a newline, for /seed/dev-proof
   * alone to hold. The workspace is the one the caller's account places to, and its owner is read now. A ticket used
   * twice is refused, and the session from its first use revoked; both are counted, and /system/health says so.
   */
  async function redeem(workspace, input) {
    try {
      const where = await place(workspace, { within: 0 });
      const ticket = String(input || '').trim();
      let made;

      try {
        const pre = proofVerify({
          crypto, keys: proofKeys(), proof: ticket, kind: PROOF_TICKET, workspace: where.workspace, owner: where.owner, may: () => true, now: now(),
        });

        await assertMayRun(where, String(pre.p || ''), 'ticket');
        made = proofRedeem({
          crypto, keys: proofKeys(), ticket, workspace: where.workspace, owner: where.owner, may: () => true, guard, now: now(),
        });
      } catch (e) {
        if (e?.reused) {
          counts.proofReused++;
          // Revoked here only: dev-api checks a session by its signature, and takes it until the key turns.
          lastReuse = {
            workspace: where.workspace, owner: where.owner, at: new Date(now()).toISOString(), devApi: CRED_REUSE_DEV_API,
          };
        }
        throw e;
      }
      counts.redeemed++;

      return `${ made.session }\n`;
    } catch (e) {
      throw refuse(e, workspace, 'redeem');
    }
  }

  /** What GET /system/credentials says: how many were answered and refused, and the last of each. Never a token. */
  function report() {
    return {
      answered: {
        git: counts.git, gh: counts.gh, whoami: counts.whoami, rancher: counts.rancher,
      },
      elsewhere:   counts.elsewhere,
      refused:     counts.refused,
      placed:      placed.size,
      lastAnswer,
      lastRefusal,
      githubProof: githubProof(),
      proofs:      {
        redeemed: counts.redeemed, reused: counts.proofReused, noProof: counts.noProof, refused: counts.proofRefused, noProofBy: Object.fromEntries(noProofBy), lastReuse, ...guard.report(),
      },
    };
  }

  return {
    place, git, gh, whoami, rancher, redeem, report,
  };
}
