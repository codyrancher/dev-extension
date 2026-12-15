// The states a status is drawn in, one map for the primitives that draw one (multi-user phase 3, design review G6 and
// G7): UiStatusLine's glyph and UiEmptyState's, so the two can never disagree. Each state's glyph (a Rancher icon
// class; none for `idle`, which draws a hollow ring), its color token on the soft status palette, and what a screen
// reader says before the words. `waiting` is a state that resolves by itself and asks nothing of the person reading:
// still (no motion), in --status-waiting, which already means "nothing is owed by you".

export const UI_STATUS_STATES = {
  ok:      { glyph: 'icon-checkmark', token: '--status-done', spoken: 'Passed' },
  warn:    { glyph: 'icon-warning', token: '--status-attention', spoken: 'Warning' },
  error:   { glyph: 'icon-error', token: '--status-error', spoken: 'Failed' },
  info:    { glyph: 'icon-info-circle', token: '--muted', spoken: '' },
  running: { glyph: 'icon-spinner icon-spin', token: '--status-working', spoken: 'Checking' },
  waiting: { glyph: 'icon-history', token: '--status-waiting', spoken: 'Waiting' },
  idle:    { glyph: '', token: '--muted', spoken: 'Not started' },
};

/** A state's look; an unknown one is `info`'s, which says nothing it does not know. */
export function uiStatusState(state = '') {
  return UI_STATUS_STATES[state] || UI_STATUS_STATES.info;
}
