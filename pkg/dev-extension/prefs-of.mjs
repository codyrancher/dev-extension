// The preferences in a stored document, as the page reads them (prefs.ts). A module of its own so a
// node test can hold it to prefs-patch.mjs: every key dev-api's PATCH route accepts has to come back
// out of here, or a choice the person made is written and then never read (the Notes backup prompt
// reopened on every visit for that reason, install-onboarding F46).
//
// Known fields are checked and given their empty value when what is stored is the wrong shape. A key
// this build does not know is kept as it was stored: a newer release in another tab may have written
// it, and dropping it here would make it look unset to everything that hands the document on.

/** A deep copy of plain JSON, so nobody edits the kept copy through what this returns. */
function prefsOfCopy(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function prefsOfObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function prefsOfStrings(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
}

/** A record of strings, or an empty one: what came out of JSON is whatever was written. */
function prefsOfStringMap(value) {
  const map = prefsOfObject(value);

  return map ? Object.fromEntries(Object.entries(map).filter(([, v]) => typeof v === 'string')) : {};
}

/** The preferences in `stored`, every known field checked and every unknown one kept; a fresh object each time. */
export function prefsFromStored(input) {
  const stored = prefsOfObject(input) || {};
  const out = prefsOfCopy(stored);
  const focus = prefsOfObject(stored.focus) || {};

  out.defaultRancher = typeof stored.defaultRancher === 'string' ? stored.defaultRancher : '';
  out.trackedIssues = prefsOfStrings(stored.trackedIssues);
  out.cli = typeof stored.cli === 'string' ? stored.cli : '';
  out.focus = {
    ...prefsOfCopy(focus),
    snoozed: prefsOfStringMap(focus.snoozed),
    done:    prefsOfStringMap(focus.done),
  };

  if (prefsOfObject(stored.seen)) {
    out.seen = Object.fromEntries(Object.entries(stored.seen).filter(([, v]) => typeof v === 'number'));
  } else {
    delete out.seen;
  }
  if (typeof stored.seenSince !== 'number') {
    delete out.seenSince;
  }
  if (prefsOfObject(stored.discussions)) {
    out.discussions = Object.fromEntries(Object.entries(stored.discussions)
      .filter(([, d]) => prefsOfObject(d))
      .map(([key, d]) => [key, {
        session: typeof d.session === 'string' ? d.session : '',
        at:      typeof d.at === 'string' ? d.at : '',
        // When the person last saw what its conversation answered (its changedAt then): what is newer is "New".
        ...(typeof d.seenAt === 'string' && d.seenAt ? { seenAt: d.seenAt } : {}),
        // What the discussion is about, as it was when it started, under `anchor:<conversation>`: kept as stored, and
        // cleaned where it is read (discussion-anchor.ts keptAnchor), so this module stays without imports.
        ...(prefsOfObject(d.anchor) && typeof d.anchor.kind === 'string' ? { anchor: prefsOfCopy(d.anchor) } : {}),
      }]));
  } else {
    delete out.discussions;
  }

  // Values (a string or a number), as prefs-patch.mjs lets them be set.
  for (const key of ['setupDone', 'githubUser', 'notesBackup']) {
    if (!['string', 'number'].includes(typeof stored[key])) {
      delete out[key];
    }
  }
  // ── Next up's interrupt duty (My Work, 2026-11-27): 'on' or 'off'; anything else reads as never set, which is off. ──
  if (!['on', 'off'].includes(stored.interruptDuty)) {
    delete out.interruptDuty;
  }
  // ── end ──
  if (Array.isArray(stored.setupLater)) {
    out.setupLater = prefsOfStrings(stored.setupLater);
  } else {
    delete out.setupLater;
  }
  // The inbox's marks: each a plain object, kept as stored (inbox-state.mjs reads them).
  if (prefsOfObject(stored.inbox)) {
    out.inbox = Object.fromEntries(Object.entries(stored.inbox).filter(([, v]) => prefsOfObject(v)));
  } else {
    delete out.inbox;
  }
  // First steps' record (first-steps.mjs): a plain object, kept as stored; anything else reads as none.
  if (!prefsOfObject(stored.firstSteps)) {
    delete out.firstSteps;
  }
  // The conversations closed from their tab (WorkspaceRail.vue): id to when.
  if (prefsOfObject(stored.closedConversations)) {
    out.closedConversations = prefsOfStringMap(stored.closedConversations);
  } else {
    delete out.closedConversations;
  }
  // New conversation runtime: 'structured' or 'tmux'; unset means structured.
  if (!['structured', 'tmux'].includes(stored.chatAdapter)) {
    delete out.chatAdapter;
  }
  if (Array.isArray(stored.pinnedWorkspaces)) {
    out.pinnedWorkspaces = prefsOfStrings(stored.pinnedWorkspaces);
  } else {
    delete out.pinnedWorkspaces;
  }
  return out;
}
