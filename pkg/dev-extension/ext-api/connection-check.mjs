// A credential checked with its provider before it is saved (onboarding P3, P-5): the page's connect sheet
// sends the value it holds, this asks the provider once from the cluster, and the answer says only what it
// meant - `{ state, identity, version, host, expiresAt, status }`, state ok, refused, expired, unreachable or not-found.
// Refused is the provider turning the credential down and nothing else: a provider that is down, in maintenance or
// rate limiting says nothing about the credential, and is `unreachable` with the status it answered, so the page
// keeps what it knew rather than telling the person their token stopped working (2026-12-03: Confluence's 503
// maintenance page was reported as "Your Confluence token stopped working (it was refused).").
// The value goes to the provider and nowhere else: never into the answer, an error, a log line or a cache, and
// no message the provider wrote is passed back, since a provider may quote what it was sent.
//
// GitHub (the token's login, scopes and expiry, which a browser cannot read: GitHub does not expose its
// expiry header across origins), Jira and Confluence (their address, then a personal access token on it),
// Figma, and the SUSE registry (a Docker registry token exchange with the username and password).
//
// Inlined into server.mjs by gen-ext-api.mjs: every top-level name starts with `connectionCheck` or
// `CONNECTION_CHECK_`.

/** How long a provider gets to answer before the check says it could not be reached. */
const CONNECTION_CHECK_TIMEOUT_MS = 12_000;

/** The ids this service checks, and nothing else. */
export const CONNECTION_CHECK_IDS = ['github', 'jira', 'confluence', 'figma', 'registry', 'jira-address', 'confluence-address'];

/** The registry Prime images come from. */
const CONNECTION_CHECK_REGISTRY = 'registry.rancher.com';

/** An https address, as a base with no trailing slash; '' when it is not one. */
export function connectionCheckBase(value) {
  try {
    const u = new URL(String(value || '').trim());

    if (u.protocol !== 'https:' || u.username || u.password) {
      return '';
    }

    return `${ u.origin }${ u.pathname.replace(/\/+$/, '') }`;
  } catch {
    return '';
  }
}

function connectionCheckHost(base) {
  try {
    return new URL(base).host;
  } catch {
    return '';
  }
}

/** GitHub's `github-authentication-token-expiration` ("2026-12-05 10:00:00 UTC"), as ISO; '' for none. */
export function connectionCheckGithubExpiry(header) {
  const t = Date.parse(String(header || '').trim().replace(' UTC', 'Z').replace(' ', 'T'));

  return Number.isNaN(t) ? '' : new Date(t).toISOString();
}

/**
 * What an answer means for a credential. A 401, or a 403 that is not a rate limit, is the provider refusing it; 404 is
 * the address. A 2xx is ok only with the provider's JSON in it, since a maintenance or sign-in page can come back as a
 * 200. Anything else (no answer, a 5xx, a 429, a redirect, a page that is not the API's) is the provider not serving the
 * read: `unreachable`, which the page does not count against the credential.
 */
export function connectionCheckState(answer) {
  const status = Number(answer?.status) || 0;

  if (status === 401 || (status === 403 && !connectionCheckRateLimited(answer))) {
    return 'refused';
  }
  if (status === 404) {
    return 'not-found';
  }
  if (status >= 200 && status < 300 && answer.body && typeof answer.body === 'object') {
    return 'ok';
  }

  return 'unreachable';
}

/** A 403 that is a rate limit rather than a refusal: the provider says it has no requests left (GitHub does). */
function connectionCheckRateLimited(answer) {
  return String(answer?.headers?.get?.('x-ratelimit-remaining') ?? '') === '0';
}

/** The answer for a provider that did not serve the read: the status it gave, when it gave one. */
function connectionCheckUnreachable(host, answer) {
  const status = Number(answer?.status) || 0;

  return status ? { state: 'unreachable', host, status } : { state: 'unreachable', host };
}

/**
 * @param {object} deps
 * @param {Function} deps.fetch the outbound fetch
 * @param {() => {jiraBase?: string, confluenceBase?: string}} deps.settings the cluster's settings
 */
export function connectionCheckService({ fetch, settings = () => ({}) }) {
  /** One call, with its own timeout; a network failure is `{ status: 0 }`. */
  async function connectionCheckCall(url, headers = {}) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), CONNECTION_CHECK_TIMEOUT_MS);

    try {
      const answer = await fetch(url, { headers: { accept: 'application/json', ...headers }, signal: stop.signal, redirect: 'manual' });
      const text = await answer.text().catch(() => '');
      let body = null;

      try {
        body = text ? JSON.parse(text) : null;
      } catch { /* not JSON: the status says what it is */ }

      return { status: answer.status, headers: answer.headers, body };
    } catch {
      return { status: 0, headers: new Map(), body: null };
    } finally {
      clearTimeout(timer);
    }
  }

  async function github(value) {
    const user = await connectionCheckCall('https://api.github.com/user', { authorization: `Bearer ${ value }` });
    const state = connectionCheckState(user);

    if (state === 'refused') {
      return { state, host: 'api.github.com' };
    }
    if (state !== 'ok') {
      return connectionCheckUnreachable('api.github.com', user);
    }

    return {
      state:     'ok',
      host:      'api.github.com',
      identity:  user.body?.login ? `@${ user.body.login }` : '',
      scopes:    String(user.headers.get?.('x-oauth-scopes') ?? ''),
      expiresAt: connectionCheckGithubExpiry(user.headers.get?.('github-authentication-token-expiration')),
    };
  }

  async function atlassianAddress(id, base) {
    const at = connectionCheckBase(base);

    if (!at) {
      return { state: 'not-found', host: String(base || '').slice(0, 100) };
    }
    const host = connectionCheckHost(at);
    const probe = await connectionCheckCall(id === 'jira-address' ? `${ at }/rest/api/2/serverInfo` : `${ at }/rest/api/space?limit=1`);

    // Down or in maintenance (a 5xx, a 429) is not a wrong address.
    if (!probe.status || probe.status >= 500 || probe.status === 429) {
      return connectionCheckUnreachable(host, probe);
    }
    // Confluence may refuse an anonymous read of a space; an answer in its JSON from its REST API is it answering.
    if (id === 'confluence-address' && [200, 401, 403].includes(probe.status) && probe.body && typeof probe.body === 'object') {
      return { state: 'ok', host };
    }
    if (id === 'jira-address' && probe.status === 200 && probe.body?.version) {
      return { state: 'ok', host, version: String(probe.body.version).slice(0, 40) };
    }

    return { state: 'not-found', host };
  }

  async function atlassianToken(id, value, base) {
    const at = connectionCheckBase(base || (id === 'jira' ? settings().jiraBase : settings().confluenceBase));

    if (!at) {
      return { state: 'not-found', host: '' };
    }
    const host = connectionCheckHost(at);
    const me = await connectionCheckCall(id === 'jira' ? `${ at }/rest/api/2/myself` : `${ at }/rest/api/user/current`, { authorization: `Bearer ${ value }` });

    const state = connectionCheckState(me);

    if (state === 'unreachable') {
      return connectionCheckUnreachable(host, me);
    }
    if (state !== 'ok') {
      return { state, host };
    }
    // Confluence answers an unknown token as the anonymous user rather than with a 401: its JSON, with no one in it.
    if (me.body.type === 'anonymous' || (!me.body.displayName && !me.body.name)) {
      return { state: 'refused', host };
    }
    const name = String(me.body.displayName || me.body.name || '').slice(0, 120);
    const login = String(me.body.name || me.body.username || '').slice(0, 80);

    return { state: 'ok', host, identity: id === 'jira' && login && login !== name ? `${ name } (${ login })` : name };
  }

  async function figma(value) {
    const me = await connectionCheckCall('https://api.figma.com/v1/me', { 'x-figma-token': value });

    const state = connectionCheckState(me);

    if (state === 'refused') {
      return { state, host: 'api.figma.com' };
    }
    if (state !== 'ok') {
      return connectionCheckUnreachable('api.figma.com', me);
    }
    const handle = String(me.body?.handle || '').slice(0, 80);

    return { state: 'ok', host: 'api.figma.com', identity: me.body?.email ? `${ handle } (${ String(me.body.email).slice(0, 120) })` : handle };
  }

  /** The registry's token exchange: its `/v2/` says where to ask, and the login is good when that answers 200. */
  async function registry(username, value) {
    const host = CONNECTION_CHECK_REGISTRY;
    const ping = await connectionCheckCall(`https://${ host }/v2/`);

    if (!ping.status || ping.status >= 500 || ping.status === 429) {
      return connectionCheckUnreachable(host, ping);
    }
    const challenge = String(ping.headers.get?.('www-authenticate') || '');
    const realm = (/realm="([^"]+)"/.exec(challenge) || [])[1] || '';
    const service = (/service="([^"]+)"/.exec(challenge) || [])[1] || '';

    if (!realm) {
      return { state: 'not-found', host };
    }
    const basic = Buffer.from(`${ username }:${ value }`).toString('base64');
    const token = await connectionCheckCall(`${ realm }?service=${ encodeURIComponent(service) }&account=${ encodeURIComponent(username) }`, { authorization: `Basic ${ basic }` });

    const state = connectionCheckState(token);

    if (state === 'unreachable') {
      return connectionCheckUnreachable(host, token);
    }

    return state === 'ok' ? { state, host, identity: String(username).slice(0, 80) } : { state, host };
  }

  /** `POST /connections/check`'s body, `{ id, value, base, username }`, answered by what the provider said. */
  async function check(body = {}) {
    const id = String(body?.id || '');
    const value = String(body?.value || '').trim();

    if (!CONNECTION_CHECK_IDS.includes(id)) {
      throw Object.assign(new Error('Not a connection this service checks.'), { status: 400 });
    }
    if (id === 'jira-address' || id === 'confluence-address') {
      return atlassianAddress(id, body?.base);
    }
    if (!value || value.length > 4096) {
      return { state: 'refused', host: '' };
    }
    if (id === 'github') {
      return github(value);
    }
    if (id === 'jira' || id === 'confluence') {
      return atlassianToken(id, value, body?.base);
    }
    if (id === 'figma') {
      return figma(value);
    }

    return registry(String(body?.username || '').trim(), value);
  }

  return { check };
}
