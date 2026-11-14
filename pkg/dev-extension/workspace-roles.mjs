// Which part you play in a workspace - Developer, Reviewer, Jira, Other - and how a workspace is
// put in one: the nav's sections (DevSidebar) and the Create Workspace page's Role, which defaults
// to what the name implies. Pure JavaScript and no imports, so `node --test` loads it directly.

/**
 * The parts there are to play, in the order a day runs through them.
 *
 * A workspace named for an issue is yours to fix and ship; one named for a PR is somebody else's
 * change to judge; anything else is a workspace someone made for a reason of their own. A
 * workspace whose Installation carries a `dev.rancher.io/role` label plays that part whatever it
 * is called.
 *
 * **Jira** is one part and not two. It was split - reviewer and reproducer - on the grounds
 * that reading a report and standing a Rancher up to reproduce it are not the same afternoon,
 * which is true and is not what a role is for. The same person carries a ticket through both,
 * so the split put one queue into two piles that each had to be read to know what was waiting,
 * and a ticket crossed from one to the other as a side effect of a step being run. Which step
 * a bug is on is its STAGE, and the row already says it in the ticket's own words - New, In
 * Triage, Waiting for Reporter - in the same place Reviewer says Your pass.
 *
 * Fixing a bug is not a Jira row at all: it is ordinary development, and groups with Developer,
 * which is also why `roleForStep` sends it there.
 */
export const ROLES = [
  { id: 'developer', label: 'Developer', icon: 'icon-code' },
  { id: 'reviewer', label: 'Reviewer', icon: 'icon-checkmark' },
  { id: 'jira', label: 'Jira', icon: 'icon-notifier' },
  { id: 'other', label: 'Other', icon: 'icon-folder' },
];

/**
 * The labels the two Jira roles were stamped with before they became one.
 *
 * They are on the Installations of every bug workspace made while the split existed, and a
 * label nothing answers to sends its workspace to Other - so the ones already out there would
 * have left the Jira group the moment this shipped. Read here rather than rewritten in the
 * cluster: the next step that runs stamps the new one anyway (`roleForStep`), and a migration
 * that patches other people's workspaces to fix our own naming is not worth the blast radius.
 */
export const WAS_JIRA = ['jira-reviewer', 'jira-reproducer'];

/**
 * The part a workspace is in: its `dev.rancher.io/role` label when it names one, else what its
 * name says - `pr-<n>` a review, `sure-<n>` a bug, `issue-<n>` a fix, anything else Other.
 *
 * @param {{ name: string, role?: string }} workspace
 * @returns {'developer' | 'reviewer' | 'jira' | 'other'}
 */
export function roleOf({ name, role = '' }) {
  if (ROLES.some(({ id }) => id === role)) {
    return role;
  }
  if (WAS_JIRA.includes(role)) {
    return 'jira';
  }

  if (/(^|-)pr-\d+(-|$)/.test(name)) {
    return 'reviewer';
  }
  // A bug's workspace with no role label on it - made before the label was stamped, or by hand.
  // Its name says what it is for, which is all this group needs; where it is in the process is
  // the row's stage and comes from the ticket.
  if (/(^|-)sure-\d+(-|$)/.test(name)) {
    return 'jira';
  }

  return /(^|-)issue-\d+(-|$)/.test(name) ? 'developer' : 'other';
}
