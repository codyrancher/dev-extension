/**
 * A commit's checks as GitHub's pull request page shows them: the newest run of each, so a check that
 * failed and then passed - re-run, or run again by an edit to the description - is a pass. GitHub's
 * check-runs list keeps every run ever made on the commit, so counting them all leaves a fixed check
 * red for good.
 *
 * Shared by the GitHub store (the CI a pull request is shown with) and the page's Merge (its last look
 * at CI before merging), so the two cannot disagree: Merge refused a pull request as red while its
 * CI read passing beside the button.
 */

/** The newest run of each check, by name: a re-run replaces the run it re-ran. */
export function latestRuns(checkRuns) {
  const latest = new Map();

  for (const r of checkRuns?.check_runs || []) {
    const prev = latest.get(r.name);
    const at = r.completed_at || r.started_at || '';

    if (!prev || at >= (prev.completed_at || prev.started_at || '')) {
      latest.set(r.name, r);
    }
  }

  return [...latest.values()];
}

/** The checks on a commit as counts: what is still running, what came back red, and the first red one. */
export function ciFromRest(checkRuns, statuses) {
  const runs = latestRuns(checkRuns);
  const ctxs = new Map();

  for (const c of statuses?.statuses || []) {
    const prev = ctxs.get(c.context);

    if (!prev || (c.created_at || '') >= (prev.created_at || '')) {
      ctxs.set(c.context, c);
    }
  }

  if (!runs.length && !ctxs.size) {
    return null;
  }

  let pending = 0;
  let failing = 0;
  let total = 0;
  let failingUrl = null;

  for (const r of runs) {
    total++;
    if (r.status !== 'completed') {
      pending++;
    } else if (['failure', 'timed_out', 'startup_failure'].includes(r.conclusion)) {
      failing++;
      failingUrl = failingUrl || r.details_url || r.html_url || null;
    }
  }

  for (const c of ctxs.values()) {
    total++;
    if (c.state === 'pending') {
      pending++;
    } else if (['failure', 'error'].includes(c.state)) {
      failing++;
      failingUrl = failingUrl || c.target_url || null;
    }
  }

  return { pending, failing, total, failingUrl };
}
