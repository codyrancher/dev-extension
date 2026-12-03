// Why you can trust a fix or a review made here: the story the trust sheet tells (components/trust/TrustSheet.vue).
// Two flows, each told in two layers on one rail: the Workbench's own stages and buttons (milestones and the person's
// steps), and the skills the agent follows between them (numbered steps), each with what it leaves behind and where it
// stops. Every claim is the skills' own: the fix flow is my-issue-fix's phases and the skills it hands to, the review
// flow is my-pr-full-review's. The sheet reads the skills repository in use when it opens and puts each skill's own
// description beside the step, so what this says and what the agents follow can be read side by side; a skill the
// repository does not have is said to be missing rather than described. Pure, for node tests.

/** The categorical hues a tile may take (UiFeature `hue`). */
export const TRUST_HUES = ['violet', 'blue', 'green', 'orange', 'red', 'teal', 'gray', 'mauve'];

/** What a step's evidence is, as an icon. */
const ICON = {
  video:   'icon-play',
  file:    'icon-file',
  report:  'icon-document',
  list:    'icon-list',
  search:  'icon-search',
  code:    'icon-code',
  test:    'icon-flask',
  check:   'icon-checkmark',
  sweep:   'icon-compass',
  github:  'icon-github',
  globe:   'icon-globe',
  commit:  'icon-commit',
  comment: 'icon-comment',
  picture: 'icon-picture',
  history: 'icon-history',
};

const FIX = {
  id:    'fix',
  tab:   'A fix',
  label: 'How a fix is made',
  hero:  {
    eyebrow: 'From issue to pull request',
    title:   'Every fix arrives with its proof',
    lede:    'Your agent proves the bug on a real dashboard before it changes a line, has every change judged by agents that did not write it, and shows its tests fail without the fix. Then it stops and hands the work to you, with nothing on GitHub yet.',
    stats:   [
      { value: '2', label: 'recordings of one walk', detail: 'The bug, then the fix, step for step' },
      { value: '100%', label: 'of the changed lines tested', detail: 'Counted by a script, not estimated' },
      { value: '3', label: 'agents on every change', detail: 'One writes, two review' },
      { value: '0', label: 'pull requests opened for you', detail: 'Opening it is your press' },
    ],
  },
  evidenceTitle: 'What you get with every fix',
  evidence:      [
    {
      id: 'before', icon: ICON.video, hue: 'red', title: 'A video of the bug', step: 'fix-reproduce', text: 'Recorded from a script on a real dashboard, before any code changed.',
    },
    {
      id: 'cause', icon: ICON.search, hue: 'violet', title: 'The cause, and the runners-up', step: 'fix-cause', text: 'At least two causes weighed with evidence for and against, and why the others lost.',
    },
    {
      id: 'reviewed', icon: ICON.code, hue: 'blue', title: 'A change two reviewers passed', step: 'fix-loop', text: 'A UX reviewer and a code reviewer pushed back until neither had anything left.',
    },
    {
      id: 'coverage', icon: ICON.test, hue: 'green', title: 'Tests on every changed line', step: 'fix-verify', text: 'Every statement, function and branch the change touches runs in a unit test, plus an end-to-end test of the path.',
    },
    {
      id: 'mutation', icon: ICON.check, hue: 'orange', title: 'Tests that fail without it', step: 'fix-verify', text: 'The fix taken out and each condition flipped, one at a time: a test that still passes is rewritten.',
    },
    {
      id: 'sweep', icon: ICON.sweep, hue: 'teal', title: 'A sweep past the happy path', step: 'fix-verify', text: 'Other screens, both themes, the keyboard, roles, odd input and live updates, checked beside the fix.',
    },
    {
      id: 'after', icon: ICON.video, hue: 'green', title: 'The same walk, fixed', step: 'fix-demonstrate', text: 'The bug\'s script replayed on the fixed build, so the two videos compare step for step.',
    },
    {
      id: 'pr', icon: ICON.github, hue: 'gray', title: 'A pull request you can run', step: 'fix-open-pr', text: 'The repository\'s template under 250 words, a setup to paste, a live preview, and a checklist done before it is ticked.',
    },
    {
      id: 'report', icon: ICON.report, hue: 'mauve', title: 'An honest report', step: 'fix-commit', text: 'What was run in the browser and what was only read in the code, kept apart, and anything that could not run.',
    },
  ],
  journeyTitle: 'How it is made, step by step',
  journey:      [
    {
      id:    'fix-start',
      kind:  'milestone',
      stage: 'assess',
      icon:  'icon-quick-action',
      meta:  'Workbench · Assess',
      title: 'You press Fix it',
      text:  'On the issue\'s card, or by itself when you are assigned the issue and the Fix issues I\'m assigned automation is on. The issue gets a workspace of its own, issue-N, with a checkout of the repository and a browser, and the fix starts in a conversation named Fix #N. You need not watch: Next up brings it back when the agent needs you or the fix is ready.',
    },
    {
      id:       'fix-assess',
      kind:     'step',
      stage:    'assess',
      skills:   ['my-issue-assess'],
      title:    'Pin down the problem',
      text:     'Reads the whole issue thread, every comment, and writes what should happen against what does, numbered steps to make it happen, and the two or three files most likely at fault.',
      how:      [
        'Checks whether master already fixed it, and stops if so, naming the commit.',
        'Stops when the issue needs a product decision, is a duplicate or asks for a feature, and says which.',
        'Its numbered steps are the walk both videos record.',
      ],
      evidence: [{ icon: ICON.report, label: 'Problem and steps to reproduce', where: 'The report' }],
      gate:     'It stops rather than fix something already fixed, or not yet decided.',
    },
    {
      id:       'fix-reproduce',
      kind:     'step',
      stage:    'assess',
      skills:   ['my-issue-reproduce'],
      title:    'Reproduce it first',
      text:     'Drives the real dashboard until the bug happens every time, writes those steps as a script, and records one clean run.',
      how:      [
        'Explores without recording until the bug triggers reliably. It never records while still exploring.',
        'Resets what the script changed, then records once. A video whose pointer stutters is recorded again.',
        'Keeps the script beside the video, so the fixed build can replay it exactly.',
      ],
      evidence: [{ icon: ICON.video, label: 'Before video and its script', where: 'Artifacts' }],
      gate:     'Nothing is changed until the bug reproduces. If it does not, the agent reports what it ran and what it saw instead, and does not guess.',
    },
    {
      id:       'fix-cause',
      kind:     'step',
      stage:    'assess',
      skills:   ['my-root-cause-analysis'],
      title:    'Find the cause, not the symptom',
      text:     'Follows the wrong value back one step at a time, until it is right on one side and wrong on the other, and weighs at least two possible causes.',
      how:      [
        'Each candidate gets evidence for, evidence against, and a test that could prove it wrong, which is run.',
        'A fix that adds a special case for one screen, resource or role is ruled out, not just ranked lower.',
        'Then it prefers the fix that matches the code around it, then the one that touches least.',
        'The plan names every file to change, and every caller to check again before committing.',
      ],
      evidence: [{ icon: ICON.search, label: 'Causes weighed, and the plan', where: 'The report' }],
      gate:     'No code is changed before two causes have been weighed.',
    },
    {
      id:    'fix-code',
      kind:  'milestone',
      stage: 'code',
      icon:  'icon-code',
      meta:  'Workbench · Code',
      title: 'The work happens on its branch',
      text:  'The stage moves to Code. Nothing leaves the workspace: no push, no pull request. The conversation shows what the agent is doing, and you can answer it, or stop it, at any time.',
    },
    {
      id:       'fix-loop',
      kind:     'step',
      stage:    'code',
      skills:   ['my-issue-fix'],
      title:    'One writes, two review',
      text:     'Each task of the plan gets three agents. The developer is the only one that edits. A UX reviewer and a code reviewer read the same change at the same time, use the dashboard, and send back findings ranked with their reasons.',
      how:      [
        'The UX reviewer asks whether it is the simplest change someone new to the screen would understand, in both themes, by keyboard and screen reader.',
        'The code reviewer asks what it could reuse or delete, and what else calls this code and would break.',
        'The developer answers every finding: fixes it, or says why it is wrong. A finding dropped in silence would end the loop on a false clean.',
        'A reviewer with no findings on its first round has to say what it checked.',
      ],
      evidence: [{ icon: ICON.comment, label: 'What each reviewer pushed back on, and the rounds', where: 'The report' }],
      gate:     'It ends only when both reviewers are clean on a change they have read. A disagreement that lasts three rounds is written down for you.',
    },
    {
      id:       'fix-refine',
      kind:     'step',
      stage:    'code',
      skills:   ['my-code-issue-refinement'],
      title:    'Held against the issue itself',
      text:     'A separate evaluator, given the issue text every round, matches each thing the issue asks for with the part of the change that answers it.',
      how:      [
        'Four questions in order: does it answer the issue, is it simpler, is it consistent, does it follow the repository\'s patterns.',
        'One unanswered point of the issue fails the round on its own.',
        'At most five rounds. A finding that survives two goes to you.',
      ],
      evidence: [{ icon: ICON.check, label: 'The evaluator\'s verdict and rounds', where: 'The report' }],
      gate:     'The evaluator never edits: its worth is that it is not the author.',
    },
    {
      id:       'fix-verify',
      kind:     'step',
      stage:    'code',
      skills:   ['my-fix-verify', 'my-fix-verify-tests', 'my-fix-verify-side-effects'],
      title:    'Try to break it',
      text:     'Before anything is committed, the agent looks for the reason to reject its own change: tests that must fail without the fix, a sweep past the happy path, and the review passes a pull request would get.',
      how:      [
        'Every test is run with the fix taken out, and has to fail for the right reason.',
        'A script counts every statement, function and branch on the changed lines. It passes only at 100%.',
        'Each condition flipped, each boundary moved, each new binding removed, one at a time. A test that still passes is rewritten.',
        'An end-to-end test walks the path of the videos and its build is checked. If it could not run here, the report says so.',
        'Then seven areas beside the fix: live updates and races, styles in both themes, forms, odd data, roles and permissions, keyboard and screen reader, data saved by older versions.',
        'Last, the team\'s review passes: the issue\'s acceptance criteria, simplicity, reuse, the design and accessibility.',
      ],
      evidence: [
        { icon: ICON.test, label: 'Coverage of the changed lines, per file', where: 'The report' },
        { icon: ICON.check, label: 'The mutation log', where: 'The report' },
        { icon: ICON.sweep, label: 'The side-effects sweep', where: 'The report' },
      ],
      gate:     'It never calls something verified that it only reasoned about: what it ran and what it read are reported apart.',
    },
    {
      id:       'fix-demonstrate',
      kind:     'step',
      stage:    'code',
      skills:   ['my-fix-demonstrate'],
      title:    'The same walk, fixed',
      text:     'Replays the reproduction\'s script on the fixed build, with only its ending changed, and records it.',
      how:      [
        'Same selectors, same order, same waits and the same theme as the first video.',
        'It adds an assertion if the script had none: a video that would look the same with or without the fix proves nothing.',
        'It checks the dashboard is serving the fixed branch before recording.',
        'Private IP addresses in the frame are blacked out.',
      ],
      evidence: [{ icon: ICON.video, label: 'After video', where: 'Artifacts' }],
      gate:     'Any step that differs from the first video has to be explained.',
    },
    {
      id:       'fix-commit',
      kind:     'step',
      stage:    'code',
      skills:   ['my-commit-create', 'my-code-comment-refinement'],
      title:    'Commit, and stop',
      text:     'Takes out every comment that does not document a public interface, commits on the branch issue-N with Fixes #N, and reports.',
      how:      [
        'The commit is yours, with no AI attribution on it.',
        'The report gives the cause and the causes ruled out, what the reviewers pushed back on, the coverage, the mutation log, the sweep, and anything that could not run.',
      ],
      evidence: [
        { icon: ICON.commit, label: 'One commit on issue-N', where: 'The change' },
        { icon: ICON.report, label: 'The report', where: 'The conversation' },
      ],
      gate:     'It never pushes and never opens the pull request: the repository is public, and a draft is public the moment it exists.',
    },
    {
      id:    'fix-ready',
      kind:  'person',
      stage: 'code',
      icon:  'icon-user',
      meta:  'Workbench · The fix is ready for you',
      title: 'You read it',
      text:  'Next up brings the card back. Read the change, watch both videos, read the report, and ask the agent for anything in its conversation.',
    },
    {
      id:       'fix-open-pr',
      kind:     'step',
      stage:    'draft',
      skills:   ['my-pr-create', 'my-pr-fill-template', 'my-pr-checklist'],
      meta:     'When you press Open draft pull request',
      title:    'A pull request a reviewer can run',
      text:     'Pushes the branch, uploads both videos, builds a live preview, and opens a draft in the repository\'s own template.',
      how:      [
        'The description stays under 250 words, counted, and holds a setup a reviewer can paste.',
        'It checks how GitHub draws it: one checklist of nine items, and both videos playing.',
        'Each checklist item is done before it is ticked. The reviewer box is always left for you.',
        'Then it watches the checks, runs a known flaky test again at most twice, and works out whether a failure is the change\'s.',
      ],
      evidence: [
        { icon: ICON.github, label: 'A draft with Before and After videos', where: 'Pull request' },
        { icon: ICON.globe, label: 'A live preview', where: 'Pull request' },
      ],
      gate:     'It never adds a reviewer and never marks the pull request ready: both are yours.',
    },
    {
      id:    'fix-review',
      kind:  'person',
      stage: 'review',
      icon:  'icon-user-check',
      meta:  'Workbench · Draft PR, then In review',
      title: 'You mark it ready, and pick a reviewer',
      text:  'Mark ready for review takes it out of draft and notifies its reviewers. Next up brings it back if a check fails or someone comments.',
    },
    {
      id:       'fix-feedback',
      kind:     'step',
      stage:    'feedback',
      skills:   ['my-pr-address-feedback'],
      meta:     'Workbench · Feedback',
      title:    'Answer every comment',
      text:     'When a reviewer asks for changes, press Address the feedback, or the Address feedback automation starts it when it is on. Each comment is a claim to check against the code: the ones with merit are fixed, and every one gets a drafted reply.',
      how:      [
        'Any change to behaviour, tests or styles goes through the same tests and sweep again.',
        'The fixes go up as one follow-up commit, and the checks are watched.',
        'Replies are one or two sentences.',
      ],
      evidence: [{ icon: ICON.comment, label: 'A drafted reply to each comment', where: 'Replies' }],
      gate:     'It drafts and never posts: you send the replies. It never resolves a thread, which is the reviewer\'s call.',
    },
    {
      id:    'fix-merge',
      kind:  'person',
      stage: 'approved',
      icon:  'icon-checkmark',
      meta:  'Workbench · Approved',
      title: 'You merge',
      text:  'Once it is approved, Merge is yours to press.',
    },
  ],
  proof: {
    title:    'Seen on rancher/dashboard',
    example:  {
      number: 19956,
      repo:   'rancher/dashboard',
      title:  'Keep welcome modal dismissed when refreshing immediately after close',
      state:  'Merged',
      cause:  'Saving the preference read it from the server first, and a refresh right after Close cut that read off, so the dismissal was never saved.',
      facts:  [
        { value: '135', label: 'lines changed in the code' },
        { value: '343', label: 'lines of tests', detail: 'Unit and end-to-end' },
        { value: '2', label: 'videos', detail: 'Before, and after: the same walk' },
      ],
    },
    record: {
      asOf:   '2026-12-03',
      since:  '2026-08-06',
      search: 'https://github.com/rancher/dashboard/pulls?q=is%3Apr+%22the+same+walk%22',
      stats:  [
        { value: '73', label: 'pull requests', detail: '72 of them with tests' },
        { value: '62', label: 'merged', detail: '9 still open' },
        { value: '35', label: 'lines changed', detail: 'In the median fix' },
        { value: '134', label: 'lines of tests', detail: 'In the median fix' },
      ],
    },
  },
};

const REVIEW = {
  id:    'review',
  tab:   'A review',
  label: 'How a review is made',
  hero:  {
    eyebrow: 'From pull request to approval',
    title:   'Every comment is proven before you read it',
    lede:    'Separate agents review the pull request, each on one question and none seeing the others\' answers. A fresh agent then tries to prove each comment, and a last one drops whatever master already had. You read what is left, and nothing is posted until you say so.',
    stats:   [
      { value: '2', label: 'demo videos', detail: 'The bug without the change, then with it' },
      { value: '8', label: 'review passes', detail: 'Each one its own agent' },
      { value: '1', label: 'fresh agent per comment', detail: 'To prove it, or correct it' },
      { value: '0', label: 'comments posted for you', detail: 'You mark each one and submit' },
    ],
  },
  evidenceTitle: 'What you get with every review',
  evidence:      [
    {
      id: 'demos', icon: ICON.video, hue: 'red', title: 'Before and after demos', step: 'review-demos', text: 'The bug recorded on code without the change, then the change working, at the top of the review.',
    },
    {
      id: 'criteria', icon: ICON.list, hue: 'violet', title: 'The standard, written first', step: 'review-criteria', text: 'Numbered, testable criteria from the issue and every comment on it, each linked to the words that ask for it.',
    },
    {
      id: 'verdicts', icon: ICON.check, hue: 'green', title: 'A verdict per criterion', step: 'review-passes', text: 'Met, partly met or not met, seen in the running build, a test or the code, and it says which.',
    },
    {
      id: 'tests', icon: ICON.test, hue: 'orange', title: 'Tests proven to fail', step: 'review-passes', text: 'The change reverted in a copy of its own: a test that still passes is reported as a gap.',
    },
    {
      id: 'a11y', icon: 'icon-show', hue: 'teal', title: 'Accessibility, measured', step: 'review-passes', text: 'WCAG 2.2 AA contrast, names, target sizes and focus measured in each state, in both themes.',
    },
    {
      id: 'proof', icon: ICON.picture, hue: 'blue', title: 'Evidence on every comment', step: 'review-verify', text: 'A recording, a screenshot with the spot boxed, or a failing test, playable before anything is posted.',
    },
    {
      id: 'master', icon: ICON.history, hue: 'mauve', title: 'Only what this PR brought', step: 'review-master', text: 'Problems master already had are taken out and listed with their proof, ready to become issues.',
    },
    {
      id: 'short', icon: ICON.comment, hue: 'gray', title: 'Short, with no fix dictated', step: 'review-polish', text: 'A line or two each: what is wrong and why it matters. The fix is the developer\'s call.',
    },
    {
      id: 'again', icon: ICON.commit, hue: 'green', title: 'A second round that checks', step: 'review-again', text: 'After new commits, each earlier comment marked addressed, answered or not, proven the same way.',
    },
  ],
  journeyTitle: 'How it is made, step by step',
  journey:      [
    {
      id:    'review-start',
      kind:  'milestone',
      stage: 'agent',
      icon:  'icon-quick-action',
      meta:  'Workbench · Agent review',
      title: 'You press Start the review',
      text:  'On the pull request\'s card or page. The pull request gets a workspace of its own, pr-N, and the review starts in a conversation named Review #N. Every agent below runs in that workspace.',
    },
    {
      id:       'review-scope',
      kind:     'step',
      stage:    'agent',
      skills:   ['my-pr-full-review'],
      title:    'Size the review to the change',
      text:     'A script reads what changed and decides how much review it needs, before any agent starts.',
      how:      [
        'Pressed again on the same commit, with nothing new said: it stops, and says when the last full review ran.',
        'Only lockfiles and version pins: it checks only the named package moved, past the fixed version, with the checks green.',
        'Only CI or docs: the base review. Anything that changes the user interface: every step below.',
      ],
      evidence: [{ icon: ICON.report, label: 'The scope it chose, and why', where: 'The conversation' }],
      gate:     'A pull request it has already reviewed is not reviewed again for the same result.',
    },
    {
      id:       'review-demos',
      kind:     'step',
      stage:    'agent',
      skills:   ['my-pr-demo-issue', 'my-pr-demo-changes'],
      title:    'Record the bug, then the change',
      text:     'One agent reproduces the issue on code without the change. Another records the change working in the pull request\'s build.',
      how:      [
        'Both are scripted recordings, with no hunting through menus on camera.',
        'They open the review under Before this change and With this change, word for word every time.',
        'Private IP addresses are blacked out, frame by frame.',
      ],
      evidence: [{ icon: ICON.video, label: 'Before and after demos', where: 'Top of the review' }],
      gate:     'If the bug does not happen without the change, it says so plainly: the pull request may fix something other than its issue.',
    },
    {
      id:       'review-criteria',
      kind:     'step',
      stage:    'agent',
      skills:   ['my-pr-review-acceptance-criteria'],
      title:    'Write the standard first',
      text:     'Before anyone grades the pull request, one agent writes what it has to do: numbered, testable criteria from the issue and every comment on it.',
      how:      [
        'Each criterion quotes and links the words in the thread that ask for it.',
        'A change agreed by the maintainers in the comments wins over the opening post.',
        'Questions nobody settled are listed as open, for you. It takes neither side.',
      ],
      evidence: [{ icon: ICON.list, label: 'The acceptance criteria', where: 'Artifacts' }],
      gate:     'No boilerplate: every criterion has to be one this pull request could fail.',
    },
    {
      id:       'review-passes',
      kind:     'step',
      stage:    'agent',
      skills:   ['my-pr-review', 'my-pr-review-acceptance-verify', 'my-pr-review-simplify', 'my-pr-review-side-effects', 'my-pr-review-component-reuse', 'my-pr-review-test-coverage', 'my-pr-review-design-fidelity', 'my-pr-review-a11y'],
      title:    'Seven more passes, apart',
      text:     'The base review reads the diff for bugs. Each pass is a fresh agent on one question that has not seen the other passes\' results, so no judgement leans on another.',
      how:      [
        'Acceptance: checks each criterion in the running build, then by a test, then in the code, and says which it used.',
        'Simpler: writes the simpler version and runs the tests on it before saying so.',
        'Side effects: follows each changed prop, style, string and test id to its other users, and opens them.',
        'Reuse: looks for a component that already does the job.',
        'Tests: reverts the change in a copy of its own. Each test has to fail without it.',
        'Design: measures the build against the Figma frame, to within a pixel or two.',
        'Accessibility: measures WCAG 2.2 AA in each state (open, hovered, focused, empty, error) in light and dark.',
      ],
      evidence: [
        { icon: ICON.check, label: 'A verdict for each criterion', where: 'Artifacts' },
        { icon: 'icon-show', label: 'Accessibility measurements by state', where: 'Artifacts' },
        { icon: ICON.comment, label: 'Pending comments', where: 'Findings' },
      ],
      gate:     'No nits: when the only thing wrong is taste, it says nothing.',
    },
    {
      id:       'review-verify',
      kind:     'step',
      stage:    'agent',
      skills:   ['my-pr-comment-verify'],
      title:    'Prove every comment',
      text:     'When every pass is back, each comment gets a fresh agent, never the one that wrote it, to prove its claim.',
      how:      [
        'The least that would convince a sceptic: a recording, a screenshot with the spot boxed in red, or a failing test.',
        'A claim it can only show by reading the code is said to be that, and worded less surely.',
        'When two passes filed the same point, the weaker one is deleted first.',
      ],
      evidence: [{ icon: ICON.picture, label: 'A recording or screenshot on each comment', where: 'Findings' }],
      gate:     'A claim that does not hold is corrected, "I checked this and it doesn\'t hold", then removed. It is never kept quietly.',
    },
    {
      id:       'review-polish',
      kind:     'step',
      stage:    'agent',
      skills:   ['my-pr-comment-refinement', 'my-pr-comment-final-pass', 'my-pr-comment-remove-suggestions', 'my-pr-comment-condense'],
      title:    'Worth the author\'s time',
      text:     'Four passes rewrite what survived. None of them may change a claim.',
      how:      [
        'Refine: what the user sees, why it matters and how to see it. A comment with no effect on anyone is dropped.',
        'Final pass: one to three sentences. Shorter, never softer.',
        'No fixes: every suggested change is taken out. A comment says what is wrong. How to fix it is the developer\'s call.',
        'Condense: one or two lines, about 230 characters, checked by a script.',
      ],
      evidence: [{ icon: ICON.comment, label: 'One or two lines each, evidence kept', where: 'Findings' }],
      gate:     'A rewrite can never turn a bug into a suggestion.',
    },
    {
      id:       'review-master',
      kind:     'step',
      stage:    'agent',
      skills:   ['my-pr-comment-preexisting'],
      title:    'Only what this pull request brought',
      text:     'Last, each comment is checked against master: in its code, or reproduced on a running build of master.',
      how:      [
        'A problem master already has is taken out of the review, and never on a guess.',
        'Each one taken out is written down with its proof, ready to become an issue of its own.',
      ],
      evidence: [{ icon: ICON.history, label: 'What master already had, with proof', where: 'Artifacts' }],
      gate:     'The author is never asked to fix somebody else\'s bug in a pull request about something else.',
    },
    {
      id:    'review-pass',
      kind:  'person',
      stage: 'findings',
      icon:  'icon-user',
      meta:  'Workbench · Your pass',
      title: 'You go through the findings',
      text:  'Each finding plays its evidence. Mark it good, edit it, discuss it, or delete it. Nothing is posted until every finding left is marked good, and then only with the verdict you choose.',
    },
    {
      id:       'review-again',
      kind:     'step',
      stage:    'response',
      skills:   ['my-pr-review-new-commits'],
      meta:     'Workbench · Developer responded',
      title:    'The second round',
      text:     'When the author pushes or replies, press See the new commits. Each of your comments is marked addressed, answered or not addressed, proven the way the comment was, and only what the new commits changed is reviewed.',
      how:      [
        'It starts from the commit your review was on, so a rebase does not confuse it.',
        'A problem in code the new commits did not touch goes in the summary, not in a new comment: no moving the goalposts.',
      ],
      evidence: [{ icon: ICON.list, label: 'Every comment\'s state, in one summary', where: 'Findings' }],
      gate:     'It never submits and never approves.',
    },
    {
      id:    'review-approve',
      kind:  'person',
      stage: 'approved',
      icon:  'icon-checkmark',
      meta:  'Workbench · Approved',
      title: 'You approve',
      text:  'Approving is yours, when you are satisfied.',
    },
  ],
  proof: null,
};

/** The two flows, in the sheet's tab order. */
export const TRUST_FLOWS = [FIX, REVIEW];

/** Why it holds up: the same six, whichever flow is shown. */
export const TRUST_PRINCIPLES = [
  {
    icon: 'icon-play', hue: 'red', title: 'Proof before change', text: 'Nothing is changed until the bug has happened on a real dashboard, on video.',
  },
  {
    icon: 'icon-user-check', hue: 'blue', title: 'No one grades their own work', text: 'The fix\'s two reviewers, the check against the issue and each comment\'s proof are agents that did not write what they judge.',
  },
  {
    icon: 'icon-flask', hue: 'green', title: 'Tests that can fail', text: 'Every test is run with the fix taken out. One that still passes does not count.',
  },
  {
    icon: 'icon-pause', hue: 'orange', title: 'It stops rather than guesses', text: 'An issue that will not reproduce, needs a product decision or is already fixed ends in a report, not a guess.',
  },
  {
    icon: 'icon-info', hue: 'violet', title: 'It says what it did not check', text: 'What was run and what was only read are reported apart, and a criterion it could not check is never counted as met.',
  },
  {
    icon: 'icon-lock', hue: 'gray', title: 'You hold the keys', text: 'Opening the pull request, sending replies, posting a review and merging are always yours. It never does them on its own.',
  },
];

/** A flow by id; the fix when the id is unknown. */
export function trustFlow(id) {
  return TRUST_FLOWS.find((f) => f.id === id) || FIX;
}

/** Which flow a workspace kind tells: a review workspace the review, everything else the fix. */
export function trustFlowForKind(kind) {
  return kind === 'review' ? 'review' : 'fix';
}

/**
 * The journey item a workspace at `stage` is at: the first whose stage it is. A fix's In review is the person's
 * Mark ready step, Merged is Approved's, a review's Submitted is its Your pass, so every stage lands somewhere.
 */
export function trustStepForStage(flowId, stage) {
  const flow = trustFlow(flowId);
  const alias = {
    merged: 'approved', submitted: 'findings', draft: flowId === 'fix' ? 'draft' : stage,
  }[stage] || stage;
  const item = flow.journey.find((j) => j.stage === alias);

  return item ? item.id : '';
}

/** Every skill a flow names, once each, in the order the journey names them. */
export function trustSkillNames(flowId) {
  return [...new Set(trustFlow(flowId).journey.flatMap((j) => j.skills || []))];
}

/**
 * The step numbers: the skills' steps counted in order, milestones and the person's steps left out (they are the
 * Workbench's, drawn with a mark of their own).
 */
export function trustNumbers(flowId) {
  const numbers = {};
  let n = 0;

  for (const j of trustFlow(flowId).journey) {
    if (j.kind === 'step') {
      n += 1;
      numbers[j.id] = n;
    }
  }

  return numbers;
}

/**
 * What the skills repository says of each skill a flow names: `{ name: { present, description } }`. `answer` is
 * GET /skills' answer, or null while it is being read (every skill then counts as present, with no description,
 * so nothing reads as missing before it is known).
 */
export function trustSkillsKnown(flowId, answer) {
  const listed = new Map((answer?.skills || []).map((s) => [s?.name, s?.description || '']));
  const out = {};

  for (const name of trustSkillNames(flowId)) {
    out[name] = answer ? { present: listed.has(name), description: listed.get(name) || '' } : { present: true, description: '' };
  }

  return out;
}

/** How many of a flow's skills the repository lacks, by name. */
export function trustSkillsMissing(flowId, answer) {
  if (!answer) {
    return [];
  }
  const known = trustSkillsKnown(flowId, answer);

  return Object.keys(known).filter((name) => !known[name].present);
}
