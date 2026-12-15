// Multi-user phase 2, P2.11's resolver (dev-api/person-defaults.mjs, builder D): a person's own defaults over the
// cluster's, over what shipped. A's routes and the wiring are tested in multiuser-p2-defaults-routes.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  personDefaultsFor, personDefaultsOwn, personDefaultsSkillsOf, PERSON_DEFAULTS_KEYS,
} from '../dev-api/person-defaults.mjs';
import { launchFor } from '../launch-options.mjs';
import { COMMENT_STYLE_DEFAULT } from '../comment-style.mjs';

const SOURCE = fileURLToPath(new URL('../dev-api/person-defaults.mjs', import.meta.url));
const A = { userId: 'u-aaaaa', moved: ['secrets', 'prefs', 'docs', 'automations'] };
const C = { userId: 'u-ccccc', moved: ['secrets', 'prefs', 'docs', 'automations'] };
const LEGACY = { userId: 'u-aaaaa', moved: [], legacy: true };

/** The cluster's documents and each person's own ConfigMaps, with every read of a private namespace kept. */
function site({ own = {} } = {}) {
  const reads = [];
  const cluster = {
    'comment-style':  { maxSentences: 3, noEmDash: false },
    'agent-defaults': { cli: 'claude', claude: { model: 'sonnet', effort: 'high', mode: '' }, agy: {} },
    actions:          { v: 1, contexts: { pr: ['review', 'merge'] }, edited: { review: { body: 'cluster review words' } }, custom: { tidy: { label: 'Tidy', kind: 'prompt', body: 'x' } } },
    prompts:          { answerFeedback: 'cluster answer', fixIssue: 'cluster fix' },
  };
  const skills = { skills: { 'pr-review': 'cluster SKILL.md' }, files: { 'pr-review/notes.md': 'cluster notes' }, version: '41' };
  const deps = {
    cluster:       async(kind) => structuredClone(cluster[kind] ?? null),
    clusterSkills: async() => structuredClone(skills),
    own:           async(namespace, name) => {
      reads.push(`${ namespace }/${ name }`);

      return own[`${ namespace }/${ name }`] ? structuredClone(own[`${ namespace }/${ name }`]) : null;
    },
  };

  return {
    reads, cluster, skills, deps, own,
  };
}

const aDefaults = (doc) => ({ metadata: { resourceVersion: '7' }, data: { [PERSON_DEFAULTS_KEYS['agent-defaults']]: JSON.stringify(doc) } });

test('A\'s own model wins for A\'s new conversation, and C gets the cluster default', async() => {
  const s = site({ own: { 'dev-u-u-aaaaa/defaults': aDefaults({ cli: 'claude', claude: { model: 'opus', effort: 'max', mode: '' }, agy: {} }) } });
  const { defaultsFor } = personDefaultsFor(s.deps);

  assert.equal(launchFor(await defaultsFor(A, 'agent-defaults')).model, 'opus');
  assert.equal(launchFor(await defaultsFor(A, 'agent-defaults')).effort, 'max');
  assert.equal(launchFor(await defaultsFor(C, 'agent-defaults')).model, 'sonnet');
  assert.equal(launchFor(await defaultsFor(C, 'agent-defaults'), { model: 'haiku' }).model, 'haiku', 'what the creator asks for still wins');
  assert.deepEqual(s.reads, ['dev-u-u-aaaaa/defaults', 'dev-u-u-aaaaa/defaults', 'dev-u-u-ccccc/defaults', 'dev-u-u-ccccc/defaults'], 'each reads their own place only');
});

test('mutation: resolve the cluster\'s over the person\'s own, and the model test fails', async() => {
  const text = fs.readFileSync(SOURCE, 'utf8').replace(/from '\.\.\/([\w-]+\.mjs)'/g, (_, file) => `from '${ pathToFileURL(fileURLToPath(new URL(`../${ file }`, import.meta.url))).href }'`);
  const mutated = text.replace('own || await deps.cluster(kind)', '(await deps.cluster(kind)) || own');

  assert.notEqual(mutated, text, 'the mutant is made');
  const mutant = await import(`data:text/javascript,${ encodeURIComponent(mutated) }`);
  const s = site({ own: { 'dev-u-u-aaaaa/defaults': aDefaults({ claude: { model: 'opus' } }) } });

  assert.equal(launchFor(await mutant.personDefaultsFor(s.deps).defaultsFor(A, 'agent-defaults')).model, 'sonnet', 'the mutant gives A the cluster\'s');
});

test('before Finish moves docs (the legacy person, an undone Finish), the cluster documents are the person\'s, and their own are not read', async() => {
  const s = site({ own: { 'dev-u-u-aaaaa/defaults': aDefaults({ claude: { model: 'opus' } }) } });
  const { defaultsFor, skillOverridesFor } = personDefaultsFor(s.deps);

  assert.equal((await defaultsFor(LEGACY, 'agent-defaults')).claude.model, 'sonnet');
  assert.equal((await defaultsFor(null, 'agent-defaults')).claude.model, 'sonnet', 'nobody: the cluster default');
  assert.equal((await defaultsFor({ userId: '../x', moved: ['docs'] }, 'agent-defaults')).claude.model, 'sonnet', 'not a user id');
  assert.equal((await skillOverridesFor(LEGACY)).version, '41');
  assert.deepEqual(s.reads, []);
});

test('a person scope is taken as a record is: moved(kind) says whether docs moved', () => {
  assert.equal(personDefaultsOwn({ userId: 'u-aaaaa', moved: (kind) => kind === 'docs' }), true);
  assert.equal(personDefaultsOwn({ userId: 'u-aaaaa', moved: (kind) => kind === 'prefs' }), false);
  assert.equal(personDefaultsOwn({ userId: 'u-aaaaa', moved: ['prefs'] }), false);
  assert.equal(personDefaultsOwn({ userId: '', moved: ['docs'] }), false);
});

test('comment style and actions are used whole: an action the person removed does not come back from the cluster\'s', async() => {
  const s = site({
    own: {
      'dev-u-u-aaaaa/defaults': {
        metadata: { resourceVersion: '9' },
        data:     {
          [PERSON_DEFAULTS_KEYS['comment-style']]: JSON.stringify({ maxChars: 400 }),
          [PERSON_DEFAULTS_KEYS.actions]:          JSON.stringify({ v: 1, contexts: { pr: ['merge'] }, edited: {}, custom: {} }),
        },
      },
    },
  });
  const { defaultsFor } = personDefaultsFor(s.deps);
  const mine = await defaultsFor(A, 'actions');

  assert.deepEqual(mine.contexts.pr, ['merge']);
  assert.equal(mine.edited.review, undefined, 'their edit taken back stays taken back');
  assert.equal(mine.custom.tidy, undefined, 'their removed action stays removed');
  assert.deepEqual((await defaultsFor(C, 'actions')).contexts.pr, ['review', 'merge']);
  assert.deepEqual(await defaultsFor(A, 'comment-style'), { ...COMMENT_STYLE_DEFAULT, maxChars: 400 });
  assert.equal((await defaultsFor(C, 'comment-style')).maxSentences, 3);
  assert.equal((await defaultsFor(C, 'comment-style')).noEmDash, false);
});

test('a document of theirs that is not one (not JSON, an array) is the cluster\'s; with neither, what shipped', async() => {
  const broken = { metadata: {}, data: { [PERSON_DEFAULTS_KEYS['comment-style']]: '{not json', [PERSON_DEFAULTS_KEYS.actions]: '[1,2]' } };
  const s = site({ own: { 'dev-u-u-aaaaa/defaults': broken } });
  const { defaultsFor } = personDefaultsFor(s.deps);

  assert.equal((await defaultsFor(A, 'comment-style')).maxSentences, 3);
  assert.deepEqual((await defaultsFor(A, 'actions')).contexts.pr, ['review', 'merge']);
  s.cluster['comment-style'] = null;
  s.cluster.actions = null;
  s.cluster['agent-defaults'] = null;
  assert.deepEqual(await defaultsFor(C, 'comment-style'), COMMENT_STYLE_DEFAULT);
  assert.deepEqual(await defaultsFor(C, 'actions'), {});
  assert.deepEqual(await defaultsFor(C, 'agent-defaults'), { cli: '', claude: { model: '', effort: '', mode: '' }, agy: { model: '', effort: '', mode: '' } });
  await assert.rejects(defaultsFor(A, 'layout'), /"layout" is not one of comment-style, agent-defaults, actions, prompts/);
});

test('prompts and skills are laid over the cluster\'s key by key; a key of theirs reset is the cluster\'s again', async() => {
  const own = {
    'dev-u-u-aaaaa/skills': {
      metadata: { resourceVersion: '12' },
      data:     {
        prompt__answerFeedback: 'A answers', 'skill__pr-review': 'A SKILL.md', 'file__pr-review__extra.md': 'A extra', 'file__pr-review__../up': 'climbs', other: 'dropped',
      },
    },
  };
  const s = site({ own });
  const { defaultsFor, skillOverridesFor } = personDefaultsFor(s.deps);

  assert.deepEqual(await defaultsFor(A, 'prompts'), { answerFeedback: 'A answers', fixIssue: 'cluster fix' });
  assert.deepEqual(await defaultsFor(C, 'prompts'), { answerFeedback: 'cluster answer', fixIssue: 'cluster fix' });
  const mine = await skillOverridesFor(A);

  assert.deepEqual(mine.skills, { 'pr-review': 'A SKILL.md' });
  assert.deepEqual(mine.files, { 'pr-review/notes.md': 'cluster notes', 'pr-review/extra.md': 'A extra' }, 'no file that climbs out');
  assert.deepEqual((await skillOverridesFor(C)).skills, { 'pr-review': 'cluster SKILL.md' });
  delete own['dev-u-u-aaaaa/skills'].data.prompt__answerFeedback;
  assert.equal((await defaultsFor(A, 'prompts')).answerFeedback, 'cluster answer');
});

test('the seed version moves for A alone when A edits, and for everyone when the cluster\'s does', async() => {
  const own = { 'dev-u-u-aaaaa/skills': { metadata: { resourceVersion: '12' }, data: { 'skill__pr-review': 'A SKILL.md' } } };
  const s = site({ own });
  const { skillOverridesFor } = personDefaultsFor(s.deps);
  const before = { a: (await skillOverridesFor(A)).version, c: (await skillOverridesFor(C)).version };

  own['dev-u-u-aaaaa/skills'].metadata.resourceVersion = '13';
  const afterA = { a: (await skillOverridesFor(A)).version, c: (await skillOverridesFor(C)).version };

  assert.notEqual(afterA.a, before.a);
  assert.equal(afterA.c, before.c, 'C\'s workspaces are not re-prepared for A\'s edit');
  s.skills.version = '42';
  assert.notEqual((await skillOverridesFor(C)).version, afterA.c);
  assert.notEqual((await skillOverridesFor(A)).version, afterA.a);
  assert.equal((await skillOverridesFor(C)).version, '42', 'with nothing of their own, the cluster\'s version as today');
});

test('personDefaultsSkillsOf reads dev-skills as server.mjs\'s skillOverrides and promptOverrides do', () => {
  assert.deepEqual(personDefaultsSkillsOf({
    'skill__a-b': 'S', 'file__a-b__x.md': 'F', 'file__a-b__.hidden': 'no', prompt__fixIssue: 'P', 'prompt__bad key': 'no', 'skill__Upper': 'no',
  }), { skills: { 'a-b': 'S' }, files: { 'a-b/x.md': 'F' }, prompts: { fixIssue: 'P' } });
  assert.deepEqual(personDefaultsSkillsOf(null), { skills: {}, files: {}, prompts: {} });
});
