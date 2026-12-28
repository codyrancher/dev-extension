// Onboarding P4, D1: the default skills repository. Its name is put into the chart at publish time (release-site.sh,
// DEFAULT_SKILLS_REPO) and read by dev-api off Dev's own UIPlugin; the cluster's choice replaces it; nothing in the
// tree names it. The examples here are placeholders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  devSettingsFrom, devSettingsSkills, devSettingsSkillsDefault, DEV_SETTINGS_SKILLS_DEFAULT_KEY, DEV_SETTINGS_PLUGIN,
} from '../dev-settings.mjs';
import {
  skillsRowOf, skillsRowReason, skillsRowRefused, skillsRowRepoOk,
} from '../skills-row.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const DEFAULT = 'octocat/dev-skills';
const plugin = (value) => ({ spec: { plugin: { metadata: { 'catalog.cattle.io/display-name': 'Dev', ...(value === undefined ? {} : { [DEV_SETTINGS_SKILLS_DEFAULT_KEY]: value }) } } } });

test('which repository is in use: DEV_AI_SKILLS_REPO, then skillsRepo, then the chart\'s default, then none', () => {
  assert.equal(DEV_SETTINGS_SKILLS_DEFAULT_KEY, 'dev.rancher.io/default-skills-repo');
  assert.deepEqual(DEV_SETTINGS_PLUGIN, { namespace: 'cattle-ui-plugin-system', name: 'dev-extension' });
  assert.equal(devSettingsSkillsDefault(plugin(DEFAULT)), DEFAULT);
  assert.equal(devSettingsSkillsDefault(plugin(' octocat/dev-skills ')), DEFAULT);
  assert.equal(devSettingsSkillsDefault(plugin('not a repo')), '', 'a value of the wrong shape is none');
  assert.equal(devSettingsSkillsDefault(plugin()), '', 'a chart published without one');
  assert.equal(devSettingsSkillsDefault(null), '');

  assert.deepEqual(devSettingsSkills(devSettingsFrom({}, {}), DEFAULT), { repo: DEFAULT, source: 'default' });
  assert.deepEqual(devSettingsSkills(devSettingsFrom({ skillsRepo: 'acme/team-skills' }, {}), DEFAULT), { repo: 'acme/team-skills', source: 'chosen' }, 'the setting replaces the default outright');
  assert.deepEqual(devSettingsSkills(devSettingsFrom({ skillsRepo: 'acme/team-skills' }, { DEV_AI_SKILLS_REPO: 'acme/env-skills' }), DEFAULT), { repo: 'acme/env-skills', source: 'chosen' }, 'the env wins over the ConfigMap');
  assert.deepEqual(devSettingsSkills(devSettingsFrom({}, {}), ''), { repo: '', source: '' }, 'none: S1');
});

test('dev-api reads the default off its own UIPlugin with the settings, and says which repository is in use', () => {
  const server = read('dev-api/server.mjs');
  const skills = read('dev-api/ai-skills-store.mjs');

  assert.match(skills, /function aiSkillsRepo\(\) \{\n\s+return devSettingsSkills\(devSettingsFn\(\), aiSkillsDefaultRepo\)\.repo;\n\s+\}/);
  assert.match(skills, /aiSkillsDefaultRepo = devSettingsSkillsDefault\(plugin\);/);
  assert.match(server, /setInterval\(\(\) => aiSkillsDefaultRefresh\(\)\.catch\(\(\) => \{\}\), DEV_SETTINGS_HOLD_MS\);/);
  // The failure and, for a token that cannot read the repository, `built-in` are the caller's own read's (multi-user P2.12).
  assert.match(server, /\.\.\.devSettingsSkills\(devSettings\(\), aiSkillsStore\.defaultRepo\(\)\), default: aiSkillsStore\.defaultRepo\(\), failure: read\.failure \|\| '',\n\s+\.\.\.\(read\.source === 'built-in' \? \{ source: 'built-in' \} : \{\}\),/);
  assert.match(server, /await devSettingsRefresh\(true\);\n\s+await aiSkillsDefaultRefresh\(\);\n\s+\}\n(\s+\/\/.*\n)*\s+const read = await aiSkillsFiles\(!!url\?\.searchParams\?\.get\('check'\), person\);/, '?check=1 reads all three again now');
});

test('release-site.sh writes the default into the chart\'s plugin metadata, and only when the publisher names one', () => {
  const site = fs.readFileSync(path.join(ROOT, 'scripts', 'release-site.sh'), 'utf8');
  const block = site.slice(site.indexOf('DEFAULT_SKILLS_REPO=${DEFAULT_SKILLS_REPO:-}'), site.indexOf('\nfi\n', site.indexOf('DEFAULT_SKILLS_REPO=${DEFAULT_SKILLS_REPO:-}')) + 4);
  const run = (value) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-skills-'));

    fs.copyFileSync(path.join(ROOT, 'scripts', 'chart-template', 'values.yaml'), path.join(dir, 'values.yaml'));
    try {
      execFileSync('bash', ['-c', `set -euo pipefail\n${ block }`], { env: { ...process.env, CHART: dir, DEFAULT_SKILLS_REPO: value }, stdio: 'pipe' });

      return fs.readFileSync(path.join(dir, 'values.yaml'), 'utf8');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const named = run(DEFAULT);

  assert.match(named, /\n {2}metadata:\n {4}dev\.rancher\.io\/default-skills-repo: "octocat\/dev-skills"\n {4}catalog\.cattle\.io\/rancher-version:/, 'under plugin.metadata, which Helm puts on the UIPlugin');
  assert.equal(run(''), fs.readFileSync(path.join(ROOT, 'scripts', 'chart-template', 'values.yaml'), 'utf8'), 'unset: the chart names none');
  assert.throws(() => run('not a repo; rm -rf /'), 'refused unless owner/name');
  assert.match(site, /--archive "\$SITE\/assets\/\$PKG\/\$PKG-\$V\.tgz" \$\{DEFAULT_SKILLS_REPO:\+--allow-value "\$DEFAULT_SKILLS_REPO"\} >&2/);
  assert.doesNotMatch(read('../../scripts/chart-template/values.yaml'), /default-skills-repo/, 'never in the tree');
});

test('the publish guard excuses the default on its one chart line, and nowhere else', async () => {
  const { publishGuardUnline } = await import('../../../scripts/publish-guard.mjs');
  const text = `plugin:\n  metadata:\n    dev.rancher.io/default-skills-repo: "${ DEFAULT }"\n    other: ${ DEFAULT }\n`;
  const out = publishGuardUnline(text, DEFAULT);

  assert.match(out, /default-skills-repo: \n/);
  assert.match(out, new RegExp(`other: ${ DEFAULT }`), 'the same name on any other line is still scanned');
  assert.equal(publishGuardUnline(text, ''), text);
  assert.equal(publishGuardUnline(text, 'x; y'), text, 'only an owner/name value');
});

test('Settings → Skills: the row for each state, with the administrator\'s actions', () => {
  const skills = [{ name: 'fix' }, { name: 'review' }];
  const ready = skillsRowOf({ answer: { skills, repo: DEFAULT, source: 'default', default: DEFAULT } });

  assert.deepEqual([ready.statusText, ready.tone, ready.line.join(' · '), ready.face.label], ['Ready', 'done', `${ DEFAULT } · The default for Workbench · 2 skills`, 'Open skills']);
  assert.deepEqual(ready.caret.map((c) => c.id), ['check', 'change', 'github']);
  const chosen = skillsRowOf({ answer: { skills, repo: 'acme/team-skills', source: 'chosen', default: DEFAULT } });

  assert.equal(chosen.line[1], 'Chosen on this Rancher');
  assert.equal(chosen.caret[chosen.caret.length - 1].label, `Use the default (${ DEFAULT })`);
  const copy = skillsRowOf({ answer: { skills, repo: DEFAULT, source: 'default', failure: 'fetch failed' } });

  assert.deepEqual([copy.statusText, copy.tone, copy.face.label], ['Using a saved copy', 'attention', 'Check now']);
  const none = skillsRowOf({ failure: { status: 409, message: 'No skills repository is set: skillsRepo is not set: it is a key of the ConfigMap dev-system/dev-settings.' } });

  assert.deepEqual([none.statusText, none.line[0], none.face.label], ['Agents cannot start', 'No skills repository', 'Choose a skills repository']);
  assert.doesNotMatch(JSON.stringify(none), /skillsRepo|ConfigMap|is not set/, 'never the setting\'s name');
  const reasons = [
    skillsRowReason({ status: 502, message: 'GitHub could not resolve acme/team-skills@main: Not Found' }),
    skillsRowReason({ status: 502, message: 'acme/team-skills@0123456789ab has no rancher-dashboard/seed/layout.mjs.' }),
    skillsRowReason({ status: 503, message: 'The skills could not be fetched from acme/team-skills: fetch failed' }),
  ];

  assert.equal(reasons[0], 'acme/team-skills does not exist on GitHub, or your GitHub token cannot read it.');
  assert.match(reasons[1], /^acme\/team-skills has no workspace layout \(seed\/layout\.mjs\)/);
  assert.equal(reasons[2], 'Could not reach github.com from this Rancher to read the skills in acme/team-skills.');
  assert.match(skillsRowRefused({ status: 502, message: 'Not Found' }, 'acme/nope'), /Nothing was saved\.$/);
  assert.equal(skillsRowRepoOk('acme/team-skills'), true);
  assert.equal(skillsRowRepoOk('acme'), false);
});

test('the Skills page names where they come from and never the setting', () => {
  const page = read('pages/Skills.vue');

  assert.match(page, /this\.origin = repo \? `\$\{ repo \} · \$\{ skillsRowSource\(source\) \}` : '';/);
  assert.match(page, /const failure = \{ status: e\?\.status, message: e\?\.message \|\| String\(e\) \};/);
  assert.match(page, /this\.error = skillsRowReason\(failure\);/);
});

test('an answer from a dev-api before this release (skills, no repository) reads as ready, not as none', () => {
  const row = skillsRowOf({ answer: { skills: [{ name: 'a' }], version: 'x' } });

  assert.equal(row.statusText, 'Ready');
  assert.deepEqual(row.caret.map((c) => c.id), ['check', 'change']);
});

test('S1 to S5 before any press starts an agent: nothing is made, and the press says why', async () => {
  const {
    skillsGateRefusal, skillsGateMissing, SKILLS_GATE_ALL, SKILLS_GATE_NEEDS,
  } = await import('../skills-gate.mjs');
  const all = { repo: 'acme/team-skills', skills: SKILLS_GATE_ALL.map((name) => ({ name })) };

  assert.equal(skillsGateRefusal('review', { answer: all }), '', 'every skill there: it starts');
  assert.equal(skillsGateRefusal('open-github', { answer: null, failure: { status: 409 } }), '', 'a press that starts no agent is not checked');
  assert.equal(skillsGateRefusal('fix', { failure: { status: 409, message: 'No skills repository is set' } }), 'Nothing was started. This Rancher has no skills repository, and your agent needs its skills to fix an issue.', 'S1');
  assert.equal(skillsGateRefusal('review', { failure: { status: 502, message: 'GitHub could not resolve acme/team-skills@main: Not Found' } }), 'Nothing was started. acme/team-skills does not exist on GitHub, or your GitHub token cannot read it.', 'S2');
  assert.equal(skillsGateRefusal('review', { failure: { status: 503, message: 'The skills could not be fetched from acme/team-skills: fetch failed' } }), 'Nothing was started. Could not reach github.com from this Rancher to read the skills in acme/team-skills.', 'S3');
  assert.match(skillsGateRefusal('review', { failure: { status: 502, message: 'acme/team-skills@0123456789ab has no rancher-dashboard/seed/layout.mjs.' } }), /^Nothing was started\. acme\/team-skills has no workspace layout/, 'S4');
  const noReview = { ...all, skills: all.skills.filter((s) => s.name !== 'my-pr-full-review') };

  assert.equal(skillsGateRefusal('review', { answer: noReview }), 'Nothing was started. The skills in acme/team-skills do not include my-pr-full-review, which Start the review runs.', 'S5');
  assert.equal(skillsGateRefusal('fix', { answer: noReview }), '', 'only the pressed button\'s skill matters');
  assert.equal(skillsGateRefusal('review', { answer: { ...all, failure: 'fetch failed' } }), '', 'a saved copy: agents start from it');
  assert.deepEqual(skillsGateMissing(noReview), ['my-pr-full-review'], 'the change sheet refuses it');
  assert.equal(SKILLS_GATE_NEEDS['review-again'].press, 'See the new commits', 'in Next up\'s words');
  // Both ways a press starts work ask the gate before anything is made.
  const fs = await import('node:fs');
  const run = fs.readFileSync(new URL('../home/run-action.ts', import.meta.url), 'utf8');
  const next = fs.readFileSync(new URL('../home/next-up-run.ts', import.meta.url), 'utf8');

  assert.ok(run.indexOf('await skillsGateCheck(id, repo)') > 0 && run.indexOf('await skillsGateCheck(id, repo)') < run.indexOf('switch (id)'), 'runAction: before the switch that makes things');
  assert.ok(next.indexOf('await skillsGateCheck(id, repo)') > 0 && next.indexOf('await skillsGateCheck(id, repo)') < next.indexOf('switch (id)'), 'Next up: before its switch');
});
