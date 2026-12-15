// What the Go back sheet says about agents (multi-user phase 3, P3.11 and P3.12; its design review 6.5): the viewer's
// own agent first, then everyone else's, from GET /system/agent-pods. Going back before the release that started a
// person's pod stops that pod (Go back scales it to 0 and deletes nothing), so the sheet says whose stop before the
// press. An administrator may see other people's names and counts (D7).
//
// Plain JavaScript; every top-level name starts with `goBackAgents` or `GO_BACK_AGENTS_`.
import { releaseInstallCompare } from './release-install.mjs';

/** How many other people are named before "and 2 others". */
export const GO_BACK_AGENTS_NAMED = 3;

/** "1 conversation is", "3 conversations are". */
function goBackAgentsRunning(n) {
  return n === 1 ? '1 conversation is' : `${ n } conversations are`;
}

/**
 * What of theirs is running, counted apart (the designer's 10.2): `c` conversations and `r` automation runs, each null
 * unread. Null when either is unread, '' when neither runs, else "2 of their conversations and 1 automation run are".
 */
function goBackAgentsTheirs(c, r) {
  if (c === null || r === null) {
    return null;
  }
  // "1 of their conversations": plural after "of their"; "and 1 automation run" follows its number.
  const conversations = `${ c } of their conversations`;
  const runs = (n, of) => (of ? `${ n } of their automation runs` : `${ n } ${ n === 1 ? 'automation run' : 'automation runs' }`);

  if (c && r) {
    return `${ conversations } and ${ runs(r, false) } are`;
  }

  return c ? `${ conversations } ${ c === 1 ? 'is' : 'are' }` : r ? `${ runs(r, true) } ${ r === 1 ? 'is' : 'are' }` : '';
}

/** A pod's two counts, or their sums over pods: null where any is unread. */
function goBackAgentsCounts(pods) {
  const sum = (key) => (pods.every((p) => Number.isInteger(p[key])) ? pods.reduce((a, p) => a + p[key], 0) : null);

  return [sum('running'), sum('runs')];
}

/** "Cam Ruiz's", "Cam Ruiz's and Dana Shah's", "A's, B's, C's and 2 others'". */
function goBackAgentsNames(names) {
  const shown = names.slice(0, GO_BACK_AGENTS_NAMED).map((n) => `${ n }'s`);
  const more = names.length - shown.length;
  const parts = more > 0 ? [...shown, `${ more } ${ more === 1 ? 'other\'s' : 'others\'' }`] : shown;

  return parts.length > 1 ? `${ parts.slice(0, -1).join(', ') } and ${ parts[parts.length - 1] }` : parts.join('');
}

/**
 * Whether going back to `target` stops a pod: the release that started it is newer than the target, or it does not
 * say which release that was. The adopted pod is never stopped by Go back; whether it restarts is the chart's (U17).
 */
export function goBackAgentsStops(pod, target) {
  return !pod?.adopted && (!pod?.version || releaseInstallCompare(target, pod.version) < 0);
}

/**
 * The Deployments Go back scales to 0 before it installs `target` (P3.12): each pod phase 3 started that the target does
 * not know, by its own namespace and name (`pod`, else `dev-u-<userId>/agent`), never by a label, never the adopted
 * pod and never one outside a person's `dev-u-` namespace. Already stopped ones are left alone. Nothing is deleted.
 */
export function goBackAgentsStopList(pods, target) {
  const out = [];

  for (const p of Array.isArray(pods) ? pods : []) {
    if (!p || p.state === 'stopped' || !goBackAgentsStops(p, target)) {
      continue;
    }
    const [namespace, name] = String(p.pod || (p.userId ? `dev-u-${ p.userId }/agent` : '')).split('/');

    if (/^dev-u-[a-z0-9][a-z0-9-]*$/.test(namespace || '') && /^[a-z0-9][a-z0-9-]*$/.test(name || '') && !out.some((o) => o.namespace === namespace && o.name === name)) {
      out.push({ namespace, name });
    }
  }

  return out;
}

/**
 * The viewer's line about their own agent when it keeps running: whether going back restarts it (`restarts`, true, false
 * or null unknown) and their running conversations (`count`, null unread). `whose` is "Your" or "The".
 */
function goBackAgentsOwn(whose, restarts, count) {
  if (restarts === false) {
    return { state: 'info', text: whose === 'Your' ? 'Your agent does not restart. Its running conversations continue.' : 'The agent does not restart. Running conversations continue.' };
  }
  if (count === null || count === undefined || restarts === null || restarts === undefined) {
    return { state: 'warn', text: `${ whose } agent may restart. Any running conversations will stop; they can be resumed afterwards.` };
  }
  if (!count) {
    return { state: 'info', text: `${ whose } agent restarts. No conversations are running now.` };
  }

  return { state: 'warn', text: `${ whose } agent restarts. ${ goBackAgentsRunning(count) } running now and will stop; ${ count === 1 ? 'it' : 'they' } can be resumed afterwards.` };
}

/**
 * The sheet's agent lines, `[{ state, text, fix?, id }]`, the viewer's own first.
 *   target        the version going back installs
 *   restarts      whether it restarts the adopted pod (the two charts' agent boot hashes), null unknown
 *   conversations the viewer's running conversations, null unread
 *   me            the viewer's user id
 *   adopted       whether the viewer is the adopted person (GET /me's `adopted`), null unknown
 *   pods          GET /system/agent-pods: `[{ owner, userId, name, pod, state, running, runs, adopted, version }]`, null
 *                 unread; `running` counts conversations working or asking, `runs` live automation runs, each null unread
 * With nothing known about pods (a dev-api before phase 3), the one line about "the agent" it has always been.
 */
export function goBackAgentsLines({
  target = '', restarts = null, conversations = null, me = '', adopted = null, pods = null,
} = {}) {
  const list = Array.isArray(pods) ? pods.filter((p) => p && typeof p === 'object') : null;

  if (!list && adopted !== true) {
    return [{ ...goBackAgentsOwn('The', restarts, conversations), id: 'own' }];
  }
  const lines = [];
  const mine = adopted === true ? null : (list || []).find((p) => !p.adopted && me && p.userId === me);

  // Someone with no pod phase 3 started has no line of their own: they have no agent here.
  if (mine && goBackAgentsStops(mine, target)) {
    lines.push({
      state: 'warn', text: 'Your agent stops until Workbench is updated again.', fix: 'Your conversations are kept.', id: 'own',
    });
  } else if (adopted === true || mine) {
    lines.push({ ...goBackAgentsOwn('Your', restarts, conversations), id: 'own' });
  }
  if (!list) {
    return lines;
  }
  // The adopted pod, for anyone else: it keeps running, and says so only when going back restarts it.
  const first = adopted === true ? null : list.find((p) => p.adopted && p.userId !== me);

  if (first && restarts !== false) {
    const name = String(first.name || first.owner);
    const [c, r] = goBackAgentsCounts([first]);
    const theirs = goBackAgentsTheirs(c, r);
    // Only conversations are resumed afterwards; an automation run is not (10.2).
    const after = c && r ? ' The conversations can be resumed afterwards.' : c ? `; ${ c === 1 ? 'it' : 'they' } can be resumed afterwards.` : '.';

    if (restarts !== true || theirs === null) {
      lines.push({ state: 'warn', text: `${ name }'s agent may restart. Any of their running conversations will stop; they can be resumed afterwards.`, id: 'adopted' });
    } else if (theirs) {
      // Nothing of theirs running: nothing to weigh, so no line (10, 3a).
      lines.push({ state: 'warn', text: `${ name }'s agent restarts. ${ theirs } running now and will stop${ c && r ? '.' : '' }${ after }`, id: 'adopted' });
    }
  }
  // Everyone else whose pod this target does not know: it stops. The viewer is never among them.
  const others = list.filter((p) => !p.adopted && p.userId !== me && p.state !== 'stopped' && goBackAgentsStops(p, target));

  if (others.length) {
    const theirs = goBackAgentsTheirs(...goBackAgentsCounts(others));
    const names = others.map((p) => String(p.name || p.owner || 'Someone'));

    lines.push({
      state: 'warn',
      text:  `${ goBackAgentsNames(names) } ${ others.length === 1 ? 'agent stops' : 'agents stop' } until Workbench is updated again.`,
      fix:   theirs === null ? 'Any of their running conversations will stop. Everything they have is kept.' : theirs ? `${ theirs } running now and will stop. Everything they have is kept.` : 'Everything they have is kept.',
      id:    'others',
    });
  }

  return lines;
}

/**
 * Phase 5 Go-back non-admin access warning (phase 5 design review §2.2): appended after agent/browser lines only when
 * `target` is older than Phase 5 R1 (`phase5Version`) and at least one active non-admin person has access.
 */
export function goBackAccessLine({ target = '', people = null, phase5Version = '' } = {}) {
  if (phase5Version && target && releaseInstallCompare(target, phase5Version) >= 0) {
    return null;
  }
  const active = (Array.isArray(people) ? people : []).filter((p) => p && !p.admin && p.access !== 'admin' && p.state !== 'removed');

  if (!active.length) {
    return null;
  }
  const names = active.map((p) => String(p.name || p.displayName || p.username || p.userId || 'Someone'));

  if (names.length === 1) {
    return {
      id:    'access',
      state: 'warn',
      text:  `${ names[0] } loses access to Workbench until it is updated again.`,
      fix:   'Their agent and browser stop, and everything they have is kept.',
    };
  }
  const shown = names.slice(0, GO_BACK_AGENTS_NAMED);
  const more = names.length - shown.length;
  const parts = more > 0 ? [...shown, `${ more } ${ more === 1 ? 'other' : 'others' }`] : shown;
  const joined = parts.length > 1 ? `${ parts.slice(0, -1).join(', ') } and ${ parts[parts.length - 1] }` : parts.join('');

  return {
    id:    'access',
    state: 'warn',
    text:  `${ joined } lose access to Workbench until it is updated again.`,
    fix:   'Their agents and browsers stop, and everything they have is kept.',
  };
}
