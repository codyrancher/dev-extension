// A button pressed twice while the setup check before its write is still reading (the first press on a page just opened):
// the reply was posted twice as the person, and two conversations started. One press is one write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/** A `<script setup>` function by name, its outer names given in `deps`. */
function setupFunction(file, name, deps) {
  const src = read(file);
  const at = src.indexOf(`\nasync function ${ name }(`);

  assert.ok(at >= 0, name);
  const code = stripTypeScriptTypes(src.slice(at + 1, src.indexOf('\n}\n', at) + 2));

  return new Function(...Object.keys(deps), `${ code }\nreturn ${ name };`)(...Object.values(deps));
}

/** A component's method by its head, to call on a stand-in `this`. */
function method(file, head, deps) {
  const src = read(file);
  const at = src.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, head);

  return new Function(...Object.keys(deps), `return ({ ${ src.slice(at + 5, src.indexOf('\n    },\n', at) + 6) } })["${ /(\w+)\(/.exec(head)[1] }"];`)(...Object.values(deps));
}

/** The setup check, held until `open(answer)`. */
function gate() {
  const waiting = [];

  return {
    requireSetup: () => new Promise((resolve) => { waiting.push(resolve); }),
    open:         (answer) => waiting.splice(0).forEach((resolve) => resolve(answer)),
  };
}

const ref = (value) => ({ value });

/** Press twice behind the gate, open it, and answer how many writes went; then once more with the gate refusing. */
async function twice(g, press, writes, idle) {
  const both = [press(), press()];

  g.open(true);
  await Promise.all(both);
  assert.equal(writes.length, 1, 'two presses, one write');
  assert.equal(idle(), true, 'free again');
  const refused = press();

  g.open(false);
  await refused;
  assert.equal(writes.length, 1, 'refused: none');
  assert.equal(idle(), true, 'and free again');
}

test('a reply on a thread', async() => {
  const g = gate();
  const writes = [];
  const replySending = ref(false);
  const replyDraft = ref('Thanks');
  const sendReply = setupFunction('components/pr/ThreadCard.vue', 'sendReply', {
    replyDraft, replySending, replyOpen: ref(true), requireSetup: g.requireSetup, c: ref({ id: 5, where: 'line' }), props: { pr: 7, repo: 'acme/app' }, emit: () => {},
    commentOnPr: async() => {}, replyToComment: async(...args) => { writes.push(args); },
  });

  await twice(g, () => { replyDraft.value = 'Thanks'; return sendReply(); }, writes, () => !replySending.value);
});

test('Fix checks with the agent, and a review, from the pull request view', async() => {
  for (const [name, flag, start] of [['triageCi', 'triaging', 'startCiTriage'], ['startReview', 'startingReview', 'startPrReview']]) {
    const g = gate();
    const writes = [];
    const busy = ref(false);
    const run = setupFunction('components/WorkspacePr.vue', name, {
      [flag]: busy, [start]: async() => { writes.push(name); return { conversation: { id: 'c', title: 't' } }; },
      requireSetup: g.requireSetup, conversations: ref([]), agentReady: async() => {}, number: ref(7), repo: ref('acme/app'), store: {}, props: { issue: 0, workspace: { name: 'w' } },
      editedTemplate: () => '', editedPrompt: () => '', actionsDoc: () => ({}), prVars: ref({}), finished: () => {}, toast: () => {},
      reviewLive: ref(false), reviewSession: ref(null), readRun: async() => {}, showReview: () => {}, sheetNarrow: ref(false), reviewSheet: ref(false), showReviewPanel: ref(false),
    });

    await twice(g, run, writes, () => !busy.value);
  }
});

test('a new conversation, a prompt sent and a review asked for again, on a workspace\'s page', async() => {
  const g = gate();
  const made = [];
  const sent = [];
  const asked = [];
  const it = {
    starting: false, busy: '', workspace: { name: 'w' }, unmarkMade: () => {}, loadConversations: async() => {}, showConversation: () => {}, refreshLive: async() => {},
    sendsTo: () => '', say: async(...args) => { sent.push(args); }, finished: () => {}, noteError: (e) => { throw e; },
  };
  const newConversation = method('components/WorkspaceRail.vue', 'async newConversation(cli = \'\', launch = {})', {
    requireSetup: g.requireSetup, whileHeld: (run) => run(), createConversation: async() => { made.push(1); return { id: 'c' }; }, updateWords: () => '', focusConversation: () => {}, agentNoteDownstream: () => false,
  });
  const sendPrompt = method('components/WorkspaceRail.vue', 'async sendPrompt(key, sent)', { requireSetup: g.requireSetup });

  await twice(g, () => newConversation.call(it), made, () => !it.starting);
  await twice(g, () => sendPrompt.call(it, 'prompt', { title: 'T', text: 'x' }), sent, () => !it.busy);
  const dialog = () => ({ picked: ['bea'], busy: false });
  const reviewers = { pr: 7, rerequesting: dialog(), askAgain: async(logins) => { asked.push(logins); } };
  const confirm = method('components/pr/Reviewers.vue', 'async confirmRerequest()', { requireSetup: g.requireSetup });

  await twice(g, () => { reviewers.rerequesting ||= dialog(); return confirm.call(reviewers); }, asked, () => !reviewers.rerequesting?.busy);
});
