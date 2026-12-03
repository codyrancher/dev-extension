// Programmatic verification of the streamlined /README.md structure, videos, onboarding, tools, and personal-data guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { releaseNotesForbiddenIn } from '../release-notes.mjs';
import { check, REPO_ROOT } from './personal-data-guard.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const README_PATH = path.join(REPO_ROOT, 'README.md');
const GUARD_PATH = path.join(HERE, 'personal-data-guard.mjs');

const readReadme = () => fs.readFileSync(README_PATH, 'utf8');

function sectionOf(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === heading);

  assert.ok(start !== -1, `Missing section heading: ${ heading }`);
  let end = lines.length;

  for (let i = start + 1; i < lines.length; i++) {
    if (/^##?\s+/.test(lines[i])) {
      end = i;
      break;
    }
  }

  return lines.slice(start, end).join('\n');
}

test('C1: README.md exists, stays concise (under 100 lines), and has the top-level sections in order (Daily tasks, Quick start install, Progressive onboarding, Agent tools)', () => {
  assert.ok(fs.existsSync(README_PATH), 'README.md must exist');
  const text = readReadme();
  const lines = text.split('\n');
  const wcLines = text.endsWith('\n') ? lines.length - 1 : lines.length;

  assert.ok(wcLines >= 45 && wcLines <= 100, `Expected 45-100 lines, got ${ wcLines }`);

  const topHeadings = lines.filter((l) => /^#{1,2}\s+/.test(l));

  assert.deepEqual(topHeadings, [
    '# Workbench',
    '## Daily tasks',
    '## Quick start install',
    '## Progressive onboarding',
    '## Agent tools',
  ]);
});

test('C2: Personal-data guard passes on the repository and on README.md via --stdin', () => {
  const { remaining, problems } = check();

  assert.deepEqual(remaining, []);
  assert.deepEqual(problems, []);

  // --stdin has no allowlist, so it shows the three lines naming the public repositories under the owner's login (the
  // Helm index URL, the Git address and the skills), and nothing else: exactly what the allowlist's README.md entries
  // excuse, by rule and count.
  let out = '';

  try {
    out = execFileSync(process.execPath, [GUARD_PATH, '--stdin'], { input: readReadme(), encoding: 'utf8', cwd: REPO_ROOT });
  } catch (e) {
    out = String(e.stdout || '');
  }
  const lines = readReadme().split('\n');
  const hits = out.trim().split('\n').filter((l) => /^<stdin>:\d+: /.test(l)).map((l) => {
    const [, n, rule] = /^<stdin>:(\d+): (.*)$/.exec(l);

    return { text: lines[Number(n) - 1], rule };
  });
  const excused = JSON.parse(fs.readFileSync(path.join(HERE, 'personal-data-allowlist.json'), 'utf8')).filter((e) => e.file === 'README.md');

  assert.deepEqual(out.trim().split('\n').filter((l) => !/^<stdin>:\d+: /.test(l) && !/^\d+ hits? in/.test(l) && l), [], 'only hits');
  assert.ok(hits.every((h) => /^Index URL: +https:\/\/raw\.githubusercontent\.com\/[A-Za-z0-9-]+\/dev-extension\/charts$/.test(h.text) || /^Git Repo URL: +https:\/\/github\.com\/[A-Za-z0-9-]+\/dev-extension$/.test(h.text) || /`[A-Za-z0-9-]+\/ai-skills`/.test(h.text)), 'only the lines naming the public repositories');
  assert.deepEqual(excused.map((e) => `${ e.rule }:${ e.count }`).sort(), [...new Set(hits.map((h) => h.rule))].map((r) => `${ r }:${ hits.filter((h) => h.rule === r).length }`).sort());
});

test('C3: All 5 demo videos (issue fix, PR review, automations, editing & live, quick start install) sit on standalone lines with blank lines above and below', () => {
  const text = readReadme();
  const lines = text.split('\n');
  const videoIndices = [];

  for (let i = 0; i < lines.length; i++) {
    if (/^https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]+$/.test(lines[i])) {
      videoIndices.push(i);
      assert.equal(lines[i - 1], '', `Expected blank line immediately above ${ lines[i] }`);
      assert.equal(lines[i + 1], '', `Expected blank line immediately below ${ lines[i] }`);
    }
  }

  assert.equal(videoIndices.length, 5, `Expected 5 standalone GitHub video URLs, found ${ videoIndices.length }`);
});

test('C4: ## Daily tasks covers issue fix, pull request review, automations, and live editing/shipping', () => {
  const daily = sectionOf(readReadme(), '## Daily tasks');

  assert.match(daily, /### Fix an issue/);
  assert.match(daily, /### Review a pull request/);
  assert.match(daily, /### Automations/);
  assert.match(daily, /### Edit Workbench live and ship to stable/);
  assert.match(daily, /issue\.assigned/);
  assert.match(daily, /pr\.review-requested/);
  assert.match(daily, /workspace\.cost-update/);
  assert.match(daily, /initial issue fixes/i);
  assert.match(daily, /re-reviews/i);
  assert.match(daily, /cost tracking/i);
  assert.match(daily, /Workbench Live/);
  assert.match(daily, /"ship it"/);
});

test('C5: ## Quick start install includes the video, copyable repository input values, and step-by-step instructions', () => {
  const install = sectionOf(readReadme(), '## Quick start install');

  assert.match(install, /https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]+/);
  // B2, C9 (2026-12-01), and 2026-12-03: the route is the `charts` branch's raw address as a Helm index URL, which Rancher
  // reads over https without cloning anything (v2.16's go-git clone has two minutes for the whole of it); the Git
  // repository on the same branch is the other route. In Rancher v2.16's words, with what v2.10 to v2.14 call them;
  // never a placeholder or a Pages address nobody serves.
  assert.match(install, /three-dot menu at the top right, then \*\*Manage Repositories\*\*/);
  assert.match(install, /\*\*Add Repository\*\* \(\*\*Create\*\* on Rancher v2\.10 to v2\.14\)/);
  assert.match(install, /2\. For \*\*Target\*\*, choose \*\*Helm Repository\*\* \(on v2\.10 to v2\.13, \*http\(s\) URL to an index generated by Helm\*\)/);
  assert.match(install, /```text\nName: +workbench\nIndex URL: +https:\/\/raw\.githubusercontent\.com\/[A-Za-z0-9-]+\/dev-extension\/charts\n```/);
  assert.match(install, /choose \*\*Git Repository\*\* for \*\*Target\*\* \(on v2\.10 to v2\.13, \*Git repository containing Helm chart or cluster template definitions\*\)/);
  assert.match(install, /```text\nName: +workbench\nGit Repo URL: +https:\/\/github\.com\/[A-Za-z0-9-]+\/dev-extension\nGit Branch: +charts\n```/);
  assert.ok(install.indexOf('Index URL:') < install.indexOf('Git Repo URL:'), 'the Helm index first');
  assert.match(install, /\*\*Active\*\*, which takes a few seconds/);
  assert.doesNotMatch(install, /Downloading|three minutes|github\.io|<owner>|yellow banner/);
  // v2.15 and v2.16 draw no Install button on the card: it is in the card's menu (lap 3a's note).
  assert.match(install, /\*\*Extensions -> Available\*\*, find \*\*Workbench\*\*, and click \*\*Install\*\* \(on v2\.15 and later it is in the card's three-dot menu\)/);
  assert.match(install, /the \*\*Reload\*\* button at the top/);
  assert.match(install, /\*\*Set up Workbench\*\*/);
  // The requirements, why Rancher warns before installing (C6), and where skills come from.
  assert.match(install, /single-node Rancher/);
  assert.match(install, /`agent-tls-mode` to \*\*System Store\*\*/);
  assert.match(install, /loads before authentication:\*\* the chart sets `noAuth`/);
  assert.match(install, /public `[A-Za-z0-9-]+\/ai-skills` repository by default/);
});

test('C6: ## Progressive onboarding explains on-demand credential prompts', () => {
  const onboarding = sectionOf(readReadme(), '## Progressive onboarding');

  assert.match(onboarding, /\*\*Tools\*\* and \*\*Notes\*\* work right away/i);
  assert.match(onboarding, /\*\*My Work\*\*/);
  assert.match(onboarding, /Claude Code/);
  assert.match(onboarding, /\*\*Settings -> Connections\*\*/);
  // C7: the connections that assume SUSE's lab say so, and how they are shown.
  assert.match(onboarding, /Jira, Confluence, VPN and the SUSE registry are for SUSE's lab, and stay hidden unless \*\*Show SUSE lab connections\*\* is turned on/);
});

test('C7: ## Agent tools lists the types of tools available to workspaces and agents', () => {
  const tools = sectionOf(readReadme(), '## Agent tools');

  for (const label of ['Dev server', 'Browser', 'Firefox', 'Storybook', 'Rancher', 'E2E tests', 'Rancher (master)', 'Workspace CLI']) {
    assert.ok(tools.includes(label), `Expected ${ label } in ## Agent tools`);
  }
});

test('C8: Zero references to Focus, forbidden internal jargon, or non-ASCII dashes in README.md', () => {
  const text = readReadme();

  assert.equal(/focus/i.test(text), false, 'README.md must not contain the word "focus"');
  assert.deepEqual(releaseNotesForbiddenIn(text), []);
  assert.equal(/[—–]/.test(text), false, 'README.md must not contain em dashes (—) or en dashes (–)');
  assert.equal(/[^\x09\x0a\x20-\x7e]/.test(text), false, 'README.md must be pure ASCII');
});
