// The person's agent starting, restarting, waiting for room or failed (multi-user phase 3, P3.11; its design review
// 4.1 to 4.3): one set of words for every place that draws it (the drawer's top, a conversation's body, the sign-in
// sheet and the phone's conversation list), from GET /me/agent's `{ state, reason, message, since, restart }`.
// `?drawer-preview=agent-<state>` and `?rail-preview=restart-waiting[-many]` draw them from AGENT_START_PREVIEWS: a
// preview reads nothing and writes nothing.
//
// Plain JavaScript with no imports; every top-level name starts with `agentStart` or `AGENT_START_`.

/** From 90 s a start is "still" starting; after 5 minutes it has failed (design review 4.1). */
export const AGENT_START_SLOW_MS = 90_000;
export const AGENT_START_LATE_MS = 5 * 60_000;

/** Each `reason` code's words after "Your agent didn't start: " (design review 4.3). A code not here says none. */
export const AGENT_START_REASONS = {
  unschedulable: 'it couldn\'t be placed on any node',
  image:         'its image couldn\'t be downloaded',
  crashed:       'it stopped while starting',
  refused:       'this Rancher refused to run it',
  missing:       'part of its setup is missing',
  timeout:       'it took longer than 5 minutes',
  // Not GET /me/agent's: the page's own, when the start call itself failed.
  unreachable:   'Workbench\'s services aren\'t answering',
};

/** The muted line under the drawer's composer while the agent starts, restarts or waits for room (review 4.2). */
export const AGENT_START_COMPOSER = 'What you send goes once your agent is up.';

/** The list of conversations was not answered, and nothing above says why: the drawer and the phone's list read it again. */
export const AGENT_LIST_UNREAD = 'Your conversations can\'t be read just now. Workbench tries again by itself.';

/** How many busy items the waiting body's caret opens (review 3.2): the description still counts all of them. */
export const AGENT_START_CARET_MAX = 5;

/** "1 conversation", "2 automation runs". */
function agentStartCount(n, one, many) {
  return `${ n } ${ n === 1 ? one : many }`;
}

/** A plain reason as a sentence of its own: "Its image couldn't be downloaded." */
function agentStartSentence(why) {
  return why ? `${ why[0].toUpperCase() }${ why.slice(1) }.` : '';
}

/** Whether a failure is the restart's: GET /me/agent's `began`, or the page's own press. */
function agentStartVerb(a, pressed) {
  return a.began === 'restart' || pressed === 'restart' ? 'restart' : 'start';
}

/**
 * The block for one GET /me/agent answer, or null when the agent is running (or stopped, which is not drawn: opening a
 * conversation starts it). `{ state, glyph, text, fix, quote, action, composer }`: `glyph` is UiStatusLine's state
 * (running, waiting, error or info), `quote` the pod's own words for an administrator only, `action` "Try again" where a
 * press helps, `composer` false where nothing sent could go anywhere.
 */
export function agentStartView(agent, {
  now = Date.now(), admin = false, pressed = '', titleOf = (name) => name,
} = {}) {
  const a = agent && typeof agent === 'object' ? agent : {};
  const since = Date.parse(a.since || '');
  const age = Number.isNaN(since) ? 0 : now - since;
  const failed = (verb) => {
    const why = AGENT_START_REASONS[a.reason] || '';

    return {
      state: 'failed', glyph: 'error', text: why ? `Your agent didn't ${ verb }: ${ why }.` : `Your agent didn't ${ verb }.`, fix: '', quote: admin ? String(a.message || '') : '', action: { id: 'start', label: 'Try again' }, composer: false,
    };
  };

  switch (a.state) {
  case 'starting':
    if (age >= AGENT_START_LATE_MS) {
      return failed('start');
    }

    return age >= AGENT_START_SLOW_MS ? {
      state: 'slow', glyph: 'running', text: 'Still starting your agent…', fix: 'It carries on by itself.', quote: '', action: null, composer: true,
    } : {
      state: 'starting', glyph: 'running', text: 'Starting your agent…', fix: 'This takes about a minute.', quote: '', action: null, composer: true,
    };
  case 'restarting': {
    // Named by the workspace's title (review 3.4); more than one is counted.
    const where = Array.isArray(a.restart?.workspaces) ? a.restart.workspaces.filter(Boolean) : [];
    const so = where.length > 1 ? `So it can work in ${ where.length } new workspaces. ` : where.length ? `So it can work in ${ titleOf(where[0]) || where[0] }. ` : '';

    return {
      state: 'restarting', glyph: 'running', text: 'Restarting your agent…', fix: `${ so }Your conversations are kept.`, quote: '', action: null, composer: true,
    };
  }
  case 'no-room':
    return {
      state: 'no-room', glyph: 'waiting', text: 'Your agent is waiting for room on this Rancher.', fix: 'It starts by itself when there is room.', quote: '', action: null, composer: true,
    };
  case 'failed':
    return failed(agentStartVerb(a, pressed));
  // Workbench's first agent, for somebody who is no administrator anymore (dev-api's agent-gate.mjs, whose words these
  // are): the reason first, then what is kept. Nothing failed, and neither time nor another press changes it.
  case 'refused': {
    const said = String(a.message || '');
    const first = said.indexOf('. ') + 1 || said.length;

    return {
      state: 'refused', glyph: 'info', text: said.slice(0, first), fix: said.slice(first).trim(), quote: '', action: null, composer: false,
    };
  }
  default:
    return null;
  }
}

/**
 * The waiting tab's body (review 3.2), from GET /me/agent's `restart`: what the restart waits for, "Restart now" (danger)
 * and a caret that opens each busy item, newest first, at most five. Null when nothing waits, or nothing is busy (the
 * restart has then begun by itself).
 */
export function agentStartWaiting(restart) {
  const busy = Array.isArray(restart?.busy) ? restart.busy.filter((b) => b && b.id) : [];

  if (!restart?.pending || !busy.length) {
    return null;
  }
  const title = (b) => String(b.title || (b.kind === 'run' ? 'an automation' : 'Conversation'));
  let what;

  if (busy.length === 1) {
    const b = busy[0];

    what = b.kind === 'run' ? `the ${ title(b) } run finishes` : b.state === 'asking' ? `you answer ${ title(b) }` : `${ title(b) } finishes`;
  } else {
    const runs = busy.filter((b) => b.kind === 'run').length;
    const conversations = busy.length - runs;

    what = `${ [conversations ? agentStartCount(conversations, 'conversation', 'conversations') : '', runs ? agentStartCount(runs, 'automation run', 'automation runs') : ''].filter(Boolean).join(' and ') } are done`;
  }

  return {
    state:       'waiting',
    icon:        '',
    title:       'Waiting to restart your agent',
    description: `Your agent restarts to reach this workspace once ${ what }. Restarting now stops ${ busy.length === 1 ? 'it' : 'them' }.`,
    action:      { id: 'restart', label: 'Restart now', variant: 'danger' },
    caret:       busy.slice(0, AGENT_START_CARET_MAX).map((b) => ({
      id: `open-${ b.kind === 'run' ? 'run' : 'conversation' }:${ b.id }`, label: `Open ${ title(b) }`, kind: b.kind === 'run' ? 'run' : 'conversation', target: String(b.id), workspace: String(b.workspace || ''),
    })),
    composer: false,
  };
}

/**
 * A conversation's body while its agent is not up (review 4.2, 3.2 and 3.4), for UiEmptyState: `{ state, icon, title,
 * description, action, caret, composer }`, or null to draw the conversation as today. `waits` is true for a
 * conversation in a workspace the restart is for: it draws 3.2's body and its restart words; any other open
 * conversation says only that the agent restarts.
 */
export function agentStartBody(agent, {
  now = Date.now(), pressed = '', waits = false,
} = {}) {
  const a = agent && typeof agent === 'object' ? agent : {};
  const since = Date.parse(a.since || '');
  const slow = !Number.isNaN(since) && now - since >= AGENT_START_SLOW_MS;
  const body = (state, title, description, action = null) => ({
    state, icon: '', title, description, action, caret: [], composer: false,
  });

  if (a.state === 'restarting') {
    return slow ? body('running', 'Still restarting your agent…', 'It carries on by itself.') : body('running', 'Restarting your agent…', waits ? 'So it can work in this workspace. Your conversations are kept.' : 'Your conversations are kept.');
  }
  if (waits && a.state === 'running') {
    return agentStartWaiting(a.restart);
  }
  const view = agentStartView(a, { now, pressed });

  if (!view) {
    return null;
  }
  if (view.state === 'failed') {
    return body('error', `Your agent didn't ${ agentStartVerb(a, pressed) }`, agentStartSentence(AGENT_START_REASONS[a.reason] || ''), { id: 'start', label: 'Try again', variant: 'primary' });
  }

  return body(view.glyph, view.text, view.fix);
}

/**
 * A workspace on another cluster (decision 13; the designer's 10.1): not a failed start. The agent may be fine; dev-api
 * refuses only that workspace's conversation, with a 409 whose `reason` is `downstream`, until phase 5. Drawn where the
 * conversation would be, as UiEmptyState with the cluster icon and no state, no action and no composer. `first` is the
 * adopted person's name, '' unread.
 */
export function agentStartDownstream(first = '') {
  const who = String(first || '').trim();

  return {
    state: 'downstream', icon: 'icon-cluster', title: 'Your agent can\'t work in this workspace yet', description: `This workspace is on another cluster. For now, only ${ who ? `${ who }'s agent` : 'Workbench\'s first agent' } works on other clusters.`, action: null, composer: false,
  };
}

/** The previews' GET /me/agent answers, as of `now`: each state the test site cannot make on demand (design review 7.6). */
export function agentStartPreview(id, now = Date.now()) {
  const at = (ms) => new Date(now - ms).toISOString();
  const base = {
    pod: 'dev-u-u-dana/agent', adopted: false, reason: '', message: '', restart: { pending: false, workspaces: [], busy: [] },
  };
  const busy = (n) => Array.from({ length: n }, (_, k) => ({
    kind: k === 3 ? 'run' : 'conversation', id: `c-${ k + 1 }`, title: ['Plan the release', 'Fix the flaky e2e test', 'Review the cluster list change', 'Nightly triage', 'Answer the design question', 'Tidy the release notes'][k], state: k === 1 ? 'asking' : k === 3 ? 'live' : 'working', workspace: 'lte-issue-12345',
  }));

  return {
    'agent-starting':       { ...base, state: 'starting', since: at(20_000) },
    'agent-slow':           { ...base, state: 'starting', since: at(2 * 60_000) },
    'agent-failed':         {
      ...base, state: 'failed', since: at(6 * 60_000), reason: 'image', message: 'Back-off pulling image "node:24"',
    },
    'agent-no-room':        { ...base, state: 'no-room', since: at(3 * 60_000) },
    'agent-restarting':     { ...base, state: 'restarting', since: at(10_000), restart: { pending: false, workspaces: ['lte-issue-12345'], busy: [] } },
    'restart-waiting':      { ...base, state: 'running', since: at(3_600_000), restart: { pending: true, workspaces: ['lte-issue-12345'], busy: busy(1) } },
    'restart-waiting-many': { ...base, state: 'running', since: at(3_600_000), restart: { pending: true, workspaces: ['lte-issue-12345'], busy: busy(6) } },
  }[String(id || '')] || null;
}
