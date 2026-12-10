/**
 * The Releases page's views (2026-12-04): what the timeline, the calendar, the list and the release panel draw, from
 * releases-model.mjs's checked releases. Pure, so every word and position is tested without a browser.
 */
import {
  RELEASES_FIRST, RELEASES_MILESTONES, releasesAddDays, releasesDaysBetween, releasesIsPatch, releasesLine, releasesShort,
  releasesStepHref, releasesTagHref, releasesHubHref, releasesDay,
} from './releases-model.mjs';

export { releasesShort };

/** The project the page knows; the menu lists it alone until there are others. */
export const RELEASES_PROJECT = 'Rancher Dashboard';

/** The range menu's choices, in months. */
export const RELEASES_RANGES = [3, 6, 12];

/**
 * A status as the chips and pills say it (`tone`, a UiBadge tone or `outline`), as a bar draws it (`bar`, a UiGantt
 * tone: a finished release is drawn quieter than one on track), and whether its bar carries the warning icon.
 */
export const RELEASES_STATUS = {
  'on-track': {
    word: 'On track', chip: 'on track', tone: 'done', bar: 'done', icon: '',
  },
  'at-risk': {
    word: 'At risk', chip: 'at risk', tone: 'attention', bar: 'attention', icon: 'icon-warning',
  },
  behind: {
    word: 'Behind', chip: 'behind', tone: 'error', bar: 'error', icon: 'icon-warning',
  },
  unknown: {
    word: 'Unknown', chip: 'unknown', tone: 'unknown', bar: 'unknown', icon: '',
  },
  planned: {
    word: 'Planned', chip: 'planned', tone: 'outline', bar: 'outline', icon: '',
  },
  done: {
    word: 'Done', chip: 'done', tone: 'done', bar: 'finished', icon: '',
  },
};

/** The chips' order: the concept's, then what it has no chip for. */
const RELEASES_CHIP_ORDER = ['on-track', 'at-risk', 'behind', 'unknown', 'planned', 'done'];

const RELEASES_STEP_PILL = {
  done:    { word: 'Done', tone: 'done' },
  waiting: { word: 'Waiting', tone: 'outline' },
  late:    { word: 'Late', tone: 'error' },
  partial: { word: 'Partial', tone: 'attention' },
  unknown: { word: 'Unknown', tone: 'unknown' },
};

/**
 * How a step's reason is drawn under its muted description: in the text color, so it does not run into it, and in
 * the error color when the step is late.
 */
const RELEASES_REASON_TONE = {
  late: 'error', partial: 'default', unknown: 'default', waiting: 'default',
};

const RELEASES_MILESTONE_PILL = {
  passed:   { word: 'Passed', tone: 'done' },
  upcoming: { word: 'Upcoming', tone: 'outline' },
  late:     { word: 'Late', tone: 'error' },
  unknown:  { word: 'Unknown', tone: 'unknown' },
};

/**
 * A pill's UiBadge props from its tone: `outline` (dashed, no fill) is still to come, a Planned release, an Upcoming
 * milestone or a Waiting step; `unknown` (a light fill in a solid edge) is what could not be read; the rest are tones.
 */
export function releasesBadge(tone) {
  return { tone: tone === 'outline' || tone === 'unknown' ? 'muted' : tone, outline: tone === 'outline', unknown: tone === 'unknown' };
}

const RELEASES_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const RELEASES_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * A milestone's pill: GA passed is "Tagged" and code freeze passed "Frozen" (the tag and step 1 are what was checked),
 * feature complete, bug complete and the RC cut passed are only "Date passed" (the console has nothing to check them
 * against).
 */
export function releasesMilestonePill(m) {
  if (m.state === 'passed' && m.key === 'tentativeRelease') {
    return { word: 'Tagged', tone: 'done' };
  }
  if (m.state === 'passed' && m.key === 'codeFreeze') {
    return { word: 'Frozen', tone: 'done' };
  }
  if (m.state === 'passed' && !m.checked) {
    return { word: 'Date passed', tone: 'muted' };
  }

  return RELEASES_MILESTONE_PILL[m.state];
}

// ── words for dates ────────────────────────────────────────────────────────────────────────────

/** `2026-11-24` as `Tue, Nov 24`. */
export function releasesLong(day) {
  return day ? `${ RELEASES_WEEKDAYS[new Date(`${ day }T00:00:00Z`).getUTCDay()] }, ${ releasesShort(day) }` : '';
}

/** `2026-11` as `Nov 2026`. */
export function releasesMonthName(month) {
  return `${ RELEASES_MONTHS[Number(month.slice(5, 7)) - 1] } ${ month.slice(0, 4) }`;
}

/** `2027-02` as `February 2027`, for what is read aloud. */
export function releasesMonthLong(month) {
  return `${ new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }) } ${ month.slice(0, 4) }`;
}

function releasesMonthAdd(month, n) {
  const at = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n;

  return `${ Math.floor(at / 12) }-${ String((at % 12) + 1).padStart(2, '0') }`;
}

function releasesPlural(n, word) {
  return `${ n } ${ word }${ n === 1 ? '' : 's' }`;
}

/** An error as part of a sentence: no trailing stop, so it can sit in parentheses. */
function releasesSaid(error) {
  return String(error?.message || error || '').trim().replace(/[.\s]+$/, '');
}

// ── the timeline ───────────────────────────────────────────────────────────────────────────────

/**
 * The months the timeline shows, each `{ key, label, left, width }` in percent of the track: `months` of them from
 * the first of last month, as the concept draws it, so today is near the left in every range and a release that
 * started earlier is cut at the edge (its panel shows all of it).
 */
export function releasesWindow(today, months = 6) {
  const first = releasesMonthAdd(today.slice(0, 7), -1);
  const start = `${ first }-01`;
  const end = `${ releasesMonthAdd(first, months) }-01`;
  const days = releasesDaysBetween(start, end);
  const columns = Array.from({ length: months }, (_, i) => {
    const key = releasesMonthAdd(first, i);
    const at = releasesDaysBetween(start, `${ key }-01`);
    const to = releasesDaysBetween(start, `${ releasesMonthAdd(key, 1) }-01`);

    return {
      key, label: releasesMonthName(key), left: (at / days) * 100, width: ((to - at) / days) * 100,
    };
  });

  return {
    start, end, days, columns, label: `${ columns[0].label } – ${ columns.at(-1).label }`,
  };
}

/** Where a day falls on the track, in percent (outside 0 to 100 when it is outside the window). */
export function releasesAt(window, day) {
  return (releasesDaysBetween(window.start, day) / window.days) * 100;
}

/** A release's bar: feature complete (bug complete for a patch) to GA, or its first date to its last. */
export function releasesSpan(release) {
  const dates = Object.values(release.dates || {}).filter(Boolean).sort();
  const from = (releasesIsPatch(release.version) ? release.dates.bugComplete : release.dates.featureComplete) || dates[0] || '';

  return { from, to: release.dates.tentativeRelease || dates.at(-1) || '' };
}

/**
 * A bar's label sits outside its box, which starts on its first milestone: before the box, or after its end where the
 * track's edge leaves no room before it. This much of the track (`trackPx`, as the page measures it; 800 until it has)
 * is kept clear for it, so two bars share a lane only when a label fits between them. A mark's two-letter label is
 * dropped when the one beside it is closer than RELEASES_MARK_GAP_PX (its tooltip and name still say it), GA's kept
 * first.
 */
const RELEASES_LABEL_PX = 84;
const RELEASES_TRACK_PX = 800;
const RELEASES_MARK_GAP_PX = 16;
/**
 * The month headers' one form, from the narrowest column, so they never mix: `Nov 2026` where every column holds it,
 * else `Nov`, else `N`. January keeps the year's turn in sight by its own column: `Jan ’27`, else `’27`, else the
 * form's own. The widths are Lato 600 at 12px, measured, with the header's 10px padding and its edge; `name` keeps the
 * whole name for a screen reader.
 */
const RELEASES_MONTH_FULL_PX = 68;
const RELEASES_MONTH_YEAR_PX = 52;
const RELEASES_MONTH_YY_PX = 31;
const RELEASES_MONTH_SHORT_PX = 37;

function releasesColumnLabels(columns, track) {
  const narrowest = Math.min(...columns.map((c) => (c.width / 100) * track));

  return columns.map((c) => {
    const [month, year] = c.label.split(' ');
    const own = (c.width / 100) * track;
    const short = narrowest < RELEASES_MONTH_SHORT_PX ? month[0] : month;
    const january = own >= RELEASES_MONTH_YEAR_PX ? `Jan ’${ year.slice(2) }` : own >= RELEASES_MONTH_YY_PX ? `’${ year.slice(2) }` : short;
    const label = narrowest >= RELEASES_MONTH_FULL_PX ? c.label : month === 'Jan' ? january : short;

    return { ...c, label, name: releasesMonthLong(c.key) };
  });
}

/**
 * The timeline: one row per release line (`v2.16`, `Rancher Dashboard`), each release a bar on the first lane where
 * it and its label fit on a track `trackPx` wide, its milestones as marks, GA as the dot at its end, a late GA's
 * dashed extension to today ("+6d"), and the warning icon on a bar at risk or behind. Bars wholly outside the window
 * are left out; `shown` is the versions drawn.
 */
export function releasesTimeline(checked, window, today, selected = '', trackPx = RELEASES_TRACK_PX) {
  const lines = new Map();
  const shown = [];
  const track = trackPx > 0 ? trackPx : RELEASES_TRACK_PX;
  const lead = (RELEASES_LABEL_PX / track) * 100;
  const leadDays = Math.ceil((RELEASES_LABEL_PX * window.days) / track);

  for (const c of checked) {
    const span = releasesSpan(c.release);
    const ga = c.milestones.find((m) => m.key === 'tentativeRelease');
    const lateTo = ga?.state === 'late' ? today : '';
    const end = lateTo > span.to ? lateTo : span.to;

    if (!span.from || !span.to || end < window.start || span.from >= window.end) {
      continue;
    }
    const left = releasesAt(window, span.from);
    const right = releasesAt(window, span.to);
    const status = RELEASES_STATUS[c.status];
    const extension = lateTo ? {
      left: Math.max(0, right), width: Math.max(0, Math.min(100, releasesAt(window, today)) - Math.max(0, right)), label: `+${ ga.lateBy }d`,
    } : null;
    const endAt = extension ? extension.left + extension.width : right;
    const labelAt = left >= lead ? 'start' : endAt + lead <= 100 ? 'end' : 'inside';
    const marks = c.milestones.filter((m) => m.key !== 'tentativeRelease').map((m) => ({
      key: m.key, label: m.short, kind: m.state, left: releasesAt(window, m.date), title: `${ m.name }, ${ releasesLong(m.date) }: ${ releasesMilestonePill(m).word }`,
    })).filter((m) => m.left >= 0 && m.left <= 100);
    const bar = {
      id:        c.release.version,
      label:     c.release.version,
      title:     `${ c.release.version }, ${ status.word }${ ga ? `, GA ${ releasesLong(ga.date) }` : '' }`,
      tone:      status.bar,
      icon:      status.icon,
      selected:  c.release.version === selected,
      left:      Math.max(0, left),
      width:     Math.max(0, Math.min(100, right) - Math.max(0, left)),
      clipStart: left < 0,
      clipEnd:   right > 100,
      labelAt,
      labelLeft: Math.min(100, endAt),
      marks,
      end:       ga && right <= 100 ? {
        label: 'GA', kind: ga.state, left: right, title: `General availability, ${ releasesLong(ga.date) }: ${ releasesMilestonePill(ga).word }`,
      } : null,
      extension,
      from:      labelAt === 'start' ? releasesAddDays(span.from, -leadDays) : span.from,
      to:        labelAt === 'end' ? releasesAddDays(end, leadDays) : end,
    };
    let kept = Infinity;

    // Right to left from GA, a label is kept only clear of the last one kept.
    for (const m of [bar.end, ...[...marks].sort((a, b) => b.left - a.left)].filter(Boolean)) {
      const px = (m.left / 100) * track;

      if (kept - px < RELEASES_MARK_GAP_PX) {
        m.label = '';
      } else {
        kept = px;
      }
    }
    const line = releasesLine(c.release.version);

    if (!lines.has(line)) {
      lines.set(line, []);
    }
    lines.get(line).push(bar);
    shown.push(c.release.version);
  }
  const rows = [...lines.entries()].map(([line, bars]) => {
    const lanes = [];

    for (const bar of bars.sort((a, b) => a.from.localeCompare(b.from))) {
      const lane = lanes.find((l) => l.at(-1).to < bar.from);

      if (lane) {
        lane.push(bar);
      } else {
        lanes.push([bar]);
      }
    }

    return {
      id: line, title: `v${ line }`, sub: RELEASES_PROJECT, lanes,
    };
  });
  const todayAt = releasesAt(window, today);

  return {
    columns: releasesColumnLabels(window.columns, track),
    rows,
    shown,
    today:   todayAt >= 0 && todayAt <= 100 ? { left: todayAt, label: `Today · ${ releasesShort(today) }` } : null,
  };
}

/** The header's line: `5 releases · Rancher Dashboard · Nov 2026 – Apr 2027`. */
export function releasesHeaderLine(shown, window) {
  return `${ releasesPlural(shown, 'release') } · ${ RELEASES_PROJECT } · ${ window.label }`;
}

/** The releases with a milestone in a month (`YYYY-MM`): what the calendar shows that month. */
export function releasesInMonth(checked, month) {
  return checked.filter((c) => c.milestones.some((m) => m.date.startsWith(month))).map((c) => c.release.version);
}

/**
 * The header's line for each view, saying what that view shows, so the chips under it add up to it: the timeline its
 * window, the list every release the page knows, the calendar its month.
 */
export function releasesLede(view, {
  shown, window, all, month, inMonth = 0,
}) {
  if (view === 'list') {
    return `${ releasesPlural(all, 'release') } · ${ RELEASES_PROJECT } · from ${ RELEASES_FIRST }`;
  }
  if (view === 'calendar') {
    return `${ releasesPlural(inMonth, 'release') } · ${ RELEASES_PROJECT } · ${ month }`;
  }

  return releasesHeaderLine(shown, window);
}

/** The status chips: one count per status of the releases the view shows, so they add up to the header's count. */
export function releasesChips(checked) {
  return RELEASES_CHIP_ORDER.map((status) => ({
    status, count: checked.filter((c) => c.status === status).length,
  })).filter((c) => c.count).map((c) => ({ ...c, label: `${ c.count } ${ RELEASES_STATUS[c.status].chip }`, tone: RELEASES_STATUS[c.status].tone }));
}

// ── Next 30 days, the calendar and the list ───────────────────────────────────────────────────

/** Every milestone from today to 30 days ahead, across releases, by date. */
export function releasesNext30(checked, today) {
  const until = releasesAddDays(today, 30);

  return checked.flatMap((c) => c.milestones.filter((m) => m.date >= today && m.date <= until).map((m) => ({
    key: `${ c.release.version } ${ m.key }`, date: m.date, day: releasesShort(m.date), name: m.name, version: c.release.version, ...releasesMilestonePill(m),
  }))).sort((a, b) => a.date.localeCompare(b.date) || a.version.localeCompare(b.version));
}

/**
 * One month as weeks of days (Sunday first), each day `{ date, day, inMonth, today, items }`, an item being a
 * release's milestone on it: `CF v2.16.1` with its mark (the timeline's diamond, or GA's dot) and, when it is late, the
 * bars' warning icon, so its state is not a color alone. `value` is the release, which pressing the item selects.
 */
export function releasesMonth(month, checked, today) {
  const first = `${ month }-01`;
  const lead = new Date(`${ first }T00:00:00Z`).getUTCDay();
  const start = releasesAddDays(first, -lead);
  const next = `${ releasesMonthAdd(month, 1) }-01`;
  const weeks = [];
  const on = new Map();

  for (const c of checked) {
    for (const m of c.milestones) {
      const pill = releasesMilestonePill(m);

      on.set(m.date, [...(on.get(m.date) || []), {
        key:   `${ c.release.version } ${ m.key }`,
        label: `${ m.short } ${ c.release.version }`,
        title: `${ m.name }, ${ c.release.version }: ${ pill.word }`,
        tone:  m.state === 'upcoming' ? 'default' : releasesBadge(pill.tone).tone,
        mark:  m.state,
        shape: m.key === 'tentativeRelease' ? 'dot' : 'diamond',
        icon:  m.state === 'late' ? 'icon-warning' : '',
        value: c.release.version,
      }]);
    }
  }
  for (let day = start; day < next || weeks.at(-1)?.length < 7; day = releasesAddDays(day, 1)) {
    if (!weeks.length || weeks.at(-1).length === 7) {
      weeks.push([]);
    }
    weeks.at(-1).push({
      date: day, day: Number(day.slice(8, 10)), label: releasesLong(day), inMonth: day.startsWith(month), today: day === today, items: on.get(day) || [],
    });
  }

  return {
    month, label: releasesMonthName(month), weekdays: RELEASES_WEEKDAYS, weeks, prev: releasesMonthAdd(month, -1), next: releasesMonthAdd(month, 1),
    prevName: releasesMonthLong(releasesMonthAdd(month, -1)), nextName: releasesMonthLong(releasesMonthAdd(month, 1)),
  };
}

/**
 * How many of a release's steps are done (`value`), and how many could not be read (`note`): "Unknown" when none
 * could, so a release GitHub could not answer for never reads "0 of 7".
 */
export function releasesStepsDone(steps) {
  const done = steps.filter((s) => s.state === 'done').length;
  const unknown = steps.filter((s) => s.state === 'unknown').length;

  if (steps.length && unknown === steps.length) {
    return { value: 'Unknown', note: 'The steps could not be read' };
  }

  return { value: `${ done } of ${ steps.length }`, note: unknown ? `${ unknown } unknown` : '' };
}

/** The next dated milestone still to come, as `CF Dec 9`, or '' when none is (a finished release, or one past its dates). */
function releasesNextDate(c, today) {
  const next = c.milestones.find((m) => m.date >= today && m.state !== 'passed');

  return next ? `${ next.short } ${ releasesShort(next.date) }` : '';
}

/**
 * The list: one row per release with its status, steps done and next date to come. The unfinished ones come first,
 * the active one (`active`, a version) at the top and the rest in the order they come (those whose GA has passed
 * without being read last), then the finished ones, newest first, each marked `finished` for the list's heading.
 */
export function releasesListRows(checked, today, active = '') {
  const ga = (c) => c.release.dates?.tentativeRelease || '';
  const open = checked.filter((c) => c.status !== 'done' && c.release.version !== active);
  const row = (c) => {
    const steps = releasesStepsDone(c.steps);

    return {
      version:   c.release.version,
      month:     c.release.month,
      earlier:   c.release.earlier,
      finished:  c.status === 'done',
      ...RELEASES_STATUS[c.status],
      stepsDone: steps.value === 'Unknown' ? 'Steps unknown' : `${ steps.value } steps${ steps.note ? `, ${ steps.note }` : '' }`,
      next:      releasesNextDate(c, today),
    };
  };

  // By GA, so a release still open past its GA (Behind) comes before those to come; one with no GA yet sorts last of
  // them. Only a release past its GA whose state could not be read goes after them, newest first.
  const byGa = (a, b) => (ga(a) || '9999').localeCompare(ga(b) || '9999');
  const unread = (c) => c.status === 'unknown' && ga(c) && ga(c) < today;

  return [
    ...checked.filter((c) => c.release.version === active && c.status !== 'done'),
    ...open.filter((c) => !unread(c)).sort(byGa),
    ...open.filter(unread).sort(byGa).reverse(),
    ...checked.filter((c) => c.status === 'done').sort(byGa).reverse(),
  ].map(row);
}

// ── the release panel ──────────────────────────────────────────────────────────────────────────

function releasesTestsWords(tests) {
  if (!tests) {
    return '';
  }
  const run = tests.attempt > 1 ? `, run ${ tests.attempt }` : '';

  return {
    pass: `tests pass${ run }`, fail: `tests fail${ run }`, pending: `tests running${ run }`, none: 'no e2e tests', unknown: 'tests not read',
  }[tests.status];
}

const RELEASES_TESTS_TONE = {
  pass: 'done', fail: 'error', pending: 'attention', none: 'muted', unknown: 'muted',
};

/** What a step's pull request cell says under its link when there is no pull request to link: why there is none. */
function releasesPrNote(pr) {
  return pr?.number ? '' : { applied: 'applied without a pull request', unknown: 'pull request not in the history read' }[pr?.state] || '';
}

function releasesImageWords(image) {
  const name = { 'Docker Hub': 'Hub', Staging: 'staging' }[image.name] || image.name;
  const built = image.tag ? ` (${ image.tag })` : '';

  switch (image.state) {
  case 'fresh': return { text: `${ name } ${ releasesShort(releasesDay(image.date)) }`, tone: 'done', title: `${ image.name } image${ built } last pushed ${ image.date }` };
  case 'stale': return { text: `${ name } stale, ${ releasesShort(releasesDay(image.date)) }`, tone: 'error', title: `${ image.name } image${ built } last pushed ${ image.date }, more than a day before the release` };
  case 'missing': return { text: `no ${ name } image`, tone: 'error', title: image.tag ? `The newest ${ image.name.toLowerCase() } build, ${ image.tag }, has no image in the registry` : `No ${ image.name } image` };
  case 'skipped': return { text: `${ name } not expected`, tone: 'muted', title: `This version ships no ${ image.name } image` };
  case 'waiting': return { text: `${ name } after release`, tone: 'muted', title: 'Checked once the version has its rancher tag' };
  default: return { text: `${ name } ?`, tone: 'unknown', title: `${ image.name } could not be read` };
  }
}

function releasesTagWords(tag, repo, due) {
  if (tag === undefined) {
    return { text: `${ repo } ?`, tone: 'unknown', title: `${ repo } tags could not be read` };
  }
  if (!tag) {
    return { text: `no ${ repo } tag`, tone: due ? 'error' : 'muted', title: due ? `No ${ repo } tag after the release day` : 'Not released yet' };
  }

  return tag.isPrerelease
    ? { text: `${ repo } pre-release`, tone: 'attention', title: `${ repo } ${ tag.publishedAt }` }
    : { text: `${ repo } ${ releasesShort(releasesDay(tag.publishedAt)) }`, tone: 'done', title: `${ repo } released ${ tag.publishedAt }` };
}

/** The second tile: the tag and its day once released, Unknown when the tags could not be read, else the next date. */
function releasesReleasedTile(c, facts, today) {
  const ga = c.release.dates.tentativeRelease || '';
  const tag = facts.tag('rancher', c.release.version);

  if (tag === undefined) {
    return { label: 'Released', value: 'Unknown', note: 'The rancher tags could not be read' };
  }
  if (tag && !tag.isPrerelease) {
    const day = releasesDay(tag.publishedAt);

    return { label: 'Released', value: `${ releasesShort(day) }, tagged`, note: ga && ga !== day ? `GA was planned for ${ releasesShort(ga) }` : '' };
  }
  if (ga && today > ga) {
    return { label: 'Released', value: 'Not tagged', note: `${ releasesPlural(releasesDaysBetween(ga, today), 'day') } past GA, ${ releasesShort(ga) }` };
  }
  const next = c.milestones.find((m) => m.date >= today && m.state !== 'passed');

  return next
    ? { label: 'Next date', value: `${ next.short } ${ releasesShort(next.date) }`, note: next.date === today ? 'today' : `in ${ releasesPlural(releasesDaysBetween(today, next.date), 'day') }` }
    : { label: 'Next date', value: 'No date', note: '' };
}

/** A milestone's evidence in the panel: the freeze's pull request, the tag (and the planned day when they differ). */
function releasesMilestoneProof(m, c, repos) {
  if (m.key === 'codeFreeze' && m.state === 'passed' && m.proof) {
    const words = { applied: 'Freeze applied, no pull request', unknown: 'Freeze pull request not in the history read' };

    return { text: m.proof.number ? `Freeze #${ m.proof.number }` : words[m.proof.state] || '', href: m.proof.url || '' };
  }
  if (m.key === 'tentativeRelease' && m.proof?.rancher) {
    const day = releasesDay(m.proof.rancher.publishedAt);

    return {
      text: `rancher tag ${ releasesShort(day) }${ day !== m.date ? `, planned ${ releasesShort(m.date) }` : '' }`,
      href: m.proof.rancher.url || releasesTagHref(repos, 'rancher', c.release.version),
    };
  }

  return { text: '', href: '' };
}

/** Everything the release panel draws for one checked release. */
export function releasesPanel(c, facts, today) {
  const repos = facts.repos;
  const line = releasesLine(c.release.version);
  const ga = c.release.dates.tentativeRelease || '';
  const due = !!ga && today > ga;
  // A step the sentence or the lines under it explain shows only when it was due in its row, so each is said once.
  const said = new Set([c.attention.step, ...c.attention.lines.map((l) => l.step)].filter(Boolean));
  const reason = (s) => {
    if (s.state === 'done') {
      return '';
    }
    if (said.has(s.id)) {
      return s.state === 'late' && s.due ? `Was due ${ releasesShort(s.due) }` : '';
    }

    return s.reason || '';
  };
  const step = (s) => {
    const file = releasesStepHref({ id: s.id }, repos, line);

    return {
      id:          s.id,
      number:      s.number,
      name:        s.name,
      what:        s.what,
      pr:          s.pr?.number ? `#${ s.pr.number }` : '',
      prHref:      s.pr?.url || '',
      prNote:      releasesPrNote(s.pr),
      file:        file.split('/').pop(),
      fileHref:    file,
      tests:       releasesTestsWords(s.tests),
      testsTone:   s.tests ? RELEASES_TESTS_TONE[s.tests.status] : 'muted',
      testsHref:   s.tests?.url || '',
      reason:      reason(s),
      reasonTone:  RELEASES_REASON_TONE[s.state] || 'default',
      ...RELEASES_STEP_PILL[s.state],
    };
  };
  const lines = c.attention.lines.filter((l) => l.text !== c.attention.sentence);

  return {
    project:    RELEASES_PROJECT,
    version:    c.release.version,
    ga:         ga ? `GA ${ releasesLong(ga) }` : '',
    month:      c.release.month,
    earlier:    {
      page: '', memory: `From an earlier read of the planning page${ c.release.left ? `, which dropped it on ${ releasesShort(c.release.left) }` : '' }.`, console: 'From the release console\'s record: the planning page no longer lists it.',
    }[c.release.source] || '',
    notes:      c.release.notes || [],
    ...RELEASES_STATUS[c.status],
    sentence:   c.attention.sentence,
    // The sentence's own evidence, when it is one of the failed checks.
    sentenceHref: c.attention.lines.find((l) => l.text === c.attention.sentence)?.href || '',
    tiles:      [
      { label: 'Steps done', ...releasesStepsDone(c.steps) },
      releasesReleasedTile(c, facts, today),
      { label: 'Release type', value: releasesIsPatch(c.release.version) ? 'Patch' : 'Minor', note: releasesIsPatch(c.release.version) ? 'Steps 1, 5 and 6' : 'Steps 1 to 6' },
    ],
    milestones: c.milestones.map((m) => ({
      key: m.key, name: m.name, date: releasesLong(m.date), proof: releasesMilestoneProof(m, c, repos), ...releasesMilestonePill(m),
    })),
    groups:     [
      { id: 'branching', name: 'Branching', steps: c.steps.filter((s) => s.group === 'branching').map(step) },
      { id: 'after', name: 'After GA', steps: c.steps.filter((s) => s.group === 'after').map(step) },
    ].filter((g) => g.steps.length),
    versions:   c.versions.map((x) => ({
      version:  x.version,
      category: x.category,
      badges:   [
        { key: 'rancher', ...releasesTagWords(x.rancher, 'rancher', due), href: x.rancher?.url || '' },
        { key: 'dashboard', ...releasesTagWords(x.dashboard, 'dashboard', due), href: x.dashboard?.url || '' },
        { key: 'hub', ...releasesImageWords(x.hub), href: x.hub.state === 'skipped' ? '' : releasesHubHref(x.line) },
        { key: 'staging', ...releasesImageWords(x.staging), href: '' },
        { key: 'prime', ...releasesImageWords(x.prime), href: '' },
      ],
    })),
    attention:  lines,
  };
}

// ── what could not be read ─────────────────────────────────────────────────────────────────────

/**
 * What a banner for a missing token offers (design S5): the connection the page asks for (`service`), the face of its
 * one-option split button, and the line its sheet opens with.
 */
export const RELEASES_CONNECT = {
  confluence: { service: 'confluence', face: 'Connect Confluence', why: 'The Releases page reads the release dates from the planning page.' },
  github:     { service: 'github', face: 'Connect GitHub', why: 'The Releases page reads the tags and checks from GitHub with your GitHub token.' },
};

const RELEASES_NO_GITHUB_TOKEN = /no github token/i;

/**
 * The banners above the page: each source that could not be read, said once, with what it costs the page. A missing
 * Confluence or GitHub token offers to connect it (`connect`, with RELEASES_CONNECT's `service`, `face` and `why`): since
 * multi-user phase 2 GitHub is read with the reader's own token, so a reader without one is told so, once, and not
 * again by the checks or images it costs. `checked` is the releases the page shows, for which Docker Hub lines matter.
 */
export function releasesProblems(answer, checked = []) {
  const out = [];
  const confluence = answer?.confluence?.error;
  const githubErrors = answer?.github?.errors || [];
  const noGithubToken = githubErrors.some((e) => RELEASES_NO_GITHUB_TOKEN.test(releasesSaid(e)));
  // With no GitHub token said once, a check or an image that failed for the same reason is not said again.
  const besidesToken = (list) => (noGithubToken ? (list || []).filter((e) => !RELEASES_NO_GITHUB_TOKEN.test(releasesSaid(e))) : (list || []));

  if (confluence && /No Confluence token/i.test(confluence)) {
    out.push({
      key: 'confluence', text: 'No Confluence token is set, so the planning page could not be read. The dates shown are from earlier reads.', connect: true, ...RELEASES_CONNECT.confluence,
    });
  } else if (confluence) {
    out.push({ key: 'confluence', text: `The planning page could not be read (${ releasesSaid(confluence) }). The dates shown are from earlier reads.` });
  }
  if (answer?.memory?.error) {
    out.push({ key: 'memory', text: `The dates memory could not be read (${ releasesSaid(answer.memory.error) }), so a release the planning page has dropped may be missing.` });
  }
  if (answer?.memory?.writeError) {
    out.push({ key: 'memory-write', text: `The dates memory could not be saved (${ releasesSaid(answer.memory.writeError) }). It is read again next time.` });
  }
  if (answer?.seed?.error) {
    out.push({ key: 'seed', text: `The release console's record could not be read (${ releasesSaid(answer.seed.error) }), so the releases only it knows are missing.` });
  }
  if (noGithubToken) {
    out.push({
      key: 'github', text: 'No GitHub token is set, so tags, checks and images say Unknown.', connect: true, ...RELEASES_CONNECT.github,
    });
  }
  for (const e of (noGithubToken ? [] : githubErrors).slice(0, 1)) {
    out.push({ key: 'github', text: `GitHub did not answer every question (${ releasesSaid(e) }). What depends on it says Unknown.` });
  }
  for (const e of besidesToken(answer?.testErrors).slice(0, 1)) {
    out.push({ key: 'tests', text: `Some pull requests' checks could not be read (${ releasesSaid(e) }). Each shows its last finished run read before, or Unknown when there is none.` });
  }
  // A Docker Hub lookup that failed is a null in its line's place (a 404 is an answer: no such image). It is said only
  // for a line a Community version checks Docker Hub on, the lines where the page shows that image as Unknown.
  const hubLines = new Set(checked.flatMap((c) => c.versions || []).filter((v) => v.hub?.state !== 'skipped').map((v) => v.line));
  const hubLost = Object.entries(answer?.images?.hub || {}).filter(([m, h]) => h === null && hubLines.has(m)).map(([m]) => `Docker Hub did not answer for v${ m }-head`);

  for (const e of [...besidesToken(answer?.images?.errors), ...hubLost].slice(0, 1)) {
    out.push({ key: 'images', text: `Some images could not be checked (${ releasesSaid(e) }). They say Unknown.` });
  }

  return out;
}

/** The states `?releases-preview=<id>` draws, for captures: a reader with no GitHub token, and with neither token. */
export const RELEASES_PREVIEWS = ['no-github-token', 'no-tokens'];

/**
 * The answer as a preview has it: the read's own, with the missing tokens' errors added, so only the banners change.
 * Never written anywhere; any other `search` answers `answer` as it is.
 */
export function releasesPreview(answer, search = '') {
  const id = new URLSearchParams(String(search || '')).get('releases-preview') || '';

  if (!answer || typeof answer !== 'object' || !RELEASES_PREVIEWS.includes(id)) {
    return answer;
  }
  const github = { ...(answer.github || {}), errors: ['No GitHub token is set for you.', ...(answer.github?.errors || [])] };
  const confluence = id === 'no-tokens' ? { ...(answer.confluence || {}), error: 'No Confluence token. Connect Confluence when Workbench asks for it.' } : answer.confluence;

  return { ...answer, github, confluence };
}

/** The milestone names, for the legend's last line: `FC feature complete · BC bug complete · …`. */
export const RELEASES_KEY_TEXT = RELEASES_MILESTONES.filter((m) => m.short !== 'GA').map((m) => `${ m.short } ${ m.name.toLowerCase() }`).join(' · ');
