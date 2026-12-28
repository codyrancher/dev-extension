// Onboarding P3, token intake one at a time: the words every ask says, how a provider's answer becomes one
// sentence, the masked hint, what Settings → Connections draws, the inbox's one item, the VPN profile read,
// whose store a caller is answered from, the checks made from the cluster, and the rules the page files are
// held to (one masked field for every secret, nothing that saves a credential unchecked, no stale words).
// Pure modules are run; page files are read as text. No value here is a real credential.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONNECTIONS, CONNECTION_ORDER, CONNECTION_VPN_CODE, connectionOf, connectionGithubCreateUrl,
  connectionGithubOutcome, connectionCheckOutcome, connectionWrongKind, connectionHint, connectionMetaWrite, connectionMetaRead,
  connectionRow, connectionGroups, connectionRemoveText, connectionInboxItem, connectionAuthorFrom, connectionAuthorErrors,
  connectionAuthorSentence, connectionSuccess, connectionEmptyLine, connectionMadeTokens, connectionInlineFields,
  connectionLooksSecret, connectionWidgetLine, connectionShapeOf, connectionAwsVpcs, connectionAwsRefusal, connectionAwsChoices,
  connectionDailyDue, CONNECTION_CHECK_EVERY_MS, connectionAwsRegionGuess, connectionAwsRegionValid, connectionAwsReuseChoices,
  CONNECTION_AWS_REGIONS, connectionAccountShown, connectionSharedRow, connectionRancherOauthOutcome, connectionCertEmailOutcome,
} from '../connections.mjs';
import { ovpnParse, ovpnSummary, ovpnStoreValues, ovpnFirstHost } from '../ovpn-profile.mjs';
import { devSettingsFrom, DEV_SETTINGS_FIXED } from '../dev-settings.mjs';
import { secretFromList, secretStoreOwnerName, secretOwnerForPerson } from '../secret-stores.mjs';
import { uiAggOwnerName } from '../ui-aggregator-api/owner-name.mjs';
import { connectionCheckService, connectionCheckBase } from '../ext-api/connection-check.mjs';
import { wsTokenOwnerSources, wsTokenOwnerMayHand, wsTokenOwnerMap } from '../dev-api/workspace-token-owner.mjs';
import { credentialWaits } from '../chat-transcript.mjs';
import { CREDENTIAL_ASK_SERVICES } from '../dev-api/credential-asks.mjs';
import { setupStatusOf, setupCardTitle } from '../setup-status.mjs';
import { inboxItems } from '../inbox-items.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { secretInputIssues, SECRET_INPUT_KEYS } from '../eslint/secret-input-rule.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const NOW = Date.parse('2026-11-28T12:00:00Z');

// Stand-ins, visibly so: no real token has these shapes' contents.
const WHOLE = `ghp_${ 'EXAMPLE'.padEnd(36, 'x') }`;
const CUT = 'ghp_EXAMPLEcut';

// ── Section 8.2, word for word (criterion 23) ──────────────────────────────────────────────────────────

test('every ask says its title, what it is, what it is for, field label and success line, word for word', () => {
  const settings = { jiraBase: 'https://jira.example.com', confluenceBase: 'https://wiki.example.com' };
  const want = {
    github: ['Connect GitHub', 'A personal access token for your GitHub account.', 'My Work lists your pull requests and issues with it, and your agents push fixes and post reviews as you.', ['Paste the token (starts with ghp_)'], 'Signed in as @octocat.'],
    agent:  ['Sign in to Claude Code', 'The Claude account your coding agents run on.', 'Your conversations, fixes and reviews run on it.', ['Paste the code'], 'Signed in to Claude Code as mona.'],
    jira:   ['Connect Jira', 'A personal access token for Jira on jira.example.com.', 'During interrupt duty your agents read and update the bugs in your team\'s Jira queue with it, to triage, reproduce and fix them. My Work\'s Jira list uses it too.', ['Paste the token'], 'Connected as mona.'],
    confluence: ['Connect Confluence', 'A personal access token for Confluence on wiki.example.com.', 'Your agents read the interrupt duty notes and the lab page for reaching Harvester and the shared lab instances with it. It also lets them search Confluence for you.', ['Paste the token'], 'Connected as mona.'],
    figma:  ['Connect Figma', 'A personal access token for your Figma account.', 'Your agents view the designs UX provides in the Figma frames linked from issues and pull requests, build to them, and check a change against them in review.', ['Paste the token (starts with figd_)'], 'Connected as mona.'],
    browser: ['Sign in to the GitHub browser session', 'A github.com sign-in for your agents\' browser.', 'Your agents drive it to record repros and upload evidence to GitHub as you, and uploading needs this sign-in.', ['Username', 'Password', 'Two-factor code'], 'Signed in to github.com as @mona.'],
    registry: ['Sign in to the SUSE registry', 'Your login for the SUSE registry.', 'It is used to provision Rancher Prime instances and to get access to Prime apps.', ['Username', 'Password'], 'Signed in to registry.rancher.com as mona.'],
    aws:    ['Connect AWS', 'An access key for your AWS account.', 'It is used to provision clusters and Rancher instances to develop and verify against.', ['Access key ID', 'Secret access key', 'Network'], ''],
    vpn:    ['Connect a VPN', 'The profile and login for your VPN.', 'Your agents reach the shared Harvester instances in the lab through it, to develop or review against.', ['Profile file', 'Username', 'Password'], 'Connected to vpn.example.com as mona.'],
  };

  for (const [id, [title, what, why, labels, success]] of Object.entries(want)) {
    const def = connectionOf(id, { settings });

    assert.equal(def.title, title, id);
    assert.equal(def.what, what, id);
    assert.equal(def.why, why, id);
    for (const label of labels) {
      assert.ok(def.steps.some((s) => s.fields.some((f) => f.label === label)), `${ id }: ${ label }`);
    }
    if (success) {
      assert.equal(connectionSuccess(id, {
        identity: 'mona', host: id.endsWith('address') ? (id.startsWith('jira') ? 'jira.example.com' : 'wiki.example.com') : '', version: '9.12', server: 'vpn.example.com',
      }), success.replace('@octocat', '@mona'), id);
    }
  }
  // Each ask: what it is in one line, then what it will be used for; where it is kept is not said (the person, 2026-11-30).
  assert.equal(CONNECTIONS.github.what, 'A personal access token for your GitHub account.');
  assert.equal(CONNECTIONS.github.why, 'My Work lists your pull requests and issues with it, and your agents push fixes and post reviews as you.');
  assert.deepEqual(CONNECTION_VPN_CODE, {
    title: 'Enter your VPN code', what: 'The one-time code for your VPN, which ends its session every day.', why: 'It reconnects agents to the shared Harvester instances in the lab, to develop or review against.',
  });
  for (const [id, def] of Object.entries(CONNECTIONS)) {
    assert.ok(def.what && /\.$/.test(def.what), `${ id }: one plain line on what it is`);
    assert.equal('stored' in def || 'shared' in def || 'copies' in def || 'unlocks' in def, false, `${ id }: no storage, handling or unlocks line`);
    if (id !== 'author') {
      assert.ok(def.why && def.why.split(/(?<=\.) /).length <= 2, `${ id }: one or two sentences on what it is for`);
    }
  }
  assert.equal(CONNECTIONS.github.create, 'Create a token with every scope below already ticked.');
  assert.equal(CONNECTIONS.agent.create, 'Open the sign-in page, approve, and copy the code it shows.');
  assert.equal(CONNECTIONS.figma.create, 'In Figma: Settings → Security → Personal access tokens. Choose File content: Read-only.');
  assert.doesNotMatch(read('components/connect/ConnectSheet.vue'), /\{\{ (stored|unlocks) \}\}|def\.copies|'Unlocks /, 'the sheet draws no storage or unlocks line');
  assert.deepEqual(CONNECTIONS.github.scopes.map((s) => s.name), ['repo', 'workflow', 'read:org', 'user:email', 'project']);
  assert.deepEqual(CONNECTIONS.github.scopes.map((s) => s.purpose), [
    'Read your pull requests and issues, and push your fixes.', 'Push a fix that changes a GitHub Actions workflow.', 'Read your organizations and teams, for review requests and single sign-on.',
    'Read your email, for the author of your commits.', 'Move the card on your board when a fix starts.',
  ]);
  // Every scope is marked Required or Optional in the sheet, from `required` (C2): repo alone is required.
  assert.deepEqual(CONNECTIONS.github.scopes.filter((s) => s.required).map((s) => s.name), ['repo']);
  assert.ok(CONNECTIONS.github.scopes.every((s) => s.required || /^[a-z]/.test(s.without || '')), 'each optional scope says what does not work without it');
  assert.match(read('components/connect/ConnectSheet.vue'), /\{\{ scope\.required \? 'Required' : 'Optional' \}\}/);
  assert.equal(connectionEmptyLine({ kind: 'token' }), 'Paste the token first.');
});

test('the GitHub create link has every scope ticked and this Rancher\'s host in its description (criterion 2)', () => {
  const url = new URL(connectionGithubCreateUrl('rancher.example.com'));

  assert.equal(url.host, 'github.com');
  assert.equal(url.searchParams.get('scopes'), 'repo,workflow,read:org,user:email,project');
  assert.equal(url.searchParams.get('description'), 'Workbench on rancher.example.com');
  assert.match(connectionOf('github', { rancherHost: 'rancher.example.com' }).createUrl, /scopes=repo,workflow,read:org,user:email,project$/);
});

// ── Section 2.2: every outcome its one sentence, none quoting the value (criteria 4, 14) ─────────────────

test('GitHub\'s answers each become their own sentence, and none of them carries the value', () => {
  const user = (status, scopes, login = 'octocat', extra = {}) => ({
    status, scopes, login, ...extra,
  });
  const cases = [
    [connectionGithubOutcome(user(401), '', CUT), 'refused', 'error', 'GitHub did not accept this token. Check that you copied all of it.'],
    [connectionGithubOutcome(user(401), '', WHOLE), 'expired', 'error', 'This token has expired or was revoked.'],
    [connectionGithubOutcome(user(200, 'workflow, read:org, user:email, project'), '', WHOLE), 'missing-required', 'error', 'This token is missing repo. Nothing can be read or pushed without repo.'],
    [connectionGithubOutcome(user(200, 'repo, read:user'), '', WHOLE), 'missing-wanted', 'attention', 'This token is missing workflow, read:org, user:email and project, which are optional. Without them, a fix that changes a GitHub Actions workflow cannot be pushed, review requests to your teams are not seen, your commit email comes from your public profile or is GitHub\'s noreply address and the card on your board does not move when a fix starts.'],
    [connectionGithubOutcome(user(0), '', WHOLE), 'unreachable', 'attention', 'Could not reach api.github.com from this browser. Nothing was saved. Try again.'],
    [connectionGithubOutcome(user(200, 'repo, workflow, read:org, user:email, project'), 'required; url=https://github.com/orgs/example-org/sso?authorization_request=x', WHOLE), 'sso', 'attention', 'Authorize this token for example-org.'],
    [connectionGithubOutcome(user(200, 'repo, workflow, read:org, user:email, project', 'hubot'), '', WHOLE, '@octocat'), 'different-login', 'attention', 'This token is for @hubot, not @octocat. Workspaces already made keep pushing to @octocat\'s forks until they are recreated.'],
    [connectionGithubOutcome(user(200, 'repo, workflow, read:org, user:email, project'), '', WHOLE), 'ok', 'done', 'Signed in as @octocat.'],
  ];

  for (const [outcome, state, tone, sentence] of cases) {
    assert.equal(outcome.state, state);
    assert.equal(outcome.tone, tone, state);
    assert.equal(outcome.sentence, sentence, state);
    assert.ok(!JSON.stringify(outcome).includes('EXAMPLE'), `${ state } carries no part of the value`);
  }
  assert.equal(cases[0][0].canSave, false);
  assert.equal(cases[1][0].clearField, true);
  assert.equal(cases[2][0].canSave, false, 'a required scope blocks the save');
  assert.equal(cases[3][0].saveAnyway, true, 'a wanted scope offers Save anyway');
  for (const missing of [cases[2][0], cases[3][0]]) {
    assert.deepEqual(missing.link, { label: 'Create one with every scope ticked', href: 'github' }, 'told in the same sheet, with the same create link');
  }
  assert.equal(connectionGithubOutcome(user(200, 'repo, workflow, admin:org, user, project'), '', WHOLE).state, 'ok', 'admin:org has read:org, user has user:email');
  assert.equal(cases[4][0].canSave, false, 'nothing is saved when GitHub could not be reached');
  assert.equal(cases[6][0].canSave, true, 'Save as @other');
  assert.equal(cases[7][0].canSave, true);
  assert.equal(cases[7][0].identity, '@octocat');
  const expiring = connectionGithubOutcome(user(200, 'repo, workflow, read:org, user:email, project', 'octocat', { expires: '2026-12-05 10:00:00 UTC' }), '', WHOLE, '', NOW);

  assert.equal(expiring.sentence, 'Signed in as @octocat. Expires Dec 5.');
  assert.equal(connectionGithubOutcome({ status: 200, scopes: null, login: 'octocat' }, '', 'github_pat_EXAMPLE').state, 'ok', 'a fine-grained token passes on its check');
});

test('a value of the wrong kind is said before any call, and a cluster check\'s answer is a fixed sentence', () => {
  assert.equal(connectionWrongKind('github', 'figd_EXAMPLEexampleEXAMPLE'), 'That looks like a Figma token, not a GitHub token.');
  assert.equal(connectionWrongKind('figma', WHOLE), 'That looks like a GitHub token, not a Figma token.');
  assert.equal(connectionWrongKind('jira', 'https://jira.example.com'), 'That looks like a web address, not a Jira token.');
  assert.equal(connectionWrongKind('github', 'anything-else'), '', 'an unknown shape goes to the provider');
  assert.equal(connectionShapeOf('AKIAEXAMPLEEXAMPLE12'), 'aws-key-id');
  const jira = (state, extra = {}) => connectionCheckOutcome('jira', { state, host: 'jira.example.com', ...extra });

  assert.equal(jira('ok', { identity: 'Mona Lisa (mona)' }).sentence, 'Connected as Mona Lisa (mona).');
  assert.equal(jira('refused').sentence, 'Jira did not accept this token. Check that you copied all of it.');
  assert.equal(jira('expired').sentence, 'This token has expired or was revoked.');
  assert.equal(jira('unreachable').sentence, 'Could not reach jira.example.com from this Rancher. Nothing was saved. If it is behind a VPN, connect the VPN first.');
  assert.equal(connectionCheckOutcome('agent', { state: 'refused' }).sentence, 'That code was not accepted. Codes are single use; open the sign-in page again.');
  assert.equal(connectionCheckOutcome('vpn', { state: 'refused' }).sentence, 'The VPN rejected the username, password or code.');
  assert.equal(jira('refused').canSave, false);
});

// ── Section 6: the hint, and the metadata kept beside a value (criteria 15, S-4, S-5) ───────────────────

test('after save a token is its last four characters and anything else is "Saved"; the metadata cannot hold a value', () => {
  assert.equal(connectionHint('last4', WHOLE), '••••xxxx');
  assert.equal(connectionHint('saved', 'hunter2-example'), 'Saved');
  assert.equal(connectionHint('last4', 'short'), 'Saved', 'a short value shows no characters at all');
  assert.equal(connectionHint('last4', ''), '');
  const raw = connectionMetaWrite('', 'github', {
    identity: '@octocat', hint: WHOLE, scopes: ['repo'], checkedAt: '2026-11-28T12:00:00Z', value: WHOLE, token: WHOLE,
  });

  assert.ok(!raw.includes('EXAMPLE'), 'a hint that is not one of the two shapes is dropped, and no other field is kept');
  const kept = connectionMetaWrite(raw, 'github', { identity: '@octocat', hint: '••••a1b2', checkedAt: '2026-11-28T12:00:00Z' });

  assert.deepEqual(connectionMetaRead(kept).github, { identity: '@octocat', hint: '••••a1b2', checkedAt: '2026-11-28T12:00:00Z' });
  assert.deepEqual(connectionMetaRead(connectionMetaWrite(kept, 'github', null)), {});
  assert.deepEqual(connectionMetaRead('not json'), {});
});

// ── Section 4: Settings → Connections (criteria 16, 17, 18, 21) ───────────────────────────────────────

test('Connections\' rows: status in words, the second line in its order, one split button whose face fits the status', () => {
  const connected = connectionRow('github', {
    set: true, meta: { identity: '@octocat', hint: '••••a1b2', checkedAt: '2026-11-28T09:00:00Z' }, extra: ['Commits as Mona Lisa <octocat@example.com>'], now: NOW,
  });

  assert.equal(connected.statusText, 'Connected');
  assert.equal(connected.tone, 'done');
  assert.deepEqual(connected.line, ['@octocat', 'Commits as Mona Lisa <octocat@example.com>']);
  assert.equal(connected.face.label, 'Edit');
  assert.deepEqual(connected.caret.filter((r) => r.label).map((r) => r.label), ['Check now', 'Remove', 'Open GitHub\'s token page', 'Change commit author and agent credit']);
  const expiring = connectionRow('github', { set: true, meta: { identity: '@octocat', checkedAt: '2026-11-28T09:00:00Z', expiresAt: '2026-12-02T00:00:00Z' }, now: NOW });

  assert.equal(expiring.statusText, 'Expires Dec 2');
  assert.equal(expiring.face.label, 'Edit');
  assert.deepEqual(expiring.line, ['@octocat'], 'and the date is said once');
  const broken = connectionRow('github', { set: true, problem: 'GitHub did not accept this token.', meta: {}, now: NOW });

  assert.equal(broken.statusText, 'Needs attention');
  assert.equal(broken.tone, 'attention', 'never the error tone on a row');
  assert.equal(broken.line[0], 'GitHub did not accept this token.');
  // Saved and never checked is said so, in the neutral tone, with no identity and no "Checked" (the PM's grade, #16).
  const unchecked = connectionRow('jira', { set: true, meta: { identity: 'Mona Lisa (mona)', hint: '••••a1b2' }, extra: ['jira.example.com'], now: NOW });

  assert.deepEqual([unchecked.statusText, unchecked.tone, unchecked.face.label], ['Saved, not checked yet', 'secondary', 'Edit']);
  assert.deepEqual(unchecked.line, ['jira.example.com']);
  assert.deepEqual(connectionRow('vpn', { set: true, meta: { hint: 'Saved' }, now: NOW }).line, [], 'no "Saved" beside "Saved, not connected"');
  assert.equal(connectionRow('vpn', { set: true, meta: {}, now: NOW }).statusText, 'Saved, not connected', 'the VPN is checked by connecting it');
  const passed = connectionRow('jira', { set: true, meta: { identity: 'Mona Lisa (mona)', hint: '••••a1b2', checkedAt: '2026-11-28T11:59:30Z' }, now: NOW });

  assert.deepEqual([passed.statusText, passed.line[0]], ['Connected', 'Mona Lisa (mona)']);
  const none = connectionRow('figma', { set: false, now: NOW });

  assert.deepEqual([none.statusText, none.face.label, none.caret.length, none.line.length], ['Not connected', 'Connect', 0, 0]);
  assert.equal(none.use, CONNECTIONS.figma.why, 'the row says what the sheet says it is for');
  const noAddress = connectionRow('jira', { set: false, admin: false, settings: {}, now: NOW });

  assert.equal(noAddress.face.label, 'Connect', 'a missing address is set in the sheet, never a note for somebody else');
});

test('the groups: in use first in section 3\'s order, the rest folded, GitHub alone outside the fold when nothing is connected', () => {
  const empty = connectionGroups({}, { now: NOW, admin: true });

  // Claude Code is never folded either: no agent starts without it (2026-12-01b, N8).
  assert.deepEqual(empty.yours.map((r) => r.id), ['github', 'agent']);
  // The SUSE lab connections are a group of their own, never in the fold (the fresh-install test, C7).
  assert.deepEqual(empty.fold.map((r) => r.id), CONNECTION_ORDER.filter((id) => !['github', 'agent'].includes(id) && !['jira', 'confluence', 'vpn', 'registry'].includes(id)));
  assert.deepEqual(empty.lab.map((r) => r.id), ['jira', 'confluence', 'vpn', 'registry']);
  const some = connectionGroups({ figma: { set: true }, github: { set: true } }, { now: NOW });

  assert.deepEqual(some.yours.map((r) => r.id), ['github', 'agent', 'figma']);
  assert.ok(!some.fold.some((r) => r.id === 'github'));
  assert.deepEqual(some.shared.map((r) => r.id), [], 'no address rows: Jira and Confluence are at fixed addresses');
  const shared = connectionGroups({ browser: { set: true, meta: { identity: '@octocat' } } }, { settings: { jiraBase: 'https://jira.example.com' }, now: NOW });

  assert.deepEqual(shared.shared.find((r) => r.id === 'browser').caret.map((r) => r.label), ['Check now', 'Sign out', 'Open GitHub\'s sessions page']);
});

test('a destructive confirm is drawn in the destructive color: Remove, Sign out and Revoke (the person, 2026-11-28)', () => {
  assert.match(read('components/SplitButton.vue'), /validator: \(v\) => \['', 'primary', 'secondary', 'danger'\]\.includes\(v\)/);
  assert.match(read('components/SplitButton.vue'), /\.split-btn__secondary\.split-btn__danger \{\n\s+border-color: var\(--status-error/);
  assert.match(read('components/connect/ConnectSheet.vue'), /:variant="removing \? 'danger' : 'primary'"/);
  assert.match(read('components/connect/ConnectionsSection.vue'), /variant="danger"\n\s+:options="\[\{ id: 'revoke', label: 'Revoke' \}\]"/);
});

test('Remove says what stops and where to revoke, and that Dev cannot (criterion 18)', () => {
  assert.deepEqual(connectionRemoveText('github'), {
    title: 'Remove your GitHub token?', stops: 'My Work lists, pushes from your workspaces and Notes backup will stop.', revoke: { url: 'https://github.com/settings/tokens', label: 'github.com/settings/tokens' }, face: 'Remove', done: 'Removed. Revoke it at GitHub to finish.',
  });
  assert.equal(connectionRemoveText('browser').title, 'Sign out of github.com in your agents\' browser?');
  assert.equal(connectionRemoveText('made-token', { token: { name: 'Workspace lte-issue-12345' } }).stops, 'The workspace lte-issue-12345 loses its access to this Rancher until you open it again.');
  assert.equal(connectionRemoveText('jira', { settings: { jiraBase: 'https://jira.example.com' } }).revoke.url, 'https://jira.example.com/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens');
});

test('the tokens Dev made on the person\'s behalf are listed by what uses them, theirs only (criterion 22)', () => {
  const made = connectionMadeTokens([
    { id: 'token-aaaaa', userId: 'user-me', description: 'Extension Studio agent terminal', expiresAt: '2026-11-28T21:00:00Z', created: '2026-11-28T09:00:00Z' },
    { id: 'token-bbbbb', userId: 'user-me', description: 'dev workspace lte-issue-12345', expiresAt: '', created: '2026-11-26T09:00:00Z' },
    { id: 'token-ccccc', userId: 'user-me', description: 'share lte-pr-222: fetches the workspace build', expiresAt: '2026-12-28T09:00:00Z' },
    { id: 'token-ddddd', userId: 'user-other', description: 'dev workspace lte-theirs' },
    { id: 'token-eeeee', userId: 'user-me', description: 'kubectl on my laptop' },
  ], 'user-me', NOW);

  assert.deepEqual(made.map((t) => [t.name, t.endText]), [['Agent drawer', 'Ends in 9 hours'], ['Workspace lte-issue-12345', 'No end date'], ['Share of lte-pr-222', 'Ends Dec 28']]);
  assert.deepEqual(made[1].line, ['Rancher token', 'Used by this workspace only', 'Made Nov 26']);
});

// ── Section 7: one item per credential that stopped working, none for one never saved (criteria 1, 20, 21) ─

test('the inbox has no GitHub item before it is connected, and one Replace it when a saved token stops working', () => {
  const step = (state, detail = '') => ({
    checked: true, canAct: true, steps: [{ id: 'github', state, detail }], phase: 'ready',
  });
  const ids = (s) => inboxItems({ install: { phase: 'ready', checked: true }, setup: s, now: NOW }).map((i) => i.id);

  assert.ok(!ids(step('todo')).some((id) => /github/.test(id)), 'never connected is not a problem to report');
  const failed = inboxItems({ install: { phase: 'ready', checked: true }, setup: step('failed', 'Your GitHub token stopped working (it was revoked or has expired).'), now: NOW });
  const item = failed.filter((i) => /github/.test(i.id));

  assert.equal(item.length, 1);
  assert.equal(item[0].title, 'Your GitHub token stopped working (it was revoked or has expired).');
  assert.equal(item[0].action.label, 'Replace it');
  const warn = inboxItems({
    install: { phase: 'ready', checked: true }, setup: step('done'), connections: { meta: { github: { expiresAt: '2026-12-02T00:00:00Z' } }, set: ['github'] }, now: NOW,
  }).filter((i) => i.id === 'connection-github');

  assert.equal(warn.length, 1);
  assert.equal(warn[0].title, 'Your GitHub token expires on Dec 2.');
  assert.equal(warn[0].group, 'fyi');
  assert.equal(connectionInboxItem('github', { set: true, expiresAt: '2027-03-01T00:00:00Z', now: NOW }), null, 'no warning months ahead');
  assert.equal(connectionInboxItem('vpn', { set: true, problem: true }).title, 'Your VPN session ended.');
  assert.equal(connectionWidgetLine('github', 'todo'), 'Connect GitHub to see this.');
  assert.equal(connectionWidgetLine('github', 'failed'), 'GitHub is disconnected.');
});

// ── Section 1 and P-3: the first run asks GitHub only (criterion 1, decision D1) ──────────────────────

test('first run: GitHub is the one required step, the coding agent is not one, and it is not done before a sign-in', () => {
  const install = { checked: true, admin: true, phase: 'ready', devApiReachable: true, steps: [] };
  const none = setupStatusOf({
    install, keys: [], prefs: {}, read: true,
  });

  assert.deepEqual(none.steps.filter((s) => s.required && s.id !== 'cluster').map((s) => s.id), ['github']);
  assert.equal(none.ready, false);
  assert.equal(none.steps.find((s) => s.id === 'github').why, 'Connect GitHub to see the pull requests and issues waiting on you.');
  assert.equal(none.steps.find((s) => s.id === 'agent').state, 'todo', 'nobody has signed in');
  const connected = setupStatusOf({
    install, keys: ['GH_TOKEN'], github: { state: 'ok', login: 'octocat' }, prefs: {}, read: true,
  });

  assert.equal(connected.ready, true, 'no agent choice is needed to be set up');
  const broken = setupStatusOf({
    install, keys: ['GH_TOKEN'], github: { state: 'refused', fatal: true }, prefs: {}, read: true,
  });
  const github = broken.steps.find((s) => s.id === 'github');

  assert.deepEqual([github.state, github.label, github.detail], ['failed', 'GitHub is disconnected', 'Your GitHub token stopped working (it was revoked or has expired).']);
});

// ── Section 3.3: the first fix's confirmation ─────────────────────────────────────────────────────────

test('the author is proposed from the GitHub profile, with GitHub\'s noreply address when the email is private', () => {
  assert.deepEqual(connectionAuthorFrom({ login: 'octocat', id: 583231, name: 'Mona Lisa', email: null }), { name: 'Mona Lisa', email: '583231+octocat@users.noreply.github.com', login: 'octocat' });
  assert.deepEqual(connectionAuthorFrom({ login: 'octocat', id: 1, name: '', email: 'octocat@example.com' }), { name: 'octocat', email: 'octocat@example.com', login: 'octocat' });
  assert.deepEqual(connectionAuthorErrors({ name: ' ', email: 'nope' }), { name: 'Enter a name.', email: 'Enter an email address with an @.' });
  const sentence = connectionAuthorSentence({
    name: 'Mona Lisa', email: 'octocat@example.com', login: 'octocat', repo: 'rancher/dashboard',
  });

  assert.equal(`${ sentence.lead }${ sentence.who }${ sentence.mid }${ sentence.fork }${ sentence.tail }`, 'Commits from your workspaces will be authored as Mona Lisa <octocat@example.com> and pushed to your fork octocat/dashboard.');
  assert.equal(sentence.noFork, 'You do not have a fork of rancher/dashboard yet. Workbench will create octocat/dashboard on GitHub.');
});

// ── Section 3.9: the VPN profile, by count, never drawn ───────────────────────────────────────────────

test('a .ovpn profile is read for its servers, routes, CA and TLS key, and named by count', () => {
  const profile = ovpnParse([
    'client', 'proto udp', 'port 1194', 'remote vpn1.example.com', 'remote vpn2.example.com 443 tcp', 'route 10.0.0.0 255.0.0.0', 'route 192.168.0.0 255.255.0.0', 'route 172.16.0.0 255.240.0.0',
    '<ca>', '-----BEGIN CERTIFICATE-----', 'MIIBexample', '-----END CERTIFICATE-----', '</ca>', '<tls-auth>', 'example static key', '</tls-auth>',
  ].join('\n'));

  assert.deepEqual(profile.remotes, ['vpn1.example.com:1194/udp', 'vpn2.example.com:443/tcp']);
  assert.equal(profile.routes, 3);
  assert.equal(ovpnSummary(profile).sentence, 'Found 2 servers, 3 routes, a CA certificate and a TLS key.');
  assert.equal(ovpnStoreValues(profile).VPN_REMOTE, 'vpn1.example.com:1194/udp,vpn2.example.com:443/tcp');
  assert.equal(ovpnFirstHost(profile), 'vpn1.example.com');
  assert.equal(ovpnSummary(ovpnParse('client\nproto udp\n')).ok, false, 'a profile needs a server');
});

// ── P-6: each person's own (criterion 19) ─────────────────────────────────────────────────────────────

test('a placed caller is answered from their own store or not at all, never from somebody else\'s', () => {
  const store = (owner, data) => ({ metadata: { name: `dev-secrets-${ owner }` }, data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Buffer.from(v).toString('base64')])) });
  const items = [store('local---user-aaaaa', { GH_TOKEN: 'token-of-a' }), store('local---user-bbbbb', { JIRA_TOKEN: 'jira-of-b' })];

  assert.equal(secretFromList(items, 'GH_TOKEN', 'local---user-aaaaa'), 'token-of-a');
  assert.equal(secretFromList(items, 'GH_TOKEN', 'local---user-bbbbb'), '', 'B has no GitHub token and is not given A\'s');
  // Multi-user R2 (P2.15, I5): a call nobody can place is not given the only store either.
  assert.equal(secretFromList([items[0]], 'GH_TOKEN', ''), '', 'a call nobody can place has no store, not even the only one');
  for (const principal of ['local://user-aaaaa', 'github_user://12345678', `activedirectory_user://CN=${ 'x'.repeat(60) },OU=People`, '', 'UPPER_case://x']) {
    assert.equal(secretStoreOwnerName(principal), uiAggOwnerName(principal), principal);
  }
  assert.equal(secretOwnerForPerson(items, { username: 'user-bbbbb', extra: { principalid: ['github_user://999'] } }), 'local---user-bbbbb', 'their store, by any of their principals');
  assert.equal(secretOwnerForPerson(items, { username: 'user-ccccc', extra: {} }), 'local---user-ccccc', 'no store: their own name, so nothing is borrowed');
});

// ── P-5 from the cluster: the checks external-services-api makes ──────────────────────────────────────

test('the cluster\'s checks answer what the provider meant and never the value or the provider\'s words', async() => {
  const VALUE = 'EXAMPLEsecretVALUE';
  const respond = (status, body, headers = {}) => ({
    status, text: async() => (body === undefined ? '' : JSON.stringify(body)), headers: new Map(Object.entries(headers)),
  });
  const calls = [];
  const fetch = async(url, init) => {
    calls.push({ url, auth: init.headers.authorization || init.headers['x-figma-token'] || '' });
    if (/down\.example/.test(url)) {
      throw new TypeError('fetch failed');
    }
    if (/serverInfo/.test(url)) {
      return respond(200, { version: '9.12.4', message: `echo ${ VALUE }` });
    }
    if (/myself/.test(url)) {
      return init.headers.authorization === `Bearer ${ VALUE }` ? respond(200, { displayName: 'Mona Lisa', name: 'mona' }) : respond(401, { message: `bad ${ VALUE }` });
    }
    if (/user\/current/.test(url)) {
      return respond(200, { type: 'anonymous' });
    }
    if (/api\.figma\.com/.test(url)) {
      return respond(200, { handle: 'mona', email: 'mona@example.com' });
    }
    if (/api\.github\.com/.test(url)) {
      return respond(200, { login: 'octocat' }, { 'x-oauth-scopes': 'repo', 'github-authentication-token-expiration': '2026-12-05 10:00:00 UTC' });
    }

    return respond(404);
  };
  const svc = connectionCheckService({ fetch, settings: () => ({ jiraBase: 'https://jira.example.com', confluenceBase: 'https://wiki.example.com' }) });
  const jira = await svc.check({ id: 'jira', value: VALUE });

  assert.ok(Date.parse(jira.at), 'when it answered, by its own clock');
  delete jira.at;
  const answers = [
    [await svc.check({ id: 'jira-address', base: 'https://jira.example.com/' }), { state: 'ok', host: 'jira.example.com', version: '9.12.4' }],
    [jira, { state: 'ok', host: 'jira.example.com', identity: 'Mona Lisa (mona)', expiresAt: '' }],
    [await svc.check({ id: 'jira', value: 'EXAMPLEwrong' }), { state: 'refused', host: 'jira.example.com' }],
    [await svc.check({ id: 'jira', value: VALUE, base: 'https://down.example.com' }), { state: 'unreachable', host: 'down.example.com' }],
    [await svc.check({ id: 'confluence', value: VALUE }), { state: 'refused', host: 'wiki.example.com' }],
    [await svc.check({ id: 'figma', value: VALUE }), { state: 'ok', host: 'api.figma.com', identity: 'mona (mona@example.com)' }],
  ];

  for (const [got, want] of answers) {
    assert.deepEqual(got, want);
    assert.ok(!JSON.stringify(got).includes(VALUE));
  }
  const github = await svc.check({ id: 'github', value: VALUE });

  assert.equal(github.expiresAt, '2026-12-05T10:00:00.000Z', 'the cluster reads the expiry a browser cannot');
  assert.ok(calls.every((c) => !c.url.includes(VALUE)), 'the value travels in a header, never the address');
  await assert.rejects(() => svc.check({ id: 'aws', value: VALUE }), /Not a connection/);
  assert.equal(connectionCheckBase('http://jira.example.com'), '', 'https only');
  assert.equal(connectionCheckBase('https://user:pass@jira.example.com'), '');
});

test('the page\'s new writes reach dev-api through the aggregator, and both services serve them', () => {
  assert.ok(uiAggDevApiAllowed('POST', '/connections/check'));
  assert.ok(uiAggDevApiAllowed('POST', '/github/signin/signout'));
  assert.match(read('dev-api/server.mjs'), /\['POST', \/\^\\\/connections\\\/check\$\//);
  assert.match(read('ext-api/ext-http.mjs'), /\['POST', re\('\\\\\/connections\\\\\/check'\)/);
});

// ── S-1, S-2, S-7: one masked field for every secret (criterion 13; amendment C) ─────────────────────────

test('UiResultLine is one polite live region whose height is kept while it is empty', () => {
  const src = read('ui/base/UiResultLine.vue');

  assert.match(src, /role="status"\n\s+aria-live="polite"/);
  assert.match(src, /min-height: +20px;/);
  assert.doesNotMatch(src.slice(src.indexOf('<template>')), /UiBanner|UiToast/);
});

test('UiSecretInput is a password field marked data-secret, with autofill, spellcheck and the managers off, and no way to show it', () => {
  const src = read('ui/base/UiSecretInput.vue');
  const template = src.slice(src.indexOf('<template>'), src.indexOf('</template>'));

  assert.match(template, /type="password"/, 'amendment C: a CSS-masked text field hands its value to assistive technology');
  for (const attr of [':data-secret="connection"', 'autocomplete="off"', 'autocorrect="off"', 'autocapitalize="off"', 'spellcheck="false"', 'data-1p-ignore', 'data-lpignore', 'data-bwignore', '@copy="refuse"', '@cut="refuse"', '@dragstart="refuse"']) {
    assert.ok(template.includes(attr), attr);
  }
  assert.doesNotMatch(template, /:value=|placeholder|:title|reveal|icon-show|<textarea/, 'the value is a DOM property only, and nothing shows it again');
  assert.doesNotMatch(template, /name="(password|token|username)"/);
});

test('no page or component takes a secret in anything but UiSecretInput, and lint-ui refuses one that does', () => {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = `${ dir }/${ e.name }`;

      if (e.isDirectory()) {
        walk(rel);
      } else if (e.name.endsWith('.vue')) {
        files.push(rel);
      }
    }
  };

  walk('components');
  walk('pages');
  const found = files.flatMap((f) => secretInputIssues(read(f)).map((i) => `${ f }:${ i.line }`));

  assert.deepEqual(found, []);
  assert.equal(secretInputIssues('<UiInput type="password" />').length, 1);
  assert.equal(secretInputIssues('<UiInput :model-value="values.GH_TOKEN" />').length, 1);
  assert.equal(secretInputIssues('<LabeledInput label="Jira token" />').length, 1);
  assert.equal(secretInputIssues('<UiSecretInput connection="github" />').length, 0);
  assert.ok(SECRET_INPUT_KEYS.includes('GH_TOKEN'));
  const sheet = read('components/connect/ConnectSheet.vue');

  assert.match(sheet, /<UiSecretInput\n\s+v-else-if="secret\(field\)"/, 'the sheet draws every secret kind masked');
});

// ── P-5 and criterion 5: no field anywhere saves a credential unchecked ─────────────────────────────────

test('Settings holds no credential field: Connections replaced the token groups, and no eye shows a value', () => {
  const settings = read('pages/Settings.vue');

  assert.match(settings, /<ConnectionsSection \/>/);
  assert.doesNotMatch(settings, /LabeledInput|GLOBAL_SECRETS|toggleShow|secretValue|Create cloud credential|newCred/);
  const section = read('components/connect/ConnectionsSection.vue') + read('components/connect/ConnectionRow.vue');

  assert.doesNotMatch(section, /<UiTextarea|LabeledInput/);
  assert.match(section, /<UiSecretInput\n\s+v-if="isSecret\(field\)"/, 'inline secret fields in ConnectionRow use UiSecretInput');
  assert.doesNotMatch(section, /Rancher login password|RANCHER_PASSWORD/);
  for (const gone of ['components/SecretPromptModal.vue', 'components/QuickSetupModal.vue', 'components/setup/GithubStep.vue', 'components/setup/SetupPromptModal.vue', 'components/setup/AgentStep.vue']) {
    assert.ok(!fs.existsSync(path.join(PKG, gone)), `${ gone } is gone: the sheet is the one ask`);
  }
  const sheet = read('components/connect/ConnectSheet.vue');

  assert.match(sheet, /outcome\.state === 'ok' && \(outcome\.canSave \|\| outcome\.signedIn\)/, 'a save follows an accepted check');
  assert.match(sheet, /if \(this\.closed \|\| !outcome\) \{\n\s+return;/, 'an answer after Not now saves nothing');
});

// ── Criterion 23: no stale words ──────────────────────────────────────────────────────────────────────

// An organization's own names (its VPN's, its hosts) are the personal-data guard's to find (no-personal-data.test.mjs):
// written here, they would be the thing it refuses.
test('nothing in the product says "add it in Settings" or "Settings → VPN"', () => {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = dir ? `${ dir }/${ e.name }` : e.name;

      if (e.isDirectory()) {
        if (!['node_modules', 'tests', '.shell', 'assets', 'l10n'].includes(e.name)) {
          walk(rel);
        }
      } else if (/\.(vue|ts|mjs)$/.test(e.name) && !/generated/.test(e.name)) {
        files.push(rel);
      }
    }
  };

  walk('');
  const hits = files.filter((f) => /add (it|one) in Settings|Settings → VPN/i.test(read(f)));

  assert.deepEqual(hits, []);
  assert.doesNotMatch(read('my-work-standing.mjs'), /in Settings/);
  assert.equal(connectionLooksSecret(`please use ${ WHOLE }`), true);
  assert.equal(connectionLooksSecret('a plain sentence'), false);
});

// ── The PM's grade, round 2 ─────────────────────────────────────────────────────────────────────────

test('a workspace runs on its own person\'s Rancher token only: never one minted for, or handed over by, somebody else (#22)', () => {
  const owners = wsTokenOwnerMap({
    items: [
      { metadata: { name: 'lte-a1', labels: { 'dev.rancher.io/owner': 'local---user-aaaaa' } } },
      { metadata: { name: 'lte-a2', labels: { 'dev.rancher.io/owner': 'local---user-aaaaa' } } },
      { metadata: { name: 'lte-b1', labels: { 'dev.rancher.io/owner': 'local---user-bbbbb' } } },
      { metadata: { name: 'lte-old', labels: {} } },
    ],
  });
  const dirs = ['lte-a1', 'lte-a2', 'lte-b1', 'lte-old', 'lte-gone'];

  assert.deepEqual(wsTokenOwnerSources('lte-b1', dirs, owners), [], 'B\'s workspace never tries A\'s');
  assert.deepEqual(wsTokenOwnerSources('lte-a1', dirs, owners), ['lte-a2'], 'A\'s tries A\'s other workspaces only');
  assert.deepEqual(wsTokenOwnerSources('lte-old', dirs, owners), [], 'a workspace nobody is known to own borrows from nobody');
  assert.equal(wsTokenOwnerMayHand('local---user-aaaaa', 'local---user-bbbbb'), false, 'B\'s page cannot hand A\'s workspace a token');
  assert.equal(wsTokenOwnerMayHand('local---user-aaaaa', ''), false, 'nor a caller who cannot be placed');
  assert.equal(wsTokenOwnerMayHand('local---user-aaaaa', 'local---user-aaaaa'), true);
  // Multi-user phase 2 (P2.4): nobody's workspace is handed a token by anybody's page; the owners migration names its owner.
  assert.equal(wsTokenOwnerMayHand('', 'local---user-bbbbb'), false, 'an unowned workspace from nobody');
  const server = read('dev-api/server.mjs');

  assert.match(server, /for \(const dir of wsTokenOwnerSources\(workspace, workspaceDirs\(\) \|\| \[\], owners\)\) \{/);
  assert.match(server, /if \(!wsTokenOwnerMayHand\(owned\?\.metadata\?\.labels\?\.\['dev\.rancher\.io\/owner'\], await secretOwnerOf\(req\)\.catch\(\(\) => ''\)\)\) \{\n\s+throw failure\(403/);
  assert.match(server, /if \(!wsTokenOwnerMayHand\(claimed\?\.metadata[^\n]+\n\s+return \{\n\s+name: m\[1\], claimed: false/);
  assert.doesNotMatch(server, /for \(const dir of workspaceDirs\(\) \|\| \[\]\) \{\n\s+try \{\n\s+const file = path\.join\(WORKSPACES_ROOT, dir, '\.env'\)/, 'no scan of everybody\'s tokens is left');
});

test('AWS: the networks EC2 answered through Rancher, the account as its last four, the default VPC first and preselected (#12)', () => {
  const xml = '<DescribeVpcsResponse xmlns="x"><vpcSet><item><vpcId>vpc-0a1</vpcId><ownerId>012345678901</ownerId><isDefault>true</isDefault></item>'
    + '<item><vpcId>vpc-0b2</vpcId><ownerId>012345678901</ownerId><tagSet><item><key>Name</key><value>lab</value></item></tagSet><isDefault>false</isDefault></item></vpcSet></DescribeVpcsResponse>';
  const found = connectionAwsVpcs(xml);

  assert.equal(found.account, '012345678901');
  assert.deepEqual(connectionAwsChoices(found.vpcs), [{ value: 'default', label: 'Use the region\'s default VPC' }, { value: 'vpc-0b2', label: 'lab' }]);
  assert.equal(connectionSuccess('aws', { account: found.account, region: 'us-west-2' }), 'Connected to AWS account ••••8901 in us-west-2.');
  assert.equal(connectionAwsVpcs('<Response><Errors><Error><Code>AuthFailure</Code></Error></Errors></Response>'), null, 'a refusal is not a check that passed');
  assert.equal(connectionAwsRefusal(401, '<Code>AuthFailure</Code>').sentence, 'AWS did not accept this key.');
  assert.match(connectionAwsRefusal(403, '<Code>UnauthorizedOperation</Code>').sentence, /add ec2:DescribeVpcs to its policy/);
  const connect = read('connect.ts');

  assert.match(connect, /if \(!found \|\| !found\.account\) \{\n\s+await forget\(\);/, 'a key AWS refused does not stay as a credential');
  assert.match(connect, /'X-Api-CattleAuth-Header': `awsv4 credID=\$\{ credential \}`/);
  assert.match(read('components/connect/ConnectSheet.vue'), /if \(this\.aws\?\.credential && this\.aws\.made && !this\.saved\) \{\n\s+forgetAwsCredential/, 'nor one checked and then not saved, unless Rancher held it already');
  // A credential Rancher already holds (step 1's reuse, and Check now on the row) is asked about the same way, and
  // only read: nothing made, changed or deleted, and its carry says so for Not now.
  const reuse = connect.slice(connect.indexOf('export async function checkAwsReuse('), connect.indexOf('\n}\n', connect.indexOf('export async function checkAwsReuse(')));

  assert.match(reuse, /await awsNetworks\(credential, region\);/);
  assert.match(reuse, /credential, region, vpcs: found\.vpcs, made: false,/);
  assert.doesNotMatch(reuse, /method:|devFetch\(/);
  const start = connect.slice(connect.indexOf('export async function awsAskStart('), connect.indexOf('\n}\n', connect.indexOf('export async function awsAskStart(')));

  assert.doesNotMatch(start, /method:/, 'the start of the ask reads only');
  assert.match(connect, /\} else if \(id === 'aws'\) \{\n\s+outcome = await checkAwsSaved\(store\.AWS_NETWORK \|\| ''\);/);
  assert.match(connect, /return checkAwsReuse\(credential, String\(network\.region \|\| start\.region\)\);/);
});

test('the first fix is confirmed on every way a fix starts (#7), and an agent\'s fix asks the person (#7)', () => {
  assert.match(read('components/WorkspaceRail.vue'), /requireSetup\(\['github', 'agent', 'author'\], `Fixing #\$\{ this\.issue \}[^`]*`, \{ repo: this\.repo \}\)/);
  assert.match(read('components/WorkspacePr.vue'), /requireSetup\(\['github', 'agent', 'author'\], `Fixing #\$\{ number\.value \}'s checks/);
  assert.match(read('components/CreateWorkspaceModal.vue'), /requireSetup\(\['github', 'author'\]/);
  assert.match(read('home/run-action.ts'), /if \(COMMITS\.includes\(id\) && !\(await requireAuthor\(repo\)\)\)/, 'the issue list, Next up\'s card and a pasted link go through runAction');
  // Start doc commits too, to the docs repository: its author and fork are that repository's (docs-work.mjs).
  assert.match(read('home/next-up-run.ts'), /\['fix', 'fix-ci', 'alert-fix', 'doc'\]\.includes\(id\) && !\(await requireAuthor\(id === 'doc' \? docsRepo : repo\)\)/);
  assert.match(read('setup-status.ts'), /if \(need === 'author'\) \{\n\s+if \(!await requireAuthor\(ctx\.repo/);
  assert.equal(CREDENTIAL_ASK_SERVICES.author, 'GIT_EMAIL');
  assert.match(read('dev-api/server.mjs'), /if \(authorOwner && \(!name \|\| !email\)\) \{\n\s+credentialAskNote\(\{\n\s+service: 'author'/);
  assert.match(read('secret-prompt.ts'), /author: +\{ id: 'author' \}/);
});

test('the agent\'s sign-in opens by itself at its first start, once per prompt, for whoever is looking (#6)', () => {
  const q = read('components/chat/ChatQuestion.vue');

  assert.match(q, /const isClaudeLogin = computed\(\(\) => \(props\.dialog\.kind === 'login' \|\| props\.dialog\.kind === 'code'\) && \(props\.dialog\.cli \|\| 'claude'\) === 'claude'\);/);
  assert.match(q, /if \(isClaudeLogin\.value && !askedByItself\.has\(key\) && !askState\.open && !signinAsk\.open\) \{\n\s+askedByItself\.add\(key\);\n\s+signIn\(\);/);
  assert.match(q, /await askAgentSignin\(\{\n\s+url: +props\.dialog\.url \|\| '',/, 'in the one sign-in sheet, with this pane\'s page');
  assert.doesNotMatch(q, /isAdmin|installState|\.admin\b/, 'nothing here asks whether the person is an administrator');
  // Since multi-user R1 only the agent's own person sees the row, and only their work runs on it (multiuser-p2-agent-own).
  assert.equal(CONNECTIONS.agent.why, 'Your conversations, fixes and reviews run on it.');
});

test('a conversation GitHub refused asks one question and carries on once the token is replaced (#20)', () => {
  assert.deepEqual(credentialWaits('remote: Invalid username or password.\nfatal: Authentication failed for \'https://github.com/o/r.git/\'').map((w) => w.service), ['github']);
  assert.deepEqual(credentialWaits('gh: Bad credentials (HTTP 401)').map((w) => w.service), ['github']);
  assert.deepEqual(credentialWaits('all good').length, 0);
  const wait = read('components/chat/CredentialWait.vue');

  assert.match(wait, /GitHub is disconnected\. Replace your token to continue\./);
  assert.match(wait, /await ask\('github', \{ mode: 'replace'/);
  const pane = read('components/ChatPane.vue');

  assert.match(pane, /out\[key\] = out\[key\]\.filter\(\(w\) => latestByService\[w\.service\] === key\);/, 'one card, on the latest message');
  assert.match(pane, /@connected="credentialReplaced"/);
  assert.match(pane, /conversation\.send\(\);/);
});

test('the daily check and the week\'s warning: when each is due, and what a refusal leaves for the inbox (#21)', () => {
  const day = CONNECTION_CHECK_EVERY_MS;

  assert.deepEqual(connectionDailyDue({}, ['github', 'jira', 'vpn'], 0, NOW), ['github', 'jira'], 'never run: every saved credential a check exists for');
  assert.deepEqual(connectionDailyDue({}, ['github'], NOW - day / 2, NOW), [], 'once a day');
  assert.deepEqual(connectionDailyDue({ jira: { checkedAt: new Date(NOW - 60_000).toISOString() } }, ['jira', 'figma'], 0, NOW), ['figma'], 'not what was checked today');
  const refused = inboxItems({
    install: { phase: 'ready', checked: true }, setup: { checked: true, canAct: true, steps: [{ id: 'github', state: 'done' }] }, connections: { meta: { jira: { problem: 'Jira did not accept this token.' } }, set: ['jira'] }, now: NOW,
  }).filter((i) => i.id === 'connection-jira');

  assert.deepEqual(refused.map((i) => [i.group, i.title, i.action.label]), [['needs', 'Your Jira token stopped working (it was refused).', 'Replace it']]);
  assert.equal(connectionRow('jira', { set: true, problem: 'Jira did not accept this token.', meta: {}, now: NOW }).statusText, 'Needs attention');
  assert.match(read('pages/DevShell.vue'), /this\.stopDaily = pageVisit\(\)\.onVisit\(\(\) => \{\n\s+dailyCheck\(\)/, 'on a person\'s visit only');
});

test('the drawer says its token ended there, once, and the inbox does not (sign-off F)', () => {
  const panel = read('components/AgentPanel.vue');

  assert.match(panel, /message="Reopen this panel to continue\."/);
  assert.match(panel, /if \(await agentCredentialGone\(\)\.catch\(\(\) => false\)\) \{\n\s+this\.tokenEnded = true;/);
  assert.match(panel, /this\.tokenFirst = setTimeout\(look, 30_000\);/, 'looked at soon after opening, not only five minutes in');
  // The Secret missing altogether is the token gone too (the PM's pre-release fix); another failed read is not.
  const cred = read('credential.ts');
  const gone = cred.slice(cred.indexOf('export async function agentCredentialGone('), cred.indexOf('\n}\n', cred.indexOf('export async function agentCredentialGone(')));

  assert.match(gone, /devFetch\(path\)\.then\(\(\) => false, \(e: any\) => Number\(e\?\.status\) === 404\);\n\n\s+if \(absent\) \{\n\s+return true;/);
  assert.match(gone, /return !!held && \(held\.missing \|\| held\.expired\);/);
  const items = inboxItems({
    install: { phase: 'ready', checked: true }, credential: { expired: true, expiresAt: '2026-11-28T11:00:00Z' }, now: NOW,
  });

  assert.ok(!items.some((i) => i.id === 'credential'));
});

test('before GitHub is connected, its widgets count nothing and Dependabot is not drawn (#1)', () => {
  assert.match(read('components/home/HomeFrame.vue'), /if \(GITHUB_WIDGETS\.includes\(this\.widget\.type\) && \(github === 'todo' \|\| github === 'failed'\)\) \{\n\s+return null;/);
  assert.match(read('pages/MyWork.vue'), /\(connected \|\| w\.type !== 'dependabot'\)/);
});

// ── The PM's pre-release fixes ──────────────────────────────────────────────────────────────────────

test('the coding agent and the browser session name their account, as GitHub\'s row does', () => {
  assert.equal(connectionAccountShown('mona.lisa@example.com'), 'mo•••@example.com', 'an email keeps two characters and its domain');
  assert.equal(connectionAccountShown('m@example.com'), 'm•••@example.com');
  assert.equal(connectionAccountShown('Mona Lisa'), 'Mona Lisa', 'a name the CLI recorded is shown as it is');
  assert.equal(connectionAccountShown(''), '');
  const agent = connectionRow('agent', { set: true, meta: { identity: connectionAccountShown('mona.lisa@example.com'), checkedAt: '2026-11-28T11:59:30Z' }, now: NOW });

  assert.deepEqual([agent.statusText, agent.line[0]], ['Connected', 'mo•••@example.com']);
  // On the login, the account health read, masked (connectionAgentFacts since how new conversations connect, 2026-12-15).
  assert.match(read('connect.ts'), /const agent = connectionAgentFacts\(facts\.agentClaude \|\| \{\}, facts\.agentCheckedAt \|\| new Date\(\)\.toISOString\(\)\);/);
  assert.match(read('components/connect/ConnectionsSection.vue'), /agentClaude: +health\?\.cli\?\.claude \|\| \{\},/);
  const browser = connectionSharedRow('browser', { set: true, meta: { identity: '@octocat', checkedAt: '2026-11-28T11:59:30Z' }, now: NOW });

  assert.deepEqual(browser.line, ['@octocat']);
  // dev-api names the session's login from GitHub's own cookie (a release brings it; the page already shows it).
  assert.match(read('dev-api/server.mjs'), /const login = signedIn \? String\(mine\.find\(\(c\) => c\.name === 'dotcom_user'\)\?\.value \|\| ''\)/);
  assert.match(read('dev-api/server.mjs'), /return \{\n\s+signedIn,\n\s+login,\n\s+reachable: true,/);
});

test('AWS step 1: a region chosen for the person from this Rancher\'s own AWS, and its credentials by name to use again, none picked', () => {
  assert.equal(connectionAwsRegionGuess(['eu-west-1', 'us-east-2', 'eu-west-1'], 'us-west-2'), 'eu-west-1', 'the region its AWS uses most');
  assert.equal(connectionAwsRegionGuess(['ap-south-1', 'eu-west-1'], ''), 'ap-south-1', 'a tie goes to the first seen');
  assert.equal(connectionAwsRegionGuess(['', 'nonsense'], 'ca-central-1'), 'ca-central-1', 'else the cluster\'s own');
  assert.equal(connectionAwsRegionGuess([], ''), 'us-east-1', 'else AWS\'s default, not a region of ours');
  assert.ok(connectionAwsRegionValid('us-gov-west-1') && connectionAwsRegionValid('eu-central-1'));
  assert.ok(!connectionAwsRegionValid('us-west') && !connectionAwsRegionValid('https://ec2.example.com/'));
  assert.ok(CONNECTION_AWS_REGIONS.every((r) => connectionAwsRegionValid(r.value) && r.detail));
  assert.deepEqual(connectionAwsReuseChoices([]), [], 'nothing held: no choice drawn');
  assert.deepEqual(connectionAwsReuseChoices([{ id: 'cattle-global-data:cc-aaaaa', name: 'lab key' }]), [
    { value: '', label: 'A new access key' }, { value: 'cattle-global-data:cc-aaaaa', label: 'lab key' },
  ]);
  assert.equal(connectionSuccess('aws', { account: '012345678901' }), 'Connected to AWS account ••••8901 in us-east-1.');
  assert.deepEqual(CONNECTIONS.aws.steps[0].fields.map((f) => f.key), ['AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']);
  const sheet = read('components/connect/ConnectSheet.vue');

  assert.match(sheet, /awsReuse: +'',/, 'no credential preselected');
  assert.match(sheet, /if \(this\.awsReuse\) \{\n\s+await this\.reuseAws\(region\);/);
  assert.match(sheet, /outcome = await checkAwsReuse\(this\.awsReuse, region\);/, 'a reused credential is checked before anything is saved');
  assert.match(sheet, /checkAws\(String\(this\.values\.AWS_ACCESS_KEY_ID \|\| ''\)\.trim\(\), value, String\(this\.values\.AWS_REGION \|\| ''\)\.trim\(\)\)/);
  assert.match(sheet, /if \(!connectionAwsRegionValid\(region\)\) \{\n\s+this\.fail\('Choose a region, such as us-east-1\.'\);/);
});

test('Get set up\'s heading: "Last step · Connect GitHub" when GitHub is the one step left, so it agrees with P2\'s "Dev is installed."', () => {
  const step = (id, state, required = true) => ({ id, state, required });

  assert.equal(setupCardTitle('Get set up', [step('cluster', 'done'), step('github', 'todo')]), 'Last step · Connect GitHub');
  assert.equal(setupCardTitle('Get set up', [step('github', 'todo'), step('agent', 'todo')]), 'Get set up · 2 steps');
  assert.equal(setupCardTitle('Get set up', [step('github', 'failed')]), 'Get set up');
  assert.equal(setupCardTitle('Get set up', [step('github', 'done'), step('agent', 'todo')]), 'Get set up · 1 step');
  assert.equal(setupCardTitle('Get set up', [step('github', 'done'), step('jira', 'todo', false)]), 'Get set up');
  assert.match(read('components/home/HomeFrame.vue'), /setupCardTitle\(this\.widget\.title, home\.setup\?\.steps\)/);
});

test('GitHub OAuth app and Share certificates rows in Settings → Connections for provisioning Ranchers and shares', () => {
  assert.equal(connectionRancherOauthOutcome('short', '0123456789012345678901234567890123456789').state, 'refused');
  assert.equal(connectionRancherOauthOutcome('Ov23exampleClientId', 'short').state, 'refused');
  const oauthOk = connectionRancherOauthOutcome('Ov23exampleClientId', '0123456789012345678901234567890123456789');

  assert.equal(oauthOk.state, 'ok');
  assert.equal(oauthOk.canSave, true);
  assert.equal(oauthOk.sentence, 'Saved GitHub OAuth app Ov23exampleClientId.');

  assert.equal(connectionCertEmailOutcome('not-an-email').state, 'refused');
  const emailOk = connectionCertEmailOutcome('certs@example.com');

  assert.equal(emailOk.state, 'ok');
  assert.equal(emailOk.canSave, true);
  assert.equal(emailOk.sentence, 'Certificates will use certs@example.com.');

  const groups = connectionGroups({
    'rancher-oauth': { set: true, meta: { identity: 'Ov23exampleClientId', hint: '••••6789', extra: 'From this Rancher\'s GitHub login', fromRancher: true } },
  }, { admin: true, now: NOW });
  const oauthRow = groups.shared.find((r) => r.id === 'rancher-oauth');
  const certRow = connectionSharedRow('cert-email', { set: true, meta: { identity: 'certs@example.com' }, admin: true, now: NOW });

  assert.equal(oauthRow.statusText, 'Connected');
  assert.deepEqual(oauthRow.line, ['Ov23exampleClientId']);
  assert.equal(oauthRow.face.label, 'Edit');
  assert.deepEqual(oauthRow.caret.map((c) => c.label), ['Check now', 'Open GitHub\'s OAuth Apps page']);
  assert.equal(oauthRow.canView, true);
  assert.equal(oauthRow.sourceUrl, 'https://github.com/settings/developers');
  assert.deepEqual(groups.services.map((g) => g.id), ['github', 'agent', 'suse-lab'], 'Jira and Confluence have no address rows: unconnected, they are in the SUSE lab group (C7); Claude Code is never folded (N8)');
  assert.deepEqual(connectionGroups({ 'rancher-oauth': { set: true } }, { admin: true, now: NOW, lab: false }).services.map((g) => g.id), ['github', 'agent'], 'and nowhere while it is off');
  assert.equal(certRow.statusText, 'Connected');
  assert.equal(certRow.face.label, 'Edit');

  assert.match(read('setup-status.ts'), /if \(need === 'aws'\) \{\n\s+if \(!await requireAws\(\)\)/);
  assert.match(read('setup-status.ts'), /if \(need === 'rancher-oauth'\) \{\n\s+if \(!await requireRancherOauth\(\)\)/);
  assert.match(read('setup-status.ts'), /if \(need === 'cert-email'\) \{\n\s+if \(!await requireCertEmail\(\)\)/);
  assert.match(read('ranchers.ts'), /requireSetup\(\['aws', 'rancher-oauth'\]/);
  assert.match(read('previews.ts'), /requireSetup\(\['cert-email'\]/);
  assert.match(read('components/DevSidebar.vue'), /item\?\.kind === 'rancher' && !await requireSetup\(\['aws', 'rancher-oauth'\]/);
  assert.match(read('pages/Settings.vue'), /id="instance-admins"/);
  assert.match(read('pages/Settings.vue'), /saveClusterSetting\('instanceAdminOrgs'/);
  assert.deepEqual(credentialWaits('RANCHER_EC2_CREDENTIAL must name a cattle-global-data secret').map((w) => w.service), ['aws']);
  assert.deepEqual(credentialWaits('github login SKIPPED: the parent has no clientId/secret to copy').map((w) => w.service), ['rancher-oauth']);
  assert.deepEqual(credentialWaits('No Let\'s Encrypt account email is set').map((w) => w.service), ['cert-email']);
});

// ── One source for the sheet and Settings (the person, 2026-11-30) ──────────────────────────────────────

test('Settings → Connections draws each row from the sheet\'s own name, sentence and fields, so the two cannot drift', () => {
  const settings = { jiraBase: 'https://jira.example.com', confluenceBase: 'https://wiki.example.com' };
  const groups = connectionGroups({ github: { set: true }, jira: { set: true }, browser: { set: true }, 'rancher-oauth': { set: true } }, { settings, now: NOW });
  const rows = [...groups.yours, ...groups.fold, ...groups.lab, ...groups.shared];

  assert.ok(rows.length >= CONNECTION_ORDER.length);
  for (const row of rows) {
    const def = connectionOf(row.id, { settings });

    assert.equal(row.name, def.name, row.id);
    assert.ok(def.title.toLowerCase().includes(def.name.toLowerCase()), `${ row.id }: the sheet's heading "${ def.title }" names the row "${ def.name }"`);
    assert.equal(row.use, def.why, `${ row.id }: the row's sentence is the sheet's`);
    assert.ok(!('tooltip' in row) && !('unlocks' in row), `${ row.id }: no second description`);
    const sheetLabels = def.steps.flatMap((step) => step.fields).map((f) => `${ f.key }:${ f.label }`);

    for (const field of row.fields || []) {
      assert.ok(sheetLabels.includes(`${ field.key }:${ field.label }`), `${ row.id }: ${ field.key } is labeled as in the sheet`);
    }
  }
  assert.deepEqual(connectionInlineFields('jira').map((f) => f.label), ['Paste the token']);
  const row = read('components/connect/ConnectionRow.vue');

  assert.match(row, /v-if="row\.use"[\s\S]{0,160}\{\{ row\.use \}\}/, 'the row draws the sentence');
  assert.doesNotMatch(row, /row\.tooltip/);
});

test('Jira and Confluence are at fixed addresses: no address ask, no address row, and never a note for somebody else', () => {
  const sheet = read('components/connect/ConnectSheet.vue');

  assert.deepEqual([devSettingsFrom().jiraBase, devSettingsFrom().confluenceBase], [DEV_SETTINGS_FIXED.jiraBase, DEV_SETTINGS_FIXED.confluenceBase], 'unset, the fixed servers');
  assert.ok(Object.values(DEV_SETTINGS_FIXED).every((base) => /^https:\/\/(jira|confluence)\.[a-z]+\.com$/.test(base)), 'SUSE\'s, over https');
  assert.equal(devSettingsFrom({ jiraBase: 'https://jira.example.com/' }).jiraBase, 'https://jira.example.com', 'the ConfigMap still overrides');
  assert.equal(devSettingsFrom({}, { DEV_CONFLUENCE_BASE: 'https://wiki.example.com' }).confluenceBase, 'https://wiki.example.com', 'and the env');
  assert.ok(!CONNECTIONS['jira-address'] && !CONNECTIONS['confluence-address'], 'no address ask');
  assert.ok(!('address' in CONNECTIONS.jira) && !('address' in CONNECTIONS.confluence));
  assert.doesNotMatch(sheet, /withAddress|addressMissing|current\.address/, 'no address step');
  assert.doesNotMatch(sheet + read('connections.mjs') + read('components/connect/ConnectionsSection.vue') + read('connect.ts'), /noteOnly|connectionAdminNote|Copy a note for your administrator|mode: 'note'|jira-address|confluence-address/);
  assert.match(read('secret-prompt.ts'), /ask\(service\.id, reason \? \{ why: reason \} : \{\}\)/, 'the caller\'s reason reaches the sheet');
});

test('one GitHub ask: the commit author comes from the token\'s account, and nothing is asked before the first fix', () => {
  const connect = read('connect.ts');

  assert.match(connect, /const emails = await githubTokenRead\(token, '\/user\/emails'\);/);
  assert.match(connect, /out\.GIT_NAME = outcome\.author\.name;\n\s+out\.GIT_EMAIL = outcome\.author\.email;/);
  assert.match(connect, /out\.AGENT_ATTRIBUTION = CONNECTION_ATTRIBUTION\.default;/);
  assert.doesNotMatch(connect.slice(connect.indexOf('export async function requireAuthor')), /^\s+return await ask\('author'/m, 'the first fix asks nothing');
  assert.match(read('secret-prompt.ts'), /if \(service\?\.id === 'author'\) \{\n\s+return requireAuthor\(''\);/);
  const profile = { login: 'mona', id: 42, name: 'Mona Lisa', email: '' };

  assert.deepEqual(connectionAuthorFrom(profile, [{ email: 'mona@example.com', primary: true, verified: true, visibility: 'public' }]), { name: 'Mona Lisa', email: 'mona@example.com', login: 'mona' });
  assert.equal(connectionAuthorFrom(profile, [{ email: 'mona@example.com', primary: true, verified: true, visibility: 'private' }]).email, '42+mona@users.noreply.github.com', 'a private primary: the noreply address, never GH007');
  assert.equal(connectionAuthorFrom(profile, [{ email: 'mona@example.com', primary: true, verified: false }]).email, '42+mona@users.noreply.github.com', 'an unverified one is not used');
  assert.equal(connectionAuthorFrom(profile).email, '42+mona@users.noreply.github.com', 'no email list: the noreply address');
});
