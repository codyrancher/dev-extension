// What used to be one person's values in the code, now settings, discovery or the person's own: each read the same
// way everywhere (dev-settings.mjs), each safe and quiet while unset, and none of them a fallback to anybody.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  devSettingsFrom, devSettingsUse, devSettings, devSettingsOwnRepos, devSettingsMissing, devSettingsReader, DEV_SETTINGS_KEYS, DEV_SETTINGS_FIXED,
} from '../dev-settings.mjs';
import { isDevRepo, workClassOf } from '../work-class.mjs';
import { liveSlotRepos, liveSlotAlwaysStep } from '../dev-api/live-slot.mjs';
import { releaseRunnerRepo, releaseRunnerShippedRefusal } from '../dev-api/release-runner.mjs';
import { livePluginRepos } from '../live-plugin.mjs';
import { jiraQueueRead } from '../jira-queue.mjs';
import { checkoutScript, environmentScript } from '../workspace-provision.mjs';
import { instanceAdminValues } from '../instance-admins.mjs';
import { toolPasswordNew, toolPasswordValues, toolPasswordOf, TOOL_PASSWORD_SECRET, TOOL_PASSWORD_KEY, TOOL_PASSWORD_LENGTH } from '../tool-password.mjs';
import { renderSessionTemplate, sessionTemplateValues } from '../seed/agent/session-render.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(PKG, file))).digest('hex');

test('the settings: one reader, the env\'s DEV_* names win, and a value that is not the key\'s shape is unset', () => {
  assert.deepEqual(Object.keys(DEV_SETTINGS_KEYS), [
    'extensionRepo', 'skillsRepo', 'jiraBase', 'confluenceBase', 'jiraQueue', 'releasePlanning', 'jiraTriageOwner',
    'instanceAdminOrgs', 'labPage', 'suseLab', 'devApiCallerProof', 'devApiWorkspaceProof', 'hooksEnabled',
    'hooksToolsEnabled', 'hooksToolsUsers', 'hooksToolsImages', 'hooksToolsLimits', 'capacity', 'claudeConnection',
  ]);
  // Jira and Confluence are the two keys with a value when unset: their servers are fixed, not configured (2026-11-30).
  assert.deepEqual(devSettingsFrom(), {
    extensionRepo: '', skillsRepo: '', jiraBase: DEV_SETTINGS_FIXED.jiraBase, confluenceBase: DEV_SETTINGS_FIXED.confluenceBase, jiraQueue: null, releasePlanning: null, jiraTriageOwner: null, instanceAdminOrgs: [], labPage: '', suseLab: '', devApiCallerProof: '', devApiWorkspaceProof: '', hooksEnabled: true,
    hooksToolsEnabled: true, hooksToolsUsers: [], hooksToolsImages: ['quay.io', 'ghcr.io', 'docker.io/library'], hooksToolsLimits: { cpu: 2, memory: '4Gi', maxRunning: 2, maxLeaseHours: 8 }, capacity: '', claudeConnection: null,
  });
  // How new conversations connect is the ConfigMap's alone: the agent pod reads it there, so no env may name another.
  const aws = JSON.stringify({ via: 'aws', workspace: 'wrkspc_0123456789', region: 'us-east-1' });

  assert.equal(DEV_SETTINGS_KEYS.claudeConnection.env, undefined);
  assert.equal(devSettingsFrom({}, { DEV_CLAUDE_CONNECTION: aws }).claudeConnection, null);
  assert.equal(devSettingsFrom({ claudeConnection: aws }, { DEV_CLAUDE_CONNECTION: '{"via":"login"}' }).claudeConnection.via, 'aws');
  // Whether dev-api refuses what a caller's route does not allow (multi-user phase 1): report or enforce, else unset.
  assert.equal(devSettingsFrom({ devApiCallerProof: 'enforce' }).devApiCallerProof, 'enforce');
  assert.equal(devSettingsFrom({ devApiCallerProof: 'on' }).devApiCallerProof, '', 'only report or enforce');
  assert.equal(devSettingsFrom({}, { DEV_API_WORKSPACE_PROOF: 'enforce' }).devApiWorkspaceProof, 'enforce');
  assert.equal(devSettingsFrom({ devApiWorkspaceProof: 'on' }).devApiWorkspaceProof, '', 'only compat, report or enforce');
  // Settings' "Show SUSE lab connections" (the fresh-install test, C7): on, off, or unset (derived from what is connected).
  assert.equal(devSettingsFrom({ suseLab: 'on' }).suseLab, 'on');
  assert.equal(devSettingsFrom({ suseLab: 'yes' }).suseLab, '', 'only on or off');
  assert.equal(devSettingsFrom({ labPage: '1000003' }).labPage, '1000003');
  assert.equal(devSettingsFrom({ labPage: 'the lab' }).labPage, '', 'a page id is a number');
  // The Releases page's sources: the planning page and all three repositories, or no page at all.
  const planning = { page: '1000004', dashboard: 'octo-org/ui', rancher: 'octo-org/server', dynamicContent: 'octo-org/content' };

  assert.deepEqual(devSettingsFrom({ releasePlanning: JSON.stringify(planning) }).releasePlanning, planning);
  assert.equal(devSettingsFrom({ releasePlanning: JSON.stringify({ ...planning, rancher: '' }) }).releasePlanning, null, 'every repository is needed');
  assert.equal(devSettingsFrom({ releasePlanning: JSON.stringify({ ...planning, page: 'planning' }) }).releasePlanning, null, 'a page id is a number');
  assert.equal(devSettingsFrom({ releasePlanning: 'rancher/dashboard' }).releasePlanning, null, 'JSON only');
  const s = devSettingsFrom({
    extensionRepo:     'octo-org/dev-extension',
    skillsRepo:        'not a repository',
    jiraBase:          'https://jira.example.com/',
    confluenceBase:    'javascript:alert(1)',
    jiraQueue:         '{"filters":{"new":1001,"bogus":"x"},"dashboard":2001,"teamField":"customfield_10001","team":"UI"}',
    jiraTriageOwner:   'triage-lead Triage Lead',
    instanceAdminOrgs: '1234567, nope,7654321',
  }, { DEV_AI_SKILLS_REPO: 'octo-org/skills' });

  assert.equal(s.extensionRepo, 'octo-org/dev-extension');
  assert.equal(s.skillsRepo, 'octo-org/skills', 'the env wins');
  assert.equal(s.jiraBase, 'https://jira.example.com');
  assert.equal(s.confluenceBase, DEV_SETTINGS_FIXED.confluenceBase, 'only an http(s) address: anything else is the fixed server');
  assert.deepEqual(s.jiraQueue, {
    filters: { new: 1001 }, dashboard: 2001, teamField: 'customfield_10001', team: 'UI',
  });
  assert.deepEqual(s.jiraTriageOwner, { login: 'triage-lead', label: 'Triage Lead' });
  assert.deepEqual(devSettingsFrom({ jiraTriageOwner: '{"login":"triage-lead"}' }).jiraTriageOwner, { login: 'triage-lead', label: 'triage-lead' });
  assert.deepEqual(s.instanceAdminOrgs, ['1234567', '7654321']);
  assert.deepEqual(devSettingsOwnRepos(devSettingsFrom({ extensionRepo: 'octo-org/dev-extension-priv', skillsRepo: 'octo-org/skills' })).sort(), ['octo-org/dev-extension', 'octo-org/dev-extension-priv', 'octo-org/skills']);
  assert.equal(devSettingsMissing('jiraBase'), 'jiraBase is not set: it is a key of the ConfigMap dev-system/dev-settings.');
});

test('a service reads the ConfigMap at most every 30 s, takes a 404 as every key unset, and keeps what it had through any other failure', async() => {
  let now = 0;
  let answer = { data: { extensionRepo: 'octo-org/dev-extension' } };
  const asked = [];
  const read = devSettingsReader({
    get: async(p) => {
      asked.push(p);
      if (answer instanceof Error) {
        throw answer;
      }

      return answer;
    },
    now: () => now,
  });

  assert.equal((await read()).extensionRepo, 'octo-org/dev-extension');
  assert.deepEqual(asked, ['/api/v1/namespaces/dev-system/configmaps/dev-settings']);
  await read();
  assert.equal(asked.length, 1, 'held');
  now += 31_000;
  answer = Object.assign(new Error('apiserver away'), { status: 503 });
  assert.equal((await read()).extensionRepo, 'octo-org/dev-extension', 'kept through a failure');
  now += 31_000;
  answer = Object.assign(new Error('gone'), { status: 404 });
  assert.equal((await read()).extensionRepo, '', 'no ConfigMap is every key unset');
  devSettingsUse(devSettingsFrom());
});

test('with every key unset: no repository is Dev\'s own, live dev, Ship and the release runner are off, and each says which key', () => {
  devSettingsUse(devSettingsFrom());
  for (const repo of ['octo-org/dev-extension', 'rancher/dashboard', 'x/y', '', undefined]) {
    assert.equal(isDevRepo(repo), false);
  }
  assert.equal(workClassOf({ repo: 'octo-org/dev-extension' }), 'work');
  assert.deepEqual(liveSlotRepos(), []);
  assert.deepEqual(livePluginRepos(), []);
  assert.equal(releaseRunnerRepo(), '');
  assert.deepEqual(liveSlotAlwaysStep({ instance: null, binding: null }), { act: 'none', why: `live dev is off: ${ devSettingsMissing('extensionRepo') }` });
  const refused = releaseRunnerShippedRefusal({ sha: 'a'.repeat(40), binding: { workspace: 'lte-live' }, callerWorkspace: 'lte-live' });

  assert.equal(refused.status, 409);
  assert.match(refused.message, /extensionRepo is not set/);
  // dev-api's routes say the same: the skills, a ship message, and the runner's reads.
  const server = read('dev-api/server.mjs');
  const skills = read('dev-api/ai-skills-store.mjs');

  assert.match(skills, /throw failure\(409, `No skills repository is set: \$\{ devSettingsMissing\('skillsRepo'\) \}`\);/);
  assert.match(server, /throw failure\(409, `Nothing is shipped from here: \$\{ devSettingsMissing\('extensionRepo'\) \}`\);/);
  assert.doesNotMatch(server, /DEV_AI_SKILLS_REPO \|\| '|DEV_JIRA_BASE \|\| '|DEV_JIRA_TRIAGE_OWNER \|\| '|DEV_JIRA_TEAM_FIELD \|\| '/);
  assert.doesNotMatch(skills, /DEV_AI_SKILLS_REPO \|\| '/);
});

test('with every key unset: the Jira queue is "not configured" naming jiraQueue, and Jira is never asked', async() => {
  let asked = 0;
  const queue = await jiraQueueRead({ jira: async() => { asked++; }, base: devSettings().jiraBase, daysSince: () => 0, queue: devSettings().jiraQueue });

  assert.deepEqual(queue, {
    login: null, dashboardUrl: '', configured: false, categories: [], reason: 'No Jira queues are set: jiraQueue is not set: it is a key of the ConfigMap dev-system/dev-settings.',
  });
  assert.equal(asked, 0);
});

test('with every key unset: GET /lab says no lab page is set and never asks Confluence; with one, it reads that page', async() => {
  const server = read('dev-api/server.mjs');
  const start = server.indexOf('async function labStatus(');
  const code = server.slice(start, server.indexOf('\n}\n', start) + 3);
  const asked = [];
  // eslint-disable-next-line no-new-func
  // The page as the viewer reads it (multi-user P2.12: labPagesBy's `page(person, pageId)`), here straight from Confluence.
  const labStatus = new Function('labPageId', 'labPage', 'vpnStatus', 'labInstancesFrom', 'labKnock', 'labTarget', 'devSettingsMissing', `${ code }\nreturn labStatus;`)(
    () => devSettings().labPage, async(person, pageId) => {
      asked.push(`/confluence/pages/${ pageId }`);

      return { at: Date.now(), read: { text: '', url: 'https://confluence.example.com/x' } };
    }, async() => ({ phase: 'off', note: '' }), () => [], async() => null, () => null, devSettingsMissing,
  );

  devSettingsUse(devSettingsFrom());
  const unset = await labStatus(new URLSearchParams());

  assert.equal(unset.pageError, 'No lab page is set: labPage is not set: it is a key of the ConfigMap dev-system/dev-settings.');
  assert.deepEqual(unset.instances, []);
  assert.deepEqual(asked, [], 'Confluence is not asked');
  devSettingsUse(devSettingsFrom({ labPage: '1000003' }));
  assert.equal((await labStatus(new URLSearchParams())).page, 'https://confluence.example.com/x');
  assert.deepEqual(asked, ['/confluence/pages/1000003']);
  devSettingsUse(devSettingsFrom());
});

test('with every key unset: a new instance\'s AuthConfig allows its creator and nobody else, and names no organization', async() => {
  const values = await instanceAdminValues(undefined, [], { creator: { login: 'octocat', id: '583231' }, orgs: devSettings().instanceAdminOrgs });
  const app = read('apps-rancher.ts');
  const auth = app.slice(app.indexOf('  authconfig.yaml: |'), app.indexOf('  # The account agents use'));
  const rendered = auth.replace('\\${adminPrincipals}', values.adminPrincipals);

  assert.equal(rendered.match(/github_(user|org):\/\/\S+/g).join(), 'github_user://583231');
  assert.equal((values.adminUsers.match(/kind: User/g) || []).length, 1);
  assert.ok(!values.adminUsers.includes('github_org://'));
});

test('the checkout and the environment: no GitHub login is no credentials line, no fork and no login; octocat\'s is octocat\'s', () => {
  const env = (login) => environmentScript({
    workspace: 'lte-x', github: 'ghp_0123456789abcdefABCDEF', login, browserCdp: 'http://b:9222', githubCdp: 'http://g:9222', devApi: 'http://d',
  });
  const checkout = (fork) => checkoutScript({
    name: 'Mona Lisa', email: 'octocat@example.com', fork, github: 'ghp_0123456789abcdefABCDEF', repo: 'rancher/dashboard',
  });

  for (const text of [env(''), checkout('')]) {
    assert.doesNotMatch(text, /\.git-credentials"? *&&|> \$WS\/\.git-credentials/, 'no credentials line');
    assert.doesNotMatch(text, /git remote add origin https:\/\/github\.com\/[^$]/, 'no fork remote');
    assert.doesNotMatch(text, /octocat(?!@example)/);
  }
  assert.match(env('octocat'), /echo "https:\/\/octocat:ghp_0123456789abcdefABCDEF@github\.com" > \$WS\/\.git-credentials/);
  assert.match(env('octocat'), /^ {4}user: octocat$/m);
  assert.match(checkout('octocat'), /git remote add origin https:\/\/github\.com\/octocat\/dashboard\.git/);
  assert.doesNotMatch(read('workspace-provision.mjs'), /(login|fork) \|\| '[A-Za-z0-9]|fork = '[A-Za-z0-9]/);
  assert.match(read('dev-api/server.mjs'), /name, email, fork: String\(login \?\? ''\), github,/);
  assert.match(read('seed/agent/git-store.sh'), /^FORK=\$\{FORK:-\}$/m);
});

test('the agent session\'s guides are templates: a person\'s values where theirs were, and nothing dangling without them', () => {
  const session = read('seed/agent/session-claude.md');
  const dev = read('agent-seed/CLAUDE.dev.md');
  // The adopted pod with the live checkout mounted, which is where the guide names the repository (multi-user P3.9).
  const full = sessionTemplateValues({
    gitName: 'Mona Lisa', gitEmail: 'octocat@example.com', githubLogin: 'octocat', extensionRepo: 'octo-org/dev-extension', attribution: 'none', adoptedPod: true, liveBuild: true,
  });
  const filled = renderSessionTemplate(session, full);

  assert.match(filled, /a checkout of `octo-org\/dev-extension`\), on every save/);
  assert.match(filled, /## Attribution\n\nCommits and pull requests you make from here are octocat's own work/);
  assert.match(filled, /`Co-authored-by: Mona Lisa <octocat@example\.com>` is the person's own identity/);
  for (const values of [sessionTemplateValues({ liveBuild: true }), sessionTemplateValues({ githubLogin: 'octocat', liveBuild: true })]) {
    const bare = renderSessionTemplate(session, values);

    assert.ok(!bare.includes('{{') && !bare.includes('}}'), 'no placeholder left');
    assert.doesNotMatch(bare, /Attribution|Co-authored-by|own work, and nothing may suggest/, 'no attribution rule without the person\'s preference');
    assert.doesNotMatch(bare, /(?<!`)``(?!`)|<>|\(\)/, 'no empty value');
    assert.match(bare, /a checkout of the repository the cluster's `extensionRepo` setting names\)/);
  }
  for (const leased of [true, false]) {
    const text = renderSessionTemplate(dev, { leased, ...full });

    assert.ok(!text.includes('{{'));
    assert.doesNotMatch(text, /cc-[a-z0-9]{5}\b(?<!cc-xxxxx)/, 'no cloud credential id');
  }
  // The files the agent pod's template hashes are as they were (tests/refactor-stepB4a.test.mjs pins the same).
  assert.equal(sha('seed/agent/boot.sh'), '0111b73f26c4b9c0f379ff25d907ca7594803dd1eacdb4763dfd2e6618eaa111');
  // terminal-tools.sh rolls no pod since 2026-12-07 (agent.ts agentBootVersion); multi-user P3.2 added TOOLS_SHARED to it.
  assert.equal(sha('seed/terminal-tools.sh'), 'd3b6170bef3057f336f5b699886651e0be4d7c0544b746a63ab3c2fd0bda8e92');
  assert.equal(sha('seed/tmux.conf'), '83dcb71db9ace93ae97854d30091623eb0c4de08c14509f7ad3013e350bc3d31');
  // A pane renders it after the credential is written, and without node takes the markers out.
  // Into the pane's directory, or a private workspace's folder beside its tree (multi-user P3.10, GUIDE_DIR).
  // session-guide.sh, which shell.sh and agents-api's structured starts both run (chats P1, A5).
  assert.match(read('seed/agent/session-guide.sh'), /"\$SEED\/session-render\.mjs" "\$SEED\/session-claude\.md" > "\$GUIDE_DIR\/CLAUDE\.md\.new"/);
});

test('a Rancher tool\'s admin password: made for each tool, at least 20 characters, never a literal, and read back from its Secret', () => {
  const a = toolPasswordValues('rancher', { workspace: 'lte-a', password: '' }, crypto.randomBytes);
  const b = toolPasswordValues('rancher', { workspace: 'lte-b', password: '' }, crypto.randomBytes);

  assert.ok(a.password.length >= 20 && b.password.length >= 20);
  assert.equal(a.password.length, TOOL_PASSWORD_LENGTH);
  assert.notEqual(a.password, b.password, 'two tools in a row, two passwords');
  assert.match(a.password, /^[A-Za-z2-9]+$/);
  assert.equal(toolPasswordValues('rancher', { password: 'given-by-the-caller' }, crypto.randomBytes).password, 'given-by-the-caller');
  assert.deepEqual(toolPasswordValues('storybook', { x: 1 }, crypto.randomBytes), { x: 1 }, 'only a Rancher tool has one');
  // What the App writes, the reader reads: the Secret the template makes, as the apiserver hands it back.
  const written = { stringData: { [TOOL_PASSWORD_KEY]: a.password } };
  const stored = { data: { [TOOL_PASSWORD_KEY]: Buffer.from(a.password).toString('base64') } };

  assert.equal(toolPasswordOf(written), a.password);
  assert.equal(toolPasswordOf(stored), a.password);
  assert.equal(toolPasswordOf(null), '');
  // The App names the same Secret and key, and has no password of its own.
  const lte = read('lte.ts');

  assert.match(lte, new RegExp(`metadata: {3}\\{ name: '${ TOOL_PASSWORD_SECRET }', namespace: '\\$\\{namespace\\}' \\}`));
  assert.match(lte, new RegExp(`stringData: \\{ ${ TOOL_PASSWORD_KEY }: '\\$\\{password\\}' \\}`));
  assert.match(lte, new RegExp(`secretKeyRef: \\{ name: '${ TOOL_PASSWORD_SECRET }', key: '${ TOOL_PASSWORD_KEY }' \\}`));
  assert.match(lte, /values: {6}\{ workspace: '', image: 'rancher\/rancher:v2\.12\.2', password: '' \},/);
  // dev-api makes it where it renders the tool, and answers it with the tool.
  const server = read('dev-api/server.mjs');

  assert.match(server, /const values = toolPasswordValues\(kind, \{/);
  assert.match(server, /login: \{ username: 'admin', password: toolPasswordOf\(admin\), secret: `\$\{ namespace \}\/\$\{ TOOL_PASSWORD_SECRET \}` \}/);
  assert.equal(new Set(Array.from({ length: 50 }, () => toolPasswordNew(crypto.randomBytes))).size, 50);
});
