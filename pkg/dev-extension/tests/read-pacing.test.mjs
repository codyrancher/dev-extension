// Asking a workspace's pod less often: the two small helpers as they are, and what is wired to them.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { everyWhileShown, sharedRead } from '../read-pacing.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('two asks while a read runs are one read, and the slower caller is not made to wait longer', async() => {
  let runs = 0;
  let land;
  const ask = sharedRead(() => {
    runs++;

    return new Promise((resolve) => {
      land = resolve;
    });
  }, 1000);
  const first = ask('w');

  await Promise.resolve();

  const second = ask('w');

  await new Promise((resolve) => setImmediate(resolve));
  land('branch');
  assert.deepEqual(await Promise.all([first, second]), ['branch', 'branch']);
  assert.equal(runs, 1);
});

test('the memo counts from the landing, lasts its window, and is per key', async() => {
  mock.timers.enable({ apis: ['Date'], now: 1000 });
  try {
    let runs = 0;
    const ask = sharedRead(async(key) => {
      runs++;
      // A read that takes longer than the window does not use the window up.
      mock.timers.tick(5000);

      return `${ key }${ runs }`;
    }, 1000);

    assert.equal(await ask('a'), 'a1');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await ask('a'), 'a1');
    mock.timers.tick(999);
    assert.equal(await ask('a'), 'a1');
    assert.equal(await ask('b'), 'b2');
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(1000);
    assert.equal(await ask('a'), 'a3');
  } finally {
    mock.timers.reset();
  }
});

test('a failure is not remembered, and neither is what was forgotten', async() => {
  let runs = 0;
  const ask = sharedRead(async() => {
    runs++;
    if (runs === 1) {
      throw new Error('the pod was busy');
    }

    return runs;
  }, 60_000);

  await assert.rejects(ask('w'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await ask('w'), 2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await ask('w'), 2);
  ask.forget('w');
  assert.equal(await ask('w'), 3);
});

function fakeDocument() {
  const listeners = new Set();

  return {
    visibilityState: 'visible',
    addEventListener:    (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn),
    change(state) {
      this.visibilityState = state;
      listeners.forEach((fn) => fn());
    },
    listeners,
  };
}

test('the beat runs while shown, rests while hidden, and catches up once on return', () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 0 });
  try {
    const doc = fakeDocument();
    let runs = 0;
    const stop = everyWhileShown(() => runs++, 60_000, doc);

    mock.timers.tick(60_000);
    assert.equal(runs, 1, 'a beat while shown');

    doc.change('hidden');
    mock.timers.tick(10 * 60_000);
    assert.equal(runs, 1, 'nothing for ten minutes hidden');

    doc.change('visible');
    assert.equal(runs, 2, 'one read on return');
    mock.timers.tick(59_999);
    assert.equal(runs, 2, 'and the beat started over, so no second read straight after it');
    mock.timers.tick(1);
    assert.equal(runs, 3);

    doc.change('hidden');
    mock.timers.tick(10_000);
    doc.change('visible');
    assert.equal(runs, 3, 'back within the beat: nothing is owed');
    mock.timers.tick(50_000);
    assert.equal(runs, 4, 'and the beat is where it was');

    stop();
    mock.timers.tick(10 * 60_000);
    doc.change('hidden');
    doc.change('visible');
    assert.equal(runs, 4, 'stopped means stopped');
    assert.equal(doc.listeners.size, 0);
  } finally {
    mock.timers.reset();
  }
});

test('the wiring: the branch read is shared and the beats that exec rest when hidden', () => {
  const rail = source('components/WorkspaceRail.vue');
  const railReads = source('workspace-rail.ts');

  assert.match(railReads, /const readBranch[^=]*= sharedRead\(readBranchNow, BRANCH_FRESH_MS\)/);
  assert.match(railReads, /tried\('branch', readBranch\(workspace\)\)/);
  assert.doesNotMatch(rail, /setInterval\(\(\) => this\.refreshEvidence/);
  assert.match(rail, /everyWhileShown\(\(\) => this\.refreshEvidence\(\), EVIDENCE_MS\)/);
  assert.match(rail, /stopEvidenceBeat\?\.\(\)/);
  // An agent that has just stopped may have just committed, and the column should see it.
  assert.match(rail, /now !== 'working'\) \{\s+forgetBranch\(this\.workspace\.name\)/);

  assert.match(source('components/WorkspaceShare.vue'), /everyWhileShown\(\(\) => this\.refresh\(\), REFRESH_MS\)/);
  assert.match(source('components/WorkspaceReview.vue'), /everyWhileShown\(\(\) => refresh\(\), REFRESH_MS\)/);
  assert.match(source('pages/WorkspaceDetail.vue'), /visibilityState !== 'hidden' && Date\.now\(\) - this\.devPausedAt/);
});

test('the wiring: the dev server is read once as tools arrive, and the rail shares that read', () => {
  const tools = source('components/WorkspaceTools.vue');
  const watcher = tools.slice(tools.indexOf('this.stopTools = watch('), tools.indexOf('{ every: 20000 }'));

  assert.doesNotMatch(watcher, /readOwn/);
  assert.match(tools, /Promise\.all\(\[this\.read\(\), this\.readShares\(\), this\.readOwn\(\)\]\)/);
  assert.match(source('workspace-tools.ts'), /const DEV_SERVER_FRESH_MS = 10_000;/);
  assert.match(source('components/WorkspaceRail.vue'), /this\.devServer = await devServerState\(this\.workspace\.name\)/);
});

test('a rebuild is published whether or not the page is on show', () => {
  const share = source('components/WorkspaceShare.vue');
  const follow = share.slice(share.indexOf('refetchWhenBuilt(kind, hostedOn) {'), share.indexOf('async remove(kind, done)'));

  assert.match(follow, /rebuildPreview\(/);
  assert.doesNotMatch(follow, /visibilityState|everyWhileShown/);
});

test('the conversations strip\'s + has dev-api prepare the workspace before its pane starts', () => {
  // One call since step A4b: dev-api makes it, prepares the workspace and then starts the pane
  // (conversationCreate in dev-api/server.mjs, which refactor-stepA4b.test.mjs runs).
  const text = source('components/WorkspaceRail.vue');
  const start = text.slice(text.indexOf('async newConversation('), text.indexOf('async closeLive('));

  assert.match(start, /await createConversation\(\{\s+\.\.\.launch, workspace: this\.workspace\.name, cli: holder, start: true, prepare: true,\s+\}\);/);
  assert.doesNotMatch(start, /requestWorkspace\(|prepareWorkspaceNow\(|startPaneDetached\(/);
});

test('the Tools bar has one Static site share entry, which opens the list of everything shared', () => {
  const tools = source('components/WorkspaceTools.vue');
  const entries = tools.slice(tools.indexOf('    entries() {'), tools.indexOf('    opened() {'));

  assert.match(entries, /this\.sharesEntry,/, 'one entry for the shares');
  assert.doesNotMatch(entries, /shareRows\.map/, 'not one per share');
  assert.match(tools, /label:\s+'Static site share'/);
  // The list: both of this panel's sites, and every one an agent made, each with its own actions.
  const panel = tools.slice(tools.indexOf('v-else-if="opened.shares"'), tools.indexOf('v-else-if="opened.self"'));

  assert.match(panel, /v-for="site in shareRows"/);
  assert.match(panel, /v-for="a in agentMade"/);
  for (const act of ['rebuild(site.kind)', 'unshare(site.kind)', 'picking = site.kind']) {
    assert.ok(panel.includes(act), act);
  }
});

test('one discussion panel: a finding, a pull request\'s thread and a Jira conclusion are discussed in the same component', () => {
  const rail = source('components/WorkspaceRail.vue');
  const jira = source('components/JiraTriage.vue');

  assert.match(jira, /<CommentDiscussion[\s\S]{0,200}:conclusion="\{ bug, recommendation \}"/, 'the conclusion uses the panel');
  assert.doesNotMatch(jira, /StudioTerminal|sayInConversation|placeholder="Say something into the discussion/, 'not a pane and an input line of its own');
  assert.match(jira, /v-if="!editing"[\s\S]{0,400}Edit[\s\S]{0,400}Discussing' : 'Discuss'/, 'Edit and Discuss under the conclusion, as under a finding');
  // A thread is drawn by ThreadCard, in the rail and in the pull request view alike.
  const card = source('components/pr/ThreadCard.vue');

  assert.match(card, /lives="thread"/, 'a thread on GitHub is discussed in the panel too');
  assert.match(card, /data-testid="dev-thread-discuss"/);
  assert.match(source('components/review/FindingsSection.vue'), /<ThreadCard[\s\S]{0,800}@discuss="onDiscuss"/, 'the findings section draws the cards');
  assert.match(rail, /<FindingsSection[\s\S]{0,1200}@discuss="setDiscussing"/, 'and the rail keeps which are open');
  assert.match(source('workspace-link.mjs'), /\/\^Discuss \(comment\|reply\|draft\|thread\) #/, 'and is found again after a reload');
  assert.match(rail, /const comment = discussionKey\(c\.title\);/);
});

test('findings are posted together, from the sheet\'s footer, once every one is marked good (findings-header.md §2)', () => {
  const findings = source('review-findings.ts');
  const section = source('components/review/FindingsSection.vue');

  assert.match(findings, /export const FINDINGS_SECTIONS = \['findings', 'findings-so-far'\];/, 'both findings sections');
  assert.match(findings, /all: live\.length, good, ready: live\.length > 0 && good === live\.length, skipped: findings\.length - live\.length,/, 'a skipped finding is out of play');
  // Until then the footer's one button goes to the next one to go; then it posts, after asking.
  assert.match(section, /decide\(id = ''\) \{\n\s+const post = \/\^post:\(\.\+\)\$\/\.exec\(String\(id \|\| ''\)\);\n\n\s+if \(id === SHIP_WITHOUT\.id\) \{\n\s+this\.shipWithout\(\);\n\n\s+return;\n\s+\}\n\s+if \(!this\.tally\?\.ready\) \{\n\s+this\.toNextToGo\(\);/);
  assert.match(section, /`Post \$\{ t\.all \} finding\$\{ t\.all === 1 \? '' : 's' \}` : `Mark \$\{ t\.all - t\.good \} more to post`/);
  assert.match(section, /title: {8}`Post \$\{ n \} finding\$\{ n === 1 \? '' : 's' \} to #\$\{ this\.prNumber \}\?`/);
  // Onboarding P4 (R27, signoff 4): the message is the effect line, what GitHub will record.
  assert.match(section, /message: {6}`\$\{ postEffectLine\(verdict, n, this\.prNumber\) \} There's no unposting\.`/);
  assert.match(section, /this\.\$emit\('posted', await postFindings\(this\.prNumber, this\.repo, event\), 'findings-posted'\);/, 'one review with every finding on it');
  // In the host sheet's pinned footer, never under the pager.
  assert.match(section, /<UiModalHead :footer="footerShown \|\| linksInFoot">\n\s+<template #footer>/);
  assert.match(section, /footerShown\(\) \{\n\s+return !!this\.tally && !\(this\.findings && !this\.findings\.all\);/, 'no footer once every finding is skipped');
  // The rail's Actions row posts through the same call.
  assert.match(source('components/WorkspaceRail.vue'), /this\.notice = await postFindings\(this\.status\.pr, this\.repo, event, note\);/);
});

test('a review\'s findings go out from one split button: "Mark N more to post", then "Post N findings · <verdict>", the other verdicts in its caret', () => {
  const rail = source('components/WorkspaceRail.vue');
  const section = source('components/review/FindingsSection.vue');
  const findings = source('review-findings.ts');
  const verdicts = findings.slice(findings.indexOf('export const FINDING_VERDICTS = ['), findings.indexOf('];', findings.indexOf('export const FINDING_VERDICTS = [')));

  // The person, 2026-11-27: "The action should be a split button". No radios.
  assert.doesNotMatch(section, /UiRadioGroup|dev-findings-verdict/);
  assert.match(section, /<UiSplitButton\n\s+v-else-if="footerShown"\n\s+ref="decide"\n\s+:options="\[decideFace\]"\n\s+:value="decideFace\.id"\n\s+:menu="decideMenu"/);
  assert.match(section, /return \{ id: `post:\$\{ this\.verdictNow \}`, label: `Post \$\{ t\.all \} finding\$\{ t\.all === 1 \? '' : 's' \} · \$\{ verdictWords\(this\.verdictNow\) \}` \};/, 'the stage\'s verdict on its face');
  assert.match(section, /label: `Post as \$\{ v\.id === 'postComments' \? 'comments' : v\.label \}`, disabled: true, what: `Mark the other \$\{ left \} good first`, description: postEffect\(v\.id, t\.all\),/, 'waiting on the rest, and saying why');
  assert.match(section, /return \[\.\.\.this\.verdicts\.filter\(\(v\) => v\.id !== this\.verdictNow\)/, 'the caret never repeats the face');
  assert.match(section, /:variant="c\.status === 'approved' \? 'success' : 'primary'"/, 'Mark good turns green once marked');
  assert.match(verdicts, /id: 'requestChanges', label: 'Ask for changes', event: 'REQUEST_CHANGES'/);
  assert.match(verdicts, /id: 'shipWithComments', label: 'Ship it with comments', event: 'APPROVE'/);
  assert.match(verdicts, /id: 'postComments', label: 'Post comments', event: 'COMMENT'/);
  assert.doesNotMatch(verdicts, /openApprove/, 'an approval with nothing said would leave the findings behind');
  // The verdict preselected is the stage's own, as on the Actions row, and not the last one picked.
  assert.match(rail, /findingVerdict\(\) \{\n\s*const primary = this\.actionsFor\('you'\)\.find\(\(a\) => a\.isPrimary\)\?\.run;/);
  assert.match(rail, /:verdict="findingVerdict"/);
});

test('the actions row has no Focus, no second Full review and no Demo the change', () => {
  const rail = source('components/WorkspaceRail.vue');
  const skills = source('workspace-rail.ts');

  assert.doesNotMatch(rail, /label: 'Focus', run: 'openFocus'/);
  assert.doesNotMatch(skills, /label: 'Demo the change'/);
  assert.doesNotMatch(skills, /label: 'Full review', skill: 'my-pr-full-review'/, 'the stage\'s own primary is the review');
});

test('"For review" ends with the linked pull requests and issues, as buttons that open on GitHub', () => {
  const rail = source('components/WorkspaceRail.vue');
  const linked = rail.slice(rail.indexOf('    linkedItems() {'), rail.indexOf('    actionRow() {'));

  assert.match(linked, /closingRefs\(body, this\.repo\)/, 'a review: the issues its pull request closes');
  assert.ok(linked.includes('/^PR #\\d+/.test(link.label)'), 'a fix: the pull request it became');
  // ── workspace design (2026-11-27) ── the review links are WorkspaceLinks, fed the rail's linked items.
  const row = source('components/WorkspaceLinks.vue');

  assert.match(rail, /:linked="linkedItems"/);
  assert.ok(row.indexOf('v-for="link in linked"') > row.indexOf("$emit('open', link.section)"), 'after the sections');
  assert.match(row, /<UiLinkAction\n\s+v-for="link in linked"\n\s+:key="link\.key"\n\s+:href="link\.url"/);
  assert.match(source('ui/base/UiLinkAction.vue'), /target="_blank"\n\s+rel="noopener noreferrer"/);
});

test('the nav and the workspace page read one live status store, and neither keeps a copy', () => {
  const statuses = source('workspace-status.ts');
  const sidebar = source('components/DevSidebar.vue');
  const rail = source('components/WorkspaceRail.vue');

  assert.match(statuses, /export const workspaceStatusStore = reactive\(\{/, 'one reactive store');
  assert.doesNotMatch(statuses, /statusesChanged|onStatusesChanged/, 'nothing to listen to: the store is the news');
  assert.match(statuses, /workspaceStatusStore\.agents = workspaceAgents\(/, 'agent states land in it too');

  // The sidebar's rows: computed from the store, never assigned.
  assert.match(sidebar, /statuses\(\) \{[\s\S]{0,200}knownStatus\(workspace\?\.name \|\| ''\)/);
  assert.doesNotMatch(sidebar, /this\.statuses = |seedStatuses|onStatusesChanged/);

  // The page: the same, with what the name alone says until the store has it.
  assert.match(rail, /status\(\) \{\n\s*return knownStatus\(this\.workspace\.name\) \|\| this\.provisional;/);
  assert.doesNotMatch(rail, /this\.status = /, 'no copy on the page either');
  // What a moved stage or a stopped agent used to do after the page's own read, it does on any write.
  assert.match(rail, /'status\.stage'\(now, before\) \{/);
  assert.match(rail, /'status\.agent'\(now, before\) \{\n\s*if \(before === 'working' && now !== 'working'\)/);
});
