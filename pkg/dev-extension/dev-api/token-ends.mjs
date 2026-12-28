// When each of a person's saved tokens ends, and whether it still works: one list, `GET /me/token-ends`, which
// Settings' connection rows and the bell are drawn from.
//
// Each saved token is checked once a day from the cluster, by the process that holds the lease, whether or not anybody
// has a page open: external-services-api reads it from its person's store, asks its provider, and answers what that meant
// (ext-api/connection-check.mjs). No value comes here, is kept here or is answered. What is kept is a ConfigMap in the
// person's own namespace, so a list is one person's, and a release's restart does not ask every provider again.
//
// Four answers are kept apart: it works (and until when, if its provider says), it was refused, its provider knows it and
// does not let its account in (`forbidden`, which a new token does not mend), and its provider did not say, which changes
// nothing. An end nobody can read is absent, never "none".
//
// The Claude Code sign-in and the workspaces' Rancher token are read as the list is: both are in the person's own
// namespace, so a new sign-in's end is there as soon as it is.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `tokenEnds` or `TOKEN_ENDS_`.

/** The ConfigMap in a person's own namespace, and its one key. */
export const TOKEN_ENDS_MAP = 'token-ends';
export const TOKEN_ENDS_KEY = 'token-ends.json';
/** How long an answer stands, and how long after a provider that gave none it is asked again: two asks a day at most. */
export const TOKEN_ENDS_EVERY_MS = 24 * 60 * 60_000;
export const TOKEN_ENDS_RETRY_MS = 12 * 60 * 60_000;
/** How often the holder looks whose are due. */
export const TOKEN_ENDS_TICK_MS = 15 * 60_000;

/** Each checked connection, by the key of the person's store its token is saved under. */
export const TOKEN_ENDS_SAVED = {
  GH_TOKEN: 'github', JIRA_TOKEN: 'jira', CONFLUENCE_TOKEN: 'confluence', FIGMA_API_KEY: 'figma', PRIME_REGISTRY_USER: 'registry', PRIME_REGISTRY_PASSWORD: 'registry',
};

/** The cluster's own copies of somebody's GitHub token, in dev-system: what publishes a release, and what serves it. */
export const TOKEN_ENDS_COPIES = [
  { name: 'dev-release-packages', key: 'token' },
  { name: 'dev-extension-repo-token', key: 'GH_TOKEN' },
];

const TOKEN_ENDS_STATES = ['ok', 'refused', 'forbidden', 'none'];

function tokenEndsTime(value) {
  const at = Date.parse(value || '');

  return Number.isNaN(at) ? '' : new Date(at).toISOString();
}

/** What the ConfigMap holds, by connection; one that cannot be read is nothing known, and is asked again. */
export function tokenEndsRead(text) {
  let tokens = {};

  try {
    tokens = JSON.parse(String(text || '{}'))?.tokens || {};
  } catch { /* not ours */ }

  return Object.fromEntries([...new Set(Object.values(TOKEN_ENDS_SAVED))].filter((id) => tokens[id] && typeof tokens[id] === 'object').map((id) => {
    const t = tokens[id];

    return [id, {
      state: TOKEN_ENDS_STATES.includes(t.state) ? t.state : '', ...Object.fromEntries(['askedAt', 'checkedAt', 'endsAt', 'usedAt', 'refusedAt'].map((k) => [k, tokenEndsTime(t[k])])),
      copies: Array.isArray(t.copies) ? t.copies.map(String).slice(0, TOKEN_ENDS_COPIES.length) : [],
    }];
  }));
}

/** Whether one is asked about now. */
export function tokenEndsDue(entry, now) {
  const since = (at) => now - (Date.parse(at || '') || 0);

  return !entry || (since(entry.checkedAt) >= TOKEN_ENDS_EVERY_MS && since(entry.askedAt) >= TOKEN_ENDS_RETRY_MS);
}

/** An entry after `answer`, the check's `{ state, expiresAt, at }`, or null when nothing answered. */
export function tokenEndsNext(entry, answer, now) {
  const at = new Date(now).toISOString();
  const was = entry || {};

  if (answer?.state === 'ok') {
    // Its provider may not say every day which of several tokens is this one: an end it said of this token stands.
    return {
      state: 'ok', askedAt: at, checkedAt: at, endsAt: tokenEndsTime(answer.expiresAt) || was.endsAt || '', usedAt: tokenEndsTime(answer.at), refusedAt: '', copies: answer.copies || [],
    };
  }
  if (['refused', 'expired', 'forbidden'].includes(answer?.state)) {
    const state = answer.state === 'forbidden' ? 'forbidden' : 'refused';

    // Since when is of this answer: one that turns into the other is news, and is said again.
    return {
      ...was, state, askedAt: at, checkedAt: at, refusedAt: (was.state === state && was.refusedAt) || at,
    };
  }
  if (answer?.state === 'none') {
    return { state: 'none', askedAt: at, checkedAt: at };
  }

  return { ...was, askedAt: at };
}

/** When a Claude Code sign-in ends, from its credentials: the sign-in's own end. `expiresAt` there is one hour's token. */
export function tokenEndsClaude(credentials) {
  try {
    const at = Number(JSON.parse(String(credentials || '{}'))?.claudeAiOauth?.refreshTokenExpiresAt);

    return at > 0 ? new Date(at).toISOString() : '';
  } catch {
    return '';
  }
}

/**
 * @param {object} deps
 * @param {(person: object) => Promise<string>} deps.read the ConfigMap's text, '' for none
 * @param {(person: object, text: string) => Promise<any>} deps.write
 * @param {(person: object, id: string, since: string) => Promise<object>} deps.check one saved token, asked of its provider
 * @param {(person: object) => Promise<string[]>} deps.copies which of the cluster's copies are the person's GitHub token
 * @param {(person: object) => Promise<object>} deps.live the ends read as the list is: `{ agent, workspaces }`
 * @param {() => string[]} [deps.skip] connections this Rancher does not show
 * @param {() => void} [deps.changed] the list of somebody has moved
 */
export function tokenEndsFor({
  read, write, check, copies, live, skip = () => [], changed = () => {}, now = () => Date.now(),
}) {
  /** user id -> the writes of their ConfigMap, in turn; and `<user id>/<connection>` -> how often it was replaced. */
  const writing = new Map();
  const replaced = new Map();
  const turnOf = (person, id) => replaced.get(`${ person.userId }/${ id }`) || 0;

  /** One write of a person's list at a time, each over what is there now: `change(tokens)` answers whether it did. */
  function keep(person, change) {
    const turn = (writing.get(person.userId) || Promise.resolve()).catch(() => {}).then(async() => {
      const tokens = tokenEndsRead(await read(person));

      if (!change(tokens)) {
        return false;
      }
      await write(person, JSON.stringify({ v: 1, tokens }));
      changed();

      return true;
    });

    writing.set(person.userId, turn);

    return turn;
  }

  /** One person's tokens that are due, each asked in turn. */
  async function look(person) {
    const held = tokenEndsRead(await read(person));

    for (const id of new Set(Object.values(TOKEN_ENDS_SAVED))) {
      if (skip().includes(id) || !tokenEndsDue(held[id], now())) {
        continue;
      }
      const turn = turnOf(person, id);
      // Noted before it is asked: a list that cannot be written must not have its providers asked at every tick.
      const noted = await keep(person, (tokens) => {
        if (turnOf(person, id) !== turn) {
          return false;
        }
        tokens[id] = { ...tokens[id], askedAt: new Date(now()).toISOString() };

        return true;
      });

      if (!noted) {
        continue;
      }
      const said = await check(person, id, held[id]?.usedAt || '').catch(() => null);
      // An external-services-api from before it could read a saved token takes the ask for an empty one, and refuses that.
      const answer = said?.saved === true ? said : null;

      if (id === 'github' && answer?.state === 'ok') {
        answer.copies = await copies(person).catch(() => held[id]?.copies || []);
      }
      await keep(person, (tokens) => {
        // Replaced while its provider was asked: this is the old one's answer.
        if (turnOf(person, id) !== turn) {
          return false;
        }
        tokens[id] = tokenEndsNext(tokens[id], answer, now());

        return true;
      });
    }
  }

  /** The keys of a person's store that were just written: what was known of those tokens is no longer about them. */
  async function forget(person, keys) {
    const ids = new Set(keys.map((key) => TOKEN_ENDS_SAVED[key]).filter(Boolean));

    ids.forEach((id) => replaced.set(`${ person.userId }/${ id }`, turnOf(person, id) + 1));
    if (ids.size) {
      await keep(person, (tokens) => [...ids].filter((id) => tokens[id] && delete tokens[id]).length > 0);
    }
  }

  /** `GET /me/token-ends`: `{ tokens: { <connection>: { state, endsAt, checkedAt, refusedAt } }, workspaces }`. */
  async function list(person) {
    const [text, here] = await Promise.all([read(person), live(person)]);
    const tokens = Object.fromEntries(Object.entries(tokenEndsRead(text)).filter(([, t]) => ['ok', 'refused', 'forbidden'].includes(t.state)).map(([id, t]) => [id, {
      state: t.state, endsAt: t.endsAt, checkedAt: t.checkedAt, refusedAt: t.refusedAt, ...(t.copies.length ? { copies: t.copies } : {}),
    }]));

    if (here.agent) {
      // No time of a check: it is read, not asked, and a time that moves would push the list at every read.
      tokens.agent = { state: 'ok', endsAt: here.agent, checkedAt: '', refusedAt: '' };
    }

    return { tokens, workspaces: here.workspaces || null };
  }

  return { look, forget, list };
}

/**
 * The person's GitHub token replaced: each of the cluster's copies that was the old one gets the new one, and any other is
 * left as it is. Answers `[{ name, updated }]` for those that were the old one. The caller says who may do this.
 *
 * @param {object} deps
 * @param {(name: string) => Promise<object|null>} deps.read a Secret of dev-system
 * @param {(name: string, data: object) => Promise<any>} deps.write
 */
export async function tokenEndsCopiesFollow({ read, write, was, is }) {
  const out = [];

  for (const name of was && is && was !== is ? await tokenEndsCopiesOf({ read, token: was }) : []) {
    const { key } = TOKEN_ENDS_COPIES.find((copy) => copy.name === name);

    out.push({ name, updated: await write(name, { [key]: Buffer.from(is, 'utf8').toString('base64') }).then(() => true, () => false) });
  }

  return out;
}

/** Which of the cluster's copies hold `token`. One that cannot be read is not said to. */
export async function tokenEndsCopiesOf({ read, token }) {
  const out = [];

  for (const { name, key } of token ? TOKEN_ENDS_COPIES : []) {
    const held = (await read(name).catch(() => null))?.data?.[key];

    if (held && Buffer.from(held, 'base64').toString('utf8').trim() === token) {
      out.push(name);
    }
  }

  return out;
}
