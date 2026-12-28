/** What the tables share: a phone's fewer columns, and the hue a board's status is drawn in. */

/** The phone's version of a header list: the few columns worth the width, and no fixed widths. */
export function narrowed(all, keep) {
  return all
    .filter((column) => keep.includes(column.name))
    .map(({ width, ...column }) => column); // eslint-disable-line no-unused-vars
}

// The board's own color for a column, in this dashboard's palette. A board anyone can add a
// column to would otherwise leave every unfamiliar status looking identical.

const STATUS_HUE = {
  GRAY:   'muted',
  BLUE:   'info',
  GREEN:  'success',
  YELLOW: 'warning',
  ORANGE: 'warning',
  RED:    'error',
  PINK:   'accent',
  PURPLE: 'accent',
};

/** The hue a board status is drawn in. */
export function statusHue(status) {
  return STATUS_HUE[(status?.color || '').toUpperCase()] || 'muted';
}
