// Which part you play in a workspace - Developer, Reviewer, Jira, Other - and how a workspace is
// put in one: the nav's sections (DevSidebar) and the Create Workspace page's Role, which defaults
// to what the name implies. Pure JavaScript, importing only the pure workspace-identity.mjs, so
// `node --test` loads it directly.
import { identityOf, IDENTITY_ROLES } from './workspace-identity.mjs';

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
 * The part a workspace is in: its `dev.rancher.io/role` label when it names one, else what it is for -
 * a review in Reviewer, a bug in Jira, a fix in Developer, anything else in Other.
 *
 * What it is for is its identity (workspace-identity.mjs): since step 17 the labels on its
 * Installation, which the registrar's row carries, so the nav groups a workspace by the same rule its
 * stage is derived by. A row with none - from a dev-api before step 17, or a name typed into the Create
 * Workspace dialog that is not a workspace yet - is read by its name, which is also what dev-api labels
 * a workspace made from that name with.
 *
 * @param {{ name: string, role?: string, identity?: object }} workspace
 * @returns {'developer' | 'reviewer' | 'jira' | 'other'}
 */
export function roleOf(workspace) {
  const role = workspace?.role || '';

  if (ROLES.some(({ id }) => id === role)) {
    return role;
  }
  if (WAS_JIRA.includes(role)) {
    return 'jira';
  }

  return IDENTITY_ROLES[identityOf(workspace).kind] || 'other';
}
