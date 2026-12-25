// Shared relative-time and duration formatters for the page and its pure view modules.
// Plain JavaScript with no dependencies so both browser bundles and node tests can import it.

/**
 * Compact relative time: `"just now"`, `"5m ago"`, `"3h ago"`, `"12d ago"`, `"2mo ago"`.
 * Returns `''` for missing or unparseable timestamps.
 *
 * When `opts.afterDay` is provided, timestamps at least 24 hours old delegate to `afterDay(atMs)`.
 * When `opts.floor` is true, minute/hour buckets use `Math.floor` instead of `Math.round` and the
 * `"just now"` cutoff is `< 60` seconds rather than `< 45` seconds.
 */
export function agoCompact(iso, now = Date.now(), opts = {}) {
  const at = Date.parse(iso || '');

  if (!at) {
    return '';
  }
  const seconds = Math.max(0, Math.round((now - at) / 1000));

  // `seconds`: to the second for the first minute, where whether something is recent is the question.
  if (opts.seconds && seconds < 60) {
    return `${ seconds }s ago`;
  }
  if (opts.floor) {
    if (seconds < 60) {
      return 'just now';
    }
    if (seconds < 3600) {
      return `${ Math.floor(seconds / 60) }m ago`;
    }
    if (seconds < 86_400) {
      return `${ Math.floor(seconds / 3600) }h ago`;
    }
    if (opts.afterDay) {
      return opts.afterDay(at);
    }
  }

  // Decided in seconds, not in rounded minutes: half a minute rounds UP to one, so a message
  // thirty seconds old read "1m ago" while the words for it were sitting right there.
  if (seconds < 45) {
    return 'just now';
  }
  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return `${ minutes }m ago`;
  }
  if (minutes < 60 * 24) {
    return `${ Math.round(minutes / 60) }h ago`;
  }
  if (opts.afterDay) {
    return opts.afterDay(at);
  }
  const days = Math.round(minutes / (60 * 24));

  return days < 60 ? `${ days }d ago` : `${ Math.round(days / 30) }mo ago`;
}

/**
 * Relative time in full English words: `"just now"`, `"a minute ago"`, `"5 minutes ago"`,
 * `"an hour ago"`, `"3 hours ago"`, `"42 days ago"`, `"2 months ago"`, `"a year ago"`.
 */
export function agoWords(when, now = Date.now()) {
  const at = Date.parse(when || '');

  if (Number.isNaN(at)) {
    return '';
  }
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  const say = (n, unit) => (n === 1 ? `${ unit === 'hour' ? 'an' : 'a' } ${ unit } ago` : `${ n } ${ unit }s ago`);

  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return say(minutes, 'minute');
  }
  const hours = Math.round(minutes / 60);

  if (hours < 24) {
    return say(hours, 'hour');
  }
  const days = Math.round(hours / 24);

  if (days < 45) {
    return say(days, 'day');
  }
  const months = Math.round(days / 30.44);

  return months < 12 ? say(months, 'month') : say(Math.round(days / 365.25), 'year');
}

/**
 * Relative time under a day in numeric full units (`"just now"`, `"1 minute ago"`, `"6 minutes ago"`,
 * `"2 hours ago"`), falling back to `afterDay(atMs, now)` after 24 hours.
 */
export function agoFullUnits(iso, now = Date.now(), { hourThresholdMin = 60, afterDay = null } = {}) {
  const at = Date.parse(iso || '');

  if (!at) {
    return '';
  }
  const s = Math.max(0, Math.round((now - at) / 1000));

  if (hourThresholdMin === 60) {
    if (s < 60) {
      return 'just now';
    }
    if (s < 3600) {
      const m = Math.round(s / 60);

      return `${ m } minute${ m === 1 ? '' : 's' } ago`;
    }
    if (s < 86_400) {
      const h = Math.round(s / 3600);

      return `${ h } hour${ h === 1 ? '' : 's' } ago`;
    }
  } else {
    const minutes = Math.round((now - at) / 60_000);

    if (minutes < 1) {
      return 'just now';
    }
    if (minutes < hourThresholdMin) {
      return `${ minutes } minute${ minutes === 1 ? '' : 's' } ago`;
    }
    const hours = Math.round(minutes / 60);

    if (hours < 24) {
      return `${ hours } hour${ hours === 1 ? '' : 's' } ago`;
    }
  }

  return afterDay ? afterDay(at, now) : `${ Math.round(s / 86_400) } days ago`;
}

/**
 * Spaced short relative age without `"ago"` suffix (`"now"`, `"5 min"`, `"3 h"`, `"36 d"`).
 * Returns `''` for missing or unparseable timestamps.
 */
export function ageShort(iso, now = Date.now()) {
  const t = Date.parse(iso || '') || 0;

  if (!t) {
    return '';
  }
  const s = Math.max(0, Math.round((now - t) / 1000));

  if (s < 60) {
    return 'now';
  }
  if (s < 3600) {
    return `${ Math.floor(s / 60) } min`;
  }
  if (s < 86_400) {
    return `${ Math.floor(s / 3600) } h`;
  }

  return `${ Math.floor(s / 86_400) } d`;
}

/**
 * Spaced relative time (`"just now"`, `"3 min ago"`, `"2 h ago"`, `"yesterday"`, `"4 days ago"`).
 * Options:
 * - `suffix`: `' ago'` (default) or `''` (for compact labels like `"3 min"`, `"2 h"`, `"3 d"`).
 * - `dayThresholdHours`: `24` (default) or `48`.
 * - `yesterday`: `true` to emit `"yesterday"` between 24h and 48h (default `false`).
 * - `dayUnit`: `'days'` (default) or `'d'`.
 * - `maxUnit`: `'days'` (default) or `'hours'` (caps at hours without converting to days).
 * - `emptyOnInvalid`: `false` (default, treats missing as `now` -> `"just now"`) or `true` (returns `''`).
 */
export function agoSpaced(iso, now = Date.now(), {
  suffix = ' ago',
  dayThresholdHours = 24,
  yesterday = false,
  dayUnit = 'days',
  maxUnit = 'days',
  emptyOnInvalid = false,
} = {}) {
  const parsed = Date.parse(iso || '');

  if (emptyOnInvalid && !Number.isFinite(parsed)) {
    return '';
  }
  const ms = Number(now) - (Number.isFinite(parsed) ? parsed : Number(now));

  if (!Number.isFinite(ms)) {
    return '';
  }
  const min = Math.max(0, Math.round(ms / 60_000));

  if (min < 1) {
    return 'just now';
  }
  if (min < 60) {
    return `${ min } min${ suffix }`;
  }
  const h = Math.round(min / 60);

  if (maxUnit === 'hours' || h < dayThresholdHours) {
    return `${ h } h${ suffix }`;
  }
  if (yesterday && h < 48) {
    return 'yesterday';
  }

  return `${ Math.round(h / 24) } ${ dayUnit }${ suffix }`;
}

/** Compact elapsed duration: `"0s"`, `"45s"`, `"2m 15s"`, `"1h 4m"`. */
export function formatDuration(ms) {
  if (!(ms > 0)) {
    return '0s';
  }
  const s = Math.floor(ms / 1000);

  if (s < 60) {
    return `${ s }s`;
  }
  const m = Math.floor(s / 60);

  if (m < 60) {
    return `${ m }m ${ s % 60 }s`;
  }

  return `${ Math.floor(m / 60) }h ${ m % 60 }m`;
}

/**
 * Spaced elapsed duration: `"48 s"`, `"1 min 12 s"`, `"4 min"`.
 * Drops trailing seconds once minutes reach `capMinutes` (default `10`; pass `Infinity` to always show seconds).
 */
export function formatSpacedDuration(ms, { capMinutes = 10 } = {}) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));

  if (s < 60) {
    return `${ s } s`;
  }
  const m = Math.floor(s / 60);
  const rest = s % 60;

  return m >= capMinutes || !rest ? `${ m } min` : `${ m } min ${ rest } s`;
}

/** Run duration from ISO `startedAt` to `endedAt` (or `now`): `"12s"`, `"3m 4s"`, `"1.5h"`. */
export function formatRunDuration(startedAt, endedAt, now = Date.now()) {
  const start = Date.parse(startedAt || '');

  if (!start) {
    return '';
  }
  const s = Math.max(0, Math.round(((endedAt ? Date.parse(endedAt) : now) - start) / 1000));

  return s < 60 ? `${ s }s` : s < 3600 ? `${ Math.floor(s / 60) }m ${ s % 60 }s` : `${ (s / 3600).toFixed(1) }h`;
}

/** Minutes-only elapsed time: `"4m"`, `"1h 12m"`. */
export function formatElapsedMinutes(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));

  return minutes < 60 ? `${ minutes }m` : `${ Math.floor(minutes / 60) }h ${ minutes % 60 }m`;
}
