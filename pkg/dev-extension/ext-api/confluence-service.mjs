// external-services-api's Confluence: the token, the client, and what an agent asks of it.
//
// Step B2 of the data-model refactor (agents/docs/data-model/refactor-plan.md) moved all of this out of
// dev-api. The Confluence it reaches is a Confluence *Server*, its token a bearer token read from the
// per-person stores by the rule every reader shares (atlassian.mjs), and it is only ever read: what
// was asked for is the agents looking things up in the docs.
//
// Whole rather than narrow, unlike Jira (jira-service.mjs). Nothing of Confluence's touches dev-api's
// disk or its loops - a search and a page are Confluence's answer made readable (confluence.mjs) -
// so the routes are served here as dev-api served them, and dev-api's `/confluence/*` pass them on
// with nothing of their own left behind: `GET /confluence/search`, `GET /confluence/pages/{id}`,
// and `GET /confluence/rest?path=` for the rest of the API.
//
// A factory, so the tests run it against a fake Confluence. Inlined into server.mjs, so its
// top-level names start with `confluence`/`CONFLUENCE`.
import { failure } from './github-service.mjs';
import { atlassianToken, atlassianRestPath } from './atlassian.mjs';
import { searchCql, searchLimit, searchResult, pageAnswer } from './confluence.mjs';
import { devSettingsMissing } from '../dev-settings.mjs';

/**
 * @param {object} deps
 * @param {Function} deps.fetch the outbound fetch, counted by the server
 * @param {() => Promise<{items: object[]}>} deps.secrets the secret stores, one held LIST
 * @param {string} [deps.envOwner] this process's own DEV_SECRET_OWNER
 * @param {() => {owner?: string, secretOwner?: string}} deps.asking whose request is being served
 * @param {string | (() => string)} [deps.base] Confluence's address, or what reads it (the `confluenceBase` setting)
 */
export function confluenceService({
  fetch, secrets, envOwner = '', asking = () => ({}), base: baseOf = '',
}) {
  /** Where Confluence is, or the 400 that names the setting: there is no default Confluence. */
  function confluenceBaseNow() {
    const base = typeof baseOf === 'function' ? baseOf() : baseOf;

    if (!base) {
      throw failure(400, `Confluence is not connected: ${ devSettingsMissing('confluenceBase') }`);
    }

    return base;
  }

  const confluenceTokens = atlassianToken({
    key: 'CONFLUENCE_TOKEN', secrets, envOwner, asking,
  });

  /**
   * GET /confluence/rest?path=: one GET of Confluence's own API, answered with its JSON. Confluence's
   * refusal is thrown with its status and what it said, as dev-api's confluenceFetch threw it.
   */
  async function confluenceGet(pathAndQuery) {
    const base = confluenceBaseNow();
    const apiPath = atlassianRestPath(pathAndQuery, base, 'Only Confluence REST paths can be proxied.');
    const token = await confluenceTokens.token();

    if (!token) {
      throw failure(400, 'No Confluence token. Connect Confluence when Workbench asks for it.');
    }
    const answer = await fetch(`${ base }${ apiPath }`, {
      headers: { authorization: `Bearer ${ token }`, accept: 'application/json' },
      signal:  AbortSignal.timeout(60_000),
    });

    if (!answer.ok) {
      throw failure(answer.status, `Confluence answered ${ answer.status }: ${ (await answer.text()).slice(0, 300) }`);
    }

    return answer.json();
  }

  /** GET /confluence/search: `?q=` words (`&space=`, `&type=blogpost`, `&limit=`) or `?cql=`. */
  async function confluenceSearch(params) {
    const cql = searchCql(params);

    if (!cql) {
      throw failure(400, 'Say what to search for: ?q=<words>, optionally &space=<KEY>, or ?cql=<CQL>.');
    }
    const found = await confluenceGet(`/rest/api/content/search?cql=${ encodeURIComponent(cql) }&limit=${ searchLimit(params) }&expand=space,version`);
    const base = confluenceBaseNow();

    return { cql, total: Number(found?.totalSize ?? found?.size ?? 0), results: (found?.results || []).map((item) => searchResult(item, base)) };
  }

  /** GET /confluence/pages/{id}: one page, as text. */
  async function confluencePage(id) {
    if (!/^\d{1,20}$/.test(String(id || ''))) {
      throw failure(400, 'A page\'s id is a number.');
    }

    const page = await confluenceGet(`/rest/api/content/${ id }?expand=body.view,space,version,ancestors`);

    return pageAnswer(page, confluenceBaseNow());
  }

  return {
    get base() {
      return typeof baseOf === 'function' ? baseOf() : baseOf;
    },
    tokens: confluenceTokens.values,
    rest:   confluenceGet,
    search: confluenceSearch,
    page:   confluencePage,
  };
}
