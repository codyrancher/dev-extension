// After the install (agents/docs/live-dev/plan.md §8 and §9, "Phase 5c, as built"): the release runner's checks that each
// piece really took the release, the pin rollback when they fail, dev-api restoring its own source under a pin, and
// Ship's check that the experiment can commit at all.
//
// The rules, all here so the tests run them without a cluster:
//   - **The checks**, from the moment an admin tab records the release `installed` (release-install.mjs): the three
//     source ConfigMaps' `dev.rancher.io/version` labels, every Ready dev-api pod's `GET /`, the aggregator's
//     `/status.release`, and agents-api running the seed its ConfigMap holds (a page writes that before the services'
//     sources, main.ts). All passing is `verified`. They fail only once a page of the release has finished its
//     installers (`ranAt`), or RELEASE_VERIFY_RAN_MS after it loaded, and RELEASE_VERIFY_MS has gone by since: no tab
//     reloads by itself (decision 6), so a release no page has loaded is waiting, not broken. A held restart of
//     agents-api adds RELEASE_VERIFY_HELD_MS.
//   - **The rollback**, when they fail: the pin is written to the last good release (the newest the runner verified,
//     else the release whose tab installed this one, which carries the hand-off and so honours the pin), with the
//     reason; an admin tab upgrades the UIPlugin back to it as the person (dev-api gains no catalog rights); the
//     pinned release's first page puts its sources back over the later stamps; the same checks then say it took.
//   - **dev-api's own source** is put back by the dev-api still serving it, from its copy under
//     `/dev-workspaces/.release/<version>/dev-api/`, when the pin names its release and no pod of a newer template is
//     Ready: the successor never became Ready, and the old pod is the one left serving (RollingUpdate, maxUnavailable
//     0). It writes the ConfigMap straight to the apiserver, so Rancher's 1 MiB proxy limit does not apply.
//   - **Ship** stops before anything is sent when the experiment's checkout has no commit email: its agent would only
//     find out at the commit, after five minutes of tests.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs: every top-level name starts with `releaseVerify` or
// `RELEASE_VERIFY_`, and nothing is imported but local modules.
import { RELEASE_COPY_SERVICES, RELEASE_COPY_VERSION, releaseCopyCompare } from './release-copies.mjs';
import { releasePhase1Floor, releasePhase1Keep } from '../release-floor.mjs';
import { releaseTrackHeldWords, releaseTrackSeedTaken } from '../release-track.mjs';

/** How long after a page of a release ran its installers its checks may take before the release is called failed. */
export const RELEASE_VERIFY_MS = 10 * 60_000;
/**
 * The longest a release waits for the page that loaded it to say its installers finished: a tab that was closed or that
 * broke never does, and the ten minutes start without it. Longer than an open page's own limit (release-install.ts).
 */
export const RELEASE_VERIFY_RAN_MS = 20 * 60_000;
/**
 * How much longer the checks may take when only the seed's is left and agents-api's restart is held for replies it would
 * cut: the hold's ten minutes (agents-api.mjs AGENTS_API_RESTART_HOLD_MS) and the restart after it. The two clocks start
 * within a minute of each other, so one reply that ran for ten minutes took a healthy release back (V45).
 */
export const RELEASE_VERIFY_HELD_MS = 15 * 60_000;
/** How often the runner looks while a release is being installed, checked or rolled back. */
export const RELEASE_VERIFY_LOOK_MS = 5_000;
export const RELEASE_VERIFY_CHECK_MS = 15_000;
/** The runner's words for a release between `ready` and settled: Ship and the next release wait for these to end. */
export const RELEASE_VERIFY_SETTLING = ['ready', 'installing', 'verifying', 'rolling-back'];
/**
 * How often a rollback that failed its checks is checked again: it settles as rolled back once they pass, so a service
 * that came right after the ten minutes (a page of the pinned release loaded late) stops being reported as broken.
 * The 0.3.889 rollback said external-services-api was not healthy for an hour after it was (2026-12-07).
 */
export const RELEASE_VERIFY_RECHECK_MS = 60_000;
/** The checks, in the order they are drawn. */
export const RELEASE_VERIFY_CHECKS = ['labels', 'dev-api', 'aggregator', 'seed'];
/**
 * ui-aggregator-api's `/status`, through the apiserver's service proxy, as the page's gate reads it (api.ts): the
 * apiserver reaches only a Ready endpoint, and dev-api's `edit` reads services/proxy. Its `release` field has been
 * there since step C1, so the aggregator is not changed for this.
 */
export const RELEASE_VERIFY_AGGREGATOR = '/api/v1/namespaces/dev-system/services/https:ui-aggregator-api:443/proxy/status';
/** How often every dev-api process looks whether it should put its own source back. */
export const RELEASE_VERIFY_RESTORE_MS = 60_000;

const RELEASE_VERIFY_LATER = (a, b) => RELEASE_COPY_VERSION.test(String(a || '')) && releaseCopyCompare(a, b) > 0;

/** Whether a settled release is still looked at: a rollback that was installed and failed its checks (RELEASE_VERIFY_RECHECK_MS). */
export function releaseVerifyRechecks(release) {
  return release?.state === 'rollback-failed' && !!release?.rollback?.to && release?.install?.purpose === 'rollback' && release?.install?.state === 'installed';
}

/** What the runner checks the release against now: the release itself, or during (or after a failed) rollback the release pinned. */
export function releaseVerifyTarget(release) {
  return (release?.state === 'rolling-back' || releaseVerifyRechecks(release)) && release?.rollback?.to
    ? { version: String(release.rollback.to), purpose: 'rollback' }
    : { version: String(release?.version || ''), purpose: 'release' };
}

/** What the seed's check found, as its line in the release's record says it. */
function releaseVerifySeedSaid(seed) {
  if (!seed.ok) {
    return `agents-api is not answering${ seed.error ? `: ${ seed.error }` : '' }`;
  }
  if (/^stale /.test(String(seed.seed || ''))) {
    return `agents-api runs a seed the mount has moved on from (${ seed.seed })`;
  }
  if (!releaseTrackSeedTaken(seed)) {
    return !seed.sum?.held ? 'the seed\'s ConfigMap could not be read' : `agents-api ${ seed.sum.loaded ? 'runs an earlier seed' : 'does not say which seed it runs' }: the node has not brought the new one into its pod yet`;
  }

  return `agents-api runs the seed mounted now, which ${ seed.label || 'an unlabelled release' } wrote`;
}

/**
 * The four checks of `version` from what was observed (`facts`): `{ checks: [{ name, ok, said }], ok, superseded }`.
 * `superseded` is a Ready dev-api of a later release: a later release went in on top, and this one is not judged.
 *   labels      the dev-api, external-services-api and ui-aggregator-api ConfigMaps' version labels are `version`;
 *   dev-api     every Ready dev-api pod's GET / names `version` (and there is one);
 *   aggregator  ui-aggregator-api's /status says ready and names `version`;
 *   seed        agents-api answers and runs the seed its ConfigMap holds now (releaseTrackSeedTaken), and that
 *               ConfigMap names no release later than `version`. The page rewrites the seed only when its content
 *               changes, so its label is `version` only for a release that changed it; the release's own seed
 *               fingerprint is the page's to compute (agent.ts) and is not known to dev-api.
 */
export function releaseVerifyChecks(version, facts) {
  const f = facts || {};
  const labels = f.labels || {};
  const ready = (f.devApi || []).filter((p) => p.ready);
  const aggregator = f.aggregator || {};
  const seed = f.seed || {};
  const checks = [
    {
      name: 'labels',
      ok:   RELEASE_COPY_SERVICES.every((s) => labels[s] === version),
      said: RELEASE_COPY_SERVICES.map((s) => `${ s } ${ labels[s] || 'unread' }`).join(', '),
    },
    {
      name: 'dev-api',
      ok:   ready.length > 0 && ready.every((p) => p.release === version),
      said: ready.length ? ready.map((p) => `${ p.pod } says ${ p.release || 'nothing' }`).join(', ') : 'no Ready dev-api pod answered',
    },
    {
      name: 'aggregator',
      ok:   !!aggregator.ready && aggregator.release === version,
      said: aggregator.error ? `its /status could not be read: ${ aggregator.error }` : `/status says ${ aggregator.release || 'no release' }${ aggregator.ready ? '' : ', not ready' }`,
    },
    {
      name: 'seed',
      ok:   releaseTrackSeedTaken(seed) && !RELEASE_VERIFY_LATER(seed.label, version),
      said: releaseVerifySeedSaid(seed),
    },
  ];

  return { checks, ok: checks.every((c) => c.ok), superseded: ready.some((p) => RELEASE_VERIFY_LATER(p.release, version)) };
}

/**
 * Where a failed release goes back to: the newest release the runner verified, else the one whose tab installed it
 * (`from`: it ran the hand-off, so it has Phase 5c's pin rule), as long as it is earlier, the charts index still
 * lists it, and it is not older than phase 1's first release once the failing one is that or later
 * (release-floor.mjs). '' when there is none.
 */
export function releaseVerifyRollbackTo({
  version, good = '', from = '', versions = [],
}) {
  // The failing release has run here, so its own version sets the floor: R1's page was pressed from 0.3.893's, which
  // keeps no floor in `listed`, and the owner's runner reads the charts index, which keeps none either.
  const offered = releasePhase1Keep(versions, releasePhase1Floor([version]));

  for (const candidate of [good, from]) {
    if (RELEASE_COPY_VERSION.test(String(candidate || '')) && releaseCopyCompare(candidate, version) < 0 && offered.includes(candidate)) {
      return String(candidate);
    }
  }

  return '';
}

/**
 * The runner's next step for a release between `ready` and settled, from the install record in dev-release
 * (`record`, release-install.mjs's releaseInstallOf), the checks' facts (null when not read), the pin, the clock, the
 * last good release, the charts index's versions and the release this dev-api runs (`mine`). Answers
 * `{ release, pin, clearPin, good, again, said }`: the fields of the record to set, a pin to write, whether to clear
 * a pin, the release now good, when to look again (0: not), and a line for the log when something moved.
 */
export function releaseVerifyNext({
  release, record = null, facts = null, pin = '', now = Date.now(), good = '', versions = [], mine = '',
}) {
  const r = release || {};
  const at = new Date(now).toISOString();
  const target = releaseVerifyTarget(r);
  const ours = record && record.version === target.version && record.purpose === target.purpose ? record : null;
  const out = (patch, more = {}) => ({
    release: patch, pin: null, clearPin: false, good: '', again: 0, said: '', ...more,
  });

  // A `ready` this dev-api is already past (a release installed by hand on top of it, or a record from before 5c).
  if (target.purpose === 'release' && RELEASE_VERIFY_LATER(mine, target.version) && (!ours || ours.state !== 'installed')) {
    return out({ state: 'superseded', why: `dev-api already runs ${ mine }, later than ${ target.version }: nothing to install.`, finishedAt: at }, { said: `${ target.version } superseded by ${ mine }` });
  }
  if (!ours) {
    return target.purpose === 'release'
      ? out({ state: 'ready', why: `dev-extension-repo lists ${ target.version }. It needs an admin page: an open one installs it as you, else the next one to load.` }, { again: RELEASE_VERIFY_LOOK_MS })
      : out({ why: `${ r.rollback?.reason || 'its checks failed' }. Pinned to ${ target.version }: an admin page upgrades back to it as you, else the next one to load.` }, { again: RELEASE_VERIFY_LOOK_MS });
  }
  const install = { ...ours };

  if (ours.state === 'installing') {
    const quiet = now - (Date.parse(ours.at) || 0);
    const who = `${ ours.by || 'an admin page' } is ${ target.purpose === 'rollback' ? 'upgrading back to' : 'installing' } ${ target.version }${ ours.attempt ? ` (attempt ${ ours.attempt })` : '' }`;

    return out({
      ...(target.purpose === 'release' ? { state: 'installing' } : {}), install, why: quiet > 3 * 60_000 ? `${ who }, but its page went quiet: the next admin page takes it over.` : `${ who }.`,
    }, { again: RELEASE_VERIFY_LOOK_MS });
  }
  if (ours.state === 'skipped') {
    return out({
      state: 'superseded', install, why: ours.why || `${ target.version } was not installed: a later release was there.`, finishedAt: at,
    }, { said: `${ target.version } skipped: ${ ours.why }` });
  }
  if (ours.state === 'failed') {
    return target.purpose === 'release'
      ? out({
        state: 'install-failed', install, why: `${ ours.why || 'the install failed' }. Install it from the workstation: scripts/install-local.sh ${ target.version }.`, finishedAt: at,
      }, { said: `${ target.version } not installed: ${ ours.why }` })
      : out({
        state: 'rollback-failed', install, why: `The upgrade back to ${ target.version } failed (${ ours.why || 'no reason given' }). Install it from the workstation: scripts/install-local.sh ${ target.version }.`, finishedAt: at,
      }, { said: `the rollback to ${ target.version } failed: ${ ours.why }` });
  }
  // Installed: the checks.
  const verdict = facts ? releaseVerifyChecks(target.version, facts) : null;
  // From when a page's installers finished: a tab closed or suspended before that has rolled nothing to judge, so it is
  // waited for, but not for good: a release that broke its own page has to be taken back, and holds up the next one. A
  // record without `ranAt` is an older page's, which said `loadedAt` alone.
  const loaded = Date.parse(ours.loadedAt) || 0;
  const start = Date.parse(ours.ranAt ?? ours.loadedAt) || (loaded && loaded + RELEASE_VERIFY_RAN_MS);
  const passing = verdict ? verdict.checks.filter((c) => c.ok).length : 0;
  const failing = verdict ? verdict.checks.filter((c) => !c.ok).map((c) => c.name) : [];
  // Kept once seen: between the hold's end and the new process's first answer nothing is held, and the seed still fails.
  const heldNow = facts?.seed?.held || null;
  const held = !!r.held || (!!heldNow && failing.every((name) => name === 'seed'));
  const allowed = RELEASE_VERIFY_MS + (held ? RELEASE_VERIFY_HELD_MS : 0);
  const deadline = start ? new Date(start + allowed).toISOString() : '';
  // When the checks last said something new: a look that found the same keeps the time, so it pushes nothing.
  const moved = verdict && (JSON.stringify(verdict.checks) !== JSON.stringify(r.checks || []) || !r.checkedAt);
  const base = {
    install, checks: verdict ? verdict.checks : (r.checks || []), checkedAt: moved ? at : String(r.checkedAt || ''), deadline, held,
  };

  if (target.purpose === 'release' && verdict?.superseded) {
    return out({
      ...base, state: 'superseded', why: 'A dev-api of a later release is serving: this one is not judged.', finishedAt: at,
    }, { said: `${ target.version } superseded during its checks` });
  }
  if (verdict?.ok) {
    return target.purpose === 'release'
      ? out({
        ...base, state: 'verified', why: `Every check passed: ${ target.version } is in.`, finishedAt: at,
      }, {
        good: target.version, clearPin: !!pin && pin !== target.version, said: `${ target.version } verified`,
      })
      : out({
        ...base, state: 'rolled-back', why: `Rolled back to ${ target.version }: every check passed. The pin stays until the next release is installed, or you clear it.`, finishedAt: at,
      }, { good: target.version, said: `rolled back to ${ target.version }` });
  }

  if (!deadline || now < Date.parse(deadline)) {
    const why = !start || (!ours.ranAt && now < start)
      ? `${ target.version } is installed. ${ ours.loadedAt ? 'The page that loaded it has not finished its installers: leave it open, or' : 'No page has loaded it yet:' } reload one, and its installers roll the services.`
      : `${ heldNow ? `${ releaseTrackHeldWords(heldNow) }. ` : '' }Checking ${ target.version }: ${ passing } of ${ RELEASE_VERIFY_CHECKS.length } pass${ failing.length ? ` (${ failing.join(', ') } not yet)` : '' }, until ${ deadline }.`;

    return out({ ...base, ...(target.purpose === 'release' ? { state: 'verifying' } : {}), why }, { again: RELEASE_VERIFY_CHECK_MS });
  }
  const reason = `${ target.version } failed its checks within ${ allowed / 60_000 } minutes: ${ (verdict?.checks || []).filter((c) => !c.ok).map((c) => `${ c.name } (${ c.said })`).join('; ') || 'they could not be read' }${ ours.why ? `; its page said: ${ ours.why }` : '' }`;

  if (target.purpose === 'rollback') {
    const again = r.state === 'rollback-failed';

    return out({
      ...base, state: 'rollback-failed', why: `The rollback did not take. ${ reason }. Install it from the workstation: scripts/install-local.sh ${ target.version }.`, finishedAt: again ? String(r.finishedAt || at) : at,
    }, { said: again ? '' : `the rollback to ${ target.version } did not take`, again: RELEASE_VERIFY_RECHECK_MS });
  }
  const to = releaseVerifyRollbackTo({
    version: target.version, good, from: ours.from, versions,
  });

  if (!to) {
    return out({
      ...base, state: 'unverified', why: `${ reason }. There is no earlier release to roll back to (none verified, and none in the charts index the installing page ran): install one with scripts/install-local.sh.`, finishedAt: at,
    }, { said: `${ target.version } unverified, nothing to roll back to` });
  }

  return out({
    ...base, held: false, state: 'rolling-back', rollback: { to, reason, at }, why: `${ reason }. Pinned to ${ to }: an admin page upgrades back to it as you.`,
  }, { pin: { pin: to, reason, at }, again: RELEASE_VERIFY_LOOK_MS, said: `${ target.version } failed its checks: pinned to ${ to }` });
}

/**
 * Whether the dev-api process running `mine` puts its own source back (plan §9): the pin names `mine`, this process
 * knows it runs `mine` (`verified`, Phase 5a), the ConfigMap's label is a later release's, no pod of another template
 * is Ready (its successor never became Ready, and this old pod is the one left serving), and its copy is whole.
 */
export function releaseVerifyRestore({
  pin = '', mine = '', verified = false, label = '', othersReady = 0, copyIntact = false,
}) {
  if (!pin || pin !== mine) {
    return { act: 'none', why: pin ? `the pin names ${ pin }, not ${ mine || 'this process\'s release' }` : 'no pin' };
  }
  if (!verified) {
    return { act: 'none', why: 'this process does not know for certain which release it runs' };
  }
  if (!RELEASE_VERIFY_LATER(label, mine)) {
    return { act: 'none', why: label === mine ? 'the source is this release\'s already' : `the source is ${ label || 'unlabelled' }, not a later release's` };
  }
  if (othersReady > 0) {
    return { act: 'none', why: `${ label }'s dev-api became Ready: the pinned release's tab puts the source back` };
  }
  if (!copyIntact) {
    return { act: 'none', why: `there is no whole copy of ${ mine }'s source to put back` };
  }

  return { act: 'restore', why: `pinned to ${ mine }, and ${ label }'s dev-api never became Ready` };
}

/**
 * What the shipper's own secret store must hold before a release, since values that were written into the code are
 * the person's now (2026-11-28): their git identity, their choice for the agents' commits (`AGENT_ATTRIBUTION`; `none`
 * keeps the agent session's guide forbidding AI attribution, and unset it says nothing about it), and, for someone
 * who logs in to the VPN, its server (`VPN_REMOTE`), without which the next login has nowhere to go.
 */
export const RELEASE_VERIFY_OWNER_KEYS = ['GIT_NAME', 'GIT_EMAIL', 'AGENT_ATTRIBUTION'];

/** Why Ship stops for the store's sake, or '': `store` says, for each key, whether it is set. */
export function releaseVerifyOwnerRefusal(store = {}) {
  const missing = [...RELEASE_VERIFY_OWNER_KEYS, ...(store.VPN_USERNAME ? ['VPN_REMOTE'] : [])].filter((key) => !store[key]);

  return missing.length
    ? `Ship stopped before anything was sent: your secret store has no ${ missing.join(', ') }, which this release reads instead of values it used to carry. Set ${ missing.length === 1 ? 'it' : 'them' } in Settings (pkg/dev-extension/CLAUDE.md, "No one's data in the code"), then Ship again.`
    : '';
}

/** The `email` of a git config's `[user]` section, or ''. Comments, case and spacing as git reads them. */
export function releaseVerifyGitEmail(text) {
  let section = '';
  let email = '';

  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/(^|\s)[#;].*$/, '').trim();
    const head = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"[^"]*")?\s*\]$/.exec(line);

    if (head) {
      section = head[1].toLowerCase();
      continue;
    }
    const kv = /^([A-Za-z][A-Za-z0-9-]*)\s*=\s*(.*)$/.exec(line);

    if (section === 'user' && kv && kv[1].toLowerCase() === 'email') {
      email = kv[2].replace(/^"(.*)"$/, '$1').trim();
    }
  }

  return email;
}

/**
 * Why Ship stops before it is sent, or '' when it may go: the experiment's checkout (its own config, then its HOME's)
 * has no commit email, so step 6's commit would fail after the tests. Where the email should come from is the owner's
 * open decision; today it is provisioning's `git config user.email` from GIT_EMAIL in the owner's secret stores.
 */
export function releaseVerifyShipRefusal({
  workspace = '', local = '', global = '', storeHas = false,
}) {
  if (releaseVerifyGitEmail(local) || releaseVerifyGitEmail(global)) {
    return '';
  }

  return `Ship stopped before anything was sent: ${ workspace }'s checkout has no commit email, so its agent could not commit the release. Provisioning sets user.email in $WS/dashboard from GIT_EMAIL in your secret stores, ${ storeHas ? 'which is set: open the workspace once so its checkout is prepared again' : 'which is not set: set it there and open the workspace once' }, or set it in that checkout with git config --local user.email. Then Ship again.`;
}
