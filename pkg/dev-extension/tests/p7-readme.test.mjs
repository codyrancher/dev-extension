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
    '# Dev',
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

  const out = execFileSync(process.execPath, [GUARD_PATH, '--stdin'], {
    input:    readReadme(),
    encoding: 'utf8',
    cwd:      REPO_ROOT,
  });

  assert.equal(out.trim(), '');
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
  assert.match(daily, /### Edit Dev live and ship to stable/);
  assert.match(daily, /issue\.assigned/);
  assert.match(daily, /pr\.review-requested/);
  assert.match(daily, /workspace\.cost-update/);
  assert.match(daily, /initial issue fixes/i);
  assert.match(daily, /re-reviews/i);
  assert.match(daily, /cost tracking/i);
  assert.match(daily, /Dev Live/);
  assert.match(daily, /"ship it"/);
});

test('C5: ## Quick start install includes the video, copyable repository input values, and step-by-step instructions', () => {
  const install = sectionOf(readReadme(), '## Quick start install');

  assert.match(install, /https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]+/);
  assert.match(install, /Extensions -> Manage Repositories/);
  assert.match(install, /Add Repository/);
  assert.match(install, /Name:\s+dev/);
  assert.match(install, /Index URL:/);
  assert.match(install, /\*\*Reload\*\*/);
  assert.match(install, /\*\*Set up Dev\*\*/);
});

test('C6: ## Progressive onboarding explains on-demand credential prompts', () => {
  const onboarding = sectionOf(readReadme(), '## Progressive onboarding');

  assert.match(onboarding, /\*\*Tools\*\* and \*\*Notes\*\* work right away/i);
  assert.match(onboarding, /\*\*My Work\*\*/);
  assert.match(onboarding, /Claude Code/);
  assert.match(onboarding, /\*\*Settings -> Connections\*\*/);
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
