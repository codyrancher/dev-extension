// The inbox: one place for what is not about what is on screen (the notifications spec, 3.2 and its addenda). The bell
// at the right of the Dev bar draws it (components/InboxBell.vue); any page may read it.
//
//   inboxView()                 `{ shown, dismissed, badge, fyi, fyiUnread, blocking, heading }` now (inbox-items.mjs)
//   watchInbox(cb)              cb now and on every change; answers the stop
//   openInbox(itemId?)          open the panel, at one item when named
//   closeInbox()                close it; resolves once the phone sheet's history entry is gone
//   runInboxAction(item)        do what the item's button says; resolves true when it is done
//   dismissInboxItem(item), restoreInboxItem(item), markInboxRead() (the open panel's items seen, its FYI read)
//   inboxAsks(), answerAsk(service, reason) the integration asks still open, and one of them answered
//   followBrowserSignin(cb)     the sign-in of the agents' browser, for whoever has one
//
// Item ids are stable: dev-api, apiservice, service-<id>, setup-<row>, github, github-default, cli, credential,
// ask-<service>, vpn, github-signin, github-scope, dev-version (onboarding P5: every state of Dev's version, in one
// slot, replacing release, release-next, release-failed, release-rollback, pin and upgrading), and
// announcement-<id>, room-late, room-eased and room-failed-<entry> (what waits for room on this Rancher),
// hook-admin-<notice> (what an administrator did to the person's things), member-stock-<user> (Members),
// share-<owner> (somebody shared their workspaces with the person, changed their role or removed them), and
// hook-upgrade-<hook> and hooks-upgrade (hooks a release broke; the second has the marks of its hooks). Which items
// exist is inbox-items.mjs's; what was read and dismissed is inbox-state.mjs's, kept in the person's preferences
// (`prefs.inbox`) and in this browser until dev-api keeps that field.
import { reactive, watch as vueWatch } from 'vue';
import { installState, retryClusterInstall } from './install-state';
import {
  probeDevApiHealth, currentOwner, releasePin, OUR_VERSION, meNow, readMe, setSecretKeys,
} from './api';
import { watchSetupStatus, setupHealth } from './setup-status';
import { releaseNotice, watchReleaseNotice } from './release-notice';
import { readAgentCredential, renewAgentCredential } from './credential';
import { openSetupPrompt } from './setup-prompt';
import { ask as askConnect, connectContext, readConnectionMeta } from './connect';
import { connectionOf } from './connections.mjs';
import { promptForSecret } from './secret-prompt';
import { onPrefs, readPrefs, patchPrefs, PrefsOp } from './prefs';
import { devApi } from './http';
import { watch as watchApi } from './events';
import { readKept, writeKept } from './page-memory.mjs';
import { scopedKey } from './local-scope.mjs';
import {
  historyEntryBack, historyEntryIs, historyEntryMark, historyEntryState, historyEntryTop, historyEntryWhenStill,
} from './history-entry.mjs';
import { subscribeNow } from './now';
import {
  INBOX_ADMIN_ONLY, inboxItems, inboxView as viewOf, inboxLater, inboxPreview, inboxAskPage, inboxRoomSpell,
} from './inbox-items.mjs';
import {
  openRoom, room, ROOM_PREVIEW, watchRoom,
} from './room';
import { hookUpgradeInboxItems } from './hooks/ui-state.mjs';
import { inboxStateMerge, inboxStateMark, inboxStateCarryOver, inboxSeen } from './inbox-state.mjs';
import { liveDiffers } from './live-differs.mjs';
import { meRecordAdopted, meRecordAgentOwn } from './me-record.mjs';
import { storeScopeRun } from './store-scope.mjs';
import { releasePinLine, releasePinStops } from './release-pin.mjs';
import { onReleaseNews } from './release-install';
import { updates, updatesView, watchUpdates } from './release-updates';
import { LIVE_FEED_EVERY_MS } from './live-feed.mjs';
import { VPN_PATH } from './vpn';
import { GITHUB_SIGNIN_PATH } from './github-signin';
import { ANNOUNCEMENTS } from './announcements.generated';
import { dashboardApp } from './dashboard-app';
import {
  AGENTS_ROUTE, BLANK_CLUSTER, DEV_PRODUCT, SETUP_ROUTE, TOOLS_ROUTE, WORKSPACE_ROUTE, WORKSPACES_ROUTE,
} from './config/constants';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
/** The spell of waiting the bell speaks of (inboxRoomSpell), and what of it started while a tab was on show, by id. */
type RoomKept = { from?: number; to?: number; watched?: Record<string, 1> };
type Mark = { fp: string; read?: number; seen?: number; dismissed?: number; at?: number };

/** What the bell draws, and the requests for the prompts DevShell owns. */
export const inboxState = reactive<{
  /** The person's marks are read: nothing is listed before, so a dismissed item never shows for a frame. */
  ready: boolean;
  open: boolean;
  /** The item the panel was opened at. */
  focusId: string;
  /** A prompt an item's button asked DevShell to open: 'vpn' or 'github-signin'. */
  forced: string;
  /** Generic browser sign-in modal requested by a `session-ask` notification (`design.md` §2.2). */
  sessionAskModal: { id: string; label: string; url: string } | null;
  view: Json;
}>({
  ready: false, open: false, focusId: '', forced: '', sessionAskModal: null, view: viewOf([], {}),
});

const src = reactive<{
  setup: Json; credential: Json; live: Json; asks: Json[]; sessionAsks: Json[]; vpnStatus: Json; signinStatus: Json; pin: string; connections: Json; ends: Json;
  owner: string; local: Record<string, Mark>; prefs: Record<string, Mark> | null; asked: Record<string, { at: string; reason: string }>; now: number;
  releaseNews: Json[]; room: RoomKept; members: Json[]; shares: Json[]; notices: Json[]; hookItems: Json[]; authorSaved: boolean;
}>({
  setup: null, credential: null, live: null, asks: [], sessionAsks: [], vpnStatus: null, signinStatus: null, pin: '', connections: null, ends: null, owner: '', local: {}, prefs: null, asked: {}, now: Date.now(), releaseNews: [], room: {}, members: [], shares: [], notices: [], hookItems: [], authorSaved: false,
});

const listeners = new Set<(view: Json) => void>();
let started = false;
/** `?inbox-preview=` (inbox-items.mjs inboxPreview): one of phase 2's items from fixtures, for captures. Its press does nothing. */
const PREVIEW = inboxPreview(typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('inbox-preview') || '');
let carried = false;

/** What was dismissed while this browser alone kept that, before these marks were kept with the rest: still dismissed. */
function dismissedBefore(key: string): Set<string> {
  try {
    const ids = JSON.parse(window.localStorage.getItem(key) || '[]');

    return new Set(Array.isArray(ids) ? ids.map(String) : []);
  } catch {
    return new Set();
  }
}

const noticesDismissed = dismissedBefore('dev.hooks.adminNoticeDismissed');

function localKey(): string {
  return `inbox.${ src.owner || 'anyone' }`;
}

/** When each timeless item was first seen at its fingerprint (inboxSeen). Not reactive: recompute writes it. */
let seen: Record<string, { fp: string; at: string }> = {};

function seenKey(): string {
  return `inbox-seen.${ src.owner || 'anyone' }`;
}

function askedKey(): string {
  return `inbox-asked.${ src.owner || 'anyone' }`;
}

function roomKey(): string {
  return `inbox-room.${ src.owner || 'anyone' }`;
}

function readJson(key: string): Json {
  try {
    const value = JSON.parse(readKept(key) || '{}');

    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** The version the person's Rancher runs, or this tab's when that is unread. */
function installedVersion(): string {
  return releaseNotice.installed || OUR_VERSION;
}

/** Announcements this release or an earlier one shipped: a live build's next one shows in its own tab only. */
function shippedAnnouncements(): Json[] {
  const newest = inboxLater(OUR_VERSION, installedVersion()) ? OUR_VERSION : installedVersion();

  return ANNOUNCEMENTS.filter((a) => !inboxLater(a.since, newest));
}

/** The live build against the installed release (live-differs.mjs), for the menu button's pulse and the menu's Live row. */
export function liveDiffNow(): { differs: boolean; why: string; fp: string } {
  return src.live ? liveDiffers(src.live, installedVersion()) : { differs: false, why: '', fp: '' };
}

/** The one item about Dev's version (release-updates.ts), or null; `?update=<id>` draws a preview's, as Settings does. */
function versionItem(): Json {
  try {
    const preview = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('update') || '' : '';

    return updatesView(preview).inbox || null;
  } catch {
    return null;
  }
}

/**
 * A1: what was read or dismissed under the ids the version item replaced stays read or dismissed. The `release` item
 * of a version ("<v>:current", "<v>:older") answers for `dev-version`'s "installed:<v>" and "reload:<v>", so an
 * update that ships P5 never brings back a release the person already put away.
 */
function carriedMarks(items: Json[], marks: Record<string, Mark>): Record<string, Mark> {
  const item = items.find((i) => i.id === 'dev-version');
  const old = marks.release;
  const version = String(item?.fp || '').replace(/^(installed|reload):/, '');

  if (!item || marks['dev-version']?.fp === String(item.fp) || !old || !/^(installed|reload):/.test(String(item.fp)) || !String(old.fp || '').startsWith(`${ version }:`)) {
    return marks;
  }

  return { ...marks, 'dev-version': { ...old, fp: String(item.fp) } };
}

/** The integration asks still to be answered, of those this person can answer: the VPN's are an administrator's. */
function openAsks(): Json[] {
  return src.asks.filter((ask: Json) => {
    if (installState.admin === false && INBOX_ADMIN_ONLY.test(`ask-${ ask.service }`)) {
      return false;
    }

    return ask.service === 'author' ? !src.authorSaved : (src.setup?.steps || []).find((s: Json) => s.id === ask.service)?.state !== 'done';
  });
}

function recompute(): void {
  const vpnAsk = src.asked.vpn;
  const signinAsk = src.asked.signin;
  const health = src.setup ? setupHealth() : null;
  const items = inboxItems({
    install:       installState,
    setup:         src.setup,
    health:        PREVIEW?.people ? { ...(health || {}), people: PREVIEW.people } : health,
    update:        { ours: OUR_VERSION, installed: releaseNotice.installed, release: releaseNotice.release },
    credential:    src.credential,
    connections:   src.connections,
    ends:          src.ends,
    asks:          openAsks(),
    sessionAsks:   src.sessionAsks,
    vpn:           vpnAsk && src.vpnStatus?.phase !== 'connected' ? vpnAsk : null,
    signin:        signinAsk && !src.signinStatus?.signedIn ? signinAsk : null,
    pin:           src.pin,
    releaseNews:   src.releaseNews,
    announcements: shippedAnnouncements(),
    room:          room.state === 'read' ? { capacity: room.capacity, from: src.room.from || 0, watched: src.room.watched } : null,
    version:       versionItem(),
    members:       src.members,
    shares:        src.shares,
    notices:       src.notices,
    noticesDismissed,
    hookItems:     src.hookItems,
    me:            PREVIEW?.me || meNow.record,
    agentOwn:      src.setup ? src.setup.agentOwn : null,
    now:           src.now,
  });

  // Nothing is listed before this browser's marks are read: a dismissed item must not show for even a frame (criterion 16).
  if (!inboxState.ready) {
    inboxState.view = viewOf([], {});
  } else {
    const timed = inboxSeen(items, seen, Date.now());

    if (timed.changed) {
      seen = timed.seen as Record<string, { fp: string; at: string }>;
      writeKept(seenKey(), JSON.stringify(seen));
    }
    inboxState.view = viewOf(timed.items, carriedMarks(timed.items, inboxStateMerge(src.prefs || {}, src.local) as Record<string, Mark>), src.now);
  }
  for (const listener of [...listeners]) {
    try {
      listener(inboxState.view);
    } catch {
      // A listener's own failure is its business.
    }
  }
}

/** Remember an ask the server will forget on "Not now": the item stays until the thing it asks for is done or dismissed. */
function rememberAsk(kind: 'vpn' | 'signin', asks: Json[], done: boolean): void {
  const latest = Array.isArray(asks) && asks.length ? asks[asks.length - 1] : null;
  let next = src.asked;

  if (done) {
    if (!next[kind]) {
      return;
    }
    const { [kind]: _gone, ...rest } = next;

    next = rest;
  } else if (latest && latest.at !== next[kind]?.at) {
    next = { ...next, [kind]: { at: String(latest.at || ''), reason: String(latest.reason || '') } };
  } else {
    return;
  }
  src.asked = next;
  writeKept(askedKey(), JSON.stringify(next));
}

/** Since when this tab has been on show without a break; 0 while it is not. */
let shownSince = 0;

function noteShown(): void {
  const shown = typeof document === 'undefined' || document.visibilityState !== 'hidden';

  shownSince = shown ? shownSince || Date.now() : 0;
}

/**
 * The reading's spell of waiting, kept in this browser, and what of it started with this tab on show: the page showed
 * that as it happened, so no tab says it again.
 */
function noteRoom(): void {
  if (!inboxState.ready || room.state !== 'read') {
    return;
  }
  const { capacity } = room;
  const kept = src.room;
  const spell = inboxRoomSpell(capacity, kept);
  // dev-api's clock against this one, for what it says happened when.
  const ahead = (Date.parse(capacity?.checkedAt || '') || Date.now()) - Date.now();
  const watched = Object.fromEntries((capacity?.ended || [])
    .filter((entry: Json) => kept.watched?.[entry.id] || (shownSince && Date.parse(entry.at) - ahead >= shownSince))
    .map((entry: Json) => [entry.id, 1]));
  const next = { ...(spell || {}), ...(Object.keys(watched).length ? { watched } : {}) } as RoomKept;

  if (JSON.stringify(next) === JSON.stringify(kept)) {
    return;
  }
  src.room = next;
  if (!ROOM_PREVIEW) {
    writeKept(roomKey(), JSON.stringify(next));
  }
}

/** Write marks here at once, and to the person's preferences, which a dev-api older than `prefs.inbox` refuses. */
function keepMarks(next: Record<string, Mark>): void {
  src.local = { ...src.local, ...next };
  writeKept(localKey(), JSON.stringify(src.local));
  patchPrefs(Object.entries(next).map(([id, value]) => ({ op: 'set', path: `inbox.${ id }`, value }) as PrefsOp)).catch(() => undefined);
}

/** An item's next marks: its own, or one for each of what it stands for (`parts`, inbox-items.mjs). */
function marksOf(item: Json, ...kinds: ('read' | 'seen' | 'dismissed' | 'restored')[]): Record<string, Mark> {
  const merged = inboxStateMerge(src.prefs || {}, src.local) as Record<string, Mark>;
  const now = Date.now();

  return Object.fromEntries((item.parts || [item]).map((part: Json) => [part.id, kinds.reduce((mark, kind) => inboxStateMark(mark, part, kind, now) as Mark, merged[part.id])]));
}

/** On the first load that can, the marks kept in this browser go into the person's preferences once (criterion 13c). */
function carryOver(): void {
  if (carried || src.prefs === null) {
    return;
  }
  const ops = inboxStateCarryOver(src.prefs, src.local) as PrefsOp[];

  carried = true;
  if (ops.length) {
    patchPrefs(ops).catch(() => {
      // A dev-api older than the field: kept here, and tried again on the next load.
      carried = false;
    });
  }
}

/** Whether the person's commit author is saved, which no setup step says: dev-api keeps the ask for a day all the same. */
async function readAuthor(): Promise<void> {
  const keys = await setSecretKeys().catch(() => null);

  if (keys) {
    src.authorSaved = ['GIT_NAME', 'GIT_EMAIL'].every((key) => keys.includes(key));
  }
}

function start(): void {
  if (started) {
    return;
  }
  started = true;
  // Started once per tab, so it runs in the tab's scope: in the first caller's, every watcher below stopped with that
  // component and the inbox never derived its list again (store-scope.mjs).
  storeScopeRun(follow);
}

/** Everything the inbox follows, set up once. */
function follow(): void {
  watchReleaseNotice();
  watchUpdates();
  // The release hand-off's news, which used to be a growl (release-install.ts).
  onReleaseNews((news: Json) => {
    src.releaseNews = [...src.releaseNews.filter((n: Json) => n.kind !== news.kind), news];
  });
  watchSetupStatus((s) => {
    src.setup = s;
    // What each saved connection said about itself (its expiry): metadata only, never a value.
    readConnectionMeta().then((meta) => {
      src.connections = meta;
    }).catch(() => undefined);
    void readAuthor();
  });
  onPrefs((prefs: Json) => {
    src.prefs = prefs?.inbox && typeof prefs.inbox === 'object' ? prefs.inbox : {};
  });
  // Nothing is listed until both copies of the marks are read (criterion 16): the person's preferences, or their
  // failure (a dev-api older than the field), within 4 s, and this browser's.
  const prefsRead = Promise.race([
    readPrefs().then((prefs: Json) => {
      src.prefs = prefs?.inbox && typeof prefs.inbox === 'object' ? prefs.inbox : {};
    }).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 4000)),
  ]);
  const ownerRead = currentOwner().catch(() => '').then((owner) => {
    src.owner = owner;
    src.local = readJson(localKey());
    src.asked = readJson(askedKey());
    src.room = ROOM_PREVIEW ? {} : readJson(roomKey());
    seen = readJson(seenKey());
  });

  Promise.all([prefsRead, ownerRead]).then(() => {
    inboxState.ready = true;
    recompute();
  });
  // A reload with the phone's sheet up keeps its history entry: step off it once the router is up, so the next Back
  // leaves the page as it should.
  try {
    window.addEventListener('popstate', onStaleSheetEntry);
  } catch {
    // No window: no history.
  }
  Promise.resolve(router()?.isReady?.()).catch(() => undefined).then(() => setTimeout(onStaleSheetEntry, 0));
  ownerRead.then(() => {
    try {
      window.addEventListener('storage', (event) => {
        const kept = (key: string) => event.key === scopedKey(`dev-extension.${ key }`);

        if (kept(localKey())) {
          src.local = readJson(localKey());
        } else if (kept(askedKey())) {
          src.asked = readJson(askedKey());
        } else if (kept(roomKey())) {
          src.room = readJson(roomKey());
        }
      });
    } catch {
      // No window: nothing to follow.
    }
  });
  // dev-api's documents are watched once it answers: for somebody it refuses they would only be a 403 a minute.
  let watching = false;
  // Only what is an administrator's: the shared VPN (dev-api tells anybody else no more than that), the live slot and
  // the release's pin.
  const whenUp = (up: boolean) => {
    if (!up || watching || installState.admin !== true) {
      return;
    }
    watching = true;
    watchApi(VPN_PATH, (value: Json) => {
      src.vpnStatus = value || null;
      rememberAsk('vpn', value?.asks, value?.phase === 'connected');
    }, { every: 5000 });
    // The live slot: an administrator's tab follows it anyway (live-feed.ts), so this shares that watch.
    watchApi('/live', (record: Json) => {
      src.live = record || null;
    }, { every: LIVE_FEED_EVERY_MS });
    releasePin().then((pin: Json) => {
      src.pin = releasePinStops(pin, OUR_VERSION) ? releasePinLine(pin, OUR_VERSION) : '';
    }).catch(() => undefined);
  };

  vueWatch(() => installState.devApiReachable && installState.admin === true, whenUp, { immediate: true });
  // What waits on the person themself, which dev-api tells each of them (V82): everybody's bell has theirs.
  let watchingOwn = false;

  vueWatch(() => installState.devApiReachable, (reachable) => {
    if (!reachable || watchingOwn) {
      return;
    }
    watchingOwn = true;
    watchApi('/secrets/asks', (value: Json) => {
      src.asks = Array.isArray(value?.asks) ? value.asks : [];
    }, { every: 60_000 });
    followBrowserSignin((value: Json) => {
      src.signinStatus = value || null;
      rememberAsk('signin', value?.asks, !!value?.signedIn);
    });
    // When each saved token ends (dev-api's token-ends.mjs): each person's own, so everyone's bell has theirs.
    watchApi('/me/token-ends', (value: Json) => {
      src.ends = value?.tokens || null;
    }, { every: 60_000 });
    watchApi('/me/session-asks', (value: Json) => {
      src.sessionAsks = Array.isArray(value?.asks) ? value.asks : [];
    }, { every: 30_000 });
    // What an administrator did to the person's things comes with their hooks, which the loader follows at this beat.
    watchApi('/me/hooks', (value: Json) => {
      src.notices = Array.isArray(value?.notices) ? value.notices : [];
    }, { every: 5000 });
    // Pushed when a role in the person's project changes: whom to look at in Members is not only for whoever opens it.
    watchApi('/members', (value: Json) => {
      src.members = Array.isArray(value?.stockMembers) ? value.stockMembers : [];
    }, { every: 300_000 });
    // What the owners of workspaces shared with the person did about them: shared, another role, or no longer.
    watchApi('/members/notifications', (value: Json) => {
      src.shares = Array.isArray(value?.items) ? value.items : [];
    }, { every: 60_000 });
  }, { immediate: true });
  // What waits for room: anybody's who starts something, so it is not only an administrator's. A dev-api without it
  // answers 404, and nothing is listed.
  let watchingRoom = false;

  vueWatch(() => installState.devApiReachable, (reachable) => {
    if (reachable && !watchingRoom) {
      watchingRoom = true;
      watchRoom();
    }
  }, { immediate: true });
  noteShown();
  try {
    document.addEventListener('visibilitychange', noteShown);
  } catch {
    // No document: nothing is on show.
  }
  // Before the list is derived below, so that what started in front of the person is never listed for a frame.
  vueWatch([() => room.capacity, () => room.state, () => inboxState.ready], noteRoom, { immediate: true });
  const readCredential = () => {
    if (installState.admin === true) {
      readAgentCredential().then((c) => {
        src.credential = c;
      }).catch(() => undefined);
    }
  };

  vueWatch(() => installState.admin, readCredential, { immediate: true });
  setInterval(readCredential, 10 * 60_000);
  subscribeNow(60_000, (t) => {
    src.now = t;
  });
  readMe().catch(() => undefined);
  vueWatch([() => meNow.known, () => meNow.record, () => installState.admin, () => installState.phase, () => installState.devApiReachable, () => installState.steps.map((s) => `${ s.status }${ s.stuck }`).join(), () => releaseNotice.installed, () => releaseNotice.release, () => room.capacity, () => room.state, src], recompute, { deep: true });
  // The version item moves with its own reads (release-updates.ts); only a change to what it says is a recompute.
  vueWatch(() => {
    void updates.now;
    const item = versionItem();

    return item ? `${ item.group }|${ item.fp }|${ item.title }|${ item.action?.id || '' }` : '';
  }, recompute);
  vueWatch(() => src.prefs, carryOver);
  recompute();
}

/**
 * The sign-in of the agents' browser, told to `cb` as it changes; answers the stop. For whoever has an agent with a
 * browser of its own. Not for somebody who has Workbench's first agent and is no administrator any more: dev-api refuses
 * them that one's browser (agent-gate.mjs).
 */
export function followBrowserSignin(cb: (status: Json) => void): () => void {
  let stop: (() => void) | null = null;
  const theirs = () => installState.admin === false && meRecordAgentOwn(meNow.record, meNow.known) === true && meRecordAdopted(meNow.record, meNow.known) === false;
  const stopLooking = vueWatch(() => installState.admin === true || theirs(), (yes) => {
    if (yes && !stop) {
      stop = watchApi(GITHUB_SIGNIN_PATH, cb, { every: 30_000 });
    }
  }, { immediate: true });

  return () => {
    stopLooking();
    stop?.();
  };
}

let stopHooks: (() => void) | undefined;

/** The hooks a release broke, from hooks/loader.ts's state. It hands that over: it imports this file, not the reverse. */
export function followHooks(state: Json): void {
  stopHooks?.();
  storeScopeRun(() => {
    stopHooks = vueWatch(() => hookUpgradeInboxItems(state, OUR_VERSION), (items) => {
      src.hookItems = items;
    }, { immediate: true });
  });
}

export function inboxView(): Json {
  start();

  return inboxState.view;
}

/** `cb` now and on every change; answers the stop. */
export function watchInbox(cb: (view: Json) => void): () => void {
  start();
  listeners.add(cb);
  Promise.resolve().then(() => {
    if (listeners.has(cb)) {
      cb(inboxState.view);
    }
  });

  return () => {
    listeners.delete(cb);
  };
}

/** Open the panel, at one item when named (My Work's Get set up links here instead of repeating a problem). */
export function openInbox(itemId = ''): void {
  start();
  inboxState.focusId = itemId;
  inboxState.open = true;
}

/*
 * On a phone the panel is a full-screen sheet, and a phone's Back closes a sheet (criterion 57): one history entry at
 * the same URL while it is up, as CodeDiscussion's and Next up's sheets do. Back pops it and the sheet closes on the
 * page it was opened on; any other close takes the entry away again, so none pile up. The entry is marked with an id
 * of its own (history-entry.mjs): `true` was copied into every entry pushed over it, and read there as the sheet's.
 */
const SHEET_KEY = 'devInboxSheet';
/** The mark of the sheet's entry while history holds it, or ''. */
let sheetMark = '';
/** The sheet's entry waits for a Back on its way to land. */
let sheetPending = false;

function onSheetPop(): void {
  if (sheetMark && !historyEntryIs(window.history.state, SHEET_KEY, sheetMark)) {
    sheetMark = '';
    window.removeEventListener('popstate', onSheetPop);
    inboxState.open = false;
    inboxState.focusId = '';
  }
}

/**
 * On a sheet's entry with no sheet up: after a reload with it open, or Forward after Back closed it. The entry under
 * it is the same page, so stepping back to it changes nothing on screen and leaves Back meaning "leave this page".
 */
function onStaleSheetEntry(): void {
  if (!sheetMark && !sheetPending && !inboxState.open && historyEntryTop(window.history.state) === SHEET_KEY) {
    historyEntryBack();
  }
}

/** The bell opened the panel as the phone's sheet. */
export function inboxSheetShown(): void {
  if (sheetMark || sheetPending || !inboxState.open) {
    return;
  }
  sheetPending = true;
  historyEntryWhenStill(() => {
    sheetPending = false;
    if (sheetMark || !inboxState.open) {
      return;
    }
    try {
      const mark = historyEntryMark('inbox');

      window.history.pushState(historyEntryState(window.history.state, SHEET_KEY, mark), '');
      sheetMark = mark;
      window.addEventListener('popstate', onSheetPop);
    } catch {
      // A browser that will not take the entry still has the sheet's close button.
    }
  });
}

/**
 * Take the sheet's entry away, if it is still the current one, and resolve once the browser has: a fix that goes to
 * another page waits for this, or the late Back would undo its navigation.
 */
function dropSheetEntry(): Promise<void> {
  if (!sheetMark) {
    return Promise.resolve();
  }
  const mark = sheetMark;

  sheetMark = '';
  window.removeEventListener('popstate', onSheetPop);
  if (!historyEntryIs(window.history.state, SHEET_KEY, mark)) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const done = () => {
      window.removeEventListener('popstate', done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 600);

    window.addEventListener('popstate', done);
    if (!historyEntryBack()) {
      done();
    }
  });
}

export function closeInbox(): Promise<void> {
  inboxState.open = false;
  inboxState.focusId = '';

  return dropSheetEntry();
}

export function dismissInboxItem(item: Json): void {
  if (item?.dismissible) {
    keepMarks(marksOf(item, 'dismissed'));
    const id = String(item?.id || '');

    if (id.startsWith('session-ask-')) {
      const askId = String(item?.action?.askId || id.slice('session-ask-'.length)).trim();

      if (askId) {
        devApi(`/me/session-asks/${ encodeURIComponent(askId) }`, { method: 'DELETE' }).catch(() => undefined);
      }
    }
  }
}

export function restoreInboxItem(item: Json): void {
  keepMarks(marksOf(item, 'restored'));
}

/**
 * The panel has been open long enough to have been seen (800ms, InboxBell): every item it showed is `seen` at its
 * fingerprint, so the bell stops pulsing until a new item comes or one changes, and its FYI items are read too, so
 * they leave the count; Needs you and Blocking keep their count until fixed or dismissed (nextup-cards-v3.md §4.3).
 * Kept like `read`, here and in the person's preferences, in one write.
 */
export function markInboxRead(): void {
  const next: Record<string, Mark> = {};

  for (const item of inboxState.view.shown || []) {
    if (item.group === 'fyi' && (item.unseen || item.unread)) {
      Object.assign(next, marksOf(item, 'seen', 'read'));
    } else if (item.unseen) {
      Object.assign(next, marksOf(item, 'seen'));
    }
  }
  if (Object.keys(next).length) {
    keepMarks(next);
  }
}

function router(): Json {
  return dashboardApp()?.config?.globalProperties?.$router;
}

/** Do what an item's button says. Resolves true when it is done, so the bell can say "Done" before the item goes. */
export async function runInboxAction(item: Json): Promise<boolean> {
  const action = item?.action || {};

  if (PREVIEW && /^(people-|finished-by$)/.test(String(item?.id || ''))) {
    return true;
  }

  switch (action.id) {
  case 'retry': {
    await retryClusterInstall();
    await probeDevApiHealth();
    recompute();
    const still = inboxState.view.shown.find((one: Json) => one.id === item.id);

    // A row that is fixed leaves the list by itself, so "Done" would only be read on one that is not.
    if (still) {
      throw new Error(still.retried || 'Still not working. This goes away by itself once it does.');
    }

    return true;
  }
  case 'setup':
    await closeInbox();
    await router()?.push({ name: SETUP_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } }).catch(() => undefined);

    return false;
  case 'github':
    await closeInbox();

    return openSetupPrompt('github');
  case 'github-replace':
    await closeInbox();

    // Over the page the person is on, with the reason already said and the field empty (the design's 4.1).
    return askConnect('github', { mode: 'replace', reason: 'This token has expired or was revoked.' });
  case 'connection-replace':
    await closeInbox();
    if (action.service === 'agent') {
      return (await import('./agent-signin')).askAgentSignin();
    }

    return askConnect(action.service, { mode: 'replace' });
  case 'connection-open': {
    const url = connectionOf(action.service, connectContext())?.base;

    // Before anything is waited for: a browser opens a tab only while it still counts the press.
    if (url) {
      window.open(url, '_blank', 'noopener');
    }
    await closeInbox();

    return false;
  }
  case 'signin': {
    await closeInbox();
    // Claude Code's sign-in is its own sheet (agent-signin.ts); Antigravity's is still its conversation's, in the drawer.
    if (!/Antigravity/.test(String(item?.title || ''))) {
      return (await import('./agent-signin')).askAgentSignin();
    }
    const { openAgentPanel } = await import('./overlay');

    await openAgentPanel();

    return false;
  }
  case 'renew':
    await renewAgentCredential();
    src.credential = await readAgentCredential().catch(() => null);

    return true;
  case 'connect':
    await closeInbox();

    return answerAsk(action.service, item.why);
  case 'vpn':
  case 'github-signin':
    await closeInbox();
    if (action.id === 'vpn') {
      return askConnect('vpn');
    }

    return askConnect('browser');
  case 'reload':
    window.location.reload();

    return true;
  case 'room':
    await closeInbox();
    openRoom();

    return false;
  case 'room-open':
    await closeInbox();
    await router()?.push({
      name: ({
        workspace: WORKSPACE_ROUTE, automations: AGENTS_ROUTE, tools: TOOLS_ROUTE,
      } as Record<string, string>)[action.page] || WORKSPACES_ROUTE,
      params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, ...(action.workspace ? { workspace: action.workspace } : {}) },
      ...(action.run ? { query: { run: action.run } } : {}),
    }).catch(() => undefined);

    return false;
  case 'route':
    await closeInbox();
    await router()?.push({ name: action.route, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } }).catch(() => undefined);

    return false;
  case 'session-ask': {
    await closeInbox();
    const targetUrl = String(action.url || '').trim();

    if (action.mode === 'route') {
      await router()?.push(`/${ DEV_PRODUCT }/c/${ BLANK_CLUSTER }/${ inboxAskPage(targetUrl) }`).catch(() => undefined);

      return false;
    }
    inboxState.sessionAskModal = {
      id:    String(action.askId || item?.id || ''),
      label: String(action.askLabel || item?.askLabel || ''),
      url:   targetUrl,
    };

    return false;
  }
  default:
    return false;
  }
}

/**
 * What an ask is for, set up: its sheet, or for the commit author the person's GitHub account, which says it with nothing
 * asked. With no account to say it (no token saved), its own sheet asks. True once it is saved.
 */
export async function answerAsk(service: string, reason = ''): Promise<boolean> {
  const saved = await promptForSecret(service, reason);

  if (service !== 'author') {
    return saved;
  }
  await readAuthor();
  if (!src.authorSaved && await askConnect('author', { mode: 'replace' })) {
    await readAuthor();
  }

  return src.authorSaved;
}

/** The integration asks as the bell lists them, for DevShell's one-tab prompt (ask-prompt.mjs). */
export function inboxAsks(): Json[] {
  start();

  return openAsks();
}
