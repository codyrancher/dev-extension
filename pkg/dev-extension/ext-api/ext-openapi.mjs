// external-services-api's routes, as an OpenAPI document (GET /openapi.json).
//
// Kept beside the routes (ext-http.mjs) and checked against them by tests/refactor-stepB1.test.mjs
// (and tests/refactor-stepB2.test.mjs for Jira's and Confluence's), for the reason dev-api keeps its
// own: a spec kept somewhere else drifts the first time a path changes. Every path but `/` and this
// one needs a caller's token; see caller-auth.mjs.

const EXT_OPENAPI_ITEM = [
  { name: 'owner', in: 'path', required: true, schema: { type: 'string' } },
  { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
  { name: 'num', in: 'path', required: true, schema: { type: 'integer' } },
];
const EXT_OPENAPI_CHECK = [...EXT_OPENAPI_ITEM, { name: 'checkId', in: 'path', required: true, schema: { type: 'integer' } }];
const EXT_OPENAPI_REPO = EXT_OPENAPI_ITEM.slice(0, 2);
const extOpenapiJson = (description) => ({ 200: { description, content: { 'application/json': {} } } });
const EXT_OPENAPI_JIRA_KEY = [{ name: 'key', in: 'path', required: true, schema: { type: 'string' }, description: 'An issue key, e.g. SURE-12345.' }];

export const EXT_OPENAPI = {
  openapi: '3.0.3',
  info:    {
    title:       'external-services-api',
    version:     '8',
    description: [
      'Every outside service the Dev extension uses, and the tokens it uses them with. Since step B1 of the data-model',
      'refactor this is GitHub: the GitHub store, the writes a page makes, CI and Dependabot, and the narrow calls dev-api',
      'composes its own answers from; since B2 (version 2) Jira, through one REST call and an attachment\'s bytes either',
      'way, and Confluence, whole. In-cluster only (a ClusterIP Service in dev-system). Every route but `/` and this',
      'document wants `Authorization: Bearer` with a ServiceAccount token minted for the audience `external-services-api`,',
      'of an allowed account (dev-api\'s). `x-dev-owner` names the person a call is for: since version 8 their store alone',
      'gives the token - GitHub\'s, Jira\'s or Confluence\'s - and their own GitHub store answers, and a call to any of the',
      'three naming nobody is refused (400, `noPerson`). No route answers with a token but the',
      'credential routes of B3 (version 3), which answer a workspace\'s own account (`dev-workspace` in `dev-<name>`) and',
      'nothing else, with its owner\'s GitHub token: what its git credential helper and its gh wrapper ask for.',
    ].join(' '),
  },
  components: { securitySchemes: { serviceAccount: { type: 'http', scheme: 'bearer', description: 'A ServiceAccount token for the audience external-services-api.' } } },
  security:   [{ serviceAccount: [] }],
  paths:      {
    '/': { get: { summary: 'Health; no token needed.', security: [], responses: extOpenapiJson('{api, service, version}') } },
    '/openapi.json': { get: { summary: 'This document; no token needed.', security: [], responses: extOpenapiJson('The spec.') } },
    '/system/calls': { get: { summary: 'Outbound calls a minute, by kind: `github:*`, `jira:*`, `confluence:*`, `k8s:*`. Since version 8 also `byPerson` (each service\'s calls by person, a 16-hex sha256 of the owner name) and `personless`, counted since `since`.', parameters: [{ name: 'minutes', in: 'query', schema: { type: 'integer' } }], responses: extOpenapiJson('The call counter\'s report.') } },
    '/system/auth': { get: { summary: 'Who may call, how many were let in and refused, and the last refusal.', responses: extOpenapiJson('{audience, allowed, workspaceAccounts, held, admitted, refused, reviews, failed, workspaces, lastRefusal}') } },
    '/system/credentials': { get: { summary: 'How many workspace credential requests were answered and refused, and the last of each (which workspace, as whose, when). Never a token.', responses: extOpenapiJson('{answered: {git, gh, whoami, rancher}, elsewhere, refused, placed, lastAnswer, lastRefusal, githubProof, proofs: {redeemed, reused, noProof, refused, noProofBy, lastReuse, held, revoked}, borrowed: {since, oldStore, legacyPlace, ownerlessStream, secretOwnerHeader}}') } },
    '/credentials/git': { post: { summary: 'git\'s credential-helper protocol, for a workspace\'s own account only: the request\'s `key=value` lines in (text/plain), and for `protocol=https` `host=github.com` the answer\'s lines out - `username` and `password`, the workspace owner\'s GitHub token. Any other host is answered with nothing.', responses: { 200: { description: 'text/plain, in git\'s credential format; empty for a host this service has nothing for.' } } } },
    '/credentials/gh': { get: { summary: 'The workspace owner\'s GitHub token and a newline, as `gh auth token` prints it, for a workspace\'s own account only: what its gh wrapper puts in GH_TOKEN.', responses: { 200: { description: 'text/plain: the token and a newline.' } } } },
    '/credentials/rancher': { get: { summary: 'The workspace owner\'s Rancher token and a newline, kept in their private namespace (`dev-u-<id>/workspace-token`), for a workspace\'s own account, and only with a proof that the command asking was started by that person: the session /seed/dev-proof sends as `x-dev-proof` (multi-user P1.6a). With none, 403.', responses: { 200: { description: 'text/plain: the token and a newline.' } } } },
    '/credentials/whoami': { get: { summary: 'Who this service takes a workspace\'s own account for, and whose GitHub login it would be given. No token.', responses: extOpenapiJson('{workspace, owner, login, hasToken, proof?}') } },
    '/credentials/proofs/redeem': { post: { summary: 'A ticket dev-api minted for this workspace and its owner (text/plain) traded for a session and a newline, for a workspace\'s own account only: what /seed/dev-proof keeps for its command and sends as `x-dev-proof`. A ticket is good once, for ten seconds; a second use is 409 and revokes the first use\'s session.', responses: { 200: { description: 'text/plain: the session and a newline.' } } } },
    '/github/stream': { get: { summary: 'The store\'s change stream, as server-sent events: a `full` frame, then `item`, `list` and `concerns` frames, each with `rev` and `gen`. Since version 8 the store is that of the person `x-dev-owner` names; one naming nobody is refused (400) since R2.', responses: { 200: { description: 'text/event-stream' } } } },
    '/github/items': { get: { summary: 'One line per held item.', responses: extOpenapiJson('{rev, items}') } },
    '/github/items/{owner}/{name}/{num}': { get: { summary: 'One item whole, read now when it is not held. Being asked keeps it held for 30 minutes. With `peek=1` (since version 5, for dev-api\'s events shadow): only what is held, with no read and no longer hold, less the files\' patches and the comments\' hunks; a 404 when nothing is held.', parameters: [...EXT_OPENAPI_ITEM, { name: 'kind', in: 'query', schema: { type: 'string', enum: ['pr', 'issue'] } }, { name: 'peek', in: 'query', schema: { type: 'string', enum: ['1'] } }], responses: extOpenapiJson('{key, repo, number, kind, rev, gen, checkedAt, changedAt, error, detail}') } },
    '/github/status': { get: { summary: 'What the store\'s loops are doing, and what each read was for and which parts it read.', responses: extOpenapiJson('{running, rev, items, reads, readsBy, partReads, clock, feeds, revalidate, rate, wanted, recent...}') } },
    '/github/write': { post: { summary: 'A page\'s change to GitHub, from the allowed list, put on the store at once; or `{action: \'mark-ready\'|\'set-issue-status\', item, wanted?}`.', responses: extOpenapiJson('{answer, item}') } },
    '/github/refresh': { post: { summary: 'Read these items again now: `{items: [{repo, number}]}`.', responses: extOpenapiJson('{items: [{key, rev, changed, error}]}') } },
    '/github/wanted': { put: { summary: 'dev-api\'s word on who wants what: `{items: [{repo, number, kind, workspace}], watch: [{repo, number, kind?, roles}]}`. Since version 5 an item in `watch` with a role is held for that alone. Since version 8 it is the wanted list of the person `x-dev-owner` names, for their own store.', responses: extOpenapiJson('{items, watch, held}') } },
    '/github/mark': { post: { summary: 'Held items something else saw move, read again: `{items: [{repo, number}], why}`.', responses: extOpenapiJson('{marked}') } },
    '/github/viewer': { get: { summary: 'Whose token the caller\'s calls are made with.', responses: extOpenapiJson('{login}') } },
    '/github/rest': { post: { summary: 'One REST call: `{method, path, body?, accept?, timeoutMs?}`, answered whatever GitHub\'s status.', responses: extOpenapiJson('{status, etag, poll, body}') } },
    '/github/graphql': { post: { summary: 'One GraphQL query: `{query, variables}`.', responses: extOpenapiJson('{status, body, rate}') } },
    '/github/raw': { get: { summary: 'One GET whose body is not JSON, passed on as it came.', parameters: [{ name: 'path', in: 'query', required: true, schema: { type: 'string' } }, { name: 'accept', in: 'query', schema: { type: 'string' } }], responses: { 200: { description: 'GitHub\'s body; `x-github-status` says its status.' } } } },
    '/github/ci/{owner}/{name}/{num}': { get: { summary: 'A pull request\'s failing checks, from the store: read whole and held when it is not held, and its checks read again first while some are still running.', parameters: EXT_OPENAPI_ITEM, responses: extOpenapiJson('{pr, sha, checks}') } },
    '/github/ci/{owner}/{name}/{num}/{checkId}': { get: { summary: 'One failing check: its annotations and the failure out of its log.', parameters: EXT_OPENAPI_CHECK, responses: extOpenapiJson('{pr, check, annotations, log}') } },
    '/github/ci/{owner}/{name}/{num}/{checkId}/log': { get: { summary: 'The whole retained log of one check.', parameters: EXT_OPENAPI_CHECK, responses: extOpenapiJson('{pr, check, name, url, jobId, text, lines, hits, truncated}') } },
    '/github/dependabot/{owner}/{name}': { get: { summary: 'A repository\'s open Dependabot alerts, grouped, with the pull requests that fix them.', parameters: EXT_OPENAPI_REPO, responses: extOpenapiJson('{groups, prs, url, repo}') } },
    '/github/dependabot/{owner}/{name}/{num}/review-context': { get: { summary: 'What a review of one Dependabot pull request needs.', parameters: EXT_OPENAPI_ITEM, responses: extOpenapiJson('{pr, ci, bump}') } },
    '/jira/rest': { post: { summary: 'One Jira REST call: `{method, path, body?, timeoutMs?}`, `path` under `/rest/`, GET, PUT or POST; answered whatever Jira\'s status. 400 with no JIRA_TOKEN.', responses: extOpenapiJson('{status, body}') } },
    '/jira/attachments/{id}': { get: { summary: 'One attachment\'s bytes, typed as Jira\'s record of it says; fetched only from Jira\'s own origin.', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], responses: { 200: { description: 'The file; `x-jira-status` says Jira\'s status.' } } } },
    '/jira/issues/{key}/attachments': { post: { summary: 'One file onto an issue: the body is its bytes (application/octet-stream), `?name=` its file name.', parameters: [...EXT_OPENAPI_JIRA_KEY, { name: 'name', in: 'query', required: true, schema: { type: 'string' } }], responses: extOpenapiJson('{status, body}') } },
    '/confluence/search': { get: { summary: 'Search Confluence: `?q=` words, `&space=`, `&type=blogpost`, `&limit=` up to 50; or `?cql=`. 400 with no CONFLUENCE_TOKEN.', responses: extOpenapiJson('{cql, total, results: [{id, title, space, updated, url}]}') } },
    '/confluence/pages/{pageId}': { get: { summary: 'One page, as text.', parameters: [{ name: 'pageId', in: 'path', required: true, schema: { type: 'integer' } }], responses: extOpenapiJson('{id, title, space, version, updated, url, ancestors, text, truncated}') } },
    '/confluence/rest': { get: { summary: 'One GET of Confluence\'s own API, `?path=` under `/rest/`, answered with its JSON; its refusal is this route\'s status.', parameters: [{ name: 'path', in: 'query', required: true, schema: { type: 'string' } }], responses: extOpenapiJson('Confluence\'s JSON.') } },
    '/connections/check': { post: { summary: 'Check a credential with its provider before the page saves it (version 6): body `{ id, value, base, username }`, or one the named person has saved, `{ id, saved: true, since }`, whose answer has `saved: true` and state `none` for none; id one of github, jira, confluence, figma, registry, jira-address, confluence-address. Answers what it meant, `{ state, identity, version, host, expiresAt, status }` (refused only for a 401 or 403, for GitHub a 401 alone; forbidden for Jira\'s or Confluence\'s 403, a token it knows of an account it does not let in; unreachable, with `status`, when the provider did not serve the read), never the value or the provider\'s words.', responses: extOpenapiJson('The check\'s outcome.') } },
  },
};
