// How it works, and why you can trust it: the story the sheet tells (components/trust/TrustSheet.vue), for someone
// who has never used the Workbench. Two flows, a fix and a review, each told the same way: the claim and its numbers,
// what it has done on rancher/dashboard, what you get, and every step on one rail. The rail is the workspace page's
// own stages, with their names and numbers as its stepper draws them (stage-derive.mjs STAGE_LABELS); under each
// stage, what your agent does there, following a skill, and what is yours to do.
//
// Every claim is the skills' own: the fix is my-issue-fix's phases and the skills it hands to, the review
// my-pr-full-review's. The sheet reads the skills repository in use when it opens and puts each skill's own words
// beside its step; a skill the repository lacks is said to be missing rather than described. The record is a dated
// snapshot of a GitHub search anyone can run again (no login is named in it). Pure, for node tests.

/** The categorical hues a tile may take (UiFeature `hue`). */
export const TRUST_HUES = ['violet', 'blue', 'green', 'orange', 'red', 'teal', 'gray', 'mauve'];

/** What a step leaves behind, as an icon. Every one is in the host Rancher's icon font (tests hold them to it). */
const ICON = {
  video:   'icon-play',
  report:  'icon-document',
  list:    'icon-list-flat',
  search:  'icon-search',
  code:    'icon-code',
  test:    'icon-flask',
  check:   'icon-checkmark',
  sweep:   'icon-compass',
  github:  'icon-github',
  globe:   'icon-globe',
  commit:  'icon-commit',
  comment: 'icon-comment',
  shot:    'icon-snapshot',
  history: 'icon-history',
  show:    'icon-show',
  agent:   'icon-ai',
  you:     'icon-user',
};

/** Where a step's evidence is, in words a newcomer can follow. */
const WHERE = {
  report:    'In the agent\'s report, in its conversation',
  artifacts: 'In the workspace\'s Artifacts',
  change:    'In the workspace\'s The change',
  github:    'On GitHub',
  findings:  'In the workspace\'s Findings',
  replies:   'In the workspace\'s Replies',
};

/** A stage row: the Workbench's own, named and numbered as the workspace page's stepper has it. */
function stage(flow, key, label, n, of, text) {
  return {
    id: `${ flow }-stage-${ key }`, kind: 'milestone', stage: key, marker: String(n), meta: `Stage ${ n } of ${ of }`, title: label, text,
  };
}

/** A step of yours. */
function yours(id, stageKey, title, text) {
  return {
    id, kind: 'person', stage: stageKey, icon: ICON.you, meta: 'You', title, text,
  };
}

/** A step your agent takes, following `skills`. */
function agent(id, stageKey, fields) {
  return {
    id, kind: 'step', stage: stageKey, icon: ICON.agent, meta: 'Your agent', ...fields,
  };
}

const FIX_STAGES = 7;

const FIX = {
  id:    'fix',
  tab:   'A fix',
  label: 'How a fix is made',
  hero:  {
    eyebrow: 'Why you can trust a fix',
    title:   'Every fix arrives with its proof',
    lede:    'Your agent shows the bug happening before it changes a line, and has every change checked by agents that did not write it. Then it stops: nothing goes to GitHub until you say so.',
    stats:   [
      { value: '62', label: 'fixes merged on rancher/dashboard', detail: 'Of 73 opened this way since August 2026' },
      { value: '100%', label: 'of the changed lines tested', detail: 'Counted by a script, not guessed' },
      { value: '2', label: 'videos with every fix', detail: 'The bug, then the same steps fixed' },
      { value: '0', label: 'pull requests opened without you', detail: 'Opening one is always your press' },
    ],
  },
  proof: {
    title:   'A real fix, start to finish',
    example: {
      number: 19956,
      repo:   'rancher/dashboard',
      title:  'Keep welcome modal dismissed when refreshing immediately after close',
      state:  'Merged',
      causeLabel: 'The cause, in one sentence:',
      cause:      'saving the choice first read it back from the server, and a refresh right after Close cut that read off, so the choice was never saved.',
      facts:  [
        { value: '135', label: 'lines changed' },
        { value: '343', label: 'lines of tests', detail: 'Unit and end-to-end' },
        { value: '2', label: 'videos', detail: 'Before, and after' },
      ],
      watch: 'Watch its Before and After videos on GitHub',
    },
    record: {
      intro:  'Since August 2026, 73 pull requests on rancher/dashboard carry this flow\'s Before and After videos: 62 merged, 9 open, 2 closed.',
      stats:  [
        { value: '72', label: 'came with tests', detail: 'The other only added Storybook examples' },
        { value: '35', label: 'lines changed', detail: 'In the median one' },
        { value: '134', label: 'lines of tests', detail: 'In the median one' },
      ],
      link:   'See all 73 on GitHub',
      search: 'https://github.com/rancher/dashboard/pulls?q=is%3Apr+%22the+same+walk%22',
      asOf:   'A snapshot from 3 December 2026',
    },
  },
  evidenceTitle: 'What you get with every fix',
  evidence:      [
    {
      id: 'videos', icon: ICON.video, hue: 'red', title: 'Two videos, same steps', step: 'fix-reproduce', text: 'The bug recorded on a real dashboard before any change, then the same steps replayed on the fix.',
    },
    {
      id: 'cause', icon: ICON.search, hue: 'violet', title: 'The cause, and the runners-up', step: 'fix-cause', text: 'At least two causes weighed with evidence for and against, and why the others lost.',
    },
    {
      id: 'reviewed', icon: ICON.code, hue: 'blue', title: 'A change two reviewers passed', step: 'fix-loop', text: 'One agent writes; two others, one for the experience and one for the code, push back until neither has anything left.',
    },
    {
      id: 'tests', icon: ICON.test, hue: 'green', title: 'Tests that can fail', step: 'fix-verify', text: 'Every changed line runs in a test, and each test is run with the fix taken out: one that still passes is rewritten.',
    },
    {
      id: 'beyond', icon: ICON.sweep, hue: 'teal', title: 'Checked beyond the fix', step: 'fix-verify', text: 'Other screens, both themes, the keyboard, user roles, odd input and live updates.',
    },
    {
      id: 'pr', icon: ICON.github, hue: 'gray', title: 'A pull request, and an honest report', step: 'fix-open-pr', text: 'A draft in the repository\'s own template with a live preview, and a report that keeps what was run apart from what was only read.',
    },
  ],
  journeyTitle: 'Every step, stage by stage',
  journey:      [
    stage('fix', 'assess', 'Assess', 1, FIX_STAGES, 'Your agent works out what is wrong, in a workspace of its own with the code and a browser. You need not watch: your list brings it back when the agent needs you.'),
    yours('fix-press', 'assess', 'You press Fix it', 'On the issue\'s card. With the Fix issues I\'m assigned automation on, it starts by itself when an issue is assigned to you.'),
    agent('fix-assess', 'assess', {
      skills:   ['my-issue-assess'],
      title:    'Pin down the problem',
      text:     'Reads the whole issue, every comment included, and writes what should happen, what happens instead, and the steps to see it.',
      evidence: [{ icon: ICON.report, label: 'The problem, and the steps to see it', where: WHERE.report }],
      rule:     'It stops if the bug is already fixed, needs a product decision or is really a feature request, and says which.',
      how:      [
        'Reads every comment, not just the title and the first post.',
        'Checks whether the main branch already fixed it, and names the commit if so.',
        'Lists the two or three files most likely at fault.',
        'Its numbered steps are what both videos record.',
      ],
    }),
    agent('fix-reproduce', 'assess', {
      skills:   ['my-issue-reproduce'],
      title:    'Show the bug first',
      text:     'Uses the real dashboard until the bug happens every time, writes those steps as a script, and records one clean video.',
      evidence: [{ icon: ICON.video, label: 'A video of the bug, and its script', where: WHERE.artifacts }],
      rule:     'Nothing is changed until the bug shows. If it never does, the agent says what it tried and what it saw, and does not guess.',
      how:      [
        'Tries without recording until the bug shows every time, then records once.',
        'A video whose pointer stutters is recorded again.',
        'Keeps the script, so the fixed version can replay exactly the same steps.',
      ],
    }),
    agent('fix-cause', 'assess', {
      skills:   ['my-root-cause-analysis'],
      title:    'Find the cause, not the symptom',
      text:     'Follows the wrong value back until it finds where it goes wrong, and weighs at least two possible causes before choosing.',
      evidence: [{ icon: ICON.search, label: 'The causes weighed, and the plan', where: WHERE.report }],
      rule:     'No code is changed before two causes have been weighed.',
      how:      [
        'Each cause gets evidence for, evidence against, and a test that could prove it wrong, which is run.',
        'A fix that adds a special case for one screen or one kind of resource is ruled out.',
        'Then it prefers the fix that fits the code around it, then the one that touches least.',
        'The plan names every file to change, and everything else that uses them, to check again later.',
      ],
    }),

    stage('fix', 'code', 'Code', 2, FIX_STAGES, 'Nothing leaves the workspace here: no push, no pull request. You can follow the agent in its conversation, answer it, or stop it.'),
    agent('fix-loop', 'code', {
      skills:   ['my-issue-fix'],
      title:    'One writes, two review',
      text:     'Three agents work on each part of the plan. Only one writes code. The other two, one for the experience and one for the code, read every change and send back what is wrong and why.',
      evidence: [{ icon: ICON.comment, label: 'What each reviewer pushed back on, and how many rounds', where: WHERE.report }],
      rule:     'It ends only when both reviewers have nothing left on the latest change. A disagreement that lasts three rounds is written down for you.',
      how:      [
        'The experience reviewer asks: is this the simplest change someone new would understand, in both themes, with the keyboard and a screen reader?',
        'The code reviewer asks: what could be reused or deleted, and what else uses this code and would break?',
        'The writer answers every point: fixes it, or says why it is wrong.',
        'A reviewer with nothing to say in the first round has to say what it checked.',
      ],
    }),
    agent('fix-refine', 'code', {
      skills:   ['my-code-issue-refinement'],
      title:    'Checked against the issue itself',
      text:     'A separate agent, which never edits, holds the change up against the issue, point by point, until every point is answered.',
      evidence: [{ icon: ICON.check, label: 'Its verdict, and the rounds', where: WHERE.report }],
      rule:     'One point of the issue left unanswered fails the round. A disagreement after two rounds comes to you.',
      how:      [
        'Four questions, in order: does it answer the issue, is it simpler, is it consistent, does it follow the code\'s own patterns.',
        'It gets the issue\'s text again every round, so it judges the change against what was asked, not against itself.',
        'At most five rounds.',
      ],
    }),
    agent('fix-verify', 'code', {
      skills:   ['my-fix-verify', 'my-fix-verify-tests', 'my-fix-verify-side-effects'],
      title:    'Try to break it',
      text:     'Before anything is committed, the agent looks for a reason to reject its own change.',
      evidence: [
        { icon: ICON.test, label: 'Test coverage of every changed line', where: WHERE.report },
        { icon: ICON.check, label: 'Proof that each test can fail', where: WHERE.report },
        { icon: ICON.sweep, label: 'What was checked beyond the fix', where: WHERE.report },
      ],
      rule:     'It never calls something checked when it only read the code: what it ran and what it read are reported apart.',
      how:      [
        'A script counts every changed line that runs in a test. It passes only at 100%.',
        'Each test is run with the fix taken out, and has to fail.',
        'Then the fix is broken one piece at a time, each condition and each limit. A test that still passes is rewritten.',
        'An end-to-end test follows the same steps as the videos. If it could not run, the report says so.',
        'Then beside the fix: live updates, both themes, forms, odd input, user roles, keyboard and screen reader, and data saved by older versions.',
        'Last, the checks a reviewer would make: what the issue asked for, simpler code, reuse, the design and accessibility.',
      ],
    }),
    agent('fix-demonstrate', 'code', {
      skills:   ['my-fix-demonstrate'],
      title:    'The same steps, fixed',
      text:     'Replays the bug\'s script on the fixed version and records it, so the two videos match step for step.',
      evidence: [{ icon: ICON.video, label: 'A video of the fix', where: WHERE.artifacts }],
      rule:     'Any step that differs from the first video has to be explained.',
      how:      [
        'Same clicks, same order, same waits and the same theme as the first video. Only the ending changes.',
        'It adds a check to the script if it had none: a video that looks the same with or without the fix proves nothing.',
        'It makes sure the fixed version is the one running before it records.',
        'Private IP addresses on screen are blacked out.',
      ],
    }),
    agent('fix-commit', 'code', {
      skills:   ['my-commit-create', 'my-code-comment-refinement'],
      title:    'Commit, and stop',
      text:     'Commits the fix on its own branch, then stops and writes its report.',
      evidence: [
        { icon: ICON.commit, label: 'One commit, ready for you', where: WHERE.change },
        { icon: ICON.report, label: 'The full report', where: WHERE.report },
      ],
      rule:     'It never pushes and never opens the pull request: the repository is public, and a draft is public the moment it exists.',
      how:      [
        'Keeps only the code comments that explain how to use the code.',
        'The report gives the cause and the causes ruled out, what the reviewers pushed back on, the test coverage, the proof each test can fail, what was checked beyond the fix, and anything that could not run.',
      ],
    }),
    yours('fix-read', 'code', 'You read it', 'The card comes back saying the fix is ready. Read the change, watch both videos and read the report. Ask the agent anything in its conversation.'),

    stage('fix', 'draft', 'Draft PR', 3, FIX_STAGES, 'The fix is on GitHub as a draft, for checks to run before anyone is asked to review it.'),
    yours('fix-open', 'draft', 'You press Open draft pull request', 'When you are happy with the fix, and not before.'),
    agent('fix-open-pr', 'draft', {
      skills:   ['my-pr-create', 'my-pr-fill-template', 'my-pr-checklist'],
      title:    'A pull request a reviewer can run',
      text:     'Opens a draft in the repository\'s own template, with both videos, a live preview and the steps to try it.',
      evidence: [
        { icon: ICON.github, label: 'A draft with its Before and After videos', where: WHERE.github },
        { icon: ICON.globe, label: 'A live preview anyone can open', where: 'Linked in the pull request' },
      ],
      rule:     'It never adds a reviewer and never marks the pull request ready: both are yours.',
      how:      [
        'The description stays under 250 words, counted, and says only what a reviewer needs.',
        'It checks how GitHub shows it: the checklist whole and both videos playing.',
        'Each checklist item is done before it is ticked.',
        'Then it watches the checks, runs a known flaky test again at most twice, and works out whether a failure is the fix\'s fault.',
      ],
    }),
    yours('fix-ready', 'draft', 'You mark it ready, and pick a reviewer', 'Mark ready for review takes it out of draft and tells its reviewers.'),

    stage('fix', 'review', 'In review', 4, FIX_STAGES, 'A teammate reviews it. Your list brings the card back if a check fails or someone comments.'),

    stage('fix', 'feedback', 'Feedback', 5, FIX_STAGES, 'A reviewer asked for changes.'),
    yours('fix-address', 'feedback', 'You press Address the feedback', 'Or the Address feedback automation does, when it is on.'),
    agent('fix-feedback', 'feedback', {
      skills:   ['my-pr-address-feedback'],
      title:    'Answer every comment',
      text:     'Each comment is checked against the code: the ones that are right get fixed, and every one gets a drafted reply.',
      evidence: [{ icon: ICON.comment, label: 'A drafted reply to each comment', where: WHERE.replies }],
      rule:     'It drafts and never posts: you send the replies. It never closes a thread; that is the reviewer\'s call.',
      how:      [
        'A change goes through the same tests and checks as the fix did.',
        'The fixes go up as one more commit, and the checks are watched again.',
        'Replies are one or two sentences.',
      ],
    }),

    stage('fix', 'approved', 'Approved', 6, FIX_STAGES, 'The reviewer approved it.'),
    yours('fix-merge', 'approved', 'You merge', 'Merge is yours to press.'),

    stage('fix', 'merged', 'Merged', 7, FIX_STAGES, 'The fix is in, with its videos and tests on record.'),
  ],
};

const REVIEW_STAGES = 6;

const REVIEW = {
  id:    'review',
  tab:   'A review',
  label: 'How a review is made',
  hero:  {
    eyebrow: 'Why you can trust a review',
    title:   'Every comment is proven before you read it',
    lede:    'Separate agents review the pull request, each on one question. A fresh agent then tries to prove each comment, and anything the main branch already had is dropped. Nothing is posted until you say so.',
    stats:   [
      { value: '8', label: 'review passes', detail: 'A first read for bugs, then seven checks' },
      { value: '10 of 13', label: 'comments came with a video or screenshot', detail: 'In the 7 reviews posted this way' },
      { value: '2', label: 'demo videos', detail: 'The bug without the change, then with it' },
      { value: '0', label: 'comments posted without you', detail: 'You mark each one, then submit' },
    ],
  },
  proof: {
    title:   'A real review',
    example: {
      number: 19830,
      repo:   'rancher/dashboard',
      title:  'New UX design of the Import YAML dialog',
      state:  'Merged',
      causeLabel: 'What it caught:',
      cause:      'after a failed import, focus fell to the page so Esc did nothing; screen readers never heard the chosen namespace; and a label had drifted from the design.',
      facts:      [
        { value: '2', label: 'demo videos', detail: 'At the top of the review' },
        { value: '4', label: 'comments' },
        { value: '3', label: 'with a video or screenshot', detail: 'The fourth links to the code' },
      ],
      watch: 'Read the review on GitHub',
    },
    record: {
      intro:  'Since November 2026, 7 reviews on rancher/dashboard have opened with this flow\'s Before and After videos.',
      stats:  [
        { value: '13', label: 'comments', detail: 'Across the 7 reviews' },
        { value: '10', label: 'with a video or screenshot', detail: 'The other 3 point at the code' },
      ],
      link:   '',
      search: '',
      prs:    [19760, 19811, 19830, 19883, 19887, 19892, 19932],
      asOf:   'A snapshot from 3 December 2026',
    },
  },
  evidenceTitle: 'What you get with every review',
  evidence:      [
    {
      id: 'demos', icon: ICON.video, hue: 'red', title: 'Before and after videos', step: 'review-demos', text: 'The bug recorded on the code without the change, then the change working, at the top of the review.',
    },
    {
      id: 'criteria', icon: ICON.list, hue: 'violet', title: 'What it must do, written first', step: 'review-criteria', text: 'A numbered list from the issue and every comment on it, each item quoting the words that ask for it.',
    },
    {
      id: 'passes', icon: ICON.show, hue: 'blue', title: 'Seven checks, one question each', step: 'review-passes', text: 'What it must do, simpler code, side effects, reuse, tests, the design and accessibility, each a fresh agent.',
    },
    {
      id: 'proof', icon: ICON.shot, hue: 'orange', title: 'Each comment proven', step: 'review-verify', text: 'A video, a boxed screenshot or a failing test, ready to watch before anything is posted.',
    },
    {
      id: 'master', icon: ICON.history, hue: 'mauve', title: 'Only what this pull request brought', step: 'review-master', text: 'Problems the main branch already had are taken out, and listed with proof to become issues.',
    },
    {
      id: 'short', icon: ICON.comment, hue: 'gray', title: 'Short, with no fix dictated', step: 'review-polish', text: 'A line or two each: what is wrong and why it matters. How to fix it is the author\'s call.',
    },
  ],
  journeyTitle: 'Every step, stage by stage',
  journey:      [
    stage('review', 'agent', 'Agent review', 1, REVIEW_STAGES, 'Agents review the pull request in a workspace of its own, while you do something else.'),
    yours('review-press', 'agent', 'You press Start the review', 'On the pull request\'s card or page.'),
    agent('review-scope', 'agent', {
      skills:   ['my-pr-full-review'],
      title:    'Size the review to the change',
      text:     'A script reads what changed and decides how much review it needs, before any agent starts.',
      evidence: [{ icon: ICON.report, label: 'The size it chose, and why', where: WHERE.report }],
      rule:     'A pull request it already reviewed, with nothing new since, is not reviewed again.',
      how:      [
        'Only dependency versions changed: it checks that only the named package moved, to a fixed version, with the checks passing.',
        'Only build settings or documentation: one reviewer reads it.',
        'Anything a user can see: every step below.',
      ],
    }),
    agent('review-demos', 'agent', {
      skills:   ['my-pr-demo-issue', 'my-pr-demo-changes'],
      title:    'Record the bug, then the change',
      text:     'One agent records the bug on the code without the change. Another records the change working.',
      evidence: [{ icon: ICON.video, label: 'Before and after videos', where: 'At the top of the review' }],
      rule:     'If the bug does not happen without the change, it says so plainly: the pull request may fix something else.',
      how:      [
        'Both are recorded from scripts, with no searching through menus on camera.',
        'They open the review as Before this change and With this change, the same way every time.',
        'Private IP addresses on screen are blacked out.',
      ],
    }),
    agent('review-criteria', 'agent', {
      skills:   ['my-pr-review-acceptance-criteria'],
      title:    'Write down what it must do',
      text:     'Before anyone judges the pull request, one agent lists what it has to do, from the issue and every comment on it.',
      evidence: [{ icon: ICON.list, label: 'A numbered list of what it must do', where: WHERE.artifacts }],
      rule:     'Every item quotes the words in the issue that ask for it, and has to be something this pull request could fail.',
      how:      [
        'A change the maintainers agreed in the comments wins over the first post.',
        'Questions nobody settled are listed for you, and it takes no side.',
      ],
    }),
    agent('review-passes', 'agent', {
      skills:   ['my-pr-review', 'my-pr-review-acceptance-verify', 'my-pr-review-simplify', 'my-pr-review-side-effects', 'my-pr-review-component-reuse', 'my-pr-review-test-coverage', 'my-pr-review-design-fidelity', 'my-pr-review-a11y'],
      title:    'A read for bugs, then seven checks',
      text:     'A first reviewer reads the change for bugs. Then seven checks, each a fresh agent that has not seen the others\' results, look at one thing each.',
      evidence: [
        { icon: ICON.check, label: 'A verdict on each item of the list', where: WHERE.artifacts },
        { icon: ICON.show, label: 'Accessibility measured in each state', where: WHERE.artifacts },
        { icon: ICON.comment, label: 'Comments waiting for you', where: WHERE.findings },
      ],
      rule:     'No comments about taste: if the only thing wrong is a preference, it says nothing.',
      how:      [
        'What it must do: tries each item in the running build, then by a test, then in the code, and says which it used.',
        'Simpler: writes the simpler version and runs the tests on it before saying so.',
        'Side effects: follows each changed piece to the other places that use it, and opens them.',
        'Reuse: looks for something that already does the job.',
        'Tests: takes the change out in a copy of its own; each test has to fail without it.',
        'Design: measures the build against the design, to within a pixel or two.',
        'Accessibility: measures the WCAG 2.2 AA standard in each state (open, hovered, focused, empty, error), in light and dark.',
      ],
    }),
    agent('review-verify', 'agent', {
      skills:   ['my-pr-comment-verify'],
      title:    'Prove every comment',
      text:     'When every reviewer is done, each comment gets a fresh agent, never the one that wrote it, to prove it.',
      evidence: [{ icon: ICON.shot, label: 'A video or screenshot on each comment it could show', where: WHERE.findings }],
      rule:     'A comment that does not hold up is marked so, then removed. It is never kept quietly.',
      how:      [
        'It uses the least that would convince a sceptic: a video, a screenshot with the spot boxed in red, or a failing test.',
        'A comment it can only back from the code says so, and is worded less surely.',
        'When two reviewers said the same thing, the weaker comment goes first.',
      ],
    }),
    agent('review-polish', 'agent', {
      skills:   ['my-pr-comment-refinement', 'my-pr-comment-final-pass', 'my-pr-comment-remove-suggestions', 'my-pr-comment-condense'],
      title:    'Short, and worth reading',
      text:     'Four passes rewrite what is left. None may change what a comment claims.',
      evidence: [{ icon: ICON.comment, label: 'One or two lines a comment, evidence kept', where: WHERE.findings }],
      rule:     'A rewrite can make a comment shorter, never softer: a bug never becomes a suggestion.',
      how:      [
        'First: what a user sees, why it matters, how to see it. A comment that affects nobody is dropped.',
        'Then down to one to three sentences.',
        'Then every suggested fix is taken out: a comment says what is wrong, and the fix is the author\'s call.',
        'Last, one or two lines, about 230 characters, checked by a script.',
      ],
    }),
    agent('review-master', 'agent', {
      skills:   ['my-pr-comment-preexisting'],
      title:    'Only what this pull request brought',
      text:     'Last, each comment is checked against the main branch: in its code, or on a running copy of it.',
      evidence: [{ icon: ICON.history, label: 'What the main branch already had, with proof', where: WHERE.artifacts }],
      rule:     'A problem is only taken out with proof that the main branch has it, never on a guess.',
      how:      [
        'Each one taken out is written down with its proof, ready to become an issue of its own.',
        'So the author is never asked to fix somebody else\'s bug in a pull request about something else.',
      ],
    }),

    stage('review', 'findings', 'Your pass', 2, REVIEW_STAGES, 'The findings wait for you, each with its evidence.'),
    yours('review-pass', 'findings', 'You go through the findings', 'Watch each one\'s evidence, then mark it good, edit it, discuss it or delete it. Nothing is posted until every finding left is marked good, and then only with the verdict you choose.'),

    stage('review', 'submitted', 'Submitted', 3, REVIEW_STAGES, 'Your review is on GitHub. It is the author\'s turn.'),

    stage('review', 'response', 'Developer responded', 4, REVIEW_STAGES, 'The author pushed changes or replied.'),
    yours('review-look', 'response', 'You press See the new commits', 'When the card comes back to say the author answered.'),
    agent('review-again', 'response', {
      skills:   ['my-pr-review-new-commits'],
      title:    'Check what changed',
      text:     'Each of your comments is marked addressed, answered or not addressed, checked the way it was first shown, and only the new changes are reviewed.',
      evidence: [{ icon: ICON.list, label: 'Where each of your comments stands', where: WHERE.findings }],
      rule:     'A problem in code the new changes did not touch goes in the summary, not a new comment: no moving the goalposts.',
      how:      [
        'It starts from the commit your review was on, so a rebase does not confuse it.',
        'It never submits and never approves.',
      ],
    }),
    yours('review-approve', 'response', 'You approve', 'When you are satisfied, approving is yours.'),

    stage('review', 'approved', 'Approved', 5, REVIEW_STAGES, 'You approved it. It waits to be merged.'),
    stage('review', 'merged', 'Merged', 6, REVIEW_STAGES, 'The pull request is merged.'),
  ],
};

/** The two flows, in the sheet's tab order. */
export const TRUST_FLOWS = [FIX, REVIEW];

/** What the rail's marks mean (UiTimelineKey). */
export const TRUST_KEY = [
  { variant: 'milestone', marker: '2', label: 'A stage, numbered as on the workspace page' },
  { variant: 'step', icon: ICON.agent, label: 'Your agent, following a skill' },
  { variant: 'person', icon: ICON.you, label: 'Yours to do' },
];

/** Every icon the story draws, for the test that holds them to the host's font. */
export function trustIcons() {
  const out = new Set(TRUST_KEY.map((k) => k.icon).filter(Boolean));

  for (const f of TRUST_FLOWS) {
    f.evidence.forEach((e) => out.add(e.icon));
    for (const j of f.journey) {
      if (j.icon) {
        out.add(j.icon);
      }
      (j.evidence || []).forEach((e) => out.add(e.icon));
    }
  }

  return [...out].sort();
}

/** A flow by id; the fix when the id is unknown. */
export function trustFlow(id) {
  return TRUST_FLOWS.find((f) => f.id === id) || FIX;
}

/** Which flow a workspace kind tells: a review workspace the review, everything else the fix. */
export function trustFlowForKind(kind) {
  return kind === 'review' ? 'review' : 'fix';
}

/** The stage row a workspace at `stage` is at (stage-derive's key), or '' for a stage the flow does not have. */
export function trustStepForStage(flowId, stageKey) {
  const row = trustFlow(flowId).journey.find((j) => j.kind === 'milestone' && j.stage === stageKey);

  return row ? row.id : '';
}

/** The stage row a journey item sits under. */
export function trustStageOf(flowId, itemId) {
  const flow = trustFlow(flowId);
  const item = flow.journey.find((j) => j.id === itemId);

  return item ? flow.journey.find((j) => j.kind === 'milestone' && j.stage === item.stage) || null : null;
}

/** Every skill a flow names, once each, in the order the journey names them. */
export function trustSkillNames(flowId) {
  return [...new Set(trustFlow(flowId).journey.flatMap((j) => j.skills || []))];
}

/**
 * What the skills repository says of each skill a flow names: `{ name: { present, description } }`. `answer` is
 * GET /skills' answer, or null while it is being read (every skill then counts as present, with no description,
 * so nothing reads as missing before it is known).
 */
/** The length dev-api cuts a skill's description at (dev-api/server.mjs skillDescription): one that long was cut. */
export const SKILL_DESCRIPTION_MAX = 300;

/**
 * A skill's description as the sheet quotes it: one dev-api cut at its limit ends at its last whole word with "…", not
 * mid-word ("Use when asked to reproduc", the person's How it works on 0.3.87605).
 */
export function skillWords(text) {
  const s = String(text || '').trim();

  if (s.length < SKILL_DESCRIPTION_MAX) {
    return s;
  }
  const cut = s.slice(0, s.lastIndexOf(' ') > 0 ? s.lastIndexOf(' ') : s.length).replace(/[\s,;:(\-–]+$/, '');

  return `${ cut }…`;
}

export function trustSkillsKnown(flowId, answer) {
  const listed = new Map((answer?.skills || []).map((s) => [s?.name, skillWords(s?.description)]));
  const out = {};

  for (const name of trustSkillNames(flowId)) {
    out[name] = answer ? { present: listed.has(name), description: listed.get(name) || '' } : { present: true, description: '' };
  }

  return out;
}

/** The skills of a flow the repository lacks, by name. */
export function trustSkillsMissing(flowId, answer) {
  if (!answer) {
    return [];
  }
  const known = trustSkillsKnown(flowId, answer);

  return Object.keys(known).filter((name) => !known[name].present);
}
