// What each `?update=<id>` preview draws (onboarding P5, the design's section 7): the facts a real Rancher would give
// in that state, run through the same view (release-updates.mjs), so every state and failure can be reviewed and
// captured at 1440 and 390 without breaking a cluster. A preview changes what is drawn and nothing else.
//
// Plain JavaScript; every top-level name starts with `releaseUpdatesPreview`.
import { RELEASE_UPDATES_PREVIEWS } from './release-updates.mjs';
import { RELEASE_PHASE1_R1 } from './release-floor.mjs';

const N = '0.3.870';

/** The chart repository's index as the previews have it: three releases above the one installed, and the two below. */
function releaseUpdatesPreviewIndex(now) {
  const day = (d) => new Date(now - d * 86_400_000).toISOString();

  return [
    {
      version: '0.3.873', summary: 'My Work shows each pull request\'s checks at a glance.', boot: 'boot-b', rancherRange: '>= 2.10.0', created: day(0),
    },
    {
      version: '0.3.872', summary: 'Fixes under the hood; nothing looks different.', boot: 'boot-a', rancherRange: '>= 2.10.0', created: day(1),
    },
    {
      version: '0.3.871', summary: 'My Work reads every pull request again.', boot: 'boot-a', rancherRange: '>= 2.10.0', created: day(2),
    },
    {
      version: N, summary: 'Workspaces open in a large window on what needs you.', boot: 'boot-a', rancherRange: '>= 2.10.0', created: day(3),
    },
    {
      version: '0.3.869', summary: 'The notifications bell lists what needs you first.', boot: 'boot-a', rancherRange: '>= 2.10.0', created: day(5),
    },
    {
      version: '0.3.868', summary: 'Settings links straight to each section.', boot: 'boot-a', rancherRange: '>= 2.10.0', created: day(6),
    },
  ];
}

const ANNOUNCEMENT = { since: '0.3.871', title: 'My Work reads every pull request again.', body: 'Pull requests that stopped showing after a GitHub hiccup are back, and My Work never offers to start on a pull request you already reviewed.' };

/** A record of an install, as release-install.mjs writes it. */
function releaseUpdatesPreviewRecord(o, now) {
  return {
    version: '0.3.871', purpose: 'release', state: 'installing', by: 'preview/tab', from: N, startedAt: new Date(now - 24_000).toISOString(), at: new Date(now - 4_000).toISOString(), attempt: 1, loadedAt: '', loadedBy: '', why: '', took: '', ...o,
  };
}

function releaseUpdatesPreviewRows(now, okIds, fail = null) {
  const rows = {};

  for (const id of ['devApi', 'extApi', 'pageData', 'agent']) {
    const ok = okIds.includes(id);

    rows[id] = {
      ok, said: '', reason: !ok && fail === id ? 'CrashLoopBackOff' : '', message: !ok && fail === id ? 'CrashLoopBackOff (exit 1, Error): back-off 2m40s restarting failed container=dev-api pod=dev-api-7d9f8c6b5-x2kq4' : '', doneAt: ok ? new Date(now - 20_000).toISOString() : '',
    };
  }

  return rows;
}

/**
 * The facts for preview `id` over the page's own (`base`: ours, notes, boot, announcements, origin), or null for an
 * id that is not one. Everything not named here is what a quiet Rancher on 0.3.870 would say.
 */
export function releaseUpdatesPreviewFacts(id, base = {}) {
  if (!RELEASE_UPDATES_PREVIEWS.includes(id)) {
    return null;
  }
  const now = base.now || Date.now();
  const iso = (ms) => new Date(now - ms).toISOString();
  const index = releaseUpdatesPreviewIndex(now);
  const upTo = (v) => index.filter((e) => e.version <= v);
  const history = [
    {
      version: '0.3.869', outcome: 'verified', at: iso(5 * 86_400_000), from: '0.3.868', why: '', by: '',
    },
    {
      version: N, outcome: 'verified', at: iso(2 * 86_400_000), from: '0.3.869', why: '', by: '',
    },
  ];
  const f = {
    role: 'admin', owner: false, ours: N, installed: N, pluginSpec: N, rancher: 'v2.15.3', services: N, conversations: 0, tab: 'preview/tab', lastRan: N,
    repo: {
      read: true, gone: false, checkedAt: iso(2 * 3_600_000), error: '', name: 'dev',
    },
    index: upTo('0.3.870'),
    notes: base.notes || [],
    announcements: [ANNOUNCEMENT],
    boot: 'boot-a',
    record: null,
    track: {
      verify: null, good: N, history, listed: index.map((e) => e.version), hold: '', holdBy: '',
    },
    pin: null,
    phase: 'ready',
    origin: base.origin || '',
    preview: id,
    now,
  };
  const set = (o) => Object.assign(f, o);
  const verify = (o) => ({
    version: '0.3.871', cycle: iso(90_000), from: N, startedAt: iso(90_000), ...o,
  });

  switch (id) {
  case 'current':
  case 'history':
    break;
  case 'available':
    set({ index: upTo('0.3.871') });
    break;
  case 'available-agent':
    set({ index: upTo('0.3.871').map((e) => (e.version === '0.3.871' ? { ...e, boot: 'boot-b' } : e)), conversations: 3 });
    break;
  case 'available-skip':
    set({ index: upTo('0.3.873').map((e) => ({ ...e, boot: 'boot-a' })) });
    break;
  case 'member-available':
    set({ role: 'member', index: upTo('0.3.871') });
    break;
  case 'installing':
    set({ index: upTo('0.3.871'), record: releaseUpdatesPreviewRecord({}, now) });
    break;
  case 'continuing':
    set({ index: upTo('0.3.871'), record: releaseUpdatesPreviewRecord({ by: 'other/tab', at: iso(200_000), startedAt: iso(230_000) }, now) });
    break;
  case 'claim-held':
    set({ index: upTo('0.3.871'), record: releaseUpdatesPreviewRecord({ by: 'other/tab', startedAt: iso(40_000) }, now) });
    break;
  case 'installed':
    set({
      index: upTo('0.3.871'), installed: '0.3.871', pluginSpec: '0.3.871', record: releaseUpdatesPreviewRecord({ state: 'installed', at: iso(2_000), startedAt: iso(40_000) }, now),
    });
    break;
  case 'rolling':
  case 'rolling-slow': {
    const record = releaseUpdatesPreviewRecord({
      state: 'installed', at: iso(80_000), startedAt: iso(120_000), loadedAt: iso(id === 'rolling' ? 52_000 : 130_000),
    }, now);

    set({
      ours: '0.3.871', installed: '0.3.871', pluginSpec: '0.3.871', index: upTo('0.3.871'), record, phase: 'upgrading', lastRan: N,
      track: {
        ...f.track, verify: verify({ state: 'verifying', cycle: record.startedAt, rows: id === 'rolling' ? releaseUpdatesPreviewRows(now, ['extApi', 'agent']) : releaseUpdatesPreviewRows(now, ['extApi', 'pageData', 'agent'], 'devApi') }),
      },
    });
    break;
  }
  case 'member-first': {
    const record = releaseUpdatesPreviewRecord({ state: 'installed', at: iso(60_000), startedAt: iso(100_000) }, now);

    set({
      role: 'member', ours: '0.3.871', installed: '0.3.871', index: upTo('0.3.871'), record, track: { ...f.track, verify: verify({ state: 'verifying', cycle: record.startedAt }) },
    });
    break;
  }
  case 'running': {
    const record = releaseUpdatesPreviewRecord({
      state: 'installed', at: iso(300_000), startedAt: iso(340_000), loadedAt: iso(260_000),
    }, now);

    set({
      ours: '0.3.871', installed: '0.3.871', pluginSpec: '0.3.871', index: upTo('0.3.871'), record, repo: { ...f.repo, checkedAt: iso(6 * 60_000) },
      track: {
        ...f.track, verify: verify({ state: 'verified', cycle: record.startedAt, finishedAt: iso(232_000), rows: releaseUpdatesPreviewRows(now, ['devApi', 'extApi', 'pageData', 'agent']) }),
      },
    });
    break;
  }
  case 'going-back':
  case 'checks-failed': {
    const record = releaseUpdatesPreviewRecord({
      state: 'installed', at: iso(700_000), startedAt: iso(740_000), loadedAt: iso(620_000),
    }, now);
    const rows = releaseUpdatesPreviewRows(now, ['extApi', 'pageData', 'agent'], 'devApi');

    set({
      ours: '0.3.871', installed: '0.3.871', pluginSpec: '0.3.871', index: upTo('0.3.871'), record,
      track: {
        ...f.track, verify: verify({ state: 'rolling-back', cycle: record.startedAt, rows, failedRows: rows, rollback: { to: N, reason: 'checks', at: iso(20_000) } }),
      },
      pin: { pin: N, reason: 'checks', at: iso(20_000) },
    });
    break;
  }
  case 'waiting-admin': {
    const record = releaseUpdatesPreviewRecord({
      state: 'installed', at: iso(700_000), startedAt: iso(740_000), loadedAt: iso(620_000),
    }, now);

    set({
      role: 'member', ours: '0.3.871', installed: '0.3.871', index: upTo('0.3.871'), record,
      track: { ...f.track, verify: verify({ state: 'rolling-back', cycle: record.startedAt, rollback: { to: N, reason: 'checks', at: iso(20_000) } }) },
    });
    break;
  }
  case 'went-back': {
    const record = releaseUpdatesPreviewRecord({
      version: N, purpose: 'rollback', state: 'installed', at: iso(600_000), startedAt: iso(640_000), from: '0.3.871', loadedAt: iso(560_000),
    }, now);
    const rows = releaseUpdatesPreviewRows(now, ['extApi', 'pageData', 'agent'], 'devApi');

    set({
      ours: '0.3.871', index: upTo('0.3.871'), record, pin: { pin: N, reason: 'checks', at: iso(12 * 60_000) },
      track: {
        ...f.track, verify: verify({ state: 'rolled-back', cycle: iso(1_400_000), rollbackCycle: record.startedAt, failedRows: rows, rows: releaseUpdatesPreviewRows(now, ['devApi', 'extApi', 'pageData', 'agent']), rollback: { to: N, reason: 'checks', at: iso(12 * 60_000) }, finishedAt: iso(500_000) }),
        history: [...history, {
          version: '0.3.871', outcome: 'rolled-back', at: iso(12 * 60_000), from: '', why: 'devApi', by: '',
        }, {
          version: N, outcome: 'returned', at: iso(500_000), from: '0.3.871', why: '', by: '',
        }],
      },
    });
    break;
  }
  case 'paused':
  case 'member-paused': {
    set({
      role: id === 'member-paused' ? 'member' : 'admin', installed: '0.3.869', ours: '0.3.869', index: upTo('0.3.871'), pin: { pin: '0.3.869', reason: 'chosen', at: iso(3_600_000) },
      track: {
        ...f.track, hold: 'choice', holdBy: '', history: [...history, { version: N, outcome: 'left', at: iso(3_600_000), from: '', why: '', by: '' }, { version: '0.3.869', outcome: 'returned', at: iso(3_500_000), from: N, why: '', by: '' }],
      },
    });
    break;
  }
  case 'repo-unreachable':
    set({ repo: { ...f.repo, error: 'Get "https://charts.example.invalid/index.yaml": dial tcp 198.51.100.7:443: i/o timeout' } });
    break;
  case 'repo-gone':
    set({ repo: { ...f.repo, gone: true, checkedAt: '' }, index: null });
    break;
  case 'refused':
    set({ index: upTo('0.3.871'), refused: 'catalog.cattle.io.clusterrepos "dev" is forbidden: User "u-8xk2p" cannot create resource "clusterrepos/upgrade"', refusedVersion: '0.3.871' });
    break;
  case 'install-timeout':
    set({
      index: upTo('0.3.871'), record: releaseUpdatesPreviewRecord({ state: 'failed', why: 'the UIPlugin did not report 0.3.871 after 6 upgrades', at: iso(60_000) }, now),
      track: { ...f.track, verify: verify({ state: 'install-failed', cycle: iso(24_000), install: { why: 'Helm install timed out: context deadline exceeded' }, finishedAt: iso(50_000) }) },
    });
    f.track.verify.cycle = f.record.startedAt;
    break;
  case 'rollback-install-failed': {
    const record = releaseUpdatesPreviewRecord({
      version: N, purpose: 'rollback', state: 'failed', why: 'Helm upgrade failed: another operation (install/upgrade/rollback) is in progress', from: '0.3.871', at: iso(30_000),
    }, now);

    set({
      ours: '0.3.871', installed: '0.3.871', index: upTo('0.3.871'), record, pin: { pin: N, reason: 'checks', at: iso(400_000) },
      track: { ...f.track, verify: verify({ state: 'rollback-failed', cycle: iso(900_000), rollbackCycle: record.startedAt, rollback: { to: N, reason: 'checks', at: iso(400_000) }, install: { why: record.why } }) },
    });
    break;
  }
  case 'rollback-checks-failed': {
    const record = releaseUpdatesPreviewRecord({
      version: N, purpose: 'rollback', state: 'installed', from: '0.3.871', at: iso(700_000), loadedAt: iso(650_000),
    }, now);

    set({
      index: upTo('0.3.871'), record, pin: { pin: N, reason: 'checks', at: iso(1_400_000) },
      track: { ...f.track, verify: verify({ state: 'rollback-failed', cycle: iso(1_900_000), rollbackCycle: record.startedAt, rollback: { to: N, reason: 'checks', at: iso(1_400_000) }, rows: releaseUpdatesPreviewRows(now, ['devApi', 'extApi', 'agent'], 'pageData') }) },
    });
    f.track.verify.rows.pageData.message = 'Readiness probe failed: Get "https://10.42.0.31:8443/status": context deadline exceeded';
    break;
  }
  case 'no-earlier-version': {
    const record = releaseUpdatesPreviewRecord({
      state: 'installed', at: iso(700_000), startedAt: iso(740_000), loadedAt: iso(650_000),
    }, now);

    set({
      ours: '0.3.871', installed: '0.3.871', index: upTo('0.3.872').filter((e) => e.version >= '0.3.871'), record,
      track: { ...f.track, history: [], verify: verify({ state: 'unverified', cycle: record.startedAt, rows: releaseUpdatesPreviewRows(now, ['extApi', 'pageData', 'agent'], 'devApi') }) },
    });
    break;
  }
  case 'downgraded-outside':
    set({ index: upTo('0.3.871'), services: '0.3.871' });
    break;
  case 'too-old-rancher':
    set({ rancher: 'v2.12.4', index: [{ ...index[1], version: '0.3.875', rancherRange: '>= 2.14.0' }, ...upTo(N)] });
    break;
  case 'go-back-past-phase1':
  case 'go-back-past-phase1-none': {
    // Around R1 (release-floor.mjs): the release before it, R1, and the one after, each verified here in turn. On the
    // one after, Go back offers R1 and holds back the one before; on R1 itself there is nothing left to offer.
    const [major, minor, patch] = RELEASE_PHASE1_R1.split('.').map(Number);
    const before = `${ major }.${ minor }.${ patch - 1 }`;
    const after = `${ major }.${ minor }.${ patch + 1 }`;
    const at = id === 'go-back-past-phase1' ? after : RELEASE_PHASE1_R1;
    const around = [after, RELEASE_PHASE1_R1, before].map((version, k) => ({
      ...index[0], version, summary: 'Fixes under the hood; nothing looks different.', created: iso((k + 1) * 86_400_000),
    }));
    const ran = [before, RELEASE_PHASE1_R1, after].filter((v) => v === before || v === RELEASE_PHASE1_R1 || at === after);

    set({
      ours: at, installed: at, pluginSpec: at, services: at, lastRan: at, index: around.filter((e) => ran.includes(e.version)),
      track: {
        ...f.track,
        good: at,
        listed: ran,
        history: ran.map((version, k) => ({
          version, outcome: 'verified', at: iso((3 - k) * 86_400_000), from: ran[k - 1] || '', why: '', by: '',
        })),
      },
    });
    break;
  }
  // Multi-user P2.13 part 3: GET /system/migrations with person-adopt and the steps after it not applied, the same with a
  // newer version listed, a fresh install's (nothing to adopt), and every step applied after an update's Finish.
  case 'finish':
  case 'finish-available':
  case 'finish-setup':
  case 'finished-undo': {
    const applied = id === 'finished-undo';
    const migrations = ['grants', 'tokens', 'values', 'owners-p1', 'previews', 'credential-asks', 'person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs']
      .map((name, k) => ({
        name, applied: applied || k < 6, setup: name === 'person-adopt' && id === 'finish-setup', running: null, state: applied || k < 6 ? 'applied' : 'none',
      }));

    set({ migrations, meRecord: null, ...(id === 'finish-available' ? { index: upTo('0.3.871') } : {}) });
    break;
  }
  // Multi-user phase 3: phase 2's steps applied and phase 3's two left, as the adopted person (Alex Chen) and as
  // someone finishing for them.
  case 'finish-agent':
  case 'finish-agent-for': {
    const migrations = [
      ...['grants', 'tokens', 'values', 'owners-p1', 'previews', 'credential-asks'].map((name) => ({ name, phase: 1 })),
      ...['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'].map((name) => ({ name, phase: 2 })),
    ].map((e) => ({
      ...e, applied: true, running: null, state: 'applied',
    })).concat(['agent-login', 'agent-credential'].map((name) => ({
      name, phase: 3, applied: false, running: null, state: 'none',
    })));

    set({ migrations, meRecord: { owner: 'local---u-alex', userId: id === 'finish-agent' ? 'u-alex' : 'u-dana' }, adopted: { userId: 'u-alex', name: 'Alex Chen' } });
    break;
  }
  case 'bundle-missing': {
    const record = releaseUpdatesPreviewRecord({ state: 'installed', at: iso(5 * 60_000), startedAt: iso(6 * 60_000) }, now);

    set({ index: upTo('0.3.871'), pluginSpec: '0.3.871', record });
    break;
  }
  default:
    break;
  }

  return f;
}
