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
import { UI_AGG_APISERVICE } from './ui-aggregator-api/names.mjs';
import { connectionInboxItem, connectionKnown } from './connections.mjs';

export const INBOX_GROUPS = ['blocking', 'needs', 'fyi'];
export const INBOX_GROUP_LABEL = { blocking: 'Blocking', needs: 'Needs you', fyi: 'For your information' };

/** How long before the agents' sign-in expires that it is worth saying. */
export const INBOX_CREDENTIAL_WARN_MS = 2 * 60 * 60_000;

/**
 * How long after setup finished in this tab a service read down is taken as one still starting (2026-12-01b, N2): the
 * health read can be from before setup made it, and is read again only every minute.
 */
export const INBOX_SETTLE_MS = 2 * 60_000;

const INBOX_SERVICE_NAMES = {
  confluence: 'Confluence', figma: 'Figma', jira: 'Jira', vpn: 'the VPN', author: 'its commit author',
};

/**
 * The items only an administrator can act on (multi-user P2.13 part 2, P4.3, P4.8): the services, setting Workbench up,
 * its version, the VPN (until per-person VPNs in F22.4), and unreadable person stores.
 */
export const INBOX_ADMIN_ONLY = /^(service-|setup-|apiservice$|dev-version$|cli$|people-|vpn$|ask-vpn$)/;

/** The items that exist only for an agent of one's own (design B3, P4.9): Claude Code and the person's agents' browser. */
export const INBOX_AGENT_ONLY = ['cli', 'github-signin', 'ask-github-signin'];

/**
 * Legacy export kept empty in phase 4: the GitHub browser is now per person with an agent (INBOX_AGENT_ONLY) and the
 * VPN is administrator-only (INBOX_ADMIN_ONLY).
 */
export const INBOX_ADOPTED_ONLY = [];

/**
 * The FYI for the person an administrator finished Workbench's update for (design S9, design review R3-B1): GET /me's
 * `finishedBy`, `{ owner, name, setup }`, or '' when there is none or it is the person themself.
 */
export function inboxFinishedByTitle(me) {
  const by = me && typeof me === 'object' ? me.finishedBy : null;

  if (!by || typeof by !== 'object' || !by.name || (by.owner && by.owner === me.owner)) {
    return '';
  }

  const name = String(by.name || '').trim() || 'An administrator';

  return by.setup ? `${ name } finished setting up Workbench. The agent here acts as you.` : `${ name } finished Workbench's update. The work that was here is yours.`;
}

/** `?inbox-preview=` values (multi-user P2.13 part 2's captures): the bell with one of phase 2's items, from fixtures. */
export const INBOX_PREVIEWS = ['finished-by', 'finished-by-setup', 'people'];

/**
 * What `?inbox-preview=` puts in front of the bell's sources: GET /me with `finishedBy`, or health's `people` with one
 * store that cannot be read. Fixture names only; the page reads and writes nothing for them. null for anything else.
 */
export function inboxPreview(preview) {
  if (preview === 'finished-by' || preview === 'finished-by-setup') {
    return {
      me: {
        owner: 'local---u-preview', userId: 'u-preview', name: 'You', agentPod: 'dev-agents/agent', moved: [], finishedBy: { owner: 'local---u-alex', name: 'Alex Chen', setup: preview === 'finished-by-setup' },
      },
    };
  }

  return preview === 'people' ? { people: [{ owner: 'local---u-casey', name: 'Casey Lee', storeReadable: false }] } : null;
}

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
 *   install       installState: { checked, phase, devApiReachable, devApiStatus, steps, setupDoneAt }
 *   setup         setup-status's SetupStatus, or null
 *   health        GET /system/health, or null
 *   update        `{ ours, installed, release }`: this tab's version, Rancher's installed one, /live's release
 *   version       the one item about Dev's version (release-updates.mjs releaseUpdatesView().inbox), or null
 *   credential    the agents' Rancher sign-in: `{ userName, expiresAt, missing, expired }`, or null
 *   asks          integration asks still waiting: `[{ service, reason, at }]`
 *   vpn           a VPN login asked for and not made: `{ at, reason }`, or null
 *   signin        a shared-browser GitHub sign-in asked for and not made: `{ at, reason }`, or null
 *   pin           the release pin's line when it holds Dev back, or ''
 *   releaseNews   what this tab's release hand-off said (release-install.ts): `[{ key, kind, title, message, at }]`
 *   announcements announcements.generated.ts's list: `[{ id, title, body, since, until, action }]`
 *   me            GET /me's answer, or null: its `finishedBy` is the FYI that someone else finished the update (S9)
 *   agentOwn      whether the person has an agent of their own (setup-status `agentOwn`): anything but true leaves
 *                 INBOX_AGENT_ONLY out, null (not known yet) included. Left out, as before phase 2: true
 *   adopted       whether that agent is the adopted one (setup-status `adopted`): anything but true leaves
 *                 INBOX_ADOPTED_ONLY out, the same way. Left out: true
 *   now           the time
 *
 * `install.admin === false` leaves INBOX_ADMIN_ONLY out.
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
  const waiting = ['needs-consent', 'needs-admin', 'bootstrapping', 'idle'].includes(install.phase);

  // ── Blocking ────────────────────────────────────────────────────────────────────────────────
  if (install.checked && !install.devApiReachable && !waiting) {
    add({
      id: 'dev-api', group: 'blocking', title: 'Workbench\'s service isn\'t answering, so pages show what they last read and changes wait.', action: { id: 'retry', label: 'Try again' }, details: `dev-api${ install.devApiStatus ? `, answering ${ install.devApiStatus }` : ', not answering' }`, fp: 'down',
    });
  }
  for (const row of install.steps || []) {
    if (row.status === 'failed' || row.stuck) {
      add({
        id: `setup-${ row.id }`, group: 'blocking', title: `Setting up Workbench ${ row.stuck ? 'is stuck' : 'stopped' } at ${ inboxShort(row.label, 40) }, so features that need it don't work.`, action: { id: 'setup', label: 'Open setup' }, details: row.reason || row.detail || '', fp: `${ row.status }:${ row.reason || row.detail || '' }`,
      });
    }
  }
  const rowFor = {
    'external-services-api': 'extApi', 'ui-aggregator-api': 'uiAgg', agent: 'agent', 'shared-browser': 'browser',
  };
  const settling = !!install.setupDoneAt && now - install.setupDoneAt < INBOX_SETTLE_MS;
  const aggregator = (s.health?.services || []).find((one) => one?.id === 'ui-aggregator-api');
  // The APIService answers only once the aggregator's pod does: while that pod is starting or rolling, it is starting too.
  const aggregatorStarting = aggregator?.state === 'starting' || !!aggregator?.rolling;

  for (const service of s.health?.services || []) {
    if (service.state !== 'down' && service.state !== 'missing') {
      continue;
    }
    if (settling || (service.id === 'aggregator-apiservice' && aggregatorStarting)) {
      continue;
    }
    if (items.some((i) => i.id === `setup-${ rowFor[service.id] }`)) {
      continue;
    }
    // Its image is still coming, which the setup row says: not a browser that stopped.
    if (service.id === 'shared-browser' && (install.steps || []).find((one) => one.id === 'browser')?.downloading) {
      continue;
    }
    if (service.id === 'aggregator-apiservice') {
      add({
        id: 'apiservice', group: 'blocking', title: 'Workbench\'s background service is down, so no namespace on this cluster can finish deleting.', action: { id: 'retry', label: 'Try again' }, details: `ui-aggregator-api's APIService ${ UI_AGG_APISERVICE }: ${ service.reason || 'unavailable' }`, fp: service.reason || 'down',
      });
    } else if (service.id === 'shared-browser') {
      add({
        id: 'shared-browser', group: 'blocking', title: 'The shared browser isn\'t answering, so reviews that use it, recordings and GitHub uploads wait.', action: { id: 'setup', label: 'Open setup' }, details: `deployment/github-browser: ${ service.reason }`, fp: service.reason || 'down',
      });
    } else {
      add({
        id: `service-${ service.id }`, group: 'blocking', title: `Part of Workbench (${ inboxShort(String(service.label || service.id).toLowerCase(), 40) }) isn't running, so anything that uses it fails.`, action: { id: 'retry', label: 'Try again' }, details: `${ service.id }: ${ service.reason || service.state }`, fp: service.reason || service.state,
      });
    }
  }

  // ── Needs you ───────────────────────────────────────────────────────────────────────────────
  const step = (id) => (s.setup?.steps || []).find((st) => st.id === id);
  const github = step('github');

  // A saved GitHub token that stopped working is one item with one action (P3, section 7); a token never saved is
  // not a problem to report, so first open has an empty bell.
  if (github?.state === 'failed') {
    add({
      id: 'connection-github', group: 'needs', title: github.detail || 'Your GitHub token stopped working.', action: { id: 'github-replace', label: 'Replace it' }, fp: `refused:${ github.detail || '' }`,
    });
  }
  // Every token whose end is known: a warning a week before (P3, section 7), from what the page kept and dev-api's list.
  const signedOut = step('agent')?.state === 'todo';
  const ends = { ...(s.ends || {}), ...(signedOut ? { agent: null } : {}) };

  for (const id of new Set([...Object.keys(s.connections?.meta || {}), ...Object.keys(ends)])) {
    // One item a token: the refusal above says it already.
    if (id === 'github' && github?.state === 'failed') {
      continue;
    }
    const meta = connectionKnown(id, s.connections?.meta?.[id], ends[id]);
    // GitHub's own refusal is the item above, from setup's check; the others' from the daily check's, kept beside them.
    const problem = id === 'github' ? '' : String(meta?.problem || '');
    const item = ((s.connections?.set || []).includes(id) || (id === 'agent' && ends.agent)) && connectionInboxItem(id, {
      set: true, problem, reason: problem ? 'it was refused' : '', expiresAt: meta?.expiresAt || '', now,
    });

    if (item) {
      add({
        id: item.id, group: item.group, title: item.title, action: { id: item.open ? 'connection-open' : 'connection-replace', label: item.action, service: id }, fp: problem && meta.refusedAt ? `refused:${ meta.refusedAt }` : `${ meta.expiresAt }${ item.last ? ':last' : '' }`,
      });
    }
  }
  const agent = step('agent');

  if (agent?.state === 'todo' && /signed out|expired/i.test(agent.detail || '')) {
    add({
      id: 'cli', group: 'needs', title: `${ /Antigravity/.test(agent.label) ? 'Antigravity' : 'Claude Code' } is signed out.`, action: { id: 'signin', label: 'Sign in' }, fp: agent.detail,
    });
  }
  // The drawer's own token running out is said in the drawer, once ("Reopen this panel to continue.", P3 sign-off F),
  // never here: reopening the panel mints another, and nothing else needs doing.
  for (const ask of s.asks || []) {
    const name = INBOX_SERVICE_NAMES[ask.service] || ask.service;

    add({
      id:      `ask-${ ask.service }`,
      group:   'needs',
      title:   ask.service === 'author' ? 'A fix needs its commit author confirmed before it can push.' : `A conversation needs ${ inboxShort(name, 30) } and waits until it's connected.`,
      details: ask.reason ? String(ask.reason).slice(0, 200) : '',
      at:      ask.at,
      action:  { id: 'connect', label: ask.service === 'author' ? 'Confirm' : 'Connect', service: ask.service },
      fp:      ask.at,
    });
  }
  if (s.vpn) {
    add({
      id: 'vpn', group: 'needs', title: 'One of your workspaces needs the VPN and can\'t reach internal networks until you log in.', details: s.vpn.reason ? String(s.vpn.reason).slice(0, 200) : '', at: s.vpn.at, action: { id: 'vpn', label: 'Log in to the VPN' }, fp: s.vpn.at,
    });
  }
  if (s.signin) {
    add({
      id: 'github-signin', group: 'needs', title: 'Your agents\' browser needs a GitHub sign-in before screenshots and recordings can go to GitHub.', at: s.signin.at, action: { id: 'github-signin', label: 'Sign in to GitHub' }, fp: s.signin.at,
    });
  }
  for (const ask of s.sessionAsks || []) {
    if (!ask || !ask.id) {
      continue;
    }
    const label = String(ask.label || ask.source || ask.id).trim();
    const reason = String(ask.reason || '').trim();
    const mode = ask.mode === 'route' ? 'route' : 'browser';
    const at = String(ask.at || ask.createdAt || '');

    add({
      id:      `session-ask-${ ask.id }`,
      group:   'needs',
      icon:    'icon-warning',
      tone:    'attention',
      title:   inboxShort(`${ label } needs you to sign in.${ reason ? ` ${ reason }` : '' }`, 120),
      details: reason.slice(0, 200),
      at,
      action:  {
        id:    'session-ask',
        label: mode === 'route' ? `Open ${ inboxShort(label, 24) }` : 'Sign in',
        askId: String(ask.id),
        mode,
        url:   String(ask.url || ''),
        name:  label,
      },
      fp:      String(ask.fingerprint || `${ ask.id }:${ at }`),
    });
  }

  // A person whose secret store Workbench's API that reads stores can't read: their calls fail (design S10). Only an
  // administrator can fix the grant, so only they are told (INBOX_ADMIN_ONLY).
  for (const person of Array.isArray(s.health?.people) ? s.health.people : []) {
    if (person && person.storeReadable === false) {
      const name = inboxShort(person.name || person.owner, 40);

      add({
        id: `people-${ person.owner }`, group: 'blocking', title: `Workbench can't read ${ name }'s connections, so their GitHub, Jira and Confluence calls fail.`, action: { id: 'retry', label: 'Try again' }, details: `external-services-api cannot read dev-secrets-${ person.owner }`, fp: 'unreadable',
      });
    }
  }

  // ── For your information ────────────────────────────────────────────────────────────────────
  const finishedBy = inboxFinishedByTitle(s.me);

  if (finishedBy) {
    add({
      id: 'finished-by', group: 'fyi', title: finishedBy, fp: `${ s.me.finishedBy.owner || s.me.finishedBy.name }:${ s.me.finishedBy.setup ? 'setup' : 'update' }`,
    });
  }
  // Onboarding P5 (U36, A1): one item about Dev's version at a time, `dev-version`, whatever state it is in: available,
  // installing, installed (reload), the services rolling, What changed, going back, paused, or a failure that needs a
  // press. It replaces the release, release-next, release-failed, release-rollback, pin and upgrading items. The
  // words and the state are release-updates.mjs's; a failure that needs a press is Needs you, the rest is news.
  if (s.version) {
    const v = s.version;

    items.push({
      at: '', details: '', notes: '', action: null, menu: [], ...v, why: '', dismissible: v.dismissible !== false && v.group !== 'blocking',
    });
  }
  // Live having changes stable does not is said by the Workbench menu button's pulse and its Live row, not here (the
  // person, 2026-12-20: "With the pulse of the title I don't think we need this live notification under the bell").
  const nonAdmin = s.isAdmin === false || install.admin === false;

  for (const a of s.announcements || []) {
    if (a.audience === 'admins' && nonAdmin) {
      continue;
    }
    if (a.until && Date.parse(a.until) < now) {
      continue;
    }
    // Since P5 a release's announcement is read under its What changed (U22); one with an action keeps its own item.
    if (!a.action && s.version !== undefined) {
      continue;
    }
    add({
      id: `announcement-${ a.id }`, group: 'fyi', title: inboxShort(a.title, 120), notes: a.body, action: a.action ? { id: 'route', label: a.action.label, route: a.action.route } : (a.body ? { id: 'notes', label: 'Read more' } : null), fp: `${ a.id }:${ a.since }`, at: a.date || '',
    });
  }

  const agentOwn = s.agentOwn === undefined ? true : s.agentOwn;
  const adopted = s.adopted === undefined ? true : s.adopted;
  const shown = items.filter((item) => !(nonAdmin && INBOX_ADMIN_ONLY.test(item.id))
    && !(agentOwn !== true && INBOX_AGENT_ONLY.includes(item.id)) && !(adopted !== true && INBOX_ADOPTED_ONLY.includes(item.id)));

  return shown.sort((a, b) => INBOX_GROUPS.indexOf(a.group) - INBOX_GROUPS.indexOf(b.group));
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
    // A quiet item (the version item's news, onboarding P5's U38) pulses the bell but is not counted on it.
    fyiUnread: fyi.filter((i) => i.unread && !i.quiet).length,
    unseen:    shown.filter((i) => i.unseen).length,
    blocking:  shown.some((i) => i.group === 'blocking'),
    heading:  words.join(' · ') || 'Nothing needs you',
  };
}
