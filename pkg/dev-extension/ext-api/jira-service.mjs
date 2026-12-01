// external-services-api's Jira: the token, and the calls dev-api makes with it.
//
// Step B2 of the data-model refactor (agents/docs/data-model/refactor-plan.md) moved these out of dev-api,
// which since then holds no Jira token and calls Jira only through this service. The Jira it reaches (`jiraBase`) is a
// Jira *Server*, its token a bearer token read from the per-person stores by the rule every reader
// shares (atlassian.mjs).
//
// Narrow on purpose. What dev-api does with Jira - the triage steps, the recommendation an agent
// files, the log of every write, the evidence it attaches from a workspace - is woven through its
// own disk: a recommendation is read before a Jira call and written after it, every write is
// recorded, an attachment is a file under a workspace's artifacts. Moving that here would mean
// moving dev-api's disk with it, or a route per triage step that hands half of each answer back.
// So dev-api keeps all of it, and this makes the three kinds of call it needs, each with the
// caller's token and each answered as Jira answered it:
//   - one REST call (`POST /jira/rest`), which is also every read the page's Jira queue makes;
//   - an attachment's bytes (`GET /jira/attachments/{id}`), streamed;
//   - a file onto an issue (`POST /jira/issues/{key}/attachments`), its bytes as the body.
//
// A factory, like github-service.mjs, so the tests run it whole against a fake Jira: everything it
// touches outside itself is handed in. Inlined into server.mjs, so its top-level names start with
// `jira`/`JIRA`.
import { failure } from './github-service.mjs';
import { atlassianToken, atlassianRestPath, atlassianBody } from './atlassian.mjs';
import { devSettingsMissing } from '../dev-settings.mjs';
/**
 * The most of one attachment passed either way. A reproduction's recording is the largest thing a
 * triage step attaches, and a reporter's HAR the largest it reads; both are well under this. dev-api
 * checks a file against the same number before it reads it (a test keeps the two equal).
 */
export const JIRA_ATTACHMENT_MAX_BYTES = 256 * 1024 * 1024;
/** One call nobody waits on longer than this: an upload of a long recording is the slowest. */
const JIRA_CALL_MAX_MS = 120_000;
/** The methods passed to Jira: triage reads and writes, and nothing the team does to a bug removes it. */
const JIRA_METHODS = ['GET', 'PUT', 'POST'];

/** An issue key, `SURE-12345`, or a 400: it is part of a path sent with the token. */
export function jiraIssueKey(raw) {
  const key = String(raw || '').toUpperCase();

  if (!/^[A-Z]+-\d+$/.test(key)) {
    throw failure(400, `"${ String(raw || '').slice(0, 40) }" is not a Jira issue key.`);
  }

  return key;
}

/** A file's name as Jira stores it: one name, no directory, nothing a header or a path would read otherwise. */
export function jiraFileName(raw) {
  const name = String(raw || '').trim();

  // eslint-disable-next-line no-control-regex
  if (!name || name.length > 255 || /[/\\\u0000-\u001f\u007f]/.test(name) || name === '.' || name === '..') {
    throw failure(400, 'An attachment needs a file name: one name, no directory.');
  }

  return name;
}

/**
 * @param {object} deps
 * @param {Function} deps.fetch the outbound fetch, counted by the server
 * @param {() => Promise<{items: object[]}>} deps.secrets the secret stores, one held LIST
 * @param {string} [deps.envOwner] this process's own DEV_SECRET_OWNER
 * @param {() => {owner?: string, secretOwner?: string}} deps.asking whose request is being served
 * @param {string | (() => string)} [deps.base] Jira's address, or what reads it (the cluster's `jiraBase` setting)
 */
export function jiraService({
  fetch, secrets, envOwner = '', asking = () => ({}), base: baseOf = '',
}) {
  const jiraTokens = atlassianToken({
    key: 'JIRA_TOKEN', secrets, envOwner, asking,
  });

  /** Where Jira is, or the 400 that names the setting: there is no default Jira. */
  function jiraBaseNow() {
    const base = typeof baseOf === 'function' ? baseOf() : baseOf;

    if (!base) {
      throw failure(400, `Jira is not connected: ${ devSettingsMissing('jiraBase') }`);
    }

    return base;
  }

  /** The caller's token, or the 400 that has said what to do about it since the harness. */
  async function jiraBearer() {
    const token = await jiraTokens.token();

    if (!token) {
      throw failure(400, 'No Jira token. Connect Jira when Workbench asks for it.');
    }

    return token;
  }

  /**
   * POST /jira/rest: one call, `{method, path, body?, timeoutMs?}`, where `path` is everything after
   * the host and starts with `/rest/`. Answers `{status, body}` whatever Jira's status was - dev-api
   * decides what a 404 means, as it did when it made the call itself - with `body` Jira's JSON, null
   * for a 204 (a transition), or its text when it is not JSON.
   */
  async function jiraRest(asked) {
    const method = String(asked?.method || 'GET').toUpperCase();
    const base = jiraBaseNow();
    const apiPath = atlassianRestPath(asked?.path, base, 'Only Jira REST paths can be proxied.');

    if (!JIRA_METHODS.includes(method)) {
      throw failure(400, `${ method } is not passed to Jira; ${ JIRA_METHODS.join(', ') } are.`);
    }
    const token = await jiraBearer();
    const sent = asked?.body;
    const response = await fetch(`${ base }${ apiPath }`, {
      method,
      signal:  AbortSignal.timeout(Math.min(Number(asked?.timeoutMs) || 60_000, JIRA_CALL_MAX_MS)),
      headers: {
        authorization: `Bearer ${ token }`,
        accept:        'application/json',
        ...(sent !== undefined && sent !== null ? { 'content-type': 'application/json' } : {}),
      },
      body: sent !== undefined && sent !== null ? JSON.stringify(sent) : undefined,
    });

    return { status: response.status, body: await atlassianBody(response) };
  }

  /**
   * GET /jira/attachments/{id}: one attachment's bytes, for the server to stream. Jira names where
   * they are in the attachment's own record, and they are fetched with the token only from Jira's
   * own origin: a record pointing anywhere else would otherwise be handed the token.
   *
   * Answers `{response, type, name}`; a refusal is thrown with Jira's status.
   */
  async function jiraAttachment(id) {
    if (!/^\d{1,20}$/.test(String(id || ''))) {
      throw failure(400, 'An attachment\'s id is a number.');
    }
    const base = jiraBaseNow();
    const token = await jiraBearer();
    const record = await fetch(`${ base }/rest/api/2/attachment/${ id }`, {
      headers: { authorization: `Bearer ${ token }`, accept: 'application/json' },
      signal:  AbortSignal.timeout(60_000),
    });
    const meta = await atlassianBody(record);

    if (!record.ok) {
      throw failure(record.status, `Jira answered ${ record.status }: ${ (typeof meta === 'string' ? meta : JSON.stringify(meta ?? '')).slice(0, 300) }`);
    }
    let at = null;

    try {
      at = new URL(String(meta?.content || ''));
    } catch { /* not a URL: refused below */ }
    if (!at || at.origin !== new URL(base).origin) {
      throw failure(502, 'Jira named a place for that attachment\'s bytes that is not Jira; they are not fetched with the token.');
    }
    const response = await fetch(at.href, {
      headers: { authorization: `Bearer ${ token }` },
      signal:  AbortSignal.timeout(JIRA_CALL_MAX_MS),
    });

    if (!response.ok || !response.body) {
      await response.body?.cancel?.().catch?.(() => {});

      throw failure(response.status || 502, `Jira answered ${ response.status } for that attachment.`);
    }

    return { response, type: String(meta?.mimeType || '') || response.headers.get('content-type') || 'application/octet-stream', name: String(meta?.filename || '') };
  }

  /**
   * POST /jira/issues/{key}/attachments?name=: one file onto an issue, its bytes as the request's
   * body. Multipart, as Jira's attachment API wants it, so the content type carries the boundary
   * fetch makes; and with the no-check header, without which Jira refuses an upload as XSRF.
   * Answers `{status, body}` as the REST call does.
   */
  async function jiraAttach(key, name, bytes) {
    const issue = jiraIssueKey(key);
    const filename = jiraFileName(name);

    if (!bytes?.length) {
      throw failure(400, 'An attachment needs its bytes as the body.');
    }
    if (bytes.length > JIRA_ATTACHMENT_MAX_BYTES) {
      throw failure(413, `${ filename } is ${ bytes.length } bytes; at most ${ JIRA_ATTACHMENT_MAX_BYTES } go onto a ticket from here.`);
    }
    const base = jiraBaseNow();
    const token = await jiraBearer();
    const form = new FormData();

    form.append('file', new Blob([bytes]), filename);
    const response = await fetch(`${ base }/rest/api/2/issue/${ issue }/attachments`, {
      method:  'POST',
      headers: { authorization: `Bearer ${ token }`, 'X-Atlassian-Token': 'no-check' },
      body:    form,
      signal:  AbortSignal.timeout(JIRA_CALL_MAX_MS),
    });

    return { status: response.status, body: await atlassianBody(response) };
  }

  return {
    get base() {
      return typeof baseOf === 'function' ? baseOf() : baseOf;
    },
    tokens:     jiraTokens.values,
    rest:       jiraRest,
    attachment: jiraAttachment,
    attach:     jiraAttach,
  };
}
