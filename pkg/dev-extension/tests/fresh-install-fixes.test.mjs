/**
 * The product problems a fresh install of Workbench 0.3.876 found (onboarding-program/fresh-install-2026-12-01,
 * problems.md): each fix held to what the write-up said a person needed. The ones whose words are pinned where they
 * already were (setup-stage in p4-first-steps, the fleet check in fleet-tls, the scopes in p3-connections) are there.
 *
 * `node --test pkg/dev-extension/tests/fresh-install-fixes.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { srSentences } from '../sr-text.mjs';
import { pickerChoice } from '../rancher-pick.mjs';
import { githubScopesWithout, GITHUB_SCOPES } from '../github-scopes.mjs';
import {
  connectionGithubOutcome, connectionGroups, connectionSuseLabOn, CONNECTION_SUSE_LAB, CONNECTION_SUSE_LAB_COPY,
} from '../connections.mjs';
import { queueSyncing, workOfQueue, QUEUE_SYNC_MAX_MS } from '../my-work-standing.mjs';
import { firstWork, issueHasOpenPr } from '../row-actions.mjs';
import { firstStepsObserved, firstStepsFlight } from '../first-steps.mjs';
import {
  skillsRowOf, skillsRowOnMyWork, skillsRowPreview, skillsRowReason, SKILLS_ROW_COPY,
} from '../skills-row.mjs';
import { browserSessionLine, BROWSER_SESSION_PATH } from '../browser-session.mjs';
import { strataBackupView, strataBackupPreselect, STRATA_BACKUP_NEW_NAME } from '../strata/backup-view.mjs';
import { strataBackupCheckRepo, strataBackupForeignSentence, strataBackupFiles } from '../dev-api/strata-backup.mjs';
import { strataBackupForeign } from '../strata-backup-owner.mjs';
import { myWorkShow, myWorkQueue, MY_WORK_ISSUE_FIELDS, myWorkRelatedIssues } from '../dev-api/my-work-queue.mjs';
import { devSettingsFrom } from '../dev-settings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');

// ── L5: Next up's hidden facts ───────────────────────────────────────────────────────────────

test('L5: the screen reader\'s card text joins its parts with one stop each, never "agent.. waiting"', () => {
  assert.equal(srSentences(['Assigned, not started.', 'makes a workspace and starts your agent on it', 'waiting 32 d', '', '#12 in o/r']), 'Assigned, not started. Makes a workspace and starts your agent on it. Waiting 32 d. #12 in o/r.');
  assert.equal(srSentences(['Asking · may I?', 'also Draft']), 'Asking · may I? Also Draft.');
  assert.equal(srSentences([]), '');
  assert.doesNotMatch(srSentences(['a.', 'b.', 'c']), /\.\./);
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /return srSentences\(\[this\.stateOf\(item, group\), this\.faceDoesOf\(item\), item\.at \? `waiting \$\{ ago\(item\.at\) \}` : ''/);
});

// ── L3: the bell's tooltip ───────────────────────────────────────────────────────────────────

test('L3: an icon button says no tooltip while what it opens is open, so the bell\'s does not cover its panel', () => {
  const button = read('ui/base/UiIconButton.vue');

  assert.match(button, /v-clean-tooltip="tip\(\)"/);
  assert.match(button, /const expanded = this\.\$attrs\['aria-expanded'\];\n\n\s+return expanded === true \|\| expanded === 'true' \? '' : \(this\.hint \|\| this\.title \|\| this\.ariaLabel\);/);
  assert.match(read('components/InboxBell.vue'), /:aria-expanded="inbox\.open \? 'true' : 'false'"/, 'the bell says when its panel is open');
  // An update to '' hides the shown tooltip: the calmed directive passes on a change of text.
  assert.match(read('ui/tooltip-calm.mjs'), /sameTip\(binding\?\.value, binding\?\.oldValue\)/);
});

// ── L2: the token field's label, and the opener behind the sheet ─────────────────────────────

test('L2: a field\'s label clears its control\'s focus ring, and a busy button under an open dialog draws idle', async() => {
  const field = read('ui/base/UiField.vue');

  assert.match(field, /gap:\s+var\(--dev-space-3\);/, '6px: the ring is 2px wide and 2px out');
  assert.match(field, /line-height: 1\.4;/);
  const { modalStack, behindDialog } = await import('../components/modal-stack.ts').catch(() => ({}));

  // modal-stack.ts is TypeScript: its rule is read as source when node cannot load it.
  const stack = read('components/modal-stack.ts');

  assert.match(stack, /return modalStack\.dialogs > 0 && !!node\?\.closest && !node\.closest\('\[role="dialog"\], \[role="alertdialog"\]'\);/);
  if (modalStack && behindDialog) {
    const outside = { closest: () => null };
    const inside = { closest: () => ({}) };

    modalStack.dialogs = 0;
    assert.equal(behindDialog(outside), false, 'no dialog: busy is drawn');
    modalStack.dialogs = 1;
    assert.equal(behindDialog(outside), true, 'the opener behind its sheet');
    assert.equal(behindDialog(inside), false, 'a button in the sheet still spins');
    modalStack.dialogs = 0;
  }
  const modal = read('components/DevModal.vue');

  assert.match(modal, /modalStack\.dialogs \+= 1;/);
  assert.match(modal, /modalStack\.dialogs = Math\.max\(0, modalStack\.dialogs - 1\);/);
  for (const file of ['components/SplitButton.vue', 'ui/base/UiButton.vue']) {
    assert.match(read(file), /spinning\(\) \{\n\s+return this\.busy && !\(modalStack\.dialogs > 0 && behindDialog\(this\.\$el\)\);/, file);
  }
  assert.match(read('components/SplitButton.vue'), /v-if="spinning \|\| done"\n\s+:class="spinning \? 'icon icon-spinner icon-spin' : 'icon icon-checkmark'"/);
});

// ── L4 and W4: the workspace modal's line, and the conversation during setup ──────────────────

test('L4, W4: the dev-server line is in the body\'s inset and waits for setup; the conversation offers nothing to open while setup starts it', () => {
  const detail = read('pages/WorkspaceDetail.vue');
  const rail = read('components/WorkspaceRail.vue');

  // The line is WorkspaceStart's E now (designs/workspace-start), drawn only while serverComing says so.
  assert.match(detail, /<Box\n\s+v-if="serverInput"\n\s+inset\n\s+flush-bottom\n\s+>/);
  assert.match(detail, /if \(!this\.serverComing\) \{\n\s+return null;/);
  assert.match(detail, /!this\.devPaused && !setupActive\(workspaceSetups\.byName\[this\.wsName\]\);/);
  assert.match(rail, /v-else-if="shownConversation && shownConversation\.id === c\.id && setupTabWords\(c\)"\n\s+:description="setupTabWords\(c\)"/);
  assert.match(rail, /if \(this\.setup\.state !== 'failed'\) \{\n\s+return 'Your agent starts here once the workspace is set up\.';/);
});

// ── C5 ───────────────────────────────────────────────────────────────────────────────────────

test('C5: Tools and Notes are said to be where they are, the bar at the top or the ☰ menu', () => {
  const widget = read('components/home/widgets/SetupWidget.vue');

  assert.match(widget, /\{\{ narrow \? 'from the ☰ menu' : 'from the bar at the top' \}\}/);
  assert.doesNotMatch(widget, /from the side menu/);
});

// ── C3: where a workspace runs ───────────────────────────────────────────────────────────────

test('C3: one place to run is the answer without a question; with a choice, one is always chosen, and "last choice" only when there was one', () => {
  const host = { value: 'https://rancher.example', kind: 'host', ready: true };
  const other = { value: 'https://other.example', kind: 'instance', ready: true };
  const coming = { value: '', kind: 'instance', ready: false };

  assert.deepEqual(pickerChoice([host], ''), { only: 'https://rancher.example', selected: 'https://rancher.example', remembered: false }, 'one Rancher: no modal');
  assert.deepEqual(pickerChoice([host, other], ''), { only: null, selected: 'https://rancher.example', remembered: false }, 'this Rancher chosen, Start here enabled');
  assert.deepEqual(pickerChoice([host, other], 'https://other.example'), { only: null, selected: 'https://other.example', remembered: true });
  assert.deepEqual(pickerChoice([host, other], 'https://gone.example'), { only: null, selected: 'https://rancher.example', remembered: false }, 'a gone choice is not "your last choice"');
  assert.equal(pickerChoice([host, coming], '').only, null, 'an instance on its way is a choice coming: asked');
  assert.deepEqual(pickerChoice([], ''), { only: '', selected: '', remembered: false }, 'a list that could not be read: this Rancher, as with no picker');
  const picker = read('components/RancherPicker.vue');

  assert.match(picker, /New work runs on the Rancher you pick\.\{\{ remembered \? ' This defaults to your last choice\.' : '' \}\}/);
  assert.match(picker, /if \(choice\.only !== null\) \{\n\s+this\.settle\(choice\.only\);\n\s+\} else \{\n\s+this\.open = true;/);
});

// ── C2: a token missing only optional scopes ─────────────────────────────────────────────────

test('C2: a token missing only optional scopes goes on with "Continue without them", and the line says what will not work', () => {
  const outcome = connectionGithubOutcome({ status: 200, scopes: 'repo, workflow, read:org', login: 'octocat' }, '', 'ghp_x');

  assert.equal(outcome.state, 'missing-wanted');
  assert.equal(outcome.sentence, 'This token is missing user:email and project, which are optional. Without them, your commit email comes from your public profile or is GitHub\'s noreply address and the card on your board does not move when a fix starts.');
  assert.equal(githubScopesWithout(['project']), 'This token is missing project, which is optional. Without it, the card on your board does not move when a fix starts.');
  assert.equal(githubScopesWithout(['repo']), '', 'repo is required: that is another sentence');
  assert.deepEqual(GITHUB_SCOPES.map((s) => s.required), [true, false, false, false, false]);
  const sheet = read('components/connect/ConnectSheet.vue');

  assert.match(sheet, /if \(this\.connection === 'github' && this\.current\.id === 'token' && this\.outcome\?\.state === 'missing-wanted'\) \{\n\s+return \{ id: 'save-anyway', label: 'Continue without them' \};/);
  assert.doesNotMatch(sheet, /'Continue anyway'/, 'no longer hidden in the caret');
  assert.match(sheet, /if \(this\.outcome\?\.saveAnyway && this\.last && this\.face\.id !== 'save-anyway'\) \{/, 'and not twice');
});

// ── W2: My Work right after GitHub is connected ──────────────────────────────────────────────

test('W2: until GitHub has been read with the token just connected, My Work loads, never says nothing is waiting', () => {
  const now = Date.parse('2026-12-01T05:51:00Z');
  const work = workOfQueue({ shape: 1, reviewing: [], mine: [], issues: [], assignedPrs: [] });

  assert.equal(queueSyncing({ github: 'done', standing: { state: 'setup' }, work: null, now }), true, 'dev-api\'s poll last ran without a token');
  assert.equal(queueSyncing({ github: 'todo', standing: { state: 'setup' }, work: null, now }), false, 'not connected: "Connect GitHub to see this"');
  assert.equal(queueSyncing({
    github: 'done', standing: { state: 'fresh' }, work, checkedAt: '2026-12-01T05:49:00Z', connectedAt: Date.parse('2026-12-01T05:50:50Z'), now,
  }), true, 'a poll answer older than the connect is its predecessor\'s');
  assert.equal(queueSyncing({
    github: 'done', standing: { state: 'fresh' }, work, checkedAt: '2026-12-01T05:52:00Z', connectedAt: Date.parse('2026-12-01T05:50:50Z'), now: Date.parse('2026-12-01T05:52:30Z'),
  }), false, 'read since: an empty queue is empty');
  assert.equal(queueSyncing({
    github: 'done', standing: { state: 'fresh' }, work, checkedAt: '2026-12-01T05:49:00Z', connectedAt: now - QUEUE_SYNC_MAX_MS - 1, now,
  }), false, 'not for ever');
  assert.equal(queueSyncing({ github: 'done', standing: { state: 'fresh' }, work: { ...work, missing: 77 }, now }), true, 'the first poll found 77 it has not read whole yet');
  assert.equal(workOfQueue({ missing: 3 }).missing, 3);
  const next = read('components/home/widgets/NextUpWidget.vue');

  // The empty sentence waits for nothingWaits, which is false while syncing (and Snoozed stays under it, 2026-12-04).
  assert.match(next, /v-else-if="nothingWaits"/);
  assert.match(next, /nothingWaits\(\) \{\n\s+return !this\.loading && !this\.hero && !this\.queueMissing && !this\.syncing;/);
  // The line itself moved to QueueSyncLine.vue (my-work-standing.mjs's words), which counts the seconds (2026-12-01b, N7).
  assert.match(next, /<QueueSyncLine v-if="syncing" \/>/);
  assert.match(read('my-work-standing.mjs'), /return `Loading \$\{ what \} from GitHub…/);
  assert.match(read('components/home/widgets/SetupWidget.vue'), /startFirstStepsIfNew\(\);\n\s+\/\/ [^\n]*\n\s+noteGithubConnected\(\);/);
  assert.match(read('home/home-data.ts'), /export function noteGithubConnected\(\): void \{\n\s+home\.queue\.connectedAt = Date\.now\(\);\n\s+refreshHome\(true\)/);
});

// ── W1: the first fix ────────────────────────────────────────────────────────────────────────

test('W1: First steps offers an issue with no open pull request, and counts the fix done only on a commit made in its workspace', () => {
  const issue = (number, extra = {}) => ({
    key: `rancher/dashboard#${ number }`, number, repo: 'rancher/dashboard', title: `Issue ${ number }`, createdAt: `2026-11-${ 10 + number % 10 }T00:00:00Z`, ...extra,
  });
  const ownDraft = {
    number: 19953, repo: 'rancher/dashboard', draft: true, issue: { number: 19512, url: 'https://github.com/rancher/dashboard/issues/19512' },
  };
  const work = {
    reviewing: [], assignedPrs: [], mine: [ownDraft], issues: [issue(19512, { createdAt: '2026-11-30T00:00:00Z' }), issue(19600, { createdAt: '2026-11-29T00:00:00Z' })],
  };

  assert.equal(issueHasOpenPr(work.issues[0], work), true, 'the person\'s own draft closes it');
  assert.equal(issueHasOpenPr(issue(19600), work), false);
  assert.equal(issueHasOpenPr(issue(19700, { linkedPrs: 1 }), work), true, 'GitHub links a pull request to it');
  assert.equal(issueHasOpenPr(issue(19512, { repo: 'other/repo' }), work), false, 'the same number in another repository');
  assert.equal(firstWork(work).find((o) => o.kind === 'issue').row.number, 19600);
  // GitHub's linked pull requests, read with the issue.
  // Its count, and since 2026-12-01 the pull requests themselves (`closingPrs`: rancher/dashboard#20010, closed by a bot's backport).
  assert.match(MY_WORK_ISSUE_FIELDS, /closedByPullRequestsReferences\(first: \d+, includeClosedPrs: false\) \{ totalCount /);
  assert.equal(myWorkShow({ closedByPullRequestsReferences: { totalCount: 2 } }, 'octocat').linkedPrs, 2);
  const q = myWorkQueue({
    github: {
      items: { I1: { kind: 'issue', repo: 'o/r', number: 1, show: { v: 3, linkedPrs: 1 } } }, members: { assigned: ['I1'] }, polledAt: new Date().toISOString(),
    },
  });

  assert.equal(q.issues[0].linkedPrs, 1);
  // Done only on a commit made in the workspace (dev-api's `committed`).
  const record = { since: '2026-12-01T05:50:00.000Z' };
  const ws = [{
    name: 'lte-issue-19512', repo: 'rancher/dashboard', identity: { kind: 'fix', issue: 19512 }, createdAt: '2026-12-01T05:54:05.000Z', state: 'running',
  }];
  const at = (status) => firstStepsObserved(record, { workspaces: ws, statuses: { 'lte-issue-19512': { kind: 'fix', ...status } } });

  assert.deepEqual(at({ stage: 'draft', pr: 19953, committed: false, agent: 'idle' }), [], 'the fresh-install run: an old draft, an agent stopped on an error');
  assert.equal(at({ stage: 'draft', pr: 19953, committed: true }).length, 1);
  assert.equal(firstStepsFlight('fix', { workspace: ws[0], status: { stage: 'draft', pr: 19953, committed: false, agent: 'idle' } }), 'stopped', 'said as stopped, not as working');
  assert.match(read('dev-api/server.mjs'), /committed:\s+!!i\.coded,/);
});

// ── B3: the skills repository ────────────────────────────────────────────────────────────────

test('B3: no skills repository is said on My Work\'s setup card with the sheet that fixes it; the sheet says what one is and suggests the default', () => {
  const none = skillsRowOf({ failure: { status: 409, message: 'No skills repository is set' } });

  assert.equal(none.statusText, 'Agents cannot start');
  assert.deepEqual(none.line, ['No skills repository']);
  assert.equal(skillsRowOnMyWork(none), true);
  assert.equal(skillsRowOnMyWork(skillsRowOf({ answer: { repo: 'octocat/skills', source: 'default', default: 'octocat/skills', skills: [{ name: 'my-issue-fix' }] } })), false, 'the default in use: nothing on My Work');
  assert.equal(skillsRowOnMyWork(skillsRowOf({ answer: { repo: 'octocat/skills', skills: [], failure: 'GitHub could not be reached' } })), false, 'a saved copy: agents start from it');
  assert.equal(skillsRowOnMyWork(null), false);
  assert.equal(skillsRowPreview('?skills-preview=none').failure.status, 409);
  assert.equal(skillsRowPreview('?first=fresh'), null);
  assert.match(skillsRowReason({ status: 503, message: 'No GitHub token is set. Add one in Workbench\'s Settings.' }, 'octocat/skills'), /^Connect GitHub first: Workbench reads the skills in octocat\/skills with your GitHub token\.$/);
  assert.match(SKILLS_ROW_COPY.what, /^A skills repository is a GitHub repository of skills/);
  const row = read('components/connect/SkillsRow.vue');

  assert.match(row, /\{\{ copy\.what \}\}/);
  assert.match(row, /:placeholder="\(answer && answer\.default\) \|\| copy\.placeholder"/);
  assert.match(row, /this\.text = this\.answer\?\.repo \|\| this\.answer\?\.default \|\| '';/);
  const widget = read('components/home/widgets/SetupWidget.vue');

  assert.match(widget, /<SkillsNotice v-if="status && status\.checked && ready" \/>/);
  // A fresh install with the chart's metadata follows the default with nobody typing it: env > skillsRepo > chart > none.
  assert.match(read('dev-api/ai-skills-store.mjs'), /aiSkillsDefaultRepo = devSettingsSkillsDefault\(plugin\);/);
});

// ── W5: the browser's GitHub session ─────────────────────────────────────────────────────────

test('W5: Tools\' Browser card and Settings read the session from one answer, and Tools offers Sign in when it is signed out', () => {
  assert.equal(BROWSER_SESSION_PATH, '/github/signin');
  assert.deepEqual(browserSessionLine(null), { state: 'unread', label: '', title: '', text: '' }, 'nothing said before it is read');
  assert.deepEqual(browserSessionLine({ signedIn: false }), { state: 'signed-out', label: 'Signed out of GitHub', title: '', text: 'Sign in so your agents can upload evidence to GitHub.' });
  assert.deepEqual(browserSessionLine({ signedIn: true, login: 'octocat' }), { state: 'signed-in', label: 'Signed in', title: 'Signed in to GitHub as @octocat', text: '' }, 'nothing to do, so no line; the account on hover, so the badge and Open browser share a phone\'s row');
  const tools = read('pages/Tools.vue');

  assert.doesNotMatch(tools, /Signed in to GitHub as you/, 'never said without asking');
  assert.match(tools, /watchApi\(BROWSER_SESSION_PATH, \(value\) => \{\n\s+this\.browserSession = browserSessionPreview\(window\.location\.search, value \|\| null\);/);
  assert.match(tools, /return this\.sessionLine\.state === 'signed-out' \? \{ id: 'sign-in', label: 'Sign in' \} : \{ id: 'open', label: 'Open browser' \};/, 'Sign in is the face when signed out');
  assert.match(tools, /browserMenu\(\) \{\n\s+return this\.browserFace\?\.id === 'sign-in' \? \[\{ id: 'open', label: 'Open browser' \}\] : \[\];/, 'and Open browser is behind its caret');
  assert.match(tools, /if \(id === 'sign-in'\) \{\n\s+this\.signInBrowser\(\);\n\s+\} else \{\n\s+this\.openBrowser\(\);/);
  assert.match(tools, /openBrowser\(\) \{\n\s+window\.open\(globalBrowserUrl\(\), '_blank', 'noopener'\);/, 'the shared Chromium in a tab of its own, as before (the person, 2026-12-05)');
  // Only for a person with their own agent (phase 4: every person with an agent gets their own browser).
  assert.match(tools, /<UiSplitButton\n\s+v-if="tool\.kind === 'browser' && agentOwn && browserFace"/);
  assert.match(tools, /if \(await askConnect\('browser'\)\) \{/);
  assert.match(read('components/connect/ConnectionsSection.vue'), /devFetch\(`\$\{ DEV_API \}\$\{ BROWSER_SESSION_PATH \}`\)/);
});

test('Tools\' VPN card has the browser\'s kind of control: one split button, Log out while connected, Log in otherwise (the person, 2026-12-05)', () => {
  const tools = read('pages/Tools.vue');

  assert.match(tools, /vpnFace\(\) \{\n\s+return this\.vpn\?\.phase === 'connected' \? \{ id: 'logout', label: 'Log out' \} : \{ id: 'login', label: 'Log in' \};/);
  assert.match(tools, /<UiSplitButton\n\s+variant="secondary"\n\s+small\n\s+:options="\[vpnFace\]"/);
  assert.match(tools, /vpnPick\(id\) \{\n\s+if \(id === 'logout'\) \{\n\s+this\.logoutVpn\(\);\n\s+\} else \{\n\s+this\.vpnLoginOpen = true;/, 'the login it opens is VpnLogin, as before');
  assert.doesNotMatch(tools, /variant="link"\n\s+size="small"\n\s+(data-testid="tools-vpn-login"\n\s+)?@click="(logoutVpn|vpnLoginOpen = true)"/, 'not a text link');
});

test('every button on a Tools card has one look, the outline, in every state (the person, 2026-12-05)', () => {
  const tools = read('pages/Tools.vue');
  const cards = tools.slice(tools.indexOf('data-testid="tools-vpn"'));

  assert.doesNotMatch(tools, /:variant=|variant="primary"/, 'never filled, whatever the state: the status and the line carry the urgency');
  assert.doesNotMatch(cards, /variant="link"/, 'and no text links among them (the page\'s own Refresh is above the cards)');
  assert.match(read('components/setup/SharedBrowserState.vue'), /<UiButton\n\s+variant="secondary"\n\s+size="small"[\s\S]{0,120}data-testid="tools-retry-shared-browser"/, 'Retry too');
});

// ── W3: the notes backup ─────────────────────────────────────────────────────────────────────

test('W3: a new Rancher has no backup target until one is chosen, keeping notes here stays chosen, and the sheet never starts on a repository nobody chose', () => {
  // A dev-api with no default says `local`.
  assert.deepEqual(strataBackupView({ repo: '', local: false, login: 'octocat' }), { mode: 'unset', repo: '' });
  assert.deepEqual(strataBackupView({ repo: '', local: true }), { mode: 'local', repo: '' });
  assert.deepEqual(strataBackupView({ repo: 'octocat/notes', local: false }), { mode: 'github', repo: 'octocat/notes' });
  // An older dev-api names <login>/strata whether or not anyone chose it.
  assert.deepEqual(strataBackupView({ repo: 'octocat/strata' }), { mode: 'unset', repo: '' }, 'the fresh-install run');
  assert.deepEqual(strataBackupView({ repo: 'octocat/strata' }, 'disabled'), { mode: 'local', repo: '' });
  assert.deepEqual(strataBackupView({ repo: 'octocat/strata', backedUpAt: '2026-11-30T16:03:59Z' }), { mode: 'github', repo: 'octocat/strata' }, 'the owner\'s Rancher');
  assert.deepEqual(strataBackupPreselect({ mode: 'unset' }, 'octocat'), { mode: 'create', selected: '', newName: STRATA_BACKUP_NEW_NAME });
  assert.deepEqual(strataBackupPreselect({ mode: 'local' }, 'octocat').mode, 'local');
  assert.deepEqual(strataBackupPreselect({ mode: 'github', repo: 'octocat/strata' }, 'octocat'), { mode: 'existing', selected: 'octocat/strata', newName: STRATA_BACKUP_NEW_NAME });
  const page = read('pages/Strata.vue');

  assert.doesNotMatch(page, /selectedRepo\.value = backupRepos\.value\[0\]/, 'never the first private repository');
  assert.match(page, /\} else if \(!closed && backupKnowsLocal\.value\) \{\n\s+await api\.keepLocal\(\);/);
  const server = read('dev-api/server.mjs');

  assert.doesNotMatch(server, /login \? `\$\{ login \}\/strata` : ''/, 'no <login>/strata default');
  // Per person since multi-user P2.8: the env stands for a choice only for the adopted person.
  assert.match(server, /return state\.local \? '' : \(state\.repo \|\| ''\)\.trim\(\) \|\| \(strataBackupEnvFor\(person\) \? \(process\.env\.STRATA_BACKUP_REPO \|\| ''\)\.trim\(\) : ''\);/);
  assert.match(server, /if \(body\?\.local === true\) \{\n\s+strataBackupLocal\(place\.dir\);/);
  assert.match(server, /if \(state\.local \|\| !strataBackupRepo\(\{ dir, person \}, ''\)\) \{\n\s+return;/, 'nothing is due');
});

test('W3: another Rancher\'s notes are told by strata.json\'s `rancher`, and a repository holding them is refused before anything is written', async() => {
  const ours = '11111111-aaaa';
  const theirs = '22222222-bbbb';
  const dump = (rancher) => JSON.stringify({ format: 'strata-backup/1', ...(rancher ? { rancher } : {}), notes: [] }, null, 2);

  assert.equal(strataBackupForeign('', { rancher: ours }), false, 'no strata.json');
  assert.equal(strataBackupForeign('{"name":"something else"}', { rancher: ours }), false, 'not a Strata backup');
  assert.equal(strataBackupForeign(dump(theirs), { rancher: ours }), true);
  assert.equal(strataBackupForeign(dump(ours), { rancher: ours }), false);
  assert.equal(strataBackupForeign(dump(''), { rancher: ours, known: false }), true, 'written before the mark, by a Rancher that is not known to be this one');
  assert.equal(strataBackupForeign(dump(''), { rancher: ours, known: true }), false, 'this Rancher\'s own earlier backup');
  // The mark is written second, so the check reads it from the file's head.
  const fake = {
    prepare: (sql) => ({ all: () => [], get: () => ({}) }),
  };
  const files = strataBackupFiles(fake, { rancher: ours });
  const json = files.files.find((f) => f.path === 'strata.json').bytes.toString();

  assert.match(json, /^\{\n {2}"format": "strata-backup\/1",\n {2}"rancher": "11111111-aaaa",/);
  // Read through the contents API.
  const gh = (answers) => async(method, p) => answers[p] || { status: 404, body: {} };
  const b64 = (text) => Buffer.from(text).toString('base64');

  assert.equal(await strataBackupCheckRepo({ gh: gh({}), repo: 'octocat/strata', rancher: ours }), '', 'no repository, or no strata.json');
  assert.equal(await strataBackupCheckRepo({ gh: gh({ '/repos/octocat/strata/contents/strata.json': { status: 200, body: { content: b64(dump(theirs)) } } }), repo: 'octocat/strata', rancher: ours }), strataBackupForeignSentence('octocat/strata'));
  assert.equal(await strataBackupCheckRepo({
    gh: gh({ '/repos/octocat/strata/contents/strata.json': { status: 200, body: { content: '', sha: 'abc' } }, '/repos/octocat/strata/git/blobs/abc': { status: 200, body: { content: b64(dump(ours)) } } }), repo: 'octocat/strata', rancher: ours,
  }), '', 'a file over 1 MB is read as its blob');
  assert.match(strataBackupForeignSentence('octocat/strata'), /^octocat\/strata holds another Rancher's notes, which a backup here would replace\. Nothing was written/);
});

// ── C7: the SUSE lab connections ─────────────────────────────────────────────────────────────

test('C7: the SUSE lab connections are a group of their own, behind "Show SUSE lab connections": on where one is connected, off on a new Rancher', () => {
  assert.deepEqual(CONNECTION_SUSE_LAB, ['jira', 'confluence', 'vpn', 'registry']);
  assert.equal(CONNECTION_SUSE_LAB_COPY.label, 'Show SUSE lab connections');
  assert.equal(connectionSuseLabOn('', []), false, 'a fresh install');
  assert.equal(connectionSuseLabOn('', ['github', 'jira']), true, 'a Rancher with Jira connected keeps them');
  assert.equal(connectionSuseLabOn('off', ['jira']), false, 'the switch, once pressed, decides');
  assert.equal(connectionSuseLabOn('on', []), true);
  const off = connectionGroups({}, { lab: false });

  assert.ok(![...off.yours, ...off.fold, ...off.lab].some((r) => CONNECTION_SUSE_LAB.includes(r.id)), 'nowhere while off');
  assert.ok(!off.services.some((g) => g.id === 'suse-lab'));
  const on = connectionGroups({ jira: { set: true, meta: { checkedAt: '2026-12-01T00:00:00Z' } } }, { lab: true, admin: true });

  assert.deepEqual(on.services.find((g) => g.id === 'suse-lab').rows.map((r) => r.id), CONNECTION_SUSE_LAB);
  assert.equal(on.services.find((g) => g.id === 'suse-lab').label, 'SUSE lab');
  assert.equal(devSettingsFrom({ suseLab: 'off' }).suseLab, 'off');
  const connect = read('connect.ts');

  assert.match(connect, /if \(\(CONNECTION_SUSE_LAB as string\[\]\)\.includes\(id\)\) \{\n\s+return suseLabShown\(\)\.then\(\(on\) => \(on \? openAsk\(id, opts\) : false\)\);/, 'a hidden connection\'s ask never comes up');
  const section = read('components/connect/ConnectionsSection.vue');

  assert.match(section, /lab: this\.labOn/);
  assert.match(section, /await saveClusterSetting\('suseLab', on \? 'on' : 'off'\);/);
  assert.match(section, /data-testid="connections-suse-lab-switch"/);
  // Saved through dev-api, which is also what the page reads back. Written straight to the cluster it read "On" back.
  const save = read('connect.ts').split('export async function saveClusterSetting')[1].split('\n}\n')[0];

  assert.match(save, /await patchDevSettings\(\{ \[key\]: value\.replace\(/);
  assert.doesNotMatch(save, /devFetch|clusterBase/);
});

test('an issue\'s closing pull requests, each with whether it merged, whoever wrote it (rancher/dashboard#20010)', () => {
  const show = myWorkShow({
    closedByPullRequestsReferences: {
      totalCount: 1,
      nodes:      [{ number: 20011, url: 'https://github.com/rancher/dashboard/pull/20011', state: 'MERGED', merged: true, closedAt: '2026-12-01T10:00:00Z', repository: { nameWithOwner: 'Rancher/Dashboard' } }],
    },
  }, 'octocat');

  // And when it closed (backport-done, 2026-12-09): one linked long after does not wake a snoozed card.
  assert.deepEqual(show.closingPrs, [{ repo: 'rancher/dashboard', number: 20011, url: 'https://github.com/rancher/dashboard/pull/20011', state: 'MERGED', merged: true, closedAt: '2026-12-01T10:00:00Z' }]);
  assert.deepEqual(myWorkShow({}, 'octocat').closingPrs, []);
});

test('an issue\'s timeline PRs: whether each closes it or names it as its Related Issue; a mention is neither (2026-12-01)', () => {
  const issue = 'https://github.com/rancher/dashboard/issues/13946';
  const pr = (number, bodyText, willCloseTarget = false, repo = 'rancher/dashboard') => ({
    willCloseTarget, source: { number, url: `https://github.com/${ repo }/pull/${ number }`, state: 'MERGED', merged: true, author: { login: 'octocat' }, repository: { nameWithOwner: repo }, bodyText },
  });
  const show = myWorkShow({
    url:        issue,
    myWorkRefs: {
      nodes: [
        pr(18624, 'Summary\nFixes #15728\nAlso see #13946 for the epic.'),
        pr(19000, 'Summary\nFixes #13946', true),
        pr(1263, 'Related Issue\nhttps://github.com/rancher/dashboard/issues/13946', false, 'harvester/harvester-ui-extension'),
        pr(1264, 'Related Issue\nhttps://github.com/rancher/dashboard/issues/1', false, 'harvester/harvester-ui-extension'),
      ],
    },
  }, 'octocat');

  assert.deepEqual(show.prs.map((p) => [p.number, p.closes, p.related]), [[18624, false, false], [19000, true, false], [1263, false, true], [1264, false, false]]);
});

test('every issue under a Related Issue heading, not only the first; the template\'s next heading ends it (2026-12-01)', () => {
  const body = 'Problem:\nIt fails.\nSolution:\nFix it.\nRelated Issue(s):\nhttps://github.com/harvester/harvester/issues/12135\nharvester/harvester#12136, #7\nTest plan:\n1. See #99';

  assert.deepEqual(myWorkRelatedIssues(body, 'harvester/harvester-ui-extension').map((i) => i.url), [
    'https://github.com/harvester/harvester/issues/12135', 'https://github.com/harvester/harvester/issues/12136', 'https://github.com/harvester/harvester-ui-extension/issues/7',
  ]);
  assert.deepEqual(myWorkRelatedIssues('Related Issue: #5, #6', 'o/r').map((i) => i.number), [5, 6], 'on the heading\'s own line');
  assert.deepEqual(myWorkRelatedIssues('Which issue(s) this PR fixes:\nIssue longhorn/longhorn#10257 longhorn/longhorn#13735\nWhat this PR does / why we need it:\n#1', 'longhorn/longhorn-ui').map((i) => i.number), [10257, 13735]);
  assert.deepEqual(myWorkRelatedIssues('Fixes #19853\nSee #14549', 'rancher/dashboard'), [], 'no heading: no related issue');
  const show = myWorkShow({
    url:        'https://github.com/harvester/harvester/issues/12136',
    myWorkRefs: { nodes: [{ willCloseTarget: false, source: { number: 1262, url: 'u', state: 'MERGED', merged: true, author: { login: 'octocat' }, repository: { nameWithOwner: 'harvester/harvester-ui-extension' }, bodyText: body } }] },
  }, 'octocat');

  assert.equal(show.prs[0].related, true, 'the second issue it names is its too');
});

test('an issue\'s timeline PRs by anyone that link it are kept, with whose they are; somebody else\'s mention is not (2026-12-01)', () => {
  const ref = (number, login, bodyText, extra = {}) => ({
    source: { number, url: 'u', state: 'OPEN', merged: false, author: { login }, repository: { nameWithOwner: 'harvester/harvester-ui-extension' }, bodyText }, ...extra,
  });
  const show = myWorkShow({
    url:        'https://github.com/harvester/harvester/issues/12345',
    myWorkRefs: {
      nodes: [
        ref(1300, 'teammate', 'Related Issue(s):\nharvester/harvester#12345'),
        ref(1301, 'teammate', 'Unrelated, but see harvester/harvester#12345'),
        ref(1302, 'octocat', 'A mention of harvester/harvester#12345'),
        { subject: { number: 1303, url: 'u', state: 'OPEN', merged: false, author: { login: 'teammate' }, repository: { nameWithOwner: 'harvester/harvester-ui-extension' }, bodyText: '' } },
      ],
    },
  }, 'octocat');

  assert.deepEqual(show.prs.map((p) => [p.number, p.mine, p.closes, p.related]), [
    [1300, false, false, true], [1302, true, false, false], [1303, false, true, false],
  ]);
});

test('listed under the heading, not mentioned in a sentence there: rancher/rancher#57632 is not the epic\'s (2026-12-01)', () => {
  const body = 'Issue:\n- ui-configurable-tables: https://github.com/rancher/rancher/issues/57691\n- ui-configurable-dashboards: https://github.com/rancher/rancher/issues/57690\nPart of the epic https://github.com/rancher/rancher/issues/57592. The side bar and side menu flags will follow with their features.\nProblem\nThe dashboard is adding two features.';

  assert.deepEqual(myWorkRelatedIssues(body, 'rancher/rancher').map((i) => i.number), [57691, 57690]);
  assert.deepEqual(myWorkRelatedIssues('Related Issue(s):\nThis is related to #1234 and the fix in #99', 'o/r'), [], 'a sentence names no issue');
  assert.deepEqual(myWorkRelatedIssues('Related Issue(s):\n- #12\n1. o/r#13 and #14', 'o/r').map((i) => i.number), [12, 13, 14], 'bullets, numbers, "and"');
});
