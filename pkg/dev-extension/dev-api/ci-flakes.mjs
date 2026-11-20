/**
 * A pull request's CI as a verdict, and the flaky tests everybody knows about (2026-11-20).
 *
 * Reruns were done by hand ("rerun until it passes", the Kubewarden install three times), then by the
 * agents' ci-watch.mjs with its own known-flakes.json beside it - which the review panel's Restart CI could
 * not see, so the person and the agents each judged the same red check on their own. This is the one
 * registry (dev-api's ConfigMap, seeded with what known-flakes.json held) and the one reading of a red
 * check: the failing assertion pulled from its job's log by the pattern ci-watch.mjs uses, and whether a
 * known flake matches its job and that assertion. The CI calls and the registry's storage are server.mjs's.
 */

/** What known-flakes.json held when the registry moved here, so a fresh one knows what the skills did. */
export const CI_FLAKES_SEED = [{
  id:          'kubewarden-install',
  job:         '^e2e-test \\(.*@extensions',
  assertion:   'col-badge-state-formatter.*Active|Should install Kubewarden',
  note:        'Kubewarden extension install: the rancher-extensions repo (github.com/rancher/ui-plugin-charts) is still Downloading after a minute while the badge wait is 10s. Rancher\'s server-side git clone, not the PR. Failed 5 of 12 master pushes on 2026-11-18.',
  reruns:      0,
  lastRerunAt: '',
  lastPr:      '',
}];

/** The lines of a failed job's log that say what failed: ci-watch.mjs's pattern, so both read a failure alike. */
const CI_ASSERTION = /(AssertionError: .{0,160}|\d+\) "before all" hook for "[^"]+"|✖ +\S+\.spec\.ts|Error: .{0,160}|FAIL .{0,120})/g;

/** A job log's failing assertions, the first four, as one line; '' for a log that names none. */
export function ciAssertionText(log) {
  const text = String(log || '').replace(/\x1b\[[0-9;]*m/g, ''); // eslint-disable-line no-control-regex

  return [...new Set((text.match(CI_ASSERTION) || []).map((s) => s.trim()))].slice(0, 4).join(' | ');
}

function ciPattern(source) {
  try {
    return new RegExp(source);
  } catch {
    return null;
  }
}

/** The known flake a failing check is, by its job's name and its assertion; null for none. */
export function ciFlakeMatch(flakes, name, assertion) {
  return (flakes || []).find((f) => {
    const job = ciPattern(f.job);
    const said = ciPattern(f.assertion);

    return job && said && job.test(String(name || '')) && said.test(String(assertion || ''));
  }) || null;
}

/** Why an entry cannot go in the registry, or '' when it can: both patterns compile, and are short enough to read. */
export function ciFlakeInvalid(entry) {
  for (const key of ['job', 'assertion']) {
    const source = String(entry?.[key] || '');

    if (!source || source.length > 300) {
      return `\`${ key }\` is a regular expression of 1 to 300 characters.`;
    }
    if (!ciPattern(source)) {
      return `\`${ key }\` is not a regular expression that compiles: ${ source }`;
    }
  }
  if (String(entry?.note || '').length > 1000) {
    return '`note` is 1000 characters at most.';
  }

  return '';
}

/** The run behind a check's link, for a rerun of its failed jobs. */
export function ciRunOf(url) {
  return (/\/actions\/runs\/(\d+)/.exec(String(url || '')) || [])[1] || '';
}

/**
 * The verdict: `failing` (with whether every red check is a known flake), `pending`, `green`, or `none` for
 * a commit with no checks. `counts` is the store's {pending, failing, total}; `failing` the red checks, each
 * with its `assertion` and `flake` already read.
 */
export function ciVerdictOf(counts, failing = []) {
  const c = counts || {};

  if ((c.failing || 0) > 0 || failing.length) {
    return {
      state: 'failing', flakesOnly: failing.length > 0 && failing.every((f) => f.flake), pending: c.pending || 0, total: c.total || 0,
    };
  }
  if ((c.pending || 0) > 0) {
    return {
      state: 'pending', flakesOnly: false, pending: c.pending, total: c.total || 0,
    };
  }

  return {
    state: (c.total || 0) > 0 ? 'green' : 'none', flakesOnly: false, pending: 0, total: c.total || 0,
  };
}
