// Updates on a Rancher with no release runner (onboarding P5, U12, U13, U24): the same checks, rollback and record as
// the owner's cluster, driven by the install record an administrator's press writes instead of by the runner.
//
// On the owner's cluster dev-api's release runner keeps the release's state on its disk and pushes it to the pages on
// `/live` (release-runner.mjs, release-verify.mjs). A Rancher that installed Dev from a chart site has no runner (no
// `extensionRepo` setting), so there the state lives in ConfigMap `dev-system/dev-release` itself, beside the install
// record (release-install.mjs) and the pin (release-pin.mjs), where an administrator's page reads it through Rancher:
//
//   verify    the release being checked, in the shape /live's `release` has (state, version, install, checks,
//             deadline, rollback), plus `rows`: each service's check in a person's terms, with the pod's reason
//   good      the last version whose checks passed here
//   history   what ran here and how it ended, newest last (U24): `[{ version, outcome, at, from, why, by }]`
//   listed    the versions the chart repository listed when the update was pressed: what a rollback may go back to,
//             since dev-api never reads the chart site (U1)
//   hold      `choice` while a person has paused updates by going back (U29 to U31), with `holdBy`; '' otherwise
//
// dev-api's Lease holder steps it (server.mjs, releaseTrackLook) with release-verify.mjs's rules, unchanged: the four
// checks, ten minutes from the first page of the release, the pin to the last good release, an administrator's page
// installing it back as the person. The page reads it (release-updates.ts) and draws it in plain words
// (release-updates.mjs).
//
// Shared by dev-api and the page, so plain JavaScript; every top-level name starts with `releaseTrack` or
// `RELEASE_TRACK_`.

export const RELEASE_TRACK_VERIFY = 'verify';
export const RELEASE_TRACK_GOOD = 'good';
export const RELEASE_TRACK_HISTORY = 'history';
export const RELEASE_TRACK_LISTED = 'listed';
export const RELEASE_TRACK_HOLD = 'hold';
export const RELEASE_TRACK_HOLD_BY = 'holdBy';

/** How many history entries are kept. */
export const RELEASE_TRACK_HISTORY_MAX = 40;

/** States a release ends in: nothing more is looked at until the next press. */
export const RELEASE_TRACK_DONE = ['verified', 'rolled-back', 'rollback-failed', 'unverified', 'install-failed', 'superseded'];

/** The four services a person reads a row for (the design's 2.3): the row's id, its pods' `app` label and namespace. */
export const RELEASE_TRACK_ROWS = [
  { id: 'devApi', app: 'dev-api', namespace: 'dev-system' },
  { id: 'extApi', app: 'external-services-api', namespace: 'dev-system' },
  { id: 'pageData', app: 'ui-aggregator-api', namespace: 'dev-system' },
  { id: 'agent', app: 'agent', namespace: 'dev-agents' },
];

const RELEASE_TRACK_VERSION = /^\d+\.\d+\.\d+$/;

function releaseTrackJson(text, fallback) {
  try {
    const value = JSON.parse(String(text || ''));

    return value && typeof value === 'object' ? value : fallback;
  } catch {
    return fallback;
  }
}

/** The tracking keys of a read of dev-release (null when there is none). */
export function releaseTrackOf(configMap) {
  const data = configMap?.data || {};
  const verify = releaseTrackJson(data[RELEASE_TRACK_VERIFY], null);
  const history = releaseTrackJson(data[RELEASE_TRACK_HISTORY], []);
  const listed = releaseTrackJson(data[RELEASE_TRACK_LISTED], []);

  return {
    verify:  verify && RELEASE_TRACK_VERSION.test(String(verify.version || '')) ? verify : null,
    good:    RELEASE_TRACK_VERSION.test(String(data[RELEASE_TRACK_GOOD] || '')) ? String(data[RELEASE_TRACK_GOOD]) : '',
    history: Array.isArray(history) ? history.filter((h) => h && RELEASE_TRACK_VERSION.test(String(h.version || ''))) : [],
    listed:  Array.isArray(listed) ? listed.map(String).filter((v) => RELEASE_TRACK_VERSION.test(v)) : [],
    hold:    String(data[RELEASE_TRACK_HOLD] || '') === 'choice' && String(data.pin || '').trim() ? 'choice' : '',
    holdBy:  String(data[RELEASE_TRACK_HOLD_BY] || ''),
  };
}

/**
 * The release the install record stands for, in /live's shape, for release-verify.mjs's releaseVerifyNext: the
 * tracked one when it is the same cycle (the same claim, `startedAt`), else a new one. Null with no record.
 *   - a release pressed (purpose `release`): `{ state: 'installing', version }`;
 *   - a rollback the checks asked for: the tracked release, whose `rollback.to` the record installs;
 *   - a person going back (purpose `rollback` that no rollback asked for): `{ state: 'rolling-back', version: the
 *     version left, rollback: { to, chosen: true } }`.
 */
export function releaseTrackRelease({ record = null, verify = null } = {}) {
  if (!record) {
    return null;
  }
  const cycle = String(record.startedAt || '');

  if (record.purpose === 'release') {
    // The same press: carried on, a rollback its checks asked for included.
    if (verify && verify.version === record.version && verify.cycle === cycle) {
      return verify;
    }

    return {
      state: 'installing', version: record.version, cycle, from: record.from || '', startedAt: cycle,
    };
  }
  if (verify && verify.rollback?.to === record.version && (verify.rollbackCycle === cycle || !verify.rollbackCycle)) {
    return { ...verify, rollbackCycle: cycle };
  }

  return {
    state: 'rolling-back', version: record.from || '', cycle, rollbackCycle: cycle, from: record.from || '', startedAt: cycle, rollback: { to: record.version, reason: 'chosen', at: cycle, chosen: true },
  };
}

/** The pod's own words for why it is not serving, from a pod list: `{ reason, message }`, '' when it says nothing. */
export function releaseTrackPodReason(pods) {
  for (const pod of pods || []) {
    if (pod?.metadata?.deletionTimestamp) {
      continue;
    }
    for (const c of pod?.status?.containerStatuses || []) {
      const waiting = c?.state?.waiting;
      const last = c?.lastState?.terminated;

      if (waiting?.reason && waiting.reason !== 'ContainerCreating') {
        const exit = last ? ` (exit ${ last.exitCode }${ last.reason ? `, ${ last.reason }` : '' })` : '';

        return { reason: String(waiting.reason), message: `${ waiting.reason }${ exit }${ waiting.message ? `: ${ String(waiting.message).slice(0, 240) }` : '' }` };
      }
      if (!c?.ready && c?.state?.running && c.restartCount > 0 && last) {
        return { reason: 'NotReady', message: `restarted ${ c.restartCount } times, last ${ last.reason || `exit ${ last.exitCode }` }` };
      }
      if (!c?.ready && c?.state?.running) {
        return { reason: 'NeverReady', message: `running since ${ c.state.running.startedAt || 'it started' }, never ready` };
      }
    }
    const unschedulable = (pod?.status?.conditions || []).find((x) => x.type === 'PodScheduled' && x.status === 'False');

    if (unschedulable) {
      return { reason: 'Unschedulable', message: String(unschedulable.message || unschedulable.reason || '').slice(0, 240) };
    }
  }

  return { reason: '', message: '' };
}

/** What a held restart of agents-api waits for (`{ busy }`, null when its replies cannot be counted), as a person reads it. */
export function releaseTrackHeldWords({ busy }) {
  return `Waiting for ${ busy === null ? 'any running replies' : `${ busy } ${ busy === 1 ? 'reply' : 'replies' }` } to finish before the chat service restarts`;
}

/**
 * Whether agents-api runs the seed its ConfigMap holds now, by the sum of the files it started from (`loaded`) and the
 * ConfigMap's (`held`). Its own word that the mount has not moved on is not enough: the node brings a new ConfigMap into
 * the pod up to a minute or two after it was written, and until then the last release's seed is the one mounted (V47).
 */
export function releaseTrackSeedTaken(seed) {
  return !!seed?.ok && !/^stale /.test(String(seed.seed || '')) && !!seed.sum?.loaded && seed.sum.loaded === seed.sum.held;
}

/**
 * Each row's check for `version` from release-verify.mjs's facts (`labels`, `devApi`, `aggregator`, `seed`) and the
 * pods' reasons (`reasons`, by row id), with when each first passed (`before`, the rows as last written).
 */
export function releaseTrackRows(version, facts, before = {}, now = Date.now()) {
  const f = facts || {};
  const labels = f.labels || {};
  const ready = (f.devApi || []).filter((p) => p.ready);
  const at = new Date(now).toISOString();
  const ok = {
    devApi:   labels['dev-api'] === version && ready.length > 0 && ready.every((p) => p.release === version),
    extApi:   labels['external-services-api'] === version,
    pageData: labels['ui-aggregator-api'] === version && !!f.aggregator?.ready && f.aggregator?.release === version,
    agent:    releaseTrackSeedTaken(f.seed),
  };
  // What each check saw, quoted under a row that fails: the source's label, and what the pods answer as.
  const said = {
    devApi:   `source ${ labels['dev-api'] || '-' }; ${ ready.map((p) => `${ p.pod } ${ p.release || '-' }`).join(', ') || 'no pod ready' }`,
    extApi:   `source ${ labels['external-services-api'] || '-' }`,
    pageData: `source ${ labels['ui-aggregator-api'] || '-' }; ${ f.aggregator?.error || `answers ${ f.aggregator?.release || '-' }${ f.aggregator?.ready ? '' : ', not ready' }` }`,
    agent:    f.seed?.ok ? String(f.seed?.seed || '') : `not answering ${ f.seed?.error || '' }`,
  };
  const rows = {};

  for (const row of RELEASE_TRACK_ROWS) {
    const was = before?.[row.id] || {};
    const reason = f.reasons?.[row.id] || { reason: '', message: '' };

    rows[row.id] = {
      ok: ok[row.id], said: said[row.id], reason: ok[row.id] ? '' : reason.reason, message: ok[row.id] ? '' : reason.message, doneAt: ok[row.id] ? (was.doneAt || at) : '',
    };
  }

  // Its page says what the row waits for, rather than that it is late.
  if (!ok.agent && f.seed?.held) {
    rows.agent.waits = releaseTrackHeldWords(f.seed.held);
  } else if (!ok.agent && f.seed?.ok && !/^stale /.test(String(f.seed.seed || ''))) {
    rows.agent.waits = 'Waiting for the new files to reach the chat service';
  }

  return rows;
}

/** The history with one entry more, newest last, the oldest dropped past RELEASE_TRACK_HISTORY_MAX. */
export function releaseTrackHistoryAdd(history, entry) {
  return [...(history || []), entry].slice(-RELEASE_TRACK_HISTORY_MAX);
}

/**
 * dev-release's data after one look, from what it was (`data`), the release looked at and release-verify.mjs's answer
 * (`next`, from releaseVerifyNext), the rows (null when the facts were not read) and the record: or null when nothing
 * changed. The history gains an entry when the release ends, once.
 */
export function releaseTrackApply({
  data = {}, release, next, rows = null, record = null, now = Date.now(),
}) {
  const track = releaseTrackOf({ data });
  const verify = {
    ...release, ...next.release, ...(rows ? { rows } : {}),
  };

  // The rows that failed are kept as they were when the rollback began: the rows go on to check the version gone
  // back to, and a person still reads which service failed and why.
  if (verify.state === 'rolling-back' && release.state !== 'rolling-back' && !verify.rollback?.chosen) {
    verify.failedRows = release.rows || rows || {};
  }
  const out = { ...data, [RELEASE_TRACK_VERIFY]: JSON.stringify(verify) };
  const at = new Date(now).toISOString();

  if (next.pin) {
    Object.assign(out, {
      pin: next.pin.pin, reason: next.pin.reason, at: next.pin.at, [RELEASE_TRACK_HOLD]: '', [RELEASE_TRACK_HOLD_BY]: '',
    });
  }
  if (next.clearPin) {
    Object.assign(out, {
      pin: '', reason: `cleared: ${ verify.version } passed its checks`, at, [RELEASE_TRACK_HOLD]: '', [RELEASE_TRACK_HOLD_BY]: '',
    });
  }
  if (next.good) {
    out[RELEASE_TRACK_GOOD] = next.good;
  }
  const ended = RELEASE_TRACK_DONE.includes(verify.state) && !(track.verify && track.verify.cycle === verify.cycle && track.verify.state === verify.state && (track.verify.rollbackCycle || '') === (verify.rollbackCycle || ''));

  if (ended) {
    let history = track.history;
    // A rollback's rows check the version gone back to by the time it ends: which service failed is in failedRows.
    const failing = Object.entries(verify.failedRows || verify.rows || {}).filter(([, r]) => !r.ok).map(([id]) => id);

    if (verify.state === 'verified') {
      history = releaseTrackHistoryAdd(history, {
        version: verify.version, outcome: 'verified', at, from: verify.from || record?.from || '', why: '', by: '',
      });
    } else if (verify.state === 'rolled-back') {
      const chosen = !!verify.rollback?.chosen;

      history = releaseTrackHistoryAdd(history, {
        version: verify.version, outcome: chosen ? 'left' : 'rolled-back', at: verify.rollback?.at || at, from: '', why: chosen ? '' : failing.join(','), by: chosen ? (data[RELEASE_TRACK_HOLD_BY] || '') : '',
      });
      history = releaseTrackHistoryAdd(history, {
        version: verify.rollback?.to || '', outcome: 'returned', at, from: verify.version, why: '', by: '',
      });
    } else {
      history = releaseTrackHistoryAdd(history, {
        version: verify.state === 'rollback-failed' ? (verify.rollback?.to || verify.version) : verify.version, outcome: verify.state, at, from: verify.from || '', why: failing.join(','), by: '',
      });
    }
    out[RELEASE_TRACK_HISTORY] = JSON.stringify(history);
  }
  const same = Object.keys(out).length === Object.keys(data || {}).length && Object.entries(out).every(([k, v]) => data[k] === v);

  return same ? null : out;
}

/** Whether a look is wanted soon: a release between a press and its end. */
export function releaseTrackActive(configMap) {
  const record = configMap?.data?.install ? releaseTrackJson(configMap.data.install, null) : null;
  const verify = releaseTrackOf(configMap).verify;

  if (!record) {
    return false;
  }
  if (!verify) {
    return true;
  }

  return !RELEASE_TRACK_DONE.includes(verify.state) || (verify.cycle !== record.startedAt && verify.rollbackCycle !== record.startedAt);
}

