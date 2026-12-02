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

/**
 * The boards whose status a card does not say (the person, 2026-12-01: "don't need to get the status of those"):
 * rancher's ECM Feature Plan, a planning board beside the team's own.
 */
export const IGNORED_BOARDS = ['https://github.com/orgs/rancher/projects/99'];

/**
 * A card's issue's board status: its own issue's or the assigned issue its references name (the boards read of the
 * person's issues), else its pull request's issue's - the one it closes or names under Related Issue, read with the
 * pull request (dev-api myWorkIssueBoards) - so a review's issue says its column too.
 */
export function nextUpBoardStatus(item, { issueRows = {} } = {}, ref = '', prRow = null) {
  const row = prRow || item?.data?.pr || null;

  return item?.data?.issue?.projectStatus || (ref ? issueRows[ref]?.projectStatus : null) || row?.issue?.board || row?.relatedIssue?.board || null;
}

/**
 * A card's board columns, `[{ project, name, color, title }]`: the first board with a status that is not one of
 * IGNORED_BOARDS, in its column's color, then any other board whose column says something else (a triage board beside
 * the sprint's), gray. Two at most; none for a card whose issue is on no board.
 */
export function nextUpBoards(item, context = {}, issueRef = '', prRow = null) {
  const status = nextUpBoardStatus(item, context, issueRef, prRow);

  if (!status?.name) {
    return [];
  }
  // Each board as dev-api lists it; one listed before `boards` carried colors and links takes the status's for its first.
  const listed = (status.boards || []).length
    ? status.boards.map((b, i) => ({ ...b, color: b?.color || (i === 0 ? status.color : ''), url: b?.url ?? (i === 0 ? status.url : '') }))
    : [status];
  const kept = listed.filter((b) => b?.name && !IGNORED_BOARDS.includes(String(b.url || '').replace(/\/+$/, '')));

  if (!kept.length) {
    return [];
  }
  const [lead, ...rest] = kept;
  const first = {
    project: String(lead.project || ''), name: String(lead.name), color: BOARD_COLORS[String(lead.color || '').toUpperCase()] || BOARD_COLORS.GRAY,
  };
  const others = rest
    .filter((b) => b.project !== first.project && b.name !== first.name)
    .map((b) => ({ project: String(b.project || ''), name: String(b.name), color: BOARD_COLORS.GRAY }));

  return [first, ...others].slice(0, 2).map((b) => ({ ...b, title: b.project ? `${ b.project } · ${ b.name }` : b.name }));
}

/**
 * The order a person reads labels in (the person, 2026-12-01): the JIRA label first, then the areas, then the scopes in
 * LABEL_ORDER - what it is, how urgent, the flags, where, and the process.
 */
export const LABEL_FIRST = ['jira'];
export const LABEL_ORDER = ['area', 'kind', 'priority', 'severity', '', 'team', 'component', 'sig', 'require', 'qa', 'reproduce', 'status', 'size', 'bot'];

/**
 * An issue's labels as pills, `[{ name, scope, value, color, title }]`: a scoped one (`kind/bug`) split at its first
 * `/` into scope and value, a plain one (`Epic`) its whole name as the value; LABEL_FIRST first, then in LABEL_ORDER
 * (any other scope after, by name), and each in its GitHub color (`labelColors`, hex), '' when there is none.
 */
export function issueLabels(issue) {
  const colors = issue?.labelColors || {};
  const rank = (scope, name) => {
    if (LABEL_FIRST.includes(name.toLowerCase())) {
      return -1;
    }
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
  }).sort((a, b) => (rank(a.scope, a.name) - rank(b.scope, b.name)) || a.scope.localeCompare(b.scope) || a.value.localeCompare(b.value));
}
