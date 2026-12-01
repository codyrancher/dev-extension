// What a Next up card says about its issue's place in the team's plan (the person, 2026-12-01: "we should show the
// project status as well ... and all the labels as well in a fancy format"): the board column it is in, in the
// board's own color, and its labels as GitHub colors them, scoped ones (`kind/bug`) as two halves. Pure, for
// tests/next-up-labels.test.mjs.

/**
 * GitHub's single-select option colors (a board column's), as mid-tones that read on both themes once UiBadge tints
 * them: GitHub's own accent foregrounds.
 */
export const BOARD_COLORS = {
  GRAY: '#8b949e', BLUE: '#4493f8', GREEN: '#3fb950', YELLOW: '#d29922', ORANGE: '#db6d28', RED: '#f85149', PINK: '#db61a2', PURPLE: '#ab7df8',
};

/** The issue a card's plan is read from: its own, or the assigned issue its references name. */
function issueOf(item, { issueRows = {} } = {}, ref = '') {
  return item?.data?.issue || (ref ? issueRows[ref] : null) || null;
}

/**
 * A card's board columns, `[{ project, name, color, title }]`: the first board with a status (dev-api myWorkBoardsOf),
 * in its column's color, then any other board whose column says something else (a triage board beside the sprint's),
 * gray. Two at most; none for a card whose issue is on no board, or is not the person's.
 */
export function nextUpBoards(item, context = {}, issueRef = '') {
  const status = issueOf(item, context, issueRef)?.projectStatus;

  if (!status?.name) {
    return [];
  }
  const first = {
    project: String(status.project || ''), name: String(status.name), color: BOARD_COLORS[String(status.color || '').toUpperCase()] || BOARD_COLORS.GRAY,
  };
  const others = (status.boards || [])
    .filter((b) => b?.name && b.project !== first.project && b.name !== first.name)
    .map((b) => ({ project: String(b.project || ''), name: String(b.name), color: BOARD_COLORS.GRAY }));

  return [first, ...others].slice(0, 2).map((b) => ({ ...b, title: b.project ? `${ b.project } · ${ b.name }` : b.name }));
}

/** The scopes in the order a person reads them: what it is, how urgent, then the flags, where, and the process. */
export const LABEL_ORDER = ['kind', 'priority', 'severity', '', 'area', 'team', 'component', 'sig', 'require', 'qa', 'reproduce', 'status', 'size', 'bot'];

/**
 * An issue's labels as pills, `[{ name, scope, value, color, title }]`: a scoped one (`kind/bug`) split at its first
 * `/` into scope and value, a plain one (`Epic`) its whole name as the value; in LABEL_ORDER (any other scope after,
 * by name), and each in its GitHub color (`labelColors`, hex), '' when there is none.
 */
export function issueLabels(issue) {
  const colors = issue?.labelColors || {};
  const rank = (scope) => {
    const at = LABEL_ORDER.indexOf(scope.toLowerCase());

    return at < 0 ? LABEL_ORDER.length : at;
  };

  return (issue?.labels || []).filter(Boolean).map((name) => {
    const text = String(name);
    const cut = text.indexOf('/');
    const scope = cut > 0 && cut < text.length - 1 ? text.slice(0, cut) : '';
    const hex = /^[0-9a-f]{6}$/i.test(String(colors[text] || '')) ? `#${ colors[text] }` : '';

    return {
      name: text, scope, value: scope ? text.slice(cut + 1) : text, color: hex, title: text,
    };
  }).sort((a, b) => (rank(a.scope) - rank(b.scope)) || a.scope.localeCompare(b.scope) || a.value.localeCompare(b.value));
}
