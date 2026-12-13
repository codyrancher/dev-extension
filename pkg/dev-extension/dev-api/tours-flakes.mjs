// Guided tours (dev-tours ConfigMap) and CI known-flakes / verdict / rerun store (dev-ci-flakes ConfigMap).
// Extracted from dev-api/server.mjs so both stores can be tested directly and bundled via server-bundle.mjs.

import {
  CI_FLAKES_SEED, ciAssertionText, ciFlakeMatch, ciFlakeInvalid, ciRunOf, ciVerdictOf,
} from './ci-flakes.mjs';

export const TOURS_DOC = 'dev-tours';
export const TOUR_MAX = 96 * 1024;

export const CI_FLAKES_DOC = 'dev-ci-flakes';
export const CI_FLAKES_KEY = 'flakes.json';

/** Guided tours store over `dev-tours` ConfigMap. */
export function toursStoreFor({
  k8s, namespace, readDoc, writeDoc, failure, hubPublish,
}) {
  /** GET /tours: what is there to play, newest saved first. */
  async function tours() {
    let map;

    try {
      map = await k8s(`/api/v1/namespaces/${ namespace }/configmaps/${ TOURS_DOC }`);
    } catch (e) {
      if (e.status === 404) {
        return [];
      }
      throw e;
    }

    return Object.values(map.data || {}).map((v) => {
      try {
        return JSON.parse(v);
      } catch {
        return null;
      }
    }).filter((t) => t?.id).map((t) => ({
      id: t.id, title: t.title, summary: t.summary || '', channel: t.channel || 'any', about: t.about || null, steps: (t.steps || []).length, saved: t.saved || null,
    })).sort((a, b) => String(b.saved?.at || '').localeCompare(String(a.saved?.at || '')));
  }

  async function tourRead(id) {
    const tour = await readDoc(TOURS_DOC, `${ id }.json`);

    if (!tour) {
      throw failure(404, `No tour ${ id } on this Rancher.`);
    }

    return tour;
  }

  /** PUT /tours/<id>: a tour of that id saved, or replaced. */
  async function tourSave(id, body) {
    const size = JSON.stringify(body ?? null).length;

    if (!body || typeof body !== 'object' || body.id !== id || body.format !== 1 || !Array.isArray(body.steps) || !body.steps.length) {
      throw failure(400, 'A tour is { format: 1, id: the one in the path, title, steps: [...] }.');
    }
    if (size > TOUR_MAX) {
      throw failure(400, `The tour is ${ size } bytes; at most ${ TOUR_MAX }.`);
    }
    const kept = { ...body, saved: { at: new Date().toISOString() } };

    await writeDoc(TOURS_DOC, `${ id }.json`, kept, { 'dev.rancher.io/kind': 'tours' });
    hubPublish((path) => path === '/tours' || path === `/tours/${ id }`);

    return { id, saved: kept.saved };
  }

  return { tours, tourRead, tourSave };
}

/** CI known-flakes registry, PR CI verdict, and rerun-failed-jobs store over `dev-ci-flakes`. */
export function ciFlakesStoreFor({
  readDoc, writeDoc, heldFor, failure, defaultRepo, githubCall, ciFailures, ciFailureLog, ghWrite,
}) {
  const ciFlakesHeld = heldFor(5 * 60_000, () => readDoc(CI_FLAKES_DOC, CI_FLAKES_KEY));
  /** A finished job's failing assertions: its log does not change, so it is read once. */
  const ciAssertions = new Map();

  async function ciFlakes() {
    const doc = await ciFlakesHeld.get().catch(() => null);

    return Array.isArray(doc?.flakes) ? doc.flakes : CI_FLAKES_SEED;
  }

  async function ciFlakesWrite(flakes) {
    await writeDoc(CI_FLAKES_DOC, CI_FLAKES_KEY, { flakes });
    ciFlakesHeld.put({ flakes });

    return flakes;
  }

  /** POST /ci/flakes: `{ job, assertion, note }`, two regular expressions and why it is not the PR's. */
  async function ciFlakeAdd(body = {}) {
    const invalid = ciFlakeInvalid(body);

    if (invalid) {
      throw failure(400, invalid);
    }
    const flakes = await ciFlakes();
    const id = String(body.id || body.note || body.job).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'flake';
    const entry = {
      id:          flakes.some((f) => f.id === id) ? `${ id }-${ Date.now().toString(36) }` : id,
      job:         String(body.job),
      assertion:   String(body.assertion),
      note:        String(body.note || ''),
      reruns:      0,
      lastRerunAt: '',
      lastPr:      '',
    };

    await ciFlakesWrite([...flakes, entry]);

    return entry;
  }

  /** POST /ci/flakes/{id}/seen: `{ repo, pr }`, counted each time it is rerun, so the registry says how flaky. */
  async function ciFlakeSeen(id, body = {}) {
    const flakes = await ciFlakes();
    const flake = flakes.find((f) => f.id === id);

    if (!flake) {
      throw failure(404, `No known flake is called ${ id }.`);
    }
    const at = new Date().toISOString();
    const pr = body.pr ? `${ body.repo || defaultRepo }#${ Number(body.pr) }` : '';

    await ciFlakesWrite(flakes.map((f) => (f.id === id ? {
      ...f, reruns: (Number(f.reruns) || 0) + 1, lastRerunAt: at, lastPr: pr || f.lastPr,
    } : f)));

    return { id, reruns: (Number(flake.reruns) || 0) + 1 };
  }

  /**
   * GET /my-work/pr/{n}/ci/verdict: green, pending, failing or none, and each red check with its failing
   * assertion (from its job's log) and the known flake it is, if it is one.
   */
  async function ciVerdict(repo, num) {
    const [item, red, flakes] = await Promise.all([
      githubCall(`/github/items/${ repo }/${ num }?kind=pr`),
      ciFailures(repo, num),
      ciFlakes(),
    ]);
    const failing = await Promise.all((red?.checks || []).map(async(check) => {
      let assertion = check.jobId ? ciAssertions.get(check.jobId) : undefined;

      if (assertion === undefined && check.jobId) {
        assertion = ciAssertionText((await ciFailureLog(repo, num, check.id).catch(() => null))?.text);
        if (ciAssertions.size > 500) {
          ciAssertions.delete(ciAssertions.keys().next().value);
        }
        ciAssertions.set(check.jobId, assertion);
      }
      const flake = ciFlakeMatch(flakes, check.name, assertion || '');

      return {
        id: check.id, name: check.name, url: check.url, jobId: check.jobId || null, run: ciRunOf(check.url), assertion: assertion || '', flake: flake ? { id: flake.id, note: flake.note } : null,
      };
    }));

    return {
      pr: num, sha: red?.sha || item?.detail?.meta?.headSha || '', ...ciVerdictOf(item?.detail?.meta?.ci, failing), failing,
    };
  }

  /** POST /my-work/pr/{n}/ci/rerun: `{ flakesOnly? }` - the failed jobs of each run behind a red check, run again. */
  async function ciRerun(repo, num, body = {}) {
    const verdict = await ciVerdict(repo, num);
    const chosen = verdict.failing.filter((f) => f.run && (!body.flakesOnly || f.flake));
    const runs = [...new Set(chosen.map((f) => f.run))];

    for (const run of runs) {
      await ghWrite({
        method: 'POST', path: `/repos/${ repo }/actions/runs/${ run }/rerun-failed-jobs`, body: {}, item: { repo, number: Number(num) },
      });
    }
    for (const id of new Set(chosen.map((f) => f.flake?.id).filter(Boolean))) {
      await ciFlakeSeen(id, { repo, pr: num }).catch(() => {});
    }

    return { rerun: runs, checks: chosen.map((f) => f.name), flakes: chosen.filter((f) => f.flake).length };
  }

  return {
    ciFlakes, ciFlakesWrite, ciFlakeAdd, ciFlakeSeen, ciVerdict, ciRerun,
  };
}
