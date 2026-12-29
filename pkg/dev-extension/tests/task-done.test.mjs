// "After completing the task it should be removed from the next up" (nextup-done-removal.md): each completing write in a
// workspace says so once, as `dev:task-done` on window (task-done.ts), only after it succeeded, never from automation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const after = (text, start, end) => text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start)));

test('the helper: one event name, one detail shape, nothing from an automated tab', () => {
  const helper = read('task-done.ts');

  assert.match(helper, /export const TASK_DONE_EVENT = 'dev:task-done';/);
  assert.match(helper, /export interface TaskDone \{\n\s+task: TaskDoneKind;\n\s+workspace\?: string;\n\s+repo\?: string;\n\s+number\?: number;\n\s+conversation\?: string;\n\}/);
  for (const kind of ['read', 'answered', 'replied', 'findings-posted', 'replies-sent', 'review-submitted', 'merged', 'marked-ready', 'reviewers-requested', 'ci-rerun', 'agent-started']) {
    assert.match(helper, new RegExp(`\\| '${ kind }'`), kind);
  }
  assert.match(helper, /if \(typeof window === 'undefined' \|\| !detail\?\.task \|\| automationOf\(window\)\) \{\n\s+return;/);
  assert.match(helper, /window\.dispatchEvent\(new CustomEvent\(TASK_DONE_EVENT, \{ detail: clean \}\)\);/);
});

test('read: only once the read mark was written (a click, Enter or Space, typing), on a visit', () => {
  const reads = read('conversation-reads.ts');

  assert.match(reads, /writing\.set\(key, writeRead\(id, at\)\.then\(\(wrote\) => \{\n\s+if \(wrote\) \{\n\s+taskDone\(\{ \.\.\.where, conversation: id, task: 'read' \}\);/);
  assert.match(reads, /if \(!id \|\| !at \|\| !pageVisit\(\)\.visited\(\)\) \{\n\s+return Promise\.resolve\(false\);/, 'a blocked write says nothing');
  assert.match(read('components/WorkspaceRail.vue'), /markConversationRead\(id, String\(this\.convRows\[id\]\?\.changedAt \|\| ''\), \{ workspace: this\.workspace\?\.name \|\| '', repo: this\.repo, number: this\.status\?\.pr \|\| 0 \}\);/);
  assert.match(read('components/code/CodeDiscussion.vue'), /markConversationRead\(current\.value, String\(row\.value\?\.changedAt \|\| ''\), \{ workspace: props\.workspace \}\);/);
});

test('answered and replied: after the pane took it, never on a refused send or a choice that pressed nothing', () => {
  const chat = read('chat-conversation.ts');
  const send = after(chat, '  async function send(', '  /** The pictures of a draft that has been sent');
  const choose = after(chat, '  async function choose(option', '  async function pressChoice(');

  assert.match(send, /await answerOther\(text\);[\s\S]{0,200}taskDone\(\{ conversation: paneId\.value, task: 'answered' \}\);/);
  assert.match(send, /await say\(text\);[\s\S]{0,500}if \(!isCommand\) \{\n\s+taskDone\(\{ conversation: paneId\.value, task: replied \? 'answered' : 'replied' \}\);\n\s+\}\n\s+\} catch \(e: any\) \{\n\s+unsent\(\);/, 'inside the try, after the send: a throw skips it');
  assert.match(choose, /let pressed = false;/);
  assert.match(choose, /\} catch \(e: any\) \{\n\s+pressed = false;/);
  assert.match(choose, /\} finally \{\n\s+if \(pressed\) \{\n\s+taskDone\(\{ conversation: paneId\.value, task: 'answered' \}\);/);
  assert.match(choose, /error\.value = 'That question is not what the terminal shows right now[^\n]*\n\n\s+return;/, 'nothing pressed, nothing said');
});

test('findings posted, replies sent, a review submitted, merged, marked ready, reviewers asked, CI rerun, an agent started', () => {
  const rail = read('components/WorkspaceRail.vue');
  const pr = read('components/WorkspacePr.vue');
  const section = read('components/review/FindingsSection.vue');

  // The rail's own (the Actions row's) posting, and the walk's, which the pull request view hears as `posted` (the
  // rail draws no findings section since their sheet went, 2026-12-06).
  assert.match(rail, /this\.notice = await postFindings\(this\.status\.pr, this\.repo, event, note\);\n\s+this\.taskFinished\('findings-posted'\);/);
  assert.doesNotMatch(rail, /findingsPosted|@posted=/);
  assert.match(section, /this\.\$emit\('posted', await postFindings\(this\.prNumber, this\.repo, event, note\), 'findings-posted'\);/, 'only after the post resolved');
  assert.match(section, /if \(done\.sent\) \{\n\s+taskDone\(\{ task: 'replies-sent'/);
  assert.match(section, /if \(done\.rerequested\?\.length\) \{\n\s+taskDone\(\{ task: 'reviewers-requested'/);
  assert.match(rail, /const \{ notice \} = await shipWithoutComments\(pr, this\.repo, live, \{[\s\S]{0,600}\}\);\n\n\s+this\.taskFinished\('review-submitted'\);/, 'the Actions row\'s Approve, after the approval');
  assert.match(rail, /if \(runs\) \{\n\s+this\.taskFinished\('ci-rerun'\);/, 'nothing failed, nothing rerun, nothing said');
  assert.match(rail, /await mergePr\(pr, this\.repo, way, seen\)\.finally\(\(\) => \{\n\s+this\.merging = false;\n\s+\}\);\n\s+this\.taskFinished\('merged'\);/);
  assert.match(rail, /if \(!done\.ok\) \{\n\s+throw new Error\(done\.error\);\n\s+\}\n\s+this\.taskFinished\('marked-ready'\);/);
  assert.match(rail, /this\.taskFinished\('agent-started', conversation\?\.id \|\| ''\);/);
  // The rail no longer draws a reviewers picker: the pull request view's strip says it (pr-modal design §4.4).
  assert.doesNotMatch(rail, /@asked=|reviewersAsked/);
  assert.match(read('components/pr/Reviewers.vue'), /if \(!remove\) \{\n(\s+\/\/[^\n]*\n)*\s+this\.\$emit\('asked', login\);/, 'only after GitHub took the request');
  assert.match(pr, /await mergePr\(number\.value, repo\.value, way, seen\);\n\s+finished\('merged'\);/);
  // The pull request view: an approval, the findings posted and the checks re-run, each after its write; the replies
  // are sent by its tracker's FindingsSection, which says so itself (above).
  assert.match(pr, /const r = await approveWithNothing\(number\.value, repo\.value, note\);\n\n\s+finished\('review-submitted'\);/);
  // "Ship it without comments" from the findings: the section says which task it finished, and the view passes it on.
  assert.match(read('components/review/FindingsSection.vue'), /this\.\$emit\('posted', notice, 'review-submitted'\);/);
  assert.match(pr, /function findingsPosted\(notice: string, task: 'findings-posted' \| 'review-submitted' = 'findings-posted'\) \{\n\s+toast\(notice\);\n\s+finished\(task\);/);
  assert.match(pr, /@posted="findingsPosted"/);
  assert.match(pr, /const runs = await rerunPrCi\(number\.value, repo\.value\);\n\n\s+if \(runs\) \{\n\s+finished\('ci-rerun'\);/);
  assert.doesNotMatch(pr, /submitReview/, 'one implementation of each send: FindingsSection\'s');
  // Bar the joint post (findings and replies as comments, offered on every tab), which sends them itself and says so.
  assert.deepEqual(pr.match(/sendReplyDrafts\(/g), ['sendReplyDrafts('], 'the joint post\'s send is the only one here');
  assert.match(pr, /send: \(opts: Json\) => sendReplyDrafts\(number\.value, repo\.value, opts\),\n\s+\}\);\n\n\s+if \(done\.findings\) \{\n\s+finished\('findings-posted'\);\n\s+\}\n\s+if \(done\.replies\) \{\n\s+finished\('replies-sent'\);/);
  assert.match(pr, /finished\('agent-started', started\?\.conversation\?\.id \|\| ''\);/);
  assert.match(pr, /@asked="finished\('reviewers-requested'\)"/);
});
