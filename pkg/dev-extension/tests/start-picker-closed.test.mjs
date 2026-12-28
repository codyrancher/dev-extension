// "Where should this workspace run?" closed without a choice is the person's no. Every press on My Work that makes a
// workspace answers it as one: nothing was made, and the card or row that asked shows no error.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const ts = createRequire(import.meta.url)('typescript');
const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');

/** One of home/'s modules, with what it imports taken from `given` by name; a name not given is a function that says yes. */
async function load(file, given) {
  const js = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import\s*\{([^}]*)\}\s*from\s*'[^']+';$/gm, (whole, names) => names.split(',').map((n) => n.trim()).filter(Boolean)
      .map((n) => `const ${ n } = globalThis.__pickerGiven.${ n } ?? (() => true);`).join('\n'));

  assert.doesNotMatch(js, /^import\b/m, `${ file }: every import is given`);
  globalThis.__pickerGiven = given;

  return import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// ${ Math.random() }\n`).toString('base64') }`);
}

/** Both runners, over starts that all end in `thrown`. */
async function runners(thrown) {
  const fail = async() => {
    throw thrown;
  };
  const given = {
    ACTIONS:           { fix: { starts: true }, review: { starts: true }, 'jira-triage': { starts: true } },
    needsOf:           () => [],
    skillsGateCheck:   async() => '',
    startIssueFix:     fail,
    startPrReview:     fail,
    startJiraTriage:   fail,
    ensureWorkspace:   fail,
    homeStore:         () => ({}),
    homeRepo:          () => 'octo/dashboard',
    prWork:            () => ({ base: 'pr-8', context: { pr: 8 } }),
    actionsDoc:        () => null,
    editedTemplate:    () => '',
    ownPrRequest:      async() => null,
    actionForBug:      () => 'reproduce',
    jiraWorkspaceName: () => 'bug-1',
    NOT_PRESSED:       { ok: false, cancelled: true },
  };
  const rows = await load('home/run-action.ts', given);

  return { ...rows, ...await load('home/next-up-run.ts', { ...given, ...rows }) };
}

const card = {
  key: 'issue:octo/dashboard#5', subject: 'issue:octo/dashboard#5', task: 'issue-not-started', origin: 'issue', repo: 'octo/dashboard', number: 5, title: 'Issue five', data: {},
};
const row = { repo: 'octo/dashboard', number: 5, title: 'Issue five' };
const words = { title: 'My prompt', text: 'Do it.' };
const press = { type: 'click' };

/** Each way My Work makes a workspace, as its press runs it. */
const PRESSES = {
  'a card\'s start':                       (run) => run.startNextUp('fix', card, press),
  'a prompt of the person\'s on a card':   (run) => run.startNextUpPrompt(card, words, press),
  'Open workspace on a card':              (run) => run.makeNextUpWorkspace(card, press),
  'a row\'s start':                        (run) => run.runAction('issue', 'fix', row, {}),
  'a row\'s workspace without an agent':   (run) => run.runAction('issue', 'start-workspace', row, {}),
  'a prompt of the person\'s on a row':    (run) => run.runPromptAction('issue', row, {}, words),
};

test('the Rancher picker closed without a choice is a no, not an error, wherever My Work asked', async() => {
  const closed = await runners(Object.assign(new Error(''), { name: 'RancherPickCancelled' }));

  for (const [what, run] of Object.entries(PRESSES)) {
    assert.deepEqual(await run(closed), { ok: false, cancelled: true }, what);
  }
});

test('a start that failed says why, and a refused credential which one it was', async() => {
  const failed = await runners(new Error('HTTP 401: Bad credentials'));

  for (const [what, run] of Object.entries(PRESSES)) {
    assert.deepEqual(await run(failed), { ok: false, error: 'HTTP 401: Bad credentials', credential: 'github' }, what);
  }
  const bug = { key: 'BUG-1', summary: 'A bug' };

  assert.equal((await failed.runAction('jira', 'jira-triage', bug, {})).credential, 'jira', 'a bug\'s row');
  assert.equal((await failed.startNextUp('jira-triage', { ...card, data: { bug } }, press)).credential, 'jira', 'a bug\'s card');
});
