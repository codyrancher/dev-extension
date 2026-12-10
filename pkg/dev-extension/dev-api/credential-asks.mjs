// Integrations something found unset, for the person to be asked at that moment (install-onboarding F20, AC 18; the
// person's rule: "If something is activated that needs creds open something then to set it up").
//
// A conversation's Confluence search that external-services-api refused for want of a token is noted here by dev-api,
// and an agent may ask for one itself (POST /secrets/asks, as a design review does for Figma). Every Dev page reads
// GET /secrets/asks, opens that integration's prompt once in one tab, and keeps it as an inbox item. Dev has one person
// for now, and they are an administrator (the person, 2026-11-27), so an ask is kept whoever's workspace it came from,
// the drawer's conversations included; `owner` is recorded for the day Dev has more than one. Kept in memory, the
// newest few, each for a day: an ask is a nudge, not a record, and a restart that forgets one loses nothing the next
// failure will not say.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs: every top-level name starts with `credentialAsk` or
// `CREDENTIAL_ASK_`, and nothing is imported.

/** The integrations a prompt exists for (secret-prompt.ts's SECRET_SERVICES), and the store key each needs. */
export const CREDENTIAL_ASK_SERVICES = {
  // `author`: a fix an agent started, whose workspace has no commit author yet (onboarding P3, 3.3).
  confluence: 'CONFLUENCE_TOKEN', figma: 'FIGMA_API_KEY', jira: 'JIRA_TOKEN', vpn: 'VPN_USERNAME', author: 'GIT_EMAIL',
  aws: 'AWS_NETWORK', registry: 'PRIME_REGISTRY_PASSWORD', 'rancher-oauth': 'GITHUB_OAUTH_CLIENT_SECRET', 'cert-email': 'LETSENCRYPT_EMAIL',
};

/** How many are kept, and for how long: a nudge, not a log. */
export const CREDENTIAL_ASK_KEEP = 20;
export const CREDENTIAL_ASK_TTL_MS = 24 * 60 * 60_000;

/** What a failure from external-services-api says when the caller's store has no token for the service. */
export const CREDENTIAL_ASK_MISSING = /No (Confluence|Jira|Figma) token/i;

/**
 * The list with one more ask, as a new list: `ask` is `{ service, owner, reason, from }`. A repeat of the same
 * service for the same person replaces the older one, so a conversation retrying a search asks once.
 * Answers null for a service nobody can be prompted for.
 */
export function credentialAskAdd(asks, ask, now) {
  const service = String(ask?.service || '');

  if (!Object.prototype.hasOwnProperty.call(CREDENTIAL_ASK_SERVICES, service)) {
    return null;
  }
  const owner = String(ask?.owner || '');
  const kept = (asks || []).filter((a) => now - Date.parse(a.at) < CREDENTIAL_ASK_TTL_MS && !(a.service === service && a.owner === owner));
  const added = {
    service,
    owner,
    reason: String(ask?.reason || '').slice(0, 300),
    from:   String(ask?.from || '').slice(0, 120),
    at:     new Date(now).toISOString(),
  };

  return [...kept, added].slice(-CREDENTIAL_ASK_KEEP);
}

/**
 * What GET /secrets/asks answers: the asks still current, oldest first; with `owners` (a person's names, multi-user
 * phase 2), only theirs.
 */
export function credentialAskList(asks, now, owners) {
  return { asks: (asks || []).filter((a) => now - Date.parse(a.at) < CREDENTIAL_ASK_TTL_MS && (!owners || owners.includes(a.owner))) };
}
