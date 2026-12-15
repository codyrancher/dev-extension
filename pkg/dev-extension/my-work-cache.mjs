// My Work as this browser last drew it (page-memory.mjs, localStorage): its layout, the facts that decide which of the
// layout's widgets are drawn, and how tall each widget was. The page draws from these at once and checks them against
// what it reads, so it never draws something only to replace it: no built-in default before the cluster's layout is
// known, no widget that appears a second later, no section that grows as its content lands (the person, 2026-12-06).
//
// The layout is the ConfigMap's, keyed by its resourceVersion. The built-in default is drawn only when the cluster
// says there is no layout (404) or that it is not this person's to read (403); a read that fails with nothing kept
// leaves the page on its loader and is tried again.

/** localStorage keys (page-memory.mjs readKept and writeKept). */
export const LAYOUT_KEPT = 'my-work.layout';
export const FACTS_KEPT = 'my-work.facts';
export const HEIGHTS_KEPT = 'my-work.heights';

/** How long the page waits for setup's first read when no facts are kept, before it draws with what it has. */
export const FACTS_WAIT_MS = 4000;

const VERSION = 1;

function parse(raw) {
  try {
    return JSON.parse(raw || 'null');
  } catch {
    return null;
  }
}

/** Nothing known of the layout yet: the page draws its loader. */
export function layoutUnknown() {
  return {
    known: false, rv: '', text: '', failed: '',
  };
}

/** The page's starting state from a kept entry: known, as it was last read, or layoutUnknown() for none. */
export function layoutFromKept(raw) {
  const kept = parse(raw);

  if (kept?.v === VERSION && typeof kept.text === 'string' && typeof kept.rv === 'string') {
    return {
      known: true, rv: kept.rv, text: kept.text, failed: '',
    };
  }

  return layoutUnknown();
}

/** What to keep for a state: '' (nothing) until the layout is known. */
export function keptLayout(state) {
  return state?.known ? JSON.stringify({ v: VERSION, rv: state.rv, text: state.text }) : '';
}

/**
 * The state after a read. `answer` is `{ rv, text }` for the ConfigMap, `{ status: 404 | 403 }` for none to read (the
 * built-in default), or `{ error }` for a read that failed. A failure keeps what is known, kept or read; with nothing
 * known the layout stays unknown and says why, so the page keeps its loader rather than draw a default.
 */
export function layoutAfterRead(state, answer) {
  if (answer?.status === 404 || answer?.status === 403) {
    return {
      known: true, rv: '', text: '', failed: '',
    };
  }
  if (answer && 'error' in answer) {
    return { ...(state || layoutUnknown()), failed: String(answer.error || 'the read failed') };
  }

  return {
    known: true, rv: String(answer?.rv || ''), text: typeof answer?.text === 'string' ? answer.text : '', failed: '',
  };
}

/** Whether a read changes what is drawn: a layout not known before, or other text (a new resourceVersion). */
export function layoutChanged(before, after) {
  return !!after.known && (!before?.known || before.rv !== after.rv || before.text !== after.text);
}

/**
 * The facts that decide which widgets are drawn (home-layout.mjs layoutOf's context, and Dependabot's GitHub), as kept,
 * or null for none.
 */
export function factsFromKept(raw) {
  const kept = parse(raw);

  if (kept?.v !== VERSION) {
    return null;
  }

  return { setupReady: !!kept.setupReady, jiraConnected: !!kept.jiraConnected, github: !!kept.github };
}

export function keptFacts(facts) {
  return facts ? JSON.stringify({
    v: VERSION, setupReady: !!facts.setupReady, jiraConnected: !!facts.jiraConnected, github: !!facts.github,
  }) : '';
}

/**
 * The facts to draw with: the live ones once setup has been read (`liveKnown`) or the wait is over (`waited`), else the
 * kept ones, else null - nothing to draw with yet, so the page keeps its loader rather than guess.
 */
export function factsToDraw({
  live, liveKnown = false, kept = null, waited = false,
} = {}) {
  if (liveKnown || waited) {
    return live;
  }

  return kept || null;
}

/** The widgets' heights, by screen (`narrow` or `wide`) and widget id, in px. */
export function heightsFromKept(raw) {
  const kept = parse(raw);
  const side = (one) => Object.fromEntries(Object.entries(one && typeof one === 'object' ? one : {})
    .filter(([id, px]) => typeof id === 'string' && Number.isFinite(px) && px > 0));

  return kept?.v === VERSION ? { narrow: side(kept.narrow), wide: side(kept.wide) } : { narrow: {}, wide: {} };
}

/** The heights with one widget's measured: whole pixels, and nothing for a widget not drawn (0). */
export function withHeight(heights, screen, id, px) {
  const side = { ...(heights?.[screen] || {}) };
  const whole = Math.round(Number(px) || 0);

  if (whole > 0) {
    side[id] = whole;
  } else {
    delete side[id];
  }

  return { narrow: heights?.narrow || {}, wide: heights?.wide || {}, [screen]: side };
}

export function keptHeights(heights) {
  return JSON.stringify({ v: VERSION, narrow: heights?.narrow || {}, wide: heights?.wide || {} });
}

/** The space a widget's body holds while what is in it loads: its last height on this screen, 0 for none known. */
export function reserveFor(heights, screen, id) {
  return Number(heights?.[screen]?.[id]) || 0;
}

/** The most cards a list's skeleton draws: ten are past a phone's fold and a laptop's, and more would only be more to draw. */
export const SKELETON_ROWS_MAX = 10;

/**
 * How many cards a widget's skeleton draws on a first visit, when no height of it is kept: its layout's `rows` (3, 5, 10
 * or 25; 5 when the layout says none), at most SKELETON_ROWS_MAX. A later visit holds the kept height instead (reserveFor).
 */
export function skeletonRows(rows) {
  const n = Math.round(Number(rows));

  return Number.isFinite(n) && n > 0 ? Math.min(n, SKELETON_ROWS_MAX) : 5;
}
