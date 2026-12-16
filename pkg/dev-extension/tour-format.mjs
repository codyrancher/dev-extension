/**
 * Guided tours as data (the person, 2026-12-03: "The dev-extension should be able to create a guided tour for anything,
 * so it should have the skills and the capability to do it. After that we just need a button to request the creation
 * of it comparing DEV LIVE changes to the default DEV"). A tour is a JSON document: an agent writes it with the
 * my-guided-tour skill, and the Workbench's player plays it over the real page, one step at a time, with a spotlight
 * on what the step is about and a card that says it.
 *
 * Data, not code: a tour written by an agent never runs as script in somebody's Rancher session. A step reaches its
 * page with `go` (a path inside the dashboard) and a fixed list of actions (TOUR_ACTIONS). Each action may carry `if` or
 * `unless` (a selector that must, or must not, be on the page), so a step sets itself up from any other step: Back, a
 * jump and a reload all play the same step the same way ("open the sheet unless it is open").
 *
 * A tour's `end` (a `go` and a `do`, as a step's) puts the page back when it ends, by Finish, End tour or Escape: the
 * sheet it opened closed. Then the player takes the person back to the page they started the tour from.
 *
 * A step that needs something the person's data may not have says so in words when it is not there (`missing`): a
 * sentence for what it points at, or `{ target, <what an action needs>: ... }`, a sentence for each thing that can give
 * up, keyed by the selector an action waits for, presses or types into, or by the words it presses. The player says the
 * one for what gave up on the card instead of a selector (tour-step.mjs).
 *
 * The card's words are a small Markdown: paragraphs, `- ` lists, **bold** and `code` (tourText). They are drawn by
 * components, never as HTML, so a tour cannot put markup on the page.
 *
 * The rules a tour keeps (real data, nothing saved, the story first, no times and no advice) are the skill's, and its
 * check proves them before a tour is saved. This file only says what a tour may contain: readTour returns the tour
 * with nothing it does not know, or the problems that keep it from being played.
 *
 * Pure, for tests/tour-format.test.mjs.
 */

export const TOUR_FORMAT = 1;

export const TOUR_LIMITS = {
  steps:      40,
  id:         64,
  title:      80,
  summary:    300,
  stepTitle:  60,
  text:       1200,
  missing:    200,
  actions:    12,
  spotlights: 6,
  selector:   300,
  path:       300,
  pause:      3000,
  names:      8,
  name:       60,
  about:      200,
  seconds:    [5, 180],
};

/** Which build a tour is about: a Live tour plays in a Live tab only, a stable one in a stable tab only. */
export const TOUR_CHANNELS = ['any', 'stable', 'live'];

/** What a step may do to reach its page. `type` fills a field without sending it; nothing presses Enter. */
export const TOUR_ACTIONS = ['click', 'hover', 'scroll', 'wait', 'key', 'type', 'pause'];

/** Keys a step may press: moving and closing, never Enter (it sends a form). */
export const TOUR_KEYS = ['Escape', 'Tab', 'ArrowDown', 'ArrowUp'];

/** Roles a target found by its words may have. */
export const TOUR_ROLES = ['any', 'button', 'link', 'tab', 'heading', 'menuitem'];

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** A path inside the dashboard ("/dev/c/_/my-work", "/home"): never another site, never a script. */
export function tourPath(value) {
  const path = str(value);

  if (!path || path.length > TOUR_LIMITS.path || !path.startsWith('/') || path.startsWith('//') || /[\s\\]/.test(path) || /^\/*[a-z][a-z0-9+.-]*:/i.test(path)) {
    return '';
  }

  return path;
}

/** A CSS selector a tour names: a short string. Whether the page can read it is the player's to find out. */
function selector(value) {
  const s = str(value);

  // Not a style block or markup: braces, "<" and line breaks have no place in one ("a > b" does)
  return s && s.length <= TOUR_LIMITS.selector && !/[<{}\n]/.test(s) ? s : '';
}

/**
 * One spotlight: a selector, `{ all: [selectors] }` (one spotlight around all of them), or `{ text, in, role }` (the
 * element showing those words, inside `in`, of that role).
 */
function target(value, where, problems) {
  if (typeof value === 'string') {
    const s = selector(value);

    if (!s) {
      problems.push(`${ where }: "${ String(value).slice(0, 40) }" is not a selector`);
    }

    return s || null;
  }
  if (isObj(value) && Array.isArray(value.all)) {
    const all = value.all.map(selector).filter(Boolean);

    if (!all.length || all.length !== value.all.length) {
      problems.push(`${ where }: every entry of "all" must be a selector`);

      return null;
    }

    return { all };
  }
  if (isObj(value) && str(value.text)) {
    const role = value.role === undefined ? 'any' : value.role;
    const within = value.in === undefined ? '' : selector(value.in);

    if (!TOUR_ROLES.includes(role)) {
      problems.push(`${ where }: role "${ role }" is not one of ${ TOUR_ROLES.join(', ') }`);

      return null;
    }
    if (value.in !== undefined && !within) {
      problems.push(`${ where }: "in" is not a selector`);

      return null;
    }

    return { text: str(value.text).slice(0, TOUR_LIMITS.stepTitle * 2), ...(within ? { in: within } : {}), ...(role !== 'any' ? { role } : {}) };
  }
  problems.push(`${ where }: a target is a selector, { all: [...] } or { text, in, role }`);

  return null;
}

/** A step's `do`: each action is one verb from TOUR_ACTIONS, with `if` / `unless` guards. */
function action(value, where, problems) {
  if (!isObj(value)) {
    problems.push(`${ where }: an action is an object`);

    return null;
  }
  const verbs = Object.keys(value).filter((k) => TOUR_ACTIONS.includes(k));
  const unknown = Object.keys(value).filter((k) => !TOUR_ACTIONS.includes(k) && !['if', 'unless', 'to', 'into'].includes(k));

  if (verbs.length !== 1 || unknown.length) {
    problems.push(`${ where }: one of ${ TOUR_ACTIONS.join(', ') } per action${ unknown.length ? ` (not ${ unknown.join(', ') })` : '' }`);

    return null;
  }
  const verb = verbs[0];
  const out = {};

  for (const guard of ['if', 'unless']) {
    if (value[guard] !== undefined) {
      const s = selector(value[guard]);

      if (!s) {
        problems.push(`${ where }: "${ guard }" is not a selector`);

        return null;
      }
      out[guard] = s;
    }
  }
  if (verb === 'pause') {
    const ms = Number(value.pause);

    if (!Number.isInteger(ms) || ms < 0 || ms > TOUR_LIMITS.pause) {
      problems.push(`${ where }: a pause is 0 to ${ TOUR_LIMITS.pause } ms`);

      return null;
    }

    return { ...out, pause: ms };
  }
  if (verb === 'key') {
    if (!TOUR_KEYS.includes(value.key)) {
      problems.push(`${ where }: key "${ value.key }" is not one of ${ TOUR_KEYS.join(', ') }`);

      return null;
    }

    return { ...out, key: value.key };
  }
  if (verb === 'type') {
    const into = selector(value.into);

    if (typeof value.type !== 'string' || value.type.length > TOUR_LIMITS.stepTitle * 2 || !into) {
      problems.push(`${ where }: type is { type: "words", into: selector }`);

      return null;
    }

    return { ...out, type: value.type, into };
  }
  if (verb === 'wait') {
    const s = selector(value.wait);

    if (!s) {
      problems.push(`${ where }: wait names a selector`);

      return null;
    }

    return { ...out, wait: s };
  }
  // click, hover, scroll: an element, found as a target is
  const at = target(value[verb], `${ where } ${ verb }`, problems);

  if (!at || isObj(at) && at.all) {
    if (at) {
      problems.push(`${ where }: ${ verb } takes one element, not "all"`);
    }

    return null;
  }
  if (verb === 'scroll' && value.to !== undefined && !['top', 'center'].includes(value.to)) {
    problems.push(`${ where }: scroll "to" is top or center`);

    return null;
  }

  return { ...out, [verb]: at, ...(verb === 'scroll' && value.to ? { to: value.to } : {}) };
}

function text(value, where, problems, required = false) {
  const s = str(value);

  if (!s) {
    if (required) {
      problems.push(`${ where }: no words`);
    }

    return '';
  }
  if (s.length > TOUR_LIMITS.text) {
    problems.push(`${ where }: ${ s.length } characters, at most ${ TOUR_LIMITS.text }`);

    return '';
  }

  return s;
}

function names(value, where, problems) {
  if (value === undefined) {
    return [];
  }
  const list = Array.isArray(value) ? value.map(str).filter(Boolean) : [];

  if (!Array.isArray(value) || list.length !== value.length || list.length > TOUR_LIMITS.names || list.some((n) => n.length > TOUR_LIMITS.name)) {
    problems.push(`${ where }: up to ${ TOUR_LIMITS.names } names of up to ${ TOUR_LIMITS.name } characters`);

    return [];
  }

  return list;
}

/** A step's or the end's `go` and `do`, read into `out`. */
function moves(value, where, out, problems) {
  if (value.go !== undefined) {
    out.go = tourPath(value.go);
    if (!out.go) {
      problems.push(`${ where }: go "${ String(value.go).slice(0, 40) }" is not a path inside the dashboard`);
    }
  }
  if (value.do !== undefined) {
    if (!Array.isArray(value.do) || value.do.length > TOUR_LIMITS.actions) {
      problems.push(`${ where }: do is a list of up to ${ TOUR_LIMITS.actions } actions`);
    } else {
      out.do = value.do.map((a, i) => action(a, `${ where } action ${ i + 1 }`, problems)).filter(Boolean);
    }
  }

  return out;
}

/** One line of the card's words for a thing that is not there, or '' after saying why it is not one. */
function missingLine(value, where, problems) {
  const line = str(value);

  if (!line || line.length > TOUR_LIMITS.missing || /\n/.test(line)) {
    problems.push(`${ where }: one line of 1 to ${ TOUR_LIMITS.missing } characters`);

    return '';
  }

  return line;
}

/** What each of a step's actions needs on the page, as `missing` names it: its selector, or the words it presses. */
function needsOf(actions) {
  const needs = new Set();

  for (const a of actions) {
    for (const verb of ['wait', 'click', 'hover', 'scroll', 'into']) {
      const need = a?.[verb];

      if (typeof need === 'string') {
        needs.add(need);
      } else if (typeof need?.text === 'string') {
        needs.add(need.text);
      }
    }
  }

  return needs;
}

/**
 * A step's `missing`: one line for what it points at, or `{ target, <need>: line }` with a key for each thing one of its
 * actions needs, so a word for a thing the step does not do is caught here rather than never said.
 */
function missingWords(value, actions, where, problems) {
  if (!isObj(value)) {
    return missingLine(value, `${ where } missing`, problems);
  }
  const needs = needsOf(actions);
  const out = {};

  for (const [key, line] of Object.entries(value)) {
    if (key !== 'target' && !needs.has(key)) {
      problems.push(`${ where } missing: "${ key.slice(0, 60) }" is not what the step points at ("target") or a selector or words one of its actions needs`);
    } else if (missingLine(line, `${ where } missing "${ key.slice(0, 60) }"`, problems)) {
      out[key] = str(line);
    }
  }

  return Object.keys(out).length ? out : null;
}

function step(value, index, ids, problems) {
  const where = `step ${ index + 1 }`;

  if (!isObj(value)) {
    problems.push(`${ where }: a step is an object`);

    return null;
  }
  const id = str(value.id);

  if (!SLUG.test(id) || id.length > TOUR_LIMITS.id) {
    problems.push(`${ where }: id "${ id }" is not lowercase letters, digits and dashes`);
  } else if (ids.has(id)) {
    problems.push(`${ where }: id "${ id }" is used twice`);
  }
  ids.add(id);
  const title = str(value.title);

  if (!title || title.length > TOUR_LIMITS.stepTitle) {
    problems.push(`${ where }: a title of 1 to ${ TOUR_LIMITS.stepTitle } characters`);
  }
  const out = { id, title };

  if (value.story !== undefined) {
    if (index !== 0 || !isObj(value.story)) {
      problems.push(`${ where }: only the first step tells the story, as { from, did }`);
    } else {
      out.story = { from: text(value.story.from, `${ where } story.from`, problems, true), did: text(value.story.did, `${ where } story.did`, problems, true) };
    }
  }
  const body = text(value.body, `${ where } body`, problems, !out.story);

  if (body) {
    out.body = body;
  }
  const info = text(value.info, `${ where } info`, problems);

  if (info) {
    out.info = info;
  }
  moves(value, where, out, problems);
  // What the card says when what the step needs is not on the page (tour-step.mjs): plain sentences, read as words. A
  // player that does not know it (0.3.87614 and before) drops it, as any step key it does not know, so a tour carrying
  // it plays there too.
  if (value.missing !== undefined) {
    const missing = missingWords(value.missing, out.do || [], where, problems);

    if (missing) {
      out.missing = missing;
    }
  }
  if (value.target !== undefined) {
    const list = Array.isArray(value.target) ? value.target : [value.target];

    if (!list.length || list.length > TOUR_LIMITS.spotlights) {
      problems.push(`${ where }: 1 to ${ TOUR_LIMITS.spotlights } spotlights`);
    } else {
      out.target = list.map((t, i) => target(t, `${ where } target ${ i + 1 }`, problems)).filter(Boolean);
    }
  }
  if (value.place !== undefined) {
    if (value.place !== 'below') {
      problems.push(`${ where }: place is "below" or left out`);
    } else {
      out.place = 'below';
    }
  }
  if (value.wide === true) {
    out.wide = true;
  }
  if (value.seconds !== undefined) {
    const [min, max] = TOUR_LIMITS.seconds;

    if (!Number.isInteger(value.seconds) || value.seconds < min || value.seconds > max) {
      problems.push(`${ where }: seconds is ${ min } to ${ max }`);
    } else {
      out.seconds = value.seconds;
    }
  }

  return out;
}

/**
 * `{ tour, problems }`: the tour as the player plays it (nothing it does not know kept), or null with every problem
 * found, each naming where it is ("step 3 action 2: ...").
 */
export function readTour(raw) {
  const problems = [];

  if (!isObj(raw)) {
    return { tour: null, problems: ['a tour is a JSON object'] };
  }
  if (raw.format !== TOUR_FORMAT) {
    problems.push(`format is ${ TOUR_FORMAT }`);
  }
  const id = str(raw.id);

  if (!SLUG.test(id) || id.length > TOUR_LIMITS.id) {
    problems.push(`id "${ id }" is not lowercase letters, digits and dashes`);
  }
  const title = str(raw.title);

  if (!title || title.length > TOUR_LIMITS.title) {
    problems.push(`a title of 1 to ${ TOUR_LIMITS.title } characters`);
  }
  const summary = str(raw.summary);

  if (summary.length > TOUR_LIMITS.summary) {
    problems.push(`summary: at most ${ TOUR_LIMITS.summary } characters`);
  }
  const channel = raw.channel === undefined ? 'any' : raw.channel;

  if (!TOUR_CHANNELS.includes(channel)) {
    problems.push(`channel "${ channel }" is not one of ${ TOUR_CHANNELS.join(', ') }`);
  }
  const start = raw.start === undefined ? '' : tourPath(raw.start);

  if (raw.start !== undefined && !start) {
    problems.push('start is not a path inside the dashboard');
  }
  const credits = isObj(raw.credits) ? { dev: names(raw.credits.dev, 'credits.dev', problems), design: names(raw.credits.design, 'credits.design', problems) } : { dev: [], design: [] };
  const about = {};

  if (isObj(raw.about)) {
    for (const k of ['from', 'to']) {
      const s = str(raw.about[k]);

      if (s.length > TOUR_LIMITS.about) {
        problems.push(`about.${ k }: at most ${ TOUR_LIMITS.about } characters`);
      } else if (s) {
        about[k] = s;
      }
    }
  }
  const steps = Array.isArray(raw.steps) ? raw.steps : [];

  if (!steps.length || steps.length > TOUR_LIMITS.steps) {
    problems.push(`1 to ${ TOUR_LIMITS.steps } steps`);
  }
  const ids = new Set();
  const read = steps.slice(0, TOUR_LIMITS.steps).map((s, i) => step(s, i, ids, problems)).filter(Boolean);
  let end = null;

  if (raw.end !== undefined) {
    if (!isObj(raw.end)) {
      problems.push('end is { go, do }');
    } else {
      end = moves(raw.end, 'end', {}, problems);
    }
  }

  if (problems.length) {
    return { tour: null, problems };
  }

  return {
    tour: {
      format: TOUR_FORMAT, id, title, ...(summary ? { summary } : {}), channel, ...(start ? { start } : {}), credits, ...(Object.keys(about).length ? { about } : {}), steps: read, ...(end && (end.go || end.do?.length) ? { end } : {}),
    },
    problems,
  };
}

/** How long a tour is meant to take, from its steps' `seconds` (for sizing; the player never shows it). */
export function tourSeconds(tour) {
  return (tour?.steps || []).reduce((sum, s) => sum + (s.seconds || 0), 0);
}

/** Whether a tour plays in this tab: a Live tour in a Live tab, a stable one in a stable tab, `any` in both. */
export function tourPlaysIn(tour, channel) {
  return !tour || tour.channel === 'any' || tour.channel === (channel === 'live' ? 'live' : 'stable');
}

function inline(line) {
  const parts = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let at = 0;
  let m;

  while ((m = re.exec(line))) {
    if (m.index > at) {
      parts.push({ text: line.slice(at, m.index) });
    }
    parts.push(m[1] !== undefined ? { text: m[1], bold: true } : { text: m[2], code: true });
    at = m.index + m[0].length;
  }
  if (at < line.length) {
    parts.push({ text: line.slice(at) });
  }

  return parts;
}

/**
 * A card's words as blocks to draw: `{ kind: 'p', parts }` and `{ kind: 'list', items: [parts] }`, each part
 * `{ text, bold?, code? }`. Paragraphs are split by a blank line; a block whose lines all start with "- " is a list.
 * Anything else is words as written.
 */
export function tourText(md) {
  return String(md || '').replace(/\r/g, '').split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).map((block) => {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);

    if (lines.every((l) => l.startsWith('- '))) {
      return { kind: 'list', items: lines.map((l) => inline(l.slice(2).trim())) };
    }

    return { kind: 'p', parts: inline(lines.join(' ')) };
  });
}
