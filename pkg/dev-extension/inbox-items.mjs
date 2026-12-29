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
import { hookAdminInboxItems } from './hooks/ui-state.mjs';
import {
  roomEasedWords, roomFailedWords, roomLateAction, roomLateWords, roomMine,
} from './room-words.mjs';

export const INBOX_GROUPS = ['blocking', 'needs', 'fyi'];
export const INBOX_GROUP_LABEL = { blocking: 'Blocking', needs: 'Needs you', fyi: 'For your information' };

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

/**
 * The Workbench page a hook's ask names, under `/dev/c/_/`. dev-api keeps the address without its first slash, and a hook
 * may have given all of it, as the browser's address bar has it.
 */
export function inboxAskPage(url) {
  return String(url || '').replace(/^\/*(?:dashboard\/)?(?:dev\/c\/_\/)?/, '');
}

/** A name cut to fit a sentence: `max` characters at most, with an ellipsis when cut. */
export function inboxShort(text, max) {
  const t = String(text || '').trim();

  return t.length > max ? `${ t.slice(0, max - 1).trimEnd() }…` : t;
}

/** What has left the line in the last hour of the reader's own (an administrator's reading has everybody's). */
const roomEnded = (capacity) => (capacity?.ended || []).filter((entry) => entry.mine !== false);

/**
 * The spell of waiting the bell speaks of, `{ from, to }`, or null: from when the first of the reader's things went into
 * line, for as long as others joined before the last one left. The bell says each of its words once in a spell, so
 * `from` is what they are read and dismissed at; `kept` is the spell as last worked out, whose first things may be over
 * an hour old by now.
 *
 * @param {any} capacity
 * @param {{ from?: number, to?: number } | null} [kept]
 */
export function inboxRoomSpell(capacity, kept = null, now = Date.now()) {
  const clock = Date.parse(capacity?.checkedAt || '') || now;
  const spans = [
    ...roomMine(capacity).map((line) => ({ from: Date.parse(line.since) || clock, to: clock })),
    ...roomEnded(capacity).map((entry) => {
      const to = Date.parse(entry.at) || clock;

      return { from: to - (Number(entry.waited) || 0) * 1000, to };
    }),
  ].sort((a, b) => b.to - a.to);

  if (!spans.length) {
    return kept?.from ? { from: kept.from, to: kept.to } : null;
  }
  const { to } = spans[0];
  const from = spans.reduce((first, span) => (span.to >= first ? Math.min(first, span.from) : first), spans[0].from);

  return { from: kept?.from && kept.to >= from ? kept.from : from, to };
}

/** Where Open goes for what left the line: its workspace, or the page that lists it; the Workspaces page for several. */
function roomOpen(entries) {
  const [one] = entries;
  const page = entries.length > 1 ? 'workspaces' : ({ run: 'automations', tool: 'tools' }[one.kind] || 'workspaces');
  const workspace = entries.length === 1 && one.kind !== 'run' && one.workspace !== 'me' ? one.workspace || '' : '';

  return {
    id: 'room-open', label: 'Open', page: workspace ? 'workspace' : page, workspace, run: entries.length === 1 ? one.run || '' : '',
  };
}

/** Rancher's own roles in a project, the strongest first, and what each gives over its pods (multi-user design, 4.3). */
const INBOX_STOCK_ROLES = [
  { kind: 'stock-owner', label: 'Owner', gives: 'full control of' },
  { kind: 'stock-member', label: 'Member', gives: 'a shell in' },
  { kind: 'stock-readonly', label: 'Read-only', gives: 'read access to' },
];

/**
 * The item for somebody whom one of Rancher's own roles lets into the reader's pods, or null: one for a person, by the
 * strongest they have, and new again at another. `role` is Workbench's own, when they have one too.
 */
function stockRoleItem(person) {
  const role = INBOX_STOCK_ROLES.find(({ kind }) => (person?.stockRoles || []).some((one) => one?.kind === kind));

  if (!role) {
    return null;
  }
  const name = inboxShort(person.displayName || person.username || person.userId, 40);
  const title = ['collaborator', 'viewer'].includes(person.role)
    ? `${ name } also has Rancher's ${ role.label } role on your workspaces, which gives ${ role.gives } their pods.`
    : `${ name } has Rancher's ${ role.label } role on your workspaces: no Workbench access, but ${ role.gives } their pods.`;

  return {
    id: `member-stock-${ person.userId }`, group: 'needs', title, action: { id: 'open-members', label: 'Open Members' }, fp: role.kind, wrap: true,
  };
}

/** How long the bell tells of a share, a role or a removal. Past that it is how things are and no news. */
const INBOX_SHARE_MS = 30 * 24 * 60 * 60_000;

/**
 * What the owner of shared workspaces did about the reader (GET /members/notifications, in dev-api's own words): shared
 * them, changed the reader's role, or removed them. One item an owner, the last thing they did: it is what is so now.
 * One with a `member` is to the owner, about a collaborator who lost access to Workbench (Q82): one item each, and no button,
 * since the conversations that ended are the collaborator's to read.
 */
function shareItems(notices, now) {
  const last = new Map();

  for (const notice of notices || []) {
    const at = Date.parse(notice?.at || '');
    const about = notice?.member ? `member-lost-${ notice.member }` : `share-${ notice?.owner }`;

    if (notice?.text && now - at < INBOX_SHARE_MS && !(Date.parse(last.get(about)?.at) >= at)) {
      last.set(about, notice);
    }
  }

  return [...last].map(([about, {
    id, kind, member, text, at, endedCount,
  }]) => {
    const open = kind === 'removed' ? null : { id: 'open-shared', label: 'Open' };
    const action = endedCount > 0 ? { id: 'read-transcripts', label: 'Read them' } : open;

    return {
      id: about, group: 'fyi', title: text, at, action: member ? null : action, fp: String(id), wrap: true,
    };
  });
}

/** The bell's words about room on this Rancher (designs/capacity, section 7): nothing for busy or full alone. */
function roomItems({ capacity, from, watched = {} }) {
  const short = (entry) => ({ ...entry, what: inboxShort(entry.what, 48) });
  const late = roomMine(capacity).filter((line) => line.late).map(short);
  const eased = roomEnded(capacity).filter((entry) => entry.how === 'started' && entry.by === 'room' && Date.parse(entry.at) >= from && !watched[entry.id]).map(short);
  const items = [];

  if (late.length) {
    items.push({
      id: 'room-late', group: 'needs', title: roomLateWords(late), action: roomLateAction(capacity), fp: String(from),
    });
  }
  for (const entry of roomEnded(capacity).filter((one) => one.how === 'failed')) {
    items.push({
      id: `room-failed-${ entry.id }`, group: 'needs', title: inboxShort(roomFailedWords(short(entry)), 120), details: String(entry.why || ''), at: entry.at, action: roomOpen([entry]), fp: String(entry.at),
    });
  }
  if (eased.length) {
    items.push({
      id: 'room-eased', group: 'fyi', title: roomEasedWords(eased), at: eased.map((entry) => entry.at).sort().pop(), action: roomOpen(eased), fp: String(from),
    });
  }

  return items;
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
 *   room          `{ capacity, from, watched }`: the last reading of the room on this Rancher (room.ts), when this spell of
 *                 waiting began (inboxRoomSpell) and the ids that started with a tab on show; null while nobody can tell
 *   members       GET /members' `stockMembers`: the people with one of Rancher's own roles in the reader's project
 *   shares        GET /members/notifications' `items`: what the owners of workspaces shared with the reader did about them,
 *                 and who of the reader's own collaborators lost access to Workbench
 *   notices       what an administrator did to the reader's hooks, tools, workspaces or agent (GET /me/hooks), and
 *   noticesDismissed  the ids of those dismissed in this browser before their marks were kept with the rest
 *   hookItems     the items for the hooks a release broke, ready made: only the page that runs them can tell (inbox.ts)
 *   me            GET /me's answer, or null: its `finishedBy` is the FYI that someone else finished the update (S9)
 *   agentOwn      whether the person has an agent of their own (setup-status `agentOwn`): anything but true leaves
 *                 INBOX_AGENT_ONLY out, null (not known yet) included. Left out, as before phase 2: true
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
    if (service.id === 'policies') {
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

  // What dev-api found when it tried the access policies, and one the apiserver would not take from this page: it keeps
  // the policy from before, which may pass every try (V84).
  const policies = (s.health?.services || []).find((one) => one?.id === 'policies');
  const refused = Object.entries(install.problems || {}).filter(([what, why]) => what.startsWith('admissionregistration.') && /invalid/i.test(why)).map(([what, why]) => `${ what.split('/').pop() }: ${ why }`);
  const rules = [...(policies?.state === 'down' ? [policies.reason] : []), ...refused].join('; ');

  if (rules && !settling) {
    add({
      id: 'service-policies', group: 'blocking', title: 'Workbench\'s access rules aren\'t working, so people could get too much access.', action: { id: 'retry', label: 'Try again' }, details: rules, fp: rules,
      // dev-api tries the rules once a minute, so right after a press that worked its row is still the old one.
      ...(refused.length ? {} : { retried: 'Tried again. If it worked, this goes away within two minutes.' }),
    });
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

  if (s.room?.capacity) {
    roomItems(s.room).forEach(add);
  }
  (s.members || []).map(stockRoleItem).filter(Boolean).forEach(add);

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
  shareItems(s.shares, now).forEach(add);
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

  (s.hookItems || []).forEach(add);
  hookAdminInboxItems(s.notices, s.noticesDismissed).forEach(add);

  const agentOwn = s.agentOwn === undefined ? true : s.agentOwn;
  const shown = items.filter((item) => !(nonAdmin && INBOX_ADMIN_ONLY.test(item.id))
    && !(agentOwn !== true && INBOX_AGENT_ONLY.includes(item.id)));

  return shown.sort((a, b) => INBOX_GROUPS.indexOf(a.group) - INBOX_GROUPS.indexOf(b.group));
}

/**
 * The panel's view of the items, given what was read, seen and dismissed (`state`: `{ [id]: { fp, read, seen,
 * dismissed } }`): `{ shown, dismissed, badge, fyi, fyiUnread, unseen, blocking, heading }`: `badge` counts the unread
 * Blocking and Needs you items, `fyi` and `fyiUnread` the For your information ones, and `unseen` the shown items in
 * any group the open panel has not shown yet (the bell pulses for those). An item dismissed, read or seen at another
 * fingerprint is new again. One that stands for several (`parts`: `[{ id, fp }]`) is what each of them is.
 */
export function inboxView(items, state, now = Date.now()) {
  const held = (item) => {
    const marks = (item.parts || [item]).map(({ id, fp }) => (state?.[id]?.fp === String(fp) ? state[id] : null));
    const all = (kind) => Math.min(...marks.map((entry) => Number(entry?.[kind]) || 0));

    return { read: all('read'), seen: all('seen'), dismissed: all('dismissed') };
  };
  const shown = [];
  const dismissed = [];

  for (const item of items || []) {
    const entry = held(item);

    if (item.dismissible && entry.dismissed) {
      if (now - entry.dismissed < 30 * 24 * 60 * 60_000) {
        dismissed.push(item);
      }
      continue;
    }
    // Unseen until the panel has shown it at this fingerprint (nextup-cards-v3.md §4.3): what the bell pulses for.
    shown.push({ ...item, unread: item.group === 'fyi' ? !entry.read : true, unseen: !entry.seen });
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
