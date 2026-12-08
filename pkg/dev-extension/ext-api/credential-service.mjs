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
// - its `dev.rancher.io/owner`, written when the workspace was made - and chosen by the same rule
// every other call uses (../secret-stores.mjs): that person's store, else the standing owner's. So
// a workspace is answered with its owner's token and no one else's, and nothing in the request can
// say otherwise: the namespace is the apiserver's word, the owner the Installation's.
//
// Multi-user P1.6 adds the Rancher token the same way (`/credentials/rancher`): a person's one workspace
// token, kept in their private namespace (`dev-u-<id>/workspace-token`, ../person-id.mjs), never in a
// tree. Unlike git's, it is given only to a command that carries a proof that its person started it
// (spec 2.1 and S21): the workspace's account alone is not enough, since anybody with a shell in the
// pod has that account. The proof is not designed yet, so the check that stands in for it refuses
// every request (credRancherProofPending) and no Rancher token leaves this service.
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

/** The paths, which ext-http.mjs routes a workspace's account to and nothing else. */
export const CRED_GIT_PATH = '/credentials/git';
export const CRED_GH_PATH = '/credentials/gh';
export const CRED_WHOAMI_PATH = '/credentials/whoami';
export const CRED_RANCHER_PATH = '/credentials/rancher';
/** The only host this service has a credential for. Anything else git asks about gets an empty answer. */
export const CRED_HOST = 'github.com';
/** What GitHub takes as the user name with a token when the token's own login is not known. */
export const CRED_ANY_USER = 'x-access-token';
/** git's request is a few short lines; anything longer is not one. */
export const CRED_INPUT_MAX = 64 * 1024;
/** How long a workspace's owner, read off its Installation, is believed: an owner never changes. */
const CRED_PLACED_MS = 60_000;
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
 * PENDING THE PROOF DESIGN (multi-user P1.6): the check a Rancher token request must pass besides its
 * workspace's account, which is to be a proof that the command asking was started by its person's own
 * agent, page terminal or Workbench's setup step. Until that proof exists this refuses everything, so
 * the account alone is never enough. Replace it, do not loosen it.
 */
export function credRancherProofPending() {
  throw failure(403, 'A Rancher token is given only to a command that proves its person started it, and that proof does not exist yet, so none is given.');
}

/**
 * @param {object} deps
 * @param {(workspace: string) => Promise<object|null>} deps.installation the workspace's Installation, null when there is none
 * @param {(owner: string) => Promise<string>} deps.token the GitHub token a call made for `owner` is made with ('' when none)
 * @param {(owner: string) => Promise<string>} deps.viewer that token's login, '' when GitHub would not say
 * @param {(owner: string) => Promise<string>} [deps.rancherToken] the Rancher token kept for `owner` ('' when none)
 * @param {(asked: {workspace: string, owner: string, headers: object}) => Promise<void>} [deps.proof] throws unless
 *   the request proves its command's person; credRancherProofPending, which refuses everything, until there is one
 * @param {() => number} [deps.now]
 */
export function credentialService({
  installation, token, viewer, rancherToken = async() => '', proof = credRancherProofPending, now = () => Date.now(),
}) {
  const placed = new Map();
  const counts = {
    git: 0, gh: 0, whoami: 0, rancher: 0, elsewhere: 0, refused: 0,
  };
  let lastAnswer = null;
  let lastRefusal = null;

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
  async function place(workspace) {
    const held = placed.get(workspace);

    if (held && now() - held.at < CRED_PLACED_MS) {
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

  /** The token, or a refusal that says why there is none. Never returned with anything around it but git's own lines. */
  async function tokenFor(where) {
    const value = String(await token(where.owner) || '');

    if (!value) {
      throw failure(404, `No GitHub token is saved for ${ where.owner || 'the owner of this workspace' }, nor for the standing owner: save one on the Settings page.`);
    }
    // A token is one line of printable characters; one that is not would break git's format, and
    // could add a line of its own to it.
    if (!/^[\x21-\x7e]+$/.test(value)) {
      throw failure(500, 'The saved GitHub token is not one line of printable characters, so it is not passed on.');
    }

    return value;
  }

  /** The login to give git as the user name: the token's own, as `.git-credentials` had it, else what GitHub takes from anybody. */
  async function login(where) {
    const name = String(await Promise.resolve().then(() => viewer(where.owner)).catch(() => '') || '');

    return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(name) ? name : CRED_ANY_USER;
  }

  function answered(route, where) {
    counts[route]++;
    lastAnswer = {
      workspace: where.workspace, owner: where.owner, route, at: new Date(now()).toISOString(),
    };
  }

  /**
   * POST /credentials/git: git's request in, git's answer out. A host other than github.com is
   * answered with nothing, which is git's "not mine": it tries its next helper, or asks.
   */
  async function git(workspace, input) {
    const fields = credParse(input);

    try {
      if (!credIsGithub(fields)) {
        counts.elsewhere++;

        return '';
      }
      const where = await place(workspace);
      const password = await tokenFor(where);
      const username = await login(where);

      answered('git', where);

      return `protocol=https\nhost=${ CRED_HOST }\nusername=${ username }\npassword=${ password }\n`;
    } catch (e) {
      throw refuse(e, workspace, 'git');
    }
  }

  /** GET /credentials/gh: the token and a newline, as `gh auth token` prints it, for gh's GH_TOKEN. */
  async function gh(workspace) {
    try {
      const where = await place(workspace);
      const value = await tokenFor(where);

      answered('gh', where);

      return `${ value }\n`;
    } catch (e) {
      throw refuse(e, workspace, 'gh');
    }
  }

  /**
   * GET /credentials/rancher: the Rancher token kept for the workspace's owner and a newline, for the
   * helper's kubectl credential and RANCHER_TOKEN. Only the owner's: a workspace with no owner gets none,
   * and nothing else is borrowed. The proof is asked before anything is read.
   */
  async function rancher(workspace, { headers = {} } = {}) {
    try {
      const where = await place(workspace);

      await proof({ workspace: where.workspace, owner: where.owner, headers });
      if (!where.owner) {
        throw failure(404, `${ workspace } has no owner recorded, so it is given nobody's Rancher token.`);
      }
      const value = String(await rancherToken(where.owner) || '').trim();

      if (!value) {
        throw failure(404, `No Rancher token is kept for ${ where.owner } yet: one is kept when they next open a workspace from their own page.`);
      }
      if (!PERSON_ID_TOKEN_SHAPE.test(value)) {
        throw failure(500, 'The kept Rancher token is not one Rancher minted, so it is not passed on.');
      }
      answered('rancher', where);

      return `${ value }\n`;
    } catch (e) {
      throw refuse(e, workspace, 'rancher');
    }
  }

  /** GET /credentials/whoami: who this service takes the caller for, and whose GitHub login it would be given. No token. */
  async function whoami(workspace) {
    try {
      const where = await place(workspace);
      const value = String(await token(where.owner) || '');

      answered('whoami', where);

      return {
        workspace: where.workspace, owner: where.owner, login: value ? await login(where) : '', hasToken: !!value,
      };
    } catch (e) {
      throw refuse(e, workspace, 'whoami');
    }
  }

  /** What GET /system/credentials says: how many were answered and refused, and the last of each. Never a token. */
  function report() {
    return {
      answered: {
        git: counts.git, gh: counts.gh, whoami: counts.whoami, rancher: counts.rancher,
      },
      elsewhere: counts.elsewhere, refused: counts.refused, placed: placed.size, lastAnswer, lastRefusal,
    };
  }

  return {
    place, git, gh, whoami, rancher, report,
  };
}
