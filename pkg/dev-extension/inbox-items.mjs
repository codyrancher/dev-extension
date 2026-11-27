// What the inbox in the Dev bar lists (the notifications spec, /tmp/notify-spec/spec.md, 3.2 and its addenda): every
// problem and piece of news that is not about what is on screen, in three groups, with the one button that fixes it.
//
//   blocking  broken for everyone or for this page; no Dismiss, it leaves when fixed
//   needs     only this person can fix it; stays unread until fixed or dismissed
//   fyi       news; read when the panel is opened
//
// Copy follows the spec's rules: what happened, then what it means, in plain words; no status codes, no internal
// service names (those go in `details`, shown in a disclosure); buttons are verbs. Dev has one person for now, and
// they are an administrator (the person's answer, 2026-11-27), so nothing here asks who is reading.
//
// Pure, for node tests; inbox.ts reads the sources and keeps what was read and dismissed.

export const INBOX_GROUPS = ['blocking', 'needs', 'fyi'];
export const INBOX_GROUP_LABEL = { blocking: 'Blocking', needs: 'Needs you', fyi: 'For your information' };

/** How long before the agents' sign-in expires that it is worth saying. */
export const INBOX_CREDENTIAL_WARN_MS = 2 * 60 * 60_000;

const INBOX_SERVICE_NAMES = {
  confluence: 'Confluence', figma: 'Figma', jira: 'Jira', vpn: 'the VPN',
};

/** "in 20 minutes", "20 minutes ago": the spec's relative times, the exact one goes on hover. */
export function inboxRelative(iso, now) {
  const at = Date.parse(iso || '');

  if (!at) {
    return '';
  }
  const diff = at - now;
  const minutes = Math.round(Math.abs(diff) / 60_000);
  let span = `${ minutes } minute${ minutes === 1 ? '' : 's' }`;

  if (minutes < 1) {
    span = 'less than a minute';
  } else if (minutes >= 90) {
    const hours = Math.round(minutes / 60);

    span = `${ hours } hour${ hours === 1 ? '' : 's' }`;
  }

  return diff >= 0 ? `in ${ span }` : `${ span } ago`;
}

/** `a` is a later version than `b` (x.y.z). */
export function inboxLater(a, b) {
  const left = String(a || '').split('.').map((n) => Number(n) || 0);
  const right = String(b || '').split('.').map((n) => Number(n) || 0);

  for (let i = 0; i < 3; i++) {
    if ((left[i] || 0) !== (right[i] || 0)) {
      return (left[i] || 0) > (right[i] || 0);
    }
  }

  return false;
}

/** A name cut to fit a sentence: `max` characters at most, with an ellipsis when cut. */
export function inboxShort(text, max) {
  const t = String(text || '').trim();

  return t.length > max ? `${ t.slice(0, max - 1).trimEnd() }…` : t;
}

/**
 * Every item, Blocking first, then Needs you, then FYI. `src`:
 *   install       installState: { checked, phase, devApiReachable, devApiStatus, steps }
 *   setup         setup-status's SetupStatus, or null
 *   health        GET /system/health, or null
 *   update        `{ ours, installed, release }`: this tab's version, Rancher's installed one, /live's release
 *   credential    the agents' Rancher sign-in: `{ userName, expiresAt, missing, expired }`, or null
 *   asks          integration asks still waiting: `[{ service, reason, at }]`
 *   vpn           a VPN login asked for and not made: `{ at, reason }`, or null
 *   signin        a shared-browser GitHub sign-in asked for and not made: `{ at, reason }`, or null
 *   pin           the release pin's line when it holds Dev back, or ''
 *   releaseNews   what this tab's release hand-off said (release-install.ts): `[{ key, kind, title, message, at }]`
 *   live          this tab runs the live build
 *   liveDiff      live-differs.mjs's `{ differs, why }`
 *   announcements announcements.generated.ts's list: `[{ id, title, body, since, until, action }]`
 *   now           the time
 *
 * Each item: `{ id, group, title, why, at, fp, action, dismissible, details, notes }`. `title` is the whole of what it
 * says, one sentence of at most 120 characters: what is wrong or new, and what it affects (the designer's
 * notifications-v2.md). `why` is kept empty for readers of the older shape. `fp` is what it says: dismissed at one
 * fingerprint, it comes back at another (a new version, a new expiry).
 */
export function inboxItems(src) {
  const s = src || {};
  const now = s.now || Date.now();
  const install = s.install || {};
  const items = [];
  const add = (item) => items.push({
    at: '', details: '', notes: '', action: null, ...item, why: '', dismissible: item.group !== 'blocking',
  });
  const waiting = ['needs-consent', 'needs-admin', 'no-access', 'bootstrapping', 'idle'].includes(install.phase);

  // ── Blocking ────────────────────────────────────────────────────────────────────────────────
  if (install.checked && !install.devApiReachable && !waiting) {
    add({
      id: 'dev-api', group: 'blocking', title: 'Dev\'s service isn\'t answering, so pages show what they last read and changes wait.', action: { id: 'retry', label: 'Try again' }, details: `dev-api${ install.devApiStatus ? `, answering ${ install.devApiStatus }` : ', not answering' }`, fp: 'down',
    });
  }
  for (const row of install.steps || []) {
    if (row.status === 'failed' || row.stuck) {
      add({
        id: `setup-${ row.id }`, group: 'blocking', title: `Setting up Dev ${ row.stuck ? 'is stuck' : 'stopped' } at ${ inboxShort(row.label, 40) }, so features that need it don't work.`, action: { id: 'setup', label: 'Open setup' }, details: row.reason || row.detail || '', fp: `${ row.status }:${ row.reason || row.detail || '' }`,
      });
    }
  }
  const rowFor = { 'external-services-api': 'extApi', 'ui-aggregator-api': 'uiAgg', agent: 'agent' };

  for (const service of s.health?.services || []) {
    if (service.state !== 'down' && service.state !== 'missing') {
      continue;
    }
    if (items.some((i) => i.id === `setup-${ rowFor[service.id] }`)) {
      continue;
    }
    if (service.id === 'aggregator-apiservice') {
      add({
        id: 'apiservice', group: 'blocking', title: 'Dev\'s background service is down, so no namespace on this cluster can finish deleting.', action: { id: 'retry', label: 'Try again' }, details: `ui-aggregator-api's APIService v1alpha1.ui.dev-extension.ourhome.dev: ${ service.reason || 'unavailable' }`, fp: service.reason || 'down',
      });
    } else {
      add({
        id: `service-${ service.id }`, group: 'blocking', title: `Part of Dev (${ inboxShort(String(service.label || service.id).toLowerCase(), 40) }) isn't running, so anything that uses it fails.`, action: { id: 'retry', label: 'Try again' }, details: `${ service.id }: ${ service.reason || service.state }`, fp: service.reason || service.state,
      });
    }
  }

  // ── Needs you ───────────────────────────────────────────────────────────────────────────────
  const step = (id) => (s.setup?.steps || []).find((st) => st.id === id);
  const github = step('github');

  if (github?.state === 'failed') {
    add({
      id: 'github', group: 'needs', title: 'GitHub refused your token, so My Work, fixes and reviews can\'t reach GitHub.', action: { id: 'github', label: 'Replace token' }, details: github.detail || '', fp: `refused:${ github.detail || '' }`,
    });
  } else if (github?.state === 'todo' && s.setup?.canAct && github.detail !== 'Checking your token…') {
    add({
      id: 'github', group: 'needs', title: 'GitHub isn\'t connected, so My Work, fixes and reviews can\'t reach it.', action: { id: 'github', label: 'Connect GitHub' }, fp: 'none',
    });
  }
  if (s.setup?.sharedStoreConflict) {
    add({
      id: 'github-default', group: 'needs', title: 'Two GitHub tokens are saved and neither is the default, so the queue and automations are stopped.', action: { id: 'setup-github', label: 'Choose the default' }, fp: 'conflict',
    });
  }
  const agent = step('agent');

  if (agent?.state === 'todo' && /signed out|expired/i.test(agent.detail || '')) {
    add({
      id: 'cli', group: 'needs', title: `${ /Antigravity/.test(agent.label) ? 'Antigravity' : 'Claude' } is signed out, so everyone's conversations stop at a sign-in prompt.`, action: { id: 'signin', label: 'Sign in' }, fp: agent.detail,
    });
  }
  if (s.credential) {
    const expires = Date.parse(s.credential.expiresAt || '') || 0;
    const left = expires - now;

    if (s.credential.missing || s.credential.expired || (expires && left <= 0)) {
      add({
        id: 'credential', group: 'needs', title: `The agents' sign-in to Rancher ${ expires ? 'has expired' : 'was revoked' }, so they can't reach Rancher.`, at: s.credential.expiresAt || '', action: { id: 'renew', label: 'Renew as you' }, fp: s.credential.expiresAt || 'missing',
      });
    } else if (expires && left < INBOX_CREDENTIAL_WARN_MS) {
      add({
        id: 'credential', group: 'needs', title: `The agents' sign-in to Rancher expires ${ inboxRelative(s.credential.expiresAt, now) }, and then they can't reach Rancher.`, at: s.credential.expiresAt, action: { id: 'renew', label: 'Renew as you' }, fp: s.credential.expiresAt,
      });
    }
  }
  for (const ask of s.asks || []) {
    const name = INBOX_SERVICE_NAMES[ask.service] || ask.service;

    add({
      id: `ask-${ ask.service }`, group: 'needs', title: `A conversation needs ${ inboxShort(name, 30) } and waits until it's connected.`, details: ask.reason ? String(ask.reason).slice(0, 200) : '', at: ask.at, action: { id: 'connect', label: 'Connect', service: ask.service }, fp: ask.at,
    });
  }
  if (s.vpn) {
    add({
      id: 'vpn', group: 'needs', title: 'A workspace needs the VPN and can\'t reach internal networks until you log in.', details: s.vpn.reason ? String(s.vpn.reason).slice(0, 200) : '', at: s.vpn.at, action: { id: 'vpn', label: 'Log in to the VPN' }, fp: s.vpn.at,
    });
  }
  for (const news of (s.releaseNews || []).filter((n) => n.kind === 'error')) {
    add({
      id: 'release-failed', group: 'needs', title: `Dev ${ inboxShort(String(news.title || '').replace(/ was not installed$/, ''), 20) } couldn't be installed, so this Rancher stays on ${ inboxShort(s.update?.ours || 'its release', 20) }.`, at: news.at, details: String(news.message || ''), fp: news.key,
    });
  }
  if (s.signin) {
    add({
      id: 'github-signin', group: 'needs', title: 'The shared browser needs a GitHub sign-in before screenshots and recordings can go to GitHub.', at: s.signin.at, action: { id: 'github-signin', label: 'Sign in to GitHub' }, fp: s.signin.at,
    });
  }

  // ── For your information ────────────────────────────────────────────────────────────────────
  if (install.phase === 'upgrading') {
    items.push({
      id: 'upgrading', group: 'fyi', title: 'Dev is updating its services, so actions may pause for a few seconds.', why: '', at: '', fp: 'upgrading', action: null, dismissible: false, details: '', notes: '',
    });
  }
  if (github?.state === 'done' && /`project` scope/.test(github.detail || '')) {
    add({
      id: 'github-scope', group: 'fyi', title: 'Your GitHub token can\'t move issues on project boards, so their board status won\'t update.', action: { id: 'github', label: 'Replace token' }, fp: github.label,
    });
  }
  const update = s.update || {};
  const installed = update.installed || update.ours || '';

  // One item per release: what changed, and Reload in a tab still on an older bundle. A release with nothing written
  // about it, in a tab already on it, has nothing to say: no item.
  const older = installed && !s.live && update.ours && inboxLater(installed, update.ours);
  const notes = (s.announcements || []).filter((a) => a.since === installed).map((a) => `${ a.title } ${ a.body }`.trim()).join('\n\n');

  if (installed && (older || notes)) {
    add({
      id: 'release', group: 'fyi', version: installed, title: older ? `Dev ${ installed } is installed, and this page still runs ${ update.ours }.` : `Dev ${ installed } is out.`, action: older ? { id: 'reload', label: 'Reload page' } : { id: 'notes', label: 'What changed' }, notes, fp: `${ installed }:${ older ? 'older' : 'current' }`,
    });
  }
  if (!s.live && ['ready', 'installing'].includes(update.release?.state) && update.release?.version && inboxLater(update.release.version, installed)) {
    add({
      id: 'release-next', group: 'fyi', title: `Dev ${ update.release.version } is being installed, and pages offer a reload once it's in.`, fp: `${ update.release.version }:${ update.release.state }`,
    });
  }
  for (const news of (s.releaseNews || []).filter((n) => n.kind === 'warning')) {
    add({
      id: 'release-rollback', group: 'fyi', title: `Dev was rolled back to ${ inboxShort(String(news.title || '').replace(/^Rolled back to /, '') || 'the last good release', 20) } because the newer release failed its checks.`, action: { id: 'reload', label: 'Reload page' }, at: news.at, fp: news.key,
    });
  }
  if (s.pin) {
    add({
      id: 'pin', group: 'fyi', title: 'Dev is held at an earlier release, so updates wait until the hold is cleared.', details: String(s.pin).slice(0, 200), action: { id: 'setup', label: 'Open setup' }, fp: s.pin,
    });
  }
  if (!s.live && s.liveDiff?.differs) {
    add({
      id: 'live-differs', group: 'fyi', title: 'Live has changes stable doesn\'t, so a stable tab runs older code than live.', details: String(s.liveDiff.why || ''), action: { id: 'open-live', label: 'Open Dev Live' }, fp: s.liveDiff.why,
    });
  }
  for (const a of s.announcements || []) {
    if (a.until && Date.parse(a.until) < now) {
      continue;
    }
    add({
      id: `announcement-${ a.id }`, group: 'fyi', title: inboxShort(a.title, 120), notes: a.body, action: a.action ? { id: 'route', label: a.action.label, route: a.action.route } : (a.body ? { id: 'notes', label: 'Read more' } : null), fp: `${ a.id }:${ a.since }`, at: a.date || '',
    });
  }

  return items.sort((a, b) => INBOX_GROUPS.indexOf(a.group) - INBOX_GROUPS.indexOf(b.group));
}

/**
 * The panel's view of the items, given what was read, seen and dismissed (`state`: `{ [id]: { fp, read, seen,
 * dismissed } }`): `{ shown, dismissed, badge, fyi, fyiUnread, unseen, blocking, heading }`: `badge` counts the unread
 * Blocking and Needs you items, `fyi` and `fyiUnread` the For your information ones, and `unseen` the shown items in
 * any group the open panel has not shown yet (the bell pulses for those). An item dismissed, read or seen at another
 * fingerprint is new again.
 */
export function inboxView(items, state, now = Date.now()) {
  const held = (item) => {
    const entry = state?.[item.id];

    return entry && entry.fp === String(item.fp) ? entry : null;
  };
  const shown = [];
  const dismissed = [];

  for (const item of items || []) {
    const entry = held(item);

    if (item.dismissible && entry?.dismissed) {
      if (now - (Number(entry.dismissed) || 0) < 30 * 24 * 60 * 60_000) {
        dismissed.push(item);
      }
      continue;
    }
    // Unseen until the panel has shown it at this fingerprint (nextup-cards-v3.md §4.3): what the bell pulses for.
    shown.push({ ...item, unread: item.group === 'fyi' ? !entry?.read : true, unseen: !entry?.seen });
  }
  const urgent = shown.filter((i) => i.group !== 'fyi' && i.unread);
  const fyi = shown.filter((i) => i.group === 'fyi');
  const words = [];

  if (urgent.length) {
    words.push(`${ urgent.length } need${ urgent.length === 1 ? 's' : '' } you`);
  }
  if (fyi.length) {
    words.push(`${ fyi.length } for your information`);
  }

  return {
    shown,
    dismissed,
    badge:     urgent.length,
    fyi:       fyi.length,
    fyiUnread: fyi.filter((i) => i.unread).length,
    unseen:    shown.filter((i) => i.unseen).length,
    blocking:  shown.some((i) => i.group === 'blocking'),
    heading:  words.join(' · ') || 'Nothing needs you',
  };
}
