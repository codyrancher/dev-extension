// The release dev-api's runner is on, as the Dev menu's Live section draws it (agents/docs/live-dev/plan.md, Phases 5b and 5c,
// and "Always on"): from /live's `release`, its build, its install by an admin page, the checks after it, a rollback and
// the pin. It was the drawer's Ship view's until the Live tab went (the owner's word, 2026-11-16: the build is always
// on and an agent ships when the person asks, by POST /live/shipped); LiveMenu.vue draws it now.
//
// Pure: it imports nothing.

/** The end of the release Job's log the view keeps: its outcome and the failing tests' report fit. */
export const LIVE_RELEASE_LOG_LINES = 60;

/** How each of the Job's steps is named where the Live section lists them. */
const LIVE_RELEASE_STEPS = {
  fetch: 'fetch the commit', build: 'install, test, build', site: 'lay out the charts site', push: 'push charts',
};

/** How each of the runner's checks after the install is named where the Live section lists them (Phase 5c). */
const LIVE_RELEASE_CHECKS = {
  labels: 'source labels', 'dev-api': 'dev-api says it', aggregator: 'the aggregator says it', seed: 'agents-api\'s seed',
};

/**
 * The release's progress as the Live section draws it, from /live's `release` (dev-api's release runner): `{ state,
 * tone, title, detail, steps, log, busy, checks, install, pin }`. `busy` while a release is on its way (queued,
 * waiting, building, published, and since Phase 5c installing, checking or rolling back: one release in the cluster
 * at a time); `tone` the dot's colour, as the section's other dots.
 */
export function liveReleaseView(release) {
  const r = release && typeof release === 'object' ? release : {};
  const state = String(r.state || 'idle');
  const short = (sha) => String(sha || '').slice(0, 12);
  const version = String(r.version || '');
  const pending = r.pending || null;
  let title = 'Nothing shipped yet';
  let tone = 'off';

  if (state === 'queued') {
    title = `Shipped ${ short(pending?.sha) }: reading its version`;
    tone = 'busy';
  } else if (state === 'waiting') {
    title = `${ pending?.version || 'A release' } from ${ short(pending?.sha) } waits`;
    tone = 'busy';
  } else if (state === 'building') {
    title = `Building ${ version }${ r.step ? ` · ${ LIVE_RELEASE_STEPS[r.step] || r.step }` : '' }`;
    tone = 'busy';
  } else if (state === 'published') {
    title = `${ version } published`;
    tone = 'busy';
  } else if (state === 'ready') {
    title = `${ version } ready: an admin page installs it`;
    tone = 'busy';
  } else if (state === 'installing') {
    title = `Installing ${ version }`;
    tone = 'busy';
  } else if (state === 'verifying') {
    title = `${ version } installed · checking`;
    tone = 'busy';
  } else if (state === 'verified') {
    // Plain words (the notifications spec, 3.4): what stable is, and that it checked out.
    title = `Stable is ${ version }. All checks passed.`;
    tone = 'ok';
  } else if (state === 'rolling-back') {
    title = `${ version } failed its checks: rolling back to ${ r.rollback?.to || 'the last good release' }`;
    tone = 'failed';
  } else if (state === 'rolled-back') {
    title = `Rolled back to ${ r.rollback?.to || 'the last good release' }`;
    tone = 'failed';
  } else if (state === 'unverified') {
    title = `${ version } failed its checks: nothing to roll back to`;
    tone = 'failed';
  } else if (state === 'install-failed') {
    title = `${ version } was not installed`;
    tone = 'failed';
  } else if (state === 'rollback-failed') {
    title = `The rollback to ${ r.rollback?.to || 'the last good release' } failed`;
    tone = 'failed';
  } else if (state === 'superseded') {
    title = `${ version } was overtaken by a later release`;
    tone = 'off';
  } else if (state === 'failed') {
    title = `${ version } failed: nothing was published`;
    tone = 'failed';
  } else if (state === 'skipped' || state === 'dropped') {
    title = `Nothing published${ version ? ` for ${ version }` : '' }`;
    tone = 'off';
  }
  const detail = ['queued', 'waiting'].includes(state) ? String(pending?.why || '') : String(r.why || '');
  const lines = String(r.log || '').split('\n');
  const install = r.install && typeof r.install === 'object' ? r.install : null;

  return {
    state,
    tone,
    title,
    detail,
    sha:   short(['queued', 'waiting'].includes(state) ? pending?.sha : r.sha),
    job:   String(r.job || ''),
    where: r.namespace ? `${ r.job } in ${ r.namespace }` : '',
    steps: (Array.isArray(r.steps) ? r.steps : []).map((step) => ({ name: step.name, state: step.state, label: LIVE_RELEASE_STEPS[step.name] || step.name })),
    log:   ['building', 'failed', 'published', 'ready'].includes(state) ? lines.slice(-LIVE_RELEASE_LOG_LINES).join('\n') : '',
    busy:  ['queued', 'waiting', 'building', 'published', 'ready', 'installing', 'verifying', 'rolling-back'].includes(state),
    // Phase 5c: who installs it and how far it got, the checks after the install, and the pin as the runner last read it.
    install: install ? `${ install.purpose === 'rollback' ? 'Upgrade back to' : 'Install of' } ${ install.version }: ${ install.state }${ install.by ? ` by ${ install.by }` : '' }${ install.loadedAt ? `; first loaded ${ install.loadedAt }` : '' }` : '',
    checks:  (Array.isArray(r.checks) ? r.checks : []).map((c) => ({
      name: String(c.name), ok: !!c.ok, label: LIVE_RELEASE_CHECKS[c.name] || String(c.name), said: String(c.said || ''),
    })),
    pin: r.pin?.pin ? `Pinned to ${ r.pin.pin }${ r.pin.reason ? `: ${ r.pin.reason }` : '' }` : '',
  };
}

