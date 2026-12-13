// How much of dev-api's shipped bundle the changes after live dev's Phase 5b added, by the pieces they added whole:
//
//   - the developer's feedback stage (stage-derive.mjs): what is waiting on a pull request's author - review threads
//     whose last word is a reviewer's, a change request still standing, a remark on the conversation tab not answered
//     - where a push used to answer all of them. `OPINIONS` to the end of `feedbackLabel`;
//   - live dev always on (the owner's word, 2026-11-16): the keeper that holds the build running on lte-live
//     (server.mjs, `liveAlwaysHeld` to the end of `liveAlwaysSoon`) and its rules (live-slot.mjs, `LIVE_SLOT_WORKSPACE`
//     to `LIVE_SLOT_ALWAYS_ON`, and `liveSlotAlwaysStep`);
//   - the VPN's secret store read (2026-11-17): a store that could not be read is no longer four missing keys, so the
//     login prompt keeps its code field. `vpnMissing`;
//   - tables in Strata notes (2026-11-18), as GFM both ways (strata-markdown.mjs): `strataRows` to the end of
//     `strataTable`, and `STRATA_TABLE_RULE` to the end of `strataTableHtml`;
//   - `workspace.cost-update`, a workspace's chat cost as an automation event (2026-11-18): the module
//     (workspace-cost-events.mjs, `WORKSPACE_COST_EVENT` to the end of `workspaceCostEvents`), the role it names
//     (workspace-roles.mjs, `ROLES` to the end of `roleOf`, which dev-api had not carried), and the Lease holder's
//     tick (server.mjs, `WORKSPACE_COST_TICK_MS` to the end of `workspaceCostTick`); and the Strata row an
//     automation writes from it (strata-table-row.mjs, `strataTableRowKey` to the end of `strataTableRow`, and
//     server.mjs's `strataPutTableRow`);
//   - every event name dev-api has recorded offered beside its registry's, so the automation editor's Events
//     dropdown lists whatever is captured (2026-11-18): `automationEventNames` (automation-event-names.mjs);
//   - the shared browser's GitHub sign-in asked for, as the VPN's login is (2026-11-19): server.mjs's
//     `GITHUB_SIGNIN_DOC` to the end of `browserContextsSweep`, which since the same day also holds the sign-in made
//     from the prompt (`githubLogin`) and a browser context per workspace (`BROWSER_CONTEXTS_DOC` on);
//   - the lab before an agent tries it (2026-11-20): lab-status.mjs, `labPageId` to the end of `labTarget`, and
//     server.mjs's `labPage` (`labPages` until multi-user P2.12 held it per person) to the end of `labStatus`;
//   - the comment-style profile (2026-11-20): comment-style.mjs, `COMMENT_STYLE_DEFAULT` to the end of
//     `commentStyleProblems`, and server.mjs's `COMMENT_STYLE_DOC` to the end of `commentStyleSave`;
//   - the PR context's fields and since (2026-11-20): `PR_CONTEXT_FIELDS` to the end of `prContext`;
//   - a PR's CI as a verdict and the known flakes' registry (2026-11-20): ci-flakes.mjs, `CI_FLAKES_SEED` to the end of
//     `ciVerdictOf`, and server.mjs's `CI_FLAKES_DOC` to the end of `ciRerun`;
//   - whether another review has anything to read (2026-11-20): review-scope.mjs, `reviewScopeAt` to the end of
//     `reviewScopeOf`;
//   - the drafted replies sent together as one review (2026-11-19): server.mjs's `REPLY_THREADS_QUERY` to the end of
//     `replyDraftsRerequest`;
//   - the sign-in's driver (github-login.mjs: `GITHUB_LOGIN_TTL_MS` to the end of `githubLoginDriver`) and the
//     contexts' pure half (browser-contexts.mjs: `BROWSER_CONTEXT_IDLE_MS` to the end of `browserContextsSweepPlan`).
//   - an Antigravity conversation's last word and open question in the listing (2026-11-26): agy-listing.mjs,
//     `agyPendingQuestion` to the end of `agyListingDetail`.
//   - token intake, one at a time (P3 of the onboarding program, 2026-11-28): whose store a page's request is answered
//     from (server.mjs's `secretOwnerOf`, and secret-stores.mjs, `SECRET_STORE_OWNER_MAX` to the end of
//     `secretOwnerForPerson`), the shared browser's sign-out (`githubBrowserSignOut`), and whose Rancher token a
//     workspace may run on (workspace-token-owner.mjs, `wsTokenOwnerSources` to the end of `wsTokenOwnerMap`).
//   - no one's data in the code (P1 of the onboarding program, 2026-11-28): the cluster's settings (dev-settings.mjs,
//     `DEV_SETTINGS_NAMESPACE` to the end of `devSettingsReader`), a Rancher tool's own admin password
//     (tool-password.mjs, `TOOL_PASSWORD_SECRET` to the end of `toolPasswordOf`), and the person's VPN profile
//     (vpn-pod.mjs, `vpnRemotes` to the end of `vpnProbe`).
//   - GET /system/health, the status chip's source (the onboarding work, 2026-11-26): system-health.mjs,
//     `SYSTEM_HEALTH_HOLD_MS` to the end of `systemHealthOf`; the readiness rules it shares with the page,
//     service-readiness.mjs, `SERVICE_READINESS_BROKEN` to the end of `serviceReadinessApiService`; and server.mjs's
//     reader, `aggHere` to the end of `readSystemHealth`; and the asks a page prompts for at first use,
//     credential-asks.mjs, `CREDENTIAL_ASK_SERVICES` to the end of `credentialAskList`, with server.mjs's
//     `credentialAskNote`.
//   - updates on a Rancher with no release runner (P5 of the onboarding program, 2026-11-28): the same checks and
//     rollback driven by an administrator's press, kept in dev-release (release-track.mjs, `RELEASE_TRACK_VERIFY` to the
//     end of `releaseTrackActive`, and server.mjs's `releaseTrackHeld` to the end of `releaseTrackLook`), and the
//     runner's chart address read from the in-cluster repository's Service rather than assumed
//     (release-runner.mjs's `releaseRunnerRepoUrlOf`, server.mjs's `releaseRunnerRepoUrlLook`).
//   - GET /releases, the Releases page's sources in one answer (2026-12-04): the questions it asks GitHub and how it
//     trims the answers (releases-read.mjs, `RELEASES_TTL_MS` to the end of `releasesLookup`), the route, the dates
//     memory and the image reads (server.mjs, `releasesHeld` to the end of `releasesImages`), and the staging chart
//     index's newest build per line and an image's build date (rancher-images.mjs, `stagingHeads` and `imageCreated`,
//     review round 1). Its rules are the page's, so they are not here.
//   - Start doc's `doc` message (2026-12-04): which docs repository holds which project's docs and the words a docs
//     conversation opens with (docs-work.mjs, `DOCS_WORK_REPOS` to the end of `docsWorkspaceOf`).
//   - a pane start the agent pod refuses while it still installs Claude Code, answered 503 (lap 6 of the fresh-install
//     test, T1, 2026-12-06): server.mjs's `paneStartStatus`.
//   - a workspace's start (designs/workspace-start, 2026-12-09): the reading and verdict shared with the page
//     (workspace-start.mjs, `START_STEPS` to the end of `startDecide`), and server.mjs's record, reads, route answer and
//     one restart (`WS_START_TICK_MS` to the end of `wsStartRestart`). The idle stop it replaced was step 11's.
//
// The earlier steps' and phases' tests pin the size dev-api shipped at (tests/b4b-share.mjs says why); this measures
// its own out as they did, so those pins keep saying what they were written to say. What these changed inside code that
// was already there is AFTER_P5B_SCATTERED. Not a test file itself.
//
// Multi-user's phases 1 to 3 keep their sizes per step (multiuser-p1-share.mjs, multiuser-p2-share.mjs,
// multiuser-p3-share.mjs) and each sum below adds them, so those steps never edit this file.
import { MU_P1 } from './multiuser-p1-share.mjs';
import { MU_P2 } from './multiuser-p2-share.mjs';
import { MU_P3 } from './multiuser-p3-share.mjs';
import { MU_P4 } from './multiuser-p4-share.mjs';
import { MU_P5 } from './multiuser-p5-share.mjs';
import { MU_P6 } from './multiuser-p6-share.mjs';
import { LH_P2 } from './live-hooks-p2-share.mjs';
import { LH_P3 } from './live-hooks-p3-share.mjs';
import { LH_P4 } from './live-hooks-p4-share.mjs';
import { LH_P5 } from './live-hooks-p5-share.mjs';

/**
 * The bytes changed inside code that was already there: fixWork's feedback branch and stageInputs (-68, the rule it
 * replaced was longer), and the tool routes' refusal, the sweep's exemption, the clock and the /live text, less the
 * start refusal they replaced: 767 against 0.3.814 (`cbe338eb`) when built. Then the VPN's status and login telling an
 * unread secret store from a missing key, and the pod's own note while it answers: 983 in all. Then each conversation's
 * cost on its row (agents-listing.mjs, 305) and in the two routes' descriptions (server.mjs, 270): 1,558 in all. Then a
 * Strata note's tables where the converter already was (strata-markdown.mjs: the block, the line walk into rows and
 * cells, the Markdown reader's branch), whose new functions are a whole piece below: 773, so 2,331 in all. Then the
 * cost event and the table row where server.mjs already was - their imports, the route's line and its OpenAPI entry,
 * the event's name in the events answer, the timer - with the two helpers strata-markdown.mjs now exports: 1,402, so
 * 3,733 in all. Then the GitHub upload telling a signed-out browser from its page at once (uploadToGithub, 505) and
 * the release runner keeping a release in hand's state with a ship waiting behind it (RELEASE_RUNNER_IN_HAND, 153):
 * 658, so 4,391 in all. Then the events answer's `names` through automationEventNames, its import and the route's
 * description saying so: 131, so 4,522 in all. Then the e2e runner (2026-11-18): its App and kind in the tool tables,
 * and toolState's answer for a tool that serves nothing - how to exec into it rather than an address: 717, so 5,239 in
 * all. Then the tool routes taking a kind with a digit (15), and a pull request's reviews among the reads a page may
 * have made live, for an approval's words (68): 5,322 in all. Then the open discussions as a preference
 * (prefs-patch.mjs's `discussions` field, 22): 5,344 in all. Then the GitHub sign-in's three routes, their
 * OpenAPI entries, its watch's floor and the upload's two asks (1,758): 7,102 in all. Then the sign-in from the prompt and
 * the browser contexts: their seven routes, OpenAPI entries, the contexts' watch floor, the sweep's timer and the
 * cookie check taking GitHub's `logged_in` first (3,598):
 * 10,700 in all. Then the drafted replies marked good and sent together: the send's route and OpenAPI entry, and the
 * draft's PUT taking a status and making an agent's rewording unjudged (1,409): 12,109 in all. Then the review buttons'
 * question, review-scope: its import, route and OpenAPI entry (927): 13,036 in all. Then the CI verdict, its rerun and
 * the flakes' registry: their import, six routes and five OpenAPI entries (3,209): 16,245. Then the PR context's
 * `fields` and `since`, an agent's own browser context, and the comment-style profile: their imports, routes and OpenAPI
 * entries (3,088): 19,333. Then GET /lab: its import, route and OpenAPI entry (672): 20,005. Then rancher-master's
 * pick address in its answer (64): 20,069. Then In review taking its tone from CI, in fixWork, and a failed CI ranked
 * with an agent's question in attentionRank (312): 20,381. Then what a conversation's CLI starts with, outside its two
 * whole pieces: POST /conversations and a workspace message taking model, effort and mode, newConversation keeping
 * them beside it, its OpenAPI lines and the routes, agents-api's `models` read, and a reused id's live pane kept in
 * factsOfGeneration (3,392): 23,773. Then each pane's CLI in the document's rows, and a new conversation's in the
 * workspace answer, so a chat is drawn as the CLI its pane runs (454): 24,227 in all. Then the fast release build,
 * live backend status in liveSlotBuild and test receipt on POST /live/shipped (2026-11-20, 1,920): 26,147 in all.
 * Then detailOf handing an Antigravity transcript to agyListingDetail (2026-11-26, 147): 26,294 in all.
 * Then which hook firings ask the person (agent-activity.mjs's hookAsks: the Notification types that ask, a
 * PermissionRequest, an Elicitation) where the listing, the fold and hookGap counted every Notification but an idle
 * one, StopFailure counted as a turn's stop, and the keys route passing `literal` on to agents-api (2026-11-26,
 * 1,088): 27,382 in all. Then agy's hook events in activityBucket's switch (TurnStart, PreInvocation and
 * PostInvocation as working, AgyWaiting as input; 2026-11-26, 138): 27,520 in all. Then the onboarding work
 * (2026-11-26), measured against the share as it stood with this checkout's other work beside it: /system/health's
 * import, route, OpenAPI entry, hub floor and held reader, each workspace's `owner` in GET /workspaces, and
 * prefs-patch.mjs's `setupLater` and `home` fields (1,659): 29,179 in all. Then the integrations asked for at first
 * use: GET and POST /secrets/asks and their OpenAPI entry, the hub floor, and confluenceCall noting a missing token
 * (1,886): 31,065 in all. Then Next up (2026-11-27): the queue rows' `mergeState`, and the interrupt-duty pref,
 * prefs-patch.mjs's `interruptDuty` field with PREFS_PATCH_CHOICES and its check (319): about 31,750 in all. Then the
 * person's own review read from the PR's reviews (rancher/security-ui-exts#867, 2026-11-27): the reviews in
 * MY_WORK_PR_FIELDS, `myReviewState` on the show and the row, the show's version and myWorkMyReview's note, outside
 * its whole piece (about 790): about 32,540 in all. Then the poll reading a batch GitHub could not answer again in
 * sevens, outside myWorkNodesRead's whole piece: its import, the loop's call and `unread`, and the queue row's
 * `fresh` (2026-11-28, about 650): about 33,190 in all. Then P1's settings where code already was: the readers in the
 * live slot, the release runner, the skills, Jira's team field, triage owner and queue, the VPN's server and probe, the
 * fork with no login, the tool password's read in podTool and its make in renderTool, and the settings' clock (2,537):
 * about 35,730 in all. Then onboarding P3 where code already was: the credential check's and the sign-out's routes and
 * OpenAPI entries, githubOwner, a new workspace's owner and the VPN login by secretOwnerOf, the checkout's author from
 * the workspace's own person, the profile and repository among a page's live reads, the services' version 6 and the
 * reworded VPN and browser sentences (about 2,000): about 37,700 in all. Then Next up's work of 2026-12-01 where
 * code already was - the milestones read with the pull requests, a Related Issue's milestone, every board's status, a
 * search GitHub did not answer keeping its set - and a workspace made on a branch for the person's own pull request
 * (setupRequest's `branch`, its annotations, the checkout of it; about 1,900): about 39,000 in all. Then the board
 * status of each pull request's issue (myWorkIssueBoards, and myWorkBoardOf that the boards read shares, each board's
 * color and link), Longhorn's "Issue" heading read as a related issue, and an issue's labels' colors (about 1,700):
 * about 40,700 in all. Then the upstream's 0.3.877 to 0.3.879, merged into this fork (2026-12-01): their
 * own growth where code already was, on top of this fork's (about 3,700): about 44,400 in all. Then the Workbench's work
 * of the rest of 2026-12-01 where code already was - the pull requests that close an issue (`closingPrs`), a pull
 * request's labels and its issue's, the project view route and its OpenAPI entry, an issue's timeline PRs kept only by
 * Fixes and Related Issue and whose they are (about 900 by Phase 3's and 5b's measures, about 4,700 by Phase 5c's,
 * which counts the growth inside Phase 5a's and 5b's own pieces as well - the queue's reads among them): about 49,400 in
 * all by the strictest. Then the Assistant's feed (2026-12-02, its spec's step 2a): assistant-messages.mjs, its document
 * and the hooks where events are recorded and runs move, GET /assistant, its watch and its OpenAPI entry (about 9,000):
 * about 58,500 in all by the strictest. Then its suggested work (step 2b): an ask's picks posted by its agent (POST
 * /assistant/messages, suggestionMessage) and the daily limit on asks where conversations are made (assistantCapVerdict,
 * its ledger; about 4,900): about 63,400 in all by the strictest. Then snooze with a reason (2026-12-02): its two
 * preference fields in the patch table and the queue's latest comment by someone else on a pull request and an issue
 * (about 600): about 64,500 in all by the strictest. Then that comment's words in one line (myWorkExcerpt, `heardText`;
 * about 700): about 65,200 in all by the strictest. Then the Releases page's route where code already was: its line in
 * the route table and its OpenAPI entry (about 1,000; its two whole pieces are counted above): about 66,200 in all by
 * the strictest. Then Start doc's `doc` message where code already was: its branch in templatePrompt, its name among
 * the templates and in the OpenAPI entry, and the issue board left alone for it (about 800; docs-work.mjs is counted
 * above): about 67,000 in all by the strictest. Then the upstream's 0.3.885 and 0.3.886, merged in (2026-12-05):
 * their own growth where code already was (about 900): about 67,900 in all by the strictest. Then lap 6's T1
 * (2026-12-06) where code already was: GET /system/agent-tools, its OpenAPI entry, the start's 503 in its own, and the
 * three pane starts answering by paneStartStatus (about 1,450): about 69,350 in all by the strictest. Then the release
 * Job's node_modules cache made whole before it is read (2026-12-07, the runner's install lines: a copy where hard links
 * fail, a marker, a rename; about 340), which the allowance's last 190 did not cover. Then a workspace's start
 * (2026-12-09) where code already was: GET /workspaces/<name>/start's route and OpenAPI entry, the running route taking
 * `manual` and its summary, the start tick's timer in place of the idle stop's (1,186). Held a little above. Then
 * multi-user's phase 1, step by step (MU_P1.devApi), its phase 2 (MU_P2.devApi) and its phase 3 (MU_P3.devApi).
 */
export const AFTER_P5B_SCATTERED = 71_900 + MU_P1.devApi + MU_P2.devApi + MU_P3.devApi + MU_P4.devApi + MU_P5.devApi + MU_P6.devApi + LH_P2.devApi + LH_P3.devApi + LH_P4.devApi + LH_P5.devApi;

/**
 * What ui-aggregator-api grew by, as the PUT carries it: a secret store is its person's by `local://<user>` too, since
 * Rancher forwards only the principals of the provider the session was made with (kube-writes.mjs). 44 bytes. Then
 * the page's "not now" on the GitHub sign-in prompt in its allowlist (`POST /github/signin/dismiss`), 31: 75. Then that
 * entry widened to the sign-in made from the prompt (`(dismiss|login|otp|cancel)`) and closing a workspace's browser
 * context or a tab from Tools (`DELETE /browser/(contexts|tabs)/:id`), 58: 133. Then the drafted replies sent together
 * (`reply-drafts/send` among a pull request's POSTs), 18: 151. Then CI's rerun by dev-api (`ci/rerun` beside it), an
 * agent's own browser context closed from Tools (`(/:id)?`) and the comment-style profile saved from Settings
 * (`PUT /comment-style`), 38: 189. Then Settings' CLI defaults saved beside it (`PUT /(comment-style|agent-defaults)`),
 * 17: 206. Then onboarding P3's two page writes, the shared browser's sign-out (`|signout`) and a credential checked
 * from the cluster before it is saved (`POST /connections/check`), 35: 241. Then onboarding P2's API group, chosen at
 * setup: the first and the neutral group, and the process taking its group from its Deployment's env (names.mjs),
 * 306: 547. Then the Focus document's `PUT /focus` taken out of the allowlist with the Focus page, -14: 533. Then the
 * action buttons' one document, saved from Edit actions (`|actions` beside a prompt's route, 2026-12-01), 10: 543.
 * Then a conversation tab's Stop the agent and Close, which rest it (`rest|` among a conversation's POSTs, W6,
 * 2026-12-01), 5: 548. Then multi-user's phase 1, step by step (MU_P1.aggregator), its phase 2 (MU_P2.aggregator) and
 * its phase 3 (MU_P3.aggregator, which P3.5 took below zero by deleting the secret store's writer).
 * The pins that hold it as step 14 left it subtract this.
 */
export const AFTER_P5B_AGGREGATOR = 548 + MU_P1.aggregator + MU_P2.aggregator + MU_P3.aggregator + MU_P4.aggregator + MU_P5.aggregator + MU_P6.aggregator + LH_P2.aggregator + LH_P3.aggregator + LH_P4.aggregator + LH_P5.aggregator;

/** The bytes of `src` from `from` to the end of the function that starts at `last`, which must come after it. */
function afterP5bPiece(src, from, last) {
  const at = src.indexOf(from);
  const head = at < 0 ? -1 : src.indexOf(last, at);
  const end = head < 0 ? -1 : src.indexOf('\n}\n', head);

  if (at < 0 || end < 0) {
    throw new Error(`the piece from ${ from } is not where it was`);
  }

  return end + 3 - at;
}

/** The bytes of `src` (dev-api's shipped bundle) that the whole pieces are. */
export function afterP5bShare(src) {
  const constants = src.indexOf('const LIVE_SLOT_WORKSPACE = ');
  const constantsEnd = constants < 0 ? -1 : src.indexOf('\n', src.indexOf('const LIVE_SLOT_ALWAYS_ON = ', constants));

  if (constants < 0 || constantsEnd < 0) {
    throw new Error('the always-on constants are not where they were');
  }

  return afterP5bPiece(src, 'const OPINIONS = ', 'function feedbackLabel(')
    + afterP5bPiece(src, 'const liveAlwaysHeld = ', 'function liveAlwaysSoon(')
    + (constantsEnd + 1 - constants)
    + afterP5bPiece(src, 'function liveSlotAlwaysStep(', 'function liveSlotAlwaysStep(')
    + afterP5bPiece(src, 'function vpnMissing(', 'function vpnMissing(')
    + afterP5bPiece(src, 'function strataRows(', 'function strataTable(')
    + afterP5bPiece(src, 'const STRATA_TABLE_RULE = ', 'function strataTableHtml(')
    + afterP5bPiece(src, 'const WORKSPACE_COST_EVENT = ', 'function workspaceCostEvents(')
    + afterP5bPiece(src, 'const ROLES = ', 'function roleOf(')
    + afterP5bPiece(src, 'const WORKSPACE_COST_TICK_MS = ', 'async function workspaceCostTick(')
    + afterP5bPiece(src, 'const strataTableRowKey = ', 'function strataTableRow(')
    + afterP5bPiece(src, 'function strataPutTableRow(', 'function strataPutTableRow(')
    + afterP5bPiece(src, 'function automationEventNames(', 'function automationEventNames(')
    + afterP5bPiece(src, 'const GITHUB_SIGNIN_ASK_MS = ', 'async function browserContextsSweep(')
    + afterP5bPiece(src, 'const REPLY_THREADS_QUERY = ', 'async function replyDraftsRerequest(')
    + afterP5bPiece(src, 'const reviewScopeAt = ', 'function reviewScopeOf(')
    + afterP5bPiece(src, 'const CI_FLAKES_SEED = ', 'function ciVerdictOf(')
    + afterP5bPiece(src, 'const CI_FLAKES_DOC = ', 'async function ciRerun(')
    + afterP5bPiece(src, 'const COMMENT_STYLE_DEFAULT = ', 'function commentStyleProblems(')
    + afterP5bPiece(src, 'const COMMENT_STYLE_DOC = ', 'async function commentStyleSave(')
    + afterP5bPiece(src, 'const PR_CONTEXT_FIELDS = ', 'async function prContext(')
    + afterP5bPiece(src, 'function labPageId(', 'function labTarget(')
    + afterP5bPiece(src, 'const labPage = ', 'async function labStatus(')
    + afterP5bPiece(src, 'const BROWSER_CONTEXT_IDLE_MS = ', 'function browserContextsSweepPlan(')
    + afterP5bPiece(src, 'const GITHUB_LOGIN_TTL_MS = ', 'function githubLoginDriver(')
    + afterP5bPiece(src, 'const LAUNCH_CLIS = ', 'function launchModels(')
    + afterP5bPiece(src, 'const AGENT_DEFAULTS_DOC = ', 'async function launchOfAsk(')
    + afterP5bPiece(src, 'const AUTOMATION_REPO_OMIT = ', 'async function automationRepoCommit(')
    + afterP5bPiece(src, "let lastSyncedAutomationsSha = '';", 'async function syncAutomationsFromRepo(')
    + afterP5bPiece(src, 'function agyPendingQuestion(', 'function agyListingDetail(')
    + afterP5bPiece(src, 'const SYSTEM_HEALTH_HOLD_MS = ', 'function systemHealthOf(')
    + afterP5bPiece(src, 'const SERVICE_READINESS_BROKEN = ', 'function serviceReadinessApiService(')
    + afterP5bPiece(src, 'const aggHere = ', 'async function readSystemHealth(')
    + afterP5bPiece(src, 'const CREDENTIAL_ASK_SERVICES = ', 'function credentialAskList(')
    + afterP5bPiece(src, 'function credentialAskNote(', 'function credentialAskNote(')
    + afterP5bPiece(src, 'function myWorkMyReview(', 'function myWorkMyReview(')
    + afterP5bPiece(src, 'const MY_WORK_NODES_RETRY = ', 'async function myWorkNodesRead(')
    + afterP5bPiece(src, 'const DEV_SETTINGS_NAMESPACE = ', 'function devSettingsReader(')
    + afterP5bPiece(src, 'const TOOL_PASSWORD_SECRET = ', 'function toolPasswordOf(')
    + afterP5bPiece(src, 'function vpnRemotes(', 'function vpnProbe(')
    + afterP5bPiece(src, 'async function secretOwnerOf(', 'async function secretOwnerOf(')
    + afterP5bPiece(src, 'async function githubBrowserSignOut(', 'async function githubBrowserSignOut(')
    + afterP5bPiece(src, 'const SECRET_STORE_OWNER_MAX = ', 'function secretOwnerForPerson(')
    + afterP5bPiece(src, 'function wsTokenOwnerSources(', 'function wsTokenOwnerMap(')
    + afterP5bPiece(src, 'const RELEASE_TRACK_VERIFY = ', 'function releaseTrackActive(')
    + afterP5bPiece(src, 'const releaseTrackHeld = ', 'async function releaseTrackLook(')
    + afterP5bPiece(src, 'function releaseRunnerRepoUrlOf(', 'function releaseRunnerRepoUrlOf(')
    + afterP5bPiece(src, 'async function releaseRunnerRepoUrlLook(', 'async function releaseRunnerRepoUrlLook(')
    + afterP5bPiece(src, 'const RELEASES_TTL_MS = ', 'async function releasesLookup(')
    + afterP5bPiece(src, 'const releasesHeld = ', 'async function releasesImages(')
    + afterP5bPiece(src, 'function stagingHeads(', 'function stagingHeads(')
    + afterP5bPiece(src, 'async function imageCreated(', 'async function imageCreated(')
    + afterP5bPiece(src, 'const DOCS_WORK_REPOS = ', 'function docsWorkspaceOf(')
    + afterP5bPiece(src, 'function paneStartStatus(', 'function paneStartStatus(')
    // The question a conversation waits on, from its hook state, since Claude Code 2.1.339 writes it to the
    // transcript only with its answer (2026-12-09); detailOf's two returns calling it are in AFTER_P5B_SCATTERED's slack.
    + afterP5bPiece(src, 'function hookAsk(', 'function hookAsk(')
    // A workspace's start (designs/workspace-start, 2026-12-09): the reading and verdict it shares with the page
    // (workspace-start.mjs), and the record, the reads, GET /workspaces/<name>/start and the one restart (server.mjs).
    + afterP5bPiece(src, 'const START_STEPS = ', 'function startDecide(')
    + afterP5bPiece(src, 'const WS_START_TICK_MS = ', 'async function wsStartRestart(');
}


// external-services-api grew too: the store reads each open pull request's review threads with its comments. Its whole
// piece is `GH_THREADS_QUERY` to the end of `threadsFrom` (github-store.mjs); what it changed inside code that was
// already there - the read in readPullItem, a review's `said`, the threads on the assembled pull request, the reviews'
// shape and the import - is AFTER_P5B_EXT_SCATTERED. The pins that hold it as B4c left it subtract both.

/**
 * The bytes the threads read changed inside external-services-api's existing code: 657 when it was built. Then P1's
 * Jira and Confluence addresses read from the cluster's settings rather than written in (875): 1,532. Then onboarding
 * P3's credential check where code already was - its route, the handler's argument, the server's wiring and import,
 * its OpenAPI entry and version 6, the fork among the page's GitHub writes, and the two no-token sentences (about
 * 750): about 2,280. Then a GitHub token not in the held LIST of stores looked for in a new one, so the reads right
 * after Connect GitHub are made with it (2026-12-01b, N1 and N7: 148): about 2,430. Then Next up's milestone on a
 * Dependabot bump (2026-12-01): the query's `milestone` and the three flat fields it is carried in, 184: about 2,610.
 * Then the check counting only a 401 or 403 as refused, its unreachable answers carrying the provider's status and its
 * OpenAPI words saying so (2026-12-03: 110, merged into the Workbench beside the milestone): about 2,720. Held a little
 * above. Then multi-user's phase 1, step by step (MU_P1.extApi), its phase 2 (MU_P2.extApi) and its phase 3 (MU_P3.extApi).
 */
export const AFTER_P5B_EXT_SCATTERED = 2_750 + MU_P1.extApi + MU_P2.extApi + MU_P3.extApi + MU_P4.extApi + MU_P5.extApi + MU_P6.extApi + LH_P2.extApi + LH_P3.extApi + LH_P4.extApi + LH_P5.extApi;

/** The bytes of `src` (external-services-api's shipped server) that the threads read's and P1's settings' whole pieces are. */
export function afterP5bExtShare(src) {
  return afterP5bPiece(src, 'const GH_THREADS_QUERY = ', 'function threadsFrom(')
    + afterP5bPiece(src, 'const DEV_SETTINGS_NAMESPACE = ', 'function devSettingsReader(')
    + afterP5bPiece(src, 'const CONNECTION_CHECK_TIMEOUT_MS = ', 'function connectionCheckService(')
    + afterP5bPiece(src, 'const SECRET_STORE_OWNER_MAX = ', 'function secretOwnerForPerson(');
}
